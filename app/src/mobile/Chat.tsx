// 폰의 채팅 탭: 워크스페이스 고르기 → 채널 목록(읽지 않은 수) → 채널(메시지·답글 보기, 글·사진 보내기)
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ChatMessage, ChatPage } from '../shared/api'
import { t } from '../shared/i18n'
import type { MobilePerson, MobileTags } from '../shared/mobileWire'
import { channelTitle, mentionCands, refCands } from '../shared/tags'
import { emojiGroups } from '../shared/emoji'
import { FlowView, FormCard, FormSheet } from './Forms'
import { Md } from './md'
import { clock, Composer, Head, Icon, SheetHead, size, useApp, useAttach } from './ui'

export type Ws = { id: string; name: string; active: boolean; unread: number; mentions: number }
type Ch = { id: string; kind: 'public' | 'private' | 'dm'; name: string; unread: number; mentions: number; lastAt: number; canPost: boolean; ready: boolean; archived: boolean; description: string }
export type ChatTarget = { ws: string; channel: string; thread?: string; n: number }

const WS_KEY = 'krillspace-mobile-ws'
/** 목록을 접어 둘 때 보이는 DM 수(읽지 않은 DM은 늘 보인다) */
const DM_SHOWN = 8
/** 채널과 DM이 이만큼 넘으면 목록 위에 찾기 칸 */
const FIND_FROM = 12

export function useWorkspaces(): Ws[] {
  const { client, state, fail } = useApp()
  const [list, setList] = useState<Ws[]>([])
  const load = useCallback(() => void client.call<Ws[]>({ m: 'workspaces' }).then(setList, fail), [client, fail])
  useEffect(() => {
    if (state === 'ready') load()
  }, [state, load])
  useEffect(
    () =>
      client.onEvent((e) => {
        if (e.ev === 'ws.changed' || e.ev === 'chat.changed') load()
      }),
    [client, load],
  )
  return list
}

/** 입력 칸의 @·# 후보(사람·그룹, 채널·공유 노트). 채팅을 열 때와 바뀌었을 때 읽는다 */
function useTags(ws: string, channels: Ch[]) {
  const { client, state, fail } = useApp()
  const [got, setGot] = useState<MobileTags>()
  const load = useCallback(() => void client.call<MobileTags>({ m: 'tags', ws }).then(setGot, fail), [client, ws, fail])
  useEffect(() => {
    if (state === 'ready') load()
  }, [state, load])
  useEffect(() => client.onEvent((e) => e.ev === 'ws.changed' && (e.data as { ws?: string }).ws === ws && load()), [client, ws, load])
  return useMemo(() => ({ people: mentionCands(got?.members ?? [], got?.groups ?? []), refs: refCands(channels, got?.notes ?? []) }), [got, channels])
}

