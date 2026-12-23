// DB 화면(기본 제공 플러그인 db). 앱 탭의 격리 프레임에서 돈다. 앱과는 postMessage로만 말한다.
// 연결·실행·검사는 앱 본체(src/main/db)가 한다: 이 화면은 db.* 명령을 부르고 결과를 그린다.
// - 왼쪽: 데이터 소스 탐색기(폴더 → 데이터 소스, 끌어서 옮긴다), 고른 데이터 소스 아래에 객체 트리(스키마 → 테이블·뷰·프로시저·함수·트리거). 위 칸은 폴더·데이터 소스 이름 거르기
// - 탭은 데이터 소스와 상관없이 함께 남는다. 탭마다 제 데이터 소스(t.source)가 있고 색 점과 이름으로 보이며, 실행은 늘 그 데이터 소스로 간다.
//   탭을 고르면 왼쪽도 그 데이터 소스로 바뀐다(cur()가 보이는 탭의 데이터 소스와 같게)
// - 찾기 탭(고정, 하나): 탭 안에서 데이터 소스를 골라 이름·본문·열 이름에서 글자를 찾는다(db.search)
// - 가운데: SQL 탭(탭마다 DB 세션 하나, 임시 테이블은 그 탭에 남는다)과 정의 탭(읽기만)
// - 앱의 AI 칸과: 고른 데이터 소스를 알리고(dbSource), AI가 쓴 SQL을 받아 편집기에 넣는다(dbInsert)
// DB에서 온 이름과 값은 모두 textContent로만 그린다.
/* global I18N, tr, DBEditor */
'use strict'

const $ = (id) => document.getElementById(id)
const el = (tag, cls, text) => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

// ---------------- 앱과 말하기 ----------------
let seq = 0
const waiting = new Map()
const post = (m) => parent.postMessage({ krillspacePlugin: 1, ...m }, '*')
const call = (command, args) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    waiting.set(id, { resolve, reject })
    post({ type: 'call', id, command, args: args || {} })
  })
const errText = (e) => {
  const base = (e && e.message) || tr('Something went wrong.')
  return `${base}${e && e.detail ? `\n${e.detail}` : ''}${e && e.code ? ` (${e.code})` : ''}`
}

// ---------------- 아이콘 ----------------
const PATHS = {
  plus: ['M12 5v14', 'M5 12h14'],
  edit: ['M4 20h4L19 9l-4-4L4 16z', 'M13.5 6.5l4 4'],
  procs: ['M5 12l4 4 10-10', 'M5 19h14'],
  refresh: ['M20 11a8 8 0 1 0-2.3 5.7', 'M20 5v6h-6'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  splitRight: ['M3 4h18v16H3z', 'M12 4v16'],
  splitDown: ['M3 4h18v16H3z', 'M3 12h18'],
  join: ['M3 4h18v16H3z', 'M8 12h8'],
  tabList: ['M6 9l6 6 6-6'],
  play: ['M7 5l12 7-12 7z'],
  stop: ['M6 6h12v12H6z'],
  reset: ['M3 12a9 9 0 1 0 3-6.7', 'M3 4v5h5'],
  copy: ['M8 8h11v11H8z', 'M5 16V5h11'],
  doc: ['M6 3h9l4 4v14H6z', 'M14 3v5h5', 'M9 13h7', 'M9 17h5'],
  schema: ['M3 6h6l2 2h10v11H3z'],
  table: ['M3 5h18v14H3z', 'M3 10h18', 'M9 5v14'],
  view: ['M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z', 'M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z'],
  procedure: ['M7 4h10v16H7z', 'M10 8h4', 'M10 12h4', 'M10 16h2'],
  function: ['M15 4h-1.5a2.5 2.5 0 0 0-2.5 2.5v11a2.5 2.5 0 0 1-2.5 2.5H7', 'M7.5 11h8'],
  trigger: ['M13 3L5 14h6l-1 7 8-11h-6z'],
  check: ['M5 12l5 5 9-10'],
  insert: ['M4 12h12', 'M12 8l4 4-4 4', 'M20 5v14'],
  select: ['M5 5l7 7-7 7', 'M13 19h6'],
  folder: ['M3 6h6l2 2h10v11H3z'],
  newFolder: ['M3 6h6l2 2h10v11H3z', 'M12 11v5', 'M9.5 13.5h5'],
  search: ['M10.5 4a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13z', 'M20 20l-4.8-4.8'],
  database: ['M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z', 'M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6', 'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3'],
  trash: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13'],
  playAll: ['M4 5l8 7-8 7z', 'M12 5l8 7-8 7z'],
  addColumn: ['M3 5h11v14H3z', 'M8.5 5v14', 'M19 9v6', 'M16 12h6'],
  pin: ['M9 4h6l-1 6 4 3H6l4-3z', 'M12 13v8'],
  count: ['M5 9h14', 'M5 15h14', 'M10 4l-2 16', 'M16 4l-2 16'],
  bookmark: ['M6 3h12v18l-6-4.5L6 21z'],
}
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', 'i')
  for (const d of PATHS[name] || []) {
    const p = document.createElementNS(ns, 'path')
    p.setAttribute('d', d)
    svg.appendChild(p)
  }
  return svg
}
function iconButton(name, title, onClick, testid) {
  const b = el('button', 'icon')
  b.type = 'button'
  b.title = tr(title)
  b.setAttribute('aria-label', tr(title))
  if (testid) b.dataset.testid = testid
  b.appendChild(icon(name))
  b.addEventListener('click', (e) => {
    e.stopPropagation()
    onClick(e)
  })
  return b
}
// ---------------- 툴팁 ----------------
// 이 화면은 격리된 프레임에서 돌아 OS 툴팁(title)이 뜨지 않는다. title을 data-tip으로 옮기고(둘 다 뜨지 않게) 앱 본체와 같은 모양으로 직접 띄운다
const tipBox = el('div', 'tip')
tipBox.hidden = true
tipBox.setAttribute('role', 'tooltip')
tipBox.dataset.testid = 'db-tip'
let tipFor = null
let tipTimer = 0
let tipLife = 0
// 프레임 밖으로 나간 자리. 화면이 바뀌면 브라우저가 마지막 자리로 가짜 움직임을 보내 툴팁이 다시 뜨는 것을 막는다
let tipLeft = null
let tipAt = null
function tipOf(node) {
  const t = node.getAttribute('title')
  if (t) {
    node.dataset.tip = t
    node.removeAttribute('title')
    if (!node.hasAttribute('aria-label') && !node.textContent.trim()) node.setAttribute('aria-label', t)
  }
  return node.dataset.tip || ''
}
function hideTip() {
  clearTimeout(tipTimer)
  clearTimeout(tipLife)
  tipFor = null
  tipBox.hidden = true
}
function showTip(node) {
  const text = tipOf(node)
  if (!text || !node.isConnected) return
  if (!tipBox.isConnected) document.body.appendChild(tipBox)
  tipBox.textContent = text
  tipBox.hidden = false
  const r = node.getBoundingClientRect()
  const b = tipBox.getBoundingClientRect()
  const below = r.bottom + 6 + b.height <= window.innerHeight
  tipBox.style.left = `${Math.max(4, Math.min(r.left + r.width / 2 - b.width / 2, window.innerWidth - b.width - 4))}px`
  tipBox.style.top = `${below ? r.bottom + 6 : Math.max(4, r.top - 6 - b.height)}px`
  // 나간 것을 알리지 못하는 때가 있어도 남아 있지 않게
  tipLife = setTimeout(hideTip, 6000)
}
document.addEventListener('mousemove', (e) => {
  if (tipLeft && tipLeft.x === e.clientX && tipLeft.y === e.clientY) return
  tipLeft = null
  tipAt = { x: e.clientX, y: e.clientY }
})
document.addEventListener('mouseover', (e) => {
  if (tipLeft && tipLeft.x === e.clientX && tipLeft.y === e.clientY) return
  tipLeft = null
  const node = e.target instanceof Element ? e.target.closest('[title], [data-tip]') : null
  if (node === tipFor) return
  hideTip()
  if (!node || !tipOf(node)) return
  tipFor = node
  tipTimer = setTimeout(() => tipFor === node && showTip(node), 400)
})
// 프레임 밖으로 나가면(빠르게 나가면 mouseleave가 오지 않을 때가 있다) relatedTarget이 없는 mouseout이 온다
document.addEventListener('mouseout', (e) => {
  if (e.relatedTarget) return
  // 나가기 바로 전 안쪽 자리(가짜 움직임은 그 자리로 온다)
  tipLeft = tipAt
  hideTip()
})
document.documentElement.addEventListener('mouseleave', hideTip)
document.addEventListener('visibilitychange', hideTip)
for (const ev of ['mousedown', 'keydown', 'wheel']) document.addEventListener(ev, hideTip, true)
window.addEventListener('blur', hideTip)
document.addEventListener('scroll', hideTip, true)

function setIcon(btn, name) {
  btn.textContent = ''
  btn.appendChild(icon(name))
}

let toastTimer = 0
function toast(text) {
  const t = $('toast')
  t.textContent = text
  t.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (t.hidden = true), 2600)
}

/** 글을 클립보드에(격리 프레임이라 execCommand로) */
function copyText(text) {
  const ta = el('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  ta.remove()
  toast(ok ? tr('Copied.') : tr("Couldn't copy."))
}

// ---------------- 상태 ----------------
const TYPES = ['table', 'view', 'procedure', 'function', 'trigger']
const TYPE_LABEL = { table: 'Tables', view: 'Views', procedure: 'Procedures', function: 'Functions', trigger: 'Triggers', schema: 'Schema' }
const state = {
  sources: [],
  source: '',
  /** 데이터 소스 폴더(경로), 펼친 폴더, 새 폴더를 만드는 중인 곳(null이면 아님), 고른 데이터 소스의 객체 나무를 펼쳤는가 */
  folders: [],
  open: new Set(),
  creating: null,
  objectsOpen: true,
  /** 폴더 줄의 +로 더할 때 넣을 폴더 */
  addTo: '',
  /** 객체 트리에서 펼친 스키마·묶음. null이면 처음 모양 */
  treeOpen: null,
  /** 이번에 쿼리 탭을 열었던 데이터 소스(닫아서 없어져도 기억을 비우도록) */
  touched: new Set(),
  /** 탭을 고른 차례(데이터 소스를 고르면 그 소스에서 마지막에 본 탭으로) */
  useSeq: 0,
  objects: [],
  /** 자동 완성에 쓰는 이름: { 'schema.table': [열…] } */
  completion: {},
  tabs: [],
  /** 고른 데이터 소스에 저장한 쿼리(db.savedQueries) */
  queries: [],
  queriesOpen: true,
  active: '',
  tabSeq: 0,
  /** 탭 묶음의 배치(layout.js), 지금 쓰는 묶음, 끌고 있는 탭 */
  layout: null,
  focus: '',
  dragTab: '',
}
const cur = () => state.sources.find((s) => s.id === state.source)
/** InfluxDB(1.x InfluxQL, 2.x Flux): 테이블 = measurement, 스키마 = 데이터베이스(버킷). 만들기·바꾸기·프로시저 메뉴는 없다 */
const isInflux = (s) => !!s && (s.kind === 'influx1' || s.kind === 'influx2')
/** InfluxQL 이름과 Flux 문자열은 "..."에 \로 벗긴다 */
const dq = (name) => '"' + name.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
const q = (name) => {
  const s = cur()
  if (!s) return name
  if (isInflux(s)) return dq(name)
  if (s.kind === 'mysql') return '`' + name.replace(/`/g, '``') + '`'
  if (s.kind === 'mssql') return '[' + name.replace(/]/g, ']]') + ']'
  return /^[a-z_][a-z0-9_$]*$/.test(name) ? name : '"' + name.replace(/"/g, '""') + '"'
}
const full = (o) => {
  const s = cur()
  // InfluxQL: "데이터베이스".."measurement"(기본 보존 정책), Flux: measurement 이름 글
  if (s && s.kind === 'influx1') return `${q(o.schema)}..${q(o.name)}`
  if (s && s.kind === 'influx2') return q(o.name)
  return `${q(o.schema)}.${q(o.name)}`
}

// 기억: 마지막 데이터 소스와 탭의 글(이 플러그인의 저장 칸)
// 탭은 데이터 소스와 상관없이 남으므로, 이번에 탭을 열었던 데이터 소스(state.touched)마다 그 쿼리 탭들을 기억한다
async function remember() {
  try {
    const sql = state.tabs.filter((t) => t.kind === 'sql')
    const open = [...new Set(sql.map((t) => t.source))]
    await call('krillspace.storage.set', { key: 'last', value: { source: state.source, open: open.slice(0, 30) } })
    for (const id of new Set([...state.touched, ...open])) {
      const drafts = sql.filter((t) => t.source === id).map((t) => ({ title: t.title, sql: t.editor.text().slice(0, 50000), ...(t.pinned ? { pinned: true } : {}), ...(t.saved ? { saved: t.saved } : {}) }))
      await call('krillspace.storage.set', { key: `drafts:${id}`, value: drafts.slice(0, 30) })
    }
    // 탭 묶음의 배치: 탭은 "데이터 소스#그 소스의 쿼리 탭 차례"로 가리킨다(되살릴 때 같은 차례로 다시 열린다)
    const keys = layoutKeys()
    const byId = new Map([...keys].map(([k, id]) => [id, k]))
    await call('krillspace.storage.set', { key: 'layout', value: DBLayout.save(lay(), (id) => byId.get(id)) })
  } catch {
    // 기억하지 못해도 화면은 돈다
  }
}
let rememberTimer = 0
const rememberSoon = () => {
  clearTimeout(rememberTimer)
  rememberTimer = setTimeout(() => void remember(), 800)
}
async function recall(key) {
  try {
    return await call('krillspace.storage.get', { key })
  } catch {
    return undefined
  }
}

// ---------------- 데이터 소스 ----------------
async function loadSources(pick) {
  const [sources, folders] = await Promise.all([call('db.sources', {}), call('db.folders', {})])
  state.sources = sources
  state.folders = folders
  for (const t of state.tabs) (t.fillSources && t.fillSources(), paintSource(t))
  $('empty').hidden = state.sources.length > 0
  if (!state.sources.length) {
    state.source = ''
    renderExplorer()
    return
  }
  const want = pick && state.sources.some((s) => s.id === pick) ? pick : state.sources.some((s) => s.id === state.source) ? state.source : state.sources[0].id
  // 고른 데이터 소스가 든 폴더는 펼친다
  const w = state.sources.find((s) => s.id === want)
  if (w && w.folder) for (const p of parentsOf(w.folder)) state.open.add(p)
  renderExplorer()
  if (want !== state.source) await selectSource(want)
}

// ---------------- 데이터 소스 탐색기(폴더 → 데이터 소스) ----------------
const DRAG_SOURCE = 'application/x-db-source'
const DRAG_FOLDER = 'application/x-db-folder'
const parentOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const leafOf = (p) => p.slice(p.lastIndexOf('/') + 1)
function parentsOf(p) {
  const parts = p.split('/')
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
}
function saveOpen() {
  void call('krillspace.storage.set', { key: 'openFolders', value: [...state.open].slice(0, 200) }).catch(() => {})
}

// ---------------- 이름 거르기(위 칸) ----------------
const filterText = () => $('filter').value.trim().toLowerCase()
const hasText = (t, f) => !!t && t.toLowerCase().includes(f)
/** 거르는 중이면 보일 폴더·데이터 소스: 이름(데이터베이스 이름)이 맞거나 맞는 폴더 안에 있을 때. 맞는 것의 윗 폴더도. 객체(테이블 등)는 거르지 않는다(찾기 탭에서) */
function visibleSet(f) {
  if (!f) return null
  const folders = new Set()
  const sources = new Set()
  const folderHit = (p) => parentsOf(p).some((x) => hasText(leafOf(x), f))
  for (const p of state.folders) if (folderHit(p)) for (const x of parentsOf(p)) folders.add(x)
  for (const s of state.sources) {
    if (hasText(s.name, f) || hasText(s.database, f) || (s.folder && folderHit(s.folder))) {
      sources.add(s.id)
      if (s.folder) for (const x of parentsOf(s.folder)) folders.add(x)
    }
  }
  return { folders, sources }
}

function renderExplorer() {
  const box = $('explorer')
  const keep = $('objects')
  // 다시 그려도 보던 자리는 그대로(폴더를 펼치거나 접었다고 맨 위나 맨 아래로 뛰지 않게)
  const top = box.scrollTop
  box.textContent = ''
  const f = filterText()
  const show = visibleSet(f)
  const walk = (folder, depth) => {
    // 새 폴더 이름 칸은 그 폴더 바로 아래 맨 앞에
    if (state.creating === folder) box.appendChild(newFolderRow(folder, depth))
    const subs = state.folders.filter((p) => parentOf(p) === folder && (!show || show.folders.has(p))).sort((a, b) => leafOf(a).localeCompare(leafOf(b)))
    for (const p of subs) {
      box.appendChild(folderRow(p, depth, !!show))
      if (show || state.open.has(p) || state.creating === p) walk(p, depth + 1)
    }
    for (const s of state.sources.filter((x) => (x.folder || '') === folder && (!show || show.sources.has(x.id))).sort((a, b) => a.name.localeCompare(b.name))) {
      const row = sourceRow(s, depth, f)
      if (s.id === state.source && state.objectsOpen) {
        // 고른 데이터 소스 줄과 그 객체 트리를 한 묶음에: 트리를 내려 봐도 그 줄이 위에 붙어 있다
        const group = el('div', 'src-group')
        group.appendChild(row)
        keep.style.marginLeft = `${depth * 12}px`
        group.appendChild(keep)
        box.appendChild(group)
      } else box.appendChild(row)
    }
  }
  walk('', 0)
  if (show && !show.folders.size && !show.sources.size) box.appendChild(el('div', 'explorer-empty', tr('No names match.')))
  else if (!state.sources.length && !state.folders.length && state.creating === null) box.appendChild(el('div', 'explorer-empty', tr('No data sources yet.')))
  box.scrollTop = top
  const naming = box.querySelector('input.rename')
  if (naming) naming.scrollIntoView({ block: 'nearest' })
  // 객체 나무가 들어갈 자리가 없으면(고른 것을 접었으면) 숨겨 둔다
  if (!keep.isConnected) {
    keep.style.marginLeft = ''
    $('explorer').after(keep)
    keep.hidden = true
  } else keep.hidden = false
}

function countIn(p) {
  return state.sources.filter((s) => s.folder && (s.folder === p || s.folder.startsWith(p + '/'))).length
}

function folderRow(p, depth, filtering) {
  const row = el('div', 'src-row folder')
  row.dataset.testid = 'db-folder'
  row.dataset.path = p
  row.style.paddingLeft = `${6 + depth * 12}px`
  row.draggable = true
  const open = filtering || state.open.has(p)
  const empty = !state.folders.some((x) => parentOf(x) === p) && !state.sources.some((s) => (s.folder || '') === p)
  if (!empty) row.setAttribute('aria-expanded', String(open))
  row.appendChild(el('span', `caret${empty ? ' none' : open ? ' open' : ''}`))
  row.appendChild(icon('folder'))
  const nm = el('span', 'nm')
  nm.appendChild(marked(leafOf(p), filterText()))
  row.appendChild(nm)
  const n = countIn(p)
  if (n) row.appendChild(el('span', 'count', String(n)))
  const acts = el('span', 'acts')
  const stop = (fn) => (e) => (e && e.stopPropagation && e.stopPropagation(), fn())
  acts.appendChild(iconButton('plus', 'Add a data source here', stop(() => ((state.addTo = p), openSource(null))), 'db-folder-add'))
  acts.appendChild(iconButton('newFolder', 'New folder inside', stop(() => startNewFolder(p)), 'db-folder-new'))
  acts.appendChild(iconButton('edit', 'Rename', stop(() => startRename(row, nm, p)), 'db-folder-rename'))
  let armed = 0
  const del = iconButton(
    'trash',
    'Delete the folder (its data sources move up)',
    async () => {
      if (!armed) {
        del.classList.add('on')
        del.title = tr('Click again to delete')
        armed = setTimeout(() => {
          armed = 0
          del.classList.remove('on')
          del.title = tr('Delete the folder (its data sources move up)')
        }, 3000)
        return
      }
      clearTimeout(armed)
      await folderOp({ kind: 'remove', path: p })
    },
    'db-folder-delete',
  )
  acts.appendChild(del)
  row.appendChild(acts)
  row.addEventListener('click', () => {
    if (filtering) return
    if (state.open.has(p)) state.open.delete(p)
    else state.open.add(p)
    saveOpen()
    renderExplorer()
  })
  row.addEventListener('contextmenu', (e) =>
    openMenu(e, [
      { id: 'folder-add', label: 'Add a data source here', icon: 'plus', run: () => ((state.addTo = p), openSource(null)) },
      { id: 'folder-new', label: 'New folder inside', icon: 'newFolder', run: () => startNewFolder(p) },
      { id: 'folder-rename', label: 'Rename', icon: 'edit', run: () => startRename(row, nm, p) },
    ]),
  )
  row.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData(DRAG_FOLDER, p)
    e.dataTransfer.effectAllowed = 'move'
  })
  dropTarget(row, p)
  return row
}

