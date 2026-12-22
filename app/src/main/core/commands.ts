// 명령: 모든 동작을 한곳에 등록한다. UI, 단축키, AI(로컬 MCP 서버)가 같은 명령을 쓴다.
// 모듈은 서로를 직접 부르지 않고 명령과 이벤트를 거친다.

import { z } from 'zod'
import { AppError } from '../../shared/codes'
import type { ApprovalInfo, CommandInfo } from '../../shared/api'
import { describeCause, type Logger } from './log'

/** mobile: 사용자가 이은 폰(설정 > 모바일). 화면처럼 사용자 자신이라 화면 전용 명령도 부르지만, 폰 연결이 고른 몇 가지만 부른다(mobile/gateway.ts) */
export type CommandSource = 'ui' | 'shortcut' | 'ai' | 'internal' | 'plugin' | 'mobile'

/** 승인을 묶는 범위(예: 조작할 사이트). 사용자가 "이 작업 동안"을 고르면, 같은 작업의 같은 범위는 묻지 않는다(앱을 끄면 잊는다) */
export interface ApprovalScope {
  key: string
  /** 승인 창에 보일 이름(예: example.com) */
  label: string
}

/** 에이전트에게 JSON 대신 맨글로(그림이 있으면 함께) 줄 답 */
export class ToolText {
  constructor(
    readonly text: string,
    readonly image?: { mime: string; data: string },
  ) {}
}

export interface CommandContext {
  opId: string
  source: CommandSource
  /**
   * 쓰기 명령을 실행하기 전에 사용자의 승인을 받는다. 인자 검사가 끝난 뒤, 실행 직전에 불린다.
   * AI가 부른 쓰기 명령은 이것 없이는 실행하지 않는다.
   */
  confirm?(args: unknown, def: { id: string; title: string; module: string; origin: string; alwaysAsk?: boolean; target?: string; scope?: ApprovalScope; fields?: ApprovalInfo['fields'] }): Promise<void>
  /** AI가 부른 명령: 부른 터미널 세션 ID(작업 탭 실행이면 agent-<실행 ID>). 그 AI의 작업 폴더를 알 때 쓴다 */
  term?: string
  /** 플러그인이 부른 명령: 그 플러그인의 ID */
  plugin?: string
  /** 업무 자리(업무 탭·옆 칸·업무별 설정 등)에 놓인 플러그인 화면이 부른 명령: 그 업무의 ID(화면이 아니라 앱이 넣는다) */
  project?: string
  /** 플러그인이 부른 명령: 앱에 든 기본 제공 플러그인인가(같은 ID로 설치한 다른 플러그인이 아님) */
  builtin?: boolean
  /** 플러그인이 부른 명령: 허락한 권한으로 부를 수 있는가. 없으면 플러그인은 아무 명령도 부르지 못한다 */
  permit?(def: { id: string; module: string; readOnly: boolean; uiOnly?: boolean; origin?: string; allowPlugin?: string }): boolean
}

/**
 * 명령 ID의 모양: 점으로 나눈 마디, 마디는 영문자와 숫자만. 밑줄과 하이픈은 쓰지 않는다.
 * MCP 도구 이름은 점을 밑줄로 바꾼 것이라(note.search → note_search), 이 규칙이 있어야 이름이 겹치지 않고 되돌릴 수 있다.
 * 플러그인과 외부 MCP의 명령도 같은 규칙을 따른다(예: plugin.issues.create, mcp.jira.search).
 */
const COMMAND_ID = /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)+$/
/** MCP 도구 이름의 길이 한도 */
const COMMAND_ID_MAX = 64

