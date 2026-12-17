// 이 기기의 AI 설정: 업무(지침·프롬프트·작업 폴더·모델·실행 범위·쓸 기능·MCP 서버·기억), 업무가 쓰는 작업 폴더, 채널과 업무 잇기, 앱 요청의 글.
// 기본 업무의 "쓸 기능"만 앱 설정(settings.json의 aiTools)에 있다(예전부터 그 자리. AiModule이 합쳐 보인다).
//
// 앱 데이터 폴더의 ai.json에 OS 키 저장소(safeStorage)로 잠가 둔다. 터미널의 AI는 이 기기의 파일을 쓸 수 있으므로
// 평문으로 두면 AI가 파일을 고쳐 스스로 허락 범위(업무의 access·tools)를 넓히거나 지시문을 바꿀 수 있다(mcp/allow.ts와 같은 까닭).
// 고친 파일은 풀리지 않으므로 버리고 빈 설정으로 시작한다(AGENT-0005).
// 폴더의 절대 경로는 이 파일과 메인에만 둔다. 화면과 로그에는 폴더 ID와 이름(마지막 마디)만 간다.
// 로그에는 수와 ID만 남긴다(지시문, 프롬프트 글, 모델 이름, 경로는 남기지 않는다).

import { randomBytes } from 'node:crypto'
import { basename } from 'node:path'
import { z } from 'zod'
import type { AiAccess, AiBuiltinId, AiConnectorRef, AiFolder, AiProject, AiPrompt } from '../../shared/api'
import { AI_TOOL_GROUPS, AI_TOOL_POLICIES } from '../../shared/aitools'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import type { JsonFile } from '../core/store'
import type { Secrets } from '../mcp/allow'

export const MAX_INSTRUCTIONS = 8000
export const MAX_PROMPTS = 100
export const MAX_PROMPT_NAME = 80
export const MAX_PROMPT_TEXT = 8000
export const MAX_PROJECTS = 30
export const MAX_FOLDERS = 50
export const MAX_LINKS = 200
export const MAX_CONNECTORS = 50
/** 업무 하나에 더할 수 있는 플러그인 탭의 수 */
export const MAX_PROJECT_TABS = 12
/** 플러그인 ID(plugins/manifest.ts의 PLUGIN_ID와 같다) */
export const TAB_PLUGIN_ID = /^[a-z][a-z0-9]{1,30}$/
/** 업무 하나가 고를 수 있는 플러그인 수 */
export const MAX_PROJECT_PLUGINS = 64
export const BUILTIN_IDS = ['missed', 'prep', 'follow', 'question', 'brief'] as const satisfies readonly AiBuiltinId[]
export const ACCESS = ['app', 'read', 'edit', 'full'] as const satisfies readonly AiAccess[]
/** 모델 이름: 셸이 따로 해석하는 글자 없이(윈도우에서는 셸을 거쳐 띄운다) */
export const MODEL_NAME = /^[A-Za-z0-9._:[\]-]{1,80}$/
/** 화면과 주고받는 ID */
export const LOCAL_ID = /^[0-9a-f]{12}$/
export const DEFAULT_ID = 'default'
/** 업무 ID: 기본 업무 또는 만든 업무 */
export const PROJECT_ID = /^(default|[0-9a-f]{12})$/
/** MCP 서버 ID(connectors/manager.ts) */
const CONNECTOR_ID = /^[A-Za-z0-9_-]{1,64}$/

export interface AiConfigFile {
  v: 1
  sealed?: string
}

const text = (max: number) => z.string().max(max)
/** 다른 PC에서도 알아볼 MCP 서버(AiConnectorRef) */
export const connectorRefShape = z
  .object({
    name: z.string().min(1).max(80),
    kind: z.enum(['stdio', 'http']),
    url: z.string().max(2000).optional(),
    command: z.string().max(1000).optional(),
    args: z.array(z.string().max(1000)).max(64).optional(),
    builtin: z.string().max(40).optional(),
  })
  .strict()
