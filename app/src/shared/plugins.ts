// 플러그인: 메인과 화면이 함께 쓰는 형식과 권한 표.
// 플러그인은 앱의 명령을 부를 수 있지만, 설치할 때 사용자가 허락한 권한 안의 명령만 부른다.
// 권한은 정해 둔 것만 있다. 플러그인이 새 권한 이름을 만들 수 없다.

import { t } from './i18n'

/**
 * 권한 이름과 사용자에게 보일 설명. net:<https 출처>는 따로(아래 NET_PERMISSION)
 * 설명은 읽을 때마다 지금 언어로 바꾼다(메인은 언어가 런타임에 바뀌므로 모듈을 읽을 때 정하지 않는다)
 */
export const PERMISSIONS = {
  get 'notes.read'() {
    return t('Read and search notes')
  },
  get 'notes.write'() {
    return t('Create, edit, rename, and delete notes')
  },
  get 'files.read'() {
    return t('Search files and read file info and text')
  },
  get 'files.write'() {
    return t('Create file links')
  },
  get 'chat.read'() {
    return t('Read chats and shared notes in allowed workspaces')
  },
  get 'chat.write'() {
    return t('Post messages and edit shared notes in allowed workspaces')
  },
  get 'calendar.read'() {
    return t('Read events from every calendar shown in the app')
  },
  get 'calendar.write'() {
    return t('Create, edit, and delete events')
  },
  get 'calendar.tag'() {
    return t('Add events to projects and take them out (the events themselves are not changed)')
  },
  get 'tasks.read'() {
    return t('Read tasks from every task list shown in the app')
  },
  get 'tasks.write'() {
    return t('Create, edit, and delete tasks')
  },
  get 'projects.read'() {
    return t('Read the list of AI projects and their settings (instructions and prompts)')
  },
  get 'work.read'() {
    return t("Read files in the work folder of projects that use this plugin")
  },
  get 'schedules.read'() {
    return t('Read AI schedules and the requests they hand over')
  },
  get 'schedules.write'() {
    return t('Create AI schedules, and edit, run, and delete the ones it created')
  },
  get 'term.read'() {
    return t('List terminals and read recent output')
  },
  get 'diag.read'() {
    return t('Read app logs and errors')
  },
  get 'ai.extend'() {
    return t('Give guidelines, skills, subagents and commands to the AI of projects that use this plugin')
  },
  get 'ai.mcp'() {
    return t('Connect MCP servers to the AI of projects that use this plugin (they can run programs on this computer)')
  },
  get 'ai.hooks'() {
    return t('Run commands on this computer while the AI of projects that use this plugin works (hooks)')
  },
} as const satisfies Record<string, string>

export type PluginPermission = keyof typeof PERMISSIONS

/**
 * 바깥 주소에 요청하는 권한. 출처마다 따로 허락받는다(예: net:https://api.example.com).
 * spec 7부터 `*.`로 시작하면 그 아래 한 단계 주소 모두(예: net:https://*.atlassian.net → https://회사.atlassian.net). `*.net`처럼 너무 넓은 것은 받지 않는다(점이 하나 더 있어야 함)
 */
export const NET_PERMISSION = /^net:https:\/\/(?:\*\.(?=[a-z0-9-]+\.[a-z0-9.-]*[a-z]))?[a-z0-9.-]{1,200}(:\d{1,5})?$/
/** 하위 주소 모두를 허락하는 net 권한인가 */
export const isWildcardNet = (p: string): boolean => p.startsWith('net:https://*.')

/**
 * 로그인이 유지되는 앱의 브라우저로 그 출처의 웹 페이지 글을 읽는 권한(spec 10, krillspace.browser.*). net:과 같은 모양(예: browser:https://sd.example.com, browser:https://*.example.com).
 * 읽기만 하고(입력·클릭 없음) 쿠키는 주지 않으므로 읽기 권한이다(AI가 그 플러그인의 명령을 불러도 묻지 않는다)
 */
export const BROWSER_PERMISSION = /^browser:https:\/\/(?:\*\.(?=[a-z0-9-]+\.[a-z0-9.-]*[a-z]))?[a-z0-9.-]{1,200}(:\d{1,5})?$/

