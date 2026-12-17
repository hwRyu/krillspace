// 팀이 나눠 쓰는 AI 설정: 워크스페이스 지시문·프롬프트('aiw')와 채널 지시문·프롬프트('aic').
//
// 'aiw'는 워크스페이스 AI 문서(aiDoc)에, 'aic'는 그 채널의 'cset'과 같은 문서(공개 채널은 목차, 비공개 채널은 정보 문서)에 쓴다.
// 비공개 채널의 설정은 그 채널의 키로 잠겨 채널 멤버만 읽는다. 전체를 싣고 (논리 시계, 해시)가 가장 큰 것이 남는다(plugins/policy.ts와 같다).
// 받는 쪽은 권한 없는 사람이 쓴 것을 버린다(AGENT-0010): 워크스페이스 설정은 그 위치(m)의 워크스페이스 관리자,
// 채널 설정은 지금 그 채널을 관리하는 사람(chat/view.ts의 canManage: 워크스페이스 관리자, 비공개 채널 관리자, 채널 관리자).
//
// 지시문과 프롬프트는 다른 사람이 쓴 글이다. 에이전트에게 넘길 때는 "팀의 지침"으로 묶고, 승인을 건너뛰게 하지 못한다고 알린다(ai/compose.ts).
// 로그에는 워크스페이스·채널 ID 앞부분, 기기 앞부분, 수만 남긴다(글은 남기지 않는다).

import type { AiSharedLayer, AiSharedPrompt } from '../../shared/api'
import { AppError } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'
import { chanDoc, tocDoc, type ChatView } from '../chat/view'
import { MAX_AI_INSTRUCTIONS, MAX_AI_PROMPT_NAME, MAX_AI_PROMPT_TEXT, MAX_AI_PROMPTS, type AiWirePrompt } from '../format/change'
import { hex, sha256, short } from '../format/crypto'
import type { PolicySync } from '../plugins/policy'
import type { Applied, Workspace } from '../sync/workspace'
import { clean } from './config'

const enc = new TextEncoder()
const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
/** 워크스페이스 AI 설정을 적는 문서 */
export const aiDoc = (ws: Uint8Array): Uint8Array => sha256(enc.encode('krillspace/1/doc/ai\0'), ws).subarray(0, 16)

const PROMPT_ID = /^[0-9a-f]{12}$/

interface Rec {
  clock: number
  hash: string
  dev: Uint8Array
  m: number
  ins: string
  prompts: AiSharedPrompt[]
  at: number
}

interface Folded {
  rec: Rec
  by: string
}

export interface SharedInput {
  instructions: string
  prompts: { id?: string; name: string; text: string; mode: 'question' | 'task' }[]
}

const toWire = (p: AiSharedPrompt): AiWirePrompt => ({ id: fromHex(p.id), n: p.name, t: p.text, m: p.mode === 'question' ? 'q' : 't' })
const fromWire = (p: AiWirePrompt): AiSharedPrompt => ({ id: hex(p.id), name: p.n, text: p.t, mode: p.m === 'q' ? 'question' : 'task' })
const newest = (a: Rec, b: Rec) => b.clock - a.clock || (a.hash < b.hash ? 1 : a.hash > b.hash ? -1 : 0)

/** 워크스페이스 하나의 받은 기록 */
class WsAi {
  readonly ws: Rec[] = []
  readonly ch = new Map<string, Rec[]>()
  private readonly seen = new Set<string>()
  private readonly logged = new Set<string>()

  constructor(
    readonly w: Workspace,
    private readonly log: ModuleLogger,
  ) {}

