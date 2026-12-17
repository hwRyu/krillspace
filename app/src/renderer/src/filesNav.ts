// 파일 탭이 함께 쓰는 상태: 칸마다의 검색(검색어와 거르기), 지금 칸, 왼쪽 목록에서 연 폴더(go), 바뀐 뒤 다시 읽을 신호(fsTick), 즐겨찾기, 앱 안의 파일 클립보드.
// 왼쪽 목록(FilesPane: 즐겨찾기·위치·최근·고정)과 본문의 탐색기(FileExplorer)가 같은 값을 본다.
// 검색은 칸마다 따로 남는다: 위 검색 칸은 지금 칸의 검색을 보이고 고친다. 다른 칸을 눌러도 앞 칸의 결과는 그대로다.
// 최근에 연 파일과 최근 검색어는 파일 찾기 창(FileFinder)과 같은 곳에 둔다.

import { useSyncExternalStore } from 'react'

export interface Favorite {
  id: string
  name: string
}

/** 칸 하나의 검색. 거르기 값은 탐색기의 KINDS·DATES·SIZES 키('' = 거르지 않음) */
export interface PaneSearch {
  q: string
  kind: string
  date: string
  size: string
}
export const NO_SEARCH: PaneSearch = { q: '', kind: '', date: '', size: '' }
/** 칸은 넷까지 */
const PANES = 4

interface FilesNav {
  /** 지금 칸의 검색어(searches[pane].q). 왼쪽 목록이 노트·첨부를 같은 말로 찾는다 */
  query: string
  /** 칸마다의 검색 */
  searches: PaneSearch[]
  /** 지금 칸(위 검색 칸과 왼쪽 목록이 다루는 칸) */
  pane: number
  root: number | null
  /** 왼쪽 목록에서 고른 폴더: 지금 칸이 그 폴더로 간다(n이 바뀔 때마다) */
  go: { id: string; n: number } | null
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

let state: FilesNav = { query: '', searches: Array.from({ length: PANES }, () => NO_SEARCH), pane: 0, root: null, recentTick: 0, go: null, at: null, fsTick: 0, favorites: readFavs(), clip: null }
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

/** 칸 하나의 검색을 바꾼다(없으면 지금 칸) */
function putSearch(p: Partial<PaneSearch>, pane = state.pane, extra: Partial<FilesNav> = {}) {
  const searches = state.searches.map((x, i) => (i === pane ? { ...x, ...p } : x))
  set({ ...extra, searches, query: searches[state.pane].q })
}
/** 지금 값(시험용) */
export const filesNavState = (): FilesNav => state
export const setFilesQuery = (q: string) => putSearch({ q })
/** 지금 칸의 거르기 */
export const setFilesFilter = (f: Partial<Omit<PaneSearch, 'q'>>) => putSearch(f)
/** 칸의 검색을 끝내고 폴더로 돌아간다 */
export const clearFilesSearch = (pane = state.pane) => putSearch(NO_SEARCH, pane)
export const setFilesPane = (pane: number) => state.pane !== pane && set({ pane, query: state.searches[pane]?.q ?? '' })
export const setFilesRoot = (root: number | null) => set({ root })
export const goFolder = (id: string) => putSearch(NO_SEARCH, state.pane, { go: { id, n: (state.go?.n ?? 0) + 1 } })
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
