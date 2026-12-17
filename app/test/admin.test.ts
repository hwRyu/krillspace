// 관리 동작: 역할 변경, 기기 폐기, 멤버 내보내기, 그룹 암호 변경, 백업 관리자 지정과 넘겨받기. 명령으로 부른다.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ChannelInfo, ChatMessage, ChatPage, MemberInfo, WorkspaceInfo, WsDevice } from '../src/shared/api'
import { team, type App } from './app-helpers'

async function withChannel(names?: string[]) {
  const t = await team(names)
  const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
  await t.sync()
  const post = (n: App, text: string) => {
    t.clock.advance(1000)
    return n.run<ChatMessage>('chat.post', { ws: t.ws, channel: ch.id, text })
  }
  const texts = async (n: App) => (await n.run<ChatPage>('chat.messages', { ws: t.ws, channel: ch.id })).messages.map((m) => m.text)
  const member = async (name: string) => (await t.a.run<MemberInfo[]>('ws.members', { ws: t.ws })).find((m) => m.name === name)!
  const devices = (n: App = t.a) => n.run<WsDevice[]>('ws.devices', { ws: t.ws })
  const info = async (n: App) => (await n.run<WorkspaceInfo[]>('ws.list')).find((w) => w.id === t.ws)!
  return { ...t, ch, post, texts, member, devices, info }
}

