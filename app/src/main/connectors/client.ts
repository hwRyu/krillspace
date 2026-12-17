// 외부 MCP 서버에 붙는 클라이언트. 두 방식을 쓴다.
// - stdio: 사용자가 정한 명령을 실행하고, 표준 입출력으로 한 줄에 메시지 하나씩(JSON-RPC) 주고받는다.
// - Streamable HTTP: 사용자가 정한 주소로 POST한다. 응답은 JSON 또는 SSE로 온다.
// 외부 서버가 보낸 것(도구 이름·설명·결과, 오류 글, 표준 오류 출력)은 모두 믿지 않는 데이터다.
// 이 파일은 로그를 쓰지 않는다. 오류는 코드로 던지고, 기록은 부르는 쪽(manager.ts)이 ID와 수만으로 한다.

import { spawn, type ChildProcess } from 'node:child_process'
import { resolveWindowsCommand, windowsSpawn } from '../core/winspawn'
import { parseChallenge, type Challenge } from './oauth'
import { AppError, type ErrorCode } from '../../shared/codes'

/** 먼저 청하는 프로토콜 버전과, 서버가 다르게 답해도 받는 버전 */
export const REQUEST_VERSION = '2025-06-18'
export const ACCEPTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
/** 메시지 하나의 한도. 넘으면 연결을 끊는다(메모리를 지킨다) */
export const MAX_MESSAGE = 16 * 1024 * 1024
/** 표준 오류 출력은 끝부분만 메모리에 둔다(화면에서 원인을 볼 때만 쓴다. 디스크에 쓰지 않는다) */
const STDERR_KEEP = 4000
/** 도구 목록을 몇 쪽까지 받는가 */
const MAX_PAGES = 20

export interface ExternalTool {
  name: string
  title?: string
  description?: string
  inputSchema: Record<string, unknown>
  /** 서버가 밝힌 것. 믿을지는 사용자가 MCP 서버마다 정한다 */
  readOnlyHint: boolean
}

export interface ExternalResult {
  content: unknown[]
  structuredContent?: unknown
  isError: boolean
}

type Message = { jsonrpc: '2.0'; id?: string | number | null; method?: string; params?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } }

/** 연결이 끝남. code는 왜 끝났는가 */
export type CloseHandler = (code: ErrorCode, fields: Record<string, unknown>) => void

interface Transport {
  start(onMessage: (m: Message) => void, onClose: CloseHandler): void
  send(m: Message): Promise<void>
  /** 초기화가 끝난 뒤(HTTP는 서버 알림 통로를 연다) */
  ready?(version: string, listen: boolean): void
  close(): void
}

export interface StdioOptions {
  kind: 'stdio'
  command: string
  args: string[]
  env: Record<string, string>
  /** 로그인 셸을 거쳐 띄운다(Finder에서 띄운 앱에는 사용자의 PATH가 없다). 없으면 직접 띄운다 */
  shell?: { file: string; args: string[] }
  platform: NodeJS.Platform
}

export interface HttpOptions {
  kind: 'http'
  url: string
  headers: Record<string, string>
  /**
   * OAuth 로그인의 access token(로그인하지 않았으면 undefined). force면 새로 받아 온다.
   * 401이면 한 번 새로 받아 다시 보내고, 그래도 401이면(또는 로그인하지 않았으면) CONN-0019로 끝낸다
   */
  auth?: { token(force: boolean): Promise<string | undefined> }
}

export type ClientOptions = StdioOptions | HttpOptions

