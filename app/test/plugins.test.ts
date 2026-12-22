// 플러그인: 묶음 확인과 설치, 권한 안의 명령만 부르기, 워크스페이스 열기, 코드 플러그인의 명령(가짜 host), 파일 내보내기.
// 실제 숨은 창(Electron)은 e2e에서 본다. 여기서는 CodeHost를 가짜로 바꿔 관리자의 규칙만 본다.
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AppEvent } from '../src/shared/api'
import { AppError, type ErrorCode } from '../src/shared/codes'
import { CommandRegistry } from '../src/main/core/commands'
import { LinkRegistry } from '../src/main/core/links'
import { registerCore } from '../src/main/core/module'
import { SearchRegistry } from '../src/main/core/search'
import { registerNotes } from '../src/main/notes/module'
import { manifestSchema, permissionFor, placesOf, pluginCsp, scriptErrorText, trustsReadOnly } from '../src/main/plugins/manifest'
import { hashFiles, MAX_RESULT, PluginManager, readManifest, walk, type CodeHost, type HostCallbacks, type HostSpec, type PluginsFile, type WsPolicy } from '../src/main/plugins/manager'
import { registerPlugins } from '../src/main/plugins/module'
import { makeLogger, makeStore, tmp, waitFor } from './helpers'
import { team } from './app-helpers'
import { codeOf, id16, seed } from './sync-helpers'
import { PLUGIN_SPEC, type PluginInfo } from '../src/shared/plugins'
import { JsonFile } from '../src/main/core/store'
import { randomKey, signerFromSeed } from '../src/main/format/crypto'
import { openPayload, sealPayload } from '../src/main/format/change'
import { plgDoc } from '../src/main/plugins/policy'
import { checkSig, fingerprint, keyText, makeSig, parseKeyText, SIG_FILE } from '../src/main/plugins/signature'
import type { Secrets } from '../src/main/plugins/store'
import { DeviceTrust, type TrustFile } from '../src/main/plugins/trust'

const stops: (() => unknown)[] = []
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s()
})

/** 플러그인 묶음 폴더를 만든다 */
function bundle(manifest: Record<string, unknown>, files: Record<string, string> = {}): string {
  const dir = tmp()
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest))
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  return dir
}

const PANEL = { id: 'hello', name: '인사', version: '1.0.0', permissions: ['notes.read'], panel: { title: '인사', entry: 'index.html' } }

/** 가짜 코드 플러그인: 명령에 답하고, 앱의 명령을 부를 수 있다 */
class FakeHost implements CodeHost {
  started = false
  stopped = false
  events: AppEvent[] = []
  fail?: ErrorCode
  constructor(
    readonly spec: HostSpec,
    readonly cb: HostCallbacks,
    private readonly handlers: Record<string, (args: unknown, cb: HostCallbacks) => unknown>,
  ) {}
  async start() {
    if (this.fail) throw new AppError(this.fail, { stage: 'start', ...(this.fail === 'PLUGIN-0049' ? { peerText: 'Uncaught ReferenceError: Buffer is not defined (main.js:12)' } : {}) })
    this.started = true
  }
  metas: unknown[] = []
  async invoke(name: string, args: unknown, _ms: number, meta?: unknown) {
    const h = this.handlers[name]
    if (!h) throw new AppError('PLUGIN-0009', { peerText: 'no handler' })
    this.metas.push(meta)
    return h(args, this.cb)
  }
  emit(e: AppEvent) {
    this.events.push(e)
  }
  stop() {
    this.stopped = true
  }
}

async function setup(opts: { dev?: boolean; file?: { data: unknown }; handlers?: Record<string, (args: unknown, cb: HostCallbacks) => unknown>; failStart?: ErrorCode; restartMs?: number[]; dir?: string; trust?: { device: DeviceTrust; policies: () => WsPolicy[] } } = {}) {
  const s = await makeStore()
  const commands = new CommandRegistry(s.logger)
  const links = new LinkRegistry()
  const search = new SearchRegistry()
  registerCore(commands, links, search, s.logger, { summary: () => ({}), settings: () => ({}), bundleDir: tmp(), reveal: () => {} })
  registerNotes(() => s.store, commands, links, search)
  commands.register({ id: 'app.info', title: '앱 정보', module: 'core', readOnly: true, args: z.object({}), run: () => ({ version: '0' }) })
  // 채팅 명령 흉내(워크스페이스를 인자로 받는다)
  commands.register({ id: 'chat.messages', title: '메시지', module: 'chat', readOnly: true, args: z.object({ ws: z.string() }), run: (a) => ({ ws: a.ws, messages: [] }) })
  const file = opts.file ?? { data: { v: 1, plugins: [] } }
  const dir = opts.dir ?? join(tmp(), 'plugins')
  const dev = { on: opts.dev ?? true }
  const hosts: FakeHost[] = []
  const m = new PluginManager({
    commands,
    bus: s.bus,
    log: s.logger.module('plugin'),
    dir,
    file: { read: () => structuredClone(file.data), write: (d: PluginsFile) => (file.data = structuredClone(d)) },
    devMode: () => dev.on,
    makeHost: (spec, cb) => {
      const h = new FakeHost(spec, cb, opts.handlers ?? {})
      if (opts.failStart) h.fail = opts.failStart
      hosts.push(h)
      return h
    },
    times: { callMs: 500, ...(opts.restartMs ? { restartMs: opts.restartMs } : {}) },
    // 터미널 t-shop의 AI는 업무 shop, 그 밖은 기본 업무
    projectOf: (term) => (term === 't-shop' ? 'shop' : 'default'),
    ...(opts.trust ? { trust: opts.trust } : {}),
  })
  let picked: string | undefined
  const policies = opts.trust && { list: opts.trust.policies }
  registerPlugins(m, commands, { pickFolder: async () => picked, ...(opts.trust ? { trust: opts.trust.device, policies: () => policies as never } : {}) })
  stops.push(() => m.shutdown())
  const ui = (id: string, args: unknown = {}) => commands.execute(id, args, { opId: 'op', source: 'ui' })
  const install = async (folder: string) => {
    picked = folder
    const preview = (await ui('plugin.inspect')) as { token: string }
    return ui('plugin.install', { token: preview.token })
  }
  const logs = () => JSON.stringify(s.logger.query({}))
  return { ...s, commands, m, file, dir, dev, hosts, ui, install, logs, pick: (p: string | undefined) => (picked = p) }
}

async function text(body: string | Buffer): Promise<string> {
  return typeof body === 'string' ? body : body.toString()
}

const code = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return (e as AppError).code
  }
  return 'ok'
}

