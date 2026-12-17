// 파일 ID 등록부. 화면과 노트는 파일을 경로가 아니라 ID(krillspace://file/<ID>)로 가리킨다.
// - 검색 결과에는 임시 ID를 붙인다(메모리에만 둔다). 노트에 링크하면 files.json에 남긴다.
// - 메인은 ID가 있는 파일만 열거나 미리 보여 준다. 화면이 임의의 경로를 넘길 수 없다.
// - 절대 경로는 이 기기의 files.json에만 있다. 노트 본문에는 ID만 들어가므로 동기화되지 않는다.
// - 링크한 파일이 옮겨지면 이름으로 다시 찾아, 크기와 앞부분 해시가 같은 것으로 경로를 고친다.

import { createHash, randomBytes } from 'node:crypto'
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { AppError } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'
import type { JsonFile } from '../core/store'

export interface FileEntry {
  id: string
  /** 이 기기에서의 절대 경로 */
  path: string
  /** 링크할 때의 크기와 앞부분 해시. 옮겨진 파일을 알아보는 데 쓴다 */
  size?: number
  fp?: string
}

export interface FilesFile {
  v: 1
  files: FileEntry[]
}

export interface FileStat {
  size: number
  mtime: number
  isDir: boolean
}

const FP_BYTES = 64 * 1024
const MAX_TRANSIENT = 5000

export function statOf(path: string): FileStat | undefined {
  try {
    const st = statSync(path)
    return { size: st.size, mtime: Math.round(st.mtimeMs), isDir: st.isDirectory() }
  } catch {
    return undefined // 없거나 볼 수 없는 파일. 부르는 쪽이 없는 파일로 다룬다
  }
}

/** 크기와 앞 64KiB의 해시. 큰 파일도 빨리 비교한다 */
export function fingerprint(path: string, size: number): string {
  const buf = Buffer.alloc(Math.min(FP_BYTES, size))
  const fd = openSync(path, 'r')
  try {
    readSync(fd, buf, 0, buf.length, 0)
  } finally {
    closeSync(fd)
  }
  return createHash('sha256').update(String(size)).update(buf).digest('hex').slice(0, 32)
}

export class FileRegistry {
  private readonly byId = new Map<string, FileEntry>()
  private readonly byPath = new Map<string, string>()
  /** files.json에 남긴 ID */
  private readonly kept = new Set<string>()

  constructor(
    private readonly file: JsonFile<FilesFile>,
    private readonly log: ModuleLogger,
  ) {
    for (const e of file.read().files) {
      if (typeof e?.id !== 'string' || typeof e.path !== 'string') continue
      this.byId.set(e.id, e)
      this.byPath.set(e.path, e.id)
      this.kept.add(e.id)
    }
  }

  /** 경로에 ID를 붙인다. 이미 있으면 그 ID. 새 ID는 메모리에만 둔다 */
  handle(path: string): string {
    const known = this.byPath.get(path)
    if (known) return known
    const id = 'f' + randomBytes(8).toString('hex')
    this.byId.set(id, { id, path })
    this.byPath.set(path, id)
    this.trim()
    return id
  }

  private trim() {
    if (this.byId.size - this.kept.size <= MAX_TRANSIENT) return
    for (const [id, e] of this.byId) {
      if (this.kept.has(id)) continue
      this.byId.delete(id)
      this.byPath.delete(e.path)
      if (this.byId.size - this.kept.size <= MAX_TRANSIENT * 0.8) break
    }
  }

  has(id: string): boolean {
    return this.byId.has(id)
  }

  isKept(id: string): boolean {
    return this.kept.has(id)
  }

  get(id: string): FileEntry {
    const e = this.byId.get(id)
    if (!e) throw new AppError('SEARCH-0004', { file: id.slice(0, 20) })
    return e
  }

  nameOf(id: string): string | undefined {
    const e = this.byId.get(id)
    return e && basename(e.path).normalize('NFC')
  }

  /** 노트에 링크할 때: 다시 켜도 남도록 files.json에 적는다 */
  keep(id: string): FileEntry {
    const e = this.get(id)
    if (this.kept.has(id)) return e
    const st = statOf(e.path)
    if (st && !st.isDir) {
      e.size = st.size
      try {
        e.fp = fingerprint(e.path, st.size)
      } catch {
        e.fp = undefined // 읽을 수 없는 파일. 링크는 걸되, 옮겨지면 다시 찾지 못한다
      }
    }
    this.kept.add(id)
    this.save()
    this.log.info('file.linked', { file: id, bytes: e.size })
    return e
  }

  /**
   * 파일이 제자리에 있는지 본다. 없으면 같은 이름의 후보 가운데 크기와 앞부분 해시가 같은 것으로 경로를 고친다.
   * @param candidates 그 이름으로 찾은 경로들
   */
  async locate(id: string, candidates: (name: string) => Promise<string[]>): Promise<{ entry: FileEntry; stat: FileStat }> {
    const e = this.get(id)
    const st = statOf(e.path)
    if (st) return { entry: e, stat: st }
    if (e.fp !== undefined && e.size !== undefined) {
      for (const path of await candidates(basename(e.path))) {
        const cs = statOf(path)
        if (!cs || cs.isDir || cs.size !== e.size) continue
        let same = false
        try {
          same = fingerprint(path, cs.size) === e.fp
        } catch {
          same = false // 읽을 수 없는 후보는 건너뛴다
        }
        if (!same) continue
        this.byPath.delete(e.path)
        e.path = path
        this.byPath.set(path, id)
        if (this.kept.has(id)) this.save()
        this.log.info('file.relinked', { file: id })
        return { entry: e, stat: cs }
      }
    }
    this.log.warn('file.missing', { code: 'SEARCH-0005', file: id })
    throw new AppError('SEARCH-0005', { file: id })
  }

  /** 앱이 옮기거나 이름을 바꾼 것: 그 경로와 그 안의 항목들의 ID가 새 자리를 가리키게 한다 */
  moved(from: string, to: string): void {
    let changed = false
    const under = from.endsWith('/') || from.endsWith('\\') ? from : from + (from.includes('\\') && !from.includes('/') ? '\\' : '/')
    for (const [id, e] of this.byId) {
      if (e.path !== from && !e.path.startsWith(under)) continue
      const next = to + e.path.slice(from.length)
      this.byPath.delete(e.path)
      e.path = next
      this.byPath.set(next, id)
      if (this.kept.has(id)) changed = true
    }
    if (changed) this.save()
  }

  private save() {
    this.file.write({ v: 1, files: [...this.kept].map((id) => this.byId.get(id)!).filter(Boolean) })
  }

  /** 화면에 보일 폴더 경로. 홈 폴더는 ~ 로 줄인다 */
  static displayDir(path: string, home: string): string {
    const dir = dirname(path).normalize('NFC')
    const h = home.normalize('NFC')
    return h && (dir === h || dir.startsWith(h + '/') || dir.startsWith(h + '\\')) ? '~' + dir.slice(h.length) : dir
  }
}
