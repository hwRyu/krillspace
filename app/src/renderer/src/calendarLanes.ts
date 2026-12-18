/**
 * 달력의 여러 날 일정을 한 주(한 줄) 안에서 이어진 막대로 놓는 계산.
 * 하루씩 끊어 칸마다 따로 보이지 않고, 같은 일정은 그 주의 같은 층(lane)에 한 막대로 이어진다.
 */

/** 그 시각이 든 날의 0시(이 컴퓨터 시간대) */
export const dayStartOf = (ms: number): number => {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** 두 날 이상에 걸친 일정인가. span은 [시작, 끝) — 종일 일정의 끝은 다음 날 0시(포함하지 않음) */
export const isMultiDay = ([s, end]: [number, number]): boolean => end > s && dayStartOf(end - 1) > dayStartOf(s)

export type Segment<E> = {
  e: E
  /** 그 주에서 시작하는 칸(0부터) */
  col: number
  /** 이어지는 칸 수 */
  len: number
  /** 층(위에서 0부터) */
  lane: number
  /** 이 주에서 시작하는가(아니면 앞 주에서 이어짐) */
  head: boolean
  /** 이 주에서 끝나는가(아니면 다음 주로 이어짐) */
  tail: boolean
}

/**
 * 한 주(days: 칸마다 그날 0시, 차례대로)에 걸친 여러 날 일정의 막대 자리.
 * 먼저 시작하는 것, 같으면 긴 것이 위 층. 넘겨준 차례는 그 다음 기준으로 지킨다.
 */
export function weekSegments<E>(events: E[], days: number[], spanOf: (e: E) => [number, number]): Segment<E>[] {
  if (!days.length) return []
  const first = days[0]
  const last = days[days.length - 1]
  const colOf = (dayStart: number) => {
    let i = 0
    while (i + 1 < days.length && days[i + 1] <= dayStart) i++
    return i
  }
  const segs: Omit<Segment<E>, 'lane'>[] = []
  for (const e of events) {
    const span = spanOf(e)
    if (!isMultiDay(span)) continue
    const startDay = dayStartOf(span[0])
    const endDay = dayStartOf(span[1] - 1)
    if (endDay < first || startDay > last) continue
    const col = startDay < first ? 0 : colOf(startDay)
    const endCol = endDay > last ? days.length - 1 : colOf(endDay)
    segs.push({ e, col, len: endCol - col + 1, head: startDay >= first, tail: endDay <= last })
  }
  const order = segs.map((s, i) => ({ s, i })).sort((a, b) => a.s.col - b.s.col || b.s.len - a.s.len || a.i - b.i)
  const laneEnds: number[] = []
  return order.map(({ s }) => {
    let lane = laneEnds.findIndex((end) => end < s.col)
    if (lane < 0) lane = laneEnds.length
    laneEnds[lane] = s.col + s.len - 1
    return { ...s, lane }
  })
}
