// HTTP MCP 서버의 OAuth 로그인(MCP 권한 부여 규격 2025-06-18·2025-11-25의 클라이언트 쪽).
//
// 1. 서버가 401과 함께 WWW-Authenticate: Bearer resource_metadata="…"를 주면 그 주소에서, 없으면 잘 알려진 주소
//    (/.well-known/oauth-protected-resource[/경로])에서 보호 자원 정보(RFC 9728)를 읽어 권한 서버를 찾는다.
//    보호 자원 정보가 없는 예전 서버(2025-03-26)는 서버 주소의 출처를 권한 서버로 본다.
// 2. 권한 서버 정보(RFC 8414, OpenID Connect Discovery)를 규격의 순서대로 찾는다. PKCE S256을 못 쓰는 서버는 받지 않는다.
// 3. 사용자가 클라이언트 ID를 주지 않았으면 동적 클라이언트 등록(RFC 7591)으로 이 앱을 공개 클라이언트로 등록한다.
// 4. 시스템 브라우저로 로그인하고 이 컴퓨터 안(127.0.0.1)의 되돌아올 주소로 코드를 받아 토큰으로 바꾼다(PKCE, state, resource=RFC 8707).
// 5. access token은 그 MCP 서버에만 보내고, 끝나 가면 refresh token으로 새로 받는다.
//
// 서버와 권한 서버가 준 주소는 https(또는 이 컴퓨터 안의 http)여야 하고, 넘겨주기(redirect)는 따르지 않는다.
// 로그에는 MCP 서버 ID, 단계, 상태 코드, 걸린 시간만 남긴다. 주소, 토큰, 코드, 클라이언트 ID는 남기지 않는다.

import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { AppError } from '../../shared/codes'
import { t } from '../../shared/i18n'
import { checkUrl } from './client'

export const LOGIN_MS = 5 * 60_000
const FETCH_MS = 20_000
/** 남은 시간이 이보다 짧으면 미리 새로 받는다 */
export const REFRESH_EARLY_MS = 60_000
/** 끝나는 때를 알리지 않은 토큰(갱신 토큰도 없을 때)을 적어 두는 기간(10년). 서버가 401을 주면 그때 다시 로그인한다 */
const LASTING_MS = 10 * 365 * 24 * 3600_000
/** 받아들일 메타데이터 응답의 크기 */
const MAX_JSON = 256 * 1024

/** 401·403 응답의 WWW-Authenticate에서 읽은 것 */
export interface Challenge {
  /** 보호 자원 정보의 주소 */
  metadata?: string
  /** 서버가 요구한 범위(공백으로 나눈 글) */
  scope?: string
  /** insufficient_scope 등 */
  error?: string
}

/** 잠가 두는 로그인 기록 */
export interface AuthRecord {
  /** 로그인할 때 쓴 MCP 서버 주소. 주소를 바꾸면 이 기록은 버린다 */
  server: string
  resource: string
  tokenUrl: string
  clientId: string
  clientSecret?: string
  /** 토큰 주소에 클라이언트 비밀을 보내는 방식 */
  clientAuth?: 'basic' | 'post'
  access: string
  refresh?: string
  expiresAt: number
  scope?: string
}

export interface LoginTarget {
  connector: string
  url: string
  /** 사용자가 준 클라이언트 ID와 비밀(등록 주소가 없는 권한 서버용) */
  clientId?: string
  clientSecret?: string
  challenge?: Challenge
}

export interface OAuthDeps {
  openExternal(url: string): Promise<void>
  fetch?: typeof fetch
  /** 시험용: 되돌아올 주소를 듣는 곳, 기다리는 시간 */
  listenHost?: string
  loginMs?: number
  now?: () => number
}

interface AsMeta {
  authorization_endpoint: string
  token_endpoint: string
  registration_endpoint?: string
  code_challenge_methods_supported?: string[]
  scopes_supported?: string[]
}

const b64url = (b: Buffer) => b.toString('base64url')

