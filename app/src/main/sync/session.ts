// 피어 하나와의 교환. 연결(Link) 위에서 메시지를 주고받는다. 연결이 무엇인지(TLS, 시험용 메모리 연결)는 모른다.
//
// 순서
//   1. hello  거는 쪽이 먼저 보낸다: 프로토콜·형식 버전 범위, 워크스페이스 ID, 기기 키, 연결에 대한 기기 서명, 자기 등록 기록.
//             받는 쪽은 워크스페이스가 있고 서명이 맞고 그 기기가 멤버일 때만 자기 hello로 답한다. 아니면 사유 코드(bye)를 보내고 끊는다.
//   2. mem    관리 기록의 길이·끝 해시와 가진 등록 기록의 해시. 상대에게 없는 것을 adm, reg로 보낸다.
//   3. have   문서별·기기별 마지막 일련번호. 상대에게 없는 변경을 chgs로, 받은 바이트 그대로 보낸다. 다 보내면 done.
//   4. 그 뒤  새 변경과 멤버 기록을 생기는 대로 보낸다. 거부한 변경은 rej로 사유 코드를 돌려준다.
//   키      kw {k: [[채널 ID 또는 null, 세대], …]}로 아직 받지 못한 워크스페이스 키와 채널 키를 청하고,
//           kd {k: [[채널 ID 또는 null, 세대, 이 기기 앞으로 감싼 키], …]}로 답한다. have보다 먼저 청해, 변경보다 키가 먼저 오게 한다.
//           받은 키는 관리 기록에 적힌 견줌값과 맞는 것만 쓴다(Workspace.acceptKeys). 상대가 지금 멤버일 때만 준다.
//   비공개 채널  chs {c: [[채널 ID, 관리 기록 길이, 끝 해시], …]}로 둘 다 들어 있는 채널을 견주고, 모자란 관리 기록을 adm으로 보낸다.
//           채널의 관리 기록, 변경, 키는 상대 기기의 사용자가 그 채널에 있을 때만 보낸다. 채널이 있다는 것도 알리지 않는다.
//           have의 줄은 채널 문서이면 [문서, 끝, 채널 ID]다. need {s: 채널 ID}는 그 채널의 관리 기록을 처음부터 청한다.
//   스냅샷  snap {r: [스냅샷, …]}. have에 답할 때, 상대의 끝이 이쪽의 스냅샷보다 앞인 문서는 스냅샷을 먼저 보내고 그 뒤의 변경을 보낸다.
//           새로 만들거나 받아들인 스냅샷도 생기는 대로 보낸다. 받는 쪽은 서명, 서명자의 자격, 가진 변경과의 일치를 확인한다(Workspace.receiveSnap).
//   단계별  have {lazy: "YYYY-MM"}은 "내가 적지 않은 문서 가운데 이 달보다 앞의 지난 내용은 보내지 말라"는 뜻이다.
//           보내지 않은 문서는 def {d: [[문서, 달, 변경 수, 채널 ID?], …]}로 있다는 것만 알린다.
//           받는 쪽은 그 문서가 필요해지면 have {one: true}에 빈 끝을 적어 청한다(askDoc). 한 번 받은 문서는 그 뒤로 계속 맞춘다.
//   맞춰 보기  ow {o: 문서}로 채널 관리자의 스냅샷을 맞춰 볼 압축 전의 변경을 청하고(그 스냅샷에 담긴 변경을 다 갖지 못한 기기),
//           od {o, n: [스냅샷, …], r: [변경, …], more}로 답한다(가진 스냅샷, 따로 둔 낱개 변경, 지금의 낱개 변경). 범위가 없는 문서만 오간다.
//           받는 쪽은 청한 문서의 것만 모아 Workspace.verifyWith로 다시 확인한다(서명된 것이라 보낸 기기를 믿지 않는다).
//           oh {o: 문서}는 "이제 그 문서의 압축 전 변경을 가졌다"는 알림이다. 아직 맞춰 보지 못한 기기가 다시 청한다.
//   첨부    bw {h 해시, o 위치, n 길이}로 첨부 파일의 조각을 청하고, bd {h, o, d 바이트}나 bd {h, o, no: true}(없음)로 답한다.
//           서로 멤버임을 확인한 뒤에만 주고받는다. 받은 조각은 다 모아 해시를 확인한다(sync/blobs.ts).
//   비컨    eph {r: 서명한 봉투}. 입력 중·접속 중 알림(format/beacon.ts). 서로 멤버임을 확인한 뒤에만 주고받고 보관하지 않는다.
//           한 연결에서 10초에 40개를 넘으면 버린다(sync/beacons.ts가 서명과 멤버를 확인한다).
//
// y-protocols는 쓰지 않는다. 받은 변경은 서명, 체인, 권한을 확인한 뒤에만 보관한다(Workspace.receive).
// 멤버 목록을 아직 받지 못한 기기(참여 중)는 상대를 확인할 수 없으므로, 스스로 검증되는 관리 기록과 등록 기록만 받고
// 그것으로 상대가 멤버임을 확인한 뒤에 변경을 주고받는다.

import { AppError, isErrorCode, type ErrorCode } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'
import { eq, hex, short, verifySig } from '../format/crypto'
import { MAX_RECORD_BYTES, isBytes, isUint, sigInput, toCbor } from '../format/wire'
import { CHUNK_BYTES, MAX_BLOB_BYTES } from './blobs'
import { MAX_SNAP_BYTES, VERIFY_MAX_RAWS, docKey, type DeferredRow, type LocalDevice, type Workspace } from './workspace'

