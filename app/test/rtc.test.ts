// WebRTC 연결: 연결 서버 설정(관리자가 정하고 멤버가 받음), 시그널 형식, 시그널 허브, 실제 WebRTC 연결로 동기화.
// 네트워크는 127.0.0.1만 쓴다: 허브는 127.0.0.1에 띄우고, WebRTC는 연결 후보를 127.0.0.1에서만 모으며 STUN을 쓰지 않는다(pub: false).
import { afterAll, describe, expect, it } from 'vitest'
import type { ChatPage, InviteInfo, NetServers, WorkspaceInfo } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { boxFromSeed, randomKey, signerFromSeed, x25519Public } from '../src/main/format/crypto'
import { formatInvite, openInviteToken, parseInvite, sealInviteToken } from '../src/main/format/invite'
import { joinKind, makeKnock, openJoinAnswer, openJoinOffer, readKnock, sealJoinAnswer, sealJoinOffer } from '../src/main/format/joinsig'
import { admissionSecrets } from '../src/main/format/members'
import { checkNet, iceServers, parseHub, parseStun, parseTurn, PUBLIC_STUN } from '../src/main/format/netconf'
import { openSignal, sealSignal, signalEpoch, signalKeyOf } from '../src/main/format/signal'
import { toCbor } from '../src/main/format/wire'
import { HubClient } from '../src/main/net/hub'
import { answerRtc, loadRtc, offerRtc, rtcBinding, type RtcLib } from '../src/main/net/rtc'
import { startHub, type Hub } from '../src/hub/server'
import { hubRoom, hubTag, netDoc } from '../src/main/sync/rtc'
import { team, world, type App } from './app-helpers'
import { makeLogger, tmp } from './helpers'
import { id16, seed } from './sync-helpers'

const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    if (e instanceof AppError) return { code: e.code, ...e.context }
    throw e
  }
  return undefined
}

const until = async (what: string, ok: () => boolean | Promise<boolean>, step?: () => void | Promise<void>, ms = 20_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    await step?.()
    if (await ok()) return
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`시간 안에 되지 않음: ${what}`)
}

const hubs: Hub[] = []
afterAll(async () => {
  for (const h of hubs.splice(0)) await h.close()
  ;(await loadRtc()).cleanup?.()
})

describe('연결 서버 주소', () => {
  it('STUN, TURN, 허브 주소를 읽는다', () => {
    expect(parseStun('stun:stun.example.com')).toEqual({ hostname: 'stun.example.com', port: 3478 })
    expect(parseStun('stun:[::1]:3479')).toEqual({ hostname: '::1', port: 3479 })
    expect(parseTurn({ u: 'turn:turn.example.com?transport=tcp', n: 'u', p: 'p' })).toEqual({ hostname: 'turn.example.com', port: 3478, username: 'u', password: 'p', relayType: 'TurnTcp' })
    expect(parseTurn({ u: 'turns:10.0.0.5' })).toMatchObject({ hostname: '10.0.0.5', port: 5349, relayType: 'TurnTls' })
    expect(parseHub('wss://hub.example.com/k')?.host).toBe('hub.example.com')
    for (const bad of ['stun.example.com', 'stun:', 'stun:a b', 'stun:host:70000', 'turn:host']) expect(parseStun(bad)).toBeUndefined()
    expect(parseHub('https://hub.example.com')).toBeUndefined()
    expect(parseHub('wss://user:pw@hub.example.com')).toBeUndefined()
  })

  it('NET-0025 틀린 줄을 알려 준다. 공개 STUN은 켰을 때만 넣는다', () => {
    expect(checkNet({ stun: ['stun:a.example.com'], turn: [{ u: 'turn' }], hub: [], pub: true })).toEqual({ field: 'turn', index: 0 })
    expect(checkNet({ stun: [], turn: [], hub: [{ u: 'http://x' }], pub: true })).toEqual({ field: 'hub', index: 0 })
    expect(iceServers({ stun: ['stun:a.example.com'], turn: [], hub: [], pub: false })).toEqual([{ hostname: 'a.example.com', port: 3478 }])
    expect(iceServers({ stun: [], turn: [], hub: [], pub: true })).toHaveLength(PUBLIC_STUN.length)
  })
})

