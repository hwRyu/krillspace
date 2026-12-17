// 앱 설정. 이 기기의 settings.json에만 있고 동기화하지 않는다.
// 워크스페이스마다의 설정(멤버, 공유 폴더, AI 접근)은 워크스페이스의 meta.json에 있고 여기서 다루지 않는다.
// 경로는 인자로 받지 않는다: 폴더와 파일은 OS 창에서 고르고, 이미 있는 항목은 ID로 가리킨다.

import { windowsRunnable } from './winspawn'
import { createHash } from 'node:crypto'
import { accessSync, constants, statSync } from 'node:fs'
import { z } from 'zod'
import type { AppSettingsView, SettingKey } from '../../shared/api'
import { AppError } from '../../shared/codes'
import { isLang, t, type Lang } from '../../shared/i18n'
import type { CommandRegistry } from './commands'
import type { ModuleLogger } from './log'
import { GLOBAL_IDS, globalsOf, normalizeKey, SHORTCUT_IDS, SHORTCUTS, shortcutsOf, takenBy } from '../../shared/shortcuts'
import { AI_TOOL_DEFAULT, AI_TOOL_GROUPS, AI_TOOL_POLICIES, aiToolsOf, type AiToolGroup, type AiToolPolicy } from '../../shared/aitools'

export interface SettingsData {
  v: 1
  vault?: string
  /** 노트 탭에서 더한 노트 폴더(key는 노트 경로에서 '.<key>'로 쓴다) */
  noteRoots?: { key: string; path: string }[]
  /** 복구 키 만들기를 한 번 권했는가 */
  recoveryPrompted?: boolean
  /** Windows: 창을 닫으면 트레이에 남는다고 한 번 알렸는가 */
  trayHinted?: boolean
  /** 처음 켤 때 사용 안내 노트를 만들어 열었는가(core/guide.ts) */
  guideShown?: boolean
  /** Windows: Everything 명령줄 도구(es.exe)의 위치. 없으면 PATH에서 찾는다 */
  esPath?: string
  /** 검색 도구를 쓸 수 없을 때 직접 훑을 폴더. 없으면 문서, 바탕 화면, 다운로드 */
  scanRoots?: string[]
  /** 훑을 폴더 가운데 하위 폴더까지 훑는 것(없으면 그 폴더 바로 안의 파일만) */
  scanDeep?: string[]
  /** 화면의 밝기. 없으면 OS를 따른다 */
  theme?: 'light' | 'dark'
  /** 시스템 알림. 없으면 켬 */
  notify?: boolean
  /** 다른 기기의 연결을 받는 포트. 없으면 기본 포트 */
  syncPort?: number
  /** 같은 네트워크의 기기를 스스로 찾기. 없으면 켬 */
  lan?: boolean
  /** WebRTC로 다른 네트워크의 기기와 연결하기. 없으면 켬 */
  rtc?: false
  /** 터미널의 셸. 없으면 OS의 기본 셸 */
  shell?: string
  /** 터미널의 글자 크기. 없으면 13 */
  termFontSize?: number
  /** 터미널 패널을 두는 곳. 없으면 아래 */
  termDock?: 'right'
  /** 터미널 패널이 그 방향으로 차지하는 몫. 없으면 0.42 */
  termSize?: number
  /** 다시 켰을 때 터미널 탭과 배치를 되살리기. 없으면 켬 */
  termRestore?: false
  /** 훑을 폴더의 파일 내용을 색인하는가(없으면 켬) */
  contentIndex?: false
  /** 파일 이름을 찾는 곳: all 이 컴퓨터 전체(OS 검색 도구), folders 훑을 폴더만. 없으면 폴더를 직접 골랐을 때 folders, 아니면 all */
  nameScope?: 'all' | 'folders'
  /** 윈도우: 이 컴퓨터 전체를 찾을 때 Everything이 있어도 앱이 드라이브를 직접 색인한다. 없으면 Everything을 쓸 수 있으면 그것으로 */
  ownIndex?: true
  /** 파일 탭을 왼쪽 메뉴에 늘 보인다. 없으면 파일을 열었을 때만 */
  filesTab?: true
  /** 서명 없는 플러그인을 설치하고 실행하기(개발자 모드). 없으면 끔 */
  pluginDev?: true
  /** 화면 글의 언어. 없으면 KRILLSPACE_LANG, 그것도 없으면 영어 */
  language?: Lang
  /** 예전 판의 빠른 메모 단축키(QUICK_KEYS의 하나, off면 끔). 지금은 keys['quick.open']에 두고, 그것이 없을 때만 읽는다 */
  quickKey?: string
  /** 일정에 따라 회의 중이면 채팅 알림을 모아 두었다가 끝나면 한 번에 알린다. 없으면 켬 */
  meetingHold?: false
  /** 회의 중임을 워크스페이스 멤버에게 보인다(일정 이름은 보내지 않는다). 없으면 켬 */
  meetingShare?: false
  /** 일을 맡길 때 터미널에서 띄우는 에이전트 명령(뒤에 맡길 글을 인자로 붙인다). 없으면 AGENT_DEFAULT */
  agentCommand?: string
  /** 뒤에서 도는 에이전트를 언제 끊는가: idle(진행이 이만큼 없으면), total(모두 이만큼 지나면), off(끊지 않음). 없으면 idle */
  agentLimitMode?: AgentLimitMode
  /** 위의 분. 없으면 AGENT_LIMIT_DEFAULT_MIN */
  agentLimitMin?: number
  /** 업무마다 두는 AI 대화 수(넘으면 오래된 것부터 지운다). 없으면 THREAD_KEEP_DEFAULT */
  threadKeep?: number
  /** 대화 수를 넘으면 오래된 대화를 스스로 지우는가. 없으면 켬. 끄면 지우지 않고 모두 둔다 */
  threadPrune?: false
  /** 자동 업데이트를 껐는가(없으면 켬) */
  autoUpdate?: false
  /** 바꾼 단축키(shared/shortcuts.ts의 id → Electron accelerator, ''면 끔). 없으면 기본값 */
  keys?: Record<string, string>
  /** 단축키마다 OS 전체에 거는지를 기본과 다르게 바꾼 것(id → 참·거짓). 없으면 단축키 표의 기본(where가 'global'인 것만 전역) */
  globalKeys?: Record<string, boolean>
  /** AI가 쓸 수 있는 기능 묶음마다의 권한(shared/aitools.ts). 없으면 모두 ask */
  aiTools?: Partial<Record<AiToolGroup, AiToolPolicy>>
}

