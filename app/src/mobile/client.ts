// 폰 웹 앱의 연결: PC(mobile/gateway.ts)에 /ws로 붙어 암호화 통로를 맺고, 요청과 알림을 주고받는다.
// - 처음: 주소의 조각(#p=연결 표.비밀)으로 잇고, 조각은 바로 지운다. PC가 준 credential은 이 브라우저의 localStorage에만 둔다.
// - 그 뒤: 저장한 기기 ID와 credential로 다시 붙는다. 끊기면 조금씩 기다렸다가 다시 붙는다(요청은 다시 보내지 않는다).

import { deriveKeys, deviceKeyOf, fromHex, Joiner, MOBILE_MAX_DOWN, MOBILE_REFUSED, pieces, normalizeCode, pairingFromCode, MOBILE_PROTO, MobileChannel, parsePairing, toHex, type MobileCall, type MobileEvent, type MobileReply, type MobileTheme, type MobileWelcome } from '../shared/mobileWire'

const STORE = 'krillspace-mobile-1'
/** PC 화면의 언어(연결 전 화면도 그 말로) */
export const LANG_KEY = 'krillspace-mobile-lang'
const THEME_KEY = 'krillspace-mobile-theme'

/** PC 설정의 밝기를 화면에 입힌다. system이면 폰 설정(prefers-color-scheme)을 따른다 */
export function applyTheme(theme: string | null | undefined): void {
  const t: MobileTheme = theme === 'light' || theme === 'dark' ? theme : 'system'
  const root = document.documentElement as HTMLElement | undefined
  if (!root) return
  if (t === 'system') delete root.dataset['theme']
  else root.dataset['theme'] = t
  const dark = t === 'dark' || (t === 'system' && !!globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches)
  document.querySelector?.('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0f172a' : '#f8fafc')
}
const CALL_MS = 15_000
/** 큰 것(그림, 긴 노트, 파일 조각)은 더 기다린다 */
const SLOW_MS = 60_000
/** 연결을 끊을 때 PC의 답을 이만큼만 기다린다 */
const LEAVE_MS = 3_000
/** 붙은 뒤 PC의 첫 인사와 확인까지 이만큼 기다린다 */
const HANDSHAKE_MS = 12_000
/** 이만큼 넘게 화면을 떠났다 돌아오면 새로 붙는다 */
const RESUME_MS = 3_000

interface Saved {
  device: string
  credential: string
  pc?: string
}

export type ConnState = 'none' | 'connecting' | 'ready' | 'offline' | 'rejected'

function loadSaved(): Saved | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Saved | null
    return v && /^[0-9a-f]{16}$/.test(v.device) && /^[0-9a-f]{64}$/.test(v.credential) ? v : undefined
  } catch {
    return undefined
  }
}

/** 이 폰의 이름(PC의 기기 목록에 보인다) */
function label(): string {
  const ua = navigator.userAgent
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Phone'
  const br = /EdgA?\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ''
  return `${os}${br ? ` ${br}` : ''}`
}

export class MobileClient {
  state: ConnState = 'none'
  pc = ''
  lang = 'en'
  private ws?: WebSocket
  private channel?: MobileChannel
  private next = 1
  /** 알림을 눌러 새로 열렸으면 갈 곳(App이 한 번 쓴다) */
  go?: string
  private readonly waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>()
  private readonly listeners = new Set<(e: MobileEvent) => void>()
  private readonly stateListeners = new Set<() => void>()
  private pairing?: { ticket: string; secret: string }
  private retry = 1000
  private retryTimer?: ReturnType<typeof setTimeout>

