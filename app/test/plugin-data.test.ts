// 플러그인 스펙 3: 일정·할 일·업무·AI 예약 권한, 플러그인이 내놓는 데이터(data)와 다른 플러그인이 그것을 읽는 권한(data:<ID>).
// 실제 숨은 창은 쓰지 않는다(CodeHost를 가짜로 바꾼다). 바깥 네트워크에 닿지 않는다.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AgentRun, AgentSchedule } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { DATA_PERMISSION, EVENT_PERMISSIONS, isWritePermission, parsePluginDataLink, PERMISSIONS, pluginDataLink, PLUGIN_DATA_LINK, PLUGIN_SPEC, type PluginInfo } from '../src/shared/plugins'
import type { AiConfigFile } from '../src/main/ai/config'
import { AgentSchedules, MAX_PLUGIN_SCHEDULES, type ScheduleStart } from '../src/main/agent/schedules'
import { CommandRegistry } from '../src/main/core/commands'
import { JsonFile } from '../src/main/core/store'
import { MAX_TEXT, PluginData } from '../src/main/plugins/data'
import { manifestSchema, permissionFor, permits, trustsReadOnly } from '../src/main/plugins/manifest'
import { PLUGIN_API, PluginManager, type CodeHost, type HostCallbacks, type HostSpec, type PluginsFile } from '../src/main/plugins/manager'
import { registerPlugins } from '../src/main/plugins/module'
import { makeLogger, makeStore, tmp, waitFor } from './helpers'

const stops: (() => unknown)[] = []
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s()
})

const code = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === 'function' ? p() : p)
  } catch (e) {
    return e instanceof AppError ? e.code : String(e)
  }
  return 'ok'
}
const reason = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return (e as AppError).context?.['reason']
  }
  return 'ok'
}

const WS = 'a'.repeat(32)
const CH = 'c'.repeat(32)

/** 데이터를 내놓는 플러그인의 설명서 */
const ISSUES = {
  spec: 3,
  id: 'issues',
  name: '이슈',
  version: '1.0.0',
  main: 'main.js',
  commands: [
    { name: 'find', title: '이슈 찾기', readOnly: true },
    { name: 'get', title: '이슈 읽기', readOnly: true },
    { name: 'close', title: '이슈 닫기' },
  ],
  data: [{ name: 'issue', title: '이슈', search: 'find', read: 'get', plugins: ['board'] }],
}

