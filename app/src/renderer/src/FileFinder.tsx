// 파일 찾기 창: 전역 단축키(기본 ⌘/Ctrl+Shift+F)로 뜨는 작은 창의 화면(index.html#find).
// Everything처럼 치는 대로 찾고, 종류 단추(문서·그림·영상·압축·폴더)와 고친 날로 좁히며, 맞는 순·최근 순·이름·크기로 늘어놓는다.
// 비어 있으면 최근에 연 파일과 최근 검색어를 보인다. 이름에서 맞은 글자는 칠해 보인다.
// Enter 앱에서 열기(앱 창의 파일 보기), ⌘/Ctrl+Enter 기본 앱으로 열기, ⌘/Ctrl+Shift+Enter 폴더에서 보기,
// ⌘/Ctrl+C 링크 복사, ⌘/Ctrl+Shift+C 경로 복사, ⌘Y 빠른 보기(macOS), Tab 종류 바꾸기, Esc 지우기·닫기.
// 줄을 끌어 앱 창의 노트·채팅에 놓으면 링크가 들어간다. 줄에서 오른쪽 클릭하면 같은 일을 메뉴로 한다.

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { FileHit } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd, CommandError } from './api'
import { setDragLink } from './dragLink'
import { formatDate, formatSize, shortDir, Thumb } from './FilesPane'
import { markTerms, sortHits, splitMarks, type SortKey } from './finderList'
import { Icon, IconButton } from './Icon'
import { ScopeChip, ScopeNote, useFileScope } from './SearchScope'

const mac = () => bridge.platform === 'darwin'
const mod = () => (mac() ? '⌘' : 'Ctrl+')
const shift = () => (mac() ? '⇧' : 'Shift+')

/** 종류 단추. 찾을 때 검색어 뒤에 붙는다(type:·folder:). 검색 창에 직접 쳐도 된다 */
const KINDS = [
  { key: '', label: 'All', token: '' },
  { key: 'doc', label: 'Documents', token: 'type:doc' },
  { key: 'image', label: 'Images', token: 'type:image' },
  { key: 'media', label: 'Video & audio', token: 'type:media' },
  { key: 'zip', label: 'Archives', token: 'type:zip' },
  { key: 'folder', label: 'Folders', token: 'folder:' },
] as const
type KindKey = (typeof KINDS)[number]['key']

const DATES = [
  { key: '', label: 'Any time' },
  { key: 'today', label: 'Today' },
  { key: '7days', label: 'Last 7 days' },
  { key: '30days', label: 'Last 30 days' },
  { key: 'thisyear', label: 'This year' },
] as const
type DateKey = (typeof DATES)[number]['key']

const SORTS: { key: SortKey; label: string }[] = [
  { key: 'best', label: 'Best match' },
  { key: 'recent', label: 'Recently modified' },
  { key: 'name', label: 'Name' },
  { key: 'size', label: 'Largest first' },
]

const PAGE = 40
const MAX = 200
const RECENT_KEY = 'krillspace.finder.recent'
const HISTORY_KEY = 'krillspace.finder.history'
const PREFS_KEY = 'krillspace.finder.prefs'
const MAX_RECENT = 12
const MAX_HISTORY = 8

const readList = (key: string): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}
const pushList = (key: string, value: string, max: number) => localStorage.setItem(key, JSON.stringify([value, ...readList(key).filter((x) => x !== value)].slice(0, max)))

function loadPrefs(): { kind: KindKey; date: DateKey; sort: SortKey } {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Record<string, unknown>
    return {
      kind: KINDS.some((k) => k.key === v.kind) ? (v.kind as KindKey) : '',
      date: DATES.some((k) => k.key === v.date) ? (v.date as DateKey) : '',
      sort: SORTS.some((k) => k.key === v.sort) ? (v.sort as SortKey) : 'best',
    }
  } catch {
    return { kind: '', date: '', sort: 'best' }
  }
}

