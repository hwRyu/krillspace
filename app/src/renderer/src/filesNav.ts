// 파일 탭이 함께 쓰는 상태: 탐색기 탭마다의 검색(검색어와 거르기), 지금 칸과 그 칸의 지금 탭, 왼쪽 목록에서 연 폴더(go), 바뀐 뒤 다시 읽을 신호(fsTick), 즐겨찾기, 앱 안의 파일 클립보드.
// 왼쪽 목록(FilesPane: 즐겨찾기·위치·최근·고정)과 본문의 탐색기(FileExplorer)가 같은 값을 본다.
// 검색은 탭마다 따로 남는다: 칸마다 경로 줄 끝의 검색 칸이 그 칸에서 고른 탭의 검색을 보이고 고친다. 다른 칸·탭을 눌러도 앞 탭의 검색은 그대로다.
// 최근에 연 파일과 최근 검색어는 파일 찾기 창(FileFinder)과 같은 곳에 둔다.

import { useSyncExternalStore } from 'react'

export interface Favorite {
  id: string
  name: string
}

/** 탭 하나의 검색. 거르기 값은 탐색기의 KINDS·DATES·SIZES 키('' = 거르지 않음) */
export interface PaneSearch {
  q: string
  kind: string
  date: string
  size: string
  /** here: 그 탭의 폴더 안에서, all: 찾는 곳 전체(설정) */
  scope: 'here' | 'all'
  /** here일 때 하위 폴더까지 */
  deep: boolean
}
export const NO_SEARCH: PaneSearch = { q: '', kind: '', date: '', size: '', scope: 'here', deep: true }
/** 검색어와 거르기만 비운다(찾는 범위는 그 탭에 남긴다) */
const CLEARED: Partial<PaneSearch> = { q: '', kind: '', date: '', size: '' }

interface FilesNav {
  /** 지금 탭의 검색어. 왼쪽 목록이 노트·첨부를 같은 말로 찾는다 */
  query: string
  /** 탭 키 → 그 탭의 검색(찾는 중인 탭만) */
  searches: Record<string, PaneSearch>
  /** 지금 칸(위 검색 칸과 왼쪽 목록이 다루는 칸) */
  pane: number
  /** 지금 칸에서 고른 탭의 키 */
  tab: string
  root: number | null
  /** 왼쪽 목록에서 고른 폴더: 지금 칸이 그 폴더로 간다(n이 바뀔 때마다) */
  go: { id: string; n: number; select?: string } | null
  /** 탐색기의 지금 칸이 보고 있는 폴더(왼쪽 목록이 그 줄을 밝힌다) */
  at: string | null
  /** 복사·옮기기 뒤에 모든 칸이 다시 읽는다 */
  fsTick: number
  favorites: Favorite[]
  /** 앱 안의 파일 클립보드(⌘/Ctrl+C·X 뒤 V로 붙여 넣기) */
  clip: { ids: string[]; cut: boolean } | null
  /** 최근 목록이 바뀔 때마다 늘어난다(왼쪽 목록이 다시 읽는다) */
  recentTick: number
}

const FAV_KEY = 'krillspace.files.favorites'
function readFavs(): Favorite[] {
  try {
    const v = JSON.parse(localStorage.getItem(FAV_KEY) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is Favorite => !!x && typeof x.id === 'string' && typeof x.name === 'string').slice(0, 50) : []
  } catch {
    return []
  }
}

let state: FilesNav = { query: '', searches: {}, pane: 0, tab: '', root: null, recentTick: 0, go: null, at: null, fsTick: 0, favorites: readFavs(), clip: null }
const subs = new Set<() => void>()
const set = (p: Partial<FilesNav>) => {
  state = { ...state, ...p }
  for (const f of subs) f()
}

export function useFilesNav(): FilesNav {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => state,
  )
}

/** 지금 값(시험용) */
export const filesNavState = (): FilesNav => state
/** 탭의 검색(없으면 빈 검색) */
export const searchOf = (searches: Record<string, PaneSearch>, tab: string | undefined): PaneSearch => (tab && searches[tab]) || NO_SEARCH
/** 탭 하나의 검색을 바꾼다(없으면 지금 탭). 비면 지운다 */
function putSearch(p: Partial<PaneSearch>, tab = state.tab, extra: Partial<FilesNav> = {}) {
  if (!tab) return set(extra)
  const next = { ...searchOf(state.searches, tab), ...p }
  const searches = { ...state.searches }
  if (next.q || next.kind || next.date || next.size || next.scope !== NO_SEARCH.scope || next.deep !== NO_SEARCH.deep) searches[tab] = next
  else delete searches[tab]
  set({ ...extra, searches, query: searchOf(searches, state.tab).q })
}
export const setFilesQuery = (q: string, tab?: string) => putSearch({ q }, tab)
/** 탭의 거르기 */
export const setFilesFilter = (f: Partial<Omit<PaneSearch, 'q'>>, tab?: string) => putSearch(f, tab)
/** 탭의 검색을 끝내고 폴더로 돌아간다(찾는 범위는 남긴다) */
export const clearFilesSearch = (tab?: string) => putSearch(CLEARED, tab)
/** 닫은 탭의 검색을 모두 지운다 */
export const forgetFilesSearch = (tab: string) => putSearch(NO_SEARCH, tab)
export const setFilesPane = (pane: number) => state.pane !== pane && set({ pane })
/** 지금 칸에서 고른 탭(탐색기가 알린다) */
export const setFilesTab = (tab: string) => state.tab !== tab && set({ tab, query: searchOf(state.searches, tab).q })
export const setFilesRoot = (root: number | null) => set({ root })
/** 지금 칸이 그 폴더로 간다. select: 가서 고를 항목(파일 탭에서 보기) */
export const goFolder = (id: string, select?: string) => putSearch(CLEARED, state.tab, { go: { id, n: (state.go?.n ?? 0) + 1, ...(select ? { select } : {}) } })
export const setFilesAt = (at: string | null) => state.at !== at && set({ at })
export const fsChanged = () => set({ fsTick: state.fsTick + 1 })
export const setClip = (clip: FilesNav['clip']) => set({ clip })
export function setFavorite(f: Favorite, on: boolean) {
  const favorites = [...state.favorites.filter((x) => x.id !== f.id), ...(on ? [f] : [])]
  localStorage.setItem(FAV_KEY, JSON.stringify(favorites))
  set({ favorites })
}

export const RECENT_KEY = 'krillspace.finder.recent'
export const HISTORY_KEY = 'krillspace.finder.history'
const MAX_RECENT = 12
const MAX_HISTORY = 8

export function readList(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function pushList(key: string, value: string, max: number) {
  localStorage.setItem(key, JSON.stringify([value, ...readList(key).filter((x) => x !== value)].slice(0, max)))
  set({ recentTick: state.recentTick + 1 })
}

export const pushRecent = (id: string) => pushList(RECENT_KEY, id, MAX_RECENT)
export const pushHistory = (q: string) => q.trim() && pushList(HISTORY_KEY, q.trim(), MAX_HISTORY)
export function forgetRecent(id: string) {
  localStorage.setItem(RECENT_KEY, JSON.stringify(readList(RECENT_KEY).filter((x) => x !== id)))
  set({ recentTick: state.recentTick + 1 })
}
export function clearHistory() {
  localStorage.removeItem(HISTORY_KEY)
  set({ recentTick: state.recentTick + 1 })
}