export function ChatTab({ target, workspaces }: { target?: ChatTarget; workspaces: Ws[] }) {
  const { client, state, fail } = useApp()
  const [ws, setWs] = useState(() => localStorage.getItem(WS_KEY) ?? '')
  const [channels, setChannels] = useState<Ch[]>([])
  const [open, setOpen] = useState<{ channel: string; thread?: string } | null>(null)
  useEffect(() => {
    if (workspaces.length && !workspaces.some((w) => w.id === ws)) setWs((workspaces.find((w) => w.active) ?? workspaces[0]).id)
  }, [workspaces, ws])
  useEffect(() => {
    if (!target) return
    setWs(target.ws)
    setOpen({ channel: target.channel, thread: target.thread })
  }, [target])
  const current = workspaces.find((w) => w.id === ws)
  const load = useCallback(() => {
    if (!current?.active) return setChannels([])
    void client.call<Ch[]>({ m: 'channels', ws }).then(setChannels, fail)
  }, [client, ws, current?.active, fail])
  useEffect(() => {
    if (ws) localStorage.setItem(WS_KEY, ws)
    if (state === 'ready') load()
  }, [ws, state, load])
  useEffect(
    () =>
      client.onEvent((e) => {
        if (e.ev === 'chat.changed' && (e.data as { ws?: string }).ws === ws) load()
      }),
    [client, ws, load],
  )
  const [q, setQ] = useState('')
  const [allDms, setAllDms] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const [dmPick, setDmPick] = useState(false)
  useEffect(() => (setQ(''), setAllDms(false), setShowArchived(false)), [ws])
  const startDm = (users: string[]) =>
    client.call<{ id: string }>({ m: 'openDm', ws, users }).then((r) => {
      setDmPick(false)
      load()
      setOpen({ channel: r.id })
    }, fail)
  const ch = open && channels.find((c) => c.id === open.channel)
  if (open && ws)
    return open.thread ? (
      <ThreadView key={open.thread} channels={channels} ws={ws} root={open.thread} canPost={!ch?.archived} title={ch ? chName(ch) : ''} onBack={() => setOpen({ channel: open.channel })} />
    ) : (
      <ChannelView key={open.channel} channels={channels} ws={ws} ch={ch ?? undefined} channel={open.channel} onBack={() => (setOpen(null), load())} onThread={(id) => setOpen({ channel: open.channel, thread: id })} />
    )
  // 채널(만든 차례) → 보관된 채널(접어 둠) → DM(최근 대화 차례, 몇 개만 보이고 나머지는 접어 둠). 찾을 때는 모두 펼친다
  const low = q.trim().toLowerCase()
  const hit = (c: Ch) => !low || c.name.toLowerCase().includes(low)
  const live = channels.filter((c) => c.kind !== 'dm' && !c.archived && hit(c))
  const archived = channels.filter((c) => c.kind !== 'dm' && c.archived && hit(c))
  const dms = channels.filter((c) => c.kind === 'dm' && hit(c)).sort((a, b) => b.lastAt - a.lastAt)
  const dmShown = low || allDms ? dms : dms.filter((c, i) => i < DM_SHOWN || c.unread > 0)
  const row = (c: Ch) => (
    <li key={c.id}>
      <button className={c.unread ? 'm-bold' : ''} onClick={() => setOpen({ channel: c.id })} data-testid={c.kind === 'dm' ? 'm-dm' : 'm-channel'}>
        <span className="m-ch-mark">{c.kind === 'dm' ? '@' : c.kind === 'private' ? '🔒' : '#'}</span>
        <span className="m-row-title">{c.name}</span>
        {c.mentions > 0 ? <span className="m-badge hot">{c.mentions}</span> : c.unread > 0 ? <span className="m-badge">{c.unread}</span> : null}
      </button>
    </li>
  )
  return (
    <>
      <Head>
        {workspaces.length > 1 ? (
          <select className="m-project" value={ws} aria-label={t('Workspace')} onChange={(e) => setWs(e.target.value)}>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
                {w.unread ? ` (${w.unread})` : ''}
              </option>
            ))}
          </select>
        ) : (
          <span className="m-project">{current?.name}</span>
        )}
      </Head>
      <main className="m-list" data-testid="m-channels">
        {workspaces.length === 0 && <p className="m-faint m-pad">{t('No workspace yet. Create or join one on your PC.')}</p>}
        {current && !current.active && <p className="m-faint m-pad">{t('This workspace is not open on the PC yet.')}</p>}
        {channels.length >= FIND_FROM && (
          <div className="m-search">
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Find a channel or DM')} data-testid="m-channels-q" />
          </div>
        )}
        <ul>
          {live.length > 0 && <li className="m-sec">{t('Channels')}</li>}
          {live.map(row)}
          {archived.length > 0 &&
            (low || showArchived ? (
              <>
                <li className="m-sec">{t('Archived channels')}</li>
                {archived.map(row)}
              </>
            ) : (
              <li>
                <button className="m-fold" onClick={() => setShowArchived(true)} data-testid="m-archived-more">
                  {t('Archived channels ({count})', { count: archived.length })}
                </button>
              </li>
            ))}
          {current?.active && (
            <li className="m-sec m-sec-row">
              <span>{t('Direct messages')}</span>
              <button className="m-icon-btn" aria-label={t('Start a DM')} title={t('Start a DM')} onClick={() => setDmPick(true)} data-testid="m-dm-add">
                <Icon name="plus" size={18} />
              </button>
            </li>
          )}
          {dmShown.map(row)}
          {!low && dms.length > dmShown.length && (
            <li>
              <button className="m-fold" onClick={() => setAllDms(true)} data-testid="m-dm-more">
                {t('Show {count} more', { count: dms.length - dmShown.length })}
              </button>
            </li>
          )}
          {!low && allDms && dms.length > DM_SHOWN && (
            <li>
              <button className="m-fold" onClick={() => setAllDms(false)}>
                {t('Show less')}
              </button>
            </li>
          )}
          {low && !live.length && !archived.length && !dms.length && <li className="m-faint m-pad">{t('No matches')}</li>}
        </ul>
      </main>
      {dmPick && ws && <DmSheet ws={ws} onStart={startDm} onClose={() => setDmPick(false)} />}
    </>
  )
}

