// 화면에서 오는 IPC를 처리한다. 화면이 메인에 할 수 있는 일은 명령 호출과 오류 보고뿐이다.
// Electron에 기대지 않게 떼어 두어 가짜 이벤트로 시험한다.

import type { InvokeResult } from '../../shared/api'
import { AppError } from '../../shared/codes'
import type { CommandRegistry, CommandSource } from './commands'
import { newOpId, type Logger } from './log'

/** IPC 이벤트에서 쓰는 부분 */
export interface IpcSender {
  sender: unknown
  senderFrame?: { origin?: string } | null
}

export interface IpcDeps {
  commands: CommandRegistry
  logger: Logger
  /** 앱 창의 최상위 프레임에서 온 호출인가 */
  fromApp(e: IpcSender): boolean
}

export function makeCommandHandler(d: IpcDeps) {
  const log = d.logger.module('core')
  return async (e: IpcSender, id: unknown, args: unknown, opId: unknown): Promise<InvokeResult> => {
    const ctx = { opId: typeof opId === 'string' ? opId.slice(0, 40) : newOpId(), source: 'ui' as CommandSource }
    if (!d.fromApp(e)) {
      log.warn('ipc.blocked', { code: 'CORE-0008', opId: ctx.opId, peerText: String(e.senderFrame?.origin ?? '').slice(0, 80) })
      return { ok: false, error: new AppError('CORE-0008').serialize() }
    }
    try {
      return { ok: true, value: await d.commands.execute(String(id), args, ctx) }
    } catch (err) {
      // execute가 이미 코드를 붙여 기록했다
      return { ok: false, error: (err as AppError).serialize() }
    }
  }
}

/** 화면 쪽의 처리되지 않은 오류. 이름과 위치만 받는다(메시지는 본문을 담을 수 있다). */
export function makeRendererErrorHandler(d: IpcDeps) {
  const log = d.logger.module('ui')
  return (e: IpcSender, info: unknown): void => {
    if (!d.fromApp(e)) return
    const i = (info ?? {}) as { name?: unknown; frames?: unknown }
    log.error('renderer.error', {
      code: 'CORE-0007',
      cause: {
        name: String(i.name ?? 'Error').slice(0, 60),
        frames: Array.isArray(i.frames) ? i.frames.slice(0, 8).map((f) => String(f).slice(0, 200)) : [],
      },
    })
  }
}
