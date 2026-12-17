// 노트 편집기의 빠른 넣기(/ 나 @ 메뉴)와 도구 줄이 글을 어떻게 바꾸는지. 편집기 화면 없이 상태만으로 본다
import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { applyItem, insertItems, matchItems, toggleLines, wrapSelection } from '../src/renderer/src/insert'

/** dispatch와 focus만 있는 가짜 편집기. [ ]는 고른 곳, |는 커서 */
function fake(marked: string) {
  const a = marked.indexOf('[')
  const caret = marked.indexOf('|')
  const doc = marked.replace(/[[\]|]/g, '')
  const sel = a >= 0 ? EditorSelection.single(a, marked.indexOf(']') - 1) : EditorSelection.single(caret)
  const v = {
    state: EditorState.create({ doc, selection: sel }),
    dispatch(spec: TransactionSpec) {
      v.state = v.state.update(spec).state
    },
    focus() {},
  }
  const text = () => {
    const s = v.state.selection.main
    const d = v.state.doc.toString()
    return s.empty ? d.slice(0, s.head) + '|' + d.slice(s.head) : d.slice(0, s.from) + '[' + d.slice(s.from, s.to) + ']' + d.slice(s.to)
  }
  return { view: v as unknown as EditorView, text }
}
const item = (id: string) => insertItems().find((i) => i.id === id)!

describe('빠른 넣기', () => {
  it('친 글로 거른다(영어와 한국어)', () => {
    const ids = (q: string) => matchItems(insertItems(), q).map((i) => i.id)
    expect(ids('표')).toEqual(['table'])
    expect(ids('table')).toEqual(['table'])
    expect(ids('제목')).toEqual(['h1', 'h2', 'h3'])
    expect(ids('할 일')).toEqual(['todo'])
    expect(ids('일정')).toEqual(['events'])
    expect(ids('')).toHaveLength(insertItems().length)
    expect(ids('없는것')).toEqual([])
  })

  it('줄 앞에 붙는 것은 빈 줄이면 그 자리에, 글이 있는 줄이면 새 줄에 넣는다', () => {
    const e = fake('|')
    expect(applyItem(e.view, item('todo'), 0)).toBe(true)
    expect(e.text()).toBe('- [ ] |')
    const f = fake('앞 글|')
    applyItem(f.view, item('h2'), 3)
    expect(f.text()).toBe('앞 글\n## |')
  })

  it('표와 코드 블록은 덩어리로 넣고 커서를 첫 칸에 둔다. 링크 찾기는 더 묻는다', () => {
    const e = fake('|')
    applyItem(e.view, item('table'), 0)
    expect(e.text()).toBe('| 열 1 | 열 2 | 열 3 |\n| --- | --- | --- |\n| | |  |  |')
    const c = fake('x|')
    applyItem(c.view, item('code'), 1)
    expect(c.text()).toBe('x\n```\n|\n```')
    expect(applyItem(c.view, item('link-note'), 0)).toBe(false)
    expect(applyItem(c.view, item('events'), 0)).toBe(false)
  })

  it('도구 줄: 감싸기는 다시 누르면 풀고, 줄 앞 표시는 모든 줄에 있으면 뗀다', () => {
    const e = fake('가 [나다] 라')
    wrapSelection(e.view, '**')
    expect(e.text()).toBe('가 **[나다]** 라')
    wrapSelection(e.view, '**')
    expect(e.text()).toBe('가 [나다] 라')
    const empty = fake('|')
    wrapSelection(empty.view, '~~')
    expect(empty.text()).toBe('~~|~~')
    const lines = fake('[하나\n둘]')
    toggleLines(lines.view, '- ')
    expect(lines.view.state.doc.toString()).toBe('- 하나\n- 둘')
    toggleLines(lines.view, '- ')
    expect(lines.view.state.doc.toString()).toBe('하나\n둘')
    // 제목은 다른 단계를 바꾼다
    const h = fake('# 제목|')
    toggleLines(h.view, '## ')
    expect(h.view.state.doc.toString()).toBe('## 제목')
  })
})
