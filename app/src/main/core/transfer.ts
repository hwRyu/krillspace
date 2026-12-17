// 설정 옮기기: PC를 바꿀 때 이 기기의 설정을 파일 하나로 내보내고, 새 PC에서 가져온다.
//
// 담는 것: 앱 설정(settings.json의 옮길 수 있는 항목), 일정 출처 설정(calendar.json의 sources), 내 일정(calendar-local.json),
//         내 할 일(tasks-local.json), 맨 위 고정(pins.json), AI 업무·작업 폴더·채널 잇기(ai.json)
// 담지 않는 것: 워크스페이스와 키(복구 키나 "내 기기 추가"로 옮긴다), MCP 서버의 비밀 값, 설치한 플러그인과 믿는 제작자,
//         AI "항상 허용" 목록, 개발자 모드(가져온 파일이 보안 설정을 넓히지 못하게), 알림 기록 같은 이 기기의 상태
// 경로(노트 폴더, 훑을 폴더, 셸 등)는 새 PC에 그 경로가 있을 때만 쓰고, 없으면 건너뛰고 그 수를 알려 준다.
// 가져오기는 앱을 다시 켜며 한다: 내용을 import-pending.json에 두고 다시 켜면, 모듈들이 파일을 읽기 전에 합친다(applyPending).
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import { AppError } from '../../shared/codes'
import { AI_TOOL_GROUPS, AI_TOOL_POLICIES } from '../../shared/aitools'
import { GLOBAL_IDS, normalizeKey, SHORTCUT_IDS } from '../../shared/shortcuts'
import { AGENT_COMMAND, TERM_FONT_MAX, TERM_FONT_MIN, TERM_SIZE_MAX, TERM_SIZE_MIN, type SettingsData } from './settings'

export const TRANSFER_KIND = 'krillspace-settings'
export const PENDING_FILE = 'import-pending.json'
/** 내보낸 파일의 크기 한도(일정·할 일이 많아도 넉넉함) */
export const MAX_TRANSFER_BYTES = 32 * 1024 * 1024
const MAX_ITEMS = 10000
const MAX_PINS = 200

const idItem = z.object({ id: z.string().min(1).max(200) }).passthrough()
const pathText = z.string().min(1).max(4096)

/** 옮기는 앱 설정. 값의 범위는 settings.set과 같다 */
const settingsShape = z
  .object({
    theme: z.enum(['light', 'dark']).optional(),
    notify: z.boolean().optional(),
    syncPort: z.number().int().min(1024).max(65535).optional(),
    lan: z.boolean().optional(),
    rtc: z.literal(false).optional(),
    termFontSize: z.number().int().min(TERM_FONT_MIN).max(TERM_FONT_MAX).optional(),
    termDock: z.literal('right').optional(),
    termSize: z.number().min(TERM_SIZE_MIN).max(TERM_SIZE_MAX).optional(),
    termRestore: z.literal(false).optional(),
    contentIndex: z.literal(false).optional(),
    nameScope: z.enum(['all', 'folders']).optional(),
    ownIndex: z.literal(true).optional(),
    filesTab: z.literal(true).optional(),
    language: z.enum(['en', 'ko']).optional(),
    quickKey: z.string().max(60).optional(),
    meetingHold: z.literal(false).optional(),
    meetingShare: z.literal(false).optional(),
    agentCommand: z.string().regex(AGENT_COMMAND).optional(),
    agentLimitMode: z.enum(['total', 'off']).optional(),
    agentLimitMin: z.number().int().min(1).max(1440).optional(),
    threadKeep: z.number().int().min(10).max(2000).optional(),
    threadPrune: z.literal(false).optional(),
    autoUpdate: z.literal(false).optional(),
    keys: z.record(z.string().max(60), z.string().max(60)).optional(),
    globalKeys: z.record(z.string().max(60), z.boolean()).optional(),
    aiTools: z.partialRecord(z.enum(AI_TOOL_GROUPS), z.enum(AI_TOOL_POLICIES)).optional(),
    // 경로: 새 PC에 있을 때만 쓴다
    vault: pathText.optional(),
    noteRoots: z.array(z.object({ key: z.string().min(1).max(40), path: pathText })).max(50).optional(),
    scanRoots: z.array(pathText).max(100).optional(),
    scanDeep: z.array(pathText).max(100).optional(),
    shell: pathText.optional(),
    esPath: pathText.optional(),
  })
  .strip()

