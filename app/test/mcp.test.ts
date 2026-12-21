import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AppEvent, ApprovalInfo } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { CommandRegistry } from '../src/main/core/commands'
import { LinkRegistry } from '../src/main/core/links'
import { registerCore } from '../src/main/core/module'
import { SearchRegistry } from '../src/main/core/search'
import { AllowList, type AllowFile } from '../src/main/mcp/allow'
import { Approvals, describeArgs } from '../src/main/mcp/approvals'
import { JsonFile } from '../src/main/core/store'
import { linkShell, unlinkConfig, writeLink } from '../src/main/mcp/link'
import { CONFIG_FILE, registerAi } from '../src/main/mcp/module'
import { McpServer, PROTOCOL_VERSIONS } from '../src/main/mcp/server'
import { registerNotes } from '../src/main/notes/module'
import { makeLogger, makeStore, tmp, waitFor } from './helpers'
import { aiToolsOf, toolAccess, toolGroup, type AiToolGroup, type AiToolPolicy } from '../src/shared/aitools'

const stops: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const s of stops.splice(0)) await s()
})

/** OS 키 저장소 대신: 거꾸로 쓴 base64(풀 수 있는지만 본다) */
const fakeSecrets = (available = true) => ({
  available: () => available,
  encrypt: (text: string) => 'S' + Buffer.from(text).toString('base64').split('').reverse().join(''),
  decrypt: (b64: string) => {
    if (!b64.startsWith('S')) throw new Error('not sealed')
    return Buffer.from(b64.slice(1).split('').reverse().join(''), 'base64').toString()
  },
})

async function setup(opts: { holdMs?: number; hasWindow?: boolean; timeoutMs?: number; max?: number; auto?: 'allow' | 'deny'; secrets?: boolean; allowDir?: string; extra?: (term: string) => string; policy?: Partial<Record<AiToolGroup, AiToolPolicy>>; policyOf?: (g: AiToolGroup, term?: string) => AiToolPolicy; connector?: (id: string, term?: string) => boolean; planOnly?: (term: string) => boolean; projects?: Record<string, string>; projectOf?: (term?: string) => string } = {}) {
  const s = await makeStore()
  const commands = new CommandRegistry(s.logger)
  const links = new LinkRegistry()
  const search = new SearchRegistry()
  registerCore(commands, links, search, s.logger, { summary: () => ({}), settings: () => ({}), bundleDir: tmp(), reveal: () => {} })
  registerNotes(() => s.store, commands, links, search)
  const asked: ApprovalInfo[] = []
  const allowFile = join(opts.allowDir ?? tmp(), 'ai-allow.json')
  const allow = new AllowList({ file: new JsonFile<AllowFile>(allowFile, () => ({ v: 1 }), s.logger.module('mcp')), secrets: fakeSecrets(opts.secrets ?? true), log: s.logger.module('mcp') })
  const projects = opts.projects
  const approvals = new Approvals({
    bus: s.bus,
    allow,
    log: s.logger.module('mcp'),
    hasWindow: () => opts.hasWindow ?? true,
    timeoutMs: opts.timeoutMs,
    max: opts.max,
    ...(opts.projectOf ? { projectOf: (term) => ({ id: opts.projectOf!(term), name: projects?.[opts.projectOf!(term)] ?? '' }) } : {}),
  })
  s.bus.on('ai.approval', (e) => {
    asked.push(e.request)
    if (opts.auto) queueMicrotask(() => approvals.answer(e.request.id, opts.auto === 'allow'))
  })
  const records: Parameters<NonNullable<ConstructorParameters<typeof McpServer>[0]['record']>>[0][] = []
  const server = new McpServer({
    commands,
    links,
    log: s.logger.module('mcp'),
    version: '9.9.9',
    approve: (a) => approvals.request(a),
    holdMs: opts.holdMs,
    connected: (term, client) => s.bus.emit({ name: 'ai.connected', term, client }),
    instructions: opts.extra,
    record: (e) => records.push(e),
    policy: (g, term) => opts.policyOf?.(g, term) ?? opts.policy?.[g] ?? 'ask',
    ...(opts.connector ? { connector: opts.connector } : {}),
    ...(opts.planOnly ? { planOnly: opts.planOnly } : {}),
  })
  registerAi({ server, approvals, allow, ...(projects ? { projects: () => new Map(Object.entries(projects)) } : {}), log: s.logger.module('mcp') }, commands)
  await server.start()
  stops.push(() => server.stop())
  const token = server.issueToken('t000000000001')
  return { ...s, commands, links, approvals, allow, allowFile, asked, records, server, token, url: server.url! }
}

async function connect(url: string, token: string) {
  const client = new Client({ name: 'vitest-client', version: '1.2.3' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  stops.push(() => client.close())
  return client
}

/** 헤더를 마음대로 넣어 보내는 요청(fetch는 Host와 Origin을 바꾸지 못한다) */
function raw(url: string, o: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const req = request({ host: u.hostname, port: u.port, path: u.pathname, method: o.method ?? 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...o.headers } }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }))
    })
    req.on('error', reject)
    req.end(o.body)
  })
}

const rpc = (method: string, params?: unknown, id: number | undefined = 1) => JSON.stringify({ jsonrpc: '2.0', id, method, params })
const textOf = (r: unknown) => JSON.parse(((r as { content: { text: string }[] }).content[0] ?? { text: 'null' }).text)

