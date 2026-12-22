// 플러그인 웹 읽기(plugins/browser.ts, spec 10): browser: 권한의 출처만, 로그인 화면이면 PLUGIN-0050, 못 읽으면 PLUGIN-0051, 읽기 권한
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AppError } from '../src/shared/codes'
import { BROWSER_PERMISSION, browserAndSends, isWritePermission } from '../src/shared/plugins'
import { allowBrowserUrl, PluginBrowser, SIGN_IN_GAP_MS, WEB_READ_BUDGET_MS, webAddress, WEB_MAX_TEXT, WEB_PARALLEL, type PageRead, type WebLoader } from '../src/main/plugins/browser'
import { manifestSchema } from '../src/main/plugins/manifest'
import { CALL_MS } from '../src/main/plugins/manager'
import { makeLogger, tmp } from './helpers'

const SITE = 'https://sd.example.com'
const plugin = { id: 'sd', name: 'Service Desk', granted: [`browser:${SITE}`, 'browser:https://*.corp.example'] }

function setup(page: (url: string) => Partial<PageRead> = (url) => ({ url }), o: { confirm?: boolean; now?: () => number } = {}) {
  const dir = tmp()
  const logger = makeLogger(dir)
  const calls: { url: string; selector?: string; links: boolean; timeoutMs: number }[] = []
  const logins: string[] = []
  const cleared: string[] = []
  let open = 0
  let most = 0
  const loader: WebLoader = {
    read: async (url, x) => {
      calls.push({ url, ...(x.selector ? { selector: x.selector } : {}), links: x.links, timeoutMs: x.timeoutMs })
      open++
      most = Math.max(most, open)
      await new Promise((r) => setTimeout(r, 5))
      open--
      return { url, title: 'T', text: 'hello', password: false, found: true, ...page(url) }
    },
    login: async (url, o) => void logins.push(`${url ?? ''}${o?.inactive ? ' (inactive)' : ''}`),
    clear: async (origin) => (cleared.push(origin), 3),
  }
  const asked: string[] = []
  const web = new PluginBrowser({ log: logger.module('plugin'), loader, confirm: async (i) => (asked.push(i.host), o.confirm ?? true), ...(o.now ? { now: o.now } : {}) })
  const logText = () => readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => readFileSync(join(dir, f), 'utf8')).join('')
  return { web, calls, logins, cleared, asked, most: () => most, logText }
}

const code = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e instanceof AppError ? { code: e.code, ctx: e.context } : { code: 'other', ctx: {} }
  }
  return { code: 'none', ctx: {} }
}

describe('웹 읽기 권한', () => {
  it('browser:https://호스트와 *.도메인을 받고, 읽기 권한이며, net:과 함께면 경고한다', () => {
    expect(BROWSER_PERMISSION.test('browser:https://sd.example.com')).toBe(true)
    expect(BROWSER_PERMISSION.test('browser:https://*.example.com')).toBe(true)
    expect(BROWSER_PERMISSION.test('browser:https://*.com')).toBe(false)
    expect(BROWSER_PERMISSION.test('browser:http://sd.example.com')).toBe(false)
    expect(isWritePermission('browser:https://sd.example.com')).toBe(false)
    expect(browserAndSends(['browser:https://a.example.com', 'net:https://b.example.com'])).toBe(true)
    expect(browserAndSends(['browser:https://a.example.com'])).toBe(false)
    const m = { spec: 10, id: 'sd', name: 'SD', version: '1.0.0', permissions: ['browser:https://sd.example.com'], settings: { entry: 'index.html' } }
    expect(manifestSchema.safeParse(m).success).toBe(true)
  })
  it('주소: https이고 권한의 출처(또는 *. 아래 한 단계)만, 계정이 든 주소는 안 된다', () => {
    expect(allowBrowserUrl(`${SITE}/sr/123`, plugin.granted)).toBe(true)
    expect(allowBrowserUrl('https://gw.corp.example/a', plugin.granted)).toBe(true)
    expect(allowBrowserUrl('https://a.b.corp.example/a', plugin.granted)).toBe(false)
    expect(allowBrowserUrl('https://other.example.com/', plugin.granted)).toBe(false)
    expect(allowBrowserUrl('http://sd.example.com/', plugin.granted)).toBe(false)
    expect(allowBrowserUrl('https://u:p@sd.example.com/', plugin.granted)).toBe(false)
    // 시험용 루프백: 권한은 https로 적고 주소는 http://127.0.0.1
    expect(allowBrowserUrl('http://127.0.0.1:4000/x', ['browser:https://127.0.0.1:4000'], true)).toBe(true)
    expect(allowBrowserUrl('http://127.0.0.1:4000/x', ['browser:https://127.0.0.1:4000'])).toBe(false)
  })
})

