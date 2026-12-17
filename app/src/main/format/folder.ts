// 공유 폴더에 두는 파일의 형식. 같은 폴더(네트워크 드라이브)를 보는 기기들이 서로 연결되지 않고도 기록을 주고받는다.
//
// 폴더는 믿지 않는 곳이다. 그 안의 것은 모두 한 겹 더 잠그고(겉 잠금), 읽은 기록은 연결로 받은 것과 똑같이 확인한다.
// 겉 잠금은 폴더를 읽을 수 있는 사람에게 누가 언제 무엇을 썼는지(기록의 머리)를 가리는 것이고, 내용은 그 안에서 이미 워크스페이스 키나 채널 키로 잠겨 있다.
//
//   <폴더>/<워크스페이스 자리>/id                 이 자리를 처음 만든 기기가 쓴 표식. 폴더가 비워졌거나 바뀐 것을 알아챈다
//   <폴더>/<워크스페이스 자리>/<기기>/000000.seg  그 기기만 뒤에 붙여 쓰는 파일. 프레임이 이어진다
//   <폴더>/<워크스페이스 자리>/blobs/<해시>       첨부 파일(파일마다의 키로 이미 잠긴 바이트)
//
// 프레임 하나 = 길이(4바이트, 빅엔디언) + 영역 표(8바이트) + 잠근 메시지(CBOR).
// 영역은 그 프레임을 누가 열 수 있는가다. 영역마다 키가 다르고, 표는 키에서 나온 값이라 키가 없으면 어느 영역인지도 모른다.
//   여는 영역      워크스페이스 ID에서 나온 키. 초대 코드를 아는 사람이 연다. 가입 영역의 키를 그룹 암호로 감싼 것(gate)만 둔다
//   워크스페이스   워크스페이스 키의 세대마다 하나. 등록 기록, 관리 기록, 기기 앞으로 감싼 키(kd), 공개 채널과 노트의 변경과 스냅샷
//   비공개 채널    채널 키의 세대마다 하나. 그 채널의 관리 기록과 변경
//
// 메시지 종류(t)는 더하기만 한다. 모르는 종류는 건너뛴다.

import { AppError } from '../../shared/codes'
import { concat, derive, hex, openWith, sealWith, sha256 } from './crypto'
import { fromCbor, isBytes, isUint, toCbor } from './wire'

/** 프레임 하나의 한도(영역 표와 잠근 메시지). 가장 큰 스냅샷(3 MiB)이 들어간다 */
export const MAX_FOLDER_FRAME = 4 << 20
export const TAG_BYTES = 8
/** 프레임 하나에 묶는 기록의 한도 */
export const MAX_FRAME_RECORDS = 2000

const text = new TextEncoder()
const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return new Uint8Array(b)
}

/** 폴더 안에서 이 워크스페이스가 쓰는 자리의 이름. 워크스페이스 ID를 모르면 어느 워크스페이스인지 알 수 없다 */
export const folderDirOf = (ws: Uint8Array): string => hex(derive(ws, 'folder-dir').subarray(0, 16))
/** 폴더 안에서 기기가 쓰는 자리의 이름 */
export const folderDevOf = (dev: Uint8Array): string => hex(dev.subarray(0, 16))
/** 여는 영역의 키 */
export const openKeyOf = (ws: Uint8Array): Uint8Array => derive(ws, 'folder-open')
/** 내용 키(워크스페이스 키, 채널 키)에서 그 영역의 겉 잠금 키를 만든다 */
export const areaKeyOf = (contentKey: Uint8Array): Uint8Array => derive(contentKey, 'folder-area')
/** 영역 표 */
export const tagOf = (areaKey: Uint8Array): Uint8Array => derive(areaKey, 'folder-tag').subarray(0, TAG_BYTES)
/** 가입 키(그룹 암호)의 이름. 가입하는 기기가 제 암호로 감싼 것만 골라 푼다 */
export const gateIdOf = (admissionPub: Uint8Array): Uint8Array => sha256(text.encode('krillspace/1/folder-gate\0'), admissionPub).subarray(0, 8)
/** 감싼 키가 놓이는 자리 */
export const gatePlace = (ws: Uint8Array, epoch: number): Uint8Array => concat(text.encode('krillspace/1/folder-gate\0'), ws, u32(epoch))
export const dropPlace = (ws: Uint8Array, dev: Uint8Array): Uint8Array => concat(text.encode('krillspace/1/folder-drop\0'), ws, dev)
/** 어느 키를 어느 기기에 건넸는지의 표시. 그 키를 가진 기기만 알아본다 */
export const dropMark = (contentKey: Uint8Array, dev: Uint8Array): Uint8Array => sha256(derive(contentKey, 'folder-drop'), dev).subarray(0, 16)

