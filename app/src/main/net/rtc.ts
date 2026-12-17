// WebRTC 연결: node-datachannel(libdatachannel)의 데이터 채널 하나 위에 세션 메시지(sync/session.ts)를 싣는다.
//
// 연결 정보(SDP)는 시그널링(허브, 공유 폴더)으로 한 번씩만 오간다: 제안하는 쪽이 연결 후보를 다 모은 뒤 제안을 보내고,
// 받는 쪽도 다 모은 뒤 답을 보낸다(후보를 따로 보내지 않는다).
//
// 연결의 암호화는 DTLS다. 인증서는 연결마다 새로 만든 자체 서명이고, libdatachannel이 상대의 인증서를 SDP의 지문(a=fingerprint)과 견준다.
// 그래서 Link.binding을 양쪽 지문에서 만들고(제안한 쪽 것이 먼저), 양쪽이 그 값에 기기 키로 서명한다(session.ts의 hello).
// 시그널링 통로가 SDP를 바꿔치면 양쪽의 값이 달라 서명이 맞지 않는다. TLS 연결의 내보내기 값과 같은 역할이다.
//
// 메시지 하나 = CBOR. 데이터 채널 메시지의 한도(256 KiB)보다 큰 것은 조각으로 나눈다: 조각 = 표시(1바이트, 1이면 마지막) + 바이트.

import { createRequire } from 'node:module'
import { AppError } from '../../shared/codes'
import { concat, sha256 } from '../format/crypto'
import type { IceServer } from '../format/netconf'
import { fromCbor, toCbor } from '../format/wire'
import type { NetLink } from './tls'
import { MAX_FRAME_BYTES } from './tls'

/** 조각 하나의 크기 */
const PIECE = 60 * 1024
/** 연결 후보를 모으는 시간 한도. 넘으면 모은 것까지로 보낸다 */
export const GATHER_MS = 5000
/** 지문이 없는 SDP는 받지 않는다 */
const FINGERPRINT = /^a=fingerprint:(\S+) ([0-9A-Fa-f:]+)\s*$/m

// node-datachannel에서 쓰는 것만 적는다(라이브러리의 타입을 메인 전체에 끌어오지 않는다)
interface DC {
  sendMessageBinary(b: Uint8Array): boolean
  close(): void
  isOpen(): boolean
  onOpen(cb: () => void): void
  onClosed(cb: () => void): void
  onError(cb: (e: string) => void): void
  onMessage(cb: (m: string | Buffer | ArrayBuffer) => void): void
}
interface PC {
  close(): void
  createDataChannel(label: string): DC
  setRemoteDescription(sdp: string, type: 'offer' | 'answer'): void
  localDescription(): { type: string; sdp: string } | null
  gatheringState(): string
  state(): string
  onGatheringStateChange(cb: (s: string) => void): void
  onStateChange(cb: (s: string) => void): void
  onDataChannel(cb: (dc: DC) => void): void
  getSelectedCandidatePair(): { local: { type: string }; remote: { type: string } } | null
}
export interface RtcLib {
  PeerConnection: new (name: string, config: { iceServers: IceServer[]; maxMessageSize?: number; enableIceTcp?: boolean; bindAddress?: string }) => PC
  cleanup?(): void
}

/** 아직 닫지 않은 연결. 앱을 끌 때 남은 것을 바로 닫는다 */
const livePcs = new Set<PC>()

function closePc(pc: PC, dc?: DC) {
  livePcs.delete(pc)
  try {
    dc?.close()
  } catch {
    // 이미 닫힌 채널: 더 할 것이 없다
  }
  try {
    pc.close()
  } catch {
    // 이미 닫힌 연결
  }
}

/**
 * 남은 연결을 기다리지 않고 모두 닫는다(앱을 끌 때 라이브러리의 cleanup 앞에서).
 * 열린 채로 앱이 끝나면 node-datachannel의 정리 코드가 잠금을 기다리며 멈춰 앱이 끝나지 않는다
 */
export function closeAllRtc(): number {
  const n = livePcs.size
  for (const pc of [...livePcs]) closePc(pc)
  return n
}

/** 라이브러리를 불러온다. 이 기기에 맞는 네이티브 파일이 없으면 NET-0019 */
export async function loadRtc(): Promise<RtcLib> {
  try {
    // import()가 아니라 require로 부른다(메인 프로세스의 import()는 가끔 끝나지 않는다. term/pty.ts와 같은 까닭)
    const m = createRequire(__filename)('node-datachannel') as RtcLib & { default?: RtcLib }
    const lib = m.PeerConnection ? m : m.default
    if (!lib?.PeerConnection) throw new Error('no PeerConnection')
    return lib
  } catch (e) {
    throw new AppError('NET-0019', { platform: process.platform, arch: process.arch }, e)
  }
}

