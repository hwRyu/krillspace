// 에이전트 점검: Claude Code가 이 기기에 깔렸는지, 로그인했는지 보이고, 안 됐으면 터미널에 공식 명령을 넣어 준다.
// 앱은 Claude Code와 연계한다. 예전 판에서 다른 명령으로 바꿔 둔 기기에서만 그 명령 이름을 보인다(설정 창에서 되돌림).
// 설치와 로그인은 앱이 대신하지 않는다: 설치 명령은 터미널에 넣기만 하고(사용자가 Enter), 로그인은 Claude Code가 브라우저를 연다.
// 설정 창(전체)과 작업 탭(문제가 있을 때만 한 줄)에서 쓴다. 열 때마다 새로 본다(--version과 로그인 확인만이라 금방 끝남).

import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentCheck, AgentKind } from '../../shared/api'
import { t } from '../../shared/i18n'
import { cmd } from './api'
import { IconButton } from './Icon'

/** Claude Code의 공식 설치 안내(맥·윈도우·리눅스의 설치 방법과 필요한 것). 브라우저에서 연다 */
export const INSTALL_GUIDE = 'https://code.claude.com/docs/en/setup'
/** Codex CLI의 공식 안내 */
export const CODEX_GUIDE = 'https://developers.openai.com/codex/cli'

/** 알려진 에이전트면 그 이름(화면에 보일 것) */
const known = (r: AgentCheck): string | undefined => (r.claude ? 'Claude Code' : r.codex ? 'Codex' : undefined)

/** 터미널 새 탭에 명령을 넣는다(enter면 실행까지) */
export type TerminalTyper = (req: { code: string; title: string; enter: boolean }) => void

/** 점검 결과. 처음 그릴 때와 에이전트 명령(key)이 바뀔 때 보고, again()으로 새로 본다 */
export function useAgentCheck(onError: (e: unknown) => void, key?: string, agent?: AgentKind): { result: AgentCheck | undefined; busy: boolean; again(): void } {
  const [result, setResult] = useState<AgentCheck | undefined>()
  const [busy, setBusy] = useState(true)
  // 부르는 쪽이 매번 새 함수를 주어도 다시 읽지 않게
  const err = useRef(onError)
  err.current = onError
  const seq = useRef(0)
  const load = useCallback(
    () => {
      const n = ++seq.current
      setBusy(true)
      cmd('agent.check', agent ? { agent } : {}).then(
        (r) => {
          if (n !== seq.current) return
          setResult(r)
          setBusy(false)
        },
        (e) => {
          if (n !== seq.current) return
          setBusy(false)
          err.current(e)
        },
      )
    },
    [agent],
  )
  useEffect(() => load(), [load, key])
  return { result, busy, again: load }
}

/** 점검에서 고칠 것: 없음, 설치, 로그인 */
export function problemOf(r: AgentCheck | undefined): 'none' | 'install' | 'login' {
  if (!r) return 'none'
  if (!r.found) return 'install'
  if ((r.claude || r.codex) && r.loggedIn === false) return 'login'
  return 'none'
}

function Fix({ r, onTerminal }: { r: AgentCheck; onTerminal: TerminalTyper }) {
  const problem = problemOf(r)
  const name = known(r)
  if (problem === 'install' && name && r.install)
    return (
      <>
        <button data-testid="agent-install" onClick={() => onTerminal({ code: r.install!, title: t('Install {name}', { name }), enter: false })}>
          {t('Install in terminal')}
        </button>
        {/* 새 창은 열리지 않고 기본 브라우저로 넘어간다(메인의 setWindowOpenHandler) */}
        <IconButton icon="external" label={t('Open the install guide in your browser')} data-testid="agent-install-guide" onClick={() => window.open(r.codex ? CODEX_GUIDE : INSTALL_GUIDE)} />
      </>
    )
  if (problem === 'login')
    return (
      <button data-testid="agent-login" onClick={() => onTerminal({ code: r.codex ? `${r.command} login` : `${r.command} auth login`, title: t('Sign in to {name}', { name: name ?? r.command }), enter: true })}>
        {t('Sign in')}
      </button>
    )
  return null
}

/** 설정 창 > AI의 "에이전트 점검" */
export function AgentSetup({ command, onTerminal, onError }: { command: string; onTerminal: TerminalTyper; onError(e: unknown): void }) {
  const { result: r, busy, again } = useAgentCheck(onError, command)
  const problem = problemOf(r)
  return (
    <div className="agent-setup" data-testid="agent-setup" data-state={busy ? 'checking' : problem}>
      <div className="dialog-row">
        <span>
          {busy && !r
            ? t('Checking the agent…')
            : !r
              ? t("Couldn't check the agent.")
              : !r.found
                ? known(r)
                  ? t('{name} is not installed on this computer, or it is not on the PATH.', { name: known(r)! })
                  : t('"{command}" is not installed on this computer, or it is not on the PATH.', { command: r.command })
                : known(r)
                  ? r.version
                    ? t('{name} {version} is installed.', { name: known(r)!, version: r.version })
                    : t('{name} is installed.', { name: known(r)! })
                  : r.version
                    ? t('{command} {version} is installed.', { command: r.command, version: r.version })
                    : t('{command} is installed.', { command: r.command })}
          {r?.found && known(r) && r.loggedIn !== undefined && <> {r.loggedIn ? t('Signed in.') : t('Not signed in.')}</>}
        </span>
        <span className="spacer" />
        {r && <Fix r={r} onTerminal={onTerminal} />}
        <IconButton icon="reset" label={t('Check again')} data-testid="agent-check-again" disabled={busy} onClick={again} />
      </div>
      {problem === 'install' && r && known(r) && r.install && (
        <p className="agent-install-command">
          {t('Install command for this computer:')} <code data-testid="agent-install-command">{r.install}</code>
        </p>
      )}
      {problem === 'install' && r?.claude && (
        <p className="faint">
          {t('The install command goes into a new terminal tab. Press Enter there to install, then check again. Claude Code needs a paid Claude plan or an Anthropic Console account.')}
        </p>
      )}
      {problem === 'install' && r?.codex && <p className="faint">{t('The install command goes into a new terminal tab. It needs Node.js (npm). Press Enter there to install, then check again. Codex needs a ChatGPT plan or an OpenAI API key.')}</p>}
      {problem === 'install' && r && !known(r) && <p className="faint">{t('Install that program yourself, or go back to Claude Code below.')}</p>}
      {problem === 'login' && <p className="faint">{t('Signing in opens your browser. When it is done, check again.')}</p>}
    </div>
  )
}

/** 작업 탭 위의 한 줄: 에이전트를 쓸 수 없을 때만 보인다. agent: 지금 대화(또는 새 대화)를 맡을 AI */
export function AgentSetupNotice({ agent, onTerminal, onError }: { agent?: AgentKind; onTerminal: TerminalTyper; onError(e: unknown): void }) {
  const { result: r, again } = useAgentCheck(onError, undefined, agent)
  const problem = problemOf(r)
  if (!r || problem === 'none') return null
  return (
    <div className="agent-setup-notice" data-testid="agent-setup-notice" role="status">
      <span>
        {problem === 'login'
          ? t('{name} is not signed in, so it cannot answer yet.', { name: known(r) ?? r.command })
          : known(r)
            ? t('{name} is not installed, so AI cannot answer yet.', { name: known(r)! })
            : t('The agent ({command}) is not installed, so it cannot answer yet.', { command: r.command })}
      </span>
      <span className="spacer" />
      <Fix r={r} onTerminal={onTerminal} />
      <IconButton icon="reset" label={t('Check again')} onClick={again} />
    </div>
  )
}
