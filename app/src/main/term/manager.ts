// 터미널 세션. 셸 프로세스를 pty로 띄우고, 출력을 모아 이벤트로 내보내고, 최근 출력을 보관한다.
// 터미널 엔진(node-pty)은 밖에서 넣는다. 여기는 Electron과 node-pty에 기대지 않아 가짜 pty로 시험한다.
// 로그에는 세션 ID, 셸 파일 이름, 크기, 종료 코드만 남긴다. 입력과 출력은 남기지 않는다.

import { randomBytes } from 'node:crypto'
import { basename, win32 } from 'node:path'
import { z } from 'zod'
import { AppError } from '../../shared/codes'
import { t } from '../../shared/i18n'
import { LINK_SCHEME, type TermInfo, type TermNode, type TermTabs } from '../../shared/api'
import type { EventBus } from '../core/bus'
import { describeCause, type ModuleLogger } from '../core/log'
import { TermActivity, type ActivityDeps } from './activity'

/** node-pty의 IPty 가운데 쓰는 부분 */
export interface PtyProcess {
  pid: number
  onData(fn: (data: string) => void): unknown
  onExit(fn: (e: { exitCode: number; signal?: number }) => void): unknown
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
  /** 앞에서 도는 프로세스의 이름(node-pty). Windows에서는 늘 셸의 이름이다 */
  readonly process?: string
}

export interface PtyOptions {
  name: string
  cols: number
  rows: number
  cwd: string
  env: Record<string, string>
}

export type PtySpawn = (file: string, args: string[], opts: PtyOptions) => PtyProcess

export interface TermDeps {
  /** 터미널 엔진. 불러오지 못했으면 그 오류를 던지는 함수를 넣는다 */
  spawn: PtySpawn
  bus: EventBus
  log: ModuleLogger
  /** 새 터미널에 쓸 셸. 설정에서 바꾸면 다음에 여는 터미널부터 따르도록 열 때마다 묻는다 */
  shell: { file: string; args: string[] } | (() => { file: string; args: string[] })
  /** 새 세션의 작업 폴더(노트 폴더). 없으면 fallbackCwd로 연다 */
  cwd(): string
  fallbackCwd: string
  exists(dir: string): boolean
  /** 셸에 넘길 환경 변수. 세션 ID를 받아 그 세션의 AI 연결 정보를 더한다 */
  /** cwd: 그 터미널의 셸이 뜨는 폴더 */
  env(id: string, cwd?: string): Record<string, string>
  /** 세션이 끝나거나 닫힐 때(그 세션에 준 토큰을 무효로 한다) */
  onEnd?(id: string): void
  /** 출력을 모으는 간격. 0이면 바로 내보낸다(시험용) */
  flushMs?: number
  maxSessions?: number
  /** 세션마다 보관하는 최근 출력의 양(글자 수) */
  bufferChars?: number
  /** 상태 판정의 시간(시험용) */
  activity?: Pick<ActivityDeps, 'now' | 'quietMs' | 'busyAfterMs' | 'longMs' | 'echoMs'>
  /** 다시 켰을 때 되살릴 탭과 배치를 두는 곳(이 기기의 파일). 없으면 남기지 않는다 */
  saved?: { read(): unknown; write(data: SavedTerms): void }
  /** 되살리기를 쓰는가(앱 설정). 없으면 쓴다 */
  restore?(): boolean
  /** 그 터미널에서 돌고 있는 claude 대화의 ID(셸의 claude 함수가 표시 파일에 적는다). 없으면 undefined */
  claudeOf?(id: string): string | undefined
}

/**
 * 다시 켰을 때 되살릴 것: 탭의 순서, 이름, 분할 배치, OS 창에서 고른 폴더. 셸 프로세스와 화면의 내용은 남기지 않는다(다시 켜면 새 셸이 뜬다).
 * cwd는 절대 경로라 이 파일에만 두고 로그와 명령의 결과에는 넣지 않는다.
 */
export type SavedNode = { title: string; cwd?: string; claude?: string; channel?: TermChannel } | { dir: 'row' | 'col'; ratio: number; a: SavedNode; b: SavedNode }
export interface SavedTerms {
  v: 1
  /** 끌 때 패널이 열려 있었는가 */
  open?: boolean
  /** 모든 묶음의 탭을 차례로 이은 것 */
  tabs: SavedNode[]
  /** 묶음들: tabs를 앞에서부터 그 수만큼씩 나눠 가진다. 없으면 묶음 하나("묶음 1")다 */
  groups?: { title: string; cwd?: string; tabs: number }[]
}

/** 채널 AI로 연 터미널이 따르는 채널(그 채널의 팀 지침을 받는다) */
export interface TermChannel {
  ws: string
  channel: string
}
const termChannel = z.object({ ws: z.string().min(1).max(100), channel: z.string().min(1).max(100) })

