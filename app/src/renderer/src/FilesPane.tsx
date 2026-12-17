// 파일 탭의 왼쪽 목록: 즐겨찾기(탐색기 경로 줄의 별표로 더한 폴더), 위치(홈·바탕 화면·문서·다운로드·훑을 폴더·디스크),
// 고정한 파일, 최근에 연 파일, 최근 검색어. 폴더를 누르면 탐색기의 지금 칸이 그 폴더로 간다.
// 본문 탐색기(FileExplorer)에서 친 검색어에 맞는 노트와 채팅 첨부도 여기에 따로 보인다.
// 표와 같이 쓰는 함수(크기·날짜 글, 작은 그림)도 여기 있다.

import { useEffect, useRef, useState } from 'react'
import type { ChatFileHit, FileHit, Place, PreviewKind, SearchHit } from '../../shared/api'
import { cmd } from './api'
import { t, getLang } from '../../shared/i18n'
import { clearHistory, forgetRecent, goFolder, HISTORY_KEY, readList, RECENT_KEY, setFavorite, setFilesQuery, useFilesNav } from './filesNav'
import { Icon, IconButton } from './Icon'
import { PinnedRows } from './PinnedRows'
import { usePins } from './pins'

export const KIND_LABEL: Record<PreviewKind, string> = {
  image: t('Image'),
  pdf: 'PDF',
  video: t('Video'),
  audio: t('Audio'),
  text: t('Text'),
  markdown: 'MD',
  office: t('Document'),
  hwp: t('HWP'),
  folder: t('Folder'),
  other: t('File'),
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = bytes / 1024
  let u = 0
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024
    u++
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)}${units[u]}`
}

export const formatDate = (ms: number) => {
  const d = new Date(ms)
  if (getLang() !== 'ko') return d.toLocaleDateString('en-US')
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`
}

/** 좁은 목록에서는 폴더 경로의 끝이 쓸모 있다. 길면 마지막 두 단계만 보인다(전체는 풍선 도움말) */
export function shortDir(dir: string): string {
  const sep = dir.includes('\\') ? '\\' : '/'
  const parts = dir.split(sep).filter(Boolean)
  return parts.length > 3 ? `…${sep}${parts.slice(-2).join(sep)}` : dir
}

/** 작은 그림. 보이는 줄만 메인에 요청하고, 한 번 받은 것은 다시 묻지 않는다 */
const thumbs = new Map<string, string | null>()

export function Thumb({ hit }: { hit: FileHit }) {
  const key = `${hit.id}:${hit.mtime}`
  const [src, setSrc] = useState<string | null | undefined>(thumbs.get(key))
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (thumbs.has(key) || hit.kind === 'folder') return
    const el = box.current
    if (!el) return
    let gone = false
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      io.disconnect()
      cmd('file.thumbnail', { id: hit.id, size: 64 })
        .catch(() => null) // 작은 그림이 없어도 목록은 그대로 쓴다. 메인이 실패를 기록한다
        .then((url) => {
          thumbs.set(key, url)
          if (!gone) setSrc(url)
        })
    })
    io.observe(el)
    return () => {
      gone = true
      io.disconnect()
    }
  }, [key, hit.id, hit.kind])
  return (
    <span ref={box} className={`thumb kind-${hit.kind}`}>
      {src ? <img src={src} alt="" /> : KIND_LABEL[hit.kind]}
    </span>
  )
}

const PLACE_NAME: Record<string, string> = { home: 'Home', desktop: 'Desktop', documents: 'Documents', downloads: 'Downloads' }
const PLACE_ICON: Record<string, string> = { home: 'folderOpen', desktop: 'sidebar', documents: 'file', downloads: 'download' }

