// DB 플러그인의 데이터 소스(등록한 데이터베이스) 목록. 앱 데이터 폴더의 db-sources.json.
// 비밀번호·SSH 비밀번호·키의 암호는 OS 키 저장소로 잠근 한 덩어리(secret)로 둔다. 화면과 AI에는 "있는가"만 보인다.
// 체크한 프로시저·함수(procs)는 "스키마.이름"을 소문자로. AI는 이 목록에 있는 것만 부른다(guard.ts). 사용자가 쿼리 칸에서 쓴 글은 이 목록과 상관없다(free.ts).
// 데이터 소스는 폴더(folders, "운영/주문"처럼 /로 나눈 경로)에 넣어 서버 탐색기처럼 묶는다. 빈 폴더도 남긴다.
// 로그에는 ID와 종류, 개수만 남긴다(주소·계정 이름은 남기지 않는다).

import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../../shared/codes'
import type { JsonFile } from '../core/store'
import type { ModuleLogger } from '../core/log'

/** influx1: InfluxDB 1.x(InfluxQL, 계정·암호), influx2: InfluxDB 2.x(Flux, 조직은 user, 토큰은 password, database는 기본 버킷) */
export const DB_KINDS = ['mssql', 'mysql', 'postgres', 'influx1', 'influx2'] as const
export type DbKind = (typeof DB_KINDS)[number]
export const DEFAULT_PORT: Record<DbKind, number> = { mssql: 1433, mysql: 3306, postgres: 5432, influx1: 8086, influx2: 8086 }
/** AI에게 보내는 결과의 기본 행 수 */
export const DEFAULT_AI_ROWS = 200
export const MAX_AI_ROWS = 5000
export const DEFAULT_TIMEOUT_SEC = 60
export const MAX_SOURCES = 100
export const MAX_PROCS = 5000
export const MAX_FOLDERS = 200
/** 데이터 소스 하나에 저장할 수 있는 쿼리 수, 쿼리 글의 길이 */
export const MAX_QUERIES = 300
export const MAX_QUERY_SQL = 200_000
export const QUERY_ID = /^[0-9a-f]{8}$/

export const SOURCE_ID = /^[0-9a-f]{12}$/
/** 업무 ID(기본 업무는 default) */
export const PROJECT_KEY = /^(default|[0-9a-f]{12})$/

export interface SshConfig {
  host: string
  port: number
  user: string
  auth: 'password' | 'key'
  /** 개인 키 파일의 경로(키 자체는 저장하지 않는다) */
  keyPath?: string
  /** 처음 연결할 때 본 서버 키의 지문(SHA256, base64). 바뀌면 연결하지 않는다 */
  hostKey?: string
}

export interface StoredSource {
  id: string
  name: string
  kind: DbKind
  host: string
  port: number
  /** MSSQL의 이름 있는 인스턴스(있으면 port 대신 SQL Browser로 찾는다. SSH 터널에서는 쓰지 않는다) */
  instance?: string
  database: string
  user: string
  /** off: 암호화 안 함, require: 암호화하되 인증서는 확인 안 함, verify: 인증서까지 확인 */
  ssl: 'off' | 'require' | 'verify'
  /** 인증서를 확인할 때 믿을 CA(PEM). 없으면 OS가 믿는 것 */
  sslCa?: string
  ssh?: SshConfig
  /** 잠근 비밀 값 덩어리(Secrets) */
  secret?: string
  aiRows: number
  timeoutSec: number
  procs: string[]
  /** 넣어 둔 폴더("운영/주문"). 없으면 맨 위 */
  folder?: string
  createdAt: number
  updatedAt: number
}

export interface Secrets {
  password?: string
  sshPassword?: string
  sshPassphrase?: string
}

export interface DbSourcesFile {
  v: 1
  sources: StoredSource[]
  /** 만든 폴더(빈 폴더도). 경로는 /로 나눈다 */
  folders?: string[]
  /** 업무마다 그 업무의 AI가 쓸 데이터 소스(업무 ID → 데이터 소스 ID들). 없는 업무는 모든 데이터 소스 */
  projects?: Record<string, string[]>
  /** 데이터 소스마다 저장한 쿼리(데이터 소스 ID → 목록). 데이터 소스를 지우면 함께 지운다 */
  queries?: Record<string, SavedQuery[]>
}

