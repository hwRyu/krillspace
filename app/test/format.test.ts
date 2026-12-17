// 데이터 형식: 변경, 관리 기록, 등록 기록, 스냅샷. 거부 코드마다 그 코드를 일으키는 경우를 둔다.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppError, type ErrorCode } from '../src/shared/codes'
import { Batcher } from '../src/main/format/batch'
import { DocChain, verifyChain } from '../src/main/format/chain'
import { makeChange, readChange, type ChangeInput } from '../src/main/format/change'
import { sha256, signerFromSeed, x25519Public, type Signer } from '../src/main/format/crypto'
import {
  Channel,
  Members,
  admissionKey,
  admissionOf,
  bindInput,
  channelId,
  gateInput,
  makeAdmin,
  makeReg,
  recoverInput,
  workspaceId,
  type AdminAction,
  type Cap,
} from '../src/main/format/members'
import { formatRecoveryKey, parseRecoveryKey, recoveryIdentity } from '../src/main/format/recovery'
import { SESSION_TTL_MS, liveCids, makeSnapshot, openSnapState, readSnapshot, sealSnapState } from '../src/main/format/snapshot'
import { MAX_RECORD_BYTES, fromCbor, open, seal, toCbor, verifySeal, type Sealed } from '../src/main/format/wire'

const seed = (s: string) => sha256(new TextEncoder().encode(s))
const id16 = (s: string) => seed(s).subarray(0, 16)
const PARAMS = { N: 1024, r: 8, p: 1 } // 시험에서는 가볍게
const SALT = id16('salt')

function code(fn: () => unknown): ErrorCode | undefined {
  try {
    fn()
  } catch (e) {
    if (e instanceof AppError) return e.code
    throw e
  }
  return undefined
}
function reason(fn: () => unknown): unknown {
  try {
    fn()
  } catch (e) {
    if (e instanceof AppError) return e.context.reason
    throw e
  }
  return undefined
}

interface Person {
  user: ReturnType<typeof recoveryIdentity>
  dev: Signer
}
const person = (name: string): Person => ({ user: recoveryIdentity(seed(`user:${name}`)), dev: signerFromSeed(seed(`dev:${name}`)) })
const bind = (p: Person, dev = p.dev) => p.user.signer.sign(bindInput(dev.publicKey))

/** 관리자 한 명이 만든 워크스페이스 */
function world(password = '사내암호') {
  const admin = person('admin')
  const nonce = id16('nonce')
  const ws = workspaceId(admin.dev.publicKey, nonce)
  const members = new Members(ws)
  const log: Sealed[] = []
  /** 관리 기록을 만들기만 한다 */
  const draft = (signer: Signer, action: AdminAction, at = log.length) =>
    makeAdmin(signer, { ws, seq: at + 1, prev: at === 0 ? null : log[at - 1].hash, action })
  /** 만들어서 붙인다 */
  const adm = (signer: Signer, action: AdminAction) => {
    const s = draft(signer, action)
    members.addAdmin(s.raw)
    log.push(s)
    return s
  }
  adm(admin.dev, {
    k: 'create',
    nonce,
    name: '팀',
    u: admin.user.publicKey,
    un: '관리자',
    e: x25519Public(seed('e:admin')),
    bind: bind(admin),
    adm: admissionOf(password, SALT, PARAMS),
  })
  /** 그룹 암호로 스스로 등록 */
  const regOf = (p: Person, pw: string | null = password, over: Partial<Parameters<typeof makeReg>[1]> = {}) =>
    makeReg(p.dev, {
      ws,
      e: x25519Public(seed('e')),
      user: p.user.publicKey,
      name: '멤버',
      a: members.length,
      auth: ['r', bind(p)],
      gate: pw === null ? undefined : ['pw', admissionKey(pw, SALT, PARAMS).sign(gateInput(ws, p.dev.publicKey, p.user.publicKey))],
      ...over,
    })
  const join = (name: string, pw: string | null = password) => {
    const p = person(name)
    const reg = regOf(p, pw)
    members.addReg(reg.raw)
    return { ...p, reg }
  }
  return { admin, nonce, ws, members, log, draft, adm, regOf, join }
}

/** 기기 하나가 문서 하나에 쓰는 체인 */
function writer(signer: Signer, ws: Uint8Array, doc: Uint8Array, scope?: Uint8Array) {
  let seq = 0
  let prev: Uint8Array | null = null
  const out: Sealed[] = []
  return {
    out,
    write(m: number, payload: ChangeInput['payload'] = { k: 'y', update: new Uint8Array([1, 2, 3]) }, sm?: number) {
      const s = makeChange(signer, { ws, doc, scope, seq: seq + 1, prev, m, sm, clock: seq + 1, payload, op: 'op-1' })
      seq += 1
      prev = s.hash
      out.push(s)
      return s
    },
    /** 체인에 잇지 않고 만들기만 한다 */
    draft(over: Partial<ChangeInput>) {
      return makeChange(signer, { ws, doc, scope, seq: seq + 1, prev, m: 1, clock: 1, payload: { k: 'y', update: new Uint8Array([9]) }, ...over })
    },
    /** 마지막 변경을 버리고 그 자리에서 다시 쓴다 */
    rewind(to: Sealed | undefined, n: number) {
      seq = n
      prev = to?.hash ?? null
    },
  }
}

const DOC = id16('doc')
const tamperSig = (s: Sealed) => {
  const sig = Uint8Array.from(s.sig)
  sig[0] ^= 1
  return toCbor([s.body, sig])
}

// ---------------------------------------------------------------------------------------------

describe('봉투', () => {
  const dev = signerFromSeed(seed('k'))

  it('본문과 서명을 그대로 돌려주고, 해시는 본문과 서명에서 나온다', () => {
    const s = seal('chg', { a: 1, b: undefined }, dev)
    const o = open(s.raw, 'SYNC-0111')
    expect(o.body).toEqual(s.body)
    expect(o.hash).toEqual(sha256(s.body, s.sig))
    expect(fromCbor(o.body)).toEqual({ a: 1 }) // 값이 없는 필드는 싣지 않는다
    expect(verifySeal('chg', o, dev.publicKey)).toBe(true)
  })

  it('한 종류의 서명을 다른 종류의 기록에 쓸 수 없다', () => {
    const s = seal('adm', { a: 1 }, dev)
    expect(verifySeal('chg', s, dev.publicKey)).toBe(false)
  })

  it('봉투의 인코딩은 한 가지만 받는다', () => {
    const s = seal('chg', { a: 1 }, dev)
    // 배열 길이를 한 바이트 더 써서 인코딩(0x98 0x02): 내용은 같지만 바이트가 다르다
    const loose = new Uint8Array([0x98, 0x02, ...s.raw.subarray(1)])
    expect(reason(() => open(loose, 'SYNC-0111'))).toMatch(/envelope/)
    expect(code(() => open(new Uint8Array([1, 2, 3]), 'SYNC-0111'))).toBe('SYNC-0111')
    expect(code(() => open(toCbor([s.body, s.sig.subarray(1)]), 'MEMBER-0103'))).toBe('MEMBER-0103')
  })

  it('너무 큰 기록은 풀기 전에 거부한다: SYNC-0114', () => {
    expect(code(() => open(new Uint8Array(MAX_RECORD_BYTES + 1), 'SYNC-0111'))).toBe('SYNC-0114')
  })
})

