// InfluxDB 데이터 소스: 1.x(InfluxQL)와 2.x(Flux). 둘 다 HTTP로 붙는다(SSH 터널이면 터널의 포트로).
//
// 조회만 통과시키는 것은 SQL과 같게 두 겹이다.
// - 1.x: 검사(SELECT·SHOW·EXPLAIN만, INTO는 어디에도 없어야)와, 조회를 GET으로만 보내는 것(1.x 서버는 GET으로 온 쓰기 질의를 거절한다).
//   사용자가 쿼리 칸에서 직접 쓴 글(db.execute)만 POST로 보낸다.
// - 2.x: Flux 검사(쓰는 함수 to·wideTo, 밖으로 나가는 패키지 import, 다른 서버를 가리키는 host·token 인자를 막음).
//   2.x는 DB 쪽에서 읽기 전용을 강제할 수 없으므로 화면이 읽기 전용 토큰(버킷 읽기 권한만)을 쓰도록 안내한다.
// 2.x의 연결 정보: user = 조직(org), password = API 토큰, database = 기본 버킷(비워도 된다).
// 결과는 SQL처럼 표(ResultSet)로 바꾼다. 1.x는 series마다 tag 열을 앞에 붙이고, 2.x는 annotated CSV의 표들을 머리글이 같으면 하나로 합친다.

import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { Collector, DbServerError, type Conn, type Endpoint, type ResultSet } from './drivers'
import type { DbColumn, DbObject } from './meta'
import type { DbKind, Secrets, StoredSource } from './sources'

export type InfluxKind = 'influx1' | 'influx2'
export const isInflux = (k: DbKind | string): k is InfluxKind => k === 'influx1' || k === 'influx2'

const CONNECT_TIMEOUT = 20_000
/** 받는 글의 가장 큰 크기. 넘으면 그때까지의 행만 쓰고(2.x) 멈춘다 */
const MAX_BODY = 64 * 1024 * 1024

// ---------------- 검사 ----------------

export interface InfluxToken {
  kind: 'word' | 'string' | 'ident' | 'regex' | 'number' | 'punct'
  /** word는 대문자(InfluxQL)나 그대로(Flux) */
  text: string
  start: number
  end: number
}

export type InfluxCheck =
  | { ok: true; statements: { sql: string }[] }
  | { ok: false; statement: number; word: string; reason: 'parse' | 'empty' | 'influx' }

// InfluxQL에서 피연산자 뒤가 아닌 /는 정규식이다(FROM /cpu.+/, =~ /a/, SELECT /l/)
const QL_NOT_OPERAND = new Set(['SELECT', 'FROM', 'BY', 'WHERE', 'AND', 'OR', 'ON', 'WITH', 'KEY', 'MEASUREMENT', 'DISTINCT', 'NOT'])

/** InfluxQL을 낱말로 나눈다. 닫히지 않은 따옴표·주석·정규식이면 undefined */
export function tokenizeInfluxQL(q: string): InfluxToken[] | undefined {
  const out: InfluxToken[] = []
  let i = 0
  const operand = () => {
    const p = out[out.length - 1]
    if (!p) return false
    if (p.kind === 'punct') return p.text === ')'
    if (p.kind === 'word') return !QL_NOT_OPERAND.has(p.text)
    return true
  }
  while (i < q.length) {
    const c = q[i]!
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (c === '-' && q[i + 1] === '-') {
      const e = q.indexOf('\n', i)
      i = e < 0 ? q.length : e + 1
      continue
    }
    if (c === '/' && q[i + 1] === '*') {
      const e = q.indexOf('*/', i + 2)
      if (e < 0) return undefined
      i = e + 2
      continue
    }
    if (c === "'" || c === '"' || (c === '/' && !operand())) {
      let j = i + 1
      while (j < q.length && q[j] !== c) j += q[j] === '\\' ? 2 : 1
      if (j >= q.length) return undefined
      out.push({ kind: c === "'" ? 'string' : c === '"' ? 'ident' : 'regex', text: q.slice(i + 1, j), start: i, end: j + 1 })
      i = j + 1
      continue
    }
    const w = /^[A-Za-z_][A-Za-z0-9_]*/.exec(q.slice(i, i + 256))
    if (w) {
      out.push({ kind: 'word', text: w[0].toUpperCase(), start: i, end: i + w[0].length })
      i += w[0].length
      continue
    }
    const n = /^[0-9][0-9.]*(?:[eE][+-]?[0-9]+)?[a-zµ]*/.exec(q.slice(i, i + 64))
    if (n) {
      out.push({ kind: 'number', text: n[0], start: i, end: i + n[0].length })
      i += n[0].length
      continue
    }
    const two = q.slice(i, i + 2)
    const p = ['=~', '!~', '<>', '!=', '<=', '>=', '::'].includes(two) ? two : c
    out.push({ kind: 'punct', text: p, start: i, end: i + p.length })
    i += p.length
  }
  return out
}