/** 저장한 쿼리: 이름과 설명을 붙여 두고 DB 탭·AI·폰에서 불러 쓴다 */
export interface SavedQuery {
  id: string
  name: string
  description: string
  sql: string
  createdAt: number
  updatedAt: number
}

export const savedQueryInput = z.object({
  id: z.string().regex(QUERY_ID).optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\p{Cc}]*$/u),
  description: z.string().trim().max(1000).default(''),
  sql: z.string().min(1).max(MAX_QUERY_SQL).refine((v) => v.trim().length > 0, 'sql'),
})
export type SavedQueryInput = z.input<typeof savedQueryInput>

/** 화면·AI에 보이는 모양(비밀 값은 빼고 있는지만) */
export interface SourceView extends Omit<StoredSource, 'secret' | 'sslCa'> {
  hasPassword: boolean
  hasSshPassword: boolean
  hasSshPassphrase: boolean
  hasSslCa: boolean
}

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\p{Cc}]*$/u)
const host = text(255).min(1)
/** 폴더 경로: 마디마다 1~60자, /로 나누고 4단까지 */
export const folderPath = z
  .string()
  .trim()
  .max(250)
  .transform((v) => v.split('/').map((x) => x.trim()).filter(Boolean).join('/'))
  .refine((v) => v.split('/').length <= 4 && v.split('/').every((x) => x.length <= 60 && !/\p{Cc}/u.test(x)), 'folder')
const port = z.number().int().min(1).max(65535)

/** 저장 양식. 비밀 값은 undefined면 그대로 두고, ''면 지운다 */
export const sourceInput = z.object({
  id: z.string().regex(SOURCE_ID).optional(),
  name: text(60).min(1),
  kind: z.enum(DB_KINDS),
  host,
  port: port.optional(),
  instance: text(64).optional(),
  database: text(128).default(''),
  user: text(128).default(''),
  password: z.string().max(1024).optional(),
  ssl: z.enum(['off', 'require', 'verify']).default('require'),
  sslCa: z.string().max(65536).optional(),
  ssh: z
    .object({
      host,
      port: port.default(22),
      user: text(128).min(1),
      auth: z.enum(['password', 'key']),
      keyPath: text(1024).optional(),
      password: z.string().max(1024).optional(),
      passphrase: z.string().max(1024).optional(),
    })
    .nullable()
    .optional(),
  aiRows: z.number().int().min(1).max(MAX_AI_ROWS).optional(),
  timeoutSec: z.number().int().min(1).max(3600).optional(),
  folder: folderPath.optional(),
})
export type SourceInput = z.input<typeof sourceInput>

export interface SourcesDeps {
  file: JsonFile<DbSourcesFile>
  secrets: { available(): boolean; encrypt(text: string): string; decrypt(b64: string): string }
  log: ModuleLogger
  now?: () => number
  /** 소스가 바뀌거나 지워졌을 때(열린 연결을 닫는다) */
  changed?: (id: string) => void
}

export class DbSources {
  private cache?: DbSourcesFile

  constructor(private readonly d: SourcesDeps) {}

