// 폰의 파일 탭: PC의 파일을 이름과 내용으로 찾아(찾는 곳은 PC의 파일 탭과 같다) 보고, 폰에 저장하거나 AI에게 맡긴다. 읽기만 한다.
// - 내용은 암호화 통로로 조각씩 받아 이 페이지의 메모리에만 둔다(blob).
// - PDF·Word·Excel·PowerPoint는 PC와 같은 문서 뷰어(viewer/)를 출처 없는 프레임에 띄우고 바이트를 건네 그린다. 그리지 못하면 글로 보인다.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { AgentAttachment } from '../shared/api'
import { getLang, t } from '../shared/i18n'
import { MOBILE_FILE_MAX, type MobileFileInfo, type MobileFileRow, type MobileFiles } from '../shared/mobileWire'
import type { MobileClient } from './client'
import { Md } from './md'
import { ago, Head, Icon, size, useApp } from './ui'

/** 열 파일(앱 링크를 눌렀을 때) */
export type FileTarget = { id: string; n: number }

/** 이보다 크면 누를 때만 받는다(폰의 데이터를 아낀다) */
const AUTO_MAX = 10 * 1024 * 1024
/** 뷰어가 이만큼 답이 없으면 글로 보인다 */
const VIEWER_MS = 40_000