export interface Link {
  /** 연결 ID(로그와 전달 제외에 쓴다) */
  readonly id: string
  /** 이쪽이 건 연결인가 */
  readonly initiator: boolean
  /** 이 연결에만 있는 값(TLS 내보내기 값). 양쪽이 같아야 하고, 기기 키로 서명해 중간에서 가로챈 연결을 걸러 낸다 */
  readonly binding: Uint8Array
  /** 어떻게 알게 된 상대인가: in(받은 연결), list(주소 목록), lan(자동 탐색) */
  readonly via: string
  send(msg: Record<string, unknown>): void
  close(): void
  onMessage: (msg: unknown) => void
  onClose: (err?: AppError) => void
}

export type Range = [min: number, max: number]

export interface SessionHost {
  device: LocalDevice
  versions: { protocol: Range; format: Range }
  log: ModuleLogger
  now(): number
  /** 받은 연결이 말한 워크스페이스 */
  workspace(id: Uint8Array): Workspace | undefined
  /** 인사가 끝났다 */
  established(s: Session): void
  closed(s: Session): void
  /** 상태(동기화 끝남)가 바뀌었다 */
  progress?(s: Session): void
  /** 청한 첨부의 조각이 왔다. data가 null이면 상대에게 없다 */
  blobData?(s: Session, hash: string, offset: number, data: Uint8Array | null): void
  /** 상대가 멤버임을 확인했다 */
  trusted?(s: Session): void
  /** 비컨(입력 중·접속 중)이 왔다 */
  beacon?(s: Session, raw: Uint8Array): void
}

/** 인사를 끝내야 하는 시간 */
export const HELLO_TIMEOUT_MS = 10_000
/** 아무것도 보내지 않은 채 이만큼 지나면 ping */
export const PING_AFTER_MS = 20_000
/** 아무것도 받지 못한 채 이만큼 지나면 끊는다 */
export const DEAD_AFTER_MS = 60_000
const BATCH_BYTES = 256 * 1024
const BATCH_COUNT = 200
const HAVE_DOCS = 200
const REJ_PER_MINUTE = 30
const ASK_AGAIN_MS = 5000
/** 한 연결에서 받는 비컨: 이 시간에 이만큼까지 */
const BEACON_WINDOW_MS = 10_000
const BEACON_MAX = 40

const attInput = (binding: Uint8Array, ws: Uint8Array, initiator: boolean) => sigInput('tls', toCbor([binding, ws, initiator ? 0 : 1]))
const isRange = (v: unknown): v is Range => Array.isArray(v) && v.length === 2 && isUint(v[0]) && isUint(v[1]) && v[0] <= v[1]
const overlap = (a: Range, b: Range) => Math.max(a[0], b[0]) <= Math.min(a[1], b[1])
const isRaws = (v: unknown): v is Uint8Array[] => Array.isArray(v) && v.length <= 4096 && v.every((r) => isBytes(r) && r.length > 0 && r.length <= MAX_RECORD_BYTES)
const isSnaps = (v: unknown): v is Uint8Array[] => Array.isArray(v) && v.length <= 256 && v.every((r) => isBytes(r) && r.length > 0 && r.length <= MAX_SNAP_BYTES)
const SEG = /^\d{4}-\d{2}$/
const DEF_ROWS = 2000

export class Session {
  state: 'hello' | 'open' | 'closed' = 'hello'
  ws?: Workspace
  peer?: Uint8Array
  peerHex = ''
  /** 상대가 이 워크스페이스의 멤버임을 확인했는가 */
  trusted = false
  /** 상대가 가진 것을 다 보냈다고 했는가 */
  synced = false
  /** 자기 자신에게 건 연결이었다 */
  self = false
  /** 이쪽이 끊은 사유 */
  closeCode?: ErrorCode
  /** 상대가 알려 준 끊는 사유 */
  remoteCode?: ErrorCode
  private haveSent = false
  private memSent = false
  private chansSent = false
  /** 멤버 목록이 없을 때 상대가 내민 등록 기록. 목록을 받은 뒤에 확인한다 */
  private peerReg?: Uint8Array
  /** 멤버 목록은 받았는데 상대의 등록을 아직 확인하지 못한 시각 */
  private unsureSince?: number
  private readonly theirs = new Map<string, Map<string, number>>()
  private readonly asked = new Map<string, number>()
  /** 상대의 have를 다 받았고 아직 답하지 않았다 */
  private haveAsked?: { only?: string; lazy?: string }
  /** 상대가 보내지 않고 미뤘다고 알려 준 문서. 필요해지면 이 상대에게 청한다 */
  private readonly deferredHere = new Set<string>()
  /** 맞춰 보려고 청한 문서와 그동안 받은 것(hex) */
  private readonly verifying = new Map<string, { snaps: Uint8Array[]; raws: Uint8Array[]; bytes: number; over?: true }>()
  private rejWindow = 0
  private rejCount = 0
  private readonly created: number
  private lastRecv: number
  private lastSent: number
  private off?: () => void

  constructor(
    readonly link: Link,
    private readonly host: SessionHost,
    ws?: Workspace,
  ) {
    this.ws = ws
    this.created = this.lastRecv = this.lastSent = host.now()
    link.onMessage = (m) => this.onMessage(m)
    link.onClose = (err) => this.onLinkClose(err)
  }

  get id() {
    return this.link.id
  }

  start(): void {
    if (this.link.initiator) this.sendHello()
  }

  // ---------------------------------------------------------------------------------------------
  // 보내기
  // ---------------------------------------------------------------------------------------------

