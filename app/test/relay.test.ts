// 폰 중계 서버의 Cloudflare판(src/relay/worker.ts): Cloudflare 실행 환경을 흉내 내어 길 나누기, 토큰, 출처, PC↔폰 나르기, 파일 요청을 본다.
// Node판은 mobile.test.ts에서 실제 gateway와 함께 본다
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { frame, Kind, unframe } from '../src/relay/core'
import { startRelay } from '../src/relay/node'
import worker, { Room, type Env } from '../src/relay/worker'

/** 서버 쪽 웹소켓(Durable Object가 받은 것). out은 폰·PC가 받는 것 */
class FakeSock {
  out: (string | Uint8Array)[] = []
  closedWith?: number
  tags: string[] = []
  private att: unknown
  send(d: string | ArrayBuffer | Uint8Array) {
    if (this.closedWith !== undefined) throw new Error('closed')
    this.out.push(typeof d === 'string' ? d : new Uint8Array(d as ArrayBuffer))
  }
  close(code?: number) {
    this.closedWith ??= code ?? 1000
  }
  serializeAttachment(v: unknown) {
    this.att = structuredClone(v)
  }
  deserializeAttachment() {
    return this.att
  }
}

class FakeState {
  socks: FakeSock[] = []
  auto: unknown
  acceptWebSocket(ws: FakeSock, tags: string[] = []) {
    ws.tags = tags
    this.socks.push(ws)
  }
  getWebSockets(tag?: string) {
    return this.socks.filter((s) => s.closedWith === undefined && (!tag || s.tags.includes(tag)))
  }
  setWebSocketAutoResponse(p: unknown) {
    this.auto = p
  }
}

const g = globalThis as Record<string, unknown>
const RealResponse = globalThis.Response
beforeAll(() => {
  g.WebSocketPair = class {
    0 = { client: true } as unknown
    1 = new FakeSock()
    constructor() {
      ;(this[0] as { server: FakeSock }).server = this[1]
    }
  }
  g.WebSocketRequestResponsePair = class {
    constructor(
      readonly request: string,
      readonly response: string,
    ) {}
  }
  // Node의 Response는 101을 만들지 못한다(Cloudflare에서는 웹소켓 응답)
  g.Response = new Proxy(RealResponse, {
    construct(target, args: [BodyInit | null, ResponseInit & { webSocket?: unknown }]) {
      if (args[1]?.status === 101) return { status: 101, webSocket: args[1].webSocket }
      return new target(...args)
    },
  })
})
afterAll(() => {
  g.Response = RealResponse
  delete g.WebSocketPair
  delete g.WebSocketRequestResponsePair
})

const TOKEN = 'relay-token-0123456789'
const ROOM = 'b'.repeat(32)
const ORIGIN = 'https://relay.test'

function setup(token = TOKEN) {
  const states = new Map<string, { state: FakeState; room: Room }>()
  const env: Env = {
    RELAY_TOKEN: token,
    ROOMS: {
      idFromName: (n: string) => n,
      get: (id: unknown) => {
        let r = states.get(id as string)
        if (!r) {
          const state = new FakeState()
          r = { state, room: new Room(state as never) }
          states.set(id as string, r)
        }
        return { fetch: (req: Request) => r!.room.fetch(req) }
      },
    },
  }
  const call = (path: string, headers: Record<string, string> = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, { headers }), env)
  const ws = async (path: string, headers: Record<string, string>) => {
    const res = (await call(path, { Upgrade: 'websocket', ...headers })) as unknown as { status: number; webSocket?: { server: FakeSock } }
    return { status: res.status, sock: res.webSocket?.server }
  }
  return { env, call, ws, room: () => states.get(ROOM)! }
}

