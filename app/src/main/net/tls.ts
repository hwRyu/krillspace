// 직접 연결: TCP 위의 TLS 1.3. 메시지 하나 = 길이(4바이트, 빅엔디언) + CBOR.
//
// 인증서는 자체 서명이라 TLS만으로는 상대를 모른다. 연결마다 달라지는 값(TLS 내보내기 값, RFC 5705)을 Link.binding으로 내주고,
// 양쪽이 그 값에 기기 키로 서명한다(sync/session.ts). 중간에서 가로챈 연결은 양쪽의 값이 달라 서명이 맞지 않는다.

import type { Socket } from 'node:net'
import { createServer, connect, type Server, type TLSSocket } from 'node:tls'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import { fromCbor, toCbor } from '../format/wire'
import type { Link } from '../sync/session'
import { makeTlsIdentity, type TlsIdentity } from './cert'

/** 메시지 하나의 한도 */
export const MAX_FRAME_BYTES = 4 << 20
const EXPORT_LABEL = 'EXPORTER-krillspace-sync-1'
const DIAL_TIMEOUT_MS = 8000

export interface NetLink extends Link {
  /** 상대의 주소(포트 제외). 잦은 실패를 막는 데 쓴다 */
  readonly remote: string
}

export interface Transport {
  /** 받는 연결을 열고 실제로 열린 포트를 돌려준다. 열지 못하면 NET-0001 */
  listen(onLink: (l: NetLink) => void): Promise<number>
  /** 연결을 건다. 실패하면 NET-0002 */
  dial(host: string, port: number, via: string): Promise<NetLink>
  close(): Promise<void>
}

let counter = 0

class SocketLink implements NetLink {
  readonly id: string
  readonly binding: Uint8Array
  readonly remote: string
  onMessage: (msg: unknown) => void = () => {}
  onClose: (err?: AppError) => void = () => {}
  private chunks: Buffer[] = []
  private size = 0
  private closed = false

  constructor(
    private readonly socket: TLSSocket,
    readonly initiator: boolean,
    readonly via: string,
  ) {
    this.id = `${initiator ? 'o' : 'i'}${(++counter).toString(36)}`
    this.binding = new Uint8Array(socket.exportKeyingMaterial(32, EXPORT_LABEL, Buffer.alloc(0)))
    this.remote = socket.remoteAddress ?? ''
    socket.setNoDelay(true)
    socket.on('data', (d: Buffer) => this.onData(d))
    socket.on('error', () => this.finish())
    socket.on('close', () => this.finish())
  }

  private onData(d: Buffer) {
    if (this.closed) return
    this.chunks.push(d)
    this.size += d.length
    while (this.size >= 4) {
      if (this.chunks.length > 1) this.chunks = [Buffer.concat(this.chunks)]
      const buf = this.chunks[0]
      const n = buf.readUInt32BE(0)
      if (n > MAX_FRAME_BYTES) return this.finish(new AppError('NET-0004', { bytes: n }))
      if (buf.length < 4 + n) return
      const body = buf.subarray(4, 4 + n)
      this.chunks = buf.length > 4 + n ? [buf.subarray(4 + n)] : []
      this.size -= 4 + n
      let msg: unknown
      try {
        msg = fromCbor(body)
      } catch {
        return this.finish(new AppError('NET-0005', { reason: 'cbor', bytes: n }))
      }
      this.onMessage(msg)
      if (this.closed) return
    }
  }

  send(msg: Record<string, unknown>): void {
    if (this.closed || this.socket.destroyed) return
    const body = toCbor(msg)
    const head = Buffer.alloc(4)
    head.writeUInt32BE(body.length)
    this.socket.write(Buffer.concat([head, body]))
  }

  /** 보내던 것을 마저 보내고 닫는다 */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.socket.end()
    setTimeout(() => this.socket.destroy(), 2000).unref()
  }

  private finish(err?: AppError) {
    if (this.closed) return
    this.closed = true
    this.socket.destroy()
    this.onClose(err)
  }
}

export interface TlsTransportOptions {
  /** 받는 주소. 기본은 모든 주소(0.0.0.0). 시험에서는 127.0.0.1 */
  host?: string
  /** 받는 포트. 다른 프로그램이 쓰고 있으면 빈 포트를 고른다 */
  port: number
  log: ModuleLogger
  identity?: TlsIdentity
}

export class TlsTransport implements Transport {
  private server?: Server
  private readonly sockets = new Set<Socket>()
  private readonly identity: TlsIdentity

  constructor(private readonly o: TlsTransportOptions) {
    this.identity = o.identity ?? makeTlsIdentity()
  }

  async listen(onLink: (l: NetLink) => void): Promise<number> {
    try {
      return await this.listenOn(this.o.port, onLink)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || this.o.port === 0) throw this.listenError(e, this.o.port)
    }
    try {
      return await this.listenOn(0, onLink)
    } catch (e) {
      throw this.listenError(e, 0)
    }
  }

  private listenError(e: unknown, port: number): AppError {
    this.o.log.error('sync.listen.failed', { code: 'NET-0001', port, cause: describeCause(e) })
    return new AppError('NET-0001', { port }, e)
  }

  private listenOn(port: number, onLink: (l: NetLink) => void): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = createServer({ cert: this.identity.cert, key: this.identity.key, minVersion: 'TLSv1.3' }, (socket) => {
        onLink(new SocketLink(socket, false, 'in'))
      })
      // TLS가 열리기 전의 연결도 닫을 수 있게 붙잡아 둔다(닫을 때 남은 연결을 기다리지 않도록)
      server.on('connection', (socket: Socket) => this.track(socket))
      // TLS를 열지 못한 연결(이 앱이 아닌 것)은 조용히 닫는다
      server.on('tlsClientError', (_e, socket) => socket.destroy())
      server.once('error', (e) => {
        server.close()
        reject(e)
      })
      server.listen(port, this.o.host ?? '0.0.0.0', () => {
        server.removeAllListeners('error')
        server.on('error', (e) => this.o.log.error('sync.listen.failed', { code: 'NET-0001', cause: describeCause(e) }))
        this.server = server
        const a = server.address()
        resolve(typeof a === 'object' && a ? a.port : port)
      })
    })
  }

  dial(host: string, port: number, via: string): Promise<NetLink> {
    return new Promise((resolve, reject) => {
      let settled = false
      const fail = (e: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        socket.destroy()
        reject(new AppError('NET-0002', { via }, e))
      }
      // 인증서는 확인하지 않는다(자체 서명). 상대는 연결에 대한 기기 서명으로 확인한다
      const socket = connect({ host, port, rejectUnauthorized: false, minVersion: 'TLSv1.3' }, () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        socket.removeListener('error', fail)
        this.track(socket)
        resolve(new SocketLink(socket, true, via))
      })
      const timer = setTimeout(() => fail(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), DIAL_TIMEOUT_MS)
      socket.once('error', fail)
    })
  }

  private track(socket: Socket) {
    this.sockets.add(socket)
    socket.once('close', () => this.sockets.delete(socket))
  }

  close(): Promise<void> {
    for (const s of this.sockets) s.destroy()
    this.sockets.clear()
    const server = this.server
    this.server = undefined
    return new Promise((resolve) => (server ? server.close(() => resolve()) : resolve()))
  }
}
