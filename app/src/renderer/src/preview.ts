// 라이브 미리보기: 원문은 그대로 두고, 커서가 없는 곳의 마크다운 기호만 가려 보여 준다.
// 문서 내용은 바꾸지 않는다(체크박스를 누를 때만 그 글자 하나를 바꾼다). 커서가 들어간 줄과 요소는 원문이 그대로 보인다.
//
//   제목       # 기호를 가린다
//   강조       ** * ~~ ` 기호를 가린다
//   링크       [글](주소)에서 글만 보인다. Cmd/Ctrl+클릭이나 마우스를 올리면 뜨는 단추로 연다(Editor.tsx)
//   그림       ![설명](주소)와 그림 파일의 링크 [도면.png](krillspace://file/ID)를 그림으로 보인다. 주소는 노트 기준 상대 경로나 krillspace://file/ID(메인이 미리보기 주소로 바꿔 줌)
//   목록       - 를 • 로, - [ ] 를 체크박스로 보인다
//   인용       > 를 가리고 왼쪽에 선을 긋는다
//   코드 블록  고정폭 글꼴과 배경, 첫 줄 오른쪽에 종류(언어) 고르기와 복사 단추. 미리보기를 꺼도 붙는다(codeBlocks)
//   구분선     --- 를 선으로 보인다
//   표         | 칸 | 칸 | 표를 표 모양으로 그린다(커서가 표 안에 들어가면 원문). 줄을 넘는 꾸밈이라 ViewPlugin이 아니라 StateField(tables)가 만든다
//   mermaid    ```mermaid 코드 블록을 그림으로 그린다(커서가 블록에 닿거나 그림을 누르면 원문). 라이브러리는 처음 그릴 때 읽고, 노트의 글로 스크립트가 돌지 않게 strict로 그린다(mermaid.ts)

import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Extension, type Range, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view'
import { t } from '../../shared/i18n'
import { codeBlockAt } from '../../shared/codeblock'
import { CODE_LANGS, codeLangOf } from './codelang'
import { iconSvg } from './Icon'
import { mermaidBlocks } from './mermaid'

/** 노트의 그림 주소를 화면이 그릴 주소로 바꾼다(file.embed). url이 없으면 problem이 까닭 */
export type ImageLoader = (src: string) => Promise<{ url?: string; problem?: string }>

/** 같은 그림을 다시 그릴 때 메인에 다시 묻지 않는다. 그리지 못하면(주소가 만료 등) 잊는다 */
class ImageCache {
  private readonly map = new Map<string, Promise<{ url?: string; problem?: string }>>()
  constructor(private readonly load?: ImageLoader) {}
  get(src: string) {
    let p = this.map.get(src)
    if (!p) {
      p = this.load ? this.load(src).catch(() => ({ problem: 'missing' })) : Promise.resolve({ problem: 'outside' })
      this.map.set(src, p)
    }
    return p
  }
  forget(src: string) {
    this.map.delete(src)
  }
}

function imageProblem(problem: string | undefined, label: string): string {
  switch (problem) {
    case 'remote':
      return t("Images from the internet aren't shown: {name}", { name: label })
    case 'outside':
      return t('Only images inside the notes folder are shown: {name}', { name: label })
    case 'type':
      return t('Not an image file: {name}', { name: label })
    default:
      return t('Image not found: {name}', { name: label })
  }
}

class Picture extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly cache: ImageCache,
  ) {
    super()
  }
  eq(o: Picture) {
    return o.src === this.src && o.alt === this.alt
  }
  toDOM(view: EditorView) {
    const box = document.createElement('span')
    box.className = 'cm-md-img'
    box.dataset.testid = 'note-image'
    const label = this.alt || this.src
    const say = (text: string, cls: string) => {
      const s = document.createElement('span')
      s.className = cls
      s.textContent = text
      box.replaceChildren(s)
      view.requestMeasure()
    }
    const show = (url: string, retry: boolean) => {
      const img = document.createElement('img')
      img.alt = this.alt
      img.draggable = false
      img.addEventListener('load', () => view.requestMeasure())
      img.addEventListener('error', () => {
        this.cache.forget(this.src)
        // 미리보기 주소가 오래되어 밀려났을 수 있다. 한 번만 다시 묻는다
        if (retry) void this.cache.get(this.src).then((r) => (r.url ? show(r.url, false) : say(imageProblem(r.problem, label), 'cm-md-img-note')))
        else say(imageProblem('missing', label), 'cm-md-img-note')
      })
      img.src = url
      box.replaceChildren(img)
    }
    if (/^data:image\//i.test(this.src)) show(this.src, false)
    else {
      say(label, 'cm-md-img-loading')
      void this.cache.get(this.src).then((r) => (r.url ? show(r.url, true) : say(imageProblem(r.problem, label), 'cm-md-img-note')))
    }
    return box
  }
  // 그림을 누르면 커서가 들어가 원문이 보인다
  ignoreEvent() {
    return false
  }
}

