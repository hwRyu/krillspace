// 빠른 메모와 전역 단축키: 단축키 설정(settings.quickKey, 단축키마다의 전역 여부)과 OS에 걸기(globalkeys.ts). 창 자체는 e2e에서 본다.
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

const shortcuts = { taken: new Set<string>(), registered: new Map<string, () => void>() }
/** OS의 전역 단축키 흉내: taken에 있는 키는 다른 프로그램이 쓰는 것이라 걸지 못한다 */
const os = {
  register: (key: string, fn: () => void) => {
    if (key === 'Bad+Key') throw new Error('bad accelerator')
    if (shortcuts.taken.has(key)) return false
    shortcuts.registered.set(key, fn)
    return true
  },
  unregister: (key: string) => void shortcuts.registered.delete(key),
}

import type { AppSettingsView, SettingKey } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { CommandRegistry } from '../src/main/core/commands'
import { GlobalKeys } from '../src/main/core/globalkeys'
import { eventKeyOf, globalPlan, QUICK_DEFAULT, quickKeyOf, registerSettings, type SettingsData } from '../src/main/core/settings'
import { quickBounds } from '../src/main/core/quick'
import { makeLogger, tmp } from './helpers'

describe('빠른 창 자리', () => {
  it('그 화면의 위쪽 가운데, 화면보다 크면 화면에 맞추고, 밖으로 나가지 않는다', () => {
    expect(quickBounds({ x: 0, y: 0, width: 1920, height: 1040 }, { width: 720, height: 500 })).toEqual({ x: 600, y: 187, width: 720, height: 500 })
    // 둘째 모니터(왼쪽, 음수 좌표)
    expect(quickBounds({ x: -1280, y: 0, width: 1280, height: 680 }, { width: 720, height: 500 })).toEqual({ x: -1000, y: 122, width: 720, height: 500 })
    // 작은 화면: 크기를 줄이고 아래로 넘치지 않게
    expect(quickBounds({ x: 0, y: 0, width: 600, height: 450 }, { width: 720, height: 500 })).toEqual({ x: 0, y: 0, width: 600, height: 450 })
    expect(quickBounds({ x: 0, y: 0, width: 1000, height: 560 }, { width: 720, height: 500 })).toEqual({ x: 140, y: 60, width: 720, height: 500 })
  })
})

beforeEach(() => {
  shortcuts.taken.clear()
  shortcuts.registered.clear()
})

function setup(env: Record<string, string> = {}, globalFailed: () => string[] = () => []) {
  const dir = tmp()
  const logger = makeLogger(join(dir, 'logs'))
  const data: SettingsData = { v: 1 }
  const applied: SettingKey[][] = []
  const commands = new CommandRegistry(logger)
  registerSettings(commands, {
    data,
    save: () => undefined,
    log: logger.module('core'),
    env,
    platform: 'darwin',
    defaults: { scanRoots: [], shell: '/bin/sh', syncPort: 47801 },
    vaultDir: () => join(dir, 'vault'),
    shells: () => [],
    listening: () => null,
    pickFolder: async () => undefined,
    pickFile: async () => undefined,
    apply: (keys) => applied.push(keys),
    globalFailed,
  })
  const run = (id: string, args: unknown = {}) => commands.execute(id, args, { opId: 'op1', source: 'ui' }) as Promise<AppSettingsView>
  return { data, applied, run, logger, commands }
}

