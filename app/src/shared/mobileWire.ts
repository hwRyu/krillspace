// 폰 연결(설정 > 모바일)의 암호화 통로. 폰 웹 앱과 메인이 같은 코드를 쓴다.
// - 처음 주고받기: 메인이 hello(challenge 32바이트)를, 폰이 auth(nonce 32바이트와 연결 표 ID 또는 기기 ID)를 글로 보낸다.
// - 키: HKDF-SHA256(비밀, salt = challenge || nonce, info = 방향). 비밀은 처음 연결이면 QR에 든 일회용 비밀,
//   다시 붙을 때는 기기 키(= SHA-256(폰이 받은 credential)). 연결마다 salt가 달라 키와 nonce 조합을 다시 쓰지 않는다.
// - 그 뒤의 모든 메시지는 ChaCha20-Poly1305로 잠근 이진 프레임 하나: nonce = 방향 머리 4바이트 + 순번 8바이트(LE), AAD = 순번.
//   받는 쪽은 순번이 0부터 하나씩 늘어야만 받는다(되풀이·순서 바꾸기를 거절).
// 웹 앱은 Tailscale 안에서 http로 열려 브라우저의 WebCrypto를 쓸 수 없어서 순수 JS(@noble) 구현을 쓴다.

import { chacha20poly1305 } from '@noble/ciphers/chacha.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import type { AgentKind, AgentMode, ChannelInfo, ChatGroup, DocKind, MemberInfo, PreviewKind } from './api'
import type { FormValue } from './forms'
import type { ScheduleInput } from './schedule'
import type { RefLine } from './askRefs'

export const MOBILE_PROTO = 'krillspace-mobile-1'
/** 한 메시지의 최대 크기(바이트) */
export const MOBILE_MAX_FRAME = 2 * 1024 * 1024
/** PC가 폰에 보내는 한 프레임의 상한(그림 한 장, 긴 노트). 폰이 보내는 것은 MOBILE_MAX_FRAME */
export const MOBILE_MAX_DOWN = 24 * 1024 * 1024
/** 파일 올리기: 한 조각(바이트)과 한 파일의 상한, 한 연결이 동시에 올리는 파일 수 */
export const MOBILE_UPLOAD_PART = 768 * 1024
export const MOBILE_UPLOAD_MAX = 10 * 1024 * 1024
export const MOBILE_UPLOADS = 8
/**
 * 연결이 닫힌 까닭. 거절(틀리거나 지난 코드, 지운 기기)이면 폰은 다시 붙지 않고 새 코드를 기다린다.
 * 직접 붙으면 1008, 중계를 거치면 4008이다(중계는 PC가 준 4000번대만 그대로 나른다)
 */
export const MOBILE_REFUSED: readonly number[] = [1008, 4008]
/** 인증이 제때 끝나지 않음(느린 망): 거절이 아니라서 폰이 다시 붙는다 */
export const MOBILE_SLOW = 4009
/** 파일 탭에서 폰이 받는 한 조각(바이트)과 한 파일의 상한. 폰은 받은 것을 메모리에 모은다 */
export const MOBILE_FILE_PART = 768 * 1024
export const MOBILE_FILE_MAX = 100 * 1024 * 1024

const enc = new TextEncoder()
const dec = new TextDecoder()

export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
export function fromHex(s: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/.test(s)) throw new Error('hex')
  const out = new Uint8Array(s.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16)
  return out
}

/** 기기 키: 폰이 받은 credential(hex)의 SHA-256. 메인은 이것만 (잠가서) 둔다 */
export const deviceKeyOf = (credentialHex: string): Uint8Array => sha256(fromHex(credentialHex))

function concat(...list: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(list.reduce((n, x) => n + x.length, 0))
  let at = 0
  for (const x of list) (out.set(x, at), (at += x.length))
  return out
}

/** 방향별 키 */
export function deriveKeys(secret: Uint8Array, challenge: Uint8Array, nonce: Uint8Array): { c2s: Uint8Array; s2c: Uint8Array } {
  const salt = concat(challenge, nonce)
  return {
    c2s: hkdf(sha256, secret, salt, enc.encode(`${MOBILE_PROTO}/client-to-pc`), 32),
    s2c: hkdf(sha256, secret, salt, enc.encode(`${MOBILE_PROTO}/pc-to-client`), 32),
  }
}

const C2S = enc.encode('KSC1')
const S2C = enc.encode('KSP1')

function seqBytes(n: number): Uint8Array {
  const b = new Uint8Array(8)
  let v = n
  for (let i = 0; i < 8; i++) {
    b[i] = v % 256
    v = Math.floor(v / 256)
  }
  return b
}

