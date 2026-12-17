// AI 기록: 터미널의 AI와 작업 탭이 한 쓰기(승인을 거친 명령)와 작업 탭 실행을 시간 순으로 모은다.
// 앱 데이터 폴더의 ai-history.json에 OS 키 저장소로 잠가 둔다(AI가 파일을 고쳐 기록을 지우지 못하게. 고친 파일은 비운다: AGENT-0012).
// 읽기 명령은 남기지 않는다(너무 많고, 바뀐 것이 없다). 인자와 결과의 내용은 남기지 않고 명령 ID·제목·링크·결과 코드만 둔다.
// 잠글 수 없는 기기에서는 이번 실행 동안 메모리에만 둔다.

import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { AiHistoryItem } from '../../shared/api'
import { describeCause, type ModuleLogger } from '../core/log'
import type { JsonFile } from '../core/store'
import type { Secrets } from '../mcp/allow'
import type { AiConfigFile } from './config'

export const MAX_HISTORY = 500
/** 잇달아 쓰는 것을 모아 한 번에 저장한다 */
const SAVE_DELAY_MS = 1000

const itemShape = z
  .object({
    id: z.string().regex(/^[0-9a-f]{12}$/),
    at: z.number().int().min(0),
    via: z.enum(['term', 'run']),
    command: z.string().min(1).max(200),
    title: z.string().max(200),
    approval: z.enum(['asked', 'always', 'denied', 'none']),
    ok: z.boolean(),
    code: z.string().max(20).optional(),
    link: z.string().max(500).optional(),
    run: z.string().max(20).optional(),
    change: z.string().max(20).optional(),
  })
  .strict()

export class AiHistory {
  private items: AiHistoryItem[] = []
  private timer?: NodeJS.Timeout

  constructor(private readonly d: { file: JsonFile<AiConfigFile>; secrets: Secrets; log: ModuleLogger; now?: () => number; changed(): void }) {
    this.load()
  }

  /** 새 것이 앞 */
  list(): AiHistoryItem[] {
    return [...this.items].reverse()
  }

  add(item: Omit<AiHistoryItem, 'id' | 'at'>): void {
    this.items.push({ ...item, title: item.title.slice(0, 200), id: randomBytes(6).toString('hex'), at: (this.d.now ?? Date.now)() })
    if (this.items.length > MAX_HISTORY) this.items.splice(0, this.items.length - MAX_HISTORY)
    this.schedule()
    this.d.changed()
  }

  clear(opId?: string): void {
    this.items = []
    this.flush()
    this.d.log.info('ai.history.cleared', { opId })
    this.d.changed()
  }

  /** 앱을 끌 때 남은 것을 쓴다 */
  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.d.secrets.available()) return
    this.d.file.write(this.items.length ? { v: 1, sealed: this.d.secrets.encrypt(JSON.stringify(this.items)) } : { v: 1 })
  }

  private schedule(): void {
    if (this.timer) return
    this.timer = setTimeout(() => this.flush(), SAVE_DELAY_MS)
    this.timer.unref?.()
  }

  private load(): void {
    const f = this.d.file.read()
    if (!f.sealed) return
    let raw: unknown
    try {
      raw = JSON.parse(this.d.secrets.decrypt(f.sealed))
    } catch (e) {
      return this.invalid('decrypt', e)
    }
    const parsed = z.array(itemShape).max(MAX_HISTORY).safeParse(raw)
    if (!parsed.success) return this.invalid('shape')
    this.items = parsed.data
  }

  private invalid(reason: 'decrypt' | 'shape', cause?: unknown): void {
    this.d.log.warn('ai.history.invalid', { code: 'AGENT-0012', reason, cause: cause === undefined ? undefined : describeCause(cause) })
    this.d.file.write({ v: 1 })
  }
}
