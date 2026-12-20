// 앱 브라우저 조작: AI(web.view·web.act·web.shot)와 플러그인(krillspace.browser.view·act·shot)이 앱 브라우저의 페이지를 보고, 누르고, 글을 넣고, 찍는다.
// - 보이는 앱 브라우저 창 하나를 쓴다(로그인이 유지되는 그 창). 가상 마우스가 움직여 무엇을 하는지 보이고, 주소 줄 아래에 "멈춤"이 있다.
// - 허락은 사이트(호스트)마다: AI는 승인 창에서(이번 한 번, 또는 이 작업 동안 이 사이트), 플러그인은 설치할 때의 browser-control: 권한으로.
//   조작하다 다른 사이트로 옮겨 가면 거기서 멈추고, 이어서 하려면 다시 허락받는다.
// - 암호·카드 번호·인증 번호·파일 칸에는 넣지 않는다(WEB-0006). 사용자가 직접 넣는다.
// - 한 번에 한쪽만 쓴다(WEB-0004). 멈추거나 창을 닫으면 하던 조작이 끊기고(WEB-0005) 이 작업 동안의 허락도 사라진다.
// 로그에는 누가(ai·플러그인 ID), 단계의 수와 종류, 걸린 시간, 코드만 남긴다(주소, 페이지의 글, 넣은 글은 남기지 않는다).
import { z } from 'zod'
import type { ApprovalInfo } from '../../shared/api'
import { AppError } from '../../shared/codes'
import { readableLink } from '../../shared/approvalLink'
import { t } from '../../shared/i18n'
import type { ModuleLogger } from '../core/log'
import { webAddress } from '../plugins/browser'
import { LOOK_MAX, type Located, type Look } from './page'
import { SHOT_DIR } from './shots'

