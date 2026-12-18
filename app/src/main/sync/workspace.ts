// 워크스페이스 하나: 멤버 목록(관리 기록과 등록 기록)과 문서별 변경 체인을 가지고, 받은 기록을 확인해 보관한다.
//
// 보관(앱 데이터 폴더의 workspaces/<워크스페이스 ID>/)
//   meta.json      이 기기의 설정(피어 주소, AI 접근, 읽은 위치)과 이 기기의 등록 기록
//   admin.log      관리 기록 체인
//   regs.log       등록 기록
//   docs/<ID>.log  문서별 변경. 받아들인 순서대로, 받은 바이트 그대로. 비공개 채널의 문서는 <문서 ID>.<채널 ID>.log
//   docs/<ID>.snap 그 문서의 스냅샷(받은 바이트 그대로). 스냅샷에 담긴 변경은 .log에서 빼서 아래 파일로 옮긴다
//   docs/<ID>.old.<날> 스냅샷에 담겨 .log에서 뺀 낱개 변경. <날>은 옮긴 날(1970년부터의 날수). 보관 기간이 지나면 지운다
//   chan/<ID>.log  비공개 채널과 DM의 관리 기록 체인
//   keys.json      이 기기가 가진 워크스페이스 키와 채널 키(keys.ts)
//   모든 파일은 이 기기의 저장용 키로 잠가서 쓴다(local.ts).
//
// 내용은 워크스페이스 키(비공개 채널은 채널 키)로 암호화해 변경에 싣는다. 키는 관리 기록의 키 교체(rekey)로 세대가 바뀌고,
// 멤버를 내보내거나 기기를 폐기하면 관리자 기기(채널은 채널 관리자)가 새 세대의 키를 만든다.
//
// 받은 변경은 형식, 서명, 체인, 권한을 확인한 뒤에만 보관하고 알린다(format/chain.ts의 순서).
// 앞 변경이나 멤버 기록이 아직 없어 확인할 수 없는 변경은 보류했다가, 빠진 것이 오면 다시 확인한다.
// 자기 변경은 디스크에 내려간 것을 확인한 뒤에 알린다(보내는 것은 그 뒤다).
//
// 스냅샷(기록 압축): 노트 본문처럼 Yjs 업데이트만 쌓이는 문서는 관리자 기기(없으면 예비 관리자 기기)가 스냅샷으로 압축한다.
// 스냅샷을 받은 기기는 거기 담긴 끝까지를 받은 것으로 치고, 그 뒤의 변경만 낱개로 잇는다(format/chain.ts의 absorb).
// 낱개 변경을 다 가진 기기에는 변경만 보내고, 스냅샷보다 앞에 있는 기기(새 기기)에는 스냅샷과 그 뒤의 변경을 보낸다.
//
// 단계별 받기: 지난 달의 대화처럼 '지난 내용'인 문서는 상대가 청하지 않으면 보내지 않고, 그런 문서가 있다는 것만 알린다.
// 받는 쪽은 그 목록(deferred)을 두었다가 사용자가 볼 때 청한다(want). 한 번 받은 문서는 계속 맞춘다.

import type { FormField, FormFlow } from '../../shared/forms'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { AppError, type ErrorCode } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import { DocChain, type ChangeCheck, type Unseal } from '../format/chain'
import { makeChange, openPayload, readChange, sealPayload, type Change, type ChangeInput, type PlainPayload } from '../format/change'
import { SCRYPT_DEFAULT, boxFromSeed, eq, hex, keyId, randomKey, sha256, short, unwrapKey, wrapKey, type Box, type ScryptParams, type Signer } from '../format/crypto'
import { areaKeyOf, dropMark, dropPlace, gateIdOf, gatePlace, tagOf } from '../format/folder'
import { formatInvite, openInviteToken, parseInvite, sealInviteToken, type Invite } from '../format/invite'
import { parseHub } from '../format/netconf'
import {
  Channel,
  Members,
  RECOVER_NEED,
  admissionSecrets,
  admissionOf,
  channelId,
  gateInput,
  keyPlace,
  makeAdmin,
  makeReg,
  readAdmin,
  recoverDoc,
  recoverInput,
  workspaceId,
  type AdminAction,
  type Cap,
  type Role,
} from '../format/members'
import { RAW_RETENTION_MS, makeSnapshot, parseSnapshot, openSnapState, sealSnapState, type CidDecl, type DeviceTip, type Snapshot } from '../format/snapshot'
import { verifySeal, type Sealed } from '../format/wire'
import { checkYUpdate, compactY, mergeY, sameY } from '../format/yupdate'
import { RecordLog } from './records'
import { BlobStore } from './blobs'
import { KeyRing, WS_KEYS } from './keys'
import { signalKeyOf } from '../format/signal'
import { LocalBox, SealedJson } from './local'
import { RecoveryBoard } from './recovery'

/** 보류할 수 있는 변경의 수. 넘으면 가장 오래된 것을 버린다(다음 교환에서 다시 받는다) */
export const PENDING_MAX = 5000
const PENDING_ADMIN_MAX = 500
/** 이 기기가 받아 둘 수 있는 비공개 채널과 DM의 수 */
export const MAX_CHANNELS = 2000
const CHAN_WAITING_MAX = 200

/** 빠진 기록이나 키를 받으면 풀리는 거부 */
const RETRY_CHANGE = new Set<ErrorCode>(['SYNC-0103', 'SYNC-0110', 'SYNC-0113', 'SYNC-0115'])
/** 스냅샷을 보류하는 사유: 관리 기록이나 등록 기록, 키, 노트의 채널(채널 관리자의 스냅샷)이 아직 없다 */
const RETRY_SNAP = new Set<ErrorCode>(['SYNC-0110', 'SYNC-0113', 'SYNC-0115', 'SYNC-0208'])
/** 스냅샷을 맞춰 보려고 다른 기기에서 받는 압축 전 변경의 한도 */
export const VERIFY_MAX_RAWS = 50_000
/** 낱개 변경이 이만큼 쌓인 문서를 관리자 기기가 스냅샷으로 압축한다. 예비 관리자 기기는 이 두 배에서(관리자 기기가 없을 때를 위해) */
export const SNAP_EVERY = 500
/** 스냅샷 하나의 크기 한도. 연결의 메시지 하나(4MiB)에 실려야 한다 */
export const MAX_SNAP_BYTES = 3 << 20
const PENDING_SNAPS_MAX = 64
/** 미뤄 둔 문서로 기억하는 수 */
const DEFERRED_MAX = 50_000
const DAY_MS = 24 * 3600 * 1000
const RETRY_ADMIN = new Set<ErrorCode>(['MEMBER-0105', 'MEMBER-0110', 'MEMBER-0112'])
/** 이미 받은 변경의 판단을 바꿀 수 있는 관리 기록 */
const NARROWING = new Set<string>(['role', 'revoke', 'remove', 'transfer', 'takeover', 'recover', 'succeed', 'admission'])
/** 채널의 관리 기록 가운데 그런 것 */
const CH_NARROWING = new Set<string>(['revoke', 'remove', 'succeed'])

export interface LocalDevice extends Signer {
  boxPublicKey: Uint8Array
  /** 키 교환(X25519): 상대 공개 키와의 공유 값 */
  dh(peer: Uint8Array): Uint8Array
  /** 이 기기에 보관하는 파일을 잠그는 키 */
  storageKey: Uint8Array
}

/** 문서를 가리키는 이름. 비공개 채널의 문서는 채널 ID가 붙는다(같은 문서 ID를 다른 채널이 차지하지 못한다) */
export const docKey = (doc: Uint8Array, scope?: Uint8Array) => (scope ? `${hex(doc)}.${hex(scope)}` : hex(doc))

/** 비공개 채널이나 DM 하나(화면용). 사용자와 채널은 hex 전체다 */
export interface ChannelView {
  id: string
  dm: boolean
  /** 지금 채널에 있는 사용자(들어온 순서) */
  users: string[]
  /** 이 기기가 채널 관리자인가 */
  admin: boolean
  adminUser?: string
  /** 지금 세대의 채널 키를 가졌는가(없으면 읽고 쓸 수 없다) */
  ready: boolean
}

export interface WsMeta {
  v: 1
  /** 압축 전의 변경과 맞춰 본 채널 관리자의 스냅샷(스냅샷 바이트의 SHA-256 앞 16바이트, hex). 다시 켤 때 다시 맞춰 보지 않는다 */
  snapOk?: string[]
  id: string
  userName: string
  createdAt: number
  /** 참여할 때 넣은 초대 코드. 관리 기록을 받기 전에도 다른 기기에 알려 줄 수 있다 */
  invite?: string
  /** 이 기기의 등록 기록(base64). 워크스페이스를 만든 기기에는 없다 */
  reg?: string
  /** 직접 연결할 피어 주소(호스트:포트) */
  peers: string[]
  /**
   * 참여할 때 받은 시그널 서버(초대 코드에 실려 왔거나 직접 적은 것). 관리자의 연결 서버 설정을 받기 전에만 쓴다(sync/rtc.ts).
   * 토큰은 초대 코드에 그룹 암호로 잠겨 왔던 것을 푼 것. 주소와 토큰은 로그에 넣지 않는다
   */
  boot?: { u: string; t?: string; pub: boolean }
  /** 이 기기에서 본 공유 폴더의 경로. 기기마다 다르게 붙으므로 다른 기기와 나누지 않는다. 로그에 넣지 않는다 */
  folder?: string
  /**
   * 참여할 때 그룹 암호에서 만든 키 교환용 씨앗(32)과 그 가입 키의 이름(8), base64.
   * 공유 폴더의 가입 영역을 여는 데만 쓰고, 워크스페이스 키를 다 받으면 지운다
   */
  gate?: string
  /** AI(로컬 MCP 서버)가 이 워크스페이스의 채팅을 읽고 쓸 수 있는가 */
  aiAccess: boolean
  /** AI 접근이 켜져 있어도 AI가 읽지 못하게 한 채널(이 기기의 설정) */
  aiHidden?: string[]
  /** 이 기기가 관리자 기기와 마지막으로 연결된 시각(이 기기의 시계, ms). 오래되면 설정 창이 백업 관리자 기기의 넘겨받기를 안내한다 */
  adminSeen?: number
  /** 채널별로 읽은 위치(논리 시계) */
  lastRead: Record<string, number>
  /** 공유 노트별로 이 기기가 마지막으로 본 편집의 시각(이 기기의 시계, ms). 노트 목록을 최근 편집순으로 늘어놓는 데만 쓴다 */
  noteEdited?: Record<string, number>
  /** 채널별 알림 설정. 없으면 mentions(멘션과 알림을 켠 스레드만) */
  notify?: Record<string, 'all' | 'mentions' | 'mute'>
  /** 스레드별 알림을 직접 켜거나 끈 것(첫 메시지 ID). 없으면 자동(내가 쓰거나 답하거나 멘션된 스레드) */
  threads?: Record<string, 'on' | 'off'>
  /** @here로 멘션된 메시지 가운데 이 기기가 켜져 있을 때 받은 것(메시지 ID). 최근 것만 둔다 */
  here?: string[]
  /**
   * 사이드바에서 채널을 묶는 섹션(이 기기의 보기 설정. 다른 기기와 나누지 않는다). 순서대로 보인다.
   * channels는 채널 ID(hex). 어느 섹션에도 없는 채널은 기본 묶음(채널, DM)에 보인다
   */
  sections?: { id: string; name: string; channels: string[]; collapsed?: true }[]
  /**
   * 이 기기에서 나간 채널(채널 ID → 값). 공개 채널과 DM은 목록에서 숨기기만 하고 0을 적는다(이 기기의 보기 설정).
   * 비공개 채널은 나가기 요청을 쓰고, 그때 들어와 있던 관리 기록의 위치를 적는다. 그 뒤에 다시 더해지면 다시 보인다
   */
  left?: Record<string, number>
  /**
   * 나간 채널 가운데 이 기기의 목록에서 지운 것(채널 ID). 이 기기의 보기 설정일 뿐이다: 채널과 그 기록은 그대로이고 다른 기기와 나누지 않는다.
   * 나간 상태일 때만 뜻이 있다(다시 들어가거나 다시 더해지면 다시 보인다)
   */
  forgot?: string[]
  /** 이 기기에서 워크스페이스를 나간 시각(이 기기의 시계, ms). 있으면 화면에서 숨기고, 관리자가 내보내면(또는 오래되면) 이 기기의 데이터를 지운다 */
  leaving?: number
  /**
   * 채널의 개인 탭(채널 ID → 탭 목록). 이 기기의 나에게만 보이는 보기 설정이다(다른 기기와 나누지 않는다).
   * 모두에게 보이는 탭은 기록('ctab')에 쓴다
   */
  tabs?: Record<string, { id: string; name: string; kind: 'note' | 'link' | 'plugin'; notes?: string[]; links?: { url: string; label: string }[]; app?: boolean; plugin?: { id: string; name: string } }[]>  /**
   * 채널의 개인 양식(채널 ID → 양식 목록). 이 기기의 나만 쓰는 틀이다(다른 기기와 나누지 않는다).
   * 모두가 쓰는 양식은 기록('cform')에 쓴다
   */
  forms?: Record<string, { id: string; name: string; description?: string; fields: FormField[]; flow?: FormFlow }[]>
  /** 이 워크스페이스의 입력 칸에서 쓸 플러그인(입력 칸 확장. 플러그인 ID). 없으면 켜진 것 모두. 이 기기의 나만의 설정 */
  plugins?: string[]
  /** 채널마다 쓸 플러그인(채널 ID → 플러그인 ID). 워크스페이스에서 고른 것 가운데서 고른다. 없으면 워크스페이스의 것 모두 */
  channelPlugins?: Record<string, string[]>
}

/** joining 관리 기록을 아직 못 받음, refused 가입이 확인되지 않음, active 읽고 씀, readonly 읽기만, revoked 폐기되거나 내보내짐 */
export type WsPhase = 'joining' | 'refused' | 'active' | 'readonly' | 'revoked'

export interface Applied {
  change: Change
  hash: Uint8Array
  raw: Uint8Array
  /** 이 기기가 쓴 변경인가 */
  local: boolean
  /** 전해 준 피어(연결 ID). 그 피어에게는 다시 보내지 않는다 */
  from?: string
  /** 보관된 것을 다시 읽는 중인가(앱을 켤 때, 문서를 다시 만들 때). 다른 기기에 보내지 않는다 */
  replay?: boolean
}

export interface WsListener {
  change?(a: Applied): void
  /** 관리 기록이나 등록 기록이 늘었다 */
  /** scope가 있으면 그 비공개 채널의 관리 기록이다. 그 채널에 든 사용자의 기기에만 전한다 */
  admin?(raw: Uint8Array, from?: string, scope?: Uint8Array): void
  /** 이 기기의 사용자가 새로 든 채널이 있다. 연결된 기기와 다시 맞춰 지난 변경을 받는다 */
  resync?(): void
  reg?(raw: Uint8Array, from?: string): void
  /** 멤버 목록이나 이 기기의 상태가 바뀌었다 */
  members?(): void
  /** 문서를 보관된 변경으로 다시 만들기 시작한다. 이어서 남은 변경이 replay로 다시 온다 */
  rebuilt?(): void
  /** 첨부 파일 받기가 끝났다(ok: 받았다, 아니면 가진 기기가 없다) */
  blob?(hash: string, ok: boolean): void
  /** 관리자 복구의 요청이나 승인이 바뀌었다 */
  recovery?(): void
  /** 비공개 채널의 목록이나 멤버, 가진 키가 바뀌었다 */
  channels?(): void
  /**
   * 문서의 스냅샷에 담긴 내용(풀린 것). 스냅샷을 받았을 때와, 보관된 것을 다시 읽을 때(replay) 그 문서의 변경보다 먼저 온다.
   * 스냅샷이 여럿이면 합친 것이다. 내용은 그 뒤의 변경과 겹쳐도 된다(Yjs는 같은 것을 두 번 넣어도 같다).
   */
  snapshot?(doc: Uint8Array, scope: Uint8Array | undefined, state: Uint8Array, replay: boolean): void
  /** 새 스냅샷을 받아들였다. 다른 기기에 전한다 */
  snap?(raw: Uint8Array, from?: string, scope?: Uint8Array): void
  /** 채널 관리자의 스냅샷을 맞춰 볼 압축 전 변경이 없다. 연결된 기기에 청한다(session.askVerify) */
  verify?(doc: Uint8Array): void
  /** 다른 기기에서 받아 맞춰 본 압축 전 변경을 이제 가졌다. 연결된 기기에 알린다(아직 맞춰 보지 못한 기기가 청하게) */
  material?(doc: Uint8Array): void
  /** 미뤄 둔 문서의 목록이 바뀌었다 */
  deferred?(): void
}

/** 관리자 복구의 지금 상태(화면용). 사용자와 기기는 hex 전체다 */
export interface RecoverView {
  /** 복구 담당 멤버 */
  users: string[]
  /** 그 가운데 내보내지지 않아 승인할 수 있는 사람 수 */
  usable: number
  /** 이 기기의 사용자가 복구 담당인가 */
  me: boolean
  /** 이 기기가 낸 요청. stale이면 관리 기록이 바뀌어 효력을 잃었다 */
  mine?: { approvals: number; stale: boolean }
  /** 다른 기기가 낸, 지금 유효한 요청 */
  requests: { dev: string; user: string; name: string; at: number; approvals: number; approved: boolean }[]
}

export type ReceiveResult =
  | { status: 'applied' | 'dup' | 'ignored' }
  | { status: 'pending'; code: ErrorCode; doc: Uint8Array; scope?: Uint8Array }
  | { status: 'rejected'; code: ErrorCode; head?: { doc: Uint8Array; dev: Uint8Array; seq: number; op?: string } }
  | { status: 'failed'; code: ErrorCode }

interface Item {
  dev: string
  seq: number
  raw: Uint8Array
}
interface SnapEntry {
  raw: Uint8Array
  snap: Snapshot
  /** 풀린 내용 */
  state: Uint8Array
  /** 채널 관리자의 스냅샷인데 아직 압축 전의 변경과 맞춰 보지 못했다(다른 기기에서 받는 중). 이 위에 스냅샷을 만들지 않는다 */
  unverified?: true
}
interface DocEntry {
  id: Uint8Array
  scope?: Uint8Array
  key: string
  chain: DocChain
  /** 스냅샷 뒤의 낱개 변경 */
  items: Item[]
  log: RecordLog
  /** 받아들인 스냅샷. 다른 것에 다 담긴 것은 두지 않으므로 보통 하나다 */
  snaps: SnapEntry[]
  snapLog: RecordLog
  /** 스냅샷들의 내용을 합친 것 */
  state?: Uint8Array
  /** 낱개 변경이 모두 노트 본문의 것(cid, y)인가. 그런 문서만 스냅샷으로 압축한다 */
  yOnly: boolean
  /** 스냅샷을 만들지 못했을 때의 낱개 변경 수. 같은 상태에서 되풀이하지 않는다 */
  snapTried?: number
  /** 위조한 스냅샷을 버리고 다시 만들 때: 따로 둔 낱개 변경을 꺼내 번호 순으로 다시 잇는다 */
  reload?: true
}
/** 미뤄 둔 문서: 다른 기기에 있지만 받지 않은 지난 내용 */
/** 공유 폴더의 영역 하나: 그 영역의 프레임을 여는 키 */
export interface FolderArea {
  /** 영역 표(hex) */
  tag: string
  /** 비공개 채널의 영역이면 채널 ID(hex). 어느 것인지 아직 모르면 없다 */
  scope?: string
  /** 키의 세대. 아직 모르면 0 */
  epoch: number
  key: Uint8Array
  /** 내용 키가 확인됐는가. 아니면 겉만 열 수 있어 등록 기록과 관리 기록만 읽는다 */
  full: boolean
}

