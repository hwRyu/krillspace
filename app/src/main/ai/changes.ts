// AI가 바꾼 것: AI(터미널의 에이전트와 작업 탭 실행)가 앱의 쓰기 도구로 바꾼 것을 하나씩 적어 두고, 되돌릴 수 있는 것은 되돌린다.
// - 바꾸기 직전의 상태를 읽어 두었다가(before) 명령이 끝나면 한 건으로 적는다(after). 노트·공유 노트는 글의 전과 후를 둔다(비교해 보임).
// - 되돌릴 수 있는 것: 노트·공유 노트의 고침(전 내용으로)과 만들기(휴지통으로), 할 일·일정의 만들기(지움)와 고침(전 값으로), 채팅에 올린 글(지움).
//   지우기·이름 바꾸기·옮기기 등은 적어만 두고 되돌리지 않는다.
// - 되돌리기 전에 지금 상태가 AI가 바꾼 직후와 같은지 본다. 그 뒤에 더 바뀌었으면 묻고(conflict) 사용자가 그래도 하라고 해야 덮는다.
// - 앱 데이터 폴더의 ai-changes.json에 OS 키 저장소로 잠가 둔다(노트의 글이 들어간다). 잠글 수 없는 기기에서는 이번 실행 동안 메모리에만 둔다.
//   고친 파일은 비운다(AGENT-0025). 로그에는 명령 ID, 종류, 결과 코드만 남긴다.

import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { AiChange } from '../../shared/api'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import type { JsonFile } from '../core/store'
import type { Secrets } from '../mcp/allow'
import type { AiConfigFile } from './config'

export const MAX_CHANGES = 200
/** 글 하나(전 또는 후)가 이보다 길면 비교와 되돌리기를 두지 않는다 */
export const MAX_TEXT = 200_000
/** 보관하는 글의 합. 넘으면 오래된 것부터 글을 버린다(그 건은 되돌릴 수 없게 된다) */
export const MAX_TOTAL_TEXT = 8_000_000
const SAVE_DELAY_MS = 1000
/** 고치기 전의 일정을 찾는 범위(지금 앞뒤) */
const EVENT_RANGE_MS = 366 * 86_400_000

const taskPrev = z.object({ title: z.string().max(500), done: z.boolean(), due: z.string().max(10).nullable(), notes: z.string().max(8000).nullable() }).strict()
const eventPrev = z
  .object({ title: z.string().max(300), start: z.string().max(40), end: z.string().max(40).optional(), allDay: z.boolean(), location: z.string().max(300).optional(), description: z.string().max(8000).optional(), remind: z.number().nullable().optional(), hold: z.boolean().optional() })
  .strict()
const undoShape = z.union([
  z.object({ k: z.literal('note'), id: z.string().max(200), made: z.literal(true).optional() }).strict(),
  z.object({ k: z.literal('wsnote'), ws: z.string().max(80), note: z.string().max(80), made: z.literal(true).optional() }).strict(),
  z.object({ k: z.literal('task'), source: z.string().max(200), id: z.string().max(1024), made: z.literal(true).optional(), prev: taskPrev.optional() }).strict(),
  z.object({ k: z.literal('event'), source: z.string().max(200), id: z.string().max(1024), made: z.literal(true).optional(), prev: eventPrev.optional() }).strict(),
  z.object({ k: z.literal('message'), ws: z.string().max(80), message: z.string().max(200) }).strict(),
])
type Undo = z.infer<typeof undoShape>

const itemShape = z
  .object({
    id: z.string().regex(/^[0-9a-f]{12}$/),
    at: z.number().int().min(0),
    via: z.enum(['term', 'run']),
    run: z.string().max(20).optional(),
    command: z.string().min(1).max(200),
    title: z.string().max(200),
    link: z.string().max(500).optional(),
    undo: undoShape.optional(),
    before: z.string().max(MAX_TEXT).optional(),
    after: z.string().max(MAX_TEXT).optional(),
    undone: z.number().int().min(0).optional(),
  })
  .strict()
type Stored = z.infer<typeof itemShape>

/** 명령이 돌기 전에 읽어 둔 것 */
export interface ChangeBefore {
  text?: string
  task?: z.infer<typeof taskPrev>
  event?: z.infer<typeof eventPrev>
}

