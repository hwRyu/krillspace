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
import { AppError } from '../src/shared/codes'
import { MobileGateway, tailnetAddress, type MobileFile } from '../src/main/mobile/gateway'
import { startRelay } from '../src/relay/node'
import type { AgentRun } from '../src/shared/api'
import { deriveKeys, deviceKeyOf, fromHex, Joiner, MobileChannel, MOBILE_FILE_PART, MOBILE_MAX_DOWN, MOBILE_PROTO, MOBILE_REFUSED, normalizeCode, pieces, pairCode, pairingFromCode, parsePairing, toHex, type MobileAiPlace, type MobileCall, type MobileFiles, type MobileWelcome } from '../src/shared/mobileWire'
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
  let aiOff = false
  const reg = (id: string, value: (a: Record<string, unknown>) => unknown, uiOnly = true) =>
    commands.register({ id, title: id, module: 'agent', readOnly: true, uiOnly, args: z.record(z.string(), z.unknown()), run: (a, ctx) => (calls.push({ id, args: a, source: ctx.source }), value(a)) })
  reg('ai.config', () => ({ projects: [{ id: 'default', name: '기본 업무', instructions: '비밀 지침' }] }))
  reg('agent.threads', () => [{ id: 'aaaaaaaaaaaa', title: 't' }])
  reg('agent.readThread', (a) => ({ id: a.id, runs: running ? [running] : [] }))
  reg('agent.run', () => ({ id: 'bbbbbbbbbbbb', state: 'running' }))
  let steerFail: string | undefined
  reg('agent.steer', () => {
    if (steerFail) throw new AppError('AGENT-0036', { reason: steerFail })
    return { ok: 1 }
  })
  reg('agent.setThreadMode', () => null)
  reg('agent.setThreadModel', () => null)
  reg('agent.stop', () => null)
  reg('agent.retry', () => ({ id: 'dddddddddddd', state: 'running' }))
  reg('agent.autoRetry', (a) => ({ id: a.id, limit: { auto: a.on } }))
  reg('ai.pending', () => [])
  reg('ai.answer', () => null)
  reg('note.delete', () => null)
  reg('agent.attach', (a) => ({ id: 'att-' + String(Buffer.from(String(a.data), 'base64').length), name: a.name, size: 1, image: false }))
  reg('chat.stageFile', (a) => ({ id: 'f'.repeat(64), name: a.name, size: Buffer.from(String(a.data), 'base64').length, type: a.type ?? '', image: false }))
  reg('ws.list', () => [{ id: 'w1', name: '팀', phase: 'active', aiAccess: true }, { id: 'w2', name: '옛 팀', phase: 'locked', aiAccess: true }, { id: 'w3', name: 'AI 꺼짐', phase: 'active' }].slice(0, aiOff ? 3 : 2))
  reg('chat.unread', () => [{ ws: 'w1', unread: 3, mentions: 1 }])
  reg('chat.openDm', () => ({ id: 'd9', kind: 'dm', name: '홍길동' }))
  reg('chat.react', () => null)
  // 플러그인: 기본 제공 db, 폰 화면이 있는 hello(노트 이벤트 권한), 폰 화면이 없는 desk, 꺼진 off
  const place = (title: string) => ({ title, entry: 'index.html' })
  reg('plugin.list', () => [
    { id: 'db', name: 'Databases', enabled: true, active: true, signature: 'builtin', places: {}, permissions: [], workspaces: [] },
    { id: 'hello', name: 'Hello', enabled: true, active: true, signature: 'none', places: { mobile: { ...place('인사'), icon: 'smile' } }, permissions: ['notes.read'], workspaces: ['w1'] },
    { id: 'desk', name: 'Desk', enabled: true, active: true, signature: 'none', places: { app: place('d') }, permissions: [], workspaces: [] },
    { id: 'off', name: 'Off', enabled: false, active: false, signature: 'none', places: { mobile: place('o') }, permissions: [], workspaces: [] },
    // 켜져 있어도 돌 수 없는 것(개발자 모드를 끈 뒤의 서명 없는 플러그인)은 보이지 않는다
    { id: 'unsigned', name: 'Unsigned', enabled: true, active: false, signature: 'unsigned', places: { mobile: place('u') }, permissions: [], workspaces: [] },
  ])
  reg('plugin.call', (a) => ({ echo: a }))
  reg('chat.channels', () => [
    { id: 'c1', kind: 'public', name: '일반', unread: 2, mentions: 0, lastAt: 1, canPost: true, ready: true, description: '', tabs: [{ id: 'x' }] },
    { id: 'c3', kind: 'private', name: '비밀', unread: 0, mentions: 0, lastAt: 5, canPost: true, description: '', left: !aiOff, aiHidden: true, members: [{ user: 'u1', name: '나' }] },
    { id: 'c2', kind: 'public', name: '나간 채널', unread: 0, mentions: 0, lastAt: 1, canPost: true, left: true, description: '' },
  ])
  reg('chat.messages', () => ({ messages: [{ id: 'm1', channel: 'c1', at: 1, text: '앞', link: 'l1', authorName: '가', deleted: false }, { id: 'm2', channel: 'c1', at: 2, text: '뒤', link: 'l2', authorName: '나', deleted: false }, { id: 'm3', channel: 'c1', at: 3, text: '', link: 'l3', authorName: '나', deleted: true }], more: false }))
  reg('chat.search', () => [{ id: 'm2', channel: 'c1', at: 9, text: '뒤', link: 'l2', authorName: '나' }, { id: 'm9', channel: 'c9', at: 9, text: '다른 채널', link: 'l9', authorName: '나' }, { id: 'm1', channel: 'c1', at: 1, text: '옛 글', link: 'l1', authorName: '나' }])
  reg('ws.members', () => [{ user: 'u1', name: '나', role: 'member', me: true, devices: 2 }, { user: 'u2', name: '홍길동', role: 'member', me: false, devices: 1 }])
  reg('chat.groups', () => [{ id: 'g1', name: '개발팀', mine: true, members: [{ user: 'u2', name: '홍길동' }] }])
  reg('wsnote.list', () => [{ id: 'wn', title: '배포 안내', edited: 1, channel: 'c1' }])
  reg('chat.forms', () => ({ forms: [{ id: 'f', name: '휴가 신청' }], canShare: true }))
  reg('chat.postForm', () => ({ id: 'm5' }))
  reg('chat.pressButton', () => ({ links: ['https://example.com/'], forms: [] }))
  reg('agent.schedules', () => [{ id: 's', name: '아침 요약' }])
  reg('agent.saveSchedule', (a) => a)
  reg('agent.removeSchedule', () => null)
  reg('agent.runSchedule', () => ({ id: 'r', thread: 't' }))
  reg('search.all', (a) => [{ provider: 'note', link: 'krillspace://note/n2', title: String(a.query), score: 1 }])
  reg('chat.post', (a) => ({ id: 'm1', text: a.text }))
  reg('chat.markRead', () => null)
  reg('calendar.events', (a) => ({ from: a.from, to: a.to, events: [], sources: [] }))
  reg('note.list', () => [
    { id: 'n1', title: '오래된 노트', folder: '', path: '오래된 노트.md', mtime: 1 },
    { id: 'n2', title: '회의', folder: '팀', path: '팀/회의.md', mtime: 9 },
  ])
  reg('note.search', () => [{ meta: { id: 'n2', title: '회의', folder: '팀', path: '팀/회의.md', mtime: 9 }, snippet: '…안건…' }])
  reg('chat.fileData', () => ({ type: 'image/png', data: 'A'.repeat(700_000) }))
  reg('artifact.list', () => [{ id: 'abcabcabcabc', title: '표' }])
  reg('artifact.read', (a) => ({ id: a.id, version: a.version ?? 2, content: '<p>x</p>' }))
  reg('link.resolve', (a) => {
    if (a.link !== 'krillspace://note/n2') throw new AppError('CORE-0009', { linkType: 'x' })
    return { title: '회의', exists: true }
  })
  reg('note.read', (a) => ({ meta: { id: a.id, title: '회의', folder: '팀', path: '팀/회의.md', mtime: 9 }, content: '[옛](../오래된 노트.md)' }))
  // 파일: 큰 것(60MB 흉내)은 크기만 크게 알린다
  const big = Buffer.alloc(MOBILE_FILE_PART + 5, 7)
  const fileRow = (id: string, name: string, kind: string, d = '~/문서') => ({ id, link: `krillspace://file/${id}`, name, dir: d, size: 10, mtime: 5, kind })
  reg('file.search', (a) =>
    String(a.query).includes('dm:30days')
      ? [fileRow('f1', '앱 그림.png', 'image', '~/Library/Application Support/x'), fileRow('f2', '보고서.docx', 'office')]
      : [fileRow('f2', '보고서.docx', 'office'), fileRow('f3', '보고서 폴더', 'folder')],
  )
  reg('file.searchText', () => ({ results: [{ id: 'f2', link: '', name: '보고서.docx', dir: '~/문서', snippet: '겹침' }, { id: 'f4', link: '', name: '계약.hwp', dir: '~/문서', snippet: '…보고서…' }], indexing: true, on: true, files: 2 }))
  reg('file.info', (a) => (a.id === 'f1' ? fileRow('f1', '아이콘.png', 'image') : a.id === 'f4' ? fileRow('f4', '계약.hwp', 'hwp') : fileRow(String(a.id), '보고서.docx', 'office')))
  reg('file.text', (a) => ({ text: '본문', offset: a.offset, total: 2, truncated: false }))
  reg('file.bytes', (a) => {
    if (a.id === 'f9') return { data: '', total: 200 * 1024 * 1024, mtime: 1 }
    const at = Number(a.offset)
    return { data: big.subarray(at, at + Number(a.limit)).toString('base64'), total: big.length, mtime: 1 }
  })
  reg('agent.attachFile', (a) => ({ id: 'cccccccccccc', name: '보고서.docx', size: 10, image: false, file: a.file }))
  const viewerDir = join(dir, 'viewer')
  mkdirSync(join(viewerDir, 'assets'), { recursive: true })
  mkdirSync(join(viewerDir, 'pdfjs', 'cmaps'), { recursive: true })
  writeFileSync(join(viewerDir, 'index.html'), '<!doctype html><p>viewer</p>')
  writeFileSync(join(viewerDir, 'extract.html'), 'x')
  writeFileSync(join(viewerDir, 'artifact.html'), '<!doctype html><p>artifact</p>')
  writeFileSync(join(viewerDir, 'assets', 'w.mjs'), 'export {}')
  writeFileSync(join(viewerDir, 'assets', 'h.wasm'), 'x')
  writeFileSync(join(viewerDir, 'pdfjs', 'cmaps', 'H.bcmap'), 'x')
  const staticDir = join(dir, 'mobile')
  mkdirSync(join(staticDir, 'assets'), { recursive: true })
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html><p>mobile</p>')
  writeFileSync(join(staticDir, 'assets', 'app.js'), 'console.log(1)')
  const file = new JsonFile<MobileFile>(join(dir, 'mobile.json'), () => ({ v: 1 }), logger.module('mobile'))
  const pluginFile = (id: string, rel: string) => {
    if (id !== 'hello' || rel !== 'index.html') throw new AppError('PLUGIN-0012', { plugin: id })
    return { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'" }, body: '<p>hello</p>' }
  }
  const gw = new MobileGateway({ file, secrets, log: logger.module('mobile'), commands, bus, staticDir, viewerDir, pluginFile, address: () => '127.0.0.1', pcName: () => 'my-pc', lang: () => 'ko' })
  open.push(gw)
  const logText = () => readdirSync(logs).map((f) => readFileSync(join(logs, f), 'utf8')).join('')
  return { gw, bus, calls, dir, file, logText, setRunning: (r?: AgentRun) => (running = r), steerFails: (why?: string) => (steerFail = why), addAiOff: () => (aiOff = true) }
}