describe('설명서(spec 3)', () => {
  it('새 권한을 받는다: 일정·할 일·업무·AI 예약, 그리고 다른 플러그인의 데이터(data:<ID>)', () => {
    expect(PLUGIN_SPEC).toBeGreaterThanOrEqual(3)
    for (const p of ['calendar.read', 'calendar.write', 'tasks.read', 'tasks.write', 'projects.read', 'schedules.read', 'schedules.write']) expect(p in PERMISSIONS, p).toBe(true)
    const base = { id: 'board', name: '보드', version: '1.0.0', settings: { entry: 'i.html' } }
    expect(manifestSchema.safeParse({ ...base, permissions: ['calendar.read', 'tasks.write', 'projects.read', 'schedules.read', 'schedules.write', 'data:issues'] }).success).toBe(true)
    expect(manifestSchema.safeParse({ ...base, permissions: ['data:Issues'] }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, permissions: ['data:'] }).success).toBe(false)
    expect(DATA_PERMISSION.test('data:issues')).toBe(true)
    // 쓰기 권한이 있으면 그 플러그인의 "읽기 전용" 명령도 AI가 부를 때 승인을 받는다
    expect(isWritePermission('schedules.write')).toBe(true)
    expect(trustsReadOnly(['schedules.read', 'data:issues', 'projects.read'])).toBe(true)
    expect(trustsReadOnly(['schedules.write'])).toBe(false)
    // 받을 수 있는 이벤트
    expect(EVENT_PERMISSIONS).toMatchObject({ 'calendar.changed': 'calendar.read', 'tasks.changed': 'tasks.read', 'agent.schedules': 'schedules.read' })
  })

  it('권한과 명령: 일정·할 일은 모듈과 읽기·쓰기로, 업무는 목록과 설정 읽기만. 예약·업무를 고치는 화면 전용 명령은 어느 권한으로도 안 된다', () => {
    expect(permissionFor({ id: 'calendar.events', module: 'calendar', readOnly: true })).toBe('calendar.read')
    expect(permissionFor({ id: 'calendar.createEvent', module: 'calendar', readOnly: false })).toBe('calendar.write')
    expect(permissionFor({ id: 'calendar.setSource', module: 'calendar', readOnly: false, uiOnly: true })).toBeUndefined()
    expect(permissionFor({ id: 'tasks.list', module: 'tasks', readOnly: true })).toBe('tasks.read')
    expect(permissionFor({ id: 'tasks.update', module: 'tasks', readOnly: false })).toBe('tasks.write')
    expect(permissionFor({ id: 'ai.projects', module: 'ai', readOnly: true })).toBe('projects.read')
    expect(permissionFor({ id: 'ai.projectInfo', module: 'ai', readOnly: true })).toBe('projects.read')
    expect(permissionFor({ id: 'ai.projectSet', module: 'ai', readOnly: false })).toBeUndefined()
    expect(permissionFor({ id: 'ai.saveProject', module: 'ai', readOnly: false, uiOnly: true })).toBeUndefined()
    expect(permissionFor({ id: 'agent.saveSchedule', module: 'agent', readOnly: false, uiOnly: true })).toBeUndefined()
    expect(permits(['projects.read'], { id: 'ai.projects', module: 'ai', readOnly: true })).toBe(true)
    expect(permits(['notes.read'], { id: 'ai.projects', module: 'ai', readOnly: true })).toBe(false)
  })

  it('내놓는 데이터(data): 찾는 명령과 읽는 명령은 자기 읽기 명령이어야 하고, 이름은 겹치지 않고, 자기 자신에게 허용한다고 적지 않는다', () => {
    const ok = manifestSchema.safeParse(ISSUES)
    expect(ok.success).toBe(true)
    // 기본: 앱에는 내놓고(app: true), 다른 플러그인에는 내놓지 않는다(plugins: [])
    expect(manifestSchema.parse({ ...ISSUES, data: [{ name: 'issue', title: '이슈', search: 'find' }] }).data[0]).toMatchObject({ app: true, plugins: [] })
    expect(manifestSchema.safeParse({ ...ISSUES, data: [{ name: 'issue', title: '이슈', search: 'find', plugins: 'all', app: false }] }).success).toBe(true)
    // 없는 명령, 쓰기 명령
    expect(manifestSchema.safeParse({ ...ISSUES, data: [{ name: 'issue', title: '이슈', search: 'nope' }] }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...ISSUES, data: [{ name: 'issue', title: '이슈', search: 'find', read: 'close' }] }).success).toBe(false)
    // 겹치는 이름, 자기 자신
    expect(manifestSchema.safeParse({ ...ISSUES, data: [ISSUES.data[0], ISSUES.data[0]] }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...ISSUES, data: [{ ...ISSUES.data[0], plugins: ['issues'] }] }).success).toBe(false)
    // 8가지까지
    const many = Array.from({ length: 9 }, (_, i) => ({ name: `d${i}`, title: 'x', search: 'find' }))
    expect(manifestSchema.safeParse({ ...ISSUES, data: many }).success).toBe(false)
  })

  it('데이터 링크는 플러그인·이름·id를 담고, id는 주소에 넣을 수 있게 바꾼다', () => {
    const link = pluginDataLink('issues', 'issue', 'PROJ-12/a b')
    expect(link).toBe('krillspace://plugin/issues/issue/PROJ-12%2Fa%20b')
    expect(PLUGIN_DATA_LINK.test(link)).toBe(true)
    expect(parsePluginDataLink(link)).toEqual({ plugin: 'issues', name: 'issue', id: 'PROJ-12/a b' })
    expect(parsePluginDataLink('krillspace://plugin/issues/issue/')).toBeUndefined()
    expect(parsePluginDataLink('krillspace://plugin/Issues/issue/1')).toBeUndefined()
    expect(parsePluginDataLink('krillspace://note/abc')).toBeUndefined()
  })
})

