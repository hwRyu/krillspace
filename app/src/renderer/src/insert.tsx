// 노트 편집기의 빠른 넣기: 줄 처음(또는 빈칸 뒤)에서 / 나 @를 치면 뜨는 메뉴, 편집기 위의 도구 줄,
// 노트·파일·채팅·일정을 찾아 링크로 넣는 창. 편집기(CodeMirror)는 Editor.tsx가 갖고, 여기는 글을 바꾸는 함수와 화면만 둔다.

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import type { EditorView } from '@codemirror/view'
import type { SearchHit } from '../../shared/api'
import { t } from '../../shared/i18n'
import type { cmd as Cmd } from './api'
import { Icon, IconButton } from './Icon'
import { keepSeen } from './keynav'

// 편집기(Editor.tsx)는 Node의 시험에서도 불러오므로, 화면 다리(api.ts의 window)는 부를 때 불러온다
const cmd: typeof Cmd = (...a) => import('./api').then((m) => m.cmd(...a))

/** 메뉴의 항목. line은 줄 앞에 붙이는 것, block은 새 줄에 넣는 덩어리(커서는 block과 after 사이), search는 링크 찾기 창 */
export interface InsertItem {
  id: string
  icon: string
  label: string
  /** 거르기에 쓰는 낱말(영어와 한국어) */
  keys: string
  line?: string
  block?: () => [string, string]
  text?: () => string
  search?: string[] | 'all'
  /** 오늘의 일정을 목록으로 넣는다 */
  events?: boolean
}

const pad = (n: number) => String(n).padStart(2, '0')
const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function insertItems(): InsertItem[] {
  return [
    {
      id: 'h1',
      icon: 'heading',
      label: t('Heading 1'),
      keys: 'h1 heading title 제목', // i18n-ok
      line: '# ',
    },
    {
      id: 'h2',
      icon: 'heading',
      label: t('Heading 2'),
      keys: 'h2 heading 제목', // i18n-ok
      line: '## ',
    },
    {
      id: 'h3',
      icon: 'heading',
      label: t('Heading 3'),
      keys: 'h3 heading 제목', // i18n-ok
      line: '### ',
    },
    {
      id: 'bullet',
      icon: 'list',
      label: t('Bulleted list'),
      keys: 'list bullet 목록 글머리', // i18n-ok
      line: '- ',
    },
    {
      id: 'number',
      icon: 'listNumber',
      label: t('Numbered list'),
      keys: 'number ordered list 번호 목록', // i18n-ok
      line: '1. ',
    },
    {
      id: 'todo',
      icon: 'todo',
      label: t('To-do list'),
      keys: 'todo task check 할일 할 일 체크', // i18n-ok
      line: '- [ ] ',
    },
    {
      id: 'quote',
      icon: 'quote',
      label: t('Quote'),
      keys: 'quote 인용', // i18n-ok
      line: '> ',
    },
    {
      id: 'table',
      icon: 'table',
      label: t('Table'),
      keys: 'table 표', // i18n-ok
      block: tableBlock,
    },
    {
      id: 'code',
      icon: 'code',
      label: t('Code block'),
      keys: 'code 코드', // i18n-ok
      block: () => ['```\n', '\n```'],
    },
    {
      id: 'divider',
      icon: 'divider',
      label: t('Divider'),
      keys: 'divider line hr 구분선 줄', // i18n-ok
      block: () => ['---\n', ''],
    },
    {
      id: 'date',
      icon: 'calendar',
      label: t("Today's date"),
      keys: 'date today 날짜 오늘', // i18n-ok
      text: today,
    },
    {
      id: 'link-note',
      icon: 'notes',
      label: t('Link a note'),
      keys: 'note link 노트 링크 공유', // i18n-ok
      search: ['note', 'wsnote'],
    },
    {
      id: 'link-file',
      icon: 'files',
      label: t('File or image'),
      keys: 'file image picture 파일 그림 사진 첨부', // i18n-ok
      search: ['file', 'attachment'],
    },
    {
      id: 'link-chat',
      icon: 'chat',
      label: t('Chat message'),
      keys: 'chat message 채팅 메시지 대화 스레드', // i18n-ok
      search: ['chat'],
    },
    {
      id: 'events',
      icon: 'calendar',
      label: t("Today's events"),
      keys: 'calendar events meeting 일정 회의 오늘', // i18n-ok
      events: true,
    },
    {
      id: 'link-any',
      icon: 'search',
      label: t('Link anything'),
      keys: 'link search anything 링크 찾기', // i18n-ok
      search: 'all',
    },
  ]
}