describe('시그널 형식', () => {
  const ws = id16('ws')
  const dev = signerFromSeed(seed('dev:s'))
  const key = signalKeyOf(randomKey())
  const sig = { ws, from: dev.publicKey, to: seed('to'), sid: seed('sid').subarray(0, 8), k: 'offer' as const, sdp: 'v=0', at: 5 }

  it('잠그고 서명한 것을 풀고 확인한다', () => {
    const raw = sealSignal(dev, key, 3, sig)
    expect(signalEpoch(raw)).toBe(3)
    expect(openSignal(raw, key, ws)).toEqual(sig)
  })

  it('NET-0022 다른 키, 다른 워크스페이스, 다른 기기의 서명, 모양이 틀린 것은 버린다', () => {
    const raw = sealSignal(dev, key, 1, sig)
    expect(codeOf(() => openSignal(raw, signalKeyOf(randomKey()), ws))).toMatchObject({ code: 'NET-0022', reason: 'seal' })
    expect(codeOf(() => openSignal(raw, key, id16('other')))).toMatchObject({ code: 'NET-0022', reason: 'seal' })
    // 남의 기기 키를 보낸 이로 적고 서명한 것
    const forged = sealSignal(signerFromSeed(seed('dev:x')), key, 1, sig)
    expect(codeOf(() => openSignal(forged, key, ws))).toMatchObject({ code: 'NET-0022', reason: 'sig' })
    expect(codeOf(() => signalEpoch(toCbor({ e: 0, c: new Uint8Array(4) })))).toMatchObject({ code: 'NET-0022', reason: 'shape' })
    expect(codeOf(() => signalEpoch(new Uint8Array(30_000)))).toMatchObject({ code: 'NET-0022', reason: 'size' })
    expect(codeOf(() => openSignal(sealSignal(dev, key, 1, { ...sig, sdp: undefined }), key, ws))).toMatchObject({ code: 'NET-0022', reason: 'shape' })
  })

  it('연결 값은 양쪽 지문에서 나오고 순서가 있다', () => {
    const a = 'v=0\r\na=fingerprint:sha-256 AA:BB\r\n'
    const b = 'v=0\r\na=fingerprint:sha-256 CC:DD\r\n'
    expect(rtcBinding(a, b)).toHaveLength(32)
    expect(Buffer.from(rtcBinding(a, b)!).equals(Buffer.from(rtcBinding(b, a)!))).toBe(false)
    expect(rtcBinding('v=0', b)).toBeUndefined()
  })
})

describe('WebRTC 연결 계층', () => {
  it('제안과 답을 맞바꾸면 연결이 열리고 양쪽의 연결 값이 같다. 큰 메시지는 나눠 보내고 다시 붙인다', async () => {
    const lib = await loadRtc()
    const o = { ice: [], via: 'rtc', remote: 'x', timeoutMs: 10_000, bindAddress: '127.0.0.1' }
    const A = offerRtc(lib, o)
    const B = answerRtc(lib, o, await A.sdp)
    A.accept(await B.sdp)
    const [la, lb] = await Promise.all([A.link, B.link])
    expect(Buffer.from(la.binding).equals(Buffer.from(lb.binding))).toBe(true)
    expect([la.initiator, lb.initiator]).toEqual([true, false])
    const got: unknown[] = []
    lb.onMessage = (m) => got.push(m)
    la.send({ t: 'hello', n: 1 })
    la.send({ t: 'big', b: new Uint8Array(300_000).fill(7) })
    await until('받음', () => got.length === 2)
    expect(got[0]).toEqual({ t: 'hello', n: 1 })
    expect((got[1] as { b: Uint8Array }).b).toHaveLength(300_000)
    la.close()
    lb.close()
  }, 30_000)

  it('NET-0020 답이 오지 않으면 시간이 다 되어 실패하고, 지문이 없는 답은 받지 않는다', async () => {
    const lib = await loadRtc()
    const o = { ice: [], via: 'rtc', remote: 'x', timeoutMs: 300, bindAddress: '127.0.0.1' }
    const A = offerRtc(lib, o)
    await A.sdp
    await expect(A.link).rejects.toMatchObject({ code: 'NET-0020', context: { reason: 'timeout' } })
    const B = offerRtc(lib, { ...o, timeoutMs: 10_000 })
    await B.sdp
    B.accept('v=0\r\n')
    await expect(B.link).rejects.toMatchObject({ code: 'NET-0020', context: { reason: 'gather' } })
  }, 30_000)
})

