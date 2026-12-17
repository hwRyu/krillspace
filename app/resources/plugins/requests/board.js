// 요청 현황판의 화면. 채널 탭 자리의 격리 프레임에서 돈다. 앱과는 postMessage로만 말한다.
// 그 채널의 요청(응답 단추가 달린 양식 메시지)을 chat.requests로 읽어 상태별로 보인다. 읽기만 한다: 응답은 메시지에서 한다.
// 양식 제목·항목·이름은 남이 쓴 글이라 모두 textContent로만 그린다.
/* global I18N, tr */
'use strict'

const LIMIT = 200
const $ = (id) => document.getElementById(id)
const el = (tag, cls, text) => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

let seq = 0
const waiting = new Map()
const call = (command, args) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    waiting.set(id, { resolve, reject })
    parent.postMessage({ krillspacePlugin: 1, type: 'call', id, command, args: args || {} }, '*')
  })

// filter: 고른 보기. 처음에는 나를 기다리는 것이 있으면 그것, 없으면 대기를 보인다(사용자가 고른 뒤에는 그대로 둔다)
const state = { ws: '', channel: '', filter: '', picked: false, data: null, loading: false, again: false }

function say(text, kind) {
  $('status').textContent = text || ''
  $('status').className = kind || ''
}
const fail = (e) => say(`${(e && e.message) || tr('Something went wrong.')}${e && e.code ? ` (${e.code})` : ''}`, 'error')
const show = (view) => {
  for (const v of ['need', 'closed', 'board']) $(v).hidden = v !== view
}

const when = (ms) => new Intl.DateTimeFormat(I18N.locale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ms))
function age(ms) {
  const min = Math.max(1, Math.floor((Date.now() - ms) / 60000))
  if (min < 60) return tr('{n} min', { n: min })
  if (min < 60 * 24) return tr('{n} hr', { n: Math.floor(min / 60) })
  return tr('{n} d', { n: Math.floor(min / (60 * 24)) })
}

/** 채운 값 하나를 글로(앱의 양식 카드와 같은 규칙) */
function valueText(f) {
  const v = f.value
  if (typeof v === 'boolean') return v ? '✓' : '-'
  if (f.type === 'person') return Array.isArray(f.names) && f.names.length ? f.names.map((n) => `@${n}`).join(', ') : '-'
  if (Array.isArray(v)) return v.length ? v.join(', ') : '-'
  if (v === '' || v === undefined || v === null) return '-'
  return f.type === 'datetime' ? String(v).replace('T', ' ') : String(v)
}
/** 요청의 내용 한 줄: 사람 항목을 뺀 앞의 두 항목 */
function summary(m) {
  if (!m.form) return (m.text || '').split('\n')[0]
  return m.form.fields
    .filter((f) => f.type !== 'person')
    .slice(0, 2)
    .map((f) => `${f.label}: ${valueText(f).replace(/\s+/g, ' ')}`)
    .join(' · ')
}

function row(m) {
  const f = m.flow
  const item = el('button', 'item')
  item.type = 'button'
  item.title = tr('Open the message')
  item.dataset.testid = 'rq-item'
  item.dataset.state = f.done ? 'done' : 'open'
  item.addEventListener('click', () => parent.postMessage({ krillspacePlugin: 1, type: 'open', link: m.link }, '*'))
  item.append(el('span', `pill ${f.done ? f.done.style || '' : 'wait'}`.trim(), f.done ? f.done.label : tr('Waiting')))
  const body = el('div', 'body')
  const head = el('div', 'head')
  head.append(el('span', 'title', (m.form && m.form.title) || tr('Request')))
  if (f.canPress) head.append(el('span', 'me', tr('My turn')))
  head.append(el('span', 'when', when(m.at)))
  body.append(head)
  const sum = summary(m)
  if (sum) body.append(el('div', 'line sum', sum))
  const who = f.who.map((w) => w.name || '?').join(', ')
  const from = who ? tr('From {name} → {who}', { name: m.authorName || '?', who }) : tr('From {name}', { name: m.authorName || '?' })
  body.append(el('div', 'line', f.done ? `${from} · ${tr('By {name} · {when}', { name: f.done.byName || '?', when: when(f.done.at) })}` : `${from} · ${tr('Waiting {age}', { age: age(m.at) })}`))
  item.append(body)
  return item
}

