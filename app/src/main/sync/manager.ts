// 동기화 관리자: 이 기기의 워크스페이스들을 열고, 피어와의 연결(세션)을 만들고 유지한다.
//
// 연결할 곳은 워크스페이스마다 따로 둔다: 사용자가 넣은 주소 목록(list)과 LAN 탐색으로 찾은 주소(lan).
// 어느 쪽이든 직접 연결(Transport)이고, 그 위의 교환은 같다(session.ts).
// WebRTC(rtc.ts)는 직접 연결이 닿지 않는 기기와 STUN·TURN·시그널 서버를 거쳐 연결을 맺고, 열린 연결을 여기로 넘긴다(adoptRtc).
// 공유 폴더(folder.ts)는 연결이 아니다: 워크스페이스마다 폴더 하나를 정해 두면 주기적으로 읽고 쓴다. 직접 연결과 함께 켤 수 있다.
// 다른 모듈(채팅)은 attach로 워크스페이스의 변경을 듣고, 쓸 때는 Workspace.write를 부른다.

import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { AppError, type ErrorCode } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import { hex, sha256, short, type ScryptParams } from '../format/crypto'
import { parseInvite } from '../format/invite'
import type { LanDiscovery } from '../net/lan'
import type { NetLink, Transport } from '../net/tls'
import { probeFolder } from '../net/folder'
import { Session, type Range, type SessionHost } from './session'
import { BlobFetcher, type BlobPeer } from './blobs'
import { FOLDER_FROM, FolderSync, type FolderStatus } from './folder'
import { LocalBox } from './local'
import { Workspace, docKey, type LocalDevice, type Me, type WorkspaceDeps } from './workspace'
import { Beacons } from './beacons'
import { RtcSync, netDoc, type NetConfigState, type RtcStatus } from './rtc'
import { checkNet, type NetConfig } from '../format/netconf'
import { compact } from '../format/wire'
import type { RtcLib, RtcLink } from '../net/rtc'

const TICK_MS = 1000
const BACKOFF_MIN_MS = 2000
const BACKOFF_MAX_MS = 60_000
const REFUSED_WAIT_MS = 60_000
const RESYNC_MS = 120_000
const ANNOUNCE_MS = 5000
/** 보관 기간이 지난 낱개 변경을 지우는 주기 */
const PURGE_MS = 6 * 3600 * 1000
const LAN_FORGET_MS = 90_000
/** 나가기를 요청한 뒤 관리자가 이만큼 내보내지 않으면 그래도 이 기기의 데이터를 지운다 */
export const LEAVE_GIVE_UP_MS = 7 * 24 * 3600_000
const MAX_PEERS = 32
/** 한 주소에서 이만큼 인사에 실패하면 잠시 막는다 */
const FAIL_LIMIT = 8
const FAIL_WINDOW_MS = 60_000
const BLOCK_MS = 60_000
/** 인사 단계의 실패 가운데 상대의 잘못인 것 */
const HOSTILE = new Set<ErrorCode>(['NET-0003', 'NET-0004', 'NET-0005', 'NET-0006', 'NET-0007', 'NET-0008', 'SYNC-0302'])

interface Target {
  addr: string
  host: string
  port: number
  via: 'list' | 'lan'
  nextAt: number
  backoff: number
  /** 이 주소에서 만난 기기 */
  dev?: string
  /** 이 기기 자신의 주소였다 */
  self?: boolean
  lastSeen: number
  lastError?: ErrorCode
}

export interface SyncDeps {
  /** workspaces 폴더 */
  root: string
  device: LocalDevice
  /** 이 기기의 사용자(복구 키로 묶인 상태일 때만) */
  me(): Me | undefined
  log: ModuleLogger
  transport: Transport
  lan?: LanDiscovery
  versions: { protocol: Range; format: Range }
  /** 워크스페이스 목록이나 연결 상태가 바뀌었다(워크스페이스 ID) */
  changed?(ws: string): void
  now?: () => number
  /** 가입 키를 만드는 조건. 시험에서만 가볍게 바꾼다 */
  scrypt?: ScryptParams
  /** 주기 작업을 스스로 돌리는가(기본). 시험에서는 끄고 tick을 직접 부른다 */
  autoTick?: boolean
  /** 낱개 변경이 이만큼 쌓인 노트 본문을 스냅샷으로 압축한다(0이면 하지 않는다). 시험에서만 바꾼다 */
  snapEvery?: number
  /** 스냅샷에 담긴 낱개 변경을 보관하는 기간(ms). 시험에서만 바꾼다 */
  rawRetentionMs?: number
  /** 공유 폴더를 읽는 주기(ms). 시험에서만 바꾼다 */
  folderPollMs?: number
  /** 컴퓨터를 쓰지 않은 시간(초). 접속 중 알림의 자리 비움에 쓴다 */
  idleSeconds?(): number
  /** 이 기기의 사용자가 회의 중이고 그것을 멤버에게 알리기로 했는가 */
  meeting?(): boolean
  /** 접속 중(channel 없음)이나 그 채널의 입력 중이 바뀌었다 */
  presenceChanged?(ws: string, channel?: string): void
  /** WebRTC. 없으면 쓰지 않는다(연결 서버 설정은 그래도 받아 둔다). enabled는 이 기기의 설정(나중에 setRtc로 바꾼다) */
  rtc?: { enabled: boolean; lib?: () => Promise<RtcLib>; bindAddress?: string; mailboxPollMs?: number }
}

