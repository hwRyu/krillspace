// 사용자가 바꿀 수 있는 단축키 표. 메인(메뉴의 accelerator)과 화면(설정 창, 작업 탭의 입력 칸)이 같이 쓴다.
// 단축키는 Electron accelerator 표기('CmdOrCtrl+Shift+K')로 둔다. 바꾼 것만 settings.json의 keys에 두고, 빈 글('')은 끔이다.
// 앱이 뒤에 있어도 듣는 전역 단축키는 메인의 globalShortcut에 건다(core/globalkeys.ts. 다른 프로그램이 쓰면 등록하지 못함: CORE-0018).
// 기본으로 전역인 것은 where가 'global'인 것(빠른 메모, 빠른 일정 추가, 파일 찾기, 빠른 AI 질의)이고, 사용자가 단축키마다 바꿀 수 있다(settings.json의 globalKeys).

export interface ShortcutDef {
  id: string
  /** 영어 이름(화면이 t()로 바꾼다) */
  label: string
  /** 설정 창의 묶음 */
  group: 'app' | 'move' | 'terminal' | 'agent'
  /** 기본값. darwin과 그 밖이 다르면 mac에 mac 것 */
  key: string
  mac?: string
  /** 메뉴에 거는 것(menu), 화면 한 곳에서만 듣는 것(local), 기본으로 OS 전체에 거는 것(global). menu와 global은 사용자가 서로 바꿀 수 있다(globalsOf) */
  where: 'menu' | 'local' | 'global'
}

export const SHORTCUTS: ShortcutDef[] = [
  { id: 'settings.open', label: 'Settings', group: 'app', key: 'Ctrl+,', mac: 'Cmd+,', where: 'menu' },
  { id: 'quick.open', label: 'Open quick capture', group: 'app', key: 'CmdOrCtrl+Shift+Space', where: 'global' },
  { id: 'note.new', label: 'New note', group: 'app', key: 'CmdOrCtrl+N', where: 'menu' },
  { id: 'event.quick', label: 'Quick add event', group: 'app', key: 'CmdOrCtrl+Shift+E', where: 'global' },
  { id: 'tab.close', label: 'Close tab', group: 'app', key: 'CmdOrCtrl+W', where: 'menu' },
  { id: 'palette.open', label: 'Command palette', group: 'app', key: 'CmdOrCtrl+K', where: 'menu' },
  { id: 'search.here', label: 'Search in this tab (notes or files)', group: 'app', key: 'CmdOrCtrl+F', where: 'menu' },
  { id: 'files.find', label: 'Find files', group: 'app', key: 'CmdOrCtrl+Shift+F', where: 'global' },
  { id: 'files.focus', label: 'Open the file view', group: 'app', key: 'CmdOrCtrl+P', where: 'menu' },
  { id: 'chat.focus', label: 'Chat', group: 'app', key: 'CmdOrCtrl+Shift+C', where: 'menu' },
  { id: 'side.toggle', label: 'Toggle sidebar', group: 'app', key: 'CmdOrCtrl+\\', where: 'menu' },
  { id: 'view.work', label: 'Go to Work', group: 'move', key: 'CmdOrCtrl+1', where: 'menu' },
  { id: 'view.chat', label: 'Go to Chat', group: 'move', key: 'CmdOrCtrl+2', where: 'menu' },
  { id: 'view.notes', label: 'Go to Notes', group: 'move', key: 'CmdOrCtrl+3', where: 'menu' },
  { id: 'view.calendar', label: 'Go to Calendar', group: 'move', key: 'CmdOrCtrl+4', where: 'menu' },
  { id: 'view.plugins', label: 'Go to Plugins', group: 'move', key: 'CmdOrCtrl+5', where: 'menu' },
  { id: 'tab.next', label: 'Next tab (next channel in Chat)', group: 'move', key: 'CmdOrCtrl+Shift+]', where: 'menu' },
  { id: 'tab.prev', label: 'Previous tab (previous channel in Chat)', group: 'move', key: 'CmdOrCtrl+Shift+[', where: 'menu' },
  { id: 'focus.next', label: 'Move to the next area (side list, body, terminal)', group: 'move', key: 'F6', where: 'menu' },
  { id: 'focus.prev', label: 'Move to the previous area', group: 'move', key: 'Shift+F6', where: 'menu' },
  { id: 'ai.ask', label: 'Ask the AI quickly', group: 'agent', key: 'Ctrl+Alt+Space', mac: 'Ctrl+Shift+Space', where: 'global' },
  { id: 'agent.board', label: 'Write a request to the AI (Work tab)', group: 'agent', key: 'CmdOrCtrl+Shift+A', where: 'menu' },
  { id: 'agent.ask', label: 'Send to the agent (in the Work tab)', group: 'agent', key: 'CmdOrCtrl+Enter', where: 'local' },
  { id: 'term.toggle', label: 'Toggle terminal', group: 'terminal', key: 'Ctrl+`', where: 'menu' },
  { id: 'term.new', label: 'New terminal', group: 'terminal', key: 'Ctrl+Shift+`', where: 'menu' },
  { id: 'term.next', label: 'Next terminal', group: 'terminal', key: 'Ctrl+Tab', where: 'menu' },
  { id: 'term.prev', label: 'Previous terminal', group: 'terminal', key: 'Ctrl+Shift+Tab', where: 'menu' },
  { id: 'term.splitRow', label: 'Split terminal right', group: 'terminal', key: 'CmdOrCtrl+Alt+D', where: 'menu' },
  { id: 'term.splitCol', label: 'Split terminal down', group: 'terminal', key: 'CmdOrCtrl+Alt+Shift+D', where: 'menu' },
  { id: 'term.paneNext', label: 'Next pane', group: 'terminal', key: 'CmdOrCtrl+Alt+Right', where: 'menu' },
  { id: 'term.panePrev', label: 'Previous pane', group: 'terminal', key: 'CmdOrCtrl+Alt+Left', where: 'menu' },
  { id: 'term.groupNew', label: 'New terminal group', group: 'terminal', key: 'CmdOrCtrl+Alt+N', where: 'menu' },
  { id: 'term.groupNext', label: 'Next group', group: 'terminal', key: 'CmdOrCtrl+Alt+Down', where: 'menu' },
  { id: 'term.groupPrev', label: 'Previous group', group: 'terminal', key: 'CmdOrCtrl+Alt+Up', where: 'menu' },
]

