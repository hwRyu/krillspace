// 기기 키: 기기마다 Ed25519 키 쌍을 하나 둔다. 개인 키는 OS 키 저장소(safeStorage)로 암호화해 보관한다.
// 기기 ID는 공개 키의 지문이며, 로그의 device 필드와 4단계의 변경 서명에 쓴다.
// 로컬 상태를 잃었거나 복호화하지 못하면 같은 키를 다시 쓰지 않고 새 기기 키를 만든다.

import { createHash, createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { AppError } from '../../shared/codes'
import { boxFromKey, derive } from '../format/crypto'
import { describeCause, type ModuleLogger } from './log'
import { JsonFile } from './store'

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

export interface Protector {
  available(): boolean
  encrypt(plain: Buffer): Buffer
  decrypt(enc: Buffer): Buffer
}

interface DeviceFile {
  v: 1
  pub: string
  encPriv: string
  createdAt: string
  /** 복호화하지 못해 버린 이전 기기 키의 지문. 4단계에서 등록 기록에 옛 키로 적는다. */
  replaced?: string[]
  /** 키 교환용(X25519) 공개 키와 암호화한 개인 키. 워크스페이스 키를 이 기기 앞으로 감싸 받을 때 쓴다 */
  pubX?: string
  encPrivX?: string
}

export interface DeviceKey {
  id: string
  publicKey: Uint8Array
  sign(data: Uint8Array): Uint8Array
  /** 키 교환용(X25519) 공개 키. 등록 기록의 e 필드에 싣는다 */
  boxPublicKey: Uint8Array
  /** 키 교환: 상대 공개 키와의 공유 값. 이 기기 앞으로 감싼 워크스페이스 키를 풀 때 쓴다 */
  dh(peer: Uint8Array): Uint8Array
  /** 이 기기에 보관하는 파일을 잠그는 키. 키 교환용 개인 키에서 유도하므로 기기 키를 잃으면 함께 잃는다 */
  storageKey: Uint8Array
  /** 이번 실행에서 새로 만들었는가 */
  created: boolean
}

export function fingerprint(pub: Uint8Array): string {
  return createHash('sha256').update(pub).digest('hex').slice(0, 16)
}

export function loadOrCreateDevice(path: string, protector: Protector, log: ModuleLogger): DeviceKey {
  if (!protector.available()) {
    log.error('device.failed', { code: 'CRYPTO-0001' })
    throw new AppError('CRYPTO-0001')
  }
  const file = new JsonFile<DeviceFile | null>(path, () => null, log)
  const saved = file.read()
  const replaced = saved?.replaced ?? []
  if (saved) {
    try {
      const der = protector.decrypt(Buffer.from(saved.encPriv, 'base64'))
      const privateKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
      const pub = new Uint8Array(Buffer.from(saved.pub, 'base64'))
      let encPrivX = saved.encPrivX
      if (!saved.pubX || !encPrivX) {
        // 4단계 전에 만든 기기 파일에는 키 교환용 키가 없다. 서명 키는 그대로 두고 더한다
        const x = newBoxKey(protector)
        encPrivX = x.encPrivX
        file.write({ ...saved, pubX: x.pubX, encPrivX: x.encPrivX })
      }
      const key = toDeviceKey(privateKey, pub, protector.decrypt(Buffer.from(encPrivX, 'base64')), false)
      log.info('device.loaded', {})
      return key
    } catch (e) {
      log.error('device.failed', { code: 'CRYPTO-0002', cause: describeCause(e) })
      replaced.push(fingerprint(Buffer.from(saved.pub, 'base64')))
    }
  }
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const pub = new Uint8Array(publicKey.export({ format: 'der', type: 'spki' }).subarray(ED25519_SPKI_PREFIX.length))
  const der = privateKey.export({ format: 'der', type: 'pkcs8' })
  const x = newBoxKey(protector)
  file.write({
    v: 1,
    pub: Buffer.from(pub).toString('base64'),
    encPriv: protector.encrypt(der).toString('base64'),
    createdAt: new Date().toISOString(),
    replaced: replaced.length ? replaced : undefined,
    pubX: x.pubX,
    encPrivX: x.encPrivX,
  })
  log.info('device.created', { count: replaced.length })
  return toDeviceKey(privateKey, pub, x.der, true)
}

const X25519_SPKI_PREFIX_LEN = 12

function newBoxKey(protector: Protector): { pubX: string; encPrivX: string; der: Buffer } {
  const { privateKey, publicKey } = generateKeyPairSync('x25519')
  const der = privateKey.export({ format: 'der', type: 'pkcs8' })
  return {
    pubX: publicKey.export({ format: 'der', type: 'spki' }).subarray(X25519_SPKI_PREFIX_LEN).toString('base64'),
    encPrivX: protector.encrypt(der).toString('base64'),
    der,
  }
}

/** boxDer는 키 교환용 개인 키(PKCS#8). 끝의 32바이트가 키 자체다 */
function toDeviceKey(privateKey: KeyObject, pub: Uint8Array, boxDer: Buffer, created: boolean): DeviceKey {
  const box = boxFromKey(createPrivateKey({ key: boxDer, format: 'der', type: 'pkcs8' }))
  return {
    id: fingerprint(pub),
    publicKey: pub,
    boxPublicKey: box.publicKey,
    dh: box.dh,
    storageKey: derive(new Uint8Array(boxDer.subarray(boxDer.length - 32)), 'local-store'),
    created,
    sign: (data) => new Uint8Array(sign(null, data, privateKey)),
  }
}
