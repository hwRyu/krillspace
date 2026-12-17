// AI 설정을 파일 하나로 내보내고 가져온다(다른 PC로 옮기거나 동료에게 건넬 때).
// 두 가지 파일이 있다(scope):
//   project: 업무 하나의 설정(지침, 프롬프트, 모델, 스스로 할 수 있는 일, 쓸 기능, MCP 서버)과 CLAUDE.md·스킬·서브에이전트·명령의 글(이 업무의 것과 작업 폴더의 것을 합쳐서).
//            고르면 연결할 MCP 서버(mcp)도 넣는다. 이때는 서버 설정에 적힌 키 같은 값이 파일에 그대로 들어간다(화면이 알린다).
//            이 업무의 훅(hooks, 명령 훅)도 넣는다. 받는 PC에서 명령을 돌리는 것이라 가져올 때 처음에는 꺼 둔다(작업 폴더의 훅은 넣지 않는다).
//            폴더 경로와 기억 노트는 넣지 않는다(이 PC의 것이다). 스킬에 딸린 파일(스크립트 등)도 넣지 않는다(SKILL.md만).
//   app:     이 기기의 AI 설정 전부(업무들, 작업 폴더 목록, 앱 요청의 글). 설정 옮기기(core/transfer.ts)에 들어가는 것과 같은 내용이다.
//            기본 업무의 쓸 기능(defaultTools)은 적어 두기만 하고 가져올 때 넣지 않는다(AI가 할 수 있는 일은 사용자가 설정에서 정한다).
// 파일은 잠그지 않은 JSON이다(비밀 값은 없다: MCP 서버는 ID와 이름·주소·명령만, 키·헤더 값은 넣지 않는다. 플러그인은 ID·이름·판만, 넣은 값은 넣지 않는다). 파일은 OS 창에서만 고른다(명령은 모두 화면 전용).
// 가져올 때는 사용자가 무엇을 가져올지 고른다. AI가 할 수 있는 일을 넓히는 것(스스로 할 수 있는 일, 쓸 기능, MCP 서버)은 처음에는 꺼 둔다.
// 모르는 모양의 파일은 읽지 않는다(AGENT-0019). 파일 내용과 경로는 로그에 넣지 않는다.

import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import { AI_TOOL_GROUPS, AI_TOOL_POLICIES } from '../../shared/aitools'
import { FOLDER_FILE_NAME, HOOK_EVENT_NAME, MAX_FOLDER_FILE, MAX_HOOK_COMMAND, MAX_HOOKS, MCP_SERVER_NAME } from '../../shared/aifiles'
import { AppError } from '../../shared/codes'
import { ACCESS, MAX_CONNECTORS, MAX_INSTRUCTIONS, MAX_PROJECT_PLUGINS, MAX_PROMPTS, MAX_PROMPT_NAME, MAX_PROMPT_TEXT, TAB_PLUGIN_ID, connectorRefShape } from './config'

export const AI_FILE_KIND = 'krillspace-ai'
/** 파일 하나의 최대 크기 */
const MAX_FILE_BYTES = 8 * 1024 * 1024
export const MAX_PORTABLE_FILES = 300

