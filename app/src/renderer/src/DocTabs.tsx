// 본문의 탭 줄: 노트와 파일을 여러 개 열어 두고 오간다.
// 노트 탭과 파일 탭은 같은 줄에 놓인다(노트 탭·파일 탭 어느 쪽에서 보든 같은 본문). 열어 둔 탭은 이 기기의 화면(localStorage)에만 둔다.

import { useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react'
import { setDragLink } from './dragLink'
import { t } from '../../shared/i18n'
import { Icon, IconButton } from './Icon'

export interface DocTab {
  kind: 'note' | 'file'
  id: string
  /** 파일 탭의 이름(노트 탭은 노트 목록의 제목을 쓴다) */
  title?: string
  /** 잠깐 보는 탭: 다른 파일을 고르면 이 자리가 바뀐다. 기울여 보인다 */
  temp?: boolean
  /** 고정한 탭: 맨 앞에 모이고, 닫기 단추와 "다른 탭 닫기"·탭이 넘칠 때의 정리에서 빠진다 */
  pinned?: boolean
}

export const tabKey = (tab: Pick<DocTab, 'kind' | 'id'>) => `${tab.kind}:${tab.id}`

/** 이보다 많이 열면 앞쪽 탭부터 닫는다 */
export const MAX_TABS = 20

export const idOfKey = (key: string) => key.slice(key.indexOf(':') + 1)

interface TabState {
  tabs: DocTab[]
  active: string | null
}

function loadTabs(store: string): TabState {
  try {
    const raw = JSON.parse(localStorage.getItem(store) ?? '[]') as unknown
    const tabs = Array.isArray(raw)
      ? raw
          .filter((x): x is DocTab => !!x && typeof x === 'object' && ((x as DocTab).kind === 'note' || (x as DocTab).kind === 'file') && typeof (x as DocTab).id === 'string' && (x as DocTab).id.length <= 64)
          .map((x) => ({ kind: x.kind, id: x.id, ...(typeof x.title === 'string' ? { title: x.title.slice(0, 200) } : {}), ...(x.pinned === true ? { pinned: true } : {}) }))
          .slice(0, MAX_TABS)
      : []
    const active = localStorage.getItem(store + '.active')
    return { tabs: pinnedFirst(tabs), active: active && tabs.some((x) => tabKey(x) === active) ? active : tabs[0] ? tabKey(tabs[0]) : null }
  } catch {
    return { tabs: [], active: null } // 손으로 고쳐 깨진 값: 빈 탭으로 시작한다
  }
}

/** 고정한 탭을 앞으로(각 무리 안의 순서는 그대로) */
const pinnedFirst = (tabs: DocTab[]) => (tabs.some((x) => x.pinned) ? [...tabs.filter((x) => x.pinned), ...tabs.filter((x) => !x.pinned)] : tabs)

function saveTabs(store: string, s: TabState) {
  // 잠깐 보는 탭은 남기지 않는다
  const kept = s.tabs.filter((x) => !x.temp)
  localStorage.setItem(store, JSON.stringify(kept.map(({ kind, id, title, pinned }) => ({ kind, id, title, ...(pinned ? { pinned } : {}) }))))
  if (s.active && kept.some((x) => tabKey(x) === s.active)) localStorage.setItem(store + '.active', s.active)
  else localStorage.removeItem(store + '.active')
}

export interface DocTabs {
  tabs: DocTab[]
  active: string | null
  /** 지금 고른 탭(없으면 undefined) */
  current: DocTab | undefined
  /** 연다(있으면 고른다). temp면 잠깐 보는 탭: 이미 잠깐 보는 탭이 있으면 그 자리를 바꾼다 */
  /** kind: 이 묶음의 기본 종류와 다른 탭(노트 탭에 연 노트 폴더 밖의 MD 파일 등) */
  open(id: string, o?: { temp?: boolean; title?: string; kind?: DocTab['kind'] }): void
  /** 닫고, 닫은 뒤 고른 탭의 키를 돌려준다 */
  close(key: string): string | null
  closeOthers(key: string): void
  keep(key: string): void
  /** 고정하거나 푼다. 고정하면 잠깐 보는 탭도 계속 열어 두는 탭이 된다 */
  pin(key: string, on: boolean): void
  move(from: number, to: number): void
  setTitle(id: string, title: string): void
  /** 조건에 맞는 탭만 남긴다. 고른 탭이 빠지면 그 다음 탭을 고른다. 고른 탭의 키를 돌려준다 */
  retain(keep: (tab: DocTab) => boolean): string | null
  /** 옆 탭의 키(dir 1: 오른쪽). 탭이 없으면 null */
  step(dir: 1 | -1): string | null
}

/** 탭 묶음 하나(노트 탭, 파일 탭). store는 localStorage의 이름 */
export function useDocTabs(store: string, kind: DocTab['kind']): DocTabs {
  const [state, setState] = useState(() => loadTabs(store))
  const ref = useRef(state)
  ref.current = state
  useEffect(() => saveTabs(store, state), [store, state])
  const put = (next: TabState) => {
    ref.current = next
    setState(next)
  }
  const indexOf = (key: string) => ref.current.tabs.findIndex((x) => tabKey(x) === key)

  return {
    ...state,
    current: state.tabs.find((x) => tabKey(x) === state.active),
    open(id, o = {}) {
      const s = ref.current
      const k = o.kind ?? kind
      const key = tabKey({ kind: k, id })
      const i = indexOf(key)
      if (i >= 0) {
        const tabs = o.temp || !s.tabs[i].temp ? s.tabs : s.tabs.map((x, j) => (j === i ? { kind: x.kind, id: x.id, title: x.title, ...(x.pinned ? { pinned: true } : {}) } : x))
        if (tabs !== s.tabs || s.active !== key) put({ tabs, active: key })
        return
      }
      const tab: DocTab = { kind: k, id, ...(o.title ? { title: o.title } : {}), ...(o.temp ? { temp: true } : {}) }
      const tabs = [...s.tabs]
      const ti = o.temp ? tabs.findIndex((x) => x.temp) : -1
      if (ti >= 0) tabs[ti] = tab
      else {
        const at = s.active ? tabs.findIndex((x) => tabKey(x) === s.active) + 1 : 0
        // 고정한 탭 무리 안에는 끼워 넣지 않는다
        const floor = tabs.filter((x) => x.pinned).length
        tabs.splice(at > 0 ? Math.max(at, floor) : tabs.length, 0, tab)
      }
      // 넘치면 고정하지 않은 앞쪽 탭부터 닫는다(모두 고정했으면 고정한 것도)
      while (tabs.length > MAX_TABS) {
        const j = tabs.findIndex((x) => tabKey(x) !== key && !x.pinned)
        tabs.splice(j >= 0 ? j : tabs.findIndex((x) => tabKey(x) !== key), 1)
      }
      put({ tabs, active: key })
    },
    close(key) {
      const s = ref.current
      const i = indexOf(key)
      if (i < 0) return s.active
      const tabs = s.tabs.filter((_, j) => j !== i)
      const active = s.active !== key ? s.active : tabs.length ? tabKey(tabs[Math.min(i, tabs.length - 1)]) : null
      put({ tabs, active })
      return active
    },
    closeOthers(key) {
      const s = ref.current
      put({ tabs: s.tabs.filter((x) => tabKey(x) === key || x.pinned), active: indexOf(key) >= 0 ? key : null })
    },
    keep(key) {
      const s = ref.current
      put({ ...s, tabs: s.tabs.map((x) => (tabKey(x) === key ? { kind: x.kind, id: x.id, title: x.title, ...(x.pinned ? { pinned: true } : {}) } : x)) })
    },
    pin(key, on) {
      const s = ref.current
      const i = indexOf(key)
      if (i < 0) return
      const tab: DocTab = { kind: s.tabs[i].kind, id: s.tabs[i].id, title: s.tabs[i].title, ...(on ? { pinned: true } : {}) }
      const rest = s.tabs.filter((_, j) => j !== i)
      const floor = rest.filter((x) => x.pinned).length
      // 고정하면 고정한 무리의 끝에, 풀면 고정한 무리 바로 뒤에
      rest.splice(floor, 0, tab)
      put({ ...s, tabs: rest })
    },
    move(from, to) {
      const s = ref.current
      const tabs = [...s.tabs]
      const [t0] = tabs.splice(from, 1)
      if (!t0) return
      tabs.splice(to, 0, t0)
      // 고정한 탭과 아닌 탭은 서로의 무리를 넘어가지 않는다
      put({ ...s, tabs: pinnedFirst(tabs) })
    },
    setTitle(id, title) {
      const s = ref.current
      if (!s.tabs.some((x) => x.id === id && x.title !== title)) return
      put({ ...s, tabs: s.tabs.map((x) => (x.id === id ? { ...x, title } : x)) })
    },
    retain(keepIt) {
      const s = ref.current
      const tabs = s.tabs.filter(keepIt)
      if (tabs.length === s.tabs.length) return s.active
      let active = s.active
      if (active && !tabs.some((x) => tabKey(x) === active)) {
        // 빠진 탭의 자리에서 가까운 남은 탭
        const i = s.tabs.findIndex((x) => tabKey(x) === active)
        const after = s.tabs.slice(i + 1).find(keepIt) ?? s.tabs.slice(0, i).reverse().find(keepIt)
        active = after ? tabKey(after) : null
      }
      put({ tabs, active })
      return active
    },
    step(dir) {
      const s = ref.current
      if (s.tabs.length === 0) return null
      const i = s.active ? indexOf(s.active) : -1
      return tabKey(s.tabs[(i + dir + s.tabs.length) % s.tabs.length])
    },
  }
}

interface BarProps {
  /** 탭 줄의 data-testid */
  testid: string
  tabs: DocTab[]
  active: string | null
  titleOf(tab: DocTab): string
  /** 노트 탭의 저장 상태(편집 중이면 점) */
  dirty?: string
  onActivate(key: string): void
  onClose(key: string): void
  onCloseOthers(key: string): void
  onKeep(key: string): void
  onPin(key: string, on: boolean): void
  onMove(from: number, to: number): void
  /** 탭 줄 끝의 + 단추(노트 탭: 새 노트). 빈 곳을 두 번 눌러도 같다 */
  onNew?(): void
  newLabel?: string
}

export function DocTabBar(p: BarProps) {
  const [menu, setMenu] = useState<{ key: string; x: number; y: number } | null>(null)
  const drag = useRef<number | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  // 고른 탭이 보이게 한다(고정 탭은 늘 보이므로 스크롤하는 칸에서만)
  useEffect(() => {
    bar.current?.querySelector('.doc-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [p.active, p.tabs.length])
  // 탭 줄 위에서 굴리는 휠(세로)을 가로 스크롤로 바꾼다
  useEffect(() => {
    const el = bar.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
    }
  }, [menu])

  // 고정 탭은 왼쪽의 스크롤하지 않는 칸에, 나머지는 가로로 스크롤하는 칸에 둔다. 탭은 좁아지지 않고 넘치면 스크롤된다
  const renderTab = (tab: DocTab, i: number) => {
    const key = tabKey(tab)
    const on = key === p.active
    const title = p.titleOf(tab)
    return (
      <div
        key={key}
        role="tab"
        aria-selected={on}
        tabIndex={on ? 0 : -1}
        className={`doc-tab${on ? ' on' : ''}${tab.temp ? ' temp' : ''}${tab.pinned ? ' pinned' : ''}`}
        data-testid="doc-tab"
        data-key={key}
        title={title}
        draggable
        onDragStart={(e: DragEvent) => {
          drag.current = i
          e.dataTransfer.effectAllowed = 'move'
          // 다른 곳(채팅 입력 칸, 할 일, 달력, 터미널)에 놓으면 그 노트·파일의 링크가 된다
          setDragLink(e, { link: `krillspace://${tab.kind}/${tab.id}`, title })
        }}
        onDragOver={(e: DragEvent) => {
          if (drag.current === null) return
          e.preventDefault()
        }}
        onDrop={(e: DragEvent) => {
          e.preventDefault()
          if (drag.current !== null && drag.current !== i) p.onMove(drag.current, i)
          drag.current = null
        }}
        onDragEnd={() => (drag.current = null)}
        onClick={() => p.onActivate(key)}
        onDoubleClick={() => tab.temp && p.onKeep(key)}
        onMouseDown={(e: MouseEvent) => {
          // 가운데 단추로 닫는다(고정한 탭은 닫지 않는다)
          if (e.button === 1 && !tab.pinned) {
            e.preventDefault()
            p.onClose(key)
          }
        }}
        onContextMenu={(e: MouseEvent) => {
          e.preventDefault()
          setMenu({ key, x: e.clientX, y: e.clientY })
        }}
      >
        <Icon name={tab.kind === 'note' ? 'notes' : 'file'} />
        <span className="doc-tab-title">{title}</span>
        {on && p.dirty === key && <span className="doc-tab-dirty" aria-label={t('Editing')} />}
        {tab.pinned ? (
          <IconButton
            icon="pin"
            className="doc-tab-close doc-tab-pin"
            label={t('Unpin tab')}
            data-testid="doc-tab-unpin"
            onClick={(e) => {
              e.stopPropagation()
              p.onPin(key, false)
            }}
          />
        ) : (
        <IconButton
          icon="close"
          className="doc-tab-close"
          label={t('Close tab')}
          data-testid="doc-tab-close"
          onClick={(e) => {
            e.stopPropagation()
            p.onClose(key)
          }}
        />
        )}
      </div>
    )
  }

  return (
    <div className="doc-tabs" data-testid={p.testid}>
      {p.tabs.some((x) => x.pinned) && (
        <div className="doc-tabs-pinned" role="tablist" aria-label={t('Pinned tabs')} data-testid="doc-tabs-pinned">
          {p.tabs.map((tab, i) => (tab.pinned ? renderTab(tab, i) : null))}
        </div>
      )}
      <div className="doc-tabs-scroll" role="tablist" aria-label={t('Open tabs')} data-testid="doc-tabs-scroll" ref={bar} onDoubleClick={(e) => e.target === e.currentTarget && p.onNew?.()}>
        {p.tabs.map((tab, i) => (tab.pinned ? null : renderTab(tab, i)))}
      </div>
      {p.onNew && <IconButton icon="plus" className="doc-tab-new" label={p.newLabel ?? t('New')} data-testid={`${p.testid}-new`} onClick={p.onNew} />}
      {menu && (
        <div className="channel-menu" role="menu" data-testid="doc-tab-menu" style={{ left: menu.x, top: menu.y }} onMouseDown={(e) => e.stopPropagation()}>
          <button role="menuitem" onClick={() => (p.onClose(menu.key), setMenu(null))}>
            {t('Close tab')}
          </button>
          <button role="menuitem" data-testid="doc-tab-close-others" onClick={() => (p.onCloseOthers(menu.key), setMenu(null))}>
            {t('Close other tabs')}
          </button>
          {(() => {
            const pinned = !!p.tabs.find((x) => tabKey(x) === menu.key)?.pinned
            return (
              <button role="menuitem" data-testid="doc-tab-pin" onClick={() => (p.onPin(menu.key, !pinned), setMenu(null))}>
                {pinned ? t('Unpin tab') : t('Pin tab')}
              </button>
            )
          })()}
          {p.tabs.find((x) => tabKey(x) === menu.key)?.temp && (
            <button role="menuitem" onClick={() => (p.onKeep(menu.key), setMenu(null))}>
              {t('Keep open')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