describe('변경 형식', () => {
  const dev = signerFromSeed(seed('k'))
  const base: ChangeInput = { ws: id16('w'), doc: DOC, seq: 1, prev: null, m: 3, clock: 7, payload: { k: 'cid', id: 2 ** 53 - 1 } }

  it('내용 종류별로 읽는다', () => {
    expect(readChange(makeChange(dev, base).raw).change).toMatchObject({ seq: 1, prev: null, m: 3, clock: 7, payload: { k: 'cid', id: 2 ** 53 - 1 } })
    const tips: ChangeInput['payload'] = { k: 'tips', tips: [[DOC, 4, seed('h')]] }
    expect(readChange(makeChange(dev, { ...base, payload: tips }).raw).change.payload).toEqual(tips)
    const y = readChange(makeChange(dev, { ...base, scope: id16('ch'), sm: 2, payload: { k: 'y', update: new Uint8Array([5]) } }).raw).change
    expect(y).toMatchObject({ sm: 2, payload: { k: 'y' } })
    expect(y.dev).toEqual(dev.publicKey)
  })

  it('모르는 필드와 모르는 내용 종류는 거부하지 않는다(필드를 추가하는 방식의 변경)', () => {
    const body = fromCbor(makeChange(dev, base).body) as Record<string, unknown>
    const s = seal('chg', { ...body, future: [1, 2], k: 'reaction', x: { emoji: 1 } }, dev)
    const c = readChange(s.raw).change
    expect(c.payload).toEqual({ k: 'other', kind: 'reaction' })
    // 체인에는 그대로 이어진다
    const chain = new DocChain(base.ws, DOC)
    expect(chain.accept(s.raw, { checkWrite() {}, checkTip() {}, canSnapshot: () => false, hashAt: () => undefined }, 0).status).toBe('applied')
  })

  it('모르는 형식 버전: SYNC-0107', () => {
    const body = fromCbor(makeChange(dev, base).body) as Record<string, unknown>
    expect(code(() => readChange(seal('chg', { ...body, v: 2 }, dev).raw))).toBe('SYNC-0107')
  })

  it('필드가 없거나 모양이 틀리면: SYNC-0111', () => {
    const body = fromCbor(makeChange(dev, base).body) as Record<string, unknown>
    const broken: Record<string, unknown>[] = [
      { ...body, w: new Uint8Array(15) },
      { ...body, n: 0 },
      { ...body, n: 2 }, // 첫 변경이 아닌데 직전 해시가 없다
      { ...body, p: seed('x') }, // 첫 변경인데 직전 해시가 있다
      { ...body, m: -1 },
      { ...body, m: 1.5 },
      { ...body, s: id16('ch') }, // 채널 문서인데 채널 위치가 없다
      { ...body, x: 0 }, // clientID 0
      { ...body, k: 'y', x: new Uint8Array(0) },
      { ...body, t: 'adm' },
    ]
    for (const b of broken) expect(code(() => readChange(seal('chg', b, dev).raw))).toBe('SYNC-0111')
    const { d: _d, ...noDev } = body
    expect(code(() => readChange(seal('chg', noDev, dev).raw))).toBe('SYNC-0111')
  })
})

describe('문서 체인', () => {
  it('서명된 변경을 순서대로 받고, 다시 받은 것은 건너뛴다', () => {
    const w = world()
    const a = writer(w.admin.dev, w.ws, DOC)
    const chain = new DocChain(w.ws, DOC)
    const c1 = a.write(1, { k: 'cid', id: 77 })
    const c2 = a.write(1)
    expect(chain.accept(c1.raw, w.members, 1000).status).toBe('applied')
    expect(chain.accept(c2.raw, w.members, 1000).status).toBe('applied')
    expect(chain.accept(c1.raw, w.members, 1000).status).toBe('dup')
    expect([...chain.declared(w.admin.dev.publicKey)]).toEqual([77])
    expect([...chain.tips().values()]).toEqual([{ seq: 2, hash: c2.hash }])
  })

  it('서명 불일치: SYNC-0101', () => {
    const w = world()
    const c = writer(w.admin.dev, w.ws, DOC).write(1)
    expect(code(() => new DocChain(w.ws, DOC).accept(tamperSig(c), w.members, 0))).toBe('SYNC-0101')
    // 다른 기기의 키를 본문에 적은 변경
    const other = signerFromSeed(seed('other'))
    const body = fromCbor(c.body) as Record<string, unknown>
    const forged = seal('chg', { ...body, d: w.admin.dev.publicKey }, other)
    expect(code(() => new DocChain(w.ws, DOC).accept(forged.raw, w.members, 0))).toBe('SYNC-0101')
  })

  it('일련번호 건너뜀: SYNC-0103, 직전 해시 다름: SYNC-0102', () => {
    const w = world()
    const a = writer(w.admin.dev, w.ws, DOC)
    const chain = new DocChain(w.ws, DOC)
    const c1 = a.write(1)
    a.write(1)
    const c3 = a.write(1)
    chain.accept(c1.raw, w.members, 0)
    expect(code(() => chain.accept(c3.raw, w.members, 0))).toBe('SYNC-0103')
    const wrongPrev = makeChange(w.admin.dev, { ws: w.ws, doc: DOC, seq: 2, prev: seed('elsewhere'), m: 1, clock: 2, payload: { k: 'y', update: new Uint8Array([1]) } })
    expect(code(() => chain.accept(wrongPrev.raw, w.members, 0))).toBe('SYNC-0102')
  })

  it('같은 일련번호에 다른 해시: SYNC-0108, 그 기기를 위조로 표시한다', () => {
    const w = world()
    const a = writer(w.admin.dev, w.ws, DOC)
    const chain = new DocChain(w.ws, DOC)
    const c1 = a.write(1)
    chain.accept(c1.raw, w.members, 0)
    a.rewind(undefined, 0)
    const again = a.write(1, { k: 'y', update: new Uint8Array([42]) })
    expect(code(() => chain.accept(again.raw, w.members, 0))).toBe('SYNC-0108')
    expect(chain.forged.size).toBe(1)
  })

  it('다른 문서나 다른 워크스페이스의 변경: SYNC-0111', () => {
    const w = world()
    const c = writer(w.admin.dev, w.ws, id16('other-doc')).write(1)
    expect(code(() => new DocChain(w.ws, DOC).accept(c.raw, w.members, 0))).toBe('SYNC-0111')
  })

  it('clientID 중복 선언: SYNC-0109. 같은 기기가 다시 선언해도 받지 않는다', () => {
    const w = world()
    const b = w.join('b')
    const chain = new DocChain(w.ws, DOC)
    const wa = writer(w.admin.dev, w.ws, DOC)
    const wb = writer(b.dev, w.ws, DOC)
    chain.accept(wa.write(1, { k: 'cid', id: 5 }).raw, w.members, 0)
    expect(code(() => chain.accept(wb.write(1, { k: 'cid', id: 5 }).raw, w.members, 0))).toBe('SYNC-0109')
    expect(code(() => chain.accept(wa.write(1, { k: 'cid', id: 5 }).raw, w.members, 0))).toBe('SYNC-0109')
    // 창마다 다른 값을 선언하는 것은 된다
    wa.rewind(wa.out[0], 1)
    chain.accept(wa.write(1, { k: 'cid', id: 6 }).raw, w.members, 0)
    expect([...chain.declared(w.admin.dev.publicKey)].sort()).toEqual([5, 6])
  })

  it('보관한 변경으로 체인을 다시 확인해 어긋난 위치를 알려 준다', () => {
    const w = world()
    const a = writer(w.admin.dev, w.ws, DOC)
    const raws = [a.write(1), a.write(1), a.write(1), a.write(1)].map((s) => s.raw)
    expect(verifyChain(w.ws, DOC, raws, w.members)).toEqual({ ok: true, checked: 4, failures: [] })
    const damaged = [raws[0], tamperSig(a.out[1]), raws[2], raws[3]]
    const report = verifyChain(w.ws, DOC, damaged)
    expect(report.ok).toBe(false)
    expect(report.failures.map((f) => [f.index, f.code])).toEqual([
      [1, 'SYNC-0101'],
      [2, 'SYNC-0103'],
      [3, 'SYNC-0103'],
    ])
  })
})

