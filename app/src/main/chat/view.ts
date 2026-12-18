// 워크스페이스 하나의 채팅 화면용 상태. 받아들인 변경(채널, 메시지, 수정, 삭제, 반응)을 모아 만든다.
//
// 어느 순서로 받아도 결과가 같아야 한다(기기마다 받는 순서가 다르다):
//   - 메시지의 순서는 (논리 시계, 메시지 ID)로 정한다. 시각(at)은 표시에만 쓴다.
//   - 수정과 채널 이름은 (논리 시계, 해시)가 가장 큰 것이 남는다. 삭제는 한 번 되면 되돌리지 않는다(지운 표시로 남는다).
//   - 반응은 사용자와 이모지마다 마지막 것이 남는다.
//   - 대상 메시지보다 먼저 온 수정·삭제·반응은 대상이 올 때까지 둔다.
// 권한: 수정은 작성자만, 삭제는 작성자나 그 변경이 적은 위치(m)에서 관리자인 사용자만. 아닌 것은 적용하지 않는다(CHAT-0006).
// 채널 관리자와 글쓰기 권한(채널 설정 'cset'): 채널마다 설정 기록을 (논리 시계, 해시) 순서로 접어 그때그때의 설정을 만든다(rulesOf).
//   - 설정이 없으면 관리자는 채널을 만든 사용자, 글쓰기는 모두다.
//   - 설정과 이름 바꾸기는 그 변경의 위치(m)에서 워크스페이스 관리자, 비공개 채널은 그 위치(sm)의 채널 관리자 기기의 사용자,
//     그리고 바로 앞 설정의 관리자가 쓴 것만 적용한다(CHAT-0020). 설정은 전체를 싣으므로 늦게 온 옛 기록이 지금 설정을 덮지 않는다.
//   - 관리자만 쓰는 채널에서 관리자가 아닌 사람의 첫 글은 숨긴다(CHAT-0021). 답글과 반응은 누구나 단다.
//   - 보관(cset의 ar)과 지우기('chd')도 같은 사람만 한다. 지운 채널은 되돌리지 않는다(처음 인정된 지우기가 남는다).
//   - 메시지 고정('pin')은 그 기록의 자리에서 첫 글을 쓸 수 있던 사람의 것만 적용한다(CHAT-0027). 메시지마다 마지막 것이 남는다.
//   - 채널의 양식('cform')도 같은 사람의 것만 적용한다(CHAT-0032). 양식마다 마지막 것이 남는다. 채운 양식이 실린 메시지는 고치지 않는다(CHAT-0038).
//   - 워크플로 응답('wfa'): 메시지의 wf가 정한 응답할 사람(없으면 그 채널의 누구나)이 있는 단추를 누른 것만 적용한다(CHAT-0042).
//     메시지마다 (논리 시계, 해시)가 가장 작은 것 하나가 남는다(먼저 한 응답이 이기고 바꾸지 못한다). 대상보다 먼저 오면 올 때까지 둔다.
//   채널 관리자는 서명된 관리 기록에 없으므로 순서를 논리 시계로 정한다. 고친 앱으로 시계를 거꾸로 적으면 옛 자리에 끼어들 수는 있다
//   (그래도 그 글은 그 옛 자리에 보이고, 나중 설정을 덮지 못한다). 멤버를 막는 단단한 경계는 워크스페이스 역할(읽기 전용, 내보내기)이다.
// 변경은 체인 확인(서명, 쓰기 권한)을 통과한 것만 온다. 여기서는 채팅의 규칙만 본다.
//
// 비공개 채널과 DM: 누가 들어 있는지는 워크스페이스 엔진의 채널 관리 기록이 정한다(ws.channelViews).
//   - 그 채널의 변경은 채널 ID를 범위(scope)로 단 문서에만 있다: 이름은 chanDoc(채널), 메시지는 segDoc(채널, 달).
//   - 범위가 없는 변경(워크스페이스의 모든 멤버가 쓸 수 있다)으로는 비공개 채널에 글을 넣지 못한다.
//     그래서 메시지를 (채널, 범위)로 나눠 담고, 수정·삭제·반응·답글도 대상과 범위가 같아야 한다.
//   - 이 기기의 사용자가 빠진 채널은 목록, 검색, 활동에서 빠진다(받아 둔 글은 디스크에 남는다).

import type { ChannelInfo, ChannelTabInfo, ChatActivity, ChatFile, ChatFileState, ChatGroup, ChatPin, ChatRef, ChatMessage, ChatNotifyMode, ChatPage, ChatRequests } from '../../shared/api'
import type { ChannelForm, FilledForm, FormField, FormFlow, MessageFlow, MsgFlowRaw } from '../../shared/forms'
import { ALL_ALIASES, HERE_ALIASES, parseMentions, parseRefs, type ParsedMentions } from '../../shared/mentions'
import type { ModuleLogger } from '../core/log'
import { makeLink } from '../core/links'
import { MAX_CHANNEL_REFS, MAX_MENTION_GROUPS, MAX_MENTION_USERS, filledOf, flowOf, formFieldsOf, msgFlowOf, type Change, type ChangePayload, type FileRef, type Mentions } from '../format/change'
import { eq, hex, sha256, short } from '../format/crypto'
import type { Applied, ChannelView, Workspace } from '../sync/workspace'

const text = new TextEncoder()
/** 목차 문서: 채널 목록 */
export const tocDoc = (ws: Uint8Array) => sha256(text.encode('krillspace/1/doc/toc\0'), ws).subarray(0, 16)
/** 채널의 한 달 치 메시지 문서 */
export const segDoc = (channel: Uint8Array, seg: string) => sha256(text.encode('krillspace/1/doc/ch\0'), channel, text.encode(seg)).subarray(0, 16)
/** 비공개 채널의 이름 문서(그 채널을 범위로 단다) */
export const chanDoc = (channel: Uint8Array) => sha256(text.encode('krillspace/1/doc/chan\0'), channel).subarray(0, 16)
export const segOf = (ms: number) => new Date(ms).toISOString().slice(0, 7)
export const msgId = (hash: Uint8Array) => Buffer.from(hash).toString('base64url')
export const msgHash = (id: string) => new Uint8Array(Buffer.from(id, 'base64url'))

const WAITING_MAX = 10_000
/** @here로 멘션된 메시지를 기억하는 수 */
const HERE_MAX = 500
/** 이보다 오래된 글은 받아도 알리지 않는다(꺼져 있던 동안의 글) */
export const ALERT_MAX_AGE_MS = 10 * 60_000

interface Stamp {
  clock: number
  hash: string
}
const newer = (a: Stamp, b: Stamp | undefined) => !b || a.clock > b.clock || (a.clock === b.clock && a.hash > b.hash)

interface Channel extends Stamp {
  id: string
  name: string
  at: number
  /** 만든 사용자(hex) */
  by: string
}

export type Posting = 'all' | 'mgr'
/** 채널 설정 하나(그 기록부터 다음 기록 전까지) */
export interface ChannelRules {
  at: Stamp
  /** 채널 관리자(사용자 ID hex) */
  mg: Set<string>
  po: Posting
  ds: string
  /** 보관한 채널 */
  ar: boolean
}
/** 채널 설정, 이름 바꾸기, 지우기 기록 */
interface Rule extends Stamp {
  user: string
  m: number
  sm?: number
  change: Change
  set?: { mg: string[]; po: Posting; ds: string; ar: boolean }
  name?: string
  del?: true
}
interface Fold {
  states: ChannelRules[]
  name?: Stamp & { name: string }
  /** 처음 인정된 지우기 */
  del?: Stamp
}
/** 채널 탭 기록 */
interface TabRec extends Stamp {
  user: string
  m: number
  sm?: number
  change: Change
  tab: string
  kind: 'note' | 'link' | 'plugin'
  name: string
  notes?: string[]
  links?: { url: string; label: string }[]
  /** 링크 탭을 앱 브라우저로 연다 */
  app?: boolean
  plugin?: { id: string; name: string }
  del: boolean
}
/** 채널의 양식 기록 */
interface FormRec extends Stamp {
  user: string
  m: number
  sm?: number
  change: Change
  form: string
  name: string
  description?: string
  /** 이 판이 읽지 못한 양식이면 없다 */
  fields?: FormField[]
  flow?: FormFlow
  del: boolean
}
/** 메시지 고정 기록 */
interface PinRec extends Stamp {
  user: string
  m: number
  sm?: number
  change: Change
  msg: string
  seg: string
  on: boolean
  at: number
}
/** 채널에 고정할 수 있는 메시지 수 */
export const MAX_PINS = 50
const order = (a: Stamp, b: Stamp) => a.clock - b.clock || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0)

/** 멘션: 사용자 ID(hex)와 그룹 ID(hex) */
interface Mn {
  u: Set<string>
  g: string[]
  a?: 'ch' | 'here'
}
const mnOf = (m: Mentions | undefined): Mn | undefined => m && { u: new Set((m.u ?? []).map(hex)), g: (m.g ?? []).map(hex), a: m.a }

interface Group extends Stamp {
  id: string
  name: string
  users: string[]
  del: boolean
}

/** 알릴 글 */
export interface ChatAlert {
  kind: 'mention' | 'thread' | 'message'
  channel: string
  message: ChatMessage
}

