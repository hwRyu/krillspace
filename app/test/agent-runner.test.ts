// 뒤에서 도는 에이전트(agent/runner.ts): Claude Code의 stream-json을 읽어 진행과 답을 모으고, 토큰과 설정 파일을 정리한다
import { EventEmitter } from 'node:events'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { AgentRun } from '../src/shared/api'
import { AgentRunner, PLAN_NOTE, applyCodexLine, applyLine, authFailed, codexArgs, isClaude, isCodex, type AgentLaunch, type AgentLimit } from '../src/main/agent/runner'
import { makeLogger, tmp } from './helpers'

class FakeProc extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new PassThrough()
  killed = false
  input = ''
  constructor() {
    super()
    this.stdin.on('data', (c: Buffer) => (this.input += c.toString()))
  }
  kill() {
    this.killed = true
  }
  line(o: unknown) {
    this.stdout.write(JSON.stringify(o) + '\n')
  }
  async end(code: number | null) {
    await new Promise((r) => setTimeout(r, 5))
    this.emit('close', code)
  }
}

function setup(command = 'claude', limit?: () => AgentLimit) {
  const dir = tmp()
  const logs = join(dir, 'logs')
  const procs: FakeProc[] = []
  const launches: AgentLaunch[] = []
  const changed: AgentRun[] = []
  const revoked: string[] = []
  const runner = new AgentRunner({
    command: () => command,
    spawn: (l) => {
      launches.push(l)
      const p = new FakeProc()
      procs.push(p)
      return p
    },
    mcp: (run) => ({ url: 'http://127.0.0.1:5555/mcp', token: `tok-${run}` }),
    revoke: (run) => revoked.push(run),
    env: () => ({ PATH: '/usr/bin' }),
    cwd: () => dir,
    tmpDir: join(dir, 'agent-runs'),
    log: makeLogger(logs).module('agent'),
    changed: (r) => changed.push(r),
    ...(limit ? { limit } : {}),
  })
  const logText = () => readdirSync(logs).map((f) => readFileSync(join(logs, f), 'utf8')).join('')
  return { runner, procs, launches, changed, revoked, logText, dir }
}

const wait = () => new Promise((r) => setTimeout(r, 10))