/** 한 연결의 잠그고 푸는 쪽. side: 이 쪽이 누구인가(client = 폰, pc = 메인) */
export class MobileChannel {
  private sendSeq = 0
  private recvSeq = 0
  private readonly sendKey: Uint8Array
  private readonly recvKey: Uint8Array
  private readonly sendHead: Uint8Array
  private readonly recvHead: Uint8Array

  constructor(keys: { c2s: Uint8Array; s2c: Uint8Array }, side: 'client' | 'pc') {
    this.sendKey = side === 'client' ? keys.c2s : keys.s2c
    this.recvKey = side === 'client' ? keys.s2c : keys.c2s
    this.sendHead = side === 'client' ? C2S : S2C
    this.recvHead = side === 'client' ? S2C : C2S
  }

  seal(value: unknown): Uint8Array<ArrayBuffer> {
    const seq = seqBytes(this.sendSeq++)
    // 새로 만든 배열이라 SharedArrayBuffer가 아니다(브라우저의 WebSocket.send가 받는 형식)
    return chacha20poly1305(this.sendKey, concat(this.sendHead, seq), seq).encrypt(enc.encode(JSON.stringify(value))) as Uint8Array<ArrayBuffer>
  }

  /** 풀지 못하면(키가 다름, 고쳐졌음, 순번이 맞지 않음) 던진다 */
  open(frame: Uint8Array, max = MOBILE_MAX_FRAME): unknown {
    if (frame.length > max) throw new Error('too large')
    const seq = seqBytes(this.recvSeq)
    const plain = chacha20poly1305(this.recvKey, concat(this.recvHead, seq), seq).decrypt(frame)
    this.recvSeq++
    return JSON.parse(dec.decode(plain))
  }
}

/** 처음 주고받는 글(잠그지 않음) */
export type MobileHello = { t: 'hello'; v: 1; challenge: string }
export type MobileAuth = { t: 'auth'; nonce: string } & ({ ticket: string } | { device: string })
/** 폰의 플러그인 탭에 보일 것 */
/**
 * 폰의 플러그인 탭에 보이는 것. builtin은 앱이 직접 그리는 기본 제공 플러그인(데이터베이스).
 * 나머지는 설명서에 폰 화면(mobile, spec 14)을 밝힌 켜진 플러그인: 폰이 PC가 주는 plugin/<id>/<entry>를 격리 프레임에 띄운다
 */
export type MobilePlugin = { id: string; name: string; builtin?: true; title?: string; icon?: string; entry?: string; permissions?: string[]; workspaces?: string[] }
/** 데이터베이스의 저장한 쿼리 하나 */
export type MobileDbQuery = { source: string; sourceName: string; id: string; name: string; description: string; sql: string }
/** 폰에서 실행한 결과: 결과마다 앞의 MOBILE_DB_ROWS 행까지. error.kind: blocked(조회가 아님), timeout, error(DB가 낸 오류) */
export type MobileDbResult = {
  sets: { columns: string[]; rows: (string | number | boolean | null)[][]; total: number; truncated: boolean; affected?: number }[]
  count: number
  ms: number
  error?: { kind: 'blocked' | 'timeout' | 'error'; message: string; statement: number }
}
/** 폰에 보내는 행 수와 칸 하나의 글자 수 */
/** 폰에서 고를 수 있는 데이터 소스(연결 주소·계정은 주지 않는다) */
export type MobileDbSource = { id: string; name: string; kind: string; database: string }
export const MOBILE_DB_ROWS = 200
/** 폰에서 직접 쓴 SQL의 길이 한도 */
export const MOBILE_DB_SQL = 100_000
export const MOBILE_DB_CELL = 500

/** 폰이 잠가서 보내는 첫 메시지 */
export type MobileProof = { proof: typeof MOBILE_PROTO; label?: string }
/** 메인이 잠가서 답하는 첫 메시지. credential은 처음 연결 때만(폰이 저장해 다음부터 쓴다) */
/** theme: PC 설정의 밝기. system이면 폰 설정을 따른다(예전 PC는 보내지 않음) */
export type MobileWelcome = { ok: true; device: string; credential?: string; pc: string; lang: string; theme?: MobileTheme }
export type MobileTheme = 'system' | 'light' | 'dark'