  private read(): DbSourcesFile {
    if (!this.cache) {
      const f = this.d.file.read()
      const list = Array.isArray(f?.sources) ? f.sources.filter((s) => s && SOURCE_ID.test(s.id) && (DB_KINDS as readonly string[]).includes(s.kind)) : []
      const folders = Array.isArray(f?.folders) ? f.folders.filter((x) => typeof x === 'string' && x.trim()).slice(0, MAX_FOLDERS) : []
      const projects: Record<string, string[]> = {}
      if (f?.projects && typeof f.projects === 'object')
        for (const [k, v] of Object.entries(f.projects).slice(0, 500)) if (PROJECT_KEY.test(k) && Array.isArray(v)) projects[k] = v.filter((x) => typeof x === 'string' && SOURCE_ID.test(x)).slice(0, MAX_SOURCES)
      const queries: Record<string, SavedQuery[]> = {}
      if (f?.queries && typeof f.queries === 'object')
        for (const [k, v] of Object.entries(f.queries).slice(0, MAX_SOURCES * 2))
          if (SOURCE_ID.test(k) && Array.isArray(v))
            queries[k] = v
              .filter((q) => q && typeof q.id === 'string' && QUERY_ID.test(q.id) && typeof q.name === 'string' && typeof q.sql === 'string')
              .slice(0, MAX_QUERIES)
              .map((q) => ({ id: q.id, name: q.name.slice(0, 80), description: typeof q.description === 'string' ? q.description.slice(0, 1000) : '', sql: q.sql.slice(0, MAX_QUERY_SQL), createdAt: Number(q.createdAt) || 0, updatedAt: Number(q.updatedAt) || 0 }))
      this.cache = { v: 1, sources: list.map(normalize), folders, projects, queries }
    }
    return this.cache
  }

  private write(f: DbSourcesFile): void {
    this.d.file.write(f)
    this.cache = f
  }

