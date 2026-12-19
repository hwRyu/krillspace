// 폰의 예약(작업 탭의 시계 단추): 걸어 둔 예약을 보고, 켜고 끄고, 지금 돌리고, 새로 걸거나 고치고 지운다.
// 무엇을 고르고 어떻게 저장하는지는 PC의 예약 화면과 같다(shared/schedule). 도는 것은 PC다.
import { useCallback, useEffect, useRef, useState } from 'react'
import { SCHEDULE_EVERY, type AgentMode, type AgentRun, type AgentSchedule, type ScheduleWhen } from '../shared/api'
import { rangeLabel, type RefLine } from '../shared/askRefs'
import { t } from '../shared/i18n'
import type { MobileAiPlace } from '../shared/mobileWire'
import { checkDraft, DAYS, dayText, draftOf, everyText, firstDate, NTH, stamp, toggled, WEEKDAYS, whenText, type ScheduleDraft } from '../shared/schedule'
import { channelTitle } from '../shared/tags'
import { RefPicker, useAiPlaces } from './RefPicker'
import { Head, Icon, useApp } from './ui'

/** 예약 하나에 붙일 수 있는 수(메인의 MAX_SCHEDULE_REFS) */
const MAX_REFS = 10
const ICON: Record<ScheduleWhen['kind'], string> = { time: 'clock', every: 'repeat', event: 'calendar', chat: 'chat' }
const MODES: Record<AgentMode, () => string> = { default: () => t('Normal'), bypass: () => t('Without asking'), plan: () => t('Plan only') }

type Project = { id: string; name: string }
const projectName = (p: Project) => (p.id === 'default' ? t('Default project') : p.name)