export const SHORTCUT_IDS = SHORTCUTS.map((s) => s.id)

/** OS 전체에 걸 수 있는 단축키인가(화면 한 곳에서만 듣는 것은 안 된다) */
export const canBeGlobal = (s: ShortcutDef) => s.where !== 'local'
export const GLOBAL_IDS = SHORTCUTS.filter(canBeGlobal).map((s) => s.id)

/** 단축키마다 지금 OS 전체에 거는가(id → 참·거짓). saved는 기본과 다르게 바꾼 것만(settings.json의 globalKeys). 파일을 손으로 고쳤을 수 있어 틀린 값은 기본값으로 */
export function globalsOf(saved: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  const own = saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {}
  for (const s of SHORTCUTS) {
    const v = Object.hasOwn(own, s.id) ? own[s.id] : undefined
    out[s.id] = canBeGlobal(s) && (typeof v === 'boolean' ? v : s.where === 'global')
  }
  return out
}

const MODS = ['CmdOrCtrl', 'Cmd', 'Ctrl', 'Alt', 'Shift'] as const
/** 받는 키: 글자, 숫자, F1~F24, 방향키와 몇 가지 기호 */
const KEY = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Up|Down|Left|Right|Enter|Tab|Space|Backspace|Delete|Home|End|PageUp|PageDown|[`\-=[\]\\;',./])$/

/** 표기를 한 가지로: 'CommandOrControl'·'Command'·'Control'·'Option'·'Return'을 줄인 이름으로, 수식 키는 정한 순서로 */
export function normalizeKey(k: string): string | null {
  if (typeof k !== 'string' || k.length > 60) return null
  // '+' 자체는 키로 받지 않는다(나누는 글자)
  const parts = k.split('+')
  const key = parts.pop() ?? ''
  const mods = new Set<string>()
  for (const p of parts) {
    const m = p === 'CommandOrControl' ? 'CmdOrCtrl' : p === 'Command' ? 'Cmd' : p === 'Control' ? 'Ctrl' : p === 'Option' ? 'Alt' : p
    if (!(MODS as readonly string[]).includes(m) || mods.has(m)) return null
    mods.add(m)
  }
  const name = key === 'Return' ? 'Enter' : key.length === 1 ? key.toUpperCase() : key
  if (!KEY.test(name)) return null
  // 수식 키 없이 거는 것은 F 키만(글자 하나를 걸면 그 글자를 칠 수 없게 된다)
  if (mods.size === 0 && !/^F\d+$/.test(name)) return null
  return [...MODS.filter((m) => mods.has(m)), name].join('+')
}

/** 이 OS에서 같은 키 조합인지 견주려고 CmdOrCtrl을 실제 키로 바꾼다 */
export const physicalKey = (k: string, mac: boolean) =>
  k
    .split('+')
    .map((p) => (p === 'CmdOrCtrl' ? (mac ? 'Cmd' : 'Ctrl') : p))
    .sort()
    .join('+')

export const defaultKey = (s: ShortcutDef, mac: boolean) => (mac && s.mac ? s.mac : s.key)

/** 지금 쓸 단축키들(id → 표기, ''는 끔). 파일을 손으로 고쳤을 수 있어 틀린 값은 기본값으로 */
export function shortcutsOf(saved: unknown, mac: boolean): Record<string, string> {
  const out: Record<string, string> = {}
  const own = saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {}
  for (const s of SHORTCUTS) {
    const v = Object.hasOwn(own, s.id) ? own[s.id] : undefined
    out[s.id] = v === '' ? '' : (typeof v === 'string' && normalizeKey(v)) || defaultKey(s, mac)
  }
  return out
}

/** 이미 같은 조합을 쓰는 다른 단축키의 id */
export function takenBy(keys: Record<string, string>, id: string, key: string, mac: boolean): string | undefined {
  if (!key) return undefined
  const p = physicalKey(key, mac)
  return SHORTCUTS.find((s) => s.id !== id && keys[s.id] && physicalKey(keys[s.id], mac) === p)?.id
}

/** 눌린 키(KeyboardEvent.code)를 표기의 키 이름으로. 한글 입력 중에도 같은 이름이 나오게 code를 쓴다 */
const CODE: Record<string, string> = {
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Enter: 'Enter', NumpadEnter: 'Enter', Tab: 'Tab', Space: 'Space',
  Backspace: 'Backspace', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
}
export function keyOfCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code
  return CODE[code] ?? null
}

interface KeyEventLike {
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** 눌린 키 조합을 표기로(설정 창에서 새 단축키를 받을 때). mac의 ⌘과 그 밖의 Ctrl은 CmdOrCtrl로 적는다 */
export function keyFromEvent(e: KeyEventLike, mac: boolean): string | null {
  const key = keyOfCode(e.code)
  if (!key) return null
  const mods: string[] = []
  if (mac ? e.metaKey : e.ctrlKey) mods.push('CmdOrCtrl')
  if (mac && e.ctrlKey) mods.push('Ctrl')
  if (!mac && e.metaKey) mods.push('Cmd')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  return normalizeKey([...mods, key].join('+'))
}

/** 눌린 키가 이 단축키인가(화면 한 곳에서만 듣는 단축키) */
export function matchesKey(key: string, e: KeyEventLike, mac: boolean): boolean {
  if (!key) return false
  const got = keyFromEvent(e, mac)
  return !!got && physicalKey(got, mac) === physicalKey(key, mac)
}

const SHOW_MAC: Record<string, string> = { CmdOrCtrl: '⌘', Cmd: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Enter: '↩', Up: '↑', Down: '↓', Left: '←', Right: '→', Backspace: '⌫', Tab: '⇥' }
const SHOW_PC: Record<string, string> = { CmdOrCtrl: 'Ctrl', Cmd: 'Win', Up: '↑', Down: '↓', Left: '←', Right: '→' }
/** 단축키를 이 OS의 글로(mac은 ⌘⇧K, 그 밖은 Ctrl+Shift+K). ''는 빈 글 */
export function keyLabel(k: string, mac: boolean): string {
  if (!k) return ''
  const n = normalizeKey(k) ?? k
  const parts = n.split('+').map((p) => (mac ? SHOW_MAC : SHOW_PC)[p] ?? p)
  return parts.join(mac ? '' : '+')
}

/** 화면이 지금 mac에서 도는가 */
export const isMacUi = () => typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac')