const FILE_LINK = /^krillspace:\/\/file\/f[0-9a-f]{16}$/
const IMAGE_NAME = /\.(png|jpe?g|gif|webp|bmp|avif|svg|ico)$/i

/** 링크가 이 컴퓨터의 그림 파일을 가리키는가. 인터넷 주소(http)와 앱 링크(krillspace://)는 링크로 둔다 */
function localImage(src: string): boolean {
  const s = src.replace(/^<(.*)>$/, '$1').replace(/[?#].*$/, '')
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^file:/i.test(s) && !/^[a-z]:[\\/]/i.test(s)) return false
  return IMAGE_NAME.test(s)
}

const refresh = StateEffect.define<null>()
const hide = Decoration.replace({})
const linkMark = Decoration.mark({ class: 'cm-md-link' })

class Bullet extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-md-bullet'
    s.textContent = '•'
    return s
  }
}

class Rule extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-md-hr'
    return s
  }
}

class Task extends WidgetType {
  constructor(readonly checked: boolean) {
    super()
  }
  eq(o: Task) {
    return o.checked === this.checked
  }
  toDOM(view: EditorView) {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'cm-md-task'
    box.checked = this.checked
    box.setAttribute('aria-label', this.checked ? t('Done') : t('To do'))
    box.addEventListener('mousedown', (e) => {
      e.preventDefault() // 커서를 옮기지 않는다
      const pos = view.posAtDOM(box)
      const cur = view.state.sliceDoc(pos, pos + 3)
      if (/^\[[ xX]\]$/.test(cur)) view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: cur[1] === ' ' ? 'x' : ' ' }, userEvent: 'input.task' })
    })
    return box
  }
  ignoreEvent() {
    return false
  }
}