type Portable = z.infer<typeof settingsShape>
/** 경로가 아닌 옮기는 항목. 내보낸 파일에 없으면 기본값으로 돌린다(옛 PC가 기본값이었다는 뜻) */
const PLAIN_KEYS = ['theme', 'notify', 'syncPort', 'lan', 'rtc', 'termFontSize', 'termDock', 'termSize', 'termRestore', 'contentIndex', 'nameScope', 'ownIndex', 'filesTab', 'language', 'quickKey', 'meetingHold', 'meetingShare', 'agentCommand', 'agentLimitMode', 'agentLimitMin', 'threadKeep', 'threadPrune', 'autoUpdate', 'keys', 'globalKeys', 'aiTools'] as const

const fileShape = z.object({
  kind: z.literal(TRANSFER_KIND),
  v: z.literal(1),
  app: z.string().max(40),
  at: z.string().max(40),
  platform: z.string().max(20),
  settings: settingsShape,
  calendarSources: z.record(z.string().max(200), z.object({ hidden: z.literal(true).optional(), color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), remind: z.number().int().min(0).max(100000).optional(), remindAllDay: z.number().int().min(-100000).max(100000).optional() }).strip()).default({}),
  events: z.array(idItem).max(MAX_ITEMS).default([]),
  tasks: z.array(idItem).max(MAX_ITEMS).default([]),
  pins: z.array(z.string().min(1).max(2000)).max(MAX_PINS).default([]),
  ai: z.unknown().optional(),
})

export type TransferFile = z.infer<typeof fileShape>

export interface TransferSource {
  settings: SettingsData
  calendarSources: TransferFile['calendarSources']
  events: { id: string }[]
  tasks: { id: string }[]
  pins: string[]
  ai: unknown
  app: string
  platform: string
  now: Date
}

/** 내보낼 내용 */
export function makeTransfer(s: TransferSource): TransferFile {
  const settings: Record<string, unknown> = {}
  for (const k of [...PLAIN_KEYS, 'vault', 'noteRoots', 'scanRoots', 'scanDeep', 'shell', 'esPath'] as const) {
    if (s.settings[k] !== undefined) settings[k] = s.settings[k]
  }
  return {
    kind: TRANSFER_KIND,
    v: 1,
    app: s.app,
    at: s.now.toISOString(),
    platform: s.platform,
    settings: settingsShape.parse(settings),
    calendarSources: s.calendarSources,
    events: s.events as TransferFile['events'],
    tasks: s.tasks as TransferFile['tasks'],
    pins: s.pins.slice(0, MAX_PINS),
    ai: s.ai,
  }
}

/** 파일로 쓴다(내보내기와 다시 켤 때 합칠 내용). 다른 사용자가 읽지 못하게 0600. 못 쓰면 CORE-0025 */
export function writeTransfer(path: string, f: TransferFile, op: 'write' | 'pending'): void {
  try {
    writeFileSync(path, JSON.stringify(f, null, op === 'write' ? 2 : 0), { mode: 0o600 })
  } catch (e) {
    throw new AppError('CORE-0025', { op, sysCode: (e as NodeJS.ErrnoException).code }, e)
  }
}

/** 파일을 읽어 확인한다. 못 읽으면 CORE-0025, 형식이 틀리면 CORE-0024 */
export function readTransfer(path: string): TransferFile {
  let text: string
  try {
    if (statSync(path).size > MAX_TRANSFER_BYTES) throw new AppError('CORE-0024', { reason: 'size' })
    text = readFileSync(path, 'utf8')
  } catch (e) {
    if (e instanceof AppError) throw e
    throw new AppError('CORE-0025', { op: 'read', sysCode: (e as NodeJS.ErrnoException).code }, e)
  }
  return parseTransfer(text)
}

/** 가져올 파일을 읽는다. 우리 형식이 아니거나 값이 틀리면 CORE-0024 */
export function parseTransfer(text: string): TransferFile {
  if (text.length > MAX_TRANSFER_BYTES) throw new AppError('CORE-0024', { reason: 'size' })
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new AppError('CORE-0024', { reason: 'json' })
  }
  if ((raw as { kind?: unknown } | null)?.kind !== TRANSFER_KIND) throw new AppError('CORE-0024', { reason: 'kind' })
  const r = fileShape.safeParse(raw)
  if (!r.success) throw new AppError('CORE-0024', { reason: 'shape', field: String(r.error.issues[0]?.path.join('.') ?? '') })
  return r.data
}