describe('빠른 메모 단축키', () => {
  it('단축키 표(quick.open)에서 바꾸고 끄고, 기본값은 적어 두지 않으며, 예전 판의 값(quickKey)도 읽는다', async () => {
    const t = setup()
    const s = await t.run('settings.get')
    expect(s.quick).toEqual({ key: QUICK_DEFAULT, ok: true })
    expect(s.shortcuts['quick.open']).toBe(QUICK_DEFAULT)
    const v = await t.run('settings.setShortcut', { id: 'quick.open', key: 'CommandOrControl+Alt+J' })
    expect(v.quick.key).toBe('CmdOrCtrl+Alt+J')
    expect(t.data.keys).toEqual({ 'quick.open': 'CmdOrCtrl+Alt+J' })
    expect(t.applied.at(-1)).toEqual(['shortcuts', 'quickKey'])
    expect((await t.run('settings.setShortcut', { id: 'quick.open', key: '' })).quick.key).toBe('off')
    await t.run('settings.setShortcut', { id: 'quick.open', key: null })
    expect(t.data.keys).toBeUndefined()
    // 메뉴 단축키와 겹치면 거절
    await expect(t.run('settings.setShortcut', { id: 'quick.open', key: 'CmdOrCtrl+K' })).rejects.toMatchObject({ code: 'CORE-0020' })
    // 예전 판의 값: 표에 없으면 읽고, 표에서 바꾸면 지운다
    t.data.quickKey = 'CommandOrControl+Alt+N'
    expect((await t.run('settings.get')).quick.key).toBe('CmdOrCtrl+Alt+N')
    await t.run('settings.setShortcut', { id: 'quick.open', key: 'CmdOrCtrl+Alt+J' })
    expect(t.data.quickKey).toBeUndefined()
    expect((await t.run('settings.reset', { key: 'quickKey' })).quick.key).toBe(QUICK_DEFAULT)
    // 화면 전용 명령이라 AI 도구가 아니다
    expect(t.commands.list().find((c) => c.id === 'settings.setShortcut')?.uiOnly).toBe(true)
    // 파일을 손으로 고쳐 이상한 값이 들어 있으면 기본값
    expect(quickKeyOf({ v: 1, quickKey: 'Ctrl+Q' })).toBe(QUICK_DEFAULT)
    expect(quickKeyOf({ v: 1, keys: { 'quick.open': 'nope' } })).toBe(QUICK_DEFAULT)
    expect(quickKeyOf({ v: 1, keys: { 'quick.open': '' } })).toBe('off')
  })

  it('실행 환경(KRILLSPACE_QUICK_KEY)이 정하면 바꾸지 못하고, 모두 기본값으로 돌려도 그대로다', async () => {
    const t = setup({ KRILLSPACE_QUICK_KEY: 'off' })
    const s = await t.run('settings.get')
    expect(s.quick.key).toBe('off')
    expect(s.shortcuts['quick.open']).toBe('')
    expect(s.locked).toContain('quickKey')
    await expect(t.run('settings.setShortcut', { id: 'quick.open', key: QUICK_DEFAULT })).rejects.toMatchObject({ code: 'CORE-0016' })
    expect(quickKeyOf({ v: 1, quickKey: 'CommandOrControl+Alt+N' }, { KRILLSPACE_QUICK_KEY: 'off' })).toBe('off')
    await t.run('settings.setShortcut', { id: 'note.new', key: 'CmdOrCtrl+J' })
    expect((await t.run('settings.reset', { key: 'shortcuts' })).quick.key).toBe('off')
    expect(t.data.keys).toBeUndefined()
  })

  it('CORE-0018 다른 프로그램이 쓰는 단축키는 걸지 못하고 설정 창에 알린다', async () => {
    const t = setup()
    const hit: string[] = []
    const g = new GlobalKeys({ ...os, log: t.logger.module('core') }, (id) => hit.push(id))
    g.apply([{ id: 'quick.open', key: 'CommandOrControl+Alt+N' }])
    expect(g.failed()).toEqual([])
    expect([...shortcuts.registered.keys()]).toEqual(['CommandOrControl+Alt+N'])
    // 누르면 그 단축키의 ID로 알린다
    shortcuts.registered.get('CommandOrControl+Alt+N')!()
    expect(hit).toEqual(['quick.open'])
    // 바꾸면 앞의 것을 놓는다
    shortcuts.taken.add(QUICK_DEFAULT)
    g.apply([{ id: 'quick.open', key: QUICK_DEFAULT }])
    expect(g.failed()).toEqual(['quick.open'])
    expect(g.has('quick.open')).toBe(false)
    expect(shortcuts.registered.size).toBe(0)
    const line = t.logger.query({}).find((l) => l.event === 'quick.shortcut.failed')
    expect(line).toMatchObject({ code: 'CORE-0018' })
    expect(JSON.stringify(line)).toContain('quick.open')
    expect(JSON.stringify(line)).not.toContain('Shift+Space')
    const view = await setup({}, () => g.failed()).run('settings.get')
    expect(view.quick.ok).toBe(false)
    expect(view.globals.failed).toEqual(['quick.open'])
    // 다른 프로그램이 놓은 뒤에 다시 걸면 걸린다
    shortcuts.taken.clear()
    g.apply([{ id: 'quick.open', key: QUICK_DEFAULT }])
    expect(g.failed()).toEqual([])
    g.apply([])
    expect(shortcuts.registered.size).toBe(0)
    g.dispose()
  })
})