export interface ChatViewOptions {
  /** 다른 사람의 새 글 가운데 알릴 것이 왔을 때 */
  alert?: (a: ChatAlert) => void
  now?: () => number
  /** 첨부 파일이 이 기기에 있는가. 없으면 워크스페이스의 보관소만 본다 */
  blobState?: (hash: string) => ChatFileState
  /** 다른 기기에서 쓴 글이 왔다(그 사람의 입력 중 표시를 지운다) */
  posted?: (channel: string, user: string) => void
  /** 비공개 채널 나가기 요청을 받았다(채널 관리자 기기가 그 사용자를 뺀다) */
  leaveRequested?: () => void
}

/** 그림으로 보여 주는 종류(이름의 확장자로 본다) */
export const IMAGE_NAME = /\.(png|jpe?g|gif|webp)$/i

interface Msg extends Stamp {
  id: string
  doc: string
  ch: string
  /** 비공개 채널의 글이면 그 채널 ID(ch와 같다) */
  scope?: string
  /** 담긴 곳: 공개 채널은 채널 ID, 비공개 채널은 p:채널 ID */
  key: string
  dev: string
  user: string
  /** 작성할 때 본 관리 기록의 위치(m)와 채널 관리 기록의 위치(sm). 글쓰기 권한을 판단할 때 쓴다 */
  m: number
  sm?: number
  text: string
  at: number
  /** 든 조각(달) */
  seg: string
  th?: string
  mn?: Mn
  /** 글이 가리키는 채널 ID와 공유 노트 ID(hex) */
  cl?: string[]
  nl?: string[]
  fs?: FileRef[]
  /** 채운 양식(양식 메시지) */
  fm?: FilledForm
  /** 워크플로: 응답 단추와 이어질 동작, 또는 이 글을 만든 응답 */
  wf?: MsgFlowRaw
  /** 인정된 단추 응답(먼저 한 것 하나) */
  done?: Stamp & { button: string; user: string; at: number }
  edit?: Stamp & { text: string; mn?: Mn; cl?: string[]; nl?: string[] }
  del?: Stamp
  reacts: Map<string, Stamp & { emoji: string; user: string; on: boolean }>
}

type Event = Extract<ChangePayload, { k: 'edit' | 'del' | 'react' | 'wfa' }>
interface Waiting {
  ev: Event
  change: Change
  hash: string
}

export type ChatNotice = { channel?: string; thread?: string }

/** 받지 않고 미뤄 둔 지난 달의 대화 조각 */
export interface OlderSeg {
  doc: Uint8Array
  scope?: Uint8Array
  /** 달("YYYY-MM") */
  seg: string
  /** 그 조각을 가진 기기가 알려 준 변경 수 */
  n: number
}
const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))

export class ChatView {
  private readonly toc: string
  private channels = new Map<string, Channel>()
  /** 채널 설정과 이름 바꾸기 기록: 공개 채널은 채널 ID, 비공개 채널은 p:채널 ID */
  private ruled = new Map<string, Rule[]>()
  /** 접은 설정. 기록이나 멤버·채널 관리 기록이 바뀌면 비운다 */
  private folds = new Map<string, Fold>()
  /** 적용하지 않는다고 이미 기록한 설정의 해시 */
  private warned = new Set<string>()
  /** 메시지 고정 기록: 공개 채널은 채널 ID, 비공개 채널은 p:채널 ID */
  private pinned = new Map<string, PinRec[]>()
  /** 접은 고정(메시지 ID → 마지막 기록). 설정이 바뀌면 비운다 */
  private pinFolds = new Map<string, Map<string, PinRec>>()
  /** 채널(키)별 탭 기록과 접은 결과(탭 ID → 마지막으로 인정된 기록, 처음 만든 순서대로) */
  private tabbed = new Map<string, TabRec[]>()
  private tabFolds = new Map<string, Map<string, TabRec>>()
  /** 채널(키)별 양식 기록과 접은 결과(양식 ID → 마지막으로 인정된 기록, 처음 만든 순서대로) */
  private formed = new Map<string, FormRec[]>()
  private formFolds = new Map<string, Map<string, FormRec>>()
  /** 비공개 채널 나가기 요청: 채널 → 사용자 → 요청을 쓴 위치(sm) */
  private leaves = new Map<string, Map<string, number>>()
  private byId = new Map<string, Msg>()
  private inChannel = new Map<string, Msg[]>()
  private inThread = new Map<string, Msg[]>()
  private waiting = new Map<string, Waiting[]>()
  private waitingCount = 0
  private groups = new Map<string, Group>()
  /** 공유 노트의 제목(#링크를 풀 때만 쓴다. 노트 자체는 wsnotes 모듈이 맡는다) */
  private noteTitles = new Map<string, { made?: Stamp & { title: string }; rename?: Stamp & { title: string }; del?: boolean }>()
  /** 첨부의 해시 → 그 첨부가 달린 메시지 */
  private byFile = new Map<string, Set<string>>()
  /** 비공개 채널의 이름(만든 이름과 바꾼 이름) */
  private privNames = new Map<string, { made?: Stamp & { name: string; at: number; by: string } }>()
  /** 이 기기의 사용자가 들어 있는 비공개 채널과 DM. 채널 관리 기록이 바뀌면 비운다 */
  private privs_: Map<string, ChannelView> | undefined
  /** 사용자 ID → 이름. 멤버 목록이 바뀌면 비운다 */
  private names: Map<string, string> | undefined
  /**
   * 대화 조각 문서 → 달. 지난 달의 조각은 청하지 않은 기기에 보내지 않고 미룬다(Workspace.ages).
   * 문서 ID만으로는 무슨 문서인지 알 수 없으므로, 그 문서에서 메시지를 받아들일 때 적어 둔다.
   */
  private readonly segs = new Map<string, string>()
  /** 첫 글을 아직 받지 못한 답글: 첫 글 ID → 채널 */
  private orphans = new Map<string, string>()
  /** 미뤄 둔 조각을 채널별로 묶은 것. 목록이나 채널이 바뀌면 비운다 */
  private olderIndex: Map<string, OlderSeg[]> | undefined
  ignored = 0

  constructor(
    readonly ws: Workspace,
    private readonly log: ModuleLogger,
    private readonly notify: (n: ChatNotice) => void,
    /** 메시지의 글이 정해지거나 바뀔 때(링크 색인용). 지워지면 null */
    private readonly indexed?: (link: string, text: string | null) => void,
    private readonly o: ChatViewOptions = {},
  ) {
    this.toc = hex(tocDoc(ws.id))
  }

  /** 멤버 목록이 바뀌었다 */
  membersChanged(): void {
    this.names = undefined
    this.privs_ = undefined
    this.folds.clear()
    this.pinFolds.clear()
  }

  /** 비공개 채널의 목록이나 멤버, 가진 키가 바뀌었다 */
  channelsChanged(): void {
    this.privs_ = undefined
    this.folds.clear()
    this.pinFolds.clear()
    this.notify({})
  }

  private privs(): Map<string, ChannelView> {
    return (this.privs_ ??= new Map(this.ws.channelViews().map((c) => [c.id, c])))
  }

  /** 이 기기의 사용자가 들어 있는 비공개 채널이나 DM인가 */
  isPrivate(id: string): boolean {
    return this.privs().has(id)
  }
  isDm(id: string): boolean {
    return this.privs().get(id)?.dm === true
  }
  /** 비공개 채널이나 DM에 든 사용자(전체 ID). 공개 채널이면 undefined(워크스페이스의 모두) */
  channelUsers(id: string): string[] | undefined {
    return this.privs().get(id)?.users
  }
  private keyOf(channel: string): string {
    return this.privs().has(channel) ? `p:${channel}` : channel
  }
  /** 지금 볼 수 있는 글인가(빠진 비공개 채널의 글, 지운 채널의 글, 관리자만 쓰는 채널에 관리자가 아닌 사람이 쓴 첫 글은 아니다) */
  private visible(m: Msg): boolean {
    return (!m.scope || this.privs().has(m.scope)) && !this.blocked(m) && !this.deleted(m.ch)
  }

  private nameOf(user: string): string | undefined {
    if (!this.names) this.names = new Map(this.ws.members.users().map((u) => [u.user, u.name]))
    return this.names.get(user)
  }

  /** 문서를 다시 만들기 시작한다. 이어서 남은 변경이 다시 온다 */
  reset(): void {
    for (const m of this.byId.values()) this.indexed?.(this.linkOf(m.id), null)
    this.channels = new Map()
    this.ruled = new Map()
    this.folds = new Map()
    this.warned = new Set()
    this.pinned = new Map()
    this.pinFolds = new Map()
    this.tabbed = new Map()
    this.tabFolds = new Map()
    this.formed = new Map()
    this.formFolds = new Map()
    this.leaves = new Map()
    this.byId = new Map()
    this.inChannel = new Map()
    this.inThread = new Map()
    this.waiting = new Map()
    this.waitingCount = 0
    this.groups = new Map()
    this.byFile = new Map()
    this.noteTitles = new Map()
    this.privNames = new Map()
    this.privs_ = undefined
    this.names = undefined
    this.orphans = new Map()
    this.olderIndex = undefined
    this.notify({})
  }

  // ---------------------------------------------------------------------------------------------
  // 지난 달의 대화(단계별 받기)
  // ---------------------------------------------------------------------------------------------

