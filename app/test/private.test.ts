// 워크스페이스 키와 키 교체, 비공개 채널과 DM. 연결은 메모리 안의 연결망으로 대신한다.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ChannelInfo, ChannelSettings, ChatMessage, ChatPage, MemberInfo, WorkspaceInfo } from '../src/shared/api'
import { segDoc, segOf } from '../src/main/chat/view'
import { makeChange, readChange } from '../src/main/format/change'
import { hex, keyId, randomKey, wrapKey } from '../src/main/format/crypto'
import { keyPlace } from '../src/main/format/members'
import { Workspace } from '../src/main/sync/workspace'
import { team, type App } from './app-helpers'
import { makeLogger, tmp } from './helpers'
import { PARAMS, actor, codeOf, id16 } from './sync-helpers'

const fromHex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'))
const DOC = id16('doc')
const msg = (text: string) => ({ k: 'msg' as const, ch: id16('ch'), seg: '2026-12', text, at: 1 })

function solo(name = 'admin', root = join(tmp(), 'workspaces')) {
  const a = actor(name)
  const logger = makeLogger()
  return { a, logger, deps: { root, device: a.device, log: logger.module('sync') }, root }
}
const create = (s: ReturnType<typeof solo>) => Workspace.create(s.deps, s.a.me, { name: '팀', userName: '관리자', password: '사내암호', params: PARAMS })
const join_ = (s: ReturnType<typeof solo>, ws: Workspace) => Workspace.join(s.deps, s.a.me, { invite: ws.invite()!, password: '사내암호', userName: s.a.name })
/** 관리 기록과 등록만 주고받는다(키는 아직) */
function introduce(ws: Workspace, w: Workspace) {
  for (const raw of ws.members.records()) w.receiveAdmin(raw)
  ws.receiveReg(w.ownReg()!)
}

async function setup(names = ['a', 'b', 'c']) {
  const t = await team(names)
  // b와 c도 직접 잇는다: 비공개 채널의 것은 그 채널에 든 기기끼리만 주고받는다
  await t.b.run('sync.addPeer', { ws: t.ws, addr: t.c.addr })
  await t.sync()
  const user = async (name: string) => (await t.a.run<MemberInfo[]>('ws.members', { ws: t.ws })).find((m) => m.name === name)!.user
  const channels = (n: App) => n.run<ChannelInfo[]>('chat.channels', { ws: t.ws })
  const post = (n: App, channel: string, text: string, thread?: string) => {
    t.clock.advance(1000)
    return n.run<ChatMessage>('chat.post', { ws: t.ws, channel, text, thread })
  }
  const texts = async (n: App, channel: string) => (await n.run<ChatPage>('chat.messages', { ws: t.ws, channel })).messages.map((m) => m.text)
  const info = async (n: App) => (await n.run<WorkspaceInfo[]>('ws.list')).find((w) => w.id === t.ws)!
  /** 그 기기의 로그 전부(동기화, 채팅) */
  const logs = (n: App) => JSON.stringify([...n.logger.query({}), ...n.modLog.query({})])
  /** 그 기기의 워크스페이스 폴더에 있는 모든 파일의 바이트 */
  const disk = (n: App) => {
    const out: Buffer[] = []
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) e.isDirectory() ? walk(join(dir, e.name)) : out.push(readFileSync(join(dir, e.name)))
    }
    walk(join(n.root, t.ws))
    return Buffer.concat(out)
  }
  return { ...t, user, channels, post, texts, info, logs, disk }
}