describe('권한 판단', () => {
  it('등록 기록이 없는 기기: SYNC-0113. 등록 기록을 받으면 통과한다', () => {
    const w = world()
    const b = person('b')
    const c = writer(b.dev, w.ws, DOC).write(1)
    const chain = new DocChain(w.ws, DOC)
    expect(code(() => chain.accept(c.raw, w.members, 0))).toBe('SYNC-0113')
    w.members.addReg(w.regOf(b).raw)
    expect(chain.accept(c.raw, w.members, 0).status).toBe('applied')
  })

  it('가진 관리 기록보다 뒤의 위치: SYNC-0110', () => {
    const w = world()
    const c = writer(w.admin.dev, w.ws, DOC).write(2)
    expect(code(() => new DocChain(w.ws, DOC).accept(c.raw, w.members, 0))).toBe('SYNC-0110')
  })

  it('읽기 전용 사용자의 변경: SYNC-0106. 역할이 오르면 새 위치를 적은 변경부터 받는다', () => {
    const w = world()
    const b = w.join('b')
    const chain = new DocChain(w.ws, DOC)
    const wb = writer(b.dev, w.ws, DOC)
    const c1 = wb.write(1)
    chain.accept(c1.raw, w.members, 0)
    const caps: Cap[] = [[b.dev.publicKey, DOC, 1, c1.hash]]
    w.adm(w.admin.dev, { k: 'role', u: b.user.publicKey, role: 'readonly', caps }) // 위치 2
    expect(code(() => chain.accept(wb.draft({ m: 2 }).raw, w.members, 0))).toBe('SYNC-0106')
    // 예전 위치를 적어 계속 쓰는 것은 마지막 인정 변경으로 막는다
    expect(code(() => chain.accept(wb.draft({ m: 1 }).raw, w.members, 0))).toBe('SYNC-0105')
    w.adm(w.admin.dev, { k: 'role', u: b.user.publicKey, role: 'member' }) // 위치 3
    expect(code(() => chain.accept(wb.draft({ m: 2 }).raw, w.members, 0))).toBe('SYNC-0106')
    expect(chain.accept(wb.write(3).raw, w.members, 0).status).toBe('applied')
  })

  it('폐기된 기기: 인정된 변경까지만 받는다. 폐기를 모르고 쓴 변경은 SYNC-0105', () => {
    const w = world()
    const b = w.join('b')
    const wb = writer(b.dev, w.ws, DOC)
    const c1 = wb.write(1)
    const c2 = wb.write(1)
    const c3 = wb.write(1) // 관리자에게 도달하지 않은 변경
    w.adm(w.admin.dev, { k: 'revoke', dev: b.dev.publicKey, caps: [[b.dev.publicKey, DOC, 2, c2.hash]] })
    // 기록을 처음부터 받는 새 기기도 같은 결론을 낸다
    const chain = new DocChain(w.ws, DOC)
    expect(chain.accept(c1.raw, w.members, 0).status).toBe('applied')
    expect(chain.accept(c2.raw, w.members, 0).status).toBe('applied')
    expect(code(() => chain.accept(c3.raw, w.members, 0))).toBe('SYNC-0105')
    // 폐기 뒤의 위치를 적으면 역할로 거부된다
    expect(code(() => chain.accept(wb.draft({ seq: 3, prev: c2.hash, m: 2 }).raw, w.members, 0))).toBe('SYNC-0106')
    // 목록에 없는 문서는 인정된 변경이 없다
    const other = writer(b.dev, w.ws, id16('doc2')).write(1)
    expect(code(() => new DocChain(w.ws, id16('doc2')).accept(other.raw, w.members, 0))).toBe('SYNC-0105')
  })

  it('인정된 일련번호에 다른 해시의 변경을 내밀면: SYNC-0105', () => {
    const w = world()
    const b = w.join('b')
    const wb = writer(b.dev, w.ws, DOC)
    const c1 = wb.write(1)
    w.adm(w.admin.dev, { k: 'revoke', dev: b.dev.publicKey, caps: [[b.dev.publicKey, DOC, 1, c1.hash]] })
    wb.rewind(undefined, 0)
    const other = wb.write(1, { k: 'y', update: new Uint8Array([7]) })
    expect(code(() => new DocChain(w.ws, DOC).accept(other.raw, w.members, 0))).toBe('SYNC-0105')
  })

  it('내보낸 사용자: 새 기기를 등록해도 쓸 수 없다', () => {
    const w = world()
    const b = w.join('b')
    w.adm(w.admin.dev, { k: 'remove', u: b.user.publicKey })
    const dev2 = signerFromSeed(seed('b-second'))
    w.members.addReg(makeReg(dev2, { ws: w.ws, e: x25519Public(seed('e2')), user: b.user.publicKey, name: 'b', a: 2, auth: ['r', bind(b, dev2)] }).raw)
    const w2 = writer(dev2, w.ws, DOC)
    expect(code(() => new DocChain(w.ws, DOC).accept(w2.draft({ m: 2 }).raw, w.members, 0))).toBe('SYNC-0106')
    expect(code(() => new DocChain(w.ws, DOC).accept(w2.draft({ m: 1 }).raw, w.members, 0))).toBe('SYNC-0105')
    expect(w.members.roleOf(b.user.publicKey)).toBeUndefined()
  })
})

