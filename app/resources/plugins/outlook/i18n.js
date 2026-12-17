// 일정 플러그인의 작은 사전. 플러그인은 앱의 t()를 쓸 수 없으므로(격리된 창) 따로 둔다.
// 소스의 글은 영어, 한국어는 이 사전에서 찾는다. 언어는 앱이 krillspace.locale로 알려 준다(못 받으면 영어).
// 화면(panel.js), 코드(core.js), 공통 함수(common.js), 서비스 연결부(provider.js)보다 먼저 읽힌다.
// 이 파일의 한국어 줄은 사전 값이라 줄 끝에 i18n-ok를 붙여 scripts/check-i18n.ts가 건너뛰게 한다.
/* exported I18N, tr */
'use strict'

const I18N = (() => {
  const KO = {
    // ---- 할 일(Google Tasks, Microsoft To Do) ----
    'To search Drive files from the app, also enable the "Google Drive API" and turn on file search below.': '앱에서 Drive 파일을 찾으려면 "Google Drive API"도 사용 설정하고 아래의 파일 찾기를 켭니다.', // i18n-ok
    'To search OneDrive files from the app, also add the delegated permission Files.Read and turn on file search below.': '앱에서 OneDrive 파일을 찾으려면 위임된 권한 Files.Read도 더하고 아래의 파일 찾기를 켭니다.', // i18n-ok
    'due: must be YYYY-MM-DD': 'due: YYYY-MM-DD 모양이어야 합니다', // i18n-ok
    'id: not a task id from this plugin': 'id: 이 플러그인이 준 할 일 ID가 아닙니다', // i18n-ok
    'done: must be true or false': 'done: true나 false여야 합니다', // i18n-ok
    'Sign in again from the Plugins screen to allow access to tasks and files': '할 일·파일에 접근하도록 플러그인 화면에서 다시 로그인하세요', // i18n-ok
    'Also search {name} files from the app (asks for read access to your files)': '앱에서 {name} 파일도 찾기(내 파일을 읽을 권한을 청합니다)', // i18n-ok
    'Saved. Sign in again to allow file search.': '저장했습니다. 파일 검색을 허락하도록 다시 로그인하세요.', // i18n-ok
    "File search is off. Turn it on in this plugin's settings and sign in again": '파일 검색이 꺼져 있습니다. 이 플러그인의 설정에서 켜고 다시 로그인하세요', // i18n-ok
    'This file is not text and cannot be read here. Open its link instead': '이 파일은 글이 아니어서 여기서 읽지 못합니다. 링크로 여세요', // i18n-ok
    'The file is too big to read here (up to {max} MB). Open its link instead': '파일이 너무 커서 여기서 읽지 못합니다({max} MB까지). 링크로 여세요', // i18n-ok
    'There is no task list in Microsoft To Do': 'Microsoft To Do에 할 일 목록이 없습니다', // i18n-ok
    // ---- 화면(index.html) ----
    Calendar: '일정', // i18n-ok
    Settings: '설정', // i18n-ok
    'Sign out': '로그아웃', // i18n-ok
    'Set up connection': '연결 준비', // i18n-ok
    'This plugin came without a client ID, so it signs in with your own OAuth client. Create one, then enter it under "connection info" at the top of this screen. You only need to do this once.': '이 플러그인에는 클라이언트 ID가 담겨 있지 않아 내 계정의 OAuth 클라이언트로 로그인합니다. 하나 만든 뒤 이 화면 맨 위의 "연결 정보"에 넣어 주세요. 한 번만 하면 됩니다.', // i18n-ok
    'Calendars to show': '보여 줄 캘린더', // i18n-ok
    Save: '저장', // i18n-ok
    Back: '돌아가기', // i18n-ok
    "Sign in to see your events. Your browser will open, and you'll come back here after you sign in.": '일정을 보려면 로그인하세요. 브라우저가 열리고, 로그인하면 이 화면으로 돌아옵니다.', // i18n-ok
    'Sign in': '로그인', // i18n-ok
    'Previous week': '이전 주', // i18n-ok
    Today: '오늘', // i18n-ok
    'Next week': '다음 주', // i18n-ok
    Refresh: '새로 고침', // i18n-ok
    'Add event': '일정 추가', // i18n-ok
    Title: '제목', // i18n-ok
    'All day': '종일', // i18n-ok
    'Location (optional)': '장소(없어도 됨)', // i18n-ok
    'Attendee emails (comma-separated, optional)': '참석자 전자 우편(쉼표로 나눔, 없어도 됨)', // i18n-ok
    'Send invitations to attendees': '참석자에게 초대 메일 보내기', // i18n-ok
    Create: '만들기', // i18n-ok

    // ---- 화면(panel.js) ----
    'Something went wrong.': '처리하지 못했습니다.', // i18n-ok
    'Signed in': '로그인됨', // i18n-ok
    'Not signed in': '로그인 전', // i18n-ok
    'Not set up': '설정 전', // i18n-ok
    'Enter a title.': '제목을 넣어 주세요.', // i18n-ok
    'Choose a date.': '날짜를 골라 주세요.', // i18n-ok
    'Enter the start and end times.': '시작과 끝 시간을 넣어 주세요.', // i18n-ok
    'Saved.': '저장했습니다.', // i18n-ok
    '{name} (default)': '{name} (기본)', // i18n-ok
    'Sign in in your browser…': '브라우저에서 로그인해 주세요…', // i18n-ok
    'Signed in.': '로그인했습니다.', // i18n-ok
    'Signed out.': '로그아웃했습니다.', // i18n-ok
    'Loading…': '불러오는 중…', // i18n-ok
    'There are too many events, so only some are shown.': '일정이 많아 일부만 보입니다.', // i18n-ok
    "Couldn't read {count} calendars.": '캘린더 {count}개는 읽지 못했습니다.', // i18n-ok
    'No events in this period.': '이 기간에 일정이 없습니다.', // i18n-ok
    '{date} · Today': '{date} · 오늘', // i18n-ok
    'Meeting note': '회의 노트', // i18n-ok
    'Create a meeting note from this event': '이 일정으로 회의 노트를 만듭니다', // i18n-ok
    '{count} attendees': '참석 {count}명', // i18n-ok
    'Online meeting': '온라인 회의', // i18n-ok
    'When: {date} {time}': '일시: {date} {time}', // i18n-ok
    'Location: {location}': '장소: {location}', // i18n-ok
    'Organizer: {organizer}': '주최: {organizer}', // i18n-ok
    'Attendees: {people}': '참석: {people}', // i18n-ok
    'Meeting link: <{link}>': '회의 링크: <{link}>', // i18n-ok
    'Source: {source}': '출처: {source}', // i18n-ok
    Agenda: '안건', // i18n-ok
    Notes: '메모', // i18n-ok
    'Action items': '할 일', // i18n-ok
    'Meeting note {stamp}': '회의 노트 {stamp}', // i18n-ok
    'Created note: {title}': '노트를 만들었습니다: {title}', // i18n-ok
    'Event created.': '일정을 만들었습니다.', // i18n-ok

    // ---- 입력 확인, 서비스 오류(common.js, core.js, provider.js) ----
    '{name}: must be YYYY-MM-DD or an ISO time (e.g. 2026-12-12T14:00)': '{name}: YYYY-MM-DD 또는 ISO 시각(예: 2026-12-12T14:00)이어야 합니다', // i18n-ok
    '{name}: unreadable time': '{name}: 읽을 수 없는 시각입니다', // i18n-ok
    'days: must be an integer from 1 to {max}': 'days: 1~{max}의 정수여야 합니다', // i18n-ok
    'to must be after from': 'to는 from보다 뒤여야 합니다', // i18n-ok
    'Can read up to {max} days at a time': '한 번에 {max}일까지 읽습니다', // i18n-ok
    '{name}: must not be empty': '{name}: 비어 있습니다', // i18n-ok
    '{name}: must be text': '{name}: 글이어야 합니다', // i18n-ok
    '{name}: up to {max} characters': '{name}: {max}자까지입니다', // i18n-ok
    'start: all-day events use YYYY-MM-DD': 'start: 종일 일정은 YYYY-MM-DD', // i18n-ok
    'end: an all-day event must end on a later date than its start (use the next day)': 'end: 종일 일정의 끝은 시작보다 뒤 날짜(그다음 날을 넣음)', // i18n-ok
    'end must be after start': 'end는 start보다 뒤여야 합니다', // i18n-ok
    'An event can last up to 14 days': '한 일정은 14일까지입니다', // i18n-ok
    'attendees: a list of email addresses (up to 50)': 'attendees: 전자 우편 주소 목록(50개까지)', // i18n-ok
    "attendees: some entries aren't email addresses": 'attendees: 전자 우편 주소가 아닌 것이 있습니다', // i18n-ok
    'Service error {status}': '서비스 오류 {status}', // i18n-ok
    'Service error {status}: {detail}': '서비스 오류 {status}: {detail}', // i18n-ok
    'Not signed in to {name}. Sign in from the Plugins screen in the app': '{name}에 로그인하지 않았습니다. 앱의 플러그인 화면에서 로그인해야 합니다', // i18n-ok
    '(No title)': '(제목 없음)', // i18n-ok
    'Outlook sends invitations to attendees. To send them, ask with notify: true': 'Outlook은 참석자에게 초대 메일을 보냅니다. 보내려면 notify: true로 청하세요', // i18n-ok

    // ---- 연결 준비 안내(provider.js의 setup) ----
    'In the Google Cloud console (console.cloud.google.com), create a project and enable the "Google Calendar API" and the "Google Tasks API".': 'Google Cloud 콘솔(console.cloud.google.com)에서 프로젝트를 만들고 "Google Calendar API"와 "Google Tasks API"를 사용 설정합니다.', // i18n-ok
    'Set up the "OAuth consent screen". If the app isn\'t published yet, add the account you\'ll use under "Test users".': '"OAuth 동의 화면"을 만들고, 게시 전이면 "테스트 사용자"에 쓸 계정을 더합니다.', // i18n-ok
    'Go to "Credentials" → "Create OAuth client ID" and choose "Desktop app" as the application type.': '"사용자 인증 정보" → "OAuth 클라이언트 ID 만들기" → 애플리케이션 유형은 "데스크톱 앱"을 고릅니다.', // i18n-ok
    'Enter the client ID and client secret you created under "connection info" at the top of this screen. They\'re locked in this device\'s keychain and sent only to Google.': '만든 클라이언트 ID와 클라이언트 보안 비밀을 이 화면 맨 위의 "연결 정보"에 넣습니다. 이 기기의 키 저장소로 잠가 두고 Google에만 보냅니다.', // i18n-ok
    'In the Microsoft Entra admin center (entra.microsoft.com), create an app with "App registrations" → "New registration". Choose the account type that fits the accounts you\'ll use (to also use personal accounts, choose "Accounts in any organizational directory and personal Microsoft accounts").': 'Microsoft Entra 관리 센터(entra.microsoft.com) → "앱 등록" → "새 등록"으로 앱을 만듭니다. 계정 유형은 쓸 계정에 맞게 고릅니다(개인 계정도 쓰려면 "모든 조직 디렉터리의 계정 및 개인 Microsoft 계정").', // i18n-ok
    'In "Authentication" → "Add a platform" → "Mobile and desktop applications", add http://localhost as a custom redirect URI. Turn on "Allow public client flows".': '"인증" → "플랫폼 추가" → "모바일 및 데스크톱 애플리케이션"에서 사용자 지정 리디렉션 URI로 http://localhost 를 더합니다. "공용 클라이언트 흐름 허용"을 켭니다.', // i18n-ok
    'In "API permissions", add the Microsoft Graph delegated permissions Calendars.ReadWrite, Tasks.ReadWrite, User.Read, and offline_access.': '"API 권한"에 Microsoft Graph의 위임된 권한 Calendars.ReadWrite, Tasks.ReadWrite, User.Read, offline_access를 더합니다.', // i18n-ok
    'Enter the Application (client) ID from "Overview" under "connection info" at the top of this screen. No client secret is needed (PKCE is used).': '"개요"의 애플리케이션(클라이언트) ID를 이 화면 맨 위의 "연결 정보"에 넣습니다. 클라이언트 비밀은 필요 없습니다(PKCE 사용).', // i18n-ok
  }

  let lang = 'en'

  /** 영어 문구를 지금 언어로. {name} 자리에 vars의 값을 넣는다(넣은 값은 다시 바꾸지 않는다) */
  function tr(s, vars) {
    const text = lang === 'ko' && Object.prototype.hasOwnProperty.call(KO, s) ? KO[s] : s
    if (!vars) return text
    return text.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m))
  }

  /** 앱에서 화면 언어를 받는다. call은 krillspace.call(코드) 또는 화면의 call. 못 받으면 영어 */
  async function load(call) {
    try {
      const r = await call('krillspace.locale', {})
      lang = r && r.lang === 'ko' ? 'ko' : 'en'
    } catch {
      lang = 'en'
    }
    return lang
  }

  /**
   * index.html의 고정 글(영어로 쓴 글, title, placeholder)을 지금 언어로 바꾼다.
   * 화면이 뜰 때 서비스의 글을 그리기 전에 한 번만 부른다(사전에 있는 글만 바꾼다)
   */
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