export interface DeferredDoc {
  doc: Uint8Array
  scope?: Uint8Array
  /** 보낸 쪽이 알려 준 달("YYYY-MM") */
  age: string
  /** 그 기기가 가진 변경 수 */
  n: number
}
export type DeferredRow = [doc: Uint8Array, age: string, n: number, scope?: Uint8Array]
export type SnapResult = { status: 'applied' | 'dup' | 'ignored' } | { status: 'pending'; code: ErrorCode; scope?: Uint8Array } | { status: 'rejected'; code: ErrorCode }
interface ChanEntry {
  id: Uint8Array
  hex: string
  chan: Channel
  log: RecordLog
  /** 앞 기록이나 워크스페이스 기록을 기다리는 관리 기록 */
  waiting: Uint8Array[]
}

export interface WorkspaceDeps {
  /** workspaces 폴더 */
  root: string
  device: LocalDevice
  log: ModuleLogger
  now?: () => number
  /** 기록을 읽기 전에 불린다. 여기서 on()으로 듣기 시작하면 보관된 변경도 받는다 */
  attach?: (ws: Workspace) => void
  /** 가입 키를 만드는 조건. 시험에서 가볍게 한다 */
  scrypt?: ScryptParams
  /** 낱개 변경이 이만큼 쌓이면 스냅샷으로 압축한다. 0이면 만들지 않는다. 기본 SNAP_EVERY */
  snapEvery?: number
  /** 스냅샷에 담긴 낱개 변경을 보관하는 기간(ms). 기본 RAW_RETENTION_MS */
  rawRetentionMs?: number
}

export interface Me {
  user: Uint8Array
  bind: Uint8Array
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
/** 그룹 암호에서 만든 것 가운데 보관해 두는 것(WsMeta.gate) */
const gateOf = (s?: { signer: Signer; boxSeed: Uint8Array }) => (s ? Buffer.concat([s.boxSeed, gateIdOf(s.signer.publicKey)]).toString('base64') : undefined)

export class Workspace {
  readonly hex: string
  readonly members: Members
  readonly devHex: string
  private readonly dir: string
  /** 첨부 파일의 바이트(내용의 해시로 보관) */
  readonly blobs: BlobStore
  private readonly docs = new Map<string, DocEntry>()
  /** 보류한 변경: 문서 → "기기:일련번호" → 바이트 */
  private readonly pending = new Map<string, Map<string, Uint8Array>>()
  private pendingCount = 0
  private pendingAdmin: Uint8Array[] = []
  private readonly adminLog: RecordLog
  private readonly regLog: RecordLog
  private readonly metaFile: SealedJson<WsMeta>
  private readonly listeners = new Set<WsListener>()
  /** 이 기기의 보관 파일을 잠그는 것 */
  private readonly local: LocalBox
  private readonly box: Box
  /** 가진 워크스페이스 키와 채널 키 */
  private readonly keys: KeyRing
  /** 비공개 채널과 DM의 관리 기록 체인 */
  private readonly chans = new Map<string, ChanEntry>()
  private myChans = new Set<string>()
  private settling = false
  private settleAgain = false
  private chansDirty = false
  /** 이미 기록한 키 거부(같은 것을 되풀이해 적지 않는다) */
  private readonly keyNoted = new Set<string>()
  /** 관리자 복구의 요청과 승인 */
  private readonly recovery: RecoveryBoard
  private readonly recDoc: Uint8Array
  private readonly recHex: string
  /** 복구 요청이나 승인이 바뀌어 다시 살펴야 한다 */
  private recoverDirty = false
  /** 워크스페이스를 나가겠다고 쓴 사용자(hex). 관리자 기기가 보고 내보낸다 */
  private readonly leavers = new Set<string>()
  private recovering = false
  private readonly now: () => number
  private nameCache?: string
  private lastPhase: WsPhase
  meta!: WsMeta
  /** 지금까지 본 가장 큰 논리 시계 */
  clock = 0
  /** 참여 중에 피어가 이 기기의 등록을 받아 주지 않았을 때의 코드 */
  refusedBy?: ErrorCode
  /** 이번 실행에서 거부한 변경과 멤버 기록의 수(진단용) */
  readonly counters = { rejected: 0, peerRejected: 0, dropped: 0 }
  /** 보류한 스냅샷: 문서 → 바이트. 관리 기록이나 키가 오면 다시 확인한다 */
  private readonly pendingSnaps = new Map<string, Uint8Array>()
  /** 노트·채널을 몰라 보류한 채널 관리자의 스냅샷(SYNC-0208). 노트 본문이 아닌 변경이 들어왔을 때만 다시 본다 */
  private readonly noteWaitSnaps = new Map<string, Uint8Array>()
  private noteInfoDirty = false
  /** 다른 기기에 있지만 받지 않고 미뤄 둔 문서 */
  private readonly deferred = new Map<string, DeferredDoc>()
  /** 미뤄 둔 문서 가운데 받기로 한 것 */
  private readonly wanted = new Set<string>()
  /**
   * 문서가 '지난 내용'이면 그 달("YYYY-MM")을 답하는 함수. 기능 모듈이 attach에서 더한다(대화 조각은 채팅 모듈이 안다).
   * 상대가 청하지 않은 문서 가운데 상대가 정한 달보다 앞의 것은 보내지 않고 미룬다.
   */
  readonly ages: ((doc: Uint8Array, scope?: Uint8Array) => string | undefined)[] = []
  /** 변경의 내용을 더 확인하는 함수. 기능 모듈이 attach에서 더한다 */
  readonly checks: ChangeCheck[] = []
  /**
   * 노트 본문 문서가 지금 속한 공개 채널(hex). 채널이 없는 노트면 null, 모르는 문서면 undefined. 공유 노트 모듈이 attach에서 더한다.
   * 채널 관리자의 스냅샷(format/snapshot.ts의 c)을 누가 만들고 받을지 정한다
   */
  readonly snapChannels: ((doc: Uint8Array) => string | null | undefined)[] = []
  /** 공개 채널의 지금 관리자(사용자 hex, 앞이 먼저 만든다). 모르는 채널이면 undefined. 채팅 모듈이 attach에서 더한다 */
  readonly channelManagers: ((channel: string) => string[] | undefined)[] = []
  private readonly check: ChangeCheck = (c, chain) => {
    for (const f of this.checks) f(c, chain)
  }

  private constructor(
    readonly id: Uint8Array,
    private readonly d: WorkspaceDeps,
  ) {
    this.hex = hex(id)
    this.devHex = hex(d.device.publicKey)
    this.dir = join(d.root, this.hex)
    this.blobs = new BlobStore(join(this.dir, 'blobs'), d.log, short(id))
    this.members = new Members(id)
    this.recovery = new RecoveryBoard(id, this.members)
    this.recDoc = recoverDoc(id)
    this.recHex = hex(this.recDoc)
    this.local = new LocalBox(d.device.storageKey)
    this.box = { publicKey: d.device.boxPublicKey, dh: d.device.dh }
    this.keys = new KeyRing(join(this.dir, 'keys.json'), this.local, `${this.hex}/keys`, d.log)
    this.adminLog = new RecordLog(join(this.dir, 'admin.log'), 'admin', d.log, this.local, `${this.hex}/admin`)
    this.regLog = new RecordLog(join(this.dir, 'regs.log'), 'regs', d.log, this.local, `${this.hex}/regs`)
    this.metaFile = new SealedJson<WsMeta>(join(this.dir, 'meta.json'), this.local, `${this.hex}/meta`, d.log)
    this.now = d.now ?? Date.now
    this.lastPhase = 'joining'
    d.attach?.(this)
  }

  // ---------------------------------------------------------------------------------------------
  // 만들기, 참여, 열기
  // ---------------------------------------------------------------------------------------------

  /** 새 워크스페이스. 만든 기기가 관리자 기기가 된다. 그룹 암호는 가입 키를 만드는 데만 쓰고 보관하지 않는다. */
  static create(d: WorkspaceDeps, me: Me, o: { name: string; userName: string; password: string; params?: ScryptParams }): Workspace {
    const nonce = new Uint8Array(randomBytes(16))
    const ws = new Workspace(workspaceId(d.device.publicKey, nonce), d)
    const adm = admissionOf(o.password, new Uint8Array(randomBytes(16)), o.params ?? SCRYPT_DEFAULT)
    const rec = makeAdmin(d.device, {
      ws: ws.id,
      seq: 1,
      prev: null,
      action: { k: 'create', nonce, name: o.name, u: me.user, un: o.userName, e: d.device.boxPublicKey, bind: me.bind, adm },
      at: ws.now(),
    })
    mkdirSync(ws.dir, { recursive: true })
    ws.meta = { v: 1, id: ws.hex, userName: o.userName, createdAt: ws.now(), peers: [], aiAccess: false, lastRead: {} }
    ws.metaFile.write(ws.meta)
    ws.receiveAdmin(rec.raw)
    d.log.info('ws.created', { ws: short(ws.id) })
    return ws
  }

  /**
   * 초대 코드와 그룹 암호로 참여한다. 이 기기의 등록 기록을 만들어 두고, 다른 기기와 연결되면 내민다.
   * 암호가 없으면 가입 확인 없이 등록한다(이미 참여한 사용자가 새 기기를 더할 때).
   */
  static join(d: WorkspaceDeps, me: Me, o: { invite: string; password: string; userName: string; hub?: string }): Workspace {
    const inv = parseInvite(o.invite)
    // 시그널 서버: 주지 않으면 초대 코드의 것, 빈 글자면 쓰지 않는다
    const hubUrl = o.hub === undefined ? inv.net?.u : o.hub.trim() || undefined
    if (hubUrl !== undefined && !parseHub(hubUrl)) throw new AppError('NET-0025', { field: 'hub', index: 0 })
    const ws = new Workspace(inv.ws, d)
    const secrets = o.password ? admissionSecrets(o.password, inv.salt, inv.params) : undefined
    const gate = secrets ? (['pw', secrets.signer.sign(gateInput(inv.ws, d.device.publicKey, me.user))] as ['pw', Uint8Array]) : undefined
    const reg = makeReg(d.device, { ws: inv.ws, e: d.device.boxPublicKey, user: me.user, name: o.userName, a: 0, auth: ['r', me.bind], gate, at: ws.now() })
    mkdirSync(ws.dir, { recursive: true })
    ws.meta = { v: 1, id: ws.hex, userName: o.userName, createdAt: ws.now(), invite: o.invite.trim(), reg: b64(reg.raw), peers: [], aiAccess: false, lastRead: {}, gate: gateOf(secrets) }
    if (hubUrl !== undefined) ws.meta.boot = { u: hubUrl, pub: inv.net?.pub ?? true, ...ws.bootToken(inv, hubUrl, secrets?.boxSeed) }
    ws.metaFile.write(ws.meta)
    ws.members.addReg(reg.raw)
    ws.regLog.append(reg.raw, true)
    d.log.info('ws.joined', { ws: short(ws.id), gate: gate ? 'pw' : 'none' })
    return ws
  }

  /** 틀린 암호로 참여했을 때 암호를 다시 넣는다. 새 등록 기록을 만든다. */
  rejoin(me: Me, password: string): void {
    if (!this.meta.invite || this.members.length > 0) throw new AppError('SYNC-0404', { ws: short(this.id) })
    const inv = parseInvite(this.meta.invite)
    const secrets = password ? admissionSecrets(password, inv.salt, inv.params) : undefined
    const gate = secrets ? (['pw', secrets.signer.sign(gateInput(inv.ws, this.d.device.publicKey, me.user))] as ['pw', Uint8Array]) : undefined
    const reg = makeReg(this.d.device, { ws: inv.ws, e: this.d.device.boxPublicKey, user: me.user, name: this.meta.userName, a: 0, auth: ['r', me.bind], gate, at: this.now() })
    this.members.addReg(reg.raw)
    this.regLog.append(reg.raw, true)
    this.meta.reg = b64(reg.raw)
    this.meta.gate = gateOf(secrets)
    // 앞서 틀린 암호로 풀지 못한 시그널 서버의 토큰을 다시 풀어 본다
    if (this.meta.boot && !this.meta.boot.t) Object.assign(this.meta.boot, this.bootToken(inv, this.meta.boot.u, secrets?.boxSeed))
    this.outer.clear()
    this.saveMeta()
    this.refusedBy = undefined
    this.emit((l) => l.members?.())
  }

  /** 초대 코드에 잠겨 온 시그널 서버의 토큰을 그룹 암호로 푼다. 그 서버를 쓸 때만. 풀지 못하면 NET-0027을 남기고 토큰 없이 쓴다 */
  private bootToken(inv: Invite, url: string, boxSeed: Uint8Array | undefined): { t?: string } {
    if (!inv.net?.tok || inv.net.u !== url || !boxSeed) return {}
    const t = openInviteToken(boxSeed, inv.ws, inv.net.tok)
    if (t !== undefined) return { t }
    this.d.log.warn('ws.invite.token.failed', { code: 'NET-0027', ws: short(inv.ws) })
    return {}
  }

  /** 보관된 워크스페이스를 연다. 기록을 처음부터 다시 확인한다. */
  static open(d: WorkspaceDeps, idHex: string): Workspace {
    const ws = new Workspace(fromHex(idHex), d)
    const meta = ws.metaFile.read()
    ws.meta = meta ?? { v: 1, id: idHex, userName: '', createdAt: ws.now(), peers: [], aiAccess: false, lastRead: {} }
    if (meta && ws.metaFile.plain) ws.saveMeta() // 잠그기 전에 쓴 파일
    ws.keys.load()
    let bad = 0
    let first: ErrorCode | undefined
    const note = (e: unknown) => {
      if (!(e instanceof AppError)) throw e
      bad++
      first ??= e.code
    }
    // 등록 기록을 먼저 읽는다. 기기를 가리키는 관리 기록(백업 지정, 넘겨주기, 넘겨받기, 복구)은 그 기기의 등록 기록이 있어야 확인된다
    const regs = ws.regLog.load()
    for (const raw of regs) {
      try {
        ws.members.addReg(raw)
      } catch (e) {
        note(e)
      }
    }
    const admins = ws.adminLog.load()
    /** 빠진 기록을 받으면 이어질 관리 기록이 있다. 파일에서 지우지 않고 기다린다 */
    let waiting = false
    for (const raw of admins) {
      try {
        ws.members.addAdmin(raw)
      } catch (e) {
        note(e)
        if (RETRY_ADMIN.has((e as AppError).code)) {
          waiting = true
          if (ws.pendingAdmin.length < PENDING_ADMIN_MAX) ws.pendingAdmin.push(raw)
        }
      }
    }
    if (bad) {
      d.log.warn('sync.store.invalid', { code: 'STORE-0007', file: 'members', count: bad, first, waiting })
      // 기다리는 관리 기록을 지우면, 이 기기가 관리자 기기일 때 같은 자리에 다른 기록을 써서 체인이 갈라질 수 있다
      if (!waiting) ws.adminLog.rewrite(ws.members.records())
      ws.regLog.rewrite(ws.members.registrations())
    }
    // 비공개 채널의 관리 기록. 워크스페이스의 멤버 목록으로 확인하므로 그 뒤에 읽는다
    for (const f of listLogs(join(ws.dir, 'chan'), /^[0-9a-f]{32}\.log$/)) {
      const e = ws.newChan(fromHex(f.slice(0, 32)))
      let dropped = 0
      for (const raw of e.log.load()) {
        try {
          e.chan.add(raw)
        } catch (err) {
          if (!(err instanceof AppError)) throw err
          if (RETRY_ADMIN.has(err.code)) e.waiting.push(raw)
          else dropped++
        }
      }
      if (dropped) {
        d.log.warn('sync.store.invalid', { code: 'STORE-0007', file: 'chan', count: dropped })
        if (e.waiting.length === 0) e.log.rewrite(e.chan.records())
      }
      if (e.chan.length > 0 || e.waiting.length > 0) ws.chans.set(e.hex, e)
    }
    ws.absorbKeys()
    let changes = 0
    ws.purgeOld()
    // 스냅샷만 있고 그 뒤의 변경이 없는 문서도 있다
    const names = new Set([...listLogs(join(ws.dir, 'docs'), /^[0-9a-f]{32}(\.[0-9a-f]{32})?\.log$/), ...listLogs(join(ws.dir, 'docs'), /^[0-9a-f]{32}(\.[0-9a-f]{32})?\.snap$/, 5)])
    for (const f of [...names].sort()) {
      const entry = ws.entryOf(fromHex(f.slice(0, 32)), f.length > 36 ? fromHex(f.slice(33, 65)) : undefined)
      ws.loadSnaps(entry)
      const kept = ws.replay(entry, entry.log.load(), 'doc')
      if (kept > 0 || entry.snaps.length > 0) ws.docs.set(entry.key, entry)
      changes += kept
    }
    ws.lastPhase = ws.phase()
    ws.settle()
    d.log.info('ws.opened', { ws: short(ws.id), phase: ws.lastPhase, admin: ws.members.length, docs: ws.docs.size, count: changes, channels: ws.chans.size, snaps: ws.snapCount() })
    return ws
  }

  // ---------------------------------------------------------------------------------------------
  // 상태
  // ---------------------------------------------------------------------------------------------

  /** 워크스페이스 이름. 만들 때의 관리 기록에 있다 */
  get name(): string {
    if (this.nameCache === undefined && this.members.length > 0) {
      const a = readAdmin(this.members.records()[0]).rec.action
      this.nameCache = a.k === 'create' ? a.name : ''
    }
    return this.nameCache ?? ''
  }

  phase(): WsPhase {
    const S = this.members.latest()
    if (!S) return this.refusedBy ? 'refused' : 'joining'
    if (S.revoked.has(this.devHex)) return 'revoked'
    const me = this.members.device(this.d.device.publicKey)
    if (!me) return 'refused'
    if (S.removed.has(me.user)) return 'revoked'
    return (S.roles.get(me.user) ?? 'member') === 'readonly' ? 'readonly' : 'active'
  }

  /** 이 기기의 사용자 ID(hex)와 역할 */
  self(): { user: string; role: Role } | undefined {
    const me = this.members.device(this.d.device.publicKey)
    const S = this.members.latest()
    return me && S ? { user: me.user, role: S.roles.get(me.user) ?? 'member' } : undefined
  }

  /**
   * 시그널(WebRTC 연결 정보, sync/rtc.ts)을 잠그는 키. 세대를 주지 않으면 지금 세대의 것.
   * 키가 아직 없으면(세대 0, 받지 못한 세대) undefined
   */
  signalKey(epoch?: number): { epoch: number; key: Uint8Array } | undefined {
    const e = epoch ?? this.members.latest()?.epoch ?? 0
    const k = e > 0 ? this.keys.get(WS_KEYS, e) : undefined
    return k && { epoch: e, key: signalKeyOf(k) }
  }

