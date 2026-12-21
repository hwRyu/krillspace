// 대화와 예약의 모드(보통·계획만·묻지 않고). 뜻은 PC와 같다(renderer/src/AgentMode.tsx). 막고 푸는 것은 PC의 메인이 한다.
import { AGENT_MODES, type AgentMode } from '../shared/api'
import { t } from '../shared/i18n'
import { Icon, SheetHead } from './ui'

export const MODES: Record<AgentMode, { icon: string; name: () => string; detail: () => string }> = {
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

/** 아래에서 올라오는 모드 고르기 */
export function ModeSheet({ mode, onPick, onClose }: { mode: AgentMode; onPick(m: AgentMode): void; onClose(): void }) {
  return (
    <div className="m-sheet-back" onClick={onClose}>
      <div className="m-sheet" role="dialog" aria-label={t('Mode')} onClick={(e) => e.stopPropagation()} data-testid="m-mode-sheet">
        <SheetHead title={t('Mode')} onClose={onClose} />
        <div className="m-modes" role="radiogroup" aria-label={t('Mode')}>
          {AGENT_MODES.map((m) => (
            <button key={m} role="radio" aria-checked={m === mode} className={m === mode ? 'on' : ''} data-testid={`m-mode-${m}`} onClick={() => onPick(m)}>
              <Icon name={MODES[m].icon} size={20} />
              <span>
                <b>{MODES[m].name()}</b>
                <small>{MODES[m].detail()}</small>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
