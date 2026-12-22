// AI가 바꾼 것(ai/changes.ts): AI가 도구로 바꾼 것을 적어 두고 되돌린다. 실제 노트 저장소와 MCP 서버로 본다
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AiChanges, MAX_TEXT, type ChangeBefore } from '../src/main/ai/changes'
import type { AiConfigFile } from '../src/main/ai/config'
import { CommandRegistry } from '../src/main/core/commands'
import { LinkRegistry } from '../src/main/core/links'
import { SearchRegistry } from '../src/main/core/search'
import { JsonFile } from '../src/main/core/store'
import { McpServer } from '../src/main/mcp/server'
import { registerNotes } from '../src/main/notes/module'
import { makeStore, tmp } from './helpers'

const stops: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const s of stops.splice(0)) await s()
})

const secrets = (available = true) => ({
  available: () => available,
  encrypt: (text: string) => 'S' + Buffer.from(text).toString('base64'),
  decrypt: (b64: string) => {
    if (!b64.startsWith('S')) throw new Error('not sealed')
    return Buffer.from(b64.slice(1), 'base64').toString()
  },
})

async function setup() {
  const s = await makeStore()
  const commands = new CommandRegistry(s.logger)
  const links = new LinkRegistry()
  registerNotes(() => s.store, commands, links, new SearchRegistry())
  // 할 일·채팅 대신: 되돌리기가 부르는 명령만 흉내 낸다
  const tasks = [{ source: 'local', id: 't1', title: '보고서', done: false, due: '2026-12-20' as string | undefined, notes: undefined as string | undefined }]
  const deleted: string[] = []
  commands.register({ id: 'tasks.list', title: 'All tasks', module: 'tasks', readOnly: true, args: z.object({ done: z.boolean().optional(), source: z.string().optional() }), run: () => ({ tasks: tasks.map((t) => ({ ...t })), sources: [] }) })
  commands.register({
    id: 'tasks.update',
    title: 'Update task',
    module: 'tasks',
    readOnly: false,
    args: z.object({ source: z.string(), id: z.string(), done: z.boolean().optional(), title: z.string().optional(), due: z.string().nullable().optional(), notes: z.string().nullable().optional() }),
    run: (a) => {
      const t = tasks.find((x) => x.id === a.id)!
      if (a.title !== undefined) t.title = a.title
      if (a.done !== undefined) t.done = a.done
      if (a.due !== undefined) t.due = a.due ?? undefined
      if (a.notes !== undefined) t.notes = a.notes ?? undefined
      return { task: { ...t } }
    },
  })
  commands.register({ id: 'tasks.create', title: 'Add task', module: 'tasks', readOnly: false, args: z.object({ title: z.string() }), run: (a) => (tasks.push({ source: 'local', id: 't2', title: a.title, done: false, due: undefined, notes: undefined }), { task: { source: 'local', id: 't2', title: a.title, done: false } }) })
  commands.register({ id: 'tasks.delete', title: 'Delete task', module: 'tasks', readOnly: false, args: z.object({ source: z.string(), id: z.string() }), run: (a) => (tasks.splice(tasks.findIndex((x) => x.id === a.id), 1), { deleted: true as const }) })
  commands.register({ id: 'chat.post', title: 'Post message', module: 'chat', readOnly: false, args: z.object({ ws: z.string(), channel: z.string(), text: z.string() }), run: () => ({ id: 'm1' }) })
  commands.register({ id: 'chat.delete', title: 'Delete message', module: 'chat', readOnly: false, args: z.object({ ws: z.string(), message: z.string() }), run: (a) => void deleted.push(a.message) })
  const dir = tmp()
  const file = () => new JsonFile<AiConfigFile>(join(dir, 'ai-changes.json'), () => ({ v: 1 }), s.logger.module('ai'))
  let events = 0
  const make = () => new AiChanges({ file: file(), secrets: secrets(), log: s.logger.module('ai'), changed: () => events++, exec: (id, args, opId) => commands.execute(id, args, { opId: opId ?? 'op', source: 'ui' }) })
  const changes = make()
  const records: { command: string; change?: string }[] = []
  const server = new McpServer({
    commands,
    links,
    log: s.logger.module('mcp'),
    version: '9.9.9',
    approve: async () => 'asked',
    record: (e) => records.push(e),
    changes: {
      before: (command, args) => changes.before(command, args),
      after: (e) => changes.after({ via: e.term.startsWith('agent-') ? 'run' : 'term', ...(e.term.startsWith('agent-') ? { run: e.term.slice(6, 26) } : {}), command: e.command, title: e.title, args: e.args, value: e.value, before: e.before as ChangeBefore | undefined, ...(e.link ? { link: e.link } : {}) }),
    },
  })
  await server.start()
  stops.push(() => server.stop())
  const client = new Client({ name: 'vitest-client', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url!), { requestInit: { headers: { Authorization: `Bearer ${server.issueToken('agent-0123456789ab')}` } } }))
  stops.push(() => client.close())
  const call = async (name: string, args: unknown) => JSON.parse(((await client.callTool({ name, arguments: args as Record<string, unknown> })) as { content: { text: string }[] }).content[0].text)
  const logText = () => readdirSync(join(s.state, 'logs')).map((f) => readFileSync(join(join(s.state, 'logs'), f), 'utf8')).join('')
  return { ...s, commands, changes, make, file, records, call, tasks, deleted, logText, fired: () => events }
}