describe('시그널 허브', () => {
  it('같은 방의 기기를 알려 주고 내용을 전한다. 방과 표만 보고 내용은 모른다', async () => {
    const hub = await startHub({ port: 0, host: '127.0.0.1', token: 'tok' })
    hubs.push(hub)
    const log = makeLogger()
    const url = `ws://127.0.0.1:${hub.port}`
    const room = hubRoom(id16('ws'))
    const [ta, tb] = [hubTag(room, seed('a')), hubTag(room, seed('b'))]
    const got: { peers: string[][]; msgs: [string, Uint8Array][] } = { peers: [], msgs: [] }
    const a = new HubClient(url, 'tok', 0, log.module('sync'), () => {})
    const b = new HubClient(url, 'tok', 0, log.module('sync'), () => {})
    a.join(room, ta, { peers: () => {}, message: () => {} })
    b.join(room, tb, { peers: (t) => got.peers.push(t), message: (f, d) => got.msgs.push([f, d]) })
    await until('둘 다 방에 있음', () => got.peers.some((p) => p.length === 2))
    expect(a.to(room, Buffer.from(tb).toString('hex'), new Uint8Array([7, 8]))).toBe(true)
    await until('전달', () => got.msgs.length === 1)
    expect(got.msgs[0]).toEqual([Buffer.from(ta).toString('hex'), new Uint8Array([7, 8])])
    a.close()
    await until('나간 것을 알림', () => got.peers.at(-1)?.length === 1)
    b.close()
    expect(log.query({ event: 'hub.connected' })).toHaveLength(2)
  })

  it('NET-0021 토큰이 틀리면 허브가 받지 않는다', async () => {
    const hub = await startHub({ port: 0, host: '127.0.0.1', token: 'tok' })
    hubs.push(hub)
    const log = makeLogger()
    const c = new HubClient(`ws://127.0.0.1:${hub.port}`, 'nope', 2, log.module('sync'), () => {})
    await until('거부', () => c.lastError !== undefined)
    expect(c.lastError).toMatchObject({ code: 'NET-0021', context: { reason: 'auth', hub: 2 } })
    expect(log.query({ event: 'hub.failed' })[0]).toMatchObject({ code: 'NET-0021' })
    c.close()
    // 열리지 않는 주소
    const d = new HubClient('ws://127.0.0.1:1', undefined, 0, log.module('sync'), () => {})
    await until('연결 실패', () => d.lastError !== undefined)
    expect(d.lastError?.context.reason).toBe('connect')
    d.close()
  })
})

