// DB 플러그인의 SQL 검사: 조회만 통과시킨다(임시 테이블과 체크한 프로시저는 예외).
//
// 두 겹으로 지킨다. 이 검사가 첫째이고, 둘째는 실행할 때 DB의 읽기 전용 트랜잭션이다(PostgreSQL·MySQL. db/session.ts).
// MSSQL은 읽기 전용 트랜잭션이 없어 이 검사에 기댄다(읽기 전용 계정을 쓰도록 화면이 안내한다).
//
// 방법: 글을 낱말로 나눈다(주석·문자열·따옴표 이름은 한 덩어리로). 그 뒤
// - 문장의 첫 낱말이 허용 목록에 있어야 한다(SELECT, WITH, SHOW, EXPLAIN …)
// - 어디에든 금지 낱말(INSERT, UPDATE, DELETE, DROP, CREATE, EXEC …)이 있으면 막는다.
//   단 그 대상이 임시 테이블이면 통과(MSSQL #이름·@표 변수, PostgreSQL·MySQL은 이 세션에서 만든 TEMP 테이블)
// - 함수처럼 괄호가 바로 붙은 낱말(REPLACE(, LEFT(, INSERT( …)은 함수로 본다(EXEC(는 동적 SQL이라 막는다)
// 모르는 것은 막는다. 막을 때는 문장 번호와 걸린 낱말을 돌려준다(로그에는 낱말만, SQL 글은 남기지 않는다).

export type Dialect = 'mssql' | 'mysql' | 'postgres'

export interface Token {
  kind: 'word' | 'quoted' | 'string' | 'number' | 'punct' | 'var'
  /** word는 대문자로 바꾼 것, 나머지는 원래 글 */
  text: string
  /** 원래 글 */
  raw: string
  start: number
  end: number
}

export type StatementKind =
  /** 조회(읽기 전용 트랜잭션 안에서 돌림) */
  | 'read'
  /** 임시 테이블의 행을 넣고 고치고 지움(읽기 전용 트랜잭션 안에서 돌림. 진짜 테이블이면 DB가 거절한다) */
  | 'tempWrite'
  /** 임시 테이블을 만들거나 지움(트랜잭션 밖에서 돌림) */
  | 'tempDdl'
  /** 체크한 프로시저 부르기(트랜잭션 밖에서 돌림) */
  | 'proc'

export interface Statement {
  kind: StatementKind
  /** 원래 글 */
  sql: string
  /** 실행할 글(PostgreSQL·MySQL의 임시 테이블 지우기는 임시 테이블만 지우게 바꾼다) */
  run: string
  /** 만든 임시 테이블 이름(소문자) */
  creates?: string[]
  /** 지운 임시 테이블 이름(소문자) */
  drops?: string[]
  /** 부르는 프로시저 이름(따옴표를 벗긴 마디들) */
  proc?: string[]
}

export interface GuardOk {
  ok: true
  statements: Statement[]
}

export interface GuardBlocked {
  ok: false
  /** 몇 번째 문장인가(1부터) */
  statement: number
  /** 걸린 낱말(대문자). 글자 수를 줄여 둔다 */
  word: string
  reason: 'parse' | 'start' | 'keyword' | 'into' | 'proc' | 'set' | 'function' | 'func' | 'empty' | 'comment' | 'database' | 'influx'
}

export type GuardResult = GuardOk | GuardBlocked

export interface GuardOptions {
  /** 이 세션에서 만든 임시 테이블 이름(소문자, PostgreSQL·MySQL) */
  tempTables?: ReadonlySet<string>
  /** 그 프로시저를 불러도 되는가(체크한 것만) */
  procAllowed?: (name: string[]) => boolean
  /** 사용자 정의 함수인가: 체크했으면 true, 안 했으면 false, 사용자 정의 함수가 아니면(내장) undefined */
  userFunction?: (name: string[]) => boolean | undefined
  /** MySQL: 이 데이터 소스 밖의 데이터베이스 이름(소문자). 주면 그 데이터베이스를 가리키는 이름(db.표, SHOW … FROM db)을 막는다(AI) */
  otherDatabases?: ReadonlySet<string>
}

const MAX_SQL = 1_000_000

