import { describe, expect, it } from 'vitest'
import { checkSql, splitGo, tokenize, type Dialect, type GuardResult } from '../src/main/db/guard'

const ALL: Dialect[] = ['mssql', 'mysql', 'postgres']
const ok = (r: GuardResult) => {
  if (!r.ok) throw new Error(`막힘: ${r.word} ${r.reason}`)
  return r.statements
}
const no = (r: GuardResult) => {
  if (r.ok) throw new Error(`통과함: ${r.statements.map((s) => s.kind).join(',')}`)
  return r
}

describe('조회는 통과', () => {
  it.each(ALL)('%s: SELECT, WITH, 괄호, UNION', (d) => {
    expect(ok(checkSql('select * from users where id = 1', d))[0]!.kind).toBe('read')
    ok(checkSql('WITH a AS (SELECT 1 AS x) SELECT x FROM a', d))
    ok(checkSql('(SELECT 1) UNION ALL (SELECT 2)', d))
    ok(checkSql("SELECT REPLACE(name, 'a', 'b'), LEFT(name, 2) FROM t", d))
  })
  it('이름·문자열·주석 안의 금지 낱말은 상관없다', () => {
    ok(checkSql("SELECT 'delete from x; drop table y' AS s", 'postgres'))
    ok(checkSql('SELECT "update", "drop" FROM "insert"', 'postgres'))
    ok(checkSql('SELECT [delete], [drop table] FROM [dbo].[update]', 'mssql'))
    ok(checkSql('SELECT `delete` FROM `update`', 'mysql'))
    ok(checkSql('SELECT 1 -- drop table x\n', 'postgres'))
    ok(checkSql('SELECT 1 /* delete from y */', 'mssql'))
    ok(checkSql('SELECT t.delete, t.update FROM t', 'postgres'))
    ok(checkSql("SELECT $$ drop table x $$, $tag$ delete $tag$", 'postgres'))
  })
  it('SHOW, DESCRIBE, EXPLAIN', () => {
    ok(checkSql('SHOW TABLES', 'mysql'))
    ok(checkSql('DESCRIBE users', 'mysql'))
    ok(checkSql('SHOW search_path', 'postgres'))
    ok(checkSql('EXPLAIN SELECT * FROM t', 'postgres'))
  })
  it('여러 문장', () => {
    expect(ok(checkSql('SELECT 1; SELECT 2;', 'postgres'))).toHaveLength(2)
    // MSSQL은 묶음 하나가 한 문장이다
    expect(ok(checkSql('SELECT 1; SELECT 2', 'mssql'))).toHaveLength(1)
  })
  it('MSSQL 변수와 흐름', () => {
    ok(checkSql("DECLARE @n INT = 3; SET @n = @n + 1; IF @n > 2 BEGIN SELECT @n END ELSE SELECT 0", 'mssql'))
    ok(checkSql('SET NOCOUNT ON; SELECT 1', 'mssql'))
    ok(checkSql('SELECT name FROM sys.objects FOR JSON PATH', 'mssql'))
  })
  it('세션 설정은 일부만', () => {
    ok(checkSql('SET search_path TO app, public', 'postgres'))
    ok(checkSql("SET statement_timeout = '5s'", 'postgres'))
    ok(checkSql('SET @a = 1', 'mysql'))
    no(checkSql('SET ROLE admin', 'postgres'))
    no(checkSql('SET SESSION AUTHORIZATION admin', 'postgres'))
    no(checkSql('SET default_transaction_read_only = off', 'postgres'))
    no(checkSql('SET GLOBAL max_connections = 1', 'mysql'))
    no(checkSql('SET @@global.read_only = 0', 'mysql'))
    no(checkSql('SET transaction_read_only = 0', 'mysql'))
  })
})

