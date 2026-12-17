import { describe, expect, it } from 'vitest'
import { parseQuickEvent } from '../src/shared/quickEvent'

// 2026-12-14(월) 오전 10시
const now = new Date(2026, 11, 14, 10, 0)
const at = (mo: number, d: number, h = 0, m = 0, y = 2026) => new Date(y, mo - 1, d, h, m)
const read = (text: string) => {
  const e = parseQuickEvent(text, now)
  return { title: e.title, allDay: e.allDay, start: e.start, end: e.end }
}

describe('빠른 일정: 한 줄에서 날짜·시각·길이 읽기', () => {
  it.each([
    ['내일 오후 3시 회의', '회의', at(12, 15, 15), at(12, 15, 16)],
    ['12/20 14:00-15:30 설계 검토', '설계 검토', at(12, 20, 14), at(12, 20, 15, 30)],
    ['금요일 10시 반 면접 1시간', '면접', at(12, 18, 10, 30), at(12, 18, 11, 30)],
    ['3시에 치과', '치과', at(12, 14, 15), at(12, 14, 16)],
    ['모레 저녁 7시 30분 저녁 약속', '저녁 약속', at(12, 16, 19, 30), at(12, 16, 20, 30)],
    ['20일 2시-4시 리뷰', '리뷰', at(12, 20, 14), at(12, 20, 16)],
    ['tomorrow 3pm sync for 30 min', 'sync', at(12, 15, 15), at(12, 15, 15, 30)],
    ['11시-1시 점심', '점심', at(12, 14, 11), at(12, 14, 13)],
    ['오전 10시-12시 교육', '교육', at(12, 14, 10), at(12, 14, 12)],
    ['오후 3시~5시까지 발표 준비', '발표 준비', at(12, 14, 15), at(12, 14, 17)],
    ['2027-03-02 09:00 오픈', '오픈', at(3, 2, 9, 0, 2027), at(3, 2, 10, 0, 2027)],
    ['1.5시간 집중 작업 오후 2시', '집중 작업', at(12, 14, 14), at(12, 14, 15, 30)],
    ['next tue 10:30am 1:1', '1:1', at(12, 22, 10, 30), at(12, 22, 11, 30)],
    ['오후 15시 배포', '배포', at(12, 14, 15), at(12, 14, 16)],
  ])('%s', (text, title, start, end) => {
    expect(read(text)).toEqual({ title, allDay: false, start, end })
  })

  it.each([
    ['다음주 월요일 종일 워크숍', '워크숍', at(12, 21)],
    ['1월 5일 휴가', '휴가', at(1, 5, 0, 0, 2027)],
    ['이번주 금요일 회식', '회식', at(12, 18)],
    ['3일 후 마감', '마감', at(12, 17)],
    ['수요일 하루 종일 외근', '외근', at(12, 16)],
    ['회의', '회의', at(12, 14)],
    ['12월 25일', '', at(12, 25)],
  ])('종일: %s', (text, title, day) => {
    const e = read(text)
    expect(e).toEqual({ title, allDay: true, start: day, end: new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1) })
  })

  it('날짜 없이 적은 시각이 이미 지났으면 내일, 날짜를 적었으면 그날', () => {
    expect(read('9시 스탠드업').start).toEqual(at(12, 15, 9))
    expect(read('오늘 9시 스탠드업').start).toEqual(at(12, 14, 9))
    const e = parseQuickEvent('9시 스탠드업', now)
    expect([e.hasDate, e.hasTime]).toEqual([false, true])
  })

  it('틀린 날짜는 날짜로 읽지 않고, 날짜·시각이 없으면 그대로 제목', () => {
    expect(read('13/40 회의').title).toBe('13/40 회의')
    expect(read('회의실 예약 확인')).toMatchObject({ title: '회의실 예약 확인', allDay: true })
    const e = parseQuickEvent('회의실 예약 확인', now)
    expect([e.hasDate, e.hasTime]).toEqual([false, false])
  })
})
