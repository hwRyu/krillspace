// 작업 탭 대화의 AI가 보여 달라고 한 것(ui.show): 작업 탭 오른쪽 칸에 탭으로 쌓는다(화면을 옮기지 않는다).
// 노트·파일은 그 자리에서 읽어 보이고, "그 화면에서 열기"를 눌렀을 때만 그 탭으로 간다. 마크다운 글은 노트로 저장할 수 있다.
import { useEffect, useState } from 'react'
import { t } from '../../shared/i18n'
import { cmd } from './api'
import { ARTIFACT_LINK, ArtifactView } from './ArtifactView'
import { Editor } from './Editor'
import { FileView } from './FileView'
import { IconButton } from './Icon'
import { FullButton, useFullView } from './fullview'
import { showInFiles, showInNotes } from './showIn'

export type WorkShow = ({ kind: 'file'; title: string; link: string } | { kind: 'link'; title: string; link: string } | { kind: 'markdown'; title: string; text: string }) & { id: string }

/** 쌓아 두는 수 */
export const MAX_WORK_SHOWS = 8

/** 새 것을 앞에 더한다. 같은 링크나 같은 글은 하나만(앞으로 옮김) */
export function addWorkShow(list: WorkShow[], item: WorkShow): WorkShow[] {
  const same = (x: WorkShow) => (item.kind === 'markdown' ? x.kind === 'markdown' && x.text === item.text : x.kind !== 'markdown' && x.link === item.link)
  // 이름 없이 다시 연 것(글 속의 링크를 누름)은 알고 있던 이름을 그대로 쓴다
  const known = item.title ? '' : (list.find(same)?.title ?? '')
  return [known ? { ...item, title: known } : item, ...list.filter((x) => !same(x))].slice(0, MAX_WORK_SHOWS)
}

const NOTE = /^krillspace:\/\/note\/([A-Za-z0-9~_.-]{1,200})$/
const FILE = /^krillspace:\/\/file\/([A-Za-z0-9~_.-]{1,200})$/

/** 탭 이름: 준 제목, 없으면 종류 */
function nameOf(x: WorkShow, noteTitle?: string): string {
  if (x.title) return x.title
  if (x.kind === 'markdown') return t('From the AI')
  if (noteTitle) return noteTitle
  if (x.kind === 'file' || FILE.test(x.link)) return t('File from the AI')
  if (NOTE.test(x.link)) return t('Note')
  if (ARTIFACT_LINK.test(x.link)) return t('Artifact')
  return t('Link')
}

/** 노트 링크: 노트를 읽어 미리보기로 보인다(고치기는 노트 탭에서) */
function NoteView({ id, onOpenLink }: { id: string; onOpenLink(link: string): void }) {
  const [doc, setDoc] = useState<{ title: string; content: string } | null>(null)
  const [failed, setFailed] = useState('')
  useEffect(() => {
    let live = true
    cmd('note.read', { id }).then(
      (d) => {
        if (!live) return
        setDoc({ title: d.meta.title, content: d.content })
      },
      (e: unknown) => live && setFailed((e as { user?: string; message?: string })?.user ?? (e as Error)?.message ?? t('Something went wrong.')),
    )
    return () => {
      live = false
    }
  }, [id])
  if (failed) return <p className="faint work-show-empty">{failed}</p>
  if (!doc) return <p className="faint work-show-empty">{t('Loading…')}</p>
  return (
    <div className="show-panel-md" data-testid="work-show-note">
      <Editor key={`${id}:${doc.content.length}`} initialText={doc.content} preview readOnly onLocalEdit={() => {}} onOpenLink={onOpenLink} />
    </div>
  )
}