function sourceRow(s, depth, f) {
  const row = el('div', `src-row source${s.id === state.source ? ' on' : ''}`)
  row.dataset.testid = 'db-source'
  row.dataset.id = s.id
  row.style.paddingLeft = `${6 + depth * 12}px`
  row.draggable = true
  row.title = `${s.name} · ${s.kind} · ${s.host}${s.database ? ` / ${s.database}` : ''}`
  // 모든 데이터 소스는 펼칠 수 있다: 고르지 않은 것도 ▸로 보인다
  const open = s.id === state.source && state.objectsOpen
  row.setAttribute('aria-expanded', String(open))
  row.appendChild(el('span', `caret${open ? ' open' : ''}`))
  row.appendChild(icon('database'))
  row.appendChild(el('span', 'nm')).appendChild(marked(s.name, f || ''))
  row.appendChild(el('span', 'sub')).appendChild(marked(s.database || '', f || ''))
  const acts = el('span', 'acts')
  acts.appendChild(iconButton('edit', 'Data source settings', () => openSource(s), 'db-edit'))
  if (!isInflux(s)) acts.appendChild(iconButton('procs', 'Procedures and functions the AI may run', () => void picked(s.id).then(openProcs), 'db-procs'))
  acts.appendChild(iconButton('refresh', 'Refresh the object list', () => void (s.id === state.source ? loadObjects(true) : selectSource(s.id)), 'db-refresh'))
  row.appendChild(acts)
  row.addEventListener('click', () => {
    if (s.id === state.source) {
      state.objectsOpen = !state.objectsOpen
      renderExplorer()
      return
    }
    state.objectsOpen = true
    void selectSource(s.id)
  })
  row.addEventListener('dblclick', () => openSource(s))
  row.addEventListener('contextmenu', (e) =>
    openMenu(e, [
      { id: 'src-query', label: 'New query tab', icon: 'plus', run: () => void picked(s.id).then(() => newSqlTab('')) },
      { id: 'src-find', label: 'Find text in this data source…', icon: 'search', run: () => openFind(undefined, s.id) },
      !isInflux(s) && { id: 'src-table', label: 'New table…', icon: 'table', run: () => void picked(s.id).then(() => templateTab('newTable', { schema: state.defaultSchema || s.database || 'dbo' })) },
      '-',
      !isInflux(s) && { id: 'src-procs', label: 'Procedures and functions the AI may run…', icon: 'procs', run: () => void picked(s.id).then(openProcs) },
      { id: 'src-refresh', label: 'Refresh the object list', icon: 'refresh', run: () => void (s.id === state.source ? loadObjects(true) : selectSource(s.id)) },
      { id: 'src-settings', label: 'Data source settings', icon: 'edit', run: () => openSource(s) },
    ]),
  )
  row.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData(DRAG_SOURCE, s.id)
    e.dataTransfer.effectAllowed = 'move'
  })
  // 데이터 소스 위에 놓으면 그 데이터 소스가 든 폴더로
  dropTarget(row, s.folder || '')
  return row
}

/** 그 데이터 소스를 고른다(이미 골랐으면 그대로) */
const picked = (id) => (id === state.source ? Promise.resolve() : selectSource(id))

/** 끌어 놓을 곳: 데이터 소스는 그 폴더로, 폴더는 그 폴더 안으로 */
function dropTarget(node, folder) {
  const ok = (e) => e.dataTransfer.types.includes(DRAG_SOURCE) || e.dataTransfer.types.includes(DRAG_FOLDER)
  node.addEventListener('dragover', (e) => {
    if (!ok(e)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    node.classList.add(node === $('explorer') ? 'drop-root' : 'drop')
  })
  node.addEventListener('dragleave', () => node.classList.remove('drop', 'drop-root'))
  node.addEventListener('drop', (e) => {
    node.classList.remove('drop', 'drop-root')
    if (!ok(e)) return
    e.preventDefault()
    e.stopPropagation()
    const id = e.dataTransfer.getData(DRAG_SOURCE)
    const from = e.dataTransfer.getData(DRAG_FOLDER)
    if (id) void moveSource(id, folder)
    else if (from) {
      const to = folder ? `${folder}/${leafOf(from)}` : leafOf(from)
      // 자기 안이나 같은 자리로는 옮기지 않는다
      if (to === from || folder === from || folder.startsWith(from + '/')) return
      void folderOp({ kind: 'rename', from, to })
    }
  })
}

async function moveSource(id, folder) {
  try {
    await call('db.moveSource', { source: id, folder })
    if (folder) for (const p of parentsOf(folder)) state.open.add(p)
    saveOpen()
    await loadSources(state.source)
    renderExplorer()
  } catch (e) {
    toast(errText(e))
  }
}

async function folderOp(op) {
  try {
    state.folders = await call('db.folder', op)
    if (op.kind === 'add') for (const p of parentsOf(op.path)) state.open.add(p)
    if (op.kind === 'rename') {
      state.open = new Set([...state.open].map((p) => (p === op.from || p.startsWith(op.from + '/') ? op.to + p.slice(op.from.length) : p)))
      for (const p of parentsOf(op.to)) state.open.add(p)
    }
    saveOpen()
    await loadSources(state.source)
    renderExplorer()
  } catch (e) {
    toast(errText(e))
  }
}

/** 새 폴더 이름 넣는 줄(parent 안 맨 앞에) */
function startNewFolder(parent) {
  state.creating = parent || ''
  if (parent) state.open.add(parent)
  // 거르는 중이면 그 폴더가 안 보일 수 있으니 거르기를 푼다
  if (filterText()) $('filter').value = ''
  renderExplorer()
}
function newFolderRow(parent, depth) {
  const row = el('div', 'src-row folder creating')
  row.dataset.testid = 'db-folder-creating'
  row.style.paddingLeft = `${6 + depth * 12}px`
  row.appendChild(el('span', 'caret none'))
  row.appendChild(icon('folder'))
  const input = el('input', 'rename')
  input.dataset.testid = 'db-folder-name'
  input.placeholder = tr('Folder name')
  input.maxLength = 60
  row.appendChild(input)
  let done = false
  const finish = async (save) => {
    if (done) return
    done = true
    const name = input.value.replace(/\//g, ' ').trim()
    state.creating = null
    if (save && name) await folderOp({ kind: 'add', path: parent ? `${parent}/${name}` : name })
    else renderExplorer()
  }
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    if (e.key === 'Enter') (e.preventDefault(), void finish(true))
    if (e.key === 'Escape') (e.preventDefault(), void finish(false))
  })
  input.addEventListener('blur', () => void finish(true))
  input.addEventListener('click', (e) => e.stopPropagation())
  setTimeout(() => (input.focus({ preventScroll: true }), input.scrollIntoView({ block: 'nearest' })), 0)
  return row
}

function startRename(row, nm, p) {
  const input = el('input', 'rename')
  input.dataset.testid = 'db-folder-name'
  input.value = leafOf(p)
  input.maxLength = 60
  nm.replaceWith(input)
  row.draggable = false
  let done = false
  const finish = async (save) => {
    if (done) return
    done = true
    const name = input.value.replace(/\//g, ' ').trim()
    const parent = parentOf(p)
    const to = parent ? `${parent}/${name}` : name
    if (save && name && to !== p) await folderOp({ kind: 'rename', from: p, to })
    else renderExplorer()
  }
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    if (e.key === 'Enter') (e.preventDefault(), void finish(true))
    if (e.key === 'Escape') (e.preventDefault(), void finish(false))
  })
  input.addEventListener('blur', () => void finish(true))
  input.addEventListener('click', (e) => e.stopPropagation())
  input.focus()
  input.select()
}

/** 데이터 소스를 고른다. 다른 소스의 탭은 그대로 남는다.
 *  opts.fromTab: 탭을 골라서 온 것(탭은 건드리지 않는다). 아니면 그 소스에서 마지막에 본 탭으로 가고, 탭이 없으면 기억한 글이나 빈 탭 하나 */
async function selectSource(id, opts = {}) {
  if (!state.sources.some((s) => s.id === id)) return
  const changed = state.source !== id
  state.source = id
  state.objectsOpen = true
  // 접힌 폴더 안이면 펼쳐서 그 줄이 보이게(탭을 골라 왔을 때도 왼쪽에서 어느 데이터 소스인지 보인다)
  const w = cur()
  if (w && w.folder) for (const p of parentsOf(w.folder)) state.open.add(p)
  renderExplorer()
  if (changed) {
    const row = $('explorer').querySelector('.src-row.source.on')
    if (row) row.scrollIntoView({ block: 'nearest' })
  }
  if (changed) post({ type: 'dbSource', source: id, name: cur() ? cur().name : '' })
  if (!opts.fromTab) {
    const own = state.tabs.filter((t) => t.source === id && t.kind !== 'find')
    if (!own.length) await restoreTabs(id, true)
    else if (!own.some((t) => t.id === state.active)) activate(own.reduce((a, b) => ((b.used || 0) > (a.used || 0) ? b : a)).id)
  }
  if (changed) {
    rememberSoon()
    await loadObjects(false)
  }
}

/** 그 데이터 소스의 기억한 쿼리 탭을 연다. orEmpty면 기억한 것이 없을 때 빈 탭 하나. quiet면 고르지 않는다 */
async function restoreTabs(id, orEmpty, quiet) {
  const drafts = await recall(`drafts:${id}`)
  if (Array.isArray(drafts) && drafts.length) {
    let first
    for (const d of drafts) {
      const t = newSqlTab(d.sql || '', d.title, id, quiet)
      if (t && d.pinned) setPinned(t, true)
      if (t && typeof d.saved === 'string') t.saved = d.saved
      first = first || t
    }
    return first
  }
  return orEmpty ? newSqlTab('', undefined, id) : undefined
}

/** 스키마 이름 없이 쓰는 스키마: 흔한 기본(dbo, public)이 있으면 그것, 없으면 객체가 가장 많은 스키마 */
function mainSchema(objects) {
  const count = new Map()
  for (const o of objects) if (o.type !== 'schema' && o.schema) count.set(o.schema, (count.get(o.schema) || 0) + 1)
  for (const d of ['dbo', 'public']) if (count.has(d)) return d
  let best = ''
  for (const [k, n] of count) if (!best || n > count.get(best)) best = k
  return best || undefined
}

async function loadObjects(refresh) {
  const id = state.source
  if (!id) return
  sideStatus(tr('Loading…'))
  // 다른 데이터 소스로 바꿀 때만 비운다(같은 것을 다시 읽으면 펼친 곳을 그대로 둔다)
  if ($('tree').dataset.source !== id) ($('tree').textContent = '', (state.treeOpen = null))
  $('tree').dataset.source = id
  void loadQueries()
  try {
    const r = await call('db.objects', { source: id, refresh: !!refresh })
    if (state.source !== id) return
    state.objects = r.objects
    state.completion = {}
    // 표·뷰·프로시저·함수 이름을 자동 완성에 넣는다(열은 그 표를 펼쳤을 때 더해진다)
    for (const o of r.objects) if (['table', 'view', 'procedure', 'function'].includes(o.type)) state.completion[`${o.schema}.${o.name}`] = []
    state.defaultSchema = mainSchema(r.objects)
    for (const t of state.tabs) if (t.kind === 'sql' && t.source === id) t.editor.setSchema(state.completion, state.defaultSchema)
    renderTree()
    const n = r.objects.filter((o) => o.type !== 'schema').length
    sideStatus(tr('{n} objects', { n }))
  } catch (e) {
    if (state.source !== id) return
    sideStatus('')
    const box = el('div', 'error', errText(e))
    $('tree').appendChild(box)
  }
}

function sideStatus(text) {
  $('side-status').textContent = text
}

