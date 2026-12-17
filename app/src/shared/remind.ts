// 일정 알림: 고를 수 있는 시점, 시점의 이름, 알림에 보일 "언제", 일정 링크.
// 알림 시점은 시작보다 몇 분 앞인가로 적는다. 종일 일정의 시작은 그날 0시이므로, 전날 오전 9시는 900(15시간 앞), 당일 오전 9시는 -540.

import { t } from './i18n'

/** 시간 일정에 고를 수 있는 알림(분 전) */
export const REMIND_TIMED = [0, 5, 10, 15, 30, 60, 1440] as const
/** 종일 일정에 고를 수 있는 알림: 전날 오전 9시, 전날 오후 6시, 당일 오전 9시 */
export const REMIND_ALL_DAY = [900, 360, -540] as const
/** 내 일정의 기본 알림 */
export const DEFAULT_REMIND = 10
export const DEFAULT_REMIND_ALL_DAY = 900
/** 알림 시점의 범위(분): 당일 하루 안부터 일주일 전까지 */
export const REMIND_MIN = -1440
export const REMIND_MAX = 10080

/** 알림 시점의 이름 */
export function remindLabel(min: number, allDay: boolean): string {
  if (allDay) {
    if (min === 900) return t('The day before at 9:00')
    if (min === 360) return t('The day before at 18:00')
    if (min === -540) return t('On the day at 9:00')
  }
  if (min === 0) return t('At start time')
  if (min < 0) return t('{count} minutes after start', { count: -min })
  if (min % 1440 === 0) return t('{count} days before', { count: min / 1440 })
  if (min % 60 === 0) return t('{count} hours before', { count: min / 60 })
  return t('{count} minutes before', { count: min })
}

const pad = (n: number) => String(n).padStart(2, '0')
const dayIndex = (d: Date) => Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86400000)
/** 일정이 시작하는 때(밀리초). 종일 일정(YYYY-MM-DD)은 이 컴퓨터 시간대의 그날 0시 */
export function startMs(start: string, allDay: boolean): number {
  if (allDay) {
    const [y, m, d] = start.slice(0, 10).split('-').map(Number)
    return new Date(y, m - 1, d).getTime()
  }
  return Date.parse(start)
}

/** 알림에 보일 "언제": 곧 시작, 몇 분 뒤, 오늘·내일 몇 시, 종일 */
export function reminderWhen(start: string, allDay: boolean, now: number): string {
  const s = new Date(startMs(start, allDay))
  const days = dayIndex(s) - dayIndex(new Date(now))
  const date = `${s.getMonth() + 1}/${s.getDate()}`
  if (allDay) return days === 0 ? t('Today, all day') : days === 1 ? t('Tomorrow, all day') : t('{date}, all day', { date })
  const time = `${pad(s.getHours())}:${pad(s.getMinutes())}`
  const mins = Math.round((s.getTime() - now) / 60000)
  if (mins <= 0) return t('Starting now ({time})', { time })
  if (mins < 60) return t('In {count} min ({time})', { count: mins, time })
  return days === 0 ? t('Today {time}', { time }) : days === 1 ? t('Tomorrow {time}', { time }) : t('{date} {time}', { date, time })
}

/** 일정 링크: krillspace://event/<출처>~<시작 밀리초>~<일정 ID(URI 인코딩)> */
export function eventLink(source: string, id: string, start: string, allDay: boolean): string {
  return `krillspace://event/${source}~${startMs(start, allDay)}~${encodeURIComponent(id)}`
}

export function parseEventLink(link: string): { source: string; id: string; at: number } | undefined {
  const m = /^krillspace:\/\/event\/([a-z][a-z0-9]{1,30})~(\d{1,15})~(.{1,3100})$/.exec(link)
  if (!m) return undefined
  try {
    return { source: m[1], at: Number(m[2]), id: decodeURIComponent(m[3]) }
  } catch {
    return undefined
  }
}
