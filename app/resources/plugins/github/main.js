// ---- i18n.js ----
// GitHub 플러그인의 작은 사전. 플러그인은 앱의 t()를 쓸 수 없으므로(격리된 창) 따로 둔다.
// 소스의 글은 영어, 한국어는 이 사전에서 찾는다. 언어는 앱이 krillspace.locale로 알려 준다(못 받으면 영어).
// 이 파일의 한국어 줄은 사전 값이라 줄 끝에 i18n-ok를 붙여 scripts/check-i18n.ts가 건너뛰게 한다.
/* exported I18N, tr */
'use strict'

const I18N = (() => {
  const KO = {
    'Sign out': '로그아웃', // i18n-ok
    'Sign in': '로그인', // i18n-ok
    'Connected. Your pull requests and issues are in the GitHub tab on the left.': '연결됐습니다. PR과 이슈는 왼쪽의 GitHub 탭에서 봅니다.', // i18n-ok
    'Not connected yet. Set up and sign in under Plugins on the left (GitHub), then press Refresh here.': '아직 연결하지 않았습니다. 왼쪽의 플러그인 탭(GitHub)에서 연결을 설정하고 로그인한 뒤, 여기서 새로 고침을 누르세요.', // i18n-ok
    'Set up connection': '연결 준비', // i18n-ok
    'This plugin came without a client ID, so it signs in with your own GitHub OAuth app. Create one, then enter it under "connection info" at the top of this screen. You only need to do this once.': '이 플러그인에는 클라이언트 ID가 담겨 있지 않아 내 GitHub OAuth 앱으로 로그인합니다. 하나 만든 뒤 이 화면 맨 위의 "연결 정보"에 넣어 주세요. 한 번만 하면 됩니다.', // i18n-ok
    Refresh: '새로 고침', // i18n-ok
    'Sign in to see your pull requests and issues. Your browser will open, and you\'ll come back here after you sign in.': '로그인하면 PR과 이슈를 볼 수 있습니다. 브라우저가 열리고, 로그인하면 이곳으로 돌아옵니다.', // i18n-ok
    'Waiting for my review': '내 검토를 기다리는 PR', // i18n-ok
    'My pull requests': '내가 연 PR', // i18n-ok
    'Assigned to me': '나에게 맡긴 것', // i18n-ok
    Note: '노트', // i18n-ok
    'Make a note from this': '이것으로 노트 만들기', // i18n-ok
    'Nothing here.': '없습니다.', // i18n-ok
    'Signed in as {login}': '{login}으로 로그인함', // i18n-ok
    'Signed in': '로그인함', // i18n-ok
    'Not signed in': '로그인하지 않음', // i18n-ok
    'Not set up': '연결 준비 전', // i18n-ok
    'Loading…': '불러오는 중…', // i18n-ok
    'Created note: {title}': '노트를 만들었습니다: {title}', // i18n-ok
    'Something went wrong.': '문제가 생겼습니다.', // i18n-ok
    'Also shown in the app\'s task list (calendar tab).': '앱의 할 일 목록(일정 탭)에도 보입니다.', // i18n-ok
    'On GitHub, open Settings → Developer settings → OAuth Apps → New OAuth App.': 'GitHub에서 Settings → Developer settings → OAuth Apps → New OAuth App을 엽니다.', // i18n-ok
    'Use any homepage URL, and set "Authorization callback URL" to http://127.0.0.1/callback (any port is allowed for 127.0.0.1).': 'Homepage URL은 아무 주소나 넣고, "Authorization callback URL"은 http://127.0.0.1/callback으로 둡니다(127.0.0.1은 포트를 가리지 않습니다).', // i18n-ok
    'Create the app, then "Generate a new client secret".': '앱을 만든 뒤 "Generate a new client secret"을 누릅니다.', // i18n-ok
    'Enter the client ID and client secret under "connection info" at the top of this screen. They\'re locked in this device\'s keychain and sent only to GitHub. Sign-in asks for the repo scope (private repositories included).': '클라이언트 ID와 보안 비밀을 이 화면 맨 위의 "연결 정보"에 넣습니다. 이 기기의 키 저장소로 잠가 두고 GitHub에만 보냅니다. 로그인할 때 repo 범위(비공개 저장소 포함)를 청합니다.', // i18n-ok
    'Review: {title}': '검토: {title}', // i18n-ok
    '{repo} · updated {when}': '{repo} · {when}에 바뀜', // i18n-ok
    Draft: '초안', // i18n-ok
    'GitHub note {stamp}': 'GitHub 노트 {stamp}', // i18n-ok
    // ---- 코드(core.js, gh.js) ----
    'Not signed in to {name}. Sign in from the Plugins screen in the app': '{name}에 로그인하지 않았습니다. 앱의 플러그인 화면에서 로그인하세요', // i18n-ok
    'Service error {status}: {detail}': '서비스 오류 {status}: {detail}', // i18n-ok
    'Service error {status}': '서비스 오류 {status}', // i18n-ok
    'ref: use owner/repo#123 or a GitHub issue or pull request address': 'ref: owner/repo#123이나 GitHub 이슈·PR 주소를 쓰세요', // i18n-ok
    'repo: use owner/repo': 'repo: owner/repo 모양으로 쓰세요', // i18n-ok
    '{name}: must not be empty': '{name}: 비울 수 없습니다', // i18n-ok
    '{name}: must be text': '{name}: 글이어야 합니다', // i18n-ok
    '{name}: up to {max} characters': '{name}: {max}자까지', // i18n-ok
    'labels: a list of up to 10 label names': 'labels: 라벨 이름 10개까지의 목록', // i18n-ok
    'Source: {link}': '출처: {link}', // i18n-ok
    'Author: {name}': '작성자: {name}', // i18n-ok
    Description: '설명', // i18n-ok
    'Notes': '메모', // i18n-ok
    'Action items': '할 일', // i18n-ok
  }

  let lang = 'en'

  function tr(text, vars) {
    const base = lang === 'ko' && Object.prototype.hasOwnProperty.call(KO, text) ? KO[text] : text
    return vars ? base.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m)) : base
  }

  async function load(call) {
    try {
      const r = await call('krillspace.locale', {})
      lang = r && r.lang === 'ko' ? 'ko' : 'en'
    } catch {
      lang = 'en'
    }
    return lang
  }

  function translatePage(root) {
    if (lang === 'en') return
    const has = (k) => Object.prototype.hasOwnProperty.call(KO, k)
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const v = n.nodeValue || ''
      const k = v.trim()
      if (k && has(k)) n.nodeValue = v.replace(k, () => KO[k])
    }
    for (const e of root.querySelectorAll('[title], [placeholder]')) {
      for (const a of ['title', 'placeholder']) {
        const k = e.getAttribute(a)
        if (k && has(k)) e.setAttribute(a, KO[k])
      }
    }
  }

  return { tr, load, translatePage, lang: () => lang, locale: () => (lang === 'ko' ? 'ko-KR' : 'en-US') }
})()