export type FolderMsg =
  /** 가입 영역(워크스페이스 영역)의 겉 잠금 키를 그룹 암호에서 나온 키로 감싼 것 */
  | { t: 'gate'; g: Uint8Array; e: number; w: Uint8Array }
  /** 서명된 기록 묶음. adm은 워크스페이스나 채널의 관리 기록 */
  | { t: 'reg' | 'adm' | 'chg' | 'snap'; r: Uint8Array[] }
  /** 내용 키를 기기 하나 앞으로 감싼 것. to는 받는 기기 키의 앞 8바이트 */
  | { t: 'kd'; to: Uint8Array; m: Uint8Array; w: Uint8Array }
  | { t: 'other' }

/** 메시지 하나를 잠가 프레임으로 만든다 */
export function sealFrame(areaKey: Uint8Array, ws: Uint8Array, msg: Exclude<FolderMsg, { t: 'other' }>): Uint8Array {
  const body = sealWith(areaKey, 'folder', toCbor(msg), ws)
  const n = TAG_BYTES + body.length
  if (n > MAX_FOLDER_FRAME) throw new RangeError('folder frame too large')
  return concat(u32(n), tagOf(areaKey), body)
}

export interface RawFrame {
  /** 파일 안에서 이 프레임이 시작하는 곳 */
  at: number
  tag: string
  body: Uint8Array
}

/**
 * 파일에서 읽은 바이트를 프레임으로 나눈다. base는 buf의 첫 바이트가 파일에서 놓인 곳이다.
 * next는 온전한 프레임이 끝난 곳(다음에 읽을 곳). 끝의 덜 쓰인 프레임은 남긴다. 길이가 말이 안 되면 bad.
 */
export function splitFrames(buf: Uint8Array, base: number): { frames: RawFrame[]; next: number; bad: boolean } {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.length)
  const frames: RawFrame[] = []
  let at = 0
  while (at + 4 <= b.length) {
    const n = b.readUInt32BE(at)
    if (n <= TAG_BYTES || n > MAX_FOLDER_FRAME) return { frames, next: base + at, bad: true }
    if (at + 4 + n > b.length) break
    frames.push({ at: base + at, tag: b.subarray(at + 4, at + 4 + TAG_BYTES).toString('hex'), body: new Uint8Array(b.subarray(at + 4 + TAG_BYTES, at + 4 + n)) })
    at += 4 + n
  }
  return { frames, next: base + at, bad: false }
}

const isRaws = (v: unknown): v is Uint8Array[] => Array.isArray(v) && v.length > 0 && v.length <= MAX_FRAME_RECORDS && v.every((x) => isBytes(x) && x.length > 0)

/** 프레임의 겉 잠금을 풀고 메시지를 읽는다. 그 영역의 키로 풀리지 않거나 모양이 틀리면 NET-0017 */
export function openFrame(areaKey: Uint8Array, ws: Uint8Array, body: Uint8Array): FolderMsg {
  const plain = openWith(areaKey, 'folder', body, ws)
  if (!plain) throw new AppError('NET-0017', { reason: 'seal', bytes: body.length })
  let m: Record<string, unknown>
  try {
    m = fromCbor(plain) as Record<string, unknown>
  } catch {
    throw new AppError('NET-0017', { reason: 'cbor', bytes: body.length })
  }
  if (typeof m !== 'object' || m === null || typeof m.t !== 'string') throw new AppError('NET-0017', { reason: 'shape', bytes: body.length })
  const bad = (): never => {
    throw new AppError('NET-0017', { reason: 'field', t: String(m.t).slice(0, 8) })
  }
  switch (m.t) {
    case 'gate':
      if (!isBytes(m.g, 8) || !isUint(m.e) || m.e < 1 || !isBytes(m.w) || m.w.length > 256) bad()
      return { t: 'gate', g: m.g as Uint8Array, e: m.e as number, w: m.w as Uint8Array }
    case 'reg':
    case 'adm':
    case 'chg':
    case 'snap':
      if (!isRaws(m.r)) bad()
      return { t: m.t, r: m.r as Uint8Array[] }
    case 'kd':
      if (!isBytes(m.to, 8) || !isBytes(m.m, 16) || !isBytes(m.w) || m.w.length > 256) bad()
      return { t: 'kd', to: m.to as Uint8Array, m: m.m as Uint8Array, w: m.w as Uint8Array }
    default:
      return { t: 'other' }
  }
}
