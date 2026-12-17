// 채널 아래의 공유 노트: 공개 채널의 노트(목차에 채널을 적음, 옮기기), 비공개 채널의 노트(채널의 문서와 키, 채널 밖에는 가지 않음),
// 비공개 채널 노트의 스냅샷(채널 소유자 기기가 만듦).
import { describe, expect, it } from 'vitest'
import type { ChannelInfo, ChatMessage, MemberInfo, SearchHit, WsNoteDoc, WsNoteInfo } from '../src/shared/api'
import type { AppError } from '../src/shared/codes'
import { hex } from '../src/main/format/crypto'
import { parseSnapshot } from '../src/main/format/snapshot'
import { noteDoc } from '../src/main/wsnotes/view'
import { Win, team, type App } from './app-helpers'

const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
const list = (n: App, ws: string) => n.run<WsNoteInfo[]>('wsnote.list', { ws })
const read = async (n: App, ws: string, note: string) => (await n.run<WsNoteDoc>('wsnote.read', { ws, note })).content
const events = (n: App, event: string) => n.logger.query({ event }).reverse()

async function withChannels(o: { snapEvery?: number } = {}) {
  const t = await team(['a', 'b', 'c'], ['에이', '비', '씨'], o)
  const users = await t.a.run<MemberInfo[]>('ws.members', { ws: t.ws })
  const user = (name: string) => users.find((u) => u.name === name)!.user
  const general = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
  const plan = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '기획' })
  const secret = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '인사', private: true, members: [user('비')] })
  await t.sync()
  return { ...t, user, general, plan, secret }
}

