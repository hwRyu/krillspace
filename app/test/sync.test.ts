// 워크스페이스 엔진과 피어 사이의 교환. 연결은 메모리 안의 연결망으로 대신한다(실제 TLS는 net.test.ts).
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeChange } from '../src/main/format/change'
import { hex } from '../src/main/format/crypto'
import { formatInvite, parseInvite } from '../src/main/format/invite'
import { makeAdmin, type AdminAction } from '../src/main/format/members'
import { parseAddr } from '../src/main/sync/manager'
import { LocalBox } from '../src/main/sync/local'
import { RecordLog } from '../src/main/sync/records'
import { PENDING_MAX, Workspace, type Applied } from '../src/main/sync/workspace'
import { makeLogger, sleep, tmp } from './helpers'
import { Clock, PARAMS, VERSIONS, Wire, actor, attest, codeOf, id16, node, settle, type Actor, type Node } from './sync-helpers'

const DOC = id16('doc')
const msg = (text: string) => ({ k: 'msg' as const, ch: id16('ch'), seg: '2026-12', text, at: 1 })

function solo(name = 'admin', root = join(tmp(), 'workspaces')) {
  const a = actor(name)
  const logger = makeLogger()
  const deps = { root, device: a.device, log: logger.module('sync') }
  return { a, logger, deps, root }
}
const create = (s: ReturnType<typeof solo>) => Workspace.create(s.deps, s.a.me, { name: '팀', userName: '관리자', password: '사내암호', params: PARAMS })

/** 참여한 기기가 관리 기록과 키를 받는다(연결 없이 손으로: 연결돼 있으면 세션이 하는 일) */
function enroll(ws: Workspace, w: Workspace, who: Actor) {
  for (const raw of ws.members.records()) w.receiveAdmin(raw)
  ws.receiveReg(w.ownReg()!)
  w.acceptKeys(ws.keysFor(who.device.publicKey, w.missingKeys()))
  expect(w.missingKeys()).toEqual([])
}

/** 관리자 기기로 관리 기록을 만들어 그 워크스페이스에 넣는다(관리 화면은 아직 없다) */
function adminAct(ws: Workspace, admin: Actor, action: AdminAction) {
  const n = ws.members.length
  const rec = makeAdmin(admin.device, { ws: ws.id, seq: n + 1, prev: ws.members.hashAt(n)!, action })
  expect(ws.receiveAdmin(rec.raw).status).toBe('added')
  return rec
}

describe('초대 코드', () => {
  it('워크스페이스 ID, 소금, 조건을 담고 다시 읽으면 같다', () => {
    const inv = { ws: id16('w'), salt: id16('s'), params: { N: 1 << 15, r: 8, p: 1 } }
    const text = formatInvite(inv)
    expect(text).toMatch(/^WS1(-[0-9A-Z]{1,4})+$/)
    const back = parseInvite(text.toLowerCase().replace(/-/g, ' '))
    expect(hex(back.ws)).toBe(hex(inv.ws))
    expect(hex(back.salt)).toBe(hex(inv.salt))
    expect(back.params).toEqual(inv.params)
  })

  it('SYNC-0403 모양, 글자, 확인값이 틀리면 거부한다', () => {
    const text = formatInvite({ ws: id16('w'), salt: id16('s'), params: PARAMS })
    const reason = (s: string) => {
      try {
        parseInvite(s)
      } catch (e) {
        return [(e as { code: string }).code, (e as { context: { reason: string } }).context.reason]
      }
      return undefined
    }
    expect(reason('WS1-ABCD')).toEqual(['SYNC-0403', 'shape'])
    expect(reason(text.slice(0, -1) + 'U')).toEqual(['SYNC-0403', 'char'])
    const flipped = text.slice(0, 5) + (text[5] === '7' ? '8' : '7') + text.slice(6)
    expect(reason(flipped)).toEqual(['SYNC-0403', 'check'])
  })
})

