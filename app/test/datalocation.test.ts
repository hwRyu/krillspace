import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DataLocation, type DataLocationFile } from '../src/main/core/datalocation'
import { AppError } from '../src/shared/codes'
import { makeLogger, tmp } from './helpers'
import { Clock, Wire, node } from './sync-helpers'

function setup(free?: number) {
  const appData = tmp()
  const logs = join(appData, 'logs')
  const logger = makeLogger(logs)
  const make = () => new DataLocation(appData, logger.module('core'), free === undefined ? undefined : async () => free)
  const root = join(appData, 'workspaces')
  // 워크스페이스 하나 분량의 파일
  mkdirSync(join(root, 'a'.repeat(32), 'chan'), { recursive: true })
  mkdirSync(join(root, 'a'.repeat(32), 'blobs'), { recursive: true })
  writeFileSync(join(root, 'a'.repeat(32), 'meta.json'), 'meta')
  writeFileSync(join(root, 'a'.repeat(32), 'chan', 'c1.log'), 'x'.repeat(1000))
  writeFileSync(join(root, 'a'.repeat(32), 'blobs', 'h1'), Buffer.alloc(5000, 7))
  const events = () =>
    readdirSync(logs)
      .flatMap((f) => readFileSync(join(logs, f), 'utf8').split('\n'))
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { event: string; code?: string; [k: string]: unknown })
  const saved = () => JSON.parse(readFileSync(join(appData, 'data-location.json'), 'utf8')) as DataLocationFile
  return { appData, root, make, events, saved }
}

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e instanceof AppError ? e.code : String(e)
  }
  return 'ok'
}

