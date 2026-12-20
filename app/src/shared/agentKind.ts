// 에이전트 명령이 어느 AI 프로그램인가(Claude Code, Codex)와, 대화가 정한 AI의 명령. 메인과 화면이 함께 쓴다.
import type { AgentKind, AgentRun, ThreadModel } from './api'

/** Claude Code인가(명령의 첫 낱말이 claude 실행 파일) */
export const isClaude = (words: string[]): boolean => /(^|[\\/])claude(\.exe|\.cmd)?$/i.test(words[0] ?? '')

/** Codex CLI인가(명령의 첫 낱말이 codex 실행 파일) */
export const isCodex = (words: string[]): boolean => /(^|[\\/])codex(\.exe|\.cmd)?$/i.test(words[0] ?? '')

/** 에이전트 명령이 어느 AI인가. 둘 다 아니면 undefined */
export const agentKindOf = (command: string): AgentKind | undefined => {
  const words = command.split(/\s+/).filter(Boolean)
  return isClaude(words) ? 'claude' : isCodex(words) ? 'codex' : undefined
}

/** 화면에 보일 모델 이름: claude-opus-5-5 → Opus 5.5. 모르는 모양이면 ID 그대로 */
export const modelName = (id: string): string => {
  const m = /^claude-([a-z]+)-(\d{1,2}(?:-\d{1,2})?)(?:-\d{8})?(?:\[\w+\])?$/.exec(id)
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2].replace('-', '.')}` : id
}

/** 대화를 맡은 AI의 이름과 모델: "Claude · Opus 5.5". 모델은 가장 최근에 쓴 것, 방금 바꿨으면 고른 것. 아직 모르면 AI의 이름만 */
export const agentLabel = (name: string, thread: { runs: readonly Pick<AgentRun, 'model' | 'startedAt'>[]; model?: ThreadModel }): string => {
  const used = [...thread.runs].reverse().find((r) => r.model && r.startedAt >= (thread.model?.at ?? 0))?.model
  const model = used ? modelName(used) : thread.model?.name
  return model ? `${name} · ${model}` : name
}

/** 대화가 정한 AI의 명령: 설정의 것과 같은 AI면 설정의 명령 그대로(붙인 옵션을 지킨다), 아니면 그 프로그램의 이름 */
export const commandFor = (base: string, kind?: AgentKind): string => (!kind || agentKindOf(base) === kind ? base : kind)
