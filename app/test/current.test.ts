import { describe, expect, it } from 'vitest'
import { CommandRegistry } from '../src/main/core/commands'
import { registerCurrent, type CurrentResult } from '../src/main/core/current'
import { LinkRegistry } from '../src/main/core/links'
import { permissionFor } from '../src/main/plugins/manifest'
import { AppError } from '../src/shared/codes'
import { makeLogger } from './helpers'

const WS = 'a'.repeat(32)
const CLOSED = 'b'.repeat(32)

function setup() {
  const logger = makeLogger()
  const commands = new CommandRegistry(logger)
  const links = new LinkRegistry()
  links.registerType({ type: 'note', resolve: (id) => ({ exists: id === 'n1', title: '주간 회의' }) })
  links.registerType({ type: 'channel', resolve: () => ({ exists: true, title: '#일반' }) })
  links.registerType({ type: 'thread', resolve: () => ({ exists: true, title: '#일반의 스레드' }) })
  links.registerType({ type: 'wsnote', resolve: () => ({ exists: true, title: '회의록' }) })
  const access: Record<string, boolean> = { [WS]: true, [CLOSED]: false }
  registerCurrent(commands, { links, aiAccess: (ws) => access[ws], aiHidden: (ws, ch) => ws === WS && ch === 'hidden' })
  const set = (v: unknown) => commands.execute('ui.setCurrent', v, { opId: 'o', source: 'ui' })
  const get = (source: 'ui' | 'ai' = 'ai') => commands.execute('ui.current', {}, { opId: 'o', source }) as Promise<CurrentResult>
  return { commands, set, get }
}

describe('지금 보는 것(ui.current)', () => {
  it('화면이 알린 노트·채널·스레드·공유 노트를 AI가 링크와 이름으로 읽는다', async () => {
    const t = setup()
    expect(await t.get()).toEqual({ view: 'work' })
    await t.set({ view: 'notes', note: 'n1' })
    expect(await t.get()).toEqual({ view: 'notes', note: { id: 'n1', link: 'krillspace://note/n1', title: '주간 회의' } })
    await t.set({ view: 'chat', ws: WS, channel: 'c1', thread: 'm1' })
    expect(await t.get()).toEqual({
      view: 'chat',
      ws: { id: WS, aiAccess: true },
      channel: { id: 'c1', link: `krillspace://channel/${WS}~c1`, title: '#일반' },
      thread: { id: 'm1', link: `krillspace://thread/${WS}~m1`, title: '#일반의 스레드' },
    })
    await t.set({ view: 'chat', ws: WS, wsnote: 'w1' })
    expect((await t.get()).wsnote).toEqual({ id: 'w1', link: `krillspace://wsnote/${WS}~w1`, title: '회의록' })
    // 없는 노트는 이름 없이
    await t.set({ view: 'notes', note: 'n9' })
    expect((await t.get()).note).toEqual({ id: 'n9', link: 'krillspace://note/n9' })
  })

  it('AI 접근이 꺼진 워크스페이스의 채팅은 AI에게 알려 주지 않는다. 없는 워크스페이스도', async () => {
    const t = setup()
    await t.set({ view: 'chat', ws: CLOSED, channel: 'c1', thread: 'm1' })
    expect(await t.get()).toEqual({ view: 'chat', ws: { id: CLOSED, aiAccess: false } })
    expect((await t.get('ui')).thread?.id).toBe('m1')
    await t.set({ view: 'chat', ws: 'c'.repeat(32), channel: 'c1' })
    expect(await t.get()).toEqual({ view: 'chat' })
    // AI에게 숨긴 채널도 알려 주지 않는다(화면에는 그대로)
    await t.set({ view: 'chat', ws: WS, channel: 'hidden', thread: 'm1' })
    expect(await t.get()).toEqual({ view: 'chat', ws: { id: WS, aiAccess: true } })
    expect((await t.get('ui')).channel?.id).toBe('hidden')
  })

  it('알리기는 화면 전용이고 모양을 확인한다. 읽기는 AI 도구이고 플러그인에는 열지 않는다', async () => {
    const t = setup()
    const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e) => (e instanceof AppError ? e.code : String(e)))
    expect(await code(t.commands.execute('ui.setCurrent', { view: 'notes' }, { opId: 'o', source: 'ai' }))).toBe('CORE-0011')
    expect(await code(t.set({ view: 'chat', ws: '../x' }))).toBe('CORE-0002')
    expect(await code(t.set({ view: 'terminal' }))).toBe('CORE-0002')
    const def = t.commands.list().find((c) => c.id === 'ui.current')!
    expect(def.uiOnly).toBeFalsy()
    expect(def.readOnly).toBe(true)
    expect(permissionFor({ id: 'ui.current', module: 'core', readOnly: true })).toBeUndefined()
  })
})
