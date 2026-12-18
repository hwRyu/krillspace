import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkFlux, checkInfluxQL, connectInflux, FluxCsv, influxColumns, influxDefinition, influxObjects, influxRisky, splitInflux, type InfluxCheck } from '../src/main/db/influx'
import { Collector, type Conn, type ResultSet } from '../src/main/db/drivers'
import { DbSessions } from '../src/main/db/session'
import type { DbSources, StoredSource } from '../src/main/db/sources'
import { makeLogger } from './helpers'

const ok = (r: InfluxCheck) => {
  if (!r.ok) throw new Error(`막힘: ${r.word} ${r.reason}`)
  return r.statements.map((s) => s.sql)
}
const no = (r: InfluxCheck) => {
  if (r.ok) throw new Error(`통과함: ${r.statements.map((s) => s.sql).join(' | ')}`)
  return r
}

describe('InfluxQL 검사', () => {
  it('SELECT·SHOW·EXPLAIN은 통과, 문장은 ;로 나눈다', () => {
    expect(ok(checkInfluxQL('SELECT mean("value") FROM "cpu" WHERE time > now() - 1h GROUP BY time(5m), "host"; SHOW MEASUREMENTS'))).toEqual(['SELECT mean("value") FROM "cpu" WHERE time > now() - 1h GROUP BY time(5m), "host"', 'SHOW MEASUREMENTS'])
    ok(checkInfluxQL('show tag keys from cpu'))
    ok(checkInfluxQL('EXPLAIN ANALYZE SELECT * FROM cpu LIMIT 1'))
    ok(checkInfluxQL('SELECT /^usage/ FROM /cpu.*/ WHERE host =~ /web[0-9]+/ AND region !~ /eu/'))
    ok(checkInfluxQL("SELECT value / 2 FROM cpu WHERE note = 'drop into delete' -- delete everything"))
    ok(checkInfluxQL('SELECT "into", "drop" FROM "delete"'))
  })
  it('쓰기와 바꾸기는 막는다: INTO, DROP, DELETE, CREATE, ALTER, GRANT, REVOKE, KILL, SET', () => {
    expect(no(checkInfluxQL('SELECT * INTO "copy" FROM cpu'))).toMatchObject({ reason: 'influx', word: 'INTO', statement: 1 })
    expect(no(checkInfluxQL('SELECT 1 FROM a; DROP MEASUREMENT cpu'))).toMatchObject({ word: 'DROP', statement: 2 })
    for (const q of ['DELETE FROM cpu', 'DROP DATABASE db', 'CREATE DATABASE x', 'ALTER RETENTION POLICY a ON b DURATION 1d', 'GRANT ALL TO bob', 'REVOKE ALL FROM bob', 'KILL QUERY 1', 'SET PASSWORD FOR bob = \'x\'', 'INSERT cpu value=1'])
      expect(no(checkInfluxQL(q)).reason).toBe('influx')
    expect(no(checkInfluxQL('EXPLAIN SELECT * INTO x FROM cpu')).word).toBe('INTO')
  })
  it('정규식·문자열 안의 따옴표에 속지 않는다(뒤에 숨긴 INTO를 찾는다)', () => {
    expect(no(checkInfluxQL("SELECT * FROM m WHERE a =~ /'/ ; SELECT * INTO x FROM m WHERE b = '/'")).word).toBe('INTO')
    expect(no(checkInfluxQL('SELECT * FROM m WHERE a = \'it\\\'s\' ; DROP DATABASE d')).word).toBe('DROP')
    expect(no(checkInfluxQL('SELECT * FROM m /* ; */ ; DELETE FROM m')).word).toBe('DELETE')
  })
  it('닫히지 않은 따옴표·주석은 parse, 빈 글은 empty', () => {
    expect(no(checkInfluxQL("SELECT * FROM m WHERE a = 'x")).reason).toBe('parse')
    expect(no(checkInfluxQL('SELECT 1 /* x')).reason).toBe('parse')
    expect(no(checkInfluxQL(' ; -- x')).reason).toBe('empty')
  })
})