/** 폰 웹 앱처럼 잇는다 */
async function connect(base: string, auth: { ticket: string; secret: string } | { device: string; credential: string }, o: { origin?: string; label?: string; badKey?: boolean } = {}) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { Origin: o.origin ?? new URL(base).origin } })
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
  // 프레임은 조각으로 오가고(중계 서버의 메시지 크기 한도), 받는 쪽이 모아 연다
  const joiner = new Joiner(MOBILE_MAX_DOWN)
  ws.on('message', (d, binary) => {
    if (!binary) return
    const f = joiner.push(new Uint8Array(d as Buffer))
    if (f) frames.push(channel!.open(f, MOBILE_MAX_DOWN))
  })
  const put = (v: unknown) => pieces(channel!.seal(v)).forEach((p) => ws.send(p))
  ws.send(JSON.stringify({ t: 'auth', nonce: toHex(nonce), ...('ticket' in auth ? { ticket: auth.ticket } : { device: auth.device }) }))
  put({ proof: MOBILE_PROTO, label: o.label ?? 'iPhone Safari' })
  let next = 1
  const call = async (c: MobileCall) => {
    const id = next++
    put({ id, call: c })
    return waitFor(() => frames.find((f) => (f as { id?: number }).id === id) as { ok: boolean; value?: unknown; error?: { code: string } } | undefined)
  }
  return { ws, frames, closed, call, welcome: () => waitFor(() => frames.find((f) => (f as MobileWelcome).ok && (f as MobileWelcome).device) as MobileWelcome | undefined) }
}