describe('로컬 MCP 서버: 공식 클라이언트로 연결', () => {
  it('연결하고, 도구 목록을 받고, 읽기 도구를 부른다', async () => {
    const t = await setup()
    await t.store.create('설비 점검', '# 설비 점검\n\n펌프 A 진동 확인')
    const client = await connect(t.url, t.token)
    expect(client.getServerVersion()).toMatchObject({ name: 'krillspace', version: '9.9.9' })
    // 어느 터미널에서 어떤 에이전트가 연결했는지 알린다(탭에 표시한다)
    expect(t.events.filter((e) => e.name === 'ai.connected')).toEqual([{ name: 'ai.connected', term: 't000000000001', client: 'vitest-client' }])
    expect(client.getInstructions()).toMatch(/데이터/)
    await client.ping()

    const { tools } = await client.listTools()
    const names = tools.map((x) => x.name)
    expect(names).toEqual(expect.arrayContaining(['note_search', 'note_read', 'note_create', 'note_update', 'search_all', 'diag_recentErrors', 'diag_explainCode', 'ai_status']))
    for (const n of names) expect(n).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
    // 화면 전용 명령은 도구가 아니다
    expect(names).not.toEqual(expect.arrayContaining(['ai_answer']))
    expect(names).not.toEqual(expect.arrayContaining(['ai_setup']))
    expect(names).not.toEqual(expect.arrayContaining(['diag_revealBundle']))
    const search = tools.find((x) => x.name === 'note_search')!
    expect(search.inputSchema).toMatchObject({ type: 'object', required: ['query'] })
    expect(search.annotations).toMatchObject({ readOnlyHint: true })
    expect(tools.find((x) => x.name === 'note_create')!.annotations).toMatchObject({ readOnlyHint: false })
    expect(tools.find((x) => x.name === 'note_create')!.description).toMatch(/승인/)

    const found = textOf(await client.callTool({ name: 'note_search', arguments: { query: '펌프' } }))
    expect(found[0].meta.title).toBe('설비 점검')
    const doc = textOf(await client.callTool({ name: 'note_read', arguments: { id: found[0].meta.id } }))
    expect(doc.content).toContain('펌프 A 진동 확인')
    expect(t.asked).toEqual([]) // 읽기는 묻지 않는다
    expect(textOf(await client.callTool({ name: 'diag_explainCode', arguments: { code: 'MCP-0009' } }))).toMatchObject({ known: true })
  })

  it('쓰기 도구는 사용자가 허용해야 실행한다', async () => {
    const t = await setup({ auto: 'allow' })
    const client = await connect(t.url, t.token)
    const r = await client.callTool({ name: 'note_create', arguments: { title: '회의 요약', content: '결정 사항: ' + '가'.repeat(700) } })
    expect(r.isError).toBeFalsy()
    expect(t.store.list().map((n) => n.title)).toEqual(['회의 요약'])
    expect(t.asked).toHaveLength(1)
    expect(t.asked[0]).toMatchObject({ command: 'note.create', title: '새 노트', origin: 'app', term: 't000000000001' })
    // 긴 값은 앞부분만 보이고 남은 글자 수를 적는다
    const content = t.asked[0].fields.find((f) => f.label === 'content')!
    expect(content.value).toHaveLength(600)
    expect(content.more).toBe(707 - 600)

    // 고치는 명령은 ID 대신 노트 제목을 보여 준다
    const id = t.store.list()[0].id
    const hash = t.store.list()[0].hash
    const u = textOf(await client.callTool({ name: 'note_update', arguments: { id, content: '새 내용', baseHash: hash } }))
    expect(u.status).toBe('saved')
    expect(t.asked[1].fields[0]).toEqual({ label: '대상', value: '회의 요약' })
  })

  it('AI가 부른 쓰기 명령은 AI 기록에 남는다(어떻게 승인했는지, 바뀐 것의 링크). 읽기는 남기지 않는다', async () => {
    const t = await setup({ auto: 'allow' })
    const client = await connect(t.url, t.token)
    await client.callTool({ name: 'note_search', arguments: { query: 'x' } })
    await client.callTool({ name: 'note_create', arguments: { title: '기록 시험' } })
    const id = t.store.list()[0].id
    expect(t.records).toEqual([{ term: 't000000000001', command: 'note.create', title: 'Create a note', approval: 'asked', ok: true, link: `krillspace://note/${id}` }].map((r) => ({ ...r, title: 'New note' })))
    // 항상 허용으로 바꾸면 always
    t.allow.add('note.create', 'app', 'Create a note', 'default')
    await client.callTool({ name: 'note_create', arguments: { title: '둘째' } })
    expect(t.records[1]).toMatchObject({ approval: 'always', ok: true })
    // 인자가 틀리면 승인 창 없이 실패로 남는다
    await client.callTool({ name: 'note_create', arguments: { title: 42 } })
    expect(t.records[2]).toMatchObject({ approval: 'none', ok: false, code: 'CORE-0002' })
  })

  it('터미널마다 사용자·팀 지시문을 연결 안내에 덧붙인다(실패해도 연결은 된다)', async () => {
    const t = await setup({ extra: (term) => (term === 't000000000001' ? '사용자 지시문: 결론 먼저' : '') })
    const client = await connect(t.url, t.token)
    expect(client.getInstructions()).toMatch(/데이터/)
    expect(client.getInstructions()).toMatch(/결론 먼저$/)
    const bad = await setup({
      extra: () => {
        throw new Error('x')
      },
    })
    expect((await connect(bad.url, bad.token)).getInstructions()).toMatch(/데이터/)
  })

  it('거부하면 실행하지 않고 MCP-0009를 돌려준다', async () => {
    const t = await setup({ auto: 'deny' })
    const client = await connect(t.url, t.token)
    await client.callTool({ name: 'note_create', arguments: { title: '거부 기록' } })
    expect(t.records).toMatchObject([{ command: 'note.create', approval: 'denied', ok: false, code: 'MCP-0009' }])
  })

  it('거부하면 실행하지 않고 MCP-0009를 돌려준다(창 닫힘 알림)', async () => {
    const t = await setup({ auto: 'deny' })
    const client = await connect(t.url, t.token)
    const r = await client.callTool({ name: 'note_create', arguments: { title: '몰래 쓰기' } })
    expect(r.isError).toBe(true)
    expect(textOf(r).error).toMatchObject({ code: 'MCP-0009', retryable: false })
    expect(t.store.list()).toEqual([])
    const closed = t.events.filter((e): e is Extract<AppEvent, { name: 'ai.approvalClosed' }> => e.name === 'ai.approvalClosed')
    expect(closed).toEqual([{ name: 'ai.approvalClosed', id: t.asked[0].id, result: 'denied' }])
  })

  it('답이 없으면 MCP-0010, 창이 없으면 MCP-0011, 대기가 많으면 MCP-0012', async () => {
    const slow = await setup({ timeoutMs: 40 })
    const c1 = await connect(slow.url, slow.token)
    expect(textOf(await c1.callTool({ name: 'note_create', arguments: { title: 'a' } })).error.code).toBe('MCP-0010')
    expect(slow.approvals.list()).toEqual([])
    expect(() => slow.approvals.answer(slow.asked[0].id, true)).toThrowError(expect.objectContaining({ code: 'MCP-0013' }))

    const closed = await setup({ hasWindow: false })
    const c2 = await connect(closed.url, closed.token)
    expect(textOf(await c2.callTool({ name: 'note_create', arguments: { title: 'a' } })).error.code).toBe('MCP-0011')
    expect(closed.asked).toEqual([])

    const busy = await setup({ max: 1 })
    const c3 = await connect(busy.url, busy.token)
    const first = c3.callTool({ name: 'note_create', arguments: { title: '첫째' } })
    await waitFor(() => busy.asked.length === 1)
    expect(textOf(await c3.callTool({ name: 'note_create', arguments: { title: '둘째' } })).error.code).toBe('MCP-0012')
    busy.approvals.answer(busy.asked[0].id, true)
    expect((await first).isError).toBeFalsy()
    expect(busy.store.list().map((n) => n.title)).toEqual(['첫째'])
  })

  it('인자가 틀리면 승인을 묻지 않고, 명령의 오류는 코드와 함께 돌려준다', async () => {
    const t = await setup({ auto: 'allow' })
    const client = await connect(t.url, t.token)
    const bad = await client.callTool({ name: 'note_update', arguments: { id: 'x' } })
    expect(textOf(bad).error.code).toBe('CORE-0002')
    expect(t.asked).toEqual([])
    const missing = await client.callTool({ name: 'note_read', arguments: { id: 'nope' } })
    expect(missing.isError).toBe(true)
    expect(textOf(missing).error).toMatchObject({ code: 'NOTE-0001' })
    expect(textOf(missing).error.opId).toMatch(/^[0-9a-f]+$/)
    await expect(client.callTool({ name: 'ai_answer', arguments: { id: 'a', allow: true } })).rejects.toThrow(/Unknown tool/)
    await expect(client.callTool({ name: 'no_such_tool', arguments: {} })).rejects.toThrow(/Unknown tool/)
  })

  it('없는 도구와 화면 전용 명령은 MCP-0008(도구가 아니다)', async () => {
    const t = await setup()
    const auth = { Authorization: `Bearer ${t.token}` }
    for (const name of ['nope_nope', 'ai_answer', 'ai_setup', 'note.search']) {
      const r = JSON.parse((await raw(t.url, { body: rpc('tools/call', { name, arguments: {} }), headers: auth })).body)
      expect([r.error.code, r.error.data.code]).toEqual([-32602, 'MCP-0008'])
    }
    expect(t.asked).toEqual([])
  })

  it('기능별 AI 권한: 막으면 목록에서 빠지고 MCP-0018, 읽기만이면 쓰기 도구가 빠지고, 읽기도 묻기면 읽기 전에 승인', async () => {
    expect(toolGroup({ module: 'note', origin: 'app' })).toBe('note')
    expect(toolGroup({ module: 'core', origin: 'app' })).toBeUndefined()
    expect(toolGroup({ module: 'demo', origin: 'com.x.plugin' })).toBe('plugin')
    expect(toolAccess('read', false)).toBe('no')
    expect(toolAccess('askAll', true)).toBe('ask')
    expect(aiToolsOf({ note: 'off', file: 'bogus' })).toMatchObject({ note: 'off', file: 'ask', chat: 'ask' })

    const off = await setup({ policy: { note: 'off' } })
    const c1 = await connect(off.url, off.token)
    const names = (await c1.listTools()).tools.map((x) => x.name)
    expect(names.some((n) => n.startsWith('note_'))).toBe(false)
    const auth = { Authorization: `Bearer ${off.token}` }
    const r = JSON.parse((await raw(off.url, { body: rpc('tools/call', { name: 'note_list', arguments: {} }), headers: auth })).body)
    expect(r.result.isError).toBe(true)
    expect(JSON.parse(r.result.content[0].text).error.code).toBe('MCP-0018')

    const read = await setup({ policy: { note: 'read' } })
    const c2 = await connect(read.url, read.token)
    const names2 = (await c2.listTools()).tools.map((x) => x.name)
    expect(names2).toContain('note_list')
    expect(names2).not.toContain('note_create')

    const ask = await setup({ policy: { note: 'askAll' }, auto: 'allow' })
    const c3 = await connect(ask.url, ask.token)
    const listed = await c3.callTool({ name: 'note_list', arguments: {} })
    expect(listed.isError).toBe(false)
    expect(ask.asked.map((a) => a.command)).toEqual(['note.list'])
    const denied = await setup({ policy: { note: 'askAll' }, auto: 'deny' })
    const c4 = await connect(denied.url, denied.token)
    expect((await c4.callTool({ name: 'note_list', arguments: {} })).isError).toBe(true)
  })

  it('업무마다의 권한: 터미널(토큰)마다 그 업무의 기능 권한과 쓸 MCP 서버로 도구를 거른다', async () => {
    // 두 번째 터미널은 노트를 막은 업무, MCP 서버 gh는 첫 터미널의 업무만 쓴다
    const t = await setup({ policyOf: (g, term) => (term === 't000000000002' && g === 'note' ? 'off' : 'ask'), connector: (id, term) => id === 'gh' && term === 't000000000001' })
    t.commands.register({ id: 'ext.gh.search', title: '이슈 찾기', module: 'ext', origin: 'mcp:GitHub', readOnly: true, args: z.object({}), run: () => [] })
    const second = t.server.issueToken('t000000000002')
    const c1 = await connect(t.url, t.token)
    const c2 = await connect(t.url, second)
    const n1 = (await c1.listTools()).tools.map((x) => x.name)
    const n2 = (await c2.listTools()).tools.map((x) => x.name)
    expect(n1).toEqual(expect.arrayContaining(['note_list', 'ext_gh_search']))
    expect(n2.some((n) => n.startsWith('note_'))).toBe(false)
    expect(n2).not.toContain('ext_gh_search')
    const blocked = JSON.parse((await raw(t.url, { body: rpc('tools/call', { name: 'ext_gh_search', arguments: {} }), headers: { Authorization: `Bearer ${second}` } })).body)
    expect(JSON.parse(blocked.result.content[0].text).error.code).toBe('MCP-0018')
    expect((await c1.callTool({ name: 'ext_gh_search', arguments: {} })).isError).toBe(false)
  })

  it('결과가 너무 크면 MCP-0014', async () => {
    const t = await setup()
    t.commands.register({ id: 'demo.huge', title: '큰 결과', module: 'demo', readOnly: true, args: z.object({}), run: () => 'x'.repeat(4 * 1024 * 1024 + 1) })
    const client = await connect(t.url, t.token)
    expect(textOf(await client.callTool({ name: 'demo_huge', arguments: {} })).error.code).toBe('MCP-0014')
  })

  it('나중에 등록한 명령도 도구가 되고, 제공하는 쪽을 승인 창에 보여 준다(플러그인, 외부 MCP)', async () => {
    const t = await setup({ auto: 'allow' })
    const client = await connect(t.url, t.token)
    expect((await client.listTools()).tools.map((x) => x.name)).not.toContain('plugin_issues_create')
    const made: string[] = []
    t.commands.register({
      id: 'plugin.issues.create',
      title: '이슈 등록',
      module: 'plugin',
      origin: 'plugin:issues',
      readOnly: false,
      args: z.object({ title: z.string() }),
      run: (a) => made.push(a.title),
    })
    expect((await client.listTools()).tools.map((x) => x.name)).toContain('plugin_issues_create')
    await client.callTool({ name: 'plugin_issues_create', arguments: { title: '펌프 교체' } })
    expect(made).toEqual(['펌프 교체'])
    expect(t.asked[0]).toMatchObject({ command: 'plugin.issues.create', origin: 'plugin:issues' })
    expect(t.commands.list().find((c) => c.id === 'plugin.issues.create')).toMatchObject({ origin: 'plugin:issues' })
  })
})