describe('멤버 목록: 등록', () => {
  it('그룹 암호를 아는 기기는 스스로 등록하고 멤버 역할을 받는다. 받은 순서와 무관하다', () => {
    const w = world()
    const b = w.join('b')
    const c = w.join('c')
    expect(w.members.device(b.dev.publicKey)?.user).toBe(Buffer.from(b.user.publicKey).toString('hex'))
    expect(w.members.roleOf(b.user.publicKey)).toBe('member')
    expect(w.members.roleOf(w.admin.user.publicKey)).toBe('admin')
    // 다른 순서로 받은 기기도 같은 상태가 된다
    const other = new Members(w.ws)
    other.addReg(c.reg.raw)
    other.addReg(b.reg.raw)
    expect(other.device(b.dev.publicKey)).toBeUndefined() // 생성 기록을 받기 전
    for (const r of w.members.records()) other.addAdmin(r)
    expect(other.device(b.dev.publicKey)?.user).toBe(w.members.device(b.dev.publicKey)?.user)
    expect(other.addReg(b.reg.raw)).toBe('dup')
  })

  it('암호가 틀리거나 가입 확인이 없는 등록은 유효하지 않다', () => {
    const w = world()
    const wrong = w.join('wrong', '틀린암호')
    const none = w.join('none', null)
    expect(w.members.device(wrong.dev.publicKey)).toBeUndefined()
    expect(w.members.why(wrong.dev.publicKey)).toBe('not-valid')
    expect(w.members.device(none.dev.publicKey)).toBeUndefined()
    expect(w.members.why(person('stranger').dev.publicKey)).toBe('no-reg')
    expect(w.members.roleOf(wrong.user.publicKey)).toBeUndefined()
  })

  it('등록 기록의 서명 불일치: MEMBER-0101, 기기 묶기 서명 불일치: MEMBER-0106', () => {
    const w = world()
    const b = person('b')
    expect(code(() => w.members.addReg(tamperSig(w.regOf(b))))).toBe('MEMBER-0101')
    // 남의 복구 키를 자기 것이라고 적은 등록
    const c = person('c')
    const stolen = w.regOf(b, '사내암호', { user: c.user.publicKey })
    expect(code(() => w.members.addReg(stolen.raw))).toBe('MEMBER-0106')
  })

  it('기존 기기가 새 기기를 보증한다. 보증한 기기가 폐기되면 관리자가 인정한 등록만 남는다', () => {
    const w = world()
    const b = w.join('b')
    const add = (name: string) => {
      const dev = signerFromSeed(seed(name))
      const reg = makeReg(dev, { ws: w.ws, e: x25519Public(seed(name)), user: b.user.publicKey, name: 'b', a: 1, auth: ['d', b.dev.publicKey, b.dev.sign(bindInput(dev.publicKey))] })
      w.members.addReg(reg.raw)
      return { dev, reg }
    }
    const laptop = add('b-laptop')
    const phone = add('b-phone')
    expect(w.members.device(laptop.dev.publicKey)?.user).toBe(w.members.device(b.dev.publicKey)?.user)
    w.adm(w.admin.dev, { k: 'ack', regs: [laptop.reg.hash] })
    w.adm(w.admin.dev, { k: 'revoke', dev: b.dev.publicKey })
    expect(w.members.device(laptop.dev.publicKey)).toBeDefined()
    expect(w.members.device(phone.dev.publicKey)).toBeUndefined() // 훔친 기기로 만든 등록일 수 있다
    // 다른 사용자의 기기가 보증한 등록은 처음부터 유효하지 않다
    const c = w.join('c')
    const dev = signerFromSeed(seed('x'))
    w.members.addReg(makeReg(dev, { ws: w.ws, e: x25519Public(seed('x')), user: b.user.publicKey, name: 'x', a: 1, auth: ['d', c.dev.publicKey, c.dev.sign(bindInput(dev.publicKey))] }).raw)
    expect(w.members.device(dev.publicKey)).toBeUndefined()
  })

  it('가입 암호를 바꾸면 옛 암호의 등록은 관리자가 인정한 것만 남는다', () => {
    const w = world('옛암호')
    const before = w.join('before', '옛암호')
    const unseen = w.regOf(person('unseen'), '옛암호') // 관리자가 보지 못한 등록
    w.adm(w.admin.dev, { k: 'admission', adm: admissionOf('새암호', SALT, PARAMS), acked: [before.reg.hash] })
    w.members.addReg(unseen.raw)
    expect(w.members.device(before.dev.publicKey)).toBeDefined() // 이미 등록된 기기는 새 암호가 필요 없다
    expect(w.members.device(person('unseen').dev.publicKey)).toBeUndefined()
    const after = w.join('after', '새암호')
    expect(w.members.device(after.dev.publicKey)).toBeDefined()
  })
})

