// 멤버 목록: 관리 기록과 등록 기록 두 가지로 이루어진다.
//
// 관리 기록(adm)  관리자 기기 한 곳에서만 쓰는 한 줄짜리 체인. 일련번호와 직전 기록 해시로 잇는다.
//                 역할 변경, 내보내기, 기기 폐기, 예비 관리자 지정, 이양, 인수, 복구, 가입 암호 교체, 키 교체를 담는다.
//                 "멤버 목록 위치"는 이 체인의 일련번호다. 변경의 m 필드가 이 값을 가리킨다.
// 등록 기록(reg)  기기가 스스로 쓰는 기록. 기기 하나를 사용자 하나에 묶는다. 순서가 없다.
//                 각 기기가 자기 것만 쓰므로 동시에 등록해도 순서를 정할 필요가 없다.
//
// 사용자는 복구 키의 공개 키로 식별한다. 기기는 기기 공개 키로 식별한다.
//
// 등록 기록이 유효하려면
//   묶기   복구 키의 서명('r') 또는 같은 사용자의 기존 기기의 서명('d')이 있어야 한다.
//   가입   그 사용자의 등록 기록 중 하나에 가입 확인이 있어야 한다. 사내 단계에서는 그룹 암호에서 만든 가입 키의 서명('pw')이다.
//          외부 단계에서는 관리자가 서명한 초대('inv')로 바뀐다. 기록의 모양은 그대로다.
//   관리자가 인정(ack)한 등록 기록은 위 조건을 다시 따지지 않는다. 가입 암호를 바꾸거나 기기를 폐기해도 인정된 등록은 남는다.
//
// 권한 판단(변경 하나에 대해, 모든 피어가 같은 관리 기록 체인을 가지면 같은 결론을 낸다)
//   1. 서명 기기의 유효한 등록 기록이 있는가                         없으면 SYNC-0113(나중에 다시 확인)
//   2. 변경에 적힌 위치 m이 가진 체인 안에 있는가                    뒤면 SYNC-0110(나중에 다시 확인)
//   3. 위치 m에서 그 기기가 폐기되지 않았고 사용자가 쓸 수 있는가    아니면 SYNC-0106
//   4. 마지막 인정 변경보다 뒤의 변경이면 m이 그 기록의 위치 이상인가 아니면 SYNC-0105
//      (권한을 잃은 기기가 예전 위치를 적어 계속 쓰는 것을 막는다. 역할이 다시 올라가면 새 위치를 적어 이어 쓴다.)
//
// 갈래: 같은 일련번호에 기록이 둘이면 복구 > 인수 > 그 밖의 순으로 하나만 남긴다. 밀려난 기록과 그 뒤는 버린다.
//
// 키 교체(rekey): 내용을 암호화하는 키의 세대를 하나 올린다. 새 키를 그때의 기기마다 그 기기의 X25519 키(등록 기록의 e)로 감싸 싣는다.
//   id는 키를 드러내지 않고 견주는 값(crypto.ts의 keyId)이다. 기록에 실리지 않은 기기(나중에 등록한 기기)는 키를 가진 다른 멤버에게서
//   받고, 받은 키가 이 값과 맞는지 확인한다. 워크스페이스의 키는 관리자 기기가, 비공개 채널의 키는 채널 관리자가 바꾼다.
// 비공개 채널의 관리 기록(s가 있는 기록)은 m에 쓸 때 본 워크스페이스 관리 기록의 위치를 적는다.
//   쓴 기기가 그 위치에서 멤버였는지를 그 위치의 상태로 판단하므로, 나중에 그 기기가 폐기돼도 판단이 달라지지 않는다.

import { AppError } from '../../shared/codes'
import type { Change } from './change'
import { concat, derive, eq, hex, scrypt, sha256, short, signerFromSeed, verifySig, x25519Public, type ScryptParams, type Signer } from './crypto'
import { FORMAT_VERSION, compact, isBytes, isUint, open, readBody, seal, sigInput, toCbor, verifySeal, type Sealed } from './wire'

export type Role = 'admin' | 'member' | 'readonly'
/** 마지막 인정 변경: 기기, 문서, 일련번호, 해시 */
export type Cap = [dev: Uint8Array, doc: Uint8Array, seq: number, hash: Uint8Array]

/** 가입 키: 그룹 암호에서 만든 서명 키의 공개 키와, 암호에서 키를 만드는 조건 */
export interface Admission {
  pub: Uint8Array
  salt: Uint8Array
  N: number
  r: number
  p: number
  /**
   * 같은 암호에서 만든 키 교환용 공개 키. 공유 폴더에서 가입 영역의 키를 이 키로 감싸 두면 암호를 아는 기기만 푼다(format/folder.ts).
   * 이 필드를 넣기 전에 만든 가입 키에는 없다. 없으면 공유 폴더만으로는 참여할 수 없다.
   */
  x?: Uint8Array
}

export type AdminAction =
  // ---- 워크스페이스 ----
  | { k: 'create'; nonce: Uint8Array; name: string; u: Uint8Array; un: string; e: Uint8Array; bind: Uint8Array; adm?: Admission }
  | { k: 'role'; u: Uint8Array; role: Role; caps?: Cap[] }
  | { k: 'backup'; dev: Uint8Array | null }
  /** 관리자 기기를 넘긴다. 비공개 채널에서는 채널 관리자(소유자) 기기를 그 채널에 든 사용자의 기기로 넘긴다 */
  | { k: 'transfer'; dev: Uint8Array }
  | { k: 'takeover' }
  | { k: 'recovery'; users: Uint8Array[] }
  | { k: 'recover'; co: [dev: Uint8Array, sig: Uint8Array][] }
  | { k: 'admission'; adm: Admission; acked: Uint8Array[] }
  | { k: 'ack'; regs: Uint8Array[] }
  // ---- 워크스페이스와 채널 공통 ----
  | { k: 'revoke'; dev: Uint8Array; caps?: Cap[] }
  | { k: 'remove'; u: Uint8Array; caps?: Cap[] }
  | { k: 'rekey'; epoch: number; keys: [dev: Uint8Array, wrapped: Uint8Array][]; id?: Uint8Array }
  // ---- 비공개 채널과 DM ----
  | { k: 'open'; nonce: Uint8Array; users: Uint8Array[]; dm?: true }
  | { k: 'add'; u: Uint8Array }
  | { k: 'succeed' }

export interface AdminRecord {
  ws: Uint8Array
  /** 채널 ID. 워크스페이스 기록에는 없다 */
  scope?: Uint8Array
  /** 채널 기록을 쓸 때 본 워크스페이스 관리 기록의 위치 */
  m?: number
  seq: number
  prev: Uint8Array | null
  dev: Uint8Array
  action: AdminAction
  op?: string
  hash: Uint8Array
  raw: Uint8Array
}

