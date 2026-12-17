// 채팅 화면의 곁가지: 이모지 고르기, 입력 후보(@멘션, #채널·공유 노트, :이모지:), 첨부 파일, 사용자 그룹 창, 멘션·스레드 모아보기.
import { useEffect, useRef, useState } from 'react'
import type { ChannelInfo, ChatActivity, ChatFile, ChatGroup, ChatMessage, MemberInfo, StagedFile, WsNoteInfo } from '../../shared/api'
import { cmd } from './api'
import { getLang, t } from '../../shared/i18n'
import { IconButton } from './Icon'
import { PeoplePicker } from './PeoplePicker'

export const EMOJI: [label: string, list: string[]][] = [
  [t('Frequently used'), ['👍', '✅', '👀', '🎉', '🙏', '❤️', '😂', '🔥', '👏', '💯', '🤔', '😢']],
  [t('Faces'), ['😀', '😄', '😊', '🙂', '😉', '😍', '😎', '🥳', '😅', '😭', '😡', '😱', '🥲', '😴', '🤯', '🫡', '🤝', '🙌', '💪', '👌', '✌️', '🤞', '👋', '👎']],
  [t('Work'), ['❌', '⚠️', '🚀', '🐛', '🔧', '📌', '📎', '📝', '📅', '⏰', '💡', '🔒', '🔑', '📈', '📉', '🧪', '🚧', '🛑', '♻️', '🔍', '💬', '📣', '🏁', '⭐']],
  [t('Other'), ['☕', '🍚', '🍕', '🍺', '🌧️', '☀️', '🌙', '🎁', '🎵', '🏠', '✈️', '💤']],
]

