// 파일 탭의 본문. 고른 파일을 앱 안에서 바로 보여 준다.
// 이미지, PDF, 동영상, 소리는 Chromium이 그리고, 글자 파일은 메인이 읽어 준 글자를 보여 준다.

import { useEffect, useRef, useState } from 'react'
import type { FilePreview, ViewerStage } from '../../shared/api'
import { bridge, cmd } from './api'
import { t, getLang } from '../../shared/i18n'
import { Editor, type EditorHandle } from './Editor'
import { CodeView, type CodeViewHandle } from './CodeView'
import { formatSize, KIND_LABEL } from './FilesPane'
import { IconButton } from './Icon'
import { FullButton } from './fullview'
import { showFileInNotes, showInFiles, showInNotes } from './showIn'
import { isNoteHref } from '../../shared/notelink'
import { MoreMenu } from './MoreMenu'

interface Props {
  id: string
  onOpenLink(link: string): void
  /** 마지막에 본 노트에 링크를 넣는다. 열어 둔 노트 탭이 없으면 undefined */
  onInsert?: (markdown: string) => void
  /** 넣을 노트의 제목(단추 이름에 보인다) */
  insertTitle?: string
  /** 노트 폴더 밖의 마크다운 파일을 노트로 복사해 연다 */
  onImport?: (name: string, text: string) => void
  /** 전체 화면 켜고 끄기(이 미리보기를 담은 칸이 덮는다) */
  full?: { full: boolean; onToggle(): void }
  /** "파일 탭에서 보기" 단추(파일 탭 밖에서 볼 때) */
  inFiles?: boolean
  /** 노트 탭에 연 파일이다("노트 탭에서 보기"를 빼고 "파일 탭에서 보기"를 넣는다) */
  inNotes?: boolean
  /** 파일 정보를 받았다(탭 이름) */
  onLoaded?: (file: FilePreview) => void
  onError(e: unknown): void
  flash(text: string): void
}

