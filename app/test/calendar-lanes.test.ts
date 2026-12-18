import { describe, expect, it } from 'vitest'
import { isMultiDay, weekSegments } from '../src/renderer/src/calendarLanes'

const at = (k: string, hm = '00:00') => new Date(`${k}T${hm}`).getTime()
// 2026-12-20(일) ~ 12-26(토) 한 주
const week = Array.from({ length: 7 }, (_, i) => new Date(2026, 11, 20 + i).getTime())
type Ev = { id: string; span: [number, number] }
const ev = (id: string, s: number, e: number): Ev => ({ id, span: [s, e] })

describe('여러 날 일정 막대', () => {
  it('하루 일정·밤을 넘지 않는 시간 일정은 막대가 아니다', () => {
    expect(isMultiDay([at('2026-12-21'), at('2026-12-22')])).toBe(false) // 종일 하루
    expect(isMultiDay([at('2026-12-21', '10:00'), at('2026-12-21', '11:00')])).toBe(false)
    expect(isMultiDay([at('2026-12-21', '10:00'), at('2026-12-21', '10:00')])).toBe(false)
    expect(isMultiDay([at('2026-12-21'), at('2026-12-23')])).toBe(true) // 종일 이틀
    expect(isMultiDay([at('2026-12-20', '14:00'), at('2026-12-21', '11:00')])).toBe(true) // 밤을 넘는 시간 일정
  })

  it('한 일정은 한 막대로 이어지고, 겹치면 다른 층에 놓인다', () => {
    const segs = weekSegments(
      [ev('dev', at('2026-12-24'), at('2026-12-31')), ev('design', at('2026-12-22'), at('2026-12-24')), ev('anal', at('2026-12-21'), at('2026-12-23')), ev('one', at('2026-12-22'), at('2026-12-23'))],
      week,
      (e) => e.span,
    )
    const by = Object.fromEntries(segs.map((s) => [s.e.id, s]))
    expect(by.one).toBeUndefined()
    expect(by.anal).toMatchObject({ col: 1, len: 2, lane: 0, head: true, tail: true })
    expect(by.design).toMatchObject({ col: 2, len: 2, lane: 1, head: true, tail: true })
    // 분석이 끝난 뒤(23일)라 위 층이 비어 있다. 다음 주로 이어진다
    expect(by.dev).toMatchObject({ col: 4, len: 3, lane: 0, head: true, tail: false })
  })

  it('앞 주에서 이어지는 일정은 첫 칸부터, 머리가 없다', () => {
    const [s] = weekSegments([ev('trip', at('2026-12-18'), at('2026-12-22'))], week, (e) => e.span)
    expect(s).toMatchObject({ col: 0, len: 2, head: false, tail: true, lane: 0 })
    expect(weekSegments([ev('old', at('2026-12-10'), at('2026-12-20'))], week, (e) => e.span)).toEqual([])
  })

  it('같은 날 시작하면 긴 것이 위 층', () => {
    const segs = weekSegments([ev('short', at('2026-12-21'), at('2026-12-23')), ev('long', at('2026-12-21'), at('2026-12-26'))], week, (e) => e.span)
    expect(segs.map((s) => [s.e.id, s.lane])).toEqual([
      ['long', 0],
      ['short', 1],
    ])
  })
})