const json = (d: string | Uint8Array | undefined) => JSON.parse(String(d)) as Record<string, unknown>
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('중계 서버(Cloudflare판)', () => {
  it('길·토큰·출처를 가린다', async () => {
    const t = setup()
    expect(await (await t.call('/')).text()).toBe('Krillspace relay')
    expect((await t.call('/nope')).status).toBe(404)
    expect((await t.call(`/r/short/`)).status).toBe(404)
    expect((await t.ws(`/pc/${ROOM}`, { Authorization: 'Bearer wrong-token-01234567' })).status).toBe(401)
    expect((await t.ws(`/pc/${ROOM}`, {})).status).toBe(401)
    expect((await t.call(`/pc/${ROOM}`, { Authorization: `Bearer ${TOKEN}` })).status).toBe(426)
    // 토큰을 넣지 않은 서버는 PC를 받지 않는다
    expect((await setup('').ws(`/pc/${ROOM}`, { Authorization: `Bearer ${TOKEN}` })).status).toBe(500)
    // /r/<방> → /r/<방>/
    const bare = await t.call(`/r/${ROOM}`)
    expect(bare.status).toBe(301)
    expect(bare.headers.get('Location')).toBe(`${ORIGIN}/r/${ROOM}/`)
    // PC가 없으면 꺼져 있다는 쪽
    const off = await t.call(`/r/${ROOM}/`)
    expect(off.status).toBe(503)
    const html = await off.text()
    expect(html).toContain('Krillspace')
    // 그 쪽의 연결 끊기: 물어본 뒤 이 폰에 둔 것만 지운다. 이은 적이 없으면 단추가 없다
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]
    const open = (stored: Record<string, string>, yes: boolean) => {
      const data = new Map(Object.entries(stored))
      const els: Record<string, { hidden: boolean; onclick?: () => void }> = { forget: { hidden: true }, off: { hidden: false }, done: { hidden: true } }
      const storage = { get length() { return data.size }, key: (i: number) => [...data.keys()][i], getItem: (k: string) => data.get(k) ?? null, removeItem: (k: string) => void data.delete(k) }
      new Function('document', 'localStorage', 'confirm', 'navigator', script)({ getElementById: (id: string) => els[id] }, storage, () => yes, {})
      return { data, els }
    }
    expect(open({}, true).els.forget.hidden).toBe(true)
    const saved = { 'krillspace-mobile-1': '{}', 'krillspace-mobile-tab': 'work', 'krillspace-mobile-lang': 'ko', other: '1' }
    const no = open(saved, false)
    expect(no.els.forget.hidden).toBe(false)
    no.els.forget.onclick!()
    expect(no.data.size).toBe(4)
    const yes = open(saved, true)
    yes.els.forget.onclick!()
    expect([...yes.data.keys()]).toEqual(['krillspace-mobile-lang', 'other']) // 화면의 언어는 남는다
    expect(yes.els).toMatchObject({ forget: { hidden: true }, off: { hidden: true }, done: { hidden: false } })
    // 다른 사이트에서 연 폰 연결은 거절
    expect((await t.ws(`/r/${ROOM}/ws`, { Origin: 'https://evil.test' })).status).toBe(403)
    expect((await t.ws(`/r/${ROOM}/ws`, {})).status).toBe(403)
  })

  it('PC와 폰 사이를 나르고, 웹 앱 파일을 PC에 물어 주고, 한쪽이 떠나면 알린다', async () => {
    const t = setup()
    const pc = await t.ws(`/pc/${ROOM}`, { Authorization: `Bearer ${TOKEN}` })
    expect(pc.status).toBe(101)
    // PC의 ping은 자동 응답(Durable Object를 깨우지 않는다)
    expect(t.room().state.auto).toMatchObject({ request: 'ping', response: 'pong' })
    const phone = await t.ws(`/r/${ROOM}/ws`, { Origin: ORIGIN })
    expect(phone.status).toBe(101)
    const open = json(pc.sock!.out.shift())
    expect(open).toMatchObject({ t: 'open' })
    const sid = open.s as number
    const room = t.room()
    // PC → 폰: 글과 바이트
    room.room.webSocketMessage(pc.sock!, frame(Kind.Text, sid, new TextEncoder().encode('{"t":"hello"}')).buffer)
    room.room.webSocketMessage(pc.sock!, frame(Kind.Binary, sid, new Uint8Array([1, 2, 3])).buffer)
    expect(phone.sock!.out).toEqual(['{"t":"hello"}', new Uint8Array([1, 2, 3])])
    // 폰 → PC: 번호를 붙여
    room.room.webSocketMessage(phone.sock!, 'auth')
    room.room.webSocketMessage(phone.sock!, new Uint8Array([9, 9]).buffer)
    const got = pc.sock!.out.splice(0).map((d) => unframe(d as Uint8Array)!)
    expect(got.map((f) => [f.kind, f.id, [...f.payload]])).toEqual([
      [Kind.Text, sid, [...new TextEncoder().encode('auth')]],
      [Kind.Binary, sid, [9, 9]],
    ])
    // 너무 큰 폰 메시지는 끊는다
    const phone2 = await t.ws(`/r/${ROOM}/ws`, { Origin: ORIGIN })
    const sid2 = json(pc.sock!.out.shift()).s as number
    room.room.webSocketMessage(phone2.sock!, new Uint8Array(300 * 1024).buffer)
    expect(phone2.sock!.closedWith).toBe(1009)
    room.room.webSocketClose(phone2.sock!, 1009)
    expect(json(pc.sock!.out.shift())).toEqual({ t: 'close', s: sid2 })
    // 웹 앱 파일: PC에 묻고 조각으로 받은 답을 준다
    const page = t.call(`/r/${ROOM}/assets/app.js`)
    await tick()
    const get = json(pc.sock!.out.shift())
    expect(get).toMatchObject({ t: 'get', path: '/assets/app.js', gz: false })
    room.room.webSocketMessage(pc.sock!, JSON.stringify({ t: 'res', id: get.id, status: 200, headers: { 'Content-Type': 'text/javascript', 'bad header': 'x' } }))
    room.room.webSocketMessage(pc.sock!, frame(Kind.Body, get.id as number, new TextEncoder().encode('console.')).buffer)
    room.room.webSocketMessage(pc.sock!, frame(Kind.BodyEnd, get.id as number, new TextEncoder().encode('log(1)')).buffer)
    const res = await page
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('text/javascript')
    expect(await res.text()).toBe('console.log(1)')
    // PC가 폰을 끊는다(4000번대만 그대로)
    room.room.webSocketMessage(pc.sock!, JSON.stringify({ t: 'close', s: sid, code: 4001 }))
    expect(phone.sock!.closedWith).toBe(4001)
    room.room.webSocketClose(phone.sock!, 4001)
    expect(json(pc.sock!.out.shift())).toEqual({ t: 'close', s: sid })
    // PC가 다시 붙으면 앞의 것은 내보내고, 앞의 것에 붙어 있던 폰은 끊어 다시 붙게 한다(새 PC는 그 폰을 모른다)
    const phone3 = await t.ws(`/r/${ROOM}/ws`, { Origin: ORIGIN })
    pc.sock!.out.shift()
    const pc2 = await t.ws(`/pc/${ROOM}`, { Authorization: `Bearer ${TOKEN}` })
    expect(pc.sock!.closedWith).toBe(4000)
    room.room.webSocketClose(pc.sock!, 4000)
    expect(phone3.sock!.closedWith).toBe(1012)
    // 새 PC에 붙은 폰은 앞의 것이 늦게 닫혀도 그대로다
    const phone4 = await t.ws(`/r/${ROOM}/ws`, { Origin: ORIGIN })
    room.room.webSocketClose(pc.sock!, 4000)
    expect(phone4.sock!.closedWith).toBeUndefined()
    // 마지막 PC가 떠나면 폰들도 끊는다
    room.room.webSocketClose(pc2.sock!, 1006)
    pc2.sock!.close(1000)
    expect(phone4.sock!.closedWith).toBe(1012)
  })
})

