// AI가 세운 단계 목록: 에이전트의 할 일 도구가 내보내는 것을 실행(run.todos)에 옮겨, 대화에 체크 목록으로 보인다.
// - Claude Code: TodoWrite(부를 때마다 목록 전체) 또는 TaskCreate·TaskUpdate(하나씩. 번호는 도구의 답에 있다). 판에 따라 다르다.
// - Codex: app-server의 turn/plan/updated, exec의 todo_list(둘 다 목록 전체).
import type { AgentRun, AgentTask, AgentTodo } from '../../shared/api'

export const MAX_TODOS = 50
export const MAX_TODO_TEXT = 300

/** 맡길 때 붙이는 안내: 여러 단계의 일이면 목록을 두게 한다 */
export const TODO_NOTE =
  'When the work takes three or more steps, keep a to-do list with your own to-do tool (TodoWrite, TaskCreate and TaskUpdate, or update_plan) and mark each item when you start and when you finish it: the app shows this list to the user while you work. Write the items in the language the user writes in, short and concrete. Do not make a list for simple questions.'

const STATES: Record<string, AgentTodo['state']> = { pending: 'todo', in_progress: 'doing', inProgress: 'doing', completed: 'done' }

function put(run: AgentRun, list: AgentTodo[]): boolean {
  // 다 끝난 뒤 목록을 비우는 에이전트가 있다: 끝난 것은 대화에 남긴다
  if (!list.length) return false
  run.todos = list.slice(0, MAX_TODOS)
  return true
}

/** 목록 전체가 온 것을 옮긴다. text: 항목의 글이 든 칸 */
export function setTodos(run: AgentRun, items: unknown, text: 'content' | 'step' | 'text'): boolean {
  if (!Array.isArray(items)) return false
  const list: AgentTodo[] = []
  for (const x of items as Record<string, unknown>[]) {
    const s = x?.[text]
    if (typeof s !== 'string' || !s.trim()) continue
    const state = typeof x.completed === 'boolean' ? (x.completed ? 'done' : 'todo') : (STATES[String(x.status)] ?? 'todo')
    list.push({ text: s.trim().slice(0, MAX_TODO_TEXT), state })
  }
  return put(run, list)
}

/** 하나씩 만들고 고치는 목록(TaskCreate·TaskUpdate)의 번호: 실행이 도는 동안만 안다 */
interface Book {
  items: (AgentTodo & { gone?: boolean })[]
  /** 도구를 부른 ID → 항목(답이 와야 번호를 안다) */
  calls: Map<string, number>
  ids: Map<string, number>
}
const books = new WeakMap<AgentRun, Book>()
const shown = (run: AgentRun, b: Book) => put(run, b.items.filter((x) => !x.gone).map(({ text, state }) => ({ text, state })))

/** Claude Code가 부른 도구가 할 일 도구면 옮긴다. 아니면 undefined(쓴 도구로 센다) */
export function claudeTodo(run: AgentRun, name: string, id: unknown, input: unknown): boolean | undefined {
  const a = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  if (name === 'TodoWrite') return setTodos(run, a.todos, 'content')
  if (name === 'TaskList' || name === 'TaskGet') return false
  if (name !== 'TaskCreate' && name !== 'TaskUpdate') return undefined
  let b = books.get(run)
  if (!b) books.set(run, (b = { items: [], calls: new Map(), ids: new Map() }))
  const text = typeof a.subject === 'string' ? a.subject.trim().slice(0, MAX_TODO_TEXT) : ''
  if (name === 'TaskCreate') {
    if (!text || b.items.length >= MAX_TODOS) return false
    if (typeof id === 'string') b.calls.set(id, b.items.length)
    b.items.push({ text, state: 'todo' })
    return shown(run, b)
  }
  // 앞 차례에서 만든 항목은 번호를 모른다: 건너뛴다
  const item = b.items[b.ids.get(String(a.taskId)) ?? -1]
  if (!item) return false
  if (text) item.text = text
  if (a.status === 'deleted') item.gone = true
  else item.state = STATES[String(a.status)] ?? item.state
  return shown(run, b)
}

/** 도구의 답: TaskCreate면 만든 항목의 번호를 적어 둔다 */
export function claudeTodoResult(run: AgentRun, id: unknown, content: unknown): void {
  const b = books.get(run)
  const at = typeof id === 'string' ? b?.calls.get(id) : undefined
  if (!b || at === undefined) return
  const s = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: { text?: unknown }) => (typeof c?.text === 'string' ? c.text : '')).join('') : ''
  const m = /Task #(\S+) created/.exec(s)
  if (m) b.ids.set(m[1], at)
}

// ---- 맡긴 일(서브에이전트·뒤에서 돌린 셸) ----
// Claude Code는 작업마다 system 이벤트를 낸다: task_started(task_id, tool_use_id, description, task_type),
// task_progress(usage.tool_uses·duration_ms, last_tool_name), task_notification(status: completed·failed·stopped).
// 이 이벤트가 없는 판을 위해 Agent·Task 도구 호출과 그 답으로도 채운다(같은 tool_use_id면 한 항목).

export const MAX_TASKS = 30
export const MAX_TASK_TEXT = 200
export const MAX_TASK_NOTE = 300

