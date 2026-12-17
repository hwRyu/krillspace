// 일정 플러그인의 화면. 앱 화면의 격리 프레임에서 돈다. 앱과는 postMessage로만 말한다.
// 서비스에서 온 글(일정 제목, 장소, 이름)은 모두 textContent로만 그린다.
// 프레임에 allow-forms가 없어 form의 submit이 일어나지 않는다. 그래서 단추의 click으로 받는다.
/* global CAL, PROVIDER, I18N, tr */
'use strict'

const $ = (id) => document.getElementById(id)
const el = (tag, cls, text) => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

// ---- 앱과 말하기 ----
let seq = 0
const waiting = new Map()
const call = (command, args) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    waiting.set(id, { resolve, reject })
    parent.postMessage({ krillspacePlugin: 1, type: 'call', id, command, args: args || {} }, '*')
  })
const own = (name, args) => call(`plugin.${PROVIDER.plugin}.${name}`, args)

/** 코드 부분이 아직 뜨는 중이면(PLUGIN-0008) 조금 기다렸다 다시 부른다 */
async function ownRetry(name, args) {
  for (let i = 0; ; i++) {
    try {
      return await own(name, args)
    } catch (e) {
      if (!e || e.code !== 'PLUGIN-0008' || i >= 6) throw e
      await new Promise((r) => setTimeout(r, 800))
    }
  }
}

// ---- 상태 ----
// config.client: 로그인에 쓸 클라이언트가 어디 것인가(앱이 쥐고 있고 값은 주지 않는다). none이면 사용자가 화면 위의 "연결 정보"에 넣어야 한다
const state = { from: CAL.startOfDay(new Date()), days: 7, config: { client: 'none', files: false }, signedIn: false, busy: false }

function say(text, kind) {
  const s = $('status')
  s.textContent = text || ''
  s.className = kind || ''
}
const fail = (e) => say(`${(e && e.message) || tr('Something went wrong.')}${e && e.code ? ` (${e.code})` : ''}`, 'error')

function show(view) {
  for (const v of ['setup', 'login', 'agenda']) $(v).hidden = v !== view
  $('logout').hidden = !state.signedIn
  $('settings').hidden = view === 'setup'
  $('account').textContent = state.signedIn ? tr('Signed in') : state.config.client !== 'none' ? tr('Not signed in') : tr('Not set up')
}

async function boot() {
  // 앱의 화면 언어를 먼저 받아 고정 글을 바꾼다(받기 전에는 영어로 보인다)
  await I18N.load(call)
  document.documentElement.lang = I18N.lang()
  I18N.translatePage(document.body)
  setFormats()
  $('title').textContent = PROVIDER.title
  document.title = PROVIDER.title
  const list = $('setup-steps')
  list.replaceChildren(...PROVIDER.setup.map((t) => el('li', '', tr(t))))
  $('files-label').textContent = tr('Also search {name} files from the app (asks for read access to your files)', { name: PROVIDER.files.name })
  try {
    const [st, files] = await Promise.all([call('krillspace.oauth.status', { name: PROVIDER.auth }), call('krillspace.storage.get', { key: 'files' })])
    state.config = { client: st.client || 'none', files: files === true }
    state.signedIn = st.signedIn
  } catch (e) {
    fail(e)
  }
  route()
}

function route() {
  if (state.config.client === 'none') return openSetup()
  if (!state.signedIn) return show('login')
  show('agenda')
  void load()
}

// ---- 설정 ----
function openSetup() {
  // 클라이언트가 플러그인에 담겨 오지 않았고 사용자가 넣지도 않았을 때만 만드는 법을 보인다
  $('setup-guide').hidden = state.config.client !== 'none'
  $('files-on').checked = state.config.files
  $('calendars').replaceChildren()
  $('calendars-box').hidden = !state.signedIn
  show('setup')
  if (state.signedIn) void loadCalendars()
}

async function saveSetup() {
  try {
    const picked = [...document.querySelectorAll('#calendars input:checked')].map((i) => i.value)
    if (!$('calendars-box').hidden) await call('krillspace.storage.set', { key: 'calendars', value: picked.length ? picked : null })
    const files = $('files-on').checked
    await call('krillspace.storage.set', { key: 'files', value: files || null })
    // 파일 권한을 새로 청해야 하면 예전 로그인은 쓸 수 없다(클라이언트를 바꾸면 앱이 로그인을 푼다)
    const again = state.signedIn && files && !state.config.files
    if (again) {
      await call('krillspace.oauth.logout', { name: PROVIDER.auth })
      state.signedIn = false
    }
    state.config = { ...state.config, files }
    say(again && files ? tr('Saved. Sign in again to allow file search.') : tr('Saved.'))
    route()
  } catch (e) {
    fail(e)
  }
}

