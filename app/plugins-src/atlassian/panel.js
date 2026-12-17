// Atlassian 플러그인의 화면. 앱 화면의 격리 프레임에서 돈다. 앱과는 postMessage로만 말한다.
// Atlassian에서 온 글(제목, 이름, 본문)은 모두 textContent로만 그린다. form의 submit은 없으므로 단추의 click으로 받는다.
// API 키는 이 화면이 받지 않는다: 앱이 화면 위 "API 키" 줄에서 받아 잠가 둔다. 이 화면은 회사 주소만 저장소(site)에 둔다.
/* global AT, I18N, tr */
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
      return await call(`plugin.atlassian.${name}`, args)
    } catch (e) {
      if (!e || e.code !== 'PLUGIN-0008' || i >= 6) throw e
      await new Promise((r) => setTimeout(r, 800))
    }
  }
}

const SETUP = [
  'Enter your company address above (for example yourcompany.atlassian.net). Jira and Confluence Cloud only.',
  'On id.atlassian.com, open Account settings → Security → Create and manage API tokens, and choose "Create API token" (not the one with scopes).',
  'Enter your Atlassian email and the token in the "Atlassian API key" row at the top of this screen. They\'re locked in this device\'s keychain and sent only to your company address.',
]

// place: 'settings'는 플러그인 탭(회사 주소와 연결 확인), 'app'은 왼쪽 줄의 Jira 탭(내 이슈와 페이지)
const state = { place: 'settings', status: null }

function say(text, kind) {
  $('status').textContent = text || ''
  $('status').className = kind || ''
}
// Jira 탭에서 불러오지 못했으면(연결이 늦거나 끊김) 잠깐 뒤에 스스로 다시 불러온다. 연달아 몇 번까지만
const RETRY_MS = 30000
const RETRY_MAX = 5
let retryTimer = 0
let retries = 0
function retrySoon() {
  clearTimeout(retryTimer)
  if (state.place !== 'app' || retries >= RETRY_MAX) return
  retries++
  retryTimer = setTimeout(() => void route(), RETRY_MS)
}
function settled() {
  clearTimeout(retryTimer)
  retries = 0
}
const fail = (e) => say(`${(e && e.message) || tr('Something went wrong.')}${e && e.code ? ` (${e.code})` : ''}`, 'error')

function show(views) {
  for (const v of ['setup', 'connected', 'need', 'work']) $(v).hidden = !views.includes(v)
  $('refresh').hidden = state.place !== 'app'
  const s = state.status
  $('account').textContent = s && s.signedIn ? tr('Connected as {name}', { name: s.name || s.site.replace('https://', '') }) : tr('Not connected')
}

async function boot() {
  await I18N.load(call)
  document.documentElement.lang = I18N.lang()
  I18N.translatePage(document.body)
  if (state.place === 'app') $('heading').textContent = 'Jira'
  const steps = $('setup-steps')
  steps.textContent = ''
  for (const s of SETUP) steps.append(el('li', '', tr(s)))
  try {
    const saved = await call('krillspace.storage.get', { key: 'site' })
    $('site').value = typeof saved === 'string' ? saved.replace('https://', '') : ''
  } catch (e) {
    fail(e)
  }
  await route()
}

async function route() {
  say(tr('Loading…'))
  try {
    state.status = await own('status')
    say(state.status && state.status.error ? tr('Could not connect: {error}', { error: state.status.error }) : '', state.status && state.status.error ? 'error' : '')
  } catch (e) {
    state.status = null
    fail(e)
  }
  const ok = !!(state.status && state.status.signedIn)
  if (state.place === 'app') {
    if (!ok) {
      // 키를 넣지 않은 것은 기다려도 그대로다. 연결하지 못한 것(오류)만 다시 해 본다
      if (!state.status || state.status.error) retrySoon()
      return show(['need'])
    }
    show(['work'])
    return load()
  }
  // 설정: 회사 주소 칸은 늘 보인다(바꿀 수 있게). 연결되면 그 사실을 함께 보인다
  if (ok) $('connected-text').textContent = tr('Connected as {name}. Your Jira issues are in the Jira tab on the left, and Confluence pages show up in the app search.', { name: state.status.name || state.status.site })
  show(ok ? ['setup', 'connected'] : ['setup'])
}

