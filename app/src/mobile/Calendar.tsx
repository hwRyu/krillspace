// 폰의 일정 탭: 오늘부터 2주의 일정을 날마다 묶어 보인다(읽기만). 누르면 자세히
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { CalendarEvent, CalendarEventsView } from '../shared/api'
import { t } from '../shared/i18n'
import { Head, useApp } from './ui'

const DAYS = 14
const DAY = 86_400_000

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)

/** 종일 일정의 날짜(YYYY-MM-DD)는 이 폰의 그날 0시로 읽는다 */
function when(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : Date.parse(s)
}

function span(e: CalendarEvent): [number, number] {
  const a = when(e.start)
  const b = e.end ? when(e.end) : e.allDay ? a + DAY : a
  return [a, Math.max(a, b)]
}

export function CalendarTab() {
  const { client, state, fail } = useApp()
  const [from, setFrom] = useState(() => startOfDay(new Date()))
  const [view, setView] = useState<CalendarEventsView | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const to = useMemo(() => addDays(from, DAYS), [from])
  const load = useCallback(() => void client.call<CalendarEventsView>({ m: 'events', from: from.toISOString(), to: to.toISOString() }).then(setView, fail), [client, from, to, fail])
  useEffect(() => {
    if (state === 'ready') load()
  }, [state, load])
  useEffect(
    () =>
      client.onEvent((e) => {
        if (e.ev === 'calendar.changed') load()
      }),
    [client, load],
  )
  const lang = client.lang
  const dayName = new Intl.DateTimeFormat(lang, { month: 'long', day: 'numeric', weekday: 'short' })
  const hm = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' })
  const range = new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric' })
  const today = startOfDay(new Date()).getTime()
  const days = useMemo(() => {
    const list: { day: Date; events: CalendarEvent[] }[] = []
    const events = view?.events ?? []
    for (let i = 0; i < DAYS; i++) {
      const d0 = addDays(from, i).getTime()
      const d1 = addDays(from, i + 1).getTime()
      const on = events
        .filter((e) => {
          const [a, b] = span(e)
          return a < d1 && (b > d0 || (a === b && a >= d0))
        })
        .sort((x, y) => Number(y.allDay) - Number(x.allDay) || when(x.start) - when(y.start))
      if (on.length) list.push({ day: new Date(d0), events: on })
    }
    return list
  }, [view, from])
  const failed = view?.sources.filter((s) => !s.ok) ?? []
  const time = (e: CalendarEvent, d0: number) => {
    if (e.allDay) return t('All day')
    const [a, b] = span(e)
    const start = a < d0 ? '…' : hm.format(a)
    const end = b > a ? (b >= d0 + DAY ? '…' : hm.format(b)) : ''
    return end ? `${start}–${end}` : start
  }
  return (
    <>
      <Head title={`${range.format(from)} – ${range.format(addDays(to, -1))}`}>
        <button className="m-back" aria-label={t('Previous week')} onClick={() => setFrom(addDays(from, -7))}>
          ‹
        </button>
        <button className="m-back" aria-label={t('Next week')} onClick={() => setFrom(addDays(from, 7))}>
          ›
        </button>
        {from.getTime() !== today && (
          <button className="m-today" onClick={() => setFrom(startOfDay(new Date()))}>
            {t('Today')}
          </button>
        )}
      </Head>
      <main className="m-list m-cal" data-testid="m-calendar">
        {failed.map((s) => (
          <p key={s.id} className="m-banner err">
            {s.message ?? s.id}
          </p>
        ))}
        {view && days.length === 0 && <p className="m-faint m-pad">{t('No events in these two weeks.')}</p>}
        {days.map(({ day, events }) => (
          <section key={day.getTime()}>
            <h3 className={day.getTime() === today ? 'm-day today' : 'm-day'}>{dayName.format(day)}</h3>
            <ul>
              {events.map((e) => {
                const key = `${e.source}/${e.id}/${day.getTime()}`
                return (
                  <li key={key}>
                    <button className="m-event" onClick={() => setOpen(open === key ? null : key)} data-testid="m-event">
                      <span className="m-event-time">{time(e, day.getTime())}</span>
                      <span className="m-row-title">{e.title}</span>
                    </button>
                    {open === key && <EventMore e={e} />}
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
      </main>
    </>
  )
}

function EventMore({ e }: { e: CalendarEvent }) {
  const link = e.meeting ?? e.url
  return (
    <div className="m-event-more">
      {e.location && <p>📍 {e.location}</p>}
      {link && /^https?:\/\//.test(link) && (
        <p>
          <a href={link} target="_blank" rel="noopener noreferrer">
            {e.meeting ? t('Join the meeting') : t('Open the event')}
          </a>
        </p>
      )}
      {e.organizer && <p className="m-faint">{t('Organizer: {name}', { name: e.organizer })}</p>}
      {e.attendees && e.attendees.length > 0 && <p className="m-faint">{t('{n} attendees', { n: e.attendees.length })}: {e.attendees.slice(0, 8).map((a) => a.name || a.email).join(', ')}</p>}
      {e.calendar && <p className="m-faint">{e.calendar}</p>}
      {e.description && <p className="m-pre">{e.description}</p>}
    </div>
  )
}
