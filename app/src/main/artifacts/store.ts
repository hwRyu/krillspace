// 아티팩트: AI가 만든 웹 페이지·문서·순서도·그림·코드를 앱에 모아 둔다. 말로 고치면 새 판이 쌓이고 앞의 판으로 되돌릴 수 있다.
// - 앱 데이터 폴더의 artifacts/index.json(이름·종류·판 목록)과 artifacts/<ID>-<판>.json(내용)에 OS 키 저장소로 잠가 둔다(AI 대화와 같다).
//   판마다 파일을 나누어, 고칠 때 앞의 판을 다시 쓰지 않는다. 전체 백업에도 들어간다(core/backup.ts의 DATA_DIRS).
// - 잠글 수 없는 기기에서는 이번 실행 동안 메모리에만 둔다.
// - 되돌리기는 앞 판의 내용으로 새 판을 만든다(되돌린 것도 되돌릴 수 있다).
// 로그에는 ID·종류·크기·판 번호만 남기고 제목과 내용은 남기지 않는다.
import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { ARTIFACT_KINDS, type ArtifactDoc, type ArtifactInfo, type ArtifactKind } from '../../shared/api'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import { JsonFile } from '../core/store'
import type { Secrets } from '../mcp/allow'

/** 아티팩트 하나의 글자 수 */
export const ARTIFACT_MAX_CHARS = 1_000_000
/** 남기는 판의 수. 넘으면 오래된 것부터 지운다 */
export const ARTIFACT_MAX_VERSIONS = 50
export const ARTIFACT_MAX_TITLE = 120

type Sealed = { v: 1; sealed?: string }

const infoShape = z.object({
  id: z.string().regex(/^[0-9a-f]{12}$/),
  kind: z.enum(ARTIFACT_KINDS as [ArtifactKind, ...ArtifactKind[]]),
  title: z.string().min(1).max(ARTIFACT_MAX_TITLE),
  lang: z.string().max(40).optional(),
  project: z.string().regex(/^(default|[0-9a-f]{12})$/),
  thread: z.string().max(20).optional(),
  createdAt: z.number().int().min(0),
  versions: z
    .array(z.object({ n: z.number().int().min(1), at: z.number().int().min(0), chars: z.number().int().min(0), by: z.enum(['ai', 'user']), run: z.string().max(20).optional(), from: z.number().int().min(1).optional() }))
    .min(1)
    .max(ARTIFACT_MAX_VERSIONS),
})

export interface ArtifactsDeps {
  dir: string
  secrets: Secrets
  log: ModuleLogger
  changed(e: { id: string; project: string; deleted?: true }): void
  now?(): number
}

/** 누가 어디서 만들었나(AI면 그 실행과 대화) */
export interface ArtifactBy {
  by: 'ai' | 'user'
  project?: string
  thread?: string
  run?: string
}

export class ArtifactStore {
  private items: ArtifactInfo[] = []
  /** 잠글 수 없는 기기에서의 내용 */
  private readonly memory = new Map<string, string>()
  private readonly index: JsonFile<Sealed>

  constructor(private readonly d: ArtifactsDeps) {
    this.index = new JsonFile<Sealed>(join(d.dir, 'index.json'), () => ({ v: 1 }), d.log)
    this.load()
  }

  /** 최근에 고친 것이 앞. 업무·대화·찾는 글(제목)로 좁힌다 */
  list(o: { project?: string; thread?: string; query?: string } = {}): ArtifactInfo[] {
    const q = o.query?.trim().toLowerCase()
    return this.items
      .filter((x) => (!o.project || x.project === o.project) && (!o.thread || x.thread === o.thread) && (!q || x.title.toLowerCase().includes(q)))
      .sort((a, b) => b.versions.at(-1)!.at - a.versions.at(-1)!.at)
      .map((x) => structuredClone(x))
  }

  info(id: string): ArtifactInfo | undefined {
    const x = this.items.find((i) => i.id === id)
    return x && structuredClone(x)
  }

  read(id: string, version?: number): ArtifactDoc {
    const x = this.find(id)
    const v = version === undefined ? x.versions.at(-1)! : x.versions.find((i) => i.n === version)
    if (!v) throw new AppError('ARTIFACT-0001', { id, version })
    return { ...structuredClone(x), version: v.n, content: this.content(id, v.n) }
  }

  create(a: { title: string; kind: ArtifactKind; content: string; lang?: string }, by: ArtifactBy, opId?: string): ArtifactInfo {
    this.size(a.content)
    const at = this.now()
    const x: ArtifactInfo = {
      id: randomBytes(6).toString('hex'),
      kind: a.kind,
      title: titleOf(a.title),
      ...(a.lang && a.kind === 'code' ? { lang: a.lang.slice(0, 40) } : {}),
      project: by.project ?? 'default',
      ...(by.thread ? { thread: by.thread } : {}),
      createdAt: at,
      versions: [],
    }
    this.push(x, a.content, by, at)
    this.items.push(x)
    this.save()
    this.d.log.info('artifact.created', { opId, id: x.id, kind: x.kind, chars: a.content.length, by: by.by })
    this.d.changed({ id: x.id, project: x.project })
    return structuredClone(x)
  }

