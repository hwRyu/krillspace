// 업무 > 플러그인 > Databases 창(projectSettings 자리). 이 업무의 AI가 쓸 데이터 소스를 고른다.
// 고른 것은 앱 본체가 지킨다(db.setProjectSources → 작업 탭·터미널의 AI가 다른 데이터 소스를 부르면 DB-0013).
// "모든 데이터 소스"는 고르지 않음(null)으로 저장한다: 나중에 더한 데이터 소스도 쓴다.
/* global I18N, tr */
'use strict'

const $ = (id) => document.getElementById(id)
const el = (tag, cls, text) => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

let seq = 0
const waiting = new Map()
const post = (m) => parent.postMessage({ krillspacePlugin: 1, ...m }, '*')
const call = (command, args) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    waiting.set(id, { resolve, reject })
    post({ type: 'call', id, command, args: args || {} })
  })
const errText = (e) => `${(e && e.message) || tr('Something went wrong.')}${e && e.code ? ` (${e.code})` : ''}`

const state = { project: '', sources: [], folders: [], chosen: new Set(), all: true }

// app.js와 같은 선 아이콘(폴더·데이터 소스)
const PATHS = { folder: ['M3 6h6l2 2h10v11H3z'], db: ['M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z', 'M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6', 'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3'] }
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

function note(kind, text) {
  const n = $('project-out')
  n.className = `note ${kind}`
  n.textContent = text
  n.hidden = !text
}

function setMode(all) {
  state.all = all
  for (const r of document.querySelectorAll('input[name=mode]')) r.checked = r.value === (all ? 'all' : 'some')
  for (const c of $('project-tree').querySelectorAll('input[type=checkbox]')) c.disabled = all
  $('project-tree').classList.toggle('off', all)
}

/** 폴더 → 데이터 소스 나무(체크 상자). 폴더를 체크하면 그 안의 것이 다 바뀐다 */
function render() {
  const box = $('project-tree')
  box.textContent = ''
  if (!state.sources.length) {
    box.appendChild(el('div', 'msg', tr('There are no data sources yet. Add them in the Databases tab first.')))
    return
  }
  const parentOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
  const leafOf = (p) => p.slice(p.lastIndexOf('/') + 1)
  const inside = (p) => state.sources.filter((s) => s.folder && (s.folder === p || s.folder.startsWith(p + '/')))
  const walk = (folder, depth) => {
    for (const p of state.folders.filter((x) => parentOf(x) === folder)) {
      const list = inside(p)
      if (!list.length) continue
      const row = el('label', 'project-row folder')
      row.style.paddingLeft = `${depth * 16}px`
      const c = el('input')
      c.type = 'checkbox'
      const n = list.filter((s) => state.chosen.has(s.id)).length
      c.checked = n === list.length
      c.indeterminate = n > 0 && n < list.length
      c.addEventListener('change', () => {
        for (const s of list) c.checked ? state.chosen.add(s.id) : state.chosen.delete(s.id)
        render()
      })
      row.appendChild(c)
      row.appendChild(icon('folder'))
      row.appendChild(el('span', 'nm', leafOf(p)))
      row.appendChild(el('span', 'count', String(list.length)))
      box.appendChild(row)
      walk(p, depth + 1)
    }
    for (const s of state.sources.filter((x) => (x.folder || '') === folder).sort((a, b) => a.name.localeCompare(b.name))) {
      const row = el('label', 'project-row')
      row.style.paddingLeft = `${depth * 16}px`
      row.dataset.testid = 'db-project-source'
      row.dataset.id = s.id
      const c = el('input')
      c.type = 'checkbox'
      c.checked = state.chosen.has(s.id)
      c.addEventListener('change', () => {
        c.checked ? state.chosen.add(s.id) : state.chosen.delete(s.id)
        render()
      })
      row.appendChild(c)
      row.appendChild(icon('db'))
      row.appendChild(el('span', 'nm', s.name))
      row.appendChild(el('span', 'sub', `${s.kind} · ${s.database}`))
      box.appendChild(row)
    }
  }
  walk('', 0)
  setMode(state.all)
}

async function boot(project) {
  await I18N.load(call)
  I18N.translatePage(document.body)
  state.project = project
  try {
    const [sources, folders, mine] = await Promise.all([call('db.sources', {}), call('db.folders', {}), call('db.projectSources', { project })])
    state.sources = sources
    state.folders = folders
    state.all = mine.sources === null
    state.chosen = new Set(mine.sources === null ? sources.map((s) => s.id) : mine.sources)
    render()
    setMode(state.all)
  } catch (e) {
    note('bad', errText(e))
  }
}

for (const r of document.querySelectorAll('input[name=mode]')) r.addEventListener('change', () => setMode(r.value === 'all'))
$('project-cancel').addEventListener('click', () => post({ type: 'close' }))
$('project-save').addEventListener('click', async () => {
  if (!state.project) return
  if (!state.all && !state.chosen.size) return note('bad', tr('Check at least one data source, or choose all.'))
  try {
    await call('db.setProjectSources', { project: state.project, sources: state.all ? null : [...state.chosen] })
    post({ type: 'close' })
  } catch (e) {
    note('bad', errText(e))
  }
})

let booted = false
window.addEventListener('message', (e) => {
  const m = e.data
  if (!m || m.krillspacePlugin !== 1) return
  if (m.type === 'result') {
    const w = waiting.get(m.id)
    waiting.delete(m.id)
    if (w) (m.ok ? w.resolve(m.value) : w.reject(m.error))
  } else if (m.type === 'init' && !booted) {
    booted = true
    const project = m.context && typeof m.context.project === 'string' ? m.context.project : ''
    void boot(project)
  }
})

post({ type: 'ready' })
