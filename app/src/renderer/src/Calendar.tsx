// 일정 탭: 일정 출처(일정 플러그인)의 일정을 모아 달·주 달력으로 보인다.
// 왼쪽 칸에는 출처 목록(보이기·색)과 고른 날의 일정 또는 고른 일정의 자세한 내용, 가운데에는 달력.
// 일정의 글(제목, 장소 등)은 플러그인이 준 것이므로 글자로만 그린다.

import { AiMenu } from './AiMenu'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CalendarEvent, CalendarEventsView, CalendarSource, ChannelInfo, WorkspaceInfo } from '../../shared/api'
import { bridge, cmd, CommandError } from './api'
import { t, getLang } from '../../shared/i18n'
import { Icon, IconButton } from './Icon'
import { TasksPanel } from './Tasks'
import { ProjectSelect } from './ProjectPick'
import { getDragLink, hasDragLink } from './dragLink'
import { isMultiDay, weekSegments, type Segment } from './calendarLanes'
import { askAgent, meetingFollowPrompt, meetingPrepPrompt, type MeetingInfo } from './agentAsk'
import { channelTitle } from './ChatExtras'
import { EVENT_ASK, EVENT_PLAIN, withEventAsk } from './MessageActions'
import { DEFAULT_REMIND, DEFAULT_REMIND_ALL_DAY, REMIND_ALL_DAY, REMIND_TIMED, eventLink, remindLabel } from '../../shared/remind'
import { GoLink, GO_PLUGINS, goTab, openSettings } from './goto'

type View = 'month' | 'week'
const DAY = 86400000
const WEEKDAYS = getLang() === 'ko' ? ['일', '월', '화', '수', '목', '금', '토'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] // i18n-ok
/** 보고 있는 동안 다시 읽는 간격 */
const REFRESH_MS = 5 * 60 * 1000

const pad = (n: number) => String(n).padStart(2, '0')
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
/** YYYY-MM-DD를 이 컴퓨터 시간대의 그날 0시로 */
const fromKey = (k: string) => {
  const [y, m, d] = k.split('-').map(Number)
  return new Date(y, m - 1, d)
}
const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

/** 보이는 기간: 달 보기는 그 달을 덮는 6주(일요일부터), 주 보기는 그 주 */
export function rangeOf(view: View, cursor: Date): { from: Date; days: number } {
  if (view === 'week') {
    const s = startOfDay(cursor)
    return { from: addDays(s, -s.getDay()), days: 7 }
  }
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1)
  return { from: addDays(first, -first.getDay()), days: 42 }
}

/** 일정이 차지하는 시간 [시작, 끝). 종일 일정의 끝은 다음 날 0시(포함하지 않음) */
export function spanOf(e: CalendarEvent): [number, number] {
  if (e.allDay) {
    const s = fromKey(e.start.slice(0, 10)).getTime()
    const end = e.end ? fromKey(e.end.slice(0, 10)).getTime() : s + DAY
    return [s, Math.max(end, s + DAY)]
  }
  const s = Date.parse(e.start)
  const end = e.end ? Date.parse(e.end) : s
  return [s, Math.max(end, s)]
}

/** 그날에 걸친 일정(종일 먼저, 그다음 시작 순) */
export function eventsOn(events: CalendarEvent[], day: Date): CalendarEvent[] {
  const a = startOfDay(day).getTime()
  const b = addDays(day, 1).getTime()
  return events
    .filter((e) => {
      const [s, end] = spanOf(e)
      return s < b && (end > a || (end === s && s >= a))
    })
    .sort((x, y) => (x.allDay !== y.allDay ? (x.allDay ? -1 : 1) : spanOf(x)[0] - spanOf(y)[0]))
}

/** 에이전트에게 넘길 회의 정보(링크로 에이전트가 다시 찾을 수 있게) */
export function meetingInfo(e: CalendarEvent): MeetingInfo {
  return {
    title: e.title || t('(Untitled)'),
    when: `${dateText(e.allDay ? fromKey(e.start.slice(0, 10)) : new Date(e.start))} ${timeText(e)}`,
    link: eventLink(e.source, e.id, e.start, e.allDay),
    attendees: (e.attendees ?? []).map((a) => a.name || a.email || '').filter(Boolean).slice(0, 30),
  }
}

export function timeText(e: CalendarEvent): string {
  if (e.allDay) {
    const [s, end] = spanOf(e)
    const days = Math.round((end - s) / DAY)
    return days > 1 ? t('All day · {days} days', { days }) : t('All day')
  }
  const s = new Date(e.start)
  const end = e.end ? new Date(e.end) : undefined
  if (!end || end.getTime() === s.getTime()) return hm(s)
  return dayKey(s) === dayKey(end) ? `${hm(s)} – ${hm(end)}` : `${hm(s)} – ${end.getMonth() + 1}/${end.getDate()} ${hm(end)}`
}

