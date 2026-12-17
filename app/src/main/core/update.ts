// 앱 업데이트: 새 버전이 나왔는지 알아보고, 설치할 수 있는 곳에서는 내려받아 다음에 켤 때(또는 "다시 시작")에 설치한다.
// - 무엇을 하는지는 실행 환경이 정한다(mode):
//   install  윈도우에 설치 파일(NSIS)로 설치한 앱. 내려받아 설치까지 한다
//   notify   그 밖의 꾸린 앱(맥, 압축을 풀어 쓰는 앱). 새 버전을 알리고 내려받는 곳을 브라우저로 연다
//            (맥은 코드 서명이 있어야 앱을 바꿔 넣을 수 있다. 서명을 갖추면 install로 넓힌다)
//   off      확인하지 않는다(reason: dev 꾸리지 않은 실행, feed 배포 정보가 없음, env 실행 환경이 끔)
// - "자동 업데이트" 설정(auto)이 켜져 있으면 켠 뒤 잠깐 있다가, 그 뒤로 하루에 한 번 스스로 알아보고(install이면 내려받기까지) 알린다.
//   꺼져 있으면 스스로는 아무것도 하지 않고, 설정 창의 "지금 확인"을 누를 때만 알아본다.
// - 실제로 내려받고 설치하는 일은 엔진(UpdateEngine: electron-updater를 감싼 것)이 한다. 내려받은 파일은 엔진이 배포 정보의 해시와 견준다.
// - 명령은 모두 화면 전용이다(AI·플러그인이 앱을 바꿔 넣거나 다시 시작하게 하지 못한다).
// - 로그에는 버전, 단계, 코드만 남긴다(주소, 경로, 서버가 준 글은 남기지 않는다).
import { z } from 'zod'
import { AppError } from '../../shared/codes'
import type { UpdateStatus } from '../../shared/api'
import type { CommandRegistry } from './commands'
import type { ModuleLogger } from './log'

/** 켠 뒤 처음 알아볼 때까지 */
export const FIRST_MS = 30_000
/** 그 뒤로 알아보는 간격 */
export const EVERY_MS = 24 * 60 * 60 * 1000
/** 알아보거나 내려받다 실패했을 때 다시 해 보는 간격(켤 때 네트워크가 없던 노트북 등) */
export const RETRY_MS = 60 * 60 * 1000

export type UpdateMode = UpdateStatus['mode']
export type UpdateOffReason = NonNullable<UpdateStatus['reason']>

export interface UpdateEngine {
  /** 배포된 가장 새 버전. 닿지 못하면 던진다 */
  check(): Promise<{ version: string }>
  /** 방금 알아본 새 버전을 내려받는다 */
  download(progress: (percent: number) => void): Promise<void>
  /** 앱을 끝내고 내려받은 것을 설치한 뒤 다시 켠다 */
  install(): void
}

export interface UpdateDeps {
  /** 지금 버전 */
  current: string
  mode: UpdateMode
  /** mode가 off인 까닭 */
  reason?: UpdateOffReason
  engine?: UpdateEngine
  /** "자동 업데이트" 설정 */
  auto(): boolean
  /** 내려받는 곳(릴리스 페이지)을 브라우저로 연다. 없으면 열 곳이 없다 */
  openPage?: () => Promise<void>
  /** 설치하려고 앱을 끝내기 직전(창을 숨기지 않고 닫게 한다) */
  beforeInstall?: () => void
  log: ModuleLogger
  changed(status: UpdateStatus): void
  now?: () => number
  firstMs?: number
  everyMs?: number
  retryMs?: number
}

const VERSION = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/

/** a가 b보다 새 버전인가. 숫자 세 마디(1.2.3)가 아니면 새 것으로 보지 않는다(시험판 이름 등) */
export function newer(a: string, b: string): boolean {
  const x = VERSION.exec(a)
  const y = VERSION.exec(b)
  if (!x || !y) return false
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i])
    if (d !== 0) return d > 0
  }
  return false
}

const REPO_PART = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/

/**
 * 꾸린 앱에 든 배포 정보(resources/app-update.yml)에서 GitHub 저장소를 읽는다.
 * 설치 파일을 만들 때 electron-builder가 publish 설정으로 적어 넣는다. 다른 모양이면 undefined
 */
export function feedOf(yml: string): { owner: string; repo: string } | undefined {
  const get = (key: string) => new RegExp(`^${key}:\\s*['"]?([^'"\\s#]+)['"]?\\s*$`, 'm').exec(yml)?.[1]
  if (get('provider') !== 'github') return undefined
  const owner = get('owner')
  const repo = get('repo')
  if (!owner || !repo || !REPO_PART.test(owner) || !REPO_PART.test(repo)) return undefined
  return { owner, repo }
}

