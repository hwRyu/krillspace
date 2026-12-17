// 서명된 기록의 겉모양. 변경, 관리 기록, 등록 기록, 스냅샷이 모두 같은 봉투를 쓴다.
//
//   봉투   = CBOR [본문 바이트, 서명 64바이트]
//   서명   = Ed25519( "krillspace/1/<종류>\0" + 본문 바이트 )
//   해시   = SHA-256( 본문 바이트 + 서명 )
//
// - 본문은 CBOR 맵이다. 작성자가 한 번 인코딩한 바이트를 그대로 보관하고 전달한다. 다시 인코딩하지 않는다.
// - 스키마는 필드를 추가하는 방식으로만 바꾼다. 모르는 필드는 건드리지 않고 그대로 둔다.
// - 서명 앞에 종류를 붙여, 한 종류의 서명을 다른 종류의 기록에 다시 쓸 수 없게 한다.
// - 해시는 봉투의 인코딩이 아니라 본문과 서명으로 계산한다. 전달하는 쪽이 봉투를 다르게 인코딩해도 해시가 같다.

import { decode, encode } from 'cborg'
import { AppError, type ErrorCode } from '../../shared/codes'
import { concat, eq, sha256, verifySig, type Signer } from './crypto'

export const FORMAT_VERSION = 1
/** 변경, 관리 기록, 등록 기록 하나의 최대 크기 */
export const MAX_RECORD_BYTES = 1 << 20
/** 스냅샷 하나의 최대 크기 */
export const MAX_SNAPSHOT_BYTES = 64 << 20

/** 서명 종류. chg 변경, adm 관리 기록, reg 등록 기록, snap 스냅샷, bind 기기 묶기, gate 가입 확인, recover 관리자 복구 동의, tls 연결의 인증서 지문, sig 시그널, jsig 참여용 시그널, eph 잠깐 쓰는 알림(입력 중, 접속 중) */
export type Tag = 'chg' | 'adm' | 'reg' | 'snap' | 'bind' | 'gate' | 'recover' | 'tls' | 'sig' | 'jsig' | 'eph'

const DECODE = {
  strict: true,
  allowIndefinite: false,
  allowUndefined: false,
  allowNaN: false,
  allowInfinity: false,
  allowBigInt: false,
  rejectDuplicateMapKeys: true,
}

export const toCbor = (v: unknown): Uint8Array => encode(v)
export const fromCbor = (bytes: Uint8Array): unknown => decode(bytes, DECODE)

const text = new TextEncoder()
export function sigInput(tag: Tag, body: Uint8Array): Uint8Array {
  return concat(text.encode(`krillspace/1/${tag}\0`), body)
}

export interface Sealed {
  /** 봉투 전체. 보관하고 전달하는 바이트 */
  raw: Uint8Array
  body: Uint8Array
  sig: Uint8Array
  hash: Uint8Array
}

/** 값이 없는 필드는 싣지 않는다(CBOR undefined를 쓰지 않는다) */
export function compact<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
}

export function seal(tag: Tag, body: object, signer: Signer): Sealed {
  const b = encode(compact(body))
  const sig = signer.sign(sigInput(tag, b))
  return { raw: encode([b, sig]), body: b, sig, hash: sha256(b, sig) }
}

/** 봉투를 연다. 서명은 확인하지 않는다(본문에서 서명자를 읽은 뒤 verifySeal로 확인한다). */
export function open(raw: Uint8Array, formatCode: ErrorCode, max = MAX_RECORD_BYTES): Sealed {
  if (raw.length > max) throw new AppError('SYNC-0114', { bytes: raw.length, max })
  let v: unknown
  try {
    v = decode(raw, DECODE)
  } catch {
    throw new AppError(formatCode, { reason: 'envelope', bytes: raw.length })
  }
  if (!Array.isArray(v) || v.length !== 2 || !(v[0] instanceof Uint8Array) || !(v[1] instanceof Uint8Array) || v[1].length !== 64)
    throw new AppError(formatCode, { reason: 'envelope', bytes: raw.length })
  // 봉투의 인코딩은 한 가지만 받는다
  if (!eq(encode([v[0], v[1]]), raw)) throw new AppError(formatCode, { reason: 'envelope-encoding', bytes: raw.length })
  return { raw, body: v[0], sig: v[1], hash: sha256(v[0], v[1]) }
}

/** 본문을 맵으로 읽는다 */
export function readBody(body: Uint8Array, formatCode: ErrorCode): Record<string, unknown> {
  let v: unknown
  try {
    v = decode(body, DECODE)
  } catch {
    throw new AppError(formatCode, { reason: 'body', bytes: body.length })
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v) || v instanceof Uint8Array) throw new AppError(formatCode, { reason: 'body', bytes: body.length })
  return v as Record<string, unknown>
}

export function verifySeal(tag: Tag, s: Pick<Sealed, 'body' | 'sig'>, pub: Uint8Array): boolean {
  return verifySig(pub, sigInput(tag, s.body), s.sig)
}

/** 안전한 정수인가(CBOR 정수는 2^53 미만만 쓴다) */
export const isUint = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
export const isBytes = (v: unknown, n?: number): v is Uint8Array => v instanceof Uint8Array && (n === undefined || v.length === n)
