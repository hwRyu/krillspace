// 폰의 채팅 탭: 워크스페이스 고르기 → 채널 목록(읽지 않은 수) → 채널(메시지·답글 보기, 글·사진 보내기)
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChatMessage, ChatPage } from '../shared/api'
import { t } from '../shared/i18n'
import type { MobileTags } from '../shared/mobileWire'
import { channelTitle, mentionCands, refCands } from '../shared/tags'
import { FlowView, FormCard, FormSheet } from './Forms'
import { Md } from './md'
import { clock, Composer, Head, Icon, size, useApp, useAttach } from './ui'

export type Ws = { id: string; name: string; active: boolean; unread: number; mentions: number }
type Ch = { id: string; kind: 'public' | 'private' | 'dm'; name: string; unread: number; mentions: number; lastAt: number; canPost: boolean; ready: boolean; archived: boolean; description: string }
export type ChatTarget = { ws: string; channel: string; thread?: string; n: number }

const WS_KEY = 'krillspace-mobile-ws'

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
  const ch = open && channels.find((c) => c.id === open.channel)
  if (open && ws)
    return open.thread ? (
      <ThreadView key={open.thread} channels={channels} ws={ws} root={open.thread} canPost={!ch?.archived} title={ch ? chName(ch) : ''} onBack={() => setOpen({ channel: open.channel })} />
    ) : (
      <ChannelView key={open.channel} channels={channels} ws={ws} ch={ch ?? undefined} channel={open.channel} onBack={() => (setOpen(null), load())} onThread={(id) => setOpen({ channel: open.channel, thread: id })} />
    )
  const sorted = [...channels.filter((c) => c.kind !== 'dm'), ...channels.filter((c) => c.kind === 'dm').sort((a, b) => b.lastAt - a.lastAt)]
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
        <ul>
          {sorted.map((c) => (
            <li key={c.id}>
              <button className={c.unread ? 'm-bold' : ''} onClick={() => setOpen({ channel: c.id })}>
                <span className="m-ch-mark">{c.kind === 'dm' ? '@' : c.kind === 'private' ? '🔒' : '#'}</span>
                <span className="m-row-title">{c.name}</span>
                {c.mentions > 0 ? <span className="m-badge hot">{c.mentions}</span> : c.unread > 0 ? <span className="m-badge">{c.unread}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      </main>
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
          <Message key={m.id} ws={ws} m={m} nameOf={nameOf} onThread={onThread} />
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
            <Message ws={ws} m={m} nameOf={nameOf} />
          </div>
        ))}
      </main>
      <Composer placeholder={t('Reply')} disabled={!canPost || !channel} attach={attach} tags={tags} actions={[formAction(() => setForms(true))]} onSend={send} />
      {forms && channel && <FormSheet place={{ ws, channel, thread: root, nameOf }} onClose={() => setForms(false)} onSent={() => (setForms(false), load())} />}
    </>
  )
}

function Message({ ws, m, nameOf, onThread }: { ws: string; m: ChatMessage; nameOf(channel: string): string | undefined; onThread?(id: string): void }) {
  const { client, fail } = useApp()
  const [big, setBig] = useState<string | null>(null)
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
      {m.reactions.length > 0 && (
        <div className="m-reacts">
          {m.reactions.map((r) => (
            <span key={r.emoji} className={`m-react${r.mine ? ' mine' : ''}`} title={r.names.join(', ')}>
              {r.emoji} {r.count}
            </span>
          ))}
        </div>
      )}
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
      {big && (
        <div className="m-viewer" onClick={() => setBig(null)}>
          <img src={big} alt="" />
        </div>
      )}
    </article>
  )
}