// ---- 내놓는 데이터: 찾기·읽기·허용 ----

function dataSetup(o: { waitMs?: number } = {}) {
  const logger = makeLogger()
  const commands = new CommandRegistry(logger)
  const calls: { command: string; args: unknown }[] = []
  let found: unknown = { items: [{ id: 'PROJ-1', title: '배치가 늦다', detail: '열림 · 김OO', link: 'https://issues.example/PROJ-1' }, { id: 'PROJ-2', title: '로그인 오류' }] }
  let doc: unknown = { title: '배치가 늦다', text: '새벽 배치가 40분 늦게 끝남', link: 'https://issues.example/PROJ-1' }
  commands.register({ id: 'plugin.issues.find', origin: 'plugin:issues', title: 'find', module: 'plugin', readOnly: true, args: z.record(z.string(), z.unknown()), run: async (a) => (calls.push({ command: 'find', args: a }), typeof found === 'function' ? (found as () => unknown)() : found) })
  commands.register({ id: 'plugin.issues.get', origin: 'plugin:issues', title: 'get', module: 'plugin', readOnly: true, args: z.record(z.string(), z.unknown()), run: async (a) => (calls.push({ command: 'get', args: a }), doc) })
  const info = (x: Partial<PluginInfo> & { id: string }): PluginInfo =>
    ({ name: x.id, version: '1.0.0', description: '', author: '', permissions: [], workspaces: [], blockedWorkspaces: [], enabled: true, active: true, signature: 'unsigned', places: {}, oauth: [], commands: [], ...x }) as PluginInfo
  const plugins: PluginInfo[] = [
    info({ id: 'issues', name: '이슈 관리', data: [{ name: 'issue', title: '이슈', search: 'plugin.issues.find', read: 'plugin.issues.get', app: true, plugins: ['board'] }] }),
    info({ id: 'board', permissions: ['data:issues'] }),
  ]
  const data = new PluginData({ plugins: () => plugins, commands, log: logger.module('plugin'), ...(o.waitMs ? { waitMs: o.waitMs } : {}) })
  return { data, plugins, calls, logger, setFound: (v: unknown) => (found = v), setDoc: (v: unknown) => (doc = v) }
}

