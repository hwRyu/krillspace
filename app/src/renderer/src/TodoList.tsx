// AI가 세운 단계 목록(run.todos)과 AI가 맡긴 일(run.tasks: 서브에이전트·뒤에서 돌린 셸).
// 한 상자에 담는다: 단계는 체크 목록, 맡긴 일은 그 아래 왼쪽 안내선으로 들여 써 AI의 하위로 보인다. 폰도 같은 모양이다(src/mobile/Work.tsx).
import type { AgentRun } from '../../shared/api'
import { TASK_STATE, taskMeta, tasksDone, taskState } from '../../shared/agentTasks'
import { t } from '../../shared/i18n'
import { Icon } from './Icon'

/** open: 처음에 펴 둘지(일하는 중이거나 마지막 차례면). 사용자가 접고 편 것은 그대로 둔다 */
export function TodoList({ run, open }: { run: AgentRun; open: boolean }) {
  const list = run.todos ?? []
  const tasks = run.tasks ?? []
  if (!list.length && !tasks.length) return null
  const done = list.filter((x) => x.state === 'done').length
  const handed = tasksDone(run)
  return (
    <details className="agent-todos" open={open} data-testid="agent-todos" data-done={done} data-total={list.length}>
      <summary>
        <Icon name="chevronRight" />
        {[list.length ? t('Steps {done}/{total}', { done, total: list.length }) : '', tasks.length ? t('Handed off {done}/{total}', { done: handed, total: tasks.length }) : ''].filter(Boolean).join(' · ')}
      </summary>
      {list.length > 0 && (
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
      )}
      {tasks.length > 0 && (
        <div className="agent-tasks" data-testid="agent-tasks" data-done={handed} data-total={tasks.length}>
          {list.length > 0 && <div className="agent-tasks-head">{t('Handed off')}</div>}
          <ul>
            {tasks.map((x) => {
              const state = taskState(x, run)
              const meta = taskMeta(x, run)
              return (
                <li key={x.id} className={`agent-task ${state}`} data-state={state} data-kind={x.kind} data-testid="agent-task">
                  <div className="agent-task-row">
                    <span className="agent-task-mark" role="img" aria-label={TASK_STATE[state]()}>
                      {state === 'done' ? <Icon name="check" /> : state === 'failed' ? <Icon name="close" /> : state === 'doing' ? <span className="term-dot working" /> : null}
                    </span>
                    {x.kind === 'shell' && (
                      <span className="agent-task-kind" data-tip={t('Command running in the background')}>
                        <Icon name="terminal" />
                      </span>
                    )}
                    <span className="agent-task-text" title={x.text}>
                      {x.text}
                    </span>
                    {x.type && (
                      <span className="agent-task-type" data-testid="agent-task-type" data-tip={t('Kind of subagent')}>
                        {x.type}
                      </span>
                    )}
                    {meta && <span className="agent-task-meta">{meta}</span>}
                  </div>
                  {state === 'doing' && x.note && (
                    <div className="agent-task-note" data-testid="agent-task-note" title={x.note}>
                      {x.note}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </details>
  )
}
