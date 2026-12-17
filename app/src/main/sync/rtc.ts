// WebRTC로 다른 기기와 연결한다. 직접 연결(TLS)이 닿지 않는 곳(다른 네트워크, NAT 뒤)을 위한 것이다.
//
// 1. 연결 서버 설정: 워크스페이스 관리자가 정한 STUN·TURN·시그널 서버(허브) 목록. 변경 'net'으로 멤버 모두에게 간다(NetConfigView).
// 2. 누가 켜져 있나: 허브의 방에 들어가 있거나(허브가 알려 준다), 공유 폴더의 우편함에 최근 'here'를 남긴 기기.
// 3. 연결 정보 주고받기: 키가 작은 기기가 제안(offer)을 보내고 상대가 답(answer)한다. 허브가 있으면 허브로, 없으면 공유 폴더로.
//    시그널은 기기 키로 서명하고 워크스페이스 키로 잠근다(format/signal.ts). 허브와 폴더는 내용을 모른다.
// 4. 연결이 열리면 동기화 관리자에 넘긴다. 그 위의 인사와 교환은 직접 연결과 같다(session.ts): 멤버 확인도 거기서 다시 한다.
// 5. 참여하는 기기(그룹 암호로 막 참여해 워크스페이스 키가 아직 없는 기기)는 참여할 때 받은 시그널 서버(meta.boot)의 방에 들어가,
//    모르는 표마다 knock을 보낸다. 멤버가 그룹 암호의 키 앞으로 잠근 제안으로 답하고, 참여하는 기기가 답한다(format/joinsig.ts).
//    knock에는 기기 키를 넣지 않는다. 멤버는 답에서 참여하는 기기의 키를 알고, 그 표가 knock을 보낸 표인지 본다.
//    멤버가 제안한다(건 쪽). 열린 연결에서 가입 확인과 관리 기록이 오가는 것은 직접 연결로 참여할 때와 같다.
//
// 이미 열린 연결(직접 연결이나 WebRTC)이 있는 기기에게는 제안하지 않는다. 둘 다 생기면 관리자가 하나만 남긴다.

import { randomBytes } from 'node:crypto'
import { AppError, type ErrorCode } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import { eq, hex, sha256, short } from '../format/crypto'
import { gateIdOf } from '../format/folder'
import { joinAnswerSid, joinKind, makeKnock, openJoinAnswer, openJoinOffer, readKnock, sealJoinAnswer, sealJoinOffer } from '../format/joinsig'
import { EMPTY_NET, iceServers, parseHub, type NetConfig } from '../format/netconf'
import { openSignal, sealSignal, signalEpoch, type Signal, type SignalKind } from '../format/signal'
import { fromCbor, toCbor } from '../format/wire'
import { folderDevOf, folderDirOf } from '../format/folder'
import { FolderMailbox } from '../net/folder'
import { HubClient, type HubState } from '../net/hub'
import { answerRtc, closeAllRtc, loadRtc, offerRtc, type RtcAttempt, type RtcLib, type RtcLink } from '../net/rtc'
import type { Applied, Workspace } from './workspace'

const enc = new TextEncoder()
const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
/** 연결 서버 설정을 적는 문서 */
export const netDoc = (ws: Uint8Array): Uint8Array => sha256(enc.encode('krillspace/1/doc/net\0'), ws).subarray(0, 16)
/** 허브의 방. 워크스페이스 ID에서 나온다(허브는 워크스페이스를 모른다) */
export const hubRoom = (ws: Uint8Array): Uint8Array => sha256(enc.encode('krillspace/1/hub-room\0'), ws).subarray(0, 16)
/** 방 안에서 기기를 가리키는 표. 방마다 다르다 */
export const hubTag = (room: Uint8Array, dev: Uint8Array): Uint8Array => sha256(enc.encode('krillspace/1/hub-tag\0'), room, dev).subarray(0, 16)

const BACKOFF_MIN_MS = 5000
const BACKOFF_MAX_MS = 5 * 60_000
/** 제안을 보내고 연결이 열리기를 기다리는 시간 */
const HUB_TIMEOUT_MS = 45_000
const FOLDER_TIMEOUT_MS = 150_000
/** 공유 폴더의 우편함을 읽는 주기, 'here'를 새로 쓰는 주기, 'here'를 믿는 시간 */
const MAILBOX_POLL_MS = 3000
const HERE_EVERY_MS = 60_000
const HERE_FRESH_MS = 3 * 60_000
/** 이보다 오래된 시그널은 버린다(보낸 기기의 시계 기준. 시계가 조금 틀려도 되게 넉넉히) */
const SIGNAL_MAX_AGE_MS = 10 * 60_000
const MAX_OUTBOX = 64
const SEEN_KEEP_MS = 2 * SIGNAL_MAX_AGE_MS
/** 같은 이유의 거부를 로그에 남기는 간격 */
const REJECT_LOG_MS = 60_000
/** 참여하는 기기를 위해 멤버가 동시에 시도하는 연결의 수(knock은 초대 코드만 있으면 누구나 보낼 수 있다) */
const MAX_JOIN_TRIES = 4

