// ---- common/i18n.js ----
// 일정 플러그인의 작은 사전. 플러그인은 앱의 t()를 쓸 수 없으므로(격리된 창) 따로 둔다.
// 소스의 글은 영어, 한국어는 이 사전에서 찾는다. 언어는 앱이 krillspace.locale로 알려 준다(못 받으면 영어).
// 화면(panel.js), 코드(core.js), 공통 함수(common.js), 서비스 연결부(provider.js)보다 먼저 읽힌다.
// 이 파일의 한국어 줄은 사전 값이라 줄 끝에 i18n-ok를 붙여 scripts/check-i18n.ts가 건너뛰게 한다.
/* exported I18N, tr */
'use strict'

const I18N = (() => {
  const KO = {
    // ---- 할 일(Google Tasks, Microsoft To Do) ----
    'To search Drive files from the app, also enable the "Google Drive API" and turn on file search below.': '앱에서 Drive 파일을 찾으려면 "Google Drive API"도 사용 설정하고 아래의 파일 찾기를 켭니다.', // i18n-ok
    'To search OneDrive files from the app, also add the delegated permission Files.Read and turn on file search below.': '앱에서 OneDrive 파일을 찾으려면 위임된 권한 Files.Read도 더하고 아래의 파일 찾기를 켭니다.', // i18n-ok
    'due: must be YYYY-MM-DD': 'due: YYYY-MM-DD 모양이어야 합니다', // i18n-ok
    'id: not a task id from this plugin': 'id: 이 플러그인이 준 할 일 ID가 아닙니다', // i18n-ok
    'done: must be true or false': 'done: true나 false여야 합니다', // i18n-ok
    'Sign in again from the Plugins screen to allow access to tasks and files': '할 일·파일에 접근하도록 플러그인 화면에서 다시 로그인하세요', // i18n-ok
    'Also search {name} files from the app (asks for read access to your files)': '앱에서 {name} 파일도 찾기(내 파일을 읽을 권한을 청합니다)', // i18n-ok
    'Saved. Sign in again to allow file search.': '저장했습니다. 파일 검색을 허락하도록 다시 로그인하세요.', // i18n-ok
    "File search is off. Turn it on in this plugin's settings and sign in again": '파일 검색이 꺼져 있습니다. 이 플러그인의 설정에서 켜고 다시 로그인하세요', // i18n-ok
    'This file is not text and cannot be read here. Open its link instead': '이 파일은 글이 아니어서 여기서 읽지 못합니다. 링크로 여세요', // i18n-ok
    'The file is too big to read here (up to {max} MB). Open its link instead': '파일이 너무 커서 여기서 읽지 못합니다({max} MB까지). 링크로 여세요', // i18n-ok
    'There is no task list in Microsoft To Do': 'Microsoft To Do에 할 일 목록이 없습니다', // i18n-ok
    // ---- 화면(index.html) ----
    Calendar: '일정', // i18n-ok
    Settings: '설정', // i18n-ok
    'Sign out': '로그아웃', // i18n-ok
    'Set up connection': '연결 준비', // i18n-ok
    'This plugin came without a client ID, so it signs in with your own OAuth client. Create one, then enter it under "connection info" at the top of this screen. You only need to do this once.': '이 플러그인에는 클라이언트 ID가 담겨 있지 않아 내 계정의 OAuth 클라이언트로 로그인합니다. 하나 만든 뒤 이 화면 맨 위의 "연결 정보"에 넣어 주세요. 한 번만 하면 됩니다.', // i18n-ok
    'Calendars to show': '보여 줄 캘린더', // i18n-ok
    Save: '저장', // i18n-ok
    Back: '돌아가기', // i18n-ok
    "Sign in to see your events. Your browser will open, and you'll come back here after you sign in.": '일정을 보려면 로그인하세요. 브라우저가 열리고, 로그인하면 이 화면으로 돌아옵니다.', // i18n-ok
    'Sign in': '로그인', // i18n-ok
    'Previous week': '이전 주', // i18n-ok
    Today: '오늘', // i18n-ok
    'Next week': '다음 주', // i18n-ok
    Refresh: '새로 고침', // i18n-ok
    'Add event': '일정 추가', // i18n-ok
    Title: '제목', // i18n-ok
    'All day': '종일', // i18n-ok
    'Location (optional)': '장소(없어도 됨)', // i18n-ok
    'Attendee emails (comma-separated, optional)': '참석자 전자 우편(쉼표로 나눔, 없어도 됨)', // i18n-ok
    'Send invitations to attendees': '참석자에게 초대 메일 보내기', // i18n-ok
    Create: '만들기', // i18n-ok

    // ---- 화면(panel.js) ----
    'Something went wrong.': '처리하지 못했습니다.', // i18n-ok
    'Signed in': '로그인됨', // i18n-ok
    'Not signed in': '로그인 전', // i18n-ok
    'Not set up': '설정 전', // i18n-ok
    'Enter a title.': '제목을 넣어 주세요.', // i18n-ok
    'Choose a date.': '날짜를 골라 주세요.', // i18n-ok
    'Enter the start and end times.': '시작과 끝 시간을 넣어 주세요.', // i18n-ok
    'Saved.': '저장했습니다.', // i18n-ok
    '{name} (default)': '{name} (기본)', // i18n-ok
    'Sign in in your browser…': '브라우저에서 로그인해 주세요…', // i18n-ok
    'Signed in.': '로그인했습니다.', // i18n-ok
    'Signed out.': '로그아웃했습니다.', // i18n-ok
    'Loading…': '불러오는 중…', // i18n-ok
    'There are too many events, so only some are shown.': '일정이 많아 일부만 보입니다.', // i18n-ok
    "Couldn't read {count} calendars.": '캘린더 {count}개는 읽지 못했습니다.', // i18n-ok
    'No events in this period.': '이 기간에 일정이 없습니다.', // i18n-ok
    '{date} · Today': '{date} · 오늘', // i18n-ok
    'Meeting note': '회의 노트', // i18n-ok
    'Create a meeting note from this event': '이 일정으로 회의 노트를 만듭니다', // i18n-ok
    '{count} attendees': '참석 {count}명', // i18n-ok
    'Online meeting': '온라인 회의', // i18n-ok
    'When: {date} {time}': '일시: {date} {time}', // i18n-ok
    'Location: {location}': '장소: {location}', // i18n-ok
    'Organizer: {organizer}': '주최: {organizer}', // i18n-ok
    'Attendees: {people}': '참석: {people}', // i18n-ok
    'Meeting link: <{link}>': '회의 링크: <{link}>', // i18n-ok
    'Source: {source}': '출처: {source}', // i18n-ok
    Agenda: '안건', // i18n-ok
    Notes: '메모', // i18n-ok
    'Action items': '할 일', // i18n-ok
    'Meeting note {stamp}': '회의 노트 {stamp}', // i18n-ok
    'Created note: {title}': '노트를 만들었습니다: {title}', // i18n-ok
    'Event created.': '일정을 만들었습니다.', // i18n-ok

    // ---- 입력 확인, 서비스 오류(common.js, core.js, provider.js) ----
    '{name}: must be YYYY-MM-DD or an ISO time (e.g. 2026-12-12T14:00)': '{name}: YYYY-MM-DD 또는 ISO 시각(예: 2026-12-12T14:00)이어야 합니다', // i18n-ok
    '{name}: unreadable time': '{name}: 읽을 수 없는 시각입니다', // i18n-ok
    'days: must be an integer from 1 to {max}': 'days: 1~{max}의 정수여야 합니다', // i18n-ok
    'to must be after from': 'to는 from보다 뒤여야 합니다', // i18n-ok
    'Can read up to {max} days at a time': '한 번에 {max}일까지 읽습니다', // i18n-ok
    '{name}: must not be empty': '{name}: 비어 있습니다', // i18n-ok
    '{name}: must be text': '{name}: 글이어야 합니다', // i18n-ok
    '{name}: up to {max} characters': '{name}: {max}자까지입니다', // i18n-ok
    'start: all-day events use YYYY-MM-DD': 'start: 종일 일정은 YYYY-MM-DD', // i18n-ok
    'end: an all-day event must end on a later date than its start (use the next day)': 'end: 종일 일정의 끝은 시작보다 뒤 날짜(그다음 날을 넣음)', // i18n-ok
    'end must be after start': 'end는 start보다 뒤여야 합니다', // i18n-ok
    'An event can last up to 14 days': '한 일정은 14일까지입니다', // i18n-ok
    'attendees: a list of email addresses (up to 50)': 'attendees: 전자 우편 주소 목록(50개까지)', // i18n-ok
    "attendees: some entries aren't email addresses": 'attendees: 전자 우편 주소가 아닌 것이 있습니다', // i18n-ok
    'Service error {status}': '서비스 오류 {status}', // i18n-ok
    'Service error {status}: {detail}': '서비스 오류 {status}: {detail}', // i18n-ok
    'Not signed in to {name}. Sign in from the Plugins screen in the app': '{name}에 로그인하지 않았습니다. 앱의 플러그인 화면에서 로그인해야 합니다', // i18n-ok
    '(No title)': '(제목 없음)', // i18n-ok
    'Outlook sends invitations to attendees. To send them, ask with notify: true': 'Outlook은 참석자에게 초대 메일을 보냅니다. 보내려면 notify: true로 청하세요', // i18n-ok

    // ---- 연결 준비 안내(provider.js의 setup) ----
    'In the Google Cloud console (console.cloud.google.com), create a project and enable the "Google Calendar API" and the "Google Tasks API".': 'Google Cloud 콘솔(console.cloud.google.com)에서 프로젝트를 만들고 "Google Calendar API"와 "Google Tasks API"를 사용 설정합니다.', // i18n-ok
    'Set up the "OAuth consent screen". If the app isn\'t published yet, add the account you\'ll use under "Test users".': '"OAuth 동의 화면"을 만들고, 게시 전이면 "테스트 사용자"에 쓸 계정을 더합니다.', // i18n-ok
    'Go to "Credentials" → "Create OAuth client ID" and choose "Desktop app" as the application type.': '"사용자 인증 정보" → "OAuth 클라이언트 ID 만들기" → 애플리케이션 유형은 "데스크톱 앱"을 고릅니다.', // i18n-ok
    'Enter the client ID and client secret you created under "connection info" at the top of this screen. They\'re locked in this device\'s keychain and sent only to Google.': '만든 클라이언트 ID와 클라이언트 보안 비밀을 이 화면 맨 위의 "연결 정보"에 넣습니다. 이 기기의 키 저장소로 잠가 두고 Google에만 보냅니다.', // i18n-ok
    'In the Microsoft Entra admin center (entra.microsoft.com), create an app with "App registrations" → "New registration". Choose the account type that fits the accounts you\'ll use (to also use personal accounts, choose "Accounts in any organizational directory and personal Microsoft accounts").': 'Microsoft Entra 관리 센터(entra.microsoft.com) → "앱 등록" → "새 등록"으로 앱을 만듭니다. 계정 유형은 쓸 계정에 맞게 고릅니다(개인 계정도 쓰려면 "모든 조직 디렉터리의 계정 및 개인 Microsoft 계정").', // i18n-ok
    'In "Authentication" → "Add a platform" → "Mobile and desktop applications", add http://localhost as a custom redirect URI. Turn on "Allow public client flows".': '"인증" → "플랫폼 추가" → "모바일 및 데스크톱 애플리케이션"에서 사용자 지정 리디렉션 URI로 http://localhost 를 더합니다. "공용 클라이언트 흐름 허용"을 켭니다.', // i18n-ok
    'In "API permissions", add the Microsoft Graph delegated permissions Calendars.ReadWrite, Tasks.ReadWrite, User.Read, and offline_access.': '"API 권한"에 Microsoft Graph의 위임된 권한 Calendars.ReadWrite, Tasks.ReadWrite, User.Read, offline_access를 더합니다.', // i18n-ok
    'Enter the Application (client) ID from "Overview" under "connection info" at the top of this screen. No client secret is needed (PKCE is used).': '"개요"의 애플리케이션(클라이언트) ID를 이 화면 맨 위의 "연결 정보"에 넣습니다. 클라이언트 비밀은 필요 없습니다(PKCE 사용).', // i18n-ok
  }

  let lang = 'en'

  /** 영어 문구를 지금 언어로. {name} 자리에 vars의 값을 넣는다(넣은 값은 다시 바꾸지 않는다) */
  function tr(s, vars) {
    const text = lang === 'ko' && Object.prototype.hasOwnProperty.call(KO, s) ? KO[s] : s
    if (!vars) return text
    return text.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m))
  }

  /** 앱에서 화면 언어를 받는다. call은 krillspace.call(코드) 또는 화면의 call. 못 받으면 영어 */
  async function load(call) {
    try {
      const r = await call('krillspace.locale', {})
      lang = r && r.lang === 'ko' ? 'ko' : 'en'
    } catch {
      lang = 'en'
    }
    return lang
  }

  /**
   * index.html의 고정 글(영어로 쓴 글, title, placeholder)을 지금 언어로 바꾼다.
   * 화면이 뜰 때 서비스의 글을 그리기 전에 한 번만 부른다(사전에 있는 글만 바꾼다)
   */
  function translatePage(root) {
    if (lang === 'en') return
    const has = (k) => Object.prototype.hasOwnProperty.call(KO, k)
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const v = n.nodeValue || ''
      const k = v.trim()
      if (k && has(k)) n.nodeValue = v.replace(k, () => KO[k])
    }
    for (const e of root.querySelectorAll('[title], [placeholder]')) {
      for (const a of ['title', 'placeholder']) {
        const k = e.getAttribute(a)
        if (k && has(k)) e.setAttribute(a, KO[k])
      }
    }
  }

  return { tr, load, translatePage, lang: () => lang, locale: () => (lang === 'ko' ? 'ko-KR' : 'en-US') }
})()

