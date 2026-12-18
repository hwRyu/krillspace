// AI가 쓸 수 있는 기능(도구 묶음)마다의 권한. 설정의 aiTools에 두고, 앱의 MCP 서버가 도구 목록과 호출에서 따른다.
// - off: 그 묶음의 도구를 목록에서 빼고 부르면 막는다(MCP-0018)
// - read: 읽기 도구만(쓰기 도구는 빼고 막음)
// - ask: 기본. 읽기는 바로, 쓰기는 앱의 승인 창
// - askAll: 읽기도 승인 창을 거친다
// 앱 자체 정보(진단, 워크스페이스 목록 등)는 묶음에 들지 않아 늘 기본대로다.

export const AI_TOOL_GROUPS = ['note', 'file', 'chat', 'wsnote', 'calendar', 'tasks', 'term', 'db', 'web', 'plugin'] as const
export type AiToolGroup = (typeof AI_TOOL_GROUPS)[number]
export const AI_TOOL_POLICIES = ['off', 'read', 'ask', 'askAll'] as const
export type AiToolPolicy = (typeof AI_TOOL_POLICIES)[number]
export const AI_TOOL_DEFAULT: AiToolPolicy = 'ask'

/** 화면에 보일 묶음 이름(영어, 화면이 t()로 바꾼다) */
export const AI_TOOL_GROUP_LABEL: Record<AiToolGroup, string> = {
  note: 'My notes',
  file: 'Files on this computer',
  chat: 'Chat',
  wsnote: 'Shared notes',
  calendar: 'Calendar',
  tasks: 'Tasks',
  term: 'Terminal',
  db: 'Databases',
  web: 'App browser',
  plugin: 'Plugins and connected services',
}

/** 도구(명령)가 드는 묶음. 플러그인·외부 서비스의 도구는 모두 plugin */
export function toolGroup(t: { module: string; origin?: string }): AiToolGroup | undefined {
  if ((t.origin && t.origin !== 'app') || t.module === 'connector' || t.module === 'plugin') return 'plugin'
  return (AI_TOOL_GROUPS as readonly string[]).includes(t.module) ? (t.module as AiToolGroup) : undefined
}

/** 그 권한에서 도구를 어떻게 다루는가: yes 그대로, ask 부르기 전에 승인, no 막음 */
export function toolAccess(policy: AiToolPolicy, readOnly: boolean): 'yes' | 'ask' | 'no' {
  if (policy === 'off') return 'no'
  if (policy === 'read') return readOnly ? 'yes' : 'no'
  if (policy === 'askAll') return readOnly ? 'ask' : 'yes'
  return 'yes'
}

/** 저장된 값을 확인해 묶음마다의 권한으로(파일을 손으로 고쳤을 수 있다) */
export function aiToolsOf(saved: unknown): Record<AiToolGroup, AiToolPolicy> {
  const own = saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {}
  const out = {} as Record<AiToolGroup, AiToolPolicy>
  for (const g of AI_TOOL_GROUPS) {
    const v = Object.hasOwn(own, g) ? own[g] : undefined
    out[g] = (AI_TOOL_POLICIES as readonly unknown[]).includes(v) ? (v as AiToolPolicy) : AI_TOOL_DEFAULT
  }
  return out
}