const id = z.string().regex(LOCAL_ID)
const promptShape = z.object({ id, name: z.string().min(1).max(MAX_PROMPT_NAME), text: z.string().min(1).max(MAX_PROMPT_TEXT), mode: z.enum(['question', 'task']) }).strict()
const projectShape = z
  .object({
    id: z.string().regex(PROJECT_ID),
    name: z.string().min(1).max(MAX_PROMPT_NAME),
    ins: text(MAX_INSTRUCTIONS).default(''),
    prompts: z.array(promptShape).max(MAX_PROMPTS).default([]),
    folder: id.optional(),
    model: z.string().regex(MODEL_NAME).optional(),
    access: z.enum(ACCESS),
    tools: z.partialRecord(z.enum(AI_TOOL_GROUPS), z.enum(AI_TOOL_POLICIES)).default({}),
    connectors: z.array(z.string().regex(CONNECTOR_ID)).max(MAX_CONNECTORS).optional(),
    memory: z.string().min(1).max(64).optional(),
    /** 작업 폴더의 MCP 서버를 쓰지 않는다(없으면 쓴다) */
    folderMcp: z.literal(false).optional(),
    /** 이 업무 위에 더한 플러그인 탭(플러그인 ID) */
    tabs: z.array(z.string().regex(TAB_PLUGIN_ID)).max(MAX_PROJECT_TABS).optional(),
    /** 이 업무가 쓰는 플러그인(플러그인 ID). 기본 업무의 것은 모든 업무에 쓰인다. 기본 업무에 없으면 설치된 것 모두 */
    plugins: z.array(z.string().regex(TAB_PLUGIN_ID)).max(MAX_PROJECT_PLUGINS).optional(),
    /** 이 업무의 대화 위에 보일 위젯(플러그인 ID). 업무의 모든 대화에 같게 */
    widgets: z.array(z.string().regex(TAB_PLUGIN_ID)).max(MAX_PROJECT_PLUGINS).optional(),
    /** 고른 플러그인의 이름(가져온 파일에서. 이 PC에 없는 것도 이름으로 보이게) */
    pluginNames: z.record(z.string().regex(TAB_PLUGIN_ID), z.string().min(1).max(80)).optional(),
    /** 가져온 파일의 MCP 서버 가운데 이 PC에서 찾지 못한 것 */
    mcpMissing: z.array(connectorRefShape).max(MAX_CONNECTORS).optional(),
  })
  .strict()
const folderShape = z.object({ id, path: z.string().min(1).max(4096) }).strict()
/** 예전 판(채널마다 이은 업무). 읽을 때 버린다 */
const linkShape = z.object({ ws: z.string().min(1).max(80), channel: z.string().min(1).max(80), project: id.optional(), folder: id.optional(), profile: id.optional() }).strict()
/** 예전 판(실행 프로필). 읽을 때 업무로 옮긴다 */
const profileShape = z
  .object({ id, name: z.string().min(1).max(MAX_PROMPT_NAME), model: z.string().regex(MODEL_NAME).optional(), access: z.enum(ACCESS), folder: id.optional() })
  .strict()

const dataShape = z
  .object({
    projects: z.array(projectShape).max(MAX_PROJECTS + 1).default([]),
    folders: z.array(folderShape).max(MAX_FOLDERS).default([]),
    /** 지금 업무(작업 탭에서 마지막으로 누른 것) */
    current: id.optional(),
    links: z.array(linkShape).max(MAX_LINKS).optional(),
    builtins: z.partialRecord(z.enum(BUILTIN_IDS), z.string().min(1).max(MAX_PROMPT_TEXT)).default({}),
    // 예전 판: 앱 전체 지시문·프롬프트(기본 업무로), 실행 프로필(업무로)
    ins: text(MAX_INSTRUCTIONS).optional(),
    prompts: z.array(promptShape).max(MAX_PROMPTS).optional(),
    profiles: z.array(profileShape).max(20).optional(),
  })
  .strict()

type Data = z.infer<typeof dataShape>
type Project = z.infer<typeof projectShape>
const newDefault = (): Project => ({ id: DEFAULT_ID, name: 'Default', ins: '', prompts: [], access: 'app', tools: {} })
const empty = (): Data => ({ projects: [newDefault()], folders: [], builtins: {} })