export interface CommandDef<S extends z.ZodType = z.ZodType, R = unknown> {
  /** 모듈.동작 형식. 예: note.search */
  id: string
  /**
   * 이 명령을 제공하는 쪽. 없으면 앱 자체(app). 5단계에서 플러그인은 plugin:<ID>, 외부 MCP 서버는 mcp:<이름>을 넣는다.
   * 승인 창에 보여 주고, 앱 밖에서 온 명령의 결과를 구분하는 데 쓴다.
   */
  origin?: string
  title: string
  module: string
  /** 읽기만 하는 명령. AI에게는 읽기는 넓게, 쓰기는 사용자 확인 후 허용한다. */
  readOnly: boolean
  /** 인자 없이 실행할 수 있어 명령 팔레트에 보이는가 */
  palette?: boolean
  /** 화면에서만 부를 수 있는가. 비밀 값이 오가는 명령은 AI와 다른 경로에 열지 않는다 */
  uiOnly?: boolean
  /** AI에게는 열지 않는다(도구 목록에 없고, AI가 부르면 CORE-0011). 화면과 권한을 받은 플러그인은 부른다. 예: work.read(AI는 작업 폴더를 직접 읽는다) */
  noAi?: boolean
  /**
   * 이 ID의 기본 제공 플러그인은 권한 목록과 화면 전용에 상관없이 부를 수 있다(그 플러그인이 이 기능의 화면이다).
   * 예: DB 플러그인(db)의 데이터 소스 저장. 같은 ID로 설치한 다른 플러그인은 안 된다(ctx.builtin)
   */
  allowPlugin?: string
  /** AI가 부를 때마다 승인 창을 띄운다('항상 허용'으로 기억하지 않는다). AI 자신의 지침·설정을 바꾸는 명령 */
  alwaysAsk?: boolean
  /** 승인을 받기 전에 하는 확인. 실행하지 못할 요청이면 AppError를 던진다(승인 창을 띄우지 않는다) */
  check?(args: z.infer<S>, ctx: CommandContext): void
  /** 승인 창에 ID 대신 보일 대상의 이름(예: 업무 이름). 화면에만 가고 로그에는 남기지 않는다 */
  target?(args: z.infer<S>, ctx: CommandContext): string | undefined
  /** 승인을 묶는 범위. 있으면 '항상 허용' 대신 "이 작업 동안 허용"을 고를 수 있다 */
  scope?(args: z.infer<S>, ctx: CommandContext): ApprovalScope
  /** 승인 창에 인자 대신 보일 것(번호를 이름으로 바꾸는 등) */
  fields?(args: z.infer<S>, ctx: CommandContext): ApprovalInfo['fields']
  /** 아주 자주 불리는 명령(터미널 입력). 성공은 debug 수준으로만 기록한다 */
  quiet?: boolean
  /**
   * 플러그인이 읽기만 한다고 밝혔지만 쓰기·바깥 요청 권한이 있어 앱이 쓰기로 다루는 명령(readOnly는 거짓).
   * 승인과 AI 기록은 쓰기와 같고, AI가 바꾼 것(되돌리기 목록)에는 넣지 않는다
   */
  saysReadOnly?: boolean
  /** AI에게 도구로 보일 때의 설명. 없으면 title만 보인다 */
  help?: string
  /** 도구의 인자 정의(JSON Schema)를 직접 준다. 외부 MCP의 도구처럼 zod 스키마가 없는 명령. 없으면 args에서 만든다 */
  inputSchema?: Record<string, unknown>
  args: S
  run(args: z.infer<S>, ctx: CommandContext): R | Promise<R>
}

/** 승인 창에 보일 대상. 이름을 만들다 난 오류(없는 ID 등)는 명령 자체가 알리므로 여기서는 넘긴다 */
function targetOf(def: CommandDef, args: unknown, ctx: CommandContext): { target?: string } {
  try {
    const t = def.target?.(args, ctx)
    return t ? { target: t.slice(0, 200) } : {}
  } catch {
    return {}
  }
}

export class CommandRegistry {
  private readonly defs = new Map<string, CommandDef>()
  private readonly watchers = new Set<() => void>()

  constructor(private readonly logger: Logger) {}

  /** 명령 ID로 쓸 수 있는 모양인가 */
  static validId(id: string): boolean {
    return COMMAND_ID.test(id) && id.length <= COMMAND_ID_MAX
  }

  register<S extends z.ZodType, R>(def: CommandDef<S, R>): void {
    if (!CommandRegistry.validId(def.id)) throw new Error(`명령 ID 형식 오류: ${def.id}`) // i18n-ok 개발자용(등록 시점 오류)
    if (this.defs.has(def.id)) throw new Error(`명령 ID 중복: ${def.id}`) // i18n-ok 개발자용(등록 시점 오류)
    this.defs.set(def.id, def as unknown as CommandDef)
    this.changed()
  }

  /** 명령을 뺀다(외부 MCP 연결이 끊기거나 도구가 없어졌을 때). 없던 명령이면 아무 일도 하지 않는다 */
  unregister(id: string): void {
    if (this.defs.delete(id)) this.changed()
  }

  has(id: string): boolean {
    return this.defs.has(id)
  }

  /** 명령이 더해지거나 빠질 때 알린다(AI에게 도구 목록이 바뀌었다고 알리는 데 쓴다) */
  watch(fn: () => void): () => void {
    this.watchers.add(fn)
    return () => this.watchers.delete(fn)
  }

  private changed(): void {
    for (const fn of this.watchers) fn()
  }

  list(): CommandInfo[] {
    return [...this.defs.values()].map((d) => ({
      id: d.id,
      title: d.title,
      module: d.module,
      readOnly: d.readOnly,
      palette: d.palette ?? false,
      uiOnly: d.uiOnly ?? false,
      origin: d.origin ?? 'app',
    }))
  }

  /** 인자 스키마를 JSON Schema로. MCP 도구 정의에 그대로 쓴다. 기본값이 있는 인자는 넣지 않아도 된다(io: input). */
  schemaOf(id: string): Record<string, unknown> | undefined {
    const d = this.defs.get(id)
    if (!d) return undefined
    return d.inputSchema ? structuredClone(d.inputSchema) : (z.toJSONSchema(d.args, { io: 'input' }) as Record<string, unknown>)
  }