  /** 만든 폴더와 데이터 소스가 들어 있는 폴더(위 폴더까지) */
  folders(): string[] {
    const f = this.read()
    const all = new Set<string>()
    for (const p of [...(f.folders ?? []), ...f.sources.map((s) => s.folder ?? '')]) {
      const parts = p.split('/').filter(Boolean)
      for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join('/'))
    }
    return [...all].sort((a, b) => a.localeCompare(b))
  }

  /** 폴더 만들기·이름 바꾸기·지우기. 이름을 바꾸면 안의 폴더와 데이터 소스도 따라간다. 지우면 안의 데이터 소스는 위 폴더로 */
  folderOp(op: { kind: 'add'; path: string } | { kind: 'rename'; from: string; to: string } | { kind: 'remove'; path: string }): string[] {
    const f = this.read()
    const now = (this.d.now ?? Date.now)()
    const under = (p: string, root: string) => p === root || p.startsWith(root + '/')
    let folders = this.folders()
    let sources = f.sources
    if (op.kind === 'add') {
      if (!folders.includes(op.path) && folders.length >= MAX_FOLDERS) throw new AppError('DB-0012', { reason: 'count', count: folders.length })
      folders.push(op.path)
    } else if (op.kind === 'rename') {
      if (under(op.to, op.from) && op.to !== op.from) throw new AppError('DB-0012', { reason: 'inside' })
      const move = (p: string) => (under(p, op.from) ? op.to + p.slice(op.from.length) : p)
      folders = folders.map(move)
      sources = sources.map((s) => (s.folder && under(s.folder, op.from) ? { ...s, folder: move(s.folder), updatedAt: now } : s))
    } else {
      const parent = op.path.includes('/') ? op.path.slice(0, op.path.lastIndexOf('/')) : ''
      folders = folders.filter((p) => !under(p, op.path))
      sources = sources.map((s) => (s.folder && under(s.folder, op.path) ? { ...s, ...(parent ? { folder: parent } : { folder: undefined }), updatedAt: now } : s))
    }
    this.write({ ...f, sources, folders: [...new Set(folders)].sort() })
    this.d.log.info('db.folder.saved', { op: op.kind, folders: folders.length })
    return this.folders()
  }

  /** 데이터 소스를 다른 폴더로('' 이면 맨 위) */
  moveTo(id: string, folder: string): SourceView {
    const f = this.read()
    const s = f.sources.find((x) => x.id === id)
    if (!s) throw new AppError('DB-0001', { source: id })
    const next: StoredSource = { ...s, ...(folder ? { folder } : { folder: undefined }), updatedAt: (this.d.now ?? Date.now)() }
    this.write({ ...f, sources: f.sources.map((x) => (x.id === id ? next : x)) })
    this.d.log.info('db.source.moved', { source: id })
    return this.view(next)
  }

  /** 그 업무의 AI가 쓸 데이터 소스. undefined면 고르지 않음(모든 데이터 소스) */
  projectSources(project: string): string[] | undefined {
    const f = this.read()
    const list = f.projects?.[project]
    return list ? list.filter((id) => f.sources.some((s) => s.id === id)) : undefined
  }

  /** 그 업무가 쓸 데이터 소스를 고른다. null이면 고르지 않음으로(모든 데이터 소스) */
  setProjectSources(project: string, ids: string[] | null): string[] | undefined {
    const f = this.read()
    const projects = { ...(f.projects ?? {}) }
    if (ids === null) delete projects[project]
    else projects[project] = [...new Set(ids)].filter((id) => f.sources.some((s) => s.id === id))
    this.write({ ...f, projects })
    this.d.log.info('db.project.saved', { project: project.slice(0, 12), count: ids === null ? -1 : projects[project]!.length })
    return this.projectSources(project)
  }

  list(): SourceView[] {
    return this.read().sources.map((s) => this.view(s))
  }

  /** 연결에 쓰는 원래 값(메인 안에서만) */
  get(id: string): StoredSource {
    const s = this.read().sources.find((x) => x.id === id)
    if (!s) throw new AppError('DB-0001', { source: id.slice(0, 12) })
    return s
  }

  view(s: StoredSource): SourceView {
    const sec = this.secretsOf(s, true)
    const { secret: _s, sslCa, ...rest } = s
    void _s
    return { ...rest, hasPassword: !!sec.password, hasSshPassword: !!sec.sshPassword, hasSshPassphrase: !!sec.sshPassphrase, hasSslCa: !!sslCa }
  }

  /** 잠근 비밀 값을 푼다. quiet면 풀지 못해도 빈 값 */
  secretsOf(s: StoredSource, quiet = false): Secrets {
    if (!s.secret) return {}
    try {
      return JSON.parse(this.d.secrets.decrypt(s.secret)) as Secrets
    } catch (e) {
      if (quiet) return {}
      throw new AppError('DB-0002', { source: s.id }, e)
    }
  }

  save(input: SourceInput): SourceView {
    const a = sourceInput.parse(input)
    const f = this.read()
    const now = (this.d.now ?? Date.now)()
    const old = a.id ? f.sources.find((s) => s.id === a.id) : undefined
    if (a.id && !old) throw new AppError('DB-0001', { source: a.id })
    if (!old && f.sources.length >= MAX_SOURCES) throw new AppError('DB-0003', { count: f.sources.length })
    const prev = old ? this.secretsOf(old, true) : {}
    const sec: Secrets = { ...prev }
    const put = (k: keyof Secrets, v: string | undefined) => {
      if (v === undefined) return
      if (v === '') delete sec[k]
      else sec[k] = v
    }
    put('password', a.password)
    if (a.ssh === null) {
      delete sec.sshPassword
      delete sec.sshPassphrase
    } else if (a.ssh) {
      put('sshPassword', a.ssh.password)
      put('sshPassphrase', a.ssh.passphrase)
      if (a.ssh.auth === 'key') delete sec.sshPassword
      else delete sec.sshPassphrase
    }
    let secret: string | undefined
    if (Object.keys(sec).length) {
      if (!this.d.secrets.available()) throw new AppError('DB-0004', {})
      secret = this.d.secrets.encrypt(JSON.stringify(sec))
    }
    const sshOld = old?.ssh
    const ssh: SshConfig | undefined =
      a.ssh === null || a.ssh === undefined
        ? a.ssh === null
          ? undefined
          : sshOld
        : {
            host: a.ssh.host,
            port: a.ssh.port,
            user: a.ssh.user,
            auth: a.ssh.auth,
            ...(a.ssh.auth === 'key' && a.ssh.keyPath ? { keyPath: a.ssh.keyPath } : {}),
            // 서버가 바뀌면 기억한 서버 키도 버린다
            ...(sshOld?.hostKey && sshOld.host === a.ssh.host && sshOld.port === a.ssh.port ? { hostKey: sshOld.hostKey } : {}),
          }
    const s: StoredSource = {
      id: old?.id ?? randomBytes(6).toString('hex'),
      name: a.name,
      kind: a.kind,
      host: a.host,
      port: a.port ?? DEFAULT_PORT[a.kind],
      ...(a.kind === 'mssql' && a.instance ? { instance: a.instance } : {}),
      database: a.database,
      user: a.user,
      ssl: a.ssl,
      ...(a.sslCa === undefined ? (old?.sslCa ? { sslCa: old.sslCa } : {}) : a.sslCa.trim() ? { sslCa: a.sslCa } : {}),
      ...(ssh ? { ssh } : {}),
      ...(secret ? { secret } : {}),
      aiRows: a.aiRows ?? old?.aiRows ?? DEFAULT_AI_ROWS,
      timeoutSec: a.timeoutSec ?? old?.timeoutSec ?? DEFAULT_TIMEOUT_SEC,
      // 다른 DB를 가리키게 바뀌면 체크한 프로시저를 비운다(같은 이름이 다른 일을 할 수 있다)
      procs: old && old.kind === a.kind && old.host === a.host && old.port === (a.port ?? DEFAULT_PORT[a.kind]) && old.database === a.database ? old.procs : [],
      ...(a.folder !== undefined ? (a.folder ? { folder: a.folder } : {}) : old?.folder ? { folder: old.folder } : {}),
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
    }
    const sources = old ? f.sources.map((x) => (x.id === s.id ? s : x)) : [...f.sources, s]
    this.write({ ...f, sources })
    this.d.log.info('db.source.saved', { source: s.id, kind: s.kind, ssh: !!s.ssh, ssl: s.ssl, created: !old })
    this.d.changed?.(s.id)
    return this.view(s)
  }

  remove(id: string): void {
    const f = this.read()
    if (!f.sources.some((s) => s.id === id)) throw new AppError('DB-0001', { source: id })
    const { [id]: _gone, ...queries } = f.queries ?? {}
    void _gone
    this.write({ ...f, sources: f.sources.filter((s) => s.id !== id), queries })
    this.d.log.info('db.source.removed', { source: id })
    this.d.changed?.(id)
  }

  /** 체크한 프로시저를 바꾼다(스키마.이름, 소문자로 맞춘다) */
  setProcs(id: string, procs: string[]): string[] {
    const f = this.read()
    const s = f.sources.find((x) => x.id === id)
    if (!s) throw new AppError('DB-0001', { source: id })
    const list = [...new Set(procs.map((p) => p.trim().toLowerCase()).filter((p) => /^[^.\s][^\p{Cc}]{0,256}\.[^\p{Cc}]{1,256}$/u.test(p)))].sort().slice(0, MAX_PROCS)
    this.write({ ...f, sources: f.sources.map((x) => (x.id === id ? { ...x, procs: list, updatedAt: (this.d.now ?? Date.now)() } : x)) })
    this.d.log.info('db.procs.saved', { source: id, count: list.length })
    return list
  }

  /** 그 데이터 소스에 저장한 쿼리(이름 차례) */
  queries(id: string): SavedQuery[] {
    this.get(id)
    return [...(this.read().queries?.[id] ?? [])].sort((a, b) => a.name.localeCompare(b.name))
  }

  query(id: string, queryId: string): SavedQuery {
    const q = this.read().queries?.[this.get(id).id]?.find((x) => x.id === queryId)
    if (!q) throw new AppError('DB-0014', { source: id, query: queryId.slice(0, 8) })
    return q
  }

  /** 쿼리를 저장한다. id가 있으면 그것을 고치고, 없으면 새로 */
  saveQuery(id: string, input: SavedQueryInput): SavedQuery {
    const a = savedQueryInput.parse(input)
    this.get(id)
    const f = this.read()
    const list = f.queries?.[id] ?? []
    const now = (this.d.now ?? Date.now)()
    const old = a.id ? list.find((x) => x.id === a.id) : undefined
    if (a.id && !old) throw new AppError('DB-0014', { source: id, query: a.id })
    if (!old && list.length >= MAX_QUERIES) throw new AppError('DB-0015', { source: id, count: list.length })
    let qid = old?.id ?? randomBytes(4).toString('hex')
    while (!old && list.some((x) => x.id === qid)) qid = randomBytes(4).toString('hex')
    const q: SavedQuery = { id: qid, name: a.name, description: a.description, sql: a.sql, createdAt: old?.createdAt ?? now, updatedAt: now }
    this.write({ ...f, queries: { ...(f.queries ?? {}), [id]: old ? list.map((x) => (x.id === q.id ? q : x)) : [...list, q] } })
    this.d.log.info('db.savedQuery.saved', { source: id, query: q.id, created: !old, count: old ? list.length : list.length + 1 })
    return q
  }

  removeQuery(id: string, queryId: string): void {
    this.query(id, queryId)
    const f = this.read()
    this.write({ ...f, queries: { ...(f.queries ?? {}), [id]: (f.queries?.[id] ?? []).filter((x) => x.id !== queryId) } })
    this.d.log.info('db.savedQuery.removed', { source: id, query: queryId })
  }

  /** 처음 본 SSH 서버 키를 기억한다 */
  rememberHostKey(id: string, hostKey: string): void {
    const f = this.read()
    const s = f.sources.find((x) => x.id === id)
    if (!s?.ssh || s.ssh.hostKey) return
    this.write({ ...f, sources: f.sources.map((x) => (x.id === id && x.ssh ? { ...x, ssh: { ...x.ssh, hostKey } } : x)) })
    this.d.log.info('db.ssh.hostKey', { source: id })
  }
}

