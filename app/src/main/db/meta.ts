// DB의 객체 목록(스키마, 테이블, 뷰, 프로시저, 함수, 트리거), 열, 정의(만드는 글), 문자열 검색.
// 앱이 정한 조회만 돌린다(사용자의 글을 섞지 않는다. 찾는 말과 이름은 그 DB의 문자열로 감싼다).
// PostgreSQL은 11 이상, MSSQL은 2012 이상, MySQL은 5.7 이상(MariaDB 10.3 이상)을 본다.

import type { Dialect } from './guard'
import type { Cell, ResultSet } from './drivers'

export type ObjectType = 'schema' | 'table' | 'view' | 'procedure' | 'function' | 'trigger'
export const OBJECT_TYPES: ObjectType[] = ['schema', 'table', 'view', 'procedure', 'function', 'trigger']

export interface DbObject {
  schema: string
  /** 스키마면 없다 */
  name?: string
  type: ObjectType
  /** 트리거가 붙은 테이블 */
  table?: string
  /** PostgreSQL 함수·프로시저의 인자(같은 이름이 여럿일 수 있다) */
  args?: string
}

export interface DbColumn {
  name: string
  type: string
  nullable: boolean
  default?: string
  comment?: string
  key?: boolean
}

export interface SearchHit extends DbObject {
  /** 무엇이 맞았나: 이름, 정의(본문), 열 이름 */
  match: 'name' | 'definition' | 'column'
  column?: string
  /** 정의에서 맞은 줄(1부터)과 그 줄 */
  line?: number
  snippet?: string
}