/** InfluxQL에서 조회가 아닌 것. 따옴표 없이 쓰면 이름이 될 수 없는 낱말이라 어디에 있든 막는다 */
const QL_BLOCK = new Set(['INTO', 'DROP', 'DELETE', 'CREATE', 'ALTER', 'GRANT', 'REVOKE', 'KILL', 'SET', 'INSERT'])
const QL_START = new Set(['SELECT', 'SHOW', 'EXPLAIN'])

/** InfluxQL 조회만 통과(SELECT·SHOW·EXPLAIN, INTO 없이). 문장은 ;로 나눈다 */
export function checkInfluxQL(q: string): InfluxCheck {
  const toks = tokenizeInfluxQL(q)
  if (!toks) return { ok: false, statement: 1, word: 'QUOTE', reason: 'parse' }
  const statements: { sql: string }[] = []
  let from = 0
  let no = 0
  const flush = (end: number, part: InfluxToken[]): InfluxCheck | undefined => {
    if (!part.length) return undefined
    no++
    const first = part[0]!
    if (first.kind !== 'word' || !QL_START.has(first.text)) return { ok: false, statement: no, word: first.text.slice(0, 40), reason: 'influx' }
    const bad = part.find((t) => t.kind === 'word' && QL_BLOCK.has(t.text))
    if (bad) return { ok: false, statement: no, word: bad.text, reason: 'influx' }
    statements.push({ sql: q.slice(first.start, end).trim() })
    return undefined
  }
  let part: InfluxToken[] = []
  for (const t of toks) {
    if (t.kind === 'punct' && t.text === ';') {
      const r = flush(t.start, part)
      if (r) return r
      part = []
      from = t.end
      continue
    }
    part.push(t)
  }
  const r = flush(part.length ? part[part.length - 1]!.end : from, part)
  if (r) return r
  if (!statements.length) return { ok: false, statement: 1, word: '', reason: 'empty' }
  return { ok: true, statements }
}

const FLUX_KEYWORDS = new Set(['and', 'or', 'not', 'return', 'if', 'then', 'else', 'import', 'package', 'exists', 'option', 'builtin', 'testcase'])

