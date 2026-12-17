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
