// DB 세션: 데이터 소스마다, 쓰는 곳(화면, AI 실행 하나, 객체 탐색)마다 연결 하나를 열어 둔다. 임시 테이블은 그 연결에 남는다.
//
// 실행 순서
//   1) 글을 검사한다(guard.ts). 막히면 실행하지 않고 어디서 왜 막혔는지 돌려준다.
//   2) PostgreSQL·MySQL: 조회와 임시 테이블의 행 바꾸기는 읽기 전용 트랜잭션 안에서 돌린다(검사를 빠져나간 쓰기를 DB가 거절한다).
//      임시 테이블 만들기·지우기와 체크한 프로시저는 트랜잭션 밖에서 돌린다.
//   3) MSSQL: GO로 나눈 묶음마다 검사하고 돌린다(읽기 전용 트랜잭션이 없어 검사에 기댄다. 읽기 전용 계정을 쓰도록 안내한다).
// 시간 제한을 넘으면 멈춘다. 15분 동안 쓰지 않은 연결은 닫는다.
// DB 서버의 오류 글은 결과에 담아 돌려주고 로그에는 남기지 않는다(데이터 값이 들어 있을 수 있다).

import { AppError } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'
import { splitFree, riskyWords } from './free'
import { checkSql, splitGo, type GuardBlocked, type Statement, type StatementKind } from './guard'
import { checkInflux, influxRisky, isInflux, splitInflux } from './influx'
import { connect as realConnect, DbServerError, openTunnel as realTunnel, toServerError, type Conn, type Endpoint, type ResultSet, type Tunnel } from './drivers'
import { procAllowed, type DbSources, type Secrets, type StoredSource } from './sources'

const IDLE_MS = 15 * 60_000
const MAX_SESSIONS = 40
/** 화면에 보이는 행 수 */
export const UI_ROWS = 1000

export interface RunSet extends ResultSet {
  /** 몇 번째 문장(PostgreSQL·MySQL)이나 묶음(MSSQL)의 결과인가(1부터) */
  statement: number
}

export interface RunError {
  statement: number
  message: string
  /** DB 서버의 오류 코드 */
  dbCode?: string
  /** 검사에서 막힘 */
  blocked?: { word: string; reason: GuardBlocked['reason'] | 'procTool' }
  timeout?: boolean
  cancelled?: boolean
  /** 되돌리기 어려운 문장이라 확인을 기다림(실행하지 않았다). 화면이 묻고 confirmed로 다시 부른다 */
  confirm?: { words: string[] }
}

export interface RunResult {
  sets: RunSet[]
  /** 끝까지 돈 문장 수 */
  done: number
  /** 문장(또는 묶음) 수 */
  count: number
  error?: RunError
  ms: number
}

export interface RunOptions {
  maxRows: number
  /** 체크한 프로시저를 이 실행에서 불러도 되는가(AI의 조회 도구는 안 됨: 승인을 거치는 도구로만) */
  procs: boolean
  /** 이 데이터 소스의 사용자 정의 함수(스키마.이름, 소문자). 주면 체크한 것만 쓸 수 있다(AI) */
  functions?: ReadonlySet<string>
  /** MySQL: 이 데이터 소스 밖의 데이터베이스(소문자). 주면 그곳을 가리키는 이름을 막는다(AI) */
  otherDatabases?: ReadonlySet<string>
}

interface Session {
  key: string
  source: string
  conn?: Conn
  tunnel?: Tunnel
  temps: Set<string>
  used: number
  queue: Promise<unknown>
  running: boolean
  cancelled: boolean
}

export interface SessionsDeps {
  sources: DbSources
  log: ModuleLogger
  connect?: (s: StoredSource, sec: Secrets, ep: Endpoint) => Promise<Conn>
  openTunnel?: (s: StoredSource, sec: Secrets) => Promise<Tunnel>
  now?: () => number
}

export class DbSessions {
  private readonly sessions = new Map<string, Session>()
  private timer?: ReturnType<typeof setInterval>

  constructor(private readonly d: SessionsDeps) {
    this.timer = setInterval(() => this.sweep(), 60_000)
    this.timer.unref?.()
  }

  private now(): number {
    return (this.d.now ?? Date.now)()
  }

  private session(source: string, key: string): Session {
    const k = `${source}\0${key}`
    let s = this.sessions.get(k)
    if (!s) {
      if (this.sessions.size >= MAX_SESSIONS) this.evict()
      s = { key, source, temps: new Set(), used: this.now(), queue: Promise.resolve(), running: false, cancelled: false }
      this.sessions.set(k, s)
    }
    s.used = this.now()
    return s
  }

