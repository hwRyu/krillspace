// 플러그인이 업무의 AI에게 더하는 것(설명서 spec 5의 ai): 스킬·서브에이전트·명령, 지침, 연결할 MCP 서버, 훅(spec 9, ai.dir/hooks/hooks.json, ai.hooks 권한).
// 이 플러그인을 쓰는 업무로 돌 때만 넣는다(ai/module.ts의 prepare, 터미널은 index.ts의 termOwn).
// 스킬 등은 설치 폴더를 고치지 않으려고(서명·파일 확인) 앱 데이터 폴더의 사본에 Claude Code 플러그인 설명서를 붙여 --plugin-dir로 넣는다.
// 그 이름은 플러그인 ID라 에이전트에게는 "<플러그인 ID>:<이름>"으로 보인다. 파일 내용과 경로는 로그에 넣지 않는다.

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { hooksFileProblem, hooksOf, MAX_FOLDER_FILE, type HookEntry } from '../../shared/aifiles'
import type { AiInspectItem } from '../../shared/api'
import { t } from '../../shared/i18n'
import { fillVars, varRefs, type PluginAiInfo } from '../../shared/plugins'
import { inspectPluginDir } from '../ai/inspect'
import type { Manifest } from './manifest'

/** 한 업무에 넣는 플러그인 하나의 것 */
export interface PluginAiPack {
  id: string
  name: string
  /** 스킬·서브에이전트·명령이 있으면 그 사본(--plugin-dir) */
  pluginDir?: string
  /** 지침(앞부분 MAX_FOLDER_FILE자) */
  instructions?: string
  /** 연결할 MCP 서버(이름 → 설정). ${PLUGIN_DIR}은 설치 폴더로, command가 node면 앱에 든 Node로 바꿨다 */
  mcp: Record<string, unknown>
  skills: AiInspectItem[]
  agents: AiInspectItem[]
  commands: AiInspectItem[]
  /** 훅(spec 9): ai.dir/hooks/hooks.json의 명령 훅. 명령은 적힌 그대로(${PLUGIN_DIR}을 바꾸기 전) */
  hooks: HookEntry[]
  /** 꼭 넣어야 하는 변수가 비어 이번에 빼 둔 MCP 서버와 그 변수 이름(spec 8) */
  missing?: { server: string; vars: string[] }[]
  /** 설명서에 적힌 MCP 서버 모두(빠진 것 포함): 로컬·원격, 쓰는 변수 */
  servers?: { name: string; kind: 'local' | 'remote'; vars: string[] }[]
}

/** 업무의 변수 값(spec 8): 이름 → 값. 넣지 않았으면 undefined */
export type VarLookup = (name: string) => string | undefined

/** 플러그인 폴더 안의 사본 자리에 쓰지 않는 이름: 앱이 보관하는 업무 설정의 플러그인 이름(ai/own.ts) */
const RESERVED = new Set(['krillspace'])

const files = (dir: string): string[] => {
  const out: string[] = []
  const walk = (d: string, depth: number) => {
    if (depth > 6 || out.length > 2000) return
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p, depth + 1)
      else if (e.isFile()) out.push(p)
    }
  }
  walk(dir, 0)
  return out
}

/** 플러그인 폴더 안 훅 파일의 자리(ai.dir 아래). Claude Code 플러그인과 같은 자리 */
export const PLUGIN_HOOKS_FILE = 'hooks/hooks.json'

/**
 * 설치하기 전에 훅 파일을 본다(spec 9). 없거나 맞으면 undefined.
 * permission: ai.hooks 권한 없이 훅 파일이 있음. json·shape·many: hooksFileProblem과 같음
 */
export function pluginHooksProblem(root: string, manifest: Manifest): 'permission' | 'json' | 'shape' | 'many' | undefined {
  if (!manifest.ai?.dir) return undefined
  const file = join(root, manifest.ai.dir, PLUGIN_HOOKS_FILE)
  if (!existsSync(file)) return undefined
  if (!manifest.permissions.includes('ai.hooks')) return 'permission'
  return hooksFileProblem(readFileSync(file, 'utf8'))
}

