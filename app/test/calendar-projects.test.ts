// 일정과 업무를 잇는 태그(calendar/tags.ts): 붙이기·떼기, 업무로 거르기, 업무 대화의 AI가 만든 일정은 그 업무에 붙이기
import { readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { CalendarEvent, CalendarEventsView } from '../src/shared/api'
import type { AppError } from '../src/shared/codes'
import { isWritePermission, PERMISSIONS, type PluginInfo } from '../src/shared/plugins'
import { registerCalendar, type CalendarFile, type LocalCalendarFile } from '../src/main/calendar/module'
import { EventTags, MAX_TAGGED, tagsPath } from '../src/main/calendar/tags'
import { CommandRegistry, type CommandContext } from '../src/main/core/commands'
import { JsonFile } from '../src/main/core/store'
import { permissionFor, placesOf } from '../src/main/plugins/manifest'
import { readManifest } from '../src/main/plugins/manager'
import { makeStore, tmp } from './helpers'

const SHOP = 'aaaaaaaaaaaa'
const HR = 'bbbbbbbbbbbb'
const TITLE = '비밀회의-제목-4417'
const RANGE = { from: '2026-12-13T15:00:00.000Z', to: '2026-12-20T15:00:00.000Z' }
const ui: CommandContext = { opId: 'op', source: 'ui' }

const gcal: PluginInfo = {
  id: 'gcal',
  name: 'Google',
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
  commands: [{ name: 'events', command: 'plugin.gcal.events', title: '일정', readOnly: true }],
  calendar: { events: 'plugin.gcal.events' },
}

async function setup(o: { vault?: boolean } = {}) {
  const s = await makeStore({})
  const commands = new CommandRegistry(s.logger)
  commands.register({
    id: 'plugin.gcal.events',
    origin: 'plugin:gcal',
    title: '일정',
    module: 'plugin',
    readOnly: true,
    args: z.unknown(),
    run: async () => ({ events: [{ id: 'g1', title: TITLE, start: '2026-12-15T01:00:00.000Z', end: '2026-12-15T02:00:00.000Z', allDay: false }] }),
  })
  const notes = tmp()
  let vault: string | undefined = o.vault === false ? undefined : notes
  const projects = new Set(['default', SHOP, HR])
  const terms = new Map<string, string>([['agent-run1', SHOP], ['term-def', 'default']])
  let changed = 0
  registerCalendar(commands, {
    plugins: () => [gcal],
    file: new JsonFile<CalendarFile>(join(s.state, 'calendar.json'), () => ({ v: 1, sources: {} }), s.logger.module('calendar')),
    local: new JsonFile<LocalCalendarFile>(join(s.state, 'calendar-local.json'), () => ({ v: 1, events: [] }), s.logger.module('calendar')),
    log: s.logger.module('calendar'),
    changed: () => changed++,
    tags: new EventTags(() => (vault ? tagsPath(vault) : undefined)),
    projectExists: (id) => projects.has(id),
    callerProject: (ctx) => (ctx.source === 'ai' && ctx.term ? terms.get(ctx.term) : undefined),
  })
  const run = <T,>(id: string, args: unknown, ctx: CommandContext = ui) => commands.execute(id, args, ctx) as Promise<T>
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: AppError) => `${e.code}:${String(e.context?.['reason'] ?? '')}`)
  const events = (more: object = {}) => run<CalendarEventsView>('calendar.events', { ...RANGE, ...more }).then((v) => v.events)
  return { s, run, code, events, notes, projects, logs: () => JSON.stringify(s.logger.query({})), setVault: (v?: string) => (vault = v), changed: () => changed }
}

const ai = (term: string): CommandContext => ({ opId: 'op-ai', source: 'ai', term, confirm: async () => {} })

