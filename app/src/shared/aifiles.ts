// 작업 폴더의 Claude Code 설정 파일(CLAUDE.md, 스킬, 서브에이전트, 슬래시 명령): 메인(ai/folderfiles.ts)과 화면이 함께 쓰는 규칙

export type FolderFileKind = 'claude' | 'skill' | 'agent' | 'command'
export const FOLDER_FILE_KINDS = ['claude', 'skill', 'agent', 'command'] as const
/**
 * 화면에서만 고치는 것까지. 둘 다 명령을 실행하는 설정이라 AI 도구(ai.projectFile·projectFileSet)로는 열지 않는다.
 *   mcp: 연결할 MCP 서버 목록(.mcp.json 모양)
 *   hooks: 훅(업무의 저장소에만. Claude Code 플러그인의 hooks/hooks.json 자리라 --plugin-dir로 그대로 들어간다)
 */
export type FolderUiKind = FolderFileKind | 'mcp' | 'hooks'
export const FOLDER_UI_KINDS = [...FOLDER_FILE_KINDS, 'mcp', 'hooks'] as const
/** 스킬·서브에이전트·명령의 이름(폴더나 파일 이름): 소문자·숫자·하이픈 */
export const FOLDER_FILE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/
/** 읽은 파일(ai.readFile) */
export interface FolderFile {
  /** 파일이 있는가 */
  exists: boolean
  text: string
  /** 읽은 내용의 표(고칠 때 되돌려 받아 밖에서 바뀌지 않았는지 본다). 없는 파일은 '' */
  rev: string
  /** 어디 것을 읽었나: own은 이 업무의 것(노트 폴더 안), folder는 작업 폴더의 것(고쳐 저장하면 이 업무의 것이 새로 생긴다) */
  origin?: 'own' | 'folder'
}
/** 한 파일의 글자 수 한도 */
export const MAX_FOLDER_FILE = 200_000

/** 새 스킬·서브에이전트·명령의 처음 글. description은 에이전트가 언제 쓸지 정하는 말 */
export function folderFileTemplate(kind: Exclude<FolderFileKind, 'claude'>, name: string, description: string, body: string): string {
  const desc = description.replace(/\s+/g, ' ').trim()
  const head = kind === 'command' ? ['---', `description: ${desc}`, '---'] : ['---', `name: ${name}`, `description: ${desc}`, '---']
  return `${head.join('\n')}\n\n${body.trim()}\n`
}

/** MCP 서버의 이름(.mcp.json의 키). Claude Code가 도구 이름(mcp__이름__도구)에 그대로 쓴다 */
export const MCP_SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
/**
 * 기본 제공 MCP 서버: 업무의 MCP 서버 더하기에서 하나를 고르면 이름과 주소가 채워진다.
 * 앱 안에서 도는 서버가 아니라 서비스가 운영하는 원격 서버의 주소일 뿐이다. 로그인은 에이전트가 서비스의 동의 화면으로 한다(앱은 토큰을 갖지 않음).
 * note는 화면에 보일 영어 문장(t()로 옮김)
 */
/**
 * 기본 제공 MCP 서버: 설정 > MCP 서버의 "기본 제공" 목록에 있고, 켜면 앱에 더한 서버(connector)로 붙는다(로그인은 앱의 OAuth).
 * 켠 서버는 업무 칸 ✏️의 "앱에 더한 서버"에서 업무마다 고른다(플러그인처럼)
 */
export interface BuiltinMcp {
  /** 영문 소문자로 시작, 32자까지 */
  id: string
  /** 화면에 보일 이름이자 앱 서버의 이름(40자까지) */
  title: string
  url: string
  note: string
}
export const BUILTIN_MCP: readonly BuiltinMcp[] = [
  {
    id: 'atlassian',
    title: 'Atlassian (Jira, Confluence)',
    url: 'https://mcp.atlassian.com/v1/mcp',
    note: "Atlassian's own remote server for Jira and Confluence Cloud (addresses ending in atlassian.net). Turn it on, then press Sign in and allow access in your browser. It works only within your own Atlassian permissions, and tools that change things ask for approval.",
  },
]

