// 전체 백업: 이 PC의 Krillspace를 파일 하나로 묶고, 새 PC(또는 초기화한 PC)에서 그 파일과 복구 키로 그대로 되살린다.
//
// 담는 것: 앱 데이터 폴더의 설정·일정·할 일·AI 업무와 대화·MCP 서버·플러그인과 그 값·기기 키(device.json)·복구 키 묶음(identity.json),
//         워크스페이스 데이터(채팅·채널·공유 노트·첨부), 노트 폴더, 더한 노트 폴더.
// 담지 않는 것: 로그, 진단 묶음, 색인처럼 다시 만드는 것, Electron 캐시, 이 PC에만 맞는 것(데이터 자리, 자동 백업 설정), 백업 파일 자체.
//
// 잠금: 파일 전체를 복구 키의 백업 공개 키(identity.json의 backupPub) 앞으로 잠근다. 여는 키는 복구 키에서만 나오므로
//   이 기기에도 없다(그래서 복구 키를 묻지 않고 자동 백업을 만든다). 파일을 손에 넣어도 복구 키 없이는 아무것도 읽지 못한다.
//   머리: "KRILLBK1" + u32 길이 + 머리 JSON(판, 만든 때, 앱 판, 받는 공개 키, 한 번 쓰는 공개 키). 경로 같은 개인 정보는 넣지 않는다
//   몸: 조각들. 조각마다 u32 길이 + u8 끝 표시 + AES-256-GCM 암호문(키 = SHA-256(표지 ‖ ECDH(한 번 쓰는 키, 백업 공개 키) ‖ 두 공개 키),
//       IV = 조각 번호, AAD = 머리의 해시 ‖ 번호 ‖ 끝 표시). 끝 조각이 없으면 잘린 파일로 보고 거부한다.
//   몸을 풀면: 항목마다 u32 길이 + 항목 JSON + 내용. 처음은 목록 정보(meta), 마지막은 {end: 개수}
//
// OS 키 저장소(safeStorage)로 잠근 값은 앱 데이터 폴더의 JSON에 base64로 들어 있다. 새 PC의 키 저장소로는 풀 수 없으므로
//   백업할 때 풀어 백업 안에만 평문으로 두고(백업이 통째로 잠겨 있다), 복구할 때 새 PC의 키 저장소로 다시 잠근다.
//
// 복구: 1) 파일과 복구 키 확인 2) 노트는 새 자리에 바로 풀고, 앱 데이터와 워크스페이스는 임시 폴더(restore-staging)에 푼다
//   3) restore-pending.json을 두고 다시 켠다 4) 켤 때 기기 키를 읽기 전에 임시 폴더의 것을 제자리로 옮긴다(applyRestore).
//   지금 있던 것은 before-restore-<시각> 폴더로 비켜 둔다.
// 복구한 PC는 백업한 PC와 같은 기기다(같은 기기 키). 두 PC를 함께 켜 쓰면 같은 번호의 기록을 따로 써서 체인이 갈라지므로,
//   "PC 옮기기"로 만든 백업은 만든 PC를 멈춘다(moved.json: 켜도 워크스페이스를 열지 않는다).
import { createCipheriv, createDecipheriv, createHash, generateKeyPairSync } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, rename, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { AppError } from '../../shared/codes'
import { boxFromKey, boxFromSeed, derive, sha256 } from '../format/crypto'
import { parseRecoveryKey, recoveryIdentity } from '../format/recovery'
import { describeCause, type ModuleLogger } from './log'

export const BACKUP_EXT = 'krillbackup'
export const RESTORE_PENDING = 'restore-pending.json'
export const RESTORE_DONE = 'restore-done.json'
export const STAGING_DIR = 'restore-staging'
export const MOVED_FILE = 'moved.json'
export const BACKUP_STATE = 'backup-state.json'
/** 자동 백업을 몇 개까지 남길지 */
export const AUTO_KEEP = 3

const MAGIC = Buffer.from('KRILLBK1')
const CHUNK = 1 << 20
const MAX_HEADER = 4096
const MAX_ENTRY_JSON = 64 * 1024
const PLAIN = '\u0000ks-plain:'

