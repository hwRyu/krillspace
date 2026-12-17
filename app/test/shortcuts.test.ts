// 바꿀 수 있는 단축키: 표기 확인(normalizeKey), 눌린 키 읽기, 설정 명령(settings.setShortcut)과 CORE-0019·0020
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppSettingsView, SettingKey } from '../src/shared/api'
import { CommandRegistry } from '../src/main/core/commands'
import { registerSettings, type SettingsData } from '../src/main/core/settings'
import { keyFromEvent, keyLabel, matchesKey, normalizeKey, shortcutsOf, SHORTCUTS, takenBy } from '../src/shared/shortcuts'
import { makeLogger, tmp } from './helpers'

function setup(platform = 'darwin') {
  const dir = tmp()
  const logger = makeLogger(join(dir, 'logs'))
  const data: SettingsData = { v: 1 }
  const applied: SettingKey[][] = []
  const commands = new CommandRegistry(logger)
  registerSettings(commands, {
    data,
    save: () => undefined,
    log: logger.module('core'),
    env: {},
    platform,
    defaults: { scanRoots: [], shell: '/bin/sh', syncPort: 47801 },
    vaultDir: () => join(dir, 'vault'),
    shells: () => [],
    listening: () => null,
    pickFolder: async () => undefined,
    pickFile: async () => undefined,
    apply: (keys) => applied.push(keys),
  })
  const run = (id: string, args: unknown = {}) => commands.execute(id, args, { opId: 'op1', source: 'ui' }) as Promise<AppSettingsView>
  return { data, applied, run, commands }
}

const ev = (code: string, m: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({ code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m })

describe('단축키 표기', () => {
  it('한 가지 표기로 맞추고, 수식 키 없는 글자와 모르는 키는 받지 않는다', () => {
    expect(normalizeKey('Shift+CommandOrControl+k')).toBe('CmdOrCtrl+Shift+K')
    expect(normalizeKey('Command+Option+Return')).toBe('Cmd+Alt+Enter')
    expect(normalizeKey('F5')).toBe('F5')
    expect(normalizeKey('K')).toBeNull()
    expect(normalizeKey('CmdOrCtrl+Banana')).toBeNull()
    expect(normalizeKey('Shift+Shift+K')).toBeNull()
    expect(normalizeKey('Hyper+K')).toBeNull()
  })

  it('기본값은 모두 맞는 표기이고 서로 겹치지 않는다(mac과 그 밖 모두)', () => {
    for (const mac of [true, false]) {
      const keys = shortcutsOf(undefined, mac)
      for (const s of SHORTCUTS) {
        expect(normalizeKey(keys[s.id])).toBe(keys[s.id])
        expect(takenBy(keys, s.id, keys[s.id], mac)).toBeUndefined()
      }
    }
  })

  it('눌린 키를 읽는다: 한글 자판이어도 code로 읽고, mac의 ⌘과 PC의 Ctrl은 CmdOrCtrl', () => {
    expect(keyFromEvent(ev('KeyK', { metaKey: true, shiftKey: true }), true)).toBe('CmdOrCtrl+Shift+K')
    expect(keyFromEvent(ev('KeyK', { ctrlKey: true, shiftKey: true }), false)).toBe('CmdOrCtrl+Shift+K')
    expect(keyFromEvent(ev('Backquote', { ctrlKey: true }), true)).toBe('Ctrl+`')
    expect(keyFromEvent(ev('KeyA'), true)).toBeNull()
    expect(keyFromEvent(ev('ShiftLeft', { shiftKey: true }), true)).toBeNull()
    expect(matchesKey('CmdOrCtrl+Enter', ev('Enter', { metaKey: true }), true)).toBe(true)
    expect(matchesKey('CmdOrCtrl+Enter', ev('Enter', { metaKey: true, shiftKey: true }), true)).toBe(false)
    expect(matchesKey('Ctrl+`', ev('Backquote', { ctrlKey: true }), false)).toBe(true)
    expect(matchesKey('', ev('Enter', { metaKey: true }), true)).toBe(false)
    expect(keyLabel('CmdOrCtrl+Shift+Enter', true)).toBe('⌘⇧↩')
    expect(keyLabel('CmdOrCtrl+Shift+Enter', false)).toBe('Ctrl+Shift+Enter')
  })

  it('손으로 고친 파일의 틀린 값은 기본값으로 읽는다', () => {
    const keys = shortcutsOf({ 'note.new': 'nope', 'tab.close': '', 'palette.open': 'CmdOrCtrl+J', 'x.y': 'CmdOrCtrl+Q' }, true)
    expect(keys['note.new']).toBe('CmdOrCtrl+N')
    expect(keys['tab.close']).toBe('')
    expect(keys['palette.open']).toBe('CmdOrCtrl+J')
    expect(keys['x.y']).toBeUndefined()
  })
})

describe('settings.setShortcut', () => {
  it('바꾸고, 끄고, 기본값으로 돌린다. 기본값과 같으면 파일에 적지 않는다', async () => {
    const t = setup()
    expect((await t.run('settings.get')).shortcuts['agent.ask']).toBe('CmdOrCtrl+Enter')
    const s = await t.run('settings.setShortcut', { id: 'agent.ask', key: 'CommandOrControl+J' })
    expect(s.shortcuts['agent.ask']).toBe('CmdOrCtrl+J')
    expect(t.data.keys).toEqual({ 'agent.ask': 'CmdOrCtrl+J' })
    expect(t.applied.at(-1)).toEqual(['shortcuts'])
    expect((await t.run('settings.setShortcut', { id: 'tab.close', key: '' })).shortcuts['tab.close']).toBe('')
    await t.run('settings.setShortcut', { id: 'agent.ask', key: null })
    expect(t.data.keys).toEqual({ 'tab.close': '' })
    await t.run('settings.reset', { key: 'shortcuts' })
    expect(t.data.keys).toBeUndefined()
  })

  it('mac의 기본값이 따로 있는 것은 그 OS의 기본값으로 돌린다', async () => {
    expect((await setup('darwin').run('settings.get')).shortcuts['settings.open']).toBe('Cmd+,')
    expect((await setup('win32').run('settings.get')).shortcuts['settings.open']).toBe('Ctrl+,')
  })

  it('CORE-0019: 쓸 수 없는 키 조합', async () => {
    const t = setup()
    await expect(t.run('settings.setShortcut', { id: 'note.new', key: 'K' })).rejects.toMatchObject({ code: 'CORE-0019' })
    expect(t.data.keys).toBeUndefined()
  })

  it('CORE-0020: 다른 단축키가 이미 쓰는 키(같은 OS에서 같은 조합이면 표기가 달라도)', async () => {
    const t = setup('darwin')
    await expect(t.run('settings.setShortcut', { id: 'note.new', key: 'Cmd+K' })).rejects.toMatchObject({ code: 'CORE-0020', context: { id: 'note.new', other: 'palette.open' } })
    // 다른 쪽을 끄면 쓸 수 있다
    await t.run('settings.setShortcut', { id: 'palette.open', key: '' })
    expect((await t.run('settings.setShortcut', { id: 'note.new', key: 'Cmd+K' })).shortcuts['note.new']).toBe('Cmd+K')
  })

  it('화면 전용이라 AI의 도구가 아니다', () => {
    expect(setup().commands.list().find((c) => c.id === 'settings.setShortcut')?.uiOnly).toBe(true)
    expect(setup().commands.list().find((c) => c.id === 'settings.setShortcutGlobal')?.uiOnly).toBe(true)
  })
})