function build(view: EditorView, cache: ImageCache): DecorationSet {
  const { state } = view
  const ranges = state.selection.ranges
  const touches = (from: number, to: number) => ranges.some((r) => r.from <= to && r.to >= from)
  const lineTouched = (pos: number) => {
    const l = state.doc.lineAt(pos)
    return touches(l.from, l.to)
  }
  const out: Range<Decoration>[] = []
  const lined = new Set<string>()
  const lines = (from: number, to: number, cls: string) => {
    for (let pos = from; pos <= to; ) {
      const l = state.doc.lineAt(pos)
      const key = `${l.from}:${cls}`
      if (!lined.has(key)) {
        lined.add(key)
        out.push(Decoration.line({ class: cls }).range(l.from))
      }
      pos = l.to + 1
    }
  }

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(n) {
        switch (n.name) {
          case 'HeaderMark': {
            if (!n.node.parent?.name.startsWith('ATXHeading') || lineTouched(n.from)) break
            const end = state.sliceDoc(n.to, n.to + 1) === ' ' ? n.to + 1 : n.to
            if (end > n.from) out.push(hide.range(n.from, end))
            break
          }
          case 'EmphasisMark':
          case 'StrikethroughMark':
          case 'CodeMark': {
            const p = n.node.parent
            if (!p || p.name === 'FencedCode' || p.name === 'CodeBlock' || touches(p.from, p.to)) break
            out.push(hide.range(n.from, n.to))
            break
          }
          case 'Link': {
            if (touches(n.from, n.to)) break
            const marks = n.node.getChildren('LinkMark')
            if (marks.length < 2 || !n.node.getChild('URL')) break // [글](주소) 꼴만 다룬다
            const open = marks[0]
            const close = marks[1]
            if (close.from <= open.to) break
            // 그림 파일을 가리키는 링크는 그림으로 보인다: 노트에 넣은 그림 파일의 링크([도면.png](krillspace://file/ID), 예전에 넣은 것도)와
            // 이 컴퓨터의 그림 파일 경로([글](/Users/../a.png), [글](그림/a.png))
            const url = n.node.getChild('URL')!
            const src = state.sliceDoc(url.from, url.to).trim()
            const label = state.sliceDoc(open.to, close.from)
            if ((FILE_LINK.test(src) && IMAGE_NAME.test(label.trim())) || localImage(src)) {
              out.push(Decoration.replace({ widget: new Picture(src, label.replace(/\\([[\]])/g, '$1'), cache) }).range(n.from, n.to))
              return false
            }
            out.push(hide.range(open.from, open.to), linkMark.range(open.to, close.from), hide.range(close.from, n.to))
            break
          }
          case 'Image': {
            if (touches(n.from, n.to)) break
            const marks = n.node.getChildren('LinkMark')
            const url = n.node.getChild('URL')
            if (marks.length < 2 || !url) break
            const alt = state.sliceDoc(marks[0].to, marks[1].from)
            const src = state.sliceDoc(url.from, url.to).replace(/^<(.*)>$/, '$1')
            out.push(Decoration.replace({ widget: new Picture(src, alt, cache) }).range(n.from, n.to))
            return false
          }
          case 'Blockquote':
            lines(n.from, n.to, 'cm-md-quote')
            break
          case 'QuoteMark': {
            if (lineTouched(n.from)) break
            const end = state.sliceDoc(n.to, n.to + 1) === ' ' ? n.to + 1 : n.to
            out.push(hide.range(n.from, end))
            break
          }
          case 'ListMark': {
            const item = n.node.parent
            if (item?.parent?.name !== 'BulletList' || lineTouched(n.from)) break
            const task = item.getChild('Task')
            if (task && task.from > n.to) out.push(hide.range(n.from, task.from))
            else if (!task) out.push(Decoration.replace({ widget: new Bullet() }).range(n.from, n.to))
            break
          }
          case 'TaskMarker':
            if (lineTouched(n.from)) break
            out.push(Decoration.replace({ widget: new Task(/[xX]/.test(state.sliceDoc(n.from + 1, n.from + 2))) }).range(n.from, n.to))
            break
          case 'HorizontalRule':
            if (lineTouched(n.from)) break
            out.push(Decoration.replace({ widget: new Rule() }).range(n.from, n.to))
            break
        }
      },
    })
  }
  return Decoration.set(out, true)
}

// ---- 표 ----

export type CellAlign = 'left' | 'center' | 'right' | undefined
export interface ParsedTable {
  align: CellAlign[]
  /** 머리 줄(0)과 본문 줄들. 칸마다 글과 그 줄 안에서 글이 시작하는 자리 */
  rows: { line: number; cells: { text: string; at: number }[] }[]
}

/** 한 줄을 칸으로 나눈다. 앞뒤의 |는 빼고, \|는 칸을 나누지 않는다 */
function splitRow(line: string): { text: string; at: number }[] {
  const cells: { text: string; at: number }[] = []
  let start = 0
  let end = line.length
  const lead = line.match(/^\s*\|/)
  if (lead) start = lead[0].length
  const trail = line.slice(start).match(/(^|[^\\])\|\s*$/)
  if (trail) end = start + (trail.index ?? 0) + trail[1].length
  let from = start
  for (let i = start; i <= end; i++) {
    if (i === end || (line[i] === '|' && line[i - 1] !== '\\')) {
      const raw = line.slice(from, i)
      const pad = raw.length - raw.trimStart().length
      cells.push({ text: raw.trim(), at: from + pad })
      from = i + 1
    }
  }
  return cells
}

/** 칸 안의 마크다운을 글로: 링크는 글만, 강조·코드 기호와 \| 의 \ 는 뺀다(HTML로 해석하지 않는다) */
export function cellText(md: string): string {
  return md
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[^*\w])[*_]([^*_]+)[*_](?=[^*\w]|$)/g, '$1$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\\([|\\`*_~[\]])/g, '$1')
}

/** GFM 표의 원문을 줄과 칸으로 나눈다. 둘째 줄이 구분 줄(| --- | :-: |)이 아니면 undefined */
export function parseTable(text: string): ParsedTable | undefined {
  const lines = text.split('\n')
  if (lines.length < 2) return undefined
  const delim = splitRow(lines[1])
  if (!delim.length || !delim.every((c) => /^:?-+:?$/.test(c.text))) return undefined
  const align = delim.map(({ text: d }): CellAlign => (d.startsWith(':') && d.endsWith(':') ? 'center' : d.endsWith(':') ? 'right' : d.startsWith(':') ? 'left' : undefined))
  const head = splitRow(lines[0])
  const cols = head.length
  const fit = (cells: { text: string; at: number }[]) => Array.from({ length: cols }, (_, i) => cells[i] ?? { text: '', at: lines[0].length })
  const rows = [{ line: 0, cells: fit(head) }]
  for (let i = 2; i < lines.length; i++) if (lines[i].trim()) rows.push({ line: i, cells: fit(splitRow(lines[i])) })
  return { align: Array.from({ length: cols }, (_, i) => align[i]), rows }
}