export interface PeerRow {
  addr: string
  via: 'list' | 'lan' | 'in' | 'rtc'
  state: 'connected' | 'waiting' | 'self'
  peer?: string
  lastError?: ErrorCode
}

/** 호스트:포트를 읽는다. 모양이 틀리면 NET-0011 */
export function parseAddr(input: string): { addr: string; host: string; port: number } {
  const m = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?):(\d{1,5})$/.exec(input.trim())
  const port = m ? Number(m[3]) : 0
  if (!m || port < 1 || port > 65535) throw new AppError('NET-0011', { length: Math.min(input.length, 999) })
  const host = m[1].replace(/^\[|\]$/g, '').toLowerCase()
  return { addr: `${m[1].toLowerCase()}:${port}`, host, port }
}

/** 주소를 로그에 넣을 때 쓰는 값 */
const addrId = (addr: string) => hex(sha256(new TextEncoder().encode(addr))).slice(0, 8)

export class SyncManager implements SessionHost {
  readonly workspaces = new Map<string, Workspace>()
  readonly device: LocalDevice
  readonly versions: { protocol: Range; format: Range }
  readonly log: ModuleLogger
  private readonly sessions = new Set<Session>()
  private readonly targets = new Map<string, Map<string, Target>>()
  private readonly ofSession = new WeakMap<Session, Target>()
  private readonly dialing = new Set<string>()
  private readonly fails = new Map<string, { count: number; since: number; until: number }>()
  private readonly attachers: ((ws: Workspace) => void)[] = []
  private readonly forgetters: ((id: string) => void)[] = []
  /** 공유 폴더를 정해 둔 워크스페이스의 폴더 전송 */
  private readonly folders = new Map<string, FolderSync>()
  private timer?: ReturnType<typeof setInterval>
  private started = false
  private stopped = false
  private lastResync = 0
  private lastAnnounce = 0
  private lastPurge = 0
  /** WebRTC 연결과 연결 서버 설정 */
  readonly rtc: RtcSync
  /** 입력 중·접속 중 알림 */
  readonly beacons: Beacons
  /** 받는 포트. 열지 못했으면 없다 */
  port?: number
  listenError?: ErrorCode

  constructor(private readonly d: SyncDeps) {
    this.device = d.device
    this.versions = d.versions
    this.log = d.log
    this.beacons = new Beacons({
      device: d.device,
      log: d.log,
      now: () => this.now(),
      sessions: (ws) => [...this.sessions].filter((s) => s.ws === ws && s.state === 'open'),
      idleSeconds: d.idleSeconds,
      meeting: d.meeting,
      changed: (ws, channel) => d.presenceChanged?.(ws, channel),
    })
    this.rtc = new RtcSync(
        {
          log: d.log,
          now: () => this.now(),
          device: d.device,
          adopt: (link, ws, initiator) => this.adoptRtc(link, ws, initiator),
          connected: (ws, dev) => [...this.sessions].some((s) => s.ws === ws && s.state === 'open' && s.peerHex === dev),
          open: (ws) => [...this.sessions].filter((s) => s.ws === ws && s.state === 'open').length,
          folderOf: (ws) => (this.folders.has(ws.hex) ? ws.meta.folder : undefined),
          changed: (id) => this.changed(id),
          lib: d.rtc?.lib,
          bindAddress: d.rtc?.bindAddress,
          mailboxPollMs: d.rtc?.mailboxPollMs,
        },
        d.rtc?.enabled ?? false,
      )
  }

  now(): number {
    return (this.d.now ?? Date.now)()
  }

  /** 워크스페이스가 열릴 때마다(기록을 읽기 전에) 불린다. init 전에 등록한다 */
  attach(fn: (ws: Workspace) => void): void {
    this.attachers.push(fn)
  }

  /** 이 기기에서 워크스페이스를 지울 때(나간 뒤) 불린다. 그 워크스페이스에 붙인 것을 떼는 데 쓴다 */
  onForget(fn: (id: string) => void): void {
    this.forgetters.push(fn)
  }