export interface Reg {
  ws: Uint8Array
  dev: Uint8Array
  /** 기기의 X25519 공개 키. 키를 교체할 때 이 키로 감싸서 전달한다 */
  e: Uint8Array
  user: Uint8Array
  name: string
  /** 등록할 때 본 관리 기록 위치(참고용) */
  a: number
  auth: ['r', sig: Uint8Array] | ['d', by: Uint8Array, sig: Uint8Array]
  gate?: ['pw', sig: Uint8Array] | ['inv', invite: Uint8Array]
  /** 이 기기가 대신하는 옛 기기 키. 관리자가 폐기한다 */
  old?: Uint8Array
  hash: Uint8Array
  raw: Uint8Array
}

const text = new TextEncoder()
const idOf = (label: string, creator: Uint8Array, nonce: Uint8Array) => sha256(text.encode(`krillspace/1/${label}\0`), creator, nonce).subarray(0, 16)
/** 워크스페이스 ID는 만든 기기의 키에서 나온다. 다른 기기가 같은 ID의 생성 기록을 만들 수 없다. */
export const workspaceId = (creator: Uint8Array, nonce: Uint8Array) => idOf('ws', creator, nonce)
export const channelId = (creator: Uint8Array, nonce: Uint8Array) => idOf('ch', creator, nonce)

/** 기기 묶기 서명의 대상. 워크스페이스와 무관하므로 복구 키로 한 번 서명해 두고 여러 워크스페이스에 쓴다. */
export const bindInput = (dev: Uint8Array) => sigInput('bind', toCbor([dev]))
export const gateInput = (ws: Uint8Array, dev: Uint8Array, user: Uint8Array) => sigInput('gate', toCbor([ws, dev, user]))
export const recoverInput = (ws: Uint8Array, seq: number, prev: Uint8Array, dev: Uint8Array) => sigInput('recover', toCbor([ws, seq, prev, dev]))
/** 복구 요청과 승인(변경 'rcv', 'rca')을 적는 문서. 워크스페이스마다 하나 */
export const recoverDoc = (ws: Uint8Array) => sha256(text.encode('krillspace/1/doc/recover\0'), ws).subarray(0, 16)
/** 복구에 필요한 승인 수(복구 담당 멤버 3명 가운데) */
export const RECOVER_NEED = 2
/** 감싼 키가 묶이는 자리: 어느 워크스페이스(와 채널)의 몇 번째 세대 키를 어느 기기에 주는가 */
export const keyPlace = (ws: Uint8Array, scope: Uint8Array | undefined, epoch: number, dev: Uint8Array) => toCbor([ws, scope ?? null, epoch, dev])

/** 그룹 암호에서 가입 키를 만든다. 암호를 아는 기기만 가입 확인에 서명할 수 있고, 확인은 공개 키로 누구나 한다. */
/** 그룹 암호에서 만든 것: 가입 확인에 서명하는 키와, 공유 폴더의 가입 영역을 여는 키 교환용 씨앗 */
export function admissionSecrets(password: string, salt: Uint8Array, params: ScryptParams): { signer: Signer; boxSeed: Uint8Array } {
  const seed = scrypt(password, salt, params)
  return { signer: signerFromSeed(seed), boxSeed: derive(seed, 'gate-box') }
}
export function admissionKey(password: string, salt: Uint8Array, params: ScryptParams): Signer {
  return admissionSecrets(password, salt, params).signer
}
export function admissionOf(password: string, salt: Uint8Array, params: ScryptParams): Admission {
  const s = admissionSecrets(password, salt, params)
  return { pub: s.signer.publicKey, salt, ...params, x: x25519Public(s.boxSeed) }
}

export interface AdminInput {
  ws: Uint8Array
  scope?: Uint8Array
  m?: number
  seq: number
  prev: Uint8Array | null
  action: AdminAction
  op?: string
  at?: number
}

export function makeAdmin(signer: Signer, r: AdminInput): Sealed {
  const { k, ...x } = r.action
  // 값이 없는 선택 필드(caps)는 싣지 않는다
  return seal('adm', { v: FORMAT_VERSION, t: 'adm', w: r.ws, s: r.scope, m: r.m, n: r.seq, p: r.prev, d: signer.publicKey, k, x: compact(x), i: r.op, at: r.at }, signer)
}

export interface RegInput extends Omit<Reg, 'dev' | 'hash' | 'raw'> {
  at?: number
}

export function makeReg(signer: Signer, r: RegInput): Sealed {
  return seal(
    'reg',
    { v: FORMAT_VERSION, t: 'reg', w: r.ws, d: signer.publicKey, e: r.e, u: r.user, name: r.name, a: r.a, auth: r.auth, gate: r.gate, old: r.old, at: r.at },
    signer,
  )
}

// ---------------------------------------------------------------------------------------------
// 읽기
// ---------------------------------------------------------------------------------------------

const bad = (reason: string): never => {
  throw new AppError('MEMBER-0103', { reason })
}
const isName = (v: unknown): v is string => typeof v === 'string' && v.length <= 80
const isList = <T>(v: unknown, item: (x: unknown) => boolean, max = 4096): v is T[] => Array.isArray(v) && v.length <= max && v.every(item)
const isCap = (c: unknown) => Array.isArray(c) && c.length === 4 && isBytes(c[0], 32) && isBytes(c[1], 16) && isUint(c[2]) && isBytes(c[3], 32)
const isAdmission = (a: unknown): a is Admission => {
  const o = a as Admission
  return typeof a === 'object' && a !== null && isBytes(o.pub, 32) && isBytes(o.salt, 16) && isUint(o.N) && isUint(o.r) && isUint(o.p) && (o.x === undefined || isBytes(o.x, 32))
}

function readHead(raw: Uint8Array, t: 'adm' | 'reg') {
  const sealed = open(raw, 'MEMBER-0103')
  const b = readBody(sealed.body, 'MEMBER-0103')
  if (!isUint(b.v)) bad('v')
  if (b.v !== FORMAT_VERSION) throw new AppError('MEMBER-0109', { v: b.v })
  if (b.t !== t) bad('t')
  if (!isBytes(b.w, 16)) bad('w')
  if (!isBytes(b.d, 32)) bad('d')
  return { sealed, b }
}

