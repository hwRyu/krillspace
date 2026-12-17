// 파일 찾기 창의 목록 도움 함수(화면 없이 시험한다)

export type SortKey = 'best' | 'recent' | 'name' | 'size'

/** 검색 창 글에서 이름에 칠할 낱말(조건 낱말은 뺀다) */
export function markTerms(query: string): string[] {
  return [...query.normalize('NFC').matchAll(/(\w+:)?"([^"]*)"|(\S+)/g)]
    .map((m) => (m[2] !== undefined ? (m[1] ? '' : m[2]) : /^[a-z]+:/i.test(m[3]) || /^\.[a-z0-9]{1,10}$/i.test(m[3]) ? '' : m[3]))
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
}

/** 이름을 맞은 조각과 아닌 조각으로 나눈다 */
export function splitMarks(name: string, terms: string[]): { text: string; hit: boolean }[] {
  const n = name.normalize('NFC')
  const low = n.toLowerCase()
  const on = new Array<boolean>(n.length).fill(false)
  for (const term of terms) {
    let at = low.indexOf(term)
    while (at >= 0 && term) {
      for (let i = at; i < at + term.length; i++) on[i] = true
      at = low.indexOf(term, at + term.length)
    }
  }
  const out: { text: string; hit: boolean }[] = []
  for (let i = 0; i < n.length; i++) {
    const last = out[out.length - 1]
    if (last && last.hit === on[i]) last.text += n[i]
    else out.push({ text: n[i], hit: on[i] })
  }
  return out
}

/** 결과 늘어놓기. 맞는 순은 메인이 준 차례(이름이 잘 맞는 것, 같으면 최근 것) 그대로 */
export function sortHits<T extends { name: string; size: number; mtime: number; kind: string }>(hits: T[], by: SortKey): T[] {
  if (by === 'best') return hits
  const out = [...hits]
  if (by === 'recent') out.sort((a, b) => b.mtime - a.mtime)
  else if (by === 'name') out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  else out.sort((a, b) => (b.kind === 'folder' ? -1 : b.size) - (a.kind === 'folder' ? -1 : a.size))
  return out
}

/** 파일 탭의 표에서 머리글을 눌러 늘어놓는 열 */
export type ColKey = 'name' | 'dir' | 'size' | 'mtime' | 'kind'

/** 열로 늘어놓기. col이 없으면 메인이 준 차례(맞는 순). 폴더는 크기를 모르므로 크기 순에서는 언제나 아래 */
export function sortByColumn<T extends { name: string; dir: string; size: number; mtime: number; kind: string }>(hits: T[], col: ColKey | null, desc: boolean): T[] {
  if (!col) return hits
  const text = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  const sign = desc ? -1 : 1
  return [...hits].sort((a, b) => {
    if (col === 'size') {
      const fa = a.kind === 'folder'
      const fb = b.kind === 'folder'
      if (fa !== fb) return fa ? 1 : -1
      return sign * (a.size - b.size) || text(a.name, b.name)
    }
    const d = col === 'mtime' ? a.mtime - b.mtime : col === 'dir' ? text(a.dir, b.dir) : col === 'kind' ? text(a.kind, b.kind) : text(a.name, b.name)
    return sign * d || text(a.name, b.name)
  })
}

/** 여러 개 고르기: 누른 줄 i와 그때 누른 키로 새로 고른 ID들. anchor는 Shift로 이어 고를 때의 시작 줄 */
export function pickRows(ids: string[], chosen: ReadonlySet<string>, i: number, anchor: number, how: 'one' | 'toggle' | 'range'): Set<string> {
  if (how === 'one') return new Set(ids[i] === undefined ? [] : [ids[i]])
  if (how === 'toggle') {
    const next = new Set(chosen)
    if (next.has(ids[i])) next.delete(ids[i])
    else next.add(ids[i])
    return next
  }
  const [a, b] = anchor <= i ? [anchor, i] : [i, anchor]
  return new Set(ids.slice(Math.max(a, 0), b + 1))
}