// ---------------- 객체 트리 ----------------
/** 처음 펼친 모양: 기본 스키마(dbo, public, 그 DB)만 펼치고, 그 안의 테이블 묶음은 짧을 때만(긴 목록이 다른 데이터 소스를 밀어내지 않게) */
const FIRST_OPEN_TABLES = 30
function renderTree() {
  const tree = $('tree')
  // 위 칸은 폴더·데이터 소스 이름만 거른다(객체 글자 찾기는 찾기 탭)
  const f = ''
  tree.textContent = ''
  const schemas = new Map()
  for (const o of state.objects) {
    if (!schemas.has(o.schema)) schemas.set(o.schema, [])
    if (o.type !== 'schema') schemas.get(o.schema).push(o)
  }
  const s = cur()
  const home = s ? (s.kind === 'mssql' ? 'dbo' : s.kind === 'postgres' ? 'public' : s.database) : ''
  const one = schemas.size === 1
  if (!state.treeOpen) {
    state.treeOpen = { schemas: new Set(), types: new Set() }
    for (const [schema, list] of schemas)
      if (one || schema === home) {
        state.treeOpen.schemas.add(schema)
        if (list.filter((o) => o.type === 'table').length <= FIRST_OPEN_TABLES) state.treeOpen.types.add(`${schema}\0table`)
      }
  }
  const open = state.treeOpen
  let shown = 0
  for (const [schema, all] of schemas) {
    // 거르는 중: 스키마 이름이 맞으면 다 보이고, 아니면 이름이 맞는 객체만. 맞는 곳은 펼친다(펼친 기억은 바꾸지 않는다)
    const list = f && !hasText(schema, f) ? all.filter((o) => hasText(o.name, f)) : all
    if (f && !list.length) continue
    shown++
    const d = el('details')
    d.dataset.schema = schema
    const sum = el('summary')
    sum.appendChild(icon('schema'))
    sum.appendChild(el('span', 'nm')).appendChild(marked(schema, f))
    sum.appendChild(el('span', 'count', String(list.length)))
    sum.addEventListener('contextmenu', (e) => schemaMenu(e, schema))
    d.appendChild(sum)
    let filled = false
    const fill = () => {
      if (filled) return
      filled = true
      for (const type of TYPES) {
        const items = list.filter((o) => o.type === type)
        if (!items.length) continue
        const g = el('details')
        g.dataset.type = type
        const gs = el('summary')
        gs.appendChild(el('span', '', tr(TYPE_LABEL[type])))
        gs.appendChild(el('span', 'count', String(items.length)))
        gs.addEventListener('contextmenu', (e) => schemaMenu(e, schema, type))
        g.appendChild(gs)
        let gFilled = false
        const gFill = () => {
          if (gFilled) return
          gFilled = true
          for (const o of items) g.appendChild(itemRow(o, f))
        }
        const key = `${schema}\0${type}`
        g.addEventListener('toggle', () => {
          if (g.open) gFill()
          if (!f) g.open ? open.types.add(key) : open.types.delete(key)
        })
        if (f || open.types.has(key)) (g.open = true), gFill()
        d.appendChild(g)
      }
    }
    d.addEventListener('toggle', () => {
      if (d.open) fill()
      if (!f) d.open ? open.schemas.add(schema) : open.schemas.delete(schema)
    })
    if (f || open.schemas.has(schema)) {
      d.open = true
      fill()
    }
    tree.appendChild(d)
  }
  if (!shown) tree.appendChild(el('div', 'msg', f ? tr('No names match.') : tr('No objects.')))
}

// ---------------- 저장한 쿼리 ----------------
// 데이터 소스마다 이름·설명을 붙여 저장한 SQL. 왼쪽 트리 맨 위에 두고, 누르면 쿼리 탭으로 연다. AI(db_savedQueries)와 폰도 쓴다
async function loadQueries() {
  const id = state.source
  if (!id) return
  if ($('queries').dataset.source !== id) ((state.queries = []), renderQueries())
  $('queries').dataset.source = id
  try {
    const list = await call('db.savedQueries', { source: id })
    if (state.source !== id) return
    state.queries = list
  } catch {
    if (state.source !== id) return
    state.queries = []
  }
  renderQueries()
}

function renderQueries() {
  const box = $('queries')
  box.textContent = ''
  if (!state.source) return
  const list = state.queries
  const d = el('details')
  d.dataset.testid = 'db-queries-group'
  const sum = el('summary')
  sum.appendChild(icon('bookmark'))
  sum.appendChild(el('span', 'nm', tr('Saved queries')))
  sum.appendChild(el('span', 'count', String(list.length)))
  d.appendChild(sum)
  for (const q of list) d.appendChild(queryRow(q))
  if (!list.length) d.appendChild(el('div', 'msg small', tr('Press Cmd/Ctrl+S in a query tab to save it here.')))
  d.open = state.queriesOpen
  d.addEventListener('toggle', () => (state.queriesOpen = d.open))
  box.appendChild(d)
}

function queryRow(q) {
  const row = el('div', 'item query')
  row.dataset.testid = 'db-query'
  row.dataset.name = q.name
  row.title = q.description ? `${q.name}\n${q.description}` : q.name
  row.appendChild(icon('bookmark'))
  row.appendChild(el('span', 'name', q.name))
  if (q.description) row.appendChild(el('span', 'args', q.description.split('\n')[0]))
  const acts = el('span', 'acts')
  acts.appendChild(iconButton('play', 'Open and run', () => openQuery(q, true), 'db-query-run'))
  acts.appendChild(iconButton('edit', 'Name and description', () => openSaveDlg(null, q), 'db-query-edit'))
  row.appendChild(acts)
  row.addEventListener('click', () => openQuery(q, false))
  row.addEventListener('contextmenu', (e) =>
    openMenu(e, [
      { id: 'query-open', label: 'Open', icon: 'insert', run: () => openQuery(q, false) },
      { id: 'query-run', label: 'Open and run', icon: 'play', run: () => openQuery(q, true) },
      { id: 'query-edit', label: 'Name and description…', icon: 'edit', run: () => openSaveDlg(null, q) },
      { id: 'query-copy', label: 'Copy the SQL', icon: 'copy', run: () => copyText(q.sql) },
      '-',
      { id: 'query-delete', label: 'Delete', icon: 'trash', danger: true, run: () => void removeQuery(q) },
    ]),
  )
  return row
}

/** 저장한 쿼리를 쿼리 탭으로(이미 열어 둔 탭이 있으면 그 탭). andRun이면 탭 전체를 실행 */
function openQuery(q, andRun) {
  const old = state.tabs.find((t) => t.kind === 'sql' && t.saved === q.id && t.source === q.source)
  const t = old || newSqlTab(q.sql, q.name, q.source)
  if (!t) return
  t.saved = q.id
  if (old) activate(old.id)
  rememberSoon()
  if (andRun) void run(t, 'all')
}

/** 저장 창. t: 그 쿼리 탭의 글을 저장(그 탭이 저장한 쿼리에서 왔으면 고쳐 쓰기와 새로 저장을 고른다). q만: 이름·설명만 고친다 */
function openSaveDlg(t, q) {
  const source = t ? t.source : q.source
  const s = srcOf(source)
  if (!s) return
  const sql = t ? t.editor.text() : q.sql
  if (!sql.trim()) return toast(tr('Write a query first.'))
  const old = q || (t && t.saved ? state.queries.find((x) => x.id === t.saved && x.source === source) : undefined)
  const dlg = $('save-dlg')
  const form = $('save-form')
  $('save-title').textContent = tr(t ? 'Save query' : 'Name and description')
  $('save-where').textContent = tr('Saves to {name}. The AI and your phone can use it too.', { name: s.name })
  // 이름 없는 탭(쿼리 1)의 이름은 넣지 않는다
  const plain = new RegExp(`^${tr('Query {n}', { n: '\\d+' })}$`)
  form.qname.value = old ? old.name : t && !plain.test(t.title) ? t.title : ''
  form.qdesc.value = old ? old.description : ''
  $('save-new').hidden = !(t && old)
  const save = async (asNew) => {
    const name = form.qname.value.trim()
    if (!name) return form.qname.focus()
    try {
      const r = await call('db.saveQuery', { source, ...(old && !asNew ? { id: old.id } : {}), name, description: form.qdesc.value.trim(), sql })
      dlg.close()
      if (t) {
        t.saved = r.id
        t.title = r.name
        t.label.textContent = r.name
        paintSource(t)
      } else
        for (const x of state.tabs) if (x.kind === 'sql' && x.saved === r.id && x.source === source && x.label) ((x.title = r.name), (x.label.textContent = r.name), paintSource(x))
      rememberSoon()
      toast(tr('Saved “{name}”.', { name: r.name }))
      if (source === state.source) await loadQueries()
    } catch (e) {
      toast(errText(e))
    }
  }
  $('save-ok').onclick = () => void save(false)
  $('save-new').onclick = () => void save(true)
  dlg.showModal()
  form.qname.focus()
  form.qname.select()
}
$('save-form').addEventListener('submit', (e) => e.preventDefault())
$('save-form').qname.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) (e.preventDefault(), $('save-ok').click())
})
$('save-cancel').addEventListener('click', () => $('save-dlg').close())

async function removeQuery(q) {
  if (!(await confirmAsk(tr('Delete “{name}”?', { name: q.name }), tr('The saved query is removed. Open query tabs stay as they are.'), tr('Delete')))) return
  try {
    await call('db.removeQuery', { source: q.source, id: q.id })
    for (const t of state.tabs) if (t.saved === q.id) delete t.saved
    rememberSoon()
    if (q.source === state.source) await loadQueries()
  } catch (e) {
    toast(errText(e))
  }
}

// ---------------- 오른쪽 클릭 메뉴 ----------------
let ctxMenu = null
function closeMenu() {
  if (ctxMenu) ctxMenu.remove()
  ctxMenu = null
}
/** items: { id, label, icon?, run, danger?, disabled? } 또는 '-'(가름줄). 거짓 값은 건너뛴다 */
function openMenu(e, items) {
  e.preventDefault()
  e.stopPropagation()
  closeMenu()
  const m = el('div', 'ctx')
  m.dataset.testid = 'db-ctx'
  m.setAttribute('role', 'menu')
  let last = '-'
  for (const it of items) {
    if (!it) continue
    if (it === '-') {
      if (last !== '-') m.appendChild(el('div', 'sep'))
      last = '-'
      continue
    }
    const b = el('button', it.danger ? 'danger' : '')
    b.type = 'button'
    b.setAttribute('role', 'menuitem')
    b.dataset.testid = `db-ctx-${it.id}`
    b.appendChild(it.icon ? icon(it.icon) : el('span', 'noicon'))
    b.appendChild(el('span', '', it.raw ? it.label : tr(it.label)))
    if (it.disabled) b.disabled = true
    b.addEventListener('click', (ev) => {
      ev.stopPropagation()
      closeMenu()
      it.run()
    })
    m.appendChild(b)
    last = it.id
  }
  if (m.lastChild && m.lastChild.className === 'sep') m.lastChild.remove()
  document.body.appendChild(m)
  const r = m.getBoundingClientRect()
  m.style.left = `${Math.max(4, Math.min(e.clientX, window.innerWidth - r.width - 4))}px`
  m.style.top = `${Math.max(4, Math.min(e.clientY, window.innerHeight - r.height - 4))}px`
  ctxMenu = m
  const first = m.querySelector('button:not(:disabled)')
  if (first) first.focus()
}
document.addEventListener('mousedown', (e) => ctxMenu && !ctxMenu.contains(e.target) && closeMenu())
document.addEventListener('keydown', (e) => {
  if (!ctxMenu) return
  if (e.key === 'Escape') return closeMenu()
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const bs = [...ctxMenu.querySelectorAll('button:not(:disabled)')]
    const i = bs.indexOf(document.activeElement)
    bs[(i + (e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length].focus()
  }
})
window.addEventListener('blur', closeMenu)
window.addEventListener('resize', closeMenu)

// ---------------- 만들기·고치기 글(새 쿼리 탭에 열어 사용자가 고쳐 실행한다) ----------------
const qn = (schema, name) => `${q(schema)}.${q(name)}`
/** 인자 목록 글을 괄호를 보며 쉼표로 나눈다 */
function splitArgs(args) {
  const out = []
  let depth = 0
  let buf = ''
  for (const ch of args || '') {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      out.push(buf.trim())
      buf = ''
    } else buf += ch
  }
  if (buf.trim()) out.push(buf.trim())
  return out
}
function templateSql(kind, o) {
  const s = cur()
  if (!s) return ''
  const k = s.kind
  const schema = o.schema
  const args = splitArgs(o.args)
  const nulls = args.map(() => 'NULL').join(', ')
  switch (kind) {
    case 'newTable':
      if (k === 'mssql') return `CREATE TABLE ${qn(schema, 'new_table')} (\n  [id] INT IDENTITY(1,1) NOT NULL PRIMARY KEY,\n  [name] NVARCHAR(100) NULL,\n  [created_at] DATETIME2 NOT NULL DEFAULT SYSDATETIME()\n);\n`
      if (k === 'postgres') return `CREATE TABLE ${qn(schema, 'new_table')} (\n  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,\n  name varchar(100),\n  created_at timestamptz NOT NULL DEFAULT now()\n);\n`
      return `CREATE TABLE ${qn(schema, 'new_table')} (\n  \`id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,\n  \`name\` VARCHAR(100) NULL,\n  \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP\n);\n`
    case 'newView':
      if (k === 'mssql') return `CREATE VIEW ${qn(schema, 'new_view')} AS\nSELECT 1 AS id;\n`
      return `CREATE OR REPLACE VIEW ${qn(schema, 'new_view')} AS\nSELECT 1 AS id;\n`
    case 'newProcedure':
      if (k === 'mssql') return `CREATE PROCEDURE ${qn(schema, 'new_procedure')}\n  @id INT\nAS\nBEGIN\n  SET NOCOUNT ON;\n  SELECT @id AS id;\nEND\n`
      if (k === 'postgres') return `CREATE OR REPLACE PROCEDURE ${qn(schema, 'new_procedure')}(p_id integer)\nLANGUAGE plpgsql\nAS $$\nBEGIN\n  RAISE NOTICE 'id %', p_id;\nEND;\n$$;\n`
      return `DELIMITER $$\nCREATE PROCEDURE ${qn(schema, 'new_procedure')}(IN p_id INT)\nBEGIN\n  SELECT p_id AS id;\nEND$$\nDELIMITER ;\n`
    case 'newFunction':
      if (k === 'mssql') return `CREATE FUNCTION ${qn(schema, 'new_function')} (@id INT)\nRETURNS INT\nAS\nBEGIN\n  RETURN @id;\nEND\n`
      if (k === 'postgres') return `CREATE OR REPLACE FUNCTION ${qn(schema, 'new_function')}(p_id integer)\nRETURNS integer\nLANGUAGE sql\nAS $$\n  SELECT p_id;\n$$;\n`
      return `DELIMITER $$\nCREATE FUNCTION ${qn(schema, 'new_function')}(p_id INT)\nRETURNS INT\nDETERMINISTIC\nBEGIN\n  RETURN p_id;\nEND$$\nDELIMITER ;\n`
    case 'addColumn':
      if (k === 'mssql') return `ALTER TABLE ${full(o)} ADD [new_column] NVARCHAR(100) NULL;\n`
      if (k === 'postgres') return `ALTER TABLE ${full(o)} ADD COLUMN new_column varchar(100);\n`
      return `ALTER TABLE ${full(o)} ADD COLUMN \`new_column\` VARCHAR(100) NULL;\n`
    case 'rename':
      if (k === 'mssql') return `EXEC sp_rename '${`${o.schema}.${o.name}`.replace(/'/g, "''")}', 'new_name';\n`
      if (k === 'postgres') return `ALTER ${o.type === 'view' ? 'VIEW' : 'TABLE'} ${full(o)} RENAME TO new_name;\n`
      return `RENAME TABLE ${full(o)} TO ${qn(o.schema, 'new_name')};\n`
    case 'exec':
      if (o.type === 'function') return k === 'postgres' ? `SELECT * FROM ${full(o)}(${nulls});\n` : `SELECT ${full(o)}(${nulls});\n`
      if (k === 'mssql') {
        const named = args.map((a) => a.split(/\s+/)[0]).filter((a) => a.startsWith('@'))
        return `EXEC ${full(o)}${named.length ? ` ${named.map((a) => `${a} = NULL`).join(', ')}` : ''};\n`
      }
      return `CALL ${full(o)}(${nulls});\n`
    case 'drop':
      if (o.type === 'trigger' && k === 'postgres') return `DROP TRIGGER ${q(o.name)} ON ${qn(o.schema, o.table || '')};\n`
      if (k === 'postgres' && runnable(o)) return `DROP ${TYPE_WORD[o.type]} ${full(o)}(${o.args || ''});\n`
      return `DROP ${TYPE_WORD[o.type]} ${full(o)};\n`
    case 'truncate':
      return `TRUNCATE TABLE ${full(o)};\n`
    case 'count':
      return `SELECT COUNT(*) AS rows FROM ${full(o)};\n`
  }
  return ''
}
const TEMPLATE_TITLE = { newTable: 'New table', newView: 'New view', newProcedure: 'New procedure', newFunction: 'New function', addColumn: 'Add column', rename: 'Rename', exec: 'Run', count: 'Count' }
/** 만들기·고치기 글을 새 탭에 연다(실행은 사용자가) */
async function templateTab(kind, o) {
  let sql = templateSql(kind, o)
  if (kind === 'insert') {
    const s = cur()
    let cols = state.completion[`${o.schema}.${o.name}`] || []
    if (!cols.length) {
      try {
        cols = (await call('db.columns', { source: s.id, schema: o.schema, name: o.name })).columns.map((c) => c.name)
      } catch (e) {
        return toast(errText(e))
      }
    }
    sql = `INSERT INTO ${full(o)} (${cols.map(q).join(', ')})\nVALUES (${cols.map(() => 'NULL').join(', ')});\n`
  }
  const t = newSqlTab(sql, o.name ? `${tr(TEMPLATE_TITLE[kind] || 'Query')} · ${o.name}` : tr(TEMPLATE_TITLE[kind] || 'Query'))
  if (t && kind === 'count') void run(t, 'all')
}
/** 객체를 지우거나 비운다(확인 창을 거친다) */
async function dangerRun(kind, o) {
  const s = cur()
  if (!s) return
  const sql = templateSql(kind, o)
  try {
    const r = await execute(s.id, 'admin', sql)
    if (!r) return
    if (r.error) return toast(r.error.message + (r.error.dbCode ? ` [${r.error.dbCode}]` : ''))
    toast(kind === 'drop' ? tr('Deleted {name}.', { name: o.name }) : tr('Emptied {name}.', { name: o.name }))
    if (kind === 'drop') {
      const key = `${o.type}:${o.schema}.${o.name}`
      const open = state.tabs.find((t) => t.kind === 'def' && t.key === key && t.source === s.id)
      if (open) closeTab(open.id)
      void loadObjects(true)
    }
  } catch (e) {
    toast(errText(e))
  }
}
async function toggleAi(o) {
  const s = cur()
  if (!s) return
  const name = keyOf(o)
  const procs = allowed(o) ? s.procs.filter((p) => p !== name) : [...new Set([...s.procs, name])]
  try {
    s.procs = (await call('db.setProcedures', { source: s.id, procs })).procs
    renderTree()
    for (const t of state.tabs) if (t.kind === 'def' && t.obj && keyOf(t.obj) === name) {
      const cb = t.pane.querySelector('[data-testid=db-def-toggle]')
      if (cb) cb.checked = allowed(o)
    }
  } catch (e) {
    toast(errText(e))
  }
}
function objectMenu(e, o) {
  const t = o.type
  const data = t === 'table' || t === 'view'
  if (isInflux(cur())) {
    // InfluxDB의 measurement: 읽기만
    openMenu(e, [
      { id: 'select', label: 'Show the first 100 rows', icon: 'select', run: () => selectTop(o) },
      { id: 'def', label: 'Show the tags and fields', icon: 'doc', run: () => void openDefinition(o) },
      '-',
      { id: 'paste', label: 'Paste the name into the query window', icon: 'insert', run: () => insertText(full(o)) },
      { id: 'copyname', label: 'Copy the name', icon: 'copy', run: () => copyText(full(o)) },
    ])
    return
  }
  openMenu(e, [
    data && { id: 'select', label: 'Show the first 100 rows', icon: 'select', run: () => selectTop(o) },
    t === 'table' && { id: 'count', label: 'Count the rows', icon: 'count', run: () => void templateTab('count', o) },
    { id: 'def', label: EDITABLE.has(t) ? 'Edit the definition' : 'Show the definition', icon: EDITABLE.has(t) ? 'edit' : 'doc', run: () => void openDefinition(o) },
    runnable(o) && { id: 'exec', label: t === 'function' ? 'Write a query that uses it' : 'Write a statement that runs it', icon: 'play', run: () => void templateTab('exec', o) },
    runnable(o) && { id: 'ai', label: allowed(o) ? 'Stop letting the AI run it' : 'Let the AI run it', icon: 'check', run: () => void toggleAi(o) },
    '-',
    t === 'table' && { id: 'addcol', label: 'Add a column…', icon: 'addColumn', run: () => void templateTab('addColumn', o) },
    t === 'table' && { id: 'insert', label: 'Write an INSERT statement', icon: 'insert', run: () => void templateTab('insert', o) },
    data && { id: 'rename', label: 'Rename…', icon: 'edit', run: () => void templateTab('rename', o) },
    '-',
    { id: 'paste', label: 'Paste the name into the query window', icon: 'insert', run: () => insertText(full(o)) },
    { id: 'copyname', label: 'Copy the name', icon: 'copy', run: () => copyText(full(o)) },
    '-',
    t === 'table' && { id: 'truncate', label: 'Empty the table…', icon: 'trash', danger: true, run: () => void dangerRun('truncate', o) },
    { id: 'drop', label: 'Delete…', icon: 'trash', danger: true, run: () => void dangerRun('drop', o) },
  ])
}
function schemaMenu(e, schema, only) {
  const o = { schema }
  if (isInflux(cur())) {
    openMenu(e, [{ id: 'refresh', label: 'Refresh the object list', icon: 'refresh', run: () => void loadObjects(true) }])
    return
  }
  const mk = (type, kind, label) => (!only || only === type) && { id: kind, label, icon: type, run: () => void templateTab(kind, o) }
  openMenu(e, [
    mk('table', 'newTable', 'New table…'),
    mk('view', 'newView', 'New view…'),
    mk('procedure', 'newProcedure', 'New procedure…'),
    mk('function', 'newFunction', 'New function…'),
    '-',
    { id: 'procs', label: 'Procedures and functions the AI may run…', icon: 'procs', run: openProcs },
    { id: 'refresh', label: 'Refresh the object list', icon: 'refresh', run: () => void loadObjects(true) },
  ])
}