/** 손으로 고친 파일도 쓸 수 있게 빠진 값을 채운다 */
function normalize(s: StoredSource): StoredSource {
  return {
    ...s,
    name: typeof s.name === 'string' ? s.name.slice(0, 60) : s.id,
    host: typeof s.host === 'string' ? s.host : '',
    port: Number.isInteger(s.port) && s.port > 0 && s.port < 65536 ? s.port : DEFAULT_PORT[s.kind],
    database: typeof s.database === 'string' ? s.database : '',
    user: typeof s.user === 'string' ? s.user : '',
    ssl: s.ssl === 'off' || s.ssl === 'verify' ? s.ssl : 'require',
    aiRows: Number.isInteger(s.aiRows) && s.aiRows > 0 ? Math.min(s.aiRows, MAX_AI_ROWS) : DEFAULT_AI_ROWS,
    timeoutSec: Number.isInteger(s.timeoutSec) && s.timeoutSec > 0 ? Math.min(s.timeoutSec, 3600) : DEFAULT_TIMEOUT_SEC,
    procs: Array.isArray(s.procs) ? s.procs.filter((p) => typeof p === 'string').slice(0, MAX_PROCS) : [],
    ...(typeof s.folder === 'string' && s.folder.trim() ? { folder: s.folder.slice(0, 250) } : { folder: undefined }),
    createdAt: Number(s.createdAt) || 0,
    updatedAt: Number(s.updatedAt) || 0,
  }
}

