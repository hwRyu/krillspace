// 폰 알림(웹 푸시). PC가 폰 브라우저의 푸시 서버(Apple, Google, Mozilla, Microsoft)에 직접 보낸다. 우리 서버는 없다.
// - 글은 폰의 공개 키로 잠가 보낸다(RFC 8291, aes128gcm): 푸시 서버는 길이와 보낸 때만 안다.
// - 보낸 이 확인은 VAPID(RFC 8292): 이 PC가 만든 ECDSA P-256 키로 서명한다. 폰은 처음 켤 때 이 공개 키를 받아 둔다.
// - 주소(endpoint)는 폰이 알려 준 것이라 알려진 푸시 서버만 부른다.

import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign } from 'node:crypto'
import type { MobilePushSub } from '../../shared/mobileWire'

export interface VapidKeys {
  /** 공개 키(압축하지 않은 점 65바이트, base64url) */
  pub: string
  /** 비밀 키(32바이트, base64url) */
  priv: string
}

/** 폰에 보이는 알림 하나. go는 누르면 열 곳(폰 웹 앱이 푼다) */
export interface PushNote {
  title: string
  body: string
  go?: string
}

const HOSTS = /^(fcm\.googleapis\.com|[\w.-]+\.push\.apple\.com|[\w.-]+\.push\.services\.mozilla\.com|[\w.-]+\.notify\.windows\.com)$/
/** 푸시 서버가 문제를 알릴 곳. 사용자의 이메일 대신 이 앱의 저장소 */
const CONTACT = 'https://github.com/hwRyu/krillspace'
/** 폰이 꺼져 있으면 푸시 서버가 이만큼 들고 있는다(초) */
const TTL_S = 4 * 3600
const TOKEN_S = 12 * 3600
/** 잠글 글의 상한(바이트). 푸시 서버는 잠근 것 4096바이트까지 받는다 */
const MAX_PLAIN = 3000

const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url')
const un = (s: string) => Buffer.from(s, 'base64url')
const hmac = (key: Uint8Array, ...data: Uint8Array[]) => data.reduce((h, d) => h.update(d), createHmac('sha256', key)).digest()

/** 알려진 푸시 서버의 주소이고 키의 모양이 맞는가. extra: 시험용 서버의 출처 */
export function validSub(s: unknown, extra?: string): s is MobilePushSub {
  const v = s as Partial<MobilePushSub> | null
  if (!v || typeof v.endpoint !== 'string' || typeof v.p256dh !== 'string' || typeof v.auth !== 'string' || v.endpoint.length > 1000) return false
  let u: URL
  try {
    u = new URL(v.endpoint)
  } catch {
    return false
  }
  if (!(u.protocol === 'https:' && !u.port && !u.username && HOSTS.test(u.hostname)) && !(extra && u.origin === extra)) return false
  const point = un(v.p256dh)
  return point.length === 65 && point[0] === 4 && un(v.auth).length === 16
}

export function makeVapid(): VapidKeys {
  const e = createECDH('prime256v1')
  const pub = e.generateKeys()
  // 앞자리 0이 빠질 수 있어 32바이트로 채운다
  return { pub: b64u(pub), priv: b64u(Buffer.concat([Buffer.alloc(32), e.getPrivateKey()]).subarray(-32)) }
}

/** Authorization 머리: 푸시 서버의 출처에 대고 서명한 짧은 표 */
export function vapidAuth(endpoint: string, keys: VapidKeys, now: number): string {
  const part = (v: unknown) => b64u(Buffer.from(JSON.stringify(v)))
  const body = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + TOKEN_S, sub: CONTACT })}`
  const pub = un(keys.pub)
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: keys.priv, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) } })
  return `vapid t=${body}.${b64u(sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }))}, k=${keys.pub}`
}

/** 폰의 키로 잠근다(RFC 8291). 레코드 하나 */
export function sealPush(plain: Uint8Array, sub: Pick<MobilePushSub, 'p256dh' | 'auth'>): Buffer {
  const phone = un(sub.p256dh)
  const e = createECDH('prime256v1')
  const mine = e.generateKeys()
  const salt = randomBytes(16)
  const ikm = hmac(hmac(un(sub.auth), e.computeSecret(phone)), Buffer.from('WebPush: info\0'), phone, mine, Buffer.from([1]))
  const prk = hmac(salt, ikm)
  const key = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16)
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12)
  const c = createCipheriv('aes-128-gcm', key, nonce)
  const body = Buffer.concat([c.update(plain), c.update(Buffer.from([2])), c.final(), c.getAuthTag()])
  const head = Buffer.alloc(21)
  salt.copy(head)
  head.writeUInt32BE(4096, 16)
  head[20] = mine.length
  return Buffer.concat([head, mine, body])
}

/** 알림을 글로(너무 길면 본문을 줄인다) */
export function packNote(n: PushNote): Buffer {
  let body = n.body.slice(0, 300)
  for (;;) {
    const out = Buffer.from(JSON.stringify({ title: n.title.slice(0, 120), body, ...(n.go ? { go: n.go } : {}) }))
    if (out.length <= MAX_PLAIN || !body) return out
    body = body.slice(0, Math.floor(body.length / 2))
  }
}

export type PushPost = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: Uint8Array<ArrayBuffer>; signal: AbortSignal; redirect: 'error' }) => Promise<{ status: number }>

/** 보낸다. ok: 받음, gone: 폰이 알림을 껐거나 웹 앱을 지움(주소를 버린다), failed: 그 밖 */
export async function sendPush(sub: MobilePushSub, note: PushNote, keys: VapidKeys, now: number, post: PushPost): Promise<{ result: 'ok' | 'gone' | 'failed'; status: number }> {
  const r = await post(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: vapidAuth(sub.endpoint, keys, now), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(TTL_S), Urgency: 'high' },
    body: new Uint8Array(sealPush(packNote(note), sub)),
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  })
  return { result: r.status >= 200 && r.status < 300 ? 'ok' : r.status === 404 || r.status === 410 ? 'gone' : 'failed', status: r.status }
}
