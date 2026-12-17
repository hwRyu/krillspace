// 초대 코드: 워크스페이스에 참여할 때 넣는 글자. 비밀이 아니다(그룹 암호는 따로 전한다).
//
//   담는 것  워크스페이스 ID(16바이트) + 가입 키의 소금(16바이트) + scrypt 조건(log2 N, r, p 한 바이트씩) + 확인값 3바이트
//   모양     WS1-XXXX-XXXX-... (Crockford Base32, 4글자씩)
//
// 소금과 조건이 들어 있어, 참여하는 기기가 다른 기기와 연결되기 전에 암호로 가입 확인에 서명할 수 있다.
// 가입 키의 공개 키는 넣지 않는다(코드만 주운 사람이 암호를 오프라인으로 맞춰 볼 수 없게).
// 관리자가 그룹 암호를 바꾸면 소금이 바뀌므로 초대 코드도 새로 나온다.
//
// 덧붙이는 것(선택, 확인값 앞): 워크스페이스의 시그널 서버. 다른 네트워크에서 처음 참여하는 기기가 그리로 찾아간다
//   판(1) + 표시(1: 1 공개 STUN을 쓰지 않음, 2 토큰 있음) + 주소 길이(2) + 주소(UTF-8) [+ 토큰 길이(2) + 잠근 토큰]
//   토큰은 가입 키의 키 교환용 공개 키(그룹 암호에서 나온다) 앞으로 잠근다(sealTo). 그룹 암호를 아는 기기만 푼다
//   덧붙인 것이 없는 코드(예전 코드)도 그대로 읽는다

import { AppError } from '../../shared/codes'
import { parseHub } from '../../shared/netaddr'
import { boxFromSeed, concat, eq, openFrom, sealTo, sha256, type ScryptParams } from './crypto'

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const PREFIX = 'WS1'
const BODY = 16 + 16 + 3
const CHECK = 3
const NET_V = 1
const MAX_NET_URL = 1024
const MAX_NET_TOKEN = 32 + 32 + 1024
/** 초대 코드 글자 수의 한도(명령의 인자 한도) */
export const MAX_INVITE_CHARS = 5000
const text = new TextEncoder()
const checkOf = (body: Uint8Array) => sha256(text.encode('krillspace/1/invite-check\0'), body).subarray(0, CHECK)
const TOKEN_USE = 'invite-hub-token'

/** 초대 코드에 실은 시그널 서버 */
export interface InviteNet {
  /** 주소(wss://…, ws://…) */
  u: string
  /** 공개 STUN 서버도 쓰는가(관리자의 설정) */
  pub: boolean
  /** 잠근 토큰(sealInviteToken). 토큰이 없는 서버면 없다 */
  tok?: Uint8Array
}

export interface Invite {
  ws: Uint8Array
  salt: Uint8Array
  params: ScryptParams
  net?: InviteNet
}

const u16 = (n: number) => new Uint8Array([n >> 8, n & 255])

/** 시그널 서버의 토큰을 가입 키의 키 교환용 공개 키 앞으로 잠근다 */
export function sealInviteToken(x: Uint8Array, ws: Uint8Array, token: string): Uint8Array {
  return sealTo(x, TOKEN_USE, text.encode(token), ws)
}

/** 그룹 암호에서 나온 씨앗(admissionSecrets의 boxSeed)으로 토큰을 푼다. 다른 암호이거나 바뀌었으면 undefined */
export function openInviteToken(boxSeed: Uint8Array, ws: Uint8Array, sealed: Uint8Array): string | undefined {
  const b = openFrom(boxFromSeed(boxSeed), TOKEN_USE, sealed, ws)
  if (!b) return undefined
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b)
  } catch {
    return undefined
  }
}

function netBytes(n: InviteNet): Uint8Array {
  const u = text.encode(n.u)
  if (u.length > MAX_NET_URL || (n.tok && n.tok.length > MAX_NET_TOKEN)) throw new RangeError('invite net')
  const flags = (n.pub ? 0 : 1) | (n.tok ? 2 : 0)
  return concat(new Uint8Array([NET_V, flags]), u16(u.length), u, ...(n.tok ? [u16(n.tok.length), n.tok] : []))
}

