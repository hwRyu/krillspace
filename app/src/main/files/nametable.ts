// 파일 이름 색인의 저장 모양. 파일마다 작은 객체를 두지 않고, 이름은 큰 바이트 덩어리 하나에 이어 붙이고
// 파일마다 숫자 몇 개(어느 폴더 안인지, 덩어리의 어디부터인지)만 둔다. 폴더 경로는 따로 두지 않고
// "부모 항목 번호"를 따라 올라가 만든다(폴더도 항목 하나다). 파일 하나에 대략 이름 길이의 두 배 + 13바이트.
//
//   low   NFC·소문자 이름     \0이름\0이름\0…   검색어를 Buffer.indexOf로 찾는다(이름을 하나씩 글자로 풀지 않는다)
//   orig  원래 이름(UTF-8)  low와 다른 이름만(대문자가 있거나 NFC가 아닌 것). 경로를 돌려줄 때
//   parent  부모 항목 번호. 0 이상이면 항목, 음수면 -(뿌리 번호)-1. 부모는 언제나 자식보다 앞에 있다
//   flags   1: 지움(바뀐 자리를 고칠 때), 2: 폴더, 4: 원래 이름이 orig에 따로 있음
//
// 지운 항목은 표시만 하고, 많아지면 한 번에 당겨 채운다(compact).

import { join } from 'node:path'
import { matchesQuery, type FileQuery } from './query'

const DEAD = 1
const DIR = 2
const CASED = 4

class Bytes {
  buf: Buffer
  len = 0
  constructor(size: number) {
    this.buf = Buffer.allocUnsafe(size)
    this.buf[0] = 0
    this.len = 1 // 맨 앞의 \0
  }
  /** 이름을 붙이고 그 시작 자리를 돌려준다. 뒤에 \0을 붙인다 */
  push(s: string): number {
    const need = Buffer.byteLength(s) + 1
    if (this.len + need > this.buf.length) {
      const next = Buffer.allocUnsafe(Math.max(this.buf.length * 2, this.len + need))
      this.buf.copy(next, 0, 0, this.len)
      this.buf = next
    }
    const at = this.len
    this.len += this.buf.write(s, at)
    this.buf[this.len++] = 0
    return at
  }
  get(at: number): string {
    return this.buf.toString('utf8', at, this.buf.indexOf(0, at))
  }
  /** 남는 자리를 버린다 */
  trim(): void {
    if (this.buf.length > this.len) this.buf = Buffer.from(this.buf.subarray(0, this.len))
  }
}

function grow<T extends Int32Array | Uint32Array | Uint8Array>(a: T, n: number): T {
  if (n <= a.length) return a
  const next = new (a.constructor as { new (n: number): T })(Math.max(a.length * 2, n))
  next.set(a)
  return next
}

function fit<T extends Int32Array | Uint32Array | Uint8Array>(a: T, n: number): T {
  return a.length > n ? (a.slice(0, Math.max(n, 1)) as T) : a
}

export class NameTable {
  /** 뿌리(훑을 폴더)의 전체 경로 */
  readonly roots: string[]
  private n = 0
  private deadCount = 0
  private parent = new Int32Array(1024)
  private origAt = new Uint32Array(1024)
  private lowAt = new Uint32Array(1024)
  private flags = new Uint8Array(1024)
  private orig = new Bytes(4 * 1024)
  private low = new Bytes(64 * 1024)

  constructor(roots: string[]) {
    this.roots = roots
  }

  /** 살아 있는 항목 수 */
  get size(): number {
    return this.n - this.deadCount
  }

  /** 대략의 메모리(바이트). 로그에 남긴다 */
  get bytes(): number {
    return this.orig.buf.length + this.low.buf.length + this.parent.length * 13
  }

  /** 다 만든 뒤: 늘리며 남긴 빈자리를 버린다 */
  trim(): void {
    this.parent = fit(this.parent, this.n)
    this.origAt = fit(this.origAt, this.n)
    this.lowAt = fit(this.lowAt, this.n)
    this.flags = fit(this.flags, this.n)
    this.orig.trim()
    this.low.trim()
  }

