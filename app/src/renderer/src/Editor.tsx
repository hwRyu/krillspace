// 마크다운 원문을 그대로 편집하는 편집기(CodeMirror 6). 미리보기는 원문 위에 꾸밈만 입힌다(preview.ts).
// 원문을 직접 고치므로 저장할 때 공백, 목록 기호, 표 정렬이 바뀌지 않는다.

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { getDragLink, mdLink } from './dragLink'
import { Annotation, Compartment, EditorState, Prec, Transaction } from '@codemirror/state'
import { drawSelection, EditorView, hoverTooltip, keymap, placeholder, type ViewUpdate } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { closeSearchPanel, highlightSelectionMatches, openSearchPanel, search, searchKeymap, searchPanelOpen } from '@codemirror/search'
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { classHighlighter, tags } from '@lezer/highlight'
import { t } from '../../shared/i18n'
import { codeBlockAt } from '../../shared/codeblock'
import { codeLanguage } from './codelang'
import { iconSvg } from './Icon'
import { codeBlocks, livePreview, type ImageLoader } from './preview'
import { EditorTools, InsertPopup, applyItem, insertItems, matchItems, wrapSelection, type InsertItem } from './insert'
import type { EditorPort } from './session'
import { isNoteHref } from '../../shared/notelink'

/** 사용자가 친 것이 아닌 변경(외부 변경 반영)에 붙인다. */
const External = Annotation.define<boolean>()

const highlight = HighlightStyle.define([
  { tag: tags.heading1, fontSize: '1.6em', fontWeight: '700' },
  { tag: tags.heading2, fontSize: '1.35em', fontWeight: '700' },
  { tag: tags.heading3, fontSize: '1.15em', fontWeight: '700' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: '700' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.link, tags.url], color: 'var(--accent)' },
  // 코드의 배경은 비치는 색으로 둔다(불투명하면 끌어서 고른 표시가 그 뒤에 가려진다). 모양은 아래 theme의 .cm-mono
  { tag: tags.monospace, class: 'cm-mono' },
  { tag: tags.quote, color: 'var(--muted)', fontStyle: 'italic' },
  { tag: [tags.processingInstruction, tags.meta, tags.contentSeparator], color: 'var(--faint)' },
  { tag: tags.list, color: 'var(--text)' },
])