export function readAdmin(raw: Uint8Array): { rec: AdminRecord; sealed: Sealed } {
  const { sealed, b } = readHead(raw, 'adm')
  if (b.s !== undefined && !isBytes(b.s, 16)) bad('s')
  if (b.m !== undefined && (!isUint(b.m) || b.s === undefined)) bad('m')
  if (!isUint(b.n) || b.n < 1) bad('n')
  if (b.p !== null && !isBytes(b.p, 32)) bad('p')
  if ((b.n === 1) !== (b.p === null)) bad('p')
  if (b.i !== undefined && (typeof b.i !== 'string' || b.i.length > 40)) bad('i')
  if (typeof b.k !== 'string') bad('k')
  if (typeof b.x !== 'object' || b.x === null || Array.isArray(b.x)) bad('x')
  const rec: AdminRecord = {
    ws: b.w as Uint8Array,
    scope: b.s as Uint8Array | undefined,
    m: b.m as number | undefined,
    seq: b.n as number,
    prev: b.p as Uint8Array | null,
    dev: b.d as Uint8Array,
    action: readAction(b.k as string, b.x as Record<string, unknown>),
    op: b.i as string | undefined,
    hash: sealed.hash,
    raw,
  }
  return { rec, sealed }
}

function readAction(k: string, x: Record<string, unknown>): AdminAction {
  const need = (ok: boolean, field: string) => {
    if (!ok) bad(`${k}.${field}`)
  }
  const caps = () => need(x.caps === undefined || isList(x.caps, isCap, 100_000), 'caps')
  switch (k) {
    case 'create':
      need(isBytes(x.nonce, 16), 'nonce')
      need(isName(x.name), 'name')
      need(isBytes(x.u, 32), 'u')
      need(isName(x.un), 'un')
      need(isBytes(x.e, 32), 'e')
      need(isBytes(x.bind, 64), 'bind')
      need(x.adm === undefined || isAdmission(x.adm), 'adm')
      break
    case 'role':
      need(isBytes(x.u, 32), 'u')
      need(x.role === 'admin' || x.role === 'member' || x.role === 'readonly', 'role')
      caps()
      break
    case 'revoke':
      need(isBytes(x.dev, 32), 'dev')
      caps()
      break
    case 'remove':
      need(isBytes(x.u, 32), 'u')
      caps()
      break
    case 'backup':
      need(x.dev === null || isBytes(x.dev, 32), 'dev')
      break
    case 'transfer':
      need(isBytes(x.dev, 32), 'dev')
      break
    case 'takeover':
    case 'succeed':
      break
    case 'recovery':
      need(isList(x.users, (u) => isBytes(u, 32), 3), 'users')
      break
    case 'recover':
      need(isList(x.co, (c) => Array.isArray(c) && c.length === 2 && isBytes(c[0], 32) && isBytes(c[1], 64), 3), 'co')
      break
    case 'admission':
      need(isAdmission(x.adm), 'adm')
      need(isList(x.acked, (h) => isBytes(h, 32), 100_000), 'acked')
      break
    case 'ack':
      need(isList(x.regs, (h) => isBytes(h, 32), 100_000), 'regs')
      break
    case 'rekey':
      need(isUint(x.epoch), 'epoch')
      need(isList(x.keys, (e) => Array.isArray(e) && e.length === 2 && isBytes(e[0], 32) && isBytes(e[1]) && e[1].length <= 256, 100_000), 'keys')
      need(x.id === undefined || isBytes(x.id, 32), 'id')
      break
    case 'open':
      need(isBytes(x.nonce, 16), 'nonce')
      need(isList(x.users, (u) => isBytes(u, 32), 10_000), 'users')
      need(x.dm === undefined || x.dm === true, 'dm')
      break
    case 'add':
      need(isBytes(x.u, 32), 'u')
      break
    default:
      // 권한에 영향을 줄 수 있으므로 모르는 종류는 넘기지 않고 멈춘다
      throw new AppError('MEMBER-0111', { peerText: k.slice(0, 16) })
  }
  return { k, ...x } as AdminAction
}

export function readReg(raw: Uint8Array): { reg: Reg; sealed: Sealed } {
  const { sealed, b } = readHead(raw, 'reg')
  if (!isBytes(b.e, 32)) bad('e')
  if (!isBytes(b.u, 32)) bad('u')
  if (!isName(b.name)) bad('name')
  if (!isUint(b.a)) bad('a')
  const auth = b.auth as unknown[]
  const authOk =
    Array.isArray(auth) && ((auth[0] === 'r' && auth.length === 2 && isBytes(auth[1], 64)) || (auth[0] === 'd' && auth.length === 3 && isBytes(auth[1], 32) && isBytes(auth[2], 64)))
  if (!authOk) bad('auth')
  const gate = b.gate as unknown[] | undefined
  if (gate !== undefined) {
    const ok = Array.isArray(gate) && gate.length === 2 && ((gate[0] === 'pw' && isBytes(gate[1], 64)) || (gate[0] === 'inv' && isBytes(gate[1])))
    if (!ok) bad('gate')
  }
  if (b.old !== undefined && !isBytes(b.old, 32)) bad('old')
  const reg: Reg = {
    ws: b.w as Uint8Array,
    dev: b.d as Uint8Array,
    e: b.e as Uint8Array,
    user: b.u as Uint8Array,
    name: b.name as string,
    a: b.a as number,
    auth: auth as Reg['auth'],
    gate: gate as Reg['gate'],
    old: b.old as Uint8Array | undefined,
    hash: sealed.hash,
    raw,
  }
  return { reg, sealed }
}

// ---------------------------------------------------------------------------------------------
// 상태
// ---------------------------------------------------------------------------------------------

interface Floor {
  /** 이 제한을 적은 관리 기록의 위치 */
  pos: number
  docs: Map<string, { seq: number; hash: Uint8Array }>
}

/** 마지막 인정 변경의 모음. 워크스페이스와 채널이 같은 규칙을 쓴다. */
class Floors {
  readonly dev = new Map<string, Floor>()
  readonly user = new Map<string, number>()

  clone(): Floors {
    const f = new Floors()
    for (const [k, v] of this.dev) f.dev.set(k, { pos: v.pos, docs: new Map(v.docs) })
    for (const [k, v] of this.user) f.user.set(k, v)
    return f
  }

  /** 기록에 적힌 목록을 반영한다. 적히지 않은 문서는 인정된 변경이 없는 것으로 본다. */
  set(pos: number, caps: Cap[] | undefined, devs: string[]) {
    for (const d of devs) this.dev.set(d, { pos, docs: new Map() })
    for (const [dev, doc, seq, hash] of caps ?? []) {
      const d = hex(dev)
      let f = this.dev.get(d)
      if (!f || f.pos !== pos) this.dev.set(d, (f = { pos, docs: new Map() }))
      f.docs.set(hex(doc), { seq, hash })
    }
  }

