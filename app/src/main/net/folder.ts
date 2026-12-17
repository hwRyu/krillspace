// 공유 폴더 전송의 파일 입출력. 무엇을 쓰고 읽을지는 sync/folder.ts가 정하고, 여기서는 폴더의 파일만 다룬다.
//
// 네트워크 드라이브는 느리고 끊길 수 있다. 모든 호출은 비동기이고 시간 한도가 있다(한도를 넘으면 그 호출을 버리고 NET-0013).
// 기기는 자기 자리(<기기>/)의 파일에만 쓴다. 다른 기기의 파일은 읽기만 하므로 같은 파일을 둘이 쓰는 일이 없다.
// 파일은 뒤에 붙이기만 한다. 크기가 SEGMENT_BYTES를 넘으면 다음 번호의 파일로 넘어간다.
// 예외 하나: 시그널 우편함(FolderMailbox)은 통째로 바꿔 쓴다.
// 경로는 로그와 오류에 넣지 않는다(기기 자리의 이름과 파일 번호, 크기만).

import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readFile, readdir, rename, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { AppError, type ErrorCode } from '../../shared/codes'
import { splitFrames } from '../format/folder'

/** 파일 하나가 이 크기를 넘으면 다음 파일에 쓴다 */
export const SEGMENT_BYTES = 8 << 20
/** 호출 하나의 시간 한도 */
const IO_TIMEOUT_MS = 20_000
/** 한 번에 읽는 양 */
const READ_BYTES = 4 << 20
const DEV_DIR = /^[0-9a-f]{32}$/
const SEGMENT = /^\d{6}\.seg$/
const BLOB = /^[0-9a-f]{64}$/
const MARK = /^[0-9a-f]{32}$/
/** 한 폴더에서 읽는 기기 자리의 한도 */
const MAX_DEVICES = 1024
/**
 * 파일을 열 때 링크를 따라가지 않는다. 폴더에 쓸 수 있는 누군가가 이 기기의 파일 이름으로 링크를 걸어 두면
 * 이 기기가 다른 파일 뒤에 기록을 붙이게 되기 때문이다. Windows에는 이 표시가 없다(0)
 */
const NOFOLLOW = constants.O_NOFOLLOW ?? 0

export interface DriveFile {
  /** 기기 자리의 이름 */
  dev: string
  /** 파일 이름(번호) */
  name: string
  size: number
  /** 그 기기의 마지막 파일인가(더 자랄 수 있다) */
  last: boolean
}

export const fileKey = (f: { dev: string; name: string }): string => `${f.dev}/${f.name}`

function guard<T>(p: Promise<T>, code: ErrorCode, op: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AppError(code, { op, reason: 'timeout' })), IO_TIMEOUT_MS)
    timer.unref?.()
  })
  return Promise.race([p, late]).then(
    (v) => {
      clearTimeout(timer)
      return v
    },
    (e) => {
      clearTimeout(timer)
      throw e instanceof AppError ? e : new AppError(code, { op }, e)
    },
  )
}

/**
 * 링크를 따라가지 않고 연다. Windows처럼 여는 표시(O_NOFOLLOW)가 없으면 열기 전에 lstat으로 보고 링크면 열지 않는다
 * (보는 것과 여는 것 사이의 틈은 남지만, 걸어 둔 링크를 그대로 따라가지는 않는다)
 */
async function openFile(path: string, flags: number, code: ErrorCode) {
  if (!NOFOLLOW) {
    const l = await guard(lstat(path), code, 'open').catch((e) => {
      if (missing(e)) return undefined
      throw e
    })
    if (l?.isSymbolicLink()) throw new AppError(code, { op: 'open', reason: 'link' })
  }
  return guard(open(path, flags | NOFOLLOW), code, 'open')
}

const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT' || ((e as AppError)?.cause as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'

export class FolderDrive {
  private readonly own: string
  /** 이 기기가 지금 쓰는 파일. 처음 쓸 때 정한다 */
  private current?: { name: string; size: number }

  private readonly root: string

  constructor(
    /** 사용자가 고른 폴더. 이 폴더는 만들지 않는다: 없으면 드라이브가 붙지 않은 것이다 */
    private readonly base: string,
    /** 그 안에서 이 워크스페이스가 쓰는 자리의 이름 */
    dir: string,
    /** 이 기기 자리의 이름 */
    readonly self: string,
  ) {
    this.root = join(base, dir)
    this.own = join(this.root, self)
  }

