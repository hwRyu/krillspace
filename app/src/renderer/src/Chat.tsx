// 채팅 화면: 사이드바(워크스페이스, 채널)와 본문(메시지, 스레드). 상태는 useChat 하나가 들고 둘이 나눠 쓴다.
// 메시지의 글은 그대로(글자로만) 그린다. 다른 기기가 보낸 글을 HTML이나 마크다운으로 해석하지 않는다.
import { TagRulesButton } from './TagPicker'
import { askAgent, missedPrompt, openBoard, openChannelAi } from './agentAsk'
import { TeamPromptItems } from './AiSettings'
import { AiMenu } from './AiMenu'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { getDragLink, hasDragLink } from './dragLink'
import type { ChannelInfo, ChannelTabInfo, ChatActivity, ChatGroup, ChatMessage, ChatNotifyMode, ChatPage, ChatPin, ChatRef, ChatSection, MemberInfo, StagedFile, WorkspaceInfo, WorkspacePhase, WsNoteFolder, WsNoteInfo } from '../../shared/api'
import { findMentions } from '../../shared/mentions'
import { getLang, t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { Help, Icon, IconButton } from './Icon'
import { usePins } from './pins'
import { ChannelDialog, type ChannelTab } from './ChannelDialog'
import { ChannelTabBar, ChannelTabDialog, tabNotes } from './ChannelTabs'
import { PluginPanel } from './PluginPanel'
import type { PluginInfo } from '../../shared/plugins'
import { ComposerPluginButton, PluginPickDialog } from './WorkPlugins'
import { PeoplePicker } from './PeoplePicker'
import { Tour, useTour, type TourStep } from './Tour'
import { ActivityView, channelTitle, PresenceDot, emojiCands, EmojiPicker, filterCands, GroupDialog, mentionCands, MessageFiles, refCands, StagedList, stageDropped, triggerQuery, type MentionCand } from './ChatExtras'
import { SharedNoteView } from './SharedNote'
import { EventSharePicker } from './EventShare'
import { FormCard, FormPicker, MessageFlowView, type FormCtx } from './Forms'
import { isEventPost, NotePicker, RSVP, RsvpDialog } from './MessageActions'
import type { NoteMeta } from '../../shared/api'
import { NoteBrowser } from './NoteBrowser'
import { keepSeen } from './keynav'

const PAGE = 60
/** 한 채널에서 한 번에 펼쳐 보이는 메시지의 한도 */
const MAX_SHOWN = 2000
const QUICK = ['👍', '✅', '👀', '🎉']

export interface ChatTarget {
  ws: string
  channel?: string
  message?: string
  /** 공유 노트 */
  note?: string
}

export interface Chat {
  workspaces: WorkspaceInfo[]
  ws: WorkspaceInfo | undefined
  channels: ChannelInfo[]
  /** 사이드바에서 채널을 묶는 섹션(이 기기의 보기 설정) */
  sections: ChatSection[]
  /** 섹션을 만들거나(id 없음) 이름·접힘·자리를 바꾼다. 만든 섹션의 ID를 돌려준다 */
  saveSection(s: { id?: string; name?: string; collapsed?: boolean; position?: number }): Promise<string | undefined>
  deleteSection(id: string): Promise<void>
  /** 채널을 섹션에 넣는다. null이면 기본 묶음으로 */
  moveToSection(channel: string, section: string | null, position?: number): Promise<void>
  channel: ChannelInfo | undefined
  messages: ChatMessage[]
  more: boolean
  /** 이 기기가 받지 않고 미뤄 둔 지난 달("YYYY-MM"). 가진 메시지를 다 보였을 때만 있다 */
  older: string | undefined
  /** 지난 달을 받는 중인가 */
  fetchingOlder: boolean
  thread: ChatMessage[] | null
  unread: number
  /** 읽지 않은 글 가운데 나를 멘션한 수(모든 워크스페이스) */
  mentions: number
  members: MemberInfo[]
  groups: ChatGroup[]
  /** 멘션·스레드 모아보기. 열려 있으면 채널 대신 본문에 보인다 */
  activity: ChatActivity | null
  openActivity(on: boolean): void
  follow(root: string, on: boolean): Promise<void>
  setNotify(channel: string, mode: ChatNotifyMode): Promise<void>
  saveGroup(id: string | undefined, name: string, users: string[]): Promise<boolean>
  deleteGroup(id: string): Promise<void>
  /** 워크스페이스의 공유 노트와, 지금 열어 둔 노트(열면 채널 대신 본문에 보인다) */
  notes: WsNoteInfo[]
  /** 공유 노트 폴더(채널마다, 폴더 안에 폴더 3단계까지) */
  noteFolders: WsNoteFolder[]
  note: WsNoteInfo | undefined
  selectNote(id: string | null): void
  /** channel을 주면 그 채널의 노트(비공개 채널이면 그 채널에 든 사람만 봄). folder를 주면 그 폴더 안에(채널은 폴더의 것) */
  createNote(title: string, channel?: string, folder?: string): Promise<void>
  createFolder(name: string, channel?: string, parent?: string): Promise<void>
  renameFolder(id: string, name: string): Promise<void>
  deleteFolder(id: string): Promise<void>
  placeNote(note: string, folder?: string): Promise<void>
  /** 채널의 노트 목록(찾기·정렬·폴더). 열려 있으면 본문에 보인다. channel이 null이면 채널 없는 노트 */
  noteBrowser: { channel: string | null; folder?: string } | null
  openNoteBrowser(b: { channel: string | null; folder?: string } | null): void
  selectWs(id: string): void
  selectChannel(id: string): void
  openThread(id: string | null): void
  loadOlder(): void
  /** 받지 않고 미뤄 둔 지난 달의 대화를 한 달치 받아 온다 */
  fetchOlder(): Promise<void>
  post(text: string, thread?: string, files?: string[]): Promise<boolean>
  edit(m: ChatMessage, text: string): Promise<void>
  remove(m: ChatMessage): Promise<void>
  react(m: ChatMessage, emoji: string): Promise<void>
  /** 지금 이 채널에서 글을 쓰는 다른 사람의 이름 */
  typing: string[]
  /** 이 기기에서 글을 쓰는 중이라고 알린다(메인이 3초에 한 번으로 줄인다) */
  sendTyping(): void
  /** 메시지를 채널에 고정하거나 푼다 */
  pin(m: ChatMessage, on: boolean): Promise<void>
  /** 이 기기에서 채널을 나간다(비공개 채널은 그 채널에서도 빠진다). 공개 채널과 DM은 다시 들어갈 수 있다 */
  leave(channel: string): Promise<void>
  rejoin(channel: string): Promise<void>
  /** 나간 채널을 이 기기의 목록에서 지우거나(on) 다시 둔다. 채널 자체는 그대로다 */
  forget(channel: string, on: boolean): Promise<void>
  createChannel(name: string, members?: string[]): Promise<void>
  /** 사용자(들)와의 DM을 연다. 이미 있으면 그 대화로 간다 */
  openDm(users: string[]): Promise<void>
  /** 비공개 채널에 멤버를 더하고 뺀다(채널 관리자 기기에서만) */
  addMember(channel: string, user: string): Promise<void>
  removeMember(channel: string, user: string): Promise<void>
  goto(t: ChatTarget): Promise<void>
  /** 찾아가서 보여 줄 메시지(고정 목록·멘션 모아보기에서 누른 것). 화면이 그 글로 스크롤해 잠깐 강조하고 doneJump로 지운다 */
  jump: ChatJump | null
  doneJump(part: 'root' | 'reply'): void
  reloadWorkspaces(select?: string): Promise<void>
  /** 채널 목록(설정·권한 포함)을 다시 읽는다 */
  reloadChannels(): Promise<void>
}

/** active는 채팅 화면이 보이는 중인가(읽음 표시를 그때만 한다) */
export function useChat(active: boolean, onError: (e: unknown) => void): Chat {
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([])
  const [wsId, setWsId] = useState(() => localStorage.getItem('krillspace.ws') ?? '')
  const [channels, setChannels] = useState<ChannelInfo[]>([])
  const [sections, setSections] = useState<ChatSection[]>([])
  const [channelId, setChannelId] = useState('')
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [more, setMore] = useState(false)
  const [older, setOlder] = useState<string | undefined>(undefined)
  const [fetchingOlder, setFetchingOlder] = useState<string | undefined>(undefined)
  const [limit, setLimit] = useState(PAGE)
  const [threadId, setThreadId] = useState<string | null>(null)
  const [thread, setThread] = useState<ChatMessage[] | null>(null)
  const [unread, setUnread] = useState(0)
  const [mentions, setMentions] = useState(0)
  const [members, setMembers] = useState<MemberInfo[]>([])
  const [groups, setGroups] = useState<ChatGroup[]>([])
  const [activityOpen, setActivityOpen] = useState(false)
  const [activity, setActivity] = useState<ChatActivity | null>(null)
  const [notes, setNotes] = useState<WsNoteInfo[]>([])
  const [noteFolders, setNoteFolders] = useState<WsNoteFolder[]>([])
  const [noteId, setNoteId] = useState<string | null>(null)
  const [noteBrowser, setNoteBrowser] = useState<{ channel: string | null; folder?: string } | null>(null)
  const [typing, setTyping] = useState<string[]>([])
  const [jump, setJump] = useState<ChatJump | null>(null)
  /** 마지막으로 입력 중이라고 알린 시각(채널별) */
  const lastTyping = useRef<{ channel?: string; at: number }>({ at: 0 })

  const ws = workspaces.find((w) => w.id === wsId) ?? workspaces[0]
  // 고르지 않았으면 나가거나 보관하지 않은 첫 채널
  const channel = channels.find((c) => c.id === channelId) ?? channels.find((c) => !c.left && !c.archived) ?? channels.find((c) => !c.left)
  const cur = useRef({ ws: ws?.id, channel: channel?.id, threadId, limit, active, activityOpen })
  cur.current = { ws: ws?.id, channel: channel?.id, threadId, limit, active, activityOpen }

  const guard = useCallback(<T,>(p: Promise<T>): Promise<T | undefined> => p.catch((e) => (onError(e), undefined)), [onError])

  const reloadCounts = useCallback(async () => {
    const counts = await guard(cmd('chat.unread', {}))
    if (!counts) return
    setUnread(counts.reduce((n, c) => n + c.unread, 0))
    setMentions(counts.reduce((n, c) => n + c.mentions, 0))
  }, [guard])

  const reloadWorkspaces = useCallback(
    async (select?: string) => {
      const list = await guard(cmd('ws.list', {}))
      if (!list) return
      setWorkspaces(list)
      if (select) {
        setWsId(select)
        localStorage.setItem('krillspace.ws', select)
      }
      await reloadCounts()
    },
    [guard, reloadCounts],
  )

  const reloadChannels = useCallback(async () => {
    const id = cur.current.ws
    if (!id) return (setChannels([]), setSections([]))
    const [list, secs] = await Promise.all([guard(cmd('chat.channels', { ws: id })), guard(cmd('chat.sections', { ws: id }))])
    if (cur.current.ws !== id) return
    if (list) setChannels(list)
    if (secs) setSections(secs)
  }, [guard])

  /** 멘션 후보로 쓰는 멤버와 그룹 */
  const reloadPeople = useCallback(async () => {
    const id = cur.current.ws
    if (!id) return (setMembers([]), setGroups([]))
    const [m, g] = await Promise.all([guard(cmd('ws.members', { ws: id })), guard(cmd('chat.groups', { ws: id }))])
    if (cur.current.ws !== id) return
    if (m) setMembers(m)
    if (g) setGroups(g)
  }, [guard])

  const reloadTyping = useCallback(async () => {
    const { ws: id, channel: ch } = cur.current
    if (!id || !ch) return setTyping([])
    const names = await cmd('chat.typingUsers', { ws: id, channel: ch }).catch(() => [] as string[])
    if (cur.current.ws === id && cur.current.channel === ch) setTyping(names)
  }, [])
  useEffect(() => void reloadTyping(), [reloadTyping, ws?.id, channel?.id])

  const reloadActivity = useCallback(async () => {
    const id = cur.current.ws
    if (!id || !cur.current.activityOpen) return setActivity(null)
    const a = await guard(cmd('chat.activity', { ws: id }))
    if (a && cur.current.ws === id) setActivity(a)
  }, [guard])

  const reloadNotes = useCallback(async () => {
    const id = cur.current.ws
    if (!id) return (setNotes([]), setNoteFolders([]))
    const [list, folders] = await Promise.all([guard(cmd('wsnote.list', { ws: id })), guard(cmd('wsnote.folders', { ws: id }))])
    if (cur.current.ws !== id) return
    if (list) setNotes(list)
    if (folders) setNoteFolders(folders)
  }, [guard])

  const reloadMessages = useCallback(async () => {
    const { ws: w, channel: c, limit: n } = cur.current
    if (!w || !c) return setMessages([])
    // 명령 하나는 200건까지 준다. 더 앞의 것은 가장 오래된 메시지를 기준으로 이어 읽는다
    let list: ChatMessage[] = []
    let page: ChatPage | undefined
    for (let before: string | undefined; list.length < n; before = page.messages[0].id) {
      page = await guard(cmd('chat.messages', { ws: w, channel: c, limit: Math.min(200, n - list.length), before }))
      if (!page) return
      list = [...page.messages, ...list]
      if (!page.more || page.messages.length === 0) break
    }
    if (!page || cur.current.ws !== w || cur.current.channel !== c) return
    setMessages(list)
    setMore(page.more)
    setOlder(page.older)
    // 청한 달이 도착하면(미뤄 둔 달이 바뀌면) 받는 중 표시를 내린다
    setFetchingOlder((f) => (f && f === `${c}:${page.older}` ? f : undefined))
    // 보고 있는 채널은 읽은 것으로 한다
    if (cur.current.active && document.hasFocus()) void cmd('chat.markRead', { ws: w, channel: c }).catch(onError)
  }, [guard, onError])

  const reloadThread = useCallback(async () => {
    const { ws: w, threadId: t } = cur.current
    if (!w || !t) return setThread(null)
    const list = await guard(cmd('chat.thread', { ws: w, message: t }))
    if (list && cur.current.threadId === t) setThread(list)
  }, [guard])

  useEffect(() => void reloadWorkspaces(), [reloadWorkspaces])
  useEffect(() => void reloadChannels(), [reloadChannels, ws?.id])
  useEffect(() => void reloadNotes(), [reloadNotes, ws?.id])
  useEffect(() => void reloadPeople(), [reloadPeople, ws?.id])
  useEffect(() => void reloadActivity(), [reloadActivity, ws?.id, activityOpen])
  useEffect(() => void reloadMessages(), [reloadMessages, ws?.id, channel?.id, limit, active])
  useEffect(() => void reloadThread(), [reloadThread, ws?.id, threadId])

  useEffect(
    () =>
      bridge.onEvent((e) => {
        if (e.name === 'ws.changed') {
          void reloadWorkspaces()
          if (e.ws === cur.current.ws) void reloadPeople()
        }
        if (e.name === 'wsnote.changed' && e.ws === cur.current.ws) void reloadNotes()
        if (e.name === 'chat.presence' && e.ws === cur.current.ws) {
          if (!e.channel) void reloadPeople()
          else if (e.channel === cur.current.channel) void reloadTyping()
          return
        }
        if (e.name !== 'chat.changed') return
        void reloadCounts()
        if (e.ws !== cur.current.ws) return
        void reloadChannels()
        if (!e.channel) void reloadPeople() // 채널 목록이나 그룹이 바뀜
        if (cur.current.activityOpen) void reloadActivity()
        if (!e.channel || e.channel === cur.current.channel) void reloadMessages()
        if (cur.current.threadId) void reloadThread()
      }),
    [reloadWorkspaces, reloadChannels, reloadMessages, reloadThread, reloadNotes, reloadPeople, reloadActivity, reloadCounts, reloadTyping],
  )

  // 창으로 돌아오면 보고 있던 채널을 읽은 것으로 한다
  useEffect(() => {
    const onFocus = () => void reloadMessages()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [reloadMessages])

  const selectWs = useCallback((id: string) => {
    setWsId(id)
    localStorage.setItem('krillspace.ws', id)
    setChannelId('')
    setThreadId(null)
    setNoteId(null)
    setActivityOpen(false)
    setLimit(PAGE)
  }, [])
  const selectChannel = useCallback((id: string) => {
    setChannelId(id)
    setThreadId(null)
    setNoteId(null)
    setNoteBrowser(null)
    setActivityOpen(false)
    setLimit(PAGE)
  }, [])
  const notesRef = useRef(notes)
  notesRef.current = notes
  const selectNote = useCallback((id: string | null) => {
    setNoteId(id)
    if (!id) return
    setActivityOpen(false)
    // 노트를 닫으면 그 노트가 있는 채널의 노트 화면으로 돌아간다
    const ch = notesRef.current.find((n) => n.id === id)?.channel
    setNoteBrowser((b) => (b && (b.channel ?? undefined) === ch ? b : { channel: ch ?? null }))
  }, [])
  const openNoteBrowser = useCallback((b: { channel: string | null; folder?: string } | null) => {
    setNoteBrowser(b)
    if (b) (setNoteId(null), setActivityOpen(false))
  }, [])

  return {
    workspaces,
    ws,
    channels,
    sections,
    async saveSection(s) {
      if (!ws) return undefined
      const before = new Set(sections.map((x) => x.id))
      const list = await guard(cmd('chat.saveSection', { ws: ws.id, ...s }))
      if (!list) return undefined
      setSections(list)
      return s.id ?? list.find((x) => !before.has(x.id))?.id
    },
    async deleteSection(id) {
      if (!ws) return
      const list = await guard(cmd('chat.deleteSection', { ws: ws.id, id }))
      if (list) setSections(list)
    },
    async moveToSection(ch, section, position) {
      if (!ws) return
      const list = await guard(cmd('chat.moveToSection', { ws: ws.id, channel: ch, section, position }))
      if (list) setSections(list)
    },
    channel,
    messages,
    more,
    older,
    fetchingOlder: !!fetchingOlder,
    thread,
    unread,
    mentions,
    members,
    groups,
    activity: activityOpen ? activity : null,
    openActivity(on) {
      setActivityOpen(on)
      if (on) {
        setNoteId(null)
        setNoteBrowser(null)
        setThreadId(null)
      }
    },
    async follow(root, on) {
      if (ws) await guard(cmd('chat.followThread', { ws: ws.id, message: root, on }))
    },
    async setNotify(ch, mode) {
      if (ws) await guard(cmd('chat.setNotify', { ws: ws.id, channel: ch, mode }))
    },
    async saveGroup(id, name, users) {
      if (!ws) return false
      const g = await guard(cmd('chat.saveGroup', { ws: ws.id, id, name, users }))
      if (g) await reloadPeople()
      return !!g
    },
    async deleteGroup(id) {
      if (!ws) return
      await guard(cmd('chat.deleteGroup', { ws: ws.id, id }))
      await reloadPeople()
    },
    notes,
    note: notes.find((n) => n.id === noteId),
    selectNote,
    async createNote(title, channel, folder) {
      if (!ws) return
      const n = await guard(cmd('wsnote.create', { ws: ws.id, title, ...(folder ? { folder } : channel ? { channel } : {}) }))
      if (n) {
        await reloadNotes()
        setNoteId(n.id)
      }
    },
    noteFolders,
    async createFolder(name, channel, parent) {
      if (!ws) return
      if (await guard(cmd('wsnote.folderCreate', { ws: ws.id, name, ...(parent ? { parent } : channel ? { channel } : {}) }))) await reloadNotes()
    },
    async renameFolder(id, name) {
      if (!ws) return
      if (await guard(cmd('wsnote.folderRename', { ws: ws.id, folder: id, name }))) await reloadNotes()
    },
    async deleteFolder(id) {
      if (!ws) return
      await guard(cmd('wsnote.folderDelete', { ws: ws.id, folder: id }))
      await reloadNotes()
    },
    async placeNote(note, folder) {
      if (!ws) return
      if (await guard(cmd('wsnote.place', { ws: ws.id, note, folder: folder ?? null }))) await reloadNotes()
    },
    noteBrowser,
    openNoteBrowser,
    selectWs,
    selectChannel,
    openThread: setThreadId,
    loadOlder: () => setLimit((n) => Math.min(n + PAGE, MAX_SHOWN)),
    async fetchOlder() {
      if (!ws || !channel || !older) return
      const mark = `${channel.id}:${older}`
      setFetchingOlder(mark)
      const r = await guard(cmd('chat.fetchOlder', { ws: ws.id, channel: channel.id }))
      if (!r?.seg) return setFetchingOlder(undefined)
      // 받은 달의 메시지가 보이도록 한 쪽 더 읽는다. 끝내 오지 않으면 다시 누를 수 있게 한다
      setLimit((n) => Math.min(n + PAGE, MAX_SHOWN))
      window.setTimeout(() => setFetchingOlder((f) => (f === mark ? undefined : f)), 15_000)
    },
    reloadWorkspaces,
    reloadChannels,
    async post(text, th, files) {
      if (!ws || !channel) return false
      const m = await guard(cmd('chat.post', { ws: ws.id, channel: channel.id, text, thread: th, files: files?.length ? files : undefined }))
      // 보낸 글이 상대의 입력 중 표시를 지운다. 다음 글을 쓰기 시작하면 바로 다시 알린다
      if (m) lastTyping.current = { at: 0 }
      return !!m
    },
    async edit(m, text) {
      if (ws) await guard(cmd('chat.edit', { ws: ws.id, message: m.id, text }))
    },
    async remove(m) {
      if (ws) await guard(cmd('chat.delete', { ws: ws.id, message: m.id }))
    },
    async react(m, emoji) {
      if (!ws) return
      const mine = m.reactions.find((r) => r.emoji === emoji)?.mine ?? false
      await guard(cmd('chat.react', { ws: ws.id, message: m.id, emoji, on: !mine }))
    },
    typing,
    sendTyping() {
      if (!ws || !channel) return
      const now = Date.now()
      const last = lastTyping.current
      if (last.channel === channel.id && now - last.at < 2500) return
      lastTyping.current = { channel: channel.id, at: now }
      // 입력 중 알림은 실패해도 알리지 않는다(보관하지 않는 알림이다)
      void cmd('chat.typing', { ws: ws.id, channel: channel.id }).catch(() => undefined)
    },
    async pin(m, on) {
      if (ws) await guard(cmd('chat.pin', { ws: ws.id, message: m.id, on }))
    },
    async leave(ch) {
      if (!ws) return
      const r = await guard(cmd('chat.leaveChannel', { ws: ws.id, channel: ch }).then(() => true))
      if (!r) return
      if (cur.current.channel === ch) setChannelId('')
      await reloadChannels()
      await reloadCounts()
    },
    async rejoin(ch) {
      if (!ws) return
      await guard(cmd('chat.rejoinChannel', { ws: ws.id, channel: ch }))
      await reloadChannels()
      await reloadCounts()
    },
    async forget(ch, on) {
      if (!ws) return
      const r = await guard(cmd('chat.forgetChannel', { ws: ws.id, channel: ch, on }).then(() => true))
      if (!r) return
      if (on && cur.current.channel === ch) setChannelId('')
      await reloadChannels()
    },
    async createChannel(name, members) {
      if (!ws) return
      // members가 있으면 비공개 채널이다(빈 목록이면 나만 든 채널)
      const ch = await guard(cmd('chat.createChannel', members ? { ws: ws.id, name, private: true, members } : { ws: ws.id, name }))
      if (ch) {
        await reloadChannels()
        selectChannel(ch.id)
      }
    },
    async openDm(users) {
      if (!ws) return
      const ch = await guard(cmd('chat.openDm', { ws: ws.id, users }))
      if (ch) {
        await reloadChannels()
        selectChannel(ch.id)
      }
    },
    async addMember(channel, user) {
      if (!ws) return
      await guard(cmd('chat.addMember', { ws: ws.id, channel, user }))
      await reloadChannels()
    },
    async removeMember(channel, user) {
      if (!ws) return
      await guard(cmd('chat.removeMember', { ws: ws.id, channel, user }))
      await reloadChannels()
    },
    async goto(t) {
      selectWs(t.ws)
      if (t.note) return setNoteId(t.note)
      setNoteId(null)
      if (t.channel) setChannelId(t.channel)
      if (!t.message) return
      const list = await guard(cmd('chat.thread', { ws: t.ws, message: t.message }))
      if (!list?.length) return
      setChannelId(list[0].channel)
      setLimit((n) => Math.max(n, 200))
      // 답글이거나 답글이 달린 메시지면 스레드를 연다
      if (list.length > 1) setThreadId(list[0].id)
      // 그 글이 보이게 스크롤하고 잠깐 강조한다(화면이 한다)
      setJump({ channel: list[0].channel, root: list[0].id, ...(t.message !== list[0].id ? { reply: t.message } : {}), n: Date.now() })
    },
    jump,
    doneJump(part) {
      setJump((j) => {
        if (!j) return j
        const next = { ...j, [part]: undefined }
        return next.root || next.reply ? next : null
      })
    },
  }
}

/** 찾아갈 메시지: 채널 글 목록의 root(스레드의 첫 글)와, 답글이면 스레드 칸의 reply. n은 누를 때마다 달라 같은 글을 다시 눌러도 찾아간다 */
export interface ChatJump {
  channel: string
  root?: string
  reply?: string
  n: number
}

/** 나가기 전에 묻는 말. 채널 종류마다 무엇이 일어나는지 다르다 */
export function leaveQuestion(c: ChannelInfo): string {
  if (c.kind === 'dm') return t('Close this conversation? It reopens when a new message arrives or when you start a DM with the same people.')
  if (c.kind === 'public') return t('Leave this channel? It is hidden on this device and stops notifying you. You can rejoin at any time.')
  if (c.admin) return t('Leave this private channel? You own it, so the person who joined earliest among the rest takes it over. To come back, someone in the channel has to add you again.')
  return t("Leave this private channel? The owner's device removes you, and you stop receiving its messages. To come back, someone in the channel has to add you again.")
}

/** 나간 채널을 내 목록에서 지우기 전에 묻는 말. 채널을 지우는 것이 아님을 밝힌다(채널 지우기는 채널 관리자만, 채널 설정 창에서) */
export function forgetQuestion(c: ChannelInfo): string {
  const back =
    c.kind === 'private'
      ? t('It comes back if someone in the channel adds you again, and you can restore it from "Channels removed from my list".')
      : t('You can restore or rejoin it any time from "Channels removed from my list".')
  return `${t('Remove this channel from your list? Only your list on this device changes. The channel and its messages are not deleted, and other people still see it.')} ${back}`
}

/** 채널 메뉴의 나가기(나간 채널이면 다시 들어가기와 내 목록에서 지우기) */
function ChannelLeaveItem({ channel: c, chat, onDone }: { channel: ChannelInfo | undefined; chat: Chat; onDone(): void }) {
  if (!c) return null
  if (c.left)
    return (
      <>
        <button
          role="menuitem"
          data-testid="menu-rejoin"
          onClick={() => {
            onDone()
            void chat.rejoin(c.id)
          }}
        >
          {t('Rejoin channel')}
        </button>
        {c.kind !== 'dm' && !c.forgotten && (
          <button
            role="menuitem"
            data-testid="menu-forget"
            title={t('Removes it from your list on this device only. The channel itself is not deleted.')}
            onClick={() => {
              onDone()
              if (window.confirm(forgetQuestion(c))) void chat.forget(c.id, true)
            }}
          >
            {t('Remove from my list')}
          </button>
        )}
      </>
    )
  return (
    <button
      role="menuitem"
      data-testid="menu-leave"
      onClick={() => {
        onDone()
        if (window.confirm(leaveQuestion(c))) void chat.leave(c.id)
      }}
    >
      {c.kind === 'dm' ? t('Close conversation') : t('Leave channel')}
    </button>
  )
}

const PHASE: Record<WorkspacePhase, string> = {
  joining: t('Waiting to connect'),
  refused: t('Could not join'),
  active: '',
  readonly: t('Read-only'),
  revoked: t('Removed from workspace'),
}

interface SidebarProps {
  chat: Chat
  identityReady: boolean
  onRecovery(): void
  onCreate(): void
  onJoin(): void
  onSettings(ws: WorkspaceInfo): void
  onError(e: unknown): void
}

/** 노트 목록을 펼쳐 둔 채널(localStorage) */
const NOTE_OPEN_KEY = 'krillspace.noteChannels'

export function ChatSidebar({ chat, identityReady, onRecovery, onCreate, onJoin, onSettings, onError }: SidebarProps) {
  const pins = usePins()
  /** 빈 곳의 오른쪽 클릭 메뉴(만들기) */
  const [sideMenu, setSideMenu] = useState<{ x: number; y: number } | undefined>()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  /** 채널을 비공개로 만드는가와, 함께 넣을 멤버 */
  const [priv, setPriv] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  /** DM을 열 상대를 고르는 중인가와, 고른 상대 */
  const [dmOpen, setDmOpen] = useState(false)
  const [dmPicked, setDmPicked] = useState<string[]>([])
  /** 새 노트의 제목을 넣는 중인가(채널의 노트면 그 채널) */
  const [addingNote, setAddingNote] = useState<{ channel?: string; folder?: string } | undefined>()
  const [noteTitle, setNoteTitle] = useState('')
  /** 노트 목록을 펼쳐 둔 채널(이 화면의 localStorage에만 둔다) */
  const [noteOpen, setNoteOpen] = useState<Set<string>>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(NOTE_OPEN_KEY) ?? '[]')
      return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])
    } catch {
      return new Set()
    }
  })
  const toggleNotes = (channel: string, open?: boolean) =>
    setNoteOpen((prev) => {
      const next = new Set(prev)
      if (open ?? !next.has(channel)) next.add(channel)
      else next.delete(channel)
      localStorage.setItem(NOTE_OPEN_KEY, JSON.stringify([...next].slice(-200)))
      return next
    })
  /** 열어 둔 그룹 창. null은 새 그룹 */
  const [groupDialog, setGroupDialog] = useState<{ group: ChatGroup | null } | undefined>()
  /** 채널의 오른쪽 클릭 메뉴 */
  const [menu, setMenu] = useState<{ channel: string; x: number; y: number } | undefined>()
  /** 입력 칸 플러그인을 고르는 채널 */
  const [channelPlugins, setChannelPlugins] = useState<string | null>(null)
  /** 새 섹션의 이름을 넣는 중인가(그 섹션에 넣을 채널) */
  const [newSection, setNewSection] = useState<{ channel?: string } | undefined>()
  const [sectionName, setSectionName] = useState('')
  /** 이름을 바꾸는 섹션 */
  const [renaming, setRenaming] = useState<{ id: string; name: string } | undefined>()
  /** 끌어 온 채널을 놓으려는 곳(섹션 ID, 기본 묶음은 '') */
  const [dropOver, setDropOver] = useState<string | undefined>()
  /** 보관한 채널과 나간 채널 묶음을 펼쳤는가 */
  const [shelfOpen, setShelfOpen] = useState(false)
  /** "목록에서 지운 채널" 창 */
  const [goneOpen, setGoneOpen] = useState(false)
  const { ws } = chat

  useEffect(() => {
    if (!menu && !sideMenu) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e.target instanceof Node && document.querySelector('[data-testid=channel-menu], [data-testid=side-menu]')?.contains(e.target)) return
      setMenu(undefined)
      setSideMenu(undefined)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', close)
      window.removeEventListener('blur', close)
    }
  }, [menu, sideMenu])

  if (!ws)
    return (
      <div className="chat-empty" data-testid="chat-empty">
        <p>{t('No workspaces.')}</p>
        {identityReady ? (
          <>
            <button className="wide-button" data-testid="ws-create" onClick={onCreate}>
              {t('Create workspace')}
            </button>
            <button className="wide-button" data-testid="ws-join" onClick={onJoin}>
              {t('Join with invite code')}
            </button>
          </>
        ) : (
          <>
            <p className="faint">{t('You need a recovery key to prove who you are in a workspace.')}</p>
            <button className="wide-button" onClick={onRecovery}>
              {t('Create recovery key')}
            </button>
          </>
        )}
      </div>
    )

  const canWrite = ws.phase === 'active'
  const wsMentions = chat.channels.reduce((n, c) => n + c.mentions, 0)
  /** 나를 뺀 멤버(비공개 채널과 DM의 상대로 고른다) */
  const others = chat.members.filter((m) => !m.me)
  const toggle = (list: string[], user: string) => (list.includes(user) ? list.filter((u) => u !== user) : [...list, user])
  const closeAdd = () => {
    setName('')
    setPriv(false)
    setPicked([])
    setAdding(false)
  }
  const closeDm = () => {
    setDmPicked([])
    setDmOpen(false)
  }
  const DRAG = 'application/x-krillspace-channel'
  /** 채널이 들어 있는 섹션 */
  const sectionOfChannel = new Map(chat.sections.flatMap((s) => s.channels.map((c) => [c, s.id] as const)))
  /** 평소 목록에 보이는 채널(나가거나 보관한 채널은 아래 묶음에, 닫은 DM은 보이지 않는다) */
  const live = chat.channels.filter((c) => !c.left && !c.archived)
  const shelf = chat.channels.filter((c) => c.kind !== 'dm' && (c.left || c.archived) && !c.forgotten)
  /** 나간 뒤 내 목록에서 지운 채널: 사이드바에 두지 않고 창에서 되돌린다 */
  const gone = chat.channels.filter((c) => c.forgotten)
  /** 고정한 채널(맨 위 "고정됨"에 보이고 제자리에서는 빠진다) */
  const pinnedIds = new Set(live.filter((c) => pins.has(c.link)).map((c) => c.id))
  const loose = live.filter((c) => !sectionOfChannel.has(c.id) && !pinnedIds.has(c.id))
  const pinAction = (link: string, on: boolean) => void pins.set(link, on).catch(onError)
  /** 채널마다 그 채널의 노트. 채널이 없거나 이 기기에 보이지 않는 채널의 노트는 따로 둔다 */
  const notesOf = new Map<string, WsNoteInfo[]>()
  const known = new Set(chat.channels.map((c) => c.id))
  const looseNotes: WsNoteInfo[] = []
  for (const n of chat.notes) {
    if (!n.channel || !known.has(n.channel)) looseNotes.push(n)
    else notesOf.set(n.channel, [...(notesOf.get(n.channel) ?? []), n])
  }
  /** 지금 고른 채널(새 노트를 그 채널에 만든다) */
  const here = !chat.note && !chat.activity && chat.channel && chat.channel.kind !== 'dm' && !chat.channel.archived && !chat.channel.left ? chat.channel : undefined
  const noteForm = (channel?: string) => (
    <li className={`channel-add${channel ? ' note-child' : ''}`} key={`note-form-${channel ?? ''}`}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!noteTitle.trim()) return
          void chat.createNote(noteTitle.trim(), channel, addingNote?.folder)
          if (channel) toggleNotes(channel, true)
          setNoteTitle('')
          setAddingNote(undefined)
        }}
      >
        <input
          className="search"
          data-testid="wsnote-name"
          autoFocus
          placeholder={t('Note title')}
          maxLength={120}
          value={noteTitle}
          onChange={(e) => setNoteTitle(e.target.value)}
          onBlur={() => !noteTitle && setAddingNote(undefined)}
          onKeyDown={(e) => e.key === 'Escape' && (setNoteTitle(''), setAddingNote(undefined))}
        />
      </form>
    </li>
  )
  /** 채널 아래의 "노트" 한 줄. 누르면 본문에 그 채널의 노트 화면(폴더 트리와 노트)이 열린다 */
  const notesRow = (channel: string | undefined, count: number) => {
    const key = channel ?? null
    const on = !chat.activity && ((chat.note && (chat.note.channel && known.has(chat.note.channel) ? chat.note.channel : null) === key) || (!chat.note && chat.noteBrowser?.channel === key))
    return (
      <li
        key={`notes-${channel ?? ''}`}
        className={`notes-row${channel ? ' note-child' : ''}${on ? ' selected' : ''}`}
        data-testid="channel-notes-open"
        data-channel={channel ?? ''}
        onClick={() => chat.openNoteBrowser({ channel: key })}
      >
        <span className="channel-name">
          <Icon name="notes" /> {t('Notes')}
        </span>
        <span className="faint">{count}</span>
      </li>
    )
  }
  /** 메뉴를 연 채널이 평소 목록에 있는가(섹션으로 옮길 수 있다) */
  const menuLive = !!menu && live.some((c) => c.id === menu.channel)
  /** 채널을 끌어다 놓을 수 있는 곳(섹션 머리, 기본 묶음의 머리) */
  const dropTarget = (section: string | null) => ({
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      setDropOver(section ?? '')
    },
    onDragLeave: () => setDropOver(undefined),
    onDrop: (e: DragEvent) => {
      const id = e.dataTransfer.getData(DRAG)
      setDropOver(undefined)
      if (!id) return
      e.preventDefault()
      void chat.moveToSection(id, section)
    },
  })
  const saveNewSection = async () => {
    const name = sectionName.trim()
    const pending = newSection
    setSectionName('')
    setNewSection(undefined)
    if (!name) return
    const id = await chat.saveSection({ name })
    if (id && pending?.channel) await chat.moveToSection(pending.channel, id)
  }
  /** 사용자(ID 앞 16자) → 접속 중 */
  const presenceOf = new Map(chat.members.map((m) => [m.user, m.presence]))
  /** DM 상대 가운데 가장 활발한 사람의 상태 */
  const dmPresence = (c: ChannelInfo) => {
    const ps = (c.members ?? []).filter((m) => !chat.members.find((x) => x.me && x.user === m.user)).map((m) => presenceOf.get(m.user))
    return ps.includes('on') ? 'on' : ps.includes('away') ? 'away' : undefined
  }
  const dmMeeting = (c: ChannelInfo) => (c.members ?? []).some((m) => !chat.members.find((x) => x.me && x.user === m.user) && chat.members.find((x) => x.user === m.user)?.meeting)
  const channelItem = (c: ChannelInfo) => {
    const notes = notesOf.get(c.id) ?? []
    // 그 채널의 노트를 보고 있으면 펼쳐 둔다
    const folders = chat.noteFolders.some((f) => f.channel === c.id)
    const open = noteOpen.has(c.id) || (!!chat.note && chat.note.channel === c.id) || (!chat.note && chat.noteBrowser?.channel === c.id)
    return [
      channelRow(c, notes.length, open, folders),
      ...(open ? [notesRow(c.id, notes.length)] : []),
      ...(addingNote && addingNote.channel === c.id ? [noteForm(c.id)] : []),
    ]
  }
  const channelRow = (c: ChannelInfo, notes: number, open: boolean, folders = false) => (
    <li
      key={c.id}
      data-testid={c.kind === 'dm' ? 'dm-item' : 'channel-item'}
      data-nav
      tabIndex={-1}
      className={`${!chat.note && !chat.activity && c.id === chat.channel?.id ? 'selected' : ''}${c.notify === 'mute' ? ' muted' : ''}`}
      onClick={() => chat.selectChannel(c.id)}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG, c.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        setMenu({ channel: c.id, x: e.clientX, y: e.clientY })
      }}
    >
      <span className="channel-name">
        {c.kind === 'dm' && <PresenceDot presence={dmPresence(c)} meeting={dmMeeting(c)} />}
        {channelTitle(c)}
        {c.notify === 'mute' && <span title={t('Notifications off for this channel')}> 🔕</span>}
        {c.aiHidden && (
          <span className="faint channel-ai-hidden" title={t('Hidden from AI')} aria-label={t('Hidden from AI')}>
            <Icon name="hide" />
          </span>
        )}
      </span>
      {(notes > 0 || folders) && (
        <button
          className={`note-toggle${open ? ' on' : ''}`}
          data-testid="channel-notes"
          data-tip={open ? t('Hide notes') : t('Show notes ({count})', { count: notes })}
          aria-label={open ? t('Hide notes') : t('Show notes ({count})', { count: notes })}
          aria-expanded={open}
          onClick={(e) => {
            e.stopPropagation()
            toggleNotes(c.id, !open)
          }}
        >
          <Icon name="notes" />
          {notes}
        </button>
      )}
      {c.mentions > 0 ? (
        <span className="badge mention" data-testid="mention-badge">
          @{c.mentions}
        </span>
      ) : (
        c.unread > 0 && c.notify !== 'mute' && <span className="badge">{c.unread}</span>
      )}
    </li>
  )
  return (
    <>
      <div className="sidebar-head">
        <select className="search" aria-label={t('Workspace')} data-testid="ws-select" value={ws.id} onChange={(e) => chat.selectWs(e.target.value)}>
          {chat.workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name || t('(joining)')}
            </option>
          ))}
        </select>
        <button className="icon" title={t('Workspace settings')} aria-label={t('Workspace settings')} data-testid="ws-settings" onClick={() => onSettings(ws)}>
          ⚙
        </button>
      </div>
      {ws.recoverRequests > 0 && (
        <button className="ws-notice" data-testid="ws-recover-notice" onClick={() => onSettings(ws)}>
          {t('There is an admin recovery request. Click to review.')}
        </button>
      )}
      <ul
        className="notes channels"
        data-testid="channels"
        onContextMenu={(e) => {
          // 채널 줄은 제 메뉴를 연다(preventDefault). 빈 곳과 이름표에서는 만들기 메뉴
          if (e.defaultPrevented || !canWrite) return
          e.preventDefault()
          setMenu(undefined)
          setSideMenu({ x: e.clientX, y: e.clientY })
        }}
      >
        <li data-testid="activity-item" className={chat.activity ? 'selected' : ''} onClick={() => chat.openActivity(true)}>
          <span className="channel-name">{t('@ Mentions & threads')}</span>
          {wsMentions > 0 && <span className="badge mention">@{wsMentions}</span>}
        </li>
        {(pinnedIds.size > 0 || chat.notes.some((n) => pins.has(n.link))) && (
          <li className="section-label faint pinned-label" data-testid="pinned-header">
            <Icon name="pin" /> {t('Pinned')}
          </li>
        )}
        {live.filter((c) => pinnedIds.has(c.id)).flatMap((c) => channelItem(c))}
        {chat.notes
          .filter((n) => pins.has(n.link))
          .map((n) => (
            <li key={`pn-${n.id}`} data-testid="pinned-note" className={`pinned-note${chat.note?.id === n.id && !chat.activity ? ' selected' : ''}`} onClick={() => chat.selectNote(n.id)}>
              <span className="channel-name">
                <Icon name="notes" /> {n.title}
              </span>
              <IconButton icon="pin" className="pin-btn on" label={t('Unpin')} data-testid="pinned-note-unpin" onClick={(e) => (e.stopPropagation(), pinAction(n.link, false))} />
            </li>
          ))}
        {chat.sections.map((s, i) => {
          const inside = s.channels.map((id) => live.find((c) => c.id === id)).filter((c): c is ChannelInfo => !!c && !pinnedIds.has(c.id))
          const shown = s.collapsed ? inside.filter((c) => !chat.note && !chat.activity && c.id === chat.channel?.id) : inside
          const unread = inside.filter((c) => c.notify !== 'mute').reduce((n, c) => n + c.unread, 0)
          const mentions = inside.reduce((n, c) => n + c.mentions, 0)
          return [
            <li
              key={`s-${s.id}`}
              className={`section-head${dropOver === s.id ? ' drop' : ''}`}
              data-testid="section-header"
              data-section={s.name}
              onClick={() => renaming?.id !== s.id && void chat.saveSection({ id: s.id, collapsed: !s.collapsed })}
              {...dropTarget(s.id)}
            >
              {renaming?.id === s.id ? (
                <input
                  className="search"
                  data-testid="section-rename"
                  autoFocus
                  maxLength={40}
                  value={renaming.name}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setRenaming({ id: s.id, name: e.target.value })}
                  onBlur={() => setRenaming(undefined)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setRenaming(undefined)
                    if (e.key === 'Enter' && renaming.name.trim()) {
                      void chat.saveSection({ id: s.id, name: renaming.name.trim() })
                      setRenaming(undefined)
                    }
                  }}
                />
              ) : (
                <span className="channel-name">
                  <span className="section-caret">{s.collapsed ? '▸' : '▾'}</span> {s.name}
                </span>
              )}
              {s.collapsed && (mentions > 0 ? <span className="badge mention">@{mentions}</span> : unread > 0 && <span className="badge">{unread}</span>)}
              <span className="section-actions" onClick={(e) => e.stopPropagation()}>
                {i > 0 && (
                  <button className="icon" title={t('Move section up')} aria-label={t('Move section up')} onClick={() => void chat.saveSection({ id: s.id, position: i - 1 })}>
                    ↑
                  </button>
                )}
                <button className="icon" title={t('Rename section')} aria-label={t('Rename section')} data-testid="section-rename-start" onClick={() => setRenaming({ id: s.id, name: s.name })}>
                  ✎
                </button>
                <button className="icon" title={t('Delete section (its channels stay)')} aria-label={t('Delete section')} data-testid="section-delete" onClick={() => window.confirm(t('Delete the section "{name}"? Its channels stay and go back to the channel list.', { name: s.name })) && void chat.deleteSection(s.id)}>
                  ×
                </button>
              </span>
            </li>,
            ...shown.map(channelItem),
            !s.collapsed && inside.length === 0 && (
              <li key={`e-${s.id}`} className="empty faint section-empty">
                {t('Drag channels here, or right-click a channel.')}
              </li>
            ),
          ]
        })}
        <li className={`section-label faint label-row${dropOver === '' ? ' drop' : ''}`} data-testid="section-default" {...dropTarget(null)}>
          <span>{t('Channels')}</span>
          {canWrite && (
            <span className="label-actions">
              <IconButton icon="plus" label={t('Create channel')} data-testid="channel-add" onClick={() => setAdding(true)} />
              {chat.channels.length > 0 && <IconButton icon="folderPlus" label={t('Create section')} data-testid="section-add" onClick={() => setNewSection({})} />}
              <IconButton
                icon="noteAdd"
                label={here ? t('New note in {channel}', { channel: channelTitle(here) }) : t('Create shared note')}
                data-testid="wsnote-add"
                onClick={() => {
                  // 고른 채널이 있으면 그 채널 아래에 만든다
                  setNoteTitle('')
                  setAddingNote(here ? { channel: here.id } : {})
                  if (here) toggleNotes(here.id, true)
                }}
              />
            </span>
          )}
        </li>
        {loose.filter((c) => c.kind !== 'dm').map(channelItem)}
        {(shelf.length > 0 || gone.length > 0) && (
          <li className="section-head" data-testid="shelf-header" title={t('Archived channels and channels you left. Click to show or hide.')} onClick={() => setShelfOpen((v) => !v)}>
            <span className="channel-name faint">
              <span className="section-caret">{shelfOpen ? '▾' : '▸'}</span> {t('Archived & left ({count})', { count: shelf.length })}
            </span>
            {gone.length > 0 && (
              <span className="label-actions" onClick={(e) => e.stopPropagation()}>
                <IconButton icon="history" label={t('Channels removed from my list ({count})', { count: gone.length })} data-testid="gone-open" onClick={() => setGoneOpen(true)} />
              </span>
            )}
          </li>
        )}
        {shelf
          .filter((c) => shelfOpen || (!chat.note && !chat.activity && c.id === chat.channel?.id))
          .map((c) => (
            <li
              key={c.id}
              data-testid="shelf-item"
              data-nav
              tabIndex={-1}
              className={`shelved${!chat.note && !chat.activity && c.id === chat.channel?.id ? ' selected' : ''}`}
              onClick={() => chat.selectChannel(c.id)}
              onContextMenu={(e) => {
                e.preventDefault()
                setMenu({ channel: c.id, x: e.clientX, y: e.clientY })
              }}
            >
              <span className="channel-name">{channelTitle(c)}</span>
              <span className="faint" title={c.left ? t('You left this channel') : t('Archived: read only')}>
                <Icon name={c.left ? 'leave' : 'archive'} />
              </span>
            </li>
          ))}
        {chat.channels.length === 0 && <li className="empty">{canWrite ? t('No channels yet. Create one below.') : PHASE[ws.phase]}</li>}
        {canWrite &&
          (adding ? (
            <li className="channel-add">
              <form
                className="channel-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!name.trim()) return
                  void chat.createChannel(name.trim(), priv ? picked : undefined)
                  closeAdd()
                }}
              >
                <input
                  className="search"
                  data-testid="channel-name"
                  autoFocus
                  placeholder={t('Channel name')}
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Escape' && closeAdd()}
                />
                <label className="check" title={t('Only the members you pick can see this channel. Other members cannot even see that it exists.')}>
                  <input type="checkbox" data-testid="channel-private" checked={priv} onChange={(e) => setPriv(e.target.checked)} /> 🔒 {t('Private channel')}
                </label>
                {priv && (
                  <PeoplePicker
                    people={others}
                    picked={picked}
                    onToggle={(u) => setPicked(toggle(picked, u))}
                    empty={t('No other members to add yet.')}
                    testid="channel-members"
                    itemTestid="channel-member"
                  />
                )}
                <div className="form-actions">
                  <button type="submit" data-testid="channel-create" disabled={!name.trim()}>
                    {t('Create')}
                  </button>
                  <button type="button" onClick={closeAdd}>
                    {t('Cancel')}
                  </button>
                </div>
              </form>
            </li>
          ) : null)}
        {newSection ? (
          <li className="channel-add">
            <input
              className="search"
              data-testid="section-name"
              autoFocus
              placeholder={t('Section name')}
              maxLength={40}
              value={sectionName}
              onChange={(e) => setSectionName(e.target.value)}
              onBlur={() => void saveNewSection()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveNewSection()
                if (e.key === 'Escape') (setSectionName(''), setNewSection(undefined))
              }}
            />
          </li>
        ) : null}
        {/* 노트 만들기는 채널 목록 쪽에 둔다(고른 채널이 있으면 그 채널 아래에 만든다) */}
        {canWrite && addingNote && addingNote.channel === undefined && noteForm()}
        <li className="section-label faint label-row">
          <span>{t('Direct messages')}</span>
          {canWrite && (
            <span className="label-actions">
              <IconButton icon="plus" label={t('Start a DM')} data-testid="dm-add" onClick={() => setDmOpen(true)} />
            </span>
          )}
        </li>
        {loose.filter((c) => c.kind === 'dm').map(channelItem)}
        {(looseNotes.length > 0 || chat.noteFolders.some((f) => !f.channel)) && (
          <>
            <li className="section-label faint">{t('Notes without channel')}</li>
            {notesRow(undefined, looseNotes.length)}
          </>
        )}
        <li className="section-label faint label-row">
          <span>{t('User groups')}</span>
          {canWrite && (
            <span className="label-actions">
              <IconButton icon="plus" label={t('Create group')} data-testid="group-add" onClick={() => setGroupDialog({ group: null })} />
            </span>
          )}
        </li>
        {chat.groups.map((g) => (
          <li key={g.id} data-testid="group-item" onClick={() => setGroupDialog({ group: g })}>
            <span className="channel-name">@{g.name}</span>
            <span className="faint">{t('{count} people', { count: g.members.length })}</span>
          </li>
        ))}
      </ul>
      {channelPlugins && ws && <ChannelPluginsDialog ws={ws} channel={channelPlugins} onClose={() => setChannelPlugins(null)} onSaved={() => void chat.reloadWorkspaces()} onError={onError} />}
      {menu && (
        <div className="channel-menu" data-testid="channel-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
          {(() => {
            const c = live.find((x) => x.id === menu.channel)
            if (!c) return null
            const on = pins.has(c.link)
            return (
              <button
                role="menuitem"
                data-testid="menu-pin"
                onClick={() => {
                  pinAction(c.link, !on)
                  setMenu(undefined)
                }}
              >
                {on ? t('Unpin') : t('Pin to top')}
              </button>
            )
          })()}
          {(() => {
            const c = chat.channels.find((x) => x.id === menu.channel)
            if (!c || !ws) return null
            return (
              <button
                role="menuitem"
                data-testid="menu-ai-hidden"
                title={t('AI (terminal and work board) cannot read this channel or its notes. Only on this device.')}
                onClick={() => {
                  void cmd('chat.setAiHidden', { ws: ws.id, channel: c.id, hidden: !c.aiHidden }).catch(onError)
                  setMenu(undefined)
                }}
              >
                {c.aiHidden ? t('Let AI read this channel') : t('Hide this channel from AI')}
              </button>
            )
          })()}
          {ws && (
            <button role="menuitem" data-testid="menu-plugins" onClick={() => (setChannelPlugins(menu.channel), setMenu(undefined))}>
              {t('Input box plugins…')}
            </button>
          )}
          <ChannelLeaveItem channel={chat.channels.find((c) => c.id === menu.channel)} chat={chat} onDone={() => setMenu(undefined)} />
          {canWrite && menuLive && chat.channels.find((c) => c.id === menu.channel)?.kind !== 'dm' && (
            <button
              role="menuitem"
              data-testid="menu-new-note"
              onClick={() => {
                setNoteTitle('')
                setAddingNote({ channel: menu.channel })
                toggleNotes(menu.channel, true)
                setMenu(undefined)
              }}
            >
              {t('New note in this channel')}
            </button>
          )}
          {menuLive && <div className="faint channel-menu-label">{t('Move to section')}</div>}
          {chat.sections
            .filter((s) => menuLive && s.id !== sectionOfChannel.get(menu.channel))
            .map((s) => (
              <button
                key={s.id}
                role="menuitem"
                data-testid="menu-section"
                onClick={() => {
                  void chat.moveToSection(menu.channel, s.id)
                  setMenu(undefined)
                }}
              >
                {s.name}
              </button>
            ))}
          {menuLive && (
            <button
              role="menuitem"
              data-testid="menu-new-section"
              onClick={() => {
                setNewSection({ channel: menu.channel })
                setMenu(undefined)
              }}
            >
              {t('New section…')}
            </button>
          )}
          {sectionOfChannel.has(menu.channel) && (
            <button
              role="menuitem"
              data-testid="menu-no-section"
              onClick={() => {
                void chat.moveToSection(menu.channel, null)
                setMenu(undefined)
              }}
            >
              {t('Remove from section')}
            </button>
          )}
        </div>
      )}
      {sideMenu && (
        <div className="channel-menu" data-testid="side-menu" role="menu" style={{ left: sideMenu.x, top: sideMenu.y }}>
          {[
            { id: 'channel', label: t('Create channel'), run: () => setAdding(true) },
            { id: 'section', label: t('Create section'), run: () => setNewSection({}), hide: chat.channels.length === 0 },
            {
              id: 'note',
              label: here ? t('New note in {channel}', { channel: channelTitle(here) }) : t('Create shared note'),
              run: () => {
                setNoteTitle('')
                setAddingNote(here ? { channel: here.id } : {})
                if (here) toggleNotes(here.id, true)
              },
            },
            { id: 'dm', label: t('Start a DM'), run: () => setDmOpen(true) },
            { id: 'group', label: t('Create group'), run: () => setGroupDialog({ group: null }) },
          ]
            .filter((i) => !i.hide)
            .map((i) => (
              <button
                key={i.id}
                role="menuitem"
                data-testid={`side-menu-${i.id}`}
                onClick={() => {
                  i.run()
                  setSideMenu(undefined)
                }}
              >
                {i.label}
              </button>
            ))}
        </div>
      )}
      {goneOpen && (
        <div className="overlay" onMouseDown={() => setGoneOpen(false)}>
          <div className="dialog" role="dialog" aria-label={t('Channels removed from my list')} data-testid="gone-dialog" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && setGoneOpen(false)}>
            <h2>
              {t('Channels removed from my list')}{' '}
              <Help testid="gone-help" text={t('Channels you left and then removed from your list on this device. The channels themselves still exist: only a channel admin can delete a channel, from the channel settings.')} />
            </h2>
            <ul className="plain-list gone-list" data-testid="gone-list">
              {gone.map((c) => (
                <li key={c.id} data-testid="gone-item">
                  <span className="channel-name">{channelTitle(c)}</span>
                  <IconButton icon="eye" label={t('Show in my list again')} data-testid="gone-restore" onClick={() => void chat.forget(c.id, false)} />
                  {c.kind === 'public' && (
                    <IconButton
                      icon="reply"
                      label={t('Rejoin channel')}
                      data-testid="gone-rejoin"
                      onClick={() => {
                        void chat.rejoin(c.id).then(() => chat.selectChannel(c.id))
                        setGoneOpen(false)
                      }}
                    />
                  )}
                </li>
              ))}
              {gone.length === 0 && <li className="empty">{t('Nothing here. Channels you remove from your list show up here.')}</li>}
            </ul>
            <div className="dialog-actions">
              <button type="button" className="ghost" data-testid="gone-close" autoFocus onClick={() => setGoneOpen(false)}>
                {t('Close')}
              </button>
            </div>
          </div>
        </div>
      )}
      {dmOpen && canWrite && (
        <div className="overlay" onMouseDown={closeDm}>
          <form
            className="dialog"
            role="dialog"
            aria-label={t('Start a DM')}
            data-testid="dm-dialog"
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.key === 'Escape' && closeDm()}
            onSubmit={(e) => {
              e.preventDefault()
              if (dmPicked.length === 0) return
              void chat.openDm(dmPicked)
              closeDm()
            }}
          >
            <h2>{t('Start a DM')}</h2>
            <p className="faint">{t('Search by name and pick up to 8 people. With several people it becomes a group conversation.')}</p>
            <PeoplePicker
              people={others}
              picked={dmPicked}
              onToggle={(u) => setDmPicked(toggle(dmPicked, u))}
              max={8}
              empty={t('No other members yet.')}
              testid="dm-members"
              alwaysSearch
              autoFocus
              onDone={() => {
                if (dmPicked.length === 0) return
                void chat.openDm(dmPicked)
                closeDm()
              }}
              itemTestid="dm-member"
            />
            <div className="dialog-actions">
              <button type="submit" className="primary" data-testid="dm-open" disabled={dmPicked.length === 0 || dmPicked.length > 8}>
                {t('Open conversation')}
              </button>
              <button type="button" className="ghost" onClick={closeDm}>
                {t('Cancel')}
              </button>
            </div>
          </form>
        </div>
      )}
      {groupDialog && (
        <GroupDialog
          group={groupDialog.group}
          members={chat.members}
          canWrite={canWrite}
          onSave={(name, users) => chat.saveGroup(groupDialog.group?.id, name, users)}
          onDelete={async () => {
            if (groupDialog.group) await chat.deleteGroup(groupDialog.group.id)
          }}
          onClose={() => setGroupDialog(undefined)}
        />
      )}
      <div className="sidebar-foot">
        <span className="faint" data-testid="ws-status">
          {PHASE[ws.phase] || t('{members} members · {peers} connected', { members: ws.members, peers: ws.peers })}
        </span>
        <span>
          <button className="link" data-testid="ws-create-more" onClick={onCreate}>
            {t('Create')}
          </button>{' '}
          <button className="link" data-testid="ws-join-more" onClick={onJoin}>
            {t('Join')}
          </button>
        </span>
      </div>
    </>
  )
}

