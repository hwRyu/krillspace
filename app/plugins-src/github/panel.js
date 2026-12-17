// GitHub 플러그인의 화면. 앱 화면의 격리 프레임에서 돈다. 앱과는 postMessage로만 말한다.
// GitHub에서 온 글(제목, 이름, 본문)은 모두 textContent로만 그린다. form의 submit은 없으므로 단추의 click으로 받는다.
/* global GH, I18N, tr */
'use strict'

const AUTH = 'github'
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
const own = async (name, args) => {
  // 코드 부분이 아직 뜨는 중이면(PLUGIN-0008) 조금 기다렸다 다시 부른다
  for (let i = 0; ; i++) {
    try {
      return await call(`plugin.github.${name}`, args)
    } catch (e) {
      if (!e || e.code !== 'PLUGIN-0008' || i >= 6) throw e
      await new Promise((r) => setTimeout(r, 800))
    }
  }
}

const SETUP = [
  'On GitHub, open Settings → Developer settings → OAuth Apps → New OAuth App.',
  'Use any homepage URL, and set "Authorization callback URL" to http://127.0.0.1/callback (any port is allowed for 127.0.0.1).',
  'Create the app, then "Generate a new client secret".',
  'Enter the client ID and client secret under "connection info" at the top of this screen. They\'re locked in this device\'s keychain and sent only to GitHub. Sign-in asks for the repo scope (private repositories included).',
]

// place: 이 화면이 놓인 자리. 'settings'는 플러그인 탭(연결 설정과 로그인), 'app'은 왼쪽 줄의 GitHub 탭(내 일 목록)
// client: 로그인에 쓸 클라이언트가 어디 것인가(앱이 쥐고 있고 값은 주지 않는다). none이면 사용자가 화면 위의 "연결 정보"에 넣어야 한다
const state = { client: 'none', signedIn: false, login: '', place: 'settings' }

function say(text, kind) {
  $('status').textContent = text || ''
  $('status').className = kind || ''
}
const fail = (e) => say(`${(e && e.message) || tr('Something went wrong.')}${e && e.code ? ` (${e.code})` : ''}`, 'error')

function show(view) {
  for (const v of ['setup', 'login', 'connected', 'need', 'work']) $(v).hidden = v !== view
  const app = state.place === 'app'
  $('logout').hidden = app || !state.signedIn
  $('refresh').hidden = !app
  $('account').textContent = state.signedIn ? (state.login ? tr('Signed in as {login}', { login: state.login }) : tr('Signed in')) : state.client !== 'none' ? tr('Not signed in') : tr('Not set up')
}

async function boot() {
  await I18N.load(call)
  document.documentElement.lang = I18N.lang()
  I18N.translatePage(document.body)
  const steps = $('setup-steps')
  steps.textContent = ''
  for (const s of SETUP) steps.append(el('li', '', tr(s)))
  await route()
}

async function route() {
  try {
    const st = await call('krillspace.oauth.status', { name: AUTH })
    state.client = (st && st.client) || 'none'
    state.signedIn = !!(st && st.signedIn)
  } catch (e) {
    fail(e)
  }
  if (state.place === 'app') {
    // 앱 탭에서는 목록만 보인다. 연결과 로그인은 플러그인 탭에서 한다
    if (state.client === 'none' || !state.signedIn) return show('need')
    show('work')
    return load()
  }
  // 클라이언트가 플러그인에 담겨 오지 않았고 사용자가 넣지도 않았으면 만드는 법을 보인다
  if (state.client === 'none') return show('setup')
  if (!state.signedIn) return show('login')
  try {
    const st = await own('status')
    state.login = (st && st.login) || ''
  } catch (e) {
    fail(e)
  }
  show('connected')
}

async function login() {
  try {
    await call('krillspace.oauth.login', {
      name: AUTH,
      // 클라이언트 ID와 보안 비밀은 앱이 넣는다(plugin.json의 oauth.github)
      config: { authorizeUrl: 'https://github.com/login/oauth/authorize', tokenUrl: 'https://github.com/login/oauth/access_token', scopes: ['repo', 'read:user'] },
    })
    say('')
    await route()
  } catch (e) {
    fail(e)
  }
}

async function logout() {
  try {
    await call('krillspace.oauth.logout', { name: AUTH })
    state.signedIn = false
    state.login = ''
    show('login')
  } catch (e) {
    fail(e)
  }
}

const when = (iso) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat(I18N.locale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d)
}

function render(box, items) {
  box.textContent = ''
  if (!items.length) return box.append(el('p', 'empty', tr('Nothing here.')))
  for (const i of items) {
    const row = el('div', 'item')
    row.dataset.testid = 'gh-item'
    const head = el('div', 'item-head')
    head.append(el('span', 'kind', i.kind === 'pr' ? 'PR' : '#'), el('span', 'title', i.title))
    if (i.draft) head.append(el('span', 'tag', tr('Draft')))
    const note = el('button', 'link', tr('Note'))
    note.title = tr('Make a note from this')
    note.dataset.testid = 'gh-note'
    note.addEventListener('click', () => void makeNote(i))
    head.append(note)
    row.append(head, el('div', 'meta', `${tr('{repo} · updated {when}', { repo: i.ref, when: when(i.updated) })} · ${i.author}`))
    box.append(row)
  }
}

async function load() {
  say(tr('Loading…'))
  try {
    const st = await own('status')
    state.login = (st && st.login) || ''
    show('work')
    const w = await own('myWork', { limit: 20 })
    render($('review'), w.review || [])
    render($('mine'), w.mine || [])
    render($('assigned'), w.assigned || [])
    say('')
  } catch (e) {
    fail(e)
  }
}

/** 이슈·PR로 노트를 만든다. 제목·저장소 이름은 밖에서 온 글이라 노트의 파일 이름에 넣지 않고(앱 로그에 남음) 본문에만 쓴다 */
async function makeNote(i) {
  try {
    const r = await own('item', { ref: i.ref, comments: 0 })
    const lines = [`# ${i.title}`, '', `- ${tr('Source: {link}', { link: `<${i.link}>` })}`, `- ${tr('Author: {name}', { name: i.author })}`, '', `## ${tr('Description')}`, '', (r.body || '').trim(), '', `## ${tr('Notes')}`, '', `## ${tr('Action items')}`, '', '- [ ] ', '']
    const d = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const title = tr('GitHub note {stamp}', { stamp: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}` })
    await call('note.create', { title, content: lines.join('\n') })
    say(tr('Created note: {title}', { title }))
  } catch (e) {
    fail(e)
  }
}

window.addEventListener('message', (e) => {
  const m = e.data
  if (!m || m.krillspacePlugin !== 1) return
  if (m.type === 'result') {
    const w = waiting.get(m.id)
    waiting.delete(m.id)
    if (w) (m.ok ? w.resolve(m.value) : w.reject(m.error))
  } else if (m.type === 'init') {
    state.place = m.place === 'app' ? 'app' : 'settings'
    void boot()
  }
})

$('login-btn').addEventListener('click', () => void login())
$('logout').addEventListener('click', () => void logout())
$('refresh').addEventListener('click', () => (say(''), void route()))

parent.postMessage({ krillspacePlugin: 1, type: 'ready' }, '*')