describe('AI가 바꾼 것', () => {
  it('AI가 노트를 고치면 전과 후를 적어 두고, 되돌리면 전 내용으로 돌아간다. 두 번은 못 한다(AGENT-0024)', async () => {
    const t = await setup()
    const n = t.store.create('회의록', '처음 내용\n둘째 줄')
    await t.call('note_update', { id: n.id, content: 'AI가 쓴 내용\n둘째 줄', baseHash: n.hash })
    const [c] = t.changes.list()
    expect(c).toMatchObject({ via: 'run', run: '0123456789ab', command: 'note.update', undo: 'yes', diff: true, link: `krillspace://note/${n.id}` })
    // AI 기록의 줄이 이 건을 가리킨다
    expect(t.records).toMatchObject([{ command: 'note.update', change: c.id }])
    expect(t.changes.diff(c.id)).toEqual({ before: '처음 내용\n둘째 줄', after: 'AI가 쓴 내용\n둘째 줄' })
    expect(await t.changes.undo(c.id)).toEqual({ status: 'undone' })
    expect(t.store.read(n.id).content).toBe('처음 내용\n둘째 줄')
    expect(t.changes.list()[0].undo).toBe('done')
    await expect(t.changes.undo(c.id)).rejects.toMatchObject({ code: 'AGENT-0024', context: { reason: 'done' } })
    await expect(t.changes.undo('0123456789ab')).rejects.toMatchObject({ code: 'AGENT-0024', context: { reason: 'gone' } })
    // 노트의 글은 로그에 남지 않는다
    expect(t.logText()).toContain('ai.change.undone')
    expect(t.logText()).not.toContain('AI가 쓴 내용')
    expect(t.logText()).not.toContain('처음 내용')
  })

  it('AI가 바꾼 뒤에 사람이 더 고쳤으면 묻고(conflict), 그래도 하라고 해야 되돌린다', async () => {
    const t = await setup()
    const n = t.store.create('계획', '원래')
    await t.call('note_update', { id: n.id, content: 'AI판', baseHash: n.hash })
    const mine = await t.store.update(n.id, 'AI판 + 내 수정', t.store.read(n.id).meta.hash)
    expect(mine.status).toBe('saved')
    const [c] = t.changes.list()
    expect(await t.changes.undo(c.id)).toEqual({ status: 'conflict' })
    expect(t.store.read(n.id).content).toBe('AI판 + 내 수정')
    expect(t.changes.list()[0].undo).toBe('yes')
    expect(await t.changes.undo(c.id, true)).toEqual({ status: 'undone' })
    expect(t.store.read(n.id).content).toBe('원래')
  })

  it('AI가 만든 노트는 되돌리면 지운다. 대상이 이미 없으면 AGENT-0024', async () => {
    const t = await setup()
    const made = await t.call('note_create', { title: 'AI 메모', content: '내용' })
    const [c] = t.changes.list()
    expect(c).toMatchObject({ command: 'note.create', undo: 'yes', diff: false })
    expect(await t.changes.undo(c.id)).toEqual({ status: 'undone' })
    expect(t.store.list().some((x) => x.id === made.id)).toBe(false)
    const again = await t.call('note_create', { title: '또 메모', content: '내용' })
    await t.store.remove(again.id)
    await expect(t.changes.undo(t.changes.list()[0].id)).rejects.toMatchObject({ code: 'AGENT-0024', context: { reason: 'failed' } })
  })

  it('할 일은 전 값으로, 만든 것과 올린 글은 지운다. 지우기는 적어만 두고 되돌리지 않는다', async () => {
    const t = await setup()
    await t.call('tasks_update', { source: 'local', id: 't1', done: true, due: null, title: '보고서 끝' })
    expect(t.tasks[0]).toMatchObject({ title: '보고서 끝', done: true, due: undefined })
    await t.changes.undo(t.changes.list()[0].id)
    expect(t.tasks[0]).toMatchObject({ title: '보고서', done: false, due: '2026-12-20' })
    await t.call('tasks_create', { title: '새 할 일' })
    await t.changes.undo(t.changes.list()[0].id)
    expect(t.tasks.map((x) => x.id)).toEqual(['t1'])
    await t.call('chat_post', { ws: 'w', channel: 'c', text: '안녕' })
    await t.changes.undo(t.changes.list()[0].id)
    expect(t.deleted).toEqual(['m1'])
    const n = t.store.create('지울 노트', 'x')
    await t.call('note_delete', { id: n.id })
    const [c] = t.changes.list()
    expect(c).toMatchObject({ command: 'note.delete', undo: 'no', diff: false })
    await expect(t.changes.undo(c.id)).rejects.toMatchObject({ code: 'AGENT-0024', context: { reason: 'none' } })
    expect(() => t.changes.diff(c.id)).toThrowError(expect.objectContaining({ code: 'AGENT-0024' }))
  })

  it('충돌로 저장되지 않은 고침은 바꾼 것으로 적지 않는다', async () => {
    const t = await setup()
    const n = t.store.create('충돌', '줄 하나\n')
    await t.store.update(n.id, '사람이 고친 줄\n', n.hash)
    // 같은 줄을 옛 해시로 고치려 함: 합칠 수 없어 저장하지 않는다
    const r = await t.call('note_update', { id: n.id, content: 'AI가 고친 줄\n', baseHash: n.hash })
    if (r.status === 'conflict') expect(t.changes.list()).toEqual([])
    else expect(t.changes.list()[0]).toMatchObject({ command: 'note.update', undo: 'yes' })
  })

  it('페이지를 읽거나 찍은 것은 바꾼 것이 아니다. 누르고 넣은 것은 적는다', async () => {
    const t = await setup()
    const one = (command: string) => t.changes.after({ via: 'run', run: 'r1', command, title: 'x', args: {}, value: {} })
    expect(await one('web.view')).toBeUndefined()
    expect(await one('web.shot')).toBeUndefined()
    expect(await one('web.act')).toBeTruthy()
    expect(t.changes.list().map((c) => c.command)).toEqual(['web.act'])
  })

  it('읽기라고 밝혔지만 권한 때문에 쓰기로 다루는 명령(saysReadOnly)은 승인·AI 기록은 쓰기처럼, 바꾼 것에는 넣지 않는다', async () => {
    const t = await setup()
    t.commands.register({ id: 'spec.read', title: 'Read a development spec', module: 'spec', readOnly: false, saysReadOnly: true, args: z.object({}), run: () => ({ text: '스펙' }) })
    t.commands.register({ id: 'spec.save', title: 'Save a development spec', module: 'spec', readOnly: false, args: z.object({}), run: () => ({ saved: true }) })
    expect(await t.call('spec_read', {})).toEqual({ text: '스펙' })
    await t.call('spec_save', {})
    expect(t.changes.list().map((c) => c.command)).toEqual(['spec.save'])
    expect(t.records.map((r) => r.command)).toEqual(['spec.read', 'spec.save'])
  })

  it('너무 긴 글은 두지 않는다(그 건은 되돌릴 수 없다)', async () => {
    const t = await setup()
    const n = t.store.create('긴 노트', '짧음')
    await t.call('note_update', { id: n.id, content: '가'.repeat(MAX_TEXT + 1), baseHash: n.hash })
    expect(t.changes.list()[0]).toMatchObject({ undo: 'no', diff: false })
  })

  it('잠가서 저장하고 다시 읽는다. 고친 파일은 비운다(AGENT-0025)', async () => {
    const t = await setup()
    const n = t.store.create('보관', '전')
    await t.call('note_update', { id: n.id, content: '후', baseHash: n.hash })
    t.changes.flush()
    const raw = t.file().read()
    expect(raw.sealed).toBeTruthy()
    expect(JSON.stringify(raw)).not.toContain('"before"')
    const again = t.make()
    expect(again.list()).toHaveLength(1)
    expect(await again.undo(again.list()[0].id)).toEqual({ status: 'undone' })
    expect(t.store.read(n.id).content).toBe('전')
    t.file().write({ v: 1, sealed: 'S' + Buffer.from('[{"id":"x"}]').toString('base64') })
    expect(t.make().list()).toEqual([])
    expect(t.logText()).toContain('AGENT-0025')
    expect(t.file().read().sealed).toBeUndefined()
    again.clear()
    expect(again.list()).toEqual([])
  })
})