export function FilesTab({ target, onGive }: { target?: FileTarget; onGive(a: AgentAttachment): void }) {
  const { client, state, fail } = useApp()
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<MobileFiles | null>(null)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    if (target) setOpen(target.id)
  }, [target])
  const q = query.trim()
  useEffect(() => {
    if (state !== 'ready') return
    let live = true
    // 찾는 글은 치는 동안 기다렸다가 찾는다
    const timer = setTimeout(
      () => {
        setBusy(true)
        client
          .call<MobileFiles>({ m: 'files', ...(q ? { query: q } : {}) })
          .then((r) => live && setFound(r), (e) => live && fail(e))
          .finally(() => live && setBusy(false))
      },
      q ? 400 : 0,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [client, state, q, fail])
  const none = found && !found.names.length && !found.texts.length
  return (
    <>
      {open && <FileView key={open} id={open} onBack={() => setOpen(null)} onGive={onGive} />}
      {/* 목록은 숨겨 둔다: 돌아오면 찾던 자리 그대로 */}
      <div className="m-tab" hidden={!!open}>
        <Head title={t('Files')} />
        <main className="m-list" data-testid="m-files">
          <div className="m-search">
            <input type="search" value={query} placeholder={t('Search names and contents')} autoCapitalize="none" autoCorrect="off" onChange={(e) => setQuery(e.target.value)} data-testid="m-file-search" />
          </div>
          {busy && !found && <p className="m-faint m-pad">{t('Searching…')}</p>}
          {none && !busy && <p className="m-faint m-pad">{q ? t('No matching files.') : t('No documents or photos changed in the last 30 days.')}</p>}
          <Rows title={q ? t('By name') : t('Recently changed documents and photos')} rows={found?.names ?? []} onOpen={setOpen} />
          <Rows title={t('Found inside')} rows={found?.texts ?? []} onOpen={setOpen} />
          {found?.indexing && <p className="m-faint m-pad">{t('Your PC is still reading file contents, so some results may be missing.')}</p>}
        </main>
      </div>
    </>
  )
}

function Rows({ title, rows, onOpen }: { title: string; rows: MobileFileRow[]; onOpen(id: string): void }) {
  if (!rows.length) return null
  return (
    <section>
      <h2 className="m-day">{title}</h2>
      <ul>
        {rows.map((f) => (
          <li key={f.id}>
            <button className="m-file-row" onClick={() => onOpen(f.id)} data-testid="m-file-row">
              <Thumb f={f} />
              <span className="m-file-text">
                <span className="m-file-name">{f.name}</span>
                <span className="m-note-sub m-faint">{f.snippet || f.dir}</span>
              </span>
              {f.mtime !== undefined && <span className="m-faint">{ago(f.mtime)}</span>}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

const isHeic = (name: string) => /\.(heic|heif)$/i.test(name)
const isImage = (f: { kind: string; name: string }) => f.kind === 'image' || isHeic(f.name)

/** 사진은 작은 그림, 나머지는 확장자 */
function Thumb({ f }: { f: MobileFileRow }) {
  const { client } = useApp()
  const [src, setSrc] = useState<string | null>(null)
  const image = isImage(f)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!image || !box.current) return
    let live = true
    // 보이는 줄의 그림만 받는다
    const seen = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return
      seen.disconnect()
      client.call<string | null>({ m: 'fileThumb', id: f.id }).then((r) => live && setSrc(r), () => undefined)
    })
    seen.observe(box.current)
    return () => {
      live = false
      seen.disconnect()
    }
  }, [client, f.id, image])
  const ext = /\.([a-z0-9]{1,4})$/i.exec(f.name)?.[1]
  return (
    <span className="m-file-thumb" ref={box}>
      {src ? <img src={src} alt="" /> : ext ? ext.toUpperCase() : <Icon name="file" size={18} />}
    </span>
  )
}

type Bytes = { blob?: Blob; done: number; loading: boolean; failed: boolean; load(): Promise<Blob | undefined> }

/** 파일을 조각으로 받는다. 끊기면 받은 데까지 두었다가 이어 받는다 */
function useBytes(client: MobileClient, f: MobileFileInfo | null, fail: (e: unknown) => void): Bytes {
  const [s, set] = useState<{ blob?: Blob; done: number; loading: boolean; failed: boolean }>({ done: 0, loading: false, failed: false })
  const got = useRef<{ parts: Uint8Array<ArrayBuffer>[]; at: number; total: number; mtime: number; blob?: Blob }>({ parts: [], at: 0, total: -1, mtime: 0 })
  const running = useRef<Promise<Blob | undefined>>(undefined)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => void (live.current = false)
  }, [])
  const load = useCallback(() => {
    if (!f) return Promise.resolve(undefined)
    if (got.current.blob) return Promise.resolve(got.current.blob)
    if (running.current) return running.current
    const run = async () => {
      const g = got.current
      set((x) => ({ ...x, loading: true, failed: false }))
      try {
        while (g.total < 0 || g.at < g.total) {
          const r = await client.call<{ data: string; total: number; mtime: number }>({ m: 'filePart', id: f.id, offset: g.at })
          if (!live.current) return undefined
          // 받는 사이 파일이 바뀌면 처음부터
          if (g.total >= 0 && (r.total !== g.total || r.mtime !== g.mtime)) {
            Object.assign(g, { parts: [], at: 0, total: -1 })
            continue
          }
          g.total = r.total
          g.mtime = r.mtime
          const part = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))
          if (!part.length && g.at < g.total) throw new Error(t("Couldn't read this file."))
          g.parts.push(part)
          g.at += part.length
          set((x) => ({ ...x, done: g.at }))
        }
        g.blob = new Blob(g.parts, { type: f.type ?? 'application/octet-stream' })
        g.parts = []
        set((x) => ({ ...x, blob: g.blob, loading: false }))
        return g.blob
      } catch (e) {
        if (live.current) {
          set((x) => ({ ...x, loading: false, failed: true }))
          fail(e)
        }
        return undefined
      } finally {
        running.current = undefined
      }
    }
    return (running.current = run())
  }, [client, f, fail])
  return { ...s, load }
}

