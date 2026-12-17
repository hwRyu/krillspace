// 공통 기반이 직접 제공하는 명령: 명령 목록, 통합 검색, 링크, 진단.
// 진단 명령은 읽기 전용이며, 3단계에서 터미널의 AI 에이전트가 로컬 MCP 서버로 그대로 읽는다.

import { z } from 'zod'
import { AppError, CODES, isErrorCode } from '../../shared/codes'
import { codeText } from '../../shared/i18n'
import { join } from 'node:path'
import type { CommandRegistry } from './commands'
import { isBundleName, makeBundle } from './diag'
import type { LinkRegistry } from './links'
import type { Logger } from './log'
import type { SearchRegistry } from './search'

export interface CoreInfo {
  /** 비밀 값을 뺀 앱 상태 요약 */
  summary(): Record<string, unknown>
  /** 비밀 값과 경로를 뺀 설정 */
  settings(): Record<string, unknown>
  /** 진단 묶음을 두는 폴더 */
  bundleDir: string
  /** 파일 관리자에서 그 파일을 보여 준다 */
  reveal(path: string): void
}

export function registerCore(
  commands: CommandRegistry,
  links: LinkRegistry,
  search: SearchRegistry,
  logger: Logger,
  info: CoreInfo,
): void {
  commands.register({
    id: 'core.commands',
    title: 'List commands',
    module: 'core',
    readOnly: true,
    help: '앱의 모든 명령 목록. uiOnly가 true인 명령은 도구로 부를 수 없다.',
    args: z.object({}),
    run: () => commands.list(),
  })
  commands.register({
    id: 'search.all',
    title: 'Search everything',
    module: 'search',
    readOnly: true,
    help: '노트와 파일을 한 번에 찾는다. 결과의 link는 krillspace://<종류>/<id> 형식이다.',
    args: z.object({ query: z.string().max(200), limit: z.number().int().min(1).max(100).default(30) }),
    run: (a, ctx) => search.search(a.query, a.limit, ctx.source),
  })
  commands.register({
    id: 'link.resolve',
    title: 'Resolve link',
    module: 'core',
    readOnly: true,
    args: z.object({ link: z.string().max(300) }),
    run: (a) => links.resolve(a.link),
  })
  commands.register({
    id: 'link.backlinks',
    title: 'List backlinks',
    module: 'core',
    readOnly: true,
    help: '이 주소(krillspace://...)를 가리키는 노트의 목록.',
    args: z.object({ link: z.string().max(300) }),
    run: (a) => links.backlinks(a.link),
  })

  // ---- 진단 ----
  commands.register({
    id: 'diag.logs',
    title: 'Query logs',
    module: 'diag',
    readOnly: true,
    help: '앱 로그를 조건으로 찾는다(수준, 모듈, 사건, 오류 코드, 작업 ID). 로그에는 본문, 파일 이름, 경로가 없다.',
    args: z.object({
      level: z.enum(['error', 'warn', 'info', 'debug']).optional(),
      module: z.string().max(40).optional(),
      event: z.string().max(60).optional(),
      code: z.string().max(20).optional(),
      opId: z.string().max(40).optional(),
      note: z.string().max(64).optional(),
      limit: z.number().int().min(1).max(2000).default(200),
    }),
    run: (a) => logger.query(a),
  })
  commands.register({
    id: 'diag.recentErrors',
    title: 'Recent errors',
    module: 'diag',
    readOnly: true,
    help: '최근 경고와 오류. 각 줄의 code를 diag_explainCode에 넘기면 뜻과 확인할 것을 알 수 있다.',
    args: z.object({ limit: z.number().int().min(1).max(500).default(50) }),
    run: (a) => logger.query({ level: 'warn', limit: a.limit }),
  })
  commands.register({
    id: 'diag.explainCode',
    title: 'Explain error code',
    module: 'diag',
    readOnly: true,
    help: '오류 코드(예: NOTE-0005)의 뜻, 생기는 조건, 확인할 것.',
    args: z.object({ code: z.string().max(20) }),
    run: (a) => (isErrorCode(a.code) ? { code: a.code, known: true, ...CODES[a.code], user: codeText(a.code, CODES[a.code].user) } : { code: a.code.slice(0, 20), known: false }),
  })
  commands.register({
    id: 'diag.summary',
    title: 'Diagnostic info',
    module: 'diag',
    readOnly: true,
    help: '앱 상태 요약: 버전, OS, 노트 수, 파일 검색 도구, AI 연동 상태, 최근 오류.',
    args: z.object({}),
    run: () => ({
      ...info.summary(),
      runId: logger.runId,
      debugModules: logger.debugList(),
      recentErrors: logger.query({ level: 'warn', limit: 30 }),
    }),
  })
  commands.register({
    id: 'diag.bundle',
    title: 'Create diagnostic bundle',
    module: 'diag',
    readOnly: false,
    palette: true,
    args: z.object({}),
    run: (_a, ctx) => {
      const r = makeBundle({ dir: info.bundleDir, logger, summary: info.summary(), settings: info.settings() })
      logger.module('diag').info('diag.bundle.created', { opId: ctx.opId, bytes: r.bytes, count: r.entries.length })
      return r
    },
  })
  commands.register({
    id: 'diag.revealBundle',
    title: 'Show diagnostic bundle in folder',
    module: 'diag',
    readOnly: true,
    // 파일 관리자를 띄운다. 화면에서 사용자가 누를 때만 쓴다
    uiOnly: true,
    args: z.object({ file: z.string().max(60) }),
    run: (a) => {
      // 이름 모양이 맞는 묶음만 연다. 다른 경로를 열게 하지 않는다
      if (!isBundleName(a.file)) throw new AppError('CORE-0002', { command: 'diag.revealBundle', issues: [{ path: 'file', kind: 'invalid_format' }] })
      info.reveal(join(info.bundleDir, a.file))
    },
  })
  commands.register({
    id: 'diag.setDebug',
    title: 'Turn debug logs on or off by module',
    module: 'diag',
    readOnly: false,
    args: z.object({ module: z.string().min(1).max(40), on: z.boolean() }),
    run: (a) => {
      logger.setDebug(a.module, a.on)
      return logger.debugList()
    },
  })
}
