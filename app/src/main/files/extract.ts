// 문서(Word, Excel, PowerPoint, HWP, PDF)의 글 뽑기. AI의 file.text가 쓴다.
//
// 문서를 해석하는 라이브러리는 메인 프로세스에 들이지 않는다(AGENTS.md). 그래서 글은 문서 뷰어와 같은 격리를 받은
// 숨은 창(src/viewer/extract.ts)이 뽑고, 여기서는 일을 맡기고 받은 것을 확인한다:
// - 한 번에 한 문서씩(창 하나에 메모리를 크게 쓴다), 정한 시간 안에 답이 없으면 창을 닫고 실패로 끝낸다
// - 받은 글은 모양과 길이를 다시 본다(창이 잘못 동작해도 믿지 않는다)
// - 같은 파일(크기와 고친 시각이 같은 것)은 최근 몇 개를 메모리에 두고 다시 쓴다
// 로그에는 파일 ID, 확장자, 글자 수, 걸린 시간, 단계만 남긴다. 글은 남기지 않는다.

import { z } from 'zod'
import type { TextKind, ViewerStage } from '../../shared/api'
import { AppError } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'

/** 숨은 창이 돌려주는 것의 한도. 뷰어 쪽(src/viewer/doctext.ts의 MAX_EXTRACT_CHARS)과 같다 */
export const MAX_EXTRACT_CHARS = 5_000_000
export const EXTRACT_TIMEOUT_MS = 30_000
const CACHE = 4

const replyShape = z.union([
  z.object({ ok: z.literal(true), text: z.string().max(MAX_EXTRACT_CHARS), parts: z.number().int().min(0).max(1_000_000).optional(), cut: z.boolean().optional() }).strict(),
  z.object({ ok: z.literal(false), stage: z.enum(['load', 'fetch', 'engine', 'parse']) }).strict(),
])
export type ExtractReply = z.infer<typeof replyShape>

/** 창이 보낸 답(아직 확인하지 않은 것), 또는 창이 답하지 못한 까닭. reason은 Electron이 준 값이다 */
export type RunResult = { reply: unknown } | { failed: 'timeout' } | { failed: 'load' } | { failed: 'crash'; reason: string }

/** 숨은 창 하나를 띄워 글을 뽑는다. 시험에서는 가짜로 바꾼다 */
export interface ExtractRunner {
  run(kind: TextKind, src: string, timeoutMs: number): Promise<RunResult>
}

export interface DocText {
  text: string
  parts?: number
  cut: boolean
}

export interface ExtractDeps {
  runner: ExtractRunner
  /** 이 파일 하나를 가리키는 미리보기 주소(토큰)를 만든다 */
  grant(path: string, name: string): string | undefined
  log: ModuleLogger
  timeoutMs?: number
}

export class DocExtractor {
  private chain: Promise<unknown> = Promise.resolve()
  private readonly cache = new Map<string, DocText>()

  constructor(private readonly d: ExtractDeps) {}

  /** 문서 하나의 글. key는 파일이 바뀌었는지 가리는 값(ID, 크기, 고친 시각) */
  extract(file: { id: string; path: string; name: string; ext: string; kind: TextKind; key: string }): Promise<DocText> {
    const hit = this.cache.get(file.key)
    if (hit) {
      // 최근에 쓴 것을 뒤로 옮긴다
      this.cache.delete(file.key)
      this.cache.set(file.key, hit)
      return Promise.resolve(hit)
    }
    const job = this.chain.then(() => this.once(file))
    this.chain = job.catch(() => undefined) // 앞 일이 실패해도 다음 일은 한다. 실패는 once가 기록하고 던진다
    return job
  }

  private async once(file: { id: string; path: string; name: string; ext: string; kind: TextKind; key: string }): Promise<DocText> {
    const started = Date.now()
    const base = { file: file.id, ext: file.ext }
    const fail = (code: 'PREVIEW-0009' | 'PREVIEW-0010', extra: Record<string, unknown>): never => {
      this.d.log.warn('file.extract.failed', { code, ...base, ...extra, ms: Date.now() - started })
      throw new AppError(code, { file: file.id, ...extra })
    }
    const src = this.d.grant(file.path, file.name)
    if (!src) fail('PREVIEW-0009', { stage: 'load' })
    const timeoutMs = this.d.timeoutMs ?? EXTRACT_TIMEOUT_MS
    const r = await this.d.runner.run(file.kind, src!, timeoutMs)
    if (!('reply' in r)) {
      if (r.failed === 'timeout') fail('PREVIEW-0010', { timeoutMs })
      fail('PREVIEW-0009', r.failed === 'crash' ? { stage: 'crash', reason: r.reason } : { stage: 'load' })
    }
    const parsed = replyShape.safeParse((r as { reply: unknown }).reply)
    if (!parsed.success) fail('PREVIEW-0009', { stage: 'reply' })
    const reply = parsed.data!
    if (!reply.ok) fail('PREVIEW-0009', { stage: reply.stage satisfies ViewerStage })
    const ok = reply as Extract<ExtractReply, { ok: true }>
    const out: DocText = { text: ok.text, parts: ok.parts, cut: ok.cut === true }
    this.d.log.info('file.extracted', { ...base, chars: out.text.length, parts: out.parts, cut: out.cut, ms: Date.now() - started })
    this.cache.set(file.key, out)
    while (this.cache.size > CACHE) this.cache.delete(this.cache.keys().next().value!)
    return out
  }
}
