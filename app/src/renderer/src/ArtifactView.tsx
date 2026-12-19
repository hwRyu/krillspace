// 아티팩트 보기(작업 탭 옆 칸, 오른쪽 미리보기 칸)와 모아 보기(작업 탭의 아티팩트 화면).
// 판을 앞뒤로 넘겨 보고, 앞의 판으로 되돌리고, 파일·노트로 저장한다. 고치는 것은 대화에서 말로 한다.
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AiConfigView, ArtifactDoc, ArtifactInfo, ArtifactKind } from '../../shared/api'
import { ArtifactFrame, artifactKindName } from '../../shared/ArtifactFrame'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { Editor } from './Editor'
import { Icon, IconButton } from './Icon'

const FRAME_URL = 'krillspace-viewer://app/artifact.html'
export const ARTIFACT_LINK = /^krillspace:\/\/artifact\/([0-9a-f]{12})$/

export const ARTIFACT_ICON: Record<ArtifactKind, string> = { html: 'globe', markdown: 'notes', mermaid: 'layers', svg: 'image', code: 'code' }

export interface ArtifactViewProps {
  id: string
  onOpenLink(link: string): void
  /** 마크다운 글을 노트로 저장한다 */
  onSaveNote(title: string, text: string): void
  onError(e: unknown): void
  onEsc?(): void
  onRemoved?(): void
}

export function ArtifactView({ id, onOpenLink, onSaveNote, onError, onEsc, onRemoved }: ArtifactViewProps) {
  const [doc, setDoc] = useState<ArtifactDoc | null>(null)
  const [gone, setGone] = useState('')
  /** 보고 있는 판(없으면 늘 가장 새 판) */
  const [at, setAt] = useState<number>()
  const [source, setSource] = useState(false)
  /** 고치는 중인 이름 */
  const [name, setName] = useState<string | null>(null)
  const load = useCallback(() => {
    cmd('artifact.read', { id, ...(at ? { version: at } : {}) }).then(
      (d) => (setDoc(d), setGone('')),
      (e: unknown) => setGone((e as { user?: string })?.user ?? t('Something went wrong.')),
    )
  }, [id, at])
  useEffect(load, [load])
  useEffect(
    () =>
      bridge.onEvent((e) => {
        if (e.name !== 'artifact.changed' || e.id !== id) return
        // 새 판이 오면 새 판으로 간다
        if (at) setAt(undefined)
        else load()
      }),
    [id, at, load],
  )
  if (gone) return <p className="faint work-show-empty" data-testid="artifact-gone">{gone}</p>
  if (!doc) return <p className="faint work-show-empty">{t('Loading…')}</p>
  const last = doc.versions.at(-1)!.n
  const i = doc.versions.findIndex((v) => v.n === doc.version)
  const step = (d: number) => {
    const v = doc.versions[i + d]
    if (v) setAt(v.n === last ? undefined : v.n)
  }
  const rename = () => {
    const to = name?.trim()
    setName(null)
    if (to && to !== doc.title) void cmd('artifact.rename', { id, title: to }).catch(onError)
  }
  const raw = source || doc.kind === 'code'
  return (
    <div className="artifact" data-testid="artifact" data-kind={doc.kind} data-version={doc.version}>
      {name === null ? (
        <div className="artifact-title">
          <strong data-testid="artifact-title">{doc.title}</strong>
          <IconButton icon="edit" label={t('Rename')} data-testid="artifact-rename" onClick={() => setName(doc.title)} />
        </div>
      ) : (
        <input
          className="artifact-title-input"
          autoFocus
          value={name}
          maxLength={120}
          aria-label={t('Rename')}
          data-testid="artifact-title-input"
          onChange={(e) => setName(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') rename()
            if (e.key === 'Escape') (e.preventDefault(), setName(null))
          }}
        />
      )}
      <div className="artifact-bar">
        <span className="faint artifact-kind">
          <Icon name={ARTIFACT_ICON[doc.kind]} /> {doc.lang || artifactKindName(doc.kind)}
        </span>
        {doc.versions.length > 1 && (
          <span className="artifact-versions">
            <button className="icon-btn" aria-label={t('Earlier version')} data-tip={t('Earlier version')} data-testid="artifact-prev" disabled={i <= 0} onClick={() => step(-1)}>
              ‹
            </button>
            <span className="faint" data-testid="artifact-version" title={new Date(doc.versions[i].at).toLocaleString()}>
              {doc.version} / {last}
            </span>
            <button className="icon-btn" aria-label={t('Later version')} data-tip={t('Later version')} data-testid="artifact-next" disabled={doc.version === last} onClick={() => step(1)}>
              ›
            </button>
          </span>
        )}
        {doc.version !== last && <IconButton icon="reset" label={t('Go back to this version')} data-testid="artifact-restore" onClick={() => void cmd('artifact.restore', { id, version: doc.version }).then(() => setAt(undefined), onError)} />}
        <span className="spacer" />
        {doc.kind !== 'code' && <IconButton icon="code" className={source ? 'on' : ''} aria-pressed={source} label={source ? t('Back to the preview') : t('Show the source')} data-testid="artifact-source" onClick={() => setSource((v) => !v)} />}
        <IconButton icon="copy" label={t('Copy the source')} data-testid="artifact-copy" onClick={() => void navigator.clipboard.writeText(doc.content)} />
        <IconButton icon="download" label={t('Save as a file')} data-testid="artifact-save" onClick={() => void cmd('artifact.save', { id, version: doc.version }).catch(onError)} />
        {(doc.kind === 'markdown' || doc.kind === 'mermaid') && (
          <IconButton icon="noteAdd" label={t('Save as a note')} data-testid="artifact-note" onClick={() => onSaveNote(doc.title, doc.kind === 'mermaid' ? `\`\`\`mermaid\n${doc.content}\n\`\`\`\n` : doc.content)} />
        )}
        <IconButton
          icon="trash"
          label={t('Delete')}
          data-testid="artifact-remove"
          onClick={() => {
            if (window.confirm(t('Delete "{name}" and all its versions?', { name: doc.title }))) void cmd('artifact.remove', { id }).then(onRemoved, onError)
          }}
        />
      </div>
      <div className="artifact-body">
        {raw ? (
          <pre className="artifact-source" data-testid="artifact-text">{doc.content}</pre>
        ) : doc.kind === 'markdown' ? (
          <div className="show-panel-md" data-testid="artifact-markdown">
            <Editor key={`${doc.id}:${doc.version}`} initialText={doc.content} preview readOnly onLocalEdit={() => {}} onOpenLink={onOpenLink} />
          </div>
        ) : (
          <ArtifactFrame src={FRAME_URL} kind={doc.kind} content={doc.content} title={doc.title} onEsc={onEsc} />
        )}
      </div>
    </div>
  )
}