describe('웹 읽기', () => {
  it('글·제목·마지막 주소를 돌려주고, 바라면 링크도. 기다리는 시간과 선택자를 넘긴다. 로그에는 주소와 글이 없다', async () => {
    const t = setup((url) => ({ url, links: [{ text: '상세', href: `${SITE}/sr/9` }] }))
    const r = await t.web.read(plugin, { url: `${SITE}/sr?q=secret`, selector: '#detail', links: true, timeoutMs: 5000 })
    expect(r).toEqual({ url: `${SITE}/sr?q=secret`, title: 'T', text: 'hello', links: [{ text: '상세', href: `${SITE}/sr/9` }] })
    expect(t.calls[0]).toEqual({ url: `${SITE}/sr?q=secret`, selector: '#detail', links: true, timeoutMs: 5000 })
    const plain = await t.web.read(plugin, { url: SITE })
    expect(plain.links).toBeUndefined()
    expect(t.calls[1].timeoutMs).toBe(30_000)
    expect(t.logText()).toContain('plugin.browser.read')
    expect(t.logText()).not.toContain('secret')
    expect(t.logText()).not.toContain('hello')
  })
  it('openUrl: 링크 탭과 AI가 주소를 앱 브라우저로 연다(스킴 없으면 https), 웹 주소가 아니면 CORE-0002', async () => {
    const t = setup()
    t.web.openUrl('sd.example.com/SR/1', 'ai')
    await Promise.resolve()
    expect(t.logins).toEqual(['https://sd.example.com/SR/1'])
    expect(() => t.web.openUrl('file:///etc/passwd', 'ai')).toThrow(AppError)
    expect(() => t.web.openUrl('javascript:alert(1)')).toThrow(AppError)
  })
  it('기다리는 시간은 플러그인 명령 제한(60초) 안에서 끝나게 45초까지(차례를 기다린 시간 포함)', async () => {
    // 시계를 멈춰 둔다(느린 기계에서 1ms가 흘러 44999가 되지 않게)
    const t = setup(undefined, { now: () => 1_000_000 })
    await t.web.read(plugin, { url: SITE, timeoutMs: 60_000 })
    expect(t.calls[0].timeoutMs).toBe(WEB_READ_BUDGET_MS)
    expect(WEB_READ_BUDGET_MS).toBeLessThan(CALL_MS - 10_000)
  })
  it('권한에 없는 주소는 PLUGIN-0016(창을 열지 않는다), 모양이 틀리면 CORE-0002', async () => {
    const t = setup()
    expect((await code(t.web.read(plugin, { url: 'https://evil.example.org/' }))).code).toBe('PLUGIN-0016')
    expect((await code(t.web.read(plugin, { url: SITE, run: 'document.forms[0].submit()' }))).code).toBe('CORE-0002')
    expect((await code(t.web.read(plugin, { url: SITE, timeoutMs: 120_000 }))).code).toBe('CORE-0002')
    expect(t.calls).toHaveLength(0)
  })
  it('로그인 화면이면 PLUGIN-0050: 허락하지 않은 출처(SSO)에 머묾, 보이는 암호 칸', async () => {
    const sso = setup(() => ({ url: 'https://sso.example.net/login?ret=x' }))
    expect(await code(sso.web.read(plugin, { url: SITE }))).toEqual({ code: 'PLUGIN-0050', ctx: { plugin: 'sd', host: 'sso.example.net', reason: 'redirect' } })
    const form = setup((url) => ({ url, password: true }))
    expect((await code(form.web.read(plugin, { url: SITE }))).ctx).toMatchObject({ reason: 'form', host: 'sd.example.com' })
  })
  it('로그인이 필요하면 앱이 그 주소를 앱 브라우저로 연다(앞으로 가져오지 않음, 같은 출처는 10분에 한 번)', async () => {
    let now = 1_000_000
    const t = setup((url) => ({ url, password: true }), { now: () => now })
    expect((await code(t.web.read(plugin, { url: `${SITE}/sr/1` }))).code).toBe('PLUGIN-0050')
    expect((await code(t.web.read(plugin, { url: `${SITE}/sr/2` }))).code).toBe('PLUGIN-0050')
    expect(t.logins).toEqual([`${SITE}/sr/1 (inactive)`])
    now += SIGN_IN_GAP_MS
    await code(t.web.read(plugin, { url: `${SITE}/sr/3` }))
    expect(t.logins).toEqual([`${SITE}/sr/1 (inactive)`, `${SITE}/sr/3 (inactive)`])
    expect(t.asked).toHaveLength(0)
  })
  it('시간 안에 다 열리지 않음: 찾던 것이 없으면 PLUGIN-0051 timeout(앱 브라우저를 연다), 선택자 없이 글이 있으면 그 글', async () => {
    const sel = setup((url) => ({ url, timedOut: true, found: false, text: '' }))
    expect(await code(sel.web.read(plugin, { url: SITE, selector: '#detail' }))).toEqual({ code: 'PLUGIN-0051', ctx: { plugin: 'sd', reason: 'timeout', host: 'sd.example.com', chars: 0 } })
    expect(sel.logins).toEqual([`${SITE} (inactive)`])
    const empty = setup((url) => ({ url, timedOut: true, text: ' ' }))
    expect((await code(empty.web.read(plugin, { url: SITE }))).ctx).toMatchObject({ reason: 'timeout' })
    const ticking = setup((url) => ({ url, timedOut: true, text: '12:00:01 목록' }))
    expect((await ticking.web.read(plugin, { url: SITE })).text).toBe('12:00:01 목록')
    expect(ticking.logins).toHaveLength(0)
  })
  it('못 읽으면 PLUGIN-0051: 열지 못함, HTTP 오류, 선택자가 나오지 않음', async () => {
    expect((await code(setup((url) => ({ url, failed: true })).web.read(plugin, { url: SITE }))).ctx).toMatchObject({ reason: 'load' })
    expect((await code(setup((url) => ({ url, status: 404 })).web.read(plugin, { url: SITE }))).ctx).toMatchObject({ reason: 'status', status: 404 })
    const sel = await code(setup((url) => ({ url, found: false })).web.read(plugin, { url: SITE, selector: '#x' }))
    expect(sel).toMatchObject({ code: 'PLUGIN-0051', ctx: { reason: 'selector' } })
  })
  it('긴 글은 잘라 truncated로 알리고, 한꺼번에 여는 창은 WEB_PARALLEL개까지', async () => {
    const t = setup((url) => ({ url, text: 'x'.repeat(WEB_MAX_TEXT + 10) }))
    const r = await t.web.read(plugin, { url: SITE })
    expect(r.text.length).toBe(WEB_MAX_TEXT)
    expect(r.truncated).toBe(true)
    await Promise.all(Array.from({ length: 6 }, () => t.web.read(plugin, { url: SITE })))
    expect(t.most()).toBe(WEB_PARALLEL)
  })
})