/** 파일 탭의 본문. 본문 자리를 다 쓰고, 탭마다 하나씩 뜬다 */
export function FileView(props: Props) {
  const [file, setFile] = useState<FilePreview | null>(null)
  const [failed, setFailed] = useState(false)
  const cb = useRef(props)
  cb.current = props
  const isMac = bridge.platform === 'darwin'

  useEffect(() => {
    let stale = false
    setFile(null)
    setFailed(false)
    cmd('file.preview', { id: props.id })
      .then((f) => {
        if (stale) return
        setFile(f)
        cb.current.onLoaded?.(f)
      })
      .catch((e) => {
        if (stale) return
        setFailed(true)
        cb.current.onError(e)
      })
    return () => {
      stale = true
    }
  }, [props.id])

  // 노트가 바뀌면 이 파일을 가리키는 노트(역참조)를 다시 읽는다. 탭은 열어 둔 채 오래 남는다
  const link = file?.link
  useEffect(() => {
    if (!link) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = bridge.onEvent((e) => {
      if (e.name !== 'note.changed' && e.name !== 'note.deleted' && e.name !== 'note.renamed' && e.name !== 'note.created') return
      clearTimeout(timer)
      timer = setTimeout(() => {
        cmd('link.backlinks', { link }).then((backlinks) => setFile((f) => (f && f.link === link ? { ...f, backlinks } : f)), () => undefined) // 실패는 메인이 기록한다
      }, 300)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [link])

  const act = (p: Promise<unknown>) => p.catch(props.onError)
  // 본문의 링크: 상대 경로 MD 링크(./다른.md)는 이 파일의 폴더 기준으로 찾아 연다(노트면 노트 탭, 아니면 같은 곳에 파일로)
  const openLink = (link: string) => {
    if (!isNoteHref(link)) return props.onOpenLink(link)
    void cmd('file.relative', { from: props.id, href: link }).then(
      (r) => {
        if (r.note) showInNotes(r.note)
        else if (props.inNotes) showFileInNotes(r.id, r.name)
        else props.onOpenLink(`krillspace://file/${r.id}`)
      },
      () => props.flash(t('No file at that link: {path}', { path: link })),
    )
  }
  // MD·글 파일 안 찾기(돋보기 단추)
  const md = useRef<EditorHandle>(null)
  const code = useRef<CodeViewHandle>(null)
  const leaveFull = () => props.full?.full && props.full.onToggle()
  const linkInto = async (then: (markdown: string) => void | Promise<void>) => {
    try {
      await then((await cmd('file.link', { id: props.id })).markdown)
    } catch (e) {
      props.onError(e)
    }
  }

  return (
    <div className="preview" role="region" aria-label={t('File preview')} data-testid="file-preview">
      <header className="preview-head">
        <div className="preview-name">
          <strong>{file?.name ?? '…'}</strong>
          {file && (
            <span className="faint preview-meta">
              <span>{[KIND_LABEL[file.kind], file.kind === 'folder' ? '' : formatSize(file.size)].filter(Boolean).join(' · ')}</span>
              {file.dir && (
                <>
                  <span>·</span>
                  {/* 누르면 이 파일의 전체 경로를 복사한다 */}
                  <button
                    type="button"
                    className="preview-path"
                    data-testid="file-path-copy"
                    data-tip={`${t('Copy path')}: ${file.dir}`}
                    onClick={() => void act(cmd('file.props', { id: props.id }).then((p) => navigator.clipboard.writeText(p.path)).then(() => props.flash(t('Path copied'))))}
                  >
                    {file.dir}
                  </button>
                </>
              )}
            </span>
          )}
        </div>
        <div className="preview-actions">
          {file && (
            <>
              {/* 자주 쓰는 것만 늘어놓고 나머지는 맨 오른쪽 "더 보기" 메뉴에 */}
              {(file.kind === 'markdown' || (file.kind === 'text' && file.text !== undefined)) && <IconButton icon="search" label={t('Find in this file')} data-testid="file-find" onClick={() => (md.current ?? code.current)?.toggleFind()} />}
              {props.full && <FullButton full={props.full.full} onToggle={props.full.onToggle} testid="file-full" />}
              <IconButton icon="external" label={t('Open')} data-testid="file-open" onClick={() => void act(cmd('file.open', { id: props.id }))} />
              <MoreMenu
                testid="file-more"
                items={[
                  file.note && { icon: 'notes', label: t('Show in the Notes tab'), testid: 'file-in-notes', onClick: () => (leaveFull(), showInNotes(file.note!)) },
                  // 노트 폴더 밖의 MD 파일: 복사하지 않고 노트 탭에 파일 탭으로 연다
                  !file.note && !props.inNotes && file.kind === 'markdown' && { icon: 'notes', label: t('Show in the Notes tab'), testid: 'file-in-notes', onClick: () => (leaveFull(), showFileInNotes(props.id, file.name)) },
                  (props.inFiles || props.inNotes) && { icon: 'files', label: t('Show in the Files tab'), testid: 'file-in-files', onClick: () => (leaveFull(), showInFiles({ file: props.id })) },
                  props.onInsert && {
                    icon: 'noteAdd',
                    label: props.insertTitle ? t('Insert a link into "{title}"', { title: props.insertTitle }) : t('Insert into note'),
                    testid: 'file-insert',
                    onClick: () =>
                      void linkInto((md) => {
                        props.onInsert!(md)
                        props.flash(t('Inserted a link into the note'))
                      }),
                  },
                  props.onImport && file.kind === 'markdown' && !file.note && !file.truncated && { icon: 'copy', label: t('Copy into notes'), testid: 'file-import', onClick: () => props.onImport!(file.name, file.text ?? '') },
                  { icon: 'link', label: t('Copy link'), testid: 'file-copy-link', onClick: () => void linkInto((md) => navigator.clipboard.writeText(md).then(() => props.flash(t('Copied the link')))) },
                  isMac && file.kind !== 'folder' && { icon: 'eye', label: t('Quick Look'), testid: 'file-quicklook', onClick: () => void act(cmd('file.quickLook', { id: props.id })) },
                  { icon: 'folderOpen', label: isMac ? t('Show in Finder') : t('Show in File Explorer'), testid: 'file-reveal', onClick: () => void act(cmd('file.reveal', { id: props.id })) },
                ]}
              />
            </>
          )}
        </div>
      </header>
      <div className={`preview-body kind-${file?.kind ?? 'loading'}`}>
        {!file && <p className="faint">{failed ? t('Cannot preview.') : t('Loading…')}</p>}
        {file && <Body file={file} isMac={isMac} onKey={() => {}} editor={md} code={code} onOpenLink={openLink} />}
      </div>
      {file && file.backlinks.length > 0 && (
        <div className="backlinks">
          <span className="faint">{t('Notes that link to this file')}</span>
          {file.backlinks.map((b) => (
            <button key={b.link} className="chip" onClick={() => props.onOpenLink(b.link)}>
              {b.title}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const VIEWER_URL = 'krillspace-viewer://app/index.html'
/** 뷰어가 이 시간 안에 답하지 않으면 실패로 본다. 한글 뷰어(WASM 29MB)를 처음 띄울 때가 가장 오래 걸린다 */
const VIEWER_TIMEOUT_MS = 20_000

/**
 * 문서 뷰어 프레임(Word, Excel, PowerPoint, HWP).
 * 뷰어는 앱 화면과 출처가 다른 sandbox 프레임이라 앱의 명령을 부를 수 없다. 파일은 미리보기 주소로 직접 받아 간다.
 */
function DocFrame({ file, onKey }: { file: FilePreview; onKey(key: string): void }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [state, setState] = useState<'loading' | 'ready' | { failed: string }>('loading')
  const keys = useRef(onKey)
  keys.current = onKey

  useEffect(() => {
    let done = false
    const fail = (stage: ViewerStage) => {
      if (done) return
      done = true
      // 뷰어는 스스로 기록하지 못한다. 실패한 단계를 메인에 넘겨 기록하게 한다
      cmd('file.previewFailed', { id: file.id, stage })
        .then((r) => setState({ failed: `${r.message} (${r.code})` }))
        .catch(() => setState({ failed: t('Could not preview this document.') })) // 명령 실패는 메인이 기록한다
    }
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return
      const m = e.data as { krillspaceViewer?: number; type?: string; stage?: string; key?: string } | null
      if (m?.krillspaceViewer !== 1) return
      if (m.type === 'ready' && !done) {
        done = true
        setState('ready')
      } else if (m.type === 'error') fail((['load', 'fetch', 'engine', 'parse'] as const).find((s) => s === m.stage) ?? 'parse')
      else if (m.type === 'key' && typeof m.key === 'string') keys.current(m.key)
    }
    window.addEventListener('message', onMessage)
    const timer = setTimeout(() => fail('load'), VIEWER_TIMEOUT_MS)
    return () => {
      done = true
      clearTimeout(timer)
      window.removeEventListener('message', onMessage)
    }
  }, [file.id])

  if (typeof state === 'object')
    return (
      <div className="preview-unsupported" data-testid="doc-failed">
        <p>{state.failed}</p>
        <p className="faint">{t('Use "Open" above.')}</p>
      </div>
    )
  return (
    <iframe
      ref={frame}
      className="doc-frame"
      data-state={state}
      title={file.name}
      sandbox="allow-scripts"
      src={`${VIEWER_URL}#kind=${file.doc}&src=${encodeURIComponent(file.url ?? '')}&lang=${getLang()}`}
    />
  )
}

function Body({ file, isMac, onKey, editor, code, onOpenLink }: { file: FilePreview; isMac: boolean; onKey(key: string): void; editor?: React.Ref<EditorHandle>; code?: React.Ref<CodeViewHandle>; onOpenLink(link: string): void }) {
  if (file.doc && file.url) return <DocFrame key={file.id} file={file} onKey={onKey} />
  switch (file.kind) {
    case 'image':
      return file.url ? <img src={file.url} alt={file.name} /> : <Unsupported file={file} isMac={isMac} />
    case 'pdf':
      // PDF는 Chromium에 든 뷰어가 틀 안에서 그린다(본문을 다 쓰므로 도구 막대도 둔다)
      return file.url ? <iframe src={`${file.url}#view=FitH`} title={file.name} /> : <Unsupported file={file} isMac={isMac} />
    case 'video':
      return file.url ? <video src={file.url} controls autoPlay /> : <Unsupported file={file} isMac={isMac} />
    case 'audio':
      return file.url ? <audio src={file.url} controls autoPlay /> : <Unsupported file={file} isMac={isMac} />
    case 'markdown':
      return (
        <>
          <Editor key={file.id} ref={editor} initialText={file.text ?? ''} preview readOnly onLocalEdit={() => {}} onOpenLink={onOpenLink} />
          {file.truncated && <p className="preview-note">{t('The file is large, so only the beginning is shown.')}</p>}
        </>
      )
    case 'text':
      return (
        <>
          <CodeView key={file.id} ref={code} text={file.text ?? ''} name={file.name} />
          {(file.truncated || file.encoding !== 'utf-8') && (
            <p className="preview-note">{[file.truncated ? t('The file is large, so only the beginning is shown.') : '', file.encoding !== 'utf-8' ? t('Character encoding: {encoding}', { encoding: file.encoding ?? '' }) : ''].filter(Boolean).join(' ')}</p>
          )}
        </>
      )
    default:
      return <Unsupported file={file} isMac={isMac} />
  }
}

function Unsupported({ file, isMac }: { file: FilePreview; isMac: boolean }) {
  const what =
    file.kind === 'folder'
      ? t('Folders cannot be previewed.')
      : file.skipped === 'size'
        ? t('The document is too large ({size}) to preview in the app.', { size: formatSize(file.size) })
        : file.kind === 'office' || file.kind === 'hwp'
          ? t('This document format (old Word or PowerPoint format) cannot be previewed in the app.')
        : t('This file type cannot be previewed in the app.')
  return (
    <div className="preview-unsupported">
      <p>{what}</p>
      <p className="faint">{isMac && file.kind !== 'folder' ? t('Use "Quick Look" or "Open" above.') : t('Use "Open" above.')}</p>
    </div>
  )
}
