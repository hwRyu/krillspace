// 채널의 노트 화면. 사이드바에는 채널 아래 "노트" 한 줄만 두고, 누르면 본문에 이 화면이 열린다(Teams의 채널 탭처럼).
// 왼쪽: 찾기(제목과 본문), 정렬, 폴더와 노트의 트리(끌어다 놓아 옮김, 폴더 만들기·이름 바꾸기·지우기).
// 오른쪽: 고른 노트. 노트를 고르지 않았으면 고른 폴더(또는 모든 노트)의 표.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ChannelInfo, WsNoteFolder, WsNoteInfo } from '../../shared/api'
import { getLang, t } from '../../shared/i18n'
import { cmd } from './api'
import { channelTitle } from './ChatExtras'
import { FolderTree } from './FolderTree'
import { Icon, IconButton } from './Icon'

type Sort = 'edited' | 'title' | 'created'

export interface NoteBrowserProps {
  /** 노트가 있는 채널. 없으면 채널 없는 노트 */
  channel: ChannelInfo | undefined
  notes: WsNoteInfo[]
  folders: WsNoteFolder[]
  /** 처음에 고른 폴더 */
  folder?: string
  /** 오른쪽에 연 노트 */
  note?: WsNoteInfo
  renderNote(n: WsNoteInfo): ReactNode
  /** 접고 편 폴더를 기억하는 이름에 붙인다 */
  ws: string
  canWrite: boolean
  onOpen(note: string): void
  onCloseNote(): void
  onClose(): void
  onPlace(note: string, folder?: string): void
  onCreateNote(title: string, folder?: string): void
  onCreateFolder(name: string, parent?: string): void
  onRenameFolder(id: string, name: string): void
  onDeleteFolder(id: string): void
  /** 고정한 노트의 링크 */
  pinned: Set<string>
  onPin(link: string, on: boolean): void
}