describe('멤버 목록: 관리 기록', () => {
  it('ID가 만든 기기와 맞지 않는 생성 기록: MEMBER-0108', () => {
    const w = world()
    const intruder = person('intruder')
    const fake = makeAdmin(intruder.dev, {
      ws: w.ws,
      seq: 1,
      prev: null,
      action: { k: 'create', nonce: w.nonce, name: '팀', u: intruder.user.publicKey, un: 'x', e: x25519Public(seed('i')), bind: bind(intruder) },
    })
    expect(code(() => new Members(w.ws).addAdmin(fake.raw))).toBe('MEMBER-0108')
    // 가진 체인에 다른 생성 기록을 들이밀어도 바뀌지 않는다
    expect(code(() => w.members.addAdmin(fake.raw))).toBe('MEMBER-0104')
  })

  it('생성 기록의 기기 묶기 서명 불일치: MEMBER-0106', () => {
    const a = person('a')
    const nonce = id16('n')
    const ws = workspaceId(a.dev.publicKey, nonce)
    const rec = makeAdmin(a.dev, { ws, seq: 1, prev: null, action: { k: 'create', nonce, name: '팀', u: person('b').user.publicKey, un: 'x', e: x25519Public(seed('i')), bind: bind(a) } })
    expect(code(() => new Members(ws).addAdmin(rec.raw))).toBe('MEMBER-0106')
  })

  it('관리자 기기가 아닌 기기가 쓴 기록: MEMBER-0102. 자가 등록으로는 역할을 올릴 수 없다', () => {
    const w = world()
    const b = w.join('b')
    expect(code(() => w.members.addAdmin(w.draft(b.dev, { k: 'role', u: b.user.publicKey, role: 'admin' }).raw))).toBe('MEMBER-0102')
    expect(code(() => w.members.addAdmin(w.draft(b.dev, { k: 'takeover' }).raw))).toBe('MEMBER-0102')
    expect(w.members.roleOf(b.user.publicKey)).toBe('member')
  })

  it('서명 불일치: MEMBER-0101, 형식 오류: MEMBER-0103, 모르는 버전: MEMBER-0109, 모르는 종류: MEMBER-0111', () => {
    const w = world()
    const rec = w.draft(w.admin.dev, { k: 'backup', dev: null })
    expect(code(() => w.members.addAdmin(tamperSig(rec)))).toBe('MEMBER-0101')
    const body = fromCbor(rec.body) as Record<string, unknown>
    const re = (b: Record<string, unknown>) => seal('adm', b, w.admin.dev).raw
    expect(code(() => w.members.addAdmin(re({ ...body, x: { dev: new Uint8Array(3) } })))).toBe('MEMBER-0103')
    expect(code(() => w.members.addAdmin(re({ ...body, w: id16('other-ws') })))).toBe('MEMBER-0103')
    expect(code(() => w.members.addAdmin(re({ ...body, s: id16('ch') })))).toBe('MEMBER-0103')
    expect(code(() => w.members.addAdmin(re({ ...body, v: 9 })))).toBe('MEMBER-0109')
    expect(code(() => w.members.addAdmin(re({ ...body, k: 'future-kind' })))).toBe('MEMBER-0111')
    expect(code(() => w.members.addReg(seal('reg', { v: 1, t: 'reg', w: w.ws, d: w.admin.dev.publicKey }, w.admin.dev).raw))).toBe('MEMBER-0103')
  })

  it('일련번호 건너뜀: MEMBER-0105, 직전 해시 다름: MEMBER-0104', () => {
    const w = world()
    const skip = makeAdmin(w.admin.dev, { ws: w.ws, seq: 3, prev: seed('x'), action: { k: 'backup', dev: null } })
    expect(code(() => w.members.addAdmin(skip.raw))).toBe('MEMBER-0105')
    const wrong = makeAdmin(w.admin.dev, { ws: w.ws, seq: 2, prev: seed('x'), action: { k: 'backup', dev: null } })
    expect(reason(() => w.members.addAdmin(wrong.raw))).toBe('prev')
    // 관리자 기기가 같은 자리에 다른 기록을 또 쓰면(로컬 상태 손실 후 키 재사용) 먼저 받은 것이 남는다
    w.adm(w.admin.dev, { k: 'backup', dev: null })
    const fork = w.draft(w.admin.dev, { k: 'ack', regs: [] }, 1)
    expect(code(() => w.members.addAdmin(fork.raw))).toBe('MEMBER-0104')
    expect(w.members.addAdmin(w.log[1].raw).status).toBe('dup')
  })

  it('대상이 올바르지 않은 기록: MEMBER-0107', () => {
    const w = world()
    const b = w.join('b')
    const c = w.join('c')
    const tries: AdminAction[] = [
      { k: 'remove', u: w.admin.user.publicKey }, // 관리자 자신
      { k: 'role', u: w.admin.user.publicKey, role: 'member' },
      { k: 'revoke', dev: w.admin.dev.publicKey },
      { k: 'revoke', dev: b.dev.publicKey, caps: [[c.dev.publicKey, DOC, 1, seed('h')]] }, // 다른 기기의 목록
      { k: 'recovery', users: [b.user.publicKey, c.user.publicKey] }, // 3명이 아님
      { k: 'recovery', users: [b.user.publicKey, b.user.publicKey, c.user.publicKey] },
      { k: 'transfer', dev: b.dev.publicKey }, // 관리자 역할이 아닌 사용자의 기기
      { k: 'rekey', epoch: 5, keys: [] },
      { k: 'add', u: b.user.publicKey }, // 채널에만 쓰는 종류
    ]
    for (const action of tries) expect([action.k, code(() => w.members.addAdmin(w.draft(w.admin.dev, action).raw))]).toEqual([action.k, 'MEMBER-0107'])
    expect(w.members.length).toBe(1)
  })

  it('가리키는 기기의 등록 기록이 아직 없으면: MEMBER-0110. 받은 뒤 다시 적용한다', () => {
    const w = world()
    const b = person('b')
    const rec = w.draft(w.admin.dev, { k: 'backup', dev: b.dev.publicKey })
    expect(code(() => w.members.addAdmin(rec.raw))).toBe('MEMBER-0110')
    w.members.addReg(w.regOf(b).raw)
    expect(w.members.addAdmin(rec.raw).status).toBe('added')
  })

  it('이양: 관리자 역할인 사용자의 기기로 넘기면 그 기기만 관리 기록을 쓴다', () => {
    const w = world()
    const b = w.join('b')
    w.adm(w.admin.dev, { k: 'role', u: b.user.publicKey, role: 'admin' })
    w.adm(w.admin.dev, { k: 'transfer', dev: b.dev.publicKey })
    expect(code(() => w.members.addAdmin(w.draft(w.admin.dev, { k: 'backup', dev: null }).raw))).toBe('MEMBER-0102')
    w.adm(b.dev, { k: 'backup', dev: w.admin.dev.publicKey })
    expect(w.members.canSnapshot(b.dev.publicKey, 4)).toBe(true)
    expect(w.members.canSnapshot(w.admin.dev.publicKey, 4)).toBe(true) // 예비 관리자 기기
    // 관리자 기기를 넘긴 뒤에도 관리자 역할이므로 스냅샷은 만든다. 역할을 받기 전의 b, 멤버로 내려간 뒤의 b는 못 한다
    expect(w.members.canSnapshot(w.admin.dev.publicKey, 3)).toBe(true)
    expect(w.members.canSnapshot(b.dev.publicKey, 1)).toBe(false)
    w.adm(b.dev, { k: 'role', u: w.admin.user.publicKey, role: 'member' })
    expect(w.members.canSnapshot(w.admin.dev.publicKey, w.members.length)).toBe(true) // 여전히 예비 관리자 기기
    w.adm(b.dev, { k: 'backup', dev: null })
    expect(w.members.canSnapshot(w.admin.dev.publicKey, w.members.length)).toBe(false)
  })

  it('인수: 예비 관리자 기기가 이어받고, 옛 관리자 기기가 그 뒤에 쓴 기록은 버린다', () => {
    const w = world()
    const b = w.join('b')
    const c = w.join('c')
    w.adm(w.admin.dev, { k: 'backup', dev: b.dev.publicKey }) // 위치 2
    // 옛 관리자 기기는 인수를 모른 채 두 기록을 더 썼다
    const old3 = w.adm(w.admin.dev, { k: 'role', u: c.user.publicKey, role: 'readonly' })
    w.adm(w.admin.dev, { k: 'ack', regs: [] })
    expect(w.members.length).toBe(4)
    // 예비 기기의 인수 기록은 위치 2를 마지막으로 인정한다
    const takeover = w.draft(b.dev, { k: 'takeover' }, 2)
    expect(w.members.addAdmin(takeover.raw)).toEqual({ status: 'replaced', discarded: 2 })
    expect(w.members.length).toBe(3)
    expect(w.members.roleOf(c.user.publicKey)).toBe('member') // 버려진 기록의 효과는 없다
    expect(w.members.roleOf(b.user.publicKey)).toBe('admin')
    // 인수를 먼저 받은 기기는 옛 기록을 받지 않는다
    expect(reason(() => w.members.addAdmin(old3.raw))).toBe('fork')
    // 옛 관리자 기기는 더 쓸 수 없다
    const late = makeAdmin(w.admin.dev, { ws: w.ws, seq: 4, prev: takeover.hash, action: { k: 'backup', dev: null } })
    expect(code(() => w.members.addAdmin(late.raw))).toBe('MEMBER-0102')
  })

  it('복구: 복구 담당 멤버 3명 중 2명의 동의로 새 관리자 기기를 지정한다', () => {
    const w = world()
    const [b, c, d, e] = ['b', 'c', 'd', 'e'].map((n) => w.join(n))
    w.adm(w.admin.dev, { k: 'recovery', users: [b.user.publicKey, c.user.publicKey, d.user.publicKey] })
    const prev = w.log[1].hash
    const co = (p: Person, seq = 3, newAdmin = e.dev.publicKey): [Uint8Array, Uint8Array] => [p.dev.publicKey, p.dev.sign(recoverInput(w.ws, seq, prev, newAdmin))]
    const rec = (cos: [Uint8Array, Uint8Array][]) => w.draft(e.dev, { k: 'recover', co: cos })
    expect(reason(() => w.members.addAdmin(rec([co(b)]).raw))).toBe('co-count')
    expect(reason(() => w.members.addAdmin(rec([co(b), co(b)]).raw))).toBe('co-count') // 같은 사람 둘
    expect(reason(() => w.members.addAdmin(rec([co(b), co(e)]).raw))).toBe('co-not-recovery')
    // 다른 기기를 관리자로 세우는 데 동의한 서명을 가져다 쓸 수 없다
    expect(code(() => w.members.addAdmin(rec([co(b), co(c, 3, b.dev.publicKey)]).raw))).toBe('MEMBER-0101')
    expect(w.members.addAdmin(rec([co(b), co(c)]).raw).status).toBe('added')
    expect(w.members.latest()?.adminDev).toBe(Buffer.from(e.dev.publicKey).toString('hex'))
    expect(w.members.roleOf(e.user.publicKey)).toBe('admin')
  })
})

