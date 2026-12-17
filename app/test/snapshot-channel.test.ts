// 공개 채널 노트의 스냅샷: 그 채널의 관리자 기기가 만들고, 받는 쪽은 압축 전의 변경과 내용을 맞춰 본다.
// 변경을 다 가진 기기는 받을 때 맞춰 보고(위조면 SYNC-0209로 거절), 변경이 없는 기기는 받아 둔 뒤 다른 기기에서 받아 맞춰 본다.
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { ChannelInfo, WsNoteDoc, WsNoteInfo } from '../src/shared/api'
import { hex } from '../src/main/format/crypto'
import { makeSnapshot, parseSnapshot, sealSnapState, verifySnapshot, type CidDecl, type DeviceTip } from '../src/main/format/snapshot'
import { NOTE_TEXT, compactY } from '../src/main/format/yupdate'
import type { DocChain } from '../src/main/format/chain'
import type { Members } from '../src/main/format/members'
import type { Change } from '../src/main/format/change'
import { WS_KEYS, type KeyRing } from '../src/main/sync/keys'
import { noteDoc } from '../src/main/wsnotes/view'
import { Win, team, type App } from './app-helpers'

const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
const read = async (n: App, ws: string, note: string) => (await n.run<WsNoteDoc>('wsnote.read', { ws, note })).content
const events = (n: App, event: string) => n.logger.query({ event }).reverse()
const EVERY = 20

/** 엔진 안을 들여다보는 시험용 모양 */
interface Inside {
  id: Uint8Array
  members: Members
  keys: KeyRing
  docs: Map<string, { state?: Uint8Array; chain: DocChain }>
  docChanges(doc: Uint8Array): Change[]
}

/** 관리자(에이)가 아닌 비가 공개 채널을 만들고 그 채널에 노트를 둔다. 비가 그 채널의 첫 관리자다 */
async function withChannelNote(names = ['a', 'b', 'c']) {
  const t = await team(names, ['에이', '비', '씨', '디'].slice(0, names.length), { snapEvery: EVERY })
  const ch = await t.b.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '설계' })
  const other = await t.b.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '잡담' })
  const info = await t.b.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '설계 노트', content: '# 설계\n', channel: ch.id })
  await t.sync()
  const doc = noteDoc(fromHex(info.id))
  const typeEach = async (w: Win, s: string) => {
    for (const c of s) {
      w.insert(w.text.length, c)
      await w.flush()
    }
  }
  /**
   * who의 기기가 지금 가진 것으로 채널 관리자의 스냅샷을 직접 만든다. edit을 주면 내용을 고친다(위조).
   * 엔진의 makeSnapshot과 같은 모양이다
   */
  const craft = (who: App, channel: string, edit?: (y: Y.Doc) => void) => {
    const ws = who.ws(t.ws) as unknown as Inside
    const e = ws.docs.get(hex(doc))!
    const parts = e.state ? [e.state] : []
    for (const c of ws.docChanges(doc)) if (c.payload.k === 'y') parts.push(c.payload.update)
    let state = compactY(parts)!
    if (edit) {
      const y = new Y.Doc()
      Y.applyUpdate(y, state)
      edit(y)
      state = Y.encodeStateAsUpdate(y)
    }
    const tips: DeviceTip[] = [...e.chain.tips()].filter(([, x]) => x.seq > 0 && x.hash).map(([d, x]) => [fromHex(d), x.seq, x.hash!])
    const cids: CidDecl[] = e.chain.declarations().map(([id, d, at]) => [id, fromHex(d), at])
    const m = ws.members.length
    const S = ws.members.latest()!
    const key = ws.keys.get(WS_KEYS, S.epoch)!
    const head = { ws: ws.id, doc, dev: who.actor.device.publicKey, m, at: t.clock.now() }
    return makeSnapshot(who.actor.device, { ...head, mh: ws.members.hashAt(m)!, tips, cids, kind: 'y', state: sealSnapState(key, state, head), ep: S.epoch, c: fromHex(channel) }).raw
  }
  /** 앞의 두 글자를 지운 위조 */
  const cut = (y: Y.Doc) => y.getText(NOTE_TEXT).delete(0, 2)
  /** 끊긴 기기를 다시 잇는다(시계를 돌려 다시 걸게 한다) */
  const reconnect = async (addr: string) => {
    t.wire.down.delete(addr)
    for (let i = 0; i < 12; i++) {
      t.clock.advance(10_000)
      await t.sync(t.apps, 2)
    }
  }
  return { ...t, ch, other, note: info.id, doc, typeEach, craft, cut, reconnect }
}