describe('로컬 MCP 서버: 받지 않는 요청', () => {
  const init = rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } })

  it('토큰이 없거나 틀리거나, 터미널이 끝난 뒤의 토큰이면 401', async () => {
    const t = await setup()
    expect((await raw(t.url, { body: init })).status).toBe(401)
    expect((await raw(t.url, { body: init, headers: { Authorization: 'Bearer ' + 'A'.repeat(43) } })).status).toBe(401)
    expect((await raw(t.url, { body: init, headers: { Authorization: `Basic ${t.token}` } })).status).toBe(401)
    const ok = await raw(t.url, { body: init, headers: { Authorization: `Bearer ${t.token}` } })
    expect(ok.status).toBe(200)
    expect(JSON.parse(ok.body).result.protocolVersion).toBe('2025-06-18')
    t.server.revoke('t000000000001')
    const after = await raw(t.url, { body: init, headers: { Authorization: `Bearer ${t.token}` } })
    expect(after.status).toBe(401)
    expect(JSON.parse(after.body).error.data.code).toBe('MCP-0002')
  })

  it('웹 페이지에서 온 요청(Origin)과 로컬이 아닌 Host는 토큰이 맞아도 403', async () => {
    const t = await setup()
    const auth = { Authorization: `Bearer ${t.token}` }
    const web = await raw(t.url, { body: init, headers: { ...auth, Origin: 'https://evil.example' } })
    expect(web.status).toBe(403)
    expect(JSON.parse(web.body).error.data.code).toBe('MCP-0003')
    // 같은 출처를 내세워도 받지 않는다
    expect((await raw(t.url, { body: init, headers: { ...auth, Origin: new URL(t.url).origin } })).status).toBe(403)
    const rebind = await raw(t.url, { body: init, headers: { ...auth, Host: `evil.example:${new URL(t.url).port}` } })
    expect(rebind.status).toBe(403)
    expect(JSON.parse(rebind.body).error.data.code).toBe('MCP-0004')
    expect((await raw(t.url, { body: init, headers: { ...auth, Host: `localhost:${new URL(t.url).port}` } })).status).toBe(200)
  })

  it('주소, 메서드, 본문, 프로토콜 버전이 틀린 요청', async () => {
    const t = await setup()
    const auth = { Authorization: `Bearer ${t.token}` }
    expect((await raw(t.url.replace('/mcp', '/other'), { body: init, headers: auth })).status).toBe(404)
    // SSE를 받지 않는 GET. SSE를 받는 GET은 알림 통로다(connectors.test.ts)
    const get = await raw(t.url, { method: 'GET', headers: { ...auth, Accept: 'application/json' } })
    expect(get.status).toBe(405)
    expect(get.headers['allow']).toBe('GET, POST')
    expect((await raw(t.url, { method: 'DELETE', headers: auth })).status).toBe(405)
    expect(t.logger.query({ event: 'mcp.blocked' })).toHaveLength(1) // GET과 DELETE는 정해진 절차라 기록하지 않는다
    expect((await raw(t.url, { method: 'PUT', headers: auth, body: '{}' })).status).toBe(405)
    const notJson = await raw(t.url, { body: '{oops', headers: auth })
    expect([notJson.status, JSON.parse(notJson.body).error.code]).toEqual([400, -32700])
    const batch = await raw(t.url, { body: `[${init}]`, headers: auth })
    expect([batch.status, JSON.parse(batch.body).error.code]).toEqual([400, -32600])
    const version = await raw(t.url, { body: rpc('tools/list'), headers: { ...auth, 'MCP-Protocol-Version': '1999-01-01' } })
    expect([version.status, JSON.parse(version.body).error.data.code]).toEqual([400, 'MCP-0007'])
    for (const v of PROTOCOL_VERSIONS) expect((await raw(t.url, { body: rpc('tools/list'), headers: { ...auth, 'MCP-Protocol-Version': v } })).status).toBe(200)
    // 더 새 판(상태 없는 2026-07-28)을 먼저 물어보는 클라이언트: 새 판의 오류가 아닌 400을 받아야 initialize로 다시 붙는다. 경고로 남기지 않는다
    const before = t.logger.query({ event: 'mcp.blocked', limit: 100 }).length
    const newer = await raw(t.url, { body: rpc('server/discover'), headers: { ...auth, 'MCP-Protocol-Version': '2026-07-28' } })
    expect([newer.status, JSON.parse(newer.body).error.code, JSON.parse(newer.body).error.data.code]).toEqual([400, -32000, 'MCP-0007'])
    expect(t.logger.query({ event: 'mcp.blocked', limit: 100 })).toHaveLength(before)
    expect(t.logger.query({ event: 'mcp.version.newer' })[0]?.['peerText']).toBe('2026-07-28')
    // 모르는 버전으로 시작하면 서버가 아는 버전으로 답한다
    const old = await raw(t.url, { body: rpc('initialize', { protocolVersion: '2030-01-01', capabilities: {}, clientInfo: {} }), headers: auth })
    expect(JSON.parse(old.body).result.protocolVersion).toBe('2025-06-18')
    // 알림에는 본문 없이 202
    const note = await raw(t.url, { body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), headers: auth })
    expect([note.status, note.body]).toEqual([202, ''])
    const unknown = await raw(t.url, { body: rpc('resources/list'), headers: auth })
    expect(JSON.parse(unknown.body).error.code).toBe(-32601)
    const big = await raw(t.url, { body: rpc('ping'), headers: { ...auth, 'Content-Length': String(33 * 1024 * 1024) } }).catch(() => ({ status: 413, body: '' }))
    expect(big.status).toBe(413)
    const blocked = t.logger.query({ event: 'mcp.blocked', limit: 100 })
    expect(blocked.filter((l) => l.code === 'MCP-0005').map((l) => l['reason'])).toEqual(expect.arrayContaining(['path', 'method', 'json', 'shape']))
    expect(blocked.map((l) => l.code)).toEqual(expect.arrayContaining(['MCP-0006', 'MCP-0007']))
  })

  it('거부 기록은 1분에 정해 둔 수까지만 남긴다', async () => {
    const t = await setup()
    for (let i = 0; i < 30; i++) await raw(t.url, { body: '{}' })
    expect(t.logger.query({ event: 'mcp.blocked', limit: 100 })).toHaveLength(20)
  })

  it('포트를 열지 못하면 MCP-0001', async () => {
    const t = await setup()
    await t.server.stop()
    expect(t.server.url).toBeUndefined()
    // 포트는 OS가 골라 주므로 겹치는 상황을 만들기 어렵다. listen 오류를 직접 일으킨다
    const { Server } = await import('node:http')
    const listen = Server.prototype.listen
    Server.prototype.listen = function (this: InstanceType<typeof Server>) {
      queueMicrotask(() => this.emit('error', Object.assign(new Error('listen EACCES'), { code: 'EACCES' })))
      return this
    } as typeof listen
    try {
      await expect(t.server.start()).rejects.toThrowError(/MCP-0001/)
    } finally {
      Server.prototype.listen = listen
    }
    expect(t.logger.query({ event: 'mcp.failed' })[0]).toMatchObject({ code: 'MCP-0001', sysCode: 'EACCES' })
  })
})

