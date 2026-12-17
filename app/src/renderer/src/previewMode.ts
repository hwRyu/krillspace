// 노트의 미리보기/원문 보기. 앱 전체에 하나이고 이 기기의 화면(localStorage)에만 둔다.
// 노트 머리의 단추, 공유 노트 머리의 단추, 명령 팔레트(view.preview), 설정 창이 같은 값을 바꾼다.

import { useSyncExternalStore } from 'react'

const KEY = 'krillspace.preview'
const listeners = new Set<() => void>()

export const getPreview = (): boolean => localStorage.getItem(KEY) !== 'off'

export function setPreviewMode(on: boolean): void {
  localStorage.setItem(KEY, on ? 'on' : 'off')
  for (const f of listeners) f()
}

export function usePreview(): boolean {
  return useSyncExternalStore((f) => {
    listeners.add(f)
    return () => listeners.delete(f)
  }, getPreview)
}
