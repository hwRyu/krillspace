// 멘션, 사용자 그룹, 스레드 알림, 채널 알림 설정, 모아보기. 기기 사이는 메모리 안의 연결망으로 잇는다.
import { describe, expect, it } from 'vitest'
import type { ChannelInfo, ChatActivity, ChatGroup, ChatMessage, MemberInfo } from '../src/shared/api'
import { findMentions, parseMentions } from '../src/shared/mentions'
import { segDoc, segOf, tocDoc } from '../src/main/chat/view'
import { sleep } from './helpers'
import { team, type App } from './app-helpers'

const NAMES = ['민수', '지영', '철수']

async function setup() {
  const t = await team(['a', 'b', 'c'], NAMES)
  const [a, b, c] = t.apps
  const ch = await a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
  await t.sync()
  const post = async (who: App, text: string, thread?: string) => {
    const m = await who.run<ChatMessage>('chat.post', { ws: t.ws, channel: ch.id, text, thread })
    await t.sync()
    await sleep(5) // 알림은 잠깐 모았다가 낸다
    return m
  }
  const channel = async (who: App) => (await who.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0]
  const msg = async (who: App, id: string) => (await who.run<ChatMessage[]>('chat.thread', { ws: t.ws, message: id })).find((m) => m.id === id)!
  const alertsOf = (who: App) => who.events.flatMap((e) => (e.name === 'chat.alert' ? [e.kind] : []))
  const userOf = async (name: string) => (await a.run<MemberInfo[]>('ws.members', { ws: t.ws })).find((m) => m.name === name)!.user
  return { ...t, a, b, c, ch, post, channel, msg, alertsOf, userOf }
}

describe('글에서 멘션 찾기', () => {
  it('@ 뒤가 이름으로 시작하면 멘션이고, 가장 긴 이름을 고르며, 메일 주소는 멘션이 아니다', () => {
    const names = ['민수', '민수정', 'Dev']
    expect(findMentions('@민수정님 확인 부탁, @민수 도요', names).map((s) => names[s.index])).toEqual(['민수정', '민수'])
    expect(findMentions('문의는 help@dev.example 로', names)).toEqual([])
    expect(findMentions('(@dev) 봐 주세요', names).map((s) => [s.from, s.to])).toEqual([[1, 5]])
    expect(findMentions('@ 민수 @없는이름', names)).toEqual([])
  })

  it('그룹은 멤버로 풀리고, 이름이 같은 멤버는 모두 들며, 예약어는 채널 전체를 가리킨다', () => {
    const t = {
      members: [
        { user: 'u1', name: '민수' },
        { user: 'u2', name: '민수' },
        { user: 'u3', name: '지영' },
      ],
      groups: [{ id: 'g1', name: '개발팀', users: ['u3', 'u4'] }],
    }
    expect(parseMentions('@민수 @개발팀 봐 주세요', t)).toEqual({ users: ['u1', 'u2', 'u3', 'u4'], groups: ['g1'], all: undefined })
    expect(parseMentions('@here 잠깐, @channel 공지', t).all).toBe('ch')
    expect(parseMentions('@여기 잠깐', t).all).toBe('here')
    expect(parseMentions('멘션 없음', t)).toEqual({ users: [], groups: [], all: undefined })
  })
})

