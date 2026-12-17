// 플러그인 대신 하는 OAuth 로그인(데스크톱 앱 방식: 시스템 브라우저 + 이 컴퓨터 안의 되돌아올 주소 + PKCE).
// 플러그인은 로그인 주소와 토큰 주소, 클라이언트 ID, 범위만 준다. 주소는 그 플러그인에 허락한 net: 출처여야 한다.
// 브라우저를 열기 전에 사용자에게 묻는다. 받은 refresh token은 앱이 잠가 두고(store.ts), 플러그인에는 access token만 준다.
// 토큰 교환은 메인에서 한다(플러그인의 숨은 창에서 하면 토큰 주소의 CORS에 막히는 서비스가 있다).

import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { z } from 'zod'
import { AppError } from '../../shared/codes'
import { t } from '../../shared/i18n'
import type { ModuleLogger } from '../core/log'
import type { OAuthRecord, PluginStore } from './store'

export const LOGIN_MS = 5 * 60_000
const TOKEN_MS = 30_000
/** 남은 시간이 이보다 짧으면 미리 새로 받는다 */
const REFRESH_EARLY_MS = 60_000
/** 끝나지 않는 토큰을 적어 두는 기간(10년) */
export const LASTING_MS = 10 * 365 * 24 * 3600_000

export const oauthConfig = z.object({
  authorizeUrl: z.string().max(2000),
  tokenUrl: z.string().max(2000),
  clientId: z.string().min(1).max(400),
  clientSecret: z.string().max(400).optional(),
  scopes: z.array(z.string().min(1).max(400)).min(1).max(50),
  /** 되돌아올 주소의 호스트. 서비스가 localhost만 받으면 localhost(듣기는 언제나 이 컴퓨터 안에서만) */
  redirectHost: z.enum(['127.0.0.1', 'localhost']).default('127.0.0.1'),
  /** 로그인 주소에 더할 값(예: access_type=offline, prompt=consent) */
  params: z.record(z.string().regex(/^[a-z_]{1,40}$/), z.string().max(400)).default({}),
})
export type OAuthConfig = z.input<typeof oauthConfig>
export { OAUTH_NAME } from '../../shared/plugins'
import { OAUTH_NAME } from '../../shared/plugins'

export interface PluginRef {
  id: string
  name: string
  granted: readonly string[]
}

export interface OAuthDeps {
  store: PluginStore
  log: ModuleLogger
  /** 이 주소에 이 플러그인이 닿아도 되는가(https, 허락한 출처) */
  allowUrl(url: string, granted: readonly string[]): boolean
  /** 브라우저를 열기 전에 사용자에게 묻는다 */
  confirm(info: { plugin: string; pluginName: string; host: string }): Promise<boolean>
  openExternal(url: string): Promise<void>
  fetch?: typeof fetch
  /** 시험용: 되돌아올 주소를 듣는 곳과 기다리는 시간 */
  listenHost?: string
  loginMs?: number
}

const b64url = (b: Buffer) => b.toString('base64url')

const PAGE = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:-apple-system,sans-serif;padding:40px;text-align:center"><h2>${title}</h2><p>${text}</p></body>`

interface TokenReply {
  access_token?: unknown
  refresh_token?: unknown
  expires_in?: unknown
  scope?: unknown
  error?: unknown
}

export class PluginAuth {
  /** 진행 중인 로그인. 브라우저를 연 뒤면 cancel이 있다(다시 청하면 앞의 것을 접고 새로 연다) */
  private readonly busy = new Map<string, { cancel?: (e: AppError) => void }>()
  private readonly refreshing = new Map<string, Promise<OAuthRecord>>()

  constructor(private readonly d: OAuthDeps) {}

  status(p: PluginRef, name: string): { signedIn: boolean; scope?: string; expiresAt?: number } {
    const rec = this.d.store.oauth(p.id, this.checkName(name))
    return rec ? { signedIn: true, scope: rec.scope, expiresAt: rec.expiresAt } : { signedIn: false }
  }

  logout(p: PluginRef, name: string): void {
    this.d.store.setOAuth(p.id, this.checkName(name), undefined)
    this.d.log.info('plugin.auth.done', { plugin: p.id, op: 'logout' })
  }