describe('워크스페이스 키', () => {
  it('SYNC-0414 SYNC-0115 키를 받기 전에는 쓸 수 없고 받은 변경은 보류했다가, 키를 받으면 풀린다', () => {
    const admin = solo()
    const ws = create(admin)
    expect(ws.summary()).toMatchObject({ epoch: 1, keysMissing: 0 })
    const sent = ws.write(DOC, msg('키로 잠근 글'))
    // 나가는 바이트는 암호문이다
    expect(readChange(sent.raw).change.payload).toMatchObject({ k: 'e', ep: 1 })
    expect(Buffer.from(sent.raw).includes(Buffer.from('키로 잠근 글'))).toBe(false)

    const b = solo('b')
    const wb = join_(b, ws)
    introduce(ws, wb)
    expect(wb.phase()).toBe('active')
    // 키 교체 기록은 b가 등록하기 전에 쓴 것이라 b 앞으로 감싼 키가 없다
    expect(wb.missingKeys()).toEqual([[null, 1]])
    expect(wb.summary()).toMatchObject({ epoch: 1, keysMissing: 1 })
    expect(codeOf(() => wb.write(DOC, msg('아직')))).toBe('SYNC-0414')
    expect(wb.receive(sent.raw)).toMatchObject({ status: 'pending', code: 'SYNC-0115' })
    expect(wb.summary()).toMatchObject({ changes: 0, pending: 1 })

    // 키를 가진 멤버가 b의 기기 앞으로 감싸 건넨다
    const seen: string[] = []
    wb.on({ change: (a) => seen.push((a.change.payload as { text: string }).text) })
    expect(wb.acceptKeys(ws.keysFor(b.a.device.publicKey, wb.missingKeys()))).toBe(1)
    expect(seen).toEqual(['키로 잠근 글'])
    expect(wb.summary()).toMatchObject({ changes: 1, pending: 0, keysMissing: 0 })
    expect(ws.receive(wb.write(DOC, msg('이제 쓴다')).raw).status).toBe('applied')
    // 다시 열어도 키가 남아 있다
    expect(Workspace.open(b.deps, wb.hex).summary()).toMatchObject({ changes: 2, keysMissing: 0 })
    // 키는 로그에 없다
    expect(b.logger.query({ event: 'ws.key.received' })[0]).toMatchObject({ via: 'peer', count: 1 })
  })

  it('SYNC-0415 이 기기 앞으로 풀리지 않거나 관리 기록의 견줌값과 다른 키는 받지 않는다. 멤버가 아닌 기기에는 키를 주지 않는다', () => {
    const admin = solo()
    const ws = create(admin)
    const b = solo('b')
    const wb = join_(b, ws)
    // 등록을 받기 전: 멤버가 아니다
    expect(ws.keysFor(b.a.device.publicKey, [[null, 1]])).toEqual([])
    introduce(ws, wb)
    const place = keyPlace(ws.id, undefined, 1, b.a.device.publicKey)
    // 다른 기기 앞으로 감싼 것, 자리(세대)가 다른 것, 견줌값이 다른 키
    const other = solo('c')
    const forOther = ws.keysFor(b.a.device.publicKey, [[null, 1]])[0][2]
    expect(wb.acceptKeys([[null, 1, wrapKey(other.a.device.boxPublicKey, randomKey(), place)]], 'c1')).toBe(0)
    expect(wb.acceptKeys([[null, 1, wrapKey(b.a.device.boxPublicKey, randomKey(), keyPlace(ws.id, undefined, 2, b.a.device.publicKey))]], 'c2')).toBe(0)
    expect(wb.acceptKeys([[null, 1, wrapKey(b.a.device.boxPublicKey, randomKey(), place)]], 'c3')).toBe(0)
    expect(wb.acceptKeys([[null, 1, new Uint8Array(112)]], 'c4')).toBe(0)
    expect(b.logger.query({ code: 'SYNC-0415' })).toHaveLength(4)
    expect(b.logger.query({ code: 'SYNC-0415' })[0]).toMatchObject({ event: 'ws.key.rejected', via: 'peer', ep: 1 })
    expect(wb.summary().keysMissing).toBe(1)
    // 아직 기록에 없는 세대의 키는 견줄 것이 없어 넣지 않는다
    expect(wb.acceptKeys([[null, 7, forOther]])).toBe(0)
    expect(wb.acceptKeys([[null, 1, forOther]])).toBe(1)
  })

  it('SYNC-0116 SYNC-0117 키가 생긴 뒤의 평문, 세대가 다른 암호문, 다른 자리에서 옮겨 온 암호문은 받지 않는다', () => {
    const admin = solo()
    const ws = create(admin)
    const b = solo('b')
    const wb = join_(b, ws)
    introduce(ws, wb)
    wb.acceptKeys(ws.keysFor(b.a.device.publicKey, wb.missingKeys()))
    const m = ws.members.length
    const base = { ws: ws.id, doc: DOC, seq: 1, prev: null, m, clock: 9 }
    const reason = () => admin.logger.query({ event: 'sync.change.rejected' })[0] // 새것부터 나온다
    // 평문
    expect(ws.receive(makeChange(b.a.device, { ...base, payload: msg('평문') }).raw)).toMatchObject({ status: 'rejected', code: 'SYNC-0116' })
    expect(reason()).toMatchObject({ reason: 'plain', epoch: 1 })
    // 세대가 다르다
    const sealed = wb.sealFor(DOC, 1, msg('잠근 글')) as { k: 'e'; ep: number; c: Uint8Array }
    expect(ws.receive(makeChange(b.a.device, { ...base, payload: { ...sealed, ep: 2 } }).raw)).toMatchObject({ status: 'rejected', code: 'SYNC-0116' })
    expect(reason()).toMatchObject({ reason: 'epoch', ep: 2, epoch: 1 })
    // 다른 문서, 다른 번호에 쓰려고 잠근 것을 옮겨 왔다
    const elsewhere = wb.sealFor(id16('other'), 1, msg('다른 문서의 글'))
    expect(ws.receive(makeChange(b.a.device, { ...base, payload: elsewhere }).raw)).toMatchObject({ status: 'rejected', code: 'SYNC-0117' })
    expect(ws.receive(makeChange(b.a.device, { ...base, payload: wb.sealFor(DOC, 2, msg('다른 번호')) }).raw)).toMatchObject({ status: 'rejected', code: 'SYNC-0117' })
    // 암호문을 고쳤다
    const bent = { ...sealed, c: Uint8Array.from(sealed.c) }
    bent.c[20] ^= 1
    expect(ws.receive(makeChange(b.a.device, { ...base, payload: bent }).raw)).toMatchObject({ status: 'rejected', code: 'SYNC-0117' })
    // 제대로 된 것
    expect(ws.receive(makeChange(b.a.device, { ...base, payload: sealed }).raw).status).toBe('applied')
    expect(JSON.stringify(admin.logger.query({}))).not.toContain('잠근 글')
  })

  it('키가 없던 워크스페이스(암호화 전에 만든 것)는 관리자 기기가 열 때 첫 키를 만들고, 전에 쓴 평문 변경은 그대로 남는다', () => {
    const s = solo()
    const ws = create(s)
    // 암호화 전의 모양을 만든다: 관리 기록은 만들기 하나뿐이고, 변경은 평문이다
    const old = solo('admin', join(tmp(), 'workspaces'))
    const legacy = Workspace.join({ ...old.deps, device: { ...old.a.device } }, old.a.me, { invite: ws.invite()!, password: '', userName: '관리자' })
    // (같은 기기의 빈 폴더에 만들기 기록만 넣으면 그 기기가 관리자이므로 곧바로 첫 키를 만든다)
    legacy.receiveAdmin(ws.members.records()[0])
    expect(legacy.summary()).toMatchObject({ admin: 2, epoch: 1 })
    expect(old.logger.query({ event: 'ws.key.rotated' })[0]).toMatchObject({ ep: 1, count: 1 })
    // 키가 생기기 전의 위치(m: 1)를 적은 평문은 받는다. 그 뒤의 위치를 적은 평문은 받지 않는다
    const plain = makeChange(old.a.device, { ws: ws.id, doc: DOC, seq: 1, prev: null, m: 1, clock: 3, payload: msg('예전 글') })
    expect(legacy.receive(plain.raw).status).toBe('applied')
    const late = makeChange(old.a.device, { ws: ws.id, doc: DOC, seq: 2, prev: plain.hash, m: 2, clock: 4, payload: msg('평문') })
    expect(legacy.receive(late.raw)).toMatchObject({ status: 'rejected', code: 'SYNC-0116' })
    expect(readChange(legacy.write(DOC, msg('새 글')).raw).change.payload.k).toBe('e')
    expect(Workspace.open(old.deps, legacy.hex).summary()).toMatchObject({ admin: 2, changes: 2, epoch: 1 })
  })

  it('멤버를 내보내거나 기기를 폐기하면 관리자 기기가 키를 바꾼다. 빠진 기기는 새 키를 받지 못한다', async () => {
    const t = await setup()
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    await t.sync()
    await t.post(t.b, ch.id, '내보내기 전의 글')
    await t.sync()
    const wa = t.a.ws(t.ws)
    const devB = t.b.actor.device.publicKey
    expect(wa.summary().epoch).toBe(1)
    // 참여한 기기는 연결되면서 키를 받았다
    for (const n of [t.b, t.c]) expect(n.ws(t.ws).summary()).toMatchObject({ epoch: 1, keysMissing: 0 })

    await t.a.run('ws.removeMember', { ws: t.ws, user: await t.user('b') })
    await t.sync()
    expect(wa.summary().epoch).toBe(2)
    const rekey = wa.members.actionAt(wa.members.length)!
    expect(rekey.k).toBe('rekey')
    if (rekey.k !== 'rekey') throw new Error('unreachable')
    // 새 키는 남은 기기(a, c) 앞으로만 감쌌다
    expect(rekey.keys.map(([d]) => hex(d)).sort()).toEqual([hex(t.a.actor.device.publicKey), hex(t.c.actor.device.publicKey)].sort())
    expect(wa.keysFor(devB, [[null, 2]])).toEqual([])
    expect(wa.keysFor(devB, [[null, 1]])).toEqual([])
    expect(t.a.logger.query({ event: 'ws.key.rotated' }).map((l) => l['ep'])).toEqual([2, 1])

    // 남은 멤버는 새 키로 쓰고 읽는다
    const m = await t.post(t.c, ch.id, '내보낸 뒤의 글')
    await t.sync()
    expect(await t.texts(t.a, ch.id)).toEqual(['내보내기 전의 글', '내보낸 뒤의 글'])
    const last = wa.docRaws(segDoc(fromHex(ch.id), segOf(m.at))).at(-1)!
    expect(readChange(last).change.payload).toMatchObject({ k: 'e', ep: 2 })
    // 빠진 기기에는 새 글이 가지 않았다
    expect(await t.texts(t.b, ch.id)).toEqual(['내보내기 전의 글'])

    // 기기 폐기도 같다
    const devC = (await t.a.run<{ dev: string; me: boolean }[]>('ws.devices', { ws: t.ws })).find((d) => !d.me)!
    await t.a.run('ws.revokeDevice', { ws: t.ws, dev: devC.dev })
    await t.sync()
    expect(wa.summary().epoch).toBe(3)
    await t.post(t.a, ch.id, '혼자 남았다')
    // 역할만 낮춘 것으로는 바꾸지 않는다(읽을 수는 있다)
    expect(t.a.logger.query({ event: 'ws.key.rotated' })).toHaveLength(3)
  })
})

