// 공유 노트의 댓글. 댓글은 노트가 속한 채널의 메시지로 올라가고 그 노트를 가리킨다(chat.post의 note).
// 그래서 @멘션 알림, 반응, 고치기, 지우기는 채팅과 같고, 채널에서도 "노트에 단 댓글"로 보인다.
// 글에 #노트제목을 쓴 채널 메시지도 여기에 함께 보인다(그 노트를 가리키므로).

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ChannelInfo, ChatGroup, ChatMessage, MemberInfo, WsNoteInfo } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { Body } from './Chat'
import { filterCands, mentionCands, PresenceDot, triggerQuery, type MentionCand } from './ChatExtras'
import { IconButton } from './Icon'
import { keepSeen } from './keynav'

const when = (at: number) => new Date(at).toLocaleString([], { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export function NoteComments({ ws, info, channels, onOpenLink, onError, onClose }: { ws: string; info: WsNoteInfo; channels: ChannelInfo[]; onOpenLink(link: string): void; onError(e: unknown): void; onClose(): void }) {
  const [list, setList] = useState<ChatMessage[] | null>(null)
  const [members, setMembers] = useState<MemberInfo[]>([])
  const [groups, setGroups] = useState<ChatGroup[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState(0)
  const area = useRef<HTMLTextAreaElement>(null)
  /** 멘션을 고른 뒤 커서를 둘 자리. 그린 바로 뒤에 옮긴다(다음 글자가 들어오기 전에) */
  const caretNext = useRef<number | null>(null)
  useLayoutEffect(() => {
    const at = caretNext.current
    if (at === null || !area.current) return
    caretNext.current = null
    area.current.setSelectionRange(at, at)
  }, [text])
  const end = useRef<HTMLDivElement>(null)
  const channel = channels.find((c) => c.id === info.channel)
  const canPost = !!channel && channel.ready !== false
  const live = useRef({ ws, note: info.id })
  live.current = { ws, note: info.id }

  const load = async () => {
    try {
      const got = await cmd('chat.noteComments', { ws, note: info.id })
      if (live.current.ws === ws && live.current.note === info.id) setList(got)
    } catch (e) {
      onError(e)
    }
  }
  useEffect(() => {
    setList(null)
    void load()
    void cmd('ws.members', { ws }).then(setMembers, () => setMembers([]))
    void cmd('chat.groups', { ws }).then(setGroups, () => setGroups([]))
    const off = bridge.onEvent((e) => {
      if (e.name === 'chat.changed' && e.ws === ws && (!e.channel || e.channel === info.channel)) void load()
      if (e.name === 'chat.presence' && e.ws === ws) void cmd('ws.members', { ws }).then(setMembers, () => undefined)
    })
    return off
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws, info.id, info.channel])
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [list?.length])

  const all = mentionCands(members.filter((m) => !m.me), groups)
  const caret = area.current?.selectionStart ?? text.length
  const trig = triggerQuery(text, caret)
  const shown = trig?.sigil === '@' ? filterCands(all, trig.query) : []

  const choose = (c: MentionCand) => {
    if (!trig) return
    const insert = c.insert ?? `@${c.name}`
    const next = `${text.slice(0, trig.from)}${insert} ${text.slice(caret)}`
    caretNext.current = trig.from + insert.length + 1
    setText(next)
    setPick(0)
  }

  const send = async () => {
    const body = text.trim()
    if (!body || busy || !channel) return
    setBusy(true)
    try {
      await cmd('chat.post', { ws, channel: channel.id, text: body, note: info.id })
      setText('')
      await load()
    } catch (e) {
      onError(e)
    } finally {
      setBusy(false)
    }
  }

  const presence = new Map(members.map((m) => [m.user, m]))
  return (
    <aside className="note-comments" data-testid="note-comments" aria-label={t('Comments')}>
      <div className="note-comments-head">
        <strong>{t('Comments')}</strong>
        {list && list.length > 0 && <span className="badge">{list.length}</span>}
        <span className="spacer" />
        {channel && <span className="faint" title={t('Comments are posted in this channel')}>#{channel.name}</span>}
        <IconButton icon="close" label={t('Close comments')} onClick={onClose} />
      </div>
      <div className="note-comments-list">
        {list === null ? (
          <p className="faint">{t('Reading…')}</p>
        ) : list.length === 0 ? (
          <p className="faint" data-testid="note-comments-empty">{t('No comments yet. Mention someone with @ to let them know.')}</p>
        ) : (
          list.map((m) => {
            const who = presence.get(m.author)
            return (
              <div key={m.id} className={`note-comment${m.mentionsMe ? ' mention' : ''}`} data-testid="note-comment">
                <div className="note-comment-head">
                  <PresenceDot presence={who?.presence} meeting={who?.meeting} />
                  <strong>{m.authorName}</strong>
                  <button className="link faint" data-testid="note-comment-open" title={t('Open in chat')} onClick={() => onOpenLink(m.link)}>
                    {when(m.at)}
                  </button>
                  {m.edited && <span className="faint">{t('(edited)')}</span>}
                </div>
                <Body text={m.text} names={m.mentionNames} refs={m.refs} onOpenLink={onOpenLink} />
              </div>
            )
          })
        )}
        <div ref={end} />
      </div>
      {canPost ? (
        <div className="note-comments-compose">
          {shown.length > 0 && (
            <ul className="mention-menu" role="listbox" data-testid="note-comment-mentions">
              {shown.map((c, i) => (
                <li key={`${c.name}-${c.hint}`} role="option" aria-selected={i === pick} ref={keepSeen(i === pick)} className={i === pick ? 'selected' : ''} onMouseDown={(e) => (e.preventDefault(), choose(c))}>
                  @{c.name} <span className="faint">{c.hint}</span>
                </li>
              ))}
            </ul>
          )}
          <textarea
            ref={area}
            rows={2}
            data-testid="note-comment-input"
            value={text}
            placeholder={t('Add a comment… (@ to mention)')}
            onChange={(e) => (setText(e.target.value), setPick(0))}
            onKeyDown={(e) => {
              if (shown.length > 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault()
                setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length)
              } else if (shown.length > 0 && (e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) {
                e.preventDefault()
                choose(shown[pick] ?? shown[0])
              } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send()
              }
            }}
          />
          <IconButton icon="reply" label={t('Post comment (Enter)')} data-testid="note-comment-send" disabled={busy || !text.trim()} onClick={() => void send()} />
        </div>
      ) : (
        <p className="faint">{info.channel ? t("You can't comment until you can read this channel.") : t('Move this note to a channel to comment on it.')}</p>
      )}
    </aside>
  )
}
