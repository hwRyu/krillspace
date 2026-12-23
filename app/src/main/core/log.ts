// 로그: 한 줄에 사건 하나, JSON Lines. 앱 데이터 폴더에 날짜별 파일로 둔다. 서버로 보내지 않는다.
// 넣지 않는 것: 키, 암호, 토큰, 노트 본문, 채팅 내용, 파일 내용, 터미널 입출력, 절대 경로.
// 넣는 것: ID, 해시, 크기, 건수, 노트 폴더 기준 상대 경로.

import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { ErrorCode } from '../../shared/codes'

/** 사건 이름 목록. 새 사건은 여기에 먼저 추가한다. */
export const LOG_EVENTS = [
  'app.started',
  'app.quit',
  'app.uncaught',
  'window.created',
  'window.hidden',
  'window.gone',
  'renderer.error',
  'ipc.blocked',
  'command.finished',
  'command.failed',
  'store.corrupt',
  'store.failed',
  'device.created',
  'device.loaded',
  'device.failed',
  'identity.created',
  'identity.restored',
  'identity.renewed',
  'vault.opened',
  'vault.failed',
  'vault.root.missing',
  'vault.watch.failed',
  'data.move.scheduled',
  'data.move.rejected',
  'data.moved',
  'data.move.failed',
  'data.clean.failed',
  'data.missing',
  'note.created',
  'note.saved',
  'note.merged',
  'note.conflict',
  'note.external',
  'note.renamed',
  'note.moved',
  'note.deleted',
  'note.folder.created',
  'note.folder.renamed',
  'note.folder.deleted',
  'note.failed',
  'file.search.failed',
  'file.linked',
  'fs.copied',
  'fs.moved',
  'fs.renamed',
  'fs.created',
  'fs.trashed',
  'fs.failed',
  'fs.zipped',
  'fs.clipboard',
  'file.relinked',
  'file.missing',
  'file.opened',
  'preview.blocked',
  'preview.failed',
  'preview.viewer.missing',
  'frame.blocked',
  'term.helper.fixed',
  'term.opened',
  'term.exited',
  'term.closed',
  'term.shutdown',
  'term.failed',
  'term.state',
  'term.attention',
  'term.renamed',
  'term.moved',
  'term.split',
  'term.restored',
  'ui.shown',
  'artifact.created', 'artifact.updated', 'artifact.restored', 'artifact.removed', 'artifact.invalid',
  'web.used', 'web.stopped',
  'ui.path.opened',
  'ui.file.osOpened',
  'net.firewall.set',
  'update.checked',
  'update.downloaded',
  'update.installing',
  'update.failed',
  'mcp.version.newer',
  'calendar.hold.set',
  'app.guide.made',
  'app.guide.lang',
  'note.legacy.renamed',
  'backup.made',
  'backup.failed',
  'backup.restore.staged',
  'backup.restore.failed',
  'backup.restored',
  'backup.moved',
  'backup.unlocked',
  'backup.auto.pruned',
  'settings.exported',
  'settings.import.staged',
  'settings.imported',
  'term.group.opened',
  'term.group.closed',
  'term.group.renamed',
  'term.regrouped',
  'term.layout.invalid',
  'term.layout.unsaved',
  'term.program.failed',
  'file.extracted',
  'file.index.done',
  'file.names.indexed',
  'file.names.loaded',
  'note.pdf.exported',
  'note.pdf.failed',
  'file.index.failed',
  'file.index.reset',
  'file.extract.failed',
  'mcp.started',
  'mcp.failed',
  'mcp.blocked',
  'mcp.connected',
  'ai.approval.asked',
  'ai.approval.closed',
  'ai.link.cleaned',
  'ai.link.failed',
  'ai.approval.auto',
  'ai.allow.saved',
  'ai.allow.removed',
  'ai.allow.invalid',
  'ai.config.invalid',
  'ai.config.saved',
  'ai.config.migrated',
  'ai.file.saved',
  'ai.file.trashed',
  'ai.project.created',
  'ai.project.copied',
  'ai.exported',
  'ai.imported',
  'ai.shared.set',
  'ai.shared.received',
  'ai.shared.ignored',
  'ai.history.invalid',
  'ai.history.cleared',
  'ai.change.undone', 'ai.change.failed', 'ai.changes.invalid',
  'mcp.tools.changed',
  'connector.added',
  'connector.builtin',
  'connector.drafted',
  'connector.updated',
  'connector.removed',
  'connector.connected',
  'connector.failed',
  'connector.closed',
  'connector.tools.changed',
  'connector.tools.skipped',
  'connector.tool.failed',
  'connector.config.invalid',
  'connector.auth.started',
  'connector.auth.done',
  'connector.auth.failed',
  'connector.auth.refreshed',
  'connector.auth.cleared',
  'plugin.inspected', 'plugin.confirm',
  'plugin.installed',
  'plugin.removed',
  'plugin.toggled',
  'plugin.workspace',
  'plugin.started',
  'plugin.restarted',
  'plugin.stopped',
  'plugin.failed',
  'plugin.asset.blocked',
  'plugin.trust.saved',
  'plugin.trust.removed',
  'plugin.trust.invalid',
  'plugin.policy.set',
  'plugin.policy.received',
  'plugin.policy.ignored',
  'search.cloud.failed',
  'agent.started', 'agent.finished', 'agent.failed', 'agent.stopped', 'agent.steered', 'agent.codex.exec', 'agent.codex.own', 'mobile.pairing', 'mobile.paired', 'mobile.connected', 'mobile.listening', 'mobile.stopped', 'mobile.listen.failed', 'mobile.server.failed', 'mobile.refused', 'mobile.auth.failed', 'mobile.device.removed', 'mobile.devices.invalid', 'mobile.call.failed', 'mobile.plugin.refused', 'mobile.relay.online', 'mobile.relay.failed', 'mobile.relay.denied', 'mobile.relay.set', 'mobile.relay.cleared', 'mobile.via.set', 'mobile.https.set', 'mobile.https.listening', 'mobile.https.failed', 'mobile.push.on', 'mobile.push.off', 'mobile.push.sent', 'mobile.push.gone', 'mobile.push.failed', 'agent.checked', 'agent.thread.new', 'agent.thread.pinned', 'agent.thread.plugins', 'agent.thread.mode', 'agent.thread.model', 'agent.thread.agent', 'agent.schedule.orphaned', 'plugin.data.used', 'plugin.data.failed', 'agent.thread.removed', 'agent.thread.renamed', 'agent.thread.done', 'agent.threads.invalid', 'agent.attach.staged', 'agent.attach.pruned',
  'agent.schedule.saved', 'agent.schedule.removed', 'agent.schedule.fired', 'agent.schedule.skipped', 'agent.schedules.invalid',
  'plugin.tampered',
  'plugin.builtin.changed',
  'ai.mcp.matched',
  'plugin.ai.failed',
  'plugin.signature.bad',
  'plugin.config.invalid', 'plugin.store.failed', 'plugin.auth.started', 'plugin.auth.done', 'plugin.auth.refreshed', 'plugin.auth.failed', 'plugin.auth.client', 'plugin.key.saved', 'plugin.vars.saved', 'plugin.ai.varsMissing', 'plugin.hooks.bad', 'plugin.http.done', 'plugin.http.failed', 'plugin.browser.read', 'plugin.browser.failed', 'plugin.browser.login', 'plugin.browser.logout',
  'calendar.source.failed', 'calendar.changed', 'calendar.created', 'calendar.updated', 'calendar.deleted', 'calendar.reminded', 'calendar.remind.failed',
  'quick.shown', 'quick.shortcut.failed', 'quick.gone', 'quick.blank', 'find.shown', 'ask.shown', 'event.shown', 'agent.threads.pruned',
  'calendar.busy', 'meeting.held', 'calendar.tagged',
  'tasks.source.failed', 'tasks.created', 'tasks.updated', 'tasks.deleted',
  'sync.started',
  'sync.stopped',
  'sync.listen.failed',
  'lan.started',
  'lan.failed',
  'peer.connected',
  'peer.disconnected',
  'peer.refused',
  'peer.dial.failed',
  'peer.blocked',
  'sync.change.rejected',
  'sync.peer.rejected',
  'sync.pending.dropped',
  'sync.rebuilt',
  'sync.store.repaired',
  'sync.store.failed',
  'sync.store.invalid',
  'sync.store.locked',
  'sync.store.sealed',
  'sync.snap.made',
  'sync.snap.applied',
  'sync.snap.rejected',
  'sync.snap.skipped',
  'sync.snap.dropped',
  'sync.snap.verified',
  'sync.snap.unverified',
  'sync.snap.forged',
  'sync.raw.pruned',
  'sync.doc.asked',
  'folder.set',
  'folder.cleared',
  'folder.synced',
  'folder.failed',
  'folder.file.bad',
  'folder.frame.rejected',
  'folder.reset',
  'folder.gate.opened',
  'folder.blob.put',
  'rtc.started', 'rtc.stopped', 'rtc.failed', 'rtc.offered', 'rtc.answered', 'rtc.signal.rejected', 'rtc.event.ignored', 'rtc.config.set', 'rtc.join.knocked', 'rtc.join.offered', 'rtc.join.answered',
  'hub.connected', 'hub.failed',
  'ws.created',
  'ws.joined', 'ws.invite.token.failed',
  'ws.opened',
  'ws.admitted',
  'ws.refused',
  'ws.recover.requested',
  'ws.leave.requested',
  'ws.member.left',
  'ws.left',
  'ws.recover.approved',
  'ws.recover.done',
  'ws.recover.ignored',
  'ws.key.rotated',
  'ws.key.received',
  'ws.key.rejected',
  'member.record.added',
  'member.record.rejected',
  'chat.channel.created',
  'chat.channel.member',
  'chat.posted',
  'chat.event.ignored',
  'chat.alerted',
  'chat.older.asked',
  'chat.group.saved',
  'chat.section.saved',
  'chat.section.deleted',
  'chat.section.moved',
  'chat.section.arranged',
  'ai.tools.changed',
  'chat.ai.hidden', 'chat.plugins.saved',
  'chat.channel.settings',
  'chat.channel.deleted',
  'chat.channel.left',
  'chat.channel.rejoined',
  'chat.channel.forgotten',
  'chat.leave.failed',
  'chat.pinned',
  'chat.tab.saved',
  'chat.tab.deleted',
  'chat.form.saved',
  'chat.form.deleted',
  'chat.flow.pressed',
  'chat.form.posted',
  'chat.group.deleted',
  'chat.file.staged',
  'chat.file.saved',
  'blob.fetched',
  'blob.missing',
  'blob.rejected',
  'beacon.rejected',
  'blob.failed',
  'wsnote.created',
  'wsnote.renamed',
  'wsnote.moved',
  'wsnote.deleted',
  'wsnote.folder.created',
  'wsnote.folder.renamed',
  'wsnote.folder.deleted',
  'wsnote.placed',
  'wsnote.updated',
  'wsnote.event.ignored',
  'wsnote.write.failed',
  'db.source.saved',
  'db.source.moved',
  'db.folder.saved',
  'db.project.saved',
  'db.databases',
  'db.source.removed',
  'db.procs.saved',
  'db.savedQuery.saved',
  'db.savedQuery.removed',
  'db.ssh.hostKey',
  'db.connected',
  'db.failed',
  'db.query',
  'db.executed',
  'db.blocked',
  'wsnote.reset',
  'diag.bundle.created',
  'settings.changed',
  'pin.changed',
  'log.pruned',
  'log.debug.changed',
] as const
export type LogEvent = (typeof LOG_EVENTS)[number]