describe('플러그인이 내놓는 데이터', () => {
  it('통합 검색에 나온다(화면만): 링크는 krillspace://plugin/…, 어느 플러그인의 무엇인지, AI가 읽을 도구 이름과 id', async () => {
    const s = dataSetup()
    const hits = await s.data.search('배치', 30, 'ui')
    expect(hits).toEqual([
      { provider: 'plugin', link: 'krillspace://plugin/issues/issue/PROJ-1', title: '배치가 늦다', subtitle: '이슈 관리 · 이슈', snippet: '열림 · 김OO', score: 0.2, read: { tool: 'plugin_issues_get', id: 'PROJ-1' } },
      { provider: 'plugin', link: 'krillspace://plugin/issues/issue/PROJ-2', title: '로그인 오류', subtitle: '이슈 관리 · 이슈', score: 0.2, read: { tool: 'plugin_issues_get', id: 'PROJ-2' } },
    ])
    expect(s.calls[0]).toEqual({ command: 'find', args: { query: '배치', limit: 8 } })
    // AI의 통합 검색에는 넣지 않는다(AI는 그 플러그인의 명령을 직접 부른다). 한 글자로는 묻지 않는다
    expect(await s.data.search('배치', 30, 'ai')).toEqual([])
    expect(await s.data.search('배', 30, 'ui')).toEqual([])
    // 앱에 내놓지 않은 것(app: false), 꺼 둔 플러그인의 것은 나오지 않는다
    s.plugins[0].data![0].app = false
    expect(await s.data.search('배치', 30, 'ui')).toEqual([])
    s.plugins[0].data![0].app = true
    s.plugins[0].active = false
    expect(await s.data.search('배치', 30, 'ui')).toEqual([])
  })

  it('플러그인이 준 값은 모양을 확인한다: 틀린 항목은 빼고(PLUGIN-0042를 남김), 모양이 아예 틀리거나 늦으면 그 출처를 뺀다', async () => {
    const s = dataSetup({ waitMs: 60 })
    s.setFound({ items: [{ id: 'ok', title: '좋음' }, { id: 'has space', title: 'x' }, { id: 'a', title: '' }, { id: 'b', title: 'b', link: 'http://plain.example' }, { title: 'id 없음' }] })
    expect((await s.data.search('무엇', 30, 'ui')).map((h) => h.title)).toEqual(['좋음'])
    expect(s.logger.query({ event: 'plugin.data.failed' })[0]).toMatchObject({ code: 'PLUGIN-0042', plugin: 'issues', bad: 4 })
    s.setFound({ files: [] })
    expect(await s.data.search('무엇', 30, 'ui')).toEqual([])
    expect(s.logger.query({ event: 'plugin.data.failed' })[0]).toMatchObject({ code: 'PLUGIN-0042' })
    s.setFound(() => new Promise(() => undefined))
    expect(await s.data.search('무엇', 30, 'ui')).toEqual([])
    expect(s.logger.query({ event: 'plugin.data.failed' })[0]).toMatchObject({ code: 'PLUGIN-0041' })
    // 로그에 검색어와 제목은 남기지 않는다
    expect(JSON.stringify(s.logger.query({}))).not.toMatch(/무엇|좋음/)
  })

  it('링크를 열면 읽는 명령으로 내용을 받는다. 읽는 명령이 없거나 앱에 내놓지 않았으면 PLUGIN-0044', async () => {
    const s = dataSetup()
    expect(await s.data.open('krillspace://plugin/issues/issue/PROJ-1')).toEqual({ plugin: 'issues', pluginName: '이슈 관리', source: 'issue', sourceTitle: '이슈', id: 'PROJ-1', title: '배치가 늦다', text: '새벽 배치가 40분 늦게 끝남', link: 'https://issues.example/PROJ-1' })
    expect(s.calls.at(-1)).toEqual({ command: 'get', args: { id: 'PROJ-1' } })
    // 긴 글은 자르고, 제목이 없으면 id를 쓴다. https가 아닌 원본 주소는 답 전체를 받지 않는다
    s.setDoc({ text: 'x'.repeat(MAX_TEXT + 10) })
    const long = await s.data.open('krillspace://plugin/issues/issue/PROJ-1')
    expect([long.title, long.text.length]).toEqual(['PROJ-1', MAX_TEXT])
    s.setDoc({ text: 'a', link: 'javascript:alert(1)' })
    expect(await code(s.data.open('krillspace://plugin/issues/issue/PROJ-1'))).toBe('PLUGIN-0042')
    expect(await reason(s.data.open('krillspace://plugin/nope/issue/1'))).toBe('off')
    expect(await reason(s.data.open('krillspace://plugin/issues/other/1'))).toBe('source')
    expect(await reason(s.data.open('krillspace://note/abc'))).toBe('link')
    delete s.plugins[0].data![0].read
    expect(await reason(s.data.open('krillspace://plugin/issues/issue/PROJ-1'))).toBe('read')
    expect(await code(s.data.open('krillspace://plugin/issues/issue/PROJ-1'))).toBe('PLUGIN-0044')
    s.plugins[0].data![0].app = false
    expect(await reason(s.data.open('krillspace://plugin/issues/issue/PROJ-1'))).toBe('denied')
  })

  it('다른 플러그인: 내놓는 쪽이 허용했고 읽는 쪽이 data:<ID> 권한을 받았을 때만 찾고 읽는다(아니면 PLUGIN-0044)', async () => {
    const s = dataSetup()
    const board = { id: 'board', granted: ['data:issues'] }
    expect(s.data.sources(board)).toEqual([{ plugin: 'issues', pluginName: '이슈 관리', name: 'issue', title: '이슈', canRead: true }])
    expect((await s.data.searchFor(board, 'issues', 'issue', '배치', 5)).items.map((x) => x.id)).toEqual(['PROJ-1', 'PROJ-2'])
    expect(s.calls.at(-1)).toEqual({ command: 'find', args: { query: '배치', limit: 5 } })
    expect((await s.data.readFor(board, 'issues', 'issue', 'PROJ-1')).text).toBe('새벽 배치가 40분 늦게 끝남')
    // 새것부터
    expect(s.logger.query({ event: 'plugin.data.used' }).map((x) => [x['plugin'], x['by'], x['op']])).toEqual([['issues', 'board', 'read'], ['issues', 'board', 'search']])
    // 권한이 없는 플러그인: 출처가 있는지도 알려 주지 않는다
    const none = { id: 'board', granted: ['notes.read'] }
    expect(s.data.sources(none)).toEqual([])
    expect(await reason(s.data.searchFor(none, 'issues', 'issue', '배치', 5))).toBe('permission')
    expect(await reason(s.data.readFor(none, 'issues', 'nope', 'x'))).toBe('permission')
    // 권한은 있지만 내놓는 쪽이 이 플러그인을 적지 않았다
    const other = { id: 'other', granted: ['data:issues'] }
    expect(s.data.sources(other)).toEqual([])
    expect(await reason(s.data.searchFor(other, 'issues', 'issue', '배치', 5))).toBe('denied')
    // 'all'이면 권한을 받은 모든 플러그인에
    s.plugins[0].data![0].plugins = 'all'
    expect(s.data.sources(other)).toHaveLength(1)
    // 자기 데이터를 이 길로 읽지 않는다. 꺼 둔 플러그인의 것은 읽지 못한다
    expect(await reason(s.data.searchFor({ id: 'issues', granted: ['data:issues'] }, 'issues', 'issue', 'x', 5))).toBe('permission')
    s.plugins[0].active = false
    expect(s.data.sources(board)).toEqual([])
    expect(await reason(s.data.readFor(board, 'issues', 'issue', 'PROJ-1'))).toBe('off')
  })
})

