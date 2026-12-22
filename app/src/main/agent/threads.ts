// 업무 대화: AI 탭 입력 칸에서 보낸 것은 그 업무의 지금 대화에 차례로 쌓이고, 에이전트는 앞 차례의 대화를 이어 받는다.
// - 업무 하나에 대화가 여럿이다(요청마다 하나). 대화마다 따로 돌 수 있고(같은 대화의 앞 차례가 돌 때만 막는다: AGENT-0016),
//   이름을 바꾸고, 끝난 것은 완료로 접어 둔다(지우지 않음). 보지 않은 사이에 끝난 대화는 unread.
// - Claude Code는 앞 차례가 남긴 대화 ID로 이어 받는다(--resume). 앱이 앞의 말을 다시 보내지 않는다.
//   대화 ID는 그 폴더에 묶이므로(Claude Code가 폴더마다 대화를 둔다) 업무의 폴더가 바뀌면 새로 시작한다.
//   이어 받기가 실패하면(대화가 지워짐 등) 다음 말부터 새로 시작한다.
// - 대화(사용자가 쓴 말, 답, 부른 도구 이름)는 앱 데이터 폴더의 agent-threads.json에 OS 키 저장소로 잠가 둔다.
//   잠글 수 없는 기기에서는 이번 실행 동안 메모리에만 둔다. 고친 파일은 비운다(AGENT-0017).
// - 로그에는 업무 ID 앞부분, 차례 수만 남긴다.

import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { AgentKind, AgentMode, AgentModel, AgentRun, AgentThread, AgentThreadInfo, NewThreadAgent, ThreadModel, ThreadPlugins } from '../../shared/api'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import type { JsonFile } from '../core/store'
import type { Secrets } from '../mcp/allow'
import { MODEL_ID } from './models'
import { MAX_SHOW_TEXT, MAX_SHOW_TITLE, MAX_SHOWS } from './runner'
import { MAX_TASK_NOTE, MAX_TASK_TEXT, MAX_TASKS, MAX_TODO_TEXT, MAX_TODOS } from './todos'

/** 대화 하나에 두는 차례 수(넘으면 오래된 것부터 화면에서 뺀다. 에이전트는 계속 기억한다) */
export const MAX_TURNS = 100
/** 업무마다 두는 대화 수의 기본값(설정에서 바꾼다. 넘으면 완료한 것 중 오래된 것부터, 그다음 오래된 것부터 뺀다. 지우지 않기로 하면 모두 둔다) */
export const MAX_THREADS = 200
const MAX_TITLE = 80
const MAX_ASK = 20_000
const MAX_KEPT_ANSWER = 50_000
const MAX_STEPS = 50
const SAVE_DELAY_MS = 1000

export interface ThreadsFile {
  v: 1
  sealed?: string
}

interface Stored {
  id: string
  project: string
  title: string
  startedAt: number
  /** 에이전트의 대화 ID(이어 받을 때) */
  session?: string
  /** 대화 ID가 묶인 폴더(노트 폴더면 '') */
  dir: string
  runs: AgentRun[]
  /** 사용자가 이름을 정했는가(정했으면 첫 말로 덮지 않는다) */
  named?: boolean
  /** 완료로 접어 둠 */
  done?: boolean
  /** 고정함(목록 맨 위에 두고, 수가 넘쳐도 빼지 않는다) */
  pinned?: boolean
  /** 보지 않은 사이에 차례가 끝남 */
  unread?: boolean
  /** 업무가 쓰는 플러그인에서 이 대화만 더하거나 뺀 것, 대화 위에 보일 위젯 */
  plugins?: ThreadPlugins
  /** 이 대화의 모드(보통이면 없음) */
  mode?: Exclude<AgentMode, 'default'>
  /** 이 대화에서 고른 모델 */
  model?: ThreadModel
  /** 이 대화를 맡은 AI. 시작할 때 정하고 바꾸지 않는다(session은 이 AI의 것) */
  agent?: AgentKind
}

