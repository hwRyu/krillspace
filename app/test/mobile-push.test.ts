// 폰 알림(mobile/push.ts)과 Tailscale https(mobile/tailscale.ts): 잠근 글은 폰의 키로만 풀리고, 알려진 푸시 서버만 부르고, 보고 있으면 보내지 않는다
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { EventBus } from '../src/main/core/bus'
import { CommandRegistry } from '../src/main/core/commands'
import { JsonFile } from '../src/main/core/store'
import { MobileGateway, type MobileDeps, type MobileFile } from '../src/main/mobile/gateway'
import { makeVapid, packNote, sealPush, validSub, vapidAuth } from '../src/main/mobile/push'
import { tailnetCert } from '../src/main/mobile/tailscale'
import { makeTlsIdentity } from '../src/main/net/cert'
import { AppError } from '../src/shared/codes'
import { deriveKeys, deviceKeyOf, fromHex, Joiner, MobileChannel, MOBILE_MAX_DOWN, MOBILE_PROTO, parsePairing, pieces, toHex, type MobileCall, type MobilePushSub, type MobileWelcome } from '../src/shared/mobileWire'
import { makeLogger, sleep, tmp, waitFor } from './helpers'

const hmac = (k: Uint8Array, d: Uint8Array) => createHmac('sha256', k).update(d).digest()

/** 폰의 브라우저가 하는 일: 키를 만들고, 받은 것을 푼다(RFC 8291을 거꾸로) */
function browser(endpoint = 'https://web.push.apple.com/abc', fixed?: { priv: string; auth: string }) {
  const e = createECDH('prime256v1')
  if (fixed) e.setPrivateKey(Buffer.from(fixed.priv, 'base64url'))
  else e.generateKeys()
  const pub = e.getPublicKey()
  const auth = fixed ? Buffer.from(fixed.auth, 'base64url') : randomBytes(16)
  const sub: MobilePushSub = { endpoint, p256dh: pub.toString('base64url'), auth: auth.toString('base64url') }
  const text = (b: Uint8Array) => {
    const body = Buffer.from(b)
    const salt = body.subarray(0, 16)
    const from = body.subarray(21, 21 + body[20])
    const ikm = hmac(hmac(auth, e.computeSecret(from)), Buffer.concat([Buffer.from('WebPush: info\0'), pub, from, Buffer.from([1])]))
    const prk = hmac(salt, ikm)
    const d = createDecipheriv('aes-128-gcm', hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16), hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12))
    d.setAuthTag(body.subarray(-16))
    const plain = Buffer.concat([d.update(body.subarray(21 + body[20], -16)), d.final()])
    expect(plain.at(-1)).toBe(2)
    return plain.subarray(0, -1).toString()
  }
  return { sub, text, open: (b: Uint8Array) => JSON.parse(text(b)) as { title: string; body: string; go?: string } }
}

