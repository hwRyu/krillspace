// 뒤에서 도는 에이전트: 작업 탭의 질문·맡긴 일을 터미널 탭 없이 돌리고, 진행(부른 도구)과 답을 화면에 보낸다.
// - 에이전트는 사용자가 설정한 명령(기본 claude)이고, 앱은 모델을 직접 부르지 않는다.
// - Claude Code면 한 번 묻고 답하는 방식(-p, stream-json)으로 띄우고, 맡길 글은 표준 입력으로 준다(셸이 해석하지 않음).
// - Codex CLI면 codex exec --json으로 띄운다. 앱의 MCP 서버는 -c로 주고 토큰은 환경 변수로 준다(명령줄에 싣지 않음).
//   지시문은 맡길 글 앞에 붙여 표준 입력으로 준다. 업무가 보관하는 MCP 서버·스킬은 Codex에는 아직 넣지 않는다.
//   그 밖의 프로그램은 맡길 글을 마지막 인자로 주고 표준 출력을 그대로 답으로 본다.
// - 앱의 도구는 이 실행에만 주는 MCP 토큰으로 연다(끝나면 무효). 쓰기 도구는 터미널에서와 같이 앱의 승인 창을 거친다.
// - 로그에는 실행 ID, 종류, 걸린 시간, 도구 수, 코드만 남긴다(맡긴 글, 답, 에이전트의 출력은 남기지 않음).

import { randomBytes } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentMode, AgentRun, AiAccess } from '../../shared/api'
import { AppError } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'
import { PERMISSION_TOOL } from '../mcp/server'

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
const MAX_LINE = 4 * 1024 * 1024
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
  /** 일할 폴더. 없으면 노트 폴더 */
  cwd?: string
  /** 에이전트에 넘길 모델 이름 */
  model?: string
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
  /** 업무가 앱에 보관하는 스킬·서브에이전트·명령이 든 폴더(Claude Code 플러그인 모양). --plugin-dir로 넣는다 */
  pluginDirs?: string[]
  /** 에이전트가 읽을 수 있게 더하는 폴더(맡길 때 붙인 파일이 든 곳) */
  addDirs?: string[]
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
  command(): string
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

/** Codex CLI인가(명령의 첫 낱말이 codex 실행 파일) */
export const isCodex = (words: string[]): boolean => /(^|[\\/])codex(\.exe|\.cmd)?$/i.test(words[0] ?? '')

/** Codex에 앱 MCP 토큰을 줄 환경 변수 이름 */
export const CODEX_TOKEN_ENV = 'KRILLSPACE_MCP_TOKEN'

/** 허락 범위 → Codex의 샌드박스. 앱 도구의 쓰기는 앱이 따로 승인을 묻는다 */
export const CODEX_SANDBOX: Record<AiAccess, string> = { app: 'read-only', read: 'read-only', edit: 'workspace-write', full: 'danger-full-access' }

/** Codex CLI(codex exec)에 줄 인자. 맡길 글은 표준 입력(-)으로 준다 */
export function codexArgs(o: { access?: AiAccess; model?: string; mcpUrl?: string; resume?: string; addDirs?: string[]; mode?: AgentMode } = {}): string[] {
  // 묻지 않고: 승인과 샌드박스를 모두 끈다. 계획만: 읽기만 되는 샌드박스(계획하라는 말은 맡길 글에 붙인다). 보통: 업무의 허락 범위
  const guard = o.mode === 'bypass' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--sandbox', o.mode === 'plan' ? 'read-only' : CODEX_SANDBOX[o.access ?? 'app'], '-c', 'approval_policy="never"']
  const args = ['exec', '--json', '--skip-git-repo-check', ...guard]
  // 앱의 MCP 서버. 주소는 이 기기의 127.0.0.1이라 따옴표 밖 글자가 없다. 토큰은 환경 변수로
  if (o.mcpUrl && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/[\w/.-]*$/.test(o.mcpUrl)) {
    args.push('-c', `mcp_servers.krillspace.url="${o.mcpUrl}"`, '-c', `mcp_servers.krillspace.bearer_token_env_var="${CODEX_TOKEN_ENV}"`)
  }
  if (o.model && /^[\w.:-]{1,80}$/.test(o.model)) args.push('--model', o.model)
  for (const dir of o.addDirs ?? []) args.push('--add-dir', dir)
  if (o.resume && /^[A-Za-z0-9-]{1,100}$/.test(o.resume)) args.push('resume', o.resume)
  args.push('-')
  return args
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
  if ((e.type === 'item.started' || e.type === 'item.completed') && e.item && typeof e.item === 'object') {
    const it = e.item
    if (it.type === 'agent_message' && typeof it.text === 'string') {
      if (e.type !== 'item.completed' || !it.text.trim()) return false
      run.answer = it.text.slice(0, MAX_ANSWER)
      return true
    }
    // 진행: 도구 이름만(시작할 때 한 번)
    if (e.type !== 'item.started' || run.steps.length >= MAX_STEPS) return false
    if (it.type === 'mcp_tool_call') {
      const tool = typeof it.tool === 'string' ? it.tool : 'mcp'
      run.steps.push(it.server === 'krillspace' ? tool : `${typeof it.server === 'string' ? it.server : 'mcp'}__${tool}`.slice(0, 80))
      return true
    }
    const step = it.type === 'command_execution' ? 'Bash' : it.type === 'file_change' ? 'Edit' : it.type === 'web_search' ? 'WebSearch' : undefined
    if (step) run.steps.push(step)
    return !!step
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
    run.error = new AppError(authFailed(text) ? 'AGENT-0030' : limit ? 'AGENT-0033' : 'AGENT-0003', { sub: String(e.type) }).serialize()
    return true
  }
  return false
}