interface MainProps {
  chat: Chat
  onOpenLink(link: string): void
  onSettings(ws: WorkspaceInfo): void
  /** 스레드를 노트로 옮긴다 */
  onThreadToNote(title: string, content: string): void
  flash(text: string): void
  onError(e: unknown): void
  /** 공유 노트의 라이브 미리보기 */
  preview: boolean
  /** 메시지로 일정을 만든다(일정 탭의 추가 폼을 채워 연다) */
  onMakeEvent?(m: ChatMessage): void
  /** 메시지를 할 일로 더한다 */
  onMakeTask?(m: ChatMessage): void
  /** 메시지를 노트에 담는다(note가 null이면 새 노트) */
  onSaveToNote?(m: ChatMessage, note: NoteMeta | null): void
  /** 켜져 있는 플러그인(채널 탭에 띄울 것을 고른다) */
  plugins?: PluginInfo[]
}

// 따옴표는 \u0022·\u0027로 적는다(scripts/check-i18n.ts가 정규식 안의 따옴표를 문자열의 시작으로 읽지 않게)
const LINK = /(krillspace:\/\/[a-z][a-z0-9-]*\/[A-Za-z0-9_~-]+|https?:\/\/[^\s<>\u0022\u0027)\]]+)/g

/** 글 안의 주소와 #채널·#공유노트만 누를 수 있게 하고, 멘션된 @이름을 강조한다. 나머지는 글자 그대로 */
/** 글에 그대로 적힌 이 워크스페이스의 채널·공유 노트 주소의 지금 이름 */
function linkName(chat: Chat, link: string): { kind: 'channel' | 'note'; name: string } | undefined {
  const ws = chat.ws?.id
  const n = /^krillspace:\/\/wsnote\/([0-9a-f]{32})~([0-9a-f]{32})$/.exec(link)
  if (n && n[1] === ws) {
    const note = chat.notes.find((x) => x.id === n[2])
    return note && { kind: 'note', name: note.title }
  }
  const c = /^krillspace:\/\/channel\/([0-9a-f]{32})~(.+)$/.exec(link)
  if (c && c[1] === ws) {
    const ch = chat.channels.find((x) => x.id === c[2])
    return ch && { kind: 'channel', name: ch.kind === 'public' ? ch.name : channelTitle(ch) }
  }
  return undefined
}