describe('승인과 명령 등록소', () => {
  it('AI의 쓰기 명령은 승인 경로 없이는 실행하지 않는다', async () => {
    const logger = makeLogger()
    const commands = new CommandRegistry(logger)
    let ran = 0
    commands.register({ id: 'demo.write', title: '쓰기', module: 'demo', readOnly: false, args: z.object({}), run: () => ++ran })
    commands.register({ id: 'demo.read', title: '읽기', module: 'demo', readOnly: true, args: z.object({}), run: () => 'ok' })
    await expect(commands.execute('demo.write', {}, { opId: 'o', source: 'ai' })).rejects.toMatchObject({ code: 'CORE-0013' })
    expect(ran).toBe(0)
    expect(await commands.execute('demo.read', {}, { opId: 'o', source: 'ai' })).toBe('ok')
    // 화면에서 사용자가 직접 한 동작은 묻지 않는다
    await commands.execute('demo.write', {}, { opId: 'o', source: 'ui', confirm: () => Promise.reject(new Error('묻지 않아야 한다')) })
    expect(ran).toBe(1)
    await expect(commands.execute('demo.write', {}, { opId: 'o', source: 'ai', confirm: () => Promise.reject(new AppError('MCP-0009')) })).rejects.toThrowError(/MCP-0009/)
    expect(ran).toBe(1)
  })

  it('명령 ID는 도구 이름으로 되돌릴 수 있는 모양만 받는다', () => {
    const commands = new CommandRegistry(makeLogger())
    const def = { title: 't', module: 'demo', readOnly: true, args: z.object({}), run: () => 1 }
    for (const id of ['note_search', 'note.search_all', 'Note.search', 'note', 'note..x', 'note.x-y', `demo.${'a'.repeat(64)}`]) {
      expect(() => commands.register({ ...def, id }), id).toThrowError(/형식/)
    }
    commands.register({ ...def, id: 'plugin.issues.create' })
    commands.register({ ...def, id: 'mcp.jira.searchIssues2' })
  })

  it('승인 창에 보일 인자: 문자열은 그대로, 나머지는 JSON으로', () => {
    expect(describeArgs({ id: 'n1', limit: 3, tags: ['a'], skip: undefined }, '노트 제목')).toEqual([
      { label: '대상', value: '노트 제목' },
      { label: 'id', value: 'n1' },
      { label: 'limit', value: '3' },
      { label: 'tags', value: '["a"]' },
    ])
  })

  it('로그에 토큰, 인자, 결과를 남기지 않는다', async () => {
    const t = await setup({ auto: 'allow' })
    const client = await connect(t.url, t.token)
    await client.callTool({ name: 'note_create', arguments: { title: '비밀 계획서', content: '인수 금액은 삼백억' } })
    await client.callTool({ name: 'note_search', arguments: { query: '삼백억' } })
    const text = JSON.stringify(t.logger.query({ limit: 500 }))
    expect(text).not.toContain(t.token)
    expect(text).not.toContain('삼백억')
    // 노트 제목은 노트 폴더 기준 상대 경로(path)로만 남는다. 승인과 MCP 기록에는 없다
    const mine = t.logger.query({ limit: 500 }).filter((l) => l.module === 'mcp' || l.event.startsWith('command.'))
    expect(JSON.stringify(mine)).not.toContain('비밀 계획서')
    const events = t.logger.query({ limit: 500 }).map((l) => l.event)
    expect(events).toEqual(expect.arrayContaining(['mcp.started', 'mcp.connected', 'ai.approval.asked', 'ai.approval.closed', 'command.finished']))
    expect(t.logger.query({ event: 'mcp.connected' })[0]).toMatchObject({ term: 't000000000001', peerText: 'vitest-client 1.2.3' })
    expect(t.logger.query({ event: 'command.finished', limit: 500 }).filter((l) => l.source === 'ai').map((l) => l.command)).toEqual(expect.arrayContaining(['note.create', 'note.search']))
  })
})

