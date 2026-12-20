// 코드 플러그인이 로그인이 유지되는 앱의 브라우저 세션으로 웹 페이지의 글을 읽는다(krillspace.browser.*, spec 10).
// - 권한 browser:https://<호스트>(net:과 같은 모양, *.도메인도 됨). 그 출처의 주소만 연다. 읽기 권한이라 AI가 그 플러그인의 명령을 불러도 묻지 않는다.
// - 세션(쿠키)은 앱이 이 기기에 둔다(electron.ts의 WEB_PARTITION, 플러그인끼리 같이 씀. 읽을 수 있는 주소는 플러그인마다 권한으로 갈린다).
//   쿠키·세션 값은 플러그인과 AI에 주지 않는다.
// - 읽기만: 숨은 창에 주소를 열고 글(바라면 링크)만 돌려준다. 입력·클릭·제출·스크립트 실행 API는 없다. 읽을 때마다 새 창을 열고 닫는다.
// - 로그인 화면이 나오면(허락하지 않은 출처로 넘어감, 또는 보이는 암호 칸) PLUGIN-0050. 플러그인은 krillspace.browser.login으로
//   로그인 창을 열어 달라 하고(앱이 먼저 사용자에게 묻는다), 사용자는 그 창에서 직접 로그인한다(2차 인증 포함).
// - 로그에는 플러그인 ID, 걸린 시간, 글 길이, 코드만 남긴다(주소와 글은 남기지 않는다).

import { z } from 'zod'
import { browserOrigins } from '../../shared/plugins'
import type { WebActed, WebControl, WebPage, WebShot } from '../web/control'
import { saveShot } from '../web/shots'
import { AppError } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'
import { originAllowed } from './net'

/** 읽기를 기다리는 기본 시간과 가장 긴 시간 */
export const WEB_READ_MS = 30_000
/** 읽다가 로그인이 필요해 앱 브라우저를 연 뒤, 같은 출처로 다시 열지 않는 동안 */
export const SIGN_IN_GAP_MS = 10 * 60_000
export const WEB_READ_MAX_MS = 60_000
/**
 * 실제로 기다리는 가장 긴 시간(차례를 기다린 시간 포함). 플러그인 명령 하나의 제한(CALL_MS 60초) 안에서
 * 읽기가 끝나 플러그인이 답을 돌려줄 수 있게 한다. timeoutMs가 이보다 길어도 여기까지만 기다린다
 */
export const WEB_READ_BUDGET_MS = 45_000/** 돌려주는 글의 길이(글자)와 링크 수 */
export const WEB_MAX_TEXT = 500_000
export const WEB_MAX_LINKS = 500
/** 한꺼번에 여는 숨은 창 */
export const WEB_PARALLEL = 2

export const webReadInput = z
  .object({
    url: z.string().min(1).max(8000),
    /** 이 CSS 선택자의 글만(나올 때까지 기다린다) */
    selector: z.string().min(1).max(300).optional(),
    /** 페이지의 링크(글과 주소)도 */
    links: z.boolean().optional(),
    timeoutMs: z.number().int().min(1000).max(WEB_READ_MAX_MS).optional(),
  })
  .strict()
export const webUrlInput = z.object({ url: z.string().min(1).max(8000) }).strict()

/** 찍은 것: 그림(saveTo가 없을 때), 또는 업무의 작업 폴더에 저장한 파일의 경로 */
export type PluginShot = Omit<WebShot, 'png'> & ({ image: { mime: string; data: string } } | { file: string })

/** 숨은 창이 읽어 온 것(electron.ts의 ElectronWeb.read) */
export interface PageRead {
  /** 마지막에 닿은 주소 */
  url: string
  title: string
  text: string
  links?: { text: string; href: string }[]
  /** 주 문서의 HTTP 상태 */
  status?: number
  /** 보이는 암호 칸이 있다(로그인 화면) */
  password: boolean
  /** 선택자를 주었으면 찾았는가 */
  found: boolean
  /** 열지 못함(네트워크 오류 등) */
  failed?: boolean
  /** 정한 시간 안에 다 열리지 않았다(그때까지 본 것을 돌려준다) */
  timedOut?: boolean
}

