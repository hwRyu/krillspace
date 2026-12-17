// 플러그인 전용 기능: 저장소(store.ts), 로그인(oauth.ts), 바깥 요청(net.ts), 기본 제공 플러그인과 자기 명령 부르기(manager.ts).
// 로그인은 실제 브라우저 대신 되돌아올 주소(127.0.0.1)에 직접 요청하고, 토큰 주소는 가짜 fetch로 답한다. 실제 서비스에는 닿지 않는다.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AppError } from '../src/shared/codes'
import { CommandRegistry } from '../src/main/core/commands'
import { allowUrl, MAX_RESPONSE, PluginNet } from '../src/main/plugins/net'
import { LASTING_MS, PluginAuth, type OAuthDeps } from '../src/main/plugins/oauth'
import { MAX_STORE, PluginStore, type Secrets } from '../src/main/plugins/store'
import { PluginManager, type CodeHost, type HostCallbacks, type PluginsFile } from '../src/main/plugins/manager'
import { registerPlugins } from '../src/main/plugins/module'
import { makeStore, tmp } from './helpers'

const stops: (() => unknown)[] = []
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s()
})

const code = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === 'function' ? p() : p)
  } catch (e) {
    return (e as AppError).code
  }
  return 'ok'
}

/** 가짜 OS 키 저장소. 앞머리가 맞지 않으면 풀지 못한다 */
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

const GRANTED = ['net:https://auth.example.com', 'net:https://api.example.com']
const P = { id: 'cal', name: '일정', granted: GRANTED }
const CONFIG = { authorizeUrl: 'https://auth.example.com/authorize', tokenUrl: 'https://auth.example.com/token', clientId: 'test-client', clientSecret: 'test-secret', scopes: ['read', 'offline'], params: { access_type: 'offline' } }

describe('플러그인 저장소', () => {
  it('플러그인마다 따로 잠가 두고 다시 읽는다', async () => {
    const s = await makeStore()
    const dir = tmp()
    const a = new PluginStore(dir, fakeSecrets(), s.logger.module('plugin'))
    a.set('cal', 'clientId', 'my-client-id-value')
    a.set('cal', 'calendars', ['primary', 'work'])
    a.set('other', 'x', 1)
    expect(readFileSync(join(dir, 'cal.json'), 'utf8')).not.toContain('my-client-id-value')
    const b = new PluginStore(dir, fakeSecrets(), s.logger.module('plugin'))
    expect(b.get('cal', 'clientId')).toBe('my-client-id-value')
    expect(b.get('cal', 'missing')).toBeNull()
    expect(b.keys('cal').sort()).toEqual(['calendars', 'clientId'])
    expect(b.keys('other')).toEqual(['x'])
    b.set('cal', 'calendars', null)
    expect(b.keys('cal')).toEqual(['clientId'])
    expect(await code(() => b.set('cal', 'bad key!', 1))).toBe('CORE-0002')
    b.drop('cal')
    expect(existsSync(join(dir, 'cal.json'))).toBe(false)
    expect(b.get('cal', 'clientId')).toBeNull()
  })

  it('1 MiB를 넘으면 쓰지 않는다(PLUGIN-0023)', async () => {
    const s = await makeStore()
    const st = new PluginStore(tmp(), fakeSecrets(), s.logger.module('plugin'))
    expect(await code(() => st.set('cal', 'big', 'x'.repeat(MAX_STORE)))).toBe('PLUGIN-0023')
    expect(st.get('cal', 'big')).toBeNull()
  })

  it('풀 수 없는 파일은 PLUGIN-0024, 키 저장소가 없으면 PLUGIN-0029', async () => {
    const s = await makeStore()
    const dir = tmp()
    writeFileSync(join(dir, 'cal.json'), JSON.stringify({ v: 1, data: Buffer.from('other-device').toString('base64') }))
    const st = new PluginStore(dir, fakeSecrets(), s.logger.module('plugin'))
    expect(await code(() => st.get('cal', 'clientId'))).toBe('PLUGIN-0024')
    expect(JSON.stringify(s.logger.query({}))).toContain('plugin.store.failed')
    const none = new PluginStore(tmp(), fakeSecrets(false), s.logger.module('plugin'))
    expect(await code(() => none.set('cal', 'clientId', 'x'))).toBe('PLUGIN-0029')
  })
})

