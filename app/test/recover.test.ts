// 관리자 넘겨주기와 관리자 복구(복구 담당 3명 가운데 2명의 승인으로 새 관리자 기기를 정한다). 명령으로 부른다.
import { describe, expect, it } from 'vitest'
import type { MemberInfo, WorkspaceInfo, WsDevice, WsRecovery } from '../src/shared/api'
import { makeChange, readChange } from '../src/main/format/change'
import { recoverDoc, recoverInput } from '../src/main/format/members'
import { team, type App } from './app-helpers'
import { codeOf, id16, seed } from './sync-helpers'

const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))

/** a가 관리자, b·c·d가 복구 담당, e는 보통 멤버. 모두 b에도 연결해 두어 a가 꺼져도 서로 닿는다 */
async function crew(names = ['a', 'b', 'c', 'd', 'e']) {
  const t = await team(names)
  const [, b, ...rest] = t.apps
  for (const n of rest) await n.run('sync.addPeer', { ws: t.ws, addr: b.addr })
  await t.sync()
  const members = (n: App = t.a) => n.run<MemberInfo[]>('ws.members', { ws: t.ws })
  const user = async (name: string) => (await members()).find((m) => m.name === name)!.user
  const devices = (n: App = t.a) => n.run<WsDevice[]>('ws.devices', { ws: t.ws })
  const devOf = (n: App) => Buffer.from(n.actor.device.publicKey).toString('hex')
  const info = async (n: App) => (await n.run<WorkspaceInfo[]>('ws.list')).find((w) => w.id === t.ws)!
  const view = (n: App) => n.run<WsRecovery>('ws.recovery', { ws: t.ws })
  const adminOf = async (n: App) => (await devices(n)).find((d) => d.admin)!.dev
  const [d, e] = [t.apps[3], t.apps[4]]
  return { ...t, d, e, members, user, devices, devOf, info, view, adminOf }
}

/** 복구 담당을 b·c·d로 정한다 */
async function withRecovery(names?: string[]) {
  const t = await crew(names)
  await t.a.run('ws.setRecovery', { ws: t.ws, users: [await t.user('b'), await t.user('c'), await t.user('d')] })
  await t.sync()
  return t
}

describe('관리자 넘겨주기', () => {
  it('SYNC-0410 관리자 역할인 멤버의 기기로만 넘길 수 있고, 넘긴 뒤에는 받은 기기가 관리한다', async () => {
    const t = await crew(['a', 'b', 'c'])
    const devB = t.devOf(t.b)
    // 보통 멤버의 기기, 이미 관리자 기기인 기기, 없는 기기
    expect(await t.a.code('ws.transfer', { ws: t.ws, dev: devB })).toBe('SYNC-0410')
    expect(await t.a.code('ws.transfer', { ws: t.ws, dev: t.devOf(t.a) })).toBe('SYNC-0410')
    expect(await t.a.code('ws.transfer', { ws: t.ws, dev: 'f'.repeat(64) })).toBe('SYNC-0410')
    expect(t.a.logger.query({ event: 'member.record.added' }).some((l) => l['k'] === 'transfer')).toBe(false)
    // 관리자 기기가 아니면 넘길 수 없다. 화면 전용 명령이다
    expect(await t.b.code('ws.transfer', { ws: t.ws, dev: devB })).toBe('SYNC-0409')
    expect(await t.a.code('ws.transfer', { ws: t.ws, dev: devB }, 'ai')).toBe('CORE-0011')

    await t.a.run('ws.setRole', { ws: t.ws, user: await t.user('b'), role: 'admin' })
    await t.a.run('ws.transfer', { ws: t.ws, dev: devB })
    await t.sync()
    expect(await t.info(t.b)).toMatchObject({ adminDevice: 'admin', role: 'admin' })
    expect(await t.info(t.a)).toMatchObject({ role: 'admin' })
    expect((await t.info(t.a)).adminDevice).toBeUndefined()
    for (const n of [t.a, t.b, t.c]) expect(await t.adminOf(n)).toBe(devB)
    // 이제 관리 동작은 받은 기기에서 한다
    const c = await t.user('c')
    expect(await t.a.code('ws.setRole', { ws: t.ws, user: c, role: 'readonly' })).toBe('SYNC-0409')
    await t.b.run('ws.setRole', { ws: t.ws, user: c, role: 'readonly' })
    await t.sync()
    expect((await t.info(t.c)).phase).toBe('readonly')
    // 되돌려 넘길 수 있다
    await t.b.run('ws.transfer', { ws: t.ws, dev: t.devOf(t.a) })
    await t.sync()
    expect((await t.info(t.a)).adminDevice).toBe('admin')
  })
})

