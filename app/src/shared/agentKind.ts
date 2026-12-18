// 에이전트 명령이 어느 AI 프로그램인가(Claude Code, Codex)와, 대화가 정한 AI의 명령. 메인과 화면이 함께 쓴다.
import type { AgentKind } from './api'

/** Claude Code인가(명령의 첫 낱말이 claude 실행 파일) */
export const isClaude = (words: string[]): boolean => /(^|[\\/])claude(\.exe|\.cmd)?$/i.test(words[0] ?? '')

/** Codex CLI인가(명령의 첫 낱말이 codex 실행 파일) */
export const isCodex = (words: string[]): boolean => /(^|[\\/])codex(\.exe|\.cmd)?$/i.test(words[0] ?? '')

/** 에이전트 명령이 어느 AI인가. 둘 다 아니면 undefined */
export const agentKindOf = (command: string): AgentKind | undefined => {
  const words = command.split(/\s+/).filter(Boolean)
  return isClaude(words) ? 'claude' : isCodex(words) ? 'codex' : undefined
}

/** 대화가 정한 AI의 명령: 설정의 것과 같은 AI면 설정의 명령 그대로(붙인 옵션을 지킨다), 아니면 그 프로그램의 이름 */
export const commandFor = (base: string, kind?: AgentKind): string => (!kind || agentKindOf(base) === kind ? base : kind)