async function loadCalendars() {
  try {
    const [r, picked] = await Promise.all([ownRetry('calendars'), call('krillspace.storage.get', { key: 'calendars' })])
    // 고른 적이 없으면 서비스에서 켜 둔 캘린더(코드 쪽 기본값과 같음)
    const chosen = new Set(Array.isArray(picked) && picked.length ? picked : r.calendars.filter((c) => c.shown).map((c) => c.id))
    $('calendars').replaceChildren(
      ...r.calendars.map((c) => {
        const label = el('label', 'check')
        const box = el('input')
        box.type = 'checkbox'
        box.value = c.id
        box.checked = chosen.has(c.id)
        label.append(box, el('span', '', c.primary ? tr('{name} (default)', { name: c.name }) : c.name))
        return label
      }),
    )
  } catch (e) {
    fail(e)
  }
}

// ---- 로그인 ----
async function login() {
  say(tr('Sign in in your browser…'))
  try {
    await call('krillspace.oauth.login', { name: PROVIDER.auth, config: PROVIDER.oauth(state.config) })
    state.signedIn = true
    say(tr('Signed in.'))
    route()
  } catch (e) {
    fail(e)
  }
}

async function logout() {
  try {
    await call('krillspace.oauth.logout', { name: PROVIDER.auth })
    state.signedIn = false
    say(tr('Signed out.'))
    route()
  } catch (e) {
    fail(e)
  }
}

// ---- 일정 ----
// 날짜 표기는 화면 언어를 받은 뒤 정한다(boot)
let dayFmt = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', weekday: 'short' })
let timeFmt = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
function setFormats() {
  dayFmt = new Intl.DateTimeFormat(I18N.locale(), { month: 'long', day: 'numeric', weekday: 'short' })
  timeFmt = new Intl.DateTimeFormat(I18N.locale(), { hour: '2-digit', minute: '2-digit', hour12: false })
}
const dayOf = (e) => (e.allDay ? e.start : CAL.localDate(new Date(e.start)))
const timeOf = (e) => (e.allDay ? tr('All day') : `${timeFmt.format(new Date(e.start))}–${timeFmt.format(new Date(e.end))}`)

async function load() {
  if (state.busy) return
  state.busy = true
  const to = CAL.addDays(state.from, state.days)
  $('range').textContent = `${dayFmt.format(state.from)} – ${dayFmt.format(CAL.addDays(to, -1))}`
  say(tr('Loading…'))
  try {
    const r = await ownRetry('events', { from: CAL.localDate(state.from), days: state.days })
    render(r.events)
    say([r.truncated ? tr('There are too many events, so only some are shown.') : '', r.failedCalendars ? tr("Couldn't read {count} calendars.", { count: r.failedCalendars }) : ''].filter(Boolean).join(' '))
  } catch (e) {
    fail(e)
  } finally {
    state.busy = false
  }
}

function render(events) {
  const list = $('list')
  list.replaceChildren()
  if (events.length === 0) {
    list.append(el('p', 'empty', tr('No events in this period.')))
    return
  }
  let day = ''
  for (const e of events) {
    const d = dayOf(e)
    if (d !== day) {
      day = d
      const date = dayFmt.format(CAL.fromDate(d))
      list.append(el('h2', 'day', d === CAL.localDate(new Date()) ? tr('{date} · Today', { date }) : date))
    }
    const row = el('div', `event${e.status === 'tentative' ? ' tentative' : ''}`)
    row.dataset.testid = 'cal-event'
    const head = el('div', 'event-head')
    head.append(el('span', 'time', timeOf(e)), el('span', 'title', e.title))
    const note = el('button', 'link', tr('Meeting note'))
    note.title = tr('Create a meeting note from this event')
    note.addEventListener('click', () => void meetingNote(e))
    head.append(note)
    row.append(head)
    const meta = [e.location, e.attendees.length ? tr('{count} attendees', { count: e.attendees.length }) : '', e.meeting ? tr('Online meeting') : ''].filter(Boolean)
    if (meta.length) row.append(el('div', 'meta', meta.join(' · ')))
    list.append(row)
  }
}