describe('바꾸는 명령은 막음', () => {
  const bad = [
    'DELETE FROM users',
    'UPDATE users SET a = 1',
    'INSERT INTO users VALUES (1)',
    'TRUNCATE TABLE users',
    'DROP TABLE users',
    'ALTER TABLE users ADD c INT',
    'CREATE TABLE x (a INT)',
    'CREATE VIEW v AS SELECT 1',
    'GRANT SELECT ON t TO u',
    'MERGE INTO t USING s ON 1=1 WHEN MATCHED THEN DELETE',
  ]
  it.each(ALL)('%s', (d) => {
    for (const s of bad) no(checkSql(s, d))
  })
  it('조회 뒤에 숨긴 문장', () => {
    expect(no(checkSql('SELECT 1; DELETE FROM users', 'postgres')).statement).toBe(2)
    no(checkSql('SELECT 1 DELETE FROM users', 'mssql'))
    no(checkSql('SELECT 1; DROP TABLE users', 'mysql'))
  })
  it('WITH 안의 바꾸는 문장(PostgreSQL)', () => {
    no(checkSql('WITH d AS (DELETE FROM users RETURNING *) SELECT * FROM d', 'postgres'))
  })
  it('SELECT INTO는 임시 테이블만', () => {
    no(checkSql('SELECT * INTO backup FROM users', 'mssql'))
    no(checkSql('SELECT * INTO new_t FROM users', 'postgres'))
    no(checkSql("SELECT * FROM t INTO OUTFILE '/tmp/x'", 'mysql'))
    const s = ok(checkSql('SELECT * INTO #tmp FROM users', 'mssql'))
    expect(s[0]!.creates).toEqual(['#tmp'])
    // PostgreSQL·MySQL은 조회로 채우며 만들기를 막는다(만들기는 읽기 전용 트랜잭션 밖에서 돈다)
    no(checkSql('SELECT * INTO TEMP t1 FROM users', 'postgres'))
    expect(no(checkSql('CREATE TEMP TABLE t1 AS SELECT * FROM users', 'postgres')).reason).toBe('into')
    no(checkSql('CREATE TEMPORARY TABLE t1 SELECT * FROM users', 'mysql'))
    no(checkSql('CREATE TEMPORARY TABLE t1 AS (SELECT 1)', 'mysql'))
    ok(checkSql('CREATE TEMP TABLE t1 (a int, b text DEFAULT now(), c int GENERATED ALWAYS AS (a + 1) STORED)', 'postgres'))
    ok(checkSql('CREATE TEMPORARY TABLE t1 LIKE users', 'mysql'))
    ok(checkSql('SELECT COUNT(*) INTO @n FROM users', 'mysql'))
  })
  it('동적 SQL과 바깥 연결', () => {
    no(checkSql("EXEC('DELETE FROM users')", 'mssql'))
    no(checkSql("EXEC sp_executesql N'DELETE FROM users'", 'mssql'))
    no(checkSql("SELECT * FROM OPENROWSET('SQLNCLI', 'x', 'SELECT 1')", 'mssql'))
    no(checkSql("SELECT * FROM OPENQUERY(srv, 'SELECT 1')", 'mssql'))
    no(checkSql("SELECT dblink_exec('x', 'DELETE FROM t')", 'postgres'))
    no(checkSql("SELECT pg_read_file('/etc/passwd')", 'postgres'))
    no(checkSql("SELECT set_config('default_transaction_read_only', 'off', false)", 'postgres'))
    no(checkSql("SELECT LOAD_FILE('/etc/passwd')", 'mysql'))
    no(checkSql("DO $$ BEGIN DELETE FROM t; END $$", 'postgres'))
    no(checkSql("PREPARE s FROM 'DELETE FROM t'", 'mysql'))
  })
  it('트랜잭션·잠금·전환', () => {
    no(checkSql('BEGIN TRAN; SELECT 1', 'mssql'))
    no(checkSql('COMMIT', 'postgres'))
    no(checkSql('BEGIN', 'postgres'))
    no(checkSql('USE master', 'mssql'))
    no(checkSql('SELECT * FROM t FOR UPDATE', 'postgres'))
    no(checkSql('LOCK TABLE t', 'postgres'))
    no(checkSql('EXPLAIN ANALYZE DELETE FROM t', 'postgres'))
  })
  it('MySQL의 실행되는 주석과 닫히지 않은 글', () => {
    expect(no(checkSql('SELECT 1 /*!50000 , (DELETE FROM t) */', 'mysql')).reason).toBe('comment')
    no(checkSql("SELECT 'abc", 'postgres'))
    no(checkSql('SELECT 1 /* x', 'mssql'))
    no(checkSql('', 'postgres'))
    no(checkSql('  ;  ', 'postgres'))
  })
  it('문자열의 \\ 벗김: 서버와 같게 읽고, 읽는 방식을 바꾸는 SET은 막는다', () => {
    // MySQL은 \로 벗긴다: 아래는 문자열 하나다(연결할 때 NO_BACKSLASH_ESCAPES를 뺀다)
    ok(checkSql("SELECT 'a\\'; DELETE FROM t; SELECT '", 'mysql'))
    ok(checkSql("SELECT 'it\\'s'", 'mysql'))
    // PostgreSQL은 벗기지 않는다: 'a\'에서 문자열이 끝나 DELETE가 드러난다. E'…'는 벗긴다
    no(checkSql("SELECT 'a\\'; DELETE FROM t; --'", 'postgres'))
    ok(checkSql("SELECT E'a\\'; DELETE FROM t; --'", 'postgres'))
    no(checkSql("SET sql_mode = 'NO_BACKSLASH_ESCAPES'", 'mysql'))
    no(checkSql("SET SESSION sql_mode = ''", 'mysql'))
    no(checkSql("SET @@session.sql_mode = ''", 'mysql'))
    no(checkSql('SET NAMES gbk', 'mysql'))
    no(checkSql('SET standard_conforming_strings = off', 'postgres'))
    no(checkSql("SET client_encoding = 'SJIS'", 'postgres'))
  })
})

