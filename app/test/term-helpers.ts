// 터미널 시험이 함께 쓰는 가짜 pty와 준비 코드
import type { AppEvent } from '../src/shared/api'
import { EventBus } from '../src/main/core/bus'
import { CommandRegistry } from '../src/main/core/commands'
import { LinkRegistry } from '../src/main/core/links'
import { TermManager, type PtyOptions, type PtyProcess, type TermDeps } from '../src/main/term/manager'
import { registerTerm } from '../src/main/term/module'
import { makeLogger } from './helpers'

export class FakePty implements PtyProcess {
  pid = 4242
  written: string[] = []
  size: [number, number] = [0, 0]
  killed = false
  private data: ((d: string) => void)[] = []
  private exit: ((e: { exitCode: number; signal?: number }) => void)[] = []
  constructor(
    readonly file: string,
    readonly args: string[],
    readonly opts: PtyOptions,
  ) {}
  onData(fn: (d: string) => void) {
    this.data.push(fn)
  }
  onExit(fn: (e: { exitCode: number; signal?: number }) => void) {
    this.exit.push(fn)
  }
  write(d: string) {
    this.written.push(d)
  }
  resize(c: number, r: number) {
    this.size = [c, r]
  }
  signals: (string | undefined)[] = []
  /** 앞에서 도는 프로그램(node-pty의 process). 'throw'면 읽을 때 예외를 낸다 */
  foreground = 'zsh'
  get process(): string {
    if (this.foreground === 'throw') throw new Error('pty closed')
    return this.foreground
  }
  kill(signal?: string) {
    this.killed = true
    this.signals.push(signal)
  }
  emit(d: string) {
    for (const f of this.data) f(d)
  }
  end(exitCode: number, signal = 0) {
    for (const f of this.exit) f({ exitCode, signal })
  }
}

/** 되살릴 탭을 두는 가짜 파일. 앱을 다시 켠 것처럼 setup을 다시 부를 때 같은 것을 넘긴다 */
export interface FakeSaved {
  data: unknown
  writes: number
  failWrite?: boolean
}

export function setup(
  opts: { fail?: Error; failFor?: (o: PtyOptions) => boolean; max?: number; cwdExists?: boolean; exists?: (dir: string) => boolean; bufferChars?: number; activity?: TermDeps['activity']; saved?: FakeSaved; restore?: () => boolean; claudeOf?: (id: string) => string | undefined; channelDir?: (ws: string, channel: string) => string } = {},
) {
  const logger = makeLogger()
  const bus = new EventBus()
  const events: AppEvent[] = []
  bus.onAny((e) => events.push(e))
  const ptys: FakePty[] = []
  const ended: string[] = []
  const term = new TermManager({
    spawn: (file, args, o) => {
      if (opts.fail) throw opts.fail
      if (opts.failFor?.(o)) throw new Error('spawn failed')
      const p = new FakePty(file, args, o)
      ptys.push(p)
      return p
    },
    bus,
    log: logger.module('term'),
    shell: { file: '/bin/zsh', args: ['-l'] },
    cwd: () => '/vault/notes',
    fallbackCwd: '/home/me',
    exists: (dir) => opts.exists?.(dir) ?? opts.cwdExists ?? true,
    env: (id) => ({ KRILLSPACE_TERM_ID: id, KRILLSPACE_MCP_TOKEN: 'secret-token-value' }),
    onEnd: (id) => ended.push(id),
    flushMs: 0,
    maxSessions: opts.max,
    bufferChars: opts.bufferChars,
    activity: opts.activity,
    saved: opts.saved && {
      read: () => opts.saved!.data,
      write: (data) => {
        if (opts.saved!.failWrite) throw new Error('disk full')
        // 파일에 쓰는 것처럼 값만 남긴다
        opts.saved!.data = JSON.parse(JSON.stringify(data))
        opts.saved!.writes++
      },
    },
    restore: opts.restore,
    claudeOf: opts.claudeOf,
  })
  const commands = new CommandRegistry(logger)
  const links = new LinkRegistry()
  const picks = { folder: undefined as string | undefined, clip: '' }
  registerTerm(term, commands, links, { bus, pickFolder: async () => picks.folder, channelDir: opts.channelDir ?? (() => process.cwd()), clipboardText: () => picks.clip })
  const run = (id: string, args: unknown, source: 'ui' | 'ai' = 'ui') => commands.execute(id, args, { opId: 'op1', source })
  return { term, ptys, events, ended, commands, links, logger, run, bus, picks }
}
