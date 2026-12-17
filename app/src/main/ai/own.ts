// 업무의 AI 설정 저장소: 노트 폴더 안 .krillspace/ai/<업무 ID>/ (점으로 시작해 노트 목록에는 보이지 않는다).
// 업무의 스킬·서브에이전트·슬래시 명령·CLAUDE.md·연결할 MCP 서버 목록을 여기에 두고, 작업 폴더에는 쓰지 않는다.
// 저장소는 Claude Code 플러그인 모양이라(skills/·agents/·commands/, .claude-plugin/plugin.json) 실행할 때 --plugin-dir로 그대로 넣어 준다.
// 플러그인으로 들어간 스킬·명령·서브에이전트는 이름 앞에 플러그인 이름이 붙는다(krillspace:이름. 기본 업무의 것은 krillspace-all:이름).
// MCP 서버 목록(mcp.json)은 플러그인 자리에 두지 않고 실행마다 앱의 연결 설정 파일에 합쳐 준다(--mcp-config. 서버 이름이 그대로 간다).
// CLAUDE.md는 지시문에 덧붙인다(compose.ts). 작업 폴더의 것은 Claude Code가 스스로 읽으므로 넣어 주지 않는다.
// 파일 내용과 경로는 로그에 넣지 않는다.

import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAX_FOLDER_FILE, MCP_SERVER_NAME } from '../../shared/aifiles'
import { AppError } from '../../shared/codes'
import { fileKeys, storeRoot } from './folderfiles'

/** 저장소 폴더 이름으로 쓰는 업무 ID */
const STORE_ID = /^[A-Za-z0-9_-]{1,64}$/
/** 넣어 줄 때의 플러그인 이름: 그 업무의 것, 기본 업무의 것(모든 업무에 함께 들어간다) */
export const OWN_PLUGIN = 'krillspace'
export const OWN_PLUGIN_ALL = 'krillspace-all'
/** 한 업무에서 넣어 주는 MCP 서버 수 */
export const MAX_OWN_MCP = 50

export function storeDir(notesDir: string, projectId: string): string {
  if (!STORE_ID.test(projectId)) throw new AppError('CORE-0002', { field: 'project' })
  return join(notesDir, '.krillspace', 'ai', projectId)
}

const readSmall = (path: string, max: number): string | undefined => {
  try {
    const st = statSync(path)
    return st.isFile() && st.size <= max ? readFileSync(path, 'utf8') : undefined
  } catch {
    return undefined
  }
}

/** 저장소의 MCP 서버 목록에서 넣어 줄 것만: 이름이 맞고 앱 자신의 이름(krillspace)이 아닌 것 */
export function ownMcpServers(store: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const text = readSmall(join(store, 'mcp.json'), MAX_FOLDER_FILE * 4)
  if (text === undefined) return out
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return out
  }
  const servers = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>)['mcpServers'] : undefined
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return out
  for (const [name, s] of Object.entries(servers)) {
    if (Object.keys(out).length >= MAX_OWN_MCP) break
    if (!MCP_SERVER_NAME.test(name) || name.includes('__') || name.toLowerCase() === 'krillspace') continue
    if (s && typeof s === 'object' && !Array.isArray(s)) out[name] = s
  }
  return out
}

/** 실행에 넣어 줄 한 업무의 것 */
export interface OwnRun {
  /** 스킬·서브에이전트·명령이 있으면 그 저장소(--plugin-dir) */
  pluginDir?: string
  /** 넣어 줄 MCP 서버(이름 → 설정) */
  mcp: Record<string, unknown>
  /** 저장소의 CLAUDE.md */
  claudeMd?: string
  /** 플러그인으로 들어가는 것의 표(skill:이름 등) */
  keys: string[]
}

/**
 * 그 업무의 저장소에서 실행에 넣어 줄 것을 모은다. 스킬·서브에이전트·명령이 있으면 플러그인 설명서(.claude-plugin/plugin.json)를 맞춰 둔다.
 * 저장소가 없으면 빈 것을 준다.
 */
export function ownRun(store: string, plugin: string): OwnRun {
  let keys: string[] = []
  try {
    keys = [...fileKeys(storeRoot(store))].filter((k) => k !== 'claude')
  } catch {
    keys = []
  }
  let pluginDir: string | undefined
  if (keys.length) {
    try {
      ensurePlugin(store, plugin)
      pluginDir = store
    } catch {
      // 설명서를 쓰지 못하면 플러그인 없이 돈다(MCP 서버와 CLAUDE.md는 그대로 넣는다)
      pluginDir = undefined
    }
  }
  const claudeMd = readSmall(join(store, 'CLAUDE.md'), MAX_FOLDER_FILE * 4)?.slice(0, MAX_FOLDER_FILE)
  return { ...(pluginDir ? { pluginDir } : {}), mcp: ownMcpServers(store), ...(claudeMd?.trim() ? { claudeMd } : {}), keys: pluginDir ? keys : [] }
}

/** 플러그인 설명서: 이름만 맞으면 그대로 둔다 */
export function ensurePlugin(store: string, name: string): void {
  const file = join(store, '.claude-plugin', 'plugin.json')
  const text = readSmall(file, 64 * 1024)
  if (text !== undefined) {
    try {
      if ((JSON.parse(text) as { name?: unknown }).name === name) return
    } catch {
      // 읽히지 않으면 다시 쓴다
    }
  }
  mkdirSync(join(store, '.claude-plugin'), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ name, description: 'Skills, subagents and commands of a Krillspace project. Managed by Krillspace: edit them in the app.', version: '1.0.0' }, null, 2)}\n`, 'utf8')
}