/** 누른 곳 가까이에 뜨는 이모지 표. 밖을 누르거나 Esc로 닫는다 */
export function EmojiPicker({ onPick, onClose }: { onPick(emoji: string): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const down = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose()
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', key)
    }
  }, [onClose])
  return (
    <div className="emoji-picker" ref={box} role="dialog" aria-label={t('Pick an emoji')} data-testid="emoji-picker">
      {EMOJI.map(([label, list]) => (
        <div key={label}>
          <div className="faint emoji-label">{label}</div>
          <div className="emoji-grid">
            {list.map((e) => (
              <button key={e} type="button" onClick={() => onPick(e)}>
                {e}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

export interface MentionCand {
  name: string
  hint: string
  /** 고르면 넣을 글자. 없으면 기호와 이름 */
  insert?: string
}

/** 화면에 적는 채널 이름: 공개 채널은 # 이름, 비공개 채널은 🔒 이름, DM은 상대의 이름 */
export function channelTitle(c: ChannelInfo): string {
  return c.kind === 'dm' ? c.name || t('(former member)') : `${c.kind === 'private' ? '🔒' : '#'} ${c.name || t('(loading name)')}`
}

/** #으로 고르는 것: 채널이 먼저, 공유 노트가 뒤 */
export function refCands(channels: ChannelInfo[], notes: WsNoteInfo[]): MentionCand[] {
  const seen = new Set<string>()
  const out: MentionCand[] = []
  const add = (name: string, hint: string) => {
    const key = name.toLowerCase()
    if (!name || seen.has(key)) return
    seen.add(key)
    out.push({ name, hint })
  }
  // 비공개 채널과 DM은 #으로 가리키지 않는다(가리키면 그 대화가 있다는 것이 글을 읽는 모두에게 드러난다)
  for (const c of channels) if (c.kind === 'public') add(c.name, t('Channel'))
  for (const n of notes) add(n.title, t('Shared note'))
  return out
}

/** :이름:으로 넣는 이모지. 이름은 영어와 우리말(우리말 이름은 찾을 때 쓰는 별칭이라 언어와 상관없이 둔다. 줄 끝의 i18n-ok) */
const EMOJI_NAMES: [emoji: string, ...names: string[]][] = [
  ['👍', 'thumbsup', '+1', '좋아요', '굿'], // i18n-ok
  ['👎', 'thumbsdown', '-1', '싫어요'], // i18n-ok
  ['✅', 'check', 'done', '확인', '완료'], // i18n-ok
  ['👀', 'eyes', '눈', '보는중'], // i18n-ok
  ['🎉', 'tada', '축하'], // i18n-ok
  ['🙏', 'pray', 'thanks', '감사', '부탁'], // i18n-ok
  ['❤️', 'heart', '하트'], // i18n-ok
  ['😂', 'joy', '웃음'], // i18n-ok
  ['🔥', 'fire', '불'], // i18n-ok
  ['👏', 'clap', '박수'], // i18n-ok
  ['💯', '100', '백점'], // i18n-ok
  ['🤔', 'thinking', '생각', '고민'], // i18n-ok
  ['😢', 'cry', '눈물', '슬픔'], // i18n-ok
  ['😀', 'smile', 'grin', '미소'], // i18n-ok
  ['😊', 'blush', '흐뭇'], // i18n-ok
  ['😉', 'wink', '윙크'], // i18n-ok
  ['😍', 'heart_eyes', '반함'], // i18n-ok
  ['😎', 'sunglasses', '선글라스'], // i18n-ok
  ['🥳', 'party', '파티'], // i18n-ok
  ['😅', 'sweat_smile', '머쓱', '땀'], // i18n-ok
  ['😭', 'sob', '엉엉'], // i18n-ok
  ['😡', 'angry', '화남'], // i18n-ok
  ['😱', 'scream', '놀람'], // i18n-ok
  ['😴', 'sleeping', '졸림'], // i18n-ok
  ['🤯', 'mind_blown', '충격'], // i18n-ok
  ['🫡', 'salute', '경례', '넵'], // i18n-ok
  ['🤝', 'handshake', '악수'], // i18n-ok
  ['🙌', 'raised_hands', '만세'], // i18n-ok
  ['💪', 'muscle', '힘', '화이팅'], // i18n-ok
  ['👌', 'ok', '오케이'], // i18n-ok
  ['✌️', 'v', '브이'], // i18n-ok
  ['🤞', 'fingers_crossed', '행운'], // i18n-ok
  ['👋', 'wave', '안녕'], // i18n-ok
  ['❌', 'x', '엑스', '아니오'], // i18n-ok
  ['⚠️', 'warning', '주의', '경고'], // i18n-ok
  ['🚀', 'rocket', '로켓', '배포'], // i18n-ok
  ['🐛', 'bug', '버그'], // i18n-ok
  ['🔧', 'wrench', '수정', '고침'], // i18n-ok
  ['📌', 'pin', '고정'], // i18n-ok
  ['📎', 'paperclip', '첨부'], // i18n-ok
  ['📝', 'memo', '메모'], // i18n-ok
  ['📅', 'calendar', '일정', '달력'], // i18n-ok
  ['⏰', 'alarm', '알람', '시간'], // i18n-ok
  ['💡', 'bulb', 'idea', '아이디어'], // i18n-ok
  ['🔒', 'lock', '잠금'], // i18n-ok
  ['🔑', 'key', '열쇠'], // i18n-ok
  ['📈', 'chart_up', '상승'], // i18n-ok
  ['📉', 'chart_down', '하락'], // i18n-ok
  ['🧪', 'test', '시험', '테스트'], // i18n-ok
  ['🚧', 'wip', 'construction', '작업중', '공사'], // i18n-ok
  ['🛑', 'stop', '중지', '멈춤'], // i18n-ok
  ['🔍', 'search', '검색', '찾기'], // i18n-ok
  ['💬', 'speech', '말풍선', '의견'], // i18n-ok
  ['📣', 'mega', '공지', '알림'], // i18n-ok
  ['🏁', 'finish', '끝', '마감'], // i18n-ok
  ['⭐', 'star', '별'], // i18n-ok
  ['☕', 'coffee', '커피'], // i18n-ok
  ['🍚', 'rice', '밥', '점심'], // i18n-ok
  ['🍕', 'pizza', '피자'], // i18n-ok
  ['🍺', 'beer', '맥주', '회식'], // i18n-ok
  ['☀️', 'sunny', '맑음'], // i18n-ok
  ['🌧️', 'rain', '비'], // i18n-ok
  ['🎁', 'gift', '선물'], // i18n-ok
  ['🏠', 'home', '집', '재택'], // i18n-ok
  ['✈️', 'airplane', '출장', '비행기'], // i18n-ok
  ['💤', 'zzz', '휴가', '쉼'], // i18n-ok
]

/** 이름이 query로 시작하는 이모지. 먼저 맞는 이름 하나씩 */
export function emojiCands(query: string): MentionCand[] {
  const q = query.toLowerCase()
  const out: MentionCand[] = []
  for (const [emoji, ...names] of EMOJI_NAMES) {
    const name = names.find((n) => n.startsWith(q)) ?? names.find((n) => n.includes(q))
    if (name) out.push({ name, hint: emoji, insert: emoji })
  }
  // 이름의 앞이 맞는 것을 먼저
  return out.sort((a, b) => Number(b.name.startsWith(q)) - Number(a.name.startsWith(q))).slice(0, 8)
}

export function mentionCands(members: MemberInfo[], groups: ChatGroup[]): MentionCand[] {
  const seen = new Set<string>()
  const out: MentionCand[] = []
  const add = (name: string, hint: string) => {
    const key = name.toLowerCase()
    if (!name || seen.has(key)) return
    seen.add(key)
    out.push({ name, hint })
  }
  for (const m of members) add(m.name, m.me ? t('Me') : m.role === 'readonly' ? t('Read-only') : t('Member'))
  for (const g of groups) add(g.name, t('Group · {count} people', { count: g.members.length }))
  add('channel', t('Everyone in this channel'))
  add('here', t('People with the app open now'))
  return out
}

const WORD_BEFORE = /[\p{L}\p{N}_.]/u

export type Sigil = '@' | '#' | ':'

/**
 * 커서 바로 앞이 쓰는 중인 @이름, #이름, :이모지이름이면 그 기호와 자리와 글자.
 * 기호 앞이 글자이면(메일 주소, 10:30, 주소의 #) 후보를 내지 않는다. 이모지는 두 글자부터 찾는다
 */
export function triggerQuery(text: string, caret: number): { sigil: Sigil; from: number; query: string } | null {
  const before = text.slice(0, caret)
  const found = (['@', '#', ':'] as Sigil[]).map((sigil) => ({ sigil, from: before.lastIndexOf(sigil) })).sort((a, b) => b.from - a.from)
  for (const { sigil, from } of found) {
    if (from < 0) return null
    if (from > 0 && WORD_BEFORE.test(before[from - 1])) continue
    const query = before.slice(from + 1)
    if (query.length > 40 || query.includes('\n')) continue
    if (sigil === ':' ? !/^[\p{L}\p{N}_+-]{2,}$/u.test(query) : query.includes(sigil)) continue
    return { sigil, from, query }
  }
  return null
}

/** 커서 바로 앞이 쓰는 중인 @이름이면 그 자리와 글자 */
export function mentionQuery(text: string, caret: number): { from: number; query: string } | null {
  const q = triggerQuery(text, caret)
  return q?.sigil === '@' ? { from: q.from, query: q.query } : null
}

export function filterCands(cands: MentionCand[], query: string): MentionCand[] {
  const q = query.toLowerCase()
  const starts = cands.filter((c) => c.name.toLowerCase().startsWith(q))
  // 이름을 다 쓰고 글을 이어 쓰는 중이면 후보를 내지 않는다
  if (q.includes(' ') && starts.length === 0) return []
  const rest = q ? cands.filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q)) : []
  return [...starts, ...rest].slice(0, 8)
}

interface GroupDialogProps {
  group: ChatGroup | null
  members: MemberInfo[]
  canWrite: boolean
  onSave(name: string, users: string[]): Promise<boolean>
  onDelete(): Promise<void>
  onClose(): void
}

export function GroupDialog({ group, members, canWrite, onSave, onDelete, onClose }: GroupDialogProps) {
  const [name, setName] = useState(group?.name ?? '')
  const [users, setUsers] = useState(() => new Set(group?.members.map((m) => m.user) ?? []))
  const [busy, setBusy] = useState(false)
  const toggle = (u: string) =>
    setUsers((old) => {
      const next = new Set(old)
      if (!next.delete(u)) next.add(u)
      return next
    })
  const valid = name.trim().length > 0 && !/[\s@]/.test(name.trim())
  return (
    <div className="overlay" onMouseDown={onClose}>
      <form
        className="dialog"
        role="dialog"
        aria-label={t('User group')}
        data-testid="group-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault()
          if (!valid || busy) return
          setBusy(true)
          void onSave(name.trim(), [...users]).then((ok) => (ok ? onClose() : setBusy(false)))
        }}
      >
        <h2>{group ? t('Edit user group') : t('Create user group')}</h2>
        <p className="faint">{t('Write @groupname in a message to notify every member of the group. Groups are visible to all workspace members.')}</p>
        <label className="dialog-field">
          {t('Name (no spaces)')}
          <input className="search" data-testid="group-name" autoFocus maxLength={40} disabled={!canWrite} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('e.g. devteam')} />
        </label>
        <PeoplePicker
          people={members}
          picked={[...users]}
          onToggle={toggle}
          disabled={!canWrite}
          empty={t('No members yet.')}
          testid="group-members"
          alwaysSearch
          itemTestid="group-member"
        />
        <div className="dialog-actions">
          {canWrite && (
            <button type="submit" className="primary" data-testid="group-save" disabled={!valid || busy}>
              {t('Save')}
            </button>
          )}
          {group && canWrite && (
            <button
              type="button"
              data-testid="group-delete"
              onClick={() => {
                if (window.confirm(t('Delete group @{name}? Mentions already sent will stay.', { name: group.name }))) void onDelete().then(onClose)
              }}
            >
              {t('Delete group')}
            </button>
          )}
          <button type="button" className="ghost" onClick={onClose}>
            {t('Close')}
          </button>
        </div>
      </form>
    </div>
  )
}

function when(ms: number): string {
  const d = new Date(ms)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === new Date().toDateString()) return hm
  if (getLang() !== 'ko') return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${hm}`
  return `${d.getMonth() + 1}.${d.getDate()} ${hm}`
}

/** 나를 멘션한 글과 알림을 켠 스레드. 누르면 그 메시지로 간다 */
export function ActivityView({ activity, channels, onOpen, onClose }: { activity: ChatActivity; channels: ChannelInfo[]; onOpen(m: ChatMessage): void; onClose(): void }) {
  const nameOf = (id: string) => {
    const c = channels.find((x) => x.id === id)
    return c ? (c.kind === 'public' ? `#${c.name}` : channelTitle(c)) : ''
  }
  const line = (m: ChatMessage) => (m.deleted ? t('This message was deleted.') : (m.text || `📎 ${m.files.map((f) => f.name).join(', ')}`).replace(/\s+/g, ' ').slice(0, 200))
  return (
    <>
      <div className="chat-head">
        <strong>{t('Mentions & threads')}</strong>
        <span className="faint">{t('Messages that mention you and threads you follow')}</span>
        <button className="ghost" onClick={onClose}>
          {t('Close')}
        </button>
      </div>
      <div className="activity" data-testid="activity">
        <h3>{t('Mentions of you')}</h3>
        <ul>
          {activity.mentions.map((m) => (
            <li key={m.id} data-testid="activity-mention" onClick={() => onOpen(m)}>
              <div className="faint">
                {nameOf(m.channel)} · {m.authorName || t('(no name)')} · {when(m.at)}
                {m.thread && ` · ${t('Thread')}`}
              </div>
              <div>{line(m)}</div>
            </li>
          ))}
          {activity.mentions.length === 0 && <li className="empty faint">{t('Nothing yet. Messages that use @yourname, a @group you are in, or @channel will show up here.')}</li>}
        </ul>
        <h3>{t('Followed threads')}</h3>
        <ul>
          {activity.threads.map((th) => (
            <li key={th.root.id} data-testid="activity-thread" onClick={() => onOpen(th.root)}>
              <div className="faint">
                {nameOf(th.root.channel)} · {th.root.authorName || t('(no name)')} · {t('{count} replies', { count: th.root.replies })} · {t('Last {time}', { time: when(th.lastAt) })}
                {th.unread > 0 && <span className="badge">{th.unread}</span>}
              </div>
              <div>{line(th.root)}</div>
            </li>
          ))}
          {activity.threads.length === 0 && <li className="empty faint">{t('Threads you started, replied to, or were mentioned in, and threads you turned notifications on for, show up here.')}</li>}
        </ul>
      </div>
    </>
  )
}