describe('관리 동작', () => {
  it('SYNC-0407 읽기 전용으로 낮추면 관리자가 받은 글까지 남고 그 뒤로는 쓸 수 없다. 다시 올리면 쓸 수 있다', async () => {
    const t = await withChannel()
    await t.post(t.b, '낮추기 전에 쓴 글')
    await t.sync()
    await t.post(t.b, '관리자에게 닿지 않은 글')
    expect(await t.info(t.a)).toMatchObject({ adminDevice: 'admin', role: 'admin' })
    expect((await t.info(t.b)).adminDevice).toBeUndefined()

    await t.a.run('ws.setRole', { ws: t.ws, user: (await t.member('b')).user, role: 'readonly' })
    await t.sync()
    expect(await t.info(t.b)).toMatchObject({ phase: 'readonly', role: 'readonly' })
    expect(await t.b.code('chat.post', { ws: t.ws, channel: t.ch.id, text: '낮춘 뒤' })).toBe('SYNC-0407')
    for (const n of [t.a, t.b]) expect(await t.texts(n)).toEqual(['낮추기 전에 쓴 글'])
    expect((await t.member('b')).role).toBe('readonly')

    await t.a.run('ws.setRole', { ws: t.ws, user: (await t.member('b')).user, role: 'member' })
    await t.sync()
    expect((await t.info(t.b)).phase).toBe('active')
    await t.post(t.b, '다시 쓸 수 있다')
    await t.sync()
    for (const n of [t.a, t.b]) expect(await t.texts(n)).toEqual(['낮추기 전에 쓴 글', '다시 쓸 수 있다'])
    // 로그에 이름이 없다
    expect(JSON.stringify(t.a.logger.query({}))).not.toContain('낮추기')
    expect(t.a.logger.query({ event: 'member.record.added' }).filter((l) => l['k'] === 'role').length).toBe(2)
  })

  it('SYNC-0409 관리자 기기가 아니면 관리 동작을 할 수 없다', async () => {
    const t = await withChannel()
    const a = await t.member('a')
    const devB = (await t.devices()).find((d) => !d.me)!.dev
    for (const [id, args] of [
      ['ws.setRole', { user: a.user, role: 'readonly' }],
      ['ws.removeMember', { user: a.user }],
      ['ws.revokeDevice', { dev: devB }],
      ['ws.changePassword', { password: '새암호 1234' }],
      ['ws.setBackup', { dev: devB }],
      ['ws.takeover', {}],
    ] as const)
      expect(await t.b.code(id, { ws: t.ws, ...args })).toBe('SYNC-0409')
    // 관리자 기기도 백업이 아니면 넘겨받지 못한다
    expect(await t.a.code('ws.takeover', { ws: t.ws })).toBe('SYNC-0409')
    expect(t.b.ws(t.ws).members.length).toBe(2) // 만들기와 첫 키
    // 화면 전용 명령이다
    expect(await t.a.code('ws.setRole', { ws: t.ws, user: a.user, role: 'member' }, 'ai')).toBe('CORE-0011')
  })

  it('SYNC-0410 관리자 자신과 관리자 기기, 없는 멤버와 기기에는 할 수 없다', async () => {
    const t = await withChannel()
    const a = await t.member('a')
    const devA = (await t.devices()).find((d) => d.me)!.dev
    expect(await t.a.code('ws.setRole', { ws: t.ws, user: a.user, role: 'readonly' })).toBe('SYNC-0410')
    expect(await t.a.code('ws.removeMember', { ws: t.ws, user: a.user })).toBe('SYNC-0410')
    expect(await t.a.code('ws.revokeDevice', { ws: t.ws, dev: devA })).toBe('SYNC-0410')
    expect(await t.a.code('ws.setBackup', { ws: t.ws, dev: devA })).toBe('SYNC-0410')
    expect(await t.a.code('ws.setRole', { ws: t.ws, user: 'f'.repeat(16), role: 'member' })).toBe('SYNC-0410')
    expect(await t.a.code('ws.revokeDevice', { ws: t.ws, dev: 'f'.repeat(64) })).toBe('SYNC-0410')
    expect(t.a.ws(t.ws).members.length).toBe(2) // 체인은 그대로다(만들기와 첫 키)
    await t.post(t.a, '계속 쓸 수 있다')
  })

  it('멤버를 내보내면 그 사용자는 쓸 수 없고 연결이 끊기며, 전에 쓴 글은 남는다', async () => {
    const t = await withChannel(['a', 'b', 'c'])
    await t.post(t.b, '비의 글')
    await t.sync()
    await t.post(t.c, '씨의 글')
    await t.sync()
    await t.a.run('ws.removeMember', { ws: t.ws, user: (await t.member('b')).user })
    await t.sync()
    expect((await t.info(t.b)).phase).toBe('revoked')
    expect(await t.b.code('chat.post', { ws: t.ws, channel: t.ch.id, text: 'x' })).toBe('SYNC-0407')
    expect((await t.a.run<MemberInfo[]>('ws.members', { ws: t.ws })).map((m) => m.name).sort()).toEqual(['a', 'c'])
    expect(t.a.mgr.peerCount(t.a.ws(t.ws)).connected).toBe(1)
    for (const n of [t.a, t.c]) expect(await t.texts(n)).toEqual(['비의 글', '씨의 글'])
    // 내보낸 사용자는 다시 고를 수 없다
    expect(await t.a.code('ws.setRole', { ws: t.ws, user: 'f'.repeat(16), role: 'member' })).toBe('SYNC-0410')
  })

  it('기기를 폐기하면 그 기기만 쓸 수 없고, 전에 쓴 글은 남는다', async () => {
    const t = await withChannel()
    await t.post(t.b, '폐기 전의 글')
    await t.sync()
    const devB = (await t.devices()).find((d) => !d.me)!
    expect(devB).toMatchObject({ admin: false, backup: false, user: (await t.member('b')).user })
    await t.a.run('ws.revokeDevice', { ws: t.ws, dev: devB.dev })
    await t.sync()
    expect((await t.info(t.b)).phase).toBe('revoked')
    expect(await t.texts(t.a)).toEqual(['폐기 전의 글'])
    expect((await t.devices()).map((d) => d.me)).toEqual([true])
    expect(await t.a.code('ws.revokeDevice', { ws: t.ws, dev: devB.dev })).toBe('SYNC-0410') // 이미 폐기한 기기
  })

  it('SYNC-0405 그룹 암호를 바꾸면 옛 암호로는 참여할 수 없고 새 암호로는 된다. 이미 가입한 멤버와 그 글은 남는다', async () => {
    const t = await withChannel()
    await t.post(t.b, '암호를 바꾸기 전의 글')
    await t.sync()
    const { invite } = await t.a.run<{ invite: string }>('ws.changePassword', { ws: t.ws, password: '새암호 1234' })
    expect(invite).not.toBe(t.invite)
    expect((await t.a.run<{ invite: string }>('ws.invite', { ws: t.ws })).invite).toBe(invite)
    await t.sync()
    // 기존 멤버는 그대로 쓴다
    expect((await t.info(t.b)).phase).toBe('active')
    await t.post(t.b, '바꾼 뒤의 글')
    await t.sync()
    expect(await t.texts(t.a)).toEqual(['암호를 바꾸기 전의 글', '바꾼 뒤의 글'])

    // 옛 초대 코드와 옛 암호
    const c = t.mk('c')
    await c.run('ws.join', { invite: t.invite, password: '사내암호', userName: 'c', peer: t.a.addr })
    await t.sync([t.a, t.b, c])
    expect((await c.run<WorkspaceInfo[]>('ws.list'))[0].phase).toBe('refused')
    expect(await c.code('wsnote.create', { ws: t.ws, title: 'x' })).toBe('SYNC-0405')
    // 새 초대 코드와 새 암호
    const d = t.mk('d')
    await d.run('ws.join', { invite, password: '새암호 1234', userName: 'd', peer: t.a.addr })
    await t.sync([t.a, t.b, d])
    expect((await d.run<WorkspaceInfo[]>('ws.list'))[0].phase).toBe('active')
    expect(await t.texts(d)).toEqual(['암호를 바꾸기 전의 글', '바꾼 뒤의 글'])
    // 암호는 어디에도 남지 않는다
    const all = JSON.stringify([...t.a.logger.query({}), ...t.b.logger.query({})])
    expect(all).not.toContain('새암호')
    // 다시 켠 기존 멤버도 그대로다
    await t.b.mgr.shutdown()
    const b2 = t.mk('b', t.b.root)
    expect((await b2.run<WorkspaceInfo[]>('ws.list'))[0].phase).toBe('active')
    expect(await t.texts(b2)).toEqual(['암호를 바꾸기 전의 글', '바꾼 뒤의 글'])
  })

  it('백업 관리자 기기가 관리자를 넘겨받는다', async () => {
    const t = await withChannel(['a', 'b', 'c'])
    const b = await t.member('b')
    const devOfB = (await t.devices()).find((d) => d.user === b.user)!.dev
    await t.a.run('ws.setBackup', { ws: t.ws, dev: devOfB })
    await t.sync()
    expect((await t.info(t.b)).adminDevice).toBe('backup')
    expect((await t.devices(t.c)).find((d) => d.dev === devOfB)).toMatchObject({ backup: true, admin: false })

    await t.b.run('ws.takeover', { ws: t.ws })
    await t.sync()
    expect(await t.info(t.b)).toMatchObject({ adminDevice: 'admin', role: 'admin' })
    expect((await t.info(t.a)).adminDevice).toBeUndefined()
    // 이제 관리 동작은 넘겨받은 기기에서 한다
    const c = await t.member('c')
    expect(await t.a.code('ws.setRole', { ws: t.ws, user: c.user, role: 'readonly' })).toBe('SYNC-0409')
    await t.b.run('ws.setRole', { ws: t.ws, user: c.user, role: 'readonly' })
    await t.sync()
    expect((await t.info(t.c)).phase).toBe('readonly')
    await t.post(t.a, '예전 관리자도 계속 쓴다')
    await t.sync()
    expect(await t.texts(t.c)).toEqual(['예전 관리자도 계속 쓴다'])
    // 백업 지정을 없앨 수 있다
    await t.b.run('ws.setBackup', { ws: t.ws, dev: (await t.devices(t.b)).find((d) => d.user === c.user)!.dev })
    await t.b.run('ws.setBackup', { ws: t.ws, dev: null })
    await t.sync()
    expect((await t.info(t.c)).adminDevice).toBeUndefined()
  })

  it('꺼져 있던 관리자 기기가 그사이 관리 기록을 더 쓰고 돌아와도 넘겨받기가 남고, 모든 기기의 관리 기록이 같아진다', async () => {
    const t = await withChannel(['a', 'b', 'c'])
    await t.c.run('sync.addPeer', { ws: t.ws, addr: t.b.addr })
    await t.a.run('ws.setBackup', { ws: t.ws, dev: Buffer.from(t.b.actor.device.publicKey).toString('hex') })
    await t.sync()
    await t.a.mgr.shutdown()
    await t.b.run('ws.takeover', { ws: t.ws })
    await t.sync([t.b, t.c])
    const len = t.b.ws(t.ws).members.length

    // 옛 관리자 기기가 혼자 두 번 관리 동작을 했다: 체인이 갈라졌고 진 쪽이 더 길다
    const a2 = t.mk('a', t.a.root)
    // 다시 켜도 기기를 가리키는 관리 기록(백업 지정)이 남아 있다
    expect(a2.ws(t.ws).members.length).toBe(len - 1)
    expect(a2.logger.query({ event: 'sync.store.invalid' })).toEqual([])
    expect((await t.devices(a2)).some((d) => d.backup)).toBe(true)
    const c = await t.member('c')
    await a2.run('ws.setRole', { ws: t.ws, user: c.user, role: 'readonly' })
    await a2.run('ws.setRole', { ws: t.ws, user: c.user, role: 'member' })
    expect(a2.ws(t.ws).members.length).toBe(len + 1)
    await a2.run('sync.addPeer', { ws: t.ws, addr: t.b.addr })
    await t.sync([a2, t.b, t.c])
    for (const n of [a2, t.b, t.c]) {
      expect(n.ws(t.ws).members.length).toBe(len)
      expect((await t.devices(n)).find((d) => d.admin)!.user).toBe((await t.member('b')).user)
    }
    expect((await t.info(a2)).adminDevice).toBeUndefined()
    expect(a2.logger.query({ event: 'member.record.added' }).some((l) => l['replaced'] === 2)).toBe(true)
  })
})

