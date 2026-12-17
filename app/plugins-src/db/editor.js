// DB 화면의 SQL 편집기(CodeMirror). scripts/build-plugins.ts가 esbuild로 묶어 resources/plugins/db/editor.js 하나로 만든다.
// 화면(app.js)은 window.DBEditor.create(…)로 편집기를 만든다. 색은 app.css의 변수를 따라 밝은·어두운 화면 모두에 맞는다.
import { EditorState, Compartment } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, placeholder as ph } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, insertTab, indentLess } from '@codemirror/commands'
import { sql, SQLDialect, MSSQL, MySQL, PostgreSQL } from '@codemirror/lang-sql'
import { syntaxHighlighting, HighlightStyle, bracketMatching, indentOnInput } from '@codemirror/language'
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, acceptCompletion } from '@codemirror/autocomplete'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { tags } from '@lezer/highlight'

// Tab: 커서 자리에 탭을 넣는다(여러 줄을 골랐을 때만 그 줄들을 들여 쓴다). Shift+Tab은 내어 쓴다.
// CodeMirror의 indentWithTab은 커서가 줄 끝에 있어도 줄 전체를 밀어서 "SELECT 뒤에 탭"이 줄째 밀렸다
// 자동 완성 목록이 떠 있으면 Tab은 고른 것을 넣는다(없으면 탭)
const tabKey = { key: 'Tab', run: (v) => acceptCompletion(v) || insertTab(v), shift: indentLess, preventDefault: true }

// MSSQL·MySQL은 이름의 대소문자를 가리지 않으므로, 자동 완성이 Orders를 "Orders"처럼 따옴표로 감싸지 않게 한다
const loose = (d) => SQLDialect.define({ ...d.spec, caseInsensitiveIdentifiers: true })
const DIALECTS = { mssql: loose(MSSQL), mysql: loose(MySQL), postgres: PostgreSQL }

const style = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--kw)', fontWeight: '600' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--str)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--num)' },
  { tag: [tags.lineComment, tags.blockComment], color: 'var(--muted)', fontStyle: 'italic' },
  { tag: [tags.typeName, tags.standard(tags.name)], color: 'var(--type)' },
  { tag: [tags.operator, tags.punctuation], color: 'var(--muted)' },
  { tag: tags.special(tags.name), color: 'var(--accent)' },
])

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '13px', backgroundColor: 'var(--bg)', color: 'var(--text)' },
  '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', lineHeight: '1.5' },
  '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--muted)', border: 'none' },
  // 지금 줄의 바탕은 반투명이어야 한다: 선택 색은 글자 뒤 층에 그려져서, 불투명한 줄 바탕이 덮으면 골라도 보이지 않는다
  '.cm-activeLine': { backgroundColor: 'var(--line)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--hover)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor': { borderLeftColor: 'var(--text)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'var(--sel) !important' },
  '.cm-tooltip': { backgroundColor: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: '8px', boxShadow: '0 6px 20px rgba(0, 0, 0, 0.14)', overflow: 'hidden' },
  // 자동 완성 목록: 앱과 같은 글꼴·간격, 고른 줄은 옅은 바탕(파란 줄과 밑줄 대신)
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '12.5px', maxHeight: '15em', padding: '4px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '2px 8px 2px 4px', borderRadius: '5px', lineHeight: '1.6' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--sel)', color: 'var(--text)' },
  '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: '700', color: 'var(--accent)' },
  '.cm-completionIcon': { opacity: '0.55', width: '1.2em', paddingRight: '4px' },
  '.cm-completionDetail': { color: 'var(--muted)', fontStyle: 'normal', marginLeft: '8px' },
  '.cm-placeholder': { color: 'var(--muted)' },
})

function create(parent, o) {
  const lang = new Compartment()
  const ro = new Compartment()
  let schema = o.schema || {}
  // 이 스키마의 객체는 앞에 스키마 이름 없이도 자동 완성에 뜬다(MSSQL dbo, PostgreSQL public, MySQL은 그 데이터베이스)
  let defaultSchema = o.defaultSchema
  let dialect = o.dialect || 'postgres'
  const langOf = () => sql({ dialect: DIALECTS[dialect] || PostgreSQL, schema, defaultSchema, upperCaseKeywords: true })
  // Cmd/Ctrl+Enter: 고른 글, 없으면 커서가 있는 문장(빈 줄로 나뉜 덩어리). Cmd/Ctrl+Shift+Enter: 전체
  const run = () => {
    if (!o.onRun) return false
    o.onRun('current')
    return true
  }
  const runAll = () => {
    if (!o.onRun) return false
    o.onRun('all')
    return true
  }
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: o.doc || '',
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ activateOnTyping: true, maxRenderedOptions: 80 }),
        highlightActiveLine(),
        highlightSelectionMatches(),
        syntaxHighlighting(style),
        keymap.of([{ key: 'Mod-Enter', run, preventDefault: true }, { key: 'Mod-Shift-Enter', run: runAll, preventDefault: true }, ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, tabKey]),
        lang.of(langOf()),
        ro.of([EditorState.readOnly.of(!!o.readOnly), EditorView.editable.of(!o.readOnly)]),
        theme,
        EditorView.lineWrapping,
        o.placeholder ? ph(o.placeholder) : [],
        EditorView.updateListener.of((u) => {
          if (u.docChanged && o.onChange) o.onChange()
        }),
      ],
    }),
  })
  return {
    text: () => view.state.doc.toString(),
    /** 고른 글(없으면 전체) */
    selection: () => {
      const sel = view.state.selection.main
      return sel.empty ? view.state.doc.toString() : view.state.sliceDoc(sel.from, sel.to)
    },
    /** 고른 글(없으면 '') */
    selectedText: () => {
      const sel = view.state.selection.main
      return sel.empty ? '' : view.state.sliceDoc(sel.from, sel.to)
    },
    /** 커서가 있는 문장: 빈 줄로 나뉜 덩어리. 커서가 빈 줄에 있으면 바로 위 덩어리. 고르기도 그 덩어리로 옮긴다 */
    statementAt: () => {
      const doc = view.state.doc
      const blank = (n) => !doc.line(n).text.trim()
      let n = doc.lineAt(view.state.selection.main.head).number
      while (n > 1 && blank(n)) n--
      if (blank(n)) return ''
      let a = n
      let b = n
      while (a > 1 && !blank(a - 1)) a--
      while (b < doc.lines && !blank(b + 1)) b++
      const from = doc.line(a).from
      const to = doc.line(b).to
      view.dispatch({ selection: { anchor: from, head: to } })
      setTimeout(() => {
        if (view.state.selection.main.from === from && view.state.selection.main.to === to) view.dispatch({ selection: { anchor: view.state.selection.main.head } })
      }, 700)
      return view.state.sliceDoc(from, to)
    },
    setReadOnly: (on) => view.dispatch({ effects: ro.reconfigure([EditorState.readOnly.of(!!on), EditorView.editable.of(!on)]) }),
    set: (doc) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } }),
    /** 커서 자리에 넣는다(고른 글이 있으면 바꾼다) */
    insert: (text) => {
      const sel = view.state.selection.main
      view.dispatch({ changes: { from: sel.from, to: sel.to, insert: text }, selection: { anchor: sel.from + text.length } })
      view.focus()
    },
    setSchema: (s, def) => {
      schema = s || {}
      if (def !== undefined) defaultSchema = def || undefined
      view.dispatch({ effects: lang.reconfigure(langOf()) })
    },
    setDialect: (d) => {
      dialect = d
      view.dispatch({ effects: lang.reconfigure(langOf()) })
    },
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  }
}

window.DBEditor = { create }
