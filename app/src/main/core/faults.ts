// 처리되지 않은 오류와 화면 프로세스 종료를 기록한다. Electron에 기대지 않게 떼어 두어 시험한다.

import { AppError } from '../../shared/codes'
import type { EventBus } from './bus'
import { describeCause, type ModuleLogger } from './log'

/** 메인 프로세스의 처리되지 않은 예외. 사용자에게도 알린다. */
export function reportUncaught(log: ModuleLogger, bus: EventBus, e: unknown): void {
  log.error('app.uncaught', { code: 'CORE-0005', cause: describeCause(e) })
  bus.emit({ name: 'error.reported', error: new AppError('CORE-0005').serialize() })
}

/** 메인 프로세스의 처리되지 않은 Promise 거부 */
export function reportRejection(log: ModuleLogger, e: unknown): void {
  log.error('app.uncaught', { code: 'CORE-0006', cause: describeCause(e) })
}

/** 화면 프로세스가 끝났다. 다시 불러와야 하면 true */
export function reportWindowGone(log: ModuleLogger, d: { reason: string; exitCode: number }): boolean {
  log.error('window.gone', { code: 'CORE-0004', reason: d.reason, exitCode: d.exitCode })
  return d.reason !== 'clean-exit'
}
