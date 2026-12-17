// 예약(작업 탭의 시계 단추): 맡길 글을 미리 적어 두면 정한 때에 앱이 AI에게 맡긴다. 결과는 그 업무의 대화로 남는다.
// 시작하는 때: 시간(매일·요일), 일정 알림이 울릴 때, 채널에 새 글이 올 때. '한 번만'을 켜면 한 번 돈 뒤 꺼지고, 시간 예약은 날짜를 정한다.
// 저장과 실행은 메인이 한다(agent/schedules.ts).
import { useCallback, useEffect, useState } from 'react'
import type { AgentSchedule, ChannelInfo, ScheduleWhen, WorkspaceInfo } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { channelTitle } from './ChatExtras'
import { Help, Icon, IconButton } from './Icon'

const DAYS = [() => t('Sun'), () => t('Mon'), () => t('Tue'), () => t('Wed'), () => t('Thu'), () => t('Fri'), () => t('Sat')]
const KIND_ICON: Record<ScheduleWhen['kind'], string> = { time: 'clock', event: 'calendar', chat: 'chat' }
const pad = (n: number) => String(n).padStart(2, '0')

/** 지난 때·다음 때를 짧게: 오늘이면 시각만 */
function stamp(at: number): string {
  const d = new Date(at)
  const now = new Date()
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return d.toDateString() === now.toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`
}

/** 예약이 시작하는 때를 한 줄로 */
export function whenText(w: ScheduleWhen, channelName?: string, once = false): string {
  // 날짜를 정한 것은 그 자체가 한 번이다. 그 밖의 한 번짜리는 끝에 밝힌다
  if (w.kind === 'time' && w.date) {
    const [, mo, d] = w.date.split('-').map(Number)
    return t('Once on {date} at {time}', { date: `${mo}/${d}`, time: w.at })
  }
  const base = (() => {
    if (w.kind === 'time') {
      if (!w.days.length || w.days.length === 7) return t('Every day at {time}', { time: w.at })
      return t('{days} at {time}', { days: w.days.map((d) => DAYS[d]()).join('·'), time: w.at })
    }
    if (w.kind === 'event') return w.match ? t('When a reminder goes off for an event with “{text}” in its title', { text: w.match }) : t('When an event reminder goes off')
    const name = channelName || t('a channel')
    return w.on === 'mention' ? t('When someone mentions me in {channel}', { channel: name }) : t('When a new message arrives in {channel}', { channel: name })
  })()
  return once ? `${base} · ${t('once')}` : base
}

const dayText = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** 한 번만 도는 시간 예약의 처음 날짜: 그 시각이 오늘 아직 안 지났으면 오늘, 지났으면 내일 */
function firstDate(at: string, now = new Date()): string {
  const [h, m] = at.split(':').map(Number)
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h || 0, m || 0)
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1)
  return dayText(d)
}

/** 날짜와 시각이 가리키는 때(없는 날짜면 NaN) */
function momentOf(date: string, at: string): number {
  const [y, mo, d] = date.split('-').map(Number)
  const [h, m] = at.split(':').map(Number)
  const x = new Date(y, mo - 1, d, h, m)
  return x.getMonth() === mo - 1 && x.getDate() === d ? x.getTime() : NaN
}

interface Draft {
  id?: string
  name: string
  project: string
  prompt: string
  kind: ScheduleWhen['kind']
  at: string
  days: number[]
  match: string
  ws: string
  channel: string
  on: 'mention' | 'message'
  enabled: boolean
  once: boolean
  /** 한 번만 도는 시간 예약의 날짜(YYYY-MM-DD) */
  date: string
}

const draftOf = (s: AgentSchedule | undefined, project: string): Draft => ({
  id: s?.id,
  name: s?.name ?? '',
  project: s?.project ?? project,
  prompt: s?.prompt ?? '',
  kind: s?.when.kind ?? 'time',
  at: s?.when.kind === 'time' ? s.when.at : '09:00',
  days: s?.when.kind === 'time' ? s.when.days : [],
  match: s?.when.kind === 'event' ? (s.when.match ?? '') : '',
  ws: s?.when.kind === 'chat' ? s.when.ws : '',
  channel: s?.when.kind === 'chat' ? s.when.channel : '',
  on: s?.when.kind === 'chat' ? s.when.on : 'mention',
  enabled: s?.enabled ?? true,
  once: !!s?.once,
  date: s?.when.kind === 'time' ? (s.when.date ?? '') : '',
})

const whenOf = (d: Draft): ScheduleWhen | undefined => {
  if (d.kind === 'time') {
    if (!/^\d\d:\d\d$/.test(d.at)) return undefined
    // 한 번만: 날짜를 정한다(요일은 쓰지 않는다)
    if (d.once) return /^\d{4}-\d\d-\d\d$/.test(d.date) ? { kind: 'time', at: d.at, days: [], date: d.date } : undefined
    return { kind: 'time', at: d.at, days: d.days }
  }
  if (d.kind === 'event') return { kind: 'event', ...(d.match.trim() ? { match: d.match.trim() } : {}) }
  return d.ws && d.channel ? { kind: 'chat', ws: d.ws, channel: d.channel, on: d.on } : undefined
}

/** AI에게 채팅을 열어 둔 워크스페이스와 그 채널들(채널 예약을 고를 때와 이름을 보일 때) */
function useChannels(onError: (e: unknown) => void): { spaces: WorkspaceInfo[]; channels: Map<string, ChannelInfo[]> } {
  const [spaces, setSpaces] = useState<WorkspaceInfo[]>([])
  const [channels, setChannels] = useState<Map<string, ChannelInfo[]>>(new Map())
  useEffect(() => {
    let live = true
    void cmd('ws.list', {})
      .then(async (all) => {
        const ok = all.filter((w) => w.aiAccess)
        const lists = await Promise.all(ok.map((w) => cmd('chat.channels', { ws: w.id }).catch(() => [] as ChannelInfo[])))
        if (!live) return
        setSpaces(ok)
        setChannels(new Map(ok.map((w, i) => [w.id, lists[i].filter((c) => !c.aiHidden)])))
      })
      .catch(onError)
    return () => {
      live = false
    }
  }, [onError])
  return { spaces, channels }
}

function ScheduleForm({ draft, projects, spaces, channels, onDone, onError }: { draft: Draft; projects: { id: string; name: string }[]; spaces: WorkspaceInfo[]; channels: Map<string, ChannelInfo[]>; onDone(): void; onError(e: unknown): void }) {
  const [d, setD] = useState(draft)
  const [busy, setBusy] = useState(false)
  const set = (p: Partial<Draft>) => setD((v) => ({ ...v, ...p }))
  const when = whenOf(d)
  // 켜 두는 한 번짜리의 때가 이미 지났으면 저장하지 않는다(돌 일이 없다)
  const past = d.enabled && when?.kind === 'time' && !!when.date && !(momentOf(when.date, when.at) > Date.now())
  const ok = !!d.name.trim() && !!d.prompt.trim() && !!when && !past
  const save = () => {
    if (!ok || busy) return
    setBusy(true)
    void cmd('agent.saveSchedule', { ...(d.id ? { id: d.id } : {}), name: d.name.trim(), project: d.project, prompt: d.prompt.trim(), when: when!, enabled: d.enabled, ...(d.once ? { once: true } : {}) })
      .then(onDone, onError)
      .finally(() => setBusy(false))
  }
  const list = channels.get(d.ws) ?? []
  return (
    <div className="sched-form" data-testid="sched-form">
      <label>
        <span>{t('Name')}</span>
        <input data-testid="sched-name" value={d.name} maxLength={80} autoFocus placeholder={t('For example: Morning summary')} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label>
        <span>
          {t('What to hand to the AI')}
          <Help text={t('Write it the way you would type it in the ask box. The AI starts fresh each time, so say everything it needs.')} />
        </span>
        <textarea data-testid="sched-prompt" value={d.prompt} rows={4} maxLength={20000} placeholder={t('For example: Summarize today’s schedule, tasks due and unread chat.')} onChange={(e) => set({ prompt: e.target.value })} />
      </label>
      <div className="sched-row">
        <label>
          <span>{t('Project')}</span>
          <select data-testid="sched-project" value={d.project} onChange={(e) => set({ project: e.target.value })}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>{t('Starts')}</span>
          <select data-testid="sched-kind" value={d.kind} onChange={(e) => set({ kind: e.target.value as Draft['kind'] })}>
            <option value="time">{t('At a set time')}</option>
            <option value="event">{t('When an event reminder goes off')}</option>
            <option value="chat" disabled={!spaces.length}>
              {t('When a message arrives in a channel')}
            </option>
          </select>
        </label>
      </div>
      {d.kind === 'time' && (
        <div className="sched-row">
          <label>
            <span>{t('Time')}</span>
            <input type="time" data-testid="sched-at" value={d.at} onChange={(e) => set({ at: e.target.value })} />
          </label>
          {d.once && (
            <label>
              <span>{t('Date')}</span>
              <input type="date" data-testid="sched-date" value={d.date} min={dayText(new Date())} onChange={(e) => set({ date: e.target.value })} />
            </label>
          )}
          <div className="sched-days" role="group" aria-label={t('Days')} hidden={d.once}>
            <span>
              {t('Days')}
              <Help text={t('Pick none to run every day. If the app was closed at that time, it runs once when you open it within 12 hours.')} />
            </span>
            <div>
              {DAYS.map((name, i) => (
                <button key={i} type="button" data-testid={`sched-day-${i}`} aria-pressed={d.days.includes(i)} className={d.days.includes(i) ? 'on' : ''} onClick={() => set({ days: d.days.includes(i) ? d.days.filter((x) => x !== i) : [...d.days, i].sort() })}>
                  {name()}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {d.kind === 'event' && (
        <label>
          <span>
            {t('Only events with this in the title (optional)')}
            <Help text={t('Starts when the reminder of a calendar event goes off, so it runs as early as that event’s reminder is set. Because it reads what others may have written, every change asks you first.')} />
          </span>
          <input data-testid="sched-match" value={d.match} maxLength={100} placeholder={t('For example: weekly')} onChange={(e) => set({ match: e.target.value })} />
        </label>
      )}
      {d.kind === 'chat' && (
        <div className="sched-row">
          <label>
            <span>{t('Workspace')}</span>
            <select data-testid="sched-ws" value={d.ws} onChange={(e) => set({ ws: e.target.value, channel: '' })}>
              <option value="">{t('Choose…')}</option>
              {spaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{t('Channel')}</span>
            <select data-testid="sched-channel" value={d.channel} disabled={!d.ws} onChange={(e) => set({ channel: e.target.value })}>
              <option value="">{t('Choose…')}</option>
              {list.map((c) => (
                <option key={c.id} value={c.id}>
                  {channelTitle(c)}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>
              {t('Which messages')}
              <Help text={t('Only messages from other people count, at most once every 5 minutes. Because it reads what others wrote, every change asks you first and it can only read files.')} />
            </span>
            <select data-testid="sched-on" value={d.on} onChange={(e) => set({ on: e.target.value as Draft['on'] })}>
              <option value="mention">{t('Only ones that mention me')}</option>
              <option value="message">{t('Every new message')}</option>
            </select>
          </label>
        </div>
      )}
      {past && (
        <p className="agent-error sched-past" data-testid="sched-past">
          {t('That time has already passed. Pick a later date or time.')}
        </p>
      )}
      <div className="sched-actions">
        <label className="sched-on">
          <input type="checkbox" data-testid="sched-enabled" checked={d.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          {t('On')}
        </label>
        <label className="sched-on">
          <input type="checkbox" data-testid="sched-once" checked={d.once} onChange={(e) => set({ once: e.target.checked, ...(e.target.checked && !d.date ? { date: firstDate(d.at) } : {}) })} />
          {t('Run only once')}
          <Help text={t('Turns itself off after it runs once. Running it now with the button does not count. For a set time, pick the date it should run.')} />
        </label>
        <span className="spacer" />
        <button type="button" data-testid="sched-cancel" onClick={onDone}>
          {t('Cancel')}
        </button>
        <button type="button" className="primary" data-testid="sched-save" disabled={!ok || busy} onClick={save}>
          {t('Save')}
        </button>
      </div>
    </div>
  )
}

export function SchedulesView({ projects, project, onOpenThread, onError }: { projects: { id: string; name: string }[]; project: string; onOpenThread(project: string, thread: string): void; onError(e: unknown): void }) {
  const [list, setList] = useState<AgentSchedule[] | null>(null)
  const [edit, setEdit] = useState<Draft | null>(null)
  const { spaces, channels } = useChannels(onError)
  const load = useCallback(() => void cmd('agent.schedules', {}).then(setList, onError), [onError])
  useEffect(() => {
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'agent.schedules') load()
    })
  }, [load])
  const channelName = (w: ScheduleWhen) => {
    if (w.kind !== 'chat') return undefined
    const c = channels.get(w.ws)?.find((x) => x.id === w.channel)
    return c ? channelTitle(c) : undefined
  }
  const toggle = (s: AgentSchedule) => void cmd('agent.saveSchedule', { id: s.id, name: s.name, project: s.project, prompt: s.prompt, when: s.when, enabled: !s.enabled, ...(s.once ? { once: true } : {}) }).catch(onError)
  const remove = (s: AgentSchedule) => {
    if (window.confirm(t('Delete the schedule “{name}”? Its past results stay in the conversation.', { name: s.name }))) void cmd('agent.removeSchedule', { id: s.id }).catch(onError)
  }
  const run = (s: AgentSchedule) =>
    void cmd('agent.runSchedule', { id: s.id }).then((r) => {
      if (r.thread) onOpenThread(s.project, r.thread)
    }, onError)
  return (
    <div className="sched" data-testid="sched-view">
      <div className="sched-head">
        <h3>{t('Schedules')}</h3>
        <Help text={t('Write once what to hand to the AI and when. The app starts it at that time while it is open, and the answer lands in that project’s conversations with a notification. Schedules can only be made here, not by the AI.')} testid="sched-help" />
        <span className="spacer" />
        {!edit && <IconButton icon="plus" label={t('New schedule')} data-testid="sched-new" onClick={() => setEdit(draftOf(undefined, project))} />}
      </div>
      {edit && <ScheduleForm key={edit.id ?? 'new'} draft={edit} projects={projects} spaces={spaces} channels={channels} onDone={() => setEdit(null)} onError={onError} />}
      {list && list.length === 0 && !edit && (
        <p className="faint work-empty" data-testid="sched-empty">
          {t('Nothing scheduled yet. For example: a summary of the day every morning at 9, meeting prep when an event reminder goes off, or a digest when someone mentions you in a channel.')}
        </p>
      )}
      <ul className="sched-list">
        {(list ?? []).map((s) => (
          <li key={s.id} data-testid="sched-item" className={s.enabled ? '' : 'off'}>
            <Icon name={KIND_ICON[s.when.kind]} />
            <div className="sched-what">
              <div className="sched-name">
                {s.name}
                {projects.length > 1 && <span className="chip">{projects.find((p) => p.id === s.project)?.name ?? t('(deleted project)')}</span>}
                {s.by && (
                  <span className="chip sched-by" data-testid="sched-by" data-tip={t('A plugin made this schedule and wrote its request, so it always runs carefully: every change asks you first, and files are read-only.')}>
                    <Icon name="plugins" /> {t('by plugin {plugin}', { plugin: s.by })}
                  </span>
                )}
              </div>
              <div className="faint sched-when" data-testid="sched-when">
                {whenText(s.when, channelName(s.when), s.once)}
                {s.next !== undefined && ` · ${t('next {time}', { time: stamp(s.next) })}`}
                {s.lastAt !== undefined && ` · ${t('last {time}', { time: stamp(s.lastAt) })}`}
                {s.lastCode && <span className="agent-error"> · {t('could not start ({code})', { code: s.lastCode })}</span>}
              </div>
            </div>
            <span className="spacer" />
            <label className="sched-on" data-tip={s.enabled ? t('On: click to turn off') : t('Off: click to turn on')}>
              <input type="checkbox" data-testid="sched-toggle" checked={s.enabled} aria-label={t('On')} onChange={() => toggle(s)} />
            </label>
            {s.thread && <IconButton icon="chat" label={t('Open its results')} data-testid="sched-open" onClick={() => onOpenThread(s.project, s.thread!)} />}
            <IconButton icon="send" label={t('Run it now')} data-testid="sched-run" onClick={() => run(s)} />
            <IconButton icon="edit" label={t('Edit')} data-testid="sched-edit" onClick={() => setEdit(draftOf(s, project))} />
            <IconButton icon="trash" label={t('Delete')} data-testid="sched-remove" onClick={() => remove(s)} />
          </li>
        ))}
      </ul>
    </div>
  )
}