/** 앱 데이터 폴더에서 담는 폴더 */
const DATA_DIRS = new Set(['plugin-data', 'plugins', 'agent-attach', 'artifacts'])
/** 앱 데이터 폴더의 JSON 가운데 담지 않는 것(이 PC에만 맞거나 다시 만드는 것) */
const DATA_SKIP = new Set(['data-location.json', 'import-pending.json', RESTORE_PENDING, RESTORE_DONE, MOVED_FILE, BACKUP_STATE, 'notes-index.json'])

export interface BackupHeader {
  v: 1
  kind: 'krillspace-backup'
  createdAt: string
  app: string
  /** 받는 공개 키(복구 키의 백업 공개 키) */
  to: string
  /** 한 번 쓰는 공개 키 */
  eph: string
  /** PC 옮기기로 만든 것 */
  move?: true
  auto?: true
}

/** 백업 안의 첫 항목. 경로가 들어 있으므로 잠긴 몸에 둔다 */
interface BackupMeta {
  vault?: string
  roots: { key: string; path: string }[]
  device: string
}

/** OS 키 저장소. 앱에서는 safeStorage */
export interface BackupSecrets {
  encrypt(text: string): Buffer
  decrypt(blob: Buffer): string
}

export interface BackupSources {
  dataDir: string
  wsRoot: string
  vault?: string
  roots: { key: string; path: string }[]
  device: string
}

export interface BackupCount {
  files: number
  bytes: number
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const un64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'))

function bodyKey(shared: Uint8Array, eph: Uint8Array, to: Uint8Array): Buffer {
  return Buffer.from(sha256(Buffer.from('krillspace/1/backup\0'), shared, eph, to))
}

function ivOf(n: number): Buffer {
  const iv = Buffer.alloc(12)
  iv.writeBigUInt64BE(BigInt(n), 4)
  return iv
}

function aadOf(hh: Buffer, n: number, last: boolean): Buffer {
  return Buffer.concat([hh, ivOf(n).subarray(4), Buffer.from([last ? 1 : 0])])
}

// ---- OS 키 저장소로 잠근 값 ----

/** Electron safeStorage가 만든 것인가(맥·리눅스·윈도우는 "v10"/"v11"로 시작하고, 예전 윈도우는 DPAPI 머리로 시작한다) */
function looksSealed(s: string): Buffer | undefined {
  if (s.length < 24 || s.length > 64 * 1024 * 1024 || !/^[A-Za-z0-9+/]+=*$/.test(s)) return undefined
  const b = Buffer.from(s, 'base64')
  if (b.length < 19) return undefined
  const v = b.subarray(0, 3).toString('latin1')
  if (v === 'v10' || v === 'v11') return b
  if (b.subarray(0, 8).equals(Buffer.from([1, 0, 0, 0, 0xd0, 0x8c, 0x9d, 0xdf]))) return b
  return undefined
}

/** JSON 안의 잠긴 값을 풀어 표시를 붙인 평문으로 바꾼다. 바꾼 수를 돌려준다 */
export function unsealJson(v: unknown, secrets: BackupSecrets): { value: unknown; count: number } {
  let count = 0
  const walk = (x: unknown): unknown => {
    if (typeof x === 'string') {
      const blob = looksSealed(x)
      if (!blob) return x
      try {
        const plain = secrets.decrypt(blob)
        count++
        return PLAIN + plain
      } catch {
        return x // 이 PC의 키로 풀리지 않는 값(예전에 버린 것). 그대로 둔다
      }
    }
    if (Array.isArray(x)) return x.map(walk)
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, val]) => [k, walk(val)]))
    return x
  }
  return { value: walk(v), count }
}

/** unsealJson의 반대: 표시가 붙은 평문을 이 PC의 키 저장소로 다시 잠근다 */
export function resealJson(v: unknown, secrets: BackupSecrets): unknown {
  const walk = (x: unknown): unknown => {
    if (typeof x === 'string') return x.startsWith(PLAIN) ? secrets.encrypt(x.slice(PLAIN.length)).toString('base64') : x
    if (Array.isArray(x)) return x.map(walk)
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, val]) => [k, walk(val)]))
    return x
  }
  return walk(v)
}

// ---- 쓰기 ----

class Sealer {
  private n = 0
  private buf: Buffer[] = []
  private size = 0
  bytes = 0

  constructor(
    private readonly fh: FileHandle,
    private readonly key: Buffer,
    private readonly hh: Buffer,
  ) {}

