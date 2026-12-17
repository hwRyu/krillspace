// 터미널의 상태(작업 중, 기다림, 끝남)와 탭 다루기(이름, 순서, 폴더 골라 열기)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppEvent, TermInfo, TermNode, TermTabs } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { BUSY_AFTER_MS, LONG_MS, QUIET_MS } from '../src/main/term/activity'
import { FakePty, setup } from './term-helpers'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

async function opened(opts: { prompt?: boolean } = {}) {
  const t = setup()
  const info = (await t.run('term.open', { cols: 80, rows: 24 })) as TermInfo
  const pty = t.ptys[0]
  if (opts.prompt !== false) {
    // 셸이 떠서 프롬프트를 그린다
    pty.emit('$ ')
    vi.advanceTimersByTime(QUIET_MS)
  }
  const list = async () => (await t.run('term.list', {})) as TermInfo[]
  const me = async () => (await list()).find((x) => x.id === info.id)!
  const of = <N extends AppEvent['name']>(name: N) => t.events.filter((e): e is Extract<AppEvent, { name: N }> => e.name === name)
  return { ...t, info, pty, list, me, states: () => of('term.state').map((e) => [e.state, e.reason].filter(Boolean).join(':')), alerts: () => of('term.attention') }
}

/** ms 동안 출력을 이어 낸다 */
function work(pty: FakePty, ms: number, step = 500) {
  for (let at = 0; at < ms; at += step) {
    pty.emit('.')
    vi.advanceTimersByTime(step)
  }
  pty.emit('.')
}