export function Body({ text, names, refs, onOpenLink, nameOf }: { text: string; names: string[]; refs: ChatRef[]; onOpenLink(link: string): void; nameOf?(link: string): { kind: 'channel' | 'note'; name: string } | undefined }) {
  const parts: ReactNode[] = []
  // 이름 하나에 대상 하나(먼저 나온 것)
  const refNames: string[] = []
  const refOf: ChatRef[] = []
  for (const r of refs)
    for (const n of r.names)
      if (!refNames.some((x) => x.toLowerCase() === n.toLowerCase())) {
        refNames.push(n)
        refOf.push(r)
      }
  const plain = (s: string, base: number) => {
    const spans = [
      ...(names.length ? findMentions(s, names) : []).map((sp) => ({ ...sp, ref: undefined as ChatRef | undefined })),
      ...(refNames.length ? findMentions(s, refNames, '#') : []).map((sp) => ({ ...sp, ref: refOf[sp.index] as ChatRef | undefined })),
    ].sort((a, b) => a.from - b.from)
    let at = 0
    for (const sp of spans) {
      if (sp.from < at) continue
      if (sp.from > at) parts.push(s.slice(at, sp.from))
      const ref = sp.ref
      parts.push(
        ref ? (
          <button key={`r${base + sp.from}`} className="link inline ref" data-testid="ref-link" title={ref.kind === 'note' ? t('Open shared note') : t('Open channel')} onClick={() => onOpenLink(ref.link)}>
            {s.slice(sp.from, sp.to)}
          </button>
        ) : (
          <span key={`m${base + sp.from}`} className="mention">
            {s.slice(sp.from, sp.to)}
          </span>
        ),
      )
      at = sp.to
    }
    if (at < s.length) parts.push(s.slice(at))
  }
  let at = 0
  for (const m of text.matchAll(LINK)) {
    if (m.index > at) plain(text.slice(at, m.index), at)
    const link = m[0]
    // 아는 채널·공유 노트의 주소는 이름으로 보인다(노트는 누르면 대화 옆에 열린다)
    const ref = refs.find((r) => r.link === link)
    const known = ref ? { kind: ref.kind, name: ref.names[0] } : nameOf?.(link)
    parts.push(
      known ? (
        <button key={m.index} className={`link inline ref ref-${known.kind}`} data-testid="ref-chip" title={known.kind === 'note' ? t('Open shared note') : t('Open channel')} onClick={() => onOpenLink(link)}>
          {known.kind === 'note' ? `📝 ${known.name}` : `#${known.name}`}
        </button>
      ) : (
        <button key={m.index} className="link inline" onClick={() => onOpenLink(link)}>
          {link.length > 60 ? link.slice(0, 57) + '…' : link}
        </button>
      ),
    )
    at = m.index + link.length
  }
  if (at < text.length) plain(text.slice(at), at)
  return <div className="msg-text">{parts}</div>
}

