import { describe, expect, it } from 'vitest'
import { isLongLink, readableLink } from '../src/shared/approvalLink'

describe('승인 화면의 주소', () => {
  it('한글을 풀어 보이고, 속일 수 있는 글자가 들었거나 풀 수 없으면 그대로 둔다', () => {
    expect(readableLink('https://search.naver.com/search.naver?query=%ED%8E%98%EC%9D%B4%EC%BB%A4')).toBe('https://search.naver.com/search.naver?query=페이커')
    for (const bad of ['%E2%80%AE', '%0A', '%20', '%E2%80%8B', '%ZZ']) expect(readableLink(`https://a.example.com/${bad}x`)).toBe(`https://a.example.com/${bad}x`)
    expect(readableLink('https://a.example.com/?q=%ED%8E%98%20%EC%9D%B4')).toBe('https://a.example.com/?q=페%20이')
    // 주소의 뜻을 바꾸는 글자(/ ? # &)는 풀지 않는다
    expect(readableLink('https://a.example.com/%2Fx%3Fy%23z%26')).toBe('https://a.example.com/%2Fx%3Fy%23z%26')
  })

  it('긴 주소만 접는다. 긴 글은 접지 않는다', () => {
    expect(isLongLink('https://a.example.com/')).toBe(false)
    expect(isLongLink(`https://a.example.com/?q=${'x'.repeat(100)}`)).toBe(true)
    expect(isLongLink(`https://a.example.com/ ${'할 일 '.repeat(50)}`)).toBe(false)
    expect(isLongLink('x'.repeat(300))).toBe(false)
  })
})