const tr = I18N.tr

// ---- common/common.js ----
// 일정 플러그인(Google Calendar, Outlook)이 함께 쓰는 함수. 화면(panel.js)과 코드(core.js) 양쪽에서 쓴다.
// 서비스마다 다른 것은 provider.js의 PROVIDER에 있다. 이 파일은 scripts/build-plugins.ts가 각 플러그인 폴더로 복사한다.
/* global tr */
/* exported CAL */
'use strict'

const CAL = (() => {
  const DAY = 24 * 60 * 60 * 1000
  const MAX_SPAN_DAYS = 62
  const pad = (n) => String(n).padStart(2, '0')
  const DATE = /^\d{4}-\d{2}-\d{2}$/
  const EMAIL = /^[^\s@<>]{1,200}@[^\s@<>]{1,200}$/

  /** 이 컴퓨터 시간대의 YYYY-MM-DD */
  const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const fromDate = (s) => {
    const [y, m, d] = s.split('-').map(Number)
    return new Date(y, m - 1, d)
  }
  const timeZone = () => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    } catch {
      return 'UTC'
    }
  }

  /** 'YYYY-MM-DD'(그날 0시) 또는 ISO 시각 */
  function when(v, name) {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(v)) throw new Error(tr('{name}: must be YYYY-MM-DD or an ISO time (e.g. 2026-12-12T14:00)', { name }))
    const d = DATE.test(v) ? fromDate(v) : new Date(v)
    if (Number.isNaN(d.getTime())) throw new Error(tr('{name}: unreadable time', { name }))
    return d
  }

  /** 읽을 기간. 기본은 오늘부터 7일. 62일까지 */
  function range(a) {
    a = a || {}
    const from = a.from ? when(a.from, 'from') : startOfDay(new Date())
    let to
    if (a.to) to = when(a.to, 'to')
    else {
      const days = a.days === undefined ? 7 : Number(a.days)
      if (!Number.isInteger(days) || days < 1 || days > MAX_SPAN_DAYS) throw new Error(tr('days: must be an integer from 1 to {max}', { max: MAX_SPAN_DAYS }))
      to = addDays(from, days)
    }
    if (to <= from) throw new Error(tr('to must be after from'))
    if (to - from > MAX_SPAN_DAYS * DAY + 2 * 60 * 60 * 1000) throw new Error(tr('Can read up to {max} days at a time', { max: MAX_SPAN_DAYS }))
    return { from, to }
  }

  function text(v, name, max, required) {
    if (v === undefined || v === null || v === '') {
      if (required) throw new Error(tr('{name}: must not be empty', { name }))
      return ''
    }
    if (typeof v !== 'string') throw new Error(tr('{name}: must be text', { name }))
    if (v.length > max) throw new Error(tr('{name}: up to {max} characters', { name, max }))
    return v
  }

  /** 새 일정의 입력을 확인한다. 종일이면 start·end는 'YYYY-MM-DD'(end는 그다음 날, 없으면 하루), 아니면 Date */
  function newEvent(a) {
    a = a || {}
    const title = text(a.title, 'title', 300, true).trim()
    const allDay = a.allDay === true
    let start
    let end
    if (allDay) {
      if (typeof a.start !== 'string' || !DATE.test(a.start.slice(0, 10))) throw new Error(tr('start: all-day events use YYYY-MM-DD'))
      start = a.start.slice(0, 10)
      end = a.end ? String(a.end).slice(0, 10) : localDate(addDays(fromDate(start), 1))
      if (!DATE.test(end) || end <= start) throw new Error(tr('end: an all-day event must end on a later date than its start (use the next day)'))
    } else {
      start = when(a.start, 'start')
      end = a.end ? when(a.end, 'end') : new Date(start.getTime() + 30 * 60 * 1000)
      if (end <= start) throw new Error(tr('end must be after start'))
      if (end - start > 14 * DAY) throw new Error(tr('An event can last up to 14 days'))
    }
    const attendees = a.attendees === undefined ? [] : a.attendees
    if (!Array.isArray(attendees) || attendees.length > 50) throw new Error(tr('attendees: a list of email addresses (up to 50)'))
    for (const m of attendees) if (typeof m !== 'string' || !EMAIL.test(m)) throw new Error(tr("attendees: some entries aren't email addresses"))
    return {
      title,
      allDay,
      start,
      end,
      location: text(a.location, 'location', 300, false),
      description: text(a.description, 'description', 8000, false),
      attendees,
      notify: a.notify === true,
    }
  }

  /** 새 할 일의 입력. due는 YYYY-MM-DD, link는 메모 끝에 붙인다(서비스마다 링크 칸이 달라서) */
  function newTask(a) {
    a = a || {}
    const title = text(a.title, 'title', 500, true).trim()
    const due = a.due === undefined || a.due === null || a.due === '' ? '' : String(a.due)
    if (due && !DATE.test(due)) throw new Error(tr('due: must be YYYY-MM-DD'))
    let notes = text(a.notes, 'notes', 8000, false).trim()
    const link = text(a.link, 'link', 2000, false)
    if (link) notes = notes ? `${notes}\n${link}` : link
    return { title, due, notes }
  }

  /** 할 일 고치기의 입력. 준 것만 바꾼다. due·notes가 null이면 지운다. id는 '목록~할 일' */
  function taskPatch(a) {
    a = a || {}
    const id = text(a.id, 'id', 2048, true)
    const cut = id.indexOf('~')
    if (cut <= 0 || cut === id.length - 1) throw new Error(tr('id: not a task id from this plugin'))
    const p = { list: id.slice(0, cut), task: id.slice(cut + 1) }
    if (a.done !== undefined) {
      if (typeof a.done !== 'boolean') throw new Error(tr('done: must be true or false'))
      p.done = a.done
    }
    if (a.title !== undefined) p.title = text(a.title, 'title', 500, true).trim()
    if (a.due === null) p.due = null
    else if (a.due !== undefined) {
      if (typeof a.due !== 'string' || !DATE.test(a.due)) throw new Error(tr('due: must be YYYY-MM-DD'))
      p.due = a.due
    }
    if (a.notes === null) p.notes = null
    else if (a.notes !== undefined) p.notes = text(a.notes, 'notes', 8000, false).trim()
    return p
  }

  /** 서비스의 응답을 JSON으로. 실패 상태면 서비스가 준 오류 글과 함께 던진다 */
  function json(r) {
    let body = null
    try {
      body = r.body ? JSON.parse(r.body) : null
    } catch {
      body = null
    }
    if (r.status >= 200 && r.status < 300) return body
    const e = body && body.error
    const detail = typeof e === 'string' ? e : e && typeof e.message === 'string' ? e.message : ''
    throw new Error(detail ? tr('Service error {status}: {detail}', { status: r.status, detail: detail.slice(0, 200) }) : tr('Service error {status}', { status: r.status }))
  }

  /** 일정들을 시작 순으로, 같은 것은 하나로 */
  function sortEvents(list) {
    const seen = new Set()
    return list
      .filter((e) => {
        const k = `${e.calendar}/${e.id}`
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
      .sort((a, b) => key(a).localeCompare(key(b)))
  }
  const key = (e) => (e.allDay ? `${e.start}T00:00:00.000Z` : e.start)

  /** 검색어(제목, 장소, 참석자)로 거른다 */
  function matches(e, q) {
    if (!q) return true
    const s = q.toLowerCase()
    return [e.title, e.location, e.organizer, ...e.attendees.map((x) => `${x.name} ${x.email}`)].some((v) => (v || '').toLowerCase().includes(s))
  }

  return { DAY, pad, localDate, startOfDay, addDays, fromDate, timeZone, when, range, newEvent, newTask, taskPatch, json, sortEvents, matches, text }
})()

