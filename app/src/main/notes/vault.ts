// 개인 노트 저장소. 원본은 노트 폴더의 .md 파일 그 자체다.
// - 앱이 쓴 변경과 외부 변경은 마지막으로 쓴 내용의 해시로 구분한다.
// - AI 에이전트나 외부 편집기가 .md를 고치면 3자 병합으로 반영한다.
//   기준은 화면이 마지막으로 받은 내용, 한쪽은 화면의 현재 내용, 다른 쪽은 파일이다.
// - 줄바꿈은 LF, 파일명은 NFC, Windows 금지 문자는 바꾼다.
// 노트 ID는 파일 경로와 따로 두어, 이름을 바꾸거나 옮겨도 링크가 유지된다.
// - 노트 폴더는 여럿일 수 있다. 기본 노트 폴더의 노트는 경로가 그대로이고(예: 회의/주간.md), 더한 노트 폴더(roots)는
//   맨 위의 '.<key>' 폴더로 보인다(예: .r1a2b3c/계약/검토.md). 점으로 시작하는 폴더는 기본 노트 폴더에서 숨김이라 겹치지 않는다.

import { createHash, randomBytes } from 'node:crypto'
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { watch, type FSWatcher } from 'chokidar'
import { AppError } from '../../shared/codes'
import { t } from '../../shared/i18n'
import type { NoteDoc, NoteMeta, UpdateResult } from '../../shared/api'
import { merge3 } from '../../shared/merge'
import { cleanTitle, folderOf, normalizeNewlines, titleOf, titleToFileName, toRel } from '../../shared/text'
import type { EventBus } from '../core/bus'
import { describeCause, type ModuleLogger } from '../core/log'
import { JsonFile, renameRetry, writeFileAtomic } from '../core/store'

interface Entry {
  id: string
  rel: string
  content: string
  hash: string
  mtime: number
  size: number
  rev: number
  /**
   * 사용자가 적은 제목. 파일명에 쓸 수 없는 글자가 있어 파일명과 다를 때만 둔다.
   * 파일명이 밖에서 바뀌어 이 제목과 맞지 않게 되면 파일명을 제목으로 쓴다.
   */
  title?: string
  /** 최근 내용들(해시 → 내용). 화면이 보낸 기준 해시로 병합 기준을 찾는다. */
  versions: Map<string, string>
}

interface IndexFile {
  v: 1
  notes: { id: string; rel: string; hash: string; title?: string }[]
}

/** 더한 노트 폴더. key는 경로에서 '.<key>'로 쓴다 */
export interface NoteRoot {
  key: string
  dir: string
}

export const ROOT_KEY = /^r[0-9a-f]{6,16}$/
/** 두 폴더가 같거나 한쪽이 다른 쪽 안에 있는가 */
export function overlaps(a: string, b: string): boolean {
  // 맨 위 폴더(/, C:\)도 다른 폴더를 품는다
  const inside = (p: string, dir: string) => {
    const r = relative(resolve(dir), resolve(p))
    return r === '' || (!r.startsWith('..') && !isAbsolute(r))
  }
  return inside(a, b) || inside(b, a)
}

/** 노트 폴더로 더할 수 있는가: 폴더이고, 이미 쓰는 노트 폴더와 겹치지 않고, 20개를 넘지 않는다. 아니면 NOTE-0015 */
export function checkNewRoot(path: string, isDir: boolean, used: string[], added: number): void {
  if (!isDir) throw new AppError('NOTE-0015', { reason: 'not-dir' })
  if (added >= MAX_NOTE_ROOTS) throw new AppError('NOTE-0015', { reason: 'count', count: added })
  if (used.some((d) => overlaps(d, path))) throw new AppError('NOTE-0015', { reason: 'overlap' })
}
export const MAX_NOTE_ROOTS = 20

export interface NoteStoreOptions {
  vaultDir: string
  /** 더한 노트 폴더들(기본 노트 폴더와 겹치는 것은 쓰지 않는다) */
  roots?: NoteRoot[]
  /** 색인 파일 위치(앱 데이터 폴더) */
  indexPath: string
  log: ModuleLogger
  bus: EventBus
  /** 파일을 휴지통으로 옮긴다(Electron shell.trashItem) */
  trash(absPath: string): Promise<void>
  /** 외부에서 지운 뒤 같은 내용이 다른 이름으로 나타나면 이동으로 본다. 그 대기 시간 */
  moveWindowMs?: number
}

/** 옮기기: 다른 디스크의 노트 폴더로 옮길 때는 복사한 뒤 지운다 */
function moveFile(from: string, to: string) {
  try {
    renameRetry(from, to)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
    copyFileSync(from, to, constants.COPYFILE_EXCL)
    rmSync(from)
  }
}