const tr = I18N.tr

// ---- gh.js ----
// GitHub 플러그인이 화면(panel.js)과 코드(core.js) 양쪽에서 쓰는 함수.
// API: https://docs.github.com/rest (search/issues, repos/{owner}/{repo}/issues, issues/comments, user)
/* global tr */
/* exported GH */
'use strict'

const GH = (() => {
  const API = 'https://api.github.com'
  const HEADERS = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
  /** owner/repo#123 또는 https://github.com/owner/repo/(issues|pull)/123 */
  const REF = /^(?:https:\/\/github\.com\/)?([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})(?:#|\/(?:issues|pull)\/)(\d{1,9})\/?$/
  const REPO = /^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})$/

  /** 내 일: 검토를 청받은 PR, 내가 연 PR, 나에게 맡긴 이슈·PR */
  const WORK = {
    review: 'is:open is:pr review-requested:@me archived:false',
    mine: 'is:open is:pr author:@me archived:false',
    assigned: 'is:open assignee:@me archived:false',
  }

  function json(r) {
    let body = null
    try {
      body = r.body ? JSON.parse(r.body) : null
    } catch {
      body = null
    }
    if (r.status >= 200 && r.status < 300) return body
    const detail = body && typeof body.message === 'string' ? body.message : ''
    throw new Error(detail ? tr('Service error {status}: {detail}', { status: r.status, detail: detail.slice(0, 200) }) : tr('Service error {status}', { status: r.status }))
  }

  function ref(v) {
    const m = typeof v === 'string' ? REF.exec(v.trim()) : null
    if (!m) throw new Error(tr('ref: use owner/repo#123 or a GitHub issue or pull request address'))
    return { owner: m[1], repo: m[2], number: Number(m[3]) }
  }

  function repo(v) {
    const m = typeof v === 'string' ? REPO.exec(v.trim()) : null
    if (!m) throw new Error(tr('repo: use owner/repo'))
    return { owner: m[1], repo: m[2] }
  }

  function text(v, name, max, required) {
    if (v === undefined || v === null || v === '') {
      if (required) throw new Error(tr('{name}: must not be empty', { name }))
      return ''
    }
    if (typeof v !== 'string') throw new Error(tr('{name}: must be text', { name }))
    if (v.length > max) throw new Error(tr('{name}: up to {max} characters', { name, max }))
    return v
  }

  /** 검색 결과·이슈 하나를 같은 모양으로 */
  function item(i) {
    const m = /\/repos\/([^/]+)\/([^/]+)$/.exec(i.repository_url || '')
    const repoName = m ? `${m[1]}/${m[2]}` : ''
    return {
      ref: repoName ? `${repoName}#${i.number}` : String(i.number || ''),
      repo: repoName,
      number: i.number || 0,
      kind: i.pull_request ? 'pr' : 'issue',
      title: i.title || '',
      state: i.state || '',
      draft: i.draft === true,
      author: (i.user && i.user.login) || '',
      labels: (Array.isArray(i.labels) ? i.labels : []).slice(0, 20).map((l) => (typeof l === 'string' ? l : l.name || '')),
      comments: i.comments || 0,
      updated: i.updated_at || '',
      link: i.html_url || '',
    }
  }

  return { API, HEADERS, WORK, json, ref, repo, text, item }
})()