  async login(p: PluginRef, name: string, input: unknown): Promise<{ scope?: string; expiresAt: number }> {
    this.checkName(name)
    const parsed = oauthConfig.safeParse(input)
    if (!parsed.success) throw new AppError('CORE-0002', { field: 'oauth', issues: parsed.error.issues.length })
    const cfg = parsed.data
    for (const url of [cfg.authorizeUrl, cfg.tokenUrl]) if (!this.d.allowUrl(url, p.granted)) throw new AppError('PLUGIN-0016', { plugin: p.id, use: 'oauth' })
    const key = `${p.id}/${name}`
    const prev = this.busy.get(key)
    // 묻는 창이 떠 있는 동안에는 받지 않는다. 브라우저를 연 뒤라면(브라우저가 주소를 못 열었거나 창을 닫음) 앞의 것을 접고 새로 연다
    if (prev && !prev.cancel) throw new AppError('PLUGIN-0026', { plugin: p.id })
    prev?.cancel?.(new AppError('PLUGIN-0032', { plugin: p.id }))
    const mine: { cancel?: (e: AppError) => void } = {}
    this.busy.set(key, mine)
    const started = Date.now()
    try {
      const host = new URL(cfg.authorizeUrl).host
      if (!(await this.d.confirm({ plugin: p.id, pluginName: p.name, host }))) throw new AppError('PLUGIN-0017', { plugin: p.id })
      this.d.log.info('plugin.auth.started', { plugin: p.id })
      const verifier = b64url(randomBytes(32))
      const state = b64url(randomBytes(16))
      const { server, port } = await this.listen(p.id)
      const redirect = `http://${cfg.redirectHost}:${port}/callback`
      let code: string
      try {
        const url = new URL(cfg.authorizeUrl)
        const q = url.searchParams
        for (const [k, v] of Object.entries(cfg.params)) q.set(k, v)
        q.set('response_type', 'code')
        q.set('client_id', cfg.clientId)
        q.set('redirect_uri', redirect)
        q.set('scope', cfg.scopes.join(' '))
        q.set('state', state)
        q.set('code_challenge', b64url(createHash('sha256').update(verifier).digest()))
        q.set('code_challenge_method', 'S256')
        const waiting = this.wait(server, state, p.id, mine)
        await this.d.openExternal(url.toString())
        code = await waiting
      } finally {
        server.close()
      }
      const reply = await this.post(p.id, cfg.tokenUrl, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirect,
        client_id: cfg.clientId,
        code_verifier: verifier,
        ...(cfg.clientSecret ? { client_secret: cfg.clientSecret } : {}),
      }, 'PLUGIN-0020')
      const rec = this.record(p.id, cfg, reply, undefined, 'PLUGIN-0020')
      this.d.store.setOAuth(p.id, name, rec)
      this.d.log.info('plugin.auth.done', { plugin: p.id, op: 'login', refresh: !!rec.refresh, ms: Date.now() - started })
      return { scope: rec.scope, expiresAt: rec.expiresAt }
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('PLUGIN-0020', { plugin: p.id }, e)
      this.d.log.warn('plugin.auth.failed', { code: err.code, plugin: p.id, ...pick(err.context) })
      throw err
    } finally {
      if (this.busy.get(key) === mine) this.busy.delete(key)
    }
  }

  /** 쓸 수 있는 access token. 곧 끝나면 refresh token으로 새로 받는다 */
  async token(p: PluginRef, name: string, force = false): Promise<{ accessToken: string; expiresAt: number }> {
    this.checkName(name)
    let rec = this.d.store.oauth(p.id, name)
    if (!rec) throw new AppError('PLUGIN-0021', { plugin: p.id })
    if (force || rec.expiresAt - REFRESH_EARLY_MS < Date.now()) {
      const key = `${p.id}/${name}`
      let job = this.refreshing.get(key)
      if (!job) {
        job = this.refresh(p, name, rec).finally(() => this.refreshing.delete(key))
        this.refreshing.set(key, job)
      }
      rec = await job
    }
    return { accessToken: rec.access, expiresAt: rec.expiresAt }
  }

  private async refresh(p: PluginRef, name: string, rec: OAuthRecord): Promise<OAuthRecord> {
    if (!rec.refresh) {
      this.d.store.setOAuth(p.id, name, undefined)
      throw new AppError('PLUGIN-0022', { plugin: p.id, reason: 'noRefresh' })
    }
    if (!this.d.allowUrl(rec.tokenUrl, p.granted)) throw new AppError('PLUGIN-0016', { plugin: p.id, use: 'oauth' })
    try {
      const reply = await this.post(p.id, rec.tokenUrl, {
        grant_type: 'refresh_token',
        refresh_token: rec.refresh,
        client_id: rec.clientId,
        ...(rec.clientSecret ? { client_secret: rec.clientSecret } : {}),
      }, 'PLUGIN-0022')
      const next = this.record(p.id, rec, reply, rec.refresh, 'PLUGIN-0022')
      this.d.store.setOAuth(p.id, name, next)
      this.d.log.info('plugin.auth.refreshed', { plugin: p.id })
      return next
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('PLUGIN-0022', { plugin: p.id }, e)
      // 서버가 거절했으면(취소했거나 끝난 로그인) 다시 로그인해야 한다. 네트워크 오류면 남겨 둔다
      if (err.code === 'PLUGIN-0022' && typeof err.context['status'] === 'number' && (err.context['status'] as number) < 500) this.d.store.setOAuth(p.id, name, undefined)
      this.d.log.warn('plugin.auth.failed', { code: err.code, plugin: p.id, op: 'refresh', ...pick(err.context) })
      throw err
    }
  }

  private record(id: string, cfg: Pick<OAuthRecord, 'authorizeUrl' | 'tokenUrl' | 'clientId' | 'clientSecret' | 'scopes'>, r: TokenReply, oldRefresh: string | undefined, code: 'PLUGIN-0020' | 'PLUGIN-0022'): OAuthRecord {
    if (typeof r.access_token !== 'string' || !r.access_token) throw new AppError(code, { plugin: id, reason: 'shape' })
    const secs = typeof r.expires_in === 'number' ? r.expires_in : Number(r.expires_in)
    const refresh = typeof r.refresh_token === 'string' && r.refresh_token ? r.refresh_token : oldRefresh
    // 끝나는 때도 갱신 토큰도 주지 않는 서비스(GitHub의 OAuth 앱)의 토큰은 끝나지 않는다. 서비스가 401을 주면 그때 로그인이 풀린다
    const lasting = r.expires_in === undefined && !refresh
    return {
      authorizeUrl: cfg.authorizeUrl,
      tokenUrl: cfg.tokenUrl,
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
      scopes: cfg.scopes,
      access: r.access_token,
      // 새로 주지 않는 서비스(Google의 갱신)는 예전 것을 그대로 쓴다. 주면(Microsoft) 바꾼다
      refresh,
      expiresAt: lasting ? Date.now() + LASTING_MS : Date.now() + (Number.isFinite(secs) && secs > 0 ? secs : 3600) * 1000,
      scope: typeof r.scope === 'string' ? r.scope.slice(0, 2000) : undefined,
    }
  }

  private async post(id: string, url: string, form: Record<string, string>, code: 'PLUGIN-0020' | 'PLUGIN-0022'): Promise<TokenReply> {
    const f = this.d.fetch ?? fetch
    let res: Response
    try {
      res = await f(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(form).toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(TOKEN_MS),
      })
    } catch (e) {
      throw new AppError(code, { plugin: id, reason: 'network', sysCode: sysCode(e) }, e)
    }
    let body: TokenReply = {}
    try {
      body = (await res.json()) as TokenReply
    } catch {
      body = {}
    }
    if (!res.ok) throw new AppError(code, { plugin: id, status: res.status, peerText: typeof body.error === 'string' ? body.error.slice(0, 80) : undefined })
    return body
  }

  private listen(id: string): Promise<{ server: Server; port: number }> {
    return new Promise((resolve, reject) => {
      const server = createServer()
      server.once('error', (e) => reject(new AppError('PLUGIN-0030', { plugin: id, sysCode: (e as NodeJS.ErrnoException).code }, e)))
      server.listen(0, this.d.listenHost ?? '127.0.0.1', () => resolve({ server, port: (server.address() as AddressInfo).port }))
    })
  }

  /** 브라우저가 되돌아오기를 기다린다. state가 다른 요청은 받지 않고 계속 기다린다 */
  private wait(server: Server, state: string, id: string, slot: { cancel?: (e: AppError) => void }): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new AppError('PLUGIN-0018', { plugin: id, ms: this.d.loginMs ?? LOGIN_MS })), this.d.loginMs ?? LOGIN_MS)
      slot.cancel = (e) => {
        clearTimeout(timer)
        reject(e)
      }
      server.on('request', (req, res) => {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1')
        const send = (status: number, html: string) => {
          res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" })
          res.end(html)
        }
        if (u.pathname !== '/callback' || u.searchParams.get('state') !== state) return send(400, PAGE(t('Invalid request'), t('This address is only used to sign in to Krillspace.')))
        clearTimeout(timer)
        const error = u.searchParams.get('error')
        const code = u.searchParams.get('code')
        if (error || !code) {
          send(200, PAGE(t('Sign-in failed'), t('Close this window and return to Krillspace.')))
          return reject(new AppError('PLUGIN-0019', { plugin: id, peerText: (error ?? 'no code').slice(0, 80) }))
        }
        send(200, PAGE(t('Signed in'), t('Close this window and return to Krillspace.')))
        resolve(code)
      })
    })
  }

  private checkName(name: string): string {
    if (!OAUTH_NAME.test(name)) throw new AppError('CORE-0002', { field: 'name' })
    return name
  }
}

function sysCode(e: unknown): string | undefined {
  const c = (e as { cause?: { code?: unknown } })?.cause?.code ?? (e as { code?: unknown })?.code
  return typeof c === 'string' ? c.slice(0, 40) : undefined
}

/** 로그에 넣어도 되는 맥락 값만 */
function pick(ctx: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of ['status', 'reason', 'sysCode', 'ms', 'use']) if (ctx[k] !== undefined) out[k] = ctx[k]
  return out
}