export class McpClient {
  private readonly transport: Transport
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void; timer: NodeJS.Timeout }>()
  private nextId = 1
  private closed?: AppError
  server?: { name: string; version: string }
  version?: string
  listChanged = false
  /** 서버가 도구 목록이 바뀌었다고 알림 */
  onToolsChanged?: () => void
  /** 연결이 끊김(닫은 것은 알리지 않는다) */
  onClose?: CloseHandler

  constructor(readonly options: ClientOptions) {
    this.transport = options.kind === 'stdio' ? new StdioTransport(options) : new HttpTransport(options)
  }

  /** 서버가 마지막으로 로그인을 요구하며 보낸 것(HTTP만) */
  get challenge(): Challenge | undefined {
    return this.transport instanceof HttpTransport ? this.transport.challenge : undefined
  }

  /** 표준 오류 출력의 끝부분(stdio만) */
  get stderr(): string {
    return this.transport instanceof StdioTransport ? this.transport.stderr : ''
  }

  async connect(timeoutMs: number): Promise<void> {
    this.transport.start(
      (m) => this.receive(m),
      (code, fields) => this.lost(code, fields),
    )
    const r = (await this.request('initialize', { protocolVersion: REQUEST_VERSION, capabilities: {}, clientInfo: { name: 'krillspace', version: '1' } }, timeoutMs)) as Record<string, unknown>
    const version = String(r?.['protocolVersion'] ?? '')
    if (!ACCEPTED_VERSIONS.includes(version)) throw this.fail('CONN-0003', { reason: 'version' })
    const info = (r['serverInfo'] ?? {}) as Record<string, unknown>
    this.server = { name: String(info['name'] ?? '').slice(0, 80), version: String(info['version'] ?? '').slice(0, 40) }
    this.version = version
    const caps = (r['capabilities'] ?? {}) as Record<string, unknown>
    const tools = caps['tools'] as Record<string, unknown> | undefined
    if (!tools) throw this.fail('CONN-0003', { reason: 'noTools' })
    this.listChanged = tools['listChanged'] === true
    await this.transport.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    this.transport.ready?.(version, this.listChanged)
  }

  async listTools(timeoutMs: number): Promise<ExternalTool[]> {
    const out: ExternalTool[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = (await this.request('tools/list', cursor ? { cursor } : {}, timeoutMs)) as Record<string, unknown>
      const tools = r?.['tools']
      if (!Array.isArray(tools)) throw this.fail('CONN-0003', { reason: 'tools' })
      for (const t of tools) {
        if (t === null || typeof t !== 'object') continue
        const o = t as Record<string, unknown>
        if (typeof o['name'] !== 'string' || !o['name']) continue
        const schema = o['inputSchema']
        const ann = (o['annotations'] ?? {}) as Record<string, unknown>
        out.push({
          name: o['name'],
          title: typeof o['title'] === 'string' ? o['title'] : typeof ann['title'] === 'string' ? ann['title'] : undefined,
          description: typeof o['description'] === 'string' ? o['description'] : undefined,
          inputSchema: schema !== null && typeof schema === 'object' && !Array.isArray(schema) ? (schema as Record<string, unknown>) : { type: 'object' },
          readOnlyHint: ann['readOnlyHint'] === true,
        })
      }
      cursor = typeof r['nextCursor'] === 'string' && r['nextCursor'] ? r['nextCursor'] : undefined
      if (!cursor) break
    }
    return out
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutMs: number): Promise<ExternalResult> {
    const r = (await this.request('tools/call', { name, arguments: args }, timeoutMs)) as Record<string, unknown>
    if (r === null || typeof r !== 'object') throw this.fail('CONN-0003', { reason: 'result' })
    return { content: Array.isArray(r['content']) ? r['content'] : [], structuredContent: r['structuredContent'], isError: r['isError'] === true }
  }

  close(): void {
    if (this.closed) return
    this.closed = new AppError('CONN-0004', { reason: 'closed' })
    this.rejectAll(this.closed)
    this.transport.close()
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.closed) return Promise.reject(this.closed)
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        // 서버에 그만두라고 알린다(답은 기다리지 않는다)
        void this.transport.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'timeout' } }).catch(() => undefined)
        reject(new AppError('CONN-0002', { stage: method.split('/')[0], ms: timeoutMs }))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.transport.send({ jsonrpc: '2.0', id, method, params }).catch((e) => {
        const p = this.pending.get(id)
        if (!p) return
        clearTimeout(p.timer)
        this.pending.delete(id)
        reject(e)
      })
    })
  }

  private receive(m: Message): void {
    if (m === null || typeof m !== 'object' || m.jsonrpc !== '2.0') return
    // 서버가 보낸 요청: 아는 것만 답한다(샘플링, 사용자에게 묻기는 열지 않는다)
    if (typeof m.method === 'string' && m.id !== undefined && m.id !== null) {
      const reply: Message =
        m.method === 'ping' ? { jsonrpc: '2.0', id: m.id, result: {} } : m.method === 'roots/list' ? { jsonrpc: '2.0', id: m.id, result: { roots: [] } } : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }
      void this.transport.send(reply).catch(() => undefined)
      return
    }
    if (typeof m.method === 'string') {
      if (m.method === 'notifications/tools/list_changed') this.onToolsChanged?.()
      return
    }
    if (typeof m.id !== 'number') return
    const p = this.pending.get(m.id)
    if (!p) return
    clearTimeout(p.timer)
    this.pending.delete(m.id)
    if (m.error) {
      // 오류 글은 서버가 쓴 것이다. 숫자 코드만 남긴다
      const rpc = typeof m.error.code === 'number' ? m.error.code : undefined
      p.reject(new AppError('CONN-0007', { rpc }))
    } else p.resolve(m.result)
  }

  private lost(code: ErrorCode, fields: Record<string, unknown>): void {
    if (this.closed) return
    this.closed = new AppError(code, fields)
    this.rejectAll(this.closed)
    this.transport.close()
    this.onClose?.(code, fields)
  }

  private fail(code: ErrorCode, fields: Record<string, unknown>): AppError {
    const err = new AppError(code, fields)
    this.close()
    return err
  }

  private rejectAll(err: AppError): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
      this.pending.delete(id)
    }
  }
}