// ---- core.js ----
// GitHub 플러그인의 코드 부분. 앱이 띄운 숨은 창에서 돈다(Node 없음, krillspace 객체만 있음).
// 명령: status, myWork, search, item(이슈·PR과 댓글 읽기), comment·createIssue(쓰기, 앱의 승인), tasks(앱의 할 일 목록에 주는 내 일)
// 요청은 앱이 대신 보내고 로그인 토큰도 앱이 붙인다(auth: github). 이 코드는 토큰을 보지 않는다.
/* global krillspace, GH, I18N, tr */
'use strict'

const AUTH = 'github'
const api = (command, args) =>
  krillspace.call(command, args).catch((e) => {
    throw new Error(`${(e && e.code) || ''} ${(e && e.message) || ''}`.trim())
  })
const http = (req) => api('krillspace.http.request', Object.assign({}, req, { auth: AUTH, headers: Object.assign({}, GH.HEADERS, req.headers || {}) }))
const get = async (path) => GH.json(await http({ url: `${GH.API}${path}` }))
const send = async (path, method, body) => GH.json(await http({ url: `${GH.API}${path}`, method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))

const handle = (name, fn) =>
  krillspace.handle(name, async (args) => {
    await I18N.load(krillspace.call)
    return fn(args || {})
  })

async function signedIn() {
  const s = await api('krillspace.oauth.status', { name: AUTH })
  if (!s.signedIn) throw new Error(`PLUGIN-0021 ${tr('Not signed in to {name}. Sign in from the Plugins screen in the app', { name: 'GitHub' })}`)
}

async function search(q, limit) {
  const body = await get(`/search/issues?${new URLSearchParams({ q, per_page: String(limit), sort: 'updated', order: 'desc' })}`)
  return { total: (body && body.total_count) || 0, items: ((body && body.items) || []).map(GH.item) }
}

handle('status', async () => {
  const s = await api('krillspace.oauth.status', { name: AUTH })
  // 로그인에 쓸 클라이언트(플러그인에 담겨 온 것이나 사용자가 넣은 것)가 있는가
  const configured = s.client === 'bundled' || s.client === 'user'
  let login = ''
  if (s.signedIn) {
    try {
      login = ((await get('/user')) || {}).login || ''
    } catch {
      login = ''
    }
  }
  return { provider: 'GitHub', configured, signedIn: s.signedIn, login }
})

handle('myWork', async (args) => {
  await signedIn()
  const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50)
  const out = {}
  for (const [k, q] of Object.entries(GH.WORK)) out[k] = (await search(q, limit)).items
  return out
})