const TASK_KINDS: Record<string, AgentTask['kind']> = { local_agent: 'agent', remote_agent: 'agent', local_workflow: 'agent', named_agent: 'agent', in_process_teammate: 'agent', local_bash: 'shell' }
const TASK_ENDS: Record<string, AgentTask['state']> = { completed: 'done', failed: 'failed', stopped: 'stopped', killed: 'stopped' }

interface TaskBook {
  /** task_id → 항목의 tool_use_id(항목의 id) */
  ids: Map<string, string>
  /** 뒤에서 돌린 것(도구의 답이 와도 끝난 것이 아니다) */
  background: Set<string>
}
const taskBooks = new WeakMap<AgentRun, TaskBook>()
const bookOf = (run: AgentRun): TaskBook => {
  let b = taskBooks.get(run)
  if (!b) taskBooks.set(run, (b = { ids: new Map(), background: new Set() }))
  return b
}
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined)
const findTask = (run: AgentRun, id: string | undefined) => (id ? run.tasks?.find((x) => x.id === id) : undefined)

function addTask(run: AgentRun, t: AgentTask): boolean {
  if ((run.tasks?.length ?? 0) >= MAX_TASKS) return false
  run.tasks = [...(run.tasks ?? []), t]
  return true
}

/** 이 대화의 AI가 부른 도구가 일을 맡기는 것(Agent·Task, 뒤에서 돌리는 Bash)이면 항목을 둔다 */
export function claudeTaskCall(run: AgentRun, name: string, id: unknown, input: unknown): boolean {
  if (typeof id !== 'string' || !id || findTask(run, id)) return false
  const a = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const bg = a.run_in_background === true
  let t: AgentTask | undefined
  if (name === 'Agent' || name === 'Task') {
    t = { id: id.slice(0, 100), kind: 'agent', text: str(a.description, MAX_TASK_TEXT) || str(a.prompt, 80) || name, state: 'doing' }
    const type = str(a.subagent_type, 40)
    if (type) t.type = type
  }
  else if (name === 'Bash' && bg) t = { id: id.slice(0, 100), kind: 'shell', text: str(a.description, MAX_TASK_TEXT) || str(a.command, 80) || name, state: 'doing' }
  if (!t) return false
  if (bg) bookOf(run).background.add(t.id)
  return addTask(run, t)
}

/** 도구의 답: 그 자리에서 끝나는 일(뒤에서 돌리지 않은 서브에이전트)은 끝남으로 */
export function claudeTaskResult(run: AgentRun, id: unknown, isError: unknown): boolean {
  const t = findTask(run, typeof id === 'string' ? id : undefined)
  if (!t || t.state !== 'doing' || taskBooks.get(run)?.background.has(t.id)) return false
  t.state = isError === true ? 'failed' : 'done'
  return true
}

/** Claude Code의 작업 이벤트(system의 task_*). 반영하면 true */
export function claudeTaskEvent(run: AgentRun, e: Record<string, unknown>): boolean {
  const book = bookOf(run)
  const taskId = str(e.task_id, 100)
  const useId = str(e.tool_use_id, 100)
  const key = useId || (taskId ? book.ids.get(taskId) : undefined) || (taskId ? `task:${taskId}` : '')
  if (!key) return false
  if (taskId) book.ids.set(taskId, key)
  const usage = (e.usage && typeof e.usage === 'object' ? e.usage : {}) as Record<string, unknown>
  let t = findTask(run, key)
  if (e.subtype === 'task_started') {
    const kind = TASK_KINDS[String(e.task_type)]
    if (!kind) return false
    const text = str(e.description, MAX_TASK_TEXT) || str(e.prompt, 80)
    if (t) {
      if (text) t.text = text
      t.kind = kind
      return true
    }
    return addTask(run, { id: key, kind, text: text || (kind === 'shell' ? 'Shell' : 'Agent'), state: 'doing' })
  }
  if (!t) return false
  const tools = num(usage.tool_uses)
  const ms = num(usage.duration_ms)
  if (tools !== undefined) t.tools = tools
  if (ms !== undefined) t.ms = ms
  if (e.subtype === 'task_progress') {
    const last = str(e.last_tool_name, 60)
    if (last) t.last = last
    return true
  }
  if (e.subtype === 'task_notification') {
    t.state = TASK_ENDS[String(e.status)] ?? 'done'
    delete t.last
    delete t.note
    return true
  }
  return false
}

/** 실행이 끝남: 아직 하는 중인 일은 프로세스와 함께 끝났다(정상이면 끝남, 아니면 멈춤) */
export function closeTasks(run: AgentRun): void {
  for (const t of run.tasks ?? []) {
    if (t.state !== 'doing') continue
    t.state = run.state === 'done' ? 'done' : 'stopped'
    delete t.last
  }
  for (const t of run.tasks ?? []) delete t.note
}

/** 서브에이전트가 쓴 글: 그 일이 하는 중이면 그 줄 아래에 보일 마지막 글로. 맡긴 일이 아니면 false(진행 글로 보인다) */
export function claudeTaskNote(run: AgentRun, parent: unknown, text: string): boolean {
  const t = findTask(run, typeof parent === 'string' ? parent : undefined)
  if (!t || t.kind !== 'agent') return false
  if (t.state === 'doing') t.note = text.replace(/\s+/g, ' ').trim().slice(0, MAX_TASK_NOTE)
  return true
}

/** 아직 하는 중인 맡긴 일이 있는가 */
export const tasksPending = (run: AgentRun): boolean => !!run.tasks?.some((x) => x.state === 'doing')
