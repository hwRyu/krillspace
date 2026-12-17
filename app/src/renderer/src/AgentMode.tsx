// 업무 대화의 모드: 보통·계획만·묻지 않고. 맡기는 칸의 단추로 대화마다 고르고(새 대화는 미리 고른 것이 첫 말을 보낼 때 그 대화의 것이 된다),
// 메인이 실행할 때 그 대화의 모드를 읽어 에이전트에 넘긴다(agent/module.ts의 launch → runner.ts의 claudeArgs·codexArgs).
// 모드는 사람만 바꾼다(agent.setThreadMode는 화면 전용): AI가 묻지 않고 하는 범위를 스스로 넓히지 못한다.
import { useEffect, useRef, useState } from 'react'
import { AGENT_MODES, type AgentMode } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { Icon, IconButton } from './Icon'

export const MODE_INFO: Record<AgentMode, { icon: string; name: () => string; detail: () => string }> = {
  default: {
    icon: 'shield',
    name: () => t('Normal'),
    detail: () => t('Does what the project settings allow on its own and asks before anything else (Codex does not ask; it just does not do it).'),
  },
  plan: {
    icon: 'list',
    name: () => t('Plan only'),
    detail: () => t('Changes nothing and answers with a plan. Press Go ahead under the plan to carry it out.'),
  },
  bypass: {
    icon: 'bolt',
    name: () => t('Without asking'),
    detail: () => t('Edits files and runs commands without asking. Use it only for folders you trust. App actions such as posting to chat still ask.'),
  },
}

/** 아직 시작하지 않은 새 대화에 미리 고른 모드 */
export function usePendingMode(project: string | undefined, onError: (e: unknown) => void): AgentMode {
  const [mode, setMode] = useState<AgentMode>('default')
  useEffect(() => {
    if (!project) return setMode('default')
    const load = () => void cmd('agent.threadMode', { project }).then(setMode, onError)
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'agent.threads' && e.project === project) load()
    })
  }, [project, onError])
  return mode
}

/** 맡기는 칸의 모드 단추: 지금 모드의 아이콘, 누르면 세 모드를 고르는 메뉴 */
export function AgentModeButton({ project, thread, mode, onError }: { project: string; thread: string; mode: AgentMode; onError(e: unknown): void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => (document.removeEventListener('mousedown', away), document.removeEventListener('keydown', esc))
  }, [open])
  const pick = (m: AgentMode) => {
    setOpen(false)
    if (m !== mode) void cmd('agent.setThreadMode', { project, id: thread, mode: m }).catch(onError)
  }
  const info = MODE_INFO[mode]
  return (
    <span className="composer-plugins agent-mode" ref={box}>
      <IconButton
        icon={info.icon}
        label={t('Mode: {name}', { name: info.name() })}
        className={mode === 'default' ? undefined : `on mode-${mode}`}
        aria-expanded={open}
        data-testid="agent-mode"
        data-mode={mode}
        onClick={() => setOpen((v) => !v)}
      />
      {open && (
        <div className="work-tab-menu composer-plugins-menu agent-mode-menu" role="menu" data-testid="agent-mode-menu">
          {AGENT_MODES.map((m) => (
            <button key={m} role="menuitemradio" aria-checked={m === mode} data-testid={`agent-mode-${m}`} className={m === mode ? 'on' : undefined} onClick={() => pick(m)}>
              <Icon name={MODE_INFO[m].icon} />
              <span className="agent-mode-text">
                <span>{MODE_INFO[m].name()}</span>
                <span className="faint">{MODE_INFO[m].detail()}</span>
              </span>
              {m === mode && <Icon name="check" />}
            </button>
          ))}
        </div>
      )}
    </span>
  )
}
