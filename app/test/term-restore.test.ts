// 앱을 다시 켰을 때 터미널 탭, 이름, 분할 배치를 되살린다
import { describe, expect, it } from 'vitest'
import type { TermInfo, TermNode, TermTabs } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { setup, type FakeSaved } from './term-helpers'

type Split = Extract<TermNode, { split: string }>

const code = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    if (e instanceof AppError) return e.code
    throw e
  }
  return undefined
}

/** 탭 둘: [배포 | (터미널 2 / billing-api)], 터미널 3. 패널은 열려 있다 */
async function worked(saved: FakeSaved) {
  const t = setup({ saved })
  await t.run('term.tabs', { restore: true })
  await t.run('term.panel', { open: true })
  const a = (await t.run('term.open', {})) as TermInfo
  await t.run('term.rename', { id: a.id, title: '배포' })
  const b = (await t.run('term.split', { id: a.id, dir: 'row' })) as { id: string } & TermTabs
  t.picks.folder = '/work/billing-api'
  const c = (await t.run('term.openIn', {})) as TermInfo
  await t.run('term.close', { id: c.id })
  const d = (await t.run('term.split', { id: b.id, dir: 'col' })) as { id: string } & TermTabs
  await t.run('term.ratio', { split: (d.layout[0] as Split).split, ratio: 0.7 })
  const e = (await t.run('term.open', {})) as TermInfo
  return { ...t, ids: { a: a.id, b: b.id, d: d.id, e: e.id } }
}