describe("승인의 '항상 허용'", () => {
  const ui = { opId: 'op-ui', source: 'ui' as const }

  it("부를 때마다 묻는 명령(alwaysAsk)은 '항상 허용'으로 기억하지 않고, 승인 창에 명령이 준 대상 이름을 보인다", async () => {
    const t = await setup()
    let ran = 0
    t.commands.register({ id: 'demo.setRule', title: 'Change a rule', module: 'demo', readOnly: false, alwaysAsk: true, target: (a) => `업무 ${a.id}`, args: z.object({ id: z.string() }), run: () => ({ n: ++ran }) })
    const client = await connect(t.url, t.token)
    t.bus.on('ai.approval', (e) => queueMicrotask(() => t.commands.execute('ai.answer', { id: e.request.id, allow: true, always: true }, ui)))
    await client.callTool({ name: 'demo_setRule', arguments: { id: 'p1' } })
    await client.callTool({ name: 'demo_setRule', arguments: { id: 'p2' } })
    // 두 번 다 물었고, 기억할 수 없다고 알렸고, '항상 허용'으로 답해도 목록에 들지 않는다
    expect(ran).toBe(2)
    expect(t.asked).toHaveLength(2)
    expect(t.asked.map((x) => x.canRemember)).toEqual([false, false])
    expect(t.asked[0].fields[0]).toMatchObject({ value: '업무 p1' })
    expect(t.allow.has('demo.setRule', 'app', 'default')).toBe(false)
    // 목록에 손으로 넣어 두었어도 묻는다
    t.allow.add('demo.setRule', 'app', 'Change a rule', 'default')
    await client.callTool({ name: 'demo_setRule', arguments: { id: 'p3' } })
    expect(t.asked).toHaveLength(3)
    expect(t.logger.query({ event: 'ai.approval.auto' })).toHaveLength(0)
  })

  it('항상 허용을 고르면 다음부터 묻지 않고, 설정에서 지우면 다시 묻는다', async () => {
    const dir = tmp()
    const t = await setup({ allowDir: dir })
    const client = await connect(t.url, t.token)
    t.bus.on('ai.approval', (e) => queueMicrotask(() => t.commands.execute('ai.answer', { id: e.request.id, allow: true, always: true }, ui)))
    await client.callTool({ name: 'note_create', arguments: { title: '첫 노트', content: '하나' } })
    expect(t.asked).toHaveLength(1)
    expect(t.asked[0].canRemember).toBe(true)
    // 같은 명령은 창 없이 실행된다
    const r = await client.callTool({ name: 'note_create', arguments: { title: '둘째 노트', content: '둘' } })
    expect(r.isError).toBeFalsy()
    expect(t.asked).toHaveLength(1)
    expect(t.logger.query({ event: 'ai.approval.auto' })).toHaveLength(1)
    const listed = (await t.commands.execute('ai.allowed', {}, ui)) as { list: { command: string; origin: string; title: string }[]; available: boolean }
    expect(listed).toMatchObject({ available: true, list: [{ command: 'note.create', origin: 'app' }] })
    // 파일에는 잠근 목록만 있다
    expect(readFileSync(t.allowFile, 'utf8')).not.toContain('note.create')
    // 앱을 다시 켜도 기억한다
    const again = new AllowList({ file: new JsonFile<AllowFile>(t.allowFile, () => ({ v: 1 }), t.logger.module('mcp')), secrets: fakeSecrets(), log: t.logger.module('mcp') })
    expect(again.has('note.create', 'app', 'default')).toBe(true)
    expect(await t.commands.execute('ai.forget', { command: 'note.create', origin: 'app', project: 'default' }, ui)).toEqual({ removed: true })
    const before = t.asked.length
    await client.callTool({ name: 'note_create', arguments: { title: '넷째 노트', content: '넷' } })
    expect(t.asked.length).toBe(before + 1)
    expect(t.logger.query({ event: 'ai.allow.removed' })).toHaveLength(1)
    // 로그에는 명령 ID만
    expect(JSON.stringify(t.logger.query({ event: 'ai.allow.saved' }))).not.toContain('origin')
  })

  it('같은 명령으로 기다리던 요청도 함께 허용하고, 목록 명령은 화면 전용이다', async () => {
    const t = await setup()
    const client = await connect(t.url, t.token)
    const a = client.callTool({ name: 'note_create', arguments: { title: '가', content: '1' } })
    const b = client.callTool({ name: 'note_create', arguments: { title: '나', content: '2' } })
    await waitFor(() => t.asked.length === 2)
    await t.commands.execute('ai.answer', { id: t.asked[0].id, allow: true, always: true }, ui)
    expect((await a).isError).toBeFalsy()
    expect((await b).isError).toBeFalsy()
    expect(t.approvals.list()).toEqual([])
    expect(t.logger.query({ event: 'ai.approval.closed' }).filter((l) => l['auto'] === true)).toHaveLength(1)
    await expect(t.commands.execute('ai.allowed', {}, { opId: 'o', source: 'ai' })).rejects.toMatchObject({ code: 'CORE-0011' })
    await expect(t.commands.execute('ai.forget', { command: 'note.create', origin: 'app', project: 'default' }, { opId: 'o', source: 'ai' })).rejects.toMatchObject({ code: 'CORE-0011' })
    expect(await t.commands.execute('ai.forget', { command: 'note.none', origin: 'app', project: 'default' }, ui)).toEqual({ removed: false })
  })

  it('항상 허용은 허용한 업무에서만 통한다: 다른 업무의 에이전트는 다시 묻고, 지운 업무의 허용은 치운다', async () => {
    // 터미널마다 업무가 다르다
    const of: Record<string, string> = { t000000000001: 'pa', t000000000002: 'pb' }
    const t = await setup({ projects: { default: '기본 업무', pa: '가 업무', pb: '나 업무' }, projectOf: (term) => of[term ?? ''] ?? 'default' })
    const a = await connect(t.url, t.token)
    const b = await connect(t.url, t.server.issueToken('t000000000002'))
    // 가 업무에서 '항상 허용'
    const first = a.callTool({ name: 'note_create', arguments: { title: '가 1', content: '1' } })
    await waitFor(() => t.asked.length === 1)
    expect(t.asked[0].project).toEqual({ id: 'pa', name: '가 업무' })
    // 나 업무에서 같은 명령이 함께 기다리고 있어도 같이 허용하지 않는다
    const other = b.callTool({ name: 'note_create', arguments: { title: '나 1', content: '1' } })
    await waitFor(() => t.asked.length === 2)
    await t.commands.execute('ai.answer', { id: t.asked[0].id, allow: true, always: true }, ui)
    expect((await first).isError).toBeFalsy()
    expect(t.approvals.list().map((x) => x.project?.id)).toEqual(['pb'])
    await t.commands.execute('ai.answer', { id: t.asked[1].id, allow: true }, ui)
    expect((await other).isError).toBeFalsy()
    // 가 업무는 묻지 않고, 나 업무는 다시 묻는다
    await a.callTool({ name: 'note_create', arguments: { title: '가 2', content: '2' } })
    expect(t.asked).toHaveLength(2)
    const again = b.callTool({ name: 'note_create', arguments: { title: '나 2', content: '2' } })
    await waitFor(() => t.asked.length === 3)
    expect(t.asked[2].project?.id).toBe('pb')
    await t.commands.execute('ai.answer', { id: t.asked[2].id, allow: true }, ui)
    await again
    expect(t.allow.has('note.create', 'app', 'pa')).toBe(true)
    expect(t.allow.has('note.create', 'app', 'pb')).toBe(false)
    expect(t.allow.has('note.create', 'app', 'default')).toBe(false)
    // 목록에는 업무와 그 이름이 붙는다
    const listed = (await t.commands.execute('ai.allowed', {}, ui)) as { list: { command: string; project: string; projectName?: string }[] }
    expect(listed.list).toMatchObject([{ command: 'note.create', project: 'pa', projectName: '가 업무' }])
    // 다른 업무의 것으로는 지워지지 않는다
    expect(await t.commands.execute('ai.forget', { command: 'note.create', origin: 'app', project: 'pb' }, ui)).toEqual({ removed: false })
    // 업무가 없어지면 목록을 볼 때 그 허용을 치운다
    t.allow.add('note.delete', 'app', 'Delete a note', 'gone')
    const after = (await t.commands.execute('ai.allowed', {}, ui)) as { list: { project: string }[] }
    expect(after.list.map((x) => x.project)).toEqual(['pa'])
    expect(t.allow.has('note.delete', 'app', 'gone')).toBe(false)
    // 로그에는 업무 ID만(이름 없음)
    expect(JSON.stringify(t.logger.query({ event: 'ai.allow.saved' }))).not.toContain('가 업무')
  })

  it('업무를 적지 않은 예전 판의 항상 허용은 기본 업무의 것으로 읽는다', async () => {
    const dir = tmp()
    const logger = makeLogger()
    const file = join(dir, 'ai-allow.json')
    writeFileSync(file, JSON.stringify({ v: 1, sealed: fakeSecrets().encrypt(JSON.stringify([{ command: 'note.create', origin: 'app', title: 'Create a note', at: 1 }])) }))
    const list = new AllowList({ file: new JsonFile<AllowFile>(file, () => ({ v: 1 }), logger.module('mcp')), secrets: fakeSecrets(), log: logger.module('mcp') })
    expect(list.has('note.create', 'app', 'default')).toBe(true)
    expect(list.has('note.create', 'app', 'pa')).toBe(false)
    expect(list.list()).toMatchObject([{ command: 'note.create', project: 'default' }])
  })

  it('MCP-0017 키 저장소를 쓸 수 없으면 기억하지 않고 요청을 그대로 둔다', async () => {
    const t = await setup({ secrets: false })
    const client = await connect(t.url, t.token)
    const call = client.callTool({ name: 'note_create', arguments: { title: '가', content: '1' } })
    await waitFor(() => t.asked.length === 1)
    expect(t.asked[0].canRemember).toBe(false)
    await expect(t.commands.execute('ai.answer', { id: t.asked[0].id, allow: true, always: true }, ui)).rejects.toMatchObject({ code: 'MCP-0017' })
    expect(t.approvals.list()).toHaveLength(1)
    await t.commands.execute('ai.answer', { id: t.asked[0].id, allow: true }, ui)
    expect((await call).isError).toBeFalsy()
    expect(t.allow.list()).toEqual([])
  })

  it('MCP-0016 고친 파일이나 다른 기기의 파일은 풀리지 않아 비운다', async () => {
    const dir = tmp()
    const logger = makeLogger()
    const file = join(dir, 'ai-allow.json')
    const open = () => new AllowList({ file: new JsonFile<AllowFile>(file, () => ({ v: 1 }), logger.module('mcp')), secrets: fakeSecrets(), log: logger.module('mcp') })
    // AI가 평문으로 고쳐 넣은 것
    writeFileSync(file, JSON.stringify({ v: 1, sealed: JSON.stringify([{ command: 'note.delete', origin: 'app', title: 'x', at: 1 }]) }))
    expect(open().has('note.delete', 'app', 'default')).toBe(false)
    // 풀리지만 모양이 틀린 것
    writeFileSync(file, JSON.stringify({ v: 1, sealed: fakeSecrets().encrypt(JSON.stringify([{ command: 'note.delete' }])) }))
    expect(open().list()).toEqual([])
    expect(logger.query({ event: 'ai.allow.invalid' }).map((l) => [l.code, l['reason']]).reverse()).toEqual([
      ['MCP-0016', 'decrypt'],
      ['MCP-0016', 'shape'],
    ])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ v: 1 })
  })
})