  private send(msg: Record<string, unknown>) {
    if (this.state === 'closed') return
    this.lastSent = this.host.now()
    this.link.send(msg)
  }

  private sendHello() {
    const ws = this.ws!
    const { protocol, format } = this.host.versions
    const reg = ws.ownReg()
    this.send({
      t: 'hello',
      p: protocol,
      f: format,
      ws: ws.id,
      dev: this.host.device.publicKey,
      sig: this.host.device.sign(attInput(this.link.binding, ws.id, this.link.initiator)),
      ...(reg ? { reg } : {}),
    })
  }

  private sendMem() {
    const ws = this.ws!
    const n = ws.members.length
    this.memSent = true
    this.send({ t: 'mem', n, tip: n ? ws.members.hashAt(n)! : null, regs: ws.members.regIds().map((h) => Buffer.from(h, 'hex')) })
  }

  /** 상대 기기의 사용자가 그 채널에 지금 있는가(변경과 키를 보내도 되는가) */
  private readonly canSee = (scope: string) => this.ws!.sharesChannel(scope, this.peer!, 'docs')

  /** 아직 받지 못한 키를 청한다 */
  private askKeys() {
    if (!this.trusted || this.state !== 'open') return
    const want = this.ws!.missingKeys().slice(0, 500)
    if (want.length === 0) return
    this.askOnce(`kw:${want.length}:${want.map(([s, e]) => `${s ? short(s) : ''}${e}`).join(',').slice(0, 300)}`, () => this.send({ t: 'kw', k: want }))
  }

  /** 둘 다 들어 있는 비공개 채널의 관리 기록을 견준다 */
  private sendChans() {
    if (!this.trusted || this.state !== 'open') return
    const c = this.ws!.chanTips(this.peer!)
    this.chansSent = true
    this.send({ t: 'chs', c })
  }

  /** 가진 문서와 마지막 일련번호를 알린다. 상대가 멤버임을 확인한 뒤에만 보낸다. */
  private maybeHave() {
    const ws = this.ws!
    if (this.haveSent || !this.trusted || this.state !== 'open' || ws.members.length === 0) return
    this.haveSent = true
    // 채널의 관리 기록과 키가 변경보다 먼저 오가게 한다
    this.sendChans()
    this.askKeys()
    const all = ws.have(undefined, this.canSee)
    const lazy = ws.lazyFrom()
    for (let i = 0; i === 0 || i < all.length; i += HAVE_DOCS) this.send({ t: 'have', d: all.slice(i, i + HAVE_DOCS), more: i + HAVE_DOCS < all.length, lazy })
  }

  private sendRaws(t: 'adm' | 'reg' | 'chgs' | 'snap', raws: Uint8Array[]) {
    let batch: Uint8Array[] = []
    let bytes = 0
    for (const raw of raws) {
      if (batch.length && (bytes + raw.length > BATCH_BYTES || batch.length >= BATCH_COUNT)) {
        this.send({ t, r: batch })
        batch = []
        bytes = 0
      }
      batch.push(raw)
      bytes += raw.length
    }
    if (batch.length) this.send({ t, r: batch })
  }

  /** 새 변경을 전한다(상대가 멤버일 때만, 비공개 채널의 것은 상대가 그 채널에 있을 때만) */
  pushChange(raw: Uint8Array, scope?: Uint8Array): void {
    if (this.state !== 'open' || !this.trusted || !this.haveSent) return
    if (scope && !this.canSee(hex(scope))) return
    this.send({ t: 'chgs', r: [raw] })
  }
  /** 새 스냅샷을 전한다(변경과 같은 조건) */
  pushSnap(raw: Uint8Array, scope?: Uint8Array): void {
    if (this.state !== 'open' || !this.trusted || !this.haveSent) return
    if (scope && !this.canSee(hex(scope))) return
    this.send({ t: 'snap', r: [raw] })
  }
  /** 채널 관리자의 스냅샷을 맞춰 볼 압축 전의 변경을 청한다. 상대가 가졌다고 알려 왔으면(now) 바로 청한다 */
  askVerify(doc: Uint8Array, now = false): void {
    if (this.state !== 'open' || !this.trusted || !this.haveSent) return
    const k = hex(doc)
    const ask = () => {
      if (this.verifying.has(k) || this.verifying.size >= 64) return
      this.verifying.set(k, { snaps: [], raws: [], bytes: 0 })
      this.send({ t: 'ow', o: doc })
    }
    if (now) ask()
    else this.askOnce(`ow:${k}`, ask)
  }
  /** 압축 전의 변경을 이제 가졌다고 알린다 */
  pushMaterial(doc: Uint8Array): void {
    if (this.state !== 'open' || !this.trusted || !this.haveSent) return
    this.send({ t: 'oh', o: doc })
  }

  private onVerifyWant(m: Record<string, unknown>) {
    if (!isBytes(m.o, 16)) return this.fail('NET-0005', { reason: 'field', t: 'ow' })
    if (!this.trusted) return
    const doc = m.o
    const mat = this.ws!.verifyMaterial(doc) ?? { snaps: [], raws: [] }
    // 스냅샷을 먼저, 변경은 한 메시지에 담을 만큼씩 나눠 보낸다. 마지막 것에 more: false
    const batches: Uint8Array[][] = []
    let batch: Uint8Array[] = []
    let bytes = 0
    for (const raw of mat.raws) {
      if (batch.length && (bytes + raw.length > BATCH_BYTES || batch.length >= BATCH_COUNT)) {
        batches.push(batch)
        batch = []
        bytes = 0
      }
      batch.push(raw)
      bytes += raw.length
    }
    if (batch.length || batches.length === 0) batches.push(batch)
    batches.forEach((r, i) => this.send({ t: 'od', o: doc, n: i === 0 ? mat.snaps.slice(0, 64) : [], r, more: i < batches.length - 1 }))
  }

