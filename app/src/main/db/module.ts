// DB 플러그인의 명령. 화면은 기본 제공 플러그인 db(plugins-src/db)이고, 연결과 실행은 여기(앱 본체)에서 한다.
// - AI 도구가 되는 것: db.sources, db.objects, db.columns, db.definition, db.search, db.query(조회만), db.callProcedure(매번 승인),
//   db.savedQueries, db.runSavedQuery(조회만), db.saveQuery(승인)
// - 저장한 쿼리: 데이터 소스마다 이름·설명을 붙여 둔 SQL. DB 탭에서 열고, AI와 폰은 조회로만 실행한다
// - 화면(과 db 플러그인)만: 데이터 소스 저장·지우기·연결 시험·데이터베이스 목록, 폴더, 프로시저 체크, 멈추기, 세션 닫기
// AI에게 가는 결과 행은 데이터 소스의 aiRows(기본 200)까지. 화면은 UI_ROWS(1000)까지.
// 로그에는 소스 ID, 문장 수, 행 수, 걸린 시간, 막힌 까닭만 남긴다(SQL 글과 값, 서버의 오류 글은 남기지 않는다).

import { z } from 'zod'
import { AppError } from '../../shared/codes'
import type { CommandContext, CommandRegistry } from '../core/commands'
import type { ModuleLogger } from '../core/log'
import { connect, openTunnel, toServerError, type Conn, type ResultSet } from './drivers'
import { columnsSql, databasesSql, definitionSql, ident, OBJECT_TYPES, objectsSql, parseColumns, parseDatabases, parseDefinition, parseObjects, parseSearch, parseWritable, searchSql, writableSql, type DbObject } from './meta'
import { UI_ROWS, type DbSessions, type RunResult } from './session'
import { folderPath, PROJECT_KEY, QUERY_ID, SOURCE_ID, savedQueryInput, sourceInput, DEFAULT_PORT, type DbSources, type StoredSource } from './sources'
import { influxColumns, influxDatabasesQuery, influxDefinition, influxObjects, influxWritable, isInflux, parseInfluxDatabases, type InfluxRun } from './influx'

export const DB_PLUGIN = 'db'

/** 연결 하나로 앱이 정한 질의를 차례로(InfluxDB의 연결 시험·목록) */
const runOn =
  (conn: Conn): InfluxRun =>
  async (qs, maxRows = 2000) => {
    const out: ResultSet[][] = []
    for (const q of qs) out.push(await conn.exec(q, { maxRows }))
    return out
  }
const OBJECTS_TTL = 5 * 60_000
const SEARCH_LIMIT = 300

const source = z.string().regex(SOURCE_ID)
const objName = z.string().min(1).max(256)
/** 화면의 편집기 탭마다 세션 하나 */
const uiSession = z
  .string()
  .regex(/^[a-z0-9]{1,16}$/)
  .default('main')

export interface DbModuleDeps {
  sources: DbSources
  sessions: DbSessions
  log: ModuleLogger
  now?: () => number
  /** AI가 부른 명령: 그 실행이 쓸 수 있는 데이터 소스 하나(DB 화면 옆 AI 칸에서 시작한 실행). 없으면 모든 데이터 소스 */
  scopeOf?(term: string): string | undefined
  /** AI가 부른 명령: 그 터미널(작업 탭 실행)의 업무 ID. 업무가 고른 데이터 소스만 쓴다 */
  projectOf?(term: string): string | undefined
}

