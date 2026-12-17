// 워크스페이스 데이터(채널·채팅 기록, 공유 노트, 첨부 파일)의 자리.
// 기본은 앱 데이터 폴더의 workspaces이고, 사용자가 다른 폴더(예: D:\Krillspace)를 고르면 그 아래 workspaces를 쓴다.
// 자리 정보는 앱 데이터 폴더의 data-location.json에 둔다. 앱이 켜질 때 가장 먼저 읽어야 하므로 이것은 옮기지 않는다.
// 설정, 색인, 기기 키, 로그처럼 작은 것은 앱 데이터 폴더에 그대로 둔다.
//
// 옮기기는 다음에 앱을 켤 때, 워크스페이스를 열기 전에 한다(옮기는 동안 기록이 바뀌지 않게).
//   1. 복사: 새 자리 옆의 임시 폴더(workspaces.moving)로 복사
//   2. 확인: 두 쪽의 파일 목록과 크기가 같은지
//   3. 바꾸기: 임시 폴더를 workspaces로 이름 바꾸고 자리 정보를 새 자리로
//   4. 정리: 예전 자리를 지운다
// 단계는 data-location.json에 적어 두므로 도중에 꺼져도 다음에 켤 때 이어서 하거나 되돌린다.
// 3 전에 실패하면 예전 자리를 그대로 쓰고, 화면에 한 번 알린다(failed).
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from './log'
import { JsonFile } from './store'

export const WS_DIR = 'workspaces'

export interface DataLocationFile {
  v: 1
  /** 고른 폴더. 없으면 앱 데이터 폴더(기본) */
  dir?: string
  /** 다음에 켤 때 할 옮기기. to가 null이면 기본 자리로 */
  move?: { to: string | null; phase: 'copy' } | { old: string; phase: 'clean' }
  /** 지난 옮기기가 실패한 코드. 화면이 한 번 보이고 지운다 */
  failed?: string
}

export interface DataLocationView {
  /** 지금 쓰는 워크스페이스 데이터 폴더 */
  path: string
  custom: boolean
  /** 다음에 켤 때 옮길 자리(워크스페이스 데이터 폴더). 없으면 예약 없음 */
  pending?: string
  failed?: string
  /** 고른 폴더가 없다(드라이브가 빠짐 등). 이때 워크스페이스 목록이 비어 보인다 */
  missing?: boolean
}

type Progress = (done: number, total: number) => void

/** 폴더 안의 파일(상대 경로 → 크기). 링크는 따라가지 않는다 */
async function listFiles(root: string): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const walk = async (dir: string) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) await walk(p)
      else if (e.isFile()) out.set(relative(root, p), (await stat(p)).size)
    }
  }
  if (existsSync(root)) await walk(root)
  return out
}

function sameFiles(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false
  for (const [k, v] of a) if (b.get(k) !== v) return false
  return true
}

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep)

export class DataLocation {
  private readonly file: JsonFile<DataLocationFile>
  private data: DataLocationFile

  constructor(
    private readonly appData: string,
    private readonly log: ModuleLogger,
    /** 시험용: 남은 공간(바이트). 기본은 파일 시스템에 묻는다 */
    private readonly freeSpace: (dir: string) => Promise<number> = async (dir) => {
      const s = await statfs(dir)
      return s.bavail * s.bsize
    },
  ) {
    this.file = new JsonFile<DataLocationFile>(join(appData, 'data-location.json'), () => ({ v: 1 }), log)
    this.data = this.file.read()
  }

  private rootOf(dir: string | null | undefined): string {
    return resolve(dir ?? this.appData, WS_DIR)
  }

  /** 지금 쓰는 워크스페이스 데이터 폴더 */
  root(): string {
    return this.rootOf(this.data.dir)
  }

  view(): DataLocationView {
    const m = this.data.move
    return {
      path: this.root(),
      custom: this.data.dir !== undefined,
      pending: m?.phase === 'copy' ? this.rootOf(m.to) : undefined,
      failed: this.data.failed,
      missing: this.data.dir !== undefined && !existsSync(this.data.dir) ? true : undefined,
    }
  }

  private save() {
    this.file.write(this.data)
  }

  /** 켤 때 부른다: 고른 폴더가 없으면 알린다(드라이브가 빠졌으면 다시 붙이고 켠다) */
  checkPresent(): boolean {
    if (this.data.dir === undefined || existsSync(this.data.dir)) return true
    this.log.warn('data.missing', { code: 'STORE-0013' })
    return false
  }

  /** 지난번에 끝내지 못한 정리(예전 자리 지우기)가 남았는가 */
  cleaning(): boolean {
    return this.data.move?.phase === 'clean'
  }

  /** 화면이 실패를 보였다 */
  clearFailed(): void {
    if (this.data.failed === undefined) return
    delete this.data.failed
    this.save()
  }