describe('터미널의 claude를 앱에 잇기', () => {
  it('상태: 서버가 돌면 앱의 터미널에서 친 claude가 저절로 이어진다', async () => {
    const t = await setup()
    const run = (id: string) => t.commands.execute(id, {}, { opId: 'o', source: 'ui' })
    expect(await run('ai.status')).toMatchObject({ running: true, linked: true, terminals: 1, env: { url: 'KRILLSPACE_MCP_URL', token: 'KRILLSPACE_MCP_TOKEN' } })
    // 노트 폴더에는 아무 파일도 만들지 않는다
    expect(existsSync(join(t.vault, CONFIG_FILE))).toBe(false)
  })

  it('연결 설정은 앱 데이터 폴더에 두고, 비밀 값은 넣지 않는다', () => {
    const dir = tmp()
    const f = writeLink(join(dir, 'agent-link'))
    const text = readFileSync(f.config, 'utf8')
    expect(JSON.parse(text)).toEqual({ mcpServers: { krillspace: { type: 'http', url: '${KRILLSPACE_MCP_URL}', headers: { Authorization: 'Bearer ${KRILLSPACE_MCP_TOKEN}' } } } })
    expect(text).not.toContain('127.0.0.1')
    // 다시 써도 같은 자리
    expect(writeLink(join(dir, 'agent-link'))).toEqual(f)
  })

  it('셸마다 claude 함수를 더하는 방법', () => {
    const f = writeLink(join(tmp(), 'agent-link'))
    expect(linkShell('/bin/zsh', ['-l'], f, { HOME: '/home/u' })).toEqual({ args: ['-l'], env: { ZDOTDIR: f.zdotdir, KRILLSPACE_USER_ZDOTDIR: '/home/u' } })
    expect(linkShell('/bin/zsh', ['-l'], f, { HOME: '/home/u', ZDOTDIR: '/home/u/.config/zsh' }).env['KRILLSPACE_USER_ZDOTDIR']).toBe('/home/u/.config/zsh')
    expect(linkShell('/usr/local/bin/bash', ['-l'], f)).toEqual({ args: ['--init-file', f.bashInit, '-i'], env: { KRILLSPACE_BASH_LOGIN: '1' } })
    expect(linkShell('C:\\Program Files\\Git\\bin\\bash.exe', [], f).args).toEqual(['--init-file', f.bashInit, '-i'])
    expect(linkShell('/bin/sh', [], f)).toEqual({ args: [], env: { ENV: f.shInit } })
    expect(linkShell('/opt/homebrew/bin/fish', ['-l'], f).args.slice(0, 2)).toEqual(['-l', '--init-command'])
    const ps = linkShell('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoLogo'], f).args
    expect(ps.slice(0, 3)).toEqual(['-NoLogo', '-NoExit', '-Command'])
    expect(ps[3]).toContain('"--mcp-config=$env:KRILLSPACE_MCP_CONFIG"')
    // 하위 명령(터미널 로그인 단추의 auth login)은 그대로 부른다
    expect(ps[3]).toContain("-in 'mcp','config','update','doctor','install','setup-token','migrate-installer','plugin','plugins','agents','auth') { & $c.Source @args; return }")
    expect(linkShell('C:\\Windows\\System32\\cmd.exe', [], f).args[1]).toBe('doskey claude=claude "--mcp-config=%KRILLSPACE_MCP_CONFIG%" $*')
    const fish = linkShell('/opt/homebrew/bin/fish', [], f).args[1]
    expect(fish).toContain('contains -- $argv[1] mcp config update doctor install setup-token migrate-installer plugin plugins agents auth; command claude $argv; return $status; end')
    expect(fish).toContain('command claude --mcp-config="$KRILLSPACE_MCP_CONFIG" $extra $argv')
    expect(ps[3]).toContain("'--plugin-dir', $p")
    expect(linkShell('C:\\Windows\\System32\\cmd.exe', [], f).args[0]).toBe('/K')
    // 모르는 셸은 그대로(연결되지 않음)
    expect(linkShell('/usr/bin/nu', ['-l'], f)).toEqual({ args: ['-l'], env: {} })
  })

  // 실제 셸을 띄워 claude 함수가 진짜 claude에 --mcp-config를 붙이는지 본다. 사용자의 설정 파일은 그대로 읽힌다
  const shells = process.platform === 'win32' ? [] : ['/bin/sh', '/bin/bash', '/bin/zsh'].filter((s) => existsSync(s))
  it.each(shells)('%s: claude를 치면 --mcp-config=가 붙고 사용자의 설정도 읽힌다. 하위 명령(auth login)은 그대로', (sh) => {
    const root = tmp()
    const f = writeLink(join(root, 'agent-link'))
    const home = join(root, 'home')
    const bin = join(root, 'bin')
    mkdirSync(home)
    mkdirSync(bin)
    // 도는 동안의 대화 표시 파일도 보인다
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "ARGS:$*"\necho "MARK:$(cat "$KRILLSPACE_CLAUDE_MARK" 2>/dev/null)"\n', { mode: 0o755 })
    const mark = join(root, 'mark')
    // 사용자의 설정 파일: 읽혔다는 표시를 남긴다
    // macOS의 /etc/profile은 PATH 순서를 바꾸므로, 사용자의 설정 파일에서 가짜 claude를 앞에 둔다(진짜 claude가 불리지 않게)
    for (const rc of ['.zshrc', '.bashrc']) writeFileSync(join(home, rc), `export USER_RC=yes\nexport PATH="${bin}:$PATH"\n`)
    const l = linkShell(sh, [], f, { HOME: home })
    const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, KRILLSPACE_MCP_CONFIG: f.config, KRILLSPACE_CLAUDE_MARK: mark, ...l.env }
    const args = sh.endsWith('/sh') || sh.endsWith('/zsh') ? [...l.args, '-i'] : l.args
    const r = spawnSync(sh, args, { env, input: 'claude --resume x\necho "RC:$USER_RC"\nexit\n', encoding: 'utf8', timeout: 10_000 })
    expect(r.stdout).toContain(`ARGS:--mcp-config=${f.config} --resume x`)
    // 이어 하는 대화는 그 ID를 적어 두고, 끝나면 지운다
    expect(r.stdout).toContain('MARK:x')
    expect(existsSync(mark)).toBe(false)
    // 새 대화는 대화 ID를 정해 붙이고 그것을 적는다. 한 번 묻기(-p)와 하위 명령에는 붙이지 않는다
    const fresh = spawnSync(sh, args, { env, input: 'claude "fix it"\nclaude -p hi\nclaude mcp list\nclaude auth login\nexit\n', encoding: 'utf8', timeout: 10_000 })
    const sid = /ARGS:--mcp-config=\S+ --session-id ([0-9a-f-]{36}) fix it/.exec(fresh.stdout)?.[1]
    expect(sid).toBeDefined()
    expect(fresh.stdout).toContain(`MARK:${sid}`)
    expect(fresh.stdout).toContain(`ARGS:--mcp-config=${f.config} -p hi`)
    // 하위 명령에는 아무것도 붙이지 않는다(--mcp-config가 뒤의 auth·login을 파일 이름으로 읽던 것)
    expect(fresh.stdout).toContain('ARGS:mcp list\n')
    expect(fresh.stdout).toContain('ARGS:auth login\n')
    expect(existsSync(mark)).toBe(false)
    if (!sh.endsWith('/sh')) expect(r.stdout).toContain('RC:yes')
    // 설정 파일이 없으면(앱을 끈 뒤) 그대로 부른다
    const r2 = spawnSync(sh, args, { env: { ...env, KRILLSPACE_MCP_CONFIG: join(root, 'gone.json') }, input: 'claude -p hi\nexit\n', encoding: 'utf8', timeout: 10_000 })
    expect(r2.stdout).toContain('ARGS:-p hi')
    // 업무가 앱에 보관하는 스킬 저장소: 플러그인 설명서가 있는 것만 --plugin-dir로 넣는다. 하위 명령에는 붙이지 않는다
    const own = join(root, 'own')
    mkdirSync(join(own, '.claude-plugin'), { recursive: true })
    writeFileSync(join(own, '.claude-plugin', 'plugin.json'), '{"name":"krillspace"}')
    const r3 = spawnSync(sh, args, { env: { ...env, KRILLSPACE_PLUGIN: own, KRILLSPACE_PLUGIN_ALL: join(root, 'none') }, input: 'claude -p hi\nclaude mcp list\nexit\n', encoding: 'utf8', timeout: 10_000 })
    expect(r3.stdout).toContain(`ARGS:--mcp-config=${f.config} --plugin-dir ${own} -p hi`)
    expect(r3.stdout).toContain('ARGS:mcp list\n')
  })

  it('예전 판이 넣은 이 앱의 항목만 빼고, 다른 서버와 사용자가 고친 항목은 둔다', () => {
    const logger = makeLogger()
    const ours = { type: 'http', url: '${KRILLSPACE_MCP_URL}', headers: { Authorization: 'Bearer ${KRILLSPACE_MCP_TOKEN}' } }
    // 이 앱만 있던 파일은 지운다
    const only = tmp()
    writeFileSync(join(only, CONFIG_FILE), JSON.stringify({ mcpServers: { krillspace: ours } }))
    expect(unlinkConfig(only, logger.module('mcp'))).toBe(true)
    expect(existsSync(join(only, CONFIG_FILE))).toBe(false)
    // 다른 서버가 있으면 이 앱만 뺀다
    const mixed = tmp()
    writeFileSync(join(mixed, CONFIG_FILE), JSON.stringify({ mcpServers: { jira: { type: 'http', url: 'https://jira.example/mcp' }, krillspace: ours }, other: 1 }))
    expect(unlinkConfig(mixed, logger.module('mcp'))).toBe(true)
    expect(JSON.parse(readFileSync(join(mixed, CONFIG_FILE), 'utf8'))).toEqual({ mcpServers: { jira: { type: 'http', url: 'https://jira.example/mcp' } }, other: 1 })
    // 사용자가 고친 항목, 읽을 수 없는 파일, 없는 파일은 건드리지 않는다
    const edited = tmp()
    const editedText = JSON.stringify({ mcpServers: { krillspace: { ...ours, url: 'http://127.0.0.1:9/mcp' } } })
    writeFileSync(join(edited, CONFIG_FILE), editedText)
    expect(unlinkConfig(edited, logger.module('mcp'))).toBe(false)
    expect(readFileSync(join(edited, CONFIG_FILE), 'utf8')).toBe(editedText)
    const broken = tmp()
    writeFileSync(join(broken, CONFIG_FILE), '{ 사용자가 쓰다 만 파일')
    expect(unlinkConfig(broken, logger.module('mcp'))).toBe(false)
    expect(readFileSync(join(broken, CONFIG_FILE), 'utf8')).toBe('{ 사용자가 쓰다 만 파일')
    expect(unlinkConfig(tmp(), logger.module('mcp'))).toBe(false)
    expect(logger.query({ event: 'ai.link.cleaned' })).toHaveLength(2)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('빼다가 쓰지 못하면 MCP-0015를 기록하고 넘어간다', () => {
    const logger = makeLogger()
    const dir = tmp()
    writeFileSync(join(dir, CONFIG_FILE), JSON.stringify({ mcpServers: { krillspace: { type: 'http', url: '${KRILLSPACE_MCP_URL}', headers: { Authorization: 'Bearer ${KRILLSPACE_MCP_TOKEN}' } } } }))
    chmodSync(dir, 0o500)
    try {
      expect(unlinkConfig(dir, logger.module('mcp'))).toBe(false)
    } finally {
      chmodSync(dir, 0o700)
    }
    expect(logger.query({ event: 'mcp.failed' })).toMatchObject([{ code: 'MCP-0015', reason: 'write' }])
  })
})

