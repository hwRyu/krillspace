// 다른 화면(AI가 보여 준 것, 노트, 파일 미리보기)에서 "노트 탭에서 보기"·"파일 탭에서 보기"를 부른다.
// 화면 바꾸기는 App이 한다(App이 켤 때 처리기를 건다). 여러 겹으로 props를 넘기지 않게 여기를 거친다.
export type ShowTarget = { note: string } | { file: string }

let inFiles: ((x: ShowTarget) => void) | undefined
let inNotes: ((note: string) => void) | undefined
let fileInNotes: ((file: string, title: string) => void) | undefined

export function setShowHandlers(h: { files(x: ShowTarget): void; notes(note: string): void; fileInNotes(file: string, title: string): void }): void {
  inFiles = h.files
  inNotes = h.notes
  fileInNotes = h.fileInNotes
}

/** 파일 탭으로 가서 그 노트·파일이 든 폴더를 열고 그 항목을 고른다 */
export const showInFiles = (x: ShowTarget): void => inFiles?.(x)
/** 노트 탭에 그 노트를 탭으로 연다(복사하지 않는다) */
export const showInNotes = (note: string): void => inNotes?.(note)
/** 노트 폴더 밖의 MD 파일: 노트 탭에 파일 탭으로 연다(복사하지 않는다, 그 자리의 파일을 본다) */
export const showFileInNotes = (file: string, title: string): void => fileInNotes?.(file, title)

// 방금 누른 것이 ⌘/Ctrl+클릭이었는지(작업 탭의 AI 링크: 그냥 누르면 오른쪽 칸, ⌘/Ctrl+클릭이면 그 탭).
// 링크를 그리는 곳(마크다운, 경로 링크, 칩)이 여럿이라 클릭 이벤트를 먼저 받아 적어 둔다
let modDown = false
if (typeof window !== 'undefined') {
  const note = (e: MouseEvent) => (modDown = e.metaKey || e.ctrlKey)
  window.addEventListener('click', note, true)
  window.addEventListener('auxclick', note, true)
}
export const modClick = (): boolean => modDown