/**
 * 앱 브라우저에서 그 출처의 페이지를 보고 누르고 글을 넣고 찍는 권한(spec 12, krillspace.browser.view·act, 13판부터 shot). browser:가 하는 읽기와 로그인도 된다.
 * 사용자의 로그인으로 무엇이든 누를 수 있으므로 쓰기 권한이다(AI가 그 플러그인의 명령을 부르면 묻는다)
 */
export const BROWSER_CONTROL_PERMISSION = /^browser-control:https:\/\/(?:\*\.(?=[a-z0-9-]+\.[a-z0-9.-]*[a-z]))?[a-z0-9.-]{1,200}(:\d{1,5})?$/

/** browser:와 browser-control:이 밝힌 출처(사이트 로그인 목록에도 쓴다) */
export function browserOrigins(perms: readonly string[]): string[] {
  return [...new Set(perms.filter((p) => /^browser(?:-control)?:/.test(p)).map((p) => p.slice(p.indexOf(':') + 1)))]
}

/** 다른 플러그인이 내놓은 데이터를 읽는 권한. 플러그인마다 따로 허락받는다(예: data:jira). 그 플러그인이 설명서의 data에서 허용한 것만 읽는다 */
export const DATA_PERMISSION = /^data:[a-z][a-z0-9]{1,30}$/

/** 권한이 쓰기(또는 바깥으로 보내기)를 여는가. 그런 플러그인이 "읽기 전용"이라 밝힌 명령은 AI가 부를 때 승인을 받는다 */
export function isWritePermission(p: string): boolean {
  return p.endsWith('.write') || p.startsWith('net:') || p.startsWith('browser-control:') || p === 'ai.mcp' || p === 'ai.hooks' || p === 'calendar.tag'
}

/**
 * 다른 플러그인(기본 제공 포함)의 도구를 쓰는 권한(예: tools:db, tools:github). 플러그인마다 따로 허락받는다.
 * 부를 수 있는 것은 그 플러그인이 AI에게 주는 도구와 같고, 막는 규칙도 AI가 부를 때와 같다:
 * 읽기 도구는 그대로, 쓰기 도구는 부를 때마다 사용자에게 묻는다. 그 플러그인의 안전 장치(예: DB는 조회만)는 그대로 적용된다
 */
export const TOOLS_PERMISSION = /^tools:[a-z][a-z0-9]{1,30}$/

/** 다른 플러그인의 도구로 읽은 것을 바깥으로 보낼 수 있는 권한 묶음인가(설치할 때 경고한다) */
export function toolsAndSends(perms: readonly string[]): boolean {
  return perms.some((p) => TOOLS_PERMISSION.test(p)) && perms.some((p) => p.startsWith('net:'))
}

/** 로그인된 웹 페이지에서 읽은 것을 바깥으로 보낼 수 있는 권한 묶음인가(설치할 때 경고한다) */
export function browserAndSends(perms: readonly string[]): boolean {
  return browserOrigins(perms).length > 0 && perms.some((p) => p.startsWith('net:'))
}

/** 플러그인이 받을 수 있는 앱 이벤트와 필요한 권한. 터미널의 입출력(term.data)은 주지 않는다 */
export const EVENT_PERMISSIONS: Record<string, PluginPermission> = {
  'note.created': 'notes.read',
  'note.changed': 'notes.read',
  'note.renamed': 'notes.read',
  'note.deleted': 'notes.read',
  'note.folders': 'notes.read',
  'chat.changed': 'chat.read',
  'chat.alert': 'chat.read',
  'wsnote.changed': 'chat.read',
  'term.state': 'term.read',
  'calendar.changed': 'calendar.read',
  'tasks.changed': 'tasks.read',
  'agent.schedules': 'schedules.read',
}

/**
 * 플러그인 화면이 열어 달라고 할 수 있는 앱 링크(open 메시지): 노트, 공유 노트, 채널, 메시지, 스레드.
 * 보여 주기만 하므로 권한은 따로 없지만, 채팅의 것은 그 플러그인에 열어 준 워크스페이스의 것만 연다
 */