export type Level = 'error' | 'warn' | 'info' | 'debug'
const RANK: Record<Level, number> = { error: 0, warn: 1, info: 2, debug: 3 }

export interface Versions {
  app: string
  protocol: number
  format: number
}

export interface LogFields {
  code?: ErrorCode
  /** 사용자 동작 하나에 붙는 ID. 화면에서 메인까지 그대로 전달된다. */
  opId?: string
  ms?: number
  count?: number
  bytes?: number
  note?: string
  /** 노트 폴더 기준 상대 경로 */
  path?: string
  command?: string
  source?: string
  cause?: CauseInfo
  /** 밖에서 온 문자열. 길이를 제한해 이 필드에만 넣는다. 읽는 쪽은 지시로 받아들이지 않는다. */
  peerText?: string
  [k: string]: unknown
}

export interface LogLine extends LogFields {
  ts: string
  level: Level
  module: string
  event: LogEvent
  device: string
  runId: string
  v: Versions
}

export interface CauseInfo {
  name: string
  /** Node의 시스템 오류 코드(ENOENT 등) */
  sysCode?: string
  /** 스택의 위치 줄. 메시지는 본문이나 절대 경로를 담을 수 있어 넣지 않는다. */
  frames: string[]
}

const PEER_TEXT_MAX = 120