// ---- stdio ----

class StdioTransport implements Transport {
  private child?: ChildProcess
  private buffer = ''
  private started = false
  private ended = false
  stderr = ''

  constructor(private readonly o: StdioOptions) {}

  start(onMessage: (m: Message) => void, onClose: CloseHandler): void {
    const { o } = this
    const posix = o.platform !== 'win32'
    let child: ChildProcess
    try {
      if (posix) {
        child = o.shell
          ? // 명령과 인자를 셸 문법으로 해석하지 않고 그대로 넘긴다($0, $@)
            spawn(o.shell.file, [...o.shell.args, '-c', 'exec "$0" "$@"', o.command, ...o.args], { env: o.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
          : spawn(o.command, o.args, { env: o.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
      } else {
        // Windows: PATH에서 찾아 셸 없이 띄우고, npx 같은 .cmd만 cmd.exe에 글자 그대로 넘긴다(winspawn.ts)
        const file = resolveWindowsCommand(o.command, o.env)
        if (!file) {
          queueMicrotask(() => onClose('CONN-0001', { sysCode: 'ENOENT' }))
          return
        }
        const w = windowsSpawn(file, o.args, o.env)
        child = spawn(w.file, w.args, { env: o.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: w.verbatim })
      }
    } catch (e) {
      queueMicrotask(() => onClose('CONN-0001', { sysCode: (e as NodeJS.ErrnoException).code }))
      return
    }
    this.child = child
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (chunk: string) => {
      this.started = true
      this.buffer += chunk
      if (this.buffer.length > MAX_MESSAGE) {
        this.buffer = ''
        onClose('CONN-0017', { bytes: MAX_MESSAGE })
        return
      }
      let at: number
      while ((at = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, at).trim()
        this.buffer = this.buffer.slice(at + 1)
        if (!line) continue
        try {
          onMessage(JSON.parse(line) as Message)
        } catch {
          // 메시지가 아닌 줄(셸의 시작 파일이나 서버가 잘못 찍은 글). 넘긴다
        }
      }
    })
    child.stderr!.setEncoding('utf8')
    child.stderr!.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-STDERR_KEEP)
    })
    // 받는 쪽이 닫힌 뒤에 쓰면 EPIPE가 난다. 끝남은 exit로 알린다
    child.stdin!.on('error', () => undefined)
    child.on('error', (e) => {
      if (this.ended) return
      this.ended = true
      onClose('CONN-0001', { sysCode: (e as NodeJS.ErrnoException).code })
    })
    child.on('exit', (exitCode, signal) => {
      if (this.ended) return
      this.ended = true
      // 셸이 명령을 찾지 못함(127) 또는 실행할 수 없음(126)
      if (!this.started && (exitCode === 127 || exitCode === 126)) onClose('CONN-0001', { exitCode })
      else onClose('CONN-0004', { exitCode, signal: signal ?? undefined })
    })
  }

