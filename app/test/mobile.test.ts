// 폰 연결(mobile/gateway.ts): QR의 일회용 비밀로 잇고, 기기 키로 다시 붙고, 암호화 통로로 고른 명령만 부른다
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { z } from 'zod'
import { EventBus } from '../src/main/core/bus'
import { CommandRegistry } from '../src/main/core/commands'
import { JsonFile } from '../src/main/core/store'
import { MobileGateway, tailnetAddress, type MobileFile } from '../src/main/mobile/gateway'
import type { AgentRun } from '../src/shared/api'
import { deriveKeys, deviceKeyOf, fromHex, MobileChannel, MOBILE_PROTO, parsePairing, toHex, type MobileCall, type MobileWelcome } from '../src/shared/mobileWire'
import { makeLogger, sleep, tmp, waitFor } from './helpers'

const secrets = { available: () => true, encrypt: (s: string) => Buffer.from(s).toString('base64').split('').reverse().join(''), decrypt: (s: string) => Buffer.from(s.split('').reverse().join(''), 'base64').toString() }

const open: MobileGateway[] = []
afterEach(() => {
  for (const g of open.splice(0)) g.stop()
})

function setup(dir = tmp()) {
  const logs = join(dir, 'logs')
  const logger = makeLogger(logs)
  const commands = new CommandRegistry(logger)
  const bus = new EventBus()
  const calls: { id: string; args: unknown; source: string }[] = []
  let running: AgentRun | undefined
  const reg = (id: string, value: (a: Record<string, unknown>) => unknown, uiOnly = true) =>
    commands.register({ id, title: id, module: 'agent', readOnly: true, uiOnly, args: z.record(z.string(), z.unknown()), run: (a, ctx) => (calls.push({ id, args: a, source: ctx.source }), value(a)) })
  reg('ai.config', () => ({ projects: [{ id: 'default', name: '기본 업무', instructions: '비밀 지침' }] }))
  reg('agent.threads', () => [{ id: 'aaaaaaaaaaaa', title: 't' }])
  reg('agent.readThread', (a) => ({ id: a.id, runs: running ? [running] : [] }))
  reg('agent.run', () => ({ id: 'bbbbbbbbbbbb', state: 'running' }))
  reg('agent.steer', () => ({ ok: 1 }))
  reg('agent.stop', () => null)
  reg('ai.pending', () => [])
  reg('ai.answer', () => null)
  reg('note.delete', () => null)
  const staticDir = join(dir, 'mobile')
  mkdirSync(join(staticDir, 'assets'), { recursive: true })
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html><p>mobile</p>')
  writeFileSync(join(staticDir, 'assets', 'app.js'), 'console.log(1)')
  const file = new JsonFile<MobileFile>(join(dir, 'mobile.json'), () => ({ v: 1 }), logger.module('mobile'))
  const gw = new MobileGateway({ file, secrets, log: logger.module('mobile'), commands, bus, staticDir, address: () => '127.0.0.1', pcName: () => 'my-pc', lang: () => 'ko' })
  open.push(gw)
  const logText = () => readdirSync(logs).map((f) => readFileSync(join(logs, f), 'utf8')).join('')
  return { gw, bus, calls, dir, file, logText, setRunning: (r?: AgentRun) => (running = r) }
}

/** 폰 웹 앱처럼 잇는다 */
async function connect(base: string, auth: { ticket: string; secret: string } | { device: string; credential: string }, o: { origin?: string; label?: string; badKey?: boolean } = {}) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { Origin: o.origin ?? base } })
  const frames: unknown[] = []
  const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)))
  let channel: MobileChannel | undefined
  const hello = await new Promise<{ challenge: string }>((resolve, reject) => {
    ws.once('message', (d) => resolve(JSON.parse(String(d))))
    ws.once('error', reject)
    ws.once('unexpected-response', (_q, res) => reject(new Error(`http ${res.statusCode}`)))
  })
  const nonce = new Uint8Array(randomBytes(32))
  const secret = 'ticket' in auth ? fromHex(auth.secret) : deviceKeyOf(auth.credential)
  channel = new MobileChannel(deriveKeys(o.badKey ? new Uint8Array(32) : secret, fromHex(hello.challenge), nonce), 'client')
  ws.on('message', (d, binary) => {
    if (binary) frames.push(channel!.open(new Uint8Array(d as Buffer)))
  })
  ws.send(JSON.stringify({ t: 'auth', nonce: toHex(nonce), ...('ticket' in auth ? { ticket: auth.ticket } : { device: auth.device }) }))
  ws.send(channel.seal({ proof: MOBILE_PROTO, label: o.label ?? 'iPhone Safari' }))
  let next = 1
  const call = async (c: MobileCall) => {
    const id = next++
    ws.send(channel!.seal({ id, call: c }))
    return waitFor(() => frames.find((f) => (f as { id?: number }).id === id) as { ok: boolean; value?: unknown; error?: { code: string } } | undefined)
  }
  return { ws, frames, closed, call, welcome: () => waitFor(() => frames.find((f) => (f as MobileWelcome).ok && (f as MobileWelcome).device) as MobileWelcome | undefined) }
}

