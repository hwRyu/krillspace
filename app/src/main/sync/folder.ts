// 공유 폴더 전송: 같은 폴더(네트워크 드라이브)를 보는 기기들이 연결 없이 기록을 주고받는다. 상대가 꺼져 있어도 전달된다.
//
// 폴더를 '늘 켜져 있지만 아무것도 확인해 주지 않는 피어'로 다룬다.
//   읽기  다른 기기가 쓴 파일의 새 부분을 읽어, 연결로 받은 것과 같은 길(Workspace.receive*)로 넣는다. 폴더의 것은 믿지 않는다.
//   쓰기  이 기기가 가진 것 가운데 폴더에 없는 것을 이 기기의 파일 뒤에 붙인다. 직접 연결로 받은 것도 쓰므로,
//         폴더를 보는 기기가 하나만 있어도 그 기기와 연결된 기기들의 기록이 폴더로 건너간다.
// 파일의 형식과 영역(누가 열 수 있는가)은 format/folder.ts, 파일 입출력은 net/folder.ts에 있다.
//
// 영역과 수준
//   폴더의 프레임은 영역의 키로 겉이 잠겨 있다. 이 기기가 그 영역을 어디까지 다루는지가 수준이다.
//     0  키가 없다. 건너뛰고, 그 파일에서 건너뛴 첫 자리를 적어 둔다(redo)
//     1  겉만 열린다(가입 중에 그룹 암호로 연 것, 다른 기기가 건넨 키를 아직 확인하지 못한 것). 등록·관리 기록과 감싼 키만 읽고 변경은 미룬다
//     2  내용 키가 확인됐다. 모두 읽는다
//   수준이 오르면 redo부터 다시 훑어, 새로 읽을 수 있게 된 것만 넣는다.
//
// 관리 기록을 두는 영역
//   n번째 관리 기록은 그 기록 '직전'의 키 세대 영역에 쓴다(첫 키 전이면 1세대). 키를 바꾸는 기록이 새 키의 영역에 있으면
//   그 기록에서 새 키를 받아야 하는 기기가 읽을 수 없기 때문이다.
//
// 이 기기에 보관하는 것(workspaces/<ID>/folder.json, 저장용 키로 잠근다)
//   파일마다 읽은 자리, 폴더에 있는 변경의 끝(문서·기기별 일련번호), 폴더에 있는 기록의 표시, 이 기기 앞으로 온 감싼 키.
//   폴더가 비워졌거나 바뀌면(표식이 다르다, 파일이 줄었다) 버리고 처음부터 다시 읽는다. 그러면 가진 것을 다시 쓰게 되어 폴더가 채워진다.

import { join } from 'node:path'
import { AppError, type ErrorCode } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import { readChange } from '../format/change'
import { eq, hex, sha256, short } from '../format/crypto'
import { MAX_FRAME_RECORDS, folderDevOf, folderDirOf, openFrame, openKeyOf, sealFrame, splitFrames, tagOf, type FolderMsg } from '../format/folder'
import { parseSnapshot } from '../format/snapshot'
import { FolderDrive, SEGMENT_BYTES, fileKey, type DriveFile } from '../net/folder'
import type { BlobPeer } from './blobs'
import { SealedJson, type LocalBox } from './local'
import { docKey, type FolderArea, type Workspace } from './workspace'

/** 폴더에서 읽은 기록의 출처 이름(연결 ID 자리에 넣는다) */
export const FOLDER_FROM = 'folder'
export const FOLDER_POLL_MS = 5000
const BACKOFF_MAX_MS = 60_000
/** 바뀐 것이 없어도 이만큼의 읽기마다 한 번은 쓸 것이 있는지 본다 */
const WRITE_EVERY = 12
/** 폴더의 첨부 목록을 다시 읽는 주기(읽기 횟수) */
const BLOBS_EVERY = 24
/** 한 번에 읽는 양. 넘으면 다음 차례에 이어 읽는다(큰 폴더를 처음 읽을 때 한 차례가 길어지지 않게) */
const PASS_READ_BYTES = 64 << 20
/** 한 번에 쓰는 양. 넘으면 다음 차례에 이어 쓴다 */
const PASS_WRITE_BYTES = SEGMENT_BYTES
/** 프레임 하나에 묶는 기록의 크기 */
const BATCH_BYTES = 256 << 10
/** 한 번에 올리는 첨부의 수 */
const BLOBS_PER_PASS = 2
const SAVE_MS = 15_000
const RESET_MIN_MS = 60_000
const RETRY_MAX = 512
const DROPS_MAX = 4096

type Kind = 'reg' | 'adm' | 'chg' | 'snap'
const CONTROL = new Set<string>(['reg', 'adm', 'kd'])

interface FileState {
  /** 마지막으로 본 크기(이번 실행에서 잰 것) */
  size?: number
  /** 여기까지 읽었다 */
  off: number
  /** 건너뛰거나 미룬 첫 자리. 없으면 -1 */
  redo: number
  /** 길이가 깨져 더 읽지 않는다 */
  bad: boolean
}

