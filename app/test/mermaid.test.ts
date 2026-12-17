// 노트 미리보기의 mermaid 그림: 어느 코드 블록을 그림으로 바꾸는가(그리는 일은 e2e가 본다)
import { EditorSelection, EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { describe, expect, it } from 'vitest'
import { isMermaidInfo, MAX_MERMAID, mermaidDecorations } from '../src/renderer/src/mermaid'

const BLOCK = '```mermaid\ngraph TD\n  A-->B\n```'

function blocks(doc: string, cursor = doc.length): { from: number; to: number; text: string }[] {
  const state = EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [markdown({ base: markdownLanguage })] })
  ensureSyntaxTree(state, doc.length, 5000)
  const out: { from: number; to: number; text: string }[] = []
  mermaidDecorations(state, false).between(0, doc.length, (from, to, d) => {
    out.push({ from, to, text: (d.spec.widget as { text: string }).text })
  })
  return out
}

describe('노트의 mermaid 그림', () => {
  it('종류 이름은 첫 낱말이 mermaid면 된다(대소문자 무관)', () => {
    expect(isMermaidInfo('mermaid')).toBe(true)
    expect(isMermaidInfo(' Mermaid {theme: x}')).toBe(true)
    expect(isMermaidInfo('mermaidjs')).toBe(false)
    expect(isMermaidInfo('js')).toBe(false)
  })

  it('커서가 밖에 있는 닫힌 블록만 그림으로 바꾸고, 그 안의 글을 그린다', () => {
    const doc = `제목\n\n${BLOCK}\n\n끝`
    expect(blocks(doc)).toEqual([{ from: doc.indexOf('```'), to: doc.indexOf('```', doc.indexOf('```') + 3) + 3, text: 'graph TD\n  A-->B' }])
    // 커서가 블록에 닿으면 원문
    expect(blocks(doc, doc.indexOf('A-->B'))).toEqual([])
    expect(blocks(doc, doc.indexOf('```'))).toEqual([])
  })

  it('닫히지 않은 블록, 다른 종류, 빈 블록, 목록 안의 블록, 너무 긴 글은 그대로 둔다', () => {
    expect(blocks('```mermaid\ngraph TD\n  A-->B\n\n끝', 0)).toEqual([])
    expect(blocks('```js\nconst a = 1\n```\n')).toEqual([])
    expect(blocks('```mermaid\n```\n')).toEqual([])
    expect(blocks(`- 항목\n\n  ${BLOCK.replace(/\n/g, '\n  ')}\n\n끝`)).toEqual([])
    expect(blocks(`\`\`\`mermaid\ngraph TD\n%% ${'x'.repeat(MAX_MERMAID)}\n\`\`\`\n`)).toEqual([])
  })
})
