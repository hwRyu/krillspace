// 설명서 4판: 업무·대화마다 쓰는 플러그인, 새 자리(업무별 설정, 대화 위 위젯, 입력 칸 확장), 다른 플러그인의 도구(tools:<ID>)
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { CommandRegistry, type CommandContext } from '../src/main/core/commands'
import { JsonFile } from '../src/main/core/store'
import { AgentThreads, type ThreadsFile } from '../src/main/agent/threads'
import { manifestSchema, placesOf } from '../src/main/plugins/manifest'
import { isWorkPlugin, PLUGIN_SPEC, projectPlugins, threadPlugins, toolsAndSends, TOOLS_PERMISSION } from '../src/shared/plugins'
import { makeLogger, tmp } from './helpers'

describe('업무가 쓰는 플러그인', () => {
  const all = ['a', 'b', 'c']
  it('아무도 고르지 않았으면 쓰는 것이 없다(켜거나 설치해도 업무에 저절로 붙지 않는다)', () => {
    expect(projectPlugins(all, undefined, undefined, true)).toEqual([])
    expect(projectPlugins(all, undefined, undefined, false)).toEqual([])
  })
  it('기본 업무가 고른 것은 모든 업무에 쓰이고, 다른 업무는 그 위에 더한다', () => {
    expect(projectPlugins(all, ['a'], undefined, true)).toEqual(['a'])
    expect(projectPlugins(all, ['a'], undefined, false)).toEqual(['a'])
    expect(projectPlugins(all, ['a'], ['c', 'a'], false)).toEqual(['a', 'c'])
    // 기본 업무가 고르지 않았는데 이 업무가 골랐으면 고른 것만
    expect(projectPlugins(all, undefined, ['b'], false)).toEqual(['b'])
    // 꺼지거나 지운 플러그인은 빠진다
    expect(projectPlugins(['a'], ['a', 'z'], ['y'], false)).toEqual(['a'])
  })
  it('대화는 업무의 것에서 더하고 뺀다(켜진 것만 더한다)', () => {
    expect(threadPlugins(['a', 'b'], all, undefined)).toEqual(['a', 'b'])
    expect(threadPlugins(['a', 'b'], all, { add: ['c', 'z'], remove: ['a'] })).toEqual(['b', 'c'])
  })
})

describe('설명서 4판의 자리', () => {
  const base = { spec: 4, id: 'board', name: '보드', version: '1.0.0' }
  it('업무별 설정·대화 위 위젯·입력 칸 확장만 있어도 된다', () => {
    expect(PLUGIN_SPEC).toBeGreaterThanOrEqual(4)
    const m = manifestSchema.parse({
      ...base,
      projectSettings: { entry: 'a.html' },
      threadWidget: { title: '현황', entry: 'w.html' },
      composer: { title: '넣기', entry: 'c.html', icon: 'list', in: ['chat', 'note', 'chat'] },
    })
    expect(placesOf(m)).toEqual({
      projectSettings: { title: '보드', entry: 'a.html' },
      threadWidget: { title: '현황', entry: 'w.html', height: 140 },
      composer: { title: '넣기', entry: 'c.html', icon: 'list', in: ['chat', 'note'] },
    })
  })
  it('위젯 높이와 입력 칸의 자리는 정한 것만', () => {
    expect(manifestSchema.safeParse({ ...base, threadWidget: { title: 'x', entry: 'w.html', height: 20 } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, composer: { title: 'x', entry: 'c.html', in: [] } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, composer: { title: 'x', entry: 'c.html', in: ['mail'] } }).success).toBe(false)
  })
  it('업무에서 고르는 플러그인: 작업 탭에 놓이거나 AI 도구가 있는 것', () => {
    expect(isWorkPlugin({ places: { settings: { title: 'x', entry: 'a.html' } }, commands: [] })).toBe(false)
    expect(isWorkPlugin({ places: { composer: { title: 'x', entry: 'a.html', in: ['chat'] } }, commands: [] })).toBe(false)
    expect(isWorkPlugin({ places: { composer: { title: 'x', entry: 'a.html', in: ['work'] } }, commands: [] })).toBe(true)
    // 명령(AI 도구)만 있어도 업무에서 고른다(구글 캘린더처럼 설정 화면과 도구만 있는 것)
    expect(isWorkPlugin({ places: {}, commands: [{}] })).toBe(true)
    expect(isWorkPlugin({ places: { settings: { title: 'x', entry: 'a.html' } }, commands: [{}] })).toBe(true)
    expect(isWorkPlugin({ places: { threadWidget: { title: 'x', entry: 'a.html', height: 100 } }, commands: [{}] })).toBe(true)
  })
  it('다른 플러그인의 도구 권한: tools:<ID>. 바깥 요청과 함께면 경고', () => {
    expect(TOOLS_PERMISSION.test('tools:db')).toBe(true)
    expect(TOOLS_PERMISSION.test('tools:DB')).toBe(false)
    expect(manifestSchema.safeParse({ ...base, settings: { entry: 'a.html' }, permissions: ['tools:db'] }).success).toBe(true)
    expect(toolsAndSends(['tools:db'])).toBe(false)
    expect(toolsAndSends(['tools:db', 'net:https://a.example'])).toBe(true)
  })
})