describe('터미널의 상태', () => {
  it('출력이 이어지면 작업 중이고, 보지 않는 사이에 셸로 돌아와 멈추면 끝남으로 알린다', async () => {
    const t = await opened()
    expect((await t.me()).state).toBe('idle')
    // 프롬프트를 그리는 짧은 출력은 작업이 아니다
    work(t.pty, BUSY_AFTER_MS - 500)
    expect(t.states()).toEqual([])
    work(t.pty, LONG_MS)
    expect(t.states()).toEqual(['working'])
    expect((await t.me()).state).toBe('working')
    vi.advanceTimersByTime(QUIET_MS - 1)
    expect(t.alerts()).toEqual([])
    vi.advanceTimersByTime(1)
    expect(t.states()).toEqual(['working', 'done'])
    expect(t.alerts()).toEqual([{ name: 'term.attention', id: t.info.id, state: 'done', reason: undefined, title: '터미널 1', link: t.info.link }])
    expect(t.logger.query({ event: 'term.attention' })[0]).toMatchObject({ term: t.info.id, state: 'done' })
    // 들여다보면 표시를 거둔다
    await t.run('term.view', { ids: [t.info.id] })
    expect((await t.me()).state).toBe('idle')
    expect(t.states()).toEqual(['working', 'done', 'idle'])
  })

  it('프로그램이 돌고 있는데 출력이 멈추면 입력을 기다리는 것으로 본다. 입력하면 거둔다', async () => {
    const t = await opened()
    t.pty.foreground = 'claude'
    work(t.pty, LONG_MS + BUSY_AFTER_MS)
    expect(await t.me()).toMatchObject({ state: 'working', program: 'claude' })
    vi.advanceTimersByTime(QUIET_MS)
    expect(await t.me()).toMatchObject({ state: 'waiting', reason: 'quiet', program: 'claude' })
    expect(t.alerts().map((e) => [e.state, e.reason])).toEqual([['waiting', 'quiet']])
    await t.run('term.write', { id: t.info.id, data: 'y\r' })
    expect((await t.me()).state).toBe('idle')
    // 셸의 이름(로그인 셸의 "-zsh" 포함)은 프로그램으로 치지 않는다
    t.pty.foreground = '-zsh'
    vi.advanceTimersByTime(1000)
    work(t.pty, BUSY_AFTER_MS + 500)
    expect((await t.me()).program).toBeUndefined()
  })

  it('셸 파일의 이름과 실제 프로세스의 이름이 달라도 셸로 알아본다', async () => {
    // 첫 출력 때(아직 입력이 없을 때) 앞에서 도는 것이 셸 자신이다
    const t = await opened({ prompt: false })
    t.pty.foreground = 'myshell-5.2'
    t.pty.emit('$ ')
    vi.advanceTimersByTime(QUIET_MS * 2)
    work(t.pty, LONG_MS + BUSY_AFTER_MS)
    vi.advanceTimersByTime(QUIET_MS)
    expect(await t.me()).toMatchObject({ state: 'done' })
    expect((await t.me()).program).toBeUndefined()
    // 셸 안에서 연 다른 셸도 프로그램이 아니다
    await t.run('term.view', { ids: [t.info.id] })
    await t.run('term.view', { ids: [] })
    t.pty.foreground = 'bash'
    work(t.pty, LONG_MS + BUSY_AFTER_MS)
    vi.advanceTimersByTime(QUIET_MS)
    expect((await t.me()).state).toBe('done')
  })

  it('짧게 끝난 작업과 보고 있는 터미널은 알리지 않는다', async () => {
    const t = await opened()
    work(t.pty, BUSY_AFTER_MS + 1000)
    vi.advanceTimersByTime(QUIET_MS)
    expect(t.states()).toEqual(['working', 'idle'])
    await t.run('term.view', { ids: [t.info.id] })
    work(t.pty, LONG_MS * 2)
    vi.advanceTimersByTime(QUIET_MS)
    expect(t.states()).toEqual(['working', 'idle', 'working', 'idle'])
    expect(t.alerts()).toEqual([])
    // 다른 곳을 보면 다시 알린다
    await t.run('term.view', { ids: [] })
    work(t.pty, LONG_MS * 2)
    vi.advanceTimersByTime(QUIET_MS)
    expect(t.alerts()).toHaveLength(1)
  })

  it('친 글자가 되돌아온 출력과 크기를 바꾼 뒤의 다시 그리기는 작업으로 세지 않는다', async () => {
    const t = await opened()
    for (let i = 0; i < 40; i++) {
      await t.run('term.write', { id: t.info.id, data: 'a' })
      t.pty.emit('a')
      vi.advanceTimersByTime(200)
    }
    for (let i = 0; i < 20; i++) {
      await t.run('term.resize', { id: t.info.id, cols: 80 + i, rows: 24 })
      t.pty.emit('\x1b[2J$ ')
      vi.advanceTimersByTime(200)
    }
    expect(t.states()).toEqual([])
  })

  it('벨과 알림 신호(OSC 9, 99, 777)는 확인을 기다리는 것이다. 창 제목의 끝 표시와 진행률은 아니다', async () => {
    const t = await opened()
    // 프롬프트마다 오는 창 제목(OSC 0 ... BEL), 조각이 나뉜 것, 진행률(OSC 9;4)
    t.pty.emit('\x1b]0;~/notes\x07$ ')
    t.pty.emit('\x1b]2;long ti')
    t.pty.emit('tle\x07$ ')
    t.pty.emit('\x1b]9;4;1;50\x07')
    t.pty.emit('\x1b]7;file://host/x\x1b\\')
    expect(t.states()).toEqual([])
    t.pty.emit('done\x07')
    expect(t.states()).toEqual(['waiting:signal'])
    expect(t.alerts().map((e) => [e.state, e.reason])).toEqual([['waiting', 'signal']])
    await t.run('term.view', { ids: [t.info.id] })
    await t.run('term.view', { ids: [] })
    for (const seq of ['\x1b]9;입력을 기다립니다\x07', '\x1b]777;notify;제목;내용\x1b\\', '\x1b]99;i=1;hello\x1b\\']) {
      t.pty.emit(seq)
      expect((await t.me()).reason).toBe('signal')
      await t.run('term.write', { id: t.info.id, data: '\r' })
      expect((await t.me()).state).toBe('idle')
      vi.advanceTimersByTime(1000)
    }
    // 보고 있는 터미널의 벨은 알리지 않는다
    await t.run('term.view', { ids: [t.info.id] })
    t.pty.emit('\x07')
    expect((await t.me()).state).toBe('idle')
    // 알림 신호의 글은 로그에 남지 않는다
    expect(JSON.stringify(t.logger.query({}))).not.toContain('입력을 기다립니다')
  })

  it('AI의 승인 요청은 기다림으로, 연결한 에이전트는 탭에 이름으로 보인다', async () => {
    const t = await opened()
    t.bus.emit({ name: 'ai.connected', term: t.info.id, client: 'claude-code\x1b[31m\n' + 'x'.repeat(80) })
    const agent = (await t.me()).agent!
    expect(agent.startsWith('claude-code[31mxxx')).toBe(true)
    expect(agent).toHaveLength(40)
    t.bus.emit({ name: 'ai.connected', term: 't00000000dead', client: 'ghost' }) // 없는 터미널은 넘긴다
    const ask = (id: string) => t.bus.emit({ name: 'ai.approval', request: { id, command: 'note.create', title: '새 노트', origin: 'app', term: t.info.id, fields: [], askedAt: 0 } })
    ask('a000000000001')
    ask('a000000000002')
    expect(await t.me()).toMatchObject({ state: 'waiting', reason: 'approval' })
    // 승인 창은 앱이 따로 띄운다. 터미널 알림은 보내지 않는다
    expect(t.alerts()).toEqual([])
    // 기다리는 동안의 출력과 들여다보기로는 풀리지 않는다
    work(t.pty, LONG_MS)
    await t.run('term.view', { ids: [t.info.id] })
    expect((await t.me()).reason).toBe('approval')
    t.bus.emit({ name: 'ai.approvalClosed', id: 'a000000000001', result: 'allowed' })
    expect((await t.me()).state).toBe('waiting')
    t.bus.emit({ name: 'ai.approvalClosed', id: 'a000000000002', result: 'denied' })
    expect((await t.me()).state).toBe('idle')
    // AI가 읽는 목록에도 상태가 들어 있다
    expect(((await t.run('term.list', {}, 'ai')) as TermInfo[])[0]).toMatchObject({ state: 'idle', agent })
  })

  it('TERM-0007 프로그램 이름을 읽지 못하면 한 번만 기록하고, 상태는 이름 없이 정한다', async () => {
    const t = await opened()
    t.pty.foreground = 'throw'
    work(t.pty, LONG_MS + BUSY_AFTER_MS)
    vi.advanceTimersByTime(QUIET_MS)
    expect(await t.me()).toMatchObject({ state: 'done' })
    const failed = t.logger.query({ event: 'term.program.failed' })
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ code: 'TERM-0007', term: t.info.id })
  })

  it('셸이 끝나거나 터미널을 닫으면 상태와 타이머를 거둔다', async () => {
    const t = await opened()
    t.bus.emit({ name: 'ai.connected', term: t.info.id, client: 'agent' })
    work(t.pty, LONG_MS)
    t.pty.end(0)
    expect(await t.me()).toMatchObject({ state: 'idle', exited: { exitCode: 0 } })
    expect((await t.me()).agent).toBeUndefined()
    vi.advanceTimersByTime(QUIET_MS * 2)
    expect(t.alerts()).toEqual([])
    const b = (await t.run('term.open', {})) as TermInfo
    work(t.ptys[1], LONG_MS)
    await t.run('term.close', { id: b.id })
    vi.advanceTimersByTime(QUIET_MS * 2)
    expect(t.alerts()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('터미널 탭', () => {
  const code = async (p: Promise<unknown>) => p.then(() => undefined, (e) => (e as AppError).code)

  it('이름을 바꾼다. 이름은 한 줄로 다듬고 로그에 남기지 않는다', async () => {
    const t = await opened()
    const renamed = (await t.run('term.rename', { id: t.info.id, title: '  배포\n서버 \x07 로그  ' })) as TermInfo
    expect(renamed.title).toBe('배포 서버 로그')
    expect(t.links.resolve(t.info.link)).toMatchObject({ exists: true, title: '배포 서버 로그' })
    expect(((await t.run('term.rename', { id: t.info.id, title: 'ㄱ'.repeat(100) })) as TermInfo).title).toHaveLength(40)
    // 다듬고 나서 빈 이름이면 그대로 둔다
    expect(((await t.run('term.rename', { id: t.info.id, title: ' \n ' })) as TermInfo).title).toHaveLength(40)
    expect(await code(t.run('term.rename', { id: t.info.id, title: '' }))).toBe('CORE-0002')
    expect(await code(t.run('term.rename', { id: 't00000000dead', title: 'x' }))).toBe('TERM-0004')
    expect(t.logger.query({ event: 'term.renamed' }).map((l) => l['chars']).sort()).toEqual([40, 40, 8])
    expect(JSON.stringify(t.logger.query({}))).not.toContain('배포')
  })

  it('탭의 순서를 바꾼다', async () => {
    const t = await opened()
    const b = (await t.run('term.open', {})) as TermInfo
    const c = (await t.run('term.open', {})) as TermInfo
    const ids = (l: TermInfo[]) => l.map((x) => x.id)
    const move = async (id: string, to: number) => ((await t.run('term.move', { id, to })) as TermTabs).sessions
    expect(ids(await move(c.id, 0))).toEqual([c.id, t.info.id, b.id])
    expect(ids(await move(c.id, 1))).toEqual([t.info.id, c.id, b.id])
    // 범위를 넘으면 끝으로 간다
    expect(ids(await move(t.info.id, 50))).toEqual([c.id, b.id, t.info.id])
    expect(ids(await t.list())).toEqual([c.id, b.id, t.info.id])
    expect(await code(t.run('term.move', { id: 't00000000dead', to: 0 }))).toBe('TERM-0004')
    expect(await code(t.run('term.move', { id: c.id, to: -1 }))).toBe('CORE-0002')
  })

  it('칸을 나누면 새 터미널이 그 옆에 놓이고, 칸을 닫으면 남은 쪽이 자리를 차지한다', async () => {
    const t = await opened()
    const a = t.info.id
    const other = ((await t.run('term.open', {})) as TermInfo).id
    const split = async (id: string, dir: 'row' | 'col') => (await t.run('term.split', { id, dir, cols: 40, rows: 24 })) as { id: string } & TermTabs
    const r1 = await split(a, 'row')
    const b = r1.id
    expect(t.ptys.at(-1)!.opts).toMatchObject({ cols: 40, cwd: '/vault/notes' })
    expect(r1.layout).toMatchObject([{ dir: 'row', ratio: 0.5, a: { pane: a }, b: { pane: b } }, { pane: other }])
    // 목록은 탭의 순서, 탭 안에서는 칸의 순서
    expect(r1.sessions.map((s) => s.id)).toEqual([a, b, other])
    // 나눈 칸을 다시 나눈다
    const r2 = await split(b, 'col')
    const c = r2.id
    expect(r2.layout[0]).toMatchObject({ dir: 'row', a: { pane: a }, b: { dir: 'col', a: { pane: b }, b: { pane: c } } })
    expect(t.logger.query({ event: 'term.split' })).toHaveLength(2)

    // 크기 비율. 한쪽이 너무 작아지지 않게 한다
    const id1 = (r2.layout[0] as Extract<TermNode, { split: string }>).split
    await t.run('term.ratio', { split: id1, ratio: 0.7 })
    await t.run('term.ratio', { split: ((r2.layout[0] as Extract<TermNode, { split: string }>).b as Extract<TermNode, { split: string }>).split, ratio: 0.01 })
    const tabs = (await t.run('term.tabs', {})) as TermTabs
    expect(tabs.layout[0]).toMatchObject({ ratio: 0.7, b: { ratio: 0.15 } })
    expect(await code(t.run('term.ratio', { split: 's00000000dead', ratio: 0.5 }))).toBe('TERM-0008')
    // 크기 바꾸기는 기록을 쌓지 않는다
    expect(t.logger.query({ event: 'command.finished' }).some((l) => l['command'] === 'term.ratio')).toBe(false)

    // 칸이 든 탭을 옮기면 칸들이 함께 간다
    expect(((await t.run('term.move', { id: c, to: 1 })) as TermTabs).sessions.map((s) => s.id)).toEqual([other, a, b, c])
    // 칸을 닫으면 남은 쪽이 그 분할의 자리를 차지한다
    const closed = (await t.run('term.close', { id: b })) as TermTabs
    expect(closed.layout).toMatchObject([{ pane: other }, { split: id1, ratio: 0.7, a: { pane: a }, b: { pane: c } }])
    expect(((await t.run('term.close', { id: a })) as TermTabs).layout).toEqual([{ pane: other }, { pane: c }])
    expect(await code(t.run('term.split', { id: b, dir: 'row' }))).toBe('TERM-0004')
  })

  it('보이는 탭의 칸은 모두 보고 있는 것이다', async () => {
    const t = await opened()
    const b = ((await t.run('term.split', { id: t.info.id, dir: 'row' })) as { id: string }).id
    t.ptys[1].emit('$ ')
    vi.advanceTimersByTime(QUIET_MS)
    await t.run('term.view', { ids: [t.info.id, b] })
    work(t.ptys[1], LONG_MS + BUSY_AFTER_MS)
    vi.advanceTimersByTime(QUIET_MS)
    expect(t.alerts()).toEqual([])
    expect((await t.list()).map((s) => s.state)).toEqual(['idle', 'idle'])
    // 다른 탭을 보면 알린다
    await t.run('term.view', { ids: [] })
    work(t.ptys[1], LONG_MS + BUSY_AFTER_MS)
    vi.advanceTimersByTime(QUIET_MS)
    expect(t.alerts()).toMatchObject([{ id: b, state: 'done' }])
  })

  it('폴더를 골라 열면 그 폴더에서 뜨고 이름은 폴더 이름이다. 폴더는 OS 창에서만 고른다', async () => {
    const t = await opened()
    // 고르기를 그만두면 열지 않는다
    expect(await t.run('term.openIn', {})).toBeNull()
    expect(t.ptys).toHaveLength(1)
    t.picks.folder = '/work/billing-api'
    const info = (await t.run('term.openIn', { cols: 90, rows: 20 })) as TermInfo
    expect(info.title).toBe('billing-api')
    expect(t.ptys[1].opts).toMatchObject({ cwd: '/work/billing-api', cols: 90 })
    // 다음 터미널의 번호는 건너뛰지 않는다
    expect(((await t.run('term.open', {})) as TermInfo).title).toBe('터미널 2')
    // 경로를 인자로 받지 않는다
    await t.run('term.open', { cols: 80, rows: 24, cwd: '/etc' })
    expect(t.ptys.at(-1)!.opts.cwd).toBe('/vault/notes')
    expect(t.logger.query({ event: 'term.opened' }).filter((l) => l['picked'])).toHaveLength(1)
    expect(JSON.stringify(t.logger.query({}))).not.toContain('billing')
  })

  it('탭을 다루는 명령은 화면에서만 부른다', async () => {
    const t = await opened()
    for (const [id, args] of [
      ['term.openIn', {}],
      ['term.rename', { id: t.info.id, title: 'x' }],
      ['term.move', { id: t.info.id, to: 0 }],
      ['term.split', { id: t.info.id, dir: 'row' }],
      ['term.ratio', { split: 's000000000000', ratio: 0.5 }],
      ['term.tabs', {}],
      ['term.view', { ids: [t.info.id] }],
    ] as const)
      expect(await code(t.run(id, args, 'ai'))).toBe('CORE-0011')
    // 보고 있다는 알림은 기록을 쌓지 않는다
    await t.run('term.view', { ids: [t.info.id] })
    await t.run('term.view', { ids: ['t00000000dead'] })
    expect(t.logger.query({ event: 'command.finished' }).some((l) => l['command'] === 'term.view')).toBe(false)
  })
})
