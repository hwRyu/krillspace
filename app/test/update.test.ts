import { describe, expect, it, vi } from 'vitest'
import { CommandRegistry } from '../src/main/core/commands'
import { fakeEngine, feedOf, newer, registerUpdate, releasePage, Updater, type UpdateDeps, type UpdateEngine } from '../src/main/core/update'
import { electronEngine } from '../src/main/core/update-engine'
import type { UpdateStatus } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { makeLogger } from './helpers'

function make(o: Partial<UpdateDeps> & { latest?: string; fail?: { check?: boolean; download?: boolean } } = {}) {
  const logger = makeLogger()
  const seen: UpdateStatus[] = []
  const calls = { installed: 0, opened: 0, before: 0 }
  let auto = true
  let now = 1_000_000
  const engine = fakeEngine(o.latest ?? '0.3.0', { failCheck: o.fail?.check, failDownload: o.fail?.download, installed: () => calls.installed++ })
  const up = new Updater({
    current: '0.2.0',
    mode: 'install',
    engine,
    auto: () => auto,
    openPage: async () => {
      calls.opened++
    },
    beforeInstall: () => calls.before++,
    log: logger.module('update'),
    changed: (s) => seen.push(s),
    now: () => now,
    firstMs: 10,
    everyMs: 1000,
    ...o,
  })
  return { up, logger, seen, calls, setAuto: (v: boolean) => (auto = v), tick: (ms: number) => (now += ms) }
}

const codeOf = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === 'function' ? p() : p)
  } catch (e) {
    return e instanceof AppError ? e.code : String(e)
  }
  return undefined
}

