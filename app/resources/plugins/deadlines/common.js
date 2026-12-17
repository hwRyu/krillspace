// 일정·마감 플러그인의 두 화면(대화 위 위젯, 입력 칸 창)이 함께 쓰는 것: 앱과 말하기, 작은 사전, 날짜 글.
// 격리된 프레임에서 돌고 앱과는 postMessage로만 말한다. 일정 제목·장소는 남이 쓴 글일 수 있으니 textContent로만 그린다.
// 이 파일의 한국어 줄은 사전 값이라 줄 끝에 i18n-ok를 붙여 scripts/check-i18n.ts가 건너뛰게 한다.
/* exported K, tr, call, el, $, dayStart, addDays, startOf, dayText, timeText, keyOf, onMessage */
'use strict'

const K = (() => {
  const KO = {
    Today: '오늘', // i18n-ok
    'This week': '이번 주', // i18n-ok
    'All day': '종일', // i18n-ok
    'No events for this project today or this week.': '오늘과 이번 주에 이 업무의 일정이 없습니다.', // i18n-ok
    'Add events with + or ask the AI in this conversation to create one.': '+로 일정을 붙이거나, 이 대화에서 AI에게 일정을 만들어 달라고 하세요.', // i18n-ok
    'Add events to this project': '이 업무에 일정 붙이기', // i18n-ok
    'Add to this project': '이 업무에 붙이기', // i18n-ok
    'Events in the next two weeks that are not in any project': '앞으로 2주 동안 어느 업무에도 안 붙은 일정', // i18n-ok
    'Every event in the next two weeks is already in a project.': '앞으로 2주의 일정은 모두 업무에 붙어 있습니다.', // i18n-ok
    'Not in a project yet (this week)': '아직 업무에 안 붙은 일정(이번 주)', // i18n-ok
    'Every event this week is in a project.': '이번 주 일정은 모두 업무에 붙어 있습니다.', // i18n-ok
    'Add to…': '업무에 붙이기…', // i18n-ok
    'Mark as deadline': '마감으로 표시', // i18n-ok
    'Not a deadline': '마감 표시 빼기', // i18n-ok
    Close: '닫기', // i18n-ok
    Reload: '새로 고침', // i18n-ok
    'D-day': 'D-day', // i18n-ok
    'Something went wrong.': '문제가 생겼습니다.', // i18n-ok
    Duration: '회의 길이', // i18n-ok
    'From {h}': '{h}시부터', // i18n-ok
    'To {h}': '{h}시까지', // i18n-ok
    '{n} min': '{n}분', // i18n-ok
    '{n} hr': '{n}시간', // i18n-ok
    'Free times in the next 5 working days': '앞으로 5일(평일)의 비는 시간', // i18n-ok
    'Pick the times to offer, then insert them.': '제안할 시간을 고른 뒤 넣으세요.', // i18n-ok
    'No free time of that length.': '그 길이로 비는 시간이 없습니다.', // i18n-ok
    Insert: '넣기', // i18n-ok
    'Possible meeting times:': '가능한 회의 시간:', // i18n-ok
    'Some calendars could not be read. Check them in the Calendar tab.': '읽지 못한 캘린더가 있습니다. 일정 탭에서 확인하세요.', // i18n-ok
  }
  let lang = 'en'
  function tr(text, vars) {
    const base = lang === 'ko' && Object.prototype.hasOwnProperty.call(KO, text) ? KO[text] : text
    return vars ? base.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m)) : base
  }
  async function load() {
    try {
      const r = await call('krillspace.locale', {})
      lang = r && r.lang === 'ko' ? 'ko' : 'en'
    } catch {
      lang = 'en'
    }
  }
  function translatePage(root) {
    if (lang === 'en') return
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const k = (n.nodeValue || '').trim()
      if (k && Object.prototype.hasOwnProperty.call(KO, k)) n.nodeValue = n.nodeValue.replace(k, () => KO[k])
    }
    for (const e of root.querySelectorAll('[title], [aria-label]'))
      for (const a of ['title', 'aria-label']) {
        const k = e.getAttribute(a)
        if (k && Object.prototype.hasOwnProperty.call(KO, k)) e.setAttribute(a, KO[k])
      }
  }
  return { tr, load, translatePage, locale: () => (lang === 'ko' ? 'ko-KR' : 'en-US') }
})()
const tr = K.tr

let seq = 0
const waiting = new Map()
function call(command, args) {
  return new Promise((resolve, reject) => {
    const id = ++seq
    waiting.set(id, { resolve, reject })
    parent.postMessage({ krillspacePlugin: 1, type: 'call', id, command, args: args || {} }, '*')
  })
}

const $ = (id) => document.getElementById(id)
function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
/** 일정의 시작을 이 컴퓨터 시각의 Date로(종일 일정은 그날 0시) */
const startOf = (e) => (e.allDay ? new Date(`${e.start.slice(0, 10)}T00:00:00`) : new Date(e.start))
const dayText = (d) => new Intl.DateTimeFormat(K.locale(), { month: 'numeric', day: 'numeric', weekday: 'short' }).format(d)
const timeText = (e) => (e.allDay ? tr('All day') : new Intl.DateTimeFormat(K.locale(), { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(e.start)))
const keyOf = (e) => `${e.source}\n${e.id}`

/** 앱의 메시지: 명령의 답, 처음 알림(init), 업무·대화가 바뀜(context), 앱 이벤트 */
function onMessage(handlers) {
  window.addEventListener('message', (ev) => {
    const m = ev.data
    if (!m || m.krillspacePlugin !== 1) return
    if (m.type === 'result') {
      const w = waiting.get(m.id)
      waiting.delete(m.id)
      if (w) (m.ok ? w.resolve(m.value) : w.reject(m.error))
    } else if (m.type === 'init') handlers.init?.(m)
    else if (m.type === 'context') handlers.context?.(m)
    else if (m.type === 'event') handlers.event?.(m.event)
  })
  parent.postMessage({ krillspacePlugin: 1, type: 'ready' }, '*')
}
