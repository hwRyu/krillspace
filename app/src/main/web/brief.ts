// AI에게 줄 페이지의 글을 짧게 만든다(토큰 아끼기). 플러그인의 코드에는 전체를 그대로 준다.
// - 보기: 앞에서부터 VIEW_MAX자. 나머지는 from으로 이어 보거나 query로 그 말이 든 줄만.
// - 조작 뒤: 앞서 본 것과 견주어 바뀐 줄만. 줄에는 번호가 들어 있으므로, 그대로인 줄의 번호는 계속 쓸 수 있다.
//   거의 다 바뀌었으면(다른 페이지로 감) 새 페이지를 준다.
// JSON에 담으면 따옴표와 줄바꿈마다 글자가 늘어 맨글로 준다.
import type { WebActed, WebPage } from './control'

export const VIEW_MAX = 12_000
/** 사라진 줄은 몇 개만, 짧게 */
const GONE_MAX = 5
const GONE_LEN = 80

const head = (p: { url: string; title: string }): string => `url: ${p.url}${p.title ? `\ntitle: ${p.title}` : ''}`

/** 줄의 끝에서 자른다 */
function cut(text: string, from: number, hint: boolean): string {
  if (text.length - from <= VIEW_MAX) return text.slice(from)
  const nl = text.lastIndexOf('\n', from + VIEW_MAX)
  const end = nl > from ? nl : from + VIEW_MAX
  return `${text.slice(from, end)}\n(${text.length - end} more characters. ${hint ? `web_view with from: ${end + (nl > from ? 1 : 0)}, or query` : 'web_view with query'})`
}

/** 그 말이 든 줄과 앞뒤 두 줄 */
export function findLines(text: string, query: string): string {
  const lines = text.split('\n')
  const q = query.toLowerCase()
  const keep = new Set<number>()
  lines.forEach((l, i) => {
    if (l.toLowerCase().includes(q)) for (let j = Math.max(0, i - 2); j <= Math.min(lines.length - 1, i + 2); j++) keep.add(j)
  })
  return [...keep].sort((a, b) => a - b).map((i) => lines[i]).join('\n')
}

export function viewText(p: WebPage, o: { from?: number; query?: string } = {}): string {
  if (o.query) return `${head(p)}\n---\n${cut(findLines(p.text, o.query), 0, false) || '(no line has that text)'}`
  const from = Math.min(o.from ?? 0, p.text.length)
  return `${head(p)}\n---\n${cut(p.text, from, true) || '(nothing to read on the page)'}`
}

/** 바뀐 줄. 거의 다 바뀌었으면 undefined */
export function changedLines(before: string, after: string): string | undefined {
  const old = new Map<string, number>()
  const was = before.split('\n')
  for (const l of was) old.set(l, (old.get(l) ?? 0) + 1)
  const now = after.split('\n')
  const out: string[] = []
  let fresh = 0
  let freshLen = 0
  let shown = -1
  now.forEach((l, i) => {
    const n = old.get(l) ?? 0
    if (n > 0) return void old.set(l, n - 1)
    // 어디쯤인지 알 수 있게 바로 앞 줄을 함께 보인다
    if (i > 0 && shown !== i - 1) out.push(`  ${now[i - 1]!.slice(0, 120)}`)
    out.push(`+ ${l}`)
    shown = i
    fresh++
    freshLen += l.length
  })
  if (freshLen > after.length * 0.6 && after.length > 400) return undefined
  const gone = was.filter((l) => {
    const n = old.get(l) ?? 0
    if (n > 0) old.set(l, n - 1)
    return n > 0
  })
  for (const l of gone.slice(0, GONE_MAX)) out.push(`- ${l.length > GONE_LEN ? `${l.slice(0, GONE_LEN)}…` : l}`)
  if (gone.length > GONE_MAX) out.push(`- (${gone.length - GONE_MAX} more lines gone)`)
  return out.length ? `changed (the other ${now.length - fresh} lines and their numbers are as before):\n${out.join('\n')}` : '(nothing changed on the page)'
}

export function actText(r: WebActed, steps: number, before: string | undefined): string {
  const did = `done: ${r.done}/${steps}${r.stopped ? `\nstopped at step ${r.stopped.step}: ${r.stopped.code} ${r.stopped.reason}` : ''}`
  if (!r.page.text) return `${did}\n${head(r.page)}`
  const diff = before === undefined ? undefined : changedLines(before, r.page.text)
  return `${did}\n${head(r.page)}\n---\n${diff === undefined ? cut(r.page.text, 0, true) : cut(diff, 0, false)}`
}
