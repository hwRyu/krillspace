// AI 요청의 '항상 허용' 목록. 사용자가 승인 창에서 고른 (업무, 명령, 제공하는 쪽)은 다음부터 묻지 않고 실행한다.
// 허용은 고른 그 업무에서만 통한다: 업무마다 쓸 기능과 폴더가 다르므로, 한 업무에서 한 허용이 다른 업무로 번지지 않게 한다.
// 업무를 적지 않은 예전 판의 항목은 기본 업무의 것으로 읽는다(모든 업무에 통하던 것을 좁히는 쪽).
//
// 목록은 앱 데이터 폴더의 ai-allow.json에 OS 키 저장소(safeStorage)로 잠가 둔다. 터미널의 AI는 이 기기의 파일을 쓸 수 있으므로,
// 평문으로 두면 AI가 파일을 고쳐 스스로 허용을 늘릴 수 있다. 잠가 두면 고친 파일은 풀리지 않아 목록을 비운다(MCP-0016).
// 더하기는 승인 창의 답(ai.answer, 화면 전용)으로만, 빼기는 설정 창(ai.forget, 화면 전용)으로만 한다.
// 로그에는 명령 ID와 수만 남긴다(제공하는 쪽 origin에는 사용자가 지은 MCP 서버 이름이 들 수 있다).

import { z } from 'zod'
import type { AllowedAction } from '../../shared/api'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import type { JsonFile } from '../core/store'

export interface AllowFile {
  v: 1
  /** 잠근 목록(base64). 없으면 빈 목록 */
  sealed?: string
}

export interface Secrets {
  available(): boolean
  encrypt(text: string): string
  decrypt(b64: string): string
}

/** 업무를 적지 않은 예전 항목을 둘 업무(기본 업무의 ID) */
export const LEGACY_PROJECT = 'default'

/** 목록의 크기 한도 */
export const MAX_ALLOWED = 200

const listShape = z
  .array(z.object({ command: z.string().min(1).max(200), origin: z.string().min(1).max(200), title: z.string().max(200), at: z.number().int().min(0), project: z.string().min(1).max(64).optional() }).strict())
  .max(MAX_ALLOWED)

const keyOf = (command: string, origin: string, project: string) => `${project}\n${origin}\n${command}`

export class AllowList {
  private readonly rules = new Map<string, AllowedAction>()

  constructor(
    private readonly d: { file: JsonFile<AllowFile>; secrets: Secrets; log: ModuleLogger; now?: () => number },
  ) {
    this.load()
  }

  /** 이 기기에서 목록을 저장할 수 있는가(승인 창이 '항상 허용'을 보일지) */
  available(): boolean {
    return this.d.secrets.available()
  }

  has(command: string, origin: string, project: string): boolean {
    return this.rules.has(keyOf(command, origin, project))
  }

  list(): AllowedAction[] {
    return [...this.rules.values()].sort((a, b) => b.at - a.at)
  }

  add(command: string, origin: string, title: string, project: string, opId?: string): void {
    if (!this.available()) throw new AppError('MCP-0017', { command })
    if (this.has(command, origin, project)) return
    if (this.rules.size >= MAX_ALLOWED) {
      // 가장 오래된 것을 뺀다(허용을 줄이는 쪽이라 안전하다)
      const oldest = this.list().at(-1)!
      this.rules.delete(keyOf(oldest.command, oldest.origin, oldest.project))
    }
    this.rules.set(keyOf(command, origin, project), { command, origin, project, title: title.slice(0, 200), at: (this.d.now ?? Date.now)() })
    this.save()
    this.d.log.info('ai.allow.saved', { command, project, count: this.rules.size, opId })
  }

  remove(command: string, origin: string, project: string, opId?: string): boolean {
    if (!this.rules.delete(keyOf(command, origin, project))) return false
    this.save()
    this.d.log.info('ai.allow.removed', { command, project, count: this.rules.size, opId })
    return true
  }

  /** 없어진 업무의 허용을 지운다. 지운 수 */
  prune(alive: ReadonlySet<string>): number {
    const gone = [...this.rules].filter(([, r]) => !alive.has(r.project))
    if (!gone.length) return 0
    for (const [k] of gone) this.rules.delete(k)
    this.save()
    this.d.log.info('ai.allow.removed', { pruned: gone.length, count: this.rules.size })
    return gone.length
  }

  private load(): void {
    const f = this.d.file.read()
    if (!f.sealed) return
    let raw: unknown
    try {
      raw = JSON.parse(this.d.secrets.decrypt(f.sealed))
    } catch (e) {
      this.invalid('decrypt', e)
      return
    }
    const parsed = listShape.safeParse(raw)
    if (!parsed.success) {
      this.invalid('shape')
      return
    }
    for (const r of parsed.data) {
      const project = r.project ?? LEGACY_PROJECT
      this.rules.set(keyOf(r.command, r.origin, project), { ...r, project })
    }
  }

  /** 풀리지 않거나 모양이 틀린 목록은 버리고 빈 목록으로 다시 쓴다 */
  private invalid(reason: 'decrypt' | 'shape', cause?: unknown): void {
    this.d.log.warn('ai.allow.invalid', { code: 'MCP-0016', reason, cause: cause === undefined ? undefined : describeCause(cause) })
    this.d.file.write({ v: 1 })
  }

  private save(): void {
    const list = [...this.rules.values()]
    this.d.file.write(list.length ? { v: 1, sealed: this.d.secrets.encrypt(JSON.stringify(list)) } : { v: 1 })
  }
}