describe('Flux 검사', () => {
  const read = 'from(bucket: "metrics")\n  |> range(start: -1h)\n  |> filter(fn: (r) => r._measurement == "cpu" and r.host =~ /web.*/)\n  |> aggregateWindow(every: 5m, fn: mean)\n  |> yield(name: "m")'
  it('읽기와 허락한 import는 통과', () => {
    ok(checkFlux(read))
    ok(checkFlux('import "influxdata/influxdb/schema"\nimport s "strings"\nschema.measurements(bucket: "b") |> map(fn: (r) => ({r with up: s.toUpper(v: r._value)}))'))
    ok(checkFlux('buckets()'))
    ok(checkFlux('x = 10 / 2\nfrom(bucket: "b") |> range(start: -1h) |> map(fn: (r) => ({r with host: r.host, v: r._value / 2.0, to2: r["to"]}))'))
  })
  it('쓰기 함수(to, wideTo)는 이름만 나와도 막는다(다른 이름으로 부르기 포함)', () => {
    expect(no(checkFlux(`${read}\n  |> to(bucket: "copy")`))).toMatchObject({ reason: 'influx', word: 'to()' })
    expect(no(checkFlux('import "experimental"\nfrom(bucket:"b") |> range(start:-1h) |> experimental.to(bucket: "x")')).word).toBe('to()')
    expect(no(checkFlux('f = to\nfrom(bucket:"b") |> range(start:-1h) |> f(bucket: "x")')).word).toBe('to()')
    expect(no(checkFlux('import "influxdata/influxdb"\ndata |> influxdb.wideTo(bucket: "x")')).word).toBe('wideTo()')
  })
  it('밖으로 나가는 import와 host·token 인자는 막는다', () => {
    for (const pkg of ['http', 'sql', 'csv', 'influxdata/influxdb/secrets', 'experimental/http/requests', 'slack', 'experimental/mqtt', 'socket', 'contrib/sranka/telegram']) {
      expect(no(checkFlux(`import "${pkg}"\nbuckets()`))).toMatchObject({ reason: 'influx', word: pkg })
      expect(no(checkFlux(`import x "${pkg}"\nbuckets()`)).word).toBe(pkg)
    }
    expect(no(checkFlux('from(bucket: "b", host: "https://other", token: "t") |> range(start: -1h)')).word).toBe('host:')
    expect(no(checkFlux('buckets(token: "t")')).word).toBe('token:')
    // 레코드 안의 host 키는 괜찮다
    ok(checkFlux('from(bucket: "b") |> range(start: -1h) |> map(fn: (r) => ({host: r.host}))'))
  })
  it('문자열의 ${...}은 코드로 보고, 정규식·문자열 안의 따옴표에 속지 않는다', () => {
    expect(no(checkFlux('x = "${to(bucket: "y")}"')).word).toBe('to()')
    expect(no(checkFlux('a = r =~ /"/\nb = to\nc = "x"')).word).toBe('to()')
    ok(checkFlux('a = "to() wideTo() import \\"http\\"" // to(bucket: "x")'))
    expect(no(checkFlux('a = "x')).reason).toBe('parse')
    expect(no(checkFlux('  // 주석만')).reason).toBe('empty')
  })
  it('쿼리 칸: 1.x는 문장으로 나누고 DROP·DELETE를 확인받는다, 2.x는 쓰기를 확인받는다', () => {
    expect(splitInflux('SELECT 1 FROM a; DROP MEASUREMENT a', 'influx1')).toEqual([
      { sql: 'SELECT 1 FROM a', no: 1 },
      { sql: 'DROP MEASUREMENT a', no: 2 },
    ])
    expect(influxRisky('SELECT 1 FROM a; DROP MEASUREMENT a; DELETE FROM b', 'influx1')).toEqual(['DROP', 'DELETE'])
    expect(influxRisky(`${read} |> to(bucket: "x")`, 'influx2')).toEqual(['to()'])
    expect(influxRisky(read, 'influx2')).toEqual([])
  })
})

