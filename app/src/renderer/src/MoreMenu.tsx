// 머리 줄 맨 오른쪽의 "더 보기" 단추: 덜 쓰는 동작을 아래로 펼쳐지는 메뉴에 모은다(아이콘 + 이름).
// 바깥을 누르거나 Esc, 창을 떠나면 닫힌다. 메뉴는 body에 그려(머리 줄 단추 모양을 물려받지 않게) 칸 밖으로도 펼쳐진다
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../shared/i18n'
import { Icon, IconButton } from './Icon'

export interface MoreItem {
  icon: string
  label: string
  testid?: string
  onClick(): void
}

export function MoreMenu({ items, testid, label }: { items: (MoreItem | false | null | undefined | '')[]; testid: string; label?: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const shown = items.filter((x): x is MoreItem => !!x)
  useEffect(() => {
    if (!at) return
    box.current?.querySelector('button')?.focus()
    const down = (e: MouseEvent) => {
      if (e.target instanceof Node && box.current?.contains(e.target)) return
      setAt(null)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setAt(null)
    }
    const close = () => setAt(null)
    window.addEventListener('mousedown', down, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [at])
  if (shown.length === 0) return null
  return (
    <>
      <IconButton
        icon="more"
        label={label ?? t('More actions')}
        data-testid={testid}
        aria-haspopup="menu"
        aria-expanded={!!at}
        className={at ? 'on' : ''}
        onMouseDown={(e) => at && e.stopPropagation()}
        onClick={(e) => {
          if (at) return setAt(null)
          const r = e.currentTarget.getBoundingClientRect()
          setAt({ x: Math.max(8, Math.min(r.right - 220, window.innerWidth - 228)), y: Math.min(r.bottom + 4, window.innerHeight - 40 - shown.length * 32) })
        }}
      />
      {at &&
        createPortal(
        <div className="channel-menu more-menu" ref={box} role="menu" data-testid={`${testid}-menu`} style={{ left: at.x, top: at.y }}>
          {shown.map((x) => (
            <button
              key={x.label}
              role="menuitem"
              data-testid={x.testid}
              onClick={() => {
                setAt(null)
                x.onClick()
              }}
            >
              <Icon name={x.icon} />
              <span>{x.label}</span>
            </button>
          ))}
        </div>,
          document.body,
        )}
    </>
  )
}