export const editorTheme = EditorView.theme({
  // 편집기 안의 쌓임 순서(찾기 창 z-index 300, 줄 번호 200 등)가 앱의 메뉴·툴팁(60·100)을 덮지 않게 편집기를 따로 쌓는다
  '&': { height: '100%', fontSize: '15px', color: 'var(--text)', backgroundColor: 'transparent', isolation: 'isolate' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--sans)', lineHeight: '1.7', overflow: 'auto' },
  '.cm-content': { padding: '8px 0 40vh', maxWidth: 'var(--doc-width)', margin: '0 auto', caretColor: 'var(--accent)' },
  '.cm-line': { padding: '0 28px' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'var(--selection) !important' },
  '.cm-placeholder': { color: 'var(--faint)' },
  '.cm-mono': { fontFamily: 'var(--mono)', fontSize: '0.92em', backgroundColor: 'var(--code-tint)', borderRadius: '3px' },
  // 코드 블록의 줄은 줄 배경이 있으므로 글자 배경을 겹치지 않는다
  '.cm-md-code .cm-mono': { backgroundColor: 'transparent', fontSize: '1em', borderRadius: '0' },
  '.cm-link-tip': { padding: '2px' },
  '.cm-link-tip button': { display: 'flex', alignItems: 'center', gap: '6px', border: 'none', background: 'transparent', color: 'var(--text)', padding: '4px 8px', borderRadius: '6px', cursor: 'pointer', font: 'inherit', fontSize: '13px' },
  '.cm-link-tip button:hover': { backgroundColor: 'var(--hover, var(--selection))' },
  '.cm-link-tip svg': { width: '15px', height: '15px', flex: 'none' },
  // 찾기 창(Cmd/Ctrl+F): 문서 위에 붙는다
  '.cm-panels': { backgroundColor: 'var(--panel)', color: 'var(--text)', fontFamily: 'var(--sans)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-search': { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 6px', padding: '6px 28px', fontSize: '13px' },
  '.cm-search br': { flexBasis: '100%', height: 0 },
  '.cm-search .cm-textfield': { font: 'inherit', fontSize: '13px', padding: '3px 8px', border: '1px solid var(--border)', borderRadius: '6px', background: 'var(--bg)', color: 'var(--text)', minWidth: '200px' },
  '.cm-search .cm-textfield:focus': { outline: '2px solid var(--accent)', outlineOffset: '-1px' },
  '.cm-search .cm-button': { font: 'inherit', fontSize: '12.5px', padding: '3px 9px', border: '1px solid var(--border)', borderRadius: '6px', backgroundImage: 'none', background: 'var(--bg)', color: 'var(--text)', cursor: 'pointer' },
  '.cm-search .cm-button:hover': { backgroundColor: 'var(--hover, var(--selection))' },
  '.cm-search label': { display: 'inline-flex', alignItems: 'center', gap: '3px', color: 'var(--muted)', fontSize: '12.5px' },
  '.cm-search button[name=close]': { position: 'static', marginLeft: 'auto', border: 'none', background: 'transparent', color: 'var(--muted)', fontSize: '18px', cursor: 'pointer', padding: '0 4px' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, #f5c518 35%, transparent)', borderRadius: '2px' },
  '.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, #f59e0b 60%, transparent)' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--accent) 14%, transparent)' },
})

/** 찾기 창의 말(CodeMirror의 영어 문구 → 화면 언어) */
export const searchPhrases = () =>
  EditorState.phrases.of({
    Find: t('Find'),
    Replace: t('Replace'),
    next: t('Next'),
    previous: t('Previous'),
    all: t('Select all matches'),
    'match case': t('Match case'),
    regexp: t('Regular expression'),
    'by word': t('Whole word'),
    replace: t('Replace one'),
    'replace all': t('Replace all'),
    close: t('Close'),
    'current match': t('Current match'),
    'on line': t('on line'),
    'replaced $ matches': t('Replaced $ matches'),
    'replaced match on line $': t('Replaced the match on line $'),
    'Go to line': t('Go to line'),
    go: t('Go'),
  })

const LINK_AT = /(krillspace:\/\/[a-z][a-z0-9-]*\/[A-Za-z0-9_~-]+)|(https?:\/\/[^\s)<>\]]+)/g
const OPENABLE = /^(krillspace:\/\/[a-z][a-z0-9-]*\/[A-Za-z0-9_~-]+|https?:\/\/\S+)$/

/**
 * pos에 있는 링크. [글](주소)는 글 위에서도 찾는다(미리보기에서는 주소가 가려져 있다). 그 밖에는 글에 그대로 적힌 주소.
 * 열 수 있는 것(krillspace://, http(s)://)만 돌려준다
 */
export function linkAt(state: EditorState, pos: number): { from: number; to: number; url: string } | undefined {
  for (const side of [1, -1] as const) {
    for (let n = syntaxTree(state).resolveInner(pos, side); n; n = n.parent!) {
      if (n.name === 'Link' || n.name === 'Image' || n.name === 'Autolink') {
        const u = n.getChild('URL')
        const url = u && state.sliceDoc(u.from, u.to).replace(/^<(.*)>$/, '$1').trim()
        if (url && (OPENABLE.test(url) || isNoteHref(url))) return { from: n.from, to: n.to, url }
        break
      }
      if (!n.parent) break
    }
  }
  const line = state.doc.lineAt(pos)
  for (const m of line.text.matchAll(LINK_AT)) {
    const from = line.from + m.index
    if (pos >= from && pos <= from + m[0].length) return { from, to: from + m[0].length, url: m[0] }
  }
  return undefined
}

/** 링크 위에 뜨는 단추의 이름: 어디로 가는지 */
function openLabel(url: string): string {
  if (isNoteHref(url)) return t('Open note')
  const kind = /^krillspace:\/\/([a-z][a-z0-9-]*)\//.exec(url)?.[1]
  switch (kind) {
    case 'note':
      return t('Open note')
    case 'file':
      return t('Preview file')
    case 'thread':
      return t('Open thread')
    case 'msg':
      return t('Go to message')
    case 'channel':
      return t('Open channel')
    case 'wsnote':
      return t('Open shared note')
    case 'term':
      return t('Go to terminal')
    case undefined:
      return t('Open in browser ({host})', { host: (() => { try { return new URL(url).host } catch { return url.slice(0, 40) } })() })
    default:
      return t('Open link')
  }
}