  /** 'aiw'·'aic'면 받아 두고 무엇이 바뀌었는지, 아니면 undefined */
  apply(a: Applied): { channel?: string } | undefined {
    const c = a.change
    const p = c.payload
    if (p.k !== 'aiw' && p.k !== 'aic') return undefined
    const h = hex(a.hash)
    if (this.seen.has(h)) return {} // 문서를 다시 만들 때 같은 변경이 다시 온다
    this.seen.add(h)
    const rec: Rec = { clock: c.clock, hash: h, dev: c.dev, m: c.m, ins: p.ins, prompts: p.pr.map(fromWire), at: p.at }
    if (p.k === 'aiw') {
      if (hex(c.doc) !== hex(aiDoc(this.w.id)) || c.scope) return this.ignore(h, c.dev, 'doc'), {}
      this.ws.push(rec)
      return {}
    }
    const channel = hex(p.id)
    // 공개 채널은 목차 문서에(s 없이), 비공개 채널은 그 채널의 정보 문서에(s가 그 채널) 있어야 한다
    const inToc = !c.scope && hex(c.doc) === hex(tocDoc(this.w.id))
    const inChan = !!c.scope && hex(c.scope) === channel && hex(c.doc) === hex(chanDoc(p.id))
    if (!inToc && !inChan) return this.ignore(h, c.dev, 'doc'), { channel }
    const list = this.ch.get(channel) ?? []
    list.push(rec)
    this.ch.set(channel, list)
    return { channel }
  }

  /** 워크스페이스 설정: 그 위치의 관리자가 쓴 것 가운데 가장 새 것 */
  workspace(): Folded | undefined {
    for (const r of [...this.ws].sort(newest)) {
      const by = this.writer(r, true)
      if (by) return { rec: r, by }
      this.ignore(r.hash, r.dev, 'not-admin')
    }
    return undefined
  }

  /** 채널 설정: 지금 그 채널을 관리하는 사람이 쓴 것 가운데 가장 새 것 */
  channel(channel: string, chat: ChatView | undefined): Folded | undefined {
    for (const r of [...(this.ch.get(channel) ?? [])].sort(newest)) {
      const by = this.writer(r, false)
      if (by && (this.adminAt(r) || chat?.canManage(channel, by))) return { rec: r, by }
      this.ignore(r.hash, r.dev, 'not-manager')
    }
    return undefined
  }

  /** 그 기록을 쓴 사용자(hex). adminOnly면 그 위치의 관리자일 때만 */
  private writer(r: Rec, adminOnly: boolean): string | undefined {
    const m = this.w.members
    if (r.m > m.length) return undefined // 그 자리의 관리 기록을 아직 받지 못했다
    const info = m.device(r.dev, m.stateAt(r.m)) ?? m.device(r.dev)
    if (!info) return undefined
    if (adminOnly && m.roleOf(info.userPub, r.m) !== 'admin') return undefined
    return info.user
  }

  private adminAt(r: Rec): boolean {
    const m = this.w.members
    const info = r.m <= m.length ? (m.device(r.dev, m.stateAt(r.m)) ?? m.device(r.dev)) : undefined
    return !!info && m.roleOf(info.userPub, r.m) === 'admin'
  }

  private ignore(hash: string, dev: Uint8Array, reason: string): void {
    if (this.logged.has(hash)) return
    this.logged.add(hash)
    this.log.warn('ai.shared.ignored', { code: 'AGENT-0010', ws: short(this.w.id), dev: short(dev), reason })
  }
}

export interface AiSharedDeps {
  sync: PolicySync
  /** 그 워크스페이스의 채팅 뷰(채널 관리자와 비공개 채널을 안다) */
  chat(ws: string): ChatView | undefined
  log: ModuleLogger
  /** 다른 기기에서 설정이 바뀜(remote) 또는 내가 바꿈 */
  changed(e: { ws: string; channel?: string; by?: string; remote: boolean }): void
}

export class AiShared {
  private readonly views = new Map<string, WsAi>()

  constructor(private readonly d: AiSharedDeps) {
    d.sync.onForget?.((id) => this.views.delete(id))
    d.sync.attach((ws) => {
      const view = new WsAi(ws, d.log)
      this.views.set(ws.hex, view)
      ws.on({
        change: (a) => {
          const hit = view.apply(a)
          if (!hit || a.replay || a.local) return
          const by = this.nameOf(ws, a.change.dev)
          d.log.info('ai.shared.received', { ws: short(ws.id), channel: hit.channel?.slice(0, 16), dev: short(a.change.dev) })
          d.changed({ ws: ws.hex, channel: hit.channel, by, remote: true })
        },
      })
    })
  }

