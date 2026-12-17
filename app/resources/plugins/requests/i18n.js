// 요청 현황판 플러그인의 작은 사전. 플러그인은 앱의 t()를 쓸 수 없으므로(격리된 창) 따로 둔다.
// 소스의 글은 영어, 한국어는 이 사전에서 찾는다. 언어는 앱이 krillspace.locale로 알려 준다(못 받으면 영어).
// 이 파일의 한국어 줄은 사전 값이라 줄 끝에 i18n-ok를 붙여 scripts/check-i18n.ts가 건너뛰게 한다.
/* exported I18N, tr */
'use strict'

const I18N = (() => {
  const KO = {
    'This tab shows the requests in a channel. Add it to a channel with the "+" above the channel.': '이 탭은 채널의 요청을 모아 보여 줍니다. 채널 위의 "+"로 채널에 더해 주세요.', // i18n-ok
    "This workspace isn't open to this plugin yet. Open it under Plugins on the left (Request Board), then press Refresh here.": '이 워크스페이스를 아직 이 플러그인에 열어 주지 않았습니다. 왼쪽의 플러그인 탭(Request Board)에서 열어 준 뒤, 여기서 새로 고침을 누르세요.', // i18n-ok
    Refresh: '새로 고침', // i18n-ok
    'Waiting for me': '나를 기다림', // i18n-ok
    Waiting: '대기', // i18n-ok
    Done: '끝남', // i18n-ok
    All: '모두', // i18n-ok
    'Showing the newest 200. Older requests are in the channel.': '새것부터 200건을 보입니다. 더 오래된 요청은 채널에 있습니다.', // i18n-ok
    'No requests here yet. Send a form with response buttons in this channel and it appears here.': '아직 요청이 없습니다. 이 채널에 응답 단추가 달린 양식을 보내면 여기에 모입니다.', // i18n-ok
    'Nothing is waiting for you.': '나를 기다리는 요청이 없습니다.', // i18n-ok
    'Nothing is waiting.': '기다리는 요청이 없습니다.', // i18n-ok
    'Nothing is done yet.': '끝난 요청이 없습니다.', // i18n-ok
    'My turn': '내 차례', // i18n-ok
    Request: '요청', // i18n-ok
    'From {name}': '{name} 요청', // i18n-ok
    'From {name} → {who}': '{name} → {who}', // i18n-ok
    'By {name} · {when}': '{name} 응답 · {when}', // i18n-ok
    'Waiting {age}': '{age}째 대기', // i18n-ok
    '{n} min': '{n}분', // i18n-ok
    '{n} hr': '{n}시간', // i18n-ok
    '{n} d': '{n}일', // i18n-ok
    'Open the message': '메시지로 이동', // i18n-ok
    'Something went wrong.': '문제가 생겼습니다.', // i18n-ok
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
