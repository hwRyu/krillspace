// OS 중립 데이터 규칙: 줄바꿈은 LF, 파일명은 NFC, Windows 금지 문자는 바꾼다.

export function normalizeNewlines(s: string): string {
  return s.replace(/\r\n?/g, '\n')
}

// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/g
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
export const MAX_TITLE = 120

/** 제목을 Windows와 macOS 양쪽에서 쓸 수 있는 파일명(확장자 제외)으로 바꾼다. 쓸 글자가 없으면 빈 문자열. */
export function titleToFileName(title: string): string {
  let t = title.normalize('NFC').replace(FORBIDDEN, '_').trim()
  t = t.replace(/^\.+/, '_') // 점으로 시작하면 숨김 파일이 된다
  t = t.replace(/[. ]+$/, '') // Windows는 끝의 점과 공백을 지운다
  if ([...t].length > MAX_TITLE) t = [...t].slice(0, MAX_TITLE).join('').trimEnd()
  if (RESERVED.test(t)) t += '_'
  return t
}

/** 노트 폴더 기준 상대 경로: 구분자는 '/', NFC */
export function toRel(pathLike: string): string {
  return pathLike.split(/[\\/]+/).filter(Boolean).join('/').normalize('NFC')
}

export function titleOf(rel: string): string {
  const name = rel.slice(rel.lastIndexOf('/') + 1)
  return name.replace(/\.md$/i, '')
}

export function folderOf(rel: string): string {
  const i = rel.lastIndexOf('/')
  return i < 0 ? '' : rel.slice(0, i)
}

/** 화면에 보일 제목을 다듬는다: NFC, 제어 문자는 공백으로, 앞뒤 공백 제거, 최대 120자 */
export function cleanTitle(title: string): string {
  return title
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 120)
}
