// 화면마다 하나인 AI 단추(✨): 누르면 그 자리에서 맡길 수 있는 일의 메뉴가 뜬다(채널 머리, 일정).
// 맨 위에 지금 업무(AI 탭에서 고른 것)를 보인다. 노트 머리의 NoteAgent도 같은 모양(.note-agent)을 쓴다. 단추가 막혔으면 까닭(off)을 이름 뒤에 붙인다.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { IconButton } from './Icon'
import { CurrentProjectLine } from './ProjectPanel'

export interface AiMenuItem {
  key: string
  label: string
  testid?: string
  run(): void
}

export function AiMenu({ label, items, off, testid, extra }: { label: string; items: AiMenuItem[]; off?: string; testid: string; extra?(close: () => void): ReactNode }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    // 메뉴 밖을 누르거나 Esc면 닫는다
    const down = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  useEffect(() => {
    if (off) setOpen(false)
  }, [off])
  const close = () => setOpen(false)
  return (
    <span className="note-agent-anchor" ref={box}>
      <IconButton icon="agent" label={label + (off ? ` · ${off}` : '')} aria-pressed={open} aria-haspopup="menu" className={open ? 'on' : ''} data-testid={testid} disabled={!!off} onClick={() => setOpen((o) => !o)} />
      {open && (
        <div className="note-agent" role="menu" aria-label={label} data-testid={`${testid}-pop`}>
          <CurrentProjectLine />
          {items.map((x) => (
            <button
              key={x.key}
              role="menuitem"
              data-testid={x.testid}
              onClick={() => {
                close()
                x.run()
              }}
            >
              {x.label}
            </button>
          ))}
          {extra?.(close)}
        </div>
      )}
    </span>
  )
}