  send(m: Message): Promise<void> {
    const stdin = this.child?.stdin
    if (!stdin || stdin.destroyed || this.ended) return Promise.reject(new AppError('CONN-0004', { reason: 'stdin' }))
    stdin.write(JSON.stringify(m) + '\n')
    return Promise.resolve()
  }

  close(): void {
    const child = this.child
    this.ended = true
    // 띄우지 못한 프로세스(pid가 없음)에 child.kill을 부르면 Node가 pid 0으로 신호를 보내 앱의 프로세스 묶음을 통째로 끝낸다
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
    const pid = child.pid
    child.stdin?.end()
    const kill = (sig: NodeJS.Signals) => {
      try {
        // 프로세스 묶음째 끝낸다(npx처럼 자식을 띄우는 명령)
        if (this.o.platform !== 'win32') process.kill(-pid, sig)
        else child.kill(sig)
      } catch {
        // 이미 끝남
      }
    }
    kill('SIGTERM')
    const timer = setTimeout(() => kill('SIGKILL'), 1500)
    timer.unref()
    child.once('exit', () => clearTimeout(timer))
  }
}

// ---- Streamable HTTP ----

class HttpTransport implements Transport {
  private session?: string
  private version?: string
  private readonly aborts = new Set<AbortController>()
  private onMessage: (m: Message) => void = () => undefined
  private onClose: CloseHandler = () => undefined
  private done = false
  /** 지금 쓰는 access token */
  private bearer?: string
  /** 서버가 로그인을 요구하며 보낸 것 */
  challenge?: Challenge

  constructor(private readonly o: HttpOptions) {}

  /** 사용자가 헤더에 Authorization을 직접 넣었는가(그러면 OAuth를 쓰지 않는다) */
  private get ownAuth(): boolean {
    return Object.keys(this.o.headers).some((k) => k.toLowerCase() === 'authorization')
  }

  private async token(force: boolean): Promise<void> {
    if (this.ownAuth || !this.o.auth) return
    this.bearer = await this.o.auth.token(force)
  }

  start(onMessage: (m: Message) => void, onClose: CloseHandler): void {
    this.onMessage = onMessage
    this.onClose = onClose
  }

  ready(version: string, listen: boolean): void {
    this.version = version
    // 서버가 먼저 보내는 알림(도구 목록 바뀜)을 받는 통로. 열지 못해도 연결은 그대로 쓴다
    if (listen) void this.listen()
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { ...this.o.headers, Accept: 'application/json, text/event-stream' }
    if (this.bearer && !this.ownAuth) h['Authorization'] = `Bearer ${this.bearer}`
    if (this.session) h['Mcp-Session-Id'] = this.session
    if (this.version) h['MCP-Protocol-Version'] = this.version
    return h
  }