// ---------------------------------------------------------------------------------------------
// 연결 서버 설정
// ---------------------------------------------------------------------------------------------

interface NetRec {
  clock: number
  hash: string
  dev: Uint8Array
  m: number
  cfg: NetConfig
  at: number
}

export interface NetConfigState {
  cfg: NetConfig
  /** 정한 사용자와 시각. 아무도 정하지 않았으면 없다 */
  by?: string
  at?: number
}

/** 워크스페이스의 'net' 변경을 접는다: 그 자리에서 관리자였던 사용자가 쓴 것 가운데 (논리 시계, 해시)가 가장 큰 것 */
export class NetConfigView {
  private recs: NetRec[] = []
  private logged = new Set<string>()
  private cache?: NetConfigState
  private readonly doc: string

  constructor(
    private readonly ws: Workspace,
    private readonly log: ModuleLogger,
  ) {
    this.doc = hex(netDoc(ws.id))
  }

  /** 'net' 변경이면 받아 두고 true */
  apply(a: Applied): boolean {
    const c = a.change
    const p = c.payload
    if (p.k !== 'net') return false
    if (hex(c.doc) !== this.doc || c.scope) {
      this.ignore(hex(a.hash), c.dev, c.doc, 'doc')
      return true
    }
    if (this.recs.some((r) => r.hash === hex(a.hash))) return true // 문서를 다시 만들 때 같은 변경이 다시 온다
    const { k: _k, at, ...cfg } = p
    this.recs.push({ clock: c.clock, hash: hex(a.hash), dev: c.dev, m: c.m, cfg, at })
    this.cache = undefined
    return true
  }

  /** 멤버 목록이 바뀌면 다시 접는다(관리자였는지는 그 자리의 기록으로 보지만, 기록이 늦게 올 수 있다) */
  reset(): void {
    this.cache = undefined
  }

  current(): NetConfigState {
    if (this.cache) return this.cache
    const sorted = [...this.recs].sort((a, b) => b.clock - a.clock || (a.hash < b.hash ? 1 : a.hash > b.hash ? -1 : 0))
    for (const r of sorted) {
      const by = this.adminAt(r)
      if (by) return (this.cache = { cfg: r.cfg, by, at: r.at })
      this.ignore(r.hash, r.dev, netDoc(this.ws.id), 'not-admin')
    }
    return (this.cache = { cfg: EMPTY_NET })
  }

  private adminAt(r: NetRec): string | undefined {
    const m = this.ws.members
    if (r.m > m.length) return undefined // 그 자리의 관리 기록을 아직 받지 못했다
    const info = m.device(r.dev, m.stateAt(r.m)) ?? m.device(r.dev)
    return info && m.roleOf(info.userPub, r.m) === 'admin' ? info.user : undefined
  }

  private ignore(hash: string, dev: Uint8Array, doc: Uint8Array, reason: string) {
    if (this.logged.has(hash)) return
    this.logged.add(hash)
    this.log.warn('rtc.event.ignored', { code: 'NET-0024', ws: short(this.ws.id), dev: short(dev), doc: short(doc), reason })
  }
}

// ---------------------------------------------------------------------------------------------
// 연결 맺기
// ---------------------------------------------------------------------------------------------

export interface RtcDeps {
  log: ModuleLogger
  now(): number
  /** 이 기기의 키(시그널에 서명한다) */
  device: { publicKey: Uint8Array; sign(data: Uint8Array): Uint8Array }
  /** 열린 연결을 동기화 관리자에 넘긴다 */
  adopt(link: RtcLink, ws: Workspace, initiator: boolean): void
  /** 그 기기와 열린 연결이 있는가 */
  connected(ws: Workspace, dev: string): boolean
  /** 그 워크스페이스의 열린 연결 수 */
  open(ws: Workspace): number
  /** 그 워크스페이스의 공유 폴더(이 기기의 설정) */
  folderOf(ws: Workspace): string | undefined
  changed(ws: string): void
  /** 시험용: 라이브러리를 바꾸거나 연결 후보를 이 주소로만 모은다 */
  lib?: () => Promise<RtcLib>
  bindAddress?: string
  mailboxPollMs?: number
}

interface PeerState {
  /** 허브의 방에 있는가 */
  onHub: boolean
  /** 공유 폴더에서 마지막으로 'here'를 본 때(이 기기의 시계) */
  hereAt: number
  nextAt: number
  backoff: number
  /** 이 기기가 보낸 제안 */
  offer?: { sid: string; a: RtcAttempt; via: 'hub' | 'folder' }
  /** 받은 제안에 대한 답 */
  answer?: { sid: string; a: RtcAttempt }
  lastError?: ErrorCode
}

