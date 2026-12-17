// 사용자가 DB 탭의 쿼리 칸에서 직접 쓴 글: 검사(guard.ts) 없이 실행한다. 바꾸고 지우고 만드는 것도 된다.
// AI는 이 길을 쓰지 못한다(db.execute는 화면 전용, AI는 db.query로 guard.ts를 거친다).
//
// 나누기: MSSQL은 GO로 나눈 묶음, PostgreSQL·MySQL은 ;로 나눈 문장(문자열·주석·$$ 안의 ;는 나누지 않는다).
//   MySQL은 mysql 클라이언트처럼 DELIMITER 줄을 알아듣고, DELIMITER 없이 쓴 CREATE PROCEDURE … BEGIN … END도 한 문장으로 본다.
// 되돌리기 어려운 문장(DROP, TRUNCATE, WHERE 없는 DELETE·UPDATE)은 사용자가 확인한 뒤에만 돌린다(confirmed).

import { splitGo, splitStatements, tokenize, type Dialect, type Token } from './guard'

export interface FreeUnit {
  sql: string
  /** 몇 번째 문장(묶음)인가(1부터) */
  no: number
}

/** 실행할 단위로 나눈다. 닫히지 않은 문자열·주석이면 undefined */
export function splitFree(sql: string, dialect: Dialect): FreeUnit[] | undefined {
  if (dialect === 'mssql') return splitGo(sql).map((s, i) => ({ sql: s, no: i + 1 }))
  const parts: string[] = []
  for (const seg of delimiterSegments(sql, dialect)) {
    if (seg.delim !== ';') {
      for (const p of seg.text.split(seg.delim)) if (p.trim()) parts.push(p.trim())
      continue
    }
    const toks = tokenize(seg.text, dialect)
    if (!toks) return undefined
    const groups = splitStatements(toks)
    for (let g = 0; g < groups.length; g++) {
      const grp = groups[g]!
      if (!grp.length) continue
      // MySQL: DELIMITER 없이 쓴 루틴 정의는 끝까지 한 문장
      if (dialect === 'mysql' && isRoutine(grp) && groups.slice(g).some((x) => x.some((t) => t.kind === 'word' && t.text === 'BEGIN'))) {
        parts.push(seg.text.slice(grp[0]!.start).trim().replace(/;\s*$/, ''))
        break
      }
      parts.push(seg.text.slice(grp[0]!.start, grp[grp.length - 1]!.end).trim())
    }
  }
  return parts.filter(Boolean).map((s, i) => ({ sql: s, no: i + 1 }))
}

/** DELIMITER 줄(MySQL)로 글을 나눈다. 다른 DB는 통째로 ; */
function delimiterSegments(sql: string, dialect: Dialect): { text: string; delim: string }[] {
  if (dialect !== 'mysql' || !/^[ \t]*DELIMITER[ \t]+\S+/im.test(sql)) return [{ text: sql, delim: ';' }]
  const out: { text: string; delim: string }[] = []
  let delim = ';'
  let buf: string[] = []
  const flush = () => {
    if (buf.join('\n').trim()) out.push({ text: buf.join('\n'), delim })
    buf = []
  }
  for (const line of sql.split('\n')) {
    const m = /^[ \t]*DELIMITER[ \t]+(\S+)[ \t]*$/i.exec(line)
    if (m) {
      flush()
      delim = m[1]!
    } else buf.push(line)
  }
  flush()
  return out
}

/** CREATE [OR REPLACE] [DEFINER = …] PROCEDURE|FUNCTION|TRIGGER|EVENT */
function isRoutine(toks: Token[]): boolean {
  if (toks[0]?.kind !== 'word' || toks[0].text !== 'CREATE') return false
  for (let i = 1; i < Math.min(toks.length, 12); i++) {
    const t = toks[i]!
    if (t.kind === 'word' && ['PROCEDURE', 'FUNCTION', 'TRIGGER', 'EVENT'].includes(t.text)) return true
    if (t.kind === 'word' && ['TABLE', 'VIEW', 'INDEX', 'DATABASE', 'SCHEMA', 'USER'].includes(t.text)) return false
  }
  return false
}

/** 되돌리기 어려운 낱말: DROP, TRUNCATE, WHERE 없는 DELETE·UPDATE. 정의(CREATE·ALTER …)의 본문 안은 보지 않는다 */
export function riskyWords(unit: string, dialect: Dialect): string[] {
  const toks = tokenize(unit, dialect)
  if (!toks) return []
  const out = new Set<string>()
  const groups = dialect === 'mssql' ? statementsMssql(toks) : splitStatements(toks)
  for (const g of groups) {
    const words = g.filter((t) => t.kind === 'word')
    const head = words[0]?.text
    if (!head) continue
    // 루틴·뷰·트리거를 만들거나 고치는 글은 본문을 실행하지 않는다
    if ((head === 'CREATE' || head === 'ALTER') && words.slice(1, 8).some((w) => ['PROCEDURE', 'PROC', 'FUNCTION', 'TRIGGER', 'VIEW', 'EVENT'].includes(w.text))) continue
    for (let i = 0; i < g.length; i++) {
      const t = g[i]!
      if (t.kind !== 'word') continue
      const prev = g[i - 1]
      const next = g[i + 1]
      if (next?.kind === 'punct' && next.text === '(') continue
      if (t.text === 'DROP' || t.text === 'TRUNCATE') out.add(t.text)
      if ((t.text === 'DELETE' || t.text === 'UPDATE') && !(prev?.kind === 'word' && ['ON', 'FOR', 'OF', 'BEFORE', 'AFTER'].includes(prev.text))) {
        if (!g.slice(i + 1).some((x) => x.kind === 'word' && x.text === 'WHERE')) out.add(t.text === 'DELETE' ? 'DELETE (no WHERE)' : 'UPDATE (no WHERE)')
      }
    }
  }
  return [...out]
}

/** MSSQL 묶음 안을 ;로 나눈다(; 없이 이어 쓴 문장은 한 덩어리로 본다: WHERE가 뒤의 문장에 있으면 놓칠 수 있어 넉넉히 본다) */
function statementsMssql(toks: Token[]): Token[][] {
  return splitStatements(toks)
}
