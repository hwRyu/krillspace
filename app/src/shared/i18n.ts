// 화면 글의 언어. 앱의 화면 글은 영어로 쓰고(소스의 글이 곧 영어 문구이자 사전의 키), 다른 언어는 locales/<언어>/의 사전으로 바꾼다.
// 메인과 화면이 같은 규칙을 쓴다. 언어는 앱 설정(settings.json의 language)이 정하고, 없으면 영어.
// 문구를 더할 때: 소스에 t('English text')를 쓰고, locales/ko/<영역>.ts에 'English text': '한국어 문구'를 더한다.
// 바뀌는 값은 {이름}으로 적고 t('Saved {count} notes', { count })처럼 넘긴다(사전의 한국어에도 같은 {이름}을 둔다).

import { KO, KO_CODES } from './locales/ko'

export type Lang = 'en' | 'ko'
/** 고를 수 있는 언어. 이름은 그 언어로 적는다 */
export const LANGS: readonly { id: Lang; name: string }[] = [
  { id: 'en', name: 'English' },
  { id: 'ko', name: '한국어' },
]
const DICTS: Record<Exclude<Lang, 'en'>, Readonly<Record<string, string>>> = { ko: KO }
const CODE_DICTS: Record<Exclude<Lang, 'en'>, Readonly<Record<string, string>>> = { ko: KO_CODES }

let current: Lang = 'en'

export function isLang(v: unknown): v is Lang {
  return v === 'en' || v === 'ko'
}

export function setLang(lang: Lang): void {
  current = lang
}

export function getLang(): Lang {
  return current
}

/** 영어 문구를 지금 언어로. 사전에 없으면 영어 그대로 */
export function t(text: string, vars?: Readonly<Record<string, string | number>>): string {
  const s = current === 'en' ? text : (DICTS[current][text] ?? text)
  return vars ? fill(s, vars) : s
}

/** 오류 코드의 사용자 문구(영어는 codes.ts의 user) */
export function codeText(code: string, english: string): string {
  return current === 'en' ? english : (CODE_DICTS[current][code] ?? english)
}

function fill(s: string, vars: Readonly<Record<string, string | number>>): string {
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m))
}

/** 시험용: 사전의 키와 값이 같은 자리 표시({이름})를 쓰는지 */
export function placeholderMismatches(lang: Exclude<Lang, 'en'> = 'ko'): string[] {
  const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')
  return Object.entries(DICTS[lang]).filter(([en, tr]) => names(en) !== names(tr)).map(([en]) => en)
}