/** Flux를 낱말로 나눈다. 문자열 안의 ${...}은 코드로 다시 나눈다. 닫히지 않은 따옴표·정규식이면 undefined */
export function tokenizeFlux(q: string, base = 0, depth = 0): InfluxToken[] | undefined {
  if (depth > 8) return undefined
  const out: InfluxToken[] = []
  let i = 0
  const operand = () => {
    const p = out[out.length - 1]
    if (!p) return false
    if (p.kind === 'punct') return p.text === ')' || p.text === ']' || p.text === '}'
    if (p.kind === 'word') return !FLUX_KEYWORDS.has(p.text)
    return true
  }
  while (i < q.length) {
    const c = q[i]!
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (c === '/' && q[i + 1] === '/') {
      const e = q.indexOf('\n', i)
      i = e < 0 ? q.length : e + 1
      continue
    }
    if (c === '"') {
      // 문자열: \로 벗기고, ${ ... }는 코드(중괄호 짝을 센다)
      let j = i + 1
      let text = ''
      while (j < q.length && q[j] !== '"') {
        if (q[j] === '\\') {
          text += q.slice(j, j + 2)
          j += 2
          continue
        }
        if (q[j] === '$' && q[j + 1] === '{') {
          let k = j + 2
          let level = 1
          // 안쪽의 문자열은 그대로 건너뛴다(그 안의 }는 세지 않는다)
          while (k < q.length && level > 0) {
            if (q[k] === '"') {
              k++
              while (k < q.length && q[k] !== '"') k += q[k] === '\\' ? 2 : 1
            } else if (q[k] === '{') level++
            else if (q[k] === '}') level--
            k++
          }
          if (level > 0) return undefined
          const inner = tokenizeFlux(q.slice(j + 2, k - 1), base + j + 2, depth + 1)
          if (!inner) return undefined
          out.push(...inner)
          text += q.slice(j, k)
          j = k
          continue
        }
        text += q[j]
        j++
      }
      if (j >= q.length) return undefined
      out.push({ kind: 'string', text, start: base + i, end: base + j + 1 })
      i = j + 1
      continue
    }
    if (c === '/' && !operand()) {
      let j = i + 1
      while (j < q.length && q[j] !== '/' && q[j] !== '\n') j += q[j] === '\\' ? 2 : 1
      if (j >= q.length || q[j] !== '/') return undefined
      out.push({ kind: 'regex', text: q.slice(i + 1, j), start: base + i, end: base + j + 1 })
      i = j + 1
      continue
    }
    const w = /^[A-Za-z_][A-Za-z0-9_]*/.exec(q.slice(i, i + 256))
    if (w) {
      out.push({ kind: 'word', text: w[0], start: base + i, end: base + i + w[0].length })
      i += w[0].length
      continue
    }
    const n = /^[0-9][0-9.]*(?:[a-zA-Zµ]+[0-9]*)*/.exec(q.slice(i, i + 64))
    if (n) {
      out.push({ kind: 'number', text: n[0], start: base + i, end: base + i + n[0].length })
      i += n[0].length
      continue
    }
    const two = q.slice(i, i + 2)
    const p = ['=~', '!~', '|>', '<-', '==', '!=', '<=', '>=', '=>'].includes(two) ? two : c
    out.push({ kind: 'punct', text: p, start: base + i, end: base + i + p.length })
    i += p.length
  }
  return out
}

/** 읽기만 하는(밖으로 나가지 않는) Flux 패키지. 이 밖의 import는 막는다(http, sql, csv, secrets, 알림 보내기 등) */
export const FLUX_IMPORTS = new Set([
  'array',
  'date',
  'date/boundaries',
  'dict',
  'experimental',
  'experimental/aggregate',
  'experimental/array',
  'experimental/geo',
  'experimental/table',
  'influxdata/influxdb',
  'influxdata/influxdb/schema',
  'influxdata/influxdb/v1',
  'interpolate',
  'join',
  'math',
  'regexp',
  'strings',
  'timezone',
  'types',
  'universe',
])
/** 데이터를 쓰는 함수. 함수 값으로 넘겨 다른 이름으로 부를 수 있으므로 부르지 않아도 이름이 나오면 막는다(열 이름이면 r["to"]로) */
const FLUX_WRITE = new Set(['to', 'wideTo'])
/** 다른 서버에 붙게 하는 인자(from·buckets·schema.* 등) */
const FLUX_REMOTE = new Set(['host', 'token'])

/** Flux 조회만 통과. 스크립트 하나가 한 단위 */
export function checkFlux(q: string): InfluxCheck {
  const toks = tokenizeFlux(q)
  if (!toks) return { ok: false, statement: 1, word: 'QUOTE', reason: 'parse' }
  if (!toks.length) return { ok: false, statement: 1, word: '', reason: 'empty' }
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!
    if (t.kind !== 'word') continue
    if (t.text === 'import') {
      // import "패키지" 또는 import 별명 "패키지"
      const s = toks[i + 1]?.kind === 'string' ? toks[i + 1] : toks[i + 2]?.kind === 'string' ? toks[i + 2] : undefined
      if (!s || !FLUX_IMPORTS.has(s.text)) return { ok: false, statement: 1, word: (s?.text ?? 'import').slice(0, 60), reason: 'influx' }
      continue
    }
    if (FLUX_WRITE.has(t.text)) return { ok: false, statement: 1, word: `${t.text}()`, reason: 'influx' }
    // 함수 부르기의 이름 붙은 인자(깊이 1)에 host·token이 있으면 막는다
    if (toks[i + 1]?.kind === 'punct' && toks[i + 1]!.text === '(') {
      let level = 0
      for (let k = i + 1; k < toks.length; k++) {
        const x = toks[k]!
        if (x.kind === 'punct' && ['(', '[', '{'].includes(x.text)) level++
        else if (x.kind === 'punct' && [')', ']', '}'].includes(x.text)) {
          level--
          if (level === 0) break
        } else if (level === 1 && x.kind === 'word' && FLUX_REMOTE.has(x.text) && toks[k + 1]?.kind === 'punct' && toks[k + 1]!.text === ':') {
          return { ok: false, statement: 1, word: `${x.text}:`, reason: 'influx' }
        }
      }
    }
  }
  return { ok: true, statements: [{ sql: q.trim() }] }
}