interface Data {
  threads: Stored[]
  /** 업무 ID → 지금 대화 ID */
  current: Record<string, string>
  /** 아직 시작하지 않은 새 대화에서 고른 플러그인(업무 ID → 고른 것). 그 업무에서 새 대화가 생기면 그 대화의 것이 된다 */
  pending?: Record<string, ThreadPlugins>
  /** 아직 시작하지 않은 새 대화에서 고른 모드(업무 ID → 모드, 보통이면 없음) */
  pendingMode?: Record<string, Exclude<AgentMode, 'default'>>
  /** 아직 시작하지 않은 새 대화에서 고른 AI(업무 ID → AI, 설정의 것이면 없음) */
  pendingAgent?: Record<string, AgentKind>
}

const pluginIds = z.array(z.string().regex(/^[a-z][a-z0-9]{1,30}$/)).max(64)
const modeShape = z.enum(['plan', 'bypass'])
const agentShape = z.enum(['claude', 'codex'])
// 저장하는 것(ThreadPlugins·AgentRun)에 칸을 더하면 여기도 더한다: 모르는 칸이 있으면 읽지 못하고 대화를 모두 비운다(AGENT-0017)
const pluginsShape = z.object({ add: pluginIds.optional(), remove: pluginIds.optional(), widgets: pluginIds.optional(), mcpOff: z.array(z.string().max(100)).max(64).optional() }).strict()

const errShape = z.object({ code: z.string().max(20), meaning: z.string().max(2000), user: z.string().max(2000), retryable: z.boolean(), context: z.record(z.string(), z.unknown()) }).strict()
const runShape = z
  .object({
    id: z.string().regex(/^[0-9a-f]{12}$/),
    kind: z.enum(['question', 'task']),
    title: z.string().max(200),
    state: z.enum(['running', 'done', 'failed', 'stopped']),
    startedAt: z.number().int().min(0),
    endedAt: z.number().int().min(0).optional(),
    steps: z.array(z.string().max(200)).max(MAX_STEPS),
    tools: z.number().int().min(0).optional(),
    answer: z.string().max(MAX_KEPT_ANSWER),
    session: z.string().max(100).optional(),
    error: errShape.optional(),
    project: z.string().max(200).optional(),
    channel: z.string().max(200).optional(),
    folder: z.string().max(200).optional(),
    thread: z.string().max(20).optional(),
    ask: z.string().max(MAX_ASK).optional(),
    resumed: z.boolean().optional(),
    attach: z.array(z.object({ name: z.string().max(200), link: z.string().max(500).optional() }).strict()).max(20).optional(),
    limit: z.object({ resetAt: z.number().optional(), auto: z.boolean().optional(), retried: z.boolean().optional() }).strict().optional(),
    mode: modeShape.optional(),
    agent: agentShape.optional(),
    model: z.string().max(100).optional(),
    todos: z.array(z.object({ text: z.string().max(MAX_TODO_TEXT), state: z.enum(['todo', 'doing', 'done']) }).strict()).max(MAX_TODOS).optional(),
    tasks: z
      .array(
        z
          .object({
            id: z.string().max(100),
            kind: z.enum(['agent', 'shell']),
            text: z.string().max(MAX_TASK_TEXT),
            state: z.enum(['doing', 'done', 'failed', 'stopped']),
            tools: z.number().int().min(0).optional(),
            ms: z.number().int().min(0).optional(),
            last: z.string().max(60).optional(),
            type: z.string().max(40).optional(),
            note: z.string().max(MAX_TASK_NOTE).optional(),
          })
          .strict(),
      )
      .max(MAX_TASKS)
      .optional(),
    shows: z
      .array(
        z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('file'), title: z.string().max(MAX_SHOW_TITLE), link: z.string().max(500), image: z.boolean().optional() }).strict(),
          z.object({ kind: z.literal('link'), title: z.string().max(MAX_SHOW_TITLE), link: z.string().max(500) }).strict(),
          z.object({ kind: z.literal('markdown'), title: z.string().max(MAX_SHOW_TITLE), text: z.string().max(MAX_SHOW_TEXT), cut: z.boolean().optional() }).strict(),
        ]),
      )
      .max(MAX_SHOWS)
      .optional(),
    steers: z.array(z.object({ text: z.string().max(MAX_ASK), at: z.number().int().min(0), failed: z.boolean().optional(), ack: z.enum(['waiting', 'read', 'unknown']).optional() }).strict()).max(20).optional(),
  })
  .strict()
