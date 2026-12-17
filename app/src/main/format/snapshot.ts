// 스냅샷: 문서 하나의 기록을 압축한 것. 개별 변경의 서명이 남지 않으므로 만든 기기가 서명한다.
// 워크스페이스 문서는 관리자 기기와 예비 관리자 기기(관리자 역할인 사용자의 기기)가, 비공개 채널 문서는 채널 소유자 기기가 만든다.
// 공개 채널 노트의 본문은 그 채널의 관리자 기기도 만든다(c). 채널 관리자는 서명된 관리 기록이 아니라 논리 시계로 접는 역할이라,
// 받는 쪽이 압축 전의 변경과 내용을 맞춰 본 뒤에만 믿는다(sync/workspace.ts의 contentCheck).
//
// 본문 필드
//   v, t('snap'), w, o, s   변경과 같다
//   d     만든 기기의 공개 키
//   m     만든 시점의 관리 기록 위치(채널 문서는 채널 관리 기록의 위치)
//   mh    그 위치의 관리 기록 해시. 멤버 목록 상태를 이 값으로 가리킨다(체인이므로 위치와 해시가 상태를 정한다)
//   tips  기기별 마지막 변경 [[기기, 일련번호, 해시], ...]. 이후 변경은 여기서 이어진다
//   cids  살아 있는 세션의 clientID 선언 [[clientID, 기기, 선언 시각(ms)], ...]
//   k     내용 종류. 'y'는 Yjs 문서 상태
//   x     내용. ep가 있으면 그 세대의 키로 잠근 것이다(sealSnapState)
//   ep    내용을 잠근 키의 세대(4단계). 그 위치(m)의 규칙과 같아야 한다. 키가 없던 워크스페이스의 스냅샷에는 없다
//   at    만든 시각(ms)
//   c     (선택) 공개 채널 관리자로서 만들었으면 그 채널 ID. 있으면 m·mh는 워크스페이스 관리 기록의 위치이고, 자격은 그 채널의 지금 관리자인가로 본다
//
// 받는 쪽은 서명과 서명자의 자격(readSnapshot)에 더해 다음을 본다(sync/workspace.ts의 receiveSnap).
//   - 서명한 기기가 지금도 관리자 기기나 예비 관리자 기기인가(SYNC-0202)
//   - 기기별 끝이 마지막 인정 변경을 넘지 않는가(SYNC-0205)
//   - 가진 변경과 어긋나지 않는가(SYNC-0204, format/chain.ts의 absorb)
//   - 내용이 그 문서의 내용으로 맞는가(SYNC-0206)
//   - c가 있으면: 만든 기기의 사용자가 지금 그 채널의 관리자이고 노트가 지금 그 채널에 있는가(SYNC-0202, 모르면 SYNC-0208),
//     내용이 압축 전의 변경을 모은 것과 같은가(SYNC-0209. 변경을 다 가졌으면 받을 때, 아니면 다른 기기에서 받아 맞춘다)

import { AppError } from '../../shared/codes'
import { eq, openWith, sealWith, short, type Signer } from './crypto'
import type { Authorizer } from './members'
import { FORMAT_VERSION, MAX_SNAPSHOT_BYTES, isBytes, compact, isUint, open, readBody, seal, toCbor, verifySeal, type Sealed } from './wire'

/** 선언한 지 이 기간이 지나지 않은 세션을 살아 있다고 본다. 앱을 더 오래 켜 두면 새 clientID로 다시 선언한다. */
export const SESSION_TTL_MS = 90 * 24 * 3600 * 1000
/** 압축 전의 개별 변경을 보관하는 기간의 기본값. 워크스페이스에서 바꿀 수 있다. */
export const RAW_RETENTION_MS = 90 * 24 * 3600 * 1000

export type DeviceTip = [dev: Uint8Array, seq: number, hash: Uint8Array]
export type CidDecl = [id: number, dev: Uint8Array, at: number]

export interface Snapshot {
  ws: Uint8Array
  doc: Uint8Array
  scope?: Uint8Array
  dev: Uint8Array
  m: number
  mh: Uint8Array
  tips: DeviceTip[]
  cids: CidDecl[]
  kind: string
  state: Uint8Array
  /** 내용을 잠근 키의 세대. 없으면 평문 */
  ep?: number
  at: number
  /** 공개 채널 관리자로서 만들었으면 그 채널 ID */
  c?: Uint8Array
}

/** 잠근 내용이 놓일 자리. 다른 문서나 다른 스냅샷으로 옮겨 온 암호문은 풀리지 않는다 */
const snapPlace = (s: Pick<Snapshot, 'ws' | 'doc' | 'scope' | 'dev' | 'm' | 'at'>) => toCbor(['snap', s.ws, s.doc, s.scope ?? null, s.dev, s.m, s.at])

