// 업무 대화(agent/threads.ts): AI 탭 입력 칸의 말이 업무마다의 대화에 쌓이고, 에이전트는 앞 차례의 대화 ID로 이어 받는다
import { EventEmitter } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { AgentKind, AgentRun } from '../src/shared/api'
import { CommandRegistry } from '../src/main/core/commands'
import { JsonFile } from '../src/main/core/store'
import { AUTO_RETRY_SLACK_MS, registerAgent } from '../src/main/agent/module'
import { AgentRunner, limitHit, type AgentLaunch } from '../src/main/agent/runner'
import { AgentThreads, MAX_THREADS, type ThreadsFile } from '../src/main/agent/threads'
import { makeLogger, tmp } from './helpers'
import { codeOf } from './sync-helpers'

const secrets = (available = true) => ({
  available: () => available,
  encrypt: (t: string) => Buffer.from(`K1:${t}`).toString('base64'),
  decrypt: (b: string) => {
    const t = Buffer.from(b, 'base64').toString()
    if (!t.startsWith('K1:')) throw new Error('bad key')
    return t.slice(3)
  },
})

function store(file = join(tmp(), 'agent-threads.json'), logger = makeLogger()) {
  const threads = new AgentThreads({ file: new JsonFile<ThreadsFile>(file, () => ({ v: 1 }), logger.module('agent')), secrets: secrets(), log: logger.module('agent') })
  return { threads, file, logger }
}

let seq = 0
const run = (thread: string, o: Partial<AgentRun> = {}): AgentRun => ({
  id: (++seq).toString(16).padStart(12, '0'),
  kind: 'task',
  title: '🤖 t',
  state: 'running',
  startedAt: seq,
  steps: [],
  answer: '',
  thread,
  ask: '말',
  ...o,
})

describe('대화의 모드', () => {
  it('새 대화에서 미리 고른 모드는 첫 말을 보낼 때 그 대화의 것이 되고, 대화마다 따로 바꾼다. 빠른 질의 창의 새 대화는 가져가지 않는다', () => {
    const { threads, logger } = store()
    expect(threads.modeOf('default')).toBe('default')
    threads.setMode('default', 'new', 'plan')
    expect(threads.modeOf('default')).toBe('plan')
    // 빠른 질의 창(새 대화를 따로 만듦)은 앱 창에서 미리 고른 것을 가져가지 않는다
    const quick = threads.begin('default', '', '빠른 질문', 'new')
    expect(threads.modeOf('default', quick.thread)).toBe('default')
    const a = threads.begin('default', '', '계획 세워 줘')
    expect(threads.modeOf('default', a.thread)).toBe('plan')
    expect(threads.get('default')!.mode).toBe('plan')
    expect(threads.modeOf('default')).toBe('default') // 미리 고른 것은 옮겨 갔다
    threads.setMode('default', a.thread, 'bypass')
    expect(threads.modeOf('default', a.thread)).toBe('bypass')
    threads.setMode('default', a.thread, 'default')
    expect(threads.get('default')!.mode).toBeUndefined()
    expect(codeOf(() => threads.setMode('default', 'ffffffffffff', 'plan'))).toBe('AGENT-0004')
    expect(logger.query({ event: 'agent.thread.mode' })).toContainEqual(expect.objectContaining({ mode: 'default', fresh: false }))
  })

  it('모드·한도 카드·단계 목록·대화에서 뺀 MCP 서버가 든 대화도 다시 켜면 그대로 읽는다(예전에는 모양 검사에 걸려 모두 비웠다)', () => {
    const file = join(tmp(), 'agent-threads.json')
    const logger = makeLogger()
    const a = store(file, logger).threads
    a.setMode('default', 'new', 'plan')
    const b = a.begin('default', '', '계획')
    a.record(run(b.thread, { state: 'failed', mode: 'plan', model: 'claude-opus-5-5', limit: { resetAt: 5, auto: true }, todos: [{ text: '찾기', state: 'done' }, { text: '쓰기', state: 'doing' }], shows: [{ kind: 'file', title: 'a.png', link: 'krillspace://file/f1', image: true }, { kind: 'markdown', title: '', text: '표', cut: true }, { kind: 'link', title: '회의', link: 'krillspace://note/n1' }] }))
    a.setPlugins('default', b.thread, { mcpOff: ['c0123', 'shop-db'] })
    a.setMode('0123456789ab', 'new', 'bypass')
    a.setModel('default', b.thread, { id: 'sonnet', name: 'Sonnet 5.5' })
    a.flush()
    const again = store(file, logger).threads
    expect(logger.query({ event: 'agent.threads.invalid' })).toHaveLength(0)
    const th = again.get('default')!
    expect(th.model).toMatchObject({ id: 'sonnet', name: 'Sonnet 5.5' })
    expect(again.modelOf(b.thread)?.id).toBe('sonnet')
    again.setModel('default', b.thread, undefined, undefined, 'gpt-6-luna')
    again.flush()
    const third = store(file, logger).threads.modelOf(b.thread)!
    expect(third).toMatchObject({ base: 'gpt-6-luna' })
    expect(third.id).toBeUndefined()
    expect(th).toMatchObject({ mode: 'plan', plugins: { mcpOff: ['c0123', 'shop-db'] } })
    // 자동 계속(auto)은 앱이 켜져 있는 동안의 예약이라 다시 켜면 꺼진 것으로 읽는다
    expect(th.runs[0].limit?.auto).toBeUndefined()
    expect(th.runs[0]).toMatchObject({ mode: 'plan', model: 'claude-opus-5-5', limit: { resetAt: 5 }, todos: [{ text: '찾기', state: 'done' }, { text: '쓰기', state: 'doing' }] })
    expect(th.runs[0].shows).toHaveLength(3)
    expect(again.modeOf('0123456789ab')).toBe('bypass')
  })
})