  /** 그 문서가 대화 조각이면 그 달. 보내는 쪽에서 지난 내용을 가릴 때 쓴다 */
  ageOf(doc: Uint8Array, scope?: Uint8Array): string | undefined {
    return this.segs.get(scope ? `${hex(doc)}.${hex(scope)}` : hex(doc))
  }

  /** 미뤄 둔 문서의 목록이 바뀌었다 */
  deferredChanged(): void {
    this.olderIndex = undefined
    this.notify({})
  }

  /**
   * 받지 않고 미뤄 둔 이 채널의 지난 달들(최근 달부터).
   * 상대가 알려 준 달은 믿지 않고, 채널 ID와 달로 문서 ID를 다시 계산해 맞는 것만 그 채널의 조각으로 본다.
   */
  olderOf(channel: string): OlderSeg[] {
    if (!this.olderIndex) {
      const out = new Map<string, OlderSeg[]>()
      const byAge = new Map<string, Map<string, string>>()
      for (const d of this.ws.deferredDocs()) {
        let ch: string | undefined
        if (d.scope) {
          if (eq(segDoc(d.scope, d.age), d.doc)) ch = hex(d.scope)
        } else {
          let idx = byAge.get(d.age)
          if (!idx) {
            byAge.set(d.age, (idx = new Map()))
            for (const id of this.channels.keys()) idx.set(hex(segDoc(fromHex(id), d.age)), id)
          }
          ch = idx.get(hex(d.doc))
        }
        if (ch) list(out, ch).push({ doc: d.doc, scope: d.scope, seg: d.age, n: d.n })
      }
      for (const l of out.values()) l.sort((a, b) => (a.seg < b.seg ? 1 : a.seg > b.seg ? -1 : 0))
      this.olderIndex = out
    }
    return this.olderIndex.get(channel) ?? []
  }

  /** 첫 글을 받지 못한 답글이 있는 채널. 그 채널의 지난 달을 받아야 스레드가 보인다 */
  orphanChannels(): string[] {
    return [...new Set(this.orphans.values())]
  }

  linkOf(id: string): string {
    return makeLink('msg', `${this.ws.hex}~${id}`)
  }

  private ignore(code: 'CHAT-0005' | 'CHAT-0006' | 'CHAT-0020' | 'CHAT-0021' | 'CHAT-0027' | 'CHAT-0028' | 'CHAT-0032' | 'CHAT-0038' | 'CHAT-0042', c: Change) {
    this.ignored++
    this.log.warn('chat.event.ignored', { code, ws: short(this.ws.id), k: c.payload.k, doc: short(c.doc), dev: short(c.dev), seq: c.seq, opId: c.op })
  }

  apply(a: Applied): void {
    const c = a.change
    const p = c.payload
    const doc = hex(c.doc)
    const stamp: Stamp = { clock: c.clock, hash: hex(a.hash) }
    const scope = c.scope && hex(c.scope)
    if (scope) {
      // 비공개 채널의 문서에는 그 채널의 이름과 메시지만 있다
      if (p.k === 'ch' || p.k === 'chn' || p.k === 'cset' || p.k === 'chd' || p.k === 'pin' || p.k === 'ctab' || p.k === 'cform' || p.k === 'chl') {
        if (doc !== hex(chanDoc(c.scope!)) || hex(p.id) !== scope) return this.ignore('CHAT-0005', c)
        if (p.k === 'pin') this.addPin(`p:${scope}`, c, stamp)
        else if (p.k === 'ctab') this.addTab(`p:${scope}`, c, stamp)
        else if (p.k === 'cform') this.addForm(`p:${scope}`, c, stamp)
        else if (p.k === 'chl') this.addLeave(scope, c)
        else if (p.k === 'ch') {
          let n = this.privNames.get(scope)
          if (!n) this.privNames.set(scope, (n = {}))
          // 같은 채널을 두 번 이름 지으면 먼저 것이 남는다(공개 채널과 같은 규칙)
          n.made = n.made && !newer(n.made, stamp) ? n.made : { ...stamp, name: p.name, at: p.at, by: this.ws.members.device(c.dev)?.user ?? '' }
          this.folds.delete(`p:${scope}`)
        } else this.addRule(`p:${scope}`, c, stamp)
        if (!a.replay) this.notify({})
        return
      }
      if (p.k !== 'msg' && p.k !== 'edit' && p.k !== 'del' && p.k !== 'react' && p.k !== 'wfa') return this.ignore('CHAT-0005', c)
    }
    switch (p.k) {
      case 'ch': {
        if (doc !== this.toc) return this.ignore('CHAT-0005', c)
        const id = hex(p.id)
        const had = this.channels.get(id)
        if (!had) this.olderIndex = undefined
        // 같은 ID로 두 번 만들면 먼저 것(시계가 작은 것)이 남는다
        if (had && !newer(had, stamp)) return
        this.channels.set(id, { ...stamp, id, name: p.name, at: p.at, by: this.ws.members.device(c.dev)?.user ?? '' })
        this.folds.delete(id)
        if (!a.replay) this.notify({})
        return
      }
      case 'chn':
      case 'cset':
      case 'chd': {
        if (doc !== this.toc) return this.ignore('CHAT-0005', c)
        this.addRule(hex(p.id), c, stamp)
        if (!a.replay) this.notify({})
        return
      }
      case 'pin': {
        if (doc !== this.toc) return this.ignore('CHAT-0005', c)
        this.addPin(hex(p.id), c, stamp)
        if (!a.replay) this.notify({ channel: hex(p.id) })
        return
      }
      case 'ctab': {
        if (doc !== this.toc) return this.ignore('CHAT-0005', c)
        this.addTab(hex(p.id), c, stamp)
        if (!a.replay) this.notify({ channel: hex(p.id) })
        return
      }
      case 'cform': {
        if (doc !== this.toc) return this.ignore('CHAT-0005', c)
        this.addForm(hex(p.id), c, stamp)
        if (!a.replay) this.notify({ channel: hex(p.id) })
        return
      }
      case 'chl':
        return this.ignore('CHAT-0005', c) // 공개 채널에는 나가기 요청이 없다(이 기기에서 숨기기만 한다)
      case 'msg': {
        if (doc !== hex(segDoc(p.ch, p.seg)) || (scope !== undefined && scope !== hex(p.ch))) return this.ignore('CHAT-0005', c)
        const id = msgId(a.hash)
        if (this.byId.has(id)) return
        const dev = hex(c.dev)
        const m: Msg = { ...stamp, id, doc, ch: hex(p.ch), scope, key: scope ? `p:${scope}` : hex(p.ch), dev, user: this.ws.members.device(dev)?.user ?? '', m: c.m, sm: c.sm, text: p.text, at: p.at, seg: p.seg, th: p.th && msgId(p.th), mn: mnOf(p.mn), cl: p.cl?.map(hex), nl: p.nl?.map(hex), fs: p.fs, fm: p.fm && filledOf(p.fm), wf: p.wf && msgFlowOf(p.wf), reacts: new Map() }
        this.byId.set(id, m)
        this.segs.set(scope ? `${doc}.${scope}` : doc, p.seg)
        this.orphans.delete(id)
        if (m.th && !this.byId.has(m.th)) this.orphans.set(m.th, m.ch)
        for (const f of p.fs ?? []) list2(this.byFile, hex(f.h)).add(id)
        // 답글은 첫 글과 같은 곳(채널, 범위)에 있을 때만 그 스레드에 든다
        insert(m.th ? list(this.inThread, `${m.th}|${m.key}`) : list(this.inChannel, m.key), m)
        this.indexed?.(this.linkOf(id), m.text)
        const held = this.waiting.get(id)
        if (held) {
          this.waiting.delete(id)
          this.waitingCount -= held.length
          for (const w of held) this.event(m, w)
        }
        if (!a.replay && this.visible(m)) {
          if (!a.local) this.arrived(m)
          this.notify({ channel: m.ch, thread: m.th })
        } else if (!a.replay && this.blocked(m)) this.ignore('CHAT-0021', c)
        return
      }
      case 'grp': {
        if (doc !== this.toc) return this.ignore('CHAT-0005', c)
        const id = hex(p.id)
        if (!newer(stamp, this.groups.get(id))) return
        this.groups.set(id, { ...stamp, id, name: p.name, users: [...new Set(p.users.map(hex))], del: p.del === true })
        if (!a.replay) this.notify({})
        return
      }
      case 'note':
      case 'noten':
      case 'noted': {
        if (doc !== this.toc) return
        const id = hex(p.id)
        let n = this.noteTitles.get(id)
        if (!n) this.noteTitles.set(id, (n = {}))
        if (p.k === 'noted') n.del = true
        // 같은 ID로 두 번 만들면 먼저 것이 남는다(wsnotes와 같은 규칙)
        else if (p.k === 'note') n.made = n.made && !newer(n.made, stamp) ? n.made : { ...stamp, title: p.title }
        else if (newer(stamp, n.rename)) n.rename = { ...stamp, title: p.title }
        return
      }
      case 'edit':
      case 'del':
      case 'wfa':
      case 'react': {
        const id = msgId(p.id)
        const w: Waiting = { ev: p, change: c, hash: stamp.hash }
        const m = this.byId.get(id)
        if (!m) {
          if (this.waitingCount >= WAITING_MAX) return
          list(this.waiting, id).push(w)
          this.waitingCount++
          return
        }
        if (this.event(m, w) && !a.replay) this.notify({ channel: m.ch, thread: m.th })
        return
      }
      default:
        return // 채팅이 아닌 변경(공유 노트 등)
    }
  }