/** 체크한 프로시저인가. parts는 SQL에 적힌 이름 마디들. 스키마 없이 적었으면 기본 스키마(MSSQL)나 그 DB(MySQL)로 본다. PostgreSQL은 스키마를 꼭 적어야 한다 */
export function procAllowed(s: Pick<StoredSource, 'kind' | 'database' | 'procs'>, defaultSchema: string, parts: string[]): boolean {
  const allowed = new Set(s.procs)
  const lc = parts.map((p) => p.toLowerCase())
  let schema: string | undefined
  let name: string | undefined
  if (lc.length === 1) {
    if (s.kind === 'postgres') return false
    schema = s.kind === 'mysql' ? s.database.toLowerCase() : defaultSchema.toLowerCase()
    name = lc[0]
  } else if (lc.length === 2) {
    ;[schema, name] = lc
  } else if (lc.length === 3 && s.kind !== 'mysql') {
    // 데이터베이스.스키마.이름: 연결한 데이터베이스일 때만
    if (lc[0] !== s.database.toLowerCase()) return false
    ;[, schema, name] = lc
    // MSSQL의 db..proc(스키마를 비움)
    if (!schema) schema = defaultSchema.toLowerCase()
  } else return false
  if (!schema || !name) return false
  return allowed.has(`${schema}.${name}`)
}