describe('대화를 맡을 AI', () => {
  const make = (file: string, base: () => AgentKind | undefined, logger = makeLogger()) => {
    const log = logger.module('agent')
    return new AgentThreads({ file: new JsonFile<ThreadsFile>(file, () => ({ v: 1 }), log), secrets: secrets(), log, agent: base })
  }

  it('새 대화에서 고른 AI는 첫 말을 보낼 때 정해지고, 설정을 바꿔도 그 대화는 같은 AI로 이어진다', () => {
    let base: AgentKind = 'claude'
    const file = join(tmp(), 'agent-threads.json')
    const logger = makeLogger()
    const threads = make(file, () => base, logger)
    expect(threads.newAgent('default')).toEqual({ agent: 'claude', base: 'claude' })
    threads.setNewAgent('default', 'codex')
    expect(threads.newAgent('default').agent).toBe('codex')
    // 빠른 질의 창의 새 대화는 앱 창에서 고른 것을 가져가지 않는다
    expect(threads.begin('default', '', '빠른 질문', 'new').agent).toBe('claude')
    const a = threads.begin('default', '', '첫 말')
    expect(a.agent).toBe('codex')
    expect(threads.newAgent('default').agent).toBe('claude') // 고른 것은 옮겨 갔다
    // 골라 두고 보내지 않은 것: 새 대화를 다시 시작하거나 설정의 AI를 바꾸면 설정의 것으로 돌아온다
    threads.setNewAgent('default', 'codex')
    threads.fresh('default')
    expect(threads.newAgent('default').agent).toBe('claude')
    threads.setNewAgent('default', 'codex')
    base = 'claude'
    threads.resetNewAgent()
    expect(threads.newAgent('default').agent).toBe('claude')
    threads.open('default', a.thread)
    threads.record(run(a.thread, { state: 'done', session: 's1', agent: 'codex' }))
    threads.flush()
    // 다시 켜도, 설정을 바꿔도 그대로
    base = 'claude'
    const again = make(file, () => base, logger)
    expect(logger.query({ event: 'agent.threads.invalid' })).toHaveLength(0)
    expect(again.begin('default', '', '이어서')).toEqual({ thread: a.thread, resume: 's1', agent: 'codex' })
    expect(again.get('default')!.agent).toBe('codex')
    expect(again.list('default')[0].agent).toBe('codex')
    // 있는 대화에 다른 AI를 주어도 바뀌지 않는다
    expect(again.begin('default', '', '또', a.thread, { agent: 'claude' }).agent).toBe('codex')
    // 새 대화는 준 AI로(폰)
    expect(again.begin('default', '', '폰에서', 'new', { agent: 'codex' }).agent).toBe('codex')
    // 폰의 새 대화는 고른 모드로 시작하고, PC에서 미리 고른 모드는 그대로 둔다. 있는 대화의 모드는 바뀌지 않는다
    again.setMode('default', 'new', 'bypass')
    const planned = again.begin('default', '', '계획부터', 'new', { mode: 'plan' })
    expect(again.modeOf('default', planned.thread)).toBe('plan')
    expect(again.modeOf('default')).toBe('bypass')
    again.begin('default', '', '이어서', planned.thread, { mode: 'bypass' })
    expect(again.modeOf('default', planned.thread)).toBe('plan')
    expect(again.modeOf('default', again.begin('default', '', '또 새로', 'new').thread)).toBe('default')
  })

  it('예전 대화는 설정의 AI로 정하고, 예약의 대화는 설정을 따라가며 AI가 바뀌면 앞 대화를 이어 받지 않는다', () => {
    let base: AgentKind | undefined
    const threads = make(join(tmp(), 't.json'), () => base)
    const a = threads.begin('default', '', '예약', 'new')
    expect(a.agent).toBeUndefined()
    threads.record(run(a.thread, { state: 'done', session: 's1' }))
    base = 'claude'
    expect(threads.begin('default', '', '이어서', a.thread)).toEqual({ thread: a.thread, resume: 's1', agent: 'claude' })
    base = 'codex'
    expect(threads.begin('default', '', '사람이 이어서', a.thread)).toEqual({ thread: a.thread, resume: 's1', agent: 'claude' })
    expect(threads.begin('default', '', '예약이 다시', a.thread, { fresh: true })).toEqual({ thread: a.thread, agent: 'codex' })
  })
})

