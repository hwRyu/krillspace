// 문서 하나의 체인 상태. 받은 변경을 확인하는 순서는 다음과 같다. 하나라도 어긋나면 그 코드로 거부한다.
//
//   1. 크기와 형식                 SYNC-0114, SYNC-0111, SYNC-0107
//   2. 이 문서의 변경인가           SYNC-0111
//   3. 서명                         SYNC-0101
//   4. 일련번호와 직전 해시         이미 받음(dup), SYNC-0108(같은 번호 다른 해시), SYNC-0103(건너뜀), SYNC-0102(직전 해시 다름)
//   5. 권한                         SYNC-0113, SYNC-0110, SYNC-0106, SYNC-0105
//   5-1. 암호화                    SYNC-0115(키가 아직 없음), SYNC-0116(키 세대나 평문 여부가 그 위치의 규칙과 다름), SYNC-0117(풀리지 않음).
//        accept에 넘긴 unseal이 내용을 풀어 준다. 그 뒤의 확인은 풀린 내용으로 한다.
//   6. 내용                         SYNC-0109(clientID 중복 선언)
//
//   7. Yjs 업데이트                SYNC-0112(해석할 수 없음), SYNC-0104(선언하지 않은 clientID).
//      accept에 넘긴 check(format/yupdate.ts)가 이 체인의 declared()를 써서 확인한다.
//
// 스냅샷을 받으면(absorb) 기기별로 스냅샷에 담긴 끝까지는 개별 변경 없이 받은 것으로 치고, 그 뒤의 변경만 잇는다.
// 스냅샷 여러 개를 받아도 된다: 기기마다 더 뒤의 끝이 남는다. 가진 변경이나 앞서 받은 스냅샷과 같은 번호에서
// 해시가 다르면 SYNC-0204로 받지 않는다.

import { AppError, type ErrorCode } from '../../shared/codes'
import { readChange, type Change, type ChangePayload } from './change'
import { eq, hex, short } from './crypto'
import type { Authorizer } from './members'
import type { Snapshot } from './snapshot'
import { verifySeal } from './wire'

export interface Accepted {
  status: 'applied' | 'dup'
  change: Change
  hash: Uint8Array
}

interface DeviceChain {
  /** 스냅샷에 담겨 온 마지막 일련번호. 그 이하는 개별 변경이 없다 */
  base: number
  /** 그 번호의 변경 해시(스냅샷에 적힌 것). base가 0이면 null */
  baseHash: Uint8Array | null
  /** base 다음부터의 해시 */
  hashes: Uint8Array[]
  tip: Uint8Array | null
}

/**
 * 체인과 권한을 통과한 변경의 내용을 더 확인한다(공유 노트의 Yjs 업데이트: SYNC-0104, SYNC-0112).
 * 어긋나면 AppError를 던진다. 같은 변경과 같은 체인 상태에는 언제나 같은 답을 내야 한다(다시 확인할 때도 쓴다).
 */
export type ChangeCheck = (c: Change, chain: DocChain) => void
/** 암호화한 내용을 풀어 돌려준다. 풀 수 없으면 AppError를 던진다(SYNC-0115, SYNC-0116, SYNC-0117) */
export type Unseal = (c: Change) => ChangePayload

export class DocChain {
  private readonly devs = new Map<string, DeviceChain>()
  /** 선언된 clientID → 선언한 기기와 시각 */
  private readonly cids = new Map<number, { dev: string; at: number }>()
  /** 같은 일련번호에 다른 해시를 보낸 기기. 관리자에게 알린다 */
  readonly forged = new Set<string>()

  constructor(
    readonly ws: Uint8Array,
    readonly doc: Uint8Array,
    readonly scope?: Uint8Array,
  ) {}

  /** 스냅샷에서 이어받는다. 스냅샷은 readSnapshot으로 확인한 것이어야 한다. */
  static fromSnapshot(s: Snapshot): DocChain {
    const c = new DocChain(s.ws, s.doc, s.scope)
    c.absorb(s)
    return c
  }

  /**
   * 스냅샷 하나를 더 받아들인다. 기기별로 더 뒤의 끝이 남고, 선언은 합쳐진다.
   * 가진 것과 어긋나면 SYNC-0204를 던지고 상태는 바뀌지 않는다. 끝이 올라간 기기와 새 끝을 돌려준다.
   */
  absorb(s: Snapshot): Map<string, number> {
    const moves: { d: string; dc: DeviceChain }[] = []
    for (const [dev, seq, hash] of s.tips) {
      const d = hex(dev)
      const dc = this.devs.get(d) ?? { base: 0, baseHash: null, hashes: [], tip: null }
      const last = dc.base + dc.hashes.length
      if (seq < dc.base) continue
      const mine = seq === dc.base ? dc.baseHash : seq <= last ? dc.hashes[seq - dc.base - 1] : null
      if (mine && !eq(mine, hash)) throw new AppError('SYNC-0204', { dev: short(dev), seq, reason: 'hash' })
      if (seq === dc.base) continue
      moves.push({ d, dc: seq <= last ? { base: seq, baseHash: hash, hashes: dc.hashes.slice(seq - dc.base), tip: dc.tip } : { base: seq, baseHash: hash, hashes: [], tip: hash } })
    }
    for (const [id, dev] of s.cids) {
      const owner = this.cids.get(id)
      if (owner && owner.dev !== hex(dev)) throw new AppError('SYNC-0204', { dev: short(dev), reason: 'cid' })
    }
    const raised = new Map<string, number>()
    for (const { d, dc } of moves) {
      this.devs.set(d, dc)
      raised.set(d, dc.base)
    }
    for (const [id, dev, at] of s.cids) if (!this.cids.has(id)) this.cids.set(id, { dev: hex(dev), at })
    return raised
  }

