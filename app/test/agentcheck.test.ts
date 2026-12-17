/* eslint-disable @typescript-eslint/no-explicit-any */
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { checkAgent, installCommand, loggedInOf, versionOf } from '../src/main/agent/check'
import type { AgentLaunch, SpawnedAgent } from '../src/main/agent/runner'

/** 인자에 따라 정해 둔 출력과 종료 코드로 끝나는 가짜 프로그램. error면 띄우자마자 그 오류 */
function fake(answer: (args: string[]) => { out?: string; code?: number | null; error?: string; hang?: boolean }) {
  const calls: AgentLaunch[] = []
  const spawn = (l: AgentLaunch): SpawnedAgent => {
    calls.push(l)
    const ev = new EventEmitter()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const a = answer(l.args)
    setTimeout(() => {
      if (a.error) return void ev.emit('error', Object.assign(new Error(a.error), { code: a.error }))
      if (a.hang) return
      stdout.end(a.out ?? '')
      ev.emit('close', a.code ?? 0)
    }, 1)
    return { stdout, stderr, stdin: new PassThrough(), on: (e: string, fn: (...x: any[]) => void) => void ev.on(e, fn), kill: () => ev.emit('close', null) } as SpawnedAgent
  }
  return { calls, spawn }
}

const deps = (command: string, f: ReturnType<typeof fake>) => ({ command: () => command, spawn: f.spawn, env: () => ({}), cwd: () => '/tmp' })

describe('에이전트 점검', () => {
  it('버전과 로그인 여부만 읽는다', () => {
    expect(versionOf('2.1.121 (Claude Code)\n')).toBe('2.1.121')
    expect(versionOf('\ncodex-cli 0.40.0-beta.1')).toBe('0.40.0-beta.1')
    expect(versionOf('no version')).toBeUndefined()
    expect(loggedInOf('{"loggedIn":true,"email":"x@y"}')).toBe(true)
    expect(loggedInOf('warn\n{"loggedIn":false}')).toBe(false)
    expect(loggedInOf('{"loggedIn":"yes"}')).toBeUndefined()
    expect(loggedInOf('not json')).toBeUndefined()
  })

  it('Claude Code면 --version과 auth status를 보고, 이메일 같은 다른 값은 넘기지 않는다', async () => {
    const f = fake((args) => (args[0] === '--version' ? { out: '2.1.121 (Claude Code)\n' } : { out: '{"loggedIn":false,"email":"secret@example.com"}' }))
    const r = await checkAgent(deps('claude', f))
    expect(r).toEqual({ command: 'claude', claude: true, found: true, version: '2.1.121', loggedIn: false })
    expect(f.calls.map((c) => c.args)).toEqual([['--version'], ['auth', 'status', '--json']])
    expect(JSON.stringify(r)).not.toContain('secret')
  })

  it('없는 프로그램(셸의 127, ENOENT)은 찾지 못함으로', async () => {
    expect(await checkAgent(deps('claude', fake(() => ({ code: 127 }))))).toEqual({ command: 'claude', claude: true, found: false })
    expect((await checkAgent(deps('/opt/x/claude', fake(() => ({ error: 'ENOENT' }))))).found).toBe(false)
  })

  it('다른 프로그램은 로그인을 묻지 않고, 답이 없으면 시간이 지나 멈춘다', async () => {
    const f = fake(() => ({ out: 'aider 1.2.3' }))
    expect(await checkAgent(deps('aider --yes', f))).toEqual({ command: 'aider --yes', claude: false, found: true, version: '1.2.3' })
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0]!.words).toEqual(['aider', '--yes'])
    const slow = await checkAgent(deps('claude', fake(() => ({ hang: true }))), 30)
    expect(slow.found).toBe(false)
  })

  it('Codex CLI는 codex login status가 0으로 끝나는지로 로그인을 본다', async () => {
    const ok = fake((a) => (a[0] === '--version' ? { out: 'codex-cli 0.98.0' } : { code: 0, out: 'Logged in using ChatGPT' }))
    expect(await checkAgent(deps('codex', ok))).toEqual({ command: 'codex', claude: false, codex: true, found: true, version: '0.98.0', loggedIn: true })
    expect(ok.calls[1]!.args).toEqual(['login', 'status'])
    const no = fake((a) => (a[0] === '--version' ? { out: 'codex-cli 0.98.0' } : { code: 1 }))
    expect((await checkAgent(deps('/usr/local/bin/codex', no))).loggedIn).toBe(false)
    expect(installCommand('win32', 'powershell.exe', true)).toBe('npm install -g @openai/codex')
  })

  it('설치 명령은 OS와 터미널 셸에 맞춘다', () => {
    expect(installCommand('darwin', '/bin/zsh')).toBe('curl -fsSL https://claude.ai/install.sh | bash')
    expect(installCommand('win32', 'powershell.exe')).toBe('irm https://claude.ai/install.ps1 | iex')
    expect(installCommand('win32', 'C:\\Windows\\System32\\cmd.exe')).toContain('install.cmd')
  })
})