describe('중계 서버(Node판)', () => {
  it('PC가 새로 붙어 앞의 것을 밀어내면 앞의 것에 붙어 있던 폰을 끊는다', async () => {
    const relay = await startRelay({ port: 0, host: '127.0.0.1', token: TOKEN })
    const base = `ws://127.0.0.1:${relay.port}`
    const open = (ws: WebSocket) => new Promise((ok, no) => (ws.once('open', ok), ws.once('error', no)))
    const pc = () => new WebSocket(`${base}/pc/${ROOM}`, { headers: { Authorization: `Bearer ${TOKEN}` } })
    try {
      const a = pc()
      await open(a)
      const phone = new WebSocket(`${base}/r/${ROOM}/ws`, { origin: `http://127.0.0.1:${relay.port}` })
      const closed = new Promise((r) => phone.once('close', r))
      await open(phone)
      await open(pc())
      expect(await closed).toBe(1012)
    } finally {
      await relay.close()
    }
  })
})

describe('폰 웹 앱의 연결(client.ts)', () => {
  it('중계에 붙었는데 PC가 답하지 않으면 멈춰 있지 않고 다시 붙는다', async () => {
    vi.useFakeTimers()
    const made: { onclose?: unknown; closed?: boolean }[] = []
    class DeadSocket {
      closed = false
      onclose?: unknown
      constructor() {
        made.push(this)
      }
      send() {}
      // 죽은 길: 닫아도 close가 오지 않는다
      close() {
        this.closed = true
      }
    }
    const store = new Map<string, string>()
    vi.stubGlobal('WebSocket', DeadSocket)
    vi.stubGlobal('CloseEvent', class { code: number; constructor(_t: string, o: { code: number }) { this.code = o.code } })
    vi.stubGlobal('location', { hash: `#p=${'a'.repeat(16)}.${'b'.repeat(64)}`, href: 'https://relay.test/r/x/', pathname: '/r/x/', protocol: 'https:' })
    vi.stubGlobal('history', { replaceState: () => undefined })
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) })
    vi.stubGlobal('navigator', { language: 'ko', userAgent: '' })
    vi.stubGlobal('document', { addEventListener: () => undefined, visibilityState: 'visible' })
    vi.stubGlobal('window', { addEventListener: () => undefined })
    try {
      const { MobileClient } = await import('../src/mobile/client')
      const c = new MobileClient()
      c.connect()
      expect(c.state).toBe('connecting')
      const first = made.length
      vi.advanceTimersByTime(12_000)
      expect(made[first - 1].closed).toBe(true)
      expect(c.state).toBe('offline')
      vi.advanceTimersByTime(1_000)
      expect(c.state).toBe('connecting')
      expect(made.length).toBe(first + 1)
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})