  /** 자리를 만들고 표식을 읽는다(없으면 쓴다). 폴더에 닿지 못하면 NET-0013 */
  async prepare(): Promise<string> {
    // 고른 폴더가 없는데 만들어 버리면, 드라이브가 붙지 않았을 때 이 컴퓨터의 디스크에 쓰게 된다
    const s = await guard(stat(this.base), 'NET-0013', 'root')
    if (!s.isDirectory()) throw new AppError('NET-0013', { op: 'root', reason: 'not-dir' })
    await guard(mkdir(this.own, { recursive: true }), 'NET-0013', 'mkdir')
    await guard(mkdir(join(this.root, 'blobs'), { recursive: true }), 'NET-0013', 'mkdir')
    // 이 기기가 쓰는 자리는 진짜 폴더여야 한다(링크면 다른 곳에 쓰게 된다)
    for (const d of [this.root, this.own, join(this.root, 'blobs')]) {
      const l = await guard(lstat(d), 'NET-0013', 'mkdir')
      if (!l.isDirectory()) throw new AppError('NET-0013', { op: 'mkdir', reason: 'link' })
    }
    const path = join(this.root, 'id')
    for (let i = 0; i < 2; i++) {
      try {
        const mark = (await guard(readFile(path, 'utf8'), 'NET-0013', 'mark')).trim()
        if (MARK.test(mark)) return mark
      } catch (e) {
        if (!missing(e)) throw e
      }
      const mark = randomBytes(16).toString('hex')
      try {
        // 두 기기가 동시에 만들면 먼저 쓴 쪽의 것이 남고, 진 쪽은 다시 읽는다
        await guard(writeFile(path, mark, { flag: i === 0 ? 'wx' : 'w' }), 'NET-0013', 'mark')
        return mark
      } catch (e) {
        if (((e as AppError).cause as NodeJS.ErrnoException | undefined)?.code !== 'EEXIST') throw e
      }
    }
    throw new AppError('NET-0013', { op: 'mark' })
  }

  /**
   * 기기 자리마다의 파일과 크기. known에 크기가 있는 파일 가운데 그 기기의 마지막이 아닌 것은 다시 재지 않는다(더 자라지 않는다).
   * 자리 하나를 읽지 못하면 그 자리만 건너뛰고 failed에 넣는다.
   */
  async list(known: Map<string, number>): Promise<{ files: DriveFile[]; failed: string[] }> {
    const devs = (await guard(readdir(this.root), 'NET-0013', 'list')).filter((d) => DEV_DIR.test(d)).slice(0, MAX_DEVICES)
    const files: DriveFile[] = []
    const failed: string[] = []
    for (const dev of devs) {
      try {
        const names = (await guard(readdir(join(this.root, dev)), 'NET-0015', 'list')).filter((n) => SEGMENT.test(n)).sort()
        for (let i = 0; i < names.length; i++) {
          const last = i === names.length - 1
          const had = known.get(`${dev}/${names[i]}`)
          const size = !last && had !== undefined ? had : (await guard(stat(join(this.root, dev, names[i])), 'NET-0015', 'stat')).size
          files.push({ dev, name: names[i], size, last })
        }
      } catch (e) {
        if (!(e instanceof AppError)) throw e
        failed.push(dev)
      }
    }
    return { files, failed }
  }

  /** 파일의 from부터 to까지 읽는다. 읽지 못하면 NET-0015 */
  async read(f: { dev: string; name: string }, from: number, to: number): Promise<Uint8Array> {
    const n = Math.min(to - from, READ_BYTES + (4 << 20))
    if (n <= 0) return new Uint8Array(0)
    const fh = await openFile(join(this.root, f.dev, f.name), constants.O_RDONLY, 'NET-0015')
    try {
      const buf = Buffer.alloc(n)
      let got = 0
      while (got < n) {
        const r = await guard(fh.read(buf, got, n - got, from + got), 'NET-0015', 'read')
        if (r.bytesRead === 0) break
        got += r.bytesRead
      }
      return new Uint8Array(buf.buffer, buf.byteOffset, got)
    } finally {
      await fh.close().catch(() => {})
    }
  }