describe('뒤에서 도는 에이전트', () => {
  it('Claude Code: 맡길 글은 표준 입력으로, 앱 도구는 이 실행만의 토큰으로 주고, 도구·답·대화 ID를 모은 뒤 정리한다', async () => {
    const t = setup()
    const run = t.runner.start('question', "비밀 질문 it's $HOME", '❓ 질문')
    const l = t.launches[0]
    expect(l.words).toEqual(['claude'])
    expect(l.args.slice(0, 4)).toEqual(['-p', '--output-format', 'stream-json', '--verbose'])
    expect(l.args).toContain('--allowedTools')
    // 허락 범위 밖의 도구(파일 쓰기 등)는 앱의 승인 창으로 묻는다
    expect(l.args[l.args.indexOf('--permission-prompt-tool') + 1]).toBe('mcp__krillspace__agent_permission')
    expect(l.args).not.toContain("비밀 질문 it's $HOME") // 인자에는 맡길 글이 없다
    const config = l.args[l.args.indexOf('--mcp-config') + 1]
    expect(JSON.parse(readFileSync(config, 'utf8')).mcpServers.krillspace).toEqual({ type: 'http', url: 'http://127.0.0.1:5555/mcp', headers: { Authorization: `Bearer tok-${run.id}` } })
    if (process.platform !== 'win32') expect(statSync(config).mode & 0o777).toBe(0o600)
    await wait()
    expect(t.procs[0].input).toBe("비밀 질문 it's $HOME")

    const p = t.procs[0]
    p.line({ type: 'system', subtype: 'init', session_id: 'abc-123' })
    p.stdout.write('경고 같은 형식 밖의 줄\n')
    p.line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__krillspace__search_all', input: {} }] } })
    p.line({ type: 'assistant', message: { content: [{ type: 'text', text: '찾는 중' }, { type: 'tool_use', name: 'Read', input: {} }] } })
    await wait()
    expect(t.changed.at(-1)).toMatchObject({ state: 'running', steps: ['search_all', 'Read'], answer: '찾는 중' })
    p.line({ type: 'result', subtype: 'success', is_error: false, result: '답: 예산은 100 krillspace://note/abc' })
    await p.end(0)

    const done = t.runner.list()[0]
    expect(done).toMatchObject({ state: 'done', answer: '답: 예산은 100 krillspace://note/abc', session: 'abc-123', steps: ['search_all', 'Read'] })
    expect(existsSync(config)).toBe(false)
    expect(t.revoked).toEqual([run.id])
    expect(p.killed).toBe(true)
    const log = t.logText()
    expect(log).toContain('agent.finished')
    expect(log).not.toContain('비밀')
    expect(log).not.toContain('예산')
  })

  it('대화의 모드: 계획만은 plan 모드와 계획을 답으로 쓰라는 말, 묻지 않고는 bypassPermissions. 보통은 넘기지 않는다', async () => {
    const t = setup()
    const plan = t.runner.start('task', '정리해 줘', '🤖 t', undefined, { thread: '0123456789ab', ask: '정리해 줘', mode: 'plan' })
    expect(plan.mode).toBe('plan')
    expect(t.runner.modeOf(plan.id)).toBe('plan')
    const a = t.launches[0].args
    expect(a.slice(a.indexOf('--permission-mode'), a.indexOf('--permission-mode') + 2)).toEqual(['--permission-mode', 'plan'])
    await wait()
    expect(t.procs[0].input).toBe(`정리해 줘\n\n${PLAN_NOTE}`)
    const by = t.runner.start('task', '고쳐 줘', '🤖 t', undefined, { mode: 'bypass' })
    const b = t.launches[1].args
    expect(b.slice(b.indexOf('--permission-mode'), b.indexOf('--permission-mode') + 2)).toEqual(['--permission-mode', 'bypassPermissions'])
    expect(by.mode).toBe('bypass')
    const plain = t.runner.start('task', '보통', '🤖 t', undefined, { mode: 'default' })
    expect(t.launches[2].args).not.toContain('--permission-mode')
    expect(plain.mode).toBeUndefined()
    expect(t.runner.modeOf(plain.id)).toBe('default')
    await wait()
    expect(t.procs[2].input).toBe('보통')
    expect(t.logText()).toContain('"mode":"plan"')
  })

  it('로그인이 풀린 오류 글은 AGENT-0030으로 알아본다', () => {
    expect(authFailed('Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth access token has been revoked."}}')).toBe(true)
    expect(authFailed('Invalid API key · Please run /login')).toBe(true)
    expect(authFailed('Please log in')).toBe(false)
    expect(authFailed(undefined)).toBe(false)
  })
  it('에이전트가 오류를 알리면 AGENT-0003, 답 없이 끝나면 AGENT-0001(프로그램 이름과 종료 코드만 남김)', async () => {
    const a = setup()
    a.runner.start('task', 'x', 'a')
    a.procs[0].line({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Please log in' })
    await a.procs[0].end(1)
    expect(a.runner.list()[0]).toMatchObject({ state: 'failed', answer: 'Please log in', error: { code: 'AGENT-0003' } })
    // 로그인이 풀린 경우는 고칠 방법을 알려 주는 AGENT-0030
    a.runner.start('task', 'y', 'a2')
    a.procs[1].line({ type: 'result', subtype: 'success', is_error: true, result: 'Failed to authenticate. API Error: 401 authentication_error' })
    await a.procs[1].end(1)
    expect(a.runner.list().find((r) => r.answer.startsWith('Failed'))).toMatchObject({ state: 'failed', error: { code: 'AGENT-0030' } })

    const b = setup('/opt/bin/claude --model opus')
    b.runner.start('task', 'x', 'b')
    expect(b.launches[0].words).toEqual(['/opt/bin/claude', '--model', 'opus'])
    await b.procs[0].end(127)
    expect(b.runner.list()[0]).toMatchObject({ state: 'failed', error: { code: 'AGENT-0001', context: { exit: 127, program: 'claude' } } })
    expect(b.logText()).toContain('"code":"AGENT-0001"')
  })

  it('Claude Code가 아닌 명령은 맡길 글을 인자로 주고 출력을 그대로 답으로 본다', async () => {
    const t = setup('aider --yes')
    t.runner.start('question', '질문', 'q')
    expect(t.launches[0]).toMatchObject({ words: ['aider', '--yes'], args: ['질문'] })
    t.procs[0].stdout.write('평범한 답\n')
    await t.procs[0].end(0)
    expect(t.runner.list()[0]).toMatchObject({ state: 'done', answer: '평범한 답' })
    expect(isClaude(['claude'])).toBe(true)
    expect(isClaude(['C:\\tools\\claude.cmd'])).toBe(true)
    expect(isClaude(['claudette'])).toBe(false)
  })

  it('멈추면 프로세스를 끝내고 토큰을 거둔다. 모르는 실행은 AGENT-0004. 제한 시간을 넘으면 AGENT-0002', async () => {
    const t = setup()
    const r = t.runner.start('task', 'x', 'a')
    t.runner.stop(r.id)
    expect(t.procs[0].killed).toBe(true)
    expect(t.runner.list()[0].state).toBe('stopped')
    expect(t.revoked).toEqual([r.id])
    // 멈춘 뒤 늦게 온 끝 알림은 상태를 바꾸지 않는다
    await t.procs[0].end(143)
    expect(t.runner.list()[0].state).toBe('stopped')
    expect(() => t.runner.stop('ffffffffffff')).toThrow(expect.objectContaining({ code: 'AGENT-0004' }))
    t.runner.remove(r.id)
    expect(t.runner.list()).toEqual([])

    vi.useFakeTimers()
    try {
      const s = setup()
      s.runner.start('task', 'x', 'slow')
      vi.advanceTimersByTime(20 * 60_000 + 60_000)
      expect(s.runner.list()[0]).toMatchObject({ state: 'failed', error: { code: 'AGENT-0002' } })
      expect(s.procs[0].killed).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('긴 작업 제한: 기본은 진행이 20분 없을 때만, 설정에 따라 전체 시간으로 끊거나 끊지 않는다', async () => {
    vi.useFakeTimers()
    const tick = (p: FakeProc) => p.line({ type: 'assistant', message: { content: [{ type: 'text', text: '.' }] } })
    try {
      // 기본(진행이 없을 때만 20분): 10분마다 진행이 있으면 1시간이 지나도 돈다(예전에는 15분에 멈췄다)
      const s = setup()
      s.runner.start('task', 'x', 'long')
      for (let i = 0; i < 6; i++) {
        tick(s.procs[0])
        await vi.advanceTimersByTimeAsync(10 * 60_000)
      }
      expect(s.runner.list()[0].state).toBe('running')
      await vi.advanceTimersByTimeAsync(20 * 60_000)
      expect(s.runner.list()[0]).toMatchObject({ state: 'failed', error: { code: 'AGENT-0002' } })

      // 기준은 볼 때마다 읽는다: 전체 30분이면 진행이 있어도 30분에 AGENT-0032
      let limit: AgentLimit = { mode: 'total', min: 30 }
      const u = setup(undefined, () => limit)
      u.runner.start('task', 'x', 'total')
      for (let i = 0; i < 4; i++) {
        tick(u.procs[0])
        await vi.advanceTimersByTimeAsync(5 * 60_000)
      }
      expect(u.runner.list()[0].state).toBe('running')
      await vi.advanceTimersByTimeAsync(11 * 60_000)
      expect(u.runner.list()[0]).toMatchObject({ state: 'failed', error: { code: 'AGENT-0032' } })
      expect(u.procs[0].killed).toBe(true)

      // 끊지 않기: 진행이 없어도 하루가 지나도 돈다
      limit = { mode: 'off', min: 1 }
      const w = setup(undefined, () => limit)
      w.runner.start('task', 'x', 'off')
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
      expect(w.runner.list()[0].state).toBe('running')
      // 도는 중에 바꾸면 따른다
      limit = { mode: 'idle', min: 5 }
      await vi.advanceTimersByTimeAsync(60_000)
      expect(w.runner.list()[0]).toMatchObject({ state: 'failed', error: { code: 'AGENT-0002' } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('stream-json 줄 읽기: 형식 밖의 줄과 이상한 대화 ID는 무시한다', () => {
    const run: AgentRun = { id: 'x', kind: 'question', title: 't', state: 'running', startedAt: 0, steps: [], answer: '' }
    expect(applyLine(run, 'not json')).toBe(false)
    expect(applyLine(run, '123')).toBe(false)
    applyLine(run, JSON.stringify({ type: 'system', session_id: '../../etc; rm -rf' }))
    expect(run.session).toBeUndefined()
    expect(applyLine(run, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '   ' }] } }))).toBe(false)
  })
})

describe('Codex CLI', () => {
  it('codex exec --json으로 띄우고, 앱 MCP 서버는 -c로, 토큰은 환경 변수로 준다(명령줄에 토큰 없음)', async () => {
    const a = setup('codex')
    a.runner.start('task', '할 일', 'c', undefined, { system: '팀 지침', access: 'edit', model: 'gpt-5-codex' })
    const l = a.launches[0]
    expect(l.words).toEqual(['codex'])
    expect(l.args.slice(0, 6)).toEqual(['exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-c'])
    expect(l.args).toContain('mcp_servers.krillspace.url="http://127.0.0.1:5555/mcp"')
    expect(l.args.at(-1)).toBe('-')
    expect(l.args.join(' ')).not.toContain('tok-')
    expect(l.env['KRILLSPACE_MCP_TOKEN']).toMatch(/^tok-/)
    expect(a.procs[0].input).toBe('팀 지침\n\n---\n\n할 일')
    a.procs[0].line({ type: 'thread.started', thread_id: '0199a213-81c0-7800-8aa1-bbab2a035a53' })
    a.procs[0].line({ type: 'item.started', item: { id: 'i1', type: 'mcp_tool_call', server: 'krillspace', tool: 'notes_search', status: 'in_progress' } })
    a.procs[0].line({ type: 'item.started', item: { id: 'i2', type: 'command_execution', command: 'ls', status: 'in_progress' } })
    a.procs[0].line({ type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: '끝났습니다' } })
    a.procs[0].line({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })
    await a.procs[0].end(0)
    expect(a.runner.list()[0]).toMatchObject({ state: 'done', answer: '끝났습니다', steps: ['notes_search', 'Bash'], session: '0199a213-81c0-7800-8aa1-bbab2a035a53' })
  })

  it('대화의 모드: 계획만은 읽기만 되는 샌드박스, 묻지 않고는 승인·샌드박스를 끈다', () => {
    expect(codexArgs({ access: 'full', mode: 'plan' }).join(' ')).toContain('--sandbox read-only -c approval_policy="never"')
    const bypass = codexArgs({ access: 'app', mode: 'bypass' })
    expect(bypass).toContain('--dangerously-bypass-approvals-and-sandbox')
    expect(bypass).not.toContain('--sandbox')
    expect(bypass.join(' ')).not.toContain('approval_policy')
    expect(codexArgs({ access: 'edit', mode: 'default' }).join(' ')).toContain('--sandbox workspace-write')
  })

  it('이어 받기는 resume <ID>, 실패는 오류 코드로', () => {
    expect(isCodex(['C:\\npm\\codex.cmd'])).toBe(true)
    expect(isCodex(['claude'])).toBe(false)
    const args = codexArgs({ resume: 'abc-1', access: 'full', addDirs: ['/x'] })
    expect(args.slice(-3)).toEqual(['resume', 'abc-1', '-'])
    expect(args).toContain('danger-full-access')
    expect(codexArgs({ resume: '../x; rm' })).not.toContain('resume')
    expect(codexArgs({ mcpUrl: 'http://evil.example/mcp' }).join(' ')).not.toContain('evil')
    const run = { id: 'r', kind: 'task', title: 't', state: 'running', startedAt: 0, steps: [], answer: '' } as AgentRun
    applyCodexLine(run, JSON.stringify({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } }))
    expect(run).toMatchObject({ state: 'failed', error: { code: 'AGENT-0030' } })
    const run2 = { id: 'r', kind: 'task', title: 't', state: 'running', startedAt: 0, steps: [], answer: '' } as AgentRun
    applyCodexLine(run2, JSON.stringify({ type: 'error', message: 'stream disconnected' }))
    expect(run2).toMatchObject({ state: 'failed', answer: 'stream disconnected', error: { code: 'AGENT-0003' } })
  })
})
