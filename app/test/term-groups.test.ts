// 터미널 묶음: 탭들을 작업별로 묶는다
import { describe, expect, it } from 'vitest'
import type { TermInfo, TermTabs } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { setup, type FakeSaved } from './term-helpers'

const code = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    if (e instanceof AppError) return e.code
    throw e
  }
  return undefined
}

function made(saved?: FakeSaved) {
  const t = setup({ saved })
  const open = async (args: Record<string, unknown> = {}) => (await t.run('term.open', args)) as TermInfo
  const group = async (pick?: string) => {
    t.picks.folder = pick
    return (await t.run('term.groupNew', { pick: pick !== undefined })) as TermInfo
  }
  const tabs = async () => (await t.run('term.tabs', {})) as TermTabs
  /** 묶음별 탭 이름 */
  const shape = async () => {
    const now = await tabs()
    return now.groups.map((g) => [g.title, ...now.sessions.filter((s) => s.group === g.id).map((s) => s.title)])
  }
  return { ...t, open, group, tabs, shape }
}

describe('터미널 묶음', () => {
  it('처음 여는 터미널은 묶음 하나에 들어가고, 새 묶음을 만들면 그 묶음에 탭을 더한다', async () => {
    const t = made()
    expect((await t.tabs()).groups).toEqual([])
    const a = await t.open()
    const b = await t.open()
    expect(b.group).toBe(a.group)
    const c = await t.group()
    expect(c.group).not.toBe(a.group)
    // 묶음을 가리켜 연다. 가리키지 않으면 마지막 묶음이다
    const d = await t.open({ group: a.group })
    const e = await t.open()
    expect([d.group, e.group]).toEqual([a.group, c.group])
    expect(await t.shape()).toEqual([
      ['묶음 1', '터미널 1', '터미널 2', '터미널 4'],
      ['묶음 2', '터미널 3', '터미널 5'],
    ])
    expect((await t.tabs()).groups).toEqual([
      { id: a.group, title: '묶음 1', folder: false },
      { id: c.group, title: '묶음 2', folder: false },
    ])
    // 칸을 나누면 같은 묶음이다
    const split = (await t.run('term.split', { id: c.id, dir: 'row' })) as { id: string } & TermTabs
    expect(split.sessions.find((s) => s.id === split.id)!.group).toBe(c.group)
    expect(t.logger.query({ event: 'term.group.opened' })).toHaveLength(2)
    expect(await code(t.run('term.open', { group: 'g00000000dead' }))).toBe('TERM-0010')
    expect(await code(t.run('term.open', { group: '../x' }))).toBe('CORE-0002')
  })

  it('폴더를 골라 만든 묶음은 이름이 폴더 이름이고, 그 묶음의 터미널은 그 폴더에서 뜬다', async () => {
    const t = made()
    await t.open()
    // 고르기를 그만두면 만들지 않는다
    t.picks.folder = undefined
    expect(await t.run('term.groupNew', { pick: true })).toBeNull()
    const g = await t.group('/work/billing-api')
    expect(g.title).toBe('터미널 2')
    await t.open({ group: g.group })
    await t.run('term.split', { id: g.id, dir: 'col' })
    expect(t.ptys.map((p) => p.opts.cwd)).toEqual(['/vault/notes', '/work/billing-api', '/work/billing-api', '/work/billing-api'])
    expect((await t.tabs()).groups[1]).toEqual({ id: g.group, title: 'billing-api', folder: true })
    // 그 묶음에서도 다른 폴더를 골라 탭을 열 수 있다
    t.picks.folder = '/work/docs'
    const other = (await t.run('term.openIn', { group: g.group })) as TermInfo
    expect([other.group, other.title, t.ptys.at(-1)!.opts.cwd]).toEqual([g.group, 'docs', '/work/docs'])
    // 폴더와 이름은 로그와 명령의 결과에 없다
    expect(JSON.stringify(t.logger.query({}))).not.toMatch(/billing|docs/)
    expect(JSON.stringify(await t.tabs())).not.toContain('/work')
  })

  it('탭의 순서는 묶음 안에서 바꾸고, 탭을 다른 묶음으로 옮긴다. 탭이 없는 묶음은 없어진다', async () => {
    const t = made()
    const a = await t.open()
    const b = await t.open()
    const c = await t.group()
    await t.run('term.split', { id: c.id, dir: 'row' })
    const d = await t.open({ group: c.group })
    // 둘째 묶음 안에서 맨 앞으로
    await t.run('term.move', { id: d.id, to: 0 })
    expect(await t.shape()).toEqual([
      ['묶음 1', '터미널 1', '터미널 2'],
      ['묶음 2', '터미널 5', '터미널 3', '터미널 4'],
    ])
    // 나눈 탭을 옮기면 칸들이 함께 간다
    const moved = (await t.run('term.regroup', { id: c.id, group: a.group })) as TermTabs
    expect(moved.sessions.filter((s) => s.group === a.group).map((s) => s.title)).toEqual(['터미널 1', '터미널 2', '터미널 3', '터미널 4'])
    expect(moved.layout).toHaveLength(4)
    // 같은 묶음으로 옮기면 그대로다
    await t.run('term.regroup', { id: b.id, group: a.group })
    expect(t.logger.query({ event: 'term.regrouped' })).toHaveLength(1)
    // 마지막 탭을 옮기면 묶음이 없어진다
    await t.run('term.regroup', { id: d.id, group: a.group })
    expect((await t.tabs()).groups.map((g) => g.title)).toEqual(['묶음 1'])
    expect(await code(t.run('term.regroup', { id: d.id, group: c.group }))).toBe('TERM-0010')
    expect(await code(t.run('term.regroup', { id: 't00000000dead', group: a.group }))).toBe('TERM-0004')
    // 마지막 탭을 닫아도 없어진다
    const e = await t.group()
    await t.run('term.close', { id: e.id })
    expect((await t.tabs()).groups).toHaveLength(1)
  })

  it('묶음의 이름을 바꾸고, 묶음을 닫으면 그 묶음의 터미널이 모두 닫힌다', async () => {
    const t = made()
    const a = await t.open()
    const b = await t.group()
    await t.open({ group: b.group })
    const renamed = (await t.run('term.groupRename', { group: b.group, title: '  결제\n서버  ' })) as TermTabs
    expect(renamed.groups[1].title).toBe('결제 서버')
    expect(t.logger.query({ event: 'term.group.renamed' })[0]).toMatchObject({ group: b.group, chars: 5 })
    expect(JSON.stringify(t.logger.query({}))).not.toContain('결제')
    const closed = (await t.run('term.groupClose', { group: b.group })) as TermTabs
    expect(closed.sessions.map((s) => s.id)).toEqual([a.id])
    expect(closed.groups).toHaveLength(1)
    expect(t.ptys.map((p) => p.killed)).toEqual([false, true, true])
    expect(t.ended).toHaveLength(2)
    expect(t.logger.query({ event: 'term.group.closed' })[0]).toMatchObject({ group: b.group, closed: 2, count: 1 })
    expect(await code(t.run('term.groupClose', { group: b.group }))).toBe('TERM-0010')
    expect(await code(t.run('term.groupRename', { group: b.group, title: 'x' }))).toBe('TERM-0010')
    // 새 묶음의 번호는 이어진다
    expect((await t.tabs()).groups.map((g) => g.title).concat(((await t.group()), (await t.tabs()).groups.at(-1)!.title))).toEqual(['묶음 1', '묶음 3'])
  })

  it('묶음의 이름, 폴더, 탭을 남기고 다시 켜면 되살린다', async () => {
    const saved: FakeSaved = { data: { v: 1, tabs: [] }, writes: 0 }
    const first = made(saved)
    const a = await first.open()
    await first.run('term.rename', { id: a.id, title: '노트' })
    const g = await first.group('/work/billing-api')
    await first.run('term.split', { id: g.id, dir: 'row' })
    await first.open({ group: g.group })
    const c = await first.group()
    await first.run('term.groupRename', { group: c.group, title: '배포' })
    expect(saved.data).toEqual({
      v: 1,
      tabs: [{ title: '노트' }, { dir: 'row', ratio: 0.5, a: { title: '터미널 2' }, b: { title: '터미널 3' } }, { title: '터미널 4' }, { title: '터미널 5' }],
      groups: [
        { title: '묶음 1', tabs: 1 },
        { title: 'billing-api', cwd: '/work/billing-api', tabs: 2 },
        { title: '배포', tabs: 1 },
      ],
    })

    const t = made(saved)
    expect(await t.run('term.saved', {})).toEqual({ tabs: 4, open: false })
    const tabs = (await t.run('term.tabs', { restore: true })) as TermTabs
    expect(tabs.groups.map((x) => [x.title, x.folder])).toEqual([
      ['묶음 1', false],
      ['billing-api', true],
      ['배포', false],
    ])
    expect(await t.shape()).toEqual([
      ['묶음 1', '노트'],
      ['billing-api', '터미널 2', '터미널 3', '터미널 4'],
      ['배포', '터미널 5'],
    ])
    expect(t.ptys.map((p) => p.opts.cwd)).toEqual(['/vault/notes', '/work/billing-api', '/work/billing-api', '/work/billing-api', '/vault/notes'])
    expect(t.logger.query({ event: 'term.restored' })[0]).toMatchObject({ tabs: 4, groups: 3, panes: 5 })
    // 되살린 폴더 묶음에 여는 터미널도 그 폴더에서 뜨고, 새 묶음의 번호는 겹치지 않는다
    await t.open({ group: tabs.groups[1].id })
    expect(t.ptys.at(-1)!.opts.cwd).toBe('/work/billing-api')
    await t.group()
    expect((await t.tabs()).groups.at(-1)!.title).toBe('묶음 2')
    expect(JSON.stringify(t.logger.query({}))).not.toMatch(/billing|배포|노트/)
  })

  it('묶음을 다루는 명령은 화면에서만 부른다', async () => {
    const t = made()
    const a = await t.open()
    for (const [id, args] of [
      ['term.groupNew', {}],
      ['term.groupRename', { group: a.group, title: 'x' }],
      ['term.groupClose', { group: a.group }],
      ['term.regroup', { id: a.id, group: a.group }],
    ] as const)
      expect(await code(t.run(id, args, 'ai'))).toBe('CORE-0011')
    // AI가 보는 목록에는 묶음의 ID만 있다
    expect(((await t.run('term.list', {}, 'ai')) as TermInfo[])[0].group).toBe(a.group)
  })
})