const KEEP_VERSIONS = 8
/** 폴더 안에 폴더를 둘 수 있는 깊이 */
export const MAX_FOLDER_DEPTH = 8
const MAX_NOTE_BYTES = 20 * 1024 * 1024

export const hashOf = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32)
const newId = () => 'n' + randomBytes(8).toString('hex')

export class NoteStore {
  private readonly byId = new Map<string, Entry>()
  private readonly byRel = new Map<string, Entry>()
  private readonly removed = new Map<string, { entry: Entry; timer: NodeJS.Timeout }>()
  /** 밖에서 새로 나타난 파일. 곧이어 같은 내용의 파일이 사라지면 이동으로 본다(감시기는 생성을 먼저 알린다). */
  private readonly appeared = new Map<string, { text: string; hash: string; timer: NodeJS.Timeout }>()
  private readonly index: JsonFile<IndexFile>
  private watcher?: FSWatcher
  readonly vaultDir: string
  /** 더한 노트 폴더(seg는 경로의 맨 위 이름 '.<key>') */
  private readonly mounts: { key: string; seg: string; dir: string }[] = []

  constructor(private readonly o: NoteStoreOptions) {
    this.vaultDir = resolve(o.vaultDir)
    for (const r of o.roots ?? []) {
      if (!ROOT_KEY.test(r.key)) continue
      const dir = resolve(r.dir)
      if (overlaps(dir, this.vaultDir) || this.mounts.some((m) => overlaps(m.dir, dir))) continue
      this.mounts.push({ key: r.key, seg: '.' + r.key, dir })
    }
    this.index = new JsonFile<IndexFile>(o.indexPath, () => ({ v: 1, notes: [] }), o.log)
  }

  // ---- 열기와 닫기 ----

  async open(): Promise<void> {
    const started = performance.now()
    try {
      mkdirSync(this.vaultDir, { recursive: true })
    } catch (e) {
      this.o.log.error('vault.failed', { code: 'NOTE-0009', cause: describeCause(e) })
      throw new AppError('NOTE-0009', {}, e)
    }
    const known = this.index.read().notes
    const byRelKnown = new Map(known.map((n) => [n.rel, n]))
    const found = this.scan()
    for (const m of this.mounts) {
      // 더한 폴더가 지금 없거나 읽을 수 없으면(빠진 외장 디스크 등) 그 폴더만 건너뛴다
      try {
        if (statSync(m.dir).isDirectory()) this.scan(m.dir, found)
      } catch (e) {
        this.o.log.warn('vault.root.missing', { root: m.key, sysCode: (e as NodeJS.ErrnoException).code })
      }
    }

    // 1) 같은 경로면 같은 ID
    const unmatched: { rel: string; content: string }[] = []
    for (const f of found) {
      const k = byRelKnown.get(f.rel)
      if (k) {
        this.adopt(k.id, f.rel, f.content).title = k.title
        byRelKnown.delete(f.rel)
      } else unmatched.push(f)
    }
    // 2) 앱이 꺼진 동안 옮겨진 파일: 내용 해시가 같으면 같은 노트로 본다
    const leftoverByHash = new Map<string, string>()
    for (const k of byRelKnown.values()) if (!leftoverByHash.has(k.hash)) leftoverByHash.set(k.hash, k.id)
    let moved = 0
    for (const f of unmatched) {
      const h = hashOf(f.content)
      const id = leftoverByHash.get(h)
      if (id) {
        leftoverByHash.delete(h)
        moved++
      }
      this.adopt(id ?? newId(), f.rel, f.content)
    }
    this.saveIndex()
    await this.startWatching()
    this.o.log.info('vault.opened', { count: this.byId.size, moved, ms: Math.round(performance.now() - started) })
    this.o.bus.emit({ name: 'vault.opened', count: this.byId.size })
  }

  async close(): Promise<void> {
    for (const r of this.removed.values()) clearTimeout(r.timer)
    this.removed.clear()
    for (const r of this.appeared.values()) clearTimeout(r.timer)
    this.appeared.clear()
    await this.watcher?.close()
    this.watcher = undefined
    this.byId.clear()
    this.byRel.clear()
  }

  private scan(dir = this.vaultDir, out: { rel: string; content: string }[] = []) {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch (e) {
      this.o.log.error('vault.failed', { code: 'NOTE-0009', cause: describeCause(e) })
      throw new AppError('NOTE-0009', {}, e)
    }
    for (const name of names) {
      if (name.startsWith('.')) continue
      const abs = join(dir, name)
      let st
      try {
        st = statSync(abs)
      } catch {
        continue // 읽는 사이에 사라진 파일
      }
      if (st.isDirectory()) this.scan(abs, out)
      else if (st.isFile() && /\.md$/i.test(name) && st.size <= MAX_NOTE_BYTES) {
        const rel = this.relOf(abs)
        try {
          out.push({ rel, content: normalizeNewlines(readFileSync(abs, 'utf8')) })
        } catch (e) {
          this.o.log.warn('note.failed', { code: 'NOTE-0002', path: rel, cause: describeCause(e) })
        }
      }
    }
    return out
  }

