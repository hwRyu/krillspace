// 파일 탭의 본문: 칸을 나누는 탐색기(Q-Dir처럼)와 치는 대로 찾는 검색(Everything처럼).
// - 칸은 1칸, 좌우 2칸, 위아래 2칸, 4칸. 칸마다 탭과 경로 줄(뒤로·앞으로·위로·새로 고침), 폴더 안의 표가 있다. 누른 칸이 "지금 칸".
// - 맨 위 검색 칸에 치면 지금 칸이 검색 결과로 바뀌고, 지우면 폴더로 돌아간다. 걸러내기 줄(종류·고친 날·크기)은 찾을 때 쓴다.
// - 폴더는 두 번 눌러(Enter) 들어가고, 파일은 한 번 누르면 오른쪽 미리 보기에 잠깐, 두 번 누르면 탭으로 남긴다.
// - 파일 관리: 칸끼리 끌어 놓으면 옮기기(⌥/Ctrl을 누르고 놓으면 복사), ⌘/Ctrl+C·X·V, 옆 칸으로 복사·옮기기, F2 이름 바꾸기,
//   ⌘/Ctrl+Shift+N 새 폴더, Delete·⌘⌫ 휴지통으로 보내기(완전히 지우지 않는다). 메인은 files/manage.ts(fs.*).
// - 표: 머리글을 눌러 늘어놓고(다시 누르면 거꾸로, 한 번 더 누르면 처음 차례), 경계를 끌어 너비를 바꾼다. ⌘/Ctrl·Shift로 여러 개를 고른다.

import { forwardRef, Fragment, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { FileHit, FolderView, Place } from '../../shared/api'
import { getLang, t } from '../../shared/i18n'
import { bridge, cmd, CommandError } from './api'
import { setDragLink } from './dragLink'
import { FilePropsDialog } from './FileProps'
import { formatDate, formatSize, KIND_LABEL, Thumb } from './FilesPane'
import { showFileInNotes, showInNotes } from './showIn'
import { clearFilesSearch, forgetFilesSearch, fsChanged, goFolder, pushHistory, pushRecent, searchOf, setClip, setFavorite, setFilesAt, setFilesFilter, setFilesPane, setFilesQuery, setFilesTab, useFilesNav, type PaneSearch } from './filesNav'
import { markTerms, pickRows, sortByColumn, splitMarks, type ColKey } from './finderList'
import { Icon, IconButton } from './Icon'
import { usePins } from './pins'
import { ScopeChip, ScopeNote, useFileScope } from './SearchScope'

const mac = () => bridge.platform === 'darwin'
const mod = () => (mac() ? '⌘' : 'Ctrl+')
const shift = () => (mac() ? '⇧' : 'Shift+')
const FILES_MIME = 'application/x-krillspace-files'

const KINDS = [
  { key: '', label: 'All', token: '' },
  { key: 'doc', label: 'Documents', token: 'type:doc' },
  { key: 'image', label: 'Images', token: 'type:image' },
  { key: 'media', label: 'Video & audio', token: 'type:media' },
  { key: 'zip', label: 'Archives', token: 'type:zip' },
  { key: 'code', label: 'Code', token: 'type:code' },
  { key: 'folder', label: 'Folders', token: 'folder:' },
] as const
const DATES = [
  { key: '', label: 'Any time' },
  { key: 'today', label: 'Today' },
  { key: '7days', label: 'Last 7 days' },
  { key: '30days', label: 'Last 30 days' },
  { key: 'thisyear', label: 'This year' },
] as const
const SIZES = [
  { key: '', label: 'Any size', token: '' },
  { key: 'small', label: 'Under 100 KB', token: 'size:<100kb' },
  { key: 'mid', label: '1 MB or more', token: 'size:>1mb' },
  { key: 'big', label: '10 MB or more', token: 'size:>10mb' },
  { key: 'huge', label: '100 MB or more', token: 'size:>100mb' },
] as const

const COLS: { key: ColKey; label: string; min: number }[] = [
  { key: 'name', label: 'Name', min: 120 },
  { key: 'dir', label: 'Folder', min: 80 },
  { key: 'size', label: 'Size', min: 56 },
  { key: 'mtime', label: 'Modified', min: 90 },
  { key: 'kind', label: 'Kind', min: 50 },
]
type Widths = Record<ColKey, number>
const WIDTHS: Widths = { name: 260, dir: 160, size: 76, mtime: 140, kind: 70 }

/** 칸 나누기: 1칸, 좌우 2칸, 위아래 2칸, 4칸 */
type Layout = 'one' | 'cols' | 'rows' | 'four'
const LAYOUTS: { key: Layout; icon: string; label: string; panes: number }[] = [
  { key: 'one', icon: 'expand', label: 'One pane', panes: 1 },
  { key: 'cols', icon: 'splitRight', label: 'Two panes side by side', panes: 2 },
  { key: 'rows', icon: 'splitDown', label: 'Two panes stacked', panes: 2 },
  { key: 'four', icon: 'table', label: 'Four panes', panes: 4 },
]

interface Prefs {
  col: ColKey | null
  desc: boolean
  widths: Widths
  layout: Layout
  hidden: boolean
}
const PREFS_KEY = 'krillspace.files.prefs'
function loadPrefs(): Prefs {
  const base: Prefs = { col: null, desc: false, widths: { ...WIDTHS }, layout: 'one', hidden: false }
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<Prefs>
    const widths = { ...WIDTHS }
    for (const c of COLS) {
      const w = v.widths?.[c.key]
      if (typeof w === 'number' && w >= c.min && w <= 2000) widths[c.key] = Math.round(w)
    }
    return {
      col: COLS.some((c) => c.key === v.col) ? (v.col as ColKey) : null,
      desc: v.desc === true,
      widths,
      layout: LAYOUTS.some((l) => l.key === v.layout) ? (v.layout as Layout) : 'one',
      hidden: v.hidden === true,
    }
  } catch {
    return base
  }
}

const PAGE = 100
const MAX = 500

/** 칸의 검색어와 거르기로 보낼 검색 글. 찾을 것이 없으면 null(폴더를 보인다) */
function searchText(s: PaneSearch): string | null {
  const q = s.q.trim()
  const kind = KINDS.find((k) => k.key === s.kind) ?? KINDS[0]
  if (!q && (!kind.token || kind.key === 'folder')) return null
  const size = SIZES.find((k) => k.key === s.size)?.token ?? ''
  const date = DATES.some((d) => d.key === s.date) ? s.date : ''
  return [q, kind.token, date ? `dm:${date}` : '', size].filter(Boolean).join(' ')
}

interface SearchResult {
  hits: FileHit[] | null
  busy: boolean
  more: boolean
  onMore(): void
  /** 폴더 안에서 찾을 때: 폴더가 너무 커서 일부만 훑었다 */
  partial: boolean
}

/** 최근 검색 결과: 같은 칸에서 탭을 오갈 때 다시 받는 동안 다른 탭의 결과나 빈 폴더가 비치지 않게 */
const recentHits = new Map<string, { hits: FileHit[]; partial: boolean }>()
function keepHits(key: string, hits: { hits: FileHit[]; partial: boolean }) {
  recentHits.delete(key)
  recentHits.set(key, hits)
  while (recentHits.size > 24) recentHits.delete(recentHits.keys().next().value!)
}

