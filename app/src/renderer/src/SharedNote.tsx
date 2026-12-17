// 공유 노트 편집 화면. 창은 노트마다 자기 Yjs 문서를 두고 편집하며, 친 것을 메인에 보내고 남이 친 것을 받는다.
//
// clientID는 창을 띄울 때마다 새로 만들고 그 창의 모든 노트에 같은 값을 쓴다(메인이 노트에 처음 쓸 때 선언한다).
// 노트의 문서는 창이 떠 있는 동안 둔다: 같은 clientID로 문서를 새로 만들어 자기 글을 밖에서 받으면 Yjs가 clientID를 바꾼다.
// 메인이 노트를 되돌리면(wsnote.reset) 문서를 버리고 새 clientID로 다시 연다.
import { PreviewToggle } from './PreviewToggle'
import { NoteAgent } from './NoteAgent'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import * as Y from 'yjs'
import type { ChannelInfo, WsNoteInfo } from '../../shared/api'
import { bridge, cmd } from './api'
import { t } from '../../shared/i18n'
import { Editor, type EditorHandle, type TextChange } from './Editor'
import { channelTitle } from './ChatExtras'
import { IconButton } from './Icon'
import { NoteComments } from './NoteComments'

const NOTE_TEXT = 'md'

function newClientId(): number {
  const b = crypto.getRandomValues(new Uint8Array(7))
  let n = b[0] & 0x1f
  for (let i = 1; i < 7; i++) n = n * 256 + b[i]
  return n || 1
}

const b64 = (b: Uint8Array) => {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

interface Shared {
  ws: string
  note: string
  cid: number
  doc: Y.Doc
  text: Y.Text
  /** 보내는 순서를 지킨다 */
  sending: Promise<void>
  /** 보내다 실패했을 때 */
  failed?: (e: unknown) => void
}

let windowCid = newClientId()
const docs = new Map<string, Shared>()
/** 되돌려진 노트를 보고 있는 화면에 알린다 */
const resetListeners = new Set<(ws: string, note?: string) => void>()

function drop(key: string) {
  const s = docs.get(key)
  if (!s) return
  docs.delete(key)
  s.doc.destroy()
}

function resetNotes(ws: string, note?: string) {
  for (const [key, s] of [...docs]) if (s.ws === ws && (!note || s.note === note)) drop(key)
  // 버린 문서에 쓰던 값을 다시 쓰지 않는다
  windowCid = newClientId()
  for (const l of resetListeners) l(ws, note)
}

bridge.onEvent((e) => {
  if (e.name === 'wsnote.update') {
    const s = docs.get(`${e.ws}~${e.note}`)
    if (s && e.cid !== s.cid) Y.applyUpdate(s.doc, unb64(e.update), 'remote')
  } else if (e.name === 'wsnote.reset') resetNotes(e.ws, e.note)
})

async function openShared(ws: string, note: string): Promise<{ shared: Shared; info: WsNoteInfo; writable: boolean }> {
  const key = `${ws}~${note}`
  let s = docs.get(key)
  if (!s) {
    const doc = new Y.Doc()
    doc.clientID = windowCid
    const made: Shared = { ws, note, cid: windowCid, doc, text: doc.getText(NOTE_TEXT), sending: Promise.resolve() }
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'remote') return
      made.sending = made.sending.then(() =>
        cmd('wsnote.push', { ws, note, cid: made.cid, update: b64(update) }).catch((e) => {
          // 메인에 닿지 않은 편집이 이 문서에만 남았다. 문서를 버리고 다시 연다
          const failed = made.failed
          if (docs.get(key) === made) resetNotes(ws, note)
          failed?.(e)
        }),
      )
    })
    docs.set(key, (s = made))
  }
  const r = await cmd('wsnote.open', { ws, note, sv: b64(Y.encodeStateVector(s.doc)) })
  if (docs.get(key) === s) Y.applyUpdate(s.doc, unb64(r.update), 'remote')
  return { shared: s, info: r.info, writable: r.writable }
}

interface Props {
  ws: string
  note: string
  /** 워크스페이스의 채널(노트가 속한 채널을 보이고 옮길 곳을 고른다) */
  channels: ChannelInfo[]
  preview: boolean
  onOpenLink(link: string): void
  onError(e: unknown): void
  flash(text: string): void
  /** 노트를 지웠거나 없어졌다 */
  onGone(): void
  /** 머리줄 오른쪽에 더할 단추(대화 옆에 띄우기, 대화에 보내기 등) */
  actions?(info: WsNoteInfo): ReactNode
  /** 좁은 칸(대화 옆)에 띄운다: 머리줄을 줄인다 */
  compact?: boolean
  /** 워크스페이스의 AI 접근(꺼져 있으면 노트 AI 단추를 막는다) */
  aiAccess?: boolean
}