  private onVerifyData(m: Record<string, unknown>) {
    if (!isBytes(m.o, 16) || !(Array.isArray(m.n) && m.n.length <= 64 && isSnaps(m.n)) || !isRaws(m.r) || typeof m.more !== 'boolean') return this.fail('NET-0005', { reason: 'field', t: 'od' })
    if (!this.trusted) return
    const k = hex(m.o)
    const buf = this.verifying.get(k)
    // 청하지 않은 문서의 것은 받지 않는다(메모리에 쌓지 않는다)
    if (!buf) return
    const add = (m.n as Uint8Array[]).reduce((n, r) => n + r.length, 0) + m.r.reduce((n, r) => n + r.length, 0)
    if (buf.over || buf.raws.length + m.r.length > VERIFY_MAX_RAWS || buf.bytes + add > 64 << 20) buf.over = true
    else {
      buf.snaps.push(...(m.n as Uint8Array[]))
      buf.raws.push(...m.r)
      buf.bytes += add
    }
    if (m.more) return
    this.verifying.delete(k)
    this.ws!.verifyWith(m.o, buf.snaps, buf.raws, this.id)
  }

  /** 이 상대가 그 문서를 미뤄 두었는가 */
  defers(doc: Uint8Array, scope?: Uint8Array): boolean {
    return this.state === 'open' && this.trusted && this.deferredHere.has(docKey(doc, scope))
  }
  /** 미뤄 둔 문서 하나를 처음부터 청한다 */
  askDoc(doc: Uint8Array, scope?: Uint8Array): void {
    if (this.state !== 'open' || !this.trusted) return
    this.send({ t: 'have', d: [scope ? [doc, [], scope] : [doc, []]], more: false, one: true })
  }
  /** 새 관리 기록을 전한다. 비공개 채널의 것은 상대의 사용자가 그 채널에 든 적이 있을 때만(빠졌다는 것도 알아야 한다) */
  pushAdmin(raw: Uint8Array, scope?: Uint8Array): void {
    if (this.state !== 'open' || !this.memSent) return
    if (scope && !(this.trusted && this.chansSent && this.ws!.sharesChannel(hex(scope), this.peer!, 'records'))) return
    this.send({ t: 'adm', r: [raw] })
  }
  pushReg(raw: Uint8Array): void {
    if (this.state === 'open' && this.memSent) this.send({ t: 'reg', r: [raw] })
  }

  private becameTrusted() {
    // 관리자 기기와 이어졌으면 그 시각을 적어 둔다(오래 보이지 않으면 워크스페이스 설정 창이 알린다)
    if (this.ws && this.peerHex) this.ws.noteSeen(this.peerHex)
    this.host.trusted?.(this)
    const early = this.earlyBeacons
    this.earlyBeacons = []
    for (const r of early) this.onBeacon({ r })
  }

  /** 비컨을 전한다(상대가 멤버일 때만, 비공개 채널의 것은 상대가 그 채널에 있을 때만) */
  pushBeacon(raw: Uint8Array, scope?: string): void {
    if (this.state !== 'open' || !this.trusted) return
    if (scope && !this.canSee(scope)) return
    this.send({ t: 'eph', r: raw })
  }

  private beaconWindow = { from: 0, n: 0 }
  /** 상대를 확인하기 전에 온 비컨(확인하면 처리한다. 상대가 먼저 확인하고 인사로 보낸 것) */
  private earlyBeacons: Uint8Array[] = []
  private onBeacon(m: Record<string, unknown>) {
    if (!(m.r instanceof Uint8Array)) return
    if (!this.trusted) {
      if (this.earlyBeacons.length < 4) this.earlyBeacons.push(m.r)
      return
    }
    const now = this.host.now()
    if (now - this.beaconWindow.from > BEACON_WINDOW_MS) this.beaconWindow = { from: now, n: 0 }
    if (++this.beaconWindow.n > BEACON_MAX) {
      if (this.beaconWindow.n === BEACON_MAX + 1) this.host.log.warn('beacon.rejected', { code: 'SYNC-0118', reason: 'rate', conn: this.id })
      return
    }
    this.host.beacon?.(this, m.r)
  }

  /** 첨부 파일을 주고받을 수 있는 상대인가 */
  get canBlob(): boolean {
    return this.state === 'open' && this.trusted
  }

  /** 첨부의 조각을 청한다 */
  wantBlob(hash: Uint8Array, offset: number, length: number): void {
    if (this.canBlob) this.send({ t: 'bw', h: hash, o: offset, n: length })
  }

  /** 가진 것을 다시 맞춰 본다(주기적으로, 빠진 것이 있을 때) */
  resync(): void {
    if (this.state !== 'open') return
    this.sendMem()
    this.haveSent = false
    this.asked.clear()
    this.maybeHave()
  }

  private askOnce(key: string, fn: () => void) {
    const now = this.host.now()
    if (now - (this.asked.get(key) ?? -Infinity) < ASK_AGAIN_MS) return
    if (this.asked.size > 2000) this.asked.clear()
    this.asked.set(key, now)
    fn()
  }

  // ---------------------------------------------------------------------------------------------
  // 끊기
  // ---------------------------------------------------------------------------------------------

