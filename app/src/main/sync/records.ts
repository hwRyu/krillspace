// 서명된 기록을 받은 바이트 그대로 뒤에 붙여 두는 파일. 기록 하나 = 길이(4바이트, 빅엔디언) + 바이트.
// 쓰는 도중 앱이 꺼지면 마지막 기록이 잘릴 수 있다. 읽을 때 온전한 곳까지만 남기고 잘라 낸다(STORE-0005).
// box를 주면 기록 하나하나를 이 기기의 저장용 키로 잠가서 쓴다(local.ts). 잠그기 전에 쓴 평문 기록은 읽은 뒤 잠가서 다시 쓴다.

import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, truncateSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import { writeFileAtomic } from '../core/store'
import { MAX_SNAPSHOT_BYTES } from '../format/wire'
import { LocalBox } from './local'

function frame(raws: Uint8Array[], seal?: (raw: Uint8Array) => Uint8Array): Buffer {
  const parts: Buffer[] = []
  for (const plain of raws) {
    const raw = seal ? seal(plain) : plain
    const head = Buffer.alloc(4)
    head.writeUInt32BE(raw.length)
    parts.push(head, Buffer.from(raw.buffer, raw.byteOffset, raw.length))
  }
  return Buffer.concat(parts)
}

export class RecordLog {
  /** 로그에 적는 이름(admin, regs, doc). 경로와 문서 ID는 넣지 않는다 */
  constructor(
    private readonly path: string,
    private readonly kind: string,
    private readonly log: ModuleLogger,
    /** 잠글 때 쓰는 것과, 이 파일의 자리 이름(워크스페이스와 파일 종류) */
    private readonly box?: LocalBox,
    private readonly place = kind,
  ) {}

  private readonly seal = (raw: Uint8Array) => (this.box ? this.box.seal(raw, this.place) : raw)

  /** 파일의 기록을 순서대로 읽는다. 파일이 없으면 빈 목록 */
  load(): Uint8Array[] {
    let buf: Buffer
    try {
      buf = readFileSync(this.path)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      this.log.error('sync.store.failed', { code: 'STORE-0004', file: this.kind, cause: describeCause(e) })
      throw new AppError('STORE-0004', { file: this.kind }, e)
    }
    const out: Uint8Array[] = []
    let at = 0
    while (at + 4 <= buf.length) {
      const n = buf.readUInt32BE(at)
      if (n === 0 || n > MAX_SNAPSHOT_BYTES || at + 4 + n > buf.length) break
      out.push(new Uint8Array(buf.subarray(at + 4, at + 4 + n)))
      at += 4 + n
    }
    if (at < buf.length) {
      this.log.warn('sync.store.repaired', { code: 'STORE-0005', file: this.kind, bytes: buf.length - at, count: out.length })
      try {
        truncateSync(this.path, at)
      } catch (e) {
        this.fail(e)
      }
    }
    if (!this.box) return out
    // 잠긴 기록을 푼다. 표식이 없는 것은 잠그기 전에 쓴 평문이다
    const plain: Uint8Array[] = []
    let legacy = 0
    let locked = 0
    for (const raw of out) {
      if (!LocalBox.sealed(raw)) {
        legacy++
        plain.push(raw)
        continue
      }
      const p = this.box.open(raw, this.place)
      if (p) plain.push(p)
      else locked++
    }
    // 풀리지 않는 기록은 되살릴 수 없다. 빼고 다시 쓴다(빠진 것은 다른 기기에서 다시 받는다)
    if (locked) this.log.error('sync.store.locked', { code: 'STORE-0008', file: this.kind, count: locked })
    if (legacy) this.log.info('sync.store.sealed', { file: this.kind, count: legacy })
    if (locked || legacy) this.rewrite(plain)
    return plain
  }

  /**
   * 뒤에 붙인다. durable이면 디스크에 내려간 것을 확인한 뒤 돌아온다.
   * 자기가 쓴 변경은 보내기 전에 반드시 남아 있어야 한다(잃으면 같은 번호를 다시 쓰게 되어 체인이 갈라진다).
   */
  append(raw: Uint8Array, durable = false): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      const fd = openSync(this.path, 'a')
      try {
        writeSync(fd, frame([raw], this.seal))
        if (durable) fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
    } catch (e) {
      this.fail(e)
    }
  }

  /** 내용을 통째로 바꾼다(관리 기록의 갈래가 바뀌었을 때, 다시 확인해 탈락한 기록을 뺄 때) */
  rewrite(raws: Uint8Array[]): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileAtomic(this.path, frame(raws, this.seal))
    } catch (e) {
      this.fail(e)
    }
  }

  private fail(e: unknown): never {
    this.log.error('sync.store.failed', { code: 'STORE-0006', file: this.kind, cause: describeCause(e) })
    throw new AppError('STORE-0006', { file: this.kind }, e)
  }
}
