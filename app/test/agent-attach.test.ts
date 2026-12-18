// 맡길 때 붙이는 파일(agent/attach.ts)과, 붙인 채로 맡기면 에이전트에게 폴더와 경로가 가는지(agent.run)
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { AgentAttachment, AgentRun } from '../src/shared/api'
import { AgentAttachments, KEEP_DAYS, MAX_ATTACH, MAX_ATTACH_BYTES, safeName } from '../src/main/agent/attach'
import { registerAgent } from '../src/main/agent/module'
import { AgentRunner, claudeArgs, type AgentLaunch } from '../src/main/agent/runner'
import { CommandRegistry } from '../src/main/core/commands'
import { makeLogger, tmp } from './helpers'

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

describe('맡길 때 붙이는 파일', () => {
  it('이름을 파일 이름으로 다듬는다', () => {
    expect(safeName('../../etc/pass wd.txt')).toBe('pass wd.txt')
    expect(safeName('C:\\Users\\a\\도면.png')).toBe('도면.png')
    expect(safeName('.env')).toBe('env')
    expect(safeName('', 'image/png')).toBe('file.png')
    expect(safeName('a<b>:c?.md')).toBe('a_b__c_.md')
  })

  it('올려 두고, 실행에 폴더와 경로를 주고, 빼면 지운다. 너무 크거나 없으면 AGENT-0023', () => {
    const dir = join(tmp(), 'agent-attach')
    const a = new AgentAttachments({ dir, log: makeLogger().module('agent') })
    const shot = a.stage('화면.png', new Uint8Array([1, 2, 3]))
    expect(shot).toMatchObject({ name: '화면.png', size: 3, image: true })
    const src = join(tmp(), '보고서.txt')
    writeFileSync(src, '내용')
    const doc = a.stagePath(src)
    expect(doc).toMatchObject({ name: '보고서.txt', image: false })
    const got = a.take([shot.id, doc.id])
    expect(got.dirs).toEqual([join(dir, shot.id), join(dir, doc.id)])
    expect(got.files.map((f) => f.name)).toEqual(['화면.png', '보고서.txt'])
    expect(readFileSync(got.files[1].path, 'utf8')).toBe('내용')
    a.drop(doc.id)
    expect(existsSync(join(dir, doc.id))).toBe(false)
    expect(() => a.take([doc.id])).toThrowError(expect.objectContaining({ code: 'AGENT-0023' }))
    expect(() => a.take(Array.from({ length: MAX_ATTACH + 1 }, () => shot.id))).toThrowError(expect.objectContaining({ code: 'AGENT-0023' }))
    expect(() => a.stage('큰 것', new Uint8Array(MAX_ATTACH_BYTES + 1))).toThrowError(expect.objectContaining({ code: 'AGENT-0023' }))
    expect(() => a.stagePath(join(dir, '없는 파일'))).toThrowError(expect.objectContaining({ code: 'AGENT-0023' }))
    // 경로 모양의 ID는 받지 않는다
    a.drop('../x')
    expect(existsSync(dir)).toBe(true)
  })

  it('오래된 첨부는 켤 때 지운다', () => {
    const dir = join(tmp(), 'agent-attach')
    const now = Date.now()
    const a = new AgentAttachments({ dir, log: makeLogger().module('agent'), now: () => now })
    const old = a.stage('옛것.txt', new Uint8Array([1]))
    const fresh = a.stage('새것.txt', new Uint8Array([1]))
    const past = new Date(now - (KEEP_DAYS + 1) * 86_400_000)
    utimesSync(join(dir, old.id), past, past)
    a.prune()
    expect(existsSync(join(dir, old.id))).toBe(false)
    expect(existsSync(join(dir, fresh.id))).toBe(true)
  })

  it('붙인 폴더는 --add-dir로 하나씩 준다', () => {
    expect(claudeArgs('c.json', { addDirs: ['/a/1', '/a/2'] }).slice(-4)).toEqual(['--add-dir', '/a/1', '--add-dir', '/a/2'])
    expect(claudeArgs('c.json')).not.toContain('--add-dir')
  })

  it('붙인 채로 맡기면 에이전트에게 폴더와 경로가 가고, 대화에는 이름만 보인다', async () => {
    const dir = tmp()
    const logs = join(dir, 'logs')
    const launches: AgentLaunch[] = []
    const procs: FakeProc[] = []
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
      log: makeLogger(logs).module('agent'),
      changed: () => {},
    })
    const attachments = new AgentAttachments({ dir: join(dir, 'agent-attach'), log: makeLogger(logs).module('agent') })
    const commands = new CommandRegistry(makeLogger(logs))
    const exec = <T>(id: string, args: unknown) => commands.execute(id, args, { opId: 'op', source: 'ui' }) as Promise<T>
    registerAgent(commands, runner, () => ({ projectId: 'default' }), undefined, undefined, { attachments, pickFiles: async () => [], filePath: async () => join(dir, 'PC 문서.txt') })
    const file = await exec<AgentAttachment>('agent.attach', { name: '비밀 화면.png', type: 'image/png', data: Buffer.from('그림').toString('base64') })
    const run = await exec<AgentRun>('agent.run', { kind: 'task', prompt: '이것 봐 줘', title: '🤖 봐 줘', attach: [file.id], refs: [{ title: '회의록', link: 'krillspace://note/abc' }] })
    expect(run.attach).toEqual([{ name: '비밀 화면.png' }, { name: '회의록', link: 'krillspace://note/abc' }])
    const l = launches[0]
    const at = join(dir, 'agent-attach', file.id)
    expect(l.args.slice(-2)).toEqual(['--add-dir', at])
    await new Promise((r) => setTimeout(r, 10))
    expect(procs[0].said).toContain('이것 봐 줘')
    expect(procs[0].said).toContain(`- ${join(at, '비밀 화면.png')}`)
    // 없는 첨부로는 돌리지 않는다
    await expect(exec('agent.run', { kind: 'task', prompt: 'x', title: 'x', attach: ['0123456789ab'] })).rejects.toMatchObject({ code: 'AGENT-0023' })
    expect(launches).toHaveLength(1)
    // 폰의 파일 탭에서 맡긴 것: 앱의 파일 ID로 가리킨 이 PC의 파일을 바로 복사한다
    writeFileSync(join(dir, 'PC 문서.txt'), '본문')
    const own = await exec<AgentAttachment>('agent.attachFile', { file: 'f0123456789abcdef' })
    expect(own).toMatchObject({ name: 'PC 문서.txt', size: 6 })
    expect(readFileSync(join(dir, 'agent-attach', own.id, 'PC 문서.txt'), 'utf8')).toBe('본문')
    await expect(exec('agent.attachFile', { file: '/etc/passwd' })).rejects.toMatchObject({ code: 'CORE-0002' })
    // 화면 전용이다(AI가 부르지 못한다)
    expect(commands.aiTools().some((c) => c.id.startsWith('agent.attach'))).toBe(false)
    // 이름은 로그에 남기지 않는다
    await new Promise((r) => setTimeout(r, 20))
    const { readdirSync } = await import('node:fs')
    const text = readdirSync(logs).map((f) => readFileSync(join(logs, f), 'utf8')).join('')
    expect(text).toContain('agent.attach.staged')
    expect(text).not.toContain('비밀 화면')
    await exec('agent.attachDrop', { id: file.id })
    expect(existsSync(at)).toBe(false)
  })
})
