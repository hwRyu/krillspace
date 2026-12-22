// 폴더의 에이전트 설정을 읽기 전용으로 본다: CLAUDE.md, .claude의 스킬·서브에이전트·명령·훅·권한, .mcp.json의 서버 이름.
// 이 컴퓨터 사용자의 ~/.claude(와 ~/.claude.json의 사용자 MCP 서버)도 함께 본다. Claude Code가 그 폴더에서 읽는 것과 같은 곳이다.
// 그 폴더의 CLAUDE.md·스킬·서브에이전트·명령과 MCP 서버 목록(.mcp.json)은 folderfiles.ts로 고친다. 사용자 것(~/.claude)과 훅·권한은 보이기만 한다. MCP 서버는 이름과 한 줄 설명(종류, 호스트나 프로그램 이름)만 준다. 훅은 사건 이름과 수만, MCP 서버는 이름만 보인다
// (명령줄·주소·환경 변수에 비밀 값이 들 수 있다). 파일 내용은 화면에만 가고 로그에는 남기지 않는다.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { FOLDER_FILE_NAME, hooksOf as hookEntries } from '../../shared/aifiles'
import type { AiInspect, AiInspectItem, AiOwnFiles } from '../../shared/api'

/** 한 종류에서 보이는 수, 읽는 파일 크기, 미리보기 길이 */
const MAX_ITEMS = 200
const MAX_FILE = 1024 * 1024
const PREVIEW = 4000
const MAX_DESC = 300

const readText = (path: string, max = MAX_FILE): string | undefined => {
  try {
    const st = statSync(path)
    if (!st.isFile() || st.size > max) return undefined
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

const readJson = (path: string, max = MAX_FILE): Record<string, unknown> | undefined => {
  const t = readText(path, max)
  if (t === undefined) return undefined
  try {
    const v: unknown = JSON.parse(t)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir).sort().slice(0, MAX_ITEMS * 2)
  } catch {
    return []
  }
}

/** 머리말(--- ... ---)의 name·description·argument-hint. 한 줄 값만 읽는다 */
export function frontmatter(text: string): { name?: string; description?: string; hint?: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return {}
  const out: Record<string, string> = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(name|description|argument-hint):\s*(.*)$/.exec(line)
    if (kv) out[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '')
  }
  return { name: out['name'] || undefined, description: out['description'] ? out['description'].slice(0, MAX_DESC) : undefined, ...(out['argument-hint'] ? { hint: out['argument-hint'].slice(0, 80) } : {}) }
}

function claudeMd(path: string): AiInspect['claudeMd'] {
  const t = readText(path)
  return t === undefined ? undefined : { chars: t.length, preview: t.slice(0, PREVIEW) }
}

function skills(dir: string, scope: AiInspectItem['scope']): AiInspectItem[] {
  const out: AiInspectItem[] = []
  for (const name of list(join(dir, 'skills'))) {
    const t = readText(join(dir, 'skills', name, 'SKILL.md'))
    if (t === undefined) continue
    const fm = frontmatter(t)
    out.push({ name: fm.name ?? name, description: fm.description, scope, ...(scope !== 'user' && FOLDER_FILE_NAME.test(name) ? { key: name } : {}) })
    if (out.length >= MAX_ITEMS) break
  }
  return out
}

/** agents·commands: 폴더 안의 .md(명령은 한 단계 아래 폴더까지, 이름은 폴더:이름) */
function mdItems(dir: string, scope: AiInspectItem['scope'], nested: boolean): AiInspectItem[] {
  const out: AiInspectItem[] = []
  const walk = (d: string, prefix: string, depth: number) => {
    for (const name of list(d)) {
      if (out.length >= MAX_ITEMS) return
      const p = join(d, name)
      if (name.endsWith('.md')) {
        const t = readText(p)
        if (t === undefined) continue
        const fm = frontmatter(t)
        const base = basename(name, '.md')
        out.push({ name: fm.name ?? `${prefix}${base}`, description: fm.description, ...(fm.hint ? { hint: fm.hint } : {}), scope, ...(scope !== 'user' && !prefix && FOLDER_FILE_NAME.test(base) ? { key: base } : {}) })
      } else if (nested && depth === 0) {
        try {
          if (statSync(p).isDirectory()) walk(p, `${name}:`, 1)
        } catch {
          // 읽지 못하는 항목은 건너뛴다
        }
      }
    }
  }
  walk(dir, '', 0)
  return out
}

function settingsOf(dir: string): Record<string, unknown>[] {
  return [readJson(join(dir, 'settings.json')), readJson(join(dir, 'settings.local.json'))].filter((x): x is Record<string, unknown> => !!x)
}

function hooksOf(all: Record<string, unknown>[], scope: AiInspectItem['scope']): AiInspect['hooks'] {
  const count = new Map<string, number>()
  for (const s of all) {
    const h = s['hooks']
    if (!h || typeof h !== 'object' || Array.isArray(h)) continue
    for (const [event, v] of Object.entries(h as Record<string, unknown>)) {
      if (!Array.isArray(v)) continue
      const n = v.reduce((sum: number, m) => sum + (m && typeof m === 'object' && Array.isArray((m as { hooks?: unknown }).hooks) ? (m as { hooks: unknown[] }).hooks.length : 1), 0)
      count.set(event.slice(0, 60), (count.get(event) ?? 0) + n)
    }
  }
  return [...count].slice(0, MAX_ITEMS).map(([event, n]) => ({ event, count: n, scope }))
}

