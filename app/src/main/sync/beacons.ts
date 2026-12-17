// 입력 중·접속 중 알림(비컨, format/beacon.ts)을 보내고 받는다. 보관하지 않고 메모리에만 둔다.
//
// 보내기  켜져 있다(on): 1분마다, 그리고 연결이 믿을 만해지면 바로 그 연결로. 컴퓨터를 5분 넘게 쓰지 않았으면 자리 비움(a).
//        입력 중(ty): 화면이 알릴 때. 한 채널에 3초에 한 번까지.
// 받기   서명, 보낸 기기가 지금 멤버인지, 시각(±30초), 이미 받은 것인지 본다. 처음 받은 것만 다른 연결로 한 번 전한다.
//        비공개 채널의 입력 중은 이 기기가 그 채널에 있을 때만 받고, 그 채널에 든 기기에만 전한다(Session.pushBeacon).
// 보기   접속 중: 이 기기의 사용자, 그리고 90초 안에 on을 보낸 기기의 사용자. 입력 중: 6초 안에 ty를 보낸 사용자(나는 빼고).
//
// 로그에는 코드, 연결 ID, 기기의 짧은 ID만 남긴다(이름, 채널 이름은 남기지 않는다).

import { AppError } from '../../shared/codes'
import type { ModuleLogger } from '../core/log'
import { openBeacon, sealBeacon, type BeaconKind } from '../format/beacon'
import { eq, hex, short } from '../format/crypto'
import type { Session } from './session'
import type { LocalDevice, Workspace } from './workspace'

export const ONLINE_EVERY_MS = 60_000
export const ONLINE_FOR_MS = 90_000
export const TYPING_EVERY_MS = 3000
export const TYPING_FOR_MS = 6000
export const BEACON_SKEW_MS = 30_000
export const AWAY_AFTER_S = 300

export type Presence = 'on' | 'away'

interface WsState {
  /** 받은 비컨의 해시 → 잊을 시각 */
  seen: Map<string, number>
  /** 기기 → 마지막 on */
  online: Map<string, { at: number; away: boolean; meeting?: boolean }>
  /** 채널 → 기기 → 마지막 ty */
  typing: Map<string, Map<string, number>>
  /** 채널 → 마지막으로 보낸 ty */
  sentTyping: Map<string, number>
  lastOnline: number
}

export interface BeaconDeps {
  device: LocalDevice
  log: ModuleLogger
  now(): number
  /** 그 워크스페이스의 열린 연결 */
  sessions(ws: Workspace): Session[]
  /** 컴퓨터를 쓰지 않은 시간(초). 없으면 늘 쓰는 중이다 */
  idleSeconds?(): number
  /** 이 기기의 사용자가 회의 중이고 그것을 알리기로 했는가 */
  meeting?(): boolean
  /** 접속 중(ws만)이나 그 채널의 입력 중이 바뀌었다 */
  changed(ws: string, channel?: string): void
}

export class Beacons {
  private readonly state = new Map<string, WsState>()

  constructor(private readonly d: BeaconDeps) {}

  private of(ws: Workspace): WsState {
    let s = this.state.get(ws.hex)
    if (!s) this.state.set(ws.hex, (s = { seen: new Map(), online: new Map(), typing: new Map(), sentTyping: new Map(), lastOnline: 0 }))
    return s
  }

  private seal(ws: Workspace, k: BeaconKind, channel?: Uint8Array, priv?: boolean) {
    const away = k === 'on' && (this.d.idleSeconds?.() ?? 0) >= AWAY_AFTER_S
    const meeting = k === 'on' && this.d.meeting?.() === true
    const b = sealBeacon(this.d.device, { ws: ws.id, dev: this.d.device.publicKey, k, at: this.d.now(), channel, priv, away: away || undefined, meeting: meeting || undefined })
    this.of(ws).seen.set(hex(b.hash), this.d.now() + 2 * BEACON_SKEW_MS)
    return b.raw
  }

  /** 연결이 믿을 만해졌다: 켜져 있다고 바로 알린다 */
  greet(s: Session): void {
    if (!s.ws || !s.ws.self()) return
    s.pushBeacon(this.seal(s.ws, 'on'))
  }

  /** 1초마다: 켜져 있다는 알림을 보내고 오래된 것을 지운다 */
  tick(workspaces: Iterable<Workspace>, now = this.d.now()): void {
    for (const ws of workspaces) {
      const st = this.of(ws)
      if (ws.self() && now - st.lastOnline >= ONLINE_EVERY_MS) {
        st.lastOnline = now
        const raw = this.seal(ws, 'on')
        for (const s of this.d.sessions(ws)) s.pushBeacon(raw)
      }
      for (const [h, until] of st.seen) if (until <= now) st.seen.delete(h)
      let gone = false
      for (const [d, o] of st.online)
        if (now - o.at > ONLINE_FOR_MS) {
          st.online.delete(d)
          gone = true
        }
      if (gone) this.d.changed(ws.hex)
      for (const [ch, devs] of st.typing) {
        let stopped = false
        for (const [d, at] of devs)
          if (now - at > TYPING_FOR_MS) {
            devs.delete(d)
            stopped = true
          }
        if (devs.size === 0) st.typing.delete(ch)
        if (stopped) this.d.changed(ws.hex, ch)
      }
    }
  }

  /** 이 기기에서 그 채널에 글을 쓰는 중이다 */
  typing(ws: Workspace, channel: string): void {
    if (!ws.self()) return
    const st = this.of(ws)
    const now = this.d.now()
    if (now - (st.sentTyping.get(channel) ?? 0) < TYPING_EVERY_MS) return
    st.sentTyping.set(channel, now)
    const priv = ws.isPrivateChannel(channel)
    const raw = this.seal(ws, 'ty', Buffer.from(channel, 'hex'), priv || undefined)
    for (const s of this.d.sessions(ws)) s.pushBeacon(raw, priv ? channel : undefined)
  }

