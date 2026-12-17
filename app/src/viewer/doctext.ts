// 문서의 글만 뽑는 순수 함수(Word, PowerPoint의 XML). 문서 뷰어의 글 뽑기 창(extract.ts)이 쓴다.
// 밖에서 받은 문서를 읽는 코드라 뷰어 쪽에만 둔다(메인 프로세스에서 부르지 않는다).
// XML을 다 해석하지 않고 글이 든 태그와 줄 바꿈이 생기는 태그만 훑는다. DOM이 없는 시험에서도 돈다.

/** 뽑은 글의 한도(글자 수). 넘으면 자르고 cut을 알린다 */
export const MAX_EXTRACT_CHARS = 5_000_000

export interface Extracted {
  text: string
  /** 쪽·슬라이드·시트 수(모르면 없음) */
  parts?: number
  /** 한도를 넘어 잘렸다 */
  cut?: boolean
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

export function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
    if (e[0] !== '#') return ENTITIES[e]
    const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
  })
}

/**
 * 글 태그(prefix:t)의 글을 모으고, 문단(prefix:p)이 끝나면 줄을 바꾼다.
 * Word는 w, PowerPoint는 a. 탭과 줄 바꿈 태그도 글로 옮긴다.
 */
function runsText(xml: string, ns: 'w' | 'a'): string {
  const out: string[] = []
  // 문단 속성(pPr)에는 글이 없고 탭 위치(<w:tab w:val=…>)가 있어 탭으로 잘못 읽힌다. 먼저 덜어 낸다
  const body = xml.replace(new RegExp(`<${ns}:pPr\\b[^>]*/>|<${ns}:pPr\\b[\\s\\S]*?</${ns}:pPr>`, 'g'), '')
  const re = new RegExp(`<${ns}:t(?:\\s[^>]*)?>([^<]*)</${ns}:t>|<${ns}:t\\s*/>|<${ns}:(tab|br|cr)\\b[^>]*/?>|</${ns}:p>|<${ns}:p\\s*/>`, 'g')
  for (let m = re.exec(body); m; m = re.exec(body)) {
    if (m[1] !== undefined) out.push(decodeXml(m[1]))
    else if (m[2] === 'tab') out.push('\t')
    else if (m[2] === 'br' || m[2] === 'cr') out.push('\n')
    else if (m[0].startsWith('</') || m[0].startsWith(`<${ns}:p`)) out.push('\n')
  }
  return out.join('')
}

/** 잇단 빈 줄을 하나로 줄이고 앞뒤 공백을 덜어 낸다 */
export const tidy = (s: string) =>
  s
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

/** Word 본문(word/document.xml) */
export function docxText(documentXml: string): string {
  return tidy(runsText(documentXml, 'w'))
}

/** PowerPoint 슬라이드 하나(ppt/slides/slideN.xml) */
export function slideText(slideXml: string): string {
  return tidy(runsText(slideXml, 'a'))
}

/** 압축 안의 슬라이드 파일 이름을 번호 순서로 */
export function slideNames(names: string[]): string[] {
  const num = (n: string) => Number(/^ppt\/slides\/slide(\d+)\.xml$/.exec(n)?.[1] ?? NaN)
  return names.filter((n) => Number.isFinite(num(n))).sort((a, b) => num(a) - num(b))
}

/** 조각들을 이어 붙이되 한도를 넘지 않게 자른다 */
export function joinCapped(parts: string[], sep = '\n\n', max = MAX_EXTRACT_CHARS): { text: string; cut: boolean } {
  let text = ''
  for (const p of parts) {
    const next = text ? text + sep + p : p
    if (next.length > max) return { text: next.slice(0, max), cut: true }
    text = next
  }
  return { text, cut: false }
}
