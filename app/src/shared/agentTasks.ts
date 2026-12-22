// 맡긴 일(AgentRun.tasks)을 보일 때 쓰는 것: 앱 화면(TodoList.tsx)과 폰(mobile/Work.tsx)이 같이 쓴다
import type { AgentRun, AgentTask } from './api'
import { t } from './i18n'

/** 보일 상태: 차례가 끝났는데 하는 중으로 남은 일은 멈춤으로 */
export const taskState = (x: AgentTask, run: AgentRun): AgentTask['state'] => (x.state === 'doing' && run.state !== 'running' ? 'stopped' : x.state)

/** 걸린 시간: 1분 아래면 초, 그 위면 분과 초 */
export function taskTime(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  return s < 60 ? t('{n}s', { n: s }) : t('{m}m {s}s', { m: Math.floor(s / 60), s: s % 60 })
}

/** 줄 끝의 흐린 글: 하는 중이면 마지막 도구와 쓴 도구 수, 끝났으면 쓴 도구 수와 걸린 시간 */
export function taskMeta(x: AgentTask, run: AgentRun): string {
  const parts: string[] = []
  if (taskState(x, run) === 'doing' && x.last) parts.push(x.last)
  if (x.tools) parts.push(t('{n} tools', { n: x.tools }))
  if (taskState(x, run) !== 'doing' && x.ms) parts.push(taskTime(x.ms))
  return parts.join(' · ')
}

/** 끝난(하는 중이 아닌) 일의 수 */
export const tasksDone = (run: AgentRun): number => (run.tasks ?? []).filter((x) => taskState(x, run) !== 'doing').length

/** 상태의 이름(화면 읽기 프로그램용) */
export const TASK_STATE: Record<AgentTask['state'], () => string> = {
  doing: () => t('In progress'),
  done: () => t('Finished'),
  failed: () => t('Failed'),
  stopped: () => t('Stopped'),
}