  /** 변경이 제한에 걸리면 SYNC-0105 */
  check(dev: string, user: string, doc: string, seq: number, hash: Uint8Array, cited: number) {
    const df = this.dev.get(dev)
    const uf = this.user.get(user)
    let pos: number | undefined
    let cap: { seq: number; hash?: Uint8Array } = { seq: 0 }
    if (df) {
      pos = df.pos
      cap = df.docs.get(doc) ?? { seq: 0 }
    }
    // 사용자 전체에 걸린 제한이 더 나중이면(그 기록에 이 기기가 적히지 않았으면) 인정된 변경이 없는 것으로 본다
    if (uf !== undefined && (pos === undefined || uf > pos)) {
      pos = uf
      cap = { seq: 0 }
    }
    if (pos === undefined) return
    if (seq > cap.seq && cited < pos) throw new AppError('SYNC-0105', { seq, cap: cap.seq, pos, cited })
    if (seq === cap.seq && cap.hash && !eq(cap.hash, hash)) throw new AppError('SYNC-0105', { seq, cap: cap.seq, pos, reason: 'hash' })
  }
}

export interface AdminState {
  adminDev: string
  backupDev?: string
  creatorDev: string
  creatorUser: string
  creator: DeviceInfo
  roles: Map<string, Role>
  recoveryUsers: string[]
  admission?: Admission
  acked: Set<string>
  revoked: Set<string>
  removed: Set<string>
  floors: Floors
  epoch: number
  /** 세대별 키의 견줌값(rekey의 id) */
  keyIds: Map<number, Uint8Array>
}

export interface DeviceInfo {
  /** 사용자 ID(복구 키 공개 키의 hex) */
  user: string
  userPub: Uint8Array
  e: Uint8Array
  name: string
}

function cloneState(s: AdminState): AdminState {
  return {
    ...s,
    roles: new Map(s.roles),
    recoveryUsers: [...s.recoveryUsers],
    acked: new Set(s.acked),
    revoked: new Set(s.revoked),
    removed: new Set(s.removed),
    floors: s.floors.clone(),
    keyIds: new Map(s.keyIds),
  }
}

/** 변경과 스냅샷의 권한을 판단하는 것. 워크스페이스 문서는 Members, 채널 문서는 Channel이 맡는다. */
export interface Authorizer {
  checkWrite(c: Change, hash: Uint8Array): void
  /**
   * 스냅샷에 담긴 기기별 끝(그 기기가 그 문서에 쓴 마지막 변경)이 마지막 인정 변경을 넘지 않는가.
   * cited는 스냅샷을 만든 위치다. 넘으면 SYNC-0105, 모르는 기기면 SYNC-0113
   */
  checkTip(dev: Uint8Array, doc: Uint8Array, seq: number, hash: Uint8Array, cited: number): void
  /**
   * 그 위치에서 스냅샷을 만들 수 있는 기기인가. 워크스페이스는 관리자 기기, 백업 관리자 기기, 관리자 역할인 사용자의 기기,
   * 비공개 채널은 채널 관리자 기기. 위치가 가진 체인보다 뒤면 SYNC-0110
   */
  canSnapshot(dev: Uint8Array, pos: number): boolean
  /** 그 위치의 관리 기록 해시 */
  hashAt(pos: number): Uint8Array | undefined
}

/** 같은 일련번호에서 어느 기록이 남는가 */
const rank = (r: AdminRecord) => (r.action.k === 'recover' ? 2 : r.action.k === 'takeover' || r.action.k === 'succeed' ? 1 : 0)

/** 관리 기록 체인의 공통 부분: 위치, 직전 해시, 갈래 처리 */
abstract class AdminChain<S> {
  protected chain: AdminRecord[] = []
  protected states: S[] = []

  get length() {
    return this.chain.length
  }
  hashAt(pos: number): Uint8Array | undefined {
    return this.chain[pos - 1]?.hash
  }
  records(): Uint8Array[] {
    return this.chain.map((r) => r.raw)
  }
  latest(): S | undefined {
    return this.states[this.states.length - 1]
  }
  stateAt(pos: number): S | undefined {
    return this.states[pos - 1]
  }
  /** 그 위치의 기록을 잇기 직전의 키 세대(첫 키 전이면 0). 공유 폴더에서 그 기록을 어느 영역에 둘지 정한다 */
  epochBefore(pos: number): number {
    return (this.states[pos - 2] as { epoch?: number } | undefined)?.epoch ?? 0
  }

  protected abstract apply(prev: S | undefined, rec: AdminRecord): S
  protected changed(): void {}

  protected append(rec: AdminRecord): { status: 'added' | 'dup' | 'replaced'; discarded: number } {
    const len = this.chain.length
    if (rec.seq > len + 1) throw new AppError('MEMBER-0105', { seq: rec.seq, have: len })
    const prevOk = rec.seq === 1 ? rec.prev === null : rec.prev !== null && eq(rec.prev, this.chain[rec.seq - 2].hash)
    if (rec.seq <= len) {
      const cur = this.chain[rec.seq - 1]
      if (eq(cur.hash, rec.hash)) return { status: 'dup', discarded: 0 }
      if (!prevOk) throw new AppError('MEMBER-0104', { seq: rec.seq, reason: 'prev' })
      const wins = rank(rec) > rank(cur) || (rank(rec) === rank(cur) && rank(rec) > 0 && hex(rec.hash) < hex(cur.hash))
      if (!wins) throw new AppError('MEMBER-0104', { seq: rec.seq, reason: 'fork', k: rec.action.k })
      const next = this.apply(this.states[rec.seq - 2], rec) // 권한이 없으면 여기서 거부되고 체인은 그대로다
      const discarded = len - rec.seq + 1
      this.chain.length = rec.seq - 1
      this.states.length = rec.seq - 1
      this.chain.push(rec)
      this.states.push(next)
      this.changed()
      return { status: 'replaced', discarded }
    }
    if (!prevOk) throw new AppError('MEMBER-0104', { seq: rec.seq, reason: 'prev' })
    const next = this.apply(this.states[len - 1], rec)
    this.chain.push(rec)
    this.states.push(next)
    this.changed()
    return { status: 'added', discarded: 0 }
  }
}

const deny = (rec: AdminRecord, reason: string): never => {
  throw new AppError('MEMBER-0102', { k: rec.action.k, seq: rec.seq, dev: short(rec.dev), reason })
}
const invalid = (rec: AdminRecord, reason: string): never => {
  throw new AppError('MEMBER-0107', { k: rec.action.k, seq: rec.seq, reason })
}
const waiting = (rec: AdminRecord, dev: Uint8Array | string): never => {
  throw new AppError('MEMBER-0110', { k: rec.action.k, seq: rec.seq, dev: typeof dev === 'string' ? dev.slice(0, 16) : short(dev) })
}