describe('바깥 요청 대리', () => {
  it('허락한 출처의 https만', () => {
    expect(allowUrl('https://api.example.com/v1/x?q=1', GRANTED)).toBe(true)
    expect(allowUrl('https://evil.example.com/', GRANTED)).toBe(false)
    expect(allowUrl('http://api.example.com/', GRANTED)).toBe(false)
    expect(allowUrl('https://user:pw@api.example.com/', GRANTED)).toBe(false)
    expect(allowUrl('https://api.example.com:8443/', GRANTED)).toBe(false)
    // spec 7: *.로 시작하면 그 아래 한 단계 주소 모두(회사마다 다른 주소), 포트·더 깊은 주소·바탕 주소는 아님
    const WILD = ['net:https://*.atlassian.net']
    expect(allowUrl('https://mycompany.atlassian.net/rest/api/3/myself', WILD)).toBe(true)
    expect(allowUrl('https://a.b.atlassian.net/', WILD)).toBe(false)
    expect(allowUrl('https://atlassian.net/', WILD)).toBe(false)
    expect(allowUrl('https://evilatlassian.net/', WILD)).toBe(false)
    expect(allowUrl('https://mycompany.atlassian.net:8443/', WILD)).toBe(false)
    expect(allowUrl('https://mycompany.atlassian.net.evil.com/', WILD)).toBe(false)
    expect(allowUrl('http://mycompany.atlassian.net/', WILD)).toBe(false)
    expect(allowUrl('not a url', GRANTED)).toBe(false)
  })

  it('헤더를 거르고 쿠키 없이 보내며 넘겨주기를 따라가지 않는다', async () => {
    const s = await makeStore()
    const seen: { url: string; init: RequestInit }[] = []
    const net = new PluginNet({
      log: s.logger.module('plugin'),
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, init })
        return new Response('{"ok":true}', { status: 201, headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'a=b', ETag: '"1"' } })
      }) as typeof fetch,
    })
    const r = await net.request(P, { url: 'https://api.example.com/items', method: 'POST', headers: { Authorization: 'Bearer t', Cookie: 'stolen=1', Host: 'x', 'X-Custom': '1' }, body: '{}' })
    expect(r).toEqual({ status: 201, headers: { 'content-type': 'application/json', etag: '"1"' }, body: '{"ok":true}' })
    const h = seen[0].init.headers as Record<string, string>
    expect(Object.keys(h).sort()).toEqual(['Authorization', 'X-Custom'])
    expect(seen[0].init.redirect).toBe('manual')
    expect(seen[0].init.credentials).toBe('omit')
    await net.request(P, { url: 'https://api.example.com/items', method: 'GET', body: 'ignored' })
    expect(seen[1].init.body).toBeUndefined()
  })

  it('허락하지 않은 주소(PLUGIN-0016), 연결 실패(PLUGIN-0027), 너무 큰 응답(PLUGIN-0028)', async () => {
    const s = await makeStore()
    const log = s.logger.module('plugin')
    const ok = new PluginNet({ log, fetch: (async () => new Response('')) as unknown as typeof fetch })
    expect(await code(ok.request(P, { url: 'https://evil.example.com/' }))).toBe('PLUGIN-0016')
    expect(await code(ok.request(P, { url: 'ftp://api.example.com/' }))).toBe('PLUGIN-0016')
    expect(await code(ok.request(P, { url: 42 }))).toBe('CORE-0002')
    const down = new PluginNet({ log, fetch: (async () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }))) as unknown as typeof fetch })
    expect(await code(down.request(P, { url: 'https://api.example.com/' }))).toBe('PLUGIN-0027')
    const big = new PluginNet({ log, fetch: (async () => new Response('x'.repeat(MAX_RESPONSE + 10))) as unknown as typeof fetch })
    expect(await code(big.request(P, { url: 'https://api.example.com/' }))).toBe('PLUGIN-0028')
    const logs = JSON.stringify(s.logger.query({}))
    expect(logs).toContain('PLUGIN-0027')
    expect(logs).not.toContain('api.example.com')
  })
})

/** 토큰 주소의 가짜. 받은 양식을 남기고 정해 둔 답을 준다 */
function tokenServer() {
  const forms: Record<string, string>[] = []
  const replies: (Response | Error)[] = []
  const fake = (async (_url: string, init: RequestInit) => {
    forms.push(Object.fromEntries(new URLSearchParams(String(init.body))))
    const r = replies.shift() ?? Response.json({ error: 'no reply' }, { status: 500 })
    if (r instanceof Error) throw r
    return r
  }) as unknown as typeof globalThis.fetch
  return { forms, replies, fetch: fake }
}

/** 브라우저 흉내: 로그인 주소를 받으면 되돌아올 주소로 code와 state를 보낸다 */
function browser(answer: (u: URL) => string | undefined = () => 'code-123') {
  const opened: URL[] = []
  const open = async (url: string) => {
    const u = new URL(url)
    opened.push(u)
    const code = answer(u)
    if (code === undefined) return
    const back = new URL(u.searchParams.get('redirect_uri')!.replace('localhost', '127.0.0.1'))
    // 다른 state로 온 요청은 받지 않고 계속 기다려야 한다
    const wrong = await fetch(`${back}?code=x&state=wrong`)
    expect(wrong.status).toBe(400)
    back.searchParams.set('state', u.searchParams.get('state')!)
    if (code.startsWith('error:')) back.searchParams.set('error', code.slice(6))
    else back.searchParams.set('code', code)
    void fetch(back).then((r) => r.text())
  }
  return { opened, open }
}

async function authSetup(o: Partial<OAuthDeps> = {}) {
  const s = await makeStore()
  const store = new PluginStore(tmp(), fakeSecrets(), s.logger.module('plugin'))
  const tokens = tokenServer()
  const b = browser()
  const asked: unknown[] = []
  const auth = new PluginAuth({
    store,
    log: s.logger.module('plugin'),
    allowUrl: (url, granted) => allowUrl(url, granted),
    confirm: async (info) => {
      asked.push(info)
      return true
    },
    openExternal: b.open,
    fetch: tokens.fetch,
    loginMs: 3000,
    ...o,
  })
  return { ...s, store, tokens, b, auth, asked }
}