export const AGENT_DEFAULT = 'claude'
/**
 * 에이전트 명령: 셸이 따로 해석하는 글자(줄바꿈, ; & | ` $ < > 따옴표, cmd의 % ^)는 받지 않는다. 맡길 글은 화면이 따옴표로 감싸 붙인다.
 * 역슬래시는 Windows에서만 받는다(경로의 구분자. POSIX 셸에서는 이스케이프라 받지 않음)
 */
export const AGENT_COMMAND = process.platform === 'win32' ? /^[^\n\r;&|`$<>'"%^]{1,120}$/ : /^[^\n\r;&|`$<>'"\\%^]{1,120}$/
/** 자동 업데이트를 하는가. KRILLSPACE_UPDATE=0이면 업데이트를 아예 알아보지 않는다(index.ts) */
export const autoUpdateOf = (data: SettingsData, env: Record<string, string | undefined>): boolean =>
  env.KRILLSPACE_UPDATE !== undefined ? env.KRILLSPACE_UPDATE !== '0' : data.autoUpdate !== false

/** 지금 쓸 에이전트 명령. 파일을 손으로 고쳤을 수 있어 다시 확인한다 */
export const agentCommandOf = (data: SettingsData): string =>
  typeof data.agentCommand === 'string' && AGENT_COMMAND.test(data.agentCommand) ? data.agentCommand.trim() : AGENT_DEFAULT

/** 예전 판에서 고를 수 있던 빠른 메모 단축키(settings.json의 quickKey를 읽을 때만 쓴다) */
export const QUICK_KEYS = ['CommandOrControl+Shift+Space', 'CommandOrControl+Alt+N', 'CommandOrControl+Shift+K'] as const
export const QUICK_DEFAULT = 'CmdOrCtrl+Shift+Space'
/** 지금 쓸 빠른 메모 단축키(off면 끔). 환경 변수 KRILLSPACE_QUICK_KEY(시험은 off)가 이기고, 다음은 단축키 표의 quick.open, 그다음 예전 판의 quickKey. 파일을 손으로 고쳤을 수 있다 */
export const quickKeyOf = (data: SettingsData, env: Record<string, string | undefined> = {}): string => {
  const e = env['KRILLSPACE_QUICK_KEY']
  if (e !== undefined) return e === 'off' ? 'off' : (normalizeKey(e) ?? QUICK_DEFAULT)
  const own = data.keys && Object.hasOwn(data.keys, 'quick.open') ? data.keys['quick.open'] : undefined
  if (own !== undefined) return own === '' ? 'off' : (normalizeKey(own) ?? QUICK_DEFAULT)
  const old = data.quickKey
  return old === 'off' ? 'off' : (QUICK_KEYS as readonly string[]).includes(old ?? '') ? normalizeKey(old!)! : QUICK_DEFAULT
}
/** 지금 쓸 파일 찾기 창의 전역 단축키(off면 끔). 환경 변수 KRILLSPACE_FIND_KEY(시험은 off)가 이기고, 다음은 단축키 표의 files.find */
export const findKeyOf = (data: SettingsData, env: Record<string, string | undefined>, mac: boolean): string => {
  const e = env['KRILLSPACE_FIND_KEY']
  if (e !== undefined) return e === 'off' ? 'off' : (normalizeKey(e) ?? 'off')
  return shortcutsOf(data.keys, mac)['files.find'] || 'off'
}
/** 지금 쓸 빠른 AI 질의 창의 전역 단축키(off면 끔). 환경 변수 KRILLSPACE_ASK_KEY(시험은 off)가 이기고, 다음은 단축키 표의 ai.ask */
export const askKeyOf = (data: SettingsData, env: Record<string, string | undefined>, mac: boolean): string => {
  const e = env['KRILLSPACE_ASK_KEY']
  if (e !== undefined) return e === 'off' ? 'off' : (normalizeKey(e) ?? 'off')
  return shortcutsOf(data.keys, mac)['ai.ask'] || 'off'
}
/** 지금 쓸 빠른 일정 추가 창의 전역 단축키(off면 끔). 환경 변수 KRILLSPACE_EVENT_KEY(시험은 off)가 이기고, 다음은 단축키 표의 event.quick */
export const eventKeyOf = (data: SettingsData, env: Record<string, string | undefined>, mac: boolean): string => {
  const e = env['KRILLSPACE_EVENT_KEY']
  if (e !== undefined) return e === 'off' ? 'off' : (normalizeKey(e) ?? 'off')
  return shortcutsOf(data.keys, mac)['event.quick'] || 'off'
}
/** 환경 변수가 단축키를 정해 두는 것들(시험과 개발에서 실제 OS 단축키를 건드리지 않게). 이 단축키는 화면에서 키도 전역 여부도 바꾸지 못한다 */
const ENV_KEYS: Record<string, string> = { 'quick.open': 'KRILLSPACE_QUICK_KEY', 'files.find': 'KRILLSPACE_FIND_KEY', 'ai.ask': 'KRILLSPACE_ASK_KEY', 'event.quick': 'KRILLSPACE_EVENT_KEY' }
export const fixedShortcuts = (env: Record<string, string | undefined>): string[] => Object.keys(ENV_KEYS).filter((id) => env[ENV_KEYS[id]] !== undefined)
/** 지금 쓰는 단축키 표 전체(환경 변수와 예전 값까지 따져서) */
export const shortcutKeysOf = (data: SettingsData, env: Record<string, string | undefined>, mac: boolean): Record<string, string> => {
  const q = quickKeyOf(data, env)
  const f = findKeyOf(data, env, mac)
  const a = askKeyOf(data, env, mac)
  const v = eventKeyOf(data, env, mac)
  return { ...shortcutsOf(data.keys, mac), 'quick.open': q === 'off' ? '' : q, 'files.find': f === 'off' ? '' : f, 'ai.ask': a === 'off' ? '' : a, 'event.quick': v === 'off' ? '' : v }
}
/** OS 전체에 걸 단축키들(전역으로 정한 것 가운데 키가 있는 것). core/globalkeys.ts가 이대로 건다 */
export const globalPlan = (data: SettingsData, env: Record<string, string | undefined>, mac: boolean): { id: string; key: string }[] => {
  const keys = shortcutKeysOf(data, env, mac)
  const on = globalsOf(data.globalKeys)
  return SHORTCUTS.filter((s) => on[s.id] && keys[s.id]).map((s) => ({ id: s.id, key: keys[s.id] }))
}

export const AGENT_LIMIT_MODES = ['idle', 'total', 'off'] as const
export type AgentLimitMode = (typeof AGENT_LIMIT_MODES)[number]
export const AGENT_LIMIT_DEFAULT_MIN = 20
export const AGENT_LIMIT_MIN = 1
export const AGENT_LIMIT_MAX = 24 * 60
/** 에이전트를 끊는 기준. 파일을 손으로 고쳤을 수 있어 다시 확인한다 */
export const agentLimitOf = (data: SettingsData): { mode: AgentLimitMode; min: number } => ({
  mode: (AGENT_LIMIT_MODES as readonly string[]).includes(data.agentLimitMode ?? '') ? data.agentLimitMode! : 'idle',
  min: typeof data.agentLimitMin === 'number' && Number.isInteger(data.agentLimitMin) && data.agentLimitMin >= AGENT_LIMIT_MIN && data.agentLimitMin <= AGENT_LIMIT_MAX ? data.agentLimitMin : AGENT_LIMIT_DEFAULT_MIN,
})
export const THREAD_KEEP_DEFAULT = 200
export const THREAD_KEEP_MIN = 10
export const THREAD_KEEP_MAX = 2000
/** 업무마다 두는 AI 대화 수(파일을 손으로 고쳤을 수 있다) */
export const threadKeepOf = (data: SettingsData): number =>
  typeof data.threadKeep === 'number' && Number.isInteger(data.threadKeep) && data.threadKeep >= THREAD_KEEP_MIN && data.threadKeep <= THREAD_KEEP_MAX ? data.threadKeep : THREAD_KEEP_DEFAULT
/** 오래된 대화를 스스로 지울 때의 한도. 지우지 않기로 했으면 null */
export const threadLimitOf = (data: SettingsData): number | null => (data.threadPrune === false ? null : threadKeepOf(data))

/** 지금 쓸 화면 언어: 고른 것, 없으면 실행 환경(KRILLSPACE_LANG: 시험용 처음 값), 없으면 영어 */
export function languageOf(data: SettingsData, env: Record<string, string | undefined>): Lang {
  if (isLang(data.language)) return data.language
  const e = env['KRILLSPACE_LANG']
  return isLang(e) ? e : 'en'
}

export const TERM_FONT_DEFAULT = 13
export const TERM_FONT_MIN = 10
export const TERM_FONT_MAX = 24
export const TERM_SIZE_DEFAULT = 0.42
export const TERM_SIZE_MIN = 0.2
export const TERM_SIZE_MAX = 0.8
export const MAX_SCAN_ROOTS = 20

/** 환경 변수가 정해 둔 설정은 화면에서 바꾸지 못한다(시험과 개발에서 실제 설정을 건드리지 않게) */
const ENV_LOCKS: [string, SettingKey][] = [
  ['KRILLSPACE_VAULT', 'vault'],
  ['KRILLSPACE_FILE_ROOTS', 'scanRoots'],
  ['KRILLSPACE_SHELL', 'shell'],
  ['KRILLSPACE_SYNC_PORT', 'syncPort'],
  ['KRILLSPACE_SYNC_LAN', 'lan'],
  ['KRILLSPACE_RTC', 'rtc'],
  ['KRILLSPACE_NOTIFY', 'notify'],
  ['KRILLSPACE_QUICK_KEY', 'quickKey'],
  ['KRILLSPACE_UPDATE', 'autoUpdate'],
]

export function lockedKeys(env: Record<string, string | undefined>): SettingKey[] {
  return ENV_LOCKS.filter(([name]) => env[name] !== undefined).map(([, key]) => key)
}

/** 목록의 항목을 가리키는 ID. 경로를 화면과 주고받지 않으려는 것이다 */
export const pathId = (path: string) => createHash('sha256').update(path).digest('hex').slice(0, 12)

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** 실행할 수 있는 파일인가. Windows에는 실행 권한이 없어 파일인지만 본다 */
export function isRunnable(p: string, platform: string): boolean {
  try {
    if (platform === 'win32') return windowsRunnable(p) // 실행할 수 있는 확장자(PATHEXT)인 파일
    if (!statSync(p).isFile()) return false
    accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export interface SettingsDeps {
  /** 살아 있는 설정 값. 이 모듈이 고치고 save로 내려쓴다 */
  data: SettingsData
  save(): void
  log: ModuleLogger
  env: Record<string, string | undefined>
  platform: string
  defaults: { scanRoots: string[]; shell: string; syncPort: number }
  /** 지금 쓰는 노트 폴더 */
  vaultDir(): string
  /** 이 OS에서 고를 수 있는 셸(있는 것만) */
  shells(): string[]
  /** 지금 연결을 받고 있는 포트. 받고 있지 않으면 null */
  listening(): number | null
  pickFolder(title: string): Promise<string | undefined>
  pickFile(title: string): Promise<string | undefined>
  /** OS에 걸지 못한 전역 단축키의 ID(다른 프로그램이 쓰는 키) */
  globalFailed?(): string[]
  /** 바뀐 설정을 지금 적용한다(밝기처럼 바로 바뀌는 것) */
  apply(keys: SettingKey[]): void
}

export function registerSettings(commands: CommandRegistry, d: SettingsDeps): { view(): AppSettingsView } {
  const locked = lockedKeys(d.env)
  /** 앱을 다시 켜야 적용되는 설정이 켤 때와 달라졌는지 보려고 켤 때의 값을 적어 둔다 */
  const boot = { syncPort: d.data.syncPort, lan: d.data.lan, searchTool: d.data.esPath }

  // 실행 환경이 정해 둔 값. 창에는 보관한 설정이 아니라 지금 실제로 쓰는 이 값을 보여 준다
  const env = (name: string) => d.env[name]
  const forced = {
    scanRoots: env('KRILLSPACE_FILE_ROOTS')?.split(d.platform === 'win32' ? ';' : ':').filter(Boolean),
    shell: env('KRILLSPACE_SHELL') || undefined,
    syncPort: env('KRILLSPACE_SYNC_PORT') === undefined ? undefined : Number(env('KRILLSPACE_SYNC_PORT')),
    lan: env('KRILLSPACE_SYNC_LAN') === undefined ? undefined : env('KRILLSPACE_SYNC_LAN') !== '0',
    rtc: env('KRILLSPACE_RTC') === undefined ? undefined : env('KRILLSPACE_RTC') !== '0',
    notify: env('KRILLSPACE_NOTIFY') === undefined ? undefined : env('KRILLSPACE_NOTIFY') !== '0',
  }

  const shellList = () => {
    const out = [{ id: 'default', path: d.defaults.shell }]
    const seen = new Set<string>()
    for (const path of [...d.shells(), ...(d.data.shell ? [d.data.shell] : []), ...(forced.shell ? [forced.shell] : [])]) {
      if (seen.has(path)) continue
      seen.add(path)
      out.push({ id: pathId(path), path })
    }
    return out
  }

  const view = (): AppSettingsView => {
    const roots = forced.scanRoots ?? d.data.scanRoots ?? d.defaults.scanRoots
    const shell = forced.shell ?? d.data.shell
    const restart: SettingKey[] = []
    if (d.data.syncPort !== boot.syncPort) restart.push('syncPort')
    if (d.data.lan !== boot.lan) restart.push('lan')
    if (d.data.esPath !== boot.searchTool) restart.push('searchTool')
    const failed = d.globalFailed?.() ?? []
    return {
      theme: d.data.theme ?? 'system',
      notify: forced.notify ?? d.data.notify !== false,
      vault: { path: d.vaultDir(), custom: d.data.vault !== undefined },
      sync: { port: forced.syncPort ?? d.data.syncPort ?? d.defaults.syncPort, lan: forced.lan ?? d.data.lan !== false, rtc: forced.rtc ?? d.data.rtc !== false, listening: d.listening() },
      scan: { roots: roots.map((path) => ({ id: pathId(path), path, ok: isDir(path), deep: forced.scanRoots ? true : (d.data.scanDeep?.includes(path) ?? false) })), custom: !forced.scanRoots && d.data.scanRoots !== undefined, content: d.data.contentIndex !== false, names: nameScopeOf(d.data), own: d.data.ownIndex === true, tab: d.data.filesTab === true },
      ...(d.platform === 'win32' ? { searchTool: { path: d.data.esPath ?? null } } : {}),
      term: {
        fontSize: d.data.termFontSize ?? TERM_FONT_DEFAULT,
        shell: shell ? pathId(shell) : 'default',
        shells: shellList(),
        dock: d.data.termDock === 'right' ? 'right' : 'bottom',
        // 파일을 손으로 고쳤을 수 있다
        size: typeof d.data.termSize === 'number' && d.data.termSize >= TERM_SIZE_MIN && d.data.termSize <= TERM_SIZE_MAX ? d.data.termSize : TERM_SIZE_DEFAULT,
        restore: d.data.termRestore !== false,
      },
      plugins: { dev: d.data.pluginDev === true },
      language: languageOf(d.data, d.env),
      meeting: { hold: d.data.meetingHold !== false, share: d.data.meetingShare !== false },
      agent: { command: agentCommandOf(d.data), limit: agentLimitOf(d.data) },
      threads: { keep: threadKeepOf(d.data), prune: d.data.threadPrune !== false },
      update: { auto: autoUpdateOf(d.data, d.env) },
      aiTools: aiToolsOf(d.data.aiTools),
      quick: { key: quickKeyOf(d.data, d.env), ok: !failed.includes('quick.open') },
      find: { ok: !failed.includes('files.find') },
      ask: { ok: !failed.includes('ai.ask') },
      shortcuts: shortcutKeysOf(d.data, d.env, d.platform === 'darwin'),
      globals: { on: globalsOf(d.data.globalKeys), failed, fixed: fixedShortcuts(d.env) },
      locked,
      restart,
    }
  }

  const requireFree = (key: SettingKey) => {
    if (locked.includes(key)) throw new AppError('CORE-0016', { key })
  }
  const changed = (keys: SettingKey[], opId: string) => {
    d.save()
    d.log.info('settings.changed', { opId, keys, count: keys.length })
    d.apply(keys)
    return view()
  }

  commands.register({
    id: 'settings.get',
    title: 'App settings',
    module: 'core',
    readOnly: true,
    // 노트 폴더와 훑을 폴더의 경로가 들어 있다. 화면에만 준다
    uiOnly: true,
    quiet: true,
    args: z.object({}),
    run: view,
  })

  commands.register({
    id: 'settings.set',
    title: 'Change app settings',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({
      theme: z.enum(['system', 'light', 'dark']).optional(),
      notify: z.boolean().optional(),
      syncPort: z.number().int().min(1024).max(65535).optional(),
      lan: z.boolean().optional(),
      rtc: z.boolean().optional(),
      termFontSize: z.number().int().min(TERM_FONT_MIN).max(TERM_FONT_MAX).optional(),
      termDock: z.enum(['bottom', 'right']).optional(),
      termSize: z.number().min(TERM_SIZE_MIN).max(TERM_SIZE_MAX).optional(),
      termRestore: z.boolean().optional(),
      contentIndex: z.boolean().optional(),
      nameScope: z.enum(['all', 'folders']).optional(),
      ownIndex: z.boolean().optional(),
      filesTab: z.boolean().optional(),
      pluginDev: z.boolean().optional(),
      language: z.enum(['en', 'ko']).optional(),
      /** settings.get이 준 셸 목록의 ID. default면 OS의 기본 셸 */
      shell: z.string().max(12).optional(),
      meetingHold: z.boolean().optional(),
      meetingShare: z.boolean().optional(),
      agentCommand: z.string().trim().regex(AGENT_COMMAND).optional(),
      agentLimitMode: z.enum(AGENT_LIMIT_MODES).optional(),
      agentLimitMin: z.number().int().min(AGENT_LIMIT_MIN).max(AGENT_LIMIT_MAX).optional(),
      threadKeep: z.number().int().min(THREAD_KEEP_MIN).max(THREAD_KEEP_MAX).optional(),
      threadPrune: z.boolean().optional(),
      autoUpdate: z.boolean().optional(),
    }),
    run: (a, ctx): AppSettingsView => {
      // 두 칸(agentLimitMode·agentLimitMin)은 설정 하나(agentLimit)로 친다
      const keys = [...new Set((Object.keys(a) as (keyof typeof a)[]).filter((k) => a[k] !== undefined).map((k): SettingKey => (k === 'agentLimitMode' || k === 'agentLimitMin' ? 'agentLimit' : k)))]
      for (const k of keys) requireFree(k)
      // 다 확인한 뒤에 고친다(하나가 틀리면 아무것도 바뀌지 않게)
      let shell: string | undefined
      if (a.shell !== undefined && a.shell !== 'default') {
        shell = shellList().find((s) => s.id === a.shell)?.path
        if (!shell) throw new AppError('CORE-0014', { key: 'shell' })
        if (!isRunnable(shell, d.platform)) throw new AppError('TERM-0006', {})
      }
      if (a.theme !== undefined) d.data.theme = a.theme === 'system' ? undefined : a.theme
      if (a.notify !== undefined) d.data.notify = a.notify ? undefined : false
      if (a.language !== undefined) d.data.language = a.language
      if (a.syncPort !== undefined) d.data.syncPort = a.syncPort === d.defaults.syncPort ? undefined : a.syncPort
      if (a.lan !== undefined) d.data.lan = a.lan ? undefined : false
      if (a.rtc !== undefined) d.data.rtc = a.rtc ? undefined : false
      if (a.termFontSize !== undefined) d.data.termFontSize = a.termFontSize === TERM_FONT_DEFAULT ? undefined : a.termFontSize
      if (a.termDock !== undefined) d.data.termDock = a.termDock === 'right' ? 'right' : undefined
      if (a.termSize !== undefined) d.data.termSize = Math.round(a.termSize * 1000) / 1000
      if (a.termRestore !== undefined) d.data.termRestore = a.termRestore ? undefined : false
      if (a.contentIndex !== undefined) d.data.contentIndex = a.contentIndex ? undefined : false
      if (a.nameScope !== undefined) d.data.nameScope = a.nameScope
      if (a.ownIndex !== undefined) d.data.ownIndex = a.ownIndex ? true : undefined
      if (a.filesTab !== undefined) d.data.filesTab = a.filesTab ? true : undefined
      if (a.pluginDev !== undefined) d.data.pluginDev = a.pluginDev ? true : undefined
      if (a.shell !== undefined) d.data.shell = shell
      if (a.meetingHold !== undefined) d.data.meetingHold = a.meetingHold ? undefined : false
      if (a.meetingShare !== undefined) d.data.meetingShare = a.meetingShare ? undefined : false
      if (a.agentCommand !== undefined) d.data.agentCommand = a.agentCommand === AGENT_DEFAULT ? undefined : a.agentCommand
      if (a.agentLimitMode !== undefined) d.data.agentLimitMode = a.agentLimitMode === 'idle' ? undefined : a.agentLimitMode
      if (a.agentLimitMin !== undefined) d.data.agentLimitMin = a.agentLimitMin === AGENT_LIMIT_DEFAULT_MIN ? undefined : a.agentLimitMin
      if (a.threadKeep !== undefined) d.data.threadKeep = a.threadKeep === THREAD_KEEP_DEFAULT ? undefined : a.threadKeep
      if (a.threadPrune !== undefined) d.data.threadPrune = a.threadPrune ? undefined : false
      if (a.autoUpdate !== undefined) d.data.autoUpdate = a.autoUpdate ? undefined : false
      return changed(keys, ctx.opId)
    },
  })

  commands.register({
    id: 'settings.reset',
    title: 'Reset app settings to defaults',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({ key: z.enum(['theme', 'notify', 'syncPort', 'lan', 'rtc', 'termFontSize', 'termDock', 'termSize', 'termRestore', 'contentIndex', 'pluginDev', 'language', 'shell', 'scanRoots', 'searchTool', 'quickKey', 'meetingHold', 'meetingShare', 'agentCommand', 'agentLimit', 'threadKeep', 'threadPrune', 'autoUpdate', 'shortcuts']) }),
    run: (a, ctx): AppSettingsView => {
      requireFree(a.key)
      if (a.key === 'searchTool') d.data.esPath = undefined
      else if (a.key === 'scanRoots') {
        d.data.scanRoots = undefined
        d.data.scanDeep = undefined
      }
      else if (a.key === 'shortcuts') {
        // 빠른 메모가 환경 변수로 잠겨 있으면 그 값만 그대로 두고 나머지를 돌린다
        const keep = locked.includes('quickKey') ? d.data.keys?.['quick.open'] : undefined
        d.data.keys = keep === undefined ? undefined : { 'quick.open': keep }
        if (!locked.includes('quickKey')) d.data.quickKey = undefined
        // 전역 여부도 기본으로
        d.data.globalKeys = undefined
        return changed(['shortcuts', 'quickKey', 'globalKeys'], ctx.opId)
      } else if (a.key === 'quickKey') {
        if (d.data.keys) {
          const { ['quick.open']: _q, ...rest } = d.data.keys
          d.data.keys = Object.keys(rest).length ? rest : undefined
        }
        d.data.quickKey = undefined
        return changed(['quickKey', 'shortcuts'], ctx.opId)
      }
      else if (a.key === 'agentLimit') {
        d.data.agentLimitMode = undefined
        d.data.agentLimitMin = undefined
      }
      else d.data[a.key] = undefined
      return changed([a.key], ctx.opId)
    },
  })

  commands.register({
    id: 'settings.setShortcut',
    title: 'Change a keyboard shortcut',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    // key: 새 단축키(Electron accelerator), ''면 끔, null이면 기본값으로
    args: z.object({ id: z.enum(SHORTCUT_IDS as [string, ...string[]]), key: z.string().max(60).nullable() }),
    run: (a, ctx): AppSettingsView => {
      const mac = d.platform === 'darwin'
      // 빠른 메모는 환경 변수가 정해 두었을 수 있다
      if (a.id === 'quick.open') requireFree('quickKey')
      if (a.id !== 'quick.open' && fixedShortcuts(d.env).includes(a.id)) throw new AppError('CORE-0016', { key: a.id })
      const now = shortcutKeysOf(d.data, d.env, mac)
      const def = SHORTCUTS.find((s) => s.id === a.id)!
      const fallback = mac && def.mac ? def.mac : def.key
      let key = a.key === null ? fallback : a.key
      if (key !== '') {
        const n = normalizeKey(key)
        if (!n) throw new AppError('CORE-0019', { id: a.id })
        key = n
        const other = takenBy(now, a.id, key, mac)
        if (other) throw new AppError('CORE-0020', { id: a.id, other })
      }
      const keys = { ...(d.data.keys ?? {}) }
      if (key === fallback) delete keys[a.id]
      else keys[a.id] = key
      d.data.keys = Object.keys(keys).length ? keys : undefined
      if (a.id !== 'quick.open') return changed(['shortcuts'], ctx.opId)
      // 예전 판의 값은 이제 쓰지 않는다
      d.data.quickKey = undefined
      return changed(['shortcuts', 'quickKey'], ctx.opId)
    },
  })

  commands.register({
    id: 'settings.setShortcutGlobal',
    title: 'Make a shortcut work in the background',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    // global: 참이면 앱이 뒤에 있어도 듣는다(OS 전체에 건다), 거짓이면 앱 창을 보고 있을 때만
    args: z.object({ id: z.enum(GLOBAL_IDS as [string, ...string[]]), global: z.boolean() }),
    run: (a, ctx): AppSettingsView => {
      // 실행 환경이 정해 둔 단축키는 바꾸지 못한다
      if (fixedShortcuts(d.env).includes(a.id)) throw new AppError('CORE-0016', { key: a.id })
      const def = SHORTCUTS.find((s) => s.id === a.id)!
      const next = { ...(d.data.globalKeys ?? {}) }
      // 기본과 같으면 적어 두지 않는다
      if (a.global === (def.where === 'global')) delete next[a.id]
      else next[a.id] = a.global
      d.data.globalKeys = Object.keys(next).length ? next : undefined
      return changed(['globalKeys'], ctx.opId)
    },
  })

  commands.register({
    id: 'settings.setAiTool',
    title: 'Change what AI can use',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({ group: z.enum(AI_TOOL_GROUPS), policy: z.enum(AI_TOOL_POLICIES) }),
    run: (a, ctx): AppSettingsView => {
      const next = { ...(d.data.aiTools ?? {}) }
      if (a.policy === AI_TOOL_DEFAULT) delete next[a.group]
      else next[a.group] = a.policy
      d.data.aiTools = Object.keys(next).length ? next : undefined
      d.log.info('ai.tools.changed', { group: a.group, policy: a.policy, opId: ctx.opId })
      return changed(['aiTools'], ctx.opId)
    },
  })

  commands.register({
    id: 'settings.pickShell',
    title: 'Choose terminal shell',
    module: 'core',
    readOnly: false,
    // OS 창을 띄운다
    uiOnly: true,
    args: z.object({}),
    run: async (_a, ctx): Promise<AppSettingsView> => {
      requireFree('shell')
      const path = await d.pickFile(t('Select shell for terminal'))
      if (!path) return view()
      if (!isRunnable(path, d.platform)) throw new AppError('TERM-0006', {})
      d.data.shell = path
      return changed(['shell'], ctx.opId)
    },
  })

  commands.register({
    id: 'settings.addScanRoot',
    title: 'Add folder to file search',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: async (_a, ctx): Promise<AppSettingsView> => {
      requireFree('scanRoots')
      const path = await d.pickFolder(t('Select folder for file search'))
      if (!path) return view()
      if (!isDir(path)) throw new AppError('CORE-0015', { reason: 'not-dir' })
      const roots = d.data.scanRoots ?? [...d.defaults.scanRoots]
      if (roots.includes(path)) return view()
      if (roots.length >= MAX_SCAN_ROOTS) throw new AppError('CORE-0015', { reason: 'count', count: roots.length })
      d.data.scanRoots = [...roots, path]
      return changed(['scanRoots'], ctx.opId)
    },
  })

  commands.register({
    id: 'settings.removeScanRoot',
    title: 'Remove folder from file search',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({ id: z.string().max(12) }),
    run: (a, ctx): AppSettingsView => {
      requireFree('scanRoots')
      const roots = d.data.scanRoots ?? [...d.defaults.scanRoots]
      const left = roots.filter((p) => pathId(p) !== a.id)
      if (left.length === roots.length) throw new AppError('CORE-0014', { key: 'scanRoots' })
      // 다 빼면 기본 폴더로 돌아간다(훑을 곳이 없는 검색은 두지 않는다)
      d.data.scanRoots = left.length > 0 ? left : undefined
      const deep = d.data.scanDeep?.filter((p) => left.includes(p))
      d.data.scanDeep = deep?.length ? deep : undefined
      return changed(['scanRoots'], ctx.opId)
    },
  })

  commands.register({
    id: 'settings.setScanDeep',
    title: 'Include subfolders in file search',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({ id: z.string().max(12), deep: z.boolean() }),
    run: (a, ctx): AppSettingsView => {
      requireFree('scanRoots')
      const roots = d.data.scanRoots ?? d.defaults.scanRoots
      const path = roots.find((p) => pathId(p) === a.id)
      if (!path) throw new AppError('CORE-0014', { key: 'scanRoots' })
      const rest = (d.data.scanDeep ?? []).filter((p) => p !== path && roots.includes(p))
      const deep = a.deep ? [...rest, path] : rest
      d.data.scanDeep = deep.length ? deep : undefined
      return changed(['scanRoots'], ctx.opId)
    },
  })

  if (d.platform === 'win32')
    commands.register({
      id: 'settings.pickSearchTool',
      title: 'Choose file search tool (es.exe)',
      module: 'core',
      readOnly: false,
      uiOnly: true,
      args: z.object({}),
      run: async (_a, ctx): Promise<AppSettingsView> => {
        const path = await d.pickFile(t('Select Everything command-line tool (es.exe)'))
        if (!path) return view()
        if (!isRunnable(path, d.platform)) throw new AppError('CORE-0015', { reason: 'not-file' })
        d.data.esPath = path
        return changed(['searchTool'], ctx.opId)
      },
    })

  return { view }
}

/** 파일 이름을 찾는 곳. 정하지 않았으면 폴더를 직접 골랐을 때 고른 폴더만, 아니면 이 컴퓨터 전체 */
export function nameScopeOf(s: { nameScope?: 'all' | 'folders'; scanRoots?: string[] }): 'all' | 'folders' {
  return s.nameScope ?? (s.scanRoots !== undefined ? 'folders' : 'all')
}