  /** 수정·삭제·반응을 메시지에 적용한다. 바뀌었으면 true */
  private event(m: Msg, w: Waiting): boolean {
    const { ev, change: c } = w
    if (hex(c.doc) !== m.doc || (c.scope && hex(c.scope)) !== m.scope) return this.ignore('CHAT-0005', c), false
    const stamp: Stamp = { clock: c.clock, hash: w.hash }
    const user = this.ws.members.device(c.dev)?.user ?? ''
    if (ev.k === 'edit') {
      if (!user || user !== m.user) return this.ignore('CHAT-0006', c), false
      // 채운 양식이 실린 메시지는 고치지 않는다(글만 바뀌면 양식 카드와 어긋난다)
      if (m.fm) return this.ignore('CHAT-0038', c), false
      if (!newer(stamp, m.edit)) return false
      m.edit = { ...stamp, text: ev.text, mn: mnOf(ev.mn), cl: ev.cl?.map(hex), nl: ev.nl?.map(hex) }
      if (!m.del) this.indexed?.(this.linkOf(m.id), ev.text)
      return true
    }
    if (ev.k === 'del') {
      const admin = !!user && this.ws.members.roleOf(Buffer.from(user, 'hex'), c.m) === 'admin'
      if (!user || (user !== m.user && !admin)) return this.ignore('CHAT-0006', c), false
      if (m.del && !newer(m.del, stamp)) return false
      const first = !m.del
      m.del = stamp
      if (first) this.indexed?.(this.linkOf(m.id), null)
      return first
    }
    if (ev.k === 'wfa') {
      // 워크플로 단추 응답: 그 메시지에 있는 단추를, 누를 수 있는 사람이 누른 것만 본다. 먼저 한 응답 하나가 남는다
      const wf = m.wf
      if (!user || !wf?.buttons?.some((b) => b.id === ev.b) || (wf.who && !wf.who.includes(user))) return this.ignore('CHAT-0042', c), false
      if (m.done && !newer(m.done, stamp)) return false
      m.done = { ...stamp, button: ev.b, user, at: ev.at }
      return true
    }
    if (!user) return false
    const key = `${user}|${ev.e}`
    if (!newer(stamp, m.reacts.get(key))) return false
    m.reacts.set(key, { ...stamp, emoji: ev.e, user, on: ev.on })
    return true
  }

  // ---------------------------------------------------------------------------------------------
  // 채널 설정과 권한
  // ---------------------------------------------------------------------------------------------

  private addRule(key: string, c: Change, stamp: Stamp) {
    const p = c.payload
    if (p.k !== 'chn' && p.k !== 'cset' && p.k !== 'chd') return
    const l = list(this.ruled, key)
    if (l.some((r) => r.hash === stamp.hash)) return
    const r: Rule = { ...stamp, user: this.ws.members.device(c.dev)?.user ?? '', m: c.m, sm: c.sm, change: c }
    if (p.k === 'cset') r.set = { mg: [...new Set(p.mg.map(hex))], po: p.po, ds: p.ds, ar: p.ar === true }
    else if (p.k === 'chd') r.del = true
    else r.name = p.name
    l.push(r)
    this.folds.delete(key)
    this.pinFolds.delete(key)
    this.tabFolds.delete(key)
    this.formFolds.delete(key)
  }

  private addPin(key: string, c: Change, stamp: Stamp) {
    const p = c.payload
    if (p.k !== 'pin') return
    const l = list(this.pinned, key)
    if (l.some((r) => r.hash === stamp.hash)) return
    l.push({ ...stamp, user: this.ws.members.device(c.dev)?.user ?? '', m: c.m, sm: c.sm, change: c, msg: msgId(p.m), seg: p.seg, on: p.on, at: p.at })
    this.pinFolds.delete(key)
  }

  private addTab(key: string, c: Change, stamp: Stamp) {
    const p = c.payload
    if (p.k !== 'ctab') return
    const l = list(this.tabbed, key)
    if (l.some((r) => r.hash === stamp.hash)) return
    l.push({
      ...stamp,
      user: this.ws.members.device(c.dev)?.user ?? '',
      m: c.m,
      sm: c.sm,
      change: c,
      tab: hex(p.t),
      kind: p.ty === 'n' ? 'note' : p.ty === 'l' ? 'link' : 'plugin',
      name: p.nm,
      notes: p.ns?.map((n) => hex(n)),
      links: p.ls?.map((x) => ({ url: x.u, label: x.n })),
      ...(p.ap ? { app: true } : {}),
      plugin: p.pl && { id: p.pl.id, name: p.pl.n },
      del: p.del === true,
    })
    this.tabFolds.delete(key)
  }

  private addForm(key: string, c: Change, stamp: Stamp) {
    const p = c.payload
    if (p.k !== 'cform') return
    const l = list(this.formed, key)
    if (l.some((r) => r.hash === stamp.hash)) return
    l.push({ ...stamp, user: this.ws.members.device(c.dev)?.user ?? '', m: c.m, sm: c.sm, change: c, form: hex(p.f), name: p.nm, description: p.ds, fields: p.fl && formFieldsOf(p.fl), flow: p.wf && flowOf(p.wf), del: p.del === true })
    this.formFolds.delete(key)
  }

  private addLeave(scope: string, c: Change) {
    const user = this.ws.members.device(c.dev)?.user
    if (!user || c.sm === undefined) return
    let m = this.leaves.get(scope)
    if (!m) this.leaves.set(scope, (m = new Map()))
    m.set(user, Math.max(m.get(user) ?? 0, c.sm))
    this.o.leaveRequested?.()
  }

  /** 이 기기가 관리자인 비공개 채널에서 아직 빼지 않은 나가기 요청 */
  leaveRequests(): { channel: string; user: string; sm: number }[] {
    const out: { channel: string; user: string; sm: number }[] = []
    for (const [ch, users] of this.leaves) {
      const pv = this.privs().get(ch)
      if (!pv?.admin || pv.dm) continue
      for (const [user, sm] of users) {
        if (!pv.users.includes(user)) continue
        // 요청을 쓴 뒤에 다시 더해진 사용자는 빼지 않는다
        const joined = this.ws.channelJoinedAt(ch, user)
        if (joined === undefined || joined > sm) continue
        out.push({ channel: ch, user, sm })
      }
    }
    return out
  }

  private creatorOf(key: string): string | undefined {
    return key.startsWith('p:') ? this.privNames.get(key.slice(2))?.made?.by : this.channels.get(key)?.by
  }

  /** 위치(m, sm)와 그때의 설정으로 본 채널 관리자인가 */
  private mayAt(key: string, user: string, m: number, sm: number | undefined, rules: ChannelRules): boolean {
    if (!user) return false
    if (this.ws.members.roleOf(fromHex(user), m) === 'admin') return true
    if (key.startsWith('p:') && sm !== undefined && this.ws.channelAdminAt(key.slice(2), sm) === user) return true
    return rules.mg.has(user)
  }

  /** 채널의 설정 기록을 (논리 시계, 해시) 순서로 접는다. 권한이 없는 기록은 건너뛴다 */
  private rulesOf(key: string): Fold {
    let f = this.folds.get(key)
    if (f) return f
    const by = this.creatorOf(key)
    let cur: ChannelRules = { at: { clock: -1, hash: '' }, mg: new Set(by ? [by] : []), po: 'all', ds: '', ar: false }
    f = { states: [cur] }
    for (const r of [...(this.ruled.get(key) ?? [])].sort(order)) {
      if (!this.mayAt(key, r.user, r.m, r.sm, cur)) {
        // 채널을 만든 기록을 받기 전에는 판단을 미룬다(로그에 남기지 않는다)
        if (by !== undefined && !this.warned.has(r.hash)) {
          this.warned.add(r.hash)
          this.ignore('CHAT-0020', r.change)
        }
        continue
      }
      if (r.set) f.states.push((cur = { at: { clock: r.clock, hash: r.hash }, mg: new Set(r.set.mg), po: r.set.po, ds: r.set.ds, ar: r.set.ar }))
      else if (r.del) f.del ??= { clock: r.clock, hash: r.hash }
      else if (r.name !== undefined) f.name = { clock: r.clock, hash: r.hash, name: r.name }
    }
    this.folds.set(key, f)
    return f
  }

  /** 그 글을 쓸 때의 설정 */
  private rulesAt(key: string, at: Stamp): ChannelRules {
    const states = this.rulesOf(key).states
    for (let i = states.length - 1; i > 0; i--) if (!newer(states[i].at, at)) return states[i]
    return states[0]
  }

  /** 관리자만 쓰는 채널에 관리자가 아닌 사람이 쓴 첫 글인가 */
  private blocked(m: Msg): boolean {
    if (m.th) return false
    const r = this.rulesAt(m.key, m)
    return r.po === 'mgr' && !this.mayAt(m.key, m.user, m.m, m.sm, r)
  }

  /**
   * 공개 채널의 지금 관리자(사용자 hex). 설정에 적힌 순서이고, 설정이 없으면 만든 사람이다. 지운 채널은 빈 목록.
   * 이 기기가 모르는 채널, 비공개 채널, DM이면 undefined. 엔진이 채널 관리자의 스냅샷 자격을 볼 때 쓴다(ws.channelManagers)
   */
  managersOf(channel: string): string[] | undefined {
    if (this.privs().has(channel) || !this.channels.has(channel)) return undefined
    if (this.deleted(channel)) return []
    return [...this.rules(channel).mg]
  }

