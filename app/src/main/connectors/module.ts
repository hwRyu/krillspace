// 더한 MCP 서버 모듈의 명령. 더하고 고치고 켜는 것은 모두 화면 전용이다.
// AI가 스스로 외부 서버를 더하거나(그 서버의 명령이 이 기기에서 실행된다) 비밀 값을 보거나 바꾸지 못하게 한다.
// AI가 할 수 있는 것은 connector.draft 하나: 추가 양식을 채워 사용자에게 열어 줄 뿐이고, 저장(connector.add)은 사용자가 화면에서 한다.

import { z } from 'zod'
import type { ConnectorDraft, ConnectorInfo } from '../../shared/api'
import type { ModuleLogger } from '../core/log'
import type { CommandRegistry } from '../core/commands'
import type { ConnectorManager } from './manager'

const id = z.string().regex(/^c[0-9a-f]{8}$/)
/** 이름: 화면과 승인 창에 보인다. 제어 문자는 받지 않는다 */
const name = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\p{Cc}]+$/u)
const pair = (key: z.ZodString) => z.array(z.object({ key, value: z.string().max(8000).optional() })).max(32)
/** 환경 변수 이름 */
const envKey = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)
/** 헤더 이름. 연결에 쓰는 헤더는 사용자가 정하지 못한다 */
const headerKey = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,64}$/)
  .refine((k) => !['host', 'content-length', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'connection', 'transfer-encoding'].includes(k.toLowerCase()))

const input = z.object({
  name,
  kind: z.enum(['stdio', 'http']),
  /** stdio: 실행할 명령과 인자(셸 문법으로 해석하지 않는다) */
  command: z.string().max(1000).optional(),
  args: z.array(z.string().max(4000)).max(64).optional(),
  /** http: https 주소, 또는 이 컴퓨터 안의 http 주소 */
  url: z.string().max(2000).optional(),
  env: pair(envKey).optional(),
  headers: pair(headerKey).optional(),
  trustReadOnly: z.boolean().optional(),
  oauthClientId: z.string().max(400).regex(/^[\x21-\x7e]*$/).optional(),
  oauthClientSecret: z.string().max(400).optional(),
})

export interface ConnectorUi {
  /** 앱 창의 설정 > MCP 서버에서 추가 양식을 이 초안으로 채워 연다 */
  draft(d: ConnectorDraft): void
  log: ModuleLogger
}

