// Krillspace 시그널 허브(사설 서버). WebRTC 연결을 맺기 전에 기기들이 연결 정보를 주고받는 중계소다.
//
// 허브는 아무것도 믿지 않고 아무것도 알지 못하게 만든다.
//   - 방(room)은 워크스페이스 ID에서 나온 값이고, 기기는 방마다 다른 표(tag)로만 보인다. 허브는 워크스페이스와 기기를 모른다.
//   - 오가는 내용(d)은 워크스페이스 키로 잠기고 기기 키로 서명된 것이다(format/signal.ts). 허브는 읽지도 바꾸지도 못한다.
//   - 저장하지 않는다. 연결된 기기 사이에서 바로 전하고, 받을 기기가 없으면 버린다.
//   - 토큰(선택)을 정하면 그 토큰을 아는 앱만 들어온다.
// 실제 연결은 허브를 거치지 않는다(기기끼리 WebRTC, 안 되면 TURN).
//
// 메시지(JSON, WebSocket 글 프레임). 바이트는 base64(방과 표는 16바이트, d는 시그널 봉투). 허브를 다른 언어로 다시 만들기 쉽게 JSON으로 둔다
//   앱 → 허브  {t:'hi', v:1, tok?}  {t:'join', r 방, me 표}  {t:'leave', r}  {t:'to', r, to 표, d}
//   허브 → 앱  {t:'ok'}  {t:'no', why}  {t:'peers', r, tags [표, …]}  {t:'from', r, from 표, d}
//
// 실행: npm run hub -- --port 8787 [--host 0.0.0.0] [--token 비밀값]. TLS(wss://)는 앞에 둔 역방향 프록시(nginx, Caddy)가 맡는다.

import { createServer, type Server } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { WebSocketServer, type WebSocket } from 'ws'

export const HUB_VERSION = 1
/** 메시지 하나의 한도(시그널 봉투 24KiB의 base64와 나머지) */
export const HUB_MAX_MESSAGE = 48 * 1024
const MAX_ROOMS_PER_CONN = 64
const MAX_PER_ROOM = 256
const RATE_PER_SEC = 40
const HELLO_MS = 10_000
const PING_MS = 30_000

export interface HubOptions {
  port: number
  host?: string
  token?: string
  /** 사건을 알린다(로그에는 수와 이유만. 방·표·내용은 넣지 않는다) */
  log?(event: string, ctx: Record<string, unknown>): void
  maxConnections?: number
}

export interface Hub {
  port: number
  close(): Promise<void>
  /** 지금 연결 수(시험·진단용) */
  connections(): number
}

interface Conn {
  ws: WebSocket
  ok: boolean
  rooms: Map<string, string>
  tokens: number
  refill: number
  alive: boolean
}

