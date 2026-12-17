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