describe('멘션', () => {
  it('멘션된 사람에게만 표시와 알림이 가고, 고쳐서 멘션을 빼면 사라진다. 로그에는 이름과 글이 없다', async () => {
    const t = await setup()
    const m = await t.post(t.a, '@지영 이 건 확인 부탁해요')

    expect(await t.msg(t.b, m.id)).toMatchObject({ mentionsMe: true, mentionNames: ['지영'] })
    expect(await t.msg(t.c, m.id)).toMatchObject({ mentionsMe: false, mentionNames: ['지영'] })
    expect(await t.msg(t.a, m.id)).toMatchObject({ mentionsMe: false })
    expect(await t.channel(t.b)).toMatchObject({ unread: 1, mentions: 1 })
    expect(await t.channel(t.c)).toMatchObject({ unread: 1, mentions: 0 })
    expect(await t.b.run('chat.unread')).toEqual([{ ws: t.ws, unread: 1, mentions: 1 }])

    expect(t.alertsOf(t.b)).toEqual(['mention'])
    expect(t.alertsOf(t.c)).toEqual([]) // 기본 설정은 멘션과 알림을 켠 스레드만 알린다
    expect(t.alertsOf(t.a)).toEqual([])
    expect(t.b.alerts).toHaveLength(1)
    expect(t.b.alerts[0]).toMatchObject({ link: m.link })
    expect(t.b.alerts[0].title).toContain('멘션')

    await t.a.run('chat.edit', { ws: t.ws, message: m.id, text: '@철수 이 건 확인 부탁해요' })
    await t.sync()
    expect(await t.msg(t.b, m.id)).toMatchObject({ mentionsMe: false, mentionNames: ['철수'] })
    expect(await t.msg(t.c, m.id)).toMatchObject({ mentionsMe: true })
    expect(await t.channel(t.b)).toMatchObject({ unread: 1, mentions: 0 })

    await t.b.run('chat.markRead', { ws: t.ws, channel: t.ch.id })
    expect(await t.channel(t.b)).toMatchObject({ unread: 0, mentions: 0 })

    for (const n of t.apps) {
      const all = JSON.stringify([...n.logger.query({}), ...n.modLog.query({})])
      for (const secret of ['지영', '철수', '확인 부탁']) expect(all).not.toContain(secret)
      expect(n.modLog.query({ event: 'chat.posted' }).every((r) => typeof r['mentions'] === 'number')).toBe(true)
    }
    expect(t.b.modLog.query({ event: 'chat.alerted' })[0]).toMatchObject({ kind: 'mention', count: 1 })
  })

  it('@channel은 모두에게, @here는 그때 켜져 있던 기기에만 멘션이 된다', async () => {
    const t = await setup()
    const all = await t.post(t.a, '@channel 오늘 배포합니다')
    expect(await t.msg(t.b, all.id)).toMatchObject({ mentionsMe: true })
    expect((await t.msg(t.b, all.id)).mentionNames).toContain('channel')
    expect(await t.msg(t.c, all.id)).toMatchObject({ mentionsMe: true })

    // c는 꺼져 있다가 한참 뒤에 받는다
    await t.c.mgr.shutdown()
    const here = await t.a.run<ChatMessage>('chat.post', { ws: t.ws, channel: t.ch.id, text: '@here 지금 회의실로' })
    await t.sync([t.a, t.b])
    await sleep(5)
    expect(await t.msg(t.b, here.id)).toMatchObject({ mentionsMe: true })
    t.clock.advance(30 * 60_000)
    const c2 = t.mk('c', t.c.root)
    await c2.run('sync.addPeer', { ws: t.ws, addr: t.a.addr })
    await t.sync([t.a, t.b, c2])
    await sleep(5)
    expect(await t.msg(c2, here.id)).toMatchObject({ mentionsMe: false, text: '@here 지금 회의실로' })
    expect(await t.channel(t.b)).toMatchObject({ unread: 2, mentions: 2 })
    expect(await t.channel(c2)).toMatchObject({ unread: 2, mentions: 1 })
    // 늦게 받은 글은 알리지 않는다
    expect(t.alertsOf(t.c)).toEqual(['mention'])
    expect(t.alertsOf(c2)).toEqual([])
    expect(t.alertsOf(t.b)).toEqual(['mention', 'mention'])
  })
})