const B64 = /^[A-Za-z0-9+/]*={0,2}$/
/** base64 값이 n바이트(주지 않으면 아무 길이)인가 */
const isB64 = (v: unknown, n?: number): v is string => typeof v === 'string' && v.length % 4 === 0 && B64.test(v) && (n === undefined || Buffer.from(v, 'base64').length === n)
const hx = (b64: string) => Buffer.from(b64, 'base64').toString('hex')
const b64 = (h: string) => Buffer.from(h, 'hex').toString('base64')
const same = (a: string, b: string) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export function startHub(o: HubOptions): Promise<Hub> {
  const log = o.log ?? (() => {})
  const rooms = new Map<string, Map<string, Conn>>()
  const conns = new Set<Conn>()
  const http: Server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('krillspace hub\n')
  })
  const wss = new WebSocketServer({ server: http, maxPayload: HUB_MAX_MESSAGE })

  const send = (c: Conn, msg: Record<string, unknown>) => {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg))
  }
  const announce = (room: string) => {
    const tags = [...(rooms.get(room)?.keys() ?? [])].map(b64)
    const r = b64(room)
    for (const c of rooms.get(room)?.values() ?? []) send(c, { t: 'peers', r, tags })
  }
  const leave = (c: Conn, room: string) => {
    const tag = c.rooms.get(room)
    if (tag === undefined) return
    c.rooms.delete(room)
    const m = rooms.get(room)
    if (m?.get(tag) === c) m.delete(tag)
    if (m?.size === 0) rooms.delete(room)
    else announce(room)
  }
  const drop = (c: Conn, why: string) => {
    send(c, { t: 'no', why })
    c.ws.close(1008, why)
  }

  wss.on('connection', (ws) => {
    if (conns.size >= (o.maxConnections ?? 2000)) return ws.close(1013, 'busy')
    const c: Conn = { ws, ok: false, rooms: new Map(), tokens: RATE_PER_SEC, refill: Date.now(), alive: true }
    conns.add(c)
    const hello = setTimeout(() => !c.ok && drop(c, 'hello'), HELLO_MS)
    ws.on('pong', () => (c.alive = true))
    ws.on('message', (data, binary) => {
      const now = Date.now()
      c.tokens = Math.min(RATE_PER_SEC * 2, c.tokens + ((now - c.refill) / 1000) * RATE_PER_SEC)
      c.refill = now
      if (--c.tokens < 0) return drop(c, 'rate')
      if (binary) return drop(c, 'proto')
      let m: Record<string, unknown>
      try {
        m = JSON.parse((data instanceof Buffer ? data : Buffer.concat(data as Buffer[])).toString('utf8')) as Record<string, unknown>
      } catch {
        return drop(c, 'proto')
      }
      if (typeof m !== 'object' || m === null || Array.isArray(m)) return drop(c, 'proto')
      if (!c.ok) {
        if (m.t !== 'hi' || m.v !== HUB_VERSION) return drop(c, 'version')
        if (o.token && (typeof m.tok !== 'string' || !same(m.tok, o.token))) {
          log('hub.refused', { reason: 'auth' })
          return drop(c, 'auth')
        }
        c.ok = true
        clearTimeout(hello)
        return send(c, { t: 'ok' })
      }
      if (m.t === 'join' && isB64(m.r, 16) && isB64(m.me, 16)) {
        const room = hx(m.r)
        const tag = hx(m.me)
        if (!c.rooms.has(room) && c.rooms.size >= MAX_ROOMS_PER_CONN) return drop(c, 'rooms')
        let map = rooms.get(room)
        if (!map) rooms.set(room, (map = new Map()))
        if (map.size >= MAX_PER_ROOM && !map.has(tag)) return drop(c, 'full')
        const old = map.get(tag)
        if (old && old !== c) old.rooms.delete(room) // 같은 기기가 다시 들어왔다: 새 연결이 이어받는다
        map.set(tag, c)
        c.rooms.set(room, tag)
        return announce(room)
      }
      if (m.t === 'leave' && isB64(m.r, 16)) return leave(c, hx(m.r))
      if (m.t === 'to' && isB64(m.r, 16) && isB64(m.to, 16) && isB64(m.d)) {
        const room = hx(m.r)
        const from = c.rooms.get(room)
        if (from === undefined) return // 들어가지 않은 방
        const target = rooms.get(room)?.get(hx(m.to))
        if (target) send(target, { t: 'from', r: m.r, from: b64(from), d: m.d })
        return
      }
      drop(c, 'proto')
    })
    ws.on('close', () => {
      clearTimeout(hello)
      conns.delete(c)
      for (const room of [...c.rooms.keys()]) leave(c, room)
    })
    ws.on('error', () => ws.terminate())
  })

  const pinger = setInterval(() => {
    for (const c of conns) {
      if (!c.alive) {
        c.ws.terminate()
        continue
      }
      c.alive = false
      c.ws.ping()
    }
  }, PING_MS)
  pinger.unref()

  return new Promise((resolve, reject) => {
    http.once('error', reject)
    http.listen(o.port, o.host ?? '0.0.0.0', () => {
      const addr = http.address()
      const port = typeof addr === 'object' && addr ? addr.port : o.port
      log('hub.started', { port, token: !!o.token })
      resolve({
        port,
        connections: () => conns.size,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(pinger)
            for (const c of conns) c.ws.terminate()
            wss.close()
            http.close(() => done())
          }),
      })
    })
  })
}
