// AI의 답을 그리려고 마크다운을 덩어리로 나눈다(제목, 문단, 코드, 인용, 목록, 표, 구분선).
// 화면은 이 덩어리를 요소로 그린다(HTML 글을 만들지 않는다: 답 속의 태그는 글자 그대로 보인다).
// 답이 쓰이는 중에도 부르므로 덜 끝난 글(닫지 않은 코드, 줄이 모자란 표)도 그대로 받아 준다.

export type MdInline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'strong' | 'em' | 'del'; c: MdInline[] }
  | { t: 'link'; href: string; c: MdInline[] }

export type MdAlign = 'left' | 'center' | 'right' | null

export interface MdItem {
  text: string
  /** 체크 목록이면 */
  checked?: boolean
  /** 항목 안에 든 것(안쪽 목록, 코드 등) */
  blocks: MdBlock[]
}

export type MdBlock =
  | { t: 'heading'; level: number; text: string }
  | { t: 'para'; text: string }
  | { t: 'code'; lang: string; text: string }
  | { t: 'quote'; blocks: MdBlock[] }
  | { t: 'list'; ordered: boolean; start: number; items: MdItem[] }
  | { t: 'table'; head: string[]; align: MdAlign[]; rows: string[][] }
  | { t: 'hr' }

/** 인용·목록을 이만큼까지만 안으로 들어간다(그 안은 문단으로 둔다) */
const MAX_DEPTH = 6
const FENCE = /^(\s{0,3})(`{3,}|~{3,})(.*)$/
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/
const QUOTE = /^\s{0,3}>\s?(.*)$/
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

/** 앞 공백의 너비(탭은 4칸) */
function indentOf(line: string): number {
  let n = 0
  for (const ch of line) {
    if (ch === ' ') n++
    else if (ch === '\t') n += 4
    else break
  }
  return n
}

/** 앞 공백을 n칸만큼 뗀다 */
function dedent(line: string, n: number): string {
  let i = 0
  let w = 0
  while (i < line.length && w < n && (line[i] === ' ' || line[i] === '\t')) {
    w += line[i] === '\t' ? 4 : 1
    i++
  }
  return line.slice(i)
}

/** 표의 한 줄을 칸으로. 코드(`) 안과 \| 의 세로줄은 칸을 나누지 않는다 */
export function tableCells(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const out: string[] = []
  let cur = ''
  let code = false
  for (let k = 0; k < s.length; k++) {
    const ch = s[k]
    if (ch === '\\' && s[k + 1] === '|') {
      cur += '|'
      k++
      continue
    }
    if (ch === '`') code = !code
    if (ch === '|' && !code) {
      out.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  out.push(cur.trim())
  return out
}

const alignOf = (cell: string): MdAlign => {
  const l = cell.startsWith(':')
  const r = cell.endsWith(':')
  return l && r ? 'center' : r ? 'right' : l ? 'left' : null
}

const startsBlock = (line: string) => FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line)

function parseList(lines: string[], from: number, depth: number): [MdBlock, number] {
  const first = ITEM.exec(lines[from])!
  const base = indentOf(first[1])
  const ordered = /\d/.test(first[2])
  const same = (m: RegExpExecArray | null) => !!m && indentOf(m[1]) >= base && indentOf(m[1]) <= base + 1 && /\d/.test(m[2]) === ordered
  const items: MdItem[] = []
  let i = from
  while (i < lines.length) {
    const m = ITEM.exec(lines[i])
    if (!same(m) || HR.test(lines[i])) break
    // 항목의 글이 시작하는 칸(안쪽 줄은 여기까지 떼어 낸다)
    const content = indentOf(m![1]) + m![2].length + 1
    let text = m![3]
    let checked: boolean | undefined
    const task = /^\[([ xX])\]\s+(.*)$/.exec(text)
    if (task) {
      checked = task[1] !== ' '
      text = task[2]
    }
    i++
    const rest: string[] = []
    let lazy = true
    while (i < lines.length) {
      const l = lines[i]
      if (!l.trim()) {
        // 빈 줄 뒤의 글이 이 항목 안(더 들여 씀)이면 이어 간다
        let j = i + 1
        while (j < lines.length && !lines[j].trim()) j++
        if (j < lines.length && indentOf(lines[j]) > base + 1) {
          rest.push('')
          i++
          lazy = false
          continue
        }
        break
      }
      const w = indentOf(l)
      if (w > base + 1) {
        rest.push(dedent(l, Math.min(w, content)))
        i++
        lazy = false
        continue
      }
      // 같은 깊이의 다음 항목, 또는 다른 덩어리의 시작
      if (!lazy || ITEM.test(l) || startsBlock(l)) break
      text += '\n' + l.trim()
      i++
    }
    items.push({ text, ...(checked !== undefined ? { checked } : {}), blocks: rest.length ? (depth < MAX_DEPTH ? parseMd(rest.join('\n'), depth + 1) : [{ t: 'para', text: rest.join('\n').trim() }]) : [] })
    // 항목 사이의 빈 줄은 건너뛴다(뒤에 같은 목록의 항목이 올 때만)
    let j = i
    while (j < lines.length && !lines[j].trim()) j++
    if (j === i) continue
    if (j < lines.length && same(ITEM.exec(lines[j])) && !HR.test(lines[j])) i = j
    else break
  }
  return [{ t: 'list', ordered, start: ordered ? Number.parseInt(first[2], 10) || 1 : 1, items }, i]
}

export function parseMd(src: string, depth = 0): MdBlock[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  const out: MdBlock[] = []
  let para: string[] = []
  const flush = () => {
    if (para.length) out.push({ t: 'para', text: para.join('\n') })
    para = []
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const fence = FENCE.exec(line)
    if (fence) {
      flush()
      const mark = fence[2]
      const body: string[] = []
      i++
      // 닫는 줄: 같은 글자가 여는 줄만큼(또는 더) 있고 다른 글이 없다. 닫지 않았으면(쓰는 중) 끝까지 코드다
      const closes = (l: string) => {
        const t = l.trim()
        return t.length >= mark.length && t[0] === mark[0] && /^(`+|~+)$/.test(t)
      }
      while (i < lines.length && !closes(lines[i])) body.push(dedent(lines[i++], fence[1].length))
      i++
      out.push({ t: 'code', lang: (fence[3].trim().split(/\s+/)[0] ?? '').slice(0, 40), text: body.join('\n') })
      continue
    }
    if (!line.trim()) {
      flush()
      i++
      continue
    }
    const h = HEADING.exec(line)
    if (h) {
      flush()
      out.push({ t: 'heading', level: h[1].length, text: h[2] })
      i++
      continue
    }
    if (HR.test(line)) {
      flush()
      out.push({ t: 'hr' })
      i++
      continue
    }
    if (QUOTE.test(line)) {
      flush()
      const body: string[] = []
      while (i < lines.length && QUOTE.test(lines[i])) body.push(QUOTE.exec(lines[i++])![1])
      out.push({ t: 'quote', blocks: depth < MAX_DEPTH ? parseMd(body.join('\n'), depth + 1) : [{ t: 'para', text: body.join('\n') }] })
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && DELIM.test(lines[i + 1])) {
      const head = tableCells(line)
      const align = tableCells(lines[i + 1]).map(alignOf)
      if (head.length === align.length) {
        flush()
        i += 2
        const rows: string[][] = []
        while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !startsBlock(lines[i])) {
          const c = tableCells(lines[i++])
          // 칸 수를 머리에 맞춘다(모자라면 빈 칸, 넘치면 버림)
          rows.push(head.map((_, k) => c[k] ?? ''))
        }
        out.push({ t: 'table', head, align, rows })
        continue
      }
    }
    if (ITEM.test(line)) {
      flush()
      const [list, next] = parseList(lines, i, depth)
      out.push(list)
      i = next
      continue
    }
    para.push(line.trim())
    i++
  }
  flush()
  return out
}

/** 닫는 표시의 자리. 여는 표시 바로 뒤가 공백이거나 닫는 표시 앞이 공백이면 꾸밈이 아니다 */
function closeOf(src: string, from: number, mark: string): number {
  if (from >= src.length || /\s/.test(src[from])) return -1
  let k = from
  while ((k = src.indexOf(mark, k)) >= 0) {
    if (k > from && !/\s/.test(src[k - 1]) && src[k - 1] !== '\\') {
      // 기울임(*)을 닫을 때 굵게(**)의 표시는 건너뛴다
      if (mark === '*' && src[k + 1] === '*') {
        k += 2
        continue
      }
      // 별이 셋 이어지면(***) 굵게는 뒤의 둘로 닫는다(앞의 하나는 안쪽 기울임의 것)
      if (mark === '**') while (src[k + 2] === '*') k++
      return k
    }
    k += mark.length
  }
  return -1
}

const MARKS = [
  ['**', 'strong'],
  ['~~', 'del'],
  ['*', 'em'],
] as const
const LINK_AT = /^\[((?:[^[\]\\]|\\.)*)\]\(\s*<?([^\s()<>]+(?:\([^\s()]*\)[^\s()<>]*)*)>?(?:\s+"[^"]*")?\s*\)/

/** 줄 안의 꾸밈: `코드`, **굵게**, *기울임*, ~~취소~~, [글](주소). 밑줄(_)은 이름에 흔해 꾸밈으로 보지 않는다 */
export function parseInline(src: string, depth = 0): MdInline[] {
  const out: MdInline[] = []
  let buf = ''
  const push = () => {
    if (buf) out.push({ t: 'text', v: buf })
    buf = ''
  }
  let i = 0
  scan: while (i < src.length) {
    const ch = src[i]
    if (ch === '\\' && i + 1 < src.length && /[\\`*_{}[\]()#+\-.!|~>]/.test(src[i + 1])) {
      buf += src[i + 1]
      i += 2
      continue
    }
    if (ch === '`') {
      const mark = /^`+/.exec(src.slice(i))![0]
      const end = src.indexOf(mark, i + mark.length)
      if (end > 0) {
        push()
        out.push({ t: 'code', v: src.slice(i + mark.length, end).replace(/^ (.+) $/s, '$1') })
        i = end + mark.length
        continue
      }
    }
    if (depth < 4) {
      if (ch === '[') {
        const m = LINK_AT.exec(src.slice(i))
        if (m) {
          push()
          out.push({ t: 'link', href: m[2], c: parseInline(m[1], depth + 1) })
          i += m[0].length
          continue
        }
      }
      for (const [mark, t] of MARKS) {
        if (!src.startsWith(mark, i)) continue
        const end = closeOf(src, i + mark.length, mark)
        if (end < 0) continue
        push()
        out.push({ t, c: parseInline(src.slice(i + mark.length, end), depth + 1) })
        i = end + mark.length
        continue scan
      }
    }
    buf += ch
    i++
  }
  push()
  return out
}
