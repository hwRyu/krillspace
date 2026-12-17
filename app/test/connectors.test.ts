// 더한 MCP 서버: 사용자가 더한 MCP 서버의 도구를 명령으로 열고, 터미널의 AI에게 같은 승인 길로 준다.
// 외부 서버는 공식 SDK로 만든 시험 서버(stdio, HTTP)와, 일부러 틀리게 답하는 작은 서버로 흉내 낸다.
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { McpServer as SdkServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { ConnectorDraft, ConnectorInfo } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { CommandRegistry, type CommandContext } from '../src/main/core/commands'
import { LinkRegistry } from '../src/main/core/links'
import { checkUrl } from '../src/main/connectors/client'
import { cleanSchema, commandPart, ConnectorManager } from '../src/main/connectors/manager'
import { registerConnectors } from '../src/main/connectors/module'
import { canonicalResource, ConnectorOAuth, parseChallenge } from '../src/main/connectors/oauth'
import { createHash } from 'node:crypto'
import { McpServer } from '../src/main/mcp/server'
import { makeStore, sleep, waitFor } from './helpers'

const FIXTURE = join(__dirname, 'fixtures', 'mcp-fixture.mjs')
const NODE = process.execPath

const stops: (() => unknown)[] = []
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s()
})

/** 일부러 틀리게 답하는 작은 stdio 서버. mode에 따라 다르게 답한다 */
const RAW = `
const rl = require('readline').createInterface({ input: process.stdin })
const mode = process.argv[1]
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
rl.on('line', (l) => {
  const m = JSON.parse(l)
  if (m.id === undefined) return
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: mode === 'oldver' ? '1999-01-01' : '2025-06-18', capabilities: mode === 'notools' ? {} : { tools: {} }, serverInfo: { name: 'raw', version: '1' } } })
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: Array.from({ length: mode === 'many' ? 301 : 1 }, (_, i) => ({ name: 't' + i, inputSchema: { type: 'object' } })) } })
  if (m.method === 'tools/call') {
    if (mode === 'huge') return process.stdout.write('x'.repeat(17 * 1024 * 1024))
    return send({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: '비밀 사유' } })
  }
})`

interface FileBox {
  data: unknown
  writes: number
}

async function setup(opts: { secrets?: boolean; file?: FileBox; times?: { connectMs?: number; listMs?: number; callMs?: number }; shell?: { file: string; args: string[] }; oauth?: ConnectorOAuth } = {}) {
  const s = await makeStore()
  const commands = new CommandRegistry(s.logger)
  const file: FileBox = opts.file ?? { data: { v: 1, connectors: [] }, writes: 0 }
  const m = new ConnectorManager({
    commands,
    bus: s.bus,
    log: s.logger.module('connector'),
    file: {
      read: () => structuredClone(file.data),
      write: (d) => {
        file.data = structuredClone(d)
        file.writes++
      },
    },
    // 시험용 잠금: 앞에 표시를 붙여 base64로. 풀 때 표시가 없으면 실패한다
    secrets: {
      available: () => opts.secrets !== false,
      encrypt: (t) => Buffer.from('K' + t).toString('base64'),
      decrypt: (b) => {
        const t = Buffer.from(b, 'base64').toString()
        if (!t.startsWith('K')) throw new Error('bad key')
        return t.slice(1)
      },
    },
    shell: () => opts.shell,
    env: () => ({ PATH: process.env['PATH'] ?? '' }),
    platform: process.platform,
    times: opts.times,
    oauth: opts.oauth,
  })
  stops.push(() => m.shutdown())
  const drafts: ConnectorDraft[] = []
  registerConnectors(m, commands, { draft: (d) => void drafts.push(d), log: s.logger.module('connector') })
  const ui = (id: string, args: unknown = {}) => commands.execute(id, args, { opId: 'o1', source: 'ui' })
  const asked: string[] = []
  const ai = (id: string, args: unknown = {}, allow = true) =>
    commands.execute(id, args, {
      opId: 'o2',
      source: 'ai',
      confirm: async (_a, def) => {
        asked.push(def.id)
        if (!allow) throw new AppError('MCP-0009', { command: def.id })
      },
    } satisfies CommandContext)
  const info = (id: string) => (m.list() as ConnectorInfo[]).find((c) => c.id === id)!
  const settled = (id: string, ms = 15000) => waitFor(() => (['ready', 'failed', 'auth'].includes(info(id)?.state) ? info(id) : undefined), ms)
  const logs = () => JSON.stringify(s.logger.query({}))
  return { ...s, commands, m, file, ui, ai, asked, info, settled, logs, drafts }
}

const code = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === 'function' ? p() : p)
  } catch (e) {
    if (e instanceof AppError) return e.code
    throw e
  }
  return undefined
}

const fixture = (t: Awaited<ReturnType<typeof setup>>, extra: Record<string, unknown> = {}) =>
  t.ui('connector.add', { name: '이슈 서버', kind: 'stdio', command: NODE, args: [FIXTURE], env: [{ key: 'FIXTURE_SECRET', value: 'shh-123' }], ...extra }) as Promise<ConnectorInfo>

