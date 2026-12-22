// 플러그인 묶음의 설명서(plugin.json)와 권한 검사.
// 설명서는 플러그인 제작자가 쓴 것이므로 모양과 길이를 모두 확인한다. 화면과 승인 창에는 글자로만 그린다.

import { z } from 'zod'
import { MCP_SERVER_NAME } from '../../shared/aifiles'
import { BROWSER_CONTROL_PERMISSION, BROWSER_PERMISSION, VAR_NAME, varRefs, COMPOSER_WHERE, DATA_PERMISSION, TOOLS_PERMISSION, isWritePermission, MAX_OAUTH_CLIENTS, MAX_PLUGIN_KEYS, NET_PERMISSION, OAUTH_NAME, PERMISSIONS, PLUGIN_SPEC, WIDGET_HEIGHT, type ComposerWhere, type PluginPlaces } from '../../shared/plugins'

export const MANIFEST_FILE = 'plugin.json'
/** 코드 플러그인을 띄우는 문서. 메인이 만들어 준다(플러그인 폴더에 같은 이름이 있으면 무시) */
export const HOST_PAGE = '__host__.html'

/** 플러그인 ID: 명령 ID의 한 마디이자 주소의 호스트 이름이 되므로 영문 소문자와 숫자만 */
export const PLUGIN_ID = /^[a-z][a-z0-9]{1,30}$/
/** 플러그인 안의 파일 경로: 폴더 밖을 가리키지 못하게 */
const REL_PATH = /^(?!\/)(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9._/-]{1,200}$/
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}]+$/u)

const permission = z.string().refine((p) => p in PERMISSIONS || NET_PERMISSION.test(p) || BROWSER_PERMISSION.test(p) || BROWSER_CONTROL_PERMISSION.test(p) || DATA_PERMISSION.test(p) || TOOLS_PERMISSION.test(p), { message: 'permission' })

const page = z.string().regex(REL_PATH).refine((p) => p.endsWith('.html'))

const command = z.object({
  name: z.string().regex(/^[a-z][a-zA-Z0-9]{0,40}$/),
  title: text(80),
  readOnly: z.boolean().default(false),
  help: z.string().max(1000).optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
})

const commandName = z.string().regex(/^[a-z][a-zA-Z0-9]{0,40}$/)

/** 설명서 하나가 내놓을 수 있는 데이터의 가짓수 */
export const MAX_DATA_SOURCES = 8

/**
 * 내놓는 데이터 한 가지. 값은 자기 명령의 이름이다.
 * search는 { query, limit }를 받아 { items: [{ id, title, detail?, link? }] }를 돌려주는 읽기 명령,
 * read(있으면)는 { id }를 받아 { title?, text, link? }를 돌려주는 읽기 명령.
 * app(기본 true): 앱의 통합 검색·작업 탭의 @·노트의 링크 넣기에 내놓는가.
 * plugins(기본 없음): 읽어도 되는 다른 플러그인. 'all'이면 모두, 아니면 그 ID들
 */
const dataSource = z.object({
  name: commandName,
  title: text(40),
  search: commandName,
  read: commandName.optional(),
  app: z.boolean().default(true),
  plugins: z.union([z.literal('all'), z.array(z.string().regex(PLUGIN_ID)).max(32)]).default([]),
})

/**
 * OAuth 연결 하나. clientId(와 clientSecret)를 적어 배포하면 사용자는 아무것도 넣지 않고 바로 로그인한다.
 * 적지 않으면 앱이 설정 화면 위에 넣는 칸을 보인다. 어느 쪽이든 사용자는 자기 값으로 바꿀 수 있다.
 * needsSecret: 사용자가 자기 값을 넣을 때 보안 비밀도 받아야 하는 서비스(Google의 데스크톱 앱, GitHub의 OAuth 앱)
 */
const oauthClient = z
  .object({
    title: text(40).optional(),
    clientId: z.string().trim().min(1).max(400).optional(),
    clientSecret: z.string().trim().min(1).max(400).optional(),
    needsSecret: z.boolean().default(false),
  })
  .refine((c) => !c.clientSecret || !!c.clientId, { message: 'oauthSecretNeedsId' })
  .refine((c) => !(c.needsSecret && c.clientId && !c.clientSecret), { message: 'oauthNeedsSecret' })

