// ---- i18n.js ----
// Atlassian 플러그인의 작은 사전. 플러그인은 앱의 t()를 쓸 수 없으므로(격리된 창) 따로 둔다.
// 소스의 글은 영어, 한국어는 이 사전에서 찾는다. 언어는 앱이 krillspace.locale로 알려 준다(못 받으면 영어).
// 이 파일의 한국어 줄은 사전 값이라 줄 끝에 i18n-ok를 붙여 scripts/check-i18n.ts가 건너뛰게 한다.
/* exported I18N, tr */
'use strict'

const I18N = (() => {
  const KO = {
    "body: up to 5 MB when a plugin calls this": "body: 플러그인이 부를 때는 5 MB까지입니다", // i18n-ok
    "format: markdown or storage": "format: markdown 또는 storage", // i18n-ok
    "format: text or storage": "format: text 또는 storage", // i18n-ok
    "version: a version number from page": "version: page가 준 판 번호를 넣으세요", // i18n-ok
    "The page changed after you read it (version {expect} → {now}). Read it again with page and redo the edit.": "읽은 뒤 페이지가 바뀌었습니다(판 {expect} → {now}). page로 다시 읽고 고치세요.", // i18n-ok
    "Only a published page can be moved to the trash.": "게시된 페이지만 휴지통으로 보낼 수 있습니다.", // i18n-ok
    "cursor: use the cursor that children gave": "cursor: children이 준 cursor를 넣으세요", // i18n-ok
    "{name}: use a page id that searchPages gave": "{name}: searchPages가 준 페이지 ID를 넣으세요", // i18n-ok
    "Give space (a space key from spaces) or parentId.": "space(spaces로 찾은 공간 키)나 parentId를 주세요.", // i18n-ok
    "No space with the key {key}. Look it up with spaces.": "공간 키 {key}인 공간이 없습니다. spaces로 찾아보세요.", // i18n-ok
    "Could not find the space of that page.": "그 페이지의 공간을 찾지 못했습니다.", // i18n-ok
    "mode: append or replace": "mode: append 또는 replace", // i18n-ok
    "Give body or title.": "body나 title을 주세요.", // i18n-ok
    "Could not read the version of that page.": "그 페이지의 판 번호를 읽지 못했습니다.", // i18n-ok
    "Sign out": "로그아웃", // i18n-ok
    "Refresh": "새로 고침", // i18n-ok
    "Set up connection": "연결 준비", // i18n-ok
    "Company address": "회사 주소", // i18n-ok
    "Save": "저장", // i18n-ok
    "Saved.": "저장했습니다.", // i18n-ok
    "Enter your company address above (for example yourcompany.atlassian.net). Jira and Confluence Cloud only.": "위에 회사 주소를 넣으세요(예: yourcompany.atlassian.net). Jira·Confluence 클라우드만 됩니다.", // i18n-ok
    "On id.atlassian.com, open Account settings → Security → Create and manage API tokens, and choose \"Create API token\" (not the one with scopes).": "id.atlassian.com에서 계정 설정 → 보안 → API 토큰 만들기 및 관리로 가서 \"API 토큰 만들기\"를 고릅니다(\"범위가 있는 API 토큰\"이 아닌 것).", // i18n-ok
    "Enter your Atlassian email and the token in the \"Atlassian API key\" row at the top of this screen. They're locked in this device's keychain and sent only to your company address.": "이 화면 맨 위 \"Atlassian API 키\" 줄에 Atlassian 이메일과 토큰을 넣습니다. 이 기기의 키체인에 잠가 두고 회사 주소로만 보냅니다.", // i18n-ok
    "That is not an Atlassian Cloud address. Use yourcompany.atlassian.net.": "Atlassian 클라우드 주소가 아닙니다. yourcompany.atlassian.net 처럼 넣으세요.", // i18n-ok
    "Connected as {name}. Your Jira issues are in the Jira tab on the left, and Confluence pages show up in the app search.": "{name}(으)로 연결됐습니다. Jira 이슈는 왼쪽의 Jira 탭에서 보고, Confluence 페이지는 앱 검색에 나옵니다.", // i18n-ok
    "Not connected yet. Set the company address and the API key under Plugins on the left (Atlassian), then press Refresh here.": "아직 연결하지 않았습니다. 왼쪽의 플러그인 탭(Atlassian)에서 회사 주소와 API 키를 넣은 뒤, 여기서 새로 고침을 누르세요.", // i18n-ok
    "Could not connect: {error}": "연결하지 못했습니다: {error}", // i18n-ok
    "Assigned to me": "나에게 맡긴 이슈", // i18n-ok
    "Confluence pages I worked on": "내가 손댄 Confluence 페이지", // i18n-ok
    "Also shown in the app's task list (calendar tab).": "앱의 할 일 목록(일정 탭)에도 보입니다.", // i18n-ok
    "Note": "노트", // i18n-ok
    "Make a note from this": "이것으로 노트 만들기", // i18n-ok
    "Nothing here.": "없습니다.", // i18n-ok
    "Connected as {name}": "{name}(으)로 연결됨", // i18n-ok
    "Not connected": "연결하지 않음", // i18n-ok
    "Loading…": "불러오는 중…", // i18n-ok
    "Created note: {title}": "노트를 만들었습니다: {title}", // i18n-ok
    "Making a note…": "노트를 만드는 중…", // i18n-ok
    "Something went wrong.": "문제가 생겼습니다.", // i18n-ok
    "{key} · {status} · updated {when}": "{key} · {status} · {when} 바뀜", // i18n-ok
    "{space} · updated {when}": "{space} · {when} 바뀜", // i18n-ok
    "Source: {link}": "출처: {link}", // i18n-ok
    "Description": "설명", // i18n-ok
    "Notes": "메모", // i18n-ok
    "Action items": "할 일", // i18n-ok
    "Jira note {stamp}": "Jira 노트 {stamp}", // i18n-ok
    "Confluence note {stamp}": "Confluence 노트 {stamp}", // i18n-ok
    "Set your Atlassian site address (for example yourcompany.atlassian.net) in the plugin settings first.": "플러그인 설정에서 Atlassian 회사 주소(예: yourcompany.atlassian.net)를 먼저 넣으세요.", // i18n-ok
    "Atlassian did not accept the email and API key. Check the \"Atlassian API key\" row in the plugin settings.": "Atlassian이 이메일과 API 키를 받지 않았습니다. 플러그인 설정의 \"Atlassian API 키\" 줄을 확인하세요.", // i18n-ok
    "Service error {status}: {detail}": "서비스 오류 {status}: {detail}", // i18n-ok
    "Service error {status}": "서비스 오류 {status}", // i18n-ok
    "key: use an issue key such as ABC-123, or the issue address": "key: ABC-123 같은 이슈 키나 이슈 주소를 쓰세요", // i18n-ok
    "project: use a project key such as ABC": "project: ABC 같은 프로젝트 키를 쓰세요", // i18n-ok
    "{name}: must not be empty": "{name}: 비어 있으면 안 됩니다", // i18n-ok
    "{name}: must be text": "{name}: 글이어야 합니다", // i18n-ok
    "{name}: up to {max} characters": "{name}: {max}자까지", // i18n-ok
    "Give query or cql.": "query나 cql을 주세요.", // i18n-ok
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

// ---- at.js ----
// Atlassian 플러그인이 화면(panel.js)과 코드(core.js) 양쪽에서 쓰는 함수.
// API: Jira Cloud REST v3(/rest/api/3: myself, search/jql, issue, issue/{key}/comment), Confluence Cloud(/wiki/rest/api/search, /wiki/api/v2/pages·spaces).
// 회사 주소(https://<회사>.atlassian.net)는 플러그인 저장소의 site에 둔다. API 키는 앱이 잠가 두고 요청에 붙인다(auth: atlassian).
/* global tr */
/* exported AT */
'use strict'

const AT = (() => {
  const AUTH = 'atlassian'
  const HEADERS = { Accept: 'application/json' }
  const SITE = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.atlassian\.net$/
  /** ABC-123, 또는 https://<회사>.atlassian.net/browse/ABC-123 */
  const KEY = /^(?:https:\/\/[a-z0-9-]+\.atlassian\.net\/browse\/)?([A-Z][A-Z0-9_]{0,49}-\d{1,9})\/?$/
  const PROJECT = /^[A-Z][A-Z0-9_]{0,49}$/
  /** 나에게 맡긴, 끝나지 않은 이슈 */
  const MINE = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC'
  /** 내가 최근에 손댄 페이지 */
  const MY_PAGES = 'type = page AND contributor = currentUser() ORDER BY lastmodified DESC'
  const ISSUE_FIELDS = 'summary,status,priority,issuetype,project,updated,assignee'

  /** 사용자가 적은 회사 주소를 https://<회사>.atlassian.net 으로. "회사", "회사.atlassian.net", 주소 뒤의 길까지 받는다. 아니면 '' */
  function site(v) {
    let s = typeof v === 'string' ? v.trim().toLowerCase() : ''
    if (!s) return ''
    if (/^[a-z0-9-]+$/.test(s)) s = `${s}.atlassian.net`
    if (!/^https?:\/\//.test(s)) s = `https://${s}`
    let u
    try {
      u = new URL(s)
    } catch {
      return ''
    }
    const origin = `https://${u.hostname}`
    return SITE.test(origin) && !u.port ? origin : ''
  }

  function json(r) {
    let body = null
    try {
      body = r.body ? JSON.parse(r.body) : null
    } catch {
      body = null
    }
    if (r.status >= 200 && r.status < 300) return body
    if (r.status === 401) throw new Error(tr('Atlassian did not accept the email and API key. Check the "Atlassian API key" row in the plugin settings.'))
    const msgs = body && Array.isArray(body.errorMessages) ? body.errorMessages : []
    const errs = body && body.errors && typeof body.errors === 'object' ? Object.values(body.errors) : []
    const detail = [...msgs, ...errs, body && typeof body.message === 'string' ? body.message : ''].filter((x) => typeof x === 'string' && x).join(' ')
    throw new Error(detail ? tr('Service error {status}: {detail}', { status: r.status, detail: detail.slice(0, 300) }) : tr('Service error {status}', { status: r.status }))
  }

  function key(v) {
    const m = typeof v === 'string' ? KEY.exec(v.trim()) : null
    if (!m) throw new Error(tr('key: use an issue key such as ABC-123, or the issue address'))
    return m[1]
  }

  function project(v) {
    const s = typeof v === 'string' ? v.trim().toUpperCase() : ''
    if (!PROJECT.test(s)) throw new Error(tr('project: use a project key such as ABC'))
    return s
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

  const limit = (v, def) => Math.min(Math.max(Number(v) || def, 1), 50)

  /** Atlassian 문서 형식(ADF)에서 글만 꺼낸다. 문단·목록·제목은 줄을 바꾼다 */
  function adfText(node) {
    if (!node || typeof node !== 'object') return ''
    if (node.type === 'text') return typeof node.text === 'string' ? node.text : ''
    if (node.type === 'hardBreak') return '\n'
    if (node.type === 'mention') return (node.attrs && node.attrs.text) || ''
    if (node.type === 'emoji') return (node.attrs && (node.attrs.text || node.attrs.shortName)) || ''
    const inner = (Array.isArray(node.content) ? node.content : []).map(adfText).join('')
    if (node.type === 'listItem') return `- ${inner.trim()}\n`
    if (['paragraph', 'heading', 'blockquote', 'codeBlock', 'rule', 'bulletList', 'orderedList', 'table', 'tableRow', 'panel'].includes(node.type)) return `${inner}\n`
    return inner
  }
  const plain = (doc) => adfText(doc).replace(/\n{3,}/g, '\n\n').trim()

  /** 일반 글을 ADF 문서로(빈 줄로 문단, 줄바꿈은 hardBreak) */
  function adfDoc(s) {
    const paras = s
      .replace(/\r\n?/g, '\n')
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
    return {
      type: 'doc',
      version: 1,
      content: paras.map((p) => ({
        type: 'paragraph',
        content: p.split('\n').flatMap((line, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line }] : [])]),
      })),
    }
  }

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

  /** 한 줄 안의 꾸밈: `코드`, **굵게**, [글](https://주소). 나머지는 글자 그대로 */
  function inline(s) {
    return s
      .split(/(`[^`\n]+`)/)
      .map((part, i) => {
        if (i % 2) return `<code>${esc(part.slice(1, -1))}</code>`
        return esc(part)
          .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
          .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>')
      })
      .join('')
  }

  /**
   * 일반 글(마크다운의 흔한 꼴)을 Confluence 저장 형식(XHTML)으로. 제목(#), 목록(-, *, 1.), 표(| … |), 코드 묶음(```), 문단(빈 줄)
   * 페이지에 들어갈 HTML을 사람이 쓴 것으로 받지 않는다: 모든 글자를 이스케이프하고 위의 꼴만 태그로 바꾼다
   */
  function storageOf(text) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n')
    const out = []
    let para = []
    const endPara = () => {
      if (para.length) out.push(`<p>${para.map(inline).join('<br/>')}</p>`)
      para = []
    }
    for (let i = 0; i < lines.length; ) {
      const line = lines[i]
      const t = line.trim()
      if (/^```/.test(t)) {
        endPara()
        const code = []
        for (i++; i < lines.length && !/^```/.test(lines[i].trim()); i++) code.push(lines[i])
        i++
        out.push(`<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[${code.join('\n').replace(/]]>/g, ']]]]><![CDATA[>')}]]></ac:plain-text-body></ac:structured-macro>`)
        continue
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(t)
      if (h) {
        endPara()
        out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`)
        i++
        continue
      }
      if (/^\|.*\|$/.test(t)) {
        endPara()
        const rows = []
        for (; i < lines.length && /^\|.*\|$/.test(lines[i].trim()); i++) rows.push(lines[i].trim())
        const cells = (r) => r.slice(1, -1).split('|').map((c) => c.trim())
        const sep = rows.length > 1 && /^\|[\s:|-]+\|$/.test(rows[1])
        const body = rows.filter((_, n) => !(sep && n === 1))
        out.push(`<table><tbody>${body.map((r, n) => `<tr>${cells(r).map((c) => (sep && n === 0 ? `<th>${inline(c)}</th>` : `<td>${inline(c)}</td>`)).join('')}</tr>`).join('')}</tbody></table>`)
        continue
      }
      const li = /^([-*]|\d+[.)])\s+(.*)$/.exec(t)
      if (li) {
        endPara()
        const ordered = /\d/.test(li[1])
        const items = []
        for (let m; i < lines.length && (m = /^([-*]|\d+[.)])\s+(.*)$/.exec(lines[i].trim())) && /\d/.test(m[1]) === ordered; i++) items.push(`<li>${inline(m[2])}</li>`)
        out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`)
        continue
      }
      if (!t) endPara()
      else para.push(t)
      i++
    }
    endPara()
    return out.join('')
  }

  /** Confluence 저장 형식(XHTML)에서 글만 */
  function storageText(html) {
    return String(html || '')
      .replace(/<(br|\/p|\/li|\/h[1-6]|\/tr|\/div|\/blockquote|\/pre)[^>]*>/gi, '\n')
      .replace(/<li[^>]*>/gi, '- ')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }

  /** 검색 결과의 이슈 하나 */
  function issue(i, base) {
    const f = (i && i.fields) || {}
    return {
      key: (i && i.key) || '',
      title: f.summary || '',
      status: (f.status && f.status.name) || '',
      type: (f.issuetype && f.issuetype.name) || '',
      project: (f.project && f.project.key) || '',
      priority: (f.priority && f.priority.name) || '',
      assignee: (f.assignee && f.assignee.displayName) || '',
      updated: f.updated || '',
      link: i && i.key ? `${base}/browse/${i.key}` : '',
    }
  }

  /** Confluence 검색 결과 하나 */
  function page(r, base) {
    const c = (r && r.content) || {}
    const rel = (r && r.url) || (c._links && c._links.webui) || ''
    return {
      id: String(c.id || ''),
      title: c.title || (r && r.title) || '',
      space: (r && r.resultGlobalContainer && r.resultGlobalContainer.title) || '',
      spaceKey: ((/\/spaces\/([^/?#]+)/.exec((r && r.resultGlobalContainer && r.resultGlobalContainer.displayUrl) || '') || [])[1]) || '',
      updated: (r && r.lastModified) || '',
      excerpt: String((r && r.excerpt) || '')
        .replace(/@@@(end)?hl@@@/g, '')
        .slice(0, 300),
      link: rel ? `${base}/wiki${rel.startsWith('/') ? rel : `/${rel}`}` : '',
    }
  }

  /** 부른 쪽에 따른 본문 한도. AI는 20만 자, 플러그인 코드(다른 플러그인·이 플러그인 화면)는 5 MB(UTF-8) */
  const AI_CHARS = 200000
  const CODE_BYTES = 5 * 1024 * 1024
  const fromAi = (meta) => !meta || meta.source !== 'plugin'

  /** UTF-8 바이트 수 */
  function utf8Len(s) {
    let n = 0
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      if (c < 0x80) n += 1
      else if (c < 0x800) n += 2
      else if (c >= 0xd800 && c <= 0xdbff) {
        n += 4
        i++
      } else n += 3
    }
    return n
  }

  /** 한도 안으로 자른다: { text, truncated }. 자를 때 글자 하나(이어진 두 칸)를 가르지 않는다 */
  function capped(s, meta) {
    if (fromAi(meta)) {
      if (s.length <= AI_CHARS) return { text: s, truncated: false }
      let end = AI_CHARS
      if (/[\ud800-\udbff]/.test(s[end - 1])) end--
      return { text: s.slice(0, end), truncated: true }
    }
    if (s.length * 3 <= CODE_BYTES || utf8Len(s) <= CODE_BYTES) return { text: s, truncated: false }
    let n = 0
    let i = 0
    for (; i < s.length; i++) {
      const c = s.charCodeAt(i)
      const w = c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c <= 0xdbff ? 4 : 3
      if (n + w > CODE_BYTES) break
      n += w
      if (w === 4) i++
    }
    return { text: s.slice(0, i), truncated: true }
  }

  /** 올릴 본문: 한도를 넘으면 자르지 않고 멈춘다 */
  function bodyText(v, meta) {
    const s = text(v, 'body', Number.MAX_SAFE_INTEGER, false)
    if (fromAi(meta) ? s.length > AI_CHARS : utf8Len(s) > CODE_BYTES)
      throw new Error(fromAi(meta) ? tr('{name}: up to {max} characters', { name: 'body', max: AI_CHARS }) : tr('body: up to 5 MB when a plugin calls this'))
    return s
  }

  /** CQL 따옴표 안에 넣을 글 */
  const cqlQuote = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

  return { AUTH, HEADERS, MINE, MY_PAGES, ISSUE_FIELDS, site, json, key, project, text, limit, plain, adfDoc, storageText, storageOf, capped, bodyText, fromAi, issue, page, cqlQuote }
})()

// ---- core.js ----
// Atlassian 플러그인의 코드 부분. 앱이 띄운 숨은 창에서 돈다(Node 없음, krillspace 객체만 있음).
// 명령: status, myIssues, searchIssues, issue(설명·댓글 읽기), comment·createIssue(쓰기, 앱의 승인), searchPages, page, spaces, children,
//       createPage·updatePage·trashPage(Confluence 쓰기, 앱의 승인),
// 본문 한도는 부른 쪽(handle의 둘째 인자 meta.source)에 따라: AI는 20만 자, 플러그인 코드는 5 MB(at.js의 capped·bodyText).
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
  krillspace.handle(name, async (args, meta) => {
    await I18N.load(krillspace.call)
    return fn(args || {}, meta || {})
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

/** 본문 꼴: markdown(기본, 우리가 저장 형식으로 바꾼다)이나 storage(Confluence 저장 형식 그대로) */
function formatOf(v) {
  if (v === undefined || v === null || v === '') return 'markdown'
  if (v !== 'markdown' && v !== 'storage') throw new Error(tr('format: markdown or storage'))
  return v
}

/** 공간 ID → key. 모르면 '' */
async function spaceKeyOf(spaceId) {
  if (!/^\d{1,20}$/.test(String(spaceId || ''))) return ''
  try {
    const { body } = await get(`/wiki/api/v2/spaces/${spaceId}`)
    return (body && body.key) || ''
  } catch {
    return ''
  }
}

handle('page', async (args, meta) => {
  const id = pageId(args.id, 'id')
  const format = args.format === undefined || args.format === '' ? 'text' : args.format
  if (format !== 'text' && format !== 'storage') throw new Error(tr('format: text or storage'))
  const { base, body } = await get(`/wiki/api/v2/pages/${id}?body-format=storage`)
  const raw = (body && body.body && body.body.storage && body.body.storage.value) || ''
  const out = {
    id,
    title: (body && body.title) || '',
    link: pageLink(base, body),
    version: Number(body && body.version && body.version.number) || 0,
    parentId: String((body && body.parentId) || ''),
    spaceKey: await spaceKeyOf(body && body.spaceId),
  }
  if (format === 'storage') {
    const c = AT.capped(raw, meta)
    return { ...out, storage: c.text, truncated: c.truncated }
  }
  const all = AT.storageText(raw)
  return { ...out, text: all.slice(0, 20000), truncated: all.length > 20000 }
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

handle('createPage', async (args, meta) => {
  const title = AT.text(args.title, 'title', 255, true)
  const format = formatOf(args.format)
  const text = AT.bodyText(args.body, meta)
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
  const { base, body } = await send('/wiki/api/v2/pages', 'POST', { spaceId, status: 'current', title, ...(parentId ? { parentId } : {}), body: { representation: 'storage', value: format === 'storage' ? text : AT.storageOf(text) } })
  return { id: String((body && body.id) || ''), title, version: Number(body && body.version && body.version.number) || 1, link: pageLink(base, body) }
})

handle('updatePage', async (args, meta) => {
  const id = pageId(args.id, 'id')
  const format = formatOf(args.format)
  const text = AT.bodyText(args.body, meta)
  const title = AT.text(args.title, 'title', 255, false)
  const message = AT.text(args.message, 'message', 500, false)
  const mode = args.mode === undefined ? 'append' : args.mode
  if (mode !== 'append' && mode !== 'replace') throw new Error(tr('mode: append or replace'))
  const expect = args.version === undefined || args.version === null ? 0 : Number(args.version)
  if (args.version !== undefined && args.version !== null && !(Number.isInteger(expect) && expect >= 1)) throw new Error(tr('version: a version number from page'))
  if (!text && !title) throw new Error(tr('Give body or title.'))
  const { body: now } = await get(`/wiki/api/v2/pages/${id}?body-format=storage`)
  const version = Number(now && now.version && now.version.number) || 0
  if (!version) throw new Error(tr('Could not read the version of that page.'))
  // 읽은 뒤 누가 고쳤으면 덮어쓰지 않는다
  if (expect && expect !== version) throw new Error(tr('The page changed after you read it (version {expect} → {now}). Read it again with page and redo the edit.', { expect, now: version }))
  const old = (now && now.body && now.body.storage && now.body.storage.value) || ''
  const add = !text ? '' : format === 'storage' ? text : AT.storageOf(text)
  const value = !text ? old : mode === 'replace' ? add : old + add
  const put = { id, status: 'current', title: title || (now && now.title) || '', body: { representation: 'storage', value }, version: { number: version + 1, message: message || 'Krillspace' } }
  const { base, body } = await send(`/wiki/api/v2/pages/${id}`, 'PUT', put)
  return { id, title: put.title, version: version + 1, link: pageLink(base, body) }
})

// 휴지통으로만 보낸다(purge를 붙이지 않는다). Confluence의 휴지통에서 되살릴 수 있다
handle('trashPage', async (args) => {
  const id = pageId(args.id, 'id')
  const { body } = await get(`/wiki/api/v2/pages/${id}`)
  if (!body || body.status !== 'current') throw new Error(tr('Only a published page can be moved to the trash.'))
  await request(`/wiki/api/v2/pages/${id}`, { method: 'DELETE' })
  return { id, title: body.title || '', trashed: true }
})

handle('children', async (args) => {
  const id = pageId(args.id, 'id')
  const n = Math.min(Math.max(Number(args.limit) || 50, 1), 250)
  const cursor = AT.text(args.cursor, 'cursor', 2000, false)
  if (cursor && !/^[A-Za-z0-9._~%=+/-]+$/.test(cursor)) throw new Error(tr('cursor: use the cursor that children gave'))
  const q = new URLSearchParams({ limit: String(n), ...(cursor ? { cursor } : {}) })
  const { body } = await get(`/wiki/api/v2/pages/${id}/children?${q}`)
  const next = (body && body._links && body._links.next) || ''
  const more = /[?&]cursor=([^&]+)/.exec(next)
  return {
    pages: ((body && body.results) || []).map((p) => ({ id: String(p.id || ''), title: p.title || '', status: p.status || '' })),
    ...(more ? { cursor: decodeURIComponent(more[1]) } : {}),
  }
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
