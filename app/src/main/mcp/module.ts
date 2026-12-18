// AI 연동 모듈. 승인에 답하는 명령과 연동 상태를 등록한다. 터미널의 claude를 앱에 잇는 것은 link.ts
// 승인에 답하는 명령은 화면에서만 부를 수 있다(에이전트가 스스로 허용하지 못하게).

import { z } from 'zod'
import type { AiStatus, AllowedAction, ApprovalInfo } from '../../shared/api'
import type { CommandRegistry } from '../core/commands'
import type { ModuleLogger } from '../core/log'
import type { AllowList } from './allow'
import type { Approvals } from './approvals'
import { ENV_TOKEN, ENV_URL, type McpServer } from './server'

export const CONFIG_FILE = '.mcp.json'
/** 설정 파일 안에서 이 앱을 가리키는 이름 */
export const SERVER_NAME = 'krillspace'

/**
 * 에이전트 연결 설정. 주소와 토큰은 환경 변수로 받아, 파일에는 비밀 값이 들어가지 않는다.
 * 앱의 터미널에서 실행한 에이전트만 이 환경 변수를 가진다.
 */
export const SERVER_ENTRY = {
  type: 'http',
  url: `\${${ENV_URL}}`,
  headers: { Authorization: `Bearer \${${ENV_TOKEN}}` },
}

export interface AiDeps {
  server: McpServer
  approvals: Approvals
  allow: AllowList
  /** 지금 있는 업무의 ID → 이름. AI 설정을 아직 읽지 못했으면 undefined(그때는 목록을 정리하지 않는다) */
  projects?(): Map<string, string> | undefined
  log: ModuleLogger
}

export function registerAi(d: AiDeps, commands: CommandRegistry): void {
  commands.register({
    id: 'ai.answer',
    title: 'Allow or deny AI request',
    module: 'mcp',
    readOnly: false,
    uiOnly: true,
    args: z.object({ id: z.string().max(20), allow: z.boolean(), always: z.boolean().optional(), session: z.boolean().optional() }),
    run: (a, ctx) => d.approvals.answer(a.id, a.allow, a.always === true, ctx.opId, a.session === true),
  })
  commands.register({
    id: 'ai.allowed',
    title: 'Always-allowed AI actions',
    module: 'mcp',
    readOnly: true,
    // AI가 자기에게 열린 것을 알아내 그것만 골라 쓰지 않게 화면에만 보인다
    uiOnly: true,
    args: z.object({}),
    run: (): { list: AllowedAction[]; available: boolean } => {
      const names = d.projects?.()
      // 지운 업무의 허용은 여기서 치운다(업무 ID는 다시 쓰이지 않아 남아 있어도 통하지 않는다)
      if (names) d.allow.prune(new Set(names.keys()))
      return { list: d.allow.list().map((a) => ({ ...a, ...(names?.get(a.project) ? { projectName: names.get(a.project)! } : {}) })), available: d.allow.available() }
    },
  })
  commands.register({
    id: 'ai.forget',
    title: 'Ask again for an AI action',
    module: 'mcp',
    readOnly: false,
    uiOnly: true,
    args: z.object({ command: z.string().min(1).max(200), origin: z.string().min(1).max(200), project: z.string().min(1).max(64) }),
    run: (a, ctx): { removed: boolean } => ({ removed: d.allow.remove(a.command, a.origin, a.project, ctx.opId) }),
  })
  commands.register({
    id: 'ai.pending',
    title: 'Pending AI requests',
    module: 'mcp',
    readOnly: true,
    uiOnly: true,
    args: z.object({}),
    run: (): ApprovalInfo[] => d.approvals.list(),
  })
  commands.register({
    id: 'ai.status',
    title: 'AI integration status',
    module: 'mcp',
    readOnly: true,
    help: '로컬 MCP 서버가 도는지, 도구 수, 연결할 수 있는 터미널 수. 앱의 터미널에서 실행한 claude는 설정 파일 없이 저절로 연결된다(linked).',
    args: z.object({}),
    run: (): AiStatus => ({
      running: d.server.running,
      env: { url: ENV_URL, token: ENV_TOKEN },
      tools: d.server.tools().length,
      terminals: d.server.tokenCount,
      linked: d.server.running,
    }),
  })
}
