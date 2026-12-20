// AI가 세운 단계 목록(run.todos): 일하는 동안 끝난 단계를 체크해 보인다. 폰도 같은 모양이다(src/mobile/Work.tsx).
import type { AgentRun } from '../../shared/api'
import { t } from '../../shared/i18n'
import { Icon } from './Icon'

/** open: 처음에 펴 둘지(일하는 중이거나 마지막 차례면). 사용자가 접고 편 것은 그대로 둔다 */
export function TodoList({ run, open }: { run: AgentRun; open: boolean }) {
  const list = run.todos
  if (!list?.length) return null
  const done = list.filter((x) => x.state === 'done').length
  return (
    <details className="agent-todos" open={open} data-testid="agent-todos" data-done={done} data-total={list.length}>
      <summary>
        <Icon name="chevronRight" />
        {t('Steps {done}/{total}', { done, total: list.length })}
      </summary>
      <ol>
        {list.map((x, i) => {
          // 멈췄거나 실패한 차례에 하던 단계는 하는 중으로 보이지 않는다
          const state = x.state === 'doing' && run.state !== 'running' ? 'todo' : x.state
          return (
            <li key={i} className={state} data-state={state} data-testid="agent-todo">
              <span className="agent-todo-mark" role="img" aria-label={state === 'done' ? t('Finished') : state === 'doing' ? t('In progress') : t('Not started')}>
                {state === 'done' ? <Icon name="check" /> : state === 'doing' ? <span className="term-dot working" /> : null}
              </span>
              <span>{x.text}</span>
            </li>
          )
        })}
      </ol>
    </details>
  )
}