/** API 키 연결 하나(spec 7). user를 적으면 키와 함께 사용자 이름(예: 이메일)도 받아 Basic으로 보낸다 */
const apiKey = z.object({
  title: text(40).optional(),
  user: text(40).optional(),
})

/** 플러그인이 업무의 AI에 연결하는 MCP 서버 하나: 원격(http·sse) 또는 이 컴퓨터에서 띄우는 것(command). 문자열의 ${PLUGIN_DIR}은 설치 폴더로 바뀐다 */
const mcpServer = z.union([
  z.object({ type: z.enum(['http', 'sse']), url: z.string().max(500).refine((u) => u.startsWith('${var:') || (/^https?:\/\//.test(u) && URL.canParse(u))), headers: z.record(z.string().regex(/^[A-Za-z0-9-]{1,64}$/), z.string().max(500)).optional() }).strict(),
  z
    .object({
      command: z.string().min(1).max(200),
      args: z.array(z.string().max(500)).max(32).default([]),
      env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), z.string().max(500)).optional(),
    })
    .strict(),
])
/** MCP 서버 이름: 앱 자신(krillspace)과 도구 이름을 흉내 낼 수 있는 이름(__)은 받지 않는다 */
const mcpName = z.string().regex(MCP_SERVER_NAME).refine((n) => !n.includes('__') && n.toLowerCase() !== 'krillspace')
/** 변수 하나(spec 8). 비밀 변수는 처음 값을 갖지 않는다 */
const varDecl = z
  .object({
    title: text(40),
    help: z.string().max(200).optional(),
    secret: z.boolean().default(false),
    optional: z.boolean().default(false),
    default: z.string().max(500).optional(),
  })
  .strict()
  .refine((v) => !(v.secret && v.default !== undefined), { message: 'secretDefault' })
/** 한 플러그인의 변수 수 */
export const MAX_PLUGIN_VARS = 16
/** 필요한 플러그인의 최소 판: 1.2.3 꼴 또는 * */
const minVersion = z.string().regex(/^(\*|\d{1,5}\.\d{1,5}\.\d{1,5})$/)

/** 한 플러그인이 연결하는 MCP 서버 수 */
export const MAX_PLUGIN_MCP = 8
/**
 * 업무의 AI에게 더하는 것(spec 5). dir은 Claude Code 플러그인 모양의 폴더(skills/<이름>/SKILL.md, agents/<이름>.md, commands/<이름>.md),
 * instructions는 지침 파일(.md), mcp는 연결할 MCP 서버. 이 플러그인을 쓰는 업무로 돌 때만 넣는다
 */
const aiPart = z
  .object({
    dir: z.string().regex(REL_PATH).optional(),
    instructions: z.string().regex(REL_PATH).refine((p) => p.endsWith('.md')).optional(),
    mcp: z
      .record(mcpName, mcpServer)
      .refine((o) => Object.keys(o).length <= MAX_PLUGIN_MCP, { message: 'mcpCount' })
      .optional(),
  })
  .strict()
  .refine((a) => a.dir || a.instructions || (a.mcp && Object.keys(a.mcp).length), { message: 'aiEmpty' })

export const manifestSchema = z
  .object({
    /** 설명서 형식의 판(없으면 1). 앱이 아는 것보다 크면 받지 않는다 */
    spec: z.number().int().min(1).max(PLUGIN_SPEC).default(1),
    id: z.string().regex(PLUGIN_ID),
    name: text(40),
    version: z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}([-+][0-9A-Za-z.-]{1,40})?$/),
    description: z.string().max(300).default(''),
    author: z.string().max(80).default(''),
    permissions: z.array(permission).max(32).default([]),
    /** 예전 판(spec 1)의 화면. 플러그인 탭의 설정 화면으로 본다(settings가 따로 있으면 그것이 이긴다) */
    panel: z.object({ title: text(40), entry: page }).optional(),
    /** 플러그인 탭에 띄울 설정·로그인 화면. 제목이 없으면 플러그인 이름 */
    settings: z.object({ title: text(40).optional(), entry: page }).optional(),
    /** 앱형: 왼쪽 줄에 탭으로 나타나는 화면. icon은 앱에 든 아이콘 이름(모르는 이름이면 제목의 첫 글자) */
    app: z.object({ title: text(40), entry: page, icon: z.string().regex(/^[a-zA-Z]{1,20}$/).optional() }).optional(),
    /** 채널 탭형: 채널 위의 탭으로 더할 수 있는 화면. 그 채널의 워크스페이스와 채널 ID를 받는다 */
    channelTab: z.object({ title: text(40), entry: page }).optional(),
    /** 업무 탭형: 작업 탭에서 업무 위의 탭으로 더할 수 있는 화면. 그 업무의 ID를 받는다 */
    projectTab: z.object({ title: text(40), entry: page }).optional(),
    /** 옆 칸형: 작업 탭의 옆 칸("오늘" 칸의 자리)에 대화와 나란히 뜨는 화면. 지금 보는 업무의 ID를 받는다. icon은 app과 같다 */
    workPanel: z.object({ title: text(40), entry: page, icon: z.string().regex(/^[a-zA-Z]{1,20}$/).optional() }).optional(),
    /** 업무별 설정형(spec 4): 작업 탭에서 업무 > 플러그인의 그 플러그인을 누르면 뜨는 창. 그 업무의 ID를 받는다 */
    projectSettings: z.object({ title: text(40).optional(), entry: page }).optional(),
    /** 대화 위 위젯형(spec 4): 업무 대화 위에 늘 보이는 작은 화면(예: 작업 현황판). height는 px(60~400, 기본 140) */
    threadWidget: z.object({ title: text(40), entry: page, height: z.number().int().min(WIDGET_HEIGHT.min).max(WIDGET_HEIGHT.max).default(WIDGET_HEIGHT.default) }).optional(),
    /** 입력 칸 확장형(spec 4): 입력 칸 옆 플러그인 단추로 뜨는 창. in은 놓일 곳(work 작업 탭, chat 채팅, note 노트) */
    composer: z
      .object({ title: text(40), entry: page, icon: z.string().regex(/^[a-zA-Z]{1,20}$/).optional(), in: z.array(z.enum(COMPOSER_WHERE as unknown as [ComposerWhere, ...ComposerWhere[]])).min(1).max(3) })
      .optional(),
    /** 폰 화면형(spec 14): 폰의 플러그인 탭에 보이는 화면. icon은 app과 같다 */
    mobile: z.object({ title: text(40), entry: page, icon: z.string().regex(/^[a-zA-Z]{1,20}$/).optional() }).optional(),
    /** 코드 플러그인: 화면 없이 따로 도는 스크립트 */
    main: z.string().regex(REL_PATH).refine((p) => p.endsWith('.js')).optional(),
    /** 코드 플러그인이 앱에 더하는 명령 */
    commands: z.array(command).max(64).default([]),
    /**
     * 일정 출처: 앱의 일정 탭에 일정을 주는 플러그인. 값은 자기 명령의 이름이다.
     * events는 { from, to }(ISO 시각)를 받아 { events: [{ id, title, start, end, allDay, ... }] }를 돌려주는 읽기 명령,
     * create(있으면)는 { title, start, end?, allDay?, location?, description? }를 받아 { event }를 돌려주는 쓰기 명령
     */
    calendar: z.object({ events: z.string().regex(/^[a-z][a-zA-Z0-9]{0,40}$/), create: z.string().regex(/^[a-z][a-zA-Z0-9]{0,40}$/).optional() }).optional(),
    /**
     * 할 일 출처: 앱의 할 일 목록에 할 일을 주는 플러그인. 값은 자기 명령의 이름이다.
     * list는 { done }을 받아 { tasks: [{ id, title, done, due?, notes?, link?, list? }] }를 돌려주는 읽기 명령,
     * create(있으면)는 { title, due?, notes?, link? }를, update(있으면)는 { id, done?, title?, due?, notes? }를 받아 { task }를 돌려주는 쓰기 명령
     */
    tasks: z
      .object({ list: z.string().regex(/^[a-z][a-zA-Z0-9]{0,40}$/), create: z.string().regex(/^[a-z][a-zA-Z0-9]{0,40}$/).optional(), update: z.string().regex(/^[a-z][a-zA-Z0-9]{0,40}$/).optional() })
      .optional(),
    /**
     * 파일 출처: 앱의 통합 검색에 클라우드 파일(Google Drive, OneDrive 등)을 더하는 플러그인. 값은 자기 명령의 이름이다.
     * search는 { query, limit }를 받아 { files: [{ id, name, link, modified?, kind? }] }를 돌려주는 읽기 명령
     */
    files: z.object({ search: z.string().regex(/^[a-z][a-zA-Z0-9]{0,40}$/) }).optional(),
    /** 내놓는 데이터: 앱과 다른 플러그인이 찾아 쓰게 하는 자기 데이터(누구에게 허용할지는 항목마다 정한다) */
    data: z.array(dataSource).max(MAX_DATA_SOURCES).default([]),
    /** 업무의 AI에게 더하는 것(spec 5). dir·instructions는 ai.extend, mcp는 ai.mcp 권한이 있어야 한다 */
    ai: aiPart.optional(),
    /** 업무마다 사용자가 넣는 값(spec 8). ai.mcp의 headers·env(비밀 아닌 것은 url·args도)와 지침에 ${var:<이름>}으로 채운다 */
    vars: z
      .record(z.string().regex(VAR_NAME), varDecl)
      .refine((o) => Object.keys(o).length <= MAX_PLUGIN_VARS, { message: 'varsCount' })
      .optional(),
    /** 먼저 있어야 하는 플러그인(spec 8): ID → 최소 판 */
    requires: z
      .record(z.string().regex(PLUGIN_ID), minVersion)
      .refine((o) => Object.keys(o).length <= 16, { message: 'requiresCount' })
      .optional(),
    /** OAuth 연결(키는 krillspace.oauth.login의 name). 여기 밝힌 이름의 클라이언트 ID·보안 비밀은 앱이 정한다(로그인 요청의 값은 쓰지 않음) */
    oauth: z
      .record(z.string().regex(OAUTH_NAME), oauthClient)
      .refine((o) => Object.keys(o).length <= MAX_OAUTH_CLIENTS, { message: 'oauthCount' })
      .optional(),
    /** API 키 연결(키는 krillspace.http.request의 auth, krillspace.keys.status의 name). 값은 사용자가 설정 화면 위 "연결 정보"에 넣고 앱이 붙인다 */
    keys: z
      .record(z.string().regex(OAUTH_NAME), apiKey)
      .refine((o) => Object.keys(o).length <= MAX_PLUGIN_KEYS, { message: 'keysCount' })
      .optional(),
  })
  .refine((m) => m.panel || m.settings || m.app || m.channelTab || m.projectTab || m.workPanel || m.projectSettings || m.threadWidget || m.composer || m.mobile || m.main || m.ai, { message: 'empty' })
  .refine((m) => !(m.ai?.dir || m.ai?.instructions) || m.permissions.includes('ai.extend'), { message: 'aiExtendPermission' })
  .refine((m) => !m.ai?.mcp || m.permissions.includes('ai.mcp'), { message: 'aiMcpPermission' })
  // 훅(spec 9)은 ai.dir의 hooks/hooks.json에 둔다. 그 파일이 있는지는 설치할 때 본다(manager.inspect)
  .refine((m) => !m.permissions.includes('ai.hooks') || (m.ai?.dir && m.permissions.includes('ai.extend')), { message: 'aiHooksDir' })
  .refine((m) => m.main || m.commands.length === 0, { message: 'commandsNeedMain' })
  .refine((m) => !m.keys || !m.oauth || Object.keys(m.keys).every((k) => !(k in m.oauth!)), { message: 'keysOverlap' })
  .refine((m) => new Set(m.commands.map((c) => c.name)).size === m.commands.length, { message: 'duplicateCommand' })
  .refine((m) => !m.calendar || m.commands.some((c) => c.name === m.calendar!.events && c.readOnly), { message: 'calendarCommand' })
  .refine((m) => !m.calendar?.create || m.commands.some((c) => c.name === m.calendar!.create && !c.readOnly), { message: 'calendarCreate' })
  .refine((m) => !m.tasks || m.commands.some((c) => c.name === m.tasks!.list && c.readOnly), { message: 'tasksCommand' })
  .refine((m) => ![m.tasks?.create, m.tasks?.update].some((n) => n && !m.commands.some((c) => c.name === n && !c.readOnly)), { message: 'tasksWrite' })
  .refine((m) => !m.files || m.commands.some((c) => c.name === m.files!.search && c.readOnly), { message: 'filesCommand' })
  .refine((m) => new Set(m.data.map((x) => x.name)).size === m.data.length, { message: 'duplicateData' })
  .refine((m) => m.data.every((x) => [x.search, x.read].every((n) => !n || m.commands.some((c) => c.name === n && c.readOnly))), { message: 'dataCommand' })
  .refine((m) => m.data.every((x) => x.plugins === 'all' || !x.plugins.includes(m.id)), { message: 'dataSelf' })
  .refine((m) => !m.requires || !(m.id in m.requires), { message: 'requiresSelf' })
  .superRefine((m, ctx) => {
    for (const issue of varIssues(m)) ctx.addIssue({ code: 'custom', path: issue.path, message: issue.kind })
  })

