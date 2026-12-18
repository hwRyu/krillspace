// 맡길 때 붙이는 파일: 작업 탭의 맡기는 칸에 끌어 놓거나 붙여 넣거나 고른 파일을 앱 데이터 폴더의 agent-attach에 복사해 둔다.
// - 첨부 하나에 폴더 하나(agent-attach/<ID>/<파일 이름>). 실행할 때 그 폴더들을 에이전트에게 읽을 수 있는 폴더로 주고(--add-dir)
//   맡길 글 끝에 경로를 적는다. 에이전트는 자신의 읽기 도구로 그 파일(그림 포함)을 읽는다.
// - 보내지 않고 뺀 것은 바로 지우고, 보낸 것은 KEEP_DAYS일 뒤 앱을 켤 때 지운다(이어 받는 대화는 이미 읽은 내용을 기억한다).
// - 로그에는 수와 크기만 남긴다(이름, 경로, 내용은 남기지 않음).

import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { AgentAttachment } from '../../shared/api'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'

/** 한 번에 붙일 수 있는 파일 수 */
export const MAX_ATTACH = 8
/** 붙여 넣거나 끌어 놓은 것(화면에서 바이트로 건너옴) */
export const MAX_ATTACH_BYTES = 10 * 1024 * 1024
/** 고른 파일(경로로 복사) */
export const MAX_PICK_BYTES = 50 * 1024 * 1024
export const KEEP_DAYS = 7
const ID = /^[0-9a-f]{12}$/
/** 모델이 그대로 볼 수 있는 그림 */
export const SEEN_IMAGE = /\.(png|jpe?g|gif|webp)$/i
const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i
const TYPE_EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'application/pdf': '.pdf', 'text/plain': '.txt' }

/** 파일 이름으로 쓸 수 있게: 경로 글자와 제어 글자를 빼고, 숨김·빈 이름은 file로 */
export function safeName(name: string, type?: string): string {
  // eslint-disable-next-line no-control-regex
  let n = basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/^\.+/, '').trim().slice(0, 120)
  if (!n) n = 'file'
  if (!extname(n) && type && TYPE_EXT[type]) n += TYPE_EXT[type]
  return n
}

export class AgentAttachments {
  constructor(private readonly d: { dir: string; log: ModuleLogger; now?: () => number }) {}

  /** 붙여 넣거나 끌어 놓은 바이트 */
  stage(name: string, bytes: Uint8Array, type?: string, opId?: string): AgentAttachment {
    if (bytes.length > MAX_ATTACH_BYTES) throw new AppError('AGENT-0023', { reason: 'size', bytes: bytes.length, max: MAX_ATTACH_BYTES })
    const a = this.make(safeName(name, type), bytes.length)
    try {
      writeFileSync(this.pathOf(a), bytes, { mode: 0o600 })
    } catch (e) {
      throw this.failed(a.id, e)
    }
    this.d.log.info('agent.attach.staged', { opId, count: 1, bytes: bytes.length, via: 'paste' })
    return a
  }

  /** 고른 파일(경로) */
  stagePath(path: string, opId?: string): AgentAttachment {
    let size: number
    try {
      const st = statSync(path)
      if (!st.isFile()) throw new AppError('AGENT-0023', { reason: 'notFile' })
      size = st.size
    } catch (e) {
      throw e instanceof AppError ? e : new AppError('AGENT-0023', { reason: 'read' }, e)
    }
    if (size > MAX_PICK_BYTES) throw new AppError('AGENT-0023', { reason: 'size', bytes: size, max: MAX_PICK_BYTES })
    const a = this.make(safeName(basename(path)), size)
    try {
      copyFileSync(path, this.pathOf(a))
    } catch (e) {
      throw this.failed(a.id, e)
    }
    this.d.log.info('agent.attach.staged', { opId, count: 1, bytes: size, via: 'pick' })
    return a
  }

  /** 보내기 전에 뺌 */
  drop(id: string): void {
    if (ID.test(id)) rmSync(join(this.d.dir, id), { recursive: true, force: true })
  }

  /** 실행에 줄 것: 첨부마다의 폴더와 파일 경로. 없는 것(지워짐)이 있으면 AGENT-0023 */
  take(ids: string[]): { dirs: string[]; files: { name: string; path: string }[] } {
    if (ids.length > MAX_ATTACH) throw new AppError('AGENT-0023', { reason: 'count', count: ids.length, max: MAX_ATTACH })
    const dirs: string[] = []
    const files: { name: string; path: string }[] = []
    for (const id of new Set(ids)) {
      const dir = join(this.d.dir, id)
      let name: string | undefined
      try {
        name = ID.test(id) ? readdirSync(dir)[0] : undefined
      } catch {
        name = undefined
      }
      if (!name) throw new AppError('AGENT-0023', { reason: 'missing' })
      dirs.push(dir)
      files.push({ name, path: join(dir, name) })
    }
    return { dirs, files }
  }

  /** 앱을 켤 때: 오래된 첨부를 지운다 */
  prune(): void {
    const before = (this.d.now ?? Date.now)() - KEEP_DAYS * 86_400_000
    let count = 0
    try {
      if (!existsSync(this.d.dir)) return
      for (const id of readdirSync(this.d.dir)) {
        const dir = join(this.d.dir, id)
        if (statSync(dir).mtimeMs >= before) continue
        rmSync(dir, { recursive: true, force: true })
        count++
      }
    } catch (e) {
      this.d.log.warn('agent.attach.pruned', { code: 'AGENT-0023', reason: 'prune', cause: describeCause(e) })
      return
    }
    if (count) this.d.log.info('agent.attach.pruned', { count })
  }

  private make(name: string, size: number): AgentAttachment {
    const id = randomBytes(6).toString('hex')
    try {
      mkdirSync(join(this.d.dir, id), { recursive: true, mode: 0o700 })
    } catch (e) {
      throw this.failed(id, e)
    }
    return { id, name, size, image: IMAGE.test(name) }
  }

  private pathOf(a: AgentAttachment): string {
    return join(this.d.dir, a.id, a.name)
  }

  private failed(id: string, cause: unknown): AppError {
    rmSync(join(this.d.dir, id), { recursive: true, force: true })
    return new AppError('AGENT-0023', { reason: 'write', sysCode: (cause as NodeJS.ErrnoException)?.code }, cause)
  }
}
