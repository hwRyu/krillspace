// 형식 계층의 비용을 잰다: 변경 하나의 크기, 서명과 확인 속도, 30명이 함께 쓸 때의 부하.
//   npm run bench
import { DocChain } from '../src/main/format/chain'
import { makeChange } from '../src/main/format/change'
import { sha256, signerFromSeed, x25519Public, type Signer } from '../src/main/format/crypto'
import { Members, admissionKey, admissionOf, bindInput, gateInput, makeAdmin, makeReg, workspaceId } from '../src/main/format/members'
import { recoveryIdentity } from '../src/main/format/recovery'

const seed = (s: string) => sha256(new TextEncoder().encode(s))
const USERS = 30
const DEVICES_PER_USER = 2
const PARAMS = { N: 1024, r: 8, p: 1 }
const salt = seed('salt').subarray(0, 16)

function time<T>(fn: () => T): [T, number] {
  const t = performance.now()
  const v = fn()
  return [v, performance.now() - t]
}

// ---- 워크스페이스: 30명, 기기 60대 ----
const admin = { user: recoveryIdentity(seed('u0')), dev: signerFromSeed(seed('d0')) }
const nonce = seed('n').subarray(0, 16)
const ws = workspaceId(admin.dev.publicKey, nonce)
const create = makeAdmin(admin.dev, {
  ws,
  seq: 1,
  prev: null,
  action: { k: 'create', nonce, name: 'bench', u: admin.user.publicKey, un: 'admin', e: x25519Public(seed('e')), bind: admin.user.signer.sign(bindInput(admin.dev.publicKey)), adm: admissionOf('pw', salt, PARAMS) },
})
const gate = admissionKey('pw', salt, PARAMS)
const devices: Signer[] = [admin.dev]
const regs: Uint8Array[] = []
for (let u = 1; u < USERS; u++) {
  const user = recoveryIdentity(seed(`u${u}`))
  for (let d = 0; d < DEVICES_PER_USER; d++) {
    const dev = signerFromSeed(seed(`d${u}.${d}`))
    devices.push(dev)
    regs.push(
      makeReg(dev, {
        ws,
        e: x25519Public(seed(`e${u}.${d}`)),
        user: user.publicKey,
        name: `user ${u}`,
        a: 1,
        auth: ['r', user.signer.sign(bindInput(dev.publicKey))],
        gate: ['pw', gate.sign(gateInput(ws, dev.publicKey, user.publicKey))],
      }).raw,
    )
  }
}
const members = new Members(ws)
const [, memberMs] = time(() => {
  members.addAdmin(create.raw)
  for (const r of regs) members.addReg(r)
  for (const d of devices) if (!members.device(d.publicKey)) throw new Error('등록 실패')
})

// ---- 변경: 한 글자 입력에 해당하는 Yjs 업데이트는 20~30바이트다 ----
const doc = seed('doc').subarray(0, 16)
const typed = new Uint8Array(24)
const N = 20_000
const raws: Uint8Array[] = []
const tips = new Map<Signer, { seq: number; prev: Uint8Array | null }>()
const [, signMs] = time(() => {
  for (let i = 0; i < N; i++) {
    const dev = devices[i % devices.length]
    const tip = tips.get(dev) ?? { seq: 0, prev: null }
    const s = makeChange(dev, { ws, doc, seq: tip.seq + 1, prev: tip.prev, m: 1, clock: i, op: 'bench', payload: { k: 'y', update: typed } })
    tips.set(dev, { seq: tip.seq + 1, prev: s.hash })
    raws.push(s.raw)
  }
})
const chain = new DocChain(ws, doc)
const [, verifyMs] = time(() => {
  for (const r of raws) chain.accept(r, members, 0)
})

const perChange = raws[0].length
const signUs = (signMs / N) * 1000
const verifyUs = (verifyMs / N) * 1000
const fmt = (n: number, d = 1) => n.toFixed(d)

console.log(`멤버 목록 만들기(${USERS}명, 기기 ${devices.length}대): ${fmt(memberMs)} ms, 등록 기록 평균 ${Math.round(regs.reduce((a, r) => a + r.length, 0) / regs.length)} 바이트`)
console.log(`변경 하나(내용 ${typed.length}바이트): ${perChange} 바이트, 그중 서명·체인·권한 정보 ${perChange - typed.length} 바이트`)
console.log(`서명: ${fmt(signUs)} µs/건 (초당 ${Math.round(1e6 / signUs)}건)`)
console.log(`확인(형식, 서명, 체인, 권한): ${fmt(verifyUs)} µs/건 (초당 ${Math.round(1e6 / verifyUs)}건)`)
console.log('')
console.log(`${USERS}명이 한 노트에 동시에 계속 입력할 때 받는 쪽의 부하`)
for (const [label, perUser] of [
  ['묶어 서명(1초에 변경 1개)', 1],
  ['묶지 않음(1초에 5타, 타마다 변경)', 5],
] as const) {
  const rate = (USERS - 1) * perUser
  console.log(`  ${label}: 초당 ${rate}건, 확인에 CPU ${fmt((rate * verifyUs) / 1e4, 2)}%, 전송 ${fmt((rate * perChange) / 1024)} KiB/s`)
}
console.log('')
console.log('오래 쓴 문서를 새 기기가 처음 받을 때(스냅샷이 없다면 변경을 모두 확인해야 한다)')
for (const n of [10_000, 100_000, 1_000_000]) console.log(`  변경 ${n.toLocaleString()}개: 확인 ${fmt((n * verifyUs) / 1e6, 2)} 초, 받는 양 ${fmt((n * perChange) / 2 ** 20)} MiB`)
