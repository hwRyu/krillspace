// 시그널링 메시지: WebRTC 연결을 맺기 전에 두 기기가 주고받는 연결 정보(SDP)와, 지금 켜져 있다는 알림.
//
// 허브(사설 시그널 서버)나 공유 폴더를 거치므로 그 통로를 믿지 않는다.
//   1. 본문을 보내는 기기의 키로 서명한다(태그 'sig'). 봉투 [본문, 서명]
//   2. 봉투를 워크스페이스 키(그 세대)에서 나온 시그널 키로 잠근다. 잠근 것은 워크스페이스 ID에 묶는다
//   겉: CBOR {e 키 세대, c 암호문}
// 그래서 통로는 누가 누구에게 무엇을 보냈는지 모르고, 멤버가 아닌 기기는 연결 정보를 읽지도 만들지도 못한다.
// 받는 쪽은 보낸 기기가 지금 멤버인지(sync/rtc.ts), 받는 기기가 자기인지, 시각이 너무 오래되지 않았는지를 본다.
//
// 본문 {v 1, w 워크스페이스 ID, f 보내는 기기 키(32), to 받는 기기 키(32, here에는 없음), s 시도 ID(8), k 종류, sdp, at 보낸 시각(ms)}
//   offer   연결 제안. 연결 후보를 모두 담은 SDP(후보를 따로 보내지 않는다: 느린 통로인 공유 폴더에서도 한 번씩만 오가게)
//   answer  답. 같은 s
//   here    켜져 있다는 알림(공유 폴더). 받은 기기는 그 기기에게만 제안한다
// 종류는 더하기만 한다. 모르는 종류는 버린다.

import { AppError } from '../../shared/codes'
import { derive, openWith, sealWith, type Signer } from './crypto'
import { FORMAT_VERSION, fromCbor, isBytes, isUint, open, readBody, seal, toCbor, verifySeal } from './wire'

export const MAX_SDP = 16 * 1024
export const MAX_SIGNAL_BYTES = 24 * 1024

export type SignalKind = 'offer' | 'answer' | 'here'

export interface Signal {
  ws: Uint8Array
  from: Uint8Array
  to?: Uint8Array
  sid: Uint8Array
  k: SignalKind
  sdp?: string
  at: number
}

/** 워크스페이스 키에서 시그널 키를 만든다 */
export const signalKeyOf = (wsKey: Uint8Array): Uint8Array => derive(wsKey, 'signal')

const bad = (reason: string): never => {
  throw new AppError('NET-0022', { reason })
}

export function sealSignal(signer: Signer, key: Uint8Array, epoch: number, s: Signal): Uint8Array {
  const body: Record<string, unknown> = { v: FORMAT_VERSION, w: s.ws, f: s.from, s: s.sid, k: s.k, at: s.at }
  if (s.to) body.to = s.to
  if (s.sdp !== undefined) body.sdp = s.sdp
  const env = seal('sig', body, signer).raw
  return toCbor({ e: epoch, c: sealWith(key, 'signal', env, s.ws) })
}

/** 겉을 읽어 키 세대를 본다. 모양이 틀리면 NET-0022 */
export function signalEpoch(raw: Uint8Array): number {
  if (raw.length > MAX_SIGNAL_BYTES) bad('size')
  let v: unknown
  try {
    v = fromCbor(raw)
  } catch {
    bad('shape')
  }
  const o = v as Record<string, unknown>
  if (typeof o !== 'object' || o === null || !isUint(o.e) || o.e < 1 || !isBytes(o.c)) bad('shape')
  return o.e as number
}

/** 풀고 서명을 확인한다. 키가 맞지 않거나 서명이 틀리면 NET-0022 */
export function openSignal(raw: Uint8Array, key: Uint8Array, ws: Uint8Array): Signal {
  signalEpoch(raw)
  const o = fromCbor(raw) as { c: Uint8Array }
  const env = openWith(key, 'signal', o.c, ws)
  if (!env) bad('seal')
  const sealed = (() => {
    try {
      return open(env!, 'NET-0022', MAX_SIGNAL_BYTES)
    } catch {
      return bad('shape')
    }
  })()
  const b = (() => {
    try {
      return readBody(sealed.body, 'NET-0022')
    } catch {
      return bad('shape')
    }
  })()
  if (b.v !== FORMAT_VERSION || !isBytes(b.w, 16) || !isBytes(b.f, 32) || !isBytes(b.s, 8) || !isUint(b.at)) bad('shape')
  if (b.k !== 'offer' && b.k !== 'answer' && b.k !== 'here') bad('kind')
  if (b.k !== 'here' && (!isBytes(b.to, 32) || typeof b.sdp !== 'string' || b.sdp.length === 0 || b.sdp.length > MAX_SDP)) bad('shape')
  if (Buffer.compare(Buffer.from(b.w as Uint8Array), Buffer.from(ws)) !== 0) bad('ws')
  if (!verifySeal('sig', sealed, b.f as Uint8Array)) bad('sig')
  return { ws: b.w as Uint8Array, from: b.f as Uint8Array, to: b.to as Uint8Array | undefined, sid: b.s as Uint8Array, k: b.k as SignalKind, sdp: b.sdp as string | undefined, at: b.at as number }
}
