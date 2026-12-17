// 입력 중·접속 중 알림(비컨): 서명 확인, 다른 기기를 거쳐 전하기, 비공개 채널 밖으로 새지 않기, 시간이 지나면 사라지기.
import { describe, expect, it } from 'vitest'
import type { ChannelInfo, MemberInfo } from '../src/shared/api'
import { MAX_BEACON_BYTES, openBeacon, sealBeacon } from '../src/main/format/beacon'
import { ONLINE_FOR_MS, TYPING_FOR_MS } from '../src/main/sync/beacons'
import type { Session } from '../src/main/sync/session'
import { team, type App } from './app-helpers'
import { actor, codeOf } from './sync-helpers'

const sessionsOf = (n: App) => [...(n.mgr as unknown as { sessions: Set<Session> }).sessions].filter((s) => s.state === 'open')
/** 그 기기가 받은 비컨(풀어서) */
function spy(n: App) {
  const got: ReturnType<typeof openBeacon>[] = []
  const orig = n.mgr.beacon.bind(n.mgr)
  n.mgr.beacon = (s, raw) => {
    got.push(openBeacon(raw, s.ws!.id))
    orig(s, raw)
  }
  return got
}

describe('입력 중·접속 중', () => {
  it('켜져 있는 멤버가 보이고, 직접 잇지 않은 기기의 것도 다른 기기를 거쳐 온다. 꺼지면 90초 뒤에 사라진다', async () => {
    const t = await team(['a', 'b', 'c'], ['에이', '비', '씨'])
    await t.sync()
    // b와 c는 a에만 이어져 있다
    expect(sessionsOf(t.b).length).toBe(1)
    const presence = async (n: App) => Object.fromEntries((await n.run<MemberInfo[]>('ws.members', { ws: t.ws })).map((m) => [m.name, m.presence ?? 'off']))
    for (const n of [t.a, t.b, t.c]) expect(await presence(n)).toEqual({ 에이: 'on', 비: 'on', 씨: 'on' })

    // 자리 비움: b의 컴퓨터를 5분 넘게 쓰지 않았다
    ;(t.b.mgr.beacons as unknown as { d: { idleSeconds?: () => number } }).d.idleSeconds = () => 400
    t.clock.advance(61_000)
    await t.sync()
    expect((await presence(t.c))['비']).toBe('away')
    expect((await presence(t.b))['비']).toBe('away')

    // b를 끈다. 90초가 지나면 a와 c에게서 사라진다
    await t.b.mgr.shutdown()
    t.clock.advance(ONLINE_FOR_MS + 1000)
    await t.sync([t.a, t.c])
    for (const n of [t.a, t.c]) expect(await presence(n)).toEqual({ 에이: 'on', 비: 'off', 씨: 'on' })
  })

  it('회의 중(일정에 따라)을 알리기로 한 멤버는 회의 중으로 보이고, 끝나면 바로 풀린다. 일정 이름은 비컨에 없다', async () => {
    const t = await team(['a', 'b'], ['에이', '비'])
    await t.sync()
    const meetingOf = async (n: App) => Object.fromEntries((await n.run<MemberInfo[]>('ws.members', { ws: t.ws })).map((m) => [m.name, m.meeting === true]))
    expect(await meetingOf(t.a)).toEqual({ 에이: false, 비: false })
    const got = spy(t.a)
    let busy = true
    ;(t.b.mgr.beacons as unknown as { d: { meeting?: () => boolean } }).d.meeting = () => busy
    // 회의 중이 되면 다음 틱에 바로 알린다(1분을 기다리지 않는다)
    t.b.mgr.beacons.refresh()
    t.clock.advance(1100)
    await t.sync()
    expect(await meetingOf(t.a)).toEqual({ 에이: false, 비: true })
    expect(await meetingOf(t.b)).toEqual({ 에이: false, 비: true })
    const mine = got.filter((b) => b.k === 'on' && b.meeting)
    expect(mine.length).toBeGreaterThan(0)
    expect(Object.keys(mine[0]).sort()).toEqual(['at', 'away', 'channel', 'dev', 'hash', 'k', 'meeting', 'priv', 'ws'])
    busy = false
    t.b.mgr.beacons.refresh()
    t.clock.advance(1100)
    await t.sync()
    expect(await meetingOf(t.a)).toEqual({ 에이: false, 비: false })
    // 입력 중 비컨에는 회의 중을 붙이지 못한다
    const d = actor('d')
    const ws = new Uint8Array(16)
    const raw = sealBeacon(d.device, { ws, dev: d.device.publicKey, k: 'ty', at: 1, channel: new Uint8Array(16), meeting: true }).raw
    expect(codeOf(() => openBeacon(raw, ws))).toBe('SYNC-0118')
  })

  it('입력 중은 같은 채널을 보는 사람에게 보이고 6초 뒤에 사라진다. 비공개 채널의 것은 채널 밖의 기기에 가지 않는다', async () => {
    const t = await team(['a', 'b', 'c'], ['에이', '비', '씨'])
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    await t.sync()
    const typing = (n: App, channel: string) => n.run<string[]>('chat.typingUsers', { ws: t.ws, channel })
    const gotC = spy(t.c)

    await t.b.run('chat.typing', { ws: t.ws, channel: ch.id })
    await t.sync()
    expect(await typing(t.a, ch.id)).toEqual(['비'])
    expect(await typing(t.c, ch.id)).toEqual(['비']) // a를 거쳐 왔다
    expect(await typing(t.b, ch.id)).toEqual([]) // 나는 빼고
    // 3초 안에 다시 알려도 한 번만 보낸다
    await t.b.run('chat.typing', { ws: t.ws, channel: ch.id })
    await t.sync()
    expect(gotC.filter((b) => b.k === 'ty')).toHaveLength(1)
    // 글을 올리면 그 사람의 입력 중이 바로 사라진다
    await t.b.run('chat.post', { ws: t.ws, channel: ch.id, text: '다 썼습니다' })
    await t.sync()
    expect(await typing(t.c, ch.id)).toEqual([])
    // 글을 올린 바로 뒤에 다음 글을 쓰기 시작해도 3초를 기다리지 않고 다시 보인다
    t.clock.advance(1)
    await t.b.run('chat.typing', { ws: t.ws, channel: ch.id })
    await t.sync()
    expect(await typing(t.c, ch.id)).toEqual(['비'])
    t.clock.advance(TYPING_FOR_MS + 1000)
    await t.sync()
    expect(await typing(t.c, ch.id)).toEqual([])

    // a와 b만 든 비공개 채널: c는 비컨을 받지도 않는다
    const users = await t.a.run<MemberInfo[]>('ws.members', { ws: t.ws })
    const priv = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '기획', private: true, members: [users.find((u) => u.name === '비')!.user] })
    await t.sync()
    await t.b.run('chat.typing', { ws: t.ws, channel: priv.id })
    await t.sync()
    expect(await typing(t.a, priv.id)).toEqual(['비'])
    expect(gotC.filter((b) => b.k === 'ty')).toHaveLength(2)
    expect(await t.c.code('chat.typingUsers', { ws: t.ws, channel: priv.id })).toBe('CHAT-0001')
    // AI는 쓰지 않는다
    expect(await t.a.code('chat.typing', { ws: t.ws, channel: ch.id }, 'ai')).toBe('CORE-0011')
  })

  it('SYNC-0118 서명이 틀리거나, 멤버가 아니거나, 시각이 멀거나, 다른 워크스페이스의 것이거나, 너무 많이 오면 버린다', async () => {
    const t = await team(['a', 'b'], ['에이', '비'])
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    await t.sync()
    const s = sessionsOf(t.a)[0]
    const ws = t.a.ws(t.ws)
    const reasons = () => t.a.logger.query({ code: 'SYNC-0118' }).map((l) => l['reason']).reverse()
    const now = t.clock.now()
    const chId = Buffer.from(ch.id, 'hex')

    // 멤버가 아닌 기기가 스스로 서명한 것
    const stranger = actor('x')
    t.a.mgr.beacon(s, sealBeacon(stranger.device, { ws: ws.id, dev: stranger.device.publicKey, k: 'ty', channel: chId, at: now }).raw)
    // b의 키를 적었지만 다른 기기가 서명한 것
    t.a.mgr.beacon(s, sealBeacon(stranger.device, { ws: ws.id, dev: t.b.actor.device.publicKey, k: 'ty', channel: chId, at: now }).raw)
    // b가 서명했지만 시각이 1분 전
    t.a.mgr.beacon(s, sealBeacon(t.b.actor.device, { ws: ws.id, dev: t.b.actor.device.publicKey, k: 'on', at: now - 60_000 }).raw)
    // 다른 워크스페이스
    t.a.mgr.beacon(s, sealBeacon(t.b.actor.device, { ws: new Uint8Array(16), dev: t.b.actor.device.publicKey, k: 'on', at: now }).raw)
    // 모양이 틀림
    t.a.mgr.beacon(s, new Uint8Array(MAX_BEACON_BYTES + 1))
    expect(reasons()).toEqual(['member', 'sig', 'time', 'ws', 'size'])
    expect(await t.a.run<string[]>('chat.typingUsers', { ws: t.ws, channel: ch.id })).toEqual([])

    // 한 연결에서 10초에 40개를 넘으면 버리고, 한 번만 남긴다
    const deliver = (raw: Uint8Array) => (s as unknown as { onMessage(m: unknown): void }).onMessage({ t: 'eph', r: raw })
    for (let i = 0; i < 45; i++) deliver(sealBeacon(t.b.actor.device, { ws: ws.id, dev: t.b.actor.device.publicKey, k: 'on', at: now + i }).raw)
    expect(reasons().filter((r) => r === 'rate')).toHaveLength(1)

    // 형식: 입력 중에는 채널이 있어야 하고, 모르는 종류는 받지 않는다
    expect(codeOf(() => openBeacon(sealBeacon(t.b.actor.device, { ws: ws.id, dev: t.b.actor.device.publicKey, k: 'ty', at: now }).raw, ws.id))).toBe('SYNC-0118')
    expect(codeOf(() => openBeacon(sealBeacon(t.b.actor.device, { ws: ws.id, dev: t.b.actor.device.publicKey, k: 'zz' as 'on', at: now }).raw, ws.id))).toBe('SYNC-0118')
  })
})