  /** 연결을 연다(없거나 끊겼으면) */
  private async open(s: Session, src: StoredSource): Promise<Conn> {
    if (s.conn && !s.conn.closed) return s.conn
    this.drop(s)
    const sec = this.d.sources.secretsOf(src)
    let ep: Endpoint = { host: src.host, port: src.port }
    if (src.ssh) {
      try {
        s.tunnel = await (this.d.openTunnel ?? realTunnel)(src, sec)
      } catch (e) {
        throw this.connectFailed(src, e, s.key)
      }
      if (!src.ssh.hostKey && s.tunnel.hostKey) this.d.sources.rememberHostKey(src.id, s.tunnel.hostKey)
      ep = { host: s.tunnel.host, port: s.tunnel.port, servername: src.host, tunnel: s.tunnel }
    }
    try {
      s.conn = await (this.d.connect ?? realConnect)(src, sec, ep)
    } catch (e) {
      s.tunnel?.close()
      s.tunnel = undefined
      throw this.connectFailed(src, e, s.key)
    }
    s.temps.clear()
    this.d.log.info('db.connected', { source: src.id, kind: src.kind, ssh: !!src.ssh, session: s.key.split(':')[0] })
    return s.conn
  }

  private connectFailed(src: StoredSource, e: unknown, key: string): AppError {
    const err = toServerError(e, 'connect')
    const code = err.dbCode === 'SSH_HOSTKEY' ? 'DB-0006' : 'DB-0005'
    // 서버의 글은 화면에만(로그에는 코드만)
    this.d.log.warn('db.failed', { code, source: src.id, kind: src.kind, ssh: !!src.ssh, dbCode: err.dbCode?.slice(0, 40) })
    // 서버의 글(주소·포트·계정 이름이 든다)은 AI·다른 플러그인의 세션에는 두지 않는다.
    // 화면과 함께 쓰는 목록용 세션(meta)은 두고, 명령(db/module.ts의 hideServerText)이 부른 쪽을 보고 뺀다
    return new AppError(code, { source: src.id, ...(key.startsWith('ai:') || key.startsWith('plugin:') ? {} : { detail: err.message.slice(0, 500) }) })
  }

  private drop(s: Session): void {
    s.conn?.close()
    s.tunnel?.close()
    s.conn = undefined
    s.tunnel = undefined
    s.temps.clear()
  }

  /** 하나씩 차례로 */
  private serial<T>(s: Session, f: () => Promise<T>): Promise<T> {
    const p = s.queue.then(f, f)
    s.queue = p.catch(() => undefined)
    return p
  }

  /** 사용자(또는 AI)가 쓴 글을 실행한다 */
  run(sourceId: string, key: string, sql: string, o: RunOptions): Promise<RunResult> {
    const src = this.d.sources.get(sourceId)
    const s = this.session(sourceId, key)
    return this.serial(s, () => this.runNow(s, src, sql, o))
  }

  /** 사용자가 쿼리 칸에서 직접 쓴 글을 검사 없이 실행한다(바꾸기·지우기·만들기 포함, 자동 커밋). 화면 전용 */
  execute(sourceId: string, key: string, sql: string, o: { maxRows: number; confirmed?: boolean }): Promise<RunResult> {
    const src = this.d.sources.get(sourceId)
    const s = this.session(sourceId, key)
    return this.serial(s, () => this.executeNow(s, src, sql, o))
  }