/** 칸 하나의 검색: 그 칸에서 고른 탭의 검색어·거르기로, 그 탭의 폴더(folder) 안에서 또는 찾는 곳 전체에서 찾는다(보이지 않는 칸은 찾지 않는다) */
function usePaneSearch(s: PaneSearch, folder: string | undefined, on: boolean, tick: unknown, onError: (e: unknown) => void): SearchResult {
  const text = on ? searchText(s) : null
  const here = s.scope === 'here' && !!folder
  // 찾는 곳까지 넣은 열쇠: 같은 글이라도 폴더·하위 폴더 여부가 다르면 다시 찾는다
  const sent = text === null ? null : here ? `in:${folder}:${s.deep ? 'deep' : 'flat'}\n${text}` : `all\n${text}`
  const [limit, setLimit] = useState(PAGE)
  const [hits, setHits] = useState<FileHit[] | null>(null)
  const [partial, setPartial] = useState(false)
  const [busy, setBusy] = useState(false)
  const err = useRef(onError)
  err.current = onError
  useEffect(() => setLimit(PAGE), [sent])
  useEffect(() => {
    if (sent === null || text === null) {
      setHits(null)
      setPartial(false)
      setBusy(false)
      return
    }
    let stale = false
    const key = `${sent}\n${limit}\n${String(tick)}`
    const seen = recentHits.get(key)
    if (seen) (setHits(seen.hits), setPartial(seen.partial))
    setBusy(true)
    const timer = setTimeout(() => {
      const run = here ? cmd('file.searchIn', { id: folder!, query: text, deep: s.deep, limit }) : cmd('file.search', { query: text, limit }).then((h) => ({ hits: h, partial: false }))
      run
        .then((r) => {
          const got = { hits: r.hits, partial: r.partial }
          keepHits(key, got)
          if (!stale) (setHits(got.hits), setPartial(got.partial))
        })
        .catch((e) => {
          if (stale) return
          setHits([])
          err.current(e)
        })
        .finally(() => !stale && setBusy(false))
    }, 160)
    return () => {
      stale = true
      clearTimeout(timer)
    }
    // sent에 text·here·folder·deep이 다 들어 있다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sent, limit, tick])
  return { hits, busy, partial, more: !busy && !!hits && hits.length >= limit && limit < MAX, onMore: () => setLimit((n) => Math.min(n * 2, MAX)) }
}

const stamp = (ms: number) => {
  const d = new Date(ms)
  const hm = d.toLocaleTimeString(getLang() === 'ko' ? 'ko-KR' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
  return `${formatDate(ms)} ${hm}`
}
const errText = (e: unknown) => (e instanceof CommandError ? e.error.user : t('Failed'))

interface Tab {
  /** 탭을 가리키는 키(검색을 탭마다 둔다). 저장하지 않고 열 때마다 새로 */
  key: string
  id: string
  name: string
  back: string[]
  fwd: string[]
}
interface PaneState {
  tabs: Tab[]
  at: number
}

let tabSeq = 0
const newTab = (id: string, name: string): Tab => ({ key: `tab${++tabSeq}`, id, name, back: [], fwd: [] })

/** 운영 체제 클립보드에 쓰는 중인 것(칸이 여럿이어도 하나) */
let osClipWriting: Promise<unknown> = Promise.resolve()

export interface FileExplorerHandle {
  focus(): void
}

interface Props {
  onPreview(id: string, keep: boolean): void
  onError(e: unknown): void
  activeId?: string
  onScopeSettings(): void
  previewShown: boolean
  onTogglePreview(): void
}

export const FileExplorer = forwardRef<FileExplorerHandle, Props>(function FileExplorer(props, ref) {
  const nav = useFilesNav()
  const active = nav.pane
  const setActive = setFilesPane
  const [prefs, setPrefs] = useState(loadPrefs)
  const [places, setPlaces] = useState<Place[] | null>(null)
  const [panes, setPanes] = useState<PaneState[]>([])
  const [help, setHelp] = useState(false)
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null)
  /** ⌘/Ctrl+F: 지금 칸의 검색 칸으로(늘 때마다) */
  const [findN, setFindN] = useState(0)
  const lists = useRef<(HTMLUListElement | null)[]>([])
  const cb = useRef(props)
  cb.current = props
  const count = LAYOUTS.find((l) => l.key === prefs.layout)!.panes
  // 칸마다 따로 찾는다(칸은 넷까지라 늘 네 번 부른다). 찾는 범위가 바뀌면 다시
  const [scopeTick, setScopeTick] = useState('')
  const onSearchError = useCallback((e: unknown) => cb.current.onError(e), [])
  const tick = `${nav.fsTick}:${scopeTick}`
  const keyOf = (i: number) => {
    const p = panes[i]
    return p?.tabs[p.at]?.key
  }
  const searchAt = (i: number) => searchOf(nav.searches, keyOf(i))
  const dirOf = (i: number) => {
    const p = panes[i]
    return p?.tabs[p.at]?.id
  }
  const results = [
    usePaneSearch(searchAt(0), dirOf(0), count > 0, tick, onSearchError),
    usePaneSearch(searchAt(1), dirOf(1), count > 1, tick, onSearchError),
    usePaneSearch(searchAt(2), dirOf(2), count > 2, tick, onSearchError),
    usePaneSearch(searchAt(3), dirOf(3), count > 3, tick, onSearchError),
  ]
  const nowKey = keyOf(active)
  const now = searchAt(active)
  // 왼쪽 목록(노트·첨부 찾기, 최근 검색어, 고른 폴더)이 지금 탭을 알게 한다
  useEffect(() => {
    if (nowKey) setFilesTab(nowKey)
  }, [nowKey])
  const { hits } = results[active] ?? results[0]
  const query = now.q
  const scope = useFileScope(hits === null ? '' : `${query}:${hits.length}`)
  useEffect(() => setScopeTick(scope ? `${scope.tool}:${scope.folders}:${scope.indexing ? 1 : 0}` : ''), [scope?.tool, scope?.folders, scope?.indexing])

  useImperativeHandle(ref, () => ({ focus: () => setFindN((n) => n + 1) }))

  const setPref = (p: Partial<Prefs>) =>
    setPrefs((v) => {
      const next = { ...v, ...p }
      localStorage.setItem(PREFS_KEY, JSON.stringify(next))
      return next
    })

  // 처음 보일 곳: 첫 위치(홈, 시험에서는 시험 폴더)
  useEffect(() => {
    cmd('fs.places', {}).then(setPlaces, (e) => (setPlaces([]), cb.current.onError(e)))
  }, [])
  // 지난번에 칸마다 열어 둔 폴더와 탭을 되살린다(없어진 폴더는 빠지고, 빈 칸은 첫 위치로)
  const restored = useRef(false)
  useEffect(() => {
    if (!places?.length || restored.current) return
    const first = places[0]
    const fill = (ps: PaneState[]) => {
      const out = ps.filter((p) => p.tabs.length > 0)
      while (out.length < 4) out.push({ tabs: [newTab(first.id, first.name)], at: 0 })
      return out.slice(0, 4)
    }
    void cmd('fs.session.load', {})
      .catch(() => null) // 못 읽으면 처음처럼 연다
      .then((s) => {
        restored.current = true
        const ps = (s?.panes ?? []).map((p) => ({ at: Math.min(p.at, Math.max(0, p.tabs.length - 1)), tabs: p.tabs.map((x) => newTab(x.id, x.name)) }))
        setPanes(fill(ps.length ? [...ps, ...Array.from({ length: 4 - ps.length }, () => ({ at: 0, tabs: [] }))] : []))
        if (s) setActive(s.active)
      })
  }, [places])
  // 칸·탭·폴더가 바뀌면 잠시 뒤에 저장한다
  useEffect(() => {
    if (!restored.current || panes.length === 0) return
    const timer = setTimeout(() => void cmd('fs.session.save', { active, panes: panes.map((p) => ({ at: p.at, tabs: p.tabs.map((x) => x.id) })) }).catch(() => undefined), 400)
    return () => clearTimeout(timer)
  }, [panes, active])
  useEffect(() => {
    if (active >= count) setActive(0)
  }, [active, count])

  const updatePane = useCallback((i: number, f: (p: PaneState) => PaneState) => setPanes((ps) => ps.map((p, n) => (n === i ? f(p) : p))), [])
  const navigate = useCallback(
    (i: number, id: string, name: string) =>
      updatePane(i, (p) => ({ ...p, tabs: p.tabs.map((tb, n) => (n === p.at ? (tb.id === id ? tb : { ...tb, id, name, back: [...tb.back, tb.id].slice(-50), fwd: [] }) : tb)) })),
    [updatePane],
  )

  // 왼쪽 목록에서 고른 폴더: 지금 칸이 그리로 간다
  // 다른 화면의 "파일 탭에서 보기"는 가서 그 항목을 고른다(reveal). 칸을 아직 되살리지 않았으면 되살린 뒤에 간다
  const goN = useRef(0)
  const [reveal, setReveal] = useState<{ pane: number; id: string; n: number } | null>(null)
  const ready = panes.length > 0
  useEffect(() => {
    if (!ready || !nav.go || nav.go.n === goN.current) return
    goN.current = nav.go.n
    const go = nav.go
    void cmd('fs.list', { id: go.id }).then(
      (v) => {
        navigate(active, v.id, v.name)
        if (go.select) setReveal({ pane: active, id: go.select, n: go.n })
      },
      (e) => cb.current.onError(e),
    )
  }, [nav.go, active, navigate, ready])

  const flash = useCallback((text: string, error = false) => setMsg({ text, error }), [])
  const visible = panes.slice(0, count)
  const folderOf = (i: number) => {
    const p = panes[i]
    return p ? p.tabs[p.at] : undefined
  }
  /** 옆 칸(다음 칸)의 지금 폴더 */
  const otherOf = (i: number) => (count > 1 ? folderOf((i + 1) % count) : undefined)

  return (
    <div className="fb xp" data-testid="files-browser">
      <div className="fb-head">
        <span className="fb-head-gap" />
        <ScopeChip scope={scope} onSettings={props.onScopeSettings} testid="file-scope" />
        <IconButton icon="help" label={t('Search tips')} data-testid="file-help" className={help ? 'on' : ''} onClick={() => setHelp((v) => !v)} />
        <span className="xp-layouts" role="radiogroup" aria-label={t('Panes')}>
          {LAYOUTS.map((l) => (
            <IconButton key={l.key} icon={l.icon} label={t(l.label)} data-testid={`file-layout-${l.key}`} className={prefs.layout === l.key ? 'on' : ''} aria-pressed={prefs.layout === l.key} onClick={() => setPref({ layout: l.key })} />
          ))}
        </span>
        <IconButton icon="sideNote" label={props.previewShown ? t('Hide preview') : t('Show preview')} data-testid="file-preview-toggle" className={props.previewShown ? 'on' : ''} aria-pressed={props.previewShown} onClick={props.onTogglePreview} />
      </div>
      {help && (
        <div className="finder-help fb-help" data-testid="file-help-box">
          <table>
            <tbody>
              <tr>
                <td><code>{t('report 2026')}</code> <code>ext:pdf;hwp</code> <code>{t('path:folder')}</code></td>
                <td>{t('Names with both words')} · {t('Extension')} · {t('Folder in the path')}</td>
              </tr>
              <tr>
                <td><code>dm:today</code> <code>size:&gt;10mb</code></td>
                <td>{t('Modified date (also yesterday, thismonth, >2026-11-01, a..b)')} · {t('Size')}</td>
              </tr>
              <tr>
                <td>{t('Drag to another pane')}</td>
                <td>{t('Moves it. Hold {key} while dropping to copy instead.', { key: mac() ? '⌥' : 'Ctrl' })}</td>
              </tr>
            </tbody>
          </table>
          <p className="faint">
            {t('Double-click or Enter opens a folder or keeps a file in a tab.')} {mod()}C·X·V {t('copy, cut, paste')} · F2 {t('rename')} · {mod()}{shift()}N {t('new folder')} · {mac() ? '⌘⌫' : 'Delete'} {t('move to Trash')} · {mac() ? '⌘↑' : 'Alt+↑'} {t('up')} · {mac() ? '⌘[ ⌘]' : 'Alt+← →'} {t('back, forward')} · {mod()}A {t('all')} · {t('drag the edge of a column title to resize it')}
          </p>
        </div>
      )}
      <div className={`xp-grid xp-${prefs.layout}`} data-testid="file-panes">
        {visible.map((p, i) => (
          <Pane
            key={i}
            index={i}
            state={p}
            active={i === active}
            count={count}
            onActivate={() => setActive(i)}
            listRef={(el) => (lists.current[i] = el)}
            prefs={prefs}
            setPref={setPref}
            setPrefs={setPrefs}
            search={results[i].hits !== null ? { hits: results[i].hits!, busy: results[i].busy, query: searchAt(i).q, more: results[i].more, onMore: results[i].onMore, partial: results[i].partial } : null}
            busy={results[i].busy}
            findN={findN}
            filter={searchAt(i)}
            scope={scope}
            onScopeSettings={props.onScopeSettings}
            reveal={reveal?.pane === i ? reveal : undefined}
            onNavigate={(id, name) => navigate(i, id, name)}
            onUpdate={(f) => updatePane(i, f)}
            other={otherOf(i)}
            onPreview={props.onPreview}
            previewShown={props.previewShown}
            activeId={props.activeId}
            onError={props.onError}
            flash={flash}
          />
        ))}
        {visible.length === 0 && <div className="empty fb-empty">{places?.length === 0 ? t("Couldn't open this folder.") : t('Searching…')}</div>}
      </div>
      <div className="xp-foot">
        <span className={`quick-msg${msg?.error ? ' error' : ''}`} data-testid="file-flash" role="status">
          {msg?.text ?? ''}
        </span>
        <label className="check xp-hidden">
          <input type="checkbox" data-testid="file-show-hidden" checked={prefs.hidden} onChange={(e) => setPref({ hidden: e.target.checked })} />
          {t('Show hidden files')}
        </label>
      </div>
    </div>
  )
})

/** 칸 하나: 탭, 경로 줄, 표 */
function Pane(p: {
  index: number
  state: PaneState
  active: boolean
  count: number
  onActivate(): void
  listRef(el: HTMLUListElement | null): void
  prefs: Prefs
  setPref(v: Partial<Prefs>): void
  setPrefs: React.Dispatch<React.SetStateAction<Prefs>>
  search: { hits: FileHit[]; busy: boolean; query: string; more: boolean; onMore(): void; partial: boolean } | null
  /** 찾는 중(결과가 아직 없어도) */
  busy: boolean
  /** ⌘/Ctrl+F: 늘면 지금 칸이 제 검색 칸에 초점을 준다 */
  findN: number
  /** 지금 탭의 검색어·거르기 */
  filter: PaneSearch
  scope: ReturnType<typeof useFileScope>
  onScopeSettings(): void
  /** 이 항목을 골라 보인다(파일 탭에서 보기). n이 바뀔 때마다 한 번 */
  reveal?: { id: string; n: number }
  onNavigate(id: string, name: string): void
  onUpdate(f: (s: PaneState) => PaneState): void
  other?: Tab
  onPreview(id: string, keep: boolean): void
  previewShown: boolean
  activeId?: string
  onError(e: unknown): void
  flash(text: string, error?: boolean): void
}) {
  const nav = useFilesNav()
  const tab = p.state.tabs[p.state.at]!
  const [view, setView] = useState<FolderView | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [cursor, setCursor] = useState(0)
  const [anchor, setAnchor] = useState(0)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [menu, setMenu] = useState<{ x: number; y: number; empty?: boolean } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [propsOf, setPropsOf] = useState<string | null>(null)
  const [dropOn, setDropOn] = useState<string | null>(null)
  const pins = usePins()
  const list = useRef<HTMLUListElement | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLElement>(null)
  const crumbs = useRef<HTMLDivElement>(null)
  // 경로 줄을 글로 고치기: 빈 곳을 누르거나 ⌘/Ctrl+L, 붙여 넣기. Enter면 그 경로로 간다(파일 경로면 그 폴더로 가서 고른다)
  const [typing, setTyping] = useState<string | null>(null)
  const [paneW, setPaneW] = useState(0)
  const searching = p.search !== null
  // 칸의 검색 칸: 좁은 칸은 돋보기만 보이고 누르면 펼친다. 펼치면 찾는 범위·거르기 줄이 경로 줄 아래에 열린다
  const [finding, setFinding] = useState(false)
  const findInput = useRef<HTMLInputElement>(null)
  const focusFind = useCallback(() => {
    setFinding(true)
    // 검색 칸은 다음 그림에서 생긴다. 그사이 다른 곳(명령 팔레트 등)이 초점을 가져갔으면 빼앗지 않는다
    const before = document.activeElement
    requestAnimationFrame(() => {
      const now = document.activeElement
      if (now !== before && now !== document.body && now !== findInput.current) return
      findInput.current?.focus()
      findInput.current?.select()
    })
  }, [])
  const findSeen = useRef(0)
  useEffect(() => {
    if (p.findN === findSeen.current) return
    findSeen.current = p.findN
    if (p.active) focusFind()
  }, [p.findN, p.active, focusFind])
  useEffect(() => {
    if (!findInput.current || document.activeElement !== findInput.current) setFinding(false)
  }, [tab.key])
  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setPaneW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 폴더 읽기: 폴더가 바뀌거나, 복사·옮기기 뒤(fsTick)에 다시
  const load = useCallback(() => {
    let stale = false
    cmd('fs.list', { id: tab.id, hidden: p.prefs.hidden }).then(
      (v) => {
        if (stale) return
        setView(v)
        setFailed(null)
      },
      (e) => {
        if (stale) return
        setFailed(errText(e))
      },
    )
    return () => {
      stale = true
    }
  }, [tab.id, p.prefs.hidden])
  useEffect(() => load(), [load, nav.fsTick])
  useEffect(() => {
    setCursor(0)
    setAnchor(0)
    setChosen(new Set())
  }, [tab.id, searching, p.search?.query])

  const base = searching ? p.search!.hits : (view?.entries ?? [])
  const rows = useMemo(() => {
    if (p.prefs.col) return sortByColumn(base, p.prefs.col, p.prefs.desc)
    // 폴더 안은 폴더가 먼저(받은 이름 순 그대로)
    return searching ? base : [...base.filter((h) => h.kind === 'folder'), ...base.filter((h) => h.kind !== 'folder')]
  }, [base, p.prefs.col, p.prefs.desc, searching])
  const ids = useMemo(() => rows.map((r) => r.id), [rows])
  // 파일 탭에서 보기: 목록에 그 항목이 들어오면 고르고 보이게 한다(폴더를 막 옮겨 목록이 늦게 올 수 있다)
  const revealSeen = useRef(0)
  useEffect(() => {
    const r = p.reveal
    if (!r || r.n === revealSeen.current) return
    const at = ids.indexOf(r.id)
    if (at < 0) return
    revealSeen.current = r.n
    setChosen(new Set([r.id]))
    setCursor(at)
    setAnchor(at)
    list.current?.focus()
  }, [p.reveal, ids])
  const marks = useMemo(() => (searching ? markTerms(p.search!.query) : []), [searching, p.search])

  useEffect(() => {
    list.current?.children[cursor]?.scrollIntoView({ block: 'nearest', inline: 'start' })
  }, [cursor])
  useEffect(() => {
    if (!menu) return
    menuRef.current?.querySelector('button')?.focus()
    const close = () => setMenu(null)
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
    }
  }, [menu])

  const picked = (): FileHit[] => {
    const many = rows.filter((r) => chosen.has(r.id))
    return many.length ? many : rows[cursor] ? [rows[cursor]] : []
  }
  const run = (f: () => Promise<unknown>, done?: () => string) => {
    setMenu(null)
    void f().then(
      () => done && p.flash(done()),
      (e) => p.flash(errText(e), true),
    )
  }
  /** 연 파일: 최근 연 파일에 남긴다. 탭으로 남긴 것만 다시 켜도 남게 보관한다(잠깐 본 것은 보관하지 않는다) */
  const remember = (h: FileHit, keep: boolean) => {
    pushRecent(h.id)
    if (keep) void cmd('file.link', { id: h.id }).catch(() => undefined)
    if (searching) pushHistory(p.search!.query)
  }
  const open = (h: FileHit | undefined, keep: boolean) => {
    if (!h) return
    if (h.kind === 'folder') {
      if (searching) (clearFilesSearch(tab.key), setFinding(false))
      p.onNavigate(h.id, h.name)
      return
    }
    remember(h, keep)
    p.onPreview(h.id, keep)
  }
  /** 친(붙여 넣은) 경로로 간다 */
  const locate = (raw: string) => {
    const path = raw.trim()
    setTyping(null)
    if (!path || path === view?.full) return
    void cmd('fs.goto', { path }).then(
      (v) => goFolder(v.id, v.select),
      (e) => p.flash(errText(e), true),
    )
  }
  const go = (id: string | undefined) => {
    if (!id) return
    void cmd('fs.list', { id }).then(
      (v) => p.onNavigate(v.id, v.name),
      (e) => p.flash(errText(e), true),
    )
  }
  const back = () =>
    p.onUpdate((s) => {
      const tb = s.tabs[s.at]!
      const prev = tb.back.at(-1)
      if (!prev) return s
      return { ...s, tabs: s.tabs.map((x, n) => (n === s.at ? { ...x, id: prev, back: x.back.slice(0, -1), fwd: [x.id, ...x.fwd] } : x)) }
    })
  const forward = () =>
    p.onUpdate((s) => {
      const tb = s.tabs[s.at]!
      const next = tb.fwd[0]
      if (!next) return s
      return { ...s, tabs: s.tabs.map((x, n) => (n === s.at ? { ...x, id: next, back: [...x.back, x.id], fwd: x.fwd.slice(1) } : x)) }
    })
  // 왼쪽 목록이 지금 칸의 폴더를 밝히게 알린다
  useEffect(() => {
    if (p.active) setFilesAt(tab.id)
  }, [p.active, tab.id])
  // 경로 줄은 끝(지금 폴더)이 보이게
  useEffect(() => {
    const el = crumbs.current
    // 찾는 동안은 "찾은 결과 · N"이 보이게 앞에서부터
    if (el) el.scrollLeft = searching ? 0 : el.scrollWidth
  }, [view, paneW, searching])
  // 탭 이름은 읽은 폴더 이름으로
  useEffect(() => {
    if (view && view.id === tab.id && view.name !== tab.name) p.onUpdate((s) => ({ ...s, tabs: s.tabs.map((x, n) => (n === s.at ? { ...x, name: view.name } : x)) }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view])

  const here = view && !searching ? view.id : undefined
  const transfer = (ids: string[], to: string | undefined, move: boolean) => {
    if (!to || !ids.length) return
    run(
      async () => {
        const r = await cmd(move ? 'fs.move' : 'fs.copy', { ids, to })
        fsChanged()
        return r
      },
      () => (move ? t('Moved {count}', { count: ids.length }) : t('Copied {count}', { count: ids.length })),
    )
  }
  /** 복사·잘라 두기: 앱 안에 두고, 운영 체제 클립보드에도 파일로 둔다(Finder·탐색기에서 붙여 넣을 수 있게) */
  const copyFiles = (cut: boolean) => {
    const hs = picked()
    if (!hs.length) return
    setMenu(null)
    setClip({ ids: hs.map((h) => h.id), cut })
    osClipWriting = cmd('fs.clipCopy', { ids: hs.map((h) => h.id) }).catch(() => undefined)
    p.flash(cut ? t('Cut {count}. Paste with {key}V in a folder.', { count: hs.length, key: mod() }) : t('Copied {count}. Paste with {key}V in a folder.', { count: hs.length, key: mod() }))
  }
  /** 붙여 넣기: 클립보드에 Finder·탐색기에서 복사한 파일이 있으면 그것을, 아니면 앱에서 복사·잘라 둔 것을 */
  const paste = () => {
    const c = nav.clip
    if (!here) return
    setMenu(null)
    // 윈도우는 클립보드에 쓰는 데 잠깐 걸린다: 방금 복사한 것을 붙여 넣을 때 앞의 것을 읽지 않게 기다린다
    void osClipWriting
      .then(() => cmd('fs.paste', { to: here, ...(c ? { ids: c.ids, cut: c.cut } : {}) }))
      .then(
      (r) => {
        if (r.from === 'app' && c?.cut) setClip(null)
        if (r.from === 'none') return p.flash(t('Nothing to paste. Copy files first.'))
        fsChanged()
        p.flash(r.from === 'app' && c?.cut ? t('Moved {count}', { count: r.done }) : t('Copied {count}', { count: r.done }))
      },
      (e) => p.flash(errText(e), true),
    )
  }
  /** 압축하기: 고른 것들을 같은 폴더에 zip 파일 하나로 */
  const compress = () => {
    const hs = picked()
    if (!hs.length || searching === undefined) return
    setMenu(null)
    p.flash(t('Compressing…'))
    void cmd('fs.zip', { ids: hs.map((h) => h.id) }).then(
      (made) => {
        fsChanged()
        p.flash(t('Compressed into {name}', { name: made.name }))
      },
      (e) => p.flash(errText(e), true),
    )
  }
  const trash = () => {
    const hs = picked()
    if (!hs.length || searching === undefined) return
    run(
      async () => {
        await cmd('fs.trash', { ids: hs.map((h) => h.id) })
        fsChanged()
      },
      () => t('Moved {count} to the Trash', { count: hs.length }),
    )
  }
  const newFolder = () => {
    if (!here) return
    run(async () => {
      for (let n = 1; n < 30; n++) {
        const name = n === 1 ? t('New folder') : `${t('New folder')} ${n}`
        try {
          const made = await cmd('fs.mkdir', { in: here, name })
          fsChanged()
          setRenaming(made.id)
          return
        } catch (e) {
          if (!(e instanceof CommandError) || e.error.code !== 'FS-0003') throw e
        }
      }
    })
  }
  const commitRename = (h: FileHit, name: string) => {
    setRenaming(null)
    if (!name.trim() || name.trim() === h.name) return list.current?.focus()
    run(async () => {
      await cmd('fs.rename', { id: h.id, name })
      fsChanged()
      list.current?.focus()
    })
  }
  const copyLinks = () => {
    const hs = picked()
    run(async () => navigator.clipboard.writeText((await Promise.all(hs.map((h) => cmd('file.link', { id: h.id })))).map((r) => r.markdown).join('\n')), () => (hs.length > 1 ? t('{count} links copied', { count: hs.length }) : t('Link copied')))
  }
  const copyPaths = () => {
    const hs = picked()
    run(async () => navigator.clipboard.writeText((await Promise.all(hs.map((h) => cmd('file.props', { id: h.id })))).map((x) => x.path).join('\n')), () => (hs.length > 1 ? t('{count} paths copied', { count: hs.length }) : t('Path copied')))
  }
  const pinFile = async (id: string, on: boolean) => {
    const link = on ? (await cmd('file.link', { id })).link : `krillspace://file/${id}`
    await pins.set(link, on)
  }
  const isFav = !!here && nav.favorites.some((f) => f.id === here)
  const toggleFav = () => {
    if (!view) return
    run(async () => {
      if (!isFav) await cmd('file.link', { id: view.id }) // 다시 켜도 남게 보관
      setFavorite({ id: view.id, name: view.name }, !isFav)
    })
  }

  const click = (e: React.MouseEvent, i: number) => {
    p.onActivate()
    const cmdKey = mac() ? e.metaKey : e.ctrlKey
    if (e.shiftKey) return setChosen(pickRows(ids, chosen, i, anchor, 'range')), setCursor(i)
    if (cmdKey) return setChosen(pickRows(ids, chosen, i, anchor, 'toggle')), setCursor(i), setAnchor(i)
    setChosen(pickRows(ids, chosen, i, anchor, 'one'))
    setCursor(i)
    setAnchor(i)
    if (rows[i]?.kind !== 'folder' && p.previewShown) open(rows[i], false)
  }
  const moveTo = (i: number, extend: boolean) => {
    const at = Math.max(0, Math.min(i, rows.length - 1))
    setCursor(at)
    if (extend) setChosen(pickRows(ids, chosen, at, anchor, 'range'))
    else {
      setAnchor(at)
      setChosen(new Set([ids[at]].filter(Boolean) as string[]))
    }
  }
  const keys = (e: React.KeyboardEvent) => {
    if (renaming) return
    const cmdKey = mac() ? e.metaKey : e.ctrlKey
    const k = e.key.toLowerCase()
    const stop = () => e.preventDefault()
    // 경로 줄을 글로(윈도우 탐색기의 Ctrl+L·Alt+D처럼)
    if ((cmdKey && k === 'l') || (!mac() && e.altKey && k === 'd')) {
      stop()
      if (view && !searching) setTyping(view.full)
      return
    }
    // 하나씩 고르기(윈도우 탐색기처럼): Ctrl+↑↓는 고른 것을 그대로 두고 커서만, Ctrl(맥은 ⌘도)+Space는 커서 줄을 넣고 뺀다
    if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) (stop(), setCursor(Math.max(0, Math.min(cursor + (e.key === 'ArrowDown' ? 1 : -1), rows.length - 1))))
    else if ((e.ctrlKey || e.metaKey) && e.key === ' ' && rows[cursor]) (stop(), setChosen(pickRows(ids, chosen, cursor, anchor, 'toggle')), setAnchor(cursor))
    else if (e.key === 'ArrowDown') (stop(), moveTo(cursor + 1, e.shiftKey))
    else if (e.key === 'ArrowUp' && (cmdKey && mac() ? true : e.altKey)) (stop(), go(view?.parent))
    else if (e.key === 'ArrowUp') {
      stop()
      if (cursor === 0 && !e.shiftKey) focusFind()
      else moveTo(cursor - 1, e.shiftKey)
    } else if (e.key === 'PageDown' || e.key === 'PageUp') (stop(), moveTo(cursor + (e.key === 'PageDown' ? 15 : -15), e.shiftKey))
    else if (e.key === 'Home' || e.key === 'End') (stop(), moveTo(e.key === 'Home' ? 0 : rows.length - 1, e.shiftKey))
    else if ((e.altKey && e.key === 'ArrowLeft') || (cmdKey && e.key === '[')) (stop(), back())
    else if ((e.altKey && e.key === 'ArrowRight') || (cmdKey && e.key === ']')) (stop(), forward())
    else if (e.key === 'Enter' && cmdKey && e.shiftKey) (stop(), run(async () => picked()[0] && cmd('file.reveal', { id: picked()[0].id })))
    else if (e.key === 'Enter' && cmdKey) (stop(), run(() => Promise.all(picked().filter((h) => h.kind !== 'folder').slice(0, 20).map((h) => cmd('file.open', { id: h.id })))))
    else if (e.key === 'Enter') {
      stop()
      const hs = picked()
      if (hs.length > 1) for (const h of hs.filter((x) => x.kind !== 'folder').slice(0, 20)) open(h, true)
      else open(rows[cursor], true)
    } else if (e.key === ' ') (stop(), open(rows[cursor]?.kind === 'folder' ? undefined : rows[cursor], false))
    else if (e.key === 'F2' && rows[cursor]) (stop(), setRenaming(rows[cursor].id))
    else if (e.key === 'Delete' || (cmdKey && e.key === 'Backspace')) (stop(), trash())
    else if (cmdKey && e.shiftKey && k === 'n') (stop(), newFolder())
    else if (cmdKey && e.shiftKey && k === 'c') (stop(), copyPaths())
    else if (cmdKey && k === 'a') (stop(), setChosen(new Set(ids)))
    else if (cmdKey && (k === 'c' || k === 'x') && rows.length) (stop(), copyFiles(k === 'x'))
    else if (cmdKey && k === 'v') (stop(), paste())
    else if (cmdKey && k === 'y' && mac()) (stop(), run(async () => picked()[0] && cmd('file.quickLook', { id: picked()[0].id })))
    else if (e.key === 'Escape') chosen.size ? setChosen(new Set()) : focusFind()
    else if ((e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) && rows[cursor]) {
      stop()
      const r = list.current?.children[cursor]?.getBoundingClientRect()
      setMenu({ x: r ? r.left + 40 : 40, y: r ? r.bottom - 4 : 40 })
    }
  }
  const menuKeys = (e: React.KeyboardEvent) => {
    const items = [...(menuRef.current?.querySelectorAll('button') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setMenu(null)
      list.current?.focus()
    }
  }

  // 끌어 놓기: 칸의 빈 곳이면 그 칸의 폴더로, 폴더 줄 위면 그 폴더로. 옮기기, ⌥/Ctrl이면 복사
  const dropIds = (e: React.DragEvent): string[] => {
    try {
      const v = JSON.parse(e.dataTransfer.getData(FILES_MIME) || '[]') as unknown
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 500) : []
    } catch {
      return []
    }
  }
  const copyKey = (e: React.DragEvent) => (mac() ? e.altKey : e.ctrlKey)
  const over = (e: React.DragEvent, target: string | undefined) => {
    if (!target || !e.dataTransfer.types.includes(FILES_MIME)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = copyKey(e) ? 'copy' : 'move'
    if (dropOn !== target) setDropOn(target)
  }
  const drop = (e: React.DragEvent, target: string | undefined) => {
    setDropOn(null)
    if (!target || !e.dataTransfer.types.includes(FILES_MIME)) return
    e.preventDefault()
    e.stopPropagation()
    const got = dropIds(e).filter((x) => x !== target)
    transfer(got, target, !copyKey(e))
  }

  // 열 너비
  const drag = useRef<{ col: ColKey; x: number; w: number } | null>(null)
  const startResize = (e: React.PointerEvent, col: ColKey) => {
    e.preventDefault()
    e.stopPropagation()
    drag.current = { col, x: e.clientX, w: p.prefs.widths[col] }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onResize = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const min = COLS.find((c) => c.key === d.col)!.min
    p.setPrefs((v) => ({ ...v, widths: { ...v.widths, [d.col]: Math.max(min, Math.min(2000, Math.round(d.w + e.clientX - d.x))) } }))
  }
  const endResize = () => {
    if (!drag.current) return
    drag.current = null
    p.setPrefs((v) => (localStorage.setItem(PREFS_KEY, JSON.stringify(v)), v))
  }
  const sortCol = (col: ColKey) => {
    const descFirst = col === 'mtime' || col === 'size'
    if (p.prefs.col !== col) p.setPref({ col, desc: descFirst })
    else if (p.prefs.desc === descFirst) p.setPref({ desc: !p.prefs.desc })
    else p.setPref({ col: null, desc: false })
  }
  // 칸이 좁으면 종류, 고친 날, 크기 열 차례로 빼서 이름이 늘 보이게 한다(옆으로 밀리지 않게)
  const w = p.prefs.widths
  const shown = new Set<ColKey>(['name', 'size', 'mtime', 'kind'])
  if (searching) shown.add('dir')
  const need = () => 150 + (shown.has('dir') ? 110 : 0) + [...shown].filter((k) => k !== 'name' && k !== 'dir').reduce((n, k) => n + w[k], 0) + 14
  for (const k of ['kind', 'mtime', 'size'] as const) if (paneW && need() > paneW) shown.delete(k)
  const cols = COLS.filter((c) => shown.has(c.key))
  // 좁은 칸은 경로 줄을 넓히려고 앞으로·새로 고침 단추를 뺀다(키와 오른쪽 클릭 메뉴로 할 수 있다)
  const narrow = paneW > 0 && paneW < 360
  const grid = cols
    .map((c) =>
      c.key === 'name' ? (searching ? `minmax(150px, ${w.name}px)` : 'minmax(150px, 1fr)') : c.key === 'dir' ? `minmax(110px, 1fr)` : `${w[c.key]}px`,
    )
    .join(' ')

  const nameOf = (h: FileHit) => (searching ? splitMarks(h.name, marks).map((x, i) => (x.hit ? <mark key={i}>{x.text}</mark> : <Fragment key={i}>{x.text}</Fragment>)) : h.name)
  const pickedNow = rows.filter((r) => chosen.has(r.id))
  const pickedSize = pickedNow.reduce((n, h) => n + (h.kind === 'folder' ? 0 : h.size), 0)
  const cur = rows[cursor]
  const tabs = p.state.tabs
  const tabsRef = useRef<HTMLDivElement>(null)
  /** 탭을 닫는다. 그 탭의 검색도 지운다 */
  const closeTab = (n: number) => {
    const gone = tabs[n]
    p.onUpdate((s) => ({ tabs: s.tabs.filter((_, m) => m !== n), at: Math.max(0, Math.min(s.at > n ? s.at - 1 : s.at, s.tabs.length - 2)) }))
    if (gone) forgetFilesSearch(gone.key)
  }
  // 고른 탭이 탭 줄 밖에 있으면 보이게 넘긴다(새 탭을 열었을 때 등)
  useEffect(() => {
    tabsRef.current?.querySelector<HTMLElement>('.xp-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [p.state.at, tabs.length])
  const filtered = !!(p.filter.kind || p.filter.date || p.filter.size)
  const compact = paneW > 0 && paneW < 520
  const findShown = !compact || finding || !!p.filter.q
  const everywhere = p.filter.scope === 'all'
  const closeFind = () => {
    clearFilesSearch(tab.key)
    setFinding(false)
    list.current?.focus()
  }

  return (
    <section ref={box} className={`xp-pane${p.active ? ' on' : ''}`} data-testid="file-pane" data-pane={p.index} onMouseDown={p.onActivate} onFocusCapture={p.onActivate}>
      <div className="xp-tabs">
        <div
          className="xp-tabs-list"
          role="tablist"
          ref={tabsRef}
          onWheel={(e) => {
            // 마우스 휠(세로)로도 탭 줄을 옆으로 넘긴다
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY
          }}
        >
          {tabs.map((tb, n) => {
            const q = searchOf(nav.searches, tb.key).q.trim()
            return (
              <div key={tb.key} role="tab" aria-selected={n === p.state.at} data-tip={q ? `${tb.name} · ${t('Search: {query}', { query: q })}` : tb.name} className={`xp-tab${n === p.state.at ? ' on' : ''}`} data-testid="file-pane-tab" data-searching={q ? 'yes' : 'no'} onClick={() => p.onUpdate((s) => ({ ...s, at: n }))} onAuxClick={(e) => e.button === 1 && tabs.length > 1 && closeTab(n)}>
                <Icon name={q ? 'search' : 'files'} />
                <span>{q || tb.name}</span>
                {tabs.length > 1 && (
                  <IconButton
                    icon="close"
                    label={t('Close tab')}
                    data-testid="file-pane-tab-close"
                    onClick={(e) => {
                      e.stopPropagation()
                      closeTab(n)
                    }}
                  />
                )}
              </div>
            )
          })}
        </div>
        <IconButton icon="plus" label={t('New tab')} data-testid="file-pane-newtab" onClick={() => p.onUpdate((s) => ({ tabs: [...s.tabs, newTab(tab.id, tab.name)].slice(0, 12), at: Math.min(s.tabs.length, 11) }))} />
      </div>
      <div className="xp-bar">
        <IconButton icon="chevronRight" className="flip" label={`${t('Back')} (${mac() ? '⌘[' : 'Alt+←'})`} data-testid="file-back" disabled={!tab.back.length} onClick={back} />
        {!narrow && <IconButton icon="chevronRight" label={`${t('Forward')} (${mac() ? '⌘]' : 'Alt+→'})`} data-testid="file-forward" disabled={!tab.fwd.length} onClick={forward} />}
        <IconButton icon="chevronUp" label={`${t('Up one folder')} (${mac() ? '⌘↑' : 'Alt+↑'})`} data-testid="file-up" disabled={!view?.parent || searching} onClick={() => go(view?.parent)} />
        {!narrow && <IconButton icon="reset" label={t('Refresh')} data-testid="file-refresh" onClick={() => fsChanged()} />}
        {typing !== null && !searching ? (
          <input
            className="xp-path"
            data-testid="file-path-input"
            aria-label={t('Folder path')}
            autoFocus
            spellCheck={false}
            value={typing}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setTyping(e.target.value)}
            onBlur={() => setTyping(null)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') (e.preventDefault(), locate(typing))
              else if (e.key === 'Escape') (e.preventDefault(), setTyping(null))
            }}
          />
        ) : (
        <div
          className="xp-crumbs"
          ref={crumbs}
          data-testid="file-crumbs"
          title={view ? `${view.path} · ${t('Click an empty spot or paste a path to go there')}` : undefined}
          tabIndex={-1}
          // 빈 곳을 누르면 경로를 글로 고친다(단추를 누르면 그 폴더로)
          onClick={(e) => {
            if (!searching && view && !(e.target as HTMLElement).closest('button')) setTyping(view.full)
          }}
          // 경로 줄에 바로 붙여 넣어도 간다
          onPaste={(e) => {
            const text = e.clipboardData.getData('text')
            if (!searching && text.trim()) (e.preventDefault(), locate(text))
          }}
        >
          {searching ? (
            <span className="xp-searching">
              {t('Search results')} · <strong>{p.search!.hits.length}</strong>
              <button type="button" className="link" data-testid="file-search-back" onClick={closeFind}>
                {t('Back to {name}', { name: tab.name })}
              </button>
            </span>
          ) : (
            view?.crumbs.map((c, n) => (
              <Fragment key={c.id}>
                {n > 0 && <span className="xp-sep">›</span>}
                <button type="button" className={n === view.crumbs.length - 1 ? 'on' : ''} data-testid="file-crumb" onClick={() => go(c.id)} onDragOver={(e) => over(e, c.id)} onDrop={(e) => drop(e, c.id)}>
                  {c.name}
                </button>
              </Fragment>
            ))
          )}
          {/* 경로가 길어도 늘 남는 빈 자리: 누르면 경로를 글로 고친다 */}
          {!searching && <span className="xp-crumbs-end" data-testid="file-crumbs-end" />}
        </div>
        )}
        {/* 찾는 동안은 결과가 여러 폴더의 것이라 즐겨찾기·새 폴더를 빼고 경로 줄을 넓힌다 */}
        {!searching && <IconButton icon="pin" label={isFav ? t('Remove from favorites') : t('Add to favorites')} data-testid="file-fav" className={isFav ? 'on' : ''} aria-pressed={isFav} disabled={!here} onClick={toggleFav} />}
        {!searching && <IconButton icon="folderPlus" label={`${t('New folder')} (${mod()}${shift()}N)`} data-testid="file-newfolder" disabled={!here} onClick={newFolder} />}
        {findShown ? (
          <label className={`xp-find${p.filter.q ? ' on' : ''}`} data-testid="file-find">
            <Icon name="search" />
            <input
              ref={findInput}
              className="file-search"
              data-testid="file-search"
              placeholder={everywhere ? t('Search everywhere') : t('Search in {name}', { name: tab.name })}
              aria-label={everywhere ? t('Search everywhere') : t('Search in {name}', { name: tab.name })}
              value={p.filter.q}
              onFocus={() => setFinding(true)}
              onChange={(e) => setFilesQuery(e.target.value, tab.key)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  list.current?.focus()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  closeFind()
                } else if (e.key === 'Enter' && p.search?.hits[0]) {
                  e.preventDefault()
                  pushRecent(p.search.hits[0].id)
                  p.onPreview(p.search.hits[0].id, false)
                }
              }}
            />
            {p.busy && <span className="spinner files-spin" data-testid="file-searching" role="status" aria-label={t('Searching…')} />}
            {/* 찾는 곳: 검색 칸 바로 오른쪽에 붙여, 지금 폴더에서 찾는지 모든 곳에서 찾는지 한눈에 보이고 바로 바꾼다 */}
            <span className="xp-scope" role="radiogroup" aria-label={t('Where to search')}>
              <button type="button" role="radio" aria-checked={!everywhere} className={everywhere ? '' : 'on'} data-testid="file-scope-here" data-tip={t('Only in {name}', { name: tab.name })} onClick={() => setFilesFilter({ scope: 'here' }, tab.key)}>
                {t('This folder')}
              </button>
              <button type="button" role="radio" aria-checked={everywhere} className={everywhere ? 'on' : ''} data-testid="file-scope-all" data-tip={t('Everywhere files are searched (Settings)')} onClick={() => setFilesFilter({ scope: 'all' }, tab.key)}>
                {t('Everywhere')}
              </button>
            </span>
          </label>
        ) : (
          <IconButton icon="search" label={`${t('Search this folder')} (${mod()}F)`} data-testid="file-find-open" onClick={focusFind} />
        )}
      </div>
      {(searching || filtered || finding) && (
        <div className="xp-filters" role="toolbar" aria-label={t('Narrow the search')} data-testid="file-filters">
          {!everywhere && (
            <label className="check xp-deep">
              <input type="checkbox" data-testid="file-deep" checked={p.filter.deep} onChange={(e) => setFilesFilter({ deep: e.target.checked }, tab.key)} />
              {t('Include subfolders')}
            </label>
          )}
          <label className="finder-select" data-tip={t('Kind')}>
            <Icon name="files" />
            <select data-testid="file-kind" value={p.filter.kind} aria-label={t('Kind')} onChange={(e) => setFilesFilter({ kind: e.target.value }, tab.key)}>
              {KINDS.map((k) => (
                <option key={k.key} value={k.key}>
                  {t(k.label)}
                </option>
              ))}
            </select>
          </label>
          <label className="finder-select" data-tip={t('Modified')}>
            <Icon name="clock" />
            <select data-testid="file-date" value={p.filter.date} aria-label={t('Modified')} onChange={(e) => setFilesFilter({ date: e.target.value }, tab.key)}>
              {DATES.map((d) => (
                <option key={d.key} value={d.key}>
                  {t(d.label)}
                </option>
              ))}
            </select>
          </label>
          <label className="finder-select" data-tip={t('Size')}>
            <Icon name="database" />
            <select data-testid="file-size" value={p.filter.size} aria-label={t('Size')} onChange={(e) => setFilesFilter({ size: e.target.value }, tab.key)}>
              {SIZES.map((d) => (
                <option key={d.key} value={d.key}>
                  {t(d.label)}
                </option>
              ))}
            </select>
          </label>
          {filtered && <IconButton icon="reset" label={t('Clear filters')} data-testid="file-clear-filters" onClick={() => setFilesFilter({ kind: '', date: '', size: '' }, tab.key)} />}
          <IconButton icon="close" label={`${t('Close search')} (Esc)`} data-testid="file-find-close" className="xp-find-close" onClick={closeFind} />
        </div>
      )}
      <div className={`fb-table${dropOn === here && here ? ' drop' : ''}`} style={{ ['--fb-cols' as string]: grid }} onDragOver={(e) => over(e, here)} onDragLeave={() => setDropOn(null)} onDrop={(e) => drop(e, here)} onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest('li[data-testid=file-row]')) return
        e.preventDefault()
        p.onActivate()
        setMenu({ x: e.clientX, y: e.clientY, empty: true })
      }}>
        <div className="fb-cols" role="row" data-testid="file-columns">
          {cols.map((c) => (
            <div key={c.key} className={`fb-col${p.prefs.col === c.key ? ' on' : ''}`} role="columnheader" aria-sort={p.prefs.col === c.key ? (p.prefs.desc ? 'descending' : 'ascending') : 'none'}>
              <button type="button" data-testid={`file-col-${c.key}`} onClick={() => sortCol(c.key)} data-tip={t('Sort by this column')}>
                {t(c.label)}
                {p.prefs.col === c.key && <Icon name={p.prefs.desc ? 'chevronDown' : 'chevronUp'} />}
              </button>
              <span className="fb-resize" data-testid={`file-col-${c.key}-resize`} onPointerDown={(e) => startResize(e, c.key)} onPointerMove={onResize} onPointerUp={endResize} onPointerCancel={endResize} />
            </div>
          ))}
        </div>
        <ul
          className="notes files fb-list"
          data-testid="file-list"
          ref={(el) => {
            list.current = el
            p.listRef(el)
          }}
          tabIndex={0}
          role="listbox"
          aria-multiselectable
          aria-label={searching ? t('Found files') : (view?.name ?? '')}
          onKeyDown={keys}
        >
          {rows.map((h, i) => (
            <li
              key={h.id}
              role="option"
              aria-selected={chosen.has(h.id)}
              className={`${chosen.has(h.id) ? 'chosen ' : ''}${i === cursor ? 'selected' : ''}${h.id === p.activeId ? ' viewing' : ''}${dropOn === h.id ? ' drop' : ''}${nav.clip?.cut && nav.clip.ids.includes(h.id) ? ' cut' : ''}`}
              data-testid="file-row"
              data-kind={h.kind}
              draggable={renaming !== h.id}
              onDragStart={(e) => {
                const ids = chosen.has(h.id) ? rows.filter((r) => chosen.has(r.id)).map((r) => r.id) : [h.id]
                setDragLink(e, { link: h.link, title: h.name, path: `${h.dir.replace(/\/+$/, '')}/${h.name}` })
                e.dataTransfer.setData(FILES_MIME, JSON.stringify(ids))
                e.dataTransfer.effectAllowed = 'copyMove'
                dragGhost(e, ids.length > 1 ? t('{name} and {count} more', { name: h.name, count: ids.length - 1 }) : h.name)
              }}
              onDragOver={(e) => h.kind === 'folder' && over(e, h.id)}
              onDrop={(e) => h.kind === 'folder' && drop(e, h.id)}
              onClick={(e) => click(e, i)}
              onDoubleClick={() => open(h, true)}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                p.onActivate()
                if (!chosen.has(h.id)) {
                  setChosen(new Set([h.id]))
                  setAnchor(i)
                }
                setCursor(i)
                setMenu({ x: e.clientX, y: e.clientY })
              }}
            >
              <span className="fb-cell fb-name">
                {h.kind === 'folder' ? (
                  <span className="thumb kind-folder xp-folder">
                    <Icon name="files" />
                  </span>
                ) : (
                  <Thumb hit={h} />
                )}
                {renaming === h.id ? (
                  <input
                    className="xp-rename"
                    data-testid="file-rename-input"
                    defaultValue={h.name}
                    autoFocus
                    onFocus={(e) => {
                      const dot = h.kind === 'folder' ? -1 : h.name.lastIndexOf('.')
                      e.currentTarget.setSelectionRange(0, dot > 0 ? dot : h.name.length)
                    }}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      e.stopPropagation()
                      if (e.nativeEvent.isComposing) return
                      if (e.key === 'Enter') commitRename(h, e.currentTarget.value)
                      else if (e.key === 'Escape') (setRenaming(null), list.current?.focus())
                    }}
                    onBlur={(e) => commitRename(h, e.currentTarget.value)}
                  />
                ) : (
                  <span className="note-title">{nameOf(h)}</span>
                )}
                {h.kind !== 'folder' && renaming !== h.id && (
                  <IconButton
                    icon="pin"
                    className={`pin-btn${pins.has(`krillspace://file/${h.id}`) ? ' on' : ''}`}
                    label={pins.has(`krillspace://file/${h.id}`) ? t('Unpin') : t('Pin to top')}
                    data-testid="file-pin"
                    aria-pressed={pins.has(`krillspace://file/${h.id}`)}
                    onClick={(e) => {
                      e.stopPropagation()
                      void pinFile(h.id, !pins.has(`krillspace://file/${h.id}`)).catch(p.onError)
                    }}
                  />
                )}
              </span>
              {searching && (
                <span className="fb-cell note-sub fb-dir" title={h.dir}>
                  <bdi>{h.dir}</bdi>
                </span>
              )}
              {shown.has('size') && <span className="fb-cell fb-num">{h.kind === 'folder' ? '' : formatSize(h.size)}</span>}
              {shown.has('mtime') && <span className="fb-cell">{stamp(h.mtime)}</span>}
              {shown.has('kind') && <span className="fb-cell faint">{h.kind === 'folder' ? t('Folder') : KIND_LABEL[h.kind]}</span>}
            </li>
          ))}
          {searching && p.search!.more && (
            <li className="finder-more" role="presentation">
              <button type="button" data-testid="file-more" onClick={p.search!.onMore}>
                {t('Show more')}
              </button>
            </li>
          )}
          {searching && p.search!.busy && rows.length === 0 && <li className="empty">{t('Searching…')}</li>}
          {searching && p.search!.partial && (
            <li className="empty faint" data-testid="file-partial">
              {t('This folder is very large, so only part of it was searched. Search a folder further down, or use Everywhere.')}
            </li>
          )}
          {searching && !p.search!.busy && rows.length === 0 && (
            <li className="empty" data-testid="file-none">
              {everywhere ? t('No files found') : p.filter.deep ? t('No files found in this folder or its subfolders') : t('No files found in this folder')}
              {everywhere && <ScopeNote scope={p.scope} onSettings={p.onScopeSettings} testid="file-scope-note" />}
            </li>
          )}
          {!searching && failed && (
            <li className="empty" data-testid="file-folder-failed">
              {failed}
            </li>
          )}
          {!searching && !failed && view && rows.length === 0 && <li className="empty faint">{t('This folder is empty.')}</li>}
        </ul>
      </div>
      <div className="xp-status" data-testid="file-msg">
        {[t('{count} items', { count: rows.length }) + (view?.more && !searching ? '+' : ''), pickedNow.length > 1 ? t('{count} chosen ({size})', { count: pickedNow.length, size: formatSize(pickedSize) }) : ''].filter(Boolean).join(' · ')}
      </div>
      {menu && (
        <div className="channel-menu finder-menu" role="menu" ref={menuRef} data-testid="file-menu" style={{ left: Math.min(menu.x, window.innerWidth - 270), top: Math.min(menu.y, window.innerHeight - 470) }} onMouseDown={(e) => e.stopPropagation()} onKeyDown={menuKeys}>
          {menu.empty || !cur ? (
            <>
              <button role="menuitem" data-testid="file-menu-newfolder" disabled={!here} onClick={() => newFolder()}>
                <Icon name="folderPlus" /> <span>{t('New folder')}</span> <kbd>{mod()}{shift()}N</kbd>
              </button>
              <button role="menuitem" data-testid="file-menu-paste" disabled={!here} onClick={() => paste()}>
                <Icon name="copy" /> <span>{t('Paste')}</span> <kbd>{mod()}V</kbd>
              </button>
              <button role="menuitem" onClick={() => (setMenu(null), fsChanged())}>
                <Icon name="reset" /> <span>{t('Refresh')}</span>
              </button>
            </>
          ) : (
            <>
              {chosen.size > 1 && <div className="menu-note faint">{t('{count} chosen', { count: chosen.size })}</div>}
              <button role="menuitem" data-testid="file-menu-open" onClick={() => (setMenu(null), picked().length > 1 ? picked().filter((h) => h.kind !== 'folder').slice(0, 20).forEach((h) => open(h, true)) : open(cur, true))}>
                <Icon name={cur.kind === 'folder' ? 'folderOpen' : 'file'} /> <span>{cur.kind === 'folder' ? t('Open') : t('Open in tab')}</span> <kbd>Enter</kbd>
              </button>
              {cur.kind === 'markdown' && chosen.size <= 1 && (
                // 노트 폴더의 노트면 노트로, 아니면 그 자리의 MD 파일을 노트 탭에 탭으로 연다(복사하지 않는다)
                <button
                  role="menuitem"
                  data-testid="file-menu-in-notes"
                  onClick={() => {
                    setMenu(null)
                    void cmd('file.noteOf', { id: cur.id }).then((r) => (r.note ? showInNotes(r.note) : showFileInNotes(cur.id, cur.name)), (e) => p.flash(errText(e), true))
                  }}
                >
                  <Icon name="notes" /> <span>{t('Show in the Notes tab')}</span>
                </button>
              )}
              {cur.kind === 'folder' && (
                <button role="menuitem" data-testid="file-menu-newtab" onClick={() => (setMenu(null), p.onUpdate((s) => ({ tabs: [...s.tabs, newTab(cur.id, cur.name)].slice(0, 12), at: Math.min(s.tabs.length, 11) })))}>
                  <Icon name="plus" /> <span>{t('Open in new tab')}</span>
                </button>
              )}
              {picked().some((h) => h.kind !== 'folder') && (
                <button role="menuitem" onClick={() => run(() => Promise.all(picked().filter((h) => h.kind !== 'folder').slice(0, 20).map((h) => cmd('file.open', { id: h.id }))))}>
                  <Icon name="external" /> <span>{t('Open with default app')}</span> <kbd>{mod()}Enter</kbd>
                </button>
              )}
              <button role="menuitem" data-testid="file-menu-reveal" onClick={() => run(() => cmd('file.reveal', { id: cur.id }))}>
                <Icon name="folderOpen" /> <span>{mac() ? t('Show in Finder') : t('Show in File Explorer')}</span> <kbd>{mod()}{shift()}Enter</kbd>
              </button>
              <div className="menu-sep" />
              <button role="menuitem" data-testid="file-menu-copy" onClick={() => copyFiles(false)}>
                <Icon name="copy" /> <span>{t('Copy')}</span> <kbd>{mod()}C</kbd>
              </button>
              <button role="menuitem" data-testid="file-menu-cut" onClick={() => copyFiles(true)}>
                <Icon name="attach" /> <span>{t('Cut')}</span> <kbd>{mod()}X</kbd>
              </button>
              {here && (
                <button role="menuitem" data-testid="file-menu-paste" onClick={() => paste()}>
                  <Icon name="copy" /> <span>{t('Paste')}</span> <kbd>{mod()}V</kbd>
                </button>
              )}
              <button role="menuitem" data-testid="file-menu-zip" onClick={compress}>
                <Icon name="archive" /> <span>{t('Compress')}</span>
              </button>
              {p.other && (
                <>
                  <button role="menuitem" data-testid="file-menu-copy-other" onClick={() => transfer(picked().map((h) => h.id), p.other!.id, false)}>
                    <Icon name="splitRight" /> <span>{t('Copy to the other pane ({name})', { name: p.other.name })}</span>
                  </button>
                  <button role="menuitem" data-testid="file-menu-move-other" onClick={() => transfer(picked().map((h) => h.id), p.other!.id, true)}>
                    <Icon name="splitRight" /> <span>{t('Move to the other pane ({name})', { name: p.other.name })}</span>
                  </button>
                </>
              )}
              <button role="menuitem" data-testid="file-menu-rename" onClick={() => (setMenu(null), setRenaming(cur.id))}>
                <Icon name="edit" /> <span>{t('Rename')}</span> <kbd>F2</kbd>
              </button>
              <div className="menu-sep" />
              <button role="menuitem" data-testid="file-menu-link" onClick={copyLinks}>
                <Icon name="link" /> <span>{t('Copy link')}</span>
              </button>
              <button role="menuitem" data-testid="file-menu-path" onClick={copyPaths}>
                <Icon name="copy" /> <span>{t('Copy path')}</span> <kbd>{mod()}{shift()}C</kbd>
              </button>
              {cur.kind !== 'folder' && (
                <button role="menuitem" data-testid="file-menu-pin" onClick={() => run(() => Promise.all(picked().filter((h) => h.kind !== 'folder').map((h) => pinFile(h.id, true))), () => t('Pinned to the list on the left'))}>
                  <Icon name="pin" /> <span>{t('Pin to top')}</span>
                </button>
              )}
              <button role="menuitem" data-testid="file-menu-props" onClick={() => (setMenu(null), setPropsOf(cur.id))}>
                <Icon name="more" /> <span>{t('Properties')}</span>
              </button>
              <div className="menu-sep" />
              <button role="menuitem" className="danger" data-testid="file-menu-trash" onClick={trash}>
                <Icon name="trash" /> <span>{t('Move to Trash')}</span> <kbd>{mac() ? '⌘⌫' : 'Delete'}</kbd>
              </button>
            </>
          )}
        </div>
      )}
      {propsOf && <FilePropsDialog id={propsOf} onClose={() => setPropsOf(null)} onError={p.onError} />}
    </section>
  )
}