/** 폰이 부를 수 있는 것 */
export type MobileCall =
  // 폰 알림(웹 푸시): 서버 키와 켜짐을 묻고, 켜고(quiet가 아니면 확인 알림을 하나 보낸다), 끈다
  | { m: 'push' }
  | { m: 'pushOn'; sub: MobilePushSub; quiet?: boolean }
  | { m: 'pushOff' }
  /** 이 폰의 연결을 끊는다: PC가 기기 목록에서 지운다 */
  | { m: 'leave' }
  /** 폰 화면이 보이는가(보고 있는 폰에는 알림을 보내지 않는다) */
  | { m: 'seen'; on: boolean }
  | { m: 'projects' }
  | { m: 'threads'; project: string }
  | { m: 'thread'; project: string; id: string }
  /** 아티팩트(→ ArtifactInfo[], ArtifactDoc) */
  | { m: 'artifacts'; project?: string; thread?: string }
  | { m: 'artifact'; id: string; version?: number }
  /** 새 대화를 맡을 AI(→ NewThreadAgent) */
  | { m: 'newAgent'; project: string }
  /** 있는 대화의 모드 바꾸기(새 대화의 것은 send에 함께 보낸다) */
  | { m: 'setMode'; project: string; thread: string; mode: AgentMode }
  /** 대화의 모델: 고를 수 있는 것(→ ThreadModelChoices)과 바꾸기(null이면 기본) */
  | { m: 'models'; project: string; thread: string }
  | { m: 'setModel'; project: string; thread: string; model: string | null }
  /** agent와 mode는 새 대화에서만(있는 대화의 AI는 바뀌지 않고, 모드는 setMode로 바꾼다) */
  /** refs: #·@로 붙인 자료와 사람(PC 작업 탭과 같다: 글 끝에 읽을 링크로 적는다) */
  | { m: 'send'; project: string; thread: string; text: string; attach?: string[]; agent?: AgentKind; mode?: AgentMode; refs?: RefLine[] }
  /** / 로 고르는 것: 이 업무 AI의 슬래시 명령과 업무 프롬프트(→ MobileSlash[]) */
  | { m: 'slash'; project: string }
  | { m: 'stop'; id: string }
  /** 사용 한도에 닿은 차례: 같은 말을 다시 보내기, 풀리는 시각에 자동으로 이어 하기 켜고 끄기(PC 카드와 같다) */
  | { m: 'retry'; id: string }
  | { m: 'autoRetry'; id: string; on: boolean }
  | { m: 'approvals' }
  | { m: 'answer'; id: string; allow: boolean; always?: boolean; session?: boolean }
  // 채팅
  | { m: 'workspaces' }
  | { m: 'channels'; ws: string }
  | { m: 'messages'; ws: string; channel: string; before?: string }
  | { m: 'chatThread'; ws: string; message: string }
  | { m: 'post'; ws: string; channel: string; text: string; thread?: string; files?: string[] }
  | { m: 'markRead'; ws: string; channel: string }
  /** 그 사람들(MobilePerson의 user, 8명까지)과의 DM을 연다. 이미 있으면 그것(→ { id }) */
  | { m: 'openDm'; ws: string; users: string[] }
  /** 메시지에 이모지 반응을 달거나(on) 뗀다 */
  | { m: 'react'; ws: string; message: string; emoji: string; on: boolean }
  | { m: 'chatImage'; ws: string; message: string; index: number }
  /** @·#으로 고를 것(→ MobileTags. 채널은 channels에 있다) */
  | { m: 'tags'; ws: string }
  /** 채널에서 고를 수 있는 사람: 비공개 채널이면 그 채널에 든 사람만(→ MobilePerson[]) */
  | { m: 'channelPeople'; ws: string; channel: string }
  /** 채널의 양식(→ ChannelForm[]). 만들고 고치는 것은 PC에서만 */
  | { m: 'forms'; ws: string; channel: string }
  | { m: 'postForm'; ws: string; channel: string; form: string; values: Record<string, FormValue>; thread?: string; from?: { message: string; button: string } }
  /** 양식 메시지의 응답 단추(→ 열 링크와 이어 채울 양식) */
  | { m: 'pressButton'; ws: string; message: string; button: string }
  // 예약한 AI 작업
  | { m: 'schedules' }
  | { m: 'scheduleSave'; input: ScheduleInput }
  | { m: 'scheduleRemove'; id: string }
  | { m: 'scheduleRun'; id: string }
  /** 예약의 요청에 #·@로 붙일 것: AI가 읽을 수 있는 워크스페이스의 채널과 사람(→ MobileAiPlace[]), 앱 전체에서 찾은 것, 채널의 메시지 */
  | { m: 'aiPlaces' }
  | { m: 'refSearch'; query: string }
  | { m: 'refMessages'; ws: string; channel: string; since: string; query?: string }
  // 플러그인 탭: 폰에서 쓸 수 있는 플러그인(→ MobilePlugin[]). 지금은 데이터베이스의 저장한 쿼리
  | { m: 'plugins' }
  /** 폰의 플러그인 화면이 부르는 명령(spec 14). PC의 plugin.call과 같고 폰 화면을 밝힌 플러그인만, 폰에서 하지 않는 일은 빼고 */
  | { m: 'pluginCall'; plugin: string; command: string; args?: unknown }
  /** 폰의 플러그인 화면이 받을 이벤트(→ ev 'plugin.event'). 권한과 열어 준 워크스페이스로 거른다. 같은 플러그인은 덮어쓴다 */
  | { m: 'pluginSubscribe'; plugin: string; events: string[] }
  /** 저장한 쿼리(→ MobileDbQuery[]), 조회로만 실행(→ MobileDbResult) */
  | { m: 'dbQueries' }
  | { m: 'dbRun'; source: string; id: string }
  /** 데이터 소스 목록(→ MobileDbSource[]), 폰에서 쓴 SQL을 조회로만 실행(→ MobileDbResult) */
  | { m: 'dbSources' }
  | { m: 'dbQuery'; source: string; sql: string }
  // 일정
  | { m: 'events'; from: string; to: string }
  // 노트(읽기만)
  | { m: 'notes'; query?: string }
  | { m: 'note'; id: string }
  | { m: 'noteLink'; from: string; href: string }
  /** 앱 링크들의 지금 이름(모르는 것은 빈 글) */
  | { m: 'linkTitles'; links: string[] }
  | { m: 'wsnotes'; ws: string }
  | { m: 'wsnote'; ws: string; note: string }
  // 파일(읽기만): 글이 없으면 최근에 고친 것. 내용은 조각으로(filePart) 또는 글로(fileText) 받는다
  | { m: 'files'; query?: string }
  | { m: 'file'; id: string }
  | { m: 'fileThumb'; id: string; /** AI가 보여 준 그림: 크게(답 아래에 펼치는 것) */ big?: boolean }
  | { m: 'fileText'; id: string; offset: number }
  | { m: 'filePart'; id: string; offset: number }
  /** PC의 파일을 AI에게 맡길 첨부로(→ AgentAttachment). 폰을 거치지 않는다 */
  | { m: 'fileToAi'; id: string }
  // 파일 올리기: 조각을 차례로 보내고(upload), 다 보내면 붙일 곳에 맡긴다(stage → 첨부 ID)
  | { m: 'upload'; up: string; part: number; data: string }
  | ({ m: 'stage'; up: string; name: string; type?: string } & ({ to: 'agent' } | { to: 'chat'; ws: string }))

