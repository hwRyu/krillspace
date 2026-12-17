// TLS에 쓰는 자체 서명 인증서. 앱을 켤 때마다 새로 만들고 저장하지 않는다.
//
// 이 인증서는 누구인지를 증명하지 않는다(TLS를 열기 위한 것일 뿐이다). 상대가 누구인지는 연결마다 달라지는 값에
// 기기 키로 서명해 확인한다(sync/session.ts의 hello). Node에는 인증서를 만드는 API가 없어 DER를 직접 짠다.

import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'

function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n])
  if (n < 0x100) return Buffer.from([0x81, n])
  return Buffer.from([0x82, n >> 8, n & 0xff])
}
const der = (tag: number, ...parts: Uint8Array[]) => {
  const body = Buffer.concat(parts)
  return Buffer.concat([Buffer.from([tag]), len(body.length), body])
}
const seq = (...parts: Uint8Array[]) => der(0x30, ...parts)

/** 2049년까지는 UTCTime, 그 뒤는 GeneralizedTime(X.509 규칙) */
function time(d: Date): Buffer {
  const s = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'
  return d.getUTCFullYear() < 2050 ? der(0x17, Buffer.from(s.slice(2))) : der(0x18, Buffer.from(s))
}

const ECDSA_SHA256 = seq(Buffer.from('06082a8648ce3d040302', 'hex'))
const NAME = seq(der(0x31, seq(Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from('krillspace')))))
const pem = (label: string, b: Buffer) => `-----BEGIN ${label}-----\n${b.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`

export interface TlsIdentity {
  cert: string
  key: string
}

export function makeTlsIdentity(now = new Date()): TlsIdentity {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const serial = randomBytes(8)
  serial[0] = (serial[0] & 0x7f) | 0x01 // 양수, 앞자리 0 없음
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))), // v3
    der(0x02, serial),
    ECDSA_SHA256,
    NAME,
    seq(time(new Date(now.getTime() - 86400_000)), time(new Date(now.getTime() + 5 * 365 * 86400_000))),
    NAME,
    publicKey.export({ format: 'der', type: 'spki' }),
  )
  const sig = sign('sha256', tbs, privateKey)
  const cert = seq(tbs, ECDSA_SHA256, der(0x03, Buffer.from([0]), sig))
  return { cert: pem('CERTIFICATE', cert), key: privateKey.export({ format: 'pem', type: 'pkcs8' }) as string }
}
