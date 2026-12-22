// 글 파일(.cs, .json, .log 등) 미리보기: 읽기만 하는 CodeMirror. 문서 안 찾기(돋보기·Cmd/Ctrl+F)와 줄 번호, 확장자로 고른 문법 색.
// MD 파일은 Editor(미리 보기 모드)가 보인다. 찾기 창의 모양과 말은 Editor와 같다.
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { EditorState } from '@codemirror/state'
import { drawSelection, EditorView, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { defaultKeymap } from '@codemirror/commands'
import { closeSearchPanel, highlightSelectionMatches, openSearchPanel, search, searchKeymap, searchPanelOpen } from '@codemirror/search'
import { syntaxHighlighting } from '@codemirror/language'
import { classHighlighter } from '@lezer/highlight'
import { codeLanguage } from './codelang'
import { editorTheme, searchPhrases } from './Editor'

/** 색칠은 이 길이까지만(더 길면 글만 보인다) */
const MAX_HIGHLIGHT = 300_000

export interface CodeViewHandle {
  /** 찾기 창을 열고 찾을 칸에 커서를 둔다(열려 있으면 닫는다) */
  toggleFind(): void
}

const codeTheme = EditorView.theme({
  // Editor의 테마(본문 글꼴, 가운데 폭)보다 앞서도록 '&.cm-editor'로 더 구체적으로
  '&.cm-editor .cm-scroller': { fontFamily: 'var(--mono)', fontSize: '13px', lineHeight: '1.6' },
  '&.cm-editor .cm-content': { padding: '12px 0 24px', maxWidth: 'none', margin: '0' },
  '&.cm-editor .cm-line': { padding: '0 16px 0 8px' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--faint)' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 4px 0 14px' },
  '&.cm-editor .cm-search': { padding: '6px 16px' },
})

/** 파일 이름의 확장자(.cs → cs). 확장자가 없는 이름(Dockerfile)은 이름 그대로 */
const extOf = (name: string) => {
  const dot = name.lastIndexOf('.')
  return (dot > 0 ? name.slice(dot + 1) : name).toLowerCase()
}

export const CodeView = forwardRef<CodeViewHandle, { text: string; name: string }>(function CodeView({ text, name }, ref) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  useEffect(() => {
    const lang = text.length <= MAX_HIGHLIGHT ? codeLanguage(extOf(name)) : null
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: text,
        extensions: [
          // 고칠 수 없지만 커서와 고르기, 복사, 찾기는 된다
          EditorState.readOnly.of(true),
          EditorView.lineWrapping,
          lineNumbers(),
          highlightActiveLineGutter(),
          drawSelection(),
          keymap.of([...searchKeymap, ...defaultKeymap]),
          search({ top: true }),
          highlightSelectionMatches(),
          searchPhrases(),
          ...(lang ? [lang, syntaxHighlighting(classHighlighter)] : []),
          editorTheme,
          codeTheme,
        ],
      }),
    })
    view.current = v
    return () => {
      view.current = null
      v.destroy()
    }
  }, [text, name])
  useImperativeHandle(ref, () => ({
    toggleFind() {
      const v = view.current
      if (!v) return
      if (searchPanelOpen(v.state)) {
        closeSearchPanel(v)
        v.focus()
      } else openSearchPanel(v)
    },
  }))
  return <div className="code-view" ref={host} data-testid="code-view" />
})
