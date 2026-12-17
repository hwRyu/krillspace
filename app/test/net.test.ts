// 전송 계층: 자체 서명 인증서, TLS 직접 연결, LAN 탐색. 모두 이 컴퓨터 안(127.0.0.1)에서만 연결한다.
import { X509Certificate, createPublicKey } from 'node:crypto'
import { createServer } from 'node:net'
import { connect } from 'node:tls'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppError } from '../src/shared/codes'
import { hex } from '../src/main/format/crypto'
import { fromCbor, toCbor } from '../src/main/format/wire'
import { makeTlsIdentity } from '../src/main/net/cert'
import { LanDiscovery, beaconTag, type UdpSocket } from '../src/main/net/lan'
import { MAX_FRAME_BYTES, TlsTransport, type NetLink } from '../src/main/net/tls'
import { SyncManager } from '../src/main/sync/manager'
import { makeLogger, tmp, waitFor } from './helpers'
import { PARAMS, VERSIONS, actor, id16 } from './sync-helpers'

const open: { close(): Promise<void> | void }[] = []
afterEach(async () => {
  for (const o of open.splice(0)) await o.close()
})
function transport(port = 0, host = '127.0.0.1') {
  const logger = makeLogger()
  const t = new TlsTransport({ host, port, log: logger.module('net') })
  open.push(t)
  return { t, logger }
}
const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    if (e instanceof AppError) return e
    throw e
  }
  return undefined
}

describe('자체 서명 인증서', () => {
  it('표준 도구가 읽을 수 있고, 자기 키로 서명돼 있으며, 지금 유효하다', () => {
    const id = makeTlsIdentity()
    const cert = new X509Certificate(id.cert)
    expect(cert.subject).toBe('CN=krillspace')
    expect(cert.verify(cert.publicKey)).toBe(true)
    expect(cert.publicKey.equals(createPublicKey(id.key))).toBe(true)
    expect(new Date(cert.validFrom).getTime()).toBeLessThan(Date.now())
    expect(new Date(cert.validTo).getTime()).toBeGreaterThan(Date.now() + 365 * 86400_000)
    // 켤 때마다 다르다
    expect(makeTlsIdentity().cert).not.toBe(id.cert)
  })
})