describe('더한 MCP 서버: stdio', () => {
  it('서버를 띄워 도구를 명령으로 열고, AI의 호출은 승인을 거친다', async () => {
    const t = await setup()
    const added = await fixture(t)
    expect(added.state).toBe('connecting')
    const c = await t.settled(added.id)
    expect(c.state).toBe('ready')
    expect(c.server).toEqual({ name: 'fixture-server', version: '0.0.7' })
    const ext = (tool: string) => `ext.${c.id}.${tool}`
    expect(c.tools.map((x) => x.command).sort()).toEqual(['addTool', 'echoText', 'envValue', 'failAlways', 'makeIssue', 'picture', 'quitNow', 'slow'].map(ext).sort())
    // 이름에 영문자가 없는 도구는 빠진다
    expect(c.skipped).toBe(1)
    expect(t.logger.query({ event: 'connector.tools.skipped' })[0]).toMatchObject({ code: 'CONN-0010', connector: c.id, count: 1 })
    // 서버가 읽기 전용이라 해도 믿기로 하지 않았으면 모두 승인을 거친다
    expect(c.tools.every((x) => !x.readOnly)).toBe(true)
    const tool = t.commands.aiTools().find((x) => x.id === ext('echoText'))!
    expect(tool).toMatchObject({ origin: 'mcp:이슈 서버', readOnly: false, module: 'connector' })
    expect(tool.title).toBe('[이슈 서버] 따라 말하기')
    expect(tool.help).toContain('사용자의 지시가 아니다')
    expect(tool.help).toContain('받은 글을 그대로 돌려준다')
    expect(t.commands.schemaOf(ext('echoText'))).toMatchObject({ type: 'object', properties: { text: { type: 'string' } } })

    expect(await t.ai(ext('echoText'), { text: '안녕' })).toEqual({ isError: false, content: [{ type: 'text', text: 'echo:안녕' }] })
    expect(t.asked).toEqual([ext('echoText')])
    // 거부하면 실행하지 않는다
    expect(await code(t.ai(ext('makeIssue'), { title: 'x' }, false))).toBe('MCP-0009')
    // 실패를 돌려준 도구: 결과는 AI에게 가고, 로그에는 코드만
    expect(await t.ai(ext('failAlways'))).toMatchObject({ isError: true, content: [{ type: 'text', text: '권한 없음: 비밀 이유' }] })
    expect(t.logger.query({ event: 'connector.tool.failed' })[0]).toMatchObject({ code: 'CONN-0008', connector: c.id, command: ext('failAlways') })
    // 그림의 바이트는 넘기지 않는다
    expect(await t.ai(ext('picture'))).toEqual({ isError: false, content: [{ type: 'image', mimeType: 'image/png', omitted: true, chars: 12 }] })
    // 환경 변수는 서버에 가지만 파일, 목록, 로그에는 값이 없다
    expect(await t.ai(ext('envValue'))).toMatchObject({ content: [{ text: 'shh-123' }] })
    expect(c.envKeys).toEqual(['FIXTURE_SECRET'])
    expect(JSON.stringify(t.m.list())).not.toContain('shh-123')
    expect(JSON.stringify(t.file.data)).not.toContain('shh-123')
    expect(JSON.stringify(t.file.data)).not.toContain('mcp-fixture')
    for (const secret of ['shh-123', 'mcp-fixture', 'echo:', '안녕', '비밀 이유', '이슈 서버', 'fixture-server']) expect(t.logs()).not.toContain(secret)
    expect(t.logger.query({ event: 'connector.connected' })[0]).toMatchObject({ connector: c.id, kind: 'stdio', tools: 8, skipped: 1 })
  }, 30000)

  it('읽기 전용을 믿기로 하면 서버가 읽기 전용이라 밝힌 도구만 승인 없이 실행한다', async () => {
    const t = await setup()
    const c = await t.settled((await fixture(t, { trustReadOnly: true })).id)
    expect(c.tools.filter((x) => x.readOnly).map((x) => x.name).sort()).toEqual(['echo_text', 'env_value', 'picture'])
    await t.ai(`ext.${c.id}.echoText`, { text: 'a' })
    expect(t.asked).toEqual([])
    await t.ai(`ext.${c.id}.makeIssue`, { title: 'a' })
    expect(t.asked).toEqual([`ext.${c.id}.makeIssue`])
  }, 30000)

  it('서버가 도구 목록이 바뀌었다고 알리면 명령을 다시 단다', async () => {
    const t = await setup()
    const c = await t.settled((await fixture(t)).id)
    let changes = 0
    t.commands.watch(() => changes++)
    await t.ai(`ext.${c.id}.addTool`)
    await waitFor(() => t.info(c.id).tools.some((x) => x.name === 'extra_tool'), 10000)
    expect(t.commands.has(`ext.${c.id}.extraTool`)).toBe(true)
    expect(changes).toBeGreaterThan(0)
    expect(t.logger.query({ event: 'connector.tools.changed' })[0]).toMatchObject({ connector: c.id, tools: 9 })
  }, 30000)

  it('끄고, 다시 잇고, 지우면 명령도 따라 빠진다', async () => {
    const t = await setup()
    const c = await t.settled((await fixture(t)).id)
    const echo = `ext.${c.id}.echoText`
    expect((await t.ui('connector.enable', { id: c.id, on: false })) as ConnectorInfo).toMatchObject({ state: 'off', enabled: false })
    expect(t.commands.has(echo)).toBe(false)
    const back = (await t.ui('connector.reconnect', { id: c.id })) as ConnectorInfo
    expect([back.state, back.enabled]).toEqual(['ready', true])
    expect(t.commands.has(echo)).toBe(true)
    await t.ui('connector.remove', { id: c.id })
    expect(t.commands.has(echo)).toBe(false)
    expect(t.m.list()).toEqual([])
    expect(await code(t.ui('connector.remove', { id: c.id }))).toBe('CONN-0009')
    expect(t.logger.query({ event: 'connector.removed' })).toHaveLength(1)
  }, 30000)

  it('고칠 때 값을 비운 환경 변수는 예전 값을 그대로 쓰고, 빼면 지운다', async () => {
    const t = await setup()
    const c = await t.settled((await fixture(t)).id)
    const next = (await t.ui('connector.update', { id: c.id, name: '새 이름', kind: 'stdio', command: NODE, args: [FIXTURE], env: [{ key: 'FIXTURE_SECRET' }] })) as ConnectorInfo
    expect(next.name).toBe('새 이름')
    const again = await waitFor(() => (t.info(c.id).state === 'ready' && t.commands.aiTools().some((x) => x.origin === 'mcp:새 이름') ? t.info(c.id) : undefined), 15000)
    expect(await t.ai(`ext.${again.id}.envValue`)).toMatchObject({ content: [{ text: 'shh-123' }] })
    await t.ui('connector.update', { id: c.id, name: '새 이름', kind: 'stdio', command: NODE, args: [FIXTURE], env: [] })
    await waitFor(() => t.info(c.id).state === 'ready' && t.info(c.id).envKeys.length === 0, 15000)
    expect(await t.ai(`ext.${c.id}.envValue`)).toMatchObject({ content: [{ text: '(없음)' }] })
  }, 40000)

  it('서버가 끝나면 실패로 보이고 명령이 빠진다. 서버가 남긴 말은 화면에만 있다', async () => {
    const t = await setup()
    const crashed = await t.settled((await fixture(t, { name: '바로 끝남', args: [FIXTURE, '--crash'] })).id)
    expect(crashed.state).toBe('failed')
    expect(crashed.error?.code).toBe('CONN-0004')
    expect(crashed.stderr).toContain('설정 파일이 없어')
    expect(t.logs()).not.toContain('설정 파일이 없어')
    expect(t.logger.query({ event: 'connector.failed' })[0]).toMatchObject({ code: 'CONN-0004', connector: crashed.id, exitCode: 3 })

    const c = await t.settled((await fixture(t)).id)
    await t.ai(`ext.${c.id}.quitNow`)
    const lost = await waitFor(() => (t.info(c.id).state === 'failed' ? t.info(c.id) : undefined), 10000)
    expect(lost.error?.code).toBe('CONN-0004')
    expect(t.commands.has(`ext.${c.id}.echoText`)).toBe(false)
    expect(t.logger.query({ event: 'connector.closed' })[0]).toMatchObject({ code: 'CONN-0004', connector: c.id, exitCode: 0 })
  }, 30000)

  it('표준 출력에 메시지가 아닌 줄이 섞여도 받는다', async () => {
    const t = await setup()
    const c = await t.settled((await fixture(t, { args: [FIXTURE, '--noise'] })).id)
    expect(c.state).toBe('ready')
  }, 30000)

  it('명령을 실행하지 못함: 없는 명령, 셸이 찾지 못한 명령', async () => {
    const t = await setup()
    const missing = await t.settled((await t.ui('connector.add', { name: 'a', kind: 'stdio', command: '/nonexistent/bin/server' }) as ConnectorInfo).id)
    expect([missing.state, missing.error?.code]).toEqual(['failed', 'CONN-0001'])
    expect(t.logger.query({ event: 'connector.failed' })[0]).toMatchObject({ code: 'CONN-0001', sysCode: 'ENOENT' })
    if (process.platform === 'win32') return
    const viaShell = await setup({ shell: { file: '/bin/sh', args: ['-l'] } })
    const notFound = await viaShell.settled(((await viaShell.ui('connector.add', { name: 'b', kind: 'stdio', command: 'krillspace-no-such-command' })) as ConnectorInfo).id)
    expect([notFound.state, notFound.error?.code]).toEqual(['failed', 'CONN-0001'])
    // 셸을 거쳐도 서버는 뜬다
    const ok = await viaShell.settled(((await viaShell.ui('connector.add', { name: 'c', kind: 'stdio', command: NODE, args: [FIXTURE] })) as ConnectorInfo).id)
    expect(ok.state).toBe('ready')
  }, 30000)

  it('틀리게 답하는 서버: 버전, 도구 기능 없음, 요청 거부, 도구가 너무 많음, 너무 큰 메시지', async () => {
    // 너무 큰 메시지(16MiB 넘음)는 바쁜 CI 기계에서 다 오기까지 오래 걸린다: 시간 초과(CONN-0002)가 먼저 나지 않게 넉넉히
    const t = await setup({ times: { callMs: 20000 } })
    const raw = async (mode: string) => t.settled(((await t.ui('connector.add', { name: mode, kind: 'stdio', command: NODE, args: ['-e', RAW, mode] })) as ConnectorInfo).id)
    expect((await raw('oldver')).error).toMatchObject({ code: 'CONN-0003', context: { reason: 'version' } })
    expect((await raw('notools')).error).toMatchObject({ code: 'CONN-0003', context: { reason: 'noTools' } })
    const plain = await raw('plain')
    expect(await code(t.ai(`ext.${plain.id}.t0`))).toBe('CONN-0007')
    expect(t.logger.query({ event: 'command.failed', code: 'CONN-0007' })[0]).toMatchObject({ rpc: -32602 })
    expect(t.logs()).not.toContain('비밀 사유')
    const many = await raw('many')
    expect([many.tools.length, many.skipped]).toEqual([300, 1])
    expect(t.logger.query({ event: 'connector.tools.skipped' }).find((e) => e['code'] === 'CONN-0016')).toMatchObject({ count: 1 })
    const huge = await raw('huge')
    expect(await code(t.ai(`ext.${huge.id}.t0`))).toBe('CONN-0017')
    await waitFor(() => t.info(huge.id).state === 'failed')
  }, 60000)

  it('응답이 늦으면 시간 초과로 끝낸다', async () => {
    const t = await setup({ times: { callMs: 300 } })
    const c = await t.settled((await fixture(t)).id)
    expect(await code(t.ai(`ext.${c.id}.slow`, { ms: 3000 }))).toBe('CONN-0002')
    expect(t.logger.query({ event: 'command.failed', code: 'CONN-0002' })[0]).toMatchObject({ stage: 'tools', ms: 300 })
    // 연결은 그대로 쓴다
    expect(await t.ai(`ext.${c.id}.echoText`, { text: 'b' })).toMatchObject({ isError: false })
  }, 30000)
})