describe('복구 담당', () => {
  it('SYNC-0410 SYNC-0409 CORE-0002 관리자 기기에서 서로 다른 멤버 3명을 정한다', async () => {
    const t = await crew(['a', 'b', 'c', 'd'])
    const [b, c, d] = [await t.user('b'), await t.user('c'), await t.user('d')]
    expect(await t.view(t.a)).toEqual({ users: [], usable: 0, need: 2, me: false, requests: [] })
    expect(await t.a.code('ws.setRecovery', { ws: t.ws, users: [b, c] })).toBe('CORE-0002')
    expect(await t.a.code('ws.setRecovery', { ws: t.ws, users: [b, c, c] })).toBe('SYNC-0410')
    expect(await t.a.code('ws.setRecovery', { ws: t.ws, users: [b, c, 'f'.repeat(16)] })).toBe('SYNC-0410')
    expect(await t.b.code('ws.setRecovery', { ws: t.ws, users: [b, c, d] })).toBe('SYNC-0409')
    expect(await t.a.code('ws.setRecovery', { ws: t.ws, users: [b, c, d] }, 'ai')).toBe('CORE-0011')
    expect(await t.a.code('ws.recovery', { ws: t.ws }, 'ai')).toBe('CORE-0011')

    await t.a.run('ws.setRecovery', { ws: t.ws, users: [b, c, d] })
    await t.sync()
    for (const n of [t.a, t.b, t.c, t.d]) expect((await t.view(n)).users.sort()).toEqual([b, c, d].sort())
    expect((await t.view(t.a)).me).toBe(false)
    expect((await t.view(t.b)).me).toBe(true)
    // 관리자 자신도 담당이 될 수 있고, 다시 정하면 바뀐다
    await t.a.run('ws.setRecovery', { ws: t.ws, users: [await t.user('a'), b, c] })
    await t.sync()
    expect((await t.view(t.d)).me).toBe(false)
    expect((await t.view(t.a)).me).toBe(true)
  })

  it('SYNC-0411 복구 담당이 없거나 2명이 안 되면 요청할 수 없고, 관리자 기기는 요청할 수 없다', async () => {
    const t = await crew(['a', 'b', 'c', 'd'])
    expect(await t.b.code('ws.requestRecover', { ws: t.ws })).toBe('SYNC-0411')
    const [b, c, d] = [await t.user('b'), await t.user('c'), await t.user('d')]
    await t.a.run('ws.setRecovery', { ws: t.ws, users: [b, c, d] })
    await t.sync()
    expect(await t.a.code('ws.requestRecover', { ws: t.ws })).toBe('SYNC-0411')
    expect(await t.b.code('ws.requestRecover', { ws: t.ws }, 'ai')).toBe('CORE-0011')
    // 담당 한 명이 나가도 2명이 남으면 된다. 2명이 나가면 안 된다
    await t.a.run('ws.removeMember', { ws: t.ws, user: d })
    await t.sync()
    expect(await t.view(t.b)).toMatchObject({ usable: 2, me: true })
    await t.a.run('ws.removeMember', { ws: t.ws, user: c })
    await t.sync()
    expect((await t.view(t.b)).usable).toBe(1)
    expect(await t.b.code('ws.requestRecover', { ws: t.ws })).toBe('SYNC-0411')
    expect(t.b.logger.query({ event: 'ws.recover.requested' })).toEqual([])
  })
})