/**
 * MCP 서버 설정에서 변수를 쓴 자리를 확인한다(spec 8). headers·env에는 모든 변수, url·args에는 비밀이 아닌 변수만, command에는 쓰지 못한다.
 * kind: unknownVar(vars에 없는 이름), secretVar(비밀 변수를 쓸 수 없는 자리), varNotAllowed(변수를 쓸 수 없는 자리)
 */
export function varIssues(m: { vars?: Record<string, { secret: boolean }>; ai?: { mcp?: Record<string, Record<string, unknown>> } }): { path: string[]; kind: string }[] {
  const out: { path: string[]; kind: string }[] = []
  const vars = m.vars ?? {}
  const check = (text: string, path: string[], secretOk: boolean, allowed = true) => {
    for (const name of varRefs(text)) {
      if (!allowed) out.push({ path, kind: 'varNotAllowed' })
      else if (!(name in vars)) out.push({ path, kind: 'unknownVar' })
      else if (vars[name]!.secret && !secretOk) out.push({ path, kind: 'secretVar' })
    }
  }
  for (const [name, s] of Object.entries(m.ai?.mcp ?? {})) {
    const base = ['ai', 'mcp', name]
    if (typeof s['url'] === 'string') check(s['url'], [...base, 'url'], false)
    if (typeof s['command'] === 'string') check(s['command'], [...base, 'command'], false, false)
    for (const [i, a] of ((s['args'] as string[] | undefined) ?? []).entries()) check(a, [...base, 'args', String(i)], false)
    for (const key of ['headers', 'env'] as const) for (const [k, v] of Object.entries((s[key] as Record<string, string> | undefined) ?? {})) check(v, [...base, key, k], true)
  }
  return out.slice(0, 5)
}