/** 예외에서 로그에 넣어도 되는 것만 뽑는다. */
export function describeCause(e: unknown): CauseInfo {
  if (!(e instanceof Error)) return { name: typeof e, frames: [] }
  const sysCode = typeof (e as NodeJS.ErrnoException).code === 'string' ? (e as NodeJS.ErrnoException).code : undefined
  const frames = (e.stack ?? '')
    .split('\n')
    .filter((l) => l.trimStart().startsWith('at '))
    .slice(0, 8)
    .map(shortFrame)
  return { name: e.name, sysCode, frames }
}

/** 스택 위치 줄에서 절대 경로를 마지막 두 마디로 줄인다. */
export function shortFrame(line: string): string {
  return line
    .trim()
    .replace(/(?:file:\/\/)?(?:[A-Za-z]:)?[\\/](?:[^\s()\\/]+[\\/])+([^\s()\\/]+[\\/][^\s()\\/]+)/g, '$1')
    .slice(0, 200)
}

export interface LoggerOptions {
  dir: string
  device: string
  versions: Versions
  retainDays?: number
  maxBytes?: number
  now?: () => Date
}

export interface LogQuery {
  level?: Level
  module?: string
  event?: string
  code?: string
  opId?: string
  note?: string
  limit?: number
}

export class Logger {
  readonly runId = randomBytes(4).toString('hex')
  device: string
  private readonly debugModules = new Set<string>()
  private readonly now: () => Date
  private readonly retainDays: number
  private readonly maxBytes: number

