// 공유 노트 폴더: 채널 안에 폴더를 두고(3단계까지) 노트를 넣는다. 모든 멤버(비공개 채널이면 그 채널 멤버)가 같은 구조를 본다.
import { describe, expect, it } from 'vitest'
import type { ChannelInfo, MemberInfo, WsNoteFolder, WsNoteInfo } from '../src/shared/api'
import type { AppError } from '../src/shared/codes'
import { tocDoc } from '../src/main/chat/view'
import { Win, team, type App } from './app-helpers'

const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
const list = (n: App, ws: string) => n.run<WsNoteInfo[]>('wsnote.list', { ws })
const folders = (n: App, ws: string) => n.run<WsNoteFolder[]>('wsnote.folders', { ws })
const noteIn = async (n: App, ws: string, id: string) => (await list(n, ws)).find((i) => i.id === id)!

async function withChannels() {
  const t = await team(['a', 'b', 'c'], ['에이', '비', '씨'])
  const users = await t.a.run<MemberInfo[]>('ws.members', { ws: t.ws })
  const user = (name: string) => users.find((u) => u.name === name)!.user
  const general = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
  const plan = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '기획' })
  const secret = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '인사', private: true, members: [user('비')] })
  await t.sync()
  return { ...t, general, plan, secret }
}