  /** 워크스페이스 설정(정한 것이 없으면 빈 것) */
  workspace(id: string): AiSharedLayer {
    const ws = this.d.sync.get(id)
    const f = this.views.get(id)?.workspace()
    return this.layer(ws, f, ws.self()?.role === 'admin')
  }

  /** 채널 설정 */
  channel(id: string, channel: string): AiSharedLayer {
    const ws = this.d.sync.get(id)
    const chat = this.d.chat(id)
    const f = this.views.get(id)?.channel(channel, chat)
    const me = ws.self()?.user
    return this.layer(ws, f, !!me && !!chat && !chat.isDm(channel) && chat.canManage(channel, me))
  }

  setWorkspace(id: string, input: SharedInput, opId?: string): AiSharedLayer {
    const ws = this.d.sync.get(id)
    if (ws.self()?.role !== 'admin') throw new AppError('AGENT-0009', { ws: short(ws.id), reason: 'admin' })
    const { ins, pr } = this.check(input)
    ws.write(aiDoc(ws.id), { k: 'aiw', ins, pr, at: this.d.sync.now() }, opId)
    this.d.log.info('ai.shared.set', { ws: short(ws.id), opId, prompts: pr.length, chars: ins.length })
    this.d.changed({ ws: id, remote: false })
    return this.workspace(id)
  }

  setChannel(id: string, channel: string, input: SharedInput, opId?: string): AiSharedLayer {
    const ws = this.d.sync.get(id)
    const chat = this.d.chat(id)
    const me = ws.self()?.user
    if (!chat || !me) throw new AppError('AGENT-0009', { ws: short(ws.id), channel: channel.slice(0, 16), reason: 'manager' })
    if (chat.isDm(channel)) throw new AppError('AGENT-0009', { ws: short(ws.id), channel: channel.slice(0, 16), reason: 'dm' })
    if (!chat.canManage(channel, me)) throw new AppError('AGENT-0009', { ws: short(ws.id), channel: channel.slice(0, 16), reason: 'manager' })
    const { ins, pr } = this.check(input)
    const ch = fromHex(channel)
    const scope = chat.isPrivate(channel) ? ch : undefined
    ws.write(scope ? chanDoc(scope) : tocDoc(ws.id), { k: 'aic', id: ch, ins, pr, at: this.d.sync.now() }, opId, scope)
    this.d.log.info('ai.shared.set', { ws: short(ws.id), channel: channel.slice(0, 16), opId, prompts: pr.length, chars: ins.length })
    this.d.changed({ ws: id, channel, remote: false })
    return this.channel(id, channel)
  }

  private check(input: SharedInput): { ins: string; pr: AiWirePrompt[] } {
    const ins = clean(input.instructions, MAX_AI_INSTRUCTIONS, 'instructions').trim()
    if (input.prompts.length > MAX_AI_PROMPTS) throw new AppError('AGENT-0006', { field: 'prompts', reason: 'count', max: MAX_AI_PROMPTS })
    const seen = new Set<string>()
    const pr = input.prompts.map((p) => {
      const name = clean(p.name, MAX_AI_PROMPT_NAME, 'name').replace(/\s+/g, ' ').trim()
      const text = clean(p.text, MAX_AI_PROMPT_TEXT, 'text').trim()
      if (!name || !text) throw new AppError('AGENT-0006', { field: !name ? 'name' : 'text', reason: 'blank' })
      let pid = p.id && PROMPT_ID.test(p.id) && !seen.has(p.id) ? p.id : undefined
      while (!pid || seen.has(pid)) pid = Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString('hex')
      seen.add(pid)
      return toWire({ id: pid, name, text, mode: p.mode })
    })
    return { ins, pr }
  }

  private layer(ws: Workspace, f: Folded | undefined, canEdit: boolean): AiSharedLayer {
    if (!f) return { instructions: '', prompts: [], canEdit }
    const by = ws.members.users().find((u) => u.user === f.by)?.name ?? ''
    return { instructions: f.rec.ins, prompts: f.rec.prompts.map((p) => ({ ...p })), by, at: f.rec.at, canEdit }
  }

  private nameOf(ws: Workspace, dev: Uint8Array): string | undefined {
    const info = ws.members.device(dev)
    return info ? ws.members.users().find((u) => u.user === info.user)?.name : undefined
  }
}
