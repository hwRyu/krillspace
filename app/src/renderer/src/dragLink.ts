// 앱 안의 것(노트, 파일, 공유 노트, 문서 탭)을 끌어 다른 곳에 놓아 잇는다.
// 끄는 쪽은 setDragLink로 링크와 이름(파일이면 화면용 경로)을 싣고, 놓는 곳은 getDragLink로 꺼낸다.
// 다른 프로그램에 놓으면 text/plain의 링크가 들어간다.

import type { DragEvent } from 'react'

export const LINK_MIME = 'application/x-krillspace-link'

export interface DragLink {
  /** krillspace:// 링크 */
  link: string
  /** 보일 이름 */
  title: string
  /** 파일이면 화면용 경로(홈 폴더는 ~). 터미널에 놓을 때 쓴다 */
  path?: string
}

type AnyDrag = Pick<DragEvent, 'dataTransfer'> | { dataTransfer: DataTransfer | null }

export function setDragLink(e: AnyDrag, d: DragLink): void {
  const dt = e.dataTransfer
  if (!dt) return
  dt.setData(LINK_MIME, JSON.stringify(d))
  dt.setData('text/plain', d.link)
  dt.effectAllowed = dt.effectAllowed === 'move' ? 'copyMove' : dt.effectAllowed === 'uninitialized' || dt.effectAllowed === 'none' ? 'copy' : dt.effectAllowed
}

/** 끌고 있는 것이 앱의 링크인가(dragover에서는 내용을 읽지 못해 종류만 본다) */
export const hasDragLink = (e: AnyDrag) => !!e.dataTransfer?.types.includes(LINK_MIME)

export function getDragLink(e: AnyDrag): DragLink | null {
  const raw = e.dataTransfer?.getData(LINK_MIME)
  if (!raw) return null
  try {
    const d = JSON.parse(raw) as Partial<DragLink>
    if (typeof d.link !== 'string' || !/^krillspace:\/\/[a-z]+\//.test(d.link) || d.link.length > 2000) return null
    return { link: d.link, title: typeof d.title === 'string' ? d.title.slice(0, 300) : '', path: typeof d.path === 'string' ? d.path.slice(0, 4000) : undefined }
  } catch {
    return null
  }
}

/** 셸에 넣을 경로: 홈(~)은 펼치게 두고 나머지는 작은따옴표로 감싼다 */
export function shellPath(path: string): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
  if (path === '~') return '~'
  if (path.startsWith('~/')) return `~/${q(path.slice(2))}`
  return q(path)
}

/** 마크다운 링크 */
export const mdLink = (d: DragLink) => `[${(d.title || d.link).replace(/[[\]]/g, '')}](${d.link})`