/** 탐색기와 오른쪽 미리 보기 사이의 경계. 끌면 미리 보기의 너비가 바뀐다(px). done은 놓았을 때 */
export function FilesSplitter({ onWidth }: { onWidth(w: number, done: boolean): void }) {
  const d = useRef<{ x: number; w: number; max: number } | null>(null)
  const at = (e: React.PointerEvent) => {
    const s = d.current!
    return Math.round(Math.max(280, Math.min(s.max, s.w - (e.clientX - s.x))))
  }
  return (
    <div
      className="fb-split"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('Drag to resize the preview')}
      data-testid="file-split"
      onPointerDown={(e) => {
        const next = e.currentTarget.nextElementSibling as HTMLElement | null
        const box = e.currentTarget.parentElement?.getBoundingClientRect()
        if (!next || !box) return
        d.current = { x: e.clientX, w: next.getBoundingClientRect().width, max: Math.max(320, box.width - 420) }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => d.current && onWidth(at(e), false)}
      onPointerUp={(e) => {
        if (!d.current) return
        onWidth(at(e), true)
        d.current = null
      }}
      onPointerCancel={() => (d.current = null)}
    />
  )
}

/** 끄는 동안 보이는 모양: 줄 전체(칸 너비)가 아니라 이름만 담은 작은 표 */
function dragGhost(e: React.DragEvent, label: string): void {
  const el = document.createElement('div')
  el.className = 'xp-drag-ghost'
  el.textContent = label
  document.body.appendChild(el)
  e.dataTransfer.setDragImage(el, 12, 12)
  // 그림은 지금 찍어 가므로 다음 차례에 치운다
  setTimeout(() => el.remove())
}

