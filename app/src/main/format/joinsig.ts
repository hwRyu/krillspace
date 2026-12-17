// 참여용 시그널: 초대 코드와 그룹 암호로 막 참여해 워크스페이스 키가 아직 없는 기기가, 시그널 서버를 거쳐 멤버와 WebRTC 연결을 맺을 때 쓴다.
//
// 워크스페이스 키가 없으니 보통 시그널(signal.ts)을 읽지도 만들지도 못한다. 대신 그룹 암호에서 나온 가입 키의 키 교환용 공개 키(x)를 쓴다.
// 멤버는 관리 기록에서 x를 알고, 참여하는 기기는 그룹 암호로 그 개인 키를 만든다(admissionSecrets의 boxSeed).
//   knock   참여하는 기기 → 방의 모르는 표. 가입 키 이름(g)과 임의의 시도 ID만 담는다. 잠그지도 서명하지도 않는다
//           (둘이 함께 아는 키가 아직 없고, 기기 키를 시그널 서버에 보이지 않으려고)
//   offer   멤버 → knock을 보낸 표. x 앞으로 잠근다(sealTo). 그룹 암호를 아는 기기만 연다. 받는 표(tt)와 답을 잠글 키(r, 32바이트 임의)를 담는다
//   answer  참여하는 기기 → 멤버. offer에 든 키 r로 잠근다. 여기서 처음 참여하는 기기의 키(f)가 나온다. 멤버는 그 키의 표가 knock을 보낸 표인지 본다
// offer와 answer는 보내는 기기의 키로 서명한다(태그 'jsig'). 연결이 열린 뒤의 확인(가입 확인 서명, 관리 기록)은 직접 연결과 같다(session.ts).
// 그래서 시그널 서버는 워크스페이스의 방과 표, 가입 키 이름만 보고, 기기 키와 연결 정보(SDP)는 보지 못한다.
//
// 본문 {v 1, k 종류, w 워크스페이스 ID, f 보내는 기기 키(32), s 시도 ID(8), sdp, at 보낸 시각(ms), offer는 tt 받는 표(16)와 r, answer는 to 받는 기기 키(32)}
// 겉 CBOR {j 종류, g, s}(knock), {j, c 잠근 봉투}(offer), {j, s 시도 ID, c 잠근 봉투}(answer)
// 종류는 더하기만 한다. 겉에 j가 없으면 보통 시그널이다.

import { AppError } from '../../shared/codes'
import { openFrom, openWith, sealTo, sealWith, type Box, type Signer } from './crypto'
import { MAX_SDP, MAX_SIGNAL_BYTES } from './signal'
import { FORMAT_VERSION, fromCbor, isBytes, isUint, open, readBody, seal, toCbor, verifySeal } from './wire'

export type JoinKind = 'knock' | 'offer' | 'answer'

export interface Knock {
  /** 가입 키 이름(folder.ts의 gateIdOf). 멤버는 지금의 그룹 암호에 맞는 것에만 답한다 */
  g: Uint8Array
  sid: Uint8Array
}

export interface JoinOffer {
  ws: Uint8Array
  from: Uint8Array
  /** 받는 쪽의 시그널 서버 표(knock을 보낸 표) */
  tag: Uint8Array
  sid: Uint8Array
  sdp: string
  /** 답을 잠글 키 */
  r: Uint8Array
  at: number
}

export interface JoinAnswer {
  ws: Uint8Array
  from: Uint8Array
  to: Uint8Array
  sid: Uint8Array
  sdp: string
  at: number
}

const bad = (reason: string): never => {
  throw new AppError('NET-0022', { reason })
}

const enc = new TextEncoder()
const answerAad = (ws: Uint8Array, sid: Uint8Array) => new Uint8Array([...enc.encode('krillspace/1/join-answer\0'), ...ws, ...sid])

function outer(raw: Uint8Array): Record<string, unknown> {
  if (raw.length > MAX_SIGNAL_BYTES) bad('size')
  let v: unknown
  try {
    v = fromCbor(raw)
  } catch {
    return bad('shape')
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v) || v instanceof Uint8Array) bad('shape')
  return v as Record<string, unknown>
}

/** 참여용 시그널이면 그 종류. 보통 시그널이면 undefined. 겉 모양이 틀리면 NET-0022 */
export function joinKind(raw: Uint8Array): JoinKind | undefined {
  const o = outer(raw)
  if (o.j === undefined) return undefined
  if (o.j !== 'knock' && o.j !== 'offer' && o.j !== 'answer') bad('kind')
  return o.j as JoinKind
}