describe('터미널 되살리기', () => {
  it('탭의 순서, 이름, 분할 배치, 고른 폴더를 남기고 다시 켜면 새 셸로 되살린다', async () => {
    const saved: FakeSaved = { data: { v: 1, tabs: [] }, writes: 0 }
    const first = await worked(saved)
    // 고른 폴더에서 연 칸을 더한다
    first.picks.folder = '/work/billing-api'
    const picked = (await first.run('term.openIn', {})) as TermInfo
    first.ptys[0].emit('secret-output')
    expect(saved.data).toMatchObject({
      v: 1,
      open: true,
      tabs: [{ dir: 'row', ratio: 0.7, a: { title: '배포' }, b: { dir: 'col', ratio: 0.5, a: { title: '터미널 2' }, b: { title: '터미널 3' } } }, { title: '터미널 4' }, { title: 'billing-api', cwd: '/work/billing-api' }],
    })
    // 화면의 내용과 세션 ID, 토큰은 남기지 않는다
    const text = JSON.stringify(saved.data)
    for (const no of ['secret-output', first.ids.a, picked.id, 'secret-token-value']) expect(text).not.toContain(no)

    // 앱을 끈다. 끄면서 닫는 것은 남긴 것에서 빼지 않는다
    const writes = saved.writes
    const done = first.term.shutdown({ waitMs: 50, killAfterMs: 10 })
    for (const p of first.ptys) p.end(0)
    await done
    expect(saved.writes).toBe(writes)

    // 다시 켠다
    const t = setup({ saved })
    expect(await t.run('term.saved', {})).toEqual({ tabs: 3, open: true })
    expect(t.ptys).toHaveLength(0)
    const tabs = (await t.run('term.tabs', { restore: true, cols: 100, rows: 30 })) as TermTabs
    expect(tabs.sessions.map((s) => s.title)).toEqual(['배포', '터미널 2', '터미널 3', '터미널 4', 'billing-api'])
    expect(tabs.layout).toMatchObject([{ dir: 'row', ratio: 0.7, b: { dir: 'col', ratio: 0.5 } }, {}, {}])
    // 새 셸이다: ID가 다르고, 고른 폴더에서 뜨고, 받은 크기로 뜬다
    expect(tabs.sessions.map((s) => s.id)).not.toContain(first.ids.a)
    expect(t.ptys.map((p) => p.opts.cwd)).toEqual(['/vault/notes', '/vault/notes', '/vault/notes', '/vault/notes', '/work/billing-api'])
    expect(t.ptys[0].opts).toMatchObject({ cols: 100, rows: 30 })
    expect(t.logger.query({ event: 'term.restored' })[0]).toMatchObject({ tabs: 3, panes: 5, failed: 0, missing: 0 })
    // 이름과 폴더는 로그에 남기지 않는다
    expect(JSON.stringify(t.logger.query({}))).not.toMatch(/배포|billing/)
    // 새 터미널의 번호는 되살린 이름과 겹치지 않는다
    expect(((await t.run('term.open', {})) as TermInfo).title).toBe('터미널 5')
    // 한 번만 되살린다
    expect(((await t.run('term.tabs', { restore: true })) as TermTabs).sessions).toHaveLength(6)
    expect(await t.run('term.saved', {})).toEqual({ tabs: 4, open: true })
  })

  it('끌 때 claude와 대화하던 칸은 그 대화 ID를 남기고, 다시 켜면 그 칸에서 claude --resume으로 잇는다', async () => {
    const saved: FakeSaved = { data: { v: 1, tabs: [] }, writes: 0 }
    const sid = '0f8e6d4c-1234-4abc-9def-001122334455'
    const running = new Map<string, string>()
    const first = setup({ saved, claudeOf: (id) => running.get(id) })
    await first.run('term.tabs', { restore: true })
    const a = (await first.run('term.open', {})) as TermInfo
    const b = (await first.run('term.open', {})) as TermInfo
    // a에서 claude를 띄웠다(셸의 claude 함수가 표시 파일에 적음). b에는 이상한 값이 적혔다
    running.set(a.id, sid)
    running.set(b.id, 'not-a-session; rm')
    const done = first.term.shutdown({ waitMs: 50, killAfterMs: 10 })
    for (const p of first.ptys) p.end(0)
    await done
    expect(saved.data).toMatchObject({ tabs: [{ title: '터미널 1', claude: sid }, { title: '터미널 2' }] })
    expect(JSON.stringify(saved.data)).not.toContain('not-a-session')

    const second = setup({ saved })
    await second.run('term.tabs', { restore: true })
    expect(second.ptys[0].written).toEqual([`claude --resume ${sid}\r`])
    expect(second.ptys[1].written).toEqual([])
    expect(second.logger.query({ event: 'term.restored' })[0]).toMatchObject({ resumed: 1 })
  })

  it('채널 AI로 연 탭은 채널의 폴더에서 뜨고 채널을 기억한다. 다시 켜도 그 채널을 따른다. 화면에서만 연다', async () => {
    const saved: FakeSaved = { data: { v: 1, tabs: [] }, writes: 0 }
    const asked: string[] = []
    const first = setup({ saved, channelDir: (ws, ch) => (asked.push(`${ws}/${ch}`), process.cwd()) })
    await first.run('term.tabs', { restore: true })
    const a = (await first.run('term.openChannel', { ws: 'w1', channel: 'c1', title: '🤖 개발' })) as TermInfo
    expect(asked).toEqual(['w1/c1'])
    expect(a.title).toBe('🤖 개발')
    expect(first.ptys[0].opts.cwd).toBe(process.cwd())
    expect(first.term.channelOf(a.id)).toEqual({ ws: 'w1', channel: 'c1' })
    expect(await code(first.run('term.openChannel', { ws: 'w1', channel: 'c1' }, 'ai'))).toBeDefined()
    const done = first.term.shutdown({ waitMs: 50, killAfterMs: 10 })
    for (const p of first.ptys) p.end(0)
    await done
    expect(saved.data).toMatchObject({ tabs: [{ title: '🤖 개발', channel: { ws: 'w1', channel: 'c1' } }] })

    const second = setup({ saved })
    await second.run('term.tabs', { restore: true })
    const tabs = (await second.run('term.tabs', {})) as TermTabs
    expect(second.term.channelOf(tabs.sessions[0].id)).toEqual({ ws: 'w1', channel: 'c1' })
  })

  it('되살리기 전에는 남긴 것을 덮어쓰지 않는다. 되살리지 않고 새로 열면 버린다', async () => {
    const saved: FakeSaved = { data: { v: 1, open: true, tabs: [{ title: '배포' }, { title: '로그' }] }, writes: 0 }
    const t = setup({ saved })
    await t.run('term.panel', { open: false })
    expect(saved.data).toEqual({ v: 1, tabs: [{ title: '배포' }, { title: '로그' }] })
    expect(await t.run('term.saved', {})).toEqual({ tabs: 2, open: false })
    await t.run('term.open', {})
    expect(saved.data).toEqual({ v: 1, tabs: [{ title: '터미널 1' }] })
    expect(((await t.run('term.tabs', { restore: true })) as TermTabs).sessions).toHaveLength(1)
  })

  it('끝난 셸의 칸은 남기지 않는다. 탭을 다 닫으면 되살릴 것이 없다', async () => {
    const saved: FakeSaved = { data: { v: 1, tabs: [] }, writes: 0 }
    const t = await worked(saved)
    t.ptys.at(-1)!.end(0)
    t.ptys[0].end(1)
    expect(saved.data).toMatchObject({ tabs: [{ dir: 'col', a: { title: '터미널 2' }, b: { title: '터미널 3' } }] })
    for (const s of (await t.run('term.list', {})) as TermInfo[]) await t.run('term.close', { id: s.id })
    expect(saved.data).toEqual({ v: 1, open: true, tabs: [] })
    const again = setup({ saved })
    expect(await again.run('term.saved', {})).toEqual({ tabs: 0, open: true })
    expect(((await again.run('term.tabs', { restore: true })) as TermTabs).sessions).toEqual([])
  })

  it('없어진 폴더는 기본 폴더로 열고, 뜨지 않는 칸은 빼고 나머지를 되살린다', async () => {
    const saved: FakeSaved = { data: { v: 1, tabs: [{ dir: 'row', ratio: 0.99, a: { title: 'gone', cwd: '/work/gone' }, b: { title: 'bad', cwd: '/work/bad' } }, { title: '' }] }, writes: 0 }
    const t = setup({ saved, exists: (dir) => dir !== '/work/gone', failFor: (o) => o.cwd === '/work/bad' })
    const tabs = (await t.run('term.tabs', { restore: true })) as TermTabs
    expect(tabs.sessions.map((s) => s.title)).toEqual(['gone', '터미널 1'])
    expect(tabs.layout).toMatchObject([{ pane: tabs.sessions[0].id }, { pane: tabs.sessions[1].id }])
    expect(t.ptys[0].opts.cwd).toBe('/home/me')
    expect(t.logger.query({ event: 'term.restored' })[0]).toMatchObject({ tabs: 2, panes: 2, failed: 1, missing: 1 })
    expect(t.logger.query({ event: 'term.failed' })[0]).toMatchObject({ code: 'TERM-0002' })
    // 폴더가 다시 생길 수 있으므로 고른 폴더는 그대로 남긴다
    expect(saved.data).toEqual({ v: 1, tabs: [{ title: 'gone', cwd: '/work/gone' }, { title: '터미널 1' }] })
    // 분할의 비율은 한쪽이 사라지지 않을 만큼으로 맞춘다
    const b = setup({ saved: { data: { v: 1, tabs: [{ dir: 'col', ratio: 0.99, a: { title: 'x' }, b: { title: 'y' } }] }, writes: 0 } })
    expect(((await b.run('term.tabs', { restore: true })) as TermTabs).layout[0]).toMatchObject({ dir: 'col', ratio: 0.85 })
  })

  it('남긴 파일의 모양이 틀리거나 칸이 너무 많으면 되살리지 않는다', async () => {
    for (const [data, reason] of [
      [{ v: 2, tabs: [] }, 'shape'],
      [{ v: 1, tabs: [{ title: 1 }] }, 'shape'],
      [{ v: 1, tabs: [{ dir: 'diag', ratio: 0.5, a: { title: 'a' }, b: { title: 'b' } }] }, 'shape'],
      ['not json', 'shape'],
      [{ v: 1, tabs: Array.from({ length: 17 }, () => ({ title: 't' })) }, 'count'],
      [{ v: 1, tabs: [{ title: 'a' }, { title: 'b' }], groups: [{ title: 'g', tabs: 1 }] }, 'shape'],
    ] as const) {
      const t = setup({ saved: { data, writes: 0 } })
      expect(await t.run('term.saved', {})).toEqual({ tabs: 0, open: false })
      expect(((await t.run('term.tabs', { restore: true })) as TermTabs).sessions).toEqual([])
      expect(t.logger.query({ event: 'term.layout.invalid' })).toMatchObject([{ code: 'TERM-0009', reason }])
      expect(t.ptys).toHaveLength(0)
    }
  })

  it('설정에서 끄면 되살리지 않고 남긴 것을 버린다', async () => {
    const saved: FakeSaved = { data: { v: 1, open: true, tabs: [{ title: '배포' }] }, writes: 0 }
    const t = setup({ saved, restore: () => false })
    expect(await t.run('term.saved', {})).toEqual({ tabs: 0, open: true })
    expect(((await t.run('term.tabs', { restore: true })) as TermTabs).sessions).toEqual([])
    expect(saved.data).toEqual({ v: 1, open: true, tabs: [] })
  })

  it('남기지 못해도 터미널은 그대로 쓴다', async () => {
    const saved: FakeSaved = { data: { v: 1, tabs: [] }, writes: 0, failWrite: true }
    const t = setup({ saved })
    expect(((await t.run('term.open', {})) as TermInfo).title).toBe('터미널 1')
    expect(t.logger.query({ event: 'term.layout.unsaved' })[0]).toMatchObject({ code: 'STORE-0003' })
  })

  it('남긴 것을 읽고 패널을 알리는 명령은 화면에서만 부른다', async () => {
    const t = setup({ saved: { data: { v: 1, tabs: [] }, writes: 0 } })
    expect(await code(t.run('term.saved', {}, 'ai'))).toBe('CORE-0011')
    expect(await code(t.run('term.panel', { open: true }, 'ai'))).toBe('CORE-0011')
    expect(await code(t.run('term.tabs', { restore: true }, 'ai'))).toBe('CORE-0011')
    await t.run('term.panel', { open: true })
    expect(t.logger.query({ event: 'command.finished' }).some((l) => String(l['command']).startsWith('term.'))).toBe(false)
  })
})
