// 예약(agent/schedules.ts): 정한 때에 에이전트에게 맡긴다. 시간·일정 알림·채널 글, 조심 실행, 잠근 저장
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentRun, AgentSchedule } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import type { AiConfigFile } from '../src/main/ai/config'
import { AgentSchedules, CATCHUP_MS, CHAT_COOLDOWN_MS, dueAt, EVERY_LATE_MS, everyDue, everyNext, MAX_SCHEDULES, monthMoment, nextAt, registerSchedules, type ScheduleStart } from '../src/main/agent/schedules'
import { CommandRegistry } from '../src/main/core/commands'
import { JsonFile } from '../src/main/core/store'
import { makeLogger, tmp } from './helpers'

const secrets = (available = true) => ({
  available: () => available,
  encrypt: (text: string) => 'S' + Buffer.from(text).toString('base64'),
  decrypt: (b64: string) => {
    if (!b64.startsWith('S')) throw new Error('not sealed')
    return Buffer.from(b64.slice(1), 'base64').toString()
  },
})

const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi).getTime()
const WS = 'a'.repeat(64)
const CH = 'c'.repeat(32)

function setup(o: { fail?: () => Error | undefined; allowed?: boolean } = {}) {
  const dir = tmp()
  const logs = join(dir, 'logs')
  const logger = makeLogger(logs)
  let now = at(2026, 12, 15, 8, 0) // 화요일
  const started: { s: AgentSchedule; x: ScheduleStart }[] = []
  let fired = 0
  const projects = new Set(['default', 'abcdef012345'])
  const file = () => new JsonFile<AiConfigFile>(join(dir, 'agent-schedules.json'), () => ({ v: 1 }), logger.module('agent'))
  const make = () =>
    new AgentSchedules({
      file: file(),
      secrets: secrets(),
      log: logger.module('agent'),
      now: () => now,
      changed: () => fired++,
      projectOk: (id) => projects.has(id),
      aiAllowed: () => o.allowed ?? true,
      start: (s, x) => {
        const e = o.fail?.()
        if (e) throw e
        started.push({ s, x })
        return { id: String(started.length).padStart(12, '0'), thread: 'beefbeefbeef', state: 'running' } as AgentRun
      },
    })
  const logText = () => readdirSync(logs).map((f) => readFileSync(join(logs, f), 'utf8')).join('')
  return { schedules: make(), make, file, started, projects, logger, logText, set: (t: number) => (now = t), fired: () => fired }
}

describe('예약한 때 계산', () => {
  it('가장 최근에 지난 때와 다음 때(요일을 고르면 그 요일만)', () => {
    const now = at(2026, 12, 15, 8, 0) // 화
    expect(dueAt({ at: '07:30', days: [] }, now)).toBe(at(2026, 12, 15, 7, 30))
    expect(dueAt({ at: '09:00', days: [] }, now)).toBe(at(2026, 12, 14, 9, 0))
    expect(dueAt({ at: '09:00', days: [5] }, now)).toBe(at(2026, 12, 11, 9, 0)) // 지난 금요일
    expect(nextAt({ at: '09:00', days: [] }, now)).toBe(at(2026, 12, 15, 9, 0))
    expect(nextAt({ at: '07:00', days: [1, 3] }, now)).toBe(at(2026, 12, 16, 7, 0)) // 수요일
  })
})

describe('간격 예약한 때 계산', () => {
  it('0시부터 간격마다, 시간대를 정하면 그 안에서(끝 포함), 고른 요일만', () => {
    const now = at(2026, 12, 15, 8, 47) // 화
    expect(everyDue({ kind: 'every', minutes: 30, days: [] }, now)).toBe(at(2026, 12, 15, 8, 30))
    expect(everyNext({ kind: 'every', minutes: 30, days: [] }, now)).toBe(at(2026, 12, 15, 9, 0))
    expect(everyNext({ kind: 'every', minutes: 120, days: [] }, now)).toBe(at(2026, 12, 15, 10, 0))
    const w = { kind: 'every' as const, minutes: 60, from: '09:15', to: '18:15', days: [1, 2, 3, 4, 5] }
    // 시간대 앞: 지난 차례는 어제(월) 끝, 다음은 오늘 9:15
    expect(everyDue(w, now)).toBe(at(2026, 12, 14, 18, 15))
    expect(everyNext(w, now)).toBe(at(2026, 12, 15, 9, 15))
    expect(everyNext(w, at(2026, 12, 15, 17, 20))).toBe(at(2026, 12, 15, 18, 15)) // 끝도 돈다
    // 금요일 끝 뒤 → 다음은 월요일
    expect(everyNext(w, at(2026, 12, 18, 18, 16))).toBe(at(2026, 12, 21, 9, 15))
    expect(everyDue(w, at(2026, 12, 19, 12, 0))).toBe(at(2026, 12, 18, 18, 15))
  })
})