describe('플러그인의 로그인(OAuth)', () => {
  it('PKCE로 로그인하고 refresh token은 앱만 가진다', async () => {
    const t = await authSetup()
    t.tokens.replies.push(Response.json({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, scope: 'read offline' }))
    const r = await t.auth.login(P, 'main', CONFIG)
    expect(r.scope).toBe('read offline')
    expect(t.asked).toEqual([{ plugin: 'cal', pluginName: '일정', host: 'auth.example.com' }])
    const u = t.b.opened[0]
    expect(u.origin + u.pathname).toBe('https://auth.example.com/authorize')
    expect(u.searchParams.get('response_type')).toBe('code')
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('access_type')).toBe('offline')
    expect(u.searchParams.get('scope')).toBe('read offline')
    expect(u.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    const form = t.tokens.forms[0]
    expect(form).toMatchObject({ grant_type: 'authorization_code', code: 'code-123', client_id: 'test-client', client_secret: 'test-secret', redirect_uri: u.searchParams.get('redirect_uri') })
    // 보낸 challenge는 verifier의 SHA-256
    expect(createHash('sha256').update(form['code_verifier']).digest('base64url')).toBe(u.searchParams.get('code_challenge'))
    expect(t.auth.status(P, 'main')).toMatchObject({ signedIn: true, scope: 'read offline' })
    expect(await t.auth.token(P, 'main')).toMatchObject({ accessToken: 'access-1' })
    const logs = JSON.stringify(t.logger.query({}))
    for (const secret of ['access-1', 'refresh-1', 'code-123', 'test-secret', 'test-client', 'auth.example.com', form['code_verifier']]) expect(logs).not.toContain(secret)
    expect(logs).toContain('plugin.auth.done')
    t.auth.logout(P, 'main')
    expect(t.auth.status(P, 'main')).toEqual({ signedIn: false })
    expect(await code(t.auth.token(P, 'main'))).toBe('PLUGIN-0021')
  })

  it('localhost를 되돌아올 주소로 쓸 수 있다(Microsoft)', async () => {
    const t = await authSetup()
    t.tokens.replies.push(Response.json({ access_token: 'a', expires_in: 3600 }))
    await t.auth.login(P, 'ms', { ...CONFIG, clientSecret: undefined, redirectHost: 'localhost' })
    expect(t.b.opened[0].searchParams.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+\/callback$/)
    expect(t.tokens.forms[0]['client_secret']).toBeUndefined()
  })

  it('끝나는 때도 갱신 토큰도 주지 않으면(GitHub) 끝나지 않는 토큰으로 두고, 401이면 그때 로그인이 풀린다', async () => {
    const t = await authSetup()
    t.tokens.replies.push(Response.json({ access_token: 'gho_x', token_type: 'bearer', scope: 'repo' }))
    await t.auth.login(P, 'gh', CONFIG)
    const s = t.auth.status(P, 'gh')
    expect(s.signedIn).toBe(true)
    expect(s.expiresAt! - Date.now()).toBeGreaterThan(LASTING_MS - 60_000)
    expect((await t.auth.token(P, 'gh')).accessToken).toBe('gho_x')
    // 서비스가 401을 주어 강제로 새로 받으려 하면 갱신 토큰이 없어 로그인을 지운다
    expect(await code(t.auth.token(P, 'gh', true))).toBe('PLUGIN-0022')
    expect(t.auth.status(P, 'gh')).toEqual({ signedIn: false })
    // expires_in을 주지 않아도 갱신 토큰이 있으면 예전처럼 한 시간
    t.tokens.replies.push(Response.json({ access_token: 'b', refresh_token: 'r' }))
    await t.auth.login(P, 'other', CONFIG)
    expect(t.auth.status(P, 'other').expiresAt! - Date.now()).toBeLessThanOrEqual(3600_000)
  })

  it('끝나 가는 토큰은 새로 받고, 새 refresh token이 없으면 예전 것을 쓴다', async () => {
    const t = await authSetup()
    t.tokens.replies.push(Response.json({ access_token: 'old', refresh_token: 'r1', expires_in: 10 }))
    await t.auth.login(P, 'main', CONFIG)
    t.tokens.replies.push(Response.json({ access_token: 'new', expires_in: 3600 }))
    // 동시에 부르면 한 번만 갱신한다
    const [a, b] = await Promise.all([t.auth.token(P, 'main'), t.auth.token(P, 'main')])
    expect([a.accessToken, b.accessToken]).toEqual(['new', 'new'])
    expect(t.tokens.forms.filter((f) => f['grant_type'] === 'refresh_token')).toHaveLength(1)
    expect(t.tokens.forms[1]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'r1', client_id: 'test-client' })
    // 강제로 새로 받기(서버가 401을 줬을 때)
    t.tokens.replies.push(Response.json({ access_token: 'newer', refresh_token: 'r2', expires_in: 3600 }))
    expect((await t.auth.token(P, 'main', true)).accessToken).toBe('newer')
    expect(t.store.oauth('cal', 'main')?.refresh).toBe('r2')
  })

  it('갱신을 서버가 거절하면 로그인을 지우고(PLUGIN-0022), 연결 실패면 남겨 둔다', async () => {
    const t = await authSetup()
    t.tokens.replies.push(Response.json({ access_token: 'a', refresh_token: 'r', expires_in: 1 }))
    await t.auth.login(P, 'main', CONFIG)
    t.tokens.replies.push(new TypeError('fetch failed'))
    expect(await code(t.auth.token(P, 'main'))).toBe('PLUGIN-0022')
    expect(t.auth.status(P, 'main').signedIn).toBe(true)
    t.tokens.replies.push(Response.json({ error: 'invalid_grant' }, { status: 400 }))
    expect(await code(t.auth.token(P, 'main'))).toBe('PLUGIN-0022')
    expect(t.auth.status(P, 'main').signedIn).toBe(false)
    // refresh token이 없는 로그인은 끝나면 지운다
    t.tokens.replies.push(Response.json({ access_token: 'a', expires_in: 1 }))
    await t.auth.login(P, 'main', CONFIG)
    expect(await code(t.auth.token(P, 'main'))).toBe('PLUGIN-0022')
    expect(t.auth.status(P, 'main').signedIn).toBe(false)
  })

  it('허락하지 않은 주소(PLUGIN-0016), 사용자가 거절(PLUGIN-0017), 형식(CORE-0002)', async () => {
    const t = await authSetup()
    expect(await code(t.auth.login(P, 'main', { ...CONFIG, tokenUrl: 'https://evil.example.com/token' }))).toBe('PLUGIN-0016')
    expect(await code(t.auth.login(P, 'main', { ...CONFIG, authorizeUrl: 'http://auth.example.com/authorize' }))).toBe('PLUGIN-0016')
    expect(await code(t.auth.login(P, 'main', { ...CONFIG, scopes: [] }))).toBe('CORE-0002')
    expect(await code(t.auth.login(P, 'Bad Name', CONFIG))).toBe('CORE-0002')
    const no = await authSetup({ confirm: async () => false })
    expect(await code(no.auth.login(P, 'main', CONFIG))).toBe('PLUGIN-0017')
    expect(no.b.opened).toHaveLength(0)
  })

  it('돌아오지 않음(PLUGIN-0018), 오류로 돌아옴(PLUGIN-0019), 토큰 교환 실패(PLUGIN-0020), 다시 청함(PLUGIN-0026, PLUGIN-0032)', async () => {
    const silent = browser(() => undefined)
    const t = await authSetup({ openExternal: silent.open, loginMs: 300 })
    const first = t.auth.login(P, 'main', CONFIG)
    await new Promise((r) => setTimeout(r, 30))
    // 브라우저를 연 뒤에 다시 청하면 앞의 것을 접고(PLUGIN-0032) 새로 연다
    const second = t.auth.login(P, 'main', CONFIG)
    expect(await code(first)).toBe('PLUGIN-0032')
    expect(await code(second)).toBe('PLUGIN-0018')
    expect(silent.opened).toHaveLength(2)
    // 묻는 창이 떠 있는 동안에는 다시 받지 않는다(PLUGIN-0026)
    let answer: (v: boolean) => void = () => {}
    const asking = await authSetup({ confirm: () => new Promise<boolean>((r) => (answer = r)) })
    const pending = asking.auth.login(P, 'main', CONFIG)
    expect(await code(asking.auth.login(P, 'main', CONFIG))).toBe('PLUGIN-0026')
    answer(false)
    expect(await code(pending)).toBe('PLUGIN-0017')

    const denied = browser(() => 'error:access_denied')
    const d = await authSetup({ openExternal: denied.open })
    expect(await code(d.auth.login(P, 'main', CONFIG))).toBe('PLUGIN-0019')
    expect(JSON.stringify(d.logger.query({}))).toContain('PLUGIN-0019')

    const e = await authSetup()
    e.tokens.replies.push(Response.json({ error: 'invalid_client' }, { status: 401 }))
    expect(await code(e.auth.login(P, 'main', CONFIG))).toBe('PLUGIN-0020')
    e.tokens.replies.push(Response.json({ token_type: 'bearer' }))
    expect(await code(e.auth.login(P, 'main', CONFIG))).toBe('PLUGIN-0020')
    expect(e.auth.status(P, 'main').signedIn).toBe(false)
  })

  it('되돌아올 자리를 열지 못하면 PLUGIN-0030', async () => {
    const t = await authSetup({ listenHost: '203.0.113.7' })
    expect(await code(t.auth.login(P, 'main', CONFIG))).toBe('PLUGIN-0030')
    expect(t.b.opened).toHaveLength(0)
  })
})

