// 파일 보관 층(블롭): 첨부 파일의 바이트를 그 해시(SHA-256)로 이름 붙여 워크스페이스 폴더의 blobs/에 둔다.
// 첨부는 파일마다 만든 키로 잠가서 보관하고 주고받는다(format/blob.ts). 해시는 잠근 바이트의 것이고, 키는 메시지 안에만 있다.
// 그래서 해시를 아는 멤버 기기가 조각을 청해 받아도, 그 메시지를 읽을 수 없으면(비공개 채널) 내용을 풀 수 없다.
// 암호화하기 전에 올린 첨부(키가 없는 것)는 예전 그대로 평문으로 남아 있다.
// 변경 기록에는 해시, 이름, 크기만 싣고(format/change.ts의 fs), 실제 바이트는 필요할 때(미리보기, 저장) 연결된 기기에 조각으로 청해 받는다.
//
// 받기
//   - 한 번에 한 기기에게, 앞에서부터 조각(CHUNK_BYTES)을 하나씩 청한다(받는 쪽이 속도를 정한다).
//   - 상대가 없다고 하거나, 응답이 없거나, 다 받은 내용의 해시가 다르면 다음 기기에게 처음부터 다시 청한다.
//   - 해시가 맞은 파일만 blobs/에 둔다. 받는 중인 파일은 .part로 두었다가 이름을 바꾼다.
// 멤버인 기기는 해시를 아는 블롭을 청할 수 있다. 받는 것은 잠긴 바이트다.

