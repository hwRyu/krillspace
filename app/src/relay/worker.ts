// 폰 중계 서버의 Cloudflare판(Worker + Durable Object). relay-cloudflare/에서 npx wrangler deploy로 올린다.
// 방 하나 = Durable Object 하나. 웹소켓은 Hibernation API로 받아, 오가는 것이 없는 동안은 깨어 있지 않는다(무료 한도 안에서 쓰도록).
// PC의 'ping'은 자동 응답('pong')이라 Durable Object를 깨우지 않는다. 공통 동작은 core.ts
import { fromPc, fromPhone, HttpWaits, OFFLINE_HTML, pcClosed, phoneClosed, phoneOpened, RELAY_MAX_PHONES, route, sameToken, type RelayRoom, type RelaySock } from './core'

// Cloudflare 실행 환경의 것 중 쓰는 것만(이 저장소는 Cloudflare 형식 묶음을 깔지 않는다)
interface CfSocket {
  send(data: string | ArrayBuffer | Uint8Array): void
  close(code?: number, reason?: string): void
  serializeAttachment(v: unknown): void
  deserializeAttachment(): unknown
}
interface CfState {
  acceptWebSocket(ws: CfSocket, tags?: string[]): void
  getWebSockets(tag?: string): CfSocket[]
  setWebSocketAutoResponse(pair: unknown): void
}
interface CfNamespace {
  idFromName(name: string): unknown
  get(id: unknown): { fetch(req: Request): Promise<Response> }
}
export interface Env {
  ROOMS: CfNamespace
  RELAY_TOKEN?: string
}
declare const WebSocketPair: new () => { 0: CfSocket; 1: CfSocket }
declare const WebSocketRequestResponsePair: new (request: string, response: string) => unknown

const text = (status: number, body: string, type = 'text/plain') => new Response(body, { status, headers: { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' } })
const offline = () => text(503, OFFLINE_HTML, 'text/html')

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    if (url.pathname === '/') return text(200, 'Krillspace relay')
    const r = route(url.pathname)
    if (!r) return text(404, 'not found')
    const upgrade = req.headers.get('Upgrade')?.toLowerCase() === 'websocket'
    if ('pc' in r) {
      if (!upgrade) return text(426, 'websocket only')
      if (!env.RELAY_TOKEN || env.RELAY_TOKEN.length < 16) return text(500, 'RELAY_TOKEN is not set (npx wrangler secret put RELAY_TOKEN)')
      if (!sameToken((req.headers.get('Authorization') ?? '').replace(/^Bearer /, ''), env.RELAY_TOKEN)) return text(401, 'unauthorized')
      return env.ROOMS.get(env.ROOMS.idFromName(r.pc)).fetch(req)
    }
    if (req.method !== 'GET') return text(404, 'not found')
    if (r.rest === '') return Response.redirect(`${url.origin}/r/${r.room}/`, 301)
    if (upgrade) {
      // 이 중계의 페이지에서 연 것만(다른 사이트가 폰의 브라우저로 붙지 못하게)
      if (r.rest !== '/ws' || req.headers.get('Origin') !== url.origin) return text(403, 'forbidden')
    }
    return env.ROOMS.get(env.ROOMS.idFromName(r.room)).fetch(req)
  },
}

/** 방 하나(Durable Object). 이름은 wrangler.toml의 class_name과 같아야 한다 */
export class Room implements RelayRoom {
  private readonly http = new HttpWaits()

  constructor(private readonly state: CfState) {
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  pc(): RelaySock | undefined {
    const ws = this.state.getWebSockets('pc')[0]
    return ws ? wrap(ws) : undefined
  }
  phone(sid: number): RelaySock | undefined {
    const ws = this.state.getWebSockets(`p${sid}`)[0]
    return ws ? wrap(ws) : undefined
  }
  phones(): RelaySock[] {
    return this.state.getWebSockets('phone').map(wrap)
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    const r = route(url.pathname)!
    if (req.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair()
      const [client, server] = [pair[0], pair[1]]
      if ('pc' in r) {
        // 같은 방에 PC가 또 붙으면 앞의 것을 내보낸다
        for (const old of this.state.getWebSockets('pc')) old.close(4000, 'replaced')
        this.http.clear()
        // 앞의 PC에 붙어 있던 폰을 새 PC는 모른다. 끊어서 다시 붙게 한다
        pcClosed(this)
        this.state.acceptWebSocket(server, ['pc'])
        server.serializeAttachment({ pc: true })
      } else {
        if (!this.pc()) return offline()
        if (this.state.getWebSockets('phone').length >= RELAY_MAX_PHONES) return text(403, 'busy')
        let sid = 0
        do sid = crypto.getRandomValues(new Uint32Array(1))[0] || 1
        while (this.state.getWebSockets(`p${sid}`).length)
        this.state.acceptWebSocket(server, ['phone', `p${sid}`])
        server.serializeAttachment({ sid })
        phoneOpened(this, sid)
      }
      return new Response(null, { status: 101, webSocket: client } as ResponseInit)
    }
    if (!('room' in r)) return text(404, 'not found')
    const pc = this.pc()
    if (!pc) return offline()
    // 압축은 Cloudflare가 한다(PC는 그대로 준다)
    const reply = await this.http.request(pc, r.rest, false)
    if (!reply) return offline()
    return new Response(reply.body, { status: reply.status, headers: reply.headers })
  }

  webSocketMessage(ws: CfSocket, message: string | ArrayBuffer): void {
    const data = typeof message === 'string' ? message : new Uint8Array(message)
    const a = ws.deserializeAttachment() as { pc?: boolean; sid?: number } | null
    if (a?.pc) {
      // 내보낸 앞의 PC가 늦게 보낸 것은 버린다
      if (this.state.getWebSockets('pc')[0] === ws) fromPc(this, data, this.http)
    } else if (a?.sid) fromPhone(this, a.sid, data)
  }

  webSocketClose(ws: CfSocket, code: number): void {
    this.closed(ws, code)
  }

  webSocketError(ws: CfSocket): void {
    this.closed(ws, 1011)
  }

  private closed(ws: CfSocket, code: number): void {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye')
    } catch {
      /* 이미 닫힘 */
    }
    const a = ws.deserializeAttachment() as { pc?: boolean; sid?: number } | null
    if (a?.pc) {
      // 바뀐 PC(replaced)가 아니라 마지막 PC가 떠났을 때만 폰들을 끊는다
      if (this.state.getWebSockets('pc').some((x) => x !== ws)) return
      this.http.clear()
      pcClosed(this)
    } else if (a?.sid) phoneClosed(this, a.sid)
  }
}

function wrap(ws: CfSocket): RelaySock {
  return {
    send: (d) => {
      try {
        ws.send(d)
      } catch {
        /* 닫힘 */
      }
    },
    close: (code, reason) => {
      try {
        ws.close(code, reason)
      } catch {
        /* 닫힘 */
      }
    },
  }
}
