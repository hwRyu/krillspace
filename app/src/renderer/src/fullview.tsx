// 전체 화면으로 보기(켜고 끄기): 노트, 파일 미리보기, AI가 보여 준 것(ui.show).
// 자리를 옮기거나 다시 그리지 않고 그 칸에 class만 붙여 창 전체를 덮는다. 끄면 원래 자리 그대로(편집 중인 글, 스크롤도 그대로).
// Esc로도 끈다(다른 곳이 Esc를 먼저 쓴 때는 두고).
import { useCallback, useEffect, useState } from 'react'
import { t } from '../../shared/i18n'
import { IconButton } from './Icon'

export const FULL_CLASS = 'full-view'

export function useFullView(): { full: boolean; toggle(): void; exit(): void; cls: string } {
  const [full, setFull] = useState(false)
  const toggle = useCallback(() => setFull((f) => !f), [])
  const exit = useCallback(() => setFull(false), [])
  useEffect(() => {
    if (!full) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
      // 열린 창(설정, 메뉴, 팔레트 등)이 있으면 그 창이 Esc를 쓴다
      if (document.querySelector('[role=dialog], .palette, [role=menu]')) return
      setFull(false)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [full])
  return { full, toggle, exit, cls: full ? ` ${FULL_CLASS}` : '' }
}

/** 전체 화면 켜고 끄기 단추 */
export function FullButton({ full, onToggle, testid }: { full: boolean; onToggle(): void; testid: string }) {
  return <IconButton icon={full ? 'shrink' : 'expand'} className={full ? 'on' : ''} label={full ? t('Exit full screen (Esc)') : t('Full screen')} data-testid={testid} aria-pressed={full} onClick={onToggle} />
}
