// 폰의 노트 탭: 내 노트(찾기, 최근 고친 순)와 워크스페이스의 공유 노트를 읽는다(고치기는 PC에서)
import { useCallback, useEffect, useState } from 'react'
import { t } from '../shared/i18n'
import type { Ws } from './Chat'
import { Md } from './md'
import { ago, Head, useApp } from './ui'

type NoteRow = { id: string; title: string; folder?: string; mtime?: number; edited?: number; snippet?: string }
type NoteBody = { id: string; title: string; folder?: string; path?: string; content: string; cut: boolean }
/** 열 노트: 내 노트(mine) 또는 워크스페이스 ID */
export type NoteTarget = { from: string; id: string; n: number }

const FROM_KEY = 'krillspace-mobile-notes'

export function NotesTab({ target, workspaces }: { target?: NoteTarget; workspaces: Ws[] }) {
  const { client, state, fail } = useApp()
  const [from, setFrom] = useState(() => localStorage.getItem(FROM_KEY) ?? 'mine')
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<NoteRow[]>([])
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    if (!target) return
    setFrom(target.from)
    setOpen(target.id)
  }, [target])
  const q = query.trim()
  const load = useCallback(() => {
    if (from === 'mine') void client.call<NoteRow[]>({ m: 'notes', ...(q ? { query: q } : {}) }).then(setRows, fail)
    else if (workspaces.some((w) => w.id === from && w.active)) void client.call<NoteRow[]>({ m: 'wsnotes', ws: from }).then(setRows, fail)
    else setRows([])
  }, [client, from, q, workspaces, fail])
  useEffect(() => {
    localStorage.setItem(FROM_KEY, from)
    if (state !== 'ready') return
    // 찾는 글은 치는 동안 기다렸다가 찾는다
    const timer = setTimeout(load, q ? 300 : 0)
    return () => clearTimeout(timer)
  }, [from, state, load, q])
  useEffect(
    () =>
      client.onEvent((e) => {
        if (e.ev === 'note.changed' && from === 'mine' && open === null) load()
      }),
    [client, from, open, load],
  )
  if (open) return <NoteView key={`${from}/${open}`} from={from} id={open} onBack={() => setOpen(null)} onOpen={setOpen} />
  const shown = from === 'mine' || !q ? rows : rows.filter((r) => r.title.toLowerCase().includes(q.toLowerCase()))
  return (
    <>
      <Head>
        <select className="m-project" value={from} aria-label={t('Notes')} onChange={(e) => (setFrom(e.target.value), setQuery(''))}>
          <option value="mine">{t('My notes')}</option>
          {workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {t('Shared notes: {name}', { name: w.name })}
            </option>
          ))}
        </select>
      </Head>
      <main className="m-list" data-testid="m-notes">
        <div className="m-search">
          <input type="search" value={query} placeholder={from === 'mine' ? t('Search notes') : t('Filter by title')} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {shown.length === 0 && <p className="m-faint m-pad">{q ? t('No matching notes.') : t('No notes yet.')}</p>}
        <ul>
          {shown.map((r) => (
            <li key={r.id}>
              <button className="m-note-row" onClick={() => setOpen(r.id)} data-testid="m-note-row">
                <span className="m-row-title">{r.title}</span>
                <span className="m-faint">{ago(r.mtime ?? r.edited ?? 0)}</span>
                {(r.snippet || r.folder) && <span className="m-note-sub m-faint">{r.snippet || r.folder}</span>}
              </button>
            </li>
          ))}
        </ul>
      </main>
    </>
  )
}

function NoteView({ from, id, onBack, onOpen }: { from: string; id: string; onBack(): void; onOpen(id: string): void }) {
  const { client, state, fail, go } = useApp()
  const [doc, setDoc] = useState<NoteBody | null>(null)
  const load = useCallback(() => void client.call<NoteBody>(from === 'mine' ? { m: 'note', id } : { m: 'wsnote', ws: from, note: id }).then(setDoc, fail), [client, from, id, fail])
  // 다시 붙으면(폰에서 앱으로 돌아오면) 새로 읽는다
  useEffect(() => {
    if (state === 'ready') load()
  }, [state, load])
  useEffect(
    () =>
      client.onEvent((e) => {
        if (e.ev === 'note.changed' && from === 'mine' && (e.data as { id?: string }).id === id) load()
      }),
    [client, from, id, load],
  )
  // 노트 안의 링크: 앱 링크는 그 화면으로, 다른 노트로 가는 상대 경로(…​.md)는 그 노트로
  const link = (href: string) => {
    if (go(href)) return
    if (from === 'mine' && doc?.path)
      void client.call<{ id: string } | null>({ m: 'noteLink', from: doc.path, href }).then((r) => (r ? onOpen(r.id) : fail(new Error(t('This link opens only on the PC.')))), fail)
    else fail(new Error(t('This link opens only on the PC.')))
  }
  return (
    <>
      <Head back={onBack} title={doc?.title ?? ''} />
      <main className="m-conv m-note" data-testid="m-note">
        {doc && (
          <>
            {doc.folder && <p className="m-faint">{doc.folder}</p>}
            <Md text={doc.content} onLink={link} />
            {doc.cut && <p className="m-faint">{t('This note is long; open it on the PC to read the rest.')}</p>}
          </>
        )}
      </main>
    </>
  )
}