describe('연결 서버 설정', () => {
  const input = { stun: ['stun:stun.example.com:3478'], turn: [{ u: 'turn:turn.example.com:3478', n: 'kim', p: 'secret-1' }], hub: [{ u: 'wss://hub.example.com', t: 'tok-1' }], pub: false }

  it('관리자가 정하면 멤버가 자동으로 받는다. 비밀번호와 토큰은 화면에 주지 않는다', async () => {
    const { a, b, ws, sync } = await team()
    const v = await a.run<NetServers>('sync.setNetConfig', { ws, ...input })
    expect(v).toMatchObject({ stun: input.stun, turn: [{ u: input.turn[0].u, n: 'kim', hasPass: true }], hub: [{ u: input.hub[0].u, hasToken: true }], pub: false, canEdit: true, by: 'a' })
    expect(JSON.stringify(v)).not.toContain('secret-1')
    expect(JSON.stringify(v)).not.toContain('tok-1')
    await sync()
    const got = await b.run<NetServers>('sync.netConfig', { ws })
    expect(got).toMatchObject({ stun: input.stun, hub: [{ hasToken: true }], pub: false, canEdit: false, by: 'a' })
    // 멤버의 기기가 실제로 쓰는 설정에는 비밀번호가 있다
    expect(b.mgr.netConfig(ws).cfg.turn[0].p).toBe('secret-1')
    // 비밀번호를 비워 두고 저장하면 그대로 둔다
    await a.run('sync.setNetConfig', { ws, ...input, turn: [{ u: input.turn[0].u, n: 'kim' }], hub: [{ u: input.hub[0].u }], stun: [] })
    await sync()
    expect(b.mgr.netConfig(ws).cfg).toMatchObject({ stun: [], turn: [{ p: 'secret-1' }], hub: [{ t: 'tok-1' }] })
  })

  it('NET-0023 관리자가 아니면 바꾸지 못하고, NET-0025 주소의 모양이 틀리면 저장하지 않는다', async () => {
    const { a, b, ws } = await team()
    expect(await b.code('sync.setNetConfig', { ws, ...input })).toBe('NET-0023')
    expect(await a.code('sync.setNetConfig', { ws, ...input, stun: ['stun.example.com'] })).toBe('NET-0025')
    expect(a.mgr.netConfig(ws).by).toBeUndefined()
  })

  it('NET-0024 관리자가 아닌 사람이 명령을 거치지 않고 쓴 설정은 적용하지 않는다', async () => {
    const { a, b, ws, sync } = await team()
    b.ws(ws).write(netDoc(b.ws(ws).id), { k: 'net', stun: ['stun:evil.example.com'], turn: [], hub: [{ u: 'wss://evil.example.com' }], pub: false, at: 1 })
    await sync()
    expect(a.mgr.netConfig(ws).cfg).toMatchObject({ stun: [], hub: [], pub: true })
    expect(a.logger.query({ event: 'rtc.event.ignored' })[0]).toMatchObject({ code: 'NET-0024', reason: 'not-admin' })
  })

  it('앱 설정에서 WebRTC를 끄면 허브와 시도를 멈춘다', async () => {
    const { a, ws } = await team()
    expect(a.mgr.rtcStatus(ws)).toMatchObject({ enabled: false }) // 관리자를 만들 때 rtc를 주지 않았다
    const w = world({ rtc: {} })
    const x = w.mk('x')
    const info = await x.run<{ id: string }>('ws.create', { name: '팀', userName: 'x', password: '사내암호' })
    expect(x.mgr.rtcStatus(info.id)).toMatchObject({ enabled: true })
    x.mgr.setRtc(false)
    expect(x.mgr.rtcStatus(info.id)).toMatchObject({ enabled: false })
  })
})