export type Manifest = z.infer<typeof manifestSchema>

/** 설명서가 밝힌, 화면이 나타나는 자리. 예전 판의 panel은 설정 화면으로 본다 */
export function placesOf(m: Manifest): PluginPlaces {
  const settings = m.settings ? { title: m.settings.title ?? m.name, entry: m.settings.entry } : m.panel ? { title: m.panel.title, entry: m.panel.entry } : undefined
  return {
    ...(settings ? { settings } : {}),
    ...(m.app ? { app: { title: m.app.title, entry: m.app.entry, ...(m.app.icon ? { icon: m.app.icon } : {}) } } : {}),
    ...(m.channelTab ? { channelTab: { title: m.channelTab.title, entry: m.channelTab.entry } } : {}),
    ...(m.projectTab ? { projectTab: { title: m.projectTab.title, entry: m.projectTab.entry } } : {}),
    ...(m.workPanel ? { workPanel: { title: m.workPanel.title, entry: m.workPanel.entry, ...(m.workPanel.icon ? { icon: m.workPanel.icon } : {}) } } : {}),
    ...(m.projectSettings ? { projectSettings: { title: m.projectSettings.title ?? m.name, entry: m.projectSettings.entry } } : {}),
    ...(m.threadWidget ? { threadWidget: { title: m.threadWidget.title, entry: m.threadWidget.entry, height: m.threadWidget.height } } : {}),
    ...(m.composer ? { composer: { title: m.composer.title, entry: m.composer.entry, ...(m.composer.icon ? { icon: m.composer.icon } : {}), in: [...new Set(m.composer.in)] } } : {}),
    ...(m.mobile ? { mobile: { title: m.mobile.title, entry: m.mobile.entry, ...(m.mobile.icon ? { icon: m.mobile.icon } : {}) } } : {}),
  }
}

