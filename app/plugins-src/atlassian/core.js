// Atlassian 플러그인의 코드 부분. 앱이 띄운 숨은 창에서 돈다(Node 없음, krillspace 객체만 있음).
// 명령: status, myIssues, searchIssues, issue(설명·댓글 읽기), comment·createIssue(쓰기, 앱의 승인), searchPages, page, spaces,
//       createPage·updatePage(Confluence 쓰기, 앱의 승인),
//       tasks(앱의 할 일 목록에 주는 내 이슈), files(앱의 통합 검색에 주는 Confluence 페이지)
// 요청은 앱이 대신 보내고 API 키도 앱이 붙인다(auth: atlassian). 이 코드는 키를 보지 않는다.
/* global krillspace, AT, I18N, tr */
'use strict'

const api = (command, args) =>
  krillspace.call(command, args).catch((e) => {
    throw new Error(`${(e && e.code) || ''} ${(e && e.message) || ''}`.trim())
  })

/** 회사 주소. 설정하지 않았으면 던진다 */
async function siteOf() {
  const s = AT.site(await api('krillspace.storage.get', { key: 'site' }))
  if (!s) throw new Error(tr('Set your Atlassian site address (for example yourcompany.atlassian.net) in the plugin settings first.'))
  return s
}

async function request(path, init) {
  const base = await siteOf()
  const r = await api('krillspace.http.request', Object.assign({ url: `${base}${path}` }, init || {}, { auth: AT.AUTH, headers: Object.assign({}, AT.HEADERS, (init && init.headers) || {}) }))
  return { base, body: AT.json(r) }
}
const get = (path) => request(path)
const send = (path, method, body) => request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

const handle = (name, fn) =>
  krillspace.handle(name, async (args) => {
    await I18N.load(krillspace.call)
    return fn(args || {})
  })

async function searchIssues(jql, n) {
  const q = new URLSearchParams({ jql, maxResults: String(n), fields: AT.ISSUE_FIELDS })
  const { base, body } = await get(`/rest/api/3/search/jql?${q}`)
  return { issues: ((body && body.issues) || []).map((i) => AT.issue(i, base)) }
}

async function searchPages(cql, n) {
  const q = new URLSearchParams({ cql, limit: String(n) })
  const { base, body } = await get(`/wiki/rest/api/search?${q}`)
  // 결과의 주소는 /wiki 아래 길이다. 회사 주소는 우리가 정한 것을 쓴다(답에 든 주소를 따르지 않음)
  return { pages: ((body && body.results) || []).filter((r) => r && r.content && r.content.id).map((r) => AT.page(r, base)) }
}

handle('status', async () => {
  const s = AT.site(await api('krillspace.storage.get', { key: 'site' }))
  const k = await api('krillspace.keys.status', { name: AT.AUTH })
  const out = { provider: 'Atlassian', site: s, keySet: !!(k && k.set), signedIn: false, name: '' }
  if (!s || !out.keySet) return out
  try {
    const { body } = await get('/rest/api/3/myself')
    out.signedIn = true
    out.name = (body && body.displayName) || ''
  } catch (e) {
    out.error = (e && e.message) || ''
  }
  return out
})

handle('myIssues', async (args) => searchIssues(AT.MINE, AT.limit(args.limit, 20)))

handle('searchIssues', async (args) => searchIssues(AT.text(args.jql, 'jql', 2000, true), AT.limit(args.limit, 20)))

handle('issue', async (args) => {
  const k = AT.key(args.key)
  const n = Math.min(Math.max(Number(args.comments === undefined ? 20 : args.comments) || 0, 0), 100)
  const { base, body } = await get(`/rest/api/3/issue/${encodeURIComponent(k)}?fields=${AT.ISSUE_FIELDS},description,reporter,created,comment`)
  const f = (body && body.fields) || {}
  const all = (f.comment && Array.isArray(f.comment.comments) && f.comment.comments) || []
  return {
    issue: AT.issue(body || {}, base),
    reporter: (f.reporter && f.reporter.displayName) || '',
    created: f.created || '',
    description: AT.plain(f.description).slice(0, 20000),
    comments: (n ? all.slice(-n) : []).map((c) => ({ author: (c.author && c.author.displayName) || '', at: c.created || '', body: AT.plain(c.body).slice(0, 4000) })),
  }
})

handle('comment', async (args) => {
  const k = AT.key(args.key)
  const text = AT.text(args.body, 'body', 20000, true)
  const { base, body } = await send(`/rest/api/3/issue/${encodeURIComponent(k)}/comment`, 'POST', { body: AT.adfDoc(text) })
  return { link: body && body.id ? `${base}/browse/${k}?focusedCommentId=${body.id}` : `${base}/browse/${k}` }
})

handle('createIssue', async (args) => {
  const project = AT.project(args.project)
  const summary = AT.text(args.summary, 'summary', 255, true)
  const description = AT.text(args.description, 'description', 20000, false)
  const type = AT.text(args.type, 'type', 60, false) || 'Task'
  const fields = { project: { key: project }, issuetype: { name: type }, summary, ...(description ? { description: AT.adfDoc(description) } : {}) }
  const { base, body } = await send('/rest/api/3/issue', 'POST', { fields })
  const k = (body && body.key) || ''
  return { key: k, link: k ? `${base}/browse/${k}` : '' }
})