/** 참여용 시그널로 맺는 연결(멤버 쪽은 knock을 보낸 표마다, 참여하는 쪽은 멤버마다) */
interface JoinState {
  nextAt: number
  backoff: number
  lastError?: ErrorCode
  /** 멤버가 보낸 제안과 답을 잠글 키 */
  offer?: { sid: string; a: RtcAttempt; r: Uint8Array }
  /** 참여하는 기기의 답 */
  answer?: { sid: string; a: RtcAttempt }
}

interface WsState {
  ws: Workspace
  view: NetConfigView
  room: Uint8Array
  peers: Map<string, PeerState>
  /** 허브 표 → 기기 */
  tags?: Map<string, string>
  tagsAt: number
  hubs: HubClient[]
  /** 허브마다 그 방에 있는 기기 */
  hubPeers: Map<HubClient, Set<string>>
  /** 허브마다 그 방에 있는 모르는 표(참여하는 기기가 knock을 보낼 곳) */
  hubOthers: Map<HubClient, Set<string>>
  /** 참여하는 기기가 표마다 knock을 보낸 때 */
  knocks: Map<string, { nextAt: number; backoff: number }>
  /** 참여용 시그널로 맺는 연결. 멤버 쪽은 표(hex), 참여하는 쪽은 멤버의 기기 키(hex) → 상태 */
  joins: Map<string, JoinState>
  hubKey: string
  mailbox?: { path: string; box: FolderMailbox; busy: boolean; readAt: number; hereAt: number; dirty: boolean; out: { raw: Uint8Array; at: number }[]; error?: ErrorCode }
}

export interface RtcStatus {
  enabled: boolean
  available: boolean | null
  error: ErrorCode | null
  hubs: { state: HubState; error: ErrorCode | null }[]
  /** 지금 보이는 기기(허브나 폴더) */
  present: number
  /** WebRTC로 열린 연결 */
  connected: number
  folder: boolean
}

export class RtcSync {
  private readonly states = new Map<string, WsState>()
  /** 같은 허브(주소와 토큰)는 워크스페이스가 여럿이어도 하나만 연다 */
  private readonly hubPool = new Map<string, { hub: HubClient; users: number }>()
  private readonly seen = new Map<string, number>()
  private readonly rejectLogged = new Map<string, number>()
  private lib?: Promise<RtcLib>
  private libError?: AppError
  private libOk?: boolean
  /** 불러온 라이브러리(끌 때 정리하려고 둔다) */
  private loaded?: RtcLib
  /** 앱을 끄는 중(shutdown 뒤): 새 연결을 만들지 않는다 */
  private down = false
  private readonly me: string
  enabled: boolean

  constructor(
    private readonly d: RtcDeps,
    enabled: boolean,
  ) {
    this.me = hex(d.device.publicKey)
    this.enabled = enabled
  }

  /** 워크스페이스를 연다. 기록을 읽기 전에 불러야 지난 설정도 받는다 */
  add(ws: Workspace): void {
    const st: WsState = { ws, view: new NetConfigView(ws, this.d.log), room: hubRoom(ws.id), peers: new Map(), tagsAt: 0, hubs: [], hubPeers: new Map(), hubOthers: new Map(), knocks: new Map(), joins: new Map(), hubKey: '' }
    this.states.set(ws.hex, st)
    ws.on({
      change: (a) => {
        if (st.view.apply(a) && !a.replay) {
          this.d.log.info('rtc.config.set', { ws: short(ws.id), by: short(a.change.dev) })
          this.d.changed(ws.hex)
        }
      },
      members: () => {
        st.view.reset()
        st.tags = undefined
      },
    })
  }

  remove(id: string): void {
    const st = this.states.get(id)
    if (!st) return
    this.states.delete(id)
    this.drop(st)
  }

  config(id: string): NetConfigState {
    const st = this.states.get(id)
    return st ? st.view.current() : { cfg: EMPTY_NET }
  }

  /** 실제로 쓰는 설정 */
  effective(id: string): NetConfig {
    const st = this.states.get(id)
    return st ? this.cfgOf(st) : EMPTY_NET
  }

  /** 관리자가 정한 설정. 아직 받지 못했으면 참여할 때 받은 시그널 서버(meta.boot) */
  private cfgOf(st: WsState): NetConfig {
    const v = st.view.current()
    const b = st.ws.meta.boot
    if (v.by || !b) return v.cfg
    return { stun: [], turn: [], hub: [{ u: b.u, ...(b.t ? { t: b.t } : {}) }], pub: b.pub }
  }