describe('채널 아래의 공유 노트', () => {
  it('공개 채널의 노트는 모두에게 그 채널의 노트로 보이고, 다른 공개 채널이나 채널 없는 노트로 옮길 수 있다', async () => {
    const t = await withChannels()
    const n = await t.b.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '회의록', content: '안건', channel: t.general.id })
    expect(n).toMatchObject({ channel: t.general.id })
    expect(n.private).toBeUndefined()
    // 채널을 주지 않으면 예전처럼 채널 없는 노트
    const loose = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '채널 없음' })
    expect(loose.channel).toBeUndefined()
    await t.sync()
    for (const x of t.apps) expect((await list(x, t.ws)).find((i) => i.id === n.id)).toMatchObject({ channel: t.general.id })

    const moved = await t.c.run<WsNoteInfo>('wsnote.move', { ws: t.ws, note: n.id, channel: t.plan.id })
    expect(moved.channel).toBe(t.plan.id)
    await t.sync()
    for (const x of t.apps) expect((await list(x, t.ws)).find((i) => i.id === n.id)!.channel).toBe(t.plan.id)
    await t.a.run('wsnote.move', { ws: t.ws, note: n.id, channel: null })
    await t.sync()
    for (const x of t.apps) expect((await list(x, t.ws)).find((i) => i.id === n.id)!.channel).toBeUndefined()
    expect(t.c.modLog.query({ event: 'wsnote.moved' })).toHaveLength(1)
  })

  it('AI가 읽지 못하게 한 채널의 노트와 폴더는 AI에게 없는 것으로 보인다(화면에는 그대로)', async () => {
    const t = await withChannels()
    const n = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '인사 평가', content: '연봉 표', channel: t.general.id })
    const open = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '공지', content: '연봉 안내' })
    await t.a.run('wsnote.folderCreate', { ws: t.ws, name: '평가 폴더', channel: t.general.id })
    await t.a.run('ws.setAi', { ws: t.ws, on: true })
    await t.a.run('chat.setAiHidden', { ws: t.ws, channel: t.general.id, hidden: true })
    const ids = (xs: { id: string }[]) => xs.map((x) => x.id)
    expect(ids(await t.a.run<WsNoteInfo[]>('wsnote.list', { ws: t.ws }, 'ai'))).toEqual([open.id])
    expect(ids(await t.a.run<WsNoteInfo[]>('wsnote.list', { ws: t.ws }))).toContain(n.id)
    await expect(t.a.run('wsnote.read', { ws: t.ws, note: n.id }, 'ai')).rejects.toMatchObject({ code: 'NOTE-0101' })
    expect((await t.a.run<SearchHit[]>('search.all', { query: '연봉' }, 'ai')).map((h) => h.title)).toEqual(['공지'])
    expect((await t.a.run<{ name: string }[]>('wsnote.folders', { ws: t.ws }, 'ai')).some((f) => f.name === '평가 폴더')).toBe(false)
  })

  it('노트의 댓글: 노트의 채널에 노트를 가리키는 메시지로 올라가 모두에게 보이고, @멘션은 알림이 간다. 고쳐도 노트를 가리킨다. 비공개 채널 노트의 댓글은 채널 밖에 가지 않는다', async () => {
    const t = await withChannels()
    const n = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '분기 계획', content: '초안', channel: t.general.id })
    await t.sync()
    const c1 = await t.a.run<ChatMessage>('chat.post', { ws: t.ws, channel: t.general.id, text: '@비 숫자 확인 부탁해요', note: n.id })
    expect(c1.refs).toEqual([{ kind: 'note', id: n.id, link: n.link, names: ['분기 계획'] }])
    // 동시에 쓴 글은 순서가 정해지지 않으므로 먼저 맞춘다
    await t.sync()
    // 글에 #제목을 쓴 채널 메시지도 그 노트의 이야기다. 다른 메시지는 아니다
    await t.c.run('chat.post', { ws: t.ws, channel: t.general.id, text: '#분기 계획 봤어요' })
    await t.c.run('chat.post', { ws: t.ws, channel: t.general.id, text: '상관없는 글' })
    await t.sync()
    for (const x of t.apps) {
      const got = await x.run<ChatMessage[]>('chat.noteComments', { ws: t.ws, note: n.id })
      expect(got.map((m) => m.text)).toEqual(['@비 숫자 확인 부탁해요', '#분기 계획 봤어요'])
    }
    const forB = (await t.b.run<ChatMessage[]>('chat.noteComments', { ws: t.ws, note: n.id }))[0]
    expect(forB.mentionsMe).toBe(true)
    // 고쳐도 노트를 가리킨다
    await t.a.run('chat.edit', { ws: t.ws, message: c1.id, text: '@비 숫자 확인 부탁해요(수정)' })
    await t.sync()
    expect((await t.c.run<ChatMessage[]>('chat.noteComments', { ws: t.ws, note: n.id })).map((m) => m.text)).toContain('@비 숫자 확인 부탁해요(수정)')
    // 지운 댓글은 빠진다
    await t.a.run('chat.delete', { ws: t.ws, message: c1.id })
    await t.sync()
    expect((await t.b.run<ChatMessage[]>('chat.noteComments', { ws: t.ws, note: n.id })).map((m) => m.text)).toEqual(['#분기 계획 봤어요'])
    // 비공개 채널 노트의 댓글은 채널 밖의 c에게 없다
    const p = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '연봉', content: '', channel: t.secret.id })
    await t.sync()
    await t.b.run('chat.post', { ws: t.ws, channel: t.secret.id, text: '검토했어요', note: p.id })
    await t.sync()
    expect((await t.a.run<ChatMessage[]>('chat.noteComments', { ws: t.ws, note: p.id })).map((m) => m.text)).toEqual(['검토했어요'])
    expect(await t.c.run<ChatMessage[]>('chat.noteComments', { ws: t.ws, note: p.id })).toEqual([])
    // 로그에 글이 없다
    expect(JSON.stringify(t.a.logger.query({ event: 'chat.posted' }))).not.toContain('숫자')
  })

  it('비공개 채널의 노트는 그 채널에 든 사람만 받고 함께 고친다. 채널 밖의 기기에는 기록도 가지 않는다', async () => {
    const t = await withChannels()
    const n = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '연봉 협의', content: '# 비밀\n', channel: t.secret.id })
    expect(n).toMatchObject({ channel: t.secret.id, private: true })
    await t.sync()
    expect((await list(t.b, t.ws)).map((i) => i.id)).toContain(n.id)
    expect((await list(t.c, t.ws)).map((i) => i.id)).not.toContain(n.id)
    expect(await t.c.code('wsnote.read', { ws: t.ws, note: n.id })).toBe('NOTE-0101')

    // b가 창에서 고치면 a에게 가고, c에게는 본문 문서도 목록 기록도 없다
    const wb = await Win.open(t.b, t.ws, n.id)
    wb.insert(wb.text.length, '내년 계획')
    await wb.flush()
    await t.b.run<WsNoteInfo>('wsnote.rename', { ws: t.ws, note: n.id, title: '연봉 협의(초안)' })
    await t.sync()
    expect(await read(t.a, t.ws, n.id)).toBe('# 비밀\n내년 계획')
    expect((await list(t.a, t.ws)).find((i) => i.id === n.id)!.title).toBe('연봉 협의(초안)')
    const doc = noteDoc(fromHex(n.id))
    const scope = fromHex(t.secret.id)
    expect(t.a.ws(t.ws).docRaws(doc, scope).length).toBeGreaterThan(0)
    expect(t.c.ws(t.ws).docRaws(doc, scope)).toEqual([])
    expect(t.c.ws(t.ws).docRaws(doc)).toEqual([])
    // 목차 문서에는 비공개 채널의 노트가 드러나지 않는다(채널 밖 기기의 노트 목록이 그대로)
    expect((await list(t.c, t.ws)).length).toBe(0)
    // 통합 검색에도 채널 밖에서는 나오지 않는다
    const hits = (who: App) => who.search.search('내년 계획', 10) as Promise<SearchHit[]>
    expect((await hits(t.b)).some((h) => h.provider === 'wsnote')).toBe(true)
    expect((await hits(t.c)).some((h) => h.provider === 'wsnote')).toBe(false)

    // 비공개 채널의 노트는 옮기지 못하고, 공개 채널의 노트를 비공개 채널로 옮기지도 못한다
    expect(await t.a.code('wsnote.move', { ws: t.ws, note: n.id, channel: t.general.id })).toBe('NOTE-0106')
    const pub = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '공개', channel: t.general.id })
    expect(await t.a.code('wsnote.move', { ws: t.ws, note: pub.id, channel: t.secret.id })).toBe('NOTE-0107')
    // 지우기도 그 채널에 든 사람에게만 간다
    await t.b.run('wsnote.delete', { ws: t.ws, note: n.id })
    await t.sync()
    expect((await list(t.a, t.ws)).map((i) => i.id)).not.toContain(n.id)
  })

  it('NOTE-0107 없는 채널, DM, 보관한 채널, 키를 아직 받지 못한 비공개 채널에는 노트를 두지 않는다', async () => {
    const t = await withChannels()
    const make = (who: App, channel: string) => who.code('wsnote.create', { ws: t.ws, title: '노트', channel })
    expect(await make(t.a, 'ab'.repeat(16))).toBe('NOTE-0107')
    expect(await make(t.c, t.secret.id)).toBe('NOTE-0107')
    const dm = await t.a.run<ChannelInfo>('chat.openDm', { ws: t.ws, users: [t.user('씨')] })
    expect(await make(t.a, dm.id)).toBe('NOTE-0107')
    await t.a.run('chat.setChannel', { ws: t.ws, channel: t.plan.id, archived: true })
    expect(await make(t.a, t.plan.id)).toBe('NOTE-0107')
    // 까닭은 오류의 맥락에 남는다
    const reason = async (who: App, channel: string) => {
      try {
        await who.run('wsnote.create', { ws: t.ws, title: '노트', channel })
      } catch (e) {
        return (e as AppError).context?.['reason']
      }
    }
    expect(await reason(t.a, 'ab'.repeat(16))).toBe('missing')
    expect(await reason(t.a, dm.id)).toBe('dm')
    expect(await reason(t.a, t.plan.id)).toBe('closed')
  })

  it('비공개 채널 노트의 스냅샷은 채널 소유자 기기가 채널 키로 만들고, 채널 멤버만 받는다', async () => {
    const t = await withChannels({ snapEvery: 10 })
    const n = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '인사 메모', channel: t.secret.id })
    await t.sync()
    const wb = await Win.open(t.b, t.ws, n.id)
    for (const ch of '채널소유자가압축할만큼길게쓴다') {
      wb.insert(wb.text.length, ch)
      await wb.flush()
    }
    await t.sync()
    const doc = noteDoc(fromHex(n.id))
    const scope = fromHex(t.secret.id)
    // 소유자(a)만 만든다. 워크스페이스 관리자 기기도 a지만, b(채널 멤버)와 c(채널 밖)는 만들지 않는다
    expect(events(t.a, 'sync.snap.made').length).toBe(1)
    expect(events(t.b, 'sync.snap.made').length).toBe(0)
    expect(events(t.c, 'sync.snap.made').length).toBe(0)
    const held = t.b.ws(t.ws).docSnaps(doc, scope)
    expect(held.length).toBe(1)
    const s = parseSnapshot(held[0]).snap
    expect(hex(s.scope!)).toBe(t.secret.id)
    expect(hex(s.dev)).toBe(hex(t.a.actor.device.publicKey))
    // 내용은 채널 키로 잠겨 있다
    expect(s.ep).toBeGreaterThan(0)
    expect(events(t.b, 'sync.snap.applied').length).toBe(1)
    expect(t.c.ws(t.ws).docSnaps(doc, scope)).toEqual([])
    expect(await read(t.a, t.ws, n.id)).toBe(wb.text)
  })
})
