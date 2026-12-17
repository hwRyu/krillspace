// 일정 모듈: 일정 출처(plugin.json에 calendar를 밝힌 플러그인)의 일정을 모으기, 출처 설정, AI에게 여는 범위
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { CalendarEvent, CalendarEventsView, CalendarReminder, CalendarSource } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import type { PluginInfo } from '../src/shared/plugins'
import { registerCalendar, LOCAL_COLOR, MAX_LOCAL, PALETTE, type CalendarFile, type LocalCalendarFile } from '../src/main/calendar/module'
import { CommandRegistry, type CommandContext } from '../src/main/core/commands'
import { JsonFile } from '../src/main/core/store'
import { manifestSchema } from '../src/main/plugins/manifest'
import { makeStore } from './helpers'

const plugin = (id: string, o: Partial<PluginInfo> & { trusted?: boolean } = {}): PluginInfo => ({
  id,
  name: `이름-${id}`,
  version: '1.0.0',
  places: {},
  oauth: [],
  description: '',
  author: '',
  permissions: [],
  workspaces: [],
  blockedWorkspaces: [],
  enabled: true,
  active: true,
  signature: 'builtin',
  commands: [{ name: 'events', command: `plugin.${id}.events`, title: '일정', readOnly: o.trusted ?? true }],
  calendar: { events: `plugin.${id}.events` },
  ...o,
})

const ui: CommandContext = { opId: 'op-1', source: 'ui' }
const SECRET_TITLE = '비밀회의-제목-7731'

async function setup(plugins: PluginInfo[], answers: Record<string, (args: unknown) => unknown>, opts: { local?: boolean; state?: string; now?: () => number; watchBusy?: () => boolean; busyChanged?: (b: { until: string } | undefined) => void } = {}) {
  const s = await makeStore(opts.state ? { state: opts.state } : {})
  const commands = new CommandRegistry(s.logger)
  const calls: { id: string; args: unknown; source: string }[] = []
  for (const p of plugins) {
    if (!p.calendar) continue
    if (p.calendar.create) {
      const cid = p.calendar.create
      commands.register({
        id: cid,
        origin: `plugin:${p.id}`,
        title: '일정 만들기',
        module: 'plugin',
        readOnly: false,
        args: z.unknown(),
        run: async (args, ctx) => {
          calls.push({ id: cid, args, source: ctx.source })
          return answers[`${p.id}:create`]?.(args) ?? { event: { id: 'new', title: (args as { title: string }).title, start: (args as { start: string }).start, allDay: false } }
        },
      })
    }
    const id = p.calendar.events
    commands.register({
      id,
      origin: `plugin:${p.id}`,
      title: '일정',
      module: 'plugin',
      readOnly: true,
      args: z.unknown(),
      run: async (args, ctx) => {
        calls.push({ id, args, source: ctx.source })
        return answers[p.id]?.(args) ?? { events: [] }
      },
    })
  }
  const file = new JsonFile<CalendarFile>(join(s.state, 'calendar.json'), () => ({ v: 1, sources: {} }), s.logger.module('calendar'))
  let changed = 0
  const localFile = new JsonFile<LocalCalendarFile>(join(s.state, 'calendar-local.json'), () => ({ v: 1, events: [] }), s.logger.module('calendar'))
  const reminded: CalendarReminder[] = []
  const rt = registerCalendar(commands, { plugins: () => plugins, file, log: s.logger.module('calendar'), changed: () => changed++, local: opts.local ? localFile : undefined, remind: (r) => reminded.push(r), now: opts.now, watchBusy: opts.watchBusy, busyChanged: opts.busyChanged })
  const run = <T,>(id: string, args: unknown, ctx: CommandContext = ui) => commands.execute(id, args, ctx) as Promise<T>
  const code = async (p: Promise<unknown>) => {
    try {
      await p
    } catch (e) {
      return (e as AppError).code
    }
    return 'ok'
  }
  const logs = () =>
    readdirSync(join(s.state, 'logs'))
      .map((f) => readFileSync(join(s.state, 'logs', f), 'utf8'))
      .join('')
  return { commands, run, code, calls, file, localFile, state: s.state, changed: () => changed, logs, rt, reminded }
}

const RANGE = { from: '2026-12-13T15:00:00.000Z', to: '2026-12-20T15:00:00.000Z' }