handle('searchPages', async (args) => {
  const cql = AT.text(args.cql, 'cql', 2000, false)
  const query = AT.text(args.query, 'query', 300, false)
  if (!cql && !query) throw new Error(tr('Give query or cql.'))
  return searchPages(cql || `type = page AND text ~ ${AT.cqlQuote(query)} ORDER BY lastmodified DESC`, AT.limit(args.limit, 20))
})

handle('page', async (args) => {
  const id = AT.text(args.id, 'id', 40, true)
  if (!/^\d{1,20}$/.test(id)) throw new Error(tr('id: use the page id that searchPages gave'))
  const { base, body } = await get(`/wiki/api/v2/pages/${id}?body-format=storage`)
  const webui = (body && body._links && body._links.webui) || ''
  return {
    id,
    title: (body && body.title) || '',
    link: webui ? `${base}/wiki${webui}` : '',
    text: AT.storageText(body && body.body && body.body.storage && body.body.storage.value).slice(0, 20000),
  }
})

/** 페이지 ID(숫자) */
function pageId(v, name) {
  const id = AT.text(v, name, 40, true)
  if (!/^\d{1,20}$/.test(id)) throw new Error(tr('{name}: use a page id that searchPages gave', { name }))
  return id
}

const pageLink = (base, body) => (body && body._links && body._links.webui ? `${base}/wiki${body._links.webui}` : '')

handle('spaces', async (args) => {
  const query = AT.text(args.query, 'query', 100, false).toLowerCase()
  const { body } = await get(`/wiki/api/v2/spaces?limit=250`)
  const all = ((body && body.results) || []).map((s) => ({ key: s.key || '', name: s.name || '', type: s.type || '' }))
  const hit = query ? all.filter((s) => `${s.key} ${s.name}`.toLowerCase().includes(query)) : all
  return { spaces: hit.slice(0, AT.limit(args.limit, 50)) }
})

handle('createPage', async (args) => {
  const title = AT.text(args.title, 'title', 255, true)
  const text = AT.text(args.body, 'body', 100000, false)
  const parentId = args.parentId === undefined || args.parentId === '' ? '' : pageId(args.parentId, 'parentId')
  const key = AT.text(args.space, 'space', 255, false).trim()
  let spaceId = ''
  if (parentId) {
    // 아래에 둘 페이지가 있으면 그 페이지의 공간에 만든다
    const { body } = await get(`/wiki/api/v2/pages/${parentId}`)
    spaceId = String((body && body.spaceId) || '')
  } else {
    if (!key) throw new Error(tr('Give space (a space key from spaces) or parentId.'))
    const { body } = await get(`/wiki/api/v2/spaces?${new URLSearchParams({ keys: key })}`)
    const s = ((body && body.results) || [])[0]
    if (!s) throw new Error(tr('No space with the key {key}. Look it up with spaces.', { key }))
    spaceId = String(s.id)
  }
  if (!spaceId) throw new Error(tr('Could not find the space of that page.'))
  const { base, body } = await send('/wiki/api/v2/pages', 'POST', { spaceId, status: 'current', title, ...(parentId ? { parentId } : {}), body: { representation: 'storage', value: AT.storageOf(text) } })
  return { id: String((body && body.id) || ''), title, link: pageLink(base, body) }
})

handle('updatePage', async (args) => {
  const id = pageId(args.id, 'id')
  const text = AT.text(args.body, 'body', 100000, false)
  const title = AT.text(args.title, 'title', 255, false)
  const mode = args.mode === undefined ? 'append' : args.mode
  if (mode !== 'append' && mode !== 'replace') throw new Error(tr('mode: append or replace'))
  if (!text && !title) throw new Error(tr('Give body or title.'))
  const { body: now } = await get(`/wiki/api/v2/pages/${id}?body-format=storage`)
  const version = Number(now && now.version && now.version.number) || 0
  if (!version) throw new Error(tr('Could not read the version of that page.'))
  const old = (now && now.body && now.body.storage && now.body.storage.value) || ''
  const value = !text ? old : mode === 'replace' ? AT.storageOf(text) : old + AT.storageOf(text)
  const put = { id, status: 'current', title: title || (now && now.title) || '', body: { representation: 'storage', value }, version: { number: version + 1, message: 'Krillspace' } }
  const { base, body } = await send(`/wiki/api/v2/pages/${id}`, 'PUT', put)
  return { id, title: put.title, version: version + 1, link: pageLink(base, body) }
})

// 앱의 할 일 목록: 나에게 맡긴 끝나지 않은 이슈(읽기만. 끝냄은 Jira에서 한다)
handle('tasks', async (args) => {
  if (args.done === true) return { tasks: [] }
  const { issues } = await searchIssues(AT.MINE, 50)
  return { tasks: issues.map((i) => ({ id: i.key, title: `${i.key} ${i.title}`, done: false, link: i.link, list: i.project, updated: i.updated || undefined })) }
})

// 앱의 통합 검색: Confluence 페이지(제목과 본문)
handle('files', async (args) => {
  const query = AT.text(args.query, 'query', 300, true)
  const { pages } = await searchPages(`type = page AND text ~ ${AT.cqlQuote(query)} ORDER BY lastmodified DESC`, AT.limit(args.limit, 10))
  return { files: pages.filter((p) => p.link).map((p) => ({ id: p.id, name: p.title, link: p.link, ...(p.updated ? { modified: p.updated } : {}), kind: 'Confluence' })) }
})

krillspace.ready()