/** claude 대화 ID(UUID) */
export const CLAUDE_SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const savedNode: z.ZodType<SavedNode> = z.lazy(() =>
  z.union([
    z.object({ title: z.string().max(200), cwd: z.string().min(1).max(4096).optional(), claude: z.string().regex(CLAUDE_SESSION).optional(), channel: termChannel.optional() }),
    z.object({ dir: z.enum(['row', 'col']), ratio: z.number().min(0).max(1), a: savedNode, b: savedNode }),
  ]),
)
const savedTerms = z.object({
  v: z.literal(1),
  open: z.boolean().optional(),
  tabs: z.array(savedNode).max(64),
  groups: z.array(z.object({ title: z.string().max(200), cwd: z.string().min(1).max(4096).optional(), tabs: z.number().int().min(1).max(64) })).max(64).optional(),
})
const savedPanes = (n: SavedNode): number => ('title' in n ? 1 : savedPanes(n.a) + savedPanes(n.b))

interface Session {
  info: TermInfo
  pty: PtyProcess
  /** 최근 출력 */
  chunks: string[]
  chars: number
  /** 아직 화면으로 보내지 않은 출력 */
  pending: string
  timer?: ReturnType<typeof setTimeout>
  /** 셸 파일의 이름들(앞에서 도는 것이 셸인지 견준다) */
  shells: Set<string>
  /** 프로그램 이름을 읽지 못한 것을 이미 기록함 */
  programFailed?: boolean
  /** 셸의 실제 프로세스 이름을 적어 둠(첫 출력 때) */
  shellSeen?: boolean
  /** 사용자가 입력한 적이 있음 */
  typed?: boolean
  /** OS 창에서 고른 작업 폴더(되살릴 때 다시 쓴다) */
  cwd?: string
  /** 셸이 실제로 뜬 폴더 */
  dir: string
  /** 셸이 알린 지금 폴더(프롬프트마다 OSC 7. 메모리에만, 로그에 넣지 않음) */
  here?: string
  /** 채널 AI로 연 터미널이면 그 채널 */
  channel?: TermChannel
}

/** 탭들의 묶음. cwd는 OS 창에서 고른 폴더이고, 이 묶음의 새 터미널은 거기서 뜬다 */
interface Group {
  id: string
  title: string
  cwd?: string
  tabs: TermNode[]
}

/** 처음 묶음의 이름(지금 언어로) */
const firstGroup = () => t('Group {n}', { n: 1 })
/** 기본 이름 "터미널 N", "묶음 N"의 번호. 언어를 바꾸기 전에 붙은 이름도 센다 */
const TERM_NO = /^(?:Terminal|터미널) (\d{1,6})$/ // i18n-ok
const GROUP_NO = /^(?:Group|묶음) (\d{1,6})$/ // i18n-ok