// ---- 플러그인 관리자를 거쳐: krillspace.schedules.*, krillspace.data.* ----

class FakeHost implements CodeHost {
  constructor(
    readonly spec: HostSpec,
    readonly cb: HostCallbacks,
    private readonly handlers: Record<string, (args: unknown) => unknown>,
  ) {}
  async start() {}
  async invoke(name: string, args: unknown) {
    const h = this.handlers[name]
    if (!h) throw new AppError('PLUGIN-0009', {})
    return h(args)
  }
  emit() {}
  stop() {}
}

function bundle(manifest: Record<string, unknown>, files: Record<string, string> = {}): string {
  const dir = tmp()
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest))
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  return dir
}

async function setup() {
  const s = await makeStore()
  const commands = new CommandRegistry(s.logger)
  const file: { data: unknown } = { data: { v: 1, plugins: [] } }
  const secrets = { available: () => true, encrypt: (t: string) => 'S' + Buffer.from(t).toString('base64'), decrypt: (b: string) => Buffer.from(b.slice(1), 'base64').toString() }
  const started: { s: AgentSchedule; x: ScheduleStart }[] = []
  let now = new Date(2026, 11, 15, 8, 0).getTime()
  const schedules = new AgentSchedules({
    file: new JsonFile<AiConfigFile>(join(tmp(), 'agent-schedules.json'), () => ({ v: 1 }), s.logger.module('agent')),
    secrets,
    log: s.logger.module('agent'),
    now: () => now,
    changed: () => undefined,
    projectOk: (id) => id === 'default',
    aiAllowed: () => true,
    start: (sc, x) => {
      started.push({ s: sc, x })
      return { id: String(started.length).padStart(12, '0'), thread: 'beefbeefbeef', state: 'running' } as AgentRun
    },
  })
  const m: PluginManager = new PluginManager({
    commands,
    bus: s.bus,
    log: s.logger.module('plugin'),
    dir: join(tmp(), 'plugins'),
    file: { read: () => structuredClone(file.data), write: (d: PluginsFile) => (file.data = structuredClone(d)) },
    devMode: () => true,
    makeHost: (spec, cb) =>
      new FakeHost(spec, cb, {
        find: (a) => ({ items: [{ id: 'PROJ-1', title: `찾음: ${(a as { query: string }).query}` }] }),
        get: (a) => ({ title: '배치가 늦다', text: `내용 ${(a as { id: string }).id}` }),
      }),
    times: { callMs: 500 },
    schedules,
    data: { sources: (c) => data.sources(c), searchFor: (c, p, n, q, l) => data.searchFor(c, p, n, q, l), readFor: (c, p, n, id) => data.readFor(c, p, n, id) },
  })
  const data = new PluginData({ plugins: () => m.list(), commands, log: s.logger.module('plugin') })
  let picked: string | undefined
  registerPlugins(m, commands, { pickFolder: async () => picked })
  stops.push(() => m.shutdown())
  const ui = (id: string, args: unknown = {}) => commands.execute(id, args, { opId: 'op', source: 'ui' })
  const install = async (folder: string) => {
    picked = folder
    const preview = (await ui('plugin.inspect')) as { token: string }
    return ui('plugin.install', { token: preview.token })
  }
  return { ...s, commands, m, schedules, started, data, ui, install, set: (t: number) => (now = t) }
}