  /** 사유 코드를 상대에게 알리고 끊는다 */
  fail(code: ErrorCode, ctx: Record<string, unknown> = {}): void {
    if (this.state === 'closed') return
    this.closeCode = code
    this.host.log.warn('peer.refused', { code, conn: this.id, via: this.link.via, peer: this.peer && short(this.peer), ws: this.ws && short(this.ws.id), ...ctx })
    this.link.send({ t: 'bye', code })
    this.end()
  }

  /** 알리지 않고 끊는다(겹친 연결, 앱 종료) */
  close(): void {
    this.end()
  }

  private end() {
    if (this.state === 'closed') return
    this.state = 'closed'
    this.off?.()
    this.link.close()
    this.host.closed(this)
  }

  private onLinkClose(err?: AppError) {
    if (this.state === 'closed') return
    if (err) {
      this.closeCode = err.code
      this.host.log.warn('peer.refused', { code: err.code, conn: this.id, via: this.link.via, peer: this.peer && short(this.peer), ...err.context })
    }
    this.state = 'closed'
    this.off?.()
    this.host.closed(this)
  }

  /** 주기적으로 불린다: 인사 시간 초과, 응답 없음, ping */
  tick(now: number): void {
    if (this.state === 'closed') return
    if (this.state === 'hello' && now - this.created > HELLO_TIMEOUT_MS) return this.fail('NET-0006', {})
    if (this.unsureSince !== undefined && now - this.unsureSince > HELLO_TIMEOUT_MS) return this.fail('NET-0007', {})
    if (now - this.lastRecv > DEAD_AFTER_MS) return this.fail('NET-0009', {})
    if (this.state === 'open' && now - this.lastSent > PING_AFTER_MS) this.send({ t: 'ping' })
  }

  /** 멤버 목록이 바뀌었다: 상대가 여전히 멤버인지 다시 본다 */
  recheck(): void {
    if (this.state !== 'open' || !this.ws || !this.peer) return
    const ws = this.ws
    if (ws.members.length === 0) return
    if (!this.trusted && this.peerReg) {
      ws.receiveReg(this.peerReg, { offered: true, from: this.id })
      this.peerReg = undefined
    }
    const no = this.peerProblem()
    if (no === 'NET-0007' && !this.trusted) {
      // 상대의 등록을 뒷받침하는 기록이 아직 오는 중일 수 있다. 조금 기다렸다가 끊는다(tick)
      this.unsureSince ??= this.host.now()
      return
    }
    if (no) return this.fail(no, {})
    this.unsureSince = undefined
    const was = this.trusted
    this.trusted = true
    if (!was) this.becameTrusted()
    this.maybeHave()
    this.answerHave()
  }

  private peerProblem(): ErrorCode | undefined {
    const m = this.ws!.members
    const S = m.latest()
    const info = m.device(this.peer!)
    if (!S || !info) return 'NET-0007'
    if (S.revoked.has(this.peerHex) || S.removed.has(info.user)) return 'NET-0008'
    return undefined
  }

  // ---------------------------------------------------------------------------------------------
  // 받기
  // ---------------------------------------------------------------------------------------------

  private onMessage(msg: unknown) {
    if (this.state === 'closed') return
    this.lastRecv = this.host.now()
    if (typeof msg !== 'object' || msg === null || Array.isArray(msg) || msg instanceof Uint8Array) return this.fail('NET-0005', { reason: 'shape' })
    const m = msg as Record<string, unknown>
    const t = typeof m.t === 'string' ? m.t.slice(0, 8) : ''
    if (t === 'bye') return this.onBye(m)
    if (t === 'hello') return this.onHello(m)
    if (this.state !== 'open') return this.fail('NET-0005', { reason: 'order', t })
    switch (t) {
      case 'ping':
        return this.send({ t: 'pong' })
      case 'pong':
        return
      case 'mem':
        return this.onMem(m)
      case 'need':
        return this.onNeed(m)
      case 'chs':
        return this.onChans(m)
      case 'kw':
        return this.onKeyWant(m)
      case 'kd':
        return this.onKeyData(m)
      case 'adm':
        return this.onAdm(m)
      case 'reg':
        return this.onReg(m)
      case 'have':
        return this.onHave(m)
      case 'chgs':
        return this.onChgs(m)
      case 'snap':
        return this.onSnap(m)
      case 'def':
        return this.onDef(m)
      case 'done':
        if (!this.synced) {
          this.synced = true
          this.host.progress?.(this)
          // 맞춰 보지 못한 채널 관리자의 스냅샷이 있으면 압축 전의 변경을 청한다
          for (const doc of this.ws!.unverifiedDocs()) this.askVerify(doc)
        }
        return
      case 'ow':
        return this.onVerifyWant(m)
      case 'oh':
        if (!isBytes(m.o, 16)) return this.fail('NET-0005', { reason: 'field', t: 'oh' })
        if (this.trusted && this.ws!.unverifiedDocs().some((d) => eq(d, m.o as Uint8Array))) this.askVerify(m.o, true)
        return
      case 'od':
        return this.onVerifyData(m)
      case 'rej':
        return this.onRej(m)
      case 'bw':
        return this.onBlobWant(m)
      case 'bd':
        return this.onBlobData(m)
      case 'eph':
        return this.onBeacon(m)
      default:
        // 모르는 종류는 넘긴다(새 버전이 더한 메시지)
        return
    }
  }

