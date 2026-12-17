// 일정·마감 위젯: 작업 탭의 대화 위. 그 업무에 붙은 일정(calendar.events의 project)으로 오늘·이번 주 일정과 마감(D-day)을 보인다.
// 기본 업무에서는 "아직 업무에 안 붙은 일정"(untagged)을 보이고 거기서 업무를 골라 붙인다(calendar.tagEvent).
// 마감: 사용자가 깃발로 표시한 일정(이 기기의 krillspace.storage), 그리고 제목에 마감·deadline·due가 든 종일 일정.
/* global K, tr, call, el, $, dayStart, addDays, startOf, dayText, timeText, keyOf, onMessage */
'use strict'

const AHEAD = 60
const DEADLINE_WORD = /마감|deadline|\bdue\b/i // i18n-ok
const MAX_MARKS = 500
const state = { project: '', projects: [], marks: {}, events: [], adding: false, loading: false, again: false }

const isDefault = () => !state.project || state.project === 'default'
const isDeadline = (e) => !!state.marks[keyOf(e)] || (e.allDay && DEADLINE_WORD.test(e.title || ''))
const iso = (d) => d.toISOString()
const fail = (e) => say(`${(e && e.message) || tr('Something went wrong.')}${e && e.code ? ` (${e.code})` : ''}`, 'error')
function say(text, kind) {
  $('status').textContent = text || ''
  $('status').className = kind || ''
}

async function boot(init) {
  await K.load()
  K.translatePage(document.body)
  state.project = (init.context && init.context.project) || ''
  try {
    state.marks = (await call('krillspace.storage.get', { key: 'deadlines' })) || {}
  } catch {
    state.marks = {}
  }
  try {
    const r = await call('ai.projects', {})
    state.projects = (r.projects || []).filter((p) => p.id !== 'default')
  } catch {
    state.projects = []
  }
  void load()
}

async function load() {
  if (state.loading) return void (state.again = true)
  state.loading = true
  try {
    const today = dayStart(new Date())
    if (isDefault()) {
      const r = await call('calendar.events', { from: iso(today), to: iso(addDays(today, 7)), untagged: true })
      state.events = r.events.filter((e) => e.status !== 'cancelled')
    } else {
      const r = await call('calendar.events', { from: iso(today), to: iso(addDays(today, AHEAD)), project: state.project })
      state.events = r.events.filter((e) => e.status !== 'cancelled')
    }
    say('')
    render()
    if (state.adding) await loadAdding()
  } catch (e) {
    fail(e)
  } finally {
    state.loading = false
    if (state.again) {
      state.again = false
      void load()
    }
  }
}

function row(e, extra) {
  const r = el('div', 'row')
  r.dataset.testid = 'dl-event'
  r.append(el('span', 'when', `${dayText(startOf(e))} ${timeText(e)}`), el('span', 'title', e.title || '-'))
  if (extra) r.append(extra)
  return r
}

function flag(e) {
  const on = !!state.marks[keyOf(e)]
  const b = el('button', `flag${isDeadline(e) ? ' on' : ''}`, '⚑')
  b.type = 'button'
  b.dataset.testid = 'dl-flag'
  b.title = on ? tr('Not a deadline') : tr('Mark as deadline')
  b.setAttribute('aria-label', b.title)
  b.addEventListener('click', async () => {
    const next = { ...state.marks }
    if (on) delete next[keyOf(e)]
    else next[keyOf(e)] = startOf(e).getTime()
    // 오래된 표시부터 줄인다
    const keys = Object.keys(next)
    if (keys.length > MAX_MARKS) for (const k of keys.sort((a, b) => next[a] - next[b]).slice(0, keys.length - MAX_MARKS)) delete next[k]
    state.marks = next
    render()
    await call('krillspace.storage.set', { key: 'deadlines', value: next }).catch(fail)
  })
  return b
}