  /** AI가 부른 명령이면 이 워크스페이스에 AI 접근이 켜져 있어야 한다. 아니면 CHAT-0004 */
  requireAi(source: string): void {
    if (source === 'ai' && !this.meta.aiAccess) throw new AppError('CHAT-0004', { ws: short(this.id) })
  }

  /** 이 기기의 등록 기록. 연결할 때 상대에게 내민다 */
  ownReg(): Uint8Array | undefined {
    return this.meta.reg ? new Uint8Array(Buffer.from(this.meta.reg, 'base64')) : undefined
  }

  /**
   * 다른 기기에 알려 줄 초대 코드. 지금의 가입 키에 맞춘다.
   * 시그널 서버(net)를 주면 함께 싣는다. 토큰은 가입 키의 키 교환용 공개 키 앞으로 잠근다. 그 공개 키가 없는 가입 키(예전 것)면 토큰이 있는 서버는 싣지 않는다.
   * 토큰을 잠글 때마다 결과가 달라지므로, 같은 내용이면 지난번 코드를 다시 준다
   */
  invite(net?: { u: string; t?: string; pub: boolean }): string | undefined {
    const adm = this.members.latest()?.admission
    if (!adm) return this.meta.invite
    const base = { ws: this.id, salt: adm.salt, params: { N: adm.N, r: adm.r, p: adm.p } }
    if (!net || (net.t && !adm.x)) return formatInvite(base)
    const key = JSON.stringify([hex(adm.salt), adm.x ? hex(adm.x) : '', net.u, net.t ?? '', net.pub])
    if (this.inviteCache?.key === key) return this.inviteCache.code
    const code = formatInvite({ ...base, net: { u: net.u, pub: net.pub, ...(net.t ? { tok: sealInviteToken(adm.x!, this.id, net.t) } : {}) } })
    this.inviteCache = { key, code }
    return code
  }
  private inviteCache?: { key: string; code: string }

  /** 그룹 암호로 참여했지만 워크스페이스 키를 아직 다 받지 못한 기기의 가입 키(참여용 시그널을 연다, format/joinsig.ts) */
  joinGate(): { box: Box; g: Uint8Array } | undefined {
    const gate = this.gate()
    return gate && { box: boxFromSeed(gate.seed), g: gate.g }
  }

  summary() {
    let changes = 0
    for (const e of this.docs.values()) changes += e.items.length
    return {
      ws: short(this.id),
      phase: this.phase(),
      admin: this.members.length,
      regs: this.members.regIds().length,
      docs: this.docs.size,
      changes,
      pending: this.pendingCount,
      pendingAdmin: this.pendingAdmin.length,
      /** 지금 키의 세대(0이면 아직 암호화하지 않는 워크스페이스)와 아직 받지 못한 키의 수 */
      epoch: this.members.latest()?.epoch ?? 0,
      keysMissing: this.missingKeys().length,
      channels: [...this.chans.values()].filter((c) => c.chan.length > 0).length,
      /** 스냅샷을 가진 문서의 수와, 다른 기기에 있지만 받지 않고 미뤄 둔 문서의 수 */
      snaps: this.snapCount(),
      /** 채널 관리자의 스냅샷 가운데 압축 전의 변경과 아직 맞춰 보지 못한 것의 수 */
      unverified: this.unverifiedDocs().length,
      deferred: this.deferred.size,
      ...this.counters,
    }
  }

  on(l: WsListener): () => void {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }
  /** 첨부 파일 받기가 끝났음을 알린다(동기화 관리자가 부른다) */
  blobSettled(hash: string, ok: boolean): void {
    this.emit((l) => l.blob?.(hash, ok))
  }

  private emit(fn: (l: WsListener) => void) {
    for (const l of [...this.listeners]) fn(l)
  }

  /** 이 기기에서 지운 워크스페이스. 더 쓰지 않는다(지운 폴더를 다시 만들지 않게) */
  gone = false

  saveMeta(): void {
    if (this.gone) return
    this.metaFile.write(this.meta)
  }

  /** 연결된 기기가 지금의 관리자 기기면 그 시각을 적는다(한 시간에 한 번만 파일에 씀) */
  noteSeen(devHex: string): void {
    if (this.members.latest()?.adminDev !== devHex || devHex === this.devHex) return
    const now = this.now()
    const before = this.meta.adminSeen ?? 0
    this.meta.adminSeen = now
    if (now - before >= 3_600_000) this.saveMeta()
  }

  /** 관리자 기기를 마지막으로 본 뒤(본 적이 없으면 참여한 뒤) 지난 날 수. 이 기기가 관리자 기기면 undefined */
  adminQuietDays(): number | undefined {
    if (this.adminRole() === 'admin' || !this.members.latest()) return undefined
    return Math.max(0, Math.floor((this.now() - Math.max(this.meta.adminSeen ?? 0, this.meta.createdAt)) / 86_400_000))
  }

  // ---------------------------------------------------------------------------------------------
  // 쓰기
  // ---------------------------------------------------------------------------------------------

  /** 쓸 수 있는 상태가 아니면 사유 코드를 던진다 */
  private requireActive(): void {
    if (this.gone) throw new AppError('SYNC-0407', { ws: short(this.id), reason: 'left' })
    const phase = this.phase()
    if (phase === 'joining') throw new AppError('SYNC-0406', { ws: short(this.id) })
    if (phase === 'refused') throw new AppError('SYNC-0405', { ws: short(this.id) })
    if (phase !== 'active') throw new AppError('SYNC-0407', { ws: short(this.id), reason: phase })
  }

  /**
   * 이 기기가 변경을 쓴다. 확인하고 디스크에 내린 뒤에 알린다. scope를 주면 그 비공개 채널의 문서에 쓴다.
   * 내용은 지금 세대의 키로 암호화한다. 그 키를 아직 받지 못했으면 SYNC-0414.
   */
  write(doc: Uint8Array, payload: Exclude<PlainPayload, { k: 'other' }>, op?: string, scope?: Uint8Array): Applied {
    this.requireActive()
    let sm: number | undefined
    let epoch = this.members.latest()!.epoch
    if (scope) {
      const ch = this.chans.get(hex(scope))?.chan
      if (!ch || !this.inChannel(ch)) throw new AppError('SYNC-0416', { ws: short(this.id), scope: short(scope) })
      sm = ch.length
      epoch = ch.latest()!.epoch
    }
    const key = docKey(doc, scope)
    const entry = this.docs.get(key) ?? this.entryOf(doc, scope)
    const tip = entry.chain.tips().get(this.devHex)
    const seq = (tip?.seq ?? 0) + 1
    const body = this.sealFor(doc, seq, payload, scope, epoch)
    const sealed = makeChange(this.d.device, {
      ws: this.id,
      doc,
      scope,
      seq,
      prev: tip?.hash ?? null,
      m: this.members.length,
      sm,
      clock: this.clock + 1,
      op,
      payload: body,
    })
    const acc = this.accept(entry, sealed.raw)
    try {
      entry.log.append(sealed.raw, true)
    } catch (e) {
      // 디스크에 남지 않은 변경을 체인에 둔 채로 이어 쓰면, 다시 켰을 때 같은 번호를 또 쓰게 된다
      entry.chain = this.rechain(entry)
      throw e
    }
    this.hold(key, entry)
    entry.items.push({ dev: this.devHex, seq: acc.change.seq, raw: sealed.raw })
    noteKind(entry, acc.change)
    this.clock = acc.change.clock
    const applied: Applied = { change: acc.change, hash: acc.hash, raw: sealed.raw, local: true }
    this.track(applied)
    this.emit((l) => l.change?.(applied))
    this.settle()
    return applied
  }

  /**
   * 이 기기가 그 자리에 쓸 내용을 지금 세대의 키로 암호화한다. 키가 아직 없는 워크스페이스(세대 0)면 그대로 돌려준다.
   * 그 세대의 키를 받지 못했으면 SYNC-0414.
   */
  sealFor(doc: Uint8Array, seq: number, payload: Exclude<PlainPayload, { k: 'other' }>, scope?: Uint8Array, epoch?: number): ChangeInput['payload'] {
    epoch ??= (scope ? this.chans.get(hex(scope))?.chan.latest()?.epoch : this.members.latest()?.epoch) ?? 0
    if (epoch === 0 && !scope) return payload
    const k = this.keys.get(scope ? hex(scope) : WS_KEYS, epoch)
    if (!k) throw new AppError('SYNC-0414', { ws: short(this.id), ep: epoch, scope: scope && short(scope) })
    return sealPayload(k, epoch, payload, { ws: this.id, doc, scope, dev: this.d.device.publicKey, seq })
  }

  /** 문서의 변경을 확인하는 것: 워크스페이스 문서는 멤버 목록, 비공개 채널 문서는 그 채널의 관리 기록 */
  private authOf(scope?: Uint8Array): Members | Channel {
    // 아직 받지 못한 채널은 빈 체인으로 본다. 그 채널의 변경은 SYNC-0110으로 기다린다
    return scope ? (this.chans.get(hex(scope))?.chan ?? new Channel(this.members, scope)) : this.members
  }

  /** 암호화한 내용을 푼다. 암호화 여부와 키 세대는 변경에 적힌 위치의 규칙을 따라야 한다 */
  private readonly unseal: Unseal = (c) => {
    const state = c.scope ? this.chans.get(hex(c.scope))?.chan.stateAt(c.sm!) : this.members.stateAt(c.m)
    const epoch = state?.epoch ?? 0
    const p = c.payload
    if (p.k !== 'e') {
      if (epoch > 0 || c.scope) throw new AppError('SYNC-0116', { reason: 'plain', epoch })
      return p
    }
    if (p.ep !== epoch) throw new AppError('SYNC-0116', { reason: 'epoch', ep: p.ep, epoch })
    const key = this.keys.get(c.scope ? hex(c.scope) : WS_KEYS, p.ep)
    if (!key) throw new AppError('SYNC-0115', { ep: p.ep, scope: c.scope && short(c.scope) })
    const plain = openPayload(key, c)
    if (!plain) throw new AppError('SYNC-0117', { ep: p.ep })
    return plain
  }

  private accept(entry: DocEntry, raw: Uint8Array) {
    return entry.chain.accept(raw, this.authOf(entry.scope), this.now(), this.check, this.unseal)
  }

  // ---------------------------------------------------------------------------------------------
  // 관리 동작
  // ---------------------------------------------------------------------------------------------

  /** 이 기기가 관리자 기기인가, 백업 관리자 기기인가 */
  adminRole(): 'admin' | 'backup' | undefined {
    const S = this.members.latest()
    if (!S) return undefined
    return S.adminDev === this.devHex ? 'admin' : S.backupDev === this.devHex ? 'backup' : undefined
  }

  /**
   * 관리 기록 하나를 써서 체인에 잇는다. 보내는 일은 듣는 쪽(동기화 관리자)이 한다.
   * 이 기기가 쓸 수 없는 기록이면 SYNC-0409, 대상이 맞지 않으면 SYNC-0410.
   */
  private admin(action: AdminAction, need: 'admin' | 'backup' = 'admin'): void {
    if (this.adminRole() !== need || this.phase() === 'revoked') throw new AppError('SYNC-0409', { ws: short(this.id), k: action.k, need })
    this.writeAdmin(action)
  }

  /** 관리 기록을 체인 끝에 잇는다. 누가 쓸 수 있는가는 부르는 쪽과 멤버 목록의 규칙이 본다 */
  private writeAdmin(action: AdminAction): void {
    const len = this.members.length
    const prev = this.members.hashAt(len)
    if (!prev) throw new AppError('SYNC-0409', { ws: short(this.id), k: action.k, need: 'admin' })
    const sealed = makeAdmin(this.d.device, { ws: this.id, seq: len + 1, prev, action, at: this.now() })
    try {
      this.members.addAdmin(sealed.raw)
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      // 체인은 그대로다. 받은 기록이 아니라 이 기기가 쓰려던 것이므로 사용자에게 알린다
      throw new AppError('SYNC-0410', { ws: short(this.id), k: action.k, reason: e.context['reason'], refused: e.code })
    }
    this.adminLog.append(sealed.raw, true)
    this.d.log.info('member.record.added', { ws: short(this.id), kind: 'adm', k: action.k, seq: len + 1, local: true })
    if (NARROWING.has(action.k)) this.rebuild()
    this.emit((l) => l.admin?.(sealed.raw))
    this.afterMembers()
  }

  /**
   * 그 기기들이 문서마다 마지막으로 쓴 변경(이 기기가 받은 데까지). 역할을 낮추거나 폐기·내보내는 기록에 적는다.
   * 여기 적힌 것까지만 인정되고, 이 기기에 닿지 않은 변경은 버려진다.
   */
  private capsOf(devs: string[], scope?: Uint8Array): Cap[] {
    const out: Cap[] = []
    for (const e of this.docs.values()) {
      // 비공개 채널 문서의 마지막 인정 변경은 그 채널의 관리 기록에만 적는다
      if (scope ? !e.scope || !eq(e.scope, scope) : e.scope) continue
      const tips = e.chain.tips()
      for (const d of devs) {
        const t = tips.get(d)
        if (t?.hash && t.seq > 0) out.push([fromHex(d), e.id, t.seq, t.hash])
      }
    }
    return out
  }

  private userOf(prefix: string): { user: string; pub: Uint8Array } {
    const hit = this.members.users().filter((u) => u.user.startsWith(prefix))
    if (prefix.length < 16 || hit.length !== 1) throw new AppError('SYNC-0410', { ws: short(this.id), reason: 'user' })
    return { user: hit[0].user, pub: fromHex(hit[0].user) }
  }

  /** 멤버의 역할을 바꾼다. 읽기 전용으로 낮추면 그때까지 받은 변경만 인정된다 */
  setRole(userPrefix: string, role: Role): void {
    const u = this.userOf(userPrefix)
    this.admin({ k: 'role', u: u.pub, role, caps: role === 'readonly' ? this.capsOf(this.members.everyDeviceOf(u.user)) : undefined })
  }

  /** 멤버를 내보낸다. 그 사용자의 모든 기기가 쓸 수 없게 된다 */
  removeMember(userPrefix: string): void {
    const u = this.userOf(userPrefix)
    this.admin({ k: 'remove', u: u.pub, caps: this.capsOf(this.members.everyDeviceOf(u.user)) })
  }

  /** 기기 하나를 폐기한다(잃어버린 기기) */
  revokeDevice(dev: string): void {
    if (!this.members.device(dev) || this.members.latest()?.revoked.has(dev)) throw new AppError('SYNC-0410', { ws: short(this.id), reason: 'device' })
    this.admin({ k: 'revoke', dev: fromHex(dev), caps: this.capsOf([dev]) })
  }

  /**
   * 그룹 암호를 바꾼다. 초대 코드도 바뀐다. 이미 가입한 멤버는 그대로 남고, 옛 암호로는 새로 참여할 수 없다.
   * 암호는 가입 키를 만드는 데만 쓰고 보관하지 않는다.
   */
  changePassword(password: string): void {
    const adm = admissionOf(password, new Uint8Array(randomBytes(16)), this.d.scrypt ?? SCRYPT_DEFAULT)
    this.admin({ k: 'admission', adm, acked: this.members.validRegs() })
  }

  /** 백업 관리자 기기를 정하거나(dev) 없앤다(null). 관리자 기기를 잃었을 때 그 기기가 관리자를 넘겨받는다 */
  setBackup(dev: string | null): void {
    if (dev !== null && !this.members.device(dev)) throw new AppError('SYNC-0410', { ws: short(this.id), reason: 'device' })
    this.admin({ k: 'backup', dev: dev === null ? null : fromHex(dev) })
  }

  /** 백업 관리자 기기가 관리자를 넘겨받는다 */
  takeover(): void {
    this.admin({ k: 'takeover' }, 'backup')
  }

  /** 관리자 기기를 다른 기기로 넘긴다. 받는 기기의 사용자가 관리자 역할이어야 한다 */
  transferAdmin(dev: string): void {
    const S = this.members.latest()
    if (dev === S?.adminDev) throw new AppError('SYNC-0410', { ws: short(this.id), reason: 'admin-device' })
    if (!this.members.device(dev) || S?.revoked.has(dev)) throw new AppError('SYNC-0410', { ws: short(this.id), reason: 'device' })
    this.admin({ k: 'transfer', dev: fromHex(dev) })
  }

  /** 복구 담당 멤버 3명을 정한다. 관리자 기기와 백업 관리자 기기를 모두 잃었을 때 이 가운데 2명의 승인으로 새 관리자 기기를 정한다 */
  setRecovery(userPrefixes: string[]): void {
    const users = userPrefixes.map((p) => this.userOf(p))
    if (users.length !== 3 || new Set(users.map((u) => u.user)).size !== 3) throw new AppError('SYNC-0410', { ws: short(this.id), reason: 'users' })
    this.admin({ k: 'recovery', users: users.map((u) => u.pub) })
  }

  // ---------------------------------------------------------------------------------------------
  // 관리자 복구(sync/recovery.ts)
  // ---------------------------------------------------------------------------------------------

  /**
   * 이 기기를 새 관리자 기기로 해 달라고 요청한다. 복구 담당 2명이 승인하면 이 기기가 관리 기록을 써서 관리자 기기가 된다.
   * 이 기기의 사용자가 복구 담당이면 요청이 곧 승인 하나다.
   */
  requestRecover(): void {
    const S = this.members.latest()
    if (S && this.devHex === S.adminDev) throw new AppError('SYNC-0411', { ws: short(this.id), reason: 'admin-device' })
    if (S && S.recoveryUsers.filter((u) => !S.removed.has(u)).length < RECOVER_NEED) throw new AppError('SYNC-0411', { ws: short(this.id), reason: 'no-recovery' })
    const seq = this.members.length + 1
    const prev = this.members.hashAt(seq - 1)
    if (!prev) throw new AppError('SYNC-0406', { ws: short(this.id) })
    this.write(this.recDoc, { k: 'rcv', seq, prev, at: this.now() })
    this.d.log.info('ws.recover.requested', { ws: short(this.id), seq })
    const me = this.self()
    if (S && me && S.recoveryUsers.includes(me.user)) this.approveRecover(this.devHex)
  }

  /** 이 기기가 낸 요청을 거둔다 */
  cancelRecover(): void {
    if (!this.recovery.has(this.devHex)) throw new AppError('SYNC-0412', { ws: short(this.id), reason: 'request' })
    const seq = this.members.length + 1
    this.write(this.recDoc, { k: 'rcv', seq, prev: this.members.hashAt(seq - 1)!, at: this.now(), off: true })
    this.d.log.info('ws.recover.requested', { ws: short(this.id), seq, off: true })
  }

  /** 복구 담당 멤버의 기기가 그 기기의 요청을 승인한다. 요청이 가리키는 관리 기록 끝과 요청한 기기에 서명한다 */
  approveRecover(dev: string): void {
    const S = this.members.latest()
    const me = this.self()
    if (!S || !me || !S.recoveryUsers.includes(me.user) || S.removed.has(me.user) || S.revoked.has(this.devHex)) throw new AppError('SYNC-0409', { ws: short(this.id), k: 'recover', need: 'recovery' })
    const r = this.recovery.pending().find((x) => x.dev === dev)
    if (!r) throw new AppError('SYNC-0412', { ws: short(this.id), reason: this.recovery.has(dev) ? 'stale' : 'request' })
    const target = fromHex(dev)
    const sig = this.d.device.sign(recoverInput(this.id, r.seq, r.prev, target))
    this.write(this.recDoc, { k: 'rca', dev: target, seq: r.seq, prev: r.prev, sig, at: this.now() })
    this.d.log.info('ws.recover.approved', { ws: short(this.id), seq: r.seq, dev: short(target), count: r.co.size + (r.co.has(me.user) ? 0 : 1) })
  }

