// 연결 서버 설정: WebRTC가 쓰는 STUN·TURN 서버와 시그널 서버(허브)의 주소.
//
// 워크스페이스 관리자가 정하면 변경 'net'(format/change.ts)으로 모든 멤버에게 간다(sync/rtc.ts의 NetConfigView가 접는다).
// 주소의 모양은 여기서만 확인한다. 명령(sync.setNetConfig)과 받은 변경이 같은 규칙을 쓴다.
//
//   STUN   stun:호스트[:포트]                 기본 포트 3478
//   TURN   turn:호스트[:포트][?transport=tcp]  기본 포트 3478. turns:호스트[:포트](TLS, 기본 5349)
//   허브   wss://호스트[:포트][/경로] 또는 ws://… (사내망. 내용은 이미 잠겨 있다)

import { MAX_CRED, parseHub, parseStun, parseTurn, type IceServer } from '../../shared/netaddr'

export { MAX_CRED, MAX_URL, parseHub, parseStun, parseTurn, type IceServer } from '../../shared/netaddr'

export const MAX_STUN = 8
export const MAX_TURN = 8
export const MAX_HUB = 4

/** 공개 STUN 서버. 워크스페이스 설정에서 끌 수 있다(pub). 공인 IP 주소만 보며 내용은 지나가지 않는다 */
export const PUBLIC_STUN = ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478']

export interface TurnServer {
  /** 주소(turn:…, turns:…) */
  u: string
  /** 사용자 이름 */
  n?: string
  /** 비밀번호. 변경의 내용은 워크스페이스 키로 잠겨 멤버만 읽는다 */
  p?: string
}

export interface HubServer {
  /** 주소(wss://…, ws://…) */
  u: string
  /** 허브가 요구하는 토큰(선택) */
  t?: string
}

export interface NetConfig {
  stun: string[]
  turn: TurnServer[]
  hub: HubServer[]
  /** 공개 STUN 서버도 쓰는가 */
  pub: boolean
}

export const EMPTY_NET: NetConfig = { stun: [], turn: [], hub: [], pub: true }

/** 틀린 항목. 없으면 undefined. 값 자체는 돌려주지 않는다(로그에 남지 않게) */
export function checkNet(c: NetConfig): { field: 'stun' | 'turn' | 'hub'; index: number } | undefined {
  if (c.stun.length > MAX_STUN) return { field: 'stun', index: MAX_STUN }
  if (c.turn.length > MAX_TURN) return { field: 'turn', index: MAX_TURN }
  if (c.hub.length > MAX_HUB) return { field: 'hub', index: MAX_HUB }
  for (let i = 0; i < c.stun.length; i++) if (!parseStun(c.stun[i])) return { field: 'stun', index: i }
  for (let i = 0; i < c.turn.length; i++) if (!parseTurn(c.turn[i])) return { field: 'turn', index: i }
  for (let i = 0; i < c.hub.length; i++) if (!parseHub(c.hub[i].u) || (c.hub[i].t?.length ?? 0) > MAX_CRED) return { field: 'hub', index: i }
  return undefined
}

/** WebRTC에 줄 ICE 서버 목록 */
export function iceServers(c: NetConfig): IceServer[] {
  const out: IceServer[] = []
  for (const s of [...c.stun, ...(c.pub ? PUBLIC_STUN : [])]) {
    const p = parseStun(s)
    if (p && !out.some((o) => !o.relayType && o.hostname === p.hostname && o.port === p.port)) out.push(p)
  }
  for (const t of c.turn) {
    const p = parseTurn(t)
    if (p) out.push(p)
  }
  return out
}