describe('설명서와 묶음', () => {
  it('설명서의 형식을 확인한다', () => {
    expect(manifestSchema.safeParse(PANEL).success).toBe(true)
    // ID는 영문 소문자와 숫자만(주소의 호스트 이름이 된다)
    expect(manifestSchema.safeParse({ ...PANEL, id: 'Hello' }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...PANEL, id: 'he-llo' }).success).toBe(false)
    // 모르는 권한, http 바깥 출처는 받지 않는다
    expect(manifestSchema.safeParse({ ...PANEL, permissions: ['root'] }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...PANEL, permissions: ['net:http://example.com'] }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...PANEL, permissions: ['net:https://api.example.com'] }).success).toBe(true)
    // spec 7: 하위 주소 모두(*.). 너무 넓은 것(*.net, *.)은 받지 않는다
    expect(manifestSchema.safeParse({ ...PANEL, permissions: ['net:https://*.atlassian.net'] }).success).toBe(true)
    for (const bad of ['net:https://*.net', 'net:https://*.', 'net:https://*', 'net:https://a.*.com']) expect(manifestSchema.safeParse({ ...PANEL, permissions: [bad] }).success, bad).toBe(false)
    // keys: 이름 규칙, 개수, oauth와 겹치지 않음
    expect(manifestSchema.safeParse({ ...PANEL, keys: { jira: { title: 'Jira', user: 'Email' } } }).success).toBe(true)
    expect(manifestSchema.safeParse({ ...PANEL, keys: { Jira: {} } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...PANEL, keys: { a: {}, b: {}, c: {}, d: {}, e: {} } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...PANEL, keys: { main: {} }, oauth: { main: {} } }).success).toBe(false)
    // 화면도 코드도 없으면, 코드 없이 명령을 밝히면, 폴더 밖을 가리키면 틀림
    expect(manifestSchema.safeParse({ ...PANEL, panel: undefined }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...PANEL, commands: [{ name: 'x', title: 'x' }] }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...PANEL, panel: { title: 'x', entry: '../index.html' } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...PANEL, main: '/abs/main.js' }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...PANEL, main: 'a.js', commands: [{ name: 'x', title: 'x' }, { name: 'x', title: 'y' }] }).success).toBe(false)
  })

  it('나타나는 자리: 설정 화면, 앱 탭, 채널 탭을 밝힌다. 예전 판의 panel은 설정 화면으로 본다', () => {
    const base = { spec: 2, id: 'hello', name: '인사', version: '1.0.0' }
    // 예전 판(spec 없음)의 panel
    expect(placesOf(manifestSchema.parse(PANEL))).toEqual({ settings: { title: '인사', entry: 'index.html' } })
    expect(manifestSchema.parse(PANEL).spec).toBe(1)
    // 세 자리를 함께. 설정 화면의 제목이 없으면 플러그인 이름
    const all = manifestSchema.parse({ ...base, settings: { entry: 'set.html' }, app: { title: '보드', entry: 'app.html', icon: 'table' }, channelTab: { title: '투표', entry: 'tab/index.html' } })
    expect(placesOf(all)).toEqual({ settings: { title: '인사', entry: 'set.html' }, app: { title: '보드', entry: 'app.html', icon: 'table' }, channelTab: { title: '투표', entry: 'tab/index.html' } })
    // 작업 탭의 두 자리: 업무 위의 탭과 옆 칸(옆 칸은 아이콘 이름을 가질 수 있다). 이 둘만 있어도 된다
    const work = manifestSchema.parse({ ...base, spec: 3, projectTab: { title: '보드', entry: 'board.html' }, workPanel: { title: '곁', entry: 'side.html', icon: 'list' } })
    expect(placesOf(work)).toEqual({ projectTab: { title: '보드', entry: 'board.html' }, workPanel: { title: '곁', entry: 'side.html', icon: 'list' } })
    expect(placesOf(manifestSchema.parse({ ...base, workPanel: { title: '곁', entry: 'side.html' } }))).toEqual({ workPanel: { title: '곁', entry: 'side.html' } })
    expect(manifestSchema.safeParse({ ...base, projectTab: { entry: 'board.html' } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, workPanel: { title: 'x', entry: 'side.html', icon: '<svg>' } }).success).toBe(false)
    // 자리 하나만 있어도 된다. settings가 panel보다 먼저다
    expect(placesOf(manifestSchema.parse({ ...base, app: { title: '보드', entry: 'app.html' } }))).toEqual({ app: { title: '보드', entry: 'app.html' } })
    expect(placesOf(manifestSchema.parse({ ...base, panel: { title: '옛', entry: 'old.html' }, settings: { title: '새', entry: 'new.html' } })).settings).toEqual({ title: '새', entry: 'new.html' })
    // 화면이 없는 플러그인(코드와 연동만)
    expect(placesOf(manifestSchema.parse({ ...base, main: 'main.js' }))).toEqual({})
    // 틀린 것: 앱이 모르는 새 형식, html이 아닌 문서, 폴더 밖, 제목 없는 앱 탭, 글자가 아닌 아이콘 이름
    expect(manifestSchema.safeParse({ ...base, spec: PLUGIN_SPEC + 1, app: { title: 'x', entry: 'a.html' } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, app: { title: 'x', entry: 'a.js' } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, channelTab: { title: 'x', entry: '../a.html' } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, app: { entry: 'a.html' } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, app: { title: 'x', entry: 'a.html', icon: '<svg>' } }).success).toBe(false)
    // OAuth 연결: 이름마다 담아 배포할 클라이언트(없어도 됨). 비밀만 있거나, 비밀이 필요한데 ID만 담은 것, 틀린 이름은 받지 않는다
    const withOauth = (oauth: unknown) => manifestSchema.safeParse({ ...base, settings: { entry: 'set.html' }, oauth })
    expect(manifestSchema.parse({ ...base, settings: { entry: 'set.html' }, oauth: { github: { title: 'GitHub', clientId: ' id-1 ', clientSecret: 's-1', needsSecret: true }, ms: {} } }).oauth).toEqual({
      github: { title: 'GitHub', clientId: 'id-1', clientSecret: 's-1', needsSecret: true },
      ms: { needsSecret: false },
    })
    expect(withOauth({ github: { clientSecret: 's-1' } }).success).toBe(false)
    expect(withOauth({ github: { clientId: 'id-1', needsSecret: true } }).success).toBe(false)
    expect(withOauth({ 'Git-Hub': {} }).success).toBe(false)
    expect(withOauth(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`s${i}`, {}]))).success).toBe(false)
    // 밝힌 자리의 문서가 묶음에 있어야 한다
    const two = { ...base, app: { title: '보드', entry: 'app.html' }, channelTab: { title: '투표', entry: 'tab.html' } }
    let err: unknown
    try {
      readManifest(bundle(two, { 'app.html': '<p>' }))
    } catch (e) {
      err = e
    }
    expect(err).toMatchObject({ code: 'PLUGIN-0002', context: { issues: [{ path: 'channelTab.entry', kind: 'missing' }] } })
    expect(readManifest(bundle(two, { 'app.html': '<p>', 'tab.html': '<p>' })).id).toBe('hello')
    let err2: unknown
    try {
      readManifest(bundle({ ...base, projectTab: { title: '보드', entry: 'board.html' }, workPanel: { title: '곁', entry: 'side.html' } }, { 'board.html': '<p>' }))
    } catch (e) {
      err2 = e
    }
    expect(err2).toMatchObject({ code: 'PLUGIN-0002', context: { issues: [{ path: 'workPanel.entry', kind: 'missing' }] } })
  })

  it('설치 창과 목록이 자리를 알려 준다', async () => {
    const s = await setup()
    s.pick(bundle({ spec: 2, id: 'board', name: '보드', version: '1.0.0', app: { title: '보드', entry: 'app.html', icon: 'table' }, channelTab: { title: '보드', entry: 'app.html' } }, { 'app.html': '<p>' }))
    const preview = (await s.ui('plugin.inspect')) as { token: string; places: string[] }
    expect(preview.places).toEqual(['app', 'channelTab'])
    const info = (await s.ui('plugin.install', { token: preview.token })) as PluginInfo
    expect(info.places).toEqual({ app: { title: '보드', entry: 'app.html', icon: 'table' }, channelTab: { title: '보드', entry: 'app.html' } })
    s.pick(bundle({ spec: 3, id: 'side', name: '곁', version: '1.0.0', projectTab: { title: '보드', entry: 'app.html' }, workPanel: { title: '곁', entry: 'app.html', icon: 'list' } }, { 'app.html': '<p>' }))
    expect(((await s.ui('plugin.inspect')) as { places: string[] }).places).toEqual(['projectTab', 'workPanel'])
  })

  it('설명서가 없거나 틀리면 이유를 남긴다', () => {
    expect(() => readManifest(tmp())).toThrow(expect.objectContaining({ code: 'PLUGIN-0001' }))
    const bad = tmp()
    writeFileSync(join(bad, 'plugin.json'), '{nope')
    expect(() => readManifest(bad)).toThrow(expect.objectContaining({ code: 'PLUGIN-0002' }))
    // 가리킨 파일이 없다
    expect(() => readManifest(bundle(PANEL))).toThrow(expect.objectContaining({ code: 'PLUGIN-0002' }))
    expect(readManifest(bundle(PANEL, { 'index.html': '<p>hi' })).id).toBe('hello')
  })

  it('링크와 한도를 넘는 묶음은 받지 않는다', () => {
    const dir = bundle(PANEL, { 'index.html': 'x', '.git/HEAD': 'ref' })
    // 점으로 시작하는 것은 건너뛴다
    expect(walk(dir).map((f) => f.rel)).toEqual(['index.html', 'plugin.json'])
    symlinkSync('/etc/hosts', join(dir, 'hosts'))
    expect(() => walk(dir)).toThrow(expect.objectContaining({ code: 'PLUGIN-0003' }))
    const named = bundle(PANEL, { 'index.html': 'x', '이름.txt': 'x' })
    expect(() => walk(named)).toThrow(expect.objectContaining({ code: 'PLUGIN-0003' }))
    // 해시는 이름과 내용에 따라 달라진다
    const a = bundle(PANEL, { 'index.html': 'a' })
    const b = bundle(PANEL, { 'index.html': 'b' })
    expect(hashFiles(a, walk(a))).not.toBe(hashFiles(b, walk(b)))
  })

  it('권한은 명령의 모듈과 읽기·쓰기로 정한다', () => {
    expect(permissionFor({ id: 'note.list', module: 'note', readOnly: true })).toBe('notes.read')
    expect(permissionFor({ id: 'note.create', module: 'note', readOnly: false })).toBe('notes.write')
    expect(permissionFor({ id: 'link.backlinks', module: 'link', readOnly: true })).toBe('notes.read')
    expect(permissionFor({ id: 'app.info', module: 'core', readOnly: true })).toBe('always')
    // 화면 전용, 외부 MCP의 명령, 터미널 쓰기는 어느 권한으로도 안 된다
    expect(permissionFor({ id: 'note.pick', module: 'note', readOnly: true, uiOnly: true })).toBeUndefined()
    expect(permissionFor({ id: 'ext.c1.x', module: 'connector', readOnly: true, origin: 'mcp:x' })).toBeUndefined()
    // 다른 플러그인의 도구는 tools:<ID>(코드 플러그인의 명령, 기본 제공 플러그인이 화면인 앱 기능). 그 화면 전용 기능은 안 된다
    expect(permissionFor({ id: 'plugin.a.b', module: 'plugin', readOnly: true, origin: 'plugin:a' })).toBe('tools:a')
    expect(permissionFor({ id: 'db.query', module: 'db', readOnly: true, allowPlugin: 'db' })).toBe('tools:db')
    expect(permissionFor({ id: 'db.callProcedure', module: 'db', readOnly: false, allowPlugin: 'db' })).toBe('tools:db')
    expect(permissionFor({ id: 'db.saveSource', module: 'db', readOnly: false, uiOnly: true, allowPlugin: 'db' })).toBeUndefined()
    expect(permissionFor({ id: 'term.write', module: 'term', readOnly: false })).toBeUndefined()
    expect(trustsReadOnly(['notes.read'])).toBe(true)
    expect(trustsReadOnly(['notes.read', 'net:https://a.example'])).toBe(false)
    const csp = pluginCsp('hello', ['net:https://a.example'])
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain('connect-src https://a.example')
    expect(pluginCsp('hello', [])).toContain("connect-src 'none'")
  })
})