describe('일정과 업무 태그', () => {
  it('어느 출처의 일정이든 업무에 붙이고 떼며, 업무로 거르고, 안 붙은 것만 따로 본다', async () => {
    const t = await setup()
    const local = (await t.run<{ event: CalendarEvent }>('calendar.createEvent', { source: 'local', title: '내 회의', start: '2026-12-16T05:00:00.000Z' })).event
    expect(local.projects).toBeUndefined()
    expect(await t.run('calendar.tagEvent', { source: 'gcal', id: 'g1', start: '2026-12-15T01:00:00.000Z', project: SHOP })).toEqual({ projects: [SHOP] })
    expect(await t.run('calendar.tagEvent', { source: 'gcal', id: 'g1', project: HR })).toEqual({ projects: [SHOP, HR] })
    const all = await t.events()
    expect(all.find((e) => e.id === 'g1')?.projects).toEqual([SHOP, HR])
    expect((await t.events({ project: SHOP })).map((e) => e.id)).toEqual(['g1'])
    expect((await t.events({ untagged: true })).map((e) => e.id)).toEqual([local.id])
    expect(await t.run('calendar.tagEvent', { source: 'gcal', id: 'g1', project: SHOP, on: false })).toEqual({ projects: [HR] })
    expect(t.changed()).toBeGreaterThan(0)
    // 노트 폴더 안에 두고, 일정 내용(제목)은 적지 않는다. 로그에도 없다
    const text = readFileSync(join(t.notes, '.krillspace', 'calendar-projects.json'), 'utf8')
    expect(text).toContain(HR)
    expect(text).not.toContain(TITLE)
    expect(t.logs()).toContain('calendar.tagged')
    expect(t.logs()).not.toContain(TITLE)
    // 지운 업무는 보이지 않는다
    t.projects.delete(HR)
    expect((await t.events()).find((e) => e.id === 'g1')?.projects).toBeUndefined()
  })

  it('기본 업무·없는 업무·노트 폴더 없음·없는 출처에는 붙이지 않는다(CAL-0009, CAL-0002)', async () => {
    const t = await setup()
    expect(await t.code(t.run('calendar.tagEvent', { source: 'gcal', id: 'g1', project: 'default' }))).toBe('CAL-0009:default')
    expect((await t.code(t.run('calendar.tagEvent', { source: 'gcal', id: 'g1', project: 'default' }))).split(':')[0]).toBe('CAL-0009')
    expect(await t.code(t.run('calendar.tagEvent', { source: 'gcal', id: 'g1', project: 'cccccccccccc' }))).toBe('CAL-0009:project')
    expect(await t.code(t.run('calendar.tagEvent', { source: 'nope', id: 'g1', project: SHOP }))).toBe('CAL-0002:')
    t.setVault(undefined)
    expect(await t.code(t.run('calendar.tagEvent', { source: 'gcal', id: 'g1', project: SHOP }))).toBe('CAL-0009:vault')
    // 노트 폴더가 없어도 일정은 그대로 보인다
    expect((await t.events()).map((e) => e.id)).toEqual(['g1'])
    // project를 준 만들기는 붙일 수 없으면 만들지 않는다
    expect(await t.code(t.run('calendar.createEvent', { source: 'local', title: 'x', start: '2026-12-16T05:00:00.000Z', project: SHOP }))).toBe('CAL-0009:vault')
    expect((await t.events({ source: 'local' })).length).toBe(0)
  })

  it('업무 대화의 AI가 만든 일정은 그 업무에 붙고, 기본 업무의 AI가 만든 것은 붙지 않는다. project로 정할 수도 있다', async () => {
    const t = await setup()
    const a = (await t.run<{ event: CalendarEvent }>('calendar.createEvent', { source: 'local', title: '납품 마감', start: '2026-12-18', allDay: true }, ai('agent-run1'))).event
    expect(a.projects).toEqual([SHOP])
    const b = (await t.run<{ event: CalendarEvent }>('calendar.createEvent', { source: 'local', title: '점심', start: '2026-12-17T03:00:00.000Z' }, ai('term-def'))).event
    expect(b.projects).toBeUndefined()
    const c = (await t.run<{ event: CalendarEvent }>('calendar.createEvent', { source: 'local', title: '면접', start: '2026-12-17T05:00:00.000Z', project: HR }, ai('agent-run1'))).event
    expect(c.projects).toEqual([HR])
    expect((await t.events({ project: SHOP })).map((e) => e.title)).toEqual(['납품 마감'])
    // 일정을 지우면 태그도 지운다
    await t.run('calendar.deleteEvent', { source: 'local', id: a.id })
    expect(readFileSync(join(t.notes, '.krillspace', 'calendar-projects.json'), 'utf8')).not.toContain(a.id.slice(0, 8))
    expect((await t.events({ project: SHOP })).length).toBe(0)
  })

  it('밖에서 바뀐 태그 파일을 다시 읽고, 틀린 파일은 빈 것으로 보며, 한도를 넘으면 이른 일정부터 지운다', () => {
    const dir = tmp()
    const path = tagsPath(dir)
    const tags = new EventTags(() => path)
    expect(tags.set('gcal', 'x', '2026-01-01', SHOP, true)).toEqual([SHOP])
    const other = new EventTags(() => path)
    expect(other.of('gcal', 'x')).toEqual([SHOP])
    other.set('gcal', 'x', undefined, HR, true)
    expect(tags.of('gcal', 'x')).toEqual([SHOP, HR])
    // 바뀐 시각이 그대로여도(윈도우에서 막 쓴 파일) 크기가 달라졌으면 다시 읽는다
    const at = 1_700_000_000
    utimesSync(path, at, at)
    expect(tags.of('gcal', 'x')).toEqual([SHOP, HR])
    writeFileSync(path, '{틀림')
    utimesSync(path, at, at)
    expect(statSync(path).mtimeMs).toBe(at * 1000)
    expect(tags.of('gcal', 'x')).toEqual([])
    for (let i = 0; i < MAX_TAGGED + 2; i++) tags.set('gcal', `e${i}`, `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z#${String(i).padStart(5, '0')}`, SHOP, true)
    expect(tags.count()).toBe(MAX_TAGGED)
  }, 60_000)

  it('플러그인은 calendar.tag 권한으로 붙인다(일정 쓰기 권한과 따로)', () => {
    expect(permissionFor({ id: 'calendar.tagEvent', module: 'calendar', readOnly: false })).toBe('calendar.tag')
    expect(permissionFor({ id: 'calendar.createEvent', module: 'calendar', readOnly: false })).toBe('calendar.write')
    expect(Object.keys(PERMISSIONS)).toContain('calendar.tag')
    expect(isWritePermission('calendar.tag')).toBe(true)
  })

  it('기본 제공 "일정·마감" 플러그인: 위젯과 입력 칸 창뿐이고, 일정 읽기·업무 붙이기·업무 목록 읽기만 한다', () => {
    const root = join(__dirname, '..', 'resources', 'plugins', 'deadlines')
    const m = readManifest(root)
    expect(m.permissions).toEqual(['calendar.read', 'calendar.tag', 'projects.read'])
    expect(Object.keys(placesOf(m)).sort()).toEqual(['composer', 'threadWidget'])
    expect(m.main).toBeUndefined()
    const js = ['common.js', 'widget.js', 'free.js'].map((f) => readFileSync(join(root, f), 'utf8')).join('\n')
    expect(new Set([...js.matchAll(/call\('([a-zA-Z.]+)'/g)].map((x) => x[1]))).toEqual(new Set(['krillspace.locale', 'krillspace.storage.get', 'krillspace.storage.set', 'ai.projects', 'calendar.events', 'calendar.tagEvent']))
    expect(js).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/)
    // 원본과 빌드한 것이 같다
    for (const f of ['plugin.json', 'widget.js', 'free.js', 'common.js']) expect(readFileSync(join(root, f), 'utf8')).toBe(readFileSync(join(__dirname, '..', 'plugins-src', 'deadlines', f), 'utf8'))
  })
})