export interface ChangeDeps {
  file: JsonFile<AiConfigFile>
  secrets: Secrets
  log: ModuleLogger
  now?: () => number
  changed(): void
  /** 사용자 자격으로 명령을 부른다(바꾸기 전 상태를 읽고, 되돌릴 때) */
  exec(id: string, args: unknown, opId?: string): Promise<unknown>
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

export class AiChanges {
  private items: Stored[] = []
  private timer?: NodeJS.Timeout

  constructor(private readonly d: ChangeDeps) {
    this.load()
  }

  /** 새 것이 앞. 글은 싣지 않는다(diff로 따로 읽는다) */
  list(): AiChange[] {
    return [...this.items].reverse().map((x) => ({
      id: x.id,
      at: x.at,
      via: x.via,
      ...(x.run ? { run: x.run } : {}),
      command: x.command,
      title: x.title,
      ...(x.link ? { link: x.link } : {}),
      undo: x.undone ? 'done' : x.undo ? 'yes' : 'no',
      diff: x.before !== undefined && x.after !== undefined && x.before !== x.after,
    }))
  }

  /** 글의 전과 후(노트·공유 노트를 고친 것만) */
  diff(id: string): { before: string; after: string } {
    const x = this.find(id)
    if (x.before === undefined || x.after === undefined) throw new AppError('AGENT-0024', { reason: 'none', command: x.command })
    return { before: x.before, after: x.after }
  }

  /** 쓰기 명령이 돌기 전에: 되돌릴 때 쓸 지금 상태를 읽는다. 읽지 못하면 그 건은 되돌릴 수 없을 뿐이다(명령은 그대로 돈다) */
  async before(command: string, args: unknown): Promise<ChangeBefore | undefined> {
    const a = rec(args)
    try {
      if (command === 'note.update' && str(a['id'])) return { text: this.textOf(await this.d.exec('note.read', { id: a['id'] })) }
      if (command === 'wsnote.update' && str(a['ws']) && str(a['note'])) return { text: this.textOf(await this.d.exec('wsnote.read', { ws: a['ws'], note: a['note'] })) }
      if (command === 'tasks.update' && str(a['source']) && str(a['id'])) {
        const got = rec(await this.d.exec('tasks.list', { done: true, source: a['source'] }))
        const t = (Array.isArray(got['tasks']) ? got['tasks'] : []).map(rec).find((x) => x['id'] === a['id'] && x['source'] === a['source'])
        if (!t) return undefined
        const prev = taskPrev.safeParse({ title: t['title'], done: t['done'], due: t['due'] ?? null, notes: t['notes'] ?? null })
        return prev.success ? { task: prev.data } : undefined
      }
      if (command === 'calendar.updateEvent' && str(a['source']) && str(a['id'])) {
        const now = (this.d.now ?? Date.now)()
        const got = rec(await this.d.exec('calendar.events', { from: new Date(now - EVENT_RANGE_MS).toISOString(), to: new Date(now + EVENT_RANGE_MS).toISOString(), source: a['source'] }))
        const e = (Array.isArray(got['events']) ? got['events'] : []).map(rec).find((x) => x['id'] === a['id'] && x['source'] === a['source'])
        if (!e) return undefined
        const prev = eventPrev.safeParse({
          title: e['title'],
          start: e['start'],
          ...(e['end'] !== undefined ? { end: e['end'] } : {}),
          allDay: e['allDay'],
          ...(e['location'] !== undefined ? { location: e['location'] } : {}),
          ...(e['description'] !== undefined ? { description: e['description'] } : {}),
          remind: e['remind'] ?? null,
          hold: e['hold'] !== false,
        })
        return prev.success ? { event: prev.data } : undefined
      }
    } catch {
      return undefined // 읽지 못함(없는 것 등): 명령이 스스로 알린다
    }
    return undefined
  }