describe('설치와 관리', () => {
  it('폴더를 골라 권한을 보여 주고, 설치하면 복사한다', async () => {
    const s = await setup()
    const dir = bundle(PANEL, { 'index.html': '<p>hi', 'img/a.png': 'png' })
    s.pick(dir)
    const preview = (await s.ui('plugin.inspect')) as { token: string; permissions: string[]; files: number; replaces?: string }
    expect(preview.permissions).toEqual(['notes.read'])
    expect(preview.files).toBe(3)
    expect(preview.replaces).toBeUndefined()
    // 취소하면 null
    s.pick(undefined)
    expect(await s.ui('plugin.inspect')).toBeNull()
    const info = (await s.ui('plugin.install', { token: preview.token })) as { id: string; signature: string; enabled: boolean }
    expect(info).toMatchObject({ id: 'hello', signature: 'unsigned', enabled: true })
    expect(readFileSync(join(s.dir, 'hello', 'img', 'a.png'), 'utf8')).toBe('png')
    expect((s.file.data as PluginsFile).plugins.map((p) => p.id)).toEqual(['hello'])
    // 같은 토큰은 한 번만
    expect(await code(s.ui('plugin.install', { token: preview.token }))).toBe('PLUGIN-0010')
    expect(s.events.some((e) => e.name === 'plugin.changed')).toBe(true)
    expect(s.logs()).toContain('plugin.installed')
  })

  it('보여 준 뒤에 묶음이 바뀌면 설치하지 않는다', async () => {
    const s = await setup()
    const dir = bundle(PANEL, { 'index.html': '<p>hi' })
    s.pick(dir)
    const preview = (await s.ui('plugin.inspect')) as { token: string }
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ ...PANEL, permissions: ['notes.read', 'notes.write'] }))
    expect(await code(s.ui('plugin.install', { token: preview.token }))).toBe('PLUGIN-0010')
    expect(s.m.list()).toEqual([])
  })

  it('개발자 모드가 꺼져 있으면 서명 없는 플러그인을 받지 않는다', async () => {
    const s = await setup({ dev: false })
    s.pick(bundle(PANEL, { 'index.html': 'x' }))
    // 고른 폴더는 보여 주되(서명이 있으면 믿고 설치할 수 있다), 서명이 없으면 설치하지 않는다
    const preview = (await s.ui('plugin.inspect')) as { token: string; signature: string; needsDev: boolean; canTrust: boolean }
    expect(preview).toMatchObject({ signature: 'unsigned', needsDev: true, canTrust: false })
    expect(await code(s.ui('plugin.install', { token: preview.token }))).toBe('PLUGIN-0005')
    expect(await code(s.ui('plugin.install', { token: preview.token, trust: true }))).toBe('PLUGIN-0005')
  })

  it('플러그인 관리 명령은 화면에서만', async () => {
    const s = await setup()
    for (const id of ['plugin.list', 'plugin.inspect', 'plugin.install', 'plugin.remove', 'plugin.enable', 'plugin.call', 'plugin.setWorkspace'])
      expect(await code(s.commands.execute(id, {}, { opId: 'op', source: 'ai', confirm: async () => {} }))).toBe('CORE-0011')
  })

  it('다시 설치하면 바꾸고, 지우면 폴더도 지운다', async () => {
    const s = await setup()
    await s.install(bundle(PANEL, { 'index.html': 'v1' }))
    s.pick(bundle({ ...PANEL, version: '1.1.0' }, { 'index.html': 'v2' }))
    const preview = (await s.ui('plugin.inspect')) as { token: string; replaces?: string }
    expect(preview.replaces).toBe('1.0.0')
    await s.ui('plugin.install', { token: preview.token })
    expect(readFileSync(join(s.dir, 'hello', 'index.html'), 'utf8')).toBe('v2')
    expect(s.m.list().map((p) => p.version)).toEqual(['1.1.0'])
    await s.ui('plugin.remove', { id: 'hello' })
    expect(s.m.list()).toEqual([])
    expect(() => readFileSync(join(s.dir, 'hello', 'index.html'))).toThrow()
    expect(await code(s.ui('plugin.remove', { id: 'hello' }))).toBe('PLUGIN-0004')
  })

  it('복사하지 못하면 설치하지 않는다', async () => {
    const s = await setup()
    // 플러그인 폴더 자리에 파일이 있다
    mkdirSync(join(s.dir, '..'), { recursive: true })
    writeFileSync(s.dir, 'not a folder')
    expect(await code(s.install(bundle(PANEL, { 'index.html': 'x' })))).toBe('PLUGIN-0011')
    expect(s.m.list()).toEqual([])
    expect(s.logs()).toContain('PLUGIN-0011')
  })

  it('목록 파일이 틀리면 빈 목록으로 시작한다', async () => {
    const s = await setup({ file: { data: { v: 9 } } })
    expect(s.m.list()).toEqual([])
    expect(s.logs()).toContain('PLUGIN-0013')
  })
})

