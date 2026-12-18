// 채팅: 채널, 스레드, 메시지, 수정·삭제·반응, 읽지 않은 수, AI 접근 설정. 두 기기 사이는 메모리 안의 연결망으로 잇는다.
import { describe, expect, it } from 'vitest'
import type { ChannelInfo, ChannelSettings, ChatMessage, ChatPage, ChatPin, ChatRequests, ChatSection, SearchHit, WorkspaceInfo } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import type { ChannelForm } from '../src/shared/forms'
import { MAX_SECTIONS, registerChat } from '../src/main/chat/module'
import { ChatView, msgHash, segDoc, segOf, tocDoc } from '../src/main/chat/view'
import { EventBus } from '../src/main/core/bus'
import { CommandRegistry, type CommandSource } from '../src/main/core/commands'
import { LinkRegistry, makeLink } from '../src/main/core/links'
import { registerCore } from '../src/main/core/module'
import { SearchRegistry } from '../src/main/core/search'
import { registerSync } from '../src/main/sync/module'
import { Workspace, type Applied } from '../src/main/sync/workspace'
import { makeLogger, sleep, tmp } from './helpers'
import { Clock, Wire, id16, node, settle, type Node } from './sync-helpers'

interface App extends Node {
  commands: CommandRegistry
  links: LinkRegistry
  bus: EventBus
  events: { name: string }[]
  chat: ReturnType<typeof registerChat>
  run<T = unknown>(id: string, args?: unknown, source?: CommandSource, confirm?: boolean): Promise<T>
  code(id: string, args?: unknown, source?: CommandSource): Promise<string | undefined>
}

function world() {
  const wire = new Wire()
  const clock = new Clock()
  const mk = (name: string, root?: string): App => {
    const bus = new EventBus()
    const links = new LinkRegistry()
    const search = new SearchRegistry()
    const events: { name: string }[] = []
    bus.onAny((e) => events.push(e))
    let commands!: CommandRegistry
    let chat!: ReturnType<typeof registerChat>
    const n = node(wire, clock, name, {
      root,
      addr: root ? `${name}2:1` : undefined,
      attach: (mgr) => {
        // 로그는 관리자와 같은 곳에 쓴다
        const logger = makeLogger()
        commands = new CommandRegistry(logger)
        registerCore(commands, links, search, logger, { summary: () => ({}), settings: () => ({}), bundleDir: tmp(), reveal: () => {} })
        registerSync(commands, mgr)
        chat = registerChat({ commands, sync: mgr, bus, links, search, log: n_log(name), now: clock.now, alertMs: 0 })
      },
    })
    const run = <T>(id: string, args: unknown = {}, source: CommandSource = 'ui', confirm = false) =>
      commands.execute(id, args, { opId: `op-${id}`, source, confirm: confirm ? async () => {} : undefined }) as Promise<T>
    const code = async (id: string, args: unknown = {}, source: CommandSource = 'ui') => {
      try {
        await run(id, args, source)
      } catch (e) {
        if (e instanceof AppError) return e.code
        throw e
      }
      return undefined
    }
    return { ...n, commands, links, bus, events, chat, run, code }
  }
  const logs = new Map<string, ReturnType<typeof makeLogger>>()
  const n_log = (name: string) => {
    if (!logs.has(name)) logs.set(name, makeLogger())
    return logs.get(name)!.module('chat')
  }
  return { wire, clock, mk, chatLog: (name: string) => logs.get(name)! }
}

/** a가 만들고 b가 참여한 워크스페이스와 채널 하나 */
async function pair() {
  const w = world()
  const a = w.mk('a')
  const b = w.mk('b')
  const info = await a.run<WorkspaceInfo>('ws.create', { name: '팀', userName: '에이', password: '사내암호' })
  const ws = info.id
  const { invite } = await a.run<{ invite: string }>('ws.invite', { ws })
  await b.run('ws.join', { invite, password: '사내암호', userName: '비', peer: a.addr })
  const ch = await a.run<ChannelInfo>('chat.createChannel', { ws, name: '일반' })
  const sync = () => settle(w.wire, [a, b], w.clock, 3)
  await sync()
  const page = async (n: App) => (await n.run<ChatPage>('chat.messages', { ws, channel: ch.id })).messages
  const post = (n: App, text: string, thread?: string) => {
    w.clock.advance(1000)
    return n.run<ChatMessage>('chat.post', { ws, channel: ch.id, text, thread })
  }
  return { ...w, a, b, ws, ch, sync, page, post }
}