describe('Flux annotated CSV', () => {
  it('표마다 머리글을 읽고, 머리글이 같으면 한 묶음으로 합친다(result·table 열은 뺀다)', () => {
    const col = new Collector(100)
    const p = new FluxCsv(col)
    const csv = [
      '#datatype,string,long,dateTime:RFC3339,double,string,boolean',
      ',result,table,_time,_value,host,ok',
      ',_result,0,2026-01-01T00:00:00Z,1.5,"web,1",true',
      ',_result,1,2026-01-01T00:01:00Z,2,web2,false',
      '',
      '#datatype,string,long,string',
      ',result,table,name',
      ',_result,0,"a ""q"""',
      '',
    ].join('\r\n')
    // 조각조각 받아도 같게
    for (let i = 0; i < csv.length; i += 7) p.push(csv.slice(i, i + 7))
    p.end()
    expect(col.sets.map((s) => ({ columns: s.columns, rows: s.rows }))).toEqual([
      {
        columns: ['_time', '_value', 'host', 'ok'],
        rows: [
          ['2026-01-01T00:00:00Z', 1.5, 'web,1', true],
          ['2026-01-01T00:01:00Z', 2, 'web2', false],
        ],
      },
      { columns: ['name'], rows: [['a "q"']] },
    ])
  })
  it('오류 표(,error,reference)는 오류로', () => {
    const p = new FluxCsv(new Collector(10))
    p.push('#datatype,string,string\n,error,reference\n,"type error: bad",\n')
    expect(p.error).toBe('type error: bad')
  })
})

// ---------------- 가짜 InfluxDB 서버 ----------------

interface Seen {
  method: string
  path: string
  auth?: string
  body: string
}