export interface WebLoader {
  read(url: string, o: { selector?: string; links: boolean; timeoutMs: number; allowed(url: string): boolean }): Promise<PageRead>
  /** 보이는 로그인 창을 열고, 사용자가 닫을 때까지 기다린다 */
  /** 앱 브라우저(주소 줄이 있는 작은 창)를 연다. url이 없으면 빈 창. 사용자가 닫으면 끝난다 */
  login(url?: string, o?: { inactive?: boolean }): Promise<void>
  /** 그 출처(https://*.x면 그 아래 모두)의 쿠키를 지운다. 지운 수 */
  clear(origin: string): Promise<number>
}

export interface WebReply {
  url: string
  title: string
  text: string
  /** 글이 WEB_MAX_TEXT보다 길어 잘랐다 */
  truncated?: boolean
  links?: { text: string; href: string }[]
}

/** https이고 browser:(control이면 browser-control:) 권한의 출처인가. allowLoopback은 시험에서만(http://127.0.0.1, 권한은 https로 적는다) */
export function allowBrowserUrl(url: string, granted: readonly string[], allowLoopback = false, control = false): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.username || u.password) return false
  const origins = browserOrigins(control ? granted.filter((p) => p.startsWith('browser-control:')) : granted)
  if (u.protocol === 'https:') return origins.some((o) => originAllowed(o, u))
  return allowLoopback && u.protocol === 'http:' && u.hostname === '127.0.0.1' && origins.includes(u.origin.replace(/^http:/, 'https:'))
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host.slice(0, 120)
  } catch {
    return ''
  }
}

/** 주소 칸에 넣은 글 → 열 주소(http·https만. 스킴이 없으면 https) */
export function webAddress(input: string): string | null {
  const v = input.trim()
  if (!v) return null
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[^/:]+:\d/.test(v) ? v : `https://${v}`)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null
  } catch {
    return null
  }
}

export class PluginBrowser {
  private running = 0
  private readonly waiting: (() => void)[] = []
  /** 열려 있는 로그인 창(출처마다 하나) */
  private readonly logins = new Map<string, Promise<void>>()
  /** 읽다가 로그인 때문에 앱 브라우저를 연 때(출처마다) */
  private readonly prompted = new Map<string, number>()

  constructor(
    private readonly d: {
      log: ModuleLogger
      loader: WebLoader
      /** 로그인 창을 열기 전에 묻는다 */
      confirm(info: { plugin: string; pluginName: string; host: string }): Promise<boolean>
      allowLoopback?: boolean
      /** 앱 브라우저 조작(spec 12) */
      control?: WebControl
      /** 찍은 그림을 저장할 업무의 작업 폴더. 그 업무가 이 플러그인을 쓰지 않으면 던진다 */
      workDir?(project: string, plugin: string): string | undefined
      now?: () => number
    },
  ) {}

  private allowed(p: { granted: readonly string[] }, url: string): boolean {
    return allowBrowserUrl(url, p.granted, this.d.allowLoopback)
  }

  private check(p: { id: string; granted: readonly string[] }, url: string, use: string): void {
    if (this.allowed(p, url)) return
    this.d.log.warn('plugin.browser.failed', { code: 'PLUGIN-0016', plugin: p.id, use })
    throw new AppError('PLUGIN-0016', { plugin: p.id, use: 'browser' })
  }

  /** 앱 브라우저의 페이지를 보고(view) 조작하고(act) 찍는다(shot). browser-control:로 허락한 출처의 페이지만 */
  async drive(p: { id: string; name: string; granted: readonly string[] }, use: 'view' | 'act' | 'shot', input: unknown): Promise<WebPage | WebActed | PluginShot> {
    const c = this.d.control
    if (!c) throw new AppError('CORE-0001', { command: `krillspace.browser.${use}` })
    if (!p.granted.some((x) => x.startsWith('browser-control:'))) throw new AppError('PLUGIN-0016', { plugin: p.id, use: 'browser' })
    const who = { key: `plugin:${p.id}`, name: p.name, log: p.id, allowed: (url: string) => allowBrowserUrl(url, p.granted, this.d.allowLoopback, true) }
    if (use === 'view') return c.view(who, input)
    if (use === 'act') return c.act(who, input)
    const { saveTo, ...where } = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
    if (saveTo !== undefined && (typeof saveTo !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(saveTo))) throw new AppError('CORE-0002', { field: 'saveTo' })
    // 저장할 곳을 먼저 본다(없으면 찍지 않는다)
    const dir = saveTo === undefined ? undefined : this.d.workDir?.(saveTo, p.id)
    if (saveTo !== undefined && !dir) throw new AppError('PLUGIN-0052', { reason: 'folder' })
    const { png, ...r } = await c.shot(who, where)
    if (!dir) return { ...r, image: { mime: 'image/png', data: png.toString('base64') } }
    return { ...r, file: (await saveShot(dir, hostOf(r.url), png)).file }
  }