const PAGE = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:-apple-system,sans-serif;padding:40px;text-align:center"><h2>${title}</h2><p>${text}</p></body>`

/** WWW-Authenticate 헤더의 Bearer 부분을 읽는다. Bearer가 아니면 undefined */
export function parseChallenge(header: string | null | undefined): Challenge | undefined {
  if (!header) return undefined
  const m = /(?:^|,\s*)Bearer\b(.*)$/i.exec(header)
  if (!m) return undefined
  const out: Challenge = {}
  const re = /([a-zA-Z_]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g
  let p: RegExpExecArray | null
  while ((p = re.exec(m[1]))) {
    const key = p[1].toLowerCase()
    const value = (p[2] ?? p[3] ?? '').replace(/\\(.)/g, '$1').slice(0, 2000)
    if (key === 'resource_metadata') out.metadata = value
    else if (key === 'scope') out.scope = value
    else if (key === 'error') out.error = value.slice(0, 80)
  }
  return out
}

/** RFC 8707의 자원 이름: 서버 주소에서 조각(#)을 빼고, 경로 끝의 /는 뺀다 */
export function canonicalResource(url: string): string {
  const u = new URL(url)
  u.hash = ''
  let s = u.toString()
  if (u.pathname === '/' && !u.search) s = s.slice(0, -1)
  return s
}

/** 보호 자원 정보의 resource가 이 서버 주소를 덮는가(같은 출처이고, 서버 경로가 그 경로 아래) */
function covers(resource: string, server: string): boolean {
  try {
    const r = new URL(resource)
    const s = new URL(server)
    if (r.origin !== s.origin) return false
    const rp = r.pathname.replace(/\/$/, '')
    const sp = s.pathname.replace(/\/$/, '')
    return sp === rp || sp.startsWith(rp + '/') || rp === ''
  } catch {
    return false
  }
}

export class ConnectorOAuth {
  private readonly busy = new Map<string, (e: AppError) => void>()

  constructor(private readonly d: OAuthDeps) {}

  private get now(): number {
    return this.d.now?.() ?? Date.now()
  }

  /** 로그인 중이면 접는다(MCP 서버를 지우거나 다시 로그인할 때) */
  cancel(connector: string): void {
    this.busy.get(connector)?.(new AppError('CONN-0022', { connector, reason: 'cancelled' }))
  }

  async login(target: LoginTarget): Promise<AuthRecord> {
    const { connector } = target
    this.cancel(connector)
    const resource = canonicalResource(target.url)
    const { issuer, scopes } = await this.findIssuer(target)
    const meta = await this.asMeta(connector, issuer)
    const scope = target.challenge?.scope || scopes?.join(' ') || undefined

    const verifier = b64url(randomBytes(32))
    const state = b64url(randomBytes(16))
    const server = await this.listen(connector)
    try {
      const port = (server.address() as AddressInfo).port
      const redirect = `http://127.0.0.1:${port}/callback`
      const client = target.clientId
        ? { id: target.clientId, secret: target.clientSecret || undefined, auth: target.clientSecret ? ('post' as const) : undefined }
        : await this.register(connector, meta, redirect)
      const url = new URL(meta.authorization_endpoint)
      const q = url.searchParams
      q.set('response_type', 'code')
      q.set('client_id', client.id)
      q.set('redirect_uri', redirect)
      q.set('state', state)
      q.set('code_challenge', b64url(createHash('sha256').update(verifier).digest()))
      q.set('code_challenge_method', 'S256')
      q.set('resource', resource)
      if (scope) q.set('scope', scope)
      const waiting = this.wait(server, state, connector)
      // 브라우저가 열리기 전에 돌아올 수도 있다(바로 거절): 처리되지 않은 거절로 보이지 않게 미리 받아 둔다
      waiting.catch(() => undefined)
      try {
        await this.d.openExternal(url.toString())
      } catch (e) {
        this.cancel(connector)
        await waiting.catch(() => undefined)
        throw new AppError('CONN-0022', { connector, reason: 'browser' }, e)
      }
      const code = await waiting
      const reply = await this.token(connector, meta.token_endpoint, client, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirect,
        code_verifier: verifier,
        resource,
      }, 'CONN-0022')
      return this.record(connector, reply, {
        server: target.url,
        resource,
        tokenUrl: meta.token_endpoint,
        clientId: client.id,
        clientSecret: client.secret,
        clientAuth: client.auth,
      })
    } finally {
      server.close()
    }
  }

  /**
   * refresh token으로 새 토큰을 받는다. 서버가 거절하면(4xx) CONN-0019(다시 로그인), 닿지 않으면 CONN-0013.
   */
  async refresh(connector: string, rec: AuthRecord): Promise<AuthRecord> {
    if (!rec.refresh) throw new AppError('CONN-0019', { connector, reason: 'expired' })
    const reply = await this.token(connector, rec.tokenUrl, { id: rec.clientId, secret: rec.clientSecret, auth: rec.clientAuth }, {
      grant_type: 'refresh_token',
      refresh_token: rec.refresh,
      resource: rec.resource,
    }, 'CONN-0019')
    return this.record(connector, reply, rec, rec.refresh)
  }

  // ---- 찾기 ----

  /** 보호 자원 정보에서 권한 서버를 찾는다. 정보가 없으면 서버의 출처(예전 규격) */
  private async findIssuer(target: LoginTarget): Promise<{ issuer: string; scopes?: string[] }> {
    const { connector, url } = target
    const u = new URL(url)
    const tries: string[] = []
    if (target.challenge?.metadata) {
      if (checkUrl(target.challenge.metadata) !== 'ok') throw new AppError('CONN-0020', { connector, reason: 'insecure' })
      tries.push(target.challenge.metadata)
    } else {
      const path = u.pathname.replace(/\/$/, '')
      if (path) tries.push(`${u.origin}/.well-known/oauth-protected-resource${path}`)
      tries.push(`${u.origin}/.well-known/oauth-protected-resource`)
    }
    for (const at of tries) {
      const prm = await this.getJson(connector, at)
      if (!prm) continue
      const servers = prm['authorization_servers']
      const resource = prm['resource']
      if (!Array.isArray(servers) || typeof servers[0] !== 'string') throw new AppError('CONN-0020', { connector, reason: 'prm' })
      if (typeof resource === 'string' && !covers(resource, url)) throw new AppError('CONN-0020', { connector, reason: 'resource' })
      const issuer = servers[0]
      if (checkUrl(issuer) !== 'ok') throw new AppError('CONN-0020', { connector, reason: 'insecure' })
      const scopes = Array.isArray(prm['scopes_supported']) ? (prm['scopes_supported'] as unknown[]).filter((s): s is string => typeof s === 'string').slice(0, 50) : undefined
      return { issuer, scopes }
    }
    // 서버가 resource_metadata를 알렸는데 읽지 못했으면 더 찾지 않는다
    if (target.challenge?.metadata) throw new AppError('CONN-0020', { connector, reason: 'prm' })
    return { issuer: u.origin }
  }

  /** 권한 서버 정보. 경로가 있는 issuer는 경로를 끼운 주소를 먼저 본다(규격의 순서) */
  private async asMeta(connector: string, issuer: string): Promise<AsMeta> {
    const u = new URL(issuer)
    const path = u.pathname.replace(/\/$/, '')
    const tries = path
      ? [`${u.origin}/.well-known/oauth-authorization-server${path}`, `${u.origin}/.well-known/openid-configuration${path}`, `${u.origin}${path}/.well-known/openid-configuration`]
      : [`${u.origin}/.well-known/oauth-authorization-server`, `${u.origin}/.well-known/openid-configuration`]
    for (const at of tries) {
      const m = await this.getJson(connector, at)
      if (!m) continue
      const auth = m['authorization_endpoint']
      const token = m['token_endpoint']
      const reg = m['registration_endpoint']
      if (typeof auth !== 'string' || typeof token !== 'string') throw new AppError('CONN-0020', { connector, reason: 'as' })
      for (const e of [auth, token, ...(typeof reg === 'string' ? [reg] : [])]) if (checkUrl(e) !== 'ok') throw new AppError('CONN-0020', { connector, reason: 'insecure' })
      const methods = m['code_challenge_methods_supported']
      // PKCE S256을 못 쓴다고 밝힌 서버는 받지 않는다
      if (Array.isArray(methods) && !methods.includes('S256')) throw new AppError('CONN-0020', { connector, reason: 'pkce' })
      return { authorization_endpoint: auth, token_endpoint: token, registration_endpoint: typeof reg === 'string' ? reg : undefined }
    }
    throw new AppError('CONN-0020', { connector, reason: 'as' })
  }

  /** 동적 클라이언트 등록: 이 앱을 공개 클라이언트(PKCE, 비밀 없음)로 */
  private async register(connector: string, meta: AsMeta, redirect: string): Promise<{ id: string; secret?: string; auth?: 'basic' | 'post' }> {
    if (!meta.registration_endpoint) throw new AppError('CONN-0021', { connector, reason: 'noRegistration' })
    const f = this.d.fetch ?? fetch
    let res: Response
    try {
      res = await f(meta.registration_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          client_name: 'Krillspace',
          redirect_uris: [redirect],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_MS),
      })
    } catch (e) {
      throw new AppError('CONN-0013', { sysCode: sysCode(e) }, e)
    }
    const body = await readJson(res)
    if (!res.ok) throw new AppError('CONN-0021', { connector, reason: 'rejected', status: res.status })
    const id = body?.['client_id']
    if (typeof id !== 'string' || !id) throw new AppError('CONN-0021', { connector, reason: 'shape' })
    const secret = typeof body?.['client_secret'] === 'string' ? (body['client_secret'] as string) : undefined
    const method = body?.['token_endpoint_auth_method']
    return { id, secret, auth: secret ? (method === 'client_secret_basic' ? 'basic' : 'post') : undefined }
  }

  private async getJson(connector: string, url: string): Promise<Record<string, unknown> | undefined> {
    const f = this.d.fetch ?? fetch
    let res: Response
    try {
      res = await f(url, { headers: { Accept: 'application/json', 'MCP-Protocol-Version': '2025-06-18' }, redirect: 'error', signal: AbortSignal.timeout(FETCH_MS) })
    } catch (e) {
      throw new AppError('CONN-0013', { sysCode: sysCode(e) }, e)
    }
    if (res.status === 404 || res.status === 400 || res.status === 405) {
      await res.body?.cancel()
      return undefined
    }
    if (!res.ok) {
      await res.body?.cancel()
      throw new AppError('CONN-0020', { connector, reason: 'status', status: res.status })
    }
    const body = await readJson(res)
    if (!body) throw new AppError('CONN-0020', { connector, reason: 'json' })
    return body
  }

  // ---- 토큰 ----

  private async token(
    connector: string,
    url: string,
    client: { id: string; secret?: string; auth?: 'basic' | 'post' },
    form: Record<string, string>,
    code: 'CONN-0022' | 'CONN-0019',
  ): Promise<Record<string, unknown>> {
    const f = this.d.fetch ?? fetch
    const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }
    const body: Record<string, string> = { ...form }
    if (client.secret && client.auth === 'basic') headers['Authorization'] = 'Basic ' + Buffer.from(`${encodeURIComponent(client.id)}:${encodeURIComponent(client.secret)}`).toString('base64')
    else {
      body['client_id'] = client.id
      if (client.secret) body['client_secret'] = client.secret
    }
    let res: Response
    try {
      res = await f(url, { method: 'POST', headers, body: new URLSearchParams(body).toString(), redirect: 'error', signal: AbortSignal.timeout(FETCH_MS) })
    } catch (e) {
      throw new AppError('CONN-0013', { sysCode: sysCode(e) }, e)
    }
    const reply = await readJson(res)
    if (!res.ok) {
      // 서버 쪽 오류(5xx)는 로그인이 풀린 것이 아니다
      if (res.status >= 500) throw new AppError('CONN-0006', { status: res.status })
      throw new AppError(code, { connector, reason: code === 'CONN-0019' ? 'expired' : 'token', status: res.status, peerText: typeof reply?.['error'] === 'string' ? (reply['error'] as string).slice(0, 80) : undefined })
    }
    if (!reply) throw new AppError(code, { connector, reason: 'shape' })
    return reply
  }

  private record(connector: string, r: Record<string, unknown>, base: Omit<AuthRecord, 'access' | 'expiresAt' | 'refresh' | 'scope'> & { scope?: string }, oldRefresh?: string): AuthRecord {
    const access = r['access_token']
    if (typeof access !== 'string' || !access) throw new AppError('CONN-0022', { connector, reason: 'shape' })
    const type = r['token_type']
    if (typeof type === 'string' && type.toLowerCase() !== 'bearer') throw new AppError('CONN-0022', { connector, reason: 'tokenType' })
    const secs = Number(r['expires_in'])
    const refresh = typeof r['refresh_token'] === 'string' && r['refresh_token'] ? (r['refresh_token'] as string) : oldRefresh
    const lasting = r['expires_in'] === undefined && !refresh
    return {
      server: base.server,
      resource: base.resource,
      tokenUrl: base.tokenUrl,
      clientId: base.clientId,
      clientSecret: base.clientSecret,
      clientAuth: base.clientAuth,
      access,
      refresh,
      expiresAt: lasting ? this.now + LASTING_MS : this.now + (Number.isFinite(secs) && secs > 0 ? secs : 3600) * 1000,
      scope: typeof r['scope'] === 'string' ? (r['scope'] as string).slice(0, 2000) : base.scope,
    }
  }

  // ---- 되돌아올 주소 ----

  private listen(connector: string): Promise<Server> {
    return new Promise((resolve, reject) => {
      const server = createServer()
      server.once('error', (e) => reject(new AppError('CONN-0022', { connector, reason: 'listen', sysCode: (e as NodeJS.ErrnoException).code }, e)))
      server.listen(0, this.d.listenHost ?? '127.0.0.1', () => resolve(server))
    })
  }

  /** 브라우저가 되돌아오기를 기다린다. state가 다른 요청은 받지 않고 계속 기다린다 */
  private wait(server: Server, state: string, connector: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const ms = this.d.loginMs ?? LOGIN_MS
      const finish = () => {
        clearTimeout(timer)
        if (this.busy.get(connector) === stop) this.busy.delete(connector)
      }
      const timer = setTimeout(() => {
        finish()
        reject(new AppError('CONN-0022', { connector, reason: 'timeout', ms }))
      }, ms)
      const stop = (e: AppError) => {
        finish()
        reject(e)
      }
      this.busy.set(connector, stop)
      server.on('request', (req, res) => {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1')
        const send = (status: number, html: string) => {
          res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" })
          res.end(html)
        }
        if (u.pathname !== '/callback' || u.searchParams.get('state') !== state) return send(400, PAGE(t('Invalid request'), t('This address is only used to sign in to Krillspace.')))
        finish()
        const error = u.searchParams.get('error')
        const code = u.searchParams.get('code')
        if (error || !code) {
          send(200, PAGE(t('Sign-in failed'), t('Close this window and return to Krillspace.')))
          return reject(new AppError('CONN-0022', { connector, reason: 'denied', peerText: (error ?? 'no code').slice(0, 80) }))
        }
        send(200, PAGE(t('Signed in'), t('Close this window and return to Krillspace.')))
        resolve(code)
      })
    })
  }
}

async function readJson(res: Response): Promise<Record<string, unknown> | undefined> {
  try {
    const text = await res.text()
    if (text.length > MAX_JSON) return undefined
    const v = JSON.parse(text) as unknown
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

function sysCode(e: unknown): string | undefined {
  const c = (e as { cause?: { code?: unknown } })?.cause?.code ?? (e as { code?: unknown })?.code
  return typeof c === 'string' ? c.slice(0, 40) : undefined
}