describe('비공개 채널', () => {
  function channelWorld() {
    const w = world()
    const b = w.join('b')
    const c = w.join('c')
    const d = w.join('d')
    const nonce = id16('ch-nonce')
    const id = channelId(b.dev.publicKey, nonce)
    const ch = new Channel(w.members, id)
    const log: Sealed[] = []
    const draft = (signer: Signer, action: AdminAction, at = log.length) => makeAdmin(signer, { ws: w.ws, scope: id, seq: at + 1, prev: at === 0 ? null : log[at - 1].hash, action })
    const adm = (signer: Signer, action: AdminAction) => {
      const s = draft(signer, action)
      ch.add(s.raw)
      log.push(s)
      return s
    }
    adm(b.dev, { k: 'open', nonce, users: [c.user.publicKey] })
    return { ...w, wsAdm: w.adm, b, c, d, id, nonce, ch, draft, adm }
  }

  it('채널 멤버만 쓴다. 채널 밖의 멤버: SYNC-0106', () => {
    const w = channelWorld()
    const chain = new DocChain(w.ws, DOC, w.id)
    expect(chain.accept(writer(w.c.dev, w.ws, DOC, w.id).write(1, undefined, 1).raw, w.ch, 0).status).toBe('applied')
    const outsider = writer(w.d.dev, w.ws, DOC, w.id)
    expect(code(() => chain.accept(outsider.draft({ sm: 1 }).raw, w.ch, 0))).toBe('SYNC-0106')
    expect(code(() => chain.accept(outsider.draft({ sm: 2 }).raw, w.ch, 0))).toBe('SYNC-0110')
    w.adm(w.b.dev, { k: 'add', u: w.d.user.publicKey })
    expect(chain.accept(outsider.write(1, undefined, 2).raw, w.ch, 0).status).toBe('applied')
    // 채널 문서가 아닌 체인에 채널 변경을 넣을 수 없다
    expect(code(() => new DocChain(w.ws, DOC).accept(outsider.out[0].raw, w.members, 0))).toBe('SYNC-0111')
  })

  it('채널에서 내보내면 채널 안의 마지막 인정 변경까지만 받는다: SYNC-0105', () => {
    const w = channelWorld()
    const wc = writer(w.c.dev, w.ws, DOC, w.id)
    const c1 = wc.write(1, undefined, 1)
    const c2 = wc.write(1, undefined, 1)
    w.adm(w.b.dev, { k: 'remove', u: w.c.user.publicKey, caps: [[w.c.dev.publicKey, DOC, 1, c1.hash]] })
    const chain = new DocChain(w.ws, DOC, w.id)
    chain.accept(c1.raw, w.ch, 0)
    expect(code(() => chain.accept(c2.raw, w.ch, 0))).toBe('SYNC-0105')
    expect(code(() => chain.accept(wc.draft({ seq: 2, prev: c1.hash, sm: 2 }).raw, w.ch, 0))).toBe('SYNC-0106')
  })

  it('채널 관리자가 빠지면 남은 사용자 중 가장 먼저 들어온 사용자의 기기가 이어받는다', () => {
    const w = channelWorld()
    w.adm(w.b.dev, { k: 'add', u: w.d.user.publicKey })
    // 관리자가 있는 동안에는 이어받을 수 없다
    expect(reason(() => w.ch.add(w.draft(w.c.dev, { k: 'succeed' }).raw))).toBe('admin-present')
    w.wsAdm(w.admin.dev, { k: 'revoke', dev: w.b.dev.publicKey }) // 채널 관리자의 기기가 워크스페이스에서 폐기됨
    expect(reason(() => w.ch.add(w.draft(w.d.dev, { k: 'succeed' }).raw))).toBe('not-successor')
    expect(w.ch.add(w.draft(w.c.dev, { k: 'succeed' }).raw).status).toBe('added')
    expect(w.ch.canSnapshot(w.c.dev.publicKey, 3)).toBe(true)
    expect(w.ch.canSnapshot(w.b.dev.publicKey, 3)).toBe(false)
  })

  it('채널 ID가 만든 기기와 맞지 않으면: MEMBER-0108. 채널 관리자가 아닌 기기의 기록: MEMBER-0102', () => {
    const w = channelWorld()
    const other = new Channel(w.members, w.id)
    const fake = makeAdmin(w.c.dev, { ws: w.ws, scope: w.id, seq: 1, prev: null, action: { k: 'open', nonce: w.nonce, users: [] } })
    expect(code(() => other.add(fake.raw))).toBe('MEMBER-0108')
    expect(code(() => w.ch.add(w.draft(w.c.dev, { k: 'add', u: w.d.user.publicKey }).raw))).toBe('MEMBER-0102')
    expect(code(() => w.ch.add(w.draft(w.b.dev, { k: 'backup', dev: null }).raw))).toBe('MEMBER-0107')
  })
})

