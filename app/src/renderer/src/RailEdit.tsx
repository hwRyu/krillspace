// 왼쪽 아이콘 줄(레일) 꾸미기: 오른쪽 클릭 메뉴 → "메뉴 편집"에서 순서를 바꾸고 쓰지 않는 메뉴를 숨기며, "이름 표시"를 끄면 아이콘만 보인다.
// 이 기기에만 저장한다(localStorage). 단축키(⌘/Ctrl+1~5)는 순서와 상관없이 그 화면으로 간다.
import { useEffect, useState } from 'react'
import { t } from '../../shared/i18n'
import { Icon, IconButton } from './Icon'

const KEY = 'krillspace.rail'
/** 저장값의 판. 2(0.2.33)부터 기본이 "파일도 보이고 아이콘 아래에 이름도 보임"이다 */
const VERSION = 2

export interface RailPrefs {
  /** 탭 ID의 차례(work, chat, notes, calendar, plugins, app:<플러그인 ID>). 없는 것은 기본 자리 */
  order: string[]
  /** 아이콘 아래에 이름을 보인다 */
  labels: boolean
  /** 숨긴 탭 ID. 숨겨도 단축키로는 간다. 적어도 하나는 보인다 */
  hidden: string[]
}

export interface RailItem {
  id: string
  name: string
  /** 아이콘 이름(없으면 글자 하나) */
  icon?: string
  letter?: string
}

/** 처음과 "기본으로": 모든 메뉴를 이름과 함께 보인다 */
export const defaultRail = (): RailPrefs => ({ order: [], labels: true, hidden: [] })

export function loadRail(): RailPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as (Partial<RailPrefs> & { v?: number }) | null
    if (!v) return defaultRail()
    const ids = (a: unknown) => (Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string').slice(0, 100) : [])
    const hidden = ids(v.hidden)
    const order = ids(v.order)
    // 예전 기본값(파일 숨김, 이름 없음) 그대로 저장된 것은 고른 적이 없는 것이다: 새 기본으로. 하나라도 바꾼 것은 그대로 둔다
    if (v.v === undefined && !order.length && v.labels !== true && hidden.every((x) => x === 'files') && hidden.length === 1) return defaultRail()
    return { order, labels: v.labels === true, hidden }
  } catch {
    return defaultRail()
  }
}

export function saveRail(p: RailPrefs): void {
  localStorage.setItem(KEY, JSON.stringify({ v: VERSION, ...p }))
}

/** 정한 차례대로 늘어놓는다. 차례에 없는 탭(새로 깐 플러그인 등)은 기본 자리 차례대로 뒤에 붙는다 */
export function orderRail<T extends { id: string }>(items: T[], order: string[]): T[] {
  const at = (id: string) => {
    const i = order.indexOf(id)
    return i < 0 ? Number.MAX_SAFE_INTEGER : i
  }
  return items
    .map((x, i) => ({ x, i }))
    .sort((a, b) => at(a.x.id) - at(b.x.id) || a.i - b.i)
    .map((y) => y.x)
}

/** 레일에 보일 탭: 숨긴 것을 빼고 정한 차례대로. 모두 숨겨졌으면(탭이 바뀌어서) 숨김을 무시한다 */
export function visibleRail<T extends { id: string }>(items: T[], p: RailPrefs): T[] {
  const shown = items.filter((x) => !p.hidden.includes(x.id))
  return orderRail(shown.length ? shown : items, p.order)
}

/** 레일의 오른쪽 클릭 메뉴 */
export function RailMenu({ x, y, prefs, onEdit, onPrefs, onClose }: { x: number; y: number; prefs: RailPrefs; onEdit(): void; onPrefs(p: RailPrefs): void; onClose(): void }) {
  useEffect(() => {
    const close = () => onClose()
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', close)
    }
  }, [onClose])
  return (
    <div className="channel-menu rail-menu" role="menu" data-testid="rail-menu" style={{ left: x, top: Math.min(y, window.innerHeight - 100) }} onMouseDown={(e) => e.stopPropagation()}>
      <button role="menuitem" data-testid="rail-menu-edit" onClick={() => (onClose(), onEdit())}>
        <Icon name="edit" /> {t('Edit menu…')}
      </button>
      <button role="menuitemcheckbox" aria-checked={prefs.labels} data-testid="rail-menu-labels" onClick={() => (onPrefs({ ...prefs, labels: !prefs.labels }), onClose())}>
        <span className="rail-menu-check">{prefs.labels ? <Icon name="check" /> : null}</span> {t('Show names')}
      </button>
    </div>
  )
}

