// 빠른 일정 추가(⌘/Ctrl+Shift+E, 명령 팔레트 "빠른 일정 추가").
// 한 줄을 적으면 날짜·시각을 읽어(shared/quickEvent.ts) 바로 아래에 어떻게 읽었는지 보이고, Enter로 바로 넣는다.
// ⌘/Ctrl+Enter나 연필 단추는 일정 탭의 추가 폼에 읽은 값을 채워 연다(장소·알림 등을 더 적을 때).
// 폼(QuickEventForm)은 하나이고 두 곳에서 쓴다: 앱 창 안의 창(QuickEventDialog)과, 앱이 뒤에 있을 때 전역 단축키로 뜨는 작은 창(QuickEventWindow, index.html#event).
// 넣은 뒤에는 넣었다고 알린다: 앱 안에서는 화면 아래 알림(App.tsx의 added), 작은 창은 창 안의 확인 화면. 넣지 못하면 폼 안에 까닭을 보이고 적은 글은 그대로 둔다.
// 빠른 메모 창(Quick.tsx)의 "일정으로"도 여기의 도우미를 쓴다.

import { useEffect, useMemo, useRef, useState } from 'react'
import { ProjectSelect } from './ProjectPick'
import type { CalendarEvent, CalendarSource } from '../../shared/api'
import { getLang, t } from '../../shared/i18n'
import { parseQuickEvent, QUICK_EVENT_MAX, type QuickEvent } from '../../shared/quickEvent'
import { bridge, cmd, CommandError } from './api'
import { Icon, IconButton } from './Icon'

const SOURCE_KEY = 'krillspace.quickEventSource'
const pad = (n: number) => String(n).padStart(2, '0')
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** 일정을 넣을 수 있는 출처 */
export const writableSources = (list: CalendarSource[]) => list.filter((s) => s.canCreate && s.active)

/** 지난번에 고른 출처, 없으면 내 일정(로그인 없이 늘 넣을 수 있음), 그다음 보이는 첫 출처 */
export function defaultSource(list: CalendarSource[]): string {
  const ok = writableSources(list)
  const last = localStorage.getItem(SOURCE_KEY)
  return (ok.find((s) => s.id === last) ?? ok.find((s) => s.local) ?? ok.find((s) => s.shown) ?? ok[0])?.id ?? ''
}

export const rememberSource = (id: string) => localStorage.setItem(SOURCE_KEY, id)

/** calendar.createEvent에 넘길 값 */
export function eventArgs(source: string, e: QuickEvent) {
  return e.allDay ? { source, title: e.title, allDay: true, start: dayKey(e.start), end: dayKey(e.end) } : { source, title: e.title, allDay: false, start: e.start.toISOString(), end: e.end.toISOString() }
}

/** 일정 추가 폼에 채울 값(종일이면 날짜, 아니면 ISO 시각) */
export function eventWhen(e: QuickEvent) {
  return e.allDay ? { allDay: true, start: dayKey(e.start), end: dayKey(e.end) } : { allDay: false, start: e.start.toISOString(), end: e.end.toISOString() }
}

/** "12월 15일 (화) 오후 3:00 – 4:00", 종일이면 "12월 15일 (화) 종일" */
export function whenText(e: QuickEvent): string {
  const loc = getLang() === 'ko' ? 'ko-KR' : 'en-US'
  const day = (d: Date) => d.toLocaleDateString(loc, { month: 'long', day: 'numeric', weekday: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) })
  const time = (d: Date) => d.toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit' })
  if (e.allDay) return t('{day}, all day', { day: day(e.start) })
  const sameDay = dayKey(e.start) === dayKey(e.end)
  return `${day(e.start)} ${time(e.start)} – ${sameDay ? time(e.end) : `${day(e.end)} ${time(e.end)}`}`
}

/** 오류를 사용자에게 보일 글로(코드를 붙인다) */
const errorText = (e: unknown) => (e instanceof CommandError ? `${e.error.user} (${e.error.code})` : t("Couldn't add the event."))

/**
 * 빠른 일정 추가의 폼: 입력 칸, 어떻게 읽었는지, 넣을 캘린더와 단추.
 * 넣지 못하면(제목 없음, 넣을 곳 없음, 서비스 오류) 폼 안에 까닭을 보이고 적은 글은 그대로 둔다
 */