describe('관리자 기기를 오래 못 봄', () => {
  it('관리자 기기와 이어진 시각을 적고, 지난 날 수를 워크스페이스 목록에 준다(관리자 기기에는 없음)', async () => {
    const t = await team()
    const quiet = async (n: typeof t.a) => (await n.run<{ id: string; adminQuietDays?: number }[]>('ws.list')).find((w) => w.id === t.ws)!.adminQuietDays
    expect(t.b.ws(t.ws).meta.adminSeen).toBeGreaterThan(0)
    expect(await quiet(t.b)).toBe(0)
    expect(await quiet(t.a)).toBeUndefined()
    t.clock.advance(15 * 86_400_000)
    expect(await quiet(t.b)).toBe(15)
    // 다시 이어지면 0으로
    t.b.ws(t.ws).noteSeen(t.a.ws(t.ws).members.latest()!.adminDev!)
    expect(await quiet(t.b)).toBe(0)
  })

  it('워크스페이스 나가기: 멤버가 나가면 관리자 기기가 내보내고, 나간 기기는 그 데이터를 지운다. 마지막 사람이 나가면 지우기다', async () => {
    const t = await withChannel()
    await t.post(t.b, '나가기 전의 글')
    await t.sync()
    // 화면 전용 명령이다
    expect(await t.b.code('ws.leave', { ws: t.ws }, 'ai')).toBe('CORE-0011')
    // 관리자 기기의 사용자는 다른 멤버가 있으면 나갈 수 없다
    expect(await t.a.code('ws.leave', { ws: t.ws })).toBe('SYNC-0419')

    const dirB = join(t.b.root, t.ws)
    expect(existsSync(dirB)).toBe(true)
    expect(await t.b.run('ws.leave', { ws: t.ws })).toEqual({ result: 'pending' })
    // 나가기를 요청하면 목록에서 바로 보이지 않는다
    expect((await t.b.run<WorkspaceInfo[]>('ws.list')).map((w) => w.id)).not.toContain(t.ws)
    await t.sync()
    await t.sync()
    expect((await t.a.run<MemberInfo[]>('ws.members', { ws: t.ws })).map((m) => m.name)).toEqual(['a'])
    expect(t.a.logger.query({ event: 'ws.member.left' }).length).toBe(1)
    expect(t.b.mgr.workspaces.has(t.ws)).toBe(false)
    expect(existsSync(dirB)).toBe(false)
    expect(await t.b.code('chat.post', { ws: t.ws, channel: t.ch.id, text: 'x' })).toBeDefined()
    // 쓴 글은 남는다
    expect(await t.texts(t.a)).toEqual(['나가기 전의 글'])

    // 혼자 남은 관리자는 나가면 곧 지우기다
    const dirA = join(t.a.root, t.ws)
    expect(await t.a.run('ws.leave', { ws: t.ws })).toEqual({ result: 'left' })
    expect(t.a.mgr.workspaces.has(t.ws)).toBe(false)
    expect(existsSync(dirA)).toBe(false)
    expect(t.a.logger.query({ event: 'ws.left' }).length).toBe(1)
  })

  it('워크스페이스 나가기: 관리자 기기가 오래 보이지 않으면 그래도 이 기기에서 지운다', async () => {
    const t = await withChannel()
    expect(await t.b.run('ws.leave', { ws: t.ws })).toEqual({ result: 'pending' })
    // 관리자 기기와 연결되지 않은 채로 시간이 지난다
    t.clock.advance(6 * 24 * 3600_000)
    t.b.mgr.tick(t.clock.now())
    expect(t.b.mgr.workspaces.has(t.ws)).toBe(true)
    t.clock.advance(2 * 24 * 3600_000)
    t.b.mgr.tick(t.clock.now())
    await new Promise((r) => setImmediate(r))
    expect(t.b.mgr.workspaces.has(t.ws)).toBe(false)
    expect(existsSync(join(t.b.root, t.ws))).toBe(false)
  })
})