function allowed(o) {
  const s = cur()
  return !!s && (o.type === 'procedure' || o.type === 'function') && s.procs.includes(`${o.schema}.${o.name}`.toLowerCase())
}

function itemRow(o, f) {
  const row = el('div', 'item')
  row.dataset.testid = `db-item-${o.type}`
  row.dataset.name = o.name
  row.appendChild(icon(o.type))
  row.appendChild(el('span', 'name')).appendChild(marked(o.name, f || ''))
  if (o.args !== undefined && o.type !== 'trigger') row.appendChild(el('span', 'args', `(${o.args})`))
  if (o.table) row.appendChild(el('span', 'args', `→ ${o.table}`))
  if (allowed(o)) {
    const ok = icon('check')
    ok.classList.add('ok')
    const wrap = el('span')
    wrap.title = tr('AI may run')
    wrap.appendChild(ok)
    row.appendChild(wrap)
  }
  const acts = el('span', 'acts')
  if (o.type === 'table' || o.type === 'view') acts.appendChild(iconButton('select', 'Show the first 100 rows', () => selectTop(o), 'db-item-select'))
  acts.appendChild(iconButton('insert', 'Paste the name into the query window', () => insertText(full(o))))
  acts.appendChild(iconButton(EDITABLE.has(o.type) ? 'edit' : 'doc', EDITABLE.has(o.type) ? 'Edit the definition' : 'Show the definition', () => openDefinition(o), 'db-item-def'))
  row.appendChild(acts)
  row.addEventListener('contextmenu', (e) => objectMenu(e, o))
  let cols = null
  row.addEventListener('click', async () => {
    if (o.type !== 'table' && o.type !== 'view') return void openDefinition(o)
    if (cols) {
      cols.remove()
      cols = null
      return
    }
    cols = el('div', 'cols', tr('Loading…'))
    row.after(cols)
    try {
      const r = await call('db.columns', { source: state.source, schema: o.schema, name: o.name })
      if (!cols) return
      cols.textContent = ''
      state.completion[`${o.schema}.${o.name}`] = r.columns.map((c) => c.name)
      for (const c of r.columns) {
        const line = el('div', 'col')
        line.title = c.comment || ''
        line.appendChild(el('span', '', c.name))
        line.appendChild(el('span', 't', `${c.type}${c.nullable ? '' : ' not null'}`))
        if (c.key) line.appendChild(el('span', 'k', 'PK'))
        line.addEventListener('click', () => insertText(q(c.name)))
        cols.appendChild(line)
      }
      for (const t of state.tabs) if (t.kind === 'sql' && t.source === state.source) t.editor.setSchema(state.completion)
    } catch (e) {
      if (cols) cols.textContent = errText(e)
    }
  })
  return row
}

// ---------------- 찾기 탭(이름·본문·열 이름에서 글자 찾기) ----------------
/** 글 속의 needle을 모두 <mark>로(대소문자 무시). 글은 textContent로만 */
function marked(text, needle) {
  const span = el('span')
  const n = (needle || '').toLowerCase()
  if (!n) {
    span.textContent = text
    return span
  }
  const low = text.toLowerCase()
  let pos = 0
  for (let i = low.indexOf(n); i >= 0; i = low.indexOf(n, pos)) {
    if (i > pos) span.appendChild(document.createTextNode(text.slice(pos, i)))
    span.appendChild(el('mark', '', text.slice(i, i + n.length)))
    pos = i + n.length
  }
  if (pos < text.length) span.appendChild(document.createTextNode(text.slice(pos)))
  return span
}

const FIND_TYPES = ['schema', 'table', 'view', 'procedure', 'function', 'trigger']
const FIND_TYPE_LABEL = { ...TYPE_LABEL, schema: 'Schemas' }
/** 찾기 탭의 결과를 누르면: 그 데이터 소스를 왼쪽에서 고른 뒤(탭은 그대로) 연다 */
const useSource = (id) => (id === state.source ? Promise.resolve() : selectSource(id, { fromTab: true }))
const FIND_MATCHES = [
  ['name', 'Names'],
  ['definition', 'Bodies'],
  ['column', 'Column names'],
]
const FIND_LIMIT = 300

/** 찾기 탭(하나, 고정)을 연다. 있으면 그 탭으로. sourceId를 주면 그 데이터 소스에서, text를 주면 그 글로 찾는다 */
function openFind(text, sourceId) {
  const s = sourceId ? srcOf(sourceId) : cur()
  const old = state.tabs.find((x) => x.kind === 'find')
  if (old) {
    activate(old.id)
    if (s && s.id !== old.source) old.setSource(s.id)
    if (text) (old.input.value = text), void old.go()
    setTimeout(() => (old.input.focus(), old.input.select()), 0)
    return old
  }
  if (!state.sources.length) return undefined
  const n = ++state.tabSeq
  const t = { id: `t${n}`, kind: 'find', source: (s || state.sources[0]).id, title: tr('Find'), types: new Set(), off: new Set(), hits: [], text: '' }
  const pane = el('div', 'pane find')
  pane.dataset.testid = 'db-find'
  const head = el('div', 'find-head')
  const box = el('label', 'find-box')
  box.appendChild(icon('search'))
  const input = el('input', 'find-input')
  input.type = 'search'
  input.spellcheck = false
  input.placeholder = tr('Text to find in names, bodies (definitions) and column names')
  input.dataset.testid = 'db-find-input'
  box.appendChild(input)
  head.appendChild(box)
  // 찾을 데이터 소스: 탭 안에서 고른다(왼쪽에서 고른 것과 따로)
  const where = el('label', 'find-where')
  where.appendChild(el('span', 'src-dot'))
  where.appendChild(el('span', 'chips-label faint', tr('Data source')))
  const pick = el('select', 'find-source')
  pick.dataset.testid = 'db-find-source'
  where.appendChild(pick)
  head.appendChild(where)
  const fillSources = () => {
    pick.textContent = ''
    const list = [...state.sources].sort((a, b) => `${a.folder || ''}/${a.name}`.localeCompare(`${b.folder || ''}/${b.name}`))
    for (const x of list) {
      const o = el('option', '', `${x.folder ? `${x.folder.replace(/\//g, ' / ')} / ` : ''}${x.name}${x.database ? ` · ${x.database}` : ''}`)
      o.value = x.id
      pick.appendChild(o)
    }
    if (!srcOf(t.source) && list.length) t.source = list[0].id
    pick.value = t.source
    where.querySelector('.src-dot').style.background = sourceColor(t.source)
  }
  pick.addEventListener('change', () => setSource(pick.value))
  function setSource(id) {
    t.source = id
    fillSources()
    paintSource(t)
    t.hits = []
    void go()
  }
  // 종류(서버에서 거른다)와 맞은 곳(받은 것을 거른다)
  const chips = el('div', 'find-chips')
  const typeChips = el('div', 'chips')
  typeChips.appendChild(el('span', 'chips-label faint', tr('Kind')))
  const allChip = el('button', 'chip on', tr('All'))
  allChip.type = 'button'
  allChip.dataset.testid = 'db-find-type-all'
  typeChips.appendChild(allChip)
  const typeBtns = FIND_TYPES.map((type) => {
    const b = el('button', 'chip', tr(FIND_TYPE_LABEL[type]))
    b.type = 'button'
    b.dataset.testid = `db-find-type-${type}`
    b.addEventListener('click', () => {
      t.types.has(type) ? t.types.delete(type) : t.types.add(type)
      syncChips()
      go()
    })
    typeChips.appendChild(b)
    return [type, b]
  })
  allChip.addEventListener('click', () => {
    t.types.clear()
    syncChips()
    go()
  })
  const matchChips = el('div', 'chips')
  matchChips.appendChild(el('span', 'chips-label faint', tr('Found in')))
  const matchBtns = FIND_MATCHES.map(([m, label]) => {
    const b = el('button', 'chip on')
    b.type = 'button'
    b.dataset.testid = `db-find-match-${m}`
    b.appendChild(el('span', '', tr(label)))
    b.appendChild(el('span', 'n'))
    b.addEventListener('click', () => {
      t.off.has(m) ? t.off.delete(m) : t.off.add(m)
      syncChips()
      draw()
    })
    matchChips.appendChild(b)
    return [m, b]
  })
  chips.appendChild(typeChips)
  chips.appendChild(matchChips)
  head.appendChild(chips)
  pane.appendChild(head)
  const list = el('div', 'find-results')
  list.dataset.testid = 'db-find-results'
  pane.appendChild(list)
  const foot = el('div', 'find-foot faint')
  pane.appendChild(foot)

  function syncChips() {
    allChip.classList.toggle('on', !t.types.size)
    for (const [type, b] of typeBtns) b.classList.toggle('on', t.types.has(type))
    for (const [m, b] of matchBtns) {
      b.classList.toggle('on', !t.off.has(m))
      b.setAttribute('aria-pressed', String(!t.off.has(m)))
      const c = t.hits.filter((h) => h.match === m).length
      b.querySelector('.n').textContent = t.text ? String(c) : ''
    }
  }
  function note(text, cls) {
    list.textContent = ''
    list.appendChild(el('div', `find-note ${cls || 'faint'}`, text))
  }
  // 한 객체의 맞은 곳을 한 묶음으로: 머리(종류 아이콘·스키마.이름·종류)를 누르면 정의를, 줄을 누르면 그 줄을 연다
  function draw() {
    syncChips()
    if (!t.text) {
      foot.textContent = ''
      return note(tr('Type at least 2 characters. Finds the text in object names, in the bodies of views, procedures, functions and triggers, and in column names.'))
    }
    const shown = t.hits.filter((h) => !t.off.has(h.match))
    if (!shown.length) return note(t.hits.length ? tr('Nothing found in the places you picked.') : tr('Nothing found.'))
    list.textContent = ''
    const groups = new Map()
    for (const h of shown) {
      const key = `${h.type}\0${h.schema}\0${h.name || ''}`
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(h)
    }
    for (const hs of groups.values()) list.appendChild(findGroup(hs, t.text, t.source))
    foot.textContent = t.truncated ? tr('Showing the first {n}. Search for something more specific.', { n: t.hits.length }) : tr('{n} places in {m} objects', { n: shown.length, m: groups.size })
  }
  let timer = 0
  let seq = 0
  async function go() {
    clearTimeout(timer)
    const text = input.value.trim()
    const my = ++seq
    if (text.length < 2) {
      t.text = ''
      t.hits = []
      return draw()
    }
    note(tr('Searching…'))
    foot.textContent = ''
    try {
      const src = t.source
      const r = await call('db.search', { source: src, text, limit: FIND_LIMIT, ...(t.types.size ? { types: [...t.types] } : {}) })
      if (src !== t.source) return
      if (my !== seq) return
      t.text = text
      t.hits = r.hits
      t.truncated = r.truncated
      draw()
    } catch (e) {
      if (my !== seq) return
      t.text = ''
      t.hits = []
      syncChips()
      note(errText(e), 'error')
    }
  }
  input.addEventListener('input', () => {
    clearTimeout(timer)
    timer = setTimeout(() => void go(), 350)
  })
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    if (e.key === 'Enter') (e.preventDefault(), void go())
    if (e.key === 'Escape' && input.value) (e.preventDefault(), (input.value = ''), void go())
  })
  t.pane = pane
  t.input = input
  t.go = go
  t.setSource = setSource
  t.fillSources = fillSources
  fillSources()
  // 탭 공통 처리(닫기·고르기)가 부르는 것만 갖춘다
  t.editor = { text: () => '', focus: () => input.focus(), destroy: () => clearTimeout(timer), insert: () => {}, setSchema: () => {}, setDialect: () => {} }
  draw()
  addTab(t)
  // 찾기 탭은 고정해 둔다(맨 앞, "다른 탭 닫기"에도 남는다)
  setPinned(t, true)
  if (text) (input.value = text), void go()
  return t
}

/** 본문 줄: 앞 들여쓰기는 떼고, 맞은 곳이 뒤쪽이면 앞을 …로 줄여 맞은 곳이 보이게 */
function around(text, needle) {
  const s = text.replace(/^\s+/, '')
  const i = s.toLowerCase().indexOf((needle || '').toLowerCase())
  return i > 48 ? `…${s.slice(i - 32)}` : s
}

function findGroup(hs, needle, sourceId) {
  const open = (fn) => () => void useSource(sourceId).then(fn)
  const h0 = hs[0]
  const box = el('div', 'find-group')
  box.dataset.testid = 'db-find-group'
  const head = el('div', 'find-obj')
  head.dataset.testid = 'db-hit'
  head.appendChild(icon(h0.type))
  head.appendChild(el('span', 'nm')).appendChild(marked(h0.name ? `${h0.schema}.${h0.name}` : h0.schema, needle))
  head.appendChild(el('span', 'kind faint', tr(TYPE_LABEL[h0.type] || h0.type)))
  if (h0.type !== 'schema') {
    const acts = el('span', 'acts')
    acts.appendChild(iconButton('insert', 'Paste the name into the query window', open(() => insertText(full(h0)))))
    acts.appendChild(iconButton(EDITABLE.has(h0.type) ? 'edit' : 'doc', EDITABLE.has(h0.type) ? 'Edit the definition' : 'Show the definition', open(() => openDefinition(h0))))
    head.appendChild(acts)
    head.addEventListener('click', open(() => openDefinition(h0)))
  }
  box.appendChild(head)
  for (const h of hs) {
    if (h.match === 'name' && hs.length > 1) continue
    const line = el('div', `find-line ${h.match}`)
    line.dataset.testid = 'db-find-line'
    const where =
      h.match === 'column' ? tr('Column') : h.match === 'definition' ? (h.line ? tr('Line {n}', { n: h.line }) : tr('Body')) : tr('Name')
    line.appendChild(el('span', 'where', where))
    const body = el('span', 'snip')
    if (h.match === 'column') body.appendChild(marked(h.column || '', needle))
    else if (h.snippet) body.appendChild(marked(around(h.snippet, needle), needle))
    else body.appendChild(marked(h.name || h.schema, needle))
    line.appendChild(body)
    if (h.match === 'column') {
      line.title = tr('Paste the column name into the query window')
      line.addEventListener('click', open(() => insertText(q(h.column))))
    } else if (h.type !== 'schema') line.addEventListener('click', open(() => openDefinition(h, h.line)))
    box.appendChild(line)
  }
  return box
}

// ---------------- 탭 ----------------
function activate(id) {
  const cur0 = tabById(id)
  if (!cur0) return
  state.active = id
  cur0.used = ++state.useSeq
  // 그 탭이 든 묶음에서만 보이는 탭을 바꾼다(다른 묶음은 보던 탭 그대로)
  const g = DBLayout.groupOf(lay(), id)
  if (g) {
    g.active = id
    markFocus(g.id)
    showGroup(g)
  }
  // 탭 이름을 고치는 중이면(두 번 누름) 편집기로 옮기지 않는다: 늦게 온 포커스가 이름 칸을 닫는다
  setTimeout(() => !document.querySelector('input.tab-rename') && cur0.editor.focus(), 0)
  // 탭의 데이터 소스를 왼쪽에서도 고른다(찾기 탭은 여러 데이터 소스를 오가므로 그대로)
  if (cur0.kind !== 'find' && cur0.source !== state.source) void selectSource(cur0.source, { fromTab: true })
}

// ---------------- 탭 묶음: 탭을 끌어 좌우·상하로 나누기 ----------------
// 배치 규칙은 layout.js(DBLayout). 여기서는 그 나무를 화면으로 그리고, 탭을 끌어 놓는 것을 받는다.
// 탭 막대에 놓으면 그 묶음의 그 자리로, 탭 내용 칸의 가장자리(1/4)에 놓으면 그 쪽으로 나누고, 가운데에 놓으면 그 묶음 끝으로 옮긴다
const DRAG_TAB = 'application/x-krillspace-db-tab'
const lay = () => (state.layout = state.layout || DBLayout.make())
const tabById = (id) => state.tabs.find((t) => t.id === id)
/** 묶음 ID → 그 묶음의 화면 조각 */
const groupDom = new Map()

function groupEl(gid) {
  let d = groupDom.get(gid)
  if (d) return d
  const root = el('div', 'group')
  root.dataset.testid = 'db-group'
  const bar = el('div', 'tabbar')
  const tabs = el('div', 'tabs')
  tabs.dataset.testid = 'db-tabs'
  bar.appendChild(tabs)
  // 탭이 넘치면: 가로 스크롤(얇은 막대, 휠도 가로로), 그리고 모든 탭 목록 단추
  const list = iconButton('tabList', 'All tabs', (e) => tabListMenu(gid, e.currentTarget), 'db-tab-list')
  list.hidden = true
  bar.appendChild(list)
  bar.appendChild(iconButton('plus', 'New query', () => (focusGroup(gid), newSqlTab('')), 'db-new-tab'))
  root.appendChild(bar)
  tabs.addEventListener(
    'wheel',
    (e) => {
      if (tabs.scrollWidth <= tabs.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      e.preventDefault()
      tabs.scrollLeft += e.deltaY
    },
    { passive: false },
  )
  const fit = () => {
    list.hidden = tabs.scrollWidth <= tabs.clientWidth + 1
    stickPins(tabs)
  }
  new ResizeObserver(fit).observe(tabs)
  new MutationObserver(fit).observe(tabs, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] })
  const panes = el('div', 'panes')
  const hint = el('div', 'drop-hint')
  hint.dataset.testid = 'db-drop-hint'
  hint.hidden = true
  panes.appendChild(hint)
  root.appendChild(panes)
  d = { gid, root, tabs, panes, hint }
  groupDom.set(gid, d)
  // 묶음 안을 누르면 그 묶음을 쓴다(새 탭·트리에서 연 것이 그 묶음으로 간다)
  root.addEventListener('mousedown', () => focusGroup(gid), true)
  dropOnTabs(d)
  dropOnPanes(d)
  return d
}