  /** 그룹 암호로 참여했고 워크스페이스 키가 아직 없는가(참여용 시그널을 쓴다) */
  private joining(st: WsState): boolean {
    return !!st.ws.joinGate() && !st.ws.signalKey()
  }

  setEnabled(on: boolean): void {
    if (this.enabled === on) return
    this.enabled = on
    if (!on) for (const st of this.states.values()) this.drop(st)
    this.d.log.info(on ? 'rtc.started' : 'rtc.stopped', { count: this.states.size })
    for (const id of this.states.keys()) this.d.changed(id)
  }

  status(id: string, rtcSessions: number): RtcStatus {
    const st = this.states.get(id)
    const now = this.d.now()
    let present = 0
    for (const p of st?.peers.values() ?? []) if (p.onHub || now - p.hereAt < HERE_FRESH_MS) present++
    return {
      enabled: this.enabled,
      available: this.libOk ?? null,
      error: this.libError?.code ?? null,
      hubs: (st?.hubs ?? []).map((h) => ({ state: h.state, error: h.lastError?.code ?? null })),
      present,
      connected: rtcSessions,
      folder: !!st?.mailbox,
    }
  }

  /**
   * 앱을 끌 때 부른다. 라이브러리의 close()는 채널의 닫힘 콜백과 연결의 상태 콜백을 풀지 않아서,
   * 그대로 끄면 Node 환경을 정리하는 도중에 객체가 해제되며 프로세스가 abort로 죽는다(napi_release_threadsafe_function).
   * cleanup()이 모든 연결을 닫고 라이브러리의 스레드를 기다린 뒤 콜백을 푼다(동기, 최대 10초).
   * 라이브러리는 프로세스에 하나라서 cleanup()은 같은 프로세스의 다른 연결도 닫는다: 앱을 끌 때만 부른다.
   */
  shutdown(): void {
    this.down = true
    for (const st of this.states.values()) this.drop(st)
    for (const { hub } of this.hubPool.values()) hub.close()
    this.hubPool.clear()
    // 세션은 보내던 것을 마저 보내려고 1초 뒤에 닫는다. 앱을 끌 때는 기다리지 않고 지금 닫는다
    closeAllRtc()
    const lib = this.loaded
    this.loaded = undefined
    if (!lib?.cleanup) return
    try {
      lib.cleanup()
    } catch (e) {
      const err = new AppError('NET-0026', {}, e)
      this.d.log.error('rtc.failed', { code: err.code, cause: describeCause(e) })
    }
  }

  /** 주기 작업(1초마다) */
  tick(now: number): void {
    if (!this.enabled) return
    for (const st of this.states.values()) {
      if (this.joining(st)) {
        this.syncHubs(st)
        this.knock(st, now)
        continue
      }
      const phase = st.ws.phase()
      if (phase !== 'active' && phase !== 'readonly') {
        this.drop(st)
        continue
      }
      this.syncHubs(st)
      this.syncMailbox(st, now)
      for (const [dev, p] of st.peers) {
        const present = p.onHub || now - p.hereAt < HERE_FRESH_MS
        if (!present || p.offer || p.answer || now < p.nextAt || !(this.me < dev)) continue
        if (this.d.connected(st.ws, dev)) {
          p.backoff = BACKOFF_MIN_MS
          continue
        }
        if (!st.ws.members.device(dev)) continue
        this.offer(st, dev, p, now)
      }
    }
    if (this.seen.size > 2000) for (const [k, at] of this.seen) if (now - at > SEEN_KEEP_MS) this.seen.delete(k)
  }

  // ---- 허브 ----

  private syncHubs(st: WsState) {
    const cfg = this.cfgOf(st)
    const key = JSON.stringify(cfg.hub)
    if (key === st.hubKey) return
    this.leaveHubs(st)
    st.hubKey = key
    cfg.hub.forEach((h, i) => {
      if (!parseHub(h.u)) return
      const poolKey = `${h.u}\0${h.t ?? ''}`
      let e = this.hubPool.get(poolKey)
      if (!e) this.hubPool.set(poolKey, (e = { hub: new HubClient(h.u, h.t, i, this.d.log, () => this.d.changed(st.ws.hex)), users: 0 }))
      e.users++
      st.hubs.push(e.hub)
      e.hub.join(st.room, hubTag(st.room, st.ws.devPub), {
        peers: (tags) => this.onHubPeers(st, e!.hub, tags),
        message: (from, d) => this.onHubMessage(st, e!.hub, from, d),
      })
    })
  }

  private leaveHubs(st: WsState) {
    for (const h of st.hubs) {
      h.leave(st.room)
      for (const [k, e] of this.hubPool) {
        if (e.hub !== h || --e.users > 0) continue
        h.close()
        this.hubPool.delete(k)
      }
    }
    st.hubs = []
    st.hubPeers.clear()
    st.hubOthers.clear()
    st.hubKey = ''
    for (const p of st.peers.values()) p.onHub = false
  }

