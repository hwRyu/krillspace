// 폰 중계 서버의 공통 부분(Cloudflare Worker판 worker.ts와 Node판 node.ts가 같이 쓴다).
// - 사용자가 자기 계정으로 띄우는 서버다(우리 서버는 없다). PC의 Krillspace가 토큰을 들고 /pc/<방>으로 붙어 있고,
//   폰은 https://<중계>/r/<방>/ 에서 웹 앱을 받고 /r/<방>/ws로 붙는다. 중계는 둘 사이를 잇기만 한다.
// - 대화·명령은 폰과 PC 사이에서 이미 잠겨(shared/mobileWire.ts) 중계는 내용을 읽지 못한다. 웹 앱 파일은 PC가 준다.
// - PC↔중계 메시지
//   글: 'ping'/'pong'(살아 있음), JSON {t:'open'|'close', s}(폰 연결이 생김·끊김), {t:'get', id, path, gz}(웹 앱 파일 요청)
//       PC→중계 {t:'close', s, code}(폰을 끊음), {t:'res', id, status, headers}(파일 응답의 머리)
//   바이트: [종류 1][번호 4(big-endian)][내용]. 1 = 폰의 글 메시지, 2 = 폰의 바이트 메시지(양쪽 다), 3 = 파일 본문 조각, 4 = 파일 본문 마지막 조각

export const RELAY_PROTO = 'krillspace-relay/1'
/** 방 이름: PC가 정한다(맞히기 어렵게 길게) */
export const ROOM_RE = /^[a-z0-9]{16,64}$/
/** 폰 메시지 하나의 상한(PC가 보내는 조각은 192KB) */
export const RELAY_MAX_MESSAGE = 256 * 1024
/** 방 하나에 붙는 폰 연결의 상한 */
export const RELAY_MAX_PHONES = 12
const HTTP_MAX = 8 * 1024 * 1024
const HTTP_MS = 20_000

export const Kind = { Text: 1, Binary: 2, Body: 3, BodyEnd: 4 } as const

export function frame(kind: number, id: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(payload.length + 5)
  out[0] = kind
  new DataView(out.buffer).setUint32(1, id >>> 0)
  out.set(payload, 5)
  return out
}

export function unframe(data: Uint8Array): { kind: number; id: number; payload: Uint8Array } | undefined {
  if (data.length < 5) return undefined
  return { kind: data[0], id: new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(1), payload: data.subarray(5) }
}

export interface RelaySock {
  send(data: string | Uint8Array): void
  close(code: number, reason: string): void
}

/** 방 하나: 붙어 있는 PC와 폰들 */
export interface RelayRoom {
  pc(): RelaySock | undefined
  phone(sid: number): RelaySock | undefined
  phones(): RelaySock[]
}

export interface HttpReply {
  status: number
  headers: Record<string, string>
  body: Uint8Array<ArrayBuffer>
}

const enc = new TextEncoder()
const dec = new TextDecoder()

/** 폰이 보낸 것을 PC로 */
export function fromPhone(room: RelayRoom, sid: number, data: string | Uint8Array): void {
  const pc = room.pc()
  const phone = room.phone(sid)
  if (!pc) return phone?.close(1013, 'pc offline')
  const bytes = typeof data === 'string' ? enc.encode(data) : data
  if (bytes.length > RELAY_MAX_MESSAGE) return phone?.close(1009, 'too large')
  pc.send(frame(typeof data === 'string' ? Kind.Text : Kind.Binary, sid, bytes))
}

export function phoneOpened(room: RelayRoom, sid: number): void {
  room.pc()?.send(JSON.stringify({ t: 'open', s: sid }))
}

export function phoneClosed(room: RelayRoom, sid: number): void {
  room.pc()?.send(JSON.stringify({ t: 'close', s: sid }))
}

/** PC가 떠나면 폰들도 끊는다(폰은 다시 붙으려 하고, PC가 돌아오면 붙는다) */
export function pcClosed(room: RelayRoom): void {
  for (const p of room.phones()) {
    try {
      p.close(1012, 'pc gone')
    } catch {
      /* 이미 닫힘 */
    }
  }
}

/** PC가 보낸 것을 폰으로(또는 기다리는 파일 요청에) */
export function fromPc(room: RelayRoom, data: string | Uint8Array, http: HttpWaits): void {
  if (typeof data === 'string') {
    if (data === 'ping') return room.pc()?.send('pong')
    let m: { t?: unknown; s?: unknown; code?: unknown; id?: unknown; status?: unknown; headers?: unknown }
    try {
      m = JSON.parse(data)
    } catch {
      return
    }
    if (m.t === 'close' && typeof m.s === 'number') {
      const code = typeof m.code === 'number' && m.code >= 4000 && m.code < 5000 ? m.code : 1008
      return room.phone(m.s)?.close(code, 'pc')
    }
    if (m.t === 'res' && typeof m.id === 'number' && typeof m.status === 'number') return http.head(m.id, m.status, m.headers)
    return
  }
  const f = unframe(data)
  if (!f) return
  if (f.kind === Kind.Text) room.phone(f.id)?.send(dec.decode(f.payload))
  else if (f.kind === Kind.Binary) room.phone(f.id)?.send(f.payload)
  else if (f.kind === Kind.Body || f.kind === Kind.BodyEnd) http.body(f.id, f.payload, f.kind === Kind.BodyEnd)
}