export function WorkShows({ items, onClose, onOpenLink, onSaveNote, onError, flash }: { items: WorkShow[]; onClose(id: string): void; onOpenLink(link: string): void; onSaveNote(title: string, text: string): void; onError(e: unknown): void; flash(text: string): void }) {
  const [sel, setSel] = useState(items[0]?.id)
  // 새로 온 것은 바로 보인다
  const first = items[0]?.id
  useEffect(() => setSel(first), [first])
  const [titles, setTitles] = useState<Record<string, string>>({})
  const full = useFullView()
  // 탭의 오른쪽 클릭 메뉴(닫기, 다른 탭 닫기, 오른쪽 탭 닫기, 모두 닫기). 밖을 누르거나 창을 떠나면 닫힌다
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
    }
  }, [menu])
  const closeMany = (ids: string[]) => {
    setMenu(null)
    for (const id of ids) onClose(id)
  }
  // 제목 없이 온 링크(노트·파일 등)는 탭 이름으로 쓸 제목을 읽어 둔다
  useEffect(() => {
    let live = true
    for (const x of items) {
      if (x.kind === 'markdown' || x.title || titles[x.id] !== undefined) continue
      cmd('link.resolve', { link: x.link }).then(
        (r) => live && setTitles((all) => ({ ...all, [x.id]: r.exists ? r.title : '' })),
        () => live && setTitles((all) => ({ ...all, [x.id]: '' })),
      )
    }
    return () => {
      live = false
    }
    // titles를 넣으면 읽은 뒤 다시 돈다(새로 온 것만 보면 된다)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items])
  const cur = items.find((x) => x.id === sel) ?? items[0]
  if (!cur) return <p className="faint work-show-empty">{t('Nothing yet. Files and tables the AI opens in the conversation appear here.')}</p>
  const link = cur.kind === 'markdown' ? undefined : cur.link
  const fileId = link ? FILE.exec(link)?.[1] : undefined
  const noteId = link ? NOTE.exec(link)?.[1] : undefined
  const artifactId = link ? ARTIFACT_LINK.exec(link)?.[1] : undefined
  return (
    <div className={`work-shows${full.cls}`} data-testid="work-shows">
      <div className="work-show-tabs" role="tablist" aria-label={t('Preview')}>
        {items.map((x) => (
          <span
            key={x.id}
            className={`work-show-tab${x.id === cur.id ? ' on' : ''}`}
            onContextMenu={(e) => {
              e.preventDefault()
              // 미리보기는 창 오른쪽에 있어 메뉴가 창 밖으로 나가지 않게 왼쪽으로 당긴다
              setMenu({ id: x.id, x: Math.max(4, Math.min(e.clientX, window.innerWidth - 200)), y: e.clientY })
            }}
            onMouseDown={(e) => {
              // 가운데 단추로 닫는다(노트 탭과 같다)
              if (e.button === 1) (e.preventDefault(), onClose(x.id))
            }}
          >
            <button role="tab" aria-selected={x.id === cur.id} data-testid="work-show-tab" title={nameOf(x, titles[x.id])} onClick={() => setSel(x.id)}>
              {nameOf(x, titles[x.id])}
            </button>
            <IconButton icon="close" label={t('Close')} data-testid="work-show-tab-close" onClick={() => onClose(x.id)} />
          </span>
        ))}
      </div>
      {menu && (
        <div className="channel-menu" role="menu" data-testid="work-show-tab-menu" style={{ left: menu.x, top: menu.y }} onMouseDown={(e) => e.stopPropagation()}>
          <button role="menuitem" data-testid="work-show-close-this" onClick={() => closeMany([menu.id])}>
            {t('Close tab')}
          </button>
          <button role="menuitem" data-testid="work-show-close-others" disabled={items.length < 2} onClick={() => closeMany(items.filter((x) => x.id !== menu.id).map((x) => x.id))}>
            {t('Close other tabs')}
          </button>
          <button role="menuitem" data-testid="work-show-close-right" disabled={items.at(-1)?.id === menu.id} onClick={() => closeMany(items.slice(items.findIndex((x) => x.id === menu.id) + 1).map((x) => x.id))}>
            {t('Close tabs to the right')}
          </button>
          <button role="menuitem" data-testid="work-show-close-all" onClick={() => closeMany(items.map((x) => x.id))}>
            {t('Close all tabs')}
          </button>
        </div>
      )}
      <div className="work-show-actions">
        <span className="faint work-show-kind">{cur.kind === 'markdown' ? t('Text') : noteId ? t('Note') : fileId ? t('File') : artifactId ? t('Artifact') : t('Link')}</span>
        <span className="spacer" />
        <FullButton full={full.full} onToggle={full.toggle} testid="work-show-full" />
        {noteId ? (
          <>
            <IconButton icon="notes" label={t('Show in the Notes tab')} data-testid="work-show-in-notes" onClick={() => (full.exit(), showInNotes(noteId))} />
            <IconButton icon="files" label={t('Show in the Files tab')} data-testid="work-show-in-files" onClick={() => (full.exit(), showInFiles({ note: noteId }))} />
          </>
        ) : fileId || artifactId ? null : link ? (
          <IconButton icon="external" label={t('Open in its tab')} data-testid="work-show-open" onClick={() => onOpenLink(link)} />
        ) : (
          <IconButton icon="notes" label={t('Save as a note')} data-testid="work-show-save" onClick={() => cur.kind === 'markdown' && onSaveNote(cur.title || t('From the AI'), cur.text)} />
        )}
      </div>
      <div className="work-show-body" data-testid="work-show-body" data-kind={artifactId ? 'artifact' : cur.kind}>
        {cur.kind === 'markdown' ? (
          <div className="show-panel-md" data-testid="work-show-markdown">
            <Editor key={cur.id} initialText={cur.text} preview readOnly onLocalEdit={() => {}} onOpenLink={onOpenLink} />
          </div>
        ) : fileId ? (
          <FileView key={fileId} id={fileId} inFiles onOpenLink={onOpenLink} onError={onError} flash={flash} />
        ) : noteId ? (
          <NoteView key={noteId} id={noteId} onOpenLink={onOpenLink} />
        ) : artifactId ? (
          <ArtifactView key={artifactId} id={artifactId} onOpenLink={onOpenLink} onSaveNote={onSaveNote} onError={onError} onEsc={full.exit} onRemoved={() => (full.exit(), onClose(cur.id))} />
        ) : (
          // 채널·메시지·일정 등은 여기서 그리지 않는다: 그 화면에서 연다
          <div className="work-show-link">
            <p>{t('This opens in another tab.')}</p>
            <button className="primary" data-testid="work-show-go" onClick={() => onOpenLink(cur.link)}>
              {t('Open in its tab')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