  private tagMap(st: WsState): Map<string, string> {
    if (st.tags) return st.tags
    const m = new Map<string, string>()
    for (const d of st.ws.devices()) if (!d.me) m.set(hex(hubTag(st.room, fromHex(d.dev))), d.dev)
    return (st.tags = m)
  }

  private onHubPeers(st: WsState, hub: HubClient, tags: string[]) {
    const map = this.tagMap(st)
    const mine = hex(hubTag(st.room, st.ws.devPub))
    st.hubPeers.set(hub, new Set(tags.map((t) => map.get(t)).filter((d): d is string => d !== undefined)))
    st.hubOthers.set(hub, new Set(tags.filter((t) => t !== mine && !map.has(t))))
    // 허브가 여럿이면 어느 하나에라도 있으면 있는 것이다
    const here = new Set([...st.hubPeers.values()].flatMap((x) => [...x]))
    for (const [dev, p] of st.peers) p.onHub = here.has(dev)
    for (const dev of here) this.peer(st, dev).onHub = true
    this.d.changed(st.ws.hex)
  }

  // ---- 공유 폴더 우편함 ----

  private syncMailbox(st: WsState, now: number) {
    const path = this.d.folderOf(st.ws)
    if (!path) {
      st.mailbox = undefined
      return
    }
    if (st.mailbox?.path !== path) st.mailbox = { path, box: new FolderMailbox(path, folderDirOf(st.ws.id), folderDevOf(st.ws.devPub)), busy: false, readAt: 0, hereAt: 0, dirty: true, out: [] }
    const mb = st.mailbox
    if (mb.busy) return
    if (now - mb.hereAt >= HERE_EVERY_MS) {
      mb.hereAt = now
      mb.dirty = true
    }
    const write = mb.dirty
    const read = now - mb.readAt >= (this.d.mailboxPollMs ?? MAILBOX_POLL_MS)
    if (!write && !read) return
    mb.busy = true
    const job = async () => {
      if (write) {
        mb.dirty = false
        mb.out = mb.out.filter((o) => now - o.at < SIGNAL_MAX_AGE_MS).slice(-MAX_OUTBOX)
        const here = this.seal(st, 'here', undefined, randomBytes(8))
        await mb.box.put(toCbor([...mb.out.map((o) => o.raw), ...(here ? [here] : [])]))
      }
      if (read) {
        mb.readAt = now
        for (const f of await mb.box.changed()) {
          let list: unknown
          try {
            list = fromCbor(f.bytes)
          } catch {
            this.reject(st, 'folder', new AppError('NET-0022', { reason: 'shape' }))
            continue
          }
          if (!Array.isArray(list)) continue
          for (const raw of list.slice(0, MAX_OUTBOX + 1)) if (raw instanceof Uint8Array) this.receive(st, raw, 'folder')
        }
      }
    }
    job()
      .then(() => {
        if (mb.error) this.d.changed(st.ws.hex)
        mb.error = undefined
      })
      .catch((e) => {
        if (write) mb.dirty = true
        const err = e instanceof AppError ? e : new AppError('NET-0015', { op: 'signal' }, e)
        if (mb.error !== err.code) this.d.log.warn('rtc.failed', { code: err.code, ws: short(st.ws.id), via: 'folder', ...err.context, cause: err.cause === undefined ? undefined : describeCause(err.cause) })
        mb.error = err.code
      })
      .finally(() => (mb.busy = false))
  }

  // ---- 시그널 ----

  private seal(st: WsState, k: SignalKind, to: string | undefined, sid: Uint8Array, sdp?: string): Uint8Array | undefined {
    const key = st.ws.signalKey()
    if (!key) return undefined
    return sealSignal(this.d.device, key.key, key.epoch, { ws: st.ws.id, from: st.ws.devPub, to: to ? fromHex(to) : undefined, sid, k, sdp, at: this.d.now() })
  }

  /** 보낸다. 허브로 보냈으면 'hub', 폴더 우편함에 넣었으면 'folder', 보낼 길이 없으면 undefined */
  private send(st: WsState, to: string, k: SignalKind, sid: string, sdp: string): 'hub' | 'folder' | undefined {
    const raw = this.seal(st, k, to, fromHex(sid), sdp)
    if (!raw) return undefined
    const p = st.peers.get(to)
    if (p?.onHub) {
      const tag = hex(hubTag(st.room, fromHex(to)))
      if (st.hubs.some((h) => h.to(st.room, tag, raw))) return 'hub'
    }
    if (st.mailbox) {
      st.mailbox.out.push({ raw, at: this.d.now() })
      st.mailbox.dirty = true
      return 'folder'
    }
    return undefined
  }

