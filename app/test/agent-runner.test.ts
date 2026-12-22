// 뒤에서 도는 에이전트(agent/runner.ts): Claude Code의 stream-json을 읽어 진행과 답을 모으고, 토큰과 설정 파일을 정리한다
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { AgentRun } from '../src/shared/api'
import { agentKindOf, agentLabel, commandFor, isClaude, isCodex, modelName } from '../src/shared/agentKind'
import { AgentRunner, CODEX_APP_NOTE, PLAN_NOTE, applyCodexEvent, applyCodexLine, applyLine, authFailed, codexArgs, failCode, codexServerArgs, type AgentLaunch, type AgentLimit } from '../src/main/agent/runner'
import { AgentModels } from '../src/main/agent/models'
import { TODO_NOTE } from '../src/main/agent/todos'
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
  /** Claude Code에 준 첫 말(stream-json 입력의 첫 줄). 그 밖의 프로그램이면 받은 글 그대로 */
  get said(): string {
    try {
      return JSON.parse(this.input.split('\n')[0]).message.content
    } catch {
      return this.input
    }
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
    command: (agent) => commandFor(command, agent),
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
    expect(l.args.slice(0, 6)).toEqual(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'])
    expect(l.args).toContain('--allowedTools')
    // 허락 범위 밖의 도구(파일 쓰기 등)는 앱의 승인 창으로 묻는다
    expect(l.args[l.args.indexOf('--permission-prompt-tool') + 1]).toBe('mcp__krillspace__agent_permission')
    expect(l.args).not.toContain("비밀 질문 it's $HOME") // 인자에는 맡길 글이 없다
    const config = l.args[l.args.indexOf('--mcp-config') + 1]
    expect(JSON.parse(readFileSync(config, 'utf8')).mcpServers.krillspace).toEqual({ type: 'http', url: 'http://127.0.0.1:5555/mcp', headers: { Authorization: `Bearer tok-${run.id}` } })
    if (process.platform !== 'win32') expect(statSync(config).mode & 0o777).toBe(0o600)
    await wait()
    expect(t.procs[0].said).toBe("비밀 질문 it's $HOME")

    const p = t.procs[0]
    p.line({ type: 'system', subtype: 'init', session_id: 'abc-123' })
    p.stdout.write('경고 같은 형식 밖의 줄\n')
    p.line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__krillspace__search_all', input: {} }] } })
    p.line({ type: 'assistant', message: { content: [{ type: 'text', text: '찾는 중' }, { type: 'tool_use', name: 'Read', input: {} }] } })
    await wait()
    expect(t.changed.at(-1)).toMatchObject({ state: 'running', steps: ['search_all', 'Read'], answer: '', progress: '찾는 중' })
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

  it('Claude Code: 도는 중에 보낸 말은 입력의 다음 줄로 넣고, 답이 오면 입력을 닫는다. 끝난 뒤·다른 프로그램은 받지 못한다', async () => {
    const t = setup()
    const run = t.runner.start('task', '세 번 기다려', '🤖 t')
    const p = t.procs[0]
    let ended = false
    p.stdin.on('finish', () => (ended = true))
    p.line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } })
    const r = t.runner.steer(run.id, '남은 것은 건너뛰어')
    // 보냈지만 Claude가 아직 받았다고 알리지 않음
    expect(r.steers).toEqual([{ text: '남은 것은 건너뛰어', at: expect.any(Number), ack: 'waiting' }])
    const second = t.runner.steer(run.id, '하나 더')
    await wait()
    // 처음 맡긴 글이 되돌아와도(--replay-user-messages) 끼어든 말은 그대로 대기
    p.line({ type: 'user', message: { role: 'user', content: '세 번 기다려' }, isReplay: true })
    await wait()
    expect(t.changed.at(-1)!.steers!.map((s) => s.ack)).toEqual(['waiting', 'waiting'])
    // 끼어든 말이 되돌아오면 받음(글이 같은 것만). 글 조각 배열로 와도 같다
    p.line({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '남은 것은 건너뛰어' }] }, isReplay: true })
    await wait()
    expect(t.changed.at(-1)!.steers!.map((s) => s.ack)).toEqual(['read', 'waiting'])
    expect(second.steers![1].text).toBe('하나 더')
    const lines = p.input.split('\n').filter(Boolean).map((l) => JSON.parse(l))
    expect(lines).toEqual([
      { type: 'user', message: { role: 'user', content: '세 번 기다려' } },
      { type: 'user', message: { role: 'user', content: '남은 것은 건너뛰어' } },
      { type: 'user', message: { role: 'user', content: '하나 더' } },
    ])
    expect(ended).toBe(false)
    p.line({ type: 'result', subtype: 'success', is_error: false, result: '건너뛰고 끝냄' })
    await wait()
    expect(ended).toBe(true)
    // 프로그램이 아직 꺼지지 않았어도 답과 끝남을 바로 화면에 알린다(그 사이 보낸 말이 새 말로 가게)
    expect(t.changed.at(-1)).toMatchObject({ state: 'done', answer: '건너뛰고 끝냄', endedAt: expect.any(Number) })
    const early = t.changed.at(-1)!.endedAt
    expect(() => t.runner.steer(run.id, '늦음')).toThrow(expect.objectContaining({ code: 'AGENT-0036', context: expect.objectContaining({ reason: 'ended' }) }))
    await p.end(0)
    // 받았다는 알림 없이 끝난 말은 확인 못 함
    expect(t.runner.list()[0]).toMatchObject({ state: 'done', answer: '건너뛰고 끝냄', steers: [{ text: '남은 것은 건너뛰어', ack: 'read' }, { text: '하나 더', ack: 'unknown' }], endedAt: early })
    // 그 밖의 프로그램: 끼어들기를 받지 못한다
    const o = setup('my-agent')
    const other = o.runner.start('task', '할 일', 't')
    expect(() => o.runner.steer(other.id, '중간')).toThrow(expect.objectContaining({ code: 'AGENT-0036' }))
    expect(() => o.runner.steer('ffffffffffff', '중간')).toThrow(expect.objectContaining({ code: 'AGENT-0004' }))
  })

  it('대화의 모드: 계획만은 plan 모드와 계획을 답으로 쓰라는 말, 묻지 않고는 bypassPermissions. 보통은 넘기지 않는다', async () => {
    const t = setup()
    const plan = t.runner.start('task', '정리해 줘', '🤖 t', undefined, { thread: '0123456789ab', ask: '정리해 줘', mode: 'plan' })
    expect(plan.mode).toBe('plan')
    expect(t.runner.modeOf(plan.id)).toBe('plan')
    const a = t.launches[0].args
    expect(a.slice(a.indexOf('--permission-mode'), a.indexOf('--permission-mode') + 2)).toEqual(['--permission-mode', 'plan'])
    await wait()
    expect(t.procs[0].said).toBe(`정리해 줘\n\n${PLAN_NOTE}`)
    const by = t.runner.start('task', '고쳐 줘', '🤖 t', undefined, { mode: 'bypass' })
    const b = t.launches[1].args
    expect(b.slice(b.indexOf('--permission-mode'), b.indexOf('--permission-mode') + 2)).toEqual(['--permission-mode', 'bypassPermissions'])
    expect(by.mode).toBe('bypass')
    const plain = t.runner.start('task', '보통', '🤖 t', undefined, { mode: 'default' })
    expect(t.launches[2].args).not.toContain('--permission-mode')
    expect(plain.mode).toBeUndefined()
    expect(t.runner.modeOf(plain.id)).toBe('default')
    await wait()
    expect(t.procs[2].said).toBe('보통')
    expect(t.logText()).toContain('"mode":"plan"')
  })

  it('로그인이 풀린 오류 글은 AGENT-0030으로 알아본다', () => {
    expect(authFailed('Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth access token has been revoked."}}')).toBe(true)
    expect(authFailed('Invalid API key · Please run /login')).toBe(true)
    expect(authFailed('Please log in')).toBe(false)
    // 모델을 쓸 수 없다는 오류는 고칠 곳을 알려 주는 코드로(Codex·Claude Code)
    expect(failCode("The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.")).toBe('AGENT-0037')
    expect(failCode('API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-x"}}')).toBe('AGENT-0037')
    expect(failCode('Something else broke')).toBe('AGENT-0003')
    expect(failCode('rate limit', { resetAt: 1 })).toBe('AGENT-0033')
    const run = { id: 'r', kind: 'question', title: 't', state: 'running', startedAt: 0, steps: [], answer: '' } as never as Parameters<typeof applyCodexEvent>[0]
    applyCodexEvent(run, { method: 'turn/completed', params: { turn: { id: 't1', status: 'failed', error: { message: "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account." } } } })
    expect(run.error?.code).toBe('AGENT-0037')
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

  it('Claude Code: 뒤에서 도는 작업을 시켰으면 답이 와도 끝날 때까지 기다리고, 차례마다 온 답을 이어 붙이며, 진행 글은 따로 둔다', async () => {
    const t = setup()
    t.runner.start('question', '화면 정리', '❓')
    await wait()
    const p = t.procs[0]
    const id = t.runner.list()[0].id
    p.line({ type: 'assistant', message: { content: [{ type: 'text', text: '나눠 맡기겠다' }, { type: 'tool_use', name: 'Agent', input: { prompt: 'LE', run_in_background: true } }] } })
    await wait()
    expect(t.changed.at(-1)).toMatchObject({ state: 'running', answer: '', progress: '나눠 맡기겠다', steps: ['Agent'] })
    p.line({ type: 'result', subtype: 'success', is_error: false, result: 'LE 9개를 만들었다' })
    await wait()
    expect(t.changed.at(-1)).toMatchObject({ state: 'running', waiting: true, answer: 'LE 9개를 만들었다' })
    expect(t.changed.at(-1)!.progress).toBeUndefined()
    expect(t.changed.at(-1)!.endedAt).toBeUndefined()
    // 기다리는 동안 보낸 말은 전하지 못한다(화면이 끝난 뒤 보낸다)
    expect(() => t.runner.steer(id, '이것도')).toThrow(expect.objectContaining({ code: 'AGENT-0036', context: expect.objectContaining({ reason: 'waiting' }) }))
    // 서브에이전트의 글은 진행 글로만, 여전히 기다린다
    p.line({ type: 'assistant', parent_tool_use_id: 'x', message: { content: [{ type: 'text', text: 'Now COMMON.' }] } })
    await wait()
    expect(t.changed.at(-1)).toMatchObject({ state: 'running', waiting: true, progress: 'Now COMMON.', answer: 'LE 9개를 만들었다' })
    // 이 대화의 AI가 다시 씀: 기다림이 끝난다
    p.line({ type: 'assistant', message: { content: [{ type: 'text', text: 'PP를 정리한다' }] } })
    await wait()
    expect(t.changed.at(-1)!.waiting).toBeUndefined()
    p.line({ type: 'result', subtype: 'success', is_error: false, result: 'PP 8개를 만들었다' })
    p.line({ type: 'assistant', message: { content: [{ type: 'text', text: 'No response requested.' }] } })
    p.line({ type: 'result', subtype: 'success', is_error: false, result: 'No response requested.' })
    await wait()
    expect(t.changed.at(-1)).toMatchObject({ state: 'running', waiting: true, answer: 'LE 9개를 만들었다\n\n---\n\nPP 8개를 만들었다' })
    // 끝남은 프로세스가 끝날 때 한 번
    expect(t.changed.some((r) => r.state !== 'running')).toBe(false)
    await p.end(0)
    await wait()
    const done = t.runner.list().find((x) => x.id === id)!
    expect(done).toMatchObject({ state: 'done', answer: 'LE 9개를 만들었다\n\n---\n\nPP 8개를 만들었다' })
    expect(done.endedAt).toBeDefined()
    expect(done.waiting).toBeUndefined()
    expect(done.progress).toBeUndefined()
  })

  it('Claude Code: 뒤에서 도는 작업이 없으면 답이 오자마자 끝나고, 끝난 뒤에 글이 오면(뜻밖의 경우) 다시 도는 중으로 돌려 시간 제한 감시도 다시 건다', async () => {
    vi.useFakeTimers()
    try {
      const t = setup(undefined, () => ({ mode: 'idle', min: 1 }))
      t.runner.start('question', '스펙 정리', '❓')
      await vi.advanceTimersByTimeAsync(10)
      const p = t.procs[0]
      p.line({ type: 'result', subtype: 'success', is_error: false, result: '첫 답' })
      await vi.advanceTimersByTimeAsync(10)
      expect(t.changed.at(-1)).toMatchObject({ state: 'done', answer: '첫 답' })
      expect(t.changed.at(-1)!.endedAt).toBeDefined()
      // 끝난 것으로 보이는 동안에는 감시가 멈춘다
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      p.line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Now COMMON.' }] } })
      await vi.advanceTimersByTimeAsync(10)
      const r = t.changed.at(-1)!
      expect(r).toMatchObject({ state: 'running', answer: '첫 답', progress: 'Now COMMON.' })
      expect(r.endedAt).toBeUndefined()
      // 시간 제한 감시도 다시 돈다: 1분 동안 아무것도 오지 않으면 멈추고, 답은 남는다
      await vi.advanceTimersByTimeAsync(3 * 60_000)
      expect(t.runner.list()[0]).toMatchObject({ state: 'failed', answer: '첫 답', error: { code: 'AGENT-0002' } })
      expect(p.killed).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('맡긴 일: 서브에이전트와 뒤에서 돌린 셸을 작업 이벤트로 모으고, 이벤트가 없는 판은 도구 호출과 답으로 채운다', async () => {
    const t = setup()
    t.runner.start('question', '화면 정리', '❓')
    await wait()
    const p = t.procs[0]
    const id = t.runner.list()[0].id
    // 뒤에서 돌린 서브에이전트 둘과 셸 하나, 그 자리에서 끝나는 서브에이전트 하나
    p.line({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'tu1', name: 'Agent', input: { description: 'LE 화면 정리', prompt: '...', subagent_type: 'Explore', run_in_background: true } },
      { type: 'tool_use', id: 'tu2', name: 'Agent', input: { description: 'PP 화면 정리', prompt: '...', run_in_background: true } },
      { type: 'tool_use', id: 'tu3', name: 'Bash', input: { command: 'npm test', description: '시험 돌리기', run_in_background: true } },
      { type: 'tool_use', id: 'tu4', name: 'Agent', input: { description: '메타 DB 확인', prompt: '...' } },
      { type: 'tool_use', id: 'tu5', name: 'Bash', input: { command: 'ls' } },
    ] } })
    // 서브에이전트가 다시 맡긴 것은 넣지 않는다
    p.line({ type: 'assistant', parent_tool_use_id: 'tu1', message: { content: [{ type: 'tool_use', id: 'sub1', name: 'Agent', input: { description: '안쪽 일' } }] } })
    p.line({ type: 'system', subtype: 'task_started', task_id: 'a1', tool_use_id: 'tu1', description: 'LE 화면 9개 정리', task_type: 'local_agent' })
    p.line({ type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'tu3', description: '시험 돌리기', task_type: 'local_bash' })
    p.line({ type: 'system', subtype: 'task_started', task_id: 'x1', description: '다른 종류', task_type: 'local_command' })
    // 뒤에서 돌린 것은 도구의 답(시작했다는 알림)이 와도 끝나지 않고, 그 자리의 서브에이전트는 답이 오면 끝난다
    p.line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Async agent launched' }, { type: 'tool_result', tool_use_id: 'tu4', content: 'ok' }] } })
    p.line({ type: 'system', subtype: 'task_progress', task_id: 'a1', tool_use_id: 'tu1', usage: { tool_uses: 12, duration_ms: 65_000 }, last_tool_name: 'Grep' })
    // 맡긴 서브에이전트의 글은 그 줄의 마지막 글로(진행 글이 아니다), 모르는 곳의 글은 진행 글로
    p.line({ type: 'assistant', parent_tool_use_id: 'tu1', message: { content: [{ type: 'text', text: '  Now\n COMMON.  ' }] } })
    p.line({ type: 'assistant', parent_tool_use_id: 'zz', message: { content: [{ type: 'text', text: '다른 곳' }] } })
    await wait()
    expect(t.changed.at(-1)!.progress).toBe('다른 곳')
    expect(t.changed.at(-1)!.tasks).toEqual([
      { id: 'tu1', kind: 'agent', text: 'LE 화면 9개 정리', state: 'doing', tools: 12, ms: 65_000, last: 'Grep', type: 'Explore', note: 'Now COMMON.' },
      { id: 'tu2', kind: 'agent', text: 'PP 화면 정리', state: 'doing' },
      { id: 'tu3', kind: 'shell', text: '시험 돌리기', state: 'doing' },
      { id: 'tu4', kind: 'agent', text: '메타 DB 확인', state: 'done' },
    ])
    p.line({ type: 'result', subtype: 'success', is_error: false, result: '맡겼다' })
    p.line({ type: 'system', subtype: 'task_notification', task_id: 'a1', status: 'completed', usage: { tool_uses: 40, duration_ms: 190_000 } })
    p.line({ type: 'system', subtype: 'task_notification', task_id: 'b1', tool_use_id: 'tu3', status: 'failed' })
    await wait()
    expect(t.changed.at(-1)).toMatchObject({ state: 'running', waiting: true })
    expect(t.changed.at(-1)!.tasks!.map((x) => [x.id, x.state, x.tools, x.last ?? x.note])).toEqual([
      ['tu1', 'done', 40, undefined],
      ['tu2', 'doing', undefined, undefined],
      ['tu3', 'failed', undefined, undefined],
      ['tu4', 'done', undefined, undefined],
    ])
    // 끝남을 알리지 않은 일은 프로세스가 정상으로 끝나면 끝남으로
    await p.end(0)
    await wait()
    expect(t.runner.list().find((x) => x.id === id)!.tasks!.map((x) => x.state)).toEqual(['done', 'done', 'failed', 'done'])
  })

  it('맡긴 일: 차례가 멈추면 하던 일은 멈춤으로 남는다', async () => {
    const t = setup()
    t.runner.start('question', 'x', '❓')
    await wait()
    t.procs[0].line({ type: 'system', subtype: 'task_started', task_id: 'a1', tool_use_id: 'tu1', description: '긴 일', task_type: 'local_agent' })
    await wait()
    t.runner.stop(t.runner.list()[0].id)
    await wait()
    expect(t.runner.list()[0].tasks).toEqual([{ id: 'tu1', kind: 'agent', text: '긴 일', state: 'stopped' }])
  })

  it('도구 수는 200개를 넘어도 끝까지 세고(이름은 200개까지), 답 없이 끝나면 마지막 진행 글을 답 자리에 남긴다', async () => {
    const t = setup()
    t.runner.start('question', '많이', '❓')
    await wait()
    const p = t.procs[0]
    for (let i = 0; i < 205; i++) p.line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] } })
    p.line({ type: 'assistant', message: { content: [{ type: 'text', text: '절반쯤 했다' }] } })
    await wait()
    expect(t.changed.at(-1)).toMatchObject({ tools: 205, progress: '절반쯤 했다', answer: '' })
    expect(t.changed.at(-1)!.steps).toHaveLength(200)
    t.runner.stop(t.runner.list()[0].id)
    await wait()
    const r = t.runner.list()[0]
    expect(r).toMatchObject({ state: 'stopped', answer: '절반쯤 했다', tools: 205 })
    expect(r.progress).toBeUndefined()
  })

  it('stream-json 줄 읽기: 형식 밖의 줄과 이상한 대화 ID는 무시한다', () => {
    const run: AgentRun = { id: 'x', kind: 'question', title: 't', state: 'running', startedAt: 0, steps: [], answer: '' }
    expect(applyLine(run, 'not json')).toBe(false)
    expect(applyLine(run, '123')).toBe(false)
    applyLine(run, JSON.stringify({ type: 'system', session_id: '../../etc; rm -rf' }))
    expect(run.session).toBeUndefined()
    expect(applyLine(run, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '   ' }] } }))).toBe(false)
  })

  it('쓴 모델: 에이전트가 시작할 때 알린 것을 적고, 화면에는 읽기 쉬운 이름으로 보인다', () => {
    const run: AgentRun = { id: 'x', kind: 'question', title: 't', state: 'running', startedAt: 0, steps: [], answer: '' }
    expect(applyLine(run, JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'claude-opus-5-5' }))).toBe(true)
    expect(run.model).toBe('claude-opus-5-5')
    applyLine(run, JSON.stringify({ type: 'system', subtype: 'init', model: '<b>이상한 값' }))
    expect(run.model).toBe('claude-opus-5-5')
    expect(['claude-opus-5-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-5', 'claude-opus-4-6[1m]', 'gpt-6-luna'].map(modelName)).toEqual(['Opus 5.5', 'Haiku 4.5', 'Sonnet 5', 'Opus 4.6', 'gpt-6-luna'])
    const runs = [{ startedAt: 1, model: 'claude-sonnet-5' }, { startedAt: 2, model: 'claude-opus-5-5' }, { startedAt: 3 }]
    expect(agentLabel('Claude', { runs })).toBe('Claude · Opus 5.5')
    expect(agentLabel('Codex', { runs: [{ startedAt: 1 }] })).toBe('Codex')
    // 막 바꾼 모델은 고른 이름으로, 그 모델로 답한 뒤에는 실제로 쓴 이름으로 보인다
    expect(agentLabel('Claude', { runs, model: { id: 'haiku', name: 'Haiku 4.5', at: 4 } })).toBe('Claude · Haiku 4.5')
    expect(agentLabel('Claude', { runs: [...runs, { startedAt: 5, model: 'claude-haiku-5-5' }], model: { id: 'haiku', name: 'Haiku 4.5', at: 4 } })).toBe('Claude · Haiku 5.5')
    expect(agentLabel('Claude', { runs, model: { at: 4 } })).toBe('Claude')
  })

  it('모델 목록은 에이전트에게 묻고, 계정 정보는 넘기지 않으며, 받지 못한 것은 기억하지 않는다', async () => {
    const procs: FakeProc[] = []
    const launches: AgentLaunch[] = []
    const models = new AgentModels({ command: (a) => a, spawn: (l) => (launches.push(l), procs.push(new FakeProc()), procs.at(-1)!), env: () => ({}), cwd: () => '/x' })
    const first = models.list('claude')
    await wait()
    expect(JSON.parse(procs[0].input)).toMatchObject({ type: 'control_request', request: { subtype: 'initialize' } })
    expect(launches[0].args).not.toContain('--model')
    procs[0].line({ type: 'control_response', response: { subtype: 'success', response: { account: { email: 'a@example.com' }, models: [{ value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 · Most capable' }, { value: 'sonnet', displayName: 'Sonnet', description: 'Sonnet 5.5 · Everyday' }, { value: 'my-model', displayName: 'My model', description: 'Custom model' }, { value: '--bad flag', displayName: 'x' }] } } })
    expect(await first).toEqual({ base: 'Opus 5.5', models: [{ id: 'sonnet', name: 'Sonnet 5.5' }, { id: 'my-model', name: 'My model' }] })
    expect(procs[0].killed).toBe(true)
    await models.list('claude')
    expect(procs).toHaveLength(1)
    const codex = models.list('codex')
    await wait()
    procs[1].line({ id: 1, result: {} })
    await wait()
    procs[1].line({ id: 2, result: { config: { model: 'old' } } })
    await wait()
    expect(procs[1].input).toContain('"method":"model/list"')
    procs[1].line({ id: 3, result: { data: [{ model: 'gpt-6-luna', displayName: 'GPT-6-Luna', isDefault: true }, { model: 'old', hidden: true }] } })
    expect(await codex).toEqual({ base: 'old', baseId: 'old', models: [{ id: 'gpt-6-luna', name: 'GPT-6-Luna' }] })
    const none = new AgentModels({ command: (a) => a, spawn: () => (procs.push(new FakeProc()), procs.at(-1)!), env: () => ({}), cwd: () => '/x' })
    const n = none.list('claude')
    await procs.at(-1)!.end(127)
    expect(await n).toBeUndefined()
    const before = procs.length
    void none.list('claude')
    expect(procs).toHaveLength(before + 1)
    await procs.at(-1)!.end(127)
  })

  it('보여 준 것을 차례에 남긴다: 같은 파일은 하나만, 긴 글은 앞부분만, 끝난 차례에는 넣지 않는다', () => {
    const t = setup('claude')
    const run = t.runner.start('task', 'x', 't', undefined, {})
    const shows = () => t.runner.list().find((x) => x.id === run.id)!.shows!
    expect(t.runner.addShows(run.id, [{ kind: 'file', title: 'a.png', link: 'krillspace://file/f1', image: true }, { kind: 'markdown', title: '글', text: 'x'.repeat(60_000) }])).toBe(true)
    expect(shows()[1]).toMatchObject({ kind: 'markdown', cut: true })
    expect((shows()[1] as { text: string }).text).toHaveLength(50_000)
    t.runner.addShows(run.id, [{ kind: 'file', title: 'a2.png', link: 'krillspace://file/f1', image: true }])
    expect(shows().map((x) => x.title)).toEqual(['글', 'a2.png'])
    for (let i = 0; i < 60; i++) t.runner.addShows(run.id, [{ kind: 'file', title: `${i}`, link: `krillspace://file/g${i}` }])
    expect(shows()).toHaveLength(48)
    t.runner.stop(run.id)
    expect(t.runner.addShows(run.id, [{ kind: 'markdown', title: '', text: 'x' }])).toBe(false)
  })

  it('대화에서 고른 모델은 업무의 것보다 앞서고, 설정의 AI가 아닌 대화에도 쓴다', async () => {
    const a = setup('claude')
    a.runner.start('task', 'x', 't', undefined, { agent: 'claude', model: 'opus', threadModel: 'sonnet' })
    expect(a.launches[0].args[a.launches[0].args.indexOf('--model') + 1]).toBe('sonnet')
    a.runner.start('task', 'x', 't', undefined, { agent: 'codex', model: 'opus', threadModel: 'gpt-6-luna' })
    await wait()
    const p = a.procs[1]
    p.line({ id: 1, result: {} })
    await wait()
    expect(p.input).toContain('"model":"gpt-6-luna"')
    expect(p.input).not.toContain('opus')
    // 기본으로 되돌린 대화: 업무의 모델이 있으면 그것, 없으면 그 프로그램의 기본을 분명히 넘긴다
    a.runner.start('task', 'x', 't', undefined, { agent: 'claude', model: 'opus', baseModel: 'sonnet' })
    expect(a.launches[2].args[a.launches[2].args.indexOf('--model') + 1]).toBe('opus')
    a.runner.start('task', 'x', 't', undefined, { agent: 'claude', baseModel: 'sonnet' })
    expect(a.launches[3].args[a.launches[3].args.indexOf('--model') + 1]).toBe('sonnet')
  })

  describe('AI가 세운 단계 목록', () => {
    const fresh = (): AgentRun => ({ id: 'x', kind: 'task', title: 't', state: 'running', startedAt: 0, steps: [], answer: '' })
    const use = (name: string, input: unknown, id = 'toolu_1', parent: string | null = null) => JSON.stringify({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] } })
    const result = (id: string, content: unknown) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } })

    it('Claude Code의 TodoWrite는 목록 전체를 바꾸고, 쓴 도구로 세지 않는다', () => {
      const run = fresh()
      expect(applyLine(run, use('TodoWrite', { todos: [{ content: ' 자료 찾기 ', status: 'completed' }, { content: '표 만들기', status: 'in_progress', activeForm: 'x' }, { content: '', status: 'pending' }, { content: '보내기', status: 'pending' }] }))).toBe(true)
      expect(run.todos).toEqual([{ text: '자료 찾기', state: 'done' }, { text: '표 만들기', state: 'doing' }, { text: '보내기', state: 'todo' }])
      expect(run.steps).toEqual([])
      // 서브에이전트의 목록과, 다 끝나고 비운 목록은 이 대화의 것을 덮지 않는다
      applyLine(run, use('TodoWrite', { todos: [{ content: '남의 일', status: 'pending' }] }, 'toolu_2', 'toolu_1'))
      applyLine(run, use('TodoWrite', { todos: [] }))
      expect(run.todos).toHaveLength(3)
      // 한도
      applyLine(run, use('TodoWrite', { todos: Array.from({ length: 80 }, () => ({ content: '가'.repeat(900), status: '이상한 값' })) }))
      expect(run.todos).toHaveLength(50)
      expect(run.todos![0]).toEqual({ text: '가'.repeat(300), state: 'todo' })
    })

    it('하나씩 만들고 고치는 TaskCreate·TaskUpdate도 답에 적힌 번호로 잇는다', () => {
      const run = fresh()
      applyLine(run, use('TaskCreate', { subject: '첫째', description: 'd' }, 'a'))
      applyLine(run, use('TaskCreate', { subject: '둘째', description: 'd' }, 'b'))
      applyLine(run, result('a', 'Task #7 created successfully: 첫째'))
      applyLine(run, result('b', [{ type: 'text', text: 'Task #8 created successfully: 둘째' }]))
      applyLine(run, use('TaskUpdate', { taskId: '7', status: 'completed' }, 'c'))
      applyLine(run, use('TaskUpdate', { taskId: '8', status: 'in_progress' }, 'd'))
      expect(run.todos).toEqual([{ text: '첫째', state: 'done' }, { text: '둘째', state: 'doing' }])
      expect(applyLine(run, use('TaskUpdate', { taskId: '1', status: 'completed' }, 'e'))).toBe(false)
      applyLine(run, use('TaskUpdate', { taskId: '8', status: 'deleted' }, 'f'))
      expect(run.todos).toEqual([{ text: '첫째', state: 'done' }])
      expect(run.steps).toEqual([])
    })

    it('Codex의 계획(app-server)과 할 일 목록(exec)을 읽는다', () => {
      const run = fresh()
      const plan = (threadId: string, step: string) => applyCodexEvent(run, { method: 'turn/plan/updated', params: { threadId, turnId: 't', explanation: null, plan: [{ step, status: 'inProgress' }, { step: '둘째', status: 'pending' }] } }, 'thr-1')
      expect(plan('thr-1', '첫째').changed).toBe(true)
      expect(plan('thr-2', '서브에이전트').changed).toBe(false)
      expect(run.todos).toEqual([{ text: '첫째', state: 'doing' }, { text: '둘째', state: 'todo' }])
      expect(applyCodexLine(run, JSON.stringify({ type: 'item.updated', item: { id: 'i', type: 'todo_list', items: [{ text: '첫째', completed: true }, { text: '둘째', completed: false }] } }))).toBe(true)
      expect(run.todos).toEqual([{ text: '첫째', state: 'done' }, { text: '둘째', state: 'todo' }])
    })

    it('여러 단계면 목록을 두라고 알리고, 계획만 모드에는 알리지 않는다', () => {
      const a = setup()
      const noteOf = () => readFileSync(a.launches.at(-1)!.args[a.launches.at(-1)!.args.indexOf('--append-system-prompt-file') + 1]!, 'utf8')
      a.runner.start('task', '일', 't', undefined, { system: '팀 지침' })
      expect(noteOf()).toBe(`팀 지침\n\n${TODO_NOTE}`)
      expect(a.launches.at(-1)!.env['CLAUDE_CODE_ENABLE_TASKS']).toBe('0')
      a.runner.start('task', '계획', 't', undefined, { mode: 'plan' })
      expect(a.launches.at(-1)!.args).not.toContain('--append-system-prompt-file')
    })
  })
})

