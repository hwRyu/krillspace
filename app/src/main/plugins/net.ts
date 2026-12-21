// 코드 플러그인의 바깥 요청을 메인이 대신 보낸다(krillspace.http). 허락한 net: 출처의 https 주소에만.
// 플러그인의 숨은 창에서 직접 fetch하면 서비스의 CORS 정책에 따라 막히므로 이 길을 쓴다. 쿠키는 보내지도 받지도 않는다.
// 로그에는 플러그인 ID, 상태 번호, 크기, 코드만 남긴다(주소, 헤더, 본문은 남기지 않음).

import { z } from 'zod'
import { AppError } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'
import { netOrigins } from './manifest'

export const HTTP_MS = 30_000
/** 응답 한도(바이트). 기본 플러그인이 큰 문서(예: Confluence 페이지 5 MB)를 통째로 받을 만큼 */
export const MAX_RESPONSE = 16 * 1024 * 1024
/** 요청 본문 한도(글자). 5 MB 본문을 JSON으로 감싼 것이 들어가게 */
export const MAX_REQUEST = 12 * 1024 * 1024
/** 플러그인이 넣지 못하는 헤더 */
const BLOCKED = new Set(['host', 'cookie', 'cookie2', 'origin', 'referer', 'content-length', 'connection', 'transfer-encoding', 'proxy-authorization'])
/** 플러그인에 돌려주는 응답 헤더 */
const PASS = ['content-type', 'etag', 'location', 'retry-after', 'link']

export const httpRequest = z.object({
  url: z.string().min(1).max(8000),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
  headers: z.record(z.string().regex(/^[A-Za-z0-9-]{1,80}$/), z.string().max(8000)).default({}),
  body: z.string().max(MAX_REQUEST).optional(),
})

export interface HttpReply {
  status: number
  headers: Record<string, string>
  body: string
}

/** https이고 허락한 출처인가. allowLoopback은 시험에서만(http://127.0.0.1) */
export function allowUrl(url: string, granted: readonly string[], allowLoopback = false): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.username || u.password) return false
  if (u.protocol === 'https:') return netOrigins(granted).some((o) => originAllowed(o, u))
  return allowLoopback && u.protocol === 'http:' && u.hostname === '127.0.0.1' && netOrigins(granted.map((g) => g.replace(/^net:http:/, 'net:https:'))).includes(u.origin.replace(/^http:/, 'https:'))
}

/**
 * 허락한 출처 하나가 이 주소를 덮는가. https://*.example.com 이면 그 아래 한 단계(https://회사.example.com)만, 포트까지 같아야 한다
 */
export function originAllowed(granted: string, u: URL): boolean {
  if (granted === u.origin) return true
  if (!granted.startsWith('https://*.') || u.protocol !== 'https:') return false
  const rest = granted.slice('https://*.'.length)
  if (!u.host.endsWith(`.${rest}`)) return false
  const label = u.host.slice(0, -rest.length - 1)
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)
}

export class PluginNet {
  constructor(
    private readonly d: { log: ModuleLogger; fetch?: typeof fetch; allowLoopback?: boolean; timeoutMs?: number },
  ) {}

  async request(p: { id: string; granted: readonly string[] }, input: unknown): Promise<HttpReply> {
    const r = httpRequest.safeParse(input)
    if (!r.success) throw new AppError('CORE-0002', { field: 'http', issues: r.error.issues.length })
    const req = r.data
    if (!allowUrl(req.url, p.granted, this.d.allowLoopback)) {
      this.d.log.warn('plugin.http.failed', { code: 'PLUGIN-0016', plugin: p.id })
      throw new AppError('PLUGIN-0016', { plugin: p.id, use: 'http' })
    }
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(req.headers)) if (!BLOCKED.has(k.toLowerCase())) headers[k] = v
    let res: Response
    try {
      res = await (this.d.fetch ?? fetch)(req.url, {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'DELETE' ? undefined : req.body,
        // 다른 출처로 가는 넘겨주기를 따라가지 않는다. 플러그인이 location을 보고 다시 청한다(그때 다시 확인)
        redirect: 'manual',
        credentials: 'omit',
        signal: AbortSignal.timeout(this.d.timeoutMs ?? HTTP_MS),
      })
    } catch (e) {
      const sysCode = (e as { cause?: { code?: unknown } })?.cause?.code ?? (e as { name?: unknown })?.name
      this.d.log.warn('plugin.http.failed', { code: 'PLUGIN-0027', plugin: p.id, sysCode: typeof sysCode === 'string' ? sysCode.slice(0, 40) : undefined })
      throw new AppError('PLUGIN-0027', { plugin: p.id, sysCode }, e)
    }
    const body = await readCapped(res, MAX_RESPONSE).catch((e: unknown) => {
      const err = e instanceof AppError ? e : new AppError('PLUGIN-0027', { plugin: p.id, reason: 'body' }, e)
      this.d.log.warn('plugin.http.failed', { code: err.code, plugin: p.id, status: res.status })
      throw err
    })
    const out: Record<string, string> = {}
    for (const h of PASS) {
      const v = res.headers.get(h)
      if (v !== null) out[h] = v.slice(0, 4000)
    }
    this.d.log.debug('plugin.http.done', { plugin: p.id, status: res.status, bytes: body.length })
    return { status: res.status, headers: out, body }
  }
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > max) {
      await reader.cancel()
      throw new AppError('PLUGIN-0028', { bytes: size, max })
    }
    parts.push(value)
  }
  return Buffer.concat(parts).toString('utf8')
}