  private onBye(m: Record<string, unknown>) {
    const code = typeof m.code === 'string' && isErrorCode(m.code) ? m.code : undefined
    this.remoteCode = code
    this.host.log.warn('peer.disconnected', { code: 'SYNC-0303', conn: this.id, via: this.link.via, remote: code, peer: this.peer && short(this.peer), ws: this.ws && short(this.ws.id) })
    // 참여 중인데 상대가 등록을 받아 주지 않았다: 암호가 틀렸거나 초대 코드가 옛것이다
    if (code === 'NET-0007' && this.ws) this.ws.refused(code)
    this.end()
  }

  private onHello(m: Record<string, unknown>) {
    if (this.state !== 'hello' || this.peer) return this.fail('NET-0005', { reason: 'order', t: 'hello' })
    if (!isBytes(m.ws, 16) || !isBytes(m.dev, 32) || !isBytes(m.sig, 64) || !isRange(m.p) || !isRange(m.f)) return this.fail('NET-0005', { reason: 'field', t: 'hello' })
    if (m.reg !== undefined && !(isBytes(m.reg) && m.reg.length <= MAX_RECORD_BYTES)) return this.fail('NET-0005', { reason: 'field', t: 'hello' })
    const { protocol, format } = this.host.versions
    if (!overlap(m.p, protocol)) return this.fail('SYNC-0301', { what: 'protocol', theirs: m.p[1], ours: protocol[1] })
    if (!overlap(m.f, format)) return this.fail('SYNC-0301', { what: 'format', theirs: m.f[1], ours: format[1] })
    const ws = this.link.initiator ? this.ws : this.host.workspace(m.ws)
    if (!ws || !eq(ws.id, m.ws)) return this.fail('SYNC-0302', {})
    this.ws = ws
    if (eq(m.dev, this.host.device.publicKey)) {
      this.self = true
      return this.end()
    }
    this.peer = m.dev
    this.peerHex = hex(m.dev)
    // 상대는 자기 역할(건 쪽인지 받은 쪽인지)로 서명했다
    if (!verifySig(m.dev, attInput(this.link.binding, ws.id, !this.link.initiator), m.sig)) return this.fail('NET-0003', {})

    if (ws.members.length > 0) {
      if (m.reg) ws.receiveReg(m.reg, { offered: true, from: this.id })
      const no = this.peerProblem()
      if (no) return this.fail(no, {})
      this.trusted = true
    } else this.peerReg = m.reg
    if (!this.link.initiator) this.sendHello()
    this.state = 'open'
    this.host.established(this)
    if ((this.state as string) !== 'open') return // 겹친 연결이라 닫혔다
    this.host.log.info('peer.connected', { conn: this.id, via: this.link.via, peer: short(m.dev), ws: short(ws.id), trusted: this.trusted })
    this.sendMem()
    if (this.trusted) this.becameTrusted()
    this.maybeHave()
  }

  private onMem(m: Record<string, unknown>) {
    if (!isUint(m.n) || !(m.tip === null || isBytes(m.tip, 32)) || !Array.isArray(m.regs) || m.regs.length > 100_000 || !m.regs.every((h) => isBytes(h, 32)))
      return this.fail('NET-0005', { reason: 'field', t: 'mem' })
    const members = this.ws!.members
    const mine = members.length
    const records = members.records()
    // 상대의 체인이 짧으면 모자란 부분을, 같은 길이인데 끝이 다르면(갈래) 전부를 보낸다. 상대가 더 길면 상대가 보낸다
    if (m.n < mine) this.sendRaws('adm', records.slice(m.n))
    else if (m.n === mine && mine > 0 && !(m.tip && eq(m.tip, members.hashAt(mine)!))) this.sendRaws('adm', records)
    const has = new Set((m.regs as Uint8Array[]).map((h) => hex(h)))
    const regs: Uint8Array[] = []
    for (const id of members.regIds()) if (!has.has(id)) regs.push(members.regRaw(id)!)
    if (regs.length) this.sendRaws('reg', regs)
    this.maybeHave()
  }

  private onNeed(m: Record<string, unknown>) {
    if (m.s === undefined) return this.sendRaws('adm', this.ws!.members.records())
    if (!isBytes(m.s, 16)) return this.fail('NET-0005', { reason: 'field', t: 'need' })
    if (this.trusted && this.ws!.sharesChannel(hex(m.s), this.peer!, 'records')) this.sendRaws('adm', this.ws!.chanRecords(m.s))
  }

  private onChans(m: Record<string, unknown>) {
    if (!Array.isArray(m.c) || m.c.length > 10_000 || !m.c.every((r) => Array.isArray(r) && isBytes(r[0], 16) && isUint(r[1]) && isBytes(r[2], 32)))
      return this.fail('NET-0005', { reason: 'field', t: 'chs' })
    if (!this.trusted) return
    const ws = this.ws!
    const theirs = new Map((m.c as [Uint8Array, number, Uint8Array][]).map(([id, n, tip]) => [hex(id), { n, tip }]))
    // 상대의 것이 짧으면 모자란 부분을, 같은 길이인데 끝이 다르면(갈래) 전부를, 상대에게 없으면 전부를 보낸다. 상대가 더 길면 상대가 보낸다
    for (const [id, n, tip] of ws.chanTips(this.peer!)) {
      const t = theirs.get(hex(id))
      const records = ws.chanRecords(id)
      if (!t) this.sendRaws('adm', records)
      else if (t.n < n) this.sendRaws('adm', records.slice(t.n))
      else if (t.n === n && !eq(t.tip, tip)) this.sendRaws('adm', records)
    }
  }