export function registerConnectors(m: ConnectorManager, commands: CommandRegistry, ui?: ConnectorUi): void {
  if (ui)
    commands.register({
      id: 'connector.draft',
      title: 'Fill in the MCP server form',
      module: 'connector',
      // 양식을 열 뿐 아무것도 저장하지 않는다. MCP 서버는 사용자가 그 양식에서 저장해야 생긴다
      readOnly: true,
      help: '사용자가 앱에 MCP 서버를 더해 달라고 할 때 부른다. 앱의 설정 > MCP 서버에서 추가 양식을 이 값으로 채워 사용자에게 연다. 이 도구는 아무것도 더하거나 켜지 않는다: 사용자가 양식을 보고 저장해야 생긴다. kind가 stdio면 command와 args(한 항목이 인자 하나. 셸 문법이 아니다), http면 url(https 주소, 또는 이 컴퓨터 안의 http 주소). 비밀 값(토큰·키·암호)은 받지 않는다. command·args·url에 넣지 말고, 필요한 환경 변수(stdio)나 헤더(http)의 이름만 envKeys·headerKeys로 주면 사용자가 값을 직접 넣는다. note에는 사용자가 채울 값과 그것을 어디서 얻는지를 짧게 적는다. 부른 뒤에는 사용자에게 설정 창에서 내용을 확인하고 저장하라고 알린다. 이미 있는 MCP 서버를 고치거나 지우는 것은 사용자가 설정 창에서 한다.',
      args: z.object({
        name,
        kind: z.enum(['stdio', 'http']),
        command: z.string().max(1000).optional(),
        args: z.array(z.string().max(4000)).max(64).optional(),
        url: z.string().max(2000).optional(),
        envKeys: z.array(envKey).max(32).optional(),
        headerKeys: z.array(headerKey).max(32).optional(),
        note: z
          .string()
          .max(500)
          .regex(/^[^\p{Cc}]*$/u)
          .optional(),
      })
        // 값이 든 env·headers 같은 다른 항목은 조용히 버리지 않고 거절한다(AI가 비밀 값을 넘기려 한 것을 알게)
        .strict(),
      run: (a, ctx): { opened: true; saved: false; next: string } => {
        const stdio = a.kind === 'stdio'
        // 저장할 때와 같은 검사를 미리 한다(같은 이름, 명령·주소의 모양). 값 없는 환경 변수·헤더는 사용자가 채운다
        m.precheck(stdio ? { name: a.name, kind: 'stdio', command: a.command, args: a.args } : { name: a.name, kind: 'http', url: a.url })
        const draft: ConnectorDraft = stdio
          ? { name: a.name, kind: 'stdio', command: a.command, args: a.args ?? [], envKeys: [...new Set(a.envKeys ?? [])], ...(a.note ? { note: a.note } : {}) }
          : { name: a.name, kind: 'http', url: a.url, headerKeys: [...new Set(a.headerKeys ?? [])], ...(a.note ? { note: a.note } : {}) }
        ui.log.info('connector.drafted', { opId: ctx.opId, kind: a.kind, env: draft.envKeys?.length ?? 0, headers: draft.headerKeys?.length ?? 0, noted: !!a.note })
        ui.draft(draft)
        return { opened: true, saved: false, next: 'The form is open in Settings > Connectors. Nothing is added until the user checks it, enters any secret values, and saves.' }
      },
    })

  commands.register({
    id: 'connector.list',
    title: 'List added MCP servers',
    module: 'connector',
    readOnly: true,
    uiOnly: true,
    args: z.object({}),
    run: (): ConnectorInfo[] => m.list(),
  })
  commands.register({
    id: 'connector.add',
    title: 'Add an MCP server to the app',
    module: 'connector',
    readOnly: false,
    uiOnly: true,
    args: input,
    run: (a) => m.add(a),
  })
  commands.register({
    id: 'connector.builtin',
    title: 'Turn a built-in MCP server on or off',
    module: 'connector',
    readOnly: false,
    uiOnly: true,
    args: z.object({ builtin: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/), on: z.boolean() }),
    run: (a) => m.setBuiltin(a.builtin, a.on),
  })
  commands.register({
    id: 'connector.update',
    title: 'Edit an added MCP server',
    module: 'connector',
    readOnly: false,
    uiOnly: true,
    args: input.extend({ id }),
    run: ({ id: target, ...a }) => m.update(target, a),
  })
  commands.register({
    id: 'connector.remove',
    title: 'Delete an added MCP server',
    module: 'connector',
    readOnly: false,
    uiOnly: true,
    args: z.object({ id }),
    run: (a) => m.remove(a.id),
  })
  commands.register({
    id: 'connector.enable',
    title: 'Turn an added MCP server on or off',
    module: 'connector',
    readOnly: false,
    uiOnly: true,
    args: z.object({ id, on: z.boolean() }),
    run: (a) => m.setEnabled(a.id, a.on),
  })
  commands.register({
    id: 'connector.login',
    title: 'Sign in to MCP connector',
    module: 'connector',
    readOnly: false,
    uiOnly: true,
    args: z.object({ id }),
    run: (a) => m.login(a.id),
  })
  commands.register({
    id: 'connector.logout',
    title: 'Sign out of MCP connector',
    module: 'connector',
    readOnly: false,
    uiOnly: true,
    args: z.object({ id }),
    run: (a) => m.logout(a.id),
  })
  commands.register({
    id: 'connector.reconnect',
    title: 'Reconnect an added MCP server',
    module: 'connector',
    readOnly: false,
    uiOnly: true,
    args: z.object({ id }),
    run: (a) => m.reconnect(a.id),
  })
}