function tableBlock(): [string, string] {
  const c = (n: number) => t('Column {n}', { n })
  return [`| ${c(1)} | ${c(2)} | ${c(3)} |\n| --- | --- | --- |\n| `, ' |  |  |']
}

const norm = (s: string) => s.normalize('NFC').toLowerCase()
export const matchItems = (items: InsertItem[], q: string) => {
  const s = norm(q.trim())
  return s ? items.filter((i) => norm(`${i.label} ${i.keys}`).includes(s)) : items
}

/** 커서가 있는 줄이 비어 있지 않으면 새 줄에서 시작한다 */
function lineStart(v: EditorView, at: number): string {
  const line = v.state.doc.lineAt(at)
  return v.state.sliceDoc(line.from, at).trim() ? '\n' : ''
}

/** 항목을 at 자리에 넣는다. 링크 찾기·일정처럼 더 물을 것이 있으면 false */
export function applyItem(v: EditorView, item: InsertItem, at: number): boolean {
  let insert: string
  let caret: number
  if (item.line) {
    const pre = lineStart(v, at) + item.line
    insert = pre
    caret = pre.length
  } else if (item.block) {
    const [a, b] = item.block()
    const pre = lineStart(v, at) + a
    insert = pre + b
    caret = pre.length
  } else if (item.text) {
    insert = item.text()
    caret = insert.length
  } else return false
  v.dispatch({
    changes: { from: at, insert },
    selection: { anchor: at + caret },
    scrollIntoView: true,
    userEvent: 'input',
  })
  v.focus()
  return true
}

/** 고른 곳을 기호로 감싼다(굵게, 기울임 등). 이미 감싸여 있으면 푼다 */
export function wrapSelection(v: EditorView, mark: string): void {
  const { from, to } = v.state.selection.main
  const sel = v.state.sliceDoc(from, to)
  const n = mark.length
  if (sel.length >= 2 * n && sel.startsWith(mark) && sel.endsWith(mark)) {
    v.dispatch({
      changes: { from, to, insert: sel.slice(n, -n) },
      selection: { anchor: from, head: to - 2 * n },
    })
  } else if (v.state.sliceDoc(from - n, from) === mark && v.state.sliceDoc(to, to + n) === mark && from !== to) {
    v.dispatch({
      changes: [
        { from: from - n, to: from },
        { from: to, to: to + n },
      ],
      selection: { anchor: from - n, head: to - n },
    })
  } else {
    v.dispatch({
      changes: { from, to, insert: mark + sel + mark },
      selection: from === to ? { anchor: from + n } : { anchor: from + n, head: to + n },
    })
  }
  v.focus()
}