  /** 연결에서 받은 비컨 */
  receive(s: Session, raw: Uint8Array): void {
    const ws = s.ws
    if (!ws) return
    const no = (reason: string, extra: Record<string, unknown> = {}): void => {
      this.d.log.warn('beacon.rejected', { code: 'SYNC-0118', reason, conn: s.id, ws: short(ws.id), ...extra })
    }
    let b: ReturnType<typeof openBeacon>
    try {
      b = openBeacon(raw, ws.id)
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      return no(String(e.context.reason ?? 'shape'))
    }
    const st = this.of(ws)
    const h = hex(b.hash)
    if (st.seen.has(h)) return
    const now = this.d.now()
    if (Math.abs(now - b.at) > BEACON_SKEW_MS) return no('time', { dev: short(b.dev) })
    const S = ws.members.latest()
    const info = ws.members.device(b.dev)
    const dev = hex(b.dev)
    if (!S || !info || S.revoked.has(dev) || S.removed.has(info.user)) return no('member', { dev: short(b.dev) })
    st.seen.set(h, now + 2 * BEACON_SKEW_MS)
    if (eq(b.dev, this.d.device.publicKey)) return
    const channel = b.channel && hex(b.channel)
    // 비공개 채널의 입력 중은 이 기기와 보낸 기기가 둘 다 그 채널에 있을 때만
    if (b.priv && channel && !(ws.sharesChannel(channel, this.d.device.publicKey, 'docs') && ws.sharesChannel(channel, b.dev, 'docs'))) return
    for (const o of this.d.sessions(ws)) if (o !== s) o.pushBeacon(raw, b.priv ? channel : undefined)
    if (b.k === 'on') {
      const before = st.online.get(dev)
      st.online.set(dev, { at: b.at, away: !!b.away, meeting: b.meeting })
      if (!before || before.away !== !!b.away || !!before.meeting !== !!b.meeting) this.d.changed(ws.hex)
      return
    }
    if (!channel) return
    let devs = st.typing.get(channel)
    if (!devs) st.typing.set(channel, (devs = new Map()))
    const fresh = !devs.has(dev)
    devs.set(dev, b.at)
    if (fresh) this.d.changed(ws.hex, channel)
  }

  /** 이 기기에서 그 채널에 글을 올렸다. 받는 쪽은 글을 받으면 내 입력 중을 지우므로, 다음 글을 쓰기 시작하면 간격을 기다리지 않고 다시 알린다 */
  postedHere(ws: Workspace, channel: string): void {
    this.state.get(ws.hex)?.sentTyping.delete(channel)
  }

  /** 그 사용자의 글이 왔다: 그 채널의 입력 중에서 뺀다 */
  posted(ws: Workspace, channel: string, user: string): void {
    const devs = this.state.get(ws.hex)?.typing.get(channel)
    if (!devs) return
    let gone = false
    for (const d of [...devs.keys()])
      if (ws.members.device(Buffer.from(d, 'hex'))?.user === user) {
        devs.delete(d)
        gone = true
      }
    if (gone) this.d.changed(ws.hex, channel)
  }

  /** 사용자 → 접속 중(자리 비움). 이 기기의 사용자도 넣는다. 사용자 ID는 전체(hex) */
  presence(ws: Workspace): Map<string, Presence> {
    const out = new Map<string, Presence>()
    const st = this.state.get(ws.hex)
    const now = this.d.now()
    for (const [d, o] of st?.online ?? []) {
      if (now - o.at > ONLINE_FOR_MS) continue
      const user = ws.members.device(Buffer.from(d, 'hex'))?.user
      if (!user) continue
      // 한 사용자의 기기 가운데 하나라도 쓰는 중이면 접속 중
      if (out.get(user) !== 'on') out.set(user, o.away ? 'away' : 'on')
    }
    const me = ws.self()?.user
    if (me) out.set(me, (this.d.idleSeconds?.() ?? 0) >= AWAY_AFTER_S ? 'away' : 'on')
    return out
  }

  /** 회의 중인 사용자(전체 ID). 접속 중인 기기 가운데 하나라도 회의 중이라고 알렸으면. 이 기기의 사용자도 넣는다 */
  meeting(ws: Workspace): Set<string> {
    const out = new Set<string>()
    const now = this.d.now()
    for (const [d, o] of this.state.get(ws.hex)?.online ?? []) {
      if (now - o.at > ONLINE_FOR_MS || !o.meeting) continue
      const user = ws.members.device(Buffer.from(d, 'hex'))?.user
      if (user) out.add(user)
    }
    const me = ws.self()?.user
    if (me && this.d.meeting?.() === true) out.add(me)
    return out
  }

  /** 회의 중이 되거나 끝남: 다음 틱에 바로 켜져 있다는 알림(새 상태)을 보낸다 */
  refresh(): void {
    for (const [ws, st] of this.state) {
      st.lastOnline = 0
      this.d.changed(ws)
    }
  }

  /** 그 채널에서 지금 글을 쓰는 사용자(나는 빼고) */
  typingUsers(ws: Workspace, channel: string): string[] {
    const st = this.state.get(ws.hex)
    const now = this.d.now()
    const me = ws.self()?.user
    const users = new Set<string>()
    for (const [d, at] of st?.typing.get(channel) ?? []) {
      if (now - at > TYPING_FOR_MS) continue
      const user = ws.members.device(Buffer.from(d, 'hex'))?.user
      if (user && user !== me) users.add(user)
    }
    return [...users]
  }

  forget(ws: string): void {
    this.state.delete(ws)
  }
}