export const MAX_SESSIONS = 16
export const TITLE_CHARS = 40
/** 분할에서 한쪽 칸이 가질 수 있는 가장 작은 몫 */
export const MIN_RATIO = 0.15
/** 앞에서 도는 프로그램 이름의 길이 */
const PROGRAM_CHARS = 40
/** 앞에서 돌아도 프로그램으로 치지 않는 것(셸 안에서 연 다른 셸도 입력을 기다리는 프롬프트다) */
const SHELLS = ['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'tcsh', 'csh', 'nu', 'pwsh', 'powershell', 'cmd']
const BUFFER_CHARS = 512 * 1024
/** 화면에 한 번에 보내는 출력의 양. 넘으면 나눠 보낸다 */
const EVENT_CHARS = 256 * 1024
/** 한 번에 받는 입력의 양 */
export const MAX_INPUT = 1024 * 1024

const ID = /^t[0-9a-f]{12}$/

export function isTermId(s: string): boolean {
  return ID.test(s)
}

/** 앱을 끝낼 때 셸이 끝나기를 기다리는 시간. KILL_AFTER_MS가 지나도 남은 셸은 강제로 끝낸다 */
export const SHUTDOWN_WAIT_MS = 1500
export const KILL_AFTER_MS = 400

export class TermManager {
  private readonly sessions = new Map<string, Session>()
  /** 묶음들. 묶음마다 탭별 배치가 있다(탭의 순서이기도 하다). 세션은 어느 한 묶음의 한 탭의 칸 하나에 놓이고, 탭이 없는 묶음은 없다 */
  private groups: Group[] = []
  private count = 0
  private groupCount = 0
  /** 지난번에 남긴 것. 되살리거나 새 터미널을 열기 전까지는 파일의 것을 그대로 둔다. undefined면 아직 읽지 않음, null이면 이미 씀 */
  private kept: SavedTerms | null | undefined
  private panelOpen = false
  /** 되살리는 중이거나 앱을 끄는 중이면 파일을 고치지 않는다 */
  private frozen = false
  /** 끝났다는 알림이 아직 오지 않은 셸. 닫은 세션의 셸도 알림이 올 때까지 여기에 남는다 */
  private readonly live = new Set<PtyProcess>()
  private idleWaiters: (() => void)[] = []

  /** 상태 판정. AI 연동이 알려 주는 것(에이전트 연결, 승인 요청)은 모듈이 이벤트로 받아 넘긴다 */
  readonly activity: TermActivity

  constructor(private readonly d: TermDeps) {
    this.activity = new TermActivity({
      ...d.activity,
      program: (id) => this.programOf(id),
      changed: (id, view) => {
        const s = this.sessions.get(id)
        if (!s) return
        d.log.debug('term.state', { term: id, state: view.state, reason: view.reason, agent: !!view.agent })
        d.bus.emit({ name: 'term.state', id, ...view })
      },
      attention: (id, state, reason, ms) => {
        const s = this.sessions.get(id)
        if (!s) return
        d.log.info('term.attention', { term: id, state, reason, ms })
        d.bus.emit({ name: 'term.attention', id, state, reason, title: s.info.title, link: s.info.link })
      },
    })
  }

  /** opts.cwd는 OS 창에서 고른 폴더다(명령의 인자로 받지 않는다). 그 터미널의 이름은 폴더 이름으로 한다 */
  open(
    size: { cols: number; rows: number },
    opts: { cwd?: string; beside?: { id: string; dir: 'row' | 'col' }; title?: string; loose?: boolean; group?: string; newGroup?: { cwd?: string }; channel?: TermChannel } = {},
  ): TermInfo {
    const max = this.d.maxSessions ?? MAX_SESSIONS
    if (this.sessions.size >= max) throw new AppError('TERM-0003', { count: this.sessions.size })
    // 들어갈 묶음: 나누는 칸의 묶음, 가리킨 묶음, 새 묶음, 아니면 마지막 묶음(없으면 만든다)
    let group = opts.beside ? this.groupOf(opts.beside.id) : opts.group !== undefined ? this.group(opts.group) : opts.newGroup ? undefined : this.groups.at(-1)
    const id = 't' + randomBytes(6).toString('hex')
    const groupCwd = group ? group.cwd : opts.newGroup?.cwd
    const wanted = opts.cwd ?? groupCwd ?? this.d.cwd()
    const cwd = this.d.exists(wanted) ? wanted : this.d.fallbackCwd
    const sh = typeof this.d.shell === 'function' ? this.d.shell() : this.d.shell
    const shell = basename(sh.file)
    let pty: PtyProcess
    try {
      pty = this.d.spawn(sh.file, sh.args, { name: 'xterm-256color', cols: size.cols, rows: size.rows, cwd, env: this.d.env(id, cwd) })
    } catch (e) {
      this.d.onEnd?.(id)
      const err = e instanceof AppError ? e : new AppError('TERM-0002', { shell }, e)
      this.d.log.error('term.failed', { code: err.code, shell, ...err.context })
      throw err
    }
    // 지난번의 탭을 되살리지 않고 새로 열면 그것은 버린다
    this.loadSaved()
    this.kept = null
    const named = opts.title !== undefined ? cleanTitle(opts.title) : opts.cwd && cwd === opts.cwd ? cleanTitle(basename(cwd)) : ''
    const title = named || t('Terminal {n}', { n: ++this.count })
    if (!group) {
      // 폴더를 골라 만든 묶음의 이름은 폴더 이름이다
      const picked = opts.newGroup?.cwd
      group = { id: 'g' + randomBytes(6).toString('hex'), title: (picked && cwd === picked ? cleanTitle(basename(picked)) : '') || t('Group {n}', { n: ++this.groupCount }), cwd: picked, tabs: [] }
      this.groups.push(group)
      this.d.log.info('term.group.opened', { group: group.id, count: this.groups.length, picked: !!picked })
    }
    const info: TermInfo = { id, link: `${LINK_SCHEME}://term/${id}`, title, group: group.id, shell, cols: size.cols, rows: size.rows, startedAt: Date.now(), state: 'idle' }
    // 로그인 셸은 이름 앞에 "-"가 붙는다
    const s: Session = { info, pty, chunks: [], chars: 0, pending: '', shells: new Set([shell.replace(/\.exe$/i, ''), ...SHELLS]), cwd: opts.cwd, dir: cwd, ...(opts.channel ? { channel: opts.channel } : {}) }
    this.sessions.set(id, s)
    // 나누어 여는 것이 아니면 새 탭이다
    if (opts.beside) this.mapTabs((n) => mapNode(n, opts.beside!.id, (leaf) => ({ split: 's' + randomBytes(6).toString('hex'), dir: opts.beside!.dir, ratio: 0.5, a: leaf, b: { pane: id } })))
    else if (!opts.loose) group.tabs.push({ pane: id })
    this.activity.start(id)
    this.live.add(pty)
    pty.onData((data) => this.onData(s, data))
    pty.onExit((e) => {
      this.live.delete(pty)
      this.onExit(s, e)
      if (this.live.size === 0) for (const done of this.idleWaiters.splice(0)) done()
    })
    this.d.log.info('term.opened', { term: id, shell, cols: size.cols, rows: size.rows, count: this.sessions.size, cwdFallback: cwd !== wanted, picked: !!opts.cwd, channel: !!opts.channel })
    this.persist()
    return this.infoOf(s)
  }

  write(id: string, data: string): void {
    const s = this.running(id)
    s.pty.write(data)
    s.typed = true
    this.activity.input(id)
  }

  /** 탭의 이름을 바꾼다. 이름은 사용자가 쓴 글이라 로그에 남기지 않는다 */
  rename(id: string, title: string): TermInfo {
    const s = this.get(id)
    const clean = cleanTitle(title)
    if (clean) s.info.title = clean
    this.d.log.info('term.renamed', { term: id, chars: s.info.title.length })
    this.persist()
    return this.infoOf(s)
  }

  /** 그 세션이 든 탭의 순서를 묶음 안에서 바꾼다. to는 옮긴 뒤의 자리(0부터). 범위를 넘으면 끝으로 간다 */
  move(id: string, to: number): TermTabs {
    this.get(id)
    const g = this.groupOf(id)
    const tab = g.tabs.find((n) => panesOf(n).includes(id))!
    const rest = g.tabs.filter((n) => n !== tab)
    const at = Math.max(0, Math.min(to, rest.length))
    rest.splice(at, 0, tab)
    g.tabs = rest
    this.d.log.info('term.moved', { term: id, to: at, count: rest.length })
    this.persist()
    return this.tabs()
  }

  /** 그 세션이 든 탭을 다른 묶음의 끝으로 옮긴다. 탭이 없어진 묶음은 없어진다 */
  regroup(id: string, groupId: string): TermTabs {
    this.get(id)
    const to = this.group(groupId)
    const from = this.groupOf(id)
    if (from !== to) {
      const tab = from.tabs.find((n) => panesOf(n).includes(id))!
      from.tabs = from.tabs.filter((n) => n !== tab)
      to.tabs.push(tab)
      for (const pane of panesOf(tab)) this.sessions.get(pane)!.info.group = to.id
      this.groups = this.groups.filter((g) => g.tabs.length > 0)
      this.d.log.info('term.regrouped', { term: id, group: to.id, count: this.groups.length })
      this.persist()
    }
    return this.tabs()
  }

  /** 묶음의 이름을 바꾼다. 이름은 사용자가 쓴 글이라 로그에 남기지 않는다 */
  renameGroup(groupId: string, title: string): TermTabs {
    const g = this.group(groupId)
    const clean = cleanTitle(title)
    if (clean) g.title = clean
    this.d.log.info('term.group.renamed', { group: g.id, chars: g.title.length })
    this.persist()
    return this.tabs()
  }

  /** 묶음을 닫는다: 그 묶음의 터미널을 모두 닫는다 */
  closeGroup(groupId: string): TermTabs {
    const g = this.group(groupId)
    const ids = g.tabs.flatMap(panesOf)
    const was = this.frozen
    this.frozen = true
    try {
      for (const id of ids) this.close(id)
    } finally {
      this.frozen = was
    }
    this.d.log.info('term.group.closed', { group: g.id, closed: ids.length, count: this.groups.length })
    this.persist()
    return this.tabs()
  }

  /** 그 세션의 칸을 둘로 나누고 새 터미널을 연다. row는 오른쪽에, col은 아래에 */
  split(id: string, dir: 'row' | 'col', size: { cols: number; rows: number }): { id: string } & TermTabs {
    this.get(id)
    const info = this.open(size, { beside: { id, dir } })
    this.d.log.info('term.split', { term: id, added: info.id, dir, count: this.sessions.size })
    return { id: info.id, ...this.tabs() }
  }

  /** 분할의 크기 비율(앞쪽 칸의 몫)을 바꾼다 */
  setRatio(split: string, ratio: number): void {
    const r = Math.max(MIN_RATIO, Math.min(1 - MIN_RATIO, ratio))
    let found = false
    const walk = (n: TermNode): TermNode => {
      if ('pane' in n) return n
      if (n.split === split) {
        found = true
        return { ...n, ratio: r }
      }
      return { ...n, a: walk(n.a), b: walk(n.b) }
    }
    const next = this.groups.map((g) => g.tabs.map(walk))
    if (!found) throw new AppError('TERM-0008', {})
    this.groups.forEach((g, i) => (g.tabs = next[i]))
    this.persist()
  }

  /**
   * 지난번에 남긴 탭과 배치로 새 셸들을 띄운다. 앱을 켜고 한 번, 열린 터미널이 없을 때만 한다.
   * 없어진 폴더는 기본 폴더로 열고, 뜨지 않는 칸은 빼고 나머지를 되살린다.
   */
  restore(size: { cols: number; rows: number }): number {
    const saved = this.loadSaved()
    const tabs = saved.tabs
    this.kept = null
    if (!tabs.length || this.sessions.size > 0) return 0
    if (this.d.restore?.() === false) {
      // 설정에서 껐다. 남긴 것은 버린다
      this.persist()
      return 0
    }
    let failed = 0
    let missing = 0
    let resumed = 0
    const build = (n: SavedNode, g: Group): TermNode | undefined => {
      if ('title' in n) {
        const dir = n.cwd ?? g.cwd
        if (dir && !this.d.exists(dir)) missing++
        try {
          const pane = this.open(size, { cwd: n.cwd, title: n.title, loose: true, group: g.id, ...(n.channel ? { channel: n.channel } : {}) }).id
          // 끌 때 claude와 대화하던 칸이면 그 대화를 잇는다(셸의 claude 함수가 앱에 연결해 띄운다)
          if (n.claude && CLAUDE_SESSION.test(n.claude)) {
            this.sessions.get(pane)!.pty.write(`claude --resume ${n.claude}\r`)
            resumed++
          }
          return { pane }
        } catch {
          // open이 term.failed로 남겼다. 이 칸은 빼고 나머지를 되살린다
          failed++
          return undefined
        }
      }
      const a = build(n.a, g)
      const b = build(n.b, g)
      return a && b ? { split: 's' + randomBytes(6).toString('hex'), dir: n.dir, ratio: Math.max(MIN_RATIO, Math.min(1 - MIN_RATIO, n.ratio)), a, b } : (a ?? b)
    }
    this.frozen = true
    try {
      let at = 0
      for (const plan of saved.groups ?? [{ title: firstGroup(), tabs: tabs.length }]) {
        const g: Group = { id: 'g' + randomBytes(6).toString('hex'), title: cleanTitle(plan.title) || firstGroup(), cwd: 'cwd' in plan ? plan.cwd : undefined, tabs: [] }
        this.groups.push(g)
        for (const tab of tabs.slice(at, at + plan.tabs)) {
          const node = build(tab, g)
          if (node) g.tabs.push(node)
        }
        at += plan.tabs
      }
    } finally {
      this.groups = this.groups.filter((g) => g.tabs.length > 0)
      this.frozen = false
    }
    // "터미널 N", "묶음 N"의 번호가 되살린 이름과 겹치지 않게 한다
    for (const s of this.sessions.values()) this.count = Math.max(this.count, Number(TERM_NO.exec(s.info.title)?.[1] ?? 0))
    for (const g of this.groups) this.groupCount = Math.max(this.groupCount, Number(GROUP_NO.exec(g.title)?.[1] ?? 0))
    this.d.log.info('term.restored', { tabs: this.layout.length, groups: this.groups.length, panes: this.sessions.size, failed, missing, resumed })
    this.persist()
    return this.sessions.size
  }

  /** 앱을 켰을 때 화면이 묻는다: 되살릴 탭의 수와, 끌 때 패널이 열려 있었는가 */
  saved(): { tabs: number; open: boolean } {
    const kept = this.loadSaved()
    return { tabs: this.kept === null ? this.layout.length : this.d.restore?.() === false ? 0 : kept.tabs.length, open: this.panelOpen }
  }

  /** 패널을 열거나 숨겼다(다시 켰을 때 그대로 둔다) */
  setPanel(open: boolean): void {
    this.loadSaved()
    if (this.panelOpen === open) return
    this.panelOpen = open
    this.persist()
  }

  /** 남긴 것을 한 번 읽는다. 모양이 틀리면 버린다 */
  private loadSaved(): SavedTerms {
    const none: SavedTerms = { v: 1, tabs: [] }
    if (this.kept !== undefined) return this.kept ?? none
    this.kept = none
    if (!this.d.saved) return this.kept
    const raw = this.d.saved.read()
    const r = savedTerms.safeParse(raw)
    const max = this.d.maxSessions ?? MAX_SESSIONS
    // 묶음들이 나눠 가진 탭의 수는 탭의 수와 같아야 한다
    const split = r.success && (!r.data.groups || r.data.groups.reduce((n, g) => n + g.tabs, 0) === r.data.tabs.length)
    if (!r.success || !split || r.data.tabs.reduce((n, t) => n + savedPanes(t), 0) > max) {
      // 손으로 고쳤거나 다른 버전이 쓴 파일. 되살리지 않고 다음에 쓸 때 덮어쓴다
      this.d.log.warn('term.layout.invalid', { code: 'TERM-0009', reason: r.success && split ? 'count' : 'shape' })
      return this.kept
    }
    this.kept = { v: 1, tabs: r.data.tabs, groups: r.data.groups }
    this.panelOpen = r.data.open === true
    return this.kept
  }

  /** 지금의 탭과 배치를 남긴다. 끝난 셸의 칸은 뺀다 */
  /** 마지막에 남긴 것(같으면 다시 쓰지 않는다) */
  private lastSaved = ''

  private persist(): void {
    if (!this.d.saved || this.frozen) return
    const node = (n: TermNode): SavedNode | undefined => {
      if ('pane' in n) {
        const s = this.sessions.get(n.pane)
        const claude = s && !s.info.exited ? this.d.claudeOf?.(s.info.id) : undefined
        return !s || s.info.exited ? undefined : { title: s.info.title, ...(s.cwd ? { cwd: s.cwd } : {}), ...(claude && CLAUDE_SESSION.test(claude) ? { claude } : {}), ...(s.channel ? { channel: s.channel } : {}) }
      }
      const a = node(n.a)
      const b = node(n.b)
      return a && b ? { dir: n.dir, ratio: n.ratio, a, b } : (a ?? b)
    }
    const live = this.groups.map((g) => ({ g, tabs: g.tabs.map(node).filter((n): n is SavedNode => n !== undefined) })).filter((x) => x.tabs.length > 0)
    const tabs = this.kept ? this.kept.tabs : live.flatMap((x) => x.tabs)
    // 묶음이 처음 그대로 하나뿐이면 적지 않는다
    const plain = live.length === 0 || (live.length === 1 && GROUP_NO.exec(live[0].g.title)?.[1] === '1' && !live[0].g.cwd)
    const groups = this.kept ? this.kept.groups : plain ? undefined : live.map((x) => ({ title: x.g.title, ...(x.g.cwd ? { cwd: x.g.cwd } : {}), tabs: x.tabs.length }))
    const data: SavedTerms = { v: 1, ...(this.panelOpen ? { open: true } : {}), tabs, ...(groups ? { groups } : {}) }
    // 바뀐 것이 없으면 쓰지 않는다(끌 때 한 번 더 남긴다)
    const text = JSON.stringify(data)
    if (text === this.lastSaved) return
    try {
      this.d.saved.write(data)
      this.lastSaved = text
    } catch (e) {
      // 남기지 못해도 터미널은 그대로 쓴다. 다음에 바뀔 때 다시 쓴다
      this.d.log.warn('term.layout.unsaved', { code: e instanceof AppError ? e.code : 'STORE-0003', cause: describeCause(e) })
    }
  }

  /** 그 터미널의 셸이 뜬 폴더(AI 지침을 고를 때). 경로라 화면에는 주지 않는다 */
  dirOf(id: string): string | undefined {
    return this.sessions.get(id)?.dir
  }

  /** 그 터미널에서 글 속의 상대 경로를 풀 폴더들: 셸이 알린 지금 폴더, 셸이 뜬 폴더 순. 경로라 화면에는 주지 않는다 */
  foldersOf(id: string): string[] {
    const s = this.sessions.get(id)
    if (!s) return []
    return [...new Set([s.here, s.dir].filter((x): x is string => !!x))]
  }

  /** 채널 AI로 연 터미널이면 그 채널 */
  channelOf(id: string): TermChannel | undefined {
    return this.sessions.get(id)?.channel
  }

  /** 묶음의 폴더(폴더를 골라 만든 묶음만) */
  groupDir(id: string): string | undefined {
    return this.groups.find((g) => g.id === id)?.cwd
  }

  /** 세션들, 탭별 배치(묶음의 순서대로), 묶음들 */
  tabs(): TermTabs {
    return { sessions: this.list(), layout: structuredClone(this.layout), groups: this.groups.map((g) => ({ id: g.id, title: g.title, folder: !!g.cwd })) }
  }

  /** 모든 묶음의 탭을 차례로 이은 것 */
  private get layout(): TermNode[] {
    return this.groups.flatMap((g) => g.tabs)
  }

  private group(id: string): Group {
    const g = this.groups.find((x) => x.id === id)
    if (!g) throw new AppError('TERM-0010', {})
    return g
  }

  /** 그 세션이 든 묶음 */
  private groupOf(id: string): Group {
    return this.group(this.get(id).info.group)
  }

  /** 모든 탭을 고친다. 탭이 없어진 묶음은 없앤다 */
  private mapTabs(fn: (n: TermNode) => TermNode | undefined): void {
    for (const g of this.groups) g.tabs = g.tabs.map(fn).filter((n): n is TermNode => n !== undefined)
    this.groups = this.groups.filter((g) => g.tabs.length > 0)
  }

  /** 사용자가 지금 보고 있는 터미널들(보이는 탭의 칸들). 보고 있는 터미널은 끝나도 알리지 않는다 */
  view(ids: string[]): void {
    this.activity.view(ids.filter((id) => this.sessions.has(id)))
  }

  resize(id: string, cols: number, rows: number): void {
    const s = this.running(id)
    if (s.info.cols === cols && s.info.rows === rows) return
    s.pty.resize(cols, rows)
    this.activity.resized(id)
    s.info.cols = cols
    s.info.rows = rows
  }

  /** 세션을 닫는다. 셸이 돌고 있으면 끝낸다. */
  close(id: string): void {
    const s = this.get(id)
    this.sessions.delete(id)
    // 칸을 빼고, 혼자 남은 쪽이 분할의 자리를 차지한다
    this.mapTabs((n) => dropPane(n, id))
    this.activity.end(id)
    clearTimeout(s.timer)
    if (!s.info.exited) {
      try {
        s.pty.kill()
      } catch {
        // 이미 끝난 프로세스. 세션은 목록에서 뺐으므로 더 할 일이 없다
      }
      this.d.onEnd?.(id)
    }
    this.d.log.info('term.closed', { term: id, count: this.sessions.size })
    this.persist()
  }

  list(): TermInfo[] {
    // 탭의 순서, 탭 안에서는 칸의 순서대로
    return this.layout.flatMap(panesOf).map((id) => this.infoOf(this.sessions.get(id)!))
  }

  has(id: string): boolean {
    return this.sessions.has(id)
  }

  titleOf(id: string): string | undefined {
    return this.sessions.get(id)?.info.title
  }

  /** 최근 출력. plain이면 색과 커서 이동 같은 제어 문자를 뺀다(AI가 읽을 때). */
  read(id: string, opts: { maxChars: number; plain: boolean }): { info: TermInfo; text: string; truncated: boolean } {
    const s = this.get(id)
    let text = s.chunks.join('')
    if (opts.plain) text = stripControl(text)
    const truncated = text.length > opts.maxChars
    return { info: this.infoOf(s), text: truncated ? text.slice(-opts.maxChars) : text, truncated }
  }

  /** 끝났다는 알림이 아직 오지 않은 셸의 수 */
  get liveCount(): number {
    return this.live.size
  }

  /**
   * 앱을 끝내기 전에 모든 셸을 끝내고, 끝났다는 알림이 다 올 때까지 기다린다.
   * 알림은 node-pty의 스레드에서 오는데, 앱이 정리되는 도중에 도착하면 프로세스가 abort로 죽는다. 그래서 다 받은 뒤에 종료한다.
   */
  async shutdown(opts: { waitMs?: number; killAfterMs?: number } = {}): Promise<{ count: number; forced: number; left: number; ms: number }> {
    const started = Date.now()
    const count = this.live.size
    // 끄기 직전의 모습(돌고 있는 claude 대화 포함)을 남기고, 끄면서 닫는 것은 남긴 배치에서 빼지 않는다(다시 켜면 되살린다)
    this.persist()
    this.frozen = true
    for (const id of [...this.sessions.keys()]) this.close(id)
    let forced = 0
    if (this.live.size > 0) {
      const idle = new Promise<void>((resolve) => this.idleWaiters.push(resolve))
      // SIGHUP을 무시하는 셸은 강제로 끝낸다
      const killTimer = setTimeout(() => {
        for (const pty of this.live) {
          forced++
          try {
            pty.kill('SIGKILL')
          } catch {
            // 그 사이 끝난 프로세스. 종료 알림이 곧 온다
          }
        }
      }, opts.killAfterMs ?? KILL_AFTER_MS)
      let waitTimer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([idle, new Promise<void>((resolve) => (waitTimer = setTimeout(resolve, opts.waitMs ?? SHUTDOWN_WAIT_MS)))])
      clearTimeout(killTimer)
      clearTimeout(waitTimer)
    }
    const result = { count, forced, left: this.live.size, ms: Date.now() - started }
    if (count > 0) this.d.log[result.left ? 'warn' : 'info']('term.shutdown', result)
    return result
  }

  private infoOf(s: Session): TermInfo {
    return { ...s.info, ...this.activity.viewOf(s.info.id) }
  }

  /** 앞에서 도는 프로그램의 이름. 셸이거나 알 수 없으면 undefined */
  private programOf(id: string): string | undefined {
    const s = this.sessions.get(id)
    if (!s || s.info.exited) return undefined
    const name = this.foreground(s)
    return !name || s.shells.has(name) ? undefined : name
  }

  /** pty의 앞에서 도는 프로세스의 이름(로그인 셸의 "-"와 ".exe"는 뗀다). 읽지 못하면 undefined */
  private foreground(s: Session): string | undefined {
    let name: string | undefined
    try {
      name = s.pty.process
    } catch (e) {
      // 한 세션에서 되풀이될 수 있어 처음 한 번만 남긴다. 상태는 프로그램 이름 없이 정한다
      if (!s.programFailed) this.d.log.warn('term.program.failed', { code: 'TERM-0007', term: s.info.id, cause: describeCause(e) })
      s.programFailed = true
      return undefined
    }
    if (!name) return undefined
    return basename(name).replace(/[\x00-\x1f\x7f]/g, '').replace(/^-/, '').replace(/\.exe$/i, '').slice(0, PROGRAM_CHARS) || undefined
  }

  private get(id: string): Session {
    const s = this.sessions.get(id)
    if (!s) throw new AppError('TERM-0004', { term: isTermId(id) ? id : undefined })
    return s
  }

  private running(id: string): Session {
    const s = this.get(id)
    if (s.info.exited) throw new AppError('TERM-0005', { term: id })
    return s
  }

  private onData(s: Session, data: string): void {
    if (!s.shellSeen) {
      // 셸 파일의 이름과 실제 프로세스의 이름이 다를 수 있다(macOS의 /bin/sh는 bash로 돈다).
      // 아직 아무것도 입력하지 않았을 때 앞에서 도는 것은 셸 자신이므로 그 이름을 적어 둔다
      s.shellSeen = true
      const own = s.typed ? undefined : this.foreground(s)
      if (own) s.shells.add(own)
    }
    this.activity.output(s.info.id, data)
    if (data.includes('\x1b]7;')) {
      const here = lastOsc7(data)
      if (here) s.here = process.platform === 'win32' ? winFolder(here) : here
    }
    s.chunks.push(data)
    s.chars += data.length
    const max = this.d.bufferChars ?? BUFFER_CHARS
    while (s.chars > max && s.chunks.length > 1) s.chars -= s.chunks.shift()!.length
    s.pending += data
    const ms = this.d.flushMs ?? 8
    if (ms === 0 || s.pending.length >= EVENT_CHARS) this.flush(s)
    else s.timer ??= setTimeout(() => this.flush(s), ms)
  }

  private flush(s: Session): void {
    clearTimeout(s.timer)
    s.timer = undefined
    const data = s.pending
    s.pending = ''
    for (let i = 0; i < data.length; i += EVENT_CHARS) this.d.bus.emit({ name: 'term.data', id: s.info.id, data: data.slice(i, i + EVENT_CHARS) })
  }

  private onExit(s: Session, e: { exitCode: number; signal?: number }): void {
    if (!this.sessions.has(s.info.id)) return // 닫으면서 끝낸 세션
    this.flush(s)
    s.info.exited = { exitCode: e.exitCode, signal: e.signal || undefined }
    this.activity.exited(s.info.id)
    this.d.onEnd?.(s.info.id)
    this.d.log.info('term.exited', { term: s.info.id, exitCode: e.exitCode, signal: e.signal || undefined, ms: Date.now() - s.info.startedAt })
    this.d.bus.emit({ name: 'term.exited', id: s.info.id, exitCode: e.exitCode, signal: e.signal || undefined })
    this.persist()
  }
}

/** 배치에 든 세션 ID들(칸의 순서대로) */
export function panesOf(n: TermNode): string[] {
  return 'pane' in n ? [n.pane] : [...panesOf(n.a), ...panesOf(n.b)]
}

function mapNode(n: TermNode, id: string, fn: (leaf: TermNode) => TermNode): TermNode {
  if ('pane' in n) return n.pane === id ? fn(n) : n
  return { ...n, a: mapNode(n.a, id, fn), b: mapNode(n.b, id, fn) }
}

function dropPane(n: TermNode, id: string): TermNode | undefined {
  if ('pane' in n) return n.pane === id ? undefined : n
  const a = dropPane(n.a, id)
  const b = dropPane(n.b, id)
  return a && b ? { ...n, a, b } : (a ?? b)
}

/** 탭 이름: 한 줄, 제어 문자 없이, TITLE_CHARS자까지 */
export function cleanTitle(title: string): string {
  return title.normalize('NFC').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TITLE_CHARS).trim()
}

