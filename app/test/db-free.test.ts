// 사용자가 쿼리 칸에서 쓴 글(검사 없이 실행)의 나누기와 위험 문장 찾기, AI 쿼리의 사용자 정의 함수 막기
import { describe, expect, it } from 'vitest'
import { riskyWords, splitFree } from '../src/main/db/free'
import { checkSql } from '../src/main/db/guard'

describe('직접 실행 나누기', () => {
  it('PostgreSQL은 ;로 나누되 $$ 안은 나누지 않는다', () => {
    const u = splitFree("CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql;\nSELECT f();", 'postgres')!
    expect(u.map((x) => x.sql)).toEqual(['CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql', 'SELECT f()'])
  })
  it('MySQL은 DELIMITER 줄을 알아듣고, DELIMITER 없는 루틴 정의도 한 문장', () => {
    const a = splitFree('DROP PROCEDURE IF EXISTS p;\nDELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END$$\nDELIMITER ;\nSELECT 3;', 'mysql')!
    expect(a.map((x) => x.sql)).toEqual(['DROP PROCEDURE IF EXISTS p', 'CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END', 'SELECT 3'])
    const b = splitFree('CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END;', 'mysql')!
    expect(b).toHaveLength(1)
  })
  it('MSSQL은 GO 묶음', () => {
    expect(splitFree('SELECT 1\nGO\nALTER PROCEDURE dbo.p AS SELECT 2\nGO', 'mssql')!.map((x) => x.sql)).toEqual(['SELECT 1', 'ALTER PROCEDURE dbo.p AS SELECT 2'])
  })
  it('되돌리기 어려운 문장만 확인을 묻는다', () => {
    expect(riskyWords('DROP TABLE t', 'postgres')).toEqual(['DROP'])
    expect(riskyWords('TRUNCATE TABLE t', 'mssql')).toEqual(['TRUNCATE'])
    expect(riskyWords('DELETE FROM t', 'mysql')).toEqual(['DELETE (no WHERE)'])
    expect(riskyWords('DELETE FROM t WHERE id = 1', 'mysql')).toEqual([])
    expect(riskyWords("UPDATE t SET a = 'DROP'", 'postgres')).toEqual(['UPDATE (no WHERE)'])
    expect(riskyWords('UPDATE t SET a = 1 WHERE id = 2', 'postgres')).toEqual([])
    expect(riskyWords('ALTER TABLE t ADD c int', 'postgres')).toEqual([])
    expect(riskyWords('CREATE TABLE x (id int REFERENCES y ON DELETE CASCADE)', 'postgres')).toEqual([])
    // 프로시저 본문 안의 DELETE는 정의일 뿐 실행이 아니다
    expect(riskyWords('ALTER PROCEDURE dbo.p AS DELETE FROM t', 'mssql')).toEqual([])
    expect(riskyWords('ALTER TABLE t DROP COLUMN c', 'mssql')).toEqual(['DROP'])
  })
})

describe('AI 쿼리의 사용자 정의 함수', () => {
  const fns = new Set(['dbo.fn_total', 'dbo.fn_ok'])
  const userFunction = (parts: string[]) => {
    const key = parts.length === 1 ? `dbo.${parts[0]!.toLowerCase()}` : parts.slice(-2).join('.').toLowerCase()
    return fns.has(key) ? key === 'dbo.fn_ok' : undefined
  }
  it('체크하지 않은 함수는 막고, 체크한 것과 내장 함수는 통과', () => {
    const bad = checkSql('SELECT dbo.fn_total(1)', 'mssql', { userFunction })
    expect(bad).toMatchObject({ ok: false, reason: 'func', word: 'DBO.FN_TOTAL' })
    expect(checkSql('SELECT [dbo].[fn_total](1)', 'mssql', { userFunction })).toMatchObject({ ok: false, reason: 'func' })
    expect(checkSql('SELECT dbo.fn_ok(1), UPPER(name) FROM t', 'mssql', { userFunction }).ok).toBe(true)
    // 함수 목록을 주지 않으면(사용자 화면) 따지지 않는다
    expect(checkSql('SELECT dbo.fn_total(1)', 'mssql', {}).ok).toBe(true)
  })
  it('AI는 search_path를 바꾸지 못한다(이름만 쓴 함수가 다른 스키마의 것으로 바뀐다)', () => {
    const uf = () => undefined
    expect(checkSql('SET search_path TO evil, public', 'postgres', { userFunction: uf })).toMatchObject({ ok: false, reason: 'set', word: 'SEARCH_PATH' })
    expect(checkSql('SET LOCAL "search_path" = evil', 'postgres', { userFunction: uf })).toMatchObject({ ok: false, reason: 'set' })
    expect(checkSql('SET search_path TO evil', 'postgres', {}).ok).toBe(true)
  })
})

describe('AI 쿼리의 MySQL 다른 데이터베이스', () => {
  const otherDatabases = new Set(['crm', 'mysql', 'sys', 'performance_schema'])
  const o = { otherDatabases }
  it('다른 데이터베이스를 가리키는 이름은 막는다', () => {
    expect(checkSql('SELECT * FROM crm.customers', 'mysql', o)).toMatchObject({ ok: false, reason: 'database', word: 'crm' })
    expect(checkSql('SELECT * FROM `crm`.`customers`', 'mysql', o)).toMatchObject({ ok: false, reason: 'database' })
    expect(checkSql('SELECT a.id FROM orders a JOIN crm.customers c ON c.id = a.cid', 'mysql', o)).toMatchObject({ ok: false, reason: 'database' })
    expect(checkSql('SELECT crm.customers.name FROM orders', 'mysql', o)).toMatchObject({ ok: false, reason: 'database' })
    expect(checkSql('SELECT user, authentication_string FROM mysql.user', 'mysql', o)).toMatchObject({ ok: false, reason: 'database', word: 'mysql' })
    expect(checkSql('SHOW TABLES FROM crm', 'mysql', o)).toMatchObject({ ok: false, reason: 'database' })
    expect(checkSql('SHOW COLUMNS FROM t IN crm', 'mysql', o)).toMatchObject({ ok: false, reason: 'database' })
  })
  it('이 데이터베이스와 information_schema, 별칭·표.열은 통과', () => {
    expect(checkSql('SELECT o.id, shop.orders.total FROM shop.orders o', 'mysql', o).ok).toBe(true)
    expect(checkSql("SELECT table_name FROM information_schema.tables WHERE table_schema = 'crm'", 'mysql', o).ok).toBe(true)
    expect(checkSql('SHOW TABLES', 'mysql', o).ok).toBe(true)
    expect(checkSql("SELECT 'crm.customers' AS note", 'mysql', o).ok).toBe(true)
    // 목록을 주지 않으면(사용자 화면) 따지지 않는다
    expect(checkSql('SELECT * FROM crm.customers', 'mysql', {}).ok).toBe(true)
  })
})