/** 1.x: /ping, /query(GET은 읽기만, chunked JSON). 2.x: /health, /api/v2/query(CSV) */
function fakeInflux(): Promise<{ server: Server; port: number; seen: Seen[] }> {
  const seen: Seen[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x')
      seen.push({ method: req.method ?? '', path: url.pathname, ...(req.headers.authorization ? { auth: req.headers.authorization } : {}), body })
      const json = (status: number, v: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(v))
      }
      if (url.pathname === '/ping') {
        res.writeHead(204, { 'X-Influxdb-Version': '1.8.10' })
        return res.end()
      }
      if (url.pathname === '/query') {
        if (req.headers.authorization !== `Basic ${Buffer.from('reader:pw').toString('base64')}`) return json(401, { error: 'authorization failed' })
        const q = req.method === 'POST' ? (new URLSearchParams(body).get('q') ?? '') : (url.searchParams.get('q') ?? '')
        // 1.x처럼: GET으로 온 쓰기 질의는 거절한다
        if (req.method === 'GET' && /^\s*(DROP|DELETE|CREATE|SELECT\s.*\sINTO\s)/i.test(q)) return json(405, { error: `${q.split(/\s/)[0]} query must use POST` })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        if (/^SHOW DATABASES/i.test(q)) return res.end(JSON.stringify({ results: [{ statement_id: 0, series: [{ name: 'databases', columns: ['name'], values: [['_internal'], ['telegraf']] }] }] }) + '\n')
        if (/^SHOW MEASUREMENTS/i.test(q)) return res.end(JSON.stringify({ results: [{ statement_id: 0, series: [{ name: 'measurements', columns: ['name'], values: [['mem'], ['cpu']] }] }] }) + '\n')
        if (/^SHOW TAG KEYS/i.test(q)) return res.end(JSON.stringify({ results: [{ statement_id: 0, series: [{ name: 'cpu', columns: ['tagKey'], values: [['host'], ['region']] }] }] }) + '\n')
        if (/^SHOW FIELD KEYS/i.test(q)) return res.end(JSON.stringify({ results: [{ statement_id: 0, series: [{ name: 'cpu', columns: ['fieldKey', 'fieldType'], values: [['usage', 'float']] }] }] }) + '\n')
        if (/^SHOW USERS/i.test(q)) return json(403, { error: 'error authorizing query: reader not authorized to execute statement' })
        if (/^DROP/i.test(q)) return res.end(JSON.stringify({ results: [{ statement_id: 0 }] }) + '\n')
        if (/GROUP BY/i.test(q)) {
          // chunked: 같은 series가 두 조각으로, tag가 다른 series 둘
          res.write(JSON.stringify({ results: [{ statement_id: 0, series: [{ name: 'cpu', tags: { host: 'a' }, columns: ['time', 'mean'], values: [['2026-01-01T00:00:00Z', 1]], partial: true }], partial: true }] }) + '\n')
          return res.end(JSON.stringify({ results: [{ statement_id: 0, series: [{ name: 'cpu', tags: { host: 'a' }, columns: ['time', 'mean'], values: [['2026-01-01T00:05:00Z', 2]] }, { name: 'cpu', tags: { host: 'b' }, columns: ['time', 'mean'], values: [['2026-01-01T00:00:00Z', 3]] }] }] }) + '\n')
        }
        if (/^SELECT \* FROM "nope"/.test(q)) return res.end(JSON.stringify({ results: [{ statement_id: 0, error: 'measurement not found' }] }) + '\n')
        if (/^SELECT/i.test(q)) return res.end(JSON.stringify({ results: [{ statement_id: 0, series: [{ name: 'cpu', columns: ['time', 'usage', 'host'], values: Array.from({ length: 5 }, (_, i) => [`2026-01-01T00:0${i}:00Z`, i, 'a']) }] }] }) + '\n')
        return res.end(JSON.stringify({ results: [{ statement_id: 0 }] }) + '\n')
      }
      if (url.pathname === '/health') return json(200, { status: 'pass', version: 'v2.7.4' })
      if (url.pathname === '/api/v2/query') {
        if (req.headers.authorization !== 'Token ro-token') return json(401, { code: 'unauthorized', message: 'unauthorized access' })
        if (url.searchParams.get('org') !== 'acme') return json(404, { code: 'not found', message: 'organization name "x" not found' })
        const { query } = JSON.parse(body) as { query: string }
        if (query.includes('bad')) return json(400, { code: 'invalid', message: 'compilation failed: error at @1:1-1:4: undefined identifier bad' })
        res.writeHead(200, { 'Content-Type': 'text/csv' })
        if (query.startsWith('buckets()')) return res.end('#datatype,string,long,string\r\n,result,table,name\r\n,_result,0,_monitoring\r\n,_result,0,metrics\r\n\r\n')
        if (query.includes('schema.measurements')) return res.end('#datatype,string,long,string\r\n,result,table,_value\r\n,_result,0,cpu\r\n,_result,0,disk\r\n\r\n')
        if (query.includes('measurementTagKeys')) return res.end('#datatype,string,long,string\r\n,result,table,_value\r\n,_result,0,_start\r\n,_result,0,_measurement\r\n,_result,0,host\r\n\r\n')
        if (query.includes('measurementFieldKeys')) return res.end('#datatype,string,long,string\r\n,result,table,_value\r\n,_result,0,usage\r\n\r\n')
        const rows = Array.from({ length: 6 }, (_, i) => `,_result,0,2026-01-01T00:0${i}:00Z,${i}.5,web`).join('\r\n')
        return res.end(`#datatype,string,long,dateTime:RFC3339,double,string\r\n,result,table,_time,_value,host\r\n${rows}\r\n\r\n`)
      }
      json(404, { error: 'not found' })
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as AddressInfo).port, seen })))
}

const src = (kind: 'influx1' | 'influx2', port: number, o: Partial<StoredSource> = {}): StoredSource => ({
  id: kind === 'influx1' ? 'aaaaaaaaaaa1' : 'aaaaaaaaaaa2',
  name: kind,
  kind,
  host: '127.0.0.1',
  port,
  database: kind === 'influx1' ? 'telegraf' : 'metrics',
  user: kind === 'influx1' ? 'reader' : 'acme',
  ssl: 'off',
  aiRows: 3,
  timeoutSec: 10,
  procs: [],
  createdAt: 0,
  updatedAt: 0,
  ...o,
})
const pw = (kind: 'influx1' | 'influx2') => ({ password: kind === 'influx1' ? 'pw' : 'ro-token' })
const runOn = (c: Conn) => async (qs: string[], maxRows = 1000): Promise<ResultSet[][]> => {
  const out: ResultSet[][] = []
  for (const q of qs) out.push(await c.exec(q, { maxRows }))
  return out
}