/**
 * 셸이 알린 지금 폴더(OSC 7: ESC ] 7 ; file://호스트/경로 BEL). 셸 시작 파일(`mcp/link.ts`)이 프롬프트마다 보내게 한다.
 * Windows는 file://localhost/C:/... 이나 C:\... 꼴로 온다
 */
export function lastOsc7(data: string): string | undefined {
  let last: string | undefined
  for (const m of data.matchAll(/\x1b\]7;([^\x07\x1b]{1,4096})(?:\x07|\x1b\\)/g)) last = m[1]
  if (!last) return undefined
  let path = last
  const url = /^file:\/\/[^/]*(\/.*)$/.exec(last)
  if (url) {
    path = url[1]!
    try {
      path = decodeURIComponent(path)
    } catch {
      // 퍼센트 부호가 든 이름을 그대로 보낸 셸: 받은 그대로 쓴다
    }
    if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1)
  }
  if (!/^(\/|[A-Za-z]:[\\/])/.test(path)) return undefined
  return path
}

/**
 * 윈도우의 셸이 알린 폴더를 윈도우 경로로. Git Bash는 C:/a를 /c/a로 알린다.
 * 드라이브가 없는 것(Git Bash 안의 /tmp, /usr 등)은 어느 폴더인지 몰라 undefined(셸이 뜬 폴더를 쓴다)
 */
export function winFolder(path: string): string | undefined {
  const m = /^\/([A-Za-z])(\/.*)?$/.exec(path)
  const drive = m ? `${m[1]!.toUpperCase()}:${m[2] ?? '/'}` : path
  return /^[A-Za-z]:[\\/]/.test(drive) ? win32.normalize(drive) : undefined
}

// CSI(색, 커서), OSC(창 제목), 그 밖의 ESC 시퀀스
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[@-Z\\-_]|\x1b[ -/]*[0-~]/g

/** 터미널 출력에서 제어 문자를 빼고 사람이 읽는 글자만 남긴다. 한 줄 안의 되돌아가기(\r)와 지우기(\b)도 반영한다. */
export function stripControl(text: string): string {
  const lines = text.replace(ESCAPES, '').split('\n')
  return lines
    .map((line) => {
      let out = ''
      for (const part of line.split('\r')) {
        if (part === '') continue
        // \r 뒤의 글자는 줄 앞부분을 덮어쓴다
        out = part.length >= out.length ? part : part + out.slice(part.length)
      }
      let prev: string
      do {
        prev = out
        out = out.replace(/[^\x08]\x08/, '')
      } while (out !== prev)
      return out.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    })
    .join('\n')
}
