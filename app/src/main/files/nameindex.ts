// 훑을 폴더의 파일 이름 색인. OS의 검색 도구(Spotlight, Everything)가 없을 때 검색할 때마다 폴더를 훑지 않게,
// 뒤에서 한 번 훑어 이름과 폴더만 메모리에 둔다(디스크에 쓰지 않음). 검색은 메모리에서 거르므로 바로 끝난다.
// 저장 모양은 nametable.ts: 이름을 바이트 덩어리에 이어 붙여 파일 하나에 수십 바이트만 쓴다(드라이브 전체도 담을 수 있게).
// 다시 훑는 때: 켤 때, 훑을 폴더가 바뀔 때, 오래됐을 때(REFRESH_MS). 폴더 감시가 알린 바뀜은 그 자리만 곧바로 고친다.
// 색인이 아직 없으면 예전처럼 직접 훑는다(FolderScanProvider).

import { watch, type FSWatcher } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import type { ModuleLogger } from '../core/log'
import { isUnder, type FileQuery } from './query'
import { NameTable } from './nametable'
import { rootOf, type FileSearchProvider, type FindOptions, type ScanRoot } from './providers'

const SKIP_DIRS = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information'])
/** 색인에 두는 항목 수 한도(nametable.ts의 모양으로 항목 하나에 대략 50바이트: 300만 개면 150MB 안팎) */
export const MAX_ENTRIES = 3_000_000
/** 바뀜이 없어도 이만큼 지나면 검색할 때 뒤에서 다시 훑는다 */
export const REFRESH_MS = 10 * 60_000
/** 폴더 감시가 알린 바뀜을 모았다가 반영하기까지의 시간 */
export const SETTLE_MS = 300
/** 한 번에 모으는 바뀐 자리 수. 넘으면(많은 파일을 한꺼번에 복사 등) 통째로 다시 훑는다 */
const MAX_PENDING = 500

export interface NameIndexDeps {
  roots(): ScanRoot[]
  log: ModuleLogger
  now?: () => number
  /** 폴더 감시(시험에서 끔) */
  watch?: boolean
  maxEntries?: number
  /** 훑지 않을 폴더(전체 경로). 드라이브 전체를 훑을 때 C:\Windows 같은 곳 */
  skip?(path: string): boolean
  /** 다 만들었을 때(화면에 "색인하는 중"을 거두게 알린다) */
  onBuilt?(): void
  /** 바뀜이 없어도 다시 훑기까지(기본 REFRESH_MS). 드라이브 전체처럼 큰 곳은 감시에 맡기고 길게 둔다 */
  refreshMs?(): number
  /** 지난번에 만든 색인(다시 켤 때 처음부터 훑는 동안 그것으로 찾는다). 다 만들 때마다 save로 둔다 */
  load?(): Uint8Array | undefined
  save?(data: Uint8Array): void
}

/** 훑을 차례: 폴더 경로와 그 폴더를 가리키는 항목 번호(뿌리면 NameTable.rootRef) */
interface Job {
  dir: string
  ref: number
  deep: boolean
}

export class NameIndex {
  private table = new NameTable([])
  private key = ''
  private builtAt = 0
  private building: Promise<void> | undefined
  private dirty = false
  /** 감시가 알린, 아직 반영하지 않은 자리 */
  private pending = new Map<string, { path: string; deep: boolean }>()
  private watchers: FSWatcher[] = []
  private settle: ReturnType<typeof setTimeout> | undefined
  private closed = false

  constructor(private readonly d: NameIndexDeps) {
    let saved: Uint8Array | undefined
    try {
      saved = d.load?.()
    } catch {
      saved = undefined // 못 읽으면 처음처럼 만든다
    }
    const got = saved && NameTable.fromBytes(saved)
    if (got && typeof got.head['key'] === 'string' && typeof got.head['builtAt'] === 'number') this.saved = { table: got.table, key: got.head['key'], builtAt: got.head['builtAt'] }
  }

  /** 디스크에 둔 지난번 색인. 훑을 곳이 그때와 같아지면(윈도우는 Everything을 알아본 뒤) 그것을 쓴다 */
  private saved: { table: NameTable; key: string; builtAt: number } | undefined

  private adopt(): void {
    const s = this.saved
    if (!s || this.building || s.key !== this.rootsKey() || this.key === s.key) return
    this.saved = undefined
    this.table = s.table
    this.key = s.key
    // 지난번 시각 그대로: 오래됐으면 뒤에서 다시 만든다(그동안 이것으로 찾는다)
    this.builtAt = Math.min(s.builtAt, this.now())
    this.d.log.info('file.names.loaded', { files: this.table.size })
  }

  /** 색인이 없거나 오래됐으면 다시 만든다 */
  refresh(): Promise<void> {
    const fresh = this.ready && this.now() - this.builtAt <= this.refreshMs
    // 지금 훑을 곳의 것이 아니면 버린다(메모리를 잡고 있지 않게)
    this.saved = undefined
    return fresh ? Promise.resolve() : this.build()
  }

  private get refreshMs(): number {
    return this.d.refreshMs?.() ?? REFRESH_MS
  }

  private now(): number {
    return this.d.now ? this.d.now() : Date.now()
  }

  private rootsKey(): string {
    return JSON.stringify(this.d.roots().map(rootOf))
  }

  /** 지금의 훑을 폴더로 만든 색인이 있는가 */
  get ready(): boolean {
    this.adopt()
    return this.builtAt > 0 && this.key === this.rootsKey()
  }

  /** 폴더 dir 아래(하위 폴더까지)가 모두 색인에 들어 있는가: 하위 폴더까지 훑는 폴더 안이고 색인이 지금 것 */
  covers(dir: string): boolean {
    return this.ready && this.d.roots().map(rootOf).some((r) => r.deep && isUnder(dir, r.path))
  }

