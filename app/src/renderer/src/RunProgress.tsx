import type { AgentRun } from '../../shared/api'
import { t } from '../../shared/i18n'
import { Icon } from './Icon'

/**
 * 도는 중인 차례의 진행: 뒤에서 도는 작업(셸·서브에이전트)을 기다리는 중이면 그렇다고, 아니면 에이전트가 마지막으로 쓴 글.
 * 답(차례가 끝날 때 온 것)과 따로 답 아래에 흐리게 보인다. 아직 아무것도 없으면 placeholder
 */
export function RunProgress({ run, placeholder }: { run: AgentRun; placeholder: string }) {
  if (run.state !== 'running') return null
  if (run.waiting)
    return (
      <p className="faint agent-progress" data-testid="agent-progress" data-waiting="yes">
        <Icon name="clock" /> {t('Waiting for work running in the background')}
        {run.progress ? ` · ${run.progress}` : ''}
      </p>
    )
  if (run.progress)
    return (
      <p className="faint agent-progress" data-testid="agent-progress">
        {run.progress}
      </p>
    )
  return run.answer ? null : <p className="faint">{placeholder}</p>
}

/** 부른 도구의 수(이름은 200개까지만 둔다) */
export const toolCount = (run: AgentRun): number => run.tools ?? run.steps.length