/** 새 버전을 내려받는 곳 */
export const releasePage = (feed: { owner: string; repo: string }): string => `https://github.com/${feed.owner}/${feed.repo}/releases/latest`

/** 엔진이 던진 것에서 로그에 남겨도 되는 것만 고른다(상태 번호, 시스템 오류 코드) */
function causeOf(e: unknown): { status?: number; sysCode?: string } {
  const o = (e ?? {}) as { statusCode?: unknown; code?: unknown }
  return {
    ...(typeof o.statusCode === 'number' ? { status: o.statusCode } : {}),
    ...(typeof o.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(o.code) ? { sysCode: o.code } : {}),
  }
}

export class Updater {
  private state: UpdateStatus['state'] = 'idle'
  private latest?: string
  private percent?: number
  private checkedAt?: number
  private code?: string
  private timer?: ReturnType<typeof setTimeout>
  private running?: Promise<UpdateStatus>
  private stopped = false

  constructor(private d: UpdateDeps) {}

  private get now(): number {
    return (this.d.now ?? Date.now)()
  }

  status(): UpdateStatus {
    return {
      current: this.d.current,
      auto: this.d.auto(),
      mode: this.d.mode,
      ...(this.d.mode === 'off' && this.d.reason ? { reason: this.d.reason } : {}),
      state: this.state,
      ...(this.latest ? { latest: this.latest } : {}),
      ...(this.state === 'downloading' && this.percent !== undefined ? { percent: this.percent } : {}),
      ...(this.checkedAt ? { checkedAt: this.checkedAt } : {}),
      ...(this.state === 'failed' && this.code ? { code: this.code } : {}),
      page: !!this.d.openPage,
    }
  }

  private set(state: UpdateStatus['state'], code?: string): void {
    this.state = state
    this.code = code
    this.d.changed(this.status())
  }

  /** 켤 때와 "자동 업데이트" 설정이 바뀔 때 부른다. 켜져 있으면 알아볼 때를 잡고, 꺼져 있으면 잡아 둔 것을 푼다 */
  schedule(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    // 다 받았으면 설치만 남았다. 받는 중이면 끝날 때(download) 다시 잡는다
    if (this.stopped || this.d.mode === 'off' || !this.d.auto() || this.state === 'ready' || this.state === 'downloading') return
    // 이미 알아본 적이 있으면 그때부터 하루 뒤(설정을 껐다 켰다고 곧바로 다시 알아보지 않는다). 실패했으면 더 일찍 다시 해 본다
    const every = this.state === 'failed' ? Math.min(this.d.retryMs ?? RETRY_MS, this.d.everyMs ?? EVERY_MS) : (this.d.everyMs ?? EVERY_MS)
    const wait = this.checkedAt ? Math.max(0, this.checkedAt + every - this.now) : (this.d.firstMs ?? FIRST_MS)
    this.timer = setTimeout(() => {
      this.timer = undefined
      // 스스로 알아보다 난 실패는 상태와 로그에만 남긴다(다음 차례에 다시 해 본다)
      void this.check('auto').catch(() => undefined)
    }, wait)
    this.timer.unref?.()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }

  private engine(): UpdateEngine {
    if (this.d.mode === 'off' || !this.d.engine) throw new AppError('CORE-0028', { reason: this.d.reason ?? 'feed' })
    return this.d.engine
  }

  /** 새 버전이 있는지 알아본다. 스스로 알아본 것(auto)이고 설치할 수 있는 곳이면 내려받기까지 한다 */
  check(by: 'auto' | 'manual', opId?: string): Promise<UpdateStatus> {
    const engine = this.engine()
    // 내려받는 중이거나 다 받은 뒤에는 다시 알아보지 않는다(받은 것을 설치하면 된다)
    if (this.state === 'downloading' || this.state === 'ready') return Promise.resolve(this.status())
    if (this.running) return this.running
    this.running = this.checkNow(engine, by, opId).finally(() => {
      this.running = undefined
      this.schedule()
    })
    return this.running
  }