describe('관리자 복구', () => {
  it('SYNC-0409 관리자 기기를 잃어도, 복구 담당 2명이 승인하면 요청한 기기가 관리자 기기가 된다', async () => {
    const t = await withRecovery()
    await t.a.mgr.shutdown() // 관리자 기기를 잃었다
    const rest = [t.b, t.c, t.d, t.e]
    const devE = t.devOf(t.e)

    await t.e.run('ws.requestRecover', { ws: t.ws })
    await t.sync(rest)
    expect(await t.view(t.e)).toMatchObject({ me: false, mine: { approvals: 0, stale: false }, requests: [] })
    const seen = await t.view(t.b)
    expect(seen.requests).toEqual([{ dev: devE, user: await t.user('e'), name: 'e', at: expect.any(Number), approvals: 0, approved: false }])
    expect((await t.info(t.b)).recoverRequests).toBe(1)
    expect((await t.info(t.e)).recoverRequests).toBe(0)
    expect(t.b.changed.includes(t.ws)).toBe(true) // 화면에 알린다

    // 요청한 본인과 담당이 아닌 멤버는 승인할 수 없다
    expect(await t.e.code('ws.approveRecover', { ws: t.ws, dev: devE })).toBe('SYNC-0409')
    expect(await t.b.code('ws.approveRecover', { ws: t.ws, dev: devE }, 'ai')).toBe('CORE-0011')

    await t.b.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.sync(rest)
    expect((await t.view(t.e)).mine).toEqual({ approvals: 1, stale: false })
    expect((await t.view(t.b)).requests[0]).toMatchObject({ approvals: 1, approved: true })
    expect((await t.view(t.c)).requests[0]).toMatchObject({ approvals: 1, approved: false })
    expect((await t.info(t.b)).recoverRequests).toBe(0)
    expect((await t.info(t.c)).recoverRequests).toBe(1)
    // 같은 담당이 두 번 승인해도 한 번으로 센다
    await t.b.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.sync(rest)
    expect((await t.view(t.e)).mine).toEqual({ approvals: 1, stale: false })
    expect((await t.info(t.e)).adminDevice).toBeUndefined()

    await t.c.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.sync(rest)
    expect(await t.info(t.e)).toMatchObject({ adminDevice: 'admin', role: 'admin', phase: 'active' })
    for (const n of rest) {
      expect(await t.adminOf(n)).toBe(devE)
      expect(await t.view(n)).toMatchObject({ requests: [] })
      expect((await t.info(n)).recoverRequests).toBe(0)
    }
    expect((await t.view(t.e)).mine).toBeUndefined()
    expect(t.e.logger.query({ event: 'ws.recover.done' }).length).toBe(1)
    expect(t.e.logger.query({ event: 'member.record.added' }).filter((l) => l['k'] === 'recover').length).toBe(1)
    // 끝난 요청은 다시 승인할 수 없다
    expect(await t.d.code('ws.approveRecover', { ws: t.ws, dev: devE })).toBe('SYNC-0412')

    // 새 관리자 기기가 관리한다. 복구 담당 지정은 그대로다
    await t.e.run('ws.setRole', { ws: t.ws, user: await t.user('d'), role: 'readonly' })
    await t.sync(rest)
    expect((await t.info(t.d)).phase).toBe('readonly')
    expect((await t.view(t.b)).users.length).toBe(3)

    // 옛 관리자 기기가 돌아오면 관리 기록을 받아 관리자 기기가 아니게 된다. 글은 계속 쓴다
    const a2 = t.mk('a', t.a.root)
    await a2.run('sync.addPeer', { ws: t.ws, addr: t.b.addr })
    await t.sync([...rest, a2])
    expect(await t.info(a2)).toMatchObject({ role: 'admin', phase: 'active' })
    expect((await t.info(a2)).adminDevice).toBeUndefined()
    expect(await a2.code('ws.setRole', { ws: t.ws, user: await t.user('c'), role: 'readonly' })).toBe('SYNC-0409')
    await a2.run('wsnote.create', { ws: t.ws, title: '복구 뒤' })

    // 로그에 이름이 없다
    const logs = JSON.stringify([t.b, t.c, t.e].flatMap((n) => n.logger.query({})))
    expect(logs).not.toContain('팀')
    expect(t.b.logger.query({ event: 'ws.recover.approved' }).length).toBe(2)
  })

  it('SYNC-0412 복구 담당이 요청하면 요청이 승인 하나다. 요청은 거둘 수 있고, 거둔 요청은 승인할 수 없다', async () => {
    const t = await withRecovery()
    const devB = t.devOf(t.b)
    expect(await t.b.code('ws.cancelRecover', { ws: t.ws })).toBe('SYNC-0412')
    expect(await t.c.code('ws.approveRecover', { ws: t.ws, dev: devB })).toBe('SYNC-0412')

    await t.b.run('ws.requestRecover', { ws: t.ws })
    await t.sync()
    expect((await t.view(t.b)).mine).toEqual({ approvals: 1, stale: false })
    expect((await t.view(t.c)).requests).toMatchObject([{ dev: devB, name: 'b', approvals: 1, approved: false }])
    // 살아 있는 관리자 기기도 요청을 본다(담당이 아니므로 승인은 못 한다)
    expect((await t.view(t.a)).requests.length).toBe(1)
    expect((await t.info(t.a)).recoverRequests).toBe(0)
    expect(await t.a.code('ws.approveRecover', { ws: t.ws, dev: devB })).toBe('SYNC-0409')

    await t.b.run('ws.cancelRecover', { ws: t.ws })
    await t.sync()
    expect((await t.view(t.b)).mine).toBeUndefined()
    expect((await t.view(t.c)).requests).toEqual([])
    expect(await t.c.code('ws.approveRecover', { ws: t.ws, dev: devB })).toBe('SYNC-0412')
    expect((await t.info(t.b)).adminDevice).toBeUndefined()

    // 다시 요청하면 전의 승인이 아니라 새 요청에 승인을 받는다
    await t.b.run('ws.requestRecover', { ws: t.ws })
    await t.sync()
    await t.d.run('ws.approveRecover', { ws: t.ws, dev: devB })
    await t.sync()
    for (const n of t.apps) expect(await t.adminOf(n)).toBe(devB)
    expect((await t.info(t.a)).adminDevice).toBeUndefined()
  })

  it('SYNC-0412 요청한 뒤에 관리 기록이 바뀌면 요청과 승인이 효력을 잃는다. 다시 요청해 복구한다', async () => {
    const t = await withRecovery()
    const devE = t.devOf(t.e)
    await t.e.run('ws.requestRecover', { ws: t.ws })
    await t.sync()
    await t.b.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.sync()
    expect((await t.view(t.e)).mine).toEqual({ approvals: 1, stale: false })

    // 살아 있던 관리자 기기가 관리 동작을 했다
    await t.a.run('ws.setBackup', { ws: t.ws, dev: t.devOf(t.d) })
    await t.sync()
    expect((await t.view(t.e)).mine).toEqual({ approvals: 0, stale: true })
    expect((await t.view(t.c)).requests).toEqual([])
    expect(await t.c.code('ws.approveRecover', { ws: t.ws, dev: devE })).toBe('SYNC-0412')
    expect((await t.info(t.e)).adminDevice).toBeUndefined()

    await t.e.run('ws.requestRecover', { ws: t.ws })
    await t.sync()
    expect((await t.view(t.e)).mine).toEqual({ approvals: 0, stale: false }) // 전의 승인은 세지 않는다
    await t.b.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.c.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.sync()
    for (const n of t.apps) expect(await t.adminOf(n)).toBe(devE)
    // 넘겨받은 뒤에는 백업 관리자 지정이 없어진다
    expect((await t.devices(t.e)).some((d) => d.backup)).toBe(false)
  })

  it('관리자 기기가 같은 위치에 다른 관리 기록을 썼어도 복구가 남고, 밀려난 기록은 모든 기기에서 사라진다', async () => {
    const t = await withRecovery()
    const devE = t.devOf(t.e)
    const rest = [t.b, t.c, t.d, t.e]
    await t.a.mgr.shutdown()
    await t.e.run('ws.requestRecover', { ws: t.ws })
    await t.sync(rest)
    await t.b.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.c.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.sync(rest)
    expect((await t.info(t.e)).adminDevice).toBe('admin')
    const len = t.e.ws(t.ws).members.length

    // 꺼져 있던 관리자 기기가 혼자 관리 동작을 하고 돌아온다
    const a2 = t.mk('a', t.a.root)
    await a2.run('ws.setRole', { ws: t.ws, user: await t.user('c'), role: 'readonly' })
    await a2.run('ws.setRole', { ws: t.ws, user: await t.user('d'), role: 'readonly' })
    expect(a2.ws(t.ws).members.length).toBe(len + 1)
    await a2.run('sync.addPeer', { ws: t.ws, addr: t.b.addr })
    await t.sync([...rest, a2])
    for (const n of [...rest, a2]) {
      expect(n.ws(t.ws).members.length).toBe(len)
      expect(await t.adminOf(n)).toBe(devE)
    }
    expect((await t.info(t.c)).phase).toBe('active')
    expect((await t.info(a2)).adminDevice).toBeUndefined()
  })

  it('SYNC-0413 서명이 맞지 않는 승인과 복구 담당이 아닌 기기의 승인은 세지 않는다', async () => {
    const t = await withRecovery()
    const devE = t.devOf(t.e)
    await t.e.run('ws.requestRecover', { ws: t.ws })
    await t.sync()
    const ws = t.b.ws(t.ws)
    const doc = recoverDoc(ws.id)
    const seq = ws.members.length + 1
    const prev = ws.members.hashAt(seq - 1)!
    // 복구 담당의 기기가 엉뚱한 것에 서명했다(다른 기기를 가리키는 서명)
    const wrong = t.b.actor.device.sign(recoverInput(ws.id, seq, prev, t.c.actor.device.publicKey))
    ws.write(doc, { k: 'rca', dev: fromHex(devE), seq, prev, sig: wrong, at: 1 })
    // 담당이 아닌 관리자 기기가 올바르게 서명했다
    const wsA = t.a.ws(t.ws)
    wsA.write(doc, { k: 'rca', dev: fromHex(devE), seq, prev, sig: t.a.actor.device.sign(recoverInput(ws.id, seq, prev, fromHex(devE))), at: 1 })
    // 복구 문서가 아닌 곳에 쓴 승인
    t.c.ws(t.ws).write(id16('다른 문서'), { k: 'rca', dev: fromHex(devE), seq, prev, sig: t.c.actor.device.sign(recoverInput(ws.id, seq, prev, fromHex(devE))), at: 1 })
    await t.sync()
    expect((await t.view(t.e)).mine).toEqual({ approvals: 0, stale: false })
    expect((await t.info(t.e)).adminDevice).toBeUndefined()
    for (const n of [t.b, t.e]) {
      const ignored = n.logger.query({ event: 'ws.recover.ignored' })
      expect(ignored.length).toBe(1)
      expect(ignored[0]).toMatchObject({ code: 'SYNC-0413', dev: t.devOf(t.b).slice(0, 16) })
    }
    // 올바른 승인 하나로는 모자라고, 둘이면 된다
    await t.b.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.sync()
    expect((await t.view(t.e)).mine).toEqual({ approvals: 1, stale: false })
    await t.d.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.sync()
    expect((await t.info(t.e)).adminDevice).toBe('admin')
  })

  it('SYNC-0407 읽기 전용 멤버는 요청하거나 승인할 수 없고, 내보낸 담당의 승인은 세지 않는다', async () => {
    const t = await withRecovery()
    const devE = t.devOf(t.e)
    await t.e.run('ws.requestRecover', { ws: t.ws })
    await t.sync()
    await t.d.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.sync()
    expect((await t.view(t.e)).mine?.approvals).toBe(1)
    // 승인한 담당을 내보낸다. 관리 기록이 바뀌었으므로 요청도 다시 해야 한다
    await t.a.run('ws.removeMember', { ws: t.ws, user: await t.user('d') })
    await t.a.run('ws.setRole', { ws: t.ws, user: await t.user('c'), role: 'readonly' })
    await t.sync()
    expect(await t.view(t.e)).toMatchObject({ usable: 2, mine: { approvals: 0, stale: true } })
    await t.e.run('ws.requestRecover', { ws: t.ws })
    await t.sync()
    expect(await t.d.code('ws.approveRecover', { ws: t.ws, dev: devE })).toBe('SYNC-0409')
    expect(await t.c.code('ws.approveRecover', { ws: t.ws, dev: devE })).toBe('SYNC-0407')
    expect(await t.c.code('ws.requestRecover', { ws: t.ws })).toBe('SYNC-0407')
    await t.b.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.sync()
    expect((await t.view(t.e)).mine).toEqual({ approvals: 1, stale: false })
    expect((await t.info(t.e)).adminDevice).toBeUndefined()
  })

  it('요청한 기기를 껐다 켜도 요청과 승인이 남아 있고, 꺼져 있는 동안 모인 승인으로 켜자마자 복구된다', async () => {
    const t = await withRecovery()
    const devE = t.devOf(t.e)
    await t.a.mgr.shutdown()
    await t.e.run('ws.requestRecover', { ws: t.ws })
    await t.sync([t.b, t.c, t.d, t.e])
    await t.b.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.sync([t.b, t.c, t.d, t.e])
    await t.e.mgr.shutdown()

    const e2 = t.mk('e', t.e.root)
    expect((await e2.run<WsRecovery>('ws.recovery', { ws: t.ws })).mine).toEqual({ approvals: 1, stale: false })
    await e2.mgr.shutdown()
    // 꺼져 있는 동안 두 번째 승인이 났다
    await t.c.run('ws.approveRecover', { ws: t.ws, dev: devE })
    await t.sync([t.b, t.c, t.d])
    const e3 = t.mk('e', t.e.root)
    await e3.run('sync.addPeer', { ws: t.ws, addr: t.b.addr })
    await t.sync([t.b, t.c, t.d, e3])
    expect(await t.info(e3)).toMatchObject({ adminDevice: 'admin', role: 'admin' })
    for (const n of [t.b, t.c, t.d]) expect(await t.adminOf(n)).toBe(devE)
  })
})