export function FileFinder() {
  const [query, setQuery] = useState('')
  const [prefs, setPrefs] = useState(loadPrefs)
  const [limit, setLimit] = useState(PAGE)
  const [hits, setHits] = useState<FileHit[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [active, setActive] = useState(0)
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null)
  const [recent, setRecent] = useState<FileHit[]>([])
  const [history, setHistory] = useState<string[]>([])
  const [menu, setMenu] = useState<{ hit: FileHit; x: number; y: number } | null>(null)
  const [help, setHelp] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  /** 창이 뜬 횟수: 뜰 때마다 찾는 곳을 다시 읽는다(그사이 설정에서 폴더를 바꿨을 수 있다) */
  const [shows, setShows] = useState(0)
  // 찾은 뒤에도 다시 읽는다: 검색 도구를 쓸 수 없으면 그때부터 폴더만 찾는다
  const scope = useFileScope(`${shows}:${hits === null ? '' : hits.length}`)
  const scopeSettings = () => void cmd('find.settings', {}).catch(() => undefined)
  const setPref = (p: Partial<typeof prefs>) =>
    setPrefs((v) => {
      const next = { ...v, ...p }
      localStorage.setItem(PREFS_KEY, JSON.stringify(next))
      return next
    })

  useEffect(() => {
    document.documentElement.classList.add('quick-root')
    const shown = () => {
      setMsg(null)
      setMenu(null)
      setShows((n) => n + 1)
      setHistory(readList(HISTORY_KEY))
      // 최근에 연 파일: 지워졌거나 옮겨진 것은 빼고 보인다
      void Promise.all(readList(RECENT_KEY).map((id) => cmd('file.info', { id }).catch(() => null))).then((r) => setRecent(r.filter((x): x is FileHit => !!x)))
      // 지난 검색어는 남겨 두고 모두 고른다(이어서 찾거나 바로 새로 친다)
      requestAnimationFrame(() => {
        input.current?.focus()
        input.current?.select()
      })
    }
    shown()
    return bridge.onEvent((e) => {
      if (e.name === 'find.shown') shown()
    })
  }, [])

  // 메뉴는 어디에 초점이 있어도 Esc로 닫는다
  useEffect(() => {
    if (!menu) return
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setMenu(null))
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [menu])

  const kind = KINDS.find((k) => k.key === prefs.kind)!
  // 종류만 골라도(문서·그림…) 찾는다. 폴더·날짜만으로는 너무 넓어 이름을 함께 쳐야 한다
  const sent = useMemo(() => {
    const q = query.trim()
    if (!q && (!kind.token || kind.key === 'folder')) return ''
    return [q, kind.token, prefs.date ? `dm:${prefs.date}` : ''].filter(Boolean).join(' ')
  }, [query, kind, prefs.date])

  useEffect(() => setLimit(PAGE), [sent])

  useEffect(() => {
    if (!sent) {
      setHits(null)
      setBusy(false)
      return
    }
    let stale = false
    setBusy(true)
    const timer = setTimeout(() => {
      cmd('file.search', { query: sent, limit })
        .then((r) => {
          if (stale) return
          setHits(r)
          setActive((a) => (limit > PAGE ? a : 0))
          setMsg(null)
        })
        .catch((e) => {
          if (stale) return
          setHits([])
          setMsg({ text: e instanceof CommandError ? e.message : t('Search failed'), error: true })
        })
        .finally(() => !stale && setBusy(false))
    }, 150)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [sent, limit, scope?.tool, scope?.folders])

  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const showingRecent = hits === null
  const rows = useMemo(() => (hits ? sortHits(hits, prefs.sort) : recent), [hits, prefs.sort, recent])
  const cur = rows[active]
  const marks = useMemo(() => markTerms(query), [query])

  /** 결과로 무언가 하면: 최근 연 파일에 남기고(앱을 다시 켜도 남게 보관), 검색어를 기록한다 */
  const remember = (h: FileHit) => {
    pushList(RECENT_KEY, h.id, MAX_RECENT)
    void cmd('file.link', { id: h.id }).catch(() => undefined)
    const q = query.trim()
    if (q) pushList(HISTORY_KEY, q, MAX_HISTORY)
  }
  const act = (h: FileHit | undefined, f: (h: FileHit) => Promise<unknown>, done?: string) => {
    if (!h) return
    setMenu(null)
    remember(h)
    void f(h).then(
      () => done && setMsg({ text: done }),
      (e) => setMsg({ text: e instanceof CommandError ? e.message : t('Failed'), error: true }),
    )
  }
  const openIn = (h?: FileHit) => act(h, (x) => cmd('find.open', { id: x.id }))
  const openApp = (h?: FileHit) => h?.kind !== 'folder' && act(h, (x) => cmd('file.open', { id: x.id }).then(() => cmd('find.hide', {})))
  const reveal = (h?: FileHit) => act(h, (x) => cmd('file.reveal', { id: x.id }))
  const copy = (h?: FileHit) => act(h, (x) => cmd('file.link', { id: x.id }).then((r) => navigator.clipboard.writeText(r.markdown)), t('Link copied'))
  const copyPath = (h?: FileHit) => act(h, (x) => cmd('file.props', { id: x.id }).then((p) => navigator.clipboard.writeText(p.path)), t('Path copied'))
  const look = (h?: FileHit) => mac() && act(h, (x) => cmd('file.quickLook', { id: x.id }))
  const forget = (h: FileHit) => {
    localStorage.setItem(RECENT_KEY, JSON.stringify(readList(RECENT_KEY).filter((x) => x !== h.id)))
    setRecent((r) => r.filter((x) => x.id !== h.id))
    setMenu(null)
  }

  const keys = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    const cmdKey = mac() ? e.metaKey : e.ctrlKey
    const k = e.key.toLowerCase()
    if (e.key === 'Escape') {
      e.preventDefault()
      if (menu || help) (setMenu(null), setHelp(false))
      else if (query) setQuery('')
      else void cmd('find.hide', {})
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(a + 1, rows.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (e.key === 'Tab' && (e.target as HTMLElement).tagName !== 'SELECT') {
      // 종류 단추를 차례로 바꾼다
      e.preventDefault()
      const i = KINDS.findIndex((x) => x.key === prefs.kind)
      setPref({ kind: KINDS[(i + (e.shiftKey ? KINDS.length - 1 : 1)) % KINDS.length].key })
    } else if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'BUTTON') {
      e.preventDefault()
      if (cmdKey && e.shiftKey) reveal(cur)
      else if (cmdKey) openApp(cur)
      else openIn(cur)
    } else if (cmdKey && k === 'c' && !window.getSelection()?.toString() && input.current?.selectionStart === input.current?.selectionEnd) {
      e.preventDefault()
      if (e.shiftKey) copyPath(cur)
      else copy(cur)
    } else if (cmdKey && k === 'y' && mac()) {
      e.preventDefault()
      look(cur)
    }
  }

  const nameOf = (h: FileHit) =>
    showingRecent ? h.name : splitMarks(h.name, marks).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <Fragment key={i}>{p.text}</Fragment>))

  return (
    <div className="quick finder" data-testid="finder" onKeyDown={keys} onMouseDown={() => menu && setMenu(null)}>
      <div className="finder-head">
        <Icon name="search" />
        <input ref={input} className="finder-input" data-testid="finder-input" value={query} placeholder={t('Find files on this computer')} onChange={(e) => setQuery(e.target.value)} aria-label={t('Find files')} aria-controls="finder-list" />
        <ScopeChip scope={scope} onSettings={scopeSettings} testid="finder-scope" />
        <IconButton icon="help" label={t('Search tips')} data-testid="finder-help" className={help ? 'on' : ''} onClick={() => setHelp((v) => !v)} />
      </div>
      <div className="finder-filters" role="toolbar" aria-label={t('Narrow the search')}>
        <div className="finder-kinds" role="radiogroup" aria-label={t('Kind')}>
          {KINDS.map((k) => (
            <button
              key={k.key}
              type="button"
              role="radio"
              aria-checked={prefs.kind === k.key}
              data-testid={`finder-kind-${k.key || 'all'}`}
              className={prefs.kind === k.key ? 'on' : ''}
              data-tip={k.token ? `${t(k.label)} (${k.token}) · Tab` : `${t(k.label)} · Tab`}
              onClick={() => (setPref({ kind: k.key }), input.current?.focus())}
            >
              {t(k.label)}
            </button>
          ))}
        </div>
        <label className="finder-select" data-tip={t('Modified')}>
          <Icon name="clock" />
          <select data-testid="finder-date" value={prefs.date} aria-label={t('Modified')} onChange={(e) => (setPref({ date: e.target.value as DateKey }), input.current?.focus())}>
            {DATES.map((d) => (
              <option key={d.key} value={d.key}>
                {t(d.label)}
              </option>
            ))}
          </select>
        </label>
        <label className="finder-select" data-tip={t('Sort')}>
          <Icon name="listNumber" />
          <select data-testid="finder-sort" value={prefs.sort} aria-label={t('Sort')} onChange={(e) => (setPref({ sort: e.target.value as SortKey }), input.current?.focus())}>
            {SORTS.map((d) => (
              <option key={d.key} value={d.key}>
                {t(d.label)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {help && (
        <div className="finder-help" data-testid="finder-help-box">
          <table>
            <tbody>
              <tr>
                <td><code>{t('report 2026')}</code></td>
                <td>{t('Names with both words')}</td>
              </tr>
              <tr>
                <td><code>"{t('weekly report')}"</code></td>
                <td>{t('Words with a space, as written')}</td>
              </tr>
              <tr>
                <td><code>ext:pdf;hwp</code> <code>.xlsx</code></td>
                <td>{t('Extension')}</td>
              </tr>
              <tr>
                <td><code>{t('path:folder')}</code></td>
                <td>{t('Folder in the path')}</td>
              </tr>
              <tr>
                <td><code>type:doc</code> <code>folder:</code></td>
                <td>{t('Kind: doc, image, media, zip, code · folders only')}</td>
              </tr>
              <tr>
                <td><code>dm:today</code> <code>dm:7days</code> <code>dm:2026-11</code></td>
                <td>{t('Modified date (also yesterday, thismonth, >2026-11-01, a..b)')}</td>
              </tr>
              <tr>
                <td><code>size:&gt;10mb</code> <code>size:1mb..5mb</code></td>
                <td>{t('Size')}</td>
              </tr>
            </tbody>
          </table>
          <p className="faint">
            Enter {t('open in Krillspace')} · {mod()}Enter {t('default app')} · {mod()}{shift()}Enter {t('show in folder')} · {mod()}C {t('link')} · {mod()}{shift()}C {t('path')}
            {mac() ? ` · ⌘Y ${t('Quick Look')}` : ''} · Tab {t('kind')} · {t('right-click a row for more')}
          </p>
        </div>
      )}
      <ul className="notes files finder-list" id="finder-list" data-testid="finder-list" ref={list} role="listbox" aria-label={showingRecent ? t('Recently opened') : t('Found files')}>
        {showingRecent && rows.length > 0 && (
          <li className="finder-section" role="presentation">
            {t('Recently opened')}
          </li>
        )}
        {rows.map((h, i) => (
          <li
            key={h.id}
            role="option"
            aria-selected={i === active}
            className={i === active ? 'selected' : ''}
            data-testid={showingRecent ? 'finder-recent' : 'finder-row'}
            draggable
            onDragStart={(e) => setDragLink(e, { link: h.link, title: h.name, path: `${h.dir.replace(/\/+$/, '')}/${h.name}` })}
            onMouseMove={() => i !== active && setActive(i)}
            onClick={() => openIn(h)}
            onContextMenu={(e) => (e.preventDefault(), setActive(i), setMenu({ hit: h, x: e.clientX, y: e.clientY }), input.current?.focus())}
          >
            <Thumb hit={h} />
            <div className="file-text">
              <div className="note-title">{nameOf(h)}</div>
              <div className="note-sub" title={h.dir}>
                {shortDir(h.dir)} · {h.kind === 'folder' ? t('Folder') : formatSize(h.size)} · {formatDate(h.mtime)}
              </div>
            </div>
          </li>
        ))}
        {!busy && hits && hits.length >= limit && limit < MAX && (
          <li className="finder-more" role="presentation">
            <button type="button" data-testid="finder-more" onClick={() => setLimit((n) => Math.min(n + PAGE * 2, MAX))}>
              {t('Show more')}
            </button>
          </li>
        )}
        {showingRecent && (
          <li className="empty finder-empty" role="presentation">
            {history.length > 0 && (
              <div className="finder-history" data-testid="finder-history">
                <span className="faint">{t('Recent searches')}</span>
                {history.map((q) => (
                  <button key={q} type="button" onClick={() => (setQuery(q), input.current?.focus())}>
                    {q}
                  </button>
                ))}
              </div>
            )}
            <span>
              {query.trim() || kind.key === 'folder' ? t('Type part of a name to search.') : t('Search by file name.')} <code>ext:pdf</code> <code>dm:today</code> <code>size:&gt;10mb</code> ·{' '}
              <button type="button" className="link" onClick={() => setHelp(true)}>
                {t('More tips')}
              </button>
            </span>
          </li>
        )}
        {busy && (hits?.length ?? 0) === 0 && <li className="empty">{t('Searching…')}</li>}
        {hits !== null && !busy && rows.length === 0 && (
          <li className="empty" data-testid="finder-none">
            {t('No files found')}
            {(prefs.kind || prefs.date) && (
              <>
                {' '}
                <button type="button" className="link" data-testid="finder-clear-filters" onClick={() => setPref({ kind: '', date: '' })}>
                  {t('Search all kinds and dates')}
                </button>
              </>
            )}
            <ScopeNote scope={scope} onSettings={scopeSettings} testid="finder-scope-note" />
          </li>
        )}
      </ul>
      {menu && (
        <div className="channel-menu finder-menu" role="menu" data-testid="finder-menu" style={{ left: Math.min(menu.x, window.innerWidth - 250), top: Math.min(menu.y, window.innerHeight - 260) }} onMouseDown={(e) => e.stopPropagation()}>
          <button role="menuitem" onClick={() => openIn(menu.hit)}>
            <Icon name="file" /> <span>{t('Open in Krillspace')}</span> <kbd>Enter</kbd>
          </button>
          {menu.hit.kind !== 'folder' && (
            <button role="menuitem" onClick={() => openApp(menu.hit)}>
              <Icon name="external" /> <span>{t('Open with default app')}</span> <kbd>{mod()}Enter</kbd>
            </button>
          )}
          <button role="menuitem" onClick={() => reveal(menu.hit)}>
            <Icon name="folderOpen" /> <span>{mac() ? t('Show in Finder') : t('Show in File Explorer')}</span> <kbd>{mod()}{shift()}Enter</kbd>
          </button>
          {mac() && (
            <button role="menuitem" onClick={() => look(menu.hit)}>
              <Icon name="eye" /> <span>{t('Quick Look')}</span> <kbd>⌘Y</kbd>
            </button>
          )}
          <button role="menuitem" data-testid="finder-menu-link" onClick={() => copy(menu.hit)}>
            <Icon name="link" /> <span>{t('Copy link')}</span> <kbd>{mod()}C</kbd>
          </button>
          <button role="menuitem" data-testid="finder-menu-path" onClick={() => copyPath(menu.hit)}>
            <Icon name="copy" /> <span>{t('Copy path')}</span> <kbd>{mod()}{shift()}C</kbd>
          </button>
          {showingRecent && (
            <button role="menuitem" data-testid="finder-menu-forget" onClick={() => forget(menu.hit)}>
              <Icon name="close" /> <span>{t('Remove from recent')}</span>
            </button>
          )}
        </div>
      )}
      <div className="quick-bar">
        <IconButton icon="file" label={`${t('Open in Krillspace')} (Enter)`} data-testid="finder-open" disabled={!cur} onClick={() => openIn(cur)} />
        <IconButton icon="external" label={`${t('Open with default app')} (${mod()}Enter)`} data-testid="finder-app" disabled={!cur || cur.kind === 'folder'} onClick={() => openApp(cur)} />
        <IconButton icon="folderOpen" label={`${mac() ? t('Show in Finder') : t('Show in File Explorer')} (${mod()}${shift()}Enter)`} data-testid="finder-reveal" disabled={!cur} onClick={() => reveal(cur)} />
        {mac() && <IconButton icon="eye" label={`${t('Quick Look')} (⌘Y)`} data-testid="finder-look" disabled={!cur} onClick={() => look(cur)} />}
        <IconButton icon="link" label={`${t('Copy link')} (${mod()}C)`} data-testid="finder-copy" disabled={!cur} onClick={() => copy(cur)} />
        <IconButton icon="copy" label={`${t('Copy path')} (${mod()}${shift()}C)`} data-testid="finder-path" disabled={!cur} onClick={() => copyPath(cur)} />
        <span className={`quick-msg${msg?.error ? ' error' : ''}`} data-testid="finder-msg" role="status">
          {msg?.text ?? (hits && hits.length > 0 ? t('{count} files · drag one into a note or chat to link it', { count: hits.length }) : '')}
        </span>
      </div>
    </div>
  )
}