describe('파일 탭', () => {
  const join1 = async () => {
    const t = setup()
    const st = await t.gw.pair('op1')
    const base = st.pairing!.url.split('/#')[0]
    const a = await connect(base, parsePairing(new URL(st.pairing!.url).hash)!)
    await a.welcome()
    return { t, a, base }
  }

  it('이름과 내용으로 찾고(겹친 것·폴더는 뺀다), 글이 없으면 최근에 고친 문서와 사진', async () => {
    const { a, t } = await join1()
    expect((await a.call({ m: 'files', query: ' 보고서 ' })).value).toEqual({
      names: [{ id: 'f2', name: '보고서.docx', dir: '~/문서', kind: 'office', size: 10, mtime: 5 }],
      texts: [{ id: 'f4', name: '계약.hwp', dir: '~/문서', kind: 'hwp', snippet: '…보고서…' }],
      indexing: true,
    } satisfies MobileFiles)
    // 앱들이 스스로 만드는 폴더의 것은 최근 목록에 없다
    expect((await a.call({ m: 'files' })).value).toMatchObject({ names: [{ id: 'f2' }], texts: [] })
    expect(t.calls.filter((c) => c.id.startsWith('file.')).every((c) => c.source === 'mobile')).toBe(true)
  })

  it('문서는 뷰어로 그릴 종류를 알려 주고(한글은 글로), 내용은 조각으로 준다. 100MB를 넘으면 MOBILE-0012', async () => {
    const { a } = await join1()
    expect((await a.call({ m: 'file', id: 'f2' })).value).toMatchObject({ name: '보고서.docx', doc: 'docx', type: expect.stringContaining('wordprocessingml') })
    expect((await a.call({ m: 'file', id: 'f4' })).value).not.toHaveProperty('doc')
    // AI가 보여 준 작은 그림은 줄이지 않고 원본 그대로 온다
    expect((await a.call({ m: 'fileThumb', id: 'f1', big: true })).value).toMatch(/^data:image\/png;base64,BwcH/)
    expect((await a.call({ m: 'fileText', id: 'f4', offset: 0 })).value).toMatchObject({ text: '본문' })
    const one = (await a.call({ m: 'filePart', id: 'f2', offset: 0 })).value as { data: string; total: number }
    const two = (await a.call({ m: 'filePart', id: 'f2', offset: MOBILE_FILE_PART })).value as { data: string }
    expect(Buffer.from(one.data, 'base64').length + Buffer.from(two.data, 'base64').length).toBe(one.total)
    expect((await a.call({ m: 'filePart', id: 'f9', offset: 0 })).error?.code).toBe('MOBILE-0012')
  })

  it('AI에게 맡기면 PC에서 바로 첨부가 된다', async () => {
    const { a, t } = await join1()
    expect((await a.call({ m: 'fileToAi', id: 'f2' })).value).toMatchObject({ id: 'cccccccccccc' })
    expect(t.calls.at(-1)).toEqual({ id: 'agent.attachFile', args: { file: 'f2' }, source: 'mobile' })
  })

  it('아티팩트는 목록과 내용만 읽고(고치거나 지우지 못함), 바뀌면 폰에 알린다', async () => {
    const { a, t } = await join1()
    expect((await a.call({ m: 'artifacts', project: 'default' })).value).toEqual([{ id: 'abcabcabcabc', title: '표' }])
    expect(t.calls.at(-1)).toEqual({ id: 'artifact.list', args: { project: 'default' }, source: 'mobile' })
    expect((await a.call({ m: 'artifact', id: 'abcabcabcabc', version: 1 })).value).toMatchObject({ version: 1 })
    t.bus.emit({ name: 'artifact.changed', id: 'abcabcabcabc', project: 'default' })
    expect(await waitFor(() => a.frames.find((f) => (f as { ev?: string }).ev === 'artifact.changed'))).toMatchObject({ data: { id: 'abcabcabcabc' } })
  })

  it('문서 뷰어는 정해진 파일만, 웹 앱 안의 프레임에서만 뜨게 준다', async () => {
    const { base } = await join1()
    const page = await fetch(`${base}/viewer/index.html`)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")
    expect(page.headers.get('access-control-allow-origin')).toBe('*')
    expect((await fetch(`${base}/viewer/assets/w.mjs`)).headers.get('content-type')).toContain('javascript')
    expect((await fetch(`${base}/viewer/pdfjs/cmaps/H.bcmap`)).status).toBe(200)
    // 아티팩트 칸은 자기 안의 스크립트를 돌리지만 출처가 없고 바깥에 닿지 못한다
    const art = (await fetch(`${base}/viewer/artifact.html`)).headers.get('content-security-policy')!
    expect(art).toContain("script-src 'self' 'unsafe-inline'")
    expect(art).toContain('sandbox allow-scripts')
    expect(art).toContain("frame-ancestors 'self'")
    expect(art).not.toMatch(/connect-src|allow-same-origin/)
    for (const p of ['extract.html', 'assets/h.wasm', 'pdfjs/x', '%2e%2e/mobile.json', 'assets/../../mobile.json']) expect((await fetch(`${base}/viewer/${p}`)).status).toBe(404)
    // 웹 앱 쪽 자신은 프레임에 넣지 못한다
    expect((await fetch(`${base}/`)).headers.get('x-frame-options')).toBe('DENY')
  })
})