function FileView({ id, onBack, onGive }: { id: string; onBack(): void; onGive(a: AgentAttachment): void }) {
  const { client, state, fail } = useApp()
  const [f, setF] = useState<MobileFileInfo | null>(null)
  const [error, setError] = useState('')
  const [giving, setGiving] = useState(false)
  const [hint, setHint] = useState('')
  useEffect(() => {
    if (state !== 'ready' || f) return
    client.call<MobileFileInfo>({ m: 'file', id }).then(setF, (e: unknown) => e instanceof Error && e.message !== 'offline' && setError(e.message))
  }, [client, state, id, f])
  const bytes = useBytes(client, f, fail)
  const tooBig = !!f && f.size > MOBILE_FILE_MAX

  const save = async () => {
    if (!f) return
    setHint('')
    const blob = await bytes.load()
    if (!blob) return
    const file = new File([blob], f.name, { type: blob.type })
    // https(중계 서버)에서는 폰의 공유 창으로(사진 앱·파일 앱에 저장). http(Tailscale)에는 공유 창이 없어 내려받기로
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      try {
        return await navigator.share({ files: [file] })
      } catch (e) {
        const name = (e as Error).name
        if (name === 'AbortError') return
        // 받는 데 오래 걸리면 브라우저가 공유 창을 막는다: 다 받았으니 한 번 더 누르면 된다
        if (name === 'NotAllowedError') return setHint(t('Downloaded. Press Save once more.'))
      }
    }
    const url = URL.createObjectURL(file)
    const a = document.createElement('a')
    a.href = url
    a.download = f.name
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  const give = () => {
    setGiving(true)
    client
      .call<AgentAttachment>({ m: 'fileToAi', id })
      .then(onGive, fail)
      .finally(() => setGiving(false))
  }
  const folder = f?.kind === 'folder'
  return (
    <>
      <Head back={onBack} title={f?.name ?? ''} />
      <div className="m-file" data-testid="m-file">
        {error && <p className="m-err m-pad">{error}</p>}
        {f && (
          <p className="m-file-meta m-faint">
            {f.dir} · {size(f.size)} · {new Date(f.mtime).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
          </p>
        )}
        {f && (folder ? <Nothing text={t('Folders open only on the PC.')} /> : <Body f={f} bytes={bytes} tooBig={tooBig} />)}
      </div>
      {f && !folder && (
        <footer className="m-file-bar">
          {hint && <p className="m-faint">{hint}</p>}
          <div>
            <button className="m-btn ghost" disabled={bytes.loading || tooBig} onClick={() => void save()} data-testid="m-file-save">
              <Icon name="save" size={18} />
              {bytes.loading ? percent(bytes.done, f.size) : t('Save')}
            </button>
            <button className="m-btn ghost" disabled={giving} onClick={give} data-testid="m-file-give">
              <Icon name="work" size={18} />
              {t('Give to the AI')}
            </button>
          </div>
        </footer>
      )}
    </>
  )
}

const percent = (done: number, total: number) => `${total ? Math.min(100, Math.floor((done / total) * 100)) : 0}%`

const Nothing = ({ text, children }: { text: string; children?: ReactNode }) => (
  <div className="m-file-none">
    <Icon name="file" size={40} />
    <p className="m-faint">{text}</p>
    {children}
  </div>
)

function Body({ f, bytes, tooBig }: { f: MobileFileInfo; bytes: Bytes; tooBig: boolean }) {
  const [plain, setPlain] = useState(false)
  const { state } = useApp()
  const { load, blob, loading, failed } = bytes
  const asText = f.kind === 'text' || f.kind === 'markdown' || f.kind === 'hwp'
  const media = f.kind === 'video' || f.kind === 'audio'
  const drawn = isImage(f) || media || !!f.doc
  const auto = drawn && !media && !plain && f.size <= AUTO_MAX
  useEffect(() => {
    if (auto && state === 'ready' && !failed) void load()
  }, [auto, state, failed, load])
  if (asText || plain) return <TextBody f={f} note={f.kind === 'hwp' ? t('On the phone, Hangul documents show only their text.') : plain ? t("Couldn't draw this document, so only its text is shown.") : ''} />
  if (!drawn) return <Nothing text={t("This kind of file can't be shown here. You can save it or give it to the AI.")} />
  if (tooBig) return <Nothing text={t('This file is too large to open on the phone (up to {max}).', { max: size(MOBILE_FILE_MAX) })} />
  if (!blob)
    return loading ? (
      <Nothing text={t('Getting it from your PC… {percent}', { percent: percent(bytes.done, f.size) })} />
    ) : (
      <Nothing text={size(f.size)}>
        <button className="m-btn" onClick={() => void load()} data-testid="m-file-load">
          {failed ? t('Try again') : t('Open')}
        </button>
      </Nothing>
    )
  if (f.doc) return <DocBody f={f} blob={blob} onFail={() => setPlain(true)} />
  return <MediaBody f={f} blob={blob} />
}

function MediaBody({ f, blob }: { f: MobileFileInfo; blob: Blob }) {
  const [src, setSrc] = useState('')
  const [bad, setBad] = useState(false)
  useEffect(() => {
    const url = URL.createObjectURL(blob)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [blob])
  if (bad) return <Nothing text={t("This kind of file can't be shown here. You can save it or give it to the AI.")} />
  if (!src) return null
  return (
    <div className="m-file-media">
      {f.kind === 'video' ? (
        <video src={src} controls playsInline onError={() => setBad(true)} />
      ) : f.kind === 'audio' ? (
        <audio src={src} controls onError={() => setBad(true)} />
      ) : (
        <img src={src} alt={f.name} onError={() => setBad(true)} data-testid="m-file-image" />
      )}
    </div>
  )
}

/** 문서 뷰어(viewer/): 준비됐다고 하면(want) 바이트를 건넨다 */
function DocBody({ f, blob, onFail }: { f: MobileFileInfo; blob: Blob; onFail(): void }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready, setReady] = useState(false)
  const failed = useRef(onFail)
  failed.current = onFail
  useEffect(() => {
    const timer = setTimeout(() => failed.current(), VIEWER_MS)
    const on = (e: MessageEvent) => {
      const m = e.data as { krillspaceViewer?: number; type?: string } | null
      if (e.source !== frame.current?.contentWindow || m?.krillspaceViewer !== 1) return
      if (m.type === 'want') void blob.arrayBuffer().then((data) => frame.current?.contentWindow?.postMessage({ krillspaceViewer: 1, type: 'file', data }, '*', [data]))
      else if (m.type === 'ready') (clearTimeout(timer), setReady(true))
      else if (m.type === 'error') (clearTimeout(timer), failed.current())
    }
    window.addEventListener('message', on)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('message', on)
    }
  }, [blob])
  return <iframe ref={frame} className="m-file-doc" title={f.name} sandbox="allow-scripts" src={`viewer/index.html#kind=${f.doc}&phone=1&lang=${getLang()}`} data-ready={ready ? 'yes' : 'no'} data-testid="m-file-doc" />
}