describe('권한', () => {
  it('허락한 권한 안의 명령만 부른다', async () => {
    const s = await setup()
    await s.install(bundle(PANEL, { 'index.html': 'x' }))
    s.store.create('하나', '내용')
    const list = (await s.ui('plugin.call', { plugin: 'hello', command: 'note.list' })) as unknown[]
    expect(list.length).toBe(1)
    expect(await s.ui('plugin.call', { plugin: 'hello', command: 'app.info' })).toBeTruthy()
    // 쓰기 권한은 없다
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'note.create', args: { title: 'x' } }))).toBe('PLUGIN-0006')
    // 플러그인 관리 명령은 화면 전용이라 못 부른다
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'plugin.remove', args: { id: 'hello' } }))).toBe('CORE-0011')
    // 진단(권한 없음)과 전체 검색(어느 권한으로도 안 됨)
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'diag.summary' }))).toBe('PLUGIN-0006')
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'search.all', args: { query: 'x' } }))).toBe('PLUGIN-0006')
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'nope.nope' }))).toBe('CORE-0001')
    // 꺼진 플러그인은 아무것도 못 부른다
    await s.ui('plugin.enable', { id: 'hello', on: false })
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'note.list' }))).toBe('PLUGIN-0004')
    await s.ui('plugin.enable', { id: 'hello', on: true })
    // 개발자 모드를 끄면 서명 없는 플러그인은 멈춘다
    s.dev.on = false
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'note.list' }))).toBe('PLUGIN-0005')
    expect(s.logs()).toContain('PLUGIN-0006')
  })

  it('채팅은 열어 준 워크스페이스의 것만', async () => {
    const s = await setup()
    await s.install(bundle({ ...PANEL, permissions: ['chat.read'] }, { 'index.html': 'x' }))
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'chat.messages', args: { ws: 'w1' } }))).toBe('PLUGIN-0015')
    await s.ui('plugin.setWorkspace', { id: 'hello', ws: 'w1', on: true })
    expect(await s.ui('plugin.call', { plugin: 'hello', command: 'chat.messages', args: { ws: 'w1' } })).toMatchObject({ ws: 'w1' })
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'chat.messages', args: { ws: 'w2' } }))).toBe('PLUGIN-0015')
    await s.ui('plugin.setWorkspace', { id: 'hello', ws: 'w1', on: false })
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'chat.messages', args: { ws: 'w1' } }))).toBe('PLUGIN-0015')
  })
})

