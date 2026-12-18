// 글 속에 그냥 적힌 앱 링크(krillspace://종류/아이디)를 찾는다. AI의 답과 폰 화면이 함께 쓴다.
// 주소에는 영문·숫자와 몇 가지 기호만 쓰이므로(한글은 %로 바뀌어 들어감) 바로 뒤에 붙은 조사(…에, …입니다)나 문장 부호는 주소로 보지 않는다.

const SOURCE = String.raw`krillspace:\/\/[a-z][a-z0-9-]*\/(?:[A-Za-z0-9_~%\/.!-]*[A-Za-z0-9_-])`

/** 글을 링크와 그 밖의 글로 나눈다: 홀수 자리(1, 3, …)가 링크 */
export const splitAppLinks = (text: string): string[] => text.split(new RegExp(`(${SOURCE})`, 'g'))

/** 글 속의 앱 링크(겹치는 것은 하나로, 앞에서부터 max개) */
export const findAppLinks = (text: string, max = 50): string[] => [...new Set(text.match(new RegExp(SOURCE, 'g')) ?? [])].slice(0, max)