describe('임시 테이블', () => {
  it('MSSQL: #이름과 @표 변수', () => {
    const s = ok(checkSql('CREATE TABLE #t (a INT); INSERT INTO #t SELECT id FROM users; UPDATE #t SET a = 2; DELETE FROM #t; SELECT * FROM #t; DROP TABLE #t', 'mssql'))
    expect(s[0]!.kind).toBe('tempWrite')
    ok(checkSql('DECLARE @t TABLE (a INT); INSERT INTO @t VALUES (1); SELECT * FROM @t', 'mssql'))
    ok(checkSql('TRUNCATE TABLE #t', 'mssql'))
    no(checkSql('CREATE TABLE t (a INT)', 'mssql'))
    no(checkSql('INSERT INTO #t SELECT 1; INSERT INTO users VALUES (1)', 'mssql'))
    no(checkSql('DROP TABLE #t, users', 'mssql'))
  })
  it('PostgreSQL: TEMP 테이블을 만들면 그 세션에서 고칠 수 있다', () => {
    const s = ok(checkSql('CREATE TEMP TABLE t1 (a int); INSERT INTO t1 VALUES (1); UPDATE t1 SET a = 2; DELETE FROM t1; SELECT * FROM t1', 'postgres'))
    expect(s.map((x) => x.kind)).toEqual(['tempDdl', 'tempWrite', 'tempWrite', 'tempWrite', 'read'])
    expect(s[0]!.creates).toEqual(['t1'])
    no(checkSql('INSERT INTO t1 VALUES (1)', 'postgres'))
    ok(checkSql('INSERT INTO t1 VALUES (1)', 'postgres', { tempTables: new Set(['t1']) }))
    ok(checkSql('INSERT INTO pg_temp.t2 VALUES (1)', 'postgres'))
    no(checkSql('CREATE TABLE t1 (a int)', 'postgres'))
    no(checkSql('CREATE UNLOGGED TABLE t1 (a int)', 'postgres'))
  })
  it('PostgreSQL: 임시 테이블 지우기는 pg_temp로만 돈다(같은 이름의 진짜 테이블을 지우지 않게)', () => {
    const s = ok(checkSql('DROP TABLE t1', 'postgres', { tempTables: new Set(['t1']) }))
    expect(s[0]!.run).toBe('DROP TABLE IF EXISTS pg_temp."t1"')
    expect(s[0]!.drops).toEqual(['t1'])
    no(checkSql('DROP TABLE t1 CASCADE; DROP TABLE users', 'postgres', { tempTables: new Set(['t1']) }))
    expect(ok(checkSql('TRUNCATE t1', 'postgres', { tempTables: new Set(['t1']) }))[0]!.run).toBe('TRUNCATE pg_temp."t1"')
  })
  it('MySQL: CREATE TEMPORARY TABLE, 지우기는 DROP TEMPORARY로만', () => {
    const s = ok(checkSql('CREATE TEMPORARY TABLE tt (a INT); INSERT INTO tt VALUES (1); DROP TABLE tt', 'mysql'))
    expect(s[2]!.run).toBe('DROP TEMPORARY TABLE IF EXISTS `tt`')
    no(checkSql('TRUNCATE TABLE tt', 'mysql', { tempTables: new Set(['tt']) }))
    no(checkSql('CREATE TABLE tt (a INT)', 'mysql'))
  })
  it('세션에서 지운 임시 테이블은 다시 고칠 수 없다', () => {
    no(checkSql('CREATE TEMP TABLE t1 (a int); DROP TABLE t1; INSERT INTO t1 VALUES (1)', 'postgres'))
  })
})