describe('폰 화면(spec 14)', () => {
  const MOBILE = { ...PANEL, spec: PLUGIN_SPEC, permissions: ['notes.read', 'browser:https://wiki.example.com'], mobile: { title: '인사', entry: 'm.html', icon: 'smile' } }
  const mobile = (s: Awaited<ReturnType<typeof setup>>, command: string, args: unknown = {}) => s.commands.execute('plugin.call', { plugin: 'hello', command, args }, { opId: 'op', source: 'mobile' })

  it('설명서가 mobile을 받고 자리에 넣는다. 폰에서는 폰 화면이 있는 플러그인의 명령만, PC 화면이 있어야 하는 일은 막는다', async () => {
    expect(placesOf(manifestSchema.parse(MOBILE)).mobile).toMatchObject({ title: '인사', entry: 'm.html', icon: 'smile' })
    // 자리가 mobile 하나뿐이어도 된다
    expect(manifestSchema.safeParse({ id: 'phone', name: 'm', version: '1.0.0', spec: PLUGIN_SPEC, mobile: { title: 'm', entry: 'm.html' } }).success).toBe(true)
    const s = await setup()
    await s.install(bundle(PANEL, { 'index.html': 'x' }))
    s.store.create('하나', '내용')
    // 폰 화면이 없는 플러그인은 폰에서 아무것도 못 부른다(PC에서는 된다)
    expect(await code(mobile(s, 'note.list'))).toBe('PLUGIN-0053')
    expect(((await s.ui('plugin.call', { plugin: 'hello', command: 'note.list' })) as unknown[]).length).toBe(1)
    expect(() => s.m.serveMobile('hello', 'index.html')).toThrow(expect.objectContaining({ code: 'PLUGIN-0053' }))
    await s.ui('plugin.remove', { id: 'hello' })
    await s.install(bundle(MOBILE, { 'm.html': '<p>폰</p>', 'index.html': 'x' }))
    expect(((await mobile(s, 'note.list')) as unknown[]).length).toBe(1)
    expect(await mobile(s, 'krillspace.locale')).toBeTruthy()
    // 권한이 있어도 앱 브라우저·로그인은 PC에서
    expect(await code(mobile(s, 'krillspace.browser.read', { url: 'https://wiki.example.com/' }))).toBe('PLUGIN-0054')
    expect(await code(mobile(s, 'krillspace.oauth.login', { name: 'x' }))).toBe('PLUGIN-0054')
    // 권한 검사는 PC와 같다
    expect(await code(mobile(s, 'note.create', { title: 'x' }))).toBe('PLUGIN-0006')
    // 꺼지면 폰 화면 파일도 주지 않는다
    await s.ui('plugin.enable', { id: 'hello', on: false })
    expect(await code(mobile(s, 'note.list'))).toBe('PLUGIN-0004')
    expect(() => s.m.serveMobile('hello', 'm.html')).toThrow(expect.objectContaining({ code: 'PLUGIN-0053' }))
  })

  it('폰 화면 파일은 폰 웹 앱과 같은 출처로: CORS는 격리 프레임(null)에만, CSP는 self와 폰 웹 앱 안의 프레임만', async () => {
    const s = await setup()
    await s.install(bundle(MOBILE, { 'm.html': '<p>폰</p>', 'index.html': 'x', 'a/b.js': 'x()' }))
    const r = s.m.serveMobile('hello', 'm.html')
    expect(r.status).toBe(200)
    expect(await text(r.body)).toBe('<p>폰</p>')
    expect(r.headers['Access-Control-Allow-Origin']).toBe('null')
    const csp = r.headers['Content-Security-Policy']
    expect(csp).toContain("frame-ancestors 'self'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).not.toContain('krillspace-plugin:')
    expect(s.m.serveMobile('hello', 'a/b.js').headers['Content-Security-Policy']).toBeUndefined()
    // 폴더 밖과 없는 파일은 주지 않는다(폰 통로는 둘 다 '없음'으로 답한다)
    expect(() => s.m.serveMobile('hello', '../x.html')).toThrow(expect.objectContaining({ code: 'PLUGIN-0012' }))
    expect(() => s.m.serveMobile('hello', 'none.html')).toThrow()
  })
})

describe('코드 플러그인', () => {
  const CODE = { id: 'counter', name: '세기', version: '0.1.0', permissions: ['notes.read'], main: 'main.js', commands: [{ name: 'count', title: '노트 세기', readOnly: true, help: '노트 수를 센다' }, { name: 'bad', title: '실패' }] }

  it('밝힌 명령을 등록하고, 그 명령이 앱의 명령을 부른다', async () => {
    const s = await setup({
      handlers: {
        count: async (_a, cb) => ({ n: ((await cb.call('note.list', {})) as unknown[]).length }),
        bad: () => {
          throw new AppError('PLUGIN-0009', { peerText: '실패' })
        },
      },
    })
    await s.install(bundle(CODE, { 'main.js': '' }))
    await waitFor(() => s.commands.has('plugin.counter.count'))
    const def = s.commands.list().find((c) => c.id === 'plugin.counter.count')!
    expect(def).toMatchObject({ origin: 'plugin:counter', module: 'plugin', readOnly: true })
    s.store.create('a', '')
    // AI도 부를 수 있다(읽기 전용이라 승인 없이)
    expect(await s.commands.execute('plugin.counter.count', {}, { opId: 'op', source: 'ai' })).toEqual({ n: 1 })
    expect(await code(s.commands.execute('plugin.counter.bad', {}, { opId: 'op', source: 'ui' }))).toBe('PLUGIN-0009')
    expect(s.m.list()[0]!.code).toMatchObject({ state: 'ready' })
    expect(s.hosts[0]!.spec.url).toBe('krillspace-plugin://counter/__host__.html')
    // 끄면 명령이 사라지고 host가 멈춘다
    await s.ui('plugin.enable', { id: 'counter', on: false })
    expect(s.commands.has('plugin.counter.count')).toBe(false)
    expect(s.hosts[0]!.stopped).toBe(true)
  })

  it('너무 큰 결과는 돌려주지 않는다', async () => {
    const s = await setup({ handlers: { count: () => 'x'.repeat(MAX_RESULT + 1), bad: () => ({ toJSON: () => { throw new Error('no') } }) } })
    await s.install(bundle(CODE, { 'main.js': '' }))
    await waitFor(() => s.commands.has('plugin.counter.count'))
    expect(await code(s.commands.execute('plugin.counter.count', {}, { opId: 'op', source: 'ui' }))).toBe('PLUGIN-0014')
    expect(await code(s.commands.execute('plugin.counter.bad', {}, { opId: 'op', source: 'ui' }))).toBe('PLUGIN-0014')
  })

  it('쓰기나 바깥 요청 권한이 있으면 읽기 전용을 믿지 않는다', async () => {
    const s = await setup({ handlers: { count: () => 1 } })
    await s.install(bundle({ ...CODE, permissions: ['notes.read', 'net:https://api.example.com'] }, { 'main.js': '' }))
    await waitFor(() => s.commands.has('plugin.counter.count'))
    expect(s.commands.list().find((c) => c.id === 'plugin.counter.count')!.readOnly).toBe(false)
    // 승인은 쓰기처럼 받되, 읽기라고 밝혔으니 AI가 바꾼 것 목록에는 넣지 않는다
    expect(s.commands.outsideTools().find((c) => c.id === 'plugin.counter.count')!.saysReadOnly).toBe(true)
    expect(s.hosts[0]!.spec.net).toEqual(['https://api.example.com'])
  })

  it('뜨지 못하면 실패로 두고 다시 띄울 수 있다', async () => {
    const s = await setup({ failStart: 'PLUGIN-0007' })
    await s.install(bundle(CODE, { 'main.js': '' }))
    await waitFor(() => s.m.list()[0]!.code?.state === 'failed')
    expect(s.m.list()[0]!.code!.error!.code).toBe('PLUGIN-0007')
    expect(s.commands.has('plugin.counter.count')).toBe(false)
    expect(s.logs()).toContain('PLUGIN-0007')
    await s.ui('plugin.restart', { id: 'counter' })
    expect(s.hosts.length).toBe(2)
  })

  it('늦었거나 멈춘 코드는 잠깐 뒤에 다시 띄우고, 화면이 부르면 기다리지 않고 띄운다. 정한 횟수를 다 쓰면 멈춘 채로 둔다', async () => {
    const opts: { failStart?: ErrorCode; handlers: Record<string, () => unknown>; restartMs: number[] } = { failStart: 'PLUGIN-0007', handlers: { count: () => 1 }, restartMs: [20, 60_000] }
    const s = await setup(opts)
    await s.install(bundle(CODE, { 'main.js': '' }))
    // 첫 기다림(20ms) 뒤에 다시 띄웠고 그것도 늦었다
    await waitFor(() => s.hosts.length === 2 && s.m.list()[0]!.code?.state === 'failed')
    expect(s.logs()).toContain('plugin.restarted')
    // 둘째 기다림(1분) 중에 화면이 부르면 바로 띄우고, 뜨는 중이라고 알린다(화면은 잠깐 뒤에 다시 부른다)
    opts.failStart = undefined
    expect(await code(s.ui('plugin.call', { plugin: 'counter', command: 'plugin.counter.count' }))).toBe('PLUGIN-0008')
    await waitFor(() => s.commands.has('plugin.counter.count'))
    expect(s.hosts).toHaveLength(3)
    expect(await s.ui('plugin.call', { plugin: 'counter', command: 'plugin.counter.count' })).toBe(1)
    // 정한 횟수를 다 썼으니 또 멈추면 그대로 둔다(설정의 다시 띄우기)
    s.hosts[2]!.cb.exited('PLUGIN-0008', { reason: 'crashed' })
    await new Promise((r) => setTimeout(r, 60))
    expect(s.hosts).toHaveLength(3)
    expect(await code(s.ui('plugin.call', { plugin: 'counter', command: 'plugin.counter.count' }))).toBe('PLUGIN-0008')
    expect(s.hosts).toHaveLength(3)
  })

  it('스크립트 오류로 멈춘 것은 다시 띄우지 않는다(고쳐야 한다)', async () => {
    const s = await setup({ failStart: 'PLUGIN-0049', restartMs: [10] })
    await s.install(bundle(CODE, { 'main.js': '' }))
    await waitFor(() => s.m.list()[0]!.code?.state === 'failed')
    await new Promise((r) => setTimeout(r, 50))
    expect(s.hosts).toHaveLength(1)
  })

  it('스크립트가 시작하다 오류를 내면 그 오류 글과 줄을 상태에 보인다(명령은 등록하지 않는다)', async () => {
    const s = await setup({ failStart: 'PLUGIN-0049' })
    await s.install(bundle(CODE, { 'main.js': '' }))
    await waitFor(() => s.m.list()[0]!.code?.state === 'failed')
    expect(s.m.list()[0]!.code!.error).toMatchObject({ code: 'PLUGIN-0049', detail: 'Uncaught ReferenceError: Buffer is not defined (main.js:12)' })
    expect(s.commands.has('plugin.counter.count')).toBe(false)
    expect(scriptErrorText('Uncaught EvalError: Refused to evaluate a string as JavaScript\nmore', 7, 'krillspace-plugin://kolonwork/main.js')).toBe('Uncaught EvalError: Refused to evaluate a string as JavaScript (main.js:7)')
    expect(scriptErrorText('x'.repeat(500), 0, '')).toBe('x'.repeat(200))
  })

  it('처리 함수는 부른 쪽과 부른 업무를 둘째 인자로 받는다(AI는 그 AI의 업무, 업무 자리의 화면은 그 업무)', async () => {
    const s = await setup({ handlers: { count: () => 1 } })
    await s.install(bundle(CODE, { 'main.js': '' }))
    await waitFor(() => s.commands.has('plugin.counter.count'))
    await s.commands.execute('plugin.counter.count', {}, { opId: 'op', source: 'ai', term: 't-shop', confirm: async () => {} })
    await s.commands.execute('plugin.counter.count', {}, { opId: 'op', source: 'ai', term: 't-other', confirm: async () => {} })
    await s.ui('plugin.call', { plugin: 'counter', command: 'plugin.counter.count', project: 'shop' })
    await s.ui('plugin.call', { plugin: 'counter', command: 'plugin.counter.count' })
    expect(s.hosts[0]!.metas).toEqual([{ source: 'ai', project: 'shop' }, { source: 'ai', project: 'default' }, { source: 'plugin', project: 'shop' }, { source: 'plugin' }])
    // 업무 ID 모양이 아니면 받지 않는다
    expect(await code(s.ui('plugin.call', { plugin: 'counter', command: 'plugin.counter.count', project: '../x' }))).toBe('CORE-0002')
  })

  it('프로세스가 끝나면 명령을 거두고 이유를 남긴다', async () => {
    const s = await setup({ handlers: { count: () => 1 } })
    await s.install(bundle(CODE, { 'main.js': '' }))
    await waitFor(() => s.commands.has('plugin.counter.count'))
    s.hosts[0]!.cb.exited('PLUGIN-0008', { reason: 'crashed' })
    expect(s.commands.has('plugin.counter.count')).toBe(false)
    expect(s.m.list()[0]!.code).toMatchObject({ state: 'failed', error: { code: 'PLUGIN-0008' } })
    expect(s.logs()).toContain('crashed')
    // 화면이 자기 코드의 명령을 부르면 "없는 명령"(CORE-0001) 대신 까닭을 받는다: 다시 띄우기를 기다리던 것이라 바로 띄우고 "뜨는 중"
    await expect(s.m.call('counter', 'plugin.counter.count', {})).rejects.toMatchObject({ code: 'PLUGIN-0008', context: { reason: 'notReady' } })
    await waitFor(() => s.commands.has('plugin.counter.count'))
    expect(s.hosts).toHaveLength(2)
    // 원래 없는 명령은 그대로 CORE-0001
    await expect(s.m.call('counter', 'plugin.other.count', {})).rejects.toMatchObject({ code: 'CORE-0001' })
  })

  it('구독한 이벤트는 권한이 있을 때만 받는다', async () => {
    const s = await setup({ handlers: {} })
    await s.install(bundle({ ...CODE, commands: [], permissions: ['notes.read', 'chat.read'] }, { 'main.js': '' }))
    await waitFor(() => s.m.list()[0]!.code?.state === 'ready')
    s.hosts[0]!.cb.subscribe(['note.deleted', 'chat.changed', 'term.state'])
    s.bus.emit({ name: 'note.deleted', id: 'n1' })
    s.bus.emit({ name: 'term.state', id: 't1' } as unknown as AppEvent)
    // 채팅 이벤트는 열어 준 워크스페이스의 것만
    s.bus.emit({ name: 'chat.changed', ws: 'w1' } as unknown as AppEvent)
    await s.ui('plugin.setWorkspace', { id: 'counter', ws: 'w1', on: true })
    s.bus.emit({ name: 'chat.changed', ws: 'w1' } as unknown as AppEvent)
    expect(s.hosts[0]!.events.map((e) => e.name)).toEqual(['note.deleted', 'chat.changed'])
  })

  it('켜 둔 플러그인은 앱을 켤 때 띄운다', async () => {
    const a = await setup({ handlers: { count: () => 1 } })
    await a.install(bundle(CODE, { 'main.js': '' }))
    const b = await setup({ file: a.file, handlers: { count: () => 2 } })
    // 같은 폴더를 쓰도록 바꿔 끼운다
    ;(b.m as unknown as { d: { dir: string } }).d.dir = a.dir
    b.m.start()
    await waitFor(() => b.commands.has('plugin.counter.count'))
    expect(await b.commands.execute('plugin.counter.count', {}, { opId: 'op', source: 'ui' })).toBe(2)
  })
})

describe('파일 내보내기', () => {
  it('켜 둔 플러그인의 묶음 안 파일만, CSP를 붙여 내보낸다', async () => {
    const s = await setup()
    await s.install(bundle({ ...PANEL, permissions: ['net:https://api.example.com'] }, { 'index.html': '<p>hi', 'a.js': '1', 'x.exe': 'MZ' }))
    const r = s.m.serve('krillspace-plugin://hello/index.html')
    expect(r.headers['Content-Type']).toContain('text/html')
    expect(r.headers['Content-Security-Policy']).toContain('connect-src https://api.example.com')
    expect(await text(r.body)).toBe('<p>hi')
    const js = s.m.serve('krillspace-plugin://hello/a.js')
    expect(js.headers['Content-Type']).toContain('javascript')
    expect(js.headers['Content-Security-Policy']).toBeUndefined()
    expect(await text(js.body)).toBe('1')
    const no = (url: string) => {
      try {
        s.m.serve(url)
        return 'ok'
      } catch (e) {
        return (e as AppError).code
      }
    }
    expect(no('krillspace-plugin://hello/x.exe')).toBe('PLUGIN-0012')
    expect(no('krillspace-plugin://hello/../plugins.json')).toBe('PLUGIN-0012')
    expect(no('krillspace-plugin://hello/%2e%2e/%2e%2e/etc/hosts')).toBe('PLUGIN-0012')
    expect(no('krillspace-plugin://hello/nope.html')).toBe('PLUGIN-0012')
    expect(no('krillspace-plugin://other/index.html')).toBe('PLUGIN-0012')
    // 화면 플러그인에는 코드 host 문서가 없다
    expect(no('krillspace-plugin://hello/__host__.html')).toBe('PLUGIN-0012')
    await s.ui('plugin.enable', { id: 'hello', on: false })
    expect(no('krillspace-plugin://hello/index.html')).toBe('PLUGIN-0012')
    await s.ui('plugin.enable', { id: 'hello', on: true })
    s.dev.on = false
    expect(no('krillspace-plugin://hello/index.html')).toBe('PLUGIN-0005')
  })

  it('코드 플러그인에는 host 문서를 만들어 준다', async () => {
    const s = await setup({ handlers: {} })
    await s.install(bundle({ id: 'counter', name: 'c', version: '1.0.0', main: 'lib/main.js' }, { 'lib/main.js': '' }))
    const r = s.m.serve('krillspace-plugin://counter/__host__.html')
    expect(r.body).toContain('<script src="lib/main.js"></script>')
    expect(r.headers['Content-Security-Policy']).toContain('script-src krillspace-plugin://counter')
  })
})

describe('기록', () => {
  it('로그에 플러그인의 이름과 고른 폴더를 남기지 않는다', async () => {
    const s = await setup()
    const dir = bundle({ ...PANEL, name: '비밀이름', description: '비밀설명' }, { 'index.html': 'x' })
    await s.install(dir)
    await code(s.ui('plugin.call', { plugin: 'hello', command: 'note.create', args: { title: '비밀제목' } }))
    const text = s.logs()
    for (const secret of ['비밀이름', '비밀설명', '비밀제목', dir]) expect(text).not.toContain(secret)
    expect(text).toContain('PLUGIN-0006')
  })
})

// ---- 서명, 믿는 제작자, 설치 뒤 바뀐 파일, 워크스페이스 정책 ----

function fakeSecrets(available = true): Secrets {
  return {
    available: () => available,
    encrypt: (t) => Buffer.from(`K1:${t}`).toString('base64'),
    decrypt: (b) => {
      const t = Buffer.from(b, 'base64').toString()
      if (!t.startsWith('K1:')) throw new Error('bad key')
      return t.slice(3)
    },
  }
}

function deviceTrust(logger: ReturnType<typeof makeLogger>, o: { file?: string; available?: boolean } = {}) {
  const file = o.file ?? join(tmp(), 'plugin-trust.json')
  return { file, trust: new DeviceTrust({ file: new JsonFile<TrustFile>(file, () => ({ v: 1 }), logger.module('plugin')), secrets: fakeSecrets(o.available ?? true), log: logger.module('plugin') }) }
}

/** 묶음 폴더에 서명한다(서명 도구와 같은 방법) */
function sign(dir: string, signer = signerFromSeed(seed('제작자'))): string {
  const m = readManifest(dir)
  const files = walk(dir).filter((f) => f.rel !== SIG_FILE)
  writeFileSync(join(dir, SIG_FILE), JSON.stringify(makeSig(signer, m.id, m.version, hashFiles(dir, files))))
  return keyText(signer.publicKey)
}

async function trusted(opts: { dev?: boolean; policies?: WsPolicy[]; dir?: string; available?: boolean } = {}) {
  const logger = makeLogger()
  const t = deviceTrust(logger, { available: opts.available })
  const pol = { list: opts.policies ?? [] }
  const s = await setup({ dev: opts.dev ?? false, dir: opts.dir, trust: { device: t.trust, policies: () => pol.list } })
  return { ...s, device: t.trust, trustFile: t.file, pol, tlogs: () => JSON.stringify(logger.query({})) }
}

describe('서명', () => {
  it('서명은 묶음의 모든 파일과 ID, 버전에 묶인다', () => {
    const dir = bundle(PANEL, { 'index.html': 'x' })
    const key = sign(dir)
    const check = (d = dir, id = PANEL.id, version = PANEL.version) => checkSig(d, walk(d), id, version, (f) => hashFiles(d, f))
    expect(check()).toEqual({ state: 'signed', key, fp: fingerprint(key) })
    expect(fingerprint(key)).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/)
    expect(check(dir, 'other')).toEqual({ state: 'invalid', reason: 'verify' })
    expect(check(dir, PANEL.id, '9.9.9')).toEqual({ state: 'invalid', reason: 'verify' })
    writeFileSync(join(dir, 'index.html'), 'y')
    expect(check()).toEqual({ state: 'invalid', reason: 'verify' })
    // 파일을 더해도 맞지 않는다
    writeFileSync(join(dir, 'index.html'), 'x')
    writeFileSync(join(dir, 'extra.js'), 'z')
    expect(check()).toEqual({ state: 'invalid', reason: 'verify' })
    writeFileSync(join(dir, SIG_FILE), '{"v":1}')
    expect(check()).toEqual({ state: 'invalid', reason: 'shape' })
    writeFileSync(join(dir, SIG_FILE), 'x'.repeat(5000))
    expect(check()).toEqual({ state: 'invalid', reason: 'shape' })
    const plain = bundle(PANEL, { 'index.html': 'x' })
    expect(check(plain)).toEqual({ state: 'unsigned' })
    expect(parseKeyText('짧음')).toBeUndefined()
  })

  it('PLUGIN-0033 서명이 맞지 않는 묶음은 보여 주지도 않는다', async () => {
    const s = await setup()
    const dir = bundle(PANEL, { 'index.html': 'x' })
    sign(dir)
    writeFileSync(join(dir, 'index.html'), 'changed')
    s.pick(dir)
    expect(await code(s.ui('plugin.inspect'))).toBe('PLUGIN-0033')
    expect(s.logs()).toContain('plugin.signature.bad')
  })

  it('믿지 않는 제작자의 서명은 지문을 보여 주고, 믿기로 하면 개발자 모드 없이 설치한다', async () => {
    const s = await trusted()
    const dir = bundle(PANEL, { 'index.html': 'x' })
    const key = sign(dir)
    s.pick(dir)
    const preview = (await s.ui('plugin.inspect')) as { token: string; signature: string; needsDev: boolean; canTrust: boolean; publisher: { key: string; fp: string; trustedBy: string[] } }
    expect(preview).toMatchObject({ signature: 'signed', needsDev: true, canTrust: true, publisher: { key, fp: fingerprint(key), trustedBy: [] } })
    expect(await code(s.ui('plugin.install', { token: preview.token }))).toBe('PLUGIN-0005')
    s.pick(dir)
    const again = (await s.ui('plugin.inspect')) as { token: string }
    const info = (await s.ui('plugin.install', { token: again.token, trust: true })) as PluginInfo
    expect(info).toMatchObject({ signature: 'trusted', publisher: { key, trustedBy: ['device'] } })
    expect(s.device.has(key)).toBe(true)
    expect(await s.ui('plugin.call', { plugin: 'hello', command: 'app.info' })).toBeTruthy()
    expect(s.tlogs()).toContain('plugin.trust.saved')
    // 믿는 제작자의 다음 버전은 묻지 않고 설치할 수 있다
    const v2 = bundle({ ...PANEL, version: '1.1.0' }, { 'index.html': 'v2' })
    sign(v2)
    s.pick(v2)
    expect(await s.ui('plugin.inspect')).toMatchObject({ signature: 'trusted', needsDev: false, signerChanged: undefined })
    // 다른 키로 서명한 업데이트는 알린다
    const other = bundle({ ...PANEL, version: '1.2.0' }, { 'index.html': 'v3' })
    sign(other, signerFromSeed(seed('남')))
    s.pick(other)
    expect(await s.ui('plugin.inspect')).toMatchObject({ signature: 'signed', signerChanged: true })
    // 믿지 않기로 하면 멈춘다
    expect(await s.ui('plugin.untrust', { key })).toEqual({ removed: true })
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'app.info' }))).toBe('PLUGIN-0005')
    expect(s.m.list()[0]).toMatchObject({ signature: 'signed' })
    expect(s.tlogs()).toContain('plugin.trust.removed')
  })

  it('믿는 제작자 목록: 지문과 함께 보여 주고, 명령은 화면에서만', async () => {
    const s = await trusted()
    const key = keyText(signerFromSeed(seed('갑')).publicKey)
    await s.ui('plugin.trust', { key, name: '갑 회사' })
    expect(await s.ui('plugin.trusted')).toMatchObject({ device: [{ key, name: '갑 회사', fp: fingerprint(key) }], workspaces: [], available: true })
    for (const id of ['plugin.trusted', 'plugin.trust', 'plugin.untrust', 'plugin.policy', 'plugin.setPolicy'])
      expect(await code(s.commands.execute(id, {}, { opId: 'op', source: 'ai', confirm: async () => {} }))).toBe('CORE-0011')
  })
})