describe('업무 대화', () => {
  it('첫 말에 대화를 만들고, 다음 말은 앞 차례가 남긴 대화 ID로 이어 받는다', () => {
    const { threads } = store()
    const a = threads.begin('default', '', '쇼핑몰 주문 정리해 줘\n자세히')
    expect(a.resume).toBeUndefined()
    const r1 = run(a.thread, { ask: '쇼핑몰 주문 정리해 줘' })
    threads.record(r1)
    expect(codeOf(() => threads.begin('default', '', '또'))).toBe('AGENT-0016') // 답하는 중에는 받지 않는다
    threads.record({ ...r1, state: 'done', session: 'sess-1', answer: '정리했습니다' })
    const b = threads.begin('default', '', '이어서')
    expect(b).toEqual({ thread: a.thread, resume: 'sess-1' })
    const th = threads.get('default')!
    expect(th).toMatchObject({ title: '쇼핑몰 주문 정리해 줘', remembers: true })
    expect(th.runs.map((r) => r.answer)).toEqual(['정리했습니다'])
    // 다른 업무는 다른 대화
    expect(threads.get('0123456789ab')).toBeNull()
  })

  it('업무의 폴더가 바뀌면 새로 시작하고, 이어 받기가 대화 ID 없이 실패하면 다음 말부터 새로 시작한다', () => {
    const { threads } = store()
    const a = threads.begin('default', '/w/a', '첫')
    threads.record(run(a.thread, { state: 'done', session: 's1' }))
    expect(threads.begin('default', '/w/b', '폴더 바뀜').resume).toBeUndefined()
    threads.record(run(a.thread, { state: 'done', session: 's2' }))
    expect(threads.begin('default', '/w/b', '다음').resume).toBe('s2')
    threads.record(run(a.thread, { state: 'failed', resumed: true }))
    expect(threads.begin('default', '/w/b', '또').resume).toBeUndefined()
    expect(threads.get('default')!.remembers).toBe(false)
  })

  it('새 대화를 시작하면 앞 대화는 지난 대화로 남고, 다시 열거나 지울 수 있다', () => {
    const { threads } = store()
    const a = threads.begin('default', '', '첫 대화')
    threads.record(run(a.thread, { state: 'done', session: 's1' }))
    threads.fresh('default')
    expect(threads.get('default')).toBeNull()
    const b = threads.begin('default', '', '둘째 대화')
    expect(b.thread).not.toBe(a.thread)
    expect(b.resume).toBeUndefined()
    threads.record(run(b.thread, { state: 'done' }))
    expect(threads.list('default').map((x) => [x.title, x.current])).toEqual([
      ['둘째 대화', true],
      ['첫 대화', false],
    ])
    threads.open('default', a.thread)
    expect(threads.begin('default', '', '돌아옴')).toEqual({ thread: a.thread, resume: 's1' })
    threads.remove('default', a.thread)
    expect(threads.get('default')).toBeNull()
    expect(threads.list('default').map((x) => x.title)).toEqual(['둘째 대화'])
    expect(codeOf(() => threads.open('default', a.thread))).toBe('AGENT-0004')
  })

  it('대화마다 따로 돈다: 답하는 중에도 새 대화를 시작해 함께 돌리고, 같은 대화에만 더 보내지 못한다', () => {
    const { threads } = store()
    const a = threads.begin('default', '', '김 담당: 로그인 오류')
    const ra = run(a.thread)
    threads.record(ra)
    threads.fresh('default') // 답하는 중이어도 새 대화로 넘어간다
    const b = threads.begin('default', '', '이 담당: 배치 지연')
    expect(b.thread).not.toBe(a.thread)
    threads.record(run(b.thread))
    expect(threads.list('default').map((x) => [x.title, x.running])).toEqual([
      ['이 담당: 배치 지연', true],
      ['김 담당: 로그인 오류', true],
    ])
    threads.open('default', a.thread)
    expect(codeOf(() => threads.begin('default', '', '또'))).toBe('AGENT-0016')
    threads.record({ ...ra, state: 'done', session: 's-a' })
    expect(threads.begin('default', '', '이어서')).toEqual({ thread: a.thread, resume: 's-a' })
  })

  it('이름을 바꾸면 첫 말로 덮지 않고, 완료로 접으면 지금 대화에서 내려와 남으며 다시 말하면 꺼낸다', () => {
    const changed: string[] = []
    const logger = makeLogger()
    const threads = new AgentThreads({ file: new JsonFile<ThreadsFile>(join(tmp(), 't.json'), () => ({ v: 1 }), logger.module('agent')), secrets: secrets(), log: logger.module('agent'), changed: (p) => changed.push(p) })
    const a = threads.begin('default', '', '첫 말')
    const r = run(a.thread)
    threads.record(r)
    threads.rename('default', a.thread, '  A사이트 /  김OO / 배치 지연 ')
    expect(threads.get('default')!.title).toBe('A사이트 / 김OO / 배치 지연')
    expect(codeOf(() => threads.setDone('default', a.thread, true))).toBe('AGENT-0016') // 답하는 중에는 접지 못한다
    threads.record({ ...r, state: 'done', session: 's1' })
    // 보지 않은 사이에 끝난 답은 읽지 않음으로 남고, 화면이 읽으면 지워진다
    expect(threads.list('default')[0]).toMatchObject({ unread: true, running: false, done: false })
    threads.get('default')
    expect(threads.list('default')[0].unread).toBe(false)
    threads.setDone('default', a.thread, true)
    expect(threads.get('default')).toBeNull()
    expect(threads.list('default')[0]).toMatchObject({ done: true, current: false, title: 'A사이트 / 김OO / 배치 지연' })
    threads.open('default', a.thread)
    expect(threads.get('default')).toMatchObject({ done: true })
    expect(threads.begin('default', '', '다시 물음')).toEqual({ thread: a.thread, resume: 's1' })
    expect(threads.get('default')).toMatchObject({ done: false, title: 'A사이트 / 김OO / 배치 지연' })
    expect(changed.length).toBeGreaterThan(5)
    expect(new Set(changed)).toEqual(new Set(['default']))
    expect(JSON.stringify(logger.query({}))).not.toContain('김OO')
  })

  it('고정한 대화는 목록 맨 위에 있고, 대화 수가 넘쳐도 빠지지 않는다. 완료로 접으면 고정이 풀리고, 접어 둔 것을 고정하면 다시 꺼낸다', () => {
    let limit: number | null = 3
    const logger = makeLogger()
    const file = join(tmp(), 't.json')
    const make = () => new AgentThreads({ file: new JsonFile<ThreadsFile>(file, () => ({ v: 1 }), logger.module('agent')), secrets: secrets(), log: logger.module('agent'), limit: () => limit })
    const threads = make()
    const add = (name: string) => {
      const b = threads.begin('default', '', name)
      threads.record(run(b.thread, { state: 'done' }))
      threads.fresh('default')
      return b.thread
    }
    const first = add('대화 0')
    threads.setPinned('default', first, true)
    expect(logger.query({ event: 'agent.thread.pinned' }).at(-1)).toMatchObject({ pinned: true })
    for (let i = 1; i < 6; i++) add(`대화 ${i}`)
    // 가장 오래됐지만 고정해서 남고, 맨 위에 온다
    expect(threads.list('default').map((x) => [x.title, x.pinned])).toEqual([
      ['대화 0', true],
      ['대화 5', false],
      ['대화 4', false],
    ])
    expect(threads.read('default', first)!.pinned).toBe(true)
    // 다시 읽어도 고정이 남는다
    threads.flush()
    expect(make().list('default')[0]).toMatchObject({ title: '대화 0', pinned: true })
    // 완료로 접으면 고정이 풀린다. 접어 둔 것을 고정하면 다시 꺼낸다
    threads.setDone('default', first, true)
    expect(threads.list('default').find((x) => x.id === first)).toMatchObject({ pinned: false, done: true })
    threads.setPinned('default', first, true)
    expect(threads.list('default')[0]).toMatchObject({ id: first, pinned: true, done: false })
    threads.setPinned('default', first, false)
    expect(threads.list('default').map((x) => x.title)[0]).toBe('대화 5')
    limit = null
  })

  it(`업무마다 ${MAX_THREADS}개까지 두고, 완료한 것 중 오래된 것부터 뺀다`, () => {
    const { threads } = store()
    const ids: string[] = []
    for (let i = 0; i < MAX_THREADS + 2; i++) {
      const b = threads.begin('default', '', `대화 ${i}`)
      ids.push(b.thread)
      threads.record(run(b.thread, { state: 'done' }))
      // 5번째 대화만 완료로 접는다: 가장 오래된 0번보다 먼저 빠진다
      if (i === 5) threads.setDone('default', b.thread, true)
      else threads.fresh('default')
    }
    const titles = threads.list('default').map((x) => x.title)
    expect(titles).toHaveLength(MAX_THREADS)
    expect(titles).not.toContain('대화 5')
    expect(titles).not.toContain('대화 0')
    expect(titles).toContain('대화 1')
  })

  it('대화 수는 설정을 따른다: 정한 수를 넘으면 오래된 것부터 지우고, 지우지 않기로 하면 모두 둔다', () => {
    let limit: number | null = 3
    const logger = makeLogger()
    const threads = new AgentThreads({ file: new JsonFile<ThreadsFile>(join(tmp(), 't.json'), () => ({ v: 1 }), logger.module('agent')), secrets: secrets(), log: logger.module('agent'), limit: () => limit })
    const add = (name: string) => {
      const b = threads.begin('default', '', name)
      threads.record(run(b.thread, { state: 'done' }))
      threads.fresh('default')
    }
    for (let i = 0; i < 5; i++) add(`대화 ${i}`)
    expect(threads.list('default').map((x) => x.title)).toEqual(['대화 4', '대화 3', '대화 2'])
    expect(logger.query({ event: 'agent.threads.pruned' }).at(-1)).toMatchObject({ count: 1, limit: 3 })
    // 지우지 않기로 하면 넘어도 그대로 둔다
    limit = null
    for (let i = 5; i < 9; i++) add(`대화 ${i}`)
    expect(threads.list('default')).toHaveLength(7)
    // 다시 켜면 다음 새 대화 때 넘는 만큼 지운다. 직접 지우는 것은 언제든 된다
    limit = 4
    add('대화 9')
    expect(threads.list('default').map((x) => x.title)).toEqual(['대화 9', '대화 8', '대화 7', '대화 6'])
    const last = threads.list('default').at(-1)!
    threads.remove('default', last.id)
    expect(threads.list('default').map((x) => x.title)).toEqual(['대화 9', '대화 8', '대화 7'])
  })

  it('빠른 질의: 지금 대화를 바꾸지 않고 새 대화로 묻거나 고른 대화에 잇고, 읽으면 새 답 표시가 지워진다', () => {
    const { threads } = store()
    const a = threads.begin('default', '', '앱 창에서 보던 대화')
    threads.record(run(a.thread, { state: 'done', session: 's-a' }))
    // 새 대화로: 앱 창의 지금 대화는 그대로다
    const q = threads.begin('default', '', '빠른 질문', 'new')
    expect(q.thread).not.toBe(a.thread)
    expect(q.resume).toBeUndefined()
    const rq = run(q.thread)
    threads.record(rq)
    expect(threads.get('default')!.id).toBe(a.thread)
    expect(codeOf(() => threads.begin('default', '', '또', q.thread))).toBe('AGENT-0016')
    threads.record({ ...rq, state: 'done', session: 's-q', answer: '답' })
    expect(threads.list('default').find((x) => x.id === q.thread)).toMatchObject({ unread: true, current: false })
    expect(threads.where(q.thread)).toEqual({ project: 'default', title: '빠른 질문' })
    // 그 대화를 읽으면(빠른 질의 창) 새 답 표시가 지워지고, 지금 대화는 여전히 그대로다
    expect(threads.read('default', q.thread).runs[0].answer).toBe('답')
    expect(threads.list('default').find((x) => x.id === q.thread)!.unread).toBe(false)
    expect(threads.get('default')!.id).toBe(a.thread)
    // 고른 대화에 잇는다
    expect(threads.begin('default', '', '이어서', q.thread)).toEqual({ thread: q.thread, resume: 's-q' })
    expect(codeOf(() => threads.begin('default', '', '없는 대화', '0123456789ab'))).toBe('AGENT-0004')
    expect(codeOf(() => threads.read('default', '0123456789ab'))).toBe('AGENT-0004')
  })

  it('잠가 저장하고(말·답이 파일에 보이지 않음), 돌던 차례는 멈춘 것으로 읽고, 고친 파일은 비운다(AGENT-0017)', () => {
    const { threads, file, logger } = store()
    const a = threads.begin('default', '', '비밀 주문 목록')
    threads.record(run(a.thread, { state: 'done', ask: '비밀 주문 목록', answer: '주문 3건', session: 's1' }))
    threads.record(run(a.thread, { ask: '두 번째' }))
    threads.flush()
    const raw = readFileSync(file, 'utf8')
    expect(raw).not.toContain('비밀')
    expect(raw).not.toContain('주문 3건')
    const again = store(file).threads.get('default')!
    expect(again.runs.map((r) => r.state)).toEqual(['done', 'stopped'])
    expect(again.remembers).toBe(true)
    writeFileSync(file, JSON.stringify({ v: 1, sealed: 'AAAA' }))
    const bad = store(file, logger).threads
    expect(bad.get('default')).toBeNull()
    expect(logger.query({ event: 'agent.threads.invalid' })[0]).toMatchObject({ code: 'AGENT-0017' })
  })
})

