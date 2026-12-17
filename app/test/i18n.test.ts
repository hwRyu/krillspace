// 화면 글의 언어: 소스의 영어 문구가 사전의 키, 한국어는 locales/ko의 사전. 기본은 영어, 설정에서 한국어를 고른다
import { afterEach, describe, expect, it } from 'vitest'
import { CODES, AppError } from '../src/shared/codes'
import { codeText, getLang, isLang, placeholderMismatches, setLang, t } from '../src/shared/i18n'
import { KO_CODES, KO_PARTS } from '../src/shared/locales/ko'
import { languageOf } from '../src/main/core/settings'

afterEach(() => setLang('ko'))

describe('다국어', () => {
  it('영어는 소스 문구 그대로, 한국어는 사전으로 바꾸고 없으면 영어로 둔다', () => {
    setLang('en')
    expect(t('Language')).toBe('Language')
    expect(t('Saved {count} notes', { count: 3 })).toBe('Saved 3 notes')
    setLang('ko')
    expect(getLang()).toBe('ko')
    expect(t('Language')).toBe('언어')
    expect(t('Not in any dictionary {x}', { x: 1 })).toBe('Not in any dictionary 1')
    // 넘기지 않은 자리 표시는 그대로 남긴다
    expect(t('Hello {who}')).toBe('Hello {who}')
  })

  it('사전의 한국어는 키와 같은 자리 표시를 쓰고, 영역끼리 같은 키에 다른 값을 두지 않는다', () => {
    expect(placeholderMismatches('ko')).toEqual([])
    const seen = new Map<string, { part: string; value: string }>()
    const clash: string[] = []
    for (const [part, dict] of Object.entries(KO_PARTS)) {
      for (const [en, ko] of Object.entries(dict)) {
        expect(ko.trim(), `${part}: ${en}`).not.toBe('')
        const before = seen.get(en)
        if (before && before.value !== ko) clash.push(`${en} (${before.part}: ${before.value} / ${part}: ${ko})`)
        seen.set(en, { part, value: ko })
      }
    }
    expect(clash).toEqual([])
  })

  it('오류 코드의 사용자 문구: 영어는 codes.ts, 한국어는 모든 코드에 있다', () => {
    const codes = Object.keys(CODES)
    expect(codes.filter((c) => !KO_CODES[c])).toEqual([])
    expect(Object.keys(KO_CODES).filter((c) => !(c in CODES))).toEqual([])
    // 영어 문구에는 한글이 없다
    expect(codes.filter((c) => /[가-힣]/.test(CODES[c as keyof typeof CODES].user))).toEqual([])
    setLang('en')
    expect(new AppError('CAL-0004', {}).serialize().user).toBe(CODES['CAL-0004'].user)
    expect(codeText('CAL-0004', 'x')).toBe('x')
    setLang('ko')
    expect(new AppError('CAL-0004', {}).serialize().user).toBe('이 출처에는 일정을 만들 수 없습니다.')
    // 개발자용 설명은 언어를 따르지 않는다
    expect(new AppError('CAL-0004', {}).serialize().meaning).toBe(CODES['CAL-0004'].meaning)
  })

  it('앱의 언어: 고른 것, 없으면 KRILLSPACE_LANG, 그것도 없으면 영어', () => {
    expect(languageOf({ v: 1 }, {})).toBe('en')
    expect(languageOf({ v: 1 }, { KRILLSPACE_LANG: 'ko' })).toBe('ko')
    expect(languageOf({ v: 1 }, { KRILLSPACE_LANG: 'fr' })).toBe('en')
    expect(languageOf({ v: 1, language: 'en' }, { KRILLSPACE_LANG: 'ko' })).toBe('en')
    expect(languageOf({ v: 1, language: 'ko' }, {})).toBe('ko')
    // 파일을 손으로 고쳐 모르는 값이 들어 있으면 무시한다
    expect(languageOf({ v: 1, language: 'xx' as never }, {})).toBe('en')
    expect(isLang('ko') && isLang('en') && !isLang('ja')).toBe(true)
  })
})
