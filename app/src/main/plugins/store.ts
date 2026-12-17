// 플러그인마다의 저장소. 코드 플러그인이 설정(예: OAuth 클라이언트 ID)을 남기는 곳과, 앱이 플러그인 대신 받아 둔 로그인 토큰을 두는 곳.
// 파일 하나(앱 데이터 폴더의 plugin-data/<ID>.json)에 통째로 OS 키 저장소(safeStorage)로 잠가 둔다.
// 플러그인은 자기 값(user)만 읽고 쓴다. 로그인 토큰(oauth)과 사용자가 넣은 OAuth 클라이언트(clients)는 앱만 읽는다(플러그인에는 access token만 준다. oauth.ts).

import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { AppError } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'
import { writeFileAtomic } from '../core/store'

export interface Secrets {
  available(): boolean
  encrypt(text: string): string
  decrypt(b64: string): string
}

/** 플러그인 하나가 쓰는 저장 공간(JSON 글자 수) */
export const MAX_STORE = 1024 * 1024
export const STORE_KEY = /^[A-Za-z0-9._:-]{1,80}$/

export interface OAuthRecord {
  authorizeUrl: string
  tokenUrl: string
  clientId: string
  clientSecret?: string
  scopes: string[]
  access: string
  refresh?: string
  expiresAt: number
  scope?: string
}

/** 사용자가 넣은 OAuth 클라이언트(플러그인에 담겨 온 것 대신 쓴다) */
export interface OAuthClient {
  clientId: string
  clientSecret?: string
}

/** 사용자가 넣은 API 키(설명서의 keys). 앱만 읽는다 */
export interface ApiKey {
  token: string
  user?: string
}

interface Data {
  user: Record<string, unknown>
  oauth: Record<string, OAuthRecord>
  /** 이름마다 사용자가 넣은 API 키. 앱만 읽는다(플러그인에 돌려주지 않는다) */
  keys: Record<string, ApiKey>
  /** 로그인 이름마다 사용자가 넣은 클라이언트. 앱만 읽는다(플러그인에 돌려주지 않는다) */
  clients: Record<string, OAuthClient>
  /** 업무마다 사용자가 넣은 변수 값(설명서의 vars, spec 8): 업무 ID → 이름 → 값. 앱만 읽고, 비밀이 아닌 것만 플러그인에 준다 */
  vars: Record<string, Record<string, string>>
}

const fileSchema = z.object({ v: z.literal(1), data: z.string() })

export class PluginStore {
  private readonly cache = new Map<string, Data>()

  constructor(
    private readonly dir: string,
    private readonly secrets: Secrets,
    private readonly log: ModuleLogger,
  ) {}

  get(id: string, key: string): unknown {
    return this.load(id).user[key] ?? null
  }

  keys(id: string): string[] {
    return Object.keys(this.load(id).user)
  }

  set(id: string, key: string, value: unknown): void {
    if (!STORE_KEY.test(key)) throw new AppError('CORE-0002', { field: 'key' })
    const d = this.load(id)
    const next = { ...d, user: { ...d.user } }
    if (value === null || value === undefined) delete next.user[key]
    else next.user[key] = value
    this.save(id, next)
  }

  oauth(id: string, name: string): OAuthRecord | undefined {
    return this.load(id).oauth[name]
  }

  setOAuth(id: string, name: string, rec: OAuthRecord | undefined): void {
    const d = this.load(id)
    const next = { ...d, oauth: { ...d.oauth } }
    if (rec) next.oauth[name] = rec
    else delete next.oauth[name]
    this.save(id, next)
  }

  client(id: string, name: string): OAuthClient | undefined {
    return this.load(id).clients[name]
  }

  setClient(id: string, name: string, c: OAuthClient | undefined): void {
    const d = this.load(id)
    const next = { ...d, clients: { ...d.clients } }
    if (c) next.clients[name] = c
    else delete next.clients[name]
    this.save(id, next)
  }

  apiKey(id: string, name: string): ApiKey | undefined {
    return this.load(id).keys[name]
  }

  setApiKey(id: string, name: string, k: ApiKey | undefined): void {
    const d = this.load(id)
    const next = { ...d, keys: { ...d.keys } }
    if (k) next.keys[name] = k
    else delete next.keys[name]
    this.save(id, next)
  }

  /** 그 업무에 넣은 변수 값(없으면 빈 것) */
  vars(id: string, project: string): Record<string, string> {
    return this.load(id).vars[project] ?? {}
  }

  /** 그 업무의 변수 값을 바꾼다. undefined는 지운다(기본 업무의 값을 따른다) */
  setVars(id: string, project: string, values: Record<string, string | undefined>): void {
    const d = this.load(id)
    const mine = { ...(d.vars[project] ?? {}) }
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined) delete mine[k]
      else mine[k] = v
    }
    const vars = { ...d.vars }
    if (Object.keys(mine).length) vars[project] = mine
    else delete vars[project]
    this.save(id, { ...d, vars })
  }

  /** 플러그인을 지울 때 */
  drop(id: string): void {
    this.cache.delete(id)
    rmSync(this.path(id), { force: true })
  }

  private path(id: string) {
    return join(this.dir, `${id}.json`)
  }

  private load(id: string): Data {
    const hit = this.cache.get(id)
    if (hit) return hit
    let text: string
    try {
      text = readFileSync(this.path(id), 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.log.warn('plugin.store.failed', { code: 'PLUGIN-0024', plugin: id, sysCode: (e as NodeJS.ErrnoException).code })
      const empty: Data = { user: {}, oauth: {}, clients: {}, keys: {}, vars: {} }
      this.cache.set(id, empty)
      return empty
    }
    let data: Data
    try {
      const f = fileSchema.parse(JSON.parse(text))
      const parsed = JSON.parse(this.secrets.decrypt(f.data)) as Partial<Data>
      data = { user: parsed.user ?? {}, oauth: parsed.oauth ?? {}, clients: parsed.clients ?? {}, keys: parsed.keys ?? {}, vars: parsed.vars ?? {} }
    } catch (e) {
      // 다른 기기에서 복사해 온 파일이거나 OS 키가 바뀜. 값은 되살릴 수 없다
      this.log.warn('plugin.store.failed', { code: 'PLUGIN-0024', plugin: id })
      throw new AppError('PLUGIN-0024', { plugin: id }, e)
    }
    this.cache.set(id, data)
    return data
  }

  private save(id: string, data: Data): void {
    const json = JSON.stringify(data)
    if (json.length > MAX_STORE) throw new AppError('PLUGIN-0023', { plugin: id, bytes: json.length, max: MAX_STORE })
    if (!this.secrets.available()) throw new AppError('PLUGIN-0029', { plugin: id })
    mkdirSync(this.dir, { recursive: true })
    writeFileAtomic(this.path(id), JSON.stringify({ v: 1, data: this.secrets.encrypt(json) }))
    this.cache.set(id, data)
  }
}
