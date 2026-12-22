// 화면마다 하나인 AI 단추(✨): 누르면 그 자리에서 맡길 수 있는 일의 메뉴가 뜬다(채널 머리, 일정).
// 맨 위에 지금 업무를 보이고 고르게 한다. 노트 머리의 NoteAgent도 같은 모양(.note-agent)을 쓴다.
// AI가 그 자리를 읽을 수 없으면(off) 단추는 막지 않고, 메뉴에 까닭과 그 자리에서 켜는 단추를 보인다.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '../../shared/i18n'
import { cmd } from './api'
import { IconButton } from './Icon'
import { CurrentProjectLine } from './ProjectPanel'

/** AI가 이 자리를 읽을 수 없는 까닭과, 그 자리에서 푸는 일 */
export interface AiOff {
  text: string
  fix?: { label: string; run(): Promise<unknown> }
}

/** 워크스페이스의 AI 접근이 꺼졌거나 채널을 AI에게 숨겼으면 그 까닭. 둘 다 이 기기의 설정이라 그 자리에서 켠다 */
export function aiOffOf(ws: { id: string; aiAccess?: boolean } | undefined, channel?: { id: string; aiHidden?: boolean }): AiOff | undefined {
  if (!ws) return undefined
  if (!ws.aiAccess) return { text: t("AI access is off for this workspace, so the AI can't read it."), fix: { label: t('Turn on AI access'), run: () => cmd('ws.setAi', { ws: ws.id, on: true }) } }
  if (channel?.aiHidden) return { text: t('This channel is hidden from AI.'), fix: { label: t('Let AI read this channel'), run: () => cmd('chat.setAiHidden', { ws: ws.id, channel: channel.id, hidden: false }) } }
  return undefined
}

/** 메뉴 안: 까닭과 켜는 단추(켜지면 부른 화면이 off를 지워 메뉴가 바뀐다) */
export function AiOffNote({ off }: { off: AiOff }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  return (
    <div className="ai-off" data-testid="ai-off">
      <span>{off.text}</span>
      {off.fix && (
        <button
          type="button"
          className="go-link"
          data-testid="ai-off-fix"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            setFailed(false)
            off.fix!.run().then(
              () => setBusy(false),
              () => (setBusy(false), setFailed(true)),
            )
          }}
        >
          {off.fix.label}
        </button>
      )}
      {failed && <span className="ai-off-fail">{t("Couldn't change it")}</span>}
    </div>
  )
}

export interface AiMenuItem {
  key: string
  label: string
  testid?: string
  run(): void
}

export function AiMenu({ label, items, off, testid, extra }: { label: string; items: AiMenuItem[]; off?: AiOff; testid: string; extra?(close: () => void): ReactNode }) {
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
  const close = () => setOpen(false)
  return (
    <span className="note-agent-anchor" ref={box}>
      <IconButton icon="agent" label={label + (off ? ` · ${off.text}` : '')} aria-pressed={open} aria-haspopup="menu" className={open ? 'on' : ''} data-testid={testid} data-off={off ? 'yes' : undefined} onClick={() => setOpen((o) => !o)} />
      {open && off && (
        <div className="note-agent" role="dialog" aria-label={label} data-testid={`${testid}-pop`}>
          <AiOffNote off={off} />
        </div>
      )}
      {open && !off && (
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