describe('웹 푸시', () => {
  it('이 시험의 푸는 쪽이 표준과 같다(RFC 8291 5절의 보기)', () => {
    const b = browser(undefined, { priv: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94', auth: 'BTBZMqHH6r4Tts7J_aSIgg' })
    const msg = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
    expect(b.text(Buffer.from(msg, 'base64url'))).toBe('When I grow up, I want to be a watermelon')
  })

  it('서비스 워커: 받은 글로 알림을 띄우고, 누르면 열려 있는 웹 앱에 갈 곳을 알리거나 새로 연다', async () => {
    const on: Record<string, (e: unknown) => void> = {}
    const shown: unknown[] = []
    const said: unknown[] = []
    const opened: string[] = []
    let windows: unknown[] = []
    const self = {
      addEventListener: (n: string, f: (e: unknown) => void) => (on[n] = f),
      registration: { showNotification: async (title: string, o: object) => void shown.push({ title, ...o }) },
      clients: { matchAll: async () => windows, openWindow: async (u: string) => void opened.push(u) },
    }
    new Function('self', readFileSync(join(__dirname, '../src/mobile/public/sw.js'), 'utf8'))(self)
    const fire = async (name: string, e: object) => {
      let work: Promise<unknown> | undefined
      on[name]({ ...e, waitUntil: (p: Promise<unknown>) => (work = p) })
      await work
    }
    await fire('push', { data: { json: () => ({ title: '답', body: '끝', go: 'work:default:t1' }) } })
    await fire('push', { data: null })
    expect(shown).toMatchObject([{ title: '답', body: '끝', data: { go: 'work:default:t1' } }, { title: 'Krillspace' }])
    const notification = { close: () => undefined, data: { go: 'work:default:t1' } }
    await fire('notificationclick', { notification })
    expect(opened).toEqual(['./#go=work%3Adefault%3At1'])
    windows = [{ postMessage: (m: unknown) => said.push(m), focus: async () => undefined }]
    await fire('notificationclick', { notification })
    expect(said).toEqual([{ go: 'work:default:t1' }])
    expect(opened).toHaveLength(1)
  })

  it('폰의 키로만 풀리게 잠그고, 긴 글은 줄인다', () => {
    const b = browser()
    expect(b.open(sealPush(packNote({ title: '답', body: '끝', go: 'work:default:t1' }), b.sub))).toEqual({ title: '답', body: '끝', go: 'work:default:t1' })
    expect(sealPush(packNote({ title: '가'.repeat(900), body: '\u0001'.repeat(9000) }), b.sub).length).toBeLessThan(4096)
    expect(() => browser().open(sealPush(packNote({ title: 'a', body: 'b' }), b.sub))).toThrow()
  })

  it('서버 키의 서명은 푸시 서버의 출처에 대고 하고, 이메일을 넣지 않는다', () => {
    const k = makeVapid()
    const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(vapidAuth('https://fcm.googleapis.com/fcm/send/x', k, 1_000_000))!
    const pub = Buffer.from(m[4], 'base64url')
    const key = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } })
    expect(verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url'))).toBe(true)
    const claims = JSON.parse(Buffer.from(m[2], 'base64url').toString()) as { aud: string; exp: number; sub: string }
    expect(claims.aud).toBe('https://fcm.googleapis.com')
    expect(claims.exp).toBe(1000 + 12 * 3600)
    expect(claims.sub).toMatch(/^https:/)
  })

  it('알려진 푸시 서버만 받는다', () => {
    const { sub } = browser()
    for (const e of ['https://web.push.apple.com/x', 'https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-par02p.notify.windows.com/w/?token=x']) expect(validSub({ ...sub, endpoint: e })).toBe(true)
    for (const e of ['http://web.push.apple.com/x', 'https://127.0.0.1/x', 'https://web.push.apple.com.evil.test/x', 'https://web.push.apple.com:8443/x', 'https://evilfcm.googleapis.com/x', 'x']) expect(validSub({ ...sub, endpoint: e })).toBe(false)
    expect(validSub({ ...sub, auth: 'AAAA' })).toBe(false)
    expect(validSub(null)).toBe(false)
    expect(validSub({ ...sub, endpoint: 'http://127.0.0.1:9/x' }, 'http://127.0.0.1:9')).toBe(true)
  })
})

describe('Tailscale 인증서', () => {
  const id = makeTlsIdentity()
  const status = (domains: string[] | null) => JSON.stringify({ Self: { DNSName: 'my-pc.tail1.ts.net.' }, CertDomains: domains })
  it('이름과 인증서를 받고, https를 켜지 않은 tailnet과 실패를 가른다', async () => {
    const got = await tailnetCert(async (a) => (a[0] === 'status' ? status(['my-pc.tail1.ts.net']) : `${id.cert}${id.key}`))
    expect(got.host).toBe('my-pc.tail1.ts.net')
    expect(got.cert).toContain('BEGIN CERTIFICATE')
    expect(got.key).toContain('PRIVATE KEY')
    await expect(tailnetCert(async () => status(null))).rejects.toMatchObject({ code: 'MOBILE-0013' })
    await expect(tailnetCert(async () => Promise.reject(new Error('x')))).rejects.toMatchObject({ code: 'MOBILE-0014' })
    await expect(tailnetCert(async (a) => (a[0] === 'status' ? status(['my-pc.tail1.ts.net']) : 'nope'))).rejects.toMatchObject({ code: 'MOBILE-0014' })
  })
})

const secrets = { available: () => true, encrypt: (s: string) => Buffer.from(s).toString('base64').split('').reverse().join(''), decrypt: (s: string) => Buffer.from(s.split('').reverse().join(''), 'base64').toString() }
const open: MobileGateway[] = []
afterEach(() => {
  for (const g of open.splice(0)) g.stop()
})

