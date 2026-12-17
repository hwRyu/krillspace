// 명령까지 갖춘 시험용 기기: 동기화 관리자, 채팅, 공유 노트를 메모리 안의 연결망 위에 올린다.
import * as Y from 'yjs'
import type { AppEvent, WorkspaceInfo, WsNoteOpen } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { registerChat, type ChatNotification } from '../src/main/chat/module'
import { EventBus } from '../src/main/core/bus'
import { CommandRegistry, type CommandSource } from '../src/main/core/commands'
import { LinkRegistry } from '../src/main/core/links'
import { registerCore } from '../src/main/core/module'
import { SearchRegistry } from '../src/main/core/search'
import { NOTE_TEXT } from '../src/main/format/yupdate'
import { registerSync } from '../src/main/sync/module'
import type { RtcLib } from '../src/main/net/rtc'
import type { Workspace } from '../src/main/sync/workspace'
import { PluginPolicies } from '../src/main/plugins/policy'
import { AiShared } from '../src/main/ai/shared'
import { registerWsNotes } from '../src/main/wsnotes/module'
import { newClientId } from '../src/main/wsnotes/view'
import { makeLogger, tmp } from './helpers'
import { Clock, Wire, node, settle, type Node } from './sync-helpers'

export interface App extends Node {
  commands: CommandRegistry
  links: LinkRegistry
  search: SearchRegistry
  bus: EventBus
  events: AppEvent[]
  /** 채팅과 공유 노트 모듈의 로그 */
  modLog: ReturnType<typeof makeLogger>
  chat: ReturnType<typeof registerChat>
  notes: ReturnType<typeof registerWsNotes>
  /** 워크스페이스의 플러그인 정책 */
  policies: PluginPolicies
  /** 팀 AI 설정(워크스페이스·채널 지시문과 프롬프트) */
  ai: AiShared
  /** 띄운 시스템 알림 */
  alerts: ChatNotification[]
  /** OS 창을 대신한다: pick은 파일 고르기 창이 돌려줄 경로, save는 저장 창이 돌려줄 경로 */
  dialogs: { pick: string[]; save?: string; folder?: string }
  run<T = unknown>(id: string, args?: unknown, source?: CommandSource, confirm?: boolean): Promise<T>
  code(id: string, args?: unknown, source?: CommandSource): Promise<string | undefined>
  ws(id: string): Workspace
}

export interface WorldOptions {
  /** 낱개 변경이 이만큼 쌓이면 관리자 기기가 스냅샷을 만든다. 없으면 만들지 않는다 */
  snapEvery?: number
  rawRetentionMs?: number
  /** WebRTC를 켠다(실제 라이브러리, 127.0.0.1에서만) */
  rtc?: { mailboxPollMs?: number; lib?: () => Promise<RtcLib> }
}

export function world(o: WorldOptions = {}) {
  const wire = new Wire()
  const clock = new Clock()
  const mk = (name: string, root?: string): App => {
    const bus = new EventBus()
    const links = new LinkRegistry()
    const search = new SearchRegistry()
    const events: AppEvent[] = []
    bus.onAny((e) => events.push(e))
    const modLog = makeLogger()
    const alerts: ChatNotification[] = []
    const dialogs: App['dialogs'] = { pick: [] }
    let commands!: CommandRegistry
    let chat!: ReturnType<typeof registerChat>
    let notes!: ReturnType<typeof registerWsNotes>
    let policies!: PluginPolicies
    let ai!: AiShared
    const n = node(wire, clock, name, {
      root,
      addr: root ? `${name}2:1` : undefined,
      snapEvery: o.snapEvery,
      rawRetentionMs: o.rawRetentionMs,
      rtc: o.rtc && { enabled: true, bindAddress: '127.0.0.1', mailboxPollMs: o.rtc.mailboxPollMs, lib: o.rtc.lib },
      attach: (mgr) => {
        const logger = makeLogger()
        commands = new CommandRegistry(logger)
        registerCore(commands, links, search, logger, { summary: () => ({}), settings: () => ({}), bundleDir: tmp(), reveal: () => {} })
        registerSync(commands, mgr, { pickFolder: async () => dialogs.folder })
        chat = registerChat({ commands, sync: mgr, bus, links, search, log: modLog.module('chat'), now: clock.now, notifier: (n) => alerts.push(n),
          alertMs: 0,
          pickFiles: async () => dialogs.pick,
          savePath: async () => dialogs.save,
          // 썸네일을 만드는 것을 흉내 낸다: JPEG의 앞머리에 원본의 길이를 적는다
          thumb: (bytes) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, bytes.length & 0xff]),
        })
        // 묶기의 타이머는 돌리지 않는다. 시험이 wsnote.flush로 서명 시점을 정한다
        notes = registerWsNotes({ commands, sync: mgr, bus, links, search, log: modLog.module('wsnote'), view: { now: clock.now, timers: { setTimer: () => 0, clearTimer: () => {} } } })
        policies = new PluginPolicies({ sync: mgr, log: modLog.module('plugin'), changed: () => bus.emit({ name: 'plugin.changed', id: 'policy' }) })
        ai = new AiShared({ sync: mgr, chat: (ws) => chat.views.get(ws), log: modLog.module('ai'), changed: (e) => bus.emit({ name: 'ai.changed', what: 'shared', ws: e.ws, channel: e.channel, by: e.by, remote: e.remote }) })
      },
    })
    const run = <T>(id: string, args: unknown = {}, source: CommandSource = 'ui', confirm = false) =>
      commands.execute(id, args, { opId: `op-${id}`, source, confirm: confirm ? async () => {} : undefined }) as Promise<T>
    const code = async (id: string, args: unknown = {}, source: CommandSource = 'ui') => {
      try {
        await run(id, args, source)
      } catch (e) {
        if (e instanceof AppError) return e.code
        throw e
      }
      return undefined
    }
    return { ...n, commands, links, search, bus, events, modLog, chat, notes, policies, ai, alerts, dialogs, run, code, ws: (id) => n.mgr.get(id) }
  }
  return { wire, clock, mk }
}