// ---- outlook/provider.js ----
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

// ---- common/core.js ----
// 일정 플러그인의 코드 부분. 앱이 띄운 숨은 창에서 돈다(Node 없음, krillspace 객체만 있음).
// plugin.json에 밝힌 명령(status, calendars, events, createEvent, 할 일의 tasks, createTask, updateTask)을 처리한다. AI와 플러그인 화면이 이 명령을 부른다.
// 서비스에 보내는 요청은 앱이 대신 보내고(krillspace.http.request), 로그인 토큰도 앱이 붙인다(auth). 이 코드는 토큰을 보지 않는다.
/* global krillspace, CAL, PROVIDER, I18N, tr */
'use strict'

const api = (command, args) =>
  krillspace.call(command, args).catch((e) => {
    throw new Error(`${(e && e.code) || ''} ${(e && e.message) || ''}`.trim())
  })
const http = (req) => api('krillspace.http.request', Object.assign({}, req, { auth: PROVIDER.auth }))
const stored = (key) => api('krillspace.storage.get', { key })

/** 명령을 받을 때마다 앱의 화면 언어를 다시 받는다(설정에서 바뀔 수 있음). 오류 글이 그 언어로 나간다 */
const handle = (name, fn) =>
  krillspace.handle(name, async (args) => {
    await I18N.load(krillspace.call)
    return fn(args)
  })