// ---------------------------------------------------------------------------------------------
// 워크스페이스 멤버 목록
// ---------------------------------------------------------------------------------------------

export class Members extends AdminChain<AdminState> implements Authorizer {
  private readonly regs = new Map<string, Reg>()
  private readonly byDev = new Map<string, Reg[]>()
  private readonly byUser = new Map<string, Reg[]>()
  private memo = new Map<string, DeviceInfo | null>()
  private readonly gateMemo = new Map<string, boolean>()

  constructor(readonly ws: Uint8Array) {
    super()
  }

  registrations(): Uint8Array[] {
    return [...this.regs.values()].map((r) => r.raw)
  }

  protected override changed() {
    this.memo = new Map()
  }

  addAdmin(raw: Uint8Array) {
    const { rec, sealed } = readAdmin(raw)
    if (!eq(rec.ws, this.ws)) bad('ws')
    if (rec.scope) bad('scope')
    if (!verifySeal('adm', sealed, rec.dev)) throw new AppError('MEMBER-0101', { k: rec.action.k, dev: short(rec.dev) })
    return this.append(rec)
  }

  addReg(raw: Uint8Array): 'added' | 'dup' {
    const { reg, sealed } = readReg(raw)
    if (!eq(reg.ws, this.ws)) bad('ws')
    const id = hex(reg.hash)
    if (this.regs.has(id)) return 'dup'
    if (!verifySeal('reg', sealed, reg.dev)) throw new AppError('MEMBER-0101', { k: 'reg', dev: short(reg.dev) })
    const signer = reg.auth[0] === 'r' ? reg.user : reg.auth[1]
    const sig = reg.auth[0] === 'r' ? reg.auth[1] : reg.auth[2]
    if (!verifySig(signer, bindInput(reg.dev), sig)) throw new AppError('MEMBER-0106', { dev: short(reg.dev), by: reg.auth[0] })
    this.regs.set(id, reg)
    push(this.byDev, hex(reg.dev), reg)
    push(this.byUser, hex(reg.user), reg)
    this.changed()
    return 'added'
  }

  /**
   * 연결한 기기가 내민 등록 기록을 받아 본다. 그 기기의 등록이 유효해지면 남기고, 아니면 도로 뺀다.
   * 틀린 암호로 참여를 되풀이하는 기기의 기록이 쌓이지 않게 한다. 형식이나 서명이 틀리면 addReg와 같은 코드를 던진다.
   */
  offerReg(raw: Uint8Array): 'added' | 'dup' | 'invalid' {
    const { reg } = readReg(raw)
    const r = this.addReg(raw)
    if (r === 'dup' || this.device(reg.dev)) return r
    const id = hex(reg.hash)
    this.regs.delete(id)
    for (const [m, k] of [
      [this.byDev, hex(reg.dev)],
      [this.byUser, hex(reg.user)],
    ] as const) {
      const rest = (m.get(k) ?? []).filter((x) => hex(x.hash) !== id)
      if (rest.length) m.set(k, rest)
      else m.delete(k)
    }
    this.changed()
    return 'invalid'
  }

  hasReg(hash: Uint8Array): boolean {
    return this.regs.has(hex(hash))
  }
  /** 가진 등록 기록의 해시(hex) */
  regIds(): string[] {
    return [...this.regs.keys()]
  }
  regRaw(id: string): Uint8Array | undefined {
    return this.regs.get(id)?.raw
  }

  /** 가입이 확인된 사용자와 그 사용자의 쓸 수 있는 기기. 내보내진 사용자는 빠진다. */
  users(): { user: string; name: string; role: Role; devices: string[] }[] {
    const S = this.latest()
    if (!S) return []
    const out: { user: string; name: string; role: Role; devices: string[] }[] = []
    for (const u of new Set([S.creatorUser, ...this.byUser.keys()])) {
      if (S.removed.has(u) || !this.admitted(u, S)) continue
      const devices = this.devicesOf(u)
      const name = u === S.creatorUser ? S.creator.name : (devices.map((d) => this.device(d)?.name).find((n) => n) ?? this.byUser.get(u)?.[0]?.name ?? '')
      out.push({ user: u, name, role: S.roles.get(u) ?? 'member', devices })
    }
    return out.sort((a, b) => (a.user < b.user ? -1 : 1))
  }

  /** 유효한 등록 기록이 있는 기기의 정보. state를 주지 않으면 가진 체인의 끝을 기준으로 본다. */
  device(dev: Uint8Array | string, state?: AdminState): DeviceInfo | undefined {
    const d = typeof dev === 'string' ? dev : hex(dev)
    const latest = this.latest()
    const S = state ?? latest
    if (!S) return undefined
    if (S !== latest) return this.lookup(d, S, new Set())
    let hit = this.memo.get(d)
    if (hit === undefined) this.memo.set(d, (hit = this.lookup(d, S, new Set()) ?? null))
    return hit ?? undefined
  }

  /** 그 사용자의 쓸 수 있는 기기(등록이 유효하고 폐기되지 않은 것) */
  devicesOf(user: string): string[] {
    const S = this.latest()
    if (!S || S.removed.has(user)) return []
    const devs = new Set((this.byUser.get(user) ?? []).map((r) => hex(r.dev)))
    if (user === S.creatorUser) devs.add(S.creatorDev)
    return [...devs].filter((d) => !S.revoked.has(d) && this.device(d)?.user === user)
  }

  /** 그 사용자의 기기로 확인되는 모든 기기. 폐기된 기기도 든다(마지막 인정 변경을 적을 때 쓴다) */
  everyDeviceOf(user: string): string[] {
    const S = this.latest()
    if (!S) return []
    const devs = new Set((this.byUser.get(user) ?? []).map((r) => hex(r.dev)))
    if (user === S.creatorUser) devs.add(S.creatorDev)
    return [...devs].filter((d) => this.device(d)?.user === user).sort()
  }

  /**
   * 지금 유효한 등록 기록의 해시. 가입 키를 바꾸는 기록에 이 목록을 인정해 두어야, 옛 암호로 가입한 멤버가 남고
   * 폐기된 기기와 내보낸 사용자가 전에 쓴 변경도 계속 확인된다(폐기와 내보내기는 따로 적혀 있으므로 풀리지 않는다).
   */
  validRegs(): Uint8Array[] {
    const S = this.latest()
    if (!S) return []
    const out: Uint8Array[] = []
    for (const r of this.regs.values()) if (this.regOk(r, S, new Set())) out.push(r.hash)
    return out.sort((a, b) => Buffer.compare(a, b))
  }