  private async checkNow(engine: UpdateEngine, by: 'auto' | 'manual', opId?: string): Promise<UpdateStatus> {
    this.set('checking')
    let found: { version: string }
    try {
      found = await engine.check()
    } catch (e) {
      this.checkedAt = this.now
      const err = e instanceof AppError ? e : new AppError('CORE-0026', causeOf(e))
      this.d.log.warn('update.failed', { ...(opId ? { opId } : {}), stage: 'check', by, code: err.code, ...causeOf(e) })
      this.set('failed', err.code)
      throw err
    }
    this.checkedAt = this.now
    const available = newer(found.version, this.d.current)
    this.d.log.info('update.checked', { ...(opId ? { opId } : {}), by, current: this.d.current, latest: VERSION.test(found.version) ? found.version : '?', available })
    if (!available) {
      this.latest = undefined
      this.set('none')
      return this.status()
    }
    this.latest = found.version
    this.set('available')
    // 자동 업데이트가 켜져 있고 설치할 수 있는 곳이면 내려받아 둔다. 손으로 확인한 것은 사용자가 단추로 받는다
    if (by === 'auto' && this.d.mode === 'install') await this.download(opId).catch(() => undefined)
    return this.status()
  }

  /** 알아본 새 버전을 내려받는다(설치할 수 있는 곳에서만) */
  async download(opId?: string): Promise<UpdateStatus> {
    const engine = this.engine()
    if (this.d.mode !== 'install') throw new AppError('CORE-0028', { reason: 'mode' })
    if (this.state === 'ready' || this.state === 'downloading') return this.status()
    if (this.state !== 'available' && !(this.state === 'failed' && this.latest)) throw new AppError('CORE-0028', { reason: 'state' })
    this.percent = 0
    this.set('downloading')
    let shown = 0
    try {
      await engine.download((p) => {
        const percent = Math.max(0, Math.min(100, Math.round(p)))
        // 화면에는 5%씩만 알린다(진행 알림이 매우 잦다)
        if (percent < shown + 5 && percent < 100) return
        shown = percent
        this.percent = percent
        this.d.changed(this.status())
      })
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('CORE-0027', causeOf(e))
      this.d.log.warn('update.failed', { ...(opId ? { opId } : {}), stage: 'download', code: err.code, ...causeOf(e) })
      this.set('failed', err.code)
      this.schedule()
      throw err
    }
    this.percent = undefined
    this.d.log.info('update.downloaded', { ...(opId ? { opId } : {}), latest: this.latest ?? '?' })
    this.set('ready')
    return this.status()
  }

  /** 앱을 끝내고 내려받은 것을 설치한 뒤 다시 켠다 */
  install(opId?: string): void {
    const engine = this.engine()
    if (this.state !== 'ready') throw new AppError('CORE-0028', { reason: 'state' })
    this.d.log.info('update.installing', { ...(opId ? { opId } : {}), latest: this.latest ?? '?' })
    this.d.beforeInstall?.()
    engine.install()
  }

  async openPage(): Promise<void> {
    if (!this.d.openPage) throw new AppError('CORE-0028', { reason: 'feed' })
    await this.d.openPage()
  }
}

/** 시험용 엔진: 정해 둔 버전이 배포된 것처럼 군다(내려받기는 흉내만 내고, 설치는 불렸다는 것만 적는다) */
export function fakeEngine(version: string, o: { failCheck?: boolean; failDownload?: boolean; installed?: () => void } = {}): UpdateEngine {
  return {
    check: async () => {
      if (o.failCheck) throw Object.assign(new Error('unreachable'), { code: 'ENOTFOUND' })
      return { version }
    },
    download: async (progress) => {
      for (const p of [10, 55, 100]) progress(p)
      if (o.failDownload) throw Object.assign(new Error('broken'), { statusCode: 404 })
    },
    install: () => o.installed?.(),
  }
}

export function registerUpdate(commands: CommandRegistry, up: Updater): void {
  commands.register({
    id: 'update.status',
    title: 'App update status',
    module: 'update',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    args: z.object({}),
    run: () => up.status(),
  })
  commands.register({
    id: 'update.check',
    title: 'Check for app updates',
    module: 'update',
    readOnly: true,
    uiOnly: true,
    args: z.object({}),
    run: (_a, ctx) => up.check('manual', ctx.opId),
  })
  commands.register({
    id: 'update.download',
    title: 'Download the app update',
    module: 'update',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: (_a, ctx) => up.download(ctx.opId),
  })
  commands.register({
    id: 'update.install',
    title: 'Restart and install the app update',
    module: 'update',
    readOnly: false,
    // 앱을 끝내고 바꿔 넣는다: 사용자가 화면에서 누를 때만
    uiOnly: true,
    args: z.object({}),
    run: (_a, ctx) => {
      up.install(ctx.opId)
      return { ok: true }
    },
  })
  commands.register({
    id: 'update.openPage',
    title: 'Open the download page',
    module: 'update',
    readOnly: true,
    uiOnly: true,
    args: z.object({}),
    run: async () => {
      await up.openPage()
      return { ok: true }
    },
  })
}