describe('이 기기의 믿는 제작자', () => {
  const key = keyText(signerFromSeed(seed('갑')).publicKey)

  it('PLUGIN-0037 키나 이름이 틀리면 저장하지 않는다', () => {
    const { trust } = deviceTrust(makeLogger())
    expect(codeOf(() => trust.add('abc', '이름'))).toBe('PLUGIN-0037')
    expect(codeOf(() => trust.add(key, ' '))).toBe('PLUGIN-0037')
    expect(codeOf(() => trust.add(key, 'a\u0007b'))).toBe('PLUGIN-0037')
    expect(trust.list()).toEqual([])
  })

  it('PLUGIN-0038 OS 키 저장소가 없으면 기억하지 않는다', () => {
    const { trust } = deviceTrust(makeLogger(), { available: false })
    expect(trust.available()).toBe(false)
    expect(codeOf(() => trust.add(key, '갑'))).toBe('PLUGIN-0038')
  })

  it('PLUGIN-0039 잠근 파일을 고치면 버리고 빈 목록으로 시작한다', () => {
    const logger = makeLogger()
    const { trust, file } = deviceTrust(logger)
    trust.add(key, '갑')
    // 파일은 잠겨 있어 키가 그대로 보이지 않는다
    expect(readFileSync(file, 'utf8')).not.toContain(key)
    expect(deviceTrust(logger, { file }).trust.has(key)).toBe(true)
    // 터미널의 AI가 파일을 고쳐 다른 키를 넣으려 한다
    writeFileSync(file, JSON.stringify({ v: 1, sealed: Buffer.from(JSON.stringify([{ key, name: 'x', at: 1 }])).toString('base64') }))
    const again = deviceTrust(logger, { file }).trust
    expect(again.list()).toEqual([])
    expect(JSON.stringify(logger.query({}))).toContain('PLUGIN-0039')
  })
})