describe('연결 코드', () => {
  it('QR 대신 코드로도 같은 연결 표에 붙고, 코드는 사람이 친 모양을 받아 준다', async () => {
    expect(pairCode(new Uint8Array(10).fill(0))).toBe('2222222222')
    expect(normalizeCode('abcde-23456')).toBe('ABCDE23456')
    expect(normalizeCode(' ABCDE 23456 ')).toBe('ABCDE23456')
    // 헷갈리는 글자(0·1·I·O)와 길이가 틀린 것은 받지 않는다
    expect(normalizeCode('ABCDE-2345O')).toBeUndefined()
    expect(normalizeCode('ABCDE-2345')).toBeUndefined()
    const t = setup()
    const st = await t.gw.pair('op')
    expect(st.pairing!.code).toMatch(/^[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}$/)
    const base = st.pairing!.url.split('/#')[0]
    // 코드에서 만든 연결 표와 비밀이 QR 주소의 것과 같다
    expect(pairingFromCode(normalizeCode(st.pairing!.code)!)).toEqual(parsePairing(new URL(st.pairing!.url).hash))
    // 틀린 코드는 거절
    const wrong = await connect(base, pairingFromCode('ABCDE23456'))
    expect(await wrong.closed).toBe(1008)
    const a = await connect(base, pairingFromCode(normalizeCode(st.pairing!.code.toLowerCase())!))
    expect((await a.welcome()).credential).toMatch(/^[0-9a-f]{64}$/)
    expect(t.gw.status().pairing).toBeUndefined()
    a.ws.close()
  })
})

describe('폰에서 채팅·일정·노트·파일', () => {
  it('채팅·일정·노트는 필요한 것만 추려 주고, 파일은 조각으로 받아 맡긴다', async () => {
    const t = setup()
    const st = await t.gw.pair('op')
    const a = await connect(st.pairing!.url.split('/#')[0], parsePairing(new URL(st.pairing!.url).hash)!)
    await a.welcome()
    expect((await a.call({ m: 'workspaces' })).value).toEqual([
      { id: 'w1', name: '팀', active: true, unread: 3, mentions: 1 },
      { id: 'w2', name: '옛 팀', active: false, unread: 0, mentions: 0 },
    ])
    // 나간 채널은 빼고, 탭 같은 것은 넘기지 않는다
    const chs = (await a.call({ m: 'channels', ws: 'w1' })).value as Record<string, unknown>[]
    expect(chs.map((c) => c.id)).toEqual(['c1'])
    expect(chs[0].tabs).toBeUndefined()
    await a.call({ m: 'messages', ws: 'w1', channel: 'c1' })
    expect(t.calls.at(-1)).toMatchObject({ id: 'chat.messages', source: 'mobile', args: { ws: 'w1', channel: 'c1', limit: 40 } })
    expect((await a.call({ m: 'post', ws: 'w1', channel: 'c1', text: '  ' })).error?.code).toBe('CORE-0002')
    await a.call({ m: 'events', from: '2026-12-18T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' })
    expect(t.calls.at(-1)).toMatchObject({ id: 'calendar.events', args: { from: '2026-12-18T00:00:00.000Z' } })
    // 노트: 최근 고친 순, 찾으면 찾은 것, 본문의 상대 경로 링크는 노트 ID로
    expect(((await a.call({ m: 'notes' })).value as { id: string }[]).map((n) => n.id)).toEqual(['n2', 'n1'])
    expect((await a.call({ m: 'notes', query: '안건' })).value).toEqual([{ id: 'n2', title: '회의', folder: '팀', mtime: 9, snippet: '…안건…' }])
    expect((await a.call({ m: 'note', id: 'n2' })).value).toMatchObject({ title: '회의', path: '팀/회의.md', content: '[옛](../오래된 노트.md)', cut: false })
    expect((await a.call({ m: 'noteLink', from: '팀/회의.md', href: '../오래된%20노트.md' })).value).toEqual({ id: 'n1' })
    expect((await a.call({ m: 'noteLink', from: '팀/회의.md', href: 'https://example.com/x.md' })).value).toBeNull()
    // 앱 링크의 이름: 모르는 것은 빈 글, 글이 아닌 것은 버린다
    expect((await a.call({ m: 'linkTitles', links: ['krillspace://note/n2', 'krillspace://x/1', 3 as never] })).value).toEqual(['회의', ''])
    expect((await a.call({ m: 'linkTitles', links: 'krillspace://note/n2' as never })).value).toEqual([])

    // 파일: 조각을 차례로 보내고 맡기면 첨부 ID가 온다(합친 크기 그대로)
    const part = Buffer.alloc(700 * 1024, 7).toString('base64')
    expect((await a.call({ m: 'upload', up: 'a1a1a1a1a1a1a1a1', part: 0, data: part })).value).toEqual({ bytes: 700 * 1024 })
    await a.call({ m: 'upload', up: 'a1a1a1a1a1a1a1a1', part: 1, data: Buffer.from('끝').toString('base64') })
    const staged = await a.call({ m: 'stage', up: 'a1a1a1a1a1a1a1a1', name: '사진.jpg', type: 'image/jpeg', to: 'agent' })
    expect(staged.value).toMatchObject({ id: `att-${700 * 1024 + 3}` })
    // 한 번 맡긴 것은 다시 쓰지 못한다
    expect((await a.call({ m: 'stage', up: 'a1a1a1a1a1a1a1a1', name: 'x', to: 'agent' })).error?.code).toBe('MOBILE-0008')
    // 채팅으로 맡기고, 그 ID로 글을 올린다
    await a.call({ m: 'upload', up: 'b2b2b2b2b2b2b2b2', part: 0, data: Buffer.from('pdf').toString('base64') })
    const f = (await a.call({ m: 'stage', up: 'b2b2b2b2b2b2b2b2', name: '견적.pdf', to: 'chat', ws: 'w1' })).value as { id: string }
    expect(t.calls.at(-1)).toMatchObject({ id: 'chat.stageFile', args: { ws: 'w1', name: '견적.pdf' } })
    await a.call({ m: 'post', ws: 'w1', channel: 'c1', text: '', files: [f.id] })
    expect(t.calls.at(-1)).toMatchObject({ id: 'chat.post', args: { ws: 'w1', channel: 'c1', text: '', files: [f.id] } })
    // 차례가 틀리거나, 너무 크거나, 이름이 이상하면 받지 않는다
    expect((await a.call({ m: 'upload', up: 'c3c3c3c3c3c3c3c3', part: 1, data: 'AA==' })).error?.code).toBe('MOBILE-0008')
    expect((await a.call({ m: 'upload', up: 'nothex', part: 0, data: 'AA==' })).error?.code).toBe('MOBILE-0008')
    const big = Buffer.alloc(768 * 1024, 1).toString('base64')
    const results: (string | undefined)[] = []
    for (let i = 0; i < 14; i++) results.push((await a.call({ m: 'upload', up: 'd4d4d4d4d4d4d4d4', part: i, data: big })).error?.code)
    // 10MB까지는 받고(13조각), 넘으면 거절하고 받던 것도 버린다
    expect(results.slice(0, 13).every((c) => c === undefined)).toBe(true)
    expect(results[13]).toBe('MOBILE-0008')
    expect(t.logText()).toContain('"reason":"size"')
    // 붙인 파일과 함께 새 차례로 맡기고, 일하는 중이면 파일은 붙이지 못한다
    await a.call({ m: 'send', project: 'default', thread: 'new', text: '봐 줘', attach: ['att-1'] })
    expect(t.calls.at(-1)).toMatchObject({ id: 'agent.run', args: { attach: ['att-1'] } })
    t.setRunning({ id: 'cccccccccccc', state: 'running' } as AgentRun)
    expect((await a.call({ m: 'send', project: 'default', thread: 'aaaaaaaaaaaa', text: '이것도', attach: ['att-1'] })).error?.code).toBe('AGENT-0036')
    // 채팅·일정·노트가 바뀌면 폰에 알린다
    t.bus.emit({ name: 'chat.changed', ws: 'w1', channel: 'c1' })
    t.bus.emit({ name: 'calendar.changed' })
    t.bus.emit({ name: 'note.deleted', id: 'n1' })
    // 설정에서 밝기를 바꾸면 폰도 따른다
    t.bus.emit({ name: 'theme.changed', theme: 'light' })
    await waitFor(() => a.frames.find((x) => (x as { ev?: string }).ev === 'note.changed'))
    await waitFor(() => a.frames.find((x) => (x as { ev?: string }).ev === 'theme'))
    expect(a.frames.find((x) => (x as { ev?: string }).ev === 'theme')).toMatchObject({ data: { theme: 'light' } })
    expect(a.frames.filter((x) => (x as { ev?: string }).ev).map((x) => (x as { ev: string }).ev)).toEqual(expect.arrayContaining(['chat.changed', 'calendar.changed', 'note.changed']))
    a.ws.close()
  })
})