  /** 채널의 지금 설정 */
  rules(channel: string): ChannelRules {
    const st = this.rulesOf(this.keyOf(channel)).states
    return st[st.length - 1]
  }

  /** 그 사용자(hex. 주지 않으면 이 기기의 사용자)가 지금 이 채널의 설정을 바꿀 수 있는가 */
  canManage(channel: string, user = this.me()): boolean {
    if (!user || this.isDm(channel)) return false
    if (this.ws.members.roleOf(fromHex(user)) === 'admin') return true
    if (this.privs().get(channel)?.adminUser === user) return true
    return this.rules(channel).mg.has(user)
  }

  /** 지금 이 채널에 첫 글을 쓸 수 있는가(답글은 언제나 된다. 보관한 채널에는 아무도 쓰지 않는다) */
  canPost(channel: string, user = this.me()): boolean {
    if (this.archived(channel)) return false
    return this.rules(channel).po === 'all' || this.canManage(channel, user)
  }

  /** 보관한 채널인가 */
  archived(channel: string): boolean {
    return !this.isDm(channel) && this.rules(channel).ar
  }

  /** 지운 채널인가 */
  deleted(channel: string): boolean {
    return !this.isDm(channel) && this.rulesOf(this.keyOf(channel)).del !== undefined
  }

  // ---- 메시지 고정 ----

  /** 메시지마다 마지막으로 인정된 고정 기록. 그 자리에서 첫 글을 쓸 수 없던 사람의 기록은 건너뛴다 */
  private pinsOf(key: string): Map<string, PinRec> {
    let f = this.pinFolds.get(key)
    if (f) return f
    f = new Map()
    for (const r of [...(this.pinned.get(key) ?? [])].sort(order)) {
      const rules = this.rulesAt(key, r)
      if (rules.po === 'mgr' && !this.mayAt(key, r.user, r.m, r.sm, rules)) {
        if (this.creatorOf(key) !== undefined && !this.warned.has(r.hash)) {
          this.warned.add(r.hash)
          this.ignore('CHAT-0027', r.change)
        }
        continue
      }
      f.set(r.msg, r)
    }
    this.pinFolds.set(key, f)
    return f
  }

  /** 고정된 기록(새로 고정한 것부터). 지운 메시지와 다른 채널의 메시지는 뺀다 */
  private livePins(channel: string): { r: PinRec; m?: Msg }[] {
    const key = this.keyOf(channel)
    const out: { r: PinRec; m?: Msg }[] = []
    // 새로 고정한 것부터(고정한 시각, 같으면 기록 순서)
    for (const r of [...this.pinsOf(key).values()].sort((a, b) => b.at - a.at || order(b, a))) {
      if (!r.on) continue
      const m = this.byId.get(r.msg)
      if (m && (m.del || m.key !== key || !this.visible(m))) continue
      out.push({ r, m })
    }
    return out
  }

  /** 고정한 메시지(새로 고정한 것부터). 지운 메시지는 뺀다 */
  pins(channel: string): ChatPin[] {
    return this.livePins(channel).map(({ r, m }) => ({ id: r.msg, seg: r.seg, byName: this.nameOf(r.user) ?? '', at: r.at, message: m && this.out(m) }))
  }

  pinCount(channel: string): number {
    return this.livePins(channel).length
  }

  /** 그 메시지가 채널에 고정되어 있는가 */
  isPinned(m: Msg): boolean {
    return this.pinsOf(m.key).get(m.id)?.on === true
  }

  /** 이 기기의 사용자가 이 채널에서 메시지를 고정할 수 있는가 */
  canPin(channel: string): boolean {
    return this.canPost(channel)
  }

  // ---- 채널 탭 ----

  /** 탭마다 마지막으로 인정된 기록(처음 만든 순서대로). 그 자리에서 첫 글을 쓸 수 없던 사람의 기록은 건너뛴다(메시지 고정과 같은 규칙) */
  private tabsOf(key: string): Map<string, TabRec> {
    let f = this.tabFolds.get(key)
    if (f) return f
    f = new Map()
    for (const r of [...(this.tabbed.get(key) ?? [])].sort(order)) {
      const rules = this.rulesAt(key, r)
      if (rules.po === 'mgr' && !this.mayAt(key, r.user, r.m, r.sm, rules)) {
        if (this.creatorOf(key) !== undefined && !this.warned.has(r.hash)) {
          this.warned.add(r.hash)
          this.ignore('CHAT-0028', r.change)
        }
        continue
      }
      // Map은 처음 넣은 자리를 지키므로, 고쳐도 만든 순서대로 남는다
      f.set(r.tab, r)
    }
    this.tabFolds.set(key, f)
    return f
  }

  /** 채널의 모든 사람에게 보이는 탭(만든 순서대로, 지운 것은 뺀다) */
  sharedTabs(channel: string): ChannelTabInfo[] {
    const out: ChannelTabInfo[] = []
    for (const r of this.tabsOf(this.keyOf(channel)).values()) {
      if (r.del) continue
      out.push({ id: r.tab, name: r.name, kind: r.kind, shared: true, notes: r.notes, links: r.links, ...(r.kind === 'link' && r.app ? { app: true } : {}), plugin: r.plugin, byName: this.nameOf(r.user) || undefined })
    }
    return out
  }

  /** 이 기기의 나에게만 보이는 탭(기기의 보기 설정) */
  personalTabs(channel: string): ChannelTabInfo[] {
    return (this.ws.meta.tabs?.[channel] ?? []).map((t) => ({ ...t, shared: false }))
  }

  // ---- 채널의 양식 ----

  /** 양식마다 마지막으로 인정된 기록(처음 만든 순서대로). 그 자리에서 첫 글을 쓸 수 없던 사람의 기록은 건너뛴다(채널 탭과 같은 규칙) */
  private formsOf(key: string): Map<string, FormRec> {
    let f = this.formFolds.get(key)
    if (f) return f
    f = new Map()
    for (const r of [...(this.formed.get(key) ?? [])].sort(order)) {
      const rules = this.rulesAt(key, r)
      if (rules.po === 'mgr' && !this.mayAt(key, r.user, r.m, r.sm, rules)) {
        if (this.creatorOf(key) !== undefined && !this.warned.has(r.hash)) {
          this.warned.add(r.hash)
          this.ignore('CHAT-0032', r.change)
        }
        continue
      }
      f.set(r.form, r)
    }
    this.formFolds.set(key, f)
    return f
  }

  /** 채널의 모든 사람이 쓰는 양식(만든 순서대로, 지운 것은 뺀다) */
  sharedForms(channel: string): ChannelForm[] {
    const out: ChannelForm[] = []
    for (const r of this.formsOf(this.keyOf(channel)).values()) {
      if (r.del) continue
      out.push({ id: r.form, name: r.name, description: r.description, fields: r.fields ?? [], flow: r.fields ? r.flow : undefined, shared: true, byName: this.nameOf(r.user) || undefined, unsupported: r.fields ? undefined : true })
    }
    return out
  }

  /** 이 기기의 나만 쓰는 양식(기기의 보기 설정) */
  personalForms(channel: string): ChannelForm[] {
    return (this.ws.meta.forms?.[channel] ?? []).map((f) => ({ ...f, shared: false }))
  }

  /** 채널에서 고를 수 있는 양식: 모두가 쓰는 것 다음에 나만 쓰는 것 */
  forms(channel: string): ChannelForm[] {
    return [...this.sharedForms(channel), ...this.personalForms(channel)]
  }

  /** 이 기기의 사용자가 모두가 쓰는 양식을 더하거나 고칠 수 있는가(채널 탭과 같다) */
  canForm(channel: string): boolean {
    return this.canPost(channel)
  }

  /** 채널 위에 보이는 탭: 모두에게 보이는 것 다음에 나만 보는 것 */
  tabs(channel: string): ChannelTabInfo[] {
    return [...this.sharedTabs(channel), ...this.personalTabs(channel)]
  }

  /** 이 기기의 사용자가 이 채널에 모두에게 보이는 탭을 더하거나 고칠 수 있는가(메시지 고정과 같다) */
  canTab(channel: string): boolean {
    return this.canPost(channel)
  }

  // ---- 이 기기에서 나가기 ----

  /** 이 기기에서 나간 채널인가. 비공개 채널은 나간 뒤에 다시 더해졌으면 아니다 */
  left(channel: string): boolean {
    const at = this.ws.meta.left?.[channel]
    if (at === undefined) return false
    const pv = this.privs().get(channel)
    if (pv && !pv.dm) return (this.ws.channelJoinedAt(channel, this.me()) ?? 0) <= at
    return true
  }

  /** 이 기기에서 나간다(목록에서 숨기고 알리지 않는다). 비공개 채널의 나가기 요청은 명령이 따로 쓴다 */
  leave(channel: string): void {
    const pv = this.privs().get(channel)
    ;(this.ws.meta.left ??= {})[channel] = pv && !pv.dm ? (this.ws.channelJoinedAt(channel, this.me()) ?? 0) : 0
    // 예전에 나갔다가 목록에서 지운 적이 있어도, 새로 나간 채널은 "나간 채널"에 보인다
    this.dropForgot(channel)
    this.ws.saveMeta()
    this.notify({})
  }