function setup(o: Partial<MobileDeps> = {}) {
  const dir = tmp()
  const logs = join(dir, 'logs')
  const logger = makeLogger(logs)
  const bus = new EventBus()
  const staticDir = join(dir, 'mobile')
  mkdirSync(staticDir, { recursive: true })
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html>')
  writeFileSync(join(staticDir, 'sw.js'), '// sw')
  const file = new JsonFile<MobileFile>(join(dir, 'mobile.json'), () => ({ v: 1 }), logger.module('mobile'))
  const posts: { url: string; headers: Record<string, string>; body: Uint8Array }[] = []
  const at = { pc: false, status: 201 }
  const gw = new MobileGateway({
    file,
    secrets,
    log: logger.module('mobile'),
    commands: new CommandRegistry(logger),
    bus,
    staticDir,
    address: () => '127.0.0.1',
    pcName: () => 'my-pc',
    lang: () => 'ko',
    atPc: () => at.pc,
    post: async (url, init) => (posts.push({ url, headers: init.headers, body: init.body }), { status: at.status }),
    ...o,
  })
  open.push(gw)
  return { gw, bus, posts, at, file, logText: () => readdirSync(logs).map((f) => readFileSync(join(logs, f), 'utf8')).join('') }
}

async function connect(base: string, auth: { ticket: string; secret: string } | { device: string; credential: string }, dial = base) {
  const ws = new WebSocket(`${dial.replace('http', 'ws')}/ws`, { headers: { Origin: new URL(base).origin }, rejectUnauthorized: false })
  const hello = await new Promise<{ challenge: string }>((resolve, reject) => (ws.once('message', (d) => resolve(JSON.parse(String(d)))), ws.once('error', reject)))
  const nonce = new Uint8Array(randomBytes(32))
  const ch = new MobileChannel(deriveKeys('ticket' in auth ? fromHex(auth.secret) : deviceKeyOf(auth.credential), fromHex(hello.challenge), nonce), 'client')
  const frames: unknown[] = []
  const joiner = new Joiner(MOBILE_MAX_DOWN)
  ws.on('message', (d, binary) => {
    const f = binary ? joiner.push(new Uint8Array(d as Buffer)) : undefined
    if (f) frames.push(ch.open(f, MOBILE_MAX_DOWN))
  })
  const put = (v: unknown) => pieces(ch.seal(v)).forEach((p) => ws.send(p))
  ws.send(JSON.stringify({ t: 'auth', nonce: toHex(nonce), ...('ticket' in auth ? { ticket: auth.ticket } : { device: auth.device }) }))
  put({ proof: MOBILE_PROTO, label: 'iPhone' })
  const welcome = (await waitFor(() => frames[0])) as MobileWelcome
  let next = 1
  const call = async (c: MobileCall) => {
    const id = next++
    put({ id, call: c })
    return (await waitFor(() => frames.find((f) => (f as { id?: number }).id === id))) as { ok: boolean; value?: unknown; error?: { code: string } }
  }
  return { ws, welcome, call }
}

async function phone(t: ReturnType<typeof setup>) {
  const url = (await t.gw.pair('op')).pairing!.url
  return connect(url.split('/#')[0], parsePairing(new URL(url).hash)!)
}