  async push(b: Buffer): Promise<void> {
    this.buf.push(b)
    this.size += b.length
    while (this.size >= CHUNK) {
      const all = Buffer.concat(this.buf)
      await this.seal(all.subarray(0, CHUNK), false)
      this.buf = [all.subarray(CHUNK)]
      this.size = all.length - CHUNK
    }
  }

  async end(): Promise<void> {
    await this.seal(Buffer.concat(this.buf), true)
    this.buf = []
    this.size = 0
  }

  private async seal(plain: Buffer, last: boolean): Promise<void> {
    const c = createCipheriv('aes-256-gcm', this.key, ivOf(this.n), { authTagLength: 16 })
    c.setAAD(aadOf(this.hh, this.n, last))
    const body = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()])
    const head = Buffer.alloc(5)
    head.writeUInt32BE(body.length, 0)
    head[4] = last ? 1 : 0
    await this.fh.write(Buffer.concat([head, body]))
    this.bytes += head.length + body.length
    this.n++
  }
}

function entryHead(e: object): Buffer {
  const j = Buffer.from(JSON.stringify(e))
  const len = Buffer.alloc(4)
  len.writeUInt32BE(j.length, 0)
  return Buffer.concat([len, j])
}

/** 상대 경로는 /로 잇는다(맥에서 만든 백업을 윈도우에서 풀 수 있게) */
async function* walk(dir: string, rel = ''): AsyncGenerator<{ rel: string; abs: string; size: number }> {
  let names: string[]
  try {
    names = await readdir(join(dir, rel))
  } catch {
    return
  }
  for (const name of names.sort()) {
    if (name.endsWith(`.${BACKUP_EXT}`) || name.endsWith(`.${BACKUP_EXT}.part`) || name === '.DS_Store') continue
    const r = rel ? `${rel}/${name}` : name
    const abs = join(dir, r)
    const st = await lstat(abs).catch(() => undefined)
    if (!st || st.isSymbolicLink()) continue
    if (st.isDirectory()) yield* walk(dir, r)
    else if (st.isFile()) yield { rel: r, abs, size: st.size }
  }
}

/** 앱 데이터 폴더에서 담을 것: 맨 위의 JSON(이 PC에만 맞는 것 빼고)과 정해 둔 폴더 */
async function* dataFiles(dataDir: string): AsyncGenerator<{ rel: string; abs: string; size: number; json: boolean }> {
  let names: string[]
  try {
    names = (await readdir(dataDir)).sort()
  } catch {
    return
  }
  for (const name of names) {
    const abs = join(dataDir, name)
    const st = await lstat(abs).catch(() => undefined)
    if (!st || st.isSymbolicLink()) continue
    if (st.isFile() && name.endsWith('.json') && !DATA_SKIP.has(name)) yield { rel: name, abs, size: st.size, json: true }
    else if (st.isDirectory() && DATA_DIRS.has(name)) for await (const f of walk(dataDir, name)) yield { ...f, json: f.rel.endsWith('.json') }
  }
}