  /**
   * 이 기기의 사용자가 워크스페이스를 나간다. 관리자 기기에 요청했으면 화면에서 숨겨 두고(pending),
   * 관리자 기기가 내보내면(또는 LEAVE_GIVE_UP_MS가 지나면) 이 기기의 데이터를 지운다. 요청할 것이 없으면 바로 지운다(left)
   */
  async leave(id: string): Promise<'left' | 'pending'> {
    const ws = this.get(id)
    if (ws.leave() === 'alone') {
      await this.forget(id)
      return 'left'
    }
    ws.meta.leaving = this.now()
    ws.saveMeta()
    this.changed(id)
    return 'pending'
  }

  /** 이 기기에서 워크스페이스를 지운다: 연결을 닫고 그 폴더(기록, 첨부, 설정)를 지운다. 공유 폴더에 써 둔 파일은 그대로 둔다 */
  async forget(id: string): Promise<void> {
    const ws = this.get(id)
    ws.gone = true
    this.workspaces.delete(id)
    this.targets.delete(id)
    const f = this.folders.get(id)
    this.folders.delete(id)
    if (f) await f.stop()
    for (const s of [...this.sessions]) if (s.ws === ws) s.close()
    this.rtc.remove(id)
    for (const fn of this.forgetters) fn(id)
    try {
      rmSync(join(this.d.root, id), { recursive: true, force: true, maxRetries: 3 })
    } catch (e) {
      // 다음에 켤 때 다시 열리지 않게 남은 것이 있어도 기록만 한다(설정 파일이 없으면 열지 않는다)
      this.log.warn('sync.store.failed', { code: 'STORE-0004', file: 'workspace', cause: describeCause(e) })
    }
    this.log.info('ws.left', { ws: short(ws.id) })
    this.changed(id)
  }

  private wsDeps(): WorkspaceDeps {
    return {
      root: this.d.root,
      device: this.d.device,
      log: this.d.log,
      now: this.d.now,
      scrypt: this.d.scrypt,
      snapEvery: this.d.snapEvery,
      rawRetentionMs: this.d.rawRetentionMs,
      attach: (ws) => {
        this.watch(ws)
        this.rtc.add(ws)
        for (const fn of this.attachers) fn(ws)
      },
    }
  }