describe('워크스페이스', () => {
  it('만들면 바로 쓸 수 있고, 다시 열어도 기록이 그대로다', () => {
    const s = solo()
    const ws = create(s)
    expect(ws.phase()).toBe('active')
    expect(ws.name).toBe('팀')
    expect(hex(parseInvite(ws.invite()!).ws)).toBe(ws.hex)
    const a1 = ws.write(DOC, msg('하나'))
    const a2 = ws.write(DOC, msg('둘'))
    expect([a1.change.seq, a2.change.seq]).toEqual([1, 2])
    expect(a2.change.clock).toBeGreaterThan(a1.change.clock)

    const seen: Applied[] = []
    const again = Workspace.open({ ...s.deps, attach: (w) => w.on({ change: (a) => seen.push(a) }) }, ws.hex)
    expect(again.phase()).toBe('active')
    // 관리 기록은 둘이다: 만들기와 첫 워크스페이스 키
    expect(again.summary()).toMatchObject({ admin: 2, docs: 1, changes: 2, epoch: 1, keysMissing: 0 })
    // 보관된 변경은 replay로 다시 온다
    expect(seen.map((a) => [a.change.seq, a.replay, a.local])).toEqual([
      [1, true, true],
      [2, true, true],
    ])
    expect(again.write(DOC, msg('셋')).change.seq).toBe(3)
    // 그룹 암호와 복구 키는 어디에도 남지 않는다
    const files = readdirSync(join(s.root, ws.hex)).filter((f) => statSync(join(s.root, ws.hex, f)).isFile())
    for (const f of files) expect(readFileSync(join(s.root, ws.hex, f)).includes('사내암호')).toBe(false)
  })

  it('SYNC-0406 참여한 뒤 멤버 목록을 받기 전에는 쓸 수 없다', () => {
    const admin = solo()
    const ws = create(admin)
    const b = solo('b')
    const joined = Workspace.join(b.deps, b.a.me, { invite: ws.invite()!, password: '사내암호', userName: '비' })
    expect(joined.phase()).toBe('joining')
    expect(codeOf(() => joined.write(DOC, msg('x')))).toBe('SYNC-0406')
    // 관리 기록을 받으면 등록이 확인되어 쓸 수 있다
    for (const raw of ws.members.records()) joined.receiveAdmin(raw)
    expect(joined.phase()).toBe('active')
    expect(s_log(b.logger, 'ws.admitted')).toHaveLength(1)
  })

  it('STORE-0005 쓰다 끊긴 기록 파일은 온전한 곳까지만 남긴다', () => {
    const s = solo()
    const ws = create(s)
    ws.write(DOC, msg('하나'))
    ws.write(DOC, msg('둘'))
    const file = join(s.root, ws.hex, 'docs', `${hex(DOC)}.log`)
    truncateSync(file, statSync(file).size - 5)
    const again = Workspace.open(s.deps, ws.hex)
    expect(again.summary().changes).toBe(1)
    expect(s.logger.query({ code: 'STORE-0005' })).toHaveLength(1)
    // 잘린 번호를 다시 쓴다
    expect(again.write(DOC, msg('둘 다시')).change.seq).toBe(2)
    expect(Workspace.open(s.deps, ws.hex).summary().changes).toBe(2)
  })

  it('STORE-0007 밖에서 고쳐진 기록은 다시 확인에서 빼고 파일을 고쳐 쓴다', () => {
    const s = solo()
    const ws = create(s)
    ws.write(DOC, msg('하나'))
    ws.write(DOC, msg('둘'))
    const file = join(s.root, ws.hex, 'docs', `${hex(DOC)}.log`)
    const size = statSync(file).size
    // 이 기기의 키로 잠근 파일 안에서 둘째 기록의 서명을 고친다
    const log = new RecordLog(file, 'doc', s.logger.module('test'), new LocalBox(s.a.device.storageKey), `${ws.hex}/doc/${hex(DOC)}`)
    const raws = log.load()
    raws[1] = Uint8Array.from(raws[1])
    raws[1][raws[1].length - 3] ^= 0xff
    log.rewrite(raws)
    expect(statSync(file).size).toBe(size)
    const again = Workspace.open(s.deps, ws.hex)
    expect(again.summary().changes).toBe(1)
    expect(s.logger.query({ code: 'STORE-0007' })).toHaveLength(1)
    expect(statSync(file).size).toBeLessThan(size)
  })

  it('STORE-0008 이 기기의 키로 풀리지 않는 보관 기록은 빼고, 설정이 풀리지 않으면 열지 않는다', () => {
    const s = solo()
    const ws = create(s)
    ws.write(DOC, msg('하나'))
    ws.write(DOC, msg('둘'))
    const file = join(s.root, ws.hex, 'docs', `${hex(DOC)}.log`)
    const bytes = readFileSync(file)
    bytes[bytes.length - 3] ^= 0xff // 둘째 기록의 암호문
    writeFileSync(file, bytes)
    const again = Workspace.open(s.deps, ws.hex)
    expect(again.summary().changes).toBe(1)
    expect(s.logger.query({ code: 'STORE-0008' })).toHaveLength(1)
    expect(s.logger.query({ code: 'STORE-0007' })).toHaveLength(0)
    expect(statSync(file).size).toBeLessThan(bytes.length)
    // 다른 기기의 키로는 아무것도 풀리지 않는다: 설정 파일에서 멈춘다
    const thief = solo('thief', s.root)
    expect(codeOf(() => Workspace.open(thief.deps, ws.hex))).toBe('STORE-0008')
    expect(thief.logger.query({ code: 'STORE-0008' })).toHaveLength(1)
  })

  it('보관하는 파일에 내용과 이름이 평문으로 남지 않고, 암호화 전에 쓴 평문 파일은 읽은 뒤 잠가서 다시 쓴다', () => {
    const s = solo()
    const ws = create(s)
    const applied = ws.write(DOC, msg('비밀 이야기'))
    const dir = join(s.root, ws.hex)
    const files = ['meta.json', 'admin.log', 'regs.log', 'keys.json', join('docs', `${hex(DOC)}.log`)].filter((f) => f !== 'regs.log' || ws.members.regIds().length > 0)
    const leak = (needle: string) => files.filter((f) => readFileSync(join(dir, f)).includes(Buffer.from(needle)))
    expect(leak('비밀 이야기')).toEqual([])
    expect(leak('관리자')).toEqual([])
    expect(leak('팀')).toEqual([])
    // 다른 기기로 가는 바이트에도 내용이 없다(워크스페이스 키로 암호화)
    expect(Buffer.from(applied.raw).includes(Buffer.from('비밀 이야기'))).toBe(false)
    expect(applied.change.payload).toMatchObject({ k: 'msg', text: '비밀 이야기' })

    // 암호화 전의 파일: 기록을 길이만 붙여 평문으로 쓰던 때의 모양
    const plainLog = (raws: Uint8Array[]) =>
      Buffer.concat(
        raws.flatMap((r) => {
          const len = Buffer.alloc(4)
          len.writeUInt32BE(r.length)
          return [len, Buffer.from(r)]
        }),
      )
    writeFileSync(join(dir, 'admin.log'), plainLog(ws.members.records()))
    writeFileSync(join(dir, 'docs', `${hex(DOC)}.log`), plainLog(ws.docRaws(DOC)))
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({ v: 1, id: ws.hex, userName: '관리자', createdAt: 1, peers: [], aiAccess: false, lastRead: {} }))
    expect(leak('관리자').sort()).toEqual(['admin.log', 'meta.json'])
    const again = Workspace.open(s.deps, ws.hex)
    expect(again.summary()).toMatchObject({ admin: 2, changes: 1 })
    expect(again.meta.userName).toBe('관리자')
    expect(leak('관리자')).toEqual([])
    expect(s.logger.query({ event: 'sync.store.sealed' }).length).toBe(2)
    expect(Workspace.open(s.deps, ws.hex).summary()).toMatchObject({ admin: 2, changes: 1 })
  })

  it('STORE-0004 기록 파일을 읽지 못하면 열지 않는다', () => {
    const s = solo()
    const ws = create(s)
    const file = join(s.root, ws.hex, 'admin.log')
    rmSync(file)
    mkdirSync(file)
    expect(codeOf(() => Workspace.open(s.deps, ws.hex))).toBe('STORE-0004')
    expect(s.logger.query({ code: 'STORE-0004' })).toHaveLength(1)
  })

  it('STORE-0006 디스크에 내리지 못한 자기 변경은 없던 것으로 한다', () => {
    const s = solo()
    const ws = create(s)
    const docs = join(s.root, ws.hex, 'docs')
    writeFileSync(docs, 'x') // 폴더가 있어야 할 자리에 파일
    const seen: Applied[] = []
    ws.on({ change: (a) => seen.push(a) })
    expect(codeOf(() => ws.write(DOC, msg('하나')))).toBe('STORE-0006')
    expect(seen).toHaveLength(0)
    rmSync(docs)
    // 같은 번호를 다시 쓴다(보내지 않은 변경이므로 체인이 갈라지지 않는다)
    expect(ws.write(DOC, msg('하나')).change.seq).toBe(1)
  })

  it('SYNC-0408 보류가 한도를 넘으면 오래된 것부터 버린다', () => {
    const s = solo()
    const ws = create(s)
    // 앞 변경이 없는 변경(2번부터)만 계속 온다
    let prev = id16('none')
    for (let seq = 2; seq <= PENDING_MAX + 4; seq++) {
      const c = makeChange(s.a.device, { ws: ws.id, doc: DOC, seq, prev: Buffer.concat([prev, prev]), m: 1, clock: seq, payload: msg('x') })
      prev = c.hash.subarray(0, 16)
      expect(ws.receive(c.raw).status).toBe('pending')
    }
    expect(ws.summary().pending).toBe(PENDING_MAX)
    expect(ws.counters.dropped).toBe(3)
    expect(s.logger.query({ code: 'SYNC-0408' }).length).toBeGreaterThan(0)
  })

  it('앞 변경이 나중에 와도 이어 붙인다', () => {
    const s = solo()
    const ws = create(s)
    const other = solo('b') // 변경을 만들어 내는 데만 쓰는 다른 멤버
    const src = Workspace.join(other.deps, other.a.me, { invite: ws.invite()!, password: '사내암호', userName: '비' })
    enroll(ws, src, other.a)
    const made = [1, 2, 3].map((i) => src.write(DOC, msg(`m${i}`)))
    expect(ws.receive(made[2].raw).status).toBe('pending')
    expect(ws.receive(made[1].raw).status).toBe('pending')
    expect(ws.receive(made[0].raw).status).toBe('applied')
    expect(ws.summary()).toMatchObject({ changes: 3, pending: 0 })
  })

  it('폐기 기록을 먼저 받든 나중에 받든 남는 변경이 같다', () => {
    const admin = solo()
    const ws = create(admin)
    const b = solo('b')
    const wb = Workspace.join(b.deps, b.a.me, { invite: ws.invite()!, password: '사내암호', userName: '비' })
    enroll(ws, wb, b.a)
    const c1 = wb.write(DOC, msg('인정'))
    const c2 = wb.write(DOC, msg('폐기 뒤'))
    const len = ws.members.length
    const revoke = makeAdmin(admin.a.device, { ws: ws.id, seq: len + 1, prev: ws.members.hashAt(len)!, action: { k: 'revoke', dev: b.a.device.publicKey, caps: [[b.a.device.publicKey, DOC, 1, c1.hash]] } })

    const tips = (w: Workspace) => w.have().map(([d, t]) => [hex(d), t.map(([dev, seq]) => [hex(dev), seq])])
    // 가: 변경 둘을 받은 뒤 폐기 기록
    const first = solo('x')
    const wx = Workspace.join(first.deps, first.a.me, { invite: ws.invite()!, password: '사내암호', userName: '엑스' })
    let rebuilt = 0
    wx.on({ rebuilt: () => rebuilt++ })
    enroll(ws, wx, first.a)
    wx.receiveReg(wb.ownReg()!)
    expect(wx.receive(c1.raw).status).toBe('applied')
    expect(wx.receive(c2.raw).status).toBe('applied')
    expect(wx.receiveAdmin(revoke.raw).status).toBe('added')
    expect(rebuilt).toBe(1)
    // 나: 폐기 기록을 받은 뒤 변경 둘
    const second = solo('y')
    const wy = Workspace.join(second.deps, second.a.me, { invite: ws.invite()!, password: '사내암호', userName: '와이' })
    enroll(ws, wy, second.a)
    wy.receiveReg(wb.ownReg()!)
    wy.receiveAdmin(revoke.raw)
    expect(wy.receive(c1.raw).status).toBe('applied')
    expect(wy.receive(c2.raw).status).toBe('rejected')

    expect(tips(wx)).toEqual(tips(wy))
    expect(tips(wx)).toEqual([[hex(DOC), [[hex(b.a.device.publicKey), 1]]]])
    expect(first.logger.query({ event: 'sync.rebuilt' })).toHaveLength(1)
    // 다시 열어도 같다
    expect(tips(Workspace.open(first.deps, ws.hex))).toEqual(tips(wy))
  })
})