describe('비공개 채널', () => {
  it('만든 사람과 고른 멤버에게만 보이고, 다른 멤버의 기기에는 채널이 있다는 것도 가지 않는다', async () => {
    const t = await setup()
    const open = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '인사 평가', private: true, members: [await t.user('b')] })
    expect(ch).toMatchObject({ kind: 'private', name: '인사 평가', admin: true, ready: true })
    expect(ch.members!.map((m) => m.name).sort()).toEqual(['a', 'b'])
    const root = await t.post(t.a, ch.id, '연봉 조정안입니다')
    await t.sync()

    // b: 채널과 글이 보인다
    expect((await t.channels(t.b)).map((c) => [c.kind, c.name])).toEqual([
      ['public', '일반'],
      ['private', '인사 평가'],
    ])
    expect((await t.channels(t.b))[1]).toMatchObject({ admin: false, ready: true, unread: 1 })
    expect(await t.texts(t.b, ch.id)).toEqual(['연봉 조정안입니다'])
    // 답글, 반응, 수정도 채널 안에서 오간다
    const reply = await t.post(t.b, ch.id, '확인했습니다', root.id)
    await t.b.run('chat.react', { ws: t.ws, message: root.id, emoji: '👍', on: true })
    await t.a.run('chat.edit', { ws: t.ws, message: root.id, text: '연봉 조정안(수정)입니다' })
    await t.sync()
    const thread = await t.a.run<ChatMessage[]>('chat.thread', { ws: t.ws, message: root.id })
    expect(thread.map((m) => m.text)).toEqual(['연봉 조정안(수정)입니다', '확인했습니다'])
    expect(thread[0].reactions).toEqual([{ emoji: '👍', count: 1, mine: false, names: ['b'] }])
    expect((await t.b.run<ChatMessage[]>('chat.thread', { ws: t.ws, message: reply.id }))[0].edited).toBe(true)
    // 이름을 바꾼다: 채널 소유자(a)가 b를 관리자로 정한 뒤에 b가 바꾼다
    expect(await t.b.code('chat.renameChannel', { ws: t.ws, channel: ch.id, name: '인사' })).toBe('CHAT-0018')
    const people = (await t.a.run<ChannelSettings>('chat.channelSettings', { ws: t.ws, channel: ch.id })).people
    expect(people.map((p) => [p.owner, p.manager])).toEqual([
      [true, true],
      [false, false],
    ])
    await t.a.run('chat.setChannel', { ws: t.ws, channel: ch.id, managers: people.map((p) => p.user) })
    await t.sync()
    await t.b.run('chat.renameChannel', { ws: t.ws, channel: ch.id, name: '인사' })
    await t.sync()
    expect((await t.channels(t.a))[1].name).toBe('인사')

    // c: 목록에도, 기록에도, 디스크에도 없다
    expect((await t.channels(t.c)).map((c) => c.name)).toEqual(['일반'])
    expect(await t.c.code('chat.messages', { ws: t.ws, channel: ch.id })).toBe('CHAT-0001')
    expect(await t.c.code('chat.post', { ws: t.ws, channel: ch.id, text: '끼어들기' })).toBe('CHAT-0001')
    const wc = t.c.ws(t.ws)
    expect(wc.summary().channels).toBe(0)
    expect(wc.have().every((row) => row.length === 2)).toBe(true)
    expect(t.a.ws(t.ws).have().filter((row) => row[2] && hex(row[2]) === ch.id).length).toBe(2) // 이름 문서와 이달의 글
    expect(t.disk(t.c).includes(Buffer.from(ch.id, 'hex'))).toBe(false)
    expect(readdirSync(join(t.c.root, t.ws)).includes('chan')).toBe(false)
    // 채널의 키도 청할 수 없다
    expect(t.a.ws(t.ws).keysFor(t.c.actor.device.publicKey, [[fromHex(ch.id), 1]])).toEqual([])
    expect(t.a.ws(t.ws).keysFor(t.b.actor.device.publicKey, [[fromHex(ch.id), 1]])).toHaveLength(1)

    // 채널의 이름과 글은 로그에도, 어느 기기의 디스크에도 평문으로 없다
    for (const n of [t.a, t.b, t.c]) {
      expect(t.logs(n)).not.toContain('인사')
      expect(t.logs(n)).not.toContain('연봉')
      expect(t.disk(n).includes(Buffer.from('연봉'))).toBe(false)
      expect(t.disk(n).includes(Buffer.from('인사'))).toBe(false)
    }
    // 공개 채널은 그대로 모두에게 보인다
    await t.post(t.c, open.id, '공개 글')
    await t.sync()
    expect(await t.texts(t.b, open.id)).toEqual(['공개 글'])
    // 다시 켜도 채널과 글이 남는다
    await t.b.mgr.shutdown()
    const b2 = t.mk('b', t.b.root)
    expect((await b2.run<ChannelInfo[]>('chat.channels', { ws: t.ws })).map((c) => [c.kind, c.name, c.ready])).toEqual([
      ['public', '일반', undefined],
      ['private', '인사', true],
    ])
    expect((await b2.run<ChatPage>('chat.messages', { ws: t.ws, channel: ch.id })).messages.map((m) => m.text)).toEqual(['연봉 조정안(수정)입니다'])
  })

  it('SYNC-0416 채널에 없는 멤버는 채널에 쓸 수 없고, 범위 없는 변경이나 손으로 만든 변경으로도 글을 끼워 넣지 못한다', async () => {
    const t = await setup()
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '비밀', private: true, members: [await t.user('b')] })
    await t.post(t.a, ch.id, '채널의 글')
    await t.sync()
    const id = fromHex(ch.id)
    const seg = segOf(t.clock.now())
    const wc = t.c.ws(t.ws)
    const wa = t.a.ws(t.ws)
    const body = { k: 'msg' as const, ch: id, seg, text: '끼워 넣은 글', at: t.clock.now() }
    // 채널에 없는 기기는 그 범위로 쓰지 못한다
    expect(codeOf(() => wc.write(segDoc(id, seg), body, undefined, id))).toBe('SYNC-0416')
    // 범위 없이(워크스페이스의 모든 멤버가 쓸 수 있는 문서로) 같은 채널 ID를 적어 보낸다: 변경은 받지만 비공개 채널에는 들지 않는다
    wc.write(segDoc(id, seg), body)
    await t.sync()
    expect(await t.texts(t.a, ch.id)).toEqual(['채널의 글'])
    expect(await t.texts(t.b, ch.id)).toEqual(['채널의 글'])
    // 손으로 만든 변경에 범위를 달아 보낸다: 채널의 관리 기록이 그 기기를 모른다
    const forged = makeChange(t.c.actor.device, { ws: wa.id, doc: segDoc(id, seg), scope: id, seq: 1, prev: null, m: wa.members.length, sm: 2, clock: 99, payload: body })
    expect(wa.receive(forged.raw).status).toBe('rejected')
    // 채널의 첫 글을 가리키는 답글을 공개 문서에 써도 그 스레드에 들지 않는다
    const root = (await t.a.run<ChatPage>('chat.messages', { ws: t.ws, channel: ch.id })).messages[0]
    wc.write(segDoc(id, seg), { ...body, text: '끼워 넣은 답글', th: new Uint8Array(Buffer.from(root.id, 'base64url')) })
    await t.sync()
    expect((await t.a.run<ChatMessage[]>('chat.thread', { ws: t.ws, message: root.id })).map((m) => m.text)).toEqual(['채널의 글'])
    expect((await t.a.run<ChatPage>('chat.messages', { ws: t.ws, channel: ch.id })).messages[0].replies).toBe(0)
  })

  it('SYNC-0417 채널 관리자만 멤버를 더하고 뺀다. 더한 멤버는 지난 글을 받고, 뺀 멤버는 새 키와 새 글을 받지 못한다', async () => {
    const t = await setup()
    const [userB, userC] = [await t.user('b'), await t.user('c')]
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '기획', private: true, members: [userB] })
    await t.post(t.a, ch.id, '첫 글')
    await t.sync()
    expect(await t.b.code('chat.addMember', { ws: t.ws, channel: ch.id, user: userC })).toBe('SYNC-0417')
    expect(await t.c.code('chat.addMember', { ws: t.ws, channel: ch.id, user: userC })).toBe('CHAT-0001')
    expect(await t.a.code('chat.addMember', { ws: t.ws, channel: ch.id, user: userC }, 'ai')).toBe('CORE-0011')
    expect(await t.a.code('chat.addMember', { ws: t.ws, channel: ch.id, user: 'f'.repeat(16) })).toBe('SYNC-0418')

    // 더한다: c는 채널의 관리 기록, 키(지난 세대 포함), 지난 글을 받는다
    await t.a.run('chat.addMember', { ws: t.ws, channel: ch.id, user: userC })
    await t.sync()
    expect((await t.channels(t.c)).find((c) => c.id === ch.id)).toMatchObject({ kind: 'private', name: '기획', ready: true })
    expect(await t.texts(t.c, ch.id)).toEqual(['첫 글'])
    await t.post(t.c, ch.id, 'c의 글')
    await t.sync()
    for (const n of [t.a, t.b]) expect(await t.texts(n, ch.id)).toEqual(['첫 글', 'c의 글'])

    // 뺀다: 채널 키가 바뀌고, b에게는 그 뒤의 글이 가지 않는다
    await t.a.run('chat.removeMember', { ws: t.ws, channel: ch.id, user: userB })
    await t.sync()
    expect(t.a.logger.query({ event: 'ws.key.rotated' }).filter((l) => l['scope']).map((l) => l['ep'])).toEqual([2, 1])
    expect((await t.channels(t.b)).map((c) => c.id)).not.toContain(ch.id)
    expect(await t.b.code('chat.messages', { ws: t.ws, channel: ch.id })).toBe('CHAT-0001')
    expect(await t.b.code('chat.post', { ws: t.ws, channel: ch.id, text: '아직 있나' })).toBe('CHAT-0001')
    const wb = t.b.ws(t.ws)
    expect(codeOf(() => wb.write(segDoc(fromHex(ch.id), segOf(t.clock.now())), { k: 'msg', ch: fromHex(ch.id), seg: segOf(t.clock.now()), text: 'x', at: 1 }, undefined, fromHex(ch.id)))).toBe('SYNC-0416')
    await t.post(t.a, ch.id, 'b가 빠진 뒤의 글')
    await t.sync()
    expect(await t.texts(t.c, ch.id)).toEqual(['첫 글', 'c의 글', 'b가 빠진 뒤의 글'])
    expect(t.a.ws(t.ws).keysFor(t.b.actor.device.publicKey, [[fromHex(ch.id), 2]])).toEqual([])
    expect(t.disk(t.b).includes(Buffer.from('빠진 뒤'))).toBe(false)
    expect(wb.have().filter((row) => row[2] && hex(row[2]) === ch.id).flatMap((row) => row[1]).reduce((n, [, seq]) => n + seq, 0)).toBe(3) // 이름 하나, 글 둘
    // 다시 더할 수 있다
    expect(await t.a.code('chat.removeMember', { ws: t.ws, channel: ch.id, user: userB })).toBe('SYNC-0418')
  })

  it('워크스페이스에서 내보낸 멤버는 채널에서도 빠지고, 채널 관리자가 내보내졌으면 먼저 들어온 남은 멤버의 기기가 이어받는다', async () => {
    const t = await setup()
    const [userB, userC] = [await t.user('b'), await t.user('c')]
    // b가 만든 채널: b의 기기가 채널 관리자다
    const ch = await t.b.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '둘이서', private: true, members: [userC] })
    await t.post(t.b, ch.id, 'b의 글')
    await t.sync()
    expect((await t.channels(t.c)).find((c) => c.id === ch.id)).toMatchObject({ admin: false, adminUser: userB.slice(0, 16) })

    // 워크스페이스 관리자(a)는 이 채널을 모른다. b를 워크스페이스에서 내보낸다
    expect((await t.channels(t.a)).map((c) => c.id)).not.toContain(ch.id)
    await t.a.run('ws.removeMember', { ws: t.ws, user: userB })
    await t.sync()
    // c가 이어받아 b를 채널에서 빼고 키를 바꿨다
    const mine = (await t.channels(t.c)).find((c) => c.id === ch.id)!
    expect(mine).toMatchObject({ admin: true, adminUser: userC.slice(0, 16), ready: true })
    expect(mine.members!.map((m) => m.user)).toEqual([userC.slice(0, 16)])
    const added = t.c.logger.query({ event: 'member.record.added' }).filter((l) => l['scope'] && l['local'])
    expect(added.map((l) => l['k']).reverse()).toEqual(['succeed', 'remove', 'rekey'])
    await t.post(t.c, ch.id, '혼자 남은 채널')
    expect(await t.texts(t.c, ch.id)).toEqual(['b의 글', '혼자 남은 채널'])
    expect(readChange(t.c.ws(t.ws).docRaws(segDoc(fromHex(ch.id), segOf(t.clock.now())), fromHex(ch.id)).at(-1)!).change.payload).toMatchObject({ k: 'e', ep: 2 })
  })
})

