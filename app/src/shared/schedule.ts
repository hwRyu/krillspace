// 예약을 고치는 동안의 모양과 글(언제 도는지). PC의 예약 화면과 폰 웹 앱이 함께 쓴다. 저장과 실행은 메인(agent/schedules.ts).
import type { AgentMode, AgentSchedule, ScheduleMonth, ScheduleWhen } from './api'
import type { RefLine } from './askRefs'
import { t } from './i18n'

/** agent.saveSchedule에 넘기는 것 */
export interface ScheduleInput {
  id?: string
  name: string
  project: string
  prompt: string
  refs?: RefLine[]
  when: ScheduleWhen
  enabled: boolean
  once?: boolean
  mode?: AgentMode
}

export const DAYS = [() => t('Sun'), () => t('Mon'), () => t('Tue'), () => t('Wed'), () => t('Thu'), () => t('Fri'), () => t('Sat')]
export const WEEKDAYS = [() => t('Sunday'), () => t('Monday'), () => t('Tuesday'), () => t('Wednesday'), () => t('Thursday'), () => t('Friday'), () => t('Saturday')]
/** 몇째 주: 1~4, -1은 마지막 */
export const NTH: Record<string, () => string> = { '1': () => t('First'), '2': () => t('Second'), '3': () => t('Third'), '4': () => t('Fourth'), '-1': () => t('Last') }

/** 매달 도는 날을 짧게: "15일", "마지막 날", "첫째 월요일" */
export function monthText(m: ScheduleMonth): string {
  if ('day' in m) {
    const day = m.day === -1 ? t('the last day') : t('day {n}', { n: m.day })
    return m.workday ? t('{day} (the weekday before, if it falls on a weekend)', { day }) : day
  }
  return t('the {nth} {weekday}', { nth: NTH[String(m.week)](), weekday: WEEKDAYS[m.weekday]() })
}
/** 간격을 짧게: "30분", "2시간" */
export function everyText(minutes: number): string {
  return minutes < 60 ? t('{n} min', { n: minutes }) : minutes === 60 ? t('1 hour') : t('{n} hours', { n: minutes / 60 })
}
const pad = (n: number) => String(n).padStart(2, '0')

/** 지난 때·다음 때를 짧게: 오늘이면 시각만 */
export function stamp(at: number): string {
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

export const dayText = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** 한 번만 도는 시간 예약의 처음 날짜: 그 시각이 오늘 아직 안 지났으면 오늘, 지났으면 내일 */
export function firstDate(at: string, now = new Date()): string {
  const [h, m] = at.split(':').map(Number)
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h || 0, m || 0)
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1)
  return dayText(d)
}

/** 날짜와 시각이 가리키는 때(없는 날짜면 NaN) */
export function momentOf(date: string, at: string): number {
  const [y, mo, d] = date.split('-').map(Number)
  const [h, m] = at.split(':').map(Number)
  const x = new Date(y, mo - 1, d, h, m)
  return x.getMonth() === mo - 1 && x.getDate() === d ? x.getTime() : NaN
}

export interface ScheduleDraft {
  id?: string
  name: string
  project: string
  prompt: string
  /** #·@로 붙인 것 */
  refs: RefLine[]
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

export const draftOf = (s: AgentSchedule | undefined, project: string): ScheduleDraft => ({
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

function monthDraft(m: ScheduleMonth | undefined): Pick<ScheduleDraft, 'repeat' | 'monthBy' | 'mday' | 'workday' | 'mweek' | 'mweekday'> {
  const base = { repeat: 'week' as const, monthBy: 'day' as const, mday: 1, workday: false, mweek: 1, mweekday: 1 }
  if (!m) return base
  return 'day' in m ? { ...base, repeat: 'month', mday: m.day, workday: !!m.workday } : { ...base, repeat: 'month', monthBy: 'nth', mweek: m.week, mweekday: m.weekday }
}

/** 붙인 것 중 예약에 저장할 것(글로 바꿀 때 쓰는 것만. 업무 대화는 붙이지 않는다) */
export const refLines = (refs: RefLine[]): RefLine[] =>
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

export const whenOf = (d: ScheduleDraft): ScheduleWhen | undefined => {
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

/** 저장할 수 있는가와 명령에 넘길 것. past: 켜 두는 한 번짜리의 때가 이미 지났다(돌 일이 없다). moded: 모드를 고를 수 있다(사용자가 만든 시간·간격 예약) */
export function checkDraft(d: ScheduleDraft): { when?: ScheduleWhen; past: boolean; moded: boolean; badWindow: boolean; input?: ScheduleInput } {
  const when = whenOf(d)
  const past = d.enabled && when?.kind === 'time' && !!when.date && !(momentOf(when.date, when.at) > Date.now())
  const moded = !d.by && (d.kind === 'time' || d.kind === 'every')
  const ok = !!d.name.trim() && !!d.prompt.trim() && !!when && !past
  return {
    when,
    past,
    moded,
    badWindow: d.kind === 'every' && d.window && !when,
    ...(ok ? { input: { ...(d.id ? { id: d.id } : {}), name: d.name.trim(), project: d.project, prompt: d.prompt.trim(), refs: refLines(d.refs), when: when!, enabled: d.enabled, ...(d.once && d.kind !== 'every' ? { once: true } : {}), ...(moded && d.mode !== 'default' ? { mode: d.mode } : {}) } } : {}),
  }
}

/** 켜고 끌 때 넘길 것. 붙인 것은 그대로(빼면 지워진다) */
export const toggled = (s: AgentSchedule): ScheduleInput => ({ id: s.id, name: s.name, project: s.project, prompt: s.prompt, ...(s.refs ? { refs: s.refs } : {}), when: s.when, enabled: !s.enabled, ...(s.once ? { once: true } : {}), ...(s.mode ? { mode: s.mode } : {}) })