  private reject(st: WsState, via: string, err: AppError) {
    const key = `${st.ws.hex}|${via}|${err.context.reason}`
    const now = this.d.now()
    if (now - (this.rejectLogged.get(key) ?? -Infinity) < REJECT_LOG_MS) return
    this.rejectLogged.set(key, now)
    this.d.log.warn('rtc.signal.rejected', { code: err.code, ws: short(st.ws.id), via, ...err.context })
  }

  /** 허브나 폴더에서 받은 시그널. 시험에서도 부른다 */
  receive(st: WsState, raw: Uint8Array, via: 'hub' | 'folder'): void {
    let sig: Signal
    try {
      const key = st.ws.signalKey(signalEpoch(raw))
      if (!key) throw new AppError('NET-0022', { reason: 'seal' })
      sig = openSignal(raw, key.key, st.ws.id)
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      return this.reject(st, via, e)
    }
    const from = hex(sig.from)
    if (from === this.me) return // 이 기기가 보낸 것(자기 우편함)
    if (sig.to && hex(sig.to) !== this.me) return // 다른 기기 앞으로 온 것(공유 폴더에서는 모두가 모두의 우편함을 읽는다)
    const now = this.d.now()
    const seenKey = `${from}|${hex(sig.sid)}|${sig.k}`
    if (this.seen.has(seenKey)) return
    this.seen.set(seenKey, now)
    if (Math.abs(now - sig.at) > SIGNAL_MAX_AGE_MS) return this.reject(st, via, new AppError('NET-0022', { reason: 'stale' }))
    const info = st.ws.members.device(sig.from)
    const S = st.ws.members.latest()
    if (!info || !S || S.revoked.has(from) || S.removed.has(info.user)) return this.reject(st, via, new AppError('NET-0022', { reason: 'member' }))
    const p = this.peer(st, from)
    if (via === 'folder') p.hereAt = now
    if (sig.k === 'here' || !this.enabled) return
    const sid = hex(sig.sid)
    if (sig.k === 'answer') {
      if (p.offer?.sid === sid) p.offer.a.accept(sig.sdp!)
      return
    }
    // 제안: 하던 답은 버리고 새 제안에 답한다(상대가 다시 시도한 것)
    p.answer?.a.cancel()
    p.answer = undefined
    void this.answer(st, from, p, sid, sig.sdp!, via)
  }

  private peer(st: WsState, dev: string): PeerState {
    let p = st.peers.get(dev)
    if (!p) st.peers.set(dev, (p = { onHub: false, hereAt: -Infinity, nextAt: 0, backoff: BACKOFF_MIN_MS }))
    return p
  }

  private loadLib(): Promise<RtcLib> {
    this.lib ??= (this.d.lib ?? loadRtc)().then(
      (lib) => {
        this.libOk = true
        this.loaded = lib
        return lib
      },
      (e) => {
        const err = e instanceof AppError ? e : new AppError('NET-0019', {}, e)
        this.libOk = false
        this.libError = err
        this.d.log.error('rtc.failed', { code: err.code, ...err.context, cause: err.cause === undefined ? undefined : describeCause(err.cause) })
        for (const id of this.states.keys()) this.d.changed(id)
        throw err
      },
    )
    return this.lib
  }

  private options(st: WsState, dev: string, timeoutMs: number) {
    return { ice: iceServers(this.cfgOf(st)), via: 'rtc', remote: `rtc:${dev.slice(0, 16)}`, timeoutMs, bindAddress: this.d.bindAddress, stopped: () => this.down }
  }

  private offer(st: WsState, dev: string, p: PeerState, now: number) {
    p.nextAt = now + p.backoff
    p.backoff = Math.min(p.backoff * 2, BACKOFF_MAX_MS)
    const via: 'hub' | 'folder' = p.onHub && st.hubs.some((h) => h.state === 'open') ? 'hub' : 'folder'
    if (via === 'folder' && !st.mailbox) return
    const sid = randomBytes(8).toString('hex')
    const started = this.loadLib().then((lib) => offerRtc(lib, this.options(st, dev, via === 'hub' ? HUB_TIMEOUT_MS : FOLDER_TIMEOUT_MS)))
    started.then(
      (a) => {
        if (!this.enabled || this.states.get(st.ws.hex) !== st) return a.cancel()
        p.offer = { sid, a, via }
        a.sdp.then((sdp) => {
          const sent = this.send(st, dev, 'offer', sid, sdp)
          if (!sent) a.cancel()
          else this.d.log.debug('rtc.offered', { ws: short(st.ws.id), peer: dev.slice(0, 8), via: sent })
        }, () => {})
        this.follow(st, dev, p, a, true, () => {
          if (p.offer?.a === a) p.offer = undefined
        })
      },
      () => {},
    )
  }

