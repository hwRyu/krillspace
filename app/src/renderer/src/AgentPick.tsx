// 대화를 맡을 AI(Claude Code·Codex) 고르기. 새 대화에서만 고르고, 첫 말을 보내면 그 대화의 것으로 정해진다
// (앞 대화의 기억은 그 프로그램만 갖고 있어 도중에 바꾸면 이어지지 않는다: 메인의 AgentThreads.begin).
import { useEffect, useRef, useState } from 'react'
import { AGENT_KINDS, AGENT_NAMES, type AgentKind } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { Icon } from './Icon'

/** 좁은 자리에 쓰는 이름 */
export const AGENT_SHORT: Record<AgentKind, string> = { claude: 'Claude', codex: 'Codex' }

const DETAIL: Record<AgentKind, () => string> = {
  claude: () => t('Uses the MCP servers and skills kept in this work.'),
  codex: () => t('Uses the app tools. MCP servers and skills kept in this work are not passed to it yet.'),
}

/** 새 대화를 맡을 AI(고른 것, 없으면 설정의 것). 설정의 명령이 둘 다 아니면 null */
export function useNewAgent(project: string | undefined, onError: (e: unknown) => void): AgentKind | null {
  const [agent, setAgent] = useState<AgentKind | null>(null)
  useEffect(() => {
    if (!project) return setAgent(null)
    const load = () => void cmd('agent.newAgent', { project }).then((r) => setAgent(r.agent), onError)
    load()
    return bridge.onEvent((e) => {
      if ((e.name === 'agent.threads' && e.project === project) || e.name === 'ai.changed') load()
    })
  }, [project, onError])
  return agent
}

/** 맡기는 칸의 AI 이름. 새 대화면 눌러서 고르고, 시작한 대화(fixed)면 이름만 보인다 */
export function AgentPickButton({ project, agent, fixed, onError }: { project: string; agent: AgentKind | null; fixed: boolean; onError(e: unknown): void }) {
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
  useEffect(() => setOpen(false), [fixed, project])
  // 어느 AI인지 모르는 대화(예전 것, 직접 정한 명령)
  if (fixed && !agent) return null
  const pick = (a: AgentKind) => {
    setOpen(false)
    if (a !== agent) void cmd('agent.setNewAgent', { project, agent: a }).catch(onError)
  }
  const tip = fixed ? t('{name} handles this conversation. To use the other AI, start a new conversation.', { name: AGENT_NAMES[agent!] }) : t('Choose the AI for this new conversation')
  return (
    <span className="composer-plugins agent-mode" ref={box} data-tip={tip}>
      <button type="button" className="agent-pick-btn" data-testid="agent-pick" data-agent={agent ?? ''} disabled={fixed} aria-label={tip} aria-expanded={fixed ? undefined : open} onClick={() => setOpen((v) => !v)}>
        {agent ? AGENT_SHORT[agent] : t('Choose AI')}
        {!fixed && ' ▾'}
      </button>
      {open && !fixed && (
        <div className="work-tab-menu composer-plugins-menu agent-mode-menu" role="menu" data-testid="agent-pick-menu">
          {AGENT_KINDS.map((a) => (
            <button key={a} role="menuitemradio" aria-checked={a === agent} data-testid={`agent-kind-${a}`} className={a === agent ? 'on' : undefined} onClick={() => pick(a)}>
              <span className="agent-mode-text">
                <span>{AGENT_NAMES[a]}</span>
                <span className="faint">{DETAIL[a]()}</span>
              </span>
              {a === agent && <Icon name="check" />}
            </button>
          ))}
        </div>
      )}
    </span>
  )
}
