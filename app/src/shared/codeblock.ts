// 마크다운 원문에서 커서가 든 코드 블록을 찾는다(노트의 코드 블록을 터미널에서 실행할 때 쓴다).

export interface CodeBlock {
  code: string
  /** 울타리 뒤에 적은 언어(없으면 빈 글) */
  lang: string
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/

/** pos(글자 위치)가 든 울타리 코드 블록의 내용. 코드 블록 밖이면 undefined. 닫히지 않은 블록은 끝까지를 내용으로 본다. */
export function codeBlockAt(text: string, pos: number): CodeBlock | undefined {
  let offset = 0
  let open: { marker: string; lang: string; start: number; lines: string[] } | undefined
  for (const line of text.split('\n')) {
    const end = offset + line.length
    const m = FENCE.exec(line)
    if (!open) {
      // 여는 울타리. 백틱 울타리의 언어 표시에는 백틱이 올 수 없다
      if (m && !(m[1][0] === '`' && m[2].includes('`'))) open = { marker: m[1], lang: m[2].trim().split(/\s+/)[0] ?? '', start: offset, lines: [] }
    } else if (m && m[1][0] === open.marker[0] && m[1].length >= open.marker.length && m[2].trim() === '') {
      if (pos >= open.start && pos <= end) return { code: open.lines.join('\n'), lang: open.lang }
      open = undefined
    } else {
      open.lines.push(line)
    }
    offset = end + 1
  }
  if (open && pos >= open.start) return { code: open.lines.join('\n'), lang: open.lang }
  return undefined
}