/** 일정으로 회의 노트를 만든다. 일정 제목은 밖에서 온 글이라 노트의 파일 이름에 넣지 않고(앱 로그에 남음) 본문에만 쓴다 */
async function meetingNote(e) {
  const start = e.allDay ? CAL.fromDate(e.start) : new Date(e.start)
  const stamp = `${CAL.localDate(start)} ${e.allDay ? tr('All day') : `${CAL.pad(start.getHours())}-${CAL.pad(start.getMinutes())}`}`
  const people = e.attendees.map((a) => a.name || a.email).filter(Boolean)
  const lines = [
    `# ${e.title}`,
    '',
    `- ${tr('When: {date} {time}', { date: dayFmt.format(start), time: timeOf(e) })}`,
    e.location ? `- ${tr('Location: {location}', { location: e.location })}` : null,
    e.organizer ? `- ${tr('Organizer: {organizer}', { organizer: e.organizer })}` : null,
    people.length > 0 ? `- ${tr('Attendees: {people}', { people: people.join(', ') })}` : null,
    e.meeting ? `- ${tr('Meeting link: <{link}>', { link: e.meeting })}` : null,
    `- ${tr('Source: {source}', { source: PROVIDER.title })}`,
    '',
    `## ${tr('Agenda')}`,
    '',
    `## ${tr('Notes')}`,
    '',
    `## ${tr('Action items')}`,
    '',
    '- [ ] ',
    '',
  ].filter((x) => x !== null)
  try {
    const title = tr('Meeting note {stamp}', { stamp })
    await call('note.create', { title, content: lines.join('\n') })
    say(tr('Created note: {title}', { title }))
  } catch (err) {
    fail(err)
  }
}

// ---- 일정 추가 ----
function openCreate() {
  const f = $('create')
  f.hidden = !f.hidden
  if (f.hidden) return
  // 다음 정각부터 한 시간. 밤 11시가 넘으면 날짜도 다음 날로 넘긴다
  const start = new Date()
  start.setHours(start.getHours() + 1, 0, 0, 0)
  const end = new Date(start.getTime() + 3600000)
  $('new-date').value = CAL.localDate(start)
  $('new-start').value = `${CAL.pad(start.getHours())}:00`
  $('new-end').value = `${CAL.pad(end.getHours())}:00`
  $('new-title').focus()
}

async function create() {
  const date = $('new-date').value
  const allDay = $('new-allday').checked
  const title = $('new-title').value.trim()
  if (!title) return say(tr('Enter a title.'), 'error'), $('new-title').focus()
  if (!date) return say(tr('Choose a date.'), 'error')
  const from = $('new-start').value
  const to = $('new-end').value
  if (!allDay && (!from || !to)) return say(tr('Enter the start and end times.'), 'error')
  // 끝 시간이 시작보다 앞이면(23:00–01:00) 밤을 넘는 일정으로 보고 끝을 다음 날로
  const endDate = !allDay && to <= from ? CAL.localDate(CAL.addDays(CAL.fromDate(date), 1)) : date
  const attendees = $('new-attendees')
    .value.split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const args = allDay
    ? { title, start: date, allDay: true }
    : { title, start: `${date}T${from}`, end: `${endDate}T${to}` }
  Object.assign(args, { location: $('new-location').value, attendees, notify: $('new-notify').checked })
  try {
    await own('createEvent', args)
    $('create').reset()
    $('create').hidden = true
    say(tr('Event created.'))
    await load()
  } catch (e) {
    fail(e)
  }
}

// ---- 연결 ----
window.addEventListener('message', (e) => {
  const m = e.data
  if (!m || m.krillspacePlugin !== 1) return
  if (m.type === 'result') {
    const w = waiting.get(m.id)
    waiting.delete(m.id)
    if (w) (m.ok ? w.resolve(m.value) : w.reject(m.error))
  } else if (m.type === 'init') void boot()
})

$('save-setup').addEventListener('click', () => void saveSetup())
$('cancel-setup').addEventListener('click', () => (state.config.client !== 'none' ? route() : undefined))
$('login-btn').addEventListener('click', () => void login())
$('logout').addEventListener('click', () => void logout())
$('settings').addEventListener('click', () => openSetup())
$('prev').addEventListener('click', () => {
  state.from = CAL.addDays(state.from, -state.days)
  void load()
})
$('next').addEventListener('click', () => {
  state.from = CAL.addDays(state.from, state.days)
  void load()
})
$('today').addEventListener('click', () => {
  state.from = CAL.startOfDay(new Date())
  void load()
})
$('refresh').addEventListener('click', () => void load())
$('add').addEventListener('click', () => openCreate())
$('new-allday').addEventListener('change', () => {
  for (const id of ['new-start', 'new-end']) $(id).disabled = $('new-allday').checked
})
$('create-btn').addEventListener('click', () => void create())

parent.postMessage({ krillspacePlugin: 1, type: 'ready' }, '*')
