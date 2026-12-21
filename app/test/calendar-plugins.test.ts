// 기본 제공 일정 플러그인(Google Calendar, Outlook)의 코드 부분을 따로 돌려 본다.
// 만든 main.js를 Node의 vm에서 돌리고, krillspace 객체를 가짜로 준다(서비스의 답은 공식 문서의 모양을 흉내 낸 것. 실제 서비스에는 닿지 않는다).
// 실제 계정으로 해 보는 것은 "실제 연결 시험"에서 한다.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { readManifest } from '../src/main/plugins/manager'
import { placesOf } from '../src/main/plugins/manifest'
import { PLUGIN_OPEN_LINK } from '../src/shared/plugins'
import { buildPlugins, BUILTINS, CALENDARS } from '../scripts/build-plugins'
import { tmp } from './helpers'

const ROOT = join(__dirname, '..')
const BUILT = join(ROOT, 'resources', 'plugins')

interface Req {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  auth?: string
}

function load(id: 'gcal' | 'outlook' | 'github' | 'atlassian', reply: (r: Req) => { status: number; body: unknown }, o: { signedIn?: boolean; stored?: Record<string, unknown>; keySet?: boolean } = {}) {
  const handlers = new Map<string, (args: unknown, meta?: unknown) => Promise<unknown>>()
  const requests: Req[] = []
  let ready = false
  const krillspace = {
    handle: (name: string, fn: (args: unknown, meta?: unknown) => Promise<unknown>) => handlers.set(name, fn),
    ready: () => (ready = true),
    call: async (command: string, args: Record<string, unknown>) => {
      if (command === 'krillspace.locale') return { lang: 'ko' }
      if (command === 'krillspace.storage.get') return o.stored?.[args['key'] as string] ?? null
      if (command === 'krillspace.oauth.status') return { signedIn: o.signedIn ?? true }
      if (command === 'krillspace.keys.status') return { set: o.keySet ?? true }
      if (command === 'krillspace.http.request') {
        const r = args as unknown as Req
        requests.push(r)
        const out = reply(r)
        return { status: out.status, headers: {}, body: typeof out.body === 'string' ? out.body : JSON.stringify(out.body) }
      }
      throw { code: 'PLUGIN-0006', message: 'denied' }
    },
  }
  vm.runInNewContext(readFileSync(join(BUILT, id, 'main.js'), 'utf8'), { krillspace, URL, URLSearchParams, console }, { filename: `${id}/main.js` })
  expect(ready).toBe(true)
  const run = (name: string, args: unknown = {}, meta?: { source: string }) => handlers.get(name)!(args, meta)
  const fails = async (name: string, args: unknown = {}, meta?: { source: string }) => {
    try {
      await run(name, args, meta)
    } catch (e) {
      return (e as Error).message
    }
    return 'ok'
  }
  return { run, fails, requests, names: [...handlers.keys()] }
}

describe('일정 플러그인 묶음', () => {
  it('원본에서 만든 것과 resources/plugins가 같다(npm run build:plugins)', () => {
    const out = tmp()
    const files = buildPlugins(ROOT, out)
    for (const f of files) expect(readFileSync(join(out, f), 'utf8'), f).toBe(readFileSync(join(BUILT, f), 'utf8'))
    for (const id of BUILTINS) expect(readdirSync(join(BUILT, id)).sort()).toEqual(readdirSync(join(out, id)).sort())
  })

  it('설명서가 앱의 규칙을 지키고, 명령은 화면과 같다', () => {
    for (const id of CALENDARS) {
      const m = readManifest(join(BUILT, id))
      expect(m.id).toBe(id)
      expect(m.commands.map((c) => [c.name, c.readOnly])).toEqual([
        ['status', true],
        ['calendars', true],
        ['events', true],
        ['createEvent', false],
        ['tasks', true],
        ['createTask', false],
        ['updateTask', false],
        ['files', true],
        ...(id === 'gcal' ? [['fileText', true]] : []),
      ])
      expect(m.files).toEqual({ search: 'files' })
      // 할 일 출처: 읽기 명령과 쓰기 명령을 밝힌다(앱의 할 일 목록에 모인다)
      expect(m.tasks).toEqual({ list: 'tasks', create: 'createTask', update: 'updateTask' })
      // 앱의 데이터는 노트 만들기만. 나머지는 그 서비스의 출처뿐
      expect(m.permissions.filter((p) => !p.startsWith('net:'))).toEqual(['notes.write'])
      const l = load(id, () => ({ status: 200, body: {} }))
      expect(l.names.sort()).toEqual(m.commands.map((c) => c.name).sort())
    }
  })
})