  private async executeNow(s: Session, src: StoredSource, sql: string, o: { maxRows: number; confirmed?: boolean }): Promise<RunResult> {
    const t0 = this.now()
    const units = isInflux(src.kind) ? splitInflux(sql, src.kind) : splitFree(sql, src.kind)
    if (!units) return { sets: [], done: 0, count: 1, error: { statement: 1, message: blockMessage('parse', 'QUOTE'), blocked: { word: 'QUOTE', reason: 'parse' } }, ms: 0 }
    if (!units.length) return { sets: [], done: 0, count: 1, error: { statement: 1, message: blockMessage('empty', ''), blocked: { word: '', reason: 'empty' } }, ms: 0 }
    if (!o.confirmed) {
      const kind = src.kind
      const words = [...new Set(units.flatMap((u) => (isInflux(kind) ? influxRisky(u.sql, kind) : riskyWords(u.sql, kind))))]
      if (words.length) return { sets: [], done: 0, count: units.length, error: { statement: 1, message: 'Needs confirmation.', confirm: { words } }, ms: 0 }
    }
    const conn = await this.open(s, src)
    const sets: RunSet[] = []
    let done = 0
    s.running = true
    s.cancelled = false
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      void conn.cancel()
    }, src.timeoutSec * 1000)
    try {
      for (const u of units) {
        if (s.cancelled || timedOut) break
        // InfluxDB 1.x: 직접 쓴 글은 POST로(쓰기 질의도 된다). 조회(run)는 GET이라 서버가 쓰기를 거절한다
        const out = await conn.exec(u.sql, { maxRows: o.maxRows, write: true })
        for (const set of out) sets.push({ ...set, statement: u.no })
        done++
      }
    } catch (e) {
      const err = toServerError(e)
      return {
        sets,
        done,
        count: units.length,
        error: { statement: units[done]?.no ?? units.length, message: timedOut ? `Stopped after ${src.timeoutSec} seconds.` : s.cancelled ? 'Stopped.' : err.message, ...(err.dbCode ? { dbCode: err.dbCode } : {}), ...(timedOut ? { timeout: true } : {}), ...(s.cancelled ? { cancelled: true } : {}) },
        ms: this.now() - t0,
      }
    } finally {
      clearTimeout(timer)
      s.running = false
      s.used = this.now()
    }
    const stopped = timedOut || s.cancelled
    return {
      sets,
      done,
      count: units.length,
      ...(stopped ? { error: { statement: units[done]?.no ?? units.length, message: timedOut ? `Stopped after ${src.timeoutSec} seconds.` : 'Stopped.', ...(timedOut ? { timeout: true } : { cancelled: true }) } } : {}),
      ms: this.now() - t0,
    }
  }

  private async runNow(s: Session, src: StoredSource, sql: string, o: RunOptions): Promise<RunResult> {
    const t0 = this.now()
    const conn = await this.open(s, src)
    const allowed = (parts: string[]) => procAllowed(src, conn.info.defaultSchema, parts)
    // 사용자 정의 함수면 체크했는지(true/false), 아니면(내장 함수) undefined
    const fns = o.functions
    const userFunction = fns
      ? (parts: string[]) => {
          const lc = parts.map((p) => p.toLowerCase())
          if (lc.length >= 2) {
            const key = `${lc[lc.length - 2]}.${lc[lc.length - 1]}`
            if (!fns.has(key)) return undefined
            return procAllowed(src, conn.info.defaultSchema, parts)
          }
          // 이름만 쓰면 어느 스키마의 것이 불릴지는 서버가 정한다(search_path·기본 스키마). 같은 이름이 어느 스키마에든 있으면 그 모두를 체크했어야 한다
          const same = [...fns].filter((k) => k.slice(k.lastIndexOf('.') + 1) === lc[0])
          if (!same.length) return undefined
          return same.every((k) => procAllowed(src, conn.info.defaultSchema, [k.slice(0, k.lastIndexOf('.')), lc[0]!]))
        }
      : undefined
    // 실행할 단위: PostgreSQL·MySQL은 문장, MSSQL은 GO로 나눈 묶음
    const units: { stmt: Statement; no: number }[] = []
    const blockedAt = (r: GuardBlocked, no: number): RunResult => ({
      sets: [],
      done: 0,
      count: Math.max(no, units.length),
      error: { statement: no, message: blockMessage(r.reason, r.word), blocked: { word: r.word, reason: r.reason } },
      ms: this.now() - t0,
    })
    const kind = src.kind
    if (isInflux(kind)) {
      // InfluxQL은 문장마다, Flux는 스크립트 하나. 모두 조회(read)
      const r = checkInflux(sql, kind)
      if (!r.ok) return blockedAt({ ok: false, statement: r.statement, word: r.word, reason: r.reason }, r.statement)
      r.statements.forEach((st, i) => units.push({ stmt: { kind: 'read', sql: st.sql, run: st.sql }, no: i + 1 }))
    } else if (kind === 'mssql') {
      const batches = splitGo(sql)
      if (!batches.length) return blockedAt({ ok: false, statement: 1, word: '', reason: 'empty' }, 1)
      const temps = new Set(s.temps)
      for (let i = 0; i < batches.length; i++) {
        const r = checkSql(batches[i]!, 'mssql', { tempTables: temps, procAllowed: allowed, ...(userFunction ? { userFunction } : {}) })
        if (!r.ok) return blockedAt(r, i + 1)
        for (const st of r.statements) units.push({ stmt: st, no: i + 1 })
      }
    } else {
      const r = checkSql(sql, kind, { tempTables: s.temps, procAllowed: allowed, ...(userFunction ? { userFunction } : {}), ...(o.otherDatabases ? { otherDatabases: o.otherDatabases } : {}) })
      if (!r.ok) return blockedAt(r, r.statement)
      r.statements.forEach((st, i) => units.push({ stmt: st, no: i + 1 }))
    }
    if (!o.procs) {
      const p = units.find((u) => u.stmt.kind === 'proc')
      if (p) return { sets: [], done: 0, count: units.length, error: { statement: p.no, message: blockMessage('procTool', ''), blocked: { word: (p.stmt.proc ?? []).join('.'), reason: 'procTool' } }, ms: this.now() - t0 }
    }

    const sets: RunSet[] = []
    let done = 0
    let inTx = false
    s.running = true
    s.cancelled = false
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      void conn.cancel()
    }, src.timeoutSec * 1000)
    const begin = src.kind === 'postgres' ? 'BEGIN TRANSACTION READ ONLY' : 'START TRANSACTION READ ONLY'
    // 읽기 전용 트랜잭션은 PostgreSQL·MySQL만(MSSQL은 없고, InfluxDB는 GET·검사로 지킨다)
    const tx = src.kind === 'postgres' || src.kind === 'mysql'
    const inside = (k: StatementKind) => k === 'read' || k === 'tempWrite'
    try {
      for (const u of units) {
        if (s.cancelled || timedOut) break
        if (tx) {
          if (inside(u.stmt.kind) && !inTx) {
            await conn.exec(begin, { maxRows: 0 })
            inTx = true
          } else if (!inside(u.stmt.kind) && inTx) {
            await conn.exec('COMMIT', { maxRows: 0 })
            inTx = false
          }
        }
        const out = await conn.exec(u.stmt.run, { maxRows: o.maxRows })
        for (const set of out) sets.push({ ...set, statement: u.no })
        for (const c of u.stmt.creates ?? []) s.temps.add(c)
        for (const d of u.stmt.drops ?? []) s.temps.delete(d)
        done++
      }
      if (inTx) {
        await conn.exec('COMMIT', { maxRows: 0 })
        inTx = false
      }
    } catch (e) {
      const err = toServerError(e)
      if (inTx) await conn.exec('ROLLBACK', { maxRows: 0 }).catch(() => undefined)
      const at = units[done]?.no ?? units.length
      return {
        sets,
        done,
        count: units.length,
        error: { statement: at, message: timedOut ? `Stopped after ${src.timeoutSec} seconds.` : s.cancelled ? 'Stopped.' : err.message, ...(err.dbCode ? { dbCode: err.dbCode } : {}), ...(timedOut ? { timeout: true } : {}), ...(s.cancelled ? { cancelled: true } : {}) },
        ms: this.now() - t0,
      }
    } finally {
      clearTimeout(timer)
      s.running = false
      s.used = this.now()
    }
    const stopped = timedOut || s.cancelled
    return {
      sets,
      done,
      count: units.length,
      ...(stopped ? { error: { statement: units[done]?.no ?? units.length, message: timedOut ? `Stopped after ${src.timeoutSec} seconds.` : 'Stopped.', ...(timedOut ? { timeout: true } : { cancelled: true }) } } : {}),
      ms: this.now() - t0,
    }
  }

  /** 앱이 정한 글(객체 목록, 정의, 검색)을 실행한다. PostgreSQL·MySQL은 읽기 전용 트랜잭션 안에서 */
  meta(sourceId: string, sqls: string[], maxRows = 20_000): Promise<ResultSet[][]> {
    const src = this.d.sources.get(sourceId)
    const s = this.session(sourceId, 'meta')
    return this.serial(s, async () => {
      const conn = await this.open(s, src)
      const out: ResultSet[][] = []
      const tx = src.kind === 'postgres' || src.kind === 'mysql'
      if (tx) await conn.exec(src.kind === 'postgres' ? 'BEGIN TRANSACTION READ ONLY' : 'START TRANSACTION READ ONLY', { maxRows: 0 })
      try {
        for (const q of sqls) out.push(await conn.exec(q, { maxRows }))
      } catch (e) {
        throw new DbServerError(toServerError(e).message)
      } finally {
        if (tx) await conn.exec('ROLLBACK', { maxRows: 0 }).catch(() => undefined)
      }
      return out
    })
  }

  /** 연결 정보(버전, 기본 스키마) */
  async info(sourceId: string): Promise<Conn['info']> {
    const src = this.d.sources.get(sourceId)
    const s = this.session(sourceId, 'meta')
    return this.serial(s, async () => (await this.open(s, src)).info)
  }

  /** 돌고 있는 실행을 멈춘다 */
  async cancel(sourceId: string, key: string): Promise<boolean> {
    const s = this.sessions.get(`${sourceId}\0${key}`)
    if (!s?.running || !s.conn) return false
    s.cancelled = true
    await s.conn.cancel()
    return true
  }

  /** 세션을 닫는다(임시 테이블도 없어진다) */
  reset(sourceId: string, key: string): void {
    const k = `${sourceId}\0${key}`
    const s = this.sessions.get(k)
    if (!s) return
    this.drop(s)
    this.sessions.delete(k)
  }

  /** 그 소스의 연결을 모두 닫는다(설정이 바뀌거나 지워졌을 때) */
  closeSource(sourceId: string): void {
    for (const [k, s] of this.sessions) {
      if (s.source !== sourceId) continue
      this.drop(s)
      this.sessions.delete(k)
    }
  }

  /** 이름이 key로 시작하는 세션을 닫는다(AI 실행이 끝났을 때) */
  closeKey(prefix: string): void {
    for (const [k, s] of this.sessions) {
      if (!s.key.startsWith(prefix) || s.running) continue
      this.drop(s)
      this.sessions.delete(k)
    }
  }

  /** 그 세션에 있는 임시 테이블 */
  temps(sourceId: string, key: string): string[] {
    return [...(this.sessions.get(`${sourceId}\0${key}`)?.temps ?? [])]
  }

  closeAll(): void {
    for (const s of this.sessions.values()) this.drop(s)
    this.sessions.clear()
    if (this.timer) clearInterval(this.timer)
  }

  private sweep(): void {
    const now = this.now()
    for (const [k, s] of this.sessions) {
      if (s.running || now - s.used < IDLE_MS) continue
      this.drop(s)
      this.sessions.delete(k)
    }
  }

  private evict(): void {
    let old: [string, Session] | undefined
    for (const e of this.sessions) if (!e[1].running && (!old || e[1].used < old[1].used)) old = e
    if (!old) return
    this.drop(old[1])
    this.sessions.delete(old[0])
  }
}