/** 그 DB의 문자열로 감싼다 */
export function lit(kind: Dialect, s: string): string {
  const body = s.replace(/'/g, "''")
  if (kind === 'mysql') return `'${body.replace(/\\/g, '\\\\')}'`
  if (kind === 'mssql') return `N'${body}'`
  return `'${body}'`
}

/** 이름을 그 DB의 따옴표로 */
export function ident(kind: Dialect, s: string): string {
  if (kind === 'mysql') return '`' + s.replace(/`/g, '``') + '`'
  if (kind === 'mssql') return '[' + s.replace(/]/g, ']]') + ']'
  return '"' + s.replace(/"/g, '""') + '"'
}

const str = (v: Cell | undefined): string => (v === null || v === undefined ? '' : String(v))
const opt = (v: Cell | undefined): string | undefined => (v === null || v === undefined || v === '' ? undefined : String(v))
const yes = (v: Cell | undefined): boolean => v === true || v === 1 || v === '1' || v === 't' || v === 'YES'
const rows = (sets: ResultSet[] | undefined): Cell[][] => (sets ?? []).flatMap((s) => s.rows)

const PG_USER_NS = "n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_(toast|temp)'"
const PG_NOT_EXT = "NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')"
const MS_TYPE = "CASE o.type WHEN 'U' THEN 'table' WHEN 'V' THEN 'view' WHEN 'P' THEN 'procedure' WHEN 'PC' THEN 'procedure' WHEN 'TR' THEN 'trigger' ELSE 'function' END"
const MS_TYPES = "('U','V','P','PC','FN','IF','TF','FS','FT','TR')"
const MS_SCHEMAS = "s.schema_id < 16384 AND s.name NOT IN ('sys', 'INFORMATION_SCHEMA', 'guest')"
const myFilter = (col: string, database: string) =>
  `${col} NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')${database ? ` AND ${col} = ${lit('mysql', database)}` : ''}`

// ---------------- 목록 ----------------

export function objectsSql(kind: Dialect, database: string): string[] {
  if (kind === 'postgres')
    return [
      `SELECT n.nspname, NULL, 'schema', NULL, NULL FROM pg_namespace n WHERE ${PG_USER_NS} ORDER BY 1`,
      `SELECT n.nspname, c.relname, CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END, NULL, NULL FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${PG_USER_NS} AND NOT c.relispartition ORDER BY 1, 2`,
      `SELECT n.nspname, p.proname, CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END, NULL, pg_get_function_identity_arguments(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.prokind IN ('f', 'p') AND ${PG_USER_NS} AND ${PG_NOT_EXT} ORDER BY 1, 2`,
      `SELECT n.nspname, t.tgname, 'trigger', c.relname, NULL FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal AND ${PG_USER_NS} ORDER BY 1, 2`,
    ]
  if (kind === 'mssql')
    return [
      `SELECT s.name, NULL, 'schema', NULL, NULL FROM sys.schemas s WHERE ${MS_SCHEMAS} ORDER BY 1`,
      `SELECT s.name, o.name, ${MS_TYPE}, OBJECT_NAME(o.parent_object_id), NULL FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE o.is_ms_shipped = 0 AND o.type IN ${MS_TYPES} ORDER BY 1, 2`,
    ]
  return [
    `SELECT SCHEMA_NAME, NULL, 'schema', NULL, NULL FROM information_schema.SCHEMATA WHERE ${myFilter('SCHEMA_NAME', database)} ORDER BY 1`,
    `SELECT TABLE_SCHEMA, TABLE_NAME, IF(TABLE_TYPE = 'VIEW', 'view', 'table'), NULL, NULL FROM information_schema.TABLES WHERE ${myFilter('TABLE_SCHEMA', database)} ORDER BY 1, 2`,
    `SELECT ROUTINE_SCHEMA, ROUTINE_NAME, LOWER(ROUTINE_TYPE), NULL, NULL FROM information_schema.ROUTINES WHERE ${myFilter('ROUTINE_SCHEMA', database)} ORDER BY 1, 2`,
    `SELECT TRIGGER_SCHEMA, TRIGGER_NAME, 'trigger', EVENT_OBJECT_TABLE, NULL FROM information_schema.TRIGGERS WHERE ${myFilter('TRIGGER_SCHEMA', database)} ORDER BY 1, 2`,
  ]
}

export function parseObjects(sets: ResultSet[][]): DbObject[] {
  const out: DbObject[] = []
  for (const r of sets.flatMap((s) => rows(s))) {
    const type = str(r[2]) as ObjectType
    if (!OBJECT_TYPES.includes(type)) continue
    out.push({ schema: str(r[0]), ...(opt(r[1]) ? { name: str(r[1]) } : {}), type, ...(opt(r[3]) ? { table: str(r[3]) } : {}), ...(r[4] !== null && r[4] !== undefined ? { args: str(r[4]) } : {}) })
  }
  return out
}

// ---------------- 열 ----------------

export function columnsSql(kind: Dialect, schema: string, name: string): string {
  if (kind === 'postgres')
    return `SELECT a.attname, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull, pg_get_expr(d.adbin, d.adrelid), col_description(c.oid, a.attnum), EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary AND a.attnum = ANY (i.indkey)) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE n.nspname = ${lit(kind, schema)} AND c.relname = ${lit(kind, name)} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`
  if (kind === 'mssql') {
    const t = 'TYPE_NAME(c.user_type_id)'
    return `SELECT c.name, ${t} + CASE WHEN ${t} IN ('varchar', 'char', 'varbinary', 'binary') THEN '(' + IIF(c.max_length = -1, 'max', CAST(c.max_length AS varchar(8))) + ')' WHEN ${t} IN ('nvarchar', 'nchar') THEN '(' + IIF(c.max_length = -1, 'max', CAST(c.max_length / 2 AS varchar(8))) + ')' WHEN ${t} IN ('decimal', 'numeric') THEN '(' + CAST(c.precision AS varchar(4)) + ', ' + CAST(c.scale AS varchar(4)) + ')' ELSE '' END, c.is_nullable, OBJECT_DEFINITION(c.default_object_id), CAST(ep.value AS nvarchar(4000)), CAST(CASE WHEN EXISTS (SELECT 1 FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id WHERE i.object_id = c.object_id AND i.is_primary_key = 1 AND ic.column_id = c.column_id) THEN 1 ELSE 0 END AS bit) FROM sys.columns c LEFT JOIN sys.extended_properties ep ON ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.class = 1 AND ep.name = 'MS_Description' WHERE c.object_id = OBJECT_ID(${lit(kind, `${ident(kind, schema)}.${ident(kind, name)}`)}) ORDER BY c.column_id`
  }
  return `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE = 'YES', COLUMN_DEFAULT, COLUMN_COMMENT, COLUMN_KEY = 'PRI' FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ${lit(kind, schema)} AND TABLE_NAME = ${lit(kind, name)} ORDER BY ORDINAL_POSITION`
}

export function parseColumns(sets: ResultSet[]): DbColumn[] {
  return rows(sets).map((r) => ({
    name: str(r[0]),
    type: str(r[1]),
    nullable: yes(r[2]),
    ...(opt(r[3]) ? { default: str(r[3]) } : {}),
    ...(opt(r[4]) ? { comment: str(r[4]) } : {}),
    ...(yes(r[5]) ? { key: true } : {}),
  }))
}

// ---------------- 정의 ----------------

/** 정의를 읽는 조회들. 테이블은 열(첫째)과 제약·색인(뒤)을 읽어 글로 만든다 */
export function definitionSql(kind: Dialect, type: ObjectType, schema: string, name: string): string[] {
  const s = lit(kind, schema)
  const n = lit(kind, name)
  if (kind === 'postgres') {
    const rel = `(SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ${s} AND c.relname = ${n})`
    if (type === 'procedure' || type === 'function') return [`SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = ${s} AND p.proname = ${n} AND p.prokind IN ('f', 'p') ORDER BY p.oid`]
    if (type === 'view') return [`SELECT 'CREATE ' || CASE c.relkind WHEN 'm' THEN 'MATERIALIZED VIEW ' ELSE 'OR REPLACE VIEW ' END || quote_ident(n.nspname) || '.' || quote_ident(c.relname) || ' AS' || chr(10) || pg_get_viewdef(c.oid, true) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ${s} AND c.relname = ${n} AND c.relkind IN ('v', 'm')`]
    if (type === 'trigger') return [`SELECT pg_get_triggerdef(t.oid, true) || ';' || chr(10) || chr(10) || pg_get_functiondef(t.tgfoid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ${s} AND t.tgname = ${n} AND NOT t.tgisinternal`]
    if (type === 'table')
      return [
        columnsSql(kind, schema, name),
        `SELECT 'CONSTRAINT ' || quote_ident(conname) || ' ' || pg_get_constraintdef(oid, true) FROM pg_constraint WHERE conrelid = ${rel} ORDER BY contype = 'p' DESC, conname`,
        `SELECT indexdef || ';' FROM pg_indexes WHERE schemaname = ${s} AND tablename = ${n} AND indexname NOT IN (SELECT conname FROM pg_constraint WHERE conrelid = ${rel}) ORDER BY indexname`,
        `SELECT 'COMMENT ON TABLE ' || quote_ident(${s}) || '.' || quote_ident(${n}) || ' IS ' || quote_literal(obj_description(${rel}, 'pg_class')) || ';' WHERE obj_description(${rel}, 'pg_class') IS NOT NULL`,
      ]
    return []
  }
  if (kind === 'mssql') {
    const id = `OBJECT_ID(${lit(kind, `${ident(kind, schema)}.${ident(kind, name)}`)})`
    if (type === 'table')
      return [
        columnsSql(kind, schema, name),
        `SELECT i.name, i.is_primary_key, i.is_unique, i.type_desc, c.name, ic.is_descending_key, ic.is_included_column FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id WHERE i.object_id = ${id} AND i.name IS NOT NULL ORDER BY i.is_primary_key DESC, i.name, ic.is_included_column, ic.key_ordinal`,
        `SELECT fk.name, pc.name, SCHEMA_NAME(rt.schema_id), rt.name, rc.name FROM sys.foreign_keys fk JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id JOIN sys.tables rt ON rt.object_id = fkc.referenced_object_id JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id WHERE fk.parent_object_id = ${id} ORDER BY fk.name, fkc.constraint_column_id`,
      ]
    return [`SELECT OBJECT_DEFINITION(${id})`]
  }
  const full = `${ident(kind, schema)}.${ident(kind, name)}`
  const show = { table: 'TABLE', view: 'VIEW', procedure: 'PROCEDURE', function: 'FUNCTION', trigger: 'TRIGGER' } as const
  if (type === 'schema') return []
  const out = [`SHOW CREATE ${show[type]} ${full}`]
  // 권한이 모자라 SHOW CREATE의 본문이 비면 information_schema의 본문을 쓴다
  if (type === 'procedure' || type === 'function') out.push(`SELECT ROUTINE_DEFINITION FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ${s} AND ROUTINE_NAME = ${n} AND ROUTINE_TYPE = ${lit(kind, type.toUpperCase())}`)
  return out
}

/** 정의 글. 없으면 undefined */
export function parseDefinition(kind: Dialect, type: ObjectType, schema: string, name: string, sets: ResultSet[][]): string | undefined {
  if (type === 'table' && kind !== 'mysql') {
    const cols = parseColumns(sets[0] ?? [])
    if (!cols.length) return undefined
    const q = (x: string) => ident(kind, x)
    const lines = cols.map((c) => `  ${q(c.name)} ${c.type}${c.nullable ? '' : ' NOT NULL'}${c.default ? ` DEFAULT ${c.default}` : ''}`)
    const tail: string[] = []
    if (kind === 'postgres') {
      for (const r of rows(sets[1])) lines.push(`  ${str(r[0])}`)
      for (const r of rows(sets[2])) tail.push(str(r[0]))
      for (const r of rows(sets[3])) tail.push(str(r[0]))
      for (const c of cols) if (c.comment) tail.push(`COMMENT ON COLUMN ${q(schema)}.${q(name)}.${q(c.name)} IS ${lit(kind, c.comment)};`)
    } else {
      // 색인: 이름마다 열을 모은다
      const idx = new Map<string, { pk: boolean; unique: boolean; type: string; cols: string[]; incl: string[] }>()
      for (const r of rows(sets[1])) {
        const k = str(r[0])
        const e = idx.get(k) ?? { pk: yes(r[1]), unique: yes(r[2]), type: str(r[3]), cols: [], incl: [] }
        ;(yes(r[6]) ? e.incl : e.cols).push(`${q(str(r[4]))}${yes(r[5]) ? ' DESC' : ''}`)
        idx.set(k, e)
      }
      for (const [k, e] of idx) {
        if (e.pk) lines.push(`  CONSTRAINT ${q(k)} PRIMARY KEY ${e.type === 'CLUSTERED' ? 'CLUSTERED ' : ''}(${e.cols.join(', ')})`)
        else tail.push(`CREATE ${e.unique ? 'UNIQUE ' : ''}${e.type === 'CLUSTERED' ? 'CLUSTERED ' : 'NONCLUSTERED '}INDEX ${q(k)} ON ${q(schema)}.${q(name)} (${e.cols.join(', ')})${e.incl.length ? ` INCLUDE (${e.incl.join(', ')})` : ''};`)
      }
      const fks = new Map<string, { cols: string[]; ref: string; refCols: string[] }>()
      for (const r of rows(sets[2])) {
        const k = str(r[0])
        const e = fks.get(k) ?? { cols: [], ref: `${q(str(r[2]))}.${q(str(r[3]))}`, refCols: [] }
        e.cols.push(q(str(r[1])))
        e.refCols.push(q(str(r[4])))
        fks.set(k, e)
      }
      for (const [k, e] of fks) lines.push(`  CONSTRAINT ${q(k)} FOREIGN KEY (${e.cols.join(', ')}) REFERENCES ${e.ref} (${e.refCols.join(', ')})`)
      for (const c of cols) if (c.comment) tail.push(`-- ${c.name}: ${c.comment.replace(/\s+/g, ' ')}`)
    }
    return [`CREATE TABLE ${q(schema)}.${q(name)} (\n${lines.join(',\n')}\n);`, ...tail].join('\n\n').trim()
  }
  if (kind === 'mysql') {
    const set = sets[0]?.find((x) => x.rows.length)
    if (set) {
      // SHOW CREATE의 열 이름: Create Table, Create View, Create Procedure, Create Function, SQL Original Statement
      const i = set.columns.findIndex((c) => /^Create (Table|View|Procedure|Function)$|^SQL Original Statement$/i.test(c))
      const v = i >= 0 ? set.rows[0]![i] : undefined
      if (opt(v ?? null)) return str(v!)
    }
    const fb = rows(sets[1])[0]?.[0]
    return opt(fb ?? null) ? `-- ${type} ${schema}.${name} (body only)\n${str(fb!)}` : undefined
  }
  const parts = sets.flatMap((s) => rows(s)).map((r) => opt(r[0] ?? null)).filter((x): x is string => !!x)
  return parts.length ? parts.join('\n\n') : undefined
}

// ---------------- 검색 ----------------

/** 이름·정의·열 이름에서 찾는다. 각 조회는 (스키마, 이름, 종류, 테이블, 정의, 열) */
export function searchSql(kind: Dialect, database: string, q: string, limit: number): string[] {
  const Q = lit(kind, q.toLowerCase())
  if (kind === 'postgres') {
    const has = (x: string) => `strpos(lower(${x}), ${Q}) > 0`
    return [
      `SELECT n.nspname, NULL, 'schema', NULL, NULL, NULL FROM pg_namespace n WHERE ${PG_USER_NS} AND ${has('n.nspname')} LIMIT ${limit}`,
      `SELECT n.nspname, c.relname, CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END, NULL, CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid, true) END, NULL FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${PG_USER_NS} AND NOT c.relispartition AND (${has('c.relname')} OR (c.relkind IN ('v', 'm') AND ${has('pg_get_viewdef(c.oid, true)')})) LIMIT ${limit}`,
      `SELECT n.nspname, p.proname, CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END, NULL, p.prosrc, NULL FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.prokind IN ('f', 'p') AND ${PG_USER_NS} AND ${PG_NOT_EXT} AND (${has('p.proname')} OR ${has('p.prosrc')}) LIMIT ${limit}`,
      `SELECT n.nspname, t.tgname, 'trigger', c.relname, pg_get_triggerdef(t.oid, true), NULL FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal AND ${PG_USER_NS} AND (${has('t.tgname')} OR ${has('pg_get_triggerdef(t.oid, true)')}) LIMIT ${limit}`,
      `SELECT n.nspname, c.relname, CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END, NULL, NULL, a.attname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${PG_USER_NS} AND NOT c.relispartition AND a.attnum > 0 AND NOT a.attisdropped AND ${has('a.attname')} LIMIT ${limit}`,
    ]
  }
  if (kind === 'mssql') {
    const has = (x: string) => `CHARINDEX(${Q}, LOWER(${x})) > 0`
    return [
      `SELECT s.name, NULL, 'schema', NULL, NULL, NULL FROM sys.schemas s WHERE ${MS_SCHEMAS} AND ${has('s.name')}`,
      `SELECT TOP (${limit}) s.name, o.name, ${MS_TYPE}, OBJECT_NAME(o.parent_object_id), m.definition, NULL FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id LEFT JOIN sys.sql_modules m ON m.object_id = o.object_id WHERE o.is_ms_shipped = 0 AND o.type IN ${MS_TYPES} AND (${has('o.name')} OR ${has('m.definition')})`,
      `SELECT TOP (${limit}) s.name, o.name, CASE o.type WHEN 'V' THEN 'view' ELSE 'table' END, NULL, NULL, c.name FROM sys.columns c JOIN sys.objects o ON o.object_id = c.object_id JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE o.is_ms_shipped = 0 AND o.type IN ('U', 'V') AND ${has('c.name')}`,
    ]
  }
  const has = (x: string) => `LOCATE(${Q}, LOWER(${x})) > 0`
  return [
    `SELECT SCHEMA_NAME, NULL, 'schema', NULL, NULL, NULL FROM information_schema.SCHEMATA WHERE ${myFilter('SCHEMA_NAME', database)} AND ${has('SCHEMA_NAME')} LIMIT ${limit}`,
    `SELECT TABLE_SCHEMA, TABLE_NAME, IF(TABLE_TYPE = 'VIEW', 'view', 'table'), NULL, NULL, NULL FROM information_schema.TABLES WHERE ${myFilter('TABLE_SCHEMA', database)} AND ${has('TABLE_NAME')} LIMIT ${limit}`,
    `SELECT TABLE_SCHEMA, TABLE_NAME, 'view', NULL, VIEW_DEFINITION, NULL FROM information_schema.VIEWS WHERE ${myFilter('TABLE_SCHEMA', database)} AND ${has('VIEW_DEFINITION')} LIMIT ${limit}`,
    `SELECT ROUTINE_SCHEMA, ROUTINE_NAME, LOWER(ROUTINE_TYPE), NULL, ROUTINE_DEFINITION, NULL FROM information_schema.ROUTINES WHERE ${myFilter('ROUTINE_SCHEMA', database)} AND (${has('ROUTINE_NAME')} OR ${has('ROUTINE_DEFINITION')}) LIMIT ${limit}`,
    `SELECT TRIGGER_SCHEMA, TRIGGER_NAME, 'trigger', EVENT_OBJECT_TABLE, ACTION_STATEMENT, NULL FROM information_schema.TRIGGERS WHERE ${myFilter('TRIGGER_SCHEMA', database)} AND (${has('TRIGGER_NAME')} OR ${has('ACTION_STATEMENT')}) LIMIT ${limit}`,
    `SELECT c.TABLE_SCHEMA, c.TABLE_NAME, IF(t.TABLE_TYPE = 'VIEW', 'view', 'table'), NULL, NULL, c.COLUMN_NAME FROM information_schema.COLUMNS c JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME WHERE ${myFilter('c.TABLE_SCHEMA', database)} AND ${has('c.COLUMN_NAME')} LIMIT ${limit}`,
  ]
}

/** 찾은 행을 결과로. 정의에서 맞았으면 그 줄을 보인다. 같은 객체가 여러 번 맞으면(이름과 정의) 하나로 */
export function parseSearch(q: string, sets: ResultSet[][], types: ObjectType[] | undefined, limit: number): SearchHit[] {
  const needle = q.toLowerCase()
  const out: SearchHit[] = []
  const seen = new Set<string>()
  for (const r of sets.flatMap((s) => rows(s))) {
    const type = str(r[2]) as ObjectType
    if (!OBJECT_TYPES.includes(type) || (types?.length && !types.includes(type))) continue
    const base: DbObject = { schema: str(r[0]), ...(opt(r[1]) ? { name: str(r[1]) } : {}), type, ...(opt(r[3]) ? { table: str(r[3]) } : {}) }
    const column = opt(r[5])
    const def = opt(r[4])
    const label = base.name ?? base.schema
    let hit: SearchHit
    if (column) hit = { ...base, match: 'column', column }
    else if (label.toLowerCase().includes(needle)) hit = { ...base, match: 'name' }
    else if (def) {
      const lines = def.split(/\r?\n/)
      const i = lines.findIndex((l) => l.toLowerCase().includes(needle))
      hit = { ...base, match: 'definition', ...(i >= 0 ? { line: i + 1, snippet: lines[i]!.trim().slice(0, 300) } : {}) }
    } else continue
    const key = `${hit.type}\0${hit.schema}\0${hit.name ?? ''}\0${hit.column ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(hit)
    if (out.length >= limit) break
  }
  // 이름이 맞은 것 먼저
  const rank = { name: 0, definition: 1, column: 2 }
  return out.sort((a, b) => rank[a.match] - rank[b.match])
}

// ---------------- 계정 권한 ----------------

/** 이 계정이 데이터를 바꿀 수 있는가(읽기 전용 계정을 쓰라고 알리려고) */
/** 서버의 데이터베이스 목록(시스템 것은 뺀다) */
export function databasesSql(kind: Dialect): string {
  if (kind === 'postgres') return 'SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname'
  if (kind === 'mysql') return "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema','performance_schema','mysql','sys') ORDER BY schema_name"
  return 'SELECT name FROM sys.databases WHERE database_id > 4 AND HAS_DBACCESS(name) = 1 ORDER BY name'
}

export function parseDatabases(_kind: Dialect, sets: ResultSet[]): string[] {
  return rows(sets)
    .map((r) => str(r[0]))
    .filter(Boolean)
    .slice(0, 2000)
}

export function writableSql(kind: Dialect): string {
  if (kind === 'postgres')
    return `SELECT r.rolsuper OR has_database_privilege(current_database(), 'CREATE') OR EXISTS (SELECT 1 FROM information_schema.role_table_grants g WHERE g.grantee IN (current_user, 'PUBLIC') AND g.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE') AND g.table_schema NOT IN ('pg_catalog', 'information_schema')) OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND c.relowner = r.oid AND ${PG_USER_NS}) FROM pg_roles r WHERE r.rolname = current_user`
  if (kind === 'mssql')
    return "SELECT CAST(CASE WHEN IS_SRVROLEMEMBER('sysadmin') = 1 OR IS_ROLEMEMBER('db_owner') = 1 OR IS_ROLEMEMBER('db_datawriter') = 1 OR IS_ROLEMEMBER('db_ddladmin') = 1 OR HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'INSERT') = 1 OR HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'UPDATE') = 1 OR HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'DELETE') = 1 OR HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'ALTER') = 1 THEN 1 ELSE 0 END AS bit)"
  return 'SHOW GRANTS'
}

export function parseWritable(kind: Dialect, sets: ResultSet[]): boolean {
  if (kind !== 'mysql') return yes(rows(sets)[0]?.[0])
  return rows(sets).some((r) => /\bGRANT\b.*\b(ALL PRIVILEGES|INSERT|UPDATE|DELETE|DROP|ALTER|SUPER)\b/i.test(str(r[0])))
}