describe('Google Calendar', () => {
  const items = {
    items: [
      { id: 'b', summary: '점심', start: { dateTime: '2026-12-14T03:00:00Z' }, end: { dateTime: '2026-12-14T04:00:00Z' }, attendees: [{ email: 'kim@example.com', displayName: '김', responseStatus: 'accepted' }], hangoutLink: 'https://meet.google.com/abc' },
      { id: 'a', summary: '휴가', start: { date: '2026-12-14' }, end: { date: '2026-12-15' }, organizer: { email: 'me@example.com' } },
      { id: 'c', summary: '취소됨', status: 'cancelled', start: { dateTime: '2026-12-15T01:00:00Z' }, end: { dateTime: '2026-12-15T02:00:00Z' } },
      { id: 'd', start: { dateTime: '2026-12-15T05:00:00+09:00' }, end: { dateTime: '2026-12-15T06:00:00+09:00' }, location: '3층 회의실' },
    ],
  }

  it('일정을 읽어 같은 모양으로 고치고 시작 순으로 준다', async () => {
    const l = load('gcal', () => ({ status: 200, body: items }))
    const r = (await l.run('events', { from: '2026-12-14T00:00:00Z', to: '2026-12-21T00:00:00Z' })) as { count: number; events: { id: string; title: string; start: string; allDay: boolean; attendees: unknown[]; meeting: string; location: string }[]; truncated: boolean }
    // 고른 캘린더가 없으면 캘린더 목록을 먼저 읽는다(켜 둔 것이 없으면 기본 캘린더)
    expect(new URL(l.requests[0].url).pathname).toBe('/calendar/v3/users/me/calendarList')
    const req = l.requests[1]
    expect(req.auth).toBe('google')
    const u = new URL(req.url)
    expect(u.origin + u.pathname).toBe('https://www.googleapis.com/calendar/v3/calendars/primary/events')
    expect(u.searchParams.get('timeMin')).toBe('2026-12-14T00:00:00.000Z')
    expect(u.searchParams.get('singleEvents')).toBe('true')
    expect(r.truncated).toBe(false)
    expect(r.events.map((e) => e.id)).toEqual(['a', 'b', 'd'])
    expect(r.events[0]).toMatchObject({ allDay: true, start: '2026-12-14', title: '휴가' })
    expect(r.events[1]).toMatchObject({ start: '2026-12-14T03:00:00.000Z', meeting: 'https://meet.google.com/abc', attendees: [{ name: '김', email: 'kim@example.com', response: 'accepted' }] })
    expect(r.events[2]).toMatchObject({ title: '(제목 없음)', start: '2026-12-14T20:00:00.000Z', location: '3층 회의실' })
    const q = (await l.run('events', { from: '2026-12-14T00:00:00Z', to: '2026-12-21T00:00:00Z', query: '회의실', includeCancelled: true })) as { events: { id: string }[] }
    expect(q.events.map((e) => e.id)).toEqual(['d'])
  })

  it('고른 캘린더를 모두 읽고, 다음 쪽을 따라간다', async () => {
    const l = load(
      'gcal',
      (r) => {
        const u = new URL(r.url)
        if (u.pathname.includes('work') && !u.searchParams.get('pageToken')) return { status: 200, body: { items: [items.items[0]], nextPageToken: 'p2' } }
        return { status: 200, body: { items: [] } }
      },
      { stored: { calendars: ['primary', 'work@group.calendar.google.com'] } },
    )
    await l.run('events', {})
    expect(l.requests.map((r) => decodeURIComponent(new URL(r.url).pathname.split('/')[4]) + (new URL(r.url).searchParams.get('pageToken') ?? ''))).toEqual(['primary', 'work@group.calendar.google.com', 'work@group.calendar.google.comp2'])
  })

  it('고른 적이 없으면 Google에서 켜 둔 캘린더를 모두 읽고, 하나가 막혀도 나머지를 준다', async () => {
    const list = { items: [{ id: 'me@example.com', summary: '나', primary: true, selected: true, accessRole: 'owner' }, { id: 'doist', summary: 'Todoist', selected: true, accessRole: 'reader' }, { id: 'off', summary: '꺼 둔 것', accessRole: 'reader' }, { id: 'gone', summary: '막힌 것', selected: true, accessRole: 'reader' }] }
    const l = load('gcal', (r) => {
      const u = new URL(r.url)
      if (u.pathname.endsWith('/calendarList')) return { status: 200, body: list }
      if (u.pathname.includes('/gone/')) return { status: 404, body: { error: { message: 'Not Found' } } }
      return { status: 200, body: u.pathname.includes('doist') ? { items: [items.items[0]] } : { items: [] } }
    })
    const r = (await l.run('events', {})) as { failedCalendars: number; count: number }
    expect(l.requests.map((q) => decodeURIComponent(new URL(q.url).pathname.split('/')[4]))).toEqual(['me', 'me@example.com', 'doist', 'gone'])
    expect(r).toMatchObject({ failedCalendars: 1, count: 1 })
    expect(((await l.run('calendars')) as { calendars: { id: string; shown: boolean }[] }).calendars.map((c) => `${c.id}:${c.shown}`)).toEqual(['me@example.com:true', 'doist:true', 'off:false', 'gone:true'])
    // 목록은 기억해 두고 다시 읽지 않는다. 모두 막히면 오류
    const only = load('gcal', (q) => (new URL(q.url).pathname.endsWith('/calendarList') ? { status: 200, body: { items: [list.items[3], { ...list.items[3], id: 'gone2' }] } } : { status: 404, body: { error: { message: 'Not Found' } } }))
    expect(await only.fails('events', {})).toContain('404')
  })

  it('일정을 만든다. 초대 메일은 notify일 때만', async () => {
    const l = load('gcal', (r) => ({ status: 200, body: { id: 'new', summary: JSON.parse(r.body!).summary, start: { dateTime: '2026-12-20T05:00:00Z' }, end: { dateTime: '2026-12-20T06:00:00Z' } } }))
    const r = (await l.run('createEvent', { title: ' 주간 회의 ', start: '2026-12-20T05:00:00Z', end: '2026-12-20T06:00:00Z', attendees: ['lee@example.com'], location: '온라인' })) as { event: { id: string; title: string } }
    expect(r.event).toMatchObject({ id: 'new', title: '주간 회의' })
    const req = l.requests[0]
    expect(req.method).toBe('POST')
    expect(new URL(req.url).searchParams.get('sendUpdates')).toBe('none')
    expect(JSON.parse(req.body!)).toMatchObject({ summary: '주간 회의', location: '온라인', start: { dateTime: '2026-12-20T05:00:00.000Z' }, attendees: [{ email: 'lee@example.com' }] })
    await l.run('createEvent', { title: '휴가', start: '2026-12-24', allDay: true, notify: true })
    expect(new URL(l.requests[1].url).searchParams.get('sendUpdates')).toBe('all')
    expect(JSON.parse(l.requests[1].body!)).toMatchObject({ start: { date: '2026-12-24' }, end: { date: '2026-12-25' } })
  })

  it('잘못된 입력과 로그인 전, 서비스 오류를 글로 알린다', async () => {
    const l = load('gcal', () => ({ status: 403, body: { error: { code: 403, message: 'Calendar API has not been used' } } }))
    expect(await l.fails('events', {})).toContain('서비스 오류 403: Calendar API has not been used')
    expect(await l.fails('events', { days: 63 })).toContain('days')
    expect(await l.fails('events', { from: '어제' })).toContain('from')
    expect(await l.fails('createEvent', { title: 'x', start: '2026-12-20T06:00:00Z', end: '2026-12-20T05:00:00Z' })).toContain('end')
    expect(await l.fails('createEvent', { title: 'x', start: '2026-12-20T06:00:00Z', attendees: ['not-an-email'] })).toContain('attendees')
    expect(await l.fails('createEvent', { start: '2026-12-20T06:00:00Z' })).toContain('title')
    const out = load('gcal', () => ({ status: 200, body: {} }), { signedIn: false })
    expect(await out.fails('events', {})).toContain('PLUGIN-0021')
    expect(out.requests).toHaveLength(0)
    expect(await out.run('status')).toMatchObject({ provider: 'Google Calendar', configured: false, signedIn: false })
  })
})