  private async answer(st: WsState, dev: string, p: PeerState, sid: string, sdp: string, via: 'hub' | 'folder') {
    let lib: RtcLib
    try {
      lib = await this.loadLib()
    } catch {
      return // 원인은 loadLib이 기록했다
    }
    if (!this.enabled || this.states.get(st.ws.hex) !== st) return
    const a = answerRtc(lib, this.options(st, dev, via === 'hub' ? HUB_TIMEOUT_MS : FOLDER_TIMEOUT_MS), sdp)
    p.answer = { sid, a }
    a.sdp.then((local) => {
      const sent = this.send(st, dev, 'answer', sid, local)
      if (!sent) a.cancel()
      else this.d.log.debug('rtc.answered', { ws: short(st.ws.id), peer: dev.slice(0, 8), via: sent })
    }, () => {})
    this.follow(st, dev, p, a, false, () => {
      if (p.answer?.a === a) p.answer = undefined
    })
  }

  private follow(st: WsState, dev: string, p: Pick<PeerState, 'backoff' | 'lastError'>, a: RtcAttempt, initiator: boolean, done: () => void) {
    a.link.then(
      (link) => {
        done()
        p.backoff = BACKOFF_MIN_MS
        p.lastError = undefined
        if (!this.enabled || this.states.get(st.ws.hex) !== st) return link.close()
        this.d.adopt(link, st.ws, initiator)
      },
      (e) => {
        done()
        const err = e instanceof AppError ? e : new AppError('NET-0020', { reason: 'error' }, e)
        if (p.lastError !== err.code) this.d.changed(st.ws.hex)
        p.lastError = err.code
        const relay = this.cfgOf(st).turn.length > 0
        this.d.log.info('rtc.failed', { code: err.code, ws: short(st.ws.id), peer: dev.slice(0, 8), initiator, relay, ...err.context, cause: err.cause === undefined ? undefined : describeCause(err.cause) })
      },
    )
  }

  private drop(st: WsState) {
    this.leaveHubs(st)
    for (const p of [...st.peers.values(), ...st.joins.values()]) {
      p.offer?.a.cancel()
      p.answer?.a.cancel()
      p.offer = p.answer = undefined
    }
  }

  // ---- 참여용 시그널(format/joinsig.ts) ----

  private onHubMessage(st: WsState, hub: HubClient, from: string, d: Uint8Array) {
    let kind
    try {
      kind = joinKind(d)
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      return this.reject(st, 'hub', e)
    }
    if (!kind) return this.receive(st, d, 'hub')
    if (!this.enabled) return
    try {
      if (kind === 'knock') this.onKnock(st, hub, from, d)
      else if (kind === 'offer') this.onJoinOffer(st, hub, from, d)
      else this.onJoinAnswer(st, from, d)
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      this.reject(st, `hub-${kind}`, e)
    }
  }

  /** 참여하는 기기: 방의 모르는 표마다 knock을 보낸다. 어느 기기와든 연결이 열려 있으면 기다린다 */
  private knock(st: WsState, now: number) {
    const gate = st.ws.joinGate()
    if (!gate || this.d.open(st.ws) > 0) return
    for (const hub of st.hubs) {
      if (hub.state !== 'open') continue
      for (const tag of st.hubOthers.get(hub) ?? []) {
        let k = st.knocks.get(tag)
        if (!k) st.knocks.set(tag, (k = { nextAt: 0, backoff: BACKOFF_MIN_MS }))
        if (now < k.nextAt) continue
        k.nextAt = now + k.backoff
        k.backoff = Math.min(k.backoff * 2, BACKOFF_MAX_MS)
        const raw = makeKnock({ g: gate.g, sid: randomBytes(8) })
        if (hub.to(st.room, tag, raw)) this.d.log.debug('rtc.join.knocked', { ws: short(st.ws.id), peer: tag.slice(0, 8) })
      }
    }
  }