describe('WebRTC로 동기화', () => {
  it('NET-0019 라이브러리를 불러오지 못하면 WebRTC만 쓰지 않는다', async () => {
    const lib = () => Promise.reject(new AppError('NET-0019', { platform: 'test', arch: 'test' }))
    const t = await team(['a', 'b'], ['a', 'b'], { rtc: { lib } })
    const ws = t.a.ws(t.ws)
    const key = ws.signalKey()!
    const rtc = t.a.mgr.rtc
    const st = (rtc as unknown as { states: Map<string, Parameters<typeof rtc.receive>[0]> }).states.get(t.ws)!
    const offer = { ws: ws.id, from: t.b.ws(t.ws).devPub, to: ws.devPub, sid: seed('s2').subarray(0, 8), k: 'offer' as const, sdp: 'v=0\r\na=fingerprint:sha-256 AA\r\n', at: t.clock.now() }
    rtc.receive(st, sealSignal(t.b.actor.device, key.key, key.epoch, offer), 'hub')
    await until('불러오기 실패', () => t.a.mgr.rtcStatus(t.ws).available === false)
    expect(t.a.mgr.rtcStatus(t.ws)).toMatchObject({ enabled: true, available: false, error: 'NET-0019' })
    expect(t.a.logger.query({ event: 'rtc.failed' })[0]).toMatchObject({ code: 'NET-0019', platform: 'test' })
  })

  it('끌 때 라이브러리를 정리한다. 정리하지 못하면 NET-0026', async () => {
    let cleaned = 0
    const fake = (fail: boolean) => () => Promise.resolve({ cleanup: () => { cleaned++; if (fail) throw new Error('timeout') } } as unknown as RtcLib)
    const t = await team(['a', 'b'], ['a', 'b'], { rtc: { lib: fake(false) } })
    const load = (n: App) => (n.mgr.rtc as unknown as { loadLib(): Promise<RtcLib> }).loadLib()
    t.b.mgr.rtc.shutdown() // 불러온 적이 없으면 정리하지 않는다
    expect(cleaned).toBe(0)
    await load(t.a)
    t.a.mgr.rtc.shutdown()
    t.a.mgr.rtc.shutdown() // 두 번 정리하지 않는다
    expect(cleaned).toBe(1)
    const u = await team(['a', 'b'], ['a', 'b'], { rtc: { lib: fake(true) } })
    await load(u.a)
    u.a.mgr.rtc.shutdown()
    expect(cleaned).toBe(2)
    expect(u.a.logger.query({ event: 'rtc.failed' })[0]).toMatchObject({ code: 'NET-0026' })
  })

  it('관리자가 정한 허브를 멤버가 받은 뒤에는 직접 연결 없이 WebRTC로 이어진다', async () => {
    const hub = await startHub({ port: 0, host: '127.0.0.1' })
    hubs.push(hub)
    const t = await team(['a', 'b'], ['a', 'b'], { rtc: {} })
    await t.a.run('sync.setNetConfig', { ws: t.ws, stun: [], turn: [], hub: [{ u: `ws://127.0.0.1:${hub.port}` }], pub: false })
    await t.sync()
    expect(t.b.mgr.netConfig(t.ws).cfg.hub).toHaveLength(1)
    t.wire.cut()
    for (const n of t.apps) t.wire.down.add(n.addr)
    const step = () => {
      t.clock.advance(250)
      for (const n of t.apps) n.mgr.tick(t.clock.now())
      t.wire.flush()
    }
    const rtcUp = (n: App) => (n.mgr.rtcStatus(t.ws)?.connected ?? 0) > 0
    await until('WebRTC 연결', () => rtcUp(t.a) && rtcUp(t.b), step)
    expect(t.a.mgr.rtcStatus(t.ws)).toMatchObject({ enabled: true, available: true, hubs: [{ state: 'open', error: null }], present: 1 })
    expect((await t.a.run<{ via: string }[]>('sync.peers', { ws: t.ws })).some((p) => p.via === 'rtc')).toBe(true)
    const general = (await t.a.run<{ id: string }>('chat.createChannel', { ws: t.ws, name: '일반' })).id
    await t.a.run('chat.post', { ws: t.ws, channel: general, text: 'WebRTC로 보냄' })
    // 채널과 메시지 모두 WebRTC 연결로만 온다(채널을 아직 받지 못했으면 CHAT-0001)
    const has = () => t.b.run<ChatPage>('chat.messages', { ws: t.ws, channel: general }).then((p) => p.messages.some((m) => m.text === 'WebRTC로 보냄'), () => false)
    await until('메시지 도착', has, step)
    // 로그에는 주소가 없다
    const lines = JSON.stringify([...t.a.logger.query({}), ...t.b.logger.query({})])
    expect(lines).not.toContain('127.0.0.1')
  }, 60_000)

  it('허브가 없으면 공유 폴더의 우편함으로 연결 정보를 주고받는다', async () => {
    const t = await team(['a', 'b'], ['a', 'b'], { rtc: { mailboxPollMs: 200 } })
    await t.a.run('sync.setNetConfig', { ws: t.ws, stun: [], turn: [], hub: [], pub: false })
    await t.sync()
    const dir = tmp()
    for (const n of t.apps) await n.mgr.setFolder(t.ws, dir)
    t.wire.cut()
    for (const n of t.apps) t.wire.down.add(n.addr)
    const step = () => {
      t.clock.advance(250)
      for (const n of t.apps) n.mgr.tick(t.clock.now())
      t.wire.flush()
    }
    await until('WebRTC 연결', () => (t.a.mgr.rtcStatus(t.ws)?.connected ?? 0) > 0 && (t.b.mgr.rtcStatus(t.ws)?.connected ?? 0) > 0, step, 30_000)
    expect(t.a.mgr.rtcStatus(t.ws)).toMatchObject({ folder: true, hubs: [] })
  }, 60_000)

  it('NET-0022 멤버가 아닌 기기의 시그널과 다른 키의 시그널은 버린다', async () => {
    const t = await team(['a', 'b'], ['a', 'b'], { rtc: { mailboxPollMs: 200 } })
    const ws = t.a.ws(t.ws)
    const key = ws.signalKey()!
    const rtc = t.a.mgr.rtc!
    const st = (rtc as unknown as { states: Map<string, Parameters<typeof rtc.receive>[0]> }).states.get(t.ws)!
    const stranger = signerFromSeed(seed('dev:stranger'))
    const base = { ws: ws.id, to: ws.devPub, sid: seed('s1').subarray(0, 8), k: 'offer' as const, sdp: 'v=0\r\na=fingerprint:sha-256 AA\r\n', at: t.clock.now() }
    rtc.receive(st, sealSignal(stranger, key.key, key.epoch, { ...base, from: stranger.publicKey }), 'hub')
    rtc.receive(st, sealSignal(stranger, signalKeyOf(randomKey()), key.epoch, { ...base, from: stranger.publicKey }), 'folder')
    const bdev = t.b.ws(t.ws).devPub
    rtc.receive(st, sealSignal(t.b.actor.device, key.key, key.epoch, { ...base, from: bdev, at: t.clock.now() - 3_600_000 }), 'hub')
    const rejected = t.a.logger.query({ event: 'rtc.signal.rejected' }).map((e) => (e as { reason?: string }).reason)
    expect(rejected.sort()).toEqual(['member', 'seal', 'stale'])
    expect(t.a.logger.query({ event: 'rtc.signal.rejected' })[0]).toMatchObject({ code: 'NET-0022' })
  })
})