export function checkInflux(q: string, kind: InfluxKind): InfluxCheck {
  return kind === 'influx1' ? checkInfluxQL(q) : checkFlux(q)
}

/** 쿼리 칸에서 직접 실행할 단위(1.x는 문장, 2.x는 스크립트 하나). 읽지 못하면 undefined */
export function splitInflux(q: string, kind: InfluxKind): { sql: string; no: number }[] | undefined {
  if (kind === 'influx2') return q.trim() ? [{ sql: q.trim(), no: 1 }] : []
  const toks = tokenizeInfluxQL(q)
  if (!toks) return undefined
  const out: { sql: string; no: number }[] = []
  let part: InfluxToken[] = []
  const flush = () => {
    if (part.length) out.push({ sql: q.slice(part[0]!.start, part[part.length - 1]!.end).trim(), no: out.length + 1 })
    part = []
  }
  for (const t of toks) {
    if (t.kind === 'punct' && t.text === ';') flush()
    else part.push(t)
  }
  flush()
  return out
}

/** 쿼리 칸에서 실행하기 전에 확인을 받을 것: 1.x의 DROP·DELETE·REVOKE·KILL, 2.x의 쓰기(to, wideTo) */
export function influxRisky(q: string, kind: InfluxKind): string[] {
  if (kind === 'influx1') {
    const toks = tokenizeInfluxQL(q) ?? []
    return [...new Set(toks.filter((t) => t.kind === 'word' && ['DROP', 'DELETE', 'REVOKE', 'KILL'].includes(t.text)).map((t) => t.text))]
  }
  const toks = tokenizeFlux(q) ?? []
  return [...new Set(toks.filter((t) => t.kind === 'word' && FLUX_WRITE.has(t.text)).map((t) => `${t.text}()`))]
}

// ---------------- 이름 감싸기 ----------------

/** InfluxQL 이름 */
export const qlIdent = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
/** InfluxQL 문자열 */
export const qlString = (s: string): string => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
/** Flux 문자열 */
export const fluxString = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$\{/g, '\\${')}"`

// ---------------- 연결 ----------------

interface HttpResult {
  status: number
  headers: IncomingMessage['headers']
  body: string
  /** MAX_BODY에서 멈췄다 */
  cut: boolean
}