describe('앱 업데이트', () => {
  it('버전은 숫자 세 마디로 견준다. 다른 모양은 새 것으로 보지 않는다', () => {
    expect(newer('0.2.1', '0.2.0')).toBe(true)
    expect(newer('0.10.0', '0.9.9')).toBe(true)
    expect(newer('1.0.0', '0.99.99')).toBe(true)
    expect(newer('0.2.0', '0.2.0')).toBe(false)
    expect(newer('0.1.9', '0.2.0')).toBe(false)
    expect(newer('0.3.0-beta.1', '0.2.0')).toBe(false)
    expect(newer('latest', '0.2.0')).toBe(false)
  })

  it('꾸린 앱의 배포 정보에서 GitHub 저장소를 읽고 내려받는 곳을 만든다', () => {
    const feed = feedOf('owner: someone\nrepo: some-app\nprovider: github\nupdaterCacheDirName: krillspace-updater\n')
    expect(feed).toEqual({ owner: 'someone', repo: 'some-app' })
    expect(releasePage(feed!)).toBe('https://github.com/someone/some-app/releases/latest')
    expect(feedOf('provider: "github"\nowner: \'a\'\nrepo: "b.c"\n')).toEqual({ owner: 'a', repo: 'b.c' })
    // 다른 곳이거나 이상한 이름이면 쓰지 않는다
    expect(feedOf('provider: generic\nurl: https://example.com/x\n')).toBeUndefined()
    expect(feedOf('provider: github\nowner: a/b\nrepo: c\n')).toBeUndefined()
    expect(feedOf('provider: github\nowner: a\n')).toBeUndefined()
    expect(feedOf('')).toBeUndefined()
  })

  it('손으로 확인하면 새 버전을 알리기만 하고, 단추로 내려받은 뒤 다시 시작해 설치한다', async () => {
    const t = make()
    expect(t.up.status()).toEqual({ current: '0.2.0', auto: true, mode: 'install', state: 'idle', page: true })
    const s = await t.up.check('manual', 'op1')
    expect(s).toMatchObject({ state: 'available', latest: '0.3.0', checkedAt: 1_000_000 })
    expect(t.seen.map((x) => x.state)).toEqual(['checking', 'available'])
    // 다 받기 전에는 설치하지 못한다
    expect(await codeOf(() => t.up.install())).toBe('CORE-0028')
    expect((await t.up.download('op2')).state).toBe('ready')
    expect(t.seen.map((x) => x.state)).toEqual(['checking', 'available', 'downloading', 'downloading', 'downloading', 'downloading', 'ready'])
    expect(t.seen.filter((x) => x.state === 'downloading').map((x) => x.percent)).toEqual([0, 10, 55, 100])
    // 다 받은 뒤에는 다시 알아보지 않는다
    expect((await t.up.check('manual')).state).toBe('ready')
    t.up.install('op3')
    expect(t.calls).toMatchObject({ installed: 1, before: 1 })
    const log = t.logger.query({})
    expect(log.find((l) => l.event === 'update.checked')).toMatchObject({ opId: 'op1', by: 'manual', current: '0.2.0', latest: '0.3.0', available: true })
    expect(log.find((l) => l.event === 'update.downloaded')).toMatchObject({ opId: 'op2', latest: '0.3.0' })
    expect(log.find((l) => l.event === 'update.installing')).toMatchObject({ opId: 'op3', latest: '0.3.0' })
    t.up.stop()
  })

  it('같거나 낮은 버전이면 최신이라고 한다', async () => {
    const t = make({ latest: '0.2.0' })
    expect(await t.up.check('manual')).toMatchObject({ state: 'none' })
    expect((await t.up.check('manual')).latest).toBeUndefined()
    // 받을 것이 없으면 내려받지 못한다
    expect(await codeOf(t.up.download())).toBe('CORE-0028')
    t.up.stop()
  })

  it('자동 업데이트가 켜져 있으면 켠 뒤 스스로 알아보고 내려받아 둔다. 그 뒤로는 정해 둔 간격으로 알아본다', async () => {
    vi.useFakeTimers()
    try {
      const t = make()
      t.up.schedule()
      await vi.advanceTimersByTimeAsync(9)
      expect(t.up.status().state).toBe('idle')
      await vi.advanceTimersByTimeAsync(5)
      expect(t.up.status()).toMatchObject({ state: 'ready', latest: '0.3.0' })
      expect(t.logger.query({ event: 'update.checked' })).toHaveLength(1)
      expect(t.logger.query({ event: 'update.checked' })[0]).toMatchObject({ by: 'auto' })
      t.up.stop()

      // 최신이면 하루(여기서는 1초) 뒤에 다시 알아본다
      const n = make({ latest: '0.2.0' })
      n.up.schedule()
      await vi.advanceTimersByTimeAsync(11)
      expect(n.logger.query({ event: 'update.checked' })).toHaveLength(1)
      n.tick(1000)
      await vi.advanceTimersByTimeAsync(1001)
      expect(n.logger.query({ event: 'update.checked' })).toHaveLength(2)
      n.up.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('자동 업데이트를 끄면 스스로는 알아보지 않는다. 손으로는 확인할 수 있다', async () => {
    vi.useFakeTimers()
    try {
      const t = make()
      t.setAuto(false)
      t.up.schedule()
      await vi.advanceTimersByTimeAsync(5000)
      expect(t.up.status()).toMatchObject({ auto: false, state: 'idle' })
      expect(t.logger.query({ event: 'update.checked' })).toHaveLength(0)
      // 손으로 확인해도 내려받지는 않는다
      expect((await t.up.check('manual')).state).toBe('available')
      await vi.advanceTimersByTimeAsync(5000)
      expect(t.up.status().state).toBe('available')
      expect(t.logger.query({ event: 'update.checked' })).toHaveLength(1)
      // 켜 두었다가 끄면 잡아 둔 것을 푼다
      const u = make({ latest: '0.2.0' })
      u.up.schedule()
      u.setAuto(false)
      u.up.schedule()
      await vi.advanceTimersByTimeAsync(5000)
      expect(u.logger.query({ event: 'update.checked' })).toHaveLength(0)
      t.up.stop()
      u.up.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('알리기만 하는 곳(맥, 압축을 풀어 쓰는 앱)에서는 내려받지 않고 내려받는 곳을 연다', async () => {
    vi.useFakeTimers()
    try {
      const t = make({ mode: 'notify' })
      t.up.schedule()
      await vi.advanceTimersByTimeAsync(11)
      expect(t.up.status()).toMatchObject({ mode: 'notify', state: 'available', latest: '0.3.0' })
      expect(await codeOf(t.up.download())).toBe('CORE-0028')
      await t.up.openPage()
      expect(t.calls).toMatchObject({ opened: 1, installed: 0 })
      t.up.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('CORE-0026 새 버전이 있는지 알아보지 못하면 실패로 남기고 다음에 다시 해 본다', async () => {
    const t = make({ fail: { check: true } })
    expect(await codeOf(t.up.check('manual', 'op1'))).toBe('CORE-0026')
    expect(t.up.status()).toMatchObject({ state: 'failed', code: 'CORE-0026' })
    // 로그에는 단계와 코드만 남는다(서버가 준 글은 남기지 않는다)
    const l = t.logger.query({ event: 'update.failed' })[0]
    expect(l).toMatchObject({ opId: 'op1', stage: 'check', by: 'manual', code: 'CORE-0026', sysCode: 'ENOTFOUND' })
    expect(JSON.stringify(l)).not.toContain('unreachable')
    t.up.stop()
  })

  it('스스로 알아보다 실패하면 하루를 기다리지 않고 더 일찍 다시 해 본다', async () => {
    vi.useFakeTimers()
    try {
      let down = true
      const engine: UpdateEngine = {
        check: async () => {
          if (down) throw Object.assign(new Error('offline'), { code: 'ENOTFOUND' })
          return { version: '0.3.0' }
        },
        download: async () => undefined,
        install: () => undefined,
      }
      const t = make({ engine, everyMs: 10_000, retryMs: 100 })
      t.up.schedule()
      await vi.advanceTimersByTimeAsync(11)
      expect(t.up.status()).toMatchObject({ state: 'failed', code: 'CORE-0026' })
      down = false
      t.tick(100)
      await vi.advanceTimersByTimeAsync(101)
      // 다시 알아보고 내려받기까지 했다. 다 받은 뒤에는 더 알아보지 않는다
      expect(t.up.status()).toMatchObject({ state: 'ready', latest: '0.3.0' })
      t.tick(60_000)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(t.logger.query({ event: 'update.checked' })).toHaveLength(1)
      t.up.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('CORE-0027 내려받다 실패하면 실패로 남기고 다시 내려받을 수 있다', async () => {
    let broken = true
    const engine: UpdateEngine = {
      check: async () => ({ version: '0.3.0' }),
      download: async () => {
        if (broken) throw Object.assign(new Error('sha512 mismatch at C:\\Users\\someone\\x.exe'), { statusCode: 404 })
      },
      install: () => undefined,
    }
    const t = make({ engine })
    await t.up.check('manual')
    expect(await codeOf(t.up.download('op1'))).toBe('CORE-0027')
    expect(t.up.status()).toMatchObject({ state: 'failed', code: 'CORE-0027', latest: '0.3.0' })
    const l = t.logger.query({ event: 'update.failed' })[0]
    expect(l).toMatchObject({ stage: 'download', code: 'CORE-0027', status: 404 })
    expect(JSON.stringify(l)).not.toContain('someone')
    broken = false
    expect((await t.up.download()).state).toBe('ready')
    t.up.stop()
  })

  it('CORE-0028 확인하지 않는 실행(꾸리지 않은 실행, 배포 정보 없음, 끔)에서는 아무것도 하지 않는다', async () => {
    vi.useFakeTimers()
    try {
      const t = make({ mode: 'off', reason: 'dev', engine: undefined, openPage: undefined })
      expect(t.up.status()).toEqual({ current: '0.2.0', auto: true, mode: 'off', reason: 'dev', state: 'idle', page: false })
      t.up.schedule()
      await vi.advanceTimersByTimeAsync(5000)
      expect(t.seen).toEqual([])
      expect(await codeOf(() => t.up.check('manual'))).toBe('CORE-0028')
      expect(await codeOf(t.up.download())).toBe('CORE-0028')
      expect(await codeOf(() => t.up.install())).toBe('CORE-0028')
      expect(await codeOf(t.up.openPage())).toBe('CORE-0028')
    } finally {
      vi.useRealTimers()
    }
  })

  it('명령은 모두 화면 전용이다(AI와 플러그인은 부르지 못한다)', async () => {
    const t = make()
    const commands = new CommandRegistry(t.logger)
    registerUpdate(commands, t.up)
    expect(commands.aiTools().some((x) => x.id.startsWith('update.'))).toBe(false)
    const run = (id: string, source: 'ui' | 'ai') => commands.execute(id, {}, { opId: 'op', source })
    expect(await run('update.status', 'ui')).toMatchObject({ state: 'idle', mode: 'install' })
    expect(await codeOf(run('update.check', 'ai'))).toBeDefined()
    expect(await codeOf(run('update.install', 'ai'))).toBeDefined()
    expect(await run('update.check', 'ui')).toMatchObject({ state: 'available' })
    expect(await run('update.download', 'ui')).toMatchObject({ state: 'ready' })
    expect(await run('update.install', 'ui')).toEqual({ ok: true })
    expect(await run('update.openPage', 'ui')).toEqual({ ok: true })
    expect(t.calls).toEqual({ installed: 1, opened: 1, before: 1 })
    t.up.stop()
  })
})

describe('업데이트 엔진(electron-updater를 감싼 것)', () => {
  function lib(o: { version?: string; none?: boolean } = {}) {
    const listeners = new Map<string, ((a: never) => void)[]>()
    const calls: string[] = []
    const autoUpdater = {
      autoDownload: true,
      autoInstallOnAppQuit: false,
      allowPrerelease: true,
      allowDowngrade: true,
      logger: {} as unknown,
      on(name: string, fn: (a: never) => void) {
        listeners.set(name, [...(listeners.get(name) ?? []), fn])
        return this
      },
      removeListener(name: string, fn: (a: never) => void) {
        listeners.set(name, (listeners.get(name) ?? []).filter((f) => f !== fn))
        return this
      },
      checkForUpdates: async () => {
        calls.push('check')
        return o.none ? null : { updateInfo: { version: o.version ?? '0.3.0' } }
      },
      downloadUpdate: async () => {
        calls.push('download')
        for (const fn of listeners.get('download-progress') ?? []) fn({ percent: 42.4 } as never)
        return []
      },
      quitAndInstall: (silent: boolean, run: boolean) => calls.push(`install:${silent}:${run}`),
    }
    return { autoUpdater, listeners, calls }
  }

  it('스스로 내려받지 않게 하고, 로그를 받지 않으며, 다 받은 것은 앱을 끌 때 설치하게 한다', async () => {
    const l = lib()
    let loads = 0
    const engine = electronEngine(() => {
      loads++
      return l as never
    })
    // 쓰기 전에는 라이브러리를 불러오지 않는다
    expect(loads).toBe(0)
    expect(await engine.check()).toEqual({ version: '0.3.0' })
    expect(l.autoUpdater).toMatchObject({ autoDownload: false, autoInstallOnAppQuit: true, allowPrerelease: false, allowDowngrade: false, logger: null })
    // 'error' 이벤트를 듣는 곳이 있다(없으면 예외가 되어 앱이 죽는다)
    expect(l.listeners.get('error')).toHaveLength(1)
    const seen: number[] = []
    await engine.download((p) => seen.push(p))
    expect(seen).toEqual([42.4])
    expect(l.listeners.get('download-progress')).toEqual([])
    engine.install()
    expect(l.calls).toEqual(['check', 'download', 'install:true:true'])
    expect(loads).toBe(1)
  })

  it('라이브러리가 알아보지 않으면(꾸리지 않은 실행) CORE-0028', async () => {
    const engine = electronEngine(() => lib({ none: true }) as never)
    expect(await codeOf(engine.check())).toBe('CORE-0028')
  })
})