/** 배치 나무를 화면으로 다시 그린다. 탭 머리와 내용 칸은 새로 만들지 않고 옮겨 붙인다(편집기·결과가 그대로) */
function renderLayout() {
  const root = lay()
  const live = new Set(DBLayout.groups(root).map((g) => g.id))
  for (const id of [...groupDom.keys()]) if (!live.has(id)) groupDom.delete(id)
  const build = (n, depth = 0) => {
    if (n.kind === 'group') {
      const d = groupEl(n.id)
      for (const id of n.tabs) {
        const t = tabById(id)
        if (!t) continue
        d.tabs.appendChild(t.tabEl)
        d.panes.appendChild(t.pane)
      }
      showGroup(n)
      d.root.style.flex = '1 1 0'
      return d.root
    }
    // .row는 공용 스타일(가운데 정렬)이라 쓰지 않는다
    const box = el('div', `split split-${n.dir}`)
    box.dataset.testid = 'db-split'
    box.dataset.dir = n.dir
    const a = build(n.a, depth + 1)
    const b = build(n.b, depth + 1)
    const gutter = el('div', 'gutter')
    // 줄이 만나는 자리(T자)에서는 바깥 줄을 잡는다
    gutter.style.zIndex = String(20 - depth)
    gutter.dataset.testid = 'db-split-gutter'
    gutter.title = tr('Drag to resize')
    dragGutter(gutter, box, n)
    box.append(a, gutter, b)
    a.style.flex = `${n.ratio} 1 0`
    b.style.flex = `${1 - n.ratio} 1 0`
    return box
  }
  const top = build(root)
  top.style.flex = '1 1 0'
  $('layout').replaceChildren(top)
  markFocus(DBLayout.findGroup(root, state.focus) ? state.focus : DBLayout.groups(root)[0].id)
  // 탭 차례를 배치 차례로(기억하는 쿼리 탭의 차례가 화면과 같게)
  const order = DBLayout.groups(root).flatMap((g) => g.tabs)
  state.tabs.sort((x, y) => order.indexOf(x.id) - order.indexOf(y.id))
}

/** 묶음 g에서 보던 탭만 보인다 */
function showGroup(g) {
  for (const id of g.tabs) {
    const t = tabById(id)
    if (!t) continue
    const on = id === g.active
    t.tabEl.classList.toggle('on', on)
    t.pane.hidden = !on
    if (on) revealTab(t.tabEl)
  }
}

/** 고정한 탭은 탭 줄을 옆으로 스크롤해도 왼쪽에 붙어 있다(앞의 고정 탭 너비만큼 띄워서 겹쳐 붙임) */
function stickPins(box) {
  let x = 0
  for (const tab of box.children) {
    if (tab.classList.contains('pinned')) {
      const left = `${x}px`
      if (tab.style.left !== left) tab.style.left = left
      x += tab.offsetWidth + 2
    } else if (tab.style.left) tab.style.left = ''
  }
  box.dataset.pinned = String(x)
}