/** 시:분만(날짜는 날짜 구분선이 보인다) */
function hmOf(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const dayKey = (ms: number) => new Date(ms).toDateString()

/** 날짜 구분선의 글: 오늘, 어제, 그 밖은 날짜와 요일(해가 다르면 해도) */
function dayLabel(ms: number): string {
  const d = new Date(ms)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return t('Today')
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return t('Yesterday')
  return d.toLocaleDateString(getLang() === 'ko' ? 'ko-KR' : 'en-US', { ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}), month: 'long', day: 'numeric', weekday: 'long' })
}

/** 앞 글에 이어 붙여 보일 것인가: 같은 사람이 5분 안에 이어 쓴 글(머리 없이 글만) */
function follows(prev: ChatMessage | undefined, m: ChatMessage): boolean {
  return !!prev && !prev.deleted && !m.deleted && prev.author === m.author && !m.pinned && m.at >= prev.at && m.at - prev.at < 5 * 60_000 && dayKey(prev.at) === dayKey(m.at)
}

/** 이름의 첫 글자를 담은 동그라미. 색은 사용자 ID로 정해 늘 같다 */
function Avatar({ id, name }: { id: string; name: string }) {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360
  const first = [...name.trim()][0] ?? '?'
  return (
    <span className="avatar" aria-hidden="true" style={{ background: `hsl(${h} 42% 48%)` }}>
      {first.toUpperCase()}
    </span>
  )
}

