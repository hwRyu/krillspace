// 앱 설정: 이 기기의 settings.json에 두는 설정을 읽고 바꾼다. 경로는 OS 창에서만 고른다.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppSettingsView, SettingKey } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { CommandRegistry } from '../src/main/core/commands'
import { MAX_SCAN_ROOTS, agentLimitOf, autoUpdateOf, lockedKeys, pathId, registerSettings, threadLimitOf, type SettingsData } from '../src/main/core/settings'
import { JsonFile } from '../src/main/core/store'
import { FolderScanProvider } from '../src/main/files/providers'
import { parseFileQuery } from '../src/main/files/query'
import { makeLogger, tmp } from './helpers'

function setup(opts: { env?: Record<string, string>; platform?: string; data?: Partial<SettingsData> } = {}) {
  const dir = tmp()
  const logger = makeLogger(join(dir, 'logs'))
  const file = new JsonFile<SettingsData>(join(dir, 'settings.json'), () => ({ v: 1 }), logger.module('core'))
  if (opts.data) file.write({ v: 1, ...opts.data })
  const data = file.read()
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  const shell = (name: string, mode = 0o755) => {
    // Windows는 확장자로 실행할 수 있는 파일을 가린다
    const p = join(bin, process.platform === 'win32' && !name.includes('.') ? `${name}.exe` : name)
    writeFileSync(p, '#!/bin/sh\n')
    chmodSync(p, mode)
    return p
  }
  const shells = [shell('zsh'), shell('bash')]
  const defaults = { scanRoots: [join(dir, 'docs'), join(dir, 'desktop')], shell: shells[0], syncPort: 47801 }
  mkdirSync(defaults.scanRoots[0])
  const picks = { folder: undefined as string | undefined, file: undefined as string | undefined }
  const applied: SettingKey[][] = []
  const commands = new CommandRegistry(logger)
  let listening: number | null = null
  registerSettings(commands, {
    data,
    save: () => file.write(data),
    log: logger.module('core'),
    env: opts.env ?? {},
    platform: opts.platform ?? 'darwin',
    defaults,
    vaultDir: () => join(dir, 'vault'),
    shells: () => shells,
    listening: () => listening,
    pickFolder: async () => picks.folder,
    pickFile: async () => picks.file,
    apply: (keys) => applied.push(keys),
  })
  const run = <T = AppSettingsView>(id: string, args: unknown = {}, source: 'ui' | 'ai' = 'ui') => commands.execute(id, args, { opId: 'op1', source }) as Promise<T>
  const code = async (id: string, args: unknown = {}, source: 'ui' | 'ai' = 'ui') => {
    try {
      await run(id, args, source)
    } catch (e) {
      if (e instanceof AppError) return e.code
      throw e
    }
    return undefined
  }
  const saved = () => JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as SettingsData
  return { dir, logger, data, defaults, shells, shell, picks, applied, commands, run, code, saved, listen: (p: number | null) => (listening = p) }
}