/** 백업 파일을 만든다. 임시 이름에 쓰고 다 쓴 뒤에 이름을 바꾼다 */
export async function writeBackup(o: {
  out: string
  to: Uint8Array
  app: string
  sources: BackupSources
  secrets: BackupSecrets
  log: ModuleLogger
  move?: boolean
  auto?: boolean
  now?: Date
}): Promise<BackupCount> {
  const started = Date.now()
  const eph = boxFromKey(generateKeyPairSync('x25519').privateKey)
  const header: BackupHeader = {
    v: 1,
    kind: 'krillspace-backup',
    createdAt: (o.now ?? new Date()).toISOString(),
    app: o.app,
    to: b64(o.to),
    eph: b64(eph.publicKey),
    ...(o.move ? { move: true as const } : {}),
    ...(o.auto ? { auto: true as const } : {}),
  }
  const hj = Buffer.from(JSON.stringify(header))
  const hlen = Buffer.alloc(4)
  hlen.writeUInt32BE(hj.length, 0)
  const hh = createHash('sha256').update(hj).digest()
  const tmp = `${o.out}.part`
  const fh = await open(tmp, 'w').catch((e: unknown) => {
    o.log.error('backup.failed', { code: 'BACKUP-0004', files: 0, cause: describeCause(e) })
    throw new AppError('BACKUP-0004', { files: 0 })
  })
  let files = 0
  let plainBytes = 0
  try {
    await fh.write(Buffer.concat([MAGIC, hlen, hj]))
    const s = new Sealer(fh, bodyKey(eph.dh(o.to), eph.publicKey, o.to), hh)
    const meta: BackupMeta = { vault: o.sources.vault, roots: o.sources.roots, device: o.sources.device }
    const mj = Buffer.from(JSON.stringify(meta))
    await s.push(entryHead({ a: 'meta', s: mj.length }))
    await s.push(mj)
    const file = async (area: string, rel: string, abs: string, json: boolean) => {
      if (json) {
        // 잠긴 값을 풀어 담는다. JSON이 아니면 그대로
        const raw = await readFile(abs)
        let body = raw
        try {
          const { value, count } = unsealJson(JSON.parse(raw.toString('utf8')), o.secrets)
          if (count) body = Buffer.from(JSON.stringify(value))
        } catch {
          body = raw
        }
        await s.push(entryHead({ a: area, p: rel, s: body.length }))
        await s.push(body)
        plainBytes += body.length
      } else {
        const st = await lstat(abs)
        await s.push(entryHead({ a: area, p: rel, s: st.size }))
        const src = await open(abs, 'r')
        try {
          let left = st.size
          const piece = Buffer.alloc(Math.min(CHUNK, Math.max(left, 1)))
          while (left > 0) {
            const { bytesRead } = await src.read(piece, 0, Math.min(piece.length, left), null)
            if (bytesRead === 0) {
              // 읽는 사이에 줄었다. 적어 둔 크기를 맞추려고 0으로 채운다(드문 경우. 다음 백업에서 바로잡힌다)
              await s.push(Buffer.alloc(left))
              break
            }
            await s.push(Buffer.from(piece.subarray(0, bytesRead)))
            left -= bytesRead
          }
          plainBytes += st.size
        } finally {
          await src.close()
        }
      }
      files++
    }
    for await (const f of dataFiles(o.sources.dataDir)) await file('data', f.rel, f.abs, f.json)
    for await (const f of walk(o.sources.wsRoot)) await file('ws', f.rel, f.abs, false)
    if (o.sources.vault) for await (const f of walk(o.sources.vault)) await file('vault', f.rel, f.abs, false)
    for (const r of o.sources.roots) for await (const f of walk(r.path)) await file(`root:${r.key}`, f.rel, f.abs, false)
    await s.push(entryHead({ end: files }))
    await s.end()
    await fh.sync()
  } catch (e) {
    await fh.close().catch(() => undefined)
    await rm(tmp, { force: true }).catch(() => undefined)
    o.log.error('backup.failed', { code: 'BACKUP-0004', files, cause: describeCause(e) })
    throw e instanceof AppError ? e : new AppError('BACKUP-0004', { files })
  }
  await fh.close()
  await rename(tmp, o.out)
  o.log.info('backup.made', { files, bytes: plainBytes, move: o.move === true, auto: o.auto === true, ms: Date.now() - started })
  return { files, bytes: plainBytes }
}

// ---- 읽기 ----

/** 머리만 읽는다(복구 키 없이). 백업 파일이 아니면 BACKUP-0001 */
export async function readBackupHeader(path: string): Promise<BackupHeader & { headerBytes: number; hh: Buffer }> {
  const fh = await open(path, 'r').catch(() => {
    throw new AppError('BACKUP-0001', { reason: 'open' })
  })
  try {
    const first = Buffer.alloc(12)
    const { bytesRead } = await fh.read(first, 0, 12, 0)
    if (bytesRead < 12 || !first.subarray(0, 8).equals(MAGIC)) throw new AppError('BACKUP-0001', { reason: 'magic' })
    const len = first.readUInt32BE(8)
    if (len < 2 || len > MAX_HEADER) throw new AppError('BACKUP-0001', { reason: 'header' })
    const hj = Buffer.alloc(len)
    const r = await fh.read(hj, 0, len, 12)
    if (r.bytesRead !== len) throw new AppError('BACKUP-0001', { reason: 'header' })
    let h: BackupHeader
    try {
      h = JSON.parse(hj.toString('utf8')) as BackupHeader
    } catch {
      throw new AppError('BACKUP-0001', { reason: 'header' })
    }
    if (h.kind !== 'krillspace-backup' || h.v !== 1 || typeof h.to !== 'string' || typeof h.eph !== 'string' || typeof h.createdAt !== 'string')
      throw new AppError('BACKUP-0001', { reason: 'header' })
    return { ...h, headerBytes: 12 + len, hh: createHash('sha256').update(hj).digest() }
  } finally {
    await fh.close()
  }
}