describe('DM', () => {
  it('둘만 보는 대화다. 같은 상대와 다시 열면 같은 대화가 나오고, 새 글은 멘션이 없어도 알린다', async () => {
    const t = await setup()
    const [userA, userC] = [await t.user('a'), await t.user('c')]
    const dm = await t.b.run<ChannelInfo>('chat.openDm', { ws: t.ws, users: [userC] })
    expect(dm).toMatchObject({ kind: 'dm', name: 'c', ready: true, notify: 'all' })
    expect((await t.b.run<ChannelInfo>('chat.openDm', { ws: t.ws, users: [userC] })).id).toBe(dm.id)
    t.c.alerts.length = 0
    await t.post(t.b, dm.id, '점심 같이 하실래요')
    await t.sync()
    await new Promise((r) => setTimeout(r, 20))
    // 받는 쪽에서는 상대의 이름으로 보인다
    expect((await t.channels(t.c)).find((c) => c.id === dm.id)).toMatchObject({ kind: 'dm', name: 'b', unread: 1 })
    expect(await t.texts(t.c, dm.id)).toEqual(['점심 같이 하실래요'])
    expect(t.c.alerts).toHaveLength(1)
    expect(t.c.alerts[0].title).toContain('b')
    expect(t.c.alerts[0].title).not.toContain('#')
    // 받은 쪽이 같은 상대와 열어도 같은 대화다
    expect((await t.c.run<ChannelInfo>('chat.openDm', { ws: t.ws, users: [await t.user('b')] })).id).toBe(dm.id)
    await t.post(t.c, dm.id, '좋아요')
    await t.sync()
    expect(await t.texts(t.b, dm.id)).toEqual(['점심 같이 하실래요', '좋아요'])

    // 관리자(a)에게도 보이지 않는다
    expect((await t.channels(t.a)).length).toBe(0)
    expect(t.a.ws(t.ws).summary().channels).toBe(0)
    expect(t.disk(t.a).includes(Buffer.from('점심'))).toBe(false)
    for (const n of [t.a, t.b, t.c]) expect(t.logs(n)).not.toContain('점심')

    // DM에는 이름을 붙이거나 사람을 더하고 빼지 않는다
    expect(await t.b.code('chat.renameChannel', { ws: t.ws, channel: dm.id, name: '점심 모임' })).toBe('CHAT-0014')
    expect(await t.b.code('chat.addMember', { ws: t.ws, channel: dm.id, user: userA })).toBe('SYNC-0418')
    expect(await t.b.code('chat.removeMember', { ws: t.ws, channel: dm.id, user: userC })).toBe('SYNC-0418')
    expect(await t.b.code('chat.openDm', { ws: t.ws, users: ['f'.repeat(16)] })).toBe('SYNC-0418')
    // 여러 명과 열면 그룹 DM이다(다른 대화)
    const group = await t.b.run<ChannelInfo>('chat.openDm', { ws: t.ws, users: [userA, userC] })
    expect(group.id).not.toBe(dm.id)
    expect(group.members!.map((m) => m.name).sort()).toEqual(['a', 'b', 'c'])
    expect(group.name).toBe('a, c')
    await t.sync()
    expect((await t.channels(t.a)).map((c) => [c.kind, c.name])).toEqual([['dm', 'b, c']])
  })

  it('MEMBER-0112 채널 기록이 적은 워크스페이스 기록을 아직 못 받았으면 기다렸다가 잇는다', async () => {
    const t = await setup()
    const userC = await t.user('c')
    const wb = t.b.ws(t.ws)
    const wc = t.c.ws(t.ws)
    const id = wb.openChannel([userC], true)
    const records = wb.chanRecords(id)
    expect(records.length).toBe(2) // 열기와 첫 키
    // 워크스페이스 기록이 모자란 기기: 같은 초대로 참여했지만 관리 기록을 하나만 받았다
    const d = solo('d')
    const wd = Workspace.join(d.deps, d.a.me, { invite: t.invite, password: '사내암호', userName: 'd' })
    wd.receiveAdmin(wb.members.records()[0])
    expect(wd.receiveAdmin(records[0])).toMatchObject({ status: 'pending', code: 'MEMBER-0112' })
    // 나머지를 받으면 이어진다
    for (const raw of wb.members.records().slice(1)) wd.receiveAdmin(raw)
    for (const id of wb.members.regIds()) wd.receiveReg(wb.members.regRaw(id)!)
    expect(wd.chanRecords(id).length).toBe(1)
    // 받은 쪽(c)은 키 교체 기록에서 자기 앞으로 감싼 키를 꺼냈다
    await t.sync()
    expect(wc.channelViews().find((c) => c.id === hex(id))).toMatchObject({ dm: true, ready: true, admin: false })
    expect(t.c.logger.query({ event: 'ws.key.received' }).some((l) => l['via'] === 'record' && l['scope'])).toBe(true)
    expect(keyId(randomKey()).length).toBe(32)
  })
})