export async function connectInflux(s: StoredSource, sec: Secrets, ep: Endpoint): Promise<Conn> {
  const kind = s.kind as InfluxKind
  const tls = s.ssl !== 'off'
  const running = new Set<AbortController>()
  let closed = false

  /** 요청 하나. onData가 있으면 받는 대로 넘긴다(false를 돌려주면 멈춘다) */
  const call = (method: 'GET' | 'POST', path: string, o: { headers?: Record<string, string>; body?: string; timeoutMs?: number; onData?: (chunk: string) => boolean } = {}): Promise<HttpResult> =>
    new Promise((resolve, reject) => {
      const ac = new AbortController()
      running.add(ac)
      const timer = o.timeoutMs ? setTimeout(() => ac.abort(), o.timeoutMs) : undefined
      const done = () => {
        running.delete(ac)
        if (timer) clearTimeout(timer)
      }
      const opts = {
        method,
        host: ep.host,
        port: ep.port,
        path,
        signal: ac.signal,
        headers: { 'User-Agent': 'Krillspace', ...(o.body !== undefined ? { 'Content-Length': String(Buffer.byteLength(o.body)) } : {}), ...o.headers },
        ...(tls ? { rejectUnauthorized: s.ssl === 'verify', ...(s.sslCa ? { ca: s.sslCa } : {}), servername: ep.servername ?? (/^[\d.:]+$/.test(ep.host) ? undefined : ep.host) } : {}),
      }
      const req = (tls ? httpsRequest : httpRequest)(opts, (res) => {
        res.setEncoding('utf8')
        let body = ''
        let size = 0
        let cut = false
        // 오류 응답(400 이상)은 본문을 모아 오류 글로 쓴다
        const stream = o.onData && (res.statusCode ?? 0) < 400 ? o.onData : undefined
        res.on('data', (chunk: string) => {
          if (cut) return
          size += chunk.length
          if (stream) {
            if (!stream(chunk) || size > MAX_BODY) {
              cut = true
              res.destroy()
              done()
              resolve({ status: res.statusCode ?? 0, headers: res.headers, body, cut })
            }
            return
          }
          if (size > MAX_BODY) {
            cut = true
            res.destroy()
            done()
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body, cut })
            return
          }
          body += chunk
        })
        res.on('end', () => {
          if (cut) return
          done()
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body, cut })
        })
        res.on('error', (e) => {
          if (cut) return
          done()
          reject(e)
        })
      })
      req.on('error', (e) => {
        done()
        reject(ac.signal.aborted ? new DbServerError('Stopped.', 'ABORTED') : e)
      })
      if (o.body !== undefined) req.write(o.body)
      req.end()
    })

  /** 응답의 오류 글(1.x {error}, 2.x {code, message}) */
  const httpError = (r: HttpResult, stage: 'connect' | 'query'): DbServerError => {
    let msg = r.body.slice(0, 2000)
    try {
      const j = JSON.parse(r.body) as { error?: string; message?: string }
      msg = j.error ?? j.message ?? msg
    } catch {
      // 글 그대로
    }
    return new DbServerError(msg || `HTTP ${r.status}`, String(r.status), stage)
  }

  const auth1 = (): Record<string, string> => (s.user ? { Authorization: `Basic ${Buffer.from(`${s.user}:${sec.password ?? ''}`).toString('base64')}` } : {})
  const auth2 = (): Record<string, string> => ({ Authorization: `Token ${sec.password ?? ''}` })

  // ---- 1.x ----
  const exec1 = async (q: string, o: { maxRows: number; write?: boolean }, stage: 'connect' | 'query' = 'query'): Promise<ResultSet[]> => {
    const params = new URLSearchParams({ q, chunked: 'true', chunk_size: '10000' })
    if (s.database) params.set('db', s.database)
    const col = new Collector(o.maxRows)
    /** statement_id → 결과 묶음(series의 열과 tag 열이 같으면 한 묶음) */
    const byStmt = new Map<number, Map<string, ResultSet>>()
    let buf = ''
    let stop = false
    let serverError: string | undefined
    const take = (line: string) => {
      if (!line.trim()) return
      let j: { results?: { statement_id?: number; series?: { name?: string; tags?: Record<string, string>; columns?: string[]; values?: unknown[][] }[]; error?: string }[]; error?: string }
      try {
        j = JSON.parse(line)
      } catch {
        return
      }
      if (j.error) serverError ??= j.error
      for (const r of j.results ?? []) {
        if (r.error) serverError ??= r.error
        const id = r.statement_id ?? 0
        let sets = byStmt.get(id)
        if (!sets) byStmt.set(id, (sets = new Map()))
        for (const se of r.series ?? []) {
          const tagKeys = Object.keys(se.tags ?? {}).sort()
          const cols = se.columns ?? []
          const key = `${se.name ?? ''}\0${tagKeys.join(',')}\0${cols.join(',')}`
          let set: ResultSet | undefined = sets.get(key)
          if (!set) {
            col.start([...tagKeys, ...cols], [...tagKeys.map(() => 'tag'), ...cols.map(() => '')])
            set = col.cur!
            // 여러 measurement를 한꺼번에 읽었으면(SELECT * FROM a, b) 이름 열을 앞에 둔다
            if (se.name !== undefined && [...sets.values()].length) set.columns.unshift('name'), set.types.unshift('')
            sets.set(key, set)
          }
          col.cur = set
          const named = set.columns[0] === 'name' && set.columns.length === tagKeys.length + cols.length + 1
          for (const v of se.values ?? []) {
            const row = [...(named ? [se.name ?? ''] : []), ...tagKeys.map((k) => se.tags![k] ?? null), ...v]
            if (!col.row(row)) {
              stop = true
              return
            }
          }
        }
      }
    }
    const r = await call(o.write ? 'POST' : 'GET', o.write ? '/query' : `/query?${params}`, {
      headers: { ...auth1(), Accept: 'application/json', ...(o.write ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      ...(o.write ? { body: params.toString() } : {}),
      ...(stage === 'connect' ? { timeoutMs: CONNECT_TIMEOUT } : {}),
      onData: (chunk) => {
        buf += chunk
        let nl = buf.indexOf('\n')
        while (nl >= 0) {
          take(buf.slice(0, nl))
          buf = buf.slice(nl + 1)
          if (stop) return false
          nl = buf.indexOf('\n')
        }
        return true
      },
    })
    if (r.status >= 400) throw httpError(r, stage)
    if (!stop && !r.cut) take(buf)
    if (serverError) throw new DbServerError(serverError, undefined, stage)
    if (r.cut || stop) for (const x of col.sets) x.truncated = true
    // 행을 돌려주지 않은 문장(결과 없는 SELECT·SHOW)도 빈 표 하나로
    return col.sets.length ? col.sets : [{ columns: [], types: [], rows: [], total: 0, truncated: false }]
  }

  // ---- 2.x ----
  const exec2 = async (q: string, o: { maxRows: number }, stage: 'connect' | 'query' = 'query'): Promise<ResultSet[]> => {
    const col = new Collector(o.maxRows)
    const parser = new FluxCsv(col)
    const r = await call('POST', `/api/v2/query?org=${encodeURIComponent(s.user)}`, {
      headers: { ...auth2(), Accept: 'application/csv', 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: q, type: 'flux', dialect: { header: true, annotations: ['datatype'], delimiter: ',' } }),
      ...(stage === 'connect' ? { timeoutMs: CONNECT_TIMEOUT } : {}),
      onData: (chunk) => parser.push(chunk),
    })
    if (r.status >= 400) throw httpError(r, stage)
    if (!r.cut && !parser.stopped) parser.end()
    if (parser.error) throw new DbServerError(parser.error, undefined, stage)
    if (r.cut || parser.stopped) for (const x of col.sets) x.truncated = true
    return col.sets.length ? col.sets : [{ columns: [], types: [], rows: [], total: 0, truncated: false }]
  }

  // 붙어 보기: 버전을 읽고, 계정(토큰)으로 질의가 되는지 본다
  let version = ''
  try {
    if (kind === 'influx1') {
      const p = await call('GET', '/ping', { timeoutMs: CONNECT_TIMEOUT })
      if (p.status >= 400 && p.status !== 401) throw httpError(p, 'connect')
      version = String(p.headers['x-influxdb-version'] ?? '')
      await exec1('SHOW DATABASES', { maxRows: 1 }, 'connect')
    } else {
      const h = await call('GET', '/health', { timeoutMs: CONNECT_TIMEOUT })
      try {
        version = String((JSON.parse(h.body) as { version?: string }).version ?? '')
      } catch {
        version = ''
      }
      if (!s.user) throw new DbServerError('Enter the organization (org) for InfluxDB 2.x.', 'ORG', 'connect')
      await exec2('buckets() |> limit(n: 1)', { maxRows: 1 }, 'connect')
    }
  } catch (e) {
    if (e instanceof DbServerError) throw new DbServerError(e.message, e.dbCode, 'connect')
    throw e
  }

  return {
    kind,
    info: { version: `InfluxDB ${version}`.trim(), defaultSchema: s.database },
    get closed() {
      return closed
    },
    exec: (q, o) => (kind === 'influx1' ? exec1(q, o) : exec2(q, o)),
    cancel: async () => {
      for (const ac of running) ac.abort()
    },
    close: () => {
      closed = true
      for (const ac of running) ac.abort()
    },
  }
}

