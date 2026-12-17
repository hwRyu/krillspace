// Excel(.xlsx, .xls): SheetJS로 읽어 표로 그린다. 서식은 셀에 저장된 표시 글자(날짜, 숫자 형식)만 따른다.
import { read, type CellObject, type WorkSheet } from 'xlsx'
import { t } from '../shared/i18n'
import type { Render } from './main'

/** 시트 하나에서 그리는 한도. 넘으면 잘랐다고 알린다 */
const MAX_ROWS = 2000
const MAX_COLS = 100

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) => {
  const e = document.createElement(tag)
  if (text !== undefined) e.textContent = text
  if (className) e.className = className
  return e
}

function colName(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

/** "A1:C10" 꼴의 범위에서 행과 열의 수 */
function sizeOf(ref: string | undefined): { rows: number; cols: number } {
  const m = /:([A-Z]+)(\d+)$/.exec(ref ?? '') ?? /^([A-Z]+)(\d+)$/.exec(ref ?? '')
  if (!m) return { rows: 0, cols: 0 }
  let cols = 0
  for (const ch of m[1]) cols = cols * 26 + (ch.charCodeAt(0) - 64)
  return { rows: Number(m[2]), cols }
}

function table(ws: WorkSheet): { node: HTMLElement; cut: boolean } {
  const data = (ws['!data'] ?? []) as (CellObject | undefined)[][]
  // sheetRows로 잘라 읽으면 원래 범위가 !fullref에 남는다
  const full = sizeOf((ws['!fullref'] as string | undefined) ?? ws['!ref'])
  const rows = Math.min(full.rows, MAX_ROWS, Math.max(data.length, 0))
  const cols = Math.min(full.cols, MAX_COLS)
  if (!rows || !cols) return { node: el('p', t('This sheet is empty.'), 'empty'), cut: false }

  // 합친 셀: 왼쪽 위 칸에 크기를 적고, 나머지 칸은 그리지 않는다
  const span = new Map<string, { r: number; c: number }>()
  const covered = new Set<string>()
  for (const m of ws['!merges'] ?? []) {
    if (m.s.r >= rows || m.s.c >= cols) continue
    const r = Math.min(m.e.r, rows - 1) - m.s.r + 1
    const c = Math.min(m.e.c, cols - 1) - m.s.c + 1
    span.set(`${m.s.r}:${m.s.c}`, { r, c })
    for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) if (i || j) covered.add(`${m.s.r + i}:${m.s.c + j}`)
  }

  const tbl = el('table')
  const head = tbl.createTHead().insertRow()
  head.append(el('th'))
  for (let c = 0; c < cols; c++) head.append(el('th', colName(c)))
  const body = tbl.createTBody()
  for (let r = 0; r < rows; r++) {
    const tr = body.insertRow()
    tr.append(el('th', String(r + 1)))
    for (let c = 0; c < cols; c++) {
      if (covered.has(`${r}:${c}`)) continue
      const cell = data[r]?.[c]
      const td = el('td', cell ? (cell.w ?? (cell.v === undefined ? '' : String(cell.v))) : '')
      if (cell?.t === 'n') td.className = 'num'
      const s = span.get(`${r}:${c}`)
      if (s) {
        td.rowSpan = s.r
        td.colSpan = s.c
      }
      tr.append(td)
    }
  }
  return { node: tbl, cut: full.rows > rows || full.cols > cols }
}

const render: Render = async (data, root) => {
  const wb = read(data, { type: 'array', dense: true, sheetRows: MAX_ROWS, cellFormula: false, cellHTML: false, cellStyles: false })
  const view = el('div', undefined, 'sheet-view')
  const tabs = el('nav', undefined, 'sheet-tabs')
  let anyCut = false
  const show = (i: number) => {
    const { node, cut } = table(wb.Sheets[wb.SheetNames[i]])
    anyCut ||= cut
    view.replaceChildren(node)
    view.scrollTo(0, 0)
    ;[...tabs.children].forEach((b, j) => b.classList.toggle('on', i === j))
    return cut
  }
  wb.SheetNames.forEach((name, i) => {
    const b = el('button', name)
    b.addEventListener('click', () => show(i))
    tabs.append(b)
  })
  root.append(view, tabs)
  const cut = wb.SheetNames.length ? show(0) : false
  return { note: cut ? t('This sheet is large, so only the first {rows} rows and {cols} columns are shown.', { rows: MAX_ROWS, cols: MAX_COLS }) : undefined }
}
export default render