/** 새 .mcp.json의 처음 글 */
export const MCP_FILE_TEMPLATE = '{\n  "mcpServers": {}\n}\n'

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** .mcp.json으로 쓸 글이 맞는 모양인가: JSON 객체이고, mcpServers가 객체이며, 서버마다 객체. 맞으면 undefined, 아니면 까닭 */
export function mcpFileProblem(text: string): 'json' | 'shape' | undefined {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return 'json'
  }
  if (!isObject(v) || !isObject(v['mcpServers'])) return 'shape'
  return Object.values(v['mcpServers']).every(isObject) ? undefined : 'shape'
}

/** 서버 하나를 더하거나(server를 줌) 뺀(안 줌) .mcp.json의 글. 다른 항목은 그대로 둔다. 글이 맞는 모양이 아니면 undefined */
export function mcpFileWith(text: string, name: string, server?: Record<string, unknown>): string | undefined {
  if (mcpFileProblem(text)) return undefined
  const file = JSON.parse(text) as { mcpServers: Record<string, unknown> }
  // 키로 쓰는 이름이 객체의 바탕(__proto__ 등)을 건드리지 못하게 새 객체에 옮겨 담는다
  const servers: Record<string, unknown> = Object.create(null) as Record<string, unknown>
  for (const [k, v] of Object.entries(file.mcpServers)) if (k !== name) servers[k] = v
  if (server) servers[name] = server
  return `${JSON.stringify({ ...file, mcpServers: servers }, null, 2)}\n`
}

/** 양식에 적은 한 줄로 서버 설정을 만든다. 주소(http·https)면 원격 서버, 아니면 띄어 쓴 명령줄(이 컴퓨터에서 실행) */
export function mcpServerOf(line: string): Record<string, unknown> | undefined {
  const v = line.trim()
  if (!v) return undefined
  if (/^https?:\/\//i.test(v)) {
    try {
      return { type: 'http', url: new URL(v).toString() }
    } catch {
      return undefined
    }
  }
  const [command, ...args] = v.split(/\s+/)
  return { command, args }
}

/** .mcp.json의 글에서 서버들을 꺼낸다(이름이 맞는 것만). 읽히지 않으면 빈 것 */
export function mcpServersOf(text: string): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  if (mcpFileProblem(text)) return out
  const servers = (JSON.parse(text) as { mcpServers: Record<string, Record<string, unknown>> }).mcpServers
  for (const [name, v] of Object.entries(servers)) if (MCP_SERVER_NAME.test(name)) out[name] = v
  return out
}

// ---- 훅(hooks/hooks.json) ----
// 모양은 Claude Code 플러그인의 hooks.json: { "hooks": { "<사건>": [ { "matcher"?: "<도구 이름 정규식>", "hooks": [ { "type": "command", "command": "…", "timeout"?: 초 } ] } ] } }
// 앱의 양식은 명령 훅(type command)만 만든다. 다른 종류나 다른 키는 글로 고친 것이면 그대로 둔다.

/** 양식에서 고르는 사건(Claude Code의 훅 사건). 글로 고치면 다른 사건도 쓸 수 있다 */
export const HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop', 'SubagentStop', 'SessionStart', 'SessionEnd', 'Notification', 'PreCompact'] as const
/** 도구 이름으로 거르는(matcher) 사건 */
export const HOOK_TOOL_EVENTS: readonly string[] = ['PreToolUse', 'PostToolUse']
/** 사건 이름: 영문자로 시작하는 낱말 */
export const HOOK_EVENT_NAME = /^[A-Z][A-Za-z]{1,40}$/
/** 한 업무의 훅 수 한도(명령 하나가 1) */
export const MAX_HOOKS = 100
/** 명령 한 줄의 글자 수 한도 */
export const MAX_HOOK_COMMAND = 2000
/** 새 hooks.json의 처음 글 */
export const HOOKS_FILE_TEMPLATE = '{\n  "hooks": {}\n}\n'

/** 훅 하나(명령 훅). 화면의 목록과 복사·내보내기에 쓴다 */
export interface HookEntry {
  event: string
  /** 도구 이름 정규식(예: Bash, Edit|Write). 없으면 모든 도구 */
  matcher?: string
  command: string
  /** 초 */
  timeout?: number
}