describe('전역 단축키', () => {
  it('달라진 것만 다시 걸고, 키를 맞바꿔도 되고, 표기가 틀린 키는 걸지 못한 것으로 알리고, 끌 때 모두 푼다', () => {
    const t = setup()
    const calls: string[] = []
    const g = new GlobalKeys(
      {
        register: (key, fn) => (calls.push(`+${key}`), os.register(key, fn)),
        unregister: (key) => (calls.push(`-${key}`), os.unregister(key)),
        log: t.logger.module('core'),
      },
      () => undefined,
    )
    g.apply([
      { id: 'a', key: 'Ctrl+1' },
      { id: 'b', key: 'Ctrl+2' },
    ])
    expect(calls).toEqual(['+Ctrl+1', '+Ctrl+2'])
    calls.length = 0
    // 그대로면 아무것도 하지 않는다
    g.apply([
      { id: 'a', key: 'Ctrl+1' },
      { id: 'b', key: 'Ctrl+2' },
    ])
    expect(calls).toEqual([])
    // 맞바꾸기: 둘 다 푼 뒤에 건다
    g.apply([
      { id: 'a', key: 'Ctrl+2' },
      { id: 'b', key: 'Ctrl+1' },
    ])
    expect(calls).toEqual(['-Ctrl+1', '-Ctrl+2', '+Ctrl+2', '+Ctrl+1'])
    expect(g.failed()).toEqual([])
    g.apply([
      { id: 'a', key: 'Ctrl+2' },
      { id: 'c', key: 'Bad+Key' },
    ])
    expect(g.failed()).toEqual(['c'])
    expect([...shortcuts.registered.keys()]).toEqual(['Ctrl+2'])
    g.dispose()
    expect(shortcuts.registered.size).toBe(0)
    // 끈 뒤에는 다시 걸지 않는다
    g.apply([{ id: 'a', key: 'Ctrl+1' }])
    expect(shortcuts.registered.size).toBe(0)
  })

  it('기본은 빠른 메모·빠른 일정 추가·파일 찾기·빠른 AI 질의만 전역이고, 단축키마다 켜고 끈다(기본과 같으면 적어 두지 않음)', async () => {
    const t = setup()
    const ids = (d: SettingsData) => globalPlan(d, {}, true).map((x) => x.id)
    expect(ids(t.data)).toEqual(['quick.open', 'event.quick', 'files.find', 'ai.ask'])
    expect(globalPlan(t.data, {}, true).find((x) => x.id === 'event.quick')!.key).toBe('CmdOrCtrl+Shift+E')
    const s = await t.run('settings.get')
    expect(s.globals.on['event.quick']).toBe(true)
    expect(s.globals.on['note.new']).toBe(false)
    expect(s.globals.fixed).toEqual([])
    // 빠른 일정 추가를 앱 창에서만
    let v = await t.run('settings.setShortcutGlobal', { id: 'event.quick', global: false })
    expect(v.globals.on['event.quick']).toBe(false)
    expect(t.data.globalKeys).toEqual({ 'event.quick': false })
    expect(t.applied.at(-1)).toEqual(['globalKeys'])
    expect(ids(t.data)).toEqual(['quick.open', 'files.find', 'ai.ask'])
    // 메뉴 단축키를 전역으로
    v = await t.run('settings.setShortcutGlobal', { id: 'note.new', global: true })
    expect(v.globals.on['note.new']).toBe(true)
    expect(ids(t.data)).toContain('note.new')
    // 기본으로 돌리면 적어 둔 것이 없어진다
    await t.run('settings.setShortcutGlobal', { id: 'event.quick', global: true })
    await t.run('settings.setShortcutGlobal', { id: 'note.new', global: false })
    expect(t.data.globalKeys).toBeUndefined()
    // 끈 단축키는 전역이어도 걸지 않는다
    await t.run('settings.setShortcut', { id: 'event.quick', key: '' })
    expect(ids(t.data)).toEqual(['quick.open', 'files.find', 'ai.ask'])
    // 화면 한 곳에서만 듣는 단축키는 전역으로 못 한다
    await expect(t.run('settings.setShortcutGlobal', { id: 'agent.ask', global: true })).rejects.toMatchObject({ code: 'CORE-0002' })
    // 단축키를 모두 기본값으로 돌리면 전역 여부도 돌아간다
    await t.run('settings.setShortcutGlobal', { id: 'note.new', global: true })
    v = await t.run('settings.reset', { key: 'shortcuts' })
    expect(t.data.globalKeys).toBeUndefined()
    expect(v.globals.on['note.new']).toBe(false)
    expect(v.shortcuts['event.quick']).toBe('CmdOrCtrl+Shift+E')
    // 파일을 손으로 고쳐 틀린 값이 있어도 기본으로 읽는다
    t.data.globalKeys = { 'event.quick': 'no' as unknown as boolean, 'agent.ask': true, nope: true }
    expect(ids(t.data)).toEqual(['quick.open', 'event.quick', 'files.find', 'ai.ask'])
  })

  it('CORE-0016 실행 환경이 정해 둔 단축키는 키도 전역 여부도 바꾸지 못한다', async () => {
    const env = { KRILLSPACE_EVENT_KEY: 'off', KRILLSPACE_FIND_KEY: 'off' }
    const t = setup(env)
    expect(eventKeyOf(t.data, env, true)).toBe('off')
    expect(eventKeyOf(t.data, { KRILLSPACE_EVENT_KEY: 'Ctrl+Alt+E' }, true)).toBe('Ctrl+Alt+E')
    expect(globalPlan(t.data, env, true).map((x) => x.id)).toEqual(['quick.open', 'ai.ask'])
    const s = await t.run('settings.get')
    expect(s.shortcuts['event.quick']).toBe('')
    expect(s.globals.fixed).toEqual(['files.find', 'event.quick'])
    await expect(t.run('settings.setShortcutGlobal', { id: 'event.quick', global: false })).rejects.toMatchObject({ code: 'CORE-0016' })
    await expect(t.run('settings.setShortcut', { id: 'event.quick', key: 'CmdOrCtrl+Alt+E' })).rejects.toMatchObject({ code: 'CORE-0016' })
    expect(t.data.globalKeys).toBeUndefined()
  })
})

describe('에이전트 명령', () => {
  it('셸이 따로 해석하는 글자가 없는 명령만 받고, 기본값(claude)은 적어 두지 않는다', async () => {
    const t = setup()
    expect((await t.run('settings.get')).agent.command).toBe('claude')
    expect((await t.run('settings.set', { agentCommand: 'claude --model opus' })).agent.command).toBe('claude --model opus')
    expect(t.data.agentCommand).toBe('claude --model opus')
    for (const bad of ['claude; rm -rf ~', 'a | b', 'x $(y)', 'a\nb', "it's", '`id`', 'a > b', '']) {
      await expect(t.run('settings.set', { agentCommand: bad })).rejects.toBeInstanceOf(AppError)
    }
    await t.run('settings.set', { agentCommand: 'claude' })
    expect(t.data.agentCommand).toBeUndefined()
    // 파일을 손으로 고쳐 이상한 값이 들어 있으면 기본값
    t.data.agentCommand = 'x; y'
    expect((await t.run('settings.get')).agent.command).toBe('claude')
  })
})