  /** 항목을 더하고 번호를 돌려준다. parent: 항목 번호, 또는 rootRef(뿌리 번호) */
  add(parent: number, name: string, isDir: boolean): number {
    const i = this.n++
    if (i >= this.parent.length) {
      this.parent = grow(this.parent, i + 1)
      this.origAt = grow(this.origAt, i + 1)
      this.lowAt = grow(this.lowAt, i + 1)
      this.flags = grow(this.flags, i + 1)
    }
    const low = name.normalize('NFC').toLowerCase()
    this.parent[i] = parent
    this.lowAt[i] = this.low.push(low)
    this.origAt[i] = low === name ? 0 : this.orig.push(name)
    this.flags[i] = (isDir ? DIR : 0) | (low === name ? 0 : CASED)
    return i
  }

  /** 디스크에 둘 모양(지운 항목이 없을 때만 부른다): 머리(JSON 길이 4바이트 + JSON) 뒤에 배열과 덩어리를 차례로 */
  toBytes(extra: Record<string, unknown>): Buffer {
    this.trim()
    const head = Buffer.from(JSON.stringify({ v: 1, ...extra, roots: this.roots, n: this.n, dead: this.deadCount, orig: this.orig.len, low: this.low.len }))
    const len = Buffer.alloc(4)
    len.writeUInt32LE(head.length)
    const part = (a: Int32Array | Uint32Array | Uint8Array) => Buffer.from(a.buffer, a.byteOffset, this.n * a.BYTES_PER_ELEMENT)
    return Buffer.concat([len, head, part(this.parent), part(this.origAt), part(this.lowAt), part(this.flags), this.orig.buf.subarray(0, this.orig.len), this.low.buf.subarray(0, this.low.len)])
  }