  /** 나간 채널에 다시 들어간다(공개 채널, DM) */
  rejoin(channel: string): void {
    if (!this.ws.meta.left || this.ws.meta.left[channel] === undefined) return
    delete this.ws.meta.left[channel]
    this.dropForgot(channel)
    this.ws.saveMeta()
    this.notify({})
  }

  // ---- 나간 채널을 이 기기의 목록에서 지우기 ----
  // 채널을 지우는 것(chd, 채널 관리자만)과 다르다: 이 기기의 보기 설정만 바꾸고 기록은 건드리지 않는다. 아무것도 쓰지(동기화하지) 않는다.

  /** 나간 뒤 이 기기의 목록에서 지운 채널인가. 나간 상태가 아니면(다시 들어감, 다시 더해짐) 아니다. DM은 닫으면 원래 목록에 없으므로 해당하지 않는다 */
  forgotten(channel: string): boolean {
    return !!this.ws.meta.forgot?.includes(channel) && this.left(channel) && !this.isDm(channel)
  }

  /** 나간 채널을 이 기기의 목록에서 지우거나(on) 다시 둔다. 나간 채널만 지울 수 있다(부르는 쪽이 확인) */
  forget(channel: string, on: boolean): void {
    if (on === !!this.ws.meta.forgot?.includes(channel)) return
    if (on) (this.ws.meta.forgot ??= []).push(channel)
    else this.dropForgot(channel)
    this.ws.saveMeta()
    this.notify({})
  }

  private dropForgot(channel: string): void {
    const rest = this.ws.meta.forgot?.filter((c) => c !== channel)
    if (rest?.length) this.ws.meta.forgot = rest
    else delete this.ws.meta.forgot
  }

  /** 채널에 든 사람과 그 권한. 공개 채널은 워크스페이스의 모든 멤버다 */
  people(channel: string): { user: string; name: string; manager: boolean; owner: boolean; wsRole?: 'admin' | 'member' | 'readonly' }[] {
    const pv = this.privs().get(channel)
    const users = pv ? pv.users : this.ws.members.users().map((u) => u.user)
    const mg = this.rules(channel).mg
    return users.map((u) => ({ user: u, name: this.nameOf(u) ?? '', manager: !pv?.dm && mg.has(u), owner: !!pv && !pv.dm && pv.adminUser === u, wsRole: this.ws.members.roleOf(fromHex(u)) }))
  }

  // ---------------------------------------------------------------------------------------------
  // 읽기
  // ---------------------------------------------------------------------------------------------

  me(): string {
    return this.ws.self()?.user ?? ''
  }

  hasChannel(id: string): boolean {
    return this.privs().has(id) || this.channels.has(id)
  }
  channelName(id: string): string {
    const pv = this.privs().get(id)
    if (pv) {
      if (pv.dm) {
        // DM의 이름은 상대의 이름이다
        const me = this.me()
        return pv.users
          .filter((u) => u !== me)
          .map((u) => this.nameOf(u) ?? '')
          .filter(Boolean)
          .join(', ')
      }
      const made = this.privNames.get(id)?.made
      const r = this.rulesOf(`p:${id}`).name
      return (r && made && newer(r, made) ? r.name : made?.name) ?? r?.name ?? ''
    }
    const ch = this.channels.get(id)
    if (!ch) return ''
    const r = this.rulesOf(id).name
    return r && newer(r, ch) ? r.name : ch.name
  }

  // ---- 멘션, 스레드 알림, 채널 알림 ----

  private mentionOf(m: Msg): Mn | undefined {
    return m.del ? undefined : m.edit ? m.edit.mn : m.mn
  }

  /** 남이 쓴 글이 나를 멘션했는가. @here는 이 기기가 켜져 있을 때 받은 것만 친다 */
  private mentionsMe(m: Msg, me = this.me()): boolean {
    const mn = this.mentionOf(m)
    if (!mn || !me || m.user === me) return false
    return mn.u.has(me) || mn.a === 'ch' || (mn.a === 'here' && (this.ws.meta.here ?? []).includes(m.id))
  }

  /** 스레드의 알림이 켜져 있는가. 직접 정하지 않았으면 내가 쓰거나 답했거나 멘션된 스레드다 */
  following(root: string): boolean {
    const set = this.ws.meta.threads?.[root]
    if (set) return set === 'on'
    const r = this.byId.get(root)
    const me = this.me()
    if (!r || !me) return false
    if (r.user === me || this.mentionsMe(r, me)) return true
    return (this.inThread.get(`${root}|${r.key}`) ?? []).some((x) => x.user === me || this.mentionsMe(x, me))
  }

  /** on: 켬, off: 끔, null: 자동으로 되돌림 */
  followThread(root: string, on: boolean | null): void {
    const t = (this.ws.meta.threads ??= {})
    if (on === null) delete t[root]
    else t[root] = on ? 'on' : 'off'
    this.ws.saveMeta()
    const m = this.byId.get(root)
    this.notify({ channel: m?.ch, thread: root })
  }

  /** 정하지 않았을 때: DM은 모든 글을, 채널은 멘션과 알림을 켠 스레드를 알린다 */
  private defaultNotify(channel: string): ChatNotifyMode {
    return this.isDm(channel) ? 'all' : 'mentions'
  }

  notifyMode(channel: string): ChatNotifyMode {
    return this.ws.meta.notify?.[channel] ?? this.defaultNotify(channel)
  }

  setNotifyMode(channel: string, mode: ChatNotifyMode): void {
    const n = (this.ws.meta.notify ??= {})
    if (mode === this.defaultNotify(channel)) delete n[channel]
    else n[channel] = mode
    this.ws.saveMeta()
    this.notify({})
  }

  /** 다른 기기에서 새 글이 왔다. 알릴 것이면 알린다 */
  private arrived(m: Msg) {
    // 글을 올린 사람은 이제 입력 중이 아니다
    if (m.user && !m.del) this.o.posted?.(m.ch, m.user)
    const me = this.me()
    if (!me || m.user === me || m.del) return
    if (this.left(m.ch)) {
      // 닫은 DM은 새 글이 오면 다시 열린다. 나간 채널의 글은 알리지 않는다
      if (!this.isDm(m.ch)) return
      this.rejoin(m.ch)
    }
    const fresh = Math.abs((this.o.now ?? Date.now)() - m.at) <= ALERT_MAX_AGE_MS
    if (m.mn?.a === 'here' && fresh) {
      const here = (this.ws.meta.here ??= [])
      here.push(m.id)
      if (here.length > HERE_MAX) here.splice(0, here.length - HERE_MAX)
      this.ws.saveMeta()
    }
    const mode = this.notifyMode(m.ch)
    if (mode === 'mute' || !fresh || !this.o.alert) return
    const kind = this.mentionsMe(m, me) ? 'mention' : m.th && this.following(m.th) ? 'thread' : mode === 'all' ? 'message' : undefined
    if (kind) this.o.alert({ kind, channel: m.ch, message: this.out(m) })
  }

  /** 채널의 읽지 않은 글 수와 그 가운데 나를 멘션한 수. 답글은 알림을 켠 스레드의 것만 센다(멘션은 어느 스레드든 센다) */
  stats(channel: string): { unread: number; mentions: number } {
    const since = this.ws.meta.lastRead[channel] ?? 0
    const me = this.me()
    let unread = 0
    let mentions = 0
    const count = (ms: Msg[] | undefined, counted: boolean) => {
      // 뒤에서부터: 읽지 않은 것은 끝에 몰려 있다
      for (let i = (ms?.length ?? 0) - 1; i >= 0 && ms![i].clock > since; i--) {
        const m = ms![i]
        if (m.user === me || m.del || this.blocked(m)) continue
        const mine = this.mentionsMe(m, me)
        if (mine) mentions++
        if (counted || mine) unread++
      }
    }
    const key = this.keyOf(channel)
    const tops = this.inChannel.get(key)
    count(tops, true)
    for (const t of tops ?? []) {
      if (this.blocked(t)) continue
      const replies = this.inThread.get(`${t.id}|${key}`)
      if (replies?.length && replies[replies.length - 1].clock > since) count(replies, this.following(t.id))
    }
    return { unread, mentions }
  }

  unread(channel: string): number {
    return this.stats(channel).unread
  }

  /** 알림을 끈 채널은 멘션만 센다 */
  totals(): { unread: number; mentions: number } {
    let unread = 0
    let mentions = 0
    for (const id of new Set([...this.channels.keys(), ...this.privs().keys()])) {
      if (this.left(id) || this.deleted(id)) continue
      const s = this.stats(id)
      mentions += s.mentions
      unread += this.notifyMode(id) === 'mute' ? s.mentions : s.unread
    }
    return { unread, mentions }
  }

  unreadTotal(): number {
    return this.totals().unread
  }

  /** 지금까지 본 것으로 읽음 표시 */
  markRead(channel: string): boolean {
    if ((this.ws.meta.lastRead[channel] ?? 0) >= this.ws.clock) return false
    this.ws.meta.lastRead[channel] = this.ws.clock
    this.ws.saveMeta()
    return true
  }