describe('작업 탭 대화의 계획만 모드', () => {
  it('앱의 쓰기 도구와 에이전트의 권한 요청을 묻지 않고 막고(AGENT-0035), 읽기는 된다. 계획 끝내기(ExitPlanMode)는 답으로 쓰라고 돌려보낸다', async () => {
    const t = await setup({ auto: 'allow', planOnly: (term) => term === 'agent-0123456789ab' })
    const client = await connect(t.url, t.server.issueToken('agent-0123456789ab'))
    const w = await client.callTool({ name: 'note_create', arguments: { title: '계획에서 만든 노트', content: 'x' } })
    expect(w.isError).toBe(true)
    expect(JSON.stringify(w.content)).toContain('AGENT-0035')
    expect(t.store.list()).toHaveLength(0)
    expect(textOf(await client.callTool({ name: 'note_search', arguments: { query: 'x' } }))).toEqual([])
    const ask = (tool_name: string, input: unknown) => client.callTool({ name: 'agent_permission', arguments: { tool_name, input, tool_use_id: 'x' } }).then(textOf)
    const edit = await ask('Edit', { file_path: 'a.md', old_string: 'a', new_string: 'b' })
    expect(edit).toMatchObject({ behavior: 'deny' })
    expect(edit.message).toMatch(/AGENT-0035/)
    const exit = await ask('ExitPlanMode', { plan: '1. 고친다' })
    expect(exit.behavior).toBe('deny')
    expect(exit.message).toMatch(/answer/)
    expect(t.asked).toHaveLength(0)
    expect(t.logger.query({ event: 'mcp.blocked' }).map((x) => x['code'])).toEqual(['AGENT-0035', 'AGENT-0035'])
    // 같은 서버의 다른 실행(보통 모드)은 그대로 쓴다
    const other = await connect(t.url, t.server.issueToken('agent-0123456789ac'))
    expect((await other.callTool({ name: 'note_create', arguments: { title: '보통', content: 'x' } })).isError).toBeFalsy()
  })
})