import { createHash, randomBytes } from 'node:crypto'
import { closeSync, copyFileSync, createReadStream, createWriteStream, existsSync, fsyncSync, mkdirSync, openSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import { BlobOpener, BlobSealer, openBlob, sealBlob, sealedSize } from '../format/blob'
import { randomKey } from '../format/crypto'

/** 조각 하나의 크기. 프레임 한도(4 MiB)보다 넉넉히 작다 */
export const CHUNK_BYTES = 256 * 1024
/** 보관하는 블롭 하나의 최대 크기: 가장 큰 첨부(100 MiB)를 잠근 크기 */
export const MAX_BLOB_BYTES = sealedSize(100 * 1024 * 1024)
/** 청한 조각이 이만큼 오지 않으면 다음 기기에게 청한다 */
export const BLOB_TIMEOUT_MS = 15_000

const HASH = /^[0-9a-f]{64}$/

/** 임시 파일을 치운다. 치우다 난 오류로 원래 오류를 가리지 않는다 */
function drop(path: string): void {
  try {
    rmSync(path, { force: true })
  } catch {
    // 남은 .part는 해롭지 않다
  }
}

export class BlobStore {
  private readonly known = new Set<string>()

  constructor(
    private readonly dir: string,
    private readonly log: ModuleLogger,
    private readonly wsShort: string,
  ) {}

  private file(hash: string): string {
    if (!HASH.test(hash)) throw new AppError('CHAT-0013', { reason: 'hash' })
    return join(this.dir, hash)
  }

  has(hash: string): boolean {
    if (this.known.has(hash)) return true
    if (!HASH.test(hash) || !existsSync(join(this.dir, hash))) return false
    this.known.add(hash)
    return true
  }

  /** 가진 블롭의 해시 */
  list(): string[] {
    try {
      return readdirSync(this.dir).filter((n) => HASH.test(n))
    } catch {
      return [] // 아직 첨부를 둔 적이 없다
    }
  }

  /** 블롭이 놓인 곳. 공유 폴더에 올릴 때만 쓴다(로그와 오류에 넣지 않는다) */
  pathOf(hash: string): string | undefined {
    return this.has(hash) ? join(this.dir, hash) : undefined
  }

  size(hash: string): number | undefined {
    try {
      return this.has(hash) ? statSync(this.file(hash)).size : undefined
    } catch {
      this.known.delete(hash)
      return undefined
    }
  }

  private fail(e: unknown, op: string): never {
    this.log.error('blob.failed', { code: 'CHAT-0013', ws: this.wsShort, op, cause: describeCause(e) })
    throw new AppError('CHAT-0013', { ws: this.wsShort, op }, e)
  }

  /** 바이트를 넣는다(붙여넣기처럼 이미 메모리에 있는 것) */
  put(bytes: Uint8Array): { hash: string; size: number } {
    const hash = createHash('sha256').update(bytes).digest('hex')
    if (this.has(hash)) return { hash, size: bytes.length }
    const tmp = join(this.dir, `${hash}.${randomBytes(4).toString('hex')}.part`)
    try {
      mkdirSync(this.dir, { recursive: true })
      writeFileSync(tmp, bytes)
      renameSync(tmp, this.file(hash))
    } catch (e) {
      drop(tmp)
      this.fail(e, 'put')
    }
    this.known.add(hash)
    return { hash, size: bytes.length }
  }

  /** 바이트를 새 키로 잠가서 넣는다. size는 원래 크기, hash는 잠근 바이트의 해시 */
  putSealed(bytes: Uint8Array): { hash: string; size: number; key: Uint8Array } {
    const key = randomKey()
    return { hash: this.put(sealBlob(key, bytes)).hash, size: bytes.length, key }
  }

  /** 파일을 새 키로 잠가서 넣는다. 통째로 메모리에 올리지 않는다 */
  async importSealed(src: string, max = MAX_BLOB_BYTES): Promise<{ hash: string; size: number; key: Uint8Array }> {
    const key = randomKey()
    return { ...(await this.importFile(src, max, new BlobSealer(key))), key }
  }

  /** 잠근 블롭을 통째로 풀어 읽는다. 원래 크기가 max보다 크거나 풀리지 않으면 undefined */
  openAll(hash: string, key: Uint8Array, max: number): Uint8Array | undefined {
    const sealed = this.readAll(hash, sealedSize(max))
    const plain = sealed && openBlob(key, sealed)
    if (sealed && !plain) this.log.warn('blob.rejected', { code: 'CHAT-0012', ws: this.wsShort, reason: 'open', bytes: sealed.length })
    return plain && plain.length <= max ? plain : undefined
  }

  /** 잠근 블롭을 풀어 사용자가 고른 곳에 쓴다. 풀리지 않으면 쓰다 만 파일을 지우고 CHAT-0012 */
  async saveTo(hash: string, key: Uint8Array, dest: string): Promise<void> {
    if (!this.has(hash)) throw new AppError('CHAT-0011', { ws: this.wsShort })
    const o = new BlobOpener(key)
    const bad = () => new AppError('CHAT-0012', { ws: this.wsShort, reason: 'open' })
    try {
      await pipeline(
        createReadStream(this.file(hash)),
        async function* (source) {
          for await (const chunk of source as AsyncIterable<Buffer>) {
            const parts = o.push(chunk)
            if (!parts) throw bad()
            yield* parts
          }
          const last = o.end()
          if (!last) throw bad()
          yield last
        },
        createWriteStream(dest),
      )
    } catch (e) {
      if (e instanceof AppError) {
        drop(dest)
        this.log.warn('blob.rejected', { code: e.code, ws: this.wsShort, reason: 'open' })
        throw e
      }
      this.fail(e, 'save')
    }
  }

  /** 파일을 복사해 넣는다. 통째로 메모리에 올리지 않는다. 읽지 못하면 CHAT-0008, max보다 크면 CHAT-0009. sealer를 주면 잠가서 넣는다 */
  async importFile(src: string, max = MAX_BLOB_BYTES, sealer?: BlobSealer): Promise<{ hash: string; size: number }> {
    let size: number
    try {
      const st = statSync(src)
      if (!st.isFile()) throw Object.assign(new Error('not a file'), { code: 'EISDIR' })
      size = st.size
    } catch (e) {
      throw new AppError('CHAT-0008', { ws: this.wsShort }, e)
    }
    if (size > max) throw new AppError('CHAT-0009', { ws: this.wsShort, bytes: size, max })
    const tmp = join(this.dir, `in.${randomBytes(8).toString('hex')}.part`)
    const h = createHash('sha256')
    let copied = 0
    try {
      mkdirSync(this.dir, { recursive: true })
    } catch (e) {
      this.fail(e, 'import')
    }
    try {
      await pipeline(
        createReadStream(src),
        async function* (source) {
          for await (const chunk of source as AsyncIterable<Buffer>) {
            copied += chunk.length
            if (copied > max) throw new AppError('CHAT-0009', { bytes: copied, max })
            for (const out of sealer ? sealer.push(chunk) : [chunk]) {
              h.update(out)
              yield out
            }
          }
          if (sealer) {
            const last = sealer.end()
            h.update(last)
            yield last
          }
        },
        createWriteStream(tmp),
      )
    } catch (e) {
      drop(tmp)
      if (e instanceof AppError) throw e
      throw new AppError('CHAT-0008', { ws: this.wsShort }, e)
    }
    const hash = h.digest('hex')
    try {
      if (this.has(hash)) drop(tmp)
      else renameSync(tmp, this.file(hash))
    } catch (e) {
      drop(tmp)
      this.fail(e, 'import')
    }
    this.known.add(hash)
    return { hash, size: copied }
  }

  /** 조각을 읽는다. 없는 블롭이면 undefined */
  read(hash: string, offset: number, length: number): Uint8Array | undefined {
    if (!this.has(hash)) return undefined
    let fd: number | undefined
    try {
      fd = openSync(this.file(hash), 'r')
      const buf = Buffer.alloc(Math.min(length, CHUNK_BYTES))
      const n = readSync(fd, buf, 0, buf.length, offset)
      return new Uint8Array(buf.subarray(0, n))
    } catch (e) {
      this.log.warn('blob.failed', { code: 'CHAT-0013', ws: this.wsShort, op: 'read', cause: describeCause(e) })
      this.known.delete(hash)
      return undefined
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }

  /** 통째로 읽는다(화면에 그릴 그림). max보다 크면 undefined */
  readAll(hash: string, max: number): Uint8Array | undefined {
    const size = this.size(hash)
    if (size === undefined || size > max) return undefined
    const parts: Uint8Array[] = []
    for (let at = 0; at < size; ) {
      const part = this.read(hash, at, CHUNK_BYTES)
      if (!part || part.length === 0) return undefined
      parts.push(part)
      at += part.length
    }
    return new Uint8Array(Buffer.concat(parts))
  }

  /** 받는 파일을 연다 */
  incoming(hash: string, size: number): Incoming {
    this.file(hash)
    try {
      mkdirSync(this.dir, { recursive: true })
      const tmp = join(this.dir, `${hash}.${randomBytes(4).toString('hex')}.part`)
      return new Incoming(openSync(tmp, 'w'), tmp, this.file(hash), hash, size, () => this.known.add(hash))
    } catch (e) {
      this.fail(e, 'receive')
    }
  }

  /** 사용자가 고른 곳에 복사한다 */
  copyTo(hash: string, dest: string): void {
    if (!this.has(hash)) throw new AppError('CHAT-0011', { ws: this.wsShort })
    try {
      copyFileSync(this.file(hash), dest)
    } catch (e) {
      this.fail(e, 'save')
    }
  }
}

/** 받는 중인 블롭 하나. 앞에서부터 차례로 쓴다 */
export class Incoming {
  received = 0
  private readonly h = createHash('sha256')
  private open = true

  constructor(
    private readonly fd: number,
    private readonly tmp: string,
    private readonly dest: string,
    readonly hash: string,
    readonly size: number,
    private readonly done: () => void,
  ) {}

  /** 다음 조각을 쓴다. 다 받았으면 true */
  write(data: Uint8Array): boolean {
    writeSync(this.fd, data, 0, data.length, this.received)
    this.h.update(data)
    this.received += data.length
    return this.received >= this.size
  }

  /** 해시가 맞으면 제자리에 두고 true, 아니면 버리고 false */
  finish(): boolean {
    if (!this.open) return false
    this.open = false
    const ok = this.received === this.size && this.h.digest('hex') === this.hash
    try {
      if (ok) fsyncSync(this.fd)
      closeSync(this.fd)
      if (ok) renameSync(this.tmp, this.dest)
      else drop(this.tmp)
    } catch (e) {
      drop(this.tmp)
      throw e
    }
    if (ok) this.done()
    return ok
  }

  abort(): void {
    if (!this.open) return
    this.open = false
    try {
      closeSync(this.fd)
    } finally {
      drop(this.tmp)
    }
  }
}

/** 조각을 청할 수 있는 연결 */
export interface BlobPeer {
  readonly id: string
  wantBlob(hash: Uint8Array, offset: number, length: number): void
}

interface Fetch {
  key: string
  ws: string
  store: BlobStore
  hash: string
  size: number
  tried: Set<string>
  peer?: BlobPeer
  incoming?: Incoming
  lastAt: number
  waiters: ((ok: boolean) => void)[]
}

export interface FetcherHost {
  log: ModuleLogger
  now(): number
  /** 그 워크스페이스에서 지금 변경을 주고받는(멤버로 확인된) 연결 */
  peers(ws: string): BlobPeer[]
  /** 받기가 끝났다(받았거나, 가진 기기가 없다) */
  settled(ws: string, hash: string, ok: boolean): void
}

/** 블롭을 연결된 기기에서 받아 온다 */
export class BlobFetcher {
  private readonly fetches = new Map<string, Fetch>()

  constructor(private readonly host: FetcherHost) {}

  fetching(ws: string, hash: string): boolean {
    return this.fetches.has(`${ws}:${hash}`)
  }

  /** 받아 온다. 이미 있으면 바로 true. 연결된 기기 가운데 가진 곳이 없으면 false */
  fetch(ws: string, store: BlobStore, hash: string, size: number): Promise<boolean> {
    if (store.has(hash)) return Promise.resolve(true)
    if (!HASH.test(hash) || size > MAX_BLOB_BYTES) return Promise.resolve(false)
    const key = `${ws}:${hash}`
    let f = this.fetches.get(key)
    const wait = new Promise<boolean>((resolve) => {
      if (!f) this.fetches.set(key, (f = { key, ws, store, hash, size, tried: new Set(), lastAt: this.host.now(), waiters: [] }))
      f.waiters.push(resolve)
    })
    if (!f!.peer) this.next(f!)
    return wait
  }

  private settle(f: Fetch, ok: boolean) {
    f.incoming?.abort()
    this.fetches.delete(f.key)
    if (ok) this.host.log.info('blob.fetched', { ws: f.ws.slice(0, 16), bytes: f.size, tried: f.tried.size })
    else this.host.log.warn('blob.missing', { code: 'CHAT-0011', ws: f.ws.slice(0, 16), bytes: f.size, tried: f.tried.size })
    this.host.settled(f.ws, f.hash, ok)
    for (const w of f.waiters) w(ok)
  }

  /** 아직 청하지 않은 기기에게 처음부터 청한다. 없으면 끝낸다 */
  private next(f: Fetch) {
    f.incoming?.abort()
    f.incoming = undefined
    f.peer = this.host.peers(f.ws).find((p) => !f.tried.has(p.id))
    if (!f.peer) return this.settle(f, false)
    f.tried.add(f.peer.id)
    f.lastAt = this.host.now()
    if (f.size === 0) {
      // 빈 파일은 청할 것이 없다
      try {
        f.store.put(new Uint8Array(0))
      } catch {
        return this.settle(f, false)
      }
      return this.settle(f, true)
    }
    f.peer.wantBlob(Buffer.from(f.hash, 'hex'), 0, Math.min(CHUNK_BYTES, f.size))
  }

  /** 조각이 왔다. data가 null이면 상대에게 없다 */
  onData(peer: BlobPeer, ws: string, hash: string, offset: number, data: Uint8Array | null): void {
    const f = this.fetches.get(`${ws}:${hash}`)
    if (!f || f.peer?.id !== peer.id) return // 청하지 않은 조각
    if (data === null) return this.next(f)
    const want = Math.min(CHUNK_BYTES, f.size - offset)
    if (offset !== (f.incoming?.received ?? 0) || data.length !== want) return this.reject(f, 'chunk')
    try {
      f.incoming ??= f.store.incoming(f.hash, f.size)
      f.lastAt = this.host.now()
      if (!f.incoming.write(data)) return peer.wantBlob(Buffer.from(f.hash, 'hex'), f.incoming.received, Math.min(CHUNK_BYTES, f.size - f.incoming.received))
      const incoming = f.incoming
      f.incoming = undefined
      if (!incoming.finish()) return this.reject(f, 'hash')
    } catch (e) {
      this.host.log.error('blob.failed', { code: 'CHAT-0013', ws: f.ws.slice(0, 16), op: 'receive', cause: describeCause(e) })
      return this.settle(f, false)
    }
    this.settle(f, true)
  }

  /** 상대가 보낸 것이 메시지에 적힌 것과 다르다 */
  private reject(f: Fetch, reason: string) {
    this.host.log.warn('blob.rejected', { code: 'CHAT-0012', ws: f.ws.slice(0, 16), conn: f.peer?.id, reason, bytes: f.size })
    this.next(f)
  }

  closed(peer: BlobPeer): void {
    for (const f of [...this.fetches.values()]) if (f.peer?.id === peer.id) this.next(f)
  }

  tick(now: number): void {
    for (const f of [...this.fetches.values()]) if (now - f.lastAt > BLOB_TIMEOUT_MS) this.next(f)
  }

  shutdown(): void {
    for (const f of [...this.fetches.values()]) this.settle(f, false)
  }
}
