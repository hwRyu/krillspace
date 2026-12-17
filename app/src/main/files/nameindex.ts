// 훑을 폴더의 파일 이름 색인. OS의 검색 도구(Spotlight, Everything)가 없을 때 검색할 때마다 폴더를 훑지 않게,
// 뒤에서 한 번 훑어 이름과 폴더만 메모리에 둔다(디스크에 쓰지 않음). 검색은 메모리에서 거르므로 바로 끝난다.
// 다시 훑는 때: 켤 때, 훑을 폴더가 바뀔 때, 오래됐을 때(REFRESH_MS). 폴더 감시가 알린 바뀜은 그 자리만 곧바로 고친다.
// 색인이 아직 없으면 예전처럼 직접 훑는다(FolderScanProvider).

import { watch, type FSWatcher } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import type { ModuleLogger } from '../core/log'
import { matchesQuery, type FileQuery } from './query'
import { rootOf, type FileSearchProvider, type FindOptions, type ScanRoot } from './providers'

const SKIP_DIRS = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information'])
/** 색인에 두는 항목 수 한도(이름과 폴더 문자열. 대략 100바이트씩) */
export const MAX_ENTRIES = 1_000_000
/** 바뀜이 없어도 이만큼 지나면 검색할 때 뒤에서 다시 훑는다 */
export const REFRESH_MS = 10 * 60_000
/** 폴더 감시가 알린 바뀜을 모았다가 반영하기까지의 시간 */
export const SETTLE_MS = 300
/** 한 번에 모으는 바뀐 자리 수. 넘으면(많은 파일을 한꺼번에 복사 등) 통째로 다시 훑는다 */
const MAX_PENDING = 500

interface Entry {
  dir: string
  name: string
}

export interface NameIndexDeps {
  roots(): ScanRoot[]
  log: ModuleLogger
  now?: () => number
  /** 폴더 감시(시험에서 끔) */
  watch?: boolean
  maxEntries?: number
}

export class NameIndex {
  private entries: Entry[] = []
  private key = ''
  private builtAt = 0
  private building: Promise<void> | undefined
  private dirty = false
  /** 감시가 알린, 아직 반영하지 않은 자리 */
  private pending = new Map<string, { path: string; deep: boolean }>()
  private watchers: FSWatcher[] = []
  private settle: ReturnType<typeof setTimeout> | undefined
  private closed = false

  constructor(private readonly d: NameIndexDeps) {}

  private now(): number {
    return this.d.now ? this.d.now() : Date.now()
  }

  private rootsKey(): string {
    return JSON.stringify(this.d.roots().map(rootOf))
  }

  /** 지금의 훑을 폴더로 만든 색인이 있는가 */
  get ready(): boolean {
    return this.builtAt > 0 && this.key === this.rootsKey()
  }

  get size(): number {
    return this.entries.length
  }

  /** 색인을 (다시) 만든다. 이미 만드는 중이면 그것을 기다린다 */
  build(): Promise<void> {
    if (this.building) return this.building
    const p = this.walk().finally(() => {
      if (this.building === p) this.building = undefined
    })
    this.building = p
    return p
  }

  /** 폴더들을 훑어 out에 더한다(하위 폴더는 deep인 것만). 한도에 닿으면 멈춘다 */
  private async scan(queue: { dir: string; deep: boolean }[], out: Entry[], max: number): Promise<{ dirs: number; failed: number }> {
    let dirs = 0
    let failed = 0
    while (queue.length && out.length < max && !this.closed) {
      const { dir, deep } = queue.shift()!
      let list
      try {
        list = await readdir(dir, { withFileTypes: true })
      } catch {
        failed++ // 권한이 없거나 없어진 폴더는 건너뛴다
        continue
      }
      dirs++
      for (const e of list) {
        if (e.name.startsWith('.')) continue
        const isDir = e.isDirectory()
        if (isDir && deep && !SKIP_DIRS.has(e.name)) queue.push({ dir: join(dir, e.name), deep })
        if (isDir || e.isFile()) out.push({ dir, name: e.name })
        if (out.length >= max) break
      }
    }
    return { dirs, failed }
  }

  private async walk(): Promise<void> {
    const started = this.now()
    const key = this.rootsKey()
    const roots = this.d.roots().map(rootOf)
    const max = this.d.maxEntries ?? MAX_ENTRIES
    this.dirty = false
    this.pending.clear()
    const out: Entry[] = []
    const { dirs, failed } = await this.scan(
      roots.map((r) => ({ dir: r.path, deep: r.deep })),
      out,
      max,
    )
    if (this.closed) return
    this.entries = out
    this.key = key
    this.builtAt = this.now()
    this.rewatch(roots)
    this.d.log.info('file.names.indexed', { files: out.length, dirs, failed, cut: out.length >= max, ms: this.now() - started })
  }