export function isRelPath(p: string): boolean {
  return REL_PATH.test(p)
}

/** 명령이 어느 권한에 속하는가. 목록에 없는 명령(화면 전용, 다른 플러그인, 외부 MCP, AI 연동)은 어느 권한으로도 부르지 못한다 */
export function permissionFor(def: { id: string; module: string; readOnly: boolean; uiOnly?: boolean; origin?: string; allowPlugin?: string }): string | undefined {
  if (def.uiOnly) return undefined
  // 다른 플러그인의 도구: 코드 플러그인의 명령(origin plugin:<ID>), 기본 제공 플러그인이 화면인 앱 기능(allowPlugin. 예: db)
  const owner = toolOwner(def)
  if (owner) return `tools:${owner}`
  if (def.origin && def.origin !== 'app') return undefined
  const rw = def.readOnly ? 'read' : 'write'
  if (def.id === 'app.info') return 'always'
  if (def.module === 'note' || def.id === 'link.resolve' || def.id === 'link.backlinks') return `notes.${rw}`
  if (def.module === 'file') return `files.${rw}`
  if (def.module === 'chat' || def.module === 'wsnote') return `chat.${rw}`
  // 일정을 업무에 붙이기는 일정 쓰기보다 가벼운 따로의 권한
  if (def.id === 'calendar.tagEvent') return 'calendar.tag'
  if (def.module === 'calendar') return `calendar.${rw}`
  if (def.module === 'tasks') return `tasks.${rw}`
  // 업무(AI 설정 묶음)는 읽기만: 목록과 설정. 고치는 것은 화면과 AI(승인)만 한다
  if (def.id === 'ai.projects' || def.id === 'ai.projectInfo') return 'projects.read'
  // 업무의 작업 폴더 읽기(spec 11): 그 플러그인을 쓰는 업무의 것만(명령이 다시 막는다)
  if (def.module === 'work' && def.readOnly) return 'work.read'
  if (def.module === 'term' && def.readOnly) return 'term.read'
  if (def.module === 'diag' && def.readOnly) return 'diag.read'
  return undefined
}