async function signedIn() {
  const s = await api('krillspace.oauth.status', { name: PROVIDER.auth })
  if (!s.signedIn) throw new Error(`PLUGIN-0021 ${tr('Not signed in to {name}. Sign in from the Plugins screen in the app', { name: PROVIDER.title })}`)
}

/** 서비스에서 켜 둔 캘린더(Google은 캘린더 화면에 보이게 해 둔 것). 10분 동안 기억한다 */
let shownCache = null
async function shownCalendars() {
  if (!PROVIDER.readShown) return [PROVIDER.defaultCalendar]
  if (shownCache && Date.now() - shownCache.at < 10 * 60 * 1000) return shownCache.ids
  const ids = (await PROVIDER.calendars(http)).filter((c) => c.shown).map((c) => c.id)
  shownCache = { at: Date.now(), ids: ids.length ? ids.slice(0, 20) : [PROVIDER.defaultCalendar] }
  return shownCache.ids
}

/** 읽을 캘린더: 인자로 준 것, 화면에서 고른 것, 없으면 서비스에서 켜 둔 캘린더 */
async function calendarsFor(args) {
  if (args && typeof args.calendar === 'string' && args.calendar) return [args.calendar.slice(0, 400)]
  const picked = await stored('calendars')
  return Array.isArray(picked) && picked.length > 0 ? picked.slice(0, 20) : shownCalendars()
}