interface Saved {
  v: 1
  mark: string
  files: Record<string, [off: number, redo: number, bad: 0 | 1]>
  have: Record<string, Record<string, number>>
  seen: string[]
  /** 영역 표 → 수준. 다시 켠 뒤에 이미 읽은 것을 또 훑지 않게 한다 */
  levels: Record<string, number>
  drops: string[]
  retry: string[]
  blobs: string[]
}

export interface FolderStatus {
  state: 'waiting' | 'ok' | 'error'
  /** 마지막으로 읽고 쓰기를 마친 때 */
  lastOkAt?: number
  lastError?: ErrorCode
  /** 폴더에 파일을 둔 기기 수(이 기기 포함) */
  devices: number
}

export interface FolderHost {
  log: ModuleLogger
  now(): number
  /** 이 기기에 보관하는 상태를 잠그는 것 */
  box: LocalBox
  /** 워크스페이스의 보관 폴더(workspaces/<ID>) */
  stateDir: string
  /** 폴더에서 읽은 첨부 조각(없으면 null) */
  blobData(peer: BlobPeer, ws: string, hash: string, offset: number, data: Uint8Array | null): void
  /** 상태가 바뀌었다(화면에 알린다) */
  changed(): void
  pollMs?: number
}

const tick = () => new Promise<void>((r) => setImmediate(r))
const idOf = (raw: Uint8Array) => hex(sha256(raw).subarray(0, 12))

export class FolderSync implements BlobPeer {
  readonly id = FOLDER_FROM
  private readonly drive: FolderDrive
  private readonly file: SealedJson<Saved>
  private readonly open: FolderArea
  private readonly me8: Uint8Array
  private readonly pollMs: number

  private mark?: string
  private files = new Map<string, FileState>()
  /** 폴더에 있는 변경의 끝: 문서 → 기기 → 일련번호 */
  private have = new Map<string, Map<string, number>>()
  /** 폴더에 있는 기록의 표시(등록 r, 관리 a, 스냅샷 s, 감싼 키 k, 가입 영역 키 g) */
  private seen = new Set<string>()
  /** 이 기기 앞으로 온 감싼 키. 확인될 때까지 둔다(다시 켜도 내밀 수 있게) */
  private drops = new Map<string, Uint8Array>()
  /** 앞 기록이 없거나 갈래가 달라 아직 잇지 못한 관리 기록 */
  private retry = new Map<string, Uint8Array>()
  /** 폴더에 있는 첨부 */
  private blobs = new Set<string>()

  private areas = new Map<string, FolderArea>()
  private levels = new Map<string, number>()
  /** 수준이 올랐지만 아직 다시 훑지 않은 영역(영역 표 → 오르기 전의 수준) */
  private raised = new Map<string, number>()
  private loaded = false
  private running?: Promise<void>
  private stopped = false
  private nextAt = 0
  private writeAt = 0
  private backoff: number
  private passes = 0
  private dirty = true
  private keysDirty = true
  /** 폴더에 없는 변경을 모든 문서에서 찾아야 하는가. 아니면 바뀐 문서(dirtyDocs)만 본다 */
  private fullScan = true
  private readonly dirtyDocs = new Set<string>()
  private readBudget = 0
  private saveAt = 0
  private unsaved = false
  private lastReset = 0
  private lastDropped: number
  private gate = { mine: false, other: false }
  /** 지금 다시 훑고 있는 영역과 그 전의 수준 */
  private rescanning?: Map<string, number>
  private devices = 0
  private devs = new Set<string>()
  private lastOkAt?: number
  private lastError?: ErrorCode
  private readonly idMemo = new WeakMap<Uint8Array, string>()
  private noted = new Set<string>()

  constructor(
    private readonly ws: Workspace,
    /** 사용자가 고른 폴더 */
    root: string,
    private readonly host: FolderHost,
  ) {
    this.drive = new FolderDrive(root, folderDirOf(ws.id), folderDevOf(ws.devPub))
    this.file = new SealedJson<Saved>(join(host.stateDir, 'folder.json'), host.box, `${ws.hex}/folder`, host.log)
    const key = openKeyOf(ws.id)
    this.open = { tag: hex(tagOf(key)), epoch: 0, key, full: true }
    this.me8 = ws.devPub.subarray(0, 8)
    this.pollMs = host.pollMs ?? FOLDER_POLL_MS
    this.backoff = this.pollMs
    this.lastDropped = ws.counters.dropped
  }

  // ---------------------------------------------------------------------------------------------
  // 바깥에서 부르는 것
  // ---------------------------------------------------------------------------------------------

  /** 주기 작업 */
  tick(now: number): void {
    if (this.stopped || this.running) return
    if (now >= this.nextAt) void this.pass(true)
    else if (this.dirty && this.writeAt > 0 && now >= this.writeAt) void this.pass(false)
  }