  /** 훑을 폴더를 감시해 바뀐 자리만 곧바로 고친다. 감시할 수 없는 곳(네트워크 드라이브 등)은 REFRESH_MS마다 다시 훑는 것으로 맞춘다 */
  private rewatch(roots: { path: string; deep: boolean }[]): void {
    for (const w of this.watchers) w.close()
    this.watchers = []
    if (this.d.watch === false) return
    for (const r of roots) {
      try {
        const w = watch(r.path, { recursive: r.deep, persistent: false }, (_ev, name) => this.changed(r, name ? String(name) : undefined))
        w.on('error', () => w.close())
        this.watchers.push(w)
      } catch {
        // 감시를 못 하는 곳
      }
    }
  }

  private changed(root: { path: string; deep: boolean }, name: string | undefined): void {
    if (this.closed) return
    // 무엇이 바뀌었는지 모르면 통째로 다시 훑는다
    if (!name || this.pending.size >= MAX_PENDING) this.dirty = true
    else this.pending.set(join(root.path, name), root)
    if (this.settle) return
    this.settle = setTimeout(() => {
      this.settle = undefined
      void this.apply()
    }, SETTLE_MS)
    this.settle.unref?.()
  }

  /** 모아 둔 바뀐 자리를 색인에 반영한다: 그 자리(와 그 아래)를 빼고, 지금 있으면 다시 넣는다 */
  private async apply(): Promise<void> {
    if (this.building) await this.building
    if (this.dirty) return this.build()
    const changes = [...this.pending]
    this.pending.clear()
    if (!changes.length || this.closed) return
    const gone = new Set(changes.map(([p]) => p))
    const under = (dir: string): boolean => {
      for (let d = dir; ; ) {
        if (gone.has(d)) return true
        const up = dirname(d)
        if (up === d) return false
        d = up
      }
    }
    const kept = this.entries.filter((e) => !gone.has(join(e.dir, e.name)) && !under(e.dir))
    const max = this.d.maxEntries ?? MAX_ENTRIES
    for (const [path, root] of changes) {
      const rel = relative(root.path, path)
      const segs = rel.split(sep)
      // 훑을 폴더 밖, 숨김, 건너뛰는 폴더 안, 하위 폴더를 훑지 않는 곳의 깊은 자리는 넣지 않는다
      if (!rel || rel.startsWith('..') || segs.some((x) => x.startsWith('.') || SKIP_DIRS.has(x)) || (!root.deep && segs.length > 1)) continue
      let st
      try {
        st = await lstat(path)
      } catch {
        continue // 없어진 자리
      }
      if (!st.isDirectory() && !st.isFile()) continue
      if (kept.length >= max) break
      kept.push({ dir: dirname(path), name: basename(path) })
      if (st.isDirectory() && root.deep) await this.scan([{ dir: path, deep: true }], kept, max)
    }
    // 윈도우는 새 파일과 함께 그 폴더도 바뀌었다고 알린다. 폴더를 다시 훑으면 그 파일이 두 번 들어가므로 같은 자리는 하나만 둔다
    const seen = new Set<string>()
    const unique = kept.filter((e) => {
      const k = join(e.dir, e.name)
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
    if (!this.closed && !this.building) this.entries = unique
  }

  /** 색인에서 찾는다. 색인이 지금 폴더의 것이 아니면 undefined(부르는 쪽이 직접 훑는다). 오래됐으면 뒤에서 다시 만든다 */
  find(q: FileQuery, max: number): string[] | undefined {
    if (!this.ready) {
      void this.build()
      return undefined
    }
    if (this.now() - this.builtAt > REFRESH_MS) void this.build()
    const out: string[] = []
    for (const e of this.entries) {
      if (matchesQuery(q, e.name, e.dir)) {
        out.push(join(e.dir, e.name))
        if (out.length >= max) break
      }
    }
    return out
  }

  close(): void {
    this.closed = true
    if (this.settle) clearTimeout(this.settle)
    for (const w of this.watchers) w.close()
    this.watchers = []
  }
}

/** 색인이 있으면 색인에서, 없으면 직접 훑어 찾는다 */
export class IndexedScanProvider implements FileSearchProvider {
  readonly id = 'scan'
  constructor(
    private readonly index: NameIndex,
    private readonly fallback: FileSearchProvider,
  ) {}

  async find(q: FileQuery, max: number, o?: FindOptions): Promise<string[]> {
    return (o?.fresh ? undefined : this.index.find(q, max)) ?? this.fallback.find(q, max, o)
  }
}