  async send(m: Message): Promise<void> {
    if (this.done) throw new AppError('CONN-0004', { reason: 'closed' })
    const ac = new AbortController()
    this.aborts.add(ac)
    try {
      let res: Response
      await this.token(false)
      for (let retried = false; ; retried = true) {
        try {
          res = await fetch(this.o.url, { method: 'POST', headers: { ...this.headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(m), signal: ac.signal, redirect: 'error' })
        } catch (e) {
          if (this.done) throw new AppError('CONN-0004', { reason: 'closed' })
          throw new AppError('CONN-0013', { sysCode: causeCode(e) })
        }
        if (res.status !== 401 && res.status !== 403) break
        const challenge = parseChallenge(res.headers.get('www-authenticate'))
        await res.body?.cancel()
        if (this.ownAuth || !this.o.auth) throw new AppError('CONN-0005', { status: res.status })
        // 토큰이 끝났거나 취소됨: 한 번 새로 받아 다시 보낸다
        if (res.status === 401 && this.bearer && !retried) {
          await this.token(true)
          if (this.bearer) continue
        }
        if (res.status === 401 || challenge?.error === 'insufficient_scope') {
          this.challenge = challenge ?? {}
          throw new AppError('CONN-0019', { status: res.status, reason: this.bearer ? (challenge?.error === 'insufficient_scope' ? 'scope' : 'rejected') : 'needed' })
        }
        throw new AppError('CONN-0005', { status: res.status })
      }
      const sid = res.headers.get('mcp-session-id')
      if (sid && /^[\x21-\x7e]{1,200}$/.test(sid)) this.session = sid
      if (res.status === 202) return void (await res.body?.cancel())
      if (res.status === 404 && this.session) {
        // 서버가 세션을 잊었다. 연결이 끝난 것으로 본다
        await res.body?.cancel()
        this.lose('CONN-0004', { status: 404 })
        throw new AppError('CONN-0004', { status: 404 })
      }
      if (!res.ok) {
        await res.body?.cancel()
        throw new AppError('CONN-0006', { status: res.status })
      }
      const type = res.headers.get('content-type') ?? ''
      if (type.includes('text/event-stream')) await this.readEvents(res)
      else if (type.includes('application/json')) {
        const text = await readLimited(res)
        let parsed: unknown
        try {
          parsed = JSON.parse(text)
        } catch {
          throw new AppError('CONN-0003', { reason: 'json' })
        }
        for (const one of Array.isArray(parsed) ? parsed : [parsed]) this.onMessage(one as Message)
      } else {
        await res.body?.cancel()
        // 알림에 본문 없이 200으로 답하는 서버도 있다
        if ('id' in m && m.method) throw new AppError('CONN-0003', { reason: 'type' })
      }
    } finally {
      this.aborts.delete(ac)
    }
  }

  private async listen(): Promise<void> {
    const ac = new AbortController()
    this.aborts.add(ac)
    try {
      const res = await fetch(this.o.url, { method: 'GET', headers: { ...this.headers(), Accept: 'text/event-stream' }, signal: ac.signal, redirect: 'error' })
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/event-stream')) return void (await res.body?.cancel())
      await this.readEvents(res)
    } catch {
      // 통로가 없거나 끊김. 도구 목록이 바뀐 것을 모를 뿐이다(다시 연결하면 새로 받는다)
    } finally {
      this.aborts.delete(ac)
    }
  }

  private async readEvents(res: Response): Promise<void> {
    if (!res.body) return
    const decoder = new TextDecoder()
    let buffer = ''
    let data: string[] = []
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      if (buffer.length > MAX_MESSAGE) throw new AppError('CONN-0017', { bytes: MAX_MESSAGE })
      let at: number
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at).replace(/\r$/, '')
        buffer = buffer.slice(at + 1)
        if (line === '') {
          if (data.length) {
            try {
              this.onMessage(JSON.parse(data.join('\n')) as Message)
            } catch {
              // 메시지가 아닌 이벤트
            }
          }
          data = []
        } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      }
    }
  }

  private lose(code: ErrorCode, fields: Record<string, unknown>): void {
    if (this.done) return
    this.onClose(code, fields)
  }

  close(): void {
    if (this.done) return
    this.done = true
    for (const ac of this.aborts) ac.abort()
    this.aborts.clear()
    // 세션을 끝낸다고 알린다(답은 기다리지 않는다)
    if (this.session) void fetch(this.o.url, { method: 'DELETE', headers: this.headers(), redirect: 'error' }).then((r) => r.body?.cancel(), () => undefined)
  }
}

async function readLimited(res: Response): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > MAX_MESSAGE) {
    await res.body?.cancel()
    throw new AppError('CONN-0017', { bytes: declared })
  }
  const text = await res.text()
  if (text.length > MAX_MESSAGE) throw new AppError('CONN-0017', { bytes: text.length })
  return text
}

/** fetch가 던진 오류의 시스템 코드(ECONNREFUSED 등). 주소와 메시지는 남기지 않는다 */
function causeCode(e: unknown): string | undefined {
  const c = (e as { cause?: { code?: unknown } })?.cause?.code
  return typeof c === 'string' ? c.slice(0, 40) : undefined
}

/** 주소가 쓸 만한가: https, 또는 이 컴퓨터 안의 http. 아니면 그 까닭 */
export function checkUrl(text: string): 'ok' | 'bad' | 'insecure' {
  let u: URL
  try {
    u = new URL(text)
  } catch {
    return 'bad'
  }
  if (u.username || u.password) return 'bad'
  if (u.protocol === 'https:') return 'ok'
  if (u.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) ? 'ok' : 'insecure'
  return 'bad'
}
