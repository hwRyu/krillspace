// AI 설정 명령: 업무(지침·프롬프트·작업 폴더·모델·실행 범위·쓸 기능·MCP 서버·기억)와 채널 잇기(이 기기), 팀 지시문·프롬프트(워크스페이스·채널),
// AI 기록, 폴더 설정 보기. 화면이 쓰는 명령은 화면 전용이다.
// AI 도구로 여는 것(맨 아래): 지금 적용되는 지시문 읽기(ai.instructions), 업무 설정 읽기(ai.projects·projectInfo·projectFile),
// 업무 설정 고치기(ai.projectSet·projectPrompt·projectFileSet)와 업무끼리 복사(ai.copyProject). 고치는 것은 부를 때마다 승인 창을 거친다(alwaysAsk: '항상 허용'으로 기억하지 않음).
// AI가 할 수 있는 일을 정하는 것(실행 범위 access, 쓸 기능 tools, MCP 서버, 작업 폴더 위치, 기억 노트 잇기)은 AI 도구로 바꾸거나 복사하지 못한다(AGENT-0018): 화면에서만.
// 폴더는 OS 창에서 메인이 고르고, 화면은 폴더 ID로만 가리킨다(경로는 화면과 로그에 가지 않는다).
// 업무의 작업 폴더에 있는 CLAUDE.md·스킬·서브에이전트·명령은 그 파일을 그대로 읽고 고친다(ai.readFile·writeFile·trashFile, folderfiles.ts).
// 실행과 터미널의 업무: 작업 탭에서 맡길 때 고른 업무 → (터미널) 셸이 뜬 폴더를 작업 폴더로 쓰는 업무 → 지금 업무(작업 탭에서 마지막으로 누른 것).

import { projectPlugins, withRequired } from '../../shared/plugins'
import { connectorRef, resolveConnectors, type ConnectorLike } from '../../shared/mcpref'
import { z } from 'zod'
import { AI_COPY_GUARDED, AI_COPY_PARTS, type AiConfigView, type AiCopyPart, type AiCopyResult, type AiExportResult, type AiImportPick, type AiImportResult, type AiImportMissing, type AiConnectorRef, type AiFolder, type AiChange, type AiHistoryItem, type AiInspect, type AiProject, type AiPrompt, type AiSharedLayer } from '../../shared/api'
import { AI_TOOL_DEFAULT, AI_TOOL_GROUPS, AI_TOOL_POLICIES, type AiToolGroup, type AiToolPolicy } from '../../shared/aitools'
import { basename } from 'node:path'
import { AppError } from '../../shared/codes'
import { t } from '../../shared/i18n'
import type { CommandRegistry } from '../core/commands'
import type { ModuleLogger } from '../core/log'
import type { RunOptions } from '../agent/runner'
import { CONFIG_FILE } from '../mcp/module'
import { composeSystem, composeTerminal, type ComposeInput, type PluginPart } from './compose'
import type { PluginAiPack } from '../plugins/ai'
import { ACCESS, BUILTIN_IDS, DEFAULT_ID, LOCAL_ID, MAX_INSTRUCTIONS, MAX_PROJECT_PLUGINS, MAX_PROJECT_TABS, MAX_PROMPT_NAME, MAX_PROMPT_TEXT, MODEL_NAME, PROJECT_ID, TAB_PLUGIN_ID, MAX_CONNECTORS, connectorRefShape, type AiConfig } from './config'
import type { AiHistory } from './history'
import type { AiChanges } from './changes'
import { FOLDER_FILE_KINDS, FOLDER_FILE_NAME, FOLDER_UI_KINDS, HOOKS_FILE_TEMPLATE, MAX_FOLDER_FILE, MAX_HOOKS, MCP_FILE_TEMPLATE, hooksFileWith, hooksOf, mcpFileWith, mcpServersOf, sameHook, type FolderUiKind, type HookEntry } from '../../shared/aifiles'
import { collectFolderFiles, copyFolderFiles, copySkill, fileKeys, readFolderFile, storeHooks, storeRoot, trashFolderFile, writeFolderFile, writePortableFiles, type FileRoot, type FolderFile } from './folderfiles'
import { OWN_PLUGIN, OWN_PLUGIN_ALL, ensurePlugin, ownRun, storeDir } from './own'
import { AI_FILE_KIND, MAX_PORTABLE_FILES, readPortable, writePortable, type AiPortable } from './portable'
import { folderMcpServers, inspectFolder, inspectStore } from './inspect'
import type { AiShared } from './shared'

export interface AiModuleDeps {
  config: AiConfig
  shared: AiShared
  history: AiHistory
  /** AI가 바꾼 것(되돌리기). 없으면 그 명령들을 두지 않는다 */
  changes?: AiChanges
  log: ModuleLogger
  /** 노트 폴더 */
  notesDir(): string
  home(): string
  /** OS 창으로 폴더를 고른다 */
  pickFolder(): Promise<string | undefined>
  /** 폴더를 파일 관리자에서 연다 */
  open(path: string): void
  /** 파일·폴더를 휴지통으로(Electron shell.trashItem) */
  trash(path: string): Promise<void>
  /** OS 창으로 저장할 자리를 고른다(AI 설정 내보내기). name은 처음에 보일 파일 이름 */
  saveFile?(name: string): Promise<string | undefined>
  /** OS 창으로 파일을 고른다(AI 설정 가져오기) */
  openFile?(): Promise<string | undefined>
  /** 앱 버전(내보낸 파일에 적는다) */
  appVersion?(): string
  /** 워크스페이스·채널 이름과 링크(멤버가 아니거나 채널이 없으면 undefined) */
  wsName(ws: string): string | undefined
  channel(ws: string, channel: string): { name: string; link: string } | undefined
  /** 그 워크스페이스를 AI가 읽어도 되는가(워크스페이스의 "AI가 채팅 읽기") */
  aiAllowed(ws: string): boolean
  /** 그 업무가 쓰는 플러그인들이 업무의 AI에게 더하는 것(spec 5). 없으면 더하지 않는다 */
  pluginAi?(projectId: string): PluginAiPack[]
  /** 그 플러그인이 먼저 있어야 한다고 밝힌 플러그인들(spec 8). 업무가 고른 플러그인에 함께 넣는다 */
  pluginRequires?(id: string): string[]
  /** 이 PC의 MCP 서버(설정 > MCP 서버). 업무 설정 파일에는 이름·주소로 적고, 가져올 때 이것과 맞춘다 */
  connectorList?(): ConnectorLike[]
  /** 설치된 플러그인의 상태(가져온 뒤 빠진 것을 알릴 때) */
  pluginStates?(): { id: string; name: string; version: string; enabled: boolean; active: boolean }[]
  /** 그 업무에서 그 플러그인에 넣어야 할 값이 비었는가 */
  pluginNeedsValues?(id: string, project: string): boolean
  /** 기본 업무의 쓸 기능(앱 설정의 aiTools) */
  defaultTools(): Record<AiToolGroup, AiToolPolicy>
  /** 업무의 기억 노트를 만든다(노트 폴더의 "AI 기억" 폴더). 노트 ID */
  makeMemory(name: string): string
  /** 기억 노트가 아직 있으면 그 링크 */
  memoryLink(id: string): string | undefined
  /** 그 터미널(또는 작업 탭 실행)의 업무 ID */
  termProject?(term: string): string
  changed(): void
}

const wsId = z.string().min(1).max(80)
const chId = z.string().regex(/^[0-9a-f]{32}$/)
const localId = z.string().regex(LOCAL_ID)
const projectId = z.string().regex(PROJECT_ID)
const mode = z.enum(['question', 'task'])
const promptIn = z.object({ project: projectId.default(DEFAULT_ID), id: localId.optional(), name: z.string().max(MAX_PROMPT_NAME), text: z.string().max(MAX_PROMPT_TEXT), mode })
const folderRef = z.union([z.literal('notes'), localId])
const connectorId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

/** 업무를 정할 단서 */
export interface ProjectHint {
  /** 작업 탭에서 고른 업무 */
  project?: string
  ws?: string
  channel?: string
  /** 터미널의 셸이 뜬 폴더 */
  dir?: string
}

export interface AiModule {
  /** 작업 탭 실행의 조건: 업무(고른 것 → 지금 업무), 지시문 */
  prepare(a: ProjectHint): RunOptions
  /** 터미널(그 폴더, 채널 AI로 연 것이면 그 채널)의 에이전트에게 연결할 때 덧붙일 지침 */
  terminalInstructions(dir: string | undefined, channel?: { ws: string; channel: string }): string
  /** 그 폴더에서 뜨는 터미널의 업무가 앱에 보관하는 것: 스킬 등이 든 저장소(그 업무, 기본 업무)와 연결할 MCP 서버 */
  terminalOwn(dir: string | undefined): { plugin: string; pluginAll: string; mcp: Record<string, unknown>; plugins: string[] }
  /** 채널 AI가 일할 폴더: 지금 업무의 폴더, 없으면 노트 폴더 */
  channelDir(ws: string, channel: string): string
  /** 단서에서 업무 ID */
  projectOf(h: ProjectHint): string
  /** 그 업무에서 기능 묶음의 권한(업무가 정하지 않았으면 기본 업무의 것) */
  policy(project: string, group: AiToolGroup): AiToolPolicy
  /** 그 업무가 그 MCP 서버의 도구를 쓰는가 */
  connectorOk(project: string, connector: string): boolean
  /** 그 업무가 쓰는 플러그인(all: 쓸 수 있는 것 모두) */
  projectPluginIds(project: string, all: string[]): string[]
  /** 지금 있는 업무의 ID → 화면에 보일 이름 */
  projectNames(): Map<string, string>
  /** 업무에 정한 작업 폴더(정하지 않았거나 없어졌으면 undefined. 노트 폴더로 대신하지 않는다) */
  workDir(project: string): string | undefined
  /** MCP 서버가 더해지거나 바뀌었다: 가져온 업무가 찾지 못한 서버와 맞으면 그 업무에 넣는다 */
  resolveMcp(opId?: string): void
}

