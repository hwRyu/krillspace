// 터미널 글 한 줄에서 누를 수 있는 것을 찾는다: krillspace:// 링크와 파일 경로.
// 파일 경로는 잘못 잡지 않게, 앱이 미리 볼 수 있는 확장자로 끝나는 것만 잡는다(v0.1.2, e2e-42 같은 글은 잡지 않음).

export interface TermLinkHit {
  kind: 'app' | 'path'
  text: string
  /** 글 안의 시작 위치(문자열 위치) */
  start: number
  end: number
}

const EXT = 'md|markdown|txt|csv|tsv|json|ya?ml|log|html?|pdf|docx?|xlsx?|pptx?|hwpx?|png|jpe?g|gif|webp|svg|bmp|py|ts|tsx|js|jsx|sh|sql|toml|ini|xml'
const APP = /krillspace:\/\/[a-z]+\/[A-Za-z0-9~_.-]+/g
// 경로: ~/ ./ ../ / C:\ 로 시작하거나 그냥 이름. 마디에는 공백·따옴표·괄호를 넣지 않는다(한글 이름은 됨)
const SEG = String.raw`[^\s'"\`()<>\[\]{}|:,;\\/]+`
// 따옴표로 싼 경로는 띄어쓰기가 있어도 통째로
const QUOTED = new RegExp(String.raw`(["'\`])([^"'\`\n]{1,400}?\.(?:${EXT}))\1`, 'gi')
const PATH = new RegExp(String.raw`(?:[A-Za-z]:|~|\.{1,2})?[\\/]?(?:${SEG}[\\/])*${SEG}\.(?:${EXT})(?![A-Za-z0-9])`, 'gi')

export function findTermLinks(line: string): TermLinkHit[] {
  const hits: TermLinkHit[] = []
  for (const m of line.matchAll(APP)) hits.push({ kind: 'app', text: m[0], start: m.index!, end: m.index! + m[0].length })
  const taken = (s: number, e: number) => hits.some((h) => s < h.end && e > h.start)
  for (const m of line.matchAll(QUOTED)) {
    const start = m.index! + 1
    if (!taken(start, start + m[2]!.length)) hits.push({ kind: 'path', text: m[2]!, start, end: start + m[2]!.length })
  }
  for (const m of line.matchAll(PATH)) {
    const text = m[0]
    const start = m.index!
    // 이름의 한가운데나 주소(https://…)의 일부는 잡지 않는다
    if (start > 0 && /[A-Za-z0-9_.~/\\-]/.test(line[start - 1]!)) continue
    if (taken(start, start + text.length)) continue
    hits.push({ kind: 'path', text, start, end: start + text.length })
  }
  return hits.sort((a, b) => a.start - b.start)
}

const TAIL = /[^\s'"`()<>\[\]{}|]+$/
const DONE = new RegExp(String.raw`\.(?:${EXT})$`, 'i')

/**
 * 윗줄(a)의 끝에서 경로가 잘려 아랫줄(b)로 이어지는가. 터미널 프로그램(Claude Code 같은 화면)은 폭에 맞춰 스스로 줄을 나누므로
 * 긴 경로가 두 줄에 걸친다. 윗줄의 마지막 낱말에 경로 구분자가 있고 아직 확장자로 끝나지 않았으며 아랫줄이 글자로 시작하면 이어진 것으로 본다.
 */
export function pathContinues(a: string, b: string): boolean {
  const tail = a.trimEnd().match(TAIL)?.[0]
  if (!tail || !/[\\/]/.test(tail) || DONE.test(tail)) return false
  const head = b.trimStart()
  return head.length > 0 && !/^['"`()<>\[\]{}|]/.test(head)
}

export interface JoinedLine {
  /** 이어 붙인 글 */
  text: string
  /** 글자마다: 몇 번째 줄(lines의 순서)의 어느 위치(그 줄의 문자열 위치)인가 */
  at: { line: number; index: number }[]
}

/** 이어진 줄들을 한 줄로 붙인다. wrapped[i]는 i번째 줄이 터미널이 넘긴 줄(앞줄의 연속)인가. 프로그램이 나눈 줄은 아랫줄의 들여쓰기를 뺀다 */
export function joinLines(lines: string[], wrapped: boolean[] = []): JoinedLine {
  let text = ''
  const at: JoinedLine['at'] = []
  lines.forEach((l, line) => {
    const soft = line > 0 && wrapped[line]
    const from = line === 0 || soft ? 0 : l.length - l.trimStart().length
    const to = line === lines.length - 1 || wrapped[line + 1] ? l.length : l.trimEnd().length
    for (let index = from; index < to; index++) {
      text += l[index]
      at.push({ line, index })
    }
  })
  return { text, at }
}

/** 글 전체가 파일 경로 하나면 그 경로(뒤의 :줄 번호는 뗀다). 띄어쓰기는 /, ~/, ./, C:\ 로 시작하는 경로에서만 받는다(`cat a.md` 같은 명령은 아님) */
export function wholePath(v: string): string | null {
  const s = v.trim().replace(/:\d+(?:[:-]\d+)?$/, '')
  if (!s || s.length > 1024 || /\n/.test(s)) return null
  const spaced = /\s/.test(s)
  if (spaced && !/^(?:[\\/]|~[\\/]|\.{1,2}[\\/]|[A-Za-z]:[\\/])/.test(s)) return null
  const hits = findTermLinks(spaced ? `"${s}"` : s).filter((h) => h.kind === 'path')
  const h = hits[0]
  return hits.length === 1 && h && h.text.length === s.length ? h.text : null
}

/** [이름](주소)의 주소를 경로로: 웹·메일·# 주소는 아니고, file:// 은 떼고, %20 같은 것은 푼다 */
export function hrefPath(href: string): string | null {
  if (/^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|#)/i.test(href) && !/^file:\/\//i.test(href)) return null
  let s = href.replace(/^file:\/\//i, '').replace(/#.*$/, '')
  try {
    s = decodeURIComponent(s)
  } catch {
    /* 그대로 */
  }
  return wholePath(s)
}
