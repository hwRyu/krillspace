// 스냅샷(기록 압축)과 단계별 받기: 관리자 기기가 노트 본문을 압축하고, 새 기기는 스냅샷에서 시작한다.
// 지난 달의 대화는 미뤄 두었다가 볼 때 받는다. 두 기기 사이는 메모리 안의 연결망으로 잇는다.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ChannelInfo, ChatMessage, ChatOlder, ChatPage, WsNoteDoc, WsNoteInfo } from '../src/shared/api'
import { hex } from '../src/main/format/crypto'
import { makeSnapshot, parseSnapshot, type DeviceTip, type Snapshot } from '../src/main/format/snapshot'
import { fromCbor, seal } from '../src/main/format/wire'
import { MAX_SNAP_BYTES } from '../src/main/sync/workspace'
import { noteDoc } from '../src/main/wsnotes/view'
import { Win, team, type App } from './app-helpers'
import { seed, type Actor } from './sync-helpers'

const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
const docOf = (note: string) => noteDoc(fromHex(note))
const read = async (n: App, ws: string, note: string) => (await n.run<WsNoteDoc>('wsnote.read', { ws, note })).content
/** 그 이벤트의 로그를 적힌 순서대로 */
const events = (n: App, event: string) => n.logger.query({ event }).reverse()
const DAY = 24 * 3600 * 1000
const EVERY = 20

/** 노트 하나를 두고, 관리자 기기(a)가 낱개 변경 20개마다 스냅샷을 만드는 팀 */
async function withNote(names: string[] = ['a', 'b']) {
  const t = await team(names, names, { snapEvery: EVERY })
  const info = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '주간 회의', content: '# 회의\n\n안건\n' })
  await t.sync()
  const doc = docOf(info.id)
  /** 한 글자를 변경 하나로 서명해 가며 친다 */
  const typeEach = async (w: Win, s: string, at = 0) => {
    for (const [i, ch] of [...s].entries()) {
      w.insert(at + i, ch)
      await w.flush()
    }
  }
  return { ...t, note: info.id, doc, typeEach }
}

/** 스냅샷을 고쳐서 다시 서명한다 */
const resign = (who: Actor, s: Snapshot, patch: Partial<Snapshot> = {}) => makeSnapshot(who.device, { ...s, ...patch }).raw
const files = (n: App, ws: string) => readdirSync(join(n.root, ws, 'docs'))