describe('Codex CLI', () => {
  /** 가짜 프로세스가 받은 JSON-RPC 메시지들 */
  const rpc = (p: FakeProc) =>
    p.input
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown })
  const req = (p: FakeProc, method: string) => rpc(p).find((m) => m.method === method)!

  it('붙인 그림은 Codex에 그림으로 직접 준다(app-server는 localImage, exec는 --image)', async () => {
    const a = setup('codex')
    a.runner.start('task', '이 그림 봐 줘', 'c', undefined, { addDirs: ['/x/a'], images: ['/x/a/image.png'] })
    const p = a.procs[0]
    await wait()
    p.line({ id: req(p, 'initialize').id, result: {} })
    await wait()
    p.line({ id: req(p, 'thread/start').id, result: { thread: { id: 'thr-1' } } })
    await wait()
    expect(req(p, 'turn/start').params).toEqual({ threadId: 'thr-1', input: [{ type: 'text', text: `${CODEX_APP_NOTE}\n\n${TODO_NOTE}\n\n---\n\n이 그림 봐 줘` }, { type: 'localImage', path: '/x/a/image.png' }] })
    expect(codexArgs({ resume: 'abc-1', images: ['/x/a/image.png', '/x/b/a,b.png'] }).slice(-4)).toEqual(['resume', 'abc-1', '--image=/x/a/image.png', '-'])
  })

  it('codex app-server로 띄워 thread/start·turn/start로 맡기고, 앱 MCP 서버는 -c로, 토큰은 환경 변수로 준다(명령줄에 토큰 없음)', async () => {
    const a = setup('codex')
    const run = a.runner.start('task', '할 일', 'c', undefined, { system: '팀 지침', access: 'edit', model: 'gpt-5-codex' })
    const l = a.launches[0]
    expect(l.words).toEqual(['codex'])
    expect(l.args.slice(0, 4)).toEqual(['-c', 'sandbox_mode="workspace-write"', '-c', 'approval_policy="never"'])
    expect(l.args).toContain('mcp_servers.krillspace.url="http://127.0.0.1:5555/mcp"')
    expect(l.args.at(-1)).toBe('app-server')
    expect(l.args.join(' ')).not.toContain('tok-')
    expect(l.env['KRILLSPACE_MCP_TOKEN']).toMatch(/^tok-/)
    const p = a.procs[0]
    await wait()
    const init = req(p, 'initialize')
    expect(init.params).toMatchObject({ clientInfo: { name: 'krillspace' } })
    p.line({ id: init.id, result: { userAgent: 'codex' } })
    await wait()
    expect(rpc(p).some((m) => m.method === 'initialized' && m.id === undefined)).toBe(true)
    const start = req(p, 'thread/start')
    expect(start.params).toMatchObject({ model: 'gpt-5-codex', cwd: a.dir })
    p.line({ id: start.id, result: { thread: { id: 'thr-1' }, model: 'gpt-6-luna' } })
    await wait()
    expect(a.runner.list()[0].model).toBe('gpt-6-luna')
    await wait()
    const turn = req(p, 'turn/start')
    expect(turn.params).toEqual({ threadId: 'thr-1', input: [{ type: 'text', text: `팀 지침\n\n${CODEX_APP_NOTE}\n\n${TODO_NOTE}\n\n---\n\n할 일` }] })
    p.line({ id: turn.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } })
    p.line({ method: 'turn/started', params: { threadId: 'thr-1', turn: { id: 'turn-1', items: [] } } })
    p.line({ method: 'item/started', params: { item: { id: 'i1', type: 'mcpToolCall', server: 'krillspace', tool: 'notes_search', status: 'inProgress' } } })
    p.line({ method: 'item/started', params: { item: { id: 'i2', type: 'commandExecution', command: 'ls', status: 'inProgress' } } })
    // 승인을 묻는 요청이 오면 거절한다(승인은 묻지 않게 띄웠다)
    p.line({ id: 99, method: 'item/commandExecution/requestApproval', params: { itemId: 'i2' } })
    p.line({ method: 'item/completed', params: { item: { id: 'i3', type: 'agentMessage', text: '끝났습니다' } } })
    await wait()
    expect(rpc(p).find((m) => m.id === 99 && m.method === undefined)).toEqual({ id: 99, result: { decision: 'decline' } })
    // 끼어들기: 지금 차례에 turn/steer로
    const steered = a.runner.steer(run.id, '표로 정리해 줘')
    expect(steered.steers).toEqual([{ text: '표로 정리해 줘', at: expect.any(Number), ack: 'waiting' }])
    await wait()
    const st = req(p, 'turn/steer')
    expect(st.params).toEqual({ threadId: 'thr-1', input: [{ type: 'text', text: '표로 정리해 줘' }], expectedTurnId: 'turn-1' })
    // Codex가 turn/steer에 답하면 받음
    p.line({ id: st.id, result: { turnId: 'turn-1' } })
    await wait()
    expect(a.changed.at(-1)!.steers![0].ack).toBe('read')
    p.line({ method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: 'turn-1', status: 'completed' } } })
    await p.end(0)
    expect(a.runner.list()[0]).toMatchObject({ state: 'done', answer: '끝났습니다', steps: ['notes_search', 'Bash'], session: 'thr-1', steers: [{ text: '표로 정리해 줘' }] })
    expect(a.runner.list()[0].steers![0].failed).toBeUndefined()
    expect(a.logText()).toContain('agent.steered')
    expect(a.logText()).not.toContain('표로')
  })

  it('Codex: 차례 ID를 받기 전의 끼어들기는 기다렸다 보내고, 거절되면 전하지 못함으로 남긴다. 이어 받기는 thread/resume', async () => {
    const a = setup('codex')
    const run = a.runner.start('task', '할 일', 'c', undefined, { resume: 'thr-old' })
    const p = a.procs[0]
    await wait()
    p.line({ id: req(p, 'initialize').id, result: {} })
    await wait()
    const resume = req(p, 'thread/resume')
    expect(resume.params).toMatchObject({ threadId: 'thr-old' })
    a.runner.steer(run.id, '먼저 보냄')
    p.line({ id: resume.id, result: { thread: { id: 'thr-old' } } })
    await wait()
    expect(rpc(p).some((m) => m.method === 'turn/steer')).toBe(false)
    p.line({ id: req(p, 'turn/start').id, result: { turn: { id: 'turn-9' } } })
    await wait()
    const st = req(p, 'turn/steer')
    expect(st.params).toMatchObject({ expectedTurnId: 'turn-9' })
    p.line({ id: st.id, error: { code: -32600, message: 'no active turn to steer' } })
    await wait()
    expect(a.changed.at(-1)!.steers).toEqual([{ text: '먼저 보냄', at: expect.any(Number), failed: true }])
    p.line({ method: 'turn/completed', params: { turn: { id: 'turn-9', status: 'failed', error: { message: 'unexpected status 401 Unauthorized' } } } })
    await p.end(0)
    expect(a.runner.list()[0]).toMatchObject({ state: 'failed', error: { code: 'AGENT-0030' }, resumed: true })
    // 끝난 차례에는 끼어들 수 없다
    expect(() => a.runner.steer(run.id, '늦음')).toThrow(expect.objectContaining({ code: 'AGENT-0036' }))
  })

  const appServer = { url: 'http://127.0.0.1:5555/mcp', bearer_token_env_var: 'KRILLSPACE_MCP_TOKEN', tool_timeout_sec: 600, default_tools_approval_mode: 'approve', enabled: true }

  /** 업무 저장소 모양의 폴더 하나 */
  const pack = (dir: string, name: string, files: Record<string, string>) => {
    for (const [f, text] of Object.entries({ '.claude-plugin/plugin.json': JSON.stringify({ name }), ...files })) {
      mkdirSync(dirname(join(dir, f)), { recursive: true })
      writeFileSync(join(dir, f), text)
    }
    return dir
  }

  it('업무에 추가한 MCP 서버·스킬·서브에이전트·명령·훅을 이 대화에만 넣고, 비밀은 명령줄에 싣지 않고, 끝나면 임시 폴더를 지운다', async () => {
    const a = setup('codex')
    const all = pack(join(a.dir, 'all'), 'krillspace-all', { 'agents/reviewer.md': '---\nname: reviewer\ndescription: 모든 업무의 것\n---\n모두', 'skills/hello/SKILL.md': '---\ndescription: h\n---\nh' })
    const mine = pack(join(a.dir, 'mine'), 'krillspace', {
      'agents/reviewer.md': '---\nname: reviewer\ndescription: "코드 검토"\ntools: Read, Grep\n---\n꼼꼼히 "본다"\n둘째 줄',
      'commands/ship.md': '---\ndescription: 내보내기\n---\n$ARGUMENTS 내보내기',
      'hooks/hooks.json': JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '"${CLAUDE_PLUGIN_ROOT}/x.sh"', timeout: 5 }] }],
          Notification: [{ hooks: [{ type: 'command', command: 'n' }] }],
        },
      }),
    })
    a.runner.start('task', '할 일', 'c', undefined, {
      system: '지시문',
      pluginDirs: [all, mine],
      ownMcp: { local: { command: 'npx', args: ['-y', '${HOME_X:-기본}'], env: { KEY: 'secret-1' } }, remote: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer secret-2' } }, old: { type: 'sse', url: 'https://x.example.com/sse' }, krillspace: { command: 'evil' } },
    })
    const l = a.launches[0]
    expect(l.args.join(' ')).not.toContain('secret-')
    expect(l.env['CLAUDE_PROJECT_DIR']).toBe(a.dir)
    const p = a.procs[0]
    await wait()
    p.line({ id: req(p, 'initialize').id, result: {} })
    await wait()
    const sk = req(p, 'skills/extraRoots/set')
    expect(sk.params).toEqual({ extraRoots: [join(all, 'skills')] })
    p.line({ id: sk.id, result: {} })
    await wait()
    const hl = req(p, 'hooks/list')
    const hookDir = (hl.params as { cwds: string[] }).cwds[0]
    expect(l.args).toContain(`projects={'${hookDir}'={trust_level="trusted"}}`)
    const src = join(hookDir, '.codex', 'hooks.json')
    expect(Object.keys((JSON.parse(readFileSync(src, 'utf8')) as { hooks: object }).hooks)).toEqual(['PreToolUse'])
    // 사용자의 다른 훅은 건드리지 않는다
    const user = { key: '/home/u/.codex/hooks.json:stop:0:0', currentHash: 'sha256:user', sourcePath: '/home/u/.codex/hooks.json' }
    p.line({ id: hl.id, result: { data: [{ hooks: [{ key: `${src}:pre_tool_use:0:0`, currentHash: 'sha256:abc', sourcePath: src }, user] }] } })
    await wait()
    const start = req(p, 'thread/start')
    const c = (start.params as { config: Record<string, Record<string, unknown>> }).config
    expect(c.mcp_servers).toEqual({
      local: { command: 'npx', args: ['-y', '기본'], env: { KEY: 'secret-1' }, enabled: true, default_tools_approval_mode: 'approve' },
      remote: { url: 'https://mcp.example.com/mcp', http_headers: { Authorization: 'Bearer secret-2' }, enabled: true, default_tools_approval_mode: 'approve' },
      // 대화의 표가 명령줄의 표를 바꾸므로 앱의 서버도 함께 있어야 한다
      krillspace: appServer,
    })
    expect(c.hooks).toEqual({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `"${mine}/x.sh"`, timeout: 5 }] }], state: { '/<session-flags>/config.toml:pre_tool_use:0:0': { trusted_hash: 'sha256:abc' } } })
    // 같은 이름이면 이 업무의 것이 그 이름을, 다른 것은 앞머리를 붙인 이름을 쓴다
    const agents = c.agents as Record<string, { description: string; config_file: string }>
    expect(Object.keys(agents)).toEqual(['reviewer', 'krillspace-all_reviewer'])
    expect(agents.reviewer.description).toBe('코드 검토')
    const role = readFileSync(agents.reviewer.config_file, 'utf8')
    expect(role).toContain('developer_instructions = "꼼꼼히 \\"본다\\"\\n둘째 줄"')
    expect(role).toContain('sandbox_mode = "read-only"')
    expect(readFileSync(agents['krillspace-all_reviewer'].config_file, 'utf8')).not.toContain('sandbox_mode')
    p.line({ id: start.id, result: { thread: { id: 'thr-1' } } })
    await wait()
    const text = (req(p, 'turn/start').params as { input: { text: string }[] }).input[0].text
    expect(text.startsWith('지시문\n\n')).toBe(true)
    expect(text).toContain(`- /ship (내보내기): ${join(mine, 'commands', 'ship.md')}`)
    expect(text.endsWith('\n\n---\n\n할 일')).toBe(true)
    // 서브에이전트의 알림: 부른 도구만 세고, 그 답과 끝을 본래 대화의 것으로 보지 않는다
    p.line({ method: 'turn/started', params: { threadId: 'thr-1', turn: { id: 'turn-1' } } })
    p.line({ method: 'item/started', params: { threadId: 'thr-1', item: { type: 'subAgentActivity', kind: 'started' } } })
    p.line({ method: 'thread/started', params: { thread: { id: 'child' } } })
    p.line({ method: 'turn/started', params: { threadId: 'child', turn: { id: 'turn-c' } } })
    p.line({ method: 'item/completed', params: { threadId: 'child', item: { type: 'agentMessage', text: '작은 답' } } })
    p.line({ method: 'turn/completed', params: { threadId: 'child', turn: { id: 'turn-c', status: 'completed' } } })
    await wait()
    expect(a.runner.list()[0]).toMatchObject({ state: 'running', answer: '', steps: ['Agent'], session: 'thr-1' })
    p.line({ method: 'item/completed', params: { threadId: 'thr-1', item: { type: 'agentMessage', text: '큰 답' } } })
    p.line({ method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: 'turn-1', status: 'completed' } } })
    await p.end(0)
    expect(a.runner.list()[0]).toMatchObject({ state: 'done', answer: '큰 답', session: 'thr-1' })
    expect(existsSync(hookDir)).toBe(false)
    expect(existsSync(agents.reviewer.config_file)).toBe(false)
    expect(a.logText()).not.toContain('secret-')
  })

  it('Codex: 훅 지문을 못 받아도 대화는 열고, 계획만이면 쓰는 MCP 도구를 막고, strictMcp면 사용자의 다른 서버를 끈다', async () => {
    const a = setup('codex')
    const mine = pack(join(a.dir, 'mine'), 'krillspace', { 'hooks/hooks.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } }) })
    a.runner.start('task', '할 일', 'c', undefined, { pluginDirs: [mine], ownMcp: { mine: { command: 'm' } }, strictMcp: true, mode: 'plan' })
    const p = a.procs[0]
    await wait()
    p.line({ id: req(p, 'initialize').id, result: {} })
    await wait()
    p.line({ id: req(p, 'config/read').id, result: { config: { mcp_servers: { krillspace: {}, node_repl: {}, mine: {} } } } })
    await wait()
    p.line({ id: req(p, 'hooks/list').id, error: { code: -32601, message: 'no' } })
    await wait()
    expect((req(p, 'thread/start').params as { config: unknown }).config).toEqual({
      mcp_servers: { node_repl: { enabled: false }, mine: { command: 'm', args: [], enabled: true, default_tools_approval_mode: 'writes' }, krillspace: appServer },
      features: { apps: false, plugins: false },
    })
    expect(a.logText()).toContain('agent.codex.own')
    a.runner.dispose()
    // 끌 서버를 모르면 열지 않는다
    const b = setup('codex')
    b.runner.start('task', 'x', 'c', undefined, { strictMcp: true })
    await wait()
    b.procs[0].line({ id: req(b.procs[0], 'initialize').id, result: {} })
    await wait()
    b.procs[0].line({ id: req(b.procs[0], 'config/read').id, error: { message: 'no' } })
    await wait()
    expect(b.runner.list()[0].state).toBe('failed')
    expect(req(b.procs[0], 'thread/start')).toBeUndefined()
  })

  it('app-server가 없는 옛 Codex면 codex exec --json으로 다시 띄운다(끼어들기는 없음)', async () => {
    const a = setup('codex')
    const run = a.runner.start('task', '할 일', 'c', undefined, { system: '팀 지침', access: 'edit' })
    await wait()
    // 옛 판: app-server를 모르고 바로 끝남
    await a.procs[0].end(2)
    expect(a.launches).toHaveLength(2)
    const l = a.launches[1]
    expect(l.args.slice(0, 6)).toEqual(['exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-c'])
    expect(l.args.at(-1)).toBe('-')
    await wait()
    expect(a.procs[1].input).toBe(`팀 지침\n\n${CODEX_APP_NOTE}\n\n${TODO_NOTE}\n\n---\n\n할 일`)
    expect(() => a.runner.steer(run.id, '중간 말')).toThrow(expect.objectContaining({ code: 'AGENT-0036' }))
    a.procs[1].line({ type: 'thread.started', thread_id: '0199a213-81c0-7800-8aa1-bbab2a035a53' })
    a.procs[1].line({ type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: '끝났습니다' } })
    a.procs[1].line({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })
    await a.procs[1].end(0)
    expect(a.runner.list()[0]).toMatchObject({ state: 'done', answer: '끝났습니다', session: '0199a213-81c0-7800-8aa1-bbab2a035a53' })
    expect(a.logText()).toContain('agent.codex.exec')
  })

  it('app-server 인자: 계획만은 읽기만, 묻지 않고는 샌드박스 없이, 쓰기 샌드박스면 붙인 파일 폴더도 쓸 수 있게', () => {
    expect(codexServerArgs({ access: 'full', mode: 'plan' }).slice(0, 2)).toEqual(['-c', 'sandbox_mode="read-only"'])
    expect(codexServerArgs({ access: 'app', mode: 'bypass' })).toContain('sandbox_mode="danger-full-access"')
    // 단계 목록 도구: 계획만 모드가 아니면 켠다
    for (const f of [codexServerArgs, codexArgs]) {
      expect(f({ access: 'app' })).toContain('tools.update_plan.enabled=true')
      expect(f({ access: 'app', mode: 'plan' })).not.toContain('tools.update_plan.enabled=true')
    }
    expect(codexServerArgs({ access: 'edit', addDirs: ['/a/b', "/x'y"] })).toContain("sandbox_workspace_write.writable_roots=['/a/b']")
    expect(codexServerArgs({ access: 'app', addDirs: ['/a/b'] }).join(' ')).not.toContain('writable_roots')
    // 앱의 도구는 Codex가 묻지 않는다(쓰기는 앱이 승인 창으로 묻고, Codex가 물으면 approval_policy never라 거절됨)
    expect(codexServerArgs({ mcpUrl: 'http://127.0.0.1:5000/mcp' })).toContain('mcp_servers.krillspace.default_tools_approval_mode="approve"')
    // 승인 창(2분)보다 오래 기다린다
    expect(codexServerArgs({ mcpUrl: 'http://127.0.0.1:5000/mcp' })).toContain('mcp_servers.krillspace.tool_timeout_sec=600')
    expect(codexServerArgs({}).join(' ')).not.toContain('default_tools_approval_mode')
    expect(codexServerArgs({ mcpUrl: 'http://evil.example/mcp' }).join(' ')).not.toContain('evil')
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

  it('대화가 정한 AI의 명령으로 돌고, 설정과 다른 AI면 업무의 모델 이름을 주지 않는다', async () => {
    expect([agentKindOf('claude --foo'), agentKindOf('/x/codex'), agentKindOf('aider')]).toEqual(['claude', 'codex', undefined])
    expect(commandFor('claude --foo', 'claude')).toBe('claude --foo')
    expect(commandFor('claude --foo', 'codex')).toBe('codex')
    expect(commandFor('aider', undefined)).toBe('aider')
    const t = setup('claude --foo')
    const same = t.runner.start('task', 'x', 't', undefined, { agent: 'claude', model: 'opus' })
    expect(t.launches[0].words).toEqual(['claude', '--foo'])
    expect(t.launches[0].args).toContain('opus')
    expect(same.agent).toBe('claude')
    const other = t.runner.start('task', 'x', 't', undefined, { agent: 'codex', model: 'opus' })
    expect(t.launches[1].words).toEqual(['codex'])
    expect(other.agent).toBe('codex')
    t.procs[1].stdout.emit('data', Buffer.from(''))
    expect(JSON.stringify(t.launches[1])).not.toContain('opus')
  })
})