function render() {
  const list = $('list')
  list.replaceChildren()
  $('deadlines').replaceChildren()
  $('add').hidden = isDefault()
  if (isDefault()) return renderDefault(list)
  const today = dayStart(new Date())
  const week = addDays(today, 7)
  // 마감: 앞으로 AHEAD일 안의 것, 가까운 것부터 D-n
  for (const e of state.events.filter(isDeadline).slice(0, 6)) {
    const n = Math.round((dayStart(startOf(e)) - today) / 86400000)
    const chip = el('span', `chip${n <= 3 ? ' soon' : ''}`, `${n === 0 ? 'D-day' : `D-${n}`} ${e.title || '-'}`)
    chip.dataset.testid = 'dl-dday'
    chip.title = `${dayText(startOf(e))} ${timeText(e)}`
    $('deadlines').append(chip)
  }
  const near = state.events.filter((e) => startOf(e) < week)
  const todays = near.filter((e) => startOf(e) < addDays(today, 1))
  const later = near.filter((e) => startOf(e) >= addDays(today, 1))
  if (!near.length) {
    list.append(el('p', 'faint', tr('No events for this project today or this week.')), el('p', 'faint', tr('Add events with + or ask the AI in this conversation to create one.')))
    return
  }
  if (todays.length) list.append(el('div', 'label', tr('Today')), ...todays.map((e) => row(e, flag(e))))
  if (later.length) list.append(el('div', 'label', tr('This week')), ...later.map((e) => row(e, flag(e))))
}

/** 기본 업무: 이번 주의 안 붙은 일정과, 붙일 업무 고르기 */
function renderDefault(list) {
  list.append(el('div', 'label', tr('Not in a project yet (this week)')))
  if (!state.events.length) return void list.append(el('p', 'faint', tr('Every event this week is in a project.')))
  for (const e of state.events) list.append(row(e, pick(e)))
}

function pick(e) {
  const s = el('select', 'pick')
  s.dataset.testid = 'dl-pick'
  s.append(new Option(tr('Add to…'), ''))
  for (const p of state.projects) s.append(new Option(p.name, p.id))
  s.addEventListener('change', () => s.value && void tag(e, s.value))
  return s
}

async function tag(e, project) {
  try {
    await call('calendar.tagEvent', { source: e.source, id: e.id, start: e.start, project, on: true })
    await load()
  } catch (err) {
    fail(err)
  }
}

/** 이 업무에 붙이기: 앞으로 2주의 안 붙은 일정 */
async function loadAdding() {
  const box = $('adding')
  const today = dayStart(new Date())
  const r = await call('calendar.events', { from: today.toISOString(), to: addDays(today, 14).toISOString(), untagged: true })
  const items = r.events.filter((e) => e.status !== 'cancelled')
  const list = $('adding-list')
  list.replaceChildren()
  if (!items.length) list.append(el('p', 'faint', tr('Every event in the next two weeks is already in a project.')))
  for (const e of items) {
    const b = el('button', 'small', tr('Add to this project'))
    b.type = 'button'
    b.dataset.testid = 'dl-add-one'
    b.addEventListener('click', () => void tag(e, state.project))
    list.append(row(e, b))
  }
  box.hidden = false
}

$('add').addEventListener('click', () => {
  state.adding = !state.adding
  if (state.adding) void loadAdding().catch(fail)
  else $('adding').hidden = true
})
$('adding-close').addEventListener('click', () => {
  state.adding = false
  $('adding').hidden = true
})
$('reload').addEventListener('click', () => void load())

let timer
onMessage({
  init: (m) => void boot(m),
  context: (m) => {
    state.project = (m.context && m.context.project) || ''
    state.adding = false
    $('adding').hidden = true
    void load()
  },
  event: (ev) => {
    if (!ev || ev.name !== 'calendar.changed') return
    clearTimeout(timer)
    timer = setTimeout(() => void load(), 300)
  },
})
// 날짜가 바뀌면 다시 읽는다
setInterval(() => void load(), 10 * 60_000)