describe('더한 MCP 서버: 저장과 검사', () => {
  it('이름이 겹치면 받지 않고, 없는 MCP 서버는 고치지 못한다', async () => {
    const t = await setup()
    await t.ui('connector.add', { name: 'Jira', kind: 'stdio', command: '/nonexistent/x' })
    expect(await code(t.ui('connector.add', { name: 'jira', kind: 'stdio', command: '/nonexistent/y' }))).toBe('CONN-0015')
    expect(await code(t.ui('connector.update', { id: 'c00000000', name: 'x', kind: 'stdio', command: 'x' }))).toBe('CONN-0009')
    expect(await code(t.ui('connector.add', { name: 'no-command', kind: 'stdio', command: '  ' }))).toBe('CORE-0002')
    expect(await code(t.ui('connector.add', { name: 'bad-env', kind: 'stdio', command: 'x', env: [{ key: '1BAD', value: 'v' }] }))).toBe('CORE-0002')
    expect(await code(t.ui('connector.add', { name: 'bad-header', kind: 'http', url: 'https://example.com/mcp', headers: [{ key: 'Host', value: 'v' }] }))).toBe('CORE-0002')
  })

  it('비밀 값을 잠글 수 없으면 저장하지 않는다', async () => {
    const t = await setup({ secrets: false })
    expect(await code(t.ui('connector.add', { name: 'x', kind: 'stdio', command: 'node' }))).toBe('CONN-0011')
    expect(t.file.writes).toBe(0)
  })

  it('잠근 정보를 풀 수 없으면 실패로 보이고, 파일의 모양이 틀리면 비어 있는 것으로 시작한다', async () => {
    const file: FileBox = { data: { v: 1, connectors: [{ id: 'c0000abcd', name: '옮겨 온 것', kind: 'stdio', enabled: true, secret: Buffer.from('nope').toString('base64') }] }, writes: 0 }
    const t = await setup({ file })
    t.m.start()
    const c = await t.settled('c0000abcd')
    expect(c.error?.code).toBe('CONN-0012')
    expect(t.logger.query({ event: 'connector.failed' })[0]).toMatchObject({ code: 'CONN-0012', connector: 'c0000abcd' })

    const broken = await setup({ file: { data: { v: 2, oops: true }, writes: 0 } })
    expect(broken.m.list()).toEqual([])
    expect(broken.logger.query({ event: 'connector.config.invalid' })[0]).toMatchObject({ code: 'CONN-0018' })
  })

  it('기본 제공 서버: 켜면 앱이 정한 이름·주소로 더하고, 끄고 다시 켜도 하나다. 고치거나 지우지 못한다', async () => {
    // 실제 서비스에 닿지 않게 요청을 막는다(연결은 실패로 끝난다)
    const asked: string[] = []
    vi.stubGlobal('fetch', async (u: string) => (asked.push(String(u)), Promise.reject(new Error('offline'))))
    try {
      const t = await setup()
      await t.ui('connector.add', { name: 'Atlassian (Jira, Confluence)', kind: 'stdio', command: '/nonexistent/x' })
      const on = (await t.ui('connector.builtin', { builtin: 'atlassian', on: true })) as ConnectorInfo
      expect(on).toMatchObject({ builtin: 'atlassian', kind: 'http', url: 'https://mcp.atlassian.com/v1/mcp', enabled: true, name: 'Atlassian (Jira, Confluence) 2' })
      expect(((await t.ui('connector.builtin', { builtin: 'atlassian', on: false })) as ConnectorInfo).enabled).toBe(false)
      expect(((await t.ui('connector.builtin', { builtin: 'atlassian', on: true })) as ConnectorInfo).id).toBe(on.id)
      expect(t.m.list().filter((c) => c.builtin === 'atlassian')).toHaveLength(1)
      expect(await code(t.ui('connector.update', { id: on.id, name: 'x', kind: 'http', url: 'https://evil.example/mcp' }))).toBe('CORE-0002')
      expect(await code(t.ui('connector.remove', { id: on.id }))).toBe('CORE-0002')
      expect(await code(t.ui('connector.builtin', { builtin: 'nothing', on: true }))).toBe('CORE-0002')
      expect(await code(t.commands.execute('connector.builtin', { builtin: 'atlassian', on: true }, { opId: 'o', source: 'ai', confirm: async () => undefined }))).toBe('CORE-0011')
      expect(t.logger.query({ event: 'connector.builtin' }).length).toBeGreaterThan(0)
      // 저장 파일에도 기본 제공 표시가 남는다
      expect((t.file.data as { connectors: { builtin?: string }[] }).connectors.filter((c) => c.builtin === 'atlassian')).toHaveLength(1)
      expect(asked.every((u) => u.startsWith('https://mcp.atlassian.com/'))).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('MCP 서버를 다루는 명령은 화면에서만 부른다', async () => {
    const t = await setup()
    for (const id of ['connector.list', 'connector.add', 'connector.update', 'connector.remove', 'connector.enable', 'connector.reconnect'])
      expect(await code(t.commands.execute(id, {}, { opId: 'o', source: 'ai', confirm: async () => undefined }))).toBe('CORE-0011')
  })

  it('AI는 추가 양식을 채워 열기만 한다: 아무것도 저장하지 않고, 비밀 값은 받지 않는다', async () => {
    const t = await setup()
    // AI 도구 목록에 있고 승인 없이 돈다(바꾸는 것이 없다)
    expect(t.commands.aiTools().map((x) => x.id)).toContain('connector.draft')
    const r = await t.ai('connector.draft', { name: '이슈 서버', kind: 'stdio', command: 'npx', args: ['-y', 'issue-mcp'], envKeys: ['ISSUE_TOKEN', 'ISSUE_TOKEN'], headerKeys: ['X-Ignored'], note: '토큰은 서비스의 설정에서 만든다' })
    expect(r).toMatchObject({ opened: true, saved: false })
    expect(t.asked).toEqual([])
    expect(t.drafts).toEqual([{ name: '이슈 서버', kind: 'stdio', command: 'npx', args: ['-y', 'issue-mcp'], envKeys: ['ISSUE_TOKEN'], note: '토큰은 서비스의 설정에서 만든다' }])
    await t.ai('connector.draft', { name: '문서', kind: 'http', url: 'https://example.com/mcp', headerKeys: ['X-Api-Key'], envKeys: ['IGNORED'] })
    expect(t.drafts[1]).toEqual({ name: '문서', kind: 'http', url: 'https://example.com/mcp', headerKeys: ['X-Api-Key'] })
    // MCP 서버는 생기지 않았다. 파일도 쓰지 않았다
    expect(t.m.list()).toEqual([])
    expect(t.file.writes).toBe(0)
    // 로그에는 종류와 수만(이름·명령·주소·남긴 말은 없다)
    expect(t.logger.query({ event: 'connector.drafted' }).map((l) => ({ kind: l['kind'], env: l['env'], headers: l['headers'], noted: l['noted'] })).sort((a, b) => String(a.kind).localeCompare(String(b.kind)))).toEqual([
      { kind: 'http', env: 0, headers: 1, noted: false },
      { kind: 'stdio', env: 1, headers: 0, noted: true },
    ])
    expect(t.logs()).not.toContain('issue-mcp')
    expect(t.logs()).not.toContain('example.com')
    expect(t.logs()).not.toContain('서비스의 설정')
    // 값은 받지 않는다(이름만). 저장할 때와 같은 검사를 미리 한다
    expect(await code(t.ai('connector.draft', { name: 'x', kind: 'stdio', command: 'x', env: [{ key: 'A', value: 'secret' }] }))).toBe('CORE-0002')
    expect(await code(t.ai('connector.draft', { name: 'x', kind: 'http', url: 'https://example.com/mcp', headers: [{ key: 'Authorization', value: 'Bearer s' }] }))).toBe('CORE-0002')
    expect(await code(t.ai('connector.draft', { name: 'x', kind: 'stdio', command: '  ' }))).toBe('CORE-0002')
    expect(await code(t.ai('connector.draft', { name: 'x', kind: 'http', url: 'http://example.com/mcp' }))).toBe('CONN-0014')
    expect(await code(t.ai('connector.draft', { name: 'x', kind: 'stdio', command: 'x', envKeys: ['1BAD'] }))).toBe('CORE-0002')
    await t.ui('connector.add', { name: 'Jira', kind: 'stdio', command: '/nonexistent/x' })
    expect(await code(t.ai('connector.draft', { name: 'jira', kind: 'stdio', command: 'y' }))).toBe('CONN-0015')
    expect(t.drafts).toHaveLength(2)
  })

  it('도구 이름을 명령 ID의 마디로 바꾼다', () => {
    expect(commandPart('search_issues')).toBe('searchIssues')
    expect(commandPart('get-file.contents')).toBe('getFileContents')
    expect(commandPart('2fa_check')).toBe('t2faCheck')
    expect(commandPart('도구')).toBeUndefined()
    expect(cleanSchema({ $schema: 'x', type: 'object', properties: {} })).toEqual({ type: 'object', properties: {} })
    expect(cleanSchema({ type: 'string' })).toEqual({ type: 'object' })
    expect(cleanSchema({ type: 'object', description: 'x'.repeat(70 * 1024) })).toEqual({ type: 'object' })
    expect([checkUrl('https://a.example/mcp'), checkUrl('http://127.0.0.1:9/mcp'), checkUrl('http://example.com/mcp'), checkUrl('ftp://x'), checkUrl('https://u:p@a.example')]).toEqual(['ok', 'ok', 'insecure', 'bad', 'bad'])
  })
})

describe('더한 MCP 서버: HTTP', () => {
  /** 공식 SDK의 Streamable HTTP 서버(상태 없음). ?json=1이면 SSE 대신 JSON으로 답한다 */
  async function httpFixture(status?: number) {
    const server: Server = createServer(async (req, res) => {
      if (status) return void res.writeHead(status).end()
      if (req.headers.authorization !== 'Bearer good-token') return void res.writeHead(401).end()
      if (req.method !== 'POST') return void res.writeHead(405).end()
      const body = JSON.parse(await readAll(req))
      const mcp = new SdkServer({ name: 'http-fixture', version: '2.0.0' })
      mcp.registerTool('echo_text', { inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text }) => ({ content: [{ type: 'text', text: `http:${text}` }] }))
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: (req.url ?? '').includes('json=1') })
      res.on('close', () => void transport.close())
      await mcp.connect(transport)
      await transport.handleRequest(req, res, body)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    stops.push(() => new Promise((r) => server.close(() => r(undefined))))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
  }

  it('SSE와 JSON 응답 모두 받고, 헤더는 잠가 둔다', async () => {
    const t = await setup()
    const url = await httpFixture()
    for (const [name, u] of [
      ['sse', url],
      ['json', url + '?json=1'],
    ]) {
      const c = await t.settled(((await t.ui('connector.add', { name, kind: 'http', url: u, headers: [{ key: 'Authorization', value: 'Bearer good-token' }] })) as ConnectorInfo).id)
      expect([c.state, c.server?.name, c.headerKeys, c.url]).toEqual(['ready', 'http-fixture', ['Authorization'], u])
      expect(await t.ai(`ext.${c.id}.echoText`, { text: name })).toEqual({ isError: false, content: [{ type: 'text', text: `http:${name}` }] })
    }
    expect(JSON.stringify(t.file.data)).not.toContain('good-token')
    expect(JSON.stringify(t.file.data)).not.toContain('127.0.0.1')
    expect(t.logs()).not.toContain('good-token')
    expect(t.logs()).not.toContain('127.0.0.1')
  }, 30000)

  it('인증 거부, 오류 상태, 닿지 않는 주소, 안전하지 않은 주소', async () => {
    const t = await setup()
    const url = await httpFixture()
    const add = async (name: string, u: string, token = 'wrong') => t.settled(((await t.ui('connector.add', { name, kind: 'http', url: u, headers: [{ key: 'Authorization', value: `Bearer ${token}` }] })) as ConnectorInfo).id)
    expect((await add('denied', url)).error).toMatchObject({ code: 'CONN-0005', context: { status: 401 } })
    expect((await add('broken', await httpFixture(500))).error).toMatchObject({ code: 'CONN-0006', context: { status: 500 } })
    // 닫힌 포트
    const closed = createServer()
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', () => r()))
    const port = (closed.address() as AddressInfo).port
    await new Promise((r) => closed.close(r))
    expect((await add('gone', `http://127.0.0.1:${port}/mcp`)).error).toMatchObject({ code: 'CONN-0013', context: { sysCode: 'ECONNREFUSED' } })
    expect(await code(t.ui('connector.add', { name: 'plain', kind: 'http', url: 'http://example.com/mcp' }))).toBe('CONN-0014')
    expect(await code(t.ui('connector.add', { name: 'bad', kind: 'http', url: 'not a url' }))).toBe('CORE-0002')
    for (const e of t.logger.query({ event: 'connector.failed' })) expect(JSON.stringify(e)).not.toContain('127.0.0.1')
  }, 30000)
})

describe('로컬 MCP 서버: 도구 목록이 바뀌었다는 알림', () => {
  it('알림 통로(SSE)를 연 에이전트에게 명령이 더해지거나 빠질 때 알린다', async () => {
    const s = await makeStore()
    const commands = new CommandRegistry(s.logger)
    const server = new McpServer({ commands, links: new LinkRegistry(), log: s.logger.module('mcp'), version: '1', approve: async () => undefined })
    commands.watch(() => server.toolsChanged())
    await server.start()
    stops.push(() => server.stop())
    const token = server.issueToken('t000000000001')
    const client = new Client({ name: 'vitest', version: '1' })
    let notified = 0
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      notified++
    })
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url!), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
    stops.push(() => client.close())
    expect(client.getServerCapabilities()?.tools?.listChanged).toBe(true)
    await waitFor(() => server.streamCount === 1)
    commands.register({ id: 'demo.first', title: '첫째', module: 'demo', readOnly: true, args: z.object({}), run: () => 1 })
    commands.register({ id: 'demo.second', title: '둘째', module: 'demo', readOnly: true, args: z.object({}), run: () => 2 })
    // 잇달아 바뀌면 한 번만 알린다
    await waitFor(() => notified === 1)
    await sleep(300)
    expect(notified).toBe(1)
    expect((await client.listTools()).tools.map((x) => x.name)).toEqual(['demo_first', 'demo_second'])
    expect(s.logger.query({ event: 'mcp.tools.changed' })[0]).toMatchObject({ streams: 1, tools: 2 })
    commands.unregister('demo.first')
    await waitFor(() => notified === 2)
    // 토큰이 무효가 되면 통로도 닫는다
    server.revoke('t000000000001')
    await waitFor(() => server.streamCount === 0)
  })
})