  /** 멤버: knock을 받으면 그 표 앞으로, 그룹 암호의 키로 잠근 제안을 보낸다. 표마다 늘려 가며 기다린다 */
  private onKnock(st: WsState, hub: HubClient, fromTag: string, d: Uint8Array) {
    const phase = st.ws.phase()
    const adm = st.ws.members.latest()?.admission
    if ((phase !== 'active' && phase !== 'readonly') || !adm?.x || !st.ws.signalKey()) return // 이 기기가 아직 제안할 수 없다
    const k = readKnock(d)
    const now = this.d.now()
    if (!eq(k.g, gateIdOf(adm.pub))) throw new AppError('NET-0022', { reason: 'gate' }) // 예전 그룹 암호로 참여한 기기
    if (this.tagMap(st).has(fromTag)) return // 아는 기기(멤버끼리는 보통 시그널을 쓴다)
    let j = st.joins.get(fromTag)
    if (j?.offer || (j && now < j.nextAt)) return
    if ([...st.joins.values()].filter((x) => x.offer).length >= MAX_JOIN_TRIES) return
    if (!j) st.joins.set(fromTag, (j = { nextAt: 0, backoff: BACKOFF_MIN_MS }))
    const js = j
    js.nextAt = now + js.backoff
    js.backoff = Math.min(js.backoff * 2, BACKOFF_MAX_MS)
    const sid = randomBytes(8)
    const r = new Uint8Array(randomBytes(32))
    const x = adm.x
    const tag = fromHex(fromTag)
    this.loadLib()
      .then((lib) => offerRtc(lib, this.options(st, `tag${fromTag}`, HUB_TIMEOUT_MS)))
      .then(
        (a) => {
          if (!this.enabled || this.states.get(st.ws.hex) !== st) return a.cancel()
          js.offer = { sid: hex(sid), a, r }
          a.sdp.then((sdp) => {
            const raw = sealJoinOffer(this.d.device, x, { ws: st.ws.id, from: st.ws.devPub, tag, sid, sdp, r, at: this.d.now() })
            if (!hub.to(st.room, fromTag, raw)) a.cancel()
            else this.d.log.debug('rtc.join.offered', { ws: short(st.ws.id), peer: fromTag.slice(0, 8) })
          }, () => {})
          this.follow(st, `tag${fromTag}`, js, a, true, () => {
            if (js.offer?.a === a) js.offer = undefined
          })
        },
        () => {}, // 라이브러리를 불러오지 못한 것은 loadLib이 기록했다
      )
  }

  /** 참여하는 기기: 멤버의 제안을 그룹 암호에서 만든 키로 열고 답한다 */
  private onJoinOffer(st: WsState, hub: HubClient, fromTag: string, d: Uint8Array) {
    const gate = st.ws.joinGate()
    if (!gate || !this.joining(st)) return
    const o = openJoinOffer(d, gate.box, st.ws.id)
    const dev = hex(o.from)
    const now = this.d.now()
    if (!eq(o.tag, hubTag(st.room, st.ws.devPub))) throw new AppError('NET-0022', { reason: 'to' })
    if (hex(hubTag(st.room, o.from)) !== fromTag) throw new AppError('NET-0022', { reason: 'tag' })
    if (Math.abs(now - o.at) > SIGNAL_MAX_AGE_MS) throw new AppError('NET-0022', { reason: 'stale' })
    const seenKey = `${dev}|${hex(o.sid)}|join-offer`
    if (this.seen.has(seenKey)) return
    this.seen.set(seenKey, now)
    let j = st.joins.get(dev)
    if (!j) st.joins.set(dev, (j = { nextAt: 0, backoff: BACKOFF_MIN_MS }))
    const js = j
    js.answer?.a.cancel()
    js.answer = undefined
    const sid = hex(o.sid)
    void this.loadLib().then(
      (lib) => {
        if (!this.enabled || this.states.get(st.ws.hex) !== st) return
        const a = answerRtc(lib, this.options(st, dev, HUB_TIMEOUT_MS), o.sdp)
        js.answer = { sid, a }
        a.sdp.then((local) => {
          const raw = sealJoinAnswer(this.d.device, o.r, { ws: st.ws.id, from: st.ws.devPub, to: o.from, sid: o.sid, sdp: local, at: this.d.now() })
          if (!hub.to(st.room, fromTag, raw)) a.cancel()
          else this.d.log.debug('rtc.join.answered', { ws: short(st.ws.id), peer: dev.slice(0, 8) })
        }, () => {})
        this.follow(st, dev, js, a, false, () => {
          if (js.answer?.a === a) js.answer = undefined
        })
      },
      () => {},
    )
  }

  /** 멤버: 참여하는 기기의 답. 답을 보낸 기기의 표가 knock을 보낸 표여야 한다 */
  private onJoinAnswer(st: WsState, fromTag: string, d: Uint8Array) {
    const sid = hex(joinAnswerSid(d))
    const j = st.joins.get(fromTag)
    if (!j?.offer || j.offer.sid !== sid) return
    const a = openJoinAnswer(d, j.offer.r, st.ws.id)
    if (hex(a.to) !== this.me) throw new AppError('NET-0022', { reason: 'to' })
    if (hex(hubTag(st.room, a.from)) !== fromTag) throw new AppError('NET-0022', { reason: 'tag' })
    const S = st.ws.members.latest()
    const info = st.ws.members.device(a.from)
    if (S?.revoked.has(hex(a.from)) || (info && S?.removed.has(info.user))) throw new AppError('NET-0022', { reason: 'member' })
    if (Math.abs(this.d.now() - a.at) > SIGNAL_MAX_AGE_MS) throw new AppError('NET-0022', { reason: 'stale' })
    j.offer.a.accept(a.sdp)
  }
}