function timeOf(ms: number): string {
  const d = new Date(ms)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === new Date().toDateString()) return hm
  if (getLang() !== 'ko') return `${d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })} ${hm}`
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()} ${hm}`
}

/** 미뤄 둔 달("YYYY-MM")을 화면에 보일 이름으로 */
function monthLabel(ym: string): string {
  if (getLang() === 'ko') return `${ym.replace('-', '년 ')}월` // i18n-ok: 한국어 표기(예전 문구 그대로)
  const [y, m] = ym.split('-').map(Number)
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { year: 'numeric', month: 'long' })
}

/** 양식 창들이 쓰는 것: 내가 글을 올릴 수 있는 채널들과, 채널마다 고를 수 있는 사람(비공개 채널은 그 채널의 사람만) */
function formCtxOf(chat: Chat): FormCtx {
  const me = chat.members.find((m) => m.me)?.user
  return {
    channels: chat.channels.filter((c) => c.kind !== 'dm' && !c.left && !c.archived && c.canPost).map((c) => ({ id: c.id, name: c.kind === 'public' ? `#${c.name}` : `🔒 ${channelTitle(c)}` })),
    peopleOf: (channel) => {
      const c = chat.channels.find((x) => x.id === channel)
      const list = c?.members?.length ? c.members : chat.members
      return list.map((m) => ({ user: m.user, name: m.name, me: m.user === me }))
    },
  }
}

interface ComposerProps {
  ws: string
  placeholder: string
  disabled?: string
  onSend(text: string, files: string[]): Promise<boolean>
  testid: string
  /** @로 고르는 것 */
  cands: MentionCand[]
  /** #으로 고르는 것 */
  refs: MentionCand[]
  onError(e: unknown): void
  /** 글을 쓰는 중(글자를 바꿀 때마다) */
  onTyping?(): void
  /** 쓰던 글과 따로, 글 하나를 바로 올린다(일정 공유). 올렸으면 true */
  onPost?(text: string): Promise<boolean>
  /** 양식을 채워 보낼 곳(채널과, 답글이면 스레드의 첫 메시지). 있으면 양식 단추를 보인다 */
  form?: { channel: string; thread?: string; ctx: FormCtx }
  /** 입력 칸 확장 플러그인(이 채널에서 쓰는 것). 첨부 옆 플러그인 단추로 띄운다 */
  plugins?: PluginInfo[]
  /** 플러그인에게 알릴 자리 */
  pluginCtx?: { ws: string; channel: string }
}

const MENU: Record<'@' | '#' | ':', [testid: string, label: string]> = {
  '@': ['mention-menu', t('People to mention')],
  '#': ['ref-menu', t('Channels or shared notes to link')],
  ':': ['emoji-menu', t('Emoji to insert')],
}
const MAX_ATTACH = 10