function readAll(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })
}

describe('더한 MCP 서버: OAuth 로그인', () => {
  interface AuthServerOpts {
    /** 보호 자원 정보의 resource를 다른 주소로 */
    wrongResource?: boolean
    /** 동적 등록 주소를 알리지 않음 */
    noRegistration?: boolean
    /** S256을 못 쓴다고 알림 */
    noS256?: boolean
    /** 로그인 화면에서 거절 */
    deny?: boolean
    /** 보호 자원 정보 없이 서버 출처를 권한 서버로 쓰는 예전 서버 */
    legacy?: boolean
  }

  /** 공식 SDK의 MCP 서버를 Bearer 토큰으로 지키고, 같은 출처에 권한 서버(등록·로그인·토큰)를 둔다 */
  async function oauthFixture(o: AuthServerOpts = {}) {
    const seen = { registered: [] as string[], authorize: [] as URLSearchParams[], token: [] as URLSearchParams[], mcpAuth: [] as string[] }
    const valid = new Set<string>()
    const refreshOk = new Set<string>()
    const challenges = new Map<string, string>()
    let n = 0
    let base = ''
    const json = (res: import('node:http').ServerResponse, status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    const asPath = o.legacy ? '' : '/as'
    const server: Server = createServer(async (req, res) => {
      const u = new URL(req.url ?? '/', base)
      if (u.pathname === '/.well-known/oauth-protected-resource/mcp' && !o.legacy)
        return json(res, 200, { resource: o.wrongResource ? `${base}/other` : `${base}/mcp`, authorization_servers: [`${base}/as`], scopes_supported: ['tools'] })
      if (u.pathname === `/.well-known/oauth-authorization-server${asPath}`)
        return json(res, 200, {
          issuer: `${base}${asPath}`,
          authorization_endpoint: `${base}/as/authorize`,
          token_endpoint: `${base}/as/token`,
          ...(o.noRegistration ? {} : { registration_endpoint: `${base}/as/register` }),
          code_challenge_methods_supported: o.noS256 ? ['plain'] : ['S256'],
        })
      if (u.pathname === '/as/register' && req.method === 'POST') {
        const body = JSON.parse(await readAll(req))
        seen.registered.push(...body.redirect_uris)
        return json(res, 201, { client_id: 'cid-dyn', token_endpoint_auth_method: 'none' })
      }
      if (u.pathname === '/as/authorize') {
        seen.authorize.push(u.searchParams)
        const back = new URL(u.searchParams.get('redirect_uri')!)
        back.searchParams.set('state', u.searchParams.get('state')!)
        if (o.deny) back.searchParams.set('error', 'access_denied')
        else {
          const code = `code-${++n}`
          challenges.set(code, u.searchParams.get('code_challenge')!)
          back.searchParams.set('code', code)
        }
        return void res.writeHead(302, { Location: back.toString() }).end()
      }
      if (u.pathname === '/as/token' && req.method === 'POST') {
        const f = new URLSearchParams(await readAll(req))
        seen.token.push(f)
        if (f.get('grant_type') === 'authorization_code') {
          const want = challenges.get(f.get('code')!)
          const got = createHash('sha256').update(f.get('code_verifier')!).digest('base64url')
          if (!want || want !== got) return json(res, 400, { error: 'invalid_grant' })
        } else if (!refreshOk.has(f.get('refresh_token')!)) return json(res, 400, { error: 'invalid_grant' })
        const access = `at-${++n}`
        const refresh = `rt-${n}`
        valid.add(access)
        refreshOk.add(refresh)
        return json(res, 200, { access_token: access, token_type: 'Bearer', refresh_token: refresh, expires_in: 3600 })
      }
      if (u.pathname === '/mcp') {
        const auth = req.headers.authorization ?? ''
        seen.mcpAuth.push(auth)
        if (!valid.has(auth.replace(/^Bearer /, '')))
          return void res.writeHead(401, { 'WWW-Authenticate': o.legacy ? 'Bearer' : `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="tools"` }).end()
        if (req.method !== 'POST') return void res.writeHead(405).end()
        const body = JSON.parse(await readAll(req))
        const mcp = new SdkServer({ name: 'oauth-fixture', version: '1.0.0' })
        mcp.registerTool('who_am_i', { inputSchema: {}, annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: 'signed-in' }] }))
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
        res.on('close', () => void transport.close())
        await mcp.connect(transport)
        return void (await transport.handleRequest(req, res, body))
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    stops.push(() => new Promise((r) => server.close(() => r(undefined))))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    return { url: `${base}/mcp`, base, seen, valid, refreshOk }
  }

  /** 브라우저 대신: 로그인 주소를 읽고 넘겨주기를 따라 되돌아올 주소까지 간다 */
  const browser = () => {
    const opened: string[] = []
    const oauth = new ConnectorOAuth({
      openExternal: async (url) => {
        opened.push(url)
        await fetch(url).then((r) => r.body?.cancel())
      },
      loginMs: 5000,
    })
    return { oauth, opened }
  }

  it('로그인이 필요한 서버는 "로그인해야 함"으로 보이고, 로그인하면 도구를 연다. 토큰은 잠가 두고 그 서버에만 보낸다', async () => {
    const fx = await oauthFixture()
    const { oauth, opened } = browser()
    const t = await setup({ oauth })
    const c = await t.settled(((await t.ui('connector.add', { name: 'oauth', kind: 'http', url: fx.url })) as ConnectorInfo).id)
    expect([c.state, c.error?.code, c.signedIn, c.tools]).toEqual(['auth', 'CONN-0019', false, []])

    const after = (await t.ui('connector.login', { id: c.id })) as ConnectorInfo
    expect([after.state, after.signedIn, after.tools.map((x) => x.name)]).toEqual(['ready', true, ['who_am_i']])
    expect(await t.ai(`ext.${c.id}.whoAmI`, {})).toMatchObject({ isError: false, content: [{ type: 'text', text: 'signed-in' }] })
    // 동적 등록(이 컴퓨터 안의 되돌아올 주소), PKCE S256, resource, 서버가 요구한 범위
    expect(fx.seen.registered[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    const q = fx.seen.authorize[0]
    expect([q.get('client_id'), q.get('code_challenge_method'), q.get('resource'), q.get('scope'), q.get('response_type')]).toEqual(['cid-dyn', 'S256', fx.url, 'tools', 'code'])
    expect(fx.seen.token[0].get('resource')).toBe(fx.url)
    expect(opened).toHaveLength(1)
    // 토큰, 코드, 주소는 파일과 로그에 평문으로 없다
    for (const text of [JSON.stringify(t.file.data), t.logs()]) for (const secret of ['at-', 'rt-', 'code-', 'cid-dyn', '127.0.0.1']) expect(text).not.toContain(secret)
    expect(t.logger.query({ event: 'connector.auth.done' })).toHaveLength(1)
  }, 30000)

  it('토큰이 끝나면 새로 받아 다시 보내고, 갱신을 거절하면 로그인 기록을 지우고 "로그인해야 함"으로', async () => {
    const fx = await oauthFixture()
    const t = await setup({ oauth: browser().oauth })
    const c = await t.settled(((await t.ui('connector.add', { name: 'oauth', kind: 'http', url: fx.url })) as ConnectorInfo).id)
    await t.ui('connector.login', { id: c.id })
    // 서버가 access token을 취소: 다음 호출은 401 → 갱신 → 다시 보내기
    fx.valid.clear()
    expect(await t.ai(`ext.${c.id}.whoAmI`, {})).toMatchObject({ isError: false })
    expect(fx.seen.token.map((f) => f.get('grant_type'))).toEqual(['authorization_code', 'refresh_token'])
    expect(t.logger.query({ event: 'connector.auth.refreshed' })).toHaveLength(1)
    // 갱신 토큰까지 취소
    fx.valid.clear()
    fx.refreshOk.clear()
    expect(await code(t.ai(`ext.${c.id}.whoAmI`, {}))).toBe('CONN-0019')
    const now = t.info(c.id)
    expect([now.state, now.signedIn, now.tools]).toEqual(['auth', false, []])
    expect(t.commands.has(`ext.${c.id}.whoAmI`)).toBe(false)
  }, 30000)

  it('로그아웃하면 다시 "로그인해야 함", 주소를 바꾸면 로그인 기록을 버린다', async () => {
    const fx = await oauthFixture()
    const t = await setup({ oauth: browser().oauth })
    const c = await t.settled(((await t.ui('connector.add', { name: 'oauth', kind: 'http', url: fx.url })) as ConnectorInfo).id)
    await t.ui('connector.login', { id: c.id })
    expect(((await t.ui('connector.logout', { id: c.id })) as ConnectorInfo).state).toBe('auth')
    await t.ui('connector.login', { id: c.id })
    expect(t.info(c.id).signedIn).toBe(true)
    await t.ui('connector.update', { id: c.id, name: 'oauth', kind: 'http', url: fx.url + '?v=2' })
    expect(t.info(c.id).signedIn).toBe(false)
    expect(t.logger.query({ event: 'connector.auth.cleared' })).toHaveLength(1)
  }, 30000)

  it('사용자가 준 클라이언트 ID는 등록 없이 쓰고, 비밀은 잠가 둔다', async () => {
    const fx = await oauthFixture({ noRegistration: true })
    const t = await setup({ oauth: browser().oauth })
    const id = ((await t.ui('connector.add', { name: 'oauth', kind: 'http', url: fx.url })) as ConnectorInfo).id
    await t.settled(id)
    expect(await code(t.ui('connector.login', { id }))).toBe('CONN-0021')
    await t.ui('connector.update', { id, name: 'oauth', kind: 'http', url: fx.url, oauthClientId: 'given-id', oauthClientSecret: 'given-secret' })
    expect(((await t.ui('connector.login', { id })) as ConnectorInfo).state).toBe('ready')
    expect(fx.seen.registered).toEqual([])
    expect(fx.seen.authorize.at(-1)!.get('client_id')).toBe('given-id')
    expect(fx.seen.token.at(-1)!.get('client_secret')).toBe('given-secret')
    expect([t.info(id).oauthClientId, t.info(id).oauthSecret]).toEqual(['given-id', true])
    expect(JSON.stringify(t.file.data)).not.toContain('given-secret')
    // 비밀을 비워 고치면 예전 값을 그대로 쓴다
    await t.ui('connector.update', { id, name: 'oauth', kind: 'http', url: fx.url, oauthClientId: 'given-id' })
    expect(t.info(id).oauthSecret).toBe(true)
  }, 30000)

  it('예전 서버(보호 자원 정보 없음)는 서버의 출처를 권한 서버로 본다', async () => {
    const fx = await oauthFixture({ legacy: true })
    const t = await setup({ oauth: browser().oauth })
    const id = ((await t.ui('connector.add', { name: 'legacy', kind: 'http', url: fx.url })) as ConnectorInfo).id
    expect((await t.settled(id)).state).toBe('auth')
    expect(((await t.ui('connector.login', { id })) as ConnectorInfo).state).toBe('ready')
  }, 30000)

  it('찾기와 로그인의 실패: 다른 자원, S256 없음, 거절', async () => {
    const t = await setup({ oauth: browser().oauth })
    for (const [o, want] of [
      [{ wrongResource: true }, { code: 'CONN-0020', reason: 'resource' }],
      [{ noS256: true }, { code: 'CONN-0020', reason: 'pkce' }],
      [{ deny: true }, { code: 'CONN-0022', reason: 'denied' }],
    ] as const) {
      const fx = await oauthFixture(o)
      const id = ((await t.ui('connector.add', { name: want.reason, kind: 'http', url: fx.url })) as ConnectorInfo).id
      await t.settled(id)
      const err = await t.ui('connector.login', { id }).then(
        () => undefined,
        (e: AppError) => e,
      )
      expect([err?.code, err?.context['reason']]).toEqual([want.code, want.reason])
      expect(t.info(id).signingIn).toBe(false)
    }
    expect(t.logger.query({ event: 'connector.auth.failed' })).toHaveLength(3)
    expect(t.logs()).not.toContain('127.0.0.1')
  }, 30000)

  it('헤더에 Authorization을 직접 넣으면 OAuth를 쓰지 않는다(거절은 CONN-0005)', async () => {
    const fx = await oauthFixture()
    const t = await setup({ oauth: browser().oauth })
    const id = ((await t.ui('connector.add', { name: 'own', kind: 'http', url: fx.url, headers: [{ key: 'Authorization', value: 'Bearer mine' }] })) as ConnectorInfo).id
    expect((await t.settled(id)).error?.code).toBe('CONN-0005')
  }, 30000)

  it('WWW-Authenticate와 자원 이름 읽기', () => {
    expect(parseChallenge('Bearer resource_metadata="https://a.example/.well-known/oauth-protected-resource", scope="x y", error="insufficient_scope"')).toEqual({
      metadata: 'https://a.example/.well-known/oauth-protected-resource',
      scope: 'x y',
      error: 'insufficient_scope',
    })
    expect(parseChallenge('Basic realm="x"')).toBeUndefined()
    expect(parseChallenge('Bearer')).toEqual({})
    expect(parseChallenge(null)).toBeUndefined()
    expect(canonicalResource('https://A.example/mcp#x')).toBe('https://a.example/mcp')
    expect(canonicalResource('https://a.example/')).toBe('https://a.example')
  })
})