describe('프로시저는 체크한 것만', () => {
  const allow = (names: string[]) => (n: string[]) => names.includes(n.join('.').toLowerCase())
  it('MSSQL', () => {
    const o = { procAllowed: allow(['dbo.report_daily']) }
    const s = ok(checkSql("EXEC dbo.report_daily @day = '2026-01-01'", 'mssql', o))
    expect(s[0]).toMatchObject({ kind: 'proc', proc: ['dbo', 'report_daily'] })
    ok(checkSql('EXEC [dbo].[report_daily]', 'mssql', o))
    ok(checkSql('EXECUTE @r = dbo.report_daily 1, 2', 'mssql', o))
    ok(checkSql('dbo.report_daily', 'mssql', o))
    no(checkSql('EXEC dbo.purge_all', 'mssql', o))
    no(checkSql('EXEC @name', 'mssql', o))
    no(checkSql('EXEC dbo.report_daily; DELETE FROM users', 'mssql', o))
  })
  it('PostgreSQL·MySQL의 CALL', () => {
    ok(checkSql('CALL app.refresh_cache(1)', 'postgres', { procAllowed: allow(['app.refresh_cache']) }))
    ok(checkSql('CALL refresh_cache()', 'mysql', { procAllowed: allow(['refresh_cache']) }))
    no(checkSql('CALL drop_everything()', 'mysql', { procAllowed: allow(['refresh_cache']) }))
    no(checkSql('CALL x()', 'postgres'))
  })
})

describe('글 나누기', () => {
  it('GO로 묶음을 나눈다', () => {
    expect(splitGo('SELECT 1\nGO\nSELECT 2\n go \nSELECT 3')).toEqual(['SELECT 1', 'SELECT 2', 'SELECT 3'])
    expect(splitGo('SELECT 1 AS go')).toEqual(['SELECT 1 AS go'])
  })
  it('따옴표 이름은 벗긴 이름이 된다', () => {
    const t = tokenize('SELECT [a]]b], "c""d"', 'mssql')!
    expect(t.filter((x) => x.kind === 'quoted').map((x) => x.text)).toEqual(['a]b', 'c"d'])
  })
})