/**
 * 예전 판의 설정을 업무로 옮긴다(읽을 때와 가져올 때). 지시문·프롬프트는 기본 업무로, 실행 프로필은 같은 ID의 업무로.
 * 채널에 이어 두던 것은 버린다. 예전 판에서 채널에 이었던 폴더는 그 폴더를 쓰는 업무가 없으면 하나 만든다.
 * 돌려주는 값은 옮긴 것이 있었는가
 */
export function migrate(d: Data, folderName: (fid: string) => string): boolean {
  let moved = false
  let def = d.projects.find((p) => p.id === DEFAULT_ID)
  if (!def) {
    def = newDefault()
    d.projects.unshift(def)
    moved = true
  }
  if (d.ins !== undefined || d.prompts !== undefined) {
    if (d.ins) def.ins = def.ins || d.ins
    if (d.prompts?.length) def.prompts = [...def.prompts, ...d.prompts.filter((x) => !def!.prompts.some((y) => y.id === x.id))].slice(0, MAX_PROMPTS)
    delete d.ins
    delete d.prompts
    moved = true
  }
  const folders = new Set(d.folders.map((f) => f.id))
  for (const p of d.profiles ?? []) {
    if (d.projects.some((x) => x.id === p.id) || d.projects.length > MAX_PROJECTS) continue
    d.projects.push({ id: p.id, name: p.name, ins: '', prompts: [], access: p.access, tools: {}, ...(p.model ? { model: p.model } : {}), ...(p.folder && folders.has(p.folder) ? { folder: p.folder } : {}) })
  }
  if (d.profiles) (delete d.profiles, (moved = true))
  // 채널마다 업무를 이어 두던 것은 버린다(업무는 작업 탭에서 고른다). 예전 판의 폴더·프로필 잇기는 그 폴더를 쓰는 업무로 남긴다
  for (const l of d.links ?? []) {
    if (!l.folder || !folders.has(l.folder)) continue
    const base = (l.profile && d.projects.find((p) => p.id === l.profile)) || def
    if (base.folder === l.folder || d.projects.some((p) => p.folder === l.folder && p.id !== DEFAULT_ID) || d.projects.length > MAX_PROJECTS) continue
    const name = base.id === DEFAULT_ID ? folderName(l.folder) : `${base.name} · ${folderName(l.folder)}`
    d.projects.push({ id: newId(), name: name.slice(0, MAX_PROMPT_NAME), ins: '', prompts: [], access: base.access, tools: {}, folder: l.folder, ...(base.model ? { model: base.model } : {}) })
  }
  if (d.links) (delete d.links, (moved = true))
  if (d.current && !d.projects.some((p) => p.id === d.current)) (delete d.current, (moved = true))
  return moved
}

export interface AiConfigDeps {
  file: JsonFile<AiConfigFile>
  secrets: Secrets
  log: ModuleLogger
  /** 폴더가 아직 있는가 */
  isDir(path: string): boolean
}

export const newId = (): string => randomBytes(6).toString('hex')

/** 화면과 실행에 주는 모양(기본 업무의 tools는 AiModule이 앱 설정에서 채운다) */
const view = (p: Project): AiProject => ({
  id: p.id,
  name: p.name,
  instructions: p.ins,
  prompts: p.prompts.map((x) => ({ ...x })),
  access: p.access,
  tools: { ...p.tools },
  ...(p.folder ? { folder: p.folder } : {}),
  ...(p.model ? { model: p.model } : {}),
  ...(p.connectors ? { connectors: [...p.connectors] } : {}),
  ...(p.memory ? { memory: p.memory } : {}),
  ...(p.folderMcp === false ? { folderMcp: false as const } : {}),
  ...(p.tabs?.length ? { tabs: [...p.tabs] } : {}),
  ...(p.plugins ? { plugins: [...p.plugins] } : {}),
  ...(p.widgets ? { widgets: [...p.widgets] } : {}),
  ...(p.pluginNames ? { pluginNames: { ...p.pluginNames } } : {}),
  ...(p.mcpMissing?.length ? { mcpMissing: p.mcpMissing.map((x) => ({ ...x })) } : {}),
})

export class AiConfig {
  private data: Data = empty()

