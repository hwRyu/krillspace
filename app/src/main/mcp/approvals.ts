// 승인 단계: AI가 요청한 쓰기 명령은 사용자가 앱에서 허용해야 실행한다.
// 요청을 이벤트로 화면에 알리고 답을 기다린다. 답이 없으면 거부로 끝낸다.
// 로그에는 명령 ID와 결과만 남긴다. 인자의 값(노트 본문 등)은 남기지 않는다.

import { randomBytes } from 'node:crypto'
import type { ApprovalInfo, ApprovalResult } from '../../shared/api'
import { AppError } from '../../shared/codes'
import { t } from '../../shared/i18n'
import type { EventBus } from '../core/bus'
import type { ApprovalScope } from '../core/commands'
import type { ModuleLogger } from '../core/log'
import { LEGACY_PROJECT, type AllowList } from './allow'

export interface ApprovalDeps {
  bus: EventBus
  log: ModuleLogger
  /** 승인을 물을 앱 창이 있는가 */
  hasWindow(): boolean
  /** 창을 앞으로 가져온다(사용자가 터미널에 눈을 두고 있을 수 있다) */
  attention?(): void
  timeoutMs?: number
  max?: number
  /** '항상 허용' 목록. 없으면 매번 묻는다 */
  allow?: AllowList
  /** 그 터미널(또는 작업 탭 실행)의 에이전트가 일하는 업무. '항상 허용'은 업무마다 따로다. 없으면 기본 업무 */
  projectOf?(term?: string): { id: string; name: string }
  /** 그 요청이 든 작업(작업 탭이면 대화, 터미널이면 그 터미널). "이 작업 동안 허용"이 통하는 범위 */
  sessionOf?(term?: string): string
}

export interface ApprovalAsk {
  command: string
  /** 승인 창에 보일 제목(지금 언어) */
  title: string
  /** 명령의 제목 그대로(영어). '항상 허용' 목록에 적어, 설정 창이 그때의 언어로 바꿔 보인다 */
  rawTitle?: string
  origin: string
  term?: string
  opId: string
  fields: ApprovalInfo['fields']
  /** 부를 때마다 묻는 명령: '항상 허용' 목록을 보지 않고, 기억하게 하지도 않는다 */
  alwaysAsk?: boolean
  /** 승인을 묶는 범위(조작할 사이트). 있으면 '항상 허용' 대신 "이 작업 동안 허용"을 고를 수 있다 */
  scope?: ApprovalScope
  /** 물은 쪽이 포기하면(연결을 끊음, 요청을 취소함) 울린다: 창에서 거두고, 늦은 답으로 실행되지 않게 한다 */
  signal?: AbortSignal
}

interface Pending {
  /** 이 작업 동안 허용할 때 적을 것(작업과 범위) */
  session?: string
  info: ApprovalInfo
  opId: string
  /** 명령 제목(영어). '항상 허용'에 적는다 */
  title: string
  /** 요청한 업무의 ID */
  project: string
  alwaysAsk?: boolean
  finish(result: ApprovalResult, auto?: boolean): void
}

export const APPROVAL_TIMEOUT_MS = 120_000
export const MAX_PENDING = 5
/** 승인 창에 보여 주는 값 하나의 길이 */
const FIELD_CHARS = 600

export class Approvals {
  private readonly pending = new Map<string, Pending>()

  /** 이 작업 동안 허용한 것(작업 + 범위). 메모리에만 둔다 */
  private readonly sessions = new Set<string>()

  constructor(private readonly d: ApprovalDeps) {}

  /** 이 작업 동안의 허용을 거둔다(예: 앱 브라우저에서 멈춤을 누름). prefix는 범위의 앞부분 */
  forget(prefix: string): void {
    for (const s of this.sessions) if (s.split('\n')[1]!.startsWith(prefix)) this.sessions.delete(s)
  }