handle('status', async () => {
  const s = await api('krillspace.oauth.status', { name: PROVIDER.auth })
  // 로그인에 쓸 클라이언트(플러그인에 담겨 온 것이나 사용자가 넣은 것)가 있는가
  return { provider: PROVIDER.title, configured: s.client === 'bundled' || s.client === 'user', signedIn: s.signedIn, timeZone: CAL.timeZone() }
})

handle('calendars', async () => {
  await signedIn()
  return { calendars: await PROVIDER.calendars(http) }
})

handle('events', async (args) => {
  args = args || {}
  const r = CAL.range(args)
  const query = CAL.text(args.query, 'query', 200, false)
  await signedIn()
  const cals = await calendarsFor(args)
  const got = []
  let truncated = false
  let failed = 0
  let first = null
  for (const c of cals) {
    try {
      const part = await PROVIDER.events(http, r, c)
      got.push(...part.events)
      truncated = truncated || part.truncated
    } catch (e) {
      // 캘린더 하나(구독한 캘린더 등)가 막혀도 나머지는 보여 준다. 모두 막히면 오류
      if (cals.length === 1) throw e
      failed++
      first = first || e
    }
  }
  if (failed === cals.length) throw first
  const events = CAL.sortEvents(got).filter((e) => CAL.matches(e, query) && (args.includeCancelled === true || e.status !== 'cancelled'))
  return { provider: PROVIDER.title, from: r.from.toISOString(), to: r.to.toISOString(), timeZone: CAL.timeZone(), count: events.length, truncated, failedCalendars: failed, events }
})