  /** 이 기기가 쓸 파일을 정한다. 지난 실행에서 쓰다 만 끝은 잘라 낸다 */
  private async openOwn(): Promise<{ name: string; size: number }> {
    if (this.current) return this.current
    const names = (await guard(readdir(this.own), 'NET-0014', 'list')).filter((n) => SEGMENT.test(n)).sort()
    const last = names[names.length - 1]
    if (!last) return (this.current = { name: '000000.seg', size: 0 })
    const path = join(this.own, last)
    const size = (await guard(stat(path), 'NET-0014', 'stat')).size
    let end = 0
    let bad = false
    // 프레임의 길이만 따라가며 온전한 끝을 찾는다(한 번에 다 읽지 않는다)
    while (end < size && !bad) {
      // 이 기기의 파일을 확인하지 못하면 쓰지 않는다(링크로 바뀌어 있을 때도 여기서 걸린다)
      const part = await this.read({ dev: this.self, name: last }, end, size).catch((e) => {
        throw new AppError('NET-0014', { op: 'open' }, e instanceof AppError ? e.cause : e)
      })
      const r = splitFrames(part, end)
      bad = r.bad
      if (r.next === end) break
      end = r.next
    }
    if (bad) return (this.current = { name: next(last), size: 0 }) // 길이가 깨진 파일은 그대로 두고 새 파일에 쓴다
    if (end < size) await guard(truncate(path, end), 'NET-0014', 'truncate')
    return (this.current = end >= SEGMENT_BYTES ? { name: next(last), size: 0 } : { name: last, size: end })
  }

  /** 프레임들을 이 기기의 파일 뒤에 붙인다. 쓴 파일과 그 뒤의 크기를 돌려준다. 쓰지 못하면 NET-0014 */
  async append(frames: Uint8Array): Promise<{ name: string; size: number }> {
    let cur = await this.openOwn()
    if (cur.size >= SEGMENT_BYTES) cur = this.current = { name: next(cur.name), size: 0 }
    const fh = await openFile(join(this.own, cur.name), constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND, 'NET-0014')
    try {
      await guard(fh.write(frames, 0, frames.length), 'NET-0014', 'write')
      await guard(fh.sync(), 'NET-0014', 'sync').catch(() => {}) // 네트워크 드라이브에 따라 지원하지 않는다
    } catch (e) {
      this.current = undefined // 어디까지 쓰였는지 모른다. 다음에 끝을 다시 확인한다
      throw e
    } finally {
      await fh.close().catch(() => {})
    }
    cur.size += frames.length
    return { ...cur }
  }

  /** 폴더에 있는 첨부의 해시 */
  async blobNames(): Promise<Set<string>> {
    return new Set((await guard(readdir(join(this.root, 'blobs')), 'NET-0015', 'blobs')).filter((n) => BLOB.test(n)))
  }

  /** 첨부의 한 조각. 폴더에 없으면 null */
  async readBlob(hash: string, offset: number, length: number): Promise<Uint8Array | null> {
    if (!BLOB.test(hash)) return null
    let fh
    try {
      fh = await openFile(join(this.root, 'blobs', hash), constants.O_RDONLY, 'NET-0015')
    } catch (e) {
      if (missing(e)) return null
      throw e
    }
    try {
      const buf = Buffer.alloc(length)
      let got = 0
      while (got < length) {
        const r = await guard(fh.read(buf, got, length - got, offset + got), 'NET-0015', 'read')
        if (r.bytesRead === 0) break
        got += r.bytesRead
      }
      return new Uint8Array(buf.buffer, buf.byteOffset, got)
    } finally {
      await fh.close().catch(() => {})
    }
  }

  /** 이 기기의 첨부 파일을 폴더에 올린다. 다 쓴 뒤에 이름을 바꿔, 읽는 쪽이 쓰다 만 파일을 보지 않게 한다 */
  async putBlob(hash: string, src: string): Promise<void> {
    if (!BLOB.test(hash)) throw new AppError('NET-0014', { op: 'blob' })
    const dir = join(this.root, 'blobs')
    const tmp = join(dir, `.${hash}.${randomBytes(4).toString('hex')}.part`)
    try {
      await guard(copyFile(src, tmp), 'NET-0014', 'blob')
      await guard(rename(tmp, join(dir, hash)), 'NET-0014', 'blob')
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {})
      throw e
    }
  }
}

/** 시그널 우편함 파일의 이름과 크기 한도(sync/rtc.ts) */
export const SIGNAL_FILE = 'signal'
export const MAX_SIGNAL_FILE = 256 * 1024

export interface SignalFile {
  dev: string
  bytes: Uint8Array
}