/** "스키마.이름"(따옴표가 있어도 된다)을 나눈다 */
export function procName(s: string): { schema: string; name: string } | undefined {
  const m = /^\s*(?:\[([^\]]+)\]|"([^"]+)"|`([^`]+)`|([^.\s"`[\]]+))\.(?:\[([^\]]+)\]|"([^"]+)"|`([^`]+)`|([^.\s"`[\]]+))\s*$/.exec(s)
  if (!m) return undefined
  return { schema: (m[1] ?? m[2] ?? m[3] ?? m[4])!, name: (m[5] ?? m[6] ?? m[7] ?? m[8])! }
}

/** 다른 플러그인이 부른 것인가(기본 제공 DB 플러그인의 화면이 아닌 플러그인). AI와 같게 막는다 */
export function byPlugin(ctx: CommandContext): boolean {
  return ctx.source === 'plugin' && !(ctx.builtin === true && ctx.plugin === DB_PLUGIN)
}

/** 그 맥락의 세션 이름: 화면은 ui:<탭>, AI는 ai:<터미널 세션>, 다른 플러그인은 plugin:<ID>(플러그인마다 따로), 폰은 mobile */
function sessionOf(ctx: CommandContext, tab?: string): string {
  if (ctx.source === 'ai') return `ai:${(ctx.term ?? 'x').slice(0, 64)}`
  if (ctx.source === 'mobile') return 'mobile'
  if (byPlugin(ctx)) return `plugin:${(ctx.plugin ?? 'x').slice(0, 32)}`
  return `ui:${tab ?? 'main'}`
}

/** 연결 오류에 든 서버의 글(주소·포트·계정 이름)은 AI와 다른 플러그인에게 주지 않는다. 코드와 데이터 소스만 남긴다 */
export function hideServerText(e: unknown, ctx: CommandContext): unknown {
  if (!(e instanceof AppError) || !(ctx.source === 'ai' || byPlugin(ctx))) return e
  if (e.code !== 'DB-0005' && e.code !== 'DB-0006' && e.code !== 'DB-0008') return e
  if (e.context.detail === undefined) return e
  const { detail: _detail, ...rest } = e.context
  return new AppError(e.code, rest)
}

export function registerDb(d: DbModuleDeps, registry: CommandRegistry): { objects(id: string, refresh?: boolean): Promise<DbObject[]> } {
  // 모든 DB 명령이 오류를 내보내기 전에 부른 쪽을 보고 서버의 글을 뺀다
  const commands = {
    register: ((def) =>
      registry.register({
        ...def,
        run: async (a, ctx) => {
          try {
            return await def.run(a, ctx)
          } catch (e) {
            throw hideServerText(e, ctx)
          }
        },
      })) as CommandRegistry['register'],
  }
  const cache = new Map<string, { at: number; list: DbObject[] }>()
  const now = () => (d.now ?? Date.now)()
  const meta = async (src: StoredSource, sqls: string[], maxRows?: number): Promise<ResultSet[][]> => {
    try {
      return await d.sessions.meta(src.id, sqls, maxRows)
    } catch (e) {
      if (e instanceof AppError) throw e
      d.log.warn('db.failed', { code: 'DB-0008', source: src.id, kind: src.kind, dbCode: toServerError(e).dbCode?.slice(0, 40) })
      throw new AppError('DB-0008', { source: src.id, detail: toServerError(e).message.slice(0, 500) })
    }
  }
  // MySQL: 서버에서 이 계정이 볼 수 있는 데이터베이스 가운데 이 데이터 소스의 것이 아닌 것(AI는 그곳을 가리킬 수 없다)
  const dbCache = new Map<string, { at: number; set: ReadonlySet<string> }>()
  const otherDatabases = async (src: StoredSource): Promise<ReadonlySet<string>> => {
    const c = dbCache.get(src.id)
    if (c && now() - c.at < OBJECTS_TTL) return c.set
    const names = parseDatabases('mysql', (await meta(src, ['SELECT schema_name FROM information_schema.schemata'], 5000))[0] ?? [])
    const set = new Set([...names.map((n) => n.toLowerCase()), 'mysql', 'sys', 'performance_schema'])
    set.delete(src.database.toLowerCase())
    set.delete('information_schema')
    dbCache.set(src.id, { at: now(), set })
    return set
  }
  const objects = async (id: string, refresh = false): Promise<DbObject[]> => {
    const src = d.sources.get(id)
    const c = cache.get(id)
    if (c && !refresh && now() - c.at < OBJECTS_TTL) return c.list
    const kind = src.kind
    const list = isInflux(kind) ? await influxObjects(kind, src.database, (qs, mr) => meta(src, qs, mr)) : parseObjects(await meta(src, objectsSql(kind, src.database)))
    cache.set(id, { at: now(), list })
    return list
  }
  const logRun = (src: StoredSource, who: string, r: RunResult) =>
    d.log.info(r.error?.blocked ? 'db.blocked' : 'db.query', {
      source: src.id,
      who,
      statements: r.count,
      done: r.done,
      sets: r.sets.length,
      rows: r.sets.reduce((n, s) => n + s.total, 0),
      ms: r.ms,
      ...(r.error?.blocked ? { reason: r.error.blocked.reason } : {}),
      ...(r.error && !r.error.blocked ? { failed: true, ...(r.error.timeout ? { timeout: true } : {}), ...(r.error.dbCode ? { dbCode: r.error.dbCode.slice(0, 40) } : {}) } : {}),
    })
  const base = { module: 'db', allowPlugin: DB_PLUGIN } as const
  /** 로그의 who: 화면, AI, 다른 플러그인(ID는 남기지 않고 종류만) */
  const whoOf = (ctx: CommandContext) => (ctx.source === 'ai' ? 'ai' : byPlugin(ctx) ? 'plugin' : ctx.source === 'mobile' ? 'mobile' : 'ui')
  /** AI 실행이 묶인 데이터 소스 */
  const scope = (ctx: CommandContext): string | undefined => (ctx.source === 'ai' && ctx.term ? d.scopeOf?.(ctx.term) : undefined)
  /** 작업 탭·터미널의 AI: 그 업무가 고른 데이터 소스(고르지 않았으면 undefined = 모두). DB 칸의 실행은 scope가 정한다 */
  const projectList = (ctx: CommandContext): string[] | undefined => {
    if (ctx.source !== 'ai' || !ctx.term || scope(ctx)) return undefined
    const project = d.projectOf?.(ctx.term)
    return project ? d.sources.projectSources(project) : undefined
  }
  /** 그 맥락이 쓸 수 있는 데이터 소스(묶인 AI 실행이 다른 것을 부르거나, 업무가 고르지 않은 것을 부르면 막는다) */
  const pick = (ctx: CommandContext, id: string): StoredSource => {
    const only = scope(ctx)
    if (only && only !== id) throw new AppError('DB-0010', { source: id })
    const list = projectList(ctx)
    if (list && !list.includes(id)) throw new AppError('DB-0013', { source: id })
    return d.sources.get(id)
  }

  commands.register({
    ...base,
    id: 'db.sources',
    title: 'List database data sources',
    readOnly: true,
    help: 'DB 플러그인에 등록한 데이터 소스(데이터베이스) 가운데 이 업무가 쓰는 것의 목록. id, 이름, 종류(mssql·mysql·postgres), 데이터베이스, AI에 보내는 행 수(aiRows), AI가 부를 수 있게 체크한 프로시저·함수(procs, 스키마.이름. 체크하지 않은 사용자 정의 함수는 쿼리에서도 막힌다). 다른 db_ 도구에 source로 id를 넣는다. 서버 주소·포트·계정·비밀번호는 보이지 않는다',
    args: z.object({}),
    run: async (_a, ctx) => {
      const only = scope(ctx)
      const mine = projectList(ctx)
      const list = only ? d.sources.list().filter((s) => s.id === only) : mine ? d.sources.list().filter((s) => mine.includes(s.id)) : d.sources.list()
      // AI와 다른 플러그인에게는 연결 주소·포트·계정을 주지 않는다(무엇이 있고 무엇을 할 수 있는지만). 다 보는 것은 앱 화면과 DB 플러그인 화면뿐
      return byPlugin(ctx) || ctx.source === 'ai' ? list.map((s) => ({ id: s.id, name: s.name, kind: s.kind, database: s.database, aiRows: s.aiRows, procs: [...s.procs] })) : list
    },
  })

  commands.register({
    ...base,
    id: 'db.saveSource',
    title: 'Save a database data source',
    readOnly: false,
    uiOnly: true,
    args: sourceInput,
    run: async (a) => {
      // 데이터베이스는 꼭 고른다(비워 두면 서버가 정한 첫 데이터베이스로 붙어 엉뚱한 곳을 보게 된다).
      // InfluxDB는 비워도 된다: 질의마다 데이터베이스(버킷)를 이름으로 적고, 비우면 서버의 것을 모두 보인다
      if (!a.database?.trim() && !isInflux(a.kind)) throw new AppError('DB-0011', {})
      cache.delete(a.id ?? '')
      return d.sources.save(a)
    },
  })

  commands.register({
    ...base,
    id: 'db.removeSource',
    title: 'Remove a database data source',
    readOnly: false,
    uiOnly: true,
    args: z.object({ source }),
    run: async (a) => {
      d.sources.remove(a.source)
      cache.delete(a.source)
      return { ok: true }
    },
  })

  commands.register({
    ...base,
    id: 'db.folders',
    title: 'List data source folders',
    readOnly: true,
    uiOnly: true,
    args: z.object({}),
    run: async () => d.sources.folders(),
  })
  commands.register({
    ...base,
    id: 'db.folder',
    title: 'Add, rename or remove a data source folder',
    readOnly: false,
    uiOnly: true,
    args: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('add'), path: folderPath.refine((v) => v.length > 0, 'folder') }),
      z.object({ kind: z.literal('rename'), from: folderPath.refine((v) => v.length > 0, 'folder'), to: folderPath.refine((v) => v.length > 0, 'folder') }),
      z.object({ kind: z.literal('remove'), path: folderPath.refine((v) => v.length > 0, 'folder') }),
    ]),
    run: async (a) => d.sources.folderOp(a),
  })
  // 업무마다 그 업무의 AI가 쓸 데이터 소스(업무 > 플러그인 > Databases 창). sources가 null이면 고르지 않음(모든 데이터 소스)
  commands.register({
    ...base,
    id: 'db.projectSources',
    title: 'Data sources a project uses',
    readOnly: true,
    uiOnly: true,
    args: z.object({ project: z.string().regex(PROJECT_KEY) }),
    run: async (a) => ({ sources: d.sources.projectSources(a.project) ?? null }),
  })
  commands.register({
    ...base,
    id: 'db.setProjectSources',
    title: 'Choose the data sources a project uses',
    readOnly: false,
    uiOnly: true,
    args: z.object({ project: z.string().regex(PROJECT_KEY), sources: z.array(z.string().regex(SOURCE_ID)).max(100).nullable() }),
    run: async (a) => ({ sources: d.sources.setProjectSources(a.project, a.sources) ?? null }),
  })
  commands.register({
    ...base,
    id: 'db.moveSource',
    title: 'Move a data source to a folder',
    readOnly: false,
    uiOnly: true,
    args: z.object({ source, folder: folderPath }),
    run: async (a) => d.sources.moveTo(a.source, a.folder),
  })

  /** 저장하지 않은 양식으로 연결할 소스를 만든다(비밀번호를 비워 두면 저장한 것을 쓴다) */
  const formSource = (a: unknown): { src: StoredSource; sec: { password?: string; sshPassword?: string; sshPassphrase?: string } } => {
    const parsed = sourceInput.parse(a)
    const old = parsed.id ? d.sources.get(parsed.id) : undefined
    const prev = old ? d.sources.secretsOf(old, true) : {}
    const sec = {
      password: parsed.password === undefined ? prev.password : parsed.password,
      sshPassword: parsed.ssh?.password === undefined ? prev.sshPassword : parsed.ssh.password,
      sshPassphrase: parsed.ssh?.passphrase === undefined ? prev.sshPassphrase : parsed.ssh.passphrase,
    }
    const src: StoredSource = {
      id: old?.id ?? '000000000000',
      name: parsed.name,
      kind: parsed.kind,
      host: parsed.host,
      port: parsed.port ?? DEFAULT_PORT[parsed.kind],
      ...(parsed.instance ? { instance: parsed.instance } : {}),
      database: parsed.database,
      user: parsed.user,
      ssl: parsed.ssl,
      ...(parsed.sslCa !== undefined ? (parsed.sslCa.trim() ? { sslCa: parsed.sslCa } : {}) : old?.sslCa ? { sslCa: old.sslCa } : {}),
      ...(parsed.ssh
        ? { ssh: { host: parsed.ssh.host, port: parsed.ssh.port, user: parsed.ssh.user, auth: parsed.ssh.auth, ...(parsed.ssh.keyPath ? { keyPath: parsed.ssh.keyPath } : {}), ...(old?.ssh?.hostKey && old.ssh.host === parsed.ssh.host && old.ssh.port === parsed.ssh.port ? { hostKey: old.ssh.hostKey } : {}) } }
        : {}),
      aiRows: 1,
      timeoutSec: 30,
      procs: [],
      createdAt: 0,
      updatedAt: 0,
    }
    return { src, sec }
  }

  commands.register({
    ...base,
    id: 'db.test',
    title: 'Test the connection to a database',
    readOnly: true,
    uiOnly: true,
    // 저장하지 않은 양식으로도 시험한다(비밀번호를 비워 두면 저장한 것을 쓴다)
    args: sourceInput,
    run: async (a) => {
      const { src, sec } = formSource(a)
      const t0 = now()
      let tunnel
      try {
        if (src.ssh) tunnel = await openTunnel(src, sec)
        const conn = await connect(src, sec, tunnel ? { host: tunnel.host, port: tunnel.port, servername: src.host, tunnel } : { host: src.host, port: src.port })
        try {
          const kind = src.kind
          if (kind === 'postgres' || kind === 'mysql') await conn.exec(kind === 'postgres' ? 'BEGIN TRANSACTION READ ONLY' : 'START TRANSACTION READ ONLY', { maxRows: 0 })
          let writable: boolean | undefined
          try {
            writable = isInflux(kind) ? await influxWritable(kind, runOn(conn)) : parseWritable(kind, await conn.exec(writableSql(kind), { maxRows: 500 }))
          } catch {
            writable = undefined
          }
          d.log.info('db.connected', { source: src.id, kind: src.kind, ssh: !!src.ssh, session: 'test', ms: now() - t0 })
          return { ok: true, version: conn.info.version.slice(0, 200), defaultSchema: conn.info.defaultSchema, ...(writable === undefined ? {} : { writable }), ...(tunnel ? { hostKey: tunnel.hostKey } : {}), ms: now() - t0 }
        } finally {
          conn.close()
        }
      } catch (e) {
        const err = toServerError(e, 'connect')
        d.log.warn('db.failed', { code: err.dbCode === 'SSH_HOSTKEY' ? 'DB-0006' : 'DB-0005', source: src.id, kind: src.kind, ssh: !!src.ssh, dbCode: err.dbCode?.slice(0, 40) })
        return { ok: false, message: err.message.slice(0, 1000), ...(err.dbCode ? { dbCode: err.dbCode.slice(0, 40) } : {}), hostKeyChanged: err.dbCode === 'SSH_HOSTKEY' }
      } finally {
        tunnel?.close()
      }
    },
  })

  // 접속 정보로 서버의 데이터베이스 목록을 읽는다(양식에서 고르게). 시스템 데이터베이스는 뺀다
  commands.register({
    ...base,
    id: 'db.databases',
    title: 'List the databases on a server',
    readOnly: true,
    uiOnly: true,
    args: sourceInput,
    run: async (a) => {
      const { src, sec } = formSource(a)
      // PostgreSQL은 데이터베이스 없이 붙을 수 없어 기본 데이터베이스(postgres)로 붙는다
      if (src.kind === 'postgres' && !src.database) src.database = 'postgres'
      if (src.kind === 'mysql' || src.kind === 'mssql' || isInflux(src.kind)) src.database = ''
      let tunnel
      try {
        if (src.ssh) tunnel = await openTunnel(src, sec)
        const conn = await connect(src, sec, tunnel ? { host: tunnel.host, port: tunnel.port, servername: src.host, tunnel } : { host: src.host, port: src.port })
        try {
          const kind = src.kind
          const names = isInflux(kind) ? parseInfluxDatabases(await conn.exec(influxDatabasesQuery(kind), { maxRows: 2000 })) : parseDatabases(kind, await conn.exec(databasesSql(kind), { maxRows: 2000 }))
          d.log.info('db.databases', { kind: src.kind, ssh: !!src.ssh, count: names.length })
          return { ok: true, databases: names }
        } finally {
          conn.close()
        }
      } catch (e) {
        const err = toServerError(e, 'connect')
        d.log.warn('db.failed', { code: err.dbCode === 'SSH_HOSTKEY' ? 'DB-0006' : 'DB-0005', source: src.id, kind: src.kind, ssh: !!src.ssh, dbCode: err.dbCode?.slice(0, 40) })
        return { ok: false, message: err.message.slice(0, 1000), ...(err.dbCode ? { dbCode: err.dbCode.slice(0, 40) } : {}) }
      } finally {
        tunnel?.close()
      }
    },
  })

  commands.register({
    ...base,
    id: 'db.objects',
    title: 'List database objects',
    readOnly: true,
    help: '데이터 소스의 스키마, 테이블, 뷰, 프로시저, 함수, 트리거 목록. type으로 종류를, schema로 스키마를 좁힌다. 많으면 limit까지만(기본 500). 테이블의 열은 db_columns, 만드는 글(본문)은 db_definition',
    args: z.object({
      source,
      type: z.enum(OBJECT_TYPES as [string, ...string[]]).optional(),
      schema: z.string().max(256).optional(),
      refresh: z.boolean().optional(),
      limit: z.number().int().min(1).max(20_000).optional(),
    }),
    run: async (a, ctx) => {
      pick(ctx, a.source)
      let list = await objects(a.source, a.refresh)
      if (a.type) list = list.filter((o) => o.type === a.type)
      if (a.schema) list = list.filter((o) => o.schema.toLowerCase() === a.schema!.toLowerCase())
      const limit = a.limit ?? (ctx.source === 'ai' ? 500 : 20_000)
      return { objects: list.slice(0, limit), total: list.length, truncated: list.length > limit }
    },
  })

  commands.register({
    ...base,
    id: 'db.columns',
    title: 'List the columns of a table or view',
    readOnly: true,
    help: '테이블·뷰의 열 이름, 형식, NULL 가능, 기본값, 설명, 기본 키 여부',
    args: z.object({ source, schema: objName, name: objName }),
    run: async (a, ctx) => {
      const src = pick(ctx, a.source)
      const kind = src.kind
      const cols = isInflux(kind) ? await influxColumns(kind, a.schema, a.name, (qs, mr) => meta(src, qs, mr)) : parseColumns((await meta(src, [columnsSql(kind, a.schema, a.name)]))[0] ?? [])
      if (!cols.length) throw new AppError('DB-0007', { source: a.source, type: 'table' })
      return { columns: cols }
    },
  })

  commands.register({
    ...base,
    id: 'db.definition',
    title: 'Show the definition of a database object',
    readOnly: true,
    help: '테이블·뷰·프로시저·함수·트리거를 만드는 글(본문). 프로시저의 내용을 읽거나 테이블의 키·색인을 볼 때',
    args: z.object({ source, type: z.enum(['table', 'view', 'procedure', 'function', 'trigger']), schema: objName, name: objName }),
    run: async (a, ctx) => {
      const src = pick(ctx, a.source)
      const ik = src.kind
      if (isInflux(ik)) {
        // InfluxDB는 measurement(테이블)만: tag·field 목록과 읽는 예
        const cols = a.type === 'table' ? await influxColumns(ik, a.schema, a.name, (qs, mr) => meta(src, qs, mr)) : []
        if (!cols.length) throw new AppError('DB-0007', { source: a.source, type: a.type })
        return { definition: influxDefinition(ik, a.schema, a.name, cols) }
      }
      const kind = ik
      const sqls = definitionSql(kind, a.type, a.schema, a.name)
      let sets: ResultSet[][]
      try {
        sets = await meta(src, sqls)
      } catch (e) {
        // MySQL의 SHOW CREATE는 없는 객체면 오류를 낸다
        if (kind === 'mysql' && e instanceof AppError && e.code === 'DB-0008') throw new AppError('DB-0007', { source: a.source, type: a.type, detail: e.context.detail })
        throw e
      }
      const text = parseDefinition(kind, a.type, a.schema, a.name, sets)
      if (!text) throw new AppError('DB-0007', { source: a.source, type: a.type })
      return { definition: text }
    },
  })

  commands.register({
    ...base,
    id: 'db.search',
    title: 'Search database objects by text',
    readOnly: true,
    help: '글자로 스키마·테이블·뷰·프로시저·함수·트리거를 찾는다: 이름, 본문(정의), 열 이름에서. 본문에서 맞으면 그 줄(line, snippet)을 함께 준다. 어떤 테이블을 쓰는 프로시저를 찾을 때 테이블 이름으로 찾는다',
    args: z.object({ source, text: z.string().trim().min(1).max(200), types: z.array(z.enum(OBJECT_TYPES as [string, ...string[]])).max(6).optional(), limit: z.number().int().min(1).max(SEARCH_LIMIT).optional() }),
    run: async (a, ctx) => {
      const src = pick(ctx, a.source)
      const limit = a.limit ?? 100
      const kind = src.kind
      if (isInflux(kind)) {
        // InfluxDB: 데이터베이스(버킷)·measurement 이름에서 찾는다
        const needle = a.text.toLowerCase()
        const types = a.types as DbObject['type'][] | undefined
        const found = (await objects(src.id)).filter((o) => (o.name ?? o.schema).toLowerCase().includes(needle) && (!types?.length || types.includes(o.type)))
        const hits = found.slice(0, limit).map((o) => ({ ...o, match: 'name' as const }))
        return { hits, truncated: found.length > limit }
      }
      const hits = parseSearch(a.text, await meta(src, searchSql(kind, src.database, a.text, SEARCH_LIMIT), 5000), a.types as DbObject['type'][] | undefined, limit)
      return { hits, truncated: hits.length >= limit }
    },
  })

  commands.register({
    ...base,
    id: 'db.query',
    title: 'Run a read-only SQL query',
    readOnly: true,
    help: '데이터 소스에서 SQL을 실행한다. 조회만 된다(SELECT, WITH, SHOW, EXPLAIN 등). INSERT·UPDATE·DELETE·CREATE·DROP 등은 임시 테이블(MSSQL #이름·@표 변수, PostgreSQL·MySQL은 CREATE TEMP(ORARY) TABLE로 열을 적어 만든 것)에만 된다. 임시 테이블은 같은 대화에서 이어 쓸 수 있다. 프로시저는 이 도구로 부르지 않고 db_callProcedure로. 결과 행은 데이터 소스의 aiRows까지만 오고 truncated, total로 잘렸는지 알린다. 많은 행이 필요하면 집계(COUNT, GROUP BY)로 줄인다. PostgreSQL·MySQL은 여러 문장을 ;로, MSSQL은 한 묶음(GO로 나눔)',
    args: z.object({ source, sql: z.string().min(1).max(1_000_000), session: uiSession.optional(), maxRows: z.number().int().min(1).max(UI_ROWS).optional() }),
    run: async (a, ctx) => {
      const src = pick(ctx, a.source)
      // 다른 플러그인은 AI와 같게: 행은 aiRows까지, 프로시저는 매번 승인을 거치는 db.callProcedure로만
      const ai = ctx.source === 'ai' || byPlugin(ctx)
      const maxRows = Math.min(a.maxRows ?? (ai ? src.aiRows : UI_ROWS), ai ? src.aiRows : UI_ROWS)
      // 화면에서는 체크한 프로시저를 바로 부를 수 있다(사용자가 직접 쓴 글). AI는 매번 승인을 거치는 db_callProcedure로만, 폰은 조회만이라 프로시저도 막는다
      // AI는 체크한 사용자 정의 함수만 쓴다: 이 데이터 소스의 함수 목록을 넘긴다
      const functions = ai ? new Set((await objects(src.id)).filter((o) => o.type === 'function').map((o) => `${o.schema}.${o.name}`.toLowerCase())) : undefined
      const others = ai && src.kind === 'mysql' ? await otherDatabases(src) : undefined
      const r = await d.sessions.run(a.source, sessionOf(ctx, a.session), a.sql, { maxRows, procs: !ai && ctx.source !== 'mobile', ...(functions ? { functions } : {}), ...(others ? { otherDatabases: others } : {}) })
      logRun(src, whoOf(ctx), r)
      return r
    },
  })

  // ── 저장한 쿼리 ──
  /** 그 맥락이 볼 수 있는 데이터 소스 ID들 */
  const visible = (ctx: CommandContext): string[] => {
    const only = scope(ctx)
    const mine = projectList(ctx)
    return d.sources
      .list()
      .map((s) => s.id)
      .filter((id) => (only ? id === only : mine ? mine.includes(id) : true))
  }
  /** 조회로만 실행한다(AI·다른 플러그인·폰·화면 모두). 화면에서 고쳐 쓰는 실행은 쿼리 탭의 db.execute */
  const runRead = async (src: StoredSource, sql: string, ctx: CommandContext, want?: number) => {
    const ai = ctx.source === 'ai' || byPlugin(ctx)
    const maxRows = Math.min(want ?? (ai ? src.aiRows : UI_ROWS), ai ? src.aiRows : UI_ROWS)
    const functions = ai ? new Set((await objects(src.id)).filter((o) => o.type === 'function').map((o) => `${o.schema}.${o.name}`.toLowerCase())) : undefined
    const others = ai && src.kind === 'mysql' ? await otherDatabases(src) : undefined
    const r = await d.sessions.run(src.id, sessionOf(ctx), sql, { maxRows, procs: !ai && ctx.source !== 'mobile', ...(functions ? { functions } : {}), ...(others ? { otherDatabases: others } : {}) })
    logRun(src, whoOf(ctx), r)
    return r
  }

  commands.register({
    ...base,
    id: 'db.savedQueries',
    title: 'List saved queries',
    readOnly: true,
    help: '사용자가 데이터 소스마다 이름과 설명을 붙여 저장해 둔 쿼리 목록(source, id, name, description, sql). source를 주면 그 데이터 소스의 것만. 사용자가 저장한 쿼리의 이름으로 부탁하면 여기서 찾아 db_runSavedQuery로 실행한다. 글을 고쳐 써야 하면 sql을 바탕으로 db_query',
    args: z.object({ source: source.optional() }),
    run: async (a, ctx) => {
      const ids = a.source ? [pick(ctx, a.source).id] : visible(ctx)
      return ids.flatMap((id) => {
        const name = d.sources.get(id).name
        return d.sources.queries(id).map((q) => ({ source: id, sourceName: name, id: q.id, name: q.name, description: q.description, sql: q.sql, updatedAt: q.updatedAt }))
      })
    },
  })

  commands.register({
    ...base,
    id: 'db.runSavedQuery',
    title: 'Run a saved query',
    readOnly: true,
    help: '저장한 쿼리(db_savedQueries의 id)를 그 데이터 소스에서 실행한다. db_query와 같게 조회만 되고, 결과 행은 aiRows까지',
    args: z.object({ source, id: z.string().regex(QUERY_ID), maxRows: z.number().int().min(1).max(UI_ROWS).optional() }),
    run: async (a, ctx) => {
      const src = pick(ctx, a.source)
      const q = d.sources.query(src.id, a.id)
      return { query: { id: q.id, name: q.name }, ...(await runRead(src, q.sql, ctx, a.maxRows)) }
    },
  })

  commands.register({
    ...base,
    id: 'db.saveQuery',
    title: 'Save a query',
    readOnly: false,
    help: '쿼리를 데이터 소스에 이름(name)과 설명(description)을 붙여 저장한다. 사용자가 저장해 달라고 할 때만. id를 주면 그 저장한 쿼리를 고친다. 저장하기 전에 사용자에게 승인을 묻는다',
    args: savedQueryInput.extend({ source }),
    target: (a) => a.name,
    check: (a, ctx) => void pick(ctx, a.source),
    run: async (a, ctx) => {
      const src = pick(ctx, a.source)
      const { source: _s, ...input } = a
      void _s
      return { source: src.id, ...d.sources.saveQuery(src.id, input) }
    },
  })

  commands.register({
    ...base,
    id: 'db.removeQuery',
    title: 'Remove a saved query',
    readOnly: false,
    uiOnly: true,
    args: z.object({ source, id: z.string().regex(QUERY_ID) }),
    run: async (a) => {
      d.sources.removeQuery(a.source, a.id)
      return { ok: true }
    },
  })

  commands.register({
    ...base,
    id: 'db.execute',
    title: 'Run SQL you wrote in the query editor',
    readOnly: false,
    uiOnly: true,
    help: '사용자가 DB 탭의 쿼리 칸에서 쓴 글을 검사 없이 실행한다(INSERT·UPDATE·DELETE·CREATE·ALTER·DROP 포함, 자동 커밋). DROP·TRUNCATE·WHERE 없는 DELETE·UPDATE는 confirmed 없이 부르면 실행하지 않고 error.confirm으로 묻는다. 화면 전용: AI는 db.query만 쓴다',
    args: z.object({ source, sql: z.string().min(1).max(1_000_000), session: uiSession.optional(), confirmed: z.boolean().optional() }),
    run: async (a, ctx) => {
      if (ctx.source === 'ai' || byPlugin(ctx)) throw new AppError('CORE-0011', { command: 'db.execute' })
      const src = pick(ctx, a.source)
      const r = await d.sessions.execute(a.source, sessionOf(ctx, a.session), a.sql, { maxRows: UI_ROWS, confirmed: a.confirmed === true })
      if (!r.error?.confirm) d.log.info('db.executed', { source: src.id, statements: r.count, done: r.done, sets: r.sets.length, ms: r.ms, ...(r.error ? { failed: true, ...(r.error.dbCode ? { dbCode: r.error.dbCode.slice(0, 40) } : {}) } : {}) })
      return r
    },
  })

  commands.register({
    ...base,
    id: 'db.callProcedure',
    title: 'Run a checked stored procedure',
    readOnly: false,
    // 프로시저는 데이터를 바꿀 수 있다: '항상 허용'으로 기억하지 않고 매번 묻는다
    alwaysAsk: true,
    help: '데이터 소스에서 실행해도 된다고 체크한 프로시저(db_sources의 procs)를 실행한다. 부를 때마다 사용자에게 승인을 묻는다. procedure는 스키마.이름, args는 그 DB 문법의 인자 목록 글(예: MSSQL "@day = \'2026-01-01\', @top = 10", PostgreSQL·MySQL "\'2026-01-01\', 10"). 체크하지 않은 것은 실행하지 않는다',
    args: z.object({ source, procedure: z.string().min(3).max(300), args: z.string().max(20_000).optional() }),
    target: (a) => {
      try {
        return `${d.sources.get(a.source).name}: ${a.procedure}`
      } catch {
        return a.procedure
      }
    },
    check: (a, ctx) => {
      const src = pick(ctx, a.source)
      // 승인 창을 띄우기 전에 체크한 것인지 본다(실제 막기는 실행 때의 검사가 한다)
      const p = procName(a.procedure)
      if (!p || !src.procs.includes(`${p.schema}.${p.name}`.toLowerCase())) throw new AppError('DB-0009', { source: a.source })
    },
    run: async (a, ctx) => {
      const src = pick(ctx, a.source)
      const p = procName(a.procedure)
      const kind = src.kind
      if (!p || isInflux(kind)) throw new AppError('DB-0009', { source: a.source })
      const name = `${ident(kind, p.schema)}.${ident(kind, p.name)}`
      const args = (a.args ?? '').trim()
      const sql = kind === 'mssql' ? `EXEC ${name}${args ? ` ${args}` : ''}` : `CALL ${name}(${args})`
      const ai = ctx.source === 'ai' || byPlugin(ctx)
      const r = await d.sessions.run(a.source, sessionOf(ctx), sql, { maxRows: ai ? src.aiRows : UI_ROWS, procs: true })
      logRun(src, whoOf(ctx), r)
      return r
    },
  })

  commands.register({
    ...base,
    id: 'db.setProcedures',
    title: 'Choose which stored procedures may run',
    readOnly: false,
    uiOnly: true,
    args: z.object({ source, procs: z.array(z.string().max(520)).max(5000) }),
    run: async (a) => ({ procs: d.sources.setProcs(a.source, a.procs) }),
  })

  commands.register({
    ...base,
    id: 'db.cancel',
    title: 'Stop the running query',
    readOnly: true,
    uiOnly: true,
    args: z.object({ source, session: uiSession }),
    run: async (a, ctx) => ({ stopped: await d.sessions.cancel(a.source, sessionOf(ctx, a.session)) }),
  })

  commands.register({
    ...base,
    id: 'db.reset',
    title: 'Close the database session (drops its temporary tables)',
    readOnly: true,
    uiOnly: true,
    args: z.object({ source, session: uiSession }),
    run: async (a, ctx) => {
      d.sessions.reset(a.source, sessionOf(ctx, a.session))
      return { ok: true }
    },
  })

  return { objects }
}