/** hooks.json으로 쓸 글이 맞는 모양인가. 맞으면 undefined, 아니면 까닭(json: JSON이 아님, shape: 모양이 틀림, many: 너무 많음) */
export function hooksFileProblem(text: string): 'json' | 'shape' | 'many' | undefined {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return 'json'
  }
  if (!isObject(v) || !isObject(v['hooks'])) return 'shape'
  let n = 0
  for (const [event, groups] of Object.entries(v['hooks'])) {
    if (!HOOK_EVENT_NAME.test(event) || !Array.isArray(groups)) return 'shape'
    for (const g of groups) {
      if (!isObject(g) || !Array.isArray(g['hooks']) || (g['matcher'] !== undefined && typeof g['matcher'] !== 'string')) return 'shape'
      for (const h of g['hooks']) {
        if (!isObject(h) || typeof h['type'] !== 'string') return 'shape'
        if (h['type'] === 'command' && (typeof h['command'] !== 'string' || !h['command'].trim() || h['command'].length > MAX_HOOK_COMMAND)) return 'shape'
        if (h['timeout'] !== undefined && (typeof h['timeout'] !== 'number' || !(h['timeout'] > 0))) return 'shape'
        n++
      }
    }
  }
  return n > MAX_HOOKS ? 'many' : undefined
}

/** 글에서 명령 훅을 차례대로 꺼낸다. 읽히지 않으면 빈 것 */
export function hooksOf(text: string): HookEntry[] {
  if (hooksFileProblem(text)) return []
  const out: HookEntry[] = []
  const all = (JSON.parse(text) as { hooks: Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]> }).hooks
  for (const [event, groups] of Object.entries(all))
    for (const g of groups)
      for (const h of g.hooks)
        if (h['type'] === 'command') out.push({ event, ...(g.matcher ? { matcher: g.matcher } : {}), command: h['command'] as string, ...(typeof h['timeout'] === 'number' ? { timeout: h['timeout'] } : {}) })
  return out
}

/** 같은 훅인가(사건·거르기·명령이 같다) */
export const sameHook = (a: HookEntry, b: HookEntry): boolean => a.event === b.event && (a.matcher ?? '') === (b.matcher ?? '') && a.command === b.command

/** 훅 하나를 더하거나(add) 뺀(remove) 글. 다른 항목은 그대로 둔다. 글이 맞는 모양이 아니면 undefined */
export function hooksFileWith(text: string, change: { add: HookEntry } | { remove: HookEntry }): string | undefined {
  if (hooksFileProblem(text)) return undefined
  const file = JSON.parse(text) as Record<string, unknown> & { hooks: Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]> }
  // 사건 이름이 객체의 바탕(__proto__ 등)을 건드리지 못하게 새 객체에 옮겨 담는다
  const hooks: Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]> = Object.create(null) as Record<string, never>
  for (const [k, v] of Object.entries(file.hooks)) hooks[k] = v
  if ('add' in change) {
    const h = change.add
    if (!HOOK_EVENT_NAME.test(h.event) || !h.command.trim()) return undefined
    const groups = hooks[h.event] ?? []
    const handler = { type: 'command', command: h.command.trim(), ...(h.timeout ? { timeout: h.timeout } : {}) }
    const same = groups.find((g) => (g.matcher ?? '') === (h.matcher ?? ''))
    hooks[h.event] = same ? groups.map((g) => (g === same ? { ...g, hooks: [...g.hooks, handler] } : g)) : [...groups, { ...(h.matcher ? { matcher: h.matcher } : {}), hooks: [handler] }]
  } else {
    const h = change.remove
    // 같은 것이 여럿이면 처음 것 하나만 뺀다
    let gone = false
    const groups = (hooks[h.event] ?? [])
      .map((g) => {
        if (gone || (g.matcher ?? '') !== (h.matcher ?? '')) return g
        const at = g.hooks.findIndex((x) => x['type'] === 'command' && x['command'] === h.command)
        if (at < 0) return g
        gone = true
        return { ...g, hooks: g.hooks.filter((_, i) => i !== at) }
      })
      .filter((g) => g.hooks.length)
    if (groups.length) hooks[h.event] = groups
    else delete hooks[h.event]
  }
  return `${JSON.stringify({ ...file, hooks }, null, 2)}\n`
}