// ---- 기본 제공 플러그인과 관리자 ----

class FakeHost implements CodeHost {
  constructor(
    readonly cb: HostCallbacks,
    private readonly handlers: Record<string, (args: unknown, cb: HostCallbacks) => unknown>,
  ) {}
  async start() {}
  async invoke(name: string, args: unknown) {
    return this.handlers[name]!(args, this.cb)
  }
  emit() {}
  stop() {}
}

function builtinDir(extra: Record<string, unknown> = {}): string {
  const root = tmp()
  const dir = join(root, 'cal')
  mkdirSync(dir)
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({
      id: 'cal',
      name: '기본 일정',
      version: '1.0.0',
      permissions: ['notes.write', ...GRANTED],
      panel: { title: '일정', entry: 'index.html' },
      main: 'main.js',
      commands: [
        { name: 'events', title: '일정 읽기', readOnly: true },
        { name: 'add', title: '일정 만들기' },
      ],
      ...extra,
    }),
  )
  writeFileSync(join(dir, 'index.html'), '<p>일정</p>')
  writeFileSync(join(dir, 'main.js'), '')
  // 폴더 이름과 ID가 다른 것은 읽지 않는다
  mkdirSync(join(root, 'other'))
  writeFileSync(join(root, 'other', 'plugin.json'), JSON.stringify({ id: 'nothere', name: 'x', version: '1.0.0', panel: { title: 'x', entry: 'a.html' } }))
  writeFileSync(join(root, 'other', 'a.html'), '')
  return root
}