  /** toBytes로 둔 것을 되살린다. 모양이 맞지 않으면 undefined */
  static fromBytes(b: Uint8Array): { table: NameTable; head: Record<string, unknown> } | undefined {
    try {
      const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength)
      const hl = buf.readUInt32LE(0)
      const head = JSON.parse(buf.toString('utf8', 4, 4 + hl)) as { v: number; roots: string[]; n: number; dead: number; orig: number; low: number }
      if (head.v !== 1 || !Array.isArray(head.roots) || head.dead !== 0) return undefined
      const n = head.n
      let at = 4 + hl
      const take = (bytes: number) => {
        const out = new Uint8Array(bytes)
        out.set(buf.subarray(at, at + bytes))
        at += bytes
        return out.buffer
      }
      const t = new NameTable(head.roots)
      t.n = n
      t.parent = new Int32Array(take(n * 4))
      t.origAt = new Uint32Array(take(n * 4))
      t.lowAt = new Uint32Array(take(n * 4))
      t.flags = new Uint8Array(take(n))
      t.orig.buf = Buffer.from(take(head.orig))
      t.orig.len = head.orig
      t.low.buf = Buffer.from(take(head.low))
      t.low.len = head.low
      if (at !== buf.length || t.orig.buf[0] !== 0 || t.low.buf[0] !== 0) return undefined
      return { table: t, head }
    } catch {
      return undefined
    }
  }

  static rootRef(r: number): number {
    return -r - 1
  }

  name(i: number): string {
    return this.flags[i] & CASED ? this.orig.get(this.origAt[i]) : this.low.get(this.lowAt[i])
  }

  isDir(i: number): boolean {
    return (this.flags[i] & DIR) !== 0
  }

  alive(i: number): boolean {
    return i >= 0 && i < this.n && (this.flags[i] & DEAD) === 0
  }

  /** 항목이 든 폴더의 전체 경로. cache: 한 번의 검색 동안 폴더 경로를 다시 만들지 않게 */
  dirOf(i: number, cache?: Map<number, string>): string {
    const p = this.parent[i]
    if (p < 0) return this.roots[-p - 1]
    const hit = cache?.get(p)
    if (hit !== undefined) return hit
    const d = join(this.dirOf(p, cache), this.name(p))
    cache?.set(p, d)
    return d
  }

  pathOf(i: number, cache?: Map<number, string>): string {
    return join(this.dirOf(i, cache), this.name(i))
  }

  /** 덩어리의 자리 at가 속한 항목(starts는 오름차순) */
  private entryAt(starts: Uint32Array, at: number): number {
    let lo = 0
    let hi = this.n - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (starts[mid] <= at) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  /** 부모가 parent이고 이름이 정확히 name인 살아 있는 항목 */
  child(parent: number, name: string): number {
    const needle = Buffer.from('\0' + name.normalize('NFC').toLowerCase() + '\0')
    const buf = this.low.buf
    for (let at = buf.indexOf(needle, 0); at >= 0 && at + needle.length <= this.low.len; at = buf.indexOf(needle, at + 1)) {
      const i = this.entryAt(this.lowAt, at + 1)
      if (this.lowAt[i] === at + 1 && this.parent[i] === parent && this.alive(i) && this.name(i) === name) return i
    }
    return -1
  }

  /** 지운다(그 아래 항목은 settle()에서 함께 지운다) */
  kill(i: number): void {
    if (!this.alive(i)) return
    this.flags[i] |= DEAD
    this.deadCount++
  }

  /** 지운 폴더 아래의 항목도 지운다. 부모가 자식보다 앞에 있으므로 한 번 지나가면 된다 */
  settle(): void {
    for (let i = 0; i < this.n; i++) {
      const p = this.parent[i]
      if (p >= 0 && (this.flags[i] & DEAD) === 0 && (this.flags[p] & DEAD) !== 0) {
        this.flags[i] |= DEAD
        this.deadCount++
      }
    }
    if (this.deadCount > 10_000 && this.deadCount > this.n / 3) this.compact()
  }

  /** 지운 항목을 빼고 당겨 채운다 */
  private compact(): void {
    const next = new NameTable(this.roots)
    const map = new Int32Array(this.n)
    for (let i = 0; i < this.n; i++) {
      if (this.flags[i] & DEAD) {
        map[i] = -1
        continue
      }
      const p = this.parent[i]
      map[i] = next.add(p < 0 ? p : map[p], this.name(i), this.isDir(i))
    }
    Object.assign(this, { n: next.n, deadCount: 0, parent: next.parent, origAt: next.origAt, lowAt: next.lowAt, flags: next.flags, orig: next.orig, low: next.low })
  }

  /**
   * 검색어에 맞는 경로를 max개까지. 가장 긴 낱말(없으면 확장자 하나)을 소문자 덩어리에서 바로 찾아 후보를 고르고,
   * 후보만 이름과 폴더를 풀어 검색어 전체(경로 조건, under 포함)를 맞춰 본다.
   */
  find(q: FileQuery, max: number): string[] {
    const out: string[] = []
    const cache = new Map<number, string>()
    const buf = this.low.buf
    const terms = q.terms.map((x) => Buffer.from(x))
    const exts = q.exts.map((x) => Buffer.from('.' + x))
    /** 이름을 글자로 풀기 전에 바이트로 먼저 거른다: 모든 낱말이 들었고 확장자 하나로 끝나는가 */
    const quick = (i: number): boolean => {
      const start = this.lowAt[i]
      const end = buf.indexOf(0, start)
      if (exts.length && !exts.some((e) => end - start >= e.length && buf.compare(e, 0, e.length, end - e.length, end) === 0)) return false
      if (terms.length > 1) {
        const name = buf.subarray(start, end)
        if (!terms.every((x) => name.indexOf(x) >= 0)) return false
      }
      return true
    }
    const check = (i: number) => {
      if (!this.alive(i) || !quick(i)) return
      const name = this.name(i)
      const dir = this.dirOf(i, cache)
      if (matchesQuery(q, name, dir)) out.push(join(dir, name))
    }
    const word = [...q.terms].sort((a, b) => b.length - a.length)[0]
    const needle = word ? Buffer.from(word) : q.exts.length === 1 ? Buffer.from('.' + q.exts[0] + '\0') : undefined
    if (!needle) {
      for (let i = 0; i < this.n && out.length < max; i++) check(i)
      return out
    }
    for (let at = buf.indexOf(needle, 1); at >= 0 && at + needle.length <= this.low.len && out.length < max; ) {
      const i = this.entryAt(this.lowAt, at)
      check(i)
      // 같은 이름 안에서 또 맞아도 한 번만: 다음 항목부터
      const nextStart = i + 1 < this.n ? this.lowAt[i + 1] : this.low.len
      at = buf.indexOf(needle, nextStart)
    }
    return out
  }
}