export function SchedulesPage({ projects, project, onBack, onOpen }: { projects: Project[]; project: string; onBack(): void; onOpen(project: string, thread: string): void }) {
  const { client, state, fail } = useApp()
  const [list, setList] = useState<AgentSchedule[] | null>(null)
  const [edit, setEdit] = useState<ScheduleDraft | null>(null)
  const places = useAiPlaces()
  const load = useCallback(() => void client.call<AgentSchedule[]>({ m: 'schedules' }).then(setList, fail), [client, fail])
  useEffect(() => {
    if (state === 'ready') load()
  }, [state, load])
  useEffect(() => client.onEvent((e) => e.ev === 'agent.schedules' && load()), [client, load])
  if (edit) return <Editor draft={edit} projects={projects} places={places} onDone={() => (setEdit(null), load())} onBack={() => setEdit(null)} />
  const channelName = (w: ScheduleWhen) => {
    const c = w.kind === 'chat' ? places?.find((p) => p.id === w.ws)?.channels.find((x) => x.id === w.channel) : undefined
    return c && channelTitle(c)
  }
  const run = (s: AgentSchedule) => void client.call<AgentRun>({ m: 'scheduleRun', id: s.id }).then((r) => r.thread && onOpen(s.project, r.thread), fail)
  return (
    <>
      <Head back={onBack} title={t('Schedules')} />
      <main className="m-body" data-testid="m-schedules">
        <button className="m-new m-wide" onClick={() => setEdit(draftOf(undefined, project))} data-testid="m-sched-new">
          + {t('New schedule')}
        </button>
        {list?.length === 0 && <p className="m-faint">{t('Nothing scheduled yet. For example: a summary of the day every morning at 9, meeting prep when an event reminder goes off, or a digest when someone mentions you in a channel.')}</p>}
        {list?.map((s) => (
          <section key={s.id} className={`m-sched${s.enabled ? '' : ' off'}`} data-testid="m-sched">
            <div className="m-sched-top">
              <Icon name={ICON[s.when.kind]} size={20} />
              <button className="m-sched-what" onClick={() => setEdit(draftOf(s, project))} data-testid="m-sched-edit">
                <strong>{s.name}</strong>
                <small>{whenText(s.when, channelName(s.when), s.once)}</small>
                <small>
                  {[
                    projects.length > 1 ? projectName(projects.find((p) => p.id === s.project) ?? { id: '', name: t('(deleted project)') }) : '',
                    s.by ? t('by plugin {plugin}', { plugin: s.by }) : '',
                    s.mode ? MODES[s.mode]() : '',
                    s.next !== undefined ? t('next {time}', { time: stamp(s.next) }) : '',
                    s.lastAt !== undefined ? t('last {time}', { time: stamp(s.lastAt) }) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
                {s.lastCode && <small className="m-err">{t('could not start ({code})', { code: s.lastCode })}</small>}
              </button>
              <input type="checkbox" role="switch" className="m-switch" aria-label={t('On')} checked={s.enabled} onChange={() => void client.call({ m: 'scheduleSave', input: toggled(s) }).then(load, fail)} data-testid="m-sched-toggle" />
            </div>
            <div className="m-sched-do">
              <button onClick={() => run(s)} data-testid="m-sched-run">
                <Icon name="play" size={18} /> {t('Run it now')}
              </button>
              {s.thread && (
                <button onClick={() => onOpen(s.project, s.thread!)}>
                  <Icon name="chat" size={18} /> {t('Open its results')}
                </button>
              )}
            </div>
          </section>
        ))}
      </main>
    </>
  )
}

function Editor({ draft, projects, places, onDone, onBack }: { draft: ScheduleDraft; projects: Project[]; places: MobileAiPlace[] | null; onDone(): void; onBack(): void }) {
  const { client, fail } = useApp()
  const [d, setD] = useState(draft)
  const [busy, setBusy] = useState(false)
  // 자료(#)·사람(@) 고르기: typed면 글자를 쳐서 연 것(그냥 닫으면 그 글자를 남긴다)
  const [tag, setTag] = useState<{ sigil: '#' | '@'; typed: boolean } | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const set = (p: Partial<ScheduleDraft>) => setD((v) => ({ ...v, ...p }))
  const { past, moded, badWindow, input } = checkDraft(d)
  const go = (p: Promise<unknown>) => (setBusy(true), void p.then(onDone, fail).finally(() => setBusy(false)))
  const remove = () => {
    if (confirm(t('Delete the schedule “{name}”? Its past results stay in the conversation.', { name: draft.name }))) go(client.call({ m: 'scheduleRemove', id: d.id! }))
  }
  // 글 끝에서(앞이 비었거나 빈칸) #·@를 치면 고르기 화면이 뜬다(PC와 같다)
  const typed = (text: string) => {
    const m = text.length === d.prompt.length + 1 && text.startsWith(d.prompt) ? /(?:^|\s)([#@])$/.exec(text) : null
    set({ prompt: text })
    if (m) setTag({ sigil: m[1] as '#' | '@', typed: true })
  }
  const addRef = (r: RefLine) => {
    setD((v) => ({
      ...v,
      prompt: tag?.typed ? v.prompt.slice(0, -1) : v.prompt,
      // 같은 것을 다시 고르면 그 자리의 것을 바꾼다(채널의 기간을 바꿔 고를 때)
      refs: v.refs.some((x) => x.link === r.link) ? v.refs.map((x) => (x.link === r.link ? r : x)) : v.refs.length >= MAX_REFS ? v.refs : [...v.refs, r],
    }))
    setTag(null)
  }
  const days = (
    <div className="m-field">
      <span className="m-label">{t('Days')}</span>
      <div className="m-toggles m-days">
        {DAYS.map((name, i) => (
          <button key={i} type="button" aria-pressed={d.days.includes(i)} className={d.days.includes(i) ? 'on' : ''} onClick={() => set({ days: d.days.includes(i) ? d.days.filter((x) => x !== i) : [...d.days, i].sort() })}>
            {name()}
          </button>
        ))}
      </div>
      <span className="m-faint">{t('Pick none to run every day.')}</span>
    </div>
  )
  const channels = places?.find((p) => p.id === d.ws)?.channels ?? []
  return (
    <>
      <Head back={onBack} title={d.id ? t('Edit schedule') : t('New schedule')} />
      <main className="m-body" data-testid="m-sched-form">
        <label className="m-field">
          <span className="m-label">{t('Name')}</span>
          <input value={d.name} maxLength={80} placeholder={t('For example: Morning summary')} onChange={(e) => set({ name: e.target.value })} data-testid="m-sched-name" />
        </label>
        <div className="m-field">
          <span className="m-label m-label-row">
            {t('Request')}
            <button type="button" aria-label={t('Point to a place or resource (#)')} onClick={() => setTag({ sigil: '#', typed: false })} data-testid="m-sched-hash">
              #
            </button>
            <button type="button" aria-label={t('Point to a person or group (@)')} onClick={() => setTag({ sigil: '@', typed: false })} data-testid="m-sched-at-sign">
              @
            </button>
          </span>
          <textarea ref={area} rows={4} maxLength={20000} value={d.prompt} aria-label={t('Request')} placeholder={t('For example: Summarize today’s schedule, tasks due and unread chat.')} onChange={(e) => typed(e.target.value)} data-testid="m-sched-prompt" />
          {d.refs.length > 0 && (
            <div className="m-refs">
              {d.refs.map((r) => (
                <span key={r.link} className="m-chip" data-testid="m-sched-ref">
                  <span className="m-chip-name">{r.range ? `${r.title} · ${rangeLabel(r.range)}` : r.title}</span>
                  <button type="button" aria-label={t('Remove')} onClick={() => set({ refs: d.refs.filter((x) => x.link !== r.link) })}>
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
        {projects.length > 1 && (
          <label className="m-field">
            <span className="m-label">{t('Project')}</span>
            <select value={d.project} onChange={(e) => set({ project: e.target.value })}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectName(p)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="m-field">
          <span className="m-label">{t('Starts')}</span>
          <select value={d.kind} onChange={(e) => set({ kind: e.target.value as ScheduleDraft['kind'] })} data-testid="m-sched-kind">
            <option value="time">{t('At a set time')}</option>
            <option value="every">{t('At a set interval')}</option>
            <option value="event">{t('When an event reminder goes off')}</option>
            <option value="chat" disabled={!places?.length}>
              {t('When a message arrives in a channel')}
            </option>
          </select>
        </label>
        {d.kind === 'time' && (
          <>
            <div className="m-fields">
              <label className="m-field">
                <span className="m-label">{t('Time')}</span>
                <input type="time" value={d.at} onChange={(e) => set({ at: e.target.value })} data-testid="m-sched-time" />
              </label>
              {d.once ? (
                <label className="m-field">
                  <span className="m-label">{t('Date')}</span>
                  <input type="date" value={d.date} min={dayText(new Date())} onChange={(e) => set({ date: e.target.value })} />
                </label>
              ) : (
                <label className="m-field">
                  <span className="m-label">{t('Repeat')}</span>
                  <select value={d.repeat} onChange={(e) => set({ repeat: e.target.value as ScheduleDraft['repeat'] })}>
                    <option value="week">{t('Every week')}</option>
                    <option value="month">{t('Every month')}</option>
                  </select>
                </label>
              )}
            </div>
            {!d.once && d.repeat === 'week' && days}
            {!d.once && d.repeat === 'month' && (
              <>
                <div className="m-fields">
                  <label className="m-field">
                    <span className="m-label">{t('Which day')}</span>
                    <select value={d.monthBy} onChange={(e) => set({ monthBy: e.target.value as ScheduleDraft['monthBy'] })}>
                      <option value="day">{t('A date')}</option>
                      <option value="nth">{t('A weekday')}</option>
                    </select>
                  </label>
                  {d.monthBy === 'day' ? (
                    <label className="m-field">
                      <span className="m-label">{t('Date')}</span>
                      <select value={d.mday} onChange={(e) => set({ mday: Number(e.target.value) })}>
                        {Array.from({ length: 31 }, (_, i) => i + 1).map((n) => (
                          <option key={n} value={n}>
                            {t('day {n}', { n })}
                          </option>
                        ))}
                        <option value={-1}>{t('the last day')}</option>
                      </select>
                    </label>
                  ) : (
                    <>
                      <label className="m-field">
                        <span className="m-label">{t('Week')}</span>
                        <select value={d.mweek} onChange={(e) => set({ mweek: Number(e.target.value) })}>
                          {[1, 2, 3, 4, -1].map((n) => (
                            <option key={n} value={n}>
                              {NTH[String(n)]()}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="m-field">
                        <span className="m-label">{t('Weekday')}</span>
                        <select value={d.mweekday} onChange={(e) => set({ mweekday: Number(e.target.value) })}>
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
                {d.monthBy === 'day' && (
                  <label className="m-check">
                    <input type="checkbox" checked={d.workday} onChange={(e) => set({ workday: e.target.checked })} />
                    <span>{t('On a weekend, the Friday before')}</span>
                  </label>
                )}
              </>
            )}
          </>
        )}
        {d.kind === 'every' && (
          <>
            <label className="m-field">
              <span className="m-label">{t('Every')}</span>
              <select value={d.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })}>
                {SCHEDULE_EVERY.map((n) => (
                  <option key={n} value={n}>
                    {everyText(n)}
                  </option>
                ))}
              </select>
            </label>
            <label className="m-check">
              <input type="checkbox" checked={d.window} onChange={(e) => set({ window: e.target.checked })} />
              <span>{t('Only between')}</span>
            </label>
            {d.window && (
              <div className="m-fields">
                <label className="m-field">
                  <span className="m-label">{t('From')}</span>
                  <input type="time" value={d.from} onChange={(e) => set({ from: e.target.value })} />
                </label>
                <label className="m-field">
                  <span className="m-label">{t('To')}</span>
                  <input type="time" value={d.to} onChange={(e) => set({ to: e.target.value })} />
                </label>
              </div>
            )}
            {days}
          </>
        )}
        {d.kind === 'event' && (
          <label className="m-field">
            <span className="m-label">{t('Only events with this in the title (optional)')}</span>
            <input value={d.match} maxLength={100} placeholder={t('For example: weekly')} onChange={(e) => set({ match: e.target.value })} />
          </label>
        )}
        {d.kind === 'chat' && (
          <>
            <label className="m-field">
              <span className="m-label">{t('Workspace')}</span>
              <select value={d.ws} onChange={(e) => set({ ws: e.target.value, channel: '' })}>
                <option value="">{t('Choose…')}</option>
                {places?.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="m-field">
              <span className="m-label">{t('Channel')}</span>
              <select value={d.channel} disabled={!d.ws} onChange={(e) => set({ channel: e.target.value })}>
                <option value="">{t('Choose…')}</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {channelTitle(c)}
                  </option>
                ))}
              </select>
            </label>
            <label className="m-field">
              <span className="m-label">{t('Which messages')}</span>
              <select value={d.on} onChange={(e) => set({ on: e.target.value as ScheduleDraft['on'] })}>
                <option value="mention">{t('Only ones that mention me')}</option>
                <option value="message">{t('Every new message')}</option>
              </select>
            </label>
          </>
        )}
        {moded && (
          <label className="m-field">
            <span className="m-label">{t('Mode')}</span>
            <select value={d.mode} onChange={(e) => set({ mode: e.target.value as AgentMode })}>
              {(['default', 'bypass', 'plan'] as const).map((m) => (
                <option key={m} value={m}>
                  {MODES[m]()}
                </option>
              ))}
            </select>
            {d.mode === 'bypass' && <span className="m-faint">{t('Edits files and runs commands without asking. Use it only for folders you trust. App actions such as posting to chat still ask.')}</span>}
          </label>
        )}
        {d.kind !== 'every' && (
          <label className="m-check">
            <input type="checkbox" checked={d.once} onChange={(e) => set({ once: e.target.checked, ...(e.target.checked && !d.date ? { date: firstDate(d.at) } : {}) })} data-testid="m-sched-once" />
            <span>{t('Run only once')}</span>
          </label>
        )}
        <label className="m-check">
          <input type="checkbox" checked={d.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          <span>{t('On')}</span>
        </label>
        {badWindow && <p className="m-err">{t('The start of the time range must be earlier than its end.')}</p>}
        {past && <p className="m-err">{t('That time has already passed. Pick a later date or time.')}</p>}
        <button className="m-btn m-wide" disabled={!input || busy} onClick={() => input && go(client.call({ m: 'scheduleSave', input }))} data-testid="m-sched-save">
          {t('Save')}
        </button>
        {d.id && (
          <button className="m-btn ghost m-wide m-del" disabled={busy} onClick={remove} data-testid="m-sched-remove">
            {t('Delete')}
          </button>
        )}
      </main>
      {tag && <RefPicker sigil={tag.sigil} places={places} onPick={addRef} onBack={() => (setTag(null), area.current?.focus())} />}
    </>
  )
}