async function managerSetup(o: { dev?: boolean; file?: { data: unknown }; api?: boolean; fetch?: typeof fetch; manifest?: Record<string, unknown>; open?: (url: string) => Promise<void>; store?: PluginStore } = {}) {
  const s = await makeStore()
  const commands = new CommandRegistry(s.logger)
  commands.register({ id: 'note.create', title: '새 노트', module: 'note', readOnly: false, args: z.object({ title: z.string() }), run: (a) => ({ id: 'n1', title: a.title }) })
  const store = o.store ?? new PluginStore(tmp(), fakeSecrets(), s.logger.module('plugin'))
  const tokens = tokenServer()
  const auth = new PluginAuth({ store, log: s.logger.module('plugin'), allowUrl: (u, g) => allowUrl(u, g), confirm: async () => true, openExternal: o.open ?? (async () => {}), fetch: tokens.fetch, loginMs: 3000 })
  const net = new PluginNet({ log: s.logger.module('plugin'), fetch: o.fetch })
  const file = o.file ?? { data: undefined as unknown }
  const dev = { on: o.dev ?? false }
  const hosts: FakeHost[] = []
  const bdir = builtinDir(o.manifest)
  const handlers: Record<string, (args: unknown, cb: HostCallbacks) => unknown> = {
    events: async () => ({ events: [] }),
    add: async (args) => ({ added: args }),
  }
  const m = new PluginManager({
    commands,
    bus: s.bus,
    log: s.logger.module('plugin'),
    dir: join(tmp(), 'plugins'),
    file: { read: () => structuredClone(file.data), write: (d: PluginsFile) => (file.data = structuredClone(d)) },
    devMode: () => dev.on,
    makeHost: (_spec, cb) => {
      const h = new FakeHost(cb, handlers)
      hosts.push(h)
      return h
    },
    builtinDir: bdir,
    api: o.api === false ? undefined : { store, auth, net },
  })
  let picked: string | undefined
  registerPlugins(m, commands, { pickFolder: async () => picked })
  stops.push(() => m.shutdown())
  const ui = (id: string, args: unknown = {}) => commands.execute(id, args, { opId: 'op', source: 'ui' })
  return { ...s, m, commands, store, tokens, file, dev, hosts, ui, bdir, pick: (p: string) => (picked = p) }
}

