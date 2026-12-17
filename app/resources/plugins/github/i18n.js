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