/** 고른 탭이 탭 줄 밖(고정 탭에 가린 곳 포함)에 있으면 보이게 스크롤한다 */
function revealTab(tab) {
  const box = tab.parentElement
  if (!box || !tab.isConnected || tab.classList.contains('pinned')) return
  const pinned = Number(box.dataset.pinned) || 0
  const l = tab.offsetLeft - box.offsetLeft - pinned
  if (l < box.scrollLeft) box.scrollLeft = l - 8
  else if (l + pinned + tab.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = l + pinned + tab.offsetWidth - box.clientWidth + 8
}

const tabName = (t) => (t.label ? t.label.textContent : t.title || '')

/** 묶음의 모든 탭 목록(넘친 탭도 여기서 고른다) */
function tabListMenu(gid, btn) {
  const g = DBLayout.findGroup(lay(), gid)
  if (!g) return
  const r = btn.getBoundingClientRect()
  const at = { preventDefault() {}, stopPropagation() {}, clientX: r.right - 220, clientY: r.bottom + 2 }
  openMenu(
    at,
    g.tabs.map(tabById).filter(Boolean).map((t, i) => ({ id: `tab-go-${i}`, label: tabName(t), raw: true, icon: t.id === g.active ? 'check' : undefined, run: () => activate(t.id) })),
  )
}

/** 탭 사이 옮기기(앱과 같은 단축키). 지금 쓰는 묶음 안에서 */
function tabKey(action) {
  const g = DBLayout.findGroup(lay(), state.focus) || DBLayout.groupOf(lay(), state.active)
  if (!g || !g.tabs.length) return
  const i = Math.max(0, g.tabs.indexOf(g.active))
  if (action === 'close') {
    const t = tabById(g.active)
    if (t && !t.pinned) closeTab(t.id)
    return
  }
  const k = (i + (action === 'next' ? 1 : -1) + g.tabs.length) % g.tabs.length
  if (g.tabs[k]) activate(g.tabs[k])
}

function markFocus(gid) {
  state.focus = gid
  for (const [id, d] of groupDom) d.root.classList.toggle('focused', id === gid)
}

/** 묶음을 쓰기 시작한다: 그 묶음에서 보던 탭이 지금 탭이 된다(편집기로 옮기지는 않는다) */
function focusGroup(gid) {
  const g = DBLayout.findGroup(lay(), gid)
  if (!g) return
  if (state.focus !== gid) markFocus(gid)
  const t = g.active && g.active !== state.active ? tabById(g.active) : undefined
  if (!t) return
  state.active = t.id
  t.used = ++state.useSeq
  if (t.kind !== 'find' && t.source !== state.source) void selectSource(t.source, { fromTab: true })
}

function dragGutter(gutter, box, n) {
  gutter.addEventListener('mousedown', (e) => {
    e.preventDefault()
    const r = box.getBoundingClientRect()
    const row = n.dir === 'row'
    document.body.classList.add(row ? 'resizing-x' : 'resizing-y')
    const move = (ev) => {
      DBLayout.setRatio(lay(), n.id, row ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height)
      box.firstChild.style.flex = `${n.ratio} 1 0`
      box.lastChild.style.flex = `${1 - n.ratio} 1 0`
    }
    const up = () => {
      document.body.classList.remove('resizing-x', 'resizing-y')
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      rememberSoon()
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  })
}

const dragging = (e) => !!state.dragTab && e.dataTransfer.types.includes(DRAG_TAB)

function endTabDrag() {
  state.dragTab = ''
  document.body.classList.remove('tab-dragging')
  for (const d of groupDom.values()) d.hint.hidden = true
  for (const x of document.querySelectorAll('.tab.drop-before, .tab.drop-after')) x.classList.remove('drop-before', 'drop-after')
}

/** 탭 막대의 x 자리에 놓으면 들어갈 차례 */
function tabIndexAt(d, x) {
  const list = [...d.tabs.children]
  const i = list.findIndex((tab) => {
    const r = tab.getBoundingClientRect()
    return x < r.left + r.width / 2
  })
  return i < 0 ? list.length : i
}

function dropOnTabs(d) {
  d.tabs.addEventListener('dragover', (e) => {
    if (!dragging(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const at = tabIndexAt(d, e.clientX)
    for (const x of document.querySelectorAll('.tab.drop-before, .tab.drop-after')) x.classList.remove('drop-before', 'drop-after')
    const list = d.tabs.children
    if (at < list.length) list[at].classList.add('drop-before')
    else if (list.length) list[list.length - 1].classList.add('drop-after')
  })
  d.tabs.addEventListener('dragleave', (e) => {
    if (d.tabs.contains(e.relatedTarget)) return
    for (const x of d.tabs.querySelectorAll('.tab.drop-before, .tab.drop-after')) x.classList.remove('drop-before', 'drop-after')
  })
  d.tabs.addEventListener('drop', (e) => {
    if (!dragging(e)) return
    e.preventDefault()
    const id = state.dragTab
    const at = tabIndexAt(d, e.clientX)
    endTabDrag()
    moveTabTo(id, d.gid, at)
  })
}

/** 내용 칸의 어디에 놓나: 가장 가까운 가장자리가 1/4 안이면 그 쪽(나눌 수 없으면 가운데), 아니면 가운데 */
function zoneAt(d, e) {
  const r = d.panes.getBoundingClientRect()
  const fx = (e.clientX - r.left) / r.width
  const fy = (e.clientY - r.top) / r.height
  const near = [
    ['left', fx],
    ['right', 1 - fx],
    ['top', fy],
    ['bottom', 1 - fy],
  ].sort((a, b) => a[1] - b[1])[0]
  if (near[1] > 0.25 || !DBLayout.canSplit(lay(), state.dragTab, d.gid)) return 'center'
  return near[0]
}

function dropOnPanes(d) {
  // 편집기도 끌어 놓은 글을 받으므로 먼저(잡는 단계에서) 받는다. 탭을 끌 때만
  d.panes.addEventListener(
    'dragover',
    (e) => {
      if (!dragging(e)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      d.hint.dataset.zone = zoneAt(d, e)
      d.hint.hidden = false
    },
    true,
  )
  d.panes.addEventListener(
    'dragleave',
    (e) => {
      if (!d.panes.contains(e.relatedTarget)) d.hint.hidden = true
    },
    true,
  )
  d.panes.addEventListener(
    'drop',
    (e) => {
      if (!dragging(e)) return
      e.preventDefault()
      e.stopPropagation()
      const id = state.dragTab
      const zone = zoneAt(d, e)
      endTabDrag()
      if (zone === 'center') moveTabTo(id, d.gid)
      else splitTo(id, d.gid, zone)
    },
    true,
  )
}

function moveTabTo(id, gid, index) {
  state.layout = DBLayout.moveTab(lay(), id, gid, index)
  renderLayout()
  activate(id)
  rememberSoon()
}

function splitTo(id, gid, side) {
  const r = DBLayout.split(lay(), id, gid, side)
  if (!r) return
  state.layout = r.root
  renderLayout()
  activate(id)
  rememberSoon()
}

/** 모든 탭을 한 묶음으로 */
function joinGroups() {
  state.layout = DBLayout.load(null, () => undefined, state.tabs.map((t) => t.id))
  renderLayout()
  if (state.active) activate(state.active)
  rememberSoon()
}

/** 기억하는 쿼리 탭의 이름표: "데이터 소스#그 소스의 쿼리 탭 차례" → 탭 ID */
function layoutKeys() {
  const keys = new Map()
  const per = new Map()
  for (const t of state.tabs) {
    if (t.kind !== 'sql') continue
    const n = per.get(t.source) || 0
    per.set(t.source, n + 1)
    keys.set(`${t.source}#${n}`, t.id)
  }
  return keys
}

/** 다시 켰을 때: 지난번 배치로 탭을 나눠 놓는다(없어진 탭은 빼고, 배치에 없던 탭은 첫 묶음으로) */
function applyLayout(saved) {
  const keys = layoutKeys()
  const active = state.active
  state.layout = DBLayout.load(saved, (k) => keys.get(k), state.tabs.map((t) => t.id))
  const g = DBLayout.groupOf(lay(), active)
  state.focus = g ? g.id : DBLayout.groups(lay())[0].id
  renderLayout()
  if (active) activate(active)
}

// ---------------- 탭의 데이터 소스 표시 ----------------
const srcOf = (id) => state.sources.find((s) => s.id === id)
/** 데이터 소스마다 다른 색: 탭과 도구 막대의 점. 서로 잘 구별되는 9색을 데이터 소스 목록의 차례대로(앞의 9개는 겹치지 않는다) */
const SOURCE_COLORS = ['#3b82f6', '#e8590c', '#2f9e44', '#c2255c', '#7048e8', '#0c8599', '#e67700', '#5c940d', '#495057']
function sourceColor(id) {
  const i = state.sources.findIndex((s) => s.id === id)
  return SOURCE_COLORS[(i < 0 ? 0 : i) % SOURCE_COLORS.length]
}
/** 탭 머리와 도구 막대에 그 탭의 데이터 소스를 다시 쓴다(이름이 바뀌거나 찾기 탭의 소스를 바꿨을 때) */
function paintSource(t) {
  const s = srcOf(t.source)
  const name = s ? s.name : tr('(Removed data source)')
  const color = s ? sourceColor(s.id) : 'var(--muted)'
  if (t.srcEl) {
    t.srcEl.textContent = name
    t.srcEl.hidden = t.kind === 'find' && !s
  }
  if (t.dotEl) t.dotEl.style.background = color
  if (t.tabEl) {
    t.tabEl.style.setProperty('--src', color)
    t.tabEl.title = `${t.title} — ${name}${s && s.database ? ` · ${s.database}` : ''}`
  }
  if (t.label2) t.label2.textContent = sessionLabel(t)
  if (t.barDot) t.barDot.style.background = color
}

/** quiet: 탭만 더하고 고르지 않는다(다시 켤 때 다른 데이터 소스의 탭을 되살릴 때) */
function addTab(t, quiet) {
  state.tabs.push(t)
  const tab = el('div', 'tab')
  tab.dataset.testid = `db-tab-${t.kind}`
  tab.dataset.source = t.source || ''
  // 어느 데이터 소스의 탭인지: 색 점 + 이름(작게). 다른 데이터 소스의 탭을 잘못 알고 실행하지 않게
  const dot = el('span', 'src-dot')
  tab.appendChild(dot)
  const label = el('span', 't', t.title)
  tab.appendChild(label)
  const srcName = el('span', 'src-name')
  srcName.dataset.testid = 'db-tab-source'
  tab.appendChild(srcName)
  const pinMark = icon('pin')
  pinMark.classList.add('pinmark')
  tab.appendChild(pinMark)
  tab.appendChild(iconButton('close', 'Close', () => closeTab(t.id), 'db-tab-close'))
  tab.addEventListener('click', () => activate(t.id))
  tab.addEventListener('auxclick', (e) => e.button === 1 && !t.pinned && closeTab(t.id))
  tab.addEventListener('dblclick', () => renameTab(t))
  tab.addEventListener('contextmenu', (e) => tabMenu(e, t))
  // 끌어서 차례를 바꾸거나 다른 묶음으로, 또는 내용 칸의 가장자리로 끌어 나눈다
  tab.draggable = true
  tab.addEventListener('dragstart', (e) => {
    if (tab.querySelector('input')) return void e.preventDefault()
    state.dragTab = t.id
    e.dataTransfer.setData(DRAG_TAB, t.id)
    e.dataTransfer.effectAllowed = 'move'
    document.body.classList.add('tab-dragging')
  })
  tab.addEventListener('dragend', endTabDrag)
  // 지금 쓰는 묶음에 넣는다
  const g = DBLayout.addTab(lay(), state.focus, t.id)
  const d = groupEl(g.id)
  d.tabs.appendChild(tab)
  t.tabEl = tab
  t.label = label
  t.dotEl = dot
  t.srcEl = srcName
  if (t.source) state.touched.add(t.source)
  paintSource(t)
  d.panes.appendChild(t.pane)
  if (!d.root.isConnected) renderLayout()
  if (quiet) {
    showGroup(g)
    return
  }
  activate(t.id)
  tab.scrollIntoView({ inline: 'nearest' })
}

/** 탭 막대의 탭 모두(데이터 소스와 상관없이, 보이는 차례대로) */
const sourceTabs = () => state.tabs

/** 고정한 탭은 맨 앞에 두고, 닫기 단추 대신 핀이 보이며, "다른 탭 닫기"·"모두 닫기"에서 남는다 */
function setPinned(t, on) {
  t.pinned = !!on
  t.tabEl.classList.toggle('pinned', t.pinned)
  // 차례(그 묶음 안에서): 고정한 것들 다음, 아니면 고정한 것들 바로 뒤
  const g = DBLayout.groupOf(lay(), t.id)
  if (g) {
    g.tabs.splice(g.tabs.indexOf(t.id), 1)
    const lastPinned = g.tabs.reduce((n, x, k) => (tabById(x) && tabById(x).pinned ? k : n), -1)
    g.tabs.splice(lastPinned + 1, 0, t.id)
    const next = tabById(g.tabs[lastPinned + 2])
    groupEl(g.id).tabs.insertBefore(t.tabEl, next ? next.tabEl : null)
    const order = DBLayout.groups(lay()).flatMap((x) => x.tabs)
    state.tabs.sort((x, y) => order.indexOf(x.id) - order.indexOf(y.id))
  }
  rememberSoon()
}

function renameTab(t) {
  if (t.tabEl.querySelector('input')) return
  const input = el('input', 'tab-rename')
  input.value = t.title
  input.dataset.testid = 'db-tab-rename'
  t.label.hidden = true
  t.tabEl.insertBefore(input, t.label)
  let done = false
  const finish = (save) => {
    if (done) return
    done = true
    const v = input.value.trim().slice(0, 60)
    if (save && v) {
      t.title = v
      t.label.textContent = v
      paintSource(t)
      rememberSoon()
    }
    input.remove()
    t.label.hidden = false
  }
  input.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Enter') finish(true)
    if (e.key === 'Escape') finish(false)
  })
  input.addEventListener('blur', () => finish(true))
  input.addEventListener('click', (e) => e.stopPropagation())
  input.addEventListener('dblclick', (e) => e.stopPropagation())
  input.focus()
  input.select()
}

function closeMany(list) {
  for (const x of list) closeTab(x.id)
}

function tabMenu(e, t) {
  const tabs = sourceTabs()
  // 다른 탭·오른쪽 탭 닫기는 그 탭이 든 묶음 안에서
  const g = DBLayout.groupOf(lay(), t.id)
  const mine = g ? g.tabs.map(tabById).filter(Boolean) : tabs
  const i = mine.indexOf(t)
  const others = mine.filter((x) => x !== t && !x.pinned)
  const right = mine.slice(i + 1).filter((x) => !x.pinned)
  const canSplit = !!g && DBLayout.canSplit(lay(), t.id, g.id)
  openMenu(e, [
    { id: 'tab-new', label: 'New query tab', icon: 'plus', run: () => newSqlTab('') },
    t.kind === 'sql' && { id: 'tab-dup', label: 'Duplicate', icon: 'copy', run: () => newSqlTab(t.editor.text(), `${t.title} (2)`) },
    t.kind !== 'find' && { id: 'tab-rename', label: 'Rename', icon: 'edit', run: () => renameTab(t) },
    { id: 'tab-pin', label: t.pinned ? 'Unpin' : 'Pin', icon: 'pin', run: () => setPinned(t, !t.pinned) },
    '-',
    { id: 'tab-split-right', label: 'Split right', icon: 'splitRight', disabled: !canSplit, run: () => splitTo(t.id, g.id, 'right') },
    { id: 'tab-split-down', label: 'Split down', icon: 'splitDown', disabled: !canSplit, run: () => splitTo(t.id, g.id, 'bottom') },
    DBLayout.groups(lay()).length > 1 && { id: 'tab-join', label: 'Put all tabs in one group', icon: 'join', run: joinGroups },
    '-',
    { id: 'tab-close', label: 'Close', icon: 'close', run: () => closeTab(t.id) },
    { id: 'tab-close-others', label: 'Close other tabs', icon: 'close', disabled: !others.length, run: () => closeMany(others) },
    { id: 'tab-close-right', label: 'Close tabs to the right', icon: 'close', disabled: !right.length, run: () => closeMany(right) },
    { id: 'tab-close-source', label: 'Close tabs of this data source', icon: 'close', disabled: !t.source || !tabs.some((x) => x.source === t.source && !x.pinned && x.kind !== 'find'), run: () => closeMany(tabs.filter((x) => x.source === t.source && !x.pinned && x.kind !== 'find')) },
    { id: 'tab-close-all', label: 'Close all tabs', icon: 'close', disabled: !tabs.some((x) => !x.pinned), run: () => closeMany(tabs.filter((x) => !x.pinned)) },
  ])
}

function closeTab(id) {
  const i = state.tabs.findIndex((t) => t.id === id)
  if (i < 0) return
  const t = state.tabs[i]
  if (t.session) {
    if (t.running) void call('db.cancel', { source: t.source, session: t.session }).catch(() => undefined)
    // 탭의 세션을 닫는다(임시 테이블도 없어진다)
    void call('db.reset', { source: t.source, session: t.session }).catch(() => undefined)
  }
  t.editor.destroy()
  t.tabEl.remove()
  t.pane.remove()
  state.tabs.splice(i, 1)
  // 묶음에서 빼고, 묶음이 비면 없앤다(그 짝이 자리를 넘겨받는다)
  const r = DBLayout.removeTab(lay(), id)
  state.layout = r.root
  if (r.gone) renderLayout()
  else if (r.group) showGroup(r.group)
  // 남은 탭이 없으면 고른 데이터 소스의 빈 쿼리 탭 하나. 닫은 것이 보던 탭이면 그 묶음의 옆 탭으로(묶음이 없어졌으면 남은 묶음의 것)
  if (!state.tabs.length) newSqlTab('')
  else if (state.active === id) {
    const g = (!r.gone && r.group && r.group.active ? r.group : undefined) || DBLayout.findGroup(lay(), state.focus) || DBLayout.groups(lay())[0]
    const next = g.active || (state.tabs[Math.min(i, state.tabs.length - 1)] || {}).id
    if (next) activate(next)
  }
  rememberSoon()
}

/** sourceId를 주지 않으면 고른 데이터 소스의 탭. quiet면 고르지 않는다 */
function newSqlTab(text, title, sourceId, quiet) {
  const s = sourceId ? srcOf(sourceId) : cur()
  if (!s) return undefined
  const n = ++state.tabSeq
  const t = { id: `t${n}`, kind: 'sql', source: s.id, session: `q${n}`, title: title || tr('Query {n}', { n }), running: false, result: null }
  const pane = el('div', 'pane')
  pane.dataset.testid = 'db-pane'
  // 도구 막대
  const bar = el('div', 'toolbar')
  const runBtn = iconButton('play', 'Run the statement at the cursor (Cmd/Ctrl+Enter). With a selection, runs the selection', () => run(t, 'current'), 'db-run')
  runBtn.classList.add('run')
  const runAllBtn = iconButton('playAll', 'Run everything in this tab (Cmd/Ctrl+Shift+Enter)', () => run(t, 'all'), 'db-run-all')
  const stopBtn = iconButton('stop', 'Stop', () => stop(t), 'db-stop')
  stopBtn.disabled = true
  bar.appendChild(runBtn)
  bar.appendChild(runAllBtn)
  bar.appendChild(stopBtn)
  bar.appendChild(el('span', 'sep'))
  bar.appendChild(iconButton('reset', 'New session (drops this tab’s temporary tables)', () => resetSession(t), 'db-reset'))
  bar.appendChild(iconButton('bookmark', 'Save query (Cmd/Ctrl+S)', () => openSaveDlg(t), 'db-save'))
  // 이 탭이 실행되는 데이터 소스(탭 머리와 같은 색 점)
  const barDot = el('span', 'src-dot')
  bar.appendChild(barDot)
  const label = el('span', 'label grow', '')
  label.dataset.testid = 'db-tab-target'
  bar.appendChild(label)
  t.barDot = barDot
  pane.appendChild(bar)
  const host = el('div', 'ed')
  pane.appendChild(host)
  const split = el('div', 'hsplit')
  pane.appendChild(split)
  const results = el('div', 'results')
  results.dataset.testid = 'db-results'
  results.appendChild(el('div', 'results-empty', tr('Run a statement and its results show here.')))
  pane.appendChild(results)
  dragRows(split, results, pane)
  t.pane = pane
  t.runBtn = runBtn
  t.runAllBtn = runAllBtn
  t.stopBtn = stopBtn
  t.label2 = label
  t.results = results
  t.editor = DBEditor.create(host, {
    doc: text,
    dialect: s.kind,
    schema: s.id === state.source ? state.completion : {},
    defaultSchema: s.id === state.source ? state.defaultSchema : undefined,
    placeholder: tr('Write SQL. Cmd/Ctrl+Enter runs the statement at the cursor (statements are separated by blank lines), Cmd/Ctrl+Shift+Enter runs everything.'),
    onRun: (mode) => run(t, mode),
    onChange: rememberSoon,
  })
  label.textContent = sessionLabel(t)
  addTab(t, quiet)
  return t
}

function sessionLabel(t) {
  const s = t ? srcOf(t.source) : cur()
  return s ? `${s.name} · ${s.database || s.host}` : ''
}

const EDITABLE = new Set(['procedure', 'function', 'view', 'trigger'])
const TYPE_WORD = { table: 'TABLE', view: 'VIEW', procedure: 'PROCEDURE', function: 'FUNCTION', trigger: 'TRIGGER' }

/** 정의를 고쳐 다시 만드는 글로: MSSQL CREATE → ALTER, PostgreSQL은 CREATE OR REPLACE(트리거는 지우고 다시), MySQL은 지우고 DELIMITER로 다시 */
function editScript(s, o, def) {
  const body = (def || '').trim()
  if (s.kind === 'mssql') return body.replace(/\bCREATE(\s+(?:OR\s+ALTER\s+)?)(PROC|PROCEDURE|FUNCTION|VIEW|TRIGGER)\b/i, (m, sp, w) => (/OR\s+ALTER/i.test(sp) ? m : `ALTER ${w}`))
  if (s.kind === 'postgres') {
    if (o.type === 'trigger' && o.table) return `DROP TRIGGER IF EXISTS ${q(o.name)} ON ${q(o.schema)}.${q(o.table)};\n${body}`
    if (o.type === 'view' && /^CREATE\s+MATERIALIZED/i.test(body)) return `DROP MATERIALIZED VIEW IF EXISTS ${full(o)};\n${body}`
    return body
  }
  if (o.type === 'view') return body.replace(/^CREATE\b(?!\s+OR\s+REPLACE)/i, 'CREATE OR REPLACE')
  return `DROP ${TYPE_WORD[o.type]} IF EXISTS ${full(o)};\nDELIMITER $$\n${body.replace(/;\s*$/, '')}$$\nDELIMITER ;\n`
}

async function openDefinition(o, line) {
  const s = cur()
  if (!s || !o.name) return
  const key = `${o.type}:${o.schema}.${o.name}`
  const old = state.tabs.find((t) => t.kind === 'def' && t.key === key && t.source === s.id)
  if (old) return activate(old.id)
  const n = ++state.tabSeq
  const t = { id: `t${n}`, kind: 'def', key, source: s.id, session: `d${n}`, title: o.name, obj: o }
  const editable = EDITABLE.has(o.type) && !isInflux(cur())
  const pane = el('div', 'pane')
  pane.dataset.testid = 'db-def'
  const head = el('div', 'defhead')
  head.appendChild(icon(o.type))
  head.appendChild(el('span', 'badge', tr(TYPE_LABEL[o.type] || o.type)))
  head.appendChild(el('strong', '', `${o.schema}.${o.name}`))
  if (runnable(o)) {
    // AI가 실행해도 되는가: 체크 칸 하나로 바로 바꾼다(트리는 접히지 않는다)
    const lab = el('label', 'check ai-allow')
    lab.title = tr('Lets the AI run it (procedures ask you each time) or use it in queries')
    const cb = el('input')
    cb.type = 'checkbox'
    cb.dataset.testid = 'db-def-toggle'
    cb.checked = allowed(o)
    cb.addEventListener('change', async () => {
      const name = keyOf(o)
      const procs = cb.checked ? [...new Set([...s.procs, name])] : s.procs.filter((p) => p !== name)
      try {
        const r = await call('db.setProcedures', { source: s.id, procs })
        s.procs = r.procs
        renderTree()
      } catch (e) {
        cb.checked = !cb.checked
        toast(errText(e))
      }
    })
    lab.appendChild(cb)
    lab.appendChild(el('span', '', tr('AI may run')))
    head.appendChild(lab)
  }
  head.appendChild(el('span', 'grow'))
  const host = el('div', 'ed')
  let applyBtn = null
  if (editable) {
    applyBtn = iconButton('play', 'Apply the change (Cmd/Ctrl+Enter)', () => void applyDef(t), 'db-def-apply')
    applyBtn.classList.add('run')
    head.appendChild(applyBtn)
  }
  if (o.type === 'table') head.appendChild(iconButton('addColumn', 'Add a column', () => void templateTab('addColumn', o), 'db-def-addcol'))
  head.appendChild(iconButton('copy', 'Copy', () => copyText(t.editor.text())))
  head.appendChild(iconButton('insert', 'Open in a new query', () => newSqlTab(t.editor.text(), o.name)))
  pane.appendChild(head)
  pane.appendChild(host)
  const results = el('div', 'def-result')
  results.dataset.testid = 'db-def-result'
  pane.appendChild(results)
  t.pane = pane
  t.results = results
  t.applyBtn = applyBtn
  t.editor = DBEditor.create(host, { doc: tr('Loading…'), dialect: s.kind, readOnly: true, schema: state.completion, defaultSchema: state.defaultSchema, onRun: editable ? () => void applyDef(t) : undefined })
  addTab(t)
  try {
    const r = await call('db.definition', { source: s.id, type: o.type, schema: o.schema, name: o.name })
    t.editor.set(editable ? editScript(s, o, r.definition) : r.definition)
    if (editable) t.editor.setReadOnly(false)
    if (line) toast(tr('Line {n}', { n: line }))
  } catch (e) {
    t.editor.set(`-- ${errText(e).replace(/\n/g, '\n-- ')}`)
  }
}

/** 정의 탭의 글을 실행해 객체를 고친다 */
async function applyDef(t) {
  if (t.running) return
  const sql = t.editor.text()
  if (!sql.trim()) return
  t.running = true
  if (t.applyBtn) t.applyBtn.disabled = true
  t.results.textContent = tr('Applying…')
  t.results.className = 'def-result'
  try {
    const r = await execute(t.source, t.session, sql)
    if (!r) {
      t.results.textContent = ''
      return
    }
    if (r.error) {
      t.results.className = 'def-result error'
      t.results.textContent = `${r.count > 1 ? tr('Statement {n}: ', { n: r.error.statement }) : ''}${r.error.message}${r.error.dbCode ? ` [${r.error.dbCode}]` : ''}`
      return
    }
    t.results.className = 'def-result ok'
    t.results.textContent = tr('Applied. ({ms} ms)', { ms: r.ms })
    void loadObjects(true)
  } catch (e) {
    t.results.className = 'def-result error'
    t.results.textContent = errText(e)
  } finally {
    t.running = false
    if (t.applyBtn) t.applyBtn.disabled = false
  }
}

function activeSql() {
  // 고른 데이터 소스의 쿼리 탭만(다른 데이터 소스의 탭에 글을 넣지 않게): 보던 탭, 아니면 그 소스에서 마지막에 본 탭, 없으면 새 탭
  const own = state.tabs.filter((x) => x.kind === 'sql' && x.source === state.source)
  const t = own.find((x) => x.id === state.active) || own.sort((a, b) => (b.used || 0) - (a.used || 0))[0]
  return t || newSqlTab('')
}

function insertText(text) {
  const t = activeSql()
  if (!t) return
  activate(t.id)
  t.editor.insert(text)
}

function selectTop(o) {
  const s = cur()
  if (!s) return
  const sql =
    s.kind === 'influx1'
      ? `SELECT * FROM ${full(o)} WHERE time > now() - 1h LIMIT 100`
      : s.kind === 'influx2'
        ? `from(bucket: ${dq(o.schema)})\n  |> range(start: -1h)\n  |> filter(fn: (r) => r._measurement == ${dq(o.name)})\n  |> limit(n: 100)`
        : s.kind === 'mssql'
          ? `SELECT TOP 100 * FROM ${full(o)};`
          : `SELECT * FROM ${full(o)} LIMIT 100;`
  const t = newSqlTab(sql, o.name)
  if (t) void run(t)
}

// ---------------- 실행 ----------------
function setRunning(t, on) {
  t.running = on
  t.runBtn.disabled = on
  if (t.runAllBtn) t.runAllBtn.disabled = on
  t.stopBtn.disabled = !on
  t.tabEl.classList.toggle('running', on)
}

/** 사용자가 쓴 글을 실행한다. 되돌리기 어려운 문장이면 먼저 묻는다. 취소하면 null */
async function execute(source, session, sql) {
  let r = await call('db.execute', { source, sql, session })
  if (r.error && r.error.confirm) {
    if (!(await confirmRun(r.error.confirm.words, sql))) return null
    r = await call('db.execute', { source, sql, session, confirmed: true })
  }
  return r
}

const RISK_TEXT = {
  DROP: 'DROP deletes the object for good.',
  TRUNCATE: 'TRUNCATE deletes every row of the table.',
  'DELETE (no WHERE)': 'DELETE without WHERE deletes every row.',
  'UPDATE (no WHERE)': 'UPDATE without WHERE changes every row.',
}
/** 되돌리기 어려운 실행을 묻는 창 */
function confirmRun(words, sql) {
  return confirmAsk(tr('This can’t be undone. Run it?'), words.map((w) => tr(RISK_TEXT[w] || w)).join(' '), tr('Run'), sql.length > 1200 ? `${sql.slice(0, 1200)}\n…` : sql)
}
/** 묻는 창: 제목, 글, 누를 단추 이름, (있으면) SQL */
function confirmAsk(title, text, ok, sql) {
  return new Promise((resolve) => {
    const dlg = $('confirm-dlg')
    $('confirm-title').textContent = title
    $('confirm-text').textContent = text
    $('confirm-ok').textContent = ok
    $('confirm-sql').hidden = !sql
    $('confirm-sql').textContent = sql || ''
    const done = (yes) => {
      $('confirm-ok').onclick = null
      $('confirm-cancel').onclick = null
      dlg.onclose = null
      if (dlg.open) dlg.close()
      resolve(yes)
    }
    $('confirm-ok').onclick = () => done(true)
    $('confirm-cancel').onclick = () => done(false)
    dlg.onclose = () => done(false)
    dlg.showModal()
    $('confirm-cancel').focus()
  })
}
$('confirm-form').addEventListener('submit', (e) => e.preventDefault())

/** 구조를 바꾸는 글이면 실행 뒤 객체 목록을 다시 읽는다 */
const changesSchema = (sql) => /\b(CREATE|ALTER|DROP|RENAME|SP_RENAME)\b/i.test(sql)

/** mode: 'current'(고른 글, 없으면 커서가 있는 문장) 또는 'all'(전체, 고른 글이 있으면 그것) */
async function run(t, mode = 'current') {
  if (t.running) return
  const sql = t.editor.selectedText() || (mode === 'all' ? t.editor.text() : t.editor.statementAt())
  if (!sql.trim()) return
  setRunning(t, true)
  t.results.textContent = ''
  t.results.appendChild(el('div', 'msg', tr('Running…')))
  const started = Date.now()
  try {
    const r = await execute(t.source, t.session, sql)
    if (!r) {
      t.results.textContent = ''
      t.results.appendChild(el('div', 'msg', tr('Not run.')))
      return
    }
    renderResult(t, r)
    if (!r.error && changesSchema(sql) && t.source === state.source) void loadObjects(true)
  } catch (e) {
    t.results.textContent = ''
    t.results.appendChild(el('div', 'error', errText(e)))
    status(t, tr('{ms} ms', { ms: Date.now() - started }))
  } finally {
    setRunning(t, false)
  }
}

async function stop(t) {
  try {
    await call('db.cancel', { source: t.source, session: t.session })
  } catch (e) {
    toast(errText(e))
  }
}

async function resetSession(t) {
  try {
    await call('db.reset', { source: t.source, session: t.session })
    toast(tr('Started a new session. Temporary tables were dropped.'))
  } catch (e) {
    toast(errText(e))
  }
}

const BLOCK_TEXT = {
  keyword: 'Blocked: only queries run on this data source. INSERT, UPDATE, DELETE, CREATE, DROP and the like work only on temporary tables.',
  into: 'Blocked: data can go only into a temporary table. In PostgreSQL and MySQL, create the temporary table with its columns first, then fill it with INSERT … SELECT.',
  start: 'Blocked: this statement isn’t a query.',
  proc: 'Blocked: this procedure isn’t checked for this data source. Check it in the procedure list first (PostgreSQL needs schema.name).',
  procTool: 'Blocked: procedures are run with the run-procedure tool.',
  database: 'Blocked: this names another database on the server. The AI reads only this data source’s database.',
  func: 'Blocked: this function isn’t checked for the AI on this data source.',
  set: 'Blocked: this setting can’t be changed here.',
  function: 'Blocked: this function reaches outside the query (files, other connections or server settings).',
  comment: 'Blocked: MySQL executable comments (/*! … */) aren’t allowed.',
  empty: 'There is nothing to run.',
  parse: 'Blocked: the SQL couldn’t be read. Check for an unclosed quote or comment.',
  influx: 'Blocked: only reading queries run on this InfluxDB data source (InfluxQL SELECT and SHOW without INTO; Flux without to(), outside imports or host and token arguments).',
}

function renderResult(t, r) {
  t.result = r
  const box = t.results
  box.textContent = ''
  if (r.error) {
    const blocked = !!r.error.blocked
    const e = el('div', blocked ? 'error blocked' : 'error')
    e.dataset.testid = blocked ? 'db-blocked' : 'db-error'
    const where = r.count > 1 ? tr('Statement {n}: ', { n: r.error.statement }) : ''
    const word = blocked && r.error.blocked.word ? ` (${r.error.blocked.word})` : ''
    const text = blocked ? tr(BLOCK_TEXT[r.error.blocked.reason] || BLOCK_TEXT.parse) + word : r.error.timeout ? tr('Stopped: the time limit passed.') : r.error.cancelled ? tr('Stopped.') : r.error.message
    e.textContent = `${where}${text}${r.error.dbCode && !blocked ? ` [${r.error.dbCode}]` : ''}`
    box.appendChild(e)
  }
  const sets = r.sets.filter((s) => s.columns.length)
  const affected = r.sets.filter((s) => !s.columns.length && typeof s.affected === 'number')
  let pick = 0
  const grid = el('div', 'grid')
  grid.dataset.testid = 'db-grid'
  const tabs = el('div', 'rtabs')
  const draw = () => {
    for (const [i, b] of [...tabs.children].entries()) b.classList.toggle('on', i === pick)
    drawGrid(grid, sets[pick])
    stat()
  }
  if (sets.length > 1)
    sets.forEach((s, i) => {
      const b = el('span', 'rtab', tr('Result {n} ({rows})', { n: i + 1, rows: s.total }))
      b.addEventListener('click', () => {
        pick = i
        draw()
      })
      tabs.appendChild(b)
    })
  if (sets.length > 1) box.appendChild(tabs)
  if (sets.length) box.appendChild(grid)
  else if (!r.error) box.appendChild(el('div', 'msg', affected.length ? tr('Done. {n} rows affected.', { n: affected.reduce((a, s) => a + s.affected, 0) }) : tr('Done. No rows returned.')))
  const bar = el('div', 'status')
  bar.dataset.testid = 'db-status'
  const stat = () => {
    bar.textContent = ''
    const s = sets[pick]
    const parts = []
    if (s) parts.push(s.truncated ? tr('Showing {shown} of {total} rows', { shown: s.rows.length, total: s.total >= 100000 ? `${s.total}+` : s.total }) : tr('{n} rows', { n: s.total }))
    if (r.count > 1) parts.push(tr('{done} of {count} statements', { done: r.done, count: r.count }))
    parts.push(tr('{ms} ms', { ms: r.ms }))
    bar.appendChild(el('span', 'grow', parts.join(' · ')))
    if (s) bar.appendChild(iconButton('copy', 'Copy as tab-separated text', () => copyText(tsv(s))))
  }
  box.appendChild(bar)
  if (sets.length) draw()
  else stat()
}

function status(t, text) {
  const bar = el('div', 'status', text)
  t.results.appendChild(bar)
}

const cellText = (v) => (v === null ? 'NULL' : typeof v === 'string' ? v : String(v))
const tsv = (s) => [s.columns.join('\t'), ...s.rows.map((r) => r.map((v) => (v === null ? '' : cellText(v).replace(/[\t\n\r]/g, ' '))).join('\t'))].join('\n')

function drawGrid(grid, s) {
  grid.textContent = ''
  if (!s) return
  const table = el('table')
  const head = el('tr')
  head.appendChild(el('th', 'rn', '#'))
  for (const c of s.columns) head.appendChild(el('th', '', c))
  const thead = el('thead')
  thead.appendChild(head)
  table.appendChild(thead)
  const body = el('tbody')
  s.rows.forEach((r, i) => {
    const tr2 = el('tr')
    tr2.appendChild(el('td', 'rn', String(i + 1)))
    for (const v of r) {
      const td = el('td', v === null ? 'null' : typeof v === 'number' ? 'n' : '', cellText(v))
      if (typeof v === 'string' && v.length > 60) td.title = v.slice(0, 2000)
      tr2.appendChild(td)
    }
    body.appendChild(tr2)
  })
  table.appendChild(body)
  let selected = null
  table.addEventListener('click', (e) => {
    const td = e.target.closest('td')
    if (!td || td.classList.contains('rn')) return
    if (selected) selected.classList.remove('sel')
    selected = td
    td.classList.add('sel')
    grid.focus()
  })
  grid.tabIndex = 0
  grid.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'c' && selected) {
      e.preventDefault()
      copyText(selected.classList.contains('null') ? '' : selected.textContent)
    }
  })
  grid.appendChild(table)
}