  /** 쓰기 명령이 끝난 뒤: 한 건으로 적고 그 ID를 돌려준다(AI 기록의 줄이 가리킨다). 바뀐 것이 없으면(충돌로 저장하지 않음) 적지 않는다 */
  async after(e: { via: 'term' | 'run'; run?: string; command: string; title: string; args: unknown; value: unknown; before?: ChangeBefore; link?: string }): Promise<string | undefined> {
    const a = rec(e.args)
    const v = rec(e.value)
    if ((e.command === 'note.update' || e.command === 'wsnote.update') && v['status'] === 'conflict') return undefined
    // 승인은 받지만 바꾸는 일은 아닌 것: 페이지 읽기, 찍기(그림은 답 아래에 보인다). AI 기록에는 남는다
    if (e.command === 'web.view' || e.command === 'web.shot') return undefined
    let undo: Undo | undefined
    let before: string | undefined
    let after: string | undefined
    try {
      if (e.command === 'note.update' && str(a['id']) && v['status'] !== 'conflict') {
        after = this.textOf(await this.d.exec('note.read', { id: a['id'] }))
        before = e.before?.text
        if (before !== undefined) undo = { k: 'note', id: a['id'] as string }
      } else if (e.command === 'note.create' && str(v['id'])) {
        after = this.textOf(await this.d.exec('note.read', { id: v['id'] }))
        undo = { k: 'note', id: v['id'] as string, made: true }
      } else if (e.command === 'wsnote.update' && str(a['ws']) && str(a['note'])) {
        after = this.textOf(await this.d.exec('wsnote.read', { ws: a['ws'], note: a['note'] }))
        before = e.before?.text
        if (before !== undefined) undo = { k: 'wsnote', ws: a['ws'] as string, note: a['note'] as string }
      } else if (e.command === 'wsnote.create' && str(a['ws']) && str(v['id'])) {
        after = this.textOf(await this.d.exec('wsnote.read', { ws: a['ws'], note: v['id'] }))
        undo = { k: 'wsnote', ws: a['ws'] as string, note: v['id'] as string, made: true }
      } else if (e.command === 'tasks.create') {
        const t = rec(v['task'])
        if (str(t['source']) && str(t['id'])) undo = { k: 'task', source: t['source'] as string, id: t['id'] as string, made: true }
      } else if (e.command === 'tasks.update' && e.before?.task && str(a['source']) && str(a['id'])) {
        undo = { k: 'task', source: a['source'] as string, id: a['id'] as string, prev: e.before.task }
      } else if (e.command === 'calendar.createEvent') {
        const ev = rec(v['event'])
        if (str(ev['source']) && str(ev['id'])) undo = { k: 'event', source: ev['source'] as string, id: ev['id'] as string, made: true }
      } else if (e.command === 'calendar.updateEvent' && e.before?.event && str(a['source']) && str(a['id'])) {
        undo = { k: 'event', source: a['source'] as string, id: a['id'] as string, prev: e.before.event }
      } else if (e.command === 'chat.post' && str(a['ws']) && str(v['id'])) {
        undo = { k: 'message', ws: a['ws'] as string, message: v['id'] as string }
      }
    } catch {
      undo = undefined // 끝난 뒤의 상태를 읽지 못함: 적어만 둔다
    }
    // 너무 긴 글은 두지 않는다(그 건은 비교도 되돌리기도 없다)
    if ((before?.length ?? 0) > MAX_TEXT || (after?.length ?? 0) > MAX_TEXT) {
      before = after = undefined
      if (undo?.k === 'note' || undo?.k === 'wsnote') undo = undefined
    }
    // 글로 되돌리는 것은 뒤의 글이 있어야 '그 뒤에 더 바뀌었는지'를 본다
    if ((undo?.k === 'note' || undo?.k === 'wsnote') && after === undefined) undo = undefined
    const item: Stored = {
      id: randomBytes(6).toString('hex'),
      at: (this.d.now ?? Date.now)(),
      via: e.via,
      ...(e.run ? { run: e.run.slice(0, 20) } : {}),
      command: e.command.slice(0, 200),
      title: e.title.slice(0, 200),
      ...(e.link ? { link: e.link.slice(0, 500) } : {}),
      ...(undo ? { undo } : {}),
      ...(before !== undefined ? { before } : {}),
      ...(after !== undefined ? { after } : {}),
    }
    this.items.push(item)
    this.trim()
    this.schedule()
    this.d.changed()
    return item.id
  }