  constructor(private readonly d: AiConfigDeps) {
    this.load()
  }

  available(): boolean {
    return this.d.secrets.available()
  }

  /** 기본 업무의 지침(내 지시문: 모든 업무에 붙는다) */
  get instructions(): string {
    return this.def().ins
  }
  /** 기본 업무의 프롬프트 */
  get prompts(): AiPrompt[] {
    return this.def().prompts.map((p) => ({ ...p }))
  }
  get builtins(): Partial<Record<AiBuiltinId, string>> {
    return { ...this.data.builtins }
  }
  /** 지금 업무 ID(작업 탭에서 마지막으로 누른 것, 없으면 기본 업무) */
  get current(): string {
    return this.data.current ?? DEFAULT_ID
  }
  /** 기본 업무가 맨 앞 */
  get projects(): AiProject[] {
    return [this.def(), ...this.data.projects.filter((p) => p.id !== DEFAULT_ID)].map(view)
  }
  /** 고른 작업 폴더들의 경로(메인에서만 쓴다. 예전 판의 .mcp.json 항목을 뺄 때) */
  folderPaths(): string[] {
    return this.data.folders.map((f) => f.path)
  }

  folders(): AiFolder[] {
    return this.data.folders.map((f) => {
      const exists = this.d.isDir(f.path)
      return { id: f.id, name: basename(f.path) || f.path, exists }
    })
  }

  /** 업무. 없는 ID면 AGENT-0007 */
  project(pid: string | undefined): AiProject {
    if (!pid || pid === DEFAULT_ID) return view(this.def())
    const p = this.data.projects.find((x) => x.id === pid)
    if (!p) throw new AppError('AGENT-0007', { what: 'project', id: pid.slice(0, 16) })
    return view(p)
  }

  /** 폴더 ID의 경로. 없거나 지워졌으면 AGENT-0007·AGENT-0008 */
  folderPath(fid: string): string {
    const f = this.data.folders.find((x) => x.id === fid)
    if (!f) throw new AppError('AGENT-0007', { what: 'folder', id: fid.slice(0, 16) })
    if (!this.d.isDir(f.path)) throw new AppError('AGENT-0008', { folder: fid })
    return f.path
  }

  /** 경로가 AI 작업 폴더(또는 그 안)이면 그 폴더 ID */
  folderOfPath(path: string): string | undefined {
    const norm = (s: string) => s.replace(/[\\/]+$/, '')
    const p = norm(path)
    let best: { id: string; len: number } | undefined
    for (const f of this.data.folders) {
      const base = norm(f.path)
      if (p === base || p.startsWith(base + '/') || p.startsWith(base + '\\')) if (!best || base.length > best.len) best = { id: f.id, len: base.length }
    }
    return best?.id
  }

  /** 그 폴더(또는 그 안)를 작업 폴더로 쓰는 업무. 여럿이면 앞의 것 */
  projectOfPath(path: string): string | undefined {
    const fid = this.folderOfPath(path)
    return fid ? this.data.projects.find((p) => p.id !== DEFAULT_ID && p.folder === fid)?.id : undefined
  }