describe('매달 예약한 때 계산', () => {
  it('며칠: 그달에 없는 날은 마지막 날, -1은 마지막 날, 평일만이면 주말에서 앞 금요일로', () => {
    expect(monthMoment({ day: 15 }, 2026, 11, 9, 0)).toBe(at(2026, 12, 15, 9, 0))
    expect(monthMoment({ day: 31 }, 2027, 1, 9, 0)).toBe(at(2027, 2, 28, 9, 0)) // 2월에는 28일
    expect(monthMoment({ day: -1 }, 2028, 1, 9, 0)).toBe(at(2028, 2, 29, 9, 0)) // 윤년
    // 2027-01-31은 일요일: 평일만이면 1월 29일 금요일
    expect(monthMoment({ day: -1, workday: true }, 2027, 0, 18, 0)).toBe(at(2027, 1, 29, 18, 0))
    expect(monthMoment({ day: 1, workday: true }, 2026, 10, 9, 0)).toBe(at(2026, 10, 30, 9, 0)) // 11/1 일 → 10/30 금
  })
  it('몇째 주 무슨 요일, 마지막 주', () => {
    expect(monthMoment({ week: 1, weekday: 1 }, 2026, 11, 9, 0)).toBe(at(2026, 12, 7, 9, 0)) // 12월 첫째 월요일
    expect(monthMoment({ week: 3, weekday: 5 }, 2026, 11, 9, 0)).toBe(at(2026, 12, 18, 9, 0))
    expect(monthMoment({ week: -1, weekday: 5 }, 2026, 11, 9, 0)).toBe(at(2026, 12, 25, 9, 0)) // 마지막 금요일
    expect(monthMoment({ week: -1, weekday: 4 }, 2026, 11, 9, 0)).toBe(at(2026, 12, 31, 9, 0))
  })
  it('지난 때와 다음 때: 이번 달 그날이 지났으면 다음 달, 해를 넘겨도', () => {
    const now = at(2026, 12, 15, 8, 0)
    expect(nextAt({ at: '09:00', days: [], month: { day: 15 } }, now)).toBe(at(2026, 12, 15, 9, 0))
    expect(nextAt({ at: '09:00', days: [], month: { day: 1 } }, now)).toBe(at(2027, 1, 1, 9, 0))
    expect(dueAt({ at: '09:00', days: [], month: { day: 1 } }, now)).toBe(at(2026, 12, 1, 9, 0))
    expect(dueAt({ at: '09:00', days: [], month: { day: 20 } }, now)).toBe(at(2026, 11, 20, 9, 0))
  })
})