  private adopt(id: string, rel: string, content: string): Entry {
    const st = this.statOf(rel)
    const hash = hashOf(content)
    const e: Entry = { id, rel, content, hash, mtime: st.mtime, size: st.size, rev: 1, versions: new Map([[hash, content]]) }
    this.byId.set(id, e)
    this.byRel.set(rel, e)
    this.onContent?.(e.id, content)
    return e
  }

  /** 내용이 바뀔 때마다 불린다(링크 색인용). null이면 노트가 없어짐 */
  onContent?: (id: string, content: string | null) => void

  // ---- 경로 ----

  /** 노트 폴더 안의 .md 파일이면 그 노트의 ID. 링크를 따라 밖으로 나가는 경로는 노트로 보지 않는다 */
  noteAt(abs: string): string | undefined {
    let real: string
    try {
      real = realpathSync(abs)
    } catch {
      return undefined // 없어진 파일
    }
    for (const r of this.roots()) {
      try {
        const root = realpathSync(r.dir)
        if (!real.startsWith(root + sep)) continue
        const rest = toRel(relative(root, real))
        return this.byRel.get(r.seg ? `${r.seg}/${rest}` : rest)?.id
      } catch {
        // 없어진 노트 폴더
      }
    }
    return undefined
  }

  /** 기본 노트 폴더(seg '')와 더한 노트 폴더들 */
  roots(): { key: string; seg: string; dir: string }[] {
    return [{ key: '', seg: '', dir: this.vaultDir }, ...this.mounts]
  }

  /** 경로가 든 노트 폴더와 그 안의 상대 경로 */
  private rootOf(rel: string): { seg: string; dir: string; rest: string } {
    const first = rel.split('/')[0] ?? ''
    const m = first.startsWith('.') ? this.mounts.find((x) => x.seg === first) : undefined
    return m ? { seg: m.seg, dir: m.dir, rest: rel.slice(first.length + 1) } : { seg: '', dir: this.vaultDir, rest: rel }
  }

  private relOf(abs: string): string {
    for (const m of this.mounts) {
      if (abs === m.dir) return m.seg
      if (abs.startsWith(m.dir + sep)) return `${m.seg}/${toRel(relative(m.dir, abs))}`
    }
    return toRel(relative(this.vaultDir, abs))
  }

  private absOf(rel: string): string {
    const r = this.rootOf(rel)
    const abs = resolve(r.dir, r.rest || '.')
    if (abs !== r.dir && !abs.startsWith(r.dir + sep)) throw new AppError('NOTE-0007', {})
    return abs
  }

