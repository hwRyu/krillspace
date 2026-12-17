// 사용자가 지금 앱 화면에서 보고 있는 것(노트, 채널, 스레드, 공유 노트, 파일 미리보기).
// 화면이 바뀔 때마다 ui.setCurrent(화면 전용)로 알리고, AI는 ui.current로 읽는다("이 스레드 요약해 줘"의 "이"를 알게).
// 메모리에만 두고 저장하지 않는다. 로그에는 무엇을 보는지(ID) 남기지 않는다(quiet).
import { z } from 'zod'
import type { CommandRegistry, CommandSource } from './commands'
import type { LinkRegistry } from './links'
import { makeLink } from './links'

const VIEWS = ['work', 'notes', 'files', 'chat', 'calendar', 'plugins'] as const
const ID = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/)

const shape = z.object({
  view: z.enum(VIEWS),
  note: ID.optional(),
  file: z.string().regex(/^f[0-9a-f]{16}$/).optional(),
  ws: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  channel: ID.optional(),
  thread: ID.optional(),
  wsnote: ID.optional(),
  plugin: z.string().min(1).max(64).optional(),
})
export type CurrentView = z.infer<typeof shape>

interface Ref {
  id: string
  link: string
  title?: string
}

export interface CurrentResult {
  /** 앱 왼쪽에서 고른 화면 */
  view: CurrentView['view']
  /** 노트 화면에서 연 노트 */
  note?: Ref
  /** 열어 둔 파일 미리보기 */
  file?: Ref
  /** 채팅 화면의 워크스페이스. aiAccess가 false면 채널·스레드·공유 노트는 알려 주지 않는다 */
  ws?: { id: string; aiAccess: boolean }
  channel?: Ref
  /** 열어 둔 스레드(첫 메시지의 ID). chat_thread에 ws와 이 ID를 넘겨 읽는다 */
  thread?: Ref
  /** 채팅 화면에서 연 공유 노트 */
  wsnote?: Ref
  /** 열어 둔 플러그인 화면의 ID */
  plugin?: string
}

export interface CurrentDeps {
  links: LinkRegistry
  /** 워크스페이스의 AI 접근이 켜져 있는가. 없는 워크스페이스면 undefined */
  aiAccess(ws: string): boolean | undefined
  /** 그 채널을 AI에게 숨겼는가(채널 설정의 "AI에게 이 채널 숨기기") */
  aiHidden?(ws: string, channel: string): boolean
}

export function registerCurrent(commands: CommandRegistry, d: CurrentDeps): { get(): CurrentView } {
  let now: CurrentView = { view: 'work' }
  const ref = (link: string, id: string): Ref => {
    try {
      const r = d.links.resolve(link)
      return r.exists ? { id, link, title: r.title } : { id, link }
    } catch {
      return { id, link }
    }
  }

  commands.register({
    id: 'ui.setCurrent',
    title: 'Report current view',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    quiet: true,
    args: shape,
    run: async (a) => {
      now = a
      return {}
    },
  })

  commands.register({
    id: 'ui.current',
    title: 'What the user is looking at',
    module: 'core',
    readOnly: true,
    quiet: true,
    help:
      '사용자가 지금 앱 화면에서 보고 있는 것. 사용자가 "이 노트", "이 채널", "이 스레드", "여기"라고 하면 먼저 이것을 부른다. ' + // i18n-ok
      'view는 고른 화면(notes, files, chat, calendar, plugins). note는 연 노트(note_read에 id), channel·thread·wsnote는 채팅 화면에서 연 채널·스레드·공유 노트(chat_messages·chat_thread·wsnote_read에 ws와 id). ' + // i18n-ok
      '스레드에 답글을 달려면 chat_post에 thread의 id를 넘긴다. ws.aiAccess가 false면 채팅 쪽은 알려 주지 않는다(사용자가 워크스페이스 설정에서 AI 접근을 켜야 한다).', // i18n-ok
    args: z.object({}),
    run: async (_a, ctx: { source: CommandSource }): Promise<CurrentResult> => {
      const c = now
      const out: CurrentResult = { view: c.view }
      if (c.plugin) out.plugin = c.plugin
      if (c.view === 'notes' && c.note) out.note = ref(makeLink('note', c.note), c.note)
      if (c.file) out.file = ref(makeLink('file', c.file), c.file)
      if (c.view === 'chat' && c.ws) {
        const access = d.aiAccess(c.ws)
        if (access === undefined) return out
        out.ws = { id: c.ws, aiAccess: access }
        // 채팅은 워크스페이스의 AI 접근을 따른다(채팅을 읽는 다른 명령과 같다). 화면에는 그대로 준다
        if (!access && ctx.source !== 'ui') return out
        // AI에게 숨긴 채널이면 채널·스레드·공유 노트를 알려 주지 않는다(다른 도구에서도 보이지 않는 채널이다)
        if (c.channel && ctx.source !== 'ui' && d.aiHidden?.(c.ws, c.channel)) return out
        if (c.channel) out.channel = ref(makeLink('channel', `${c.ws}~${c.channel}`), c.channel)
        if (c.thread) out.thread = ref(makeLink('thread', `${c.ws}~${c.thread}`), c.thread)
        if (c.wsnote) out.wsnote = ref(makeLink('wsnote', `${c.ws}~${c.wsnote}`), c.wsnote)
      }
      return out
    },
  })
  return { get: () => now }
}