/** 글의 한 곳을 고친 것. at은 고치기 전 글에서의 위치(UTF-16 단위) */
export interface TextChange {
  at: number
  del: number
  ins: string
}

export interface EditorProps {
  initialText: string
  /** 라이브 미리보기. 끄면 원문만 보인다 */
  preview: boolean
  onLocalEdit(): void
  /**
   * 사용자가 고친 곳(공유 노트). 한 번에 여러 곳이면 앞에서부터, 위치는 앞의 것을 적용한 뒤의 글 기준이다:
   * 받은 순서대로 지우고 넣으면 편집기와 같은 글이 된다.
   */
  onChanges?(changes: TextChange[]): void
  /** Cmd/Ctrl+클릭한 링크 */
  onOpenLink(link: string): void
  /** 읽기만 한다(파일 미리보기) */
  readOnly?: boolean
  /** 미리보기에서 그림(![](주소))을 그릴 주소를 얻는다. 없으면 그림 대신 까닭을 보인다 */
  resolveImage?: ImageLoader
  /** Cmd/Ctrl+Enter: 고른 글이나 커서가 든 코드 블록을 터미널에서 실행한다 */
  onRunCode?(code: string): void
  /** 처음 열 때 되살릴 커서와 스크롤(탭을 바꿨다 돌아올 때) */
  initialView?: EditorViewState
}

/** 탭을 바꿨다 돌아올 때 되살리는 것 */
export interface EditorViewState {
  anchor: number
  head: number
  scroll: number
}

export interface EditorHandle extends EditorPort {
  focus(): void
  /** 커서 자리에 글을 넣는다. 사용자가 친 것으로 다룬다 */
  insertText(text: string): void
  /** 다른 사람이 고친 곳을 반영한다(공유 노트). 위치는 모두 지금 글 기준이다. 되돌리기 기록에 넣지 않는다 */
  applyChanges(changes: TextChange[]): void
  /** 지금 커서와 스크롤 */
  viewState(): EditorViewState | undefined
  /** 고른 곳의 줄 번호(1부터). 고른 곳이 없으면 undefined */
  selectedLines(): { from: number; to: number } | undefined
  /** 문서 안 찾기 창을 열고 찾을 칸에 커서를 둔다(열려 있으면 닫는다) */
  toggleFind(): void
}

interface Menu {
  from: number
  trigger: boolean
  index: number
  query: string
  mode: 'items' | { search: string[] | 'all'; label: string; cut?: number } | 'events'
}