describe('InfluxDB 연결(가짜 서버)', () => {
  let fake: Awaited<ReturnType<typeof fakeInflux>>
  beforeAll(async () => {
    fake = await fakeInflux()
  })
  afterAll(() => fake.server.close())

  it('1.x: 버전을 읽고 계정으로 붙는다. 틀린 암호는 연결 오류', async () => {
    const c = await connectInflux(src('influx1', fake.port), pw('influx1'), { host: '127.0.0.1', port: fake.port })
    expect(c.info).toEqual({ version: 'InfluxDB 1.8.10', defaultSchema: 'telegraf' })
    c.close()
    await expect(connectInflux(src('influx1', fake.port), { password: 'bad' }, { host: '127.0.0.1', port: fake.port })).rejects.toMatchObject({ dbCode: '401', stage: 'connect', message: 'authorization failed' })
  })

  it('1.x: 조회는 GET, series는 tag 열을 붙여 한 표로(조각이 나뉘어 와도), 행은 maxRows까지', async () => {
    const c = await connectInflux(src('influx1', fake.port), pw('influx1'), { host: '127.0.0.1', port: fake.port })
    const [g] = await c.exec('SELECT mean(usage) FROM cpu GROUP BY time(5m), host', { maxRows: 10 })
    expect(g).toMatchObject({ columns: ['host', 'time', 'mean'], rows: [['a', '2026-01-01T00:00:00Z', 1], ['a', '2026-01-01T00:05:00Z', 2], ['b', '2026-01-01T00:00:00Z', 3]], total: 3, truncated: false })
    const [s] = await c.exec('SELECT * FROM cpu', { maxRows: 2 })
    expect(s).toMatchObject({ columns: ['time', 'usage', 'host'], total: 5, truncated: true })
    expect(s!.rows).toHaveLength(2)
    expect(fake.seen.filter((x) => x.path === '/query').every((x) => x.method === 'GET')).toBe(true)
    await expect(c.exec('SELECT * FROM "nope"', { maxRows: 1 })).rejects.toMatchObject({ message: 'measurement not found' })
    // GET으로 보낸 쓰기는 서버가 거절한다(검사를 빠져나가도)
    await expect(c.exec('DROP MEASUREMENT cpu', { maxRows: 1 })).rejects.toMatchObject({ dbCode: '405' })
    // 쿼리 칸에서 직접 쓴 글(write)만 POST
    await c.exec('DROP MEASUREMENT cpu', { maxRows: 1, write: true })
    expect(fake.seen.at(-1)).toMatchObject({ method: 'POST', path: '/query' })
    c.close()
  })

  it('1.x: 데이터베이스·measurement·tag·field 목록, 정의 글', async () => {
    const c = await connectInflux(src('influx1', fake.port, { database: '' }), pw('influx1'), { host: '127.0.0.1', port: fake.port })
    expect(await influxObjects('influx1', '', runOn(c))).toEqual([
      { schema: 'telegraf', type: 'schema' },
      { schema: 'telegraf', name: 'cpu', type: 'table' },
      { schema: 'telegraf', name: 'mem', type: 'table' },
    ])
    const cols = await influxColumns('influx1', 'telegraf', 'cpu', runOn(c))
    expect(cols).toEqual([
      { name: 'time', type: 'time', nullable: false, key: true },
      { name: 'host', type: 'tag', nullable: true, comment: 'tag' },
      { name: 'region', type: 'tag', nullable: true, comment: 'tag' },
      { name: 'usage', type: 'float', nullable: true, comment: 'field' },
    ])
    expect(influxDefinition('influx1', 'telegraf', 'cpu', cols)).toContain('-- fields: usage (float)')
    c.close()
  })

  it('2.x: 조직·토큰으로 붙고 Flux 결과를 표로, 서버 오류 글을 돌려준다', async () => {
    const c = await connectInflux(src('influx2', fake.port), pw('influx2'), { host: '127.0.0.1', port: fake.port })
    expect(c.info.version).toBe('InfluxDB v2.7.4')
    const [s] = await c.exec('from(bucket: "metrics") |> range(start: -1h)', { maxRows: 4 })
    expect(s).toMatchObject({ columns: ['_time', '_value', 'host'], types: ['dateTime:RFC3339', 'double', 'string'], total: 6, truncated: true })
    expect(s!.rows[0]).toEqual(['2026-01-01T00:00:00Z', 0.5, 'web'])
    await expect(c.exec('bad', { maxRows: 1 })).rejects.toMatchObject({ dbCode: '400', message: 'compilation failed: error at @1:1-1:4: undefined identifier bad' })
    const q = fake.seen.filter((x) => x.path === '/api/v2/query').at(-1)!
    expect(q.auth).toBe('Token ro-token')
    expect(JSON.parse(q.body)).toMatchObject({ type: 'flux', dialect: { header: true, annotations: ['datatype'] } })
    c.close()
    await expect(connectInflux(src('influx2', fake.port), { password: 'nope' }, { host: '127.0.0.1', port: fake.port })).rejects.toMatchObject({ dbCode: '401', stage: 'connect' })
    await expect(connectInflux(src('influx2', fake.port, { user: '' }), pw('influx2'), { host: '127.0.0.1', port: fake.port })).rejects.toMatchObject({ dbCode: 'ORG' })
  })

  it('2.x: 버킷(시스템 것 빼고)·measurement·tag(_로 시작하는 것 빼고)·field', async () => {
    const c = await connectInflux(src('influx2', fake.port, { database: '' }), pw('influx2'), { host: '127.0.0.1', port: fake.port })
    expect(await influxObjects('influx2', '', runOn(c))).toEqual([
      { schema: 'metrics', type: 'schema' },
      { schema: 'metrics', name: 'cpu', type: 'table' },
      { schema: 'metrics', name: 'disk', type: 'table' },
    ])
    const cols = await influxColumns('influx2', 'metrics', 'cpu', runOn(c))
    expect(cols.map((x) => `${x.name}:${x.type}`)).toEqual(['_time:time', 'host:tag', 'usage:field'])
    expect(influxDefinition('influx2', 'metrics', 'cpu', cols)).toContain('|> filter(fn: (r) => r._measurement == "cpu")')
    c.close()
  })

  it('세션: AI의 조회는 검사를 거쳐 GET으로, 막힌 것은 보내지 않는다. 쿼리 칸의 DROP은 확인을 받는다', async () => {
    const s1 = src('influx1', fake.port)
    const sources = { get: () => s1, secretsOf: () => pw('influx1'), rememberHostKey: () => undefined } as unknown as DbSources
    const sessions = new DbSessions({ sources, log: makeLogger().module('db') })
    const before = fake.seen.length
    const blocked = await sessions.run(s1.id, 'ai:x', 'SELECT * INTO copy FROM cpu', { maxRows: 3, procs: false })
    expect(blocked.error?.blocked).toEqual({ word: 'INTO', reason: 'influx' })
    expect(fake.seen.slice(before).some((x) => x.body.includes('INTO') || x.path === '/query' && x.method === 'POST')).toBe(false)
    const r = await sessions.run(s1.id, 'ai:x', 'SELECT * FROM cpu; SHOW MEASUREMENTS', { maxRows: 3, procs: false })
    expect(r.error).toBeUndefined()
    expect(r.sets.map((x) => [x.statement, x.rows.length, x.truncated])).toEqual([
      [1, 3, true],
      [2, 2, false],
    ])
    const ask = await sessions.execute(s1.id, 'ui:q1', 'DROP MEASUREMENT cpu', { maxRows: 10 })
    expect(ask.error?.confirm).toEqual({ words: ['DROP'] })
    const done = await sessions.execute(s1.id, 'ui:q1', 'DROP MEASUREMENT cpu', { maxRows: 10, confirmed: true })
    expect(done.error).toBeUndefined()
    expect(fake.seen.at(-1)).toMatchObject({ method: 'POST' })
    sessions.closeAll()
  })
})
