<div align="center">

<img src="app/resources/icon/icon.png" width="112" alt="Krillspace 아이콘">

# Krillspace

**노트, 팀 채팅, 파일, 일정, 터미널, 그리고 AI 에이전트를 한 창에.**

[![최신 판](https://img.shields.io/github/v/release/hwRyu/krillspace?label=%EC%B5%9C%EC%8B%A0%20%ED%8C%90&color=2f6fde)](https://github.com/hwRyu/krillspace/releases/latest)
![macOS · Windows](https://img.shields.io/badge/macOS%20%C2%B7%20Windows-555)

[내려받기](https://github.com/hwRyu/krillspace/releases/latest) · [기능](#기능) · [처음 쓰기](#처음-쓰기) · [사용 안내](app/resources/guide/Krillspace%20Guide.md) · [플러그인 만들기](app/resources/guide/Krillspace%20Plugin%20Guide.md)

<img src="docs/images/work.png" width="880" alt="작업 화면: AI가 회의록과 채널 글, 할 일을 보고 내일 설계 검토를 준비한 답. 오른쪽에는 오늘 일정과 할 일">

</div>

Krillspace는 맥과 윈도우에서 쓰는 데스크톱 업무 앱입니다. "내일 회의 준비해 줘"라고 적으면, 내 컴퓨터에 설치된 **Claude Code**나 **Codex**가 앱의 노트·채팅·파일·일정을 직접 찾아 읽고 일합니다.

*A desktop workspace for macOS and Windows that brings notes, team chat, files, calendar, a terminal and AI agents (Claude Code, Codex) into one window. Your data stays on your own computer; there is no central server.*

## 무엇이 다른가

- **AI가 내 업무 자료를 함께 봅니다.** 자료를 복사해 붙여 넣지 않아도 됩니다. 에이전트가 노트, 채널, 파일, 일정을 앱의 도구로 다룹니다.
- **바꾸기 전에 묻습니다.** 읽기는 바로 하고, 노트를 고치거나 메시지를 보내는 일은 승인 창에서 허용해야 합니다.
- **내 컴퓨터에 남습니다.** 중앙 서버가 없습니다. 노트는 내 폴더의 마크다운 파일이고, 팀 채팅은 팀원의 기기끼리 암호화해 주고받습니다.
- **쓰던 구독을 그대로 씁니다.** 앱이 AI 모델을 직접 부르지 않으므로, 이미 로그인해 둔 에이전트로 돕니다. 맡긴 일의 내용은 그 에이전트의 서비스(Anthropic, OpenAI)로 갑니다.

## 기능

| | |
| --- | --- |
| [AI에게 맡기기](#ai에게-맡기기) | 업무별 대화, 승인, 예약, 일하는 중 끼어들기 |
| [팀 채팅](#팀-채팅) | 채널, 스레드, 공유 노트, 양식과 승인 단추 |
| [노트](#노트) | 보며 쓰는 마크다운, 표와 그림, 자료 링크 |
| [파일](#파일) | 이름으로 바로 찾기, 문서 미리보기, 여러 칸 탐색기 |
| [일정과 할 일](#일정과-할-일) | 내 일정, Google·Outlook, 한 줄로 추가 |
| [터미널](#터미널) | 탭과 칸 나누기, 에이전트 자동 연결 |
| [폰에서 쓰기](#폰에서-쓰기) | 폰 브라우저에서 이 PC에 일 맡기기 |
| [플러그인](#플러그인) | GitHub, Jira, 데이터베이스, 직접 만든 화면 |

### AI에게 맡기기

업무(작업 폴더)마다 대화를 여러 개 열고 동시에 일을 맡깁니다.

- **승인**: 바꾸는 일은 무엇을 하려는지 보여 주고 묻습니다. 믿는 일은 "이 업무에서 항상 허용"으로 넘깁니다.
- **AI 고르기**: 새 대화를 시작할 때 Claude Code와 Codex 가운데 고릅니다.
- **모드**: 대화마다 보통, 계획만, 묻지 않고 가운데 고릅니다.
- **끼어들기**: AI가 일하는 중에 "표로 정리해 줘"처럼 말을 더하면 다음 단계에서 반영합니다.
- **자료 붙이기**: `#`으로 노트·채널·파일·일정을 가리키고, 파일이나 캡처한 그림은 끌어다 놓거나 붙여 넣습니다.
- **예약**: 정한 시간이나 간격마다, 일정이 시작될 때, 채널에 글이 올라올 때 저절로 돌립니다.
- **빠른 AI 질의**: 다른 프로그램을 쓰다가도 단축키(맥 ⌃⇧Space, 윈도우 Ctrl+Alt+Space)로 작은 창을 띄워 묻습니다.
- **업무마다 다른 AI**: 지침, 스킬, 서브에이전트, MCP 서버, 훅, 쓸 플러그인, 기억 노트를 업무별로 정합니다. 업무 설정은 파일로 내보내 나눌 수 있습니다.

<img src="docs/images/approval.png" width="720" alt="승인 창: AI가 일정을 만들려고 할 때 제목과 시각, 장소를 보여 주고 거부, 항상 허용, 이번만 허용을 고르게 한다">

| 에이전트 | 되는 것 |
| --- | --- |
| **Claude Code** | 위의 모든 기능 |
| **Codex CLI** | 맡기기, 앱 도구와 승인, 끼어들기, 그림 붙이기. 업무에 넣은 MCP 서버·스킬·훅은 아직 넘기지 않습니다. 작업 폴더에서 허락한 범위를 벗어나는 일은 묻지 않고 하지 않습니다 |

둘 다 없어도 노트, 채팅, 파일, 일정, 터미널은 그대로 쓸 수 있습니다.

### 팀 채팅

초대 코드와 암호로 워크스페이스에 들어오면 채널, 비공개 채널, 다이렉트 메시지, 스레드, 반응, 멘션, 파일 첨부를 씁니다.

<img src="docs/images/chat.png" width="880" alt="채팅 화면: 개발 채널의 대화와, 승인·반려 단추가 달린 배포 승인서 양식">

- **공유 노트**: 채널에서 같은 노트를 함께 고칩니다.
- **채널 탭**: 자주 보는 노트, 사이트, 플러그인 화면을 채널 위에 둡니다.
- **양식과 워크플로**: 배포 승인서 같은 양식을 만들고, 승인·반려 단추를 누르면 답글이나 다음 양식으로 이어지게 합니다.
- **일정 카드**: 채널에 일정을 올리고 참석 여부를 답합니다.

기기끼리는 세 길로 이어지고, 셋이 동시에 돕니다. 내용은 워크스페이스 키로 암호화합니다.

| 길 | 잘 맞는 때 | 준비할 것 |
| --- | --- | --- |
| 직접 연결 | 같은 사무실, 같은 와이파이 | 없음(저절로 찾음) |
| WebRTC | 집과 회사처럼 다른 네트워크 | 연결을 이어 줄 시그널 서버 주소. 방화벽이 엄격하면 TURN 서버도 |
| 공유 폴더 | 켜 있는 시간이 서로 다를 때 | Google Drive, Dropbox, OneDrive, NAS 같은 폴더 |

### 노트

노트는 내 폴더의 `.md` 파일입니다. 다른 편집기나 AI가 고쳐도 바로 반영됩니다.

<img src="docs/images/notes.png" width="880" alt="노트 화면: 회의록에 표와 mermaid 흐름도가 그려진 모습">

- 쓰는 자리에서 표, 할 일, 코드, mermaid 그림이 모양대로 보입니다.
- `/`로 표·날짜·오늘 일정을 넣고, `#`으로 다른 노트와 파일, 채널 글을 잇습니다. 노트 이름을 바꿔도 링크는 이어집니다.
- 노트 안에서 찾고 바꾸며, PDF로 내보냅니다.

### 파일

이름 몇 글자로 파일을 바로 찾고, 앱 안에서 열어 봅니다.

<img src="docs/images/files.png" width="880" alt="파일 화면: 견적 폴더의 목록과 엑셀 견적서 미리보기">

- **미리보기**: 그림, PDF, 동영상, 소리, Word, Excel, PowerPoint, 한글(hwp, hwpx)
- **찾기**: 종류, 날짜, 크기로 좁히고 문서 내용에서도 찾습니다. ⌘/Ctrl+Shift+F를 누르면 앱이 뒤에 있어도 찾기 창이 뜹니다.
- **탐색기**: 화면을 두 칸이나 네 칸으로 나눠 끌어 옮깁니다. 지운 것은 휴지통으로만 갑니다.

### 일정과 할 일

<img src="docs/images/calendar.png" width="880" alt="일정 화면: 한 달 달력에 여러 날 이어진 막대와 회의, 왼쪽 아래에 할 일">

- 앱의 내 일정에 Google Calendar와 Outlook 일정을 함께 봅니다.
- ⌘/Ctrl+Shift+E를 누르고 한 줄로 적어 일정을 더합니다.
- 일정을 업무에 붙여 두면 AI가 그 업무의 일정으로 봅니다.
- 일정이 진행되는 동안 온 알림은 모아 두었다가 끝나면 보여 줍니다.

### 터미널

- 탭, 칸 나누기, 묶음이 있는 진짜 셸입니다.
- 여기서 띄운 에이전트는 앱에 자동으로 연결되고, 일하는 중인지 나를 기다리는지 점으로 보입니다.
- 출력에 나온 파일 경로를 ⌘/Ctrl+클릭하면 앱에서 열립니다.

### 폰에서 쓰기

폰에 앱을 설치하지 않고, 브라우저로 이 PC의 Krillspace를 씁니다. 일은 PC에서 돌아가므로 **PC와 앱이 켜져 있어야 합니다.**

<p>
<img src="docs/images/phone-work.png" width="240" alt="폰의 업무 탭: PC의 AI와 나눈 대화">
<img src="docs/images/phone-chat.png" width="240" alt="폰의 채팅 탭: 채널 대화">
<img src="docs/images/phone-calendar.png" width="240" alt="폰의 일정 탭: 두 주 일정">
</p>

- AI에게 일을 맡기고, 승인 요청에 답하고, 채널에 글을 쓰고, 일정과 노트를 봅니다.
- AI가 일을 끝냈거나 승인을 기다릴 때, 채팅에서 나를 불렀을 때 폰으로 알림을 받습니다(https로 이은 폰. 아이폰은 홈 화면에 추가한 앱).
- PC의 파일을 찾아 폰에서 바로 보고(사진, PDF, Word, Excel, PowerPoint), 저장하거나 AI에게 맡깁니다.
- PC의 QR 코드를 찍어 잇고, 홈 화면에 추가하면 앱처럼 열립니다.
- 폰과 PC는 **Tailscale**로 잇거나, 내 계정에 띄운 **[중계 서버](app/relay-cloudflare/README.md)**(Cloudflare Workers)를 거칩니다. 내용은 종단간 암호화되어 중계 서버가 읽지 못합니다.
- 노트와 파일 고치기, 설정 바꾸기, 양식 단추 누르기는 PC에서만 됩니다.

### 플러그인

기본으로 들어 있고, 쓸 것만 켭니다.

| 플러그인 | 하는 일 |
| --- | --- |
| Google Calendar, Outlook | 일정 보기와 만들기 |
| GitHub, Atlassian(Jira·Confluence) | 이슈, 풀 리퀘스트, 문서 |
| Databases | MSSQL, MySQL/MariaDB, PostgreSQL, InfluxDB 1.x·2.x. AI는 조회만 합니다 |
| Request Board, Schedule & Deadlines | 채널의 요청 현황판, 일정과 마감 |

직접 만들 수도 있습니다. 플러그인은 앱 탭, 채널 탭, 업무 화면, AI 도구와 지침을 더하고, 어떤 권한을 쓰는지는 설치하기 전에 보입니다. [플러그인 개발 문서](app/resources/guide/Krillspace%20Plugin%20Guide.md)를 AI에게 통째로 보여 주고 만들게 해도 됩니다.

### 어디서나

- `@`는 사람, `#`은 자료와 장소, `/`는 할 일입니다.
- ⌘/Ctrl+K 명령 팔레트로 마우스 없이도 거의 모든 일을 합니다. 단축키는 바꿀 수 있습니다.
- 화면은 영어와 한국어, 밝은 화면과 어두운 화면이 있습니다.
- 노트, 채팅, 업무, 설정을 파일 하나로 백업해 새 PC로 옮깁니다. 이때 처음 켤 때 받은 **복구 키**가 필요합니다.

## 설치

[Releases](https://github.com/hwRyu/krillspace/releases/latest)에서 받습니다.

| 컴퓨터 | 설치 파일 | 설치 없이 쓰기 | 새 판 |
| --- | --- | --- | --- |
| 맥(Apple 실리콘) | `.dmg` | `mac-arm64.zip` | 앱이 알리고 받는 곳을 열어 줌 |
| 윈도우(x64) | `.exe` | `win-x64.zip` | 설치판은 앱이 받아서 설치 |

인텔 맥과 리눅스용은 아직 없습니다.

서명하지 않은 앱이라 처음 열 때 경고가 뜹니다.

- 맥: 앱을 오른쪽 클릭해 **열기**를 누릅니다. macOS 15부터는 한 번 열어 본 뒤 **시스템 설정 > 개인정보 보호 및 보안**에서 **그래도 열기**를 누릅니다.
- 윈도우: SmartScreen 창에서 **추가 정보 → 실행**을 누릅니다.

## 처음 쓰기

1. **복구 키**: 처음 켜면 한 번만 보여 줍니다. 안전한 곳에 적어 둡니다.
2. **언어**: 화면은 영어가 기본입니다. 설정(톱니바퀴) > 화면 > Language에서 한국어로 바꿉니다.
3. **노트 폴더**: `문서/Krillspace/Notes`를 씁니다. 설정 > 일반에서 옮길 수 있습니다. 이 폴더에 사용 안내가 노트로 들어갑니다.
4. **AI 연결**: [Claude Code](https://docs.anthropic.com/en/docs/claude-code) 또는 [Codex CLI](https://github.com/openai/codex)를 설치하고 로그인한 뒤, 설정 > AI에서 고릅니다. 없으면 앱이 설치 명령을 보여 줍니다.
5. **일 맡기기**: 작업 화면(⌘/Ctrl+1) 아래 칸에 "내일 회의 준비해 줘"라고 적어 보냅니다. 작업 폴더가 있으면 왼쪽 **업무**의 +로 더합니다.
6. **팀과 쓰기**: 채팅 화면에서 워크스페이스를 만들고 초대 코드와 암호를 나눕니다.

작업 화면과 채팅 화면은 처음 열 때 튜토리얼이 나옵니다. 다시 보려면 위 줄의 💡 단추를 누릅니다.

## 문서

| 문서 | 내용 |
| --- | --- |
| [사용 안내](app/resources/guide/Krillspace%20Guide.md) | 화면, 단축키, 기능별 자세한 사용법, 백업, 문제가 생겼을 때 |
| [플러그인 개발 문서](app/resources/guide/Krillspace%20Plugin%20Guide.md) | 플러그인을 만드는 법 전부 |
| [폰 중계 서버 만들기](app/relay-cloudflare/README.md) | Tailscale 없이 폰을 잇는 법 |
| [개발 안내](app/README.md) | 실행·시험·배포 방법, 구조, 데이터 형식 |
| [AI 유지보수 안내](app/AGENTS.md) | 오류 코드와 로그로 원인 찾기, 코드 위치 |
| [바뀐 점](app/release-notes/) | 판마다 바뀐 것 |

## 직접 빌드하기

Node.js 20이 필요합니다.

```bash
cd app
npm install
npm run dev        # 개발 모드로 실행
npm test           # 단위 시험
npm run e2e        # 빌드한 앱을 임시 폴더로 띄워 확인
npm run dist       # 이 OS의 설치 파일을 app/dist에 만듦
```

자세한 것은 [개발 안내](app/README.md)에 있습니다. 이 문서의 화면 사진은 지어낸 예시 자료로 찍었고, `npx tsx scripts/readme-shots.ts`로 다시 찍습니다.

## 라이선스

아직 라이선스를 정하지 않았습니다. 소스를 볼 수는 있지만, 복사·수정·재배포 권리는 주지 않습니다.
