// 형식 계층이 쓰는 암호 기본기. 서명은 Ed25519, 해시는 SHA-256이다.

import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, scryptSync, sign, verify, type KeyObject } from 'node:crypto'

const ED_SPKI = Buffer.from('302a300506032b6570032100', 'hex')
const ED_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex')
const X_SPKI = Buffer.from('302a300506032b656e032100', 'hex')
const X_PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex')

/** 서명할 수 있는 것. 기기 키, 복구 키, 가입 키가 모두 이 모양이다. */
export interface Signer {
  publicKey: Uint8Array
  sign(data: Uint8Array): Uint8Array
}

export function sha256(...parts: Uint8Array[]): Uint8Array {
  const h = createHash('sha256')
  for (const p of parts) h.update(p)
  return new Uint8Array(h.digest())
}

/** 32바이트 씨앗에서 Ed25519 서명 키를 만든다 */
export function signerFromSeed(seed: Uint8Array): Signer {
  if (seed.length !== 32) throw new RangeError('seed must be 32 bytes')
  const priv = createPrivateKey({ key: Buffer.concat([ED_PKCS8, seed]), format: 'der', type: 'pkcs8' })
  const pub = new Uint8Array(createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(ED_SPKI.length))
  return { publicKey: pub, sign: (data) => new Uint8Array(sign(null, data, priv)) }
}

/** 32바이트 씨앗에서 X25519 공개 키를 만든다(키 교체 때 기기별로 키를 감싸는 데 쓴다) */
export function x25519Public(seed: Uint8Array): Uint8Array {
  const priv = createPrivateKey({ key: Buffer.concat([X_PKCS8, seed]), format: 'der', type: 'pkcs8' })
  return new Uint8Array(createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(X_SPKI.length))
}

const keyCache = new Map<string, KeyObject>()

/** 서명 확인. 키나 서명의 모양이 틀려도 예외 없이 false */
export function verifySig(pub: Uint8Array, data: Uint8Array, sig: Uint8Array): boolean {
  if (pub.length !== 32 || sig.length !== 64) return false
  const id = hex(pub)
  let key = keyCache.get(id)
  try {
    if (!key) {
      key = createPublicKey({ key: Buffer.concat([ED_SPKI, pub]), format: 'der', type: 'spki' })
      if (keyCache.size > 4096) keyCache.clear()
      keyCache.set(id, key)
    }
    return verify(null, data, key, sig)
  } catch {
    return false // 곡선 위에 없는 키. 호출한 쪽이 서명 불일치 코드로 거부한다
  }
}

/** 씨앗에서 용도별 키를 유도한다(HKDF-SHA256) */
export function derive(seed: Uint8Array, info: string): Uint8Array {
  return new Uint8Array(hkdfSync('sha256', seed, Buffer.from('krillspace/1'), Buffer.from(info), 32))
}

export interface ScryptParams {
  N: number
  r: number
  p: number
}
export const SCRYPT_DEFAULT: ScryptParams = { N: 1 << 15, r: 8, p: 1 }

export function scrypt(secret: string, salt: Uint8Array, params: ScryptParams): Uint8Array {
  if (params.N > 1 << 20 || params.r > 16 || params.p > 4) throw new RangeError('scrypt params too large')
  return new Uint8Array(scryptSync(secret.normalize('NFC'), salt, 32, { ...params, maxmem: 256 * params.N * params.r + (1 << 20) }))
}

// ---------------------------------------------------------------------------------------------
// 암호화. 암호 기법을 새로 만들지 않고 표준 기본기를 표준 모양으로만 엮는다.
//   내용     AES-256-GCM. 메시지마다 임의의 소금(16바이트)으로 키를 새로 유도해 한 번만 쓴다(nonce는 0).
//            여러 기기가 같은 키로 많은 메시지를 암호화해도 nonce가 겹칠 일이 없다.
//   키 전달  받는 기기의 X25519 공개 키로 감싼다: 한 번 쓰는 X25519 키 쌍 → ECDH → HKDF → AES-256-GCM.
// ---------------------------------------------------------------------------------------------

// Electron의 암호 라이브러리(BoringSSL)는 createCipheriv로 ChaCha20-Poly1305를 내주지 않는다. 앱과 시험(Node) 양쪽에 있는 것을 쓴다
const AEAD = 'aes-256-gcm'
const ZERO_IV = Buffer.alloc(12)
const SALT = 16
const TAG = 16
/** 암호화하면 늘어나는 크기 */
export const SEAL_OVERHEAD = SALT + TAG

export const randomKey = (): Uint8Array => new Uint8Array(randomBytes(32))

/** 키를 드러내지 않고 같은 키인지 견주는 값. 관리 기록에 적어, 다른 기기가 건넨 키가 맞는 키인지 확인한다 */
export function keyId(key: Uint8Array): Uint8Array {
  return sha256(Buffer.from('krillspace/1/kid\0'), key)
}

function messageKey(key: Uint8Array, salt: Uint8Array, use: string): Buffer {
  if (key.length !== 32) throw new RangeError('key must be 32 bytes')
  return Buffer.from(hkdfSync('sha256', key, salt, Buffer.from(`krillspace/1/${use}`), 32))
}

