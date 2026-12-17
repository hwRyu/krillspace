// 복구 키: 사용자를 식별하는 키. 처음 실행할 때 만들어 사용자가 따로 보관하고, 기기에는 공개 키만 남긴다.
//
//   씨앗(32바이트)  →  HKDF "recovery/sign"    →  Ed25519 서명 키. 공개 키가 사용자 ID이고, 기기 묶기에 서명한다
//                   →  HKDF "recovery/backup"  →  X25519 키. 백업은 이 공개 키로 암호화하므로 기기에는 여는 키가 없다
//
// 사용자에게 보이는 모양: WA1-XXXX-XXXX-... (Crockford Base32, 4글자씩 14묶음)
//   씨앗 32바이트 + 확인값 3바이트. 한 글자라도 잘못 적으면 확인값이 맞지 않는다.
//   헷갈리는 글자는 읽을 때 바꿔 준다: O는 0, I와 L은 1.

import { AppError } from '../../shared/codes'
import { concat, derive, eq, sha256, signerFromSeed, x25519Public, type Signer } from './crypto'

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const PREFIX = 'WA1'
const text = new TextEncoder()
const checkOf = (seed: Uint8Array) => sha256(text.encode('krillspace/1/recovery-check\0'), seed).subarray(0, 3)

export interface RecoveryIdentity {
  signer: Signer
  /** 사용자 ID */
  publicKey: Uint8Array
  /** 백업을 암호화할 공개 키 */
  backupPublicKey: Uint8Array
}

export function recoveryIdentity(seed: Uint8Array): RecoveryIdentity {
  const signer = signerFromSeed(derive(seed, 'recovery/sign'))
  return { signer, publicKey: signer.publicKey, backupPublicKey: x25519Public(derive(seed, 'recovery/backup')) }
}

export function formatRecoveryKey(seed: Uint8Array): string {
  if (seed.length !== 32) throw new RangeError('seed must be 32 bytes')
  const bytes = concat(seed, checkOf(seed)) // 35바이트 = 280비트 = 56글자
  let bits = 0n
  for (const b of bytes) bits = (bits << 8n) | BigInt(b)
  let out = ''
  for (let i = 55; i >= 0; i--) out += ALPHABET[Number((bits >> BigInt(i * 5)) & 31n)]
  return `${PREFIX}-${out.match(/.{4}/g)!.join('-')}`
}

/** 사용자가 적은 복구 키를 읽는다. 모양이나 확인값이 틀리면 CRYPTO-0003 */
export function parseRecoveryKey(input: string): Uint8Array {
  const s = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  // 접두사의 I는 위에서 1로 바뀌지 않는다(W, A, 1뿐이다)
  if (!s.startsWith(PREFIX) || s.length !== PREFIX.length + 56) throw new AppError('CRYPTO-0003', { reason: 'shape', length: Math.min(s.length, 999) })
  let bits = 0n
  for (const ch of s.slice(PREFIX.length)) {
    const v = ALPHABET.indexOf(ch)
    if (v < 0) throw new AppError('CRYPTO-0003', { reason: 'char' })
    bits = (bits << 5n) | BigInt(v)
  }
  const bytes = new Uint8Array(35)
  for (let i = 34; i >= 0; i--) {
    bytes[i] = Number(bits & 255n)
    bits >>= 8n
  }
  const seed = bytes.subarray(0, 32)
  if (!eq(checkOf(seed), bytes.subarray(32))) throw new AppError('CRYPTO-0003', { reason: 'check' })
  return seed
}

/** 복구 키의 마지막 묶음. 보관했는지 확인할 때 다시 적게 한다 */
export const lastGroup = (key: string): string => key.slice(-4)
