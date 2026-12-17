// 화면에서 오는 호출의 출처 검사와, 처리되지 않은 오류의 기록
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AppEvent } from '../src/shared/api'
import { EventBus } from '../src/main/core/bus'
import { CommandRegistry } from '../src/main/core/commands'
import { reportRejection, reportUncaught, reportWindowGone } from '../src/main/core/faults'
import { makeCommandHandler, makeRendererErrorHandler } from '../src/main/core/ipc'
import { makeLogger } from './helpers'

function setup() {
  const logger = makeLogger()
  const commands = new CommandRegistry(logger)
  let ran = 0
  commands.register({ id: 'demo.count', title: '세기', module: 'demo', readOnly: false, args: z.object({}), run: () => ++ran })
  const appWindow = { id: 'app' }
  const deps = { commands, logger, fromApp: (e: { sender: unknown }) => e.sender === appWindow }
  return { logger, commands, appWindow, deps, ran: () => ran }
}

describe('화면에서 오는 호출', () => {
  it('앱 창에서 온 명령은 실행하고, 화면이 준 작업 ID로 기록한다', async () => {
    const t = setup()
    const r = await makeCommandHandler(t.deps)({ sender: t.appWindow }, 'demo.count', {}, 'op-ui-1')
    expect(r).toEqual({ ok: true, value: 1 })
    expect(t.logger.query({ opId: 'op-ui-1' }).length).toBeGreaterThan(0)
  })

  it('CORE-0008 앱 창이 아닌 곳에서 온 호출은 실행하지 않고 기록한다', async () => {
    const t = setup()
    const origin = 'https://evil.example/' + 'x'.repeat(200)
    const r = await makeCommandHandler(t.deps)({ sender: { id: 'other' }, senderFrame: { origin } }, 'demo.count', {}, 'op-x')
    expect(r).toMatchObject({ ok: false, error: { code: 'CORE-0008' } })
    expect(t.ran()).toBe(0)
    const [line] = t.logger.query({ level: 'warn' })
    expect(line).toMatchObject({ event: 'ipc.blocked', code: 'CORE-0008', opId: 'op-x' })
    expect((line.peerText as string).length).toBe(80) // 밖에서 온 문자열은 길이를 제한한다
  })

  it('명령이 실패하면 오류 코드를 화면에 돌려준다', async () => {
    const t = setup()
    const r = await makeCommandHandler(t.deps)({ sender: t.appWindow }, 'demo.none', {}, undefined)
    expect(r).toMatchObject({ ok: false, error: { code: 'CORE-0001' } })
  })

  it('CORE-0007 화면의 처리되지 않은 오류는 이름과 위치만 기록한다', () => {
    const t = setup()
    const report = makeRendererErrorHandler(t.deps)
    report({ sender: { id: 'other' } }, { name: 'X', frames: ['a'] }) // 앱 창이 아니면 받지 않는다
    expect(t.logger.query({ level: 'error' })).toEqual([])
    report({ sender: t.appWindow }, { name: 'TypeError', message: '노트 본문이 든 메시지', frames: Array.from({ length: 20 }, (_, i) => `at f${i} (App.tsx:${i}:1)`) })
    const [line] = t.logger.query({ level: 'error' })
    expect(line).toMatchObject({ event: 'renderer.error', code: 'CORE-0007', cause: { name: 'TypeError' } })
    expect((line.cause as { frames: string[] }).frames).toHaveLength(8)
    expect(JSON.stringify(line)).not.toContain('노트 본문')
  })
})

describe('처리되지 않은 오류', () => {
  it('CORE-0005 메인의 예외는 기록하고 사용자에게 알린다. 메시지는 남기지 않는다', () => {
    const logger = makeLogger()
    const bus = new EventBus()
    const events: AppEvent[] = []
    bus.onAny((e) => events.push(e))
    reportUncaught(logger.module('core'), bus, new Error('비밀 회의 /Users/someone/secret.md'))
    const [line] = logger.query({ level: 'error' })
    expect(line).toMatchObject({ event: 'app.uncaught', code: 'CORE-0005' })
    expect(JSON.stringify(line)).not.toContain('비밀 회의')
    expect(events).toMatchObject([{ name: 'error.reported', error: { code: 'CORE-0005' } }])
  })

  it('CORE-0006 처리되지 않은 Promise 거부는 기록한다', () => {
    const logger = makeLogger()
    reportRejection(logger.module('core'), 'Error가 아닌 값')
    expect(logger.query({ level: 'error' })[0]).toMatchObject({ event: 'app.uncaught', code: 'CORE-0006' })
  })

  it('CORE-0004 화면 프로세스가 죽으면 기록하고 다시 불러온다. 정상 종료면 다시 불러오지 않는다', () => {
    const logger = makeLogger()
    expect(reportWindowGone(logger.module('core'), { reason: 'crashed', exitCode: 5 })).toBe(true)
    expect(reportWindowGone(logger.module('core'), { reason: 'clean-exit', exitCode: 0 })).toBe(false)
    expect(logger.query({ level: 'error' })[1]).toMatchObject({ event: 'window.gone', code: 'CORE-0004', reason: 'crashed', exitCode: 5 })
  })
})