class FakeProc extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new PassThrough()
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
  kill() {}
}

describe('agent.run의 대화', () => {
  it('ask가 있으면 업무 대화의 차례로 돌고, 두 번째 말은 --resume으로 앞 대화를 이어 받는다', async () => {
    const dir = tmp()
    const launches: AgentLaunch[] = []
    const procs: FakeProc[] = []
    const { threads } = store()
    const runner = new AgentRunner({
      command: () => 'claude',
      spawn: (l) => {
        launches.push(l)
        const p = new FakeProc()
        procs.push(p)
        return p
      },
      mcp: () => undefined,
      revoke: () => {},
      env: () => ({}),
      cwd: () => dir,
      tmpDir: join(dir, 'runs'),
      log: makeLogger().module('agent'),
      changed: (r) => threads.record(r),
    })
    const commands = new CommandRegistry(makeLogger())
    const exec = (args: unknown) => commands.execute('agent.run', args, { opId: 'op', source: 'ui' }) as Promise<AgentRun>
    registerAgent(commands, runner, () => ({ projectId: 'default' }), undefined, threads)
    const first = await exec({ kind: 'task', prompt: '긴 지시문', title: '🤖 첫', ask: '첫 말' })
    expect(first).toMatchObject({ thread: expect.any(String), ask: '첫 말' })
    expect(launches[0].args).not.toContain('--resume')
    procs[0].stdout.write(JSON.stringify({ type: 'system', session_id: 'sess-9' }) + '\n')
    procs[0].stdout.write(JSON.stringify({ type: 'result', is_error: false, result: '답' }) + '\n')
    await new Promise((r) => setTimeout(r, 10))
    procs[0].emit('close', 0)
    await exec({ kind: 'task', prompt: '둘째', title: '🤖 둘', ask: '둘째 말' })
    expect(launches[1].args.slice(-2)).toEqual(['--resume', 'sess-9'])
    const th = threads.get('default')!
    expect(th.runs.map((r) => [r.ask, r.resumed ?? false])).toEqual([
      ['첫 말', false],
      ['둘째 말', true],
    ])
    // thread: 'new'면 지금 대화를 두고 새 대화로 돈다(빠른 질의 창)
    const quick = await exec({ kind: 'task', prompt: '지시문', title: '🤖 빠른', ask: '빠른 질문', thread: 'new' })
    expect(quick.thread).not.toBe(first.thread)
    expect(launches.at(-1)!.args).not.toContain('--resume')
    expect(threads.get('default')!.id).toBe(first.thread)
    expect(((await commands.execute('agent.readThread', { project: 'default', id: quick.thread }, { opId: 'op', source: 'ui' })) as { runs: AgentRun[] }).runs).toHaveLength(1)
    // ask가 없으면 대화 밖의 결과 카드
    await exec({ kind: 'task', prompt: '브리핑', title: '오늘' })
    expect(runner.list().find((r) => r.title === '오늘')).toMatchObject({ state: 'running' })
    expect(runner.list().find((r) => r.title === '오늘')!.thread).toBeUndefined()
    expect(threads.get('default')!.runs).toHaveLength(2)
  })

  it('대화의 차례는 그 대화의 모드로 돈다(결과 카드는 늘 보통). 모드는 화면만 바꾼다', async () => {
    const dir = tmp()
    const launches: AgentLaunch[] = []
    const procs: FakeProc[] = []
    const { threads } = store()
    const runner = new AgentRunner({
      command: () => 'claude',
      spawn: (l) => {
        launches.push(l)
        const p = new FakeProc()
        procs.push(p)
        return p
      },
      mcp: () => undefined,
      revoke: () => {},
      env: () => ({}),
      cwd: () => dir,
      tmpDir: join(dir, 'runs'),
      log: makeLogger().module('agent'),
      changed: (r) => threads.record(r),
    })
    const commands = new CommandRegistry(makeLogger())
    const ui = { opId: 'op', source: 'ui' as const }
    registerAgent(commands, runner, () => ({ projectId: 'default' }), undefined, threads)
    // AI 도구가 아니다: AI가 묻지 않고 하는 범위를 스스로 넓히지 못한다
    expect(commands.aiTools().map((x) => x.id)).not.toContain('agent.setThreadMode')
    expect(commands.has('agent.setThreadMode')).toBe(true)
    await commands.execute('agent.setThreadMode', { project: 'default', id: 'new', mode: 'plan' }, ui)
    expect(await commands.execute('agent.threadMode', { project: 'default' }, ui)).toBe('plan')
    const first = (await commands.execute('agent.run', { kind: 'task', prompt: '지시', title: '🤖 첫', ask: '계획 세워 줘' }, ui)) as AgentRun
    expect(first.mode).toBe('plan')
    expect(launches[0].args).toContain('plan')
    procs[0].emit('close', 0)
    await new Promise((r) => setTimeout(r, 10))
    // 이대로 진행: 화면이 보통으로 바꾸고 같은 대화에 보낸다
    await commands.execute('agent.setThreadMode', { project: 'default', id: first.thread, mode: 'default' }, ui)
    const next = (await commands.execute('agent.run', { kind: 'task', prompt: '진행', title: '🤖 둘', ask: '위 계획대로 진행해 줘.' }, ui)) as AgentRun
    expect(next.thread).toBe(first.thread)
    expect(next.mode).toBeUndefined()
    expect(launches[1].args).not.toContain('--permission-mode')
    // 결과 카드(대화 밖)는 대화의 모드와 상관없이 보통
    await commands.execute('agent.setThreadMode', { project: 'default', id: 'new', mode: 'bypass' }, ui)
    await commands.execute('agent.run', { kind: 'task', prompt: '브리핑', title: '오늘' }, ui)
    expect(launches[2].args).not.toContain('--permission-mode')
  })
})

