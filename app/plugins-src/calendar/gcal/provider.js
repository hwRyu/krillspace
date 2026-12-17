// Google Calendar 연결부. 일정 플러그인의 공통 코드(common.js, core.js, panel.js)가 이 PROVIDER를 쓴다.
// API: https://developers.google.com/calendar/api/v3/reference (calendarList.list, events.list, events.insert)
// 할 일: https://developers.google.com/tasks/reference/rest (tasklists.list, tasks.list, tasks.insert, tasks.patch)
// 파일(켰을 때만): https://developers.google.com/drive/api/reference/rest/v3 (files.list, files.get, files.export)
/* global CAL, tr */
/* exported PROVIDER */
'use strict'

const PROVIDER = (() => {
  const API = 'https://www.googleapis.com/calendar/v3'
  const MAX_PAGES = 4

  const TASKS = 'https://www.googleapis.com/tasks/v1'
  const DRIVE = 'https://www.googleapis.com/drive/v3'
  /** 글로 읽는 파일의 한도 */
  const MAX_TEXT_BYTES = 1024 * 1024
  const MAX_TEXT_CHARS = 200000
  /** Google 문서를 글로 내보낼 형식 */
  const EXPORT = { 'application/vnd.google-apps.document': 'text/plain', 'application/vnd.google-apps.spreadsheet': 'text/csv', 'application/vnd.google-apps.presentation': 'text/plain' }
  const isText = (mime) => /^text\//.test(mime) || /^application\/(json|xml|x-yaml|yaml|javascript|x-sh|sql|csv|markdown)/.test(mime)
  /** 서비스의 응답을 글 그대로. 실패 상태면 CAL.json처럼 던진다 */
  const raw = (r) => {
    if (r.status >= 200 && r.status < 300) return r.body || ''
    return CAL.json(r)
  }
  const MAX_LISTS = 20

  function task(t, list) {
    return {
      id: `${list.id}~${t.id}`,
      title: t.title || '',
      done: t.status === 'completed',
      due: t.due ? String(t.due).slice(0, 10) : undefined,
      notes: t.notes ? String(t.notes).slice(0, 4000) : undefined,
      link: t.webViewLink || undefined,
      list: list.title || undefined,
      updated: t.updated || undefined,
    }
  }

  const when = (t) => (t && t.dateTime ? new Date(t.dateTime).toISOString() : (t && t.date) || '')

  function event(e, calendar) {
    const video = e.conferenceData && Array.isArray(e.conferenceData.entryPoints) ? e.conferenceData.entryPoints.find((p) => p.entryPointType === 'video') : undefined
    return {
      id: String(e.id || ''),
      calendar,
      title: e.summary || tr('(No title)'),
      allDay: !!(e.start && e.start.date && !e.start.dateTime),
      start: when(e.start),
      end: when(e.end),
      location: e.location || '',
      organizer: (e.organizer && (e.organizer.displayName || e.organizer.email)) || '',
      attendees: (Array.isArray(e.attendees) ? e.attendees : []).slice(0, 100).map((a) => ({ name: a.displayName || '', email: a.email || '', response: a.responseStatus || '' })),
      link: e.htmlLink || '',
      meeting: e.hangoutLink || (video && video.uri) || '',
      status: e.status || 'confirmed',
      description: (e.description || '').slice(0, 2000),
    }
  }

  return {
    plugin: 'gcal',
    title: 'Google Calendar',
    files: { name: 'Google Drive' },
    auth: 'google',
    needsSecret: true,
    defaultCalendar: 'primary',
    // 고른 적이 없으면 Google Calendar 화면에 켜 둔 캘린더(selected)를 모두 읽는다
    readShown: true,
    // 연결 준비 안내. 화면(panel.js)이 tr()로 번역해 그린다(사전은 common/i18n.js)
    setup: [
      'In the Google Cloud console (console.cloud.google.com), create a project and enable the "Google Calendar API" and the "Google Tasks API".',
      'Set up the "OAuth consent screen". If the app isn\'t published yet, add the account you\'ll use under "Test users".',
      'Go to "Credentials" → "Create OAuth client ID" and choose "Desktop app" as the application type.',
      'To search Drive files from the app, also enable the "Google Drive API" and turn on file search below.',
      'Enter the client ID and client secret you created under "connection info" at the top of this screen. They\'re locked in this device\'s keychain and sent only to Google.',
    ],
    // 클라이언트 ID와 보안 비밀은 앱이 넣는다(plugin.json의 oauth.google)
    oauth: (c) => ({
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      scopes: ['https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/tasks', ...(c.files ? ['https://www.googleapis.com/auth/drive.readonly'] : [])],
      // refresh token을 받으려면 offline과 consent가 필요하다
      params: { access_type: 'offline', prompt: 'consent' },
    }),

    async calendars(http) {
      const out = []
      let page = ''
      for (let i = 0; i < MAX_PAGES; i++) {
        const q = new URLSearchParams({ maxResults: '250' })
        if (page) q.set('pageToken', page)
        const body = CAL.json(await http({ url: `${API}/users/me/calendarList?${q}` }))
        for (const c of (body && body.items) || []) out.push({ id: String(c.id), name: c.summaryOverride || c.summary || c.id, primary: c.primary === true, shown: c.primary === true || c.selected === true, color: c.backgroundColor || '', canWrite: c.accessRole === 'owner' || c.accessRole === 'writer' })
        page = (body && body.nextPageToken) || ''
        if (!page) break
      }
      return out
    },

    async events(http, range, calendar) {
      const out = []
      let page = ''
      let truncated = false
      for (let i = 0; i < MAX_PAGES; i++) {
        const q = new URLSearchParams({ timeMin: range.from.toISOString(), timeMax: range.to.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '250', timeZone: CAL.timeZone() })
        if (page) q.set('pageToken', page)
        const body = CAL.json(await http({ url: `${API}/calendars/${encodeURIComponent(calendar)}/events?${q}` }))
        for (const e of (body && body.items) || []) out.push(event(e, calendar))
        page = (body && body.nextPageToken) || ''
        if (!page) break
        if (i === MAX_PAGES - 1) truncated = true
      }
      return { events: out, truncated }
    },

    async taskLists(http) {
      const body = CAL.json(await http({ url: `${TASKS}/users/@me/lists?maxResults=100` }))
      return ((body && body.items) || []).slice(0, MAX_LISTS).map((l) => ({ id: String(l.id), title: l.title || '' }))
    },

    async tasks(http, done) {
      const out = []
      let truncated = false
      for (const list of await this.taskLists(http)) {
        let page = ''
        for (let i = 0; i < MAX_PAGES; i++) {
          const q = new URLSearchParams({ maxResults: '100', showCompleted: done ? 'true' : 'false', showHidden: done ? 'true' : 'false' })
          if (page) q.set('pageToken', page)
          const body = CAL.json(await http({ url: `${TASKS}/lists/${encodeURIComponent(list.id)}/tasks?${q}` }))
          // 제목이 빈 할 일은 Google Tasks 화면에도 보이지 않는 빈 줄이다
          for (const t of (body && body.items) || []) if (t.title || t.notes) out.push(task(t, list))
          page = (body && body.nextPageToken) || ''
          if (!page) break
          if (i === MAX_PAGES - 1) truncated = true
        }
      }
      return { tasks: out, truncated }
    },

    async createTask(http, t) {
      const lists = await this.taskLists(http)
      const list = lists[0] || { id: '@default', title: '' }
      const body = { title: t.title, notes: t.notes || undefined, due: t.due ? `${t.due}T00:00:00.000Z` : undefined }
      const made = CAL.json(await http({ url: `${TASKS}/lists/${encodeURIComponent(list.id)}/tasks`, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
      return task(made || {}, list)
    },

    async updateTask(http, p) {
      const body = {}
      if (p.done !== undefined) {
        body.status = p.done ? 'completed' : 'needsAction'
        // 다시 열 때는 끝낸 때도 지워야 한다
        if (!p.done) body.completed = null
      }
      if (p.title !== undefined) body.title = p.title
      if (p.due !== undefined) body.due = p.due === null ? null : `${p.due}T00:00:00.000Z`
      if (p.notes !== undefined) body.notes = p.notes
      const got = CAL.json(await http({ url: `${TASKS}/lists/${encodeURIComponent(p.list)}/tasks/${encodeURIComponent(p.task)}`, method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
      const list = (await this.taskLists(http)).find((l) => l.id === p.list) || { id: p.list, title: '' }
      return task(got || {}, list)
    },

    async searchFiles(http, query, limit) {
      const esc = query.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
      const q = new URLSearchParams({
        q: `(name contains '${esc}' or fullText contains '${esc}') and trashed = false`,
        pageSize: String(limit),
        fields: 'files(id,name,mimeType,modifiedTime,webViewLink)',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      })
      const body = CAL.json(await http({ url: `${DRIVE}/files?${q}` }))
      return ((body && body.files) || []).slice(0, limit).map((f) => ({ id: String(f.id || ''), name: f.name || '', link: f.webViewLink || '', modified: f.modifiedTime || undefined, kind: f.mimeType || undefined }))
    },

    async fileText(http, id) {
      const meta = CAL.json(await http({ url: `${DRIVE}/files/${encodeURIComponent(id)}?${new URLSearchParams({ fields: 'id,name,mimeType,size,webViewLink', supportsAllDrives: 'true' })}` })) || {}
      const mime = String(meta.mimeType || '')
      let text
      if (EXPORT[mime]) text = raw(await http({ url: `${DRIVE}/files/${encodeURIComponent(id)}/export?${new URLSearchParams({ mimeType: EXPORT[mime] })}` }))
      else if (isText(mime)) {
        if (Number(meta.size) > MAX_TEXT_BYTES) throw new Error(tr('The file is too big to read here (up to {max} MB). Open its link instead', { max: 1 }))
        text = raw(await http({ url: `${DRIVE}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true` }))
      } else throw new Error(tr('This file is not text and cannot be read here. Open its link instead'))
      return { id: String(meta.id || id), name: meta.name || '', link: meta.webViewLink || '', kind: mime, text: text.slice(0, MAX_TEXT_CHARS), truncated: text.length > MAX_TEXT_CHARS }
    },

    async createEvent(http, ev) {
      const tz = CAL.timeZone()
      const body = {
        summary: ev.title,
        location: ev.location || undefined,
        description: ev.description || undefined,
        start: ev.allDay ? { date: ev.start } : { dateTime: ev.start.toISOString(), timeZone: tz },
        end: ev.allDay ? { date: ev.end } : { dateTime: ev.end.toISOString(), timeZone: tz },
        attendees: ev.attendees.length ? ev.attendees.map((email) => ({ email })) : undefined,
      }
      // 참석자에게 초대 메일을 보낼지는 notify로만 정한다(기본은 보내지 않음)
      const q = new URLSearchParams({ sendUpdates: ev.notify ? 'all' : 'none' })
      const created = CAL.json(await http({ url: `${API}/calendars/primary/events?${q}`, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
      return event(created || {}, 'primary')
    },
  }
})()
