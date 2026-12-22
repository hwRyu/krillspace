// 폰 연결(설정 > 모바일): 폰 웹 앱이 이 PC의 작업 탭 대화를 보고, 말을 보내고(일하는 중이면 끼어들기), 멈추고, 승인에 답한다.
// - 길 1: Tailscale. 이 PC의 Tailscale 주소(100.64.0.0/10)에서만 듣는다.
//   https를 켜면(setHttps) Tailscale이 준 인증서로 <이 PC>.<tailnet>.ts.net도 함께 듣는다(http는 그대로). 새 QR은 https로 준다.
// - 길 2: 사용자가 자기 계정으로 띄운 중계 서버(src/relay, PC 쪽은 relay.ts). 정하면 QR이 중계 주소를 가리킨다. 중계는 잠긴 프레임만 나른다.
//   연결된 기기도, 기다리는 연결 표(QR)도 없으면 듣지도 중계에 붙지도 않는다.
// - 웹 앱 파일(out/mobile)은 누구에게나 주지만 비밀이 없다. 대화·명령은 /ws의 암호화 통로(shared/mobileWire.ts)로만 오간다.
// - 처음 연결은 QR의 일회용 비밀(5분)로, 그 뒤는 기기 키로. 기기 키는 OS 키 저장소로 잠가 mobile.json에 둔다.
// - 폰 알림(push.ts): https로 연 폰이 켜면 AI의 답·승인 요청·채팅 알림을 그 폰의 푸시 서버로 잠가 보낸다.
// - 폰이 부를 수 있는 것은 MobileCall의 몇 가지뿐이고, 모두 명령(source 'mobile')을 거친다. 로그에는 글을 남기지 않는다.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createTlsServer, type Server as TlsServer } from 'node:https'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import type { AgentThread, AiConfigView, AiInspect, CalendarEventsView, ChannelInfo, ChatGroup, ChatMessage, ChatPage, FileHit, LinkTarget, MemberInfo, MobileDevice, MobileStatus, MobileVia, NoteDoc, NoteMeta, WorkspaceInfo, WsNoteDoc, WsNoteInfo } from '../../shared/api'
import type { ChannelForm } from '../../shared/forms'
import { EVENT_PERMISSIONS, type PluginInfo } from '../../shared/plugins'
import { findNoteByPath, isNoteHref, resolveNoteHref } from '../../shared/notelink'
import { taskPrompt } from '../../shared/agentPrompt'
import type { RunResult } from '../db/session'
import { refsText } from '../../shared/askRefs'
import { refShape } from '../agent/schedules'
import { AppError } from '../../shared/codes'
import { deriveKeys, deviceKeyOf, formatCode, fromHex, Joiner, MOBILE_MAX_FRAME, MOBILE_PIECE, pieces, pairCode, pairingFromCode, PAIR_CODE_LEN, MOBILE_PROTO, MOBILE_UPLOAD_MAX, MOBILE_UPLOAD_PART, MOBILE_UPLOADS, MOBILE_FILE_MAX, MOBILE_FILE_PART, MOBILE_SLOW, MobileChannel, pairingUrl, toHex, type MobileAiPlace, type MobileCall, type MobileDbQuery, type MobileDbResult, type MobileDbSource, MOBILE_DB_SQL, type MobilePlugin, MOBILE_DB_CELL, MOBILE_DB_ROWS, type MobileEvent, type MobileFileInfo, type MobileFileRow, type MobileFiles, type MobilePerson, type MobileProof, type MobilePushSub, type MobileRequest, type MobileSlash, type MobileTags } from '../../shared/mobileWire'
import type { EventBus } from '../core/bus'
import type { CommandRegistry } from '../core/commands'
import { describeCause, newOpId, type ModuleLogger } from '../core/log'
import type { JsonFile } from '../core/store'
import { ARTIFACT_PAGE, artifactCsp } from '../files/viewer-assets'
import { docOf, kindOf, MAX_DOC_BYTES, mimeOf } from '../files/preview'
import { makeVapid, sendPush, validSub, type PushNote, type PushPost, type VapidKeys } from './push'
import { RelayLink, relayPhoneBase } from './relay'
import type { TailnetCert } from './tailscale'
import { t } from '../../shared/i18n'

export const PAIR_TTL_MS = 5 * 60_000
/** 연결 방법(Tailscale·중계)마다 이을 수 있는 폰 수. 길이 다르면 폰의 저장 공간도 주소도 달라 따로 잇는다 */
export const MAX_DEVICES = 5
const AUTH_MS = 10_000
const MAX_UNAUTH = 4
const MAX_CONNS = 12
/** 한 번에 이름을 알려 주는 링크 수 */
const LINK_TITLES = 50
/** 파일 탭: 이름으로 찾은 것의 수, 한 번에 주는 글자 수, 찾는 글이 없을 때 보일 것(최근에 고친 문서와 사진) */
const FILE_LIST = 50
const FILE_CHARS = 60_000
/** 최근 목록에서 뺄 곳: 앱들이 스스로 만드는 파일 */
const NOT_MINE = /^~[\\/](Library[\\/](?!CloudStorage|Mobile Documents)|AppData[\\/])|[\\/](node_modules|\.[^\\/]+)([\\/]|$)/
const RECENT_FILES = 'ext:pdf;docx;doc;xlsx;xls;pptx;ppt;hwp;hwpx;jpg;jpeg;png;heic dm:30days file:'
/** 짧은 사이에 인증이 이만큼 실패하면 잠깐 새 연결을 받지 않는다 */
const FAIL_LIMIT = 5
const FAIL_WINDOW_MS = 60_000
const COOLDOWN_MS = 60_000
const PING_MS = 30_000
/** 마지막으로 본 때는 이만큼 지났을 때만 다시 저장한다 */
const SEEN_SAVE_MS = 10 * 60_000
/** 인증서를 다시 묻는 간격(새로 받는 것은 Tailscale이 알아서 한다), 받지 못했을 때 다시 해 보기까지 */
const CERT_MS = 12 * 3600_000
const CERT_RETRY_MS = 5 * 60_000
/** 푸시 서버가 잠깐 받지 못하면 이만큼 뒤에 한 번 더 */
const PUSH_RETRY_MS = 5_000

export interface MobileFile {
  v: 1
  /** 듣는 포트(폰이 저장한 주소가 바뀌지 않게 둔다) */
  port?: number
  /** 기기 목록(잠금) */
  sealed?: string
  /** 중계 서버: 주소, 방 이름(이 PC가 정함), 토큰(잠금) */
  relay?: { url: string; room: string; token: string }
  /** Tailscale의 https도 연다. 그 포트 */
  https?: boolean
  tlsPort?: number
  /** 폰 알림의 서버 키(잠금). 바뀌면 폰이 알림을 다시 켜야 한다 */
  vapid?: string
  /** 사용자가 고른 길. 고른 적이 없으면 중계 서버를 넣었을 때는 중계, 아니면 Tailscale */
  via?: MobileVia
}

interface Device {
  id: string
  name: string
  /** 기기 키(hex) */
  key: string
  pairedAt: number
  lastSeen?: number
  /** 마지막으로 붙은 길 */
  via?: MobileVia
  /** 알림을 켠 폰의 푸시 주소 */
  push?: MobilePushSub
}

export interface MobileSecrets {
  available(): boolean
  encrypt(text: string): string
  decrypt(b64: string): string
}

export interface MobileDeps {
  file: JsonFile<MobileFile>
  secrets: MobileSecrets
  log: ModuleLogger
  commands: CommandRegistry
  bus: EventBus
  /** 웹 앱 파일이 든 폴더(out/mobile) */
  staticDir: string
  /** 문서 뷰어의 파일이 든 폴더(out/viewer). 없으면 폰에서 문서를 그리지 않는다 */
  viewerDir?: string
  /** 들을 주소. 없으면 이 PC의 Tailscale 주소 */
  address?(): string | undefined
  /** Tailscale의 이름과 인증서(tailscale.ts). 없으면 https를 켜지 못한다 */
  cert?(): Promise<TailnetCert>
  /** 사용자가 지금 PC에서 앱을 보고 있는가(그러면 폰에 알리지 않는다) */
  atPc?(): boolean
  /** 푸시 서버에 보낸다. 시험에서는 가짜 */
  post?: PushPost
  /** 시험용 푸시 서버의 출처 */
  pushOrigin?: string
  /** 플러그인의 폰 화면 파일(spec 14, plugins/manager.ts의 serveMobile). 없으면 폰에서 플러그인 화면을 띄우지 않는다 */
  pluginFile?(id: string, rel: string): { status: number; headers: Record<string, string>; body: Buffer | string }
  /** 폰에 보일 이 PC의 이름 */
  pcName(): string
  /** 지금 언어 */
  lang(): string
  /** 설정의 밝기(폰도 따른다). 없으면 폰 설정 */
  theme?(): 'system' | 'light' | 'dark'
  now?(): number
}