  /** 사용자가 허용하면 끝나고(asked: 창에서 허용, always: 항상 허용 목록), 거부하거나 답이 없으면 오류를 던진다. */
  request(ask: ApprovalAsk): Promise<'asked' | 'always'> {
    const base = { command: ask.command, opId: ask.opId, term: ask.term }
    if (ask.signal?.aborted) return Promise.reject(new AppError('MCP-0019', { command: ask.command }))
    const project = this.d.projectOf?.(ask.term) ?? { id: LEGACY_PROJECT, name: '' }
    if (!ask.alwaysAsk && !ask.scope && this.d.allow?.has(ask.command, ask.origin, project.id)) {
      // 사용자가 이 업무의 승인 창에서 '항상 허용'을 고른 것. 창을 띄우지 않고 실행한다
      this.d.log.info('ai.approval.auto', base)
      return Promise.resolve('always')
    }
    const session = ask.scope && !ask.alwaysAsk ? `${this.d.sessionOf?.(ask.term) ?? ask.term ?? ''}\n${ask.scope.key}` : undefined
    if (session && this.sessions.has(session)) {
      this.d.log.info('ai.approval.auto', { ...base, scope: 'session' })
      return Promise.resolve('always')
    }
    if (!this.d.hasWindow()) return Promise.reject(this.refuse('MCP-0011', base))
    if (this.pending.size >= (this.d.max ?? MAX_PENDING)) return Promise.reject(this.refuse('MCP-0012', { ...base, count: this.pending.size }))

    const id = 'a' + randomBytes(6).toString('hex')
    const info: ApprovalInfo = { id, command: ask.command, title: ask.title, origin: ask.origin, term: ask.term, fields: ask.fields, askedAt: Date.now(), canRemember: !ask.alwaysAsk && !ask.scope && (this.d.allow?.available() ?? false), ...(project.name ? { project } : {}), ...(session ? { scope: ask.scope!.label } : {}) }
    return new Promise<'asked' | 'always'>((resolve, reject) => {
      const timer = setTimeout(() => this.pending.get(id)?.finish('timeout'), this.d.timeoutMs ?? APPROVAL_TIMEOUT_MS)
      const gone = () => this.pending.get(id)?.finish('canceled')
      const finish = (result: ApprovalResult, auto?: boolean) => {
        clearTimeout(timer)
        ask.signal?.removeEventListener('abort', gone)
        this.pending.delete(id)
        const fields = { ...base, approval: id, result, ms: Date.now() - info.askedAt, ...(auto ? { auto } : {}) }
        this.d.bus.emit({ name: 'ai.approvalClosed', id, result })
        if (result === 'allowed') {
          this.d.log.info('ai.approval.closed', fields)
          resolve(auto ? 'always' : 'asked')
        } else {
          const code = result === 'denied' ? 'MCP-0009' : result === 'canceled' ? 'MCP-0019' : 'MCP-0010'
          this.d.log.warn('ai.approval.closed', { code, ...fields })
          reject(new AppError(code, { command: ask.command }))
        }
      }
      this.pending.set(id, { info, opId: ask.opId, title: ask.rawTitle ?? ask.title, project: project.id, ...(ask.alwaysAsk ? { alwaysAsk: true } : {}), ...(session ? { session } : {}), finish })
      ask.signal?.addEventListener('abort', gone, { once: true })
      this.d.log.info('ai.approval.asked', { ...base, approval: id, count: this.pending.size })
      this.d.bus.emit({ name: 'ai.approval', request: info })
      this.d.attention?.()
    })
  }

  /** 화면에서 온 답. always면 이 (업무, 명령, 제공하는 쪽)을 기억해, 같은 업무에서 기다리는 같은 요청도 함께 허용한다 */
  answer(id: string, allow: boolean, always = false, opId?: string, forSession = false): void {
    const p = this.pending.get(id)
    if (!p) throw new AppError('MCP-0013', { approval: /^a[0-9a-f]{12}$/.test(id) ? id : undefined })
    if (allow && forSession && p.session) {
      this.sessions.add(p.session)
      for (const q of [...this.pending.values()]) if (q !== p && q.session === p.session) q.finish('allowed', true)
    }
    // 부를 때마다 묻는 명령과 범위가 있는 명령은 기억하지 않는다(이번만 허용)
    if (allow && always && !p.alwaysAsk && !p.session) {
      if (!this.d.allow) throw new AppError('MCP-0017', { command: p.info.command })
      // 저장하지 못하면(MCP-0017) 요청은 그대로 두고 오류를 돌려준다. 사용자가 이번만 허용을 고를 수 있다
      this.d.allow.add(p.info.command, p.info.origin, p.title, p.project, opId)
      for (const q of [...this.pending.values()]) if (q !== p && q.project === p.project && q.info.command === p.info.command && q.info.origin === p.info.origin) q.finish('allowed', true)
    }
    p.finish(allow ? 'allowed' : 'denied')
  }

  /** 답을 기다리는 요청(화면을 다시 띄웠을 때 다시 보여 준다) */
  list(): ApprovalInfo[] {
    return [...this.pending.values()].map((p) => p.info)
  }

  /** 앱을 끝낼 때 기다리는 요청을 모두 거부로 끝낸다. */
  dispose(): void {
    for (const p of [...this.pending.values()]) p.finish('denied')
  }

  private refuse(code: 'MCP-0011' | 'MCP-0012', fields: Record<string, unknown>): AppError {
    this.d.log.warn('ai.approval.closed', { code, result: 'refused', ...fields })
    return new AppError(code, { command: fields['command'] })
  }
}

/** 인자를 사용자가 읽을 수 있는 줄로 바꾼다. 긴 값은 앞부분만 보이고 남은 글자 수를 적는다. */
export function describeArgs(args: unknown, target?: string): ApprovalInfo['fields'] {
  const fields: ApprovalInfo['fields'] = []
  if (target) fields.push({ label: t('Target'), value: target })
  if (args === null || typeof args !== 'object') return fields
  for (const [key, raw] of Object.entries(args as Record<string, unknown>)) {
    if (raw === undefined) continue
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw)
    const more = text.length - FIELD_CHARS
    fields.push(more > 0 ? { label: key, value: text.slice(0, FIELD_CHARS), more } : { label: key, value: text })
  }
  return fields
}