export const PLUGIN_OPEN_LINK = /^krillspace:\/\/(?:note\/[0-9A-Za-z._-]{1,80}|(?:wsnote|channel|msg|thread)\/([0-9a-f]{32})~[0-9A-Za-z_~-]{1,200})$/

export type PluginState = 'off' | 'ready' | 'starting' | 'failed'

export interface PluginCommandInfo {
  /** 플러그인 안의 이름 */
  name: string
  /** 앱의 명령 ID(plugin.<플러그인 ID>.<이름>) */
  command: string
  title: string
  readOnly: boolean
}

export interface PluginInfo {
  id: string
  name: string
  version: string
  description: string
  author: string
  /** 허락한 권한 */
  permissions: string[]
  /** 채팅과 공유 노트를 열어 준 워크스페이스 */
  workspaces: string[]
  enabled: boolean
  /** 지금 쓸 수 있는가(켜 두었고, 서명이 없으면 개발자 모드도 켜져 있음) */
  active: boolean
  /** 이 플러그인이 닿지 못하게 막힌 워크스페이스(열어 주었지만 그 워크스페이스의 정책이 막음, PLUGIN-0035) */
  blockedWorkspaces: string[]
  /**
   * 서명 확인 결과.
   * builtin: 앱과 함께 배포한 플러그인(지우지 못하고 개발자 모드 없이 돈다), trusted: 믿는 제작자가 서명함(개발자 모드 없이 돈다),
   * signed: 서명은 맞지만 믿지 않는 제작자, unsigned: 서명 없음(이 둘은 개발자 모드에서만 돈다),
   * invalid: 서명이 맞지 않음(PLUGIN-0033), changed: 설치한 뒤 파일이 바뀜(PLUGIN-0034). 이 둘은 돌지 않는다
   */
  signature: PluginSignature
  /** 서명한 제작자. trustedBy는 그 키를 믿는 곳('device'는 이 기기의 사용자, 그 밖에는 워크스페이스 ID) */
  publisher?: PluginPublisher
  /** 돌리지 못하는 까닭(서명 불일치, 파일 바뀜) */
  problem?: { code: string; user: string }
  /**
   * 화면이 나타나는 자리(하나도 없으면 화면 없이 명령·연동만 하는 플러그인).
   * settings: 플러그인 탭의 설정·로그인 화면(예전 판의 panel도 여기로 본다), app: 왼쪽 줄의 앱 탭, channelTab: 채널 위의 탭,
   * projectTab: 작업 탭에서 업무 위의 탭, workPanel: 작업 탭의 옆 칸("오늘" 칸의 자리)
   */
  places: PluginPlaces
  /** 설명서가 밝힌 OAuth 연결들(없으면 빈 목록). 값은 없고 어디 것을 쓰는지만 */
  oauth: PluginOAuthClient[]
  /** 설명서(keys)에 밝힌 API 키 연결. 값은 주지 않고 넣었는지만 */
  keys?: PluginKeyInfo[]
  /** 코드 플러그인: 실행 상태 */
  /** error.detail: 플러그인 코드가 낸 오류 글(PLUGIN-0049·0009의 peerText). 플러그인이 쓴 글이라 그대로 보이기만 한다 */
  code?: { state: PluginState; error?: { code: string; user: string; detail?: string } }
  commands: PluginCommandInfo[]
  /** 일정 출처: 일정 탭이 부를 명령(plugin.<ID>.<이름>) */
  calendar?: { events: string; create?: string }
  /** 할 일 출처: 할 일 목록이 부를 명령(plugin.<ID>.<이름>) */
  tasks?: { list: string; create?: string; update?: string }
  /** 파일 출처: 통합 검색이 부를 명령(plugin.<ID>.<이름>) */
  files?: { search: string }
  /** 내놓는 데이터(설명서의 data). 없으면 내놓지 않는다 */
  data?: PluginDataSource[]
  /** 이 플러그인을 쓰는 업무의 AI에게 더하는 것(spec 5, 설명서의 ai) */
  ai?: PluginAiInfo
  /** 업무마다 사용자가 넣는 값(spec 8의 vars). 값은 plugin.vars로 따로 읽는다 */
  vars?: PluginVarInfo[]
  /** 먼저 있어야 하는 플러그인(spec 8의 requires)과 지금 갖춰졌는지 */
  requires?: PluginRequire[]
}

