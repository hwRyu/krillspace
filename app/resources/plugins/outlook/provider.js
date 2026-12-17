// Outlook(Microsoft 365, Outlook.com) 일정 연결부. Microsoft Graph를 쓴다.
// API: https://learn.microsoft.com/graph/api/resources/calendar (me/calendars, calendarView, me/events)
// 할 일(Microsoft To Do): https://learn.microsoft.com/graph/api/resources/todo-overview (me/todo/lists, tasks)
// 파일(켰을 때만, OneDrive): https://learn.microsoft.com/graph/api/driveitem-search (me/drive/root/search)
/* global CAL, tr */
/* exported PROVIDER */
'use strict'

const PROVIDER = (() => {
  const API = 'https://graph.microsoft.com/v1.0'
  const MAX_PAGES = 5
  const SELECT = 'id,subject,start,end,isAllDay,location,organizer,attendees,webLink,onlineMeeting,isCancelled,showAs,bodyPreview'

  /** Graph의 dateTimeTimeZone. 요청한 시간대(Prefer 헤더)로 오지만, 그 시간대를 모르면 UTC로 온다 */
  function when(t, allDay) {
    if (!t || typeof t.dateTime !== 'string') return ''
    if (allDay) return t.dateTime.slice(0, 10)
    const s = t.dateTime.replace(/(\.\d{3})\d+$/, '$1')
    const utc = !t.timeZone || /^(utc|etc\/utc|gmt)$/i.test(t.timeZone)
    return new Date(utc ? `${s}Z` : s).toISOString()
  }

  function event(e, calendar) {
    return {
      id: String(e.id || ''),
      calendar,
      title: e.subject || tr('(No title)'),
      allDay: e.isAllDay === true,
      start: when(e.start, e.isAllDay === true),
      end: when(e.end, e.isAllDay === true),
      location: (e.location && e.location.displayName) || '',
      organizer: (e.organizer && e.organizer.emailAddress && (e.organizer.emailAddress.name || e.organizer.emailAddress.address)) || '',
      attendees: (Array.isArray(e.attendees) ? e.attendees : []).slice(0, 100).map((a) => ({
        name: (a.emailAddress && a.emailAddress.name) || '',
        email: (a.emailAddress && a.emailAddress.address) || '',
        response: (a.status && a.status.response) || '',
      })),
      link: e.webLink || '',
      meeting: (e.onlineMeeting && e.onlineMeeting.joinUrl) || '',
      status: e.isCancelled ? 'cancelled' : e.showAs === 'tentative' ? 'tentative' : 'confirmed',
      description: (e.bodyPreview || '').slice(0, 2000),
    }
  }

  const MAX_LISTS = 20
  /** To Do의 본문은 HTML일 수 있다: 글만 남긴다 */
  const plain = (b) => (b && typeof b.content === 'string' ? (b.contentType === 'html' ? b.content.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : b.content).trim() : '')

  function task(t, list) {
    const notes = plain(t.body)
    return {
      id: `${list.id}~${t.id}`,
      title: t.title || '',
      done: t.status === 'completed',
      due: t.dueDateTime && typeof t.dueDateTime.dateTime === 'string' ? t.dueDateTime.dateTime.slice(0, 10) : undefined,
      notes: notes ? notes.slice(0, 4000) : undefined,
      list: list.title || undefined,
      updated: t.lastModifiedDateTime || undefined,
    }
  }

  const prefer = () => ({ Prefer: `outlook.timezone="${CAL.timeZone()}"` })
  /** 기본 캘린더는 me, 나머지는 me/calendars/<ID> */
  const base = (calendar) => (calendar === 'default' ? `${API}/me` : `${API}/me/calendars/${encodeURIComponent(calendar)}`)
  /** nextLink는 Graph가 준 주소다. 같은 출처인지 확인하고 따라간다(앱도 허락한 출처만 보낸다) */
  const next = (body) => (body && typeof body['@odata.nextLink'] === 'string' && body['@odata.nextLink'].startsWith(`${API}/`) ? body['@odata.nextLink'] : '')

  return {
    plugin: 'outlook',
    title: 'Outlook',
    files: { name: 'OneDrive' },
    auth: 'microsoft',
    needsSecret: false,
    defaultCalendar: 'default',
    // 연결 준비 안내. 화면(panel.js)이 tr()로 번역해 그린다(사전은 common/i18n.js)
    setup: [
      'In the Microsoft Entra admin center (entra.microsoft.com), create an app with "App registrations" → "New registration". Choose the account type that fits the accounts you\'ll use (to also use personal accounts, choose "Accounts in any organizational directory and personal Microsoft accounts").',
      'In "Authentication" → "Add a platform" → "Mobile and desktop applications", add http://localhost as a custom redirect URI. Turn on "Allow public client flows".',
      'In "API permissions", add the Microsoft Graph delegated permissions Calendars.ReadWrite, Tasks.ReadWrite, User.Read, and offline_access.',
      'To search OneDrive files from the app, also add the delegated permission Files.Read and turn on file search below.',
      'Enter the Application (client) ID from "Overview" under "connection info" at the top of this screen. No client secret is needed (PKCE is used).',
    ],
    // 클라이언트 ID는 앱이 넣는다(plugin.json의 oauth.microsoft)
    oauth: (c) => ({
      authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      scopes: ['offline_access', 'User.Read', 'Calendars.ReadWrite', 'Tasks.ReadWrite', ...(c.files ? ['Files.Read'] : [])],
      // 데스크톱 앱의 되돌아올 주소로 Microsoft는 http://localhost(포트 무관)를 받는다
      redirectHost: 'localhost',
      params: { prompt: 'select_account' },
    }),

    async calendars(http) {
      const out = []
      let url = `${API}/me/calendars?$top=100&$select=id,name,isDefaultCalendar,hexColor,canEdit`
      for (let i = 0; i < MAX_PAGES && url; i++) {
        const body = CAL.json(await http({ url }))
        for (const c of (body && body.value) || []) out.push({ id: c.isDefaultCalendar ? 'default' : String(c.id), name: c.name || '', primary: c.isDefaultCalendar === true, shown: c.isDefaultCalendar === true, color: c.hexColor || '', canWrite: c.canEdit !== false })
        url = next(body)
      }
      return out
    },

    async events(http, range, calendar) {
      const out = []
      const q = new URLSearchParams({ startDateTime: range.from.toISOString(), endDateTime: range.to.toISOString(), $top: '250', $orderby: 'start/dateTime', $select: SELECT })
      let url = `${base(calendar)}/calendarView?${q}`
      let truncated = false
      for (let i = 0; i < MAX_PAGES && url; i++) {
        const body = CAL.json(await http({ url, headers: prefer() }))
        for (const e of (body && body.value) || []) out.push(event(e, calendar))
        url = next(body)
        if (url && i === MAX_PAGES - 1) truncated = true
      }
      return { events: out, truncated }
    },

    async searchFiles(http, query, limit) {
      const q = encodeURIComponent(query.replace(/'/g, "''"))
      const body = CAL.json(await http({ url: `${API}/me/drive/root/search(q='${q}')?$top=${limit}&$select=id,name,webUrl,lastModifiedDateTime,file,folder` }))
      return ((body && body.value) || []).slice(0, limit).map((f) => ({ id: String(f.id || ''), name: f.name || '', link: f.webUrl || '', modified: f.lastModifiedDateTime || undefined, kind: (f.file && f.file.mimeType) || (f.folder ? 'folder' : undefined) }))
    },

    async taskLists(http) {
      const out = []
      let url = `${API}/me/todo/lists?$top=100`
      for (let i = 0; i < MAX_PAGES && url && out.length < MAX_LISTS; i++) {
        const body = CAL.json(await http({ url }))
        for (const l of (body && body.value) || []) out.push({ id: String(l.id), title: l.displayName || '', main: l.wellknownListName === 'defaultList' })
        url = next(body)
      }
      return out.slice(0, MAX_LISTS)
    },

    async tasks(http, done) {
      const out = []
      let truncated = false
      for (const list of await this.taskLists(http)) {
        const q = new URLSearchParams({ $top: '100' })
        if (!done) q.set('$filter', "status ne 'completed'")
        let url = `${API}/me/todo/lists/${encodeURIComponent(list.id)}/tasks?${q}`
        for (let i = 0; i < MAX_PAGES && url; i++) {
          const body = CAL.json(await http({ url }))
          for (const t of (body && body.value) || []) out.push(task(t, list))
          url = next(body)
          if (url && i === MAX_PAGES - 1) truncated = true
        }
      }
      return { tasks: out, truncated }
    },

    async createTask(http, t) {
      const lists = await this.taskLists(http)
      const list = lists.find((l) => l.main) || lists[0]
      if (!list) throw new Error(tr('There is no task list in Microsoft To Do'))
      const body = { title: t.title, body: t.notes ? { contentType: 'text', content: t.notes } : undefined, dueDateTime: t.due ? { dateTime: `${t.due}T00:00:00`, timeZone: CAL.timeZone() } : undefined }
      const made = CAL.json(await http({ url: `${API}/me/todo/lists/${encodeURIComponent(list.id)}/tasks`, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
      return task(made || {}, list)
    },

    async updateTask(http, p) {
      const body = {}
      if (p.done !== undefined) body.status = p.done ? 'completed' : 'notStarted'
      if (p.title !== undefined) body.title = p.title
      if (p.due !== undefined) body.dueDateTime = p.due === null ? null : { dateTime: `${p.due}T00:00:00`, timeZone: CAL.timeZone() }
      if (p.notes !== undefined) body.body = { contentType: 'text', content: p.notes || '' }
      const got = CAL.json(await http({ url: `${API}/me/todo/lists/${encodeURIComponent(p.list)}/tasks/${encodeURIComponent(p.task)}`, method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
      const list = (await this.taskLists(http)).find((l) => l.id === p.list) || { id: p.list, title: '' }
      return task(got || {}, list)
    },

    async createEvent(http, ev) {
      // Graph는 참석자가 있으면 초대를 반드시 보낸다. 보내지 않는 선택이 없으므로 notify 없이 참석자를 넣지 않는다
      if (ev.attendees.length && !ev.notify) throw new Error(tr('Outlook sends invitations to attendees. To send them, ask with notify: true'))
      const tz = CAL.timeZone()
      const at = (v) => (ev.allDay ? { dateTime: `${v}T00:00:00`, timeZone: tz } : { dateTime: v.toISOString().replace(/Z$/, ''), timeZone: 'UTC' })
      const body = {
        subject: ev.title,
        body: ev.description ? { contentType: 'text', content: ev.description } : undefined,
        start: at(ev.start),
        end: at(ev.end),
        isAllDay: ev.allDay,
        location: ev.location ? { displayName: ev.location } : undefined,
        attendees: ev.attendees.map((address) => ({ emailAddress: { address }, type: 'required' })),
      }
      const created = CAL.json(await http({ url: `${API}/me/events`, method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, prefer()), body: JSON.stringify(body) }))
      return event(created || {}, 'default')
    },
  }
})()