// ---- 첨부 ----

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)}KB`
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

/** 붙여넣거나 끌어다 놓은 파일을 올려 둔다. 화면에서 바이트로 건너가므로 10MB까지 */
export const MAX_DROP_BYTES = 10 * 1024 * 1024

export async function stageDropped(ws: string, file: File): Promise<StagedFile> {
  if (file.size > MAX_DROP_BYTES) throw new Error(t('Dropped or pasted files can be up to 10MB. Choose larger files with the 📎 button.'))
  const bytes = new Uint8Array(await file.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return cmd('chat.stageFile', { ws, name: file.name || t('Pasted file'), type: file.type || undefined, data: btoa(bin) })
}

/** 입력창 아래에 보이는, 올려 둔 첨부 */
export function StagedList({ files, onRemove }: { files: StagedFile[]; onRemove(id: string): void }) {
  if (files.length === 0) return null
  return (
    <ul className="staged" data-testid="staged">
      {files.map((f) => (
        <li key={f.id} className="file-chip">
          {f.thumb ? <img src={`data:image/jpeg;base64,${f.thumb}`} alt="" /> : <span aria-hidden>📄</span>}
          <span className="file-name">{f.name}</span>
          <span className="faint">{sizeText(f.size)}</span>
          <button type="button" title={t('Remove attachment')} aria-label={t('Remove attachment {name}', { name: f.name })} onClick={() => onRemove(f.id)}>
            ×
          </button>
        </li>
      ))}
    </ul>
  )
}

interface FilesProps {
  ws: string
  message: string
  files: ChatFile[]
  flash(text: string): void
  onError(e: unknown): void
}

/** 메시지의 첨부. 그림은 썸네일을 보여 주고 누르면 원본을 받아 크게 본다. 다른 파일은 저장만 한다 */
export function MessageFiles({ ws, message, files, flash, onError }: FilesProps) {
  const [busy, setBusy] = useState<number | null>(null)
  const [view, setView] = useState<{ index: number; src: string } | null>(null)
  useEffect(() => {
    if (!view) return
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setView(null)
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [view])
  if (files.length === 0) return null
  const run = async (index: number, fn: () => Promise<void>) => {
    if (busy !== null) return
    setBusy(index)
    try {
      await fn()
    } catch (e) {
      onError(e)
    } finally {
      setBusy(null)
    }
  }
  const save = (index: number) =>
    run(index, async () => {
      const r = await cmd('chat.saveFile', { ws, message, index })
      if (r.saved) flash(t('Saved the file'))
    })
  const open = (index: number) =>
    run(index, async () => {
      const r = await cmd('chat.fileData', { ws, message, index })
      if (r) setView({ index, src: `data:${r.type};base64,${r.data}` })
      else flash(t('This file cannot be viewed in the app. Save it and open it instead.'))
    })
  return (
    <ul className="msg-files" data-testid="files">
      {files.map((f, i) => (
        <li key={i} className={`file-chip${f.image ? ' image' : ''}`} data-testid="file" data-state={busy === i ? 'fetching' : f.state}>
          {f.image && f.thumb ? (
            <button type="button" className="file-thumb" title={t('View larger')} aria-label={t('View {name} larger', { name: f.name })} data-testid="file-open" onClick={() => void open(i)}>
              <img src={`data:image/jpeg;base64,${f.thumb}`} alt={f.name} />
            </button>
          ) : (
            <span aria-hidden>{f.image ? '🖼️' : '📄'}</span>
          )}
          <span className="file-name">{f.name}</span>
          <span className="faint">
            {sizeText(f.size)}
            {busy === i || f.state === 'fetching' ? ` · ${t('Downloading…')}` : f.state === 'missing' ? ` · ${t('Not downloaded')}` : ''}
          </span>
          {f.image && !f.thumb && (
            <IconButton icon="eye" label={t('View')} data-testid="file-open" disabled={busy !== null} onClick={() => void open(i)} />
          )}
          <IconButton icon="download" label={t('Save')} data-testid="file-save" disabled={busy !== null} onClick={() => void save(i)} />
        </li>
      ))}
      {view && (
        <li className="lightbox" role="dialog" aria-label={t('Image viewer')} data-testid="lightbox" onClick={() => setView(null)}>
          <img src={view.src} alt={files[view.index]?.name ?? ''} />
          <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
            <span>{files[view.index]?.name}</span>
            <IconButton icon="download" label={t('Save')} onClick={() => void save(view.index)} />
            <IconButton icon="close" label={t('Close')} data-testid="lightbox-close" onClick={() => setView(null)} />
          </div>
        </li>
      )}
    </ul>
  )
}

/** 접속 중 표시: 초록(켜져 있음), 노랑 테두리(자리 비움), 빈 원(꺼져 있거나 연결되지 않음) */
export function PresenceDot({ presence, meeting }: { presence: 'on' | 'away' | undefined; meeting?: boolean }) {
  // 회의 중(일정에 따라)은 켜져 있을 때만 보인다
  const state = presence && meeting ? 'meeting' : (presence ?? 'off')
  const label = state === 'meeting' ? t('In a meeting') : presence === 'on' ? t('Online') : presence === 'away' ? t('Away') : t('Offline or not connected')
  return <span className={`presence ${state}`} data-testid="presence" data-presence={state} title={label} aria-label={label} role="img" />
}
