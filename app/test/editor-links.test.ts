// 노트 편집기의 링크 찾기: 미리보기에서 주소가 가려진 [글](주소)도 글 위에서 찾는다
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { describe, expect, it } from 'vitest'
import { linkAt } from '../src/renderer/src/Editor'
import { findNoteByPath, isNoteHref, resolveNoteHref } from '../src/shared/notelink'

function at(doc: string, marker: string) {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] })
  ensureSyntaxTree(state, doc.length, 5000)
  return linkAt(state, doc.indexOf(marker))
}

describe('편집기의 링크 찾기', () => {
  const thread = 'krillspace://thread/79192a482a1d5b195a4080c2315f4ede~DtlTvzz1HWoNvoaP4CbPUdgvVRnuxeClBeldT5cbdQI'

  it('[글](주소)는 글 위에서도 주소를 준다', () => {
    const doc = `앞 글 [스레드 열기](${thread}) 뒤 글`
    expect(at(doc, '레드')).toEqual({ from: doc.indexOf('['), to: doc.indexOf(')') + 1, url: thread })
    expect(at(doc, 'krillspace')?.url).toBe(thread)
    expect(at(doc, '뒤')).toBeUndefined()
  })

  it('글에 그대로 적힌 주소와 웹 주소, 그림의 주소', () => {
    expect(at('여기 krillspace://note/n0123456789abcdef 참고', 'note/')?.url).toBe('krillspace://note/n0123456789abcdef')
    expect(at('[문서](https://example.com/a?b=1) 끝', '문서')?.url).toBe('https://example.com/a?b=1')
    expect(at('<https://example.com/x>', 'example')?.url).toBe('https://example.com/x')
    expect(at('![도면](krillspace://file/f0123456789abcdef)', '도면')?.url).toBe('krillspace://file/f0123456789abcdef')
  })

  it('다른 노트로 가는 상대 경로(.md)는 링크다. 그 밖의 상대 경로와 javascript:는 아니다', () => {
    expect(at('[다른 노트](other.md)', '다른')?.url).toBe('other.md')
    expect(at('[0. 공정 / 프로세스](0._공정_프로세스.md)', '공정')?.url).toBe('0._공정_프로세스.md')
    expect(at('[그림](사진.png)', '그림')).toBeUndefined()
    expect(at('[나쁜](javascript:alert(1))', '나쁜')).toBeUndefined()
  })
})

describe('노트의 상대 경로 링크 풀기', () => {
  it('지금 노트의 폴더 기준으로 풀고, 밖으로는 나가지 않는다', () => {
    expect(isNoteHref('0._공정_프로세스.md')).toBe(true)
    expect(isNoteHref('하위/노트.md#제목')).toBe(true)
    expect(isNoteHref('https://example.com/a.md')).toBe(false)
    expect(isNoteHref('#제목')).toBe(false)
    expect(isNoteHref('그림.png')).toBe(false)
    expect(resolveNoteHref('회의/주간.md', '0._공정_프로세스.md')).toBe('회의/0._공정_프로세스.md')
    expect(resolveNoteHref('회의/주간.md', '../기준/%EA%B3%B5%EC%A0%95.md#단계')).toBe('기준/공정.md')
    expect(resolveNoteHref('회의/주간.md', './a/./b.md')).toBe('회의/a/b.md')
    expect(resolveNoteHref('회의/주간.md', '/맨위.md')).toBe('맨위.md')
    expect(resolveNoteHref('주간.md', '../밖.md')).toBeUndefined()
    // 더한 노트 폴더 안의 노트는 그 폴더 안에서만
    expect(resolveNoteHref('.r123456/팀/주간.md', '../공정.md')).toBe('.r123456/공정.md')
    expect(resolveNoteHref('.r123456/주간.md', '../공정.md')).toBeUndefined()
    expect(resolveNoteHref('.r123456/팀/주간.md', '/공정.md')).toBe('.r123456/공정.md')
  })

  it('경로가 같은 노트, 없으면 대소문자만 다른 노트', () => {
    const notes = [{ id: 'a', path: '회의/Plan.md' }, { id: 'b', path: '기준/공정.md'.normalize('NFD') }]
    expect(findNoteByPath(notes, '회의/plan.md')?.id).toBe('a')
    expect(findNoteByPath(notes, '기준/공정.md')?.id).toBe('b')
    expect(findNoteByPath(notes, '없음.md')).toBeUndefined()
  })
})