describe('로그인 창과 로그아웃', () => {
  it('로그인: 먼저 묻고 창을 연다. 거절하면 PLUGIN-0017. 권한에 없는 주소는 묻지도 않는다', async () => {
    const t = setup()
    await t.web.login(plugin, { url: `${SITE}/login` })
    expect(t.asked).toEqual(['sd.example.com'])
    expect(t.logins).toEqual([`${SITE}/login`])
    expect((await code(setup(undefined, { confirm: false }).web.login(plugin, { url: SITE }))).code).toBe('PLUGIN-0017')
    expect((await code(t.web.login(plugin, { url: 'https://evil.example.org/' }))).code).toBe('PLUGIN-0016')
    expect(t.asked).toHaveLength(1)
    // 화면에서 누른 것은 묻지 않는다
    await t.web.login(plugin, { url: SITE }, false)
    expect(t.asked).toHaveLength(1)
  })
  it('설정에서 열기: 권한의 출처만, *.도메인은 그 도메인을 연다(묻지 않음)', () => {
    const t = setup()
    t.web.openOrigin(plugin, SITE)
    t.web.openOrigin(plugin, 'https://*.corp.example')
    expect(t.logins).toEqual([`${SITE}/`, 'https://corp.example/'])
    expect(t.asked).toHaveLength(0)
    expect(() => t.web.openOrigin(plugin, 'https://shop.example.com')).toThrow(AppError)
  })
  it('앱 브라우저 주소 칸: 스킴이 없으면 https, http·https만', () => {
    expect(webAddress('benitus.kolon.com')).toBe('https://benitus.kolon.com/')
    expect(webAddress(' sd.example.com/sr/1 ')).toBe('https://sd.example.com/sr/1')
    expect(webAddress('localhost:3000')).toBe('https://localhost:3000/')
    expect(webAddress('http://127.0.0.1:8080/a')).toBe('http://127.0.0.1:8080/a')
    expect(webAddress('javascript:alert(1)')).toBeNull()
    expect(webAddress('file:///etc/passwd')).toBeNull()
    expect(webAddress('')).toBeNull()
  })
  it('로그아웃: 그 출처의 쿠키를 지운다. 화면에서는 권한의 출처(*. 포함)만', async () => {
    const t = setup()
    await t.web.logout(plugin, { url: `${SITE}/any` })
    expect(t.cleared).toEqual([SITE])
    expect(await t.web.clearOrigin(plugin, 'https://*.corp.example')).toBe(3)
    expect((await code(t.web.clearOrigin(plugin, 'https://other.example.com'))).code).toBe('PLUGIN-0016')
  })
})
