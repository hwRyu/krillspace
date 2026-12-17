import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AppError } from '../src/shared/codes'
import {
  applyRestore,
  backupKeyFrom,
  extractBackup,
  freeDir,
  MOVED_FILE,
  readBackupHeader,
  resealJson,
  RESTORE_DONE,
  RESTORE_PENDING,
  safeJoin,
  STAGING_DIR,
  unsealJson,
  writeBackup,
  type BackupSecrets,
} from '../src/main/core/backup'
import { formatRecoveryKey, recoveryIdentity } from '../src/main/format/recovery'
import { makeLogger, tmp } from './helpers'

/** PC마다 다른 OS 키 저장소 흉내: "v10" + 소금 + (키로 뒤섞은 글) */
function keychain(): BackupSecrets & { pc: Buffer } {
  const pc = randomBytes(16)
  const mix = (b: Buffer, salt: Buffer) => Buffer.from(b.map((x, i) => x ^ pc[i % 16]! ^ salt[i % 16]!))
  return {
    pc,
    encrypt: (text) => {
      const salt = randomBytes(16)
      return Buffer.concat([Buffer.from('v10'), salt, pc.subarray(0, 4), mix(Buffer.from(text), salt)])
    },
    decrypt: (blob) => {
      if (blob.subarray(0, 3).toString() !== 'v10' || !blob.subarray(19, 23).equals(pc.subarray(0, 4))) throw new Error('other keychain')
      return mix(blob.subarray(23), blob.subarray(3, 19)).toString()
    },
  }
}

const code = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p
  } catch (e) {
    return e instanceof AppError ? e.code : `other: ${String(e)}`
  }
  return undefined
}

function oldPc() {
  const root = tmp()
  const dataDir = join(root, 'data')
  const wsRoot = join(dataDir, 'workspaces')
  const vault = join(root, 'Notes')
  const extra = join(root, 'Team notes')
  const kc = keychain()
  mkdirSync(join(wsRoot, 'ws1', 'att'), { recursive: true })
  mkdirSync(join(dataDir, 'plugin-data'), { recursive: true })
  mkdirSync(join(dataDir, 'logs'), { recursive: true })
  mkdirSync(join(vault, '.krillspace', 'ai', 'shop'), { recursive: true })
  mkdirSync(join(extra, 'sub'), { recursive: true })
  writeFileSync(join(dataDir, 'device.json'), JSON.stringify({ v: 1, pub: 'PUB', encPriv: kc.encrypt('PRIVATE-DER').toString('base64') }))
  writeFileSync(join(dataDir, 'identity.json'), JSON.stringify({ v: 1, recoveryPub: 'R' }))
  writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ v: 1, theme: 'dark', vault, noteRoots: [{ key: 'team', path: extra }] }))
  writeFileSync(join(dataDir, 'connectors.json'), JSON.stringify({ v: 1, connectors: [{ id: 'c1', name: 'Linear', secret: kc.encrypt('{"token":"t-123"}').toString('base64') }] }))
  writeFileSync(join(dataDir, 'plugin-data', 'shop.json'), JSON.stringify({ v: 1, data: kc.encrypt('{"apiKey":"k"}').toString('base64') }))
  writeFileSync(join(dataDir, 'data-location.json'), JSON.stringify({ v: 1, dir: '/Volumes/Old' }))
  writeFileSync(join(dataDir, 'logs', 'app.log'), 'log line')
  writeFileSync(join(dataDir, 'content-index.bin'), 'index')
  writeFileSync(join(wsRoot, 'ws1', 'meta.json'), '{"v":1}')
  const big = randomBytes(3 * 1024 * 1024 + 17) // 조각 여러 개에 걸치게
  writeFileSync(join(wsRoot, 'ws1', 'att', 'photo.bin'), big)
  writeFileSync(join(vault, '회의록.md'), '# 회의록\n내용')
  writeFileSync(join(vault, '.krillspace', 'ai', 'shop', 'AGENTS.md'), '지침')
  writeFileSync(join(vault, 'old.krillbackup'), 'earlier backup, not included')
  writeFileSync(join(extra, 'sub', 'a.md'), 'A')
  return { root, dataDir, wsRoot, vault, extra, kc, big }
}

