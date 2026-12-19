// 폰의 아티팩트: 모아 보기(이 업무/모두, 찾기)와 전체 화면 보기(판 넘기기, 원문, 저장). 고치는 것은 대화에서 말로 한다.
// 웹 페이지·그림·순서도는 PC 앱과 같은 격리 프레임(viewer/artifact.html)에서 돈다.
import { useCallback, useEffect, useState } from 'react'
import type { ArtifactDoc, ArtifactInfo } from '../shared/api'
import { ArtifactFrame, artifactKindName } from '../shared/ArtifactFrame'
import { t } from '../shared/i18n'
import { Md } from './md'
import { ago, Head, Icon, saveToPhone, useApp } from './ui'

/** 아티팩트 목록. 바뀌면 다시 읽는다 */
export function useArtifacts(project?: string, thread?: string): ArtifactInfo[] {
  const { client, state, fail } = useApp()
  const [list, setList] = useState<ArtifactInfo[]>([])
  const load = useCallback(() => void client.call<ArtifactInfo[]>({ m: 'artifacts', ...(project ? { project } : {}), ...(thread ? { thread } : {}) }).then(setList, fail), [client, project, thread, fail])
  useEffect(() => {
    if (state === 'ready') load()
  }, [state, load])
  useEffect(() => client.onEvent((e) => e.ev === 'artifact.changed' && load()), [client, load])
  return list
}

export const artifactLink = (id: string) => `krillspace://artifact/${id}`

export function ArtifactList({ project, onBack }: { project: string; onBack(): void }) {
  const { go } = useApp()
  const [all, setAll] = useState(false)
  const [query, setQuery] = useState('')
  const list = useArtifacts(all ? undefined : project)
  const q = query.trim().toLowerCase()
  const shown = q ? list.filter((x) => x.title.toLowerCase().includes(q)) : list
  return (
    <>
      <Head back={onBack} title={t('Artifacts')} />
      <div className="m-search m-artifact-search">
        <input type="search" value={query} placeholder={t('Search artifacts')} aria-label={t('Search artifacts')} onChange={(e) => setQuery(e.target.value)} />
        <label>
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> {t('All projects')}
        </label>
      </div>
      <main className="m-list" data-testid="m-artifacts">
        {shown.length === 0 && <p className="m-faint m-pad">{q ? t('Nothing with that name.') : t('Web pages, documents, diagrams and code the AI makes are collected here.')}</p>}
        <ul>
          {shown.map((x) => {
            const v = x.versions.at(-1)!
            return (
              <li key={x.id}>
                <button onClick={() => go(artifactLink(x.id))}>
                  <Icon name="artifact" size={20} />
                  <span className="m-row-title">{x.title}</span>
                  <span className="m-faint">
                    {artifactKindName(x.kind)} · {ago(v.at)}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </main>
    </>
  )
}

/** 대화의 차례 아래: 그 차례에 만들거나 고친 아티팩트 */
export function TurnArtifacts({ run, items }: { run: string; items: ArtifactInfo[] }) {
  const { go } = useApp()
  const mine = items.filter((x) => x.versions.some((v) => v.run === run))
  if (!mine.length) return null
  return (
    <div className="m-artifacts" data-testid="m-turn-artifacts">
      {mine.map((x) => (
        <button key={x.id} onClick={() => go(artifactLink(x.id))}>
          <Icon name="artifact" size={20} />
          <span className="m-row-title">{x.title}</span>
          <span className="m-faint">{artifactKindName(x.kind)}</span>
        </button>
      ))}
    </div>
  )
}

/** 아티팩트 하나를 전체 화면으로 */
export function ArtifactPage({ id, onClose }: { id: string; onClose(): void }) {
  const { client, state } = useApp()
  const [doc, setDoc] = useState<ArtifactDoc | null>(null)
  const [error, setError] = useState('')
  const [at, setAt] = useState<number>()
  const [source, setSource] = useState(false)
  const [hint, setHint] = useState('')
  const load = useCallback(
    () => void client.call<ArtifactDoc>({ m: 'artifact', id, ...(at ? { version: at } : {}) }).then((d) => (setDoc(d), setError('')), (e: unknown) => e instanceof Error && e.message !== 'offline' && setError(e.message)),
    [client, id, at],
  )
  useEffect(() => {
    if (state === 'ready') load()
  }, [state, load])
  useEffect(
    () =>
      client.onEvent((e) => {
        if (e.ev !== 'artifact.changed' || (e.data as { id?: string }).id !== id) return
        // 새 판이 오면 새 판으로 간다
        if (at) setAt(undefined)
        else load()
      }),
    [client, id, at, load],
  )
  const last = doc?.versions.at(-1)?.n
  const i = doc ? doc.versions.findIndex((v) => v.n === doc.version) : -1
  const step = (d: number) => {
    const v = doc?.versions[i + d]
    if (v) setAt(v.n === last ? undefined : v.n)
  }
  const save = async () => {
    if (!doc) return
    setHint('')
    const ext = { html: 'html', markdown: 'md', mermaid: 'mmd', svg: 'svg', code: 'txt' }[doc.kind]
    const name = doc.title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'artifact'
    if (!(await saveToPhone(new File([doc.content], `${name}.${ext}`, { type: doc.kind === 'html' ? 'text/html' : doc.kind === 'svg' ? 'image/svg+xml' : 'text/plain' })))) setHint(t('Downloaded. Press Save once more.'))
  }
  return (
    <div className="m-artifact" data-testid="m-artifact" data-kind={doc?.kind} data-version={doc?.version}>
      <Head
        back={onClose}
        title={doc?.title ?? ''}
        end={
          doc && (
            <>
              {doc.kind !== 'code' && (
                <button className={`m-icon-btn${source ? ' on' : ''}`} aria-pressed={source} aria-label={source ? t('Back to the preview') : t('Show the source')} data-testid="m-artifact-source" onClick={() => setSource((v) => !v)}>
                  <Icon name="source" />
                </button>
              )}
              <button className="m-icon-btn" aria-label={t('Save')} onClick={() => void save()}>
                <Icon name="save" />
              </button>
            </>
          )
        }
      />
      {error && <p className="m-err m-pad">{error}</p>}
      {hint && <p className="m-faint m-pad">{hint}</p>}
      {doc && doc.versions.length > 1 && (
        <div className="m-versions">
          <button aria-label={t('Earlier version')} data-testid="m-artifact-prev" disabled={i <= 0} onClick={() => step(-1)}>
            ‹
          </button>
          <span>
            {doc.version} / {last} · {ago(doc.versions[i].at)}
          </span>
          <button aria-label={t('Later version')} disabled={doc.version === last} onClick={() => step(1)}>
            ›
          </button>
        </div>
      )}
      {doc &&
        (source || doc.kind === 'code' ? (
          <pre className="m-artifact-source">{doc.content}</pre>
        ) : doc.kind === 'markdown' ? (
          <div className="m-artifact-md">
            <Md text={doc.content} />
          </div>
        ) : (
          <ArtifactFrame src="viewer/artifact.html" kind={doc.kind} content={doc.content} title={doc.title} />
        ))}
    </div>
  )
}