describe('TLS 직접 연결', () => {
  async function linked() {
    const a = transport()
    const b = transport()
    const inbound: NetLink[] = []
    const port = await a.t.listen((l) => inbound.push(l))
    const out = await b.t.dial('127.0.0.1', port, 'list')
    const inn = await waitFor(() => inbound[0])
    return { a, b, out, inn, port }
  }

  it('양쪽이 같은 연결 값을 얻고, 메시지를 순서대로 주고받는다', async () => {
    const { out, inn } = await linked()
    expect(out.initiator).toBe(true)
    expect(inn.initiator).toBe(false)
    expect(out.binding).toHaveLength(32)
    expect(hex(out.binding)).toBe(hex(inn.binding))
    expect(inn.remote).toContain('127.0.0.1')

    const got: unknown[] = []
    inn.onMessage = (m) => got.push(m)
    const big = new Uint8Array(300_000).fill(7)
    out.send({ t: 'a', n: 1 })
    out.send({ t: 'b', bytes: big })
    out.send({ t: 'c', list: [new Uint8Array([1, 2]), null] })
    await waitFor(() => got.length === 3)
    expect(got[0]).toEqual({ t: 'a', n: 1 })
    expect((got[1] as { bytes: Uint8Array }).bytes).toHaveLength(300_000)
    expect(got[2]).toEqual({ t: 'c', list: [new Uint8Array([1, 2]), null] })

    // 보낸 것을 마저 보내고 닫는다
    let closed = false
    out.onClose = () => (closed = true)
    const back: unknown[] = []
    out.onMessage = (m) => back.push(m)
    inn.send({ t: 'bye', code: 'NET-0007' })
    inn.close()
    await waitFor(() => closed)
    expect(back).toEqual([{ t: 'bye', code: 'NET-0007' }])
  })

  it('연결마다 연결 값이 다르다', async () => {
    const { a, b, out, port } = await linked()
    const again = await b.t.dial('127.0.0.1', port, 'list')
    expect(hex(again.binding)).not.toBe(hex(out.binding))
    void a
  })

  it('NET-0002 받는 곳이 없으면 걸지 못한다', async () => {
    const probe = createServer().listen(0, '127.0.0.1')
    await new Promise((r) => probe.once('listening', r))
    const port = (probe.address() as { port: number }).port
    await new Promise((r) => probe.close(r))
    const { t } = transport()
    const err = await failure(t.dial('127.0.0.1', port, 'lan'))
    expect(err).toMatchObject({ code: 'NET-0002', context: { via: 'lan' } })
  })

  it('NET-0001 받는 주소를 쓸 수 없으면 열지 못한다. 포트만 쓰이고 있으면 빈 포트로 연다', async () => {
    const bad = transport(0, '192.0.2.1') // 이 컴퓨터에 없는 주소
    const err = await failure(bad.t.listen(() => {}))
    expect(err).toMatchObject({ code: 'NET-0001' })
    expect(bad.logger.query({ code: 'NET-0001' })).toHaveLength(1)

    const first = transport()
    const port = await first.t.listen(() => {})
    const second = transport(port)
    const other = await second.t.listen(() => {})
    expect(other).not.toBe(port)
    expect(other).toBeGreaterThan(0)
  })

  it('NET-0004 NET-0005 너무 큰 메시지와 읽을 수 없는 메시지는 연결을 끊는다', async () => {
    const a = transport()
    const inbound: NetLink[] = []
    const errors: (AppError | undefined)[] = []
    const port = await a.t.listen((l) => {
      l.onClose = (e) => errors.push(e)
      inbound.push(l)
    })
    const raw = (bytes: Buffer) =>
      new Promise<void>((resolve) => {
        const s = connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => s.write(bytes))
        s.on('close', () => resolve())
        s.on('error', () => resolve())
      })
    const head = Buffer.alloc(4)
    head.writeUInt32BE(MAX_FRAME_BYTES + 1)
    await raw(head)
    await raw(Buffer.concat([Buffer.from([0, 0, 0, 3]), Buffer.from([0xff, 0xff, 0xff])]))
    await waitFor(() => errors.length === 2)
    expect(errors.map((e) => e?.code).sort()).toEqual(['NET-0004', 'NET-0005'])
    void fromCbor(toCbor(1))
  })

  it('TLS가 아닌 연결은 조용히 닫는다', async () => {
    const a = transport()
    const inbound: NetLink[] = []
    const port = await a.t.listen((l) => inbound.push(l))
    const { connect: plain } = await import('node:net')
    await new Promise<void>((resolve) => {
      const s = plain(port, '127.0.0.1', () => s.write('GET / HTTP/1.0\r\n\r\n'))
      s.on('close', () => resolve())
      s.on('error', () => resolve())
    })
    expect(inbound).toHaveLength(0)
  })

  it('실제 TLS 위에서 두 기기가 참여하고 변경을 주고받는다', async () => {
    const mk = (name: string) => {
      const a = actor(name)
      const logger = makeLogger()
      const mgr = new SyncManager({
        root: join(tmp(), 'workspaces'),
        device: a.device,
        me: () => a.me,
        log: logger.module('sync'),
        transport: new TlsTransport({ host: '127.0.0.1', port: 0, log: logger.module('net') }),
        versions: VERSIONS,
        scrypt: PARAMS,
      })
      mgr.init()
      open.push({ close: () => mgr.shutdown() })
      return { mgr, logger }
    }
    const a = mk('a')
    const b = mk('b')
    const wa = a.mgr.create({ name: '팀', userName: 'a', password: '사내암호' })
    wa.write(id16('doc'), { k: 'msg', ch: id16('ch'), seg: '2026-12', text: '안녕하세요', at: 1 })
    const port = await waitFor(() => a.mgr.port)
    const wb = b.mgr.join({ invite: wa.invite()!, password: '사내암호', userName: 'b', peer: `127.0.0.1:${port}` })
    await waitFor(() => wb.phase() === 'active' && wb.summary().changes === 1, 8000)
    wb.write(id16('doc'), { k: 'msg', ch: id16('ch'), seg: '2026-12', text: '반갑습니다', at: 2 })
    await waitFor(() => wa.summary().changes === 2, 8000)
    expect(a.mgr.peerCount(wa).connected).toBe(1)
    expect(a.logger.query({ event: 'peer.connected' })).toHaveLength(1)
  }, 20_000)
})

