// 관리자 복구: 관리자 기기와 백업 관리자 기기를 모두 잃었을 때, 복구 담당 멤버 3명 가운데 2명의 승인으로 새 관리자 기기를 정한다.
//
//   요청  관리자가 되려는 기기가 복구 문서에 'rcv'를 쓴다(그때의 관리 기록 끝을 가리킨다).
//   승인  복구 담당 멤버의 기기가 그 요청에 서명해 'rca'를 쓴다.
//   완료  요청한 기기가 서로 다른 복구 담당 2명의 서명을 모으면 관리 기록 'recover'를 쓴다(workspace.ts).
//
// 요청과 승인은 보통의 변경이라 다른 변경처럼 서명·보관·전달된다. 여기서는 받은 것을 모아 지금 유효한 요청과 승인을 계산한다.
// 관리 기록이 한 줄이라도 늘면 그 전의 요청과 승인은 모두 효력을 잃는다(가리키는 끝이 달라진다).
// 상태는 변경과 관리 기록에서 다시 만들 수 있으므로 따로 보관하지 않는다.

import type { Change } from '../format/change'
import { eq, hex, verifySig } from '../format/crypto'
import { recoverInput, type Members } from '../format/members'

interface Request {
  seq: number
  prev: Uint8Array
  at: number
}
interface Approval {
  seq: number
  prev: Uint8Array
  sig: Uint8Array
}

/** 지금 유효한 요청 하나 */
export interface PendingRecover {
  /** 요청한 기기 */
  dev: string
  user: string
  name: string
  at: number
  seq: number
  prev: Uint8Array
  /** 승인한 복구 담당 사용자 → 그 사용자의 기기와 서명(사용자마다 하나만 센다) */
  co: Map<string, [dev: Uint8Array, sig: Uint8Array]>
}

const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))

export class RecoveryBoard {
  /** 기기 → 그 기기의 마지막 요청(거뒀으면 없다) */
  private readonly requests = new Map<string, Request>()
  /** 요청한 기기 → 승인한 기기 → 그 기기의 마지막 승인 */
  private readonly approvals = new Map<string, Map<string, Approval>>()

  constructor(
    private readonly ws: Uint8Array,
    private readonly members: Members,
  ) {}

  reset(): void {
    this.requests.clear()
    this.approvals.clear()
  }

  /**
   * 복구 문서의 변경 하나를 넣는다. 같은 기기의 변경은 쓴 순서대로 들어오므로 나중 것이 앞의 것을 덮는다.
   * 서명이 맞지 않는 승인은 넣지 않고 false를 돌려준다.
   */
  apply(c: Change): boolean {
    const p = c.payload
    const by = hex(c.dev)
    if (p.k === 'rcv') {
      if (p.off) this.requests.delete(by)
      else this.requests.set(by, { seq: p.seq, prev: p.prev, at: p.at })
      return true
    }
    if (p.k !== 'rca') return true
    if (!verifySig(c.dev, recoverInput(this.ws, p.seq, p.prev, p.dev), p.sig)) return false
    const target = hex(p.dev)
    let m = this.approvals.get(target)
    if (!m) this.approvals.set(target, (m = new Map()))
    m.set(by, { seq: p.seq, prev: p.prev, sig: p.sig })
    return true
  }

  /** 그 기기가 낸 요청이 있는가(효력을 잃은 것도 포함) */
  has(dev: string): boolean {
    return this.requests.has(dev)
  }

  /** 그 기기의 요청이 이루어졌는가: 요청한 자리의 관리 기록으로 그 기기가 관리자 기기가 됐다 */
  done(dev: string): boolean {
    const r = this.requests.get(dev)
    if (!r) return false
    const at = this.members.stateAt(r.seq)
    return at?.adminDev === dev && this.members.stateAt(r.seq - 1)?.adminDev !== dev && eq(r.prev, this.members.hashAt(r.seq - 1) ?? new Uint8Array())
  }

  /**
   * 지금의 관리 기록 끝을 가리키는 요청과, 그 요청에 붙은 유효한 승인.
   * 관리 기록 'recover'가 받아들여지는 조건(members.ts)과 같게 센다: 요청한 기기와 승인한 기기가 폐기되지 않았고,
   * 그 사용자가 내보내지지 않았으며, 승인한 사용자가 복구 담당이다.
   */
  pending(): PendingRecover[] {
    const S = this.members.latest()
    if (!S) return []
    const len = this.members.length
    const tip = this.members.hashAt(len)!
    const out: PendingRecover[] = []
    for (const [dev, r] of this.requests) {
      if (r.seq !== len + 1 || !eq(r.prev, tip)) continue
      if (dev === S.adminDev || S.revoked.has(dev)) continue
      const info = this.members.device(dev)
      if (!info || S.removed.has(info.user)) continue
      const co = new Map<string, [Uint8Array, Uint8Array]>()
      for (const [by, a] of this.approvals.get(dev) ?? []) {
        if (a.seq !== r.seq || !eq(a.prev, r.prev) || S.revoked.has(by)) continue
        const u = this.members.device(by)?.user
        if (!u || co.has(u) || !S.recoveryUsers.includes(u) || S.removed.has(u)) continue
        co.set(u, [fromHex(by), a.sig])
      }
      out.push({ dev, user: info.user, name: info.name, at: r.at, seq: r.seq, prev: r.prev, co })
    }
    return out.sort((a, b) => a.at - b.at || (a.dev < b.dev ? -1 : 1))
  }
}