/**
 * 공유 폴더의 시그널 우편함. 기기마다 자기 자리에 파일 하나(signal)를 두고, 최근의 시그널 전부를 담아 통째로 바꿔 쓴다.
 * 이 파일만은 뒤에 붙이지 않는다(문서화한 예외): 몇 분 지나면 쓸모없는 연결 정보가 폴더에 끝없이 쌓이지 않게.
 * 다 쓴 임시 파일의 이름을 바꿔 넣으므로 읽는 쪽이 쓰다 만 파일을 보지 않는다.
 */
export class FolderMailbox {
  private readonly root: string
  private readonly own: string
  /** 기기 자리 → 마지막으로 읽은 파일의 크기와 시각 */
  private readonly seen = new Map<string, string>()

  constructor(base: string, dir: string, readonly self: string) {
    this.root = join(base, dir)
    this.own = join(this.root, self)
  }

  /** 이 기기의 우편함을 바꿔 쓴다. 쓰지 못하면 NET-0014 */
  async put(bytes: Uint8Array): Promise<void> {
    if (bytes.length > MAX_SIGNAL_FILE) throw new AppError('NET-0014', { op: 'signal', reason: 'size', bytes: bytes.length })
    await guard(mkdir(this.own, { recursive: true }), 'NET-0014', 'signal')
    const l = await guard(lstat(this.own), 'NET-0014', 'signal')
    if (!l.isDirectory()) throw new AppError('NET-0014', { op: 'signal', reason: 'link' })
    const tmp = join(this.own, `.${SIGNAL_FILE}.${randomBytes(4).toString('hex')}.part`)
    try {
      await guard(writeFile(tmp, bytes, { flag: 'wx' }), 'NET-0014', 'signal')
      await guard(rename(tmp, join(this.own, SIGNAL_FILE)), 'NET-0014', 'signal')
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {})
      throw e
    }
  }

  /** 지난번 뒤로 바뀐 다른 기기의 우편함. 자리 하나를 읽지 못하면 그 자리만 건너뛴다 */
  async changed(): Promise<SignalFile[]> {
    let devs: string[]
    try {
      devs = (await guard(readdir(this.root), 'NET-0015', 'signal')).filter((d) => DEV_DIR.test(d) && d !== this.self).slice(0, MAX_DEVICES)
    } catch (e) {
      if (missing(e)) return []
      throw e
    }
    const out: SignalFile[] = []
    for (const dev of devs) {
      const path = join(this.root, dev, SIGNAL_FILE)
      try {
        const st = await guard(lstat(path), 'NET-0015', 'signal')
        if (!st.isFile() || st.size > MAX_SIGNAL_FILE) continue
        const mark = `${st.size}:${st.mtimeMs}`
        if (this.seen.get(dev) === mark) continue
        const fh = await guard(open(path, constants.O_RDONLY | NOFOLLOW), 'NET-0015', 'signal')
        try {
          const buf = Buffer.alloc(st.size)
          let got = 0
          while (got < buf.length) {
            const r = await guard(fh.read(buf, got, buf.length - got, got), 'NET-0015', 'signal')
            if (r.bytesRead === 0) break
            got += r.bytesRead
          }
          this.seen.set(dev, mark)
          out.push({ dev, bytes: new Uint8Array(buf.buffer, buf.byteOffset, got) })
        } finally {
          await fh.close().catch(() => {})
        }
      } catch (e) {
        if (!(e instanceof AppError)) throw e // 없는 우편함(아직 쓰지 않은 기기)과 읽지 못한 자리는 건너뛴다
      }
    }
    return out
  }
}

const next = (name: string): string => `${String(Number(name.slice(0, 6)) + 1).padStart(6, '0')}.seg`

/** 사용자가 고른 폴더를 쓸 수 있는지 본다: 폴더이고, 그 안에 만들고 지울 수 있어야 한다. 아니면 NET-0013 */
export async function probeFolder(path: string): Promise<void> {
  const s = await guard(stat(path), 'NET-0013', 'probe')
  if (!s.isDirectory()) throw new AppError('NET-0013', { op: 'probe', reason: 'not-dir' })
  const tmp = join(path, `.krillspace-${randomBytes(4).toString('hex')}.tmp`)
  await guard(writeFile(tmp, ''), 'NET-0013', 'probe')
  await rm(tmp, { force: true }).catch(() => {})
}