/** 이 PC의 Tailscale 주소(IPv4, 100.64.0.0/10). 이름에 tailscale이 든 장치를 먼저 본다 */
export function tailnetAddress(ifaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string | undefined {
  const cgnat = (a: string) => {
    const m = /^100\.(\d+)\.\d+\.\d+$/.exec(a)
    return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127
  }
  const found: { name: string; address: string }[] = []
  for (const [name, list] of Object.entries(ifaces)) for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal && cgnat(i.address)) found.push({ name, address: i.address })
  return (found.find((f) => /tailscale/i.test(f.name)) ?? found[0])?.address
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' }
// 문서 뷰어(out/viewer)만 쓰는 종류. 한글 뷰어의 WASM(29MB)은 폰에 주지 않는다(hwp는 글로 보인다)
const VIEWER_TYPES: Record<string, string> = { ...TYPES, '.mjs': 'text/javascript; charset=utf-8', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf' }
const VIEWER_FILE = /^\/viewer\/(index\.html|artifact\.html|assets\/[\w.-]+|pdfjs\/(?:cmaps|standard_fonts)\/[\w.-]+)$/
/** 뷰어는 웹 앱 안의 출처 없는 프레임(sandbox)에서 돈다: 저장 공간과 통로에 닿지 못하고, 파일은 웹 앱이 건넨다 */
/** 이보다 작은 그림은 작은 그림을 따로 만들지 않고 원본을 폰에 보낸다 */
const SMALL_PICTURE = 256 * 1024
const VIEWER_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src data: blob:; font-src data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

/** 폰 하나와의 길: 이 PC가 직접 받은 WebSocket(Tailscale) 또는 중계 서버를 거친 것(relay.ts) */
export interface PhoneSock {
  readonly open: boolean
  sendText(text: string): void
  sendBinary(piece: Uint8Array): void
  close(code: number, reason: string): void
  terminate(): void
  /** 글 프레임은 string, 바이너리 프레임은 Uint8Array */
  onMessage(fn: (data: string | Uint8Array) => void): void
  onClose(fn: () => void): void
}

/** 직접 받은 WebSocket을 길로(살아 있는지는 ping으로 본다) */
function wsSock(ws: WebSocket): PhoneSock {
  let alive = true
  const ping = setInterval(() => {
    if (!alive) return void ws.terminate()
    alive = false
    ws.ping()
  }, PING_MS)
  ws.on('pong', () => (alive = true))
  ws.on('close', () => clearInterval(ping))
  ws.on('error', () => undefined)
  return {
    get open() {
      return ws.readyState === ws.OPEN
    },
    sendText: (s) => ws.send(s),
    sendBinary: (b) => ws.send(b),
    close: (code, reason) => ws.close(code, reason),
    terminate: () => ws.terminate(),
    onMessage: (fn) => ws.on('message', (d, binary) => fn(binary ? new Uint8Array(d as Buffer) : String(d))),
    onClose: (fn) => ws.on('close', fn),
  }
}

/** 웹 앱 파일 하나(직접 HTTP로도, 중계 서버를 거쳐서도 같은 것을 준다) */
export interface AssetReply {
  status: number
  headers: Record<string, string>
  body: Buffer
}

const NOT_FOUND = (): AssetReply => ({ status: 404, headers: { 'Content-Type': 'text/plain' }, body: Buffer.from('not found') })

interface Conn {
  sock: PhoneSock
  device?: Device
  channel?: MobileChannel
  ready: boolean
  /** 폰 화면이 보이는 중 */
  visible: boolean
  /** 조각으로 온 프레임을 모은다 */
  joiner: Joiner
  /** 거절함(닫는 중에 더 온 메시지는 보지 않고, 실패도 한 번만 센다) */
  dead?: boolean
  /** 올리는 중인 파일(조각). 연결이 끊기면 버린다 */
  uploads: Map<string, { parts: Buffer[]; bytes: number }>
  /** 폰의 플러그인 화면이 받겠다고 한 이벤트(플러그인 ID → 이벤트 이름, 열어 준 워크스페이스) */
  plugins?: Map<string, { events: Set<string>; workspaces: string[] }>
}

/** 폰에 보이는 노트 목록의 길이, 노트 본문의 상한(글자) */
const NOTE_LIST = 80
const NOTE_CHARS = 1_000_000
const UP_ID = /^[0-9a-f]{16}$/

export class MobileGateway {
  private server?: Server
  private wss?: WebSocketServer
  private listening?: { address: string; port: number }
  /** https 서버(켰을 때). 주소는 http와 같고 포트가 다르다 */
  private tls?: { address: string; host: string; port: number; server: TlsServer; wss: WebSocketServer }
  private cert?: TailnetCert & { at: number }
  private tlsWork?: Promise<void>
  private tlsRetryAt = 0
  private readonly conns = new Set<Conn>()
  private devices: Device[] = []
  private ticket?: { id: string; secret: Uint8Array; expiresAt: number; url: string; code: string }
  private fails: number[] = []
  private coolUntil = 0
  private watch?: ReturnType<typeof setInterval>
  private savedSeen = new Map<string, number>()
  private starting?: Promise<void>
  private relay?: RelayLink
  /** 압축한 웹 앱 파일(한 번 만들어 둔다. 앱을 다시 빌드하면 앱도 다시 켜진다) */
  private readonly gz = new Map<string, Buffer>()

  constructor(private readonly d: MobileDeps) {
    this.devices = this.load()
    d.bus.onAny((e) => {
      if (e.name === 'agent.changed') this.broadcast({ ev: 'agent.changed', data: e.run })
      else if (e.name === 'artifact.changed') this.broadcast({ ev: 'artifact.changed', data: { id: e.id, project: e.project, ...(e.deleted ? { deleted: true } : {}) } })
      else if (e.name === 'agent.threads') this.broadcast({ ev: 'agent.threads', data: { project: e.project } })
      else if (e.name === 'agent.schedules') this.broadcast({ ev: 'agent.schedules', data: {} })
      else if (e.name === 'ai.approval') {
        this.broadcast({ ev: 'ai.approval', data: e.request })
        this.notify({ title: t('The AI asks for approval'), body: [e.request.title, e.request.project?.name].filter(Boolean).join(' · ') })
      }
      else if (e.name === 'ai.approvalClosed') this.broadcast({ ev: 'ai.approvalClosed', data: { id: e.id } })
      else if (e.name === 'chat.changed') this.broadcast({ ev: 'chat.changed', data: { ws: e.ws, channel: e.channel, thread: e.thread } })
      else if (e.name === 'ws.changed') this.broadcast({ ev: 'ws.changed', data: { ws: e.ws } })
      else if (e.name === 'calendar.changed') this.broadcast({ ev: 'calendar.changed', data: {} })
      else if (e.name === 'note.changed' || e.name === 'note.created' || e.name === 'note.renamed') this.broadcast({ ev: 'note.changed', data: { id: e.meta.id } })
      else if (e.name === 'note.deleted') this.broadcast({ ev: 'note.changed', data: { id: e.id } })
      else if (e.name === 'theme.changed') this.broadcast({ ev: 'theme', data: { theme: e.theme } })
      // 폰의 플러그인 화면이 받겠다고 한 것(PC의 플러그인 화면과 같이, 열어 준 워크스페이스의 것만)
      for (const c of this.conns)
        for (const [plugin, sub] of c.plugins ?? []) {
          const ws = (e as { ws?: unknown }).ws
          if (sub.events.has(e.name) && (typeof ws !== 'string' || sub.workspaces.includes(ws))) this.send(c, { ev: 'plugin.event', data: { plugin, event: e } } satisfies MobileEvent)
        }
    })
  }

  private now(): number {
    return this.d.now?.() ?? Date.now()
  }

  private address(): string | undefined {
    return this.d.address ? this.d.address() : tailnetAddress()
  }

  /** 지금 쓰는 길. 중계를 골랐어도 중계 서버가 없으면 Tailscale */
  private via(): MobileVia {
    const f = this.d.file.read()
    return f.relay ? (f.via ?? 'relay') : 'tailscale'
  }

  /** 지금 길로 이은 기기. 예전 판에서 이어 길을 모르는 것은 다시 붙어 알게 될 때까지 지금 길로 본다 */
  private here(): Device[] {
    const via = this.via()
    return this.devices.filter((x) => (x.via ?? via) === via)
  }

  /** 앱을 켤 때: 지금 길로 이은 기기가 있으면 듣는다 */
  start(): void {
    void this.sync()
  }

  status(): MobileStatus {
    const address = this.listening?.address ?? this.address()
    const online = new Set([...this.conns].filter((c) => c.ready && c.device).map((c) => c.device!.id))
    return {
      via: this.via(),
      address,
      listening: !!this.listening,
      secure: this.d.secrets.available(),
      devices: this.devices.map((x): MobileDevice => ({ id: x.id, name: x.name, pairedAt: x.pairedAt, ...(x.lastSeen ? { lastSeen: x.lastSeen } : {}), online: online.has(x.id), ...(x.via ? { via: x.via } : {}), ...(x.push ? { push: true } : {}) })),
      https: this.httpsState(),
      ...(this.d.file.read().relay ? { relay: { url: this.d.file.read().relay!.url, state: this.relay?.state ?? 'idle' } } : {}),
      ...(this.ticket && this.ticket.expiresAt > this.now() ? { pairing: { url: this.ticket.url, code: this.ticket.code, expiresAt: this.ticket.expiresAt } } : {}),
    }
  }

  /** 새 폰을 잇는 QR 주소를 만든다(앞의 것은 버린다) */
  async pair(opId: string): Promise<MobileStatus> {
    if (!this.d.secrets.available()) throw new AppError('MOBILE-0005')
    if (this.here().length >= MAX_DEVICES) throw new AppError('MOBILE-0004', { max: MAX_DEVICES })
    const relay = this.via() === 'relay' ? this.d.file.read().relay : undefined
    if (!this.address() && !relay) throw new AppError('MOBILE-0001')
    // QR과 연결 코드는 같은 연결 표: 코드에서 ID와 비밀을 만든다
    const code = pairCode(new Uint8Array(randomBytes(PAIR_CODE_LEN)))
    const { ticket: id, secret: secretHex } = pairingFromCode(code)
    const secret = fromHex(secretHex)
    this.ticket = { id, secret, expiresAt: this.now() + PAIR_TTL_MS, url: '', code: formatCode(code) }
    try {
      await this.sync()
    } catch (e) {
      this.ticket = undefined
      throw e
    }
    if (!relay && !this.listening) {
      this.ticket = undefined
      throw new AppError('MOBILE-0002', { stage: 'listen' })
    }
    // 중계를 골랐으면 QR은 중계 주소로(Tailscale 밖에서도 열린다)
    // https를 켰으면 https로(여는 중이면 기다린다). 열지 못했으면 http로 잇는다
    await this.tlsWork
    const base = relay ? relayPhoneBase(relay.url, relay.room) : this.tls ? `https://${this.tls.host}:${this.tls.port}` : `http://${this.listening!.address}:${this.listening!.port}`
    // 기다리는 사이에 취소했을 수 있다
    if (!this.ticket) return this.status()
    this.ticket.url = pairingUrl(base, id, toHex(secret))
    this.d.log.info('mobile.pairing', { opId, ttl: PAIR_TTL_MS, via: relay ? 'relay' : 'tailscale' })
    this.changed()
    return this.status()
  }

  cancelPair(): MobileStatus {
    this.ticket = undefined
    void this.sync()
    this.changed()
    return this.status()
  }

  /** 폰과 잇는 길을 고른다. 다른 길은 닫는다(그 길로 붙어 있던 폰은 끊기고, 되돌리면 다시 붙는다) */
  setVia(via: MobileVia, opId?: string): MobileStatus {
    const f = this.d.file.read()
    if (via === 'relay' && !f.relay) throw new AppError('MOBILE-0011', { reason: 'url' })
    if (via !== this.via()) this.ticket = undefined // QR의 주소가 앞의 길이다
    this.d.file.write({ ...f, via })
    this.d.log.info('mobile.via.set', { opId, via })
    void this.sync()
    this.changed()
    return this.status()
  }

  /** Tailscale의 https 주소도 연다. 켤 때 인증서부터 받아 보고, 받지 못하면 켜지 않고 까닭을 알린다 */
  async setHttps(on: boolean, opId?: string): Promise<MobileStatus> {
    if (on) {
      if (!this.d.cert) throw new AppError('MOBILE-0014', { reason: 'cli' })
      this.cert = { ...(await this.d.cert()), at: this.now() }
    }
    this.ticket = undefined // QR의 주소가 바뀐다
    this.tlsRetryAt = 0
    this.d.file.write({ ...this.d.file.read(), https: on })
    this.d.log.info('mobile.https.set', { opId, on })
    await this.sync()
    await this.tlsWork
    this.changed()
    return this.status()
  }

  private httpsState(): MobileStatus['https'] {
    const on = !!this.d.file.read().https
    const host = this.tls?.host ?? this.cert?.host
    return { on, state: !on ? 'off' : this.tls || (this.cert && !this.listening) ? 'on' : this.tlsWork ? 'starting' : this.tlsRetryAt > this.now() ? 'failed' : 'off', ...(host ? { host } : {}) }
  }

  /** 중계 서버를 정하고 그 길을 쓴다(바꾸면 다시 붙는다). 방 이름은 처음 한 번 만들고 그대로 둔다(폰이 저장한 주소가 바뀌지 않게) */
  setRelay(url: string, token: string, opId?: string): MobileStatus {
    if (!this.d.secrets.available()) throw new AppError('MOBILE-0005')
    let u: URL
    try {
      u = new URL(url.trim())
    } catch {
      throw new AppError('MOBILE-0011', { reason: 'url' })
    }
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local)) || u.search || u.hash || u.username) throw new AppError('MOBILE-0011', { reason: 'url' })
    if (token.trim().length < 16 || token.length > 512) throw new AppError('MOBILE-0011', { reason: 'token' })
    const f = this.d.file.read()
    const room = f.relay?.room ?? toHex(randomBytes(16))
    const clean = `${u.origin}${u.pathname.replace(/\/+$/, '')}`
    this.d.file.write({ ...f, via: 'relay', relay: { url: clean, room, token: this.d.secrets.encrypt(token.trim()) } })
    if (this.ticket) this.ticket.url = pairingUrl(relayPhoneBase(clean, room), this.ticket.id, toHex(this.ticket.secret))
    this.d.log.info('mobile.relay.set', { opId, local })
    this.relay?.stop()
    this.relay = undefined
    void this.sync()
    this.changed()
    return this.status()
  }

  clearRelay(opId?: string): MobileStatus {
    const { relay: _gone, via: _via, ...rest } = this.d.file.read()
    if (this.via() === 'relay') this.ticket = undefined
    this.d.file.write(rest)
    this.relay?.stop()
    this.relay = undefined
    this.d.log.info('mobile.relay.cleared', { opId })
    void this.sync()
    this.changed()
    return this.status()
  }

  removeDevice(id: string, opId?: string): MobileStatus {
    const before = this.devices.length
    this.devices = this.devices.filter((x) => x.id !== id)
    if (this.devices.length === before) throw new AppError('MOBILE-0006')
    for (const c of [...this.conns]) if (c.device?.id === id) c.sock.close(4001, 'removed')
    this.save()
    this.d.log.info('mobile.device.removed', { opId, phone: id, left: this.devices.length })
    void this.sync()
    this.changed()
    return this.status()
  }

  /** 앱을 끝낼 때 */
  stop(): void {
    if (this.watch) clearInterval(this.watch)
    this.watch = undefined
    this.relay?.stop()
    this.relay = undefined
    this.close()
  }

  /** 중계에 붙어 있을지 맞춘다 */
  private syncRelay(want: boolean): void {
    const conf = this.d.file.read().relay
    if (!want || !conf) {
      this.relay?.stop()
      this.relay = undefined
      return
    }
    if (this.relay) return
    let token: string
    try {
      token = this.d.secrets.decrypt(conf.token)
    } catch (e) {
      this.d.log.warn('mobile.relay.failed', { code: 'MOBILE-0009', stage: 'token', cause: describeCause(e) })
      return
    }
    this.relay = new RelayLink({ url: conf.url, room: conf.room, token, host: this, log: this.d.log, onState: () => this.changed() })
    this.relay.start()
  }

  // ── 듣기 ──

  private want(): boolean {
    return this.here().length > 0 || (!!this.ticket && this.ticket.expiresAt > this.now())
  }

  /** 들을지 말지, 주소가 바뀌었는지 맞춘다 */
  private sync(): Promise<void> {
    // 하는 중이면 그 뒤에 한 번 더(앞의 것은 바뀌기 전의 설정·연결 표를 보았을 수 있다)
    const run: Promise<void> = (this.starting ?? Promise.resolve()).then(() => this.syncNow()).finally(() => {
      if (this.starting === run) this.starting = undefined
    })
    this.starting = run
    return run
  }

  private async syncNow(): Promise<void> {
    if (this.ticket && this.ticket.expiresAt <= this.now()) this.ticket = undefined
    const want = this.want()
    const via = this.via()
    // 고른 길 하나만 연다. 앞의 길을 먼저 닫는다(close는 붙어 있는 폰을 모두 끊는다)
    const address = want && via === 'tailscale' ? this.address() : undefined
    if (this.listening && this.listening.address !== address) (this.close(), this.changed())
    this.syncRelay(want && via === 'relay')
    this.syncTls(address)
    if (want && !this.watch) {
      // Tailscale을 나중에 켜거나 주소가 바뀌어도 따라간다
      this.watch = setInterval(() => void this.sync(), 30_000)
      this.watch.unref?.()
    }
    if (!want && this.watch) {
      clearInterval(this.watch)
      this.watch = undefined
    }
    if (!want || !address || this.listening) return
    const stored = this.d.file.read().port
    const first = stored && stored >= 1024 && stored < 65536 ? stored : 41000 + Math.floor(Math.random() * 8000)
    try {
      await this.listen(address, first)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
        this.d.log.warn('mobile.listen.failed', { code: 'MOBILE-0002', cause: describeCause(e) })
        return
      }
      try {
        await this.listen(address, 41000 + Math.floor(Math.random() * 8000))
      } catch (e2) {
        this.d.log.warn('mobile.listen.failed', { code: 'MOBILE-0002', cause: describeCause(e2) })
        return
      }
    }
    // listen이 정한다(위의 검사로 좁혀진 형식을 풀어 읽는다)
    const got = this.listening as { address: string; port: number } | undefined
    if (got && got.port !== stored) this.d.file.write({ ...this.d.file.read(), port: got.port })
    this.changed()
  }

  /** https 서버를 맞춘다. 인증서를 기다리느라 http가 늦지 않게 따로 돈다 */
  private syncTls(address: string | undefined): void {
    const want = !!address && !!this.d.file.read().https && !!this.d.cert
    if (this.tls && (!want || this.tls.address !== address)) this.closeTls()
    if (!want || this.tlsWork || this.now() < this.tlsRetryAt) return
    if (this.tls && this.cert && this.now() - this.cert.at < CERT_MS) return
    this.tlsWork = this.openTls(address)
      .catch((e) => {
        this.tlsRetryAt = this.now() + CERT_RETRY_MS
        this.d.log.warn('mobile.https.failed', { code: e instanceof AppError ? e.code : 'MOBILE-0002', cause: describeCause(e instanceof AppError ? (e.cause ?? e) : e) })
      })
      .finally(() => {
        this.tlsWork = undefined
        this.changed()
      })
  }

  private async openTls(address: string): Promise<void> {
    if (!this.cert || this.now() - this.cert.at >= CERT_MS) this.cert = { ...(await this.d.cert!()), at: this.now() }
    const { host, cert, key } = this.cert
    if (this.tls?.host === host) return this.tls.server.setSecureContext({ cert, key })
    this.closeTls()
    const server = createTlsServer({ cert, key }, (req, res) => this.serve(req, res))
    const wss = new WebSocketServer({ noServer: true, maxPayload: MOBILE_PIECE + 1024 })
    let port = this.d.file.read().tlsPort ?? 0
    server.on('upgrade', (req, socket, head) => this.upgrade(wss, `https://${host}:${port}`, req, socket, head))
    const listen = (p: number) =>
      new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(p, address, () => (server.off('error', reject), resolve()))
      })
    if (!(port >= 1024 && port < 65536)) port = 41000 + Math.floor(Math.random() * 8000)
    try {
      await listen(port)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e
      port = 41000 + Math.floor(Math.random() * 8000)
      await listen(port)
    }
    // 여는 사이에 껐거나 길이 바뀌었으면 닫는다
    if (!this.d.file.read().https || this.listening?.address !== address) return void server.close()
    server.on('error', (e) => this.d.log.warn('mobile.server.failed', { code: 'MOBILE-0002', cause: describeCause(e) }))
    this.tls = { address, host, port, server, wss }
    if (this.d.file.read().tlsPort !== port) this.d.file.write({ ...this.d.file.read(), tlsPort: port })
    this.d.log.info('mobile.https.listening', { port })
  }

  private closeTls(): void {
    const s = this.tls
    if (!s) return
    this.tls = undefined
    for (const ws of s.wss.clients) ws.terminate()
    s.wss.close()
    s.server.close()
    s.server.closeAllConnections?.()
  }

  private listen(address: string, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => this.serve(req, res))
      const wss = new WebSocketServer({ noServer: true, maxPayload: MOBILE_PIECE + 1024 })
      server.on('upgrade', (req, socket, head) => this.upgrade(wss, `http://${address}:${port}`, req, socket, head))
      server.once('error', reject)
      server.listen(port, address, () => {
        server.off('error', reject)
        server.on('error', (e) => this.d.log.warn('mobile.server.failed', { code: 'MOBILE-0002', cause: describeCause(e) }))
        this.server = server
        this.wss = wss
        this.listening = { address, port }
        this.d.log.info('mobile.listening', { port, tailnet: !this.d.address })
        resolve()
      })
    })
  }

  private close(): void {
    for (const c of this.conns) c.sock.terminate()
    this.conns.clear()
    this.closeTls()
    this.wss?.close()
    this.server?.close()
    this.server?.closeAllConnections?.()
    if (this.listening) this.d.log.info('mobile.stopped', {})
    this.server = undefined
    this.wss = undefined
    this.listening = undefined
  }

  // ── 웹 앱 파일 ──

  private serve(req: IncomingMessage, res: ServerResponse): void {
    const r = req.method === 'GET' ? this.asset((req.url ?? '/').split('?')[0], /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) : NOT_FOUND()
    res.writeHead(r.status, r.headers).end(r.body)
  }

  /** 웹 앱 파일: 정해진 이름만. path는 웹 앱의 맨 위 기준(중계 서버는 /r/<방>을 떼고 넘긴다) */
  asset(path: string, gzip: boolean): AssetReply {
    const viewer = this.d.viewerDir ? VIEWER_FILE.exec(path)?.[1] : undefined
    if (viewer) return this.file(this.d.viewerDir!, viewer, VIEWER_TYPES, gzip, { 'Content-Security-Policy': viewer === ARTIFACT_PAGE ? `${artifactCsp("'self'")}; frame-ancestors 'self'` : VIEWER_CSP, 'Access-Control-Allow-Origin': '*' })
    // 플러그인의 폰 화면(spec 14): 웹 앱 안의 격리 프레임이 읽는다. 폰 화면을 밝힌 켜진 플러그인의 파일만(manager가 다시 본다)
    const plug = this.d.pluginFile ? /^\/plugin\/([a-z][a-z0-9]{1,30})\/([A-Za-z0-9._\/-]{1,200})$/.exec(path) : null
    if (plug) {
      if (plug[2].split('/').some((x) => !x || x === '.' || x === '..')) return NOT_FOUND()
      try {
        const r = this.d.pluginFile!(plug[1], plug[2])
        return { status: r.status, headers: { ...r.headers, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }, body: typeof r.body === 'string' ? Buffer.from(r.body) : r.body }
      } catch (e) {
        // 폰에는 '없음'으로만 답한다. 왜 못 줬는지는 PC 기록에
        this.d.log.warn('mobile.plugin.refused', { plugin: plug[1], code: e instanceof AppError ? e.code : 'CORE-0003', reason: e instanceof AppError ? String(e.context['reason'] ?? '') : '' })
        return NOT_FOUND()
      }
    }
    const name = path === '/' ? 'index.html' : /^\/(assets\/[\w.-]+|manifest\.webmanifest|sw\.js|icon-\d+\.png)$/.exec(path)?.[1]
    return name ? this.file(this.d.staticDir, name, TYPES, gzip, { 'Content-Security-Policy': CSP, 'X-Frame-Options': 'DENY' }) : NOT_FOUND()
  }

  private file(dir: string, name: string, types: Record<string, string>, gzip: boolean, headers: Record<string, string>): AssetReply {
    const type = types[/\.[a-z]+$/.exec(name)?.[0] ?? '']
    if (!type) return NOT_FOUND()
    let body: Buffer
    try {
      body = readFileSync(join(dir, name))
    } catch {
      return NOT_FOUND()
    }
    // 폰은 느린 망일 수 있어 글 파일은 압축해 준다
    const zip = /\.(js|mjs|css|html|webmanifest)$/.test(name) && gzip
    if (zip) {
      const key = join(dir, name)
      let z = this.gz.get(key)
      if (!z) this.gz.set(key, (z = gzipSync(body)))
      body = z
    }
    return {
      status: 200,
      headers: {
        'Content-Type': type,
        ...(zip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
        'Cache-Control': name.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        ...headers,
      },
      body,
    }
  }

  // ── 연결 ──

  private upgrade(wss: WebSocketServer, own: string, req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const reason = req.url !== '/ws' ? 'path' : req.headers.origin !== own ? 'origin' : this.busy()
    if (reason) {
      this.d.log.warn('mobile.refused', { code: 'MOBILE-0003', reason })
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => this.accept(wsSock(ws)))
  }

  /** 새 연결을 받을 수 없는 까닭(너무 많음, 실패가 잦아 잠깐 막음). 받을 수 있으면 undefined */
  busy(): string | undefined {
    if (this.coolUntil > this.now()) return 'cooldown'
    const unauth = [...this.conns].filter((c) => !c.ready).length
    return this.conns.size >= MAX_CONNS || unauth >= MAX_UNAUTH ? 'busy' : undefined
  }

  /** 폰 하나를 받는다(직접 받은 것도 중계 서버를 거친 것도) */
  accept(sock: PhoneSock): void {
    const c: Conn = { sock, ready: false, visible: true, joiner: new Joiner(MOBILE_MAX_FRAME), uploads: new Map() }
    this.conns.add(c)
    const challenge = new Uint8Array(randomBytes(32))
    let stage: 'auth' | 'proof' | 'ready' = 'auth'
    let pairing: { id: string } | undefined
    const timer = setTimeout(() => !c.ready && this.reject(c, 'timeout'), AUTH_MS)
    sock.onClose(() => {
      clearTimeout(timer)
      c.uploads.clear()
      this.conns.delete(c)
      if (c.ready) this.changed()
    })
    sock.sendText(JSON.stringify({ t: 'hello', v: 1, challenge: toHex(challenge) }))
    sock.onMessage((data) => {
      if (c.dead) return
      const binary = typeof data !== 'string'
      try {
        if (stage === 'auth') {
          if (binary) return this.reject(c, 'shape')
          const m = JSON.parse(String(data)) as { t?: unknown; nonce?: unknown; ticket?: unknown; device?: unknown }
          if (m.t !== 'auth' || typeof m.nonce !== 'string' || !/^[0-9a-f]{64}$/.test(m.nonce)) return this.reject(c, 'shape')
          let secret: Uint8Array | undefined
          if (typeof m.ticket === 'string') {
            const tk = this.ticket
            if (tk && tk.expiresAt > this.now() && tk.id.length === m.ticket.length && timingSafeEqual(Buffer.from(tk.id), Buffer.from(m.ticket))) {
              secret = tk.secret
              pairing = { id: tk.id }
            }
          } else if (typeof m.device === 'string') {
            const dev = this.devices.find((x) => x.id === m.device)
            if (dev) {
              secret = fromHex(dev.key)
              c.device = dev
            }
          }
          if (!secret) return this.reject(c, typeof m.ticket === 'string' ? 'ticket' : 'device')
          c.channel = new MobileChannel(deriveKeys(secret, challenge, fromHex(m.nonce)), 'pc')
          stage = 'proof'
          return
        }
        if (!binary || !c.channel) return this.reject(c, 'shape')
        let frame: Uint8Array | undefined
        try {
          frame = c.joiner.push(data)
        } catch {
          return this.reject(c, 'frame')
        }
        if (!frame) return
        if (stage === 'proof') {
          let proof: MobileProof
          try {
            proof = c.channel.open(frame) as MobileProof
          } catch {
            return this.reject(c, 'key')
          }
          if (proof?.proof !== MOBILE_PROTO) return this.reject(c, 'key')
          let credential: string | undefined
          if (pairing) {
            // 연결 표는 한 번만 쓴다
            if (!this.ticket || this.ticket.id !== pairing.id) return this.reject(c, 'ticket')
            this.ticket = undefined
            if (this.here().length >= MAX_DEVICES) return this.reject(c, 'full')
            credential = toHex(randomBytes(32))
            const label = typeof proof.label === 'string' ? proof.label.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 60) : ''
            const dev: Device = { id: toHex(randomBytes(8)), name: label || 'Phone', key: toHex(deviceKeyOf(credential)), pairedAt: this.now(), lastSeen: this.now(), via: this.via() }
            this.devices.push(dev)
            this.save()
            c.device = dev
            this.d.log.info('mobile.paired', { phone: dev.id, count: this.devices.length })
          }
          const dev = c.device!
          clearTimeout(timer)
          stage = 'ready'
          c.ready = true
          this.seen(dev, this.via())
          this.put(c, c.channel.seal({ ok: true, device: dev.id, ...(credential ? { credential } : {}), pc: this.d.pcName(), lang: this.d.lang(), theme: this.d.theme?.() ?? 'system' }))
          this.d.log.info('mobile.connected', { phone: dev.id, paired: !!credential, via: dev.via })
          this.changed()
          if (pairing) void this.sync()
          return
        }
        let req: MobileRequest
        try {
          req = c.channel.open(frame) as MobileRequest
        } catch {
          return this.reject(c, 'frame')
        }
        void this.handle(c, req)
      } catch {
        this.reject(c, 'shape')
      }
    })
  }

  private reject(c: Conn, reason: string): void {
    if (c.dead) return
    c.dead = true
    const t = this.now()
    this.fails = [...this.fails.filter((x) => x > t - FAIL_WINDOW_MS), t]
    if (this.fails.length >= FAIL_LIMIT) {
      this.coolUntil = t + COOLDOWN_MS
      this.fails = []
    }
    this.d.log.warn('mobile.auth.failed', { code: 'MOBILE-0003', reason, ...(c.device ? { phone: c.device.id } : {}) })
    c.sock.close(reason === 'timeout' ? MOBILE_SLOW : 1008, 'auth')
  }

  private async handle(c: Conn, req: MobileRequest): Promise<void> {
    if (!c.ready || !c.channel || typeof req?.id !== 'number') return
    const opId = newOpId()
    try {
      const value = await this.call(c, req.call, opId)
      this.send(c, { id: req.id, ok: true, value: value ?? null })
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('CORE-0003', {}, e)
      const s = err.serialize()
      // 명령이 낸 오류는 명령 쪽이 남긴다. 여기서는 폰 연결이 직접 거절한 것만
      if (s.code.startsWith('MOBILE-') || !(e instanceof AppError)) this.d.log.warn('mobile.call.failed', { opId, code: s.code, method: String((req.call as { m?: unknown })?.m ?? '').slice(0, 20), ...err.context })
      this.send(c, { id: req.id, ok: false, error: { code: s.code, user: s.user } })
    }
  }

  /** 폰이 부르는 것: 명령으로 바꾼다(폰은 사용자 자신이라 승인 없이, 그러나 이 몇 가지만) */
  private async call(c: Conn, call: MobileCall, opId: string): Promise<unknown> {
    const exec = (id: string, args: unknown) => this.d.commands.execute(id, args, { opId, source: 'mobile' })
    const s = (v: unknown, max: number) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined)
    switch (call?.m) {
      // ── 폰 알림 ──
      case 'seen':
        c.visible = call.on === true
        return null
      // 폰에서 연결을 끊음: 답이 나간 뒤에 기기를 지운다(지우면 통로도 닫힌다)
      case 'leave': {
        const { id } = c.device!
        setImmediate(() => this.devices.some((x) => x.id === id) && this.removeDevice(id, opId))
        return null
      }
      case 'push':
        return { key: this.vapid().pub, on: !!c.device!.push }
      case 'pushOn': {
        if (!validSub(call.sub, this.d.pushOrigin)) throw new AppError('MOBILE-0015', { reason: 'sub' })
        const { endpoint, p256dh, auth } = call.sub
        const dev = c.device!
        const before = dev.push
        // 붙을 때마다 다시 알려 주는 것: 그대로면 할 일이 없다
        if (call.quiet === true && before?.endpoint === endpoint && before.p256dh === p256dh) return null
        dev.push = { endpoint, p256dh, auth }
        // 켜면 확인 알림을 하나 보내 정말 닿는지 본다
        if (call.quiet !== true && !(await this.push(dev, { title: 'Krillspace', body: t('Notifications from {pc} will appear here.', { pc: this.d.pcName() }) }))) {
          dev.push = before
          throw new AppError('MOBILE-0015', { reason: 'send' })
        }
        if (before?.endpoint !== endpoint) this.d.log.info('mobile.push.on', { opId, phone: dev.id })
        this.save()
        this.changed()
        return null
      }
      case 'pushOff':
        delete c.device!.push
        this.d.log.info('mobile.push.off', { opId, phone: c.device!.id })
        this.save()
        this.changed()
        return null
      case 'projects': {
        const cfg = (await exec('ai.config', {})) as AiConfigView
        return cfg.projects.map((p) => ({ id: p.id, name: p.name }))
      }
      case 'threads':
        return exec('agent.threads', { project: call.project })
      case 'slash': {
        // PC 작업 탭의 / 고르기와 같은 것: 업무 설정·플러그인의 슬래시 명령, 그 업무와 기본 업무의 프롬프트
        const [files, cfg] = await Promise.all([(exec('ai.projectFiles', { project: call.project }) as Promise<AiInspect>).catch(() => null), exec('ai.config', {}) as Promise<AiConfigView>])
        const tip = (c: { description?: string; hint?: string }) => [c.hint, c.description].filter(Boolean).join(' · ').slice(0, 200) || undefined
        const project = cfg.projects.find((p) => p.id === call.project)
        const prompts = project ? [...project.prompts, ...(project.id !== 'default' ? (cfg.projects.find((p) => p.id === 'default')?.prompts ?? []) : [])] : []
        const list: MobileSlash[] = [
          ...(files?.own?.commands ?? []).map((c): MobileSlash => ({ kind: 'command', name: c.name, hint: tip(c) })),
          ...(files?.plugins ?? []).flatMap((p) => p.commands.map((c): MobileSlash => ({ kind: 'command', name: `${p.id}:${c.name}`, hint: [p.name, tip(c)].filter(Boolean).join(' · ') }))),
          ...prompts.map((x): MobileSlash => ({ kind: 'prompt', name: x.name, text: x.text.slice(0, 20_000) })),
        ]
        return list.slice(0, 200)
      }
      case 'thread':
        return exec('agent.readThread', { project: call.project, id: call.id })
      case 'artifacts':
        return exec('artifact.list', { ...(call.project ? { project: call.project } : {}), ...(call.thread ? { thread: call.thread } : {}) })
      case 'artifact':
        return exec('artifact.read', { id: call.id, ...(call.version ? { version: call.version } : {}) })
      case 'newAgent':
        return exec('agent.newAgent', { project: call.project })
      case 'setMode':
        return exec('agent.setThreadMode', { project: call.project, id: call.thread, mode: call.mode })
      case 'models':
        return exec('agent.threadModels', { project: call.project, id: call.thread })
      case 'setModel':
        return exec('agent.setThreadModel', { project: call.project, id: call.thread, model: call.model })
      case 'send': {
        const text = s(call.text, 20_000)?.trim()
        if (!text) throw new AppError('CORE-0002', { command: 'mobile.send' })
        const thread = call.thread === 'new' ? null : ((await exec('agent.readThread', { project: call.project, id: call.thread })) as AgentThread | null)
        const running = thread?.runs.find((r) => r.state === 'running')
        const attach = Array.isArray(call.attach) && call.attach.length ? call.attach : undefined
        // #·@로 붙인 것: 맞지 않는 것은 버린다. 글 끝에 읽을 링크로 적고, 실행 기록에도 남긴다(사람·그룹은 이름만, PC와 같다)
        const refs = Array.isArray(call.refs) ? call.refs.slice(0, 20).flatMap((r) => { const ok = refShape.safeParse(r); return ok.success ? [ok.data] : [] }) : []
        const body = text + refsText(refs)
        const runRefs = refs.map((r) => ({ title: r.title, link: r.link.split('?')[0] }))
        // 일하는 중에 끼어드는 말에는 파일을 붙이지 못한다(PC 화면과 같다)
        if (running && attach) throw new AppError('AGENT-0036', { reason: 'attach' })
        if (running) {
          try {
            return await exec('agent.steer', { id: running.id, text: body })
          } catch (e) {
            // 보내는 사이에 답이 끝났으면(ended) 새 말로 보낸다(PC 화면과 같다)
            if (!(e instanceof AppError && e.code === 'AGENT-0036' && e.context?.reason === 'ended')) throw e
          }
        }
        const first = text.split('\n')[0].slice(0, 30)
        return exec('agent.run', { kind: 'task', prompt: taskPrompt(body), title: `🤖 ${first}`, project: call.project, ask: text, thread: call.thread, ...(attach ? { attach } : {}), ...(runRefs.length ? { refs: runRefs } : {}), ...(call.thread === 'new' && call.agent ? { agent: call.agent } : {}), ...(call.thread === 'new' && call.mode ? { mode: call.mode } : {}) })
      }
      case 'stop':
        return exec('agent.stop', { id: call.id })
      case 'retry':
        return exec('agent.retry', { id: call.id })
      case 'autoRetry':
        return exec('agent.autoRetry', { id: call.id, on: call.on === true })
      case 'approvals':
        return exec('ai.pending', {})
      case 'answer':
        return exec('ai.answer', { id: call.id, allow: call.allow === true, ...(call.always === true ? { always: true } : {}), ...(call.session === true ? { session: true } : {}) })
      // ── 채팅 ──
      case 'workspaces': {
        const [list, unread] = await Promise.all([exec('ws.list', {}) as Promise<WorkspaceInfo[]>, exec('chat.unread', {}) as Promise<{ ws: string; unread: number; mentions: number }[]>])
        return list.map((w) => {
          const u = unread.find((x) => x.ws === w.id)
          return { id: w.id, name: w.name, active: w.phase === 'active', unread: u?.unread ?? 0, mentions: u?.mentions ?? 0 }
        })
      }
      case 'channels': {
        const list = (await exec('chat.channels', { ws: call.ws })) as ChannelInfo[]
        return list
          .filter((ch) => !ch.forgotten && !ch.left)
          .map((ch) => ({ id: ch.id, kind: ch.kind, name: ch.name, unread: ch.unread, mentions: ch.mentions, lastAt: ch.lastAt, canPost: ch.canPost, ready: ch.ready !== false, archived: !!ch.archived, description: ch.description }))
      }
      case 'messages':
        return exec('chat.messages', { ws: call.ws, channel: call.channel, limit: 40, ...(call.before ? { before: call.before } : {}) })
      case 'chatThread':
        return exec('chat.thread', { ws: call.ws, message: call.message })
      case 'post': {
        const text = typeof call.text === 'string' ? call.text.trim() : ''
        const files = Array.isArray(call.files) && call.files.length ? call.files : undefined
        if (!text && !files) throw new AppError('CORE-0002', { command: 'mobile.post' })
        return exec('chat.post', { ws: call.ws, channel: call.channel, text, ...(call.thread ? { thread: call.thread } : {}), ...(files ? { files } : {}) })
      }
      case 'openDm': {
        const users = Array.isArray(call.users) ? call.users.filter((u): u is string => typeof u === 'string' && u.length > 0 && u.length <= 64) : []
        if (!users.length || users.length !== call.users.length || users.length > 8) throw new AppError('CORE-0002', { command: 'mobile.openDm' })
        const ch = (await exec('chat.openDm', { ws: call.ws, users })) as ChannelInfo
        return { id: ch.id }
      }
      case 'react': {
        if (typeof call.emoji !== 'string' || !call.emoji || call.emoji.length > 16) throw new AppError('CORE-0002', { command: 'mobile.react' })
        await exec('chat.react', { ws: call.ws, message: call.message, emoji: call.emoji, on: call.on !== false })
        return null
      }
      case 'markRead': {
        await exec('chat.markRead', { ws: call.ws, channel: call.channel })
        // 읽지 않은 수(아래 탭의 배지)를 폰이 다시 읽게 한다
        this.send(c, { ev: 'ws.changed', data: { ws: call.ws } })
        return null
      }
      case 'chatImage':
        return exec('chat.fileData', { ws: call.ws, message: call.message, index: call.index })
      case 'tags': {
        const [members, groups, notes] = await Promise.all([exec('ws.members', { ws: call.ws }) as Promise<MemberInfo[]>, exec('chat.groups', { ws: call.ws }) as Promise<ChatGroup[]>, exec('wsnote.list', { ws: call.ws }) as Promise<WsNoteInfo[]>])
        return { members: members.map((m) => ({ user: m.user, name: m.name, me: m.me, role: m.role })), groups, notes: notes.map((n) => ({ title: n.title })) } satisfies MobileTags
      }
      case 'channelPeople': {
        const [members, channels] = await Promise.all([exec('ws.members', { ws: call.ws }) as Promise<MemberInfo[]>, exec('chat.channels', { ws: call.ws }) as Promise<ChannelInfo[]>])
        const inside = channels.find((x) => x.id === call.channel)?.members
        const me = members.find((m) => m.me)?.user
        return (inside?.length ? inside : members).map((m) => ({ user: m.user, name: m.name, me: m.user === me })) satisfies MobilePerson[]
      }
      case 'forms':
        return ((await exec('chat.forms', { ws: call.ws, channel: call.channel })) as { forms: ChannelForm[] }).forms
      case 'postForm':
        return exec('chat.postForm', { ws: call.ws, channel: call.channel, form: call.form, values: call.values, ...(call.thread ? { thread: call.thread } : {}), ...(call.from ? { from: call.from } : {}) })
      case 'pressButton':
        return exec('chat.pressButton', { ws: call.ws, message: call.message, button: call.button })
      // ── 예약한 AI 작업 ──
      case 'schedules':
        return exec('agent.schedules', {})
      case 'scheduleSave':
        return exec('agent.saveSchedule', call.input)
      case 'scheduleRemove':
        return exec('agent.removeSchedule', { id: call.id })
      case 'scheduleRun':
        return exec('agent.runSchedule', { id: call.id })
      case 'aiPlaces': {
        const list = ((await exec('ws.list', {})) as WorkspaceInfo[]).filter((w) => w.aiAccess && (w.phase === 'active' || w.phase === 'readonly'))
        return Promise.all(
          list.map(async (w): Promise<MobileAiPlace> => {
            const [channels, members, groups] = await Promise.all([
              (exec('chat.channels', { ws: w.id }) as Promise<ChannelInfo[]>).catch(() => []),
              (exec('ws.members', { ws: w.id }) as Promise<MemberInfo[]>).catch(() => []),
              (exec('chat.groups', { ws: w.id }) as Promise<ChatGroup[]>).catch(() => []),
            ])
            return {
              id: w.id,
              name: w.name,
              channels: channels
                .filter((ch) => !ch.left && !ch.forgotten && !ch.aiHidden)
                .sort((a, b) => b.lastAt - a.lastAt)
                .map((ch) => ({ id: ch.id, kind: ch.kind, name: ch.name, link: ch.link })),
              members: members.filter((m) => !m.me).map((m) => ({ user: m.user, name: m.name })),
              groups,
            }
          }),
        )
      }
      // ── 플러그인 탭 ──
      case 'plugins': {
        // 기본 제공 데이터베이스(앱이 그린다)와, 폰 화면을 밝힌 켜진 플러그인(PC가 주는 화면을 띄운다)
        const list = (await exec('plugin.list', {})) as PluginInfo[]
        return list
          .filter((p) => p.active && !p.problem && ((p.id === 'db' && p.signature === 'builtin') || p.places.mobile))
          .map((p): MobilePlugin =>
            p.id === 'db' && p.signature === 'builtin'
              ? { id: 'db', name: p.name, builtin: true }
              : { id: p.id, name: p.name, title: p.places.mobile!.title, ...(p.places.mobile!.icon ? { icon: p.places.mobile!.icon } : {}), entry: p.places.mobile!.entry, permissions: p.permissions, workspaces: p.workspaces },
          )
      }
      case 'pluginCall': {
        const plugin = s(call.plugin, 31)
        const command = s(call.command, 80)
        if (!plugin || !command) throw new AppError('CORE-0002', { command: 'mobile.pluginCall' })
        return exec('plugin.call', { plugin, command, args: call.args ?? {} })
      }
      case 'pluginSubscribe': {
        const plugin = s(call.plugin, 31)
        if (!plugin || !Array.isArray(call.events)) throw new AppError('CORE-0002', { command: 'mobile.pluginSubscribe' })
        const p = ((await exec('plugin.list', {})) as PluginInfo[]).find((x) => x.id === plugin && x.active && x.places.mobile)
        if (!p) throw new AppError('PLUGIN-0053', { plugin, reason: 'noMobile' })
        // PC의 플러그인 화면과 같이: 허락한 권한의 이벤트만
        const events = new Set(call.events.slice(0, 32).filter((x): x is string => typeof x === 'string' && !!EVENT_PERMISSIONS[x] && p.permissions.includes(EVENT_PERMISSIONS[x])))
        ;(c.plugins ??= new Map()).set(plugin, { events, workspaces: p.workspaces })
        return { events: [...events] }
      }
      case 'dbQueries':
        return ((await exec('db.savedQueries', {})) as MobileDbQuery[]).map((q): MobileDbQuery => ({ source: q.source, sourceName: q.sourceName, id: q.id, name: q.name, description: q.description, sql: q.sql }))
      case 'dbRun':
        return mobileDbResult((await exec('db.runSavedQuery', { source: call.source, id: call.id, maxRows: MOBILE_DB_ROWS })) as RunResult)
      case 'dbSources':
        return ((await exec('db.sources', {})) as MobileDbSource[]).map((x): MobileDbSource => ({ id: x.id, name: x.name, kind: x.kind, database: x.database }))
      case 'dbQuery': {
        // 폰에서 쓴 글도 조회로만(db.query가 source 'mobile'이면 프로시저도 막는다)
        const sql = typeof call.sql === 'string' && call.sql.length <= MOBILE_DB_SQL ? call.sql : undefined
        if (!sql?.trim()) throw new AppError('CORE-0002', { command: 'mobile.dbQuery' })
        return mobileDbResult((await exec('db.query', { source: call.source, sql, maxRows: MOBILE_DB_ROWS })) as RunResult)
      }
      case 'refSearch': {
        const query = s(call.query, 200)?.trim()
        return query ? exec('search.all', { query, limit: 30 }) : []
      }
      case 'refMessages': {
        // 글을 치면 그 기간 안에서 찾고, 아니면 새것부터
        const since = Date.parse(String(call.since))
        if (Number.isNaN(since)) throw new AppError('CORE-0002', { command: 'mobile.refMessages' })
        const query = s(call.query, 200)?.trim()
        const found = query
          ? ((await exec('chat.search', { query, ws: call.ws, limit: 100 })) as ChatMessage[]).filter((m) => m.channel === call.channel && m.at >= since)
          : [...((await exec('chat.messages', { ws: call.ws, channel: call.channel, since: new Date(since).toISOString(), limit: 100 })) as ChatPage).messages].reverse()
        return found.filter((m) => !m.deleted).map((m) => ({ id: m.id, link: m.link, at: m.at, authorName: m.authorName, text: m.text.slice(0, 200) }))
      }
      // ── 일정 ──
      case 'events':
        return (await exec('calendar.events', { from: call.from, to: call.to })) as CalendarEventsView
      // ── 노트(읽기만) ──
      case 'notes': {
        const q = typeof call.query === 'string' ? call.query.trim().slice(0, 200) : ''
        const slim = (m: NoteMeta) => ({ id: m.id, title: m.title, folder: m.folder, mtime: m.mtime })
        if (q) {
          const hits = (await exec('note.search', { query: q, limit: 40 })) as { meta: NoteMeta; snippet: string }[]
          return hits.map((h) => ({ ...slim(h.meta), snippet: h.snippet }))
        }
        const list = (await exec('note.list', {})) as NoteMeta[]
        return [...list]
          .sort((a, b) => b.mtime - a.mtime)
          .slice(0, NOTE_LIST)
          .map(slim)
      }
      case 'note': {
        const doc = (await exec('note.read', { id: call.id })) as NoteDoc
        return { id: doc.meta.id, title: doc.meta.title, folder: doc.meta.folder, path: doc.meta.path, mtime: doc.meta.mtime, content: doc.content.slice(0, NOTE_CHARS), cut: doc.content.length > NOTE_CHARS }
      }
      case 'noteLink': {
        // 노트 본문의 상대 경로 링크(다른 노트.md)를 노트 ID로 푼다
        if (typeof call.from !== 'string' || typeof call.href !== 'string' || !isNoteHref(call.href)) return null
        const path = resolveNoteHref(call.from, call.href)
        if (!path) return null
        const hit = findNoteByPath((await exec('note.list', {})) as NoteMeta[], path)
        return hit ? { id: hit.id } : null
      }
      case 'linkTitles': {
        // 글 속의 앱 링크를 이름으로 보이게. 이름을 모르는 종류는 빈 글(폰이 주소 그대로 보인다)
        const links = Array.isArray(call.links) ? call.links.filter((l): l is string => typeof l === 'string' && l.length <= 300).slice(0, LINK_TITLES) : []
        const title = async (link: string) => ((await exec('link.resolve', { link })) as LinkTarget).title
        return Promise.all(links.map((l) => title(l).catch(() => '')))
      }
      case 'wsnotes': {
        const list = (await exec('wsnote.list', { ws: call.ws })) as WsNoteInfo[]
        return [...list]
          .sort((a, b) => b.edited - a.edited)
          .slice(0, NOTE_LIST)
          .map((n) => ({ id: n.id, title: n.title, edited: n.edited, channel: n.channel }))
      }
      case 'wsnote': {
        const doc = (await exec('wsnote.read', { ws: call.ws, note: call.note })) as WsNoteDoc
        return { id: doc.info.id, title: doc.info.title, edited: doc.info.edited, content: doc.content.slice(0, NOTE_CHARS), cut: doc.content.length > NOTE_CHARS }
      }
      // ── 파일(읽기만). 찾는 곳은 PC의 파일 탭과 같다(설정의 찾는 곳) ──
      case 'files': {
        const q = typeof call.query === 'string' ? call.query.trim().slice(0, 200) : ''
        const row = (f: FileHit): MobileFileRow => ({ id: f.id, name: f.name, dir: f.dir, kind: f.kind, size: f.size, mtime: f.mtime })
        const found = (await exec('file.search', { query: q || RECENT_FILES, limit: q ? FILE_LIST : FILE_LIST * 6 })) as FileHit[]
        const names = found
          .filter((f) => f.kind !== 'folder' && (q || !NOT_MINE.test(f.dir)))
          .slice(0, FILE_LIST)
          .map(row)
        if (!q) return { names, texts: [] } satisfies MobileFiles
        // 내용 색인이 없거나 실패해도 이름으로 찾은 것은 보인다(실패는 명령이 기록한다)
        const text = (await exec('file.searchText', { query: q, limit: 20 }).catch(() => undefined)) as { results: { id: string; name: string; dir: string; snippet: string }[]; indexing: boolean } | undefined
        const seen = new Set(names.map((f) => f.id))
        const texts = (text?.results ?? []).filter((r) => !seen.has(r.id)).map((r): MobileFileRow => ({ id: r.id, name: r.name, dir: r.dir, kind: kindOf(r.name), snippet: r.snippet }))
        return { names, texts, ...(text?.indexing ? { indexing: true } : {}) } satisfies MobileFiles
      }
      case 'file': {
        const f = (await exec('file.info', { id: call.id })) as FileHit
        const doc = f.kind === 'pdf' ? 'pdf' : docOf(f.name)
        const type = mimeOf(f.name)
        return { id: f.id, name: f.name, dir: f.dir, kind: f.kind, size: f.size, mtime: f.mtime, ...(type ? { type } : {}), ...(doc && doc !== 'hwp' && this.d.viewerDir && f.size <= MAX_DOC_BYTES ? { doc } : {}) } satisfies MobileFileInfo
      }
      case 'fileThumb':
        // 작은 그림(아이콘, 픽셀 아트)은 줄이지 않고 그대로 준다
        if (call.big === true) {
          const f = (await exec('file.info', { id: call.id })) as FileHit
          const type = f.kind === 'image' ? mimeOf(f.name) : undefined
          if (type && f.size > 0 && f.size <= SMALL_PICTURE) return `data:${type};base64,${((await exec('file.bytes', { id: call.id, offset: 0, limit: SMALL_PICTURE })) as { data: string }).data}`
        }
        return exec('file.thumbnail', { id: call.id, size: call.big === true ? 320 : 96 })
      case 'fileText':
        return exec('file.text', { id: call.id, offset: call.offset, limit: FILE_CHARS })
      case 'filePart': {
        const r = (await exec('file.bytes', { id: call.id, offset: call.offset, limit: MOBILE_FILE_PART })) as { data: string; total: number; mtime: number }
        if (r.total > MOBILE_FILE_MAX) throw new AppError('MOBILE-0012', { bytes: r.total })
        return r
      }
      case 'fileToAi':
        return exec('agent.attachFile', { file: call.id })
      // ── 파일 올리기 ──
      case 'upload': {
        if (typeof call.up !== 'string' || !UP_ID.test(call.up) || typeof call.data !== 'string') throw new AppError('MOBILE-0008', { reason: 'shape' })
        let up = c.uploads.get(call.up)
        if (!up) {
          if (call.part !== 0) throw new AppError('MOBILE-0008', { reason: 'order' })
          if (c.uploads.size >= MOBILE_UPLOADS) throw new AppError('MOBILE-0008', { reason: 'count' })
          up = { parts: [], bytes: 0 }
          c.uploads.set(call.up, up)
        }
        if (call.part !== up.parts.length) {
          c.uploads.delete(call.up)
          throw new AppError('MOBILE-0008', { reason: 'order' })
        }
        const part = Buffer.from(call.data, 'base64')
        if (part.length > MOBILE_UPLOAD_PART || up.bytes + part.length > MOBILE_UPLOAD_MAX) {
          c.uploads.delete(call.up)
          throw new AppError('MOBILE-0008', { reason: 'size', bytes: up.bytes + part.length })
        }
        up.parts.push(part)
        up.bytes += part.length
        return { bytes: up.bytes }
      }
      case 'stage': {
        const up = typeof call.up === 'string' ? c.uploads.get(call.up) : undefined
        if (!up || up.bytes === 0) throw new AppError('MOBILE-0008', { reason: 'missing' })
        c.uploads.delete(call.up)
        const name = typeof call.name === 'string' && call.name.trim() ? call.name.trim().slice(0, 200) : 'file'
        const data = Buffer.concat(up.parts).toString('base64')
        const type = typeof call.type === 'string' && call.type ? call.type.slice(0, 200) : undefined
        if (call.to === 'agent') return exec('agent.attach', { name, data, ...(type ? { type } : {}) })
        if (call.to === 'chat') return exec('chat.stageFile', { ws: call.ws, name, data, ...(type ? { type } : {}) })
        throw new AppError('MOBILE-0008', { reason: 'target' })
      }
    }
    throw new AppError('MOBILE-0007', { method: String((call as { m?: unknown })?.m ?? '').slice(0, 20) })
  }

  private send(c: Conn, value: unknown): void {
    if (c.ready && c.channel && c.sock.open) this.put(c, c.channel.seal(value))
  }

  /** 잠근 프레임을 조각으로 보낸다 */
  private put(c: Conn, frame: Uint8Array): void {
    for (const p of pieces(frame)) c.sock.sendBinary(p)
  }

  private broadcast(e: MobileEvent): void {
    for (const c of this.conns) this.send(c, e)
  }

  // ── 폰 알림 ──

  /** 알림을 켠 폰에 보낸다. PC에서 앱을 보고 있거나, 그 폰이 웹 앱을 보고 있으면 보내지 않는다 */
  notify(note: PushNote): void {
    const to = this.here().filter((x) => x.push && ![...this.conns].some((c) => c.ready && c.visible && c.device?.id === x.id))
    if (!to.length || this.d.atPc?.()) return
    for (const dev of to) void this.push(dev, note)
  }

  private async push(dev: Device, note: PushNote, again = true): Promise<boolean> {
    const sub = dev.push
    if (!sub || !this.d.post) return false
    let status = 0
    try {
      const r = await sendPush(sub, note, this.vapid(), this.now(), this.d.post)
      status = r.status
      if (r.result === 'ok') {
        this.d.log.info('mobile.push.sent', { phone: dev.id })
        return true
      }
      if (r.result === 'gone') {
        // 폰에서 알림을 껐거나 웹 앱을 지웠다
        if (dev.push === sub) delete dev.push
        this.d.log.info('mobile.push.gone', { phone: dev.id })
        this.save()
        this.changed()
        return false
      }
      this.d.log.warn('mobile.push.failed', { code: 'MOBILE-0015', phone: dev.id, status })
    } catch (e) {
      this.d.log.warn('mobile.push.failed', { code: 'MOBILE-0015', phone: dev.id, cause: describeCause(e) })
    }
    if (!again || (status && status !== 429 && status < 500)) return false
    await new Promise((r) => setTimeout(r, PUSH_RETRY_MS))
    return dev.push === sub && this.devices.includes(dev) ? this.push(dev, note, false) : false
  }

  private vapid(): VapidKeys {
    const f = this.d.file.read()
    if (f.vapid) {
      try {
        const k = JSON.parse(this.d.secrets.decrypt(f.vapid)) as VapidKeys
        if (typeof k?.pub === 'string' && typeof k.priv === 'string') return k
      } catch {
        // 다른 PC에서 옮겨 왔음: 새로 만든다(기기 목록도 풀리지 않으니 폰은 다시 이어진다)
      }
    }
    const k = makeVapid()
    this.d.file.write({ ...f, vapid: this.d.secrets.encrypt(JSON.stringify(k)) })
    return k
  }

  // ── 기기 목록 ──

  private seen(dev: Device, via = dev.via): void {
    const moved = dev.via !== via
    dev.via = via
    dev.lastSeen = this.now()
    const last = this.savedSeen.get(dev.id) ?? 0
    if (moved || dev.lastSeen - last >= SEEN_SAVE_MS) {
      this.savedSeen.set(dev.id, dev.lastSeen)
      this.save()
    }
  }

  private load(): Device[] {
    const f = this.d.file.read()
    if (!f.sealed) return []
    try {
      const list = JSON.parse(this.d.secrets.decrypt(f.sealed)) as Device[]
      return Array.isArray(list) ? list.filter((x) => typeof x?.id === 'string' && /^[0-9a-f]{64}$/.test(x.key ?? '')).slice(0, MAX_DEVICES * 2) : []
    } catch (e) {
      // 다른 PC에서 옮겨 왔거나 OS 키가 바뀜: 기기를 다시 이어야 한다
      this.d.log.warn('mobile.devices.invalid', { code: 'MOBILE-0005', cause: describeCause(e) })
      const { sealed: _bad, ...rest } = f
      this.d.file.write(rest)
      return []
    }
  }

  private save(): void {
    const { sealed: _old, ...rest } = this.d.file.read()
    this.d.file.write({ ...rest, ...(this.devices.length ? { sealed: this.d.secrets.encrypt(JSON.stringify(this.devices)) } : {}) })
  }

  private changed(): void {
    this.d.bus.emit({ name: 'mobile.changed' })
  }
}

/** DB 실행 결과를 폰에 보낼 모양으로: 긴 칸은 자르고, 막힌 까닭의 글(SQL 조각이 들 수 있다)은 보내지 않는다 */
function mobileDbResult(r: RunResult): MobileDbResult {
  const cell = (v: unknown) => (typeof v === 'string' && v.length > MOBILE_DB_CELL ? v.slice(0, MOBILE_DB_CELL) + '…' : (v as string | number | boolean | null))
  const out: MobileDbResult = {
    sets: r.sets.map((s) => ({ columns: s.columns, rows: s.rows.map((row) => row.map(cell)), total: s.total, truncated: s.truncated, ...(s.affected !== undefined ? { affected: s.affected } : {}) })),
    count: r.count,
    ms: r.ms,
  }
  if (r.error) out.error = { kind: r.error.blocked ? 'blocked' : r.error.timeout ? 'timeout' : 'error', message: r.error.blocked ? '' : r.error.message.slice(0, 2000), statement: r.error.statement }
  return out
}