  /**
   * 이 기기에 새 기록이 생겼다. 곧 폴더에 쓴다. keys는 멤버나 채널, 가진 키가 달라졌을 때,
   * doc은 변경이 생긴 문서(docKey). 문서를 모르면 모든 문서를 다시 견준다
   */
  touch(keys = false, doc?: string): void {
    this.dirty = true
    if (keys) this.keysDirty = true
    if (doc && this.dirtyDocs.size < 1000) this.dirtyDocs.add(doc)
    else this.fullScan = true
    if (this.writeAt === 0) this.writeAt = this.host.now() + 300
  }

  /** 한 번 읽고 쓴다. 도는 중이면 그것이 끝난 뒤에 한 번 더 돈다(시험에서 직접 부른다) */
  async sync(): Promise<void> {
    while (this.running) await this.running
    await this.pass(true)
  }

  status(): FolderStatus {
    return { state: this.lastError ? 'error' : this.lastOkAt ? 'ok' : 'waiting', lastOkAt: this.lastOkAt, lastError: this.lastError, devices: this.devices }
  }

  /** 멈춘다. 읽은 자리를 보관한다 */
  /** 바로 멈춘다(기다리지 않는다). 읽은 자리는 지금 보관한다: 앱을 끌 때는 하던 차례가 끝나기를 기다릴 수 없다 */
  halt(): void {
    this.stopped = true
    this.save(true)
  }

  /** 멈추고, 하던 차례가 끝나기를 기다린다 */
  async stop(): Promise<void> {
    this.halt()
    await this.running?.catch(() => {})
    this.save(true)
  }

  /** 읽은 자리를 버리고 처음부터 다시 읽게 한다(그룹 암호를 다시 넣었을 때: 가입 영역의 키를 새 암호로 풀어 봐야 한다) */
  rescan(): void {
    this.resetState()
    this.nextAt = 0
  }

  /** 이 기기에 보관한 폴더 상태를 버린다(폴더를 바꾸거나 뗄 때) */
  forget(): void {
    this.resetState()
    this.unsaved = false
    try {
      this.file.write(this.snapshot(''))
    } catch {
      // 다음에 읽을 때 표식이 달라 버려진다
    }
  }

  // 첨부(BlobPeer): 폴더에 있으면 조각을 읽어 준다
  wantBlob(hash: Uint8Array, offset: number, length: number): void {
    const h = hex(hash)
    this.drive.readBlob(h, offset, length).then(
      (data) => this.host.blobData(this, this.ws.hex, h, offset, data && data.length > 0 ? data : null),
      () => this.host.blobData(this, this.ws.hex, h, offset, null),
    )
  }

  // ---------------------------------------------------------------------------------------------
  // 한 차례
  // ---------------------------------------------------------------------------------------------