const fingerprintOf = (sdp: string): string | undefined => {
  const m = FINGERPRINT.exec(sdp)
  return m ? `${m[1].toLowerCase()} ${m[2].toUpperCase()}` : undefined
}

/** 두 지문에서 연결에만 있는 값을 만든다. 제안한 쪽의 지문이 먼저다 */
export function rtcBinding(offerSdp: string, answerSdp: string): Uint8Array | undefined {
  const a = fingerprintOf(offerSdp)
  const b = fingerprintOf(answerSdp)
  if (!a || !b) return undefined
  return sha256(new TextEncoder().encode('krillspace/1/rtc-binding\0'), concat(new TextEncoder().encode(a), new Uint8Array([0]), new TextEncoder().encode(b)))
}

let counter = 0

export class RtcLink implements NetLink {
  readonly id: string
  onMessage: (msg: unknown) => void = () => {}
  onClose: (err?: AppError) => void = () => {}
  private parts: Buffer[] = []
  private size = 0
  private closed = false

  constructor(
    private readonly pc: PC,
    private readonly dc: DC,
    readonly initiator: boolean,
    readonly binding: Uint8Array,
    readonly via: string,
    /** 상대를 가리키는 값(잦은 실패를 막는 데 쓴다) */
    readonly remote: string,
  ) {
    this.id = `${initiator ? 'r' : 'q'}${(++counter).toString(36)}`
    dc.onMessage((m) => this.onPiece(m))
    dc.onClosed(() => this.finish())
    dc.onError(() => this.finish())
    pc.onStateChange((s) => {
      if (s === 'failed' || s === 'closed' || s === 'disconnected') this.finish()
    })
  }

  /** 고른 길이 TURN 중계인가(진단용) */
  relayed(): boolean {
    try {
      const p = this.pc.getSelectedCandidatePair()
      return p?.local.type === 'relay' || p?.remote.type === 'relay'
    } catch {
      return false
    }
  }

  private onPiece(m: string | Buffer | ArrayBuffer) {
    if (this.closed) return
    if (typeof m === 'string') return this.finish(new AppError('NET-0005', { reason: 'text', bytes: m.length }))
    const b = Buffer.isBuffer(m) ? m : Buffer.from(m)
    if (b.length < 1) return this.finish(new AppError('NET-0005', { reason: 'piece', bytes: 0 }))
    this.size += b.length - 1
    if (this.size > MAX_FRAME_BYTES) return this.finish(new AppError('NET-0004', { bytes: this.size }))
    this.parts.push(b.subarray(1))
    if (b[0] !== 1) return
    const body = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts)
    this.parts = []
    this.size = 0
    let msg: unknown
    try {
      msg = fromCbor(body)
    } catch {
      return this.finish(new AppError('NET-0005', { reason: 'cbor', bytes: body.length }))
    }
    this.onMessage(msg)
  }

  send(msg: Record<string, unknown>): void {
    if (this.closed || !this.dc.isOpen()) return
    const body = toCbor(msg)
    try {
      for (let at = 0; at < body.length || at === 0; at += PIECE) {
        const end = Math.min(at + PIECE, body.length)
        const piece = Buffer.allocUnsafe(1 + end - at)
        piece[0] = end >= body.length ? 1 : 0
        piece.set(body.subarray(at, end), 1)
        this.dc.sendMessageBinary(piece)
        if (end >= body.length) break
      }
    } catch {
      this.finish(new AppError('NET-0020', { reason: 'error' }))
    }
  }

  /** 보내던 것을 마저 보내고 닫는다 */
  close(): void {
    if (this.closed) return
    this.closed = true
    setTimeout(() => this.shut(), 1000).unref?.()
  }

  private shut() {
    closePc(this.pc, this.dc)
  }

  private finish(err?: AppError) {
    if (this.closed) return
    this.closed = true
    this.shut()
    this.onClose(err)
  }
}

/** 연결 하나를 맺는 시도. 제안하는 쪽과 받는 쪽이 같은 모양을 쓴다 */
export interface RtcAttempt {
  /** 보낼 SDP(제안이나 답). 후보를 다 모은 뒤에 나온다 */
  sdp: Promise<string>
  /** 연결이 열렸다. timeoutMs 안에 열리지 않으면 NET-0020 */
  link: Promise<RtcLink>
  /** 제안한 쪽: 받은 답을 넣는다 */
  accept(answerSdp: string): void
  cancel(): void
}

export interface AttemptOptions {
  ice: IceServer[]
  /** 연결 후보를 이 주소에서만 모은다(시험용) */
  bindAddress?: string
  via: string
  remote: string
  timeoutMs: number
  /**
   * 참이면 연결을 만들지 않고 실패한다(앱을 끄는 중).
   * 라이브러리의 cleanup 뒤에 만든 연결은 정리되지 않은 채 남아 앱이 끝나지 않는다. 라이브러리를 기다리던 시도가 늦게 올 수 있다
   */
  stopped?(): boolean
}