describe('폰에 알리기', () => {
  it('켜면 확인 알림이 하나 오고, 폰이나 PC에서 보고 있으면 보내지 않는다. 글은 로그에 남지 않는다', async () => {
    const t = setup()
    const a = await phone(t)
    const b = browser()
    const { key, on } = (await a.call({ m: 'push' })).value as { key: string; on: boolean }
    expect(on).toBe(false)
    expect(Buffer.from(key, 'base64url')).toHaveLength(65)
    expect((await a.call({ m: 'pushOn', sub: b.sub })).ok).toBe(true)
    expect(t.posts).toHaveLength(1)
    expect(t.posts[0].headers).toMatchObject({ 'Content-Encoding': 'aes128gcm', Urgency: 'high' })
    expect(b.open(t.posts[0].body).title).toBe('Krillspace')
    expect(t.gw.status().devices[0].push).toBe(true)
    // 폰이 웹 앱을 보고 있다
    t.gw.notify({ title: 'AI가 답했습니다', body: '비밀 제목', go: 'work:default:t1' })
    await sleep(30)
    expect(t.posts).toHaveLength(1)
    // 폰이 화면을 떠났다
    await a.call({ m: 'seen', on: false })
    t.at.pc = true
    t.gw.notify({ title: 'x', body: 'y' })
    await sleep(30)
    expect(t.posts).toHaveLength(1)
    t.at.pc = false
    t.gw.notify({ title: 'AI가 답했습니다', body: '비밀 제목', go: 'work:default:t1' })
    await waitFor(() => t.posts[1])
    expect(b.open(t.posts[1].body)).toEqual({ title: 'AI가 답했습니다', body: '비밀 제목', go: 'work:default:t1' })
    // 승인 요청은 폰 연결이 스스로 알린다(끊긴 폰에도)
    a.ws.close()
    await waitFor(() => (t.gw.status().devices[0].online ? undefined : true))
    t.bus.emit({ name: 'ai.approval', request: { id: 'a1', command: 'x', title: '메일 보내기', origin: 'app', fields: [], askedAt: 1, project: { id: 'p', name: '업무' } } })
    await waitFor(() => t.posts[2])
    expect(b.open(t.posts[2].body).body).toBe('메일 보내기 · 업무')
    await waitFor(() => (t.logText().includes('mobile.push.sent') ? true : undefined))
    for (const secret of ['비밀 제목', b.sub.auth, 'apple.com/abc']) expect(t.logText()).not.toContain(secret)
    expect(JSON.stringify(t.file.read())).not.toContain(b.sub.auth)
  })

  it('폰이 구독을 지웠으면(410) 주소를 버리고, 켤 때 닿지 않거나 주소가 이상하면 MOBILE-0015', async () => {
    const t = setup()
    const a = await phone(t)
    const b = browser()
    t.at.status = 403
    expect((await a.call({ m: 'pushOn', sub: b.sub })).error?.code).toBe('MOBILE-0015')
    expect(t.gw.status().devices[0].push).toBeUndefined()
    expect((await a.call({ m: 'pushOn', sub: { ...b.sub, endpoint: 'https://127.0.0.1/x' } })).error?.code).toBe('MOBILE-0015')
    t.at.status = 201
    expect((await a.call({ m: 'pushOn', sub: b.sub })).ok).toBe(true)
    // 다시 붙을 때 알려 주는 것은 확인 알림을 보내지 않는다
    const n = t.posts.length
    expect((await a.call({ m: 'pushOn', sub: b.sub, quiet: true })).ok).toBe(true)
    expect(t.posts).toHaveLength(n)
    await a.call({ m: 'seen', on: false })
    t.at.status = 410
    t.gw.notify({ title: 'a', body: 'b' })
    await waitFor(() => (t.gw.status().devices[0].push ? undefined : true))
    expect((await a.call({ m: 'push' })).value).toMatchObject({ on: false })
  })
})

describe('Tailscale https', () => {
  it('켜면 http와 함께 열고 새 QR은 https로, 끄면 https만 닫는다', async () => {
    const id = makeTlsIdentity()
    const t = setup({ cert: async () => ({ host: 'my-pc.tail1.ts.net', ...id }) })
    const first = (await t.gw.pair('op')).pairing!.url
    const plain = first.split('/#')[0]
    const old = await connect(plain, parsePairing(new URL(first).hash)!)
    expect(t.gw.status().https).toEqual({ on: false, state: 'off' })
    expect((await t.gw.setHttps(true)).https).toEqual({ on: true, state: 'on', host: 'my-pc.tail1.ts.net' })
    expect(old.ws.readyState).toBe(old.ws.OPEN) // http로 붙어 있던 폰은 그대로
    const url = (await t.gw.pair('op')).pairing!.url
    expect(url).toMatch(/^https:\/\/my-pc\.tail1\.ts\.net:\d+\/#p=/)
    const base = url.split('/#')[0]
    const dial = `https://127.0.0.1:${new URL(url).port}`
    const status = await new Promise<number>((r, j) => request(`${dial}/sw.js`, { rejectUnauthorized: false }, (res) => (res.resume(), r(res.statusCode!))).on('error', j).end())
    expect(status).toBe(200)
    const b = await connect(base, parsePairing(new URL(url).hash)!, dial)
    expect(b.welcome.ok).toBe(true)
    // https 쪽에 http 출처로는 붙지 못한다
    await expect(connect(plain, { device: 'x', credential: '00' }, dial)).rejects.toThrow()
    const gone = new Promise((r) => b.ws.on('close', r))
    await t.gw.setHttps(false)
    await gone
    expect(old.ws.readyState).toBe(old.ws.OPEN)
    expect((await t.gw.pair('op')).pairing!.url.startsWith(plain)).toBe(true)
  })

  it('인증서를 받지 못하면 켜지 않고 까닭을 알린다. 켜 둔 뒤에 못 받으면 http로 잇는다', async () => {
    const t = setup({ cert: async () => Promise.reject(new AppError('MOBILE-0013')) })
    await expect(t.gw.setHttps(true)).rejects.toMatchObject({ code: 'MOBILE-0013' })
    expect(t.gw.status().https.on).toBe(false)
    t.file.write({ ...t.file.read(), https: true })
    expect((await t.gw.pair('op')).pairing!.url).toMatch(/^http:/)
    expect(t.gw.status().https).toEqual({ on: true, state: 'failed' })
  })
})