function permsOf(all: Record<string, unknown>[]): { allow: number; deny: number } {
  let allow = 0
  let deny = 0
  for (const s of all) {
    const p = s['permissions'] as { allow?: unknown; deny?: unknown } | undefined
    if (Array.isArray(p?.allow)) allow += p.allow.length
    if (Array.isArray(p?.deny)) deny += p.deny.length
  }
  return { allow, deny }
}

function mcpNames(file: string, scope: AiInspectItem['scope']): AiInspect['mcp'] {
  // ~/.claude.json은 프로젝트 기록까지 들어 커질 수 있다
  const s = readJson(file, scope === 'user' ? 32 * MAX_FILE : MAX_FILE)?.['mcpServers']
  if (!s || typeof s !== 'object' || Array.isArray(s)) return []
  return Object.entries(s)
    .slice(0, MAX_ITEMS)
    .map(([name, v]) => {
      const description = mcpAbout(v)
      return { name: name.slice(0, 80), scope, ...(description ? { description } : {}) }
    })
}

/** 서버 한 줄 설명: 원격이면 종류와 호스트, 이 컴퓨터에서 띄우면 프로그램 이름만. 인자·경로·환경 변수·주소의 뒷부분은 비밀 값이 들 수 있어 넣지 않는다 */
function mcpAbout(v: unknown): string | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const s = v as Record<string, unknown>
  if (typeof s['url'] === 'string') {
    const type = typeof s['type'] === 'string' && /^[a-z]{1,12}$/.test(s['type']) ? s['type'] : 'http'
    try {
      return `${type} · ${new URL(s['url']).host}`.slice(0, 120)
    } catch {
      return type
    }
  }
  if (typeof s['command'] === 'string' && s['command']) return `stdio · ${basename(s['command'])}`.slice(0, 120)
  return undefined
}

/** Claude Code가 도구 이름(mcp__이름__도구)에 그대로 쓰는 서버 이름. 이 모양이 아니면 허락 목록에 넣지 않는다(명령줄 인자로 간다) */
const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const MAX_MCP = 50

/**
 * 그 폴더에서 Claude Code가 연결하는 MCP 서버의 이름: 폴더의 .mcp.json, 사용자 설정(~/.claude.json)의 것, 그 폴더에만 둔 것(같은 파일의 projects).
 * 앱 자신의 이름(krillspace)은 뺀다: 폴더의 서버가 앱 도구인 척하지 못한다.
 */
export function folderMcpServers(folder: string, home: string): string[] {
  const names = new Set<string>()
  const add = (v: unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return
    for (const k of Object.keys(v).slice(0, MAX_ITEMS)) if (MCP_NAME.test(k) && !k.includes('__') && k.toLowerCase() !== 'krillspace') names.add(k)
  }
  add(readJson(join(folder, '.mcp.json'))?.['mcpServers'])
  const user = existsSync(join(home, '.claude.json')) ? readJson(join(home, '.claude.json'), 32 * MAX_FILE) : undefined
  add(user?.['mcpServers'])
  const projects = user?.['projects']
  if (projects && typeof projects === 'object' && !Array.isArray(projects) && Object.hasOwn(projects, folder)) add(((projects as Record<string, unknown>)[folder] as { mcpServers?: unknown } | undefined)?.mcpServers)
  return [...names].slice(0, MAX_MCP)
}

/** folder: 볼 폴더(그 이름만 결과에 넣는다), home: 이 컴퓨터 사용자의 홈 폴더 */
/** 업무의 저장소(노트 폴더 안, own.ts)에 있는 것. 모두 앱에서 고친다 */
/** 플러그인이 더하는 폴더(Claude Code 플러그인 모양)의 스킬·서브에이전트·명령 */
export function inspectPluginDir(dir: string): Pick<AiOwnFiles, 'skills' | 'agents' | 'commands'> {
  return { skills: skills(dir, 'plugin'), agents: mdItems(join(dir, 'agents'), 'plugin', false), commands: mdItems(join(dir, 'commands'), 'plugin', false) }
}

export function inspectStore(store: string): AiOwnFiles {
  return {
    claudeMd: claudeMd(join(store, 'CLAUDE.md')),
    skills: skills(store, 'own'),
    agents: mdItems(join(store, 'agents'), 'own', false),
    commands: mdItems(join(store, 'commands'), 'own', false),
    mcp: mcpNames(join(store, 'mcp.json'), 'own'),
    // 이 업무의 훅(명령 훅만. 화면이 목록과 빼기에 쓴다)
    hooks: hookEntries(readText(join(store, 'hooks', 'hooks.json')) ?? ''),
  }
}

export function inspectFolder(folder: string, home: string): AiInspect {
  const proj = join(folder, '.claude')
  const user = join(home, '.claude')
  const projSettings = settingsOf(proj)
  const userSettings = settingsOf(user)
  const perms = permsOf([...projSettings, ...userSettings])
  return {
    folder: basename(folder) || folder,
    claudeMd: claudeMd(join(folder, 'CLAUDE.md')) ?? claudeMd(join(proj, 'CLAUDE.md')),
    userClaudeMd: claudeMd(join(user, 'CLAUDE.md')),
    skills: [...skills(proj, 'project'), ...skills(user, 'user')],
    agents: [...mdItems(join(proj, 'agents'), 'project', false), ...mdItems(join(user, 'agents'), 'user', false)],
    commands: [...mdItems(join(proj, 'commands'), 'project', true), ...mdItems(join(user, 'commands'), 'user', true)],
    hooks: [...hooksOf(projSettings, 'project'), ...hooksOf(userSettings, 'user')],
    mcp: [...mcpNames(join(folder, '.mcp.json'), 'project'), ...(existsSync(join(home, '.claude.json')) ? mcpNames(join(home, '.claude.json'), 'user') : [])],
    permissions: perms,
  }
}