const EMPTY = { mine: 'Nothing is waiting for you.', open: 'Nothing is waiting.', done: 'Nothing is done yet.' }

function render() {
  const d = state.data
  if (!d) return
  const all = d.requests
  $('n-mine').textContent = String(d.mine)
  $('n-open').textContent = String(d.open)
  $('n-done').textContent = String(d.done)
  $('n-all').textContent = String(d.open + d.done)
  if (!state.picked) state.filter = d.mine > 0 ? 'mine' : d.open > 0 || d.done === 0 ? 'open' : 'all'
  for (const b of document.querySelectorAll('.filter')) {
    b.classList.toggle('on', b.dataset.state === state.filter)
    b.classList.toggle('hot', b.dataset.state === 'mine' && d.mine > 0)
    b.setAttribute('aria-pressed', String(b.dataset.state === state.filter))
  }
  const shown = all.filter((m) => (state.filter === 'mine' ? m.flow.canPress : state.filter === 'open' ? !m.flow.done : state.filter === 'done' ? !!m.flow.done : true))
  const list = $('list')
  list.textContent = ''
  if (!shown.length) list.append(el('p', 'empty', tr(all.length ? EMPTY[state.filter] || EMPTY.open : 'No requests here yet. Send a form with response buttons in this channel and it appears here.')))
  for (const m of shown) list.append(row(m))
  $('more').hidden = !d.more
}

async function load() {
  // 읽는 중에 또 바뀌면 끝난 뒤 한 번 더 읽는다
  if (state.loading) return void (state.again = true)
  state.loading = true
  try {
    state.data = await call('chat.requests', { ws: state.ws, channel: state.channel, limit: LIMIT })
    show('board')
    render()
    say('')
  } catch (e) {
    // 열어 주지 않은 워크스페이스
    if (e && e.code === 'PLUGIN-0015') show('closed')
    else fail(e)
  } finally {
    state.loading = false
    if (state.again) {
      state.again = false
      void load()
    }
  }
}

let timer = 0
function onEvent(e) {
  if (!e || e.name !== 'chat.changed' || e.ws !== state.ws || (e.channel && e.channel !== state.channel)) return
  clearTimeout(timer)
  timer = setTimeout(() => void load(), 300)
}

async function boot(m) {
  await I18N.load(call)
  document.documentElement.lang = I18N.lang()
  I18N.translatePage(document.body)
  const ctx = m.context || {}
  if (m.place !== 'channelTab' || !ctx.ws || !ctx.channel) return show('need')
  state.ws = ctx.ws
  state.channel = ctx.channel
  parent.postMessage({ krillspacePlugin: 1, type: 'subscribe', events: ['chat.changed'] }, '*')
  await load()
}

window.addEventListener('message', (e) => {
  const m = e.data
  if (!m || m.krillspacePlugin !== 1) return
  if (m.type === 'result') {
    const w = waiting.get(m.id)
    waiting.delete(m.id)
    if (w) (m.ok ? w.resolve(m.value) : w.reject(m.error))
  } else if (m.type === 'init') void boot(m)
  else if (m.type === 'event') onEvent(m.event)
})

for (const b of document.querySelectorAll('.filter'))
  b.addEventListener('click', () => {
    state.filter = b.dataset.state
    state.picked = true
    render()
  })
$('retry').addEventListener('click', () => void load())
// 대기 시간 표시가 묵지 않게 가끔 다시 그린다
setInterval(() => !$('board').hidden && render(), 60000)

parent.postMessage({ krillspacePlugin: 1, type: 'ready' }, '*')