const s_log = (logger: ReturnType<typeof makeLogger>, event: string) => logger.query({ event })

// ------------------------------------------------------------------------------------------------

function trio() {
  const wire = new Wire()
  const clock = new Clock()
  return { wire, clock, mk: (name: string, opts: Parameters<typeof node>[3] = {}) => node(wire, clock, name, opts) }
}
const make = (n: Node) => n.mgr.create({ name: '팀', userName: n.actor.name, password: '사내암호' })
const joinTo = (n: Node, ws: Workspace, peer: Node, password = '사내암호') => n.mgr.join({ invite: ws.invite()!, password, userName: n.actor.name, peer: peer.addr })
const texts = (ws: Workspace) =>
  [...ws.changes()]
    .flatMap((d) => d.raws)
    .length

describe('피어와의 교환', () => {
  it('초대 코드와 암호로 참여하면 멤버 목록과 변경을 받고, 그 뒤의 변경은 양쪽으로 오간다', async () => {
    const t = trio()
    const a = t.mk('a')
    const b = t.mk('b')
    const wa = make(a)
    wa.write(DOC, msg('참여 전'))
    const wb = joinTo(b, wa, a)
    expect(wb.phase()).toBe('joining')
    await settle(t.wire, [a, b], t.clock)

    expect(wb.phase()).toBe('active')
    expect(wb.name).toBe('팀')
    expect(wb.members.users().map((u) => u.name).sort()).toEqual(['a', 'b'])
    expect(wa.members.users()).toHaveLength(2)
    expect(texts(wb)).toBe(1)
    expect(a.mgr.peerCount(wa)).toEqual({ connected: 1, synced: 1 })
    expect(b.mgr.peerCount(wb)).toEqual({ connected: 1, synced: 1 })

    const got: string[] = []
    wa.on({ change: (c) => got.push(`${c.local}:${c.change.payload.k}`) })
    wb.write(DOC, msg('b가 씀'))
    wa.write(DOC, msg('a가 씀'))
    await settle(t.wire, [a, b], t.clock, 2)
    expect(texts(wa)).toBe(3)
    expect(texts(wb)).toBe(3)
    expect(got.sort()).toEqual(['false:msg', 'true:msg'])
    await sleep(60) // 상태 알림은 모아서 보낸다
    expect(b.changed).toContain(wb.hex)
    // 로그에 암호, 초대 코드, 주소가 없다
    const logs = JSON.stringify([...a.logger.query({ limit: 2000 }), ...b.logger.query({ limit: 2000 })])
    for (const secret of ['사내암호', wa.invite()!, a.addr, 'b가 씀']) expect(logs.includes(secret)).toBe(false)
  })

  it('NET-0007 SYNC-0405 암호가 틀리면 받아 주지 않고, 암호를 다시 넣으면 참여한다', async () => {
    const t = trio()
    const a = t.mk('a')
    const b = t.mk('b')
    const wa = make(a)
    const wb = joinTo(b, wa, a, '틀린암호')
    await settle(t.wire, [a, b], t.clock)
    expect(wb.phase()).toBe('refused')
    expect(codeOf(() => wb.write(DOC, msg('x')))).toBe('SYNC-0405')
    expect(a.logger.query({ code: 'NET-0007' })).toHaveLength(1)
    expect(b.logger.query({ code: 'SYNC-0303' })[0]).toMatchObject({ remote: 'NET-0007' })
    expect(b.logger.query({ code: 'SYNC-0405' })).toHaveLength(1)
    // 받아 주지 않은 등록 기록은 남기지 않는다
    expect(wa.members.regIds()).toHaveLength(0)
    expect(wa.members.users()).toHaveLength(1)

    b.mgr.rejoin(wb.hex, '사내암호')
    await settle(t.wire, [a, b], t.clock)
    expect(wb.phase()).toBe('active')
    expect(wa.members.users()).toHaveLength(2)
  })

  it('직접 연결되지 않은 기기의 변경도 가운데 기기를 거쳐 온다', async () => {
    const t = trio()
    const [a, b, c] = [t.mk('a'), t.mk('b'), t.mk('c')]
    const wa = make(a)
    const wb = joinTo(b, wa, a)
    await settle(t.wire, [a, b], t.clock)
    const wc = joinTo(c, wb, b) // c는 b의 주소만 안다
    await settle(t.wire, [a, b, c], t.clock)
    expect(wc.phase()).toBe('active')
    expect(wa.members.users()).toHaveLength(3)

    wc.write(DOC, msg('c가 씀'))
    wa.write(DOC, msg('a가 씀'))
    await settle(t.wire, [a, b, c], t.clock, 2)
    expect([texts(wa), texts(wb), texts(wc)]).toEqual([2, 2, 2])
    expect(a.mgr.peerCount(wa).connected).toBe(1)
  })

  it('꺼져 있던 동안의 변경은 다시 켰을 때 빠진 것만 받는다', async () => {
    const t = trio()
    const a = t.mk('a')
    let b = t.mk('b')
    const wa = make(a)
    let wb = joinTo(b, wa, a)
    await settle(t.wire, [a, b], t.clock)
    wb.write(DOC, msg('b 1'))
    await settle(t.wire, [a, b], t.clock, 2)
    await b.mgr.shutdown()
    t.wire.flush()
    wa.write(DOC, msg('a 1'))
    wa.write(id16('doc2'), msg('a 2'))

    b = t.mk('b', { root: b.root })
    wb = b.mgr.get(wa.hex)
    expect(texts(wb)).toBe(1)
    t.clock.advance(120_000)
    await settle(t.wire, [a, b], t.clock)
    expect(texts(wb)).toBe(3)
    expect(wb.summary().docs).toBe(2)
    expect(a.mgr.peerCount(wa).connected).toBe(1)
  })

  it('서로의 주소를 알아 양쪽에서 걸어도 연결은 하나만 남는다', async () => {
    const t = trio()
    const a = t.mk('a')
    const b = t.mk('b')
    const wa = make(a)
    const wb = joinTo(b, wa, a)
    a.mgr.addPeer(wa.hex, b.addr)
    await settle(t.wire, [a, b], t.clock, 10)
    expect(a.mgr.peerCount(wa).connected).toBe(1)
    expect(b.mgr.peerCount(wb).connected).toBe(1)
    wa.write(DOC, msg('x'))
    await settle(t.wire, [a, b], t.clock, 2)
    expect(texts(wb)).toBe(1)
    expect(a.mgr.peers(wa.hex).filter((p) => p.state === 'connected')).toHaveLength(1)
  })

  it('NET-0008 SYNC-0407 폐기된 기기는 연결이 끊기고 쓸 수 없다. 읽기 전용도 쓸 수 없다', async () => {
    const t = trio()
    const [a, b, c] = [t.mk('a'), t.mk('b'), t.mk('c')]
    const wa = make(a)
    const wb = joinTo(b, wa, a)
    const wc = joinTo(c, wa, a)
    await settle(t.wire, [a, b, c], t.clock)
    expect(a.mgr.peerCount(wa).connected).toBe(2)

    adminAct(wa, a.actor, { k: 'role', u: c.actor.me.user, role: 'readonly' })
    adminAct(wa, a.actor, { k: 'revoke', dev: b.actor.device.publicKey })
    await settle(t.wire, [a, b, c], t.clock, 2)
    expect(wc.phase()).toBe('readonly')
    expect(codeOf(() => wc.write(DOC, msg('x')))).toBe('SYNC-0407')
    expect(wb.phase()).toBe('revoked')
    expect(codeOf(() => wb.write(DOC, msg('x')))).toBe('SYNC-0407')
    expect(a.logger.query({ code: 'NET-0008' }).length).toBeGreaterThan(0)
    expect(a.mgr.peerCount(wa).connected).toBe(1)
    // 다시 걸어도 받아 주지 않는다
    t.clock.advance(120_000)
    await settle(t.wire, [a, b, c], t.clock)
    expect(a.mgr.peerCount(wa).connected).toBe(1)
  })
})

