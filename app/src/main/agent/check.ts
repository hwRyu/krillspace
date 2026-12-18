// 에이전트 점검: 설정의 에이전트 명령이 이 기기에서 도는지, Claude Code면 로그인했는지 본다(설정 창, 작업 탭의 안내).
// - 실행과 같은 길(로그인 셸, 윈도우는 PATH에서 찾기)로 `<명령> --version`을 띄운다. 모델은 부르지 않는다.
// - Claude Code면 `claude auth status --json`의 loggedIn만 읽는다(계정 이메일, 조직 같은 다른 값은 읽지도 넘기지도 않음).
// - Codex CLI면 `codex login status`가 0으로 끝나는지만 본다(출력은 읽지 않음).
// - 설치·로그인은 앱이 대신하지 않는다. 터미널 탭에 공식 명령을 넣어 주고 사용자가 실행한다(화면 쪽).

import type { AgentCheck } from '../../shared/api'
import type { AgentLaunch, SpawnedAgent } from './runner'
import { isClaude, isCodex } from '../../shared/agentKind'

const LIMIT_MS = 20_000
const MAX_OUT = 64 * 1024

export interface AgentCheckDeps {
  command(): string
  spawn(l: AgentLaunch): SpawnedAgent
  env(): Record<string, string>
  cwd(): string
}

interface Ran {
  /** 프로그램을 찾지 못함(ENOENT, 셸의 127) */
  missing: boolean
  code: number | null
  out: string
}

function run(d: AgentCheckDeps, words: string[], args: string[], ms: number): Promise<Ran> {
  return new Promise((resolve) => {
    let out = ''
    let done = false
    const finish = (r: Ran) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(r)
    }
    let proc: SpawnedAgent
    try {
      proc = d.spawn({ words, args, env: d.env(), cwd: d.cwd() })
    } catch (e) {
      return finish({ missing: (e as NodeJS.ErrnoException).code === 'ENOENT', code: null, out: '' })
    }
    const timer = setTimeout(() => {
      try {
        proc.kill()
      } catch {
        /* 이미 끝남 */
      }
      finish({ missing: false, code: null, out })
    }, ms)
    proc.stdin.end()
    proc.stdout.on('data', (c: Buffer | string) => {
      if (out.length < MAX_OUT) out += c.toString()
    })
    proc.stderr.on('data', () => undefined)
    proc.on('error', (e: NodeJS.ErrnoException) => finish({ missing: e.code === 'ENOENT', code: null, out }))
    proc.on('close', (code) => finish({ missing: code === 127, code, out }))
  })
}

/** `--version`의 첫 줄에서 버전 번호(예: 2.1.121) */
export function versionOf(out: string): string | undefined {
  return /\d+\.\d+(?:\.\d+)?(?:[-.][0-9A-Za-z.]+)?/.exec(out.split(/\r?\n/).find((l) => l.trim()) ?? '')?.[0]?.slice(0, 40)
}

/** `claude auth status --json`에서 로그인 여부만. 읽지 못하면 undefined */
export function loggedInOf(out: string): boolean | undefined {
  const start = out.indexOf('{')
  if (start < 0) return undefined
  try {
    const v = (JSON.parse(out.slice(start)) as { loggedIn?: unknown }).loggedIn
    return typeof v === 'boolean' ? v : undefined
  } catch {
    return undefined
  }
}

export async function checkAgent(d: AgentCheckDeps, ms = LIMIT_MS): Promise<AgentCheck> {
  const command = d.command()
  const words = command.split(/\s+/).filter(Boolean)
  const claude = isClaude(words)
  const codex = !claude && isCodex(words)
  const v = await run(d, words, ['--version'], ms)
  if (v.missing || (v.code !== 0 && !v.out.trim())) return { command, claude, ...(codex ? { codex } : {}), found: false }
  const version = versionOf(v.out)
  if (codex) {
    const st = await run(d, words, ['login', 'status'], ms)
    return { command, claude, codex, found: true, ...(version ? { version } : {}), ...(st.code === null ? {} : { loggedIn: st.code === 0 }) }
  }
  if (!claude) return { command, claude, found: true, ...(version ? { version } : {}) }
  const a = await run(d, words, ['auth', 'status', '--json'], ms)
  const loggedIn = loggedInOf(a.out)
  return { command, claude, found: true, ...(version ? { version } : {}), ...(loggedIn === undefined ? {} : { loggedIn }) }
}

/** 이 OS(와 터미널 셸)에 맞는 Claude Code 공식 설치 명령(code.claude.com/docs/en/setup). Codex는 npm 패키지(@openai/codex) */
export function installCommand(platform: string, shell: string, codex = false): string {
  if (codex) return 'npm install -g @openai/codex'
  if (platform !== 'win32') return 'curl -fsSL https://claude.ai/install.sh | bash'
  return /(^|[\\/])cmd(\.exe)?$/i.test(shell) ? 'curl -fsSL https://claude.ai/install.cmd -o install.cmd && install.cmd && del install.cmd' : 'irm https://claude.ai/install.ps1 | iex'
}
