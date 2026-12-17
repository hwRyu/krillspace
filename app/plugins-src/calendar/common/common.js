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