const ref = z.number().int().min(1)
export const WEB_KEYS = ['Enter', 'Escape', 'Tab', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Space'] as const
export type WebKey = (typeof WEB_KEYS)[number]
export const webStep = z.discriminatedUnion('do', [
  z.object({ do: z.literal('click'), ref, double: z.boolean().optional() }).strict(),
  z.object({ do: z.literal('type'), ref, text: z.string().max(20_000), enter: z.boolean().optional(), append: z.boolean().optional() }).strict(),
  z.object({ do: z.literal('choose'), ref, option: z.string().min(1).max(300) }).strict(),
  z.object({ do: z.literal('key'), key: z.enum(WEB_KEYS) }).strict(),
  z.object({ do: z.literal('scroll'), ref: ref.optional(), to: z.enum(['up', 'down']).optional() }).strict(),
  z.object({ do: z.literal('wait'), text: z.string().min(1).max(200).optional(), ms: z.number().int().min(100).max(10_000).optional() }).strict(),
  z.object({ do: z.literal('back') }).strict(),
  z.object({ do: z.literal('reload') }).strict(),
])
export type WebStep = z.infer<typeof webStep>
export const MAX_STEPS = 20
export const webActInput = z.object({ steps: z.array(webStep).min(1).max(MAX_STEPS) }).strict()
export const webViewInput = z.object({ url: z.string().min(1).max(2000).optional(), query: z.string().min(1).max(200).optional(), image: z.boolean().optional() }).strict()

/** 찍을 곳: 아무것도 없으면 지금 보이는 화면, full은 페이지 전체, text는 그 글이 든 부분(표·구역 등), selector는 CSS 선택자가 처음 맞는 것 */
export const webShotInput = z
  .object({ url: z.string().min(1).max(2000).optional(), full: z.boolean().optional(), text: z.string().min(1).max(200).optional(), selector: z.string().min(1).max(500).optional() })
  .strict()
  .refine((a) => [a.full || undefined, a.text, a.selector].filter((x) => x !== undefined).length <= 1, { message: 'Give at most one of full, text, selector' })
export type ShotPart = Pick<z.infer<typeof webShotInput>, 'full' | 'text' | 'selector'>

/** 조작 한 번(단계 묶음)에 쓰는 가장 긴 시간. 플러그인 명령의 제한(60초)보다 짧다 */
export const ACT_BUDGET_MS = 45_000
/** 이만큼 아무것도 하지 않으면 다른 쪽이 쓸 수 있고, 가상 마우스와 "멈춤"을 거둔다 */
export const IDLE_MS = 30_000

/** 멈춘 플러그인이 다시 쓸 수 있을 때까지 */
export const HALT_MS = 5 * 60_000

export interface WebImage {
  mime: string
  data: string
}

export interface ShotImage {
  png: Buffer
  width: number
  height: number
  /** 너무 길어 아래를 자름 */
  cut?: boolean
}

export type WebShot = ShotImage & { url: string; title: string }

/** 앱 브라우저의 창(web-electron.ts의 ElectronWeb). 페이지 쪽 실패는 값으로 알리고 던지지 않는다 */
export interface WebDriver {
  /** 지금 보이는 페이지(페이지가 띄운 새 창이 있으면 그 창)의 주소. 창이 없으면 undefined */
  current(): string | undefined
  /** 창을 열거나 그 창에서 주소를 열고, 다 열릴 때까지 기다린다. 열지 못하면 false */
  open(url: string): Promise<boolean>
  look(max: number, query?: string): Promise<Look | null>
  image(): Promise<WebImage | null>
  /** 페이지를 찍는다. 그런 부분이 없으면 false, 답이 없으면 null */
  shot(part: ShotPart): Promise<ShotImage | false | null>
  locate(ref: number): Promise<Located | null>
  /** 가상 마우스를 그 자리로 옮긴다 */
  point(x: number, y: number): Promise<void>
  /** 그 자리를 누른다 */
  click(x: number, y: number, count: number): Promise<void>
  field(ref: number): Promise<string | null>
  /** 초점이 있는 칸에 글을 넣는다. replace면 있던 글을 바꾼다. 넣을 칸이 없으면 false */
  insert(text: string, replace: boolean): Promise<boolean>
  setValue(ref: number, value: string): Promise<boolean>
  /** null: 고르기 칸이 아님, false: 그런 항목이 없음, list·open: 페이지가 만든 고르기 칸(닫힘·열림)이라 눌러서 골라야 함 */
  choose(ref: number, option: string): Promise<boolean | null | 'list' | 'open'>
  /** 열린 고르기 칸에 보이는 그 항목의 번호. 없으면 0 */
  pick(ref: number, option: string): Promise<number>
  key(key: WebKey): Promise<void>
  scroll(ref: number | undefined, to: 'up' | 'down'): Promise<boolean | null>
  has(text: string): Promise<boolean>
  back(): boolean
  reload(): void
  /** 페이지가 잠잠해질 때까지(정한 시간까지) */
  settle(ms: number): Promise<void>
  /** 조작 중임을 주소 줄 아래에 보인다. null이면 거둔다 */
  control(on: { name: string } | null): void
  /** 사용자가 "멈춤"을 눌렀거나 창을 닫음 */
  onStop(cb: (why: 'stop' | 'closed') => void): void
}

export interface WebWho {
  /** 한 작업을 가리키는 값(대화 ID, 터미널, plugin:<ID>). 쓰는 쪽이 같은지 본다 */
  key: string
  /** 창에 보일 이름 */
  name: string
  /** 로그에 남길 쪽(ai 또는 플러그인 ID) */
  log: string
  /** 돌려줄 글의 길이(없으면 LOOK_MAX) */
  max?: number
  /** 그 주소의 페이지를 조작해도 되는가 */
  allowed(url: string): boolean
}

export interface WebPage {
  url: string
  title: string
  text: string
  /** 잘린 글자 수(있을 때만). query로 좁힌다 */
  more?: number
  image?: WebImage
}

export interface WebActed {
  /** 끝낸 단계의 수 */
  done: number
  /** 중간에 멈췄으면 그 까닭(코드와 사유). 페이지는 그때의 모습 */
  stopped?: { step: number; code: string; reason: string }
  page: WebPage
}

export const hostOf = (url: string | undefined): string => {
  try {
    return url ? new URL(url).host : ''
  } catch {
    return ''
  }
}

export class WebControl {
  private owner?: { key: string; at: number }
  private busy = false
  private stopped = false
  private idle?: NodeJS.Timeout
  /** 마지막으로 본 페이지의 번호 → 이름(승인 창에 번호 대신 보인다) */
  private names: Record<number, string> = {}
  /** 사용자가 멈춘 플러그인은 이때까지 쓰지 못한다(AI는 다시 승인받으므로 두지 않는다) */
  private readonly halted = new Map<string, number>()

  constructor(
    private readonly d: {
      driver: WebDriver
      log: ModuleLogger
      /** 사용자가 멈춤: 이 작업 동안의 허락을 거둔다 */
      forget?(): void
      now?: () => number
    },
  ) {
    d.driver.onStop((why) => {
      this.stopped = this.busy
      if (this.owner?.key.startsWith('plugin:')) this.halted.set(this.owner.key, this.now() + HALT_MS)
      this.d.log.info('web.stopped', { why, busy: this.busy })
      this.release()
      this.d.forget?.()
    })
  }

  /** 이 요청이 만질 사이트: 열 주소의 호스트, 없으면 지금 페이지의 호스트. 없으면 WEB-0001 */
  site(url?: string): string {
    const at = url === undefined ? this.d.driver.current() : webAddress(url)
    if (url !== undefined && !at) throw new AppError('CORE-0002', { field: 'url' })
    const host = hostOf(at ?? undefined)
    if (!host) throw new AppError('WEB-0001')
    return host
  }

  /** 승인 창에 보일 것: 사이트와 단계마다 무엇을 하는지(번호 대신 이름) */
  describe(a: { url?: string; steps?: WebStep[]; shot?: ShotPart }): ApprovalInfo['fields'] {
    // 이름이 있으면 이름만('button "저장"' → '"저장"'), 없으면 번호와 종류
    const what = (n: number) => /^\S+ (".*")$/s.exec(this.names[n] ?? '')?.[1] ?? `[${n}] ${this.names[n] ?? ''}`.trim()
    const cut = (s: string) => (s.length > 400 ? `${s.slice(0, 400)}…` : s)
    const line = (s: WebStep): string => {
      if (s.do === 'click') return t('Click {what}', { what: what(s.ref) })
      if (s.do === 'type') return `${t('Type in {what}: {text}', { what: what(s.ref), text: cut(s.text) })}${s.enter ? ` ${t('(then press Enter)')}` : ''}`
      if (s.do === 'choose') return t('Choose "{option}" in {what}', { option: s.option, what: what(s.ref) })
      if (s.do === 'key') return t('Press {key}', { key: s.key })
      if (s.do === 'scroll') return t('Scroll')
      if (s.do === 'wait') return t('Wait')
      return s.do === 'back' ? t('Go back a page') : t('Reload the page')
    }
    const shot = (p: ShotPart): string => {
      const at = p.text ?? p.selector
      const what = p.full ? t('Takes a picture of the whole page') : at ? t('Takes a picture of the part with "{what}"', { what: cut(at) }) : t('Takes a picture of the page as it looks now')
      return `${what}\n${t('Saves it in the {folder} folder of the work folder', { folder: SHOT_DIR })}`
    }
    const address = a.url ? readableLink(a.url) : ''
    return [
      { label: t('Site'), value: this.site(a.url) },
      ...(address ? [{ label: t('Address'), value: address.slice(0, 600), ...(address.length > 600 ? { more: address.length - 600 } : {}) }] : []),
      { label: t('What it does'), value: a.shot ? shot(a.shot) : a.steps ? a.steps.map((s, i) => `${i + 1}. ${line(s)}`).join('\n') : t('Reads the page') },
    ]
  }

  /** 페이지를 본다(url이 있으면 먼저 연다). site: 허락받은 호스트(있으면 그 사이트일 때만) */
  async view(who: WebWho, input: unknown, site?: string): Promise<WebPage> {
    const r = webViewInput.safeParse(input)
    if (!r.success) throw new AppError('CORE-0002', { field: 'browser', issues: r.error.issues.length })
    const a = r.data
    return this.use(who, 'view', async () => {
      await this.goto(who, a.url, site)
      const page = await this.page(who, a.query)
      if (!a.image) return page
      const image = await this.d.driver.image()
      return image ? { ...page, image } : page
    })
  }

  /** 페이지를 찍는다(url이 있으면 먼저 연다) */
  async shot(who: WebWho, input: unknown, site?: string): Promise<WebShot> {
    const r = webShotInput.safeParse(input ?? {})
    if (!r.success) throw new AppError('CORE-0002', { field: 'browser', issues: r.error.issues.length })
    const { url, ...part } = r.data
    const kinds = part.full ? 'full' : part.text !== undefined ? 'text' : part.selector !== undefined ? 'selector' : 'screen'
    return this.use(
      who,
      'shot',
      async () => {
        await this.goto(who, url, site)
        const img = await this.d.driver.shot(part)
        this.live()
        if (img === null) throw new AppError('WEB-0007', { reason: 'script' })
        if (!img) throw new AppError('WEB-0002', { reason: 'noMatch' })
        const look = await this.d.driver.look(1)
        // 찍는 사이 다른 사이트로 넘어갔으면 주지 않는다
        this.guard(who, this.d.driver.current(), site)
        return { url: this.d.driver.current()!, title: (look?.title ?? '').slice(0, 300), ...img }
      },
      { kinds },
    )
  }

  private async goto(who: WebWho, to: string | undefined, site?: string): Promise<void> {
    if (to !== undefined) {
      const url = webAddress(to)
      if (!url) throw new AppError('CORE-0002', { field: 'url' })
      this.guard(who, url, site)
      if (!(await this.d.driver.open(url))) throw new AppError('WEB-0007', { reason: 'load' })
    }
    this.guard(who, this.d.driver.current(), site)
  }

  /** 단계를 차례로 한다. 못 하는 단계가 나오거나 다른 사이트로 옮겨 가면 거기서 멈추고, 그때의 페이지를 돌려준다 */
  async act(who: WebWho, input: unknown, site?: string): Promise<WebActed> {
    const r = webActInput.safeParse(input)
    if (!r.success) throw new AppError('CORE-0002', { field: 'steps', issues: r.error.issues.length })
    const { steps } = r.data
    return this.use(
      who,
      'act',
      async (left) => {
        const first = this.d.driver.current()
        this.guard(who, first, site)
        const on = site ?? hostOf(first)
        let done = 0
        let stopped: WebActed['stopped']
        for (const [i, s] of steps.entries()) {
          const at = this.d.driver.current()
          if (!at) throw new AppError('WEB-0005', { reason: 'closed' })
          const moved = hostOf(at) !== on
          const no = moved ? (['WEB-0003', 'moved'] as const) : left() <= 0 ? (['WEB-0007', 'time'] as const) : await this.step(s, left)
          this.live()
          if (no) {
            stopped = { step: i + 1, code: no[0], reason: no[1] }
            break
          }
          done++
        }
        if (!this.d.driver.current()) throw new AppError('WEB-0005', { reason: 'closed' })
        // 마지막 단계가 허락받지 않은 사이트로 데려갔으면 그 페이지의 글은 주지 않는다
        const end = this.d.driver.current()!
        if (hostOf(end) !== on || !who.allowed(end)) return { done, stopped: stopped ?? { step: done, code: 'WEB-0003', reason: 'moved' }, page: { url: end.split(/[?#]/)[0], title: '', text: '' } }
        return { done, ...(stopped ? { stopped } : {}), page: await this.page(who) }
      },
      { steps: steps.length, kinds: [...new Set(steps.map((s) => s.do))].join(',') },
    )
  }

  private async step(s: WebStep, left: () => number): Promise<readonly [string, string] | undefined> {
    const d = this.d.driver
    const press = async (n: number, count = 1): Promise<readonly [string, string] | undefined> => {
      const at = await d.locate(n)
      if (!at) return ['WEB-0007', 'script']
      if (!at.ok) return ['WEB-0002', at.by ? `${at.reason}: ${at.by}` : at.reason]
      if (at.kind === 'file') return ['WEB-0006', 'file']
      if (at.kind === 'select') return ['WEB-0002', 'select']
      await d.point(at.x, at.y)
      this.live()
      // 마우스가 가는 사이 자리가 바뀌었을 수 있어 누르기 직전에 다시 본다
      const now = await d.locate(n)
      if (!now) return ['WEB-0007', 'script']
      if (!now.ok) return ['WEB-0002', now.by ? `${now.reason}: ${now.by}` : now.reason]
      await d.click(now.x, now.y, count)
      return undefined
    }
    const settle = () => d.settle(Math.min(5000, Math.max(300, left())))
    // 페이지가 만든 고르기 칸: 눌러 펼치고, 항목이 안 보이면 글을 쳐서 좁힌 뒤 누른다. 목록은 늦게 올 수 있어 조금 기다린다
    const pickFrom = async (n: number, option: string, open: boolean): Promise<readonly [string, string] | undefined> => {
      const find = async (tries: number) => {
        for (let i = 0; ; i++) {
          const hit = await d.pick(n, option)
          if (hit || i >= tries || left() <= 0) return hit
          this.live()
          await new Promise((r) => setTimeout(r, 250))
        }
      }
      if (!open) {
        const no = await press(n)
        if (no) return no
        await settle()
      }
      let hit = await find(open ? 0 : 2)
      if (!hit && ['text', 'list'].includes((await d.field(n)) ?? '') && (await d.insert(option, true))) {
        await settle()
        hit = await find(8)
        // 없으면 친 글을 지워, 돌려주는 페이지에 고를 수 있는 항목이 보이게 한다
        if (!hit) {
          await d.insert('', true)
          await settle()
        }
      }
      if (!hit) return ['WEB-0002', 'noOption']
      const no = await press(hit)
      if (!no) await settle()
      return no
    }
    switch (s.do) {
      case 'click': {
        const no = await press(s.ref, s.double ? 2 : 1)
        if (!no) await settle()
        return no
      }
      case 'type': {
        const f = await d.field(s.ref)
        if (f === null) return ['WEB-0007', 'script']
        if (f === 'gone' || f === 'readonly' || f === 'select') return ['WEB-0002', f]
        if (f === 'password' || f === 'card' || f === 'code' || f === 'file') return ['WEB-0006', f]
        if (f === 'value') {
          if (!(await d.setValue(s.ref, s.text))) return ['WEB-0002', 'value']
        } else {
          const no = await press(s.ref)
          if (no) return no
          if (!(await d.insert(s.text, !s.append))) return ['WEB-0002', 'notField']
        }
        if (s.enter) {
          // 목록이 펼쳐지기 전에 Enter를 누르면 고르는 대신 양식이 제출된다
          if (f === 'list') {
            await settle()
            for (let i = 0; i < 5 && (await d.choose(s.ref, '')) === 'list'; i++) await new Promise((r) => setTimeout(r, 250))
          }
          await d.key('Enter')
        }
        await settle()
        return undefined
      }
      case 'choose': {
        const ok = await d.choose(s.ref, s.option)
        if (ok === null) return ['WEB-0002', 'notSelect']
        if (!ok) return ['WEB-0002', 'noOption']
        if (ok !== true) return pickFrom(s.ref, s.option, ok === 'open')
        await settle()
        return undefined
      }
      case 'key':
        await d.key(s.key)
        await settle()
        return undefined
      case 'scroll': {
        const ok = await d.scroll(s.ref, s.to ?? 'down')
        if (ok === null) return ['WEB-0007', 'script']
        // 끝까지 내려간 것은 실패가 아니다
        if (!ok && s.ref) return ['WEB-0002', 'gone']
        await settle()
        return undefined
      }
      case 'wait': {
        const until = Math.min(s.ms ?? (s.text ? 10_000 : 1000), left())
        const end = this.now() + until
        while (this.now() < end) {
          if (s.text && (await d.has(s.text))) return undefined
          this.live()
          await new Promise((r) => setTimeout(r, Math.min(300, Math.max(1, end - this.now()))))
        }
        return s.text && !(await d.has(s.text)) ? ['WEB-0007', 'noText'] : undefined
      }
      case 'back':
        if (!d.back()) return ['WEB-0002', 'noHistory']
        await settle()
        return undefined
      case 'reload':
        d.reload()
        await settle()
        return undefined
    }
  }

  private async page(who: WebWho, query?: string): Promise<WebPage> {
    const l = await this.d.driver.look(who.max ?? LOOK_MAX, query)
    this.live()
    if (!l) throw new AppError('WEB-0007', { reason: 'script' })
    this.names = l.names
    return { url: this.d.driver.current() ?? '', title: l.title.slice(0, 300), text: l.text, ...(l.more ? { more: l.more } : {}) }
  }

  private guard(who: WebWho, url: string | undefined, site?: string): void {
    if (!url || !hostOf(url)) throw new AppError('WEB-0001')
    if ((site !== undefined && hostOf(url) !== site) || !who.allowed(url)) throw new AppError('WEB-0003', { reason: site === undefined ? 'permission' : 'moved' })
  }

  /** 멈춤을 눌렀으면 하던 것을 끊는다 */
  private live(): void {
    if (this.stopped) throw new AppError('WEB-0005', { reason: 'stop' })
  }

  private now(): number {
    return (this.d.now ?? Date.now)()
  }

  private async use<T>(who: WebWho, use: 'view' | 'act' | 'shot', run: (left: () => number) => Promise<T>, more: Record<string, unknown> = {}): Promise<T> {
    if (this.busy || (this.owner && this.owner.key !== who.key && this.now() - this.owner.at < IDLE_MS)) throw new AppError('WEB-0004')
    if ((this.halted.get(who.key) ?? 0) > this.now()) throw new AppError('WEB-0005', { reason: 'stop' })
    const started = this.now()
    this.owner = { key: who.key, at: started }
    this.busy = true
    this.stopped = false
    clearTimeout(this.idle)
    this.d.driver.control({ name: who.name })
    try {
      const v = await run(() => ACT_BUDGET_MS - (this.now() - started))
      this.d.log.info('web.used', { by: who.log, use, ms: this.now() - started, ...more, ...((v as WebActed).stopped ? { stopped: (v as WebActed).stopped!.code, done: (v as WebActed).done } : {}) })
      return v
    } finally {
      this.busy = false
      if (this.owner) {
        this.owner.at = this.now()
        this.idle = setTimeout(() => this.release(), IDLE_MS)
        this.idle.unref?.()
      }
      // 멈춘 뒤 하던 일이 이제 끝남: 표시가 다시 켜지지 않게
      if (this.stopped) this.release()
    }
  }

  private release(): void {
    clearTimeout(this.idle)
    this.owner = undefined
    this.d.driver.control(null)
  }
}