function gathered(pc: PC): Promise<string> {
  return new Promise((resolve, reject) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      const d = pc.localDescription()
      if (!d?.sdp || !fingerprintOf(d.sdp)) reject(new AppError('NET-0020', { reason: 'gather' }))
      else resolve(d.sdp)
    }
    const timer = setTimeout(finish, GATHER_MS)
    timer.unref?.()
    pc.onGatheringStateChange((s) => s === 'complete' && finish())
    if (pc.gatheringState() === 'complete') finish()
  })
}

function attempt(lib: RtcLib, o: AttemptOptions, offerSdp?: string): RtcAttempt {
  if (o.stopped?.()) {
    const closed = Promise.reject(new AppError('NET-0020', { reason: 'closed' }))
    closed.catch(() => {})
    return { sdp: closed as Promise<string>, link: closed as Promise<RtcLink>, accept: () => {}, cancel: () => {} }
  }
  const initiator = offerSdp === undefined
  const pc = new lib.PeerConnection('krillspace', { iceServers: o.ice, maxMessageSize: 256 * 1024, enableIceTcp: o.ice.some((s) => s.relayType === 'TurnTcp'), ...(o.bindAddress ? { bindAddress: o.bindAddress } : {}) })
  livePcs.add(pc)
  let answer: string | undefined
  let settled = false
  let fail: (e: AppError) => void = () => {}
  let open: (l: RtcLink) => void = () => {}
  const link = new Promise<RtcLink>((res, rej) => {
    open = res
    fail = rej
  })
  link.catch(() => {}) // 부른 쪽이 기다리지 않아도 처리되지 않은 거부가 되지 않게
  const timer = setTimeout(() => end(new AppError('NET-0020', { reason: 'timeout' })), o.timeoutMs)
  timer.unref?.()
  const end = (e?: AppError, l?: RtcLink) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    if (l) return open(l)
    closePc(pc)
    fail(e ?? new AppError('NET-0020', { reason: 'closed' }))
  }
  pc.onStateChange((s) => {
    if (s === 'failed') end(new AppError('NET-0020', { reason: 'failed' }))
    else if (s === 'closed') end(new AppError('NET-0020', { reason: 'closed' }))
  })
  const ready = (dc: DC, local: string) => {
    let made = false
    const opened = () => {
      // 받는 쪽은 넘겨받을 때 이미 열려 있는데도 열림 알림이 한 번 더 온다. 연결은 하나만 만든다(둘째가 첫째의 콜백을 덮어쓴다)
      if (made || settled) return
      made = true
      const remoteSdp = initiator ? answer : offerSdp
      const binding = remoteSdp && (initiator ? rtcBinding(local, remoteSdp) : rtcBinding(remoteSdp, local))
      if (!binding) return end(new AppError('NET-0020', { reason: 'gather' }))
      end(undefined, new RtcLink(pc, dc, initiator, binding, o.via, o.remote))
    }
    dc.onOpen(opened)
    dc.onClosed(() => end())
    // 받는 쪽의 채널은 넘겨받을 때 이미 열려 있을 수 있다
    if (dc.isOpen()) opened()
  }
  let sdp: Promise<string>
  try {
    if (initiator) {
      const dc = pc.createDataChannel('krillspace')
      sdp = gathered(pc)
      sdp.then((local) => ready(dc, local), (e) => end(e))
    } else {
      let dcIn: DC | undefined
      let local: string | undefined
      pc.onDataChannel((dc) => {
        dcIn = dc
        if (local) ready(dc, local)
      })
      pc.setRemoteDescription(offerSdp, 'offer')
      sdp = gathered(pc)
      sdp.then(
        (l) => {
          local = l
          if (dcIn) ready(dcIn, l)
        },
        (e) => end(e),
      )
    }
  } catch (e) {
    sdp = Promise.reject(new AppError('NET-0020', { reason: 'error' }, e))
    end(new AppError('NET-0020', { reason: 'error' }, e))
  }
  sdp.catch(() => {})
  return {
    sdp,
    link,
    accept(a: string) {
      if (!initiator || settled || answer !== undefined) return
      if (!fingerprintOf(a)) return end(new AppError('NET-0020', { reason: 'gather' }))
      answer = a
      try {
        pc.setRemoteDescription(a, 'answer')
      } catch (e) {
        end(new AppError('NET-0020', { reason: 'error' }, e))
      }
    },
    cancel: () => end(new AppError('NET-0020', { reason: 'closed' })),
  }
}

/** 연결을 제안한다 */
export const offerRtc = (lib: RtcLib, o: AttemptOptions): RtcAttempt => attempt(lib, o)
/** 받은 제안에 답한다 */
export const answerRtc = (lib: RtcLib, o: AttemptOptions, offerSdp: string): RtcAttempt => attempt(lib, o, offerSdp)
