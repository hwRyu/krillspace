// AI가 세운 단계 목록: 에이전트의 할 일 도구가 내보내는 것을 실행(run.todos)에 옮겨, 대화에 체크 목록으로 보인다.
// - Claude Code: TodoWrite(부를 때마다 목록 전체) 또는 TaskCreate·TaskUpdate(하나씩. 번호는 도구의 답에 있다). 판에 따라 다르다.
// - Codex: app-server의 turn/plan/updated, exec의 todo_list(둘 다 목록 전체).
import type { AgentRun, AgentTodo } from '../../shared/api'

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
