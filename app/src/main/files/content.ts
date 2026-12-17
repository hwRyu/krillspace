// 파일 내용 검색: 훑을 폴더(설정 > 파일의 폴더, 기본은 문서·데스크톱·다운로드)의 글자 파일과 문서(Word, Excel, PowerPoint, 한글, PDF)의
// 글을 뽑아 두고, 낱말로 찾는다(모든 낱말이 든 파일). 뜻으로 찾기는 AI가 여러 낱말로 바꿔 찾아 보완한다.
//
// - 뒤에서 천천히 돈다: 켜고 잠시 뒤 한 번, 그 뒤 정한 간격마다. 바뀐 파일(크기·고친 시각)만 다시 뽑고, 한 번에 한 파일씩.
// - 문서의 글은 AI의 file.text와 같은 숨은 창(extract.ts)이 뽑는다. 메인은 문서를 해석하지 않는다.
// - 뽑은 글은 앱 데이터 폴더의 content-index.bin에 이 기기의 저장용 키로 잠가 둔다(LocalBox). 파일 이름·경로·글은 로그에 남기지 않는다(수, 크기, 걸린 시간만).
// - 노트 폴더 안의 파일은 넣지 않는다(노트는 노트 검색이 찾는다).

import { readdir, readFile, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate'
import { join, relative, isAbsolute } from 'node:path'
import type { TextKind } from '../../shared/api'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import { kindOf, textKindOf } from './preview'
import { rootOf, type ScanRoot } from './providers'

/** 파일 하나에서 보관하는 글자 수 */
export const MAX_FILE_CHARS = 200_000
/** 모두 합쳐 보관하는 글자 수(메모리에 올리므로) */
export const MAX_TOTAL_CHARS = 60_000_000
/** 넣는 파일 수 */
export const MAX_FILES = 20_000
/** 글자 파일은 이 크기까지만 읽는다 */
const MAX_TEXT_BYTES = 2 * 1024 * 1024
/** 문서는 이 크기까지만 뽑는다 */
const MAX_DOC_BYTES = 30 * 1024 * 1024
/** 폴더를 훑을 때 들여다보는 항목 수 */
const MAX_VISITED = 300_000
const SKIP_DIRS = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information'])

export interface ContentEntry {
  /** 경로 */
  p: string
  /** 크기, 고친 시각(ms) */
  s: number
  m: number
  /** 뽑은 글(못 뽑았으면 빈 글) */
  t: string
}

export interface ContentHit {
  path: string
  snippet: string
  score: number
}

export interface ContentStatus {
  on: boolean
  files: number
  /** 지금 훑는 중인가 */
  running: boolean
  /** 마지막으로 다 훑은 때(ms). 아직이면 없음 */
  done?: number
}

export interface ContentDeps {
  /** 훑을 폴더(글자만 주면 하위 폴더까지) */
  roots(): ScanRoot[]
  /** 넣지 않을 폴더(노트 폴더) */
  skip(): string[]
  on(): boolean
  /** 문서의 글(숨은 창). 실패하면 던진다 */
  extract(file: { path: string; name: string; kind: TextKind; key: string }): Promise<string>
  /** 잠가 둔 색인 파일 읽기·쓰기. 없으면 undefined */
  load(): Uint8Array | undefined
  save(data: Uint8Array): void
  log: ModuleLogger
  now?(): number
  /** 문서 하나를 뽑은 뒤 쉬는 시간(앱이 바쁘지 않게) */
  restMs?: number
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 검색어를 낱말로: 따옴표로 묶은 것은 한 덩어리. 대소문자는 가리지 않는다 */
export function termsOf(query: string): string[] {
  const out: string[] = []
  for (const m of query.matchAll(/"([^"]+)"|(\S+)/g)) {
    const w = (m[1] ?? m[2] ?? '').trim().toLowerCase()
    if (w && !out.includes(w)) out.push(w)
  }
  return out.slice(0, 10)
}

/** 글에서 낱말이 든 곳의 앞뒤 */
export function snippetOf(text: string, at: number, len: number, width = 60): string {
  const from = Math.max(0, at - width)
  const to = Math.min(text.length, at + len + width)
  return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`
}

/** 모든 낱말이 든 글이면 점수와 보일 곳. 없으면 undefined */
export function matchText(text: string, name: string, terms: string[]): { score: number; snippet: string } | undefined {
  if (!terms.length) return undefined
  const lower = text.toLowerCase()
  const lname = name.toLowerCase()
  let score = 0
  let first = -1
  let firstLen = 0
  for (const w of terms) {
    const at = lower.indexOf(w)
    if (at < 0 && !lname.includes(w)) return undefined
    if (at >= 0) {
      // 많이 나올수록 조금씩 더(열 번까지)
      let n = 0
      for (let i = at; i >= 0 && n < 10; i = lower.indexOf(w, i + w.length)) n++
      score += 10 + n
      if (first < 0 || at < first) {
        first = at
        firstLen = w.length
      }
    }
    if (lname.includes(w)) score += 15
  }
  return { score, snippet: first >= 0 ? snippetOf(text, first, firstLen) : '' }
}

const inside = (path: string, dir: string) => {
  const r = relative(dir, path)
  return r === '' || (!!r && !r.startsWith('..') && !isAbsolute(r))
}

/** 내용을 뽑을 수 있는 파일인가 */
export function indexable(name: string): 'text' | TextKind | undefined {
  const doc = textKindOf(name)
  if (doc) return doc
  const k = kindOf(name, false)
  return k === 'text' || k === 'markdown' ? 'text' : undefined
}

export class ContentIndex {
  private entries = new Map<string, ContentEntry>()
  private total = 0
  private running = false
  private loaded = false
  private doneAt?: number
  private stopped = false
  private dirty = false

  constructor(private readonly d: ContentDeps) {}

  status(): ContentStatus {
    return { on: this.d.on(), files: this.entries.size, running: this.running, ...(this.doneAt ? { done: this.doneAt } : {}) }
  }

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    try {
      const raw = this.d.load()
      if (!raw) return
      const data = JSON.parse(strFromU8(gunzipSync(raw))) as { v?: number; files?: ContentEntry[] }
      if (data.v !== 1 || !Array.isArray(data.files)) throw new Error('shape')
      for (const e of data.files) {
        if (typeof e?.p !== 'string' || typeof e.s !== 'number' || typeof e.m !== 'number' || typeof e.t !== 'string') continue
        this.entries.set(e.p, e)
        this.total += e.t.length
      }
    } catch {
      // 열지 못하면(키가 바뀜, 파일이 깨짐) 처음부터 다시 만든다
      this.entries.clear()
      this.total = 0
      this.d.log.info('file.index.reset', {})
    }
  }

  private persist(): void {
    if (!this.dirty) return
    this.dirty = false
    this.d.save(gzipSync(strToU8(JSON.stringify({ v: 1, files: [...this.entries.values()] })), { level: 6 }))
  }

  /** 끄면 보관한 글을 지운다 */
  clear(): void {
    this.entries.clear()
    this.total = 0
    this.dirty = true
    this.persist()
  }

  stop(): void {
    this.stopped = true
  }

  /** 훑을 파일(경로, 크기, 고친 시각, 종류) */
  private async walk(): Promise<{ path: string; size: number; mtime: number; kind: 'text' | TextKind }[]> {
    const out: { path: string; size: number; mtime: number; kind: 'text' | TextKind }[] = []
    const skip = this.d.skip()
    const queue = this.d.roots().map(rootOf).map((r) => ({ dir: r.path, deep: r.deep }))
    let visited = 0
    while (queue.length && out.length < MAX_FILES && visited < MAX_VISITED && !this.stopped) {
      const { dir, deep } = queue.shift()!
      if (skip.some((s) => inside(dir, s))) continue
      let list
      try {
        list = await readdir(dir, { withFileTypes: true })
      } catch {
        continue // 권한이 없는 폴더
      }
      for (const e of list) {
        visited++
        if (e.name.startsWith('.') || e.name.startsWith('~$')) continue
        const p = join(dir, e.name)
        if (e.isDirectory()) {
          if (deep && !SKIP_DIRS.has(e.name)) queue.push({ dir: p, deep })
          continue
        }
        if (!e.isFile()) continue
        const kind = indexable(e.name)
        if (!kind) continue
        try {
          const st = await stat(p)
          if (st.size > (kind === 'text' ? MAX_TEXT_BYTES : MAX_DOC_BYTES)) continue
          out.push({ path: p, size: st.size, mtime: Math.floor(st.mtimeMs), kind })
        } catch {
          /* 그사이 없어짐 */
        }
        if (out.length >= MAX_FILES) break
      }
    }
    return out
  }

  /** 한 번 훑어 바뀐 파일을 다시 뽑는다. 이미 도는 중이면 그것을 기다리지 않고 끝낸다 */
  async scan(): Promise<void> {
    if (this.running || this.stopped) return
    this.load()
    if (!this.d.on()) return
    this.running = true
    const started = (this.d.now ?? Date.now)()
    let added = 0
    let failed = 0
    let removed = 0
    try {
      const found = await this.walk()
      const seen = new Set(found.map((f) => f.path))
      for (const p of [...this.entries.keys()]) {
        if (!seen.has(p)) {
          this.total -= this.entries.get(p)!.t.length
          this.entries.delete(p)
          removed++
          this.dirty = true
        }
      }
      let since = 0
      for (const f of found) {
        if (this.stopped || !this.d.on()) break
        const old = this.entries.get(f.path)
        if (old && old.s === f.size && old.m === f.mtime) continue
        if (!old && this.total >= MAX_TOTAL_CHARS) continue
        let text = ''
        try {
          if (f.kind === 'text') {
            const buf = await readFile(f.path)
            // 글자가 아닌 파일(NUL이 든 것)은 넣지 않는다
            text = buf.subarray(0, 8192).includes(0) ? '' : buf.toString('utf8')
          } else {
            const name = f.path.split(/[\\/]/).pop() ?? ''
            text = await this.d.extract({ path: f.path, name, kind: f.kind, key: `c${createHash('sha256').update(f.path).digest('hex').slice(0, 16)}:${f.size}:${f.mtime}` })
            await sleep(this.d.restMs ?? 50)
          }
        } catch {
          failed++
        }
        text = text.slice(0, MAX_FILE_CHARS)
        this.total += text.length - (old?.t.length ?? 0)
        this.entries.set(f.path, { p: f.path, s: f.size, m: f.mtime, t: text })
        this.dirty = true
        added++
        // 오래 걸리면 중간에도 저장한다
        if (++since >= 200) {
          since = 0
          this.persist()
        }
      }
      this.persist()
      this.doneAt = (this.d.now ?? Date.now)()
      this.d.log.info('file.index.done', { files: this.entries.size, added, removed, failed, chars: this.total, ms: this.doneAt - started })
    } catch (e) {
      const err = new AppError('SEARCH-0006', { files: this.entries.size }, e)
      this.d.log.warn('file.index.failed', { code: err.code, ...err.context, cause: describeCause(e) })
    } finally {
      this.running = false
    }
  }

  /** 낱말이 모두 든 파일. 파일 이름에 든 낱말도 친다 */
  search(query: string, limit: number): ContentHit[] {
    this.load()
    if (!this.d.on()) return []
    const terms = termsOf(query)
    if (!terms.length) return []
    const hits: ContentHit[] = []
    for (const e of this.entries.values()) {
      if (!e.t) continue
      const m = matchText(e.t, e.p.split(/[\\/]/).pop() ?? '', terms)
      if (m) hits.push({ path: e.p, snippet: m.snippet, score: m.score })
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit)
  }

  /** 시험용: 보관한 파일 수와 글자 수 */
  get size(): { files: number; chars: number } {
    return { files: this.entries.size, chars: this.total }
  }
}