describe('비공개 채널 나가기와 넘기기', () => {
  it('멤버가 나가면 소유자 기기가 빼고 키를 바꾼다. 소유자가 나가면 남은 사람이 이어받는다. 다시 더하면 다시 보인다', async () => {
    const t = await setup()
    const [userB, userC] = [await t.user('b'), await t.user('c')]
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '기획', private: true, members: [userB, userC] })
    await t.post(t.a, ch.id, '첫 글')
    await t.sync()

    // c가 나간다: c의 목록에서는 바로 숨고, 소유자(a) 기기가 요청을 보고 c를 뺀다
    await t.c.run('chat.leaveChannel', { ws: t.ws, channel: ch.id })
    expect((await t.channels(t.c)).find((c) => c.id === ch.id)?.left).toBe(true)
    await t.sync()
    await t.sync()
    expect((await t.channels(t.a)).find((c) => c.id === ch.id)!.members!.map((m) => m.user)).toEqual([(await t.user('a')).slice(0, 16), userB.slice(0, 16)])
    expect((await t.channels(t.c)).map((c) => c.id)).not.toContain(ch.id)
    expect(t.a.modLog.query({ event: 'chat.channel.member' }).map((l) => l['op'])).toContain('leave')
    await t.post(t.a, ch.id, 'c가 나간 뒤')
    await t.sync()
    expect(t.disk(t.c).includes(Buffer.from('나간 뒤'))).toBe(false)

    // 다시 더하면 다시 보인다(나가기 요청보다 뒤에 더한 것)
    await t.a.run('chat.addMember', { ws: t.ws, channel: ch.id, user: userC })
    await t.sync()
    await t.sync()
    expect((await t.channels(t.c)).find((c) => c.id === ch.id)).toMatchObject({ ready: true })
    expect((await t.channels(t.c)).find((c) => c.id === ch.id)?.left).toBeUndefined()
    expect((await t.channels(t.a)).find((c) => c.id === ch.id)!.members).toHaveLength(3)

    // 소유자(a)가 나간다: 남은 사람 가운데 가장 먼저 들어온 b의 기기가 이어받는다
    await t.a.run('chat.leaveChannel', { ws: t.ws, channel: ch.id })
    await t.sync()
    await t.sync()
    expect((await t.channels(t.a)).map((c) => c.id)).not.toContain(ch.id)
    expect((await t.channels(t.b)).find((c) => c.id === ch.id)).toMatchObject({ admin: true, adminUser: userB.slice(0, 16) })
    await t.post(t.b, ch.id, 'a가 나간 뒤')
    await t.sync()
    expect(await t.texts(t.c, ch.id)).toContain('a가 나간 뒤')
    expect(t.disk(t.a).includes(Buffer.from('a가 나간 뒤'))).toBe(false)
  })

  it('소유자를 넘긴다. 넘긴 기기는 더는 멤버를 고치지 못한다. SYNC-0418', async () => {
    const t = await setup()
    const [userB, userC] = [await t.user('b'), await t.user('c')]
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '기획', private: true, members: [userB] })
    await t.sync()
    expect(await t.b.code('chat.transferChannel', { ws: t.ws, channel: ch.id, user: userB })).toBe('SYNC-0417')
    expect(await t.a.code('chat.transferChannel', { ws: t.ws, channel: ch.id, user: userC })).toBe('SYNC-0418')
    expect(await t.a.code('chat.transferChannel', { ws: t.ws, channel: ch.id, user: userB }, 'ai')).toBe('CORE-0011')
    await t.a.run('chat.transferChannel', { ws: t.ws, channel: ch.id, user: userB })
    await t.sync()
    for (const n of [t.a, t.b]) expect((await t.channels(n)).find((c) => c.id === ch.id)).toMatchObject({ adminUser: userB.slice(0, 16) })
    expect((await t.channels(t.b)).find((c) => c.id === ch.id)!.admin).toBe(true)
    expect(await t.a.code('chat.addMember', { ws: t.ws, channel: ch.id, user: userC })).toBe('SYNC-0417')
    await t.b.run('chat.addMember', { ws: t.ws, channel: ch.id, user: userC })
    await t.sync()
    expect((await t.channels(t.c)).find((c) => c.id === ch.id)).toMatchObject({ ready: true })
    // DM에는 소유자가 없다
    const dm = await t.a.run<ChannelInfo>('chat.openDm', { ws: t.ws, users: [userB] })
    expect(await t.a.code('chat.transferChannel', { ws: t.ws, channel: dm.id, user: userB })).toBe('SYNC-0418')
  })
})
