// 플러그인이 업무의 작업 폴더를 읽는다(spec 11, work.read): 그 플러그인을 쓰는 업무의 작업 폴더 안만, 읽기만, AI에게는 열지 않는다
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CommandRegistry, type CommandContext } from '../src/main/core/commands'
import { registerWorkFiles } from '../src/main/ai/workfiles'
import { permissionFor, permits } from '../src/main/plugins/manifest'
import { PERMISSIONS } from '../src/shared/plugins'
import { makeLogger, tmp } from './helpers'

function setup() {
  const work = tmp()
  const other = tmp()
  mkdirSync(join(work, 'tasks', 'SR01'), { recursive: true })
  mkdirSync(join(work, 'tasks', 'SR02'), { recursive: true })
  mkdirSync(join(work, '.git'))
  writeFileSync(join(work, 'tasks', 'SR01', 'sr.md'), '---\nstatus: 진행\n---\n# SR01\n')
  writeFileSync(join(work, 'tasks', 'SR01', 'diagnosis.md'), 'x'.repeat(5000))
  writeFileSync(join(work, 'tasks', 'bin.dat'), Buffer.from([1, 0, 2, 3]))
  writeFileSync(join(other, 'secret.md'), '밖')
  symlinkSync(other, join(work, 'outside'))
  const logger = makeLogger()
  const commands = new CommandRegistry(logger)
  // p1: 작업 폴더가 있고 progress 플러그인을 씀, p2: 쓰지 않음, default: 작업 폴더 없음
  registerWorkFiles(
    {
      dirOf: (p) => (p === 'p1' || p === 'p2' ? work : undefined),
      exists: (p) => ['p1', 'p2', 'default'].includes(p),
      uses: (p, plugin) => plugin === 'progress' && (p === 'p1' || p === 'default'),
      termProject: () => 'p1',
      log: logger.module('ai'),
    },
    commands,
  )
  const granted = ['work.read']
  const plugin = (project?: string): CommandContext => ({ opId: 'op', source: 'plugin', plugin: 'progress', permit: (def) => permits(granted, def), ...(project ? { project } : {}) })
  const run = <T>(id: string, args: unknown, ctx: CommandContext) => commands.execute(id, args, ctx) as Promise<T>
  return { work, commands, run, plugin }
}

describe('작업 폴더 읽기(work.list·work.read)', () => {
  it('업무 자리의 화면은 그 업무의 작업 폴더를 읽는다: 목록(숨김 빼고), 글, 앞부분만 읽기', async () => {
    const { run, plugin } = setup()
    const top = await run<{ project: string; entries: { name: string; kind: string }[] }>('work.list', {}, plugin('p1'))
    expect(top.project).toBe('p1')
    expect(top.entries.map((e) => [e.name, e.kind])).toEqual([
      ['outside', 'folder'],
      ['tasks', 'folder'],
    ])
    const tasks = await run<{ entries: { name: string }[] }>('work.list', { path: 'tasks' }, plugin('p1'))
    expect(tasks.entries.map((e) => e.name)).toEqual(['bin.dat', 'SR01', 'SR02'])
    const sr = await run<{ text: string; truncated: boolean; path: string }>('work.read', { path: 'tasks/SR01/sr.md' }, plugin('p1'))
    expect(sr).toMatchObject({ path: 'tasks/SR01/sr.md', text: '---\nstatus: 진행\n---\n# SR01\n', truncated: false })
    const head = await run<{ text: string; truncated: boolean; size: number }>('work.read', { path: 'tasks\\SR01\\diagnosis.md', maxBytes: 100 }, plugin('p1'))
    expect([head.text.length, head.truncated, head.size]).toEqual([100, true, 5000])
  })

  it('앱이 아는 업무가 인자보다 앞선다. 모를 때(main 스크립트)만 인자 project를 쓰고, 그 업무가 플러그인을 써야 한다', async () => {
    const { run, plugin } = setup()
    // 업무 자리에서 부르면 인자의 다른 업무는 무시한다
    expect((await run<{ project: string }>('work.list', { project: 'p2' }, plugin('p1'))).project).toBe('p1')
    // main 스크립트: meta.project를 인자로
    expect((await run<{ project: string }>('work.list', { project: 'p1' }, plugin())).project).toBe('p1')
    // 이 플러그인을 쓰지 않는 업무
    await expect(run('work.list', { project: 'p2' }, plugin())).rejects.toMatchObject({ code: 'PLUGIN-0052', context: { reason: 'unused' } })
    // 작업 폴더를 정하지 않은 업무(기본 업무는 노트 폴더에서 돈다: 노트는 notes.read로)
    await expect(run('work.list', {}, plugin())).rejects.toMatchObject({ code: 'PLUGIN-0052', context: { reason: 'folder' } })
    await expect(run('work.list', { project: 'nope' }, plugin())).rejects.toMatchObject({ code: 'PLUGIN-0052', context: { reason: 'project' } })
    // AI가 부른 플러그인 명령이면 그 AI의 업무
    expect((await run<{ project: string }>('work.list', { project: 'p2' }, { ...plugin(), term: 't1' })).project).toBe('p1')
  })

  it('작업 폴더 밖(.., 절대 경로, 밖을 가리키는 링크)과 글이 아닌 파일은 막는다', async () => {
    const { run, plugin, work } = setup()
    for (const path of ['../x.md', 'tasks/../../x.md', join(work, 'tasks', 'SR01', 'sr.md'), 'C:\\x.md', 'outside/secret.md']) {
      await expect(run('work.read', { path }, plugin('p1'))).rejects.toMatchObject({ code: 'PLUGIN-0052', context: { reason: 'path' } })
    }
    await expect(run('work.list', { path: 'outside' }, plugin('p1'))).rejects.toMatchObject({ code: 'PLUGIN-0052', context: { reason: 'path' } })
    await expect(run('work.read', { path: 'tasks/bin.dat' }, plugin('p1'))).rejects.toMatchObject({ code: 'PLUGIN-0052', context: { reason: 'binary' } })
    await expect(run('work.read', { path: 'tasks/none.md' }, plugin('p1'))).rejects.toMatchObject({ code: 'PLUGIN-0052', context: { reason: 'missing' } })
    await expect(run('work.read', { path: 'tasks' }, plugin('p1'))).rejects.toMatchObject({ code: 'PLUGIN-0052', context: { reason: 'notFile' } })
    await expect(run('work.list', { path: 'tasks/SR01/sr.md' }, plugin('p1'))).rejects.toMatchObject({ code: 'PLUGIN-0052', context: { reason: 'notFolder' } })
  })

  it('work.read 권한이 있어야 하고, AI에게는 열지 않는다(도구 목록에도 없음)', async () => {
    const { run, commands } = setup()
    expect(permissionFor({ id: 'work.read', module: 'work', readOnly: true })).toBe('work.read')
    expect(PERMISSIONS['work.read']).toBeTruthy()
    await expect(run('work.list', {}, { opId: 'op', source: 'plugin', plugin: 'progress', project: 'p1', permit: (def) => permits([], def) })).rejects.toMatchObject({ code: 'PLUGIN-0006' })
    await expect(run('work.list', {}, { opId: 'op', source: 'ai', term: 't1' })).rejects.toMatchObject({ code: 'CORE-0011' })
    expect(commands.aiTools().some((c) => c.id.startsWith('work.'))).toBe(false)
  })
})