describe('사용자 그룹', () => {
  it('그룹을 만들면 모두에게 보이고, @그룹이름은 그때의 멤버를 멘션한다', async () => {
    const t = await setup()
    const [jy, cs] = [await t.userOf('지영'), await t.userOf('철수')]
    const g = await t.a.run<ChatGroup>('chat.saveGroup', { ws: t.ws, name: '개발팀', users: [jy] })
    await t.sync()
    expect(await t.b.run<ChatGroup[]>('chat.groups', { ws: t.ws })).toEqual([{ id: g.id, name: '개발팀', members: [{ user: jy, name: '지영' }], mine: true }])
    expect((await t.c.run<ChatGroup[]>('chat.groups', { ws: t.ws }))[0].mine).toBe(false)

    const m1 = await t.post(t.a, '@개발팀 리뷰 부탁')
    expect(await t.msg(t.b, m1.id)).toMatchObject({ mentionsMe: true, mentionNames: ['지영', '개발팀'] })
    expect(await t.msg(t.c, m1.id)).toMatchObject({ mentionsMe: false })

    // 멤버는 누구나 고칠 수 있다. 나중에 든 사람은 앞의 멘션에 들지 않는다
    await t.b.run('chat.saveGroup', { ws: t.ws, id: g.id, name: '개발', users: [jy, cs] })
    await t.sync()
    expect((await t.a.run<ChatGroup[]>('chat.groups', { ws: t.ws }))[0]).toMatchObject({ name: '개발', members: [{ name: '지영' }, { name: '철수' }].sort() })
    expect(await t.msg(t.c, m1.id)).toMatchObject({ mentionsMe: false })
    const m2 = await t.post(t.a, '@개발 다시 부탁')
    expect(await t.msg(t.c, m2.id)).toMatchObject({ mentionsMe: true })

    await t.c.run('chat.deleteGroup', { ws: t.ws, id: g.id })
    await t.sync()
    expect(await t.a.run('chat.groups', { ws: t.ws })).toEqual([])
    const m3 = await t.post(t.a, '@개발 이제는 그룹이 없다')
    expect(await t.msg(t.c, m3.id)).toMatchObject({ mentionsMe: false, mentionNames: [] })

    // 다시 켜도 그대로다
    await t.b.mgr.shutdown()
    const again = t.mk('b', t.b.root)
    expect(await again.run('chat.groups', { ws: t.ws })).toEqual([])
    expect((await again.run<ChatMessage[]>('chat.thread', { ws: t.ws, message: m1.id }))[0]).toMatchObject({ mentionsMe: true })
    expect(t.a.modLog.query({ event: 'chat.group.saved' })[0]).toMatchObject({ users: 1, created: true })
    expect(JSON.stringify(t.a.modLog.query({}))).not.toContain('개발')
  })

  it('헷갈리는 이름이나 없는 대상은 CHAT-0007로 거절하고, AI는 그룹을 고칠 수 없다', async () => {
    const t = await setup()
    const jy = await t.userOf('지영')
    const save = (args: object, who = t.a) => who.code('chat.saveGroup', { ws: t.ws, users: [], ...args })
    expect(await save({ name: 'channel' })).toBe('CHAT-0007')
    expect(await save({ name: '여기' })).toBe('CHAT-0007')
    expect(await save({ name: '지영' })).toBe('CHAT-0007')
    expect(await save({ name: '개발팀', users: ['0'.repeat(16)] })).toBe('CHAT-0007')
    expect(await save({ name: '개발팀', id: 'ab'.repeat(16) })).toBe('CHAT-0007')
    expect(await save({ name: '개발 팀' })).toBe('CORE-0002')
    expect(await save({ name: '개발팀', users: [jy] })).toBeUndefined()
    expect(await save({ name: '개발팀' })).toBe('CHAT-0007')
    expect(await t.a.code('chat.deleteGroup', { ws: t.ws, id: 'ab'.repeat(16) })).toBe('CHAT-0007')

    expect(await t.a.code('chat.groups', { ws: t.ws }, 'ai')).toBe('CHAT-0004')
    await t.a.run('ws.setAi', { ws: t.ws, on: true })
    expect(await t.a.run<ChatGroup[]>('chat.groups', { ws: t.ws }, 'ai')).toHaveLength(1)
    expect(await t.a.code('chat.saveGroup', { ws: t.ws, name: '운영', users: [] }, 'ai')).toBe('CORE-0011')
    expect(await t.a.code('chat.followThread', { ws: t.ws, message: 'x'.repeat(43), on: true }, 'ai')).toBe('CORE-0011')
  })

  it('목차가 아닌 문서에 쓴 그룹 기록은 무시한다(CHAT-0005)', async () => {
    const t = await setup()
    const ws = t.a.ws(t.ws)
    const chId = new Uint8Array(Buffer.from(t.ch.id, 'hex'))
    const seg = segOf(t.clock.now())
    ws.write(segDoc(chId, seg), { k: 'grp', id: new Uint8Array(16).fill(7), name: '몰래', users: [], at: t.clock.now() })
    ws.write(tocDoc(ws.id), { k: 'grp', id: new Uint8Array(16).fill(8), name: '정상', users: [], at: t.clock.now() })
    await t.sync()
    expect((await t.b.run<ChatGroup[]>('chat.groups', { ws: t.ws })).map((g) => g.name)).toEqual(['정상'])
    expect(t.b.modLog.query({ code: 'CHAT-0005' }).length).toBe(1)
  })
})