export function FilesPane(props: {
  /** 파일을 남겨 두는 탭으로 연다 */
  onOpenFile(id: string): void
  onError(e: unknown): void
  /** 노트·채팅 첨부·고정한 링크를 연다 */
  onOpenLink(link: string): void
  /** 미리 보기에 떠 있는 파일 */
  activeId?: string
  /** 설정의 파일 검색 탭 */
  onScopeSettings(): void
}) {
  const nav = useFilesNav()
  const q = nav.query.trim()
  // 채팅에 올라온 첨부(모든 워크스페이스). 찾는 글이 없으면 최근 것
  const [atts, setAtts] = useState<ChatFileHit[]>([])
  /** 찾는 글이 든 노트(로컬 노트와 채널의 공유 노트. 제목과 본문) */
  const [noteHits, setNoteHits] = useState<SearchHit[]>([])
  const [recent, setRecent] = useState<FileHit[]>([])
  const [history, setHistory] = useState<string[]>([])
  const pins = usePins()
  const [places, setPlaces] = useState<Place[]>([])
  const cb = useRef(props)
  cb.current = props

  useEffect(() => {
    let stale = false
    const timer = setTimeout(
      () =>
        cmd('chat.files', { query: q, limit: q ? 20 : 6 })
          .then((r) => !stale && setAtts(r))
          .catch(() => !stale && setAtts([])),
      180,
    )
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [q])

  useEffect(() => {
    if (!q) return setNoteHits([])
    let stale = false
    const timer = setTimeout(
      () =>
        cmd('search.all', { query: q, limit: 40 })
          .then((r) => !stale && setNoteHits(r.filter((h) => h.provider === 'note' || h.provider === 'wsnote').slice(0, 12)))
          .catch(() => !stale && setNoteHits([])), // 노트를 못 찾아도 파일 결과는 그대로 쓴다. 메인이 실패를 기록한다
      180,
    )
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [q])

  // 최근에 연 파일: 지워졌거나 옮겨진 것은 빼고 보인다
  useEffect(() => {
    let stale = false
    setHistory(readList(HISTORY_KEY))
    void Promise.all(readList(RECENT_KEY).map((id) => cmd('file.info', { id }).catch(() => null))).then((r) => !stale && setRecent(r.filter((x): x is FileHit => !!x).slice(0, 8)))
    return () => {
      stale = true
    }
  }, [nav.recentTick])

  useEffect(() => {
    cmd('fs.places', {}).then(setPlaces, () => setPlaces([])) // 못 읽으면 위치 목록만 비운다. 탐색기가 오류를 보인다
  }, [])

  const fileLink = (id: string) => `krillspace://file/${id}`
  const pinnedFiles = pins.links.filter((l) => l.startsWith('krillspace://file/'))
  const unpin = (l: string) => void pins.set(fileLink(l.slice('krillspace://file/'.length)), false).catch(cb.current.onError)

  return (
    <>
      <div className="sidebar-head files-places-head">
        <span className="files-places-title">{t('Files')}</span>
        <IconButton icon="settings" label={t('Choose folders to search')} data-testid="file-places-settings" onClick={props.onScopeSettings} />
      </div>
      <div className="files-places" data-testid="file-places">
        {nav.favorites.length > 0 && (
          <ul className="notes tree" data-testid="file-favs">
            <li className="section-label faint">
              <Icon name="pin" /> {t('Favorites')}
            </li>
            {nav.favorites.map((f) => (
              <li key={f.id} className={`tree-row tree-item${nav.at === f.id ? ' selected' : ''}`} data-testid="file-fav-item" onClick={() => goFolder(f.id)}>
                <Icon name="files" />
                <span className="tree-text">
                  <span className="tree-title">{f.name}</span>
                </span>
                <span className="tree-pin" onClick={(e) => e.stopPropagation()}>
                  <IconButton icon="close" label={t('Remove from favorites')} data-testid="file-fav-remove" onClick={() => setFavorite(f, false)} />
                </span>
              </li>
            ))}
          </ul>
        )}
        <ul className="notes tree" data-testid="file-places-list">
          <li className="section-label faint">{t('Places')}</li>
          {places.map((p) => (
            <li key={p.id} className={`tree-row tree-item${nav.at === p.id ? ' selected' : ''}`} data-testid="file-place" data-key={p.key} onClick={() => goFolder(p.id)}>
              <Icon name={PLACE_ICON[p.key] ?? (p.key === 'disk' ? 'database' : 'files')} />
              <span className="tree-text">
                <span className="tree-title">{PLACE_NAME[p.key] ? t(PLACE_NAME[p.key]) : p.name}</span>
              </span>
            </li>
          ))}
        </ul>
        {pinnedFiles.length > 0 && (
          <ul className="notes tree files-pinned" data-testid="file-pinned-list">
            <PinnedRows links={pinnedFiles} selected={(l) => l === (props.activeId ? fileLink(props.activeId) : '')} onOpen={(l) => props.onOpenLink(l)} onUnpin={unpin} testid="file-pinned" />
          </ul>
        )}
        {!q && recent.length > 0 && (
          <ul className="notes tree" data-testid="file-recent-list">
            <li className="section-label faint">
              <Icon name="history" /> {t('Recently opened')}
            </li>
            {recent.map((h) => (
              <li key={h.id} className={`tree-row tree-item${h.id === props.activeId ? ' selected' : ''}`} data-testid="file-recent" data-tip={h.dir} onClick={() => props.onOpenFile(h.id)}>
                <Icon name={h.kind === 'folder' ? 'files' : 'file'} />
                <span className="tree-text">
                  <span className="tree-title">{h.name}</span>
                </span>
                <span className="tree-pin" onClick={(e) => e.stopPropagation()}>
                  <IconButton icon="close" label={t('Remove from recent')} data-testid="file-recent-forget" onClick={() => forgetRecent(h.id)} />
                </span>
              </li>
            ))}
          </ul>
        )}
        {!q && history.length > 0 && (
          <div className="files-history" data-testid="file-history">
            <span className="section-label faint">
              {t('Recent searches')}
              <IconButton icon="trash" label={t('Clear recent searches')} data-testid="file-history-clear" onClick={clearHistory} />
            </span>
            <div className="finder-history">
              {history.map((h) => (
                <button key={h} type="button" data-testid="file-history-item" onClick={() => setFilesQuery(h)}>
                  {h}
                </button>
              ))}
            </div>
          </div>
        )}
        {noteHits.length > 0 && (
          <>
            <div className="files-head">{t('Notes')}</div>
            <ul className="notes files atts" data-testid="file-notes">
              {noteHits.map((h) => (
                <li key={h.link} data-testid="file-note" onClick={() => props.onOpenLink(h.link)}>
                  <span className="thumb kind-markdown">
                    <Icon name="notes" />
                  </span>
                  <div className="file-text">
                    <div className="note-title">{h.title}</div>
                    <div className="note-sub">{h.snippet || (h.provider === 'wsnote' ? [t('Shared note'), h.subtitle].filter(Boolean).join(' · ') : t('Note'))}</div>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
        {atts.length > 0 && (
          <>
            <div className="files-head">{q ? t('Chat attachments') : t('Recent chat attachments')}</div>
            <ul className="notes files atts" data-testid="file-atts">
              {atts.map((a, i) => (
                <li key={`${a.link}#${i}`} data-testid="file-att" title={t('Open in chat')} onClick={() => props.onOpenLink(a.link)}>
                  <span className={`thumb kind-${a.image ? 'image' : 'other'}`}>{a.thumb ? <img src={`data:image/jpeg;base64,${a.thumb}`} alt="" /> : KIND_LABEL[a.image ? 'image' : 'other']}</span>
                  <div className="file-text">
                    <div className="note-title">{a.name}</div>
                    <div className="note-sub" title={[a.channel, a.workspace, a.author, formatSize(a.size), formatDate(a.at)].join(' · ')}>
                      {[a.channel, a.author, formatDate(a.at)].join(' · ')}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </>
  )
}