export function SharedNoteView({ ws, note, channels, preview, onOpenLink, onError, flash, onGone, actions, compact, aiAccess }: Props) {
  const [open, setOpen] = useState<{ shared: Shared; info: WsNoteInfo; writable: boolean; initial: string } | null>(null)
  const [epoch, setEpoch] = useState(0)
  const [renaming, setRenaming] = useState<string | null>(null)
  // 댓글 칸을 열어 두었는가(이 기기에 기억한다)
  const [comments, setCommentsState] = useState(() => localStorage.getItem('krillspace.noteComments') === '1')
  const setComments = (on: boolean) => {
    setCommentsState(on)
    localStorage.setItem('krillspace.noteComments', on ? '1' : '0')
  }
  const editor = useRef<EditorHandle>(null)
  const cur = useRef<Shared | null>(null)

  useEffect(() => {
    let alive = true
    setOpen(null)
    openShared(ws, note).then(
      (r) => {
        if (!alive) return
        cur.current = r.shared
        r.shared.failed = onError
        setOpen({ ...r, initial: r.shared.text.toString() })
      },
      (e) => {
        if (!alive) return
        onError(e)
        onGone()
      },
    )
    const onReset = (w: string, n?: string) => {
      if (w === ws && (!n || n === note)) setEpoch((x) => x + 1)
    }
    resetListeners.add(onReset)
    const off = bridge.onEvent((e) => {
      if (e.name !== 'wsnote.changed' || e.ws !== ws) return
      // 제목이 바뀌었거나 노트가 지워졌는지 본다
      cmd('wsnote.list', { ws }).then((list) => {
        if (!alive) return
        const info = list.find((i) => i.id === note)
        if (!info) return onGone()
        setOpen((o) => (o ? { ...o, info } : o))
      }, onError)
    })
    return () => {
      alive = false
      resetListeners.delete(onReset)
      off()
      if (cur.current) cur.current.failed = undefined
      cur.current = null
      // 노트를 떠날 때 아직 서명하지 않은 편집을 기록한다
      void cmd('wsnote.flush', { ws, note }).catch(() => {})
    }
  }, [ws, note, epoch, onError, onGone])

  // 남이 친 것을 편집기에 반영한다
  useEffect(() => {
    if (!open) return
    const { shared } = open
    const sync = () => {
      const ed = editor.current
      if (ed && ed.getText() !== shared.text.toString()) ed.setText(shared.text.toString())
    }
    const onText = (ev: Y.YTextEvent) => {
      if (ev.transaction.origin !== 'remote') return
      const ed = editor.current
      if (!ed) return
      const changes: TextChange[] = []
      let at = 0
      for (const d of ev.delta) {
        if (d.retain) at += d.retain
        else if (typeof d.insert === 'string') changes.push({ at, del: 0, ins: d.insert })
        else if (d.delete) {
          changes.push({ at, del: d.delete, ins: '' })
          at += d.delete
        }
      }
      try {
        ed.applyChanges(changes)
      } catch {
        // 위치가 어긋났으면 통째로 맞춘다
      }
      sync()
    }
    shared.text.observe(onText)
    // 여는 사이에 온 편집
    sync()
    const onBlur = () => void cmd('wsnote.flush', { ws, note }).catch(() => {})
    window.addEventListener('blur', onBlur)
    return () => {
      shared.text.unobserve(onText)
      window.removeEventListener('blur', onBlur)
    }
  }, [open, ws, note])

  const onChanges = useCallback((changes: TextChange[]) => {
    const s = cur.current
    if (!s) return
    s.doc.transact(() => {
      for (const c of changes) {
        if (c.del) s.text.delete(c.at, c.del)
        if (c.ins) s.text.insert(c.at, c.ins)
      }
    }, 'local')
  }, [])

  if (!open) return <div className="blank faint">{t('Opening shared note…')}</div>
  const { info, writable } = open

  const rename = async () => {
    const title = renaming?.trim()
    setRenaming(null)
    if (!title || title === info.title) return
    try {
      const next = await cmd('wsnote.rename', { ws, note, title })
      setOpen((o) => (o ? { ...o, info: next } : o))
    } catch (e) {
      onError(e)
    }
  }

  return (
    <div className="shared-note" data-testid="wsnote">
      <div className="chat-head">
        {renaming !== null ? (
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault()
              void rename()
            }}
          >
            <input data-testid="wsnote-rename" autoFocus maxLength={120} value={renaming} onChange={(e) => setRenaming(e.target.value)} onBlur={() => void rename()} onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)} />
          </form>
        ) : (
          <strong data-testid="wsnote-title" title={writable ? t('Click to rename') : undefined} onClick={() => writable && setRenaming(info.title)}>
            {info.title}
          </strong>
        )}
        <span className="faint">{writable ? t('Shared note · Editing together') : t('Shared note · Read-only')}</span>
        {!compact && <NoteChannel info={info} channels={channels} writable={writable} onMove={(channel) => cmd('wsnote.move', { ws, note, channel }).then((next) => setOpen((o) => (o ? { ...o, info: next } : o)), onError)} />}
        <span className="spacer" />
        <PreviewToggle />
        {actions?.(info)}
        <NoteAgent
          note={{ kind: 'shared', ws, id: note, title: info.title, link: info.link, channel: info.channel }}
          lines={() => editor.current?.selectedLines()}
          readOnly={!writable}
          off={!aiAccess ? t('Turn on AI access for this workspace in Settings > AI first') : channels.find((c) => c.id === info.channel)?.aiHidden ? t('This channel is hidden from AI (channel menu)') : undefined}
        />
        <IconButton icon="chat" label={comments ? t('Hide comments') : t('Comments')} aria-pressed={comments} className={comments ? 'on' : ''} data-testid="wsnote-comments" onClick={() => setComments(!comments)} />
        <IconButton icon="search" label={t('Find in this note')} data-testid="shared-note-find" onClick={() => editor.current?.toggleFind()} />
        <IconButton icon="link" label={t('Copy link')} onClick={() => void navigator.clipboard.writeText(`[${info.title}](${info.link})`).then(() => flash(t('Copied link')))} />
        {writable && !compact && (
          <IconButton
            icon="trash"
            className="danger"
            label={t('Delete')}
            data-testid="wsnote-delete"
            onClick={() => {
              if (!window.confirm(t('Delete "{title}" from every member\'s list? This cannot be undone.', { title: info.title }))) return
              cmd('wsnote.delete', { ws, note }).then(onGone, onError)
            }}
          />
        )}
      </div>
      <div className={`shared-note-body${comments ? ' with-comments' : ''}`}>
        <Editor key={`${ws}~${note}~${epoch}`} ref={editor} initialText={open.initial} preview={preview} readOnly={!writable} onLocalEdit={() => {}} onChanges={onChanges} onOpenLink={onOpenLink} resolveImage={(src) => cmd('file.embed', { src })} />
        {comments && <NoteComments ws={ws} info={info} channels={channels} onOpenLink={onOpenLink} onError={onError} onClose={() => setComments(false)} />}
      </div>
    </div>
  )
}

