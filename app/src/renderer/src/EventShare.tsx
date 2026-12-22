// 채팅 입력 칸의 일정 단추: 앞으로 2주의 일정(일정 탭과 같은 출처)을 보이고, 고르면 바로 그 대화에 올린다.
// 일정 탭에 가서 "채팅에 공유"를 하지 않아도 이야기하던 자리에서 일정을 보낸다.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { CalendarEvent, CalendarSource } from '../../shared/api'
import { cmd } from './api'
import { getLang, t } from '../../shared/i18n'
import { shareText, timeText } from './Calendar'
import { GoLink, goTab } from './goto'

/** 참석 여부 묻기(마지막에 고른 것을 이 기기에 기억한다. 처음에는 묻지 않음) */
const ASK_KEY = 'krillspace.eventAsk'

/** 보이는 기간(오늘부터) */
const DAYS = 14

interface Props {
  /** 고른 일정을 올린다. 올렸으면 true */
  onPick(text: string): Promise<boolean>
  onClose(): void
  onError(e: unknown): void
}

export function EventSharePicker({ onPick, onClose, onError }: Props) {
  const [events, setEvents] = useState<CalendarEvent[] | null>(null)
  const [sources, setSources] = useState<CalendarSource[]>([])
  const [failed, setFailed] = useState(0)
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState(() => localStorage.getItem(ASK_KEY) === 'on')
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.focus()
    const from = new Date()
    from.setHours(0, 0, 0, 0)
    const to = new Date(from)
    to.setDate(from.getDate() + DAYS)
    let live = true
    Promise.all([cmd('calendar.sources', {}), cmd('calendar.events', { from: from.toISOString(), to: to.toISOString() })]).then(
      ([s, r]) => {
        if (!live) return
        setSources(s)
        // 이미 끝난 일정은 뺀다(하루 종일인 것은 그날 동안 남긴다)
        const now = Date.now()
        setEvents(r.events.filter((e) => Date.parse(e.end ?? e.start) > (e.allDay ? from.getTime() : now)))
        setFailed(r.sources.filter((x) => !x.ok).length)
      },
      (e) => {
        if (!live) return
        setEvents([])
        onError(e)
      },
    )
    return () => {
      live = false
    }
  }, [onError])

  useEffect(() => {
    const down = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose()
    document.addEventListener('mousedown', down)
    return () => document.removeEventListener('mousedown', down)
  }, [onClose])

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return (events ?? []).filter((e) => words.every((w) => `${e.title} ${e.location ?? ''}`.toLowerCase().includes(w)))
  }, [events, q])
  const nameOf = (id: string) => sources.find((s) => s.id === id)?.name ?? id
  const colorOf = (id: string) => sources.find((s) => s.id === id)?.color

  const pick = async (e: CalendarEvent | undefined) => {
    if (!e || busy) return
    setBusy(true)
    const ok = await onPick(shareText(e, nameOf(e.source), ask))
    setBusy(false)
    if (ok) onClose()
  }

  // 날짜별로 묶어 보인다
  let lastDay = ''
  return (
    <div className="event-share" ref={box} role="dialog" aria-label={t('Share an event')} data-testid="event-share">
      <input
        ref={input}
        value={q}
        placeholder={t('Find an event in the next two weeks')}
        data-testid="event-share-search"
        onChange={(e) => (setQ(e.target.value), setSel(0))}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') (e.preventDefault(), onClose())
          else if (e.key === 'ArrowDown') (e.preventDefault(), setSel((x) => Math.min(x + 1, shown.length - 1)))
          else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((x) => Math.max(x - 1, 0)))
          else if (e.key === 'Enter') (e.preventDefault(), void pick(shown[sel]))
        }}
      />
      <ul>
        {events === null && <li className="faint">{t('Loading…')}</li>}
        {events !== null && shown.length === 0 && (
          <li className="faint empty">
            {sources.some((s) => s.active)
              ? q.trim()
                ? t('No events match.')
                : t('No events in the next two weeks.')
              : (
                <>
                  {t('Turn on a calendar in the Calendar tab first.')}
                  <GoLink label={t('Go to Calendar')} onClick={() => goTab('calendar')} />
                </>
              )}
          </li>
        )}
        {shown.map((e, i) => {
          const day = dayOf(e)
          const head = day !== lastDay
          lastDay = day
          return (
            <li key={`${e.source}~${e.id}`} className="event-share-row">
              {head && <div className="event-share-day faint">{day}</div>}
              <button type="button" className={i === sel ? 'selected' : ''} data-testid="event-share-item" disabled={busy} onMouseEnter={() => setSel(i)} onClick={() => void pick(e)}>
                <span className="dot" style={{ background: colorOf(e.source) }} />
                <span className="event-share-time">{timeText(e)}</span>
                <span className="event-share-title">{e.title || t('(Untitled)')}</span>
                {e.location && <span className="faint event-share-where">{e.location}</span>}
              </button>
            </li>
          )
        })}
      </ul>
      <label className="cal-check event-share-ask">
        <input
          type="checkbox"
          checked={ask}
          data-testid="event-share-ask"
          onChange={(e) => {
            setAsk(e.target.checked)
            localStorage.setItem(ASK_KEY, e.target.checked ? 'on' : 'off')
          }}
        />
        <span>{t('Ask who is coming (Going · Maybe · Not going)')}</span>
      </label>
      {failed > 0 && (
        <div className="faint event-share-note">
          {t('Some calendars could not be read. See the Calendar tab.')}
          <GoLink label={t('Go to Calendar')} onClick={() => goTab('calendar')} />
        </div>
      )}
    </div>
  )
}

function dayOf(e: CalendarEvent): string {
  const d = e.allDay ? new Date(`${e.start.slice(0, 10)}T00:00:00`) : new Date(e.start)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - today.getTime()) / 86400000)
  if (diff === 0) return t('Today')
  if (diff === 1) return t('Tomorrow')
  return d.toLocaleDateString(getLang() === 'ko' ? 'ko-KR' : 'en-US', { month: 'short', day: 'numeric', weekday: 'short' })
}