  /** AI에게 여는 명령(화면 전용이 아닌 것)과 그 설명 */
  /** 화면 밖(AI·플러그인)에서 부를 수 있는 명령. AI에게 열지 않은 것(noAi)도 들어간다(플러그인 명령 부록) */
  outsideTools(): { id: string; title: string; help?: string; readOnly: boolean; module: string; origin: string; alwaysAsk?: boolean; allowPlugin?: string; noAi?: boolean; saysReadOnly?: boolean }[] {
    return [...this.defs.values()]
      .filter((d) => !d.uiOnly)
      .map((d) => ({ id: d.id, title: d.title, help: d.help, readOnly: d.readOnly, module: d.module, origin: d.origin ?? 'app', ...(d.alwaysAsk ? { alwaysAsk: true } : {}), ...(d.allowPlugin ? { allowPlugin: d.allowPlugin } : {}), ...(d.noAi ? { noAi: true } : {}), ...(d.saysReadOnly ? { saysReadOnly: true } : {}) }))
  }

  aiTools(): { id: string; title: string; help?: string; readOnly: boolean; module: string; origin: string; alwaysAsk?: boolean; allowPlugin?: string; saysReadOnly?: boolean }[] {
    return this.outsideTools()
      .filter((d) => !d.noAi)
      .map(({ noAi: _n, ...rest }) => rest)
  }

  async execute(id: string, rawArgs: unknown, ctx: CommandContext): Promise<unknown> {
    const started = performance.now()
    const def = this.defs.get(id)
    const log = this.logger.module(def?.module ?? 'core')
    try {
      // 밖에서 온 명령 ID는 길이를 제한해 별도 필드에 넣는다
      if (!def) throw new AppError('CORE-0001', { peerText: String(id).slice(0, 80) })
      // 이 기능의 화면인 기본 제공 플러그인
      const own = ctx.source === 'plugin' && ctx.builtin === true && !!def.allowPlugin && def.allowPlugin === ctx.plugin
      if (def.uiOnly && ctx.source !== 'ui' && ctx.source !== 'mobile' && !own) throw new AppError('CORE-0011', { command: id })
      if (def.noAi && ctx.source === 'ai') throw new AppError('CORE-0011', { command: id, reason: 'noAi' })
      // 플러그인은 설치할 때 허락한 권한 안의 명령만 부른다
      if (ctx.source === 'plugin' && !own && !ctx.permit?.(def)) throw new AppError('PLUGIN-0006', { command: id, plugin: ctx.plugin })
      const parsed = def.args.safeParse(rawArgs ?? {})
      if (!parsed.success) {
        throw new AppError('CORE-0002', {
          command: id,
          // 값이 아니라 위치와 종류만 남긴다
          issues: parsed.error.issues.slice(0, 5).map((i) => ({ path: i.path.join('.'), kind: i.code })),
        })
      }
      // 사용자에게 묻기 전에 걸러야 하는 것(허용해도 실행하지 못할 요청으로 승인 창을 띄우지 않는다)
      def.check?.(parsed.data, ctx)
      // AI의 쓰기, 그리고 플러그인이 부르는 "매번 묻는" 명령(예: 체크한 프로시저 실행)은 사용자에게 묻는다
      // 플러그인이 다른 플러그인의 쓰기 도구를 부르면 AI처럼 매번 묻는다(자기 코드의 명령은 묻지 않는다)
      const foreign = ctx.source === 'plugin' && !own && (!!def.allowPlugin || (!!def.origin && def.origin !== 'app' && def.origin !== `plugin:${ctx.plugin}`))
      if (!def.readOnly && (ctx.source === 'ai' || (ctx.source === 'plugin' && !own && (def.alwaysAsk || foreign)))) {
        // 승인 경로가 없는 AI의 쓰기 명령은 실행하지 않는다
        if (!ctx.confirm) throw new AppError('CORE-0013', { command: id })
        await ctx.confirm(parsed.data, { id: def.id, title: def.title, module: def.module, origin: def.origin ?? 'app', ...(def.alwaysAsk ? { alwaysAsk: true } : {}), ...targetOf(def, parsed.data, ctx), ...(def.scope ? { scope: def.scope(parsed.data, ctx) } : {}), ...(def.fields ? { fields: def.fields(parsed.data, ctx) } : {}) })
      }
      const value = await def.run(parsed.data, ctx)
      log.write(def.quiet ? 'debug' : 'info', 'command.finished', { command: id, opId: ctx.opId, source: ctx.source, ms: elapsed(started) })
      return value
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('CORE-0003', { command: id }, e)
      log.write(err.code === 'CORE-0003' ? 'error' : 'warn', 'command.failed', {
        code: err.code,
        command: def ? id : undefined,
        opId: ctx.opId,
        source: ctx.source,
        ms: elapsed(started),
        ...err.context,
        cause: err.cause === undefined ? undefined : describeCause(err.cause),
      })
      throw err
    }
  }
}

const elapsed = (t: number) => Math.round((performance.now() - t) * 100) / 100