const dataShape = z.object({
  threads: z
    .array(
      z.object({
        id: z.string().regex(/^[0-9a-f]{12}$/),
        project: z.string().regex(/^(default|[0-9a-f]{12})$/),
        title: z.string().max(200),
        startedAt: z.number().int().min(0),
        session: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).optional(),
        dir: z.string().max(4096),
        runs: z.array(runShape).max(MAX_TURNS),
        named: z.boolean().optional(),
        done: z.boolean().optional(),
        pinned: z.boolean().optional(),
        unread: z.boolean().optional(),
        plugins: pluginsShape.optional(),
        mode: modeShape.optional(),
        model: z.object({ id: z.string().regex(MODEL_ID).optional(), name: z.string().max(80).optional(), base: z.string().regex(MODEL_ID).optional(), at: z.number().int().min(0) }).strict().optional(),
        agent: agentShape.optional(),
      }),
    )
    // 오래된 대화를 지우지 않기로 하면 수에 한도가 없다
    .max(1_000_000),
  current: z.record(z.string(), z.string()),
  pending: z.record(z.string(), pluginsShape).optional(),
  pendingMode: z.record(z.string(), modeShape).optional(),
  pendingAgent: z.record(z.string(), agentShape).optional(),
})

export class AgentThreads {
  private data: Data = { threads: [], current: {} }
  private timer?: NodeJS.Timeout

  constructor(private readonly d: { file: JsonFile<ThreadsFile>; secrets: Secrets; log: ModuleLogger; now?: () => number; /** 그 업무의 대화 목록이나 상태가 바뀜 */ changed?: (project: string) => void; /** 업무마다 둘 대화 수. null이면 스스로 지우지 않는다. 없으면 MAX_THREADS */ limit?: () => number | null; /** 설정에서 고른 AI(새 대화의 기본). 둘 다 아닌 명령이면 undefined */ agent?: () => AgentKind | undefined }) {
    this.load()
  }

  /** 그 업무의 지금 대화. 화면이 보려고 읽는 것이므로 읽지 않음 표시를 지운다 */
  get(project: string): AgentThread | null {
    const t = this.currentOf(project)
    if (!t) return null
    if (t.unread) {
      t.unread = false
      this.touched(project)
    }
    return this.view(t)
  }

  /** 그 대화(지금 대화가 아니어도. 빠른 질의 창이 본다). 읽지 않음 표시를 지운다. 지금 대화는 바꾸지 않는다 */
  read(project: string, id: string): AgentThread {
    const t = this.find(project, id)
    if (t.unread) {
      t.unread = false
      this.touched(project)
    }
    return this.view(t)
  }

  /** 그 대화가 어느 업무의 것이고 이름이 무엇인가(답이 끝났을 때 알림에 쓴다) */
  where(id: string): { project: string; title: string } | undefined {
    const t = this.data.threads.find((x) => x.id === id)
    return t ? { project: t.project, title: t.title } : undefined
  }

  /** 그 차례가 돈 대화의 폴더(노트 폴더면 ''. 모르면 undefined). 답에 나온 파일 경로를 풀 때 쓴다 */
  dirOfRun(run: string): string | undefined {
    return this.data.threads.find((t) => t.runs.some((r) => r.id === run))?.dir
  }