  /** 페이지의 글을 읽는다(로그인된 세션으로, 읽기만) */
  async read(p: { id: string; granted: readonly string[] }, input: unknown): Promise<WebReply> {
    const r = webReadInput.safeParse(input)
    if (!r.success) throw new AppError('CORE-0002', { field: 'browser', issues: r.error.issues.length })
    const a = r.data
    this.check(p, a.url, 'read')
    const now = this.d.now ?? Date.now
    const started = now()
    await this.slot()
    // 차례를 기다린 만큼 줄인다(그래도 1초는 준다)
    const timeoutMs = Math.max(1000, Math.min(a.timeoutMs ?? WEB_READ_MS, WEB_READ_BUDGET_MS - (now() - started)))
    let page: PageRead
    try {
      page = await this.d.loader.read(a.url, { ...(a.selector ? { selector: a.selector } : {}), links: !!a.links, timeoutMs, allowed: (u) => this.allowed(p, u) })
    } finally {
      this.release()
    }
    const ms = now() - started
    const fail = (code: 'PLUGIN-0050' | 'PLUGIN-0051', ctx: Record<string, unknown>) => {
      this.d.log.warn('plugin.browser.failed', { code, plugin: p.id, use: 'read', ms, ...ctx })
      return new AppError(code, { plugin: p.id, ...ctx })
    }
    // 로그인 화면: 허락하지 않은 출처(SSO)로 넘어갔거나, 보이는 암호 칸이 있다(하위 프레임 포함).
    // 사용자가 로그인할 수 있게 앱이 그 주소를 앱 브라우저로 연다(출처마다 SIGN_IN_GAP_MS에 한 번)
    if (!this.allowed(p, page.url)) throw (this.signIn(p, a.url), fail('PLUGIN-0050', { host: hostOf(page.url), reason: 'redirect' }))
    if (page.password) throw (this.signIn(p, a.url), fail('PLUGIN-0050', { host: hostOf(page.url), reason: 'form' }))
    if (page.failed) throw fail('PLUGIN-0051', { reason: 'load' })
    if (page.status !== undefined && page.status >= 400) throw fail('PLUGIN-0051', { reason: 'status', status: page.status })
    // 시간 안에 다 열리지 않았고 찾던 것(선택자, 선택자가 없으면 글)이 없음: 로그인 화면에서 멈췄을 수 있으니 사용자가 볼 수 있게 앱 브라우저로 연다.
    // 글은 있는데 계속 바뀌는 페이지(시계 등)는 그때까지의 글을 돌려준다
    if (page.timedOut && (a.selector ? !page.found : !page.text.trim())) throw (this.signIn(p, a.url), fail('PLUGIN-0051', { reason: 'timeout', host: hostOf(page.url), chars: page.text.length }))
    if (a.selector && !page.found) throw fail('PLUGIN-0051', { reason: 'selector' })
    const truncated = page.text.length > WEB_MAX_TEXT
    const text = truncated ? page.text.slice(0, WEB_MAX_TEXT) : page.text
    this.d.log.info('plugin.browser.read', { plugin: p.id, ms, chars: text.length, ...(truncated ? { truncated } : {}) })
    return {
      url: page.url,
      title: page.title.slice(0, 500),
      text,
      ...(truncated ? { truncated } : {}),
      ...(a.links ? { links: (page.links ?? []).slice(0, WEB_MAX_LINKS).map((l) => ({ text: l.text.slice(0, 300), href: l.href.slice(0, 2000) })) } : {}),
    }
  }

