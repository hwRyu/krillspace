// 시그널 허브의 클라이언트. 허브 하나에 WebSocket 하나를 열어 두고, 워크스페이스마다 방에 들어간다(src/hub/server.ts의 메시지, JSON).
// 허브가 보낸 것은 믿지 않는다: 모양이 틀리면 연결을 끊고 다시 걸며, 받은 내용(d)은 sync/rtc.ts가 풀고 서명을 확인한다.
// 끊기면 늘려 가며 다시 연결하고(2초 → 60초), 다시 연결하면 들어 있던 방에 다시 들어간다.
// 허브의 주소와 토큰은 로그에 넣지 않는다(설정 목록에서 몇 번째인지만).

import WebSocket from 'ws'
import { AppError } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'

const VERSION = 1
const MAX_MESSAGE = 48 * 1024
const BACKOFF_MIN_MS = 2000
const BACKOFF_MAX_MS = 60_000
const OPEN_TIMEOUT_MS = 10_000

export interface HubRoom {
  /** 방의 기기 표가 바뀌었다(이 기기 것도 들어 있다) */
  peers(tags: string[]): void
  /** 받은 내용 */
  message(from: string, d: Uint8Array): void
}

export type HubState = 'connecting' | 'open' | 'closed'

const hx = (b: Uint8Array) => Buffer.from(b).toString('hex')
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const B64 = /^[A-Za-z0-9+/]*={0,2}$/
/** base64 값을 바이트로. 모양이 틀리거나 길이가 n이 아니면 undefined */
const unb64 = (v: unknown, n?: number): Uint8Array | undefined => {
  if (typeof v !== 'string' || v.length % 4 !== 0 || !B64.test(v)) return undefined
  const b = new Uint8Array(Buffer.from(v, 'base64'))
  return n === undefined || b.length === n ? b : undefined
}

export class HubClient {
  state: HubState = 'connecting'
  lastError?: AppError
  private ws?: WebSocket
  private readonly rooms = new Map<string, { me: string; h: HubRoom }>()
  private backoff = BACKOFF_MIN_MS
  private timer?: ReturnType<typeof setTimeout>
  private stopped = false

  constructor(
    readonly url: string,
    private readonly token: string | undefined,
    /** 설정 목록에서 몇 번째 허브인가(로그용) */
    readonly index: number,
    private readonly log: ModuleLogger,
    private readonly changed: () => void,
  ) {
    this.connect()
  }

  join(room: Uint8Array, me: Uint8Array, h: HubRoom): void {
    const r = hx(room)
    this.rooms.set(r, { me: hx(me), h })
    if (this.state === 'open') this.send({ t: 'join', r: b64(room), me: b64(me) })
  }

  leave(room: Uint8Array): void {
    if (!this.rooms.delete(hx(room))) return
    if (this.state === 'open') this.send({ t: 'leave', r: b64(room) })
  }

  has(room: Uint8Array): boolean {
    return this.rooms.has(hx(room))
  }

  /** 방의 기기 하나에게 보낸다. 열려 있지 않으면 false */
  to(room: Uint8Array, tag: string, d: Uint8Array): boolean {
    if (this.state !== 'open') return false
    return this.send({ t: 'to', r: b64(room), to: Buffer.from(tag, 'hex').toString('base64'), d: b64(d) })
  }

  close(): void {
    this.stopped = true
    clearTimeout(this.timer)
    this.state = 'closed'
    this.ws?.terminate()
  }

  private send(m: Record<string, unknown>): boolean {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return false
    const b = JSON.stringify(m)
    if (b.length > MAX_MESSAGE) return false
    ws.send(b)
    return true
  }

  private connect() {
    if (this.stopped) return
    this.state = 'connecting'
    let ws: WebSocket
    try {
      ws = new WebSocket(this.url, { maxPayload: MAX_MESSAGE, handshakeTimeout: OPEN_TIMEOUT_MS, perMessageDeflate: false })
    } catch (e) {
      return this.fail(new AppError('NET-0021', { reason: 'connect', hub: this.index }, e))
    }
    this.ws = ws
    let ok = false
    ws.on('open', () => this.send({ t: 'hi', v: VERSION, ...(this.token ? { tok: this.token } : {}) }))
    ws.on('message', (data, binary) => {
      let m: Record<string, unknown>
      try {
        if (binary) throw new Error('binary')
        m = JSON.parse((data instanceof Buffer ? data : Buffer.concat(data as Buffer[])).toString('utf8')) as Record<string, unknown>
        if (typeof m !== 'object' || m === null || Array.isArray(m)) throw new Error('shape')
      } catch {
        return this.fail(new AppError('NET-0021', { reason: 'proto', hub: this.index }))
      }
      if (m.t === 'ok' && !ok) {
        ok = true
        this.state = 'open'
        this.backoff = BACKOFF_MIN_MS
        this.lastError = undefined
        this.log.info('hub.connected', { hub: this.index, rooms: this.rooms.size })
        for (const [r, x] of this.rooms) this.send({ t: 'join', r: Buffer.from(r, 'hex').toString('base64'), me: Buffer.from(x.me, 'hex').toString('base64') })
        this.changed()
        return
      }
      if (m.t === 'no') return this.fail(new AppError('NET-0021', { reason: m.why === 'auth' ? 'auth' : 'proto', hub: this.index }))
      if (!ok) return this.fail(new AppError('NET-0021', { reason: 'proto', hub: this.index }))
      if (m.t === 'peers') {
        const r = unb64(m.r, 16)
        const tags = Array.isArray(m.tags) ? m.tags.map((t) => unb64(t, 16)) : undefined
        if (!r || !tags || tags.some((t) => !t)) return this.fail(new AppError('NET-0021', { reason: 'proto', hub: this.index }))
        this.rooms.get(hx(r))?.h.peers((tags as Uint8Array[]).map(hx))
        return
      }
      if (m.t === 'from') {
        const r = unb64(m.r, 16)
        const from = unb64(m.from, 16)
        const d = unb64(m.d)
        if (!r || !from || !d) return this.fail(new AppError('NET-0021', { reason: 'proto', hub: this.index }))
        this.rooms.get(hx(r))?.h.message(hx(from), d)
      }
      // 모르는 메시지는 건너뛴다(허브가 더 새 버전일 수 있다)
    })
    ws.on('unexpected-response', (_req, res) => this.fail(new AppError('NET-0021', { reason: 'connect', status: res.statusCode, hub: this.index })))
    ws.on('error', (e) => this.fail(new AppError('NET-0021', { reason: ok ? 'closed' : 'connect', hub: this.index }, e)))
    ws.on('close', () => this.fail(new AppError('NET-0021', { reason: 'closed', hub: this.index })))
  }

  private fail(err: AppError) {
    if (this.stopped || this.state === 'closed' && this.timer) return
    const was = this.state
    this.state = 'closed'
    this.ws?.removeAllListeners()
    this.ws?.on('error', () => {})
    this.ws?.terminate()
    this.ws = undefined
    if (this.lastError?.code !== err.code || this.lastError.context.reason !== err.context.reason || was === 'open')
      this.log.warn('hub.failed', { code: err.code, ...err.context, cause: undefined })
    this.lastError = err
    for (const x of this.rooms.values()) x.h.peers([])
    this.changed()
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.connect()
    }, this.backoff)
    this.timer.unref?.()
    this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX_MS)
  }
}
