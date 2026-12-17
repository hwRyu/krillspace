// 동기화 시험용: 정해진 씨앗에서 만든 기기와 사용자, 메모리 안의 연결망, 그 위의 동기화 관리자.
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { AppError, type ErrorCode } from '../src/shared/codes'
import { boxFromSeed, derive, sha256, signerFromSeed } from '../src/main/format/crypto'
import { bindInput } from '../src/main/format/members'
import { recoveryIdentity } from '../src/main/format/recovery'
import { fromCbor, sigInput, toCbor } from '../src/main/format/wire'
import type { NetLink, Transport } from '../src/main/net/tls'
import { SyncManager, type SyncDeps } from '../src/main/sync/manager'
import type { LocalDevice, Me } from '../src/main/sync/workspace'
import { makeLogger, tmp } from './helpers'

export const seed = (s: string) => sha256(new TextEncoder().encode(s))
export const id16 = (s: string) => seed(s).subarray(0, 16)
/** 시험에서는 가입 키를 가볍게 만든다 */
export const PARAMS = { N: 1024, r: 8, p: 1 }
export const VERSIONS = { protocol: [1, 1] as [number, number], format: [1, 1] as [number, number] }

export function codeOf(fn: () => unknown): ErrorCode | undefined {
  try {
    fn()
  } catch (e) {
    if (e instanceof AppError) return e.code
    throw e
  }
  return undefined
}

export interface Actor {
  name: string
  device: LocalDevice
  me: Me
  user: ReturnType<typeof recoveryIdentity>
}

export function actor(name: string): Actor {
  const s = signerFromSeed(seed(`dev:${name}`))
  const user = recoveryIdentity(seed(`user:${name}`))
  const box = boxFromSeed(seed(`box:${name}`))
  return {
    name,
    device: { publicKey: s.publicKey, sign: s.sign, boxPublicKey: box.publicKey, dh: box.dh, storageKey: derive(seed(`box:${name}`), 'local-store') },
    me: { user: user.publicKey, bind: user.signer.sign(bindInput(s.publicKey)) },
    user,
  }
}

/** 연결에 대한 기기 서명(hello의 sig). 시험에서 손으로 인사를 만들 때 쓴다 */
export const attest = (a: Actor, binding: Uint8Array, ws: Uint8Array, initiator: boolean) => a.device.sign(sigInput('tls', toCbor([binding, ws, initiator ? 0 : 1])))

export interface TestLink extends NetLink {
  /** 이쪽이 받은 메시지(손으로 다루는 쪽에서 본다) */
  inbox: Record<string, unknown>[]
  closed: boolean
}

/** 메모리 안의 연결망. 보낸 메시지는 flush 때 순서대로 전해진다 */
export class Wire {
  private queue: (() => void)[] = []
  private readonly listeners = new Map<string, (l: NetLink) => void>()
  private n = 0
  /** 걸기를 막을 주소 */
  readonly down = new Set<string>()
  private readonly open = new Set<TestLink>()

  /** 지금 열린 연결을 모두 끊는다 */
  cut(): void {
    for (const l of [...this.open]) l.close()
    this.open.clear()
    this.flush()
  }

  pair(from: string, via = 'list', bindings?: [Uint8Array, Uint8Array]): [TestLink, TestLink] {
    const binding = seed(`binding:${++this.n}`)
    const ends = new Map<TestLink, TestLink>()
    const make = (initiator: boolean, b: Uint8Array): TestLink => {
      const peer = () => ends.get(l)!
      const l: TestLink = {
        id: `${initiator ? 'o' : 'i'}${this.n}`,
        initiator,
        binding: b,
        via: initiator ? via : 'in',
        remote: from,
        inbox: [],
        closed: false,
        onMessage: (m) => l.inbox.push(m as Record<string, unknown>),
        onClose: () => {},
        send: (msg) => {
          if (l.closed) return
          const bytes = toCbor(msg)
          this.queue.push(() => {
            if (!peer().closed) peer().onMessage(fromCbor(bytes))
          })
        },
        close: () => {
          if (l.closed) return
          l.closed = true
          this.queue.push(() => {
            if (peer().closed) return
            peer().closed = true
            peer().onClose()
          })
        },
      }
      return l
    }
    const a = make(true, bindings?.[0] ?? binding)
    const b = make(false, bindings?.[1] ?? binding)
    ends.set(a, b)
    ends.set(b, a)
    this.open.add(a)
    return [a, b]
  }

  transport(addr: string): Transport {
    return {
      listen: async (onLink) => {
        this.listeners.set(addr, onLink)
        return Number(addr.split(':')[1])
      },
      dial: async (host, port, via) => {
        const to = `${host}:${port}`
        const listener = this.listeners.get(to)
        if (!listener || this.down.has(to)) throw new AppError('NET-0002', { via })
        const [a, b] = this.pair(addr.split(':')[0], via)
        listener(b)
        return a
      },
      close: async () => {
        this.listeners.delete(addr)
      },
    }
  }

  /** 그 주소에 손으로 다루는 연결을 건다. 돌려준 연결의 inbox에 상대가 보낸 것이 쌓인다 */
  raw(to: string, from = 'raw', bindings?: [Uint8Array, Uint8Array]): TestLink {
    const [a, b] = this.pair(from, 'list', bindings)
    this.listeners.get(to)!(b)
    return a
  }

  flush(): void {
    for (let i = 0; this.queue.length && i < 1_000_000; i++) this.queue.shift()!()
  }
}

const managers: SyncManager[] = []
afterEach(async () => {
  for (const m of managers.splice(0)) await m.shutdown()
})

export class Clock {
  t = 1_800_000_000_000
  now = () => this.t
  advance(ms: number) {
    this.t += ms
  }
}

export interface Node {
  actor: Actor
  addr: string
  root: string
  logger: ReturnType<typeof makeLogger>
  mgr: SyncManager
  changed: string[]
}

/** 메모리 연결망 위의 기기 하나. root를 주면 그 폴더의 워크스페이스를 다시 연다 */
export function node(wire: Wire, clock: Clock, name: string, opts: { root?: string; addr?: string; identity?: boolean; attach?: (m: SyncManager) => void; snapEvery?: number; rawRetentionMs?: number; rtc?: SyncDeps['rtc'] } = {}): Node {
  const a = actor(name)
  const root = opts.root ?? join(tmp(), 'workspaces')
  const logger = makeLogger()
  const addr = opts.addr ?? `${name}:1`
  const changed: string[] = []
  const mgr = new SyncManager({
    root,
    device: a.device,
    me: () => (opts.identity === false ? undefined : a.me),
    log: logger.module('sync'),
    transport: wire.transport(addr),
    versions: VERSIONS,
    now: clock.now,
    scrypt: PARAMS,
    autoTick: false,
    // 시험에서는 스냅샷을 스스로 만들지 않는다(만드는 시험만 켠다)
    snapEvery: opts.snapEvery ?? 0,
    rawRetentionMs: opts.rawRetentionMs,
    changed: (ws) => changed.push(ws),
    rtc: opts.rtc,
  })
  opts.attach?.(mgr)
  mgr.init()
  managers.push(mgr)
  return { actor: a, addr, root, logger, mgr, changed }
}

/** 걸기와 전달이 모두 끝날 때까지 돌린다 */
export async function settle(wire: Wire, nodes: Node[], clock: Clock, rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    for (const n of nodes) n.mgr.tick(clock.now())
    for (let k = 0; k < 4; k++) {
      await new Promise((r) => setImmediate(r))
      wire.flush()
    }
  }
}
