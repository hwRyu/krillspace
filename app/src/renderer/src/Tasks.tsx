// 할 일 목록: 일정 탭 사이드바 아래에 둔다. 내 할 일(이 기기)과 할 일 플러그인의 할 일을 함께 보이고,
// 바로 적어 더하고, 눌러 끝내고, 할 일이 나온 곳(메시지·노트 링크)을 연다.

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { TaskItem, TaskSource, TasksView } from '../../shared/api'
import { bridge, cmd } from './api'
import { IconButton } from './Icon'
import { getDragLink, hasDragLink } from './dragLink'
import { getLang, t } from '../../shared/i18n'

const pad = (n: number) => String(n).padStart(2, '0')
/** 이 컴퓨터 시간대의 날짜(YYYY-MM-DD) */
export const dayKeyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** 기한을 보일 글과 상태(지남, 오늘) */
export function dueText(due: string, now = new Date()): { text: string; state: 'over' | 'today' | 'soon' | '' } {
  const today = dayKeyOf(now)
  const tomorrow = dayKeyOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))
  if (due === today) return { text: t('Today'), state: 'today' }
  if (due === tomorrow) return { text: t('Tomorrow'), state: 'soon' }
  const [y, m, d] = due.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  const text = getLang() === 'ko' ? `${m}월 ${d}일` : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) // i18n-ok
  return { text: y !== now.getFullYear() ? `${y}. ${text}` : text, state: due < today ? 'over' : '' }
}

export function TasksPanel({ onOpenLink, onError }: { onOpenLink(link: string): void; onError(e: unknown): void }) {
  const [sources, setSources] = useState<TaskSource[]>([])
  const [view, setView] = useState<TasksView | null>(null)
  const [showDone, setShowDone] = useState(false)
  const [open, setOpen] = useState(true)
  const [title, setTitle] = useState('')
  const [due, setDue] = useState('')
  const [source, setSource] = useState('local')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    Promise.all([cmd('tasks.sources', {}), cmd('tasks.list', { done: showDone })]).then(([s, v]) => {
      setSources(s)
      setView(v)
    }, onError)
  }, [showDone, onError])
  useEffect(() => load(), [load])
  useEffect(() => bridge.onEvent((e) => (e.name === 'tasks.changed' || e.name === 'plugin.changed') && load()), [load])

  const writable = sources.filter((s) => s.shown && s.active && s.canCreate)
  const nameOf = (id: string) => sources.find((s) => s.id === id)?.name ?? id
  const many = sources.filter((s) => s.shown && s.active).length > 1
  const failed = view?.sources.filter((s) => !s.ok) ?? []
  const openCount = useMemo(() => view?.tasks.filter((x) => !x.done).length ?? 0, [view])

  const add = async () => {
    if (!title.trim() || busy) return
    setBusy(true)
    try {
      await cmd('tasks.create', { source: writable.some((s) => s.id === source) ? source : 'local', title: title.trim(), ...(due ? { due } : {}) })
      setTitle('')
      setDue('')
      load()
    } catch (e) {
      onError(e)
    } finally {
      setBusy(false)
    }
  }
  const toggle = (x: TaskItem) => {
    // 화면은 바로 바꾸고 메인의 알림(tasks.changed)으로 다시 읽는다
    setView((v) => v && { ...v, tasks: v.tasks.map((y) => (y.source === x.source && y.id === x.id ? { ...y, done: !x.done } : y)) })
    cmd('tasks.update', { source: x.source, id: x.id, done: !x.done }).then(load, (e) => (onError(e), load()))
  }
  const remove = (x: TaskItem) => {
    if (!window.confirm(t('Delete "{title}"? This cannot be undone.', { title: x.title || t('(Untitled)') }))) return
    cmd('tasks.delete', { source: x.source, id: x.id }).then(load, onError)
  }
  const canUpdate = (id: string) => sources.find((s) => s.id === id)?.canUpdate === true
  const [over, setOver] = useState(false)

  return (
    <section
      className={`tasks${open ? ' open' : ''}${over ? ' drop-over' : ''}`}
      data-testid="tasks"
      onDragOver={(e) => {
        if (!hasDragLink(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false)
        const dl = getDragLink(e)
        if (!dl) return
        e.preventDefault()
        cmd('tasks.create', { title: dl.title || dl.link, link: dl.link }).then(() => (setOpen(true), load()), onError)
      }}
    >
      <div className="sidebar-head tasks-head">
        <button className="tasks-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <strong>{t('Tasks')}</strong>
          {openCount > 0 && <span className="badge">{openCount}</span>}
        </button>
        <IconButton icon="eye" label={showDone ? t('Hide finished tasks') : t('Show finished tasks')} aria-pressed={showDone} data-testid="tasks-show-done" onClick={() => setShowDone((v) => !v)} />
      </div>
      {open && (
        <>
          <form
            className="tasks-add"
            onSubmit={(e) => {
              e.preventDefault()
              void add()
            }}
          >
            <input value={title} maxLength={500} placeholder={t('Add a task')} aria-label={t('Add a task')} data-testid="tasks-input" onChange={(e) => setTitle(e.target.value)} />
            <input type="date" value={due} aria-label={t('Due date')} title={t('Due date')} data-testid="tasks-due" onChange={(e) => setDue(e.target.value)} />
            {writable.length > 1 && (
              <select value={source} aria-label={t('Save to')} title={t('Save to')} data-testid="tasks-source" onChange={(e) => setSource(e.target.value)}>
                {writable.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            <IconButton icon="plus" label={t('Add task')} type="submit" data-testid="tasks-add" disabled={!title.trim() || busy} />
          </form>
          {failed.map((f) => (
            <div key={f.id} className="cal-status error" data-testid="tasks-source-failed">
              {nameOf(f.id)}: {f.message ?? f.code}
            </div>
          ))}
          <ul className="tasks-list">
            {view?.tasks.map((x) => {
              const d = x.due ? dueText(x.due) : null
              return (
                <li key={`${x.source}/${x.id}`} className={x.done ? 'done' : ''} data-testid="task">
                  <input type="checkbox" checked={x.done} disabled={!canUpdate(x.source)} aria-label={x.done ? t('Mark as not done') : t('Mark as done')} data-testid="task-done" onChange={() => toggle(x)} />
                  <span className="task-body">
                    <span className="task-title">{x.title || t('(Untitled)')}</span>
                    {(d || many || x.list) && (
                      <span className="task-meta">
                        {d && <span className={`task-due ${d.state}`}>{d.text}</span>}
                        {many && <span className="faint">{x.list ? `${nameOf(x.source)} · ${x.list}` : nameOf(x.source)}</span>}
                      </span>
                    )}
                  </span>
                  {x.link && <IconButton icon="link" label={t('Open where this came from')} data-testid="task-link" onClick={() => onOpenLink(x.link!)} />}
                  {sources.find((s) => s.id === x.source)?.local && <IconButton icon="trash" label={t('Delete task')} data-testid="task-delete" onClick={() => remove(x)} />}
                </li>
              )
            })}
            {view && view.tasks.length === 0 && <li className="faint tasks-empty">{t('No tasks.')}</li>}
          </ul>
        </>
      )}
    </section>
  )
}