describe('기본 제공 플러그인', () => {
  it('처음에는 꺼져 있고, 개발자 모드 없이 켜고 돌며, 명령의 readOnly를 믿는다', async () => {
    const t = await managerSetup()
    t.m.start()
    const [info] = t.m.list()
    expect(t.m.list()).toHaveLength(1)
    expect(info).toMatchObject({ id: 'cal', signature: 'builtin', enabled: false, active: false, permissions: ['notes.write', ...GRANTED] })
    await t.ui('plugin.enable', { id: 'cal', on: true })
    await new Promise((r) => setTimeout(r, 10))
    expect(t.commands.has('plugin.cal.events')).toBe(true)
    // 바깥 권한이 있어도 기본 제공이면 플러그인이 밝힌 readOnly를 쓴다
    const listed = t.commands.list().find((c) => c.id === 'plugin.cal.events')
    expect(listed?.readOnly).toBe(true)
    expect(t.commands.list().find((c) => c.id === 'plugin.cal.add')?.readOnly).toBe(false)
    const served = t.m.serve('krillspace-plugin://cal/index.html')
    expect(served.status).toBe(200)
    // 다시 켜도 켠 상태를 기억한다
    const again = await managerSetup({ file: t.file })
    expect(again.m.list()[0]).toMatchObject({ id: 'cal', enabled: true, active: true })
    expect(JSON.stringify(t.logger.query({}))).toContain('PLUGIN-0002')
  })

  it('앱의 파일이라 돌던 중에 바뀌어도 멈추지 않고 새 파일을 쓴다(개발 중에 다시 지을 때)', async () => {
    const t = await managerSetup()
    t.m.start()
    await t.ui('plugin.enable', { id: 'cal', on: true })
    expect(t.m.serve('krillspace-plugin://cal/index.html').body.toString()).toBe('<p>일정</p>')
    writeFileSync(join(t.bdir, 'cal', 'index.html'), '<p>새 일정</p>')
    expect(t.m.serve('krillspace-plugin://cal/index.html').body.toString()).toBe('<p>새 일정</p>')
    expect(t.m.list()[0]).toMatchObject({ signature: 'builtin', active: true })
    expect(t.m.list()[0]?.problem).toBeUndefined()
    expect(JSON.stringify(t.logger.query({}))).toContain('plugin.builtin.changed')
  })

  it('지우지 못하고(PLUGIN-0031) 같은 ID로 설치하지 못한다(PLUGIN-0025)', async () => {
    const t = await managerSetup({ dev: true })
    expect(await code(t.ui('plugin.remove', { id: 'cal' }))).toBe('PLUGIN-0031')
    const dir = tmp()
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: 'cal', name: '가짜', version: '9.0.0', panel: { title: 'x', entry: 'a.html' } }))
    writeFileSync(join(dir, 'a.html'), '')
    t.pick(dir)
    expect(await code(t.ui('plugin.inspect'))).toBe('PLUGIN-0025')
  })

  it('자기 코드 플러그인의 명령은 부르고, 남의 것은 못 부른다', async () => {
    const t = await managerSetup({ dev: true })
    await t.ui('plugin.enable', { id: 'cal', on: true })
    await new Promise((r) => setTimeout(r, 10))
    expect(await t.m.call('cal', 'plugin.cal.add', { title: 'x' })).toEqual({ added: { title: 'x' } })
    expect(await t.m.call('cal', 'note.create', { title: '회의 노트' })).toMatchObject({ id: 'n1' })
    // 다른 플러그인(설치한 것)은 cal의 명령을 부르지 못한다
    const dir = tmp()
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: 'spy', name: '엿보기', version: '1.0.0', permissions: ['notes.read'], panel: { title: 'x', entry: 'a.html' } }))
    writeFileSync(join(dir, 'a.html'), '')
    t.pick(dir)
    const preview = (await t.ui('plugin.inspect')) as { token: string }
    await t.ui('plugin.install', { token: preview.token })
    expect(await code(t.m.call('spy', 'plugin.cal.events', {}))).toBe('PLUGIN-0006')
    expect(await code(t.m.call('spy', 'krillspace.storage.get', { key: 'clientId' }))).toBe('ok')
    // 개발자 모드를 끄면 설치한 것은 멈추고 기본 제공은 그대로
    t.dev.on = false
    t.m.devChanged()
    expect(await code(t.m.call('spy', 'krillspace.storage.get', { key: 'x' }))).toBe('PLUGIN-0005')
    expect(await code(t.m.call('cal', 'plugin.cal.events', {}))).toBe('ok')
  })

  it('저장소는 플러그인마다 따로이고, 모르는 기능은 CORE-0001', async () => {
    const t = await managerSetup()
    await t.ui('plugin.enable', { id: 'cal', on: true })
    await t.m.call('cal', 'krillspace.storage.set', { key: 'clientId', value: 'abc' })
    expect(await t.m.call('cal', 'krillspace.storage.get', { key: 'clientId' })).toBe('abc')
    expect(await t.m.call('cal', 'krillspace.storage.keys', {})).toEqual(['clientId'])
    expect(await code(t.m.call('cal', 'krillspace.storage.get', { key: 1 }))).toBe('CORE-0002')
    expect(await code(t.m.call('cal', 'krillspace.nope', {}))).toBe('CORE-0001')
    expect(await t.m.call('cal', 'krillspace.oauth.status', { name: 'main' })).toEqual({ signedIn: false })
    const bare = await managerSetup({ api: false })
    await bare.ui('plugin.enable', { id: 'cal', on: true })
    expect(await code(bare.m.call('cal', 'krillspace.storage.get', { key: 'x' }))).toBe('CORE-0001')
  })

  it('auth를 준 요청에는 앱이 토큰을 붙이고, 401이면 한 번 새로 받아 다시 보낸다', async () => {
    const sent: { url: string; auth?: string }[] = []
    const replies = [new Response('', { status: 401 }), Response.json({ items: [1] })]
    const t = await managerSetup({
      fetch: (async (url: string, init: RequestInit) => {
        sent.push({ url, auth: (init.headers as Record<string, string>)['Authorization'] })
        return replies.shift()!
      }) as unknown as typeof fetch,
    })
    await t.ui('plugin.enable', { id: 'cal', on: true })
    expect(await code(t.m.call('cal', 'krillspace.http.request', { url: 'https://api.example.com/x', auth: 'main' }))).toBe('PLUGIN-0021')
    t.store.setOAuth('cal', 'main', { ...CONFIG, scopes: CONFIG.scopes, access: 'stale', refresh: 'r', expiresAt: Date.now() + 3600_000 })
    t.tokens.replies.push(Response.json({ access_token: 'tok-7f3a9', expires_in: 3600 }))
    const r = (await t.m.call('cal', 'krillspace.http.request', { url: 'https://api.example.com/x', auth: 'main', headers: { Accept: 'application/json' } })) as { status: number; body: string }
    expect(r).toMatchObject({ status: 200, body: '{"items":[1]}' })
    expect(sent.map((x) => x.auth)).toEqual(['Bearer stale', 'Bearer tok-7f3a9'])
    // 토큰 없는 요청, 허락하지 않은 주소
    expect(await code(t.m.call('cal', 'krillspace.http.request', { url: 'https://other.example.com/' }))).toBe('PLUGIN-0016')
    expect(JSON.stringify(t.logger.query({}))).not.toContain('tok-7f3a9')
  })

  it('설명서의 oauth: 담겨 온 클라이언트로 로그인하고, 사용자가 넣은 것이 이기며, 되돌리면 담긴 것으로 돌아간다', async () => {
    const b = browser()
    const t = await managerSetup({ open: b.open, manifest: { oauth: { main: { title: '예제 서비스', clientId: 'bundled-id-11', clientSecret: 'bundled-secret-11', needsSecret: true } } } })
    await t.ui('plugin.enable', { id: 'cal', on: true })
    const cfg = { authorizeUrl: CONFIG.authorizeUrl, tokenUrl: CONFIG.tokenUrl, scopes: CONFIG.scopes }
    expect(t.m.list()[0].oauth).toEqual([{ name: 'main', title: '예제 서비스', needsSecret: true, bundled: true, source: 'bundled' }])
    expect(await t.m.call('cal', 'krillspace.oauth.status', { name: 'main' })).toEqual({ signedIn: false, client: 'bundled' })
    // 플러그인이 보낸 값은 쓰지 않는다(설명서에 밝힌 이름은 앱이 정한다)
    t.tokens.replies.push(Response.json({ access_token: 'a1', refresh_token: 'r1', expires_in: 3600 }))
    await t.m.call('cal', 'krillspace.oauth.login', { name: 'main', config: { ...cfg, clientId: 'from-plugin', clientSecret: 'from-plugin-secret' } })
    expect(b.opened[0].searchParams.get('client_id')).toBe('bundled-id-11')
    expect(t.tokens.forms[0]).toMatchObject({ client_id: 'bundled-id-11', client_secret: 'bundled-secret-11' })
    expect(await t.m.call('cal', 'krillspace.oauth.status', { name: 'main' })).toMatchObject({ signedIn: true, client: 'bundled' })
    // 사용자가 자기 것을 넣는다: 로그인이 풀리고 다음 로그인은 그 값으로
    expect(await code(t.ui('plugin.setOauthClient', { id: 'cal', name: 'main', clientId: 'my-own-id-22' }))).toBe('CORE-0002')
    expect(await code(t.ui('plugin.setOauthClient', { id: 'cal', name: 'nope', clientId: 'x', clientSecret: 'y' }))).toBe('CORE-0002')
    const info = (await t.ui('plugin.setOauthClient', { id: 'cal', name: 'main', clientId: ' my-own-id-22 ', clientSecret: 'my-own-secret-22' })) as { oauth: { source: string }[] }
    expect(info.oauth[0].source).toBe('user')
    expect(await t.m.call('cal', 'krillspace.oauth.status', { name: 'main' })).toEqual({ signedIn: false, client: 'user' })
    t.tokens.replies.push(Response.json({ access_token: 'a2', expires_in: 3600 }))
    await t.m.call('cal', 'krillspace.oauth.login', { name: 'main', config: cfg })
    expect(b.opened[1].searchParams.get('client_id')).toBe('my-own-id-22')
    expect(t.tokens.forms[1]).toMatchObject({ client_id: 'my-own-id-22', client_secret: 'my-own-secret-22' })
    // 넣은 값은 플러그인도 AI도 읽지 못한다: 저장소의 자기 값에 없고, 명령은 화면 전용이며 값을 돌려주지 않는다
    expect(await t.m.call('cal', 'krillspace.storage.keys', {})).toEqual([])
    expect(JSON.stringify(t.m.list())).not.toContain('my-own')
    expect(JSON.stringify(t.m.list())).not.toContain('bundled-id-11')
    expect(await code(t.commands.execute('plugin.setOauthClient', { id: 'cal', name: 'main', clientId: 'a', clientSecret: 'b' }, { opId: 'op', source: 'ai' }))).toBe('CORE-0011')
    expect(await code(t.commands.execute('plugin.resetOauthClient', { id: 'cal', name: 'main' }, { opId: 'op', source: 'ai' }))).toBe('CORE-0011')
    // 되돌리기: 담겨 온 값으로, 로그인은 다시 풀린다
    await t.ui('plugin.resetOauthClient', { id: 'cal', name: 'main' })
    expect(await t.m.call('cal', 'krillspace.oauth.status', { name: 'main' })).toEqual({ signedIn: false, client: 'bundled' })
    // 로그에는 값이 없다
    const logs = JSON.stringify(t.logger.query({}))
    expect(logs).toContain('plugin.auth.client')
    for (const secret of ['bundled-id-11', 'bundled-secret-11', 'my-own-id-22', 'my-own-secret-22', '예제 서비스']) expect(logs).not.toContain(secret)
  })

  it('설명서의 keys(spec 7): 사용자가 넣은 API 키를 앱이 붙여 보내고, 플러그인·AI·로그는 값을 보지 못한다', async () => {
    const sent: { url: string; auth?: string }[] = []
    const t = await managerSetup({
      manifest: { permissions: ['notes.write', ...GRANTED, 'net:https://*.atlassian.net'], keys: { atl: { title: '예제 서비스', user: 'Email' }, plain: {} } },
      fetch: (async (url: string, init: RequestInit) => {
        sent.push({ url, auth: (init.headers as Record<string, string>)['Authorization'] })
        return Response.json({ ok: true })
      }) as unknown as typeof fetch,
    })
    await t.ui('plugin.enable', { id: 'cal', on: true })
    expect(t.m.list()[0].keys).toEqual([
      { name: 'atl', title: '예제 서비스', user: 'Email', set: false },
      { name: 'plain', title: 'plain', set: false },
    ])
    expect(await t.m.call('cal', 'krillspace.keys.status', { name: 'atl' })).toEqual({ set: false })
    expect(await code(t.m.call('cal', 'krillspace.keys.status', { name: 'nope' }))).toBe('CORE-0002')
    // 넣기 전에는 보내지 못한다
    expect(await code(t.m.call('cal', 'krillspace.http.request', { url: 'https://myco.atlassian.net/rest/api/3/myself', auth: 'atl' }))).toBe('PLUGIN-0046')
    // user가 있는 키는 사용자 이름도 받아야 한다
    expect(await code(t.ui('plugin.setKey', { id: 'cal', name: 'atl', token: 'tok-55aa' }))).toBe('CORE-0002')
    expect(await code(t.ui('plugin.setKey', { id: 'cal', name: 'nope', token: 'x' }))).toBe('CORE-0002')
    const info = (await t.ui('plugin.setKey', { id: 'cal', name: 'atl', token: ' tok-55aa ', user: ' me@example.com ' })) as { keys: { set: boolean }[] }
    expect(info.keys[0].set).toBe(true)
    await t.ui('plugin.setKey', { id: 'cal', name: 'plain', token: 'bearer-77cc' })
    expect(await t.m.call('cal', 'krillspace.keys.status', { name: 'atl' })).toEqual({ set: true })
    await t.m.call('cal', 'krillspace.http.request', { url: 'https://myco.atlassian.net/rest/api/3/myself', auth: 'atl', headers: { Authorization: 'from-plugin' } })
    await t.m.call('cal', 'krillspace.http.request', { url: 'https://api.example.com/x', auth: 'plain' })
    expect(sent).toEqual([
      { url: 'https://myco.atlassian.net/rest/api/3/myself', auth: `Basic ${Buffer.from('me@example.com:tok-55aa').toString('base64')}` },
      { url: 'https://api.example.com/x', auth: 'Bearer bearer-77cc' },
    ])
    // 허락하지 않은 주소에는 붙여 보내지 않는다
    expect(await code(t.m.call('cal', 'krillspace.http.request', { url: 'https://other.example.org/', auth: 'atl' }))).toBe('PLUGIN-0016')
    // 값은 플러그인 저장소·목록·로그에 없고, AI는 넣지도 지우지도 못한다
    expect(await t.m.call('cal', 'krillspace.storage.keys', {})).toEqual([])
    const all = JSON.stringify(t.m.list()) + JSON.stringify(t.logger.query({}))
    for (const secret of ['tok-55aa', 'bearer-77cc', 'me@example.com']) expect(all).not.toContain(secret)
    expect(JSON.stringify(t.logger.query({}))).toContain('plugin.key.saved')
    expect(await code(t.commands.execute('plugin.setKey', { id: 'cal', name: 'atl', token: 'a', user: 'b' }, { opId: 'op', source: 'ai' }))).toBe('CORE-0011')
    // 지우면 다시 넣어야 한다
    await t.ui('plugin.resetKey', { id: 'cal', name: 'atl' })
    expect(await t.m.call('cal', 'krillspace.keys.status', { name: 'atl' })).toEqual({ set: false })
    expect(await code(t.m.call('cal', 'krillspace.http.request', { url: 'https://myco.atlassian.net/', auth: 'atl' }))).toBe('PLUGIN-0046')
  })

  it('담겨 온 클라이언트가 없으면 넣기 전에는 로그인하지 못한다(PLUGIN-0043). 밝히지 않은 이름은 예전처럼 플러그인이 준 값을 쓴다', async () => {
    const b = browser()
    const t = await managerSetup({ open: b.open, manifest: { oauth: { main: {} } } })
    await t.ui('plugin.enable', { id: 'cal', on: true })
    const cfg = { authorizeUrl: CONFIG.authorizeUrl, tokenUrl: CONFIG.tokenUrl, scopes: CONFIG.scopes }
    expect(t.m.list()[0].oauth).toEqual([{ name: 'main', title: 'main', needsSecret: false, bundled: false, source: 'none' }])
    expect(await t.m.call('cal', 'krillspace.oauth.status', { name: 'main' })).toEqual({ signedIn: false, client: 'none' })
    expect(await code(t.m.call('cal', 'krillspace.oauth.login', { name: 'main', config: { ...cfg, clientId: 'from-plugin' } }))).toBe('PLUGIN-0043')
    expect(b.opened).toHaveLength(0)
    // 보안 비밀이 필요 없는 서비스는 ID만 넣는다
    await t.ui('plugin.setOauthClient', { id: 'cal', name: 'main', clientId: 'public-client-33' })
    t.tokens.replies.push(Response.json({ access_token: 'a1', expires_in: 3600 }))
    await t.m.call('cal', 'krillspace.oauth.login', { name: 'main', config: cfg })
    expect(t.tokens.forms[0]['client_id']).toBe('public-client-33')
    expect(t.tokens.forms[0]['client_secret']).toBeUndefined()
    // 지우면 다시 없음
    await t.ui('plugin.resetOauthClient', { id: 'cal', name: 'main' })
    expect(t.m.list()[0].oauth[0].source).toBe('none')
    // 설명서에 없는 이름: 상태에 client가 없고, 플러그인이 준 클라이언트로 로그인한다
    expect(await t.m.call('cal', 'krillspace.oauth.status', { name: 'other' })).toEqual({ signedIn: false })
    t.tokens.replies.push(Response.json({ access_token: 'a2', expires_in: 3600 }))
    await t.m.call('cal', 'krillspace.oauth.login', { name: 'other', config: CONFIG })
    expect(t.tokens.forms[1]).toMatchObject({ client_id: 'test-client', client_secret: 'test-secret' })
  })

  it('예전 판의 기본 제공 플러그인이 자기 저장소에 둔 클라이언트는 한 번 옮겨 온다', async () => {
    const s = await makeStore()
    const store = new PluginStore(tmp(), fakeSecrets(), s.logger.module('plugin'))
    store.set('cal', 'clientId', 'legacy-id-44')
    store.set('cal', 'clientSecret', 'legacy-secret-44')
    store.set('cal', 'files', true)
    const b = browser()
    const t = await managerSetup({ open: b.open, store, manifest: { oauth: { main: { needsSecret: true } } } })
    await t.ui('plugin.enable', { id: 'cal', on: true })
    expect(t.m.list()[0].oauth[0]).toMatchObject({ source: 'user', bundled: false })
    expect(store.client('cal', 'main')).toEqual({ clientId: 'legacy-id-44', clientSecret: 'legacy-secret-44' })
    expect(store.keys('cal')).toEqual(['files'])
    t.tokens.replies.push(Response.json({ access_token: 'a1', expires_in: 3600 }))
    await t.m.call('cal', 'krillspace.oauth.login', { name: 'main', config: { authorizeUrl: CONFIG.authorizeUrl, tokenUrl: CONFIG.tokenUrl, scopes: CONFIG.scopes } })
    expect(t.tokens.forms[0]).toMatchObject({ client_id: 'legacy-id-44', client_secret: 'legacy-secret-44' })
    expect(JSON.stringify(t.logger.query({}))).not.toContain('legacy-')
  })
})