describe('복구 요청과 승인의 형식', () => {
  const signer = { publicKey: seed('pub'), sign: () => new Uint8Array(64) }
  const base = { ws: id16('ws'), doc: id16('doc'), seq: 1, prev: null, m: 1, clock: 1 }
  const raw = (payload: unknown) => makeChange(signer, { ...base, payload: payload as never }).raw

  it('SYNC-0111 모양이 맞지 않는 요청과 승인은 읽지 않는다', () => {
    const prev = seed('prev')
    const dev = seed('dev')
    const sig = new Uint8Array(64)
    expect(readChange(raw({ k: 'rcv', seq: 2, prev, at: 1 })).change.payload).toEqual({ k: 'rcv', seq: 2, prev, at: 1 })
    expect(readChange(raw({ k: 'rcv', seq: 2, prev, at: 1, off: true })).change.payload).toEqual({ k: 'rcv', seq: 2, prev, at: 1, off: true })
    expect(readChange(raw({ k: 'rca', dev, seq: 2, prev, sig, at: 1 })).change.payload).toEqual({ k: 'rca', dev, seq: 2, prev, sig, at: 1 })
    for (const bad of [
      { k: 'rcv', seq: 1, prev, at: 1 }, // 만들기 기록의 자리는 요청할 수 없다
      { k: 'rcv', seq: 2, prev: prev.subarray(0, 16), at: 1 },
      { k: 'rcv', seq: 2, prev, at: 1, off: false },
      { k: 'rcv', seq: 2, prev },
      { k: 'rca', dev: dev.subarray(0, 16), seq: 2, prev, sig, at: 1 },
      { k: 'rca', dev, seq: 2, prev, sig: sig.subarray(0, 32), at: 1 },
      { k: 'rca', dev, seq: 0, prev, sig, at: 1 },
      { k: 'rca', dev, seq: 2, sig, at: 1 },
    ])
      expect(codeOf(() => readChange(raw(bad)))).toBe('SYNC-0111')
  })
})
