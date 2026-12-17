// 복구 키: 만들기, 보관 확인, 다시 묶기. 복구 키가 디스크와 로그에 남지 않는지도 본다.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { CommandRegistry } from '../src/main/core/commands'
import type { DeviceKey } from '../src/main/core/device'
import { Identity, registerIdentity } from '../src/main/core/identity'
import { boxFromSeed, sha256, signerFromSeed, verifySig } from '../src/main/format/crypto'
import { bindInput } from '../src/main/format/members'
import { parseRecoveryKey, recoveryIdentity } from '../src/main/format/recovery'
import { AppError } from '../src/shared/codes'
import { makeLogger, tmp } from './helpers'

const deviceOf = (name: string): DeviceKey => {
  const s = signerFromSeed(sha256(new TextEncoder().encode(name)))
  const box = boxFromSeed(sha256(new TextEncoder().encode(`${name}/x`)))
  return { id: name, publicKey: s.publicKey, sign: s.sign, boxPublicKey: box.publicKey, dh: box.dh, storageKey: sha256(new TextEncoder().encode(`${name}/s`)), created: false }
}
const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    if (e instanceof AppError) return e.code
    throw e
  }
  return undefined
}

function setup(device = deviceOf('dev-a'), dir = tmp()) {
  const logDir = tmp()
  const logger = makeLogger(logDir)
  const path = join(dir, 'identity.json')
  return { identity: new Identity(path, device, logger.module('identity')), path, dir, logger, logDir, device }
}
const everything = (dir: string) =>
  readdirSync(dir)
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('\n')