  /**
   * 노트 안의 그림 주소(`![](그림.png)`)를 노트 폴더 안의 파일로 푼다. 노트가 든 폴더 기준 상대 경로이고, `/`로 시작하면 노트 폴더 기준이다.
   * 노트 폴더 밖(`..`, 링크로 빠져나감)과 다른 주소 형식(`http:` 등)은 outside, 없는 파일은 missing
   */
  assetPath(noteId: string, src: string): { path: string } | { problem: 'missing' | 'outside' } {
    const e = this.byId.get(noteId)
    if (!e) return { problem: 'missing' }
    let s = src.trim().replace(/^<(.*)>$/, '$1').replace(/[?#].*$/, '')
    try {
      s = decodeURIComponent(s)
    } catch {
      // %가 그대로 든 이름이다. 받은 그대로 쓴다
    }
    if (!s || /^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('//') || s.includes('\0')) return { problem: 'outside' }
    const r = this.rootOf(e.rel)
    const abs = s.startsWith('/') ? resolve(r.dir, '.' + s) : resolve(r.dir, dirname(r.rest), s)
    if (!abs.startsWith(r.dir + sep)) return { problem: 'outside' }
    // 노트 폴더에 없는 /로 시작하는 주소가 이 컴퓨터의 절대 경로이면 "밖"이라고 알린다(/Users/../a.png). 열지는 않는다
    if (s.startsWith('/') && !existsSync(abs) && existsSync(resolve(s))) return { problem: 'outside' }
    try {
      const real = realpathSync(abs)
      const root = realpathSync(r.dir)
      if (!real.startsWith(root + sep)) return { problem: 'outside' }
      if (!statSync(real).isFile()) return { problem: 'missing' }
      return { path: real }
    } catch {
      return { problem: 'missing' }
    }
  }

  private statOf(rel: string): { mtime: number; size: number } {
    try {
      const st = statSync(this.absOf(rel))
      return { mtime: Math.round(st.mtimeMs), size: st.size }
    } catch {
      return { mtime: Date.now(), size: 0 }
    }
  }

  // ---- 읽기 ----

  /** 화면에 보일 제목: 적어 둔 제목이 지금 파일명과 맞으면 그것, 아니면 파일명 */
  private display(e: Entry): string {
    return e.title !== undefined && titleToFileName(e.title) === titleOf(e.rel) ? e.title : titleOf(e.rel)
  }

  /** 파일명과 다를 때만 제목을 따로 둔다 */
  private setTitle(e: Entry, title: string) {
    const t = cleanTitle(title)
    e.title = t !== titleOf(e.rel) && titleToFileName(t) === titleOf(e.rel) ? t : undefined
  }

  private meta(e: Entry): NoteMeta {
    return { id: e.id, title: this.display(e), path: e.rel, folder: folderOf(e.rel), mtime: e.mtime, size: e.size, hash: e.hash, rev: e.rev }
  }

  private get(id: string): Entry {
    const e = this.byId.get(id)
    if (!e) throw new AppError('NOTE-0001', { note: id })
    return e
  }

  has(id: string): boolean {
    return this.byId.has(id)
  }

  /** 노트 파일의 실제 경로(메인에서만 씀: Finder에서 보기, PDF 이름). 화면과 로그에는 넘기지 않는다 */
  absPath(id: string): string {
    return this.absOf(this.get(id).rel)
  }

  titleOf(id: string): string | undefined {
    const e = this.byId.get(id)
    return e && this.display(e)
  }

  list(): NoteMeta[] {
    return [...this.byId.values()].map((e) => this.meta(e)).sort((a, b) => b.mtime - a.mtime)
  }

  read(id: string): NoteDoc {
    const e = this.get(id)
    this.refresh(e)
    return { meta: this.meta(e), content: e.content }
  }

  /** 제목과 본문에서 글자 그대로 찾는다(대소문자 무시, NFC). */
  search(query: string, limit: number): { meta: NoteMeta; snippet: string; score: number }[] {
    const q = query.normalize('NFC').toLowerCase()
    const out: { meta: NoteMeta; snippet: string; score: number }[] = []
    for (const e of this.byId.values()) {
      const title = this.display(e).toLowerCase()
      const inTitle = title.includes(q)
      const at = e.content.toLowerCase().indexOf(q)
      if (!inTitle && at < 0) continue
      const score = (title === q ? 100 : inTitle ? 60 : 0) + (at >= 0 ? 30 : 0) + Math.min(e.mtime / 1e13, 9)
      out.push({ meta: this.meta(e), snippet: at >= 0 ? snippetAt(e.content, at, q.length) : '', score })
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit)
  }

  // ---- 쓰기 ----

  /** 노트를 만든다. folder(노트 폴더 기준 상대 경로)를 주면 그 폴더 안에 만든다 */
  create(title?: string, content = '', folder = ''): NoteMeta {
    const dir = folder ? this.needFolder(folder) : ''
    const pre = dir ? dir + '/' : ''
    let name: string
    if (title === undefined) name = this.freeName(t('New note'), pre)
    else {
      name = titleToFileName(title)
      if (!name) throw new AppError('NOTE-0006', { titleLength: title.length })
    }
    const rel = pre + name + '.md'
    if (this.relTaken(rel)) throw new AppError('NOTE-0004', { path: rel })
    const text = normalizeNewlines(content)
    try {
      writeFileSync(this.absOf(rel), text, { flag: 'wx' })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new AppError('NOTE-0004', { path: rel }, e)
      throw new AppError('NOTE-0003', { path: rel, sysCode: (e as NodeJS.ErrnoException).code }, e)
    }
    const entry = this.adopt(newId(), rel, text)
    if (title !== undefined) this.setTitle(entry, title)
    this.saveIndex()
    this.o.log.info('note.created', { note: entry.id, path: rel, bytes: entry.size })
    this.o.bus.emit({ name: 'note.created', meta: this.meta(entry) })
    return this.meta(entry)
  }

  private freeName(base: string, pre = ''): string {
    for (let i = 1; ; i++) {
      const name = i === 1 ? base : `${base} ${i}`
      if (!this.relTaken(pre + name + '.md')) return name
    }
  }

  // ---- 폴더 ----
  // 폴더는 노트 폴더 안의 진짜 폴더다. 목록은 디스크에서 읽고(빈 폴더 포함, 숨김 폴더와 링크는 뺀다), 바꾸면 'note.folders'를 알린다.

  /** 노트 폴더 안의 폴더들(상대 경로, 이름순) */
  folders(): string[] {
    const out: string[] = []
    const walk = (dir: string, depth: number) => {
      if (depth >= MAX_FOLDER_DEPTH) return
      let items
      try {
        items = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const d of items) {
        if (d.name.startsWith('.') || !d.isDirectory()) continue
        const abs = join(dir, d.name)
        out.push(this.relOf(abs))
        walk(abs, depth + 1)
      }
    }
    walk(this.vaultDir, 0)
    for (const m of this.mounts) {
      out.push(m.seg)
      walk(m.dir, 1)
    }
    return out.sort((a, b) => a.localeCompare(b))
  }

  /** 폴더 경로를 다듬는다. 쓸 수 없는 이름이면 NOTE-0012 */
  private folderPath(path: string): string {
    const parts = toRel(path).split('/').filter(Boolean)
    // 더한 노트 폴더 자리('.<key>')는 맨 위에만 온다
    const mount = parts[0] !== undefined && this.mounts.some((m) => m.seg === parts[0]) ? 1 : 0
    if (parts.length === 0 || parts.length > MAX_FOLDER_DEPTH + mount) throw new AppError('NOTE-0012', { reason: parts.length ? 'depth' : 'name', depth: parts.length })
    for (const p of parts.slice(mount)) if (p === '.' || p === '..' || titleToFileName(p) !== p) throw new AppError('NOTE-0012', { reason: 'name' })
    return parts.join('/')
  }

  /** 더한 노트 폴더 자체는 이름을 바꾸거나 지우지 않는다(목록에서 빼기는 note.rootRemove) */
  private notRoot(rel: string) {
    if (this.mounts.some((m) => m.seg === rel)) throw new AppError('NOTE-0012', { reason: 'root' })
  }

  /** 있는 폴더만(NOTE-0014) */
  private needFolder(path: string): string {
    const rel = this.folderPath(path)
    let ok = false
    try {
      ok = statSync(this.absOf(rel)).isDirectory()
    } catch {
      ok = false
    }
    if (!ok) throw new AppError('NOTE-0014', { path: rel })
    return rel
  }

  /** 폴더를 만든다. parent를 주면 그 안에. 같은 이름이 있으면 NOTE-0012(exists) */
  createFolder(name: string, parent = ''): string {
    const base = parent ? this.needFolder(parent) + '/' : ''
    const leaf = titleToFileName(name)
    if (!leaf) throw new AppError('NOTE-0012', { reason: 'name' })
    const rel = this.folderPath(base + leaf)
    if (existsSync(this.absOf(rel))) throw new AppError('NOTE-0012', { reason: 'exists', path: rel })
    try {
      mkdirSync(this.absOf(rel))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new AppError('NOTE-0012', { reason: 'exists', path: rel }, e)
      throw new AppError('NOTE-0003', { path: rel, sysCode: (e as NodeJS.ErrnoException).code }, e)
    }
    this.o.log.info('note.folder.created', { path: rel })
    this.o.bus.emit({ name: 'note.folders' })
    return rel
  }

  /** 폴더 이름을 바꾼다. 안의 노트는 ID가 그대로이고 경로만 바뀐다 */
  renameFolder(path: string, name: string): string {
    const from = this.needFolder(path)
    this.notRoot(from)
    const leaf = titleToFileName(name)
    if (!leaf) throw new AppError('NOTE-0012', { reason: 'name' })
    const parent = folderOf(from)
    const to = this.folderPath((parent ? parent + '/' : '') + leaf)
    if (to === from) return from
    // 대소문자만 바꾸는 것은 같은 폴더다
    if (to.toLowerCase() !== from.toLowerCase() && existsSync(this.absOf(to))) throw new AppError('NOTE-0012', { reason: 'exists', path: to })
    try {
      renameRetry(this.absOf(from), this.absOf(to))
    } catch (e) {
      const sysCode = (e as NodeJS.ErrnoException).code
      this.o.log.error('note.failed', { code: 'NOTE-0003', path: from, sysCode, cause: describeCause(e) })
      throw new AppError('NOTE-0003', { path: from, sysCode }, e)
    }
    const moved: [Entry, string][] = []
    for (const e of this.byId.values()) if (e.rel.startsWith(from + '/')) moved.push([e, e.rel])
    for (const [e, old] of moved) this.moveEntry(e, to + old.slice(from.length))
    this.saveIndex()
    this.o.log.info('note.folder.renamed', { path: to, notes: moved.length })
    for (const [e, old] of moved) this.o.bus.emit({ name: 'note.renamed', meta: this.meta(e), from: old })
    this.o.bus.emit({ name: 'note.folders' })
    return to
  }

  /** 빈 폴더를 지운다(안에 빈 폴더만 있어도 된다). 노트나 다른 파일이 있으면 NOTE-0013 */
  deleteFolder(path: string): void {
    const rel = this.needFolder(path)
    this.notRoot(rel)
    const files = (dir: string): number => {
      let n = 0
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        if (d.isDirectory()) n += files(join(dir, d.name))
        else if (!/^\.(DS_Store|localized)$|^(Thumbs\.db|desktop\.ini)$/i.test(d.name)) n++
      }
      return n
    }
    const count = files(this.absOf(rel))
    if (count > 0) throw new AppError('NOTE-0013', { path: rel, files: count })
    try {
      // 남은 것은 빈 폴더와 시스템이 만든 표시 파일(.DS_Store 등)뿐이다
      rmSync(this.absOf(rel), { recursive: true })
    } catch (e) {
      const sysCode = (e as NodeJS.ErrnoException).code
      this.o.log.error('note.failed', { code: 'NOTE-0010', path: rel, sysCode, cause: describeCause(e) })
      throw new AppError('NOTE-0010', { path: rel, sysCode }, e)
    }
    this.o.log.info('note.folder.deleted', { path: rel })
    this.o.bus.emit({ name: 'note.folders' })
  }

  /** 노트를 다른 폴더로 옮긴다(folder가 ''면 노트 폴더 바로 아래). 같은 이름이 있으면 NOTE-0004 */
  move(id: string, folder: string): NoteMeta {
    const e = this.get(id)
    const dir = folder ? this.needFolder(folder) : ''
    const name = e.rel.slice(e.rel.lastIndexOf('/') + 1)
    const rel = (dir ? dir + '/' : '') + name
    if (rel === e.rel) return this.meta(e)
    if (this.relTaken(rel, e)) throw new AppError('NOTE-0004', { path: rel })
    const from = e.rel
    try {
      moveFile(this.absOf(from), this.absOf(rel))
    } catch (err) {
      const sysCode = (err as NodeJS.ErrnoException).code
      this.o.log.error('note.failed', { code: 'NOTE-0003', note: id, path: from, sysCode, cause: describeCause(err) })
      throw new AppError('NOTE-0003', { note: id, path: from, sysCode }, err)
    }
    this.moveEntry(e, rel)
    this.o.log.info('note.moved', { note: id, path: rel })
    this.o.bus.emit({ name: 'note.renamed', meta: this.meta(e), from })
    return this.meta(e)
  }

  /** Windows와 macOS 기본 파일 시스템은 대소문자를 구분하지 않으므로 무시하고 비교한다. */
  private relTaken(rel: string, except?: Entry): boolean {
    const lower = rel.toLowerCase()
    for (const e of this.byRel.values()) if (e !== except && e.rel.toLowerCase() === lower) return true
    return existsSync(this.absOf(rel)) && !(except && except.rel.toLowerCase() === lower)
  }

  /**
   * 화면의 편집을 저장한다.
   * @param baseHash 화면이 이 편집을 시작한 내용의 해시. 파일이 그 뒤에 밖에서 바뀌었으면 3자 병합한다.
   */
  update(id: string, content: string, baseHash: string): UpdateResult {
    const e = this.get(id)
    this.refresh(e)
    let text = normalizeNewlines(content)
    let merged = false
    if (baseHash !== e.hash) {
      const base = e.versions.get(baseHash)
      if (base === undefined) {
        this.o.log.warn('note.conflict', { code: 'NOTE-0008', note: id })
        return { status: 'conflict', meta: this.meta(e), theirs: e.content, code: 'NOTE-0008' }
      }
      const m = merge3(base, text, e.content)
      if (!m.clean) {
        this.o.log.warn('note.conflict', { code: 'NOTE-0005', note: id, conflicts: m.conflicts })
        return { status: 'conflict', meta: this.meta(e), theirs: e.content, code: 'NOTE-0005' }
      }
      text = m.text
      merged = true
    }
    if (text !== e.content) {
      this.writeEntry(e, text)
      this.o.log.info(merged ? 'note.merged' : 'note.saved', { note: id, bytes: e.size })
      this.o.bus.emit({ name: 'note.changed', meta: this.meta(e), origin: 'app' })
    }
    return merged ? { status: 'merged', meta: this.meta(e), content: text } : { status: 'saved', meta: this.meta(e) }
  }

  private writeEntry(e: Entry, text: string) {
    try {
      writeFileAtomic(this.absOf(e.rel), text)
    } catch (err) {
      const sysCode = (err as NodeJS.ErrnoException).code
      this.o.log.error('note.failed', { code: 'NOTE-0003', note: e.id, path: e.rel, sysCode, cause: describeCause(err) })
      throw new AppError('NOTE-0003', { note: e.id, path: e.rel, sysCode }, err)
    }
    this.setContent(e, text)
    this.saveIndex()
  }

  private setContent(e: Entry, text: string) {
    e.content = text
    e.hash = hashOf(text)
    e.rev++
    Object.assign(e, this.statOf(e.rel))
    e.versions.delete(e.hash)
    e.versions.set(e.hash, text)
    while (e.versions.size > KEEP_VERSIONS) e.versions.delete(e.versions.keys().next().value!)
    this.onContent?.(e.id, text)
  }

  rename(id: string, title: string): NoteMeta {
    const e = this.get(id)
    const name = titleToFileName(title)
    if (!name) throw new AppError('NOTE-0006', { titleLength: title.length })
    const folder = folderOf(e.rel)
    const rel = (folder ? folder + '/' : '') + name + '.md'
    if (rel === e.rel) {
      // 파일명은 그대로고 적은 제목만 달라진 경우(예: ':'을 '/'로)
      const before = this.display(e)
      this.setTitle(e, title)
      if (this.display(e) !== before) {
        this.saveIndex()
        this.o.bus.emit({ name: 'note.renamed', meta: this.meta(e), from: e.rel })
      }
      return this.meta(e)
    }
    if (this.relTaken(rel, e)) throw new AppError('NOTE-0004', { path: rel })
    const from = e.rel
    try {
      renameRetry(this.absOf(from), this.absOf(rel))
    } catch (err) {
      const sysCode = (err as NodeJS.ErrnoException).code
      this.o.log.error('note.failed', { code: 'NOTE-0003', note: id, path: from, sysCode, cause: describeCause(err) })
      throw new AppError('NOTE-0003', { note: id, path: from, sysCode }, err)
    }
    this.moveEntry(e, rel)
    this.setTitle(e, title)
    this.saveIndex()
    this.o.log.info('note.renamed', { note: id, path: rel })
    this.o.bus.emit({ name: 'note.renamed', meta: this.meta(e), from })
    return this.meta(e)
  }

  private moveEntry(e: Entry, rel: string) {
    this.byRel.delete(e.rel)
    e.rel = rel
    this.byRel.set(rel, e)
    Object.assign(e, this.statOf(rel))
    this.saveIndex()
  }

  async remove(id: string): Promise<void> {
    const e = this.get(id)
    this.forget(e)
    try {
      await this.o.trash(this.absOf(e.rel))
    } catch (err) {
      // 지우지 못했으면 목록에 되돌린다
      this.byId.set(e.id, e)
      this.byRel.set(e.rel, e)
      const sysCode = (err as NodeJS.ErrnoException).code
      this.o.log.error('note.failed', { code: 'NOTE-0010', note: id, path: e.rel, sysCode, cause: describeCause(err) })
      throw new AppError('NOTE-0010', { note: id, path: e.rel, sysCode }, err)
    }
    this.saveIndex()
    this.onContent?.(id, null)
    this.o.log.info('note.deleted', { note: id, path: e.rel, origin: 'app' })
    this.o.bus.emit({ name: 'note.deleted', id })
  }

  private forget(e: Entry) {
    this.byId.delete(e.id)
    this.byRel.delete(e.rel)
  }

  private saveIndex() {
    this.index.write({ v: 1, notes: [...this.byId.values()].map((e) => ({ id: e.id, rel: e.rel, hash: e.hash, title: this.display(e) === e.title ? e.title : undefined })) })
  }

  // ---- 외부 변경 ----

  /** 파일이 밖에서 바뀌었으면 받아들인다. 읽지 못하면 NOTE-0002 */
  private refresh(e: Entry): boolean {
    let text: string
    try {
      text = normalizeNewlines(readFileSync(this.absOf(e.rel), 'utf8'))
    } catch (err) {
      const sysCode = (err as NodeJS.ErrnoException).code
      if (sysCode === 'ENOENT') return false // 밖에서 지워짐. 감시기가 삭제로 처리한다. 저장하면 다시 생긴다.
      this.o.log.error('note.failed', { code: 'NOTE-0002', note: e.id, path: e.rel, sysCode, cause: describeCause(err) })
      throw new AppError('NOTE-0002', { note: e.id, path: e.rel, sysCode }, err)
    }
    if (hashOf(text) === e.hash) return false
    this.setContent(e, text)
    this.saveIndex()
    this.o.log.info('note.external', { note: e.id, path: e.rel, bytes: e.size })
    this.o.bus.emit({ name: 'note.changed', meta: this.meta(e), origin: 'external', content: text })
    return true
  }

  /** 감시기가 준비된 뒤에 끝난다. 그 전의 변경은 open()의 첫 읽기가 이미 담았다. */
  private async startWatching(): Promise<void> {
    const dirs = this.roots().map((r) => r.dir).filter((d) => existsSync(d))
    this.watcher = watch(dirs, {
      ignoreInitial: true,
      ignored: (p, stats) => {
        const name = p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1)
        if (!dirs.includes(p) && name.startsWith('.')) return true
        return !!stats?.isFile() && !/\.md$/i.test(name)
      },
      awaitWriteFinish: { stabilityThreshold: 60, pollInterval: 20 },
    })
    const guard = (fn: (abs: string) => void) => (abs: string) => {
      try {
        fn(abs)
      } catch (e) {
        // 처리기 안에서 이미 코드를 붙여 기록했다. AppError가 아니면 분류되지 않은 예외로 남긴다.
        if (!(e instanceof AppError)) this.o.log.error('note.failed', { code: 'CORE-0003', cause: describeCause(e) })
      }
    }
    this.watcher
      .on('add', guard((abs) => this.onFile(abs)))
      .on('change', guard((abs) => this.onFile(abs)))
      .on('unlink', guard((abs) => this.onUnlink(abs)))
      .on('addDir', () => this.o.bus.emit({ name: 'note.folders' }))
      .on('unlinkDir', () => this.o.bus.emit({ name: 'note.folders' }))
      .on('error', (e) => this.o.log.error('vault.watch.failed', { code: 'NOTE-0011', sysCode: (e as NodeJS.ErrnoException).code, cause: describeCause(e) }))
    await new Promise<void>((done) => this.watcher!.once('ready', () => done()))
  }