/** 복구 키로 이 백업의 몸 키를 만든다. 다른 복구 키로 만든 백업이면 BACKUP-0002 */
export function backupKeyFrom(h: BackupHeader, recoveryKey: string): Buffer {
  const seed = parseRecoveryKey(recoveryKey)
  try {
    const box = boxFromSeed(derive(seed, 'recovery/backup'))
    const to = un64(h.to)
    if (!Buffer.from(box.publicKey).equals(Buffer.from(to)) || !Buffer.from(recoveryIdentity(seed).backupPublicKey).equals(Buffer.from(to)))
      throw new AppError('BACKUP-0002')
    const eph = un64(h.eph)
    return bodyKey(box.dh(eph), eph, to)
  } finally {
    seed.fill(0)
  }
}

class Opener {
  private n = 0
  private pos: number
  private done = false
  private buf: Buffer = Buffer.alloc(0)

  constructor(
    private readonly fh: FileHandle,
    private readonly key: Buffer,
    private readonly hh: Buffer,
    start: number,
  ) {
    this.pos = start
  }

  private async chunk(): Promise<boolean> {
    if (this.done) return false
    const head = Buffer.alloc(5)
    const r = await this.fh.read(head, 0, 5, this.pos)
    if (r.bytesRead < 5) throw new AppError('BACKUP-0001', { reason: 'truncated', chunk: this.n })
    const len = head.readUInt32BE(0)
    const last = head[4] === 1
    if (len < 16 || len > CHUNK + 16) throw new AppError('BACKUP-0001', { reason: 'chunk', chunk: this.n })
    const body = Buffer.alloc(len)
    const b = await this.fh.read(body, 0, len, this.pos + 5)
    if (b.bytesRead !== len) throw new AppError('BACKUP-0001', { reason: 'truncated', chunk: this.n })
    let plain: Buffer
    try {
      const d = createDecipheriv('aes-256-gcm', this.key, ivOf(this.n), { authTagLength: 16 })
      d.setAAD(aadOf(this.hh, this.n, last))
      d.setAuthTag(body.subarray(len - 16))
      plain = Buffer.concat([d.update(body.subarray(0, len - 16)), d.final()])
    } catch {
      throw new AppError('BACKUP-0001', { reason: 'auth', chunk: this.n })
    }
    this.pos += 5 + len
    this.n++
    this.done = last
    this.buf = this.buf.length ? Buffer.concat([this.buf, plain]) : plain
    return true
  }

  async take(n: number): Promise<Buffer> {
    while (this.buf.length < n) if (!(await this.chunk())) throw new AppError('BACKUP-0001', { reason: 'short' })
    const out = this.buf.subarray(0, n)
    this.buf = this.buf.subarray(n)
    return out
  }

  /** n바이트를 조금씩 넘긴다(큰 파일을 메모리에 다 올리지 않게) */
  async pipe(n: number, sink: (b: Buffer) => Promise<void>): Promise<void> {
    let left = n
    while (left > 0) {
      if (this.buf.length === 0 && !(await this.chunk())) throw new AppError('BACKUP-0001', { reason: 'short' })
      const piece = this.buf.subarray(0, Math.min(left, this.buf.length))
      this.buf = this.buf.subarray(piece.length)
      await sink(Buffer.from(piece))
      left -= piece.length
    }
  }

  async entry(): Promise<Record<string, unknown>> {
    const len = (await this.take(4)).readUInt32BE(0)
    if (len > MAX_ENTRY_JSON) throw new AppError('BACKUP-0001', { reason: 'entry' })
    try {
      return JSON.parse((await this.take(len)).toString('utf8')) as Record<string, unknown>
    } catch {
      throw new AppError('BACKUP-0001', { reason: 'entry' })
    }
  }
}

