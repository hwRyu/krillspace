// 메시지에서 바로 다른 것으로: 노트에 담기(고르는 창), 할 일·노트에 넣을 글, 채팅에 올린 일정의 참석 반응.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChatMessage, NoteMeta } from '../../shared/api'
import { cmd } from './api'
import { getLang, t } from '../../shared/i18n'
import { keepSeen } from './keynav'
import { IconButton } from './Icon'

/** 일정 글(채팅에 올린 일정)의 참석 반응. 반응 이모지로 둔다(예전 앱에도 보통 반응으로 보임) */
export const RSVP: readonly { emoji: string; label: () => string; testid: string }[] = [
  { emoji: '✅', label: () => t('Going'), testid: 'rsvp-yes' },
  { emoji: '🤔', label: () => t('Maybe'), testid: 'rsvp-maybe' },
  { emoji: '❌', label: () => t('Not going'), testid: 'rsvp-no' },
]
/** 채팅에 올린 일정 글의 앞머리: 참석 여부를 묻는 일정(📅, 참석·미정·불참 단추가 붙음)과 알리기만 하는 일정(🗓️, 내 작업 일정 등) */
export const EVENT_ASK = '📅 '
export const EVENT_PLAIN = '🗓️ '
/** 참석 여부를 묻는 일정 글인가(일정 탭·입력 칸의 일정 보내기에서 "참석 여부 묻기"를 켜고 올린 글) */
export const isEventPost = (m: Pick<ChatMessage, 'text'>) => m.text.startsWith(EVENT_ASK)
/** 일정 글의 앞머리를 참석 여부를 묻는 것과 알리기만 하는 것 사이에서 바꾼다 */
export const withEventAsk = (text: string, ask: boolean) => {
  const rest = text.startsWith(EVENT_ASK) ? text.slice(EVENT_ASK.length) : text.startsWith(EVENT_PLAIN) ? text.slice(EVENT_PLAIN.length) : null
  return rest === null ? text : (ask ? EVENT_ASK : EVENT_PLAIN) + rest
}

/** 메시지의 첫 줄(제목으로 씀) */
export const firstLine = (text: string, max = 200) => (text.split('\n').find((l) => l.trim())?.trim() ?? '').slice(0, max)

/** 노트에 넣을 인용: 쓴 사람과 때, 글, 원래 메시지 링크 */
export function quoteOf(m: Pick<ChatMessage, 'text' | 'authorName' | 'at' | 'link'>): string {
  const d = new Date(m.at)
  const pad = (n: number) => String(n).padStart(2, '0')
  const when = getLang() === 'ko' ? `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}` : `${d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })} ${pad(d.getHours())}:${pad(d.getMinutes())}` // i18n-ok
  const body = m.text
    .trim()
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n')
  return `> **${m.authorName || t('(no name)')}** · ${when}\n${body}\n>\n> [${t('Original message')}](${m.link})\n`
}

/** 메시지를 담을 노트를 고르는 작은 창. 새 노트로도 담는다 */
export function NotePicker({ onPick, onClose, onError }: { onPick(note: NoteMeta | null): void; onClose(): void; onError(e: unknown): void }) {
  const [notes, setNotes] = useState<NoteMeta[] | null>(null)
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    cmd('note.list', {}).then((n) => live && setNotes(n), (e) => (live && setNotes([]), onError(e)))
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
    // 최근에 고친 노트가 먼저
    return (notes ?? [])
      .filter((n) => words.every((w) => n.title.toLowerCase().includes(w)))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 30)
  }, [notes, q])
  // 0은 "새 노트", 1부터는 노트
  const count = shown.length + 1
  return (
    <div className="note-picker" ref={box} data-testid="note-picker" role="dialog" aria-label={t('Save to a note')}>
      <input
        autoFocus
        value={q}
        placeholder={t('Find a note')}
        aria-label={t('Find a note')}
        data-testid="note-picker-input"
        onChange={(e) => (setQ(e.target.value), setSel(0))}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose()
          else if (e.key === 'ArrowDown') (e.preventDefault(), setSel((s) => (s + 1) % count))
          else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((s) => (s - 1 + count) % count))
          else if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.preventDefault(), onPick(sel === 0 ? null : shown[sel - 1]))
        }}
      />
      <ul role="listbox">
        <li role="option" aria-selected={sel === 0} ref={keepSeen(sel === 0)} className={sel === 0 ? 'selected' : ''} data-testid="note-picker-new" onMouseDown={(e) => (e.preventDefault(), onPick(null))}>
          ＋ {t('New note')}
        </li>
        {shown.map((n, i) => (
          <li key={n.id} role="option" aria-selected={sel === i + 1} ref={keepSeen(sel === i + 1)} className={sel === i + 1 ? 'selected' : ''} data-testid="note-picker-item" onMouseDown={(e) => (e.preventDefault(), onPick(n))}>
            {n.title || t('(Untitled)')}
          </li>
        ))}
        {notes === null && <li className="faint">{t('Loading…')}</li>}
      </ul>
    </div>
  )
}

