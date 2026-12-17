// 첨부 파일의 암호화 형식.
//
//   - 파일마다 임의의 키(32바이트)를 만든다. 키는 메시지의 첨부 항목(format/change.ts의 fs[].fk)에 실리고,
//     그 메시지는 워크스페이스 키나 채널 키로 암호화된다. 메시지를 읽을 수 있는 기기만 첨부를 풀 수 있다.
//   - 내용을 64 KiB 조각으로 나눠 조각마다 AES-256-GCM으로 잠근다(STREAM 구성).
//     논스 = 조각 번호(11바이트, 큰 끝 먼저) + 마지막 조각이면 1, 아니면 0.
//     조각을 빼거나 순서를 바꾸거나 끝을 잘라 내면 풀리지 않는다.
//   - 잠근 조각 = 암호문 + 인증값 16바이트. 빈 파일도 마지막 조각 하나(인증값만)를 갖는다.
//   - 보관하고 주고받는 것은 잠근 바이트이고, 첨부 항목의 해시(h)는 잠근 바이트의 SHA-256이다.
//     크기(s)는 원래 크기다. 잠근 크기는 sealedSize(s)로 정해진다.

import { createCipheriv, createDecipheriv } from 'node:crypto'
import { derive } from './crypto'

export const BLOB_CHUNK = 64 * 1024
const TAG = 16

/** 원래 크기가 n인 파일의 잠근 크기 */
export const sealedSize = (n: number): number => n + TAG * Math.max(1, Math.ceil(n / BLOB_CHUNK))

function nonce(index: number, last: boolean): Buffer {
  const n = Buffer.alloc(12)
  n.writeUIntBE(index, 5, 6)
  n[11] = last ? 1 : 0
  return n
}

/** 앞에서부터 차례로 넣으면 잠근 조각을 내어 준다 */
export class BlobSealer {
  private readonly key: Uint8Array
  private pending: Buffer = Buffer.alloc(0)
  private index = 0

  constructor(fileKey: Uint8Array) {
    this.key = derive(fileKey, 'blob')
  }

  private seal(plain: Buffer, last: boolean): Buffer {
    const c = createCipheriv('aes-256-gcm', this.key, nonce(this.index++, last), { authTagLength: TAG })
    return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()])
  }

  push(data: Uint8Array): Buffer[] {
    this.pending = Buffer.concat([this.pending, data])
    const out: Buffer[] = []
    // 마지막 조각인지는 뒤가 더 있는지를 알아야 정해진다. 한 조각만큼은 들고 있는다
    while (this.pending.length > BLOB_CHUNK) {
      out.push(this.seal(this.pending.subarray(0, BLOB_CHUNK), false))
      this.pending = this.pending.subarray(BLOB_CHUNK)
    }
    return out
  }

  end(): Buffer {
    return this.seal(this.pending, true)
  }
}

/** 잠근 바이트를 앞에서부터 차례로 넣으면 원래 내용을 내어 준다. 풀리지 않으면 undefined */
export class BlobOpener {
  private readonly key: Uint8Array
  private pending: Buffer = Buffer.alloc(0)
  private index = 0

  constructor(fileKey: Uint8Array) {
    this.key = derive(fileKey, 'blob')
  }

  private open(sealed: Buffer, last: boolean): Buffer | undefined {
    if (sealed.length < TAG) return undefined
    try {
      const d = createDecipheriv('aes-256-gcm', this.key, nonce(this.index++, last), { authTagLength: TAG })
      d.setAuthTag(sealed.subarray(sealed.length - TAG))
      return Buffer.concat([d.update(sealed.subarray(0, sealed.length - TAG)), d.final()])
    } catch {
      return undefined // 인증값이 맞지 않는다
    }
  }

  push(data: Uint8Array): Buffer[] | undefined {
    this.pending = Buffer.concat([this.pending, data])
    const out: Buffer[] = []
    while (this.pending.length > BLOB_CHUNK + TAG) {
      const p = this.open(this.pending.subarray(0, BLOB_CHUNK + TAG), false)
      if (!p) return undefined
      out.push(p)
      this.pending = this.pending.subarray(BLOB_CHUNK + TAG)
    }
    return out
  }

  end(): Buffer | undefined {
    return this.open(this.pending, true)
  }
}

/** 메모리에 있는 것을 통째로 잠근다 */
export function sealBlob(fileKey: Uint8Array, plain: Uint8Array): Uint8Array {
  const s = new BlobSealer(fileKey)
  return new Uint8Array(Buffer.concat([...s.push(plain), s.end()]))
}

/** 통째로 푼다. 풀리지 않으면 undefined */
export function openBlob(fileKey: Uint8Array, sealed: Uint8Array): Uint8Array | undefined {
  const o = new BlobOpener(fileKey)
  const parts = o.push(sealed)
  const last = parts && o.end()
  return parts && last ? new Uint8Array(Buffer.concat([...parts, last])) : undefined
}
