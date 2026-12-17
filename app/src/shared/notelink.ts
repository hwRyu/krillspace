// 노트 본문의 상대 경로 링크([공정](0._공정_프로세스.md), [하위](폴더/노트.md#제목))를 다른 노트로 푼다.
// 경로는 링크를 적은 노트의 폴더 기준이고, '/'로 시작하면 그 노트가 든 노트 폴더의 맨 위 기준이다.
// 노트 폴더 밖으로 나가는 경로(../가 너무 많음)는 풀지 않는다.

/** 노트로 가는 상대 경로 링크인가(주소 체계가 없고, 경로가 .md로 끝남) */
export function isNoteHref(href: string): boolean {
  const h = href.trim()
  if (!h || h.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('//')) return false
  return /\.md$/i.test(pathOf(h))
}

const pathOf = (href: string): string => href.replace(/[?#].*$/, '')

function decode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/**
 * 링크를 적은 노트의 경로(노트 폴더 기준, '/' 구분)와 링크에서 대상 노트의 경로. 밖으로 나가면 undefined.
 * 더한 노트 폴더의 노트(`.r<key>/…`)는 그 폴더 안에서만 푼다
 */
export function resolveNoteHref(fromPath: string, href: string): string | undefined {
  const raw = decode(pathOf(href.trim()).replace(/\\/g, '/')).normalize('NFC')
  const from = fromPath.replace(/\\/g, '/').split('/').slice(0, -1)
  // 더한 노트 폴더의 표시(맨 앞의 .r<key>)는 경로의 바닥으로 둔다
  const base = from[0]?.startsWith('.r') ? [from[0]] : []
  const parts = raw.startsWith('/') ? [...base] : [...from]
  for (const seg of raw.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length <= base.length) return undefined
      parts.pop()
    } else parts.push(seg)
  }
  return parts.length > base.length ? parts.join('/') : undefined
}

/** 경로가 같은 노트를 찾는다. 같은 것이 없으면 대소문자만 다른 것 */
export function findNoteByPath<T extends { path: string }>(notes: T[], path: string): T | undefined {
  const norm = (p: string) => p.replace(/\\/g, '/').normalize('NFC')
  const want = norm(path)
  return notes.find((n) => norm(n.path) === want) ?? notes.find((n) => norm(n.path).toLowerCase() === want.toLowerCase())
}