describe('공개 채널 노트의 스냅샷', () => {
  it('채널의 관리자 기기가 압축하고, 변경을 다 가진 기기는 받을 때 내용을 맞춰 본다', async () => {
    const t = await withChannelNote()
    const wb = await Win.open(t.b, t.ws, t.note)
    await t.typeEach(wb, '비가채널관리자로서스무글자넘게적어압축되게함')
    await t.sync()
    // 관리자 기기(a)보다 채널 관리자(b)가 먼저 만든다
    expect(events(t.b, 'sync.snap.made').length).toBe(1)
    expect(events(t.b, 'sync.snap.made')[0]['manager']).toBe(true)
    expect(events(t.a, 'sync.snap.made')).toEqual([])
    const s = parseSnapshot(t.b.ws(t.ws).docSnaps(t.doc)[0]).snap
    expect(hex(s.c!)).toBe(t.ch.id)
    for (const n of [t.a, t.c]) {
      expect(events(n, 'sync.snap.verified').map((l) => l['via'])).toEqual(['local'])
      expect(n.ws(t.ws).docSnaps(t.doc).length).toBe(1)
      expect(n.ws(t.ws).summary().unverified).toBe(0)
      expect(await read(n, t.ws, t.note)).toBe(wb.text)
    }
    // 다시 켜도 다시 맞춰 보지 않는다(맞춰 본 것을 적어 둔다)
    await t.c.mgr.shutdown()
    const c2 = t.mk('c', t.c.root)
    expect(c2.ws(t.ws).summary().unverified).toBe(0)
    expect(await read(c2, t.ws, t.note)).toBe(wb.text)
  })

  it('새 기기는 채널 관리자의 스냅샷을 받아 두고, 다른 기기에서 압축 전의 변경을 받아 맞춰 본다', async () => {
    const t = await withChannelNote()
    const wb = await Win.open(t.b, t.ws, t.note)
    await t.typeEach(wb, '새기기가받을스냅샷을위해스무글자넘게적는다')
    await t.sync()
    const d = t.mk('d')
    await d.run('ws.join', { invite: t.invite, password: '사내암호', userName: '디', peer: t.a.addr })
    await t.sync([...t.apps, d], 8)
    expect(await read(d, t.ws, t.note)).toBe(wb.text)
    expect(d.ws(t.ws).docSnaps(t.doc).length).toBe(1)
    // 받을 때는 변경이 없어 받아 두기만 하고(wait), 다른 기기에서 받아 맞춘다(peer)
    expect(events(d, 'sync.snap.unverified').map((l) => l['reason'])).toContain('wait')
    expect(events(d, 'sync.snap.verified').map((l) => l['via'])).toEqual(['peer'])
    expect(d.ws(t.ws).summary().unverified).toBe(0)
    expect(events(d, 'sync.snap.forged')).toEqual([])
    // 맞춰 본 뒤에는 이 기기도 스냅샷 위에 이어 쓴다
    const wd = await Win.open(d, t.ws, t.note)
    await t.typeEach(wd, '디도씀')
    await t.sync([...t.apps, d], 4)
    expect(await read(t.b, t.ws, t.note)).toBe(wd.text)
  })

  it('SYNC-0209 SYNC-0202 SYNC-0208 위조한 내용, 관리자가 아닌 사람, 다른 채널로 옮긴 노트, 모르는 노트의 스냅샷', async () => {
    const t = await withChannelNote()
    const wb = await Win.open(t.b, t.ws, t.note)
    await t.typeEach(wb, '열글자만적는다')
    await t.sync()
    const c = t.c.ws(t.ws)
    // 변경을 다 가진 기기는 받을 때 위조를 잡는다
    expect(c.receiveSnap(t.craft(t.b, t.ch.id, t.cut))).toEqual({ status: 'rejected', code: 'SYNC-0209' })
    expect(events(t.c, 'sync.snap.rejected').map((l) => [l['code'], l['reason'], l['via']])).toEqual([['SYNC-0209', 'content', 'local']])
    // 그 채널의 관리자가 아닌 사람(c)
    expect(t.a.ws(t.ws).receiveSnap(t.craft(t.c, t.ch.id))).toEqual({ status: 'rejected', code: 'SYNC-0202' })
    expect(events(t.a, 'sync.snap.rejected').at(-1)!['reason']).toBe('manager')
    // 노트가 있지 않은 채널의 관리자로서 만든 것
    expect(c.receiveSnap(t.craft(t.b, t.other.id))).toEqual({ status: 'rejected', code: 'SYNC-0202' })
    expect(events(t.c, 'sync.snap.rejected').at(-1)!['reason']).toBe('moved')
    // 노트를 아직 모르면(목록 기록을 받기 전) 보류했다가, 노트 본문이 아닌 변경이 들어오면 다시 본다
    const hooks = c.snapChannels.splice(0)
    expect(c.receiveSnap(t.craft(t.b, t.ch.id))).toEqual({ status: 'pending', code: 'SYNC-0208', scope: undefined })
    c.snapChannels.push(...hooks)
    expect(c.docSnaps(t.doc)).toEqual([])
    await t.b.run('wsnote.rename', { ws: t.ws, note: t.note, title: '설계 노트 2' })
    await t.sync()
    expect(c.docSnaps(t.doc).length).toBe(1)
    expect(events(t.c, 'sync.snap.verified').map((l) => l['via'])).toEqual(['local'])
    expect(await read(t.c, t.ws, t.note)).toBe(wb.text)
  })

  it('채널 관리자의 스냅샷(c)은 비공개 채널 문서(s)에 붙지 않고, 관리자 쪽 확인(verifySnapshot)으로는 받지 않는다', async () => {
    const t = await withChannelNote()
    const wb = await Win.open(t.b, t.ws, t.note)
    await t.typeEach(wb, '형식')
    await t.sync()
    const s = parseSnapshot(t.craft(t.b, t.ch.id)).snap
    expect(hex(s.c!)).toBe(t.ch.id)
    expect(() => parseSnapshot(makeSnapshot(t.b.actor.device, { ...s, scope: fromHex(t.ch.id) }).raw)).toThrow(expect.objectContaining({ code: 'SYNC-0111' }))
    expect(() => verifySnapshot(parseSnapshot(t.craft(t.b, t.ch.id)), t.a.ws(t.ws).members)).toThrow(expect.objectContaining({ code: 'SYNC-0202' }))
  })

  it('SYNC-0209 변경이 없는 기기가 받아 둔 위조 스냅샷은 다른 기기에서 받은 변경으로 잡아내 버리고 노트를 다시 만든다', async () => {
    const t = await withChannelNote()
    const wb = await Win.open(t.b, t.ws, t.note)
    // b만 떨어져 쓴다: b가 스냅샷을 만들고, a와 c는 그 변경을 아직 모른다
    t.wire.down.add(t.b.addr)
    t.wire.cut()
    await t.typeEach(wb, '떨어져서스무글자넘게적어압축까지한다이만큼')
    expect(events(t.b, 'sync.snap.made').length).toBe(1)
    // b가 위조한 것을 c에게만 건넨다. c는 변경이 없어 받아 둔다
    const forged = t.craft(t.b, t.ch.id, t.cut)
    expect(t.c.ws(t.ws).receiveSnap(forged)).toEqual({ status: 'applied' })
    expect(t.c.ws(t.ws).summary().unverified).toBe(1)
    // b가 돌아오면 a가 b의 스냅샷을 b의 변경으로 맞춰 보고, c는 a에게서 그 변경을 받아 위조를 잡는다
    await t.reconnect(t.b.addr)
    expect(events(t.a, 'sync.snap.verified').map((l) => l['via'])).toContain('peer')
    expect(events(t.c, 'sync.snap.forged').map((l) => [l['code'], l['reason']])).toEqual([['SYNC-0209', 'content']])
    // 변경을 다 가진 b는 위조본을 받자마자 거절한다
    expect(events(t.b, 'sync.snap.rejected').map((l) => [l['code'], l['via']])).toEqual([['SYNC-0209', 'local']])
    expect(events(t.c, 'sync.rebuilt').length).toBeGreaterThan(0)
    expect(t.c.ws(t.ws).summary().unverified).toBe(0)
    expect(t.c.ws(t.ws).docSnaps(t.doc).some((r) => Buffer.compare(Buffer.from(r), Buffer.from(forged)) === 0)).toBe(false)
    for (const n of t.apps) expect(await read(n, t.ws, t.note)).toBe(wb.text)
  })
})