const SCHED = { name: '이슈 아침 정리', project: 'default', prompt: '열린 이슈를 정리해 줘', when: { kind: 'time', at: '09:00', days: [] }, enabled: true }
const PLANNER = { spec: 3, id: 'planner', name: '계획', version: '1.0.0', permissions: ['schedules.read', 'schedules.write'], settings: { entry: 'i.html' } }

describe('플러그인의 AI 예약(krillspace.schedules.*)', () => {
  it('schedules.write로 예약을 만든다: 만든 플러그인이 적히고, 맡길 글을 플러그인이 썼으므로 언제나 조심 실행으로 돈다', async () => {
    const s = await setup()
    await s.install(bundle(PLANNER, { 'i.html': '' }))
    for (const c of ['krillspace.schedules.list', 'krillspace.schedules.save', 'krillspace.schedules.remove', 'krillspace.schedules.run']) expect(PLUGIN_API).toContain(c)
    const made = (await s.m.call('planner', 'krillspace.schedules.save', SCHED)) as AgentSchedule & { mine: boolean }
    expect(made).toMatchObject({ name: '이슈 아침 정리', by: 'planner', mine: true, enabled: true })
    // 사용자가 만든 것과 함께 보인다(mine으로 가린다)
    const own = s.schedules.save({ name: '내 예약', project: 'default', prompt: 'p', when: { kind: 'time', at: '10:00', days: [] }, enabled: true })
    const list = (await s.m.call('planner', 'krillspace.schedules.list', {})) as (AgentSchedule & { mine: boolean })[]
    expect(list.map((x) => [x.name, x.mine])).toEqual([['이슈 아침 정리', true], ['내 예약', false]])
    // 때가 되어 도는 것도, 플러그인이 지금 돌리는 것도, 사용자가 화면에서 지금 돌리는 것도 조심 실행
    s.set(new Date(2026, 11, 15, 9, 0, 30).getTime())
    s.schedules.tick()
    expect(await s.m.call('planner', 'krillspace.schedules.run', { id: made.id })).toEqual({ run: '000000000002' })
    s.schedules.runNow(made.id)
    expect(s.started.map((x) => x.x.guarded)).toEqual([true, true, true])
    expect(s.started[0].x.prompt).toContain('planner')
    // 사용자가 만든 예약의 지금 돌리기는 그대로(조심 실행이 아님)
    s.schedules.runNow(own.id)
    expect(s.started.at(-1)!.x.guarded).toBe(false)
    // 사용자가 화면에서 고쳐도 만든 플러그인은 남는다
    expect(s.schedules.save({ ...made, name: '고친 이름' }).by).toBe('planner')
    // 로그에는 이름과 맡길 글을 남기지 않는다
    expect(JSON.stringify(s.logger.query({}))).not.toMatch(/이슈 아침 정리|열린 이슈/)
  })

  it('자기가 만든 것만 고치고 돌리고 지운다(AGENT-0026 owner). 플러그인마다 정한 수까지', async () => {
    const s = await setup()
    await s.install(bundle(PLANNER, { 'i.html': '' }))
    const own = s.schedules.save({ name: '내 예약', project: 'default', prompt: 'p', when: { kind: 'time', at: '10:00', days: [] }, enabled: true })
    expect(await reason(s.m.call('planner', 'krillspace.schedules.save', { ...SCHED, id: own.id }))).toBe('owner')
    expect(await code(s.m.call('planner', 'krillspace.schedules.remove', { id: own.id }))).toBe('AGENT-0026')
    expect(await reason(s.m.call('planner', 'krillspace.schedules.run', { id: own.id }))).toBe('owner')
    expect(s.schedules.list()).toHaveLength(1)
    expect(s.started).toHaveLength(0)
    const made = (await s.m.call('planner', 'krillspace.schedules.save', SCHED)) as AgentSchedule
    expect(((await s.m.call('planner', 'krillspace.schedules.save', { ...SCHED, id: made.id, name: '바꾼 이름', once: true })) as AgentSchedule).name).toBe('바꾼 이름')
    expect(await s.m.call('planner', 'krillspace.schedules.remove', { id: made.id })).toBeNull()
    expect(s.schedules.list().map((x) => x.name)).toEqual(['내 예약'])
    for (let i = 0; i < MAX_PLUGIN_SCHEDULES; i++) await s.m.call('planner', 'krillspace.schedules.save', { ...SCHED, name: `예약 ${i}` })
    expect(await reason(s.m.call('planner', 'krillspace.schedules.save', SCHED))).toBe('count')
    // 틀린 인자, 없는 업무
    expect(await code(s.m.call('planner', 'krillspace.schedules.save', { ...SCHED, prompt: '' }))).toBe('CORE-0002')
    expect(await code(s.m.call('planner', 'krillspace.schedules.save', { ...SCHED, name: '다른 업무', project: 'abcdef012345' }))).toBe('AGENT-0026')
  })

  it('권한이 없으면 PLUGIN-0006. 읽기 권한만으로는 만들지 못하고, 채널 글 예약은 열어 준 워크스페이스의 채널만(PLUGIN-0015)', async () => {
    const s = await setup()
    await s.install(bundle({ ...PLANNER, id: 'reader', permissions: ['schedules.read'] }, { 'i.html': '' }))
    await s.install(bundle({ ...PLANNER, id: 'nothing', permissions: ['notes.read'] }, { 'i.html': '' }))
    await s.install(bundle({ ...PLANNER, permissions: ['schedules.write', 'chat.read'] }, { 'i.html': '' }))
    expect(await s.m.call('reader', 'krillspace.schedules.list', {})).toEqual([])
    expect(await code(s.m.call('reader', 'krillspace.schedules.save', SCHED))).toBe('PLUGIN-0006')
    expect(await code(s.m.call('nothing', 'krillspace.schedules.list', {}))).toBe('PLUGIN-0006')
    // 쓰기 권한만 있으면 목록은 읽지 못한다
    expect(await code(s.m.call('planner', 'krillspace.schedules.list', {}))).toBe('PLUGIN-0006')
    const chat = { ...SCHED, when: { kind: 'chat', ws: WS, channel: CH, on: 'mention' } }
    expect(await code(s.m.call('planner', 'krillspace.schedules.save', chat))).toBe('PLUGIN-0015')
    await s.ui('plugin.setWorkspace', { id: 'planner', ws: WS, on: true })
    expect(await s.m.call('planner', 'krillspace.schedules.save', chat)).toMatchObject({ by: 'planner', when: { kind: 'chat', ws: WS } })
    // 예약을 고치는 앱 명령(화면 전용)은 플러그인이 직접 부르지 못한다
    expect(await code(s.m.call('planner', 'agent.saveSchedule', SCHED))).not.toBe('ok')
  })

  it('플러그인을 지우면 그 플러그인이 만든 예약은 꺼 둔다(지우지는 않는다)', async () => {
    const s = await setup()
    await s.install(bundle(PLANNER, { 'i.html': '' }))
    await s.m.call('planner', 'krillspace.schedules.save', SCHED)
    const own = s.schedules.save({ name: '내 예약', project: 'default', prompt: 'p', when: { kind: 'time', at: '10:00', days: [] }, enabled: true })
    await s.ui('plugin.remove', { id: 'planner' })
    expect(s.schedules.list().map((x) => [x.name, x.enabled])).toEqual([['이슈 아침 정리', false], ['내 예약', true]])
    expect(s.logger.query({ event: 'agent.schedule.orphaned' }).at(-1)).toMatchObject({ plugin: 'planner', count: 1 })
    expect(s.schedules.list().find((x) => x.id === own.id)!.by).toBeUndefined()
  })
})