describe('전체 백업과 복구', () => {
  const seed = new Uint8Array(randomBytes(32))
  const key = formatRecoveryKey(seed)
  const to = recoveryIdentity(seed).backupPublicKey

  it('잠긴 값은 백업 안에서 평문이 되고, 복구할 때 새 PC의 키 저장소로 다시 잠긴다', () => {
    const a = keychain()
    const b = keychain()
    const file = { v: 1, list: [{ s: a.encrypt('비밀').toString('base64') }, 'djEwnotreallysealed', 'plain'] }
    const { value, count } = unsealJson(file, a)
    expect(count).toBe(1)
    expect(JSON.stringify(value)).toContain('비밀')
    const back = resealJson(value, b) as { list: [{ s: string }, string, string] }
    expect(b.decrypt(Buffer.from(back.list[0].s, 'base64'))).toBe('비밀')
    expect(() => a.decrypt(Buffer.from(back.list[0].s, 'base64'))).toThrow()
    expect(back.list[1]).toBe('djEwnotreallysealed')
  })

  it('만든 백업을 다른 PC에서 복구 키로 풀고, 켤 때 제자리로 옮긴다', async () => {
    const old = oldPc()
    const log = makeLogger().module('core')
    const out = join(old.root, 'Krillspace backup.krillbackup')
    const made = await writeBackup({
      out,
      to,
      app: '0.2.12',
      secrets: old.kc,
      log,
      move: true,
      sources: { dataDir: old.dataDir, wsRoot: old.wsRoot, vault: old.vault, roots: [{ key: 'team', path: old.extra }], device: 'dev1' },
    })
    // 설정 3 + 기기·신원·MCP·플러그인 값 + 워크스페이스 2 + 노트 2 + 더한 폴더 1. 로그·색인·데이터 자리·옛 백업은 빠진다
    expect(made.files).toBe(10)
    expect(existsSync(`${out}.part`)).toBe(false)
    const raw = readFileSync(out)
    expect(raw.includes(Buffer.from('t-123'))).toBe(false)
    expect(raw.includes(Buffer.from('회의록'))).toBe(false)
    expect(raw.includes(Buffer.from(old.vault))).toBe(false)

    // 새 PC: 다른 키 저장소, 빈 노트 폴더
    const pc = tmp()
    const dataDir = join(pc, 'data')
    const wsRoot = join(dataDir, 'workspaces')
    mkdirSync(join(wsRoot, 'fresh'), { recursive: true })
    writeFileSync(join(dataDir, 'device.json'), '{"v":1,"pub":"NEW"}')
    writeFileSync(join(dataDir, MOVED_FILE), '{}')
    const newVault = join(pc, 'Documents', 'Krillspace', 'Notes')
    mkdirSync(join(newVault, '.krillspace'), { recursive: true })
    const kc = keychain()
    const h = await readBackupHeader(out)
    expect(h.move).toBe(true)
    expect(h.app).toBe('0.2.12')
    const plan = await extractBackup({
      path: out,
      key: backupKeyFrom(h, key.toLowerCase().replace(/-/g, ' ')),
      header: h,
      secrets: kc,
      log,
      targets: { staging: join(dataDir, STAGING_DIR), vault: () => freeDir(newVault), root: (_k, orig) => freeDir(join(pc, 'Documents', 'Krillspace', orig.split(/[\\/]/).pop()!)) },
    })
    expect(plan.count.files).toBe(10)
    expect(plan.vault).toBe(newVault)
    expect(plan.roots).toEqual([{ key: 'team', path: join(pc, 'Documents', 'Krillspace', 'Team notes') }])
    expect(readFileSync(join(newVault, '회의록.md'), 'utf8')).toContain('내용')
    expect(readFileSync(join(newVault, '.krillspace', 'ai', 'shop', 'AGENTS.md'), 'utf8')).toBe('지침')
    expect(existsSync(join(newVault, 'old.krillbackup'))).toBe(false)
    expect(readFileSync(join(plan.roots[0]!.path, 'sub', 'a.md'), 'utf8')).toBe('A')
    // 아직 제자리로 옮기지 않았다
    expect(readFileSync(join(dataDir, 'device.json'), 'utf8')).toContain('NEW')

    writeFileSync(join(dataDir, RESTORE_PENDING), JSON.stringify({ v: 1, vault: plan.vault, roots: plan.roots, files: plan.count.files }))
    expect(applyRestore({ dataDir, wsRoot, log })).toEqual({ files: 10 })
    const dev = JSON.parse(readFileSync(join(dataDir, 'device.json'), 'utf8')) as { pub: string; encPriv: string }
    expect(dev.pub).toBe('PUB')
    expect(kc.decrypt(Buffer.from(dev.encPriv, 'base64'))).toBe('PRIVATE-DER')
    const conn = JSON.parse(readFileSync(join(dataDir, 'connectors.json'), 'utf8')) as { connectors: { secret: string }[] }
    expect(kc.decrypt(Buffer.from(conn.connectors[0]!.secret, 'base64'))).toContain('t-123')
    const pd = JSON.parse(readFileSync(join(dataDir, 'plugin-data', 'shop.json'), 'utf8')) as { data: string }
    expect(kc.decrypt(Buffer.from(pd.data, 'base64'))).toContain('apiKey')
    expect(statSync(join(wsRoot, 'ws1', 'att', 'photo.bin')).size).toBe(old.big.length)
    expect(readFileSync(join(wsRoot, 'ws1', 'att', 'photo.bin')).equals(old.big)).toBe(true)
    expect(existsSync(join(wsRoot, 'fresh'))).toBe(false)
    const s = JSON.parse(readFileSync(join(dataDir, 'settings.json'), 'utf8')) as { theme: string; vault: string; noteRoots: unknown }
    expect(s.theme).toBe('dark')
    expect(s.vault).toBe(newVault)
    expect(s.noteRoots).toEqual(plan.roots)
    expect(existsSync(join(dataDir, 'data-location.json'))).toBe(false)
    expect(existsSync(join(dataDir, MOVED_FILE))).toBe(false)
    expect(existsSync(join(dataDir, STAGING_DIR))).toBe(false)
    expect(existsSync(join(dataDir, RESTORE_PENDING))).toBe(false)
    expect(existsSync(join(dataDir, RESTORE_DONE))).toBe(true)
    // 다시 켜도 또 하지 않는다
    expect(applyRestore({ dataDir, wsRoot, log })).toBeUndefined()
  })

  it('다른 복구 키, 백업이 아닌 파일, 잘린 파일, 밖으로 나가는 경로는 거부한다', async () => {
    const old = oldPc()
    const log = makeLogger().module('core')
    const out = join(old.root, 'b.krillbackup')
    await writeBackup({ out, to, app: '0.2.12', secrets: old.kc, log, sources: { dataDir: old.dataDir, wsRoot: old.wsRoot, vault: old.vault, roots: [], device: 'dev1' } })
    const h = await readBackupHeader(out)
    expect(() => backupKeyFrom(h, formatRecoveryKey(new Uint8Array(randomBytes(32))))).toThrow(expect.objectContaining({ code: 'BACKUP-0002' }))
    expect(() => backupKeyFrom(h, 'WA1-0000')).toThrow(expect.objectContaining({ code: 'CRYPTO-0003' }))
    writeFileSync(join(old.root, 'notes.json'), '{"v":1}')
    expect(await code(readBackupHeader(join(old.root, 'notes.json')))).toBe('BACKUP-0001')

    const pc = tmp()
    const targets = { staging: join(pc, STAGING_DIR), vault: () => join(pc, 'Notes'), root: () => join(pc, 'x') }
    truncateSync(out, statSync(out).size - 40)
    expect(await code(extractBackup({ path: out, key: backupKeyFrom(h, key), header: h, secrets: keychain(), log, targets }))).toBe('BACKUP-0001')
    expect(existsSync(targets.staging)).toBe(false)

    // 쓸 수 없는 자리
    expect(await code(writeBackup({ out: join(pc, 'no', 'such', 'b.krillbackup'), to, app: '0.2.12', secrets: old.kc, log, sources: { dataDir: old.dataDir, wsRoot: old.wsRoot, roots: [], device: 'dev1' } }))).toBe('BACKUP-0004')

    expect(() => safeJoin(pc, '../evil')).toThrow(expect.objectContaining({ code: 'BACKUP-0001' }))
    expect(() => safeJoin(pc, 'a/../../evil')).toThrow()
    expect(() => safeJoin(pc, '/etc/passwd')).toThrow()
    expect(() => safeJoin(pc, 'C:\\x')).toThrow()
    expect(safeJoin(pc, 'a/b.md')).toBe(join(pc, 'a', 'b.md'))
  })

  it('풀어 둔 것이 없으면 복구 예약을 지우고 아무것도 바꾸지 않는다', () => {
    const dataDir = tmp()
    writeFileSync(join(dataDir, 'device.json'), 'KEEP')
    writeFileSync(join(dataDir, RESTORE_PENDING), JSON.stringify({ v: 1, roots: [], files: 3 }))
    expect(applyRestore({ dataDir, wsRoot: join(dataDir, 'workspaces'), log: makeLogger().module('core') })).toEqual({ failed: 'BACKUP-0005' })
    expect(readFileSync(join(dataDir, 'device.json'), 'utf8')).toBe('KEEP')
    expect(existsSync(join(dataDir, RESTORE_PENDING))).toBe(false)
  })

  it('노트 폴더 자리: 비어 있으면 그대로, 아니면 (2)', () => {
    const d = tmp()
    expect(freeDir(join(d, 'Notes'))).toBe(join(d, 'Notes'))
    mkdirSync(join(d, 'Notes', '.krillspace'), { recursive: true })
    expect(freeDir(join(d, 'Notes'))).toBe(join(d, 'Notes'))
    writeFileSync(join(d, 'Notes', 'a.md'), 'a')
    expect(freeDir(join(d, 'Notes'))).toBe(join(d, 'Notes (2)'))
  })
})