  /**
   * 업무를 만들거나 고친다(프롬프트는 savePrompt로). 기본 업무는 이름·폴더를 바꾸지 않고, tools는 여기 두지 않는다(앱 설정).
   * 폴더는 addFolder로 고른 것의 ID
   */
  saveProject(p: { id?: string; name?: string; instructions?: string; folder?: string | null; model?: string | null; access?: AiAccess; tools?: AiProject['tools']; connectors?: string[] | null; memory?: string | null; folderMcp?: boolean; tabs?: string[] | null; plugins?: string[] | null; widgets?: string[] | null; pluginNames?: Record<string, string> | null; mcpMissing?: AiConnectorRef[] | null }, opId?: string): AiProject {
    const list = this.data.projects
    const isDef = p.id === DEFAULT_ID
    const at = p.id ? list.findIndex((x) => x.id === p.id) : -1
    if (p.id && at < 0) throw new AppError('AGENT-0007', { what: 'project', id: p.id.slice(0, 16) })
    if (at < 0 && list.length > MAX_PROJECTS) throw new AppError('AGENT-0006', { field: 'projects', reason: 'count', max: MAX_PROJECTS })
    const cur: Project = at >= 0 ? structuredClone(list[at]) : { id: newId(), name: '', ins: '', prompts: [], access: 'read', tools: {} }
    if (p.name !== undefined && !isDef) {
      const name = clean(p.name, MAX_PROMPT_NAME, 'name').trim()
      if (!name) throw new AppError('AGENT-0006', { field: 'name', reason: 'blank' })
      cur.name = name
    }
    if (!cur.name) throw new AppError('AGENT-0006', { field: 'name', reason: 'blank' })
    if (p.instructions !== undefined) cur.ins = clean(p.instructions, MAX_INSTRUCTIONS, 'instructions')
    if (p.folder !== undefined && !isDef) {
      if (p.folder && !this.data.folders.some((f) => f.id === p.folder)) throw new AppError('AGENT-0007', { what: 'folder', id: p.folder.slice(0, 16) })
      if (p.folder) cur.folder = p.folder
      else delete cur.folder
    }
    if (p.model !== undefined) {
      const model = p.model?.trim() || undefined
      if (model && !MODEL_NAME.test(model)) throw new AppError('AGENT-0006', { field: 'model', reason: 'chars' })
      if (model) cur.model = model
      else delete cur.model
    }
    if (p.access) cur.access = p.access
    if (p.tools && !isDef) cur.tools = { ...p.tools }
    if (p.connectors !== undefined) {
      if (p.connectors) cur.connectors = [...new Set(p.connectors)].slice(0, MAX_CONNECTORS)
      else delete cur.connectors
    }
    if (p.memory !== undefined) {
      if (p.memory) cur.memory = p.memory
      else delete cur.memory
    }
    if (p.folderMcp !== undefined && !isDef) {
      if (p.folderMcp) delete cur.folderMcp
      else cur.folderMcp = false
    }
    if (p.tabs !== undefined) {
      const tabs = [...new Set(p.tabs ?? [])].slice(0, MAX_PROJECT_TABS)
      if (tabs.length) cur.tabs = tabs
      else delete cur.tabs
    }
    // 쓰는 플러그인: null이면 고른 것을 지운다(기본 업무는 다시 "설치된 것 모두", 다른 업무는 기본 업무의 것만). 빈 목록은 "하나도 안 씀"
    if (p.plugins !== undefined) {
      if (p.plugins === null) delete cur.plugins
      else cur.plugins = [...new Set(p.plugins)].slice(0, MAX_PROJECT_PLUGINS)
      // 예전 판의 업무 탭은 이제 쓰는 플러그인으로 본다
      delete cur.tabs
    }
    // 고른 플러그인의 이름(가져온 파일에서): 합친다. null이면 지운다
    if (p.pluginNames !== undefined) {
      const names = p.pluginNames === null ? {} : { ...cur.pluginNames, ...p.pluginNames }
      if (Object.keys(names).length) cur.pluginNames = Object.fromEntries(Object.entries(names).slice(0, MAX_PROJECT_PLUGINS))
      else delete cur.pluginNames
    }
    // 찾지 못한 MCP 서버: 통째로 바꾼다. null이나 빈 목록이면 지운다
    if (p.mcpMissing !== undefined) {
      if (p.mcpMissing?.length) cur.mcpMissing = p.mcpMissing.slice(0, MAX_CONNECTORS).map((x) => ({ ...x }))
      else delete cur.mcpMissing
    }
    // 대화 위 위젯: null이나 빈 목록이면 하나도 안 보인다
    if (p.widgets !== undefined) {
      const w = [...new Set(p.widgets ?? [])].slice(0, MAX_PROJECT_PLUGINS)
      if (w.length) cur.widgets = w
      else delete cur.widgets
    }
    const before = at >= 0 ? list[at].folder : undefined
    if (at >= 0) list[at] = cur
    else list.push(cur)
    if (before && before !== cur.folder) this.pruneFolders([before])
    this.save('project', opId)
    return view(cur)
  }