export type TableEdit =
  | { kind: 'addRow'; at: number } // 본문 줄 at 자리에 빈 줄을 넣는다(0이면 맨 위, 줄 수면 맨 아래)
  | { kind: 'addCol'; at: number } // at 자리에 빈 열을 넣는다(열 수면 맨 오른쪽)
  | { kind: 'delRow'; row: number } // 본문 줄 하나를 지운다(머리 줄은 지우지 않는다)
  | { kind: 'delCol'; col: number } // 열 하나를 지운다(하나 남으면 지우지 않는다)
  | { kind: 'align'; col: number; align: CellAlign }

const delimOf = (a: CellAlign) => (a === 'center' ? ':---:' : a === 'right' ? '---:' : a === 'left' ? ':---' : '---')

/** 표를 고친 원문. 칸의 원문(마크다운)은 그대로 두고 줄 모양만 새로 맞춘다. 할 수 없는 것이면 undefined */
export function editTable(text: string, op: TableEdit): string | undefined {
  const p = parseTable(text)
  if (!p) return undefined
  let align = [...p.align]
  let rows = p.rows.map((r) => r.cells.map((c) => c.text))
  const body = rows.length - 1
  const cols = align.length
  switch (op.kind) {
    case 'addRow':
      if (op.at < 0 || op.at > body) return undefined
      rows.splice(1 + op.at, 0, Array.from({ length: cols }, () => ''))
      break
    case 'addCol':
      if (op.at < 0 || op.at > cols) return undefined
      align.splice(op.at, 0, undefined)
      rows = rows.map((r, i) => {
        const n = [...r]
        n.splice(op.at, 0, i === 0 ? t('Column {n}', { n: cols + 1 }) : '')
        return n
      })
      break
    case 'delRow':
      if (op.row < 0 || op.row >= body) return undefined
      rows.splice(1 + op.row, 1)
      break
    case 'delCol':
      if (cols <= 1 || op.col < 0 || op.col >= cols) return undefined
      align.splice(op.col, 1)
      rows = rows.map((r) => r.filter((_, i) => i !== op.col))
      break
    case 'align':
      if (op.col < 0 || op.col >= cols) return undefined
      align = align.map((a, i) => (i === op.col ? op.align : a))
      break
  }
  // 표가 들여 쓰여 있었으면(붙여 넣은 글 등) 그 들여쓰기를 그대로 둔다
  const indent = /^[ \t]*/.exec(text)![0]
  const line = (cells: string[]) => `${indent}| ${cells.join(' | ')} |`
  return [line(rows[0]), line(align.map(delimOf)), ...rows.slice(1).map(line)].join('\n')
}