const when = (ms: number) => {
  const d = new Date(ms)
  const today = new Date()
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(getLang(), { year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric', month: 'short', day: 'numeric' })
}

export function NoteBrowser(p: NoteBrowserProps) {
  const [folder, setFolder] = useState<string | undefined>(p.folder)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem('krillspace.noteSort') as Sort | null) ?? 'edited')
  /** 본문에 검색어가 든 노트(링크) */
  const [bodyHits, setBodyHits] = useState<Set<string> | null>(null)
  const [adding, setAdding] = useState(false)
  const [newFolder, setNewFolder] = useState(false)
  const [name, setName] = useState('')
  useEffect(() => setFolder(p.folder), [p.folder])

  // 본문까지 찾는다(통합 검색의 공유 노트 결과)
  useEffect(() => {
    const q = query.trim()
    if (!q) return setBodyHits(null)
    let live = true
    const timer = setTimeout(() => {
      void cmd('search.all', { query: q, limit: 100 })
        .then((hits) => live && setBodyHits(new Set(hits.filter((h) => h.provider === 'wsnote').map((h) => h.link))))
        .catch(() => live && setBodyHits(new Set()))
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query])

  const byId = useMemo(() => new Map(p.folders.map((f) => [f.id, f])), [p.folders])
  /** 폴더의 경로 이름(위 폴더 / 폴더) */
  const pathOf = (id: string | undefined): string => {
    const names: string[] = []
    for (let f = id ? byId.get(id) : undefined; f && names.length < 5; f = f.parent ? byId.get(f.parent) : undefined) names.unshift(f.name)
    return names.join(' / ')
  }
  /** 고른 폴더와 그 아래 폴더 */
  const scope = useMemo(() => {
    if (!folder || !byId.has(folder)) return null
    const out = new Set([folder])
    for (let grew = true; grew; ) {
      grew = false
      for (const f of p.folders) if (f.parent && out.has(f.parent) && !out.has(f.id)) (out.add(f.id), (grew = true))
    }
    return out
  }, [folder, p.folders, byId])

  const order = (a: WsNoteInfo, b: WsNoteInfo) => (sort === 'title' ? a.title.localeCompare(b.title) : sort === 'created' ? b.createdAt - a.createdAt : b.edited - a.edited) || a.title.localeCompare(b.title)
  const sorted = [...p.notes].sort(order)
  const q = query.trim().toLowerCase()
  const found = q ? sorted.filter((n) => n.title.toLowerCase().includes(q) || bodyHits?.has(n.link)) : null
  const rows = sorted.filter((n) => !scope || (n.folder !== undefined && scope.has(n.folder)))
  const depthOf = (id: string | undefined) => (id ? pathOf(id).split(' / ').length : 0)
  /** 새 노트·폴더는 고른 폴더에(연 노트가 있으면 그 노트의 폴더에) */
  const target = p.note ? p.note.folder : scope ? folder : undefined

  const finish = () => {
    const v = name.trim()
    setAdding(false)
    setName('')
    if (v) p.onCreateNote(v, target)
  }
  const title = p.channel ? t('Notes in {channel}', { channel: channelTitle(p.channel) }) : t('Notes without channel')

  return (
    <div className="note-browser" data-testid="note-browser">
      <div className="chat-head">
        <span className="channel-title">
          <Icon name="notes" />
          {title}
        </span>
        <span className="faint">{t('{count} notes', { count: p.notes.length })}</span>
        <span className="head-actions">
          <IconButton icon="close" label={t('Close')} data-testid="note-browser-close" onClick={p.onClose} />
        </span>
      </div>
      <div className="note-browser-body">
        <div className="nb-side">
          <div className="note-browser-bar">
            <input className="search" data-testid="note-browser-search" placeholder={t('Search titles and contents')} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} />
            {p.canWrite && <IconButton icon="noteAdd" label={target ? t('New note in this folder') : t('New note')} data-testid="note-browser-new-note" onClick={() => (setName(''), setAdding(true))} />}
            {p.canWrite && depthOf(target) < 3 && <IconButton icon="folderPlus" label={target ? t('New folder inside') : t('New folder')} data-testid="note-browser-new-folder" onClick={() => setNewFolder(true)} />}
          </div>
          <div className="note-browser-bar">
            <select
              className="search"
              data-testid="note-browser-sort"
              aria-label={t('Sort')}
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as Sort)
                localStorage.setItem('krillspace.noteSort', e.target.value)
              }}
            >
              <option value="edited">{t('Recently edited')}</option>
              <option value="title">{t('Title')}</option>
              <option value="created">{t('Recently created')}</option>
            </select>
          </div>
          {adding && (
            <div className="note-browser-bar">
              <input
                className="search"
                data-testid="note-browser-name"
                autoFocus
                maxLength={120}
                placeholder={t('Note title')}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onBlur={finish}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') finish()
                  if (e.key === 'Escape') (setAdding(false), setName(''))
                }}
              />
            </div>
          )}
          {found ? (
            <ul className="notes tree nb-tree" data-testid="note-browser-found">
              {found.map((n) => (
                <li key={n.id} className={`tree-row tree-item${n.id === p.note?.id ? ' selected' : ''}`} data-testid="note-browser-hit" onClick={() => p.onOpen(n.id)}>
                  <Icon name="notes" />
                  <span className="tree-text">
                    <span className="tree-title">{n.title}</span>
                    <span className="tree-sub">{[pathOf(n.folder), when(n.edited)].filter(Boolean).join(' · ')}</span>
                  </span>
                </li>
              ))}
              {found.length === 0 && <li className="empty">{t('No notes found')}</li>}
            </ul>
          ) : (
            <ul className="notes tree nb-tree" data-testid="note-browser-tree">
              <li
                className={`tree-row tree-folder${!p.note && !scope ? ' selected' : ''}`}
                data-testid="note-browser-all"
                onClick={() => {
                  setFolder(undefined)
                  p.onCloseNote()
                }}
              >
                <Icon name="layers" />
                <span className="tree-text">
                  <span className="tree-title">{t('All notes')}</span>
                </span>
                <span className="tree-count faint">{p.notes.length}</span>
              </li>
              <FolderTree
                folders={p.folders.map((f) => ({ id: f.id, name: f.name, parent: f.parent }))}
                items={sorted.map((n) => ({ id: n.id, title: n.title, folder: n.folder, selected: n.id === p.note?.id, pinned: p.pinned.has(n.link) }))}
                onPin={(id, on) => {
                  const n = p.notes.find((x) => x.id === id)
                  if (n) p.onPin(n.link, on)
                }}
                dragLinkOf={(id) => {
                  const n = p.notes.find((x) => x.id === id)
                  return n ? { link: n.link, title: n.title } : undefined
                }}
                openKey={`krillspace.noteFolders.${p.ws}`}
                maxDepth={3}
                canWrite={p.canWrite}
                testid="wsnote-tree"
                itemIcon="notes"
                reveal={p.note?.folder ?? (scope ? folder : undefined)}
                selectedFolder={p.note ? undefined : scope ? folder : undefined}
                onSelectFolder={(id) => {
                  setFolder(id)
                  p.onCloseNote()
                }}
                rootNew={newFolder}
                onRootNewDone={() => setNewFolder(false)}
                onOpenItem={(id) => p.onOpen(id)}
                onNewItem={(f) => {
                  setFolder(f)
                  p.onCloseNote()
                  setName('')
                  setAdding(true)
                }}
                onNewFolder={(n, parent) => p.onCreateFolder(n, parent ?? (newFolder ? target : undefined))}
                onRenameFolder={p.onRenameFolder}
                onDeleteFolder={(f) => {
                  if (window.confirm(t('Delete the folder "{name}"? Its notes move up a level.', { name: f.name }))) p.onDeleteFolder(f.id)
                }}
                onMoveItem={(id, f) => p.onPlace(id, f)}
              />
            </ul>
          )}
        </div>
        <div className="nb-main">
          {p.note ? (
            p.renderNote(p.note)
          ) : (
            <div className="note-browser-main">
              <h3 className="nb-heading">{scope ? pathOf(folder) : t('All notes')}</h3>
              <table className="note-browser-table">
                <thead>
                  <tr>
                    <th>{t('Title')}</th>
                    <th>{t('Folder')}</th>
                    <th>{t('Edited')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((n) => (
                    <tr key={n.id} data-testid="note-browser-row" onClick={() => p.onOpen(n.id)}>
                      <td className="nb-title">
                        <Icon name="notes" />
                        {n.title}
                      </td>
                      <td className="nb-folder" onClick={(e) => p.canWrite && e.stopPropagation()}>
                        {p.canWrite ? (
                          <select className="search" data-testid="note-browser-move" aria-label={t('Move to folder')} value={n.folder ?? ''} onChange={(e) => p.onPlace(n.id, e.target.value || undefined)}>
                            <option value="">{t('(Top level)')}</option>
                            {p.folders
                              .map((f) => ({ id: f.id, path: pathOf(f.id) }))
                              .sort((a, b) => a.path.localeCompare(b.path))
                              .map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.path}
                                </option>
                              ))}
                          </select>
                        ) : (
                          pathOf(n.folder) || t('(Top level)')
                        )}
                      </td>
                      <td className="nb-when faint">{when(n.edited)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length === 0 && <p className="faint nb-empty">{t('No notes in this folder yet.')}</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
