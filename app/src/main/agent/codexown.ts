// 업무에 추가한 MCP 서버·스킬·서브에이전트·슬래시 명령·훅을 Codex에 넣는 모양으로 바꾼다(Claude Code에는 --mcp-config와 --plugin-dir로 그대로 준다).
// - MCP 서버: thread/start·thread/resume의 config.mcp_servers. 표준 입력으로 주므로 비밀(env, 헤더)이 명령줄에 실리지 않는다.
// - 스킬: skills/extraRoots/set에 그 폴더를 준다. Codex에는 플러그인 앞머리가 없어 이름만으로 보인다.
// - 서브에이전트: 파일 하나가 config.agents의 역할 하나. 본문은 이 실행에만 쓰는 TOML 파일로 준다.
// - 슬래시 명령: Codex에 없는 것이라, 이름과 파일 자리를 맡길 글에 적어 그 파일을 따르게 한다.
// - 훅: 같은 hooks 모양을 config.hooks로 준다. Codex는 처음 보는 훅을 지문(trusted_hash)이 맞을 때만 돌리므로,
//   같은 내용을 이 실행의 임시 폴더에 두고 hooks/list로 지문을 받아 이 대화에만 넣는다. 사용자의 ~/.codex는 고치지 않는다.
// 파일 내용과 경로는 로그에 넣지 않는다.

import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hooksFileProblem, MAX_FOLDER_FILE, MCP_SERVER_NAME } from '../../shared/aifiles'
import { frontmatter } from '../ai/inspect'

const MAX_ITEMS = 100
/** Codex가 아는 사건. 그 밖의 것(Notification 등)은 넣지 않는다 */
export const CODEX_HOOK_EVENTS: readonly string[] = ['PreToolUse', 'PostToolUse', 'PermissionRequest', 'PreCompact', 'PostCompact', 'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'SubagentStart', 'SubagentStop', 'Stop']

interface HookGroup {
  matcher?: string
  hooks: { type: 'command'; command: string; timeout?: number }[]
}

export interface CodexOwn {
  /** thread/start·thread/resume의 config(훅의 지문은 아직 없음) */
  config: Record<string, unknown>
  skillRoots: string[]
  hooks: Record<string, HookGroup[]>
  /** 훅의 지문을 물어볼 폴더(훅이 있을 때만). 이 폴더만 믿는 폴더로 준다 */
  hookDir?: string
  /** 맡길 글에 붙일 안내. 없으면 빈 글 */
  note: string
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

const read = (path: string): string | undefined => {
  try {
    const st = statSync(path)
    return st.isFile() && st.size <= MAX_FOLDER_FILE * 4 ? readFileSync(path, 'utf8') : undefined
  } catch {
    return undefined
  }
}

const mdFiles = (dir: string): string[] => {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.md') && !f.startsWith('.')).sort().slice(0, MAX_ITEMS)
  } catch {
    return []
  }
}

/** Claude Code의 설정처럼 ${이름}과 ${이름:-기본값}을 환경 변수로 채운다. 없는 이름은 그대로 둔다 */
const expand = (s: string, env: Record<string, string>): string => s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (all, name: string, def?: string) => env[name] ?? def ?? all)

/**
 * Claude Code 모양의 MCP 서버 → Codex의 mcp_servers. 앱의 서버 이름(krillspace)과 SSE 서버(Codex가 잇지 못함)는 뺀다.
 * 업무에 추가한 서버의 도구는 Claude Code에서처럼 묻지 않고 쓴다. 계획만 모드에서는 읽기만 한다고 밝힌 도구만 된다
 */