describe('공유 노트 폴더', () => {
  it('채널 안의 폴더와 그 안의 폴더를 모두가 같이 보고, 노트를 넣고 빼며, 폴더를 지우면 노트는 위로 올라간다', async () => {
    const t = await withChannels()
    const meet = await t.a.run<WsNoteFolder>('wsnote.folderCreate', { ws: t.ws, name: '회의록', channel: t.general.id })
    const y26 = await t.b.run<WsNoteFolder>('wsnote.folderCreate', { ws: t.ws, name: '2026', parent: meet.id }).catch(() => undefined)
    // b는 아직 a의 폴더를 받지 못했다
    expect(y26).toBeUndefined()
    await t.sync()
    const sub = await t.b.run<WsNoteFolder>('wsnote.folderCreate', { ws: t.ws, name: '2026', parent: meet.id })
    expect(sub).toMatchObject({ channel: t.general.id, parent: meet.id })
    await t.sync()
    // 폴더 안에 만들면 채널은 폴더의 것이다
    const n = await t.c.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '12월 회의', content: '안건', folder: sub.id })
    expect(n).toMatchObject({ channel: t.general.id, folder: sub.id })
    await t.sync()
    for (const x of t.apps) {
      expect((await folders(x, t.ws)).map((f) => [f.name, f.parent ?? null])).toEqual([
        ['2026', meet.id],
        ['회의록', null],
      ])
      expect((await noteIn(x, t.ws, n.id)).folder).toBe(sub.id)
    }
    // 이름 바꾸기
    await t.a.run('wsnote.folderRename', { ws: t.ws, folder: meet.id, name: '정기 회의' })
    // 위 폴더를 지우면 안의 폴더가 맨 위로, 그 폴더를 지우면 노트가 맨 위로
    await t.b.run('wsnote.folderDelete', { ws: t.ws, folder: meet.id })
    await t.sync()
    for (const x of t.apps) expect(await folders(x, t.ws)).toEqual([{ id: sub.id, name: '2026', channel: t.general.id }])
    await t.c.run('wsnote.folderDelete', { ws: t.ws, folder: sub.id })
    await t.sync()
    for (const x of t.apps) {
      expect(await folders(x, t.ws)).toEqual([])
      expect((await noteIn(x, t.ws, n.id)).folder).toBeUndefined()
    }
    expect(t.b.modLog.query({ event: 'wsnote.folder.deleted' })).toHaveLength(1)
  })

  it('노트를 폴더에 넣고 맨 위로 빼며, 다른 채널로 옮기면 폴더에서 빠진다. 고친 노트는 최근 편집 시각이 바뀐다', async () => {
    const t = await withChannels()
    const f = await t.a.run<WsNoteFolder>('wsnote.folderCreate', { ws: t.ws, name: '설계', channel: t.general.id })
    const n = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '구조', channel: t.general.id })
    await t.sync()
    const placed = await t.b.run<WsNoteInfo>('wsnote.place', { ws: t.ws, note: n.id, folder: f.id })
    expect(placed.folder).toBe(f.id)
    await t.sync()
    expect((await noteIn(t.c, t.ws, n.id)).folder).toBe(f.id)
    await t.c.run('wsnote.place', { ws: t.ws, note: n.id, folder: null })
    await t.sync()
    expect((await noteIn(t.a, t.ws, n.id)).folder).toBeUndefined()
    await t.a.run('wsnote.place', { ws: t.ws, note: n.id, folder: f.id })
    await t.a.run('wsnote.move', { ws: t.ws, note: n.id, channel: t.plan.id })
    await t.sync()
    // 폴더는 일반 채널의 것이라 기획 채널로 간 노트는 맨 위다
    for (const x of t.apps) expect(await noteIn(x, t.ws, n.id)).toMatchObject({ channel: t.plan.id })
    for (const x of t.apps) expect((await noteIn(x, t.ws, n.id)).folder).toBeUndefined()

    // 최근 편집: 고친 노트가 앞선다
    const old = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '예전 노트', channel: t.plan.id })
    await t.sync()
    t.clock.advance(60_000)
    const w = await Win.open(t.b, t.ws, n.id)
    w.insert(0, '새 글')
    await w.flush()
    await t.sync()
    for (const x of t.apps) {
      const all = await list(x, t.ws)
      const a = all.find((i) => i.id === n.id)!
      const b = all.find((i) => i.id === old.id)!
      expect(a.edited).toBeGreaterThan(b.edited)
    }
  })

  it('비공개 채널의 폴더는 그 채널 멤버만 받는다', async () => {
    const t = await withChannels()
    const f = await t.a.run<WsNoteFolder>('wsnote.folderCreate', { ws: t.ws, name: '평가', channel: t.secret.id })
    expect(f).toMatchObject({ channel: t.secret.id, private: true })
    const n = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '연말 평가', folder: f.id })
    expect(n).toMatchObject({ channel: t.secret.id, private: true, folder: f.id })
    await t.sync()
    expect((await folders(t.b, t.ws)).map((x) => x.id)).toEqual([f.id])
    expect((await noteIn(t.b, t.ws, n.id)).folder).toBe(f.id)
    expect(await folders(t.c, t.ws)).toEqual([])
  })

  it('NOTE-0108 없는 폴더, 다른 채널의 폴더, 너무 깊은 폴더', async () => {
    const t = await withChannels()
    const f1 = await t.a.run<WsNoteFolder>('wsnote.folderCreate', { ws: t.ws, name: '1', channel: t.general.id })
    const f2 = await t.a.run<WsNoteFolder>('wsnote.folderCreate', { ws: t.ws, name: '2', parent: f1.id })
    const f3 = await t.a.run<WsNoteFolder>('wsnote.folderCreate', { ws: t.ws, name: '3', parent: f2.id })
    expect(await t.a.code('wsnote.folderCreate', { ws: t.ws, name: '4', parent: f3.id })).toBe('NOTE-0108')
    const reason = (cmd: string, args: object) => t.a.run(cmd, args).then(() => undefined, (e: AppError) => e.context?.['reason'])
    expect(await reason('wsnote.folderCreate', { ws: t.ws, name: '4', parent: f3.id })).toBe('depth')
    const other = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '기획 노트', channel: t.plan.id })
    expect(await t.a.code('wsnote.place', { ws: t.ws, note: other.id, folder: f1.id })).toBe('NOTE-0108')
    expect(await t.a.code('wsnote.create', { ws: t.ws, title: 'x', channel: t.plan.id, folder: f1.id })).toBe('NOTE-0108')
    await t.a.run('wsnote.folderDelete', { ws: t.ws, folder: f3.id })
    expect(await t.a.code('wsnote.place', { ws: t.ws, note: other.id, folder: f3.id })).toBe('NOTE-0108')
    expect(await t.a.code('wsnote.folderRename', { ws: t.ws, folder: 'ab'.repeat(16), name: 'x' })).toBe('NOTE-0108')
    expect(await reason('wsnote.place', { ws: t.ws, note: other.id, folder: f1.id })).toBe('channel')
    expect(await reason('wsnote.place', { ws: t.ws, note: other.id, folder: f3.id })).toBe('missing')
  })

  it('두 폴더가 서로를 위 폴더로 가리키면(동시에 옮김) 둘 다 맨 위로 본다', async () => {
    const t = await withChannels()
    const ws = t.a.ws(t.ws)
    const x = 'aa'.repeat(16)
    const y = 'bb'.repeat(16)
    const at = t.clock.now()
    ws.write(tocDoc(fromHex(t.ws)), { k: 'nfo', id: fromHex(x), name: '가', ch: fromHex(t.general.id), p: fromHex(y), at })
    ws.write(tocDoc(fromHex(t.ws)), { k: 'nfo', id: fromHex(y), name: '나', ch: fromHex(t.general.id), p: fromHex(x), at })
    await t.sync()
    for (const n of t.apps) expect((await folders(n, t.ws)).map((f) => [f.name, f.parent ?? null])).toEqual([
      ['가', null],
      ['나', null],
    ])
  })
})