describe('채널과 메시지', () => {
  it('since를 주면 그때부터의 메시지만 돌려주고, more도 그 범위 안에서 본다', async () => {
    const t = await pair()
    await t.post(t.a, '오래된 글 1')
    await t.post(t.a, '오래된 글 2')
    t.clock.advance(60_000)
    const since = new Date(t.clock.now() + 500).toISOString()
    await t.post(t.a, '새 글 1')
    await t.post(t.a, '새 글 2')
    await t.post(t.a, '새 글 3')
    const read = (args: Record<string, unknown>) => t.a.run<ChatPage>('chat.messages', { ws: t.ws, channel: t.ch.id, ...args })
    expect((await read({})).messages).toHaveLength(5)
    const all = await read({ since })
    expect(all.messages.map((m) => m.text)).toEqual(['새 글 1', '새 글 2', '새 글 3'])
    expect(all.more).toBe(false)
    // 범위 안에서 쪽을 넘긴다: 오래된 글은 more로 세지 않는다
    const last = await read({ since, limit: 2 })
    expect(last.messages.map((m) => m.text)).toEqual(['새 글 2', '새 글 3'])
    expect(last.more).toBe(true)
    const first = await read({ since, limit: 2, before: last.messages[0].id })
    expect(first.messages.map((m) => m.text)).toEqual(['새 글 1'])
    expect(first.more).toBe(false)
    await expect(read({ since: '어제' })).rejects.toThrow()
  })

  it('올린 메시지가 다른 기기에 같은 순서로 보이고, 스레드·수정·삭제·반응이 반영된다', async () => {
    const t = await pair()
    expect((await t.b.run<ChannelInfo[]>('chat.channels', { ws: t.ws })).map((c) => c.name)).toEqual(['일반'])

    const m1 = await t.post(t.a, '첫 글\r\n둘째 줄')
    expect(m1).toMatchObject({ text: '첫 글\n둘째 줄', authorName: '에이', mine: true, replies: 0, edited: false })
    await t.sync()
    const m2 = await t.post(t.b, '답합니다')
    const r1 = await t.post(t.b, '스레드 답글', m1.id)
    await t.sync()
    const r2 = await t.post(t.a, '답글에 단 답글', r1.id) // 같은 스레드에 들어간다
    expect(r2.thread).toBe(m1.id)
    await t.a.run('chat.edit', { ws: t.ws, message: m1.id, text: '첫 글(고침)' })
    await t.b.run('chat.react', { ws: t.ws, message: m1.id, emoji: '👍' })
    await t.a.run('chat.react', { ws: t.ws, message: m1.id, emoji: '👍' })
    await t.a.run('chat.react', { ws: t.ws, message: m1.id, emoji: '🎉' })
    await t.a.run('chat.react', { ws: t.ws, message: m1.id, emoji: '🎉', on: false })
    await t.b.run('chat.delete', { ws: t.ws, message: m2.id })
    await t.sync()

    for (const n of [t.a, t.b]) {
      const ms = await t.page(n)
      expect(ms.map((m) => [m.text, m.deleted, m.replies])).toEqual([
        ['첫 글(고침)', false, 2],
        ['', true, 0],
      ])
      expect(ms[0].edited).toBe(true)
      expect(ms[0].reactions.map((r) => [r.emoji, r.count])).toEqual([['👍', 2]])
      const thread = await n.run<ChatMessage[]>('chat.thread', { ws: t.ws, message: r1.id })
      expect(thread.map((m) => m.text)).toEqual(['첫 글(고침)', '스레드 답글', '답글에 단 답글'])
    }
    expect((await t.page(t.b))[0]).toMatchObject({ mine: false, authorName: '에이' })
    expect((await t.page(t.a))[0].reactions[0].mine).toBe(true)
    // 화면에 알림이 갔다
    await sleep(80)
    expect(t.b.events.some((e) => e.name === 'chat.changed')).toBe(true)
    // 로그에 메시지의 글과 채널 이름이 없다
    const logs = JSON.stringify([...t.a.logger.query({ limit: 2000 }), ...t.chatLog('a').query({ limit: 2000 })])
    for (const s of ['첫 글', '일반', '에이']) expect(logs.includes(s)).toBe(false)
    expect(t.chatLog('a').query({ event: 'chat.posted' }).length).toBe(2)
  })

  it('읽지 않은 수는 남이 쓴 것만 세고, 읽음 표시는 다시 켜도 남는다', async () => {
    const t = await pair()
    const m1 = await t.post(t.a, '하나')
    await t.post(t.a, '둘')
    await t.post(t.a, '답글', m1.id)
    await t.sync()
    const unread = async (n: App) => (await n.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0].unread
    expect(await unread(t.a)).toBe(0)
    // 답글은 알림을 켠 스레드의 것만 센다(b는 그 스레드에 쓴 적이 없다)
    expect(await unread(t.b)).toBe(2)
    expect(await t.b.run('chat.unread')).toEqual([{ ws: t.ws, unread: 2, mentions: 0 }])
    await t.b.run('chat.markRead', { ws: t.ws, channel: t.ch.id })
    expect(await unread(t.b)).toBe(0)
    await t.post(t.a, '셋')
    await t.sync()
    expect(await unread(t.b)).toBe(1)

    // 다시 켜면 보관된 변경으로 같은 화면이 된다
    await t.b.mgr.shutdown()
    const again = t.mk('b', t.b.root)
    expect((await again.run<ChatPage>('chat.messages', { ws: t.ws, channel: t.ch.id })).messages.map((m) => m.text)).toEqual(['하나', '둘', '셋'])
    expect(await unread(again)).toBe(1)
  })

  it('오래된 메시지는 before로 이어서 읽는다', async () => {
    const t = await pair()
    for (let i = 1; i <= 7; i++) await t.post(t.a, `m${i}`)
    const last = await t.a.run<ChatPage>('chat.messages', { ws: t.ws, channel: t.ch.id, limit: 3 })
    expect(last.messages.map((m) => m.text)).toEqual(['m5', 'm6', 'm7'])
    expect(last.more).toBe(true)
    const prev = await t.a.run<ChatPage>('chat.messages', { ws: t.ws, channel: t.ch.id, limit: 5, before: last.messages[0].id })
    expect(prev.messages.map((m) => m.text)).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect(prev.more).toBe(false)
  })

  it('채널 이름을 바꾸면 마지막에 바꾼 이름이 양쪽에 남는다', async () => {
    const t = await pair()
    await t.a.run('chat.renameChannel', { ws: t.ws, channel: t.ch.id, name: '공지' })
    await t.sync()
    // b는 관리자로 정해진 뒤에 바꿀 수 있다
    expect(await t.b.code('chat.renameChannel', { ws: t.ws, channel: t.ch.id, name: '알림' })).toBe('CHAT-0018')
    const users = (await t.a.run<ChannelSettings>('chat.channelSettings', { ws: t.ws, channel: t.ch.id })).people.map((p) => p.user)
    await t.a.run('chat.setChannel', { ws: t.ws, channel: t.ch.id, managers: users })
    await t.sync()
    await t.b.run('chat.renameChannel', { ws: t.ws, channel: t.ch.id, name: '알림' })
    await t.sync()
    for (const n of [t.a, t.b]) expect((await n.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0].name).toBe('알림')
  })

  it('섹션: 채널을 묶고 옮기고 접는다. 이 기기에만 남고 다시 켜도 그대로다. CHAT-0016 CHAT-0017', async () => {
    const t = await pair()
    const ch2 = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '개발' })
    const sections = (n: App) => n.run<ChatSection[]>('chat.sections', { ws: t.ws })
    expect(await sections(t.a)).toEqual([])
    const [work] = await t.a.run<ChatSection[]>('chat.saveSection', { ws: t.ws, name: '  업무  ' })
    expect(work).toMatchObject({ name: '업무', channels: [], collapsed: false })
    expect(work.id).toMatch(/^[0-9a-f]{16}$/)
    const two = await t.a.run<ChatSection[]>('chat.saveSection', { ws: t.ws, name: '즐겨찾기', position: 0 })
    expect(two.map((s) => s.name)).toEqual(['즐겨찾기', '업무'])
    const fav = two[0]
    await t.a.run('chat.moveToSection', { ws: t.ws, channel: t.ch.id, section: work.id })
    await t.a.run('chat.moveToSection', { ws: t.ws, channel: ch2.id, section: work.id, position: 0 })
    expect((await sections(t.a))[1].channels).toEqual([ch2.id, t.ch.id])
    // 한 채널은 한 섹션에만 있다
    await t.a.run('chat.moveToSection', { ws: t.ws, channel: t.ch.id, section: fav.id })
    expect((await sections(t.a)).map((s) => s.channels)).toEqual([[t.ch.id], [ch2.id]])
    await t.a.run('chat.saveSection', { ws: t.ws, id: work.id, name: '일', collapsed: true, position: 5 })
    expect((await sections(t.a)).map((s) => [s.name, s.collapsed])).toEqual([
      ['즐겨찾기', false],
      ['일', true],
    ])
    await t.a.run('chat.moveToSection', { ws: t.ws, channel: t.ch.id, section: null })
    expect((await sections(t.a))[0].channels).toEqual([])
    // 섹션을 지우면 채널은 기본 묶음으로 돌아가고 채널은 그대로다
    expect((await t.a.run<ChatSection[]>('chat.deleteSection', { ws: t.ws, id: work.id })).map((s) => s.name)).toEqual(['즐겨찾기'])
    expect((await t.a.run<ChannelInfo[]>('chat.channels', { ws: t.ws })).length).toBe(2)
    // 바꾸면 화면이 다시 읽게 알린다
    t.a.events.length = 0
    await t.a.run('chat.saveSection', { ws: t.ws, id: fav.id, collapsed: true })
    await expect.poll(() => t.a.events.some((e) => e.name === 'chat.changed')).toBe(true)
    await t.a.run('chat.saveSection', { ws: t.ws, id: fav.id, collapsed: false })

    const none = 'f'.repeat(16)
    expect(await t.a.code('chat.saveSection', { ws: t.ws, id: none, name: 'x' })).toBe('CHAT-0017')
    expect(await t.a.code('chat.deleteSection', { ws: t.ws, id: none })).toBe('CHAT-0017')
    expect(await t.a.code('chat.moveToSection', { ws: t.ws, channel: t.ch.id, section: none })).toBe('CHAT-0017')
    expect(await t.a.code('chat.moveToSection', { ws: t.ws, channel: '0'.repeat(32), section: fav.id })).toBe('CHAT-0001')
    expect(await t.a.code('chat.saveSection', { ws: t.ws })).toBe('CORE-0002')
    expect(await t.a.code('chat.saveSection', { ws: t.ws, name: ' ' })).toBe('CORE-0002')
    expect(await t.a.code('chat.saveSection', { ws: t.ws, name: 'x'.repeat(41) })).toBe('CORE-0002')
    for (let i = 1; i < MAX_SECTIONS; i++) await t.a.run('chat.saveSection', { ws: t.ws, name: `s${i}` })
    expect(await t.a.code('chat.saveSection', { ws: t.ws, name: 'one more' })).toBe('CHAT-0016')
    // AI도 섹션을 읽고 짤 수 있다(한 채널씩 옮기는 것은 화면 전용)
    const tools = t.a.commands.aiTools().map((c) => c.id)
    expect(tools).toEqual(expect.arrayContaining(['chat.sections', 'chat.saveSection', 'chat.deleteSection', 'chat.arrangeSections']))
    expect(tools).not.toContain('chat.moveToSection')

    // 다른 기기와 나누지 않는다
    await t.sync()
    expect(await sections(t.b)).toEqual([])
    // 다시 켜도 그대로다
    await t.a.run('chat.moveToSection', { ws: t.ws, channel: ch2.id, section: fav.id })
    await t.a.mgr.shutdown()
    const again = t.mk('a', t.a.root)
    const kept = await again.run<ChatSection[]>('chat.sections', { ws: t.ws })
    expect(kept.length).toBe(MAX_SECTIONS)
    expect(kept[0]).toMatchObject({ name: '즐겨찾기', channels: [ch2.id] })
  })

  it('섹션을 한 번에 짠다: 이름으로 찾거나 만들고, 채널을 옮기고, 나머지는 두거나 지운다', async () => {
    const t = await pair()
    const dev = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '개발' })
    const ops = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '운영' })
    const [old] = await t.a.run<ChatSection[]>('chat.saveSection', { ws: t.ws, name: '옛것' })
    await t.a.run('chat.moveToSection', { ws: t.ws, channel: dev.id, section: old.id })
    await t.a.run('chat.saveSection', { ws: t.ws, name: '업무' })
    const r = await t.a.run<ChatSection[]>('chat.arrangeSections', {
      ws: t.ws,
      sections: [
        { name: '개발팀', channels: [dev.id, ops.id] },
        { name: '업무', channels: [t.ch.id], collapsed: true },
      ],
    })
    expect(r.map((s) => [s.name, s.channels, s.collapsed])).toEqual([
      ['개발팀', [dev.id, ops.id], false],
      ['업무', [t.ch.id], true],
      ['옛것', [], false],
    ])
    // 없는 채널이 하나라도 있으면 아무것도 바꾸지 않는다
    expect(await t.a.code('chat.arrangeSections', { ws: t.ws, sections: [{ name: '새것', channels: ['0'.repeat(32)] }] })).toBe('CHAT-0001')
    expect((await t.a.run<ChatSection[]>('chat.sections', { ws: t.ws })).length).toBe(3)
    const only = await t.a.run<ChatSection[]>('chat.arrangeSections', { ws: t.ws, sections: [{ name: '업무', channels: [ops.id] }], removeOthers: true })
    expect(only.map((s) => [s.name, s.channels])).toEqual([['업무', [ops.id, t.ch.id]]])
  })

  it('CHAT-0001 CHAT-0002 없는 채널과 없는 메시지', async () => {
    const t = await pair()
    const none = '0'.repeat(32)
    const noMsg = 'A'.repeat(43)
    expect(await t.a.code('chat.messages', { ws: t.ws, channel: none })).toBe('CHAT-0001')
    expect(await t.a.code('chat.post', { ws: t.ws, channel: none, text: 'x' })).toBe('CHAT-0001')
    expect(await t.a.code('chat.thread', { ws: t.ws, message: noMsg })).toBe('CHAT-0002')
    expect(await t.a.code('chat.post', { ws: t.ws, channel: t.ch.id, text: 'x', thread: noMsg })).toBe('CHAT-0002')
    expect(await t.a.code('chat.edit', { ws: t.ws, message: noMsg, text: 'x' })).toBe('CHAT-0002')
    expect(await t.a.code('chat.post', { ws: t.ws, channel: t.ch.id, text: '  \n ' })).toBe('CORE-0002')
    expect(await t.a.code('chat.channels', { ws: none })).toBe('SYNC-0401')
  })

  it('CHAT-0003 남의 메시지는 고칠 수 없고, 관리자만 남의 메시지를 지울 수 있다', async () => {
    const t = await pair()
    const mine = await t.post(t.a, '관리자의 글')
    const theirs = await t.post(t.b, '멤버의 글')
    await t.sync()
    expect(await t.b.code('chat.edit', { ws: t.ws, message: mine.id, text: '바꿈' })).toBe('CHAT-0003')
    expect(await t.b.code('chat.delete', { ws: t.ws, message: mine.id })).toBe('CHAT-0003')
    expect(await t.a.code('chat.edit', { ws: t.ws, message: theirs.id, text: '바꿈' })).toBe('CHAT-0003')
    expect(await t.a.code('chat.delete', { ws: t.ws, message: theirs.id })).toBeUndefined()
    await t.sync()
    // 두 글은 서로를 보기 전에 썼으므로 순서는 해시로 정해진다. ID로 찾는다
    const seen = new Map((await t.page(t.b)).map((m) => [m.id, m.deleted]))
    expect([seen.get(mine.id), seen.get(theirs.id)]).toEqual([false, true])
  })

  it('채널 설정: 관리자만 바꾸고, 관리자만 쓰는 채널에는 관리자의 첫 글만 보인다. CHAT-0018 CHAT-0019 CHAT-0020 CHAT-0021 CHAT-0022', async () => {
    const t = await pair()
    const at = { ws: t.ws, channel: t.ch.id }
    const settings = (n: App) => n.run<ChannelSettings>('chat.channelSettings', at)
    const s0 = await settings(t.b)
    expect(s0).toMatchObject({ kind: 'public', name: '일반', description: '', posting: 'all', manager: false, canPost: true, membersEditable: false })
    // 설정이 없으면 만든 사람(a)이 관리자다. a는 워크스페이스 관리자이기도 하다
    expect(s0.people.map((p) => [p.name, p.manager, p.wsRole, p.me])).toEqual([
      ['에이', true, 'admin', false],
      ['비', false, 'member', true],
    ])
    const [ua, ub] = s0.people.map((p) => p.user)
    expect(await t.b.code('chat.setChannel', { ...at, description: '끼어들기' })).toBe('CHAT-0018')
    // AI는 읽기만 한다
    await t.a.run('ws.setAi', { ws: t.ws, on: true })
    expect((await t.a.run<ChannelSettings>('chat.channelSettings', at, 'ai')).manager).toBe(true)
    expect(await t.a.code('chat.setChannel', { ...at, posting: 'mgr' }, 'ai')).toBe('CORE-0011')
    expect(await t.a.code('chat.setChannel', { ...at, managers: ['f'.repeat(16)] })).toBe('CORE-0002')

    const s1 = await t.a.run<ChannelSettings>('chat.setChannel', { ...at, description: '  공지만 올립니다  ', posting: 'mgr' })
    expect(s1).toMatchObject({ description: '공지만 올립니다', posting: 'mgr', manager: true, canPost: true })
    await t.post(t.a, '공지 1')
    await t.sync()
    expect((await t.b.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0]).toMatchObject({ description: '공지만 올립니다', posting: 'mgr', manager: false, canPost: false })
    expect(await t.b.code('chat.post', { ...at, text: '저도요' })).toBe('CHAT-0019')
    // 답글은 누구나 단다
    const root = (await t.page(t.b))[0]
    await t.post(t.b, '확인했습니다', root.id)

    // 명령을 거치지 않고 만든 b의 첫 글과 설정(서명과 쓰기 권한은 유효하다)
    const wb = t.b.mgr.get(t.ws)
    const chId = new Uint8Array(Buffer.from(t.ch.id, 'hex'))
    wb.write(segDoc(chId, '2027-01'), { k: 'msg', ch: chId, seg: '2027-01', text: '몰래 쓴 글', at: 1 })
    wb.write(tocDoc(wb.id), { k: 'cset', id: chId, mg: [new Uint8Array(Buffer.from(wb.self()!.user, 'hex'))], po: 'all', ds: '가로챔', at: 2 })
    await t.sync()
    for (const n of [t.a, t.b]) {
      expect((await t.page(n)).map((m) => [m.text, m.replies])).toEqual([['공지 1', 1]])
      expect(await settings(n)).toMatchObject({ description: '공지만 올립니다', posting: 'mgr' })
      expect(await n.run<ChatMessage[]>('chat.search', { ws: t.ws, query: '몰래' })).toEqual([])
    }
    expect(t.chatLog('a').query({ code: 'CHAT-0021' })).toHaveLength(1)
    expect(t.chatLog('a').query({ code: 'CHAT-0020' })).toHaveLength(1)

    // b를 관리자로 정하면 b도 쓰고 바꾼다. 숨긴 글은 그대로 숨는다(쓸 때 관리자가 아니었다)
    await t.a.run('chat.setChannel', { ...at, managers: [ua, ub] })
    await t.sync()
    expect((await t.b.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0]).toMatchObject({ manager: true, canPost: true })
    await t.post(t.b, 'b의 공지')
    await t.b.run('chat.setChannel', { ...at, posting: 'all' })
    await t.sync()
    for (const n of [t.a, t.b]) expect((await t.page(n)).map((m) => m.text)).toEqual(['공지 1', 'b의 공지'])
    // 관리자에서 빼면 다시 바꾸지 못한다
    await t.a.run('chat.setChannel', { ...at, managers: [ua] })
    await t.sync()
    expect(await t.b.code('chat.setChannel', { ...at, posting: 'mgr' })).toBe('CHAT-0018')
    expect((await settings(t.a)).people.map((p) => p.manager)).toEqual([true, false])

    const dm = await t.a.run<ChannelInfo>('chat.openDm', { ws: t.ws, users: [ub] })
    expect(dm).toMatchObject({ posting: 'all', manager: false, description: '' })
    expect(await t.a.code('chat.setChannel', { ws: t.ws, channel: dm.id, description: '점심' })).toBe('CHAT-0022')

    // 다시 켜도 같다
    await t.b.mgr.shutdown()
    const again = t.mk('b', t.b.root)
    expect(await settings(again)).toMatchObject({ description: '공지만 올립니다', posting: 'all', manager: false })
    expect((await t.page(again)).map((m) => m.text)).toEqual(['공지 1', 'b의 공지'])
    // 로그에는 설명이 없다
    const logs = JSON.stringify(t.chatLog('a').query({ limit: 2000 }))
    expect(logs.includes('공지만')).toBe(false)
    expect(t.chatLog('a').query({ event: 'chat.channel.settings' }).length).toBe(3)
  })

  it('CHAT-0006 명령을 거치지 않고 온 권한 없는 수정·삭제는 적용하지 않는다', async () => {
    const t = await pair()
    const mine = await t.post(t.a, '관리자의 글')
    await t.sync()
    const wb = t.b.mgr.get(t.ws)
    const doc = segDoc(Buffer.from(t.ch.id, 'hex'), '2027-01')
    // b가 a의 메시지를 고치고 지우는 변경을 직접 만든다(서명과 쓰기 권한은 유효하다)
    wb.write(doc, { k: 'edit', id: msgHash(mine.id), text: '가로챔', at: 1 })
    wb.write(doc, { k: 'del', id: msgHash(mine.id), at: 2 })
    await t.sync()
    for (const n of [t.a, t.b]) expect((await t.page(n))[0]).toMatchObject({ text: '관리자의 글', deleted: false, edited: false })
    expect(t.chatLog('a').query({ code: 'CHAT-0006' })).toHaveLength(2)
  })

  it('CHAT-0005 문서와 맞지 않는 채팅 기록은 건너뛴다', async () => {
    const t = await pair()
    const wa = t.a.mgr.get(t.ws)
    const chId = Buffer.from(t.ch.id, 'hex')
    wa.write(id16('elsewhere'), { k: 'msg', ch: chId, seg: '2027-01', text: '다른 문서의 메시지', at: 1 })
    wa.write(id16('elsewhere'), { k: 'ch', id: id16('ch2'), name: '목차 밖의 채널', at: 1 })
    const ok = await t.post(t.a, '정상')
    // 다른 조각의 문서에 쓴 수정
    wa.write(segDoc(chId, '2001-01'), { k: 'edit', id: msgHash(ok.id), text: '다른 문서의 수정', at: 2 })
    await t.sync()
    for (const n of [t.a, t.b]) {
      expect((await t.page(n)).map((m) => m.text)).toEqual(['정상'])
      expect(await n.run<ChannelInfo[]>('chat.channels', { ws: t.ws })).toHaveLength(1)
    }
    expect(t.chatLog('b').query({ code: 'CHAT-0005' })).toHaveLength(3)
  })

  it('수정·삭제·반응이 메시지보다 먼저 와도, 어느 순서로 와도 결과가 같다', async () => {
    const t = await pair()
    const m = await t.post(t.a, '원래 글')
    await t.a.run('chat.edit', { ws: t.ws, message: m.id, text: '첫 수정' })
    await t.a.run('chat.edit', { ws: t.ws, message: m.id, text: '둘째 수정' })
    await t.a.run('chat.react', { ws: t.ws, message: m.id, emoji: '👍' })
    await t.a.run('chat.react', { ws: t.ws, message: m.id, emoji: '👍', on: false })
    const other = await t.post(t.a, '지울 글')
    await t.a.run('chat.delete', { ws: t.ws, message: other.id })

    // 보관된 변경을 그대로 다시 읽어, 순서를 바꿔 가며 화면용 상태를 만든다
    const all: Applied[] = []
    const wa = Workspace.open({ root: t.a.root, device: t.a.actor.device, log: makeLogger().module('sync'), attach: (w) => w.on({ change: (c) => all.push(c) }) }, t.ws)
    expect(all).toHaveLength(8)
    const render = (order: Applied[]) => {
      const v = new ChatView(wa, makeLogger().module('chat'), () => {})
      for (const c of order) v.apply(c)
      return [v.listChannels().map((c) => c.name), v.page(t.ch.id, undefined, 50).messages.map((x) => [x.text, x.deleted, x.edited, x.reactions.length])]
    }
    const forward = render(all)
    expect(forward).toEqual([
      ['일반'],
      [
        ['둘째 수정', false, true, 0],
        ['', true, false, 0],
      ],
    ])
    expect(render([...all].reverse())).toEqual(forward)
    expect(render([...all.slice(5), ...all.slice(0, 5)])).toEqual(forward)
    expect(render([...all.filter((_, i) => i % 2), ...all.filter((_, i) => !(i % 2))])).toEqual(forward)
  })
})

