// DB 드라이버: MSSQL(tedious), MySQL·MariaDB(mysql2), PostgreSQL(pg). SSH 터널(ssh2)은 이 컴퓨터 안의 포트로 연다.
// 연결 하나(Conn)는 글 하나를 실행해 결과 묶음들을 돌려준다. 검사(guard.ts)와 트랜잭션은 session.ts가 한다.
// 행은 maxRows까지만 모으고 나머지는 세기만 한다. HARD_ROWS를 넘으면 실행을 멈춘다(메모리와 네트워크를 지키려고).
// 값은 화면·AI에 그대로 보낼 수 있는 모양으로 바꾼다(날짜는 글, 이진 값은 0x…, 큰 수는 글).

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { connectInflux, isInflux } from './influx'
import type { DbKind } from './sources'
import type { Secrets, StoredSource } from './sources'

/** 결과 묶음 하나 */
export interface ResultSet {
  columns: string[]
  /** 열의 DB 형식 이름(아는 만큼) */
  types: string[]
  rows: Cell[][]
  /** 받은 행 수(잘라 낸 것 포함, HARD_ROWS에서 멈췄으면 그때까지) */
  total: number
  truncated: boolean
  /** 행을 돌려주지 않는 문장이 바꾼 행 수 */
  affected?: number
}
export type Cell = string | number | boolean | null

export interface ConnInfo {
  version: string
  /** 스키마 없이 적은 이름이 가리키는 스키마(MSSQL: SCHEMA_NAME(), PostgreSQL: current_schema(), MySQL: DATABASE()) */
  defaultSchema: string
}

export interface Conn {
  readonly kind: DbKind
  info: ConnInfo
  /** 글을 실행한다(PostgreSQL·MySQL은 문장 하나, MSSQL은 묶음 하나) */
  exec(sql: string, o: { maxRows: number; write?: boolean }): Promise<ResultSet[]>
  /** 돌고 있는 실행을 멈춘다 */
  cancel(): Promise<void>
  close(): void
  /** 연결이 끊겼는가 */
  readonly closed: boolean
}

export const HARD_ROWS = 100_000
const MAX_CELL = 20_000
const MAX_BINARY = 256
const CONNECT_TIMEOUT = 20_000

/** 드라이버가 낸 오류(DB 서버의 글). 로그에는 남기지 않고 화면·AI에만 보인다 */
export class DbServerError extends Error {
  constructor(
    message: string,
    readonly dbCode?: string,
    /** 연결 단계(connect) 오류인가 */
    readonly stage: 'connect' | 'query' = 'query',
  ) {
    super(message)
    this.name = 'DbServerError'
  }
}

/** 값 하나를 보낼 수 있는 모양으로 */
export function cell(v: unknown): Cell {
  if (v === null || v === undefined) return null
  if (typeof v === 'string') return v.length > MAX_CELL ? v.slice(0, MAX_CELL) + '…' : v
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v)
  if (typeof v === 'boolean') return v
  if (typeof v === 'bigint') return v.toString()
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().replace('T', ' ').replace(/\.000Z$|Z$/, '')
  if (v instanceof Uint8Array) {
    const hex = Buffer.from(v.subarray(0, MAX_BINARY)).toString('hex')
    return `0x${hex}${v.length > MAX_BINARY ? '…' : ''}`
  }
  try {
    const s = JSON.stringify(v)
    return s.length > MAX_CELL ? s.slice(0, MAX_CELL) + '…' : s
  } catch {
    return String(v)
  }
}

/** 행을 모으는 그릇. maxRows를 넘으면 세기만 한다 */
export class Collector {
  sets: ResultSet[] = []
  cur?: ResultSet
  constructor(private readonly maxRows: number) {}
  start(columns: string[], types: string[]): void {
    this.cur = { columns, types, rows: [], total: 0, truncated: false }
    this.sets.push(this.cur)
  }
  /** 행 하나. HARD_ROWS를 넘으면 false(멈춰야 한다) */
  row(values: unknown[]): boolean {
    const c = this.cur
    if (!c) return true
    c.total++
    if (c.rows.length < this.maxRows) c.rows.push(values.map(cell))
    else c.truncated = true
    return c.total < HARD_ROWS
  }
  affected(n: number | undefined): void {
    if (this.cur && this.cur.columns.length) {
      this.cur = undefined
      return
    }
    if (typeof n === 'number' && n >= 0) this.sets.push({ columns: [], types: [], rows: [], total: 0, truncated: false, affected: n })
    this.cur = undefined
  }
}

// ---------------- SSH 터널 ----------------

export interface Tunnel {
  host: string
  port: number
  /** 연결 하나를 받아들일 준비(다른 프로그램이 이 포트에 붙지 못하게 받을 수만큼만 받는다) */
  expect(): void
  close(): void
  /** 서버 키 지문(SHA256, base64) */
  hostKey: string
}