// ---------------- 크기 바꾸기 ----------------
function dragRows(handle, results, pane) {
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault()
    const startY = e.clientY
    const startH = results.getBoundingClientRect().height
    const max = pane.getBoundingClientRect().height - 120
    const move = (ev) => (results.style.height = `${Math.max(60, Math.min(max, startH - (ev.clientY - startY)))}px`)
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  })
}
$('divider').addEventListener('mousedown', (e) => {
  e.preventDefault()
  const side = $('side')
  const startX = e.clientX
  const startW = side.getBoundingClientRect().width
  const move = (ev) => (side.style.width = `${Math.max(180, Math.min(window.innerWidth * 0.6, startW + ev.clientX - startX))}px`)
  const up = () => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
})

// ---------------- 데이터 소스 설정 창 ----------------
const PORTS = { postgres: 5432, mysql: 3306, mssql: 1433, influx1: 8086, influx2: 8086 }
let editing = null
let deleteArmed = false
const form = $('source-form')
const f = (name) => form.elements.namedItem(name)

function syncForm() {
  const kind = f('kind').value
  f('port').placeholder = String(PORTS[kind])
  $('instance-field').hidden = kind !== 'mssql'
  // InfluxDB 2.x: 계정 칸은 조직, 암호 칸은 API 토큰, 데이터베이스 칸은 기본 버킷(비워도 된다)
  const v2 = kind === 'influx2'
  const influx = kind === 'influx1' || v2
  $('f-user-label').textContent = tr(v2 ? 'Organization' : 'User')
  $('f-password-label').textContent = tr(v2 ? 'API token' : 'Password')
  $('f-database-label').textContent = tr(v2 ? 'Bucket (optional)' : influx ? 'Database (optional)' : 'Database')
  $('db-list-btn').textContent = tr(v2 ? 'Show buckets' : 'Show databases')
  f('database').required = !influx
  $('influx-note').hidden = !influx
  $('influx-note').textContent = v2
    ? tr('Use an API token that can only read buckets: InfluxDB 2.x can’t make a query read-only on its side. Krillspace blocks Flux that writes (to(), wideTo()) or reaches outside, but a read-only token is the sure way.')
    : influx
      ? tr('Queries from the AI and plugins run as InfluxQL SELECT and SHOW only, sent so that the server refuses anything that writes.')
      : ''
  $('ca-field').hidden = f('ssl').value !== 'verify'
  $('ssh-fields').hidden = !f('useSsh').checked
  const key = f('sshAuth').value === 'key'
  $('ssh-key-field').hidden = !key
  $('ssh-phrase-field').hidden = !key
  $('ssh-pass-field').hidden = key
}
for (const n of ['kind', 'ssl', 'useSsh', 'sshAuth']) f(n).addEventListener('change', syncForm)
// 새로 더할 때 InfluxDB를 고르면 암호화를 끈 것으로(InfluxDB는 http가 기본이다)
f('kind').addEventListener('change', () => {
  if (!editing && (f('kind').value === 'influx1' || f('kind').value === 'influx2') && f('ssl').value === 'require') {
    f('ssl').value = 'off'
    syncForm()
  }
})