handle('createEvent', async (args) => {
  const ev = CAL.newEvent(args)
  await signedIn()
  return { provider: PROVIDER.title, event: await PROVIDER.createEvent(http, ev) }
})

// ─── 할 일(Google Tasks, Microsoft To Do): 앱의 할 일 목록(plugin.json의 tasks)이 부른다 ───
/** 예전에 할 일·파일 권한 없이 로그인했으면 서비스가 403을 준다: 다시 로그인하라고 알린다 */
const taskCall = async (fn) => {
  try {
    return await fn()
  } catch (e) {
    if (/ 403\b/.test(String(e && e.message))) throw new Error(`${e.message} · ${tr('Sign in again from the Plugins screen to allow access to tasks and files')}`)
    throw e
  }
}

handle('tasks', async (args) => {
  await signedIn()
  const done = !!(args && args.done === true)
  const r = await taskCall(() => PROVIDER.tasks(http, done))
  return { provider: PROVIDER.title, count: r.tasks.length, truncated: r.truncated, tasks: r.tasks }
})

handle('createTask', async (args) => {
  const task = CAL.newTask(args)
  await signedIn()
  return { provider: PROVIDER.title, task: await taskCall(() => PROVIDER.createTask(http, task)) }
})

handle('updateTask', async (args) => {
  const patch = CAL.taskPatch(args)
  await signedIn()
  return { provider: PROVIDER.title, task: await taskCall(() => PROVIDER.updateTask(http, patch)) }
})

// ─── 파일(Google Drive, OneDrive): 앱의 통합 검색(plugin.json의 files)과 AI가 부른다. 사용자가 켰을 때만 ───
async function filesOn() {
  if ((await stored('files')) !== true) throw new Error(tr('File search is off. Turn it on in this plugin\'s settings and sign in again'))
  await signedIn()
}

handle('files', async (args) => {
  args = args || {}
  const query = CAL.text(args.query, 'query', 200, true).trim()
  const limit = Math.min(Math.max(Number(args.limit) || 10, 1), 50)
  // 통합 검색은 켜지 않은 출처를 조용히 건너뛴다
  if ((await stored('files')) !== true) return { provider: PROVIDER.files.name, off: true, files: [] }
  await signedIn()
  return { provider: PROVIDER.files.name, files: await taskCall(() => PROVIDER.searchFiles(http, query, limit)) }
})

if (PROVIDER.fileText) {
  handle('fileText', async (args) => {
    const id = CAL.text((args || {}).id, 'id', 1024, true)
    await filesOn()
    return taskCall(() => PROVIDER.fileText(http, id))
  })
}

krillspace.ready()
