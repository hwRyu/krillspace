// 폰 중계 서버로 가는 길(PC 쪽). 사용자가 자기 계정으로 띄운 중계(src/relay)에 토큰을 들고 붙어 있다가,
// 중계가 넘겨주는 폰 연결을 gateway에 PhoneSock으로 건네고, 웹 앱 파일 요청에 답한다.
// 중계는 잠긴 프레임만 나르므로 인증·암호화는 Tailscale 길과 같다(gateway). 끊기면 점점 길게 기다렸다 다시 붙는다
import WebSocket from 'ws'
import { frame, Kind, RELAY_PROTO, unframe } from '../../relay/core'
import { MOBILE_PIECE } from '../../shared/mobileWire'
import { describeCause, type ModuleLogger } from '../core/log'
import type { AssetReply, PhoneSock } from './gateway'

export type RelayState = 'connecting' | 'online' | 'offline' | 'denied'

export interface RelayHost {
  accept(sock: PhoneSock): void
  busy(): string | undefined
  asset(path: string, gzip: boolean): AssetReply
}

export interface RelayOptions {
  /** 중계 서버 주소(https://…) */
  url: string
  room: string
  token: string
  host: RelayHost
  log: ModuleLogger
  onState(): void
}

const PING_MS = 25_000
const DEAD_MS = 70_000
const RETRY_MIN = 2_000
const RETRY_MAX = 60_000

const enc = new TextEncoder()
const dec = new TextDecoder()

/** 폰이 웹 앱을 열고 붙는 주소(맨 끝 /는 붙이지 않는다) */
export const relayPhoneBase = (url: string, room: string): string => `${url.replace(/\/+$/, '')}/r/${room}`

export class RelayLink {
  state: RelayState = 'connecting'
  private ws?: WebSocket
  private stopped = false
  private retry = RETRY_MIN
  private retryTimer?: ReturnType<typeof setTimeout>
  private pingTimer?: ReturnType<typeof setInterval>
  private lastPong = 0
  private readonly phones = new Map<number, Phone>()

  constructor(private readonly o: RelayOptions) {}

  start(): void {
    this.stopped = false
    this.connect()
  }

  stop(): void {
    this.stopped = true
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.drop()
    this.ws?.terminate()
    this.ws = undefined
  }

  private set(state: RelayState): void {
    if (this.state === state) return
    this.state = state
    this.o.onState()
  }

