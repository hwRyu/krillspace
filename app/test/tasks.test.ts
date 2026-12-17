// 할 일 모듈: 내 할 일(이 기기)과 할 일 출처(plugin.json에 tasks를 밝힌 플러그인)를 모으기, 만들기·고치기·지우기, AI에게 여는 범위
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { TaskItem, TaskSource, TasksView } from '../src/shared/api'
import type { AppError } from '../src/shared/codes'
import type { PluginInfo } from '../src/shared/plugins'
import { registerTasks, MAX_LOCAL, type LocalTasksFile, type TasksFile } from '../src/main/tasks/module'
import { CommandRegistry, type CommandContext } from '../src/main/core/commands'
import { JsonFile } from '../src/main/core/store'
import { manifestSchema } from '../src/main/plugins/manifest'
import { makeStore } from './helpers'

const plugin = (id: string, o: Partial<PluginInfo> & { trusted?: boolean } = {}): PluginInfo => ({
  id,
  name: `이름-${id}`,
  version: '1.0.0',
  places: {},
  oauth: [],
  description: '',
  author: '',
  permissions: [],
  workspaces: [],
  blockedWorkspaces: [],
  enabled: true,
  active: true,
  signature: 'builtin',
  commands: [{ name: 'tasks', command: `plugin.${id}.tasks`, title: '할 일', readOnly: o.trusted ?? true }],
  tasks: { list: `plugin.${id}.tasks`, create: `plugin.${id}.add`, update: `plugin.${id}.set` },
  ...o,
})

const ui: CommandContext = { opId: 'op-1', source: 'ui' }
const SECRET = '비밀-할일-5521'

async function setup(plugins: PluginInfo[], answers: Record<string, (args: unknown) => unknown> = {}, opts: { state?: string } = {}) {
  const s = await makeStore(opts.state ? { state: opts.state } : {})
  const commands = new CommandRegistry(s.logger)
  const calls: { id: string; args: unknown; source: string }[] = []
  for (const p of plugins) {
    if (!p.tasks) continue
    for (const [key, id, readOnly] of [
      ['list', p.tasks.list, true],
      ['create', p.tasks.create, false],
      ['update', p.tasks.update, false],
    ] as const) {
      if (!id) continue
      commands.register({
        id,
        origin: `plugin:${p.id}`,
        title: key,
        module: 'plugin',
        readOnly,
        args: z.unknown(),
        run: async (args, ctx) => {
          calls.push({ id, args, source: ctx.source })
          return answers[`${p.id}:${key}`]?.(args) ?? (key === 'list' ? { tasks: [] } : { task: { id: 'n1', title: (args as { title?: string }).title ?? 'x', done: (args as { done?: boolean }).done ?? false } })
        },
      })
    }
  }
  const file = new JsonFile<TasksFile>(join(s.state, 'tasks.json'), () => ({ v: 1, sources: {} }), s.logger.module('tasks'))
  const localFile = new JsonFile<LocalTasksFile>(join(s.state, 'tasks-local.json'), () => ({ v: 1, tasks: [] }), s.logger.module('tasks'))
  let changed = 0
  registerTasks(commands, { plugins: () => plugins, file, local: localFile, log: s.logger.module('tasks'), changed: () => changed++ })
  const run = <T,>(id: string, args: unknown, ctx: CommandContext = ui) => commands.execute(id, args, ctx) as Promise<T>
  const code = async (p: Promise<unknown>) => {
    try {
      await p
    } catch (e) {
      return (e as AppError).code
    }
    return 'ok'
  }
  const logs = () =>
    readdirSync(join(s.state, 'logs'))
      .map((f) => readFileSync(join(s.state, 'logs', f), 'utf8'))
      .join('')
  return { commands, run, code, calls, file, localFile, state: s.state, changed: () => changed, logs }
}