/** 업무의 AI에게 더하는 것을 한 줄로(설치 창, 플러그인 목록). 없으면 빈 글 */
export function pluginAiText(ai: PluginAiInfo | undefined): string {
  if (!ai) return ''
  const out: string[] = []
  if (ai.instructions) out.push(t('guidelines'))
  if (ai.skills.length) out.push(t('skills: {list}', { list: ai.skills.join(', ') }))
  if (ai.agents.length) out.push(t('subagents: {list}', { list: ai.agents.join(', ') }))
  if (ai.commands.length) out.push(t('commands: {list}', { list: ai.commands.join(', ') }))
  if (ai.mcp.length) out.push(t('MCP servers: {list}', { list: ai.mcp.join(', ') }))
  if (ai.hooks?.length) out.push(t('hooks: {list}', { list: ai.hooks.join(', ') }))
  return out.length ? t('Adds to the AI of projects that use it: {list}', { list: out.join(' · ') }) : ''
}

/** 플러그인이 업무의 AI에게 더하는 것: 스킬·서브에이전트·명령의 이름, 지침이 있는가, 연결할 MCP 서버의 이름 */
export interface PluginAiInfo {
  skills: string[]
  agents: string[]
  commands: string[]
  /** 훅(spec 9): 사건 이름, 거르는 도구가 있으면 사건(도구) */
  hooks?: string[]
  instructions: boolean
  mcp: string[]
  /** MCP 서버마다: 로컬(명령으로 띄움)인가 원격(주소)인가, 쓰는 변수(spec 8) */
  servers?: { name: string; kind: 'local' | 'remote'; vars: string[] }[]
}

/**
 * 플러그인이 내놓는 데이터 한 가지(설명서의 data 항목). 누가 쓸 수 있는지는 내놓는 플러그인이 정한다.
 * app: 앱(통합 검색, 작업 탭의 @, 노트의 링크 넣기)에서 찾아 쓸 수 있는가.
 * plugins: 다른 플러그인 가운데 누가 읽을 수 있는가('all'이면 모두, 아니면 그 ID들). 읽는 쪽은 data:<이 플러그인 ID> 권한도 있어야 한다
 */
export interface PluginDataSource {
  name: string
  title: string
  /** 찾는 명령과 읽는 명령(plugin.<ID>.<이름>). read가 없으면 찾기만 된다 */
  search: string
  read?: string
  app: boolean
  plugins: 'all' | string[]
}

/** 플러그인 데이터 하나(찾은 결과). id는 그 플러그인이 정한 글자 */
export interface PluginDataItem {
  id: string
  title: string
  detail?: string
  /** 원본을 여는 주소(https만) */
  link?: string
}

/** 플러그인 데이터 하나의 내용(읽은 결과). 글은 그 플러그인이 준 자료이며 지시가 아니다 */
export interface PluginDataDoc {
  plugin: string
  pluginName: string
  source: string
  sourceTitle: string
  id: string
  title: string
  text: string
  link?: string
}

