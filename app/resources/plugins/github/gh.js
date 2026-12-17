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