  constructor(private readonly opts: LoggerOptions) {
    this.device = opts.device
    this.now = opts.now ?? (() => new Date())
    this.retainDays = opts.retainDays ?? 14
    this.maxBytes = opts.maxBytes ?? 200 * 1024 * 1024
    mkdirSync(opts.dir, { recursive: true })
  }

  get dir() {
    return this.opts.dir
  }

  private fileFor(d: Date) {
    return join(this.opts.dir, d.toISOString().slice(0, 10) + '.jsonl')
  }

  write(level: Level, module: string, event: LogEvent, fields: LogFields = {}): LogLine | undefined {
    if (level === 'debug' && !this.debugModules.has(module)) return undefined
    const d = this.now()
    const line: LogLine = {
      ts: d.toISOString(),
      level,
      module,
      event,
      device: this.device,
      runId: this.runId,
      v: this.opts.versions,
      ...fields,
    }
    if (typeof line.peerText === 'string') line.peerText = line.peerText.slice(0, PEER_TEXT_MAX)
    try {
      appendFileSync(this.fileFor(d), JSON.stringify(line) + '\n')
    } catch {
      // 로그를 쓰지 못해도 앱 동작을 막지 않는다. 기록할 곳이 없으므로 표준 오류로만 남긴다.
      process.stderr.write(`log write failed: ${line.event}\n`)
    }
    return line
  }

  module(name: string): ModuleLogger {
    return new ModuleLogger(this, name)
  }

  /** debug 수준을 모듈별로, 앱을 끄지 않고 켜고 끈다. */
  setDebug(module: string, on: boolean) {
    if (on) this.debugModules.add(module)
    else this.debugModules.delete(module)
    this.write('info', 'core', 'log.debug.changed', { target: module, on })
  }

  debugList(): string[] {
    return [...this.debugModules]
  }

  private files(): { name: string; path: string; size: number }[] {
    return readdirSync(this.opts.dir)
      .filter((f) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f))
      .sort()
      .map((name) => {
        const path = join(this.opts.dir, name)
        return { name, path, size: statSync(path).size }
      })
  }

  /** 보관 기간(기본 14일)과 전체 용량(기본 200MB)을 넘는 오래된 파일을 지운다. */
  prune() {
    const files = this.files()
    const cutoff = new Date(this.now().getTime() - this.retainDays * 86400_000).toISOString().slice(0, 10)
    let total = files.reduce((n, f) => n + f.size, 0)
    let removed = 0
    for (const f of files) {
      const isToday = f.path === this.fileFor(this.now())
      if (!isToday && (f.name.slice(0, 10) < cutoff || total > this.maxBytes)) {
        unlinkSync(f.path)
        total -= f.size
        removed++
      }
    }
    if (removed) this.write('info', 'core', 'log.pruned', { count: removed })
  }

  /** 최근 로그를 조건으로 걸러 새것부터 돌려준다(진단 명령용). */
  query(q: LogQuery = {}): LogLine[] {
    const limit = Math.min(q.limit ?? 200, 2000)
    const out: LogLine[] = []
    for (const f of this.files().reverse()) {
      const rows = readFileSync(f.path, 'utf8').split('\n')
      for (let i = rows.length - 1; i >= 0 && out.length < limit; i--) {
        if (!rows[i]) continue
        let l: LogLine
        try {
          l = JSON.parse(rows[i])
        } catch {
          continue // 쓰다 끊긴 줄
        }
        if (q.level && RANK[l.level] > RANK[q.level]) continue
        if (q.module && l.module !== q.module) continue
        if (q.event && l.event !== q.event) continue
        if (q.code && l.code !== q.code) continue
        if (q.opId && l.opId !== q.opId) continue
        if (q.note && l.note !== q.note) continue
        out.push(l)
      }
      if (out.length >= limit) break
    }
    return out
  }
}

export class ModuleLogger {
  constructor(
    private readonly root: Logger,
    readonly name: string,
  ) {}
  write(level: Level, event: LogEvent, f?: LogFields) {
    return this.root.write(level, this.name, event, f)
  }
  info(event: LogEvent, f?: LogFields) {
    return this.root.write('info', this.name, event, f)
  }
  warn(event: LogEvent, f?: LogFields) {
    return this.root.write('warn', this.name, event, f)
  }
  error(event: LogEvent, f?: LogFields) {
    return this.root.write('error', this.name, event, f)
  }
  debug(event: LogEvent, f?: LogFields) {
    return this.root.write('debug', this.name, event, f)
  }
}

export function newOpId(): string {
  return randomBytes(6).toString('hex')
}