const chName = (c: Ch) => (c.kind === 'dm' ? c.name : `# ${c.name}`)

/** 새로 읽은 쪽(최근)을 받아, 앞서 더 불러 둔 옛 메시지는 지킨다 */
function merge(prev: ChatMessage[], fresh: ChatMessage[]): ChatMessage[] {
  if (!fresh.length) return prev
  const at = prev.findIndex((m) => m.id === fresh[0].id)
  return at > 0 ? [...prev.slice(0, at), ...fresh] : fresh
}

function ChannelView({ channels, ws, ch, channel, onBack, onThread }: { channels: Ch[]; ws: string; ch?: Ch; channel: string; onBack(): void; onThread(id: string): void }) {
  const { client, state, fail } = useApp()
  const [msgs, setMsgs] = useState<ChatMessage[]>([])
  const [more, setMore] = useState(false)
  const box = useRef<HTMLElement>(null)
  const stick = useRef(true)
  const load = useCallback(() => {
    void client.call<ChatPage>({ m: 'messages', ws, channel }).then((p) => {
      setMsgs((prev) => merge(prev, p.messages))
      setMore((m) => m || p.more)
      void client.call({ m: 'markRead', ws, channel }).catch(() => undefined)
    }, fail)
  }, [client, ws, channel, fail])
  // 다시 붙으면(폰에서 앱으로 돌아오면) 새로 읽는다
  useEffect(() => {
    if (state === 'ready') load()
  }, [state, load])
  useEffect(
    () =>
      client.onEvent((e) => {
        const d = e.data as { ws?: string; channel?: string }
        if (e.ev === 'chat.changed' && d.ws === ws && (!d.channel || d.channel === channel)) load()
      }),
    [client, ws, channel, load],
  )
  const older = () => {
    if (!msgs.length) return
    const el = box.current
    const before = el ? el.scrollHeight - el.scrollTop : 0
    void client.call<ChatPage>({ m: 'messages', ws, channel, before: msgs[0].id }).then((p) => {
      stick.current = false
      setMsgs((prev) => [...p.messages.filter((m) => !prev.some((x) => x.id === m.id)), ...prev])
      setMore(p.more)
      requestAnimationFrame(() => el && (el.scrollTop = el.scrollHeight - before))
    }, fail)
  }
  useLayoutEffect(() => {
    const el = box.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [msgs])
  const attach = useAttach(useMemo(() => ({ to: 'chat' as const, ws }), [ws]))
  const canPost = !!ch && ch.ready && !ch.archived && ch.canPost
  const tags = useTags(ws, channels)
  const [forms, setForms] = useState(false)
  const nameOf = useNameOf(channels)
  const send = (text: string, files: string[]) => {
    stick.current = true
    return client.call<ChatMessage>({ m: 'post', ws, channel, text, ...(files.length ? { files } : {}) }).then(load, (e) => {
      fail(e)
      throw e
    })
  }
  return (
    <>
      <Head back={onBack} title={ch ? chName(ch) : ''} />
      <main
        className="m-conv m-chat"
        ref={box}
        data-testid="m-messages"
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
      >
        {more && (
          <button className="m-more" onClick={older}>
            {t('Earlier messages')}
          </button>
        )}
        {ch && !ch.ready && <p className="m-faint m-pad">{t("This channel isn't ready on the PC yet (waiting for its key).")}</p>}
        {msgs.map((m) => (
          <Message key={m.id} ws={ws} m={m} nameOf={nameOf} onThread={onThread} canReact={!!ch?.canPost && !ch.archived} />
        ))}
      </main>
      {ch?.archived ? (
        <p className="m-faint m-pad m-center">{t('This channel is archived.')}</p>
      ) : (
        <Composer placeholder={canPost ? t('Message {name}', { name: ch ? chName(ch) : '' }) : t('Only channel managers can post here. Reply in threads.')} disabled={!canPost} attach={attach} tags={tags} actions={[formAction(() => setForms(true))]} onSend={send} />
      )}
      {forms && <FormSheet place={{ ws, channel, nameOf }} onClose={() => setForms(false)} onSent={() => ((stick.current = true), setForms(false), load())} />}
    </>
  )
}

const formAction = (run: () => void) => ({ key: 'form', label: t('Send a form'), keys: 'form approval request 양식 승인 신청 보고', icon: 'form', run }) // i18n-ok

const useNameOf = (channels: Ch[]) =>
  useCallback(
    (id: string) => {
      const c = channels.find((x) => x.id === id)
      return c && channelTitle(c)
    },
    [channels],
  )

function ThreadView({ channels, ws, root, title, canPost, onBack }: { channels: Ch[]; ws: string; root: string; title: string; canPost: boolean; onBack(): void }) {
  const { client, state, fail } = useApp()
  const [msgs, setMsgs] = useState<ChatMessage[]>([])
  const box = useRef<HTMLElement>(null)
  const load = useCallback(() => void client.call<ChatMessage[]>({ m: 'chatThread', ws, message: root }).then(setMsgs, fail), [client, ws, root, fail])
  // 다시 붙으면(폰에서 앱으로 돌아오면) 새로 읽는다
  useEffect(() => {
    if (state === 'ready') load()
  }, [state, load])
  useEffect(
    () =>
      client.onEvent((e) => {
        const d = e.data as { ws?: string; thread?: string }
        if (e.ev === 'chat.changed' && d.ws === ws && (!d.thread || d.thread === root)) load()
      }),
    [client, ws, root, load],
  )
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [msgs.length])
  const channel = msgs[0]?.channel
  const tags = useTags(ws, channels)
  const [forms, setForms] = useState(false)
  const nameOf = useNameOf(channels)
  const attach = useAttach(useMemo(() => ({ to: 'chat' as const, ws }), [ws]))
  const send = (text: string, files: string[]) =>
    client.call({ m: 'post', ws, channel: channel!, thread: root, text, ...(files.length ? { files } : {}) }).then(load, (e) => {
      fail(e)
      throw e
    })
  return (
    <>
      <Head back={onBack} title={`${t('Thread')} · ${title}`} />
      <main className="m-conv m-chat" ref={box}>
        {msgs.map((m, i) => (
          <div key={m.id} className={i === 0 ? 'm-thread-root' : ''}>
            <Message ws={ws} m={m} nameOf={nameOf} canReact={canPost} />
          </div>
        ))}
      </main>
      <Composer placeholder={t('Reply')} disabled={!canPost || !channel} attach={attach} tags={tags} actions={[formAction(() => setForms(true))]} onSend={send} />
      {forms && channel && <FormSheet place={{ ws, channel, thread: root, nameOf }} onClose={() => setForms(false)} onSent={() => (setForms(false), load())} />}
    </>
  )
}

