// 폰 중계 서버의 Node판: 자기 서버(VPS 등)에 띄운다. npm run relay -- --port 8790 --token 비밀값
// https는 앞에 둔 Caddy·nginx 같은 리버스 프록시가 맡는다(폰은 https로 여는 것이 좋다). 공통 동작은 core.ts
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { fromPc, fromPhone, HttpWaits, OFFLINE_HTML, pcClosed, phoneClosed, phoneOpened, RELAY_MAX_MESSAGE, RELAY_MAX_PHONES, route, sameToken, type RelayRoom, type RelaySock } from './core'

export interface RelayOptions {
  port: number
  host?: string
  token: string
  log?(event: string, ctx: Record<string, unknown>): void
}

class Room implements RelayRoom {
  pcSock?: WebSocket
  readonly phoneSocks = new Map<number, WebSocket>()
  readonly http = new HttpWaits()
  next = 1
  pc(): RelaySock | undefined {
    return this.pcSock ? sock(this.pcSock) : undefined
  }
  phone(sid: number): RelaySock | undefined {
    const ws = this.phoneSocks.get(sid)
    return ws ? sock(ws) : undefined
  }
  phones(): RelaySock[] {
    return [...this.phoneSocks.values()].map(sock)
  }
}

function sock(ws: WebSocket): RelaySock {
  return {
    send: (d) => ws.readyState === ws.OPEN && ws.send(d),
    close: (code, reason) => ws.close(code, reason),
  }
}

export async function startRelay(o: RelayOptions): Promise<{ port: number; close(): Promise<void> }> {
  const log = o.log ?? (() => undefined)
  const rooms = new Map<string, Room>()
  const roomOf = (id: string) => rooms.get(id) ?? (rooms.set(id, new Room()), rooms.get(id)!)
  const wss = new WebSocketServer({ noServer: true, maxPayload: RELAY_MAX_MESSAGE + 1024 })

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://relay')
    if (url.pathname === '/') return void res.writeHead(200, { 'Content-Type': 'text/plain' }).end('Krillspace relay')
    const r = route(url.pathname)
    if (!r || !('room' in r) || req.method !== 'GET') return void res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found')
    // /r/<방> → /r/<방>/ (웹 앱은 상대 주소로 파일을 부른다)
    if (r.rest === '') return void res.writeHead(301, { Location: `/r/${r.room}/` }).end()
    const room = rooms.get(r.room)
    const pc = room?.pc()
    if (!room || !pc) return void res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(OFFLINE_HTML)
    void room.http.request(pc, r.rest, /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))).then((reply) => {
      if (!reply) return void res.writeHead(504, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(OFFLINE_HTML)
      res.writeHead(reply.status, reply.headers).end(Buffer.from(reply.body))
    })
  })

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const refuse = (status: number, why: string) => {
      log('relay.refused', { why })
      socket.write(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : 'Forbidden'}\r\nConnection: close\r\n\r\n`)
      socket.destroy()
    }
    const url = new URL(req.url ?? '/', 'http://relay')
    const r = route(url.pathname)
    if (!r) return refuse(403, 'path')
    if ('pc' in r) {
      const auth = String(req.headers['authorization'] ?? '')
      if (!sameToken(auth.replace(/^Bearer /, ''), o.token)) return refuse(401, 'token')
      return wss.handleUpgrade(req, socket, head, (ws) => {
        const room = roomOf(r.pc)
        // 같은 방에 PC가 또 붙으면 앞의 것을 내보낸다(PC를 다시 켰거나 길이 바뀜)
        if (room.pcSock) room.pcSock.close(4000, 'replaced')
        room.pcSock = ws
        // 앞의 PC에 붙어 있던 폰을 새 PC는 모른다. 끊어서 다시 붙게 한다
        pcClosed(room)
        log('relay.pc', { room: r.pc.slice(0, 6) })
        ws.on('message', (d, binary) => room.pcSock === ws && fromPc(room, binary ? new Uint8Array(d as Buffer) : String(d), room.http))
        ws.on('close', () => {
          if (room.pcSock !== ws) return
          room.pcSock = undefined
          room.http.clear()
          pcClosed(room)
        })
        ws.on('error', () => undefined)
      })
    }
    // 폰: 이 중계의 페이지에서 연 것만(다른 사이트가 폰의 브라우저로 붙지 못하게)
    if (r.rest !== '/ws') return refuse(403, 'path')
    const origin = String(req.headers.origin ?? '')
    let host = ''
    try {
      host = new URL(origin).host
    } catch {
      /* 출처 없음 */
    }
    if (!host || host !== req.headers.host) return refuse(403, 'origin')
    const room = rooms.get(r.room)
    if (!room?.pcSock || room.phoneSocks.size >= RELAY_MAX_PHONES) return refuse(403, room?.pcSock ? 'busy' : 'offline')
    wss.handleUpgrade(req, socket, head, (ws) => {
      const sid = room.next++
      room.phoneSocks.set(sid, ws)
      ws.on('message', (d, binary) => fromPhone(room, sid, binary ? new Uint8Array(d as Buffer) : String(d)))
      ws.on('close', () => {
        room.phoneSocks.delete(sid)
        phoneClosed(room, sid)
      })
      ws.on('error', () => undefined)
      phoneOpened(room, sid)
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(o.port, o.host ?? '0.0.0.0', () => resolve())
  })
  const port = (server.address() as { port: number }).port
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const c of wss.clients) c.terminate()
        wss.close()
        server.close(() => resolve())
        server.closeAllConnections?.()
      }),
  }
}