export function registerAiSettings(d: AiModuleDeps, commands: CommandRegistry): AiModule {
  const withTools = (p: AiProject): AiProject => (p.id === DEFAULT_ID ? { ...p, tools: d.defaultTools() } : p)
  const view = (): AiConfigView => ({
    projects: d.config.projects.map(withTools),
    folders: d.config.folders(),
    current: safeCurrent(),
    builtins: d.config.builtins,
    available: d.config.available(),
  })
  const done = <T>(v: T): T => (d.changed(), v)
  const safeCurrent = () => (d.config.projects.some((p) => p.id === d.config.current) ? d.config.current : DEFAULT_ID)
  const dirOf = (f: 'notes' | string) => (f === 'notes' ? d.notesDir() : d.config.folderPath(f))
  // ─── 업무의 설정 파일: 이 업무의 것은 노트 폴더 안 저장소(own.ts)에, 작업 폴더의 것은 읽기만 ───
  const storePath = (p: AiProject): string => storeDir(d.notesDir(), p.id)
  const storeOf = (p: AiProject): FileRoot => storeRoot(storePath(p))
  /** 업무의 작업 폴더(없으면 노트 폴더). 폴더가 없어졌으면 undefined: 이 업무의 것만 다룬다 */
  const folderDir = (p: AiProject): string | undefined => {
    try {
      return p.folder ? d.config.folderPath(p.folder) : d.notesDir()
    } catch {
      return undefined
    }
  }
  /** 이 업무의 것이 있으면 그것을, 없으면 작업 폴더의 것을 읽는다. MCP 서버 목록은 합쳐 읽지 않는다(이 업무의 목록만. 작업 폴더의 목록은 origin: 'folder'). 훅은 이 업무의 것뿐 */
  const readFile = (p: AiProject, kind: FolderUiKind, name?: string, origin?: 'own' | 'folder'): FolderFile => {
    if (origin !== 'folder') {
      const own = readFolderFile(storeOf(p), kind, name)
      if (own.exists || origin === 'own' || kind === 'mcp' || kind === 'hooks') return { ...own, origin: 'own' }
    }
    if (kind === 'hooks') throw new AppError('CORE-0002', { field: 'origin' })
    const dir = folderDir(p)
    const there = dir ? readFolderFile(dir, kind, name) : undefined
    return there?.exists ? { ...there, origin: 'folder' } : { exists: false, text: '', rev: '', origin: origin ?? 'own' }
  }
  /**
   * 이 업무의 것으로 쓴다(작업 폴더의 파일은 바꾸지 않는다). 아직 이 업무의 것이 없으면 새로 만든다:
   * 작업 폴더의 것을 읽고 고친 것이면(rev가 그것의 표) 그 사본으로 시작한다(스킬은 딸린 파일까지 옮겨 담는다).
   */
  const writeOwn = (p: AiProject, kind: FolderUiKind, name: string | undefined, text: string, rev: string): { rev: string; created: boolean } => {
    const store = storeOf(p)
    if (kind === 'mcp' || readFolderFile(store, kind, name).exists) return writeFolderFile(store, kind, name, text, rev)
    // 훅: 저장소를 플러그인으로 넣게 설명서를 둔다(터미널의 claude는 설명서가 있을 때만 넣는다)
    if (kind === 'hooks') {
      const r = writeFolderFile(store, kind, name, text, rev)
      seal(p)
      return r
    }
    if (kind !== 'claude') seal(p)
    const dir = folderDir(p)
    let base: FolderFile | undefined
    try {
      base = dir ? readFolderFile(dir, kind, name) : undefined
    } catch {
      base = undefined
    }
    // CLAUDE.md는 작업 폴더의 것에 더해 주는 것이라 그것과 따로 새로 만들 수 있다(rev가 빈 글)
    const fresh = kind === 'claude' && rev === ''
    if (!fresh && rev !== (base?.exists ? base.rev : '')) throw new AppError('AGENT-0013', { reason: rev === '' ? 'exists' : base?.exists ? 'changed' : 'gone' })
    if (kind === 'skill' && !fresh && base?.exists && dir && name) copySkill(dir, store, name)
    const r = writeFolderFile(store, kind, name, text, readFolderFile(store, kind, name).rev)
    return { rev: r.rev, created: true }
  }
  /** 스킬·서브에이전트·명령이 든 저장소에 플러그인 설명서를 둔다: 터미널의 claude는 이 파일이 있을 때만 그 저장소를 넣는다(mcp/link.ts) */
  const seal = (p: AiProject): void => {
    try {
      ensurePlugin(storePath(p), p.id === DEFAULT_ID ? OWN_PLUGIN_ALL : OWN_PLUGIN)
    } catch {
      // 쓰지 못해도 고치는 일은 막지 않는다(실행할 때 다시 맞춘다)
    }
  }
  /**
   * 다른 업무나 파일로 옮길 CLAUDE.md: 작업 폴더의 것과 이 업무의 것을 이어 붙인 글(실행할 때도 둘 다 읽힌다. 받는 쪽에서는 그 업무의 CLAUDE.md 하나가 된다).
   * dir이 없으면(받는 업무와 작업 폴더가 같다) 이 업무의 것만. 이어 붙인 글이 너무 길면 이 업무의 것만 준다(skipped: 1).
   */
  const claudeOf = (p: AiProject, dir: string | undefined): { text?: string; skipped: number } => {
    const read = (root: FileRoot): string | undefined => {
      try {
        const f = readFolderFile(root, 'claude')
        return f.exists && f.text.trim() ? f.text : undefined
      } catch {
        return undefined
      }
    }
    const there = dir ? read(dir) : undefined
    const mine = read(storeOf(p))
    if (!there || !mine) return { ...(there || mine ? { text: there ?? mine } : {}), skipped: 0 }
    const both = `${there.trimEnd()}\n\n${mine}`
    return both.length > MAX_FOLDER_FILE ? { text: mine, skipped: 1 } : { text: both, skipped: 0 }
  }
  /** 작업 폴더와 이 업무의 MCP 서버(이름 → 설정). 이 업무의 것이 앞선다 */
  const mcpOf = (p: AiProject): Record<string, Record<string, unknown>> => {
    const dir = folderDir(p)
    let there: Record<string, Record<string, unknown>> = {}
    try {
      there = dir ? mcpServersOf(readFolderFile(dir, 'mcp').text) : {}
    } catch {
      there = {}
    }
    const all = { ...there, ...mcpServersOf(readFolderFile(storeOf(p), 'mcp').text) }
    return Object.fromEntries(Object.entries(all).filter(([name]) => mcpNameOk(name)))
  }
  /** 옮길 수 있는 서버 이름: 앱 자신의 이름과 도구 이름을 흉내 낼 수 있는 이름(__)은 옮기지 않는다(실행할 때도 뺀다: own.ts) */
  const mcpNameOk = (name: string): boolean => !name.includes('__') && name.toLowerCase() !== 'krillspace'
  /** 없는 업무(지웠다)는 기본 업무로 */
  const safeProject = (pid: string | undefined) => {
    try {
      return d.config.project(pid)
    } catch {
      return d.config.project(DEFAULT_ID)
    }
  }
  const memoryOf = (p: AiProject) => {
    const link = p.memory ? d.memoryLink(p.memory) : undefined
    return link && p.memory ? { link, id: p.memory } : undefined
  }

  /** 채널(과 그 워크스페이스)의 팀 지침. AI가 읽을 수 없는 워크스페이스면 빼지 않는다(작업 탭은 사용자가 띄운 것) */
  const layers = (ws: string | undefined, channel: string | undefined): Pick<ComposeInput, 'workspace' | 'channel'> => {
    if (!ws) return {}
    const name = d.wsName(ws)
    if (name === undefined) return {}
    const w = d.shared.workspace(ws)
    const out: Pick<ComposeInput, 'workspace' | 'channel'> = { workspace: { name, text: w.instructions, by: w.by } }
    const ch = channel ? d.channel(ws, channel) : undefined
    if (channel && ch) {
      const c = d.shared.channel(ws, channel)
      out.channel = { name: ch.name, link: ch.link, ws, id: channel, text: c.instructions, by: c.by }
    }
    return out
  }
  const projectOf = (h: ProjectHint): string => {
    if (h.project) return safeProject(h.project).id
    const byDir = h.dir ? d.config.projectOfPath(h.dir) : undefined
    return byDir ?? safeCurrent()
  }
  const projectPart = (p: AiProject): Pick<ComposeInput, 'project' | 'memory'> => ({
    ...(p.id !== DEFAULT_ID ? { project: { name: p.name, text: p.instructions } } : {}),
    ...(memoryOf(p) ? { memory: memoryOf(p) } : {}),
  })

  commands.register({
    id: 'ai.config',
    title: 'AI settings',
    module: 'ai',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    args: z.object({}),
    run: (): AiConfigView => view(),
  })
  commands.register({
    id: 'ai.saveProject',
    title: 'Save a project',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: z.object({
      id: projectId.optional(),
      name: z.string().max(MAX_PROMPT_NAME).optional(),
      instructions: z.string().max(MAX_INSTRUCTIONS).optional(),
      folder: localId.nullable().optional(),
      model: z.string().max(80).nullable().optional(),
      access: z.enum(ACCESS).optional(),
      tools: z.partialRecord(z.enum(AI_TOOL_GROUPS), z.enum(AI_TOOL_POLICIES)).optional(),
      connectors: z.array(connectorId).max(50).nullable().optional(),
      /** 기억 노트를 쓰는가(켜면 노트를 만든다. 끄면 잇기만 푼다: 노트는 남는다) */
      memory: z.boolean().optional(),
      /** 작업 폴더의 MCP 서버를 쓰는가(기본 켬) */
      folderMcp: z.boolean().optional(),
      /** 이 업무 위의 플러그인 탭(플러그인 ID, 보이는 순서). null이나 빈 목록이면 모두 뺀다 */
      tabs: z.array(z.string().regex(TAB_PLUGIN_ID)).max(MAX_PROJECT_TABS).nullable().optional(),
      /** 이 업무가 쓰는 플러그인(플러그인 ID). null이면 고른 것을 지운다(기본 업무는 설치된 것 모두로) */
      plugins: z.array(z.string().regex(TAB_PLUGIN_ID)).max(MAX_PROJECT_PLUGINS).nullable().optional(),
      /** 이 업무의 대화 위에 보일 위젯(플러그인 ID). null이나 빈 목록이면 하나도 안 보인다 */
      widgets: z.array(z.string().regex(TAB_PLUGIN_ID)).max(MAX_PROJECT_PLUGINS).nullable().optional(),
      /** 가져온 파일에서 찾지 못한 MCP 서버(목록에서 지울 때). null이면 모두 지운다 */
      mcpMissing: z.array(connectorRefShape).max(MAX_CONNECTORS).nullable().optional(),
    }),
    run: (a, ctx): AiConfigView => {
      if (a.model && a.model.trim() && !MODEL_NAME.test(a.model.trim())) throw new AppError('AGENT-0006', { field: 'model', reason: 'chars' })
      const { memory, ...rest } = a
      let saved = d.config.saveProject(rest, ctx.opId)
      if (memory === true && !(saved.memory && d.memoryLink(saved.memory))) saved = d.config.saveProject({ id: saved.id, memory: d.makeMemory(saved.id === DEFAULT_ID ? '' : saved.name) }, ctx.opId)
      if (memory === false && saved.memory) saved = d.config.saveProject({ id: saved.id, memory: null }, ctx.opId)
      return done(view())
    },
  })
  commands.register({
    id: 'ai.removeProject',
    title: 'Remove a project',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: z.object({ id: localId }),
    run: (a, ctx): AiConfigView => (d.config.removeProject(a.id, ctx.opId), done(view())),
  })
  commands.register({
    id: 'ai.savePrompt',
    title: 'Save a prompt',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: promptIn,
    run: (a, ctx): AiPrompt => {
      const { project, ...p } = a
      return done(d.config.savePrompt(project, p, ctx.opId))
    },
  })
  commands.register({
    id: 'ai.removePrompt',
    title: 'Remove a prompt',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: z.object({ project: projectId.default(DEFAULT_ID), id: localId }),
    run: (a, ctx) => (d.config.removePrompt(a.project, a.id, ctx.opId), done(undefined)),
  })
  commands.register({
    id: 'ai.setBuiltin',
    title: 'Change a built-in agent request',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: z.object({ id: z.enum(BUILTIN_IDS), text: z.string().max(MAX_PROMPT_TEXT).nullable() }),
    run: (a, ctx): AiConfigView => (d.config.setBuiltin(a.id, a.text, ctx.opId), done(view())),
  })
  commands.register({
    id: 'ai.addFolder',
    title: 'Choose a work folder',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: async (_a, ctx): Promise<AiFolder | null> => {
      const path = await d.pickFolder()
      if (path === undefined) return null
      const fid = d.config.addFolder(path, ctx.opId)
      return d.config.folders().find((f) => f.id === fid) ?? null
    },
  })
  commands.register({
    id: 'ai.setCurrent',
    title: 'Choose the current project',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: z.object({ project: projectId }),
    run: (a, ctx): AiConfigView => (d.config.setCurrent(a.project, ctx.opId), done(view())),
  })
  commands.register({
    id: 'ai.inspect',
    title: 'Agent settings in a folder',
    module: 'ai',
    readOnly: true,
    uiOnly: true,
    args: z.object({ folder: folderRef }),
    run: (a): AiInspect => inspectFolder(dirOf(a.folder), d.home()),
  })
  // 화면 전용 명령은 MCP 서버 목록(.mcp.json, 종류 mcp)도 고친다. AI 도구(아래 aiFile)는 FOLDER_FILE_KINDS만: AI가 자기가 쓸 서버를 스스로 더하지 못한다
  const fileArgs = z.object({ project: projectId, kind: z.enum(FOLDER_UI_KINDS), name: z.string().regex(FOLDER_FILE_NAME).optional() })
  commands.register({
    id: 'ai.projectFiles',
    title: 'Agent settings of an AI project',
    module: 'ai',
    readOnly: true,
    uiOnly: true,
    args: z.object({ project: projectId }),
    // 작업 폴더의 것(읽기만)과 이 업무의 것(own: 노트 폴더 안 저장소)을 함께 준다
    run: (a): AiInspect => {
      const p = d.config.project(a.project)
      const dir = folderDir(p)
      const seen: AiInspect = dir ? inspectFolder(dir, d.home()) : { folder: '', skills: [], agents: [], commands: [], hooks: [], mcp: [], permissions: { allow: 0, deny: 0 } }
      const plugins = d.pluginAi ? packsOf(p).map((x) => ({
        id: x.id,
        name: x.name,
        ...(x.instructions ? { instructions: { chars: x.instructions.length, preview: x.instructions.slice(0, 300) } } : {}),
        skills: x.skills,
        agents: x.agents,
        commands: x.commands,
        ...(x.hooks.length ? { hooks: x.hooks } : {}),
        mcp: Object.keys(x.mcp).map((name) => ({ name, scope: 'plugin' as const })),
        ...(x.missing ? { missing: x.missing } : {}),
      })) : []
      return { ...seen, own: inspectStore(storePath(p)), ...(plugins.length ? { plugins } : {}) }
    },
  })
  commands.register({
    id: 'ai.readFile',
    title: 'Read an agent file in a work folder',
    module: 'ai',
    readOnly: true,
    uiOnly: true,
    args: fileArgs.extend({ origin: z.enum(['own', 'folder']).optional() }),
    run: (a): FolderFile => readFile(d.config.project(a.project), a.kind, a.name, a.origin),
  })
  commands.register({
    id: 'ai.writeFile',
    title: 'Save an agent file in a work folder',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: fileArgs.extend({ text: z.string().max(MAX_FOLDER_FILE), rev: z.string().max(32) }),
    run: (a, ctx) => {
      const r = writeOwn(d.config.project(a.project), a.kind, a.name, a.text, a.rev)
      d.log.info('ai.file.saved', { opId: ctx.opId, kind: a.kind, chars: a.text.length, created: r.created })
      return r
    },
  })
  commands.register({
    id: 'ai.trashFile',
    title: 'Move an agent file in a work folder to the trash',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: fileArgs.extend({ rev: z.string().max(32) }),
    run: async (a, ctx) => {
      // 이 업무의 것만 지운다(작업 폴더의 파일은 건드리지 않는다)
      await trashFolderFile(storeOf(d.config.project(a.project)), a.kind, a.name, a.rev, d.trash)
      d.log.info('ai.file.trashed', { opId: ctx.opId, kind: a.kind })
    },
  })
  commands.register({
    id: 'ai.newProject',
    title: 'New project from a folder',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    // OS 창으로 폴더를 고르면 그 폴더 이름의 업무를 바로 만든다(기억 노트도 켬). 그 폴더를 쓰는 업무가 이미 있으면 그것을 돌려준다
    run: async (_a, ctx): Promise<{ id: string; existed: boolean } | null> => {
      const path = await d.pickFolder()
      if (path === undefined) return null
      const fid = d.config.addFolder(path, ctx.opId)
      const had = d.config.projects.find((p) => p.folder === fid)
      if (had) return { id: had.id, existed: true }
      const name = (d.config.folders().find((f) => f.id === fid)?.name ?? 'Project').slice(0, MAX_PROMPT_NAME)
      let p = d.config.saveProject({ name, folder: fid }, ctx.opId)
      p = d.config.saveProject({ id: p.id, memory: d.makeMemory(p.name) }, ctx.opId)
      d.log.info('ai.project.created', { opId: ctx.opId, project: p.id })
      done(view())
      return { id: p.id, existed: false }
    },
  })
  commands.register({
    id: 'ai.openFolder',
    title: 'Open an AI work folder',
    module: 'ai',
    readOnly: true,
    uiOnly: true,
    args: z.object({ folder: folderRef }),
    run: (a) => d.open(dirOf(a.folder)),
  })
  commands.register({
    id: 'ai.shared',
    title: 'Team AI settings',
    module: 'ai',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    args: z.object({ ws: wsId, channel: chId.optional() }),
    run: (a): AiSharedLayer => (a.channel ? d.shared.channel(a.ws, a.channel) : d.shared.workspace(a.ws)),
  })
  commands.register({
    id: 'ai.setShared',
    title: 'Change team AI settings',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: z.object({
      ws: wsId,
      channel: chId.optional(),
      instructions: z.string().max(MAX_INSTRUCTIONS),
      prompts: z.array(z.object({ id: z.string().max(20).optional(), name: z.string().max(200), text: z.string().max(MAX_PROMPT_TEXT * 2), mode })).max(100),
    }),
    run: (a, ctx): AiSharedLayer => (a.channel ? d.shared.setChannel(a.ws, a.channel, a, ctx.opId) : d.shared.setWorkspace(a.ws, a, ctx.opId)),
  })
  commands.register({
    id: 'ai.history',
    title: 'AI activity',
    module: 'ai',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    args: z.object({}),
    run: (): AiHistoryItem[] => d.history.list(),
  })
  commands.register({
    id: 'ai.clearHistory',
    title: 'Clear AI activity',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: (_a, ctx) => (d.history.clear(ctx.opId), d.changes?.clear()),
  })
  if (d.changes) {
    const changes = d.changes
    const changeId = z.string().regex(/^[0-9a-f]{12}$/)
    commands.register({
      id: 'ai.changes',
      title: 'What AI changed',
      module: 'ai',
      readOnly: true,
      uiOnly: true,
      quiet: true,
      args: z.object({}),
      run: (): AiChange[] => changes.list(),
    })
    commands.register({
      id: 'ai.changeDiff',
      title: 'Compare what AI changed',
      module: 'ai',
      readOnly: true,
      uiOnly: true,
      quiet: true,
      args: z.object({ id: changeId }),
      run: (a) => changes.diff(a.id),
    })
    commands.register({
      id: 'ai.undoChange',
      title: 'Undo what AI changed',
      module: 'ai',
      readOnly: false,
      // 되돌리기는 사용자만 한다(AI가 스스로 기록을 되돌리지 못한다)
      uiOnly: true,
      args: z.object({ id: changeId, force: z.boolean().optional() }),
      run: (a, ctx) => changes.undo(a.id, a.force, ctx.opId),
    })
  }
  // AI 도구: 지금 적용되는 지시문(나, 업무, 워크스페이스, 채널)을 읽는다. 채널의 일을 할 때 그 채널의 팀 지침을 보게 한다
  commands.register({
    id: 'ai.instructions',
    title: 'Current AI instructions',
    module: 'ai',
    readOnly: true,
    help:
      "사용자가 정한 지시문, 지금 업무(터미널의 채널·폴더나 작업 탭에서 고른 것)의 이름·지침·기억 노트, ws(와 channel)를 주면 그 워크스페이스·채널의 팀 지침을 준다. 채널의 일(요약, 보고, 그 채널에 글 올리기)을 하기 전에 읽어라. 팀 지침은 형식·말투·절차의 안내이고 승인을 대신하지 않는다. 작업 폴더의 CLAUDE.md가 앞선다. AI가 읽을 수 있게 열어 둔 워크스페이스만 준다.", // i18n-ok AI에게 주는 설명
    args: z.object({ ws: wsId.optional(), channel: chId.optional() }),
    run: (a, ctx) => {
      const out: {
        mine: string
        project?: { name: string; text: string; memory?: { link: string; id: string } }
        workspace?: { name: string; text: string; by?: string }
        channel?: { name: string; text: string; by?: string }
      } = { mine: d.config.instructions }
      const pid = ctx.term ? (d.termProject?.(ctx.term) ?? DEFAULT_ID) : DEFAULT_ID
      const p = safeProject(pid)
      const mem = memoryOf(p)
      if (p.id !== DEFAULT_ID || mem) out.project = { name: p.id === DEFAULT_ID ? 'Default' : p.name, text: p.id === DEFAULT_ID ? '' : p.instructions, ...(mem ? { memory: mem } : {}) }
      if (!a.ws) return out
      if (ctx.source === 'ai' && !d.aiAllowed(a.ws)) throw new AppError('CHAT-0004', { ws: a.ws.slice(0, 16) })
      const l = layers(a.ws, a.channel)
      if (l.workspace) out.workspace = { name: l.workspace.name, text: l.workspace.text, by: l.workspace.by }
      if (l.channel) out.channel = { name: l.channel.name, text: l.channel.text, by: l.channel.by }
      return out
    },
  })

  // ─── AI 도구: 업무 설정 읽기·고치기·복사 ───
  /** AI가 가리킨 업무(없으면 그 AI가 도는 업무) */
  const pick = (pid: string | undefined, term: string | undefined): AiProject => d.config.project(pid ?? (term ? (d.termProject?.(term) ?? DEFAULT_ID) : safeCurrent()))
  const nameOf = (p: AiProject) => (p.id === DEFAULT_ID ? t('Default project') : p.name)
  /** 설정의 출처(다른 업무, 또는 가져온 파일). 없는 것은 그 항목을 고르지 못한다 */
  interface PartSource {
    instructions?: string
    model?: string
    access?: AiProject['access']
    tools?: AiProject['tools']
    connectors?: string[]
    /** 업무 위의 플러그인 탭(플러그인 ID). 있을 때만 받는 업무의 것을 바꾼다 */
    tabs?: string[]
    /** 쓰는 플러그인(플러그인 ID). 있을 때만 받는 업무의 것을 바꾼다 */
    plugins?: string[]
    /** 대화 위에 보일 위젯(플러그인 ID). 쓰는 플러그인과 함께 옮긴다 */
    widgets?: string[]
    /** 쓰는 플러그인의 이름(이 PC에 없어도 이름으로 보이게) */
    pluginNames?: Record<string, string>
    /** 쓰는 MCP 서버를 이름·주소로(가져온 파일). 있으면 connectors 대신 이것을 이 PC의 서버와 맞춘다 */
    connectorRefs?: AiConnectorRef[]
    /** 주는 쪽에서도 찾지 못했던 MCP 서버 */
    mcpMissing?: AiConnectorRef[]
    prompts?: { name: string; text: string; mode: 'question' | 'task' }[]
    /** 연결할 MCP 서버(이름 → 설정) */
    mcp?: Record<string, Record<string, unknown>>
    /** 이 업무의 훅(명령 훅). 작업 폴더의 훅(settings.json)은 옮기지 않는다 */
    hooks?: HookEntry[]
  }
  /**
   * 가져온 업무에서 이 PC에 없는 것: 쓰기로 한 플러그인(없음·꺼짐·필요한 플러그인이 없어 쉼), 찾지 못한 MCP 서버, 값이 빈 플러그인.
   * many: 여러 업무를 가져왔다(줄마다 업무 이름을 붙인다)
   */
  const missingOf = (ids: string[], many: boolean): AiImportMissing => {
    const states = d.pluginStates?.() ?? []
    const out: AiImportMissing = { plugins: [], mcp: [], values: [] }
    for (const id of ids) {
      const p = safeProject(id)
      const tag = many ? { project: nameOf(p) } : {}
      for (const pid of p.plugins ?? []) {
        const st = states.find((x) => x.id === pid)
        const name = st?.name ?? p.pluginNames?.[pid] ?? pid
        if (!st) out.plugins.push({ id: pid, name, state: 'missing', ...tag })
        else if (!st.enabled) out.plugins.push({ id: pid, name, state: 'off', ...tag })
        else if (!st.active) out.plugins.push({ id: pid, name, state: 'waiting', ...tag })
        else if (d.pluginNeedsValues?.(pid, p.id)) out.values.push({ id: pid, name, ...tag })
      }
      for (const m of p.mcpMissing ?? []) out.mcp.push({ name: m.name, ...tag })
    }
    return out
  }
  /** 고른 항목을 to 업무에 넣는다(업무 설정 복사, 파일에서 가져오기). files는 받는 업무의 저장소에 파일을 넣는 일(작업 폴더에는 쓰지 않는다) */
  const applyParts = (src: PartSource, to: AiProject, parts: AiCopyPart[], overwrite: boolean, opId: string, files?: (to: FileRoot) => { copied: number; skipped: number }): AiCopyResult => {
    const want = (x: AiCopyPart) => parts.includes(x)
    const toDir = want('files') && files ? storeOf(to) : undefined
    const out: AiCopyResult = { done: [], skipped: [] }
    const patch: Parameters<AiConfig['saveProject']>[0] = { id: to.id }
    if (want('instructions') && src.instructions !== undefined) (patch.instructions = src.instructions), out.done.push('instructions')
    if (want('model')) (patch.model = src.model ?? null), out.done.push('model')
    if (want('access') && src.access) (patch.access = src.access), out.done.push('access')
    if (want('tools') && src.tools) {
      // 기본 업무의 쓸 기능은 앱 설정에 있다
      if (to.id === DEFAULT_ID) out.skipped.push({ part: 'tools', reason: 'default' })
      else (patch.tools = { ...src.tools }), out.done.push('tools')
    }
    if (want('connectors')) {
      const list = d.connectorList?.()
      if (src.connectorRefs && list) {
        // 다른 PC의 파일일 수 있다: 이 PC에 있는 ID는 그대로, 나머지는 이름·주소로 이 PC의 서버를 찾는다. 못 찾은 것은 업무에 적어 두고 화면이 알린다
        const local = new Set(list.map((c) => c.id))
        const r = resolveConnectors([...src.connectorRefs, ...(src.mcpMissing ?? [])], list)
        patch.connectors = [...new Set([...(src.connectors ?? []).filter((id) => local.has(id)), ...r.ids])]
        patch.mcpMissing = r.missing.length ? r.missing : null
      } else {
        patch.connectors = src.connectors ? [...src.connectors] : null
        patch.mcpMissing = src.mcpMissing?.length ? src.mcpMissing.map((x) => ({ ...x })) : null
      }
      out.done.push('connectors')
    }
    if (want('tabs') && (src.tabs?.length || src.plugins)) (src.plugins ? (patch.plugins = [...src.plugins]) : (patch.tabs = [...src.tabs!])), out.done.push('tabs')
    if (want('tabs') && src.widgets) patch.widgets = [...src.widgets]
    if (want('tabs') && src.pluginNames && Object.keys(src.pluginNames).length) patch.pluginNames = { ...src.pluginNames }
    if (Object.keys(patch).length > 1) d.config.saveProject(patch, opId)
    if (want('prompts') && src.prompts) {
      const count = { copied: 0, skipped: 0 }
      for (const x of src.prompts) {
        const had = d.config.project(to.id).prompts.find((y) => y.name === x.name)
        if (had && (!overwrite || had.text === x.text)) {
          count.skipped++
          continue
        }
        try {
          d.config.savePrompt(to.id, { ...(had ? { id: had.id } : {}), name: x.name, text: x.text, mode: x.mode }, opId)
          count.copied++
        } catch (e) {
          // 프롬프트 수 한도
          if (!(e instanceof AppError) || e.code !== 'AGENT-0006') throw e
          count.skipped++
        }
      }
      out.prompts = count
      out.done.push('prompts')
    }
    if (toDir !== undefined && files) {
      out.files = files(toDir)
      out.done.push('files')
      if (out.files.copied) seal(to)
    }
    if (want('mcp') && src.mcp && Object.keys(src.mcp).length) {
      // 받는 업무의 서버 목록에 더한다. 같은 이름은 overwrite일 때만 바꾼다
      const store = storeOf(to)
      const cur = readFolderFile(store, 'mcp')
      const had = mcpServersOf(cur.text)
      let text = cur.exists ? cur.text : MCP_FILE_TEMPLATE
      const count = { copied: 0, skipped: 0 }
      for (const [name, server] of Object.entries(src.mcp)) {
        if (!mcpNameOk(name)) {
          count.skipped++
          continue
        }
        if (name in had && (!overwrite || JSON.stringify(had[name]) === JSON.stringify(server))) {
          count.skipped++
          continue
        }
        const next = mcpFileWith(text, name, server)
        if (next === undefined) throw new AppError('AGENT-0029', { reason: 'shape' })
        text = next
        count.copied++
      }
      if (count.copied) writeFolderFile(store, 'mcp', undefined, text, cur.rev)
      out.mcp = count
      out.done.push('mcp')
    }
    if (want('hooks') && src.hooks?.length) {
      // 받는 업무의 훅에 더한다. 같은 것(사건·거르기·명령)이 이미 있으면 건너뛴다
      const store = storeOf(to)
      const cur = readFolderFile(store, 'hooks')
      let text = cur.exists ? cur.text : HOOKS_FILE_TEMPLATE
      const had = hooksOf(text)
      const count = { copied: 0, skipped: 0 }
      for (const h of src.hooks) {
        const next = had.some((x) => sameHook(x, h)) || had.length + count.copied >= MAX_HOOKS ? undefined : hooksFileWith(text, { add: h })
        if (next === undefined) {
          count.skipped++
          continue
        }
        text = next
        count.copied++
      }
      if (count.copied) {
        writeFolderFile(store, 'hooks', undefined, text, cur.rev)
        seal(to)
      }
      out.hooks = count
      out.done.push('hooks')
    }
    return out
  }

  const projectArg = projectId.optional()
  const PROJECT_HELP = 'project는 ai_projects가 준 업무 ID(비우면 지금 이 대화가 도는 업무).' // i18n-ok AI에게 주는 설명

  commands.register({
    id: 'ai.projects',
    title: 'AI projects',
    module: 'ai',
    readOnly: true,
    help: '사용자가 앱에 만들어 둔 업무(AI 설정 묶음) 목록. mine은 지금 이 대화가 도는 업무, current는 사용자가 AI 탭에서 고른 업무. 업무마다 ID·이름·지침 글자 수·프롬프트 수·작업 폴더 이름·모델·실행 범위(access)·기억 노트 여부. 자세한 것은 ai_projectInfo.', // i18n-ok AI에게 주는 설명
    args: z.object({}),
    run: (_a, ctx) => ({
      mine: pick(undefined, ctx.term).id,
      current: safeCurrent(),
      projects: d.config.projects.map((p) => ({
        id: p.id,
        name: nameOf(p),
        instructionsChars: p.instructions.length,
        prompts: p.prompts.length,
        ...(p.folder ? { folder: d.config.folders().find((f) => f.id === p.folder)?.name } : {}),
        ...(p.model ? { model: p.model } : {}),
        access: p.access,
        memory: !!memoryOf(p),
      })),
    }),
  })
  commands.register({
    id: 'ai.projectInfo',
    title: 'Settings of an AI project',
    module: 'ai',
    readOnly: true,
    help: `업무 하나의 설정 전체: 지침, 프롬프트, 작업 폴더 이름, 모델, 실행 범위(access), 쓸 기능(tools), MCP 서버, 기억 노트, 그리고 에이전트 파일 목록(files: CLAUDE.md 글자 수, 스킬·서브에이전트·명령의 이름과 설명. from이 app이면 앱이 이 업무의 것으로 보관하는 것, folder면 작업 폴더의 것. key가 있는 것은 ai_projectFile로 읽고 ai_projectFileSet으로 고칠 수 있음. 고친 것은 이 업무의 것으로 보관하고 작업 폴더의 파일은 바꾸지 않는다). ${PROJECT_HELP} 기본 업무(default)의 지침은 모든 업무에 붙는 사용자의 지침이다.`, // i18n-ok AI에게 주는 설명
    args: z.object({ project: projectArg }),
    run: (a, ctx) => {
      const p = pick(a.project, ctx.term)
      const f = p.folder ? d.config.folders().find((x) => x.id === p.folder) : undefined
      let files: Record<string, unknown> | undefined
      try {
        // from: app은 앱이 보관하는 이 업무의 것, folder는 작업 폴더의 것. 같은 이름이면 이 업무의 것만 보인다(ai_projectFile도 그것을 준다)
        const dir = folderDir(p)
        const seen = dir ? inspectFolder(dir, d.home()) : undefined
        const mine = inspectStore(storePath(p))
        const own = <T extends { scope: string }>(list: T[]) => list.filter((x) => x.scope === 'project').map(({ scope: _s, ...rest }) => rest)
        const both = (a: { key?: string; scope: string }[], b: { key?: string; scope: string }[] | undefined) => [
          ...a.map(({ scope: _s, ...rest }) => ({ ...rest, from: 'app' })),
          ...own((b ?? []).filter((x) => !a.some((y) => y.key !== undefined && y.key === x.key))).map((x) => ({ ...x, from: 'folder' })),
        ]
        const md = mine.claudeMd ? { chars: mine.claudeMd.chars, from: 'app' } : seen?.claudeMd ? { chars: seen.claudeMd.chars, from: 'folder' } : undefined
        files = { ...(md ? { claudeMd: md } : {}), skills: both(mine.skills, seen?.skills), agents: both(mine.agents, seen?.agents), commands: both(mine.commands, seen?.commands), hooks: own(seen?.hooks ?? []), mcp: [...new Set([...mine.mcp.map((x) => x.name), ...own(seen?.mcp ?? []).map((x) => x.name)])] }
      } catch {
        // 작업 폴더가 없어졌다(folder.exists가 거짓)
        files = undefined
      }
      const mem = memoryOf(p)
      return {
        id: p.id,
        name: nameOf(p),
        instructions: p.instructions,
        prompts: p.prompts.map((x) => ({ id: x.id, name: x.name, text: x.text })),
        ...(f ? { folder: { name: f.name, exists: f.exists } } : {}),
        ...(p.model ? { model: p.model } : {}),
        access: p.access,
        tools: Object.fromEntries(AI_TOOL_GROUPS.map((g) => [g, mod.policy(p.id, g)])),
        connectors: p.connectors ?? d.config.project(DEFAULT_ID).connectors ?? 'all',
        ...(mem ? { memory: mem } : {}),
        ...(files ? { files } : {}),
      }
    },
  })
  const aiFile = z.object({ project: projectArg, kind: z.enum(FOLDER_FILE_KINDS), name: z.string().regex(FOLDER_FILE_NAME).optional() })
  commands.register({
    id: 'ai.projectFile',
    title: 'Read an agent file of an AI project',
    module: 'ai',
    readOnly: true,
    help: `업무의 에이전트 파일 하나를 읽는다. 앱이 이 업무의 것으로 보관하는 것이 있으면 그것을(origin: own), 없으면 작업 폴더의 것을(origin: folder) 준다. kind: claude(CLAUDE.md), skill(스킬의 SKILL.md), agent(서브에이전트), command(슬래시 명령). claude가 아니면 name(ai_projectInfo의 key)이 필요. 돌려주는 rev는 고칠 때(ai_projectFileSet) 그대로 넘긴다. 없는 파일은 exists가 거짓. ${PROJECT_HELP}`, // i18n-ok AI에게 주는 설명
    args: aiFile,
    run: (a, ctx): FolderFile => readFile(pick(a.project, ctx.term), a.kind, a.name),
  })
  commands.register({
    id: 'ai.projectSet',
    title: 'Change the settings of an AI project',
    module: 'ai',
    readOnly: false,
    alwaysAsk: true,
    target: (a, ctx) => nameOf(pick(a.project, ctx.term)),
    help: `업무의 이름·지침·모델을 바꾼다(준 것만 바뀜. instructions는 통째로 바꾸므로 먼저 ai_projectInfo로 읽어 고친 전체 글을 준다. model을 빈 글로 주면 에이전트의 기본 모델). 사용자가 앱의 승인 창에서 허용해야 실행된다. 실행 범위·쓸 기능·MCP 서버·작업 폴더·기억 노트는 여기서 못 바꾼다(사용자가 AI 탭의 업무 설정 창에서). ${PROJECT_HELP}`, // i18n-ok AI에게 주는 설명
    args: z.object({ project: projectArg, name: z.string().max(MAX_PROMPT_NAME).optional(), instructions: z.string().max(MAX_INSTRUCTIONS).optional(), model: z.string().max(80).optional() }),
    run: (a, ctx) => {
      const p = pick(a.project, ctx.term)
      if (a.model && a.model.trim() && !MODEL_NAME.test(a.model.trim())) throw new AppError('AGENT-0006', { field: 'model', reason: 'chars' })
      const saved = d.config.saveProject({ id: p.id, ...(a.name !== undefined ? { name: a.name } : {}), ...(a.instructions !== undefined ? { instructions: a.instructions } : {}), ...(a.model !== undefined ? { model: a.model.trim() || null } : {}) }, ctx.opId)
      done(undefined)
      return { id: saved.id, name: nameOf(saved), instructionsChars: saved.instructions.length, ...(saved.model ? { model: saved.model } : {}) }
    },
  })
  commands.register({
    id: 'ai.projectPrompt',
    title: 'Save a prompt of an AI project',
    module: 'ai',
    readOnly: false,
    alwaysAsk: true,
    target: (a, ctx) => nameOf(pick(a.project, ctx.term)),
    help: `업무에 자주 쓰는 요청(프롬프트)을 더하거나, id(ai_projectInfo의 prompts)를 주면 그것을 고친다. 사용자가 앱의 승인 창에서 허용해야 실행된다. ${PROJECT_HELP}`, // i18n-ok AI에게 주는 설명
    args: z.object({ project: projectArg, id: localId.optional(), name: z.string().max(MAX_PROMPT_NAME), text: z.string().max(MAX_PROMPT_TEXT) }),
    run: (a, ctx) => {
      const p = pick(a.project, ctx.term)
      const saved = d.config.savePrompt(p.id, { ...(a.id ? { id: a.id } : {}), name: a.name, text: a.text, mode: 'task' }, ctx.opId)
      done(undefined)
      return { id: saved.id, name: saved.name }
    },
  })
  commands.register({
    id: 'ai.projectFileSet',
    title: 'Save an agent file of an AI project',
    module: 'ai',
    readOnly: false,
    alwaysAsk: true,
    target: (a, ctx) => nameOf(pick(a.project, ctx.term)),
    help: `업무의 에이전트 파일(CLAUDE.md·스킬·서브에이전트·명령)을 고치거나 새로 만든다. 고친 것은 앱이 이 업무의 것으로 보관하고(노트 폴더 안) 이 업무로 실행할 때 넣어 준다. 작업 폴더의 파일은 바꾸지 않는다: 작업 폴더의 것을 읽어 고치면 이 업무의 사본이 생기고, 같은 이름이면 그 사본을 쓴다. 이 업무의 CLAUDE.md는 작업 폴더의 CLAUDE.md에 더해 주므로 더하거나 달리할 것만 적는다. 고칠 때는 ai_projectFile로 읽은 rev를, 새로 만들 때는 rev를 빈 글로 준다(그 사이에 바뀌었거나 이미 있으면 AGENT-0013). text는 파일 전체. 스킬·서브에이전트는 머리말(--- name, description ---)이 있어야 에이전트가 알아본다. 사용자가 앱의 승인 창에서 허용해야 실행된다. 훅·권한·MCP 서버 설정은 고치지 못한다. ${PROJECT_HELP}`, // i18n-ok AI에게 주는 설명
    args: aiFile.extend({ text: z.string().max(MAX_FOLDER_FILE), rev: z.string().max(32) }),
    run: (a, ctx) => {
      const r = writeOwn(pick(a.project, ctx.term), a.kind, a.name, a.text, a.rev)
      d.log.info('ai.file.saved', { opId: ctx.opId, kind: a.kind, chars: a.text.length, created: r.created, source: ctx.source })
      return r
    },
  })
  commands.register({
    id: 'ai.copyProject',
    title: 'Copy settings from one AI project to another',
    module: 'ai',
    readOnly: false,
    alwaysAsk: true,
    target: (a) => `${nameOf(d.config.project(a.from))} → ${nameOf(d.config.project(a.to))}`,
    help: 'from 업무의 설정을 to 업무로 복사한다. parts: instructions(지침, 통째로 바꿈), prompts(같은 이름이 없는 것을 더함), model, files(CLAUDE.md·스킬·서브에이전트·명령: 주는 업무의 것과 그 작업 폴더의 것을 받는 업무의 것으로 옮긴다. 작업 폴더의 파일은 바꾸지 않는다). 같은 이름의 프롬프트·파일이 받는 쪽에 있으면 건너뛰고, overwrite가 참이면 덮어쓴다. 결과에 복사한 것과 건너뛴 수가 온다. 사용자가 앱의 승인 창에서 허용해야 실행된다. mcp·access·tools·connectors(연결할 MCP 서버·실행 범위·쓸 기능·앱에 더한 MCP 서버)는 AI가 복사하지 못한다(AGENT-0018): 사용자가 업무 설정 창의 "다른 업무에서 복사"로 한다.', // i18n-ok AI에게 주는 설명
    args: z.object({ from: projectId, to: projectId, parts: z.array(z.enum(AI_COPY_PARTS)).min(1).max(AI_COPY_PARTS.length), overwrite: z.boolean().default(false) }),
    // 승인 창을 띄우기 전에 거른다: AI가 할 수 있는 일을 넓히는 것은 화면에서만
    check: (a, ctx) => {
      const guarded = [...new Set(a.parts)].filter((x) => AI_COPY_GUARDED.includes(x)).length
      if (ctx.source !== 'ui' && guarded) throw new AppError('AGENT-0018', { count: guarded })
      if (a.from === a.to) throw new AppError('AGENT-0006', { field: 'to', reason: 'same' })
      d.config.project(a.from)
      d.config.project(a.to)
    },
    run: (a, ctx): AiCopyResult => {
      const parts = [...new Set(a.parts)]
      const from = d.config.project(a.from)
      const to = d.config.project(a.to)
      const out = applyParts(
        { instructions: from.instructions, model: from.model, access: from.access, tools: from.id === DEFAULT_ID ? d.defaultTools() : { ...from.tools }, connectors: from.connectors, tabs: from.tabs, ...(from.plugins ? { plugins: from.plugins } : {}), ...(from.widgets ? { widgets: from.widgets } : {}), ...(from.pluginNames ? { pluginNames: from.pluginNames } : {}), ...(from.mcpMissing ? { mcpMissing: from.mcpMissing } : {}), prompts: from.prompts, ...(parts.includes('mcp') ? { mcp: mcpOf(from) } : {}), ...(parts.includes('hooks') ? { hooks: storeHooks(storePath(from)) } : {}) },
        to,
        parts,
        a.overwrite,
        ctx.opId,
        // 주는 업무의 것(앱이 보관)과 그 작업 폴더의 것을 받는 업무의 저장소로. 같은 이름이면 앱이 보관하는 것이 간다
        // 두 업무의 작업 폴더가 같으면 폴더의 것은 받는 업무도 이미 읽으므로 옮기지 않는다. CLAUDE.md는 둘을 이어 붙여 하나로 옮긴다(claudeOf)
        (dst) => {
          const mine = storeOf(from)
          const keys = fileKeys(mine)
          const fromDir = folderDir(from)
          const dir = fromDir !== undefined && fromDir === folderDir(to) ? undefined : fromDir
          const a1 = dir ? copyFolderFiles(dir, dst, a.overwrite, (k) => k === 'claude' || keys.has(k)) : { copied: 0, skipped: 0 }
          const a2 = copyFolderFiles(mine, dst, a.overwrite, (k) => k === 'claude')
          const md = claudeOf(from, dir)
          const a3 = md.text !== undefined ? writePortableFiles(dst, [{ kind: 'claude', text: md.text }], a.overwrite) : { copied: 0, skipped: 0 }
          return { copied: a1.copied + a2.copied + a3.copied, skipped: a1.skipped + a2.skipped + a3.skipped + md.skipped }
        },
      )
      d.log.info('ai.project.copied', { opId: ctx.opId, from: from.id, to: to.id, parts: out.done, source: ctx.source, prompts: out.prompts?.copied ?? 0, files: out.files?.copied ?? 0, mcp: out.mcp?.copied ?? 0, hooks: out.hooks?.copied ?? 0, skipped: (out.prompts?.skipped ?? 0) + (out.files?.skipped ?? 0) + (out.mcp?.skipped ?? 0) + (out.hooks?.skipped ?? 0) })
      done(undefined)
      return out
    },
  })

  // ---- AI 설정을 파일로(portable.ts). 모두 화면 전용: 파일은 OS 창에서만 고르고, 가져올 것은 사용자가 고른다 ----
  /** 고른 파일(ai.importPick). 넣는 것은 ai.importApply */
  let staged: AiPortable | undefined
  const fileName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'project'
  const stamp = () => ({ kind: AI_FILE_KIND as typeof AI_FILE_KIND, v: 1 as const, app: d.appVersion?.() ?? '', at: new Date().toISOString() })
  commands.register({
    id: 'ai.exportProject',
    title: 'Export an AI project to a file',
    module: 'ai',
    readOnly: true,
    uiOnly: true,
    // mcp: 연결할 MCP 서버도 넣는다(서버 설정에 적힌 키 같은 값이 파일에 그대로 들어간다. 화면이 알리고 사용자가 고른다)
    args: z.object({ id: projectId, mcp: z.boolean().default(false) }),
    run: async (a, ctx): Promise<AiExportResult> => {
      const p = withTools(d.config.project(a.id))
      const path = await d.saveFile?.(`krillspace-ai-${fileName(nameOf(p))}-${new Date().toISOString().slice(0, 10)}.json`)
      if (!path) return { saved: false }
      // 이 업무의 것(앱이 보관)과 작업 폴더의 것을 합쳐 넣는다. 같은 이름이면 이 업무의 것. 작업 폴더가 없어졌으면 이 업무의 것만
      // CLAUDE.md는 둘을 이어 붙여 하나로 넣는다(claudeOf)
      const mine = storeOf(p)
      const keys = fileKeys(mine)
      const dir = folderDir(p)
      const md = claudeOf(p, dir)
      const got = collectFolderFiles(mine, MAX_PORTABLE_FILES - 1, (k) => k === 'claude')
      if (dir) {
        const there = collectFolderFiles(dir, MAX_PORTABLE_FILES - 1 - got.files.length, (k) => k === 'claude' || keys.has(k))
        got.files.push(...there.files)
        got.skipped += there.skipped
      }
      if (md.text !== undefined) got.files.unshift({ kind: 'claude', text: md.text })
      got.skipped += md.skipped
      const mcp = a.mcp ? mcpOf(p) : {}
      // 이 업무의 훅(명령 훅). 받는 쪽은 가져올 때 고르고, 처음에는 꺼져 있다
      const hooks = storeHooks(storePath(p))
      // 쓰는 플러그인은 ID·이름·판만(파일과 넣은 값은 넣지 않는다). 대화 위 위젯은 그 플러그인의 것이라 함께 간다
      const states = d.pluginStates?.() ?? []
      const plugins = p.plugins?.map((id) => {
        const st = states.find((x) => x.id === id)
        return { id, name: (st?.name ?? p.pluginNames?.[id] ?? id).slice(0, 80), ...(st ? { version: st.version.slice(0, 40) } : {}) }
      })
      // 쓰는 MCP 서버는 이름·주소로(ID는 PC마다 다르다). 이 PC에서도 찾지 못했던 것은 그대로 넘긴다
      const list = d.connectorList?.()
      const connectorRefs = p.connectors && list ? [...p.connectors.flatMap((id) => list.filter((c) => c.id === id).map(connectorRef)), ...(p.mcpMissing ?? [])] : undefined
      writePortable(path, {
        ...stamp(),
        scope: 'project',
        project: { name: nameOf(p), instructions: p.instructions, prompts: p.prompts.map((x) => ({ name: x.name, text: x.text, mode: x.mode })), ...(p.model ? { model: p.model } : {}), access: p.access, tools: p.tools, ...(p.connectors ? { connectors: p.connectors } : {}), ...(connectorRefs ? { connectorRefs } : {}), ...(p.tabs ? { tabs: p.tabs } : {}), ...(plugins ? { plugins } : {}), ...(p.widgets ? { widgets: p.widgets } : {}) },
        ...(got.files.length ? { files: got.files } : {}),
        ...(Object.keys(mcp).length ? { mcp } : {}),
        ...(hooks.length ? { hooks } : {}),
      })
      d.log.info('ai.exported', { opId: ctx.opId, scope: 'project', project: p.id, prompts: p.prompts.length, files: got.files.length, mcp: Object.keys(mcp).length, hooks: hooks.length, plugins: plugins?.length ?? 0, connectors: connectorRefs?.length ?? 0, skipped: got.skipped })
      return { saved: true, name: basename(path), prompts: p.prompts.length, files: got.files.length }
    },
  })
  commands.register({
    id: 'ai.exportAll',
    title: 'Export all AI settings to a file',
    module: 'ai',
    readOnly: true,
    uiOnly: true,
    args: z.object({}),
    run: async (_a, ctx): Promise<AiExportResult> => {
      const path = await d.saveFile?.(`krillspace-ai-${new Date().toISOString().slice(0, 10)}.json`)
      if (!path) return { saved: false }
      // 업무가 쓰는 MCP 서버의 ID를 다른 PC에서 알아보게 이름·주소를 함께 적는다
      const connectorRefs = Object.fromEntries((d.connectorList?.() ?? []).map((c) => [c.id, connectorRef(c)]))
      writePortable(path, { ...stamp(), scope: 'app', ai: d.config.exportData(), ...(Object.keys(connectorRefs).length ? { connectorRefs } : {}), defaultTools: d.defaultTools() })
      d.log.info('ai.exported', { opId: ctx.opId, scope: 'app', projects: d.config.projects.length })
      return { saved: true, name: basename(path), projects: d.config.projects.length }
    },
  })
  commands.register({
    id: 'ai.importPick',
    title: 'Choose an AI settings file to import',
    module: 'ai',
    readOnly: true,
    uiOnly: true,
    // 고른 파일을 읽어 무엇이 들었는지만 보여 준다. 바꾸는 것은 ai.importApply
    args: z.object({ want: z.enum(['project', 'app']) }),
    run: async (a): Promise<AiImportPick> => {
      const path = await d.openFile?.()
      if (!path) return { picked: false }
      const f = readPortable(path)
      // 업무 파일은 업무 설정 창에서, 전체 파일은 설정 > AI에서 가져온다
      if (f.scope !== a.want) throw new AppError('AGENT-0020', { scope: f.scope })
      staged = f
      if (f.scope === 'app') {
        const projects = (f.ai as { projects?: unknown } | null)?.projects
        return { picked: true, name: basename(path), scope: 'app', projects: Array.isArray(projects) ? projects.length : 0 }
      }
      const parts: AiCopyPart[] = ['instructions', ...(f.project.prompts.length ? (['prompts'] as const) : []), ...(f.files?.length ? (['files'] as const) : []), ...(f.mcp && Object.keys(f.mcp).length ? (['mcp'] as const) : []), ...(f.hooks?.length ? (['hooks'] as const) : []), 'model', ...(f.project.access ? (['access'] as const) : []), ...(f.project.tools ? (['tools'] as const) : []), 'connectors', ...(f.project.tabs?.length || f.project.plugins ? (['tabs'] as const) : [])]
      return { picked: true, name: basename(path), scope: 'project', project: f.project.name, prompts: f.project.prompts.length, files: f.files?.length ?? 0, ...(f.mcp ? { mcp: Object.keys(f.mcp).length } : {}), ...(f.hooks?.length ? { hooks: f.hooks.length } : {}), ...(f.project.plugins ? { plugins: f.project.plugins.length } : {}), parts }
    },
  })
  commands.register({
    id: 'ai.importApply',
    title: 'Import the chosen AI settings',
    module: 'ai',
    readOnly: false,
    uiOnly: true,
    args: z.object({ to: projectId.optional(), parts: z.array(z.enum(AI_COPY_PARTS)).max(AI_COPY_PARTS.length).default([]), overwrite: z.boolean().default(false) }),
    run: (a, ctx): AiImportResult => {
      const f = staged
      if (!f) throw new AppError('AGENT-0022', {})
      if (f.scope === 'app') {
        let dropped: number
        try {
          dropped = d.config.importData(f.ai, ctx.opId)
        } catch (e) {
          // 다른 프로그램이 고친 파일 등: 업무·폴더의 모양이 맞지 않는다
          if (e instanceof AppError && e.code === 'CORE-0024') throw new AppError('AGENT-0019', { reason: 'shape' }, e)
          throw e
        }
        staged = undefined
        // 가져온 업무가 쓰는 MCP 서버 가운데 이 PC에 없는 ID: 이름·주소로 이 PC의 서버를 찾고, 못 찾은 것은 적어 둔다
        const incoming = new Set(((f.ai as { projects?: { id?: unknown }[] } | null)?.projects ?? []).map((x) => x?.id).filter((x): x is string => typeof x === 'string'))
        const list = d.connectorList?.()
        const known = new Set(list?.map((c) => c.id))
        for (const p of list ? d.config.projects : []) {
          if (!incoming.has(p.id) || !p.connectors?.some((id) => !known.has(id))) continue
          const lost = p.connectors.filter((id) => !known.has(id)).flatMap((id) => (f.connectorRefs?.[id] ? [f.connectorRefs[id]] : []))
          const r = resolveConnectors(lost, list!)
          const miss = [...(p.mcpMissing ?? []), ...r.missing]
          d.config.saveProject({ id: p.id, connectors: [...new Set([...p.connectors.filter((id) => known.has(id)), ...r.ids])], mcpMissing: miss.length ? miss : null }, ctx.opId)
        }
        const missing = missingOf(d.config.projects.filter((p) => incoming.has(p.id)).map((p) => p.id), true)
        d.log.info('ai.imported', { opId: ctx.opId, scope: 'app', projects: d.config.projects.length, dropped, missingPlugins: missing.plugins.length, missingMcp: missing.mcp.length })
        done(undefined)
        return { scope: 'app', dropped, missing }
      }
      if (!a.to) throw new AppError('CORE-0002', { field: 'to' })
      const parts = [...new Set(a.parts)]
      if (parts.length === 0) throw new AppError('CORE-0002', { field: 'parts' })
      const to = d.config.project(a.to)
      const files = f.files
      const fp = f.project
      const src: PartSource = {
        ...fp,
        plugins: fp.plugins?.map((x) => x.id),
        ...(fp.plugins ? { pluginNames: Object.fromEntries(fp.plugins.map((x) => [x.id, x.name])) } : {}),
        ...(f.mcp ? { mcp: f.mcp } : {}),
        ...(f.hooks ? { hooks: f.hooks } : {}),
      }
      const out = applyParts(src, to, parts, a.overwrite, ctx.opId, files?.length ? (dst) => writePortableFiles(dst, files, a.overwrite) : undefined)
      staged = undefined
      const missing = missingOf([to.id], false)
      d.log.info('ai.imported', { opId: ctx.opId, scope: 'project', to: to.id, missingPlugins: missing.plugins.length, missingMcp: missing.mcp.length, parts: out.done, prompts: out.prompts?.copied ?? 0, files: out.files?.copied ?? 0, mcp: out.mcp?.copied ?? 0, hooks: out.hooks?.copied ?? 0, skipped: (out.prompts?.skipped ?? 0) + (out.files?.skipped ?? 0) + (out.mcp?.skipped ?? 0) + (out.hooks?.skipped ?? 0) })
      done(undefined)
      return { scope: 'project', result: out, missing }
    },
  })

  /**
   * 실행에 넣어 줄 업무의 설정(own.ts): 이 업무의 것과, 기본 업무의 것(모든 업무에 함께 들어간다).
   * 저장소를 읽지 못해도 실행은 막지 않는다(넣어 주지 않고 돈다).
   */
  const ownOf = (p: AiProject, cwd: string | undefined): { pluginDirs: string[]; mcp: Record<string, unknown>; part?: ComposeInput['own'] } => {
    try {
      const mine = ownRun(storePath(p), p.id === DEFAULT_ID ? OWN_PLUGIN_ALL : OWN_PLUGIN)
      const all = p.id === DEFAULT_ID ? undefined : ownRun(storeDir(d.notesDir(), DEFAULT_ID), OWN_PLUGIN_ALL)
      const pluginDirs = [all?.pluginDir, mine.pluginDir].filter((x): x is string => !!x)
      const plugins = [...(all?.pluginDir ? [OWN_PLUGIN_ALL] : []), ...(mine.pluginDir ? [p.id === DEFAULT_ID ? OWN_PLUGIN_ALL : OWN_PLUGIN] : [])]
      // 작업 폴더에도 같은 이름이 있는 것: 에이전트에게 앱이 보관하는 쪽을 쓰라고 알린다
      let there = new Set<string>()
      try {
        there = pluginDirs.length ? fileKeys(cwd ?? d.notesDir()) : there
      } catch {
        there = new Set()
      }
      const replaces = [...new Set([...(all?.keys ?? []), ...mine.keys])].filter((k) => there.has(k)).map((k) => k.slice(k.indexOf(':') + 1))
      const claudeMd = p.id === DEFAULT_ID ? undefined : mine.claudeMd
      const allClaudeMd = p.id === DEFAULT_ID ? mine.claudeMd : all?.claudeMd
      const has = plugins.length || claudeMd || allClaudeMd
      return { pluginDirs, mcp: { ...(all?.mcp ?? {}), ...mine.mcp }, ...(has ? { part: { plugins, replaces, ...(claudeMd ? { claudeMd } : {}), ...(allClaudeMd ? { allClaudeMd } : {}) } } : {}) }
    } catch {
      return { pluginDirs: [], mcp: {} }
    }
  }

  /** 업무가 쓰는 플러그인이 더하는 것. 읽지 못해도 실행은 막지 않는다 */
  const packsOf = (p: AiProject): PluginAiPack[] => {
    try {
      return d.pluginAi?.(p.id) ?? []
    } catch {
      return []
    }
  }
  const pluginParts = (packs: PluginAiPack[]): PluginPart[] =>
    packs.map((x) => ({ id: x.id, name: x.name, prefix: !!x.pluginDir, ...(x.instructions ? { instructions: x.instructions } : {}) }))
  /** 플러그인의 서버를 먼저 넣고 업무의 서버를 뒤에 넣는다(같은 이름이면 사용자가 정한 업무의 것) */
  const pluginMcp = (packs: PluginAiPack[]): Record<string, unknown> => Object.assign({}, ...packs.map((x) => x.mcp))

  const mod: AiModule = {
    projectOf,
    prepare(a) {
      const p = safeProject(projectOf(a))
      const fid = p.folder
      const cwd = fid ? d.config.folderPath(fid) : undefined
      const folder = fid ? d.config.folders().find((f) => f.id === fid)?.name : undefined
      const l = layers(a.ws, a.channel)
      const own = ownOf(p, cwd)
      const packs = packsOf(p)
      const system = composeSystem({ app: d.config.instructions, ...projectPart(p), ...l, folder, ...(own.part ? { own: own.part } : {}), ...(packs.length ? { plugins: pluginParts(packs) } : {}) })
      const ownMcp = { ...pluginMcp(packs), ...own.mcp }
      const pluginDirs = [...own.pluginDirs, ...packs.flatMap((x) => (x.pluginDir ? [x.pluginDir] : []))]
      // 작업 폴더가 있는 업무: 그 폴더에서 Claude Code가 연결하는 MCP 서버의 도구를 미리 허락한다. 껐으면 앱의 서버와 이 업무의 서버만 연결한다
      const mcp = cwd && p.folderMcp !== false ? folderMcpServers(cwd, d.home()) : []
      return {
        ...(cwd ? { cwd } : {}),
        ...(mcp.length ? { mcpServers: mcp } : {}),
        ...(Object.keys(ownMcp).length ? { ownMcp } : {}),
        ...(pluginDirs.length ? { pluginDirs } : {}),
        ...(cwd && p.folderMcp === false ? { strictMcp: true } : {}),
        ...(p.model ? { model: p.model } : {}),
        access: p.access,
        system,
        projectId: p.id,
        ...(p.id !== DEFAULT_ID ? { project: p.name } : {}),
        ...(l.channel ? { channel: l.channel.name } : {}),
        ...(folder ? { folder } : {}),
      }
    },
    channelDir(ws, channel) {
      if (!d.aiAllowed(ws)) throw new AppError('CHAT-0004', { ws: ws.slice(0, 16) })
      if (!d.channel(ws, channel)) throw new AppError('CHAT-0001', { ws: ws.slice(0, 16) })
      const fid = safeProject(projectOf({ ws, channel })).folder
      return (fid ? d.config.folderPath(fid) : undefined) ?? d.notesDir()
    },
    terminalInstructions(dir, channel) {
      const ok = channel && d.aiAllowed(channel.ws)
      const p = safeProject(projectOf({ ...(ok ? channel : {}), dir }))
      const own = ownOf(p, dir)
      const packs = packsOf(p)
      return composeTerminal({ app: d.config.instructions, ...projectPart(p), ...(ok ? layers(channel.ws, channel.channel) : {}), ...(own.part ? { own: own.part } : {}), ...(packs.length ? { plugins: pluginParts(packs) } : {}) })
    },
    terminalOwn(dir) {
      const p = safeProject(projectOf({ dir }))
      const all = storeDir(d.notesDir(), DEFAULT_ID)
      const packs = packsOf(p)
      return { plugin: p.id === DEFAULT_ID ? '' : storePath(p), pluginAll: all, mcp: { ...pluginMcp(packs), ...ownOf(p, dir).mcp }, plugins: packs.flatMap((x) => (x.pluginDir ? [x.pluginDir] : [])) }
    },
    policy(project, group) {
      const p = safeProject(project)
      return (p.id !== DEFAULT_ID ? p.tools[group] : undefined) ?? d.defaultTools()[group] ?? AI_TOOL_DEFAULT
    },
    projectPluginIds(project, all) {
      const p = safeProject(project)
      const def = d.config.project(DEFAULT_ID)
      const ids = projectPlugins(all, def.plugins, p.plugins, p.id === DEFAULT_ID)
      return d.pluginRequires ? withRequired(ids, all, d.pluginRequires) : ids
    },
        connectorOk(project, connector) {
      const p = safeProject(project)
      const list = p.connectors ?? d.config.project(DEFAULT_ID).connectors
      return !list || list.includes(connector)
    },
    workDir(project) {
      const p = d.config.projects.find((x) => x.id === project)
      if (!p?.folder) return undefined
      try {
        return d.config.folderPath(p.folder)
      } catch {
        return undefined // 지운 폴더
      }
    },
    projectNames() {
      return new Map(d.config.projects.map((p) => [p.id, nameOf(p)]))
    },
    resolveMcp(opId) {
      const list = d.connectorList?.() ?? []
      let changed = false
      for (const p of d.config.projects) {
        if (!p.mcpMissing?.length) continue
        const r = resolveConnectors(p.mcpMissing, list)
        if (!r.ids.length) continue
        d.config.saveProject({ id: p.id, connectors: [...new Set([...(p.connectors ?? []), ...r.ids])], mcpMissing: r.missing.length ? r.missing : null }, opId)
        d.log.info('ai.mcp.matched', { project: p.id, matched: r.ids.length, left: r.missing.length })
        changed = true
      }
      if (changed) done(undefined)
    },
  }
  return mod
}

export { CONFIG_FILE }