describe('검사를 비껴가는 글도 막음', () => {
  const allow = (names: string[]) => (n: string[]) => names.includes(n.join('.').toLowerCase())
  it('MSSQL: #이름을 별칭·CTE 이름으로 써서 진짜 표를 고치는 것', () => {
    no(checkSql("UPDATE [#a] SET Name='x' FROM dbo.Users AS [#a]", 'mssql'))
    no(checkSql('DELETE [#a] FROM dbo.Users AS [#a]', 'mssql'))
    no(checkSql('DELETE #a FROM dbo.Users #a', 'mssql'))
    no(checkSql('WITH [#c] AS (SELECT * FROM dbo.Users) DELETE FROM [#c]', 'mssql'))
    no(checkSql('WITH a AS (SELECT 1 x), [#c] (x) AS (SELECT * FROM dbo.Users) DELETE FROM [#c]', 'mssql'))
    // 진짜 임시 테이블은 그대로
    ok(checkSql('INSERT #t VALUES (1); SELECT * FROM #t t JOIN #u u ON t.id = u.id; UPDATE TOP (5) #t SET a = 1; DROP TABLE IF EXISTS #t', 'mssql'))
    ok(checkSql('UPDATE #t SET a = 1 FROM #t JOIN dbo.Users u ON #t.id = u.id', 'mssql'))
  })
  it('MSSQL: ##전역 임시, 다른 데이터베이스·연결 서버, 잠금 힌트, 묵시적 트랜잭션, 시퀀스', () => {
    no(checkSql("UPDATE ##appglobal SET a = 1", 'mssql'))
    no(checkSql('SELECT * FROM master.sys.sql_logins', 'mssql'))
    no(checkSql('SELECT * FROM srv.db.dbo.t', 'mssql'))
    no(checkSql('SELECT * FROM [other]..[t]', 'mssql'))
    ok(checkSql("SELECT * FROM tempdb.sys.objects WHERE name LIKE '#%'", 'mssql'))
    no(checkSql('SELECT TOP 1 * FROM dbo.Orders WITH (TABLOCKX, HOLDLOCK)', 'mssql'))
    no(checkSql('SET IMPLICIT_TRANSACTIONS ON; SELECT 1', 'mssql'))
    no(checkSql("SETUSER 'dbo'", 'mssql'))
    no(checkSql('SELECT NEXT VALUE FOR dbo.seq', 'mssql'))
    ok(checkSql('SET NOCOUNT ON; SELECT * FROM dbo.Orders WITH (NOLOCK)', 'mssql'))
  })
  it('PostgreSQL: 스키마를 붙이거나 따옴표로 감싼 위험 함수, SQL 글을 실행하는 함수, 잠금', () => {
    no(checkSql("SELECT pg_catalog.pg_read_file('/etc/passwd')", 'postgres'))
    no(checkSql('SELECT "pg_terminate_backend"(123)', 'postgres'))
    no(checkSql("SELECT public.dblink_exec('c', 'DELETE FROM t')", 'postgres'))
    no(checkSql("SELECT x#pg_read_file('/etc/passwd')::int FROM (SELECT 1 x) s", 'postgres'))
    no(checkSql("SELECT * FROM ts_stat('SELECT 1')", 'postgres'))
    no(checkSql("SELECT pg_catalog.set_config('role', 'admin', false)", 'postgres'))
    no(checkSql('SELECT pg_try_advisory_lock(1)', 'postgres'))
    no(checkSql('SELECT pg_ls_waldir()', 'postgres'))
    no(checkSql('SELECT pg_stat_statements_reset()', 'postgres'))
    ok(checkSql("SELECT pg_catalog.lower('A'), now(), a # b FROM t", 'postgres'))
  })
  it('MySQL: 서버와 다르게 읽히는 주석(--1, a#, /*M!)', () => {
    no(checkSql("SELECT 1 --1, LOAD_FILE('/etc/passwd') AS f\n, 2", 'mysql'))
    no(checkSql("SELECT 1 --1 INTO OUTFILE '/tmp/x'\n FROM users", 'mysql'))
    no(checkSql(`SELECT a#'\n, LOAD_FILE("/etc/passwd") FROM t #'`, 'mysql'))
    no(checkSql("SELECT 1 /*M!, LOAD_FILE('/etc/passwd') */ AS a", 'mysql'))
    no(checkSql("SELECT GET_LOCK('m', 0)", 'mysql'))
    ok(checkSql('SELECT 1 -- 주석\n, 2', 'mysql'))
    ok(checkSql('SELECT 1 # 주석\n, 2', 'mysql'))
  })
  it('프로시저 인자에는 값만(함수·다른 문장을 숨길 수 없다)', () => {
    const pg = { procAllowed: allow(['app.report']) }
    ok(checkSql("CALL app.report('x', 1, NULL, '2026-01-01'::date)", 'postgres', pg))
    no(checkSql("CALL app.report('x', app.wipe_all())", 'postgres', pg))
    no(checkSql("CALL app.report(public.dblink_exec('a', 'b'))", 'postgres', pg))
    const ms = { procAllowed: allow(['dbo.report']) }
    ok(checkSql("EXEC dbo.report @a = 1, @b = N'x', @c = @out OUTPUT", 'mssql', ms))
    no(checkSql("EXEC dbo.report @a = 1; SET IMPLICIT_TRANSACTIONS ON; WAITFOR DELAY '00:00:20'", 'mssql', ms))
    no(checkSql('EXEC dbo.report @a = dbo.other_fn()', 'mssql', ms))
  })
})
