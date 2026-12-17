// 코드 블록의 종류(renderer/src/codelang.ts): 이름으로 문법을 찾고, 글을 문법 색 조각으로 나눈다
import { describe, expect, it } from 'vitest'
import { CODE_LANGS, codeLangOf, codeLanguage, highlightTokens } from '../src/renderer/src/codelang'

describe('코드 블록의 종류', () => {
  it('울타리 뒤의 첫 낱말로 찾는다. 다른 이름(sh, cs, yml…)도 같은 종류로 읽고, 모르는 이름은 없다', () => {
    expect(codeLangOf('bash')?.id).toBe('bash')
    expect(codeLangOf('sh')?.id).toBe('bash')
    expect(codeLangOf('C#')?.id).toBe('csharp')
    expect(codeLangOf('cs title="x"')?.id).toBe('csharp')
    expect(codeLangOf('SQL')?.id).toBe('sql')
    expect(codeLangOf('yml')?.id).toBe('yaml')
    expect(codeLangOf('ts')?.id).toBe('typescript')
    expect(codeLangOf('')).toBeUndefined()
    expect(codeLangOf('klingon')).toBeUndefined()
    // 고르는 목록의 이름은 겹치지 않는다
    expect(new Set(CODE_LANGS.map((l) => l.id)).size).toBe(CODE_LANGS.length)
  })

  it('목록의 종류는 모두 문법이 만들어진다(일반 글만 빼고)', () => {
    for (const l of CODE_LANGS) expect(!!codeLanguage(l.id), l.id).toBe(l.id !== 'text')
    expect(codeLanguage('klingon')).toBeNull()
  })

  it('코드를 색 조각으로 나눈다: 조각을 이으면 원문 그대로이고, 예약어·글·주석에 표시가 붙는다', () => {
    const cases: [string, string, string, string][] = [
      ['sql', "SELECT name FROM users WHERE note = 'a'; -- 주석", 'SELECT', 'tok-keyword'],
      ['bash', 'if [ -f "$HOME/a.txt" ]; then echo ok; fi # 주석', 'if', 'tok-keyword'],
      ['csharp', 'public class Order { string name = "a"; } // 주석', 'class', 'tok-keyword'],
      ['python', 'def f(x):\n    return "a"  # 주석', 'def', 'tok-keyword'],
      ['js', 'const a = "x" // 주석', 'const', 'tok-keyword'],
    ]
    for (const [lang, code, word, cls] of cases) {
      const tokens = highlightTokens(code, lang)!
      expect(tokens.map((x) => x.text).join(''), lang).toBe(code)
      expect(tokens.find((x) => x.text === word)?.cls, `${lang}: ${word}`).toContain(cls)
      expect(tokens.some((x) => x.cls.includes('tok-comment') && x.text.includes('주석')), `${lang}: 주석`).toBe(true)
      expect(tokens.some((x) => x.cls.includes('tok-string')), `${lang}: 글`).toBe(true)
    }
  })

  it('모르는 종류, 일반 글, 너무 긴 코드는 색을 입히지 않는다', () => {
    expect(highlightTokens('abc', 'klingon')).toBeUndefined()
    expect(highlightTokens('abc', 'text')).toBeUndefined()
    expect(highlightTokens('a'.repeat(30_001), 'sql')).toBeUndefined()
  })
})