describe('할 일 모듈', () => {
  it('출처는 내 할 일이 먼저, 그다음 tasks를 밝힌 플러그인', async () => {
    const t = await setup([plugin('gtasks'), plugin('notes', { tasks: undefined }), plugin('todo', { active: false, tasks: { list: 'plugin.todo.tasks' } })])
    const s = await t.run<TaskSource[]>('tasks.sources', {})
    expect(s.map((x) => [x.id, x.active, x.canCreate, x.canUpdate, x.local ?? false])).toEqual([
      ['local', true, true, true, true],
      ['gtasks', true, true, true, false],
      ['todo', false, false, false, false],
    ])
  })

  it('내 할 일: 만들고, 끝내고, 기한을 바꾸고 지운다. 다시 켜도 남는다. 로그에 제목은 없다', async () => {
    const t = await setup([])
    const made = await t.run<{ task: TaskItem }>('tasks.create', { title: SECRET, due: '2026-12-20', link: 'krillspace://msg/ws/ch/m1' })
    expect(made.task).toMatchObject({ source: 'local', title: SECRET, done: false, due: '2026-12-20', link: 'krillspace://msg/ws/ch/m1' })
    await t.run('tasks.create', { title: '기한 없음' })
    await t.run('tasks.create', { title: '먼저', due: '2026-12-14' })
    let v = await t.run<TasksView>('tasks.list', {})
    expect(v.tasks.map((x) => x.title)).toEqual(['먼저', SECRET, '기한 없음'])
    await t.run('tasks.update', { source: 'local', id: made.task.id, done: true })
    v = await t.run<TasksView>('tasks.list', {})
    expect(v.tasks.map((x) => x.title)).toEqual(['먼저', '기한 없음'])
    v = await t.run<TasksView>('tasks.list', { done: true })
    expect(v.tasks.map((x) => `${x.title}:${x.done}`)).toEqual(['먼저:false', '기한 없음:false', `${SECRET}:true`])
    expect(t.localFile.read()!.tasks.find((x) => x.id === made.task.id)?.completed).toBeTruthy()
    // 되돌리면 끝낸 때가 지워진다. 기한을 지운다
    await t.run('tasks.update', { source: 'local', id: made.task.id, done: false, due: null })
    const saved = t.localFile.read()!.tasks.find((x) => x.id === made.task.id)!
    expect(saved.completed).toBeUndefined()
    expect(saved.due).toBeUndefined()
    const again = await setup([], {}, { state: t.state })
    expect((await again.run<TasksView>('tasks.list', {})).tasks).toHaveLength(3)
    await t.run('tasks.delete', { source: 'local', id: made.task.id })
    expect(t.localFile.read()!.tasks).toHaveLength(2)
    expect(await t.code(t.run('tasks.delete', { source: 'local', id: made.task.id }))).toBe('TASK-0005')
    expect(t.changed()).toBeGreaterThan(0)
    expect(t.logs()).toContain('tasks.created')
    expect(t.logs()).not.toContain(SECRET)
    // 링크는 앱 링크와 https만
    expect(await t.code(t.run('tasks.create', { title: 'x', link: 'file:///etc/passwd' }))).toBe('CORE-0002')
  })

  it('플러그인 할 일: 모으고, 만들고 끝낸다. 틀린 것은 빼고, 플러그인 할 일은 지우지 않는다', async () => {
    const t = await setup([plugin('gtasks')], {
      'gtasks:list': (a) => ({ tasks: [{ id: 'g1', title: '구글 할 일', done: false, due: '2026-12-15T00:00:00.000Z', list: '업무' }, { id: 'g2', title: '끝냄', done: true }, { title: 'id 없음' }].filter((x) => (a as { done: boolean }).done || !x.done) }),
    })
    const v = await t.run<TasksView>('tasks.list', {})
    expect(v.tasks).toEqual([{ source: 'gtasks', id: 'g1', title: '구글 할 일', done: false, due: '2026-12-15', list: '업무' }])
    expect(v.sources.find((s) => s.id === 'gtasks')).toMatchObject({ ok: true, count: 1 })
    expect(t.logs()).toContain('tasks.source.failed')
    const all = await t.run<TasksView>('tasks.list', { done: true })
    expect(all.tasks.map((x) => x.id)).toEqual(['g1', 'g2'])
    const made = await t.run<{ task: TaskItem }>('tasks.create', { source: 'gtasks', title: '새 일', due: '2026-12-16' })
    expect(made.task).toMatchObject({ source: 'gtasks', id: 'n1', title: '새 일' })
    expect(t.calls.at(-1)).toMatchObject({ id: 'plugin.gtasks.add', args: { title: '새 일', due: '2026-12-16' }, source: 'internal' })
    await t.run('tasks.update', { source: 'gtasks', id: 'g1', done: true })
    expect(t.calls.at(-1)).toMatchObject({ id: 'plugin.gtasks.set', args: { id: 'g1', done: true } })
    expect(await t.code(t.run('tasks.delete', { source: 'gtasks', id: 'g1' }))).toBe('TASK-0004')
    expect(await t.code(t.run('tasks.create', { source: 'nope', title: 'x' }))).toBe('TASK-0002')
  })

  it('출처가 틀린 답을 주면 그 출처만 실패로 알리고, 숨긴 출처는 읽지 않는다. AI는 믿지 않는 출처를 읽지 못한다', async () => {
    const t = await setup([plugin('bad'), plugin('risky', { trusted: false })], { 'bad:list': () => ({ nope: 1 }), 'risky:list': () => ({ tasks: [{ id: 'r1', title: 'r' }] }) })
    const v = await t.run<TasksView>('tasks.list', {})
    expect(v.sources.find((s) => s.id === 'bad')).toMatchObject({ ok: false, code: 'TASK-0001' })
    expect(v.tasks.map((x) => x.id)).toEqual(['r1'])
    const ai = await t.run<TasksView>('tasks.list', {}, { opId: 'op-2', source: 'ai' })
    expect(ai.sources.find((s) => s.id === 'risky')).toMatchObject({ ok: false, code: 'TASK-0003' })
    expect(ai.tasks).toEqual([])
    await t.run('tasks.setSource', { id: 'bad', shown: false })
    expect(t.file.read()!.sources.bad).toEqual({ hidden: true })
    const before = t.calls.length
    await t.run('tasks.list', {})
    expect(t.calls.slice(before).map((c) => c.id)).toEqual(['plugin.risky.tasks'])
    await t.run('tasks.setSource', { id: 'bad', shown: true })
    expect(t.file.read()!.sources.bad).toBeUndefined()
  })

  it('파일의 틀린 할 일은 버리고, 한도(TASK-0006)를 넘겨 만들지 않는다', async () => {
    const t = await setup([])
    const stamp = new Date().toISOString()
    const many = Array.from({ length: MAX_LOCAL }, (_, i) => ({ id: i.toString(16).padStart(32, '0'), title: `t${i}`, done: true, created: stamp, updated: stamp }))
    writeFileSync(join(t.state, 'tasks-local.json'), JSON.stringify({ v: 1, tasks: [...many, { id: 'bad', title: 1 }] }))
    const full = await setup([], {}, { state: t.state })
    expect(await full.code(full.run('tasks.create', { title: 'x' }))).toBe('TASK-0006')
  })

  it('plugin.json의 tasks: list는 읽기 명령, create·update는 쓰기 명령이어야 한다', () => {
    const base = { id: 'gtasks', name: 'G', version: '1.0.0', main: 'main.js', commands: [{ name: 'list', title: 'L', readOnly: true, help: 'h', inputSchema: { type: 'object' } }, { name: 'add', title: 'A', readOnly: false, help: 'h', inputSchema: { type: 'object' } }] }
    expect(manifestSchema.safeParse({ ...base, tasks: { list: 'list', create: 'add' } }).success).toBe(true)
    expect(manifestSchema.safeParse({ ...base, tasks: { list: 'add' } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, tasks: { list: 'list', update: 'list' } }).success).toBe(false)
  })
})