/** 한 번에 그리는 사람 수. 더 있으면 이름으로 찾는다 */
const DM_LIST = 50
const DM_MAX = 8

/** DM 시작: 이름으로 찾아 8명까지 고른다(여럿이면 단체 대화). 이미 있는 대화면 그것이 열린다 */
function DmSheet({ ws, onStart, onClose }: { ws: string; onStart(users: string[]): Promise<void>; onClose(): void }) {
  const { client, fail } = useApp()
  const [people, setPeople] = useState<MobilePerson[] | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    client.call<MobileTags>({ m: 'tags', ws }).then((r) => live && setPeople(r.members.filter((m) => !m.me).sort((a, b) => a.name.localeCompare(b.name))), fail)
    return () => void (live = false)
  }, [client, ws, fail])
  const low = q.trim().toLowerCase()
  const hits = (people ?? []).filter((p) => !low || p.name.toLowerCase().includes(low))
  const nameOf = (u: string) => people?.find((p) => p.user === u)?.name ?? ''
  const flip = (u: string) => setPicked((x) => (x.includes(u) ? x.filter((y) => y !== u) : x.length >= DM_MAX ? x : [...x, u]))
  const go = () => {
    if (!picked.length || busy) return
    setBusy(true)
    void onStart(picked).finally(() => setBusy(false))
  }
  return createPortal(
    <div className="m-sheet-back" onClick={onClose}>
      <div className="m-sheet" role="dialog" aria-label={t('Start a DM')} onClick={(e) => e.stopPropagation()} data-testid="m-dm-sheet">
        <SheetHead title={t('Start a DM')} onClose={onClose} />
        <p>{t('Search by name and pick up to 8 people. With several people it becomes a group conversation.')}</p>
        {picked.length > 0 && (
          <div className="m-toggles m-dm-picked">
            {picked.map((u) => (
              <button key={u} className="on" onClick={() => flip(u)} aria-label={t('Remove {name}', { name: nameOf(u) })}>
                {nameOf(u)} ✕
              </button>
            ))}
          </div>
        )}
        <div className="m-search m-sheet-find">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Find a person')} data-testid="m-dm-q" />
        </div>
        <div className="m-pick" data-testid="m-dm-people">
          {people && !people.length && <p className="m-faint">{t('No other members yet.')}</p>}
          {low && people?.length !== 0 && !hits.length && <p className="m-faint">{t('No matches')}</p>}
          {hits.slice(0, DM_LIST).map((p) => {
            const on = picked.includes(p.user)
            return (
              <button key={p.user} aria-pressed={on} disabled={!on && picked.length >= DM_MAX} onClick={() => flip(p.user)} data-testid="m-dm-person">
                {on ? <Icon name="check" size={20} /> : <span className="m-check-off" />}
                <span>{p.name}</span>
              </button>
            )
          })}
          {hits.length > DM_LIST && <p className="m-faint">{t('{count} more. Type a name to find them.', { count: hits.length - DM_LIST })}</p>}
        </div>
        <button className="m-btn m-wide" disabled={!picked.length || busy} onClick={go} data-testid="m-dm-open">
          {t('Open conversation')}
        </button>
      </div>
    </div>,
    document.body,
  )
}