  recoverView(): RecoverView {
    const S = this.members.latest()
    const me = this.self()?.user
    if (!S) return { users: [], usable: 0, me: false, requests: [] }
    const pending = this.recovery.pending()
    const own = pending.find((r) => r.dev === this.devHex)
    return {
      users: [...S.recoveryUsers],
      usable: S.recoveryUsers.filter((u) => !S.removed.has(u)).length,
      me: me !== undefined && S.recoveryUsers.includes(me),
      mine: own ? { approvals: own.co.size, stale: false } : this.recovery.has(this.devHex) && !this.recovery.done(this.devHex) ? { approvals: 0, stale: true } : undefined,
      requests: pending
        .filter((r) => r.dev !== this.devHex)
        .map((r) => ({ dev: r.dev, user: r.user, name: r.name, at: r.at, approvals: r.co.size, approved: me !== undefined && r.co.has(me) })),
    }
  }

  /** 복구 문서의 변경이면 요청·승인 목록에 넣는다 */
  private track(a: Applied): void {
    const k = a.change.payload.k
    if (k === 'wsl' && hex(a.change.doc) === this.recHex) {
      const user = this.members.device(a.change.dev)?.user
      if (user) {
        this.leavers.add(user)
      }
      return
    }
    if ((k !== 'rcv' && k !== 'rca') || hex(a.change.doc) !== this.recHex) return
    if (!this.recovery.apply(a.change) && !a.replay) this.d.log.warn('ws.recover.ignored', { code: 'SYNC-0413', ws: short(this.id), dev: short(a.change.dev) })
    this.recoverDirty = true
  }

  /**
   * 요청이나 승인, 멤버 목록이 바뀐 뒤에 부른다. 이 기기의 요청에 승인이 모였으면 관리 기록 'recover'를 쓴다.
   * 변경을 알리는 도중에 문서를 다시 만들지 않도록, 변경을 다 알린 뒤에만 부른다.
   */
  private settleRecover(): void {
    if (!this.recoverDirty || this.recovering) return
    this.recoverDirty = false
    this.recovering = true
    try {
      const mine = this.phase() === 'active' ? this.recovery.pending().find((r) => r.dev === this.devHex) : undefined
      if (mine && mine.co.size >= RECOVER_NEED) {
        try {
          this.writeAdmin({ k: 'recover', co: [...mine.co.values()] })
          this.d.log.info('ws.recover.done', { ws: short(this.id), seq: mine.seq })
        } catch (e) {
          if (!(e instanceof AppError)) throw e
          this.d.log.warn('member.record.rejected', { code: e.code, ws: short(this.id), kind: 'adm', k: 'recover', local: true, ...e.context })
        }
      }
    } finally {
      this.recovering = false
    }
    this.emit((l) => l.recovery?.())
  }

  /**
   * 이 기기의 사용자가 워크스페이스를 나간다. 관리자 기기에 요청을 쓰고 'requested'를 돌려준다.
   * 아직 들어오지 못했거나 이미 내보내졌거나 혼자 남은 워크스페이스면 요청할 것이 없어 'alone'(이 기기에서 지우기만 하면 된다).
   * 관리자 기기의 사용자는 다른 멤버가 있는 동안 나갈 수 없다(SYNC-0419): 관리자를 넘긴 뒤에 나간다.
   */
  leave(): 'requested' | 'alone' {
    const S = this.members.latest()
    const me = this.self()
    if (!S || !me || this.phase() === 'revoked') return 'alone'
    const others = this.members.users().filter((u) => u.user !== me.user)
    if (others.length === 0) return 'alone'
    const adminUser = this.members.device(S.adminDev)?.user
    if (adminUser === me.user) throw new AppError('SYNC-0419', { ws: short(this.id), reason: 'admin', others: others.length })
    this.write(this.recDoc, { k: 'wsl', at: this.now() })
    this.d.log.info('ws.leave.requested', { ws: short(this.id) })
    return 'requested'
  }