const dateText = (d: Date) =>
  getLang() === 'ko'
    ? `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})` // i18n-ok
    : d.toLocaleDateString('en-US', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' })

/** 회의 노트의 제목과 본문. 노트 파일 이름은 로그에 남으므로 제목에는 날짜·시각만, 일정 제목은 본문에 넣는다 */
export function meetingNote(e: CalendarEvent, sourceName: string): { title: string; content: string } {
  const start = e.allDay ? fromKey(e.start.slice(0, 10)) : new Date(e.start)
  const stamp = `${dayKey(start)} ${e.allDay ? t('All day') : `${pad(start.getHours())}-${pad(start.getMinutes())}`}`
  const people = (e.attendees ?? []).map((a) => a.name || a.email).filter(Boolean)
  const lines = [
    `# ${e.title || t('(Untitled)')}`,
    '',
    `- ${t('When: {when}', { when: `${dateText(start)} ${timeText(e)}` })}`,
    e.location ? `- ${t('Location: {location}', { location: e.location })}` : null,
    e.organizer ? `- ${t('Organizer: {name}', { name: e.organizer })}` : null,
    people.length ? `- ${t('Attendees: {names}', { names: people.join(', ') })}` : null,
    e.meeting ? `- ${t('Join link: <{url}>', { url: e.meeting })}` : null,
    `- ${t('Source: {name}', { name: sourceName })}`,
    '',
    `## ${t('Agenda')}`,
    '',
    `## ${t('Memo')}`,
    '',
    `## ${t('To do')}`,
    '',
    '- [ ] ',
    '',
  ].filter((x) => x !== null)
  return { title: t('Event note {stamp}', { stamp }), content: lines.join('\n') }
}

/** http·https 주소만 링크로 연다(새 창은 메인이 시스템 브라우저로 넘긴다) */
const safeUrl = (u?: string) => (u && /^https?:\/\//i.test(u) ? u : undefined)

/** 일정 추가 폼에 미리 채울 것 */
export interface EventDraft {
  title: string
  memo: string
  /** 미리 채울 때(빠른 일정에서 읽은 것). 종일이면 YYYY-MM-DD(끝은 다음 날), 아니면 ISO 시각 */
  when?: { allDay: boolean; start: string; end: string }
}

/** 출처 설정 바꾸기: 보이기, 색, 플러그인 출처의 알림(null이면 끔) */
export interface SourceChange {
  shown?: boolean
  color?: string
  remind?: number | null
  remindAllDay?: number | null
}

export interface CalendarState {
  sources: CalendarSource[] | null
  view: View
  setView(v: View): void
  cursor: Date
  move(step: -1 | 0 | 1): void
  data: CalendarEventsView | null
  loading: boolean
  day: Date
  pickDay(d: Date): void
  picked: CalendarEvent | null
  pick(e: CalendarEvent | null): void
  /** 일정 추가 폼을 열었는가 */
  composing: boolean
  /** draft를 주면 폼을 그 글로 채운다(채팅 메시지로 일정 만들기) */
  compose(open: boolean, draft?: EventDraft): void
  draft: EventDraft | null
  /** 고치는 중인 앱 일정(내 일정). 폼이 그 내용으로 열린다 */
  editing: CalendarEvent | null
  edit(e: CalendarEvent): void
  /** 만들거나 고친 일정을 보이고 다시 읽는다 */
  created(e: CalendarEvent): void
  /** 일정을 지웠다(상세를 닫고 다시 읽는다) */
  removed(): void
  /** 고치고 지울 수 있는 출처(내 일정)인가 */
  editable(source: string): boolean
  reload(): void
  setSource(id: string, change: SourceChange): void
  /** 그 일정을 연다(알림을 눌렀을 때): 그 날짜로 가서 읽은 뒤 고른다 */
  focus(target: { source: string; id: string; at: number }): void
  /** 이 일정의 알림 시점(내 일정은 일정의 것, 플러그인 일정은 출처의 것) */
  remindOf(e: CalendarEvent): number | undefined
  colorOf(source: string): string
  nameOf(source: string): string
}

export function useCalendar(active: boolean, onError: (e: unknown) => void): CalendarState {
  const [sources, setSources] = useState<CalendarSource[] | null>(null)
  const [view, setView] = useState<View>('month')
  const [cursor, setCursor] = useState(() => startOfDay(new Date()))
  const [day, setDay] = useState(() => startOfDay(new Date()))
  const [data, setData] = useState<CalendarEventsView | null>(null)
  const [loading, setLoading] = useState(false)
  const [picked, pick] = useState<CalendarEvent | null>(null)
  const [composing, setComposing] = useState(false)
  const [draft, setDraft] = useState<EventDraft | null>(null)
  const [editing, setEditing] = useState<CalendarEvent | null>(null)
  const seq = useRef(0)
  // 알림을 눌러 열 일정. 그 기간을 읽은 뒤 고른다
  const pending = useRef<{ source: string; id: string } | null>(null)

  const load = useCallback(async () => {
    const n = ++seq.current
    const { from, days } = rangeOf(view, cursor)
    setLoading(true)
    try {
      const [s, d] = await Promise.all([cmd('calendar.sources', {}), cmd('calendar.events', { from: from.toISOString(), to: addDays(from, days).toISOString() })])
      if (n !== seq.current) return
      setSources(s)
      setData(d)
      const want = pending.current
      if (want) {
        const hit = d.events.find((e) => e.source === want.source && e.id === want.id)
        if (hit) (pick(hit), setComposing(false), setEditing(null))
        pending.current = null
      }
    } catch (e) {
      if (n === seq.current) onError(e)
    } finally {
      if (n === seq.current) setLoading(false)
    }
  }, [view, cursor, onError])

  useEffect(() => {
    if (!active) return
    void load()
    const timer = setInterval(() => void load(), REFRESH_MS)
    const off = bridge.onEvent((e) => {
      if (e.name === 'calendar.changed' || e.name === 'plugin.changed') void load()
    })
    return () => {
      clearInterval(timer)
      off()
    }
  }, [active, load])

  const move = useCallback(
    (step: -1 | 0 | 1) => {
      if (step === 0) {
        const today = startOfDay(new Date())
        setCursor(today)
        setDay(today)
        return
      }
      setCursor((c) => (view === 'week' ? addDays(c, step * 7) : new Date(c.getFullYear(), c.getMonth() + step, 1)))
    },
    [view],
  )

  const setSource = useCallback(
    (id: string, change: SourceChange) => {
      // 화면은 바로 바꾸고, 메인이 알리면(calendar.changed) 일정을 다시 읽는다
      setSources((s) => s?.map((x) => (x.id === id ? applyChange(x, change) : x)) ?? s)
      cmd('calendar.setSource', { id, ...change }).then(setSources, onError)
    },
    [onError],
  )

  const byId = useMemo(() => new Map((sources ?? []).map((s) => [s.id, s])), [sources])
  return {
    sources,
    view,
    setView: (v) => {
      setView(v)
      setCursor(day)
    },
    cursor,
    move,
    data,
    loading,
    day,
    pickDay: (d) => {
      setDay(startOfDay(d))
      pick(null)
    },
    picked,
    pick: (e) => {
      pick(e)
      if (e) (setComposing(false), setEditing(null))
    },
    composing,
    compose: (open, d) => {
      setComposing(open)
      setDraft(open ? (d ?? null) : null)
      setEditing(null)
      if (open) pick(null)
    },
    draft,
    editing,
    edit: (e) => {
      setDraft(null)
      setEditing(e)
      setComposing(true)
    },
    created: (e) => {
      setComposing(false)
      setEditing(null)
      pick(e)
      void load()
    },
    removed: () => {
      pick(null)
      void load()
    },
    editable: (id) => byId.get(id)?.local === true,
    focus: ({ source, id, at }) => {
      const d = startOfDay(new Date(at))
      const hit = data?.events.find((e) => e.source === source && e.id === id)
      setComposing(false)
      setEditing(null)
      if (hit) pick(hit)
      else pending.current = { source, id }
      setDay(d)
      setCursor(d)
    },
    remindOf: (e) => {
      const s = byId.get(e.source)
      if (s?.local) return e.remind
      return e.allDay ? s?.remindAllDay : s?.remind
    },
    reload: () => void load(),
    setSource,
    colorOf: (id) => byId.get(id)?.color ?? '#8a8a8a',
    nameOf: (id) => byId.get(id)?.name ?? id,
  }
}

/** 출처 목록: 보이기와 색. 일정 탭의 왼쪽 칸과 설정 창이 같이 쓴다 */
/** 출처 설정을 화면의 출처에 바로 반영(null은 끔) */
function applyChange(x: CalendarSource, c: SourceChange): CalendarSource {
  const out: CalendarSource = { ...x }
  if (c.shown !== undefined) out.shown = c.shown
  if (c.color !== undefined) out.color = c.color
  if (c.remind !== undefined) out.remind = c.remind ?? undefined
  if (c.remindAllDay !== undefined) out.remindAllDay = c.remindAllDay ?? undefined
  return out
}

/** 알림 고르기: 끔과 고를 수 있는 시점들 */
function RemindSelect({ value, allDay, onChange, testid, label }: { value: number | undefined; allDay: boolean; onChange(v: number | null): void; testid: string; label: string }) {
  const opts: readonly number[] = allDay ? REMIND_ALL_DAY : REMIND_TIMED
  return (
    <select value={value === undefined ? '' : String(value)} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} aria-label={label} title={label} data-testid={testid}>
      <option value="">{t('No reminder')}</option>
      {value !== undefined && !opts.includes(value) && <option value={String(value)}>{remindLabel(value, allDay)}</option>}
      {opts.map((m) => (
        <option key={m} value={String(m)}>
          {remindLabel(m, allDay)}
        </option>
      ))}
    </select>
  )
}

export function CalendarSources({ sources: all, results, onChange }: { sources: CalendarSource[]; results?: CalendarEventsView['sources']; onChange(id: string, change: SourceChange): void }) {
  // 설정 > 플러그인에서 켠 일정 플러그인만 보인다(꺼 둔 플러그인은 출처가 아님)
  const sources = all.filter((s) => s.local || s.active)
  if (sources.length === 0) {
    return (
      <p className="faint cal-empty">
        {t('No calendar plugins. Turn on Google Calendar or Outlook in Settings → Plugins to collect events here.')}
        <GoLink label={GO_PLUGINS()} testid="cal-go-plugins" onClick={() => openSettings('plugins')} />
      </p>
    )
  }
  return (
    <ul className="cal-sources" data-testid="cal-sources">
      {sources.map((s) => {
        const r = results?.find((x) => x.id === s.id)
        const status = s.local ? t('Kept in the app on this device') : r && !r.ok ? r.message || r.code : r?.failedCalendars ? t('Could not read {count} calendars', { count: r.failedCalendars }) : undefined
        return (
          <li key={s.id} className={s.shown ? '' : 'off'}>
            <label className="cal-source">
              <input type="checkbox" checked={s.shown} onChange={(e) => onChange(s.id, { shown: e.target.checked })} aria-label={t('Show {name}', { name: s.name })} />
              <span className="cal-name">{s.name}</span>
            </label>
            <label className="cal-color" title={t('Change color')} style={{ background: s.color }}>
              <input type="color" value={s.color} onChange={(e) => onChange(s.id, { color: e.target.value })} aria-label={t('{name} color', { name: s.name })} />
            </label>
            {status && (
              <div className={`cal-status${r && !r.ok ? ' error' : ''}`} data-testid="cal-source-status">
                {status}
              </div>
            )}
            {!s.local && (
              <div className={`cal-remind${s.remind !== undefined || s.remindAllDay !== undefined ? ' on' : ''}`} data-testid="cal-source-remind">
                <span className="cal-remind-icon" title={t('Reminders for this calendar')}>
                  <Icon name="bell" />
                </span>
                <RemindSelect value={s.remind} allDay={false} onChange={(v) => onChange(s.id, { remind: v })} testid="cal-source-remind-timed" label={t('Reminder for {name} events', { name: s.name })} />
                <span className="cal-remind-label">{t('All day')}</span>
                <RemindSelect value={s.remindAllDay} allDay onChange={(v) => onChange(s.id, { remindAllDay: v })} testid="cal-source-remind-allday" label={t('Reminder for {name} all-day events', { name: s.name })} />
              </div>
            )}
          </li>
        )
      })}
      {sources.every((s) => s.local) && (
        <li className="faint cal-hint">
          {t('To see Google Calendar or Outlook events here too, turn on the plugin in Settings → Plugins.')}
          <GoLink label={GO_PLUGINS()} testid="cal-go-plugins" onClick={() => openSettings('plugins')} />
        </li>
      )}
    </ul>
  )
}

export function CalendarSidebar({ cal, onMeetingNote, onError, onOpenLink }: { cal: CalendarState; onMeetingNote(e: CalendarEvent): void; onError(e: unknown): void; onOpenLink(link: string): void }) {
  const [sharing, setSharing] = useState(false)
  useEffect(() => setSharing(false), [cal.picked])
  const dayEvents = useMemo(() => (cal.data ? eventsOn(cal.data.events, cal.day) : []), [cal.data, cal.day])
  const e = cal.picked
  if (cal.composing) {
    return (
      <div className="cal-side">
        <EventForm cal={cal} onError={onError} />
      </div>
    )
  }
  return (
    <div className="cal-side">
      <div className="sidebar-head cal-side-head">
        <strong>{t('Calendar sources')}</strong>
        <button className="icon" title={t('Reload')} aria-label={t('Reload')} onClick={cal.reload} disabled={cal.loading}>
          ⟳
        </button>
      </div>
      {cal.sources && <CalendarSources sources={cal.sources} results={cal.data?.sources} onChange={cal.setSource} />}
      <div
        className="cal-detail"
        data-testid="cal-detail"
        onDragOver={(e) => {
          if (!hasDragLink(e) || !cal.picked || !cal.editable(cal.picked.source)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }}
        onDrop={(e) => {
          const x = cal.picked
          const dl = getDragLink(e)
          if (!x || !dl || !cal.editable(x.source)) return
          e.preventDefault()
          const description = `${x.description ? `${x.description.trimEnd()}\n` : ''}${dl.link}`.slice(0, 8000)
          cmd('calendar.updateEvent', { source: x.source, id: x.id, title: x.title, start: x.start, end: x.end, allDay: x.allDay, location: x.location, description }).then((r) => cal.pick(r.event), onError)
        }}
      >
        {e ? (
          <>
            <div className="cal-detail-head">
              <span className="cal-dot" style={{ background: cal.colorOf(e.source) }} />
              <strong className="cal-detail-title">{e.title || t('(Untitled)')}</strong>
            </div>
            <div className="cal-line">
              {dateText(e.allDay ? fromKey(e.start.slice(0, 10)) : new Date(e.start))} · {timeText(e)}
            </div>
            {e.location && <div className="cal-line">{t('Location: {location}', { location: e.location })}</div>}
            {e.organizer && <div className="cal-line">{t('Organizer: {name}', { name: e.organizer })}</div>}
            {e.attendees && e.attendees.length > 0 && <div className="cal-line">{t('Attendees: {names}', { names: e.attendees.map((a) => a.name || a.email).join(', ') })}</div>}
            {cal.remindOf(e) !== undefined && (
              <div className="cal-line" data-testid="cal-detail-remind">
                {t('Reminder: {when}', { when: remindLabel(cal.remindOf(e)!, e.allDay) })}
              </div>
            )}
            {e.description && (
              <div className="cal-line cal-memo" data-testid="cal-memo">
                {e.description}
              </div>
            )}
            <div className="cal-line faint">
              {cal.nameOf(e.source)}
              {e.status === 'cancelled' ? ` · ${t('Cancelled')}` : ''}
            </div>
            <EventProjects key={`${e.source}:${e.id}`} e={e} onChange={(projects) => cal.pick({ ...e, projects: projects.length ? projects : undefined })} onError={onError} />
            <div className="cal-actions">
              <button className="strong" data-testid="cal-meeting-note" onClick={() => onMeetingNote(e)}>
                {t('Create event note')}
              </button>
              <AiMenu
                testid="cal-ai-menu"
                label={t('AI for this event')}
                items={[
                  { key: 'prep', testid: 'cal-agent-prep', label: t('Prepare for this event'), run: () => askAgent(meetingPrepPrompt(meetingInfo(e))) },
                  { key: 'follow', testid: 'cal-agent-follow', label: t('Follow up: decisions and action items'), run: () => askAgent(meetingFollowPrompt(meetingInfo(e))) },
                ]}
              />
              <IconButton icon="chat" label={t('Share to chat')} data-testid="cal-share" aria-pressed={sharing} onClick={() => setSharing((v) => !v)} />
              {!e.allDay && (
                <IconButton
                  icon={e.hold === false ? 'bell' : 'bellOff'}
                  label={e.hold === false ? t('Chat notifications come in during this event. Click to hold them') : t('Chat notifications are held during this event. Click to let them in')}
                  data-testid="cal-hold"
                  data-hold={e.hold === false ? 'off' : 'on'}
                  aria-pressed={e.hold !== false}
                  onClick={() => {
                    const hold = e.hold === false
                    cmd('calendar.setHold', { source: e.source, id: e.id, start: e.start, end: e.end, allDay: e.allDay, hold }).then(() => {
                      const { hold: _h, ...rest } = e
                      cal.pick(hold ? rest : { ...rest, hold: false })
                    }, onError)
                  }}
                />
              )}
              {safeUrl(e.meeting) && (
                <a className="button" href={safeUrl(e.meeting)} target="_blank" rel="noreferrer">
                  {t('Join')}
                </a>
              )}
              {safeUrl(e.url) && (
                <a className="button" href={safeUrl(e.url)} target="_blank" rel="noreferrer">
                  {t('Open original event')}
                </a>
              )}
              {cal.editable(e.source) && (
                <>
                  <IconButton icon="edit" label={t('Edit event')} data-testid="cal-edit" onClick={() => cal.edit(e)} />
                  <IconButton
                    icon="trash"
                    label={t('Delete event')}
                    data-testid="cal-delete"
                    onClick={() => {
                      if (!window.confirm(t('Delete "{title}"? This cannot be undone.', { title: e.title || t('(Untitled)') }))) return
                      cmd('calendar.deleteEvent', { source: e.source, id: e.id }).then(cal.removed, onError)
                    }}
                  />
                </>
              )}
              <IconButton icon="close" label={t('Close')} onClick={() => cal.pick(null)} />
            </div>
            {sharing && <ShareToChat text={shareText(e, cal.nameOf(e.source))} onError={onError} onDone={(link) => (setSharing(false), onOpenLink(link))} />}
          </>
        ) : (
          <>
            <div className="cal-detail-day">{dateText(cal.day)}</div>
            {dayEvents.length === 0 ? (
              <p className="faint">{t('No events.')}</p>
            ) : (
              <ul className="cal-agenda">
                {dayEvents.map((x) => (
                  <li key={`${x.source}/${x.id}`} onClick={() => cal.pick(x)}>
                    <span className="cal-dot" style={{ background: cal.colorOf(x.source) }} />
                    <span className="cal-time">{timeText(x)}</span>
                    <span className="cal-title">{x.title || t('(Untitled)')}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      <TasksPanel onOpenLink={onOpenLink} onError={onError} />
    </div>
  )
}

/** 달력 머리글: 달 보기는 그 달, 주 보기는 그 주의 첫날 */
/** 일정이 속한 업무: 붙은 업무를 보이고, 붙이기(+)와 떼기(×). 업무가 기본 업무뿐이면 보이지 않는다 */
function EventProjects({ e, onChange, onError }: { e: CalendarEvent; onChange(projects: string[]): void; onError(e: unknown): void }) {
  const [list, setList] = useState<{ id: string; name: string }[] | null>(null)
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    let live = true
    cmd('ai.config', {}).then(
      (c) => live && setList(c.projects.filter((p) => p.id !== 'default').map((p) => ({ id: p.id, name: p.name }))),
      () => live && setList([]),
    )
    return () => void (live = false)
  }, [])
  const cur = e.projects ?? []
  if (!list || (list.length === 0 && cur.length === 0)) return null
  const name = (id: string) => list.find((p) => p.id === id)?.name ?? id
  const set = (project: string, on: boolean) => cmd('calendar.tagEvent', { source: e.source, id: e.id, start: e.start, project, on }).then((r) => onChange(r.projects), onError)
  const rest = list.filter((p) => !cur.includes(p.id))
  return (
    <div className="cal-line cal-projects" data-testid="cal-projects">
      <span className="faint">{t('Projects')}</span>
      {cur.map((id) => (
        <span key={id} className="project-tag own" data-testid="cal-project">
          {name(id)}
          <button type="button" className="icon tiny" aria-label={t('Take out of {name}', { name: name(id) })} title={t('Take out of {name}', { name: name(id) })} data-testid="cal-project-remove" onClick={() => set(id, false)}>
            ×
          </button>
        </span>
      ))}
      {adding ? (
        <select
          data-testid="cal-project-pick"
          autoFocus
          value=""
          onBlur={() => setAdding(false)}
          onChange={(ev) => {
            setAdding(false)
            if (ev.target.value) set(ev.target.value, true)
          }}
        >
          <option value="">{t('Choose a project')}</option>
          {rest.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      ) : (
        rest.length > 0 && <IconButton icon="plus" label={t('Add to a project')} data-testid="cal-project-add" onClick={() => setAdding(true)} />
      )}
    </div>
  )
}

function headingOf(view: View, cursor: Date, from: Date): string {
  if (getLang() === 'ko') return view === 'month' ? `${cursor.getFullYear()}년 ${cursor.getMonth() + 1}월` : `${from.getFullYear()}년 ${from.getMonth() + 1}월 ${from.getDate()}일 주` // i18n-ok
  return view === 'month' ? cursor.toLocaleDateString('en-US', { year: 'numeric', month: 'long' }) : t('Week of {date}', { date: from.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) })
}

/** 일정 한 줄(.cal-chip)의 높이: line-height 17 + 위아래 여백 1씩 */
const CHIP_H = 19
/** 칸 안 줄 사이 간격(.cal-cell의 gap)과 첫 줄의 위치(칸 위 여백 4 + 날짜 19 + 간격) */
const CHIP_GAP = 2
const LANE_TOP = 4 + 19 + CHIP_GAP

export function CalendarMain({ cal }: { cal: CalendarState }) {
  const { from, days } = rangeOf(cal.view, cal.cursor)
  const cells = useMemo(() => Array.from({ length: days }, (_, i) => addDays(from, i)), [from.getTime(), days]) // eslint-disable-line react-hooks/exhaustive-deps
  const events = cal.data?.events ?? []
  const today = dayKey(new Date())
  const title = headingOf(cal.view, cal.cursor, from)
  const truncated = cal.data?.sources.some((s) => s.truncated)
  // 월 보기의 한 칸에 실제로 들어가는 일정 줄 수(창 크기에 따라). 넘치면 마지막 줄 자리에 "+N개 더"를 보인다
  const grid = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState(4)
  // 간단히 보기: 달 보기를 화면 높이에 맞추고 넘치는 일정은 "+N개 더"로. 끄면(기본) 일정이 많은 주가 길어지고 달력이 스크롤된다
  const [compact, setCompact] = useState(() => localStorage.getItem('krillspace.calendar.compact') === 'on')
  const toggleCompact = () =>
    setCompact((v) => {
      localStorage.setItem('krillspace.calendar.compact', v ? 'off' : 'on')
      return !v
    })
  const fitMonth = cal.view === 'month' && compact
  const measure = useCallback(() => {
    const cell = grid.current?.querySelector<HTMLElement>('.cal-cell')
    const date = cell?.querySelector<HTMLElement>('.cal-date')
    if (!cell || !date) return
    const cs = getComputedStyle(cell)
    const gap = parseFloat(cs.rowGap) || 0
    const avail = cell.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - date.offsetHeight
    setFit(Math.max(0, Math.floor(avail / (CHIP_H + gap))))
  }, [])
  // 그릴 때마다 칸 높이를 다시 잰다(값이 같으면 다시 그리지 않음). 보기를 바꿔 칸이 줄어드는 때도 맞춘다
  useLayoutEffect(() => {
    if (fitMonth) measure()
  })
  useEffect(() => {
    const el = grid.current
    if (!el || !fitMonth) return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [fitMonth, measure])

  // 주마다 여러 날 일정의 막대 자리. 칸에 다 들어가지 않는 주(over)는 마지막 줄을 "+N개 더"에 남긴다
  const weeks = useMemo(() => {
    const out: { row: number; segs: Segment<CalendarEvent>[]; laneCap: number; over: boolean }[] = []
    for (let row = 0; row * 7 < cells.length; row++) {
      const days = cells.slice(row * 7, row * 7 + 7)
      const segs = weekSegments(events, days.map((d) => d.getTime()), spanOf)
      const lanes = segs.reduce((n, g) => Math.max(n, g.lane + 1), 0)
      const need = (col: number) => segs.reduce((n, g) => (col >= g.col && col < g.col + g.len ? Math.max(n, g.lane + 1) : n), 0) + eventsOn(events, days[col]).filter((e) => !isMultiDay(spanOf(e))).length
      const over = fitMonth && days.some((_, col) => need(col) > fit)
      out.push({ row, segs, laneCap: over ? Math.min(lanes, Math.max(0, fit - 1)) : lanes, over })
    }
    return out
  }, [cells, events, fit, fitMonth])

  const chip = (e: CalendarEvent, d: Date) => {
    const starts = e.allDay || dayKey(new Date(e.start)) === dayKey(d)
    return (
      <button
        key={`${e.source}/${e.id}`}
        className={`cal-chip${e.allDay ? ' all-day' : ''}${e.status === 'cancelled' ? ' cancelled' : ''}${cal.picked?.id === e.id && cal.picked.source === e.source ? ' on' : ''}`}
        style={e.allDay ? { background: cal.colorOf(e.source) } : { borderLeftColor: cal.colorOf(e.source) }}
        title={`${timeText(e)} ${e.title}`}
        onClick={(ev) => {
          ev.stopPropagation()
          cal.pickDay(d)
          cal.pick(e)
        }}
      >
        {!e.allDay && starts && <span className="cal-time">{hm(new Date(e.start))}</span>}
        <span className="cal-title">{e.title || t('(Untitled)')}</span>
      </button>
    )
  }

  return (
    <div className="cal-main" data-testid="calendar">
      <div className="cal-bar">
        <button onClick={() => cal.move(-1)} aria-label={t('Previous')}>
          ‹
        </button>
        <button onClick={() => cal.move(0)}>{t('Today')}</button>
        <button onClick={() => cal.move(1)} aria-label={t('Next')}>
          ›
        </button>
        <h2 className="cal-heading">{title}</h2>
        <button className="cal-add" data-testid="cal-add" onClick={() => cal.compose(true)} disabled={!cal.sources?.some((s) => s.canCreate && s.active)} title={cal.sources?.some((s) => s.canCreate && s.active) ? undefined : t('No source can create events')}>
          + {t('Add event')}
        </button>
        {cal.loading && <span className="faint">{t('Loading…')}</span>}
        {truncated && <span className="faint">{t('Too many events; only some are shown')}</span>}
        {cal.view === 'month' && <IconButton icon="shrink" label={compact ? t('Simple view is on: the month fits the screen and extra events show as "+N more". Click to show every event') : t('Simple view: fit the month to the screen (extra events show as "+N more")')} aria-pressed={compact} className={compact ? 'on' : ''} data-testid="cal-compact" onClick={toggleCompact} />}
        <div className="cal-views" role="group" aria-label={t('View')}>
          <button className={cal.view === 'month' ? 'on' : ''} onClick={() => cal.setView('month')}>
            {t('Month')}
          </button>
          <button className={cal.view === 'week' ? 'on' : ''} onClick={() => cal.setView('week')}>
            {t('Week')}
          </button>
        </div>
      </div>
      <div className="cal-weekdays">
        {WEEKDAYS.map((w, i) => (
          <div key={w} className={i === 0 ? 'sun' : i === 6 ? 'sat' : ''}>
            {w}
          </div>
        ))}
      </div>
      <div className={`cal-grid ${cal.view}${fitMonth ? ' fit' : ''}`} ref={grid} data-testid="cal-grid" data-fit={fitMonth ? fit : undefined}>
        {weeks.map(({ row, segs, laneCap }) => (
          // 여러 날 일정: 칸마다 끊지 않고 그 주에서 한 막대로 잇는다(칸 위에 겹쳐 놓고, 칸에는 그 자리만 비워 둔다)
          segs
            .filter((g) => g.lane < laneCap)
            .map((g) => {
              const e = g.e
              return (
                <button
                  key={`span/${row}/${e.source}/${e.id}`}
                  data-testid="cal-span"
                  className={['cal-chip', 'cal-span', e.allDay ? 'all-day' : '', e.status === 'cancelled' ? 'cancelled' : '', g.head ? '' : 'cut-left', g.tail ? '' : 'cut-right', cal.picked?.id === e.id && cal.picked.source === e.source ? 'on' : ''].filter(Boolean).join(' ')}
                  style={{ gridRow: row + 1, gridColumn: `${g.col + 1} / span ${g.len}`, marginTop: LANE_TOP + g.lane * (CHIP_H + CHIP_GAP), ...(e.allDay ? { background: cal.colorOf(e.source) } : { borderLeftColor: cal.colorOf(e.source) }) }}
                  title={`${timeText(e)} ${e.title}`}
                  onClick={(ev) => {
                    ev.stopPropagation()
                    // 누른 자리의 날을 고른다
                    const box = ev.currentTarget.getBoundingClientRect()
                    const i = Math.min(g.len - 1, Math.max(0, Math.floor(((ev.clientX - box.left) / Math.max(1, box.width)) * g.len)))
                    cal.pickDay(cells[row * 7 + g.col + i])
                    cal.pick(e)
                  }}
                >
                  {!e.allDay && g.head && <span className="cal-time">{hm(new Date(e.start))}</span>}
                  <span className="cal-title">{e.title || t('(Untitled)')}</span>
                </button>
              )
            })
        ))}
        {cells.map((d, i) => {
          const k = dayKey(d)
          const { segs, laneCap, over } = weeks[Math.floor(i / 7)]
          const col = i % 7
          const here = segs.filter((g) => col >= g.col && col < g.col + g.len)
          // 이 칸에서 비워 둘 막대 층 수(보이는 막대 중 가장 아래 층까지)
          const slots = here.reduce((n, g) => (g.lane < laneCap ? Math.max(n, g.lane + 1) : n), 0)
          const hiddenSpans = here.filter((g) => g.lane >= laneCap).map((g) => g.e)
          const singles = eventsOn(events, d).filter((e) => !isMultiDay(spanOf(e)))
          const room = !over ? singles.length : Math.max(0, fit - slots)
          const limit = room >= singles.length && !hiddenSpans.length ? singles.length : Math.max(0, room - 1)
          const hidden = [...hiddenSpans, ...singles.slice(limit)]
          return (
            <div
              key={k}
              data-day={k}
              style={{ gridRow: Math.floor(i / 7) + 1, gridColumn: col + 1 }}
              className={['cal-cell', col === 6 ? 'last-col' : '', k === today ? 'today' : '', k === dayKey(cal.day) ? 'picked' : '', cal.view === 'month' && d.getMonth() !== cal.cursor.getMonth() ? 'other' : ''].filter(Boolean).join(' ')}
              onClick={() => cal.pickDay(d)}
              onDragOver={(e) => {
                if (!hasDragLink(e) || !cal.sources?.some((s) => s.canCreate && s.active)) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'copy'
                e.currentTarget.classList.add('drop-over')
              }}
              onDragLeave={(e) => e.currentTarget.classList.remove('drop-over')}
              onDrop={(e) => {
                e.currentTarget.classList.remove('drop-over')
                const dl = getDragLink(e)
                if (!dl) return
                e.preventDefault()
                cal.pickDay(d)
                cal.compose(true, { title: dl.title.slice(0, 120), memo: dl.link })
              }}
            >
              <div className="cal-date">{cal.view === 'week' ? `${d.getMonth() + 1}/${d.getDate()}` : d.getDate()}</div>
              {Array.from({ length: slots }, (_, n) => (
                <div key={`slot${n}`} className="cal-slot" aria-hidden />
              ))}
              {singles.slice(0, limit).map((e) => chip(e, d))}
              {hidden.length > 0 && (
                <div className="cal-more" data-testid="cal-more" title={hidden.map((e) => `${e.allDay ? '' : `${timeText(e)} `}${e.title}`).join('\n')}>
                  {t('+{count} more', { count: hidden.length })}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** 설정 창의 "일정" 구역: 출처마다 보이기와 색 */
export function CalendarSettings({ onError }: { onError(e: unknown): void }) {
  const [sources, setSources] = useState<CalendarSource[] | null>(null)
  useEffect(() => {
    const load = () => cmd('calendar.sources', {}).then(setSources, onError)
    void load()
    return bridge.onEvent((e) => {
      if (e.name === 'plugin.changed' || e.name === 'calendar.changed') void load()
    })
  }, [onError])
  return (
    <>
      <h3>{t('Sources shown in the Calendar tab')}</h3>
      <p className="faint">{t('Plugins that provide events (Google Calendar, Outlook, etc.) appear here when turned on. Events from checked sources appear together in the Calendar tab on the left. Click the circle to change the color.')}</p>
      {sources === null ? (
        <p className="faint">{t('Reading…')}</p>
      ) : (
        <CalendarSources
          sources={sources}
          onChange={(id, change) => {
            setSources((s) => s?.map((x) => (x.id === id ? applyChange(x, change) : x)) ?? s)
            cmd('calendar.setSource', { id, ...change }).then(setSources, onError)
          }}
        />
      )}
      <p className="faint">{t("Choose which calendars to read (your calendars, subscribed calendars, etc.) in each plugin's own settings.")}</p>
    </>
  )
}

/** 일정 추가 폼. 출처, 제목, 종일 여부, 날짜와 시각, 장소, 메모 */
function EventForm({ cal, onError }: { cal: CalendarState; onError(e: unknown): void }) {
  // 고칠 때는 그 일정의 출처(내 일정)만
  const ed = cal.editing
  const writable = (cal.sources ?? []).filter((s) => (ed ? s.id === ed.source : s.canCreate && s.active))
  const [source, setSource] = useState(() => (writable.find((s) => s.shown) ?? writable[0])?.id ?? '')
  const [title, setTitle] = useState(ed?.title ?? cal.draft?.title ?? '')
  const given = ed ?? cal.draft?.when
  const [allDay, setAllDay] = useState(given?.allDay ?? false)
  // 고칠 일정(또는 빠른 일정에서 읽은 것)의 날짜와 시각(종일이면 끝 날짜는 포함하는 마지막 날)
  const init = useMemo(() => {
    if (!given) return null
    if (given.allDay) {
      const s0 = given.start.slice(0, 10)
      const last = given.end ? dayKey(addDays(fromKey(given.end.slice(0, 10)), -1)) : s0
      return { date: s0, endDate: last < s0 ? s0 : last, start: '', end: '' }
    }
    const a = new Date(given.start)
    const b = given.end ? new Date(given.end) : new Date(a.getTime() + 3600000)
    return { date: dayKey(a), endDate: dayKey(b), start: hm(a), end: hm(b) }
    // 폼이 열릴 때의 값(빠른 일정에서 넘어온 값은 폼이 열려 있는 동안 바뀌지 않는다)
  }, [ed])
  const [date, setDate] = useState(() => init?.date ?? dayKey(cal.day))
  const [endDate, setEndDate] = useState(() => init?.endDate ?? dayKey(cal.day))
  const [start, setStart] = useState(() => {
    if (init?.start) return init.start
    const now = new Date()
    return `${pad(Math.min(now.getHours() + 1, 23))}:00`
  })
  const [end, setEnd] = useState(init?.end ?? '')
  const [location, setLocation] = useState(ed?.location ?? '')
  const [memo, setMemo] = useState(ed?.description ?? cal.draft?.memo ?? '')
  const isLocal = cal.editable(source)
  // 내 일정의 알림. 고르지 않았으면 종일 여부에 따라 기본값(10분 전, 종일이면 전날 오전 9시)
  const [remind, setRemind] = useState<number | null | undefined>(ed ? (ed.remind ?? null) : undefined)
  const remindValue = remind === undefined ? (allDay ? DEFAULT_REMIND_ALL_DAY : DEFAULT_REMIND) : remind
  // 이 일정 동안 채팅 알림을 모아 둘까(회의 중 알림 막기). 기본은 막음
  const [hold, setHold] = useState(ed ? ed.hold !== false : true)
  // 새 일정을 붙일 업무(고르지 않아도 됨). 고칠 때는 일정 칸의 업무 줄에서 바꾼다
  const [project, setProject] = useState('')
  // 출처를 아직 받지 못한 채 열렸으면(다른 탭에서 넘어옴) 받은 뒤에 고른다
  useEffect(() => {
    if (!source && writable.length) setSource((writable.find((s) => s.shown) ?? writable[0]).id)
  }, [source, writable])
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const endTime = end || addHour(start)

  const save = async () => {
    setProblem('')
    if (!source) return setProblem(t('Choose where to create the event.'))
    if (!title.trim()) return setProblem(t('Enter a title.'))
    let s: string
    let en: string
    if (allDay) {
      if (endDate < date) return setProblem(t('The end date must be the same as or after the start date.'))
      s = date
      en = dayKey(addDays(fromKey(endDate), 1))
    } else {
      const a = new Date(`${date}T${start}`)
      const b = new Date(`${endDate < date ? date : endDate}T${endTime}`)
      if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return setProblem(t('Check the times.'))
      if (b <= a) return setProblem(t('The end time must be after the start time.'))
      s = a.toISOString()
      en = b.toISOString()
    }
    setBusy(true)
    try {
      const body = { source, title: title.trim(), start: s, end: en, allDay, location: location.trim() || undefined, description: memo.trim() || undefined, ...(isLocal ? { remind: remindValue } : {}), ...(allDay ? {} : { hold }) }
      const r = ed ? await cmd('calendar.updateEvent', { ...body, id: ed.id }) : await cmd('calendar.createEvent', { ...body, ...(project ? { project } : {}) })
      cal.created(r.event)
    } catch (err) {
      // 플러그인이 거절했으면(PLUGIN-0009) 플러그인이 밝힌 까닭(예: 로그인 전)을 폼에 보인다. 입력한 것은 남는다
      const said = err instanceof CommandError ? err.error.context['peerText'] : undefined
      if (typeof said === 'string' && said) setProblem(said)
      else onError(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="cal-form" data-testid="cal-form">
      <div className="cal-form-head">
        <strong>{ed ? t('Edit event') : t('New event')}</strong>
      </div>
      <label className="cal-field">
        <span>{t('Save to')}</span>
        <select value={source} onChange={(e) => setSource(e.target.value)} disabled={!!ed} data-testid="cal-form-source">
          {writable.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      {!ed && (
        <label className="cal-field cal-form-project">
          <span>{t('Project')}</span>
          <ProjectSelect value={project} onChange={setProject} testid="cal-form-project" />
        </label>
      )}
      <label className="cal-field">
        <span>{t('Title')}</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} autoFocus data-testid="cal-form-title" onKeyDown={(e) => e.key === 'Enter' && void save()} />
      </label>
      <label className="cal-check">
        <input
          type="checkbox"
          checked={allDay}
          onChange={(e) => {
            setAllDay(e.target.checked)
            // 시간 일정의 알림과 종일 일정의 알림은 고르는 것이 달라, 바꾸면 기본값으로 돌린다(끈 것은 그대로)
            setRemind((r) => (r === null ? null : undefined))
          }}
          data-testid="cal-form-allday"
        />
        <span>{t('All day')}</span>
      </label>
      {/* 시작 날짜(·시각)와 끝 날짜(·시각). 여러 날에 걸친 일정은 끝 날짜를 뒤로 고른다 */}
      <div className="cal-row">
        <label className="cal-field">
          <span>{t('Start date')}</span>
          <input
            type="date"
            value={date}
            onChange={(e) => {
              // 끝 날짜도 같은 만큼 옮긴다(여러 날 일정의 길이를 지킴)
              const v = e.target.value
              if (!v) return
              const span = Math.max(0, Math.round((fromKey(endDate).getTime() - fromKey(date).getTime()) / DAY))
              setDate(v)
              setEndDate(dayKey(addDays(fromKey(v), span)))
            }}
            data-testid="cal-form-date"
          />
        </label>
        {!allDay && (
          <label className="cal-field">
            <span>{t('Start')}</span>
            <input type="time" value={start} onChange={(e) => setStart(e.target.value)} data-testid="cal-form-start" />
          </label>
        )}
      </div>
      <div className="cal-row">
        <label className="cal-field">
          <span>{t('End date')}</span>
          <input type="date" value={endDate} min={date} onChange={(e) => e.target.value && setEndDate(e.target.value)} data-testid="cal-form-end-date" />
        </label>
        {!allDay && (
          <label className="cal-field">
            <span>{t('End')}</span>
            <input type="time" value={endTime} onChange={(e) => setEnd(e.target.value)} data-testid="cal-form-end" />
          </label>
        )}
      </div>
      {isLocal && (
        <label className="cal-field">
          <span>{t('Reminder')}</span>
          <RemindSelect
            value={remindValue ?? undefined}
            allDay={allDay}
            onChange={setRemind}
            testid="cal-form-remind"
            label={t('Reminder')}
          />
        </label>
      )}
      {!allDay && (
        <label className="cal-check" title={t('While this event is on, chat notifications are held and shown together when it ends.')}>
          <input type="checkbox" checked={hold} onChange={(e) => setHold(e.target.checked)} data-testid="cal-form-hold" />
          <span>{t('Hold chat notifications during this event')}</span>
        </label>
      )}
      <label className="cal-field">
        <span>{t('Location')}</span>
        <input value={location} onChange={(e) => setLocation(e.target.value)} maxLength={300} />
      </label>
      <label className="cal-field">
        <span>{t('Memo')}</span>
        <textarea value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={8000} rows={4} data-testid="cal-form-memo" />
      </label>
      {problem && (
        <p className="cal-status error" role="alert">
          {problem}
        </p>
      )}
      <div className="cal-actions">
        <button className="strong" onClick={() => void save()} disabled={busy} data-testid="cal-form-save">
          {busy ? (ed ? t('Saving…') : t('Creating…')) : ed ? t('Save') : t('Create')}
        </button>
        <button onClick={() => (ed ? cal.pick(ed) : cal.compose(false))} disabled={busy}>
          {t('Cancel')}
        </button>
      </div>
      <p className="faint cal-form-note">{isLocal ? t('Saved in the app on this device only. It is not sent to other devices or calendars.') : t("Invite attendees from each plugin's own view.")}</p>
    </div>
  )
}

/** HH:MM에서 한 시간 뒤(자정을 넘지 않음) */
function addHour(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number)
  return h >= 23 ? '23:59' : `${pad(h + 1)}:${pad(m || 0)}`
}

/** 채팅에 올릴 일정 글. 제목, 때, 장소, 회의·원래 일정 주소 */
/** 참석 여부를 처음부터 물을 일정: 회의 링크가 있거나 참석자가 둘 이상(내 작업 일정은 묻지 않는다) */
export const asksByDefault = (e: CalendarEvent) => !!e.meeting || (e.attendees?.length ?? 0) > 1

/** 채팅에 올릴 일정 글. ask면 받는 쪽에 참석·미정·불참 단추가 붙는다 */
export function shareText(e: CalendarEvent, sourceName: string, ask = asksByDefault(e)): string {
  const when = `${dateText(e.allDay ? fromKey(e.start.slice(0, 10)) : new Date(e.start))} · ${timeText(e)}`
  return [
    `${ask ? EVENT_ASK : EVENT_PLAIN}${e.title || t('(Untitled)')}`,
    when,
    e.location ? t('Location: {location}', { location: e.location }) : null,
    safeUrl(e.meeting) ?? null,
    safeUrl(e.url) && safeUrl(e.url) !== safeUrl(e.meeting) ? safeUrl(e.url)! : null,
    `(${sourceName})`,
  ]
    .filter((x): x is string => !!x)
    .join('\n')
}

/** 일정을 고른 워크스페이스의 채널에 글로 올린다 */
function ShareToChat({ text, onError, onDone }: { text: string; onError(e: unknown): void; onDone(link: string): void }) {
  const [wss, setWss] = useState<WorkspaceInfo[] | null>(null)
  const [ws, setWs] = useState('')
  const [channels, setChannels] = useState<ChannelInfo[]>([])
  const [channel, setChannel] = useState('')
  const [body, setBody] = useState(text)
  const [ask, setAsk] = useState(text.startsWith(EVENT_ASK))
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    cmd('ws.list', {}).then((r) => {
      const ok = r.filter((w) => w.phase === 'active')
      setWss(ok)
      if (ok[0]) setWs(ok[0].id)
    }, onError)
  }, [onError])
  useEffect(() => {
    if (!ws) return
    cmd('chat.channels', { ws }).then((r) => {
      const ok = r.filter((c) => c.canPost && !c.archived && !c.left && c.ready !== false)
      setChannels(ok)
      setChannel(ok[0]?.id ?? '')
    }, onError)
  }, [ws, onError])
  if (wss && wss.length === 0)
    return (
      <p className="faint cal-share">
        {t('Join or create a workspace in the Chat tab first.')}
        <GoLink label={t('Go to Chat')} onClick={() => goTab('chat')} />
      </p>
    )
  return (
    <div className="cal-share" data-testid="cal-share-form">
      <label>
        {t('Workspace')}
        <select value={ws} onChange={(e) => setWs(e.target.value)} data-testid="cal-share-ws">
          {(wss ?? []).map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('Channel')}
        <select value={channel} onChange={(e) => setChannel(e.target.value)} data-testid="cal-share-channel">
          {channels.map((c) => (
            <option key={c.id} value={c.id}>
              {channelTitle(c)}
            </option>
          ))}
        </select>
      </label>
      <textarea rows={5} value={body} onChange={(e) => setBody(e.target.value)} data-testid="cal-share-text" />
      <label className="cal-check">
        <input type="checkbox" checked={ask} data-testid="cal-share-ask" onChange={(e) => (setAsk(e.target.checked), setBody((b) => withEventAsk(b, e.target.checked)))} />
        <span>{t('Ask who is coming (Going · Maybe · Not going)')}</span>
      </label>
      <button
        className="strong"
        data-testid="cal-share-send"
        disabled={busy || !ws || !channel || !body.trim()}
        onClick={() => {
          setBusy(true)
          cmd('chat.post', { ws, channel, text: body.trim() })
            .then((m) => onDone(m.link), onError)
            .finally(() => setBusy(false))
        }}
      >
        {t('Post to channel')}
      </button>
    </div>
  )
}
