// 폴더 트리: 로컬 노트(노트 폴더의 진짜 폴더)와 공유 노트(채널 안의 폴더)가 같이 쓴다.
// <ul> 안에 <li>들로 그린다. 폴더는 접고 펴며(이 기기에만 기억), 항목을 끌어다 폴더에 놓으면 옮긴다.
// 폴더 단추는 아이콘이고 마우스를 올리면 이름이 뜬다.
import { useEffect, useState, type DragEvent, type ReactNode } from 'react'
import { setDragLink, type DragLink } from './dragLink'
import { t } from '../../shared/i18n'
import { Icon, IconButton } from './Icon'

export interface TreeFolder {
  id: string
  name: string
  /** 위 폴더. 없으면 맨 위 */
  parent?: string
  /** 노트 폴더(맨 위). 이름을 바꾸거나 지우지 않고, 더한 폴더는 목록에서 뺀다. primary는 기본 노트 폴더(목록에서 빼지 않는다) */
  root?: { path: string; primary?: boolean }
}
export interface TreeItem {
  id: string
  title: string
  /** 든 폴더. 없으면 맨 위 */
  folder?: string
  /** 제목 아래의 작은 글 */
  sub?: string
  selected?: boolean
  /** 고정한 항목(핀 표시가 늘 보인다) */
  pinned?: boolean
}

const DRAG_ITEM = 'application/x-krillspace-tree-item'

/** 접고 편 폴더를 이 기기에 기억한다 */
function useOpen(key: string): [Set<string>, (id: string, open?: boolean) => void] {
  const [open, setOpen] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(key) ?? '[]') as string[])
    } catch {
      return new Set()
    }
  })
  const toggle = (id: string, to?: boolean) =>
    setOpen((s) => {
      const next = new Set(s)
      if (to ?? !next.has(id)) next.add(id)
      else next.delete(id)
      localStorage.setItem(key, JSON.stringify([...next].slice(-500)))
      return next
    })
  return [open, toggle]
}

export interface FolderTreeProps {
  folders: TreeFolder[]
  items: TreeItem[]
  /** 접고 편 상태를 기억할 이름(localStorage) */
  openKey: string
  /** 트리 전체를 이만큼 들여 쓴다(채널 아래에 둘 때) */
  indent?: number
  /** 폴더 안의 폴더 깊이 한도(맨 위 폴더가 1) */
  maxDepth: number
  canWrite: boolean
  /** 폴더마다 이 수만 보이고 나머지는 "모두 보기"로 */
  limit?: number
  testid: string
  /** 항목 줄의 앞에 붙일 아이콘 */
  itemIcon?: string
  /** 항목을 끌어 다른 곳(채팅 입력 칸, 할 일, 달력 등)에 놓을 때 실을 링크 */
  dragLinkOf?(id: string): DragLink | undefined
  /** 처음부터 펴 둘 폴더(열어 둔 항목이 든 폴더 등) */
  reveal?: string
  onOpenItem(id: string): void
  /** 항목을 두 번 누름(노트 목록: 잠깐 보는 탭을 남겨 두는 탭으로) */
  onKeepItem?(id: string): void
  onNewItem?(folder?: string): void
  onNewFolder(name: string, parent?: string): void
  onRenameFolder(id: string, name: string): void
  onDeleteFolder(f: TreeFolder): void
  onMoveItem(id: string, folder?: string): void
  /** "모두 보기"를 누름. 없으면 그 자리에서 다 보인다 */
  onShowAll?(folder?: string): void
  /** 항목이 없을 때 */
  empty?: ReactNode
  /** 고른 폴더(누르면 onSelectFolder). 주지 않으면 폴더를 눌러 접고 펴기만 한다 */
  selectedFolder?: string
  onSelectFolder?(id: string): void
  /** 맨 위에 새 폴더 입력을 연다(트리 밖의 단추). 입력을 끝내면 onRootNewDone */
  rootNew?: boolean
  onRootNewDone?(): void
  /** 맨 위가 노트 폴더들일 때 기본 노트 폴더의 ID: 맨 위 새 폴더는 그 안에 만들고, "맨 위로 옮기기"는 두지 않는다 */
  rootParent?: string
  /** 항목을 고정하거나 푼다. 주면 항목 줄에 핀 단추가 뜬다 */
  onPin?(id: string, on: boolean): void
  /** 더한 노트 폴더(root)를 목록에서 뺀다, 파일 관리자에서 연다 */
  onRemoveRoot?(f: TreeFolder): void
  onRevealRoot?(f: TreeFolder): void
}