  /** 등록이 유효하지 않은 이유(진단용) */
  why(dev: Uint8Array): 'ok' | 'no-reg' | 'not-valid' {
    if (this.device(dev)) return 'ok'
    return this.byDev.has(hex(dev)) ? 'not-valid' : 'no-reg'
  }

  private lookup(d: string, S: AdminState, path: Set<string>): DeviceInfo | undefined {
    if (d === S.creatorDev) return S.creator
    for (const r of this.byDev.get(d) ?? []) if (this.regOk(r, S, path)) return { user: hex(r.user), userPub: r.user, e: r.e, name: r.name }
    return undefined
  }

  private regOk(r: Reg, S: AdminState, path: Set<string>): boolean {
    const id = hex(r.hash)
    if (S.acked.has(id)) return true
    if (path.has(id)) return false // 서로를 보증하는 고리
    if (r.auth[0] === 'd') {
      const by = hex(r.auth[1])
      if (S.revoked.has(by)) return false // 폐기된 기기가 보증한 등록은 관리자가 인정한 것만 남는다
      path.add(id)
      const info = this.lookup(by, S, path)
      path.delete(id)
      if (!info || info.user !== hex(r.user)) return false
    }
    return this.admitted(hex(r.user), S)
  }

  /** 가입한 사용자인가: 만든 사용자이거나, 등록 기록 중 하나가 인정됐거나 지금의 가입 키로 확인된다 */
  private admitted(user: string, S: AdminState): boolean {
    if (user === S.creatorUser) return true
    for (const r of this.byUser.get(user) ?? []) {
      if (S.acked.has(hex(r.hash))) return true
      if (r.gate?.[0] === 'pw' && S.admission) {
        const key = `${hex(r.hash)}:${hex(S.admission.pub)}`
        let ok = this.gateMemo.get(key)
        if (ok === undefined) this.gateMemo.set(key, (ok = verifySig(S.admission.pub, gateInput(this.ws, r.dev, r.user), r.gate[1])))
        if (ok) return true
      }
    }
    return false
  }

  checkWrite(c: Change, hash: Uint8Array): void {
    const info = this.device(c.dev)
    if (!info) throw new AppError('SYNC-0113', { dev: short(c.dev), reason: this.why(c.dev) })
    if (c.m > this.length) throw new AppError('SYNC-0110', { m: c.m, have: this.length })
    const S = this.stateAt(c.m)
    if (!S) throw new AppError('SYNC-0111', { reason: 'm' })
    const d = hex(c.dev)
    if (S.revoked.has(d)) throw new AppError('SYNC-0106', { dev: short(c.dev), m: c.m, reason: 'revoked' })
    if (S.removed.has(info.user)) throw new AppError('SYNC-0106', { dev: short(c.dev), m: c.m, reason: 'removed' })
    if ((S.roles.get(info.user) ?? 'member') === 'readonly') throw new AppError('SYNC-0106', { dev: short(c.dev), m: c.m, reason: 'readonly' })
    // 비공개 채널 문서의 마지막 인정 변경은 채널 안에 적는다
    if (!c.scope) this.latest()!.floors.check(d, info.user, hex(c.doc), c.seq, hash, c.m)
  }

  checkTip(dev: Uint8Array, doc: Uint8Array, seq: number, hash: Uint8Array, cited: number): void {
    const info = this.device(dev)
    if (!info) throw new AppError('SYNC-0113', { dev: short(dev), reason: this.why(dev) })
    this.latest()!.floors.check(hex(dev), info.user, hex(doc), seq, hash, cited)
  }

  canSnapshot(dev: Uint8Array, pos: number): boolean {
    if (pos > this.length) throw new AppError('SYNC-0110', { m: pos, have: this.length })
    const S = this.stateAt(pos)
    const d = hex(dev)
    if (!S) return false
    if (d === S.adminDev || d === S.backupDev) return true
    // 관리자 역할인 사용자의 기기(그 위치에서 등록이 유효하고 폐기되지 않은 것)도 만든다
    if (S.revoked.has(d)) return false
    const info = this.device(d, S)
    return !!info && !S.removed.has(info.user) && S.roles.get(info.user) === 'admin'
  }

  /**
   * 그 위치에서 쓸 수 있던 기기면 그 사용자(hex). 등록이 유효하고, 폐기되지 않고, 내보내지거나 읽기 전용이 아닌 사용자의 기기.
   * 공개 채널 관리자의 스냅샷(format/snapshot.ts의 c)이 이것과 채널 관리자인가로 자격을 본다. 위치가 가진 체인보다 뒤면 SYNC-0110
   */
  writerAt(dev: Uint8Array, pos = this.length): string | undefined {
    if (pos > this.length) throw new AppError('SYNC-0110', { m: pos, have: this.length })
    const S = this.stateAt(pos)
    const d = hex(dev)
    if (!S || S.revoked.has(d)) return undefined
    const info = this.device(d, S)
    if (!info || S.removed.has(info.user) || S.roles.get(info.user) === 'readonly') return undefined
    return info.user
  }

  roleOf(user: Uint8Array, pos = this.length): Role | undefined {
    const S = this.stateAt(pos)
    const u = hex(user)
    if (!S || S.removed.has(u)) return undefined
    return S.roles.get(u) ?? (this.admitted(u, S) ? 'member' : undefined)
  }