function envelope(k: JoinKind, b: Record<string, unknown>, signer: Signer): Uint8Array {
  return seal('jsig', { v: FORMAT_VERSION, k, ...b }, signer).raw
}

/** 봉투를 열고 서명과 공통 칸을 확인한다 */
function readEnvelope(env: Uint8Array, k: JoinKind, ws: Uint8Array): Record<string, unknown> {
  const sealed = (() => {
    try {
      return open(env, 'NET-0022', MAX_SIGNAL_BYTES)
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
  if (b.v !== FORMAT_VERSION || b.k !== k || !isBytes(b.w, 16) || !isBytes(b.f, 32) || !isBytes(b.s, 8) || !isUint(b.at)) bad('shape')
  if (typeof b.sdp !== 'string' || b.sdp.length === 0 || b.sdp.length > MAX_SDP) bad('shape')
  if (k === 'offer' ? !isBytes(b.tt, 16) || !isBytes(b.r, 32) : !isBytes(b.to, 32)) bad('shape')
  if (Buffer.compare(Buffer.from(b.w as Uint8Array), Buffer.from(ws)) !== 0) bad('ws')
  if (!verifySeal('jsig', sealed, b.f as Uint8Array)) bad('sig')
  return b
}

export function makeKnock(k: Knock): Uint8Array {
  return toCbor({ j: 'knock', g: k.g, s: k.sid })
}

export function readKnock(raw: Uint8Array): Knock {
  const o = outer(raw)
  if (o.j !== 'knock' || !isBytes(o.g, 8) || !isBytes(o.s, 8)) bad('shape')
  return { g: o.g as Uint8Array, sid: o.s as Uint8Array }
}

/** 멤버가 가입 키의 키 교환용 공개 키(x) 앞으로 잠근다 */
export function sealJoinOffer(signer: Signer, x: Uint8Array, o: JoinOffer): Uint8Array {
  if (o.r.length !== 32) throw new RangeError('join offer key')
  const env = envelope('offer', { w: o.ws, f: o.from, tt: o.tag, s: o.sid, sdp: o.sdp, r: o.r, at: o.at }, signer)
  return toCbor({ j: 'offer', c: sealTo(x, 'join-offer', env, o.ws) })
}

/** 그룹 암호에서 만든 키로 연다. 다른 암호의 것이면 NET-0022 seal */
export function openJoinOffer(raw: Uint8Array, box: Box, ws: Uint8Array): JoinOffer {
  const o = outer(raw)
  if (o.j !== 'offer' || !isBytes(o.c)) bad('shape')
  const env = openFrom(box, 'join-offer', o.c as Uint8Array, ws)
  if (!env) bad('seal')
  const b = readEnvelope(env!, 'offer', ws)
  return { ws: b.w as Uint8Array, from: b.f as Uint8Array, tag: b.tt as Uint8Array, sid: b.s as Uint8Array, sdp: b.sdp as string, r: b.r as Uint8Array, at: b.at as number }
}

/** 참여하는 기기가 offer에 든 키(r)로 잠근다 */
export function sealJoinAnswer(signer: Signer, r: Uint8Array, a: JoinAnswer): Uint8Array {
  const env = envelope('answer', { w: a.ws, f: a.from, to: a.to, s: a.sid, sdp: a.sdp, at: a.at }, signer)
  return toCbor({ j: 'answer', s: a.sid, c: sealWith(r, 'join-answer', env, answerAad(a.ws, a.sid)) })
}

/** 답의 시도 ID(어느 offer의 키로 열지 고른다) */
export function joinAnswerSid(raw: Uint8Array): Uint8Array {
  const o = outer(raw)
  if (o.j !== 'answer' || !isBytes(o.s, 8) || !isBytes(o.c)) bad('shape')
  return o.s as Uint8Array
}

export function openJoinAnswer(raw: Uint8Array, r: Uint8Array, ws: Uint8Array): JoinAnswer {
  const sid = joinAnswerSid(raw)
  const o = outer(raw)
  const env = openWith(r, 'join-answer', o.c as Uint8Array, answerAad(ws, sid))
  if (!env) bad('seal')
  const b = readEnvelope(env!, 'answer', ws)
  if (Buffer.compare(Buffer.from(b.s as Uint8Array), Buffer.from(sid)) !== 0) bad('shape')
  return { ws: b.w as Uint8Array, from: b.f as Uint8Array, to: b.to as Uint8Array, sid: b.s as Uint8Array, sdp: b.sdp as string, at: b.at as number }
}