/**
 * 노트가 속한 채널. 비공개 채널의 노트는 이름만 보이고(옮기지 않음), 공개 채널의 노트와 채널 없는 노트는 다른 공개 채널로 옮긴다.
 */
function NoteChannel({ info, channels, writable, onMove }: { info: WsNoteInfo; channels: ChannelInfo[]; writable: boolean; onMove(channel: string | null): void }) {
  const at = channels.find((c) => c.id === info.channel)
  if (info.private) return <span className="faint note-channel" data-testid="wsnote-channel-private">{t('Private · {channel}', { channel: at ? channelTitle(at) : t('(Private channel)') })}</span>
  const targets = channels.filter((c) => c.kind === 'public' && !c.archived && !c.left)
  if (!writable) return at ? <span className="faint note-channel">{channelTitle(at)}</span> : null
  return (
    <select className="note-channel" data-testid="wsnote-channel" aria-label={t('Channel of this note')} title={t('Channel of this note')} value={info.channel && at ? info.channel : ''} onChange={(e) => onMove(e.target.value || null)}>
      <option value="">{t('No channel')}</option>
      {info.channel && at && !targets.includes(at) && <option value={at.id}>{channelTitle(at)}</option>}
      {targets.map((c) => (
        <option key={c.id} value={c.id}>
          {channelTitle(c)}
        </option>
      ))}
    </select>
  )
}