  private pass(read: boolean): Promise<void> {
    const now = this.host.now()
    if (read) this.nextAt = now + this.backoff
    this.writeAt = 0
    const run = (async () => {
      // 아래에서 running에 넣은 뒤에 돌기 시작해야 한다. 기다림 없이 끝나는 길(빠진 기기)에서 finally가 먼저 돌면 running이 남는다
      await null
      const before = { state: this.status().state, devices: this.devices }
      try {
        if (this.ws.phase() === 'revoked') return // 빠진 기기는 폴더를 더 읽지도 쓰지도 않는다
        this.load()
        const mark = await this.drive.prepare()
        if (this.stopped) return
        if (this.mark !== mark) {
          if (this.mark) this.reset('mark')
          this.mark = mark
        }
        const stats = { files: 0, read: 0, wrote: 0, bytes: 0 }
        this.readBudget = PASS_READ_BYTES
        if (read) await this.readAll(stats)
        if (this.stopped) return
        if (read && this.passes % WRITE_EVERY === 0) this.fullScan = true
        if (this.dirty || this.fullScan) await this.writeAll(stats)
        if (read) this.passes++
        this.backoff = this.pollMs
        // 읽을 것이 남았으면 기다리지 않고 이어 읽는다
        if (read) this.nextAt = this.host.now() + (this.readBudget <= 0 ? 0 : this.backoff)
        this.lastOkAt = this.host.now()
        this.lastError = undefined
        this.noted.delete('failed')
        if (stats.read > 0 || stats.wrote > 0) this.host.log.info('folder.synced', { ws: short(this.ws.id), ...stats })
        this.save(false)
      } catch (e) {
        if (!(e instanceof AppError)) throw e
        this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX_MS)
        if (read) this.nextAt = this.host.now() + this.backoff
        if (this.lastError !== e.code || !this.noted.has('failed')) {
          this.noted.add('failed')
          this.host.log.warn('folder.failed', { code: e.code, ws: short(this.ws.id), ...e.context, cause: e.cause === undefined ? undefined : describeCause(e.cause) })
        }
        this.lastError = e.code
      } finally {
        this.running = undefined
        if (before.state !== this.status().state || before.devices !== this.devices) this.host.changed()
      }
    })()
    this.running = run
    return run
  }

  /** 이 기기가 열 수 있는 영역을 다시 본다. 수준이 오른 영역은 raised에 모아 두었다가 읽을 때 다시 훑는다 */
  private refreshAreas(): void {
    const areas = new Map<string, FolderArea>()
    for (const a of this.ws.folderAreas()) areas.set(a.tag, a)
    for (const a of areas.values()) {
      const level = a.full ? 2 : 1
      const was = this.levels.get(a.tag) ?? 0
      if (level <= was) continue
      if (!this.raised.has(a.tag)) this.raised.set(a.tag, was)
      this.levels.set(a.tag, level)
      this.unsaved = true
    }
    this.areas = areas
  }

  // ---------------------------------------------------------------------------------------------
  // 읽기
  // ---------------------------------------------------------------------------------------------

  private async readAll(stats: { files: number; read: number }): Promise<void> {
    if (this.ws.counters.dropped !== this.lastDropped) {
      // 보류하던 변경이 넘쳐 버려졌다. 폴더에서 다시 읽어야 채워진다
      this.lastDropped = this.ws.counters.dropped
      this.reset('dropped')
    }
    const sizes = new Map<string, number>()
    for (const [k, f] of this.files) if (f.size !== undefined && f.off >= f.size) sizes.set(k, f.size) // 다 읽은 파일만. 덜 읽은 파일은 크기를 다시 잰다
    let { files, failed } = await this.drive.list(sizes)
    const listed = new Set(files.map(fileKey))
    const lost = [...this.files.keys()].some((k) => !listed.has(k) && !failed.includes(k.split('/')[0]))
    const shrunk = files.some((f) => (this.files.get(fileKey(f))?.off ?? 0) > f.size)
    if ((lost || shrunk) && this.reset(lost ? 'missing' : 'shrunk')) ({ files, failed } = await this.drive.list(new Map()))
    if (failed.length > 0) this.note(`list:${failed.length}`, () => this.host.log.warn('folder.failed', { code: 'NET-0015', ws: short(this.ws.id), op: 'list', count: failed.length }))
    this.devs = new Set(files.map((f) => f.dev))
    this.devices = this.devs.size
    stats.files = files.length
    this.gate = { mine: false, other: false }
    this.refreshAreas()

    for (const f of files) {
      if (this.stopped) return
      const st = this.stateOf(f)
      st.size = f.size
      if (st.bad || st.off >= f.size) continue
      await this.scan(f, st, st.off, f.size, undefined, stats)
    }
    // 열리게 된 영역이 있으면(새로 읽은 기록으로, 또는 그 사이 연결로 받은 키로) 건너뛰었던 곳을 다시 훑는다
    for (let round = 0; round < 8 && !this.stopped; round++) {
      this.settle(stats)
      this.refreshAreas()
      if (this.raised.size === 0) break
      const raised = this.raised
      this.rescanning = raised
      this.raised = new Map()
      // 이번에 보지 못한 자리(읽을 수 없던 기기의 파일)에 건너뛴 것이 있으면 다 훑은 것이 아니다
      let complete = ![...this.files].some(([k, st]) => st.redo >= 0 && failed.includes(k.split('/')[0]))
      for (const f of files) {
        const st = this.stateOf(f)
        if (st.redo >= 0 && st.redo < st.off && !(await this.scan(f, st, st.redo, st.off, raised, stats))) complete = false
      }
      this.rescanning = undefined
      if (!complete) {
        // 다 훑지 못했다: 다음 차례에 다시 훑는다(이미 넣은 것은 다시 넣어도 같다)
        for (const [tag, was] of raised) this.raised.set(tag, Math.min(was, this.raised.get(tag) ?? was))
        break
      }
    }
    // 폴더에 가입 영역의 키가 있는데 이 기기가 넣은 암호의 것이 하나도 없다: 암호나 초대 코드가 지금 것이 아니다
    if (this.ws.needsGate() && this.gate.other && !this.gate.mine && this.ws.phase() === 'joining') this.ws.refused('NET-0007')
  }

  private stateOf(f: DriveFile): FileState {
    const k = fileKey(f)
    let st = this.files.get(k)
    if (!st) this.files.set(k, (st = { off: 0, redo: -1, bad: false }))
    return st
  }

  /**
   * 파일의 from부터 to까지 프레임을 읽는다. raised가 없으면 새로 읽는 것이고(읽은 자리를 옮긴다),
   * 있으면 다시 훑는 것이다: 수준이 오른 영역의 프레임에서 전에는 읽지 못하던 것만 넣는다.
   */
  private async scan(f: DriveFile, st: FileState, from: number, to: number, raised: Map<string, number> | undefined, stats: { read: number }): Promise<boolean> {
    const own = f.dev === this.drive.self
    let redo = -1
    let at = from
    /** to까지 다 봤는가. 멈췄거나 읽지 못했으면 거짓이고, 다시 훑던 것이면 다음에 처음부터 다시 훑어야 한다 */
    let complete = false
    while (true) {
      if (at >= to) {
        complete = true
        break
      }
      if (this.stopped) break
      if (!raised && this.readBudget <= 0) break
      let buf: Uint8Array
      try {
        buf = await this.drive.read(f, at, to)
        this.readBudget -= buf.length
      } catch (e) {
        if (!(e instanceof AppError)) throw e
        const err = e
        // 파일 하나를 읽지 못해도 나머지는 읽는다. 다음 차례에 이어 읽는다
        this.note(`read:${fileKey(f)}`, () => this.host.log.warn('folder.failed', { code: err.code, ws: short(this.ws.id), ...err.context, dev: f.dev.slice(0, 16), cause: err.cause === undefined ? undefined : describeCause(err.cause) }))
        break
      }
      const r = splitFrames(buf, at)
      for (const frame of r.frames) {
        if (frame.at >= to) break
        const area = frame.tag === this.open.tag ? this.open : this.areas.get(frame.tag)
        const level = area === this.open ? 2 : area ? (area.full ? 2 : 1) : 0
        let left = level === 0
        if (area && (!raised || raised.has(frame.tag))) {
          let msg: FolderMsg | undefined
          try {
            msg = openFrame(area.key, this.ws.id, frame.body)
          } catch (e) {
            if (!(e instanceof AppError)) throw e
            const err = e
            this.note(`frame:${fileKey(f)}`, () => this.host.log.warn('folder.frame.rejected', { code: err.code, ws: short(this.ws.id), dev: f.dev.slice(0, 16), ...err.context }))
          }
          if (msg && msg.t !== 'other') {
            const control = CONTROL.has(msg.t) || msg.t === 'gate'
            const was = raised?.get(frame.tag) ?? 0
            const before = raised !== undefined && (was >= 2 || (was === 1 && control))
            if (!control && level < 2) left = true
            else if (!before) this.apply(area, msg, own, stats)
          }
        } else if (area && !area.full) left = true // 다시 훑는 중: 겉만 열리는 영역에는 미룬 변경이 남아 있을 수 있다
        if (left && redo < 0) redo = frame.at
      }
      if (r.bad && !raised) {
        st.bad = true
        this.host.log.warn('folder.file.bad', { code: 'NET-0016', ws: short(this.ws.id), dev: f.dev.slice(0, 16), file: f.name.slice(0, 6), at: r.next })
      }
      if (r.next === at) {
        complete = true // 끝의 프레임이 아직 다 쓰이지 않았다
        break
      }
      at = r.next
      if (!raised) {
        // 읽은 자리와 건너뛴 자리를 함께 옮긴다. 이 사이 어디에서 보관해도(앱을 끌 때) 건너뛴 것을 잃지 않는다
        st.off = Math.min(at, to)
        if (redo >= 0 && (st.redo < 0 || redo < st.redo)) st.redo = redo
      }
      this.unsaved = true
      await tick()
      if (r.bad) {
        complete = true
        break
      }
    }
    // 다시 훑기를 끝까지 했을 때만 건너뛴 자리를 새로 정한다. 중간에 그쳤으면 전의 자리를 둔다
    if (raised && complete) st.redo = redo
    return complete
  }

  private apply(area: FolderArea, msg: Exclude<FolderMsg, { t: 'other' }>, own: boolean, stats: { read: number }): void {
    const ws = this.ws
    switch (msg.t) {
      case 'gate': {
        if (area !== this.open) return
        this.seen.add(`g:${hex(msg.g)}:${msg.e}`)
        if (own || !ws.needsGate()) return
        const r = ws.offerGate(msg.g, msg.e, msg.w)
        if (r === 'other') this.gate.other = true
        else if (r !== 'none') this.gate.mine = true
        if (r === 'opened') this.host.log.info('folder.gate.opened', { ws: short(ws.id), ep: msg.e })
        return
      }
      case 'kd': {
        const mark = hex(msg.m)
        this.seen.add(`k:${mark}`)
        if (own || !eq(msg.to, this.me8) || this.drops.has(mark)) return
        if (!ws.offerDrop(msg.w)) return
        if (this.drops.size >= DROPS_MAX) this.drops.delete(this.drops.keys().next().value!)
        this.drops.set(mark, msg.w)
        return
      }
      case 'reg':
        for (const raw of msg.r) {
          this.seen.add(`r:${this.idOf(raw)}`)
          if (!own && ws.receiveReg(raw, { from: FOLDER_FROM }).status === 'added') stats.read++
        }
        return
      case 'adm':
        for (const raw of msg.r) {
          const id = this.idOf(raw)
          this.seen.add(`a:${id}`)
          if (!own) this.admin(id, raw, stats)
        }
        return
      case 'chg':
        for (const raw of msg.r) {
          let c
          try {
            c = readChange(raw).change
          } catch (e) {
            if (!(e instanceof AppError)) throw e
            if (!own) ws.receive(raw, FOLDER_FROM) // 읽을 수 없는 기록. receive가 같은 코드로 거부하고 기록한다
            continue
          }
          this.bump(docKey(c.doc, c.scope), hex(c.dev), c.seq)
          if (own) continue
          ws.want(c.doc, c.scope) // 폴더로는 지난 달의 대화도 미루지 않고 받는다
          if (ws.receive(raw, FOLDER_FROM).status === 'applied') stats.read++
        }
        return
      case 'snap':
        for (const raw of msg.r) {
          this.seen.add(`s:${this.idOf(raw)}`)
          try {
            const s = parseSnapshot(raw).snap
            const key = docKey(s.doc, s.scope)
            for (const [dev, seq] of s.tips) this.bump(key, hex(dev), seq)
          } catch (e) {
            if (!(e instanceof AppError)) throw e
          }
          if (!own && ws.receiveSnap(raw, FOLDER_FROM).status === 'applied') stats.read++
        }
        return
    }
  }

  private admin(id: string, raw: Uint8Array, stats: { read: number }): boolean {
    const r = this.ws.receiveAdmin(raw, FOLDER_FROM)
    if (r.status === 'added' || r.status === 'replaced') {
      this.retry.delete(id)
      stats.read++
      return true
    }
    // 앞 기록이 다른 파일에 있거나(아직 읽지 않았다), 갈래가 달라 그 갈래의 앞 기록부터 와야 한다. 다른 기록이 이어진 뒤에 다시 넣어 본다
    if (r.status === 'pending' || (r.status === 'rejected' && r.code === 'MEMBER-0104')) {
      if (!this.retry.has(id) && this.retry.size >= RETRY_MAX) this.retry.delete(this.retry.keys().next().value!)
      this.retry.set(id, raw)
    } else this.retry.delete(id)
    return false
  }

  /** 읽은 것을 맞춘다: 미뤄 둔 관리 기록을 다시 넣어 보고, 맡아 둔 키를 견줌값과 맞춰 본다 */
  private settle(stats: { read: number }): void {
    for (let progress = true; progress && this.retry.size > 0; ) {
      progress = false
      for (const [id, raw] of [...this.retry]) if (this.admin(id, raw, stats)) progress = true
    }
    this.ws.settleDrops(FOLDER_FROM)
    if (this.ws.dropsWaiting === 0 && this.drops.size > 0) {
      this.drops.clear()
      this.unsaved = true
    }
  }

  private bump(doc: string, dev: string, seq: number): void {
    let m = this.have.get(doc)
    if (!m) this.have.set(doc, (m = new Map()))
    if ((m.get(dev) ?? 0) < seq) m.set(dev, seq)
  }

  private idOf(raw: Uint8Array): string {
    let id = this.idMemo.get(raw)
    if (!id) this.idMemo.set(raw, (id = idOf(raw)))
    return id
  }

  // ---------------------------------------------------------------------------------------------
  // 쓰기
  // ---------------------------------------------------------------------------------------------

  private async writeAll(stats: { wrote: number; bytes: number }): Promise<void> {
    const ws = this.ws
    this.refreshAreas()
    const newest = new Map<string, FolderArea>()
    const exact = new Map<string, FolderArea>()
    for (const a of this.areas.values()) {
      if (a.epoch === 0) continue // 어느 워크스페이스·채널의 몇 세대인지 모르는 영역에는 쓰지 않는다
      const scope = a.scope ?? ''
      exact.set(`${scope}:${a.epoch}`, a)
      if ((newest.get(scope)?.epoch ?? 0) < a.epoch) newest.set(scope, a)
    }
    const areaFor = (scope: string, epoch: number) => exact.get(`${scope}:${Math.max(1, epoch)}`) ?? newest.get(scope)

    const frames: Uint8Array[] = []
    const commit: (() => void)[] = []
    let bytes = 0
    let queued = 0
    let records = 0
    let full = false
    const push = (area: FolderArea, msg: Exclude<FolderMsg, { t: 'other' }>, n: number, done: () => void) => {
      const f = sealFrame(area.key, ws.id, msg)
      frames.push(f)
      commit.push(done)
      bytes += f.length
      records += n
      if (bytes >= PASS_WRITE_BYTES) full = true
    }
    /** 같은 영역·같은 종류의 기록을 프레임 하나에 묶는다 */
    const batches = new Map<string, { area: FolderArea; t: Kind; raws: Uint8Array[]; size: number; done: (() => void)[] }>()
    const flush = (k: string) => {
      const b = batches.get(k)
      if (!b || b.raws.length === 0) return
      batches.delete(k)
      queued -= b.size
      const done = b.done
      push(b.area, { t: b.t, r: b.raws }, b.raws.length, () => done.forEach((d) => d()))
    }
    const add = (area: FolderArea, t: Kind, raw: Uint8Array, done: () => void) => {
      const k = `${area.tag}:${t}`
      let b = batches.get(k)
      if (b && (b.size + raw.length > BATCH_BYTES || b.raws.length >= MAX_FRAME_RECORDS)) {
        flush(k)
        b = undefined
      }
      if (!b) batches.set(k, (b = { area, t, raws: [], size: 0, done: [] }))
      b.raws.push(raw)
      b.size += raw.length
      queued += raw.length
      b.done.push(done)
      if (bytes + queued >= PASS_WRITE_BYTES) full = true
    }
    const mark = (id: string) => () => this.seen.add(id)

    // 1. 가입 영역의 키를 그룹 암호로 감싼 것
    for (const g of ws.folderGates()) if (!this.seen.has(g.id)) push(this.open, { t: 'gate', g: g.g, e: g.e, w: g.make() }, 1, mark(g.id))

    // 2. 등록 기록. 가입 중인 기기는 그룹 암호로 연 영역에 제 등록 기록을 쓴다
    const wsNow = newest.get('')
    const regs = ws.members.regIds().map((id) => ws.members.regRaw(id)!)
    const mine = ws.ownReg()
    if (mine) regs.push(mine)
    if (wsNow)
      for (const raw of regs) {
        const id = `r:${this.idOf(raw)}`
        if (!this.seen.has(id)) add(wsNow, 'reg', raw, mark(id))
      }

    // 3. 관리 기록: 그 기록 직전의 키 세대 영역에
    const chain = (scope: string, records: Uint8Array[], epochBefore: (pos: number) => number) => {
      records.forEach((raw, i) => {
        const id = `a:${this.idOf(raw)}`
        if (this.seen.has(id)) return
        const area = areaFor(scope, epochBefore(i + 1))
        if (area) add(area, 'adm', raw, mark(id))
      })
    }
    chain('', ws.members.records(), (pos) => ws.members.epochBefore(pos))
    const channels = ws.folderChannels()
    for (const c of channels) chain(c.hex, c.records, c.epochBefore)

    // 4. 다른 멤버 기기 앞으로 감싼 키
    let keysLeft = false
    if (this.keysDirty && wsNow) {
      for (const d of ws.folderDrops()) {
        if (this.seen.has(d.id)) continue
        if (full) {
          keysLeft = true
          break
        }
        push(wsNow, { t: 'kd', to: d.to, m: d.mark, w: d.make() }, 1, mark(d.id))
      }
    }

    // 5. 스냅샷과 변경
    const mineNow = new Set(channels.map((c) => c.hex))
    const canSee = (scope: string) => mineNow.has(scope) && newest.has(scope)
    const missing = { raws: [] as Uint8Array[], snaps: [] as Uint8Array[] }
    if (this.fullScan) Object.assign(missing, ws.missingFor(this.have, { canSee }))
    else
      for (const only of this.dirtyDocs) {
        const m = ws.missingFor(this.have, { only, canSee })
        missing.raws.push(...m.raws)
        missing.snaps.push(...m.snaps)
      }
    for (const raw of missing.snaps) {
      const id = `s:${this.idOf(raw)}`
      if (this.seen.has(id) || full) continue
      let s
      try {
        s = parseSnapshot(raw).snap
      } catch (e) {
        if (!(e instanceof AppError)) throw e
        continue
      }
      const area = newest.get(s.scope ? hex(s.scope) : '')
      if (!area?.full) continue
      const key = docKey(s.doc, s.scope)
      const tips = s.tips
      // 스냅샷은 크다. 묶지 않고 하나씩 쓴다
      push(area, { t: 'snap', r: [raw] }, 1, () => {
        this.seen.add(id)
        for (const [dev, seq] of tips) this.bump(key, hex(dev), seq)
      })
    }
    let left = 0
    for (const raw of missing.raws) {
      if (full) {
        left++
        continue
      }
      let c
      try {
        c = readChange(raw).change
      } catch (e) {
        if (!(e instanceof AppError)) throw e
        continue
      }
      const area = newest.get(c.scope ? hex(c.scope) : '')
      if (!area?.full) continue
      const key = docKey(c.doc, c.scope)
      const dev = hex(c.dev)
      const seq = c.seq
      add(area, 'chg', raw, () => this.bump(key, dev, seq))
    }
    for (const k of [...batches.keys()]) flush(k)

    if (frames.length > 0) {
      await this.drive.append(Buffer.concat(frames))
      for (const done of commit) done()
      this.devs.add(this.drive.self) // 이 기기의 첫 파일이 방금 생겼을 수 있다
      this.devices = this.devs.size
      stats.wrote += records
      stats.bytes += bytes
      this.unsaved = true
    }
    if (!keysLeft) this.keysDirty = false
    this.dirty = left > 0 || keysLeft
    // 다 쓰지 못했으면 다음에 모든 문서를 다시 견준다
    this.fullScan = left > 0
    if (left === 0) this.dirtyDocs.clear()
    if (this.dirty) this.writeAt = this.host.now() + 300

    await this.putBlobs()
  }

  /** 이 기기에 있는 첨부 가운데 폴더에 없는 것을 올린다. 한 번에 몇 개씩만 */
  private async putBlobs(): Promise<void> {
    const local = this.ws.blobs.list()
    if (local.length === 0) return
    if (this.blobs.size === 0 || this.passes % BLOBS_EVERY === 0) this.blobs = await this.drive.blobNames()
    let put = 0
    let bytes = 0
    for (const hash of local) {
      if (this.blobs.has(hash)) continue
      if (put >= BLOBS_PER_PASS || this.stopped) {
        this.dirty = true
        this.writeAt = this.host.now() + 300
        break
      }
      const path = this.ws.blobs.pathOf(hash)
      if (!path) continue
      await this.drive.putBlob(hash, path)
      this.blobs.add(hash)
      put++
      bytes += this.ws.blobs.size(hash) ?? 0
    }
    if (put > 0) {
      this.unsaved = true
      this.host.log.info('folder.blob.put', { ws: short(this.ws.id), count: put, bytes })
    }
  }

  // ---------------------------------------------------------------------------------------------
  // 보관
  // ---------------------------------------------------------------------------------------------

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    let s: Saved | null = null
    try {
      s = this.file.read()
    } catch (e) {
      if (!(e instanceof AppError)) throw e // 풀리지 않는 상태 파일은 버리고 처음부터 읽는다(원인은 읽는 쪽이 기록했다)
    }
    if (!s || s.v !== 1 || !s.mark) return
    this.mark = s.mark
    for (const [k, [off, redo, bad]] of Object.entries(s.files ?? {})) this.files.set(k, { off, redo, bad: bad === 1 })
    for (const [doc, devs] of Object.entries(s.have ?? {})) this.have.set(doc, new Map(Object.entries(devs)))
    this.seen = new Set(s.seen ?? [])
    this.levels = new Map(Object.entries(s.levels ?? {}))
    this.blobs = new Set(s.blobs ?? [])
    for (const b of s.retry ?? []) {
      const raw = new Uint8Array(Buffer.from(b, 'base64'))
      this.retry.set(idOf(raw), raw)
    }
    for (const b of s.drops ?? []) {
      // 지난 실행에서 확인하지 못한 키를 다시 내민다
      const w = new Uint8Array(Buffer.from(b, 'base64'))
      if (this.ws.offerDrop(w)) this.drops.set(idOf(w), w)
    }
  }

  private snapshot(mark: string): Saved {
    const files: Saved['files'] = {}
    for (const [k, f] of this.files) files[k] = [f.off, f.redo, f.bad ? 1 : 0]
    const have: Saved['have'] = {}
    for (const [doc, m] of this.have) have[doc] = Object.fromEntries(m)
    const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
    // 다시 훑기를 마치지 못한 영역은 오르기 전의 수준으로 적는다. 다시 켜면 그 영역을 처음부터 다시 훑는다
    const levels = new Map(this.levels)
    for (const pending of [this.raised, this.rescanning ?? new Map<string, number>()])
      for (const [tag, was] of pending) {
        const low = Math.min(was, levels.get(tag) ?? was)
        if (low > 0) levels.set(tag, low)
        else levels.delete(tag)
      }
    return { v: 1, mark, files, have, seen: [...this.seen], levels: Object.fromEntries(levels), drops: [...this.drops.values()].map(b64), retry: [...this.retry.values()].map(b64), blobs: [...this.blobs] }
  }

  private save(force: boolean): void {
    // 가입 중에는 보관하지 않는다: 그룹 암호로 연 키는 메모리에만 있어, 다시 켜면 처음부터 읽어야 한다
    if (!this.unsaved || !this.mark || this.ws.needsGate()) return
    const now = this.host.now()
    if (!force && now < this.saveAt) return
    this.saveAt = now + SAVE_MS
    try {
      this.file.write(this.snapshot(this.mark))
      this.unsaved = false
    } catch (e) {
      this.note('save', () => this.host.log.error('sync.store.failed', { code: 'STORE-0004', file: 'folder', cause: describeCause(e) }))
    }
  }

  private resetState(): void {
    this.files.clear()
    this.have.clear()
    this.seen.clear()
    this.blobs.clear()
    this.levels.clear()
    this.raised.clear()
    this.dirty = true
    this.keysDirty = true
    this.fullScan = true
    this.unsaved = true
  }

  /** 폴더가 비워졌거나 바뀌었다. 읽은 자리를 버리고 처음부터 다시 읽는다. 너무 잦으면 하지 않는다 */
  private reset(reason: string): boolean {
    const now = this.host.now()
    if (now - this.lastReset < RESET_MIN_MS && this.lastReset > 0) return false
    this.lastReset = now
    this.resetState()
    this.host.log.warn('folder.reset', { code: 'NET-0018', ws: short(this.ws.id), reason })
    return true
  }

  /** 같은 일을 되풀이해 적지 않는다 */
  private note(key: string, write: () => void): void {
    if (this.noted.has(key)) return
    if (this.noted.size > 500) this.noted.clear()
    this.noted.add(key)
    write()
  }
}