describe('인사와 메시지 확인', () => {
  async function host() {
    const t = trio()
    const a = t.mk('a')
    const wa = make(a)
    await settle(t.wire, [a], t.clock, 1)
    const hello = (who: Actor, link: { binding: Uint8Array }, extra: Record<string, unknown> = {}) => ({
      t: 'hello',
      p: VERSIONS.protocol,
      f: VERSIONS.format,
      ws: wa.id,
      dev: who.device.publicKey,
      sig: attest(who, link.binding, wa.id, true),
      ...extra,
    })
    const bye = (l: { inbox: Record<string, unknown>[] }) => l.inbox.find((m) => m.t === 'bye')?.code
    return { ...t, a, wa, hello, bye }
  }
  /** 멤버로 인정되는 손으로 다루는 연결 */
  async function member(h: Awaited<ReturnType<typeof host>>, name = 'm') {
    const who = actor(name)
    const s = solo(name)
    const joined = Workspace.join(s.deps, who.me, { invite: h.wa.invite()!, password: '사내암호', userName: name })
    const link = h.wire.raw(h.a.addr)
    link.send(h.hello(who, link, { reg: joined.ownReg()! }))
    await settle(h.wire, [h.a], h.clock, 1)
    expect(link.inbox.some((m) => m.t === 'hello')).toBe(true)
    return { who, link, joined }
  }

  it('SYNC-0302 모르는 워크스페이스를 말하면 끊는다', async () => {
    const h = await host()
    const link = h.wire.raw(h.a.addr)
    link.send({ ...h.hello(actor('z'), link), ws: id16('other') })
    await settle(h.wire, [h.a], h.clock, 1)
    expect(h.bye(link)).toBe('SYNC-0302')
    expect(link.closed).toBe(true)
    // 자기 기기 키와 워크스페이스를 알려 주지 않았다
    expect(link.inbox.some((m) => m.t === 'hello')).toBe(false)
  })

  it('SYNC-0301 프로토콜 범위가 겹치지 않으면 끊는다', async () => {
    const h = await host()
    const link = h.wire.raw(h.a.addr)
    link.send({ ...h.hello(actor('z'), link), p: [7, 9] })
    await settle(h.wire, [h.a], h.clock, 1)
    expect(h.bye(link)).toBe('SYNC-0301')
  })

  it('NET-0003 다른 연결에 대한 서명이면 끊는다(가운데서 가로챈 연결)', async () => {
    const h = await host()
    const m = await member(h, 'm1') // 등록은 유효한 기기
    const link = h.wire.raw(h.a.addr, 'raw', [Buffer.concat([id16('x'), id16('x')]), Buffer.concat([id16('y'), id16('y')])])
    link.send(h.hello(m.who, link, { reg: m.joined.ownReg()! }))
    await settle(h.wire, [h.a], h.clock, 1)
    expect(h.bye(link)).toBe('NET-0003')
    expect(h.a.logger.query({ code: 'NET-0003' })).toHaveLength(1)
  })

  it('NET-0005 인사 전에 다른 메시지를 보내거나 필드가 틀리면 끊는다', async () => {
    const h = await host()
    const early = h.wire.raw(h.a.addr)
    early.send({ t: 'mem', n: 0, tip: null, regs: [] })
    const field = h.wire.raw(h.a.addr)
    field.send({ ...h.hello(actor('z'), field), dev: new Uint8Array(5) })
    await settle(h.wire, [h.a], h.clock, 1)
    expect(h.bye(early)).toBe('NET-0005')
    expect(h.bye(field)).toBe('NET-0005')
    const m = await member(h)
    m.link.send({ t: 'chgs', r: 'nope' })
    await settle(h.wire, [h.a], h.clock, 1)
    expect(h.bye(m.link)).toBe('NET-0005')
  })

  it('첨부 조각은 멤버에게만 주고, 없는 것은 없다고 답하며, 청하지 않은 조각은 버린다. 틀린 요청은 NET-0005', async () => {
    const h = await host()
    const bytes = new Uint8Array(300_000).fill(7)
    const { hash } = h.wa.blobs.put(bytes)
    const hb = new Uint8Array(Buffer.from(hash, 'hex'))
    const m = await member(h)
    m.link.send({ t: 'bw', h: hb, o: 0, n: 262144 })
    m.link.send({ t: 'bw', h: hb, o: 262144, n: 262144 })
    m.link.send({ t: 'bw', h: hb, o: 300_000, n: 10 }) // 끝을 넘었다
    m.link.send({ t: 'bw', h: id16('none-1').length === 16 ? new Uint8Array(32) : hb, o: 0, n: 10 })
    // 청하지 않은 조각을 보내도 아무 일도 없다
    m.link.send({ t: 'bd', h: hb, o: 0, d: new Uint8Array(10) })
    m.link.send({ t: 'bd', h: hb, o: 0, no: true })
    await settle(h.wire, [h.a], h.clock, 1)
    const got = m.link.inbox.filter((x) => x.t === 'bd')
    expect(got.map((x) => [(x.d as Uint8Array | undefined)?.length, x.no])).toEqual([
      [262144, undefined],
      [300_000 - 262144, undefined],
      [undefined, true],
      [undefined, true],
    ])
    expect(h.bye(m.link)).toBeUndefined()
    expect(h.wa.blobs.has(hash)).toBe(true)

    // 멤버로 확인되지 않은 연결에는 주지 않는다
    const stranger = h.wire.raw(h.a.addr)
    stranger.send(h.hello(actor('z'), stranger))
    stranger.send({ t: 'bw', h: hb, o: 0, n: 10 })
    await settle(h.wire, [h.a], h.clock, 1)
    expect(stranger.inbox.some((x) => x.t === 'bd')).toBe(false)

    // 조각이 너무 크거나 모양이 틀리면 끊는다
    for (const bad of [
      { t: 'bw', h: hb, o: 0, n: 262145 },
      { t: 'bw', h: new Uint8Array(8), o: 0, n: 10 },
      { t: 'bw', h: hb, o: -1, n: 10 },
      { t: 'bd', h: hb, o: 0 },
      { t: 'bd', h: hb, o: 0, d: new Uint8Array(262145) },
    ]) {
      const x = await member(h, `m${Math.random().toString(36).slice(2, 8)}`)
      x.link.send(bad)
      await settle(h.wire, [h.a], h.clock, 1)
      expect(h.bye(x.link)).toBe('NET-0005')
    }
  })

  it('지난 내용은 청하지 않은 상대에게 보내지 않고 있다는 것만 알린다. 청하면 보낸다. 틀린 스냅샷·목록 메시지는 NET-0005', async () => {
    const h = await host()
    h.wa.write(DOC, msg('지난 달의 글'))
    const OLD = id16('old-doc')
    h.wa.write(OLD, msg('더 지난 달의 글'))
    // 문서가 어느 달의 것인지는 기능 모듈이 안다. 여기서는 OLD만 지난 내용이라고 답한다
    h.wa.ages.push((doc) => (Buffer.from(doc).equals(Buffer.from(OLD)) ? '2026-01' : undefined))
    const m = await member(h)
    await settle(h.wire, [h.a], h.clock, 2)
    m.link.inbox.length = 0
    m.link.send({ t: 'have', d: [], more: false, lazy: '2026-11' })
    await settle(h.wire, [h.a], h.clock, 1)
    const sent = () => m.link.inbox.filter((x) => x.t === 'chgs').flatMap((x) => x.r as Uint8Array[])
    expect(sent().length).toBe(1)
    const def = m.link.inbox.filter((x) => x.t === 'def').flatMap((x) => x.d as unknown[][])
    expect(def.map((r) => [Buffer.from(r[0] as Uint8Array).toString('hex'), r[1], r[2]])).toEqual([[Buffer.from(OLD).toString('hex'), '2026-01', 1]])
    expect(m.link.inbox.at(-1)?.t).toBe('done')
    // 달을 적지 않으면(옛 방식) 모두 보낸다
    m.link.inbox.length = 0
    m.link.send({ t: 'have', d: [], more: false })
    await settle(h.wire, [h.a], h.clock, 1)
    expect(sent().length).toBe(2)
    expect(m.link.inbox.some((x) => x.t === 'def')).toBe(false)
    // 그 문서를 청하면 보낸다
    m.link.inbox.length = 0
    m.link.send({ t: 'have', d: [[OLD, []]], more: false, one: true })
    await settle(h.wire, [h.a], h.clock, 1)
    expect(sent().length).toBe(1)
    expect(h.bye(m.link)).toBeUndefined()

    for (const bad of [
      { t: 'snap', r: 'nope' },
      { t: 'snap', r: [new Uint8Array(0)] },
      { t: 'def', d: 'nope' },
      { t: 'def', d: [[OLD, '2026/01', 1]] },
      { t: 'def', d: [[new Uint8Array(3), '2026-01', 1]] },
      { t: 'def', d: [[OLD, '2026-01', -1]] },
    ]) {
      const x = await member(h, `m${Math.random().toString(36).slice(2, 8)}`)
      x.link.send(bad)
      await settle(h.wire, [h.a], h.clock, 1)
      expect(h.bye(x.link)).toBe('NET-0005')
    }
    // 읽을 수 없는 스냅샷은 받지 않을 뿐 끊지는 않는다(SYNC-0111)
    const y = await member(h, 'm-snap')
    y.link.send({ t: 'snap', r: [new Uint8Array([1, 2, 3])] })
    await settle(h.wire, [h.a], h.clock, 1)
    expect(h.bye(y.link)).toBeUndefined()
    expect(h.a.logger.query({ event: 'sync.snap.rejected' }).map((l) => l['code'])).toEqual(['SYNC-0111'])
  })

  it('NET-0006 인사가 오지 않으면 끊는다', async () => {
    const h = await host()
    const link = h.wire.raw(h.a.addr)
    h.clock.advance(11_000)
    await settle(h.wire, [h.a], h.clock, 1)
    expect(h.bye(link)).toBe('NET-0006')
  })

  it('NET-0009 오래 아무것도 오지 않으면 끊고, 그 전에는 ping을 보낸다', async () => {
    const h = await host()
    const m = await member(h)
    h.clock.advance(25_000)
    await settle(h.wire, [h.a], h.clock, 1)
    expect(m.link.inbox.some((x) => x.t === 'ping')).toBe(true)
    expect(m.link.closed).toBe(false)
    h.clock.advance(61_000)
    await settle(h.wire, [h.a], h.clock, 1)
    expect(h.bye(m.link)).toBe('NET-0009')
  })

  it('NET-0012 한 주소에서 인사 실패가 잦으면 그 주소를 잠시 막는다', async () => {
    const h = await host()
    for (let i = 0; i < 8; i++) {
      const link = h.wire.raw(h.a.addr, 'bad-host')
      link.send({ t: 'nonsense' })
    }
    await settle(h.wire, [h.a], h.clock, 1)
    expect(h.a.mgr.blocked('bad-host')).toBe(true)
    expect(h.a.logger.query({ code: 'NET-0012' })).toHaveLength(1)
    const next = h.wire.raw(h.a.addr, 'bad-host')
    await settle(h.wire, [h.a], h.clock, 1)
    expect(next.closed).toBe(true)
    // 다른 주소는 막지 않는다. 시간이 지나면 풀린다
    expect(h.a.mgr.blocked('good-host')).toBe(false)
    h.clock.advance(61_000)
    expect(h.a.mgr.blocked('bad-host')).toBe(false)
  })

  it('거부한 변경의 사유를 전해 준 기기에 돌려주고, 받은 사유는 기록한다', async () => {
    const h = await host()
    const m = await member(h)
    const mk = (text: string) => makeChange(m.who.device, { ws: h.wa.id, doc: DOC, seq: 1, prev: null, m: 1, clock: 5, op: 'op-1', payload: msg(text) })
    m.link.send({ t: 'chgs', r: [mk('하나').raw, mk('같은 번호 다른 내용').raw] })
    await settle(h.wire, [h.a], h.clock, 1)
    const rej = m.link.inbox.find((x) => x.t === 'rej')!
    expect(rej).toMatchObject({ code: 'SYNC-0108', seq: 1, op: 'op-1' })
    expect(texts(h.wa)).toBe(1)
    expect(h.a.logger.query({ event: 'sync.change.rejected' })[0]).toMatchObject({ code: 'SYNC-0108', opId: 'op-1' })

    m.link.send({ t: 'rej', doc: DOC, dev: h.a.actor.device.publicKey, seq: 3, code: 'SYNC-0105', op: 'op-9' })
    await settle(h.wire, [h.a], h.clock, 1)
    expect(h.a.logger.query({ event: 'sync.peer.rejected' })[0]).toMatchObject({ remote: 'SYNC-0105', mine: true, seq: 3, opId: 'op-9' })
    expect(h.wa.counters.peerRejected).toBe(1)
  })

  it('멤버가 아닌 기기에는 변경을 보내지 않는다', async () => {
    const h = await host()
    h.wa.write(DOC, msg('비밀'))
    const link = h.wire.raw(h.a.addr)
    link.send(h.hello(actor('outsider'), link)) // 등록 기록 없음
    await settle(h.wire, [h.a], h.clock, 1)
    expect(h.bye(link)).toBe('NET-0007')
    expect(link.inbox.filter((m) => m.t !== 'bye')).toHaveLength(0)
  })
})

