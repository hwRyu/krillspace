// 한국어 사전: 영어 문구 → 한국어. 키는 소스의 t('...')에 쓴 영어 그대로
// 기본 제공 일정 플러그인(plugins-src/calendar)의 plugin.json 설명과 명령 제목(commands.json의 title).
// 플러그인 화면 안의 글은 플러그인의 사전(plugins-src/calendar/common/i18n.js)에 있다.
export const plugins: Record<string, string> = {
  // plugin.json의 description
  'View your Google Calendar events, create meeting notes from them, and let AI read and create events. Sign-in uses your own Google Cloud OAuth client.':
    'Google Calendar의 일정을 보고, 일정으로 회의 노트를 만들고, AI가 일정을 읽고 만들게 합니다. 로그인은 내 Google Cloud의 OAuth 클라이언트로 합니다.',
  'View your Outlook (Microsoft 365, Outlook.com) events, create meeting notes from them, and let AI read and create events. Sign-in uses your own Microsoft Entra app registration.':
    'Outlook(Microsoft 365, Outlook.com)의 일정을 보고, 일정으로 회의 노트를 만들고, AI가 일정을 읽고 만들게 합니다. 로그인은 내 Microsoft Entra 앱 등록으로 합니다.',
  // 요청 현황판(plugins-src/requests)의 설명과 채널 탭 제목
  "A channel tab that gathers the channel's requests (form messages with response buttons): which are waiting, which are done, and which are waiting for you. Click one to jump to its message.":
    '채널의 요청(응답 단추가 달린 양식 메시지)을 모아 보는 채널 탭입니다. 대기 중인 것, 끝난 것, 나를 기다리는 것을 한눈에 보고, 누르면 그 메시지로 갑니다.',
  Requests: '요청 현황',
  // commands.json의 title
  'Connection status': '연결 상태',
  'Calendar list': '캘린더 목록',
  'Read events': '일정 읽기',
  'Create event': '일정 만들기',
}