export function sealSnapState(key: Uint8Array, plain: Uint8Array, s: Pick<Snapshot, 'ws' | 'doc' | 'scope' | 'dev' | 'm' | 'at'>): Uint8Array {
  return sealWith(key, 'snap', plain, snapPlace(s))
}
/** 풀리지 않으면 undefined */
export function openSnapState(key: Uint8Array, s: Snapshot): Uint8Array | undefined {
  return openWith(key, 'snap', s.state, snapPlace(s))
}

export function makeSnapshot(signer: Signer, s: Omit<Snapshot, 'dev'>): Sealed {
  return seal(
    'snap',
    compact({ v: FORMAT_VERSION, t: 'snap', w: s.ws, o: s.doc, s: s.scope, d: signer.publicKey, m: s.m, mh: s.mh, tips: s.tips, cids: s.cids, k: s.kind, x: s.state, ep: s.ep, at: s.at, c: s.c }),
    signer,
  )
}

const bad = (reason: string): never => {
  throw new AppError('SYNC-0111', { reason: `snap.${reason}` })
}

/** 스냅샷의 모양만 읽는다. 서명과 자격은 verifySnapshot이 본다 */
export function parseSnapshot(raw: Uint8Array): { snap: Snapshot; sealed: Sealed } {
  const sealed = open(raw, 'SYNC-0111', MAX_SNAPSHOT_BYTES)
  const b = readBody(sealed.body, 'SYNC-0111')
  if (!isUint(b.v)) bad('v')
  if (b.v !== FORMAT_VERSION) throw new AppError('SYNC-0107', { v: b.v })
  if (b.t !== 'snap') bad('t')
  if (!isBytes(b.w, 16)) bad('w')
  if (!isBytes(b.o, 16)) bad('o')
  if (b.s !== undefined && !isBytes(b.s, 16)) bad('s')
  if (!isBytes(b.d, 32)) bad('d')
  if (!isUint(b.m) || b.m < 1) bad('m')
  if (!isBytes(b.mh, 32)) bad('mh')
  if (!Array.isArray(b.tips) || !b.tips.every((t) => Array.isArray(t) && t.length === 3 && isBytes(t[0], 32) && isUint(t[1]) && t[1] >= 1 && isBytes(t[2], 32))) bad('tips')
  if (!Array.isArray(b.cids) || !b.cids.every((c) => Array.isArray(c) && c.length === 3 && isUint(c[0]) && isBytes(c[1], 32) && isUint(c[2]))) bad('cids')
  if (typeof b.k !== 'string' || b.k.length > 16) bad('k')
  if (!isBytes(b.x)) bad('x')
  if (b.ep !== undefined && (!isUint(b.ep) || b.ep < 1)) bad('ep')
  if (!isUint(b.at)) bad('at')
  // 채널 관리자의 스냅샷은 공개 채널 노트(범위가 없는 문서)에만 있다
  if (b.c !== undefined && (!isBytes(b.c, 16) || b.s !== undefined)) bad('c')
  const tips = b.tips as DeviceTip[]
  // 같은 기기가 두 번 나오면 어느 것이 끝인지 정할 수 없다
  if (new Set(tips.map((t) => Buffer.from(t[0]).toString('hex'))).size !== tips.length) bad('tips')
  return {
    sealed,
    snap: {
      ws: b.w as Uint8Array,
      doc: b.o as Uint8Array,
      scope: b.s as Uint8Array | undefined,
      dev: b.d as Uint8Array,
      m: b.m as number,
      mh: b.mh as Uint8Array,
      tips,
      cids: b.cids as CidDecl[],
      kind: b.k as string,
      state: b.x as Uint8Array,
      ep: b.ep as number | undefined,
      at: b.at as number,
      ...(b.c !== undefined ? { c: b.c as Uint8Array } : {}),
    },
  }
}

/** 서명과, 그 위치에서 스냅샷을 만들 수 있는 기기였는가를 확인한다 */
export function verifySnapshot(p: { snap: Snapshot; sealed: Sealed }, auth: Authorizer): Snapshot {
  const { snap, sealed } = p
  if (!verifySeal('snap', sealed, snap.dev)) throw new AppError('SYNC-0201', { dev: short(snap.dev) })
  if (snap.c) throw new AppError('SYNC-0202', { dev: short(snap.dev), m: snap.m, reason: 'channel' })
  if (!auth.canSnapshot(snap.dev, snap.m)) throw new AppError('SYNC-0202', { dev: short(snap.dev), m: snap.m })
  const at = auth.hashAt(snap.m)
  if (!at || !eq(at, snap.mh)) throw new AppError('SYNC-0203', { m: snap.m })
  return snap
}

/** 스냅샷을 읽고 서명과 서명자의 자격을 확인한다 */
export function readSnapshot(raw: Uint8Array, auth: Authorizer): Snapshot {
  return verifySnapshot(parseSnapshot(raw), auth)
}

/** 스냅샷에 넣을 선언만 고른다: 폐기되지 않은 기기가 90일 안에 선언한 것 */
export function liveCids(cids: CidDecl[], now: number, revoked: (dev: Uint8Array) => boolean): CidDecl[] {
  return cids.filter(([, dev, at]) => now - at < SESSION_TTL_MS && !revoked(dev))
}
