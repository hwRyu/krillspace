// LAN 자동 탐색: 같은 네트워크의 기기를 UDP 멀티캐스트로 찾는다. 찾은 뒤의 연결은 직접 연결(TLS)이다.
//
// 알림 하나 = CBOR ['wa1', nonce(8바이트), TCP 포트, [tag(8바이트)...]]
//   tag = sha256("krillspace/1/beacon\0" + 워크스페이스 ID + nonce)의 앞 8바이트
// 워크스페이스 ID를 그대로 싣지 않는다. 같은 워크스페이스를 가진 기기만 tag를 맞춰 볼 수 있다.
// 알림은 주소를 알려 줄 뿐이다. 그 주소의 기기가 멤버인지는 연결한 뒤 hello에서 확인한다.

import { createSocket, type Socket } from 'node:dgram'
import { randomBytes } from 'node:crypto'
import { describeCause, type ModuleLogger } from '../core/log'
import { eq, sha256 } from '../format/crypto'
import { fromCbor, isBytes, isUint, toCbor } from '../format/wire'

export const LAN_PORT = 47800
export const LAN_GROUP = '239.255.71.80'
const MAX_PACKET = 1200
const MAX_TAGS = 64
const text = new TextEncoder()
const PREFIX = text.encode('krillspace/1/beacon\0')

export const beaconTag = (ws: Uint8Array, nonce: Uint8Array) => sha256(PREFIX, ws, nonce).subarray(0, 8)

/** dgram.Socket에서 쓰는 부분. 시험에서는 가짜를 넣는다 */
export type UdpSocket = Pick<Socket, 'on' | 'bind' | 'addMembership' | 'setMulticastTTL' | 'setMulticastLoopback' | 'send' | 'close'>

export interface LanOptions {
  log: ModuleLogger
  port?: number
  group?: string
  socket?: () => UdpSocket
}

export interface LanHandlers {
  /** 지금 알릴 워크스페이스 ID */
  workspaces(): Uint8Array[]
  /** 같은 워크스페이스를 가진 기기를 찾았다 */
  found(ws: Uint8Array, host: string, port: number): void
}

export class LanDiscovery {
  private sock?: UdpSocket
  private ready = false
  private tcpPort = 0
  private handlers?: LanHandlers
  /** 이번 실행의 식별값. 자기가 보낸 알림을 걸러 낸다 */
  readonly nonce = new Uint8Array(randomBytes(8))
  private readonly port: number
  private readonly group: string

  constructor(private readonly o: LanOptions) {
    this.port = o.port ?? LAN_PORT
    this.group = o.group ?? LAN_GROUP
  }

  get active() {
    return this.ready
  }

  start(tcpPort: number, handlers: LanHandlers): void {
    if (this.sock) return
    this.tcpPort = tcpPort
    this.handlers = handlers
    const fail = (e: unknown) => {
      if (!this.sock) return
      this.o.log.warn('lan.failed', { code: 'NET-0010', cause: describeCause(e) })
      this.stop()
    }
    try {
      const sock = (this.sock = this.o.socket ? this.o.socket() : createSocket({ type: 'udp4', reuseAddr: true }))
      sock.on('error', fail)
      sock.on('message', (msg: Buffer, rinfo: { address: string }) => this.onPacket(msg, rinfo.address))
      sock.bind(this.port, () => {
        try {
          sock.addMembership(this.group)
          sock.setMulticastTTL(1)
          sock.setMulticastLoopback(true)
          this.ready = true
          this.o.log.info('lan.started', { port: this.port })
          this.announce()
        } catch (e) {
          fail(e)
        }
      })
    } catch (e) {
      fail(e)
    }
  }

  /** 가진 워크스페이스를 알린다. 주기적으로 불린다 */
  announce(): void {
    if (!this.ready || !this.sock || !this.handlers) return
    const tags = this.handlers
      .workspaces()
      .slice(0, MAX_TAGS)
      .map((ws) => beaconTag(ws, this.nonce))
    if (!tags.length) return
    const packet = toCbor(['wa1', this.nonce, this.tcpPort, tags])
    this.sock.send(packet, this.port, this.group, (e) => {
      // 네트워크가 잠시 없을 때(잠에서 깸, Wi-Fi 바뀜)는 다음 알림에서 다시 보낸다
      if (e) this.o.log.debug('lan.failed', { code: 'NET-0010', cause: describeCause(e) })
    })
  }

  private onPacket(msg: Uint8Array, host: string) {
    if (msg.length > MAX_PACKET || !this.handlers) return
    let v: unknown
    try {
      v = fromCbor(msg)
    } catch {
      return // 이 앱의 알림이 아니다
    }
    if (!Array.isArray(v) || v[0] !== 'wa1' || !isBytes(v[1], 8) || !isUint(v[2]) || v[2] < 1 || v[2] > 65535 || !Array.isArray(v[3]) || v[3].length > MAX_TAGS) return
    const [, nonce, port, tags] = v as [string, Uint8Array, number, unknown[]]
    if (eq(nonce, this.nonce)) return
    for (const ws of this.handlers.workspaces()) {
      const want = beaconTag(ws, nonce)
      if (tags.some((t) => isBytes(t, 8) && eq(t, want))) this.handlers.found(ws, host, port)
    }
  }

  stop(): void {
    const sock = this.sock
    this.sock = undefined
    this.ready = false
    try {
      sock?.close()
    } catch {
      // 열리기 전에 닫으면 던진다. 닫으려던 것이므로 할 일이 없다
    }
  }
}