  protected apply(prev: AdminState | undefined, rec: AdminRecord): AdminState {
    const a = rec.action
    const signer = hex(rec.dev)
    if (a.k === 'create') {
      if (prev) invalid(rec, 'not-first')
      if (!eq(workspaceId(rec.dev, a.nonce), this.ws)) throw new AppError('MEMBER-0108', { dev: short(rec.dev) })
      if (!verifySig(a.u, bindInput(rec.dev), a.bind)) throw new AppError('MEMBER-0106', { dev: short(rec.dev), by: 'r' })
      const user = hex(a.u)
      return {
        adminDev: signer,
        creatorDev: signer,
        creatorUser: user,
        creator: { user, userPub: a.u, e: a.e, name: a.un },
        roles: new Map([[user, 'admin']]),
        recoveryUsers: [],
        admission: a.adm,
        acked: new Set(),
        revoked: new Set(),
        removed: new Set(),
        floors: new Floors(),
        epoch: 0,
        keyIds: new Map(),
      }
    }
    if (!prev) return deny(rec, 'no-create')
    const s = cloneState(prev)
    const userOf = (dev: string) => this.lookup(dev, prev, new Set())?.user
    const adminUser = () => userOf(prev.adminDev)

    // 누가 쓸 수 있는 기록인가
    if (a.k === 'takeover') {
      if (signer !== prev.backupDev) deny(rec, 'not-backup')
    } else if (a.k === 'recover') {
      // 복구 담당 멤버 3명 중 2명 이상의 기기가 같은 내용에 서명했는가
      const input = recoverInput(this.ws, rec.seq, rec.prev!, rec.dev)
      const users = new Set<string>()
      for (const [dev, sig] of a.co) {
        if (!verifySig(dev, input, sig)) throw new AppError('MEMBER-0101', { k: a.k, dev: short(dev), reason: 'co' })
        const d = hex(dev)
        if (prev.revoked.has(d)) deny(rec, 'co-revoked')
        const u = userOf(d) ?? waiting(rec, dev)
        if (!prev.recoveryUsers.includes(u) || prev.removed.has(u)) deny(rec, 'co-not-recovery')
        users.add(u)
      }
      if (users.size < RECOVER_NEED) deny(rec, 'co-count')
    } else if (signer !== prev.adminDev) {
      deny(rec, 'not-admin')
    }

    switch (a.k) {
      case 'role': {
        const u = hex(a.u)
        if (u === adminUser() && a.role !== 'admin') invalid(rec, 'admin-user')
        if (s.removed.has(u)) invalid(rec, 'removed')
        s.roles.set(u, a.role)
        if (a.role === 'readonly') {
          s.floors.user.set(u, rec.seq)
          s.floors.set(rec.seq, a.caps, [])
        }
        break
      }
      case 'revoke': {
        const d = hex(a.dev)
        if (d === prev.adminDev) invalid(rec, 'admin-device')
        if ((a.caps ?? []).some((c) => !eq(c[0], a.dev))) invalid(rec, 'caps')
        s.revoked.add(d)
        s.floors.set(rec.seq, a.caps, [d])
        if (s.backupDev === d) s.backupDev = undefined
        break
      }
      case 'remove': {
        const u = hex(a.u)
        if (u === adminUser()) invalid(rec, 'admin-user')
        s.removed.add(u)
        s.roles.delete(u)
        s.floors.user.set(u, rec.seq)
        s.floors.set(rec.seq, a.caps, [])
        if (s.backupDev && userOf(s.backupDev) === u) s.backupDev = undefined
        break
      }
      case 'backup': {
        if (a.dev === null) {
          s.backupDev = undefined
          break
        }
        const d = hex(a.dev)
        if (d === prev.adminDev || prev.revoked.has(d)) invalid(rec, 'device')
        const u = userOf(d) ?? waiting(rec, a.dev)
        if (prev.removed.has(u)) invalid(rec, 'removed')
        s.backupDev = d
        break
      }
      case 'transfer': {
        const d = hex(a.dev)
        if (prev.revoked.has(d)) invalid(rec, 'device')
        const u = userOf(d) ?? waiting(rec, a.dev)
        if (prev.roles.get(u) !== 'admin') invalid(rec, 'not-admin-user')
        s.adminDev = d
        if (s.backupDev === d) s.backupDev = undefined
        break
      }
      case 'takeover':
      case 'recover': {
        if (prev.revoked.has(signer)) deny(rec, 'revoked')
        const u = userOf(signer) ?? waiting(rec, rec.dev)
        if (prev.removed.has(u)) deny(rec, 'removed')
        s.adminDev = signer
        s.backupDev = undefined
        s.roles.set(u, 'admin')
        break
      }
      case 'recovery': {
        const users = a.users.map(hex)
        if (users.length !== 3 || new Set(users).size !== 3 || users.some((u) => prev.removed.has(u))) invalid(rec, 'users')
        s.recoveryUsers = users
        break
      }
      case 'admission':
        s.admission = a.adm
        for (const h of a.acked) s.acked.add(hex(h))
        break
      case 'ack':
        for (const h of a.regs) s.acked.add(hex(h))
        break
      case 'rekey':
        if (a.epoch !== prev.epoch + 1) invalid(rec, 'epoch')
        s.epoch = a.epoch
        if (a.id) s.keyIds.set(a.epoch, a.id)
        break
      default:
        invalid(rec, 'scope') // 채널에만 쓰는 종류
    }
    return s
  }

  /** 관리 기록 하나의 내용(이 기기 앞으로 감싼 키를 꺼낼 때 쓴다) */
  actionAt(pos: number): AdminAction | undefined {
    return this.chain[pos - 1]?.action
  }
}

function push(m: Map<string, Reg[]>, k: string, v: Reg) {
  const list = m.get(k)
  if (list) {
    list.push(v)
    list.sort((x, y) => Buffer.compare(x.hash, y.hash)) // 받은 순서와 무관하게 같은 순서
  } else m.set(k, [v])
}

// ---------------------------------------------------------------------------------------------
// 비공개 채널과 DM의 멤버 목록
// ---------------------------------------------------------------------------------------------

export interface ChannelState {
  adminDev: string
  /** 채널에 들어온 순서. 채널 관리자가 빠지면 남은 사용자 중 가장 앞의 사용자가 이어받는다 */
  users: string[]
  left: Set<string>
  revoked: Set<string>
  floors: Floors
  epoch: number
  keyIds: Map<number, Uint8Array>
  /** DM인가. DM은 사람을 더하거나 빼지 않는다 */
  dm: boolean
}

/**
 * 채널 관리 기록은 채널 안에만 둔다. 워크스페이스 기록에 적으면 채널의 존재가 드러난다.
 * 만든 기기가 채널 관리자를 맡고, 채널 관리자가 빠지면(기기 폐기, 사용자 내보내기, 채널에서 나감)
 * 남은 사용자(쓸 수 있는 기기가 있는 사용자) 중 채널에 가장 먼저 들어온 사용자의 기기가 'succeed' 기록으로 이어받는다.
 * 등록 기록에는 순서가 없으므로 "가장 먼저 등록된 기기" 대신 채널 관리 기록에 적힌 사용자 순서를 쓴다. 모든 피어가 같게 판단한다.
 */
export class Channel extends AdminChain<ChannelState> implements Authorizer {
  constructor(
    readonly members: Members,
    readonly id: Uint8Array,
  ) {
    super()
  }

  add(raw: Uint8Array) {
    const { rec, sealed } = readAdmin(raw)
    if (!eq(rec.ws, this.members.ws)) bad('ws')
    if (!rec.scope || !eq(rec.scope, this.id)) bad('scope')
    if (!verifySeal('adm', sealed, rec.dev)) throw new AppError('MEMBER-0101', { k: rec.action.k, dev: short(rec.dev) })
    return this.append(rec)
  }