  private onKeyWant(m: Record<string, unknown>) {
    if (!Array.isArray(m.k) || m.k.length > 1000 || !m.k.every((r) => Array.isArray(r) && (r[0] === null || isBytes(r[0], 16)) && isUint(r[1]) && r[1] >= 1))
      return this.fail('NET-0005', { reason: 'field', t: 'kw' })
    if (!this.trusted) return
    const k = this.ws!.keysFor(this.peer!, m.k as [Uint8Array | null, number][])
    if (k.length) this.send({ t: 'kd', k })
  }

  private onKeyData(m: Record<string, unknown>) {
    if (!Array.isArray(m.k) || m.k.length > 1000 || !m.k.every((r) => Array.isArray(r) && (r[0] === null || isBytes(r[0], 16)) && isUint(r[1]) && r[1] >= 1 && isBytes(r[2]) && r[2].length <= 256))
      return this.fail('NET-0005', { reason: 'field', t: 'kd' })
    if (!this.trusted) return
    this.ws!.acceptKeys(m.k as [Uint8Array | null, number, Uint8Array][], this.id)
  }

  private onAdm(m: Record<string, unknown>) {
    if (!isRaws(m.r)) return this.fail('NET-0005', { reason: 'field', t: 'adm' })
    let gap = false
    let fork = false
    for (const raw of m.r) {
      const r = this.ws!.receiveAdmin(raw, this.id)
      if (r.scope) {
        // 비공개 채널의 관리 기록: 앞 기록이 없거나 갈라졌으면 그 채널의 체인을 처음부터 청하고, 워크스페이스 기록이 모자라면 멤버 목록을 맞춘다
        const scope = r.scope
        if (r.status === 'pending' && r.code === 'MEMBER-0112') this.askOnce('mem', () => this.sendMem())
        else if (r.status === 'pending' || (r.status === 'rejected' && r.code === 'MEMBER-0104'))
          this.askOnce(`chan:${hex(scope)}`, () => {
            if (r.status === 'rejected' && this.ws!.sharesChannel(hex(scope), this.peer!, 'records')) this.sendRaws('adm', this.ws!.chanRecords(scope))
            this.send({ t: 'need', s: scope })
          })
        continue
      }
      if (r.status === 'pending') gap = true
      else if (r.status === 'rejected' && r.code === 'MEMBER-0104') fork = true
    }
    // 앞 기록이 없다: 체인을 처음부터 달라고 한다
    if (gap) this.askOnce('adm', () => this.send({ t: 'need' }))
    // 체인이 갈라졌는데 길이가 달라 mem으로는 드러나지 않았다(한쪽이 갈라진 뒤에 기록을 더 썼다).
    // 서로의 체인을 통째로 견주어야 남을 갈래가 정해진다: 이쪽 것을 보내고 상대 것도 달라고 한다
    if (fork)
      this.askOnce('fork', () => {
        this.sendRaws('adm', this.ws!.members.records())
        this.send({ t: 'need' })
      })
    this.recheck()
    // 새 키 교체 기록이 왔으면 이 기기가 받지 못한 키를 청한다
    this.askKeys()
  }

  private onReg(m: Record<string, unknown>) {
    if (!isRaws(m.r)) return this.fail('NET-0005', { reason: 'field', t: 'reg' })
    for (const raw of m.r) this.ws!.receiveReg(raw, { from: this.id })
    this.recheck()
  }

  private onHave(m: Record<string, unknown>) {
    if (!Array.isArray(m.d) || m.d.length > 10_000 || typeof m.more !== 'boolean') return this.fail('NET-0005', { reason: 'field', t: 'have' })
    if (this.theirs.size + m.d.length > 50_000) return this.fail('NET-0005', { reason: 'size', t: 'have' })
    for (const row of m.d) {
      if (!Array.isArray(row) || !isBytes(row[0], 16) || !Array.isArray(row[1]) || !(row[2] === undefined || isBytes(row[2], 16))) return this.fail('NET-0005', { reason: 'field', t: 'have' })
      const tips = new Map<string, number>()
      for (const tip of row[1]) {
        if (!Array.isArray(tip) || !isBytes(tip[0], 32) || !isUint(tip[1])) return this.fail('NET-0005', { reason: 'field', t: 'have' })
        tips.set(hex(tip[0]), tip[1])
      }
      this.theirs.set(docKey(row[0], row[2]), tips)
    }
    if (m.more) return
    // 문서 하나만 물었으면 그 문서만 답한다
    const first = m.d[0] as [Uint8Array, unknown, Uint8Array?]
    const only = m.one === true && m.d.length === 1 ? docKey(first[0], first[2]) : undefined
    this.haveAsked = { only, lazy: !only && typeof m.lazy === 'string' && SEG.test(m.lazy) ? m.lazy : undefined }
    this.answerHave()
  }

  /** 상대가 알려 준 것과 견주어 상대에게 없는 변경을 보낸다. 상대가 멤버임을 확인하기 전이면 확인될 때까지 미룬다. */
  private answerHave() {
    if (!this.haveAsked || !this.trusted || this.state !== 'open') return
    const { only, lazy } = this.haveAsked
    this.haveAsked = undefined
    const out = this.ws!.missingFor(this.theirs, { only, canSee: this.canSee, lazy })
    this.theirs.clear()
    // 스냅샷이 먼저 가야 그 뒤의 변경이 이어진다
    this.sendRaws('snap', out.snaps)
    this.sendRaws('chgs', out.raws)
    for (let i = 0; i < out.deferred.length; i += DEF_ROWS) this.send({ t: 'def', d: out.deferred.slice(i, i + DEF_ROWS) })
    if (!only) this.send({ t: 'done' })
  }