function TextBody({ f, note }: { f: MobileFileInfo; note: string }) {
  const { client, state } = useApp()
  const [text, setText] = useState('')
  const [next, setNext] = useState<number | undefined>(0)
  const [cut, setCut] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const more = useCallback(
    (offset: number) => {
      setBusy(true)
      client
        .call<{ text: string; next?: number; truncated: boolean }>({ m: 'fileText', id: f.id, offset })
        .then(
          (r) => {
            setText((x) => x.slice(0, offset) + r.text)
            setNext(r.next)
            setCut(r.truncated)
            setError('')
          },
          (e: unknown) => e instanceof Error && e.message !== 'offline' && setError(e.message),
        )
        .finally(() => setBusy(false))
    },
    [client, f.id],
  )
  useEffect(() => {
    if (state === 'ready' && next === 0) more(0)
  }, [state, next, more])
  return (
    <div className="m-file-text-body" data-testid="m-file-text">
      {note && <p className="m-faint">{note}</p>}
      {error && <p className="m-err">{error}</p>}
      {busy && !text && <p className="m-faint">{t('Loading…')}</p>}
      {!busy && !error && next === undefined && !text.trim() && <p className="m-faint">{t('There is no text in this file.')}</p>}
      {f.kind === 'markdown' ? <Md text={text} /> : <div className="m-pre">{text}</div>}
      {!!next && (
        <button className="m-more" disabled={busy} onClick={() => more(next)}>
          {t('Show more')}
        </button>
      )}
      {next === undefined && cut && <p className="m-faint">{t('This file is long; open it on the PC to read the rest.')}</p>}
    </div>
  )
}