describe('스레드 알림', () => {
  it('내가 쓰거나 답하거나 멘션된 스레드만 답글을 알리고 읽지 않은 수에 센다. 직접 켜고 끌 수 있다', async () => {
    const t = await setup()
    const root = await t.post(t.a, '배포 일정 논의')
    await t.b.run('chat.markRead', { ws: t.ws, channel: t.ch.id })
    await t.c.run('chat.markRead', { ws: t.ws, channel: t.ch.id })
    expect((await t.msg(t.a, root.id)).following).toBe(true)
    expect((await t.msg(t.b, root.id)).following).toBe(false)

    // b가 답한다: 글쓴이 a는 알림을 받고, 구경만 한 c는 받지 않는다
    await t.post(t.b, '금요일 어때요', root.id)
    expect(t.alertsOf(t.a)).toEqual(['thread'])
    expect(t.alertsOf(t.c)).toEqual([])
    expect(await t.channel(t.a)).toMatchObject({ unread: 1, mentions: 0 })
    expect(await t.channel(t.c)).toMatchObject({ unread: 0 })
    expect((await t.msg(t.b, root.id)).following).toBe(true) // 답했으니 켜진다

    // c가 직접 켠다
    await t.c.run('chat.followThread', { ws: t.ws, message: root.id, on: true })
    expect((await t.msg(t.c, root.id)).following).toBe(true)
    expect(await t.channel(t.c)).toMatchObject({ unread: 1 })
    await t.post(t.a, '좋아요', root.id)
    expect(t.alertsOf(t.c)).toEqual(['thread'])
    expect(t.alertsOf(t.b)).toEqual(['thread'])
    expect(await t.channel(t.c)).toMatchObject({ unread: 2 })

    // b가 끈다: 답글은 세지 않지만 멘션은 센다
    await t.b.run('chat.followThread', { ws: t.ws, message: root.id, on: false })
    await t.b.run('chat.markRead', { ws: t.ws, channel: t.ch.id })
    await t.post(t.a, '그럼 금요일로', root.id)
    expect(t.alertsOf(t.b)).toEqual(['thread'])
    expect(await t.channel(t.b)).toMatchObject({ unread: 0 })
    await t.post(t.a, '@지영 확정입니다', root.id)
    expect(t.alertsOf(t.b)).toEqual(['thread', 'mention'])
    expect(await t.channel(t.b)).toMatchObject({ unread: 1, mentions: 1 })

    // 자동으로 되돌리면 답한 적이 있으니 다시 켜진다. 설정은 다시 켜도 남는다
    await t.b.run('chat.followThread', { ws: t.ws, message: root.id, on: null })
    expect((await t.msg(t.b, root.id)).following).toBe(true)
    await t.b.run('chat.followThread', { ws: t.ws, message: root.id, on: false })
    await t.b.mgr.shutdown()
    const again = t.mk('b', t.b.root)
    expect((await again.run<ChatMessage[]>('chat.thread', { ws: t.ws, message: root.id }))[0].following).toBe(false)

    const act = await t.a.run<ChatActivity>('chat.activity', { ws: t.ws })
    expect(act.threads).toHaveLength(1)
    expect(act.threads[0]).toMatchObject({ root: { id: root.id }, unread: 1 })
    expect((await t.c.run<ChatActivity>('chat.activity', { ws: t.ws })).mentions).toEqual([])
    expect((await again.run<ChatActivity>('chat.activity', { ws: t.ws })).mentions.map((m) => m.text)).toEqual(['@지영 확정입니다'])
  })
})

describe('채널 알림 설정', () => {
  it('모든 글을 알리거나, 알림을 끌 수 있다. 끈 채널은 멘션만 합계에 든다', async () => {
    const t = await setup()
    await t.b.run('chat.setNotify', { ws: t.ws, channel: t.ch.id, mode: 'all' })
    await t.c.run('chat.setNotify', { ws: t.ws, channel: t.ch.id, mode: 'mute' })
    expect((await t.channel(t.b)).notify).toBe('all')
    expect((await t.channel(t.c)).notify).toBe('mute')
    expect((await t.channel(t.a)).notify).toBe('mentions')

    await t.post(t.a, '그냥 하는 말')
    expect(t.alertsOf(t.b)).toEqual(['message'])
    expect(t.alertsOf(t.c)).toEqual([])
    expect(await t.c.run('chat.unread')).toEqual([{ ws: t.ws, unread: 0, mentions: 0 }])
    expect(await t.channel(t.c)).toMatchObject({ unread: 1 })

    await t.post(t.a, '@철수 이건 봐야 해요')
    expect(t.alertsOf(t.c)).toEqual([]) // 끈 채널은 멘션도 알리지 않는다
    expect(await t.c.run('chat.unread')).toEqual([{ ws: t.ws, unread: 1, mentions: 1 }])
    expect(t.c.alerts).toEqual([])

    expect(await t.a.code('chat.setNotify', { ws: t.ws, channel: t.ch.id, mode: 'loud' })).toBe('CORE-0002')
    expect(await t.a.code('chat.setNotify', { ws: t.ws, channel: 'ab'.repeat(16), mode: 'all' })).toBe('CHAT-0001')
  })
})