/** 백업 안의 상대 경로를 풀 자리 아래의 경로로. 밖으로 나가는 경로(.., 절대 경로)는 거부한다 */
export function safeJoin(root: string, rel: unknown): string {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > 4096) throw new AppError('BACKUP-0001', { reason: 'path' })
  const parts = rel.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..' || /[\\:\0]/.test(p)) || isAbsolute(rel)) throw new AppError('BACKUP-0001', { reason: 'path' })
  return join(root, ...parts)
}

export interface RestoreTargets {
  /** 앱 데이터와 워크스페이스를 풀 임시 폴더 */
  staging: string
  /** 노트 폴더를 풀 자리. 백업의 노트 폴더 경로와 기본 자리를 받아 정한다 */
  vault(original: string | undefined): string
  /** 더한 노트 폴더를 풀 자리 */
  root(key: string, original: string): string
}

export interface RestorePlan {
  vault?: string
  roots: { key: string; path: string }[]
  count: BackupCount
}

/** 백업을 푼다. 앱 데이터의 잠긴 값은 이 PC의 키 저장소로 다시 잠가 쓴다 */
export async function extractBackup(o: { path: string; key: Buffer; header: { headerBytes: number; hh: Buffer }; targets: RestoreTargets; secrets: BackupSecrets; log: ModuleLogger }): Promise<RestorePlan> {
  const fh = await open(o.path, 'r')
  const plan: RestorePlan = { roots: [], count: { files: 0, bytes: 0 } }
  try {
    const r = new Opener(fh, o.key, o.header.hh, o.header.headerBytes)
    const first = await r.entry()
    if (first['a'] !== 'meta' || typeof first['s'] !== 'number') throw new AppError('BACKUP-0001', { reason: 'meta' })
    const meta = JSON.parse((await r.take(first['s'])).toString('utf8')) as BackupMeta
    const rootDirs = new Map<string, string>()
    for (const x of Array.isArray(meta.roots) ? meta.roots : []) {
      if (typeof x?.key !== 'string' || !/^[\w-]{1,40}$/.test(x.key) || typeof x.path !== 'string') continue
      const to = o.targets.root(x.key, x.path)
      rootDirs.set(x.key, to)
      plan.roots.push({ key: x.key, path: to })
    }
    let vaultDir: string | undefined
    const dataDir = join(o.targets.staging, 'data')
    const wsDir = join(o.targets.staging, 'ws')
    await rm(o.targets.staging, { recursive: true, force: true })
    await mkdir(dataDir, { recursive: true })
    await mkdir(wsDir, { recursive: true })
    for (;;) {
      const e = await r.entry()
      if (typeof e['end'] === 'number') {
        if (e['end'] !== plan.count.files) throw new AppError('BACKUP-0001', { reason: 'count' })
        break
      }
      const area = e['a']
      const size = e['s']
      if (typeof area !== 'string' || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new AppError('BACKUP-0001', { reason: 'entry' })
      let root: string
      if (area === 'data') root = dataDir
      else if (area === 'ws') root = wsDir
      else if (area === 'vault') root = vaultDir ??= o.targets.vault(meta.vault)
      else if (area.startsWith('root:') && rootDirs.has(area.slice(5))) root = rootDirs.get(area.slice(5))!
      else throw new AppError('BACKUP-0001', { reason: 'area' })
      const dest = safeJoin(root, e['p'])
      await mkdir(dirname(dest), { recursive: true })
      if (area === 'data' && dest.endsWith('.json')) {
        const raw = await r.take(size)
        let body: Buffer = raw
        try {
          body = Buffer.from(JSON.stringify(resealJson(JSON.parse(raw.toString('utf8')), o.secrets))) as Buffer
        } catch (err) {
          if (err instanceof SyntaxError) body = raw
          else throw new AppError('BACKUP-0005', { reason: 'reseal' })
        }
        await writeFile(dest, body)
      } else {
        const out = await open(dest, 'w')
        try {
          await r.pipe(size, async (b) => void (await out.write(b)))
        } finally {
          await out.close()
        }
      }
      plan.count.files++
      plan.count.bytes += size
    }
    plan.vault = vaultDir ?? (meta.vault ? o.targets.vault(meta.vault) : undefined)
    if (plan.vault) await mkdir(plan.vault, { recursive: true })
  } catch (e) {
    await rm(o.targets.staging, { recursive: true, force: true }).catch(() => undefined)
    o.log.warn('backup.restore.failed', { code: e instanceof AppError ? e.code : 'BACKUP-0005', files: plan.count.files, cause: describeCause(e) })
    throw e instanceof AppError ? e : new AppError('BACKUP-0005', { reason: 'extract' })
  } finally {
    await fh.close()
  }
  o.log.info('backup.restore.staged', { files: plan.count.files, bytes: plan.count.bytes, roots: plan.roots.length })
  return plan
}

// ---- 켤 때 ----

export interface RestorePending {
  v: 1
  vault?: string
  roots: { key: string; path: string }[]
  files: number
}

/** 비어 있는 폴더인가(점으로 시작하는 숨은 것만 있어도 빈 것으로 본다) */
export function emptyDir(dir: string): boolean {
  try {
    return readdirSync(dir).every((n) => n.startsWith('.'))
  } catch {
    return true
  }
}

/** base가 비어 있으면 base, 아니면 "base (2)", "base (3)" … 가운데 빈 것 */
export function freeDir(base: string): string {
  if (emptyDir(base)) return base
  for (let i = 2; i < 1000; i++) {
    const p = `${base} (${i})`
    if (!existsSync(p)) return p
  }
  return `${base} (${Date.now()})`
}

function moveSync(from: string, to: string): void {
  try {
    renameSync(from, to)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
    cpSync(from, to, { recursive: true })
    rmSync(from, { recursive: true, force: true })
  }
}

/**
 * 앱을 켤 때 기기 키를 읽기 전에 부른다. 복구를 예약해 두었으면 임시 폴더의 것을 제자리로 옮긴다.
 * 지금 있던 것은 before-restore-<시각>로 비켜 둔다. 노트 폴더 자리는 설정에 적는다.
 */
export function applyRestore(o: { dataDir: string; wsRoot: string; log: ModuleLogger; now?: Date }): { files: number } | { failed: string } | undefined {
  const marker = join(o.dataDir, RESTORE_PENDING)
  if (!existsSync(marker)) return undefined
  const staging = join(o.dataDir, STAGING_DIR)
  let m: RestorePending
  try {
    m = JSON.parse(readFileSync(marker, 'utf8')) as RestorePending
    if (m.v !== 1 || !existsSync(join(staging, 'data'))) throw new Error('staging')
  } catch (e) {
    rmSync(marker, { force: true })
    rmSync(staging, { recursive: true, force: true })
    o.log.error('backup.restore.failed', { code: 'BACKUP-0005', cause: describeCause(e) })
    return { failed: 'BACKUP-0005' }
  }
  const stamp = (o.now ?? new Date()).toISOString().replace(/[:.]/g, '-')
  const aside = join(o.dataDir, `before-restore-${stamp}`)
  mkdirSync(aside, { recursive: true })
  let moved = 0
  for (const name of readdirSync(join(staging, 'data'))) {
    const to = join(o.dataDir, name)
    if (existsSync(to)) moveSync(to, join(aside, name))
    moveSync(join(staging, 'data', name), to)
    moved++
  }
  if (existsSync(join(staging, 'ws'))) {
    if (existsSync(o.wsRoot)) moveSync(o.wsRoot, join(aside, basename(o.wsRoot)))
    mkdirSync(dirname(o.wsRoot), { recursive: true })
    moveSync(join(staging, 'ws'), o.wsRoot)
  }
  // 노트 폴더와 더한 노트 폴더는 새 자리로 적는다
  const settingsPath = join(o.dataDir, 'settings.json')
  let s: Record<string, unknown> = { v: 1 }
  try {
    s = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>
  } catch {
    /* 설정이 없던 백업 */
  }
  if (m.vault) s['vault'] = m.vault
  else delete s['vault']
  if (m.roots.length) s['noteRoots'] = m.roots
  else delete s['noteRoots']
  writeFileSync(settingsPath, JSON.stringify(s, null, 2))
  // 옮긴 PC의 잠금 표시는 이 PC에 두지 않는다
  rmSync(join(o.dataDir, MOVED_FILE), { force: true })
  rmSync(staging, { recursive: true, force: true })
  rmSync(marker, { force: true })
  writeFileSync(join(o.dataDir, RESTORE_DONE), JSON.stringify({ v: 1, files: m.files, at: (o.now ?? new Date()).toISOString() }))
  o.log.info('backup.restored', { files: m.files, moved })
  return { files: m.files }
}