  /** 기기별로 스냅샷에 담겨 온 끝. 그 이하의 변경은 이 체인에 낱개로 없다 */
  bases(): Map<string, number> {
    return new Map([...this.devs].filter(([, c]) => c.base > 0).map(([d, c]) => [d, c.base]))
  }

  /** 기기별 마지막 일련번호와 해시. 교환을 시작할 때 서로 보낸다 */
  tips(): Map<string, { seq: number; hash: Uint8Array | null }> {
    return new Map([...this.devs].map(([d, c]) => [d, { seq: c.base + c.hashes.length, hash: c.tip }]))
  }

  /** 그 기기가 이 문서에 선언한 clientID */
  declared(dev: Uint8Array): Set<number> {
    const d = hex(dev)
    return new Set([...this.cids].filter(([, v]) => v.dev === d).map(([id]) => id))
  }

  declarations(): [id: number, dev: string, at: number][] {
    return [...this.cids].map(([id, v]) => [id, v.dev, v.at])
  }

  /**
   * 변경 하나를 확인하고 체인에 잇는다. 거부하면 AppError를 던지고 상태는 바뀌지 않는다.
   * now는 clientID 선언 시각으로 기록한다.
   */
  accept(raw: Uint8Array, auth: Authorizer, now: number, check?: ChangeCheck, unseal?: Unseal): Accepted {
    const { change: c, sealed } = readChange(raw)
    if (!eq(c.ws, this.ws) || !eq(c.doc, this.doc) || !sameScope(c.scope, this.scope)) throw new AppError('SYNC-0111', { reason: 'doc' })
    if (!verifySeal('chg', sealed, c.dev)) throw new AppError('SYNC-0101', { dev: short(c.dev), seq: c.seq })
    const d = hex(c.dev)
    const dc = this.devs.get(d) ?? { base: 0, baseHash: null, hashes: [], tip: null }
    const last = dc.base + dc.hashes.length
    if (c.seq <= last) {
      if (c.seq <= dc.base) return { status: 'dup', change: c, hash: sealed.hash } // 스냅샷에 담긴 범위
      if (eq(dc.hashes[c.seq - dc.base - 1], sealed.hash)) return { status: 'dup', change: c, hash: sealed.hash }
      this.forged.add(d)
      throw new AppError('SYNC-0108', { dev: short(c.dev), seq: c.seq })
    }
    if (c.seq !== last + 1) throw new AppError('SYNC-0103', { dev: short(c.dev), seq: c.seq, have: last })
    if (dc.tip === null ? c.prev !== null : c.prev === null || !eq(c.prev, dc.tip)) throw new AppError('SYNC-0102', { dev: short(c.dev), seq: c.seq })
    auth.checkWrite(c, sealed.hash)
    if (unseal) c.payload = unseal(c)
    check?.(c, this)
    if (c.payload.k === 'cid') {
      const owner = this.cids.get(c.payload.id)
      // 같은 기기가 다시 선언하는 것도 받지 않는다. 실행(창)마다 새 값을 써야 한다
      if (owner) throw new AppError('SYNC-0109', { dev: short(c.dev), other: owner.dev.slice(0, 16), same: owner.dev === d })
      this.cids.set(c.payload.id, { dev: d, at: now })
    }
    dc.hashes.push(sealed.hash)
    dc.tip = sealed.hash
    this.devs.set(d, dc)
    return { status: 'applied', change: c, hash: sealed.hash }
  }
}

const sameScope = (a?: Uint8Array, b?: Uint8Array) => (a === undefined || b === undefined ? a === b : eq(a, b))

export interface ChainReport {
  ok: boolean
  /** 확인한 변경 수 */
  checked: number
  /** 어긋난 변경의 위치(0부터)와 사유 */
  failures: { index: number; code: ErrorCode; context: Record<string, unknown> }[]
}

/**
 * 보관 중인 변경으로 문서 하나의 체인을 처음부터 다시 확인해 어긋나는 위치를 돌려준다(진단용 점검).
 * auth를 주지 않으면 서명과 체인만 확인하고 권한은 보지 않는다.
 */
export function verifyChain(ws: Uint8Array, doc: Uint8Array, raws: Uint8Array[], auth?: Authorizer, scope?: Uint8Array, snaps: Snapshot[] = []): ChainReport {
  const chain = new DocChain(ws, doc, scope)
  // 스냅샷은 부르는 쪽이 확인한 것이어야 한다. 그 뒤의 변경만 본다
  for (const s of snaps) chain.absorb(s)
  const open: Authorizer = auth ?? { checkWrite() {}, checkTip() {}, canSnapshot: () => false, hashAt: () => undefined }
  const failures: ChainReport['failures'] = []
  raws.forEach((raw, index) => {
    try {
      chain.accept(raw, open, 0)
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      failures.push({ index, code: e.code, context: e.context })
    }
  })
  return { ok: failures.length === 0, checked: raws.length, failures }
}