  /** 공개 채널, 비공개 채널, DM 순서로. 비공개 채널과 DM은 이 기기의 사용자가 들어 있는 것만 */
  listChannels(): ChannelInfo[] {
    const privs = this.privs()
    const info = (id: string, kind: ChannelInfo['kind'], at: number): ChannelInfo => {
      const ms = this.inChannel.get(this.keyOf(id))
      return {
        id,
        link: makeLink('channel', `${this.ws.hex}~${id}`),
        kind,
        name: this.channelName(id),
        description: kind === 'dm' ? '' : this.rules(id).ds,
        posting: kind === 'dm' ? 'all' : this.rules(id).po,
        manager: this.canManage(id),
        canPost: this.canPost(id),
        ...this.stats(id),
        notify: this.notifyMode(id),
        ...(this.ws.meta.aiHidden?.includes(id) ? { aiHidden: true } : {}),
        lastAt: ms?.length ? ms[ms.length - 1].at : at,
        archived: this.archived(id) || undefined,
        left: this.left(id) || undefined,
        forgotten: this.forgotten(id) || undefined,
        pins: this.pinCount(id),
        canPin: this.canPin(id),
        tabs: this.tabs(id),
        canTab: this.canTab(id),
      }
    }
    const open = [...this.channels.values()]
      // 같은 ID의 비공개 채널이 있으면 그쪽이 보인다(공개 채널의 ID는 만든 쪽이 고른다)
      .filter((ch) => !privs.has(ch.id) && !this.deleted(ch.id))
      .sort((a, b) => a.clock - b.clock || (a.hash < b.hash ? -1 : 1))
      .map((ch) => info(ch.id, 'public', ch.at))
    const closed = [...privs.values()]
      .filter((pv) => !this.deleted(pv.id))
      .map((pv) => {
        const made = this.privNames.get(pv.id)?.made
        return {
          ...info(pv.id, pv.dm ? ('dm' as const) : ('private' as const), made?.at ?? 0),
          members: pv.users.map((u) => ({ user: u.slice(0, 16), name: this.nameOf(u) ?? '' })),
          admin: pv.admin,
          adminUser: pv.adminUser?.slice(0, 16),
          ready: pv.ready,
          order: made?.clock ?? 0,
        }
      })
      .sort((a, b) => Number(a.kind === 'dm') - Number(b.kind === 'dm') || (a.kind === 'dm' ? a.name.localeCompare(b.name) : a.order - b.order) || (a.id < b.id ? -1 : 1))
      .map(({ order: _order, ...c }) => c)
    return [...open, ...closed]
  }

  // ---- 사용자 그룹 ----

  listGroups(): ChatGroup[] {
    const me = this.me()
    return [...this.groups.values()]
      .filter((g) => !g.del)
      .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
      .map((g) => ({
        id: g.id,
        name: g.name,
        // 내보내진 사용자는 빠진다
        members: g.users.flatMap((u) => {
          const name = this.nameOf(u)
          return name === undefined ? [] : [{ user: u.slice(0, 16), name }]
        }),
        mine: g.users.includes(me),
      }))
  }

  group(id: string): { id: string; name: string; users: string[] } | undefined {
    const g = this.groups.get(id)
    return g && !g.del ? g : undefined
  }

  /** 글의 @이름을 지금의 멤버와 그룹으로 푼다 */
  parse(text: string): Mentions | undefined {
    const members = this.ws.members.users().map((u) => ({ user: u.user, name: u.name }))
    const live = new Set(members.map((m) => m.user))
    const groups = [...this.groups.values()].filter((g) => !g.del).map((g) => ({ id: g.id, name: g.name, users: g.users.filter((u) => live.has(u)) }))
    const p: ParsedMentions = parseMentions(text, { members, groups })
    if (p.users.length === 0 && p.groups.length === 0 && !p.all) return undefined
    const bytes = (h: string) => new Uint8Array(Buffer.from(h, 'hex'))
    // 값이 없는 필드는 싣지 않는다
    const mn: Mentions = {}
    if (p.users.length) mn.u = p.users.slice(0, MAX_MENTION_USERS).map(bytes)
    if (p.groups.length) mn.g = p.groups.slice(0, MAX_MENTION_GROUPS).map(bytes)
    if (p.all) mn.a = p.all
    return mn
  }

  private noteTitle(id: string): string | undefined {
    const n = this.noteTitles.get(id)
    return n?.made && !n.del ? (n.rename?.title ?? n.made.title) : undefined
  }

  /** 글의 #이름을 지금의 채널과 공유 노트로 푼다. 이름이 같으면 채널이 이긴다 */
  parseRefs(text: string): { cl?: Uint8Array[]; nl?: Uint8Array[] } {
    if (!text.includes('#')) return {}
    const targets = [
      // 비공개 채널은 가리키지 않는다: 가리키면 그 채널이 있다는 것이 글을 읽는 모두에게 드러난다
      ...[...this.channels.keys()].filter((id) => !this.privs().has(id)).map((id) => ({ kind: 'channel' as const, id, name: this.channelName(id) })),
      ...[...this.noteTitles.keys()].map((id) => ({ kind: 'note' as const, id, name: this.noteTitle(id) ?? '' })),
    ]
    const found = parseRefs(text, targets)
    const ids = (kind: 'channel' | 'note') => {
      const l = found.filter((t) => t.kind === kind).slice(0, MAX_CHANNEL_REFS)
      return l.length ? l.map((t) => new Uint8Array(Buffer.from(t.id, 'hex'))) : undefined
    }
    const out: { cl?: Uint8Array[]; nl?: Uint8Array[] } = {}
    const cl = ids('channel')
    const nl = ids('note')
    if (cl) out.cl = cl
    if (nl) out.nl = nl
    return out
  }

  /** 글에 #이름(지금 이름이나 처음 이름)으로 적힌 공유 노트. 그 밖의 nl은 글 밖에서 가리킨 것(노트의 댓글) */
  notesNamedIn(m: Msg): Set<string> {
    const src = m.edit ?? m
    const out = new Set<string>()
    for (const id of src.nl ?? []) {
      const names = [this.noteTitle(id), this.noteTitles.get(id)?.made?.title].filter((x): x is string => !!x)
      if (names.some((x) => src.text.includes(`#${x}`))) out.add(id)
    }
    return out
  }

  private refs(m: Msg): ChatRef[] {
    if (m.del) return []
    const src = m.edit ?? m
    const out: ChatRef[] = []
    for (const id of src.cl ?? []) {
      const ch = this.channels.get(id)
      if (ch && !this.privs().has(id)) out.push({ kind: 'channel', id, link: makeLink('channel', `${this.ws.hex}~${id}`), names: [...new Set([this.channelName(id), ch.name])] })
    }
    for (const id of src.nl ?? []) {
      const n = this.noteTitles.get(id)
      const title = this.noteTitle(id)
      if (n?.made && title) out.push({ kind: 'note', id, link: makeLink('wsnote', `${this.ws.hex}~${id}`), names: [...new Set([title, n.made.title])] })
    }
    return out
  }

  // ---- 첨부 ----

  private fileState(hash: string): ChatFileState {
    return this.o.blobState?.(hash) ?? (this.ws.blobs.has(hash) ? 'ready' : 'missing')
  }

  private files(m: Msg): ChatFile[] {
    if (m.del || !m.fs) return []
    return m.fs.map((f) => ({
      name: f.n,
      size: f.s,
      type: f.t ?? '',
      image: IMAGE_NAME.test(f.n),
      thumb: f.th && Buffer.from(f.th).toString('base64'),
      state: this.fileState(hex(f.h)),
    }))
  }

  /** 메시지의 index번째 첨부. 지운 메시지의 첨부는 없다 */
  fileOf(id: string, index: number): { hash: string; name: string; size: number; key?: Uint8Array } | undefined {
    const m = this.byId.get(id)
    const f = m && !m.del ? m.fs?.[index] : undefined
    return f && { hash: hex(f.h), name: f.n, size: f.s, key: f.fk }
  }

  /** 첨부 받기가 끝났다: 그 첨부가 달린 메시지의 화면을 다시 그리게 한다 */
  blobSettled(hash: string): void {
    for (const id of this.byFile.get(hash) ?? []) {
      const m = this.byId.get(id)
      if (m) this.notify({ channel: m.ch, thread: m.th })
    }
  }

  private mentionNames(m: Msg): string[] {
    const mn = this.mentionOf(m)
    if (!mn) return []
    const out: string[] = []
    for (const u of mn.u) {
      const n = this.nameOf(u)
      if (n) out.push(n)
    }
    for (const g of mn.g) {
      const n = this.groups.get(g)?.name
      if (n) out.push(n)
    }
    if (mn.a === 'ch') out.push(...ALL_ALIASES)
    if (mn.a === 'here') out.push(...HERE_ALIASES)
    return out
  }

  /** 나를 멘션한 글과 알림을 켠 스레드 */
  activity(limit: number): ChatActivity {
    const me = this.me()
    const mentioned: Msg[] = []
    for (const m of this.byId.values()) if (this.visible(m) && this.mentionsMe(m, me)) mentioned.push(m)
    mentioned.sort((a, b) => b.clock - a.clock || (a.hash < b.hash ? 1 : -1))
    const threads: ChatActivity['threads'] = []
    for (const [key, replies] of this.inThread) {
      const root = key.slice(0, key.indexOf('|'))
      const r = this.byId.get(root)
      if (!r || `${root}|${r.key}` !== key || !this.visible(r) || replies.length === 0 || !this.following(root)) continue
      const since = this.ws.meta.lastRead[r.ch] ?? 0
      const unread = replies.filter((x) => x.clock > since && x.user !== me && !x.del).length
      threads.push({ root: this.out(r), unread, lastAt: replies[replies.length - 1].at })
    }
    threads.sort((a, b) => b.lastAt - a.lastAt)
    return { mentions: mentioned.slice(0, limit).map((m) => this.out(m)), threads: threads.slice(0, limit) }
  }