/** 폰의 웹 앱 파일 요청을 PC에 묻고 답을 기다린다 */
export class HttpWaits {
  private next = 1
  private readonly waits = new Map<number, { status?: number; headers: Record<string, string>; parts: Uint8Array[]; size: number; done(r: HttpReply | undefined): void }>()

  request(pc: RelaySock, path: string, gz: boolean): Promise<HttpReply | undefined> {
    const id = this.next++
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(undefined), HTTP_MS)
      const finish = (r: HttpReply | undefined) => {
        clearTimeout(timer)
        this.waits.delete(id)
        resolve(r)
      }
      this.waits.set(id, { headers: {}, parts: [], size: 0, done: finish })
      pc.send(JSON.stringify({ t: 'get', id, path, gz }))
    })
  }

  head(id: number, status: number, headers: unknown): void {
    const w = this.waits.get(id)
    if (!w) return
    w.status = status
    if (headers && typeof headers === 'object')
      for (const [k, v] of Object.entries(headers as Record<string, unknown>)) if (typeof v === 'string' && /^[A-Za-z-]{1,40}$/.test(k)) w.headers[k] = v
  }

  body(id: number, part: Uint8Array, last: boolean): void {
    const w = this.waits.get(id)
    if (!w || w.status === undefined) return
    w.size += part.length
    if (w.size > HTTP_MAX) return w.done(undefined)
    w.parts.push(part.slice())
    if (!last) return
    const body = new Uint8Array(w.size)
    let at = 0
    for (const p of w.parts) (body.set(p, at), (at += p.length))
    w.done({ status: w.status, headers: w.headers, body })
  }

  /** PC가 떠나면 기다리던 요청은 실패 */
  clear(): void {
    for (const w of [...this.waits.values()]) w.done(undefined)
  }
}

/** 길을 나눈다: /pc/<방>, /r/<방>(/…) */
export function route(pathname: string): { pc: string } | { room: string; rest: string } | undefined {
  let m = /^\/pc\/([^/]+)$/.exec(pathname)
  if (m) return ROOM_RE.test(m[1]) ? { pc: m[1] } : undefined
  m = /^\/r\/([^/]+)(\/.*)?$/.exec(pathname)
  if (m && ROOM_RE.test(m[1])) return { room: m[1], rest: m[2] ?? '' }
  return undefined
}

/** 토큰 비교(길이·내용이 드러나지 않게) */
export function sameToken(a: string, b: string): boolean {
  const x = enc.encode(a)
  const y = enc.encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0 && x.length > 0
}

const KO = {
  off: 'PC가 꺼져 있거나 Krillspace가 실행 중이 아닙니다.', // i18n-ok
  done: '연결을 끊었습니다. PC에서 Krillspace를 켜고 설정 &gt; 모바일 &gt; 폰 연결하기를 누른 뒤, 새 QR 코드를 찍거나 여기서 다시 시도를 눌러 연결 코드를 넣으세요.', // i18n-ok
  ask: '이 폰의 연결을 끊고 처음부터 다시 연결할까요?', // i18n-ok
  retry: '다시 시도', // i18n-ok
  forget: '연결 끊고 처음부터', // i18n-ok
}

/**
 * PC가 꺼져 있을 때 폰에 보이는 쪽(웹 앱을 받을 수 없으니 여기서 직접 준다).
 * 연결 끊기: 웹 앱이 이 폰에 둔 것(저장 이름이 krillspace-mobile로 시작, src/mobile/client.ts의 forget과 같다)을 지운다.
 * 화면의 언어(krillspace-mobile-lang)는 남긴다.
 * 이은 적이 없는 폰에는 단추가 보이지 않는다. 앱 밖(중계 서버)의 쪽이라 두 말로 쓴다
 */
export const OFFLINE_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Krillspace</title>
<style>body{font:16px -apple-system,system-ui,sans-serif;background:#0f172a;color:#e2e8f0;display:flex;min-height:90vh;align-items:center;justify-content:center;text-align:center;padding:24px;word-break:keep-all}p{color:#94a3b8}a,button{display:block;width:100%;max-width:280px;margin:12px auto 0;padding:12px;box-sizing:border-box;border-radius:10px;font:inherit;text-decoration:none}a{background:#2563eb;color:#fff}button{background:none;border:1px solid #475569;color:#cbd5e1}[hidden]{display:none}</style></head>
<body><div><h2>Krillspace</h2><p id="off">${KO.off}<br>The PC is off or Krillspace is not running.</p>
<p id="done" hidden>${KO.done}<br><br>Disconnected. Start Krillspace on the PC, open Settings &gt; Mobile &gt; Connect a phone, then scan the new QR code, or press Retry and enter the code.</p>
<a href="">${KO.retry} · Retry</a><button id="forget" hidden>${KO.forget} · Disconnect</button></div>
<script>(function(){var b=document.getElementById('forget');function keys(){var r=[];for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k.indexOf('krillspace-mobile')===0&&k!=='krillspace-mobile-lang')r.push(k)}return r}
try{b.hidden=!localStorage.getItem('krillspace-mobile-1')}catch(e){}
b.onclick=function(){if(!confirm('${KO.ask}\\nDisconnect this phone and start over?'))return;keys().forEach(function(k){localStorage.removeItem(k)});if(navigator.serviceWorker)navigator.serviceWorker.getRegistration().then(function(r){if(r)r.unregister()});b.hidden=true;document.getElementById('off').hidden=true;document.getElementById('done').hidden=false}})()</script></body></html>`