export function codexMcp(own: Record<string, unknown>, env: Record<string, string>, plan = false): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  const texts = (v: unknown): Record<string, string> | undefined => {
    if (!isObject(v)) return undefined
    const e = Object.entries(v).filter((x): x is [string, string] => typeof x[1] === 'string')
    return e.length ? Object.fromEntries(e.map(([k, x]) => [k, expand(x, env)])) : undefined
  }
  for (const [name, v] of Object.entries(own)) {
    if (!MCP_SERVER_NAME.test(name) || name === 'krillspace' || !isObject(v)) continue
    const common = { enabled: true, default_tools_approval_mode: plan ? 'writes' : 'approve' }
    if (typeof v.url === 'string' && v.type !== 'sse') {
      const headers = texts(v.headers)
      out[name] = { url: expand(v.url, env), ...(headers ? { http_headers: headers } : {}), ...common }
    } else if (typeof v.command === 'string' && v.command.trim()) {
      const args = Array.isArray(v.args) ? v.args.filter((a): a is string => typeof a === 'string').map((a) => expand(a, env)) : []
      const vars = texts(v.env)
      out[name] = { command: expand(v.command, env), args, ...(vars ? { env: vars } : {}), ...common }
    }
  }
  return out
}

/** TOML의 큰따옴표 글. JSON의 글과 같은 규칙이고 DEL과 짝 없는 서로게이트만 다르다 */
const toml = (s: string): string => JSON.stringify(s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd')).replace(/\x7f/g, '\\u007f')

/** 머리말의 tools(쉼표로 나눈 한 줄 또는 목록). 적지 않았으면 undefined */
function toolsOf(text: string): string[] | undefined {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]
  const m = head && /^tools:[ \t]*(.*(?:\r?\n[ \t]*-[ \t]+.*)*)/m.exec(head)
  if (!m) return undefined
  const list = m[1].split(/[,\n]/).map((x) => x.replace(/^\s*-\s+/, '').replace(/[[\]"'\r]/g, '').trim()).filter(Boolean)
  return list.length ? list : undefined
}

/** 서브에이전트 파일 하나 → Codex의 역할 파일(TOML). 쓰는 도구가 하나도 없으면 읽기만 되게 한다. 모델 이름(sonnet 등)은 Codex에 없어 옮기지 않는다 */
export function codexAgentToml(name: string, text: string): { description: string; toml: string } {
  const fm = frontmatter(text)
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()
  const description = fm.description ?? name
  const tools = toolsOf(text)
  const readOnly = !!tools && !tools.some((x) => /^(\*|Bash|Edit|Write|MultiEdit|NotebookEdit)/.test(x))
  return {
    description,
    toml: `name = ${toml(name)}\ndescription = ${toml(description)}\n${readOnly ? 'sandbox_mode = "read-only"\n' : ''}developer_instructions = ${toml(body || description)}\n`,
  }
}

/**
 * 업무의 것을 Codex에 넣을 준비를 한다. dir은 이 실행에만 쓰는 폴더(실행이 끝나면 부르는 쪽이 지운다).
 * pluginDirs는 Claude Code 플러그인 모양의 폴더들: 기본 업무, 이 업무, 플러그인 차례. 같은 이름의 서브에이전트는 이 업무의 것이 앞선다
 */
export function codexOwn(o: { ownMcp?: Record<string, unknown>; pluginDirs?: string[]; env: Record<string, string>; dir: string; plan?: boolean }): CodexOwn {
  const config: Record<string, unknown> = {}
  const mcp = codexMcp(o.ownMcp ?? {}, o.env, o.plan)
  if (Object.keys(mcp).length) config.mcp_servers = mcp
  const skillRoots: string[] = []
  const hooks: Record<string, HookGroup[]> = {}
  const agents: Record<string, { description: string; config_file: string }> = {}
  const commands: { name: string; file: string; description?: string }[] = []
  const packs = (o.pluginDirs ?? []).map((dir) => {
    let name = 'plugin'
    try {
      const v = JSON.parse(read(join(dir, '.claude-plugin', 'plugin.json')) ?? '{}') as { name?: unknown }
      if (typeof v.name === 'string' && v.name) name = v.name
    } catch {
      // 이름을 모르면 그대로
    }
    return { dir, name }
  })
  packs.sort((a, b) => Number(b.name === 'krillspace') - Number(a.name === 'krillspace'))
  for (const p of packs) {
    const skills = join(p.dir, 'skills')
    if (existsSync(skills)) skillRoots.push(skills)
    for (const f of mdFiles(join(p.dir, 'agents'))) {
      const text = read(join(p.dir, 'agents', f))
      if (text === undefined) continue
      const base = f.slice(0, -3)
      const name = agents[base] ? `${p.name}_${base}` : base
      const a = codexAgentToml(name, text)
      const file = join(o.dir, 'agents', `${Object.keys(agents).length}.toml`)
      mkdirSync(join(o.dir, 'agents'), { recursive: true })
      writeFileSync(file, a.toml, { mode: 0o600 })
      agents[name] = { description: a.description, config_file: file }
    }
    for (const f of mdFiles(join(p.dir, 'commands'))) {
      const file = join(p.dir, 'commands', f)
      commands.push({ name: f.slice(0, -3), file, description: frontmatter(read(file) ?? '').description })
    }
    const text = read(join(p.dir, 'hooks', 'hooks.json'))
    if (text === undefined || hooksFileProblem(text)) continue
    const all = (JSON.parse(text) as { hooks: Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]> }).hooks
    for (const [event, groups] of Object.entries(all)) {
      if (!CODEX_HOOK_EVENTS.includes(event)) continue
      for (const g of groups) {
        const list = g.hooks
          .filter((h) => h['type'] === 'command')
          .map((h) => ({ type: 'command' as const, command: (h['command'] as string).split('${CLAUDE_PLUGIN_ROOT}').join(p.dir), ...(typeof h['timeout'] === 'number' ? { timeout: Math.max(1, Math.round(h['timeout'])) } : {}) }))
        if (list.length) (hooks[event] ??= []).push({ ...(g.matcher ? { matcher: g.matcher } : {}), hooks: list })
      }
    }
  }
  if (Object.keys(agents).length) config.agents = agents
  let hookDir: string | undefined
  if (Object.keys(hooks).length) {
    mkdirSync(join(o.dir, 'hooks', '.codex'), { recursive: true })
    writeFileSync(join(o.dir, 'hooks', '.codex', 'hooks.json'), JSON.stringify({ hooks }), { mode: 0o600 })
    hookDir = realpathSync(join(o.dir, 'hooks'))
  }
  const note: string[] = []
  if (skillRoots.length || Object.keys(agents).length) note.push('In this session the skills and subagents above are loaded by their plain names, without the prefix.')
  if (Object.keys(agents).length) note.push(`Subagent types added for this project: ${Object.keys(agents).map((x) => `"${x}"`).join(', ')}. Use one when its description fits or the user names it.`)
  if (commands.length)
    note.push(
      'Slash commands the user keeps for this project. When the request starts with one of them (with or without a prefix like "krillspace:"), read that file and follow it, putting the rest of the request where it says $ARGUMENTS:',
      commands.slice(0, MAX_ITEMS).map((c) => `- /${c.name}${c.description ? ` (${c.description})` : ''}: ${c.file}`).join('\n'),
    )
  return { config, skillRoots, hooks, ...(hookDir ? { hookDir } : {}), note: note.join('\n\n') }
}

/**
 * hooks/list의 답에서 이 실행의 훅 지문을 꺼내 config.hooks를 만든다(훅 + state). 지문을 하나도 못 받으면 undefined.
 * 같은 훅이 대화의 설정으로 들어가면 자리 이름만 바뀐다: <파일>:<사건>:<묶음>:<번호> → /<session-flags>/config.toml:…
 */
export function codexHookConfig(hooks: CodexOwn['hooks'], hookDir: string, result: unknown): Record<string, unknown> | undefined {
  const state: Record<string, { trusted_hash: string }> = {}
  const data = isObject(result) && Array.isArray(result.data) ? result.data : []
  for (const entry of data) {
    if (!isObject(entry) || !Array.isArray(entry.hooks)) continue
    for (const h of entry.hooks) {
      if (!isObject(h) || typeof h.key !== 'string' || typeof h.currentHash !== 'string' || typeof h.sourcePath !== 'string') continue
      // 사용자의 다른 훅(~/.codex 등)은 건드리지 않는다
      if (!h.sourcePath.startsWith(hookDir)) continue
      const at = /:[a-z_]+:\d+:\d+$/.exec(h.key)?.[0]
      if (at) state[`/<session-flags>/config.toml${at}`] = { trusted_hash: h.currentHash }
    }
  }
  return Object.keys(state).length ? { ...hooks, state } : undefined
}
