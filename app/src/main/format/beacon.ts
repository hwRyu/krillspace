// 잠깐 쓰는 알림(비컨): "이 기기가 켜져 있다", "이 채널에서 글을 쓰는 중이다". 보관하지 않고, 받은 기기는 다른 연결로 한 번 더 전한다.
//
// 연결을 거쳐 전해지므로 전하는 기기를 믿지 않는다. 보내는 기기의 키로 서명한다(태그 'eph'). 봉투 [본문, 서명]
// 본문 {v 1, w 워크스페이스 ID(16), d 보내는 기기 키(32), k 종류, at 보낸 시각(ms), c 채널 ID(16, ty만), s 비공개 채널이면 true, a 자리 비움이면 true(on만)}
//   on  켜져 있다. 1분마다 보낸다. a가 있으면 컴퓨터를 한동안 쓰지 않았다. m이 있으면 일정에 따라 회의 중이다(나중에 더한 필드: 모르는 앱은 무시한다)
//   ty  그 채널에서 글을 쓰는 중이다. 쓰는 동안 몇 초마다 보낸다
// 받는 쪽은 서명, 보낸 기기가 지금 멤버인지, 워크스페이스가 맞는지, 시각이 너무 멀지 않은지 본다(sync/beacons.ts).
// 비공개 채널(s)의 것은 그 채널에 든 사용자의 기기에만 전한다.
// 종류는 더하기만 한다. 모르는 종류는 버린다.

import { AppError } from '../../shared/codes'
import type { Signer } from './crypto'
import { FORMAT_VERSION, isBytes, isUint, open, readBody, seal, verifySeal } from './wire'

export const MAX_BEACON_BYTES = 512

export type BeaconKind = 'on' | 'ty'

export interface Beacon {
  ws: Uint8Array
  dev: Uint8Array
  k: BeaconKind
  at: number
  channel?: Uint8Array
  /** 비공개 채널의 입력 중 알림 */
  priv?: boolean
  away?: boolean
  /** 회의 중(on만) */
  meeting?: boolean
}

const bad = (reason: string): never => {
  throw new AppError('SYNC-0118', { reason })
}

export function sealBeacon(signer: Signer, b: Beacon): { raw: Uint8Array; hash: Uint8Array } {
  const body: Record<string, unknown> = { v: FORMAT_VERSION, w: b.ws, d: b.dev, k: b.k, at: b.at }
  if (b.channel) body.c = b.channel
  if (b.priv) body.s = true
  if (b.away) body.a = true
  if (b.meeting) body.m = true
  const s = seal('eph', body, signer)
  return { raw: s.raw, hash: s.hash }
}

/** 봉투를 열고 서명을 확인한다. 모양·서명·워크스페이스가 틀리면 SYNC-0118 */
export function openBeacon(raw: Uint8Array, ws: Uint8Array): Beacon & { hash: Uint8Array } {
  if (!isBytes(raw) || raw.length > MAX_BEACON_BYTES) bad('size')
  const sealed = (() => {
    try {
      return open(raw, 'SYNC-0118', MAX_BEACON_BYTES)
    } catch {
      return bad('shape')
    }
  })()
  const b = (() => {
    try {
      return readBody(sealed.body, 'SYNC-0118')
    } catch {
      return bad('shape')
    }
  })()
  if (b.v !== FORMAT_VERSION || !isBytes(b.w, 16) || !isBytes(b.d, 32) || !isUint(b.at)) bad('shape')
  if (b.k !== 'on' && b.k !== 'ty') bad('kind')
  if (b.k === 'ty' && !isBytes(b.c, 16)) bad('shape')
  if (b.k === 'on' && b.c !== undefined) bad('shape')
  if ((b.s !== undefined && b.s !== true) || (b.a !== undefined && b.a !== true) || (b.m !== undefined && b.m !== true)) bad('shape')
  if (b.k === 'ty' && b.m !== undefined) bad('shape')
  if (Buffer.compare(Buffer.from(b.w as Uint8Array), Buffer.from(ws)) !== 0) bad('ws')
  if (!verifySeal('eph', sealed, b.d as Uint8Array)) bad('sig')
  return { ws: b.w as Uint8Array, dev: b.d as Uint8Array, k: b.k as BeaconKind, at: b.at as number, channel: b.c as Uint8Array | undefined, priv: b.s === true || undefined, away: b.a === true || undefined, meeting: b.m === true || undefined, hash: sealed.hash }
}