describe('Outlook', () => {
  it('calendarView를 시간대와 함께 읽고 nextLink를 따라간다', async () => {
    const pages: Record<string, unknown> = {
      first: {
        value: [
          { id: 'x', subject: '설계 검토', isAllDay: false, start: { dateTime: '2026-12-14T05:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-12-14T06:00:00.0000000', timeZone: 'UTC' }, attendees: [{ emailAddress: { name: '박', address: 'park@example.com' }, status: { response: 'tentativelyAccepted' } }], onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/x' }, organizer: { emailAddress: { name: '나' } } },
        ],
        '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=1',
      },
      second: { value: [{ id: 'y', subject: '공휴일', isAllDay: true, start: { dateTime: '2026-12-25T00:00:00.0000000', timeZone: 'Asia/Seoul' }, end: { dateTime: '2026-12-26T00:00:00.0000000', timeZone: 'Asia/Seoul' }, isCancelled: false, showAs: 'free' }] },
    }
    const l = load('outlook', (r) => ({ status: 200, body: r.url.includes('$skip') ? pages['second'] : pages['first'] }))
    const r = (await l.run('events', { from: '2026-12-14T00:00:00Z', days: 14 })) as { events: Record<string, unknown>[] }
    expect(l.requests).toHaveLength(2)
    expect(l.requests[0].auth).toBe('microsoft')
    expect(new URL(l.requests[0].url).pathname).toBe('/v1.0/me/calendarView')
    expect(l.requests[0].headers?.['Prefer']).toMatch(/^outlook\.timezone=".+"$/)
    expect(r.events[0]).toMatchObject({ id: 'x', title: '설계 검토', start: '2026-12-14T05:00:00.000Z', meeting: 'https://teams.microsoft.com/l/x', organizer: '나', attendees: [{ name: '박', email: 'park@example.com', response: 'tentativelyAccepted' }] })
    expect(r.events[1]).toMatchObject({ id: 'y', allDay: true, start: '2026-12-25', end: '2026-12-26' })
  })

  it('다른 출처의 nextLink는 따라가지 않는다', async () => {
    const l = load('outlook', () => ({ status: 200, body: { value: [], '@odata.nextLink': 'https://evil.example.com/steal' } }))
    await l.run('events', {})
    expect(l.requests).toHaveLength(1)
  })

  it('고른 캘린더는 me/calendars/<ID>로 읽는다', async () => {
    const l = load('outlook', () => ({ status: 200, body: { value: [] } }), { stored: { calendars: ['default', 'AAMk=='] } })
    await l.run('events', {})
    expect(l.requests.map((r) => new URL(r.url).pathname)).toEqual(['/v1.0/me/calendarView', '/v1.0/me/calendars/AAMk%3D%3D/calendarView'])
  })

  it('일정을 만든다. 참석자가 있으면 notify를 받아야 한다(Graph는 초대를 반드시 보냄)', async () => {
    const l = load('outlook', () => ({ status: 201, body: { id: 'n', subject: '1:1', isAllDay: false, start: { dateTime: '2026-12-20T05:00:00', timeZone: 'UTC' }, end: { dateTime: '2026-12-20T05:30:00', timeZone: 'UTC' } } }))
    expect(await l.fails('createEvent', { title: '1:1', start: '2026-12-20T05:00:00Z', attendees: ['a@example.com'] })).toContain('notify')
    expect(l.requests).toHaveLength(0)
    const r = (await l.run('createEvent', { title: '1:1', start: '2026-12-20T05:00:00Z', attendees: ['a@example.com'], notify: true })) as { event: Record<string, unknown> }
    expect(r.event).toMatchObject({ id: 'n', start: '2026-12-20T05:00:00.000Z', end: '2026-12-20T05:30:00.000Z' })
    const body = JSON.parse(l.requests[0].body!)
    expect(body).toMatchObject({ subject: '1:1', isAllDay: false, start: { dateTime: '2026-12-20T05:00:00.000', timeZone: 'UTC' }, end: { dateTime: '2026-12-20T05:30:00.000', timeZone: 'UTC' }, attendees: [{ emailAddress: { address: 'a@example.com' }, type: 'required' }] })
    expect(new URL(l.requests[0].url).pathname).toBe('/v1.0/me/events')
  })

  it('캘린더 목록의 기본 캘린더는 default로 준다', async () => {
    const l = load('outlook', () => ({ status: 200, body: { value: [{ id: 'AA', name: '일정', isDefaultCalendar: true }, { id: 'BB', name: '팀', canEdit: false }] } }))
    expect(await l.run('calendars')).toEqual({
      calendars: [
        { id: 'default', name: '일정', primary: true, shown: true, color: '', canWrite: true },
        { id: 'BB', name: '팀', primary: false, shown: false, color: '', canWrite: false },
      ],
    })
  })
})

describe('할 일(Google Tasks, Microsoft To Do)', () => {
  it('Google Tasks: 목록마다 읽고 빈 줄은 빼며, id는 목록~할 일, 끝낸 것은 done일 때만 청한다', async () => {
    const l = load('gcal', (r) => {
      const u = new URL(r.url)
      if (u.pathname === '/tasks/v1/users/@me/lists') return { status: 200, body: { items: [{ id: 'L1', title: '내 할 일' }, { id: 'L2', title: '일' }] } }
      if (u.pathname === '/tasks/v1/lists/L1/tasks') return { status: 200, body: { items: [{ id: 't1', title: '보고서', status: 'needsAction', due: '2026-12-20T00:00:00.000Z', notes: '메모', updated: '2026-12-13T01:00:00.000Z' }, { id: 'blank', title: '' }] } }
      return { status: 200, body: { items: [{ id: 't2', title: '끝낸 일', status: 'completed' }] } }
    })
    const r = (await l.run('tasks', {})) as { tasks: { id: string; title: string; done: boolean; due?: string; list?: string }[] }
    expect(r.tasks).toEqual([
      { id: 'L1~t1', title: '보고서', done: false, due: '2026-12-20', notes: '메모', link: undefined, list: '내 할 일', updated: '2026-12-13T01:00:00.000Z' },
      { id: 'L2~t2', title: '끝낸 일', done: true, due: undefined, notes: undefined, link: undefined, list: '일', updated: undefined },
    ])
    expect(new URL(l.requests[1].url).searchParams.get('showCompleted')).toBe('false')
    await l.run('tasks', { done: true })
    expect(new URL(l.requests.at(-1)!.url).searchParams.get('showCompleted')).toBe('true')
    // 모든 요청에 앱이 로그인 토큰을 붙이도록 auth를 밝힌다
    expect(l.requests.every((x) => x.auth === 'google')).toBe(true)
  })

  it('Google Tasks: 만들기는 첫 목록에, 링크는 메모 끝에. 끝냄을 되돌리면 끝낸 때도 지운다', async () => {
    const l = load('gcal', (r) => {
      const u = new URL(r.url)
      if (u.pathname === '/tasks/v1/users/@me/lists') return { status: 200, body: { items: [{ id: 'L1', title: '내 할 일' }] } }
      return { status: 200, body: { id: 'n1', title: JSON.parse(r.body ?? '{}').title ?? '보고서', status: 'needsAction' } }
    })
    const made = (await l.run('createTask', { title: '회의록 정리', due: '2026-12-20', link: 'krillspace://note/abc' })) as { task: { id: string } }
    expect(made.task.id).toBe('L1~n1')
    const post = l.requests.find((x) => x.method === 'POST')!
    expect(new URL(post.url).pathname).toBe('/tasks/v1/lists/L1/tasks')
    expect(JSON.parse(post.body!)).toEqual({ title: '회의록 정리', notes: 'krillspace://note/abc', due: '2026-12-20T00:00:00.000Z' })
    await l.run('updateTask', { id: 'L1~n1', done: false, due: null })
    const patch = l.requests.find((x) => x.method === 'PATCH')!
    expect(new URL(patch.url).pathname).toBe('/tasks/v1/lists/L1/tasks/n1')
    expect(JSON.parse(patch.body!)).toEqual({ status: 'needsAction', completed: null, due: null })
    // 입력 확인: 날짜 모양, ID 모양
    expect(await l.fails('createTask', { title: 'x', due: '12/20' })).toContain('YYYY-MM-DD')
    expect(await l.fails('updateTask', { id: 'nolist', done: true })).toContain('ID')
    expect(await l.fails('createTask', { title: '' })).not.toBe('ok')
  })

  it('예전에 할 일 권한 없이 로그인했으면(403) 다시 로그인하라고 알린다', async () => {
    const l = load('gcal', () => ({ status: 403, body: { error: { message: 'Request had insufficient authentication scopes.' } } }))
    expect(await l.fails('tasks')).toContain('다시 로그인')
  })

  it('Microsoft To Do: 끝내지 않은 것만 거르고, HTML 본문은 글만, 만들기는 기본 목록에', async () => {
    const l = load('outlook', (r) => {
      const u = new URL(r.url)
      if (u.pathname === '/v1.0/me/todo/lists') return { status: 200, body: { value: [{ id: 'A', displayName: '작업', wellknownListName: 'none' }, { id: 'B', displayName: 'Tasks', wellknownListName: 'defaultList' }] } }
      if (r.method === 'POST') return { status: 201, body: { id: 'n', title: '새 일', status: 'notStarted' } }
      if (u.pathname === '/v1.0/me/todo/lists/A/tasks') return { status: 200, body: { value: [{ id: 'x', title: '발표 준비', status: 'notStarted', body: { contentType: 'html', content: '<p>자료&nbsp;모으기<br>슬라이드</p>' }, dueDateTime: { dateTime: '2026-12-21T00:00:00.0000000', timeZone: 'UTC' } }] } }
      return { status: 200, body: { value: [] } }
    })
    const r = (await l.run('tasks', {})) as { tasks: { id: string; notes?: string; due?: string; list?: string }[] }
    expect(r.tasks).toEqual([{ id: 'A~x', title: '발표 준비', done: false, due: '2026-12-21', notes: '자료 모으기\n슬라이드', list: '작업', updated: undefined }])
    expect(new URL(l.requests[1].url).searchParams.get('$filter')).toBe("status ne 'completed'")
    const made = (await l.run('createTask', { title: '새 일' })) as { task: { id: string } }
    expect(made.task.id).toBe('B~n')
    await l.run('updateTask', { id: 'B~n', done: true })
    const patch = l.requests.find((x) => x.method === 'PATCH')!
    expect(new URL(patch.url).pathname).toBe('/v1.0/me/todo/lists/B/tasks/n')
    expect(JSON.parse(patch.body!)).toEqual({ status: 'completed' })
    expect(l.requests.every((x) => x.auth === 'microsoft')).toBe(true)
  })
})

describe('요청 현황판', () => {
  it('설명서: 채널 탭 하나뿐이고 채팅 읽기만 한다(코드도, 쓰기·바깥 요청 권한도 없다)', () => {
    const m = readManifest(join(BUILT, 'requests'))
    expect(m.permissions).toEqual(['chat.read'])
    expect(Object.keys(placesOf(m))).toEqual(['channelTab'])
    expect(m.main).toBeUndefined()
    expect(m.commands).toEqual([])
    // 화면이 부르는 앱 명령은 읽기 하나, 받는 글은 textContent로만 그린다
    const js = readFileSync(join(BUILT, 'requests', 'board.js'), 'utf8')
    expect([...js.matchAll(/call\('([a-z.]+)'/gi)].map((x) => x[1])).toEqual(['chat.requests'])
    expect(js).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/)
  })

  it('앱 링크 열기(open): 노트·공유 노트·채널·메시지의 링크만 받는다', () => {
    const ws = 'a'.repeat(32)
    for (const ok of [`krillspace://msg/${ws}~${'Zz0_-'.repeat(8)}abc`, `krillspace://channel/${ws}~${'b'.repeat(32)}`, `krillspace://wsnote/${ws}~${'c'.repeat(32)}`, 'krillspace://note/n-1_a.b']) expect(PLUGIN_OPEN_LINK.test(ok), ok).toBe(true)
    expect(PLUGIN_OPEN_LINK.exec(`krillspace://msg/${ws}~x`)![1]).toBe(ws)
    expect(PLUGIN_OPEN_LINK.exec('krillspace://note/n1')![1]).toBeUndefined()
    for (const bad of ['https://example.com', 'krillspace://file/abc', 'krillspace://term/t0123456789ab', `krillspace://msg/${ws}`, `krillspace://msg/short~x`, `krillspace://msg/${ws}~x y`, `krillspace://msg/${ws}~x\nkrillspace://note/n1`, 'krillspace://note/../x/y']) expect(PLUGIN_OPEN_LINK.test(bad), bad).toBe(false)
  })
})

describe('GitHub', () => {
  const hit = (n: number, repo: string, title: string, pr = true) => ({ number: n, title, state: 'open', repository_url: `https://api.github.com/repos/${repo}`, html_url: `https://github.com/${repo}/${pr ? 'pull' : 'issues'}/${n}`, user: { login: 'kim' }, labels: [{ name: 'bug' }], updated_at: '2026-12-13T01:00:00Z', ...(pr ? { pull_request: {} } : {}) })

  it('설명서: 앱의 데이터는 노트 만들기만, 할 일 출처는 읽기만, 쓰기 명령은 승인을 받는다', () => {
    const m = readManifest(join(BUILT, 'github'))
    expect(m.permissions).toEqual(['notes.write', 'net:https://github.com', 'net:https://api.github.com'])
    expect(m.tasks).toEqual({ list: 'tasks' })
    expect(m.commands.filter((c) => !c.readOnly).map((c) => c.name)).toEqual(['comment', 'createIssue'])
    const l = load('github', () => ({ status: 200, body: {} }))
    expect(l.names.sort()).toEqual(m.commands.map((c) => c.name).sort())
  })

  it('내 일: 세 묶음을 검색하고, 할 일 목록에는 검토 요청과 맡긴 것을 겹치지 않게 준다', async () => {
    const l = load('github', (r) => {
      const q = new URL(r.url).searchParams.get('q') ?? ''
      if (q.includes('review-requested')) return { status: 200, body: { total_count: 1, items: [hit(7, 'acme/web', '로그인 고침')] } }
      if (q.includes('assignee')) return { status: 200, body: { total_count: 2, items: [hit(7, 'acme/web', '로그인 고침'), hit(9, 'acme/api', '느린 검색', false)] } }
      return { status: 200, body: { total_count: 0, items: [] } }
    })
    const w = (await l.run('myWork', {})) as Record<string, { ref: string; kind: string; labels: string[] }[]>
    expect(w.review.map((x) => [x.ref, x.kind])).toEqual([['acme/web#7', 'pr']])
    expect(w.assigned[1]).toMatchObject({ ref: 'acme/api#9', kind: 'issue', labels: ['bug'] })
    expect(l.requests.every((x) => x.auth === 'github' && x.headers?.['X-GitHub-Api-Version'] === '2022-11-28')).toBe(true)
    const t = (await l.run('tasks', {})) as { tasks: { id: string; title: string; link: string; list: string }[] }
    expect(t.tasks.map((x) => [x.id, x.title, x.list])).toEqual([
      ['acme/web#7', '검토: 로그인 고침', 'acme/web'],
      ['acme/api#9', '느린 검색', 'acme/api'],
    ])
    expect(((await l.run('tasks', { done: true })) as { tasks: unknown[] }).tasks).toEqual([])
  })

  it('이슈 읽기·댓글·이슈 만들기와 입력 확인', async () => {
    const l = load('github', (r) => {
      const u = new URL(r.url)
      if (r.method === 'POST' && u.pathname.endsWith('/comments')) return { status: 201, body: { html_url: 'https://github.com/acme/web/pull/7#issuecomment-1' } }
      if (r.method === 'POST') return { status: 201, body: hit(10, 'acme/web', JSON.parse(r.body!).title, false) }
      if (u.pathname.endsWith('/comments')) return { status: 200, body: [{ user: { login: 'lee' }, created_at: '2026-12-12T00:00:00Z', body: '확인했어요', html_url: 'https://github.com/c/1' }] }
      return { status: 200, body: { ...hit(7, 'acme/web', '로그인 고침'), body: '본문' } }
    })
    const it1 = (await l.run('item', { ref: 'https://github.com/acme/web/pull/7' })) as { item: { ref: string }; body: string; comments: { author: string }[] }
    expect([it1.item.ref, it1.body, it1.comments[0].author]).toEqual(['acme/web#7', '본문', 'lee'])
    expect(new URL(l.requests[0].url).pathname).toBe('/repos/acme/web/issues/7')
    await l.run('comment', { ref: 'acme/web#7', body: 'LGTM' })
    const post = l.requests.find((x) => x.method === 'POST')!
    expect([new URL(post.url).pathname, JSON.parse(post.body!)]).toEqual(['/repos/acme/web/issues/7/comments', { body: 'LGTM' }])
    expect(((await l.run('createIssue', { repo: 'acme/web', title: '새 이슈', labels: ['bug'] })) as { item: { ref: string } }).item.ref).toBe('acme/web#10')
    expect(await l.fails('item', { ref: 'acme/web' })).toContain('owner/repo#123')
    expect(await l.fails('item', { ref: 'https://evil.example/acme/web/pull/7' })).toContain('owner/repo#123')
    expect(await l.fails('createIssue', { repo: 'acme', title: 'x' })).toContain('owner/repo')
    expect(await l.fails('comment', { ref: 'acme/web#7', body: '' })).not.toBe('ok')
  })

  it('로그인 전이면 PLUGIN-0021, 서비스 오류는 그 글과 함께', async () => {
    expect(await load('github', () => ({ status: 200, body: {} }), { signedIn: false }).fails('myWork')).toContain('PLUGIN-0021')
    expect(await load('github', () => ({ status: 422, body: { message: 'Validation Failed' } })).fails('search', { query: 'is:pr' })).toContain('Validation Failed')
  })
})

describe('Atlassian', () => {
  const SITE = { site: 'https://acme.atlassian.net' }
  const issue = (key: string, summary: string) => ({ key, fields: { summary, status: { name: '진행 중' }, issuetype: { name: '작업' }, project: { key: key.split('-')[0] }, priority: { name: 'High' }, assignee: { displayName: '김' }, updated: '2026-12-15T01:00:00.000+0900' } })
  const adf = (t: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })

  it('설명서: 회사 주소 아래 모두에만 요청하고, API 키는 앱이 붙이며, 쓰기 명령은 승인을 받는다', () => {
    const m = readManifest(join(BUILT, 'atlassian'))
    expect(m.spec).toBe(7)
    expect(m.permissions).toEqual(['notes.write', 'net:https://*.atlassian.net'])
    expect(m.keys).toEqual({ atlassian: { title: 'Atlassian', user: 'Email' } })
    expect(m.tasks).toEqual({ list: 'tasks' })
    expect(m.files).toEqual({ search: 'files' })
    expect(m.commands.filter((c) => !c.readOnly).map((c) => c.name)).toEqual(['comment', 'createIssue', 'createPage', 'updatePage', 'trashPage'])
    // 작업 탭 자리가 없으므로 업무·대화의 플러그인 목록에는 나오지 않는다
    expect(Object.keys(placesOf(m)).sort()).toEqual(['app', 'settings'])
    const l = load('atlassian', () => ({ status: 200, body: {} }), { stored: SITE })
    expect(l.names.sort()).toEqual(m.commands.map((c) => c.name).sort())
  })

  it('상태: 주소·키가 없으면 묻지 않고, 있으면 내 이름을 읽는다. 받지 않은 키는 알아듣게 알린다', async () => {
    const none = load('atlassian', () => ({ status: 200, body: {} }))
    expect(await none.run('status')).toEqual({ provider: 'Atlassian', site: '', keySet: true, signedIn: false, name: '' })
    expect(none.requests).toHaveLength(0)
    expect(await none.fails('myIssues')).toContain('회사 주소')
    const nokey = load('atlassian', () => ({ status: 200, body: {} }), { stored: SITE, keySet: false })
    expect(await nokey.run('status')).toMatchObject({ site: 'https://acme.atlassian.net', keySet: false, signedIn: false })
    const ok = load('atlassian', () => ({ status: 200, body: { displayName: '김개발' } }), { stored: SITE })
    expect(await ok.run('status')).toMatchObject({ signedIn: true, name: '김개발' })
    expect(ok.requests[0]).toMatchObject({ url: 'https://acme.atlassian.net/rest/api/3/myself', auth: 'atlassian' })
    const bad = load('atlassian', () => ({ status: 401, body: {} }), { stored: SITE })
    expect(await bad.run('status')).toMatchObject({ signedIn: false, error: expect.stringContaining('Atlassian API 키') })
    // 저장소의 주소가 Atlassian 클라우드가 아니면 쓰지 않는다
    const evil = load('atlassian', () => ({ status: 200, body: {} }), { stored: { site: 'https://evil.example.com' } })
    expect(await evil.fails('myIssues')).toContain('회사 주소')
    expect(evil.requests).toHaveLength(0)
  })

  it('이슈: 내 이슈·JQL 검색·읽기(ADF를 글로)·댓글·만들기, 할 일 목록', async () => {
    const l = load(
      'atlassian',
      (r) => {
        const u = new URL(r.url)
        if (u.pathname === '/rest/api/3/search/jql') return { status: 200, body: { issues: [issue('ABC-1', '로그인 고침'), issue('ABC-2', '느린 검색')] } }
        if (r.method === 'POST' && u.pathname.endsWith('/comment')) return { status: 201, body: { id: '10001' } }
        if (r.method === 'POST' && u.pathname === '/rest/api/3/issue') return { status: 201, body: { key: 'ABC-3' } }
        if (u.pathname === '/rest/api/3/issue/ABC-1') return { status: 200, body: { ...issue('ABC-1', '로그인 고침'), fields: { ...issue('ABC-1', '로그인 고침').fields, description: adf('재현 순서'), reporter: { displayName: '이' }, comment: { comments: [{ author: { displayName: '박' }, created: '2026-12-14', body: adf('확인했어요') }] } } } }
        return { status: 404, body: { errorMessages: ['Issue does not exist'] } }
      },
      { stored: SITE },
    )
    const mine = (await l.run('myIssues')) as { issues: { key: string; link: string; status: string }[] }
    expect(mine.issues.map((x) => [x.key, x.status, x.link])).toEqual([
      ['ABC-1', '진행 중', 'https://acme.atlassian.net/browse/ABC-1'],
      ['ABC-2', '진행 중', 'https://acme.atlassian.net/browse/ABC-2'],
    ])
    expect(new URL(l.requests[0].url).searchParams.get('jql')).toContain('assignee = currentUser()')
    await l.run('searchIssues', { jql: 'project = ABC', limit: 5 })
    expect(new URL(l.requests[1].url).searchParams.get('maxResults')).toBe('5')
    const one = (await l.run('issue', { key: 'https://acme.atlassian.net/browse/ABC-1' })) as { description: string; comments: { author: string; body: string }[] }
    expect([one.description, one.comments[0].author, one.comments[0].body]).toEqual(['재현 순서', '박', '확인했어요'])
    expect(await l.run('comment', { key: 'ABC-1', body: '첫 문단\n둘째 줄\n\n다음 문단' })).toEqual({ link: 'https://acme.atlassian.net/browse/ABC-1?focusedCommentId=10001' })
    const posted = JSON.parse(l.requests.find((x) => x.method === 'POST')!.body!)
    expect(posted.body.content).toHaveLength(2)
    expect(posted.body.content[0].content).toEqual([{ type: 'text', text: '첫 문단' }, { type: 'hardBreak' }, { type: 'text', text: '둘째 줄' }])
    expect(await l.run('createIssue', { project: 'abc', summary: '새 이슈', description: '설명' })).toEqual({ key: 'ABC-3', link: 'https://acme.atlassian.net/browse/ABC-3' })
    const created = JSON.parse(l.requests.filter((x) => x.method === 'POST')[1].body!)
    expect(created.fields).toMatchObject({ project: { key: 'ABC' }, issuetype: { name: 'Task' }, summary: '새 이슈' })
    const t = (await l.run('tasks')) as { tasks: { id: string; title: string; list: string }[] }
    expect(t.tasks.map((x) => [x.id, x.title, x.list])).toEqual([
      ['ABC-1', 'ABC-1 로그인 고침', 'ABC'],
      ['ABC-2', 'ABC-2 느린 검색', 'ABC'],
    ])
    expect(((await l.run('tasks', { done: true })) as { tasks: unknown[] }).tasks).toEqual([])
    // 입력 확인과 서비스 오류
    expect(await l.fails('issue', { key: 'https://evil.example/browse/ABC-1' })).toContain('ABC-123')
    expect(await l.fails('createIssue', { project: 'a b', summary: 'x' })).toContain('ABC')
    expect(await l.fails('comment', { key: 'ABC-1', body: '' })).not.toBe('ok')
    expect(await l.fails('issue', { key: 'ABC-9' })).toContain('Issue does not exist')
    // 모든 요청은 회사 주소로, 앱이 키를 붙이게
    expect(l.requests.every((x) => x.url.startsWith('https://acme.atlassian.net/') && x.auth === 'atlassian')).toBe(true)
  })

  it('Confluence: 찾기(말·CQL), 페이지 읽기(저장 형식을 글로), 앱 검색의 파일', async () => {
    const l = load(
      'atlassian',
      (r) => {
        const u = new URL(r.url)
        if (u.pathname === '/wiki/rest/api/search') return { status: 200, body: { results: [{ content: { id: '123', type: 'page', title: '배포 절차' }, url: '/spaces/ENG/pages/123/Deploy', lastModified: '2026-12-10T00:00:00Z', resultGlobalContainer: { title: '개발', displayUrl: '/spaces/ENG' }, excerpt: '@@@hl@@@배포@@@endhl@@@ 순서' }], _links: { base: 'https://evil.example/wiki' } } }
        if (u.pathname === '/wiki/api/v2/pages/123') return { status: 200, body: { id: '123', title: '배포 절차', body: { storage: { value: '<h1>순서</h1><p>빌드 &amp; 배포</p><ul><li>하나</li><li>둘</li></ul>' } }, _links: { webui: '/spaces/ENG/pages/123/Deploy' } } }
        return { status: 404, body: {} }
      },
      { stored: SITE },
    )
    const found = (await l.run('searchPages', { query: '배포 "절차"' })) as { pages: { id: string; title: string; space: string; link: string; excerpt: string }[] }
    expect(found.pages[0]).toMatchObject({ id: '123', title: '배포 절차', space: '개발', spaceKey: 'ENG', excerpt: '배포 순서', link: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/123/Deploy' })
    expect(new URL(l.requests[0].url).searchParams.get('cql')).toBe('type = page AND text ~ "배포 \\"절차\\"" ORDER BY lastmodified DESC')
    await l.run('searchPages', { cql: 'space = ENG' })
    expect(new URL(l.requests[1].url).searchParams.get('cql')).toBe('space = ENG')
    expect(await l.fails('searchPages', {})).toContain('query')
    const p = (await l.run('page', { id: '123' })) as { text: string; link: string }
    expect(p.text).toBe('순서\n빌드 & 배포\n- 하나\n- 둘')
    expect(p.link).toBe('https://acme.atlassian.net/wiki/spaces/ENG/pages/123/Deploy')
    expect(await l.fails('page', { id: '../x' })).toContain('id')
    const f = (await l.run('files', { query: '배포' })) as { files: { id: string; name: string; link: string; kind: string }[] }
    expect(f.files).toEqual([{ id: '123', name: '배포 절차', link: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/123/Deploy', modified: '2026-12-10T00:00:00Z', kind: 'Confluence' }])
  })
})

describe('Atlassian: Confluence 쓰기', () => {
  const SITE = { site: 'https://acme.atlassian.net' }
  const STORED = '<p>처음 글</p><ac:structured-macro ac:name="toc"/>'
  const confluence = () =>
    load(
      'atlassian',
      (r) => {
        const u = new URL(r.url)
        if (u.pathname === '/wiki/api/v2/spaces' && u.searchParams.get('keys') === 'ENG') return { status: 200, body: { results: [{ id: '77', key: 'ENG', name: '개발' }] } }
        if (u.pathname === '/wiki/api/v2/spaces' && u.searchParams.get('keys')) return { status: 200, body: { results: [] } }
        if (u.pathname === '/wiki/api/v2/spaces') return { status: 200, body: { results: [{ id: '77', key: 'ENG', name: '개발', type: 'global' }, { id: '78', key: 'HR', name: '인사', type: 'global' }] } }
        if (r.method === 'POST' && u.pathname === '/wiki/api/v2/pages') return { status: 200, body: { id: '900', _links: { webui: '/spaces/ENG/pages/900/New' } } }
        if (r.method === 'PUT' && u.pathname === '/wiki/api/v2/pages/123') return { status: 200, body: { id: '123', _links: { webui: '/spaces/ENG/pages/123/Deploy' } } }
        if (r.method === 'DELETE' && u.pathname === '/wiki/api/v2/pages/123') return { status: 204, body: '' }
        if (u.pathname === '/wiki/api/v2/pages/123') return { status: 200, body: { id: '123', title: '배포 절차', status: 'current', spaceId: '77', parentId: '50', version: { number: 4 }, body: { storage: { value: stored.value } } } }
        if (u.pathname === '/wiki/api/v2/pages/124') return { status: 200, body: { id: '124', title: '지운 것', status: 'trashed' } }
        if (u.pathname === '/wiki/api/v2/spaces/77') return { status: 200, body: { id: '77', key: 'ENG', name: '개발' } }
        if (u.pathname === '/wiki/api/v2/pages/123/children' && !u.searchParams.get('cursor')) return { status: 200, body: { results: [{ id: '200', title: 'CO-1', status: 'current' }], _links: { next: '/wiki/api/v2/pages/123/children?limit=1&cursor=abc%3D%3D' } } }
        if (u.pathname === '/wiki/api/v2/pages/123/children') return { status: 200, body: { results: [{ id: '201', title: 'CO-2', status: 'current' }], _links: {} } }
        return { status: 404, body: {} }
      },
      { stored: SITE },
    )
  const stored = { value: STORED }
  const sent = (l: ReturnType<typeof confluence>, method: string) => JSON.parse(l.requests.filter((x) => x.method === method).at(-1)!.body!)

  it('공간 찾기, 공간 key나 위 페이지로 페이지 만들기(마크다운 꼴을 저장 형식으로)', async () => {
    const l = confluence()
    expect(await l.run('spaces', { query: '인사' })).toEqual({ spaces: [{ key: 'HR', name: '인사', type: 'global' }] })
    const md = '# 배포 <안내>\n\n첫 줄 **굵게** `npm run`\n둘째 줄 [문서](https://acme.atlassian.net/wiki/x)\n\n- 하나\n- 둘\n\n1. 먼저\n2. 다음\n\n| 항목 | 값 |\n| --- | --- |\n| 서버 | a&b |\n\n```\nif (a < b) {}\n]]>\n```'
    expect(await l.run('createPage', { space: 'ENG', title: '새 페이지', body: md })).toEqual({ id: '900', title: '새 페이지', version: 1, link: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/900/New' })
    const made = sent(l, 'POST')
    expect(made).toMatchObject({ spaceId: '77', status: 'current', title: '새 페이지', body: { representation: 'storage' } })
    expect(made.body.value).toBe(
      '<h1>배포 &lt;안내&gt;</h1><p>첫 줄 <strong>굵게</strong> <code>npm run</code><br/>둘째 줄 <a href="https://acme.atlassian.net/wiki/x">문서</a></p>' +
        '<ul><li>하나</li><li>둘</li></ul><ol><li>먼저</li><li>다음</li></ol>' +
        '<table><tbody><tr><th>항목</th><th>값</th></tr><tr><td>서버</td><td>a&amp;b</td></tr></tbody></table>' +
        '<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[if (a < b) {}\n]]]]><![CDATA[>]]></ac:plain-text-body></ac:structured-macro>',
    )
    // 글에 든 HTML은 태그가 되지 않는다
    await l.run('createPage', { space: 'ENG', title: 'x', body: '<script>alert(1)</script> <a href="javascript:x">y</a>' })
    expect(sent(l, 'POST').body.value).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt; &lt;a href=&quot;javascript:x&quot;&gt;y&lt;/a&gt;</p>')
    // 위 페이지를 주면 그 페이지의 공간에, 그 아래로
    await l.run('createPage', { parentId: '123', title: '아래 페이지', body: '내용' })
    expect(sent(l, 'POST')).toMatchObject({ spaceId: '77', parentId: '123' })
    expect(await l.fails('createPage', { space: 'NOPE', title: 'x' })).toContain('NOPE')
    expect(await l.fails('createPage', { title: 'x' })).toContain('space')
    expect(await l.fails('createPage', { space: 'ENG' })).toContain('title')
    expect(await l.fails('createPage', { parentId: '../1', title: 'x' })).toContain('parentId')
  })

  it('페이지 고치기: 기본은 끝에 덧붙이고(원래 서식은 그대로), replace면 바꾸며, 판 번호를 하나 올린다', async () => {
    const l = confluence()
    expect(await l.run('updatePage', { id: '123', body: '## 덧붙임\n\n새 글' })).toEqual({ id: '123', title: '배포 절차', version: 5, link: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/123/Deploy' })
    expect(sent(l, 'PUT')).toEqual({ id: '123', status: 'current', title: '배포 절차', body: { representation: 'storage', value: `${STORED}<h2>덧붙임</h2><p>새 글</p>` }, version: { number: 5, message: 'Krillspace' } })
    await l.run('updatePage', { id: '123', body: '전부 새로', mode: 'replace', title: '새 제목' })
    expect(sent(l, 'PUT')).toMatchObject({ title: '새 제목', body: { value: '<p>전부 새로</p>' } })
    // 제목만 바꾸면 본문은 그대로
    await l.run('updatePage', { id: '123', title: '제목만' })
    expect(sent(l, 'PUT').body.value).toBe(STORED)
    expect(await l.fails('updatePage', { id: '123' })).toContain('body')
    expect(await l.fails('updatePage', { id: '123', body: 'x', mode: 'delete' })).toContain('mode')
    expect(await l.fails('updatePage', { id: '999', body: 'x' })).not.toBe('ok')
    expect(l.requests.every((x) => x.url.startsWith('https://acme.atlassian.net/') && x.auth === 'atlassian')).toBe(true)
  })

  it('저장 형식 그대로 읽고(판·위 페이지·공간 key와 함께), 그대로 올린다. 서식(칸 색, 매크로)이 남는다', async () => {
    const l = confluence()
    const rich = '<table><tbody><tr><td data-highlight-colour="#fff0b3"><p>바뀐 행</p></td></tr></tbody></table><ac:structured-macro ac:name="drawio"><ac:parameter ac:name="diagramName">흐름</ac:parameter></ac:structured-macro>'
    stored.value = rich
    expect(await l.run('page', { id: '123', format: 'storage' })).toEqual({ id: '123', title: '배포 절차', link: '', version: 4, parentId: '50', spaceKey: 'ENG', storage: rich, truncated: false })
    expect(await l.run('page', { id: '123' })).toMatchObject({ text: expect.stringContaining('바뀐 행'), version: 4, truncated: false })
    expect(await l.fails('page', { id: '123', format: 'html' })).toContain('format')
    const changed = rich.replace('바뀐 행', '고친 행')
    await l.run('updatePage', { id: '123', body: changed, format: 'storage', mode: 'replace', version: 4, message: 'CO-7 개정' })
    expect(sent(l, 'PUT')).toMatchObject({ body: { value: changed }, version: { number: 5, message: 'CO-7 개정' } })
    await l.run('createPage', { space: 'ENG', title: '테스트', body: rich, format: 'storage' })
    expect(sent(l, 'POST').body.value).toBe(rich)
    // 읽은 뒤 누가 고쳤으면(판이 다르면) 올리지 않는다
    const puts = l.requests.filter((x) => x.method === 'PUT').length
    expect(await l.fails('updatePage', { id: '123', body: 'x', version: 3 })).toContain('3 → 4')
    expect(l.requests.filter((x) => x.method === 'PUT').length).toBe(puts)
    expect(await l.fails('updatePage', { id: '123', body: 'x', version: 0 })).toContain('version')
    stored.value = STORED
  })

  it('본문 한도: AI는 20만 자, 플러그인 코드는 5 MB. 읽기는 잘렸다고 알리고, 쓰기는 넘으면 올리지 않는다', async () => {
    const l = confluence()
    const plugin = { source: 'plugin' }
    stored.value = `<p>${'a'.repeat(300000)}</p>`
    const ai = (await l.run('page', { id: '123', format: 'storage' }, { source: 'ai' })) as { storage: string; truncated: boolean }
    expect([ai.storage.length, ai.truncated]).toEqual([200000, true])
    const code = (await l.run('page', { id: '123', format: 'storage' }, plugin)) as { storage: string; truncated: boolean }
    expect([code.storage, code.truncated]).toEqual([stored.value, false])
    // 한글은 3바이트: 5 MB를 넘으면 글자를 가르지 않고 5 MB 안으로 자른다
    stored.value = '가'.repeat(2_000_000)
    const big = (await l.run('page', { id: '123', format: 'storage' }, plugin)) as { storage: string; truncated: boolean }
    expect([big.storage.length, big.truncated]).toEqual([Math.floor((5 * 1024 * 1024) / 3), true])
    stored.value = '😀'.repeat(1_400_000)
    const emoji = (await l.run('page', { id: '123', format: 'storage' }, plugin)) as { storage: string; truncated: boolean }
    expect([emoji.storage.length, emoji.truncated]).toEqual([(5 * 1024 * 1024) / 4 * 2, true])
    stored.value = STORED
    // 쓰기
    const posts = () => l.requests.filter((x) => x.method === 'POST').length
    const before = posts()
    expect(await l.fails('createPage', { space: 'ENG', title: 'x', body: 'a'.repeat(200001), format: 'storage' }, { source: 'ai' })).toContain('200000')
    expect(await l.fails('createPage', { space: 'ENG', title: 'x', body: '가'.repeat(1_747_627), format: 'storage' }, plugin)).toContain('5 MB')
    expect(await l.fails('updatePage', { id: '123', body: '가'.repeat(1_747_627), format: 'storage', mode: 'replace' }, plugin)).toContain('5 MB')
    expect(posts()).toBe(before)
    await l.run('createPage', { space: 'ENG', title: 'x', body: 'a'.repeat(1_000_000), format: 'storage' }, plugin)
    expect(sent(l, 'POST').body.value).toHaveLength(1_000_000)
  })

  it('휴지통으로 보내기(완전 삭제 없음), 하위 페이지 목록(cursor로 이어 읽기)', async () => {
    const l = confluence()
    expect(await l.run('trashPage', { id: '123' })).toEqual({ id: '123', title: '배포 절차', trashed: true })
    const del = l.requests.find((x) => x.method === 'DELETE')!
    expect(new URL(del.url).pathname).toBe('/wiki/api/v2/pages/123')
    expect(new URL(del.url).search).toBe('')
    expect(await l.fails('trashPage', { id: '124' })).toContain('게시된')
    expect(await l.run('children', { id: '123', limit: 1 })).toEqual({ pages: [{ id: '200', title: 'CO-1', status: 'current' }], cursor: 'abc==' })
    expect(await l.run('children', { id: '123', cursor: 'abc==' })).toEqual({ pages: [{ id: '201', title: 'CO-2', status: 'current' }] })
    expect(new URL(l.requests.at(-1)!.url).searchParams.get('cursor')).toBe('abc==')
    expect(await l.fails('children', { id: '123', cursor: 'a&b' })).toContain('cursor')
  })
})

describe('클라우드 파일(Google Drive, OneDrive)', () => {
  it('켜지 않았으면 묻지 않고 빈 목록(off), 켜면 이름·내용으로 찾고, 로그인할 때 파일 읽기 권한을 청한다', async () => {
    const off = load('gcal', () => ({ status: 200, body: {} }))
    expect(await off.run('files', { query: '예산' })).toEqual({ provider: 'Google Drive', off: true, files: [] })
    expect(off.requests).toHaveLength(0)
    expect(await off.fails('fileText', { id: 'x' })).toContain('파일 검색이 꺼져')
    const l = load('gcal', (r) => {
      const u = new URL(r.url)
      if (u.pathname === '/drive/v3/files') return { status: 200, body: { files: [{ id: 'd1', name: '예산안', mimeType: 'application/vnd.google-apps.spreadsheet', modifiedTime: '2026-12-10T00:00:00Z', webViewLink: 'https://docs.google.com/spreadsheets/d/d1' }] } }
      if (u.pathname === '/drive/v3/files/d1') return { status: 200, body: { id: 'd1', name: '예산안', mimeType: 'application/vnd.google-apps.spreadsheet', webViewLink: 'https://docs.google.com/spreadsheets/d/d1' } }
      if (u.pathname === '/drive/v3/files/d1/export') return { status: 200, body: '항목,금액\n서버,100' }
      if (u.pathname === '/drive/v3/files/img') return { status: 200, body: { id: 'img', name: 'a.png', mimeType: 'image/png' } }
      return { status: 404, body: {} }
    }, { stored: { files: true } })
    const r = (await l.run('files', { query: "kim's 예산" })) as { files: { id: string; link: string; kind: string }[] }
    expect(r.files).toEqual([{ id: 'd1', name: '예산안', link: 'https://docs.google.com/spreadsheets/d/d1', modified: '2026-12-10T00:00:00Z', kind: 'application/vnd.google-apps.spreadsheet' }])
    expect(new URL(l.requests[0].url).searchParams.get('q')).toBe("(name contains 'kim\\'s 예산' or fullText contains 'kim\\'s 예산') and trashed = false")
    const text = (await l.run('fileText', { id: 'd1' })) as { text: string }
    expect(text.text).toBe('항목,금액\n서버,100')
    expect(new URL(l.requests.at(-1)!.url).searchParams.get('mimeType')).toBe('text/csv')
    expect(await l.fails('fileText', { id: 'img' })).toContain('글이 아니어서')
  })

  it('OneDrive: 작은따옴표를 둘로 써서 찾고, 폴더도 종류로 준다', async () => {
    const l = load('outlook', () => ({ status: 200, body: { value: [{ id: 'o1', name: '회의 자료', webUrl: 'https://contoso-my.sharepoint.com/x', lastModifiedDateTime: '2026-12-11T00:00:00Z', folder: {} }] } }), { stored: { files: true } })
    const r = (await l.run('files', { query: "it's", limit: 5 })) as { files: { kind: string }[] }
    expect(r.files[0]).toMatchObject({ id: 'o1', kind: 'folder' })
    expect(decodeURIComponent(l.requests[0].url)).toContain("search(q='it''s')")
    expect(new URL(l.requests[0].url).searchParams.get('$top')).toBe('5')
  })
})