  /** 로그인 창을 연다: 먼저 묻고(ask), 사용자가 창을 닫을 때까지 기다린다. 같은 출처의 창이 열려 있으면 그것을 기다린다 */
  async login(p: { id: string; name: string; granted: readonly string[] }, input: unknown, ask = true): Promise<null> {
    const r = webUrlInput.safeParse(input)
    if (!r.success) throw new AppError('CORE-0002', { field: 'browser', issues: r.error.issues.length })
    this.check(p, r.data.url, 'login')
    const origin = new URL(r.data.url).origin
    const open = this.logins.get(origin)
    if (open) return open.then(() => null)
    if (ask && !(await this.d.confirm({ plugin: p.id, pluginName: p.name, host: hostOf(r.data.url) }))) {
      this.d.log.info('plugin.browser.login', { plugin: p.id, code: 'PLUGIN-0017' })
      throw new AppError('PLUGIN-0017', { plugin: p.id })
    }
    this.d.log.info('plugin.browser.login', { plugin: p.id, asked: ask })
    const run = this.d.loader.login(r.data.url).finally(() => this.logins.delete(origin))
    this.logins.set(origin, run)
    await run
    return null
  }

  /** 화면(설정 > 플러그인)에서: 권한의 출처(https://*.x면 x)를 앱 브라우저로 연다. 사용자가 여는 것이라 묻지 않고 기다리지 않는다 */
  openOrigin(p: { id: string; granted: readonly string[] }, origin: string): null {
    if (!browserOrigins(p.granted).includes(origin)) throw new AppError('PLUGIN-0016', { plugin: p.id, use: 'browser' })
    const host = origin.replace(/^https:\/\/(?:\*\.)?/, '')
    const loop = this.d.allowLoopback && /^127\.0\.0\.1(?::\d+)?$/.test(host)
    this.d.log.info('plugin.browser.login', { plugin: p.id, via: 'ui' })
    void this.d.loader.login(`${loop ? 'http' : 'https'}://${host}/`)
    return null
  }

  /** 읽다가 로그인이 필요해 보이면: 그 주소를 앱 브라우저로 연다(창을 앞으로 가져오지 않는다). 같은 출처는 SIGN_IN_GAP_MS에 한 번 */
  private signIn(p: { id: string }, url: string): void {
    const origin = new URL(url).origin
    const now = (this.d.now ?? Date.now)()
    const last = this.prompted.get(origin)
    if (last !== undefined && now - last < SIGN_IN_GAP_MS) return
    this.prompted.set(origin, now)
    this.d.log.info('plugin.browser.login', { plugin: p.id, via: 'read' })
    void this.d.loader.login(url, { inactive: true })
  }

  /** 주소(http·https)를 앱 브라우저로 연다: 채널의 링크 탭(link), AI의 web.open(ai). 기다리지 않는다 */
  openUrl(input: string, via: 'link' | 'ai' = 'link'): null {
    const url = webAddress(input)
    if (!url) throw new AppError('CORE-0002', { field: 'url' })
    this.d.log.info('plugin.browser.login', { via })
    void this.d.loader.login(url)
    return null
  }

  /** 그 출처의 로그인(쿠키)을 지운다. 플러그인은 자기 권한의 출처만 */
  async logout(p: { id: string; granted: readonly string[] }, input: unknown): Promise<null> {
    const r = webUrlInput.safeParse(input)
    if (!r.success) throw new AppError('CORE-0002', { field: 'browser', issues: r.error.issues.length })
    this.check(p, r.data.url, 'logout')
    const n = await this.d.loader.clear(new URL(r.data.url).origin)
    this.d.log.info('plugin.browser.logout', { plugin: p.id, cookies: n })
    return null
  }

  /** 화면(설정 > 플러그인)에서: 권한의 출처(https://*.x 포함)의 로그인을 지운다 */
  async clearOrigin(p: { id: string; granted: readonly string[] }, origin: string): Promise<number> {
    if (!browserOrigins(p.granted).includes(origin)) throw new AppError('PLUGIN-0016', { plugin: p.id, use: 'browser' })
    const n = await this.d.loader.clear(origin)
    this.d.log.info('plugin.browser.logout', { plugin: p.id, cookies: n, via: 'ui' })
    return n
  }

  private slot(): Promise<void> {
    if (this.running < WEB_PARALLEL) {
      this.running++
      return Promise.resolve()
    }
    return new Promise((res) => this.waiting.push(() => (this.running++, res())))
  }

  private release(): void {
    this.running--
    this.waiting.shift()?.()
  }
}