  /** 채널 관리자가 빠졌는가. ws는 판단의 기준이 되는 워크스페이스 상태(주지 않으면 지금) */
  adminGone(S = this.latest(), ws = this.members.latest()): boolean {
    if (!S) return false
    const info = this.members.device(S.adminDev)
    return !ws || !info || ws.revoked.has(S.adminDev) || ws.removed.has(info.user) || S.left.has(info.user) || S.revoked.has(S.adminDev)
  }

  /** 지금 채널 관리자를 이어받을 사용자: 채널에 남아 있고 쓸 수 있는 기기가 있는 사용자 중 가장 먼저 들어온 사용자 */
  successor(S = this.latest(), ws = this.members.latest()): string | undefined {
    return S?.users.find((u) => !S.left.has(u) && !ws?.removed.has(u) && this.members.everyDeviceOf(u).some((d) => !S.revoked.has(d) && !ws?.revoked.has(d)))
  }

  /** 채널에 있는 사용자(나가거나 워크스페이스에서 내보내진 사용자는 뺀다) */
  usersNow(): string[] {
    const S = this.latest()
    const ws = this.members.latest()
    return S ? S.users.filter((u) => !S.left.has(u) && !ws?.removed.has(u)) : []
  }

  actionAt(pos: number): AdminAction | undefined {
    return this.chain[pos - 1]?.action
  }

  checkWrite(c: Change, hash: Uint8Array): void {
    this.members.checkWrite(c, hash) // 등록, 워크스페이스에서의 폐기와 역할
    if (!c.scope || !eq(c.scope, this.id) || c.sm === undefined) throw new AppError('SYNC-0111', { reason: 's' })
    if (c.sm > this.length) throw new AppError('SYNC-0110', { sm: c.sm, have: this.length })
    const S = this.stateAt(c.sm)
    if (!S) throw new AppError('SYNC-0111', { reason: 'sm' })
    const d = hex(c.dev)
    const user = this.members.device(c.dev)!.user
    if (!S.users.includes(user) || S.left.has(user) || S.revoked.has(d)) throw new AppError('SYNC-0106', { dev: short(c.dev), sm: c.sm, reason: 'not-in-channel' })
    this.latest()!.floors.check(d, user, hex(c.doc), c.seq, hash, c.sm)
  }

  checkTip(dev: Uint8Array, doc: Uint8Array, seq: number, hash: Uint8Array, cited: number): void {
    const info = this.members.device(dev)
    if (!info) throw new AppError('SYNC-0113', { dev: short(dev) })
    this.latest()!.floors.check(hex(dev), info.user, hex(doc), seq, hash, cited)
  }

  canSnapshot(dev: Uint8Array, pos: number): boolean {
    if (pos > this.length) throw new AppError('SYNC-0110', { sm: pos, have: this.length })
    return this.stateAt(pos)?.adminDev === hex(dev)
  }

  protected apply(prev: ChannelState | undefined, rec: AdminRecord): ChannelState {
    const a = rec.action
    const signer = hex(rec.dev)
    // 쓴 기기가 본 워크스페이스 상태로 판단한다. 위치를 적지 않은 기록은 지금 상태로 본다
    if (rec.m !== undefined && rec.m > this.members.length) throw new AppError('MEMBER-0112', { k: a.k, seq: rec.seq, m: rec.m, have: this.members.length })
    const ws = rec.m === undefined ? this.members.latest() : this.members.stateAt(rec.m)
    const info = this.members.device(rec.dev) ?? waiting(rec, rec.dev)
    if (!ws || ws.revoked.has(signer) || ws.removed.has(info.user)) deny(rec, 'not-member')
    if (a.k === 'open') {
      if (prev) invalid(rec, 'not-first')
      if (!eq(channelId(rec.dev, a.nonce), this.id)) throw new AppError('MEMBER-0108', { dev: short(rec.dev) })
      const users = [info.user, ...a.users.map(hex).filter((u) => u !== info.user)]
      if (new Set(users).size !== users.length) invalid(rec, 'users')
      return { adminDev: signer, users, left: new Set(), revoked: new Set(), floors: new Floors(), epoch: 0, keyIds: new Map(), dm: a.dm === true }
    }
    if (!prev) return deny(rec, 'no-create')
    const s: ChannelState = { ...prev, users: [...prev.users], left: new Set(prev.left), revoked: new Set(prev.revoked), floors: prev.floors.clone(), keyIds: new Map(prev.keyIds) }
    if (a.k === 'succeed') {
      if (!this.adminGone(prev, ws)) deny(rec, 'admin-present')
      if (prev.revoked.has(signer) || this.successor(prev, ws) !== info.user) deny(rec, 'not-successor')
      s.adminDev = signer
      return s
    }
    if (signer !== prev.adminDev) deny(rec, 'not-admin')
    switch (a.k) {
      case 'add': {
        const u = hex(a.u)
        if (prev.dm) invalid(rec, 'dm')
        if (!s.users.includes(u)) s.users.push(u)
        s.left.delete(u)
        break
      }
      case 'transfer': {
        const d = hex(a.dev)
        if (prev.dm) invalid(rec, 'dm')
        const to = this.members.device(a.dev) ?? waiting(rec, a.dev)
        if (d === prev.adminDev || !s.users.includes(to.user) || s.left.has(to.user) || s.revoked.has(d) || ws!.revoked.has(d) || ws!.removed.has(to.user)) invalid(rec, 'device')
        s.adminDev = d
        break
      }
      case 'remove': {
        const u = hex(a.u)
        if (!s.users.includes(u)) invalid(rec, 'user')
        if (prev.dm) invalid(rec, 'dm')
        s.left.add(u)
        s.floors.user.set(u, rec.seq)
        s.floors.set(rec.seq, a.caps, [])
        break
      }
      case 'revoke': {
        const d = hex(a.dev)
        if ((a.caps ?? []).some((c) => !eq(c[0], a.dev))) invalid(rec, 'caps')
        s.revoked.add(d)
        s.floors.set(rec.seq, a.caps, [d])
        break
      }
      case 'rekey':
        if (a.epoch !== prev.epoch + 1) invalid(rec, 'epoch')
        s.epoch = a.epoch
        if (a.id) s.keyIds.set(a.epoch, a.id)
        break
      default:
        invalid(rec, 'scope') // 워크스페이스에만 쓰는 종류
    }
    return s
  }
}

/** 목록에 넣을 등록 기록들의 요약(해시를 정렬해 다시 해시). 두 기기가 같은 등록 기록을 가졌는지 한 번에 비교한다. */
export function regDigest(hashes: Uint8Array[]): Uint8Array {
  return sha256(concat(...[...hashes].sort(Buffer.compare)))
}
