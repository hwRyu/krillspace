// 빠른 일정 추가: 한 줄 글에서 날짜·시각·길이를 읽고 남은 글을 제목으로 둔다.
// 예) "내일 오후 3시 회의", "12/20 14:00-15:30 설계 검토", "금요일 10시 반 면접 1시간", "다음주 월요일 종일 워크숍"
// 화면(빠른 일정 창, 빠른 메모 창)이 같이 쓴다. 날짜와 시각은 이 컴퓨터의 시간대로 읽는다.
// 읽는 규칙
// - 시각에 오전·오후가 없으면 1~6시는 오후로 본다("3시 회의"). 앞에 0을 붙인 시각(09:00)은 적힌 그대로
// - 날짜 없이 시각만 있는데 그 시각이 오늘 이미 지났으면 내일
// - 시각이 없으면 종일 일정. 끝이 없으면 한 시간
// - 해 없이 적은 날짜가 오늘보다 앞이면 내년, 날만 적은 날짜("20일")가 지났으면 다음 달

export interface QuickEvent {
  /** 날짜·시각을 뺀 나머지. 비어 있을 수 있다 */
  title: string
  allDay: boolean
  start: Date
  /** 끝(포함하지 않음). 종일이면 마지막 날의 다음 날 0시 */
  end: Date
  /** 글에 날짜가 있었는가 */
  hasDate: boolean
  /** 글에 시각이 있었는가 */
  hasTime: boolean
}

export const QUICK_EVENT_MAX = 300

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const daysIn = (y: number, m: number) => new Date(y, m + 1, 0).getDate()
const KO_WD = '일월화수목금토' // i18n-ok
const EN_WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

type Period = 'am' | 'pm'
interface Clock {
  h: number
  m: number
  period?: Period
  /** 오전·오후가 없을 때 1~6시를 오후로 볼까(앞에 0을 붙였으면 아님) */
  guess: boolean
}

// 시각 하나. 묶음: 1 앞의 오전·오후, 2 "N시", 3 "반"·"N분", 4·5 "H:MM", 6 "Npm"의 N, 7 정오, 8 뒤의 am·pm
const PERIOD = '오전|오후|아침|점심|저녁|밤|낮|새벽|am|pm' // i18n-ok
const TIME = String.raw`(?:(${PERIOD})\s*)?(?:(\d{1,2})\s*시(?!간)(?:\s*(반|\d{1,2}\s*분))?|(\d{1,2}):(\d{2})|(\d{1,2})(?=\s*(?:am|pm|a\.m\.|p\.m\.)(?![a-z]))|(정오|noon))(?:\s*(am|pm|a\.m\.|p\.m\.)(?![a-z]))?` // i18n-ok
const GROUPS = 8
const RANGE = new RegExp(String.raw`(?<![\d:./])${TIME}\s*(?:~|-|–|—|부터|to|until)\s*${TIME}(?:\s*까지)?`, 'i') // i18n-ok
const ONE = new RegExp(String.raw`(?<![\d:./])${TIME}`, 'i')

function periodOf(word: string | undefined, h: number): Period | undefined {
  if (!word) return undefined
  const w = word.toLowerCase().replace(/\./g, '')
  if (w === 'am' || w === '오전' || w === '아침' || w === '새벽') return 'am' // i18n-ok
  if (w === 'pm' || w === '오후' || w === '저녁' || w === '밤') return 'pm' // i18n-ok
  // 낮·점심: 11시는 오전, 12시와 1~6시는 오후
  return h === 11 ? 'am' : 'pm'
}

function clockOf(g: (string | undefined)[], o: number): Clock | null {
  const [pre, koH, koMin, colH, colM, enH, noon, post] = g.slice(o, o + GROUPS)
  let h: number
  let m = 0
  let raw = ''
  if (noon) return { h: 12, m: 0, period: 'pm', guess: false }
  if (koH) {
    raw = koH
    h = Number(koH)
    if (koMin) m = koMin === '반' ? 30 : parseInt(koMin, 10) // i18n-ok
  } else if (colH) {
    raw = colH
    h = Number(colH)
    m = Number(colM)
  } else if (enH) {
    raw = enH
    h = Number(enH)
  } else return null
  if (h > 24 || m > 59) return null
  // "오후 15시"처럼 24시간으로 적었으면 오전·오후는 무시한다
  const period = h > 12 ? undefined : periodOf(pre ?? post, h)
  return { h, m, period, guess: !raw.startsWith('0') }
}