export async function openTunnel(s: StoredSource, sec: Secrets): Promise<Tunnel> {
  const ssh = s.ssh!
  const { Client } = await import('ssh2')
  const client = new Client()
  let seen = ''
  let mismatch = false
  const privateKey = ssh.auth === 'key' && ssh.keyPath ? readKey(ssh.keyPath) : undefined
  await new Promise<void>((resolve, reject) => {
    client
      .once('ready', () => resolve())
      .once('error', (e: Error & { level?: string }) => reject(mismatch ? new DbServerError('ssh host key changed', 'SSH_HOSTKEY', 'connect') : new DbServerError(`SSH: ${e.message}`, e.level === 'client-authentication' ? 'SSH_AUTH' : 'SSH', 'connect')))
      .connect({
        host: ssh.host,
        port: ssh.port,
        username: ssh.user,
        ...(ssh.auth === 'password' ? { password: sec.sshPassword ?? '' } : { privateKey, ...(sec.sshPassphrase ? { passphrase: sec.sshPassphrase } : {}) }),
        readyTimeout: CONNECT_TIMEOUT,
        keepaliveInterval: 30_000,
        hostVerifier: (key: Buffer) => {
          seen = createHash('sha256').update(key).digest('base64')
          if (ssh.hostKey && ssh.hostKey !== seen) {
            mismatch = true
            return false
          }
          return true
        },
      })
  })
  let allow = 0
  const sockets = new Set<Socket>()
  const server: Server = createServer((sock) => {
    if (allow <= 0) {
      sock.destroy()
      return
    }
    allow--
    sockets.add(sock)
    sock.on('close', () => sockets.delete(sock))
    client.forwardOut('127.0.0.1', 0, s.host, s.port, (err, stream) => {
      if (err) {
        sock.destroy()
        return
      }
      sock.pipe(stream).pipe(sock)
      stream.on('close', () => sock.destroy())
      sock.on('close', () => stream.destroy())
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (server.address() as { port: number }).port
  let closed = false
  return {
    host: '127.0.0.1',
    port,
    hostKey: seen,
    expect: () => {
      allow++
    },
    close: () => {
      if (closed) return
      closed = true
      for (const sock of sockets) sock.destroy()
      server.close()
      client.end()
    },
  }
}

function readKey(path: string): Buffer {
  try {
    return readFileSync(path.replace(/^~(?=[/\\])/, process.env.HOME ?? process.env.USERPROFILE ?? '~'))
  } catch (e) {
    throw new DbServerError(`SSH key file: ${(e as NodeJS.ErrnoException).code ?? 'unreadable'}`, 'SSH_KEY', 'connect')
  }
}

// ---------------- 연결 ----------------

export interface Endpoint {
  host: string
  port: number
  /** SSH 터널이면 TLS 이름 확인에 쓸 원래 이름 */
  servername?: string
  tunnel?: Tunnel
}

export async function connect(s: StoredSource, sec: Secrets, ep: Endpoint): Promise<Conn> {
  ep.tunnel?.expect()
  if (isInflux(s.kind)) return connectInflux(s, sec, ep)
  if (s.kind === 'postgres') return connectPg(s, sec, ep)
  if (s.kind === 'mysql') return connectMy(s, sec, ep)
  return connectMs(s, sec, ep)
}

const tls = (s: StoredSource, ep: Endpoint) => ({ rejectUnauthorized: s.ssl === 'verify', ...(s.sslCa ? { ca: s.sslCa } : {}), ...(ep.servername ? { servername: ep.servername } : {}) })

// ---- PostgreSQL ----
async function connectPg(s: StoredSource, sec: Secrets, ep: Endpoint): Promise<Conn> {
  const pg = (await import('pg')).default
  // 날짜·시각은 서버가 준 글 그대로(시간대 바꿈 없이)
  const RAW = new Set([1082, 1083, 1114, 1184, 1266, 1186])
  const types = { getTypeParser: (oid: number, format?: 'text' | 'binary') => (RAW.has(oid) ? (v: string) => v : pg.types.getTypeParser(oid, format as 'text')) }
  const cfg = {
    host: ep.host,
    port: ep.port,
    user: s.user,
    password: sec.password ?? '',
    database: s.database || undefined,
    ssl: s.ssl === 'off' ? false : tls(s, ep),
    connectionTimeoutMillis: CONNECT_TIMEOUT,
    application_name: 'Krillspace',
    types,
  }
  const client = new pg.Client(cfg)
  let closed = false
  client.on('error', () => {
    closed = true
  })
  client.on('end', () => {
    closed = true
  })
  try {
    await client.connect()
    // 검사기가 읽는 방식과 같게: 문자열의 \는 글자 그대로
    await client.query('SET standard_conforming_strings = on')
  } catch (e) {
    void client.end().catch(() => undefined)
    throw toServerError(e, 'connect')
  }
  const info = await client.query<{ v: string; s: string | null }>('SELECT version() AS v, current_schema() AS s')
  const pid = (client as unknown as { processID?: number }).processID
  const conn: Conn = {
    kind: 'postgres',
    info: { version: info.rows[0]?.v ?? '', defaultSchema: info.rows[0]?.s ?? 'public' },
    get closed() {
      return closed
    },
    exec: (sql, o) =>
      new Promise((resolve, reject) => {
        const col = new Collector(o.maxRows)
        let stopped = false
        const q = new pg.Query({ text: sql, rowMode: 'array' } as never)
        let started = false
        q.on('row', (row: unknown[], result?: { fields?: { name: string; dataTypeID: number }[] }) => {
          if (!started || !col.cur) {
            started = true
            const f = result?.fields ?? []
            col.start(
              f.map((x) => x.name),
              f.map((x) => String(x.dataTypeID)),
            )
          }
          if (!col.row(row) && !stopped) {
            stopped = true
            void conn.cancel()
          }
        })
        q.on('end', (r: { fields?: { name: string; dataTypeID: number }[]; rowCount: number | null; command?: string }) => {
          // 행이 없는 조회도 열은 보인다
          if (!started && r.fields?.length) {
            col.start(
              r.fields.map((x) => x.name),
              r.fields.map((x) => String(x.dataTypeID)),
            )
          } else if (!r.fields?.length) col.affected(r.rowCount ?? undefined)
          resolve(col.sets)
        })
        q.on('error', (e: Error) => (stopped ? resolve(col.sets) : reject(toServerError(e))))
        client.query(q as never)
      }),
    cancel: async () => {
      if (closed || !pid) return
      // 다른 연결로 멈춰 달라고 한다(같은 계정이면 된다)
      ep.tunnel?.expect()
      const c2 = new pg.Client({ ...cfg, types: undefined })
      try {
        await c2.connect()
        await c2.query('SELECT pg_cancel_backend($1)', [pid])
      } catch {
        // 멈추지 못하면 시간 제한이나 연결 닫기로 끝난다
      } finally {
        void c2.end().catch(() => undefined)
      }
    },
    close: () => {
      closed = true
      void client.end().catch(() => undefined)
    },
  }
  return conn
}

// ---- MySQL·MariaDB ----
async function connectMy(s: StoredSource, sec: Secrets, ep: Endpoint): Promise<Conn> {
  const mysql = await import('mysql2')
  const cfg = {
    host: ep.host,
    port: ep.port,
    user: s.user,
    password: sec.password ?? '',
    database: s.database || undefined,
    ssl: s.ssl === 'off' ? undefined : tls(s, ep),
    connectTimeout: CONNECT_TIMEOUT,
    charset: 'utf8mb4',
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    // 한 번에 문장 하나만, 서버가 이 컴퓨터의 파일을 달라고 해도 주지 않는다
    multipleStatements: false,
    flags: ['-LOCAL_FILES', '-MULTI_STATEMENTS'],
  }
  const c = mysql.createConnection(cfg)
  let closed = false
  c.on('error', () => {
    closed = true
  })
  c.on('end', () => {
    closed = true
  })
  const q = <T>(sql: string) =>
    new Promise<T>((resolve, reject) => {
      c.query(sql, (e: unknown, r: unknown) => (e ? reject(e) : resolve(r as T)))
    })
  try {
    await new Promise<void>((resolve, reject) => c.connect((e) => (e ? reject(e) : resolve())))
    // 검사기가 읽는 방식과 같게: 문자열의 \는 벗김 문자, "…"는 문자열
    await q("SET SESSION sql_mode = REPLACE(REPLACE(@@SESSION.sql_mode, 'NO_BACKSLASH_ESCAPES', ''), 'ANSI_QUOTES', '')")
  } catch (e) {
    c.destroy()
    throw toServerError(e, 'connect')
  }
  const info = await q<{ v: string; s: string | null }[]>('SELECT VERSION() AS v, DATABASE() AS s')
  const conn: Conn = {
    kind: 'mysql',
    info: { version: info[0]?.v ?? '', defaultSchema: info[0]?.s ?? '' },
    get closed() {
      return closed
    },
    exec: (sql, o) =>
      new Promise((resolve, reject) => {
        const col = new Collector(o.maxRows)
        let stopped = false
        const query = c.query({ sql, rowsAsArray: true })
        query.on('fields', (fields: { name: string; columnType?: number }[]) => col.start(fields.map((f) => f.name), fields.map((f) => String(f.columnType ?? ''))))
        query.on('result', (r: unknown) => {
          if (Array.isArray(r)) {
            if (!col.row(r) && !stopped) {
              stopped = true
              void conn.cancel()
            }
          } else col.affected((r as { affectedRows?: number }).affectedRows)
        })
        query.on('error', (e: Error) => (stopped ? resolve(col.sets) : reject(toServerError(e))))
        query.on('end', () => resolve(col.sets))
      }),
    cancel: async () => {
      if (closed) return
      ep.tunnel?.expect()
      const c2 = mysql.createConnection(cfg)
      try {
        await new Promise<void>((resolve, reject) => c2.connect((e) => (e ? reject(e) : resolve())))
        await new Promise<void>((resolve) => c2.query(`KILL QUERY ${Number(c.threadId)}`, () => resolve()))
      } catch {
        // 멈추지 못하면 시간 제한이나 연결 닫기로 끝난다
      } finally {
        c2.destroy()
      }
    },
    close: () => {
      closed = true
      c.destroy()
    },
  }
  return conn
}

// ---- MSSQL ----
async function connectMs(s: StoredSource, sec: Secrets, ep: Endpoint): Promise<Conn> {
  const { Connection, Request } = await import('tedious')
  const c = new Connection({
    server: ep.host,
    authentication: { type: 'default', options: { userName: s.user, password: sec.password ?? '' } },
    options: {
      ...(s.instance && !ep.tunnel ? { instanceName: s.instance } : { port: ep.port }),
      ...(s.database ? { database: s.database } : {}),
      encrypt: s.ssl !== 'off',
      trustServerCertificate: s.ssl !== 'verify',
      ...(ep.servername ? { serverName: ep.servername } : {}),
      ...(s.sslCa ? { cryptoCredentialsDetails: { ca: s.sslCa } } : {}),
      connectTimeout: CONNECT_TIMEOUT,
      requestTimeout: 0,
      rowCollectionOnRequestCompletion: false,
      rowCollectionOnDone: false,
      useColumnNames: false,
      useUTC: true,
      appName: 'Krillspace',
    },
  })
  let closed = false
  c.on('end', () => {
    closed = true
  })
  c.on('error', () => {
    closed = true
  })
  await new Promise<void>((resolve, reject) =>
    c.connect((e) => {
      if (e) {
        c.close()
        reject(toServerError(e, 'connect'))
      } else resolve()
    }),
  )
  let busy: Promise<unknown> = Promise.resolve()
  const run = (sql: string, maxRows: number) =>
    new Promise<ResultSet[]>((resolve, reject) => {
      const col = new Collector(maxRows)
      let stopped = false
      const r = new Request(sql, (e) => {
        if (e && !stopped) reject(toServerError(e))
        else resolve(col.sets)
      })
      r.on('columnMetadata', (cols) => {
        const list = Array.isArray(cols) ? cols : Object.values(cols)
        col.start(
          list.map((x) => x.colName),
          list.map((x) => x.type?.name ?? ''),
        )
      })
      r.on('row', (cols: { value: unknown }[]) => {
        if (!col.row(cols.map((x) => x.value)) && !stopped) {
          stopped = true
          c.cancel()
        }
      })
      const done = (rowCount: number | undefined) => col.affected(rowCount)
      r.on('done', done)
      r.on('doneInProc', done)
      c.execSqlBatch(r)
    })
  const exec = (sql: string, maxRows: number) => {
    const p = busy.then(() => run(sql, maxRows))
    busy = p.catch(() => undefined)
    return p
  }
  const info = await exec("SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(64)) + ' ' + CAST(SERVERPROPERTY('Edition') AS nvarchar(128)), SCHEMA_NAME()", 1)
  const row = info.find((x) => x.rows.length)?.rows[0] ?? []
  return {
    kind: 'mssql',
    info: { version: String(row[0] ?? ''), defaultSchema: String(row[1] ?? 'dbo') },
    get closed() {
      return closed
    },
    exec: (sql, o) => exec(sql, o.maxRows),
    cancel: async () => {
      if (!closed) c.cancel()
    },
    close: () => {
      closed = true
      c.close()
    },
  }
}

/** 드라이버 오류를 DB 서버의 글로. 연결 단계의 네트워크 오류는 그 코드도 */
export function toServerError(e: unknown, stage: 'connect' | 'query' = 'query'): DbServerError {
  if (e instanceof DbServerError) return e
  const x = e as { message?: string; code?: string | number; number?: number; errno?: number; errors?: { message?: string }[] }
  // AggregateError(여러 주소에 붙어 본 것)는 첫 오류의 글
  const msg = x?.message || x?.errors?.[0]?.message || String(e)
  const code = x?.code ?? x?.number ?? x?.errno
  return new DbServerError(msg.slice(0, 2000), code === undefined ? undefined : String(code), stage)
}