class TableView extends WidgetType {
  constructor(
    readonly text: string,
    readonly editable: boolean,
  ) {
    super()
  }
  eq(o: TableView) {
    return o.text === this.text && o.editable === this.editable
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('div')
    wrap.className = 'cm-md-table'
    wrap.dataset.testid = 'note-table'
    const parsed = parseTable(this.text)
    if (!parsed) return wrap
    const table = document.createElement('table')
    const lineStarts: number[] = []
    let off = 0
    for (const l of this.text.split('\n')) {
      lineStarts.push(off)
      off += l.length + 1
    }
    // 원문 자리는 그릴 때가 아니라 누를 때 다시 본다(그 사이에 위의 글이 바뀌었을 수 있다)
    const base = () => view.posAtDOM(wrap)
    const apply = (op: TableEdit) => {
      const next = editTable(this.text, op)
      if (next === undefined) return
      const from = base()
      if (view.state.sliceDoc(from, from + this.text.length) !== this.text) return
      view.dispatch({ changes: { from, to: from + this.text.length, insert: next }, userEvent: 'input.table' })
    }
    const button = (icon: string, label: string, cls: string, testid: string, op: () => TableEdit) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = `cm-md-table-btn ${cls}`
      b.dataset.tip = label
      b.dataset.testid = testid
      b.setAttribute('aria-label', label)
      b.append(iconSvg(icon))
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', (e) => {
        e.preventDefault()
        apply(op())
      })
      return b
    }
    const body = parsed.rows.length - 1
    const cols = parsed.align.length
    parsed.rows.forEach((row, r) => {
      const tr = document.createElement('tr')
      row.cells.forEach((cell, c) => {
        const td = document.createElement(r === 0 ? 'th' : 'td')
        td.textContent = cellText(cell.text) // 글자로만 그린다
        const a = parsed.align[c]
        if (a) td.style.textAlign = a
        // 칸을 누르면 그 칸의 글 끝에 커서를 둔다(원문이 보여 고칠 수 있다)
        td.addEventListener('mousedown', (e) => {
          // 오른쪽 클릭도 커서를 옮기지 않는다(옮기면 표가 원문으로 바뀌어 메뉴가 사라진다)
          e.preventDefault()
          if (e.button !== 0) return
          view.dispatch({ selection: { anchor: Math.min(base() + lineStarts[row.line] + cell.at + cell.text.length, view.state.doc.length) } })
          view.focus()
        })
        if (this.editable)
          td.addEventListener('contextmenu', (e) => {
            e.preventDefault()
            e.stopPropagation()
            openMenu(e, r - 1, c)
          })
        tr.append(td)
      })
      ;(r === 0 ? (table.tHead ?? table.createTHead()) : (table.tBodies[0] ?? table.createTBody())).append(tr)
    })
    wrap.append(table)
    if (!this.editable) return wrap

    // 칸의 오른쪽 클릭 메뉴: 줄·열 넣기와 지우기, 정렬
    let menu: HTMLDivElement | undefined
    const closeMenu = () => {
      menu?.remove()
      menu = undefined
      document.removeEventListener('mousedown', outside, true)
      document.removeEventListener('keydown', onKey, true)
    }
    const outside = (e: MouseEvent) => {
      if (menu && !menu.contains(e.target as Node)) closeMenu()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeMenu()
      }
    }
    const openMenu = (e: MouseEvent, row: number, col: number) => {
      closeMenu()
      const items: { label: string; testid: string; op?: TableEdit }[] = [
        { label: t('Insert row above'), testid: 'table-row-above', op: row >= 0 ? { kind: 'addRow', at: row } : undefined },
        { label: t('Insert row below'), testid: 'table-row-below', op: { kind: 'addRow', at: row + 1 } },
        { label: t('Insert column left'), testid: 'table-col-left', op: { kind: 'addCol', at: col } },
        { label: t('Insert column right'), testid: 'table-col-right', op: { kind: 'addCol', at: col + 1 } },
        { label: t('Align left'), testid: 'table-align-left', op: { kind: 'align', col, align: 'left' } },
        { label: t('Align center'), testid: 'table-align-center', op: { kind: 'align', col, align: 'center' } },
        { label: t('Align right'), testid: 'table-align-right', op: { kind: 'align', col, align: 'right' } },
        { label: t('Delete row'), testid: 'table-row-delete', op: row >= 0 ? { kind: 'delRow', row } : undefined },
        { label: t('Delete column'), testid: 'table-col-delete', op: cols > 1 ? { kind: 'delCol', col } : undefined },
      ]
      menu = document.createElement('div')
      menu.className = 'cm-md-table-menu'
      menu.setAttribute('role', 'menu')
      menu.dataset.testid = 'table-menu'
      items.forEach((it, i) => {
        if (i === 4 || i === 7) menu!.append(Object.assign(document.createElement('div'), { className: 'cm-md-table-sep' }))
        const b = document.createElement('button')
        b.type = 'button'
        b.setAttribute('role', 'menuitem')
        b.textContent = it.label
        b.dataset.testid = it.testid
        b.disabled = !it.op
        b.addEventListener('mousedown', (ev) => ev.preventDefault())
        b.addEventListener('click', () => {
          closeMenu()
          if (it.op) apply(it.op)
        })
        menu!.append(b)
      })
      const box = wrap.getBoundingClientRect()
      menu.style.left = `${e.clientX - box.left}px`
      menu.style.top = `${e.clientY - box.top}px`
      wrap.append(menu)
      document.addEventListener('mousedown', outside, true)
      document.addEventListener('keydown', onKey, true)
    }
    wrap.append(
      button('plus', t('Add row'), 'cm-md-table-add-row', 'table-add-row', () => ({ kind: 'addRow', at: body })),
      button('plus', t('Add column'), 'cm-md-table-add-col', 'table-add-col', () => ({ kind: 'addCol', at: cols })),
    )
    return wrap
  }
  // 표 안의 누름은 이 꾸밈이 다룬다(편집기가 커서를 옮겨 표가 원문으로 바뀌지 않게)
  ignoreEvent() {
    return true
  }
}