export interface MobilePerson {
  user: string
  name: string
  me: boolean
}
export interface MobileTags {
  members: (MobilePerson & { role: MemberInfo['role'] })[]
  groups: ChatGroup[]
  /** 공유 노트의 제목 */
  notes: { title: string }[]
}
/** 폰 작업 탭에서 / 로 고르는 것 하나. command는 입력 칸 맨 앞에 /name 을, prompt는 그 글을 넣는다 */
export interface MobileSlash {
  kind: 'command' | 'prompt'
  /** command: 에이전트가 부르는 이름(플러그인 것은 플러그인ID:이름). prompt: 프롬프트 이름 */
  name: string
  /** 흐리게 보일 설명(명령의 인자 안내·설명, 플러그인 이름) */
  hint?: string
  /** prompt의 글 */
  text?: string
}
/** AI에게 채팅을 열어 둔 워크스페이스 */
export interface MobileAiPlace {
  id: string
  name: string
  channels: { id: string; kind: ChannelInfo['kind']; name: string; link: string }[]
  members: { user: string; name: string }[]
  groups: ChatGroup[]
}

/** 브라우저가 준 푸시 주소와 키(base64url) */
export interface MobilePushSub {
  endpoint: string
  p256dh: string
  auth: string
}

/** 파일 탭의 한 줄 */
export interface MobileFileRow {
  id: string
  name: string
  /** 든 폴더(홈은 ~) */
  dir: string
  kind: PreviewKind
  size?: number
  mtime?: number
  /** 내용에서 찾은 자리의 앞뒤 */
  snippet?: string
}
export interface MobileFiles {
  names: MobileFileRow[]
  /** 내용에서 찾은 것(이름으로도 찾은 것은 뺀다) */
  texts: MobileFileRow[]
  /** 내용 색인을 아직 만드는 중(결과가 적을 수 있다) */
  indexing?: boolean
}
export interface MobileFileInfo extends MobileFileRow {
  size: number
  mtime: number
  type?: string
  /** 문서 뷰어로 그릴 수 있는 종류 */
  doc?: DocKind
}