describe('LAN 탐색', () => {
  /** 가짜 UDP: 같은 hub에 묶인 소켓끼리 멀티캐스트를 주고받는다 */
  function hub() {
    const socks: { addr: string; onMessage?: (m: Buffer, r: { address: string }) => void }[] = []
    const make = (addr: string, opts: { failJoin?: boolean } = {}): (() => UdpSocket) => () => {
      const me: (typeof socks)[number] = { addr }
      socks.push(me)
      const sock = {
        on(ev: string, fn: (...a: never[]) => void) {
          if (ev === 'message') me.onMessage = fn as never
          return sock
        },
        bind(_port: number, cb: () => void) {
          cb()
          return sock
        },
        addMembership() {
          if (opts.failJoin) throw Object.assign(new Error('no'), { code: 'EADDRNOTAVAIL' })
        },
        setMulticastTTL: () => 1,
        setMulticastLoopback: () => true,
        send(buf: Uint8Array, _port: number, _group: string, cb: (e: Error | null) => void) {
          for (const s of socks) s.onMessage?.(Buffer.from(buf), { address: addr }) // 자기 자신에게도 온다
          cb(null)
        },
        close() {
          socks.splice(socks.indexOf(me), 1)
          return sock
        },
      }
      return sock as unknown as UdpSocket
    }
    return { make, socks }
  }

  it('같은 워크스페이스를 가진 기기의 주소만 알려 주고, 자기 알림은 무시한다', () => {
    const h = hub()
    const shared = id16('shared')
    const onlyA = id16('only-a')
    const found: string[] = []
    const mk = (name: string, addr: string, wss: Uint8Array[], port: number) => {
      const lan = new LanDiscovery({ log: makeLogger().module('net'), socket: h.make(addr) })
      lan.start(port, { workspaces: () => wss, found: (ws, host, p) => found.push(`${name} ← ${hex(ws).slice(0, 4)} ${host}:${p}`) })
      return lan
    }
    const a = mk('a', '10.0.0.1', [shared, onlyA], 1111)
    const b = mk('b', '10.0.0.2', [shared], 2222)
    const c = mk('c', '10.0.0.3', [id16('other')], 3333)
    expect(a.active && b.active && c.active).toBe(true)
    found.length = 0
    a.announce()
    b.announce()
    c.announce()
    const tag = hex(shared).slice(0, 4)
    expect(found.sort()).toEqual([`a ← ${tag} 10.0.0.2:2222`, `b ← ${tag} 10.0.0.1:1111`])
    // 알림에 워크스페이스 ID가 그대로 들어 있지 않다
    expect(hex(beaconTag(shared, a.nonce))).not.toBe(hex(beaconTag(shared, b.nonce)))
    a.stop()
    expect(a.active).toBe(false)
    expect(h.socks).toHaveLength(2)
  })

  it('이 앱의 알림이 아닌 것은 넘긴다', () => {
    const h = hub()
    const found: unknown[] = []
    const lan = new LanDiscovery({ log: makeLogger().module('net'), socket: h.make('10.0.0.1') })
    lan.start(1, { workspaces: () => [id16('w')], found: (...a) => found.push(a) })
    const send = (b: Uint8Array) => h.socks[0].onMessage!(Buffer.from(b), { address: '10.0.0.9' })
    send(new Uint8Array([1, 2, 3]))
    send(toCbor(['wa1', new Uint8Array(8), 70000, []]))
    send(toCbor(['wa1', new Uint8Array(8), 80, 'x']))
    send(toCbor(['zz', new Uint8Array(8), 80, [beaconTag(id16('w'), new Uint8Array(8))]]))
    send(new Uint8Array(5000))
    expect(found).toHaveLength(0)
    send(toCbor(['wa1', new Uint8Array(8), 80, [beaconTag(id16('w'), new Uint8Array(8))]]))
    expect(found).toHaveLength(1)
  })

  it('NET-0010 멀티캐스트 그룹에 들지 못하면 탐색 없이 계속한다', () => {
    const h = hub()
    const logger = makeLogger()
    const lan = new LanDiscovery({ log: logger.module('net'), socket: h.make('10.0.0.1', { failJoin: true }) })
    lan.start(1, { workspaces: () => [id16('w')], found: () => {} })
    expect(lan.active).toBe(false)
    expect(logger.query({ code: 'NET-0010' })).toHaveLength(1)
    lan.announce() // 던지지 않는다
  })
})