function buildTables(state: EditorState): DecorationSet {
  const out: Range<Decoration>[] = []
  const ranges = state.selection.ranges
  syntaxTree(state).iterate({
    enter(n) {
      if (n.name !== 'Table') return n.name === 'Document' || n.name === 'Blockquote' || n.name.endsWith('List') || n.name === 'ListItem'
      const from = state.doc.lineAt(n.from).from
      let to = n.to
      if (state.sliceDoc(to - 1, to) === '\n') to--
      to = state.doc.lineAt(to).to
      // 커서가 표에 닿아 있으면 원문을 보인다. 줄 앞에 다른 것(목록, 인용)이 있는 표는 그리지 않는다(앞의 공백 들여쓰기는 괜찮다)
      if (ranges.some((r) => r.from <= to && r.to >= from) || !/^[ \t]*$/.test(state.sliceDoc(from, n.from))) return false
      const text = state.sliceDoc(from, to)
      if (parseTable(text)) out.push(Decoration.replace({ widget: new TableView(text, !state.readOnly), block: true }).range(from, to))
      return false
    },
  })
  return Decoration.set(out)
}

const tables = StateField.define<DecorationSet>({
  create: (state) => buildTables(state),
  update(deco, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)) return buildTables(tr.state)
    return deco.map(tr.changes)
  },
  provide: (f) => EditorView.decorations.from(f),
})

const plugin = (cache: ImageCache) =>
  ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = build(view, cache)
    }
    update(u: ViewUpdate) {
      // 한글 조합 중에는 꾸밈을 다시 만들지 않는다. 조합 중인 글자 주변의 DOM이 바뀌면 입력이 끊긴다
      if (u.view.composing) {
        this.decorations = this.decorations.map(u.changes)
        return
      }
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.selectionSet ||
        syntaxTree(u.startState) !== syntaxTree(u.state) ||
        u.transactions.some((tr) => tr.effects.some((e) => e.is(refresh)))
      )
        this.decorations = build(u.view, cache)
    }
  },
  { decorations: (v) => v.decorations },
  )

const style = EditorView.baseTheme({
  '.cm-md-link': { color: 'var(--accent)', textDecoration: 'underline', textUnderlineOffset: '3px' },
  '.cm-md-bullet': { color: 'var(--muted)', display: 'inline-block', width: '1ch', textAlign: 'center' },
  '.cm-md-task': { margin: '0 6px 0 0', verticalAlign: 'middle', width: '15px', height: '15px', accentColor: 'var(--accent)', cursor: 'pointer' },
  '.cm-md-hr': { display: 'inline-block', width: '100%', borderTop: '1px solid var(--border)', verticalAlign: 'middle' },
  '.cm-line.cm-md-quote': {
    paddingLeft: '42px',
    color: 'var(--muted)',
    backgroundImage: 'linear-gradient(var(--border), var(--border))',
    backgroundSize: '3px 100%',
    backgroundPosition: '28px 0',
    backgroundRepeat: 'no-repeat',
  },
  '.cm-md-img': { display: 'inline-block', maxWidth: '100%', verticalAlign: 'top', cursor: 'text' },
  '.cm-md-img img': { display: 'block', maxWidth: '100%', maxHeight: '480px', borderRadius: '6px', margin: '4px 0' },
  '.cm-md-img-loading': { color: 'var(--faint)' },
  '.cm-md-img-note': { color: 'var(--muted)', fontSize: '0.9em', border: '1px dashed var(--border)', borderRadius: '6px', padding: '2px 8px' },
  '.cm-md-table': { position: 'relative', display: 'inline-block', maxWidth: '100%', padding: '4px 30px 30px 0', cursor: 'text' },
  '.cm-md-table-btn': {
    position: 'absolute', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0', border: '1px dashed var(--border)', borderRadius: '6px',
    background: 'transparent', color: 'var(--muted)', cursor: 'pointer', opacity: '0', transition: 'opacity .12s',
  },
  '.cm-md-table:hover .cm-md-table-btn, .cm-md-table-btn:focus-visible': { opacity: '1' },
  '.cm-md-table-btn:hover': { color: 'var(--accent)', borderColor: 'var(--accent)' },
  '.cm-md-table-btn svg': { width: '14px', height: '14px' },
  '.cm-md-table-add-row': { left: '0', right: '30px', bottom: '4px', height: '20px' },
  '.cm-md-table-add-col': { top: '4px', bottom: '30px', right: '4px', width: '20px' },
  '.cm-md-table-menu': {
    position: 'absolute', zIndex: '20', minWidth: '160px', padding: '4px', display: 'flex', flexDirection: 'column',
    background: 'var(--bg, #fff)', border: '1px solid var(--border)', borderRadius: '8px', boxShadow: '0 6px 20px rgba(0,0,0,.15)',
  },
  '.cm-md-table-menu button': { textAlign: 'left', padding: '5px 10px', border: 'none', borderRadius: '5px', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: '0.9em', cursor: 'pointer' },
  '.cm-md-table-menu button:hover:not(:disabled)': { background: 'var(--code-bg)' },
  '.cm-md-table-menu button:disabled': { color: 'var(--faint)', cursor: 'default' },
  '.cm-md-table-sep': { height: '1px', margin: '4px 2px', background: 'var(--border)' },
  '.cm-md-table table': { borderCollapse: 'collapse', fontSize: '0.95em' },
  '.cm-md-table th, .cm-md-table td': { border: '1px solid var(--border)', padding: '4px 10px', minWidth: '48px', textAlign: 'left', verticalAlign: 'top', whiteSpace: 'pre-wrap' },
  '.cm-md-table th': { backgroundColor: 'var(--code-bg)', fontWeight: '600' },
})