const promptShape = z.object({ name: z.string().min(1).max(MAX_PROMPT_NAME), text: z.string().min(1).max(MAX_PROMPT_TEXT), mode: z.enum(['question', 'task']) })
const fileShape = z.object({ kind: z.enum(['claude', 'skill', 'agent', 'command']), name: z.string().regex(FOLDER_FILE_NAME).optional(), text: z.string().max(MAX_FOLDER_FILE) }).refine((f) => (f.kind === 'claude') === (f.name === undefined))
/** 연결할 MCP 서버(이름 → 설정). 고를 때만 넣는다: 설정에 적힌 키 같은 값이 그대로 들어간다 */
const mcpShape = z.record(z.string().regex(MCP_SERVER_NAME), z.record(z.string(), z.unknown())).refine((m) => Object.keys(m).length <= 100)
/** 이 업무의 훅(명령 훅) */
const hooksShape = z.array(z.object({ event: z.string().regex(HOOK_EVENT_NAME), matcher: z.string().max(500).optional(), command: z.string().trim().min(1).max(MAX_HOOK_COMMAND), timeout: z.number().positive().max(86_400).optional() })).max(MAX_HOOKS)
const projectShape = z.object({
  name: z.string().min(1).max(MAX_PROMPT_NAME),
  instructions: z.string().max(MAX_INSTRUCTIONS).default(''),
  prompts: z.array(promptShape).max(MAX_PROMPTS).default([]),
  model: z.string().max(80).optional(),
  access: z.enum(ACCESS).optional(),
  tools: z.partialRecord(z.enum(AI_TOOL_GROUPS), z.enum(AI_TOOL_POLICIES)).optional(),
  connectors: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(200).optional(),
  /** 업무 위의 플러그인 탭(플러그인 ID). 플러그인 자체는 들어 있지 않다 */
  tabs: z.array(z.string().regex(/^[a-z][a-z0-9]{1,30}$/)).max(12).optional(),
  /** 이 업무가 쓰는 플러그인(ID·이름·판). 플러그인 파일과 넣은 값은 들어 있지 않다 */
  plugins: z.array(z.object({ id: z.string().regex(TAB_PLUGIN_ID), name: z.string().min(1).max(80), version: z.string().max(40).optional() })).max(MAX_PROJECT_PLUGINS).optional(),
  /** 대화 위에 보일 위젯(플러그인 ID). 쓰는 플러그인과 함께 옮긴다 */
  widgets: z.array(z.string().regex(TAB_PLUGIN_ID)).max(MAX_PROJECT_PLUGINS).optional(),
  /** 쓰는 MCP 서버(설정 > MCP 서버의 것)를 이름·주소로. 가져올 때 이 PC의 서버와 맞춘다(ID는 PC마다 다르다) */
  connectorRefs: z.array(connectorRefShape).max(MAX_CONNECTORS).optional(),
})
const portableShape = z.discriminatedUnion('scope', [
  z.object({ kind: z.literal(AI_FILE_KIND), v: z.literal(1), app: z.string().max(40), at: z.string().max(40), scope: z.literal('project'), project: projectShape, files: z.array(fileShape).max(MAX_PORTABLE_FILES).optional(), mcp: mcpShape.optional(), hooks: hooksShape.optional() }),
  z.object({ kind: z.literal(AI_FILE_KIND), v: z.literal(1), app: z.string().max(40), at: z.string().max(40), scope: z.literal('app'), ai: z.unknown(), connectorRefs: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), connectorRefShape).optional(), defaultTools: z.partialRecord(z.enum(AI_TOOL_GROUPS), z.enum(AI_TOOL_POLICIES)).optional() }),
])

export type AiPortable = z.infer<typeof portableShape>
export type AiPortableProject = z.infer<typeof projectShape>
export type AiPortableFile = z.infer<typeof fileShape>

/** 파일을 읽어 모양을 본다. 못 읽거나 다른 파일이면 AGENT-0019 */
export function readPortable(path: string): AiPortable {
  let raw: unknown
  try {
    if (statSync(path).size > MAX_FILE_BYTES) throw new AppError('AGENT-0019', { reason: 'size' })
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch (e) {
    if (e instanceof AppError) throw e
    throw new AppError('AGENT-0019', { reason: e instanceof SyntaxError ? 'json' : 'read', sysCode: (e as NodeJS.ErrnoException).code }, e)
  }
  const r = portableShape.safeParse(raw)
  if (!r.success) throw new AppError('AGENT-0019', { reason: 'shape' })
  return r.data
}

/** 파일로 쓴다. 쓰지 못하면 AGENT-0021 */
export function writePortable(path: string, f: AiPortable): void {
  try {
    writeFileSync(path, JSON.stringify(portableShape.parse(f), null, 2), 'utf8')
  } catch (e) {
    throw new AppError('AGENT-0021', { sysCode: (e as NodeJS.ErrnoException).code }, e)
  }
}
