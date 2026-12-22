// 뒤에서 도는 에이전트: 작업 탭의 질문·맡긴 일을 터미널 탭 없이 돌리고, 진행(부른 도구)과 답을 화면에 보낸다.
// - 에이전트는 사용자가 설정한 명령(기본 claude)이고, 앱은 모델을 직접 부르지 않는다.
// - Claude Code면 한 번 묻고 답하는 방식(-p)으로 띄우되 입력도 stream-json으로 열어 둔다: 맡길 글을 첫 줄로 주고,
//   도는 중에 사용자가 보낸 말(끼어들기)을 다음 줄로 준다(Claude Code는 다음 쉬는 지점에서 읽어 그 차례에 반영한다). 답(result)이 오면 입력을 닫는다.
// - Codex CLI면 codex app-server(JSON-RPC, 줄마다 JSON)로 띄워 thread/start·turn/start로 맡기고, 끼어들기는 turn/steer로 보낸다.
//   샌드박스·승인·앱의 MCP 서버는 -c로 주고 토큰은 환경 변수로 준다(명령줄에 싣지 않음). app-server가 뜨지 않으면(옛 판) codex exec --json으로 다시 띄운다(끼어들기 없음).
//   지시문은 맡길 글 앞에 붙인다. 업무에 추가한 MCP 서버·스킬·서브에이전트·명령·훅은 JSON-RPC로 이 대화에만 넣는다(codexown.ts. exec로 물러나면 넣지 못한다).
//   그 밖의 프로그램은 맡길 글을 마지막 인자로 주고 표준 출력을 그대로 답으로 본다.
// - 앱의 도구는 이 실행에만 주는 MCP 토큰으로 연다(끝나면 무효). 쓰기 도구는 터미널에서와 같이 앱의 승인 창을 거친다.
// - 로그에는 실행 ID, 종류, 걸린 시간, 도구 수, 코드만 남긴다(맡긴 글, 답, 에이전트의 출력은 남기지 않음).

import { randomBytes } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agentKindOf, isClaude, isCodex } from '../../shared/agentKind'
import type { AgentKind, AgentMode, AgentRun, AgentShow, AgentSteer, AiAccess } from '../../shared/api'
import { AppError } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'
import { PERMISSION_TOOL } from '../mcp/server'
import { codexHookConfig, codexOwn, type CodexOwn } from './codexown'
import { claudeTaskCall, claudeTaskEvent, claudeTaskNote, claudeTaskResult, claudeTodo, claudeTodoResult, closeTasks, setTodos, tasksPending, TODO_NOTE } from './todos'

/**
 * 언제 멈추는가(설정 > AI의 "긴 작업", limit이 없으면 이것).
 * idle: 아무 진행(출력)이 min분 없으면 멈춘다. 진행하는 동안은 오래 걸려도 둔다(승인 창은 2분 안에 닫히므로 승인을 기다리는 동안은 넘지 않는다).
 * total: 진행과 상관없이 모두 min분이 지나면 멈춘다. off: 멈추지 않는다(사용자가 멈춘다)
 */
export const DEFAULT_LIMIT: AgentLimit = { mode: 'idle', min: 20 }
export type AgentLimit = { mode: 'idle' | 'total' | 'off'; min: number }
/** 멈출 때가 되었는지 보는 간격 */
const LIMIT_CHECK_MS = 30_000
/** 기억해 두는 지난 실행 수(메모리에만. 앱을 다시 켜면 사라짐) */
export const KEEP_RUNS = 20
const MAX_ANSWER = 200_000
const MAX_STEPS = 200
/** 일하는 도중의 진행 글(마지막 것 하나) */
const MAX_PROGRESS = 2_000
/** 차례 사이의 구분(답을 이어 붙일 때) */
const ANSWER_SEP = '\n\n---\n\n'
/** Claude Code가 뒤에서 끝난 작업의 알림에 "따로 답할 것 없음"으로 내는 답: 앞의 답에 붙이지 않는다 */
const NO_REPLY = /^\(?no response requested\.?\)?$/i
/** 뒤에서 도는 작업(run_in_background인 셸·서브에이전트)을 시킨 실행. 시킨 적이 있으면 답이 와도 프로세스가 끝날 때까지 기다린다 */
const background = new WeakSet<AgentRun>()

/** 부른 도구 하나: 수는 끝까지 세고 이름은 MAX_STEPS개까지 둔다. 이름을 더했으면 true */
function addStep(run: AgentRun, name: string): boolean {
  run.tools = (run.tools ?? run.steps.length) + 1
  if (run.steps.length >= MAX_STEPS) return true
  run.steps.push(name)
  return true
}
/** 한 차례에 남기는 보여 준 것의 수와, 그 글의 길이(대화 기록에 저장되므로 앞부분만) */
export const MAX_SHOWS = 48
export const MAX_SHOW_TITLE = 200
export const MAX_SHOW_TEXT = 50_000
const MAX_LINE = 4 * 1024 * 1024
/** 한 차례에 끼어들 수 있는 말의 수와 길이 */
export const MAX_STEERS = 20
export const MAX_STEER = 20_000
/** Codex app-server가 차례를 끝낸 뒤 스스로 닫히기를 기다리는 시간(넘으면 앱이 닫는다) */
const CODEX_CLOSE_MS = 1500
/** 앱 도구 이름의 앞머리(.mcp.json의 서버 이름이 krillspace) */
const APP_TOOLS = 'mcp__krillspace__'

export interface SpawnedAgent {
  stdout: NodeJS.ReadableStream
  stderr: NodeJS.ReadableStream
  stdin: NodeJS.WritableStream
  on(ev: 'close', fn: (code: number | null) => void): void
  on(ev: 'error', fn: (e: Error) => void): void
  kill(): void
}

export interface AgentLaunch {
  /** 설정의 에이전트 명령을 낱말로 나눈 것(셸 특수 글자는 설정에서 이미 막음) */
  words: string[]
  args: string[]
  /** 표준 입력으로 줄 글(없으면 바로 닫음) */
  input?: string
  env: Record<string, string>
  cwd: string
}

/** 실행 하나의 조건(업무와 채널 잇기에서 정한 것) */
export interface RunOptions {
  /** 맡을 AI(대화가 정한 것). 없으면 설정의 에이전트 명령 */
  agent?: AgentKind
  /** 일할 폴더. 없으면 노트 폴더 */
  cwd?: string
  /** 에이전트에 넘길 모델 이름(업무 설정의 것. 설정의 AI로 도는 실행에만 쓴다) */
  model?: string
  /** 이 대화에서 고른 모델(그 대화의 AI에 맞춘 것이라 업무의 것보다 앞선다) */
  threadModel?: string
  /** 대화의 모델을 기본으로 되돌린 뒤: 업무에도 모델이 없으면 이것을 쓴다 */
  baseModel?: string
  /** 미리 허락할 도구 범위. 없으면 앱 도구만 */
  access?: AiAccess
  /** 업무 대화의 모드(없으면 보통) */
  mode?: AgentMode
  /** 덧붙일 시스템 지침(지시문들). Claude Code에는 파일로, 다른 프로그램에는 맡길 글 앞에 붙인다 */
  system?: string
  /** 이 실행의 업무 ID(MCP 도구 권한을 이 업무로 본다) */
  projectId?: string
  /** 작업 탭에 보일 것: 업무 이름(기본이 아니면) */
  project?: string
  channel?: string
  folder?: string
  /** 업무 대화의 차례면 그 대화 ID와 사용자가 쓴 말 */
  thread?: string
  ask?: string
  /** 이어 받을 에이전트의 대화 ID(Claude Code의 session_id) */
  resume?: string
  /** 미리 허락할 다른 MCP 서버의 이름(작업 폴더의 .mcp.json과 사용자의 Claude Code 설정에 있는 것) */
  mcpServers?: string[]
  /** 앱의 MCP 서버만 연결한다(업무에서 작업 폴더의 MCP 서버를 껐다) */
  strictMcp?: boolean
  /** 업무가 앱에 보관하는 MCP 서버(이름 → 설정). 이 실행의 연결 설정에 합쳐 넣고 미리 허락한다(strictMcp여도 들어간다) */
  ownMcp?: Record<string, unknown>
  /** 업무가 앱에 보관하는 스킬·서브에이전트·명령·훅이 든 폴더(Claude Code 플러그인 모양). --plugin-dir로 넣고, Codex에는 codexown.ts가 바꿔 넣는다 */
  pluginDirs?: string[]
  /** 에이전트가 읽을 수 있게 더하는 폴더(맡길 때 붙인 파일이 든 곳) */
  addDirs?: string[]
  /** 붙인 그림의 경로(addDirs 안). Codex에는 그림으로 직접 넘긴다 */
  images?: string[]
  /** 작업 탭에 보일 것: 붙인 파일과 자료의 이름 */
  attach?: { name: string; link?: string }[]
  /** DB 화면 옆 AI 칸의 실행: 쓸 수 있는 데이터 소스 하나. 앱의 MCP 서버가 db 도구만 주고 이 소스만 쓰게 한다 */
  dbSource?: string
}

