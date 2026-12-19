// PC와 폰이 함께 쓰는 것: 채팅 입력의 태그 후보, 보낸 글의 태그, 예약을 고치는 동안의 검사
import { describe, expect, it } from 'vitest'
import type { AgentSchedule } from '../src/shared/api'
import { checkDraft, draftOf, toggled, whenText } from '../src/shared/schedule'
import { filterCands, mentionCands, refCands, splitTags, triggerQuery } from '../src/shared/tags'

describe('채팅 태그', () => {
  it('쓰는 중인 @·#에 맞는 후보를 낸다. 비공개 채널과 DM은 #으로 고르지 않는다', () => {
    const people = mentionCands([{ name: '홍길동', role: 'member', me: false }], [{ name: '개발팀', members: [] }])
    const refs = refCands([{ kind: 'public', name: '배포' }, { kind: 'private', name: '배포 비밀' }, { kind: 'dm', name: '배포 담당' }], [{ title: '배포 안내' }])
    expect(refs.map((r) => r.name)).toEqual(['배포', '배포 안내'])
    const q = triggerQuery('안녕 @홍', 5)!
    expect(q).toEqual({ sigil: '@', from: 3, query: '홍' })
    expect(filterCands(people, q.query).map((c) => c.name)).toEqual(['홍길동'])
    expect(triggerQuery('me@example', 10)).toBeNull()
  })

  it('보낸 글을 나눈다: @이름은 강조, #이름은 가리키는 곳, 나머지는 그대로', () => {
    const ref = { kind: 'channel' as const, id: 'c', link: 'krillspace://channel/w~c', names: ['배포'] }
    const parts = splitTags('@홍길동 님 #배포 봐 주세요', ['홍길동'], [ref])
    expect(parts).toEqual([
      { text: '@홍길동', at: 0, mention: true },
      { text: ' 님 ', at: 4 },
      { text: '#배포', at: 7, ref },
      { text: ' 봐 주세요', at: 10 },
    ])
    expect(splitTags('태그 없음', [], [])).toEqual([{ text: '태그 없음', at: 0 }])
  })
})

describe('예약 고치기', () => {
  it('이름·요청·때가 다 있어야 저장할 수 있고, 지난 때와 거꾸로 된 시간대는 막는다', () => {
    const d = { ...draftOf(undefined, 'default'), name: ' 아침 ', prompt: '요약' }
    expect(checkDraft({ ...d, prompt: ' ' }).input).toBeUndefined()
    expect(checkDraft(d).input).toEqual({ name: '아침', project: 'default', prompt: '요약', refs: [], when: { kind: 'time', at: '09:00', days: [] }, enabled: true })
    expect(checkDraft({ ...d, once: true, date: '2020-01-01' })).toMatchObject({ past: true })
    expect(checkDraft({ ...d, kind: 'every', window: true, from: '18:00', to: '09:00' })).toMatchObject({ badWindow: true, when: undefined })
    // 일정 알림·채널 예약은 늘 보통 모드
    expect(checkDraft({ ...d, kind: 'event', mode: 'bypass' }).input?.mode).toBeUndefined()
    expect(checkDraft({ ...d, mode: 'bypass' }).input?.mode).toBe('bypass')
  })

  it('켜고 끌 때 나머지는 그대로 넘긴다', () => {
    const s: AgentSchedule = { id: 'a', name: 'n', project: 'default', prompt: 'p', refs: [{ title: 'x', link: 'krillspace://note/1' }], when: { kind: 'every', minutes: 60, days: [1] }, enabled: true, mode: 'plan' }
    expect(toggled(s)).toEqual({ ...s, enabled: false })
    expect(whenText(s.when)).toContain('1')
  })
})