/** 그 명령이 어느 플러그인의 도구인가(앱 자체의 것이면 undefined) */
export function toolOwner(def: { origin?: string; allowPlugin?: string }): string | undefined {
  if (def.origin?.startsWith('plugin:')) return def.origin.slice(7)
  return def.allowPlugin
}

/** 허락한 권한으로 그 명령을 부를 수 있는가 */
export function permits(granted: readonly string[], def: Parameters<typeof permissionFor>[0]): boolean {
  const need = permissionFor(def)
  return need === 'always' || (need !== undefined && granted.includes(need))
}

/** 플러그인이 밝힌 "읽기 전용"을 믿을 수 있는가: 쓰기와 바깥 요청 권한이 하나도 없을 때만 */
export function trustsReadOnly(granted: readonly string[]): boolean {
  return !granted.some(isWritePermission)
}

/** 허락한 바깥 출처(CSP와 요청 거르기에 씀) */
export function netOrigins(granted: readonly string[]): string[] {
  return granted.filter((p) => p.startsWith('net:')).map((p) => p.slice(4))
}

/** 플러그인 문서의 CSP. 자기 파일과 허락한 바깥 출처에만 닿는다 */
/** self: 플러그인 파일의 출처. PC는 krillspace-plugin://<ID>, 폰은 PC가 주는 웹 앱과 같은 출처('self') */
export function pluginCsp(id: string, granted: readonly string[], self = `krillspace-plugin://${id}`): string {
  const net = netOrigins(granted)
  return [
    "default-src 'none'",
    `script-src ${self}`,
    `style-src ${self} 'unsafe-inline'`,
    `img-src ${self} data: blob:`,
    `font-src ${self} data:`,
    `connect-src ${net.length ? net.join(' ') : "'none'"}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

/** 스크립트 오류 한 줄: "글 (파일:줄)". 글은 플러그인 코드가 낸 것이라 200자로 자르고, 파일은 이름만 */
export function scriptErrorText(message: unknown, line: unknown, source: unknown): string {
  const text = String(message ?? '').split('\n')[0]!.trim().slice(0, 200)
  const file = String(source ?? '').split(/[\\/]/).pop()?.slice(0, 80) ?? ''
  const at = file ? ` (${file}${typeof line === 'number' && line > 0 ? `:${line}` : ''})` : ''
  return `${text}${at}`
}