function Composer({ ws, placeholder, disabled, onSend, testid, cands, refs, onError, onTyping, onPost, form, plugins, pluginCtx }: ComposerProps) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [caret, setCaret] = useState(0)
  const [pick, setPick] = useState(0)
  /** Esc로 후보를 닫았다. 글을 고치면 다시 뜬다 */
  const [closed, setClosed] = useState(false)
  const [emoji, setEmoji] = useState(false)
  const [events, setEvents] = useState(false)
  const closeEvents = useCallback(() => setEvents(false), [])
  const [forms, setForms] = useState(false)
  const closeForms = useCallback(() => setForms(false), [])
  /** 올려 두고 아직 보내지 않은 첨부 */
  const [files, setFiles] = useState<StagedFile[]>([])
  const [staging, setStaging] = useState(0)
  const [over, setOver] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  /** 다음에 그린 뒤 커서를 둘 자리 */
  const moveTo = useRef<number | null>(null)
  const q = closed || disabled ? null : triggerQuery(text, caret)
  const hits = !q ? [] : q.sigil === ':' ? emojiCands(q.query) : filterCands(q.sigil === '@' ? cands : refs, q.query)
  const sel = Math.min(pick, hits.length - 1)
  // 앱 전체의 기호 규칙: 글 처음의 / 는 할 일(양식 보내기, 일정 공유, 파일 올리기, 이모지). 친 글로 거른다
  const slash = closed || disabled || caret !== text.length ? null : (/^\/([^\s/]*)$/.exec(text)?.[1] ?? null)
  const acts = [
    ...(form ? [{ key: 'form', label: t('Send a form'), keys: 'form approval request 양식 승인 신청 보고', run: () => setForms(true) }] : []), // i18n-ok
    ...(onPost ? [{ key: 'event', label: t('Share an event'), keys: 'event calendar meeting 일정 회의', run: () => setEvents(true) }] : []), // i18n-ok
    { key: 'attach', label: t('Attach files'), keys: 'file attach upload 파일 첨부 올리기', run: () => void staged(cmd('chat.pickFiles', { ws })) }, // i18n-ok
    { key: 'emoji', label: t('Insert emoji'), keys: 'emoji 이모지 이모티콘', run: () => setEmoji(true) }, // i18n-ok
  ]
  const actHits = slash === null ? [] : acts.filter((a) => !slash || a.label.toLowerCase().includes(slash.toLowerCase()) || a.keys.includes(slash.toLowerCase()))
  const actSel = Math.min(pick, actHits.length - 1)
  const runAct = (a: (typeof acts)[number]) => (setText(''), setCaret(0), a.run())

  // 워크스페이스를 바꾸면 올려 둔 첨부는 쓸 수 없다
  useEffect(() => setFiles([]), [ws])

  const send = async () => {
    if ((!text.trim() && files.length === 0) || busy || staging > 0) return
    setBusy(true)
    if (await onSend(text, files.map((f) => f.id))) {
      setText('')
      setFiles([])
    }
    setBusy(false)
  }
  const add = (list: StagedFile[]) =>
    setFiles((cur) => {
      const next = [...cur]
      for (const f of list) if (!next.some((x) => x.id === f.id)) next.push(f)
      if (next.length > MAX_ATTACH) onError(new Error(t('Up to {max} attachments per message.', { max: MAX_ATTACH })))
      return next.slice(0, MAX_ATTACH)
    })
  /** 올리는 동안은 보내기를 막는다 */
  const staged = async (p: Promise<StagedFile[]>) => {
    setStaging((n) => n + 1)
    try {
      add(await p)
    } catch (e) {
      onError(e)
    } finally {
      setStaging((n) => n - 1)
    }
  }
  const drop = (list: FileList | File[]) => {
    const picked = [...list].slice(0, MAX_ATTACH)
    if (picked.length) void staged(Promise.all(picked.map((f) => stageDropped(ws, f))))
  }
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (e.clipboardData.files.length === 0) return
    e.preventDefault()
    drop(e.clipboardData.files)
  }
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    setOver(false)
    // 앱 안의 노트·파일을 놓으면 그 링크를 커서 자리에 넣는다(보낸 글에서 이름으로 보임)
    const dl = disabled ? null : getDragLink(e)
    if (dl) {
      e.preventDefault()
      const at = area.current?.selectionStart ?? text.length
      const before = at > 0 && !/\s$/.test(text.slice(0, at)) ? ' ' : ''
      put(at, area.current?.selectionEnd ?? at, `${before}${dl.link} `)
      return
    }
    if (disabled || e.dataTransfer.files.length === 0) return
    e.preventDefault()
    drop(e.dataTransfer.files)
  }
  /** from~to를 s로 바꾸고 커서를 그 뒤에 둔다 */
  const put = (from: number, to: number, s: string) => {
    setText(text.slice(0, from) + s + text.slice(to))
    const pos = from + s.length
    setCaret(pos)
    moveTo.current = pos
  }
  // 바꾼 글이 그려진 바로 뒤에 커서를 옮긴다. 나중으로 미루면 그 사이에 친 글자의 앞으로 커서가 돌아간다
  useLayoutEffect(() => {
    const pos = moveTo.current
    if (pos === null) return
    moveTo.current = null
    area.current?.focus()
    area.current?.setSelectionRange(pos, pos)
  })
  const choose = (c: MentionCand) => q && put(q.from, caret, c.insert ?? `${q.sigil}${c.name} `)
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 한글 조합 중의 Enter는 글자를 확정하는 것이다. 보내지도 고르지도 않는다
    const composing = e.nativeEvent.isComposing || e.keyCode === 229
    if (actHits.length > 0 && !composing) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        return setPick((actSel + (e.key === 'ArrowDown' ? 1 : actHits.length - 1)) % actHits.length)
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        return runAct(actHits[actSel])
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        return setClosed(true)
      }
    }
    if (hits.length > 0 && !composing) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        return setPick((sel + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length)
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        return void choose(hits[sel])
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        return setClosed(true)
      }
    }
    if (e.key !== 'Enter' || e.shiftKey || composing) return
    e.preventDefault()
    void send()
  }
  return (
    <div
      className={`composer${over ? ' drop-over' : ''}`}
      data-testid={`${testid}-box`}
      onDragOver={(e) => {
        if (disabled || !(e.dataTransfer.types.includes('Files') || hasDragLink(e))) return
        e.preventDefault()
        if (hasDragLink(e)) e.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      {q && hits.length > 0 && (
        <ul className="mention-menu" data-testid={MENU[q.sigil][0]} role="listbox" aria-label={MENU[q.sigil][1]}>
          {hits.map((c, i) => (
            <li key={`${c.name}${c.insert ?? ''}`} role="option" aria-selected={i === sel} ref={keepSeen(i === sel)} className={i === sel ? 'selected' : ''} onMouseDown={(e) => (e.preventDefault(), void choose(c))}>
              <span>{q.sigil === ':' ? `${c.hint} :${c.name}:` : `${q.sigil}${c.name}`}</span>
              {q.sigil !== ':' && <span className="faint">{c.hint}</span>}
            </li>
          ))}
        </ul>
      )}
      {actHits.length > 0 && (
        <ul className="mention-menu" data-testid="action-menu" role="listbox" aria-label={t('Things to do (/)')}>
          {actHits.map((a, i) => (
            <li key={a.key} role="option" aria-selected={i === actSel} className={i === actSel ? 'selected' : ''} data-testid={`action-${a.key}`} onMouseDown={(e) => (e.preventDefault(), runAct(a))}>
              <span>/{a.label}</span>
            </li>
          ))}
        </ul>
      )}
      {emoji && (
        <EmojiPicker
          onPick={(e) => {
            const at = area.current?.selectionStart ?? text.length
            put(at, area.current?.selectionEnd ?? at, e)
            setEmoji(false)
          }}
          onClose={() => setEmoji(false)}
        />
      )}
      {events && onPost && <EventSharePicker onPick={onPost} onClose={closeEvents} onError={onError} />}
      {forms && form && !disabled && <FormPicker ws={ws} channel={form.channel} thread={form.thread} ctx={form.ctx} onClose={closeForms} onError={onError} />}
      <div className="composer-box">
        <StagedList files={files} onRemove={(id) => setFiles((cur) => cur.filter((f) => f.id !== id))} />
        <textarea
          ref={area}
          data-testid={testid}
          rows={Math.min(8, Math.max(1, text.split('\n').length))}
          value={text}
          maxLength={16000}
          disabled={!!disabled}
          placeholder={disabled || placeholder}
          onChange={(e) => {
            setText(e.target.value)
            setCaret(e.target.selectionStart)
            setClosed(false)
            setPick(0)
            if (e.target.value.trim()) onTyping?.()
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKey}
          onPaste={onPaste}
        />
        <div className="composer-bar">
          <div className="composer-tools">
            <IconButton icon="attach" label={t('Attach files (you can also drag or paste)')} data-testid={`${testid}-attach`} disabled={!!disabled || staging > 0} onClick={() => void staged(cmd('chat.pickFiles', { ws }))} />
            {plugins && pluginCtx && <ComposerPluginButton plugins={plugins} where="chat" context={pluginCtx} testid={testid} disabled={!!disabled} onDraft={(body) => setText((v) => (v.trim() ? `${v.replace(/\s+$/, '')}\n${body}` : body))} />}
            <IconButton icon="smile" label={t('Insert emoji')} data-testid={`${testid}-emoji`} disabled={!!disabled} onClick={() => setEmoji((v) => !v)} />
            {onPost && <IconButton icon="calendar" label={t('Share an event')} data-testid={`${testid}-event`} aria-pressed={events} disabled={!!disabled} onClick={() => setEvents((v) => !v)} />}
            {form && <IconButton icon="form" label={t('Send a form')} data-testid={`${testid}-form`} aria-pressed={forms} disabled={!!disabled} onClick={() => setForms((v) => !v)} />}
            <TagRulesButton />
          </div>
          <IconButton
            icon="send"
            className="send"
            label={staging > 0 ? t('Uploading…') : t('Send (Enter). Shift+Enter for a new line')}
            data-testid={`${testid}-send`}
            disabled={!!disabled || busy || staging > 0 || (!text.trim() && files.length === 0)}
            onClick={() => void send()}
          />
        </div>
      </div>
    </div>
  )
}

interface MessageProps {
  m: ChatMessage
  chat: Chat
  onOpenLink(link: string): void
  onThread?(): void
  flash(text: string): void
  onError(e: unknown): void
  canWrite: boolean
  admin: boolean
  canPin?: boolean
  /** 앞 글에 이어 붙여 보인다(머리 없이 글만) */
  compact?: boolean
  /** 찾아온 글이라 잠깐 강조한다 */
  lit?: boolean
  onMakeEvent?(m: ChatMessage): void
  onMakeTask?(m: ChatMessage): void
  onSaveToNote?(m: ChatMessage, note: NoteMeta | null): void
}

function Message({ m, chat, onOpenLink, onThread, flash, onError, canWrite, admin, canPin = false, compact = false, lit = false, onMakeEvent, onMakeTask, onSaveToNote }: MessageProps) {
  const [editing, setEditing] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  /** 오른쪽 클릭 메뉴의 자리 */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  /** 노트에 담기의 노트 고르기 */
  const [noting, setNoting] = useState(false)
  const menuBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e.target instanceof Node && menuBox.current?.contains(e.target)) return
      setMenu(null)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', close)
      window.removeEventListener('blur', close)
    }
  }, [menu])
  const event = isEventPost(m)
  const [rsvpOpen, setRsvpOpen] = useState(false)
  const rsvpAny = event && m.reactions.some((x) => RSVP.some((r) => r.emoji === x.emoji) && x.count > 0)
  // 참석 반응은 하나만: 다른 것을 골랐으면 그것을 거둔다
  const rsvp = async (emoji: string) => {
    if (!chat.ws) return
    try {
      for (const r of RSVP) {
        if (r.emoji !== emoji && m.reactions.find((x) => x.emoji === r.emoji)?.mine) await cmd('chat.react', { ws: chat.ws.id, message: m.id, emoji: r.emoji, on: false })
      }
      await chat.react(m, emoji)
    } catch (e) {
      onError(e)
    }
  }
  const copyLink = () => void navigator.clipboard.writeText(m.link).then(() => flash(t('Copied message link')))
  const act = (fn: () => void) => () => {
    setMenu(null)
    fn()
  }
  if (m.deleted)
    return (
      <li className={`msg deleted${lit ? ' lit' : ''}`} data-testid="msg" data-msg={m.id}>
        <span className="faint">{t('This message was deleted.')}</span>
        {onThread && m.replies > 0 && (
          <button className="link" onClick={onThread}>
            {t('{count} replies', { count: m.replies })}
          </button>
        )}
      </li>
    )
  return (
    <li
      className={`msg${m.mentionsMe ? ' mentions-me' : ''}${m.pinned ? ' pinned' : ''}${event ? ' event-post' : ''}${compact ? ' compact' : ''}${lit ? ' lit' : ''}${menu || picking || noting ? ' busy' : ''}`}
      data-testid="msg"
      data-msg={m.id}
      onContextMenu={(e) => {
        // 글을 골라 두었으면 OS 메뉴(복사)를 둔다
        if (editing !== null || window.getSelection()?.toString()) return
        e.preventDefault()
        setMenu({ x: Math.min(e.clientX, window.innerWidth - 220), y: Math.min(e.clientY, window.innerHeight - 340) })
      }}
    >
      {m.pinned && (
        <div className="msg-pinline" data-testid="msg-pinned">
          <Icon name="pin" />
          {m.pinnedBy ? t('Pinned by {name}', { name: m.pinnedBy }) : t('Pinned to this channel')}
        </div>
      )}
      {/* 마우스를 올리면 오른쪽 위에 뜨는 도구 줄. 글의 자리를 차지하지 않아 좁은 칸에서도 가려지지 않는다 */}
      <span className="msg-tools" role="toolbar" aria-label={t('Message actions')}>
        {canWrite &&
          QUICK.map((e) => (
            <button key={e} className="msg-quick" title={t('React')} onClick={() => void chat.react(m, e)}>
              {e}
            </button>
          ))}
        {canWrite && <IconButton icon="react" label={t('React with another emoji')} data-testid="react-more" onClick={() => setPicking((v) => !v)} />}
        {onThread && canWrite && <IconButton icon="reply" label={t('Reply')} onClick={onThread} />}
        {canPin && !m.thread && <IconButton icon="pin" label={m.pinned ? t('Unpin') : t('Pin to channel')} aria-pressed={!!m.pinned} data-testid="msg-pin" onClick={() => void chat.pin(m, !m.pinned)} />}
        <IconButton
          icon="more"
          label={t('More actions')}
          data-testid="msg-more"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setMenu(menu ? null : { x: Math.max(8, Math.min(r.right - 200, window.innerWidth - 220)), y: Math.min(r.bottom + 4, window.innerHeight - 340) })
          }}
        />
      </span>
      {menu && (
        <div className="channel-menu msg-menu" ref={menuBox} data-testid="msg-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
          {onThread && canWrite && (
            <button role="menuitem" onClick={act(onThread)}>
              {t('Reply')}
            </button>
          )}
          {onMakeEvent && (
            <button role="menuitem" data-testid="msg-menu-event" onClick={act(() => onMakeEvent(m))}>
              {t('Make an event')}
            </button>
          )}
          {onMakeTask && m.text.trim() && (
            <button role="menuitem" data-testid="msg-menu-task" onClick={act(() => onMakeTask(m))}>
              {t('Add as a task')}
            </button>
          )}
          {onSaveToNote && (
            <button role="menuitem" data-testid="msg-menu-note" onClick={act(() => setNoting(true))}>
              {t('Save to a note')}
            </button>
          )}
          {canPin && !m.thread && (
            <button role="menuitem" onClick={act(() => void chat.pin(m, !m.pinned))}>
              {m.pinned ? t('Unpin') : t('Pin to channel')}
            </button>
          )}
          <button role="menuitem" onClick={act(copyLink)}>
            {t('Copy link')}
          </button>
          {m.text && (
            <button role="menuitem" onClick={act(() => void navigator.clipboard.writeText(m.text).then(() => flash(t('Copied text'))))}>
              {t('Copy text')}
            </button>
          )}
          {m.mine && canWrite && !m.form && (
            <button role="menuitem" data-testid="msg-menu-edit" onClick={act(() => setEditing(m.text))}>
              {t('Edit text')}
            </button>
          )}
          {(m.mine || admin) && canWrite && (
            <button role="menuitem" className="danger" data-testid="msg-menu-delete" onClick={act(() => window.confirm(t('Delete this message? A deleted marker will remain.')) && void chat.remove(m))}>
              {t('Delete')}
            </button>
          )}
        </div>
      )}
      {noting && onSaveToNote && (
        <NotePicker
          onPick={(n) => {
            setNoting(false)
            onSaveToNote(m, n)
          }}
          onClose={() => setNoting(false)}
          onError={onError}
        />
      )}
      {picking && (
        <EmojiPicker
          onPick={(e) => {
            setPicking(false)
            void chat.react(m, e)
          }}
          onClose={() => setPicking(false)}
        />
      )}
      <div className="msg-row">
        <div className="msg-gutter">
          {compact ? (
            <span className="msg-gutter-time faint">{hmOf(m.at)}</span>
          ) : (
            <Avatar id={m.author} name={m.authorName || '?'} />
          )}
        </div>
        <div className="msg-main">
          {!compact && (
            <div className="msg-head">
              <strong>{m.authorName || t('(no name)')}</strong>
              <span className="faint" title={timeOf(m.at)}>
                {hmOf(m.at)}
              </span>
              {m.edited && <span className="faint">{t('(edited)')}</span>}
            </div>
          )}
          {/* 공유 노트에 단 댓글(글에 #제목 없이 노트를 가리킴): 어느 노트의 댓글인지 보인다 */}
          {m.refs
            .filter((r) => r.kind === 'note' && !r.names.some((n) => m.text.includes(`#${n}`)))
            .map((r) => (
              <button key={r.id} className="msg-on-note" data-testid="msg-on-note" onClick={() => onOpenLink(r.link)}>
                <Icon name="notes" />
                {t('Comment on {title}', { title: r.names[0] })}
              </button>
            ))}
          {editing === null ? (
            <>
              {m.form ? (
                <>
                  {m.flow?.note && (
                    <p className="flow-note" data-testid="flow-note">
                      {m.flow.note}
                    </p>
                  )}
                  <FormCard form={m.form} />
                </>
              ) : (
                m.text !== '' && <Body text={m.text} names={m.mentionNames} refs={m.refs} onOpenLink={onOpenLink} nameOf={(l) => linkName(chat, l)} />
              )}
              {m.flow && chat.ws && <MessageFlowView ws={chat.ws.id} message={m.id} flow={m.flow} form={m.form} ctx={formCtxOf(chat)} onError={onError} />}
            </>
          ) : (
            <form
              className="msg-edit"
              onSubmit={(e) => {
                e.preventDefault()
                if (editing.trim() && editing !== m.text) void chat.edit(m, editing)
                setEditing(null)
              }}
            >
              <textarea
                autoFocus
                value={editing}
                maxLength={16000}
                rows={Math.min(8, Math.max(1, editing.split('\n').length))}
                onChange={(e) => setEditing(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setEditing(null)
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault()
                    e.currentTarget.form?.requestSubmit()
                  }
                }}
              />
              <button type="submit">{t('Save')}</button>
              <button type="button" onClick={() => setEditing(null)}>
                {t('Cancel')}
              </button>
            </form>
          )}
          {chat.ws && <MessageFiles ws={chat.ws.id} message={m.id} files={m.files} flash={flash} onError={onError} />}
          {event && editing === null && (
            <div className="msg-rsvp" data-testid="msg-rsvp">
              {RSVP.map((r) => {
                const got = m.reactions.find((x) => x.emoji === r.emoji)
                return (
                  <button
                    key={r.emoji}
                    className={`chip${got?.mine ? ' on' : ''}`}
                    disabled={!canWrite}
                    aria-pressed={!!got?.mine}
                    data-testid={r.testid}
                    title={got?.names.length ? got.names.join(', ') : undefined}
                    onClick={() => void rsvp(r.emoji)}
                  >
                    {r.emoji} {r.label()}
                    {got ? ` ${got.count}` : ''}
                  </button>
                )
              })}
              {rsvpAny && <IconButton icon="list" className="msg-rsvp-who" label={t('See who responded')} data-testid="rsvp-who-open" onClick={() => setRsvpOpen(true)} />}
            </div>
          )}
          {rsvpOpen && <RsvpDialog reactions={m.reactions} onClose={() => setRsvpOpen(false)} />}
          {(m.reactions.some((r) => !event || !RSVP.some((x) => x.emoji === r.emoji)) || (onThread && m.replies > 0)) && (
            <div className="msg-foot">
              {m.reactions.filter((r) => !event || !RSVP.some((x) => x.emoji === r.emoji)).map((r) => (
                <button key={r.emoji} className={`chip${r.mine ? ' on' : ''}`} disabled={!canWrite} title={r.names.length ? r.names.join(', ') : undefined} onClick={() => void chat.react(m, r.emoji)}>
                  {r.emoji} {r.count}
                </button>
              ))}
              {onThread && m.replies > 0 && (
                <button className="replies" data-testid="replies" onClick={onThread}>
                  <Icon name="reply" />
                  <strong>{t('{count} replies', { count: m.replies })}</strong>
                  {m.lastReplyAt ? <span className="faint">{t('Last reply {time}', { time: timeOf(m.lastReplyAt) })}</span> : null}
                  {m.following ? <Icon name="bell" /> : null}
                </button>
              )}
            </div>
          )}
          {compact && m.edited && <span className="faint msg-edited">{t('(edited)')}</span>}
        </div>
      </div>
    </li>
  )
}