describe('플러그인 사이의 데이터(krillspace.data.*)', () => {
  it('내놓는 플러그인과 읽는 플러그인을 설치하면: 목록에 내놓는 데이터가 보이고, 읽는 쪽이 찾고 읽는다', async () => {
    const s = await setup()
    await s.install(bundle(ISSUES, { 'main.js': '' }))
    await s.install(bundle({ spec: 3, id: 'board', name: '보드', version: '1.0.0', permissions: ['data:issues'], settings: { entry: 'i.html' } }, { 'i.html': '' }))
    await s.install(bundle({ spec: 3, id: 'other', name: '다른 것', version: '1.0.0', permissions: ['data:issues'], settings: { entry: 'i.html' } }, { 'i.html': '' }))
    await waitFor(() => s.commands.has('plugin.issues.find'))
    expect(s.m.list().find((p) => p.id === 'issues')!.data).toEqual([{ name: 'issue', title: '이슈', search: 'plugin.issues.find', read: 'plugin.issues.get', app: true, plugins: ['board'] }])
    expect(s.m.list().find((p) => p.id === 'board')!.data).toBeUndefined()
    expect(await s.m.call('board', 'krillspace.data.sources', {})).toEqual([{ plugin: 'issues', pluginName: '이슈', name: 'issue', title: '이슈', canRead: true }])
    expect(await s.m.call('board', 'krillspace.data.search', { plugin: 'issues', name: 'issue', query: '배치' })).toEqual({ items: [{ id: 'PROJ-1', title: '찾음: 배치' }] })
    expect(await s.m.call('board', 'krillspace.data.read', { plugin: 'issues', name: 'issue', id: 'PROJ-1' })).toMatchObject({ plugin: 'issues', title: '배치가 늦다', text: '내용 PROJ-1' })
    // 내놓는 쪽이 적지 않은 플러그인은 권한이 있어도 읽지 못한다. 다른 플러그인의 명령을 직접 부르는 것은 여전히 안 된다
    expect(await s.m.call('other', 'krillspace.data.sources', {})).toEqual([])
    expect(await code(s.m.call('other', 'krillspace.data.search', { plugin: 'issues', name: 'issue', query: '배치' }))).toBe('PLUGIN-0044')
    expect(await code(s.m.call('board', 'plugin.issues.get', { id: 'PROJ-1' }))).toBe('PLUGIN-0006')
    expect(await code(s.m.call('board', 'krillspace.data.search', { plugin: 'issues', name: 'issue' }))).toBe('CORE-0002')
    // 앱의 통합 검색에도 나오고, 링크를 열면 내용을 읽는다(화면 전용 명령은 index.ts가 건다: 여기서는 open을 직접)
    const hits = await s.data.search('배치', 30, 'ui')
    expect(hits[0]).toMatchObject({ provider: 'plugin', link: 'krillspace://plugin/issues/issue/PROJ-1', read: { tool: 'plugin_issues_get', id: 'PROJ-1' } })
    expect((await s.data.open(hits[0].link)).text).toBe('내용 PROJ-1')
    // 내놓는 플러그인을 끄면 더는 읽지 못한다
    await s.ui('plugin.enable', { id: 'issues', on: false })
    expect(await s.m.call('board', 'krillspace.data.sources', {})).toEqual([])
    expect(await reason(s.m.call('board', 'krillspace.data.read', { plugin: 'issues', name: 'issue', id: 'PROJ-1' }))).toBe('off')
  })
})