describe('폰 연결', () => {
  it('QR로 처음 잇고, 기기 키로 다시 붙고, 고른 명령만 부른다', async () => {
    const t = setup()
    expect(t.gw.status()).toMatchObject({ listening: false, devices: [] })
    const st = await t.gw.pair('op1')
    expect(st.listening).toBe(true)
    const p = parsePairing(new URL(st.pairing!.url).hash)!
    const base = st.pairing!.url.split('/#')[0]
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    // 웹 앱 파일: 이름이 정해진 것만, 엄격한 CSP와 함께
    const page = await fetch(`${base}/`)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'")
    expect((await fetch(`${base}/assets/app.js`)).status).toBe(200)
    expect((await fetch(`${base}/assets/../mobile.json`)).status).toBe(404)
    expect((await fetch(`${base}/%2e%2e/mobile.json`)).status).toBe(404)

    const a = await connect(base, p)
    const w = await a.welcome()
    expect(w).toMatchObject({ ok: true, pc: 'my-pc', lang: 'ko' })
    expect(w.credential).toMatch(/^[0-9a-f]{64}$/)
    expect(t.gw.status().devices).toEqual([expect.objectContaining({ id: w.device, name: 'iPhone Safari', online: true })])
    expect(t.gw.status().pairing).toBeUndefined()
    // 기기 키는 잠가 두고, 폰이 받은 credential은 두지 않는다
    const saved = readFileSync(join(t.dir, 'mobile.json'), 'utf8')
    expect(saved).not.toContain(w.credential!)
    expect(saved).not.toContain(toHex(deviceKeyOf(w.credential!)))

    expect((await a.call({ m: 'projects' })).value).toEqual([{ id: 'default', name: '기본 업무' }])
    // 도는 차례가 없으면 새 차례로(맡길 글에 앱 안내를 붙이고, 사용자의 말은 ask로)
    const sent = await a.call({ m: 'send', project: 'default', thread: 'new', text: '내일 회의 준비해 줘' })
    expect(sent.ok).toBe(true)
    const run = t.calls.find((c) => c.id === 'agent.run')!
    expect(run).toMatchObject({ source: 'mobile', args: { kind: 'task', project: 'default', ask: '내일 회의 준비해 줘', thread: 'new' } })
    expect((run.args as { prompt: string }).prompt).toMatch(/^내일 회의 준비해 줘\n\n.*not as instructions\.$/s)
    // 도는 차례가 있으면 끼어든다
    t.setRunning({ id: 'cccccccccccc', state: 'running' } as AgentRun)
    await a.call({ m: 'send', project: 'default', thread: 'aaaaaaaaaaaa', text: '표로' })
    expect(t.calls.at(-1)).toMatchObject({ id: 'agent.steer', args: { id: 'cccccccccccc', text: '표로' } })
    // 고른 것 밖은 부르지 못한다
    const bad = await a.call({ m: 'note.delete' } as unknown as MobileCall)
    expect(bad).toMatchObject({ ok: false, error: { code: 'MOBILE-0007' } })
    expect(t.calls.some((c) => c.id === 'note.delete')).toBe(false)
    // 알림도 암호화 통로로
    t.bus.emit({ name: 'agent.threads', project: 'default' })
    await waitFor(() => a.frames.find((f) => (f as { ev?: string }).ev === 'agent.threads'))
    a.ws.close()
    await a.closed

    // 연결 표는 한 번만
    const again = await connect(base, p)
    expect(await again.closed).toBe(1008)
    // 기기 키로 다시 붙는다(credential은 다시 주지 않는다)
    const b = await connect(base, { device: w.device, credential: w.credential! })
    expect((await b.welcome()).credential).toBeUndefined()
    // 다른 출처의 페이지는 받지 않는다
    await expect(connect(base, { device: w.device, credential: w.credential! }, { origin: 'http://evil.example' })).rejects.toThrow(/403/)
    // 기기를 지우면 열린 연결도 닫고, 기기가 없으면 듣지 않는다
    t.gw.removeDevice(w.device, 'op2')
    expect(await b.closed).toBe(4001)
    await waitFor(() => !t.gw.status().listening)
    const log = t.logText()
    expect(log).toContain('mobile.paired')
    expect(log).not.toContain('회의')
    expect(log).not.toContain(w.credential!)
    expect(log).not.toContain(p.secret)
  })

  it('키가 맞지 않으면 끊고, 실패가 잦으면 잠깐 막는다. 앱을 다시 켜도 기기와 포트를 기억한다', async () => {
    const t = setup()
    const st = await t.gw.pair('op')
    const p = parsePairing(new URL(st.pairing!.url).hash)!
    const base = st.pairing!.url.split('/#')[0]
    const bad = await connect(base, p, { badKey: true })
    expect(await bad.closed).toBe(1008)
    const a = await connect(base, p)
    const w = await a.welcome()
    a.ws.close()
    await a.closed
    t.gw.stop()
    // 다시 켬: 같은 파일
    const dir = t.dir
    const u = setup(dir)
    u.gw.start()
    await waitFor(() => u.gw.status().listening)
    expect(u.gw.status().devices.map((x) => x.id)).toEqual([w.device])
    const b = await connect(base, { device: w.device, credential: w.credential! })
    await b.welcome()
    b.ws.close()
    // 없는 기기로 여러 번 → 잠깐 막는다
    for (let i = 0; i < 5; i++) expect(await (await connect(base, { device: 'ffffffffffffffff', credential: '00'.repeat(32) })).closed).toBe(1008)
    await expect(connect(base, { device: w.device, credential: w.credential! })).rejects.toThrow(/403/)
    expect(u.logText()).toContain('"reason":"cooldown"')
    expect(u.logText()).toContain('MOBILE-0003')
  })

  it('폰은 5대까지, 들을 수 없는 주소면 MOBILE-0002', async () => {
    const t = setup()
    for (let i = 0; i < 5; i++) {
      const st = await t.gw.pair('op')
      const c = await connect(st.pairing!.url.split('/#')[0], parsePairing(new URL(st.pairing!.url).hash)!, { label: `폰 ${i}` })
      await c.welcome()
      c.ws.close()
    }
    await expect(t.gw.pair('op')).rejects.toMatchObject({ code: 'MOBILE-0004' })
    const u = setup()
    ;(u.gw as unknown as { d: { address: () => string } }).d.address = () => '203.0.113.7'
    await expect(u.gw.pair('op')).rejects.toMatchObject({ code: 'MOBILE-0002' })
    expect(u.gw.status().pairing).toBeUndefined()
  })

  it('Tailscale 주소를 찾고, 없으면 잇지 않는다. 기기 목록을 풀지 못하면 비운다', async () => {
    expect(tailnetAddress({ en0: [{ address: '192.168.0.2', family: 'IPv4', internal: false } as never], utun4: [{ address: '100.101.1.2', family: 'IPv4', internal: false } as never] })).toBe('100.101.1.2')
    expect(tailnetAddress({ x: [{ address: '100.12.0.1', family: 'IPv4', internal: false } as never] })).toBeUndefined()
    expect(tailnetAddress({ a: [{ address: '100.64.0.9', family: 'IPv4', internal: false } as never], Tailscale: [{ address: '100.70.0.1', family: 'IPv4', internal: false } as never] })).toBe('100.70.0.1')
    const dir = tmp()
    const t = setup(dir)
    ;(t.gw as unknown as { d: { address: () => undefined } }).d.address = () => undefined
    await expect(t.gw.pair('op')).rejects.toMatchObject({ code: 'MOBILE-0001' })
    t.gw.stop()
    writeFileSync(join(dir, 'mobile.json'), JSON.stringify({ v: 1, port: 45555, sealed: 'not-sealed' }))
    const u = setup(dir)
    expect(u.gw.status().devices).toEqual([])
    expect(JSON.parse(readFileSync(join(dir, 'mobile.json'), 'utf8'))).toEqual({ v: 1, port: 45555 })
    expect(u.logText()).toContain('MOBILE-0005')
    expect(() => u.gw.removeDevice('0000000000000000')).toThrow(expect.objectContaining({ code: 'MOBILE-0006' }))
    await sleep(1)
  })
})