/** 훅 명령의 ${PLUGIN_DIR}을 설치 폴더로 바꾼 hooks.json 글(경로에 \\가 있어도 JSON이 깨지지 않게 읽어서 바꾼다) */
export function resolveHooksFile(text: string, root: string): string {
  const v = JSON.parse(text) as { hooks: Record<string, { hooks: Record<string, unknown>[] }[]> }
  for (const groups of Object.values(v.hooks))
    for (const g of groups) for (const h of g.hooks) if (typeof h['command'] === 'string') h['command'] = h['command'].split('${PLUGIN_DIR}').join(root)
  return `${JSON.stringify(v, null, 2)}\n`
}

/** 사본이 원본과 같은지 볼 표: 파일마다 상대 경로, 크기, 고친 시각 */
const stampOf = (dir: string): string =>
  files(dir)
    .map((f) => {
      const st = statSync(f)
      return `${relative(dir, f)}:${st.size}:${Math.floor(st.mtimeMs)}`
    })
    .sort()
    .join('\n')

/** 원본(설치 폴더의 ai.dir)을 사본 자리에 맞춘다. hooks를 주면(ai.hooks 권한이 있을 때) 그 글을 hooks/hooks.json으로 둔다. 바뀌지 않았으면 그대로 둔다. 사본 폴더를 돌려준다 */
export function syncCopy(src: string, dest: string, id: string, version: string, hooks?: string): string {
  const stamp = `${version}\n${stampOf(src)}\nhooks:${hooks ?? ''}`
  const stampFile = join(dest, '.krillspace-stamp')
  if (existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp) return dest
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  for (const sub of ['skills', 'agents', 'commands']) if (existsSync(join(src, sub))) cpSync(join(src, sub), join(dest, sub), { recursive: true, dereference: false })
  if (hooks) {
    mkdirSync(join(dest, 'hooks'), { recursive: true })
    writeFileSync(join(dest, PLUGIN_HOOKS_FILE), hooks)
  }
  mkdirSync(join(dest, '.claude-plugin'), { recursive: true })
  writeFileSync(join(dest, '.claude-plugin', 'plugin.json'), `${JSON.stringify({ name: id, description: 'Skills, subagents, commands and hooks from a Krillspace plugin. Managed by Krillspace.', version }, null, 2)}\n`)
  writeFileSync(stampFile, stamp)
  return dest
}

/**
 * MCP 서버 설정의 ${PLUGIN_DIR}을 바꾸고, command가 node면 앱에 든 Node(ELECTRON_RUN_AS_NODE)로 띄운다.
 * vars를 주면 ${var:<이름>}을 그 업무의 값으로 채운다(spec 8. 어느 자리에 어느 변수를 쓰는지는 설치할 때 확인했다)
 */
export function resolveServer(server: Record<string, unknown>, root: string, node: string, vars?: VarLookup): Record<string, unknown> {
  const sub = (v: string) => {
    const dirred = v.split('${PLUGIN_DIR}').join(root)
    return vars ? fillVars(dirred, vars) : dirred
  }
  if (typeof server['command'] !== 'string') {
    const headers = server['headers'] as Record<string, string> | undefined
    return { ...server, url: sub(String(server['url'])), ...(headers ? { headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, sub(v)])) } : {}) }
  }
  const args = ((server['args'] as string[] | undefined) ?? []).map(sub)
  const env = Object.fromEntries(Object.entries((server['env'] as Record<string, string> | undefined) ?? {}).map(([k, v]) => [k, sub(v)]))
  const isNode = server['command'] === 'node'
  return {
    command: isNode ? node : sub(server['command']),
    args,
    ...(isNode || Object.keys(env).length ? { env: { ...env, ...(isNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}) } } : {}),
  }
}

/** 서버 설정에 쓰인 변수 이름들 */
function serverVars(server: Record<string, unknown>): string[] {
  const texts = [server['url'], server['command'], ...((server['args'] as unknown[] | undefined) ?? []), ...Object.values((server['headers'] as Record<string, unknown> | undefined) ?? {}), ...Object.values((server['env'] as Record<string, unknown> | undefined) ?? {})]
  return [...new Set(texts.flatMap((x) => (typeof x === 'string' ? varRefs(x) : [])))]
}

/**
 * 설치한 플러그인 하나가 업무의 AI에게 더하는 것을 모은다. granted는 허락한 권한(ai.extend 없으면 스킬·지침, ai.mcp 없으면 서버를 넣지 않는다).
 * cache는 사본을 둘 자리(없으면 사본을 만들지 않고 목록만: 설치 전에 보여 줄 때), node는 command가 node일 때 쓸 실행 파일
 */