  /** 예약한 옮기기를 그만둔다 */
  cancel(): void {
    if (this.data.move?.phase !== 'copy') return
    delete this.data.move
    this.save()
  }

  /**
   * 다음에 켤 때 dir(null이면 기본 자리)로 옮기도록 예약한다.
   * 쓸 수 없는 폴더면 STORE-0009, 자리가 모자라면 STORE-0010
   */
  async schedule(dir: string | null): Promise<DataLocationView> {
    const from = this.root()
    const to = this.rootOf(dir)
    const parent = dirname(to)
    const reason = (why: string) => new AppError('STORE-0009', { reason: why })
    if (to === from) {
      // 지금 자리를 다시 골랐다: 예약만 지운다
      this.cancel()
      return this.view()
    }
    if (inside(to, from) || inside(from, to)) throw reason('inside')
    if (existsSync(to) && readdirSync(to).length) throw reason('exists')
    if (existsSync(to + '.moving')) rmSync(to + '.moving', { recursive: true, force: true })
    try {
      mkdirSync(parent, { recursive: true })
      const probe = join(parent, `.krillspace-probe-${process.pid}`)
      writeFileSync(probe, 'x')
      rmSync(probe)
    } catch (e) {
      const err = reason('write')
      this.log.warn('data.move.rejected', { code: err.code, reason: 'write', cause: describeCause(e) })
      throw err
    }
    const need = [...(await listFiles(from)).values()].reduce((a, b) => a + b, 0)
    try {
      const free = await this.freeSpace(parent)
      // 복사하는 동안 두 벌이 있으므로 조금 넉넉히 본다
      if (free < need * 1.05 + 16 * 1024 * 1024) {
        const err = new AppError('STORE-0010', { need, free })
        this.log.warn('data.move.rejected', { code: err.code, need, free })
        throw err
      }
    } catch (e) {
      if (e instanceof AppError) throw e
      // 남은 자리를 알 수 없는 파일 시스템이면 복사하면서 본다
    }
    this.data.move = { to: dir, phase: 'copy' }
    this.save()
    this.log.info('data.move.scheduled', { custom: dir !== null, bytes: need })
    return this.view()
  }

  /**
   * 앱을 켤 때 워크스페이스를 열기 전에 부른다. 예약한 옮기기를 하고, 지난번에 끝내지 못한 정리를 마저 한다.
   * 실패하면 예전 자리를 그대로 쓴다(던지지 않는다)
   */
  async settle(progress?: Progress): Promise<void> {
    const m = this.data.move
    if (!m) return
    if (m.phase === 'clean') return this.clean(m.old)
    const from = this.root()
    const to = this.rootOf(m.to)
    const staging = to + '.moving'
    let op = 'list'
    try {
      const files = await listFiles(from)
      const total = [...files.values()].reduce((a, b) => a + b, 0)
      if (existsSync(to) && readdirSync(to).length) {
        // 바꾸기 직전에 꺼졌으면 새 자리에 이미 다 있다. 같은지 보고 이어 간다
        op = 'exists'
        if (!sameFiles(files, await listFiles(to))) throw new AppError('STORE-0011', { op })
      } else {
        op = 'copy'
        await rm(staging, { recursive: true, force: true })
        await mkdir(staging, { recursive: true })
        let done = 0
        for (const [rel, size] of files) {
          const dst = join(staging, rel)
          await mkdir(dirname(dst), { recursive: true })
          await copyFile(join(from, rel), dst)
          done += size
          progress?.(done, total)
        }
        op = 'verify'
        if (!sameFiles(files, await listFiles(staging))) throw new AppError('STORE-0011', { op })
        op = 'rename'
        if (existsSync(to)) await rm(to, { recursive: true, force: true }) // 비어 있는 폴더
        await mkdir(dirname(to), { recursive: true })
        await rename(staging, to)
      }
      // 여기서부터 새 자리를 쓴다
      if (m.to === null) delete this.data.dir
      else this.data.dir = m.to
      this.data.move = { old: from, phase: 'clean' }
      delete this.data.failed
      this.save()
      this.log.info('data.moved', { files: files.size, bytes: total, custom: m.to !== null })
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('STORE-0011', { op }, e)
      this.log.error('data.move.failed', { code: err.code, op, cause: err.cause === undefined ? undefined : describeCause(err.cause) })
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
      delete this.data.move
      this.data.failed = err.code
      this.save()
      return
    }
    await this.clean(from)
  }

  /** 옮긴 뒤 예전 자리를 지운다. 지우지 못하면(파일이 잠김 등) 다음에 켤 때 다시 한다 */
  private async clean(old: string): Promise<void> {
    try {
      // 지금 쓰는 자리는 절대 지우지 않는다
      if (!inside(this.root(), old) && !inside(old, this.root())) await rm(old, { recursive: true, force: true })
      delete this.data.move
      this.save()
    } catch (e) {
      this.log.warn('data.clean.failed', { code: 'STORE-0012', cause: describeCause(e) })
    }
  }
}