describe('스냅샷', () => {
  function withDoc() {
    const w = world()
    const b = w.join('b')
    const wa = writer(w.admin.dev, w.ws, DOC)
    const wb = writer(b.dev, w.ws, DOC)
    const chain = new DocChain(w.ws, DOC)
    chain.accept(wa.write(1, { k: 'cid', id: 11 }).raw, w.members, 5000)
    chain.accept(wa.write(1).raw, w.members, 5000)
    chain.accept(wb.write(1, { k: 'cid', id: 22 }).raw, w.members, 6000)
    const tips = [...chain.tips()].map(([d, t]) => [Buffer.from(d, 'hex'), t.seq, t.hash!] as [Uint8Array, number, Uint8Array])
    const cids = chain.declarations().map(([id, d, at]) => [id, Buffer.from(d, 'hex'), at] as [number, Uint8Array, number])
    const input = { ws: w.ws, doc: DOC, m: 1, mh: w.members.hashAt(1)!, tips, cids, kind: 'y', state: new Uint8Array([1, 2, 3]), at: 7000 }
    return { ...w, b, wa, wb, input }
  }

  it('관리자 기기가 만든 스냅샷에서 체인을 이어받는다', () => {
    const w = withDoc()
    const snap = readSnapshot(makeSnapshot(w.admin.dev, w.input).raw, w.members)
    expect(snap.state).toEqual(new Uint8Array([1, 2, 3]))
    const chain = DocChain.fromSnapshot(snap)
    expect([...chain.declared(w.b.dev.publicKey)]).toEqual([22])
    // 스냅샷에 담긴 변경은 다시 받아도 건너뛰고, 그 뒤의 변경은 이어진다
    expect(chain.accept(w.wa.out[0].raw, w.members, 0).status).toBe('dup')
    expect(chain.accept(w.wa.write(1).raw, w.members, 0).status).toBe('applied')
    // 스냅샷에 담긴 선언과 겹치는 clientID는 받지 않는다
    expect(code(() => chain.accept(w.wb.write(1, { k: 'cid', id: 11 }).raw, w.members, 0))).toBe('SYNC-0109')
  })

  it('서명 불일치: SYNC-0201, 관리자·예비 관리자 기기가 아님: SYNC-0202', () => {
    const w = withDoc()
    expect(code(() => readSnapshot(tamperSig(makeSnapshot(w.admin.dev, w.input)), w.members))).toBe('SYNC-0201')
    expect(code(() => readSnapshot(makeSnapshot(w.b.dev, w.input).raw, w.members))).toBe('SYNC-0202')
  })

  it('가리키는 관리 기록이 다르면: SYNC-0203, 아직 없는 위치면: SYNC-0110', () => {
    const w = withDoc()
    expect(code(() => readSnapshot(makeSnapshot(w.admin.dev, { ...w.input, mh: seed('other-branch') }).raw, w.members))).toBe('SYNC-0203')
    expect(code(() => readSnapshot(makeSnapshot(w.admin.dev, { ...w.input, m: 9 }).raw, w.members))).toBe('SYNC-0110')
  })

  it('형식 오류: SYNC-0111, 모르는 버전: SYNC-0107', () => {
    const w = withDoc()
    const body = fromCbor(makeSnapshot(w.admin.dev, w.input).body) as Record<string, unknown>
    expect(code(() => readSnapshot(seal('snap', { ...body, tips: [[1, 2, 3]] }, w.admin.dev).raw, w.members))).toBe('SYNC-0111')
    expect(code(() => readSnapshot(seal('snap', { ...body, v: 2 }, w.admin.dev).raw, w.members))).toBe('SYNC-0107')
  })

  it('SYNC-0204 스냅샷을 더 받으면 기기마다 더 뒤의 끝이 남고, 가진 변경과 해시가 다르면 받지 않는다', () => {
    const w = withDoc()
    const snap = readSnapshot(makeSnapshot(w.admin.dev, w.input).raw, w.members)
    // 낱개 변경을 다 가진 체인: 스냅샷에 담긴 데까지가 바탕이 되고 그 뒤의 변경은 남는다
    const full = new DocChain(w.ws, DOC)
    for (const c of [...w.wa.out, ...w.wb.out]) full.accept(c.raw, w.members, 0)
    const later = w.wa.write(1)
    full.accept(later.raw, w.members, 0)
    const raised = full.absorb(snap)
    expect([...raised.values()].sort()).toEqual([1, 2])
    expect(full.bases().get(Buffer.from(w.admin.dev.publicKey).toString('hex'))).toBe(2)
    expect(full.tips().get(Buffer.from(w.admin.dev.publicKey).toString('hex'))).toMatchObject({ seq: 3 })
    expect(full.accept(later.raw, w.members, 0).status).toBe('dup')
    expect(full.accept(w.wa.write(1).raw, w.members, 0).status).toBe('applied')
    // 같은 스냅샷을 또 받으면 올라가는 끝이 없다
    expect(full.absorb(snap).size).toBe(0)
    // 뒤처진 체인은 스냅샷의 끝으로 건너뛴다. 두 스냅샷은 기기마다 더 뒤의 것이 남는다
    const behind = new DocChain(w.ws, DOC)
    behind.accept(w.wa.out[0].raw, w.members, 0)
    behind.absorb(snap)
    const newer = { ...snap, tips: snap.tips.map(([d, seq, h]) => (Buffer.from(d).equals(Buffer.from(w.b.dev.publicKey)) ? [d, seq + 4, seed('b-5')] : [d, seq, h]) as [Uint8Array, number, Uint8Array]) }
    behind.absorb(newer)
    expect(behind.bases().get(Buffer.from(w.b.dev.publicKey).toString('hex'))).toBe(5)
    expect(behind.bases().get(Buffer.from(w.admin.dev.publicKey).toString('hex'))).toBe(2)
    // 가진 변경과 같은 번호에서 해시가 다르다
    const forked = { ...snap, tips: snap.tips.map(([d, seq]) => [d, seq, seed('다른 변경')] as [Uint8Array, number, Uint8Array]) }
    const mine = new DocChain(w.ws, DOC)
    for (const c of [...w.wa.out.slice(0, 2), ...w.wb.out]) mine.accept(c.raw, w.members, 0)
    const before = JSON.stringify([...mine.tips()])
    expect(code(() => mine.absorb(forked))).toBe('SYNC-0204')
    expect(JSON.stringify([...mine.tips()])).toBe(before)
    // 같은 clientID를 다른 기기의 선언으로 적었다
    expect(code(() => mine.absorb({ ...snap, cids: [[11, w.b.dev.publicKey, 1]] }))).toBe('SYNC-0204')
  })

  it('내용을 잠근 스냅샷은 그 자리에서만 풀린다', () => {
    const w = withDoc()
    const key = seed('ws-key')
    const head = { ws: w.ws, doc: DOC, scope: undefined, dev: w.admin.dev.publicKey, m: 1, at: 7000 }
    const plain = new Uint8Array([9, 8, 7, 6])
    const snap = readSnapshot(makeSnapshot(w.admin.dev, { ...w.input, state: sealSnapState(key, plain, head), ep: 3 }).raw, w.members)
    expect(snap.ep).toBe(3)
    expect(openSnapState(key, snap)).toEqual(plain)
    expect(openSnapState(seed('other-key'), snap)).toBeUndefined()
    expect(openSnapState(key, { ...snap, at: 7001 })).toBeUndefined()
    expect(openSnapState(key, { ...snap, doc: id16('other') })).toBeUndefined()
    // 세대는 1부터다
    const body = fromCbor(makeSnapshot(w.admin.dev, w.input).body) as Record<string, unknown>
    expect(code(() => readSnapshot(seal('snap', { ...body, ep: 0 }, w.admin.dev).raw, w.members))).toBe('SYNC-0111')
    // 같은 기기가 끝에 두 번 나오면 읽지 않는다
    expect(code(() => readSnapshot(seal('snap', { ...body, tips: [...(body.tips as unknown[]), (body.tips as unknown[])[0]] }, w.admin.dev).raw, w.members))).toBe('SYNC-0111')
  })

  it('살아 있는 세션만 스냅샷에 남긴다: 폐기되지 않은 기기가 90일 안에 선언한 것', () => {
    const a = seed('a')
    const b = seed('b')
    const now = SESSION_TTL_MS + 10_000
    const kept = liveCids(
      [
        [1, a, 20_000],
        [2, a, 5_000], // 90일이 지남
        [3, b, 20_000], // 폐기된 기기
      ],
      now,
      (dev) => dev === b,
    )
    expect(kept.map((c) => c[0])).toEqual([1])
  })
})

