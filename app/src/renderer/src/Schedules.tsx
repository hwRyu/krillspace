// 예약(작업 탭의 시계 단추): 맡길 글을 미리 적어 두면 정한 때에 앱이 AI에게 맡긴다. 결과는 그 업무의 대화로 남는다.
// 시작하는 때: 시간(매일·요일, 또는 매달 며칠·몇째 주 무슨 요일), 정한 간격마다(시간대·요일), 일정 알림이 울릴 때, 채널에 새 글이 올 때.
// 사용자가 만든 시간·간격 예약은 모드(보통·계획만·묻지 않고)를 고른다. 플러그인이 만든 것, 남이 쓴 글로 시작하는 것은 늘 보통. '한 번만'을 켜면 한 번 돈 뒤 꺼지고, 시간 예약은 날짜를 정한다.
// 요청 내용 칸에서는 작업 탭처럼 #(채널·메시지·양식·노트 등)과 @(사람)로 붙인다. 붙인 것은 예약에 저장되고 돌 때마다 그때 기준으로 글이 된다(메인).
// 저장과 실행은 메인이 한다(agent/schedules.ts).
import { useCallback, useEffect, useState } from 'react'
import { SCHEDULE_EVERY, type AgentMode, type AgentSchedule, type ChannelInfo, type ScheduleWhen, type WorkspaceInfo } from '../../shared/api'
import { checkDraft, DAYS, dayText, draftOf, everyText, firstDate, NTH, stamp, toggled, WEEKDAYS, whenText, type ScheduleDraft } from '../../shared/schedule'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { channelTitle } from './ChatExtras'
import { MAX_REFS, refTitle, type AskRef } from './AskAttach'
import { MODE_INFO } from './AgentMode'
import { Help, Icon, IconButton } from './Icon'
import { PeoplePicker, sigilAt, TagPicker, TagRulesButton } from './TagPicker'

const KIND_ICON: Record<ScheduleWhen['kind'], string> = { time: 'clock', every: 'reset', event: 'calendar', chat: 'chat' }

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