describe('폰의 태그·양식·예약', () => {
  it('@·# 후보와 양식을 주고, 채운 양식과 응답을 명령으로 넘긴다', async () => {
    const t = setup()
    const st = await t.gw.pair('op')
    const a = await connect(st.pairing!.url.split('/#')[0], parsePairing(new URL(st.pairing!.url).hash)!)
    await a.welcome()
    expect((await a.call({ m: 'tags', ws: 'w1' })).value).toEqual({
      members: [{ user: 'u1', name: '나', me: true, role: 'member' }, { user: 'u2', name: '홍길동', me: false, role: 'member' }],
      groups: [{ id: 'g1', name: '개발팀', mine: true, members: [{ user: 'u2', name: '홍길동' }] }],
      notes: [{ title: '배포 안내' }],
    })
    // 비공개 채널에서는 그 채널에 든 사람만 고른다
    expect((await a.call({ m: 'channelPeople', ws: 'w1', channel: 'c1' })).value).toHaveLength(2)
    expect((await a.call({ m: 'channelPeople', ws: 'w1', channel: 'c3' })).value).toEqual([{ user: 'u1', name: '나', me: true }])
    expect((await a.call({ m: 'forms', ws: 'w1', channel: 'c1' })).value).toEqual([{ id: 'f', name: '휴가 신청' }])
    await a.call({ m: 'postForm', ws: 'w1', channel: 'c1', form: 'f', values: { a: '내일', b: true }, thread: 'm1' })
    expect(t.calls.at(-1)).toEqual({ id: 'chat.postForm', source: 'mobile', args: { ws: 'w1', channel: 'c1', form: 'f', values: { a: '내일', b: true }, thread: 'm1' } })
    expect((await a.call({ m: 'pressButton', ws: 'w1', message: 'm5', button: 'ok' })).value).toEqual({ links: ['https://example.com/'], forms: [] })
    // DM을 열면 채널 ID만 돌려준다. 사람이 없거나 9명이면 받지 않는다
    expect((await a.call({ m: 'openDm', ws: 'w1', users: ['u2'] })).value).toEqual({ id: 'd9' })
    expect(t.calls.at(-1)).toEqual({ id: 'chat.openDm', source: 'mobile', args: { ws: 'w1', users: ['u2'] } })
    expect((await a.call({ m: 'openDm', ws: 'w1', users: [] })).error?.code).toBe('CORE-0002')
    expect((await a.call({ m: 'openDm', ws: 'w1', users: Array.from({ length: 9 }, (_, i) => `u${i}`) })).error?.code).toBe('CORE-0002')
    // 이모지 반응은 달고 뗀다
    await a.call({ m: 'react', ws: 'w1', message: 'm1', emoji: '👍', on: false })
    expect(t.calls.at(-1)).toEqual({ id: 'chat.react', source: 'mobile', args: { ws: 'w1', message: 'm1', emoji: '👍', on: false } })
    expect((await a.call({ m: 'react', ws: 'w1', message: 'm1', emoji: '', on: true })).error?.code).toBe('CORE-0002')
    // 양식을 만들고 고치는 것은 폰에서 부를 수 없다
    expect((await a.call({ m: 'saveForm', ws: 'w1', channel: 'c1' } as never)).error?.code).toBe('MOBILE-0007')
    a.ws.close()
  })

  it('플러그인 탭: 기본 제공 db와 폰 화면이 있는 켜진 플러그인만, 명령은 PC의 plugin.call로, 이벤트는 권한과 열어 준 워크스페이스 안의 것만', async () => {
    const t = setup()
    const st = await t.gw.pair('op')
    const base = st.pairing!.url.split('/#')[0]
    const a = await connect(base, parsePairing(new URL(st.pairing!.url).hash)!)
    await a.welcome()
    expect((await a.call({ m: 'plugins' })).value).toEqual([
      { id: 'db', name: 'Databases', builtin: true },
      { id: 'hello', name: 'Hello', title: '인사', icon: 'smile', entry: 'index.html', permissions: ['notes.read'], workspaces: ['w1'] },
    ])
    expect((await a.call({ m: 'pluginCall', plugin: 'hello', command: 'note.list', args: { q: 1 } })).value).toEqual({ echo: { plugin: 'hello', command: 'note.list', args: { q: 1 } } })
    expect(t.calls.at(-1)).toMatchObject({ id: 'plugin.call', source: 'mobile' })
    expect((await a.call({ m: 'pluginCall', plugin: '', command: 'x' })).error?.code).toBe('CORE-0002')
    // 권한이 없는 이벤트는 받지 않는다. 폰 화면이 없거나 꺼진 플러그인은 PLUGIN-0053
    expect((await a.call({ m: 'pluginSubscribe', plugin: 'hello', events: ['note.created', 'chat.message', 7] as never })).value).toEqual({ events: ['note.created'] })
    expect((await a.call({ m: 'pluginSubscribe', plugin: 'desk', events: [] })).error?.code).toBe('PLUGIN-0053')
    expect((await a.call({ m: 'pluginSubscribe', plugin: 'off', events: [] })).error?.code).toBe('PLUGIN-0053')
    expect((await a.call({ m: 'pluginSubscribe', plugin: 'unsigned', events: [] })).error?.code).toBe('PLUGIN-0053')
    t.bus.emit({ name: 'note.created', meta: { id: 'n1' } } as never)
    const ev = await waitFor(() => a.frames.find((f) => (f as { ev?: string }).ev === 'plugin.event') as { data: { plugin: string; event: { name: string } } } | undefined)
    expect(ev.data).toMatchObject({ plugin: 'hello', event: { name: 'note.created', meta: { id: 'n1' } } })
    // 화면 파일은 웹 앱과 같은 길로 받는다. 없는 것·폴더 밖은 404
    const r = await fetch(`${base}/plugin/hello/index.html`)
    expect(r.status).toBe(200)
    expect(await r.text()).toBe('<p>hello</p>')
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")
    for (const p of ['hello/none.html', 'desk/index.html', 'hello/../mobile.json', 'hello/a//b.html', 'Hello/index.html']) expect((await fetch(`${base}/plugin/${p}`)).status).toBe(404)
    a.ws.close()
  })

  it('예약을 보고 걸고 지우고 돌리며, 바뀌면 폰에 알린다. 붙일 자료는 AI가 읽을 수 있는 것만', async () => {
    const t = setup()
    t.addAiOff()
    const st = await t.gw.pair('op')
    const a = await connect(st.pairing!.url.split('/#')[0], parsePairing(new URL(st.pairing!.url).hash)!)
    await a.welcome()
    expect((await a.call({ m: 'schedules' })).value).toEqual([{ id: 's', name: '아침 요약' }])
    const input = { name: '아침', project: 'default', prompt: '요약해 줘', when: { kind: 'time' as const, at: '09:00', days: [] }, enabled: true }
    await a.call({ m: 'scheduleSave', input })
    expect(t.calls.at(-1)).toEqual({ id: 'agent.saveSchedule', source: 'mobile', args: input })
    await a.call({ m: 'scheduleRemove', id: 's' })
    expect(t.calls.at(-1)).toMatchObject({ id: 'agent.removeSchedule', args: { id: 's' } })
    expect((await a.call({ m: 'scheduleRun', id: 's' })).value).toEqual({ id: 'r', thread: 't' })
    t.bus.emit({ name: 'agent.schedules' })
    await waitFor(() => a.frames.find((x) => (x as { ev?: string }).ev === 'agent.schedules'))
    // 잠긴 워크스페이스, AI 접근이 꺼진 워크스페이스, AI에게 숨긴 채널은 없다. 나는 사람 목록에서 뺀다
    const places = (await a.call({ m: 'aiPlaces' })).value as MobileAiPlace[]
    expect(places.map((p) => p.id)).toEqual(['w1'])
    expect(places[0].channels.map((c) => c.id)).toEqual(['c1'])
    expect(places[0].members).toEqual([{ user: 'u2', name: '홍길동' }])
    expect((await a.call({ m: 'refSearch', query: ' 회의 ' })).value).toMatchObject([{ title: '회의' }])
    expect((await a.call({ m: 'refSearch', query: ' ' })).value).toEqual([])
    // 메시지: 새것부터, 지운 글은 빼고. 찾으면 그 채널의 그 기간 것만
    const since = new Date(5).toISOString()
    expect(((await a.call({ m: 'refMessages', ws: 'w1', channel: 'c1', since })).value as { id: string }[]).map((m) => m.id)).toEqual(['m2', 'm1'])
    expect(((await a.call({ m: 'refMessages', ws: 'w1', channel: 'c1', since, query: '뒤' })).value as { id: string }[]).map((m) => m.id)).toEqual(['m2'])
    expect((await a.call({ m: 'refMessages', ws: 'w1', channel: 'c1', since: '어제' })).error?.code).toBe('CORE-0002')
    a.ws.close()
  })
})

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
    // 밝기를 주지 않은 PC는 system(폰 설정을 따름)
    expect(w).toMatchObject({ ok: true, pc: 'my-pc', lang: 'ko', theme: 'system' })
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
    expect(run.args).not.toHaveProperty('agent')
    // 새 대화를 맡을 AI는 새 대화에서만 넘긴다
    await a.call({ m: 'send', project: 'default', thread: 'new', text: '코덱스로', agent: 'codex' })
    expect(t.calls.at(-1)).toMatchObject({ id: 'agent.run', args: { thread: 'new', agent: 'codex' } })
    await a.call({ m: 'send', project: 'default', thread: 'aaaaaaaaaaaa', text: '이어서', agent: 'codex' })
    expect(t.calls.at(-1)!.args).not.toHaveProperty('agent')
    // 대화의 모드: 새 대화의 것은 첫 말과 함께, 있는 대화의 것은 따로 바꾼다
    await a.call({ m: 'send', project: 'default', thread: 'new', text: '계획부터', mode: 'plan' })
    expect(t.calls.at(-1)).toMatchObject({ id: 'agent.run', args: { thread: 'new', mode: 'plan' } })
    await a.call({ m: 'send', project: 'default', thread: 'aaaaaaaaaaaa', text: '이어서', mode: 'bypass' })
    expect(t.calls.at(-1)!.args).not.toHaveProperty('mode')
    await a.call({ m: 'setMode', project: 'default', thread: 'aaaaaaaaaaaa', mode: 'default' })
    expect(t.calls.at(-1)).toMatchObject({ id: 'agent.setThreadMode', source: 'mobile', args: { project: 'default', id: 'aaaaaaaaaaaa', mode: 'default' } })
    await a.call({ m: 'setModel', project: 'default', thread: 'aaaaaaaaaaaa', model: 'sonnet' })
    expect(t.calls.at(-1)).toMatchObject({ id: 'agent.setThreadModel', args: { project: 'default', id: 'aaaaaaaaaaaa', model: 'sonnet' } })
    // 도는 차례가 있으면 끼어든다
    t.setRunning({ id: 'cccccccccccc', state: 'running' } as AgentRun)
    await a.call({ m: 'send', project: 'default', thread: 'aaaaaaaaaaaa', text: '표로' })
    expect(t.calls.at(-1)).toMatchObject({ id: 'agent.steer', args: { id: 'cccccccccccc', text: '표로' } })
    // 보내는 사이에 답이 끝났으면(ended) 같은 말을 새 말로 보낸다. 다른 까닭은 그대로 알린다
    t.steerFails('ended')
    expect((await a.call({ m: 'send', project: 'default', thread: 'aaaaaaaaaaaa', text: '늦은 말' })).ok).toBe(true)
    expect(t.calls.at(-1)).toMatchObject({ id: 'agent.run', args: { thread: 'aaaaaaaaaaaa', ask: '늦은 말' } })
    t.steerFails('many')
    expect((await a.call({ m: 'send', project: 'default', thread: 'aaaaaaaaaaaa', text: '많음' })).error?.code).toBe('AGENT-0036')
    t.steerFails(undefined)
    // 사용 한도에 닿은 차례: 다시 보내기, 자동으로 이어 하기(PC 카드와 같은 명령)
    expect((await a.call({ m: 'retry', id: 'cccccccccccc' })).ok).toBe(true)
    expect(t.calls.at(-1)).toMatchObject({ id: 'agent.retry', source: 'mobile', args: { id: 'cccccccccccc' } })
    await a.call({ m: 'autoRetry', id: 'cccccccccccc', on: true })
    expect(t.calls.at(-1)).toMatchObject({ id: 'agent.autoRetry', args: { id: 'cccccccccccc', on: true } })
    await a.call({ m: 'autoRetry', id: 'cccccccccccc', on: 'yes' } as unknown as MobileCall)
    expect(t.calls.at(-1)!.args).toEqual({ id: 'cccccccccccc', on: false })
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

  it('폰에서 연결을 끊으면 답을 준 뒤 그 폰만 목록에서 지우고, 그 키로는 다시 붙지 못한다', async () => {
    const t = setup()
    const join = async (label: string) => {
      const st = await t.gw.pair('op')
      const base = st.pairing!.url.split('/#')[0]
      const c = await connect(base, parsePairing(new URL(st.pairing!.url).hash)!, { label })
      return { base, c, w: await c.welcome() }
    }
    const a = await join('iPhone')
    const b = await join('Android')
    expect(await a.c.call({ m: 'leave' })).toMatchObject({ ok: true })
    expect(await a.c.closed).toBe(4001)
    expect(t.gw.status().devices).toEqual([expect.objectContaining({ id: b.w.device, online: true })])
    expect((await b.c.call({ m: 'projects' })).ok).toBe(true)
    const again = await connect(a.base, { device: a.w.device, credential: a.w.credential! })
    expect(MOBILE_REFUSED.concat(1008)).toContain(await again.closed)
    // 마지막 폰이 끊으면 듣지 않는다
    await b.c.call({ m: 'leave' })
    await waitFor(() => !t.gw.status().listening)
    expect(t.gw.status().devices).toEqual([])
    expect(t.logText()).toContain('mobile.device.removed')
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
    // 다른 연결 방법은 따로 세므로 아직 이을 수 있다
    t.gw.setRelay('http://127.0.0.1:9', 'relay-token-0123456789')
    expect((await t.gw.pair('op')).pairing!.url).toContain('http://127.0.0.1:9/r/')
    t.gw.setVia('tailscale')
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

describe('중계 서버를 거친 폰 연결', () => {
  const relays: { close(): Promise<void> }[] = []
  afterEach(async () => {
    for (const r of relays.splice(0)) await r.close()
  })
  const TOKEN = 'relay-token-0123456789'

  it('PC가 토큰으로 중계에 붙고, 폰은 중계 주소에서 웹 앱을 받아 QR로 잇고, 큰 프레임도 조각으로 오간다', async () => {
    const relay = await startRelay({ port: 0, host: '127.0.0.1', token: TOKEN })
    relays.push(relay)
    const origin = `http://127.0.0.1:${relay.port}`
    const t = setup()
    // https가 아니면(이 PC 안 제외) 받지 않는다. 토큰도 짧으면 안 된다
    expect(() => t.gw.setRelay('http://relay.example.com', TOKEN)).toThrow('MOBILE-0011')
    expect(() => t.gw.setRelay(origin, 'short')).toThrow('MOBILE-0011')
    let st = t.gw.setRelay(`${origin}/`, TOKEN)
    expect(st.relay).toEqual({ url: origin, state: 'idle' })
    // 토큰은 잠가 둔다
    expect(readFileSync(join(t.dir, 'mobile.json'), 'utf8')).not.toContain(TOKEN)
    st = await t.gw.pair('op')
    const base = st.pairing!.url.split('/#')[0]
    expect(base).toMatch(new RegExp(`^${origin}/r/[0-9a-f]{32}$`))
    await waitFor(() => t.gw.status().relay?.state === 'online' || undefined)
    // 웹 앱 파일은 PC가 중계를 거쳐 준다
    const page = await fetch(`${base}/`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('mobile')
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'")
    expect((await fetch(`${base}/assets/app.js`)).status).toBe(200)
    expect((await fetch(`${base}/../secret`)).status).toBe(404)
    const bare = await fetch(base, { redirect: 'manual' })
    expect(bare.status).toBe(301)
    // 다른 사이트에서 연 연결은 중계가 거절
    await expect(connect(base, parsePairing(new URL(st.pairing!.url).hash)!, { origin: 'http://evil.test' })).rejects.toThrow(/403/)
    const a = await connect(base, parsePairing(new URL(st.pairing!.url).hash)!)
    const w = await a.welcome()
    expect(w.credential).toMatch(/^[0-9a-f]{64}$/)
    expect(t.gw.status().devices[0].online).toBe(true)
    const r = await a.call({ m: 'projects' })
    expect(r.ok).toBe(true)
    // 192KB보다 큰 답(사진)도 조각으로 와서 모인다
    const img = await a.call({ m: 'chatImage', ws: 'w1', message: 'm1', index: 0 })
    expect((img.value as { data: string }).data.length).toBe(700_000)
    a.ws.close()
    await waitFor(() => (t.gw.status().devices[0].online ? undefined : true))
    // 저장한 기기 키로 다시 붙는다
    const b = await connect(base, { device: w.device, credential: w.credential! })
    expect((await b.welcome()).device).toBe(w.device)
    // 기기를 지우면 중계를 거친 연결도 끊긴다
    t.gw.removeDevice(w.device)
    expect(await b.closed).toBe(4001)
    // 지운 기기와 지난 연결 표는 중계를 거쳐도 폰이 거절로 알아듣는 번호로 닫힌다(끝없이 다시 붙지 않게)
    await t.gw.pair('op')
    await waitFor(() => t.gw.status().relay?.state === 'online' || undefined)
    const gone = await connect(base, { device: w.device, credential: w.credential! })
    expect(MOBILE_REFUSED).toContain(await gone.closed)
    t.gw.clearRelay()
    expect(t.gw.status().relay).toBeUndefined()
  })

  it('연결 방법은 고른 하나만 쓰고, 바꾸면 앞의 길을 닫고, 되돌리면 그 길로 이은 폰이 다시 붙는다', async () => {
    const relay = await startRelay({ port: 0, host: '127.0.0.1', token: TOKEN })
    relays.push(relay)
    const t = setup()
    expect(t.gw.status().via).toBe('tailscale')
    expect(() => t.gw.setVia('relay')).toThrow('MOBILE-0011') // 중계 서버를 넣기 전
    const st = await t.gw.pair('op')
    const direct = st.pairing!.url.split('/#')[0]
    const a = await connect(direct, parsePairing(new URL(st.pairing!.url).hash)!)
    const w = await a.welcome()
    expect(t.gw.status().devices[0]).toMatchObject({ online: true, via: 'tailscale' })
    // 중계 서버를 넣으면 그 길을 쓰고 Tailscale 쪽은 닫는다
    t.gw.setRelay(`http://127.0.0.1:${relay.port}`, TOKEN)
    await a.closed
    await waitFor(() => (t.gw.status().listening ? undefined : true))
    // 이 길로 이은 폰이 아직 없으니 중계에 붙지 않는다(폰은 방법마다 따로 센다)
    expect(t.gw.status()).toMatchObject({ via: 'relay', listening: false, relay: { state: 'idle' } })
    await expect(fetch(`${direct}/`)).rejects.toThrow()
    const st2 = await t.gw.pair('op')
    expect(st2.pairing!.url).toContain(`127.0.0.1:${relay.port}/r/`)
    const b = await connect(st2.pairing!.url.split('/#')[0], parsePairing(new URL(st2.pairing!.url).hash)!)
    await b.welcome()
    expect(t.gw.status().devices.map((d) => [d.via, d.online])).toEqual([['tailscale', false], ['relay', true]])
    // 되돌리면 중계를 떠나고, 같은 주소로 앞의 폰이 다시 붙는다. 중계 설정은 남는다
    expect(t.gw.setVia('tailscale').via).toBe('tailscale')
    await b.closed
    await waitFor(() => t.gw.status().listening || undefined)
    expect(t.gw.status().relay?.state).toBe('idle')
    const c = await connect(direct, { device: w.device, credential: w.credential! })
    expect((await c.welcome()).device).toBe(w.device)
    // 중계를 지우면 Tailscale
    t.gw.setVia('relay')
    expect(t.gw.clearRelay().via).toBe('tailscale')
  })

  it('토큰이 틀리면 다시 붙지 않고 알리고, PC가 없으면 폰에 꺼져 있다고 보인다', async () => {
    const relay = await startRelay({ port: 0, host: '127.0.0.1', token: TOKEN })
    relays.push(relay)
    const origin = `http://127.0.0.1:${relay.port}`
    const offline = await fetch(`${origin}/r/${'a'.repeat(32)}/`)
    expect(offline.status).toBe(503)
    expect(await offline.text()).toContain('Krillspace')
    const t = setup()
    // 닿지 않는 주소면 계속 다시 시도하며 알린다
    const dead = await startRelay({ port: 0, host: '127.0.0.1', token: TOKEN })
    await dead.close()
    t.gw.setRelay(`http://127.0.0.1:${dead.port}`, TOKEN)
    await t.gw.pair('op')
    await waitFor(() => t.gw.status().relay?.state === 'offline' || undefined)
    await waitFor(() => (t.logText().includes('MOBILE-0009') ? true : undefined))
    t.gw.setRelay(origin, 'wrong-token-0123456789')
    await waitFor(() => t.gw.status().relay?.state === 'denied' || undefined)
    await waitFor(() => (t.logText().includes('mobile.relay.denied') ? true : undefined))
    expect(t.logText()).toContain('MOBILE-0010')
    // 고치면 다시 붙는다
    t.gw.setRelay(origin, TOKEN)
    await waitFor(() => t.gw.status().relay?.state === 'online' || undefined)
    expect(t.logText()).not.toContain(TOKEN)
  })
})

describe('폰의 아이콘', () => {
  it('폰 화면이 쓰는 아이콘은 모두 그릴 줄 안다(없는 이름이면 빈 자리로 보인다)', () => {
    const src = join(__dirname, '../src/mobile')
    const files = readdirSync(src).filter((f) => f.endsWith('.tsx')).map((f) => readFileSync(join(src, f), 'utf8'))
    const ui = readFileSync(join(src, 'ui.tsx'), 'utf8')
    const known = new Set([...ui.slice(ui.indexOf('const PATHS'), ui.indexOf('\n}\n', ui.indexOf('const PATHS'))).matchAll(/^  (\w+): [<(]/gm)].map((m) => m[1]))
    const used = new Set(files.flatMap((x) => [...x.matchAll(/<Icon name="(\w+)"|\bicon: '(\w+)'/g)].map((m) => m[1] ?? m[2])))
    expect(known.size).toBeGreaterThan(15)
    expect([...used].filter((n) => !known.has(n))).toEqual([])
  })
})