describe('스냅샷', () => {
  it('관리자 기기가 쌓인 노트 변경을 압축하고, 새 기기는 스냅샷과 그 뒤의 변경만 받아 같은 글이 된다', async () => {
    const t = await withNote()
    const wa = await Win.open(t.a, t.ws, t.note)
    const wb = await Win.open(t.b, t.ws, t.note)
    await t.typeEach(wb, '비가먼저')
    await t.sync()
    await wa.pull()
    await t.typeEach(wa, '에이가이어서길게적는글입니다열여섯')
    await t.sync()
    // 관리자 기기만 만든다. 만든 뒤에는 스냅샷 뒤의 변경만 낱개로 남는다
    expect(events(t.a, 'sync.snap.made').length).toBe(1)
    expect(events(t.b, 'sync.snap.made').length).toBe(0)
    expect(events(t.b, 'sync.snap.applied').length).toBe(1)
    for (const n of [t.a, t.b]) {
      expect(n.ws(t.ws).docSnaps(t.doc).length).toBe(1)
      expect(n.ws(t.ws).docRaws(t.doc).length).toBeLessThan(EVERY)
      expect(n.ws(t.ws).summary().snaps).toBe(1)
      expect(await read(n, t.ws, t.note)).toBe(wa.text)
    }
    const snap = parseSnapshot(t.a.ws(t.ws).docSnaps(t.doc)[0]).snap
    expect(snap.kind).toBe('y')
    expect(snap.ep).toBe(1)
    // 내용은 워크스페이스 키로 잠겨 있다
    expect(Buffer.from(snap.state).includes(Buffer.from('안건'))).toBe(false)

    // 스냅샷 뒤에 더 쓴다
    await t.typeEach(wb, '뒤에쓴글')
    await t.sync()
    await wa.pull()

    // 새 기기: 낱개 변경을 처음부터 받지 않는다
    const c = t.mk('c')
    await c.run('ws.join', { invite: t.invite, password: '사내암호', userName: 'c', peer: t.a.addr })
    await t.sync([t.a, t.b, c], 6)
    expect(await read(c, t.ws, t.note)).toBe(wa.text)
    expect(c.ws(t.ws).docSnaps(t.doc).length).toBe(1)
    expect(c.ws(t.ws).docRaws(t.doc).length).toBe(t.a.ws(t.ws).docRaws(t.doc).length)
    expect(c.ws(t.ws).docRaws(t.doc).length).toBeLessThan(EVERY)
    expect(events(c, 'sync.snap.rejected')).toEqual([])

    // 스냅샷에 담긴 선언으로 그 뒤의 변경을 확인한다: 스냅샷 전에 선언한 창(b)의 글도, 새 기기의 글도 이어진다
    await t.typeEach(wb, '또')
    const wc = await Win.open(c, t.ws, t.note)
    await t.typeEach(wc, '씨도씀')
    await t.sync([t.a, t.b, c], 4)
    await wa.pull()
    await wb.pull()
    await wc.pull()
    expect(wa.text).toContain('씨도씀')
    expect(wa.text).toContain('또')
    expect(wb.text).toBe(wa.text)
    expect(wc.text).toBe(wa.text)
    for (const n of [t.a, t.b, c]) expect(await read(n, t.ws, t.note)).toBe(wa.text)
    for (const n of [t.a, t.b, c]) expect(events(n, 'sync.change.rejected')).toEqual([])
    // 로그에 글이 없다
    expect(JSON.stringify(t.a.logger.query({}))).not.toContain('안건')
  })

  it('다시 켜면 스냅샷과 그 뒤의 변경으로 노트를 만든다. 담긴 낱개 변경은 따로 두었다가 보관 기간이 지나면 지운다', async () => {
    const t = await withNote()
    const wa = await Win.open(t.a, t.ws, t.note)
    await t.typeEach(wa, '스무번넘게한글자씩적어서압축되게한다이제넘었다')
    await t.sync()
    const text = wa.text
    expect(events(t.a, 'sync.snap.made').length).toBeGreaterThan(0)
    for (const n of [t.a, t.b]) {
      const names = files(n, t.ws)
      expect(names.filter((f) => f.endsWith('.snap')).length).toBe(1)
      expect(names.filter((f) => /\.old\.\d+$/.test(f)).length).toBeGreaterThan(0)
      // 보관 파일은 이 기기의 저장용 키로 잠겨 있다
      for (const f of names) expect(readFileSync(join(n.root, t.ws, 'docs', f)).includes(Buffer.from('안건'))).toBe(false)
    }
    await t.a.mgr.shutdown()
    const a2 = t.mk('a', t.a.root)
    expect(await read(a2, t.ws, t.note)).toBe(text)
    expect(a2.ws(t.ws).summary().snaps).toBe(1)
    expect(events(a2, 'sync.store.invalid')).toEqual([])
    // 다시 켠 기기도 이어 쓴다
    await a2.run('sync.addPeer', { ws: t.ws, addr: t.b.addr })
    const w2 = await Win.open(a2, t.ws, t.note)
    await t.typeEach(w2, '다시켬')
    await t.sync([a2, t.b], 4)
    expect(await read(t.b, t.ws, t.note)).toBe(w2.text)

    // 보관 기간(90일) 안에는 남아 있고, 지나면 지운다
    t.clock.advance(60 * DAY)
    t.b.ws(t.ws).purgeOld()
    expect(files(t.b, t.ws).filter((f) => /\.old\.\d+$/.test(f)).length).toBeGreaterThan(0)
    t.clock.advance(31 * DAY)
    t.b.ws(t.ws).purgeOld()
    expect(files(t.b, t.ws).filter((f) => /\.old\.\d+$/.test(f))).toEqual([])
    expect(events(t.b, 'sync.raw.pruned').length).toBe(1)
    expect(await read(t.b, t.ws, t.note)).toBe(w2.text)
  })

  it('꺼져 있던 기기는 스냅샷으로 건너뛰고, 그동안 자기가 쓴 변경은 그 뒤에 이어 보낸다', async () => {
    const t = await withNote()
    const wb = await Win.open(t.b, t.ws, t.note)
    await t.typeEach(wb, '켜져있을때')
    await t.sync()
    // b가 연결 없이 더 쓴다. 그동안 a는 스냅샷을 만들 만큼 쓴다
    await t.b.mgr.shutdown()
    const b2 = t.mk('b', t.b.root)
    const wb2 = await Win.open(b2, t.ws, t.note)
    await t.typeEach(wb2, '혼자쓴글', wb2.text.length)
    const wa = await Win.open(t.a, t.ws, t.note)
    await t.typeEach(wa, '에이가스무번넘게한글자씩적어서압축한다')
    expect(events(t.a, 'sync.snap.made').length).toBe(1)
    await b2.run('sync.addPeer', { ws: t.ws, addr: t.a.addr })
    await t.sync([t.a, b2], 6)
    await wa.pull()
    await wb2.pull()
    expect(wa.text).toContain('혼자쓴글')
    expect(wa.text).toContain('에이가스무번넘게')
    expect(wb2.text).toBe(wa.text)
    for (const n of [t.a, b2]) expect(await read(n, t.ws, t.note)).toBe(wa.text)
    // b는 스냅샷을 받아 그 전의 낱개 변경을 따로 두었고, 스냅샷에 없는 자기 변경만 낱개로 남았다
    expect(events(b2, 'sync.snap.applied').length).toBe(1)
    expect(files(b2, t.ws).some((f) => /\.old\.\d+$/.test(f))).toBe(true)
    expect(b2.ws(t.ws).docRaws(t.doc).length).toBe(t.a.ws(t.ws).docRaws(t.doc).length)
    expect(b2.ws(t.ws).docRaws(t.doc).length).toBeLessThan(EVERY)
    for (const n of [t.a, b2]) expect([...events(n, 'sync.change.rejected'), ...events(n, 'sync.snap.rejected')]).toEqual([])
    // 두 기기의 끝이 같다
    const tips = (n: App) => JSON.stringify(n.ws(t.ws).have({ doc: t.doc })[0][1].map(([d, seq]) => [hex(d), seq]).sort())
    expect(tips(b2)).toBe(tips(t.a))
  })

  it('SYNC-0201 SYNC-0202 SYNC-0203 서명이 틀리거나, 관리자 기기가 아닌 기기가 만들었거나, 다른 관리 기록을 가리키는 스냅샷은 받지 않는다', async () => {
    const t = await withNote()
    const wa = await Win.open(t.a, t.ws, t.note)
    await t.typeEach(wa, '스무번넘게한글자씩적어서압축되게한다이제넘었다')
    await t.sync()
    const good = parseSnapshot(t.a.ws(t.ws).docSnaps(t.doc)[0])
    const s = good.snap
    const b = t.b.ws(t.ws)
    // 새로 받을 것이 있는 스냅샷이어야 확인까지 간다: a의 끝을 하나 올려 적는다
    const more: DeviceTip[] = s.tips.map(([d, seq, h]) => [d, seq + 1, h])
    // 다른 기기의 키로 서명하고 만든 기기는 관리자 기기라고 적는다
    const body = fromCbor(good.sealed.body) as Record<string, unknown>
    expect(b.receiveSnap(seal('snap', { ...body, tips: more }, t.b.actor.device).raw)).toEqual({ status: 'rejected', code: 'SYNC-0201' })
    // 멤버이지만 관리자 기기가 아니다
    expect(b.receiveSnap(resign(t.b.actor, s, { tips: more }))).toEqual({ status: 'rejected', code: 'SYNC-0202' })
    // 그 위치의 관리 기록 해시가 다르다
    expect(b.receiveSnap(resign(t.a.actor, s, { tips: more, mh: seed('다른 갈래') }))).toEqual({ status: 'rejected', code: 'SYNC-0203' })
    // 아직 받지 못한 관리 기록을 가리키면 기다린다
    expect(b.receiveSnap(resign(t.a.actor, s, { tips: more, m: s.m + 5 }))).toMatchObject({ status: 'pending', code: 'SYNC-0110' })
    expect(events(t.b, 'sync.snap.rejected').map((l) => l['code'])).toEqual(['SYNC-0201', 'SYNC-0202', 'SYNC-0203'])
    // 받지 않은 것은 남지 않는다
    expect(b.docSnaps(t.doc).length).toBe(1)
    expect(await read(t.b, t.ws, t.note)).toBe(wa.text)
  })

  it('SYNC-0204 SYNC-0206 SYNC-0207 SYNC-0116 SYNC-0117 가진 변경과 어긋나거나, 내용이 노트의 것이 아니거나, 너무 크거나, 풀리지 않는 스냅샷은 받지 않는다', async () => {
    const t = await withNote()
    const wa = await Win.open(t.a, t.ws, t.note)
    await t.typeEach(wa, '스무번넘게한글자씩적어서압축되게한다이제넘었다')
    await t.sync()
    const s = parseSnapshot(t.a.ws(t.ws).docSnaps(t.doc)[0]).snap
    // 스냅샷 뒤에 a가 더 쓴 변경을 b가 낱개로 가지고 있다
    await t.typeEach(wa, '더')
    await t.sync()
    const b = t.b.ws(t.ws)
    const devA = hex(t.a.actor.device.publicKey)
    const next: DeviceTip[] = s.tips.map(([d, seq, h]) => (hex(d) === devA ? [d, seq + 1, seed('다른 변경')] : [d, seq, h]))
    // 같은 번호에 다른 해시: 가진 변경이 서명된 증거다
    expect(b.receiveSnap(resign(t.a.actor, s, { tips: next }))).toEqual({ status: 'rejected', code: 'SYNC-0204' })
    const ahead: DeviceTip[] = s.tips.map(([d, seq, h]) => [d, seq + 50, h])
    // 노트 본문이 아닌 내용 종류
    expect(b.receiveSnap(resign(t.a.actor, s, { tips: ahead, kind: 'log' }))).toEqual({ status: 'rejected', code: 'SYNC-0206' })
    // 스냅샷에 적힌 선언에 없는 clientID의 항목
    expect(b.receiveSnap(resign(t.a.actor, s, { tips: ahead, cids: [] }))).toEqual({ status: 'rejected', code: 'SYNC-0206' })
    // 키가 있는 워크스페이스에서 잠그지 않은 내용
    expect(b.receiveSnap(resign(t.a.actor, s, { tips: ahead, ep: undefined }))).toEqual({ status: 'rejected', code: 'SYNC-0116' })
    // 다른 스냅샷에서 옮겨 온 암호문(만든 시각이 다르다)
    expect(b.receiveSnap(resign(t.a.actor, s, { tips: ahead, at: s.at + 1 }))).toEqual({ status: 'rejected', code: 'SYNC-0117' })
    // 연결의 메시지 하나에 실리지 않는 크기
    expect(b.receiveSnap(new Uint8Array(MAX_SNAP_BYTES + 1))).toEqual({ status: 'rejected', code: 'SYNC-0207' })
    expect(events(t.b, 'sync.snap.rejected').map((l) => l['code'])).toEqual(['SYNC-0204', 'SYNC-0206', 'SYNC-0206', 'SYNC-0116', 'SYNC-0117', 'SYNC-0207'])
    expect(await read(t.b, t.ws, t.note)).toBe(wa.text)
    expect(b.docSnaps(t.doc).length).toBe(1)
  })

  it('SYNC-0205 마지막 인정 변경을 넘는 변경이 든 스냅샷은 받지 않는다', async () => {
    const t = await withNote()
    const wb = await Win.open(t.b, t.ws, t.note)
    await t.typeEach(wb, '비가스무번넘게한글자씩적어서압축되게한다넘었다')
    await t.sync()
    const s = parseSnapshot(t.a.ws(t.ws).docSnaps(t.doc)[0]).snap
    // b를 읽기 전용으로 낮춘다: 관리자 기기가 받은 데까지만 인정된다
    await t.a.run('ws.setRole', { ws: t.ws, user: hex(t.b.actor.me.user).slice(0, 16), role: 'readonly' })
    await t.sync()
    // 낮추기 전의 위치를 적고, b의 끝을 인정된 것보다 뒤로 적은 스냅샷
    const devB = hex(t.b.actor.device.publicKey)
    const past: DeviceTip[] = s.tips.map(([d, seq, h]) => (hex(d) === devB ? [d, seq + 30, h] : [d, seq, h]))
    expect(t.a.ws(t.ws).receiveSnap(resign(t.a.actor, s, { tips: past }))).toEqual({ status: 'rejected', code: 'SYNC-0205' })
    // 권한을 줄이는 기록으로 문서를 다시 만들어도, 인정되는 스냅샷은 그대로 쓴다
    expect(events(t.a, 'sync.snap.dropped')).toEqual([])
    expect(t.a.ws(t.ws).docSnaps(t.doc).length).toBe(1)
    for (const n of [t.a, t.b]) expect(await read(n, t.ws, t.note)).toBe(wb.text)
  })

  it('SYNC-0205 관리자가 바뀐 뒤 내보낸 멤버의 변경이 스냅샷에 들어 있으면, 스냅샷을 버리고 보관해 둔 낱개 변경으로 되돌아가 같은 글이 된다', async () => {
    const t = await withNote(['a', 'b', 'c'])
    const wb = await Win.open(t.b, t.ws, t.note)
    await t.typeEach(wb, '모두받은글')
    await t.sync()
    const before = await read(t.c, t.ws, t.note)
    const wa = await Win.open(t.a, t.ws, t.note)
    // 여기부터는 연결망을 돌리지 않는다. c에는 아무것도 닿지 않는다
    // b는 글의 끝에, a는 글의 앞에 쓴다(a의 글이 버려질 b의 글자에 기대지 않게)
    await t.typeEach(wb, 'ZZZZZ', wb.text.length)
    for (const raw of t.b.ws(t.ws).docRaws(t.doc)) t.a.ws(t.ws).receive(raw)
    await wa.pull()
    await t.typeEach(wa, '에이가스무번넘게한글자씩적어서압축한다')
    const A = t.a.ws(t.ws)
    expect(events(t.a, 'sync.snap.made').length).toBe(1)
    expect(await read(t.a, t.ws, t.note)).toContain('ZZZZZ')
    // a가 관리자를 c에게 넘기고, c는 b를 내보낸다. c가 받은 b의 변경은 '모두받은글'까지다
    A.setRole(hex(t.c.actor.me.user), 'admin')
    A.transferAdmin(hex(t.c.actor.device.publicKey))
    const C = t.c.ws(t.ws)
    for (const raw of A.members.records().slice(-2)) expect(C.receiveAdmin(raw).status).toBe('added')
    C.removeMember(hex(t.b.actor.me.user))
    await t.sync(t.apps, 8)

    // c: a는 관리자 기기를 넘겼어도 관리자 역할이라 자격은 있지만, 내보낸 b의 변경이 든 스냅샷은 받지 않는다. a: 받아 둔 스냅샷을 버린다
    expect(events(t.c, 'sync.snap.rejected').map((l) => l['code'])).toContain('SYNC-0205')
    expect(events(t.a, 'sync.snap.dropped').map((l) => l['code'])).toEqual(['SYNC-0205'])
    const final = await read(t.c, t.ws, t.note)
    expect(await read(t.a, t.ws, t.note)).toBe(final)
    expect(final).not.toContain('Z')
    expect(final).toContain('에이가스무번넘게')
    expect(final.endsWith(before) || final.includes('모두받은글')).toBe(true)
    // 새 관리자 기기가 스냅샷을 다시 만들고, a가 그것을 받는다
    expect(events(t.c, 'sync.snap.made').length).toBe(1)
    const held = A.docSnaps(t.doc).map((r) => hex(parseSnapshot(r).snap.dev))
    expect(held).toEqual([hex(t.c.actor.device.publicKey)])
  })

  it('관리자 기기가 꺼져 있으면 관리자 역할인 다른 멤버의 기기가 3배 쌓였을 때 만들고, 다른 기기가 받는다', async () => {
    const t = await withNote(['a', 'b', 'c'])
    t.a.ws(t.ws).setRole(hex(t.b.actor.me.user), 'admin')
    await t.sync()
    // 여기부터 a(관리자 기기)는 꺼져 있다: b 혼자 쓴다
    t.wire.down.add(t.a.addr)
    t.wire.cut()
    const wb = await Win.open(t.b, t.ws, t.note)
    await t.typeEach(wb, '비가관리자기기없이적는글'.repeat(2))
    await t.sync([t.b])
    // 2배까지는 만들지 않는다(백업 관리자 기기의 차례)
    expect(events(t.b, 'sync.snap.made').length).toBe(0)
    await t.typeEach(wb, '더적어서세배를넘긴다'.repeat(4), wb.text.length)
    await t.sync([t.b])
    expect(events(t.b, 'sync.snap.made').length).toBe(1)
    const B = hex(t.b.actor.device.publicKey)
    expect(t.b.ws(t.ws).docSnaps(t.doc).map((r) => hex(parseSnapshot(r).snap.dev))).toEqual([B])
    // a가 돌아오면 모두 b의 스냅샷을 받고 같은 글이 된다
    t.wire.down.delete(t.a.addr)
    // 끊긴 연결은 조금씩 늦춰 가며 다시 건다
    for (let i = 0; i < 12; i++) {
      t.clock.advance(10_000)
      await t.sync(t.apps, 2)
    }
    for (const n of [t.a, t.c]) {
      expect(events(n, 'sync.snap.rejected')).toEqual([])
      expect(n.ws(t.ws).docSnaps(t.doc).map((r) => hex(parseSnapshot(r).snap.dev))).toContain(B)
      expect(await read(n, t.ws, t.note)).toBe(wb.text)
    }
  })

  it('SYNC-0202 관리자 역할에서 내려간 사용자의 기기가 만든 스냅샷은 받지 않는다(예전 위치를 적어도)', async () => {
    const t = await withNote(['a', 'b', 'c'])
    const A = t.a.ws(t.ws)
    A.setRole(hex(t.b.actor.me.user), 'admin')
    await t.sync()
    const wa = await Win.open(t.a, t.ws, t.note)
    await t.typeEach(wa, '스무번넘게한글자씩적어서압축되게한다이제넘었다')
    await t.sync()
    const s = parseSnapshot(A.docSnaps(t.doc)[0]).snap
    const more: DeviceTip[] = s.tips.map(([d, seq, h]) => [d, seq + 1, h])
    // b가 관리자 역할일 때의 위치를 적은 스냅샷은 그 위치의 자격이 있다
    const asAdmin = resign(t.b.actor, s, { tips: more })
    A.setRole(hex(t.b.actor.me.user), 'member')
    await t.sync()
    const C = t.c.ws(t.ws)
    // 지금은 관리자 역할이 아니다: 예전 위치를 적은 것도, 지금 위치를 적은 것도 받지 않는다
    expect(C.receiveSnap(asAdmin)).toEqual({ status: 'rejected', code: 'SYNC-0202' })
    const m = C.members.length
    expect(C.receiveSnap(resign(t.b.actor, s, { tips: more, m, mh: C.members.hashAt(m)! }))).toEqual({ status: 'rejected', code: 'SYNC-0202' })
    expect(events(t.c, 'sync.snap.rejected').map((l) => l['reason'] ?? l['code'])).toHaveLength(2)
    expect(C.docSnaps(t.doc).map((r) => hex(parseSnapshot(r).snap.dev))).toEqual([hex(t.a.actor.device.publicKey)])
  })
})