/** 모든 아티팩트(최근에 고친 것이 앞). 바뀌면 다시 읽는다 */
export function useArtifacts(onError: (e: unknown) => void): ArtifactInfo[] {
  const [list, setList] = useState<ArtifactInfo[]>([])
  useEffect(() => {
    const load = () => void cmd('artifact.list', {}).then(setList, onError)
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'artifact.changed') load()
    })
  }, [onError])
  return list
}

/** 대화의 차례 아래: 그 차례에 만들거나 고친 아티팩트 */
export function TurnArtifacts({ run, items, onOpenLink }: { run: string; items: ArtifactInfo[]; onOpenLink(link: string): void }) {
  const mine = items.flatMap((x) => {
    const v = x.versions.filter((i) => i.run === run).at(-1)
    return v ? [{ x, n: v.n }] : []
  })
  if (!mine.length) return null
  return (
    <div className="turn-artifacts" data-testid="turn-artifacts">
      {mine.map(({ x, n }) => (
        <button key={x.id} data-testid="turn-artifact" onClick={() => onOpenLink(`krillspace://artifact/${x.id}`)}>
          <Icon name={ARTIFACT_ICON[x.kind]} />
          <span className="artifact-name">{x.title}</span>
          <span className="faint">
            {artifactKindName(x.kind)}
            {n > 1 ? ` · ${t('Version {n}', { n })}` : ''}
          </span>
        </button>
      ))}
    </div>
  )
}

/** 모아 보기: 이 업무의 것 또는 모든 업무의 것을 제목으로 찾는다 */
export function ArtifactGallery({ items, project, projects, onOpen, onOpenThread, onError }: { items: ArtifactInfo[]; project: string; projects: AiConfigView['projects']; onOpen(link: string): void; onOpenThread(project: string, id: string): void; onError(e: unknown): void }) {
  const [all, setAll] = useState(false)
  const [query, setQuery] = useState('')
  const [threads, setThreads] = useState<Set<string>>(new Set())
  // 만든 대화가 아직 있는 것만 대화로 갈 수 있다
  useEffect(() => void cmd('agent.threads', {}).then((l) => setThreads(new Set(l.map((x) => x.id))), onError), [items, onError])
  const q = query.trim().toLowerCase()
  const shown = useMemo(() => items.filter((x) => (all || x.project === project) && (!q || x.title.toLowerCase().includes(q))), [items, all, project, q])
  const nameOf = (id: string) => (id === 'default' ? t('Default project') : (projects.find((p) => p.id === id)?.name ?? t('Deleted project')))
  return (
    <div className="artifact-gallery" data-testid="artifact-gallery">
      <div className="artifact-gallery-head">
        <input type="search" value={query} placeholder={t('Search artifacts')} aria-label={t('Search artifacts')} data-testid="artifact-search" onChange={(e) => setQuery(e.target.value)} />
        <label>
          <input type="checkbox" checked={all} data-testid="artifact-all" onChange={(e) => setAll(e.target.checked)} /> {t('All projects')}
        </label>
      </div>
      {shown.length === 0 ? (
        <p className="faint work-empty" data-testid="artifact-empty">
          {q ? t('Nothing with that name.') : t('Web pages, documents, diagrams and code the AI makes are collected here. Try asking "Make a dashboard page for this month\'s schedule."')}
        </p>
      ) : (
        <ul>
          {shown.map((x) => {
            const v = x.versions.at(-1)!
            return (
              <li key={x.id} className="artifact-card">
                <button className="artifact-open" data-testid="artifact-card" onClick={() => onOpen(`krillspace://artifact/${x.id}`)}>
                  <Icon name={ARTIFACT_ICON[x.kind]} />
                  <span className="artifact-name" title={x.title}>{x.title}</span>
                  <span className="faint">
                    {[artifactKindName(x.kind), ...(v.n > 1 ? [t('Version {n}', { n: v.n })] : []), ...(all ? [nameOf(x.project)] : []), new Date(v.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })].join(' · ')}
                  </span>
                </button>
                {x.thread && threads.has(x.thread) && <IconButton icon="chat" label={t('Open the conversation that made it')} data-testid="artifact-thread" onClick={() => onOpenThread(x.project, x.thread!)} />}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