/** 막힌 까닭(영어. 화면은 reason으로 번역하고 AI는 이 글을 읽는다) */
export function blockMessage(reason: RunError['blocked'] extends infer B ? (B extends { reason: infer R } ? R : never) : never, word: string): string {
  const w = word ? ` (${word})` : ''
  switch (reason) {
    case 'keyword':
      return `Blocked${w}: only queries are allowed on this data source. INSERT, UPDATE, DELETE, CREATE, DROP and the like work only on temporary tables.`
    case 'into':
      return `Blocked${w}: SELECT ... INTO works only into a temporary table.`
    case 'start':
      return `Blocked${w}: this statement isn't a query.`
    case 'proc':
      return `Blocked${w}: this procedure isn't checked for this data source. Check it in the data source's procedure list first (PostgreSQL needs schema.name).`
    case 'func':
      return `Blocked${w}: this user-defined function isn't checked for AI use on this data source. The user checks it in the list of procedures and functions the AI may run.`
    case 'database':
      return `Blocked${w}: this names another database on the server. Only the data source's own database can be read here.`
    case 'procTool':
      return `Blocked${w}: procedures are run with the run-procedure tool, which asks the user each time.`
    case 'set':
      return `Blocked${w}: this setting can't be changed here.`
    case 'function':
      return `Blocked${w}: this function reaches outside the query (files, other connections or server settings).`
    case 'comment':
      return 'Blocked: MySQL executable comments (/*! ... */) are not allowed.'
    case 'influx':
      return `Blocked${w}: only reading queries are allowed on this InfluxDB data source. InfluxQL: SELECT, SHOW and EXPLAIN without INTO. Flux: no to() or wideTo(), no imports that reach outside (http, sql, csv, secrets, notifications), and no host or token arguments. Read a column named "to" as r["to"].`
    case 'empty':
      return 'There is nothing to run.'
    default:
      return 'Blocked: the SQL could not be read (an unclosed quote or comment?).'
  }
}