export interface PathCheck {
  isDir(p: string): boolean
  isFile(p: string): boolean
}

/** 앱 설정을 합친다. 경로는 이 PC에 있는 것만 쓰고, 건너뛴 경로의 수를 돌려준다 */
export function mergeSettings(cur: SettingsData, inc: Portable, has: PathCheck): { next: SettingsData; skipped: number } {
  const next: SettingsData = { ...cur }
  let skipped = 0
  for (const k of PLAIN_KEYS) {
    if (inc[k] === undefined) delete next[k]
    else (next as unknown as Record<string, unknown>)[k] = inc[k]
  }
  // 단축키: 아는 동작의 올바른 키만
  if (next.keys) {
    const keys: Record<string, string> = {}
    for (const [id, key] of Object.entries(next.keys)) {
      if (!(SHORTCUT_IDS as readonly string[]).includes(id)) continue
      const k = key === '' ? '' : normalizeKey(key)
      if (k !== null) keys[id] = k
    }
    next.keys = Object.keys(keys).length ? keys : undefined
  }
  // 전역 여부: 전역으로 걸 수 있는 단축키의 것만
  if (next.globalKeys) {
    const on: Record<string, boolean> = {}
    for (const [id, v] of Object.entries(next.globalKeys)) if ((GLOBAL_IDS as readonly string[]).includes(id)) on[id] = v
    next.globalKeys = Object.keys(on).length ? on : undefined
  }
  const dir = (p: string | undefined) => {
    if (p === undefined) return undefined
    if (has.isDir(p)) return p
    skipped++
    return undefined
  }
  const fileAt = (p: string | undefined) => {
    if (p === undefined) return undefined
    if (has.isFile(p)) return p
    skipped++
    return undefined
  }
  const vault = dir(inc.vault)
  if (vault) next.vault = vault
  const shell = fileAt(inc.shell)
  if (shell) next.shell = shell
  const es = fileAt(inc.esPath)
  if (es) next.esPath = es
  if (inc.noteRoots) {
    const roots = inc.noteRoots.filter((r) => dir(r.path))
    const keys = new Set((cur.noteRoots ?? []).map((r) => r.key))
    const paths = new Set((cur.noteRoots ?? []).map((r) => r.path))
    const add = roots.filter((r) => !keys.has(r.key) && !paths.has(r.path) && r.path !== next.vault)
    if (add.length) next.noteRoots = [...(cur.noteRoots ?? []), ...add]
  }
  if (inc.scanRoots) {
    const roots = inc.scanRoots.filter((p) => dir(p))
    if (roots.length) {
      next.scanRoots = [...new Set([...(cur.scanRoots ?? []), ...roots])]
      const deep = (inc.scanDeep ?? []).filter((p) => roots.includes(p))
      if (deep.length || cur.scanDeep) next.scanDeep = [...new Set([...(cur.scanDeep ?? []), ...deep])]
    }
  }
  return { next, skipped }
}

/** ID로 합친다: 같은 ID는 가져온 것으로, 새 것은 뒤에 */
export function mergeById<T extends { id: string }>(cur: T[], inc: T[], max = MAX_ITEMS): T[] {
  const byId = new Map(cur.map((x) => [x.id, x]))
  for (const x of inc) byId.set(x.id, x)
  return [...byId.values()].slice(0, max)
}

export function mergePins(cur: string[], inc: string[]): string[] {
  return [...new Set([...cur, ...inc])].slice(0, MAX_PINS)
}

export interface TransferSummary {
  app: string
  at: string
  platform: string
  settings: number
  events: number
  tasks: number
  pins: number
  ai: boolean
  /** 이 PC에 없어 건너뛸 경로 수 */
  skippedPaths: number
}

export function summarize(f: TransferFile, cur: SettingsData, has: PathCheck): TransferSummary {
  return {
    app: f.app,
    at: f.at,
    platform: f.platform,
    settings: Object.keys(f.settings).length,
    events: f.events.length,
    tasks: f.tasks.length,
    pins: f.pins.length,
    ai: f.ai !== undefined,
    skippedPaths: mergeSettings(cur, f.settings, has).skipped,
  }
}