export function FolderTree(p: FolderTreeProps) {
  const [open, toggle] = useOpen(p.openKey)
  type Edit = { kind: 'new'; parent?: string } | { kind: 'rename'; id: string }
  const [editing, setEdit] = useState<Edit | undefined>()
  const edit: Edit | undefined = editing ?? (p.rootNew ? { kind: 'new', parent: p.rootParent } : undefined)
  const [text, setText] = useState('')
  const [over, setOver] = useState<string | undefined>()
  const [dragging, setDragging] = useState(false)
  const [more, setMore] = useState<Set<string>>(new Set())
  const base = p.indent ?? 0

  const known = new Set(p.folders.map((f) => f.id))
  const kids = new Map<string, TreeFolder[]>()
  for (const f of p.folders) {
    const k = f.parent && known.has(f.parent) ? f.parent : ''
    kids.set(k, [...(kids.get(k) ?? []), f])
  }
  // 기본 노트 폴더가 맨 앞이다
  for (const list of kids.values()) list.sort((a, b) => Number(!!b.root?.primary) - Number(!!a.root?.primary) || a.name.localeCompare(b.name))
  const inside = new Map<string, TreeItem[]>()
  for (const it of p.items) {
    const k = it.folder && known.has(it.folder) ? it.folder : ''
    inside.set(k, [...(inside.get(k) ?? []), it])
  }
  /** 폴더 안(아래 폴더 포함)의 항목 수 */
  const countOf = (id: string): number => (inside.get(id)?.length ?? 0) + (kids.get(id) ?? []).reduce((n, f) => n + countOf(f.id), 0)
  // 열린 항목이 든 폴더는 위까지 한 번 펴 준다(그 뒤에는 접을 수 있다). 항목을 다른 폴더로 옮기면 다시 편다
  const parentOf = new Map(p.folders.map((f) => [f.id, f.parent]))
  const chain: string[] = []
  for (let f = p.reveal; f && known.has(f) && !chain.includes(f); f = parentOf.get(f)) chain.push(f)
  const chainKey = chain.join('/')
  // 맨 위 새 폴더를 기본 노트 폴더 안에 만들 때는 그 폴더를 편다
  useEffect(() => {
    if (p.rootNew && p.rootParent && !open.has(p.rootParent)) toggle(p.rootParent, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.rootNew, p.rootParent])
  useEffect(() => {
    for (const f of chain) if (!open.has(f)) toggle(f, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chainKey])

  const finish = () => {
    const name = text.trim()
    const e = edit
    setEdit(undefined)
    setText('')
    if (!editing) p.onRootNewDone?.()
    if (!e || !name) return
    if (e.kind === 'new') {
      p.onNewFolder(name, e.parent)
      if (e.parent) toggle(e.parent, true)
    } else p.onRenameFolder(e.id, name)
  }
  const input = (depth: number, key: string) => (
    <li key={key} className="tree-row tree-edit" style={{ paddingLeft: base + depth * 14 + 8 }}>
      <Icon name="files" />
      <input
        className="search"
        data-testid={`${p.testid}-folder-name`}
        autoFocus
        maxLength={80}
        placeholder={t('Folder name')}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.key === 'Enter') finish()
          if (e.key === 'Escape') (setEdit(undefined), setText(''), !editing && p.onRootNewDone?.())
        }}
      />
    </li>
  )
  const dropOn = (folder: string | undefined) => ({
    onDragOver: (e: DragEvent) => {
      if (!p.canWrite || !e.dataTransfer.types.includes(DRAG_ITEM)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      setOver(folder ?? '')
    },
    onDragLeave: () => setOver(undefined),
    onDrop: (e: DragEvent) => {
      const id = e.dataTransfer.getData(DRAG_ITEM)
      setOver(undefined)
      setDragging(false)
      if (!id) return
      e.preventDefault()
      p.onMoveItem(id, folder)
      if (folder) toggle(folder, true)
    },
  })

  const itemRow = (it: TreeItem, depth: number) => (
    <li
      key={`i-${it.id}`}
      className={`tree-row tree-item${it.selected ? ' selected' : ''}`}
      tabIndex={-1}
      data-testid={`${p.testid}-item`}
      style={{ paddingLeft: base + depth * 14 + 8 }}
      draggable={p.canWrite || !!p.dragLinkOf}
      onDragStart={(e) => {
        if (p.canWrite) {
          e.dataTransfer.setData(DRAG_ITEM, it.id)
          e.dataTransfer.effectAllowed = 'move'
        }
        const link = p.dragLinkOf?.(it.id)
        if (link) setDragLink(e, link)
        if (!p.canWrite) return
        // dragstart 안에서 화면을 바꾸면 Chromium이 끌기를 멈출 수 있어 다음 차례에 맨 위 자리를 보인다
        setTimeout(() => setDragging(true), 0)
      }}
      onDragEnd={() => (setDragging(false), setOver(undefined))}
      onClick={() => p.onOpenItem(it.id)}
      onDoubleClick={() => p.onKeepItem?.(it.id)}
    >
      {p.itemIcon && <Icon name={p.itemIcon} />}
      <span className="tree-text">
        <span className="tree-title">{it.title}</span>
        {it.sub && <span className="tree-sub">{it.sub}</span>}
      </span>
      {p.onPin && (
        <span className={`tree-pin${it.pinned ? ' on' : ''}`} onClick={(e) => e.stopPropagation()}>
          <IconButton icon="pin" label={it.pinned ? t('Unpin') : t('Pin to top')} data-testid={`${p.testid}-pin`} aria-pressed={!!it.pinned} onClick={() => p.onPin!(it.id, !it.pinned)} />
        </span>
      )}
    </li>
  )
  const level = (folder: string, depth: number): ReactNode[] => {
    const rows: ReactNode[] = []
    for (const f of kids.get(folder) ?? []) {
      const isOpen = open.has(f.id)
      const n = countOf(f.id)
      if (edit?.kind === 'rename' && edit.id === f.id) {
        rows.push(input(depth, `r-${f.id}`))
      } else
        rows.push(
          <li
            key={`f-${f.id}`}
            className={`tree-row tree-folder${f.root ? ' tree-root-folder' : ''}${over === f.id ? ' drop' : ''}${p.selectedFolder === f.id ? ' selected' : ''}`}
            title={f.root?.path}
            tabIndex={-1}
            data-testid={`${p.testid}-folder`}
            data-name={f.name}
            style={{ paddingLeft: base + depth * 14 + 8 }}
            onClick={() => {
              // 고를 수 있는 트리에서는 고른 폴더를 다시 누를 때만 접는다(꺾쇠는 언제나 접고 편다)
              if (!p.onSelectFolder || p.selectedFolder === f.id || !isOpen) toggle(f.id)
              p.onSelectFolder?.(f.id)
            }}
            {...dropOn(f.id)}
          >
            <span
              className={`tree-caret${isOpen ? ' open' : ''}`}
              data-testid={`${p.testid}-caret`}
              onClick={(e) => {
                e.stopPropagation()
                toggle(f.id)
              }}
            >
              <Icon name="chevronDown" />
            </span>
            <Icon name={f.root ? 'layers' : isOpen ? 'folderOpen' : 'files'} />
            <span className="tree-text">
              <span className="tree-title">{f.name}</span>
            </span>
            {n > 0 && <span className="tree-count faint">{n}</span>}
            {p.canWrite && (
              <span className="tree-actions" onClick={(e) => e.stopPropagation()}>
                {p.onNewItem && <IconButton icon="noteAdd" label={t('New note in this folder')} data-testid={`${p.testid}-folder-note`} onClick={() => (toggle(f.id, true), p.onNewItem!(f.id))} />}
                {depth + 1 < p.maxDepth && (
                  <IconButton icon="folderPlus" label={t('New folder inside')} data-testid={`${p.testid}-folder-sub`} onClick={() => (toggle(f.id, true), setText(''), setEdit({ kind: 'new', parent: f.id }))} />
                )}
                {f.root ? (
                  <>
                    {p.onRevealRoot && <IconButton icon="external" label={t('Open folder')} data-testid={`${p.testid}-root-open`} onClick={() => p.onRevealRoot!(f)} />}
                    {p.onRemoveRoot && !f.root.primary && <IconButton icon="close" label={t('Remove from list')} data-testid={`${p.testid}-root-remove`} onClick={() => p.onRemoveRoot!(f)} />}
                  </>
                ) : (
                  <>
                    <IconButton icon="edit" label={t('Rename folder')} data-testid={`${p.testid}-folder-rename`} onClick={() => (setText(f.name), setEdit({ kind: 'rename', id: f.id }))} />
                    <IconButton icon="trash" className="danger" label={t('Delete folder')} data-testid={`${p.testid}-folder-delete`} onClick={() => p.onDeleteFolder(f)} />
                  </>
                )}
              </span>
            )}
          </li>,
        )
      if (isOpen) rows.push(...level(f.id, depth + 1))
    }
    if (edit?.kind === 'new' && (edit.parent ?? '') === folder) rows.push(input(depth, `n-${folder}`))
    const list = inside.get(folder) ?? []
    const cut = p.limit !== undefined && !more.has(folder) && list.length > p.limit ? p.limit : list.length
    for (const it of list.slice(0, cut)) rows.push(itemRow(it, depth))
    if (cut < list.length)
      rows.push(
        <li
          key={`m-${folder}`}
          className="tree-row tree-more faint"
          data-testid={`${p.testid}-more`}
          style={{ paddingLeft: base + depth * 14 + 8 }}
          onClick={() => (p.onShowAll ? p.onShowAll(folder || undefined) : setMore((s) => new Set(s).add(folder)))}
        >
          {t('Show all ({count})', { count: list.length })}
        </li>,
      )
    return rows
  }

  const rows = level('', 0)
  return (
    <>
      {dragging && p.canWrite && !p.rootParent && (
        <li key="root-drop" className={`tree-row tree-root faint${over === '' ? ' drop' : ''}`} data-testid={`${p.testid}-root`} style={{ paddingLeft: base + 8 }} {...dropOn(undefined)}>
          {t('Move to top level')}
        </li>
      )}
      {rows}
      {rows.length === 0 && p.empty}
    </>
  )
}

