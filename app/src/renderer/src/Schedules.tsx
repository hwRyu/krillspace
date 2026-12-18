// 예약(작업 탭의 시계 단추): 맡길 글을 미리 적어 두면 정한 때에 앱이 AI에게 맡긴다. 결과는 그 업무의 대화로 남는다.
// 시작하는 때: 시간(매일·요일, 또는 매달 며칠·몇째 주 무슨 요일), 정한 간격마다(시간대·요일), 일정 알림이 울릴 때, 채널에 새 글이 올 때.
// 사용자가 만든 시간·간격 예약은 모드(보통·계획만·묻지 않고)를 고른다. 플러그인이 만든 것, 남이 쓴 글로 시작하는 것은 늘 보통. '한 번만'을 켜면 한 번 돈 뒤 꺼지고, 시간 예약은 날짜를 정한다.
// 요청 내용 칸에서는 작업 탭처럼 #(채널·메시지·양식·노트 등)과 @(사람)로 붙인다. 붙인 것은 예약에 저장되고 돌 때마다 그때 기준으로 글이 된다(메인).
// 저장과 실행은 메인이 한다(agent/schedules.ts).
import { useCallback, useEffect, useState } from 'react'
import { SCHEDULE_EVERY, type AgentMode, type AgentSchedule, type ChannelInfo, type ScheduleMonth, type ScheduleWhen, type WorkspaceInfo } from '../../shared/api'
import type { RefLine } from '../../shared/askRefs'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { channelTitle } from './ChatExtras'
import { MAX_REFS, refTitle, type AskRef } from './AskAttach'
import { MODE_INFO } from './AgentMode'
import { Help, Icon, IconButton } from './Icon'
import { PeoplePicker, sigilAt, TagPicker, TagRulesButton } from './TagPicker'

const DAYS = [() => t('Sun'), () => t('Mon'), () => t('Tue'), () => t('Wed'), () => t('Thu'), () => t('Fri'), () => t('Sat')]
const WEEKDAYS = [() => t('Sunday'), () => t('Monday'), () => t('Tuesday'), () => t('Wednesday'), () => t('Thursday'), () => t('Friday'), () => t('Saturday')]
/** 몇째 주: 1~4, -1은 마지막 */
const NTH: Record<string, () => string> = { '1': () => t('First'), '2': () => t('Second'), '3': () => t('Third'), '4': () => t('Fourth'), '-1': () => t('Last') }

/** 매달 도는 날을 짧게: "15일", "마지막 날", "첫째 월요일" */
export function monthText(m: ScheduleMonth): string {
  if ('day' in m) {
    const day = m.day === -1 ? t('the last day') : t('day {n}', { n: m.day })
    return m.workday ? t('{day} (the weekday before, if it falls on a weekend)', { day }) : day
  }
  return t('the {nth} {weekday}', { nth: NTH[String(m.week)](), weekday: WEEKDAYS[m.weekday]() })
}
const KIND_ICON: Record<ScheduleWhen['kind'], string> = { time: 'clock', every: 'reset', event: 'calendar', chat: 'chat' }

/** 간격을 짧게: "30분", "2시간" */
export function everyText(minutes: number): string {
  return minutes < 60 ? t('{n} min', { n: minutes }) : minutes === 60 ? t('1 hour') : t('{n} hours', { n: minutes / 60 })
}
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
      if (w.month) return t('Every month on {day} at {time}', { day: monthText(w.month), time: w.at })
      if (!w.days.length || w.days.length === 7) return t('Every day at {time}', { time: w.at })
      return t('{days} at {time}', { days: w.days.map((d) => DAYS[d]()).join('·'), time: w.at })
    }
    if (w.kind === 'every') {
      const every = t('Every {interval}', { interval: everyText(w.minutes) })
      const days = w.days.length && w.days.length < 7 ? ` · ${w.days.map((d) => DAYS[d]()).join('·')}` : ''
      return `${every}${w.from && w.to ? ` · ${w.from}–${w.to}` : ''}${days}`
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
  /** #·@로 붙인 것 */
  refs: AskRef[]
  kind: ScheduleWhen['kind']
  at: string
  days: number[]
  /** 시간 예약의 반복: 매주(요일, 안 고르면 매일) 또는 매달 */
  repeat: 'week' | 'month'
  /** 매달: 며칠로(day) 또는 몇째 주 무슨 요일로(nth) */
  monthBy: 'day' | 'nth'
  mday: number
  workday: boolean
  mweek: number
  mweekday: number
  match: string
  ws: string
  channel: string
  on: 'mention' | 'message'
  enabled: boolean
  once: boolean
  /** 한 번만 도는 시간 예약의 날짜(YYYY-MM-DD) */
  date: string
  /** 간격 예약: 간격(분), 시간대를 정했는가와 그 시작·끝 */
  minutes: number
  window: boolean
  from: string
  to: string
  /** 실행의 모드(사용자가 만든 시간·간격 예약만) */
  mode: AgentMode
  /** 만든 플러그인(있으면 모드를 고르지 않는다) */
  by?: string
}