/** a가 만들고 나머지가 참여한 워크스페이스 */
/** names는 기기 이름(주소에도 쓴다). userNames가 있으면 워크스페이스에 보이는 이름 */
export async function team(names: string[] = ['a', 'b'], userNames: string[] = names, o: WorldOptions = {}) {
  const w = world(o)
  const apps = names.map((n) => w.mk(n))
  const [a, ...rest] = apps
  const info = await a.run<WorkspaceInfo>('ws.create', { name: '팀', userName: userNames[0], password: '사내암호' })
  const ws = info.id
  const { invite } = await a.run<{ invite: string }>('ws.invite', { ws })
  for (const [i, n] of rest.entries()) await n.run('ws.join', { invite, password: '사내암호', userName: userNames[i + 1], peer: a.addr })
  const sync = (who: App[] = apps, rounds = 3) => settle(w.wire, who, w.clock, rounds)
  await sync()
  return { ...w, apps, a, b: rest[0], c: rest[1], ws, invite, sync }
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'))

/** 화면의 창 하나가 공유 노트를 여는 것을 흉내 낸다: 자기 Y.Doc으로 편집하고 업데이트를 메인에 보낸다 */
export class Win {
  cid = newClientId()
  doc = new Y.Doc()
  /** 보내다 실패한 것 */
  errors: string[] = []
  resets = 0
  private sending: Promise<void> = Promise.resolve()
  private off: () => void

  private constructor(
    readonly app: App,
    readonly ws: string,
    readonly note: string,
  ) {
    this.doc.clientID = this.cid
    this.doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === 'remote') return
      this.sending = this.sending.then(() =>
        app.run('wsnote.push', { ws, note, cid: this.cid, update: b64(u) }).then(
          () => {},
          (e) => {
            this.errors.push(e instanceof AppError ? e.code : String(e))
          },
        ),
      )
    })
    this.off = app.bus.onAny((e) => {
      if (e.name === 'wsnote.update' && e.ws === ws && e.note === note && e.cid !== this.cid) Y.applyUpdate(this.doc, unb64(e.update), 'remote')
      if (e.name === 'wsnote.reset' && e.ws === ws && (!e.note || e.note === note)) this.resets++
    })
  }

  static async open(app: App, ws: string, note: string): Promise<Win> {
    const w = new Win(app, ws, note)
    await w.pull()
    return w
  }

  /** 메인의 문서에서 아직 없는 것을 받는다 */
  async pull(): Promise<WsNoteOpen> {
    const r = await this.app.run<WsNoteOpen>('wsnote.open', { ws: this.ws, note: this.note, sv: b64(Y.encodeStateVector(this.doc)) })
    Y.applyUpdate(this.doc, unb64(r.update), 'remote')
    return r
  }

  get text(): string {
    return this.doc.getText(NOTE_TEXT).toString()
  }

  insert(at: number, s: string): void {
    this.doc.getText(NOTE_TEXT).insert(at, s)
  }

  remove(at: number, n: number): void {
    this.doc.getText(NOTE_TEXT).delete(at, n)
  }

  /** 한 글자씩 친다 */
  type(at: number, s: string): void {
    for (const [i, ch] of [...s].entries()) this.insert(at + i, ch)
  }

  /** 보낸 것이 메인에 닿고 서명될 때까지 */
  async flush(): Promise<void> {
    await this.sending
    await this.app.run('wsnote.flush', { ws: this.ws, note: this.note })
  }

  close(): void {
    this.off()
  }
}