  /** 이 기기가 관리자 기기면, 나가겠다고 쓴 사용자를 내보낸다(관리자 기기의 사용자는 빼고) */
  private settleLeavers(): void {
    // 관리자를 넘겨받은 뒤에도 남은 요청을 처리하도록 요청이 있으면 매번 본다(내보낸 사용자는 목록에서 뺀다)
    if (this.leavers.size === 0) return
    const S = this.members.latest()
    if (!S) return
    for (const u of [...this.leavers]) if (S.removed.has(u)) this.leavers.delete(u)
    if (S.adminDev !== this.devHex || this.phase() !== 'active') return
    const adminUser = this.members.device(S.adminDev)?.user
    for (const user of [...this.leavers]) {
      if (user === adminUser || !this.members.users().some((u) => u.user === user)) continue
      try {
        this.writeAdmin({ k: 'remove', u: fromHex(user), caps: this.capsOf(this.members.everyDeviceOf(user)) })
        this.d.log.info('ws.member.left', { ws: short(this.id), user: user.slice(0, 8) })
      } catch (e) {
        if (!(e instanceof AppError)) throw e
        this.d.log.warn('member.record.rejected', { code: e.code, ws: short(this.id), kind: 'adm', k: 'remove', local: true, ...e.context })
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // 키(keys.ts)
  // ---------------------------------------------------------------------------------------------

  /**
   * 기록이 바뀐 뒤의 뒷일을 한곳에서 한다: 받은 키 넣기, 필요한 키 교체, 채널 관리자의 일, 관리자 복구의 완료.
   * 관리 기록을 쓰면 문서를 다시 만들 수 있으므로 변경을 다 알린 뒤에만 부른다. 하는 도중에 다시 불리면 한 번 더 돈다.
   */
  private settle(): void {
    if (this.settling) {
      this.settleAgain = true
      return
    }
    this.settling = true
    try {
      for (let i = 0; i < 8; i++) {
        this.settleAgain = false
        if (this.absorbKeys()) this.retryPending()
        this.settleKeys()
        this.settleChannels()
        this.settleRecover()
        this.settleLeavers()
        if (this.pendingSnaps.size > 0) this.retrySnaps()
        if (this.noteWaitSnaps.size > 0 && this.noteInfoDirty) {
          this.noteInfoDirty = false
          const all = [...this.noteWaitSnaps.values()]
          this.noteWaitSnaps.clear()
          for (const raw of all) this.receiveSnap(raw)
        }
        this.settleSnaps()
        if (!this.settleAgain) break
      }
    } finally {
      this.settling = false
    }
    if (this.chansDirty) {
      this.chansDirty = false
      // 이 기기의 사용자가 새로 든 채널이 있으면 지난 변경을 받아야 한다
      let joined = false
      const mine = new Set<string>()
      for (const e of this.chans.values()) {
        if (!e.chan.latest() || !this.inChannel(e.chan)) continue
        mine.add(e.hex)
        if (!this.myChans.has(e.hex)) joined = true
      }
      this.myChans = mine
      this.emit((l) => l.channels?.())
      if (joined) this.emit((l) => l.resync?.())
    }
  }

  /** 키 교체 기록에 이 기기 앞으로 실린 키를 꺼내 넣는다. 새로 얻은 것이 있으면 true */
  private absorbKeys(): boolean {
    let got = false
    const scan = (name: string, scope: Uint8Array | undefined, epoch: number, len: number, actionAt: (pos: number) => AdminAction | undefined) => {
      if (epoch === 0 || this.keys.epochs(name).length >= epoch) return
      for (let pos = 1; pos <= len; pos++) {
        const a = actionAt(pos)
        if (a?.k !== 'rekey' || !a.id || this.keys.get(name, a.epoch)) continue
        const mine = a.keys.find(([d]) => eq(d, this.d.device.publicKey))
        if (!mine) continue // 이 기록 뒤에 등록한 기기다. 키를 가진 멤버에게서 받는다
        const key = unwrapKey(this.box, mine[1], keyPlace(this.id, scope, a.epoch, this.d.device.publicKey))
        if (!key || !eq(keyId(key), a.id)) {
          this.noteKeyRejected(`${name}:${a.epoch}:record`, { via: 'record', ep: a.epoch, scope: scope && short(scope) })
          continue
        }
        this.keys.learn(name, a.epoch, key)
        this.d.log.info('ws.key.received', { ws: short(this.id), via: 'record', ep: a.epoch, scope: scope && short(scope) })
        got = true
      }
    }
    const S = this.members.latest()
    if (S) scan(WS_KEYS, undefined, S.epoch, this.members.length, (p) => this.members.actionAt(p))
    for (const e of this.chans.values()) {
      const CS = e.chan.latest()
      if (CS) scan(e.hex, e.id, CS.epoch, e.chan.length, (p) => e.chan.actionAt(p))
    }
    if (got) this.chansDirty = true
    return got
  }

  private noteKeyRejected(id: string, ctx: Record<string, unknown>): void {
    if (this.keyNoted.has(id)) return
    if (this.keyNoted.size > 1000) this.keyNoted.clear()
    this.keyNoted.add(id)
    this.d.log.warn('ws.key.rejected', { code: 'SYNC-0415', ws: short(this.id), ...ctx })
  }

  /** 아직 받지 못한 키: [채널 ID(워크스페이스 키는 null), 세대]. 연결된 멤버에게 청한다 */
  missingKeys(): [Uint8Array | null, number][] {
    const out: [Uint8Array | null, number][] = []
    const need = (name: string, scope: Uint8Array | null, epoch: number, ids: Map<number, Uint8Array>) => {
      if (this.keys.epochs(name).length >= epoch) return
      for (let e = 1; e <= epoch; e++) if (ids.has(e) && !this.keys.get(name, e)) out.push([scope, e])
    }
    const S = this.members.latest()
    if (S) need(WS_KEYS, null, S.epoch, S.keyIds)
    for (const e of this.chans.values()) {
      const CS = e.chan.latest()
      if (CS && this.inChannel(e.chan)) need(e.hex, e.id, CS.epoch, CS.keyIds)
    }
    return out
  }

  /**
   * 상대 기기가 청한 키를 그 기기 앞으로 감싼다. 상대가 지금 멤버가 아니면 주지 않고,
   * 채널 키는 상대의 사용자가 지금 그 채널에 있을 때만 준다.
   */
  keysFor(peer: Uint8Array, want: [Uint8Array | null, number][]): [Uint8Array | null, number, Uint8Array][] {
    const S = this.members.latest()
    const info = this.members.device(peer)
    if (!S || !info || S.revoked.has(hex(peer)) || S.removed.has(info.user)) return []
    const out: [Uint8Array | null, number, Uint8Array][] = []
    for (const [scope, epoch] of want.slice(0, 500)) {
      if (scope && !this.sharesChannel(hex(scope), peer, 'docs')) continue
      const key = this.keys.get(scope ? hex(scope) : WS_KEYS, epoch)
      if (key) out.push([scope, epoch, wrapKey(info.e, key, keyPlace(this.id, scope ?? undefined, epoch, peer))])
    }
    return out
  }

  /** 다른 기기가 건넨 키. 이 기기 앞으로 풀리고 관리 기록의 견줌값과 맞는 것만 넣는다. 넣은 수를 돌려준다 */
  acceptKeys(list: [Uint8Array | null, number, Uint8Array][], from?: string): number {
    let got = 0
    for (const [scope, epoch, wrapped] of list) {
      const name = scope ? hex(scope) : WS_KEYS
      if (this.keys.get(name, epoch)) continue
      const id = scope ? this.chans.get(name)?.chan.latest()?.keyIds.get(epoch) : this.members.latest()?.keyIds.get(epoch)
      if (!id) continue // 그 세대의 키 교체 기록을 아직 받지 못했다. 받은 뒤에 다시 청한다
      const key = unwrapKey(this.box, wrapped, keyPlace(this.id, scope ?? undefined, epoch, this.d.device.publicKey))
      if (!key || !eq(keyId(key), id)) {
        this.noteKeyRejected(`${name}:${epoch}:${from ?? ''}`, { via: 'peer', ep: epoch, scope: scope ? short(scope) : undefined, conn: from })
        continue
      }
      this.keys.learn(name, epoch, key)
      got++
    }
    if (got) {
      this.d.log.info('ws.key.received', { ws: short(this.id), via: 'peer', count: got, conn: from })
      this.chansDirty = true
      this.retryPending(from)
      this.settle()
      this.emit((l) => l.members?.())
      this.dropGate()
    }
    return got
  }

  /** 마지막 키 교체 뒤에 누군가 빠졌는가(키가 아직 없는 것도 포함) */
  private needsRekey(epoch: number, len: number, actionAt: (pos: number) => AdminAction | undefined): boolean {
    if (epoch === 0) return true
    for (let pos = len; pos >= 1; pos--) {
      const k = actionAt(pos)?.k
      if (k === 'rekey') return false
      if (k === 'remove' || k === 'revoke') return true
    }
    return false
  }

  /** 관리자 기기의 일: 키가 없는 워크스페이스에 첫 키를 만들고, 멤버를 내보내거나 기기를 폐기한 뒤에 키를 바꾼다 */
  private settleKeys(): void {
    const S = this.members.latest()
    if (!S || S.adminDev !== this.devHex || this.phase() !== 'active') return
    if (!this.needsRekey(S.epoch, this.members.length, (p) => this.members.actionAt(p))) return
    const epoch = S.epoch + 1
    const key = randomKey()
    const keys = this.members
      .users()
      .flatMap((u) => u.devices)
      .map((d): [Uint8Array, Uint8Array] => [fromHex(d), wrapKey(this.members.device(d)!.e, key, keyPlace(this.id, undefined, epoch, fromHex(d)))])
    try {
      this.writeAdmin({ k: 'rekey', epoch, keys, id: keyId(key) })
      this.d.log.info('ws.key.rotated', { ws: short(this.id), ep: epoch, count: keys.length })
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      this.d.log.warn('member.record.rejected', { code: e.code, ws: short(this.id), kind: 'adm', k: 'rekey', local: true, ...e.context })
    }
  }

  // ---------------------------------------------------------------------------------------------
  // 비공개 채널과 DM
  // ---------------------------------------------------------------------------------------------

  private newChan(id: Uint8Array): ChanEntry {
    const h = hex(id)
    return { id, hex: h, chan: new Channel(this.members, id), log: new RecordLog(join(this.dir, 'chan', `${h}.log`), 'chan', this.d.log, this.local, `${this.hex}/chan/${h}`), waiting: [] }
  }

  /** 이 기기의 사용자가 지금 그 채널에 있고 이 기기가 채널에서 빠지지 않았는가 */
  private inChannel(ch: Channel): boolean {
    const me = this.members.device(this.d.device.publicKey)
    const S = ch.latest()
    return !!me && !!S && ch.usersNow().includes(me.user) && !S.revoked.has(this.devHex)
  }

  /**
   * 그 채널의 것을 상대 기기에 보내도 되는가. 변경과 키(docs)는 지금 채널에 있는 사용자의 기기에만,
   * 관리 기록(records)은 채널에 있었던 사용자의 기기에도 보낸다(빠졌다는 것을 알 수 있게).
   */
  /** 이 기기가 아는 비공개 채널(또는 DM)인가 */
  isPrivateChannel(id: string): boolean {
    return this.chans.has(id)
  }

  sharesChannel(scope: string, peer: Uint8Array, what: 'docs' | 'records'): boolean {
    const ch = this.chans.get(scope)?.chan
    const S = ch?.latest()
    const user = this.members.device(peer)?.user
    if (!ch || !S || !user) return false
    return what === 'records' ? S.users.includes(user) : ch.usersNow().includes(user) && !S.revoked.has(hex(peer))
  }

  /** 상대와 견줄 채널 목록: 채널 ID, 관리 기록의 길이, 끝의 해시 */
  chanTips(peer: Uint8Array): [id: Uint8Array, n: number, tip: Uint8Array][] {
    const out: [Uint8Array, number, Uint8Array][] = []
    for (const e of this.chans.values()) if (e.chan.length > 0 && this.sharesChannel(e.hex, peer, 'records')) out.push([e.id, e.chan.length, e.chan.hashAt(e.chan.length)!])
    return out
  }

  chanRecords(scope: Uint8Array): Uint8Array[] {
    return this.chans.get(hex(scope))?.chan.records() ?? []
  }

  /** 이 기기의 사용자가 들어 있는 비공개 채널과 DM */
  channelViews(): ChannelView[] {
    const out: ChannelView[] = []
    for (const e of this.chans.values()) {
      const S = e.chan.latest()
      if (!S || !this.inChannel(e.chan)) continue
      out.push({
        id: e.hex,
        dm: S.dm,
        users: e.chan.usersNow(),
        admin: S.adminDev === this.devHex,
        adminUser: this.members.device(S.adminDev)?.user,
        ready: S.epoch > 0 && !!this.keys.get(e.hex, S.epoch),
      })
    }
    return out
  }

  /** 비공개 채널의 관리 기록 위치 pos에서 채널 관리자 기기의 사용자(hex). 채널 설정의 권한을 그 변경이 적은 위치로 판단할 때 쓴다 */
  channelAdminAt(scope: string, pos: number): string | undefined {
    const e = this.chans.get(scope)
    const S = e && pos <= e.chan.length ? e.chan.stateAt(pos) : undefined
    return S ? this.members.device(S.adminDev)?.user : undefined
  }

  private receiveChanAdmin(scope: Uint8Array, raw: Uint8Array, from?: string): { status: 'added' | 'dup' | 'replaced' | 'pending' | 'rejected'; code?: ErrorCode } {
    const r = this.applyChanAdmin(scope, raw)
    if (r.status === 'added' || r.status === 'replaced') {
      this.emit((l) => l.admin?.(raw, from, scope))
      this.afterChannels(from)
    }
    return r
  }

  private applyChanAdmin(scope: Uint8Array, raw: Uint8Array): { status: 'added' | 'dup' | 'replaced' | 'pending' | 'rejected'; code?: ErrorCode } {
    const key = hex(scope)
    let e = this.chans.get(key)
    if (!e) {
      if (this.chans.size >= MAX_CHANNELS) return { status: 'rejected', code: 'SYNC-0408' }
      e = this.newChan(scope)
    }
    let r
    try {
      r = e.chan.add(raw)
    } catch (err) {
      if (!(err instanceof AppError)) throw err
      if (RETRY_ADMIN.has(err.code)) {
        this.chans.set(key, e)
        if (e.waiting.length < CHAN_WAITING_MAX && !e.waiting.some((p) => Buffer.compare(p, raw) === 0)) e.waiting.push(raw)
        return { status: 'pending', code: err.code }
      }
      this.counters.rejected++
      this.d.log.warn('member.record.rejected', { code: err.code, ws: short(this.id), kind: 'adm', scope: short(scope), ...err.context })
      return { status: 'rejected', code: err.code }
    }
    if (r.status === 'dup') return { status: 'dup' }
    this.chans.set(key, e)
    const { rec } = readAdmin(raw)
    if (r.status === 'replaced') e.log.rewrite(e.chan.records())
    else e.log.append(raw, true)
    this.d.log.info('member.record.added', { ws: short(this.id), kind: 'adm', scope: short(scope), k: rec.action.k, seq: rec.seq, replaced: r.status === 'replaced' ? r.discarded : undefined })
    this.chansDirty = true
    if (r.status === 'replaced' || CH_NARROWING.has(rec.action.k)) this.rebuild()
    return { status: r.status }
  }

  /** 앞 기록이나 워크스페이스 기록을 기다리던 채널 관리 기록을 다시 확인한다 */
  private retryChanWaiting(from?: string): void {
    for (const e of this.chans.values()) {
      for (let progress = true; progress && e.waiting.length > 0; ) {
        progress = false
        const waiting = e.waiting
        e.waiting = []
        for (const raw of waiting) {
          const r = this.applyChanAdmin(e.id, raw).status
          if (r === 'added' || r === 'replaced') {
            progress = true
            this.emit((l) => l.admin?.(raw, from, e.id))
          }
        }
      }
    }
  }

  private afterChannels(from?: string): void {
    this.retryChanWaiting(from)
    this.retryPending(from)
    this.settle()
  }

  /** 워크스페이스 관리 기록의 갈래가 바뀌었다: 채널의 관리 기록을 보관한 것으로 처음부터 다시 확인한다 */
  private rebuildChans(): void {
    for (const [key, old] of [...this.chans]) {
      const e = this.newChan(old.id)
      let dropped = 0
      for (const raw of [...old.chan.records(), ...old.waiting]) {
        try {
          e.chan.add(raw)
        } catch (err) {
          if (!(err instanceof AppError)) throw err
          if (RETRY_ADMIN.has(err.code)) e.waiting.push(raw)
          else dropped++
        }
      }
      if (dropped) {
        this.d.log.warn('sync.store.invalid', { code: 'STORE-0007', file: 'chan', count: dropped })
        e.log.rewrite(e.chan.records())
      }
      this.chans.set(key, e)
    }
    this.chansDirty = true
  }

  /** 채널의 관리 기록 하나를 써서 체인에 잇는다. 멤버 규칙이 거절하면 SYNC-0418 */
  private chanAdmin(e: ChanEntry, action: AdminAction): void {
    const len = e.chan.length
    const sealed = makeAdmin(this.d.device, { ws: this.id, scope: e.id, m: this.members.length, seq: len + 1, prev: len ? e.chan.hashAt(len)! : null, action, at: this.now() })
    try {
      e.chan.add(sealed.raw)
    } catch (err) {
      if (!(err instanceof AppError)) throw err
      throw new AppError('SYNC-0418', { ws: short(this.id), k: action.k, reason: err.context['reason'], refused: err.code })
    }
    e.log.append(sealed.raw, true)
    this.d.log.info('member.record.added', { ws: short(this.id), kind: 'adm', scope: short(e.id), k: action.k, seq: len + 1, local: true })
    this.chansDirty = true
    if (CH_NARROWING.has(action.k)) this.rebuild()
    this.emit((l) => l.admin?.(sealed.raw, undefined, e.id))
  }

  private chanUser(prefix: string): { user: string; pub: Uint8Array } {
    const hit = this.members.users().filter((u) => u.user.startsWith(prefix))
    if (prefix.length < 16 || hit.length !== 1) throw new AppError('SYNC-0418', { ws: short(this.id), reason: 'user' })
    return { user: hit[0].user, pub: fromHex(hit[0].user) }
  }

  /**
   * 비공개 채널이나 DM을 만든다. 만든 기기가 채널 관리자가 된다. users는 함께할 사용자(이 기기의 사용자는 따로 적지 않아도 든다).
   * 채널이 있다는 것과 그 안의 내용은 채널에 든 사용자의 기기에만 보낸다. 채널 ID를 돌려준다.
   */
  openChannel(userPrefixes: string[], dm: boolean): Uint8Array {
    this.requireActive()
    const me = this.self()!
    const users = [...new Set(userPrefixes.map((p) => this.chanUser(p).user))].filter((u) => u !== me.user)
    if (dm && users.length === 0) throw new AppError('SYNC-0418', { ws: short(this.id), reason: 'users' })
    const nonce = new Uint8Array(randomBytes(16))
    const e = this.newChan(channelId(this.d.device.publicKey, nonce))
    this.chanAdmin(e, { k: 'open', nonce, users: users.map(fromHex), dm: dm ? true : undefined })
    this.chans.set(e.hex, e)
    this.afterChannels() // 채널의 첫 키를 만든다(settleChannels)
    return e.id
  }

  /** 이 기기가 관리자인 채널. 채널이 없거나 이 기기의 사용자가 채널에 없으면 SYNC-0416, 관리자가 아니면 SYNC-0417 */
  private ownChan(ch: string): ChanEntry {
    const e = this.chans.get(ch)
    if (!e || !this.inChannel(e.chan)) throw new AppError('SYNC-0416', { ws: short(this.id), scope: ch.slice(0, 16) })
    if (e.chan.latest()!.adminDev !== this.devHex) throw new AppError('SYNC-0417', { ws: short(this.id), scope: ch.slice(0, 16) })
    return e
  }

  /** 비공개 채널에 멤버를 더한다(채널 관리자만). 더해진 사용자는 지난 글도 읽는다 */
  channelAdd(ch: string, userPrefix: string): void {
    const e = this.ownChan(ch)
    this.chanAdmin(e, { k: 'add', u: this.chanUser(userPrefix).pub })
    this.afterChannels()
  }

  /** 비공개 채널에서 멤버를 뺀다(채널 관리자만). 그때까지 받은 변경만 인정하고, 채널 키를 바꾼다 */
  channelRemove(ch: string, userPrefix: string): void {
    const e = this.ownChan(ch)
    const u = this.chanUser(userPrefix)
    // 이미 빠진 사용자를 다시 빼지 않는다(쓸데없이 키를 바꾸게 된다)
    if (!e.chan.usersNow().includes(u.user)) throw new AppError('SYNC-0418', { ws: short(this.id), k: 'remove', reason: 'user' })
    this.chanAdmin(e, { k: 'remove', u: u.pub, caps: this.capsOf(this.members.everyDeviceOf(u.user), e.id) })
    this.afterChannels() // 키를 바꾼다(settleChannels)
  }

  /**
   * 비공개 채널의 소유자(채널 관리자 기기)를 그 채널에 든 다른 사용자의 기기로 넘긴다(채널 관리자만).
   * 그 사용자의 쓸 수 있는 기기 가운데 가장 나중에 등록한 것을 고른다. 넘긴 뒤에는 이 기기가 멤버를 더하거나 빼지 못한다
   */
  channelTransfer(ch: string, userPrefix: string): void {
    const e = this.ownChan(ch)
    const u = this.chanUser(userPrefix)
    const S = e.chan.latest()!
    if (S.dm) throw new AppError('SYNC-0418', { ws: short(this.id), k: 'transfer', reason: 'dm' })
    const devs = e.chan.usersNow().includes(u.user) ? this.members.devicesOf(u.user).filter((d) => !S.revoked.has(d) && d !== this.devHex) : []
    const dev = devs.pop() // 등록한 차례대로 있다
    if (!dev) throw new AppError('SYNC-0418', { ws: short(this.id), k: 'transfer', reason: 'owner' })
    this.chanAdmin(e, { k: 'transfer', dev: fromHex(dev) })
    this.afterChannels()
  }

  /** 그 사용자가 비공개 채널에 (다시) 들어온 관리 기록의 위치. 채널을 만든 기록이면 1. 들어온 적이 없으면 undefined */
  channelJoinedAt(ch: string, user: string): number | undefined {
    const e = this.chans.get(ch)
    if (!e) return undefined
    let at: number | undefined
    for (let pos = 1; pos <= e.chan.length; pos++) {
      const a = e.chan.actionAt(pos)
      if (a?.k === 'add' && hex(a.u) === user) at = pos
      else if (a?.k === 'open' && e.chan.stateAt(pos)?.users.includes(user)) at = pos
    }
    return at
  }

  /**
   * 채널 관리자의 일. 이 기기가 관리자인 채널마다: 워크스페이스에서 빠진 사용자와 기기를 채널에서도 빼고,
   * 누군가 빠진 뒤에는 채널 키를 바꾼다. 채널 관리자가 빠졌고 이 기기의 사용자가 이어받을 차례면 이어받는다.
   */
  private settleChannels(): void {
    const me = this.members.device(this.d.device.publicKey)
    const wsS = this.members.latest()
    const phase = this.phase()
    if (!me || !wsS || (phase !== 'active' && phase !== 'readonly')) return
    for (const e of this.chans.values()) {
      if (!e.chan.latest() || !this.inChannel(e.chan)) continue
      try {
        let S = e.chan.latest()!
        if (S.adminDev !== this.devHex) {
          if (!e.chan.adminGone() || e.chan.successor() !== me.user) continue
          this.chanAdmin(e, { k: 'succeed' })
          this.settleAgain = true
          S = e.chan.latest()!
        }
        for (const u of S.users) {
          if (S.left.has(u)) continue
          const gone = wsS.removed.has(u)
          if (gone && !S.dm) {
            this.chanAdmin(e, { k: 'remove', u: fromHex(u), caps: this.capsOf(this.members.everyDeviceOf(u), e.id) })
            continue
          }
          // DM은 사람을 빼지 않으므로 기기를 하나씩 뺀다. 폐기된 기기도 같다
          for (const d of this.members.everyDeviceOf(u)) {
            if ((gone || wsS.revoked.has(d)) && !e.chan.latest()!.revoked.has(d)) this.chanAdmin(e, { k: 'revoke', dev: fromHex(d), caps: this.capsOf([d], e.id) })
          }
        }
        S = e.chan.latest()!
        if (!this.needsRekey(S.epoch, e.chan.length, (p) => e.chan.actionAt(p))) continue
        const epoch = S.epoch + 1
        const key = randomKey()
        const keys = e.chan
          .usersNow()
          .flatMap((u) => this.members.devicesOf(u))
          .filter((d) => !S.revoked.has(d))
          .map((d): [Uint8Array, Uint8Array] => [fromHex(d), wrapKey(this.members.device(d)!.e, key, keyPlace(this.id, e.id, epoch, fromHex(d)))])
        this.chanAdmin(e, { k: 'rekey', epoch, keys, id: keyId(key) })
        this.d.log.info('ws.key.rotated', { ws: short(this.id), scope: short(e.id), ep: epoch, count: keys.length })
        this.settleAgain = true
      } catch (err) {
        if (!(err instanceof AppError)) throw err
        this.d.log.warn('member.record.rejected', { code: err.code, ws: short(this.id), kind: 'adm', scope: short(e.id), local: true, ...err.context })
      }
    }
  }

  /** 멤버별 쓸 수 있는 기기(화면용) */
  devices(): { user: string; dev: string; admin: boolean; backup: boolean; me: boolean }[] {
    const S = this.members.latest()
    if (!S) return []
    return this.members
      .users()
      .flatMap((u) => u.devices.map((dev) => ({ user: u.user, dev, admin: dev === S.adminDev, backup: dev === S.backupDev, me: dev === this.devHex })))
  }

  // ---------------------------------------------------------------------------------------------
  // 받기
  // ---------------------------------------------------------------------------------------------

  /** 피어가 보낸 변경 하나 */
  receive(raw: Uint8Array, from?: string, chained = false): ReceiveResult {
    let head: Change
    try {
      head = readChange(raw).change
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      return this.reject(e, undefined)
    }
    if (head.scope) {
      // 이 기기의 사용자가 들어 있지 않은 채널의 변경은 받지 않는다(키가 없어 풀 수도 없다)
      const ch = this.chans.get(hex(head.scope))?.chan
      if (ch?.latest() && !this.inChannel(ch)) return { status: 'ignored' }
    }
    const key = docKey(head.doc, head.scope)
    const known = this.docs.get(key)
    // 받지 않고 미뤄 둔 문서의 새 변경은 두지 않는다. 그 문서를 받을 때 함께 온다
    if (!known && this.deferred.has(key) && !this.wanted.has(key)) {
      this.deferred.get(key)!.n++
      return { status: 'ignored' }
    }
    const entry = known ?? this.entryOf(head.doc, head.scope)
    let acc
    try {
      acc = this.accept(entry, raw)
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      if (RETRY_CHANGE.has(e.code)) {
        this.park(key, head, raw)
        return { status: 'pending', code: e.code, doc: head.doc, scope: head.scope }
      }
      return this.reject(e, head)
    }
    if (acc.status === 'dup') return { status: 'dup' }
    try {
      entry.log.append(raw)
    } catch (e) {
      entry.chain = this.rechain(entry)
      return { status: 'failed', code: (e as AppError).code }
    }
    if (!known) this.hold(key, entry)
    entry.items.push({ dev: hex(acc.change.dev), seq: acc.change.seq, raw })
    noteKind(entry, acc.change)
    if (acc.change.payload.k !== 'y' && acc.change.payload.k !== 'cid') this.noteInfoDirty = true
    if (acc.change.clock > this.clock) this.clock = acc.change.clock
    this.unpark(key, hex(acc.change.dev), acc.change.seq)
    const applied: Applied = { change: acc.change, hash: acc.hash, raw, local: false, from }
    this.track(applied)
    this.emit((l) => l.change?.(applied))
    // 이 변경 다음 번호가 보류돼 있으면 이어서 확인한다
    if (!chained) {
      const dev = hex(acc.change.dev)
      for (let seq = acc.change.seq + 1; ; seq++) {
        const next = this.pending.get(key)?.get(`${dev}:${seq}`)
        if (!next || this.receive(next, from, true).status !== 'applied') break
      }
      this.settle()
    }
    return { status: 'applied' }
  }

  private reject(e: AppError, head: Change | undefined): ReceiveResult {
    this.counters.rejected++
    this.d.log.warn('sync.change.rejected', {
      code: e.code,
      ws: short(this.id),
      doc: head && short(head.doc),
      dev: head && short(head.dev),
      seq: head?.seq,
      opId: head?.op,
      ...e.context,
    })
    return { status: 'rejected', code: e.code, head: head && { doc: head.doc, dev: head.dev, seq: head.seq, op: head.op } }
  }

  private park(doc: string, head: Change, raw: Uint8Array) {
    let m = this.pending.get(doc)
    if (!m) this.pending.set(doc, (m = new Map()))
    const k = `${hex(head.dev)}:${head.seq}`
    if (m.has(k)) return
    m.set(k, raw)
    if (++this.pendingCount <= PENDING_MAX) return
    // 가장 오래 보류한 문서의 가장 오래된 것부터 버린다
    for (const [d, list] of this.pending) {
      const oldest = list.keys().next().value
      if (oldest === undefined) {
        this.pending.delete(d)
        continue
      }
      list.delete(oldest)
      if (list.size === 0) this.pending.delete(d)
      this.pendingCount--
      this.counters.dropped++
      if (this.counters.dropped % 100 === 1) this.d.log.warn('sync.pending.dropped', { code: 'SYNC-0408', ws: short(this.id), count: this.counters.dropped })
      break
    }
  }

  private unpark(doc: string, dev: string, seq: number) {
    const m = this.pending.get(doc)
    if (m?.delete(`${dev}:${seq}`)) {
      this.pendingCount--
      if (m.size === 0) this.pending.delete(doc)
    }
  }

  /** 멤버 기록이 늘었을 때: 보류한 변경을 모두 다시 확인한다 */
  private retryPending(from?: string) {
    if (this.pendingCount === 0) return
    const all = [...this.pending.values()].flatMap((m) => [...m.values()])
    this.pending.clear()
    this.pendingCount = 0
    // 일련번호 순으로 넣어야 앞 변경이 먼저 붙는다
    const ordered = all
      .map((raw) => ({ raw, seq: safeSeq(raw) }))
      .sort((a, b) => a.seq - b.seq)
    for (const { raw } of ordered) this.receive(raw, from)
  }

  /** 피어가 보낸 관리 기록 하나 */
  receiveAdmin(raw: Uint8Array, from?: string): { status: 'added' | 'dup' | 'replaced' | 'pending' | 'rejected'; code?: ErrorCode; scope?: Uint8Array } {
    const scope = scopeOf(raw)
    if (scope) return { ...this.receiveChanAdmin(scope, raw, from), scope }
    const r = this.applyAdmin(raw)
    if (r.status === 'pending') {
      if (this.pendingAdmin.length < PENDING_ADMIN_MAX && !this.pendingAdmin.some((p) => Buffer.compare(p, raw) === 0)) this.pendingAdmin.push(raw)
      return r
    }
    if (r.status === 'added' || r.status === 'replaced') {
      this.emit((l) => l.admin?.(raw, from))
      this.afterMembers(from)
    }
    return r
  }

  /** 관리 기록을 체인에 잇고 보관한다. 이미 받은 변경의 판단이 달라질 수 있는 기록이면 문서를 다시 만든다. */
  private applyAdmin(raw: Uint8Array): { status: 'added' | 'dup' | 'replaced' | 'pending' | 'rejected'; code?: ErrorCode } {
    let r
    try {
      r = this.members.addAdmin(raw)
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      if (RETRY_ADMIN.has(e.code)) return { status: 'pending', code: e.code }
      this.counters.rejected++
      this.d.log.warn('member.record.rejected', { code: e.code, ws: short(this.id), kind: 'adm', ...e.context })
      return { status: 'rejected', code: e.code }
    }
    if (r.status === 'dup') return { status: 'dup' }
    const { rec } = readAdmin(raw)
    if (r.status === 'replaced') {
      this.adminLog.rewrite(this.members.records())
      this.d.log.warn('member.record.added', { ws: short(this.id), kind: 'adm', k: rec.action.k, seq: rec.seq, replaced: r.discarded })
    } else {
      this.adminLog.append(raw, true)
      this.d.log.info('member.record.added', { ws: short(this.id), kind: 'adm', k: rec.action.k, seq: rec.seq })
    }
    // 갈래가 바뀌면 채널의 관리 기록도 다시 확인한다(쓴 기기가 그 위치에서 멤버였는지가 달라질 수 있다)
    if (r.status === 'replaced') this.rebuildChans()
    // 권한을 줄이는 기록은 그보다 먼저 받아 둔 변경에도 적용돼야 한다(기기마다 받는 순서가 달라도 결과가 같게)
    if (r.status === 'replaced' || NARROWING.has(rec.action.k)) this.rebuild()
    return { status: r.status }
  }

  /**
   * 피어가 보낸 등록 기록 하나. offered는 연결한 기기가 자기 것이라고 내민 기록이다:
   * 그 기기의 등록이 유효해질 때만 남긴다.
   */
  receiveReg(raw: Uint8Array, opts: { offered?: boolean; from?: string } = {}): { status: 'added' | 'dup' | 'invalid' | 'rejected'; code?: ErrorCode } {
    let r
    try {
      r = opts.offered ? this.members.offerReg(raw) : this.members.addReg(raw)
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      this.counters.rejected++
      this.d.log.warn('member.record.rejected', { code: e.code, ws: short(this.id), kind: 'reg', ...e.context })
      return { status: 'rejected', code: e.code }
    }
    if (r !== 'added') return { status: r }
    this.regLog.append(raw, true)
    this.d.log.info('member.record.added', { ws: short(this.id), kind: 'reg' })
    this.emit((l) => l.reg?.(raw, opts.from))
    this.afterMembers(opts.from)
    return { status: 'added' }
  }

  private afterMembers(from?: string) {
    // 앞 기록이나 등록 기록을 기다리던 관리 기록
    for (let progress = true; progress && this.pendingAdmin.length > 0; ) {
      progress = false
      const waiting = this.pendingAdmin
      this.pendingAdmin = []
      for (const raw of waiting) {
        const r = this.applyAdmin(raw).status
        if (r === 'pending') this.pendingAdmin.push(raw)
        else if (r === 'added' || r === 'replaced') {
          progress = true
          this.emit((l) => l.admin?.(raw, from))
        }
      }
    }
    this.retryChanWaiting(from)
    this.retryPending(from)
    const phase = this.phase()
    if (phase !== this.lastPhase) {
      if (phase === 'active' && (this.lastPhase === 'joining' || this.lastPhase === 'refused')) this.d.log.info('ws.admitted', { ws: short(this.id) })
      this.lastPhase = phase
      if (phase !== 'joining' && phase !== 'refused') this.refusedBy = undefined
    }
    // 멤버 목록이 바뀌면 유효한 요청과 승인도 달라진다
    this.recoverDirty = true
    this.settle()
    this.dropGate()
    this.emit((l) => l.members?.())
  }

  /** 참여 중에 피어가 이 기기를 받아 주지 않았다 */
  refused(code: ErrorCode): void {
    if (this.members.length > 0 || this.refusedBy === code) return
    this.refusedBy = code
    this.d.log.warn('ws.refused', { code: 'SYNC-0405', ws: short(this.id), remote: code })
    this.emit((l) => l.members?.())
  }

  // ---------------------------------------------------------------------------------------------
  // 다시 확인
  // ---------------------------------------------------------------------------------------------

  /**
   * 관리 기록이 이미 받은 변경의 판단을 바꿀 수 있게 됐다(갈래가 바뀜, 폐기, 내보내기, 역할 변경).
   * 보관해 둔 변경으로 모든 문서의 체인을 처음부터 다시 만들어, 더는 인정되지 않는 변경을 걸러 낸다.
   */
  private rebuild() {
    if (this.docs.size === 0) return
    this.emit((l) => l.rebuilt?.())
    this.recovery.reset()
    this.recoverDirty = true
    let dropped = 0
    for (const [key, entry] of this.docs) {
      const before = entry.items.length
      let raws = entry.items.map((i) => i.raw)
      entry.items = []
      entry.chain = new DocChain(this.id, entry.id, entry.scope)
      entry.yOnly = true
      entry.snapTried = undefined
      // 스냅샷도 다시 본다. 더는 인정되지 않는 것이 있으면 버리고, 보관해 둔 낱개 변경으로 되돌아간다
      const reload = entry.reload === true
      entry.reload = undefined
      const lost = this.recheckSnaps(entry) || reload
      if (lost) raws = [...this.takeArchived(entry), ...raws]
      // 다른 기기에서 받은 변경이 섞였으면 기기마다 번호가 차례대로 오도록 번호 순으로 잇는다
      if (reload) raws = raws.map((raw) => ({ raw, seq: safeSeq(raw) })).sort((a, b) => a.seq - b.seq).map((x) => x.raw)
      if (entry.state) this.emit((l) => l.snapshot?.(entry.id, entry.scope, entry.state!, true))
      const kept = this.replay(entry, raws, 'rebuild', lost)
      dropped += Math.max(0, before - kept)
      if (kept === 0 && entry.snaps.length === 0) this.docs.delete(key)
    }
    this.d.log.warn('sync.rebuilt', { ws: short(this.id), docs: this.docs.size, count: dropped })
  }

  /** 보관된 변경을 순서대로 다시 확인해 체인에 잇는다. 탈락한 것이 있으면 파일을 고쳐 쓴다. 남은 수를 돌려준다. */
  private replay(entry: DocEntry, raws: Uint8Array[], why: 'doc' | 'rebuild', rewrite = false): number {
    let bad = 0
    let first: ErrorCode | undefined
    /** 스냅샷에 담긴 변경이 .log에 남아 있던 것(옮기다가 꺼졌다). 보관 파일로 옮긴다 */
    const covered: Uint8Array[] = []
    const bases = entry.chain.bases()
    /** 변경이 탈락한 기기. 그 뒤의 변경은 이어질 곳이 없으므로 기다리지 않고 버린다 */
    const dead = new Set<string>()
    for (const raw of raws) {
      let dev: string | undefined
      try {
        dev = hex(readChange(raw).change.dev)
        if (dead.has(dev)) throw new AppError('SYNC-0103', { reason: 'after-rejected' })
        const acc = this.accept(entry, raw)
        if (acc.status === 'dup') {
          bad++
          if (acc.change.seq <= (bases.get(dev) ?? 0)) covered.push(raw)
          continue
        }
        entry.items.push({ dev, seq: acc.change.seq, raw })
        noteKind(entry, acc.change)
        if (acc.change.clock > this.clock) this.clock = acc.change.clock
        const applied: Applied = { change: acc.change, hash: acc.hash, raw, local: dev === this.devHex, replay: true }
        this.track(applied)
        this.emit((l) => l.change?.(applied))
      } catch (e) {
        if (!(e instanceof AppError)) throw e
        bad++
        first ??= e.code
        if (!dev) continue
        // 멤버 기록이 더 오면 풀릴 수 있는 것은 보류로 옮긴다
        if (RETRY_CHANGE.has(e.code) && !dead.has(dev)) this.park(entry.key, readChange(raw).change, raw)
        else dead.add(dev)
      }
    }
    if (covered.length) this.archive(entry, covered)
    if (bad - covered.length > 0) this.d.log.warn('sync.store.invalid', { code: 'STORE-0007', file: why, doc: short(entry.id), count: bad - covered.length, first })
    if (bad || rewrite) entry.log.rewrite(entry.items.map((i) => i.raw))
    return entry.items.length
  }

  private rechain(entry: DocEntry): DocChain {
    const chain = new DocChain(this.id, entry.id, entry.scope)
    for (const s of entry.snaps) chain.absorb(s.snap)
    for (const i of entry.items) chain.accept(i.raw, this.authOf(entry.scope), this.now(), this.check, this.unseal)
    return chain
  }

  private entryOf(doc: Uint8Array, scope?: Uint8Array): DocEntry {
    const key = docKey(doc, scope)
    return {
      id: doc,
      scope,
      key,
      chain: new DocChain(this.id, doc, scope),
      items: [],
      log: new RecordLog(join(this.dir, 'docs', `${key}.log`), 'doc', this.d.log, this.local, `${this.hex}/doc/${key}`),
      snaps: [],
      snapLog: new RecordLog(join(this.dir, 'docs', `${key}.snap`), 'snap', this.d.log, this.local, `${this.hex}/snap/${key}`),
      yOnly: true,
    }
  }

  /** 문서를 가진 것으로 올린다. 미뤄 둔 문서였으면 목록에서 뺀다 */
  private hold(key: string, entry: DocEntry): void {
    this.docs.set(key, entry)
    this.wanted.delete(key)
    if (this.deferred.delete(key)) this.emit((l) => l.deferred?.())
  }

  // ---------------------------------------------------------------------------------------------
  // 스냅샷
  // ---------------------------------------------------------------------------------------------

  private snapCount(): number {
    let n = 0
    for (const e of this.docs.values()) if (e.snaps.length > 0) n++
    return n
  }

  /** 그 문서의 스냅샷에 담긴 내용(풀린 것). 스냅샷이 없으면 undefined. 그 뒤의 변경은 docChanges로 읽는다 */
  docState(doc: Uint8Array, scope?: Uint8Array): Uint8Array | undefined {
    return this.docs.get(docKey(doc, scope))?.state
  }

  /** 그 문서의 스냅샷(받은 바이트 그대로) */
  docSnaps(doc: Uint8Array, scope?: Uint8Array): Uint8Array[] {
    return (this.docs.get(docKey(doc, scope))?.snaps ?? []).map((s) => s.raw)
  }

  /**
   * 스냅샷의 자격을 본다: 만든 위치에서 스냅샷을 만들 수 있는 기기였는가, 그 위치의 관리 기록이 같은가,
   * 기기별 끝이 마지막 인정 변경을 넘지 않는가. current이면 서명한 기기가 지금도 관리자 기기(예비 관리자 기기)여야 한다:
   * 자리에서 물러난 기기가 옛 위치를 적어 새로 만든 스냅샷을 받지 않기 위해서다. 이미 받아 둔 것을 다시 볼 때는 보지 않는다.
   */
  private checkStanding(s: Snapshot, current: boolean): void {
    const auth = this.authOf(s.scope)
    if (s.c) this.checkManager(s, current)
    else if (!auth.canSnapshot(s.dev, s.m)) throw new AppError('SYNC-0202', { dev: short(s.dev), m: s.m })
    const at = auth.hashAt(s.m)
    if (!at || !eq(at, s.mh)) throw new AppError('SYNC-0203', { m: s.m })
    if (current && !s.c && !auth.canSnapshot(s.dev, auth.length)) throw new AppError('SYNC-0202', { dev: short(s.dev), m: s.m, reason: 'former' })
    for (const [dev, seq, hash] of s.tips) {
      try {
        auth.checkTip(dev, s.doc, seq, hash, s.m)
      } catch (e) {
        if (e instanceof AppError && e.code === 'SYNC-0105') throw new AppError('SYNC-0205', { dev: short(dev), m: s.m, ...e.context })
        throw e
      }
    }
  }

  /**
   * 공개 채널 관리자의 스냅샷(c): 만든 기기가 그 위치에서 쓸 수 있던 멤버의 기기인가.
   * current이면 지금도 그렇고, 그 사용자가 지금 그 채널의 관리자이며, 노트가 지금 그 채널에 있는가도 본다(모르면 SYNC-0208로 기다린다).
   * 채널 관리자는 논리 시계로 접는 역할이라 이것만으로 내용을 믿지 않는다. 내용은 contentCheck로 압축 전의 변경과 맞춰 본다
   */
  private checkManager(s: Snapshot, current: boolean): void {
    const ch = hex(s.c!)
    if (!this.members.writerAt(s.dev, s.m)) throw new AppError('SYNC-0202', { dev: short(s.dev), m: s.m, reason: 'member' })
    if (!current) return
    const user = this.members.writerAt(s.dev)
    if (!user) throw new AppError('SYNC-0202', { dev: short(s.dev), m: s.m, reason: 'former' })
    const home = this.noteChannel(s.doc)
    if (home === undefined) throw new AppError('SYNC-0208', { doc: short(s.doc), reason: 'note' })
    if (home !== ch) throw new AppError('SYNC-0202', { dev: short(s.dev), m: s.m, reason: 'moved' })
    const mg = this.managersOf(ch)
    if (!mg) throw new AppError('SYNC-0208', { doc: short(s.doc), reason: 'channel' })
    if (!mg.includes(user)) throw new AppError('SYNC-0202', { dev: short(s.dev), m: s.m, reason: 'manager' })
  }

  /** 노트 본문 문서가 속한 공개 채널. 채널이 없으면 null, 모르는 문서면 undefined */
  private noteChannel(doc: Uint8Array): string | null | undefined {
    for (const f of this.snapChannels) {
      const c = f(doc)
      if (c !== undefined) return c
    }
    return undefined
  }

  private managersOf(channel: string): string[] | undefined {
    for (const f of this.channelManagers) {
      const m = f(channel)
      if (m) return m
    }
    return undefined
  }

  /** 맞춰 본 스냅샷을 가리키는 값 */
  private snapId(raw: Uint8Array): string {
    return hex(sha256(raw).subarray(0, 16))
  }

  /** 압축 전의 변경과 맞춰 본 스냅샷으로 적는다(다시 켤 때 다시 맞춰 보지 않게) */
  private markVerified(se: SnapEntry): void {
    se.unverified = undefined
    const id = this.snapId(se.raw)
    const ok = this.meta.snapOk ?? []
    if (ok.includes(id)) return
    // 지금 가진 스냅샷의 것만 남긴다
    const held = new Set<string>()
    for (const e of this.docs.values()) for (const x of e.snaps) if (x.snap.c && !x.unverified) held.add(this.snapId(x.raw))
    this.meta.snapOk = [...ok.filter((x) => held.has(x)), id].slice(-5000)
    this.saveMeta()
  }

  /**
   * 채널 관리자의 스냅샷 se의 내용을 압축 전의 변경과 맞춰 본다.
   * bases는 믿을 수 있는 앞선 스냅샷(관리자 쪽이 만든 것이나 이미 맞춰 본 것), raws는 서명된 낱개 변경이다.
   * bases에서 시작해 raws를 체인에 이어 se의 기기별 끝에 정확히 닿고, 선언과 내용이 같아야 ok.
   * 끝에 닿지 못하면 gap(변경이 모자람), 닿았는데 다르면 forged. accepted는 확인을 통과한 변경이다
   */
  private contentCheck(entry: DocEntry, se: SnapEntry, bases: SnapEntry[], raws: Uint8Array[]): { result: 'ok' | 'gap' | 'forged'; reason?: string; accepted: Uint8Array[] } {
    const wt = new Map(se.snap.tips.map(([d, seq, h]) => [hex(d), { seq, h }]))
    const within = (tips: DeviceTip[]) => tips.every(([d, seq]) => seq <= (wt.get(hex(d))?.seq ?? 0))
    const chain = new DocChain(this.id, entry.id, entry.scope)
    const parts: Uint8Array[] = []
    for (const b of bases) {
      if (b === se || !within(b.snap.tips)) continue
      try {
        chain.absorb(b.snap)
        parts.push(b.state)
      } catch (e) {
        if (!(e instanceof AppError)) throw e
      }
    }
    const list: { raw: Uint8Array; seq: number }[] = []
    const seen = new Set<string>()
    for (const raw of raws) {
      try {
        const c = readChange(raw).change
        const t = wt.get(hex(c.dev))
        if (!eq(c.doc, entry.id) || c.scope || !t || c.seq > t.seq) continue
        const k = `${hex(c.dev)}:${c.seq}`
        if (seen.has(k)) continue
        seen.add(k)
        list.push({ raw, seq: c.seq })
      } catch (e) {
        if (!(e instanceof AppError)) throw e
      }
    }
    list.sort((a, b) => a.seq - b.seq)
    const accepted: Uint8Array[] = []
    const auth = this.authOf(entry.scope)
    for (const { raw } of list) {
      try {
        const acc = chain.accept(raw, auth, this.now(), this.check, this.unseal)
        if (acc.status !== 'applied') continue
        accepted.push(raw)
        if (acc.change.payload.k === 'y') parts.push(acc.change.payload.update)
      } catch (e) {
        if (!(e instanceof AppError)) throw e
      }
    }
    const tips = chain.tips()
    for (const [d, { seq, h }] of wt) {
      const t = tips.get(d)
      if (!t || t.seq < seq) return { result: 'gap', accepted }
      if (!t.hash || !eq(t.hash, h)) return { result: 'forged', reason: 'hash', accepted }
    }
    // 스냅샷이 적은 선언은 그 기기가 실제로 한 것이어야 한다(남의 clientID를 자기 것으로 적으면 그 사람의 글처럼 쓸 수 있다)
    const declared = new Map(chain.declarations().map(([id, d]) => [id, d]))
    for (const [id, dev] of se.snap.cids) if (declared.get(id) !== hex(dev)) return { result: 'forged', reason: 'cid', accepted }
    if (!sameY(parts, se.state)) return { result: 'forged', reason: 'content', accepted }
    return { result: 'ok', accepted }
  }

  /** 받을 때 맞춰 본다: 이 기기가 스냅샷에 담긴 변경을 다 가졌으면 그것으로. 아니면 gap */
  private verifyLocal(entry: DocEntry, se: SnapEntry): 'ok' | 'gap' | { forged: string } {
    if (entry.snaps.some((x) => x.unverified)) return 'gap'
    const wt = new Map(se.snap.tips.map(([d, seq]) => [hex(d), seq]))
    // 가진 스냅샷이 새 것보다 더 나아간 기기가 있으면 나눌 수 없다. 다른 기기에서 변경을 받아 맞춘다
    if (!entry.snaps.every((x) => x.snap.tips.every(([d, seq]) => seq <= (wt.get(hex(d)) ?? 0)))) return 'gap'
    const r = this.contentCheck(entry, se, entry.snaps, entry.items.map((i) => i.raw))
    return r.result === 'forged' ? { forged: r.reason! } : r.result
  }

  /** 압축 전의 변경과 아직 맞춰 보지 못한 스냅샷이 있는 문서 */
  unverifiedDocs(): Uint8Array[] {
    return [...this.docs.values()].filter((e) => e.snaps.some((s) => s.unverified)).map((e) => e.id)
  }

  /**
   * 다른 기기가 맞춰 보려고 청한 것: 그 노트 본문(범위가 없는 문서)의 스냅샷, 따로 둔 낱개 변경, 지금의 낱개 변경.
   * 이 기기에 없으면 undefined. 모두 서명된 것이라 받는 쪽이 다시 확인한다
   */
  verifyMaterial(doc: Uint8Array): { snaps: Uint8Array[]; raws: Uint8Array[] } | undefined {
    const e = this.docs.get(docKey(doc))
    if (!e || !e.yOnly) return undefined
    const raws: Uint8Array[] = []
    for (const f of this.oldFiles()) if (f.key === e.key) raws.push(...this.oldLog(e, f.day).load())
    raws.push(...e.items.map((i) => i.raw))
    return { snaps: e.snaps.map((x) => x.raw), raws: raws.slice(-VERIFY_MAX_RAWS) }
  }

  /**
   * 다른 기기가 보낸 것으로 맞춰 보지 못한 스냅샷을 맞춰 본다. 앞선 스냅샷은 관리자 쪽이 만든 것만 바탕으로 쓴다.
   * 맞으면 sync.snap.verified, 모자라면 다음 기기를 기다린다(sync.snap.unverified). 다르면 그 스냅샷을 버리고(SYNC-0209)
   * 받은 변경으로 문서를 다시 만든다
   */
  verifyWith(doc: Uint8Array, snaps: Uint8Array[], raws: Uint8Array[], from?: string): void {
    const entry = this.docs.get(docKey(doc))
    if (!entry) return
    const targets = entry.snaps.filter((x) => x.unverified)
    if (targets.length === 0) return
    const bases = entry.snaps.filter((x) => !x.unverified)
    const theirs: SnapEntry[] = []
    for (const raw of snaps.slice(0, 64)) {
      if (bases.some((b) => eq(b.raw, raw)) || targets.some((b) => eq(b.raw, raw))) continue
      try {
        const p = parseSnapshot(raw)
        if (!eq(p.snap.ws, this.id) || !eq(p.snap.doc, entry.id) || p.snap.scope || p.snap.c) continue
        theirs.push(this.checkSnap(p, false))
      } catch (e) {
        if (!(e instanceof AppError)) throw e
      }
    }
    const forged: { se: SnapEntry; reason: string }[] = []
    let accepted: Uint8Array[] = []
    let gained = false
    for (const se of targets) {
      const r = this.contentCheck(entry, se, [...bases, ...theirs], raws)
      if (r.result === 'ok') {
        this.markVerified(se)
        // 받은 변경을 따로 둔다: 이 스냅샷만 받은 다른 기기가 청하면 건넨다(스냅샷에 담긴 것이라 체인에는 잇지 않는다)
        const held = this.archivedIds(entry)
        const fresh = r.accepted.filter((raw) => !held.has(hex(sha256(raw))))
        if (fresh.length) this.archive(entry, fresh)
        gained = true
        this.d.log.info('sync.snap.verified', { ws: short(this.id), doc: short(entry.id), dev: short(se.snap.dev), count: r.accepted.length, via: 'peer' })
      } else if (r.result === 'gap') {
        this.d.log.info('sync.snap.unverified', { ws: short(this.id), doc: short(entry.id), dev: short(se.snap.dev), reason: 'gap', count: r.accepted.length, peer: from })
      } else {
        forged.push({ se, reason: r.reason! })
        if (r.accepted.length > accepted.length) accepted = r.accepted
      }
    }
    if (forged.length === 0) {
      if (gained) this.emit((l) => l.material?.(entry.id))
      return
    }
    for (const { se, reason } of forged) {
      this.counters.rejected++
      this.d.log.warn('sync.snap.forged', { code: 'SYNC-0209', ws: short(this.id), doc: short(entry.id), dev: short(se.snap.dev), reason, via: 'peer' })
    }
    // 위조한 스냅샷을 빼고, 관리자 쪽 스냅샷과 받은 변경을 바탕으로 문서를 다시 만든다
    const drop = new Set(forged.map((f) => f.se))
    entry.snaps = [...entry.snaps.filter((x) => !drop.has(x)), ...theirs.filter((t) => !entry.snaps.some((x) => eq(x.raw, t.raw)))]
    entry.state = entry.snaps.length ? mergeY(entry.snaps.map((x) => x.state)) : undefined
    entry.snapLog.rewrite(entry.snaps.map((x) => x.raw))
    const held = this.archivedIds(entry)
    const fresh = accepted.filter((raw) => !held.has(hex(sha256(raw))))
    if (fresh.length) this.archive(entry, fresh)
    entry.reload = true
    this.rebuild()
    this.settle()
    this.emit((l) => l.material?.(entry.id))
  }

  /** 스냅샷의 서명, 자격, 내용을 확인하고 내용을 푼다 */
  private checkSnap(p: { snap: Snapshot; sealed: Sealed }, current: boolean): SnapEntry {
    const s = p.snap
    if (!verifySeal('snap', p.sealed, s.dev)) throw new AppError('SYNC-0201', { dev: short(s.dev) })
    this.checkStanding(s, current)
    const epoch = (s.scope ? this.chans.get(hex(s.scope))?.chan.stateAt(s.m)?.epoch : this.members.stateAt(s.m)?.epoch) ?? 0
    let state: Uint8Array
    if (s.ep === undefined) {
      if (epoch > 0 || s.scope) throw new AppError('SYNC-0116', { reason: 'plain', epoch, snap: true })
      state = s.state
    } else {
      if (s.ep !== epoch) throw new AppError('SYNC-0116', { reason: 'epoch', ep: s.ep, epoch, snap: true })
      const key = this.keys.get(s.scope ? hex(s.scope) : WS_KEYS, s.ep)
      if (!key) throw new AppError('SYNC-0115', { ep: s.ep, scope: s.scope && short(s.scope), snap: true })
      const plain = openSnapState(key, s)
      if (!plain) throw new AppError('SYNC-0117', { ep: s.ep, snap: true })
      state = plain
    }
    // 지금은 노트 본문(Yjs)만 스냅샷으로 받는다. 담긴 항목은 모두 스냅샷에 적힌 선언의 것이어야 한다
    if (s.kind !== 'y') throw new AppError('SYNC-0206', { reason: 'kind' })
    try {
      checkYUpdate(state, new Set(s.cids.map((c) => c[0])))
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      throw new AppError('SYNC-0206', { reason: e.code })
    }
    return { raw: p.sealed.raw, snap: s, state }
  }

  /**
   * 확인한 스냅샷을 문서에 받아들인다: 체인의 끝을 올리고, 거기 담긴 낱개 변경을 보관 파일로 옮기고, 내용을 알린다.
   * 이미 다 담긴 것이면 false. 가진 변경과 어긋나면 SYNC-0204.
   */
  private absorb(entry: DocEntry, se: SnapEntry, from?: string): boolean {
    const bases = entry.chain.bases()
    if (se.snap.tips.every(([d, seq]) => seq <= (bases.get(hex(d)) ?? 0))) return false
    const raised = entry.chain.absorb(se.snap)
    // 새 스냅샷에 다 담긴 옛 스냅샷은 두지 않는다. 다만 채널 관리자의 스냅샷에 담긴 관리자 쪽 스냅샷은 남긴다:
    // 새 기기가 채널 관리자의 스냅샷을 맞춰 볼 때 바탕으로 쓴다(그 뒤의 낱개 변경은 따로 둔 것으로).
    // 아직 맞춰 보지 못한 스냅샷이면 아무것도 덜지 않는다: 위조로 드러나면 앞의 것으로 돌아간다
    const tips = new Map(se.snap.tips.map(([d, seq]) => [hex(d), seq]))
    const covered = (o: SnapEntry) => o.snap.tips.every(([d, seq]) => seq <= (tips.get(hex(d)) ?? 0))
    entry.snaps = [...entry.snaps.filter((o) => se.unverified || !covered(o) || (se.snap.c !== undefined && o.snap.c === undefined)), se]
    entry.state = mergeY(entry.snaps.map((x) => x.state))
    try {
      // 스냅샷을 먼저 남긴다. 그 뒤에 꺼져도 다시 켤 때 .log에 남은 변경을 옮긴다(replay)
      entry.snapLog.rewrite(entry.snaps.map((x) => x.raw))
      const covered = entry.items.filter((i) => i.seq <= (raised.get(i.dev) ?? 0))
      if (covered.length > 0) {
        this.archive(entry, covered.map((i) => i.raw))
        entry.items = entry.items.filter((i) => i.seq > (raised.get(i.dev) ?? 0))
        entry.log.rewrite(entry.items.map((i) => i.raw))
      }
      this.d.log.info('sync.snap.applied', { ws: short(this.id), doc: short(entry.id), dev: short(se.snap.dev), m: se.snap.m, bytes: se.raw.length, count: covered.length, local: from === undefined && eq(se.snap.dev, this.d.device.publicKey) })
    } catch (e) {
      entry.chain = this.rechain(entry)
      throw e
    }
    this.hold(entry.key, entry)
    this.emit((l) => l.snapshot?.(entry.id, entry.scope, entry.state!, false))
    // 스냅샷을 기다리던 변경을 잇는다. 스냅샷에 담긴 것은 이미 받은 것으로 나온다
    const waiting = this.pending.get(entry.key)
    if (waiting) {
      const raws = [...waiting.values()]
      this.pendingCount -= waiting.size
      this.pending.delete(entry.key)
      for (const { raw } of raws.map((raw) => ({ raw, seq: safeSeq(raw) })).sort((a, b) => a.seq - b.seq)) this.receive(raw, from, true)
    }
    this.emit((l) => l.snap?.(se.raw, from, entry.scope))
    return true
  }

  /** 피어가 보낸 스냅샷 하나 */
  receiveSnap(raw: Uint8Array, from?: string): SnapResult {
    const fail = (e: unknown, s?: Snapshot): SnapResult => {
      if (!(e instanceof AppError)) throw e
      this.counters.rejected++
      this.d.log.warn('sync.snap.rejected', { code: e.code, ws: short(this.id), doc: s && short(s.doc), dev: s && short(s.dev), m: s?.m, ...e.context })
      return { status: 'rejected', code: e.code }
    }
    let p: { snap: Snapshot; sealed: Sealed }
    try {
      if (raw.length > MAX_SNAP_BYTES) throw new AppError('SYNC-0207', { bytes: raw.length })
      p = parseSnapshot(raw)
      if (!eq(p.snap.ws, this.id)) throw new AppError('SYNC-0111', { reason: 'snap.w' })
    } catch (e) {
      return fail(e)
    }
    const s = p.snap
    if (s.scope) {
      const ch = this.chans.get(hex(s.scope))?.chan
      if (ch?.latest() && !this.inChannel(ch)) return { status: 'ignored' }
    }
    const key = docKey(s.doc, s.scope)
    const known = this.docs.get(key)
    if (!known && this.deferred.has(key) && !this.wanted.has(key)) return { status: 'ignored' }
    if (known?.snaps.some((o) => eq(o.raw, raw))) return { status: 'dup' }
    const entry = known ?? this.entryOf(s.doc, s.scope)
    // 같은 범위의 스냅샷을 다른 기기가 가졌다: 그 기기에 압축 전의 변경이 있을 수 있으니 맞춰 보지 못한 것을 다시 청한다
    const reask = () => {
      if (entry.snaps.some((x) => x.unverified)) this.emit((l) => l.verify?.(entry.id))
    }
    try {
      const se = this.checkSnap(p, true)
      this.pendingSnaps.delete(key)
      this.noteWaitSnaps.delete(key)
      // 채널 관리자의 스냅샷은 내용을 압축 전의 변경과 맞춰 본다. 변경을 다 가졌으면 지금, 아니면 받아들인 뒤 다른 기기에서 받아 맞춘다
      let check: 'ok' | 'gap' | { forged: string } = 'ok'
      if (se.snap.c) {
        const bases = entry.chain.bases()
        if (se.snap.tips.every(([d, seq]) => seq <= (bases.get(hex(d)) ?? 0))) {
          reask()
          return { status: 'dup' }
        }
        check = this.verifyLocal(entry, se)
        if (typeof check === 'object') throw new AppError('SYNC-0209', { reason: check.forged, via: 'local' })
        if (check === 'gap') se.unverified = true
      }
      if (!this.absorb(entry, se, from)) {
        reask()
        return { status: 'dup' }
      }
      if (se.snap.c && check === 'ok') {
        this.markVerified(se)
        this.d.log.info('sync.snap.verified', { ws: short(this.id), doc: short(entry.id), dev: short(se.snap.dev), via: 'local' })
      } else if (se.unverified) {
        this.d.log.info('sync.snap.unverified', { ws: short(this.id), doc: short(entry.id), dev: short(se.snap.dev), reason: 'wait' })
        this.emit((l) => l.verify?.(entry.id))
      }
    } catch (e) {
      if (e instanceof AppError && RETRY_SNAP.has(e.code)) {
        const wait = e.code === 'SYNC-0208' ? this.noteWaitSnaps : this.pendingSnaps
        if (wait.size >= PENDING_SNAPS_MAX && !wait.has(key)) wait.delete(wait.keys().next().value!)
        wait.set(key, raw)
        return { status: 'pending', code: e.code, scope: s.scope }
      }
      return fail(e, s)
    }
    this.settle()
    return { status: 'applied' }
  }

  /** 관리 기록이나 키가 늘었을 때: 보류한 스냅샷을 다시 확인한다 */
  private retrySnaps(): void {
    const all = [...this.pendingSnaps.values()]
    this.pendingSnaps.clear()
    for (const raw of all) this.receiveSnap(raw)
  }

  /** 보관된 스냅샷을 읽어 체인의 바탕으로 삼는다(앱을 켤 때). 더는 맞지 않는 것은 뺀다 */
  private loadSnaps(entry: DocEntry): void {
    const raws = entry.snapLog.load()
    if (raws.length === 0) return
    let bad = 0
    let first: ErrorCode | undefined
    for (const raw of raws) {
      try {
        const se = this.checkSnap(parseSnapshot(raw), false)
        entry.chain.absorb(se.snap)
        if (se.snap.c && !(this.meta.snapOk ?? []).includes(this.snapId(raw))) se.unverified = true
        entry.snaps.push(se)
      } catch (e) {
        if (!(e instanceof AppError)) throw e
        bad++
        first ??= e.code
      }
    }
    if (bad) {
      this.d.log.warn('sync.store.invalid', { code: 'STORE-0007', file: 'snap', doc: short(entry.id), count: bad, first })
      entry.snapLog.rewrite(entry.snaps.map((x) => x.raw))
    }
    if (entry.snaps.length === 0) return
    entry.state = mergeY(entry.snaps.map((x) => x.state))
    this.emit((l) => l.snapshot?.(entry.id, entry.scope, entry.state!, true))
  }

  /** 문서를 다시 만들 때: 받아 둔 스냅샷의 자격을 다시 본다. 버린 것이 있으면 true */
  private recheckSnaps(entry: DocEntry): boolean {
    if (entry.snaps.length === 0) return false
    const keep: SnapEntry[] = []
    for (const se of entry.snaps) {
      try {
        this.checkStanding(se.snap, false)
        entry.chain.absorb(se.snap)
        keep.push(se)
      } catch (e) {
        if (!(e instanceof AppError)) throw e
        this.d.log.warn('sync.snap.dropped', { code: e.code, ws: short(this.id), doc: short(entry.id), dev: short(se.snap.dev), m: se.snap.m })
      }
    }
    if (keep.length === entry.snaps.length) return false
    entry.snaps = keep
    entry.state = keep.length ? mergeY(keep.map((x) => x.state)) : undefined
    entry.snapLog.rewrite(keep.map((x) => x.raw))
    return true
  }

  /**
   * 스냅샷을 만드는 기기의 일: 낱개 변경이 쌓인 노트 본문을 스냅샷으로 압축한다.
   * 채널이 없는 노트: 관리자 기기는 every개, 백업 관리자 기기는 2배, 관리자 역할인 다른 기기는 3배에서 만든다(앞 기기가 꺼져 있을 때만 일이 돌아오게).
   * 공개 채널의 노트: 그 채널의 첫 관리자 기기가 every개, 다른 관리자 기기가 2배에서 만든다(받는 쪽이 내용을 맞춰 본다).
   * 관리자 쪽 기기는 마지막 관리자 쪽 스냅샷 뒤로 3배(백업 4배, 관리자 역할 5배)가 쌓이면 만든다: 채널 관리자가 없을 때의 예비이자,
   * 새 기기가 채널 관리자의 스냅샷을 맞춰 볼 바탕이다(그 뒤의 낱개 변경이 보관 기간 안에 있어야 맞춰 볼 수 있다).
   * 비공개 채널의 노트는 그 채널의 소유자 기기가 every개에서 만든다
   */
  private settleSnaps(): void {
    const every = this.d.snapEvery ?? SNAP_EVERY
    if (every <= 0 || this.phase() !== 'active') return
    const role = this.adminRole() ?? (this.members.canSnapshot(this.d.device.publicKey, this.members.length) ? 'admins' : undefined)
    const need = role === 'admin' ? every : role === 'backup' ? every * 2 : every * 3
    const me = this.d.device.publicKey
    const myUser = this.members.writerAt(me)
    for (const e of [...this.docs.values()]) {
      if (!e.yOnly) continue
      // 맞춰 보지 못한 스냅샷 위에 만들면 위조한 내용을 이 기기의 서명으로 굳힌다
      if (e.snaps.some((s) => s.unverified)) continue
      let former: boolean
      const home = e.scope ? undefined : this.noteChannel(e.id)
      if (home) {
        // 공개 채널의 노트
        const mg = this.managersOf(home) ?? []
        const rank = myUser ? mg.indexOf(myUser) : -1
        const standing = (s: SnapEntry) => (s.snap.c ? hex(s.snap.c) === home && mg.includes(this.members.writerAt(s.snap.dev) ?? '') : this.members.canSnapshot(s.snap.dev, this.members.length))
        former = e.snaps.some((s) => !standing(s))
        let channel: Uint8Array | undefined
        if (role && (this.sinceStrong(e) >= need + every * 2 || (former && rank < 0 && role === 'admin'))) channel = undefined
        else if (rank >= 0 && (e.items.length >= (rank === 0 ? every : every * 2) || former)) channel = fromHex(home)
        else continue
        if (e.snapTried === e.items.length) continue
        e.snapTried = e.items.length
        this.makeSnapshot(e, channel)
        continue
      }
      if (e.scope) {
        // 비공개 채널의 노트 본문: 채널 키를 가진 채널 관리자(소유자) 기기만 만든다. 워크스페이스 관리자도 채널 밖이면 내용을 풀지 못한다
        const chan = this.chans.get(hex(e.scope))?.chan
        if (!chan || !this.myChans.has(hex(e.scope)) || !chan.canSnapshot(me, chan.length)) continue
        former = e.snaps.some((s) => !chan.canSnapshot(s.snap.dev, chan.length))
        if (e.items.length < every && !former) continue
      } else {
        if (!role) continue
        // 자리에서 물러난 기기가 만든 스냅샷(채널에서 나온 노트의 채널 관리자 스냅샷도)은 새 기기가 받지 않는다. 관리자 기기가 다시 만든다
        former = role === 'admin' && e.snaps.some((s) => s.snap.c !== undefined || !this.members.canSnapshot(s.snap.dev, this.members.length))
        if (e.items.length < need && !former) continue
      }
      // 보류한 변경이 있어도 만든다: 스냅샷은 받아들인 데까지만 담고, 보류한 것은 풀리면 그 뒤에 이어진다
      if (e.snapTried === e.items.length) continue
      e.snapTried = e.items.length
      this.makeSnapshot(e)
    }
  }

  /** 마지막 관리자 쪽 스냅샷(채널 관리자의 것이 아닌 것) 뒤로 쌓인 변경 수 */
  private sinceStrong(e: DocEntry): number {
    const base = new Map<string, number>()
    for (const s of e.snaps) if (!s.snap.c) for (const [d, seq] of s.snap.tips) base.set(hex(d), Math.max(base.get(hex(d)) ?? 0, seq))
    let n = 0
    for (const [d, t] of e.chain.tips()) n += Math.max(0, t.seq - (base.get(d) ?? 0))
    return n
  }

  /** channel을 주면 공개 채널의 관리자로서 만든다(format/snapshot.ts의 c) */
  private makeSnapshot(e: DocEntry, channel?: Uint8Array): void {
    // 비공개 채널의 문서는 채널의 관리 기록 위치(sm)와 채널 키로 만든다. 받는 쪽의 확인(checkSnap)도 같은 체인을 본다
    const auth = this.authOf(e.scope)
    const S = auth.latest()!
    const key = S.epoch > 0 ? this.keys.get(e.scope ? hex(e.scope) : WS_KEYS, S.epoch) : undefined
    const skip = (reason: string, code?: ErrorCode, bytes?: number): void => {
      this.d.log.warn('sync.snap.skipped', { code, ws: short(this.id), doc: short(e.id), reason, bytes })
    }
    // 채널 문서는 언제나 채널 키로 잠근다
    if ((S.epoch > 0 || e.scope) && !key) return skip('key')
    const parts: Uint8Array[] = e.state ? [e.state] : []
    const changes = this.docChanges(e.id, e.scope)
    if (changes.length !== e.items.length) return skip('sealed')
    for (const c of changes) if (c.payload.k === 'y') parts.push(c.payload.update)
    const state = parts.length ? compactY(parts) : undefined
    if (!state) return skip('incomplete')
    const tips: DeviceTip[] = []
    for (const [d, t] of e.chain.tips()) if (t.hash && t.seq > 0) tips.push([fromHex(d), t.seq, t.hash])
    const cids: CidDecl[] = e.chain.declarations().map(([id, d, at]) => [id, fromHex(d), at])
    const m = auth.length
    const head = { ws: this.id, doc: e.id, scope: e.scope, dev: this.d.device.publicKey, m, at: this.now() }
    const sealed = makeSnapshot(this.d.device, { ...head, mh: auth.hashAt(m)!, tips, cids, kind: 'y', state: key ? sealSnapState(key, state, head) : state, ep: key ? S.epoch : undefined, c: channel })
    if (sealed.raw.length > MAX_SNAP_BYTES) return skip('size', 'SYNC-0207', sealed.raw.length)
    try {
      const count = e.items.length
      const se: SnapEntry = { raw: sealed.raw, snap: parseSnapshot(sealed.raw).snap, state }
      if (this.absorb(e, se)) {
        // 이 기기가 가진 변경으로 만든 것이므로 맞춰 본 것과 같다
        if (channel) this.markVerified(se)
        this.d.log.info('sync.snap.made', { ws: short(this.id), doc: short(e.id), m, bytes: sealed.raw.length, count, manager: channel ? true : undefined })
      }
    } catch (err) {
      if (!(err instanceof AppError)) throw err
      skip('failed', err.code)
    }
  }

  // ---------------------------------------------------------------------------------------------
  // 스냅샷에 담긴 낱개 변경의 보관
  // ---------------------------------------------------------------------------------------------

  private oldLog(entry: DocEntry, day: number): RecordLog {
    return new RecordLog(join(this.dir, 'docs', `${entry.key}.old.${day}`), 'old', this.d.log, this.local, `${this.hex}/old/${entry.key}`)
  }

  /** 스냅샷에 담긴 낱개 변경을 따로 둔다. 보관 기간 동안은 작성자의 서명을 다시 확인할 수 있다 */
  private archive(entry: DocEntry, raws: Uint8Array[]): void {
    const log = this.oldLog(entry, Math.floor(this.now() / DAY_MS))
    for (const raw of raws) log.append(raw)
  }

  private oldFiles(): { name: string; key: string; day: number }[] {
    const out: { name: string; key: string; day: number }[] = []
    let names: string[]
    try {
      names = readdirSync(join(this.dir, 'docs'))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw e
    }
    for (const name of names) {
      const m = /^([0-9a-f]{32}(?:\.[0-9a-f]{32})?)\.old\.(\d{1,7})$/.exec(name)
      if (m) out.push({ name, key: m[1], day: Number(m[2]) })
    }
    return out.sort((a, b) => a.day - b.day)
  }

  /** 이미 따로 둔 낱개 변경(바이트의 SHA-256 hex) */
  private archivedIds(entry: DocEntry): Set<string> {
    const out = new Set<string>()
    for (const f of this.oldFiles()) if (f.key === entry.key) for (const raw of this.oldLog(entry, f.day).load()) out.add(hex(sha256(raw)))
    return out
  }

  /** 따로 둔 낱개 변경을 꺼내고 파일을 지운다(스냅샷을 버리고 낱개 변경으로 되돌아갈 때). 옮긴 순서대로 */
  private takeArchived(entry: DocEntry): Uint8Array[] {
    const out: Uint8Array[] = []
    for (const f of this.oldFiles()) {
      if (f.key !== entry.key) continue
      out.push(...this.oldLog(entry, f.day).load())
      this.unlink(f.name)
    }
    return out
  }

  private unlink(name: string): void {
    try {
      unlinkSync(join(this.dir, 'docs', name))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.d.log.warn('sync.store.failed', { code: 'STORE-0006', file: 'old', cause: describeCause(e) })
    }
  }

  /** 보관 기간이 지난 낱개 변경을 지운다 */
  purgeOld(): void {
    const keepFrom = Math.floor((this.now() - (this.d.rawRetentionMs ?? RAW_RETENTION_MS)) / DAY_MS)
    let count = 0
    for (const f of this.oldFiles()) {
      if (f.day >= keepFrom) continue
      this.unlink(f.name)
      count++
    }
    if (count) this.d.log.info('sync.raw.pruned', { ws: short(this.id), count })
  }

  // ---------------------------------------------------------------------------------------------
  // 단계별 받기
  // ---------------------------------------------------------------------------------------------

  /** 문서가 지난 내용이면 그 달 */
  private ageOf(doc: Uint8Array, scope?: Uint8Array): string | undefined {
    for (const f of this.ages) {
      const a = f(doc, scope)
      if (a) return a
    }
    return undefined
  }

  /** 이 기기가 미루지 않고 받는 가장 오래된 달: 지난달. 그보다 앞의 대화는 볼 때 받는다 */
  lazyFrom(): string {
    const d = new Date(this.now())
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7)
  }

  /** 상대가 보내지 않고 미뤘다고 알려 준 문서를 적어 둔다. 이미 가진 문서와 받기로 한 문서는 빼고 적는다 */
  noteDeferred(rows: DeferredRow[]): void {
    let changed = false
    for (const [doc, age, n, scope] of rows) {
      const key = docKey(doc, scope)
      if (this.docs.has(key)) continue
      const had = this.deferred.get(key)
      if (!had && this.deferred.size >= DEFERRED_MAX) continue
      if (!had || had.n < n) {
        this.deferred.set(key, { doc, scope, age, n })
        changed = true
      }
    }
    if (changed) this.emit((l) => l.deferred?.())
  }

  deferredDocs(): DeferredDoc[] {
    return [...this.deferred.values()]
  }

  /** 미뤄 둔 문서를 받기로 한다. 그 뒤에 오는 그 문서의 변경을 받아들인다. 미뤄 둔 문서가 아니면 false */
  want(doc: Uint8Array, scope?: Uint8Array): boolean {
    const key = docKey(doc, scope)
    if (!this.deferred.has(key)) return false
    this.wanted.add(key)
    return true
  }

  // ---------------------------------------------------------------------------------------------
  // 공유 폴더가 쓰는 것(sync/folder.ts). 내용 키는 여기서 나가지 않는다: 겉 잠금 키와 기기 앞으로 감싼 것만 내준다
  // ---------------------------------------------------------------------------------------------

  /** 가입 중에 그룹 암호로 푼 겉 잠금 키(영역 표 → 영역). 내용 키를 받으면 쓰지 않는다 */
  private readonly outer = new Map<string, FolderArea>()
  /** 폴더에서 이 기기 앞으로 온 키 가운데 아직 관리 기록의 견줌값과 맞춰 보지 못한 것(견줌값 → 키) */
  private readonly offered = new Map<string, Uint8Array>()
  private readonly areaMemo = new WeakMap<Uint8Array, { key: Uint8Array; tag: string }>()

  private areaOf(contentKey: Uint8Array): { key: Uint8Array; tag: string } {
    let a = this.areaMemo.get(contentKey)
    if (!a) {
      const key = areaKeyOf(contentKey)
      this.areaMemo.set(contentKey, (a = { key, tag: hex(tagOf(key)) }))
    }
    return a
  }

  /** 이 기기의 서명 공개 키 */
  get devPub(): Uint8Array {
    return this.d.device.publicKey
  }

  /** 이 기기가 열 수 있는 영역. 내용 키를 가진 것이 먼저다 */
  folderAreas(): FolderArea[] {
    const out = new Map<string, FolderArea>()
    const add = (scope: string | undefined, epoch: number, contentKey: Uint8Array, full: boolean) => {
      const a = this.areaOf(contentKey)
      if (!out.has(a.tag)) out.set(a.tag, { tag: a.tag, scope, epoch, key: a.key, full })
    }
    for (const e of this.keys.epochs(WS_KEYS)) add(undefined, e, this.keys.get(WS_KEYS, e)!, true)
    for (const c of this.chans.values()) for (const e of this.keys.epochs(c.hex)) add(c.hex, e, this.keys.get(c.hex, e)!, true)
    for (const k of this.offered.values()) add(undefined, 0, k, false)
    for (const a of this.outer.values()) if (!out.has(a.tag)) out.set(a.tag, a)
    return [...out.values()]
  }

  /** 이 기기의 사용자가 지금 들어 있는 비공개 채널과 DM */
  folderChannels(): { id: Uint8Array; hex: string; epoch: number; records: Uint8Array[]; epochBefore(pos: number): number }[] {
    const out = []
    for (const e of this.chans.values()) {
      const S = e.chan.latest()
      if (S && this.inChannel(e.chan)) out.push({ id: e.id, hex: e.hex, epoch: S.epoch, records: e.chan.records(), epochBefore: (pos: number) => e.chan.epochBefore(pos) })
    }
    return out
  }

  private gate(): { seed: Uint8Array; g: Uint8Array } | undefined {
    if (!this.meta.gate) return undefined
    const b = new Uint8Array(Buffer.from(this.meta.gate, 'base64'))
    return b.length === 40 ? { seed: b.subarray(0, 32), g: b.subarray(32) } : undefined
  }

  /** 그룹 암호로 가입 영역을 열어야 하는 기기인가(참여했지만 워크스페이스 키를 아직 다 받지 못했다) */
  needsGate(): boolean {
    return !!this.gate()
  }

  /** 가입 영역의 키를 지금의 그룹 암호로 감싼 것. 가입 키에 키 교환용 공개 키가 없으면(예전에 만든 것) 비어 있다 */
  folderGates(): { id: string; g: Uint8Array; e: number; make(): Uint8Array }[] {
    const adm = this.members.latest()?.admission
    const phase = this.phase()
    if (!adm?.x || (phase !== 'active' && phase !== 'readonly')) return []
    const x = adm.x
    const g = gateIdOf(adm.pub)
    return this.keys.epochs(WS_KEYS).map((e) => ({ id: `g:${hex(g)}:${e}`, g, e, make: () => wrapKey(x, this.areaOf(this.keys.get(WS_KEYS, e)!).key, gatePlace(this.id, e)) }))
  }

  /**
   * 폴더에서 읽은 가입 영역의 키. 이 기기가 넣은 암호의 것이면 풀어 둔다.
   * other는 다른 암호(다른 가입 키)로 감싼 것, failed는 이 암호의 것인데 풀리지 않는 것이다.
   */
  offerGate(g: Uint8Array, e: number, wrapped: Uint8Array): 'opened' | 'known' | 'other' | 'failed' | 'none' {
    const gate = this.gate()
    if (!gate) return 'none'
    if (!eq(g, gate.g)) return 'other'
    const key = unwrapKey(boxFromSeed(gate.seed), wrapped, gatePlace(this.id, e))
    if (!key) return 'failed'
    const tag = hex(tagOf(key))
    if (this.outer.has(tag)) return 'known'
    if (this.outer.size >= 1024) return 'failed'
    this.outer.set(tag, { tag, epoch: e, key, full: false })
    return 'opened'
  }

  /**
   * 지금 멤버인 다른 기기마다, 그 기기가 받을 수 있는 내용 키를 그 기기 앞으로 감싼 것(keysFor와 같은 조건).
   * mark는 그 키를 가진 기기만 알아보는 표시라, 누가 어느 채널의 키를 받았는지 폴더에서 드러나지 않는다.
   */
  folderDrops(): { id: string; to: Uint8Array; mark: Uint8Array; make(): Uint8Array }[] {
    const S = this.members.latest()
    const phase = this.phase()
    if (!S || (phase !== 'active' && phase !== 'readonly')) return []
    const out: { id: string; to: Uint8Array; mark: Uint8Array; make(): Uint8Array }[] = []
    for (const d of this.members.users().flatMap((u) => u.devices)) {
      if (d === this.devHex) continue
      const dev = fromHex(d)
      const info = this.members.device(dev)
      if (!info || S.revoked.has(d) || S.removed.has(info.user)) continue
      const push = (key: Uint8Array) => {
        const mark = dropMark(key, dev)
        out.push({ id: `k:${hex(mark)}`, to: dev.subarray(0, 8), mark, make: () => wrapKey(info.e, key, dropPlace(this.id, dev)) })
      }
      for (const e of this.keys.epochs(WS_KEYS)) push(this.keys.get(WS_KEYS, e)!)
      for (const c of this.chans.values()) if (this.sharesChannel(c.hex, dev, 'docs')) for (const e of this.keys.epochs(c.hex)) push(this.keys.get(c.hex, e)!)
    }
    return out
  }

  /** 폴더에서 읽은, 이 기기 앞으로 감싼 키. 풀리면 맡아 두고 true. 관리 기록의 견줌값과 맞아야 쓴다(settleDrops) */
  offerDrop(wrapped: Uint8Array): boolean {
    const key = unwrapKey(this.box, wrapped, dropPlace(this.id, this.d.device.publicKey))
    if (!key) return false
    const id = hex(keyId(key))
    if (this.offered.has(id)) return true
    if (this.offered.size >= 4096) this.offered.delete(this.offered.keys().next().value!)
    this.offered.set(id, key)
    return true
  }

  /** 맡아 둔 키 가운데 아직 확인하지 못한 것의 수 */
  get dropsWaiting(): number {
    return this.offered.size
  }

  /** 맡아 둔 키를 관리 기록의 견줌값과 맞춰 본다. 맞는 것은 키 보관함에 넣는다. 넣은 수를 돌려준다 */
  settleDrops(from?: string): number {
    if (this.offered.size === 0) {
      this.dropGate()
      return 0
    }
    let got = 0
    const take = (name: string, ids?: Map<number, Uint8Array>) => {
      for (const [epoch, id] of ids ?? []) {
        const key = this.offered.get(hex(id))
        if (!key) continue
        this.offered.delete(hex(id))
        if (this.keys.learn(name, epoch, key)) got++
      }
    }
    take(WS_KEYS, this.members.latest()?.keyIds)
    for (const e of this.chans.values()) if (this.inChannel(e.chan)) take(e.hex, e.chan.latest()?.keyIds)
    if (got) {
      this.d.log.info('ws.key.received', { ws: short(this.id), via: 'folder', count: got })
      this.chansDirty = true
      this.retryPending(from)
      this.settle()
      this.emit((l) => l.members?.())
    }
    this.dropGate()
    return got
  }

  /** 워크스페이스 키를 다 받았으면 그룹 암호에서 만든 씨앗을 지운다 */
  private dropGate(): void {
    const S = this.members.latest()
    if (!this.meta.gate || !S || S.epoch === 0 || this.keys.epochs(WS_KEYS).length < S.epoch) return
    this.meta.gate = undefined
    this.outer.clear()
    this.saveMeta()
  }

  // ---------------------------------------------------------------------------------------------
  // 교환에 쓰는 것
  // ---------------------------------------------------------------------------------------------

  /** 문서 하나의 보관된 변경(받아들인 순서) */
  docRaws(doc: Uint8Array, scope?: Uint8Array): Uint8Array[] {
    return (this.docs.get(docKey(doc, scope))?.items ?? []).map((i) => i.raw)
  }

  /** 문서 하나의 보관된 변경을 내용을 풀어서 돌려준다(받아들인 순서) */
  docChanges(doc: Uint8Array, scope?: Uint8Array): Change[] {
    const out: Change[] = []
    for (const raw of this.docRaws(doc, scope)) {
      const c = readChange(raw).change
      try {
        c.payload = this.unseal(c)
      } catch (e) {
        if (!(e instanceof AppError)) throw e
        continue
      }
      out.push(c)
    }
    return out
  }

  /** 그 기기가 이 문서에 선언한 Yjs clientID. 비공개 채널의 문서는 채널 ID를 함께 준다 */
  declared(doc: Uint8Array, dev: Uint8Array = this.d.device.publicKey, scope?: Uint8Array): Set<number> {
    return this.docs.get(docKey(doc, scope))?.chain.declared(dev) ?? new Set()
  }

  /**
   * 가진 문서와 기기별 마지막 일련번호. 비공개 채널의 문서는 채널 ID를 함께 적는다.
   * canSee는 상대가 그 채널에 있는가. 채널에 없는 상대에게는 그 채널의 문서가 있다는 것도 알리지 않는다.
   */
  have(only?: { doc: Uint8Array; scope?: Uint8Array }, canSee?: (scope: string) => boolean): [doc: Uint8Array, tips: [dev: Uint8Array, seq: number][], scope?: Uint8Array][] {
    const out: [Uint8Array, [Uint8Array, number][], Uint8Array?][] = []
    const one = only && docKey(only.doc, only.scope)
    for (const [key, e] of this.docs) {
      if (one && key !== one) continue
      if (e.scope && canSee && !canSee(hex(e.scope))) continue
      const tips = [...e.chain.tips()].map(([d, t]) => [fromHex(d), t.seq] as [Uint8Array, number])
      out.push(e.scope ? [e.id, tips, e.scope] : [e.id, tips])
    }
    return out
  }

  /**
   * 상대에게 보낼 것. peer는 상대가 가진 문서(docKey)별·기기별 마지막 일련번호.
   *   raws      상대에게 없는 변경(받아들인 순서대로)
   *   snaps     상대의 끝이 이 기기의 스냅샷보다 앞인 문서의 스냅샷. 그 사이의 낱개 변경은 이 기기에 없다
   *   deferred  상대가 가지지 않은 지난 내용(lazy보다 앞 달의 문서). 보내지 않고 있다는 것만 알린다
   */
  missingFor(peer: Map<string, Map<string, number>>, o: { only?: string; canSee?: (scope: string) => boolean; lazy?: string } = {}): { raws: Uint8Array[]; snaps: Uint8Array[]; deferred: DeferredRow[] } {
    const raws: Uint8Array[] = []
    const snaps: Uint8Array[] = []
    const deferred: DeferredRow[] = []
    for (const [key, e] of this.docs) {
      if (o.only && key !== o.only) continue
      if (e.scope && o.canSee && !o.canSee(hex(e.scope))) continue
      const theirs = peer.get(key)
      if (!theirs && o.lazy) {
        const age = this.ageOf(e.id, e.scope)
        if (age && age < o.lazy) {
          let n = e.items.length
          for (const b of e.chain.bases().values()) n += b
          deferred.push(e.scope ? [e.id, age, n, e.scope] : [e.id, age, n])
          continue
        }
      }
      if (e.snaps.length > 0) {
        let behind = false
        for (const [d, base] of e.chain.bases()) if ((theirs?.get(d) ?? 0) < base) behind = true
        if (behind) for (const x of e.snaps) snaps.push(x.raw)
      }
      for (const i of e.items) if (i.seq > (theirs?.get(i.dev) ?? 0)) raws.push(i.raw)
    }
    return { raws, snaps, deferred }
  }

  /** 문서 하나의 변경 전부(화면을 다시 만들 때) */
  changes(): Iterable<{ doc: Uint8Array; raws: Uint8Array[] }> {
    return [...this.docs.values()].map((e) => ({ doc: e.id, raws: e.items.map((i) => i.raw) }))
  }
}

function safeSeq(raw: Uint8Array): number {
  try {
    return readChange(raw).change.seq
  } catch {
    return 0
  }
}

/** 관리 기록이 비공개 채널의 것이면 그 채널 ID. 읽을 수 없는 기록은 워크스페이스 기록으로 보고 거기서 거부된다 */
function scopeOf(raw: Uint8Array): Uint8Array | undefined {
  try {
    return readAdmin(raw).rec.scope
  } catch {
    return undefined
  }
}

/** 낱개 변경의 내용 종류를 적어 둔다. 노트 본문이 아닌 것이 하나라도 있으면 스냅샷으로 압축하지 않는다 */
function noteKind(entry: DocEntry, c: Change): void {
  if (c.payload.k !== 'cid' && c.payload.k !== 'y') entry.yOnly = false
}

function listLogs(dir: string, pattern: RegExp, ext = 4): string[] {
  try {
    return readdirSync(dir)
      .filter((f) => pattern.test(f))
      .map((f) => f.slice(0, -ext))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e
  }
}
