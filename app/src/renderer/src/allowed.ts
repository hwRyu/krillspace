// '항상 허용'으로 기억한 AI 동작 목록을 읽는다(설정 > AI의 전체 목록과 작업 탭의 업무별 묶음이 같이 쓴다).
// 승인 창에서 '항상 허용'을 고르거나 업무를 지우면 다시 읽는다.

import { useCallback, useEffect, useState } from 'react'
import type { AllowedAction } from '../../shared/api'
import { bridge, cmd } from './api'

export interface AllowedState {
  list: AllowedAction[]
  available: boolean
}

export function useAllowedActions(onError: (e: unknown) => void): { state: AllowedState | null; forget(a: AllowedAction): void } {
  const [state, setState] = useState<AllowedState | null>(null)
  const load = useCallback(() => cmd('ai.allowed', {}).then(setState, onError), [onError])
  useEffect(() => void load(), [load])
  useEffect(() => bridge.onEvent((e) => (e.name === 'ai.approvalClosed' || (e.name === 'ai.changed' && e.what === 'config') ? void load() : undefined)), [load])
  const forget = (a: AllowedAction) => void cmd('ai.forget', { command: a.command, origin: a.origin, project: a.project }).then(load, onError)
  return { state, forget }
}