describe('일정 모듈', () => {
  it('일정 출처는 calendar를 밝힌 플러그인이고, 기본은 보이며 색을 차례로 준다', async () => {
    const t = await setup([plugin('gcal'), plugin('notes', { calendar: undefined }), plugin('outlook', { active: false })], {})
    const s = await t.run<CalendarSource[]>('calendar.sources', {})
    expect(s).toEqual([
      { id: 'gcal', name: '이름-gcal', active: true, shown: true, color: PALETTE[0], canCreate: false },
      { id: 'outlook', name: '이름-outlook', active: false, shown: true, color: PALETTE[1], canCreate: false },
    ])
  })

  it('보이는 출처의 일정을 모아 시작 순으로 주고, 출처를 붙인다. 꺼진 출처와 숨긴 출처는 읽지 않는다', async () => {
    const t = await setup([plugin('gcal'), plugin('outlook'), plugin('off', { active: false }), plugin('hidden')], {
      gcal: () => ({ events: [{ id: 'g1', title: SECRET_TITLE, start: '2026-12-15T01:00:00Z', end: '2026-12-15T02:00:00Z', allDay: false, link: 'https://calendar.google.com/e/1', attendees: [{ name: '김', email: 'kim@example.com', response: 'accepted' }], description: '버림' }], failedCalendars: 1 }),
      outlook: () => ({ events: [{ id: 'o1', title: '휴가', start: '2026-12-14', end: '2026-12-16', allDay: true }], truncated: true }),
    })
    await t.run('calendar.setSource', { id: 'hidden', shown: false })
    const r = await t.run<CalendarEventsView>('calendar.events', RANGE)
    expect(r.events.map((e) => `${e.source}/${e.id}`)).toEqual(['outlook/o1', 'gcal/g1'])
    expect(r.events[1]).toEqual({ source: 'gcal', id: 'g1', title: SECRET_TITLE, start: '2026-12-15T01:00:00Z', end: '2026-12-15T02:00:00Z', allDay: false, url: 'https://calendar.google.com/e/1', attendees: [{ name: '김', email: 'kim@example.com' }] })
    expect(r.sources).toEqual([
      { id: 'gcal', ok: true, count: 1, truncated: false, failedCalendars: 1 },
      { id: 'outlook', ok: true, count: 1, truncated: true, failedCalendars: undefined },
    ])
    expect(t.calls.map((c) => c.id)).toEqual(['plugin.gcal.events', 'plugin.outlook.events'])
    expect(t.calls[0]).toMatchObject({ args: RANGE, source: 'internal' })
    // 숨긴 출처도 이름을 주면 읽는다
    await t.run('calendar.events', { ...RANGE, source: 'hidden' })
    expect(t.calls.at(-1)?.id).toBe('plugin.hidden.events')
    // 로그에는 일정의 글을 남기지 않는다
    expect(t.logs()).not.toContain(SECRET_TITLE)
  })

  it('형식이 틀린 답(CAL-0001)과 실패한 출처는 그 출처만 빼고, 플러그인의 오류 글을 보인다', async () => {
    const t = await setup([plugin('a'), plugin('b'), plugin('c'), plugin('d')], {
      a: () => ({ nope: true }),
      b: () => {
        throw new AppError('PLUGIN-0009', { plugin: 'b', peerText: 'PLUGIN-0021 로그인하지 않았습니다' })
      },
      c: () => ({ events: [{ id: 'ok', title: '좋음', start: '2026-12-15T01:00:00Z' }, { id: '', start: 'x' }, { title: '아이디 없음', start: '2026-12-15T01:00:00Z' }] }),
      d: () => {
        throw new Error('boom')
      },
    })
    const r = await t.run<CalendarEventsView>('calendar.events', RANGE)
    expect(r.events.map((e) => e.id)).toEqual(['ok'])
    expect(r.sources.find((s) => s.id === 'a')).toMatchObject({ ok: false, code: 'CAL-0001', count: 0 })
    expect(r.sources.find((s) => s.id === 'b')).toMatchObject({ ok: false, code: 'PLUGIN-0009', message: 'PLUGIN-0021 로그인하지 않았습니다' })
    expect(r.sources.find((s) => s.id === 'c')).toMatchObject({ ok: true, count: 1 })
    expect(r.sources.find((s) => s.id === 'd')).toMatchObject({ ok: false, code: 'CORE-0003' })
    const failed = t
      .logs()
      .split('\n')
      .filter((l) => l.includes('calendar.source.failed'))
      .map((l) => JSON.parse(l) as { code: string; plugin: string; bad?: number })
    expect(failed.map((f) => `${f.plugin}:${f.code}${f.bad ? `:${f.bad}` : ''}`).sort()).toEqual(['a:CAL-0001', 'b:PLUGIN-0009', 'c:CAL-0001:2', 'd:CORE-0003'])
  })

  it('출처 설정을 저장하고 알린다. 없는 출처는 CAL-0002, 기간은 최대 62일', async () => {
    const t = await setup([plugin('gcal')], {})
    const s = await t.run<CalendarSource[]>('calendar.setSource', { id: 'gcal', shown: false, color: '#AABBCC' })
    expect(s[0]).toMatchObject({ shown: false, color: '#aabbcc' })
    expect(t.changed()).toBe(1)
    expect(t.file.read()).toEqual({ v: 1, sources: { gcal: { hidden: true, color: '#aabbcc' } } })
    await t.run('calendar.setSource', { id: 'gcal', shown: true })
    expect(t.file.read()).toEqual({ v: 1, sources: { gcal: { color: '#aabbcc' } } })
    expect(await t.code(t.run('calendar.setSource', { id: 'zzz', shown: false }))).toBe('CAL-0002')
    expect(await t.code(t.run('calendar.events', { ...RANGE, source: 'zzz' }))).toBe('CAL-0002')
    expect(await t.code(t.run('calendar.setSource', { id: 'gcal', color: 'red' }))).toBe('CORE-0002')
    expect(await t.code(t.run('calendar.events', { from: RANGE.from, to: '2027-03-01T00:00:00Z' }))).toBe('CORE-0002')
    expect(await t.code(t.run('calendar.events', { from: RANGE.to, to: RANGE.from }))).toBe('CORE-0002')
    // 설정은 화면에서만 바꾼다
    expect(await t.code(t.run('calendar.setSource', { id: 'gcal', shown: false }, { opId: 'x', source: 'ai' }))).toBe('CORE-0011')
  })

  it('AI가 모아 읽을 때는 읽기 전용을 믿는 출처만 읽는다(CAL-0003)', async () => {
    const t = await setup([plugin('gcal'), plugin('wild', { trusted: false, signature: 'unsigned' })], {
      gcal: () => ({ events: [{ id: 'g', title: 'g', start: '2026-12-15T01:00:00Z' }] }),
      wild: () => ({ events: [{ id: 'w', title: 'w', start: '2026-12-15T01:00:00Z' }] }),
    })
    const r = await t.run<CalendarEventsView>('calendar.events', RANGE, { opId: 'ai-1', source: 'ai' })
    expect(r.events.map((e) => e.id)).toEqual(['g'])
    expect(r.sources.find((s) => s.id === 'wild')).toMatchObject({ ok: false, code: 'CAL-0003' })
    expect(t.calls.map((c) => c.id)).toEqual(['plugin.gcal.events'])
    // 화면에서는 모두 읽는다
    const u = await t.run<CalendarEventsView>('calendar.events', RANGE)
    expect(u.events.map((e) => e.id)).toEqual(['g', 'w'])
  })

  it('일정을 만든다. 만들기를 밝히지 않았거나 꺼진 출처는 CAL-0004, AI는 승인을 거친다', async () => {
    const t = await setup([plugin('gcal', { calendar: { events: 'plugin.gcal.events', create: 'plugin.gcal.createEvent' } }), plugin('ro'), plugin('off', { active: false, calendar: { events: 'plugin.off.events', create: 'plugin.off.createEvent' } })], {
      'gcal:create': (a) => ({ provider: 'Google', event: { id: 'n1', title: (a as { title: string }).title, start: '2026-12-15T01:00:00.000Z', end: '2026-12-15T02:00:00.000Z', allDay: false, link: 'https://calendar.google.com/e/n1' } }),
    })
    const s = await t.run<CalendarSource[]>('calendar.sources', {})
    expect(s.map((x) => `${x.id}:${x.canCreate}`)).toEqual(['gcal:true', 'ro:false', 'off:true'])
    const input = { source: 'gcal', title: SECRET_TITLE, start: '2026-12-15T01:00:00.000Z', end: '2026-12-15T02:00:00.000Z', location: '3층' }
    const r = await t.run<{ event: { id: string; source: string; url: string } }>('calendar.createEvent', input)
    expect(r.event).toMatchObject({ id: 'n1', source: 'gcal', url: 'https://calendar.google.com/e/n1' })
    expect(t.calls.at(-1)).toEqual({ id: 'plugin.gcal.createEvent', args: { title: SECRET_TITLE, start: input.start, end: input.end, allDay: false, location: '3층' }, source: 'internal' })
    expect(await t.code(t.run('calendar.createEvent', { ...input, source: 'ro' }))).toBe('CAL-0004')
    expect(await t.code(t.run('calendar.createEvent', { ...input, source: 'off' }))).toBe('CAL-0004')
    expect(await t.code(t.run('calendar.createEvent', { ...input, source: 'zzz' }))).toBe('CAL-0002')
    expect(await t.code(t.run('calendar.createEvent', { ...input, title: '  ' }))).toBe('CORE-0002')
    // AI의 쓰기는 승인 없이는 실행하지 않는다
    expect(await t.code(t.run('calendar.createEvent', input, { opId: 'ai', source: 'ai' }))).toBe('CORE-0013')
    let asked = 0
    await t.run('calendar.createEvent', input, { opId: 'ai', source: 'ai', confirm: async () => void asked++ })
    expect(asked).toBe(1)
    expect(t.logs()).not.toContain(SECRET_TITLE)
  })

  it('plugin.json의 calendar는 자기 읽기 명령을 가리켜야 한다', () => {
    const base = { id: 'cal', name: '달력', version: '1.0.0', main: 'main.js' }
    expect(manifestSchema.safeParse({ ...base, commands: [{ name: 'events', title: '일정', readOnly: true }], calendar: { events: 'events' } }).success).toBe(true)
    expect(manifestSchema.safeParse({ ...base, commands: [{ name: 'events', title: '일정', readOnly: false }], calendar: { events: 'events' } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, commands: [], calendar: { events: 'events' } }).success).toBe(false)
    const both = [{ name: 'events', title: '일정', readOnly: true }, { name: 'add', title: '추가', readOnly: false }]
    expect(manifestSchema.safeParse({ ...base, commands: both, calendar: { events: 'events', create: 'add' } }).success).toBe(true)
    expect(manifestSchema.safeParse({ ...base, commands: both, calendar: { events: 'events', create: 'events' } }).success).toBe(false)
  })

  it('앱 자체 일정(내 일정): 플러그인 없이도 출처가 있고, 플러그인 출처 뒤에 둔다', async () => {
    const t = await setup([plugin('gcal')], {}, { local: true })
    const s = await t.run<CalendarSource[]>('calendar.sources', {})
    expect(s.map((x) => x.id)).toEqual(['gcal', 'local'])
    expect(s[1]).toMatchObject({ id: 'local', active: true, shown: true, color: LOCAL_COLOR, canCreate: true, local: true })
    expect(s[0].local).toBeUndefined()
    // 이름이 local인 플러그인은 일정 출처로 쓰지 않는다
    const u = await setup([plugin('local')], {}, { local: true })
    expect((await u.run<CalendarSource[]>('calendar.sources', {})).map((x) => `${x.id}:${x.local === true}`)).toEqual(['local:true'])
    // 숨기기와 색도 다른 출처와 같다
    const v = await setup([], {}, { local: true })
    expect((await v.run<CalendarSource[]>('calendar.setSource', { id: 'local', shown: false, color: '#112233' }))[0]).toMatchObject({ shown: false, color: '#112233' })
    expect((await v.run<CalendarEventsView>('calendar.events', RANGE)).sources).toEqual([])
  })

  it('내 일정에 만들고 기간으로 읽는다. 이 기기의 파일에 남고, 로그에는 글이 없다', async () => {
    const t = await setup([], {}, { local: true })
    const timed = await t.run<{ event: { id: string; source: string; start: string; end: string } }>('calendar.createEvent', { source: 'local', title: SECRET_TITLE, start: '2026-12-15T01:00:00Z', location: ' 3층 ', description: '준비물\n노트북' })
    expect(timed.event).toMatchObject({ source: 'local', title: SECRET_TITLE, start: '2026-12-15T01:00:00.000Z', end: '2026-12-15T02:00:00.000Z', allDay: false, location: '3층', description: '준비물\n노트북' })
    expect(timed.event.id).toMatch(/^[0-9a-f]{32}$/)
    const day = await t.run<{ event: { start: string; end: string } }>('calendar.createEvent', { source: 'local', title: '휴가', start: '2026-12-17', allDay: true })
    expect(day.event).toMatchObject({ start: '2026-12-17', end: '2026-12-18', allDay: true })
    await t.run('calendar.createEvent', { source: 'local', title: '다음 달', start: '2027-01-20T01:00:00Z' })
    expect(t.changed()).toBe(3)
    const r = await t.run<CalendarEventsView>('calendar.events', RANGE)
    expect(r.events.map((e) => e.title)).toEqual([SECRET_TITLE, '휴가'])
    expect(r.sources).toEqual([{ id: 'local', ok: true, count: 2, truncated: undefined }])
    // AI도 읽는다(앱이 가진 일정)
    expect((await t.run<CalendarEventsView>('calendar.events', RANGE, { opId: 'ai', source: 'ai' })).events).toHaveLength(2)
    // 다시 켜도 남아 있다
    const again = await setup([], {}, { local: true, state: t.state })
    expect((await again.run<CalendarEventsView>('calendar.events', RANGE)).events.map((e) => e.title)).toEqual([SECRET_TITLE, '휴가'])
    expect(t.logs()).not.toContain(SECRET_TITLE)
    expect(t.logs()).not.toContain('노트북')
    // 끝이 시작보다 앞이면 받지 않는다
    expect(await t.code(t.run('calendar.createEvent', { source: 'local', title: 'x', start: '2026-12-15T02:00:00Z', end: '2026-12-15T01:00:00Z' }))).toBe('CORE-0002')
  })

  it('내 일정을 고치고 지운다. 플러그인 일정은 CAL-0005, 없는 일정은 CAL-0006, AI는 승인을 거친다', async () => {
    const t = await setup([plugin('gcal')], {}, { local: true })
    const { event } = await t.run<{ event: { id: string } }>('calendar.createEvent', { source: 'local', title: '회의', start: '2026-12-15T01:00:00Z', location: '3층' })
    const created = t.localFile.read()!.events[0].created
    const u = await t.run<{ event: unknown }>('calendar.updateEvent', { source: 'local', id: event.id, title: '바뀐 회의', start: '2026-12-16T01:00:00Z', end: '2026-12-16T03:00:00Z' })
    expect(u.event).toEqual({ source: 'local', id: event.id, title: '바뀐 회의', start: '2026-12-16T01:00:00.000Z', end: '2026-12-16T03:00:00.000Z', allDay: false, remind: 10 })
    const saved = t.localFile.read()!.events
    expect(saved).toHaveLength(1)
    expect(saved[0].created).toBe(created)
    expect(saved[0]).not.toHaveProperty('location')
    expect(await t.code(t.run('calendar.updateEvent', { source: 'gcal', id: 'g1', title: 'x', start: '2026-12-16T01:00:00Z' }))).toBe('CAL-0005')
    expect(await t.code(t.run('calendar.deleteEvent', { source: 'gcal', id: 'g1' }))).toBe('CAL-0005')
    expect(await t.code(t.run('calendar.deleteEvent', { source: 'zzz', id: 'g1' }))).toBe('CAL-0002')
    expect(await t.code(t.run('calendar.updateEvent', { source: 'local', id: 'f'.repeat(32), title: 'x', start: '2026-12-16T01:00:00Z' }))).toBe('CAL-0006')
    // AI의 고치기·지우기는 승인 없이는 실행하지 않는다
    expect(await t.code(t.run('calendar.deleteEvent', { source: 'local', id: event.id }, { opId: 'ai', source: 'ai' }))).toBe('CORE-0013')
    expect(await t.code(t.run('calendar.createEvent', { source: 'local', title: 'x', start: '2026-12-16T01:00:00Z' }, { opId: 'ai', source: 'ai' }))).toBe('CORE-0013')
    await t.run('calendar.deleteEvent', { source: 'local', id: event.id })
    expect(t.localFile.read()!.events).toEqual([])
    expect(await t.code(t.run('calendar.deleteEvent', { source: 'local', id: event.id }))).toBe('CAL-0006')
    // 내 일정을 주지 않은 앱(시험)에서는 local이 없는 출처다
    const none = await setup([], {})
    expect(await t.code(none.run('calendar.deleteEvent', { source: 'local', id: event.id }))).toBe('CAL-0002')
  })

  it('파일의 틀린 일정은 버리고, 한도(CAL-0007)를 넘겨 만들지 않는다', async () => {
    const t0 = await setup([], {}, { local: true })
    const ok = { id: 'a'.repeat(32), title: '좋음', start: '2026-12-15T01:00:00.000Z', end: '2026-12-15T02:00:00.000Z', allDay: false, created: '2026-12-01T00:00:00Z', updated: '2026-12-01T00:00:00Z' }
    writeFileSync(join(t0.state, 'calendar-local.json'), JSON.stringify({ v: 1, events: [ok, { ...ok, id: 'nope' }, { title: '모양 틀림' }] }))
    const t = await setup([], {}, { local: true, state: t0.state })
    expect((await t.run<CalendarEventsView>('calendar.events', RANGE)).events.map((e) => e.title)).toEqual(['좋음'])
    const many = Array.from({ length: MAX_LOCAL }, (_, i) => ({ ...ok, id: i.toString(16).padStart(32, '0') }))
    writeFileSync(join(t0.state, 'calendar-local.json'), JSON.stringify({ v: 1, events: many }))
    const full = await setup([], {}, { local: true, state: t0.state })
    expect(await full.code(full.run('calendar.createEvent', { source: 'local', title: 'x', start: '2026-12-16T01:00:00Z' }))).toBe('CAL-0007')
  })

  it('회의 중: 지금 하는(종일이 아닌, 취소되지 않은) 일정이 있으면 회의 중이고, 겹치면 가장 늦게 끝나는 때까지. 살피기로 했을 때만', async () => {
    let clock = new Date(2026, 11, 14, 9, 55).getTime()
    const at = (h: number, m = 0) => new Date(2026, 11, 14, h, m).toISOString()
    const changes: (string | undefined)[] = []
    let watch = true
    const t = await setup([], {}, { local: true, now: () => clock, watchBusy: () => watch, busyChanged: (b) => changes.push(b?.until) })
    await t.run('calendar.createEvent', { source: 'local', title: SECRET_TITLE, start: at(10), end: at(11), remind: null })
    await t.run('calendar.createEvent', { source: 'local', title: '겹친 회의', start: at(10, 30), end: at(11, 30), remind: null })
    await t.run('calendar.createEvent', { source: 'local', title: '종일', start: '2026-12-14', allDay: true, remind: null })
    await t.rt.tick()
    expect(t.rt.busy()).toBeUndefined()
    clock = new Date(2026, 11, 14, 10, 5).getTime()
    await t.rt.tick()
    expect(t.rt.busy()).toEqual({ until: at(11), count: 1, holdUntil: at(11) })
    clock = new Date(2026, 11, 14, 10, 40).getTime()
    await t.rt.tick()
    expect(t.rt.busy()).toEqual({ until: at(11, 30), count: 2, holdUntil: at(11, 30) })
    // 같은 상태면 다시 알리지 않는다
    await t.rt.tick()
    clock = new Date(2026, 11, 14, 11, 30).getTime()
    await t.rt.tick()
    expect(t.rt.busy()).toBeUndefined()
    expect(changes).toEqual([at(11), at(11, 30), undefined])
    // 로그에 일정 이름이 없다
    expect(t.logs()).toContain('calendar.busy')
    expect(t.logs()).not.toContain(SECRET_TITLE)
    // 살피지 않기로 하면 회의 중이 아니다
    watch = false
    clock = new Date(2026, 11, 14, 10, 5).getTime()
    await t.rt.tick()
    expect(t.rt.busy()).toBeUndefined()
  })

  it('회의 중 알림 막기: 일정마다 끌 수 있고(만들 때·고칠 때·자세히 보기), 하는 중에 바로 풀 수 있다. 다음 회의는 그대로 막는다', async () => {
    let clock = new Date(2026, 11, 14, 9, 55).getTime()
    const at = (h: number, m = 0) => new Date(2026, 11, 14, h, m).toISOString()
    const t = await setup([plugin('gcal')], { gcal: () => ({ events: [{ id: 'g1', title: '외부 회의', start: at(13), end: at(14), allDay: false }] }) }, { local: true, now: () => clock, watchBusy: () => true })
    // 만들 때 끔: 회의 중이지만 막지 않는다
    const free = await t.run<{ event: CalendarEvent }>('calendar.createEvent', { source: 'local', title: '편한 회의', start: at(10), end: at(11), remind: null, hold: false })
    expect(free.event.hold).toBe(false)
    const kept = await t.run<{ event: CalendarEvent }>('calendar.createEvent', { source: 'local', title: SECRET_TITLE, start: at(11), end: at(12), remind: null })
    expect(kept.event.hold).toBeUndefined()
    clock = new Date(2026, 11, 14, 10, 5).getTime()
    await t.rt.tick()
    expect(t.rt.busy()).toEqual({ until: at(11), count: 1 })
    // 고칠 때 시간을 옮겨도 끈 것이 따라간다
    const moved = await t.run<{ event: CalendarEvent }>('calendar.updateEvent', { source: 'local', id: free.event.id, title: '편한 회의', start: at(10, 1), end: at(11) })
    expect(moved.event.hold).toBe(false)
    // 막는 회의를 하는 중에 바로 풀면 그 회의만 풀린다
    clock = new Date(2026, 11, 14, 11, 5).getTime()
    await t.rt.tick()
    expect(t.rt.busy()?.holdUntil).toBe(at(12))
    expect(await t.rt.unholdNow()).toBe(1)
    expect(t.rt.busy()).toEqual({ until: at(12), count: 1 })
    const listed = await t.run<CalendarEventsView>('calendar.events', RANGE)
    expect(listed.events.find((e) => e.id === kept.event.id)?.hold).toBe(false)
    // 플러그인 일정: 자세히 보기에서 끄고 다시 켠다(이 기기에만 적음)
    clock = new Date(2026, 11, 14, 13, 5).getTime()
    await t.rt.tick()
    expect(t.rt.busy()?.holdUntil).toBe(at(14))
    await t.run('calendar.setHold', { source: 'gcal', id: 'g1', start: at(13), end: at(14), hold: false })
    await t.rt.tick()
    expect(t.rt.busy()?.holdUntil).toBeUndefined()
    await t.run('calendar.setHold', { source: 'gcal', id: 'g1', start: at(13), end: at(14), hold: true })
    await t.rt.tick()
    expect(t.rt.busy()?.holdUntil).toBe(at(14))
    expect(t.commands.aiTools().some((x) => x.id === 'calendar.setHold')).toBe(false)
    // 저장 파일과 로그에 일정 이름이 없다
    expect(JSON.stringify(t.file.read())).not.toContain(SECRET_TITLE)
    expect(t.logs()).toContain('calendar.hold.set')
    expect(t.logs()).not.toContain(SECRET_TITLE)
  })

  it('알림: 내 일정은 일정마다(기본 10분 전, 종일은 전날 오전 9시), 지난 지 15분 안이면 띄우고 두 번 띄우지 않는다', async () => {
    let clock = new Date(2026, 11, 14, 8, 50).getTime()
    const t = await setup([], {}, { local: true, now: () => clock })
    const at = (h: number, m = 0, day = 14) => new Date(2026, 11, day, h, m).toISOString()
    const meet = await t.run<{ event: { id: string; remind?: number } }>('calendar.createEvent', { source: 'local', title: SECRET_TITLE, start: at(10), location: '3층' })
    expect(meet.event.remind).toBe(10)
    expect((await t.run<{ event: { remind?: number } }>('calendar.createEvent', { source: 'local', title: '휴가', start: '2026-12-20', allDay: true })).event.remind).toBe(900)
    await t.run('calendar.createEvent', { source: 'local', title: '조용히', start: at(9, 5), remind: null })
    await t.run('calendar.createEvent', { source: 'local', title: '정각', start: at(9, 30), remind: 0 })
    // 8:50: 아직 아무것도 아님
    expect(await t.rt.tick()).toBe(0)
    // 9:50: 10시 회의의 10분 전 알림
    clock = new Date(2026, 11, 14, 9, 50).getTime()
    expect(await t.rt.tick()).toBe(1)
    expect(t.reminded[0]).toMatchObject({ source: 'local', id: meet.event.id, title: SECRET_TITLE, allDay: false, location: '3층' })
    expect(t.reminded[0].link).toBe(`krillspace://event/local~${new Date(2026, 11, 14, 10).getTime()}~${meet.event.id}`)
    // 다시 살펴도, 다시 켜도 두 번 띄우지 않는다
    expect(await t.rt.tick()).toBe(0)
    const again = await setup([], {}, { local: true, state: t.state, now: () => clock })
    expect(await again.rt.tick()).toBe(0)
    // 시작 시각을 바꾸면 새 알림이 된다
    await t.run('calendar.updateEvent', { source: 'local', id: meet.event.id, title: SECRET_TITLE, start: at(9, 55) })
    expect(t.localFile.read()!.events.find((e) => e.id === meet.event.id)?.remind).toBe(10)
    expect(await t.rt.tick()).toBe(1)
    // 알림을 끈 일정은 띄우지 않고, 정각 알림은 시작할 때 띄운다
    clock = new Date(2026, 11, 14, 9, 2).getTime()
    const late = await setup([], {}, { local: true, state: t.state, now: () => clock })
    await late.rt.tick()
    expect(late.reminded.map((r) => r.title)).toEqual([])
    clock = new Date(2026, 11, 14, 9, 31).getTime()
    expect(late.reminded.length + (await late.rt.tick())).toBe(1)
    expect(late.reminded.map((r) => r.title)).toEqual(['정각'])
    // 로그에는 출처와 수만
    expect(t.logs()).toContain('calendar.reminded')
    expect(t.logs()).not.toContain(SECRET_TITLE)
  })

  it('알림: 종일 일정은 전날 오전 9시(당일 오전 9시도 고름), 이틀 지난 기록은 지운다', async () => {
    let clock = new Date(2026, 11, 14, 8, 59).getTime()
    const t = await setup([], {}, { local: true, now: () => clock })
    await t.run('calendar.createEvent', { source: 'local', title: '휴가', start: '2026-12-15', allDay: true })
    await t.run('calendar.createEvent', { source: 'local', title: '당일', start: '2026-12-14', allDay: true, remind: -540 })
    expect(await t.rt.tick()).toBe(0)
    clock = new Date(2026, 11, 14, 9, 0).getTime()
    expect(await t.rt.tick()).toBe(2)
    expect(t.reminded.map((r) => r.title).sort()).toEqual(['당일', '휴가'])
    expect(Object.keys(t.file.read()!.fired ?? {})).toHaveLength(2)
    // 사흘 뒤 다른 알림을 띄울 때 지난 기록은 지운다
    clock = new Date(2026, 11, 17, 9, 0).getTime()
    await t.run('calendar.createEvent', { source: 'local', title: '새 일정', start: new Date(2026, 11, 17, 9, 5).toISOString(), remind: 5 })
    expect(await t.rt.tick()).toBe(1)
    expect(Object.keys(t.file.read()!.fired ?? {})).toHaveLength(1)
  })

  it('알림: 플러그인 일정은 출처마다 켜고, 켠 출처만 읽어 둔다. 숨긴 출처·취소된 일정은 알리지 않는다. 내 일정에 출처 알림은 CAL-0008', async () => {
    const clock = new Date(2026, 11, 14, 9, 50).getTime()
    const ten = new Date(2026, 11, 14, 10).toISOString()
    const t = await setup([plugin('gcal'), plugin('outlook')], {
      gcal: () => ({ events: [{ id: 'g1', title: '구글 회의', start: ten, meeting: 'https://meet.example.com/x' }, { id: 'g2', title: '취소됨', start: ten, status: 'cancelled' }, { id: 'g3', title: '휴일', start: '2026-12-15', allDay: true }] }),
      outlook: () => ({ events: [{ id: 'o1', title: '아웃룩 회의', start: ten }] }),
    }, { local: true, now: () => clock })
    // 켜지 않으면 읽지도 않는다
    expect(await t.rt.tick()).toBe(0)
    expect(t.calls).toEqual([])
    const s = await t.run<CalendarSource[]>('calendar.setSource', { id: 'gcal', remind: 15 })
    expect(s[0]).toMatchObject({ id: 'gcal', remind: 15 })
    expect(s[0].remindAllDay).toBeUndefined()
    expect(await t.rt.tick()).toBe(1)
    expect(t.reminded[0]).toMatchObject({ source: 'gcal', id: 'g1', title: '구글 회의', meeting: 'https://meet.example.com/x' })
    expect(t.calls.map((c) => `${c.id}:${c.source}`)).toEqual(['plugin.gcal.events:internal'])
    // 읽어 둔 것을 5분 동안 다시 쓴다
    await t.rt.tick()
    expect(t.calls).toHaveLength(1)
    // 종일 일정 알림을 켜면 전날 오전 9시(이미 지난 지 15분이 넘어 띄우지 않음)
    await t.run('calendar.setSource', { id: 'gcal', remindAllDay: 900 })
    expect(await t.rt.tick()).toBe(0)
    // 숨긴 출처는 알리지 않는다
    await t.run('calendar.setSource', { id: 'outlook', remind: 15, shown: false })
    expect(await t.rt.tick()).toBe(0)
    expect(t.calls.map((c) => c.id)).not.toContain('plugin.outlook.events')
    // 끈다
    expect((await t.run<CalendarSource[]>('calendar.setSource', { id: 'gcal', remind: null, remindAllDay: null }))[0].remind).toBeUndefined()
    expect(t.file.read()!.sources.gcal).toEqual({})
    expect(await t.code(t.run('calendar.setSource', { id: 'local', remind: 10 }))).toBe('CAL-0008')
    expect(await t.code(t.run('calendar.setSource', { id: 'gcal', remind: 99999 }))).toBe('CORE-0002')
  })
})