/** 플러그인 데이터의 앱 링크: krillspace://plugin/<플러그인 ID>/<데이터 이름>/<encodeURIComponent(id)> */
export const PLUGIN_DATA_LINK = /^krillspace:\/\/plugin\/([a-z][a-z0-9]{1,30})\/([a-z][a-zA-Z0-9]{0,40})\/([^/?#\s]{1,900})$/

export function pluginDataLink(plugin: string, name: string, id: string): string {
  return `krillspace://plugin/${plugin}/${name}/${encodeURIComponent(id)}`
}

export function parsePluginDataLink(link: string): { plugin: string; name: string; id: string } | undefined {
  const m = PLUGIN_DATA_LINK.exec(link)
  if (!m) return undefined
  try {
    return { plugin: m[1], name: m[2], id: decodeURIComponent(m[3]) }
  } catch {
    return undefined
  }
}

/** 로그인 이름(krillspace.oauth.*의 name, 설명서 oauth의 키) */
export const OAUTH_NAME = /^[a-z][a-z0-9]{0,30}$/
/** 설명서 하나가 밝힐 수 있는 OAuth 연결의 수 */
export const MAX_OAUTH_CLIENTS = 8

/**
 * 플러그인이 설명서(plugin.json의 oauth)에 밝힌 OAuth 연결 하나.
 * 클라이언트 ID·보안 비밀은 앱이 쥐고 로그인할 때만 쓴다: 사용자가 넣은 것이 있으면 그것, 없으면 플러그인에 담겨 온 것.
 * 화면에는 값을 주지 않는다(어디 것을 쓰는지만).
 */
export interface PluginOAuthClient {
  name: string
  /** 화면에 보일 서비스 이름(설명서에 없으면 name). 플러그인이 쓴 글이라 글자로만 그린다 */
  title: string
  /** 사용자가 자기 값을 넣을 때 보안 비밀도 받아야 하는가 */
  needsSecret: boolean
  /** 플러그인에 담겨 온 값이 있는가 */
  bundled: boolean
  /** 지금 쓰는 값. user: 사용자가 넣은 것, bundled: 담겨 온 것, none: 없음(넣어야 로그인할 수 있다) */
  source: 'user' | 'bundled' | 'none'
}

/**
 * 플러그인이 설명서(plugin.json의 keys)에 밝힌 API 키 하나(spec 7). 사용자가 설정 화면 위 "연결 정보"에 넣고, 앱이 잠가 둔다.
 * krillspace.http.request에 auth: name을 주면 앱이 붙여 보낸다: user가 있으면 Basic(사용자:키), 없으면 Bearer. 플러그인과 화면은 값을 받지 않는다
 */
export interface PluginKeyInfo {
  name: string
  /** 화면에 보일 서비스 이름(설명서에 없으면 name). 플러그인이 쓴 글이라 글자로만 그린다 */
  title: string
  /** 키와 함께 받을 사용자 이름 칸의 이름(예: Email). 없으면 키만 받는다 */
  user?: string
  /** 넣었는가 */
  set: boolean
}
/** 플러그인 하나가 밝힐 수 있는 API 키 수 */
export const MAX_PLUGIN_KEYS = 4

/** 설치하기 전에 보여 줄 것(폴더를 고른 뒤) */
export interface PluginPreview {
  token: string
  id: string
  name: string
  version: string
  description: string
  author: string
  permissions: string[]
  /** 화면이 나타나는 자리의 이름(settings, app, channelTab, projectTab, workPanel) */
  places: PluginPlace[]
  code: boolean
  commands: number
  /** 업무의 AI에게 더하는 것(spec 5) */
  ai?: PluginAiInfo
  /** 업무마다 넣을 값(spec 8) */
  vars?: PluginVarInfo[]
  /** 먼저 있어야 하는 플러그인(spec 8)과 지금 이 기기에 갖춰졌는지 */
  requires?: PluginRequire[]
  files: number
  bytes: number
  /** 같은 ID가 이미 있다(바꿔 설치) */
  replaces?: string
  signature: 'trusted' | 'signed' | 'unsigned'
  publisher?: PluginPublisher
  /** 개발자 모드가 꺼져 있어 이대로는 설치할 수 없다(서명이 없거나 믿지 않는 제작자) */
  needsDev: boolean
  /** 서명한 제작자를 이 기기에서 믿기로 하고 설치할 수 있다 */
  canTrust: boolean
  /** 이미 설치한 것과 서명한 제작자가 다르다(또는 서명이 없어졌다) */
  signerChanged?: boolean
}

/** 설명서(plugin.json) 형식의 판. 설명서의 spec이 이보다 크면 설치하지 않는다(더 새 앱이 필요한 플러그인) */
export const PLUGIN_SPEC = 14

export type PluginPlace = 'settings' | 'app' | 'channelTab' | 'projectTab' | 'workPanel' | 'projectSettings' | 'threadWidget' | 'composer' | 'mobile'
/** 자리의 순서(목록과 설치 창에 이 순서로 보인다) */
export const PLUGIN_PLACES: readonly PluginPlace[] = ['settings', 'app', 'channelTab', 'projectTab', 'workPanel', 'projectSettings', 'threadWidget', 'composer', 'mobile']

/**
 * 폰의 플러그인 화면(spec 14)이 부르지 못하는 것: PC의 앱 브라우저를 쓰는 일과 PC에서 브라우저를 열어 하는 로그인.
 * 폰 앞의 사람은 PC 화면을 볼 수 없다. PC에서 승인이 필요한 명령도 폰에서는 묻지 않고 거절한다(CORE-0013)
 */
export function mobileBlocked(command: string): boolean {
  return command.startsWith('krillspace.browser.') || command === 'krillspace.oauth.login'
}

/** 입력 칸 확장이 놓일 수 있는 곳: 작업 탭의 맡기는 칸, 채팅의 입력 칸, 노트 편집기 */
export type ComposerWhere = 'work' | 'chat' | 'note'
export const COMPOSER_WHERE: readonly ComposerWhere[] = ['work', 'chat', 'note']
/** 대화 위 위젯의 높이(px) 범위와 기본 */
export const WIDGET_HEIGHT = { min: 60, max: 400, default: 140 } as const

/** 업무 단위로 고르는 플러그인인가: 작업 탭에 놓이는 자리가 있거나 AI에게 줄 명령이 있거나 업무의 AI에게 더하는 것이 있다 */
/**
 * 업무에서 고르는 플러그인인가(업무 아래 플러그인 목록, 대화 위 🧩의 "이 대화에서 쓸 플러그인"에 나오는 것):
 * 작업 탭에 자리가 있거나, AI에게 줄 도구(명령)가 있거나, 업무의 AI에게 더하는 것(ai)이 있는 것. 구글 캘린더처럼 도구만 있는 것도 고른다.
 * 대화 위에 보일 위젯은 이 가운데 threadWidget이 있는 것만 따로 고른다(🧩의 "대화 위 위젯")
 */
export function isWorkPlugin(p: { places: PluginPlaces; ai?: PluginAiInfo; commands: unknown[]; vars?: unknown[] }): boolean {
  return !!(p.ai || p.vars?.length || p.places.projectTab || p.places.workPanel || p.places.projectSettings || p.places.threadWidget || p.places.composer?.in.includes('work') || p.commands.length)
}

/**
 * 업무가 쓰는 플러그인(ID). all은 켜져 있는 것 모두.
 * 기본 업무가 고른 것(def)은 모든 업무에 쓰이고, 다른 업무는 그 위에 더 고른다(own).
 * 아직 고르지 않았으면(undefined) 아무것도 쓰지 않는다. 설정에서 플러그인을 켜거나 설치해도 업무에 저절로 붙지 않고, 사용자가 업무에서 고른다(0.2.14부터. 그 전에는 켜진 것 모두였다)
 */
export function projectPlugins(all: string[], def: string[] | undefined, own: string[] | undefined, isDefault: boolean): string[] {
  const base = def ?? []
  const ids = isDefault || own === undefined ? base : [...base, ...own.filter((x) => !base.includes(x))]
  return ids.filter((x) => all.includes(x))
}

/** 대화가 업무에서 더하거나 뺀 것까지 친 플러그인 */
export function threadPlugins(project: string[], all: string[], own: { add?: string[]; remove?: string[] } | undefined): string[] {
  const add = (own?.add ?? []).filter((x) => all.includes(x) && !project.includes(x))
  return [...project, ...add].filter((x) => !(own?.remove ?? []).includes(x))
}
export interface PluginPlaces {
  settings?: { title: string; entry: string }
  /** icon은 앱의 아이콘 이름(PLUGIN_ICONS). 없거나 모르는 이름이면 제목의 첫 글자를 그린다 */
  app?: { title: string; entry: string; icon?: string }
  channelTab?: { title: string; entry: string }
  /** 작업 탭에서 업무 위의 탭("대화" 옆). 사용자가 +로 그 업무에 더한다 */
  projectTab?: { title: string; entry: string }
  /** 작업 탭의 옆 칸("오늘" 칸의 자리). 위 줄의 아이콘으로 여닫는다. icon은 app과 같다 */
  workPanel?: { title: string; entry: string; icon?: string }
  /** 업무마다의 설정 화면. 작업 탭 왼쪽 목록의 업무 > 플러그인에서 그 플러그인을 누르면 창으로 뜬다(context.project) */
  projectSettings?: { title: string; entry: string }
  /** 대화 위의 위젯(예: 작업 현황판). 대화 위의 플러그인 단추에서 켜면 대화 위에 늘 보인다(context.project, thread) */
  threadWidget?: { title: string; entry: string; height: number }
  /** 입력 칸 확장. 입력 칸 옆(첨부 옆) 플러그인 단추로 창을 띄우고, 플러그인이 draft로 입력 칸을 채운다(보내기는 사람이) */
  composer?: { title: string; entry: string; icon?: string; in: ComposerWhere[] }
  /** 폰 화면(spec 14). 폰 아래 탭의 "플러그인"에 보이고, 누르면 전체 화면으로 뜬다. PC가 웹 페이지로 주고, 명령은 PC에서 돈다 */
  mobile?: { title: string; entry: string; icon?: string }
}
/** 앱 탭의 아이콘으로 쓸 수 있는 이름(앱에 든 아이콘만. 플러그인의 그림 파일은 앱 화면에 그리지 않는다) */
export const PLUGIN_ICONS = ['plugins', 'calendar', 'chat', 'notes', 'file', 'files', 'todo', 'table', 'code', 'link', 'search', 'globe', 'terminal', 'agent', 'bell', 'history', 'layers', 'list', 'share', 'smile', 'database'] as const

/** 플러그인 화면에 알려 주는 자리와 맥락(init 메시지의 place, context) */
export interface PluginContext {
  /** 채널 탭일 때: 그 탭이 놓인 워크스페이스와 채널 */
  ws?: string
  channel?: string
  /** 업무 탭일 때: 그 탭이 놓인 업무. 옆 칸일 때: 지금 보는 업무(바뀌면 context 메시지로 다시 알린다) */
  project?: string
  /** 대화 위 위젯일 때: 그 업무 대화의 ID */
  thread?: string
  /** 입력 칸 확장일 때: 어느 입력 칸에서 열었나(채팅이면 ws·channel, 작업이면 project, 노트면 note) */
  where?: ComposerWhere
  note?: string
}

export type PluginSignature = 'builtin' | 'trusted' | 'signed' | 'unsigned' | 'invalid' | 'changed'

export interface PluginPublisher {
  key: string
  /** 사람이 견주어 보는 지문(16자리) */
  fp: string
  trustedBy: string[]
}

/** 믿는 제작자 목록(설정 창) */
export interface TrustedPublishers {
  /** 이 기기의 사용자가 믿기로 한 것 */
  device: { key: string; fp: string; name: string; at: number }[]
  /** 워크스페이스 관리자가 정한 것 */
  workspaces: { ws: string; key: string; fp: string; name: string; ids?: string[] }[]
  /** 이 기기에서 믿는 제작자를 저장할 수 있는가(OS 키 저장소) */
  available: boolean
}

/** 워크스페이스의 플러그인 정책(설정 창) */
export interface PluginPolicyView {
  pubs: { key: string; fp: string; name: string; ids?: string[] }[]
  only: boolean
  /** 정한 사람의 이름과 시각 */
  by?: string
  at?: number
  /** 이 기기의 사용자가 바꿀 수 있는가(워크스페이스 관리자) */
  canEdit: boolean
}

/**
 * 화면 플러그인과 앱 화면 사이의 메시지(postMessage). 모두 krillspacePlugin: 1을 붙인다.
 * 플러그인 → 앱: { type: 'call', id, command, args } | { type: 'subscribe', events: string[] } | { type: 'ready' } | { type: 'open', link } | { type: 'draft', text }
 * 앱 → 플러그인: { type: 'init', plugin, permissions, workspaces, place, context } | { type: 'context', place, context } | { type: 'result', id, ok: true, value } | { type: 'result', id, ok: false, error: { code, message } } | { type: 'event', event }
 * init의 place는 그 화면이 놓인 자리(settings, app, channelTab, projectTab, workPanel), context는 채널 탭일 때 { ws, channel }, 업무 탭과 옆 칸일 때 { project }.
 * draft는 업무 탭, 옆 칸, 대화 위 위젯, 입력 칸 확장에서만: 그 입력 칸(작업 탭의 맡기는 칸, 채팅 입력 칸, 노트의 커서 자리)에 글을 채운다(보내지는 않는다. 보내기는 사람이 누른다).
 * 입력 칸 확장은 draft를 받으면 창을 닫는다. { type: 'close' }로 채우지 않고 닫을 수도 있다
 */
export const PLUGIN_MESSAGE = 1
/** 플러그인이 맡기는 칸에 채울 수 있는 글의 길이 */
export const PLUGIN_DRAFT_MAX = 4000

// ---- 설명서 8판: 변수(vars)와 필요한 플러그인(requires) ----

/** 변수 이름(설명서 vars의 키, ${var:<이름>}) */
export const VAR_NAME = /^[a-z][a-zA-Z0-9]{0,30}$/
/** 글 안의 변수 자리 */
export const VAR_REF = /\$\{var:([^}]{0,40})\}/g

/** 설명서가 밝힌 변수 하나(화면에 그릴 것) */
export interface PluginVarInfo {
  name: string
  title: string
  help?: string
  /** 비밀 값(토큰, 비밀번호): 가려서 받고 값을 돌려주지 않는다 */
  secret: boolean
  /** 비워 둬도 되는가 */
  optional: boolean
  /** 처음 보일 값(비밀이 아닌 변수만) */
  default?: string
}

/** 한 업무에서 변수 하나의 상태. value는 비밀이 아닌 변수만, inherited는 이 업무의 값이 없어 기본 업무의 값을 쓰는 것 */
export interface PluginVarState {
  name: string
  set: boolean
  inherited: boolean
  value?: string
}

/** 업무마다 변수: 이 업무의 것, 그리고 빈 꼭 필요한 변수의 이름 */
export interface PluginVarsView {
  plugin: string
  project: string
  vars: PluginVarState[]
  missing: string[]
}

/** 필요한 플러그인 하나. state: ok 갖춰짐, missing 없음, old 판이 낮음, off 꺼져 있거나 쉬는 중 */
export interface PluginRequire {
  id: string
  min: string
  state: 'ok' | 'missing' | 'old' | 'off'
  name?: string
  have?: string
}

/** 글 안의 변수 이름들 */
export function varRefs(text: string): string[] {
  return [...new Set([...text.matchAll(VAR_REF)].map((m) => m[1]!))]
}

/** 글 안의 변수 자리를 채운다. get이 undefined를 주면 빈 글 */
export function fillVars(text: string, get: (name: string) => string | undefined): string {
  return text.replace(VAR_REF, (_, name: string) => get(name) ?? '')
}

/** 판 비교(1.2.10 > 1.2.9). 꼬리표(-beta 등)는 무시한다 */
export function cmpVersion(a: string, b: string): number {
  const pa = a.split(/[-+]/)[0]!.split('.').map(Number)
  const pb = b.split(/[-+]/)[0]!.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d
  }
  return 0
}

/** 고른 플러그인에 그것들이 필요로 하는 플러그인(끝까지 따라가서)을 더한다. all에 있는 것만 */
export function withRequired(ids: readonly string[], all: readonly string[], requiresOf: (id: string) => readonly string[]): string[] {
  const out = [...ids]
  for (let i = 0; i < out.length; i++) for (const r of requiresOf(out[i]!)) if (all.includes(r) && !out.includes(r)) out.push(r)
  return out
}