describe('워크스페이스 데이터 위치', () => {
  it('기본은 앱 데이터 폴더의 workspaces. 고른 폴더로 옮기기를 예약하고, 다음에 켤 때 복사·확인·바꾸기·예전 자리 지우기를 한다', async () => {
    const t = setup()
    const loc = t.make()
    expect(loc.view()).toEqual({ path: resolve(t.root), custom: false })
    const target = join(tmp(), 'D 드라이브')
    const v = await loc.schedule(target)
    expect(v.pending).toBe(resolve(target, 'workspaces'))
    // 예약만 했으므로 아직 예전 자리
    expect(loc.root()).toBe(resolve(t.root))
    expect(existsSync(t.root)).toBe(true)

    // 다시 켠다
    const next = t.make()
    const seen: number[] = []
    await next.settle((done) => seen.push(done))
    expect(next.root()).toBe(resolve(target, 'workspaces'))
    expect(next.view()).toEqual({ path: resolve(target, 'workspaces'), custom: true })
    expect(readFileSync(join(target, 'workspaces', 'a'.repeat(32), 'chan', 'c1.log'), 'utf8')).toBe('x'.repeat(1000))
    expect(readFileSync(join(target, 'workspaces', 'a'.repeat(32), 'blobs', 'h1')).length).toBe(5000)
    expect(existsSync(t.root)).toBe(false)
    expect(existsSync(join(target, 'workspaces.moving'))).toBe(false)
    expect(seen.at(-1)).toBe(6004)
    expect(t.saved()).toEqual({ v: 1, dir: target })
    expect(t.events().find((e) => e.event === 'data.moved')).toMatchObject({ files: 3, bytes: 6004, custom: true })
    // 로그에 경로는 없다
    expect(JSON.stringify(t.events())).not.toContain('D 드라이브')

    // 기본 자리로 되돌리기
    await next.schedule(null)
    const back = t.make()
    await back.settle()
    expect(back.view()).toEqual({ path: resolve(t.root), custom: false })
    expect(readFileSync(join(t.root, 'a'.repeat(32), 'meta.json'), 'utf8')).toBe('meta')
    expect(existsSync(join(target, 'workspaces'))).toBe(false)
  })

  it('지금 자리 안이나 바깥, 차 있는 폴더, 쓸 수 없는 폴더는 고를 수 없다', async () => {
    const t = setup()
    const loc = t.make()
    expect(await codeOf(loc.schedule(join(t.root, 'a'.repeat(32))))).toBe('STORE-0009')
    const full = tmp()
    mkdirSync(join(full, 'workspaces'))
    writeFileSync(join(full, 'workspaces', '남의 파일'), 'x')
    expect(await codeOf(loc.schedule(full))).toBe('STORE-0009')
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const ro = tmp()
      chmodSync(ro, 0o500)
      expect(await codeOf(loc.schedule(ro))).toBe('STORE-0009')
      chmodSync(ro, 0o700)
      // Windows는 폴더의 읽기 전용 표시로 쓰기를 막지 않는다
      expect(t.events().filter((e) => e.event === 'data.move.rejected').map((e) => e.reason)).toContain('write')
    }
    // 같은 자리를 다시 고르면 예약을 지운다
    await loc.schedule(tmp())
    expect(loc.view().pending).toBeDefined()
    await loc.schedule(t.appData)
    expect(loc.view().pending).toBeUndefined()
  })

  it('남은 공간이 모자라면 예약하지 않는다', async () => {
    // 남은 공간을 흉내 낸다(실제로 큰 파일을 만들지 않으려고)
    const t = setup(1024)
    const loc = t.make()
    expect(await codeOf(loc.schedule(tmp()))).toBe('STORE-0010')
    expect(loc.view().pending).toBeUndefined()
    expect(t.events().find((e) => e.code === 'STORE-0010')).toMatchObject({ event: 'data.move.rejected', need: 6004 })
  })

  it('옮기다 실패하면 예전 자리를 그대로 쓰고 한 번 알린다', async () => {
    const t = setup()
    const loc = t.make()
    const target = tmp()
    await loc.schedule(target)
    // 예약한 뒤 새 자리를 쓸 수 없게 된다(드라이브가 빠짐 등): 폴더 자리에 파일이 있으면 그 안에 만들 수 없다
    rmSync(target, { recursive: true })
    writeFileSync(target, 'x')
    const next = t.make()
    await next.settle()
    expect(next.root()).toBe(resolve(t.root))
    expect(next.view().failed).toBe('STORE-0011')
    expect(existsSync(join(t.root, 'a'.repeat(32), 'meta.json'))).toBe(true)
    expect(t.events().find((e) => e.event === 'data.move.failed')).toMatchObject({ code: 'STORE-0011' })
    next.clearFailed()
    expect(t.make().view()).toEqual({ path: resolve(t.root), custom: false })
  })

  it('바꾸기 직전에 꺼졌으면 다음에 켤 때 새 자리의 파일을 확인하고 이어 간다. 다르면 예전 자리를 쓴다', async () => {
    const t = setup()
    const target = tmp()
    await t.make().schedule(target)
    // 복사와 이름 바꾸기를 끝낸 상태를 흉내 낸다
    const { cpSync } = await import('node:fs')
    cpSync(t.root, join(target, 'workspaces'), { recursive: true })
    const next = t.make()
    await next.settle()
    expect(next.root()).toBe(resolve(target, 'workspaces'))
    expect(existsSync(t.root)).toBe(false)

    const u = setup()
    const other = tmp()
    await u.make().schedule(other)
    mkdirSync(join(other, 'workspaces'))
    writeFileSync(join(other, 'workspaces', '남의 파일'), 'x')
    const again = u.make()
    await again.settle()
    expect(again.root()).toBe(resolve(u.root))
    expect(again.view().failed).toBe('STORE-0011')
    expect(u.events().find((e) => e.event === 'data.move.failed')).toMatchObject({ op: 'exists' })
    expect(readFileSync(join(other, 'workspaces', '남의 파일'), 'utf8')).toBe('x')
  })

  it('예전 자리를 지우지 못하면 다음에 켤 때 다시 지운다', async () => {
    const t = setup()
    const target = tmp()
    await t.make().schedule(target)
    // 정리 단계에서 멈춘 상태를 흉내 낸다
    writeFileSync(join(t.appData, 'data-location.json'), JSON.stringify({ v: 1, dir: target, move: { old: t.root, phase: 'clean' } }))
    mkdirSync(join(target, 'workspaces'))
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      chmodSync(t.appData, 0o500)
      await t.make().settle()
      chmodSync(t.appData, 0o700)
      expect(t.events().find((e) => e.event === 'data.clean.failed')).toMatchObject({ code: 'STORE-0012' })
      expect(existsSync(t.root)).toBe(true)
    }
    const again = t.make()
    await again.settle()
    expect(existsSync(t.root)).toBe(false)
    expect(t.saved()).toEqual({ v: 1, dir: target })
  })

  it('예약을 그만둘 수 있다', async () => {
    const t = setup()
    const loc = t.make()
    await loc.schedule(tmp())
    loc.cancel()
    expect(t.make().view().pending).toBeUndefined()
    await t.make().settle()
    expect(existsSync(join(t.root, 'a'.repeat(32), 'meta.json'))).toBe(true)
  })

  it('옮긴 워크스페이스는 새 자리에서 그대로 열린다(잠근 기록의 자리는 워크스페이스 안의 이름이라 폴더가 바뀌어도 풀린다)', async () => {
    const appData = tmp()
    const logger = makeLogger(join(appData, 'logs'))
    const wire = new Wire()
    const clock = new Clock()
    const a = node(wire, clock, 'a', { root: join(appData, 'workspaces') })
    const ws = a.mgr.create({ name: '팀', userName: '나', password: 'pw-123456' })
    const id = ws.hex
    await a.mgr.shutdown()
    const loc = new DataLocation(appData, logger.module('core'))
    const target = tmp()
    await loc.schedule(target)
    const next = new DataLocation(appData, logger.module('core'))
    await next.settle()
    const again = node(wire, clock, 'a', { root: next.root(), addr: 'a2:1' })
    expect(again.mgr.get(id).name).toBe('팀')
  })

  it('고른 폴더가 없으면(드라이브가 빠짐) 켤 때 알리고 화면에 보인다', async () => {
    const t = setup()
    const drive = tmp()
    await t.make().schedule(drive)
    await t.make().settle()
    expect(t.make().checkPresent()).toBe(true)
    rmSync(drive, { recursive: true })
    const loc = t.make()
    expect(loc.checkPresent()).toBe(false)
    expect(loc.view().missing).toBe(true)
    expect(t.events().find((e) => e.event === 'data.missing')).toMatchObject({ code: 'STORE-0013' })
  })
})
