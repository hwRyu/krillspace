// 사람 고르기(src/renderer/src/PeoplePicker.tsx)의 이름 찾기
import { describe, expect, it } from 'vitest'
import { matchName, SEARCH_FROM } from '../src/renderer/src/PeoplePicker'

describe('사람 고르기의 이름 찾기', () => {
  it('대소문자, 띄어쓰기, 한글 조합 모양을 가리지 않고 이름의 일부로 찾는다', () => {
    expect(matchName('김 민수', '민수')).toBe(true)
    expect(matchName('김 민수', '김민')).toBe(true)
    expect(matchName('Alice Kim', 'alice k')).toBe(true)
    // 조합된 한글(NFD)로 적어도 찾는다
    expect(matchName('박비', '박'.normalize('NFD'))).toBe(true)
    expect(matchName('박비', '최')).toBe(false)
    expect(SEARCH_FROM).toBeLessThanOrEqual(10)
  })
})