/** 시와 분(24시간). period가 없으면 같이 적은 앞 시각의 것을 쓸 수 있다 */
function hourOf(c: Clock, inherit?: Period): number {
  const p = c.period ?? inherit
  if (p === 'pm') return c.h < 12 ? c.h + 12 : c.h
  if (p === 'am') return c.h === 12 ? 0 : c.h
  if (c.guess && c.h >= 1 && c.h <= 6) return c.h + 12
  return c.h === 24 ? 0 : c.h
}

interface DateRule {
  re: RegExp
  /** 그 날(0시). 틀린 날짜면 undefined(지우지 않고 다음 규칙으로) */
  day(m: RegExpExecArray, today: Date): Date | undefined
}

function ymd(y: number | undefined, mo: number, d: number, today: Date): Date | undefined {
  if (mo < 1 || mo > 12 || d < 1) return undefined
  let year = y ?? today.getFullYear()
  if (d > daysIn(year, mo - 1)) return undefined
  let at = new Date(year, mo - 1, d)
  if (y === undefined && at < today) {
    year += 1
    if (d > daysIn(year, mo - 1)) return undefined
    at = new Date(year, mo - 1, d)
  }
  return at
}

/** 이번 주 월요일 */
const mondayOf = (d: Date) => addDays(d, -((d.getDay() + 6) % 7))
const weekOffset = (w: string) => (/다다음/.test(w) ? 14 : /다음|담|next/i.test(w) ? 7 : 0) // i18n-ok
const enWeekday = (w: string) => EN_WD.indexOf(w.slice(0, 3).toLowerCase())

const DATES: DateRule[] = [
  { re: /(?<!\d)(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?!\d)/, day: (m, t) => ymd(Number(m[1]), Number(m[2]), Number(m[3]), t) },
  { re: /(?:(\d{4})\s*년\s*)?(\d{1,2})\s*월\s*(\d{1,2})\s*일/, day: (m, t) => ymd(m[1] ? Number(m[1]) : undefined, Number(m[2]), Number(m[3]), t) }, // i18n-ok
  { re: /(?<![\d:./])(\d{1,2})[/.](\d{1,2})(?![\d:./]|\s*(?:시간|h\b|hrs?\b|hours?\b))/i, day: (m, t) => ymd(undefined, Number(m[1]), Number(m[2]), t) }, // i18n-ok
  { re: /(?<!\d)(\d{1,3})\s*일\s*(?:뒤|후)/, day: (m, t) => addDays(t, Number(m[1])) }, // i18n-ok
  { re: /\bin\s+(\d{1,3})\s+days?\b/i, day: (m, t) => addDays(t, Number(m[1])) },
  { re: /(오늘|today|tonight)/i, day: (_m, t) => t }, // i18n-ok
  { re: /(내일|tomorrow|tmrw?)/i, day: (_m, t) => addDays(t, 1) }, // i18n-ok
  { re: /(모레)/, day: (_m, t) => addDays(t, 2) }, // i18n-ok
  { re: /(글피)/, day: (_m, t) => addDays(t, 3) }, // i18n-ok
  {
    // 이번주·다음주 + 요일. 월요일에 시작하는 주
    re: /(이번\s*주|금주|다다음\s*주|다음\s*주|담주)\s*([월화수목금토일])(?:\s*요일)?/, // i18n-ok
    day: (m, t) => addDays(mondayOf(t), weekOffset(m[1]) + ((KO_WD.indexOf(m[2]) + 6) % 7)),
  },
  { re: /([월화수목금토일])\s*요일/, day: (m, t) => addDays(t, (KO_WD.indexOf(m[1]) - t.getDay() + 7) % 7) }, // i18n-ok
  {
    re: /\b(?:(this|next)\s+)?(sun|mon|tue|tues|wed|wednes|thu|thur|thurs|fri|sat|satur)(?:day)?\b/i,
    day: (m, t) => {
      const wd = enWeekday(m[2])
      return m[1] ? addDays(mondayOf(t), weekOffset(m[1]) + ((wd + 6) % 7)) : addDays(t, (wd - t.getDay() + 7) % 7)
    },
  },
  { re: /(다다음\s*주|다음\s*주|담주|next\s+week)/i, day: (m, t) => addDays(mondayOf(t), weekOffset(m[1])) }, // i18n-ok
  {
    // 날만: 이번 달, 지났으면 다음 달
    re: /(?<![\d/.월])(\d{1,2})\s*일(?!\s*(?:뒤|후|간|동안|정도|째))/, // i18n-ok
    day: (m, t) => {
      const d = Number(m[1])
      if (d < 1 || d > 31) return undefined
      for (let k = 0; k < 3; k++) {
        const y = t.getFullYear()
        const mo = t.getMonth() + k
        const at = new Date(y, mo, d)
        if (at.getDate() === d && at >= t) return at
      }
      return undefined
    },
  },
]