/** 암호화한다. 결과는 소금 + 암호문 + 인증값. aad는 암호문이 놓일 자리(문서, 기기, 번호)를 묶는다 */
export function sealWith(key: Uint8Array, use: string, plain: Uint8Array, aad: Uint8Array): Uint8Array {
  const salt = randomBytes(SALT)
  const c = createCipheriv(AEAD, messageKey(key, salt, use), ZERO_IV, { authTagLength: TAG })
  c.setAAD(aad, { plaintextLength: plain.length })
  return new Uint8Array(Buffer.concat([salt, c.update(plain), c.final(), c.getAuthTag()]))
}

/** 푼다. 키나 자리가 다르거나 바뀐 암호문이면 undefined */
export function openWith(key: Uint8Array, use: string, sealed: Uint8Array, aad: Uint8Array): Uint8Array | undefined {
  if (sealed.length < SALT + TAG) return undefined
  const b = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.length)
  try {
    const d = createDecipheriv(AEAD, messageKey(key, b.subarray(0, SALT), use), ZERO_IV, { authTagLength: TAG })
    d.setAAD(aad, { plaintextLength: b.length - SALT - TAG })
    d.setAuthTag(b.subarray(b.length - TAG))
    return new Uint8Array(Buffer.concat([d.update(b.subarray(SALT, b.length - TAG)), d.final()]))
  } catch {
    return undefined // 인증값이 맞지 않는다. 부른 쪽이 코드를 붙여 거부한다
  }
}

/** 키 교환(X25519)을 하는 것. 개인 키는 밖으로 내지 않는다 */
export interface Box {
  publicKey: Uint8Array
  /** 상대 공개 키와의 공유 값 */
  dh(peer: Uint8Array): Uint8Array
}

const xPublic = (pub: Uint8Array) => createPublicKey({ key: Buffer.concat([X_SPKI, pub]), format: 'der', type: 'spki' })

export function boxFromKey(priv: KeyObject): Box {
  const publicKey = new Uint8Array(createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(X_SPKI.length))
  return { publicKey, dh: (peer) => new Uint8Array(diffieHellman({ privateKey: priv, publicKey: xPublic(peer) })) }
}

/** 32바이트 씨앗에서 키 교환용 키를 만든다 */
export function boxFromSeed(seed: Uint8Array): Box {
  return boxFromKey(createPrivateKey({ key: Buffer.concat([X_PKCS8, seed]), format: 'der', type: 'pkcs8' }))
}

const WRAP_INFO = (eph: Uint8Array, to: Uint8Array) => concat(eph, to)

/**
 * 받는 쪽의 X25519 공개 키 앞으로 잠근다(ECIES): 한 번 쓰는 키 쌍 → ECDH → SHA-256 → sealWith.
 * 결과는 한 번 쓰는 공개 키(32) + 소금 + 암호문 + 인증값. wrapKey가 키 하나를 이렇게 감싼다
 */
export function sealTo(to: Uint8Array, use: string, plain: Uint8Array, aad: Uint8Array): Uint8Array {
  const eph = boxFromKey(generateKeyPairSync('x25519').privateKey)
  const shared = sha256(eph.dh(to), WRAP_INFO(eph.publicKey, to))
  return concat(eph.publicKey, sealWith(shared, use, plain, aad))
}

/** sealTo로 이 키 앞으로 잠근 것을 푼다. 다른 키 앞으로 잠갔거나 바뀌었으면 undefined */
export function openFrom(box: Box, use: string, sealed: Uint8Array, aad: Uint8Array): Uint8Array | undefined {
  if (sealed.length < 32 + SEAL_OVERHEAD) return undefined
  const eph = sealed.subarray(0, 32)
  let shared: Uint8Array
  try {
    shared = sha256(box.dh(eph), WRAP_INFO(eph, box.publicKey))
  } catch {
    return undefined // 곡선 위에 없는 공개 키
  }
  return openWith(shared, use, sealed.subarray(32), aad)
}

/** 키 하나를 받는 기기의 공개 키로 감싼다. 결과는 한 번 쓰는 공개 키(32) + 소금 + 암호문 + 인증값 */
export function wrapKey(to: Uint8Array, key: Uint8Array, aad: Uint8Array): Uint8Array {
  return sealTo(to, 'wrap', key, aad)
}

/** 이 기기 앞으로 감싼 키를 푼다. 이 기기 것이 아니거나 바뀌었으면 undefined */
export function unwrapKey(box: Box, wrapped: Uint8Array, aad: Uint8Array): Uint8Array | undefined {
  if (wrapped.length !== 32 + SEAL_OVERHEAD + 32) return undefined
  return openFrom(box, 'wrap', wrapped, aad)
}

export const hex = (b: Uint8Array): string => Buffer.from(b.buffer, b.byteOffset, b.length).toString('hex')
/** 로그에 넣는 짧은 식별자(앞 8바이트) */
export const short = (b: Uint8Array): string => hex(b.subarray(0, 8))
export const eq = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && Buffer.compare(a, b) === 0
export function concat(...parts: Uint8Array[]): Uint8Array {
  return new Uint8Array(Buffer.concat(parts))
}