  private connect(): void {
    if (this.stopped) return
    this.set('connecting')
    const url = new URL(`${this.o.url.replace(/\/+$/, '')}/pc/${this.o.room}`)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${this.o.token}`, 'X-Krillspace': RELAY_PROTO }, maxPayload: 1024 * 1024, handshakeTimeout: 15_000 })
    this.ws = ws
    let denied = false
    ws.on('unexpected-response', (_req, res) => {
      denied = res.statusCode === 401
      this.o.log.warn(denied ? 'mobile.relay.denied' : 'mobile.relay.failed', { code: denied ? 'MOBILE-0010' : 'MOBILE-0009', status: res.statusCode })
      res.resume()
      ws.terminate()
    })
    ws.on('open', () => {
      this.retry = RETRY_MIN
      this.lastPong = Date.now()
      this.pingTimer = setInterval(() => {
        if (Date.now() - this.lastPong > DEAD_MS) return void ws.terminate()
        ws.send('ping')
      }, PING_MS)
      this.pingTimer.unref?.()
      this.o.log.info('mobile.relay.online', {})
      this.set('online')
    })
    ws.on('message', (d, binary) => {
      if (this.ws !== ws) return
      this.lastPong = Date.now()
      try {
        if (binary) this.fromRelay(new Uint8Array(d as Buffer))
        else this.control(String(d))
      } catch (e) {
        this.o.log.warn('mobile.relay.failed', { code: 'MOBILE-0009', stage: 'message', cause: describeCause(e) })
      }
    })
    ws.on('error', (e) => {
      if (!denied) this.o.log.warn('mobile.relay.failed', { code: 'MOBILE-0009', cause: describeCause(e) })
    })
    ws.on('close', () => {
      if (this.ws !== ws) return
      if (this.pingTimer) clearInterval(this.pingTimer)
      this.ws = undefined
      this.drop()
      if (this.stopped) return
      // 토큰이 틀리면 설정을 고칠 때까지 다시 붙지 않는다
      if (denied) return this.set('denied')
      this.set('offline')
      this.retryTimer = setTimeout(() => this.connect(), this.retry)
      this.retryTimer.unref?.()
      this.retry = Math.min(RETRY_MAX, this.retry * 2)
    })
  }

  /** 길이 끊기면 그 길로 붙은 폰들도 끊긴 것 */
  private drop(): void {
    for (const p of [...this.phones.values()]) p.closed()
    this.phones.clear()
  }

  private control(text: string): void {
    if (text === 'pong') return
    const m = JSON.parse(text) as { t?: unknown; s?: unknown; id?: unknown; path?: unknown; gz?: unknown }
    if (m.t === 'open' && typeof m.s === 'number') {
      const sid = m.s
      if (this.o.host.busy()) return this.send(JSON.stringify({ t: 'close', s: sid, code: 4029 }))
      const p = new Phone(this, sid)
      this.phones.set(sid, p)
      this.o.host.accept(p)
    } else if (m.t === 'close' && typeof m.s === 'number') {
      this.phones.get(m.s)?.closed()
      this.phones.delete(m.s)
    } else if (m.t === 'get' && typeof m.id === 'number' && typeof m.path === 'string') {
      const r = this.o.host.asset(m.path.split('?')[0], m.gz === true)
      this.send(JSON.stringify({ t: 'res', id: m.id, status: r.status, headers: r.headers }))
      const body = new Uint8Array(r.body)
      for (let i = 0; i === 0 || i < body.length; i += MOBILE_PIECE) {
        const last = i + MOBILE_PIECE >= body.length
        this.send(frame(last ? Kind.BodyEnd : Kind.Body, m.id, body.subarray(i, i + MOBILE_PIECE)))
      }
    }
  }

  private fromRelay(data: Uint8Array): void {
    const f = unframe(data)
    if (!f) return
    const p = this.phones.get(f.id)
    if (!p) return
    if (f.kind === Kind.Text) p.received(dec.decode(f.payload))
    else if (f.kind === Kind.Binary) p.received(f.payload.slice())
  }

  /** @internal Phone이 쓴다 */
  send(data: string | Uint8Array): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(data)
  }

  /** @internal */
  forget(sid: number): void {
    this.phones.delete(sid)
  }
}

/** 중계를 거친 폰 연결 하나 */
class Phone implements PhoneSock {
  private shut = false
  private readonly onMsg: ((d: string | Uint8Array) => void)[] = []
  private readonly onEnd: (() => void)[] = []
  constructor(
    private readonly link: RelayLink,
    private readonly sid: number,
  ) {}

  get open(): boolean {
    return !this.shut
  }
  sendText(text: string): void {
    if (!this.shut) this.link.send(frame(Kind.Text, this.sid, enc.encode(text)))
  }
  sendBinary(piece: Uint8Array): void {
    if (!this.shut) this.link.send(frame(Kind.Binary, this.sid, piece))
  }
  close(code: number): void {
    if (this.shut) return
    this.link.send(JSON.stringify({ t: 'close', s: this.sid, code: code >= 4000 && code < 5000 ? code : 4008 }))
    this.link.forget(this.sid)
    this.closed()
  }
  terminate(): void {
    this.close(4000)
  }
  onMessage(fn: (data: string | Uint8Array) => void): void {
    this.onMsg.push(fn)
  }
  onClose(fn: () => void): void {
    this.onEnd.push(fn)
  }
  received(d: string | Uint8Array): void {
    if (!this.shut) for (const fn of this.onMsg) fn(d)
  }
  closed(): void {
    if (this.shut) return
    this.shut = true
    for (const fn of this.onEnd) fn()
  }
}