export const Editor = forwardRef<EditorHandle, EditorProps>(function Editor(props, ref) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const cb = useRef(props)
  cb.current = props
  /** 편집기가 없어진 뒤에도 마지막 내용을 돌려준다(닫는 중의 저장이 옛 내용을 쓰지 않게) */
  const lastText = useRef(props.initialText)
  const previewSlot = useRef(new Compartment())
  const images: ImageLoader = (src) => cb.current.resolveImage?.(src) ?? Promise.resolve({ problem: 'outside' })
  const box = useRef<HTMLDivElement>(null)
  const menuItems = useRef<InsertItem[]>([])
  // 빠른 넣기 메뉴. from은 / 나 @를 친 자리(도구 줄에서 열면 커서 자리), trigger는 그 글자를 쳤는지
  const [menu, setMenuState] = useState<Menu | null>(null)
  const menuRef = useRef<Menu | null>(null)
  const setMenu = (m: Menu | null) => {
    menuRef.current = m
    setMenuState(m)
  }
  const closeMenu = () => {
    setMenu(null)
    view.current?.focus()
  }
  /** items 모드에서 고르기: 친 글(/와 거르는 글)을 지우고 넣는다 */
  const pickItem = (it: InsertItem) => {
    const v = view.current
    const m = menuRef.current
    if (!v || !m) return
    const head = v.state.selection.main.head
    v.dispatch({ changes: { from: m.from, to: Math.max(m.from, head) }, selection: { anchor: m.from } })
    if (applyItem(v, it, m.from)) return setMenu(null)
    setMenu({ ...m, trigger: false, index: 0, query: '', mode: it.events ? 'events' : { search: it.search!, label: it.label } })
  }
  /** 메뉴가 열려 있을 때의 키. 편집기의 확장은 처음 만든 함수를 들고 있으므로 ref만 쓴다 */
  const menuKey = (k: 'down' | 'up' | 'enter' | 'esc'): boolean => {
    const m = menuRef.current
    if (!m || m.mode !== 'items') return false
    if (k === 'esc') return (setMenu(null), true)
    const list = menuItems.current
    if (list.length === 0) return false
    const i = Math.min(m.index, list.length - 1)
    if (k === 'enter') return (pickItem(list[i]), true)
    setMenu({ ...m, index: k === 'down' ? (i + 1) % list.length : (i - 1 + list.length) % list.length })
    return true
  }
  /**
   * 앱 전체의 기호 규칙: / 를 치면 넣기 메뉴(할 일)를 열고 그 뒤에 친 글로 거른다. 줄을 벗어나거나 맞는 것이 없으면 닫는다.
   * 글 가운데(빈칸 뒤)의 # 은 자료·장소를 찾아 링크로 넣는다(고르면 그 #이 링크로 바뀐다). 줄 처음의 # 은 마크다운 제목이라 그대로 둔다.
   */
  const trackMenu = (u: ViewUpdate) => {
    const m = menuRef.current
    if (!m) {
      if (!u.docChanged) return
      let hit: number | null = null
      let sigil = ''
      for (const tr of u.transactions) {
        if (tr.annotation(External) || !tr.isUserEvent('input.type')) continue
        tr.changes.iterChanges((fromA, toA, fromB, _toB, ins) => {
          const c = ins.toString()
          if (fromA === toA && (c === '/' || c === '#')) (hit = fromB, (sigil = c))
        })
      }
      if (hit === null) return
      const at: number = hit
      const line = u.state.doc.lineAt(at)
      if (at !== line.from && !/\s/.test(u.state.sliceDoc(at - 1, at))) return
      if (sigil === '#') {
        // 줄 처음(제목)이나 목록·할 일·인용 기호 바로 뒤가 아니라 글 가운데의 # 만
        if (/^\s*(([-*+]|\d+[.)])(\s+\[[ xX]\])?|>)?\s*$/.test(u.state.sliceDoc(line.from, at))) return
        return setMenu({ from: at, trigger: true, index: 0, query: '', mode: { search: 'all', label: t('Link anything'), cut: 1 } })
      }
      setMenu({ from: at, trigger: true, index: 0, query: '', mode: 'items' })
      return
    }
    const from = u.docChanged ? u.changes.mapPos(m.from, 1) : m.from
    if (m.mode !== 'items') {
      if (from !== m.from) setMenu({ ...m, from })
      return
    }
    const head = u.state.selection.main.head
    const start = from + (m.trigger ? 1 : 0)
    const gone = (m.trigger && !/^\/$/.test(u.state.sliceDoc(from, from + 1))) || head < start || u.state.doc.lineAt(head).number !== u.state.doc.lineAt(from).number
    const q = gone ? '' : u.state.sliceDoc(start, head)
    if (gone || q.length > 24 || /^\s/.test(q) || (q && matchItems(insertItems(), q).length === 0)) return setMenu(null)
    if (q !== m.query || from !== m.from) setMenu({ ...m, from, query: q, index: 0 })
  }
  const openMenu = (kind: 'items' | 'link') => {
    const v = view.current
    if (!v) return
    const head = v.state.selection.main.head
    setMenu({ from: head, trigger: false, index: 0, query: '', mode: kind === 'items' ? 'items' : { search: 'all', label: t('Link anything') } })
    v.focus()
  }

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: props.initialText,
        extensions: [
          history(),
          drawSelection(),
          // 메뉴가 열려 있으면 위아래·Enter·Esc를 메뉴가 받는다
          Prec.highest(
            keymap.of([
              { key: 'ArrowDown', run: () => menuKey('down') },
              { key: 'ArrowUp', run: () => menuKey('up') },
              { key: 'Enter', run: () => menuKey('enter') },
              { key: 'Tab', run: () => menuKey('enter') },
              { key: 'Escape', run: () => menuKey('esc') },
            ]),
          ),
          keymap.of([
            { key: 'Mod-b', run: (vw) => (wrapSelection(vw, '**'), true) },
            { key: 'Mod-i', run: (vw) => (wrapSelection(vw, '*'), true) },
            {
              key: 'Mod-Enter',
              run: (vw) => {
                if (!cb.current.onRunCode) return false
                const sel = vw.state.selection.main
                const code = sel.empty ? codeBlockAt(vw.state.doc.toString(), sel.head)?.code : vw.state.sliceDoc(sel.from, sel.to)
                if (!code?.trim()) return false
                cb.current.onRunCode(code)
                return true
              },
            },
            ...searchKeymap,
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          // GFM: 취소선, 표, 할 일 목록. 코드 블록 안은 울타리 뒤에 적은 종류(bash, sql, csharp…)의 문법으로 읽어 색을 입힌다
          markdown({ base: markdownLanguage, codeLanguages: (info) => codeLanguage(info) }),
          // 문서 안 찾기(Cmd/Ctrl+F, 다음 F3·Enter): 맞는 곳을 모두 칠하고, 고칠 수 있는 문서면 바꾸기도 된다
          search({ top: true }),
          highlightSelectionMatches(),
          searchPhrases(),
          codeBlocks(),
          previewSlot.current.of(props.preview ? livePreview({ image: images }) : []),
          // 링크에 마우스를 올리면 여는 단추를 보인다(Cmd/Ctrl+클릭과 같다)
          hoverTooltip(
            (vw, pos) => {
              const l = linkAt(vw.state, pos)
              if (!l) return null
              return {
                pos: l.from,
                end: l.to,
                above: true,
                create: () => {
                  const dom = document.createElement('div')
                  dom.className = 'cm-link-tip'
                  const btn = document.createElement('button')
                  btn.type = 'button'
                  btn.dataset.testid = 'link-open'
                  const label = openLabel(l.url)
                  btn.setAttribute('aria-label', label)
                  const text = document.createElement('span')
                  text.textContent = label
                  btn.append(iconSvg('external'), text)
                  btn.addEventListener('mousedown', (e) => e.preventDefault())
                  btn.addEventListener('click', (e) => {
                    e.preventDefault()
                    cb.current.onOpenLink(l.url)
                  })
                  dom.append(btn)
                  return { dom }
                },
              }
            },
            { hoverTime: 250 },
          ),
          syntaxHighlighting(highlight),
          // 코드의 문법 색: tok-* 클래스를 붙이고 색은 styles.css가 정한다(AI 답의 코드 블록과 같은 색)
          syntaxHighlighting(classHighlighter),
          EditorView.lineWrapping,
          ...(props.readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ tabindex: '0' }) /* 읽기 전용이어도 눌러 포커스를 받아 Cmd/Ctrl+F가 든다 */] : [placeholder(t('Start writing in Markdown'))]),
          editorTheme,
          EditorView.updateListener.of((u) => {
            if (!props.readOnly) trackMenu(u)
            if (!u.docChanged) return
            const local = u.transactions.filter((tr) => tr.docChanged && !tr.annotation(External))
            if (local.length === 0) return
            if (cb.current.onChanges) {
              const out: TextChange[] = []
              // fromB는 그 트랜잭션의 앞선 변경을 적용한 뒤의 위치다
              for (const tr of local) tr.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => out.push({ at: fromB, del: toA - fromA, ins: inserted.toString() }))
              cb.current.onChanges(out)
            }
            cb.current.onLocalEdit()
          }),
          EditorView.domEventHandlers({
            // 앱 안의 노트·파일을 끌어 놓으면 놓은 자리에 마크다운 링크를 넣는다
            drop(e, vw) {
              const dl = getDragLink(e)
              if (!dl) return false
              e.preventDefault()
              const pos = vw.posAtCoords({ x: e.clientX, y: e.clientY }) ?? vw.state.selection.main.head
              const text = mdLink(dl)
              vw.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length }, userEvent: 'input.drop' })
              vw.focus()
              return true
            },
            blur() {
              if (menuRef.current?.mode === 'items') setMenu(null)
              return false
            },
            mousedown(e, vw) {
              // 고칠 수 있는 노트는 ⌘/Ctrl+클릭으로, 읽기만 하는 미리보기(파일 탭의 MD)는 그냥 눌러도 링크로 간다
              if (!(e.metaKey || e.ctrlKey) && !(cb.current.readOnly && e.button === 0)) return false
              const pos = vw.posAtCoords({ x: e.clientX, y: e.clientY })
              if (pos === null) return false
              const l = linkAt(vw.state, pos)
              if (!l) return false
              e.preventDefault()
              cb.current.onOpenLink(l.url)
              return true
            },
          }),
        ],
      }),
    })
    view.current = v
    const iv = props.initialView
    if (iv) {
      const len = v.state.doc.length
      v.dispatch({ selection: { anchor: Math.min(iv.anchor, len), head: Math.min(iv.head, len) } })
      // 그려진 뒤에 스크롤을 되살린다
      requestAnimationFrame(() => {
        if (view.current === v) v.scrollDOM.scrollTop = iv.scroll
      })
    }
    return () => {
      lastText.current = v.state.doc.toString()
      v.destroy()
      view.current = null
    }
    // 노트가 바뀌면 부모가 key로 이 컴포넌트를 새로 만든다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    view.current?.dispatch({ effects: previewSlot.current.reconfigure(props.preview ? livePreview({ image: images }) : []) })
  }, [props.preview])

  useImperativeHandle(ref, () => ({
    getText: () => view.current?.state.doc.toString() ?? lastText.current,
    setText(text: string) {
      const v = view.current
      if (!v) return
      const old = v.state.doc.toString()
      if (old === text) return
      // 바뀐 가운데 부분만 바꿔 커서와 스크롤을 유지한다
      let start = 0
      const max = Math.min(old.length, text.length)
      while (start < max && old.charCodeAt(start) === text.charCodeAt(start)) start++
      let endOld = old.length
      let endNew = text.length
      while (endOld > start && endNew > start && old.charCodeAt(endOld - 1) === text.charCodeAt(endNew - 1)) {
        endOld--
        endNew--
      }
      v.dispatch({ changes: { from: start, to: endOld, insert: text.slice(start, endNew) }, annotations: External.of(true) })
    },
    applyChanges(changes: TextChange[]) {
      const v = view.current
      if (!v || changes.length === 0) return
      v.dispatch({
        changes: changes.map((c) => ({ from: c.at, to: c.at + c.del, insert: c.ins })),
        annotations: [External.of(true), Transaction.addToHistory.of(false)],
      })
    },
    focus: () => view.current?.focus(),
    toggleFind() {
      const v = view.current
      if (!v) return
      if (searchPanelOpen(v.state)) {
        closeSearchPanel(v)
        v.focus()
      } else openSearchPanel(v)
    },
    viewState() {
      const v = view.current
      if (!v) return undefined
      const sel = v.state.selection.main
      return { anchor: sel.anchor, head: sel.head, scroll: v.scrollDOM.scrollTop }
    },
    selectedLines() {
      const v = view.current
      const sel = v?.state.selection.main
      if (!v || !sel || sel.empty) return undefined
      return { from: v.state.doc.lineAt(sel.from).number, to: v.state.doc.lineAt(sel.to).number }
    },
    insertText(text: string) {
      const v = view.current
      if (!v) return
      const { from, to } = v.state.selection.main
      v.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, scrollIntoView: true })
      v.focus()
    },
  }))

  const items = menu?.mode === 'items' ? matchItems(insertItems(), menu.query) : []
  menuItems.current = items
  let pos: { x: number; y: number } | null = null
  if (menu && view.current && box.current) {
    const c = view.current.coordsAtPos(menu.from)
    const r = box.current.getBoundingClientRect()
    if (c) {
      const below = c.bottom + 320 < window.innerHeight
      pos = { x: Math.max(8, Math.min(c.left - r.left, r.width - 360)), y: below ? c.bottom - r.top + 4 : Math.max(8, c.top - r.top - 324) }
    }
  }
  return (
    <div className="editor-box" ref={box}>
      {!props.readOnly && <EditorTools view={() => view.current} onMenu={openMenu} />}
      <div className="editor" ref={host} />
      {menu && pos && view.current && (
        <InsertPopup
          view={view.current}
          at={menu.from}
          x={pos.x}
          y={pos.y}
          query={menu.query}
          mode={menu.mode}
          index={Math.min(menu.index, Math.max(0, items.length - 1))}
          onIndex={(i) => setMenu({ ...menu, index: i })}
          onPick={pickItem}
          onClose={closeMenu}
        />
      )}
    </div>
  )
})