export function QuickEventForm(p: { onClose(): void; onAdded(e: CalendarEvent, q: QuickEvent): void; onMore(e: QuickEvent): void }) {
  const [text, setText] = useState('')
  const [sources, setSources] = useState<CalendarSource[] | null>(null)
  const [source, setSource] = useState('')
  // 붙일 업무(고르지 않아도 됨)
  const [project, setProject] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    cmd('calendar.sources', {}).then(
      (s) => {
        setSources(s)
        setSource(defaultSource(s))
      },
      (e) => (setError(errorText(e)), setSources([])),
    )
    // 폼이 뜰 때 한 번만
  }, [])
  const writable = sources ? writableSources(sources) : []
  const parsed = useMemo(() => (text.trim() ? parseQuickEvent(text) : null), [text])
  const can = !!parsed?.title && !!source && !busy

  const add = async () => {
    if (busy || !text.trim() || !parsed) return
    // 넣을 수 없는 까닭을 알린다(아무 일도 없이 지나가지 않게)
    if (!parsed.title) return setError(t('Enter a title.'))
    if (!source) return setError(t('No source can create events'))
    setBusy(true)
    setError('')
    try {
      const r = await cmd('calendar.createEvent', { ...eventArgs(source, parsed), ...(project ? { project } : {}) })
      rememberSource(source)
      p.onAdded(r.event, parsed)
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  const more = () => {
    rememberSource(source)
    p.onMore(parsed ?? parseQuickEvent(''))
  }

  return (
    <>
      <input
        className="search quick-event-input"
        data-testid="quick-event-input"
        autoFocus
        maxLength={QUICK_EVENT_MAX}
        value={text}
        placeholder={t('e.g. Tomorrow 3pm design review for 1 hour')}
        onChange={(e) => (setText(e.target.value), setError(''))}
        onKeyDown={(e) => {
          if (e.key === 'Escape') (e.preventDefault(), p.onClose())
          else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (e.metaKey || e.ctrlKey) more()
            else void add()
          }
        }}
      />
      {error ? (
        <div className="quick-event-when quick-event-error" data-testid="quick-event-error" role="alert">
          <Icon name="close" />
          <span>{error}</span>
        </div>
      ) : (
        <div className="quick-event-when" data-testid="quick-event-when" role="status">
          {busy ? (
            <span className="faint">{t('Adding…')}</span>
          ) : parsed ? (
            <>
              <span className="when">{whenText(parsed)}</span>
              <span className={parsed.title ? 'what' : 'what faint'}>{parsed.title || t('Enter a title.')}</span>
            </>
          ) : (
            <span className="faint">{t('Write the date, time and title in one line: "Fri 10:30 interview", "12/20 2-4pm review", "next Mon all day workshop"')}</span>
          )}
        </div>
      )}
      <div className="quick-event-bar">
        {writable.length > 1 && (
          <select data-testid="quick-event-source" aria-label={t('Calendar')} value={source} onChange={(e) => setSource(e.target.value)}>
            {writable.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        {sources && writable.length === 0 && <span className="faint">{t('No source can create events')}</span>}
        <ProjectSelect value={project} onChange={setProject} testid="quick-event-project" />
        <span className="spacer" />
        <IconButton icon="edit" label={`${t('Fill in more details')} (${navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+'}Enter)`} data-testid="quick-event-more" disabled={!source} onClick={more} />
        <button type="button" className="primary" data-testid="quick-event-add" disabled={!can} onClick={() => void add()}>
          {t('Add')}
        </button>
      </div>
    </>
  )
}

/** 앱 창 안의 빠른 일정 추가 창 */
export function QuickEventDialog(p: { onClose(): void; onAdded(e: CalendarEvent, q: QuickEvent): void; onMore(e: QuickEvent): void }) {
  return (
    <div className="overlay" onMouseDown={p.onClose}>
      <div className="dialog quick-event" role="dialog" aria-label={t('Quick add event')} data-testid="quick-event-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="channel-dialog-head">
          <h2>{t('Quick add event')}</h2>
          <IconButton icon="close" label={t('Close')} onClick={p.onClose} />
        </div>
        <QuickEventForm onClose={p.onClose} onAdded={p.onAdded} onMore={p.onMore} />
      </div>
    </div>
  )
}

/** 넣은 뒤 확인 화면을 보여 주는 시간 */
const DONE_MS = 1800

/**
 * 전역 단축키로 뜨는 빠른 일정 추가 창(index.html#event). 앱이 뒤에 있어도 뜬다.
 * 넣으면 창 안에 "넣었습니다"와 읽은 날짜·시각을 잠깐 보이고 스스로 숨는다(Enter·Esc면 바로)
 */
export function QuickEventWindow() {
  /** 창이 뜰 때마다 폼을 새로 만든다(적던 글을 지운다) */
  const [round, setRound] = useState(0)
  const [done, setDone] = useState<{ title: string; when: string } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const hide = () => {
    clearTimeout(timer.current)
    void cmd('event.hide', {})
  }
  useEffect(() => {
    document.documentElement.classList.add('quick-root')
    return bridge.onEvent((e) => {
      if (e.name !== 'event.shown') return
      clearTimeout(timer.current)
      setDone(null)
      setRound((n) => n + 1)
    })
  }, [])
  useEffect(() => {
    if (!done) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== 'Escape') return
      e.preventDefault()
      hide()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [done])

  return (
    <div className="quick quick-event-win" data-testid="quick-event-win">
      {done ? (
        <div className="quick-event-done" data-testid="quick-event-done" role="status">
          <span className="done-mark">
            <Icon name="check" />
          </span>
          <div className="done-text">
            <div className="done-head">{t('Event added')}</div>
            <div className="done-what">{done.title}</div>
            <div className="done-when">{done.when}</div>
          </div>
        </div>
      ) : (
        <QuickEventForm
          key={round}
          onClose={hide}
          onAdded={(ev, q) => {
            setDone({ title: ev.title, when: whenText(q) })
            timer.current = setTimeout(hide, DONE_MS)
          }}
          onMore={(q) => void cmd('quick.toMain', { title: q.title, when: eventWhen(q) })}
        />
      )}
    </div>
  )
}
