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
