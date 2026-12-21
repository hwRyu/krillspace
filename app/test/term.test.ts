import { describe, expect, it } from 'vitest'
import type { AppEvent } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { EventBus } from '../src/main/core/bus'
import { stripControl, TermManager } from '../src/main/term/manager'
import { makeLogger, sleep } from './helpers'

import { FakePty, setup } from './term-helpers'

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return (e as AppError).code
  }
  return 'no error'
}

describe('터미널 세션', () => {
  it('셸을 노트 폴더에서 띄우고, 출력을 이벤트로 내보내고, 입력을 셸에 넘긴다', async () => {
    const t = setup()
    const info = (await t.run('term.open', { cols: 100, rows: 30 })) as { id: string; link: string; shell: string }
    expect(info.id).toMatch(/^t[0-9a-f]{12}$/)
    expect(info.link).toBe(`krillspace://term/${info.id}`)
    expect(info.shell).toBe('zsh')
    const pty = t.ptys[0]
    expect(pty.file).toBe('/bin/zsh')
    expect(pty.opts).toMatchObject({ cols: 100, rows: 30, cwd: '/vault/notes', name: 'xterm-256color' })
    expect(pty.opts.env['KRILLSPACE_TERM_ID']).toBe(info.id)

    pty.emit('hello\r\n')
    expect(t.events).toContainEqual({ name: 'term.data', id: info.id, data: 'hello\r\n' })
    await t.run('term.write', { id: info.id, data: 'ls\r' })
    expect(pty.written).toEqual(['ls\r'])
    await t.run('term.resize', { id: info.id, cols: 120, rows: 40 })
    expect(pty.size).toEqual([120, 40])
    expect(t.links.resolve(info.link)).toMatchObject({ exists: true, title: '터미널 1' })
  })

  it('노트 폴더가 없으면 홈 폴더에서 연다', () => {
    const t = setup({ cwdExists: false })
    t.term.open({ cols: 80, rows: 24 })
    expect(t.ptys[0].opts.cwd).toBe('/home/me')
  })

  it('출력을 모았다가 한 번에 보낸다', async () => {
    const logger = makeLogger()
    const bus = new EventBus()
    const events: AppEvent[] = []
    bus.onAny((e) => events.push(e))
    let pty!: FakePty
    const term = new TermManager({
      spawn: (f, a, o) => (pty = new FakePty(f, a, o)),
      bus,
      log: logger.module('term'),
      shell: { file: '/bin/sh', args: [] },
      cwd: () => '/',
      fallbackCwd: '/',
      exists: () => true,
      env: () => ({}),
      flushMs: 5,
    })
    term.open({ cols: 80, rows: 24 })
    pty.emit('a')
    pty.emit('b')
    pty.emit('c')
    expect(events).toHaveLength(0)
    await new Promise((r) => setTimeout(r, 30))
    expect(events.map((e) => (e.name === 'term.data' ? e.data : ''))).toEqual(['abc'])
  })

  it('셸이 끝나면 이벤트로 알리고, 그 세션의 AI 토큰을 무효로 하게 한다', async () => {
    const t = setup()
    const { id } = t.term.open({ cols: 80, rows: 24 })
    t.ptys[0].emit('bye\r\n')
    t.ptys[0].end(3)
    expect(t.events.at(-1)).toEqual({ name: 'term.exited', id, exitCode: 3, signal: undefined })
    expect(t.ended).toEqual([id])
    expect(t.term.list()[0].exited).toEqual({ exitCode: 3, signal: undefined })
    // 끝난 세션의 출력은 닫기 전까지 읽을 수 있다
    expect(t.term.read(id, { maxChars: 100, plain: true }).text).toBe('bye\n')
    expect(await codeOf(t.run('term.write', { id, data: 'x' }))).toBe('TERM-0005')
    expect(await codeOf(t.run('term.resize', { id, cols: 90, rows: 20 }))).toBe('TERM-0005')
    await t.run('term.close', { id })
    expect(t.term.list()).toEqual([])
    expect(t.ended).toEqual([id]) // 두 번 부르지 않는다
  })

  it('닫으면 셸을 끝내고 목록에서 뺀다', async () => {
    const t = setup()
    const { id } = t.term.open({ cols: 80, rows: 24 })
    await t.run('term.close', { id })
    expect(t.ptys[0].killed).toBe(true)
    expect(t.ended).toEqual([id])
    t.ptys[0].end(0) // 닫은 뒤에 오는 종료 알림은 무시한다
    expect(t.events.filter((e) => e.name === 'term.exited')).toEqual([])
    expect(await codeOf(t.run('term.close', { id }))).toBe('TERM-0004')
    expect(await codeOf(t.run('term.read', { id: 'nope' }))).toBe('TERM-0004')
    expect(t.links.resolve(`krillspace://term/${id}`)).toMatchObject({ exists: false })
  })

  it('앱을 끝낼 때: 모든 셸을 끝내고, 끝났다는 알림이 다 온 뒤에 돌아온다', async () => {
    const t = setup()
    t.term.open({ cols: 80, rows: 24 })
    const b = t.term.open({ cols: 80, rows: 24 })
    await t.run('term.close', { id: b.id }) // 닫았지만 종료 알림은 아직 오지 않은 셸도 기다린다
    expect(t.term.liveCount).toBe(2)
    let done = false
    const p = t.term.shutdown({ waitMs: 2000, killAfterMs: 1000 }).then((r) => ((done = true), r))
    expect(t.ptys.map((x) => x.killed)).toEqual([true, true])
    t.ptys[0].end(0)
    await sleep(20)
    expect(done).toBe(false)
    t.ptys[1].end(0)
    expect(await p).toMatchObject({ count: 2, forced: 0, left: 0 })
    expect(t.term.list()).toEqual([])
    expect(t.ended).toHaveLength(2)
    expect(t.logger.query({ event: 'term.shutdown' })[0]).toMatchObject({ level: 'info', count: 2, left: 0 })
    // 열린 셸이 없으면 바로 돌아오고 기록하지 않는다
    expect(await t.term.shutdown()).toMatchObject({ count: 0, left: 0 })
    expect(t.logger.query({ event: 'term.shutdown' })).toHaveLength(1)
  })

  it('앱을 끝낼 때: 끝나지 않는 셸은 강제로 끝내고, 그래도 알림이 없으면 정해 둔 시간까지만 기다린다', async () => {
    const t = setup()
    t.term.open({ cols: 80, rows: 24 })
    const r = await t.term.shutdown({ waitMs: 80, killAfterMs: 20 })
    expect(t.ptys[0].signals).toEqual([undefined, 'SIGKILL'])
    expect(r).toMatchObject({ count: 1, forced: 1, left: 1 })
    expect(t.logger.query({ event: 'term.shutdown' })[0]).toMatchObject({ level: 'warn', left: 1 })
  })

  it('세션 수 한도를 넘기지 않는다', () => {
    const t = setup({ max: 2 })
    t.term.open({ cols: 80, rows: 24 })
    t.term.open({ cols: 80, rows: 24 })
    expect(() => t.term.open({ cols: 80, rows: 24 })).toThrowError(expect.objectContaining({ code: 'TERM-0003' }))
  })

  it('셸을 띄우지 못하면 TERM-0002, 엔진이 없으면 TERM-0001', async () => {
    const a = setup({ fail: new Error('posix_spawnp failed.') })
    expect(await codeOf(a.run('term.open', {}))).toBe('TERM-0002')
    expect(a.ended).toHaveLength(1) // 만들어 둔 토큰을 되돌린다
    expect(a.term.list()).toEqual([])
    const b = setup({ fail: new AppError('TERM-0001', { platform: 'linux', arch: 'riscv64' }) })
    expect(await codeOf(b.run('term.open', {}))).toBe('TERM-0001')
  })

  it('최근 출력만 보관한다', () => {
    const t = setup({ bufferChars: 10 })
    const { id } = t.term.open({ cols: 80, rows: 24 })
    for (const s of ['aaaa', 'bbbb', 'cccc', 'dddd']) t.ptys[0].emit(s)
    expect(t.term.read(id, { maxChars: 100, plain: false }).text).toBe('ccccdddd')
    expect(t.term.read(id, { maxChars: 3, plain: false })).toMatchObject({ text: 'ddd', truncated: true })
  })

  it('AI에게는 목록과 출력 읽기만 연다', async () => {
    const t = setup()
    const { id } = t.term.open({ cols: 80, rows: 24 })
    t.ptys[0].emit('\x1b[1;32m$\x1b[0m npm test\r\n\x1b]0;title\x07FAIL  a.test.ts\r\n')
    const r = (await t.run('term.read', { id }, 'ai')) as { text: string }
    expect(r.text).toBe('$ npm test\nFAIL  a.test.ts\n')
    expect(await t.run('term.list', {}, 'ai')).toHaveLength(1)
    for (const [cmd, args] of [
      ['term.open', {}],
      ['term.write', { id, data: 'rm -rf ~\r' }],
      ['term.resize', { id, cols: 80, rows: 24 }],
      ['term.close', { id }],
      ['term.snapshot', { id }],
      ['term.clipboard', {}],
    ] as const) {
      expect(await codeOf(t.run(cmd, args, 'ai')), cmd).toBe('CORE-0011')
    }
    expect(t.ptys[0].written).toEqual([])
  })

  it('붙여넣기: 화면만 클립보드 글을 받는다(AI에게는 열지 않는다)', async () => {
    const t = setup()
    t.picks.clip = 'git status\n'
    expect(await t.run('term.clipboard', {})).toBe('git status\n')
    expect(await codeOf(t.run('term.clipboard', {}, 'ai'))).toBe('CORE-0011')
    // 화면 밖(AI·플러그인)에 보이는 도구 목록에도 없다
    expect(t.commands.outsideTools().some((x) => x.id === 'term.clipboard')).toBe(false)
  })

  it('로그에 입력, 출력, 환경 변수 값을 남기지 않고, 입력 명령은 기록을 쌓지 않는다', async () => {
    const t = setup()
    const { id } = t.term.open({ cols: 80, rows: 24 })
    t.ptys[0].emit('password: hunter2\r\n')
    await t.run('term.write', { id, data: 'echo top-secret-input\r' })
    await t.run('term.resize', { id, cols: 81, rows: 25 })
    t.ptys[0].end(0)
    const lines = t.logger.query({ limit: 100 })
    const text = JSON.stringify(lines)
    expect(text).not.toMatch(/hunter2|top-secret-input|secret-token-value|\/vault\/notes/)
    expect(lines.map((l) => l.event)).toEqual(expect.arrayContaining(['term.opened', 'term.exited']))
    expect(lines.filter((l) => l.command === 'term.write' || l.command === 'term.resize')).toEqual([])
  })
})

describe('제어 문자 빼기', () => {
  it('색, 커서 이동, 창 제목을 뺀다', () => {
    expect(stripControl('\x1b[31mred\x1b[0m \x1b[2K\x1b[1Gok\x1b]2;my title\x1b\\!')).toBe('red ok!')
    expect(stripControl('\x1b[?2004h% \x1b[?2004l')).toBe('% ')
  })
  it('한 줄을 다시 쓴 출력은 마지막 모습만 남긴다', () => {
    expect(stripControl('10%\r50%\r100%\r\ndone')).toBe('100%\ndone')
    expect(stripControl('abcdef\rXY')).toBe('XYcdef')
    expect(stripControl('lss\b \b\r\n')).toBe('ls\n') // 셸이 글자를 지울 때 보내는 모양
  })
})