describe('관리자', () => {
  it('SYNC-0401 SYNC-0402 SYNC-0404 NET-0011', async () => {
    const t = trio()
    const a = t.mk('a')
    const wa = make(a)
    expect(codeOf(() => a.mgr.get('00'.repeat(16)))).toBe('SYNC-0401')
    expect(codeOf(() => a.mgr.join({ invite: wa.invite()!, password: 'x', userName: 'a' }))).toBe('SYNC-0404')
    const none = t.mk('n', { identity: false })
    expect(codeOf(() => none.mgr.create({ name: '팀', userName: 'n', password: 'x' }))).toBe('SYNC-0402')
    expect(codeOf(() => none.mgr.join({ invite: wa.invite()!, password: 'x', userName: 'n' }))).toBe('SYNC-0402')
    for (const bad of ['192.168.0.1', 'host:0', 'host:70000', 'a b:80', 'http://x:80', '']) expect(codeOf(() => parseAddr(bad))).toBe('NET-0011')
    expect(parseAddr(' Host.Example:47801 ')).toEqual({ addr: 'host.example:47801', host: 'host.example', port: 47801 })
    expect(parseAddr('[fe80::1]:9')).toMatchObject({ host: 'fe80::1', port: 9 })
    expect(codeOf(() => a.mgr.addPeer(wa.hex, 'nope'))).toBe('NET-0011')

    a.mgr.addPeer(wa.hex, 'nowhere:9')
    await settle(t.wire, [a], t.clock, 2)
    expect(a.mgr.peers(wa.hex)).toEqual([{ addr: 'nowhere:9', via: 'list', state: 'waiting', peer: undefined, lastError: 'NET-0002' }])
    expect(a.mgr.status()).toMatchObject({ listening: 1, workspaces: [{ phase: 'active', connected: 0, targets: 1 }] })
    a.mgr.removePeer(wa.hex, 'nowhere:9')
    expect(a.mgr.peers(wa.hex)).toEqual([])
    // 다시 열면 목록이 남아 있다
    a.mgr.addPeer(wa.hex, 'kept:9')
    const again = t.mk('a', { root: a.root, addr: 'a2:1' })
    expect(again.mgr.get(wa.hex).meta.peers).toEqual(['kept:9'])
  })
})