describe('시그널 서버로 처음 참여', () => {
  const params = { N: 1 << 10, r: 8, p: 1 }

  it('예전 초대 코드도 읽고, 덧붙인 시그널 서버와 잠긴 토큰을 읽는다. SYNC-0403 덧붙인 주소가 틀리면', () => {
    const base = { ws: id16('w'), salt: id16('salt'), params }
    const old = formatInvite(base)
    expect(old.replace(/-/g, '')).toHaveLength(3 + 61)
    expect(parseInvite(old).net).toBeUndefined()
    const s = admissionSecrets('사내암호', base.salt, params)
    const tok = sealInviteToken(x25519Public(s.boxSeed), base.ws, 'tok-1')
    const code = formatInvite({ ...base, net: { u: 'wss://signal.example.com/k', pub: false, tok } })
    const back = parseInvite(code)
    expect(back).toMatchObject({ ws: base.ws, salt: base.salt, net: { u: 'wss://signal.example.com/k', pub: false } })
    expect(openInviteToken(s.boxSeed, base.ws, back.net!.tok!)).toBe('tok-1')
    expect(openInviteToken(admissionSecrets('다른암호', base.salt, params).boxSeed, base.ws, back.net!.tok!)).toBeUndefined()
    expect(parseInvite(formatInvite({ ...base, net: { u: 'ws://127.0.0.1:8787', pub: true } })).net).toEqual({ u: 'ws://127.0.0.1:8787', pub: true })
    expect(codeOf(() => parseInvite(formatInvite({ ...base, net: { u: 'http://signal.example.com', pub: true } })))).toMatchObject({ code: 'SYNC-0403', reason: 'net' })
    // 한 글자만 바꿔도 확인값이 맞지 않는다
    const i = 12
    const changed = code.slice(0, i) + (code[i] === '0' ? '1' : '0') + code.slice(i + 1)
    expect(codeOf(() => parseInvite(changed))).toMatchObject({ code: 'SYNC-0403', reason: 'check' })
  })

  it('참여용 시그널: knock에는 기기 키가 없고, 제안은 그룹 암호의 키로, 답은 제안에 든 키로 잠근다. NET-0022 다른 것', () => {
    const ws = id16('w')
    const member = signerFromSeed(seed('dev:m'))
    const joiner = signerFromSeed(seed('dev:j'))
    const s = admissionSecrets('사내암호', id16('salt'), params)
    const sid = seed('sid').subarray(0, 8)
    const k = makeKnock({ g: seed('g').subarray(0, 8), sid })
    expect(joinKind(k)).toBe('knock')
    expect(readKnock(k)).toEqual({ g: seed('g').subarray(0, 8), sid })
    // 시그널 서버가 보는 knock에는 기기 키도 워크스페이스 ID도 없다
    expect(Buffer.from(k).includes(Buffer.from(joiner.publicKey))).toBe(false)
    expect(Buffer.from(k).includes(Buffer.from(ws))).toBe(false)
    expect(codeOf(() => readKnock(toCbor({ j: 'knock', g: new Uint8Array(3), s: sid })))).toMatchObject({ code: 'NET-0022', reason: 'shape' })
    const r = randomKey()
    const tag = id16('tag')
    const o = sealJoinOffer(member, x25519Public(s.boxSeed), { ws, from: member.publicKey, tag, sid, sdp: 'v=0 offer', r, at: 2 })
    expect(joinKind(o)).toBe('offer')
    expect(openJoinOffer(o, boxFromSeed(s.boxSeed), ws)).toMatchObject({ sdp: 'v=0 offer', r, tag })
    expect(codeOf(() => openJoinOffer(o, boxFromSeed(s.boxSeed), id16('other')))).toMatchObject({ code: 'NET-0022' })
    expect(codeOf(() => openJoinOffer(o, boxFromSeed(admissionSecrets('다른암호', id16('salt'), params).boxSeed), ws))).toMatchObject({ code: 'NET-0022', reason: 'seal' })
    const a = sealJoinAnswer(joiner, r, { ws, from: joiner.publicKey, to: member.publicKey, sid, sdp: 'v=0 answer', at: 3 })
    expect(openJoinAnswer(a, r, ws)).toMatchObject({ sdp: 'v=0 answer', from: joiner.publicKey })
    expect(codeOf(() => openJoinAnswer(a, randomKey(), ws))).toMatchObject({ code: 'NET-0022', reason: 'seal' })
    // 보통 시그널은 참여용이 아니다
    expect(joinKind(sealSignal(member, randomKey(), 1, { ws, from: member.publicKey, to: joiner.publicKey, sid, k: 'offer', sdp: 'v=0', at: 1 }))).toBeUndefined()
  })

  it('초대 코드에 실린 시그널 서버로, 직접 연결 없이 참여해 키와 메시지를 받는다. NET-0027 그룹 암호가 틀리면 토큰을 풀지 못한다', async () => {
    const hub = await startHub({ port: 0, host: '127.0.0.1', token: 'hub-tok-1' })
    hubs.push(hub)
    const url = `ws://127.0.0.1:${hub.port}`
    const w = world({ rtc: {} })
    const a = w.mk('a')
    const ws = (await a.run<WorkspaceInfo>('ws.create', { name: '팀', userName: 'a', password: '사내암호' })).id
    await a.run('sync.setNetConfig', { ws, stun: [], turn: [], hub: [{ u: url, t: 'hub-tok-1' }], pub: false })
    const { invite } = await a.run<{ invite: string }>('ws.invite', { ws })
    expect(await a.run<InviteInfo>('ws.inviteInfo', { invite })).toEqual({ valid: true, hub: url, token: true })
    expect(await a.run<InviteInfo>('ws.inviteInfo', { invite: 'WS1-1234' })).toEqual({ valid: false, hub: null, token: false })
    // 같은 설정이면 같은 코드를 다시 준다
    expect((await a.run<{ invite: string }>('ws.invite', { ws })).invite).toBe(invite)
    const general = (await a.run<{ id: string }>('chat.createChannel', { ws, name: '일반' })).id
    await a.run('chat.post', { ws, channel: general, text: '시그널 서버로 받음' })

    // 틀린 암호: 토큰을 풀지 못한다(참여 자체는 다른 기기가 확인할 때 거절된다)
    const c = w.mk('c')
    await c.run('ws.join', { invite, password: '틀린암호', userName: 'c' })
    expect(c.logger.query({ event: 'ws.invite.token.failed' })[0]).toMatchObject({ code: 'NET-0027' })
    expect(c.ws(ws).meta.boot).toEqual({ u: url, pub: false })

    const b = w.mk('b')
    await b.run('ws.join', { invite, password: '사내암호', userName: 'b' })
    expect(b.ws(ws).meta.boot).toEqual({ u: url, t: 'hub-tok-1', pub: false })
    const apps = [a, b, c]
    for (const n of apps) w.wire.down.add(n.addr)
    const step = () => {
      w.clock.advance(250)
      for (const n of apps) n.mgr.tick(w.clock.now())
      w.wire.flush()
    }
    const has = () => b.run<ChatPage>('chat.messages', { ws, channel: general }).then((p) => p.messages.some((m) => m.text === '시그널 서버로 받음'), () => false)
    await until('시그널 서버로 참여하고 메시지 받기', has, step, 45_000)
    expect(b.ws(ws).phase()).toBe('active')
    expect((await b.run<{ via: string }[]>('sync.peers', { ws })).map((p) => p.via)).toEqual(['rtc'])
    // 관리자의 설정을 받은 뒤에는 그것을 쓴다
    expect(b.mgr.netConfig(ws).by).toBe(a.mgr.netConfig(ws).by)
    expect(b.mgr.netConfig(ws).by).toBeDefined()
    expect(c.ws(ws).phase()).not.toBe('active')
    // 로그에는 주소와 토큰이 없다
    const lines = JSON.stringify([...a.logger.query({}), ...b.logger.query({}), ...c.logger.query({})])
    expect(lines).not.toContain('127.0.0.1')
    expect(lines).not.toContain('hub-tok-1')
  }, 60_000)

  it('NET-0025 참여할 때 적은 시그널 서버 주소가 틀리면 참여하지 않는다. 빈 칸이면 쓰지 않는다', async () => {
    const w = world()
    const a = w.mk('a')
    const ws = (await a.run<WorkspaceInfo>('ws.create', { name: '팀', userName: 'a', password: '사내암호' })).id
    await a.run('sync.setNetConfig', { ws, stun: [], turn: [], hub: [{ u: 'wss://signal.example.com' }], pub: true })
    const { invite } = await a.run<{ invite: string }>('ws.invite', { ws })
    const b = w.mk('b')
    expect(await b.code('ws.join', { invite, password: '사내암호', userName: 'b', hub: 'signal.example.com' })).toBe('NET-0025')
    expect(await b.run<unknown[]>('ws.list')).toEqual([])
    await b.run('ws.join', { invite, password: '사내암호', userName: 'b', hub: '' })
    expect(b.ws(ws).meta.boot).toBeUndefined()
  })
})
