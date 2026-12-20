// 대화를 맡을 AI(Claude Code·Codex) 고르기. 새 대화에서만 고르고, 첫 말을 보내면 그 대화의 것으로 정해진다
// (앞 대화의 기억은 그 프로그램만 갖고 있어 도중에 바꾸면 이어지지 않는다: 메인의 AgentThreads.begin).
import { useEffect, useRef, useState } from 'react'
import { agentLabel } from '../../shared/agentKind'
import { AGENT_KINDS, AGENT_NAMES, type AgentKind, type AgentThread, type ThreadModelChoices } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { Icon } from './Icon'

/** 좁은 자리에 쓰는 이름 */
export const AGENT_SHORT: Record<AgentKind, string> = { claude: 'Claude', codex: 'Codex' }

const DETAIL: Record<AgentKind, () => string> = {
  claude: () => t('Uses the MCP servers and skills added to this project. Asks before doing anything the project does not allow.'),
  codex: () => t('Uses the MCP servers and skills added to this project. Skips anything in the project folder that is not allowed, without asking.'),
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

/** 대화 시작 화면에서 AI 고르기. 설정에서 고른 것이 골라져 있다 */
export function AgentPicker({ project, agent, onError }: { project: string; agent: AgentKind | null; onError(e: unknown): void }) {
  return (
    <div className="agent-picker" role="radiogroup" aria-label={t('AI for this conversation')} data-testid="agent-picker" data-agent={agent ?? ''}>
      {AGENT_KINDS.map((a) => (
        <button key={a} type="button" role="radio" aria-checked={a === agent} data-testid={`agent-kind-${a}`} data-tip={DETAIL[a]()} className={a === agent ? 'on' : undefined} onClick={() => a !== agent && void cmd('agent.setNewAgent', { project, agent: a }).catch(onError)}>
          {AGENT_NAMES[a]}
        </button>
      ))}
    </div>
  )
}

/** 대화의 제목 줄에 보이는, 이 대화를 맡은 AI와 모델의 이름. 누르면 이 대화의 모델을 고른다(AI는 바꾸지 못한다) */
export function AgentName({ thread, agent, onError }: { thread: AgentThread; agent: AgentKind; onError(e: unknown): void }) {
  const [open, setOpen] = useState(false)
  const [got, setGot] = useState<ThreadModelChoices | null>(null)
  const box = useRef<HTMLSpanElement>(null)
  const ids = { project: thread.project, id: thread.id }
  useEffect(() => setOpen(false), [thread.id])
  useEffect(() => {
    if (!open) return
    let live = true
    setGot(null)
    void cmd('agent.threadModels', { project: thread.project, id: thread.id }).then(
      (r) => live && setGot(r),
      (e) => live && (setOpen(false), onError(e)),
    )
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => ((live = false), document.removeEventListener('mousedown', away), document.removeEventListener('keydown', esc))
  }, [open, thread.project, thread.id, onError])
  const now = thread.model?.id
  const pick = (model: string | null) => {
    setOpen(false)
    if ((model ?? undefined) !== now) void cmd('agent.setThreadModel', { ...ids, model }).catch(onError)
  }
  return (
    <span className="agent-conv-ai" ref={box}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} data-testid="agent-name" data-agent={agent} data-tip={open ? undefined : t('Change the model')} onClick={() => setOpen((v) => !v)}>
        {agentLabel(AGENT_SHORT[agent], thread)}
        <Icon name="chevronDown" />
      </button>
      {open && (
        <div className="work-tab-menu agent-model-menu" role="menu" data-testid="agent-model-menu">
          <button role="menuitemradio" aria-checked={!now} className={now ? undefined : 'on'} data-testid="agent-model-default" onClick={() => pick(null)}>
            <span>
              {t('Default')}
              {got?.base && <span className="faint">{got.base.from === 'project' ? t('Project settings: {model}', { model: got.base.name }) : got.base.name}</span>}
            </span>
            {!now && <Icon name="check" />}
          </button>
          {got?.models.map((m) => (
            <button key={m.id} role="menuitemradio" aria-checked={m.id === now} className={m.id === now ? 'on' : undefined} data-testid="agent-model" data-model={m.id} onClick={() => pick(m.id)}>
              <span>{m.name}</span>
              {m.id === now && <Icon name="check" />}
            </button>
          ))}
          {!got && <p className="faint">{t('Getting the model list…')}</p>}
          {got && !got.models.length && <p className="faint">{t("Couldn't get the model list from {name}.", { name: AGENT_NAMES[agent] })}</p>}
        </div>
      )}
    </span>
  )
}