  private onSnap(m: Record<string, unknown>) {
    if (!isSnaps(m.r)) return this.fail('NET-0005', { reason: 'field', t: 'snap' })
    if (!this.trusted) return
    const ws = this.ws!
    for (const raw of m.r) {
      const r = ws.receiveSnap(raw, this.id)
      // SYNC-0208(노트·채널을 아직 모름)은 이어서 오는 변경으로 풀린다
      if (r.status !== 'pending' || r.code === 'SYNC-0208') continue
      if (r.code === 'SYNC-0115') this.askKeys()
      else if (r.scope) {
        const scope = r.scope
        this.askOnce(`chan:${hex(scope)}`, () => this.send({ t: 'need', s: scope }))
      } else this.askOnce('mem', () => this.sendMem())
    }
  }

  /** 상대가 보내지 않고 미룬 문서의 목록 */
  private onDef(m: Record<string, unknown>) {
    if (!Array.isArray(m.d) || m.d.length > DEF_ROWS) return this.fail('NET-0005', { reason: 'field', t: 'def' })
    const rows: DeferredRow[] = []
    for (const row of m.d) {
      if (!Array.isArray(row) || !isBytes(row[0], 16) || typeof row[1] !== 'string' || !SEG.test(row[1]) || !isUint(row[2]) || !(row[3] === undefined || isBytes(row[3], 16)))
        return this.fail('NET-0005', { reason: 'field', t: 'def' })
      rows.push(row[3] ? [row[0], row[1], row[2], row[3]] : [row[0], row[1], row[2]])
    }
    if (!this.trusted) return
    if (this.deferredHere.size + rows.length > 100_000) this.deferredHere.clear()
    for (const [doc, , , scope] of rows) this.deferredHere.add(docKey(doc, scope))
    this.ws!.noteDeferred(rows)
  }

  private onChgs(m: Record<string, unknown>) {
    if (!isRaws(m.r)) return this.fail('NET-0005', { reason: 'field', t: 'chgs' })
    if (!this.trusted) return
    const ws = this.ws!
    for (const raw of m.r) {
      const r = ws.receive(raw, this.id)
      if (r.status === 'pending') {
        // 앞 변경이 빠졌으면 그 문서를, 멤버 기록이 빠졌으면 멤버 목록을 다시 맞춘다
        if (r.code === 'SYNC-0103') {
          const { doc, scope } = r
          this.askOnce(`doc:${docKey(doc, scope)}`, () => {
            const mine = ws.have({ doc, scope })
            this.send({ t: 'have', d: mine.length ? mine : [scope ? [doc, [], scope] : [doc, []]], more: false, one: true })
          })
        } else if (r.code === 'SYNC-0115') this.askKeys()
        else if (r.scope && r.code === 'SYNC-0110') {
          // 그 채널의 관리 기록이 모자란다
          const scope = r.scope
          this.askOnce(`chan:${hex(scope)}`, () => this.send({ t: 'need', s: scope }))
        } else this.askOnce('mem', () => this.sendMem())
      } else if (r.status === 'rejected' && r.head) this.sendRej(r.code, r.head)
    }
  }

  /** 거부한 변경의 사유를 전해 준 기기에 알린다. 보낸 쪽이 자기 로그에서 같은 작업 ID로 찾을 수 있다. */
  private sendRej(code: ErrorCode, head: { doc: Uint8Array; dev: Uint8Array; seq: number; op?: string }) {
    const now = this.host.now()
    if (now - this.rejWindow > 60_000) {
      this.rejWindow = now
      this.rejCount = 0
    }
    if (++this.rejCount > REJ_PER_MINUTE) return
    this.send({ t: 'rej', doc: head.doc, dev: head.dev, seq: head.seq, code, ...(head.op ? { op: head.op } : {}) })
  }

  private onBlobWant(m: Record<string, unknown>) {
    if (!isBytes(m.h, 32) || !isUint(m.o) || m.o > MAX_BLOB_BYTES || !isUint(m.n) || m.n < 1 || m.n > CHUNK_BYTES) return this.fail('NET-0005', { reason: 'field', t: 'bw' })
    if (!this.trusted) return
    const d = this.ws!.blobs.read(hex(m.h), m.o, m.n)
    this.send(d && d.length > 0 ? { t: 'bd', h: m.h, o: m.o, d } : { t: 'bd', h: m.h, o: m.o, no: true })
  }

  private onBlobData(m: Record<string, unknown>) {
    const none = m.no === true
    if (!isBytes(m.h, 32) || !isUint(m.o) || (!none && !(isBytes(m.d) && m.d.length > 0 && m.d.length <= CHUNK_BYTES))) return this.fail('NET-0005', { reason: 'field', t: 'bd' })
    if (!this.trusted) return
    this.host.blobData?.(this, hex(m.h), m.o, none ? null : (m.d as Uint8Array))
  }

  private onRej(m: Record<string, unknown>) {
    if (!isBytes(m.doc, 16) || !isBytes(m.dev, 32) || !isUint(m.seq) || typeof m.code !== 'string' || !isErrorCode(m.code)) return this.fail('NET-0005', { reason: 'field', t: 'rej' })
    const ws = this.ws!
    ws.counters.peerRejected++
    this.host.log.warn('sync.peer.rejected', {
      remote: m.code,
      conn: this.id,
      ws: short(ws.id),
      peer: short(this.peer!),
      doc: short(m.doc),
      dev: short(m.dev),
      seq: m.seq,
      mine: eq(m.dev, this.host.device.publicKey),
      opId: typeof m.op === 'string' ? m.op.slice(0, 32) : undefined,
    })
  }
}