/** 폰 → 메인: { id, call }, 메인 → 폰: { id, ok, value | error } 또는 알림 { ev } */
export type MobileRequest = { id: number; call: MobileCall }
export type MobileReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: { code: string; user: string } }
export type MobileEvent = {
  ev: 'agent.changed' | 'agent.threads' | 'agent.schedules' | 'artifact.changed' | 'ai.approval' | 'ai.approvalClosed' | 'chat.changed' | 'ws.changed' | 'calendar.changed' | 'note.changed' | 'theme' | 'plugin.event'
  data: unknown
}

/** QR에 담는 주소: http://<주소>:<포트>/#p=<연결 표 ID>.<비밀(hex)> (조각은 서버로 가지 않는다) */
export const pairingUrl = (base: string, ticket: string, secret: string): string => `${base}/#p=${ticket}.${secret}`
export function parsePairing(hash: string): { ticket: string; secret: string } | undefined {
  const m = /(?:^#|&)p=([0-9a-f]{16})\.([0-9a-f]{64})(?:&|$)/.exec(hash)
  return m ? { ticket: m[1], secret: m[2] } : undefined
}

/**
 * 연결 코드: QR을 찍을 수 없을 때(홈 화면에 추가한 웹 앱은 Safari와 저장 공간이 달라 QR로 연 연결을 모른다) 폰에 직접 치는 10글자.
 * 헷갈리는 글자(0·1·I·O)를 뺀 32자에서 골라 50비트. 연결 표 ID와 비밀은 코드에서 만들어, QR과 코드가 같은 연결 표를 가리킨다.
 * 5분 동안 한 번만 쓰고, 틀린 시도는 메인이 분당 5번에서 막는다. 연결은 Tailscale(WireGuard) 안에서만 오간다
 */
const CODE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
export const PAIR_CODE_LEN = 10

/** random: 무작위 바이트 PAIR_CODE_LEN개 */
export function pairCode(random: Uint8Array): string {
  return [...random.subarray(0, PAIR_CODE_LEN)].map((b) => CODE_CHARS[b & 31]).join('')
}

/** 사람이 친 글(소문자, 띄어쓰기, -)을 코드로. 코드가 아니면 undefined */
export function normalizeCode(text: string): string | undefined {
  const c = text.toUpperCase().replace(/[\s-]/g, '')
  return new RegExp(`^[${CODE_CHARS}]{${PAIR_CODE_LEN}}$`).test(c) ? c : undefined
}

export const formatCode = (code: string): string => `${code.slice(0, 5)}-${code.slice(5)}`

export function pairingFromCode(code: string): { ticket: string; secret: string } {
  return {
    ticket: toHex(sha256(enc.encode(`${MOBILE_PROTO}/code-ticket/${code}`)).slice(0, 8)),
    secret: toHex(sha256(enc.encode(`${MOBILE_PROTO}/code-secret/${code}`))),
  }
}

/**
 * 잠근 프레임은 조각으로 나눠 보낸다(중계 서버는 메시지 하나의 크기에 한도가 있다). 조각의 첫 바이트: 1 = 뒤에 더 있음, 0 = 마지막.
 * 받는 쪽은 Joiner로 모아 한 프레임으로 연다. 글 프레임(처음 주고받는 hello·auth)은 나누지 않는다
 */
export const MOBILE_PIECE = 192 * 1024

export function pieces(frame: Uint8Array): Uint8Array<ArrayBuffer>[] {
  const out: Uint8Array<ArrayBuffer>[] = []
  for (let i = 0; i === 0 || i < frame.length; i += MOBILE_PIECE) {
    const part = frame.subarray(i, i + MOBILE_PIECE)
    const p = new Uint8Array(part.length + 1)
    p[0] = i + MOBILE_PIECE < frame.length ? 1 : 0
    p.set(part, 1)
    out.push(p)
  }
  return out
}

export class Joiner {
  private parts: Uint8Array[] = []
  private size = 0
  constructor(private readonly max: number) {}

  /** 마지막 조각이면 모은 프레임, 아니면 undefined. 상한을 넘거나 빈 조각이면 던진다 */
  push(piece: Uint8Array): Uint8Array | undefined {
    if (piece.length < 1 || piece.length > MOBILE_PIECE + 1) throw new Error('piece')
    this.size += piece.length - 1
    if (this.size > this.max) throw new Error('too large')
    this.parts.push(piece.subarray(1))
    if (piece[0] === 1) return undefined
    const all = this.parts.length === 1 ? this.parts[0] : concat(...this.parts)
    this.parts = []
    this.size = 0
    return all
  }
}