describe('대화마다의 플러그인', () => {
  const make = (file = join(tmp(), 'agent-threads.json')) => {
    const log = makeLogger().module('agent')
    const secrets = { available: () => true, encrypt: (t: string) => Buffer.from(t).toString('base64'), decrypt: (b: string) => Buffer.from(b, 'base64').toString() }
    return { file, threads: new AgentThreads({ file: new JsonFile<ThreadsFile>(file, () => ({ v: 1 }), log), secrets, log }) }
  }
  it('새 대화에서 미리 고른 것은 첫 말을 보내면 그 대화의 것이 된다. 빈 것은 지운다', () => {
    const { threads, file } = make()
    threads.setPlugins('default', 'new', { add: ['a', 'a'], remove: [], widgets: ['a'] })
    expect(threads.pluginsOf('default')).toEqual({ add: ['a'], widgets: ['a'] })
    const { thread } = threads.begin('default', '', '안녕')
    expect(threads.pluginsOf('default')).toBeUndefined()
    expect(threads.pluginsOf('default', thread)).toEqual({ add: ['a'], widgets: ['a'] })
    expect(threads.get('default')?.plugins).toEqual({ add: ['a'], widgets: ['a'] })
    // 빠른 질의 창의 새 대화는 앱 창의 것을 가져가지 않는다
    threads.setPlugins('default', 'new', { remove: ['b'] })
    const other = threads.begin('default', '', '다른 창', 'new')
    expect(threads.pluginsOf('default', other.thread)).toBeUndefined()
    threads.setPlugins('default', thread, { add: [], remove: [], widgets: [] })
    expect(threads.pluginsOf('default', thread)).toBeUndefined()
    threads.flush?.()
    void file
  })
  it('대화에서 뺀 MCP 서버(mcpOff)도 대화마다 기억한다', () => {
    const { threads } = make()
    threads.setPlugins('default', 'new', { mcpOff: ['c0000abcd', 'github', 'github'] })
    const { thread } = threads.begin('default', '', '서버 빼고')
    expect(threads.pluginsOf('default', thread)).toEqual({ mcpOff: ['c0000abcd', 'github'] })
    threads.setPlugins('default', thread, { mcpOff: [] })
    expect(threads.pluginsOf('default', thread)).toBeUndefined()
  })
})

describe('플러그인이 다른 플러그인의 도구를 부름', () => {
  const ctx = (c: Partial<CommandContext>): CommandContext => ({ opId: 'op', source: 'plugin', plugin: 'board', permit: () => true, ...c })
  it('쓰기 도구는 매번 묻는다. 자기 코드의 명령과 앱의 쓰기 명령은 묻지 않는다', async () => {
    const commands = new CommandRegistry(makeLogger())
    commands.register({ id: 'plugin.other.make', title: 'Make', module: 'plugin', origin: 'plugin:other', readOnly: false, args: z.object({}), run: () => 'made' })
    commands.register({ id: 'plugin.board.save', title: 'Save', module: 'plugin', origin: 'plugin:board', readOnly: false, args: z.object({}), run: () => 'saved' })
    commands.register({ id: 'note.create', title: 'Create', module: 'note', readOnly: false, args: z.object({}), run: () => 'note' })
    commands.register({ id: 'plugin.other.read', title: 'Read', module: 'plugin', origin: 'plugin:other', readOnly: true, args: z.object({}), run: () => 'read' })
    await expect(commands.execute('plugin.other.make', {}, ctx({}))).rejects.toMatchObject({ code: 'CORE-0013' })
    let asked = 0
    expect(await commands.execute('plugin.other.make', {}, ctx({ confirm: async () => void asked++ }))).toBe('made')
    expect(asked).toBe(1)
    expect(await commands.execute('plugin.other.read', {}, ctx({ confirm: async () => void asked++ }))).toBe('read')
    expect(await commands.execute('plugin.board.save', {}, ctx({ confirm: async () => void asked++ }))).toBe('saved')
    expect(await commands.execute('note.create', {}, ctx({ confirm: async () => void asked++ }))).toBe('note')
    expect(asked).toBe(1)
  })
})

describe('기본 제공 플러그인의 화면', () => {
  it('양식 제출에 기대지 않는다(격리 프레임은 submit을 막는다): 제출 단추가 없다', () => {
    const root = join(__dirname, '..', 'plugins-src')
    for (const dir of readdirSync(root))
      for (const f of readdirSync(join(root, dir)).filter((x) => x.endsWith('.html'))) expect(readFileSync(join(root, dir, f), 'utf8'), `${dir}/${f}`).not.toMatch(/type=["']submit["']/)
  })
})