describe('AI 접근과 링크', () => {
  it('CHAT-0004 AI 접근이 꺼진 워크스페이스의 채팅과 멤버는 AI가 읽고 쓸 수 없다', async () => {
    const t = await pair()
    await t.post(t.a, '사내 일정 회의')
    for (const [id, args] of [
      ['chat.channels', { ws: t.ws }],
      ['chat.messages', { ws: t.ws, channel: t.ch.id }],
      ['chat.search', { ws: t.ws, query: '일정' }],
      ['ws.members', { ws: t.ws }],
    ] as const)
      expect(await t.a.code(id, args, 'ai')).toBe('CHAT-0004')
    // 쓰기는 승인을 받아도 막힌다
    await expect(t.a.run('chat.post', { ws: t.ws, channel: t.ch.id, text: 'AI의 글' }, 'ai', true)).rejects.toMatchObject({ code: 'CHAT-0004' })
    // 워크스페이스를 정하지 않은 검색과 통합 검색에서도 빠진다
    expect(await t.a.run('chat.search', { query: '일정' }, 'ai')).toEqual([])
    expect(await t.a.run('search.all', { query: '일정' }, 'ai')).toEqual([])
    expect(await t.a.run('chat.unread', {}, 'ai')).toEqual([])
    expect((await t.a.run<SearchHit[]>('search.all', { query: '일정' })).map((h) => h.provider)).toEqual(['chat'])
    // 목록에는 보이되 꺼져 있다고 나온다
    expect(await t.a.run<WorkspaceInfo[]>('ws.list', {}, 'ai')).toMatchObject([{ id: t.ws, aiAccess: false }])

    // 설정은 화면에서만 바꾼다
    expect(await t.a.code('ws.setAi', { ws: t.ws, on: true }, 'ai')).toBe('CORE-0011')
    t.a.changed.length = 0
    await t.a.run('ws.setAi', { ws: t.ws, on: true })
    // 화면(채팅의 AI 단추)이 바로 알도록 ws.changed를 낸다
    await expect.poll(() => t.a.changed.includes(t.ws)).toBe(true)
    expect(await t.a.run<ChatMessage[]>('chat.search', { query: '일정' }, 'ai')).toHaveLength(1)
    // 쓰기는 승인 경로가 있어야 한다
    expect(await t.a.code('chat.post', { ws: t.ws, channel: t.ch.id, text: 'AI의 글' }, 'ai')).toBe('CORE-0013')
    const posted = await t.a.run<ChatMessage>('chat.post', { ws: t.ws, channel: t.ch.id, text: 'AI의 글' }, 'ai', true)
    expect(posted.text).toBe('AI의 글')
    // 채널 하나를 AI가 읽지 못하게: 목록·메시지·검색·스레드에서 없는 것으로 보인다(화면에서만 켜고 끈다)
    expect(await t.a.code('chat.setAiHidden', { ws: t.ws, channel: t.ch.id, hidden: true }, 'ai')).toBeDefined()
    const hid = await t.a.run<ChannelInfo[]>('chat.setAiHidden', { ws: t.ws, channel: t.ch.id, hidden: true })
    expect(hid.find((c) => c.id === t.ch.id)?.aiHidden).toBe(true)
    expect((await t.a.run<ChannelInfo[]>('chat.channels', { ws: t.ws }, 'ai')).some((c) => c.id === t.ch.id)).toBe(false)
    expect(await t.a.code('chat.messages', { ws: t.ws, channel: t.ch.id }, 'ai')).toBe('CHAT-0001')
    expect(await t.a.run('chat.search', { query: '일정' }, 'ai')).toEqual([])
    expect(await t.a.run('chat.search', { ws: t.ws, query: '일정' }, 'ai')).toEqual([])
    expect(await t.a.run('search.all', { query: '일정' }, 'ai')).toEqual([])
    expect(await t.a.code('chat.thread', { ws: t.ws, message: posted.id }, 'ai')).toBe('CHAT-0002')
    await expect(t.a.run('chat.post', { ws: t.ws, channel: t.ch.id, text: 'x' }, 'ai', true)).rejects.toMatchObject({ code: 'CHAT-0001' })
    // 화면에서는 그대로 보인다
    expect(await t.a.run<ChatMessage[]>('chat.search', { query: '일정' })).toHaveLength(1)
    await t.a.run('chat.setAiHidden', { ws: t.ws, channel: t.ch.id, hidden: false })
    expect(await t.a.run<ChatMessage[]>('chat.search', { query: '일정' }, 'ai')).toHaveLength(1)
    // 암호와 연결 설정을 다루는 명령은 AI에게 열지 않는다
    for (const id of ['ws.create', 'ws.join', 'ws.rejoin', 'ws.invite', 'sync.peers', 'sync.addPeer', 'sync.removePeer', 'chat.markRead'])
      expect(t.a.commands.aiTools().some((x) => x.id === id)).toBe(false)
    expect(await t.a.run('sync.status', {}, 'ai')).toMatchObject({ workspaces: [{ phase: 'active' }] })
  })

  it('메시지와 채널에 주소가 있고, 메시지 안의 링크는 역참조로 찾는다', async () => {
    const t = await pair()
    const note = makeLink('note', 'n1')
    const m = await t.post(t.a, `이 노트 보세요 ${note}`)
    expect(m.link).toBe(makeLink('msg', `${t.ws}~${m.id}`))
    expect(t.a.links.resolve(m.link)).toMatchObject({ exists: true, title: '#일반의 메시지' })
    expect(t.a.links.resolve(t.ch.link)).toMatchObject({ exists: true, title: '#일반' })
    expect(t.a.links.resolve(makeLink('thread', `${t.ws}~${m.id}`))).toMatchObject({ exists: true, title: '#일반의 스레드' })
    expect(t.a.links.resolve(makeLink('msg', `${t.ws}~${'A'.repeat(43)}`))).toMatchObject({ exists: false })
    expect(t.a.links.backlinks(note).map((l) => l.link)).toEqual([m.link])
    await t.sync()
    expect(t.b.links.backlinks(note).map((l) => l.link)).toEqual([m.link])

    // 노트 폴더를 바꾸면 색인을 비운다. 메시지의 링크는 다시 넣는다
    t.a.links.clear()
    expect(t.a.links.backlinks(note)).toEqual([])
    t.a.chat.reindex()
    expect(t.a.links.backlinks(note)).toHaveLength(1)
    // 고치면 바뀌고, 지우면 빠진다
    await t.a.run('chat.edit', { ws: t.ws, message: m.id, text: '링크 뺌' })
    expect(t.a.links.backlinks(note)).toEqual([])
    await t.a.run('chat.edit', { ws: t.ws, message: m.id, text: `다시 ${note}` })
    await t.a.run('chat.delete', { ws: t.ws, message: m.id })
    expect(t.a.links.backlinks(note)).toEqual([])
    expect(t.a.links.resolve(m.link).exists).toBe(false)
  })
})