  private onFile(abs: string) {
    const rel = this.relOf(abs)
    const known = this.byRel.get(rel)
    if (known) {
      this.refresh(known)
      return
    }
    let text: string
    try {
      if (statSync(abs).size > MAX_NOTE_BYTES) return
      text = normalizeNewlines(readFileSync(abs, 'utf8'))
    } catch (err) {
      const sysCode = (err as NodeJS.ErrnoException).code
      if (sysCode === 'ENOENT') return
      this.o.log.warn('note.failed', { code: 'NOTE-0002', path: rel, sysCode, cause: describeCause(err) })
      return
    }
    // 방금 사라진 노트와 내용이 같으면 이동으로 본다(ID 유지)
    const h = hashOf(text)
    for (const [id, r] of this.removed) {
      if (r.entry.hash !== h) continue
      clearTimeout(r.timer)
      this.removed.delete(id)
      this.byId.set(id, r.entry)
      this.relocate(r.entry, rel)
      return
    }
    // 사라졌다는 알림이 뒤에 올 수 있으므로 잠깐 기다렸다가 새 노트로 받아들인다
    const waiting = this.appeared.get(rel)
    if (waiting) clearTimeout(waiting.timer)
    const timer = setTimeout(() => {
      this.appeared.delete(rel)
      if (this.byRel.has(rel)) return
      // 사라졌다는 알림을 놓친 경우: 내용이 같고 파일이 없어진 노트가 있으면 그 노트가 옮겨진 것이다
      for (const old of this.byId.values()) {
        if (old.hash === h && !existsSync(this.absOf(old.rel))) return this.relocate(old, rel)
      }
      const e = this.adopt(newId(), rel, text)
      this.saveIndex()
      this.o.log.info('note.created', { note: e.id, path: rel, bytes: e.size, origin: 'external' })
      this.o.bus.emit({ name: 'note.created', meta: this.meta(e) })
    }, Math.min(150, this.moveWindow))
    this.appeared.set(rel, { text, hash: h, timer })
  }