describe('설치 뒤에 바뀐 파일', () => {
  it('PLUGIN-0034 내보낼 때 바뀐 것을 알면 멈추고, 앱을 다시 켜도 띄우지 않는다', async () => {
    const s = await setup()
    await s.install(bundle(PANEL, { 'index.html': '<p>hi' }))
    expect(s.m.serve('krillspace-plugin://hello/index.html').status).toBe(200)
    writeFileSync(join(s.dir, 'hello', 'index.html'), '<script>evil()</script>')
    expect(() => s.m.serve('krillspace-plugin://hello/index.html')).toThrow(expect.objectContaining({ code: 'PLUGIN-0034' }))
    expect(s.m.list()[0]).toMatchObject({ signature: 'changed', problem: { code: 'PLUGIN-0034' } })
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'app.info' }))).toBe('PLUGIN-0034')
    expect(s.logs()).toContain('plugin.tampered')
    // 같은 폴더로 다시 켠다
    const t = await setup({ dir: s.dir, file: s.file })
    expect(t.m.list()[0]).toMatchObject({ signature: 'changed', problem: { code: 'PLUGIN-0034' } })
    expect(t.logs()).toContain('plugin.tampered')
  })

  it('목록 파일의 허락은 설명서에 있는 권한 안으로 줄인다', async () => {
    const s = await setup()
    await s.install(bundle(PANEL, { 'index.html': 'x' }))
    const data = s.file.data as PluginsFile
    data.plugins[0].granted = ['notes.read', 'notes.write']
    const t = await setup({ dir: s.dir, file: s.file })
    expect(t.m.list()[0].permissions).toEqual(['notes.read'])
    expect(await code(t.ui('plugin.call', { plugin: 'hello', command: 'note.create', args: { title: 'x' } }))).toBe('PLUGIN-0006')
  })
})