  removeProject(pid: string, opId?: string): void {
    if (pid === DEFAULT_ID) throw new AppError('AGENT-0006', { field: 'project', reason: 'default' })
    const gone = this.data.projects.find((x) => x.id === pid)
    if (!gone) return
    this.data.projects = this.data.projects.filter((x) => x.id !== pid)
    // 지금 업무였으면 기본 업무로
    if (this.data.current === pid) delete this.data.current
    if (gone.folder) this.pruneFolders([gone.folder])
    this.save('project', opId)
  }

  savePrompt(pid: string, p: Omit<AiPrompt, 'id'> & { id?: string }, opId?: string): AiPrompt {
    const proj = this.raw(pid)
    const name = clean(p.name, MAX_PROMPT_NAME, 'name').trim()
    const body = clean(p.text, MAX_PROMPT_TEXT, 'text').trim()
    if (!name || !body) throw new AppError('AGENT-0006', { field: !name ? 'name' : 'text', reason: 'blank' })
    const list = proj.prompts
    const at = p.id ? list.findIndex((x) => x.id === p.id) : -1
    if (p.id && at < 0) throw new AppError('AGENT-0007', { what: 'prompt', id: p.id.slice(0, 16) })
    if (at < 0 && list.length >= MAX_PROMPTS) throw new AppError('AGENT-0006', { field: 'prompts', reason: 'count', max: MAX_PROMPTS })
    const next: AiPrompt = { id: p.id ?? newId(), name, text: body, mode: p.mode }
    if (at >= 0) list[at] = next
    else list.push(next)
    this.save('prompt', opId)
    return { ...next }
  }

  removePrompt(pid: string, id: string, opId?: string): void {
    const proj = this.raw(pid)
    const before = proj.prompts.length
    proj.prompts = proj.prompts.filter((x) => x.id !== id)
    if (proj.prompts.length !== before) this.save('prompt', opId)
  }

  /** OS 창에서 고른 폴더를 더한다. 이미 있으면 그 ID. 업무가 쓰던 폴더는 어느 업무도 쓰지 않게 되면 빠진다 */
  addFolder(path: string, opId?: string): string {
    const had = this.data.folders.find((f) => f.path === path)
    if (had) return had.id
    if (this.data.folders.length >= MAX_FOLDERS) throw new AppError('AGENT-0006', { field: 'folders', reason: 'count', max: MAX_FOLDERS })
    const fid = newId()
    this.data.folders.push({ id: fid, path })
    this.save('folder', opId)
    return fid
  }

  /** 지금 업무를 바꾼다(작업 탭에서 업무를 누를 때). 같으면 쓰지 않는다 */
  setCurrent(pid: string, opId?: string): void {
    const next = pid === DEFAULT_ID ? undefined : this.raw(pid).id
    if (next === this.data.current) return
    if (next) this.data.current = next
    else delete this.data.current
    this.save('current', opId)
  }

  /** 앱 요청의 글을 바꾼다. null이면 앱의 기본 글로 */
  setBuiltin(bid: AiBuiltinId, value: string | null, opId?: string): void {
    if (value === null || !value.trim()) delete this.data.builtins[bid]
    else this.data.builtins[bid] = clean(value, MAX_PROMPT_TEXT, 'text').trim()
    this.save('builtin', opId)
  }

  /** 설정 옮기기(core/transfer.ts)로 내보낼 내용 */
  exportData(): Data {
    return structuredClone(this.data)
  }