  /** 지금 만드는 중인가(처음이든 다시든) */
  get busy(): boolean {
    return !!this.building
  }

  get size(): number {
    return this.table.size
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

  /** 폴더들을 훑어 표에 더한다(하위 폴더는 deep인 것만). 한도에 닿으면 멈춘다 */
  private async scan(t: NameTable, queue: Job[], max: number): Promise<{ dirs: number; failed: number }> {
    let dirs = 0
    let failed = 0
    let n = 0
    while (queue.length && t.size < max && !this.closed) {
      const { dir, ref, deep } = queue.shift()!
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
        if (!isDir && !e.isFile()) continue
        const path = join(dir, e.name)
        if (isDir && this.d.skip?.(path)) continue
        const i = t.add(ref, e.name, isDir)
        if (isDir && deep && !SKIP_DIRS.has(e.name)) queue.push({ dir: path, ref: i, deep })
        if (t.size >= max) break
      }
      // 드라이브 전체처럼 큰 곳: 가끔 다른 일(검색 등)에 자리를 내준다
      if (++n % 200 === 0) await new Promise((r) => setImmediate(r))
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
    const t = new NameTable(roots.map((r) => r.path))
    const { dirs, failed } = await this.scan(
      t,
      roots.map((r, i) => ({ dir: r.path, ref: NameTable.rootRef(i), deep: r.deep })),
      max,
    )
    if (this.closed) return
    t.trim()
    this.table = t
    this.key = key
    this.builtAt = this.now()
    this.rewatch(roots)
    try {
      this.d.save?.(t.toBytes({ key, builtAt: this.builtAt }))
    } catch {
      // 두지 못하면 다음에 켤 때 처음부터 훑는다
    }
    this.d.onBuilt?.()
    this.d.log.info('file.names.indexed', { files: t.size, dirs, failed, cut: t.size >= max, mb: Math.round(t.bytes / 1e5) / 10, ms: this.now() - started })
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
    // 숨김·건너뛰는 폴더 안의 바뀜(임시 파일, node_modules 등)은 세지도 않는다: 드라이브 전체를 볼 때 이것들로 통째로 다시 훑지 않게
    if (name && (name.split(/[\\/]/).some((x) => x.startsWith('.') || SKIP_DIRS.has(x)) || this.d.skip?.(join(root.path, name)) || this.skipped(join(root.path, name)))) return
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

  /** 훑지 않는 폴더 아래인가 */
  private skipped(path: string): boolean {
    if (!this.d.skip) return false
    for (let p = dirname(path); ; ) {
      if (this.d.skip(p)) return true
      const up = dirname(p)
      if (up === p) return false
      p = up
    }
  }

  /** 경로가 가리키는 항목 번호. 뿌리면 rootRef, 없으면 undefined */
  private refOf(path: string): number | undefined {
    const t = this.table
    const r = t.roots.indexOf(path)
    if (r >= 0) return NameTable.rootRef(r)
    const up = dirname(path)
    if (up === path) return undefined
    const parent = this.refOf(up)
    if (parent === undefined) return undefined
    const i = t.child(parent, basename(path))
    return i >= 0 ? i : undefined
  }

  /** 모아 둔 바뀐 자리를 색인에 반영한다: 그 자리(와 그 아래)를 지우고, 지금 있으면 다시 넣는다 */
  private async apply(): Promise<void> {
    if (this.building) await this.building
    if (this.dirty) return this.build()
    // 짧은 경로부터: 폴더를 다시 훑으면 그 안에서 알린 자리는 따로 넣지 않는다(윈도우는 새 파일과 함께 그 폴더도 알린다)
    const changes = [...this.pending].sort((a, b) => a[0].length - b[0].length)
    this.pending.clear()
    if (!changes.length || this.closed) return
    const t = this.table
    for (const [path] of changes) {
      const i = this.refOf(path)
      if (i !== undefined && i >= 0) t.kill(i)
    }
    t.settle()
    const max = this.d.maxEntries ?? MAX_ENTRIES
    const rescanned: string[] = []
    for (const [path, root] of changes) {
      const rel = relative(root.path, path)
      const segs = rel.split(sep)
      // 훑을 폴더 밖, 숨김, 건너뛰는 폴더 안, 하위 폴더를 훑지 않는 곳의 깊은 자리는 넣지 않는다
      if (!rel || rel.startsWith('..') || segs.some((x) => x.startsWith('.') || SKIP_DIRS.has(x)) || (!root.deep && segs.length > 1)) continue
      if (rescanned.some((d) => isUnder(path, d))) continue
      let st
      try {
        st = await lstat(path)
      } catch {
        continue // 없어진 자리
      }
      if (!st.isDirectory() && !st.isFile()) continue
      if (t.size >= max) break
      const parent = this.refOf(dirname(path))
      if (parent === undefined || (parent >= 0 && !t.alive(parent))) continue
      if (t.child(parent, basename(path)) >= 0) continue
      if (st.isDirectory() && this.d.skip?.(path)) continue
      const i = t.add(parent, basename(path), st.isDirectory())
      if (st.isDirectory() && root.deep) {
        rescanned.push(path)
        await this.scan(t, [{ dir: path, ref: i, deep: true }], max)
      }
    }
  }

  /** 색인에서 찾는다. 색인이 지금 폴더의 것이 아니면 undefined(부르는 쪽이 직접 훑는다). 오래됐으면 뒤에서 다시 만든다 */
  find(q: FileQuery, max: number): string[] | undefined {
    if (!this.ready) {
      void this.build()
      return undefined
    }
    if (this.now() - this.builtAt > this.refreshMs) void this.build()
    return this.table.find(q, max)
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