/** 고른 줄마다 앞에 붙인다(목록, 인용, 제목). 모든 줄에 이미 있으면 뗀다 */
export function toggleLines(v: EditorView, prefix: string): void {
  const { from, to } = v.state.selection.main
  const doc = v.state.doc
  const lines = []
  for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) lines.push(doc.line(n))
  const has = lines.every((l) => l.text.startsWith(prefix))
  // 제목은 다른 단계의 #를 바꾼다
  const strip = (s: string) => (prefix.startsWith('#') ? s.replace(/^#{1,6} /, '') : s)
  v.dispatch({
    changes: lines.map((l) =>
      has
        ? { from: l.from, to: l.from + prefix.length }
        : {
            from: l.from,
            to: l.from + (l.text.length - strip(l.text).length),
            insert: prefix,
          },
    ),
  })
  v.focus()
}

/** 링크로 넣을 마크다운. 파일은 노트에 링크할 수 있게 보관하고(file.link) 그림이면 바로 보이게 한다 */
async function markdownFor(h: SearchHit): Promise<string> {
  if (h.provider === 'file' || h.provider === 'filetext') {
    const id = h.link.slice(h.link.lastIndexOf('/') + 1)
    return (await cmd('file.link', { id })).markdown
  }
  return `[${h.title.replace(/[[\]]/g, '\\$&')}](${h.link})`
}

const PROVIDER_LABEL = (): Record<string, string> => ({
  note: t('Note'),
  wsnote: t('Shared note'),
  file: t('File'),
  filetext: t('In file'),
  attachment: t('Attachment'),
  chat: t('Chat'),
  plugin: t('Plugin'),
})

const timeOf = (iso: string) => {
  const d = new Date(iso)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 메뉴. items 모드는 편집기에 친 글로 거르고, 링크 찾기와 일정은 창 안의 입력란·목록을 쓴다 */
export function InsertPopup(p: {
  view: EditorView
  at: number
  x: number
  y: number
  query: string
  /** cut: 링크 찾기를 연 기호(#)를 고를 때 지울 길이 */
  mode: 'items' | { search: string[] | 'all'; label: string; cut?: number } | 'events'
  index: number
  onIndex(i: number): void
  onPick(item: InsertItem): void
  onClose(): void
}) {
  if (p.mode === 'items') {
    const list = matchItems(insertItems(), p.query)
    return (
      <div className="insert-pop" style={{ left: p.x, top: p.y }} data-testid="insert-menu" role="listbox" onMouseDown={(e) => e.preventDefault()}>
        {list.length === 0 && <div className="faint insert-empty">{t('No matches')}</div>}
        {list.map((it, i) => (
          <div
            key={it.id}
            role="option"
            aria-selected={i === p.index}
            ref={keepSeen(i === p.index)}
            className={`insert-item${i === p.index ? ' on' : ''}`}
            data-testid={`insert-${it.id}`}
            onMouseEnter={() => p.onIndex(i)}
            onClick={() => p.onPick(it)}
          >
            <Icon name={it.icon} />
            <span>{it.label}</span>
          </div>
        ))}
      </div>
    )
  }
  if (p.mode === 'events') return <EventsPicker {...p} />
  return <LinkPicker {...p} search={p.mode.search} label={p.mode.label} cut={p.mode.cut ?? 0} />
}

function LinkPicker(p: { view: EditorView; at: number; x: number; y: number; search: string[] | 'all'; label: string; cut: number; onClose(): void }) {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [i, setI] = useState(0)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  useEffect(() => {
    if (!q.trim()) return setHits([])
    let gone = false
    const timer = setTimeout(() => {
      setBusy(true)
      void cmd('search.all', { query: q.trim(), limit: 40 })
        .then((r) => !gone && (setHits(p.search === 'all' ? r : r.filter((h) => (p.search as string[]).includes(h.provider))), setI(0)))
        .catch(() => !gone && setHits([]))
        .finally(() => !gone && setBusy(false))
    }, 150)
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [q, p.search])
  const pick = async (h: SearchHit) => {
    try {
      const md = await markdownFor(h)
      // # 으로 열었으면 그 #이 링크로 바뀐다(다른 글이 그 자리를 바꿨으면 지우지 않는다)
      const cut = p.cut && p.view.state.sliceDoc(p.at, p.at + p.cut) === '#' ? p.cut : 0
      p.view.dispatch({
        changes: { from: p.at, to: p.at + cut, insert: md },
        selection: { anchor: p.at + md.length },
        scrollIntoView: true,
        userEvent: 'input',
      })
    } finally {
      p.onClose()
    }
  }
  const labels = PROVIDER_LABEL()
  return (
    <div className="insert-pop wide" style={{ left: p.x, top: p.y }} data-testid="insert-search">
      <input
        ref={input}
        value={q}
        placeholder={t('{what}: type to search', { what: p.label })}
        data-testid="insert-search-input"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown') (e.preventDefault(), setI((x) => Math.min(x + 1, hits.length - 1)))
          else if (e.key === 'ArrowUp') (e.preventDefault(), setI((x) => Math.max(x - 1, 0)))
          else if (e.key === 'Enter' && hits[i]) (e.preventDefault(), void pick(hits[i]))
          else if (e.key === 'Escape') (e.preventDefault(), p.onClose())
        }}
        onBlur={() => setTimeout(() => !document.activeElement?.closest('.insert-pop') && p.onClose(), 0)}
      />
      <div className="insert-results" role="listbox" onMouseDown={(e) => e.preventDefault()}>
        {q.trim() && !busy && hits.length === 0 && <div className="faint insert-empty">{t('No matches')}</div>}
        {hits.map((h, k) => (
          <div key={h.link} role="option" aria-selected={k === i} ref={keepSeen(k === i)} className={`insert-item hit${k === i ? ' on' : ''}`} data-testid="insert-hit" onMouseEnter={() => setI(k)} onClick={() => void pick(h)}>
            <span className="insert-kind">{labels[h.provider] ?? h.provider}</span>
            <span className="insert-title">{h.title}</span>
            {(h.snippet || h.subtitle) && <span className="insert-sub faint">{h.snippet || h.subtitle}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

function EventsPicker(p: { view: EditorView; at: number; x: number; y: number; onClose(): void }) {
  const [state, setState] = useState<'loading' | 'empty' | 'ready'>('loading')
  const [lines, setLines] = useState<string[]>([])
  useEffect(() => {
    const d = new Date()
    d.setHours(0, 0, 0, 0)
    const to = new Date(d)
    to.setDate(d.getDate() + 1)
    void cmd('calendar.events', { from: d.toISOString(), to: to.toISOString() })
      .then((r) => {
        const out = r.events.map((e) => `- ${e.allDay ? t('All day') : timeOf(e.start)} ${e.title.replace(/\n/g, ' ')}${e.location ? ` (${e.location.replace(/\n/g, ' ')})` : ''}`)
        setLines(out)
        setState(out.length ? 'ready' : 'empty')
      })
      .catch(() => setState('empty'))
  }, [])
  const put = () => {
    const text = lineStart(p.view, p.at) + lines.join('\n') + '\n'
    p.view.dispatch({
      changes: { from: p.at, insert: text },
      selection: { anchor: p.at + text.length },
      scrollIntoView: true,
      userEvent: 'input',
    })
    p.onClose()
  }
  return (
    <div
      className="insert-pop wide"
      style={{ left: p.x, top: p.y }}
      data-testid="insert-events"
      tabIndex={-1}
      ref={(el) => el?.focus()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && state === 'ready') (e.preventDefault(), put())
        else if (e.key === 'Escape') (e.preventDefault(), p.onClose())
      }}
      onBlur={() => setTimeout(() => !document.activeElement?.closest('.insert-pop') && p.onClose(), 0)}
    >
      {state === 'loading' && <div className="faint insert-empty">{t('Loading…')}</div>}
      {state === 'empty' && <div className="faint insert-empty">{t('No events today. Connect a calendar in the Calendar tab.')}</div>}
      {state === 'ready' && (
        <>
          <pre className="insert-preview">{lines.join('\n')}</pre>
          <button className="strong" data-testid="insert-events-put" onMouseDown={(e) => e.preventDefault()} onClick={put}>
            {t('Insert')}
          </button>
        </>
      )}
    </div>
  )
}

/** 편집기 위의 도구 줄. 누르는 동안 편집기의 선택을 잃지 않게 mousedown을 막는다 */
export function EditorTools({ view, onMenu }: { view: () => EditorView | null; onMenu(kind: 'items' | 'link'): void }) {
  const run = (f: (v: EditorView) => void) => () => {
    const v = view()
    if (v) f(v)
  }
  const block = (id: string) =>
    run((v) => {
      const it = insertItems().find((x) => x.id === id)!
      applyItem(v, it, v.state.selection.main.head)
    })
  const keep = { onMouseDown: (e: ReactMouseEvent) => e.preventDefault() }
  const mod = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+'
  return (
    <div className="editor-tools" role="toolbar" aria-label={t('Formatting')} data-testid="editor-tools">
      <IconButton icon="bold" label={`${t('Bold')} (${mod}B)`} {...keep} onClick={run((v) => wrapSelection(v, '**'))} />
      <IconButton icon="italic" label={`${t('Italic')} (${mod}I)`} {...keep} onClick={run((v) => wrapSelection(v, '*'))} />
      <IconButton icon="strike" label={t('Strikethrough')} {...keep} onClick={run((v) => wrapSelection(v, '~~'))} />
      <IconButton icon="codeInline" label={t('Inline code')} {...keep} onClick={run((v) => wrapSelection(v, '`'))} />
      <span className="tools-sep" />
      <IconButton icon="heading" label={t('Heading')} {...keep} onClick={run((v) => toggleLines(v, '## '))} />
      <IconButton icon="list" label={t('Bulleted list')} {...keep} onClick={run((v) => toggleLines(v, '- '))} />
      <IconButton icon="listNumber" label={t('Numbered list')} {...keep} onClick={run((v) => toggleLines(v, '1. '))} />
      <IconButton icon="todo" label={t('To-do list')} data-testid="tool-todo" {...keep} onClick={run((v) => toggleLines(v, '- [ ] '))} />
      <IconButton icon="quote" label={t('Quote')} {...keep} onClick={run((v) => toggleLines(v, '> '))} />
      <span className="tools-sep" />
      <IconButton icon="table" label={t('Table')} data-testid="tool-table" {...keep} onClick={block('table')} />
      <IconButton icon="code" label={t('Code block')} {...keep} onClick={block('code')} />
      <IconButton icon="divider" label={t('Divider')} {...keep} onClick={block('divider')} />
      <span className="tools-sep" />
      <IconButton icon="link" label={t('Link a note, file or message')} data-testid="tool-link" {...keep} onClick={() => onMenu('link')} />
      <IconButton icon="plus" label={t('Insert (type / or @ at the start of a line)')} data-testid="tool-insert" {...keep} onClick={() => onMenu('items')} />
    </div>
  )
}