  private get moveWindow() {
    return this.o.moveWindowMs ?? 1500
  }

  /** 밖에서 옮겨진 노트를 새 경로에 붙인다. */
  private relocate(e: Entry, rel: string) {
    const from = e.rel
    this.byRel.delete(from)
    e.rel = rel
    this.byRel.set(rel, e)
    Object.assign(e, this.statOf(rel))
    this.saveIndex()
    this.o.log.info('note.moved', { note: e.id, path: rel })
    this.o.bus.emit({ name: 'note.renamed', meta: this.meta(e), from })
  }

  private onUnlink(abs: string) {
    const rel = this.relOf(abs)
    const e = this.byRel.get(rel)
    if (!e) return
    if (existsSync(abs)) return // 바꿔 넣기(원자적 저장) 중에 잠깐 사라진 것
    // 방금 나타난 파일과 내용이 같으면 이동으로 본다(ID 유지)
    for (const [newRel, w] of this.appeared) {
      if (w.hash !== e.hash) continue
      clearTimeout(w.timer)
      this.appeared.delete(newRel)
      this.relocate(e, newRel)
      return
    }
    this.forget(e)
    const timer = setTimeout(() => {
      this.removed.delete(e.id)
      this.saveIndex()
      this.onContent?.(e.id, null)
      this.o.log.info('note.deleted', { note: e.id, path: rel, origin: 'external' })
      this.o.bus.emit({ name: 'note.deleted', id: e.id })
    }, this.moveWindow)
    this.removed.set(e.id, { entry: e, timer })
  }
}

function snippetAt(content: string, at: number, len: number): string {
  const start = Math.max(0, content.lastIndexOf('\n', at - 1) + 1, at - 40)
  const endNl = content.indexOf('\n', at + len)
  const end = Math.min(endNl < 0 ? content.length : endNl, at + len + 60)
  return (start > 0 && content[start - 1] !== '\n' ? '…' : '') + content.slice(start, end).trim()
}