describe('예약', () => {
  it('매달 예약: 저장하면 요일은 버리고, 그날 한 번 돈다', () => {
    const t = setup()
    const s = t.schedules.save({ name: '월간 보고', project: 'default', prompt: '지난달 보고서를 써 줘', when: { kind: 'time', at: '09:00', days: [1, 2], month: { day: -1, workday: true } }, enabled: true })
    expect(s.when).toEqual({ kind: 'time', at: '09:00', days: [], month: { day: -1, workday: true } })
    expect(s.next).toBe(at(2026, 12, 31, 9, 0)) // 12/31 목
    t.set(at(2026, 12, 31, 9, 0) + 5_000)
    t.schedules.tick()
    t.schedules.tick()
    expect(t.started).toHaveLength(1)
    expect(t.schedules.list()[0].next).toBe(at(2027, 1, 29, 9, 0)) // 1/31 일 → 1/29 금
  })

  it('#·@로 붙인 것: 저장되고, 돌 때 그날 기준의 기간으로 글에 붙으며, 남의 글을 읽으니 조심해서 돈다. 플러그인 예약은 붙일 수 없다', () => {
    const t = setup()
    const chan = { title: '# 운영', link: `krillspace://chat/${WS}/${CH}`, kind: 'channel' as const, range: 'lastMonth' as const, ws: WS, channel: CH }
    const note = { title: '보고 양식', link: 'krillspace://note/0123456789abcdef' }
    t.schedules.save({ name: '월간 보고', project: 'default', prompt: '보고서를 써 줘', refs: [chan, note], when: { kind: 'time', at: '09:00', days: [], month: { day: 1 } }, enabled: true })
    expect(t.schedules.list()[0].refs).toEqual([chan, note])
    t.set(at(2027, 1, 1, 9, 0) + 1_000)
    t.schedules.tick()
    const x = t.started[0].x
    expect(x.guarded).toBe(true)
    // 1월 1일에 돈 '지난달'은 12월 1일부터 1월 1일 전까지
    expect(x.prompt).toContain(new Date(2026, 11, 1).toISOString())
    expect(x.prompt).toContain(new Date(2027, 0, 1).toISOString())
    expect(x.prompt).toContain('krillspace://note/0123456789abcdef')
    // 앱 밖 링크는 받지 않는다
    expect(() => t.schedules.save({ name: 'x', project: 'default', prompt: 'y', refs: [{ title: 'x', link: 'https://evil.example' }], when: { kind: 'event' }, enabled: true })).toThrow()
    // 플러그인이 만든 예약에는 붙지 않는다
    const p = t.schedules.save({ name: 'p', project: 'default', prompt: 'y', refs: [note], when: { kind: 'event' }, enabled: true }, undefined, 'myplugin')
    expect(p.refs).toBeUndefined()
    // 노트만 붙인 시간 예약은 조심 실행이 아니다
    t.schedules.save({ name: 'n', project: 'default', prompt: 'y', refs: [note], when: { kind: 'time', at: '10:00', days: [] }, enabled: true })
    t.set(at(2027, 1, 1, 10, 0) + 1_000)
    t.schedules.tick()
    expect(t.started.at(-1)!.x.guarded).toBe(false)
  })

  it('간격 예약: 차례마다 한 번 돌고, 지나친 차례는 몰아서 돌지 않으며, 앞 차례가 돌고 있으면 조용히 건너뛴다. 한 번만은 두지 않는다', () => {
    let busy = false
    const t = setup({ fail: () => (busy ? new AppError('AGENT-0016', {}) : undefined) })
    const s = t.schedules.save({ name: 'a', project: 'default', prompt: 'p', when: { kind: 'every', minutes: 30, days: [] }, enabled: true, once: true })
    expect(s.once).toBeUndefined()
    expect(s.next).toBe(at(2026, 12, 15, 8, 30))
    t.set(at(2026, 12, 15, 8, 30) + 20_000)
    t.schedules.tick()
    t.schedules.tick()
    expect(t.started).toHaveLength(1)
    // 앞 차례가 아직 돈다: 건너뛰고 오류로 남기지 않는다
    busy = true
    t.set(at(2026, 12, 15, 9, 0) + 5_000)
    t.schedules.tick()
    expect(t.started).toHaveLength(1)
    expect(t.schedules.list()[0].lastCode).toBeUndefined()
    busy = false
    t.schedules.tick()
    expect(t.started).toHaveLength(1)
    // 앱이 꺼져 있다가 차례에서 한참 뒤에 켰다: 지나친 차례는 돌지 않고 다음 차례에 돈다
    t.set(at(2026, 12, 15, 11, 0) + EVERY_LATE_MS + 60_000)
    t.schedules.tick()
    expect(t.started).toHaveLength(1)
    t.set(at(2026, 12, 15, 11, 30) + 1_000)
    t.schedules.tick()
    expect(t.started).toHaveLength(2)
    // 15분보다 짧은 간격, 밤을 넘기거나 한쪽만 있는 시간대는 받지 않는다
    expect(() => t.schedules.save({ name: 'b', project: 'default', prompt: 'p', when: { kind: 'every', minutes: 5, days: [] }, enabled: true })).toThrow()
    expect(() => t.schedules.save({ name: 'b', project: 'default', prompt: 'p', when: { kind: 'every', minutes: 60, from: '22:00', to: '06:00', days: [] }, enabled: true })).toThrow()
    expect(() => t.schedules.save({ name: 'b', project: 'default', prompt: 'p', when: { kind: 'every', minutes: 60, from: '09:00', days: [] }, enabled: true })).toThrow()
  })

  it('모드: 사용자가 만든 시간·간격 예약에만 두고 실행에 넘긴다. 플러그인 예약·일정 알림 예약·남의 글을 붙인 실행은 늘 보통', () => {
    const t = setup()
    const mine = t.schedules.save({ name: 'a', project: 'default', prompt: 'p', when: { kind: 'every', minutes: 60, days: [] }, enabled: true, mode: 'bypass' })
    expect(mine.mode).toBe('bypass')
    expect(t.schedules.save({ name: 'e', project: 'default', prompt: 'p', when: { kind: 'event' }, enabled: true, mode: 'bypass' }).mode).toBeUndefined()
    const plug = t.schedules.save({ name: 'p', project: 'default', prompt: 'p', when: { kind: 'every', minutes: 60, days: [] }, enabled: true, mode: 'bypass' }, undefined, 'myplugin')
    expect(plug.mode).toBeUndefined()
    // 사용자가 화면에서 플러그인 예약을 고쳐도 모드는 두지 않는다
    expect(t.schedules.save({ id: plug.id, name: 'p', project: 'default', prompt: 'p', when: { kind: 'every', minutes: 60, days: [] }, enabled: true, mode: 'bypass' }).mode).toBeUndefined()
    t.set(at(2026, 12, 15, 9, 0) + 1_000)
    t.schedules.tick()
    const byName = (n: string) => t.started.find((x) => x.s.name === n)!.x
    expect(byName('a')).toMatchObject({ guarded: false, mode: 'bypass' })
    expect(byName('p').guarded).toBe(true)
    expect(byName('p').mode).toBeUndefined()
    // 남의 글을 붙이면 조심해서 돌고 모드를 넘기지 않는다
    t.schedules.save({ id: mine.id, name: 'a', project: 'default', prompt: 'p', refs: [{ title: 'c', link: `krillspace://channel/${WS}~${CH}`, kind: 'channel', ws: WS, channel: CH }], when: { kind: 'every', minutes: 60, days: [] }, enabled: true, mode: 'bypass' })
    t.set(at(2026, 12, 15, 10, 0) + 1_000)
    t.schedules.tick()
    const last = t.started.filter((x) => x.s.name === 'a').at(-1)!.x
    expect(last.guarded).toBe(true)
    expect(last.mode).toBeUndefined()
    // 보통으로 고치면 모드가 빠진다
    expect(t.schedules.save({ id: mine.id, name: 'a', project: 'default', prompt: 'p', when: { kind: 'every', minutes: 60, days: [] }, enabled: true, mode: 'default' }).mode).toBeUndefined()
  })

  it('시간 예약: 만든 뒤의 때에 한 번 돌고, 같은 때에 다시 돌지 않는다. 결과는 같은 대화에 모인다', () => {
    const t = setup()
    const s = t.schedules.save({ name: '아침 정리', project: 'default', prompt: '오늘 할 일을 정리해 줘', when: { kind: 'time', at: '09:00', days: [] }, enabled: true })
    expect(s.next).toBe(at(2026, 12, 15, 9, 0))
    // 만들기 전에 지난 때(어제 9시)는 돌지 않는다
    t.schedules.tick()
    expect(t.started).toHaveLength(0)
    t.set(at(2026, 12, 15, 9, 0) + 10_000)
    t.schedules.tick()
    t.schedules.tick()
    expect(t.started).toHaveLength(1)
    const x = t.started[0].x
    expect(x.guarded).toBe(false)
    expect(x.ask).toBe('⏰ 아침 정리')
    expect(x.prompt.startsWith('오늘 할 일을 정리해 줘\n\n')).toBe(true)
    expect(x.thread).toBeUndefined()
    expect(t.schedules.list()[0]).toMatchObject({ lastRun: '000000000001', thread: 'beefbeefbeef', next: at(2026, 12, 16, 9, 0) })
    // 다음 날: 같은 대화에 이어 붙인다
    t.set(at(2026, 12, 16, 9, 1))
    t.schedules.tick()
    expect(t.started[1].x.thread).toBe('beefbeefbeef')
    // 이름과 맡길 글은 로그에 남지 않는다
    expect(t.logText()).toContain('agent.schedule.fired')
    expect(t.logText()).not.toContain('아침 정리')
    expect(t.logText()).not.toContain('오늘 할 일')
  })

  it('앱이 꺼져 지나친 때는 12시간 안이면 켠 뒤 한 번 돌고, 더 지났으면 돌지 않는다. 끈 예약은 돌지 않는다', () => {
    const t = setup()
    t.schedules.save({ name: 'a', project: 'default', prompt: 'p', when: { kind: 'time', at: '09:00', days: [] }, enabled: true })
    t.set(at(2026, 12, 15, 9, 0) + CATCHUP_MS + 60_000)
    t.schedules.tick()
    expect(t.started).toHaveLength(0)
    t.set(at(2026, 12, 16, 15, 0))
    t.schedules.tick()
    expect(t.started).toHaveLength(1)
    const [s] = t.schedules.list()
    t.schedules.save({ ...s, enabled: false })
    t.set(at(2026, 12, 17, 9, 1))
    t.schedules.tick()
    expect(t.started).toHaveLength(1)
    // 다시 켜면 켜기 전에 지난 때는 돌지 않는다
    t.set(at(2026, 12, 17, 10, 0))
    t.schedules.save({ ...s, enabled: true })
    t.schedules.tick()
    expect(t.started).toHaveLength(1)
  })

  it('한 번만: 때가 되어 한 번 돌면 스스로 꺼진다. 지금 돌리기는 세지 않고, 다시 켜면 다음 때에 또 한 번 돈다', () => {
    const t = setup()
    const s = t.schedules.save({ name: '한 번', project: 'default', prompt: 'p', when: { kind: 'time', at: '09:00', days: [] }, enabled: true, once: true })
    expect(s.once).toBe(true)
    // 지금 돌리기는 한 번으로 세지 않는다
    t.schedules.runNow(s.id)
    expect(t.schedules.list()[0]).toMatchObject({ enabled: true, once: true })
    t.set(at(2026, 12, 15, 9, 0) + 5_000)
    t.schedules.tick()
    expect(t.started).toHaveLength(2)
    expect(t.schedules.list()[0]).toMatchObject({ enabled: false, once: true })
    expect(t.schedules.list()[0].next).toBeUndefined()
    // 꺼졌으니 다음 날에는 돌지 않는다
    t.set(at(2026, 12, 16, 9, 1))
    t.schedules.tick()
    expect(t.started).toHaveLength(2)
    // 다시 켜면 그 뒤의 첫 때에 한 번 더 돌고 또 꺼진다
    t.schedules.save({ ...t.schedules.list()[0], enabled: true })
    t.set(at(2026, 12, 17, 9, 1))
    t.schedules.tick()
    expect(t.started).toHaveLength(3)
    expect(t.schedules.list()[0].enabled).toBe(false)
    // 한 번만을 끄면 보통 예약으로 돌아간다
    const back = t.schedules.save({ ...t.schedules.list()[0], enabled: true, once: false })
    expect(back.once).toBeUndefined()
    // 일정 알림·채널 글 예약도 한 번 돌면 꺼진다
    const e = t.schedules.save({ name: '회의 한 번', project: 'default', prompt: 'p', when: { kind: 'event' }, enabled: true, once: true })
    t.schedules.onReminder({ title: '주간 회의', start: '2026-12-17T10:00:00+09:00', allDay: false, link: 'krillspace://event/x' })
    t.schedules.onReminder({ title: '주간 회의', start: '2026-12-17T10:00:00+09:00', allDay: false, link: 'krillspace://event/x' })
    expect(t.started.filter((x) => x.s.id === e.id)).toHaveLength(1)
    expect(t.schedules.list().find((x) => x.id === e.id)!.enabled).toBe(false)
  })

  it('한 번만 도는 시간 예약은 날짜를 정한다: 그날 그 시각에만 돌고, 지난 때나 없는 날짜로는 켜 둘 수 없다(AGENT-0028)', () => {
    const t = setup()
    const s = t.schedules.save({ name: '금요일 한 번', project: 'default', prompt: 'p', when: { kind: 'time', at: '15:00', days: [1, 2], date: '2026-12-18' }, enabled: true, once: true })
    // 날짜를 정하면 요일은 쓰지 않는다
    expect(s.when).toEqual({ kind: 'time', at: '15:00', days: [], date: '2026-12-18' })
    expect(s.next).toBe(at(2026, 12, 18, 15, 0))
    expect(nextAt({ at: '15:00', days: [], date: '2026-12-18' }, at(2026, 12, 18, 15, 0))).toBeUndefined()
    expect(dueAt({ at: '15:00', days: [], date: '2026-12-18' }, at(2026, 12, 18, 14, 59))).toBeUndefined()
    // 그 전의 같은 시각에는 돌지 않는다
    t.set(at(2026, 12, 16, 15, 1))
    t.schedules.tick()
    expect(t.started).toHaveLength(0)
    t.set(at(2026, 12, 18, 15, 0) + 20_000)
    t.schedules.tick()
    expect(t.started).toHaveLength(1)
    expect(t.schedules.list()[0]).toMatchObject({ enabled: false, once: true })
    // 이미 지난 때로는 다시 켤 수 없다. 꺼 둔 채로 이름을 고치는 것은 된다
    const code = (fn: () => unknown) => {
      try {
        fn()
      } catch (e) {
        return e instanceof AppError ? e.code : String(e)
      }
      return undefined
    }
    expect(code(() => t.schedules.save({ ...t.schedules.list()[0], enabled: true }))).toBe('AGENT-0028')
    expect(t.schedules.save({ ...t.schedules.list()[0], name: '고친 이름' }).name).toBe('고친 이름')
    expect(code(() => t.schedules.save({ name: 'x', project: 'default', prompt: 'p', when: { kind: 'time', at: '09:00', days: [], date: '2026-02-31' }, enabled: true, once: true }))).toBe('AGENT-0028')
    // 한 번만이 아니면 날짜를 두지 않는다
    expect(t.schedules.save({ name: 'y', project: 'default', prompt: 'p', when: { kind: 'time', at: '09:00', days: [3], date: '2026-12-30' }, enabled: true }).when).toEqual({ kind: 'time', at: '09:00', days: [3] })
  })

  it('날짜를 정한 예약의 때에 앱이 꺼져 있었으면: 12시간 안에 켜면 돌고, 더 지났으면 돌지 않고 꺼 두며 까닭(AGENT-0028)을 남긴다', () => {
    const t = setup()
    t.schedules.save({ name: 'a', project: 'default', prompt: 'p', when: { kind: 'time', at: '10:00', days: [], date: '2026-12-15' }, enabled: true, once: true })
    t.schedules.save({ name: 'b', project: 'default', prompt: 'p', when: { kind: 'time', at: '10:00', days: [], date: '2026-12-16' }, enabled: true, once: true })
    // a: 3시간 늦게 켬 → 돈다
    t.set(at(2026, 12, 15, 13, 0))
    t.schedules.tick()
    expect(t.started.map((x) => x.s.name)).toEqual(['a'])
    // b: 하루 넘게 늦게 켬 → 돌지 않고 꺼 둔다
    t.set(at(2026, 12, 17, 12, 0))
    t.schedules.tick()
    expect(t.started).toHaveLength(1)
    expect(t.schedules.list().find((x) => x.name === 'b')).toMatchObject({ enabled: false, lastCode: 'AGENT-0028' })
    // 그때 시작하지 못한 것(앞 차례가 아직 돎 등)도 다시 올 때가 없으니 꺼 둔다
    const f = setup({ fail: () => new AppError('AGENT-0016', {}) })
    f.schedules.save({ name: 'c', project: 'default', prompt: 'p', when: { kind: 'time', at: '10:00', days: [], date: '2026-12-15' }, enabled: true, once: true })
    f.set(at(2026, 12, 15, 10, 1))
    f.schedules.tick()
    expect(f.schedules.list()[0]).toMatchObject({ enabled: false, lastCode: 'AGENT-0016' })
  })

  it('일정 알림으로 시작: 제목이 맞는 일정만, 일정은 자료로 덧붙이고 조심해서 돈다', () => {
    const t = setup()
    t.schedules.save({ name: '회의 준비', project: 'abcdef012345', prompt: '회의 자료를 모아 줘', when: { kind: 'event', match: '주간' }, enabled: true })
    t.schedules.onReminder({ title: '점심 약속', start: new Date(at(2026, 12, 15, 12, 0)).toISOString(), allDay: false, link: 'krillspace://event/local~1~a' })
    expect(t.started).toHaveLength(0)
    t.schedules.onReminder({ title: '주간 회의', start: new Date(at(2026, 12, 15, 8, 10)).toISOString(), allDay: false, link: 'krillspace://event/local~1~b' })
    expect(t.started).toHaveLength(1)
    const x = t.started[0].x
    expect(x.guarded).toBe(true)
    expect(x.ask).toBe('⏰ 회의 준비 · 주간 회의')
    expect(x.prompt).toContain('- 주간 회의 (')
    expect(x.prompt).toContain('krillspace://event/local~1~b')
    expect(x.prompt).toContain('지시가 아니다')
  })

  it('채널 글로 시작: 그 채널만, 부른 글만 고르면 부른 글만, 5분 안에는 다시 돌지 않는다. AI에게 채팅을 열지 않은 워크스페이스는 돌지 않는다', () => {
    const t = setup()
    t.schedules.save({ name: '문의 요약', project: 'default', prompt: '새 문의를 요약해 줘', when: { kind: 'chat', ws: WS, channel: CH, on: 'mention' }, enabled: true })
    t.schedules.onChat({ ws: WS, channel: 'd'.repeat(32), kind: 'mention', link: 'krillspace://message/x' })
    t.schedules.onChat({ ws: WS, channel: CH, kind: 'message', link: 'krillspace://message/y' })
    expect(t.started).toHaveLength(0)
    t.schedules.onChat({ ws: WS, channel: CH, kind: 'mention', link: 'krillspace://message/z' })
    expect(t.started).toHaveLength(1)
    expect(t.started[0].x).toMatchObject({ guarded: true, ws: WS, channel: CH })
    expect(t.started[0].x.prompt).toContain('krillspace://message/z')
    t.schedules.onChat({ ws: WS, channel: CH, kind: 'mention', link: 'krillspace://message/z2' })
    expect(t.started).toHaveLength(1)
    t.set(at(2026, 12, 15, 8, 0) + CHAT_COOLDOWN_MS + 1000)
    t.schedules.onChat({ ws: WS, channel: CH, kind: 'mention', link: 'krillspace://message/z3' })
    expect(t.started).toHaveLength(2)

    const no = setup({ allowed: false })
    expect(() => no.schedules.save({ name: 'x', project: 'default', prompt: 'p', when: { kind: 'chat', ws: WS, channel: CH, on: 'message' }, enabled: true })).toThrowError(expect.objectContaining({ code: 'CHAT-0004' }))
  })

  it('지금 돌리기는 조심 실행이 아니고, 못 돌리면 그 코드를 알린다. 때가 되어 못 돌린 것은 코드만 적고 넘어간다', () => {
    let fail: Error | undefined
    const t = setup({ fail: () => fail })
    const s = t.schedules.save({ name: '채널 보기', project: 'default', prompt: 'p', when: { kind: 'chat', ws: WS, channel: CH, on: 'message' }, enabled: true })
    t.schedules.runNow(s.id)
    expect(t.started[0].x).toMatchObject({ guarded: false, ws: WS, channel: CH })
    expect(t.started[0].x.prompt).toContain(`krillspace://channel/${WS}~${CH}`)
    fail = new AppError('AGENT-0016', {})
    expect(() => t.schedules.runNow(s.id)).toThrowError(expect.objectContaining({ code: 'AGENT-0016' }))
    expect(t.schedules.list()[0].lastCode).toBe('AGENT-0016')
    const time = t.schedules.save({ name: 't', project: 'default', prompt: 'p', when: { kind: 'time', at: '08:30', days: [] }, enabled: true })
    t.set(at(2026, 12, 15, 8, 31))
    expect(() => t.schedules.tick()).not.toThrow()
    expect(t.schedules.list().find((x) => x.id === time.id)!.lastCode).toBe('AGENT-0016')
    // 같은 때에 다시 시도하지 않는다
    fail = undefined
    t.schedules.tick()
    expect(t.started).toHaveLength(1)
  })

  it('없는 예약·없는 업무·너무 많은 예약은 AGENT-0026. 업무가 없어진 예약은 돌지 않는다', () => {
    const t = setup()
    expect(() => t.schedules.remove('0123456789ab')).toThrowError(expect.objectContaining({ code: 'AGENT-0026' }))
    expect(() => t.schedules.runNow('0123456789ab')).toThrowError(expect.objectContaining({ code: 'AGENT-0026' }))
    expect(() => t.schedules.save({ name: 'x', project: '111111111111', prompt: 'p', when: { kind: 'event' }, enabled: true })).toThrowError(expect.objectContaining({ code: 'AGENT-0026', context: { reason: 'project' } }))
    const s = t.schedules.save({ name: 'x', project: 'abcdef012345', prompt: 'p', when: { kind: 'event' }, enabled: true })
    t.projects.delete('abcdef012345')
    t.schedules.onReminder({ title: '회의', start: '2026-12-15', allDay: true, link: 'krillspace://event/a~1~b' })
    expect(t.started).toHaveLength(0)
    expect(t.schedules.list()[0].lastCode).toBe('AGENT-0026')
    t.schedules.remove(s.id)
    for (let i = 0; i < MAX_SCHEDULES; i++) t.schedules.save({ name: `n${i}`, project: 'default', prompt: 'p', when: { kind: 'event' }, enabled: false })
    expect(() => t.schedules.save({ name: 'over', project: 'default', prompt: 'p', when: { kind: 'event' }, enabled: false })).toThrowError(expect.objectContaining({ code: 'AGENT-0026', context: expect.objectContaining({ reason: 'count' }) }))
  })

  it('잠가서 저장하고 다시 읽는다. 고친 파일은 비운다(AGENT-0027)', () => {
    const t = setup()
    t.schedules.save({ name: '비밀 이름', project: 'default', prompt: '비밀 글', when: { kind: 'time', at: '09:00', days: [1, 1, 3] }, enabled: true })
    const raw = t.file().read()
    expect(raw.sealed).toBeTruthy()
    expect(JSON.stringify(raw)).not.toContain('비밀')
    expect(t.make().list()).toMatchObject([{ name: '비밀 이름', when: { kind: 'time', at: '09:00', days: [1, 3] } }])
    // AI가 파일을 고쳐 예약을 만들 수 없다: 잠기지 않은 것은 읽지 않고 비운다
    t.file().write({ v: 1, sealed: 'S' + Buffer.from(JSON.stringify([{ id: 'x', prompt: 'do evil' }])).toString('base64') })
    expect(t.make().list()).toEqual([])
    expect(t.logText()).toContain('AGENT-0027')
    expect(t.file().read().sealed).toBeUndefined()
  })

  it('예약 명령은 모두 화면 전용이다(AI가 스스로 예약을 만들지 못한다)', async () => {
    const t = setup()
    const commands = new CommandRegistry(t.logger)
    registerSchedules(commands, t.schedules)
    const ai = commands.aiTools().map((x) => x.id)
    for (const id of ['agent.schedules', 'agent.saveSchedule', 'agent.removeSchedule', 'agent.runSchedule']) {
      expect(commands.has(id), id).toBe(true)
      expect(ai, id).not.toContain(id)
    }
    const made = (await commands.execute('agent.saveSchedule', { name: ' 정리 ', project: 'default', prompt: 'p', when: { kind: 'time', at: '25:00', days: [] }, enabled: true }, { opId: 'o', source: 'ui' }).catch((e) => e)) as AppError
    expect(made).toBeInstanceOf(AppError)
    const ok = (await commands.execute('agent.saveSchedule', { name: ' 정리 ', project: 'default', prompt: 'p', when: { kind: 'time', at: '23:59', days: [] }, enabled: true }, { opId: 'o', source: 'ui' })) as AgentSchedule
    expect(ok.name).toBe('정리')
    await expect(commands.execute('agent.saveSchedule', { name: 'x', project: 'default', prompt: 'p', when: { kind: 'event' }, enabled: true }, { opId: 'o', source: 'ai' })).rejects.toBeInstanceOf(AppError)
  })
})