/**
 * 계획만 모드에서 맡길 글 끝에 붙이는 말. Claude Code의 plan 모드는 계획을 ExitPlanMode 도구로 내려 하는데,
 * 뒤에서 도는 실행에서는 그 계획이 답에 남지 않으므로 답으로 쓰게 한다(그래도 부르면 앱이 거절하며 같은 말을 한다: mcp/server.ts).
 * Codex에는 계획 모드가 없어 이 말과 읽기만 되는 샌드박스로 대신한다
 */
export const PLAN_NOTE =
  'Plan mode: do not change anything yet. No file edits, no commands that change things, no app actions that write. Look around with read-only tools as much as you need, then write your plan in full as your answer and stop. Do not call ExitPlanMode. The user reviews the plan and will tell you to go ahead.'

/** 허락 범위마다 미리 허락하는 Claude Code 도구(앱 도구는 늘). 그 폴더의 .claude 설정이 허락한 것도 쓴다. 작업 폴더의 MCP 서버는 claudeArgs가 더한다 */
export const ACCESS_TOOLS: Record<AiAccess, string[]> = {
  app: ['mcp__krillspace'],
  read: ['mcp__krillspace', 'Read', 'Glob', 'Grep'],
  edit: ['mcp__krillspace', 'Read', 'Glob', 'Grep', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'],
  full: ['mcp__krillspace', 'Read', 'Glob', 'Grep', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash'],
}

export interface AgentRunnerDeps {
  /** 지금 설정의 에이전트 명령 */
  command(agent?: AgentKind): string
  spawn(l: AgentLaunch): SpawnedAgent
  /** 에이전트가 앱 도구를 쓰도록 이 실행에 토큰을 준다. 주소가 없으면(서버가 꺼짐) undefined */
  mcp(run: string): { url: string; token: string } | undefined
  revoke(run: string): void
  /** 셸에 줄 환경 변수(앱 자신의 설정은 뺀 것) */
  env(): Record<string, string>
  /** 에이전트가 일하는 폴더(터미널과 같은 노트 폴더) */
  cwd(): string
  /** 실행마다의 연결 설정 파일을 둘 폴더(앱 데이터 폴더 안) */
  tmpDir: string
  log: ModuleLogger
  changed(run: AgentRun): void
  /** 언제 멈추는가(설정 > AI). 없으면 DEFAULT_LIMIT */
  limit?(): AgentLimit
  now?: () => number
}

/**
 * Codex에 늘 붙이는 안내. Codex에는 스스로 가진 브라우저 도구(cua_repl 등)가 있어, 말해 주지 않으면 그쪽을 고른다.
 * 앱의 도구라야 사용자가 보는 앱 브라우저에서 사이트마다 승인을 받고 움직인다
 * 그림과 파일을 보여 줄 때도 말해 주지 않으면 경로만 적는다
 */
export const CODEX_APP_NOTE =
  'To open, read or operate a website, use the krillspace tools web_view and web_act: they work in the Krillspace app browser the user can see and ask the user for each site. To give the user a picture of a page, use web_shot. If they are not in your tool list, look them up first. Do not use any other browser or computer control tool (such as cua_repl) unless the user names it.' +
  ' To show the user pictures or files, call the krillspace tool ui_show (several at once with files): pictures open right under your answer. Image links or paths written in the answer are not drawn. Save pictures you make as files in the work folder, then show them this way.'

/** Codex에 앱 MCP 토큰을 줄 환경 변수 이름 */
export const CODEX_TOKEN_ENV = 'KRILLSPACE_MCP_TOKEN'

/** 허락 범위 → Codex의 샌드박스. 앱 도구의 쓰기는 앱이 따로 승인을 묻는다 */
export const CODEX_SANDBOX: Record<AiAccess, string> = { app: 'read-only', read: 'read-only', edit: 'workspace-write', full: 'danger-full-access' }

/** Codex는 도구의 답을 60초만 기다린다(설정하지 않으면). 앱의 승인 창은 2분을 기다리므로 넉넉히 둔다 */
const CODEX_TOOL_WAIT = 'mcp_servers.krillspace.tool_timeout_sec=600'
/** 앱의 MCP 서버가 이 기기의 주소인가 */
const LOCAL_MCP = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/[\w/.-]*$/

/** 단계 목록 도구(update_plan): 새 Codex는 기본으로 꺼 두어서 이 실행에만 켠다(사용자의 config.toml은 그대로 둔다) */
const CODEX_PLAN_TOOL = ['-c', 'tools.update_plan.enabled=true']

/** Codex CLI(codex exec)에 줄 인자. 맡길 글은 표준 입력(-)으로 준다 */
export function codexArgs(o: { access?: AiAccess; model?: string; mcpUrl?: string; resume?: string; addDirs?: string[]; images?: string[]; mode?: AgentMode } = {}): string[] {
  // 묻지 않고: 승인과 샌드박스를 모두 끈다. 계획만: 읽기만 되는 샌드박스(계획하라는 말은 맡길 글에 붙인다). 보통: 업무의 허락 범위
  const guard = o.mode === 'bypass' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--sandbox', o.mode === 'plan' ? 'read-only' : CODEX_SANDBOX[o.access ?? 'app'], '-c', 'approval_policy="never"']
  const args = ['exec', '--json', '--skip-git-repo-check', ...guard, ...(o.mode === 'plan' ? [] : CODEX_PLAN_TOOL)]
  // 앱의 MCP 서버. 주소는 이 기기의 127.0.0.1이라 따옴표 밖 글자가 없다. 토큰은 환경 변수로
  if (o.mcpUrl && LOCAL_MCP.test(o.mcpUrl)) {
    args.push('-c', `mcp_servers.krillspace.url="${o.mcpUrl}"`, '-c', `mcp_servers.krillspace.bearer_token_env_var="${CODEX_TOKEN_ENV}"`, '-c', CODEX_TOOL_WAIT)
  }
  if (o.model && /^[\w.:-]{1,80}$/.test(o.model)) args.push('--model', o.model)
  for (const dir of o.addDirs ?? []) args.push('--add-dir', dir)
  if (o.resume && /^[A-Za-z0-9-]{1,100}$/.test(o.resume)) args.push('resume', o.resume)
  // 쉼표는 여러 그림을 가르는 글자라, 경로에 쉼표가 있는 그림은 글에 적힌 경로로만 준다
  for (const p of o.images ?? []) if (!p.includes(',')) args.push(`--image=${p}`)
  args.push('-')
  return args
}

/**
 * Codex app-server를 띄울 인자. 샌드박스·승인·앱 MCP 서버는 -c로(app-server 앞에), 모델·폴더·맡길 글은 JSON-RPC로 준다.
 * 묻지 않고: 승인을 묻지 않고 샌드박스 없이. 계획만: 읽기만. 보통: 업무의 허락 범위. 승인은 늘 묻지 않는다(앱 도구의 쓰기는 앱이 따로 묻는다)
 */
export function codexServerArgs(o: { access?: AiAccess; mcpUrl?: string; addDirs?: string[]; mode?: AgentMode; hookDir?: string } = {}): string[] {
  const sandbox = o.mode === 'bypass' ? 'danger-full-access' : o.mode === 'plan' ? 'read-only' : CODEX_SANDBOX[o.access ?? 'app']
  const args = ['-c', `sandbox_mode="${sandbox}"`, '-c', 'approval_policy="never"', ...(o.mode === 'plan' ? [] : CODEX_PLAN_TOOL)]
  if (o.mcpUrl && LOCAL_MCP.test(o.mcpUrl)) {
    // 앱의 도구는 Codex가 묻지 않게 한다: 쓰기는 앱이 승인 창으로 묻는다(Codex가 물으면 approval_policy never라 모두 거절됨)
    args.push('-c', `mcp_servers.krillspace.url="${o.mcpUrl}"`, '-c', `mcp_servers.krillspace.bearer_token_env_var="${CODEX_TOKEN_ENV}"`, '-c', CODEX_TOOL_WAIT, '-c', 'mcp_servers.krillspace.default_tools_approval_mode="approve"')
  }
  // 붙인 파일이 든 폴더(앱이 만든 경로): 쓰기 샌드박스면 그 폴더도 쓸 수 있게(읽기는 어디든 된다). TOML의 작은따옴표 글은 \를 풀지 않는다
  const dirs = (o.addDirs ?? []).filter((d) => !/['\n\r]/.test(d))
  if (sandbox === 'workspace-write' && dirs.length) args.push('-c', `sandbox_workspace_write.writable_roots=[${dirs.map((d) => `'${d}'`).join(',')}]`)
  // 업무의 훅을 둔 이 실행의 임시 폴더: 믿는 폴더로 주어야 Codex가 훅의 지문을 알려 준다(codexown.ts)
  if (o.hookDir && !/['\n\r]/.test(o.hookDir)) args.push('-c', `projects={'${o.hookDir}'={trust_level="trusted"}}`)
  args.push('app-server')
  return args
}

/**
 * Codex app-server가 보내는 알림 하나를 실행에 반영한다. changed: 화면에 알릴 것이 있음, turn: 지금 차례의 ID, end: 차례가 끝남.
 * thread는 이 실행의 대화 ID: 서브에이전트도 제 대화 ID로 같은 알림을 보내므로, 그것은 부른 도구만 세고 답과 끝은 보지 않는다
 */
export function applyCodexEvent(run: AgentRun, msg: { method?: unknown; params?: unknown }, thread?: string): { changed: boolean; turn?: string; end?: boolean } {
  const p = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>
  const from = typeof p.threadId === 'string' ? p.threadId : msg.method === 'thread/started' ? (p.thread as { id?: unknown } | undefined)?.id : undefined
  if (thread && typeof from === 'string' && from !== thread && msg.method !== 'item/started') return { changed: false }
  const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined)
  const idOf = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : undefined)
  switch (msg.method) {
    case 'thread/started': {
      const id = idOf(obj(p.thread)?.id)
      if (id) run.session = id
      return { changed: false }
    }
    case 'turn/started':
      return { changed: false, turn: idOf(obj(p.turn)?.id) }
    case 'item/started': {
      const it = obj(p.item)
      if (!it) return { changed: false }
      if (it.type === 'mcpToolCall') {
        const tool = typeof it.tool === 'string' ? it.tool : 'mcp'
        return { changed: addStep(run, it.server === 'krillspace' ? tool : `${typeof it.server === 'string' ? it.server : 'mcp'}__${tool}`.slice(0, 80)) }
      }
      const step = it.type === 'commandExecution' ? 'Bash' : it.type === 'fileChange' ? 'Edit' : it.type === 'webSearch' ? 'WebSearch' : it.type === 'subAgentActivity' && it.kind === 'started' ? 'Agent' : undefined
      return { changed: step ? addStep(run, step) : false }
    }
    // 단계 목록(update_plan)
    case 'turn/plan/updated':
      return { changed: setTodos(run, p.plan, 'step') }
    case 'item/completed': {
      const it = obj(p.item)
      if (it?.type !== 'agentMessage' || typeof it.text !== 'string' || !it.text.trim()) return { changed: false }
      run.answer = it.text.slice(0, MAX_ANSWER)
      return { changed: true }
    }
    case 'error': {
      // 다시 시도하는 오류는 차례가 이어진다. 끝나는 오류는 turn/completed가 따라온다
      const text = typeof obj(p.error)?.message === 'string' ? (obj(p.error)!.message as string) : ''
      if (p.willRetry !== true && text && !run.answer) run.answer = text.slice(0, MAX_ANSWER)
      return { changed: false }
    }
    case 'turn/completed': {
      const turn = obj(p.turn)
      const status = turn?.status
      if (status === 'completed') run.state = 'done'
      else if (status === 'interrupted') run.state = 'stopped'
      else {
        const err = obj(turn?.error)
        const text = typeof err?.message === 'string' ? err.message : run.answer
        if (text && !run.answer) run.answer = text.slice(0, MAX_ANSWER)
        run.state = 'failed'
        const limit = limitHit(text)
        if (limit) run.limit = limit
        run.error = new AppError(failCode(text, limit), { sub: 'turn.failed' }).serialize()
      }
      return { changed: true, end: true, turn: idOf(turn?.id) }
    }
  }
  return { changed: false }
}

/** codex exec --json 한 줄을 실행에 반영한다. 반영하면 true */
export function applyCodexLine(run: AgentRun, line: string): boolean {
  let ev: unknown
  try {
    ev = JSON.parse(line)
  } catch {
    return false
  }
  if (!ev || typeof ev !== 'object') return false
  const e = ev as { type?: unknown; thread_id?: unknown; item?: Record<string, unknown>; error?: unknown; message?: unknown }
  if (e.type === 'thread.started' && typeof e.thread_id === 'string' && /^[A-Za-z0-9-]{1,100}$/.test(e.thread_id)) {
    run.session = e.thread_id
    return false
  }
  if (e.item?.type === 'todo_list') return setTodos(run, e.item.items, 'text')
  if ((e.type === 'item.started' || e.type === 'item.completed') && e.item && typeof e.item === 'object') {
    const it = e.item
    if (it.type === 'agent_message' && typeof it.text === 'string') {
      if (e.type !== 'item.completed' || !it.text.trim()) return false
      run.answer = it.text.slice(0, MAX_ANSWER)
      return true
    }
    // 진행: 도구 이름만(시작할 때 한 번)
    if (e.type !== 'item.started') return false
    if (it.type === 'mcp_tool_call') {
      const tool = typeof it.tool === 'string' ? it.tool : 'mcp'
      return addStep(run, it.server === 'krillspace' ? tool : `${typeof it.server === 'string' ? it.server : 'mcp'}__${tool}`.slice(0, 80))
    }
    const step = it.type === 'command_execution' ? 'Bash' : it.type === 'file_change' ? 'Edit' : it.type === 'web_search' ? 'WebSearch' : undefined
    return step ? addStep(run, step) : false
  }
  if (e.type === 'turn.completed') {
    run.state = 'done'
    return true
  }
  if (e.type === 'turn.failed' || e.type === 'error') {
    const err = e.error && typeof e.error === 'object' ? (e.error as { message?: unknown }).message : e.message
    const text = typeof err === 'string' ? err : ''
    if (text && !run.answer) run.answer = text.slice(0, MAX_ANSWER)
    run.state = 'failed'
    const limit = limitHit(text)
    if (limit) run.limit = limit
    run.error = new AppError(failCode(text, limit), { sub: String(e.type) }).serialize()
    return true
  }
  return false
}

/** Claude Code에 줄 인자. 앱 도구의 쓰기는 앱이 따로 승인을 묻는다. 나머지 도구는 허락 범위(access)만큼 미리 허락하고, 그 밖은 앱의 승인 창으로 묻는다 */
export function claudeArgs(config: string, o: { access?: AiAccess; model?: string; systemFile?: string; resume?: string; mcpServers?: string[]; ownMcp?: string[]; strictMcp?: boolean; addDirs?: string[]; pluginDirs?: string[]; permissionTool?: boolean; mode?: AgentMode } = {}): string[] {
  // 다른 MCP 서버는 서버 이름으로 허락한다(그 서버의 모든 도구). 이름은 명령줄로 가므로 모양을 다시 본다. 앱 자신의 이름은 받지 않는다.
  // 업무가 앱에 보관하는 서버(ownMcp)는 연결 설정 파일에 함께 들어 있으므로 작업 폴더의 서버를 껐어도(strictMcp) 허락한다
  const others = [...new Set([...(o.strictMcp ? [] : (o.mcpServers ?? [])), ...(o.ownMcp ?? [])])].filter((n) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(n) && !n.includes('__') && n.toLowerCase() !== 'krillspace')
  // 받은 사용자의 말을 되돌려 보내게 한다: 끼어든 말이 에이전트에 닿았는지 화면에 보인다
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages', '--mcp-config', config, '--allowedTools', [...ACCESS_TOOLS[o.access ?? 'app'], ...others.map((n) => `mcp__${n}`)].join(',')]
  // 껐으면 폴더와 사용자 설정의 서버를 아예 띄우지 않는다
  if (o.strictMcp) args.push('--strict-mcp-config')
  // 허락 범위 밖의 도구(파일 쓰기, 명령 실행 등)는 거절하지 않고 앱의 승인 창으로 묻는다(앱의 MCP 서버가 연결됐을 때)
  if (o.permissionTool) args.push('--permission-prompt-tool', `mcp__krillspace__${PERMISSION_TOOL}`)
  // 대화의 모드: 계획만은 plan, 묻지 않고는 bypassPermissions(앱 도구의 쓰기는 앱이 따로 묻는다)
  if (o.mode === 'plan') args.push('--permission-mode', 'plan')
  else if (o.mode === 'bypass') args.push('--permission-mode', 'bypassPermissions')
  if (o.model) args.push('--model', o.model)
  if (o.systemFile) args.push('--append-system-prompt-file', o.systemFile)
  // 대화 ID는 에이전트가 준 것만 받아 둔다(applyLine). 그래도 인자로 넘기기 전에 모양을 본다
  if (o.resume && /^[A-Za-z0-9-]{1,100}$/.test(o.resume)) args.push('--resume', o.resume)
  // 붙인 파일이 든 폴더: 에이전트의 읽기 도구가 그 안을 읽을 수 있다(앱이 만든 경로만 온다). 폴더마다 따로 준다(여러 값을 받는 옵션이라 뒤의 인자를 먹지 않게)
  for (const dir of o.addDirs ?? []) args.push('--add-dir', dir)
  // 업무의 스킬·서브에이전트·명령(앱이 만든 저장소 경로만 온다)
  for (const dir of o.pluginDirs ?? []) args.push('--plugin-dir', dir)
  return args
}

/** Claude Code의 stream-json 입력 한 줄(사용자의 말) */
export const claudeInput = (text: string): string => `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`

/**
 * Claude Code가 되돌려 보낸 사용자의 말(--replay-user-messages)의 글. 끼어든 말이 에이전트에 닿았는지 본다.
 * 도구 결과(tool_result)를 담은 user 줄은 아니다.
 * 진짜 Claude Code로 확인함(2026-12-22): 입력을 읽을 때가 아니라, 하던 도구가 끝나고 그 말을 대화에 넣을 때 돌려보낸다
 * ({type:'user', isReplay:true, message.content: 보낸 글}). 그래서 '받음'은 이번 답에 들어갔다는 뜻이다
 */
export function claudeReplayText(line: string): string | undefined {
  let e: { type?: unknown; isReplay?: unknown; message?: { content?: unknown } }
  try {
    e = JSON.parse(line) as typeof e
  } catch {
    return undefined
  }
  if (e?.type !== 'user') return undefined
  const c = e.message?.content
  if (typeof c === 'string') return c
  if (!Array.isArray(c) || c.some((x: { type?: unknown }) => x?.type !== 'text')) return undefined
  return c.map((x: { text?: unknown }) => (typeof x.text === 'string' ? x.text : '')).join('')
}

/** 에이전트가 알린 모델의 ID를 적는다(화면에 이름으로 보인다) */
function setModel(run: AgentRun, v: unknown): boolean {
  if (typeof v !== 'string' || !/^[\w.:/@[\]-]{1,100}$/.test(v)) return false
  run.model = v
  return true
}

/** stream-json 한 줄을 실행에 반영한다. 반영하면 true */
export function applyLine(run: AgentRun, line: string): boolean {
  let ev: unknown
  try {
    ev = JSON.parse(line)
  } catch {
    return false // 형식 밖의 줄(경고 등)은 건너뛴다
  }
  if (!ev || typeof ev !== 'object') return false
  const e = ev as { type?: unknown; subtype?: unknown; session_id?: unknown; model?: unknown; parent_tool_use_id?: unknown; message?: { content?: unknown }; result?: unknown; is_error?: unknown }
  if (typeof e.session_id === 'string' && /^[A-Za-z0-9-]{1,100}$/.test(e.session_id)) run.session = e.session_id
  if (e.type === 'system' && e.subtype === 'init') setModel(run, e.model)
  if (e.type === 'assistant' && Array.isArray(e.message?.content)) {
    let changed = false
    // 답(result) 뒤에도 일이 이어진다: 뒤에서 돌던 서브에이전트·셸이 끝나면 Claude Code가 차례를 다시 연다.
    // 보통은 기다리는 중(waiting)이라 도는 중 그대로이고, 끝남으로 본 뒤에 오면(뜻밖의 경우) 다시 도는 중으로 돌린다
    if (run.state === 'done') {
      run.state = 'running'
      delete run.endedAt
      changed = true
    }
    // 이 대화의 AI가 다시 쓰기 시작함(서브에이전트의 글은 아님): 기다림이 끝났다
    if (!e.parent_tool_use_id && run.waiting) {
      delete run.waiting
      changed = true
    }
    for (const c of e.message!.content as { type?: unknown; name?: unknown; text?: unknown; id?: unknown; input?: unknown }[]) {
      if (c?.type === 'tool_use' && typeof c.name === 'string') {
        // 서브에이전트의 목록은 보이지 않는다(이 대화의 목록을 덮지 않게)
        const todo = e.parent_tool_use_id ? (c.name === 'TodoWrite' ? false : undefined) : claudeTodo(run, c.name, c.id, c.input)
        if (todo !== undefined) {
          changed ||= todo
          continue
        }
      }
      if (c?.type === 'tool_use' && typeof c.name === 'string') {
        if (c.input && typeof c.input === 'object' && (c.input as { run_in_background?: unknown }).run_in_background === true) background.add(run)
        // 이 대화의 AI가 맡긴 일(서브에이전트·뒤에서 돌린 셸)은 맡긴 일 목록에도(서브에이전트가 다시 맡긴 것은 넣지 않는다)
        if (!e.parent_tool_use_id && claudeTaskCall(run, c.name, c.id, c.input)) changed = true
        changed = addStep(run, c.name.startsWith(APP_TOOLS) ? c.name.slice(APP_TOOLS.length) : c.name) || changed
      } else if (c?.type === 'text' && typeof c.text === 'string' && c.text.trim()) {
        // 맡긴 서브에이전트의 글은 그 줄 아래에, 그 밖에 일하는 도중에 쓴 글은 진행 글로만 보인다. 답은 차례가 끝날 때 온 result
        if (!claudeTaskNote(run, e.parent_tool_use_id, c.text)) run.progress = c.text.trim().slice(0, MAX_PROGRESS)
        changed = true
      }
    }
    return changed
  }
  if (e.type === 'user' && Array.isArray(e.message?.content)) {
    let changed = false
    for (const c of e.message!.content as { type?: unknown; tool_use_id?: unknown; content?: unknown; is_error?: unknown }[]) {
      if (c?.type !== 'tool_result') continue
      claudeTodoResult(run, c.tool_use_id, c.content)
      if (claudeTaskResult(run, c.tool_use_id, c.is_error)) changed = true
    }
    return changed
  }
  if (e.type === 'result') {
    const text = typeof e.result === 'string' ? e.result.trim().slice(0, MAX_ANSWER) : ''
    delete run.progress
    if (e.is_error === true) {
      // 앞 차례의 답은 남기고, 답이 없을 때만 오류 글을 답 자리에
      if (!run.answer) run.answer = text
      run.state = 'failed'
      delete run.waiting
      // 로그인이 풀린 경우(401, 토큰 취소·만료)는 고칠 방법을 알려 주는 코드로. 사용 한도에 닿았으면 풀리는 시각을 둔다(화면이 다시 시도·자동 계속 카드로 보인다)
      const limit = limitHit(text)
      if (limit) run.limit = limit
      const code = failCode(text, limit)
      run.error = new AppError(code, { sub: typeof e.subtype === 'string' ? e.subtype.slice(0, 40) : undefined }).serialize()
      return true
    }
    // 차례마다 온 답은 덮지 않고 이어 붙인다(뒤에서 돌던 작업이 끝나 차례가 다시 열리면 답이 여러 번 온다)
    if (text && !NO_REPLY.test(text) && !run.answer.endsWith(text)) run.answer = (run.answer ? `${run.answer}${ANSWER_SEP}${text}` : text).slice(0, MAX_ANSWER)
    // 뒤에서 도는 작업을 시켰거나 맡긴 일이 아직 하는 중이면 프로세스가 끝날 때까지 도는 중(기다리는 중)으로 둔다
    if (background.has(run) || tasksPending(run)) run.waiting = true
    else run.state = 'done'
    return true
  }
  // 맡긴 일의 시작·진행·끝
  if (e.type === 'system' && typeof e.subtype === 'string' && e.subtype.startsWith('task_')) return claudeTaskEvent(run, ev as Record<string, unknown>)
  return e.type === 'system'
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/**
 * 에이전트가 쓴 오류 글이 사용 한도에 닿은 것인가. 그렇다면 글에 적힌 풀리는 시각(이 컴퓨터의 시각으로 읽음, 읽지 못하면 없음).
 * Claude Code: "You've hit your 5-hour limit · resets 6:20pm (Asia/Seoul)", "… resets Dec 18, 3pm". Codex: "… try again at 6:20 PM"
 */
export function limitHit(text: string | undefined, now = Date.now()): { resetAt?: number } | undefined {
  if (!text || !/hit your [\w -]{0,40}limit|usage limit|limit (reached|exceeded)|rate[_ ]limit/i.test(text)) return undefined // i18n-ok
  const m = /(?:resets|try again)(?:\s+(?:at|on))?\s+(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?/i.exec(text)
  if (!m) return {}
  let hour = Number(m[3])
  const min = m[4] ? Number(m[4]) : 0
  const half = m[5]?.toLowerCase().replace(/\./g, '')
  if (half === 'pm' && hour < 12) hour += 12
  if (half === 'am' && hour === 12) hour = 0
  if (hour > 23 || min > 59) return {}
  const at = new Date(now)
  at.setSeconds(0, 0)
  at.setHours(hour, min)
  const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : -1
  if (month >= 0) {
    at.setMonth(month, Number(m[2]))
    // 해가 바뀐 날짜(12월에 1월 날짜)
    if (at.getTime() < now - 12 * 60 * 60_000) at.setFullYear(at.getFullYear() + 1)
  } else if (at.getTime() <= now) at.setDate(at.getDate() + 1)
  return { resetAt: at.getTime() }
}

/** 에이전트가 쓴 오류 글이 모델을 쓸 수 없다는 것인가(업무 설정이나 에이전트 설정 파일의 모델이 이 계정에서 안 됨) */
export function modelRefused(text: string | undefined): boolean {
  return !!text && /model is not supported|model[^.]{0,80}(does not exist|not found|is not available|you do not have access)|unknown model|invalid model|not_found_error[^.]{0,40}model/i.test(text) // i18n-ok
}

/** 오류로 끝난 차례의 코드: 로그인 > 모델 > 사용 한도 > 그 밖 */
export function failCode(text: string | undefined, limit?: unknown): 'AGENT-0030' | 'AGENT-0037' | 'AGENT-0033' | 'AGENT-0003' {
  return authFailed(text) ? 'AGENT-0030' : modelRefused(text) ? 'AGENT-0037' : limit ? 'AGENT-0033' : 'AGENT-0003'
}

/** 에이전트가 쓴 오류 글이 로그인 문제(인증 실패)인가 */
export function authFailed(text: string | undefined): boolean {
  return !!text && /authentication_error|failed to authenticate|oauth (access )?token has (been revoked|expired)|not logged in|invalid api key|please run \/login|API Error: 401|401 unauthorized|codex login/i.test(text) // i18n-ok
}

interface Live {
  run: AgentRun
  proc?: SpawnedAgent
  timer?: NodeJS.Timeout
  /** 시간 제한 감시를 다시 건다(답 뒤에 일이 이어질 때) */
  rewatch?: () => void
  config?: string
  system?: string
  /** Codex: 이 실행에만 쓰는 폴더(서브에이전트와 훅)와 app-server가 뜨지 않을 때의 exec 인자 */
  codexDir?: string
  codexExec?: string[]
  projectId?: string
  dbSource?: string
  /** 이 실행이 도는 폴더(ui.show가 상대 경로를 풀 때) */
  cwd?: string
  /** 마지막으로 출력이 온 때(진행이 멈췄는지 볼 때) */
  lastAt?: number
  /** 도는 중에 사용자의 말을 에이전트에 넣는다(끼어들기). 없으면 이 에이전트는 받지 못한다. 넣지 못했으면 failed, 에이전트가 받았다고 알리면 read를 부른다 */
  steer?: (text: string, failed: () => void, read: () => void) => void
  /** 정리를 마침(close와 차례 끝이 겹쳐도 한 번만) */
  ended?: boolean
}

export class AgentRunner {
  private readonly runs = new Map<string, Live>()
  private readonly now: () => number

  constructor(private readonly d: AgentRunnerDeps) {
    this.now = d.now ?? Date.now
  }

  list(): AgentRun[] {
    return [...this.runs.values()].map((x) => ({ ...x.run, steps: [...x.run.steps], ...(x.run.steers ? { steers: x.run.steers.map((s) => ({ ...s })) } : {}) })).sort((a, b) => b.startedAt - a.startedAt)
  }

  /** 그 실행의 업무 ID */
  projectOf(id: string): string | undefined {
    return this.runs.get(id)?.projectId
  }

  /** 그 실행이 업무 대화의 차례면 그 대화 ID */
  threadOf(id: string): string | undefined {
    return this.runs.get(id)?.run.thread
  }

  /** 그 실행의 모드(보통이면 default). 계획만이면 앱의 MCP 서버가 쓰기 도구를 막는다 */
  modeOf(id: string): AgentMode {
    return this.runs.get(id)?.run.mode ?? 'default'
  }

  /** 그 실행이 묶인 데이터 소스(DB 화면 옆 AI 칸의 실행) */
  dbSourceOf(id: string): string | undefined {
    return this.runs.get(id)?.dbSource
  }

  /** 그 실행이 도는 폴더. 경로라 화면에는 주지 않는다 */
  dirOf(id: string): string | undefined {
    return this.runs.get(id)?.cwd
  }

  start(kind: AgentRun['kind'], prompt: string, title: string, opId?: string, o: RunOptions = {}): AgentRun {
    const id = randomBytes(6).toString('hex')
    const run: AgentRun = {
      id,
      kind,
      title,
      state: 'running',
      startedAt: this.now(),
      steps: [],
      answer: '',
      ...(o.project ? { project: o.project } : {}),
      ...(o.channel ? { channel: o.channel } : {}),
      ...(o.folder ? { folder: o.folder } : {}),
      ...(o.thread ? { thread: o.thread, ...(o.ask ? { ask: o.ask } : {}) } : {}),
      ...(o.attach?.length ? { attach: o.attach.slice(0, 20).map((x) => ({ name: x.name.slice(0, 200), ...(x.link ? { link: x.link.slice(0, 500) } : {}) })) } : {}),
      ...(o.mode && o.mode !== 'default' ? { mode: o.mode } : {}),
    }
    // 계획만: 계획을 답으로 쓰라는 말을 맡길 글 끝에 붙인다
    if (run.mode === 'plan') prompt = `${prompt}\n\n${PLAN_NOTE}`
    const live: Live = { run, ...(o.projectId ? { projectId: o.projectId } : {}), ...(o.dbSource ? { dbSource: o.dbSource } : {}) }
    this.runs.set(id, live)
    this.trim()
    const base = this.d.command()
    // 업무에 적은 모델 이름은 설정의 AI에 맞춘 것이다: 다른 AI로 도는 대화에는 주지 않는다
    if (o.agent && o.agent !== agentKindOf(base) && o.model) o = { ...o, model: undefined }
    if (o.threadModel || (!o.model && o.baseModel)) o = { ...o, model: o.threadModel ?? o.baseModel }
    const words = this.d.command(o.agent).split(/\s+/).filter(Boolean)
    const claude = isClaude(words)
    const codex = !claude && isCodex(words)
    if (claude || codex) run.agent = claude ? 'claude' : 'codex'
    const env: Record<string, string> = { ...this.d.env(), KRILLSPACE_AGENT_RUN: id }
    live.cwd = o.cwd ?? this.d.cwd()
    // 단계 목록 안내: 계획만 세우는 차례와 DB 칸에는 붙이지 않는다
    const todoNote = run.mode !== 'plan' && !o.dbSource ? TODO_NOTE : ''
    // Codex에 줄 글: 지시문을 앞에 붙인다
    const codexText = (note = ''): string => {
      const head = [o.system?.trim(), appMcp && !o.dbSource && CODEX_APP_NOTE, todoNote, note].filter(Boolean).join('\n\n')
      return head ? `${head}\n\n---\n\n${prompt}` : prompt
    }
    let own: CodexOwn | undefined
    let appMcp: string | undefined
    let args: string[]
    let input: string | undefined
    let server = false
    if (claude) {
      // 연결 설정은 이 실행에만 쓰는 파일로 준다(토큰은 이 실행이 끝나면 무효가 되고 파일도 지움)
      const mcp = this.d.mcp(id)
      mkdirSync(this.d.tmpDir, { recursive: true })
      live.config = join(this.d.tmpDir, `${id}.json`)
      // 업무가 보관하는 서버를 먼저 넣고 앱의 서버를 뒤에 넣는다(같은 이름으로 앱인 척하지 못한다)
      const servers = { ...(o.ownMcp ?? {}), ...(mcp ? { krillspace: { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } } : {}) }
      writeFileSync(live.config, JSON.stringify({ mcpServers: servers }), { mode: 0o600 })
      // 지시문은 다른 사람(팀)이 쓴 글일 수 있어 명령줄에 싣지 않고 파일로 준다(윈도우에서는 셸을 거친다)
      const system = [o.system?.trim(), todoNote].filter(Boolean).join('\n\n')
      if (system) {
        live.system = join(this.d.tmpDir, `${id}.md`)
        writeFileSync(live.system, system, { mode: 0o600 })
      }
      // 할 일 도구를 부를 때마다 목록 전체를 주는 것(TodoWrite)으로 쓰게 한다. 사용자가 정해 둔 값이 있으면 그대로 둔다
      env['CLAUDE_CODE_ENABLE_TASKS'] ??= '0'
      args = claudeArgs(live.config, { access: o.access, model: o.model, systemFile: live.system, resume: o.resume, mcpServers: o.mcpServers, ownMcp: Object.keys(o.ownMcp ?? {}), strictMcp: o.strictMcp, addDirs: o.addDirs, pluginDirs: o.pluginDirs, permissionTool: !!mcp, mode: run.mode })
      if (o.resume) run.resumed = true
      input = claudeInput(prompt)
    } else if (codex) {
      const mcp = this.d.mcp(id)
      if (mcp) env[CODEX_TOKEN_ENV] = mcp.token
      if (mcp && LOCAL_MCP.test(mcp.url)) appMcp = mcp.url
      if (o.resume) run.resumed = true
      server = true
      if (o.pluginDirs?.length || Object.keys(o.ownMcp ?? {}).length) {
        live.codexDir = join(this.d.tmpDir, id)
        mkdirSync(live.codexDir, { recursive: true, mode: 0o700 })
        own = codexOwn({ ownMcp: o.ownMcp, pluginDirs: o.pluginDirs, env, dir: live.codexDir, plan: run.mode === 'plan' })
        // 훅이 작업 폴더를 찾을 때 쓰는 이름(Claude Code와 같음)
        if (own.hookDir) env['CLAUDE_PROJECT_DIR'] = live.cwd
      }
      args = codexServerArgs({ access: o.access, mcpUrl: mcp?.url, addDirs: o.addDirs, mode: run.mode, hookDir: own?.hookDir })
      live.codexExec = codexArgs({ access: o.access, model: o.model, mcpUrl: mcp?.url, resume: o.resume, addDirs: o.addDirs, images: o.images, mode: run.mode })
    } else args = [o.system?.trim() ? `${o.system.trim()}\n\n${prompt}` : prompt]
    this.d.log.info('agent.started', { opId, run: id, kind, claude, codex, access: o.access ?? 'app', model: !!o.model, folder: !!o.cwd, mcp: (o.strictMcp ? 0 : (o.mcpServers?.length ?? 0)) + Object.keys(o.ownMcp ?? {}).length, own: o.pluginDirs?.length ?? 0, system: !!o.system?.trim(), thread: !!o.thread, mode: run.mode ?? 'default', resumed: !!run.resumed, attach: o.attach?.length ?? 0 })

    // 프로세스 하나를 띄워 출력을 읽는다. Codex app-server가 뜨지 않으면 exec로 한 번 다시 띄운다
    const launch = (args: string[], how: 'claude' | 'server' | 'exec' | 'plain', input?: string): void => {
      let proc: SpawnedAgent
      try {
        proc = this.d.spawn({ words, args, input, env, cwd: live.cwd! })
      } catch (e) {
        return this.fail(live, new AppError('AGENT-0001', { run: id, stage: 'spawn' }, e))
      }
      live.proc = proc
      live.steer = undefined
      let buf = ''
      let plain = ''
      // Claude가 되돌려 보낸 말: 아직 받았다는 알림이 없는 끼어든 말 가운데 글이 같은 첫 것을 받음으로
      const markRead = (text: string | undefined) => {
        const s = text === undefined ? undefined : run.steers?.find((x) => x.ack === 'waiting' && x.text === text)
        if (s) s.ack = 'read'
        return !!s
      }
      live.lastAt = this.now()
      // 표준 입력: 이미 끝난 프로세스에 쓰면 나는 오류는 close에서 처리한다
      ;(proc.stdin as NodeJS.WritableStream & { on?(ev: 'error', fn: () => void): void }).on?.('error', () => undefined)
      const write = (text: string): boolean => {
        try {
          proc.stdin.write(text)
          return true
        } catch {
          return false
        }
      }
      const endInput = () => {
        try {
          proc.stdin.end()
        } catch {
          // 이미 닫힘
        }
      }
      // Codex app-server: JSON-RPC 요청과 답
      let rpcId = 0
      const pending = new Map<number, (r: { result?: Record<string, unknown>; error?: { message?: string; code?: number } }) => void>()
      let threadId: string | undefined
      let turnId: string | undefined
      let ready = false
      const queued: { text: string; failed: () => void; read: () => void }[] = []
      const request = (method: string, params: unknown, done: (r: { result?: Record<string, unknown>; error?: { message?: string; code?: number } }) => void) => {
        const rid = ++rpcId
        pending.set(rid, done)
        write(`${JSON.stringify({ method, id: rid, params })}\n`)
      }
      const sendSteer = (text: string, failed: () => void, read: () => void) => {
        if (!threadId || !turnId) return void queued.push({ text, failed, read })
        // 답이 오면 Codex가 이 차례에 넣은 것이다
        request('turn/steer', { threadId, input: [{ type: 'text', text }], expectedTurnId: turnId }, (r) => {
          if (r.error) failed()
          else read()
        })
      }
      const flushQueued = () => {
        for (const q of queued.splice(0)) sendSteer(q.text, q.failed, q.read)
      }
      // 차례가 끝남: Codex는 입력을 닫고 잠깐 뒤에도 남아 있으면 앱이 정리한다
      const settle = () => {
        endInput()
        setTimeout(() => this.finish(live), CODEX_CLOSE_MS).unref?.()
      }
      const onServerLine = (line: string): boolean => {
        let msg: { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown }
        try {
          msg = JSON.parse(line)
        } catch {
          return false
        }
        if (!msg || typeof msg !== 'object') return false
        // 앱이 보낸 요청의 답
        if (typeof msg.id === 'number' && msg.method === undefined) {
          const done = pending.get(msg.id)
          pending.delete(msg.id)
          done?.({ result: (msg.result ?? undefined) as Record<string, unknown> | undefined, error: (msg.error ?? undefined) as { message?: string } | undefined })
          return false
        }
        // 서버가 묻는 것(승인 등): 승인은 늘 묻지 않게 띄웠으므로 오면 거절한다
        if (msg.id !== undefined && typeof msg.method === 'string') {
          const approval = /requestApproval$/.test(msg.method)
          write(`${JSON.stringify(approval ? { id: msg.id, result: { decision: 'decline' } } : { id: msg.id, error: { code: -32601, message: 'not supported' } })}\n`)
          return false
        }
        const r = applyCodexEvent(run, msg, threadId)
        if (r.turn && !r.end) ((turnId = r.turn), flushQueued())
        if (r.end) {
          turnId = undefined
          // 끝난 뒤에는 전하지 못한 말을 실패로
          for (const q of queued.splice(0)) q.failed()
          settle()
        }
        return r.changed
      }
      const startServer = () => {
        request('initialize', { clientInfo: { name: 'krillspace', title: 'Krillspace', version: '1' } }, (r) => {
          if (r.error) return fallback()
          ready = true
          write(`${JSON.stringify({ method: 'initialized', params: {} })}\n`)
          prepareOwn((config) => openThread(config))
        })
      }
      // 업무에 추가한 것을 이 대화의 설정으로 모은다. 하나를 못 넣어도 대화는 연다
      const prepareOwn = (done: (config: Record<string, unknown> | undefined) => void) => {
        const config: Record<string, unknown> = { ...own?.config }
        const finish = () => {
          // 대화의 mcp_servers는 명령줄(-c)의 것을 통째로 바꾼다. 앱의 서버도 같은 표에 넣어야 남는다(토큰은 여전히 환경 변수로)
          if (config.mcp_servers && appMcp) config.mcp_servers = { ...(config.mcp_servers as Record<string, unknown>), krillspace: { url: appMcp, bearer_token_env_var: CODEX_TOKEN_ENV, tool_timeout_sec: 600, default_tools_approval_mode: 'approve', enabled: true } }
          done(Object.keys(config).length ? config : undefined)
        }
        const hooks = () => {
          if (!own?.hookDir) return finish()
          const { hookDir } = own
          request('hooks/list', { cwds: [hookDir] }, (r) => {
            const h = r.error ? undefined : codexHookConfig(own!.hooks, hookDir, r.result)
            if (h) config.hooks = h
            else this.d.log.warn('agent.codex.own', { run: id, part: 'hooks' })
            finish()
          })
        }
        const skills = () => {
          if (!own?.skillRoots.length) return hooks()
          request('skills/extraRoots/set', { extraRoots: own.skillRoots }, (r) => {
            if (r.error) this.d.log.warn('agent.codex.own', { run: id, part: 'skills' })
            hooks()
          })
        }
        if (!o.strictMcp) return skills()
        // 앱과 업무의 MCP 서버만: 사용자의 Codex 설정에 있는 서버와 Codex의 앱·플러그인은 이 대화에서만 끈다
        request('config/read', { cwd: live.cwd, includeLayers: false }, (r) => {
          const all = (r.result?.config as { mcp_servers?: unknown } | undefined)?.mcp_servers
          const off = Object.fromEntries(Object.keys(all && typeof all === 'object' ? all : {}).filter((n) => n !== 'krillspace').map((n) => [n, { enabled: false }]))
          config.mcp_servers = { ...off, ...(config.mcp_servers as Record<string, unknown> | undefined) }
          config.features = { apps: false, plugins: false }
          if (r.error) return this.fail(live, new AppError('AGENT-0001', { run: id, sub: 'config.read' }))
          skills()
        })
      }
      const openThread = (config: Record<string, unknown> | undefined) => {
        const params = { cwd: live.cwd, ...(o.model && /^[\w.:-]{1,80}$/.test(o.model) ? { model: o.model } : {}), ...(config ? { config } : {}) }
        const resume = o.resume && /^[A-Za-z0-9-]{1,100}$/.test(o.resume) ? o.resume : undefined
        request(resume ? 'thread/resume' : 'thread/start', resume ? { threadId: resume, ...params } : params, (t) => {
          const tid = (t.result?.thread as { id?: unknown } | undefined)?.id
          if (t.error || typeof tid !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(tid)) {
            if (t.error?.message && !run.answer) run.answer = t.error.message.slice(0, MAX_ANSWER)
            return this.fail(live, new AppError(failCode(t.error?.message), { run: id, sub: resume ? 'thread.resume' : 'thread.start' }))
          }
          threadId = tid
          run.session = tid
          if (setModel(run, t.result?.model)) this.d.changed({ ...run, steps: [...run.steps] })
          request('turn/start', { threadId: tid, input: [{ type: 'text', text: codexText(own?.note) }, ...(o.images ?? []).map((path) => ({ type: 'localImage', path }))] }, (u) => {
            if (u.error) {
              if (u.error.message && !run.answer) run.answer = u.error.message.slice(0, MAX_ANSWER)
              const limit = limitHit(u.error.message)
              if (limit) run.limit = limit
              return this.fail(live, new AppError(failCode(u.error.message, limit), { run: id, sub: 'turn.start' }))
            }
            const uid = (u.result?.turn as { id?: unknown } | undefined)?.id
            if (!turnId && typeof uid === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(uid)) ((turnId = uid), flushQueued())
          })
        })
      }
      // app-server를 모르는 옛 Codex: 앞에서 맺지 못했으면 exec로 다시(끼어들기는 없음)
      let fellBack = false
      const fallback = () => {
        if (fellBack || ready || run.state !== 'running') return false
        fellBack = true
        this.d.log.info('agent.codex.exec', { run: id })
        try {
          proc.kill()
        } catch {
          // 이미 끝남
        }
        launch(live.codexExec ?? [], 'exec', codexText())
        return true
      }
      proc.stdout.on('data', (chunk: Buffer | string) => {
        if (live.proc !== proc) return
        live.lastAt = this.now()
        const text = chunk.toString()
        if (how === 'plain') {
          plain = (plain + text).slice(-MAX_ANSWER)
          run.answer = plain.trim()
          this.d.changed({ ...run, steps: [...run.steps] })
          return
        }
        buf += text
        if (buf.length > MAX_LINE) buf = buf.slice(-MAX_LINE)
        let i: number
        let changed = false
        let resulted = false
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim()
          buf = buf.slice(i + 1)
          if (!line) continue
          if (how === 'server') {
            if (onServerLine(line)) changed = true
          } else if (how === 'claude' && run.steers?.length && markRead(claudeReplayText(line))) {
            changed = true
          } else {
            const waited = run.waiting
            if (how === 'exec' ? applyCodexLine(run, line) : applyLine(run, line)) {
              changed = true
              if (how === 'claude' && (run.state !== 'running' || (run.waiting && !waited))) resulted = true
            }
          }
        }
        // Claude Code: 답이 왔으면 입력을 닫는다(닫아야 프로세스가 끝난다)
        if (resulted) ((live.steer = undefined), endInput())
        if (!changed) return
        if (run.state === 'running' && live.timer === undefined) live.rewatch?.()
        // 답(끝남)이 왔으면 프로그램이 꺼지기를 기다리지 않고 바로 알린다. 꺼지는 데 몇 초 걸리는 사이
        // 화면이 아직 답하는 중으로 보여, 보낸 말이 이어 말하기로 가서 거절되던 것(AGENT-0036 ended)을 막는다
        if (run.state !== 'running') ((live.steer = undefined), (run.endedAt ??= this.now()))
        this.d.changed({ ...run, steps: [...run.steps] })
      })
      proc.stderr.on('data', () => undefined) // 에이전트의 진단 글. 화면에도 로그에도 두지 않는다
      proc.on('error', (e) => {
        if (live.proc !== proc) return
        if (how === 'server' && fallback()) return
        this.fail(live, new AppError('AGENT-0001', { run: id, stage: 'spawn' }, e))
      })
      proc.on('close', (code) => {
        if (live.proc !== proc) return
        if (how === 'claude' && buf.trim()) applyLine(run, buf.trim())
        if (how === 'exec' && buf.trim()) applyCodexLine(run, buf.trim())
        if (how === 'server' && buf.trim()) onServerLine(buf.trim())
        if (how === 'server' && fallback()) return
        if (run.state !== 'running') return this.finish(live)
        // 답을 받고 뒤에서 도는 작업을 기다리던 Claude Code가 끝남: 이제 끝났다
        if (how === 'claude' && run.waiting) {
          run.state = 'done'
          return this.finish(live)
        }
        if ((how === 'plain' || how === 'exec') && code === 0 && (how === 'plain' || run.answer)) {
          run.state = 'done'
          return this.finish(live)
        }
        // 답(result) 없이 끝남: 프로그램이 없거나(127) 로그인 전 등
        this.fail(live, new AppError('AGENT-0001', { run: id, exit: code ?? -1, program: words[0]?.split(/[\\/]/).pop()?.slice(0, 40) }))
      })
      if (how === 'claude') {
        // 맡길 글을 첫 줄로 주고 입력은 열어 둔다. 끼어들기는 다음 줄로
        write(input ?? '')
        // 받았다는 알림은 Claude가 그 말을 되돌려 보낼 때(markRead)
        live.steer = (text, failed) => {
          if (!write(claudeInput(text))) failed()
        }
      } else if (how === 'server') {
        live.steer = sendSteer
        startServer()
      } else {
        try {
          proc.stdin.end(input ?? '')
        } catch {
          // 이미 끝난 프로세스: close에서 처리한다
        }
      }
    }
    if (claude) launch(args, 'claude', input)
    else if (server) launch(args, 'server')
    else launch(args, 'plain')
    if (run.state !== 'running') return { ...run }
    // 설정의 기준에 따라 멈춘다. 기준은 볼 때마다 읽는다(도는 중에 바꿔도 따른다)
    const watch = () => {
      live.timer = undefined
      if (run.state !== 'running') return
      const limit = this.d.limit?.() ?? DEFAULT_LIMIT
      const now = this.now()
      const ms = limit.min * 60_000
      const idle = now - (live.lastAt ?? run.startedAt)
      if (limit.mode === 'total' && now - run.startedAt >= ms) return this.fail(live, new AppError('AGENT-0032', { run: id, ms: now - run.startedAt, min: limit.min, steps: run.steps.length }))
      if (limit.mode === 'idle' && idle >= ms) return this.fail(live, new AppError('AGENT-0002', { run: id, ms: now - run.startedAt, idleMs: idle, min: limit.min, steps: run.steps.length }))
      live.timer = setTimeout(watch, LIMIT_CHECK_MS)
    }
    live.rewatch = () => {
      if (!live.ended) live.timer = setTimeout(watch, LIMIT_CHECK_MS)
    }
    live.rewatch()
    return { ...run }
  }

  stop(id: string, opId?: string): void {
    const live = this.runs.get(id)
    if (!live) throw new AppError('AGENT-0004', { run: id.slice(0, 16) })
    if (live.run.state !== 'running') return
    live.run.state = 'stopped'
    this.d.log.info('agent.stopped', { opId, run: id, ms: this.now() - live.run.startedAt })
    this.finish(live)
  }

  /**
   * 도는 실행에 사용자의 말을 넣는다(끼어들기). 에이전트가 다음 쉬는 지점에서 읽고 그 차례에 반영한다.
   * 끝났거나 받지 못하는 에이전트면 AGENT-0036. 넣은 말은 실행의 steers에 남고(대화에 보인다), 전하지 못했으면 failed가 붙는다
   */
  steer(id: string, text: string, opId?: string): AgentRun {
    const live = this.runs.get(id)
    if (!live) throw new AppError('AGENT-0004', { run: id.slice(0, 16) })
    const { run } = live
    if (run.state !== 'running') throw new AppError('AGENT-0036', { run: id, reason: 'ended' })
    // 답은 왔고 뒤에서 도는 작업을 기다리는 중: 에이전트의 입력은 닫혔다(화면이 끝난 뒤 보낼 말로 둔다)
    if (run.waiting) throw new AppError('AGENT-0036', { run: id, reason: 'waiting' })
    if (!live.steer) throw new AppError('AGENT-0036', { run: id, reason: 'unsupported' })
    if ((run.steers?.length ?? 0) >= MAX_STEERS) throw new AppError('AGENT-0036', { run: id, reason: 'many', max: MAX_STEERS })
    const item: AgentSteer = { text: text.slice(0, MAX_STEER), at: this.now(), ack: 'waiting' }
    run.steers = [...(run.steers ?? []), item]
    this.d.log.info('agent.steered', { opId, run: id, chars: item.text.length, n: run.steers.length })
    live.lastAt = this.now()
    const tell = () => this.d.changed({ ...run, steps: [...run.steps], steers: [...(run.steers ?? [])] })
    live.steer(
      item.text,
      () => {
        item.failed = true
        delete item.ack
        tell()
      },
      () => {
        if (item.ack !== 'waiting') return
        item.ack = 'read'
        tell()
      },
    )
    const copy = { ...run, steps: [...run.steps], steers: [...run.steers] }
    this.d.changed(copy)
    return copy
  }

  remove(id: string): void {
    const live = this.runs.get(id)
    if (!live) return
    if (live.run.state === 'running') this.stop(id)
    this.runs.delete(id)
  }

  /** 그 실행이 사용 한도에 닿았을 때의 상태를 고친다(자동 계속, 다시 보냄). 없거나 한도로 끝난 것이 아니면 AGENT-0004 */
  patchLimit(id: string, patch: { auto?: boolean; retried?: boolean }): AgentRun {
    const live = this.runs.get(id)
    if (!live?.run.limit) throw new AppError('AGENT-0004', { run: id.slice(0, 16), reason: 'limit' })
    live.run.limit = { ...live.run.limit, ...patch }
    if (!live.run.limit.auto) delete live.run.limit.auto
    const copy = { ...live.run, steps: [...live.run.steps] }
    this.d.changed(copy)
    return copy
  }

  /** 그 실행이 사용자에게 보여 준 것을 차례에 남긴다. 같은 파일·노트는 하나만(뒤로 옮김). 도는 실행이 아니면 false */
  addShows(id: string, items: AgentShow[]): boolean {
    const live = this.runs.get(id)
    if (!live || live.run.state !== 'running') return false
    const { run } = live
    const add = items.map((x): AgentShow => {
      const title = x.title.slice(0, MAX_SHOW_TITLE)
      return x.kind === 'markdown' && x.text.length > MAX_SHOW_TEXT ? { ...x, title, text: x.text.slice(0, MAX_SHOW_TEXT), cut: true } : { ...x, title }
    })
    const again = new Set(add.map((x) => (x.kind === 'markdown' ? '' : x.link)))
    run.shows = [...(run.shows ?? []).filter((x) => x.kind === 'markdown' || !again.has(x.link)), ...add].slice(-MAX_SHOWS)
    this.d.changed({ ...run, steps: [...run.steps] })
    return true
  }

  /** 앱을 끌 때 */
  dispose(): void {
    for (const live of this.runs.values()) if (live.run.state === 'running') ((live.run.state = 'stopped'), this.finish(live))
  }

  private fail(live: Live, err: AppError): void {
    if (live.run.state !== 'running') return
    live.run.state = 'failed'
    live.run.error = err.serialize()
    this.finish(live)
  }

  private finish(live: Live): void {
    if (live.ended) return
    live.ended = true
    live.steer = undefined
    const { run } = live
    // 받았다는 알림 없이 차례가 끝난 끼어든 말
    for (const s of run.steers ?? []) if (s.ack === 'waiting') s.ack = 'unknown'
    // 답 없이 끝났으면(멈춤·실패) 마지막 진행 글을 답 자리에 남긴다
    if (!run.answer && run.progress) run.answer = run.progress
    delete run.progress
    closeTasks(run)
    delete run.waiting
    run.endedAt ??= this.now()
    clearTimeout(live.timer)
    try {
      live.proc?.kill()
    } catch {
      // 이미 끝남
    }
    live.proc = undefined
    this.d.revoke(run.id)
    if (live.config) rmSync(live.config, { force: true })
    if (live.system) rmSync(live.system, { force: true })
    if (live.codexDir) rmSync(live.codexDir, { recursive: true, force: true })
    live.codexDir = undefined
    live.config = undefined
    live.system = undefined
    const base = { run: run.id, kind: run.kind, ms: run.endedAt - run.startedAt, steps: run.steps.length }
    if (run.state === 'failed') this.d.log.warn('agent.failed', { ...base, code: run.error?.code, ...(run.error?.context ?? {}) })
    else if (run.state === 'done') this.d.log.info('agent.finished', { ...base, chars: run.answer.length })
    this.d.changed({ ...run, steps: [...run.steps] })
  }

  private trim(): void {
    // 한도가 풀리면 자동으로 이어 하기를 기다리는 차례는 남긴다(풀리는 시각에 다시 보내야 한다)
    const done = [...this.runs.values()].filter((x) => x.run.state !== 'running' && !x.run.limit?.auto).sort((a, b) => a.run.startedAt - b.run.startedAt)
    while (this.runs.size > KEEP_RUNS && done.length) this.runs.delete(done.shift()!.run.id)
  }
}