describe('워크스페이스 정책', () => {
  const CHAT = { ...PANEL, permissions: ['chat.read'] }

  it('PLUGIN-0035 "정한 제작자만"인 워크스페이스에는 다른 플러그인이 닿지 못한다', async () => {
    const s = await trusted({ dev: true, policies: [{ ws: 'w1', pubs: [], only: true }] })
    await s.install(bundle(CHAT, { 'index.html': 'x' }))
    expect(await code(s.ui('plugin.setWorkspace', { id: 'hello', ws: 'w1', on: true }))).toBe('PLUGIN-0035')
    await s.ui('plugin.setWorkspace', { id: 'hello', ws: 'w2', on: true })
    expect(await s.ui('plugin.call', { plugin: 'hello', command: 'chat.messages', args: { ws: 'w2' } })).toMatchObject({ ws: 'w2' })
    // 열어 둔 뒤에 관리자가 막으면 그때부터 막힌다
    s.pol.list = [{ ws: 'w2', pubs: [], only: true }]
    s.m.trustChanged()
    expect(s.m.list()[0]).toMatchObject({ workspaces: [], blockedWorkspaces: ['w2'] })
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'chat.messages', args: { ws: 'w2' } }))).toBe('PLUGIN-0035')
  })

  it('관리자가 정한 제작자의 플러그인은 개발자 모드 없이 돌고, 그 워크스페이스에 닿는다', async () => {
    const dir = bundle(CHAT, { 'index.html': 'x' })
    const key = sign(dir)
    const s = await trusted({ policies: [{ ws: 'w1', pubs: [{ key, name: '갑', ids: ['hello'] }], only: true }] })
    s.pick(dir)
    const preview = (await s.ui('plugin.inspect')) as { token: string }
    expect(preview).toMatchObject({ signature: 'trusted', needsDev: false, publisher: { trustedBy: ['w1'] } })
    await s.ui('plugin.install', { token: preview.token })
    await s.ui('plugin.setWorkspace', { id: 'hello', ws: 'w1', on: true })
    expect(await s.ui('plugin.call', { plugin: 'hello', command: 'chat.messages', args: { ws: 'w1' } })).toMatchObject({ ws: 'w1' })
    expect(await s.ui('plugin.trusted')).toMatchObject({ workspaces: [{ ws: 'w1', key, name: '갑', ids: ['hello'] }] })
    // 그 제작자의 다른 플러그인(ID가 목록에 없음)은 믿지 않는다
    const other = bundle({ ...CHAT, id: 'other' }, { 'index.html': 'x' })
    sign(other)
    s.pick(other)
    expect(await s.ui('plugin.inspect')).toMatchObject({ signature: 'signed', needsDev: true })
    // 워크스페이스에서 나오면(정책이 사라지면) 멈춘다
    s.pol.list = []
    s.m.trustChanged()
    expect(await code(s.ui('plugin.call', { plugin: 'hello', command: 'app.info' }))).toBe('PLUGIN-0005')
  })
})

describe('워크스페이스 정책의 동기화', () => {
  const key = keyText(signerFromSeed(seed('갑')).publicKey)

  it('관리자가 정하면 멤버가 받고, 관리자가 아니면 바꾸지 못한다', async () => {
    const t = await team()
    const pubs = [{ key, name: '갑 회사', ids: ['hello'] }]
    t.a.policies.set(t.ws, { pubs, only: true }, 'op')
    expect(t.a.policies.get(t.ws)).toMatchObject({ only: true, canEdit: true, pubs: [{ key, name: '갑 회사', ids: ['hello'] }] })
    await t.sync()
    expect(t.b.policies.list()).toEqual([{ ws: t.ws, pubs: [{ key, name: '갑 회사', ids: ['hello'] }], only: true }])
    expect(t.b.policies.get(t.ws)).toMatchObject({ canEdit: false, byName: 'a' })
    expect(t.b.events.some((e) => e.name === 'plugin.changed')).toBe(true)
    expect(JSON.stringify(t.b.modLog.query({ event: 'plugin.policy.received' }))).toContain('"pubs":1')
    // 한 번만 남는다(자기 기기에서 쓴 것은 받은 것으로 다시 남기지 않는다)
    expect(t.a.modLog.query({ event: 'plugin.policy.set' })).toHaveLength(1)
    expect(t.a.modLog.query({ event: 'plugin.policy.received' })).toHaveLength(0)
    expect(codeOf(() => t.b.policies.set(t.ws, { pubs: [], only: false }))).toBe('PLUGIN-0036')
    for (const bad of [{ pubs: [{ key: 'abc', name: 'x' }] }, { pubs: [{ key, name: 'x' }, { key, name: 'y' }] }, { pubs: [{ key, name: '' }] }, { pubs: [{ key, name: 'x', ids: ['Bad ID'] }] }])
      expect(codeOf(() => t.a.policies.set(t.ws, { only: false, ...bad }))).toBe('PLUGIN-0037')
  })

  it('PLUGIN-0040 관리자가 아닌 사람이 명령을 거치지 않고 쓴 정책은 적용하지 않는다', async () => {
    const t = await team()
    const w = t.b.ws(t.ws)
    w.write(plgDoc(w.id), { k: 'plg', pubs: [{ key: parseKeyText(key)!, n: '나쁜' }], only: true, at: 1 })
    await t.sync()
    expect(t.a.policies.list()).toEqual([])
    expect(t.a.modLog.query({ event: 'plugin.policy.ignored' })[0]).toMatchObject({ code: 'PLUGIN-0040', reason: 'not-admin' })
  })

  it('정책은 암호화해 싣고 받을 때 모양을 확인한다', () => {
    const k = randomKey()
    const at = { ws: id16('ws'), doc: id16('doc'), dev: new Uint8Array(32), seq: 1 }
    const p = { k: 'plg' as const, pubs: [{ key: parseKeyText(key)!, n: '갑', ids: ['hello'] }], only: true, at: 5 }
    const sealed = sealPayload(k, 1, p, at)
    expect(openPayload(k, { ...at, payload: sealed } as never)).toEqual(p)
    for (const bad of [{ ...p, pubs: [{ key: new Uint8Array(3), n: '갑' }] }, { ...p, pubs: [{ key: p.pubs[0].key, n: '' }] }, { ...p, pubs: [{ key: p.pubs[0].key, n: '갑', ids: ['Bad ID'] }] }])
      expect(codeOf(() => openPayload(k, { ...at, payload: sealPayload(k, 1, bad, at) } as never))).toBe('SYNC-0111')
  })
})