describe('작업 탭 실행의 권한 묻기 도구(--permission-prompt-tool)', () => {
  it('작업 탭 실행에만 보이고, 허용하면 그대로, 거부하면 막는다. 항상 허용은 기억하고, 명령 실행은 매번 묻는다', async () => {
    const t = await setup({ projectOf: () => 'p1', projects: { p1: '쇼핑몰' } })
    // 터미널의 에이전트에게는 없다(제 권한 창이 있다)
    expect((await (await connect(t.url, t.token)).listTools()).tools.map((x) => x.name)).not.toContain('agent_permission')
    const client = await connect(t.url, t.server.issueToken('agent-0123456789ab'))
    expect((await client.listTools()).tools.map((x) => x.name)).toContain('agent_permission')
    const ask = (tool_name: string, input: unknown) => client.callTool({ name: 'agent_permission', arguments: { tool_name, input, tool_use_id: 'x' } }).then(textOf)

    // 파일 쓰기: 승인 창에 파일과 내용이 보이고, 허용하면 받은 인자 그대로 돌린다
    const write = ask('Write', { file_path: 'plan.md', content: '# 계획' })
    await waitFor(() => t.asked.length === 1)
    expect(t.asked[0]).toMatchObject({ command: 'agent.Write', title: '파일 만들기·덮어쓰기', origin: 'Claude Code', canRemember: true, project: { id: 'p1', name: '쇼핑몰' } })
    expect(t.asked[0]!.fields).toEqual([{ label: 'file_path', value: 'plan.md' }, { label: 'content', value: '# 계획' }])
    t.approvals.answer(t.asked[0]!.id, true, true)
    expect(await write).toEqual({ behavior: 'allow', updatedInput: { file_path: 'plan.md', content: '# 계획' } })
    // 항상 허용했으니 다음에는 묻지 않는다(그 업무의 '항상 허용한 동작'에 보인다)
    expect(await ask('Write', { file_path: 'b.md', content: 'x' })).toMatchObject({ behavior: 'allow' })
    expect(t.asked).toHaveLength(1)
    expect(t.allow.list()).toEqual([expect.objectContaining({ command: 'agent.Write', origin: 'Claude Code', project: 'p1', title: 'Create or overwrite a file' })])

    // 명령 실행은 기억하게 하지 않는다. 거부하면 다시 하지 말라는 말과 함께 막는다
    const bash = ask('Bash', { command: 'rm x' })
    await waitFor(() => t.asked.length === 2)
    expect(t.asked[1]).toMatchObject({ command: 'agent.Bash', canRemember: false })
    t.approvals.answer(t.asked[1]!.id, false)
    const denied = await bash
    expect(denied.behavior).toBe('deny')
    expect(denied.message).toMatch(/MCP-0009/)
    // 모양이 틀린 요청은 묻지 않고 막는다
    expect(await ask('../x', {})).toMatchObject({ behavior: 'deny' })
    expect(await client.callTool({ name: 'agent_permission', arguments: { tool_name: 'Write', input: 'x' } }).then(textOf)).toMatchObject({ behavior: 'deny' })
    expect(t.asked).toHaveLength(2)
  })
})

describe('승인을 오래 기다릴 때', () => {
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const titles = (t: Awaited<ReturnType<typeof setup>>) => t.store.list().map((n) => n.title)
  /** Claude Code의 연결처럼: POST의 답이 그 시간 안에 시작되지 않으면 포기한다 */
  const impatient = (url: string, token: string, ms: number) =>
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: async (u, init) => {
        if ((init?.method ?? 'GET').toUpperCase() === 'GET') return fetch(u, init)
        const c = new AbortController()
        const timer = setTimeout(() => c.abort(), ms)
        init?.signal?.addEventListener('abort', () => c.abort())
        return fetch(u, { ...init, signal: c.signal }).finally(() => clearTimeout(timer))
      },
    })

  it('답을 먼저 시작해 두므로, 60초만 기다리는 에이전트도 승인을 끝까지 기다린다', async () => {
    const t = await setup({ holdMs: 20 })
    const client = new Client({ name: 'impatient', version: '1' })
    await client.connect(impatient(t.url, t.token, 200))
    stops.push(() => client.close())
    const p = client.callTool({ name: 'note_create', arguments: { title: '늦은 승인', content: '본문' } })
    await waitFor(() => t.asked.length === 1)
    await pause(500)
    expect(t.approvals.list()).toHaveLength(1)
    t.approvals.answer(t.asked[0].id, true)
    const r = await p
    expect(r.isError).toBeFalsy()
    expect(textOf(r)).toMatchObject({ title: '늦은 승인' })
    // 빨리 끝나는 것은 예전처럼 JSON으로 답한다
    expect((await raw(t.url, { headers: { Authorization: `Bearer ${t.token}` }, body: rpc('tools/call', { name: 'note_list', arguments: {} }) })).headers['content-type']).toBe('application/json')
  })

  it('에이전트가 연결을 끊으면 승인 창에서 거두고, 늦게 허용해도 실행하지 않는다', async () => {
    for (const holdMs of [10, 10_000]) {
      const t = await setup({ holdMs })
      const c = new AbortController()
      const p = fetch(t.url, { method: 'POST', signal: c.signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${t.token}` }, body: rpc('tools/call', { name: 'note_create', arguments: { title: '포기한 노트', content: '본문' } }) }).then((r) => r.text()).catch(() => 'gone')
      await waitFor(() => t.asked.length === 1)
      await pause(40)
      c.abort()
      expect(await p).toBe('gone')
      await waitFor(() => t.approvals.list().length === 0)
      expect(t.events.filter((e) => e.name === 'ai.approvalClosed')).toEqual([{ name: 'ai.approvalClosed', id: t.asked[0].id, result: 'canceled' }])
      expect(() => t.approvals.answer(t.asked[0].id, true)).toThrow(expect.objectContaining({ code: 'MCP-0013' }))
      expect(titles(t)).not.toContain('포기한 노트')
      expect(t.logger.query({ event: 'ai.approval.closed' })[0]).toMatchObject({ code: 'MCP-0019', result: 'canceled' })
    }
  })

  it('요청을 취소했다고 알려 와도 거둔다. 다른 터미널의 같은 번호는 건드리지 않는다', async () => {
    const t = await setup({ holdMs: 10 })
    const headers = (token: string) => ({ Authorization: `Bearer ${token}` })
    const ask = (token: string, title: string) => raw(t.url, { headers: headers(token), body: rpc('tools/call', { name: 'note_create', arguments: { title, content: '' } }, 7) })
    const other = t.server.issueToken('t000000000002')
    const a = ask(t.token, '가')
    const b = ask(other, '나')
    await waitFor(() => t.asked.length === 2)
    // holdMs가 지나 답을 나눠 보내기 시작한 뒤에 본다(그 전에 답하면 JSON 하나로 온다)
    await pause(60)
    expect((await raw(t.url, { headers: headers(t.token), body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } }) })).status).toBe(202)
    expect((await a).body).toContain('MCP-0019')
    expect(t.approvals.list().map((x) => x.term)).toEqual(['t000000000002'])
    t.approvals.answer(t.approvals.list()[0].id, true)
    expect((await b).body).toContain('event: message')
    expect(titles(t)).toContain('나')
    expect(titles(t)).not.toContain('가')
  })
})