const DURATIONS: { re: RegExp; minutes(m: RegExpExecArray): number }[] = [
  { re: /(?<![\d.])(\d{1,2}(?:\.\d+)?)\s*시간(?:\s*(\d{1,2})\s*분)?(?:\s*(?:동안|간))?/, minutes: (m) => Number(m[1]) * 60 + (m[2] ? Number(m[2]) : 0) }, // i18n-ok
  { re: /(?<![\d:시])(\d{1,3})\s*분(?:\s*(?:동안|간))?/, minutes: (m) => Number(m[1]) }, // i18n-ok
  { re: /(?:\bfor\s+)?(?<![\d.])(\d{1,2}(?:\.\d+)?)\s*(?:h|hrs?|hours?)\b/i, minutes: (m) => Number(m[1]) * 60 },
  { re: /(?:\bfor\s+)?(?<![\d.])(\d{1,3})\s*(?:m|mins?|minutes?)\b/i, minutes: (m) => Number(m[1]) },
]

const ALL_DAY = /(하루\s*종일|종일|all[\s-]?day)/i // i18n-ok
// 날짜·시각을 뺀 뒤 홀로 남은 조사와 이음말
const FILLER = /^(에|에는|부터|까지|동안|간|쯤|경|at|on|from|to|for|until|by|~|-|–|—|,|·|:)$/i // i18n-ok

export function parseQuickEvent(input: string, now: Date = new Date()): QuickEvent {
  let s = ` ${input.replace(/\s+/g, ' ').slice(0, QUICK_EVENT_MAX)} `
  const cut = (m: RegExpExecArray) => {
    s = `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`
  }
  const today = startOfDay(now)

  let allDay = false
  const ad = ALL_DAY.exec(s)
  if (ad) {
    allDay = true
    cut(ad)
  }

  // 시각: 범위를 먼저, 없으면 하나
  let from: Clock | null = null
  let to: Clock | null = null
  const r = RANGE.exec(s)
  if (r) {
    const g = [...r]
    from = clockOf(g, 1)
    to = clockOf(g, 1 + GROUPS)
    if (from && to) cut(r)
    else from = to = null
  }
  if (!from) {
    const o = ONE.exec(s)
    if (o) {
      from = clockOf([...o], 1)
      if (from) cut(o)
    }
  }

  let day: Date | undefined
  for (const rule of DATES) {
    const m = rule.re.exec(s)
    if (!m) continue
    const d = rule.day(m, today)
    if (!d) continue
    day = d
    cut(m)
    break
  }

  let minutes: number | undefined
  if (!to) {
    for (const rule of DURATIONS) {
      const m = rule.re.exec(s)
      if (!m) continue
      const n = rule.minutes(m)
      if (!(n > 0) || n > 24 * 60 * 14) continue
      minutes = n
      cut(m)
      break
    }
  }

  const title = s
    .trim()
    .split(' ')
    .filter((w) => w && !FILLER.test(w))
    .join(' ')
    .replace(/^[\s,·:~\-–—]+|[\s,·:~\-–—]+$/g, '')
  const hasDate = day !== undefined
  const hasTime = from !== null
  const base = day ?? today

  if (allDay || !from) {
    return { title, allDay: true, start: base, end: addDays(base, 1), hasDate, hasTime: false }
  }

  const h = hourOf(from)
  let start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, from.m)
  // 날짜 없이 시각만 적었는데 이미 지났으면 내일
  if (!hasDate && start.getTime() < now.getTime() - 60_000) start = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1, h, from.m)
  let end: Date
  if (to) {
    // "오후 3시-5시"는 끝도 오후. 물려받아 끝이 앞서면("오전 10시-12시") 물려받지 않는다
    let eh = hourOf(to, from.period && !to.period ? from.period : undefined)
    if (eh * 60 + to.m <= h * 60 + from.m && from.period && !to.period) eh = hourOf(to)
    end = new Date(start.getFullYear(), start.getMonth(), start.getDate(), eh, to.m)
    // "11시-1시"처럼 끝이 앞서면 12시간 뒤, 그래도 앞서면 다음 날
    if (end <= start && eh < 12 && to.period === undefined) end = new Date(end.getTime() + 12 * 3600_000)
    if (end <= start) end = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1, end.getHours(), end.getMinutes())
  } else end = new Date(start.getTime() + (minutes ?? 60) * 60_000)
  return { title, allDay: false, start, end, hasDate, hasTime }
}