const draftOf = (s: AgentSchedule | undefined, project: string): Draft => ({
  id: s?.id,
  name: s?.name ?? '',
  project: s?.project ?? project,
  prompt: s?.prompt ?? '',
  refs: (s?.refs ?? []).map((r) => ({ ...r })),
  kind: s?.when.kind ?? 'time',
  at: s?.when.kind === 'time' ? s.when.at : '09:00',
  days: s?.when.kind === 'time' || s?.when.kind === 'every' ? s.when.days : [],
  ...monthDraft(s?.when.kind === 'time' ? s.when.month : undefined),
  match: s?.when.kind === 'event' ? (s.when.match ?? '') : '',
  ws: s?.when.kind === 'chat' ? s.when.ws : '',
  channel: s?.when.kind === 'chat' ? s.when.channel : '',
  on: s?.when.kind === 'chat' ? s.when.on : 'mention',
  enabled: s?.enabled ?? true,
  once: !!s?.once,
  date: s?.when.kind === 'time' ? (s.when.date ?? '') : '',
  minutes: s?.when.kind === 'every' ? s.when.minutes : 30,
  window: s?.when.kind === 'every' && !!s.when.from,
  from: s?.when.kind === 'every' && s.when.from ? s.when.from : '09:00',
  to: s?.when.kind === 'every' && s.when.to ? s.when.to : '18:00',
  mode: s?.mode ?? 'default',
  by: s?.by,
})

function monthDraft(m: ScheduleMonth | undefined): Pick<Draft, 'repeat' | 'monthBy' | 'mday' | 'workday' | 'mweek' | 'mweekday'> {
  const base = { repeat: 'week' as const, monthBy: 'day' as const, mday: 1, workday: false, mweek: 1, mweekday: 1 }
  if (!m) return base
  return 'day' in m ? { ...base, repeat: 'month', mday: m.day, workday: !!m.workday } : { ...base, repeat: 'month', monthBy: 'nth', mweek: m.week, mweekday: m.weekday }
}

/** 붙인 것 중 예약에 저장할 것(글로 바꿀 때 쓰는 것만. 업무 대화는 붙이지 않는다) */
const refLines = (refs: AskRef[]): RefLine[] =>
  refs
    .filter((r) => r.kind !== 'thread')
    .map((r) => ({
      title: r.title,
      link: r.link,
      ...(r.kind ? { kind: r.kind as RefLine['kind'] } : {}),
      ...(r.range ? { range: r.range } : {}),
      ...(r.read ? { read: r.read } : {}),
      ...(r.ws ? { ws: r.ws } : {}),
      ...(r.channel ? { channel: r.channel } : {}),
      ...(r.form ? { form: r.form } : {}),
      ...(r.user ? { user: r.user } : {}),
      ...(r.people ? { people: r.people } : {}),
    }))

const whenOf = (d: Draft): ScheduleWhen | undefined => {
  if (d.kind === 'time') {
    if (!/^\d\d:\d\d$/.test(d.at)) return undefined
    // 한 번만: 날짜를 정한다(요일은 쓰지 않는다)
    if (d.once) return /^\d{4}-\d\d-\d\d$/.test(d.date) ? { kind: 'time', at: d.at, days: [], date: d.date } : undefined
    if (d.repeat === 'month') return { kind: 'time', at: d.at, days: [], month: d.monthBy === 'day' ? { day: d.mday, ...(d.workday ? { workday: true } : {}) } : { week: d.mweek, weekday: d.mweekday } }
    return { kind: 'time', at: d.at, days: d.days }
  }
  if (d.kind === 'every') {
    if (!d.window) return { kind: 'every', minutes: d.minutes, days: d.days }
    // 시간대는 시작이 끝보다 앞이어야 한다(밤을 넘기지 않는다)
    return /^\d\d:\d\d$/.test(d.from) && /^\d\d:\d\d$/.test(d.to) && d.from < d.to ? { kind: 'every', minutes: d.minutes, from: d.from, to: d.to, days: d.days } : undefined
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
  // #·@ 고르기: key면 글자를 쳐서 연 것(Esc로 닫으면 그 글자를 넣는다)
  const [tag, setTag] = useState<{ sigil: '#' | '@'; key: boolean } | null>(null)
  const set = (p: Partial<Draft>) => setD((v) => ({ ...v, ...p }))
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
  const when = whenOf(d)
  // 켜 두는 한 번짜리의 때가 이미 지났으면 저장하지 않는다(돌 일이 없다)
  const past = d.enabled && when?.kind === 'time' && !!when.date && !(momentOf(when.date, when.at) > Date.now())
  const ok = !!d.name.trim() && !!d.prompt.trim() && !!when && !past
  // 모드: 사용자가 만든 시간·간격 예약만 고른다
  const moded = !d.by && (d.kind === 'time' || d.kind === 'every')
  const badWindow = d.kind === 'every' && d.window && !when
  const save = () => {
    if (!ok || busy) return
    setBusy(true)
    void cmd('agent.saveSchedule', { ...(d.id ? { id: d.id } : {}), name: d.name.trim(), project: d.project, prompt: d.prompt.trim(), refs: refLines(d.refs), when: when!, enabled: d.enabled, ...(d.once && d.kind !== 'every' ? { once: true } : {}), ...(moded && d.mode !== 'default' ? { mode: d.mode } : {}) })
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
          <select data-testid="sched-kind" value={d.kind} onChange={(e) => set({ kind: e.target.value as Draft['kind'] })}>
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
              <select data-testid="sched-repeat" value={d.repeat} onChange={(e) => set({ repeat: e.target.value as Draft['repeat'] })}>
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
            <select data-testid="sched-month-by" value={d.monthBy} onChange={(e) => set({ monthBy: e.target.value as Draft['monthBy'] })}>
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
            <select data-testid="sched-on" value={d.on} onChange={(e) => set({ on: e.target.value as Draft['on'] })}>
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
  // 켜고 끌 때도 붙인 것은 그대로(빼면 지워진다)
  const toggle = (s: AgentSchedule) => void cmd('agent.saveSchedule', { id: s.id, name: s.name, project: s.project, prompt: s.prompt, ...(s.refs ? { refs: s.refs } : {}), when: s.when, enabled: !s.enabled, ...(s.once ? { once: true } : {}), ...(s.mode ? { mode: s.mode } : {}) }).catch(onError)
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
