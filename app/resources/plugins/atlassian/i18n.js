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