/** 글을 낱말로 나눈다. 닫히지 않은 문자열·주석이면 undefined */
export function tokenize(sql: string, dialect: Dialect, o: { backslash?: boolean } = {}): Token[] | undefined {
  // 문자열 안의 \ 벗김: MySQL은 기본으로 켜져 있고(NO_BACKSLASH_ESCAPES면 꺼짐), PostgreSQL은 기본으로 꺼져 있다(standard_conforming_strings)
  const bsDefault = o.backslash ?? dialect === 'mysql'
  const out: Token[] = []
  let i = 0
  const n = sql.length
  const push = (kind: Token['kind'], start: number, end: number, text?: string) => {
    const raw = sql.slice(start, end)
    out.push({ kind, raw, text: text ?? (kind === 'word' ? raw.toUpperCase() : raw), start, end })
  }
  while (i < n) {
    const c = sql[i]!
    const d = sql[i + 1]
    // 빈칸
    if (/\s/.test(c)) {
      i++
      continue
    }
    // 줄 주석: --, MySQL의 #
    // MySQL의 --는 뒤에 빈칸(또는 글 끝)이 있어야 주석이다(--1은 빼기 두 번). 서버와 똑같이 읽어야 숨은 글이 없다
    if ((c === '-' && d === '-' && (dialect !== 'mysql' || i + 2 >= n || /\s/.test(sql[i + 2]!))) || (c === '#' && dialect === 'mysql')) {
      while (i < n && sql[i] !== '\n') i++
      continue
    }
    // 덩어리 주석. PostgreSQL은 겹칠 수 있다. MySQL의 /*! … */는 MySQL이 실행하는 글이라 따로 알린다
    if (c === '/' && d === '*') {
      // MySQL의 /*! … */와 MariaDB의 /*M! … */는 서버가 실행하는 글이다
      if (dialect === 'mysql' && (sql[i + 2] === '!' || ((sql[i + 2] === 'M' || sql[i + 2] === 'm') && sql[i + 3] === '!'))) return undefined
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--
          i += 2
        } else if (dialect === 'postgres' && sql[i] === '/' && sql[i + 1] === '*') {
          depth++
          i += 2
        } else i++
      }
      if (depth > 0) return undefined
      continue
    }
    // 문자열: '…'(''로 따옴표), MySQL은 \로도 벗긴다. PostgreSQL의 E'…'도 \를 쓴다. MSSQL의 N'…'
    const prefixed = (c === 'N' || c === 'n' || c === 'E' || c === 'e' || c === 'B' || c === 'b' || c === 'X' || c === 'x') && d === "'"
    if (c === "'" || prefixed || (c === '"' && dialect === 'mysql')) {
      const start = i
      const q = prefixed ? "'" : c
      const backslash = c === '"' && dialect === 'mysql' ? bsDefault : bsDefault || ((c === 'E' || c === 'e') && dialect === 'postgres' && prefixed)
      i += prefixed ? 2 : 1
      let closed = false
      while (i < n) {
        const ch = sql[i]!
        if (backslash && ch === '\\') {
          i += 2
          continue
        }
        if (ch === q) {
          if (sql[i + 1] === q) {
            i += 2
            continue
          }
          i++
          closed = true
          break
        }
        i++
      }
      if (!closed) return undefined
      push('string', start, i)
      continue
    }
    // PostgreSQL의 달러 따옴표: $$…$$, $tag$…$tag$
    if (c === '$' && dialect === 'postgres') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 70))
      if (m) {
        const tag = m[0]
        const end = sql.indexOf(tag, i + tag.length)
        if (end < 0) return undefined
        push('string', i, end + tag.length)
        i = end + tag.length
        continue
      }
      // $1 같은 자리 표시
      const p = /^\$\d+/.exec(sql.slice(i, i + 12))
      if (p) {
        push('var', i, i + p[0].length)
        i += p[0].length
        continue
      }
    }
    // 따옴표 이름: "…"(PostgreSQL·MSSQL), [ … ](MSSQL), `…`(MySQL)
    if ((c === '"' && dialect !== 'mysql') || (c === '[' && dialect === 'mssql') || (c === '`' && dialect === 'mysql')) {
      const close = c === '[' ? ']' : c
      const start = i
      i++
      let name = ''
      let closed = false
      while (i < n) {
        if (sql[i] === close) {
          if (sql[i + 1] === close) {
            name += close
            i += 2
            continue
          }
          i++
          closed = true
          break
        }
        name += sql[i]
        i++
      }
      if (!closed) return undefined
      push('quoted', start, i, name)
      continue
    }
    // 변수: MSSQL @x·@@x, MySQL @x·@@x, PostgreSQL :x는 쓰지 않는다
    if (c === '@' && dialect !== 'postgres') {
      const m = /^@@?[A-Za-z0-9_$#@.]*/.exec(sql.slice(i, i + 200))!
      push('var', i, i + m[0].length)
      i += m[0].length
      continue
    }
    // 낱말: MSSQL은 #임시, ##전역 임시도 낱말
    const w = (dialect === 'mssql' ? /^(?:#{1,2}[A-Za-z0-9_@$#]*|[A-Za-z_À-￿][A-Za-z0-9_$#@À-￿]*)/ : /^[A-Za-z_À-￿][A-Za-z0-9_$À-￿]*/).exec(sql.slice(i, i + 300))
    if (w && (c !== '#' || dialect === 'mssql')) {
      push('word', i, i + w[0].length)
      i += w[0].length
      continue
    }
    const num = /^(?:\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|0x[0-9A-Fa-f]+)/.exec(sql.slice(i, i + 100))
    if (num) {
      push('number', i, i + num[0].length)
      i += num[0].length
      continue
    }
    push('punct', i, i + 1)
    i++
  }
  return out
}

/** 낱말을 문장으로 나눈다(괄호 밖의 ;). MSSQL은 ;가 없어도 되지만, 검사는 묶음 전체의 낱말을 보므로 상관없다 */
export function splitStatements(tokens: Token[]): Token[][] {
  const out: Token[][] = []
  let cur: Token[] = []
  let depth = 0
  for (const t of tokens) {
    if (t.kind === 'punct') {
      if (t.text === '(') depth++
      else if (t.text === ')') depth = Math.max(0, depth - 1)
      else if (t.text === ';' && depth === 0) {
        if (cur.length) out.push(cur)
        cur = []
        continue
      }
    }
    cur.push(t)
  }
  if (cur.length) out.push(cur)
  return out
}

/** MSSQL 스크립트의 GO(줄에 홀로 있는 것)로 묶음을 나눈다. SSMS에서 옮겨 온 글을 그대로 쓰게 */
export function splitGo(sql: string): string[] {
  return sql
    .split(/^[ \t]*GO[ \t]*(?:\d+[ \t]*)?;?[ \t]*$/gim)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** 어디에 있든 막는 낱말(함수처럼 괄호가 바로 붙으면 함수로 본다) */
const BLOCKED: Record<Dialect, ReadonlySet<string>> = (() => {
  const common = [
    'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'UPSERT', 'TRUNCATE', 'DROP', 'ALTER', 'CREATE', 'RENAME', 'GRANT', 'REVOKE', 'DENY',
    'EXEC', 'EXECUTE', 'CALL', 'DO', 'PREPARE', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'START', 'LOCK', 'UNLOCK',
    'COPY', 'LOAD', 'IMPORT', 'USE', 'KILL', 'SHUTDOWN', 'INTO', 'COMMENT', 'ANALYZE', 'VACUUM', 'REINDEX', 'CLUSTER',
    'REFRESH', 'CHECKPOINT', 'LISTEN', 'NOTIFY', 'UNLISTEN', 'DISCARD', 'REASSIGN', 'SECURITY', 'OPTIMIZE', 'REPAIR', 'FLUSH',
    'RESET', 'PURGE', 'INSTALL', 'UNINSTALL', 'HANDLER', 'XA', 'BINLOG', 'CHANGE', 'STOP', 'BACKUP', 'RESTORE', 'DBCC',
    'RECONFIGURE', 'BULK', 'OPENROWSET', 'OPENQUERY', 'OPENDATASOURCE', 'WRITETEXT', 'UPDATETEXT', 'ENABLE', 'DISABLE',
    'SEND', 'RECEIVE', 'REVERT', 'OUTFILE', 'DUMPFILE', 'REPLACE', 'ABORT',
  ]
  return { mssql: new Set(common), mysql: new Set(common), postgres: new Set(common) }
})()

/** 문장을 시작할 수 있는 낱말 */
const STARTERS: Record<Dialect, ReadonlySet<string>> = {
  mssql: new Set(['SELECT', 'WITH', 'SET', 'DECLARE', 'IF', 'BEGIN', 'WHILE', 'PRINT', 'FETCH', 'OPEN', 'CLOSE', 'DEALLOCATE', 'WAITFOR', 'RETURN', 'RAISERROR', 'THROW', 'CREATE', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'DROP', 'EXEC', 'EXECUTE']),
  mysql: new Set(['SELECT', 'WITH', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN', 'SET', 'VALUES', 'TABLE', 'HELP', 'CREATE', 'INSERT', 'UPDATE', 'DELETE', 'DROP', 'CALL']),
  postgres: new Set(['SELECT', 'WITH', 'SHOW', 'EXPLAIN', 'SET', 'VALUES', 'TABLE', 'FETCH', 'MOVE', 'CLOSE', 'DECLARE', 'CREATE', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'DROP', 'CALL']),
}

/** MSSQL의 묶음 안에서 문장 사이에 올 수 있는 흐름 낱말(검사에 걸리지 않는다) */
const TSQL_BLOCK = new Set(['BEGIN', 'END', 'TRY', 'CATCH', 'IF', 'ELSE', 'WHILE', 'BREAK', 'CONTINUE', 'GOTO', 'RETURN'])

/** PostgreSQL에서 막는 함수(읽기 전용 트랜잭션을 벗어나거나 서버의 파일·연결에 닿는 것) */
const PG_FUNCTIONS = new Set([
  'DBLINK', 'DBLINK_EXEC', 'DBLINK_CONNECT', 'DBLINK_CONNECT_U', 'DBLINK_SEND_QUERY', 'DBLINK_OPEN', 'LO_IMPORT', 'LO_EXPORT', 'LO_UNLINK',
  'PG_READ_FILE', 'PG_READ_BINARY_FILE', 'PG_LS_DIR', 'PG_STAT_FILE', 'PG_FILE_WRITE', 'PG_FILE_UNLINK', 'PG_FILE_RENAME',
  'PG_TERMINATE_BACKEND', 'PG_CANCEL_BACKEND', 'PG_RELOAD_CONF', 'PG_ROTATE_LOGFILE', 'PG_PROMOTE', 'SET_CONFIG', 'PG_ADVISORY_LOCK',
  'PG_ADVISORY_XACT_LOCK', 'PG_SWITCH_WAL', 'PG_CREATE_RESTORE_POINT', 'PG_LOGICAL_EMIT_MESSAGE', 'QUERY_TO_XML', 'QUERY_TO_XML_AND_XMLSCHEMA',
  'TABLE_TO_XML', 'CURSOR_TO_XML', 'XPATH_TABLE', 'PG_NOTIFY',
])
/** MySQL에서 막는 함수(서버의 파일을 읽는 것) */
const MY_FUNCTIONS = new Set(['LOAD_FILE', 'SYS_EXEC', 'SYS_EVAL', 'GET_LOCK', 'RELEASE_LOCK', 'RELEASE_ALL_LOCKS'])
/** 이 말로 시작하는 PostgreSQL 함수도 막는다(잠금, 서버 파일·디렉터리, 통계 지우기, 큰 객체, 다른 연결) */
const PG_PREFIXES = ['DBLINK', 'LO_', 'PG_ADVISORY', 'PG_TRY_ADVISORY', 'PG_LS_', 'PG_STAT_RESET', 'PG_STAT_STATEMENTS_RESET', 'PG_READ_', 'PG_FILE_', 'PG_REPLICATION_', 'PG_CREATE_', 'PG_DROP_', 'PG_LOGICAL_', 'PG_WAL_REPLAY_', 'PG_IMPORT_SYSTEM_COLLATIONS']
/** 다른 SQL 글을 받아 실행하는 PostgreSQL 함수(검사를 거치지 않는 글이 된다) */
const PG_RUNS_SQL = ['TS_STAT', 'CROSSTAB', 'CONNECTBY', 'DATABASE_TO_XML', 'DATABASE_TO_XMLSCHEMA', 'DATABASE_TO_XML_AND_XMLSCHEMA', 'SCHEMA_TO_XML', 'SCHEMA_TO_XMLSCHEMA', 'SCHEMA_TO_XML_AND_XMLSCHEMA', 'QUERY_TO_XMLSCHEMA', 'TABLE_TO_XMLSCHEMA', 'TABLE_TO_XML_AND_XMLSCHEMA', 'CURSOR_TO_XMLSCHEMA', 'NEXTVAL', 'SETVAL', 'LOWRITE', 'LOREAD', 'LOOPEN']

/** 막는 함수인가. name은 마지막 마디(따옴표를 벗겨 대문자로). 스키마를 붙이거나(pg_catalog.x) 따옴표로 감싸도("x") 같다 */
function blockedFunction(dialect: Dialect, name: string): boolean {
  if (dialect === 'postgres') return PG_FUNCTIONS.has(name) || PG_RUNS_SQL.includes(name) || PG_PREFIXES.some((p) => name.startsWith(p))
  if (dialect === 'mysql') return MY_FUNCTIONS.has(name)
  return false
}

/** MSSQL에서 묶음 어디에 있든 막는 낱말: 표 잠금 힌트, 묵시적 트랜잭션(ROLLBACK을 못 하니 잠금이 남는다), 권한·서명·대화 조작 */
const MSSQL_EXTRA = new Set(['TABLOCKX', 'TABLOCK', 'XLOCK', 'UPDLOCK', 'HOLDLOCK', 'PAGLOCK', 'IMPLICIT_TRANSACTIONS', 'SETUSER', 'SENSITIVITY', 'SIGNATURE', 'CONVERSATION', 'REMOTE_PROC_TRANSACTIONS', 'CONTEXT_INFO', 'SESSION_CONTEXT'])
/** #이름 앞에 올 수 있는 낱말(진짜 임시 테이블을 가리키는 자리) */
const TEMP_BEFORE = new Set(['FROM', 'JOIN', 'INTO', 'TABLE', 'INSERT', 'UPDATE', 'DELETE', 'EXISTS', 'APPLY'])

/**
 * MSSQL 묶음 전체를 본다. 걸린 낱말을 돌려준다(통과면 undefined).
 * - #이름을 별칭(AS [#a], dbo.T [#a])이나 CTE 이름(WITH [#c] AS …)으로 쓰면 진짜 표를 임시 테이블처럼 고칠 수 있으므로 막는다
 * - ##전역 임시 테이블(다른 세션의 것)과 3마디 이상의 이름(다른 데이터베이스, 연결 서버)을 막는다(tempdb는 괜찮다)
 * - SELECT NEXT VALUE FOR(시퀀스를 쓴다), 표 잠금 힌트 등
 */
function mssqlBatch(toks: Token[]): string | undefined {
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]!
    const prev = toks[k - 1]
    const next = toks[k + 1]
    if (t.kind === 'word' && MSSQL_EXTRA.has(t.text)) return t.text
    if (t.kind === 'word' && t.text === 'NEXT' && next?.kind === 'word' && next.text === 'VALUE') return 'NEXT VALUE'
    const hash = (t.kind === 'word' || t.kind === 'quoted') && nameText(t).startsWith('#')
    if (hash) {
      if (nameText(t).startsWith('##')) return '##'
      // 이름 뒤에 점: #a.col 꼴로 가리키기만 하는 것은 괜찮다(별칭을 만드는 자리는 아래에서 걸린다)
      if (next?.kind === 'punct' && next.text === '.') continue
      if (prev?.kind === 'punct' && prev.text === '.') return '#'
      if (next?.kind === 'word' && next.text === 'AS') return '#'
      const okPrev = !prev || (prev.kind === 'word' && TEMP_BEFORE.has(prev.text)) || (prev.kind === 'punct' && (prev.text === ',' || prev.text === ')' || prev.text === '('))
      if (!okPrev) return '#'
      // (열 목록) 뒤의 AS: WITH a AS (…), [#c] (x) AS (…)
      if (next?.kind === 'punct' && next.text === '(' && !(prev?.kind === 'word' && (prev.text === 'TABLE' || prev.text === 'INTO'))) return '#'
    }
    // 이름 마디가 셋 이상이면 다른 데이터베이스나 연결 서버를 가리킨다(첫 마디가 tempdb면 괜찮다)
    if ((t.kind === 'word' || t.kind === 'quoted') && !(prev?.kind === 'punct' && prev.text === '.')) {
      const { parts, next: after } = readName(toks, k)
      const dots = toks.slice(k, after).filter((x) => x.kind === 'punct').length
      if ((parts.length >= 3 || dots >= 2 || toks[after]?.text === '.') && nameText(parts[0]!).toLowerCase() !== 'tempdb') return parts.map(nameText).join('.').toUpperCase().slice(0, 60)
      k = Math.max(k, after - 1)
    }
  }
  return undefined
}

/** SET 문장에서 막는 낱말(권한·읽기 전용을 바꾸거나 서버 전체에 남는 것) */
const SET_BLOCKED = new Set(['ROLE', 'AUTHORIZATION', 'PASSWORD', 'GLOBAL', 'PERSIST', 'PERSIST_ONLY', 'TRANSACTION_READ_ONLY', 'DEFAULT_TRANSACTION_READ_ONLY', 'TX_READ_ONLY', 'READ_ONLY', 'CHARACTERISTICS', 'WRITE', 'SQL_LOG_BIN', 'CONTEXT_INFO',
  // 문자열을 읽는 방식이 바뀌면 검사와 서버가 다르게 읽는다
  'SQL_MODE', 'STANDARD_CONFORMING_STRINGS', 'BACKSLASH_QUOTE', 'NAMES', 'CHARSET', 'CHARACTER', 'CHARACTER_SET_CLIENT', 'CLIENT_ENCODING'])

const isTempName = (dialect: Dialect, t: Token | undefined, temps: ReadonlySet<string>): boolean => {
  if (!t) return false
  if (dialect === 'mssql') return (t.kind === 'word' && t.text.startsWith('#')) || (t.kind === 'var' && /^@[^@]/.test(t.text)) || (t.kind === 'quoted' && t.text.startsWith('#'))
  if (t.kind !== 'word' && t.kind !== 'quoted') return false
  return temps.has(t.kind === 'word' ? t.raw.toLowerCase() : t.text.toLowerCase())
}

/** 이름 마디들(a.b.c)을 읽는다. 다음 자리와 마디들 */
function readName(toks: Token[], at: number): { parts: Token[]; next: number } {
  const parts: Token[] = []
  let i = at
  while (i < toks.length) {
    const t = toks[i]!
    if (t.kind !== 'word' && t.kind !== 'quoted' && t.kind !== 'var') break
    parts.push(t)
    i++
    if (toks[i]?.kind === 'punct' && toks[i]!.text === '.') {
      i++
      continue
    }
    break
  }
  return { parts, next: i }
}

const nameText = (t: Token): string => (t.kind === 'quoted' ? t.text : t.raw)

/** 대상이 임시 테이블인가(이름이 한 마디거나 PostgreSQL의 pg_temp.이름) */
function tempTarget(dialect: Dialect, parts: Token[], temps: ReadonlySet<string>): string | undefined {
  if (parts.length === 1 && isTempName(dialect, parts[0], temps)) return nameText(parts[0]!).toLowerCase()
  if (dialect === 'postgres' && parts.length === 2 && nameText(parts[0]!).toLowerCase() === 'pg_temp') return nameText(parts[1]!).toLowerCase()
  return undefined
}

const blocked = (statement: number, word: string, reason: GuardBlocked['reason']): GuardBlocked => ({ ok: false, statement, word: word.slice(0, 40), reason })

/**
 * SQL을 검사한다. 통과하면 실행할 문장들(종류와 실행할 글)을 돌려준다.
 * MSSQL은 묶음 하나를 한 문장으로 돌린다(;가 없어도 되는 T-SQL이라 나누지 않는다). GO로 나누는 것은 부르는 쪽이 한다.
 */
export function checkSql(sql: string, dialect: Dialect, o: GuardOptions = {}): GuardResult {
  // 문자열이 끝나는 곳은 서버 설정(\ 벗김)에 따라 다르다. 연결할 때 그 설정을 기본값으로 고정하고(db/session.ts), 바꾸는 SET은 막는다
  return checkWith(sql, dialect, o, dialect === 'mysql')
}

function checkWith(sql: string, dialect: Dialect, o: GuardOptions, backslash: boolean): GuardResult {
  if (sql.length > MAX_SQL) return blocked(1, 'SIZE', 'parse')
  const toks = tokenize(sql, dialect, { backslash })
  const exec = dialect === 'mysql' && /\/\*M?!/i.test(sql)
  if (!toks) return blocked(1, exec ? '/*!' : 'QUOTE', exec ? 'comment' : 'parse')
  const groups = dialect === 'mssql' ? (toks.length ? [toks] : []) : splitStatements(toks)
  if (!groups.length) return blocked(1, '', 'empty')
  if (dialect === 'mssql') {
    const bad = mssqlBatch(toks)
    if (bad) return blocked(1, bad, 'keyword')
  }
  const temps = new Set(o.tempTables ?? [])
  const statements: Statement[] = []
  for (let g = 0; g < groups.length; g++) {
    const r = checkStatement(sql, groups[g]!, dialect, temps, o, g + 1)
    if (!r.ok) return r
    for (const c of r.statement.creates ?? []) temps.add(c)
    for (const d of r.statement.drops ?? []) temps.delete(d)
    statements.push(r.statement)
  }
  return { ok: true, statements }
}

function checkStatement(sql: string, toks: Token[], dialect: Dialect, temps: Set<string>, o: GuardOptions, no: number): { ok: true; statement: Statement } | GuardBlocked {
  const text = sql.slice(toks[0]!.start, toks[toks.length - 1]!.end)
  let first = 0
  // 괄호로 감싼 조회: (SELECT …) UNION …
  while (toks[first]?.kind === 'punct' && toks[first]!.text === '(') first++
  const head = toks[first]
  if (!head) return blocked(no, '', 'empty')
  let kind: StatementKind = 'read'
  const creates: string[] = []
  const drops: string[] = []
  let proc: string[] | undefined
  let run = text
  // 막지 않고 건너뛸 낱말 자리(임시 테이블 문장의 머리 등)
  const skip = new Set<number>()

  if (head.kind !== 'word') {
    // MSSQL 묶음의 첫 문장이 프로시저 이름이면 EXEC 없이 부를 수 있다
    if (dialect === 'mssql' && head.kind === 'quoted') return procCall(toks, first, no, o, dialect, text)
    return blocked(no, head.raw, 'start')
  }
  if (!STARTERS[dialect].has(head.text)) {
    if (dialect === 'mssql' && !BLOCKED.mssql.has(head.text) && !TSQL_BLOCK.has(head.text)) return procCall(toks, first, no, o, dialect, text)
    return blocked(no, head.text, 'start')
  }

  // ---- 시작 낱말마다 ----
  const h = head.text
  if (h === 'EXEC' || h === 'EXECUTE' || h === 'CALL') {
    if (toks[first + 1]?.kind === 'punct' && toks[first + 1]!.text === '(') return blocked(no, h, 'keyword')
    return procCall(toks, first + 1, no, o, dialect, text)
  }
  if (dialect === 'mssql') {
    // 묶음 안의 문장은 아래에서 자리마다 본다
  } else if (h === 'CREATE') {
    // MSSQL: CREATE TABLE #x / PostgreSQL: CREATE [GLOBAL|LOCAL] TEMP|TEMPORARY TABLE [IF NOT EXISTS] x / MySQL: CREATE TEMPORARY TABLE [IF NOT EXISTS] x
    let i = first + 1
    let temp = false
    if (dialect === 'postgres' && (toks[i]?.text === 'GLOBAL' || toks[i]?.text === 'LOCAL')) i++
    if (toks[i]?.text === 'TEMP' || toks[i]?.text === 'TEMPORARY') {
      temp = true
      i++
    }
    if (toks[i]?.text !== 'TABLE') return blocked(no, 'CREATE', 'keyword')
    i++
    if (toks[i]?.text === 'IF' && toks[i + 1]?.text === 'NOT' && toks[i + 2]?.text === 'EXISTS') i += 3
    const name = readName(toks, i)
    if (name.parts.length !== 1) return blocked(no, 'CREATE', 'keyword')
    const nm = nameText(name.parts[0]!).toLowerCase()
    if (!temp) return blocked(no, 'CREATE', 'keyword')
    // 만들기는 읽기 전용 트랜잭션 밖에서 돈다. 조회로 채우면(AS SELECT 등) 그 안의 함수가 데이터를 바꿀 수 있으니
    // 열을 적어 만든 뒤 INSERT … SELECT로 채우게 한다(채우기는 트랜잭션 안에서 돈다)
    for (let k = name.next; k < toks.length; k++) {
      const t = toks[k]!
      if (t.kind === 'word' && /^(SELECT|WITH|VALUES|TABLE|AS|EXECUTE)$/.test(t.text) && toks[k - 1]?.text !== '.') {
        if (t.text === 'AS' && toks[k + 1]?.text === '(' && toks[k - 1]?.text === 'ALWAYS') continue
        if (t.text === 'AS' && toks[k - 1]?.text !== ')' && k !== name.next) continue
        return blocked(no, t.text, 'into')
      }
    }
    for (let k = first; k < name.next; k++) skip.add(k)
    creates.push(nm)
    kind = 'tempDdl'
  } else if (h === 'DROP') {
    // DROP TABLE [IF EXISTS] 임시[, 임시…] / MySQL: DROP TEMPORARY TABLE …
    let i = first + 1
    let temporary = false
    if (dialect === 'mysql' && toks[i]?.text === 'TEMPORARY') {
      temporary = true
      i++
    }
    if (toks[i]?.text !== 'TABLE') return blocked(no, 'DROP', 'keyword')
    i++
    if (toks[i]?.text === 'IF' && toks[i + 1]?.text === 'EXISTS') i += 2
    const names: Token[][] = []
    for (;;) {
      const name = readName(toks, i)
      if (!name.parts.length) return blocked(no, 'DROP', 'keyword')
      names.push(name.parts)
      i = name.next
      if (toks[i]?.kind === 'punct' && toks[i]!.text === ',') {
        i++
        continue
      }
      break
    }
    // 뒤에 CASCADE·RESTRICT 말고는 없어야 한다
    while (i < toks.length && (toks[i]!.text === 'CASCADE' || toks[i]!.text === 'RESTRICT')) i++
    if (i < toks.length) return blocked(no, 'DROP', 'keyword')
    for (const parts of names) {
      const tn = tempTarget(dialect, parts, temps)
      if (!tn) return blocked(no, 'DROP', 'keyword')
      drops.push(tn)
    }
    // 임시 테이블만 지우게 바꾼다: PostgreSQL은 pg_temp.이름, MySQL은 DROP TEMPORARY TABLE
    if (dialect === 'postgres') run = `DROP TABLE IF EXISTS ${drops.map((d) => `pg_temp.${quoteIdent(d, dialect)}`).join(', ')}`
    else if (dialect === 'mysql') run = `DROP TEMPORARY TABLE IF EXISTS ${drops.map((d) => quoteIdent(d, dialect)).join(', ')}`
    void temporary
    return { ok: true, statement: { kind: 'tempDdl', sql: text, run, drops } }
  } else if (h === 'TRUNCATE') {
    // MySQL은 TRUNCATE가 임시 테이블이 아니어도 지우므로 막는다(DELETE를 쓴다)
    if (dialect === 'mysql') return blocked(no, 'TRUNCATE', 'keyword')
    let i = first + 1
    if (toks[i]?.text === 'TABLE') i++
    const name = readName(toks, i)
    const tn = tempTarget(dialect, name.parts, temps)
    if (!tn || name.next < toks.length) return blocked(no, 'TRUNCATE', 'keyword')
    run = dialect === 'postgres' ? `TRUNCATE pg_temp.${quoteIdent(tn, dialect)}` : text
    return { ok: true, statement: { kind: 'tempDdl', sql: text, run } }
  } else if (h === 'INSERT' || h === 'UPDATE' || h === 'DELETE') {
    let i = first + 1
    // MSSQL: UPDATE TOP (n) / DELETE TOP (n)
    if (h === 'INSERT' && dialect === 'mysql' && toks[i]?.text === 'IGNORE') i++
    if ((h === 'INSERT' && toks[i]?.text === 'INTO') || (h === 'DELETE' && toks[i]?.text === 'FROM')) i++
    else if (h === 'INSERT') return blocked(no, 'INSERT', 'keyword')
    const name = readName(toks, i)
    const tn = tempTarget(dialect, name.parts, temps)
    if (!tn) return blocked(no, h, 'keyword')
    for (let k = first; k < name.next; k++) skip.add(k)
    kind = 'tempWrite'
  } else if (h === 'SET') {
    // 세션 설정. 권한·읽기 전용·서버 전체 설정을 건드리는 것은 막는다. MSSQL은 거의 세션 옵션과 변수라 넓게 둔다
    for (let k = first + 1; k < toks.length; k++) {
      const t = toks[k]!
      const w = t.kind === 'word' ? t.text : t.kind === 'var' ? t.text.toUpperCase().replace(/^@@(SESSION\.|GLOBAL\.)?/, (m) => (m.includes('GLOBAL') ? 'GLOBAL' : '')) : ''
      if (w && (SET_BLOCKED.has(w) || w.startsWith('GLOBAL'))) {
        return blocked(no, w, 'set')
      }
      // AI: 스키마를 찾는 차례를 바꾸면 이름만 쓴 함수·표가 다른 스키마의 것으로 바뀐다
      if (o.userFunction && (t.kind === 'word' || t.kind === 'quoted') && nameText(t).toUpperCase() === 'SEARCH_PATH') return blocked(no, 'SEARCH_PATH', 'set')
    }
  }

  // ---- 낱말을 모두 본다 ----
  const explain = h === 'EXPLAIN'
  for (let k = first; k < toks.length; k++) {
    if (skip.has(k)) continue
    const t = toks[k]!
    // 사용자 정의 함수 부르기(스키마.이름( 꼴 포함): 체크한 것만
    if ((t.kind === 'word' || t.kind === 'quoted') && o.userFunction && !(toks[k - 1]?.kind === 'punct' && toks[k - 1]!.text === '.')) {
      const parts = [t]
      let j = k
      while (toks[j + 1]?.kind === 'punct' && toks[j + 1]!.text === '.' && (toks[j + 2]?.kind === 'word' || toks[j + 2]?.kind === 'quoted')) {
        parts.push(toks[j + 2]!)
        j += 2
      }
      if (toks[j + 1]?.kind === 'punct' && toks[j + 1]!.text === '(') {
        const names = parts.map(nameText)
        if (o.userFunction(names) === false) return blocked(no, names.join('.').toUpperCase().slice(0, 120), 'func')
      }
    }
    // MySQL에서 이 데이터 소스 밖의 데이터베이스: db.표·db.표.열, SHOW … FROM db
    if (dialect === 'mysql' && o.otherDatabases && (t.kind === 'word' || t.kind === 'quoted') && !(toks[k - 1]?.kind === 'punct' && toks[k - 1]!.text === '.')) {
      const db = nameText(t).toLowerCase()
      const dotted = toks[k + 1]?.kind === 'punct' && toks[k + 1]!.text === '.'
      if (o.otherDatabases.has(db) && (dotted || h === 'SHOW')) return blocked(no, nameText(t).slice(0, 120), 'database')
    }
    // 함수 부르기는 이름의 마지막 마디로 본다(pg_catalog.pg_read_file(, "pg_read_file"( 도 같다)
    if ((t.kind === 'word' || t.kind === 'quoted') && toks[k + 1]?.kind === 'punct' && toks[k + 1]!.text === '(') {
      const fname = (t.kind === 'quoted' ? t.text : t.raw).toUpperCase()
      if (blockedFunction(dialect, fname)) return blocked(no, fname, 'function')
    }
    if (t.kind !== 'word') continue
    const prev = toks[k - 1]
    const next = toks[k + 1]
    // 이름의 뒷마디(a.delete)는 낱말이 아니다
    if (prev?.kind === 'punct' && prev.text === '.') continue
    const call = next?.kind === 'punct' && next.text === '('
    if (call) {
      if (t.text === 'EXEC' || t.text === 'EXECUTE' || t.text === 'OPENROWSET' || t.text === 'OPENQUERY' || t.text === 'OPENDATASOURCE') return blocked(no, t.text, 'keyword')
      continue
    }
    if (t.text === 'ANALYZE' && explain) continue
    if (t.text === 'INTO') {
      // SELECT … INTO: 임시 테이블(MSSQL #·@, PostgreSQL TEMP), MySQL의 @변수만
      const n1 = toks[k + 1]
      if (dialect === 'mssql' && n1 && isTempName('mssql', n1, temps)) {
        if (n1.kind === 'word') creates.push(n1.raw.toLowerCase())
        if (kind === 'read') kind = 'tempDdl'
        k++
        continue
      }
      if (dialect === 'mysql' && n1?.kind === 'var' && !n1.text.startsWith('@@')) {
        let j = k + 1
        while (toks[j]?.kind === 'var' && !toks[j]!.text.startsWith('@@')) {
          j++
          if (toks[j]?.text === ',') j++
          else break
        }
        k = j - 1
        continue
      }
      // PostgreSQL의 SELECT … INTO TEMP도 막는다(트랜잭션 밖에서 돌아야 해서). 만든 뒤 INSERT … SELECT로
      return blocked(no, 'INTO', 'into')
    }
    if (dialect === 'mssql' && MSSQL_WRITE.has(t.text)) {
      const m = mssqlTemp(toks, k, temps)
      if (m) {
        creates.push(...m.creates)
        drops.push(...m.drops)
        for (const c of m.creates) temps.add(c)
        for (const d of m.drops) temps.delete(d)
        kind = 'tempWrite'
        k = m.next - 1
        continue
      }
    }
    if (BLOCKED[dialect].has(t.text)) {
      // MSSQL: BEGIN TRY / END TRY 등의 흐름은 괜찮고, BEGIN TRAN은 막는다
      if (dialect === 'mssql' && t.text === 'START') return blocked(no, t.text, 'keyword')
      return blocked(no, t.text, 'keyword')
    }
    if (dialect === 'mssql' && t.text === 'BEGIN' && /^(TRAN|TRANSACTION|DISTRIBUTED|DIALOG|CONVERSATION)$/.test(next?.text ?? '')) return blocked(no, 'BEGIN', 'keyword')
    if (dialect !== 'mssql' && (t.text === 'BEGIN' || t.text === 'END') && k === first) return blocked(no, t.text, 'keyword')
    // FOR UPDATE/SHARE(행 잠금)는 UPDATE에 걸린다. MSSQL의 SELECT … FOR XML/JSON은 괜찮다
  }
  // 조회 안에서 만든 MSSQL 임시 테이블(SELECT … INTO #x)도 기억한다
  return { ok: true, statement: { kind, sql: text, run, ...(creates.length ? { creates } : {}), ...(drops.length ? { drops } : {}), ...(proc ? { proc } : {}) } }
}

const MSSQL_WRITE = new Set(['CREATE', 'DROP', 'TRUNCATE', 'INSERT', 'UPDATE', 'DELETE'])

/** MSSQL 묶음 안의 임시 테이블 문장(CREATE TABLE #x, INSERT [INTO] #x, UPDATE [TOP (n)] #x, DELETE [TOP (n)] [FROM] #x, DROP TABLE [IF EXISTS] #x, TRUNCATE TABLE #x). 아니면 undefined */
function mssqlTemp(toks: Token[], at: number, temps: ReadonlySet<string>): { next: number; creates: string[]; drops: string[] } | undefined {
  const h = toks[at]!.text
  let i = at + 1
  const creates: string[] = []
  const drops: string[] = []
  const temp = (parts: Token[]) => tempTarget('mssql', parts, temps)
  if (h === 'CREATE' || h === 'TRUNCATE') {
    if (toks[i]?.text !== 'TABLE') return undefined
    const name = readName(toks, i + 1)
    const tn = temp(name.parts)
    if (!tn || (h === 'CREATE' && name.parts[0]!.kind === 'var')) return undefined
    if (h === 'CREATE') creates.push(tn)
    return { next: name.next, creates, drops }
  }
  if (h === 'DROP') {
    if (toks[i]?.text !== 'TABLE') return undefined
    i++
    if (toks[i]?.text === 'IF' && toks[i + 1]?.text === 'EXISTS') i += 2
    for (;;) {
      const name = readName(toks, i)
      const tn = temp(name.parts)
      if (!tn) return undefined
      drops.push(tn)
      i = name.next
      if (toks[i]?.text === ',') {
        i++
        continue
      }
      return { next: i, creates, drops }
    }
  }
  if ((h === 'UPDATE' || h === 'DELETE') && toks[i]?.text === 'TOP') {
    i++
    if (toks[i]?.text === '(') {
      let d = 0
      for (; i < toks.length; i++) {
        if (toks[i]!.text === '(') d++
        else if (toks[i]!.text === ')' && --d === 0) break
      }
    }
    i++
  }
  if ((h === 'INSERT' && toks[i]?.text === 'INTO') || (h === 'DELETE' && toks[i]?.text === 'FROM')) i++
  const name = readName(toks, i)
  if (!temp(name.parts)) return undefined
  return { next: name.next, creates, drops }
}

/** 프로시저 부르기: 이름 뒤에는 값(인자)만 온다. 체크한 것만 */
function procCall(toks: Token[], at: number, no: number, o: GuardOptions, dialect: Dialect, text: string): { ok: true; statement: Statement } | GuardBlocked {
  // MSSQL: EXEC @ret = proc …
  let i = at
  if (dialect === 'mssql' && toks[i]?.kind === 'var' && toks[i + 1]?.text === '=') i += 2
  const name = readName(toks, i)
  // 이름 뒤에 점이 또 오면(MSSQL의 db..proc) 마디를 다 읽지 못한 것이다
  if (!name.parts.length || name.parts.some((p) => p.kind === 'var') || toks[name.next]?.text === '.') return blocked(no, 'EXEC', 'proc')
  const parts = name.parts.map(nameText)
  if (!o.procAllowed?.(parts)) return blocked(no, parts.join('.').toUpperCase(), 'proc')
  // 인자는 값만 받는다: 문자열, 숫자, 변수, NULL·DEFAULT·TRUE·FALSE, OUTPUT, 형 바꿈(::형). 함수·다른 이름·;는 막는다
  // (프로시저는 읽기 전용 트랜잭션 밖에서 돌므로, 인자에 숨긴 함수가 데이터를 바꿀 수 있다)
  for (let k = name.next; k < toks.length; k++) {
    const t = toks[k]!
    if (t.kind === 'string' || t.kind === 'number' || (t.kind === 'var' && !t.text.startsWith('@@'))) continue
    if (t.kind === 'punct') {
      if (t.text === ';') return blocked(no, ';', 'proc')
      continue
    }
    if (t.kind === 'word') {
      // PostgreSQL의 'x'::text 같은 형 바꿈
      if (dialect === 'postgres' && toks[k - 1]?.text === ':' && toks[k - 2]?.text === ':') continue
      if (toks[k + 1]?.text !== '(' && /^(OUTPUT|OUT|NULL|DEFAULT|TRUE|FALSE|WITH|RECOMPILE)$/.test(t.text)) continue
    }
    return blocked(no, (t.kind === 'quoted' ? t.text : t.text).toUpperCase().slice(0, 40), 'proc')
  }
  return { ok: true, statement: { kind: 'proc', sql: text, run: text, proc: parts } }
}

/** 이름을 그 DB의 따옴표로 감싼다 */
export function quoteIdent(name: string, dialect: Dialect): string {
  if (dialect === 'mysql') return '`' + name.replace(/`/g, '``') + '`'
  if (dialect === 'mssql') return '[' + name.replace(/]/g, ']]') + ']'
  return '"' + name.replace(/"/g, '""') + '"'
}