describe('서명 묶음', () => {
  afterEach(() => vi.useRealTimers())

  function setup(maxBytes?: number) {
    vi.useFakeTimers()
    const out: { merged: string; count: number }[] = []
    const b = new Batcher<string>({ merge: (items) => items.join(''), size: (s) => s.length, emit: (merged, count) => out.push({ merged, count }), maxBytes })
    return { b, out }
  }

  it('입력이 멈추면 그때까지를 하나로 묶는다', () => {
    const { b, out } = setup()
    for (const ch of 'abc') {
      b.push(ch)
      vi.advanceTimersByTime(100)
    }
    expect(out).toEqual([])
    vi.advanceTimersByTime(250)
    expect(out).toEqual([{ merged: 'abc', count: 3 }])
  })

  it('멈추지 않고 계속 쳐도 1초마다 내보낸다', () => {
    const { b, out } = setup()
    // 0.1초 간격으로 3초 동안 30타
    for (let i = 0; i < 30; i++) {
      b.push('x')
      vi.advanceTimersByTime(100)
    }
    vi.advanceTimersByTime(1000)
    expect(out.map((o) => o.count)).toEqual([10, 10, 10])
  })

  it('큰 묶음은 기다리지 않고, flush는 바로 내보낸다', () => {
    const { b, out } = setup(10)
    b.push('0123456789ab')
    expect(out).toEqual([{ merged: '0123456789ab', count: 1 }])
    b.push('z')
    b.flush()
    b.flush()
    expect(out.length).toBe(2)
    vi.advanceTimersByTime(5000)
    expect(out.length).toBe(2)
    expect(b.pending).toBe(0)
  })
})

describe('복구 키', () => {
  it('적은 그대로 다시 읽는다. 헷갈리는 글자와 띄어쓰기는 바로잡는다', () => {
    const s = seed('recovery')
    const key = formatRecoveryKey(s)
    expect(key).toMatch(/^WA1(-[0-9A-HJKMNP-TV-Z]{4}){14}$/)
    expect(parseRecoveryKey(key)).toEqual(s)
    const sloppy = key.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o').replace(/1/g, 'l')
    // 접두사의 1은 그대로 둔다
    expect(parseRecoveryKey('WA1' + sloppy.slice(3))).toEqual(s)
  })

  it('한 글자라도 틀리면: CRYPTO-0003', () => {
    const key = formatRecoveryKey(seed('recovery'))
    const last = key.at(-1)!
    const wrong = key.slice(0, -1) + (last === 'A' ? 'B' : 'A')
    expect(reason(() => parseRecoveryKey(wrong))).toBe('check')
    expect(reason(() => parseRecoveryKey(key.slice(0, -5)))).toBe('shape')
    expect(reason(() => parseRecoveryKey(key.replace(/.$/, 'U')))).toBe('char')
    expect(code(() => parseRecoveryKey(''))).toBe('CRYPTO-0003')
  })

  it('같은 키에서 늘 같은 사용자 ID와 백업 키가 나온다. 둘은 서로 다른 키다', () => {
    const a = recoveryIdentity(seed('r'))
    const b = recoveryIdentity(seed('r'))
    expect(a.publicKey).toEqual(b.publicKey)
    expect(a.backupPublicKey).toEqual(b.backupPublicKey)
    expect(a.publicKey).not.toEqual(a.backupPublicKey)
    expect(recoveryIdentity(seed('other')).publicKey).not.toEqual(a.publicKey)
  })
})
