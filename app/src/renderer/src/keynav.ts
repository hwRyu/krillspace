// 마우스 없이 다루기: 사이드 목록의 줄 사이를 방향키로 옮기고, 화면 구역(왼쪽 탭 줄, 사이드 목록, 본문, 터미널) 사이를 F6으로 옮긴다.
// 목록은 DOM에 그려진 줄을 그대로 따른다(노트 나무, 고정한 줄, 찾은 노트, 채널). 줄은 tabIndex=-1이라 Tab 순서에는 끼지 않는다.
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'

/** 목록에서 키보드로 옮겨 다닐 줄 */
const ROW = 'li.tree-row:not(.tree-edit):not(.tree-root), li[data-nav]'

const shown = (el: HTMLElement) => el.offsetParent !== null || el.getClientRects().length > 0

export function navRows(root: Element | null): HTMLElement[] {
  if (!root) return []
  return [...root.querySelectorAll<HTMLElement>(ROW)].filter(shown)
}

/** 목록 안으로 들어간다: 고른 줄이 있으면 그 줄, 없으면 맨 위 줄 */
export function focusList(root: Element | null): boolean {
  const rows = navRows(root)
  const row = rows.find((r) => r.classList.contains('selected')) ?? rows[0]
  if (!row) return false
  row.focus()
  row.scrollIntoView({ block: 'nearest' })
  return true
}

const isField = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
const depthOf = (el: HTMLElement) => parseFloat(el.style.paddingLeft) || 0

/**
 * 목록(ul)의 onKeyDown. ↑↓ 줄 옮기기(맨 위에서 ↑는 back), Home/End,
 * 스페이스는 잠깐 보기(클릭), Enter는 탭으로 열어 두기(더블클릭). 폴더 줄은 Enter·스페이스·→·←로 펴고 접는다.
 * 메뉴 키나 Shift+F10은 그 줄의 오른쪽 클릭 메뉴
 */
export function listKeys(e: ReactKeyboardEvent<HTMLElement>, back?: () => void): void {
  if (isField(e.target) || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
  const rows = navRows(e.currentTarget)
  const at = rows.indexOf(document.activeElement as HTMLElement)
  if (at < 0) return
  const row = rows[at]
  const caret = row.querySelector<HTMLElement>('.tree-caret')
  const open = !!caret?.classList.contains('open')
  const go = (i: number) => {
    const r = rows[Math.max(0, Math.min(rows.length - 1, i))]
    r?.focus()
    r?.scrollIntoView({ block: 'nearest' })
  }
  const key = e.key
  if (key === 'ArrowDown') go(at + 1)
  else if (key === 'ArrowUp') {
    if (at === 0 && back) back()
    else go(at - 1)
  } else if (key === 'Home') go(0)
  else if (key === 'End') go(rows.length - 1)
  else if (key === 'ArrowRight') {
    if (caret && !open) caret.click()
    else if (caret) go(at + 1)
    else return
  } else if (key === 'ArrowLeft') {
    if (caret && open) caret.click()
    else {
      // 위 폴더로
      const d = depthOf(row)
      for (let i = at - 1; i >= 0; i--)
        if (depthOf(rows[i]) < d) {
          go(i)
          break
        }
    }
  } else if (key === ' ' || key === 'Spacebar') {
    if (caret) caret.click()
    else row.click()
  } else if (key === 'Enter') {
    if (caret) caret.click()
    else {
      row.click()
      row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    }
  } else if (key === 'ContextMenu' || (key === 'F10' && e.shiftKey)) {
    const r = row.getBoundingClientRect()
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 24, clientY: r.bottom - 4 }))
  } else return
  e.preventDefault()
  e.stopPropagation()
}

/** 구역 안으로 들어갈 자리를 고른다 */
function enter(region: HTMLElement): boolean {
  // 본문 구역에서는 그 안의 터미널을 건너뛴다(터미널은 따로 한 구역)
  const own = (el: HTMLElement) => region.classList.contains('term-panel') || !el.closest('.term-panel')
  const pick = (sel: string) => [...region.querySelectorAll<HTMLElement>(sel)].find((el) => own(el) && shown(el) && !(el as HTMLButtonElement).disabled)
  const target =
    pick('[role=tab][aria-selected=true]') ??
    pick('.cm-content') ??
    (navRows(region).find((r) => r.classList.contains('selected')) || undefined) ??
    pick('textarea, input:not([type=hidden]), [contenteditable=true]') ??
    navRows(region)[0] ??
    pick('button, [href], [tabindex]:not([tabindex="-1"])')
  if (!target) return false
  target.focus()
  return document.activeElement === target || region.contains(document.activeElement)
}

/** F6: 화면 구역 사이를 돈다. regions는 화면 순서대로, 숨은 것은 건너뛴다 */
export function cycleFocus(regions: (HTMLElement | null | undefined)[], dir: 1 | -1): void {
  const list = regions.filter((r): r is HTMLElement => !!r && shown(r) && !r.hidden)
  if (list.length === 0) return
  const active = document.activeElement
  // 안쪽 구역(터미널)이 바깥 구역(본문) 안에 있을 수 있어 가장 안쪽 것을 고른다
  let cur = -1
  list.forEach((r, i) => {
    if (r.contains(active) && (cur < 0 || list[cur].contains(r))) cur = i
  })
  for (let step = 1; step <= list.length; step++) {
    const next = list[(cur + dir * step + list.length * 2) % list.length]
    if (enter(next)) return
  }
}

/** 방향키로 고른 목록 항목이 늘 보이게: 고른 항목의 ref에 건다(이미 보이면 움직이지 않음) */
export const keepSeen =
  (on: boolean) =>
  (el: HTMLElement | null): void => {
    if (on && el) el.scrollIntoView({ block: 'nearest' })
  }