function ScheduleForm({ draft, projects, spaces, channels, onDone, onError }: { draft: ScheduleDraft; projects: { id: string; name: string }[]; spaces: WorkspaceInfo[]; channels: Map<string, ChannelInfo[]>; onDone(): void; onError(e: unknown): void }) {
  const [d, setD] = useState(draft)
  const [busy, setBusy] = useState(false)
  // #·@ 고르기: key면 글자를 쳐서 연 것(Esc로 닫으면 그 글자를 넣는다)
  const [tag, setTag] = useState<{ sigil: '#' | '@'; key: boolean } | null>(null)
  const set = (p: Partial<ScheduleDraft>) => setD((v) => ({ ...v, ...p }))
  const addRef = (r: AskRef) =>
    setD((v) => {
      const next = { ...r, title: r.title || r.link }
      // 같은 것을 다시 고르면 그 자리의 것을 바꾼다(채널의 기간을 바꿔 고를 때)
      if (v.refs.some((x) => x.link === r.link)) return { ...v, refs: v.refs.map((x) => (x.link === r.link ? next : x)) }
      return v.refs.length >= MAX_REFS ? v : { ...v, refs: [...v.refs, next] }
    })
  const closeTag = (literal?: boolean) => {
    if (literal && tag?.key) setD((v) => ({ ...v, prompt: v.prompt + tag.sigil }))
    setTag(null)
  }
  const { past, moded, badWindow, input } = checkDraft(d)
  const save = () => {
    if (!input || busy) return
    setBusy(true)
    void cmd('agent.saveSchedule', input)
      .then(onDone, onError)
      .finally(() => setBusy(false))
  }
  const list = channels.get(d.ws) ?? []
  const dayPicker = (help: string, hidden: boolean) => (
    <div className="sched-days" role="group" aria-label={t('Days')} hidden={hidden}>
      <span>
        {t('Days')}
        <Help text={help} />
      </span>
      <div>
        {DAYS.map((name, i) => (
          <button key={i} type="button" data-testid={`sched-day-${i}`} aria-pressed={d.days.includes(i)} className={d.days.includes(i) ? 'on' : ''} onClick={() => set({ days: d.days.includes(i) ? d.days.filter((x) => x !== i) : [...d.days, i].sort() })}>
            {name()}
          </button>
        ))}
      </div>
    </div>
  )
  return (
    <div className="sched-form" data-testid="sched-form">
      <label>
        <span>{t('Name')}</span>
        <input data-testid="sched-name" value={d.name} maxLength={80} autoFocus placeholder={t('For example: Morning summary')} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <div className="sched-prompt">
        <div className="sched-prompt-head">
          <span>
            {t('Request')}
            <Help text={t('Write it the way you would in the Work tab. The AI starts a new conversation each time, so include everything it needs. Use # to point to a channel, message, form, note or file, and @ for a person.')} />
          </span>
          <span className="spacer" />
          <IconButton icon="hash" label={t('Point to a channel, message, form, note, file or event (or type #)')} data-testid="sched-tag" aria-pressed={tag?.sigil === '#'} onClick={() => setTag((v) => (v?.sigil === '#' ? null : { sigil: '#', key: false }))} />
          <IconButton icon="at" label={t('Point to a person (or type @)')} data-testid="sched-person" aria-pressed={tag?.sigil === '@'} onClick={() => setTag((v) => (v?.sigil === '@' ? null : { sigil: '@', key: false }))} />
          <TagRulesButton />
        </div>
        <textarea
          data-testid="sched-prompt"
          value={d.prompt}
          rows={4}
          maxLength={20000}
          aria-label={t('Request')}
          placeholder={t('For example: Summarize today’s schedule, tasks due and unread chat.')}
          onChange={(e) => set({ prompt: e.target.value })}
          onKeyDown={(e) => {
            const sig = e.nativeEvent.isComposing ? null : sigilAt(e.currentTarget, e.key)
            if (sig === '#' || sig === '@') (e.preventDefault(), e.stopPropagation(), setTag({ sigil: sig, key: true }))
          }}
        />
        {tag?.sigil === '#' && <TagPicker onPick={(r) => (addRef(r), setTag(null))} onClose={closeTag} />}
        {tag?.sigil === '@' && <PeoplePicker onPick={(r) => (addRef(r), setTag(null))} onClose={closeTag} />}
        {d.refs.length > 0 && (
          <ul className="ask-chips" data-testid="sched-refs" aria-label={t('Attached')}>
            {d.refs.map((r) => (
              <li key={r.link} className="ask-chip" data-testid="sched-ref" title={r.link}>
                <Icon name={r.kind === 'person' || r.kind === 'group' ? 'at' : r.kind === 'form' ? 'form' : r.range || r.kind === 'message' ? 'chat' : 'link'} />
                <span className="ask-chip-name">{refTitle(r)}</span>
                <IconButton icon="close" label={t('Remove')} data-testid="sched-ref-remove" onClick={() => set({ refs: d.refs.filter((x) => x.link !== r.link) })} />
              </li>
            ))}
          </ul>
        )}
      </div>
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
          <select data-testid="sched-kind" value={d.kind} onChange={(e) => set({ kind: e.target.value as ScheduleDraft['kind'] })}>
            <option value="time">{t('At a set time')}</option>
            <option value="every">{t('At a set interval')}</option>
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
          {!d.once && (
            <label>
              <span>{t('Repeat')}</span>
              <select data-testid="sched-repeat" value={d.repeat} onChange={(e) => set({ repeat: e.target.value as ScheduleDraft['repeat'] })}>
                <option value="week">{t('Every week')}</option>
                <option value="month">{t('Every month')}</option>
              </select>
            </label>
          )}
          {dayPicker(t('Pick none to run every day. If the app was closed at that time, it runs once when you open it within 12 hours.'), d.once || d.repeat === 'month')}
        </div>
      )}
      {d.kind === 'time' && !d.once && d.repeat === 'month' && (
        <div className="sched-row" data-testid="sched-month">
          <label>
            <span>
              {t('Which day')}
              <Help text={t('For example, the 1st, the last day, or the first Monday. A day the month doesn’t have (like the 31st) means its last day. If the app was closed at that time, it runs once when you open it within 12 hours.')} />
            </span>
            <select data-testid="sched-month-by" value={d.monthBy} onChange={(e) => set({ monthBy: e.target.value as ScheduleDraft['monthBy'] })}>
              <option value="day">{t('A date')}</option>
              <option value="nth">{t('A weekday')}</option>
            </select>
          </label>
          {d.monthBy === 'day' ? (
            <>
              <label>
                <span>{t('Date')}</span>
                <select data-testid="sched-mday" value={d.mday} onChange={(e) => set({ mday: Number(e.target.value) })}>
                  {Array.from({ length: 31 }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>
                      {t('day {n}', { n })}
                    </option>
                  ))}
                  <option value={-1}>{t('the last day')}</option>
                </select>
              </label>
              <label className="sched-on sched-workday">
                <input type="checkbox" data-testid="sched-workday" checked={d.workday} onChange={(e) => set({ workday: e.target.checked })} />
                {t('On a weekend, the Friday before')}
              </label>
            </>
          ) : (
            <>
              <label>
                <span>{t('Week')}</span>
                <select data-testid="sched-mweek" value={d.mweek} onChange={(e) => set({ mweek: Number(e.target.value) })}>
                  {[1, 2, 3, 4, -1].map((n) => (
                    <option key={n} value={n}>
                      {NTH[String(n)]()}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>{t('Weekday')}</span>
                <select data-testid="sched-mweekday" value={d.mweekday} onChange={(e) => set({ mweekday: Number(e.target.value) })}>
                  {[1, 2, 3, 4, 5, 6, 0].map((n) => (
                    <option key={n} value={n}>
                      {WEEKDAYS[n]()}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
        </div>
      )}
      {d.kind === 'every' && (
        <div className="sched-row" data-testid="sched-every">
          <label>
            <span>
              {t('Every')}
              <Help text={t('Each run uses the AI, so the shortest interval is 15 minutes. If the previous run is still going, that turn is skipped. Turns missed while the app was closed are not made up; it waits for the next one.')} />
            </span>
            <select data-testid="sched-minutes" value={d.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })}>
              {SCHEDULE_EVERY.map((n) => (
                <option key={n} value={n}>
                  {everyText(n)}
                </option>
              ))}
            </select>
          </label>
          <label className="sched-on sched-window">
            <input type="checkbox" data-testid="sched-window" checked={d.window} onChange={(e) => set({ window: e.target.checked })} />
            {t('Only between')}
          </label>
          {d.window && (
            <span className="sched-window-times">
              <input type="time" data-testid="sched-from" aria-label={t('From')} value={d.from} onChange={(e) => set({ from: e.target.value })} />
              <span className="faint">–</span>
              <input type="time" data-testid="sched-to" aria-label={t('To')} value={d.to} onChange={(e) => set({ to: e.target.value })} />
            </span>
          )}
          {dayPicker(t('Pick none to run every day.'), false)}
        </div>
      )}
      {moded && (
        <div className="sched-row" data-testid="sched-mode-row">
          <label>
            <span>
              {t('Mode')}
              <Help text={t('A schedule may run while you are away. Without asking: edits files and runs commands without asking. App actions such as posting to chat still ask, unless you chose “Always allow” for them. If the request points to what others wrote (a channel, message or form), it always runs in Normal mode.')} />
            </span>
            <select data-testid="sched-mode" value={d.mode} onChange={(e) => set({ mode: e.target.value as AgentMode })}>
              {(['default', 'bypass', 'plan'] as const).map((m) => (
                <option key={m} value={m}>
                  {MODE_INFO[m].name()}
                </option>
              ))}
            </select>
          </label>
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
            <select data-testid="sched-on" value={d.on} onChange={(e) => set({ on: e.target.value as ScheduleDraft['on'] })}>
              <option value="mention">{t('Only ones that mention me')}</option>
              <option value="message">{t('Every new message')}</option>
            </select>
          </label>
        </div>
      )}
      {badWindow && (
        <p className="agent-error sched-past" data-testid="sched-bad-window">
          {t('The start of the time range must be earlier than its end.')}
        </p>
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
        {d.kind !== 'every' && (
        <label className="sched-on">
          <input type="checkbox" data-testid="sched-once" checked={d.once} onChange={(e) => set({ once: e.target.checked, ...(e.target.checked && !d.date ? { date: firstDate(d.at) } : {}) })} />
          {t('Run only once')}
          <Help text={t('Turns itself off after it runs once. Running it now with the button does not count. For a set time, pick the date it should run.')} />
        </label>
        )}
        <span className="spacer" />
        <button type="button" data-testid="sched-cancel" onClick={onDone}>
          {t('Cancel')}
        </button>
        <button type="button" className="primary" data-testid="sched-save" disabled={!input || busy} onClick={save}>
          {t('Save')}
        </button>
      </div>
    </div>
  )
}

export function SchedulesView({ projects, project, onOpenThread, onError }: { projects: { id: string; name: string }[]; project: string; onOpenThread(project: string, thread: string): void; onError(e: unknown): void }) {
  const [list, setList] = useState<AgentSchedule[] | null>(null)
  const [edit, setEdit] = useState<ScheduleDraft | null>(null)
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
  const toggle = (s: AgentSchedule) => void cmd('agent.saveSchedule', toggled(s)).catch(onError)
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
        <Help text={t('Set a request and when to run it. While the app is open, it sends the request to the AI at that time; the answer goes to that project’s conversations and you get a notification. Only you can make schedules here; the AI can’t.')} testid="sched-help" />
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
                {s.mode && (
                  <span className="chip sched-mode" data-testid="sched-mode-chip" data-tip={MODE_INFO[s.mode].detail()}>
                    <Icon name={MODE_INFO[s.mode].icon} /> {MODE_INFO[s.mode].name()}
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