  /** 새 판. 내용 전체 또는 바꿀 곳들(edits: 앞에서부터 차례로, 찾는 글은 한 번만 나와야 한다) */
  update(a: { id: string; content?: string; edits?: { find: string; replace: string }[]; title?: string }, by: ArtifactBy, opId?: string): ArtifactInfo {
    const x = this.find(a.id)
    let content = a.content
    if (a.edits?.length) {
      content = this.content(x.id, x.versions.at(-1)!.n)
      for (const [i, e] of a.edits.entries()) {
        const at = content.indexOf(e.find)
        if (at < 0) throw new AppError('ARTIFACT-0002', { id: x.id, edit: i + 1, reason: 'missing' })
        if (content.indexOf(e.find, at + 1) >= 0) throw new AppError('ARTIFACT-0002', { id: x.id, edit: i + 1, reason: 'many' })
        content = content.slice(0, at) + e.replace + content.slice(at + e.find.length)
      }
    }
    if (content !== undefined) {
      this.size(content)
      this.push(x, content, by, this.now())
    }
    if (a.title?.trim()) x.title = titleOf(a.title)
    this.save()
    this.d.log.info('artifact.updated', { opId, id: x.id, version: x.versions.at(-1)!.n, edits: a.edits?.length ?? 0, title: !!a.title, by: by.by })
    this.d.changed({ id: x.id, project: x.project })
    return structuredClone(x)
  }

  /** 앞의 판으로: 그 내용으로 새 판을 만든다 */
  restore(id: string, version: number, opId?: string): ArtifactInfo {
    const doc = this.read(id, version)
    const x = this.find(id)
    if (version === x.versions.at(-1)!.n) return structuredClone(x)
    this.push(x, doc.content, { by: 'user' }, this.now(), version)
    this.save()
    this.d.log.info('artifact.restored', { opId, id, from: version, version: x.versions.at(-1)!.n })
    this.d.changed({ id, project: x.project })
    return structuredClone(x)
  }

  remove(id: string, opId?: string): void {
    const x = this.find(id)
    this.items = this.items.filter((i) => i.id !== id)
    this.save()
    for (const v of x.versions) this.drop(id, v.n)
    this.d.log.info('artifact.removed', { opId, id, versions: x.versions.length })
    this.d.changed({ id, project: x.project, deleted: true })
  }

  private now(): number {
    return (this.d.now ?? Date.now)()
  }

  private find(id: string): ArtifactInfo {
    const x = this.items.find((i) => i.id === id)
    if (!x) throw new AppError('ARTIFACT-0001', { id })
    return x
  }

  private size(content: string): void {
    if (content.length > ARTIFACT_MAX_CHARS) throw new AppError('ARTIFACT-0003', { chars: content.length, max: ARTIFACT_MAX_CHARS })
  }

  private push(x: ArtifactInfo, content: string, by: ArtifactBy, at: number, from?: number): void {
    const n = (x.versions.at(-1)?.n ?? 0) + 1
    if (this.d.secrets.available()) this.file(x.id, n).write({ v: 1, sealed: this.d.secrets.encrypt(content) })
    else this.memory.set(`${x.id}-${n}`, content)
    x.versions.push({ n, at, chars: content.length, by: by.by, ...(by.run ? { run: by.run } : {}), ...(from ? { from } : {}) })
    while (x.versions.length > ARTIFACT_MAX_VERSIONS) this.drop(x.id, x.versions.shift()!.n)
  }

  private content(id: string, n: number): string {
    const kept = this.memory.get(`${id}-${n}`)
    if (kept !== undefined) return kept
    const f = this.file(id, n).read()
    try {
      if (!f.sealed) throw new Error('empty')
      return this.d.secrets.decrypt(f.sealed)
    } catch (e) {
      throw new AppError('ARTIFACT-0004', { id, version: n }, e)
    }
  }

  private drop(id: string, n: number): void {
    this.memory.delete(`${id}-${n}`)
    rmSync(join(this.d.dir, `${id}-${n}.json`), { force: true })
  }

  private file(id: string, n: number): JsonFile<Sealed> {
    return new JsonFile<Sealed>(join(this.d.dir, `${id}-${n}.json`), () => ({ v: 1 }), this.d.log)
  }

  private save(): void {
    if (this.d.secrets.available()) this.index.write({ v: 1, sealed: this.d.secrets.encrypt(JSON.stringify(this.items)) })
  }

  private load(): void {
    const f = this.index.read()
    if (!f.sealed) return
    try {
      const raw = JSON.parse(this.d.secrets.decrypt(f.sealed)) as unknown[]
      // 읽지 못하는 것만 뺀다(하나가 이상해도 나머지는 남는다)
      this.items = raw.flatMap((r) => {
        const p = infoShape.safeParse(r)
        if (!p.success) this.d.log.warn('artifact.invalid', { code: 'ARTIFACT-0004', reason: 'shape' })
        return p.success ? [p.data as ArtifactInfo] : []
      })
    } catch (e) {
      // 목록을 지우지 않는다: 다시 켜면 읽힐 수 있다(키 저장소가 잠깐 잠김 등). 새로 저장하면 덮이므로 옆에 남겨 둔다
      new JsonFile<Sealed>(join(this.d.dir, 'index.unread.json'), () => ({ v: 1 }), this.d.log).write(f)
      this.d.log.warn('artifact.invalid', { code: 'ARTIFACT-0004', reason: 'decrypt', cause: describeCause(e) })
    }
  }
}

const titleOf = (s: string): string => s.trim().replace(/\s+/g, ' ').slice(0, ARTIFACT_MAX_TITLE) || 'Untitled'