handle('search', async (args) => {
  const q = GH.text(args.query, 'query', 256, true)
  await signedIn()
  return search(q, Math.min(Math.max(Number(args.limit) || 20, 1), 50))
})

handle('item', async (args) => {
  const r = GH.ref(args.ref)
  await signedIn()
  const base = `/repos/${r.owner}/${r.repo}/issues/${r.number}`
  const i = await get(base)
  const comments = (await get(`${base}/comments?per_page=${Math.min(Math.max(Number(args.comments) || 30, 0), 100) || 1}`)) || []
  return {
    item: GH.item(i || {}),
    body: ((i && i.body) || '').slice(0, 20000),
    comments: comments.slice(0, 100).map((c) => ({ author: (c.user && c.user.login) || '', at: c.created_at || '', body: (c.body || '').slice(0, 4000), link: c.html_url || '' })),
  }
})

handle('comment', async (args) => {
  const r = GH.ref(args.ref)
  const body = GH.text(args.body, 'body', 20000, true)
  await signedIn()
  const c = await send(`/repos/${r.owner}/${r.repo}/issues/${r.number}/comments`, 'POST', { body })
  return { link: (c && c.html_url) || '' }
})

handle('createIssue', async (args) => {
  const r = GH.repo(args.repo)
  const title = GH.text(args.title, 'title', 256, true)
  const body = GH.text(args.body, 'body', 20000, false)
  const labels = args.labels === undefined ? [] : args.labels
  if (!Array.isArray(labels) || labels.length > 10 || labels.some((l) => typeof l !== 'string' || !l || l.length > 50)) throw new Error(tr('labels: a list of up to 10 label names'))
  await signedIn()
  const i = await send(`/repos/${r.owner}/${r.repo}/issues`, 'POST', { title, body: body || undefined, labels: labels.length ? labels : undefined })
  return { item: GH.item(i || {}) }
})

// 앱의 할 일 목록: 검토를 청받은 PR과 나에게 맡긴 것(읽기만. 끝냄은 GitHub에서 한다)
handle('tasks', async (args) => {
  await signedIn()
  if (args.done === true) return { tasks: [] }
  const seen = new Set()
  const tasks = []
  for (const [k, q] of [
    ['review', GH.WORK.review],
    ['assigned', GH.WORK.assigned],
  ]) {
    for (const i of (await search(q, 50)).items) {
      if (seen.has(i.ref)) continue
      seen.add(i.ref)
      tasks.push({ id: i.ref, title: k === 'review' ? tr('Review: {title}', { title: i.title }) : i.title, done: false, link: i.link, list: i.repo, updated: i.updated || undefined })
    }
  }
  return { tasks }
})

krillspace.ready()