/** 메뉴 편집 창: 위아래 단추나 끌어서 차례를 바꾸고, 메뉴마다 숨기고, 이름 표시를 켜고 끈다. 바꾸면 바로 레일에 보인다 */
export function RailEditDialog({ items, prefs, onPrefs, onClose }: { items: RailItem[]; prefs: RailPrefs; onPrefs(p: RailPrefs): void; onClose(): void }) {
  const list = orderRail(items, prefs.order)
  const [drag, setDrag] = useState<string | null>(null)
  const put = (ids: string[]) => onPrefs({ ...prefs, order: ids })
  const shownCount = items.filter((x) => !prefs.hidden.includes(x.id)).length
  const hide = (id: string, on: boolean) => onPrefs({ ...prefs, hidden: on ? [...prefs.hidden.filter((x) => x !== id), id] : prefs.hidden.filter((x) => x !== id) })
  const move = (i: number, d: -1 | 1) => {
    const j = i + d
    if (j < 0 || j >= list.length) return
    const ids = list.map((x) => x.id)
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    put(ids)
  }
  const dropOn = (target: string) => {
    if (!drag || drag === target) return
    const ids = list.map((x) => x.id).filter((x) => x !== drag)
    ids.splice(ids.indexOf(target), 0, drag)
    put(ids)
  }
  return (
    <div className="overlay top" data-testid="rail-edit" onMouseDown={onClose} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="dialog rail-edit" role="dialog" aria-modal="true" aria-label={t('Edit menu')} onMouseDown={(e) => e.stopPropagation()}>
        <div className="channel-dialog-head">
          <h2>{t('Edit menu')}</h2>
          <IconButton icon="close" label={t('Close')} data-testid="rail-edit-close" onClick={onClose} />
        </div>
        <p className="faint">{t("Change the order of the icons on the left, or hide the ones you don't use. Drag a row or use the arrows. Shortcuts (⌘/Ctrl+1–5) keep going to the same view, even when it is hidden. A hidden Files menu still shows while files are open.")}</p>
        <ol className="rail-edit-list">
          {list.map((x, i) => (
            <li
              key={x.id}
              draggable
              data-testid="rail-edit-row"
              data-id={x.id}
              data-hidden={prefs.hidden.includes(x.id) ? 'yes' : 'no'}
              className={`${drag === x.id ? 'dragging' : ''}${prefs.hidden.includes(x.id) ? ' hidden-item' : ''}`}
              onDragStart={(e) => (setDrag(x.id), e.dataTransfer.setData('text/plain', x.id), (e.dataTransfer.effectAllowed = 'move'))}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => (e.preventDefault(), dropOn(x.id), setDrag(null))}
              onDragEnd={() => setDrag(null)}
            >
              <span className="rail-edit-grip" aria-hidden="true">⋮⋮</span>
              {x.icon ? <Icon name={x.icon} /> : <span className="rail-letter">{x.letter}</span>}
              <span className="rail-edit-name">{x.name}</span>
              <label className="rail-edit-hide" data-tip={!prefs.hidden.includes(x.id) && shownCount <= 1 ? t('At least one menu stays on the left') : undefined}>
                <input type="checkbox" data-testid="rail-edit-hide" checked={prefs.hidden.includes(x.id)} disabled={!prefs.hidden.includes(x.id) && shownCount <= 1} onChange={(e) => hide(x.id, e.target.checked)} />
                {t('Hide')}
              </label>
              <IconButton icon="chevronUp" label={t('Move up')} data-testid="rail-edit-up" disabled={i === 0} onClick={() => move(i, -1)} />
              <IconButton icon="chevronDown" label={t('Move down')} data-testid="rail-edit-down" disabled={i === list.length - 1} onClick={() => move(i, 1)} />
            </li>
          ))}
        </ol>
        <label className="rail-edit-labels">
          <input type="checkbox" data-testid="rail-edit-labels" checked={prefs.labels} onChange={(e) => onPrefs({ ...prefs, labels: e.target.checked })} />
          {t('Show names under the icons')}
        </label>
        <div className="dialog-actions">
          <button type="button" data-testid="rail-edit-reset" onClick={() => onPrefs(defaultRail())}>
            {t('Back to default')}
          </button>
          <button type="button" className="primary" data-testid="rail-edit-done" autoFocus onClick={onClose}>
            {t('Finish editing')}
          </button>
        </div>
      </div>
    </div>
  )
}