  constructor() {
    this.pairing = parsePairing(location.hash)
    const go = /^#go=([^&]{1,300})$/.exec(location.hash)
    if (go) this.go = decodeURIComponent(go[1])
    // 비밀이 든 조각은 바로 지운다(기록·북마크에 남지 않게)
    if (location.hash) history.replaceState(null, '', location.pathname)
    this.pc = loadSaved()?.pc ?? ''
    this.lang = localStorage.getItem(LANG_KEY) ?? (/^ko\b/i.test(navigator.language) ? 'ko' : 'en')
    // 연결 전 화면도 지난번에 받은 PC의 밝기로
    applyTheme(localStorage.getItem(THEME_KEY))
    // 폰은 화면을 떠나면 페이지를 멈춘다. 그동안 연결은 끊겼어도 끊긴 줄 모르고 남아 있을 수 있어,
    // 잠깐 넘게 떠났다 돌아오면 묻지 않고 새로 붙는다(저장한 기기 키로, 1초 안팎)
    let hiddenAt = 0
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now()
        this.seen()
        return
      }
      const away = hiddenAt ? Date.now() - hiddenAt : 0
      hiddenAt = 0
      if (this.state === 'none' || this.state === 'rejected') return
      if (this.ws && away > RESUME_MS) this.drop()
      if (!this.ws) this.connect()
      else this.seen()
    })
  }

  /** 화면이 보이는지 PC에 알린다(보고 있는 폰에는 알림을 보내지 않는다) */
  private seen(): void {
    if (this.state === 'ready') this.call({ m: 'seen', on: document.visibilityState !== 'hidden' }).catch(() => undefined)
  }

  /** 연결 코드로 잇는다(홈 화면 앱처럼 QR 주소로 열 수 없을 때). 코드 모양이 아니면 false */
  pairWithCode(text: string): boolean {
    const code = normalizeCode(text)
    if (!code) return false
    this.pairing = pairingFromCode(code)
    this.connect()
    return true
  }

  get hasDevice(): boolean {
    return !!loadSaved() || !!this.pairing
  }

  /** 이은 적이 있는 폰인가(연결 표로 처음 잇는 중인 것은 아님) */
  get paired(): boolean {
    return !!loadSaved()
  }

  /** 연결을 끊는다. PC에 닿아 있으면 PC의 폰 목록에서도 지우게 하고, 답이 없어도 이 폰에서는 끊는다 */
  async leave(): Promise<void> {
    if (this.state === 'ready') await Promise.race([this.call({ m: 'leave' }).catch(() => undefined), new Promise((r) => setTimeout(r, LEAVE_MS))])
    this.forget()
  }

  /** 이 폰에 저장한 연결만 지운다: 기기 키와 보던 자리를 지우고 처음(연결 코드 넣기)으로. PC의 폰 목록은 그대로다 */
  forget(): void {
    this.pairing = undefined
    this.drop()
    // 중계 서버의 꺼짐 쪽(relay/core.ts)도 같은 이름들을 지운다
    for (const k of Object.keys(localStorage)) if (k.startsWith('krillspace-mobile') && k !== LANG_KEY) localStorage.removeItem(k)
    // 알림도 끈다(구독이 없어지면 PC는 다음에 보낼 때 알고 주소를 버린다)
    void navigator.serviceWorker?.getRegistration().then((r) => r?.unregister())
    this.pc = ''
    this.set('none')
  }

  /** PC가 알려 준 밝기를 입히고 다음에 열 때를 위해 둔다 */
  private theme(t: MobileTheme | undefined): void {
    localStorage.setItem(THEME_KEY, t ?? 'system')
    applyTheme(t)
  }

  onEvent(fn: (e: MobileEvent) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  onState(fn: () => void): () => void {
    this.stateListeners.add(fn)
    return () => this.stateListeners.delete(fn)
  }

  private set(state: ConnState): void {
    this.state = state
    for (const f of this.stateListeners) f()
  }

  connect(): void {
    const saved = loadSaved()
    const pairing = this.pairing
    if (!saved && !pairing) return this.set('none')
    clearTimeout(this.retryTimer)
    this.set('connecting')
    // 이 페이지 옆의 ws(Tailscale은 /ws, 중계 서버는 /r/<방>/ws)
    const url = new URL('ws', location.href)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    url.hash = ''
    const ws = new WebSocket(url)
    const joiner = new Joiner(MOBILE_MAX_DOWN)
    const put = (frame: Uint8Array<ArrayBuffer>) => pieces(frame).forEach((p) => ws.send(p))
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    let welcomed = false
    // 중계에는 붙었는데 PC가 답하지 않으면(그사이 PC가 중계에 새로 붙음) 버리고 다시 붙는다
    const handshake = setTimeout(() => {
      ws.close()
      // 죽은 길에서는 닫힘이 한참 뒤에 온다. 기다리지 않고 끊긴 것으로 다룬다
      ws.onclose?.(new CloseEvent('close', { code: 1006 }))
    }, HANDSHAKE_MS)
    ws.onmessage = (m) => {
      try {
        if (typeof m.data === 'string') {
          const hello = JSON.parse(m.data) as { t?: string; challenge?: string }
          if (hello.t !== 'hello' || !hello.challenge) return ws.close()
          const nonce = crypto.getRandomValues(new Uint8Array(32))
          const secret = pairing ? fromHex(pairing.secret) : deviceKeyOf(saved!.credential)
          this.channel = new MobileChannel(deriveKeys(secret, fromHex(hello.challenge), nonce), 'client')
          ws.send(JSON.stringify({ t: 'auth', nonce: toHex(nonce), ...(pairing ? { ticket: pairing.ticket } : { device: saved!.device }) }))
          put(this.channel.seal({ proof: MOBILE_PROTO, label: label() }))
          return
        }
        const frame = joiner.push(new Uint8Array(m.data as ArrayBuffer))
        if (!frame) return
        const v = this.channel!.open(frame, MOBILE_MAX_DOWN)
        if (!welcomed) {
          const w = v as MobileWelcome
          if (!w.ok) return ws.close()
          welcomed = true
          clearTimeout(handshake)
          if (w.credential) localStorage.setItem(STORE, JSON.stringify({ device: w.device, credential: w.credential, pc: w.pc } satisfies Saved))
          else if (saved) localStorage.setItem(STORE, JSON.stringify({ ...saved, pc: w.pc }))
          this.pairing = undefined
          this.pc = w.pc
          this.lang = w.lang
          localStorage.setItem(LANG_KEY, w.lang)
          this.theme(w.theme)
          this.retry = 1000
          this.set('ready')
          if (document.visibilityState === 'hidden') this.seen()
          return
        }
        const r = v as MobileReply & MobileEvent
        if (typeof r.id === 'number') {
          const w = this.waiting.get(r.id)
          if (!w) return
          this.waiting.delete(r.id)
          clearTimeout(w.timer)
          if (r.ok) w.resolve(r.value)
          else w.reject(Object.assign(new Error(r.error.user), { code: r.error.code }))
        } else if (r.ev === 'theme') this.theme((r.data as { theme?: MobileTheme }).theme)
        else if (r.ev) for (const f of this.listeners) f(r)
      } catch {
        ws.close()
      }
    }
    ws.onclose = (e) => {
      clearTimeout(handshake)
      if (this.ws !== ws) return
      this.ws = undefined
      this.channel = undefined
      for (const [, w] of this.waiting) (clearTimeout(w.timer), w.reject(new Error('offline')))
      this.waiting.clear()
      // 거절(지운 기기, 끝난 QR): 저장한 것을 버리고 새 QR을 기다린다
      if (MOBILE_REFUSED.includes(e.code) || e.code === 4001) {
        if (!welcomed) {
          if (pairing) this.pairing = undefined
          else localStorage.removeItem(STORE)
        } else if (e.code === 4001) localStorage.removeItem(STORE)
        if (!welcomed || e.code === 4001) return this.set('rejected')
      }
      this.set('offline')
      this.retryTimer = setTimeout(() => this.connect(), this.retry)
      this.retry = Math.min(this.retry * 2, 15_000)
    }
  }

  /** 지금 연결을 버린다(닫힘 처리를 기다리지 않고). 기다리던 요청은 실패로 */
  private drop(): void {
    const ws = this.ws
    this.ws = undefined
    this.channel = undefined
    clearTimeout(this.retryTimer)
    for (const [, w] of this.waiting) (clearTimeout(w.timer), w.reject(new Error('offline')))
    this.waiting.clear()
    try {
      ws?.close()
    } catch {
      // 이미 닫힘
    }
  }

  call<T = unknown>(c: MobileCall): Promise<T> {
    const ws = this.ws
    if (this.state !== 'ready' || !ws || !this.channel) return Promise.reject(new Error('offline'))
    const id = this.next++
    return new Promise<T>((resolve, reject) => {
      const slow = c.m === 'upload' || c.m === 'stage' || c.m === 'chatImage' || c.m === 'note' || c.m === 'wsnote' || c.m.startsWith('file')
      const timer = setTimeout(
        () => {
          this.waiting.delete(id)
          reject(new Error('timeout'))
          ws.close()
        },
        slow ? SLOW_MS : CALL_MS,
      )
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      for (const p of pieces(this.channel!.seal({ id, call: c }))) ws.send(p)
    })
  }
}
