// 이 기기에 보관하는 워크스페이스 파일을 잠근다(저장 암호화).
//
// 키는 기기의 키 교환용 개인 키에서 유도한 저장용 키다(core/device.ts의 storageKey). 개인 키는 OS 키 저장소로 암호화돼 있으므로
// 앱 데이터 폴더를 통째로 가져가도 이 기기의 OS 계정 없이는 풀 수 없다. 기기 키를 잃으면 보관한 파일도 풀 수 없다(새 기기로 다시 참여한다).
//
// 잠근 바이트는 표식(4바이트) + 소금 + 암호문 + 인증값이다. 표식이 없는 것은 암호화하기 전에 쓴 평문으로 보고 읽은 뒤 잠가서 다시 쓴다.
// 여기서 잠그는 것은 이 기기의 디스크에 있는 사본뿐이다. 다른 기기로 가는 내용은 워크스페이스 키와 채널 키로 따로 암호화한다(keys.ts).

import { AppError } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'
import { JsonFile } from '../core/store'
import { concat, openWith, sealWith } from '../format/crypto'

const MAGIC = Buffer.from([0xf7, 0x57, 0x41, 0x01]) // 평문 기록(CBOR 배열)이나 JSON의 첫 바이트와 겹치지 않는다
const text = new TextEncoder()

export class LocalBox {
  constructor(private readonly key: Uint8Array) {}

  static sealed(b: Uint8Array): boolean {
    return b.length > MAGIC.length && MAGIC.equals(Buffer.from(b.buffer, b.byteOffset, MAGIC.length))
  }

  /** place는 어느 워크스페이스의 어느 파일인가. 다른 파일의 내용을 옮겨다 놓으면 풀리지 않는다 */
  seal(plain: Uint8Array, place: string): Uint8Array {
    return concat(MAGIC, sealWith(this.key, 'local', plain, text.encode(place)))
  }

  open(sealed: Uint8Array, place: string): Uint8Array | undefined {
    return openWith(this.key, 'local', sealed.subarray(MAGIC.length), text.encode(place))
  }
}

interface Envelope {
  v: 1
  sealed: string
}

/** 잠가서 보관하는 작은 JSON 파일. 예전에 평문으로 쓴 파일도 읽는다 */
export class SealedJson<T extends object> {
  private readonly file: JsonFile<Envelope | T | null>
  /** 읽은 파일이 평문이었다. 다음에 쓸 때 잠긴다 */
  plain = false

  constructor(
    path: string,
    private readonly box: LocalBox,
    private readonly place: string,
    private readonly log: ModuleLogger,
  ) {
    this.file = new JsonFile<Envelope | T | null>(path, () => null, log)
  }

  /** 파일이 없으면 null. 이 기기의 키로 풀리지 않으면 STORE-0008 */
  read(): T | null {
    const v = this.file.read()
    if (v === null) return null
    if (typeof (v as Envelope).sealed !== 'string') {
      this.plain = true
      return v as T
    }
    const plain = this.box.open(new Uint8Array(Buffer.from((v as Envelope).sealed, 'base64')), this.place)
    if (!plain) {
      this.log.error('sync.store.locked', { code: 'STORE-0008', file: this.place })
      throw new AppError('STORE-0008', { file: this.place })
    }
    return JSON.parse(Buffer.from(plain).toString('utf8')) as T
  }

  write(value: T): void {
    const sealed = this.box.seal(text.encode(JSON.stringify(value)), this.place)
    this.file.write({ v: 1, sealed: Buffer.from(sealed).toString('base64') })
    this.plain = false
  }
}