/** 채널에 고정한 메시지 목록(머리의 압정 단추로 연다) */
function PinList({ ws, channel, onOpen, onUnpin, onError, onClose }: { ws: string; channel: ChannelInfo; onOpen(id: string): void; onUnpin?(m: ChatMessage): void; onError(e: unknown): void; onClose(): void }) {
  const [pins, setPins] = useState<ChatPin[] | null>(null)
  const box = useRef<HTMLDivElement>(null)
  // 고정 수가 바뀌면 다시 읽는다
  useEffect(() => {
    let live = true
    void cmd('chat.pins', { ws, channel: channel.id }).then((p) => live && setPins(p), onError)
    return () => {
      live = false
    }
  }, [ws, channel.id, channel.pins, onError])
  useEffect(() => {
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e.target instanceof Node && box.current?.parentElement?.contains(e.target)) return
      onClose()
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', close)
    }
  }, [onClose])
  return (
    <div className="pins-pop" ref={box} data-testid="pins" role="dialog" aria-label={t('Pinned messages')}>
      <div className="pins-title">
        <strong>{t('Pinned messages')}</strong>
        <span className="faint">{t('Everyone in this channel sees these.')}</span>
      </div>
      {pins === null ? (
        <p className="faint">{t('Loading…')}</p>
      ) : pins.length === 0 ? (
        <p className="faint" data-testid="pins-empty">
          {t('Nothing pinned yet. Hover over a message and click the pin to keep it here.')}
        </p>
      ) : (
        <ul>
          {pins.map((p) => (
            <li key={p.id} data-testid="pin-item">
              {p.message ? (
                <button className="pin-open" onClick={() => onOpen(p.id)}>
                  <span className="pin-meta faint">
                    {p.message.authorName} · {timeOf(p.message.at)}
                  </span>
                  <span className="pin-text">{p.message.text || t('(attachment)')}</span>
                </button>
              ) : (
                <span className="faint">{t('A message from {month} that this device has not fetched yet', { month: monthLabel(p.seg) })}</span>
              )}
              <span className="pin-by faint">{t('Pinned by {name}', { name: p.byName || t('(no name)') })}</span>
              {onUnpin && p.message && <IconButton icon="close" label={t('Unpin')} data-testid="pin-remove" onClick={() => onUnpin(p.message!)} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** 워크스페이스가 아직 없을 때의 채팅 탭 튜토리얼(따로 기록한다: 워크스페이스가 생긴 뒤 채널 튜토리얼이 처음 한 번 뜨게) */
export function chatStartTour(): TourStep[] {
  return [
    { target: '[data-testid=chat-blank]', title: t('Chat with your team'), body: t("Chat works in a workspace: your team's own space with channels and direct messages. Everyone's devices connect to each other directly, without a server, so you need one first.") },
    { target: '[data-testid=ws-create]', title: t('Create a workspace'), body: t('Make a workspace for your team. You choose a name and a group password, and get an invite code to give to the others.') },
    { target: '[data-testid=ws-join]', title: t('Join a workspace'), body: t('Got an invite code from a teammate? Join with it and the group password. Your devices connect directly; no server is involved.') },
    { target: '[data-testid=chat-tour]', title: t('See this again'), body: t('Press this whenever you want to go through the tutorial again.') },
  ]
}

/** 채팅 탭 튜토리얼의 단계(화면에 없는 것은 건너뛴다) */
export function chatTour(): TourStep[] {
  return [
    { target: '[data-testid=ws-select]', title: t('Workspace'), body: t('A workspace is your team. Switch between them here; ⚙ opens its settings, such as people, forms and the plugins of the input box.') },
    { target: '[data-testid=channels]', title: t('Channels'), body: t('Talk by topic in channels. Right-click a channel to pin it, put it in a section, choose its input box plugins or leave it.') },
    { target: '[data-testid=channel-add]', title: t('New channel'), body: t('Make a channel for a topic or a team. It can be open to everyone in the workspace or private.') },
    { target: '[data-testid=dm-add]', title: t('Direct messages'), body: t('Talk with one person or a few people outside the channels.') },
    { target: '[data-testid=channel-title]', title: t('Channel settings'), body: t('Press the channel name to see its people, change the topic, write team instructions for the AI and register forms.') },
    { target: '[data-testid=chtabs]', title: t('Channel tabs'), body: t('Besides messages, a channel can keep notes, links and plugins as tabs. Press + to add one.') },
    { target: '[data-testid=msgs]', title: t('Messages'), body: t('Point at a message to reply in a thread, react, pin it, or turn it into a task, a note or an event.') },
    { target: '[data-testid=composer-box]', title: t('Write a message'), body: t('@ mentions a person, # points to a channel or note, and / at the start picks a form, an event, a file or an emoji. Drag files in to share them.') },
    { target: '[data-testid=composer-form]', title: t('Forms'), body: t('Send a registered form, such as a release approval. People answer with its buttons, and the AI can fill it in for you.') },
    { target: '[data-testid=channel-ai-menu]', title: t('AI for this channel'), body: t('Ask the AI to summarize what you missed, or hand work about this channel to the Work tab.') },
    { target: '[data-testid=pins-open]', title: t('Pinned messages'), body: t('Messages pinned in this channel, kept where everyone can find them.') },
    { target: '[data-testid=ws-create-more]', title: t('Create or join another'), body: t('You can be in several workspaces. Create another one or join one with an invite code here.') },
    { target: '[data-testid=chat-tour]', title: t('See this again'), body: t('Press this whenever you want to go through the tutorial again.') },
  ]
}

export function ChatMain({ chat, onOpenLink, onSettings, onThreadToNote, flash, onError, preview, onMakeEvent, onMakeTask, onSaveToNote, plugins = [] }: MainProps) {
  const { ws, channel } = chat
  const closeNote = useCallback(() => chat.selectNote(null), [chat.selectNote])
  const pins = usePins()
  const list = useRef<HTMLUListElement>(null)
  const stick = useRef(true)
  const lastId = chat.messages[chat.messages.length - 1]?.id
  const cands = useMemo(() => mentionCands(chat.members, chat.groups), [chat.members, chat.groups])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const formCtx = useMemo(() => formCtxOf(chat), [chat.channels, chat.members])
  const refs = useMemo(() => refCands(chat.channels, chat.notes), [chat.channels, chat.notes])
  const [dialog, setDialog] = useState<ChannelTab | null>(null)
  const [pinsOpen, setPinsOpen] = useState(false)
  // 튜토리얼: 워크스페이스가 없을 때(무엇인지, 만들기·참여)와 채널이 처음 보일 때를 따로 한 번씩. 💡로 다시
  // 따로 적으므로 처음 것을 본 뒤에도 워크스페이스가 생기면 채널 튜토리얼이 뜬다(화면에 없는 단계는 건너뛴다)
  const startTour = useTour('chat-start', !ws)
  const tour = useTour('chat', !!channel)
  useEffect(() => (setDialog(null), setPinsOpen(false)), [channel?.id])
  // 채널 탭: 지금 보는 탭(null이면 메시지)과 노트 탭에서 고른 노트, 탭을 더하거나 고치는 창
  const [tabId, setTabId] = useState<string | null>(null)
  const [tabNote, setTabNote] = useState<string | null>(null)
  const [tabEdit, setTabEdit] = useState<{ tab?: ChannelTabInfo } | null>(null)
  useEffect(() => (setTabId(null), setTabNote(null), setTabEdit(null)), [channel?.id])
  // 나간 채널은 탭도 대화도 보이지 않는다(목록에서 눌렀든 #채널·글 링크로 왔든). 다시 참여해야 보인다
  const gone = !!channel?.left
  const tab = gone ? null : (channel?.tabs.find((x) => x.id === tabId) ?? null)
  // 보던 탭이 지워졌으면 메시지로 돌아간다
  useEffect(() => {
    if (tabId && !tab) setTabId(null)
  }, [tabId, tab])
  const tabPlugins = useMemo(() => plugins.filter((p) => p.places.channelTab), [plugins])
  // 채널 머리의 AI 단추를 막는 까닭(워크스페이스의 AI 접근이 꺼짐, 또는 이 채널을 AI에게 숨김)
  const aiOff = !ws?.aiAccess ? t('Turn on AI access for this workspace in Settings > AI first') : channel?.aiHidden ? t('This channel is hidden from AI (channel menu)') : undefined
  // 스레드 칸과 노트 칸의 너비. 왼쪽 가장자리를 끌어 바꾸고, 이 기기의 화면에만 둔다
  const [threadW, setThreadW] = useState(() => Number(localStorage.getItem('krillspace.threadWidth')) || 0)
  const [noteW, setNoteW] = useState(() => Number(localStorage.getItem('krillspace.sideNoteWidth')) || 0)
  const dragAside = (key: string, start: number, set: (w: number) => void) => (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    const aside = el.parentElement!
    const box = aside.parentElement!.getBoundingClientRect()
    const right = aside.getBoundingClientRect().right
    el.setPointerCapture(e.pointerId)
    let w = start
    const move = (ev: PointerEvent) => {
      // 본문은 적어도 320px 남긴다
      w = Math.round(Math.min(Math.max(right - ev.clientX, 260), Math.max(260, box.width - 320)))
      set(w)
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      localStorage.setItem(key, String(w))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const dragThread = dragAside('krillspace.threadWidth', threadW, setThreadW)
  const resetThread = () => {
    setThreadW(0)
    localStorage.removeItem('krillspace.threadWidth')
  }
  // 대화 옆에 띄운 공유 노트(이 워크스페이스의 것). 노트를 보면서 채널이나 스레드에서 이야기한다
  const [sideNote, setSideNote] = useState<string | null>(null)
  useEffect(() => setSideNote(null), [ws?.id])
  // 노트가 지워졌으면 닫는다
  useEffect(() => {
    if (sideNote && !chat.notes.some((n) => n.id === sideNote)) setSideNote(null)
  }, [sideNote, chat.notes])
  /** 대화 안의 링크: 이 워크스페이스의 공유 노트는 대화 옆에 띄우고, 나머지는 앱이 연다 */
  const openIn = useCallback(
    (link: string) => {
      const m = /^krillspace:\/\/wsnote\/([0-9a-f]{32})~([0-9a-f]{32})$/.exec(link)
      if (m && m[1] === ws?.id) setSideNote(m[2])
      else onOpenLink(link)
    },
    [ws?.id, onOpenLink],
  )
  /** 공유 노트를 대화에 보낸다(스레드를 주면 그 스레드에) */
  const shareNote = async (n: WsNoteInfo, thread?: string) => {
    if (await chat.post(n.link, thread)) flash(thread ? t('Shared the note in the thread') : t('Shared the note in the channel'))
  }

  // 새 메시지가 오면, 맨 아래를 보고 있었을 때만 따라 내려간다
  useLayoutEffect(() => {
    const el = list.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [lastId, channel?.id])
  useEffect(() => {
    stick.current = true
  }, [channel?.id])

  // 고정 목록·멘션 모아보기에서 누른 글로 찾아간다: 그 글이 가운데 오게 스크롤하고 잠깐 강조한다
  const threadList = useRef<HTMLUListElement>(null)
  const [lit, setLit] = useState<string[]>([])
  const light = useCallback((id: string) => {
    setLit((cur) => [...cur.filter((x) => x !== id), id])
    window.setTimeout(() => setLit((cur) => cur.filter((x) => x !== id)), 2600)
  }, [])
  const { jump, more: hasMore, messages: shown, thread: threadShown } = chat
  // 아래 효과는 글 목록이 바뀔 때만 돌아야 한다(함수는 그릴 때마다 새로 만들어지므로 ref로 부른다)
  const jumpFns = useRef({ doneJump: chat.doneJump, loadOlder: chat.loadOlder, flash })
  jumpFns.current = { doneJump: chat.doneJump, loadOlder: chat.loadOlder, flash }
  useEffect(() => {
    const { doneJump, loadOlder, flash } = jumpFns.current
    if (!jump?.root || channel?.id !== jump.channel) return
    // 채널을 막 바꿨으면 아직 앞 채널의 글이다. 이 채널의 글이 올 때까지 기다린다
    if (shown.length === 0 || shown[0].channel !== jump.channel) return
    const el = list.current?.querySelector<HTMLElement>(`[data-msg="${jump.root}"]`)
    if (el) {
      stick.current = false
      el.scrollIntoView({ block: 'center' })
      light(jump.root)
      doneJump('root')
    } else if (hasMore && shown.length < MAX_SHOWN) {
      // 더 앞의 글이다: 보일 때까지 앞쪽을 더 읽는다
      loadOlder()
    } else {
      doneJump('root')
      flash(t("That message is further back than this device has loaded. Use 'Fetch messages' at the top to load earlier months."))
    }
  }, [jump, shown, channel?.id, hasMore, light])
  useEffect(() => {
    if (!jump?.reply || !threadShown?.some((m) => m.id === jump.reply)) return
    const el = threadList.current?.querySelector<HTMLElement>(`[data-msg="${jump.reply}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center' })
    light(jump.reply)
    jumpFns.current.doneJump('reply')
  }, [jump, threadShown, light])

  if (!ws)
    return (
      <div className="blank" data-testid="chat-blank">
        {startTour.open && <Tour steps={chatStartTour()} onClose={startTour.close} testid="tour-chat" />}
        <span className="blank-icon"><Icon name="chat" /></span>
        <IconButton icon="tour" label={t('Tutorial: what each part of Chat does')} data-testid="chat-tour" onClick={startTour.start} />
        <p>{t('Create a workspace or join with an invite code.')}</p>
        <p className="faint">{t('Devices in the same workspace connect directly to chat. No server is involved.')}</p>
      </div>
    )

  if (chat.note || chat.noteBrowser) {
    const b = chat.noteBrowser
    const known = new Set(chat.channels.map((c) => c.id))
    // 연 노트가 있으면 그 노트의 채널, 아니면 고른 채널의 노트 화면. 이 기기가 모르는 채널의 노트는 채널 없는 노트와 함께 보인다
    const chId = chat.note ? (chat.note.channel && known.has(chat.note.channel) ? chat.note.channel : null) : (b?.channel ?? null)
    const ch = chId ? chat.channels.find((c) => c.id === chId) : undefined
    const inThis = (c?: string) => (chId ? c === chId : !c || !known.has(c))
    return (
      <div className="chat">
        <div className="chat-col">
          <NoteBrowser
            key={chId ?? ''}
            ws={ws.id}
            channel={ch}
            notes={chat.notes.filter((n) => inThis(n.channel))}
            folders={chat.noteFolders.filter((f) => (chId ? f.channel === chId : !f.channel))}
            folder={b?.folder}
            note={chat.note}
            renderNote={(n) => (
              <SharedNoteView
                aiAccess={!!ws.aiAccess}
                ws={ws.id}
                note={n.id}
                channels={chat.channels}
                preview={preview}
                onOpenLink={onOpenLink}
                onError={onError}
                flash={flash}
                onGone={closeNote}
                actions={(info) => {
                  // 노트의 채널(없으면 보던 채널)로 가서 대화 옆에 띄운다
                  const target = info.channel && known.has(info.channel) ? info.channel : (chat.channel?.id ?? chat.channels.find((c) => !c.archived && !c.left && c.kind === 'public')?.id)
                  if (!target) return null
                  return (
                    <IconButton
                      icon="sideNote"
                      data-testid="wsnote-beside"
                      label={t('Discuss beside the conversation')}
                      onClick={() => {
                        setSideNote(info.id)
                        chat.selectNote(null)
                        chat.openNoteBrowser(null)
                        chat.selectChannel(target)
                      }}
                    />
                  )
                }}
              />
            )}
            canWrite={ws.phase === 'active'}
            onOpen={(id) => chat.selectNote(id)}
            onCloseNote={closeNote}
            onClose={() => (chat.selectNote(null), chat.openNoteBrowser(null))}
            onPlace={(note, folder) => void chat.placeNote(note, folder)}
            onCreateNote={(title, folder) => void chat.createNote(title, chId ?? undefined, folder)}
            onCreateFolder={(name, parent) => void chat.createFolder(name, chId ?? undefined, parent)}
            onRenameFolder={(id, name) => void chat.renameFolder(id, name)}
            onDeleteFolder={(id) => void chat.deleteFolder(id)}
            pinned={new Set(pins.links)}
            onPin={(link, on) => void pins.set(link, on).catch(onError)}
          />
        </div>
      </div>
    )
  }

  if (chat.activity)
    return (
      <div className="chat">
        <div className="chat-col">
          <ActivityView activity={chat.activity} channels={chat.channels} onOpen={(m) => void chat.goto({ ws: ws.id, message: m.id })} onClose={() => chat.openActivity(false)} />
        </div>
      </div>
    )

  const canWrite = ws.phase === 'active'
  /** 비공개 채널이나 DM의 키를 아직 받지 못했다 */
  const locked = channel?.ready === false
  const why = locked
    ? t("This conversation's key has not arrived yet")
    : canWrite
      ? undefined
      : ws.phase === 'readonly'
        ? t('You cannot post because this workspace is read-only')
        : ws.phase === 'revoked'
          ? t('You cannot post because you were removed from the workspace')
          : t('Joining is not finished yet')
  const admin = ws.role === 'admin'
  const root = chat.thread?.[0]

  const toNote = () => {
    if (!chat.thread?.length || !channel) return
    const lines = chat.thread.filter((m) => !m.deleted).map((m) => `- **${m.authorName}** (${timeOf(m.at)}): ${m.text.replace(/\n/g, '\n  ')}${m.files.length ? t(' (attachments: {names})', { names: m.files.map((f) => f.name).join(', ') }) : ''}`)
    const first = chat.thread[0]
    // 노트의 파일 이름은 로그에 남는다. 채널 이름은 제목이 아니라 본문에 적는다
    const title = t('Thread notes {time}', { time: timeOf(first.at).replace(/[:.]/g, '-') })
    onThreadToNote(title, `${channel.kind === 'public' ? `#${channel.name}` : channelTitle(channel)} · [${t('Open thread')}](${first.link.replace('krillspace://msg/', 'krillspace://thread/')})\n\n${lines.join('\n')}\n`)
  }

  return (
    <div className="chat">
      {tour.open && <Tour steps={chatTour()} onClose={tour.close} testid="tour-chat" />}
      <div className="chat-col">
        {(ws.phase === 'joining' || ws.phase === 'refused') && (
          <div className="conflict" role="status" data-testid="ws-banner">
            <div>
              {ws.phase === 'joining'
                ? t("Waiting to connect to other devices. A workspace member's app needs to be running.")
                : t('Could not join because the password was wrong.')}
            </div>
            <div className="conflict-actions">
              <button onClick={() => onSettings(ws)}>{ws.phase === 'joining' ? t('Enter address') : t('Re-enter password')}</button>
            </div>
          </div>
        )}
        {channel ? (
          <>
            <div className="chat-head">
              <button type="button" className="channel-title" data-testid="channel-title" title={t('Channel settings')} onClick={() => setDialog('about')}>
                <strong>{channelTitle(channel)}</strong>
                <Icon name="chevronDown" />
              </button>
              <span className="faint" data-testid="channel-topic" title={channel.description || undefined}>
                {channel.description || ws.name}
              </span>
              {channel.kind !== 'public' && (
                <button type="button" className="ghost" data-testid="channel-members-open" title={t('People in this conversation')} onClick={() => setDialog('members')}>
                  👥 {t('{count} people', { count: channel.members?.length ?? 0 })}
                </button>
              )}
              <select
                className="ghost"
                aria-label={t('Notifications for this channel')}
                title={t('Choose what this device notifies you about in this channel')}
                data-testid="channel-notify"
                value={channel.notify}
                onChange={(e) => void chat.setNotify(channel.id, e.target.value as ChatNotifyMode)}
              >
                <option value="all">🔔 {t('All messages')}</option>
                <option value="mentions">🔔 {t('Mentions & threads only')}</option>
                <option value="mute">🔕 {t('Mute')}</option>
              </select>
              <AiMenu
                testid="channel-ai-menu"
                label={t('AI for this channel')}
                off={aiOff}
                items={[
                  { key: 'missed', testid: 'channel-missed', label: t('Summarize what I missed'), run: () => askAgent(missedPrompt({ ws: ws.id, channel: channel.id, name: channelTitle(channel), link: channel.link, unread: channel.unread })) },
                  { key: 'board', testid: 'channel-board', label: t('Ask in the Work tab'), run: openBoard },
                  ...(channel.kind !== 'dm' ? [{ key: 'terminal', testid: 'channel-ai', label: t('Open AI in the terminal'), run: () => openChannelAi({ ws: ws.id, channel: channel.id, name: channelTitle(channel) }) }] : []),
                ]}
                extra={(close) => (channel.kind !== 'dm' ? <TeamPromptItems ws={ws.id} channel={channel.id} name={channelTitle(channel)} onDone={close} onError={onError} /> : null)}
              />
              <span className="pins-anchor">
                <IconButton icon="pin" label={t('Pinned messages ({count})', { count: channel.pins })} aria-pressed={pinsOpen} data-testid="pins-open" onClick={() => setPinsOpen((v) => !v)} />
                {channel.pins > 0 && <span className="pins-count">{channel.pins}</span>}
                {pinsOpen && (
                  <PinList
                    ws={ws.id}
                    channel={channel}
                    onError={onError}
                    onOpen={(id) => {
                      setPinsOpen(false)
                      void chat.goto({ ws: ws.id, message: id })
                    }}
                    onUnpin={channel.canPin && canWrite ? (m) => void chat.pin(m, false) : undefined}
                    onClose={() => setPinsOpen(false)}
                  />
                )}
              </span>
              <IconButton icon="tour" label={t('Tutorial: what each part of Chat does')} data-testid="chat-tour" onClick={tour.start} />
              <IconButton icon="link" label={t('Copy link')} onClick={() => void navigator.clipboard.writeText(`[${channel.kind === 'public' ? `#${channel.name}` : channelTitle(channel)}](${channel.link})`).then(() => flash(t('Copied channel link')))} />
            </div>
            {!gone && <ChannelTabBar
              channel={channel}
              notes={chat.notes}
              active={tab?.id ?? null}
              canShare={canWrite && channel.canTab && !channel.archived}
              flash={flash}
              onOpenLink={onOpenLink}
              onEdit={(x) => setTabEdit({ tab: x })}
              onPick={(x, note) => {
                setTabId(x?.id ?? null)
                setTabNote(note ?? null)
              }}
            />}
            {tabEdit && (
              <ChannelTabDialog
                ws={ws.id}
                channel={channel}
                tab={tabEdit.tab}
                notes={chat.notes.filter((n) => n.channel === channel.id)}
                plugins={tabPlugins}
                canShare={canWrite && channel.canTab && !channel.archived}
                shareWhy={channel.archived ? t('This channel is archived.') : !canWrite ? t('You can only read this workspace right now.') : t('Only channel admins can change the tabs everyone sees here.')}
                onError={onError}
                onClose={() => setTabEdit(null)}
                onSaved={() => setTabEdit(null)}
                onDeleted={(id) => {
                  setTabEdit(null)
                  if (tabId === id) setTabId(null)
                }}
              />
            )}
            {dialog && (
              <ChannelDialog
                ws={ws.id}
                channel={channel}
                members={chat.members}
                canWrite={canWrite}
                tab={dialog}
                onTab={setDialog}
                onNotify={(mode) => void chat.setNotify(channel.id, mode)}
                onAddMember={(u) => chat.addMember(channel.id, u)}
                onRemoveMember={(u) => chat.removeMember(channel.id, u)}
                onLeave={() => {
                  if (channel.left) return void chat.rejoin(channel.id).then(() => setDialog(null))
                  if (!window.confirm(leaveQuestion(channel))) return
                  setDialog(null)
                  void chat.leave(channel.id)
                }}
                onChanged={chat.reloadChannels}
                onError={onError}
                flash={flash}
                onClose={() => setDialog(null)}
              />
            )}
            {channel.left && (
              <div className="conflict" role="status" data-testid="channel-left">
                <div>{t('You left this channel, so its messages are not shown here. Rejoin to read and write again. Other people still see it.')}</div>
                <div className="conflict-actions">
                  <button data-testid="channel-rejoin" onClick={() => void chat.rejoin(channel.id)}>
                    {t('Rejoin')}
                  </button>
                </div>
              </div>
            )}
            {channel.archived && (
              <div className="conflict" role="status" data-testid="channel-archived">
                <div>{t('This channel is archived. Everyone can still read it, but no one can post, reply or pin.')}</div>
                {channel.manager && canWrite && (
                  <div className="conflict-actions">
                    <button data-testid="channel-unarchive" onClick={() => void cmd('chat.setChannel', { ws: ws.id, channel: channel.id, archived: false }).catch(onError)}>
                      {t('Unarchive')}
                    </button>
                  </div>
                )}
              </div>
            )}
            {locked && (
              <div className="conflict" role="status" data-testid="channel-locked">
                <div>{t("This conversation's key has not arrived yet. You can read and write once you connect to the app of a member in this conversation.")}</div>
              </div>
            )}
            {gone && (
              <p className="faint channel-gone" data-testid="channel-gone">
                <Icon name="leave" /> {t('Messages in a channel you left are hidden.')}
              </p>
            )}
            <div className={`chat-body${tab || gone ? ' off' : ''}`} aria-hidden={tab || gone ? true : undefined}>
            <ul
              className="msgs"
              ref={list}
              data-testid="msgs"
              onScroll={(e) => {
                const el = e.currentTarget
                stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
              }}
            >
              {chat.more && (
                <li className="msg-more">
                  <button className="link" onClick={chat.loadOlder}>
                    {t('Show earlier messages')}
                  </button>
                </li>
              )}
              {!chat.more && chat.older && (
                <li className="msg-more" data-testid="older">
                  {chat.fetchingOlder ? (
                    <span className="faint">{t('Fetching messages from {month}…', { month: monthLabel(chat.older) })}</span>
                  ) : (
                    <button className="link" data-testid="older-fetch" onClick={() => void chat.fetchOlder()} title={t('This device only fetches the last two months of messages in advance. Earlier messages are fetched when you view them.')}>
                      {t('Fetch messages from {month}', { month: monthLabel(chat.older) })}
                    </button>
                  )}
                </li>
              )}
              {chat.messages.map((m, i) => {
                const prev = chat.messages[i - 1]
                const newDay = !prev || dayKey(prev.at) !== dayKey(m.at)
                return (
                  <Fragment key={m.id}>
                    {newDay && (
                      <li className="day-sep" role="separator">
                        <span>{dayLabel(m.at)}</span>
                      </li>
                    )}
                    <Message m={m} compact={!newDay && follows(prev, m)} lit={lit.includes(m.id)} chat={chat} onOpenLink={openIn} onThread={() => chat.openThread(m.id)} flash={flash} onError={onError} canWrite={canWrite && !channel.archived} admin={admin} canPin={canWrite && channel.canPin} onMakeEvent={onMakeEvent} onMakeTask={onMakeTask} onSaveToNote={onSaveToNote} />
                  </Fragment>
                )
              })}
              {chat.messages.length === 0 && <li className="msg-more faint">{t('No messages yet.')}</li>}
            </ul>
            <div className="typing faint" data-testid="typing" aria-live="polite">
              {chat.typing.length === 1
                ? t('{name} is typing…', { name: chat.typing[0] })
                : chat.typing.length === 2
                  ? t('{a} and {b} are typing…', { a: chat.typing[0], b: chat.typing[1] })
                  : chat.typing.length > 2
                    ? t('Several people are typing…')
                    : ''}
            </div>
            <Composer ws={ws.id} testid="composer" cands={cands} refs={refs} onError={onError} onTyping={chat.sendTyping} placeholder={t('Message {name} · @ mention · # channel or note', { name: channel.kind === 'public' ? `#${channel.name}` : channelTitle(channel) })} disabled={why ?? (channel.archived ? t('This channel is archived. No one can post.') : channel.canPost ? undefined : t('Only channel admins can post in this channel. You can reply in threads.'))} onSend={(text, f) => chat.post(text, undefined, f)} onPost={(text) => chat.post(text)} form={{ channel: channel.id, ctx: formCtx }} plugins={chatComposerPlugins(ws, channel.id, plugins)} pluginCtx={{ ws: ws.id, channel: channel.id }} />
            </div>
            {tab && (
              <div className="chtab-body" data-testid="chtab-body" data-tab={tab.id}>
                {tab.kind === 'plugin' ? (
                  tabPlugins.some((p) => p.id === tab.plugin?.id) ? (
                    <PluginPanel key={`${channel.id}:${tab.id}`} plugin={tabPlugins.find((p) => p.id === tab.plugin?.id)!} place="channelTab" context={{ ws: ws.id, channel: channel.id }} onOpenLink={(l) => (/^krillspace:\/\/(msg|thread|channel)\//.test(l) && setTabId(null), openIn(l))} />
                  ) : (
                    <div className="blank" data-testid="chtab-missing">
                      <span className="blank-icon"><Icon name="plugins" /></span>
                      <p>{t('This tab needs the plugin "{name}". Install it and turn it on in Settings > Plugins.', { name: tab.plugin?.name ?? '' })}</p>
                    </div>
                  )
                ) : tabNote && chat.notes.some((n) => n.id === tabNote) ? (
                  <SharedNoteView
                    key={tabNote}
                    aiAccess={!!ws.aiAccess}
                    ws={ws.id}
                    note={tabNote}
                    channels={chat.channels}
                    preview={preview}
                    onOpenLink={openIn}
                    onError={onError}
                    flash={flash}
                    onGone={() => setTabNote(null)}
                    actions={(info) => <IconButton icon="expand" label={t('Open in full view')} onClick={() => chat.selectNote(info.id)} />}
                  />
                ) : (
                  <div className="blank" data-testid="chtab-missing">
                    <span className="blank-icon"><Icon name="notes" /></span>
                    <p>{tabNotes(tab, chat.notes).length > 0 ? t('Pick a note from the tab.') : t('The notes of this tab were deleted or have not arrived on this device yet.')}</p>
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="blank">
            <span className="blank-icon"><Icon name="chat" /></span>
            <p>{canWrite ? t('Pick a channel on the left or create a new one.') : t('No channels yet.')}</p>
          </div>
        )}
      </div>
      {sideNote && channel && (
        <aside className="thread side-note" data-testid="side-note" style={noteW ? { width: noteW, maxWidth: 'calc(100% - 320px)' } : undefined}>
          <div
            className="thread-grip"
            role="separator"
            aria-orientation="vertical"
            aria-label={t('Resize note')}
            onPointerDown={dragAside('krillspace.sideNoteWidth', noteW, setNoteW)}
            onDoubleClick={() => (setNoteW(0), localStorage.removeItem('krillspace.sideNoteWidth'))}
          />
          <SharedNoteView
            key={sideNote}
            aiAccess={!!ws.aiAccess}
            ws={ws.id}
            note={sideNote}
            channels={chat.channels}
            preview={preview}
            compact
            onOpenLink={openIn}
            onError={onError}
            flash={flash}
            onGone={() => setSideNote(null)}
            actions={(info) => (
              <>
                {canWrite && !channel.archived && channel.canPost && (
                  <IconButton icon="share" data-testid="side-note-share" label={t('Share in this channel')} onClick={() => void shareNote(info)} />
                )}
                {canWrite && !channel.archived && root && (
                  <IconButton icon="reply" data-testid="side-note-share-thread" label={t('Share in the open thread')} onClick={() => void shareNote(info, root.id)} />
                )}
                <IconButton icon="expand" label={t('Open in full view')} onClick={() => (setSideNote(null), chat.selectNote(info.id))} />
                <IconButton icon="close" data-testid="side-note-close" label={t('Close note')} onClick={() => setSideNote(null)} />
              </>
            )}
          />
        </aside>
      )}
      {root && chat.thread && !gone && (
        <aside className="thread" data-testid="thread" style={threadW ? { width: threadW, maxWidth: 'calc(100% - 320px)' } : undefined}>
          <div className="thread-grip" role="separator" aria-orientation="vertical" aria-label={t('Resize thread')} data-testid="thread-grip" onPointerDown={dragThread} onDoubleClick={resetThread} />
          <div className="chat-head">
            <strong>
              {t('Thread')}
              {channel && <span className="thread-where faint">{channel.kind === 'public' ? `#${channel.name}` : channelTitle(channel)}</span>}
            </strong>
            <button
              className="ghost"
              data-testid="thread-follow"
              aria-pressed={!!root.following}
              title={root.following ? t('You will be notified of replies in this thread. Click to turn off.') : t('Replies in this thread are not notified (mentions still are). Click to turn on.')}
              onClick={() => void chat.follow(root.id, !root.following)}
            >
              {root.following ? `🔔 ${t('Notifications on')}` : `🔕 ${t('Notifications off')}`}
            </button>
            <IconButton icon="noteAdd" label={t('Save as note')} data-testid="thread-note" onClick={toNote} />
            <IconButton icon="close" label={t('Close thread')} onClick={() => chat.openThread(null)} />
          </div>
          <ul className="msgs" ref={threadList}>
            {chat.thread.map((m, i) => (
              <Fragment key={m.id}>
                <Message m={m} compact={i > 1 && follows(chat.thread![i - 1], m)} lit={lit.includes(m.id)} chat={chat} onOpenLink={openIn} flash={flash} onError={onError} canWrite={canWrite && !channel?.archived} admin={admin} canPin={canWrite && !!channel?.canPin} onMakeEvent={onMakeEvent} onMakeTask={onMakeTask} onSaveToNote={onSaveToNote} />
                {i === 0 && chat.thread!.length > 1 && (
                  <li className="day-sep thread-sep" role="separator">
                    <span>{t('{count} replies', { count: chat.thread!.length - 1 })}</span>
                  </li>
                )}
              </Fragment>
            ))}
          </ul>
          <Composer ws={ws.id} testid="thread-composer" cands={cands} refs={refs} onError={onError} onTyping={chat.sendTyping} placeholder={t('Write a reply (@mention, #channel or note)')} disabled={why ?? (channel?.archived ? t('This channel is archived. No one can post.') : undefined)} onSend={(text, f) => chat.post(text, root.id, f)} onPost={(text) => chat.post(text, root.id)} form={channel ? { channel: channel.id, thread: root.id, ctx: formCtx } : undefined} {...(channel ? { plugins: chatComposerPlugins(ws, channel.id, plugins), pluginCtx: { ws: ws.id, channel: channel.id } } : {})} />
        </aside>
      )}
    </div>
  )
}

/** 그 채널의 입력 칸에서 쓸 플러그인: 워크스페이스에서 고른 것(없으면 켜진 것 모두) 가운데 채널이 고른 것(없으면 모두) */
function chatComposerPlugins(ws: WorkspaceInfo, channel: string, plugins: PluginInfo[]): PluginInfo[] {
  const all = plugins.filter((p) => p.places.composer?.in.includes('chat'))
  const inWs = ws.plugins ? all.filter((p) => ws.plugins!.includes(p.id)) : all
  const own = ws.channelPlugins?.[channel]
  return own ? inWs.filter((p) => own.includes(p.id)) : inWs
}

/** 채널 메뉴의 "입력 칸 플러그인…": 워크스페이스에서 고른 것 가운데 이 채널에서 쓸 것 */
function ChannelPluginsDialog({ ws, channel, onClose, onSaved, onError }: { ws: WorkspaceInfo; channel: string; onClose(): void; onSaved(): void; onError(e: unknown): void }) {
  const [plugins, setPlugins] = useState<PluginInfo[] | null>(null)
  useEffect(() => void cmd('plugin.list', {}).then((l) => setPlugins(l.filter((p) => p.active)), onError), [onError])
  if (!plugins) return null
  const all = plugins.filter((p) => p.places.composer?.in.includes('chat'))
  const inWs = ws.plugins ? all.filter((p) => ws.plugins!.includes(p.id)) : all
  const own = ws.channelPlugins?.[channel]
  const save = (ids: string[] | null) => void cmd('chat.setPlugins', { ws: ws.id, channel, plugins: ids }).then(onSaved, onError)
  return (
    <PluginPickDialog
      title={t('Input box plugins of this channel')}
      intro={t('Choose from the plugins chosen in the workspace settings. Only on this device.')}
      candidates={inWs}
      chosen={chatComposerPlugins(ws, channel, plugins).map((p) => p.id)}
      onSave={(ids) => save(ids)}
      {...(own ? { onReset: () => save(null), resetLabel: t('Same as the workspace') } : {})}
      onClose={onClose}
    />
  )
}
