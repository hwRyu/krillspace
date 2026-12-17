// 고정: 파일·노트·공유 노트·채널의 링크를 이 기기의 pins.json에 둔다. 화면 전용이다.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AppError } from '../src/shared/codes'
import { CommandRegistry } from '../src/main/core/commands'
import { MAX_PINS, registerPins, type PinFile } from '../src/main/core/pins'
import { JsonFile } from '../src/main/core/store'
import { makeLogger, tmp } from './helpers'

function setup(init?: unknown) {
  const dir = tmp()
  const logger = makeLogger(join(dir, 'logs'))
  const path = join(dir, 'pins.json')
  if (init !== undefined) writeFileSync(path, JSON.stringify(init))
  const commands = new CommandRegistry(logger)
  let changed = 0
  registerPins(commands, { file: new JsonFile<PinFile>(path, () => ({ v: 1, links: [] }), logger.module('pin')), log: logger.module('pin'), changed: () => changed++ })
  const run = (id: string, args: unknown = {}, source: 'ui' | 'ai' = 'ui') => commands.execute(id, args, { opId: 'op1', source }) as Promise<string[]>
  const code = async (id: string, args: unknown, source: 'ui' | 'ai' = 'ui') => {
    try {
      await run(id, args, source)
    } catch (e) {
      if (e instanceof AppError) return [e.code, e.context?.['reason']]
      throw e
    }
    return undefined
  }
  return { path, logger, run, code, changed: () => changed }
}

const file = 'krillspace://file/aabbccdd'
const note = 'krillspace://note/n1'
const chan = `krillspace://channel/${'ab'.repeat(16)}~${'cd'.repeat(16)}`

describe('고정', () => {
  it('고정한 순서대로 남기고, 풀면 빠지며, 다시 켜도 그대로다', async () => {
    const s = setup()
    expect(await s.run('pin.list')).toEqual([])
    await s.run('pin.set', { link: file, on: true })
    await s.run('pin.set', { link: chan, on: true })
    expect(await s.run('pin.set', { link: note, on: true })).toEqual([file, chan, note])
    // 이미 고정한 것을 또 고정해도 바뀌지 않는다
    expect(await s.run('pin.set', { link: file, on: true })).toEqual([file, chan, note])
    expect(await s.run('pin.set', { link: chan, on: false })).toEqual([file, note])
    expect(s.changed()).toBe(4)
    expect((JSON.parse(readFileSync(s.path, 'utf8')) as PinFile).links).toEqual([file, note])
    // 로그에는 종류와 수만 남는다(링크의 ID는 없음)
    const logs = s.logger.query({ event: 'pin.changed' })
    expect(logs.map((l) => [l['kind'], l['on'], l['count']]).reverse()).toEqual([
      ['file', true, 1],
      ['channel', true, 2],
      ['note', true, 3],
      ['channel', false, 2],
    ])
    expect(JSON.stringify(logs)).not.toContain('aabbccdd')
  })

  it('CORE-0017: 고정할 수 없는 링크와 한도', async () => {
    const s = setup({ v: 1, links: Array.from({ length: MAX_PINS }, (_, i) => `krillspace://note/n${i}`) })
    expect(await s.code('pin.set', { link: 'krillspace://msg/x~y', on: true })).toEqual(['CORE-0017', 'kind'])
    expect(await s.code('pin.set', { link: 'https://example.com', on: true })).toEqual(['CORE-0017', 'kind'])
    expect(await s.code('pin.set', { link: file, on: true })).toEqual(['CORE-0017', 'count'])
    // 푸는 것은 언제나 된다
    expect(await s.run('pin.set', { link: 'krillspace://note/n0', on: false })).toHaveLength(MAX_PINS - 1)
  })

  it('손으로 고친 pins.json의 엉뚱한 값은 버리고, AI는 고정을 읽거나 바꾸지 못한다', async () => {
    const s = setup({ v: 1, links: [file, 3, 'krillspace://msg/a~b', file, note] })
    expect(await s.run('pin.list')).toEqual([file, note])
    expect(await s.code('pin.list', {}, 'ai')).toEqual(['CORE-0011', undefined])
    expect(await s.code('pin.set', { link: chan, on: true }, 'ai')).toEqual(['CORE-0011', undefined])
  })
})