/** 이 수보다 많으면 이름 찾기 칸을 둔다 */
const RSVP_FILTER_AT = 10

/**
 * 일정 카드의 참석 응답을 누가 했는지 보는 창. 카드에는 수만 두고 이름은 여기서 본다.
 * 사람이 많아도 지저분하지 않게: 응답별 탭(수 표시) 하나만 보이고, 목록은 창 안에서 스크롤하며, 많으면 이름으로 거른다
 */
export function RsvpDialog(p: { reactions: ChatMessage['reactions']; onClose(): void }) {
  const groups = useMemo(
    () => RSVP.map((r) => ({ ...r, names: [...(p.reactions.find((x) => x.emoji === r.emoji)?.names ?? [])].sort((a, b) => a.localeCompare(b, getLang())) })),
    [p.reactions],
  )
  const [tab, setTab] = useState(() => Math.max(0, groups.findIndex((g) => g.names.length > 0)))
  const [q, setQ] = useState('')
  const total = groups.reduce((n, g) => n + g.names.length, 0)
  const g = groups[tab]!
  const needle = q.trim().toLocaleLowerCase()
  const shown = needle ? g.names.filter((n) => n.toLocaleLowerCase().includes(needle)) : g.names
  const move = (d: number) => setTab((t) => (t + d + groups.length) % groups.length)
  return (
    <div className="overlay" onMouseDown={p.onClose}>
      <div
        className="dialog rsvp-dialog"
        role="dialog"
        aria-label={t('Responses')}
        data-testid="rsvp-dialog"
        tabIndex={-1}
        ref={(el) => el?.focus()}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') (e.stopPropagation(), p.onClose())
          else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !(e.target instanceof HTMLInputElement)) (e.preventDefault(), move(e.key === 'ArrowRight' ? 1 : -1))
        }}
      >
        <div className="channel-dialog-head">
          <h2>
            {t('Responses')} <span className="faint">{t('{count} people', { count: total })}</span>
          </h2>
          <IconButton icon="close" label={t('Close')} data-testid="rsvp-dialog-close" onClick={p.onClose} />
        </div>
        <div className="tabs" role="tablist">
          {groups.map((x, i) => (
            <button key={x.emoji} type="button" role="tab" aria-selected={i === tab} className={i === tab ? 'on' : ''} data-testid={`${x.testid}-tab`} onClick={() => setTab(i)}>
              {x.emoji} {x.label()} <span className="faint">{x.names.length}</span>
            </button>
          ))}
        </div>
        {total > RSVP_FILTER_AT && (
          <input className="search rsvp-filter" data-testid="rsvp-filter" placeholder={t('Find a name')} value={q} onChange={(e) => setQ(e.target.value)} />
        )}
        <ul className="rsvp-list" role="tabpanel" data-testid={`${g.testid}-who`}>
          {shown.map((n, i) => (
            <li key={i} title={n}>
              <span className="rsvp-initial" aria-hidden>
                {Array.from(n.trim())[0] ?? '?'}
              </span>
              <span className="rsvp-name">{n}</span>
            </li>
          ))}
          {shown.length === 0 && <li className="faint rsvp-empty">{needle ? t('No matching names') : t('No one yet')}</li>}
        </ul>
      </div>
    </div>
  )
}
