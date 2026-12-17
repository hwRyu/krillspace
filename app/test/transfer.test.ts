import { describe, expect, it } from 'vitest'
import { AppError } from '../src/shared/codes'
import type { SettingsData } from '../src/main/core/settings'
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeTransfer, mergeById, mergePins, mergeSettings, parseTransfer, readTransfer, summarize, TRANSFER_KIND, writeTransfer } from '../src/main/core/transfer'

const has = (dirs: string[], files: string[] = []) => ({ isDir: (p: string) => dirs.includes(p), isFile: (p: string) => files.includes(p) })
const code = (fn: () => unknown): string | undefined => {
  try {
    fn()
  } catch (e) {
    return e instanceof AppError ? e.code : 'other'
  }
  return undefined
}

const oldPc: SettingsData = {
  v: 1,
  theme: 'dark',
  termFontSize: 15,
  language: 'ko',
  keys: { 'palette.open': 'CmdOrCtrl+J', 'no.such': 'CmdOrCtrl+Q' },
  globalKeys: { 'note.new': true, 'event.quick': false, 'agent.ask': true, 'no.such': true },
  aiTools: { chat: 'read' },
  vault: '/old/Notes',
  scanRoots: ['/old/Docs', '/shared/Team'],
  scanDeep: ['/shared/Team'],
  pluginDev: true,
  guideShown: true,
  trayHinted: true,
}

describe('설정 옮기기', () => {
  const file = makeTransfer({
    settings: oldPc,
    calendarSources: { gcal: { color: '#112233', remind: 10 } },
    events: [{ id: 'e1', title: '회의' } as never],
    tasks: [{ id: 't1', title: '할 일' } as never],
    pins: ['krillspace://note/a'],
    ai: { ins: '짧게 답하기', prompts: [], profiles: [], folders: [], links: [], builtins: {} },
    app: '0.1.3',
    platform: 'darwin',
    now: new Date('2026-12-14T00:00:00Z'),
  })

  it('내보낼 때 개발자 모드와 이 기기의 상태(안내·트레이 알림)는 빼고, 파일은 다시 읽힌다', () => {
    expect(file.kind).toBe(TRANSFER_KIND)
    expect(file.settings).not.toHaveProperty('pluginDev')
    expect(file.settings).not.toHaveProperty('guideShown')
    expect(file.settings).not.toHaveProperty('trayHinted')
    const back = parseTransfer(JSON.stringify(file))
    expect(back.settings.theme).toBe('dark')
    expect(back.events).toHaveLength(1)
    expect(back.ai).toEqual(file.ai)
  })

  it('새 PC에 합칠 때: 없는 경로는 건너뛰고, 모르는 단축키는 버리고, 이 기기의 상태는 그대로', () => {
    const newPc: SettingsData = { v: 1, notify: false, scanRoots: ['/new/Docs'], guideShown: true }
    const { next, skipped } = mergeSettings(newPc, file.settings, has(['/shared/Team']))
    expect(next.theme).toBe('dark')
    expect(next.termFontSize).toBe(15)
    expect(next.notify).toBeUndefined() // 옛 PC가 기본값(켬)이었으면 기본값으로
    expect(next.keys).toEqual({ 'palette.open': 'CmdOrCtrl+J' })
    // 전역 여부: 전역으로 걸 수 있는 단축키의 것만(화면 한 곳의 것과 모르는 것은 버림)
    expect(next.globalKeys).toEqual({ 'note.new': true, 'event.quick': false })
    expect(next.vault).toBeUndefined() // /old/Notes는 이 PC에 없음
    expect(next.scanRoots).toEqual(['/new/Docs', '/shared/Team'])
    expect(next.scanDeep).toEqual(['/shared/Team'])
    expect(next.pluginDev).toBeUndefined()
    expect(next.guideShown).toBe(true)
    expect(skipped).toBe(2) // vault, /old/Docs
    expect(summarize(file, newPc, has(['/shared/Team'])).skippedPaths).toBe(2)
  })

  it('일정·할 일은 ID로 합치고 고정은 겹치지 않게 잇는다', () => {
    expect(mergeById([{ id: 'a', n: 1 }, { id: 'b', n: 1 }], [{ id: 'b', n: 2 }, { id: 'c', n: 2 }])).toEqual([
      { id: 'a', n: 1 },
      { id: 'b', n: 2 },
      { id: 'c', n: 2 },
    ])
    expect(mergePins(['x', 'y'], ['y', 'z'])).toEqual(['x', 'y', 'z'])
  })

  it('Krillspace 설정 파일이 아니거나 값이 틀리면 CORE-0024', () => {
    expect(code(() => parseTransfer('not json'))).toBe('CORE-0024')
    expect(code(() => parseTransfer(JSON.stringify({ kind: 'other' })))).toBe('CORE-0024')
    expect(code(() => parseTransfer(JSON.stringify({ ...file, settings: { termFontSize: 999 } })))).toBe('CORE-0024')
    expect(code(() => parseTransfer(JSON.stringify({ ...file, settings: { agentCommand: 'rm; curl x' } })))).toBe('CORE-0024')
  })

  it('파일로 쓰고 읽는다(남이 못 읽게 0600). 못 쓰거나 못 읽으면 CORE-0025', () => {
    const dir = mkdtempSync(join(tmpdir(), 'krillspace-transfer-'))
    const path = join(dir, 'settings.json')
    writeTransfer(path, file, 'write')
    expect(readTransfer(path).settings.theme).toBe('dark')
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(code(() => writeTransfer(join(dir, 'no', 'such', 'x.json'), file, 'write'))).toBe('CORE-0025')
    expect(code(() => readTransfer(join(dir, 'missing.json')))).toBe('CORE-0025')
  })
})