  /** 보관된 워크스페이스를 모두 연다 */
  init(): void {
    let names: string[] = []
    try {
      names = readdirSync(this.d.root).filter((f) => /^[0-9a-f]{32}$/.test(f))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.log.error('sync.store.failed', { code: 'STORE-0004', file: 'root', cause: describeCause(e) })
        return
      }
    }
    for (const id of names) {
      try {
        this.add(Workspace.open(this.wsDeps(), id))
      } catch (e) {
        // 하나를 열지 못해도 나머지는 연다. 원인은 여는 쪽이 이미 기록했다
        if (!(e instanceof AppError)) this.log.error('sync.store.failed', { code: 'STORE-0004', file: 'workspace', cause: describeCause(e) })
      }
    }
    if (this.workspaces.size) this.start()
  }

  private add(ws: Workspace) {
    this.workspaces.set(ws.hex, ws)
    const map = new Map<string, Target>()
    this.targets.set(ws.hex, map)
    for (const a of ws.meta.peers) {
      try {
        this.target(map, parseAddr(a), 'list')
      } catch (e) {
        if (!(e instanceof AppError)) throw e // 손으로 고친 설정의 틀린 주소는 건너뛴다
      }
    }
    if (ws.meta.folder) this.openFolder(ws, ws.meta.folder)
  }

  // ---------------------------------------------------------------------------------------------
  // 공유 폴더
  // ---------------------------------------------------------------------------------------------

  private openFolder(ws: Workspace, path: string): FolderSync {
    const f = new FolderSync(ws, path, {
      log: this.log,
      now: () => this.now(),
      box: new LocalBox(this.d.device.storageKey),
      stateDir: join(this.d.root, ws.hex),
      blobData: (peer, id, hash, offset, data) => this.fetcher.onData(peer, id, hash, offset, data),
      changed: () => this.changed(ws.hex),
      pollMs: this.d.folderPollMs,
    })
    this.folders.set(ws.hex, f)
    return f
  }

  /**
   * 워크스페이스가 쓸 공유 폴더를 정한다. 쓸 수 없는 폴더면 NET-0013.
   * 경로는 이 기기의 설정에만 두고 다른 기기와 나누지 않는다(기기마다 붙는 자리가 다르다).
   */
  async setFolder(id: string, path: string): Promise<void> {
    const ws = this.get(id)
    try {
      await probeFolder(path)
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('NET-0013', { op: 'probe' }, e)
      this.log.warn('folder.failed', { code: err.code, ws: short(ws.id), ...err.context, cause: err.cause === undefined ? undefined : describeCause(err.cause) })
      throw err
    }
    const old = this.folders.get(id)
    if (old) {
      this.folders.delete(id)
      await old.stop()
      old.forget() // 다른 폴더에서 읽은 자리는 새 폴더에 맞지 않는다
    }
    ws.meta.folder = path
    ws.saveMeta()
    this.openFolder(ws, path)
    this.log.info('folder.set', { ws: short(ws.id) })
    this.start()
    this.changed(id)
  }

  /** 공유 폴더를 뗀다. 폴더에 써 둔 파일은 그대로 둔다 */
  async clearFolder(id: string): Promise<void> {
    const ws = this.get(id)
    const old = this.folders.get(id)
    this.folders.delete(id)
    if (old) {
      await old.stop()
      old.forget()
    }
    if (ws.meta.folder === undefined) return
    ws.meta.folder = undefined
    ws.saveMeta()
    this.log.info('folder.cleared', { ws: short(ws.id) })
    this.changed(id)
  }

  /** 화면의 설정용(경로가 들어 있다) */
  folder(id: string): ({ path: string } & FolderStatus) | null {
    const ws = this.get(id)
    const f = this.folders.get(id)
    return f && ws.meta.folder ? { path: ws.meta.folder, ...f.status() } : null
  }

  /** 공유 폴더를 지금 한 번 읽고 쓴다. 시험에서 직접 부른다 */
  async syncFolder(id: string): Promise<void> {
    await this.folders.get(id)?.sync()
  }

  private target(map: Map<string, Target>, a: { addr: string; host: string; port: number }, via: 'list' | 'lan'): Target {
    let t = map.get(a.addr)
    if (!t) map.set(a.addr, (t = { ...a, via, nextAt: 0, backoff: BACKOFF_MIN_MS, lastSeen: this.now() }))
    else if (via === 'list') t.via = 'list'
    t.lastSeen = this.now()
    return t
  }

  get(id: string): Workspace {
    const ws = this.workspaces.get(id)
    if (!ws) throw new AppError('SYNC-0401', { ws: String(id).slice(0, 8) })
    return ws
  }

  private me(): Me {
    const me = this.d.me()
    if (!me) throw new AppError('SYNC-0402', {})
    return me
  }

  create(o: { name: string; userName: string; password: string }): Workspace {
    const ws = Workspace.create(this.wsDeps(), this.me(), { ...o, params: this.d.scrypt })
    this.add(ws)
    this.start()
    this.changed(ws.hex)
    return ws
  }

  join(o: { invite: string; password: string; userName: string; peer?: string; hub?: string }): Workspace {
    const me = this.me()
    const inv = parseInvite(o.invite)
    if (this.workspaces.has(hex(inv.ws))) throw new AppError('SYNC-0404', { ws: short(inv.ws) })
    const peer = o.peer ? parseAddr(o.peer) : undefined
    const ws = Workspace.join(this.wsDeps(), me, o)
    if (peer) {
      ws.meta.peers.push(peer.addr)
      ws.saveMeta()
    }
    this.add(ws)
    this.start()
    this.changed(ws.hex)
    return ws
  }

  /** 가입이 거절된 워크스페이스에 암호를 다시 넣는다 */
  rejoin(id: string, password: string): void {
    const ws = this.get(id)
    ws.rejoin(this.me(), password)
    this.folders.get(id)?.rescan()
    for (const t of this.targets.get(id)?.values() ?? []) {
      t.nextAt = 0
      t.backoff = BACKOFF_MIN_MS
    }
  }

  addPeer(id: string, input: string): void {
    const ws = this.get(id)
    const a = parseAddr(input)
    if (!ws.meta.peers.includes(a.addr)) {
      if (ws.meta.peers.length >= MAX_PEERS) ws.meta.peers.shift()
      ws.meta.peers.push(a.addr)
      ws.saveMeta()
    }
    const t = this.target(this.targets.get(id)!, a, 'list')
    t.nextAt = 0
    t.self = false
    this.changed(id)
  }

  removePeer(id: string, input: string): void {
    const ws = this.get(id)
    const a = parseAddr(input)
    ws.meta.peers = ws.meta.peers.filter((p) => p !== a.addr)
    ws.saveMeta()
    this.targets.get(id)?.delete(a.addr)
    this.changed(id)
  }

  // ---------------------------------------------------------------------------------------------
  // 연결
  // ---------------------------------------------------------------------------------------------

  /** 받는 포트를 열고 주기 작업을 시작한다. 워크스페이스가 하나라도 있을 때만 */
  private start(): void {
    if (this.started || this.stopped) return
    this.started = true
    this.d.transport
      .listen((link) => this.onInbound(link))
      .then(
        (port) => {
          if (this.stopped) return
          this.port = port
          this.log.info('sync.started', { port, count: this.workspaces.size })
          this.d.lan?.start(port, {
            workspaces: () => [...this.workspaces.values()].map((w) => w.id),
            found: (ws, host, p) => this.found(ws, host, p),
          })
        },
        (e) => {
          // 받지 못해도 거는 연결은 된다. 원인은 전송 계층이 기록했다
          this.listenError = e instanceof AppError ? e.code : 'NET-0001'
        },
      )
      .finally(() => {
        for (const id of this.workspaces.keys()) this.changed(id)
      })
    if (this.d.autoTick === false) return
    this.timer = setInterval(() => this.tick(), TICK_MS)
    this.timer.unref?.()
  }

  private found(wsId: Uint8Array, host: string, port: number) {
    const map = this.targets.get(hex(wsId))
    if (!map || port === this.port && (host === '127.0.0.1' || host === '::1')) return
    try {
      this.target(map, parseAddr(`${host.includes(':') ? `[${host}]` : host}:${port}`), 'lan')
    } catch (e) {
      if (!(e instanceof AppError)) throw e
    }
  }

  /** 주기 작업. 시험에서는 직접 부른다 */
  tick(now = this.now()): void {
    for (const s of [...this.sessions]) s.tick(now)
    this.fetcher.tick(now)
    for (const f of this.folders.values()) f.tick(now)
    this.rtc.tick(now)
    this.beacons.tick(this.workspaces.values(), now)
    // 나가기를 요청한 워크스페이스: 관리자 기기가 내보냈거나 오래되었으면 이 기기에서 지운다
    for (const ws of [...this.workspaces.values()])
      if (ws.meta.leaving !== undefined && (ws.phase() === 'revoked' || now - ws.meta.leaving > LEAVE_GIVE_UP_MS)) void this.forget(ws.hex)
    for (const [id, map] of this.targets) {
      const ws = this.workspaces.get(id)
      if (!ws) continue
      for (const t of [...map.values()]) {
        if (t.via === 'lan' && now - t.lastSeen > LAN_FORGET_MS && !this.sessionOn(ws, t)) {
          map.delete(t.addr)
          continue
        }
        if (!t.self && now >= t.nextAt) this.dial(ws, t, now)
      }
    }
    if (now - this.lastResync > RESYNC_MS) {
      this.lastResync = now
      for (const s of this.sessions) s.resync()
    }
    if (now - this.lastPurge > PURGE_MS) {
      this.lastPurge = now
      for (const ws of this.workspaces.values()) ws.purgeOld()
    }
    if (now - this.lastAnnounce > ANNOUNCE_MS) {
      this.lastAnnounce = now
      this.d.lan?.announce()
    }
  }

  private sessionOn(ws: Workspace, t: Target): Session | undefined {
    for (const s of this.sessions) if (s.ws === ws && s.state !== 'closed' && (this.ofSession.get(s) === t || (t.dev !== undefined && s.peerHex === t.dev))) return s
    return undefined
  }

  private dial(ws: Workspace, t: Target, now: number) {
    const key = `${ws.hex}|${t.addr}`
    if (this.dialing.has(key) || this.sessionOn(ws, t)) return
    t.nextAt = now + t.backoff
    t.backoff = Math.min(t.backoff * 2, BACKOFF_MAX_MS)
    this.dialing.add(key)
    this.d.transport
      .dial(t.host, t.port, t.via)
      .then(
        (link) => {
          if (this.stopped) return link.close()
          const s = new Session(link, this, ws)
          this.ofSession.set(s, t)
          this.sessions.add(s)
          s.start()
        },
        (e) => {
          const err = e instanceof AppError ? e : new AppError('NET-0002', { via: t.via }, e)
          if (t.lastError !== err.code) this.changed(ws.hex)
          t.lastError = err.code
          this.log.debug('peer.dial.failed', { code: err.code, ws: short(ws.id), via: t.via, addr: addrId(t.addr), cause: err.cause === undefined ? undefined : describeCause(err.cause) })
        },
      )
      .finally(() => this.dialing.delete(key))
  }

  private onInbound(link: NetLink) {
    if (this.stopped) return link.close()
    const now = this.now()
    const f = this.fails.get(link.remote)
    if (f && now < f.until) return link.close()
    this.sessions.add(new Session(link, this))
  }

  /** WebRTC로 열린 연결. 건 쪽은 워크스페이스를 알고 인사를 먼저 보내고, 받은 쪽은 받은 연결처럼 인사를 기다린다 */
  private adoptRtc(link: RtcLink, ws: Workspace, initiator: boolean) {
    if (this.stopped) return link.close()
    if (!initiator) return this.onInbound(link)
    const s = new Session(link, this, ws)
    this.sessions.add(s)
    s.start()
  }

  /** 이 기기에서 WebRTC를 켜고 끈다(앱 설정) */
  setRtc(on: boolean): void {
    this.rtc.setEnabled(on)
    if (!on) for (const s of [...this.sessions]) if (s.link.via === 'rtc') s.close()
  }

  /** 다른 기기에 알려 줄 초대 코드. 지금 쓰는 첫 시그널 서버를 함께 싣는다 */
  invite(id: string): string | undefined {
    const ws = this.get(id)
    const cfg = this.rtc.effective(id)
    const h = cfg.hub[0]
    return ws.invite(h && { u: h.u, t: h.t, pub: cfg.pub })
  }

  /** 워크스페이스의 연결 서버 설정 */
  netConfig(id: string): NetConfigState {
    this.get(id)
    return this.rtc.config(id)
  }

  /**
   * 워크스페이스의 연결 서버를 바꾼다. 워크스페이스 관리자만(NET-0023). 주소의 모양이 틀리면 NET-0025.
   * 비밀번호와 토큰을 비운 항목은 같은 주소(와 사용자 이름)의 지금 값을 그대로 쓴다.
   */
  setNetConfig(id: string, input: NetConfig, op?: string): NetConfigState {
    const ws = this.get(id)
    if (ws.self()?.role !== 'admin') throw new AppError('NET-0023', { ws: short(ws.id) })
    const old = this.netConfig(id).cfg
    const clean = (v?: string) => (v === undefined || v === '' ? undefined : v)
    const cfg: NetConfig = {
      stun: input.stun.map((u) => u.trim()).filter(Boolean),
      turn: input.turn
        .map((t) => ({ u: t.u.trim(), n: clean(t.n?.trim()), p: clean(t.p) }))
        .filter((t) => t.u)
        .map((t) => ({ ...t, p: t.p ?? old.turn.find((o) => o.u === t.u && o.n === t.n)?.p }))
        .map((t) => compact(t)),
      hub: input.hub
        .map((h) => ({ u: h.u.trim(), t: clean(h.t) }))
        .filter((h) => h.u)
        .map((h) => ({ ...h, t: h.t ?? old.hub.find((o) => o.u === h.u)?.t }))
        .map((h) => compact(h)),
      pub: input.pub,
    }
    const bad = checkNet(cfg)
    if (bad) throw new AppError('NET-0025', bad)
    ws.write(netDoc(ws.id), { k: 'net', ...cfg, at: this.now() }, op)
    this.log.info('rtc.config.set', { ws: short(ws.id), opId: op, stun: cfg.stun.length, turn: cfg.turn.length, hub: cfg.hub.length, pub: cfg.pub })
    this.changed(id)
    return this.netConfig(id)
  }

  rtcStatus(id: string): RtcStatus {
    const ws = this.get(id)
    let n = 0
    for (const s of this.sessions) if (s.ws === ws && s.state === 'open' && s.link.via === 'rtc') n++
    return this.rtc.status(id, n)
  }

  /** 인사에 실패한 받은 연결을 센다. 잦으면 그 주소를 잠시 막는다 */
  private penalize(remote: string) {
    const now = this.now()
    let f = this.fails.get(remote)
    if (!f || now - f.since > FAIL_WINDOW_MS) this.fails.set(remote, (f = { count: 0, since: now, until: 0 }))
    if (++f.count < FAIL_LIMIT || now < f.until) return
    f.until = now + BLOCK_MS
    this.log.warn('peer.blocked', { code: 'NET-0012', count: f.count, addr: addrId(remote) })
    if (this.fails.size > 1000) for (const [k, v] of this.fails) if (now > v.until && now - v.since > FAIL_WINDOW_MS) this.fails.delete(k)
  }

  /** 그 주소에서 오는 연결을 지금 막고 있는가(진단과 시험용) */
  blocked(remote: string): boolean {
    return (this.fails.get(remote)?.until ?? 0) > this.now()
  }

  // ---------------------------------------------------------------------------------------------
  // SessionHost
  // ---------------------------------------------------------------------------------------------

  workspace(id: Uint8Array): Workspace | undefined {
    return this.workspaces.get(hex(id))
  }

  established(s: Session): void {
    const t = this.ofSession.get(s)
    if (t) {
      t.dev = s.peerHex
      t.backoff = BACKOFF_MIN_MS
      t.lastError = undefined
    }
    // 같은 기기와 연결이 둘이면 하나만 남긴다. 양쪽이 같은 것을 고르도록, 키가 작은 기기가 건 연결을 남긴다
    const starter = (x: Session) => (x.link.initiator ? hex(this.device.publicKey) : x.peerHex)
    for (const other of [...this.sessions]) {
      if (other === s || other.state !== 'open' || other.ws !== s.ws || other.peerHex !== s.peerHex) continue
      const loser = starter(s) < starter(other) ? other : s
      loser.close()
      if (loser === s) return
    }
    if (s.ws) this.changed(s.ws.hex)
  }

  trusted(s: Session): void {
    this.beacons.greet(s)
  }

  beacon(s: Session, raw: Uint8Array): void {
    this.beacons.receive(s, raw)
  }

  closed(s: Session): void {
    this.sessions.delete(s)
    this.fetcher.closed(s)
    const now = this.now()
    const t = this.ofSession.get(s)
    if (t) {
      if (s.self) t.self = true
      const code = s.remoteCode ?? s.closeCode
      if (code) t.lastError = code
      // 받아 주지 않는 상대에게 바로 다시 걸지 않는다
      if (s.remoteCode === 'NET-0007' || s.remoteCode === 'NET-0008' || s.remoteCode === 'SYNC-0301' || s.remoteCode === 'SYNC-0302') t.nextAt = now + REFUSED_WAIT_MS
    } else if (!s.peer || !s.trusted) {
      if (s.closeCode && HOSTILE.has(s.closeCode)) this.penalize((s.link as NetLink).remote ?? '')
    }
    if (s.peer && s.ws && !s.closeCode && !s.remoteCode && !s.self) this.log.info('peer.disconnected', { conn: s.id, via: s.link.via, peer: short(s.peer), ws: short(s.ws.id) })
    if (s.ws) this.changed(s.ws.hex)
  }

  progress(s: Session): void {
    if (s.ws) this.changed(s.ws.hex)
  }

  // ---------------------------------------------------------------------------------------------
  // 워크스페이스의 사건을 연결로
  // ---------------------------------------------------------------------------------------------

  private watch(ws: Workspace) {
    const others = (from?: string) => [...this.sessions].filter((s) => s.ws === ws && s.id !== from)
    // 공유 폴더에는 그때그때 밀어 넣지 않는다. 새 것이 생겼다고만 알리면 폴더 전송이 없는 것을 골라 쓴다(폴더에서 읽은 것은 다시 쓸 것이 없다)
    const folder = (from?: string, keys = false, doc?: string) => {
      if (from !== FOLDER_FROM || keys) this.folders.get(ws.hex)?.touch(keys, doc)
    }
    ws.on({
      change: (a) => {
        if (a.replay) return
        for (const s of others(a.from)) s.pushChange(a.raw, a.change.scope)
        folder(a.from, false, docKey(a.change.doc, a.change.scope))
      },
      admin: (raw, from, scope) => {
        for (const s of others(from)) s.pushAdmin(raw, scope)
        folder(from, true)
      },
      resync: () => {
        for (const s of others()) s.resync()
        folder(undefined, true)
      },
      snap: (raw, from, scope) => {
        for (const s of others(from)) s.pushSnap(raw, scope)
        folder(from)
      },
      verify: (doc) => {
        for (const s of others()) s.askVerify(doc)
      },
      material: (doc) => {
        for (const s of others()) s.pushMaterial(doc)
      },
      deferred: () => this.changed(ws.hex),
      channels: () => {
        this.changed(ws.hex)
        folder(undefined, true)
      },
      reg: (raw, from) => {
        for (const s of others(from)) s.pushReg(raw)
        folder(from, true)
      },
      members: () => {
        for (const s of others()) s.recheck()
        this.changed(ws.hex)
        folder(undefined, true)
      },
      recovery: () => this.changed(ws.hex),
    })
  }

  /**
   * 받지 않고 미뤄 둔 문서(지난 달의 대화)를 가진 기기에 청한다. 청할 기기가 연결되어 있지 않으면 false.
   * 받은 변경은 여느 변경처럼 들어온다(Workspace.receive).
   */
  fetchDoc(ws: Workspace, doc: Uint8Array, scope?: Uint8Array): boolean {
    const peer = [...this.sessions].find((s) => s.ws === ws && s.defers(doc, scope))
    if (!peer || !ws.want(doc, scope)) return false
    peer.askDoc(doc, scope)
    this.log.info('sync.doc.asked', { ws: short(ws.id), doc: short(doc), conn: peer.id })
    return true
  }

  // ---------------------------------------------------------------------------------------------
  // 첨부 파일
  // ---------------------------------------------------------------------------------------------

  private fetcher_?: BlobFetcher
  private get fetcher(): BlobFetcher {
    return (this.fetcher_ ??= new BlobFetcher({
      log: this.log,
      now: () => this.now(),
      // 연결된 기기에 먼저 청하고, 없으면 공유 폴더에서 찾는다
      peers: (ws): BlobPeer[] => [...[...this.sessions].filter((s) => s.ws?.hex === ws && s.canBlob), ...(this.folders.has(ws) ? [this.folders.get(ws)!] : [])],
      settled: (ws, hash, ok) => this.workspaces.get(ws)?.blobSettled(hash, ok),
    }))
  }

  blobData(s: Session, hash: string, offset: number, data: Uint8Array | null): void {
    if (s.ws) this.fetcher.onData(s, s.ws.hex, hash, offset, data)
  }

  /** 첨부 파일을 연결된 기기에서 받아 온다. 이미 있으면 바로 true, 가진 기기가 없으면 false */
  fetchBlob(ws: Workspace, hash: string, size: number): Promise<boolean> {
    return this.fetcher.fetch(ws.hex, ws.blobs, hash, size)
  }

  blobState(ws: Workspace, hash: string): 'ready' | 'fetching' | 'missing' {
    return ws.blobs.has(hash) ? 'ready' : this.fetcher.fetching(ws.hex, hash) ? 'fetching' : 'missing'
  }

  private readonly dirty = new Set<string>()
  private flush?: ReturnType<typeof setTimeout>
  /** 워크스페이스가 바뀌었다고 화면에 알린다(ws.changed, 짧게 모아서). 이 기기만의 설정을 바꾼 명령도 부른다 */
  changed(id: string) {
    if (!this.d.changed) return
    this.dirty.add(id)
    this.flush ??= setTimeout(() => {
      this.flush = undefined
      const ids = [...this.dirty]
      this.dirty.clear()
      for (const i of ids) this.d.changed!(i)
    }, 30)
  }

  // ---------------------------------------------------------------------------------------------
  // 상태
  // ---------------------------------------------------------------------------------------------

  /** 그 워크스페이스에 연결된(인사가 끝난) 피어 수와, 그 가운데 가진 것을 다 보냈다고 한 피어 수 */
  peerCount(ws: Workspace): { connected: number; synced: number } {
    let connected = 0
    let synced = 0
    for (const s of this.sessions) {
      if (s.ws !== ws || s.state !== 'open') continue
      connected++
      if (s.synced) synced++
    }
    return { connected, synced }
  }

  /** 진단용 요약. 주소와 이름은 넣지 않는다 */
  status() {
    return {
      listening: this.port ?? null,
      listenError: this.listenError ?? null,
      lan: this.d.lan?.active ?? false,
      workspaces: [...this.workspaces.values()].map((ws) => ({ ...ws.summary(), ...this.peerCount(ws), targets: this.targets.get(ws.hex)?.size ?? 0, folder: this.folders.get(ws.hex)?.status() ?? null })),
    }
  }

  /** 연결할 곳과 연결된 곳(화면의 설정용. 주소가 들어 있다) */
  peers(id: string): PeerRow[] {
    const ws = this.get(id)
    const rows: PeerRow[] = []
    const seen = new Set<Session>()
    for (const t of this.targets.get(id)?.values() ?? []) {
      const s = this.sessionOn(ws, t)
      if (s) seen.add(s)
      rows.push({ addr: t.addr, via: t.via, state: t.self ? 'self' : s?.state === 'open' ? 'connected' : 'waiting', peer: s?.peer && short(s.peer), lastError: s?.state === 'open' ? undefined : t.lastError })
    }
    for (const s of this.sessions) {
      if (s.ws !== ws || s.state !== 'open' || seen.has(s) || !s.peer) continue
      const rtc = s.link.via === 'rtc'
      rows.push({ addr: rtc ? '' : ((s.link as NetLink).remote ?? ''), via: rtc ? 'rtc' : 'in', state: 'connected', peer: short(s.peer) })
    }
    return rows
  }

  async shutdown(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    if (this.flush) clearTimeout(this.flush)
    this.fetcher.shutdown()
    // 앱을 끌 때는 여기까지가 기다림 없이 끝나야 한다: 폴더의 읽은 자리를 보관하고 연결을 닫는다
    for (const f of this.folders.values()) f.halt()
    for (const s of [...this.sessions]) s.close()
    this.rtc.shutdown()
    this.d.lan?.stop()
    await this.d.transport.close()
    if (this.started) this.log.info('sync.stopped', {})
    // 하던 폴더 차례가 있으면 끝나기를 기다린다(앱이 먼저 꺼져도 된다: 덜 쓴 것은 다음에 다시 쓴다)
    await Promise.all([...this.folders.values()].map((f) => f.stop()))
  }
}