const FENCE_LINE = /^(\s*(?:>\s*)*(?:`{3,}|~{3,}))(.*)$/

/** 코드 블록 첫 줄 오른쪽의 작은 줄: 종류(언어) 고르기와 복사 */
class CodeBar extends WidgetType {
  constructor(
    readonly info: string,
    readonly editable: boolean,
  ) {
    super()
  }
  eq(o: CodeBar) {
    return o.info === this.info && o.editable === this.editable
  }
  toDOM(view: EditorView) {
    const bar = document.createElement('span')
    bar.className = 'cm-md-codebar'
    bar.contentEditable = 'false'
    const raw = this.info.trim().split(/\s+/)[0] ?? ''
    const known = codeLangOf(raw)
    const nameOf = (id: string, label: string) => (id === 'text' ? t('Plain text') : label)
    if (this.editable) {
      const pick = document.createElement('select')
      pick.className = 'cm-md-codelang'
      pick.setAttribute('aria-label', t('Code type'))
      pick.title = t('Code type: colors the code and is used when you run it in the terminal')
      const add = (value: string, label: string) => {
        const o = document.createElement('option')
        o.value = value
        o.textContent = label
        pick.append(o)
      }
      add('', t('No type'))
      // 목록에 없는 이름을 적어 두었으면 그대로 보인다
      if (raw && !CODE_LANGS.some((l) => l.id === (known?.id ?? raw))) add(raw, known?.label ?? raw)
      for (const l of CODE_LANGS) add(l.id, nameOf(l.id, l.label))
      pick.value = known && CODE_LANGS.includes(known) ? known.id : raw
      pick.addEventListener('change', () => {
        // 울타리 뒤의 첫 낱말만 바꾼다(그 뒤에 적은 것은 둔다)
        const line = view.state.doc.lineAt(view.posAtDOM(bar))
        const m = FENCE_LINE.exec(line.text)
        if (!m) return
        const rest = m[2].trim().split(/\s+/).slice(1).join(' ')
        const insert = [pick.value, rest].filter(Boolean).join(' ')
        view.dispatch({ changes: { from: line.from + m[1].length, to: line.to, insert }, userEvent: 'input.codelang' })
        view.focus()
      })
      bar.append(pick)
    } else if (raw) {
      const name = document.createElement('span')
      name.className = 'cm-md-codelang'
      name.textContent = known ? nameOf(known.id, known.label) : raw
      bar.append(name)
    }
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'cm-md-codecopy'
    copy.title = t('Copy the code')
    copy.setAttribute('aria-label', t('Copy the code'))
    copy.append(iconSvg('copy'))
    copy.addEventListener('mousedown', (e) => e.preventDefault())
    copy.addEventListener('click', () => {
      const code = codeBlockAt(view.state.doc.toString(), view.posAtDOM(bar))?.code
      if (code === undefined) return
      void navigator.clipboard.writeText(code).then(() => {
        copy.replaceChildren(iconSvg('check'))
        setTimeout(() => copy.replaceChildren(iconSvg('copy')), 1200)
      })
    })
    bar.append(copy)
    return bar
  }
  // 고르기와 복사는 이 위젯이 받는다(편집기가 커서를 옮기지 않는다)
  ignoreEvent() {
    return true
  }
}

function buildCode(view: EditorView): DecorationSet {
  const { state } = view
  const out: Range<Decoration>[] = []
  const seen = new Set<number>()
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(n) {
        if (n.name !== 'FencedCode' && n.name !== 'CodeBlock') return
        if (seen.has(n.from)) return false
        seen.add(n.from)
        const first = state.doc.lineAt(n.from)
        const last = state.doc.lineAt(n.to)
        for (let pos = first.from; pos <= last.from; ) {
          const l = state.doc.lineAt(pos)
          out.push(Decoration.line({ class: `cm-md-code${l.from === first.from ? ' cm-md-code-first' : ''}${l.from === last.from ? ' cm-md-code-last' : ''}` }).range(l.from))
          pos = l.to + 1
        }
        if (n.name === 'FencedCode') {
          const info = n.node.getChild('CodeInfo')
          out.push(Decoration.widget({ widget: new CodeBar(info ? state.sliceDoc(info.from, info.to) : '', !state.readOnly), side: 1 }).range(first.to))
        }
        return false
      },
    })
  }
  return Decoration.set(out, true)
}

const codeStyle = EditorView.baseTheme({
  // 배경은 비치는 색이다: 불투명하면 끌어서 고른 표시(글자 뒤에 그려진다)가 가려져 고른 것이 보이지 않는다
  '.cm-line.cm-md-code': { position: 'relative', fontFamily: 'var(--mono)', fontSize: '0.92em', backgroundColor: 'var(--code-tint)' },
  '.cm-line.cm-md-code-first': { borderRadius: '6px 6px 0 0' },
  '.cm-line.cm-md-code-last': { borderRadius: '0 0 6px 6px' },
  '.cm-line.cm-md-code-first.cm-md-code-last': { borderRadius: '6px' },
  '.cm-md-codebar': { position: 'absolute', top: '1px', right: '6px', display: 'inline-flex', alignItems: 'center', gap: '2px', fontFamily: 'var(--sans)', userSelect: 'none' },
  '.cm-md-codelang': { maxWidth: '130px', height: '22px', padding: '0 4px', border: '1px solid transparent', borderRadius: '5px', background: 'transparent', color: 'var(--muted)', font: 'inherit', fontSize: '11.5px', cursor: 'pointer' },
  'select.cm-md-codelang:hover, select.cm-md-codelang:focus-visible': { borderColor: 'var(--border)', color: 'var(--text)', outline: 'none' },
  'span.cm-md-codelang': { display: 'inline-flex', alignItems: 'center', cursor: 'default' },
  '.cm-md-codecopy': { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '22px', height: '22px', padding: '0', border: 'none', borderRadius: '5px', background: 'transparent', color: 'var(--muted)', cursor: 'pointer' },
  '.cm-md-codecopy:hover': { background: 'var(--hover)', color: 'var(--text)' },
  '.cm-md-codecopy svg': { width: '14px', height: '14px' },
})

/** 코드 블록의 줄 모양과 종류 고르기·복사. 미리보기와 따로, 편집기에 늘 붙인다 */
export function codeBlocks(): Extension {
  return [
    ViewPlugin.fromClass(
      class {
        decorations: DecorationSet
        constructor(view: EditorView) {
          this.decorations = buildCode(view)
        }
        update(u: ViewUpdate) {
          if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state) || u.startState.readOnly !== u.state.readOnly) this.decorations = buildCode(u.view)
        }
      },
      { decorations: (v) => v.decorations },
    ),
    codeStyle,
  ]
}

export function livePreview(opts: { image?: ImageLoader } = {}): Extension {
  return [
    plugin(new ImageCache(opts.image)),
    tables,
    mermaidBlocks(),
    style,
    // 조합이 끝나면 꾸밈을 다시 만든다
    EditorView.domEventHandlers({
      compositionend(_e, view) {
        setTimeout(() => view.dispatch({ effects: refresh.of(null) }), 0)
        return false
      },
    }),
  ]
}