  /**
   * 되돌린다. 그 뒤에 더 바뀌었으면(지금 상태가 AI가 바꾼 직후와 다름) conflict를 돌려주고 아무것도 하지 않는다. force면 그래도 되돌린다.
   * 되돌릴 수 없는 종류, 이미 되돌린 것, 대상이 없어 실패한 것은 AGENT-0024
   */
  async undo(id: string, force = false, opId?: string): Promise<{ status: 'undone' | 'conflict' }> {
    const x = this.find(id)
    if (x.undone) throw new AppError('AGENT-0024', { reason: 'done', command: x.command })
    const u = x.undo
    if (!u) throw new AppError('AGENT-0024', { reason: 'none', command: x.command })
    const exec = (cmd: string, args: unknown) => this.d.exec(cmd, args, opId)
    try {
      if (u.k === 'note' || u.k === 'wsnote') {
        const where = u.k === 'note' ? { id: u.id } : { ws: u.ws, note: u.note }
        const doc = rec(await exec(u.k === 'note' ? 'note.read' : 'wsnote.read', where))
        const cur = typeof doc['content'] === 'string' ? doc['content'] : ''
        const hash = u.k === 'note' ? rec(doc['meta'])['hash'] : doc['hash']
        if (u.made) {
          if (cur !== x.after && !force) return { status: 'conflict' }
          await exec(u.k === 'note' ? 'note.delete' : 'wsnote.delete', where)
        } else if (cur !== x.before) {
          if (cur !== x.after && !force) return { status: 'conflict' }
          const r = rec(await exec(u.k === 'note' ? 'note.update' : 'wsnote.update', { ...where, content: x.before ?? '', baseHash: hash }))
          // 읽고 쓰는 사이에 또 바뀜: 덮지 않는다
          if (r['status'] === 'conflict') return { status: 'conflict' }
        }
      } else if (u.k === 'task') {
        if (u.made) await exec('tasks.delete', { source: u.source, id: u.id })
        else await exec('tasks.update', { source: u.source, id: u.id, ...u.prev })
      } else if (u.k === 'event') {
        if (u.made) await exec('calendar.deleteEvent', { source: u.source, id: u.id })
        else await exec('calendar.updateEvent', { source: u.source, id: u.id, ...u.prev })
      } else await exec('chat.delete', { ws: u.ws, message: u.message })
    } catch (e) {
      const cause = e instanceof AppError ? e.code : undefined
      this.d.log.warn('ai.change.failed', { opId, code: 'AGENT-0024', command: x.command, kind: u.k, ...(cause ? { failed: cause } : { cause: describeCause(e) }) })
      throw new AppError('AGENT-0024', { reason: 'failed', command: x.command, cause }, e)
    }
    x.undone = (this.d.now ?? Date.now)()
    this.d.log.info('ai.change.undone', { opId, command: x.command, kind: u.k, made: 'made' in u && !!u.made, force })
    this.schedule()
    this.d.changed()
    return { status: 'undone' }
  }

  clear(): void {
    this.items = []
    this.flush()
    this.d.changed()
  }

  /** 앱을 끌 때 남은 것을 쓴다 */
  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.d.secrets.available()) return
    this.d.file.write(this.items.length ? { v: 1, sealed: this.d.secrets.encrypt(JSON.stringify(this.items)) } : { v: 1 })
  }

  private textOf(doc: unknown): string | undefined {
    const c = rec(doc)['content']
    return typeof c === 'string' ? c : undefined
  }

  private find(id: string): Stored {
    const x = this.items.find((i) => i.id === id)
    if (!x) throw new AppError('AGENT-0024', { reason: 'gone' })
    return x
  }

  private trim(): void {
    if (this.items.length > MAX_CHANGES) this.items.splice(0, this.items.length - MAX_CHANGES)
    let total = this.items.reduce((n, x) => n + (x.before?.length ?? 0) + (x.after?.length ?? 0), 0)
    for (const x of this.items) {
      if (total <= MAX_TOTAL_TEXT) break
      total -= (x.before?.length ?? 0) + (x.after?.length ?? 0)
      delete x.before
      delete x.after
      if (x.undo?.k === 'note' || x.undo?.k === 'wsnote') delete x.undo
    }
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
    const parsed = z.array(itemShape).max(MAX_CHANGES).safeParse(raw)
    if (!parsed.success) return this.invalid('shape')
    this.items = parsed.data
  }

  private invalid(reason: 'decrypt' | 'shape', cause?: unknown): void {
    this.d.log.warn('ai.changes.invalid', { code: 'AGENT-0025', reason, cause: cause === undefined ? undefined : describeCause(cause) })
    this.d.file.write({ v: 1 })
  }
}