describe('앱 설정', () => {
  it('화면 언어를 고르고 되돌린다. 바꾸면 앱이 바로 적용한다', async () => {
    const t = setup({ env: { KRILLSPACE_LANG: 'ko' } })
    expect((await t.run('settings.get')).language).toBe('ko')
    expect((await t.run('settings.set', { language: 'en' })).language).toBe('en')
    expect(t.saved().language).toBe('en')
    expect(t.applied.at(-1)).toEqual(['language'])
    expect(await t.code('settings.set', { language: 'fr' })).toBe('CORE-0002')
    // AI는 바꾸지 못한다
    expect(await t.code('settings.set', { language: 'ko' }, 'ai')).toBeDefined()
    expect((await t.run('settings.reset', { key: 'language' })).language).toBe('ko')
    expect(t.saved().language).toBeUndefined()
  })

  it('정해 둔 것이 없으면 기본값을 보여 준다', async () => {
    const t = setup()
    const s = await t.run('settings.get')
    expect(s).toMatchObject({
      theme: 'system',
      notify: true,
      vault: { path: join(t.dir, 'vault'), custom: false },
      sync: { port: 47801, lan: true, listening: null },
      scan: { custom: false },
      term: { fontSize: 13, shell: 'default' },
      language: 'en',
      locked: [],
      restart: [],
    })
    // 없는 폴더는 표시해 준다
    expect(s.scan.roots.map((r) => r.ok)).toEqual([true, false])
    expect(s.term.shells).toEqual([{ id: 'default', path: t.shells[0] }, ...t.shells.map((path) => ({ id: pathId(path), path }))])
    // Windows가 아니면 검색 도구 설정이 없다
    expect(s.searchTool).toBeUndefined()
    t.listen(50123)
    expect((await t.run('settings.get')).sync.listening).toBe(50123)
  })

  it('바꾼 설정은 파일에 남고 바로 적용할 것을 알린다. 기본값으로 돌리면 파일에서 지운다', async () => {
    const t = setup()
    const s = await t.run('settings.set', { theme: 'dark', notify: false, termFontSize: 16 })
    expect(s).toMatchObject({ theme: 'dark', notify: false, term: { fontSize: 16 }, restart: [] })
    expect(t.saved()).toEqual({ v: 1, theme: 'dark', notify: false, termFontSize: 16 })
    expect(t.applied).toEqual([['theme', 'notify', 'termFontSize']])
    // 로그에는 무엇이 바뀌었는지만 남는다
    expect(t.logger.query({ event: 'settings.changed' })[0]).toMatchObject({ keys: ['theme', 'notify', 'termFontSize'], count: 3, opId: 'op1' })

    await t.run('settings.set', { theme: 'system', notify: true, termFontSize: 13 })
    expect(t.saved()).toEqual({ v: 1 })
    await t.run('settings.set', { theme: 'light' })
    expect((await t.run('settings.reset', { key: 'theme' })).theme).toBe('system')
    expect(t.saved()).toEqual({ v: 1 })
  })

  it('자동 업데이트는 기본으로 켜져 있고 끌 수 있다. 실행 환경이 정하면 바꾸지 못한다', async () => {
    const t = setup()
    expect((await t.run('settings.get')).update).toEqual({ auto: true })
    expect((await t.run('settings.set', { autoUpdate: false })).update).toEqual({ auto: false })
    expect(t.saved()).toEqual({ v: 1, autoUpdate: false })
    expect(t.applied.at(-1)).toEqual(['autoUpdate'])
    expect(autoUpdateOf(t.data, {})).toBe(false)
    // AI는 바꾸지 못한다
    expect(await t.code('settings.set', { autoUpdate: true }, 'ai')).toBeDefined()
    expect((await t.run('settings.set', { autoUpdate: true })).update).toEqual({ auto: true })
    expect(t.saved()).toEqual({ v: 1 })
    await t.run('settings.set', { autoUpdate: false })
    expect((await t.run('settings.reset', { key: 'autoUpdate' })).update).toEqual({ auto: true })
    // KRILLSPACE_UPDATE=0이면 꺼진 것으로 보이고 바꾸지 못한다
    const e = setup({ env: { KRILLSPACE_UPDATE: '0' } })
    expect(await e.run('settings.get')).toMatchObject({ update: { auto: false }, locked: ['autoUpdate'] })
    expect(await e.code('settings.set', { autoUpdate: true })).toBe('CORE-0016')
    expect(autoUpdateOf({ v: 1 }, { KRILLSPACE_UPDATE: '1' })).toBe(true)
  })

  it('AI 대화를 몇 개 둘지, 오래된 것을 스스로 지울지 정한다', async () => {
    const t = setup()
    expect((await t.run('settings.get')).threads).toEqual({ keep: 200, prune: true })
    expect(threadLimitOf(t.data)).toBe(200)
    const s = await t.run('settings.set', { threadKeep: 50, threadPrune: false })
    expect(s.threads).toEqual({ keep: 50, prune: false })
    expect(t.saved()).toEqual({ v: 1, threadKeep: 50, threadPrune: false })
    // 지우지 않기로 하면 한도가 없다
    expect(threadLimitOf(t.data)).toBeNull()
    await t.run('settings.set', { threadPrune: true })
    expect(threadLimitOf(t.data)).toBe(50)
    expect(await t.code('settings.set', { threadKeep: 5 })).toBe('CORE-0002')
    expect(await t.code('settings.set', { threadKeep: 5000 })).toBe('CORE-0002')
    expect((await t.run('settings.reset', { key: 'threadKeep' })).threads).toEqual({ keep: 200, prune: true })
    expect(t.saved()).toEqual({ v: 1 })
    // 손으로 고친 틀린 값은 기본값으로 읽는다
    expect(threadLimitOf({ v: 1, threadKeep: 3 } as SettingsData)).toBe(200)
  })

  it('에이전트 긴 작업 제한: 기본은 진행이 20분 없을 때만, 전체 시간이나 끊지 않기로 바꾼다', async () => {
    const t = setup()
    expect((await t.run('settings.get')).agent.limit).toEqual({ mode: 'idle', min: 20 })
    expect((await t.run('settings.set', { agentLimitMode: 'total', agentLimitMin: 90 })).agent.limit).toEqual({ mode: 'total', min: 90 })
    expect(t.saved()).toEqual({ v: 1, agentLimitMode: 'total', agentLimitMin: 90 })
    expect(agentLimitOf(t.data)).toEqual({ mode: 'total', min: 90 })
    await t.run('settings.set', { agentLimitMode: 'off' })
    expect(agentLimitOf(t.data).mode).toBe('off')
    expect(await t.code('settings.set', { agentLimitMin: 0 })).toBe('CORE-0002')
    expect(await t.code('settings.set', { agentLimitMin: 2000 })).toBe('CORE-0002')
    expect(await t.code('settings.set', { agentLimitMode: 'forever' })).toBe('CORE-0002')
    expect((await t.run('settings.reset', { key: 'agentLimit' })).agent.limit).toEqual({ mode: 'idle', min: 20 })
    expect(t.saved()).toEqual({ v: 1 })
    // 손으로 고친 틀린 값은 기본값으로 읽는다
    expect(agentLimitOf({ v: 1, agentLimitMode: 'x', agentLimitMin: -3 } as unknown as SettingsData)).toEqual({ mode: 'idle', min: 20 })
  })

  it('터미널 패널의 위치와 크기를 기억한다', async () => {
    const t = setup()
    expect((await t.run('settings.get', {})).term).toMatchObject({ dock: 'bottom', size: 0.42 })
    expect((await t.run('settings.set', { termDock: 'right', termSize: 0.33333 })).term).toMatchObject({ dock: 'right', size: 0.333 })
    expect(t.saved()).toEqual({ v: 1, termDock: 'right', termSize: 0.333 })
    // 패널이 화면을 다 차지하거나 사라질 만큼은 받지 않는다
    expect(await t.code('settings.set', { termSize: 0.95 })).toBe('CORE-0002')
    expect(await t.code('settings.set', { termDock: 'left' })).toBe('CORE-0002')
    await t.run('settings.set', { termDock: 'bottom' })
    expect((await t.run('settings.reset', { key: 'termSize' })).term).toMatchObject({ dock: 'bottom', size: 0.42 })
    expect(t.saved()).toEqual({ v: 1 })
    // 다시 켰을 때 탭을 되살리는 것은 켜져 있고, 끌 수 있다
    expect((await t.run('settings.get', {})).term.restore).toBe(true)
    expect((await t.run('settings.set', { termRestore: false })).term.restore).toBe(false)
    expect(t.saved()).toEqual({ v: 1, termRestore: false })
    expect((await t.run('settings.set', { termRestore: true })).term.restore).toBe(true)
    expect(t.saved()).toEqual({ v: 1 })
  })

  it('파일 탭을 메뉴에 늘 보일지(처음에는 끔)', async () => {
    const t = setup()
    expect((await t.run('settings.get', {})).scan.tab).toBe(false)
    expect((await t.run('settings.set', { filesTab: true })).scan.tab).toBe(true)
    expect(t.saved()).toEqual({ v: 1, filesTab: true })
    expect((await t.run('settings.set', { filesTab: false })).scan.tab).toBe(false)
    expect(t.saved()).toEqual({ v: 1 })
  })

  it('받는 포트와 LAN 탐색은 다시 켜야 적용된다고 알려 준다', async () => {
    const t = setup()
    let s = await t.run('settings.set', { syncPort: 50001 })
    expect(s).toMatchObject({ sync: { port: 50001, lan: true }, restart: ['syncPort'] })
    s = await t.run('settings.set', { lan: false })
    expect(s).toMatchObject({ sync: { port: 50001, lan: false }, restart: ['syncPort', 'lan'] })
    expect(t.saved()).toEqual({ v: 1, syncPort: 50001, lan: false })
    // 켤 때의 값으로 되돌리면 다시 켤 일이 없다
    s = await t.run('settings.set', { syncPort: 47801, lan: true })
    expect(s.restart).toEqual([])
    // 다음에 켜면 바꿔 둔 값이 지금 값이다
    const t2 = setup({ data: { syncPort: 50001 } })
    expect(await t2.run('settings.get')).toMatchObject({ sync: { port: 50001 }, restart: [] })
    // 범위 밖의 값은 받지 않는다
    for (const bad of [{ syncPort: 80 }, { syncPort: 70000 }, { syncPort: 1.5 }, { termFontSize: 9 }, { termFontSize: 40 }, { theme: 'pink' }]) expect(await t.code('settings.set', bad)).toBe('CORE-0002')
  })

  it('CORE-0014 셸은 목록에서 ID로 고른다. 목록에 없는 ID는 받지 않는다', async () => {
    const t = setup()
    const bash = pathId(t.shells[1])
    const s = await t.run('settings.set', { shell: bash })
    expect(s.term.shell).toBe(bash)
    expect(t.data.shell).toBe(t.shells[1])
    expect((await t.run('settings.set', { shell: 'default' })).term.shell).toBe('default')
    expect(t.data.shell).toBeUndefined()
    expect(await t.code('settings.set', { shell: 'ffffffffffff' })).toBe('CORE-0014')
    // 하나가 틀리면 함께 보낸 다른 설정도 바뀌지 않는다
    expect(await t.code('settings.set', { theme: 'dark', shell: 'ffffffffffff' })).toBe('CORE-0014')
    expect((await t.run('settings.get')).theme).toBe('system')
    expect(await t.code('settings.removeScanRoot', { id: 'ffffffffffff' })).toBe('CORE-0014')
    // 경로를 인자로 받는 길은 없다
    expect(await t.code('settings.set', { shell: t.shells[1] })).toBe('CORE-0002')
  })

  it('TERM-0006 직접 고른 셸은 실행할 수 있는 파일이어야 한다', async () => {
    const t = setup({ platform: process.platform }) // 실행할 수 있는지는 이 OS의 규칙으로 본다(윈도우는 확장자)
    // 창을 그냥 닫으면 바뀌지 않는다
    expect((await t.run('settings.pickShell')).term.shell).toBe('default')
    t.picks.file = t.shell('fish')
    const s = await t.run('settings.pickShell')
    expect(s.term.shell).toBe(pathId(t.picks.file))
    // 직접 고른 셸도 목록에 보인다
    expect(s.term.shells.at(-1)).toEqual({ id: pathId(t.picks.file), path: t.picks.file })
    t.picks.file = t.shell('notes.txt', 0o644)
    expect(await t.code('settings.pickShell')).toBe('TERM-0006')
    t.picks.file = join(t.dir, 'bin')
    expect(await t.code('settings.pickShell')).toBe('TERM-0006')
    expect((await t.run('settings.get')).term.shell).toBe(s.term.shell)
    // 목록에 있던 셸이 지워졌으면 고르지 못한다
    rmSync(t.shells[1])
    expect(await t.code('settings.set', { shell: pathId(t.shells[1]) })).toBe('TERM-0006')
  })

  it('CORE-0015 훑을 폴더는 OS 창에서 더하고 ID로 뺀다. 다 빼면 기본 폴더로 돌아간다', async () => {
    const t = setup()
    const extra = join(t.dir, 'extra')
    mkdirSync(extra)
    t.picks.folder = extra
    let s = await t.run('settings.addScanRoot')
    expect(s.scan).toMatchObject({ custom: true })
    expect(s.scan.roots.map((r) => r.path)).toEqual([...t.defaults.scanRoots, extra])
    // 같은 폴더를 다시 고르면 그대로다
    expect((await t.run('settings.addScanRoot')).scan.roots).toHaveLength(3)
    // 검색은 다음부터 바뀐 폴더를 훑는다
    writeFileSync(join(extra, '분기보고서.txt'), 'x')
    const scan = new FolderScanProvider(() => t.data.scanRoots ?? t.defaults.scanRoots)
    expect(await scan.find(parseFileQuery('분기보고서'), 10)).toEqual([join(extra, '분기보고서.txt')])
    // 하위 폴더는 기본으로 훑지 않고, 폴더마다 켤 수 있다
    expect(s.scan.roots.map((r) => r.deep)).toEqual([false, false, false])
    mkdirSync(join(extra, '안'))
    writeFileSync(join(extra, '안', '안쪽보고서.txt'), 'x')
    const roots = () => (t.data.scanRoots ?? t.defaults.scanRoots).map((path) => ({ path, deep: t.data.scanDeep?.includes(path) ?? false }))
    const shallow = new FolderScanProvider(roots)
    expect(await shallow.find(parseFileQuery('안쪽보고서'), 10)).toEqual([])
    s = await t.run('settings.setScanDeep', { id: pathId(extra), deep: true })
    expect(s.scan.roots.map((r) => r.deep)).toEqual([false, false, true])
    expect(await shallow.find(parseFileQuery('안쪽보고서'), 10)).toEqual([join(extra, '안', '안쪽보고서.txt')])
    expect(await t.code('settings.setScanDeep', { id: 'nope', deep: true })).toBe('CORE-0014')
    s = await t.run('settings.removeScanRoot', { id: pathId(extra) })
    expect(t.data.scanDeep).toBeUndefined()
    expect(await scan.find(parseFileQuery('분기보고서'), 10)).toEqual([])
    for (const r of s.scan.roots) s = await t.run('settings.removeScanRoot', { id: r.id })
    expect(s.scan).toMatchObject({ custom: false })
    expect(s.scan.roots.map((r) => r.path)).toEqual(t.defaults.scanRoots)

    t.picks.folder = join(t.dir, 'settings.json')
    expect(await t.code('settings.addScanRoot')).toBe('CORE-0015')
    for (let i = 0; i < MAX_SCAN_ROOTS - 2; i++) {
      t.picks.folder = join(t.dir, `r${i}`)
      mkdirSync(t.picks.folder)
      await t.run('settings.addScanRoot')
    }
    t.picks.folder = extra
    expect(await t.code('settings.addScanRoot')).toBe('CORE-0015')
    expect((await t.run('settings.reset', { key: 'scanRoots' })).scan.custom).toBe(false)
    // 로그에 고른 폴더의 경로가 없다
    expect(JSON.stringify(t.logger.query({}))).not.toContain(t.dir)
  })

  it('CORE-0016 실행 환경이 정해 둔 설정은 바꾸지 못한다', async () => {
    const env = { KRILLSPACE_VAULT: '/x', KRILLSPACE_FILE_ROOTS: '/y', KRILLSPACE_SHELL: '/bin/sh', KRILLSPACE_SYNC_PORT: '0', KRILLSPACE_SYNC_LAN: '0', KRILLSPACE_NOTIFY: '0' }
    expect(lockedKeys(env)).toEqual(['vault', 'scanRoots', 'shell', 'syncPort', 'lan', 'notify'])
    expect(lockedKeys({ KRILLSPACE_DATA_DIR: '/z' })).toEqual([])
    const t = setup({ env })
    // 창에는 보관한 설정이 아니라 실행 환경이 정한, 지금 쓰는 값이 보인다
    const s = await t.run('settings.get')
    expect(s.locked).toEqual(['vault', 'scanRoots', 'shell', 'syncPort', 'lan', 'notify'])
    expect(s).toMatchObject({ notify: false, sync: { port: 0, lan: false }, scan: { roots: [{ path: '/y', ok: false }], custom: false }, term: { shell: pathId('/bin/sh') } })
    expect(s.term.shells.at(-1)).toEqual({ id: pathId('/bin/sh'), path: '/bin/sh' })
    expect((await setup({ env: { KRILLSPACE_FILE_ROOTS: 'C:\\a;D:\\b' }, platform: 'win32' }).run('settings.get')).scan.roots.map((r) => r.path)).toEqual(['C:\\a', 'D:\\b'])
    for (const [id, args] of [
      ['settings.set', { notify: false }],
      ['settings.set', { syncPort: 50001 }],
      ['settings.set', { lan: false }],
      ['settings.set', { shell: 'default' }],
      ['settings.reset', { key: 'scanRoots' }],
      ['settings.pickShell', {}],
      ['settings.addScanRoot', {}],
      ['settings.removeScanRoot', { id: 'ffffffffffff' }],
    ] as const)
      expect(await t.code(id, args)).toBe('CORE-0016')
    // 고정되지 않은 것은 바꾼다. 고정된 것이 섞이면 아무것도 바뀌지 않는다
    expect((await t.run('settings.set', { theme: 'dark' })).theme).toBe('dark')
    expect(await t.code('settings.set', { theme: 'light', notify: false })).toBe('CORE-0016')
    expect((await t.run('settings.get')).theme).toBe('dark')
  })

  it('설정은 화면에서만 읽고 바꾼다. Windows에서만 검색 도구를 고른다', async () => {
    const t = setup()
    for (const id of ['settings.get', 'settings.set', 'settings.reset', 'settings.pickShell', 'settings.addScanRoot', 'settings.removeScanRoot']) expect(await t.code(id, {}, 'ai')).toBe('CORE-0011')
    expect(await t.code('settings.pickSearchTool')).toBe('CORE-0001')

    const w = setup({ platform: 'win32' })
    expect((await w.run('settings.get')).searchTool).toEqual({ path: null })
    w.picks.file = join(w.dir, 'bin')
    expect(await w.code('settings.pickSearchTool')).toBe('CORE-0015')
    w.picks.file = w.shell('es.exe', 0o644)
    const s = await w.run('settings.pickSearchTool')
    expect(s).toMatchObject({ searchTool: { path: w.picks.file }, restart: ['searchTool'] })
    expect(await w.run('settings.reset', { key: 'searchTool' })).toMatchObject({ searchTool: { path: null }, restart: [] })
    // Everything이 있어도 앱이 직접 색인: 끄면 저장하지 않는다(기본값)
    expect((await w.run('settings.get')).scan.own).toBe(false)
    expect((await w.run('settings.set', { ownIndex: true })).scan.own).toBe(true)
    expect((await w.run('settings.set', { ownIndex: false })).scan.own).toBe(false)
  })
})