describe('단계별 받기', () => {
  async function withChannel() {
    const t = await team(['a', 'b'])
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    await t.sync()
    const post = (n: App, text: string, thread?: string) => {
      t.clock.advance(1000)
      return n.run<ChatMessage>('chat.post', { ws: t.ws, channel: ch.id, text, thread })
    }
    const page = (n: App) => n.run<ChatPage>('chat.messages', { ws: t.ws, channel: ch.id })
    const texts = async (n: App) => (await page(n)).messages.map((m) => m.text)
    /** 날을 넘기고 끊긴 연결을 다시 잇는다 */
    const later = async (days: number, who: App[] = t.apps) => {
      t.clock.advance(days * DAY)
      await t.sync(who, 6)
    }
    const join = async (name: string) => {
      const n = t.mk(name)
      await n.run('ws.join', { invite: t.invite, password: '사내암호', userName: name, peer: t.a.addr })
      await t.sync([...t.apps, n], 6)
      return n
    }
    return { ...t, ch, post, page, texts, later, join }
  }

  it('새 기기는 최근 두 달의 대화만 받고, 그보다 앞의 달은 청할 때 가까운 달부터 받는다', async () => {
    const t = await withChannel()
    // 시험 시계는 2027년 1월 15일에서 시작한다
    const jan = await t.post(t.a, '1월의 글')
    await t.sync()
    await t.post(t.b, '1월의 둘째 글')
    await t.sync()
    await t.later(40)
    await t.post(t.a, '2월의 글')
    await t.sync()
    await t.later(40)
    await t.post(t.b, '4월의 글')
    await t.sync()
    await t.later(40)
    await t.post(t.a, '5월의 글')
    await t.sync()
    // 처음부터 있던 기기는 다 가지고 있다
    expect(await t.texts(t.b)).toEqual(['1월의 글', '1월의 둘째 글', '2월의 글', '4월의 글', '5월의 글'])
    expect(t.b.ws(t.ws).deferredDocs()).toEqual([])

    const c = await t.join('c')
    const C = c.ws(t.ws)
    expect(C.lazyFrom()).toBe('2027-04')
    expect(
      C.deferredDocs()
        .map((d) => d.age)
        .sort(),
    ).toEqual(['2027-01', '2027-02'])
    expect(C.summary().deferred).toBe(2)
    expect(await t.texts(c)).toEqual(['4월의 글', '5월의 글'])
    expect((await t.page(c)).older).toBe('2027-02')
    // 채널 목록과 그 밖의 문서는 그대로 받는다
    expect((await c.run<ChannelInfo[]>('chat.channels', { ws: t.ws })).map((x) => x.name)).toContain('일반')

    // 미뤄 둔 달의 글에 달린 반응은 두지 않는다(보류로 쌓이지도 않는다). 그 달을 받을 때 함께 온다
    await t.a.run('chat.react', { ws: t.ws, message: jan.id, emoji: '👍' })
    await t.sync([...t.apps, c])
    expect(C.summary().pending).toBe(0)
    expect(C.summary().deferred).toBe(2)

    expect(await c.run<ChatOlder>('chat.fetchOlder', { ws: t.ws, channel: t.ch.id })).toMatchObject({ seg: '2027-02', left: 1 })
    await t.sync([...t.apps, c])
    expect(await t.texts(c)).toEqual(['2월의 글', '4월의 글', '5월의 글'])
    expect((await t.page(c)).older).toBe('2027-01')
    expect(await c.run<ChatOlder>('chat.fetchOlder', { ws: t.ws, channel: t.ch.id })).toMatchObject({ seg: '2027-01', left: 0 })
    await t.sync([...t.apps, c])
    const all = await t.page(c)
    expect(all.messages.map((m) => m.text)).toEqual(['1월의 글', '1월의 둘째 글', '2월의 글', '4월의 글', '5월의 글'])
    expect(all.messages[0].reactions).toMatchObject([{ emoji: '👍', count: 1 }])
    expect(all.older).toBeUndefined()
    expect(C.deferredDocs()).toEqual([])
    expect(await c.run<ChatOlder>('chat.fetchOlder', { ws: t.ws, channel: t.ch.id })).toEqual({ left: 0 })
    expect(events(c, 'sync.doc.asked').length).toBe(2)
    expect(events(c, 'sync.change.rejected')).toEqual([])

    // 한 번 받은 달은 그 뒤로 계속 맞춘다
    await t.a.run('chat.edit', { ws: t.ws, message: jan.id, text: '1월의 글(고침)' })
    await t.sync([...t.apps, c])
    expect((await t.texts(c))[0]).toBe('1월의 글(고침)')
    // 다시 켜도 받은 것은 남아 있다
    await c.mgr.shutdown()
    const c2 = t.mk('c', c.root)
    expect((await t.texts(c2)).length).toBe(5)
    // 로그에 글과 채널 이름이 없다
    expect(JSON.stringify([...c.logger.query({}), ...c.modLog.query({})])).not.toMatch(/1월의|일반/)
  })

  it('CHAT-0015 지난 달을 가진 기기가 연결되어 있지 않으면 받지 못한다', async () => {
    const t = await withChannel()
    await t.post(t.a, '1월의 글')
    await t.sync()
    await t.later(120)
    await t.post(t.a, '5월의 글')
    await t.sync()
    const c = await t.join('c')
    expect((await t.page(c)).older).toBe('2027-01')
    await t.a.mgr.shutdown()
    await t.b.mgr.shutdown()
    await t.sync([c])
    expect(await c.code('chat.fetchOlder', { ws: t.ws, channel: t.ch.id })).toBe('CHAT-0015')
    expect(await t.texts(c)).toEqual(['5월의 글'])
  })

  it('받지 않은 달의 글에 답글이 달리면 그 달을 스스로 받아 스레드가 보이게 한다', async () => {
    const t = await withChannel()
    const root = await t.post(t.a, '1월에 시작한 스레드')
    await t.sync()
    await t.later(40)
    await t.post(t.a, '2월의 글')
    await t.sync()
    await t.later(80)
    await t.post(t.b, '5월의 글')
    await t.sync()
    const c = await t.join('c')
    expect(await t.texts(c)).toEqual(['5월의 글'])
    expect(await c.code('chat.thread', { ws: t.ws, message: root.id })).toBe('CHAT-0002')

    await t.post(t.b, '5월에 단 답글', root.id)
    await t.sync([...t.apps, c], 8)
    const thread = await c.run<ChatMessage[]>('chat.thread', { ws: t.ws, message: root.id })
    expect(thread.map((m) => m.text)).toEqual(['1월에 시작한 스레드', '5월에 단 답글'])
    expect(c.ws(t.ws).deferredDocs()).toEqual([])
    expect(
      c.modLog
        .query({ event: 'chat.older.asked' })
        .reverse()
        .map((l) => [l['seg'], l['auto']]),
    ).toEqual([
      ['2027-02', true],
      ['2027-01', true],
    ])
  })
})