function readNet(b: Uint8Array): InviteNet {
  const bad = () => new AppError('SYNC-0403', { reason: 'net' })
  if (b.length < 4 || b[0] !== NET_V || (b[1] & ~3) !== 0) throw bad()
  const ulen = (b[2] << 8) | b[3]
  if (ulen === 0 || ulen > MAX_NET_URL || b.length < 4 + ulen) throw bad()
  let u: string
  try {
    u = new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(4, 4 + ulen))
  } catch {
    throw bad()
  }
  if (!parseHub(u)) throw bad()
  let at = 4 + ulen
  let tok: Uint8Array | undefined
  if (b[1] & 2) {
    if (b.length < at + 2) throw bad()
    const tlen = (b[at] << 8) | b[at + 1]
    at += 2
    if (tlen < 64 || tlen > MAX_NET_TOKEN || b.length < at + tlen) throw bad()
    tok = b.slice(at, at + tlen)
    at += tlen
  }
  if (at !== b.length) throw bad()
  return { u, pub: (b[1] & 1) === 0, ...(tok ? { tok } : {}) }
}

export function formatInvite(i: Invite): string {
  const logN = Math.log2(i.params.N)
  if (i.ws.length !== 16 || i.salt.length !== 16 || !Number.isInteger(logN) || logN > 20 || i.params.r > 16 || i.params.p > 4) throw new RangeError('invite fields')
  const body = concat(i.ws, i.salt, new Uint8Array([logN, i.params.r, i.params.p]), ...(i.net ? [netBytes(i.net)] : []))
  const bytes = concat(body, checkOf(body)) // 덧붙인 것이 없으면 38바이트 = 304비트 → 61글자(마지막 글자의 남는 비트는 0)
  let out = ''
  let acc = 0
  let bits = 0
  for (const b of bytes) {
    acc = (acc << 8) | b
    bits += 8
    while (bits >= 5) {
      out += ALPHABET[(acc >> (bits - 5)) & 31]
      bits -= 5
    }
    acc &= (1 << bits) - 1
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31]
  return `${PREFIX}-${out.match(/.{1,4}/g)!.join('-')}`
}

/** 사용자가 적은 초대 코드를 읽는다. 모양이나 확인값이 틀리면 SYNC-0403 */
export function parseInvite(input: string): Invite {
  const s = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  const chars = s.length - PREFIX.length
  const n = Math.floor((chars * 5) / 8)
  // 글자 수가 바이트 수와 맞아야 한다(남는 비트는 5보다 적다)
  if (!s.startsWith(PREFIX) || n < BODY + CHECK || chars !== Math.ceil((n * 8) / 5) || s.length > MAX_INVITE_CHARS)
    throw new AppError('SYNC-0403', { reason: 'shape', length: Math.min(s.length, 99999) })
  const bytes = new Uint8Array(n)
  let acc = 0
  let bits = 0
  let at = 0
  for (const ch of s.slice(PREFIX.length)) {
    const v = ALPHABET.indexOf(ch)
    if (v < 0) throw new AppError('SYNC-0403', { reason: 'char' })
    acc = (acc << 5) | v
    bits += 5
    if (bits >= 8) {
      if (at < bytes.length) bytes[at++] = (acc >> (bits - 8)) & 255
      bits -= 8
      acc &= (1 << bits) - 1
    }
  }
  const body = bytes.subarray(0, n - CHECK)
  if (!eq(checkOf(body), bytes.subarray(n - CHECK))) throw new AppError('SYNC-0403', { reason: 'check' })
  const [logN, r, p] = body.subarray(32, BODY)
  if (logN < 10 || logN > 20 || r < 1 || r > 16 || p < 1 || p > 4) throw new AppError('SYNC-0403', { reason: 'params' })
  const net = body.length > BODY ? readNet(body.subarray(BODY)) : undefined
  return { ws: body.slice(0, 16), salt: body.slice(16, 32), params: { N: 2 ** logN, r, p }, ...(net ? { net } : {}) }
}