  /** 대화들(최근 것이 앞). 업무를 주지 않으면 모든 업무의 것 */
  list(project?: string): AgentThreadInfo[] {
    return this.data.threads
      .filter((t) => (project === undefined || t.project === project) && t.runs.length > 0)
      .map((t) => ({
        id: t.id,
        project: t.project,
        title: t.title,
        startedAt: t.startedAt,
        at: lastAt(t),
        turns: t.runs.length,
        current: this.data.current[t.project] === t.id,
        running: running(t),
        unread: !!t.unread,
        done: !!t.done,
        pinned: !!t.pinned,
        ...(t.plugins ? { plugins: t.plugins } : {}),
        ...(t.agent ? { agent: t.agent } : {}),
      }))
      // 고정한 것이 앞, 그 안에서는 최근 것이 앞
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at)
  }

  /** 새 대화로(지금 대화는 목록에 남는다. 답하는 중이어도 계속 돈다) */
  fresh(project: string, opId?: string): void {
    delete this.data.current[project]
    // 새 대화는 늘 설정의 AI에서 시작한다(앞서 골라 두고 보내지 않은 것은 잊는다)
    delete this.data.pendingAgent?.[project]
    this.d.log.info('agent.thread.new', { opId, project: project.slice(0, 12) })
    this.touched(project)
  }

  /** 그 대화를 지금 대화로 */
  open(project: string, id: string): void {
    const t = this.find(project, id)
    this.data.current[project] = id
    t.unread = false
    this.touched(project)
  }

  /** 이름을 바꾼다(그 뒤로는 첫 말로 덮지 않는다) */
  rename(project: string, id: string, title: string, opId?: string): void {
    const t = this.find(project, id)
    t.title = title.trim().replace(/\s+/g, ' ').slice(0, MAX_TITLE) || t.title
    t.named = true
    this.d.log.info('agent.thread.renamed', { opId, project: project.slice(0, 12), chars: t.title.length })
    this.touched(project)
  }

  /** 완료로 접거나 다시 꺼낸다. 접으면 지금 대화에서 내려온다. 답하는 중에는 접지 못한다(AGENT-0016) */
  setDone(project: string, id: string, done: boolean, opId?: string): void {
    const t = this.find(project, id)
    if (done && running(t)) throw new AppError('AGENT-0016', { project: project.slice(0, 12) })
    t.done = done
    if (done) {
      // 접어 두는 대화는 고정에서 내린다
      delete t.pinned
      t.unread = false
      if (this.data.current[project] === id) delete this.data.current[project]
    } else this.data.current[project] = id
    this.d.log.info('agent.thread.done', { opId, project: project.slice(0, 12), done })
    this.touched(project)
  }

  /** 고정하거나 푼다. 고정한 대화는 목록 맨 위에 있고, 대화 수가 넘쳐도 빠지지 않는다. 접어 둔 대화를 고정하면 다시 꺼낸다 */
  setPinned(project: string, id: string, pinned: boolean, opId?: string): void {
    const t = this.find(project, id)
    if (pinned) {
      t.pinned = true
      delete t.done
    } else delete t.pinned
    this.d.log.info('agent.thread.pinned', { opId, project: project.slice(0, 12), pinned })
    this.touched(project)
  }

  /**
   * 이 대화가 쓰는 플러그인을 업무의 것에서 더하거나 빼고, 대화 위에 보일 위젯을 정한다.
   * id가 'new'면 아직 시작하지 않은 새 대화의 것(첫 말을 보내면 그 대화의 것이 된다)
   */
  setPlugins(project: string, id: string, plugins: ThreadPlugins, opId?: string): void {
    const clean = cleanPlugins(plugins)
    if (id === 'new') {
      this.data.pending ??= {}
      if (clean) this.data.pending[project] = clean
      else delete this.data.pending[project]
    } else {
      const t = this.find(project, id)
      if (clean) t.plugins = clean
      else delete t.plugins
    }
    this.d.log.info('agent.thread.plugins', { opId, project: project.slice(0, 12), add: clean?.add?.length ?? 0, remove: clean?.remove?.length ?? 0, widgets: clean?.widgets?.length ?? 0, mcpOff: clean?.mcpOff?.length ?? 0 })
    this.touched(project)
  }

  /** 그 대화(또는 아직 시작하지 않은 새 대화)가 업무의 것에서 더하고 뺀 플러그인 */
  pluginsOf(project: string, id?: string): ThreadPlugins | undefined {
    if (!id || id === 'new') return this.data.pending?.[project]
    return this.data.threads.find((x) => x.id === id && x.project === project)?.plugins
  }

  /** 대화의 모드를 정한다. id가 'new'면 아직 시작하지 않은 새 대화의 것(첫 말을 보내면 그 대화의 것이 된다) */
  setMode(project: string, id: string, mode: AgentMode, opId?: string): void {
    if (id === 'new') {
      this.data.pendingMode ??= {}
      if (mode === 'default') delete this.data.pendingMode[project]
      else this.data.pendingMode[project] = mode
    } else {
      const t = this.find(project, id)
      if (mode === 'default') delete t.mode
      else t.mode = mode
    }
    this.d.log.info('agent.thread.mode', { opId, project: project.slice(0, 12), mode, fresh: id === 'new' })
    this.touched(project)
  }

  /** 그 대화(또는 아직 시작하지 않은 새 대화)의 모드 */
  modeOf(project: string, id?: string): AgentMode {
    if (!id || id === 'new') return this.data.pendingMode?.[project] ?? 'default'
    return this.data.threads.find((x) => x.id === id && x.project === project)?.mode ?? 'default'
  }

  /** 그 대화의 모델을 바꾼다(없으면 기본으로). 다음에 보내는 말부터 쓴다 */
  setModel(project: string, id: string, model?: AgentModel, opId?: string, base?: string): void {
    const t = this.find(project, id)
    t.model = { ...(model ? { id: model.id, name: model.name.slice(0, 80) } : base ? { base } : {}), at: this.now() }
    this.d.log.info('agent.thread.model', { opId, project: project.slice(0, 12), model: model?.id ?? 'default' })
    this.touched(project)
  }

  /** 그 대화에서 고른 모델(고른 적이 없으면 undefined) */
  modelOf(id: string): ThreadModel | undefined {
    return this.data.threads.find((x) => x.id === id)?.model
  }

  /** 그 대화를 맡은 AI */
  agentOf(project: string, id: string): AgentKind | undefined {
    return this.find(project, id).agent
  }

  /** 새 대화를 맡을 AI를 고른다(설정의 것과 같으면 고르지 않은 것). 시작한 대화의 것은 바꾸지 못한다 */
  setNewAgent(project: string, agent: AgentKind, opId?: string): void {
    this.data.pendingAgent ??= {}
    if (agent === this.d.agent?.()) delete this.data.pendingAgent[project]
    else this.data.pendingAgent[project] = agent
    this.d.log.info('agent.thread.agent', { opId, project: project.slice(0, 12), agent })
    this.touched(project)
  }

  /** 설정의 AI를 바꿨다: 아직 시작하지 않은 새 대화들도 설정의 것으로 되돌린다 */
  resetNewAgent(): void {
    if (!this.data.pendingAgent) return
    delete this.data.pendingAgent
    this.schedule()
  }

  /** 새 대화를 맡을 AI: 고른 것, 없으면 설정의 것 */
  newAgent(project: string): NewThreadAgent {
    const base = this.d.agent?.() ?? null
    return { agent: this.data.pendingAgent?.[project] ?? base, base }
  }

  /** 그 실행이 도는 대화의 ID */
  threadOfRun(run: string): string | undefined {
    return this.data.threads.find((t) => t.runs.some((r) => r.id === run))?.id
  }

  /** 대화를 지운다(도는 차례가 있으면 못 지운다) */
  remove(project: string, id: string, opId?: string): void {
    const t = this.data.threads.find((x) => x.id === id && x.project === project)
    if (!t) return
    if (running(t)) throw new AppError('AGENT-0016', { project: project.slice(0, 12) })
    this.data.threads = this.data.threads.filter((x) => x !== t)
    if (this.data.current[project] === id) delete this.data.current[project]
    this.d.log.info('agent.thread.removed', { opId, project: project.slice(0, 12), turns: t.runs.length })
    this.touched(project)
  }

  /**
   * 다음 차례를 시작할 준비: 지금 대화(없으면 새로)와 이어 받을 대화 ID.
   * dir은 에이전트가 일할 폴더(노트 폴더면 ''). 그 대화의 앞 차례가 아직 돌면 AGENT-0016(다른 대화는 함께 돌 수 있다).
   * agent: 그 대화를 맡은 AI. 새 대화면 o.agent, 없으면 미리 고른 것, 없으면 설정의 것으로 정하고, 있는 대화의 것은 바꾸지 않는다.
   * o.mode: 새 대화의 모드(폰에서 고른 것). 있는 대화의 것은 바꾸지 않는다.
   * o.fresh: 차례마다 새로 시작하는 실행(예약). 앞 대화를 이어 받지 않으므로 설정의 AI를 따라간다.
   * target: 'new'면 지금 대화를 바꾸지 않고 새 대화를 만들고, 대화 ID면 그 대화에 잇는다(빠른 질의 창. 앱 창이 보던 대화는 그대로다)
   */
  begin(project: string, dir: string, ask: string, target?: string, o: { agent?: AgentKind; mode?: AgentMode; fresh?: boolean } = {}): { thread: string; resume?: string; agent?: AgentKind } {
    const base = this.d.agent?.()
    let t = target === undefined ? this.currentOf(project) : target === 'new' ? undefined : this.find(project, target)
    if (t && running(t)) throw new AppError('AGENT-0016', { project: project.slice(0, 12) })
    if (!t) {
      t = { id: randomBytes(6).toString('hex'), project, title: firstLine(ask), startedAt: this.now(), dir, runs: [] }
      // 새 대화에서 미리 고른 플러그인(빠른 질의 창의 새 대화는 앱 창의 것을 가져가지 않는다)
      const pre = target === undefined ? this.data.pending?.[project] : undefined
      if (pre) {
        t.plugins = pre
        delete this.data.pending![project]
      }
      const mode = o.mode ?? (target === undefined ? this.data.pendingMode?.[project] : undefined)
      if (mode && mode !== 'default') t.mode = mode
      if (target === undefined) delete this.data.pendingMode?.[project]
      t.agent = o.agent ?? (target === undefined ? this.data.pendingAgent?.[project] : undefined) ?? base
      if (target === undefined) delete this.data.pendingAgent?.[project]
      this.data.threads.push(t)
      if (target === undefined) this.data.current[project] = t.id
      this.trim(project, t)
    }
    // 앞 대화의 기억은 그 AI만 갖고 있다: AI가 바뀌는 때(예약)에는 대화 ID를 버린다. 예전 대화는 지금 설정의 AI로 정한다
    if (o.fresh && t.agent && t.agent !== base) ((t.session = undefined), (t.agent = base), (t.model = undefined))
    else t.agent ??= base
    if (!t.runs.length && !t.named) t.title = firstLine(ask)
    // 접어 둔 대화에 다시 말하면 꺼낸다
    t.done = false
    // 폴더가 바뀌면 그 대화 ID로는 이어 받지 못한다
    if (t.dir !== dir) ((t.session = undefined), (t.dir = dir))
    return { thread: t.id, ...(t.session ? { resume: t.session } : {}), ...(t.agent ? { agent: t.agent } : {}) }
  }

  /**
   * 대화에 남은 차례의 "한도가 풀리면 자동으로 이어 하기"를 끈다. 앱이 더 들고 있지 않은 차례(앱을 다시 켰거나 오래됨)를 끌 때.
   * 그런 차례가 없으면 undefined
   */
  stopAutoRetry(runId: string): AgentRun | undefined {
    for (const t of this.data.threads) {
      const r = t.runs.find((x) => x.id === runId)
      if (!r?.limit) continue
      if (r.limit.auto) {
        delete r.limit.auto
        this.touched(t.project)
      }
      return { ...r, steps: [...r.steps] }
    }
    return undefined
  }

  /** 실행이 바뀔 때마다(시작, 진행, 끝). 대화의 차례가 아니면 무시한다 */
  record(run: AgentRun): void {
    if (!run.thread) return
    const t = this.data.threads.find((x) => x.id === run.thread)
    if (!t) return
    // 진행 글과 기다림은 도는 동안에만(저장하지 않는다)
    const { progress: _p, waiting: _w, ...rest } = run
    const kept: AgentRun = {
      ...rest,
      steps: run.steps.slice(-MAX_STEPS),
      answer: run.answer.slice(0, MAX_KEPT_ANSWER),
      ...(run.ask ? { ask: run.ask.slice(0, MAX_ASK) } : {}),
    }
    const i = t.runs.findIndex((x) => x.id === run.id)
    const was = i >= 0 ? t.runs[i].state : undefined
    if (i >= 0) t.runs[i] = kept
    else t.runs.push(kept)
    if (t.runs.length > MAX_TURNS) t.runs.splice(0, t.runs.length - MAX_TURNS)
    if (run.session) t.session = run.session
    // 이어 받으려다 대화 ID 없이 실패: 그 ID로는 더 이어 받지 못하므로 다음 말부터 새로 시작한다
    else if (run.state === 'failed' && run.resumed) t.session = undefined
    // 목록에 보이는 것(차례 수, 도는 중, 끝남)이 바뀔 때만 알린다(진행 중의 글은 agent.changed로 간다)
    if (was === run.state) return
    if (run.state !== 'running') t.unread = true
    this.touched(t.project)
  }

  /** 앱을 끌 때 남은 것을 쓴다 */
  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.d.secrets.available()) return
    const has = this.data.threads.length > 0
    this.d.file.write(has ? { v: 1, sealed: this.d.secrets.encrypt(JSON.stringify(this.data)) } : { v: 1 })
  }

  private now(): number {
    return (this.d.now ?? Date.now)()
  }

  private find(project: string, id: string): Stored {
    const t = this.data.threads.find((x) => x.id === id && x.project === project)
    if (!t) throw new AppError('AGENT-0004', { run: id.slice(0, 16) })
    return t
  }

  private touched(project: string): void {
    this.schedule()
    this.d.changed?.(project)
  }

  private currentOf(project: string): Stored | undefined {
    const id = this.data.current[project]
    return id ? this.data.threads.find((x) => x.id === id) : undefined
  }

  private view(t: Stored): AgentThread {
    return { id: t.id, project: t.project, title: t.title, startedAt: t.startedAt, runs: t.runs.map((r) => ({ ...r, steps: [...r.steps] })), remembers: !!t.session, done: !!t.done, pinned: !!t.pinned, ...(t.plugins ? { plugins: t.plugins } : {}), ...(t.mode ? { mode: t.mode } : {}), ...(t.model ? { model: t.model } : {}), ...(t.agent ? { agent: t.agent } : {}) }
  }

  /** 업무마다 정한 수까지(설정. 지우지 않기로 했으면 그대로 둔다). 완료한 것 중 오래된 것부터, 그다음 오래된 것부터 뺀다(도는 것, 지금 대화, 방금 만든 것, 고정한 것은 남긴다) */
  private trim(project: string, made: Stored): void {
    const limit = this.d.limit ? this.d.limit() : MAX_THREADS
    if (limit === null) return
    const mine = this.data.threads.filter((t) => t.project === project)
    let over = mine.length - Math.max(1, limit)
    if (over <= 0) return
    const cur = this.data.current[project]
    const old = mine.filter((t) => t.id !== cur && t !== made && !running(t) && !t.pinned).sort((a, b) => Number(!!b.done) - Number(!!a.done) || lastAt(a) - lastAt(b))
    const drop = new Set<Stored>()
    for (const t of old) {
      if (over-- <= 0) break
      drop.add(t)
    }
    this.data.threads = this.data.threads.filter((t) => !drop.has(t))
    this.d.log.info('agent.threads.pruned', { project: project.slice(0, 12), count: drop.size, limit })
  }

  private schedule(): void {
    if (this.timer) return
    this.timer = setTimeout(() => this.flush(), SAVE_DELAY_MS)
    this.timer.unref?.()
  }

  private load(): void {
    const f = this.d.file.read()
    if (!f.sealed) return
    let raw: unknown
    try {
      raw = JSON.parse(this.d.secrets.decrypt(f.sealed))
    } catch (e) {
      return this.invalid('decrypt', e)
    }
    const parsed = dataShape.safeParse(raw)
    if (!parsed.success) return this.invalid('shape')
    const data = parsed.data as Data
    // 앱이 꺼질 때 돌던 차례는 멈춘 것으로 본다. 한도가 풀리면 자동으로 이어 하기는 앱이 켜져 있는 동안의 예약이라 다시 켜면 꺼진 것으로 본다
    for (const t of data.threads)
      for (const r of t.runs) {
        if (r.state === 'running') ((r.state = 'stopped'), (r.endedAt = r.endedAt ?? r.startedAt))
        if (r.limit?.auto) delete r.limit.auto
      }
    this.data = data
  }

  private invalid(reason: 'decrypt' | 'shape', cause?: unknown): void {
    this.d.log.warn('agent.threads.invalid', { code: 'AGENT-0017', reason, cause: cause === undefined ? undefined : describeCause(cause) })
    this.d.file.write({ v: 1 })
  }
}

const firstLine = (s: string): string => s.trim().split('\n')[0].slice(0, MAX_TITLE) || '…'
const running = (t: Stored): boolean => t.runs.some((r) => r.state === 'running')
const lastAt = (t: Stored): number => t.runs.at(-1)?.startedAt ?? t.startedAt

/** 빈 목록은 빼고, 겹친 ID는 하나로. 아무것도 없으면 undefined */
function cleanPlugins(p: ThreadPlugins): ThreadPlugins | undefined {
  const out: ThreadPlugins = {}
  for (const k of ['add', 'remove', 'widgets', 'mcpOff'] as const) {
    const v = [...new Set(p[k] ?? [])].slice(0, 64)
    if (v.length) out[k] = v
  }
  return Object.keys(out).length ? out : undefined
}