  /**
   * 설정 옮기기로 가져온 내용을 합친다(예전 판의 파일이면 먼저 업무로 옮긴다). 업무·폴더는 ID로 합치고(지금 업무는 이 PC의 것을 둔다)(같은 ID는 가져온 것),
   * 이 PC에 없는 폴더는 버리며 그 폴더를 가리키던 업무의 폴더도 뺀다. 기본 업무는 가져온 지침·프롬프트가 있으면 그것으로,
   * 기억 노트는 이 PC의 노트가 아니므로 가져오지 않는다. 돌려주는 값은 버린 폴더 수
   */
  importData(raw: unknown, opId?: string): number {
    const parsed = dataShape.safeParse(raw)
    if (!parsed.success) throw new AppError('CORE-0024', { reason: 'ai' })
    const inc = parsed.data
    migrate(inc, (fid) => basename(inc.folders.find((f) => f.id === fid)?.path ?? '') || 'Folder')
    const folders = inc.folders.filter((f) => this.d.isDir(f.path))
    const dropped = inc.folders.length - folders.length
    const mergeId = <T extends { id: string }>(cur: T[], add: T[], max: number) => {
      const m = new Map(cur.map((x) => [x.id, x]))
      for (const x of add) m.set(x.id, x)
      return [...m.values()].slice(0, max)
    }
    const folderIds = mergeId(this.data.folders, folders, MAX_FOLDERS)
    const known = new Set(folderIds.map((f) => f.id))
    const incDef = inc.projects.find((p) => p.id === DEFAULT_ID)
    const def = this.def()
    const mergedDef: Project = { ...def, ins: incDef?.ins || def.ins, prompts: mergeId(def.prompts, incDef?.prompts ?? [], MAX_PROMPTS) }
    const others = mergeId(
      this.data.projects.filter((p) => p.id !== DEFAULT_ID),
      inc.projects.filter((p) => p.id !== DEFAULT_ID).map((p) => ({ ...p, memory: undefined })),
      MAX_PROJECTS,
    ).map((p) => (p.folder && !known.has(p.folder) ? { ...p, folder: undefined } : p))
    const next: Data = {
      projects: [mergedDef, ...others],
      folders: folderIds,
      ...(this.data.current && others.some((p) => p.id === this.data.current) ? { current: this.data.current } : {}),
      builtins: { ...this.data.builtins, ...inc.builtins },
    }
    this.data = dataShape.parse(JSON.parse(JSON.stringify(next)))
    this.pruneFolders(this.data.folders.map((f) => f.id))
    this.save('import', opId)
    return dropped
  }

  private def(): Project {
    let p = this.data.projects.find((x) => x.id === DEFAULT_ID)
    if (!p) this.data.projects.unshift((p = newDefault()))
    return p
  }

  private raw(pid: string): Project {
    if (pid === DEFAULT_ID) return this.def()
    const p = this.data.projects.find((x) => x.id === pid)
    if (!p) throw new AppError('AGENT-0007', { what: 'project', id: pid.slice(0, 16) })
    return p
  }

  /** 그 폴더들 가운데 어느 업무도 쓰지 않는 것을 뺀다(폴더는 업무의 일부다) */
  private pruneFolders(ids: string[]): void {
    const used = new Set(this.data.projects.map((p) => p.folder).filter(Boolean))
    this.data.folders = this.data.folders.filter((f) => used.has(f.id) || !ids.includes(f.id))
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
    this.data = parsed.data
    const before = this.data.projects.length
    if (migrate(this.data, (fid) => basename(this.data.folders.find((x) => x.id === fid)?.path ?? '') || 'Folder')) {
      this.d.log.info('ai.config.migrated', { projects: this.data.projects.length - before })
      if (this.available()) this.save('migrate')
    }
  }

  private invalid(reason: 'decrypt' | 'shape', cause?: unknown): void {
    this.d.log.warn('ai.config.invalid', { code: 'AGENT-0005', reason, cause: cause === undefined ? undefined : describeCause(cause) })
    this.d.file.write({ v: 1 })
  }

  private save(what: string, opId?: string): void {
    if (!this.available()) {
      // 잠그지 못하면 쓰지 않는다(평문으로 두면 AI가 고칠 수 있다). 바꾼 것은 이번 실행 동안만 쓴다
      throw new AppError('AGENT-0011', { what })
    }
    this.d.file.write({ v: 1, sealed: this.d.secrets.encrypt(JSON.stringify(this.data)) })
    this.d.log.info('ai.config.saved', {
      opId,
      what,
      projects: this.data.projects.length,
      prompts: this.data.projects.reduce((n, p) => n + p.prompts.length, 0),
      folders: this.data.folders.length,
      chars: this.def().ins.length,
    })
  }
}

/** 제어 문자(줄바꿈·탭 빼고)를 거르고 길이를 본다 */
export function clean(s: string, max: number, field: string): string {
  if (s.length > max) throw new AppError('AGENT-0006', { field, reason: 'length', max })
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
}