  /** 볼 수 있는 메시지. 이 기기의 사용자가 빠진 비공개 채널의 글은 없는 것으로 친다 */
  get(id: string): Msg | undefined {
    const m = this.byId.get(id)
    return m && this.visible(m) ? m : undefined
  }

  private out(m: Msg): ChatMessage {
    const me = this.me()
    const info = this.ws.members.device(m.dev)
    const counts = new Map<string, { emoji: string; count: number; mine: boolean; names: string[] }>()
    for (const r of m.reacts.values()) {
      if (!r.on) continue
      const c = counts.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false, names: [] }
      c.count++
      if (r.user === me) c.mine = true
      const name = this.nameOf(r.user)
      if (name) c.names.push(name)
      counts.set(r.emoji, c)
    }
    const replies = m.th ? undefined : this.inThread.get(`${m.id}|${m.key}`)
    const pin = m.th ? undefined : this.pinsOf(m.key).get(m.id)
    return {
      id: m.id,
      link: this.linkOf(m.id),
      channel: m.ch,
      thread: m.th,
      author: m.user.slice(0, 16),
      authorName: info?.name ?? '',
      mine: !!me && m.user === me,
      text: m.del ? '' : (m.edit?.text ?? m.text),
      at: m.at,
      edited: !m.del && !!m.edit,
      deleted: !!m.del,
      reactions: m.del ? [] : [...counts.values()].sort((a, b) => (a.emoji < b.emoji ? -1 : 1)),
      replies: replies?.length ?? 0,
      lastReplyAt: replies?.length ? replies[replies.length - 1].at : undefined,
      mentionsMe: this.mentionsMe(m, me),
      mentionNames: this.mentionNames(m),
      following: m.th ? undefined : this.following(m.id),
      pinned: pin?.on === true || undefined,
      pinnedBy: pin?.on === true ? this.nameOf(pin.user) || undefined : undefined,
      files: this.files(m),
      refs: this.refs(m),
      form: m.del || !m.fm ? undefined : this.namedForm(m.fm),
      flow: this.flowOut(m, me),
    }
  }

  /** 사람 고르기 항목에 지금 아는 이름을 붙인다(기록에는 사용자 ID만 있다) */
  namedForm(fm: FilledForm): FilledForm {
    if (!fm.fields.some((f) => f.type === 'person')) return fm
    return { ...fm, fields: fm.fields.map((f) => (f.type === 'person' && Array.isArray(f.value) ? { ...f, names: f.value.map((u) => this.nameOf(u) || '?') } : f)) }
  }

  /** 메시지의 워크플로를 화면에 보일 모양으로: 누를 사람, 단추, 인정된 응답 */
  private flowOut(m: Msg, me: string | undefined): MessageFlow | undefined {
    const wf = m.wf
    if (!wf || m.del) return undefined
    const buttons = wf.buttons ?? []
    const d = m.done
    const bt = d && buttons.find((b) => b.id === d.button)
    // 이 글을 만든 응답이 인정된 응답이 아니면 효력이 없다(끊긴 채 둘이 눌렀을 때의 늦은 쪽). 원래 글을 이 기기가 알 때만 판단한다
    const origin = wf.from && this.byId.get(wf.from.msg)
    const lost = !!origin?.wf?.buttons && !!origin.done && (origin.done.user !== m.user || origin.done.button !== wf.from!.button)
    return {
      note: wf.note,
      who: (wf.who ?? []).map((u) => ({ user: u.slice(0, 16), name: this.nameOf(u) ?? '' })),
      buttons: buttons.map((b) => ({ id: b.id, label: b.label, style: b.style })),
      canPress: buttons.length > 0 && !d && !!me && (!wf.who || wf.who.includes(me)) && !this.archived(m.ch),
      done: d && bt ? { button: bt.id, label: bt.label, style: bt.style, byName: this.nameOf(d.user) ?? '', mine: d.user === me, at: d.at } : undefined,
      void: lost || undefined,
    }
  }

  /** 채널의 메시지(답글 제외). before가 있으면 그 메시지보다 앞의 것 */
  page(channel: string, before: string | undefined, limit: number, since?: number): ChatPage {
    // since: 그때(작성 시각)부터의 글만. more도 그 범위 안에서 본다
    const all = (this.inChannel.get(this.keyOf(channel)) ?? []).filter((m) => !this.blocked(m) && (since === undefined || m.at >= since))
    let end = all.length
    if (before) {
      const i = all.findIndex((m) => m.id === before)
      if (i >= 0) end = i
    }
    const start = Math.max(0, end - limit)
    const more = start > 0
    // 가진 것을 다 보였는데 받지 않은 지난 달이 있으면 알린다
    const older = more ? [] : this.olderOf(channel)
    return { messages: all.slice(start, end).map((m) => this.out(m)), more, older: older.length > 0 ? older[0].seg : undefined }
  }

  /**
   * 워크플로 요청(응답 단추가 달린 글)을 새것부터. channel이 없으면 워크스페이스 전체(나간 채널은 뺀다).
   * 다른 응답에 밀려 효력이 없는 글(void)은 요청으로 세지 않는다. open·done·mine은 state로 고르기 전의 수
   */
  requests(channel: string | undefined, state: 'open' | 'done' | 'all', limit: number): ChatRequests {
    const key = channel && this.keyOf(channel)
    const found: Msg[] = []
    for (const m of this.byId.values()) if (!m.del && m.wf?.buttons?.length && (key ? m.key === key : !this.left(m.ch)) && this.visible(m)) found.push(m)
    found.sort((a, b) => b.clock - a.clock || (a.hash < b.hash ? 1 : -1))
    const all = found.map((m) => this.out(m)).filter((m) => m.flow && !m.flow.void)
    const open = all.filter((m) => !m.flow!.done)
    const picked = state === 'open' ? open : state === 'done' ? all.filter((m) => m.flow!.done) : all
    return { requests: picked.slice(0, limit), open: open.length, done: all.length - open.length, mine: open.filter((m) => m.flow!.canPress).length, more: picked.length > limit }
  }

  /** 스레드: 첫 메시지와 답글 */
  thread(root: string): ChatMessage[] {
    const m = this.byId.get(root)
    if (!m || this.blocked(m)) return []
    return [this.out(m), ...(this.inThread.get(`${root}|${m.key}`) ?? []).map((r) => this.out(r))]
  }

  message(id: string): ChatMessage | undefined {
    const m = this.get(id)
    return m && this.out(m)
  }

  /** 제목에 쓰는 이름: 채널은 #이름, DM은 상대의 이름 */
  channelLabel(id: string): string {
    return this.isDm(id) ? this.channelName(id) : `#${this.channelName(id)}`
  }

  /** 글에 검색어가 든 메시지. 새것부터 */
  search(query: string, limit: number): ChatMessage[] {
    const q = query.toLowerCase()
    const hits: Msg[] = []
    // 글과 첨부의 이름에서 찾는다
    for (const m of this.byId.values()) if (!m.del && this.visible(m) && ((m.edit?.text ?? m.text).toLowerCase().includes(q) || m.fs?.some((f) => f.n.toLowerCase().includes(q)))) hits.push(m)
    return hits
      .sort((a, b) => b.clock - a.clock || (a.hash < b.hash ? 1 : -1))
      .slice(0, limit)
      .map((m) => this.out(m))
  }

  /** 그 공유 노트를 가리키는(nl) 메시지: 노트의 댓글. 오래된 것부터, 끝의 limit개 */
  noteComments(note: string, limit: number): ChatMessage[] {
    const hits: Msg[] = []
    for (const m of this.byId.values()) if (!m.del && this.visible(m) && !this.blocked(m) && (m.edit ?? m).nl?.includes(note)) hits.push(m)
    return hits
      .sort((a, b) => a.clock - b.clock || (a.hash < b.hash ? -1 : 1))
      .slice(-limit)
      .map((m) => this.out(m))
  }

  /** 남아 있는 메시지의 링크와 글(링크 색인을 다시 만들 때) */
  *texts(): Iterable<[link: string, text: string]> {
    for (const m of this.byId.values()) if (!m.del) yield [this.linkOf(m.id), m.edit?.text ?? m.text]
  }

  counts() {
    return { channels: this.channels.size, messages: this.byId.size, groups: this.groups.size, waiting: this.waitingCount, ignored: this.ignored }
  }
}

function list2(map: Map<string, Set<string>>, key: string): Set<string> {
  let l = map.get(key)
  if (!l) map.set(key, (l = new Set()))
  return l
}

function list<T>(map: Map<string, T[]>, key: string): T[] {
  let l = map.get(key)
  if (!l) map.set(key, (l = []))
  return l
}

/** (논리 시계, ID) 순서를 지키며 끼워 넣는다. 대개 맨 뒤다 */
function insert(l: Msg[], m: Msg) {
  let i = l.length
  while (i > 0 && (l[i - 1].clock > m.clock || (l[i - 1].clock === m.clock && l[i - 1].hash > m.hash))) i--
  l.splice(i, 0, m)
}