// ---------------- 2.x의 annotated CSV ----------------

/** 받는 대로 줄을 읽어 표로 바꾼다. #datatype 줄 뒤의 머리글이 표의 열이다(result, table 열은 뺀다) */
export class FluxCsv {
  error?: string
  stopped = false
  private buf = ''
  private types: string[] = []
  private header?: string[]
  private keep: number[] = []
  private lastKey = ''

  constructor(private readonly col: Collector) {}

  push(chunk: string): boolean {
    this.buf += chunk
    for (;;) {
      const line = this.nextLine()
      if (line === undefined) break
      if (!this.line(line)) {
        this.stopped = true
        return false
      }
    }
    return true
  }

  end(): void {
    if (this.buf.trim()) this.line(this.buf.replace(/\r?\n$/, ''))
    this.buf = ''
  }

  /** 따옴표 안의 줄바꿈은 줄의 끝이 아니다 */
  private nextLine(): string | undefined {
    let quoted = false
    for (let i = 0; i < this.buf.length; i++) {
      const c = this.buf[i]
      if (c === '"') quoted = !quoted
      else if (c === '\n' && !quoted) {
        const line = this.buf.slice(0, i).replace(/\r$/, '')
        this.buf = this.buf.slice(i + 1)
        return line
      }
    }
    return undefined
  }