function openSource(s) {
  editing = s || null
  deleteArmed = false
  form.reset()
  $('source-title').textContent = s ? tr('Data source settings') : tr('Add a data source')
  $('source-delete').hidden = !s
  $('source-delete').textContent = tr('Delete')
  $('test-out').hidden = true
  f('name').value = s ? s.name : ''
  f('kind').value = s ? s.kind : 'postgres'
  f('host').value = s ? s.host : ''
  f('port').value = s && s.port !== PORTS[s.kind] ? String(s.port) : ''
  f('instance').value = (s && s.instance) || ''
  f('database').value = s ? s.database : ''
  $('db-pick').hidden = true
  $('db-pick').textContent = ''
  const fs = f('folder')
  fs.textContent = ''
  const top = el('option', '', tr('(Top level)'))
  top.value = ''
  fs.appendChild(top)
  for (const p of state.folders) {
    const o = el('option', '', p.split('/').join(' › '))
    o.value = p
    fs.appendChild(o)
  }
  // 고칠 때는 그 데이터 소스의 폴더, 폴더 줄의 +로 더할 때는 그 폴더, 위의 +는 맨 위
  fs.value = s ? s.folder || '' : state.addTo || ''
  f('user').value = s ? s.user : ''
  f('password').value = ''
  f('password').placeholder = s && s.hasPassword ? tr('Saved. Leave empty to keep it.') : ''
  f('ssl').value = s ? s.ssl : 'require'
  f('sslCa').value = ''
  f('sslCa').placeholder = s && s.hasSslCa ? tr('Saved. Leave empty to keep it.') : ''
  f('useSsh').checked = !!(s && s.ssh)
  f('sshHost').value = (s && s.ssh && s.ssh.host) || ''
  f('sshPort').value = String((s && s.ssh && s.ssh.port) || 22)
  f('sshUser').value = (s && s.ssh && s.ssh.user) || ''
  f('sshAuth').value = (s && s.ssh && s.ssh.auth) || 'key'
  f('sshKeyPath').value = (s && s.ssh && s.ssh.keyPath) || ''
  f('sshPassword').placeholder = s && s.hasSshPassword ? tr('Saved. Leave empty to keep it.') : ''
  f('sshPassphrase').placeholder = s && s.hasSshPassphrase ? tr('Saved. Leave empty to keep it.') : tr('If the key has one')
  $('ssh-hostkey').textContent = s && s.ssh && s.ssh.hostKey ? tr('Server key remembered: SHA256:{key}', { key: s.ssh.hostKey }) : ''
  f('aiRows').value = String(s ? s.aiRows : 200)
  f('timeoutSec').value = String(s ? s.timeoutSec : 60)
  syncForm()
  $('source-dlg').showModal()
  f('name').focus()
}

function gather() {
  const num = (n) => {
    const v = f(n).value.trim()
    return v ? Number(v) : undefined
  }
  const pw = (n) => (f(n).value ? f(n).value : undefined)
  const out = {
    ...(editing ? { id: editing.id } : {}),
    name: f('name').value.trim(),
    kind: f('kind').value,
    host: f('host').value.trim(),
    ...(num('port') ? { port: num('port') } : {}),
    ...(f('kind').value === 'mssql' && f('instance').value.trim() ? { instance: f('instance').value.trim() } : {}),
    database: f('database').value.trim(),
    folder: f('folder').value,
    user: f('user').value.trim(),
    ...(pw('password') !== undefined ? { password: pw('password') } : {}),
    ssl: f('ssl').value,
    ...(f('ssl').value === 'verify' && f('sslCa').value.trim() ? { sslCa: f('sslCa').value } : {}),
    aiRows: num('aiRows') || 200,
    timeoutSec: num('timeoutSec') || 60,
  }
  if (f('useSsh').checked) {
    out.ssh = {
      host: f('sshHost').value.trim(),
      port: num('sshPort') || 22,
      user: f('sshUser').value.trim(),
      auth: f('sshAuth').value,
      ...(f('sshAuth').value === 'key' && f('sshKeyPath').value.trim() ? { keyPath: f('sshKeyPath').value.trim() } : {}),
      ...(f('sshAuth').value === 'password' && pw('sshPassword') !== undefined ? { password: pw('sshPassword') } : {}),
      ...(f('sshAuth').value === 'key' && pw('sshPassphrase') !== undefined ? { passphrase: pw('sshPassphrase') } : {}),
    }
  } else if (editing && editing.ssh) out.ssh = null
  return out
}

function testNote(kind, text) {
  const n = $('test-out')
  n.className = `note ${kind}`
  n.textContent = text
  n.hidden = false
}

$('source-test').addEventListener('click', async () => {
  const input = gather()
  if (!input.name) input.name = 'test'
  testNote('', tr('Connecting…'))
  try {
    const r = await call('db.test', input)
    if (!r.ok) return testNote('bad', `${r.hostKeyChanged ? tr("The SSH server's key has changed since the first connection. Check with the server's administrator.") : tr("Couldn't connect.")}\n${r.message}${r.dbCode ? ` [${r.dbCode}]` : ''}`)
    const lines = [tr('Connected in {ms} ms.', { ms: r.ms }), r.version]
    if (r.writable) {
      testNote('warn', [...lines, tr('This account can change data. Krillspace blocks such statements, but an account that can only read is safer.')].join('\n'))
    } else testNote('ok', lines.join('\n'))
  } catch (e) {
    testNote('bad', errText(e))
  }
})

// 플러그인 화면은 격리 프레임(sandbox="allow-scripts")이라 양식 제출(submit)이 일어나지 않는다. 단추와 Enter로 직접 저장한다
form.addEventListener('submit', (e) => e.preventDefault())
form.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type !== 'checkbox' && !e.isComposing) (e.preventDefault(), void saveSource())
})
$('source-save').addEventListener('click', () => void saveSource())

// 데이터베이스 목록: 넣은 접속 정보로 서버에 붙어 고를 수 있는 데이터베이스를 보여 준다
$('db-list-btn').addEventListener('click', async () => {
  const input = gather()
  if (!input.host) return testNote('bad', tr('Enter the host first.'))
  if (!input.name) input.name = 'list'
  testNote('', tr('Connecting…'))
  const pick = $('db-pick')
  try {
    const r = await call('db.databases', input)
    if (!r.ok) return testNote('bad', `${tr("Couldn't connect.")}\n${r.message}${r.dbCode ? ` [${r.dbCode}]` : ''}`)
    $('test-out').hidden = true
    pick.textContent = ''
    const head = el('option', '', r.databases.length ? tr('Pick a database ({n})', { n: r.databases.length }) : tr('No databases this account can open.'))
    head.value = ''
    pick.appendChild(head)
    for (const n of r.databases) {
      const o = el('option', '', n)
      o.value = n
      pick.appendChild(o)
    }
    pick.value = r.databases.includes(f('database').value.trim()) ? f('database').value.trim() : ''
    pick.hidden = false
    pick.focus()
  } catch (e) {
    testNote('bad', errText(e))
  }
})
$('db-pick').addEventListener('change', () => {
  if ($('db-pick').value) f('database').value = $('db-pick').value
})
async function saveSource() {
  const input = gather()
  const influx = input.kind === 'influx1' || input.kind === 'influx2'
  if (!input.name || !input.host || (!input.database && !influx)) return testNote('bad', tr(influx ? 'Enter a name and a host.' : 'Enter a name, a host and a database.'))
  if (input.kind === 'influx2' && !input.user) return testNote('bad', tr('Enter the organization.'))
  if (input.ssh && (!input.ssh.host || !input.ssh.user)) return testNote('bad', tr('Enter the SSH host and user.'))
  try {
    const v = await call('db.saveSource', input)
    $('source-dlg').close()
    await loadSources(v.id)
    if (editing) await loadObjects(true)
  } catch (err) {
    testNote('bad', errText(err))
  }
}
$('source-cancel').addEventListener('click', () => $('source-dlg').close())
$('source-delete').addEventListener('click', async () => {
  if (!editing) return
  if (!deleteArmed) {
    deleteArmed = true
    $('source-delete').textContent = tr('Delete for real?')
    return
  }
  try {
    await call('db.removeSource', { source: editing.id })
    for (const t of [...state.tabs]) if (t.source === editing.id) {
      t.editor.destroy()
      t.tabEl.remove()
      t.pane.remove()
      state.tabs.splice(state.tabs.indexOf(t), 1)
    }
    $('source-dlg').close()
    state.source = ''
    await loadSources()
  } catch (err) {
    testNote('bad', errText(err))
  }
})

// ---------------- AI가 실행할 수 있는 프로시저·함수 체크 창 ----------------
// 스키마 > 프로시저/함수 묶음마다 체크 칸이 있어 한 번에 고른다. 맨 위의 "보이는 것 모두"는 거르기에 맞는 것 전부
let procChecks = new Map()
const runnable = (o) => o.type === 'procedure' || o.type === 'function'
const keyOf = (o) => `${o.schema}.${o.name}`.toLowerCase()
function shownRoutines() {
  const filter = $('procs-filter').value.trim().toLowerCase()
  return state.objects.filter((o) => runnable(o) && (!filter || keyOf(o).includes(filter)))
}
/** 묶음 체크 칸: 모두면 체크, 일부면 반쯤 */
function groupBox(items, testid) {
  const cb = el('input')
  cb.type = 'checkbox'
  if (testid) cb.dataset.testid = testid
  const sync = () => {
    const n = items.filter((o) => procChecks.get(keyOf(o))).length
    cb.checked = n > 0 && n === items.length
    cb.indeterminate = n > 0 && n < items.length
  }
  sync()
  cb.addEventListener('change', () => {
    for (const o of items) procChecks.set(keyOf(o), cb.checked)
    renderProcs()
  })
  cb.addEventListener('click', (e) => e.stopPropagation())
  return cb
}
function renderProcs() {
  const list = $('procs-list')
  const scroll = list.scrollTop
  list.textContent = ''
  const all = state.objects.filter(runnable)
  if (!all.length) list.appendChild(el('div', 'msg', tr('This database has no procedures or functions.')))
  const shown = shownRoutines()
  const schemas = new Map()
  for (const o of shown) {
    if (!schemas.has(o.schema)) schemas.set(o.schema, [])
    schemas.get(o.schema).push(o)
  }
  for (const [schema, items] of schemas) {
    const box = el('div', 'pgroup')
    const head = el('label', 'phead')
    head.appendChild(groupBox(items, 'db-procs-schema'))
    head.appendChild(icon('schema'))
    head.appendChild(el('strong', '', schema))
    head.appendChild(el('span', 'count', String(items.length)))
    box.appendChild(head)
    for (const type of ['procedure', 'function']) {
      const kids = items.filter((o) => o.type === type)
      if (!kids.length) continue
      const sub = el('label', 'psub')
      sub.appendChild(groupBox(kids, `db-procs-${type}s`))
      sub.appendChild(el('span', '', tr(TYPE_LABEL[type])))
      sub.appendChild(el('span', 'count', String(kids.length)))
      box.appendChild(sub)
      for (const o of kids) {
        const label = el('label', 'pitem')
        const cb = el('input')
        cb.type = 'checkbox'
        cb.checked = !!procChecks.get(keyOf(o))
        cb.dataset.key = keyOf(o)
        cb.addEventListener('change', () => {
          procChecks.set(keyOf(o), cb.checked)
          renderProcs()
        })
        label.appendChild(cb)
        label.appendChild(icon(o.type))
        label.appendChild(el('span', 'name', o.name))
        if (o.args) label.appendChild(el('span', 'args', `(${o.args})`))
        label.appendChild(el('span', 'grow'))
        label.appendChild(
          iconButton('doc', 'Show the definition', () => {
            $('procs-dlg').close()
            void openDefinition(o)
          }),
        )
        box.appendChild(label)
      }
    }
    list.appendChild(box)
  }
  if (all.length && !shown.length) list.appendChild(el('div', 'msg', tr('Nothing matches.')))
  const allBox = $('procs-all')
  const n = shown.filter((o) => procChecks.get(keyOf(o))).length
  allBox.checked = shown.length > 0 && n === shown.length
  allBox.indeterminate = n > 0 && n < shown.length
  const total = all.filter((o) => procChecks.get(keyOf(o))).length
  $('procs-count').textContent = tr('{n} of {total} checked', { n: total, total: all.length })
  list.scrollTop = scroll
}
function openProcs() {
  const s = cur()
  if (!s) return
  procChecks = new Map(s.procs.map((p) => [p, true]))
  $('procs-filter').value = ''
  renderProcs()
  $('procs-dlg').showModal()
}
$('procs-filter').addEventListener('input', renderProcs)
$('procs-all').addEventListener('change', () => {
  for (const o of shownRoutines()) procChecks.set(keyOf(o), $('procs-all').checked)
  renderProcs()
})
$('procs-cancel').addEventListener('click', () => $('procs-dlg').close())
$('procs-form').addEventListener('submit', (e) => e.preventDefault())
$('procs-save').addEventListener('click', async () => {
  const s = cur()
  if (!s) return
  try {
    // 지금 목록에 없는(지워진) 것은 빼고 저장한다
    const known = new Set(state.objects.filter(runnable).map(keyOf))
    const r = await call('db.setProcedures', { source: s.id, procs: [...procChecks].filter(([k, v]) => v && known.has(k)).map(([k]) => k) })
    s.procs = r.procs
    $('procs-dlg').close()
    renderTree()
    toast(tr('The AI may run {n} procedures and functions.', { n: r.procs.length }))
  } catch (err) {
    toast(errText(err))
  }
})

// ---------------- 시작 ----------------
async function boot() {
  await I18N.load(call)
  I18N.translatePage(document.body)
  setIcon($('add'), 'plus')
  setIcon($('new-folder'), 'newFolder')
  setIcon($('find'), 'search')
  dropTarget($('explorer'), '')
  try {
    const last = await recall('last')
    const open = await recall('openFolders')
    if (Array.isArray(open)) state.open = new Set(open.filter((x) => typeof x === 'string'))
    // 지난번에 탭을 열어 두었던 데이터 소스들의 탭을 되살린다(고른 것은 loadSources가 연다)
    const others = last && Array.isArray(last.open) ? last.open.filter((x) => typeof x === 'string' && x !== last.source) : []
    await loadSources(last && last.source)
    for (const id of others) if (srcOf(id) && !state.tabs.some((t) => t.source === id)) await restoreTabs(id, false, true)
    const saved = await recall('layout')
    if (saved) applyLayout(saved)
  } catch (e) {
    $('empty').hidden = false
    $('empty').appendChild(el('div', 'error', errText(e)))
  }
}

$('new-folder').addEventListener('click', () => startNewFolder(''))
$('add').addEventListener('click', () => ((state.addTo = ''), openSource(null)))
$('empty-add').addEventListener('click', () => ((state.addTo = ''), openSource(null)))
// 위 칸: 이름 거르기(데이터 소스·폴더와 고른 데이터 소스의 객체). 글자 찾기는 찾기 탭에서
let filterTimer = 0
$('filter').addEventListener('input', () => {
  clearTimeout(filterTimer)
  // 거르는 글이 바뀌면 맨 위부터 보인다
  filterTimer = setTimeout(() => (renderExplorer(), ($('explorer').scrollTop = 0)), 120)
})
$('filter').addEventListener('keydown', (e) => {
  if (e.isComposing) return
  if (e.key === 'Escape' && $('filter').value) {
    e.preventDefault()
    $('filter').value = ''
    renderExplorer()
    const on = $('explorer').querySelector('.src-row.source.on')
    if (on) on.scrollIntoView({ block: 'nearest' })
  }
})
$('find').addEventListener('click', () => openFind())
// Cmd/Ctrl+Shift+F: 찾기 탭(편집기 안에서도)
document.addEventListener(
  'keydown',
  (e) => {
    // Cmd/Ctrl+S: 보던 쿼리 탭을 저장한 쿼리로
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault()
      e.stopPropagation()
      const t = state.tabs.find((x) => x.id === state.active && x.kind === 'sql')
      if (t && !$('save-dlg').open) openSaveDlg(t)
      return
    }
    // 탭 옮기기: Ctrl+PageDown/PageUp, Cmd/Ctrl+Shift+]/[(앱과 같음, 키 자리로 받음). Cmd/Ctrl+W는 앱 메뉴가 받아 넘겨준다
    if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.key === 'PageDown' || e.key === 'PageUp')) {
      e.preventDefault()
      e.stopPropagation()
      return tabKey(e.key === 'PageDown' ? 'next' : 'prev')
    }
    const mod = /Mac/.test(navigator.platform) ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
    if (mod && e.shiftKey && !e.altKey && (e.code === 'BracketRight' || e.code === 'BracketLeft')) {
      e.preventDefault()
      e.stopPropagation()
      return tabKey(e.code === 'BracketRight' ? 'next' : 'prev')
    }
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault()
      e.stopPropagation()
      const t = state.tabs.find((x) => x.id === state.active && x.kind === 'sql')
      const sel = t ? t.editor.selectedText().trim() : ''
      openFind(sel && sel.length <= 200 && !sel.includes('\n') ? sel : undefined)
    }
  },
  true,
)

let booted = false
window.addEventListener('message', (e) => {
  const m = e.data
  if (!m || m.krillspacePlugin !== 1) return
  if (m.type === 'result') {
    const w = waiting.get(m.id)
    waiting.delete(m.id)
    if (w) (m.ok ? w.resolve(m.value) : w.reject(m.error))
  } else if (m.type === 'init') {
    if (booted) return
    booted = true
    void boot()
  } else if (m.type === 'dbTab' && ['next', 'prev', 'close'].includes(m.action)) {
    // 앱 메뉴의 단축키(다음·이전 탭, 탭 닫기)를 DB 탭을 볼 때 넘겨받는다
    tabKey(m.action)
  } else if (m.type === 'dbInsert' && typeof m.sql === 'string') {
    // 앱의 AI 칸에서 보낸 SQL: 새 탭에 넣는다(실행은 사람이 누른다)
    const t = newSqlTab(m.sql.slice(0, 200000), tr('From AI'))
    if (t) toast(tr('Put the AI’s SQL in a new tab. Press Run to run it.'))
  }
})

parent.postMessage({ krillspacePlugin: 1, type: 'ready' }, '*')