describe('사용 한도에 닿은 차례', () => {
  it('글에서 한도와 풀리는 시각을 읽는다(이 컴퓨터의 시각)', () => {
    const now = new Date(2026, 11, 17, 14, 0).getTime()
    const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo, d, h, mi).getTime()
    expect(limitHit("You've hit your 5-hour limit · resets 6:20pm (Asia/Seoul)", now)).toEqual({ resetAt: at(2026, 11, 17, 18, 20) })
    // 이미 지난 시각이면 다음 날
    expect(limitHit("You've hit your limit · resets 9am", now)).toEqual({ resetAt: at(2026, 11, 18, 9) })
    expect(limitHit("You've hit your weekly limit · resets Dec 20, 3pm", now)).toEqual({ resetAt: at(2026, 11, 20, 15) })
    expect(limitHit("You've hit your weekly limit · resets Jan 2 at 12am", now)).toEqual({ resetAt: at(2027, 0, 2, 0) })
    expect(limitHit("You've hit your usage limit. Upgrade to Pro or try again at 6:20 PM.", now)).toEqual({ resetAt: at(2026, 11, 17, 18, 20) })
    // 한도이지만 시각을 모름
    expect(limitHit('Claude AI usage limit reached', now)).toEqual({})
    expect(limitHit("You've hit your limit · resets tomorrow", now)).toEqual({})
    // 한도가 아님
    expect(limitHit('API Error: 500 Internal server error', now)).toBeUndefined()
    expect(limitHit(undefined, now)).toBeUndefined()
  })

  it('한도 카드: 다시 시도는 같은 말을 같은 대화에 다시 보내고, 자동 계속을 켜면 풀린 뒤에 보낸다. 끄면 보내지 않는다', async () => {
    const dir = tmp()
    const launches: AgentLaunch[] = []
    const procs: FakeProc[] = []
    const { threads } = store()
    const runner = new AgentRunner({
      command: () => 'claude',
      spawn: (l) => {
        launches.push(l)
        const p = new FakeProc()
        procs.push(p)
        return p
      },
      mcp: () => undefined,
      revoke: () => {},
      env: () => ({}),
      cwd: () => dir,
      tmpDir: join(dir, 'runs'),
      log: makeLogger().module('agent'),
      changed: (r) => threads.record(r),
    })
    const commands = new CommandRegistry(makeLogger())
    const exec = <T>(id: string, args: unknown) => commands.execute(id, args, { opId: 'op', source: 'ui' }) as Promise<T>
    registerAgent(commands, runner, () => ({ projectId: 'default' }), undefined, threads)
    const hit = async (i: number, fake = false) => {
      procs[i].stdout.write(JSON.stringify({ type: 'system', session_id: 'sess-1' }) + '\n')
      procs[i].stdout.write(JSON.stringify({ type: 'result', is_error: true, subtype: 'success', result: "You've hit your 5-hour limit · resets 6:20pm (Asia/Seoul)" }) + '\n')
      if (fake) await vi.advanceTimersByTimeAsync(10)
      else await new Promise((r) => setTimeout(r, 10))
      procs[i].emit('close', 1)
    }
    const first = await exec<AgentRun>('agent.run', { kind: 'task', prompt: '긴 지시문', title: '🤖 첫', ask: '첫 말' })
    await hit(0)
    const failed = runner.list().find((r) => r.id === first.id)!
    expect(failed).toMatchObject({ state: 'failed', error: { code: 'AGENT-0033' }, limit: { resetAt: expect.any(Number) } })
    // 대화에도 남는다
    expect(threads.get('default')!.runs[0].limit?.resetAt).toBeDefined()

    // 다시 시도: 같은 지시문으로, 같은 대화에 새 차례. 앞 차례는 다시 보냄으로 바뀌고 또 보낼 수 없다
    const again = await exec<AgentRun>('agent.retry', { id: first.id })
    expect(again).toMatchObject({ thread: first.thread, ask: '첫 말' })
    expect(procs[1].said).toBe('긴 지시문')
    expect(launches[1].args.slice(-2)).toEqual(['--resume', 'sess-1'])
    expect(runner.list().find((r) => r.id === first.id)!.limit).toMatchObject({ retried: true })
    expect(codeOf(() => runner.patchLimit('ffffffffffff', { auto: true }))).toBe('AGENT-0004')
    await expect(exec('agent.retry', { id: first.id })).rejects.toMatchObject({ code: 'AGENT-0034' })

    // 자동 계속: 켜면 풀리는 시각(+여유)에 보내고, 끄면 보내지 않는다
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      vi.setSystemTime(new Date(2026, 11, 17, 14, 0))
      await hit(1, true)
      const second = runner.list().find((r) => r.id === again.id)!
      expect(second.limit?.resetAt).toBe(new Date(2026, 11, 17, 18, 20).getTime())
      expect((await exec<AgentRun>('agent.autoRetry', { id: again.id, on: true })).limit).toMatchObject({ auto: true })
      expect(threads.get('default')!.runs.find((r) => r.id === again.id)!.limit?.auto).toBe(true)
      // 꺼 두면 시각이 지나도 그대로
      await exec('agent.autoRetry', { id: again.id, on: false })
      vi.advanceTimersByTime(5 * 60 * 60_000)
      expect(launches).toHaveLength(2)
      // 다시 켜면(이미 지난 시각) 여유만큼 뒤에 보낸다
      await exec('agent.autoRetry', { id: again.id, on: true })
      vi.advanceTimersByTime(AUTO_RETRY_SLACK_MS - 1)
      expect(launches).toHaveLength(2)
      vi.advanceTimersByTime(2)
      expect(launches).toHaveLength(3)
      await vi.advanceTimersByTimeAsync(10)
      expect(procs[2].said).toBe('긴 지시문')
      expect(runner.list().find((r) => r.id === again.id)!.limit).toEqual({ resetAt: expect.any(Number), retried: true })
    } finally {
      vi.useRealTimers()
    }
    // 시각을 모르는 한도는 자동 계속을 켤 수 없다
    procs[2].stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'Claude AI usage limit reached' }) + '\n')
    await new Promise((r) => setTimeout(r, 10))
    const third = runner.list().find((r) => r.state === 'failed' && !r.limit?.retried)!
    expect(third.limit).toEqual({})
    await expect(exec('agent.autoRetry', { id: third.id, on: true })).rejects.toMatchObject({ code: 'AGENT-0034' })
  })

  it('앱을 다시 켜면 자동 계속은 꺼진 것으로 보이고, 앱이 들고 있지 않은 차례도 끌 수 있다(켜기는 AGENT-0034)', async () => {
    const { threads, file, logger } = store()
    const b = threads.begin('default', '', '말')
    const limited = run(b.thread, { state: 'failed', limit: { resetAt: Date.now() + 3_600_000, auto: true } })
    threads.record(limited)
    // 앱이 들고 있지 않은 차례(오래되어 정리됨 등): 끄기는 대화의 기록만 고친다
    const commands = new CommandRegistry(makeLogger())
    const runner = new AgentRunner({ command: () => 'claude', spawn: () => new FakeProc(), mcp: () => undefined, revoke: () => {}, env: () => ({}), cwd: () => tmp(), tmpDir: join(tmp(), 'runs'), log: makeLogger().module('agent'), changed: () => {} })
    registerAgent(commands, runner, () => ({ projectId: 'default' }), undefined, threads)
    const exec = <T>(id: string, args: unknown) => commands.execute(id, args, { opId: 'op', source: 'ui' }) as Promise<T>
    expect((await exec<AgentRun>('agent.autoRetry', { id: limited.id, on: false })).limit).toEqual({ resetAt: limited.limit!.resetAt })
    expect(threads.get('default')!.runs[0].limit).toEqual({ resetAt: limited.limit!.resetAt })
    // 켜기는 다시 보낼 글이 없어 할 수 없다. 없는 차례는 AGENT-0004
    await expect(exec('agent.autoRetry', { id: limited.id, on: true })).rejects.toMatchObject({ code: 'AGENT-0034' })
    await expect(exec('agent.autoRetry', { id: 'ffffffffffff', on: false })).rejects.toMatchObject({ code: 'AGENT-0004' })
    // 다시 켜면: 켜 두었던 자동 계속은 앱이 켜져 있는 동안의 예약이라 꺼진 것으로 읽는다
    threads.record({ ...limited, limit: { ...limited.limit!, auto: true } })
    threads.flush()
    const again = store(file, logger).threads
    expect(again.get('default')!.runs[0].limit).toEqual({ resetAt: limited.limit!.resetAt })
  })
})