  private line(line: string): boolean {
    if (!line) {
      this.header = undefined
      return true
    }
    const cells = parseCsvLine(line)
    if (cells[0] === '#datatype') {
      this.types = cells
      this.header = undefined
      return true
    }
    if (cells[0]?.startsWith('#')) return true
    if (!this.header) {
      this.header = cells
      // 오류 표: ,error,reference
      if (cells[1] === 'error' && cells[2] === 'reference') return true
      this.keep = cells.map((_, i) => i).filter((i) => i > 0 && cells[i] !== 'result' && cells[i] !== 'table')
      const columns = this.keep.map((i) => cells[i]!)
      const key = columns.join('\0')
      if (key !== this.lastKey || !this.col.cur) {
        this.col.start(columns, this.keep.map((i) => this.types[i] ?? ''))
        this.lastKey = key
      }
      return true
    }
    if (this.header[1] === 'error' && this.header[2] === 'reference') {
      this.error = cells[1] || 'Flux error'
      return false
    }
    return this.col.row(this.keep.map((i) => fluxValue(cells[i] ?? '', this.types[i] ?? '')))
  }
}

function fluxValue(v: string, type: string): unknown {
  if (v === '') return null
  if (type === 'long' || type === 'double') {
    const n = Number(v)
    return Number.isFinite(n) && (type === 'double' || Number.isSafeInteger(n)) ? n : v
  }
  if (type === 'unsignedLong') {
    const n = Number(v)
    return Number.isSafeInteger(n) ? n : v
  }
  if (type === 'boolean') return v === 'true'
  return v
}

/** CSV 한 줄(따옴표 안의 ,와 ""를 안다) */
export function parseCsvLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (c === '"') quoted = false
      else cur += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      out.push(cur)
      cur = ''
    } else cur += c
  }
  out.push(cur)
  return out
}

// ---------------- 객체 목록·열 ----------------

/** 앱이 정한 질의를 돌리는 것(세션의 meta나 연결의 exec) */
export type InfluxRun = (qs: string[], maxRows?: number) => Promise<ResultSet[][]>

/** 시스템 데이터베이스·버킷(_internal, _monitoring, _tasks) */
const SYSTEM = /^_/
const SCHEMA = 'import "influxdata/influxdb/schema"\n'

/** 그 이름의 열(없으면 첫 열)에서 글 값들 */
function values(set: ResultSet | undefined, names: string[]): string[] {
  if (!set) return []
  let i = set.columns.findIndex((c) => names.includes(c))
  if (i < 0) i = 0
  return set.rows.map((r) => r[i]).filter((v): v is string => typeof v === 'string' && v !== '')
}

export function influxDatabasesQuery(kind: InfluxKind): string {
  return kind === 'influx1' ? 'SHOW DATABASES' : 'buckets() |> keep(columns: ["name"])'
}

/** 데이터베이스(1.x)나 버킷(2.x) 이름. 시스템 것은 뺀다 */
export function parseInfluxDatabases(sets: ResultSet[]): string[] {
  return sets
    .flatMap((s) => values(s, ['name']))
    .filter((n) => !SYSTEM.test(n))
    .slice(0, 2000)
}