async function saveSite() {
  const raw = $('site').value
  const s = AT.site(raw)
  if (raw.trim() && !s) return say(tr('That is not an Atlassian Cloud address. Use yourcompany.atlassian.net.'), 'error')
  try {
    await call('krillspace.storage.set', { key: 'site', value: s || null })
    $('site').value = s.replace('https://', '')
    await route()
    if (!$('status').textContent) say(tr('Saved.'))
  } catch (e) {
    fail(e)
  }
}

const when = (iso) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat(I18N.locale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d)
}

function row(box, kind, title, meta, onNote, testid) {
  const r = el('div', 'item')
  r.dataset.testid = testid
  const head = el('div', 'item-head')
  head.append(el('span', 'kind', kind), el('span', 'title', title))
  const note = el('button', 'link', tr('Note'))
  note.title = tr('Make a note from this')
  note.dataset.testid = 'at-note'
  // 누르는 동안은 막고(두 번 누름 방지), 다 되면 만든 노트를 연다
  note.addEventListener('click', async () => {
    if (note.disabled) return
    note.disabled = true
    say(tr('Making a note…'))
    try {
      await onNote()
    } finally {
      note.disabled = false
    }
  })
  head.append(note)
  r.append(head, el('div', 'meta', meta))
  box.append(r)
}

async function load() {
  say(tr('Loading…'))
  try {
    const { issues } = await own('myIssues', { limit: 30 })
    const box = $('issues')
    box.textContent = ''
    if (!issues.length) box.append(el('p', 'empty', tr('Nothing here.')))
    for (const i of issues) row(box, i.type ? i.type.slice(0, 6) : '#', i.title, tr('{key} · {status} · updated {when}', { key: i.key, status: i.status, when: when(i.updated) }), () => issueNote(i), 'at-issue')
    const { pages } = await own('searchPages', { cql: AT.MY_PAGES, limit: 15 })
    const pbox = $('pages')
    pbox.textContent = ''
    if (!pages.length) pbox.append(el('p', 'empty', tr('Nothing here.')))
    for (const p of pages) row(pbox, 'Doc', p.title, tr('{space} · updated {when}', { space: p.space, when: when(p.updated) }), () => pageNote(p), 'at-page')
    say('')
    settled()
  } catch (e) {
    fail(e)
    retrySoon()
  }
}

const stamp = () => {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
}

/** 노트를 만든다. 밖에서 온 제목은 노트의 파일 이름에 넣지 않고(앱 로그에 남음) 본문에만 쓴다 */
async function makeNote(titleKey, heading, link, body) {
  const lines = [`# ${heading}`, '', `- ${tr('Source: {link}', { link: `<${link}>` })}`, '', `## ${tr('Description')}`, '', (body || '').trim(), '', `## ${tr('Notes')}`, '', `## ${tr('Action items')}`, '', '- [ ] ', '']
  const title = tr(titleKey, { stamp: stamp() })
  const made = await call('note.create', { title, content: lines.join('\n') })
  say(tr('Created note: {title}', { title }))
  // 만든 노트로 바로 간다(만들고도 아무 일이 없어 보이지 않게)
  if (made && made.id) parent.postMessage({ krillspacePlugin: 1, type: 'open', link: `krillspace://note/${made.id}` }, '*')
}

async function issueNote(i) {
  try {
    const r = await own('issue', { key: i.key, comments: 0 })
    await makeNote('Jira note {stamp}', `${i.key} ${i.title}`, i.link, r.description)
  } catch (e) {
    fail(e)
  }
}

async function pageNote(p) {
  try {
    const r = await own('page', { id: p.id })
    await makeNote('Confluence note {stamp}', p.title, r.link || p.link, (r.text || '').slice(0, 8000))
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

$('site-save').addEventListener('click', () => void saveSite())
$('site').addEventListener('keydown', (e) => e.key === 'Enter' && !e.isComposing && void saveSite())
$('refresh').addEventListener('click', () => (say(''), settled(), void route()))

parent.postMessage({ krillspacePlugin: 1, type: 'ready' }, '*')