describe('복구 키', () => {
  it('만들고, 마지막 네 글자로 보관을 확인하면 기기가 사용자에 묶인다', () => {
    const t = setup()
    expect(t.identity.status()).toEqual({ state: 'none' })
    const { key } = t.identity.begin()
    expect(t.identity.begin().key).toBe(key) // 확인 전에는 같은 키
    expect(t.identity.status().state).toBe('pending')
    expect(t.identity.binding()).toBeUndefined()

    const status = t.identity.confirm(key.slice(-4).toLowerCase())
    expect(status.state).toBe('ready')
    // 묶기 서명은 복구 키의 공개 키로 확인된다
    const b = t.identity.binding()!
    const id = recoveryIdentity(parseRecoveryKey(key))
    expect(b.user).toEqual(id.publicKey)
    expect(b.backup).toEqual(id.backupPublicKey)
    expect(verifySig(b.user, bindInput(t.device.publicKey), b.bind)).toBe(true)
  })

  it('복구 키는 디스크와 로그에 남지 않는다', () => {
    const t = setup()
    const { key } = t.identity.begin()
    t.identity.confirm(key.slice(-4))
    const groups = key.split('-').slice(1)
    const seedB64 = Buffer.from(parseRecoveryKey(key)).toString('base64')
    for (const text of [everything(t.dir), everything(t.logDir)]) {
      for (const g of groups) expect(text).not.toContain(g)
      expect(text).not.toContain(seedB64)
    }
    expect(everything(t.logDir)).toContain('identity.created')
  })

  it('확인 글자가 틀리면: CRYPTO-0004. 다시 적을 수 있다', () => {
    const t = setup()
    const { key } = t.identity.begin()
    const wrong = key.endsWith('0000') ? '1111' : '0000'
    expect(codeOf(() => t.identity.confirm(wrong))).toBe('CRYPTO-0004')
    expect(t.identity.status().state).toBe('pending')
    expect(t.identity.confirm(key.slice(-4)).state).toBe('ready')
  })

  it('확인 전에 앱이 다시 시작되면: CRYPTO-0006. 새로 만든다', () => {
    const t = setup()
    const { key } = t.identity.begin()
    const again = setup(t.device, t.dir)
    expect(again.identity.status()).toEqual({ state: 'none' })
    expect(codeOf(() => again.identity.confirm(key.slice(-4)))).toBe('CRYPTO-0006')
    expect(again.identity.begin().key).not.toBe(key)
    again.identity.cancel()
    expect(again.identity.status()).toEqual({ state: 'none' })
  })

  it('이미 있는데 새로 만들려 하면: CRYPTO-0007', () => {
    const t = setup()
    t.identity.confirm(t.identity.begin().key.slice(-4))
    expect(codeOf(() => t.identity.begin())).toBe('CRYPTO-0007')
  })

  it('새 기기에서 가지고 있던 복구 키를 입력하면 같은 사용자로 묶인다', () => {
    const a = setup(deviceOf('dev-a'))
    const { key } = a.identity.begin()
    a.identity.confirm(key.slice(-4))
    const b = setup(deviceOf('dev-b'))
    expect(b.identity.restore(key.toLowerCase().replace(/-/g, ' ')).state).toBe('ready')
    expect(b.identity.binding()!.user).toEqual(a.identity.binding()!.user)
    expect(b.identity.binding()!.bind).not.toEqual(a.identity.binding()!.bind)
    expect(codeOf(() => b.identity.restore('WA1-0000'))).toBe('CRYPTO-0003')
  })

  it('기기 키가 새로 만들어지면 다시 묶어야 한다. 다른 사용자의 복구 키는 받지 않는다: CRYPTO-0005', () => {
    const a = setup(deviceOf('dev-a'))
    const { key } = a.identity.begin()
    a.identity.confirm(key.slice(-4))
    // 같은 앱 데이터 폴더, 새 기기 키
    const b = setup(deviceOf('dev-a-regenerated'), a.dir)
    expect(b.identity.status().state).toBe('rebind')
    expect(b.identity.binding()).toBeUndefined()
    const other = setup()
    const otherKey = other.identity.begin().key
    expect(codeOf(() => b.identity.restore(otherKey))).toBe('CRYPTO-0005')
    expect(b.identity.restore(key).state).toBe('ready')
    expect(verifySig(b.identity.binding()!.user, bindInput(b.device.publicKey), b.identity.binding()!.bind)).toBe(true)
  })

  it('잃어버렸으면 새로 만든다: 확인해야 바뀌고, 사용자 ID·백업 잠금 키가 바뀌며 옛 키는 받지 않는다', () => {
    const t = setup()
    const old = t.identity.begin().key
    t.identity.confirm(old.slice(-4))
    const before = t.identity.binding()!
    // 새로 만들기를 시작만 하면 그대로다. 취소하면 아무것도 안 바뀐다
    const fresh = t.identity.begin(true).key
    expect(fresh).not.toBe(old)
    expect(t.identity.status().state).toBe('ready')
    expect(t.identity.binding()!.user).toEqual(before.user)
    t.identity.cancel()
    expect(t.identity.binding()!.user).toEqual(before.user)
    // 확인하면 바뀐다
    const next = t.identity.begin(true).key
    expect(codeOf(() => t.identity.confirm('ZZZZ'))).toBe('CRYPTO-0004')
    expect(t.identity.confirm(next.slice(-4)).state).toBe('ready')
    const after = t.identity.binding()!
    const id = recoveryIdentity(parseRecoveryKey(next))
    expect(after.user).toEqual(id.publicKey)
    expect(after.backup).toEqual(id.backupPublicKey)
    expect(after.user).not.toEqual(before.user)
    expect(verifySig(after.user, bindInput(t.device.publicKey), after.bind)).toBe(true)
    // 다시 켜도 새 키로 묶여 있다. 옛 키는 이 기기에 넣을 수 없다
    const again = setup(t.device, t.dir)
    expect(again.identity.binding()!.user).toEqual(after.user)
    expect(codeOf(() => again.identity.restore(old))).toBe('CRYPTO-0005')
    // 새 키는 디스크와 로그에 남지 않는다
    for (const dir of [t.dir, t.logDir]) expect(everything(dir)).not.toContain(next.split('-')[2])
    expect(everything(t.logDir)).toContain('identity.renewed')
  })

  it('기기 키가 새로 만들어졌는데 복구 키를 잃어버렸으면 새로 만들어 다시 묶는다', () => {
    const a = setup(deviceOf('dev-a'))
    a.identity.confirm(a.identity.begin().key.slice(-4))
    const b = setup(deviceOf('dev-a-regenerated'), a.dir)
    expect(b.identity.status().state).toBe('rebind')
    expect(codeOf(() => b.identity.begin())).toBe('CRYPTO-0007')
    const key = b.identity.begin(true).key
    expect(b.identity.confirm(key.slice(-4)).state).toBe('ready')
    expect(verifySig(b.identity.binding()!.user, bindInput(b.device.publicKey), b.identity.binding()!.bind)).toBe(true)
  })
})

describe('화면 전용 명령', () => {
  it('복구 키가 오가는 명령은 화면에서만 부를 수 있다: CORE-0011', async () => {
    const t = setup()
    const commands = new CommandRegistry(t.logger)
    registerIdentity(commands, () => t.identity)
    commands.register({ id: 'x.open', title: 'x', module: 'x', readOnly: true, args: z.object({}), run: () => 1 })
    for (const source of ['ai', 'internal', 'shortcut'] as const)
      await expect(commands.execute('identity.begin', {}, { opId: 'op', source })).rejects.toMatchObject({ code: 'CORE-0011' })
    await expect(commands.execute('identity.restore', { key: 'x' }, { opId: 'op', source: 'ai' })).rejects.toMatchObject({ code: 'CORE-0011' })
    expect(await commands.execute('identity.status', {}, { opId: 'op', source: 'ai' })).toEqual({ state: 'none' })
    const r = (await commands.execute('identity.begin', {}, { opId: 'op', source: 'ui' })) as { key: string }
    expect(r.key).toMatch(/^WA1-/)
    expect(commands.list().filter((c) => c.uiOnly).map((c) => c.id).sort()).toEqual(['identity.begin', 'identity.cancel', 'identity.confirm', 'identity.restore'])
    // 명령 결과는 로그에 남지 않는다
    expect(everything(t.logDir)).not.toContain(r.key.split('-')[1])
  })
})