/** 데이터베이스(버킷)를 스키마로, measurement를 테이블로 */
export async function influxObjects(kind: InfluxKind, database: string, run: InfluxRun): Promise<DbObject[]> {
  const dbs = database ? [database] : parseInfluxDatabases((await run([influxDatabasesQuery(kind)], 5000))[0] ?? []).slice(0, 100)
  const out: DbObject[] = []
  for (const db of dbs) {
    out.push({ schema: db, type: 'schema' })
    const q = kind === 'influx1' ? `SHOW MEASUREMENTS ON ${qlIdent(db)} LIMIT 20000` : `${SCHEMA}schema.measurements(bucket: ${fluxString(db)})`
    let names: string[]
    try {
      names = values((await run([q], 20_000))[0]?.[0], ['name', '_value'])
    } catch (e) {
      // 데이터베이스를 하나만 볼 때는 오류를 그대로, 여럿이면 읽을 수 없는 것만 건너뛴다
      if (dbs.length === 1) throw e
      continue
    }
    for (const n of [...new Set(names)].sort()) out.push({ schema: db, name: n, type: 'table' })
  }
  return out
}

/** measurement의 열: 시간, tag, field(1.x는 형식까지) */
export async function influxColumns(kind: InfluxKind, db: string, m: string, run: InfluxRun): Promise<DbColumn[]> {
  const qs =
    kind === 'influx1'
      ? [`SHOW TAG KEYS ON ${qlIdent(db)} FROM ${qlIdent(m)}`, `SHOW FIELD KEYS ON ${qlIdent(db)} FROM ${qlIdent(m)}`]
      : [`${SCHEMA}schema.measurementTagKeys(bucket: ${fluxString(db)}, measurement: ${fluxString(m)})`, `${SCHEMA}schema.measurementFieldKeys(bucket: ${fluxString(db)}, measurement: ${fluxString(m)})`]
  const [tagSets, fieldSets] = await run(qs, 20_000)
  const tags = values(tagSets?.[0], ['tagKey', '_value']).filter((t) => !t.startsWith('_'))
  const fieldSet = fieldSets?.[0]
  const fields: { name: string; type: string }[] = []
  if (fieldSet) {
    const ni = Math.max(0, fieldSet.columns.findIndex((c) => c === 'fieldKey' || c === '_value'))
    const ti = fieldSet.columns.indexOf('fieldType')
    for (const r of fieldSet.rows) if (typeof r[ni] === 'string') fields.push({ name: r[ni] as string, type: ti >= 0 && typeof r[ti] === 'string' ? (r[ti] as string) : 'field' })
  }
  if (!tags.length && !fields.length) return []
  return [
    { name: kind === 'influx1' ? 'time' : '_time', type: 'time', nullable: false, key: true },
    ...[...new Set(tags)].map((t) => ({ name: t, type: 'tag', nullable: true, comment: 'tag' })),
    ...fields.map((f) => ({ name: f.name, type: f.type, nullable: true, comment: kind === 'influx1' ? 'field' : 'field: rows have _field = this name and the value in _value' })),
  ]
}

/** "정의"로 보일 글: tag·field 목록과 읽는 예 */
export function influxDefinition(kind: InfluxKind, db: string, m: string, cols: DbColumn[]): string {
  const tags = cols.filter((c) => c.type === 'tag').map((c) => c.name)
  const fields = cols.filter((c) => c.comment?.startsWith('field')).map((c) => (kind === 'influx1' ? `${c.name} (${c.type})` : c.name))
  const head = [`-- measurement ${JSON.stringify(m)} in ${kind === 'influx1' ? 'database' : 'bucket'} ${JSON.stringify(db)}`, `-- tags: ${tags.join(', ') || '(none)'}`, `-- fields: ${fields.join(', ') || '(none)'}`]
  if (kind === 'influx1') return [...head, '', `SELECT * FROM ${qlIdent(m)} WHERE time > now() - 1h LIMIT 100`].join('\n')
  return [...head.map((l) => l.replace(/^-- /, '// ')), '', `from(bucket: ${fluxString(db)})`, '  |> range(start: -1h)', `  |> filter(fn: (r) => r._measurement == ${fluxString(m)})`, '  |> limit(n: 100)'].join('\n')
}

/** 이 계정이 쓸 수 있는가: 1.x는 관리자(SHOW USERS가 되면, 인증을 끈 서버도) true, 모르면 undefined. 2.x는 알 수 없다 */
export async function influxWritable(kind: InfluxKind, run: InfluxRun): Promise<boolean | undefined> {
  if (kind !== 'influx1') return undefined
  try {
    await run(['SHOW USERS'], 10)
    return true
  } catch {
    return undefined
  }
}