/** 이모지 반응을 고르는 아래 창. 자주 쓰는 것이 맨 위 */
function ReactSheet({ onPick, onClose }: { onPick(emoji: string): void; onClose(): void }) {
  return (
    <div className="m-sheet-back" onClick={onClose}>
      <div className="m-sheet" role="dialog" aria-label={t('Pick an emoji')} onClick={(e) => e.stopPropagation()} data-testid="m-react-sheet">
        <SheetHead title={t('Pick an emoji')} onClose={onClose} />
        {emojiGroups().map(([label, list]) => (
          <div key={label}>
            <div className="m-faint m-emoji-label">{label}</div>
            <div className="m-emoji-grid">
              {list.map((e) => (
                <button key={e} onClick={() => onPick(e)}>
                  {e}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function Message({ ws, m, nameOf, onThread, canReact }: { ws: string; m: ChatMessage; nameOf(channel: string): string | undefined; onThread?(id: string): void; canReact?: boolean }) {
  const { client, fail } = useApp()
  const [big, setBig] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  // 반응은 PC에서 쓰고, 바뀌면 chat.changed로 목록이 다시 읽힌다
  const react = (emoji: string, on: boolean) => void client.call({ m: 'react', ws, message: m.id, emoji, on }).catch(fail)
  const show = (index: number) =>
    void client.call<{ type: string; data: string } | null>({ m: 'chatImage', ws, message: m.id, index }).then((r) => (r ? setBig(`data:${r.type};base64,${r.data}`) : fail(new Error(t('This picture is too large to show on the phone.')))), fail)
  const tags = useMemo(() => ({ names: m.mentionNames, refs: m.refs }), [m])
  return (
    <article className={`m-msg${m.mentionsMe ? ' me' : ''}`} data-testid="m-message">
      <div className="m-msg-head">
        <strong>{m.authorName}</strong>
        <span className="m-faint">{clock(m.at)}</span>
        {m.edited && <span className="m-faint">{t('(edited)')}</span>}
        {m.pinned && <span className="m-faint">📌</span>}
      </div>
      {m.deleted ? (
        <p className="m-faint">{t('This message was deleted.')}</p>
      ) : m.form ? (
        <>
          {m.flow?.note && <p className="m-pre">{m.flow.note}</p>}
          <FormCard form={m.form} />
        </>
      ) : m.text ? (
        <Md text={m.text} tags={tags} />
      ) : null}
      {!m.deleted && m.flow && <FlowView ws={ws} message={m.id} flow={m.flow} form={m.form} nameOf={nameOf} />}
      {m.files.length > 0 && (
        <div className="m-files">
          {m.files.map((f, i) =>
            f.image && f.thumb ? (
              <button key={i} className="m-thumb" aria-label={f.name} onClick={() => show(i)}>
                <img src={`data:image/jpeg;base64,${f.thumb}`} alt={f.name} />
              </button>
            ) : (
              <span key={i} className="m-chip ok" title={t('Open it on the PC')}>
                <Icon name="file" size={16} />
                <span className="m-chip-name">{f.name}</span>
                <span className="m-faint">{size(f.size)}</span>
              </span>
            ),
          )}
        </div>
      )}
      {(m.reactions.length > 0 || (canReact && !m.deleted)) && (
        <div className="m-reacts">
          {m.reactions.map((r) => (
            <button key={r.emoji} className={`m-react${r.mine ? ' mine' : ''}`} title={r.names.join(', ')} aria-pressed={r.mine} disabled={!canReact} onClick={() => react(r.emoji, !r.mine)} data-testid="m-react">
              {r.emoji} {r.count}
            </button>
          ))}
          {canReact && !m.deleted && (
            <button className="m-react m-react-add" aria-label={t('Add reaction')} title={t('Add reaction')} onClick={() => setPicking(true)} data-testid="m-react-add">
              <Icon name="smile" size={16} />
            </button>
          )}
        </div>
      )}
      {/* 글 목록(스크롤 칸) 안에 두면 폰 브라우저가 창을 그 칸에 가둬 입력 칸·아래 탭에 가린다: 문서 맨 위로 뺀다 */}
      {picking && createPortal(<ReactSheet onPick={(e) => (setPicking(false), react(e, !m.reactions.some((r) => r.emoji === e && r.mine)))} onClose={() => setPicking(false)} />, document.body)}
      {onThread && m.replies > 0 && (
        <button className="m-replies" onClick={() => onThread(m.id)}>
          {t('{n} replies', { n: m.replies })}
        </button>
      )}
      {onThread && m.replies === 0 && !m.deleted && (
        <button className="m-replies quiet" onClick={() => onThread(m.id)}>
          {t('Reply')}
        </button>
      )}
      {big &&
        createPortal(
          <div className="m-viewer" onClick={() => setBig(null)}>
            <img src={big} alt="" />
          </div>,
          document.body,
        )}
    </article>
  )
}