describe('고정, 보관, 지우기, 나가기', () => {
  it('메시지 고정: 모두에게 같은 목록이 보인다. 관리자만 쓰는 채널은 관리자만 고정한다. CHAT-0025 CHAT-0026 CHAT-0027', async () => {
    const t = await pair()
    const at = { ws: t.ws, channel: t.ch.id }
    const pins = (n: App) => n.run<ChatPin[]>('chat.pins', at)
    const m1 = await t.post(t.a, '회의는 화요일')
    await t.sync()
    const m2 = await t.post(t.b, '자료는 공유 폴더에')
    const r1 = await t.post(t.b, '답글', m1.id)
    await t.sync()
    await t.b.run('chat.pin', { ws: t.ws, message: m1.id })
    t.clock.advance(1000)
    await t.a.run('chat.pin', { ws: t.ws, message: m2.id })
    // 같은 것을 다시 고정해도 기록을 늘리지 않는다
    await t.a.run('chat.pin', { ws: t.ws, message: m2.id })
    expect(await t.a.code('chat.pin', { ws: t.ws, message: r1.id })).toBe('CHAT-0002')
    await t.sync()
    for (const n of [t.a, t.b]) {
      const p = await pins(n)
      expect(p.map((x) => [x.message?.text, x.byName])).toEqual([
        ['자료는 공유 폴더에', '에이'],
        ['회의는 화요일', '비'],
      ])
      expect((await t.page(n)).map((m) => [m.text, m.pinned ?? false])).toEqual([
        ['회의는 화요일', true],
        ['자료는 공유 폴더에', true],
      ])
      expect((await n.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0]).toMatchObject({ pins: 2, canPin: true })
    }
    // 풀기, 지운 메시지는 목록에서 빠진다
    await t.b.run('chat.pin', { ws: t.ws, message: m1.id, on: false })
    await t.b.run('chat.delete', { ws: t.ws, message: m2.id })
    await t.sync()
    expect(await pins(t.a)).toEqual([])
    // AI는 읽는다
    await t.a.run('ws.setAi', { ws: t.ws, on: true })
    expect(await t.a.run<ChatPin[]>('chat.pins', at, 'ai')).toEqual([])

    // 관리자만 쓰는 채널에서는 관리자만 고정한다. 명령을 거치지 않은 b의 고정은 적용하지 않는다
    await t.a.run('chat.setChannel', { ...at, posting: 'mgr' })
    await t.sync()
    expect((await t.b.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0]).toMatchObject({ canPin: false })
    expect(await t.b.code('chat.pin', { ws: t.ws, message: m1.id })).toBe('CHAT-0025')
    const wb = t.b.mgr.get(t.ws)
    const chId = new Uint8Array(Buffer.from(t.ch.id, 'hex'))
    wb.write(tocDoc(wb.id), { k: 'pin', id: chId, m: msgHash(m1.id), seg: segOf(t.clock.now()), on: true, at: 3 })
    await t.sync()
    for (const n of [t.a, t.b]) expect(await pins(n)).toEqual([])
    expect(t.chatLog('a').query({ code: 'CHAT-0027' })).toHaveLength(1)

    // 한 채널에 50개까지(받지 않은 달의 메시지를 가리키는 고정도 센다)
    const wa = t.a.mgr.get(t.ws)
    for (let i = 0; i < 50; i++) wa.write(tocDoc(wa.id), { k: 'pin', id: chId, m: new Uint8Array(32).fill(i + 1), seg: '2026-01', on: true, at: 4 })
    expect((await pins(t.a)).map((p) => [p.seg, p.message])[0]).toEqual(['2026-01', undefined])
    expect(await t.a.code('chat.pin', { ws: t.ws, message: m1.id })).toBe('CHAT-0026')
  })

  it('채널 탭: 모두에게 보이는 탭은 같이 보이고, 나만 보는 탭은 이 기기에만 있다. CHAT-0028 CHAT-0029 CHAT-0030 CHAT-0031', async () => {
    const t = await pair()
    const at = { ws: t.ws, channel: t.ch.id }
    const tabs = async (n: App) => (await n.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0].tabs
    const note = `${'0'.repeat(31)}1`
    // b가 모두에게 보이는 링크 탭을, a가 나만 보는 노트 탭을 만든다
    const shared = await t.b.run<{ id: string }>('chat.saveTab', { ...at, shared: true, name: '자료', kind: 'link', links: [{ url: 'https://example.com/a', label: '문서' }, { url: 'https://example.com/b' }] })
    t.clock.advance(1000)
    const own = await t.a.run<{ id: string }>('chat.saveTab', { ...at, name: '내 노트', kind: 'note', notes: [note, note] })
    await t.sync()
    expect(await tabs(t.a)).toEqual([
      { id: shared.id, name: '자료', kind: 'link', shared: true, links: [{ url: 'https://example.com/a', label: '문서' }, { url: 'https://example.com/b', label: '' }], byName: '비' },
      { id: own.id, name: '내 노트', kind: 'note', shared: false, notes: [note] },
    ])
    expect((await tabs(t.b)).map((x) => [x.name, x.shared])).toEqual([['자료', true]])
    expect((await t.a.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0]).toMatchObject({ canTab: true })
    // 링크 탭을 앱 브라우저로 열기(app)는 상대 기기에도 같이 보인다. 나만 보는 탭에도 남는다. 링크가 아닌 탭에는 붙지 않는다
    t.clock.advance(1000)
    const inApp = await t.b.run<{ id: string }>('chat.saveTab', { ...at, shared: true, name: '그룹웨어', kind: 'link', app: true, links: [{ url: 'https://gw.example.com/' }] })
    const ownApp = await t.a.run<{ id: string }>('chat.saveTab', { ...at, name: '내 서비스데스크', kind: 'link', app: true, links: [{ url: 'https://sd.example.com/' }] })
    const noteApp = await t.a.run<{ id: string }>('chat.saveTab', { ...at, name: '앱 노트', kind: 'note', app: true, notes: [note] })
    await t.sync()
    const seen = await tabs(t.a)
    expect(seen.find((x) => x.id === inApp.id)).toMatchObject({ kind: 'link', shared: true, app: true })
    expect(seen.find((x) => x.id === ownApp.id)).toMatchObject({ kind: 'link', shared: false, app: true })
    expect(seen.find((x) => x.id === noteApp.id)?.app).toBeUndefined()
    expect((await tabs(t.b)).find((x) => x.id === inApp.id)?.app).toBe(true)
    for (const id of [inApp.id]) await t.b.run('chat.deleteTab', { ...at, id })
    for (const id of [ownApp.id, noteApp.id]) await t.a.run('chat.deleteTab', { ...at, id })
    await t.sync()

    // 틀린 내용은 받지 않는다: 브라우저로 열 수 없는 주소, 종류에 맞는 내용이 없음, 없는 탭
    expect(await t.a.code('chat.saveTab', { ...at, name: '나쁜 링크', kind: 'link', links: [{ url: 'javascript:alert(1)' }] })).toBe('CORE-0002')
    expect(await t.a.code('chat.saveTab', { ...at, name: '빈 탭', kind: 'note' })).toBe('CORE-0002')
    expect(await t.a.code('chat.saveTab', { ...at, id: 'f'.repeat(16), name: '없는 탭', kind: 'note', notes: [note] })).toBe('CHAT-0031')
    // 화면에서만 바꾼다(AI와 플러그인은 탭을 만들지 못한다)
    await t.a.run('ws.setAi', { ws: t.ws, on: true })
    expect(await t.a.code('chat.saveTab', { ...at, name: 'AI 탭', kind: 'note', notes: [note] }, 'ai')).toBe('CORE-0011')
    expect(await t.a.code('chat.deleteTab', { ...at, id: own.id }, 'ai')).toBe('CORE-0011')

    // 모두에게 보이는 탭을 a가 플러그인 탭으로 고친다: 자리는 그대로, 마지막에 고친 것이 남는다
    t.clock.advance(1000)
    await t.a.run('chat.saveTab', { ...at, id: shared.id, name: '투표', kind: 'plugin', plugin: { id: 'poll', name: '투표 플러그인' } })
    await t.sync()
    for (const n of [t.a, t.b]) expect((await tabs(n))[0]).toEqual({ id: shared.id, name: '투표', kind: 'plugin', shared: true, plugin: { id: 'poll', name: '투표 플러그인' }, byName: '에이' })

    // 관리자만 쓰는 채널: 모두에게 보이는 탭은 관리자만 바꾼다. 나만 보는 탭은 누구나 더한다
    await t.a.run('chat.setChannel', { ...at, posting: 'mgr' })
    await t.sync()
    expect((await t.b.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0]).toMatchObject({ canTab: false })
    expect(await t.b.code('chat.saveTab', { ...at, shared: true, name: '막힘', kind: 'note', notes: [note] })).toBe('CHAT-0029')
    expect(await t.b.code('chat.deleteTab', { ...at, id: shared.id })).toBe('CHAT-0029')
    const bOwn = await t.b.run<{ id: string }>('chat.saveTab', { ...at, name: '비의 링크', kind: 'link', links: [{ url: 'http://intra.example/wiki', label: '위키' }] })
    expect((await tabs(t.b)).map((x) => x.name)).toEqual(['투표', '비의 링크'])
    // 명령을 거치지 않은 b의 탭은 적용하지 않는다
    const wb = t.b.mgr.get(t.ws)
    const chId = new Uint8Array(Buffer.from(t.ch.id, 'hex'))
    wb.write(tocDoc(wb.id), { k: 'ctab', id: chId, t: new Uint8Array(8).fill(7), ty: 'l', nm: '몰래', at: 5, ls: [{ u: 'https://evil.example', n: '' }] })
    await t.sync()
    for (const n of [t.a, t.b]) expect((await tabs(n)).filter((x) => x.shared).map((x) => x.name)).toEqual(['투표'])
    expect(t.chatLog('a').query({ code: 'CHAT-0028' })).toHaveLength(1)

    // 지우기: 모두에게 보이는 탭은 모두에게서, 나만 보는 탭은 이 기기에서
    t.clock.advance(1000)
    await t.a.run('chat.deleteTab', { ...at, id: shared.id })
    await t.a.run('chat.deleteTab', { ...at, id: own.id })
    await t.sync()
    expect(await tabs(t.a)).toEqual([])
    expect((await tabs(t.b)).map((x) => x.id)).toEqual([bOwn.id])
    expect(await t.a.code('chat.deleteTab', { ...at, id: own.id })).toBe('CHAT-0031')

    // 종류마다 10개까지
    for (let i = 0; i < 10; i++) await t.a.run('chat.saveTab', { ...at, name: `탭 ${i}`, kind: 'note', notes: [note] })
    expect(await t.a.code('chat.saveTab', { ...at, name: '넘침', kind: 'note', notes: [note] })).toBe('CHAT-0030')
    // 로그에는 탭의 이름과 주소를 남기지 않는다
    const logs = JSON.stringify([...t.chatLog('a').query({ limit: 2000 }), ...t.chatLog('b').query({ limit: 2000 })])
    for (const word of ['자료', '투표', 'example.com', 'intra.example', '위키']) expect(logs).not.toContain(word)
    expect(t.chatLog('a').query({ event: 'chat.tab.saved' }).length).toBeGreaterThan(0)
  })

  it('양식 메시지: 양식을 채워 보내면 카드와 글이 함께 가고, 양식은 모두가 쓰는 것과 나만 쓰는 것이 따로 있다. CHAT-0032 CHAT-0033 CHAT-0034 CHAT-0035 CHAT-0036 CHAT-0037 CHAT-0038 CHAT-0039 CHAT-0040', async () => {
    const t = await pair()
    const at = { ws: t.ws, channel: t.ch.id }
    const forms = async (n: App) => (await n.run<{ forms: ChannelForm[]; canShare: boolean }>('chat.forms', at)).forms
    const fields = [
      { id: 'who', label: ' 신청자 ', type: 'text', required: true },
      { id: 'why', label: '사유', type: 'long' },
      { id: 'day', label: '날짜', type: 'date', required: true },
      { id: 'when', label: '시작', type: 'datetime' },
      { id: 'kind', label: '종류', type: 'radio', options: ['연차', '반차 ', ''] },
      { id: 'tools', label: '필요한 것', type: 'check', options: ['노트북', '모니터', '의자'] },
      { id: 'ok', label: '규정을 읽었습니다', type: 'check', required: true },
    ]
    // b가 모두가 쓰는 양식을, a가 나만 쓰는 양식을 만든다
    const shared = await t.b.run<{ id: string }>('chat.saveForm', { ...at, shared: true, name: ' 휴가 신청 ', description: '하루 전까지', fields })
    t.clock.advance(1000)
    const own = await t.a.run<{ id: string }>('chat.saveForm', { ...at, name: '내 메모', fields: [{ id: 'memo', label: '메모', type: 'text' }] })
    await t.sync()
    expect(await forms(t.a)).toEqual([
      {
        id: shared.id,
        name: '휴가 신청',
        description: '하루 전까지',
        shared: true,
        byName: '비',
        fields: [
          { id: 'who', label: '신청자', type: 'text', required: true },
          { id: 'why', label: '사유', type: 'long' },
          { id: 'day', label: '날짜', type: 'date', required: true },
          { id: 'when', label: '시작', type: 'datetime' },
          { id: 'kind', label: '종류', type: 'radio', options: ['연차', '반차'] },
          { id: 'tools', label: '필요한 것', type: 'check', options: ['노트북', '모니터', '의자'] },
          { id: 'ok', label: '규정을 읽었습니다', type: 'check', required: true },
        ],
      },
      { id: own.id, name: '내 메모', shared: false, fields: [{ id: 'memo', label: '메모', type: 'text' }] },
    ])
    expect((await forms(t.b)).map((f) => [f.name, f.shared])).toEqual([['휴가 신청', true]])

    // 규칙에 맞지 않는 양식, 없는 양식
    expect(await t.a.code('chat.saveForm', { ...at, name: '고르기', fields: [{ id: 'x', label: '하나', type: 'radio', options: ['혼자'] }] })).toBe('CHAT-0040')
    expect(await t.a.code('chat.saveForm', { ...at, name: '겹침', fields: [{ id: 'x', label: '가', type: 'text' }, { id: 'x', label: '나', type: 'text' }] })).toBe('CHAT-0040')
    expect(await t.a.code('chat.saveForm', { ...at, name: '   ', fields: [{ id: 'x', label: '가', type: 'text' }] })).toBe('CHAT-0040')
    expect(await t.a.code('chat.saveForm', { ...at, id: 'f'.repeat(16), name: '없음', fields: [{ id: 'x', label: '가', type: 'text' }] })).toBe('CHAT-0035')
    expect(await t.a.code('chat.deleteForm', { ...at, id: 'f'.repeat(16) })).toBe('CHAT-0035')
    // AI는 양식을 만들거나 고치지 못한다. 읽기는 되고, 채워 보내기는 승인을 거쳐야 한다(승인 경로 없이 오면 CORE-0013)
    await t.a.run('ws.setAi', { ws: t.ws, on: true })
    expect(await t.a.code('chat.saveForm', { ...at, name: 'AI 양식', fields: [{ id: 'x', label: '가', type: 'text' }] }, 'ai')).toBe('CORE-0011')
    expect(await t.a.code('chat.postForm', { ...at, form: shared.id, values: {} }, 'ai')).toBe('CORE-0013')
    expect(await t.a.code('chat.forms', at, 'ai')).toBeUndefined()

    // 채워 보내기: 카드(form)와 글(text)이 함께 간다. 값은 양식에 적힌 순서와 모양으로 실린다
    t.clock.advance(1000)
    const values = { who: ' 에이 ', why: '가족 행사\r\n이틀  \n', day: '2026-12-24', kind: '반차', tools: ['의자', '노트북'], ok: true }
    const sent = await t.a.run<ChatMessage>('chat.postForm', { ...at, form: shared.id, values })
    const card = {
      form: shared.id,
      title: '휴가 신청',
      fields: [
        { label: '신청자', type: 'text', value: '에이' },
        { label: '사유', type: 'long', value: '가족 행사\n이틀' },
        { label: '날짜', type: 'date', value: '2026-12-24' },
        { label: '시작', type: 'datetime', value: '' },
        { label: '종류', type: 'radio', value: '반차' },
        { label: '필요한 것', type: 'check', value: ['노트북', '의자'] },
        { label: '규정을 읽었습니다', type: 'check', value: true },
      ],
    }
    expect(sent.form).toEqual(card)
    expect(sent.text).toBe('📋 휴가 신청\n신청자: 에이\n사유:\n가족 행사\n이틀\n날짜: 2026-12-24\n시작: -\n종류: 반차\n필요한 것: 노트북, 의자\n규정을 읽었습니다: ✓')
    await t.sync()
    const got = (await t.page(t.b)).at(-1)!
    expect(got).toMatchObject({ id: sent.id, authorName: '에이', text: sent.text, form: card })
    // 글로도 찾힌다(양식을 모르는 판, 검색, AI는 글을 읽는다)
    expect((await t.b.run<SearchHit[]>('search.all', { query: '가족 행사' })).some((h) => h.link === sent.link)).toBe(true)
    // 나만 쓰는 양식으로 보낸 것에는 양식 ID가 없다. 스레드의 답글로도 보낸다
    const reply = await t.a.run<ChatMessage>('chat.postForm', { ...at, form: own.id, thread: sent.id, values: { memo: '확인함 @비' } })
    expect(reply).toMatchObject({ thread: sent.id, form: { title: '내 메모', fields: [{ label: '메모', type: 'text', value: '확인함 @비' }] }, mentionNames: ['비'] })
    expect(reply.form).not.toHaveProperty('form')

    // 양식과 맞지 않는 값
    const bad = async (v: Record<string, unknown>) => t.a.code('chat.postForm', { ...at, form: shared.id, values: { ...values, ...v } })
    expect(await bad({ who: '  ' })).toBe('CHAT-0036')
    expect(await bad({ ok: false })).toBe('CHAT-0036')
    expect(await bad({ day: '2026-02-30' })).toBe('CHAT-0036')
    expect(await bad({ when: '2026-12-24 09:00' })).toBe('CHAT-0036')
    expect(await bad({ kind: '병가' })).toBe('CHAT-0036')
    expect(await bad({ tools: ['책상'] })).toBe('CHAT-0036')
    expect(await bad({ who: '가'.repeat(201) })).toBe('CHAT-0036')
    expect(await bad({ ok: '예' })).toBe('CHAT-0036')
    expect(await t.a.code('chat.postForm', { ...at, form: 'e'.repeat(16), values })).toBe('CHAT-0035')

    // 양식 메시지는 고치지 않는다: 명령은 거절하고, 명령을 거치지 않은 수정은 적용하지 않는다. 지우기와 반응은 된다
    expect(await t.a.code('chat.edit', { ws: t.ws, message: sent.id, text: '바꿈' })).toBe('CHAT-0037')
    const chId = new Uint8Array(Buffer.from(t.ch.id, 'hex'))
    const wa = t.a.mgr.get(t.ws)
    wa.write(segDoc(chId, segOf(sent.at)), { k: 'edit', id: msgHash(sent.id), text: '몰래 바꿈', at: 5 })
    await t.sync()
    for (const n of [t.a, t.b]) expect((await t.page(n)).at(-1)).toMatchObject({ text: sent.text, edited: false, form: card })
    expect(t.chatLog('a').query({ code: 'CHAT-0038' })).toHaveLength(1)
    await t.b.run('chat.react', { ws: t.ws, message: sent.id, emoji: '👍' })

    // 양식을 고쳐도 보낸 글은 그대로다. 마지막에 고친 것이 남는다
    t.clock.advance(1000)
    await t.a.run('chat.saveForm', { ...at, id: shared.id, name: '휴가 신청서', fields: [{ id: 'who', label: '이름', type: 'text' }] })
    await t.sync()
    for (const n of [t.a, t.b]) expect((await forms(n))[0]).toEqual({ id: shared.id, name: '휴가 신청서', shared: true, byName: '에이', fields: [{ id: 'who', label: '이름', type: 'text' }] })
    expect((await t.page(t.b)).at(-1)).toMatchObject({ form: card })

    // 더 새 판이 만든 양식(이 판이 모르는 항목 종류)은 변경을 거절하지 않고, 쓸 수 없는 양식으로 보인다
    t.clock.advance(1000)
    wa.write(tocDoc(wa.id), { k: 'cform', id: chId, f: new Uint8Array(8).fill(9), nm: '새 판 양식', at: 6, fl: [{ i: 'n', l: '금액', ty: 'num' }] } as never)
    await t.sync()
    const newer = (await forms(t.b)).find((f) => f.name === '새 판 양식')!
    expect(newer).toMatchObject({ unsupported: true, fields: [] })
    expect(await t.b.code('chat.postForm', { ...at, form: newer.id, values: {} })).toBe('CHAT-0039')
    expect(await t.b.code('chat.saveForm', { ...at, id: newer.id, name: '고침', fields: [{ id: 'x', label: '가', type: 'text' }] })).toBe('CHAT-0039')
    await t.b.run('chat.deleteForm', { ...at, id: newer.id })
    // 읽지 못하는 채운 양식이 실린 메시지는 글로 보인다
    t.clock.advance(1000)
    wa.write(segDoc(chId, segOf(t.clock.now())), { k: 'msg', ch: chId, seg: segOf(t.clock.now()), text: '📋 새 판\n금액: 3', at: t.clock.now(), fm: { t: '새 판', fl: [{ l: '금액', ty: 'num', v: 3 }] } } as never)
    await t.sync()
    const plain = (await t.page(t.b)).at(-1)!
    expect(plain.text).toBe('📋 새 판\n금액: 3')
    expect(plain.form).toBeUndefined()

    // 관리자만 쓰는 채널: 모두가 쓰는 양식은 관리자만 바꾼다. 나만 쓰는 양식은 누구나 더한다
    await t.a.run('chat.setChannel', { ...at, posting: 'mgr' })
    await t.sync()
    expect((await t.b.run<{ canShare: boolean }>('chat.forms', at)).canShare).toBe(false)
    expect(await t.b.code('chat.saveForm', { ...at, shared: true, name: '막힘', fields: [{ id: 'x', label: '가', type: 'text' }] })).toBe('CHAT-0033')
    expect(await t.b.code('chat.deleteForm', { ...at, id: shared.id })).toBe('CHAT-0033')
    const bOwn = await t.b.run<{ id: string }>('chat.saveForm', { ...at, name: '비의 양식', fields: [{ id: 'x', label: '가', type: 'text' }] })
    // 명령을 거치지 않은 b의 양식은 적용하지 않는다
    const wb = t.b.mgr.get(t.ws)
    wb.write(tocDoc(wb.id), { k: 'cform', id: chId, f: new Uint8Array(8).fill(7), nm: '몰래 양식', at: 7, fl: [{ i: 'x', l: '가', ty: 't' }] })
    await t.sync()
    for (const n of [t.a, t.b]) expect((await forms(n)).filter((f) => f.shared).map((f) => f.name)).toEqual(['휴가 신청서'])
    expect(t.chatLog('a').query({ code: 'CHAT-0032' })).toHaveLength(1)
    // 관리자만 쓰는 채널에서 관리자가 아닌 사람은 첫 글로는 못 보내고 답글로는 보낸다
    expect(await t.b.code('chat.postForm', { ...at, form: bOwn.id, values: { x: '글' } })).toBe('CHAT-0019')
    await t.b.run('chat.postForm', { ...at, form: bOwn.id, thread: sent.id, values: { x: '글' } })

    // 지우기: 모두가 쓰는 양식은 모두에게서, 나만 쓰는 양식은 이 기기에서
    t.clock.advance(1000)
    await t.a.run('chat.deleteForm', { ...at, id: shared.id })
    await t.a.run('chat.deleteForm', { ...at, id: own.id })
    await t.sync()
    expect(await forms(t.a)).toEqual([])
    expect((await forms(t.b)).map((f) => f.id)).toEqual([bOwn.id])
    expect(await t.a.code('chat.postForm', { ...at, form: shared.id, values })).toBe('CHAT-0035')

    // 종류마다 30개까지
    for (let i = 0; i < 30; i++) await t.a.run('chat.saveForm', { ...at, name: `양식 ${i}`, fields: [{ id: 'x', label: '가', type: 'text' }] })
    expect(await t.a.code('chat.saveForm', { ...at, name: '넘침', fields: [{ id: 'x', label: '가', type: 'text' }] })).toBe('CHAT-0034')
    // 로그에는 양식의 이름, 항목 이름, 채운 값을 남기지 않는다
    const logs = JSON.stringify([...t.chatLog('a').query({ limit: 2000 }), ...t.chatLog('b').query({ limit: 2000 })])
    for (const word of ['휴가', '신청자', '가족 행사', '반차', '노트북', '내 메모', '확인함']) expect(logs).not.toContain(word)
    expect(t.chatLog('a').query({ event: 'chat.form.posted' }).length).toBeGreaterThan(0)
    expect(t.chatLog('a').query({ event: 'chat.form.saved' }).length).toBeGreaterThan(0)
  })

  it('보관한 채널은 읽기만 하고, 지운 채널은 모두에게서 사라진다. CHAT-0023 CHAT-0024 CHAT-0020', async () => {
    const t = await pair()
    const at = { ws: t.ws, channel: t.ch.id }
    const m1 = await t.post(t.a, '마지막 공지')
    await t.sync()
    await t.a.run('chat.setChannel', { ...at, archived: true })
    await t.sync()
    for (const n of [t.a, t.b]) {
      expect((await n.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0]).toMatchObject({ archived: true, canPost: false, canPin: false })
      expect(await n.code('chat.post', { ...at, text: '더 씀' })).toBe('CHAT-0023')
      expect(await n.code('chat.post', { ...at, text: '답글', thread: m1.id })).toBe('CHAT-0023')
      expect(await n.code('chat.react', { ws: t.ws, message: m1.id, emoji: '👍' })).toBe('CHAT-0023')
      expect(await n.code('chat.pin', { ws: t.ws, message: m1.id })).toBe('CHAT-0023')
      expect((await t.page(n)).map((m) => m.text)).toEqual(['마지막 공지'])
    }
    expect((await t.a.run<ChannelSettings>('chat.channelSettings', at)).archived).toBe(true)
    // 다시 푼다(다른 설정은 그대로)
    await t.a.run('chat.setChannel', { ...at, archived: false })
    await t.sync()
    await t.post(t.b, '다시 열렸네요')

    // 관리자가 아닌 사람은 지우지 못한다. 명령을 거치지 않은 지우기는 적용하지 않는다
    expect(await t.b.code('chat.deleteChannel', at)).toBe('CHAT-0018')
    expect(await t.a.code('chat.deleteChannel', at, 'ai')).toBe('CORE-0011')
    const wb = t.b.mgr.get(t.ws)
    wb.write(tocDoc(wb.id), { k: 'chd', id: new Uint8Array(Buffer.from(t.ch.id, 'hex')), at: 5 })
    await t.sync()
    expect(await t.a.run<ChannelInfo[]>('chat.channels', { ws: t.ws })).toHaveLength(1)
    expect(t.chatLog('a').query({ code: 'CHAT-0020' })).toHaveLength(1)

    await t.a.run('chat.deleteChannel', at)
    await t.sync()
    for (const n of [t.a, t.b]) {
      expect(await n.run<ChannelInfo[]>('chat.channels', { ws: t.ws })).toEqual([])
      expect(await n.code('chat.messages', at)).toBe('CHAT-0024')
      expect(await n.code('chat.post', { ...at, text: '있나요' })).toBe('CHAT-0024')
      expect(await n.run<ChatMessage[]>('chat.search', { ws: t.ws, query: '공지' })).toEqual([])
      expect(n.links.resolve(m1.link).exists).toBe(false)
      expect((await n.run<{ unread: number }[]>('chat.unread'))[0].unread).toBe(0)
    }
    // 지운 채널은 되돌리지 못한다(보관을 풀어도 그대로)
    expect(await t.a.code('chat.setChannel', { ...at, archived: false })).toBe('CHAT-0024')
  })

  it('워크플로: 양식에 응답 단추를 달면 정해진 사람이 먼저 한 응답 하나가 인정되고, 이어질 글은 누른 사람의 기기가 올린다. CHAT-0042 CHAT-0043 CHAT-0044 CHAT-0045 CHAT-0046', async () => {
    const t = await pair()
    const at = { ws: t.ws, channel: t.ch.id }
    const forms = async (n: App) => (await n.run<{ forms: ChannelForm[] }>('chat.forms', at)).forms
    const people = (await t.a.run<ChannelSettings>('chat.channelSettings', at)).people
    const ua = people.find((p) => p.name === '에이')!.user
    const ub = people.find((p) => p.name === '비')!.user
    const ops = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '운영' })
    const report = await t.a.run<{ id: string }>('chat.saveForm', { ...at, shared: true, name: '결과 보고', fields: [{ id: 'job', label: '작업명', type: 'text', required: true }, { id: 'res', label: '결과', type: 'text' }] })
    await t.sync()
    const find = async (n: App, id: string, channel = t.ch.id) => (await n.run<ChatPage>('chat.messages', { ws: t.ws, channel })).messages.find((m) => m.id === id)!
    const press = (n: App, message: string, button: string) => n.run<{ links: string[]; forms: { channel: string; form: ChannelForm }[] }>('chat.pressButton', { ws: t.ws, message, button })

    const fields = [
      { id: 'job', label: '작업명', type: 'text', required: true },
      { id: 'apv', label: '결재 승인자', type: 'person', required: true },
    ]
    const buttons = [
      { id: 'ok', label: ' 승인 ', style: 'primary', actions: [{ type: 'reply', text: ' 승인했습니다. ' }, { type: 'post', channel: ops.id, text: '승인된 작업입니다.' }, { type: 'link', url: 'https://example.com/guide' }, { type: 'form', form: report.id }] },
      { id: 'no', label: '반려', style: 'danger', actions: [{ type: 'reply', text: '반려했습니다.' }] },
    ]
    // 규칙에 맞지 않는 워크플로: 누를 사람을 정하는 항목이 꼭 채우는 사람 항목이 아님, 주소가 아닌 링크, 없는 양식과 채널
    const save = (flow: unknown, f: unknown = fields) => t.a.code('chat.saveForm', { ...at, shared: true, name: '긴급 작업', fields: f, flow })
    expect(await save({ who: ['job'], buttons })).toBe('CHAT-0040')
    expect(await save({ who: ['apv'], buttons }, [fields[0], { ...fields[1], required: false }])).toBe('CHAT-0040')
    expect(await save({ buttons: [{ id: 'go', label: '열기', actions: [{ type: 'link', url: 'javascript:alert(1)' }] }] })).toBe('CHAT-0040')
    expect(await save({ buttons: [{ id: 'go', label: '열기', actions: [{ type: 'form', form: 'e'.repeat(16) }] }] })).toBe('CHAT-0035')
    expect(await save({ channel: 'e'.repeat(32), buttons: [{ id: 'go', label: '열기' }] })).toBe('CHAT-0001')
    const wf = await t.a.run<{ id: string }>('chat.saveForm', { ...at, shared: true, name: '긴급 작업', fields, flow: { channel: t.ch.id, who: ['apv'], buttons } })
    await t.sync()
    // 양식을 고른 채널에 올리는 것이 기본이라 채널은 적지 않는다. 이름과 글의 앞뒤 공백은 뗀다
    expect((await forms(t.b)).find((f) => f.id === wf.id)!.flow).toEqual({
      who: ['apv'],
      buttons: [
        { id: 'ok', label: '승인', style: 'primary', actions: [{ type: 'reply', text: '승인했습니다.' }, { type: 'post', channel: ops.id, text: '승인된 작업입니다.' }, { type: 'link', url: 'https://example.com/guide' }, { type: 'form', form: report.id }] },
        { id: 'no', label: '반려', style: 'danger', actions: [{ type: 'reply', text: '반려했습니다.' }] },
      ],
    })

    // 보내기: 사람 항목에 고른 사람이 멘션되고, 그 사람만 단추를 누를 수 있다
    t.clock.advance(1000)
    expect(await t.a.code('chat.postForm', { ...at, form: wf.id, values: { job: '서버 교체', apv: ['0'.repeat(16)] } })).toBe('CHAT-0036')
    const sent = await t.a.run<ChatMessage>('chat.postForm', { ...at, form: wf.id, values: { job: '서버 교체', apv: [ub] } })
    expect(sent.text).toBe('📋 긴급 작업\n작업명: 서버 교체\n결재 승인자: @비')
    expect(sent.form!.fields[1]).toMatchObject({ label: '결재 승인자', type: 'person', names: ['비'] })
    expect((sent.form!.fields[1].value as string[])[0].startsWith(ub)).toBe(true)
    const shown = { who: [{ user: ub, name: '비' }], buttons: [{ id: 'ok', label: '승인', style: 'primary' }, { id: 'no', label: '반려', style: 'danger' }] }
    expect(sent.flow).toEqual({ ...shown, canPress: false })
    await t.sync()
    expect(await find(t.b, sent.id)).toMatchObject({ mentionsMe: true, flow: { ...shown, canPress: true } })

    // 누를 수 없는 사람, 없는 단추, 단추가 없는 글. 화면에서만 누른다(AI는 응답하지 못한다)
    expect(await t.a.code('chat.pressButton', { ws: t.ws, message: sent.id, button: 'ok' })).toBe('CHAT-0042')
    expect(await t.b.code('chat.pressButton', { ws: t.ws, message: sent.id, button: 'zz' })).toBe('CHAT-0044')
    const plain = await t.post(t.a, '그냥 글')
    await t.sync()
    expect(await t.b.code('chat.pressButton', { ws: t.ws, message: plain.id, button: 'ok' })).toBe('CHAT-0044')
    await t.b.run('ws.setAi', { ws: t.ws, on: true })
    expect(await t.b.code('chat.pressButton', { ws: t.ws, message: sent.id, button: 'ok' }, 'ai')).toBe('CORE-0011')
    // 명령을 거치지 않고 쓴 응답(누를 수 없는 사람)은 어느 기기도 적용하지 않는다
    const chId = new Uint8Array(Buffer.from(t.ch.id, 'hex'))
    t.a.mgr.get(t.ws).write(segDoc(chId, segOf(sent.at)), { k: 'wfa', id: msgHash(sent.id), b: 'no', at: 5 })
    await t.sync()
    for (const n of [t.a, t.b]) expect((await find(n, sent.id)).flow!.done).toBeUndefined()
    expect(t.chatLog('b').query({ code: 'CHAT-0042' })).toHaveLength(1)

    // 이어질 글을 올릴 채널에 쓸 수 없으면 누르지 못하고, 응답도 남지 않는다
    await t.b.run('chat.leaveChannel', { ws: t.ws, channel: ops.id })
    expect(await t.b.code('chat.pressButton', { ws: t.ws, message: sent.id, button: 'ok' })).toBe('CHAT-0045')
    expect((await find(t.b, sent.id)).flow!.done).toBeUndefined()
    await t.b.run('chat.rejoinChannel', { ws: t.ws, channel: ops.id })

    // 누르기: 응답이 남고, 답글과 다른 채널의 글은 누른 사람(비)의 이름으로 올라간다. 링크와 이어 열 양식은 화면에 돌려준다
    t.clock.advance(1000)
    const r = await press(t.b, sent.id, 'ok')
    expect(r.links).toEqual(['https://example.com/guide'])
    expect(r.forms.map((f) => [f.channel, f.form.id])).toEqual([[t.ch.id, report.id]])
    await t.sync()
    for (const n of [t.a, t.b]) expect((await find(n, sent.id)).flow).toMatchObject({ canPress: false, done: { button: 'ok', label: '승인', style: 'primary', byName: '비', mine: n === t.b } })
    const thread = await t.a.run<ChatMessage[]>('chat.thread', { ws: t.ws, message: sent.id })
    expect(thread.at(-1)).toMatchObject({ text: '승인했습니다.', authorName: '비', mentionsMe: true, flow: { buttons: [], canPress: false } })
    expect(thread.at(-1)!.flow!.void).toBeUndefined()
    const moved = (await t.a.run<ChatPage>('chat.messages', { ws: t.ws, channel: ops.id })).messages.at(-1)!
    expect(moved).toMatchObject({ authorName: '비', text: '승인된 작업입니다.\n\n📋 긴급 작업\n작업명: 서버 교체\n결재 승인자: @비', form: { title: '긴급 작업' }, flow: { note: '승인된 작업입니다.', buttons: [] } })
    // 응답은 바꾸지 못한다
    expect(await t.b.code('chat.pressButton', { ws: t.ws, message: sent.id, button: 'no' })).toBe('CHAT-0043')
    expect(t.chatLog('b').query({ event: 'chat.flow.pressed' })).toHaveLength(1)
    // 이어 연 양식을 보내면 그 글은 이 응답에서 이어진 글이다
    t.clock.advance(1000)
    const rep = await t.b.run<ChatMessage>('chat.postForm', { ...at, form: report.id, values: { job: '서버 교체', res: '끝' }, from: { message: sent.id, button: 'ok' } })
    expect(rep.flow).toMatchObject({ buttons: [], canPress: false })
    // 응답하지 않은 사람이 그렇게 적어 보내도 이어진 글로 치지 않는다
    expect((await t.a.run<ChatMessage>('chat.postForm', { ...at, form: report.id, values: { job: '가짜' }, from: { message: sent.id, button: 'ok' } })).flow).toBeUndefined()

    // 둘이 끊긴 채 서로 다른 단추를 누르면 먼저 한 응답 하나만 인정되고, 늦은 쪽이 올린 답글은 효력이 없는 글로 보인다
    t.clock.advance(1000)
    const two = await t.a.run<ChatMessage>('chat.postForm', { ...at, form: wf.id, values: { job: '둘이서', apv: [ua, ub] } })
    await t.sync()
    await press(t.a, two.id, 'no')
    await press(t.b, two.id, 'ok')
    await t.sync()
    const done = (await find(t.a, two.id)).flow!.done!
    expect((await find(t.b, two.id)).flow!.done).toMatchObject({ button: done.button, byName: done.byName })
    for (const n of [t.a, t.b]) {
      const replies = (await n.run<ChatMessage[]>('chat.thread', { ws: t.ws, message: two.id })).slice(1)
      expect(replies.map((x) => [x.authorName, x.flow?.void === true]).sort()).toEqual([['비', done.byName !== '비'], ['에이', done.byName !== '에이']].sort())
    }

    // 이어 열 양식이 지워졌으면 그 단추는 누르지 못한다. 다른 단추는 된다
    await t.a.run('chat.deleteForm', { ...at, id: report.id })
    t.clock.advance(1000)
    const third = await t.a.run<ChatMessage>('chat.postForm', { ...at, form: wf.id, values: { job: '셋째', apv: [ub] } })
    await t.sync()
    // 요청 현황(chat.requests): 응답 단추가 달린 글만 새것부터. 수는 고르기 전의 것이고, mine은 내가 응답할 수 있는 대기 요청
    const reqs = (n: App, more: object = {}) => n.run<ChatRequests>('chat.requests', { ...at, ...more })
    const rb = await reqs(t.b)
    expect(rb.requests.map((m) => m.id)).toEqual([third.id, two.id, sent.id])
    expect(rb).toMatchObject({ open: 1, done: 2, mine: 1, more: false })
    expect(await reqs(t.a)).toMatchObject({ open: 1, done: 2, mine: 0 })
    expect((await reqs(t.b, { state: 'open' })).requests.map((m) => m.id)).toEqual([third.id])
    expect(await reqs(t.b, { state: 'done', limit: 1 })).toMatchObject({ requests: [{ id: two.id, flow: { done: { byName: done.byName } } }], open: 1, done: 2, more: true })
    // 채널을 주지 않으면 워크스페이스 전체(다른 채널에 이어 올린 단추 없는 글은 요청이 아니다). 없는 채널은 CHAT-0001
    expect((await t.b.run<ChatRequests>('chat.requests', { ws: t.ws })).requests.map((m) => m.id)).toEqual([third.id, two.id, sent.id])
    expect((await reqs(t.b, { channel: ops.id })).requests).toEqual([])
    expect(await t.b.code('chat.requests', { ws: t.ws, channel: 'f'.repeat(32) })).toBe('CHAT-0001')
    expect(await t.b.code('chat.pressButton', { ws: t.ws, message: third.id, button: 'ok' })).toBe('CHAT-0046')
    expect((await press(t.b, third.id, 'no')).forms).toEqual([])

    // 더 새 판이 만든 워크플로(이 판이 모르는 동작)는 쓸 수 없는 양식으로 보이고, 읽지 못하는 워크플로가 실린 글은 단추 없이 보인다
    const wa = t.a.mgr.get(t.ws)
    wa.write(tocDoc(wa.id), { k: 'cform', id: chId, f: new Uint8Array(8).fill(7), nm: '새 판 워크플로', at: 9, fl: [{ i: 'a', l: '가', ty: 't' }], wf: { bt: [{ i: 'go', l: '실행', ac: [{ t: 'zz', x: 1 }] }] } } as never)
    t.clock.advance(1000)
    wa.write(segDoc(chId, segOf(t.clock.now())), { k: 'msg', ch: chId, seg: segOf(t.clock.now()), text: '새 판 단추', at: t.clock.now(), wf: { bt: [{ i: 'go', l: '실행', ac: [{ t: 'zz' }] }] } } as never)
    await t.sync()
    expect((await forms(t.b)).find((f) => f.name === '새 판 워크플로')).toMatchObject({ unsupported: true, fields: [] })
    const last = (await t.page(t.b)).at(-1)!
    expect(last.text).toBe('새 판 단추')
    expect(last.flow).toBeUndefined()
  })

  it('나간 채널은 내 목록에서 지울 수 있다: 이 기기의 보기만 바뀌고 채널은 그대로다. 나가지 않은 채널은 지우지 못한다', async () => {
    const t = await pair()
    const at = { ws: t.ws, channel: t.ch.id }
    const mine = async (n: typeof t.b) => (await n.run<ChannelInfo[]>('chat.channels', { ws: t.ws })).find((c) => c.id === t.ch.id)!
    // 들어와 있는 채널은 목록에서만 없앨 수 없다(글은 받으면서 보이지 않게 되므로)
    expect(await t.b.code('chat.forgetChannel', { ...at, on: true })).toBe('CHAT-0041')
    expect((await mine(t.b)).forgotten).toBeUndefined()
    // 화면 전용: AI는 부르지 못한다
    expect(await t.b.code('chat.forgetChannel', { ...at, on: true }, 'ai')).toBe('CORE-0011')

    await t.b.run('chat.leaveChannel', at)
    await t.b.run('chat.forgetChannel', { ...at, on: true })
    expect(await mine(t.b)).toMatchObject({ left: true, forgotten: true })
    // 아무것도 동기화하지 않는다: 다른 기기에서는 채널도 글쓰기도 그대로다
    await t.post(t.a, '지운 뒤에도 채널은 살아 있다')
    await t.sync()
    expect(await mine(t.a)).toMatchObject({ canPost: true })
    expect((await mine(t.a)).left ?? (await mine(t.a)).forgotten ?? (await mine(t.a)).archived).toBeUndefined()
    expect((await t.a.run<{ messages: { text: string }[] }>('chat.messages', at)).messages.at(-1)!.text).toBe('지운 뒤에도 채널은 살아 있다')
    // 지운 채널의 글은 알리지 않는다
    expect((await t.b.run<{ unread: number }[]>('chat.unread'))[0].unread).toBe(0)

    // 목록에 다시 두면 나간 채널로 돌아온다
    await t.b.run('chat.forgetChannel', { ...at, on: false })
    expect(await mine(t.b)).toMatchObject({ left: true })
    expect((await mine(t.b)).forgotten).toBeUndefined()
    // 지운 채로 다시 들어가면 지운 표시도 풀리고, 다시 나가면 나간 채널에 보인다
    await t.b.run('chat.forgetChannel', { ...at, on: true })
    await t.b.run('chat.rejoinChannel', at)
    expect((await mine(t.b)).left ?? (await mine(t.b)).forgotten).toBeUndefined()
    await t.b.run('chat.leaveChannel', at)
    expect(await mine(t.b)).toMatchObject({ left: true })
    expect((await mine(t.b)).forgotten).toBeUndefined()
  })

  it('공개 채널에서 나가면 이 기기의 목록에서 숨고 알리지 않는다. 닫은 DM은 새 글이 오면 다시 열린다', async () => {
    const t = await pair()
    const at = { ws: t.ws, channel: t.ch.id }
    await t.b.run('chat.leaveChannel', at)
    await t.post(t.a, '@비 보세요')
    await t.sync()
    const mine = (await t.b.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0]
    expect(mine).toMatchObject({ left: true, unread: 1, mentions: 1 })
    expect((await t.b.run<{ unread: number; mentions: number }[]>('chat.unread'))[0]).toMatchObject({ unread: 0, mentions: 0 })
    expect(t.b.events.filter((e) => e.name === 'chat.alert')).toEqual([])
    // 다른 기기(a)에는 그대로 보인다
    expect((await t.a.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0].left).toBeUndefined()
    await t.b.run('chat.rejoinChannel', at)
    expect((await t.b.run<ChannelInfo[]>('chat.channels', { ws: t.ws }))[0].left).toBeUndefined()

    const ub = (await t.a.run<ChannelSettings>('chat.channelSettings', at)).people.find((p) => p.name === '비')!.user
    const dm = await t.a.run<ChannelInfo>('chat.openDm', { ws: t.ws, users: [ub] })
    await t.a.run('chat.leaveChannel', { ws: t.ws, channel: dm.id })
    expect((await t.a.run<ChannelInfo[]>('chat.channels', { ws: t.ws })).find((c) => c.id === dm.id)?.left).toBe(true)
    // 같은 상대와 다시 열면 다시 보인다
    expect((await t.a.run<ChannelInfo>('chat.openDm', { ws: t.ws, users: [ub] })).left).toBeUndefined()
    await t.a.run('chat.leaveChannel', { ws: t.ws, channel: dm.id })
    await t.sync()
    t.clock.advance(1000)
    await t.b.run('chat.post', { ws: t.ws, channel: dm.id, text: '점심 드셨어요?' })
    await t.sync()
    expect((await t.a.run<ChannelInfo[]>('chat.channels', { ws: t.ws })).find((c) => c.id === dm.id)?.left).toBeUndefined()
  })
})