export function aiPack(o: { id: string; manifest: Manifest; root: string; granted: readonly string[]; cache?: string; node: string; vars?: VarLookup }): PluginAiPack | undefined {
  const ai = o.manifest.ai
  if (!ai || RESERVED.has(o.id)) return undefined
  const extend = o.granted.includes('ai.extend')
  const out: PluginAiPack = { id: o.id, name: o.manifest.name, mcp: {}, skills: [], agents: [], commands: [], hooks: [] }
  if (extend && ai.dir) {
    const src = join(o.root, ai.dir)
    if (existsSync(src) && statSync(src).isDirectory()) {
      const found = inspectPluginDir(src)
      // 훅은 ai.hooks 권한이 있고 파일이 맞을 때만(틀린 파일은 설치할 때 막았다. 그 뒤에 바뀌었으면 넣지 않는다)
      const hooksFile = join(src, PLUGIN_HOOKS_FILE)
      const hooksText = o.granted.includes('ai.hooks') && existsSync(hooksFile) ? readFileSync(hooksFile, 'utf8') : undefined
      const hooks = hooksText && !hooksFileProblem(hooksText) ? hooksOf(hooksText) : []
      if (found.skills.length || found.agents.length || found.commands.length || hooks.length) {
        if (o.cache) out.pluginDir = syncCopy(src, join(o.cache, o.id), o.id, o.manifest.version, hooks.length ? resolveHooksFile(hooksText!, o.root) : undefined)
        out.skills = found.skills
        out.agents = found.agents
        out.commands = found.commands
        out.hooks = hooks
      }
    }
  }
  if (extend && ai.instructions) {
    try {
      const raw = readFileSync(join(o.root, ai.instructions), 'utf8').slice(0, MAX_FOLDER_FILE)
      // 비밀이 아닌 변수만 채운다(비밀 변수는 설치할 때 막았다). 꼭 넣어야 하는데 비어 있으면 그렇다고 적는다
      const text = o.vars ? fillVars(raw, (n) => o.vars!(n) ?? (o.manifest.vars?.[n] && !o.manifest.vars[n]!.optional ? t('(not set)') : '')) : raw
      if (text.trim()) out.instructions = text
    } catch {
      // 지침 파일이 없으면 넣지 않는다
    }
  }
  if (o.granted.includes('ai.mcp') && ai.mcp)
    for (const [name, s] of Object.entries(ai.mcp)) {
      const server = s as Record<string, unknown>
      out.servers = [...(out.servers ?? []), { name, kind: typeof server['url'] === 'string' ? 'remote' : 'local', vars: serverVars(server) }]
      // 꼭 넣어야 하는 변수가 비어 있으면 그 서버만 빼고 무엇이 비었는지 남긴다. vars가 없으면(목록·설치 창) 그대로 보인다
      if (o.vars) {
        const empty = serverVars(server).filter((n) => !o.manifest.vars?.[n]?.optional && !o.vars!(n))
        if (empty.length) {
          out.missing = [...(out.missing ?? []), { server: name, vars: empty }]
          continue
        }
      }
      const resolved = resolveServer(server, o.root, o.node, o.vars)
      // 채운 주소가 http(s)가 아니면 연결하지 않는다(사용자가 잘못 넣은 값)
      if (typeof resolved['url'] === 'string' && !(/^https?:\/\//.test(resolved['url']) && URL.canParse(resolved['url']))) {
        out.missing = [...(out.missing ?? []), { server: name, vars: serverVars(server) }]
        continue
      }
      out.mcp[name] = resolved
    }
  return out.skills.length || out.agents.length || out.commands.length || out.hooks.length || out.instructions || Object.keys(out.mcp).length || out.missing ? out : undefined
}

/** 화면에 보일 요약 */
export function aiInfo(pack: PluginAiPack | undefined): PluginAiInfo | undefined {
  if (!pack) return undefined
  return { skills: pack.skills.map((x) => x.name), agents: pack.agents.map((x) => x.name), commands: pack.commands.map((x) => x.name), ...(pack.hooks.length ? { hooks: [...new Set(pack.hooks.map((h) => (h.matcher ? `${h.event}(${h.matcher})` : h.event)))] } : {}), instructions: !!pack.instructions, mcp: [...Object.keys(pack.mcp), ...(pack.missing ?? []).map((x) => x.server)], ...(pack.servers ? { servers: pack.servers } : {}) }
}