/** Claude Code인가(명령의 첫 낱말이 claude 실행 파일) */
export const isClaude = (words: string[]): boolean => /(^|[\\/])claude(\.exe|\.cmd)?$/i.test(words[0] ?? '')

/** Claude Code에 줄 인자. 앱 도구의 쓰기는 앱이 따로 승인을 묻는다. 나머지 도구는 허락 범위(access)만큼 미리 허락하고, 그 밖은 앱의 승인 창으로 묻는다 */
export function claudeArgs(config: string, o: { access?: AiAccess; model?: string; systemFile?: string; resume?: string; mcpServers?: string[]; ownMcp?: string[]; strictMcp?: boolean; addDirs?: string[]; pluginDirs?: string[]; permissionTool?: boolean; mode?: AgentMode } = {}): string[] {
  // 다른 MCP 서버는 서버 이름으로 허락한다(그 서버의 모든 도구). 이름은 명령줄로 가므로 모양을 다시 본다. 앱 자신의 이름은 받지 않는다.
  // 업무가 앱에 보관하는 서버(ownMcp)는 연결 설정 파일에 함께 들어 있으므로 작업 폴더의 서버를 껐어도(strictMcp) 허락한다
  const others = [...new Set([...(o.strictMcp ? [] : (o.mcpServers ?? [])), ...(o.ownMcp ?? [])])].filter((n) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(n) && !n.includes('__') && n.toLowerCase() !== 'krillspace')
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--mcp-config', config, '--allowedTools', [...ACCESS_TOOLS[o.access ?? 'app'], ...others.map((n) => `mcp__${n}`)].join(',')]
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

/** stream-json 한 줄을 실행에 반영한다. 반영하면 true */
export function applyLine(run: AgentRun, line: string): boolean {
  let ev: unknown
  try {
    ev = JSON.parse(line)
  } catch {
    return false // 형식 밖의 줄(경고 등)은 건너뛴다
  }
  if (!ev || typeof ev !== 'object') return false
  const e = ev as { type?: unknown; subtype?: unknown; session_id?: unknown; message?: { content?: unknown }; result?: unknown; is_error?: unknown }
  if (typeof e.session_id === 'string' && /^[A-Za-z0-9-]{1,100}$/.test(e.session_id)) run.session = e.session_id
  if (e.type === 'assistant' && Array.isArray(e.message?.content)) {
    let changed = false
    for (const c of e.message!.content as { type?: unknown; name?: unknown; text?: unknown }[]) {
      if (c?.type === 'tool_use' && typeof c.name === 'string' && run.steps.length < MAX_STEPS) {
        run.steps.push(c.name.startsWith(APP_TOOLS) ? c.name.slice(APP_TOOLS.length) : c.name)
        changed = true
      } else if (c?.type === 'text' && typeof c.text === 'string' && c.text.trim()) {
        // 끝나기 전에는 마지막으로 쓴 글을 보인다(답은 result가 정함)
        run.answer = c.text.slice(0, MAX_ANSWER)
        changed = true
      }
    }
    return changed
  }
  if (e.type === 'result') {
    if (typeof e.result === 'string') run.answer = e.result.slice(0, MAX_ANSWER)
    if (e.is_error === true) {
      run.state = 'failed'
      // 로그인이 풀린 경우(401, 토큰 취소·만료)는 고칠 방법을 알려 주는 코드로. 사용 한도에 닿았으면 풀리는 시각을 둔다(화면이 다시 시도·자동 계속 카드로 보인다)
      const limit = limitHit(run.answer)
      if (limit) run.limit = limit
      const code = authFailed(run.answer) ? 'AGENT-0030' : limit ? 'AGENT-0033' : 'AGENT-0003'
      run.error = new AppError(code, { sub: typeof e.subtype === 'string' ? e.subtype.slice(0, 40) : undefined }).serialize()
    } else run.state = 'done'
    return true
  }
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

/** 에이전트가 쓴 오류 글이 로그인 문제(인증 실패)인가 */
export function authFailed(text: string | undefined): boolean {
  return !!text && /authentication_error|failed to authenticate|oauth (access )?token has (been revoked|expired)|not logged in|invalid api key|please run \/login|API Error: 401|401 unauthorized|codex login/i.test(text) // i18n-ok
}

interface Live {
  run: AgentRun
  proc?: SpawnedAgent
  timer?: NodeJS.Timeout
  config?: string
  system?: string
  projectId?: string
  dbSource?: string
  /** 이 실행이 도는 폴더(ui.show가 상대 경로를 풀 때) */
  cwd?: string
  /** 마지막으로 출력이 온 때(진행이 멈췄는지 볼 때) */
  lastAt?: number
}

export class AgentRunner {
  private readonly runs = new Map<string, Live>()
  private readonly now: () => number

  constructor(private readonly d: AgentRunnerDeps) {
    this.now = d.now ?? Date.now
  }

  list(): AgentRun[] {
    return [...this.runs.values()].map((x) => ({ ...x.run, steps: [...x.run.steps] })).sort((a, b) => b.startedAt - a.startedAt)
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
    const words = this.d.command().split(/\s+/).filter(Boolean)
    const claude = isClaude(words)
    const codex = !claude && isCodex(words)
    const env: Record<string, string> = { ...this.d.env(), KRILLSPACE_AGENT_RUN: id }
    let args: string[]
    let input: string | undefined
    if (claude) {
      // 연결 설정은 이 실행에만 쓰는 파일로 준다(토큰은 이 실행이 끝나면 무효가 되고 파일도 지움)
      const mcp = this.d.mcp(id)
      mkdirSync(this.d.tmpDir, { recursive: true })
      live.config = join(this.d.tmpDir, `${id}.json`)
      // 업무가 보관하는 서버를 먼저 넣고 앱의 서버를 뒤에 넣는다(같은 이름으로 앱인 척하지 못한다)
      const servers = { ...(o.ownMcp ?? {}), ...(mcp ? { krillspace: { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } } : {}) }
      writeFileSync(live.config, JSON.stringify({ mcpServers: servers }), { mode: 0o600 })
      // 지시문은 다른 사람(팀)이 쓴 글일 수 있어 명령줄에 싣지 않고 파일로 준다(윈도우에서는 셸을 거친다)
      if (o.system?.trim()) {
        live.system = join(this.d.tmpDir, `${id}.md`)
        writeFileSync(live.system, o.system, { mode: 0o600 })
      }
      args = claudeArgs(live.config, { access: o.access, model: o.model, systemFile: live.system, resume: o.resume, mcpServers: o.mcpServers, ownMcp: Object.keys(o.ownMcp ?? {}), strictMcp: o.strictMcp, addDirs: o.addDirs, pluginDirs: o.pluginDirs, permissionTool: !!mcp, mode: run.mode })
      if (o.resume) run.resumed = true
      input = prompt
    } else if (codex) {
      const mcp = this.d.mcp(id)
      if (mcp) env[CODEX_TOKEN_ENV] = mcp.token
      args = codexArgs({ access: o.access, model: o.model, mcpUrl: mcp?.url, resume: o.resume, addDirs: o.addDirs, mode: run.mode })
      if (o.resume) run.resumed = true
      input = o.system?.trim() ? `${o.system.trim()}\n\n---\n\n${prompt}` : prompt
    } else args = [o.system?.trim() ? `${o.system.trim()}\n\n${prompt}` : prompt]
    this.d.log.info('agent.started', { opId, run: id, kind, claude, codex, access: o.access ?? 'app', model: !!o.model, folder: !!o.cwd, mcp: (o.strictMcp ? 0 : (o.mcpServers?.length ?? 0)) + Object.keys(o.ownMcp ?? {}).length, own: o.pluginDirs?.length ?? 0, system: !!o.system?.trim(), thread: !!o.thread, mode: run.mode ?? 'default', resumed: !!run.resumed, attach: o.attach?.length ?? 0 })
    try {
      live.cwd = o.cwd ?? this.d.cwd()
      live.proc = this.d.spawn({ words, args, input, env, cwd: live.cwd })
    } catch (e) {
      this.fail(live, new AppError('AGENT-0001', { run: id, stage: 'spawn' }, e))
      return { ...run }
    }
    const proc = live.proc
    let buf = ''
    let plain = ''
    live.lastAt = this.now()
    proc.stdout.on('data', (chunk: Buffer | string) => {
      live.lastAt = this.now()
      const text = chunk.toString()
      if (!claude && !codex) {
        plain = (plain + text).slice(-MAX_ANSWER)
        run.answer = plain.trim()
        this.d.changed({ ...run, steps: [...run.steps] })
        return
      }
      buf += text
      if (buf.length > MAX_LINE) buf = buf.slice(-MAX_LINE)
      let i: number
      let changed = false
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (line && (codex ? applyCodexLine(run, line) : applyLine(run, line))) changed = true
      }
      if (changed && run.state === 'running') this.d.changed({ ...run, steps: [...run.steps] })
    })
    proc.stderr.on('data', () => undefined) // 에이전트의 진단 글. 화면에도 로그에도 두지 않는다
    proc.on('error', (e) => this.fail(live, new AppError('AGENT-0001', { run: id, stage: 'spawn' }, e)))
    proc.on('close', (code) => {
      if (claude && buf.trim()) applyLine(run, buf.trim())
      if (codex && buf.trim()) applyCodexLine(run, buf.trim())
      if (run.state !== 'running') return this.finish(live)
      if (!claude && code === 0 && (!codex || run.answer)) {
        run.state = 'done'
        return this.finish(live)
      }
      // 답(result) 없이 끝남: 프로그램이 없거나(127) 로그인 전 등
      this.fail(live, new AppError('AGENT-0001', { run: id, exit: code ?? -1, program: words[0]?.split(/[\\/]/).pop()?.slice(0, 40) }))
    })
    try {
      proc.stdin.end(input ?? '')
    } catch {
      // 이미 끝난 프로세스: close에서 처리한다
    }
    // 설정의 기준에 따라 멈춘다. 기준은 볼 때마다 읽는다(도는 중에 바꿔도 따른다)
    const watch = () => {
      if (run.state !== 'running') return
      const limit = this.d.limit?.() ?? DEFAULT_LIMIT
      const now = this.now()
      const ms = limit.min * 60_000
      const idle = now - (live.lastAt ?? run.startedAt)
      if (limit.mode === 'total' && now - run.startedAt >= ms) return this.fail(live, new AppError('AGENT-0032', { run: id, ms: now - run.startedAt, min: limit.min, steps: run.steps.length }))
      if (limit.mode === 'idle' && idle >= ms) return this.fail(live, new AppError('AGENT-0002', { run: id, ms: now - run.startedAt, idleMs: idle, min: limit.min, steps: run.steps.length }))
      live.timer = setTimeout(watch, LIMIT_CHECK_MS)
    }
    live.timer = setTimeout(watch, LIMIT_CHECK_MS)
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
    const { run } = live
    run.endedAt = this.now()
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
    live.config = undefined
    live.system = undefined
    const base = { run: run.id, kind: run.kind, ms: run.endedAt - run.startedAt, steps: run.steps.length }
    if (run.state === 'failed') this.d.log.warn('agent.failed', { ...base, code: run.error?.code, ...(run.error?.context ?? {}) })
    else if (run.state === 'done') this.d.log.info('agent.finished', { ...base, chars: run.answer.length })
    this.d.changed({ ...run, steps: [...run.steps] })
  }

  private trim(): void {
    const done = [...this.runs.values()].filter((x) => x.run.state !== 'running').sort((a, b) => a.run.startedAt - b.run.startedAt)
    while (this.runs.size > KEEP_RUNS && done.length) this.runs.delete(done.shift()!.run.id)
  }
}
