// 연결 서버 주소의 모양(STUN, TURN, 시그널 서버). 메인(format/netconf.ts)과 화면(NetServers.tsx)이 같은 규칙을 쓴다.
// 화면은 틀린 칸을 그 자리에서 알려 주는 데만 쓰고, 받아들일지는 메인이 다시 확인한다.

export const MAX_URL = 256
export const MAX_CRED = 256

const HOST = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)$/

function hostPort(s: string, defPort: number): { hostname: string; port: number } | undefined {
  const m = /^(\[[0-9A-Fa-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/.exec(s)
  if (!m || !HOST.test(m[1])) return undefined
  const port = m[2] === undefined ? defPort : Number(m[2])
  if (port < 1 || port > 65535) return undefined
  return { hostname: m[1].replace(/^\[|\]$/g, '').toLowerCase(), port }
}

/** libdatachannel의 ICE 서버 모양 */
export interface IceServer {
  hostname: string
  port: number
  username?: string
  password?: string
  relayType?: 'TurnUdp' | 'TurnTcp' | 'TurnTls'
}

export function parseStun(u: string): IceServer | undefined {
  if (u.length > MAX_URL) return undefined
  const m = /^stun:(.+)$/i.exec(u.trim())
  return m ? hostPort(m[1], 3478) : undefined
}

export function parseTurn(t: { u: string; n?: string; p?: string }): IceServer | undefined {
  if (t.u.length > MAX_URL || (t.n?.length ?? 0) > MAX_CRED || (t.p?.length ?? 0) > MAX_CRED) return undefined
  const m = /^(turns?):([^?]+)(?:\?transport=(udp|tcp))?$/i.exec(t.u.trim())
  if (!m) return undefined
  const tls = m[1].toLowerCase() === 'turns'
  const hp = hostPort(m[2], tls ? 5349 : 3478)
  if (!hp) return undefined
  const relayType = tls ? 'TurnTls' : m[3]?.toLowerCase() === 'tcp' ? 'TurnTcp' : 'TurnUdp'
  return { ...hp, username: t.n ?? '', password: t.p ?? '', relayType }
}

export function parseHub(u: string): URL | undefined {
  if (u.length > MAX_URL) return undefined
  try {
    const url = new URL(u.trim())
    if ((url.protocol !== 'wss:' && url.protocol !== 'ws:') || !url.hostname || url.username || url.password || url.hash) return undefined
    return url
  } catch {
    return undefined
  }
}
