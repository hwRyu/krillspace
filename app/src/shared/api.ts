// 메인과 화면이 함께 쓰는 형식.

import type { RefLine } from './askRefs'
import type { SerializedError } from './codes'
import type { FilledForm, MessageFlow } from './forms'
import type { HookEntry } from './aifiles'

export const LINK_SCHEME = 'krillspace'

export interface NoteMeta {
  id: string
  title: string
  /** 노트 폴더 기준 상대 경로 */
  path: string
  folder: string
  mtime: number
  size: number
  /** 내용 해시. 저장할 때 기준 해시로 돌려보낸다. */
  hash: string
  /** 내용이 바뀔 때마다 1씩 늘어나는 번호(이번 실행 안에서만 의미 있음) */
  rev: number
}

export interface NoteDoc {
  meta: NoteMeta
  content: string
}

export type UpdateResult =
  | { status: 'saved'; meta: NoteMeta }
  /** 외부 변경과 합쳐서 저장함. content가 합쳐진 내용 */
  | { status: 'merged'; meta: NoteMeta; content: string }
  /** 같은 곳을 함께 고쳐 저장하지 않음. theirs가 파일의 현재 내용 */
  | { status: 'conflict'; meta: NoteMeta; theirs: string; code: 'NOTE-0005' | 'NOTE-0008' }

export interface SearchHit {
  /** 검색 제공자 */
  provider: string
  /** krillspace:// 주소 */
  link: string
  title: string
  subtitle?: string
  snippet?: string
  score: number
  /** 플러그인이 내놓은 데이터: AI가 내용을 읽을 도구 이름과 넘길 id(읽는 명령이 없으면 없음) */
  read?: { tool: string; id: string }
}

/** 미리보기 종류. office와 hwp는 문서 제공자가 붙기 전까지 기본 프로그램이나 훑어보기로 연다 */
export type PreviewKind = 'image' | 'pdf' | 'video' | 'audio' | 'text' | 'markdown' | 'office' | 'hwp' | 'folder' | 'other'

/** 파일 이름 검색이 지금 어디를 찾는지. 화면이 검색 칸 옆에서 알린다(file.scope, 화면 전용) */
export interface FileScope {
  /** spotlight·everything: 이 컴퓨터 전체(OS의 검색 도구). drives: 이 컴퓨터 전체(Everything이 없어 앱이 드라이브를 색인). scan: 설정의 "훑을 폴더"만 */
  tool: 'spotlight' | 'everything' | 'drives' | 'scan'
  /** drives인데 아직 색인을 만드는 중(그동안은 훑을 폴더만 찾는다) */
  indexing?: boolean
  /** drives인데 Everything이 있어도 설정에서 앱 색인을 고른 것 */
  own?: boolean
  /** 윈도우: Everything(es.exe)을 알아본 결과. found 쓸 수 있음, missing 설치되지 않았거나 꺼짐. 아직 알아보지 않았으면 없음 */
  everything?: 'found' | 'missing'
  /** 설정에서 "고른 폴더만"을 골라 OS 검색 도구를 쓰지 않는다(tool은 scan) */
  chosen?: boolean
  /** 앱이 훑는 폴더들(차례가 file.search의 root). dir은 그 폴더를 보여 주는 경로(홈은 ~) */
  roots?: { name: string; dir: string; deep: boolean }[]
  /** 훑을 폴더의 수와, 하위 폴더까지 훑는 폴더의 수 */
  folders: number
  deep: number
  /** 훑을 폴더의 이름(앞의 셋까지) */
  names: string[]
  /** 문서 내용 검색이 켜져 있는가(내용은 언제나 훑을 폴더에서만 찾는다) */
  content: boolean
}

/** 검색하거나 링크한 파일 하나. 화면은 경로가 아니라 ID로 파일을 가리킨다 */
export interface FileHit {
  id: string
  /** krillspace://file/<ID> */
  link: string
  name: string
  /** 화면에 보일 폴더 경로(홈 폴더는 ~). 이 기기에서만 뜻이 있다 */
  dir: string
  size: number
  mtime: number
  kind: PreviewKind
}

/** 폴더 안에서 찾은 결과(file.searchIn, 화면 전용). via: 무엇으로 찾았는가, partial: 너무 커서 일부만 훑음 */
export interface FolderSearch {
  hits: FileHit[]
  via: 'list' | 'index' | 'spotlight' | 'everything' | 'walk'
  partial: boolean
}

/** 파일 탭 탐색기의 폴더 하나(fs.list, 화면 전용) */
export interface FolderView {
  id: string
  name: string
  /** 화면에 보일 전체 경로(홈은 ~) */
  path: string
  /** 실제 전체 경로(경로 줄을 고칠 때 보이는 글) */
  full: string
  /** 맨 위부터 이 폴더까지(누르면 그 폴더로) */
  crumbs: { id: string; name: string }[]
  parent?: string
  entries: FileHit[]
  /** 한도를 넘어 다 보이지 못함 */
  more: boolean
}

/** 파일 탭 탐색기에서 지난번에 칸마다 열어 둔 폴더(fs.session.load). 없어진 폴더는 빠진다 */
export interface ExplorerSession {
  active: number
  panes: { at: number; tabs: { id: string; name: string }[] }[]
}

/** 파일 탭 탐색기가 처음 보일 곳(fs.places). key: home·desktop·documents·downloads·root<n>·disk */
export interface Place {
  id: string
  key: string
  name: string
}

/** 파일 속성 창(화면 전용 file.props) */
export interface FileProps {
  name: string
  /** 전체 경로(이 기기에서만 뜻이 있음. 화면에만 줌) */
  path: string
  kind: PreviewKind
  isDir: boolean
  size: number
  /** 폴더 안의 항목 수 */
  items?: number
  created: number
  modified: number
  accessed: number
  readOnly: boolean
}

/** 문서 뷰어가 그리는 종류. sheet는 Excel, hwp는 HWP와 HWPX */
/** 문서 뷰어(src/viewer)가 그리는 종류. pdf는 pdf.js로 그린다(MAX_DOC_BYTES보다 크면 Chromium의 뷰어) */
export type DocKind = 'docx' | 'sheet' | 'pptx' | 'hwp' | 'pdf'
/** 글을 뽑을 수 있는 문서 종류(문서 뷰어가 그리는 것과 PDF. PDF는 Chromium의 PDF 뷰어가 그린다) */
export type TextKind = DocKind | 'pdf'

/** 문서 뷰어가 실패한 단계 */
export type ViewerStage = 'load' | 'fetch' | 'engine' | 'parse'

export interface FilePreview extends FileHit {
  /** 문서 뷰어로 그릴 수 있는 종류. url과 함께 온다 */
  doc?: DocKind
  /** 앱 안에서 미리 보지 않는 까닭. size: 문서가 너무 큼 */
  skipped?: 'size'
  /** Chromium이 직접 그리는 종류일 때의 주소(이미지, PDF, 동영상, 소리) */
  url?: string
  /** 글자 파일의 내용 */
  text?: string
  truncated?: boolean
  encoding?: string
  /** 이 파일을 가리키는 노트 */
  backlinks: LinkTarget[]
  /** 노트 폴더의 노트 파일이면 그 노트의 ID(화면은 노트 탭으로 연다) */
  note?: string
}

/** 터미널 세션 하나. 화면은 ID로만 가리킨다 */
export interface TermInfo {
  id: string
  /** krillspace://term/<ID> */
  link: string
  title: string
  /** 이 터미널이 든 묶음의 ID */
  group: string
  /** 셸 파일 이름(zsh, powershell.exe) */
  shell: string
  cols: number
  rows: number
  startedAt: number
  /** 셸이 끝났으면 종료 코드 */
  exited?: { exitCode: number; signal?: number }
  state: TermState
  /** 기다리는 까닭(state가 waiting일 때) */
  reason?: TermWaitReason
  /** 이 터미널에서 앱에 연결한 AI 에이전트가 스스로 밝힌 이름 */
  agent?: string
  /** 앞에서 도는 프로그램의 이름. 셸이면 없다 */
  program?: string
}

/** 탭 하나의 배치. 칸(pane)은 터미널 세션 하나이고, 분할(split)은 두 쪽으로 나눈 것이다. row는 좌우, col은 위아래 */
export type TermNode = { pane: string } | { split: string; dir: 'row' | 'col'; ratio: number; a: TermNode; b: TermNode }

/** 탭들의 묶음(작업 하나). folder면 폴더를 골라 만든 것이고, 그 묶음의 새 터미널은 그 폴더에서 뜬다 */
export interface TermGroup {
  id: string
  title: string
  folder: boolean
}

/** 터미널 패널이 그리는 것: 세션들, 탭별 배치(묶음의 순서, 그 안에서는 탭의 순서대로), 묶음들. 탭이 어느 묶음에 있는지는 세션의 group */
export interface TermTabs {
  sessions: TermInfo[]
  layout: TermNode[]
  groups: TermGroup[]
}

/** idle: 조용함, working: 출력이 이어짐, waiting: 사용자를 기다림, done: 보지 않는 사이에 끝남 */
export type TermState = 'idle' | 'working' | 'waiting' | 'done'
/** approval: AI의 승인 요청, signal: 터미널의 알림 신호(벨), quiet: 프로그램이 돌다가 출력이 멈춤 */
export type TermWaitReason = 'approval' | 'signal' | 'quiet'

/** canceled: 물은 에이전트가 먼저 포기했거나 끝났다 */
export type ApprovalResult = 'allowed' | 'denied' | 'timeout' | 'canceled'

/** AI가 요청한 쓰기 명령 하나. 사용자가 허용해야 실행한다 */
/** 앱이 뒤에서 돌린 에이전트 한 번(질문이나 맡긴 일). 답은 앱의 작업 탭에 보인다 */
/**
 * 업무 대화의 모드(대화마다, 새 대화는 default로 시작).
 * default: 업무의 허락 범위 안은 묻지 않고 밖은 묻는다(Codex는 묻지 못해 막힌다).
 * plan: 바꾸지 않고 계획만 답한다(Claude Code의 plan 모드, Codex는 읽기만 되는 샌드박스 + 지시. 앱의 쓰기 도구도 막는다: AGENT-0035).
 * bypass: 에이전트 자신의 권한 묻기를 건너뛴다(Claude Code bypassPermissions, Codex의 승인·샌드박스 끄기). 앱 기능의 쓰기는 그래도 앱이 묻는다
 */
export type AgentMode = 'default' | 'plan' | 'bypass'
export const AGENT_MODES: readonly AgentMode[] = ['default', 'plan', 'bypass']

/** 아티팩트의 종류: 웹 페이지(격리된 칸에서 돎), 문서(마크다운), 순서도(mermaid), 그림(SVG), 코드 */
export type ArtifactKind = 'html' | 'markdown' | 'mermaid' | 'svg' | 'code'
export const ARTIFACT_KINDS: readonly ArtifactKind[] = ['html', 'markdown', 'mermaid', 'svg', 'code']

/** AI가 만든 아티팩트 하나(내용은 빼고). versions는 오래된 것이 앞 */
export interface ArtifactInfo {
  id: string
  kind: ArtifactKind
  title: string
  /** 코드의 언어 */
  lang?: string
  /** 만든 업무 ID와 대화 ID */
  project: string
  thread?: string
  createdAt: number
  /** run: 만든 실행의 ID, from: 되돌린 것이면 그 판 */
  versions: { n: number; at: number; chars: number; by: 'ai' | 'user'; run?: string; from?: number }[]
}

/** 아티팩트의 한 판 */
export interface ArtifactDoc extends ArtifactInfo {
  version: number
  content: string
}

/** 대화를 맡는 AI 프로그램. 대화를 시작할 때 정하고 그 뒤로는 바꾸지 못한다(앞 대화의 기억은 그 프로그램만 갖고 있다) */
export type AgentKind = 'claude' | 'codex'
export const AGENT_KINDS: readonly AgentKind[] = ['claude', 'codex']
export const AGENT_NAMES: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex' }

/** 새 대화를 맡을 AI. base는 설정에서 고른 것(설정의 명령이 둘 다 아니면 null) */
export interface NewThreadAgent {
  agent: AgentKind | null
  base: AgentKind | null
}

export interface AgentRun {
  id: string
  kind: 'question' | 'task'
  title: string
  state: 'running' | 'done' | 'failed' | 'stopped'
  startedAt: number
  endedAt?: number
  /** 에이전트가 부른 도구(앱 도구는 앞의 mcp__krillspace__를 뗀 이름). 앞의 200개까지 */
  steps: string[]
  /** 부른 도구의 수(steps는 200개까지만 둔다). 없으면 steps의 수 */
  tools?: number
  /** 답. 차례가 끝날 때 온 답이며, 뒤에서 돌던 작업이 끝나 차례가 다시 열리면 이어 붙는다 */
  answer: string
  /** 도는 중에 에이전트(서브에이전트 포함)가 마지막으로 쓴 글. 끝나면 없음(답이 없으면 답 자리로 옮긴다) */
  progress?: string
  /** 답은 왔고 뒤에서 도는 작업(셸·서브에이전트)이 끝나기를 기다리는 중. 이때 보낸 말은 끝난 뒤 이어서 보낸다 */
  waiting?: boolean
  /** 터미널에서 이어 할 수 있는 대화 ID(Claude Code의 session_id) */
  session?: string
  error?: SerializedError
  /** 돌린 업무의 이름(기본이 아니면) */
  project?: string
  /** 채널에서 맡긴 일이면 그 채널의 이름(#빼고) */
  channel?: string
  /** 일한 폴더의 이름(노트 폴더가 아니면) */
  folder?: string
  /** 업무 대화의 한 차례면 그 대화의 ID */
  thread?: string
  /** 대화에서 사용자가 쓴 말(그대로 보인다) */
  ask?: string
  /** 앞 차례의 대화를 이어 받았는가(에이전트가 앞의 말을 기억함) */
  resumed?: boolean
  /** 맡길 때 붙인 것: 파일(이름만)과 앱의 자료(링크가 있으면 누를 수 있다) */
  attach?: { name: string; link?: string }[]
  /**
   * 에이전트의 사용 한도에 닿아 끝남(AGENT-0033). resetAt: 에이전트가 알린 풀리는 시각(읽지 못하면 없음),
   * auto: 풀리면 앱이 다시 보낸다(agent.autoRetry), retried: 이미 다시 보냄(agent.retry)
   */
  limit?: { resetAt?: number; auto?: boolean; retried?: boolean }
  /** 이 차례를 돌린 모드(보통이면 없음). 계획만으로 돈 차례에는 "이대로 진행" 단추가 붙는다 */
  mode?: Exclude<AgentMode, 'default'>
  /** 이 차례를 돌린 AI(둘 다 아닌 명령이면 없음) */
  agent?: AgentKind
  /** 에이전트가 알려 준, 이 차례에 쓴 모델의 ID. 알리지 않으면 없음 */
  model?: string
  /** AI가 세운 단계 목록(차례로). 일하는 동안 바뀐다. 간단한 일이면 없음 */
  todos?: AgentTodo[]
  /** AI가 맡긴 일(서브에이전트·뒤에서 돌린 셸). 맡긴 차례로. 없으면 없음 */
  tasks?: AgentTask[]
  /** AI가 이 차례에 사용자에게 보여 준 것(ui.show). 그림은 답 아래에 펼치고, 나머지는 카드로 보인다 */
  shows?: AgentShow[]
  /** 에이전트가 일하는 도중에 사용자가 보낸 말(끼어들기, agent.steer). failed: 에이전트에 전하지 못함(차례가 막 끝남 등) */
  steers?: AgentSteer[]
}

/**
 * 끼어든 말 하나. ack: 에이전트가 받았는지.
 * waiting: 보냈고 에이전트가 아직 받았다고 알리지 않음, read: 에이전트가 받음(Claude는 받은 말을 되돌려 보내고, Codex는 turn/steer에 답한다),
 * unknown: 받았다는 알림 없이 차례가 끝남. 없으면 이 표시를 만들기 전의 기록
 */
export interface AgentSteer {
  text: string
  at: number
  failed?: boolean
  ack?: 'waiting' | 'read' | 'unknown'
}

/** AI가 보여 준 것 하나. 파일과 노트는 링크만 남는다(원본이 없어지면 열리지 않는다) */
export type AgentShow =
  | { kind: 'file'; title: string; link: string; /** 화면이 바로 그릴 수 있는 그림 */ image?: boolean }
  | { kind: 'link'; title: string; link: string }
  | { kind: 'markdown'; title: string; text: string; /** 길어서 앞부분만 남김 */ cut?: boolean }

/** AI가 세운 단계 하나 */
export interface AgentTodo {
  text: string
  state: 'todo' | 'doing' | 'done'
}

/**
 * AI가 맡긴 일 하나: 서브에이전트(agent) 또는 뒤에서 돌린 셸(shell). 단계 목록 아래에 그 AI의 하위로 보인다.
 * tools: 그 일이 쓴 도구 수, ms: 걸린 시간, last: 하는 중이면 마지막으로 쓴 도구,
 * type: 서브에이전트의 종류(Explore 등, 정한 것만), note: 하는 중이면 그 서브에이전트가 마지막으로 쓴 글(끝나면 지움)
 */
export interface AgentTask {
  id: string
  kind: 'agent' | 'shell'
  text: string
  state: 'doing' | 'done' | 'failed' | 'stopped'
  tools?: number
  ms?: number
  last?: string
  type?: string
  note?: string
}

/** 맡기는 칸에 올려 둔 파일(아직 보내지 않음) */
export interface AgentAttachment {
  id: string
  name: string
  size: number
  /** 그림인가(이름의 확장자로 본다) */
  image: boolean
}

/** 업무 대화: AI 탭 입력 칸에서 보낸 것이 그 업무의 지금 대화에 차례로 쌓인다 */
export interface AgentThread {
  id: string
  /** 업무 ID */
  project: string
  /** 첫 말의 첫 줄 */
  title: string
  startedAt: number
  /** 차례들(오래된 것이 앞) */
  runs: AgentRun[]
  /** 다음 말을 에이전트가 앞 대화에 이어 받을 수 있는가 */
  remembers: boolean
  /** 완료로 접어 둔 대화 */
  done: boolean
  /** 고정한 대화(목록 맨 위에 둔다) */
  pinned: boolean
  /** 업무가 쓰는 플러그인에서 이 대화만 더하거나 뺀 것, 위에 보일 위젯 */
  plugins?: ThreadPlugins
  /** 이 대화의 모드(보통이면 없음) */
  mode?: Exclude<AgentMode, 'default'>
  /** 이 대화에서 고른 모델(고른 적이 없으면 없음) */
  model?: ThreadModel
  /** 이 대화를 맡은 AI(모르면 없음: 예전 대화, 설정의 명령이 Claude Code도 Codex도 아님) */
  agent?: AgentKind
}

/** 에이전트가 알려 준, 고를 수 있는 모델 */
export interface AgentModel {
  id: string
  name: string
}

/** 대화에서 고른 모델. id가 없으면 기본으로 되돌린 것. at부터 시작한 차례에 쓴다 */
export interface ThreadModel {
  id?: string
  name?: string
  /** 기본으로 되돌린 것이면 그 프로그램의 기본 모델 ID(Codex는 이어 받을 때 알려 주지 않으면 앞에서 쓴 모델을 계속 쓴다) */
  base?: string
  at: number
}

/** 대화의 모델을 고르는 메뉴에 보일 것 */
export interface ThreadModelChoices {
  /** 비었으면 목록을 받지 못한 것 */
  models: AgentModel[]
  /** 기본을 고르면 쓰는 모델: 업무 설정에 적은 것(project) 또는 그 프로그램의 기본(agent) */
  base?: { from: 'project' | 'agent'; name: string }
}

/** 대화마다의 플러그인: 업무가 쓰는 것에서 더하고(add) 빼고(remove), 대화 위에 보일 위젯(widgets) */
export interface ThreadPlugins {
  add?: string[]
  remove?: string[]
  widgets?: string[]
  /** 이 대화에서만 뺀 MCP 서버: 앱에 더한 서버의 ID(c…) 또는 업무 서버의 이름 */
  mcpOff?: string[]
}

/** 대화 목록의 한 줄 */
export interface AgentThreadInfo {
  id: string
  /** 업무 ID */
  project: string
  title: string
  startedAt: number
  /** 마지막 차례의 때 */
  at: number
  turns: number
  current: boolean
  /** 답하는 중 */
  running: boolean
  /** 보지 않은 사이에 답이 끝남 */
  unread: boolean
  /** 완료로 접어 둠 */
  done: boolean
  /** 이 대화를 맡은 AI(모르면 없음) */
  agent?: AgentKind
  /** 고정함(목록 맨 위) */
  pinned: boolean
  plugins?: ThreadPlugins
}

// ─── AI 설정(에이전트 길들이기) ─────────────────────────────────
// 앱은 모델을 직접 부르지 않는다. 아래 설정은 에이전트(Claude Code 등)를 띄울 때 넘기는 지시문, 프롬프트, 실행 조건이다.
// 개념은 넷이다.
// - 에이전트(앱 전체): 에이전트 명령, 연결해 둔 MCP 서버(설정 > MCP 서버)
// - 업무(AiProject): 지침·프롬프트·작업 폴더·모델·실행 범위·쓸 기능·쓸 MCP 서버·기억을 한데 묶은 것. "기본" 업무(id default)는
//   다른 업무를 고르지 않았을 때 쓰이고, 다른 업무가 정하지 않은 것(쓸 기능, MCP 서버)의 바탕이 되며, 그 지침은 모든 업무에 붙는다
// - 팀 지침(워크스페이스·채널, 동기화): 채널의 일을 할 때 업무 위에 얹힌다(AiSharedLayer)
// - 안전 장치(앱 전체): 워크스페이스의 AI 접근, AI에게 숨긴 채널, 항상 허용한 동작
// 지금 업무(AiConfigView.current, 이 기기에만): 작업 탭에서 마지막으로 누른 업무. 업무를 고르는 칸이 없는 곳(채널 ✨ 메뉴, 채널로 연 터미널)도 이것으로 돈다.
// 업무의 작업 폴더에서 연 터미널은 그 업무로 돈다.

/** 저장해 둔 요청 하나. text의 {channel} {channel_link} {ws} {today}는 맡길 때 채운다 */
export interface AiPrompt {
  id: string
  name: string
  text: string
  /** question: 찾아서 답만, task: 무언가를 만들거나 고침 */
  mode: 'question' | 'task'
}

/** 에이전트가 쓸 수 있는 것. app: 앱 도구만, read: + 파일 읽기, edit: + 파일 고치기, full: + 명령 실행 */
export type AiAccess = 'app' | 'read' | 'edit' | 'full'

/** 업무: AI에게 맡기는 일의 단위 */
export interface AiProject {
  /** 기본 업무는 'default' */
  id: string
  name: string
  /** 업무 지침. 기본 업무의 것은 "내 지시문"으로 모든 업무에 붙는다 */
  instructions: string
  /** 이 업무의 프롬프트 */
  prompts: AiPrompt[]
  /** 일할 폴더(AI 작업 폴더의 ID). 없으면 노트 폴더 */
  folder?: string
  /** 에이전트에 넘길 모델 이름(비우면 에이전트의 기본) */
  model?: string
  /** 에이전트가 앱 밖에서 스스로 할 수 있는 것(폴더의 파일 읽기·고치기, 명령) */
  access: AiAccess
  /** 기능 묶음마다의 권한. 기본 업무는 모든 묶음이 있고, 다른 업무에 없는 묶음은 기본 업무를 따른다 */
  tools: Partial<Record<import('./aitools').AiToolGroup, import('./aitools').AiToolPolicy>>
  /** 쓸 MCP 서버 ID. 없으면 기본 업무를 따르고, 기본 업무에 없으면 켜 둔 MCP 서버 모두 */
  connectors?: string[]
  /** 기억 노트(에이전트가 처음에 읽고, 오래 남길 것을 적는 노트)의 ID. 없으면 기억을 쓰지 않는다 */
  memory?: string
  /** false면 작업 폴더의 MCP 서버(.mcp.json과 사용자의 Claude Code 설정)를 쓰지 않는다. 없으면 쓴다 */
  folderMcp?: false
  /** 이 업무 위에 더한 플러그인 탭(플러그인 ID, 보이는 순서). 기본 업무의 것은 모든 업무에 보인다. 설치되지 않은 플러그인의 것은 화면이 그리지 않는다 */
  tabs?: string[]
  /**
   * 이 업무가 쓰는 플러그인(플러그인 ID). 기본 업무가 고른 것은 모든 업무에 쓰인다(합침).
   * 아무 업무도 고르지 않았으면 쓰는 것이 없다(설치하거나 켜도 저절로 붙지 않음). 쓰는 플러그인만 업무 탭·옆 칸·대화 위 위젯·맡기는 칸 확장에 보이고, 그 업무의 AI가 그 명령을 도구로 쓴다.
   * 예전 판의 tabs는 다른 업무에서 이 값이 없을 때 이것으로 본다
   */
  plugins?: string[]
  /** 이 업무의 대화 위에 보일 위젯(플러그인 ID). 업무 단위로 기억해 그 업무의 모든 대화(새 대화 포함)에 같게 보인다. 쓰는 플러그인 가운데 threadWidget이 있는 것만 그린다 */
  widgets?: string[]
  /** 고른 플러그인의 이름(파일에서 가져온 것: 이 PC에 없어도 목록에 이름으로 보이게) */
  pluginNames?: Record<string, string>
  /** 가져온 파일에서 이 업무가 쓰던, 이 PC에서 찾지 못한 MCP 서버(이름·주소). 같은 서버를 더하면 맞춰 쓸 수 있다 */
  mcpMissing?: AiConnectorRef[]
}

/** 다른 PC에서도 알아볼 MCP 서버(설정 > MCP 서버에서 더한 것): ID 대신 이름·주소·명령으로 */
export interface AiConnectorRef {
  name: string
  kind: 'stdio' | 'http'
  url?: string
  command?: string
  args?: string[]
  /** 기본 제공 서버면 그 ID */
  builtin?: string
}

/** 가져온 뒤 이 PC에 없는 것(화면이 모아 보여 준다) */
export interface AiImportMissing {
  /** 쓰기로 한 플러그인 가운데 없음(missing), 꺼짐(off), 필요한 플러그인이 없어 쉬는 중(waiting) */
  plugins: { id: string; name: string; state: 'missing' | 'off' | 'waiting'; project?: string }[]
  /** 이 PC에서 찾지 못한 MCP 서버 */
  mcp: { name: string; project?: string }[]
  /** 넣어야 할 값이 빈 플러그인(값은 파일에 들어가지 않는다) */
  values: { id: string; name: string; project?: string }[]
}

/** AI 작업 폴더(OS 창에서 고른 폴더). 화면에는 이름만 보이고 경로는 메인에만 있다 */
export interface AiFolder {
  id: string
  name: string
  /** 아직 있는가(지웠거나 옮기면 false) */
  exists: boolean
}

/** 앱이 정해 둔 요청(회의 준비 등)의 이름. 글은 사용자가 바꿀 수 있다 */
export type AiBuiltinId = 'missed' | 'prep' | 'follow' | 'question' | 'brief'

export interface AiConfigView {
  /** 업무들(기본 업무가 맨 앞) */
  projects: AiProject[]
  /** 업무가 쓰는 작업 폴더 */
  folders: AiFolder[]
  /** 지금 업무: 작업 탭에서 마지막으로 누른 업무의 ID(없으면 'default') */
  current: string
  /** 사용자가 바꾼 앱 요청의 글 */
  builtins: Partial<Record<AiBuiltinId, string>>
  /** 이 기기에서 설정을 잠가 저장할 수 있는가 */
  available: boolean
}

/** 업무 설정에서 복사할 수 있는 것. access·tools·connectors는 AI가 할 수 있는 일을 정하는 것이라 화면에서만 복사한다(AI는 AGENT-0018) */
export const AI_COPY_PARTS = ['instructions', 'prompts', 'model', 'files', 'mcp', 'hooks', 'access', 'tools', 'connectors', 'tabs'] as const
export type AiCopyPart = (typeof AI_COPY_PARTS)[number]
export const AI_COPY_GUARDED: readonly AiCopyPart[] = ['mcp', 'hooks', 'access', 'tools', 'connectors']
/** AI 설정 내보내기(ai.exportProject, ai.exportAll)의 결과. 저장 창을 닫았으면 saved가 false */
export interface AiExportResult {
  saved: boolean
  /** 저장한 파일 이름 */
  name?: string
  prompts?: number
  files?: number
  projects?: number
}
/** 가져올 AI 설정 파일을 고른 결과(ai.importPick). 창을 닫았으면 picked가 false */
export type AiImportPick =
  | { picked: false }
  | { picked: true; name: string; scope: 'project'; project: string; prompts: number; files: number; mcp?: number; hooks?: number; plugins?: number; parts: AiCopyPart[] }
  | { picked: true; name: string; scope: 'app'; projects: number }
/** AI 설정 가져오기(ai.importApply)의 결과. dropped: 이 PC에 없어 버린 작업 폴더 수 */
export type AiImportResult = { scope: 'project'; result: AiCopyResult; missing?: AiImportMissing } | { scope: 'app'; dropped: number; missing?: AiImportMissing }
/** 업무 설정 복사(ai.copyProject)의 결과 */
export interface AiCopyResult {
  /** 복사한 것 */
  done: AiCopyPart[]
  /** 하지 못한 것과 까닭. sameFolder: 두 업무의 작업 폴더가 같음, default: 기본 업무의 쓸 기능은 앱 설정에 있음 */
  skipped: { part: AiCopyPart; reason: 'sameFolder' | 'default' }[]
  /** 프롬프트: 더하거나 덮어쓴 수, 같은 이름이 있어(또는 한도로) 건너뛴 수 */
  prompts?: { copied: number; skipped: number }
  /** 설정 파일(CLAUDE.md·스킬·서브에이전트·명령): 받는 업무의 것으로 옮긴 항목 수, 건너뛴 수 */
  files?: { copied: number; skipped: number }
  /** 연결할 MCP 서버: 받는 업무의 것으로 옮긴 수, 같은 이름이 있어 건너뛴 수 */
  mcp?: { copied: number; skipped: number }
  /** 훅: 받는 업무의 것으로 더한 수, 이미 같은 것이 있어 건너뛴 수 */
  hooks?: { copied: number; skipped: number }
}

/** 팀이 나눠 쓰는 프롬프트(워크스페이스·채널) */
export interface AiSharedPrompt {
  id: string
  name: string
  text: string
  mode: 'question' | 'task'
}

/** 워크스페이스 또는 채널의 공유 AI 설정 */
export interface AiSharedLayer {
  instructions: string
  prompts: AiSharedPrompt[]
  /** 마지막으로 바꾼 사람과 시각 */
  by?: string
  at?: number
  /** 내가 바꿀 수 있는가(워크스페이스는 관리자, 채널은 채널 관리자) */
  canEdit: boolean
}

/** AI가 한 쓰기 하나(또는 작업 탭 실행 하나) */
export interface AiHistoryItem {
  id: string
  at: number
  /** term: 터미널의 AI, run: 작업 탭 */
  via: 'term' | 'run'
  /** 명령 ID(작업 탭 실행이면 agent.run) */
  command: string
  /** 명령의 영어 제목(화면이 번역) 또는 작업 탭 실행의 이름 */
  title: string
  /** 승인: asked 사용자가 허용, always 항상 허용 목록, denied 거부, none 승인이 필요 없음 */
  approval: 'asked' | 'always' | 'denied' | 'none'
  ok: boolean
  code?: string
  /** 바뀐 것의 링크(krillspace://) */
  link?: string
  /** 작업 탭 실행이면 그 실행 ID */
  run?: string
  /** 바꾼 것으로 적어 둔 건의 ID(AiChange). 되돌릴 수 있는지는 ai.changes가 알려 준다 */
  change?: string
}

/** 매달 도는 날: 며칠(day 1~31, -1은 그달 마지막 날. 그달에 없는 날이면 마지막 날), 또는 몇째 주 무슨 요일(week 1~4, -1은 마지막 주; weekday 0(일)~6(토)).
 * workday: 며칠로 정했을 때 그날이 토·일이면 앞의 금요일로 당긴다(예: 마지막 평일) */
export type ScheduleMonth = { day: number; workday?: boolean } | { week: number; weekday: number }

/** 예약이 시작하는 때 */
export type ScheduleWhen =
  /** 몇 시(HH:MM). days는 0(일)~6(토), 비면 매일. date(YYYY-MM-DD)는 한 번만 도는 예약의 날짜(그날 그 시각에만). month가 있으면 매달 그날(days·date는 쓰지 않는다) */
  | { kind: 'time'; at: string; days: number[]; date?: string; month?: ScheduleMonth }
  /** 일정 알림이 울릴 때. match가 있으면 제목에 그 말이 들어간 일정만 */
  | { kind: 'event'; match?: string }
  /** 채널에 다른 사람의 새 글이 올 때. mention은 나를 부른 글만 */
  | { kind: 'chat'; ws: string; channel: string; on: 'mention' | 'message' }
  /** 정한 간격(분)마다. from~to(HH:MM, 둘 다 있거나 둘 다 없음. to도 포함)에만, days는 0(일)~6(토)(비면 매일). 차례는 from(없으면 0시)부터 minutes씩 */
  | { kind: 'every'; minutes: number; from?: string; to?: string; days: number[] }

/** 간격 예약이 고를 수 있는 간격(분). 15분보다 짧게는 두지 않는다(차례마다 에이전트를 쓴다) */
export const SCHEDULE_EVERY = [15, 30, 60, 120, 180, 360, 720] as const

/** 예약: 정한 때에 앱이 에이전트에게 맡기는 일 */
export interface AgentSchedule {
  id: string
  name: string
  /** 업무 ID */
  project: string
  prompt: string
  /** #·@로 붙인 앱의 자료와 사람. 돌 때마다 그때 기준(채널의 기간 등)으로 맡길 글에 적는다 */
  refs?: RefLine[]
  when: ScheduleWhen
  enabled: boolean
  /** 한 번 돌면 스스로 꺼진다 */
  once?: boolean
  /** 만든 플러그인의 ID(사용자가 만든 것은 없음). 이런 예약은 언제나 조심해서 돈다 */
  by?: string
  /** 실행의 모드(계획만·묻지 않고). 사용자가 만든 시간·간격 예약에만. 조심해서 도는 실행에서는 쓰지 않는다(늘 보통) */
  mode?: Exclude<AgentMode, 'default'>
  /** 마지막으로 돌린(돌리려 한) 때 */
  lastAt?: number
  lastRun?: string
  /** 마지막에 시작하지 못했으면 그 코드 */
  lastCode?: string
  /** 결과가 모이는 대화 */
  thread?: string
  /** 시간·간격 예약의 다음 때 */
  next?: number
}

/** AI가 바꾼 것 하나(글은 ai.changeDiff로 따로 읽는다) */
export interface AiChange {
  id: string
  at: number
  via: 'term' | 'run'
  /** 작업 탭 실행이면 그 실행 ID */
  run?: string
  command: string
  /** 명령의 영어 제목(화면이 번역) */
  title: string
  /** 바뀐 것의 링크(krillspace://) */
  link?: string
  /** yes: 되돌릴 수 있음, done: 이미 되돌림, no: 되돌릴 수 없는 종류 */
  undo: 'yes' | 'done' | 'no'
  /** 글의 전과 후를 비교해 볼 수 있는가(노트·공유 노트를 고친 것) */
  diff: boolean
}

/** 폴더의 에이전트 설정을 읽기 전용으로 본 것 */
/** plugin: 이 업무가 쓰는 플러그인이 더한 것(읽기만) */
export type AiFileScope = 'own' | 'project' | 'user' | 'plugin'
export interface AiInspectItem {
  name: string
  description?: string
  /** 명령의 argument-hint(뒤에 무엇을 쓰는지). / 고르기 창에 흐리게 보인다 */
  hint?: string
  /** own: 이 업무의 것(노트 폴더 안 저장소, 앱에서 고친다), project: 작업 폴더의 .claude(읽기만), user: 이 컴퓨터 사용자의 ~/.claude */
  scope: AiFileScope
  /** 앱에서 열 수 있는 것(이름 규칙에 맞는 것)의 파일 이름. ai.readFile의 name */
  key?: string
}
export interface AiInspect {
  folder: string
  /** CLAUDE.md(프로젝트) 앞부분. 고칠 때는 ai.readFile {kind: 'claude'} */
  claudeMd?: { chars: number; preview: string }
  userClaudeMd?: { chars: number; preview: string }
  skills: AiInspectItem[]
  agents: AiInspectItem[]
  commands: AiInspectItem[]
  /** 훅: 사건 이름과 걸린 수 */
  hooks: { event: string; count: number; scope: AiFileScope }[]
  /** .mcp.json(project)과 내 Claude Code 설정(user)의 MCP 서버. description은 종류와 호스트(원격)나 프로그램 이름(이 컴퓨터에서 띄움) */
  mcp: AiMcpItem[]
  /** settings.json 권한 규칙 수 */
  permissions: { allow: number; deny: number }
  /** 이 업무의 것(ai.projectFiles만 준다). 실행할 때 작업 폴더의 것에 더해 넣어 준다 */
  own?: AiOwnFiles
  /** 이 업무가 쓰는 플러그인이 더하는 것(ai.projectFiles만 준다. 읽기만, 플러그인을 빼면 사라진다) */
  plugins?: AiPluginFiles[]
}
export interface AiPluginFiles {
  id: string
  name: string
  /** 지침이 있으면 그 글자 수와 앞부분 */
  instructions?: { chars: number; preview: string }
  skills: AiInspectItem[]
  agents: AiInspectItem[]
  commands: AiInspectItem[]
  /** 훅(spec 9) */
  hooks?: HookEntry[]
  mcp: AiMcpItem[]
  /** 꼭 넣어야 하는 변수가 비어 이 업무에서 빠지는 MCP 서버(spec 8) */
  missing?: { server: string; vars: string[] }[]
}
export interface AiMcpItem {
  name: string
  scope: AiFileScope
  description?: string
}
/** 업무의 저장소에 있는 것 */
export interface AiOwnFiles {
  claudeMd?: { chars: number; preview: string }
  skills: AiInspectItem[]
  agents: AiInspectItem[]
  commands: AiInspectItem[]
  mcp: AiMcpItem[]  /** 이 업무의 훅(hooks/hooks.json의 명령 훅). Claude Code로 실행할 때만 들어간다 */
  hooks: HookEntry[]
}

export interface ApprovalInfo {
  id: string
  command: string
  title: string
  /** 명령을 제공하는 쪽. app이 아니면 승인 창에 함께 보여 준다 */
  origin: string
  /** 요청한 에이전트가 도는 터미널 */
  term?: string
  /** 사용자가 판단할 수 있게 보여 주는 인자. 긴 값은 앞부분만 */
  fields: { label: string; value: string; more?: number }[]
  askedAt: number
  /** 이 기기에서 '항상 허용'을 기억할 수 있는가(OS 키 저장소) */
  canRemember?: boolean
  /** 요청한 에이전트가 일하는 업무. '항상 허용'은 이 업무에서만 통한다 */
  project?: { id: string; name: string }
  /** 승인을 묶는 범위(예: 조작할 사이트). 있으면 "이 작업 동안 허용"을 보인다 */
  scope?: string
}

/** '항상 허용'으로 기억한 AI 동작 하나. 이 (명령, 제공하는 쪽)은 묻지 않고 실행한다 */
export interface AllowedAction {
  command: string
  origin: string
  /** 허용한 업무의 ID. 그 업무에서만 통한다 */
  project: string
  /** 그 업무의 지금 이름(ai.allowed가 붙인다) */
  projectName?: string
  /** 기억할 때의 명령 제목(영어. 화면이 t()로 바꾼다) */
  title: string
  at: number
}

/** AI 연동 상태 */
/** 노트 폴더 목록(note.roots). 기본 노트 폴더(primary, key '')와 노트 탭에서 더한 폴더들. seg는 노트 경로의 맨 위 이름('.<key>') */
export interface NoteRootsView {
  /** 기본 노트 폴더가 실행 환경(KRILLSPACE_VAULT)으로 정해져 있어 바꿀 수 없다 */
  locked: boolean
  roots: { key: string; seg: string; name: string; path: string; primary: boolean; ok: boolean }[]
}

/** 파일 내용 색인의 상태(file.indexStatus) */
export interface ContentIndexStatus {
  on: boolean
  files: number
  running: boolean
  done?: number
}

/** 에이전트 점검(agent.check): 설정의 에이전트 명령이 이 기기에서 도는지 */
export interface AgentCheck {
  /** 설정의 에이전트 명령 */
  command: string
  /** Claude Code인가 */
  claude: boolean
  /** Codex CLI인가 */
  codex?: boolean
  /** 실행할 수 있는가(--version이 돌았는가) */
  found: boolean
  version?: string
  /** Claude Code의 로그인 여부. 다른 프로그램이거나 알 수 없으면 없음 */
  loggedIn?: boolean
  /** 이 OS와 터미널 셸에 맞는 Claude Code 공식 설치 명령(사용자가 터미널에서 실행) */
  install?: string
}

export interface AiStatus {
  running: boolean
  /** 앱이 터미널에 넘기는 환경 변수 이름 */
  env: { url: string; token: string }
  tools: number
  /** 연결할 수 있는 터미널 수 */
  terminals: number
  /** 앱의 터미널에서 실행한 claude가 저절로 이 앱에 연결되는가(서버가 돌고 있음. 설정 파일은 앱 데이터 폴더에 있다) */
  linked: boolean
}

export interface CommandInfo {
  id: string
  title: string
  module: string
  readOnly: boolean
  /** 인자 없이 실행할 수 있어 명령 팔레트에 보이는 명령 */
  palette: boolean
  /** 화면에서만 부를 수 있는 명령 */
  uiOnly: boolean
  /** 명령을 제공하는 쪽. app(앱 자체), plugin:<ID>, mcp:<이름> */
  origin: string
}

/**
 * 복구 키 상태. none 아직 없음, pending 만들었으나 보관을 확인하지 않음, ready 이 기기가 사용자에 묶임,
 * rebind 기기 키가 새로 만들어져 복구 키로 다시 묶어야 함
 */
export interface IdentityStatus {
  state: 'none' | 'pending' | 'ready' | 'rebind'
  /** 사용자 ID의 앞부분 */
  user?: string
  createdAt?: string
}

/** 전체 백업과 복구의 상태(core/backup.ts) */
export interface BackupStatus {
  /** 복구 키가 있어 백업을 만들 수 있다 */
  ready: boolean
  /** 이 PC는 "PC 옮기기"로 다른 PC로 옮겼다. 워크스페이스를 열지 않는다 */
  moved: boolean
  /** 이번에 켤 때 백업에서 되살렸다 */
  restored?: { files: number } | { failed: string }
  /** 매일 자동 백업 */
  auto?: { dir: string; last?: string; error?: string }
}

/** 복구하려고 고른 백업 파일 */
export interface BackupPicked {
  picked: boolean
  name?: string
  createdAt?: string
  app?: string
  move?: boolean
  bytes?: number
}

export interface LinkTarget {
  link: string
  type: string
  id: string
  exists: boolean
  title: string
}

/**
 * 워크스페이스에서 이 기기의 상태. joining 다른 기기와 아직 연결되지 않아 멤버 목록이 없음, refused 가입이 확인되지 않음(암호가 틀림),
 * active 읽고 씀, readonly 읽기만, revoked 기기가 폐기되거나 사용자가 내보내짐
 */
export type WorkspacePhase = 'joining' | 'refused' | 'active' | 'readonly' | 'revoked'
export type WorkspaceRole = 'admin' | 'member' | 'readonly'

export interface WorkspaceInfo {
  id: string
  name: string
  phase: WorkspacePhase
  role?: WorkspaceRole
  /** 이 워크스페이스에서 쓰는 내 이름 */
  userName: string
  members: number
  /** 지금 연결된 기기 수 */
  peers: number
  /** AI(로컬 MCP 서버)가 이 워크스페이스의 채팅과 공유 노트를 읽고 쓸 수 있는가 */
  aiAccess: boolean
  /** 이 기기가 관리자 기기(admin)이거나 백업 관리자 기기(backup)일 때 */
  adminDevice?: 'admin' | 'backup'
  /** 이 기기가 관리자 기기와 마지막으로 연결된 뒤 지난 날 수(이 기기가 관리자 기기면 없음) */
  adminQuietDays?: number
  /** 이 기기의 사용자가 복구 담당이고 아직 승인하지 않은 관리자 복구 요청의 수 */
  recoverRequests: number
  /** 이 워크스페이스의 입력 칸에서 쓸 플러그인(없으면 켜진 것 모두) */
  plugins?: string[]
  /** 채널마다 쓸 플러그인(워크스페이스의 것 가운데. 없으면 워크스페이스의 것 모두) */
  channelPlugins?: Record<string, string[]>
}

/** 관리자 복구의 상태(워크스페이스 창용). 관리자 기기와 백업 관리자 기기를 모두 잃었을 때 복구 담당 3명 가운데 2명의 승인으로 새 관리자 기기를 정한다 */
export interface WsRecovery {
  /** 복구 담당 멤버(MemberInfo.user와 같은 사용자 ID 앞부분) */
  users: string[]
  /** 그 가운데 지금 승인할 수 있는 사람 수 */
  usable: number
  /** 필요한 승인 수 */
  need: number
  /** 이 기기의 사용자가 복구 담당인가 */
  me: boolean
  /** 이 기기가 낸 요청. stale이면 관리 기록이 바뀌어 효력을 잃었다(다시 요청해야 한다) */
  mine?: { approvals: number; stale: boolean }
  /** 다른 기기가 낸 요청 */
  requests: { dev: string; user: string; name: string; at: number; approvals: number; approved: boolean }[]
}

/** 멤버의 기기 하나(관리 화면용) */
export interface WsDevice {
  /** 사용자 ID의 앞부분(MemberInfo.user와 같다) */
  user: string
  /** 기기 ID(공개 키, hex) */
  dev: string
  admin: boolean
  backup: boolean
  me: boolean
}

/** 공유 노트(워크스페이스의 노트). 원본은 Yjs 문서이고 본문은 마크다운이다 */
export interface WsNoteInfo {
  id: string
  /** krillspace://wsnote/<워크스페이스>~<노트> */
  link: string
  title: string
  createdAt: number
  /** 본문 길이(글자 수) */
  chars: number
  /** 노트가 속한 채널 ID. 없으면 채널 없는 노트(예전에 만든 것) */
  channel?: string
  /** 비공개 채널의 노트(그 채널에 든 사람만 보고, 다른 채널로 옮기지 않음) */
  private?: true
  /** 든 폴더(wsnote.folders의 id). 없으면 채널의 맨 위 */
  folder?: string
  /** 마지막으로 고친 시각(이 기기가 그 편집을 본 때, 이름 바꾸기·옮기기 포함). 최근 편집순 정렬에 쓴다 */
  edited: number
}

/** 공유 노트 폴더. 채널(없으면 채널 없는 노트) 안에 있고, 폴더 안에 폴더를 3단계까지 둔다 */
export interface WsNoteFolder {
  id: string
  name: string
  channel?: string
  /** 위 폴더. 없으면 채널의 맨 위 */
  parent?: string
  private?: true
}

export interface WsNoteDoc {
  info: WsNoteInfo
  content: string
  /** wsnote.update의 baseHash로 쓴다 */
  hash: string
}

/** 화면이 공유 노트를 열 때 받는 것 */
export interface WsNoteOpen {
  info: WsNoteInfo
  /** Yjs 업데이트(base64). 화면이 보낸 상태 벡터 뒤의 것만 든다 */
  update: string
  /** 노트를 보관된 내용으로 되돌릴 때마다 바뀐다 */
  gen: number
  writable: boolean
}

export interface MemberInfo {
  /** 사용자 ID의 앞부분 */
  user: string
  name: string
  role: WorkspaceRole
  devices: number
  me: boolean
  /** 지금 켜져 있는 기기가 있는가(on), 있지만 한동안 쓰지 않았는가(away). 없으면 꺼져 있거나 연결되지 않았다 */
  presence?: 'on' | 'away'
  /** 일정에 따라 회의 중이다(그 사용자가 알리기로 했을 때만). 일정 이름은 오지 않는다 */
  meeting?: boolean
}

/** 이 기기의 사용자가 지금 회의 중인가(일정에 따라). held는 회의 동안 모아 둔 채팅 알림 수 */
export interface MeetingStatus {
  busy: boolean
  /** 회의 중이고 알림을 모아 두는 중(설정에서 켠 경우) */
  holding: boolean
  until?: string
  held: number
}

/**
 * 워크스페이스의 연결 서버(WebRTC): STUN, TURN, 시그널 서버(허브). 워크스페이스 관리자가 정하고 멤버는 자동으로 받는다.
 * 비밀번호와 토큰은 화면에 돌려주지 않는다(있는지만). canEdit은 이 기기의 사용자가 관리자인가
 */
export interface NetServers {
  stun: string[]
  turn: { u: string; n: string; hasPass: boolean }[]
  hub: { u: string; hasToken: boolean }[]
  /** 공개 STUN 서버도 쓰는가 */
  pub: boolean
  canEdit: boolean
  /** 마지막으로 정한 사람의 이름과 시각 */
  by?: string
  at?: number
  status: RtcStatus | null
}

/** 참여 화면이 붙여 넣은 초대 코드에서 읽은 것(ws.inviteInfo). hub는 실려 온 시그널 서버의 주소, token은 그 서버의 토큰이 (잠긴 채) 함께 있는가 */
export interface InviteInfo {
  valid: boolean
  hub: string | null
  token: boolean
}

/** 바꿀 연결 서버. 비밀번호(p)와 토큰(t)을 비우면 같은 주소(와 사용자 이름)의 지금 값을 그대로 둔다 */
export interface NetServersInput {
  stun: string[]
  turn: { u: string; n?: string; p?: string }[]
  hub: { u: string; t?: string }[]
  pub: boolean
}

/** WebRTC 상태. available: 라이브러리를 불러왔는가(null 아직 모름). present 지금 보이는 기기, connected WebRTC로 열린 연결 */
export interface RtcStatus {
  enabled: boolean
  available: boolean | null
  error: string | null
  hubs: { state: 'connecting' | 'open' | 'closed'; error: string | null }[]
  present: number
  connected: number
  folder: boolean
}

/** 연결할 곳과 연결된 곳. list 사용자가 넣은 주소, lan 자동으로 찾은 주소, in 상대가 걸어 온 연결, rtc WebRTC 연결(주소 없음) */
export interface SyncPeer {
  addr: string
  via: 'list' | 'lan' | 'in' | 'rtc'
  state: 'connected' | 'waiting' | 'self'
  /** 기기 ID의 앞부분 */
  peer?: string
  lastError?: string
}

/** 워크스페이스에 정해 둔 공유 폴더(이 기기에서 본 경로)와 그 상태 */
export interface SyncFolder {
  path: string
  /** waiting 아직 한 번도 읽지 못함, ok 읽고 씀, error 마지막 시도가 실패함 */
  state: 'waiting' | 'ok' | 'error'
  /** 마지막으로 읽고 쓰기를 마친 때(ms) */
  lastOkAt?: number
  lastError?: string
  /** 폴더에 파일을 둔 기기 수(이 기기 포함) */
  devices: number
}

export interface ChannelInfo {
  id: string
  /** krillspace://channel/<워크스페이스>~<채널> */
  link: string
  /** public 모든 멤버에게 보이는 채널, private 비공개 채널, dm 다이렉트 메시지. 비공개 채널과 DM은 들어 있는 사용자에게만 보인다 */
  kind: 'public' | 'private' | 'dm'
  /** DM은 상대의 이름 */
  name: string
  /** 비공개 채널과 DM에 들어 있는 사용자(user는 ID 앞 16자) */
  members?: { user: string; name: string }[]
  /** 이 기기가 그 채널의 관리자 기기인가(멤버를 더하고 뺄 수 있다) */
  admin?: boolean
  /** 채널 관리자인 사용자(ID 앞 16자) */
  adminUser?: string
  /** 채널 키를 받았는가. false면 아직 읽고 쓸 수 없다(채널 멤버의 앱과 연결되면 받는다) */
  ready?: boolean
  /** 채널 설명(DM은 빈 글) */
  description: string
  /** 누가 첫 글을 쓸 수 있는가: all 모두, mgr 채널 관리자만(답글은 누구나) */
  posting: 'all' | 'mgr'
  /** 이 기기의 사용자가 채널 설정(이름, 설명, 글쓰기 권한, 관리자)을 바꿀 수 있는가 */
  manager: boolean
  /** 이 기기의 사용자가 이 채널에 첫 글을 쓸 수 있는가 */
  canPost: boolean
  /** 읽지 않은 글 수. 스레드의 답글은 알림을 켠 스레드의 것만 센다 */
  unread: number
  /** 읽지 않은 글 가운데 나를 멘션한 수 */
  mentions: number
  /** 이 기기의 알림 설정: all 모든 글, mentions 멘션과 알림을 켠 스레드, mute 알리지 않음 */
  notify: ChatNotifyMode
  /** AI가 이 채널을 읽지 못하게 함(이 기기의 설정) */
  aiHidden?: boolean
  /** 마지막 메시지의 작성 시각(작성 기기의 시계) */
  lastAt: number
  /** 보관한 채널(읽기만 한다) */
  archived?: boolean
  /** 이 기기에서 나간 채널(공개 채널은 다시 들어갈 수 있게 목록에 남긴다) */
  left?: boolean
  /** 나간 뒤 이 기기의 목록에서 지운 채널. 사이드바에 보이지 않고 "목록에서 지운 채널" 창에서 되돌린다(채널 자체는 그대로) */
  forgotten?: boolean
  /** 고정한 메시지 수 */
  pins: number
  /** 이 기기의 사용자가 메시지를 고정할 수 있는가 */
  canPin: boolean
  /** 채널 위의 탭(모두에게 보이는 것 다음에 나만 보는 것). "메시지" 탭은 여기에 없다 */
  tabs: ChannelTabInfo[]
  /** 이 기기의 사용자가 모두에게 보이는 탭을 더하거나 고칠 수 있는가(메시지를 고정할 수 있는 사람과 같다). 개인 탭은 누구나 더한다 */
  canTab: boolean
}

/** 고정한 메시지 */
export interface ChatPin {
  /** 메시지 ID */
  id: string
  /** 그 메시지가 든 달("YYYY-MM"). message가 없으면 이 달을 받아야 보인다(chat.fetchOlder) */
  seg: string
  /** 고정한 사람의 이름 */
  byName: string
  /** 고정한 시각(고정한 기기의 시계) */
  at: number
  message?: ChatMessage
}

export type ChatNotifyMode = 'all' | 'mentions' | 'mute'

/** 채널 설정 창이 보여 주는 것 */
export interface ChannelSettings {
  channel: string
  kind: ChannelInfo['kind']
  name: string
  description: string
  posting: 'all' | 'mgr'
  /** 이 기기의 사용자가 설정을 바꿀 수 있는가 */
  manager: boolean
  canPost: boolean
  /** 비공개 채널에서 이 기기가 멤버를 더하고 뺄 수 있는가(채널 소유자의 기기) */
  membersEditable: boolean
  /** 보관한 채널(읽기만 한다) */
  archived: boolean
  /** 채널에 든 사람. 공개 채널은 워크스페이스의 모든 멤버. user는 ID 앞 16자 */
  people: {
    user: string
    name: string
    /** 채널 관리자로 정한 사람 */
    manager: boolean
    /** 비공개 채널의 소유자(채널 관리자 기기의 사용자). 멤버를 더하고 빼며 언제나 관리자다 */
    owner: boolean
    /** 워크스페이스 역할. 워크스페이스 관리자는 모든 채널의 관리자다 */
    wsRole?: 'admin' | 'member' | 'readonly'
    me: boolean
  }[]
}

/**
 * 채널 위의 탭("메시지" 옆). 공유 노트 몇 개, 브라우저로 여는 링크 몇 개, 또는 플러그인 화면 하나를 가리킨다.
 * 이름과 링크는 남이 쓴 글일 수 있다: 글자로만 그리고, 링크는 http/https만 브라우저로 연다.
 */
export interface ChannelTabInfo {
  id: string
  name: string
  kind: 'note' | 'link' | 'plugin'
  /** 채널의 모든 사람에게 보이는 탭인가. 아니면 이 기기의 나에게만 보인다(다른 기기와 나누지 않는다) */
  shared: boolean
  /** kind 'note': 공유 노트 ID(지워졌거나 아직 받지 않은 노트도 들어 있을 수 있다) */
  notes?: string[]
  /** kind 'link' */
  links?: { url: string; label: string }[]
  /** kind 'link': 기본 브라우저 대신 앱 브라우저로 연다 */
  app?: boolean
  /** kind 'plugin': 플러그인 ID와 탭을 만든 사람이 보던 이름(이 기기에 그 플러그인이 없을 때 보여 준다) */
  plugin?: { id: string; name: string }
  /** 공유 탭을 마지막으로 고친 사람의 이름 */
  byName?: string
}

/** 사이드바에서 채널을 묶는 섹션(이 기기의 보기 설정) */
export interface ChatSection {
  id: string
  name: string
  /** 이 섹션에 넣은 채널(지금 보이는 채널만, 넣은 순서) */
  channels: string[]
  collapsed: boolean
}

/** 사용자 그룹. @이름으로 그룹의 멤버를 한꺼번에 멘션한다 */
export interface ChatGroup {
  id: string
  name: string
  members: { user: string; name: string }[]
  /** 내가 든 그룹인가 */
  mine: boolean
}

/** 멘션과 스레드 모아보기 */
export interface ChatActivity {
  /** 나를 멘션한 메시지. 새것부터 */
  mentions: ChatMessage[]
  /** 알림을 켠 스레드. 마지막 답글이 새것부터 */
  threads: { root: ChatMessage; unread: number; lastAt: number }[]
}

export interface ChatMessage {
  id: string
  /** krillspace://msg/<워크스페이스>~<메시지> */
  link: string
  channel: string
  /** 답글이면 스레드 첫 메시지의 ID */
  thread?: string
  /** 작성자의 사용자 ID 앞부분 */
  author: string
  authorName: string
  mine: boolean
  /** 지운 메시지는 빈 문자열 */
  text: string
  /** 작성 기기의 시계. 표시에만 쓰고 순서는 논리 시계로 정한다 */
  at: number
  edited: boolean
  deleted: boolean
  /** names: 반응한 사람의 이름(누른 차례) */
  reactions: { emoji: string; count: number; mine: boolean; names: string[] }[]
  /** 스레드의 답글 수(첫 메시지에만) */
  replies: number
  lastReplyAt?: number
  /** 나를 멘션했는가(내 이름, 내가 든 그룹, 채널의 모두) */
  mentionsMe: boolean
  /** 멘션된 이름(멤버, 그룹, 채널·here의 예약어). 화면이 글에서 @이름을 찾아 강조한다 */
  mentionNames: string[]
  /** 이 스레드의 알림이 켜져 있는가(첫 메시지에만) */
  following?: boolean
  /** 채널에 고정한 메시지인가 */
  pinned?: boolean
  /** 고정한 사람의 이름(고정한 메시지에만. 이름을 모르면 없음) */
  pinnedBy?: string
  /** 첨부 파일. 지운 메시지는 빈 목록 */
  files: ChatFile[]
  /** 글의 #이름이 가리키는 채널과 공유 노트. names는 지금 이름과 글을 쓸 때의 이름(화면이 글에서 찾아 누를 수 있게 한다) */
  refs: ChatRef[]
  /**
   * 채운 양식(양식 메시지에만). 화면은 글 대신 이 카드를 그린다. 같은 내용이 text에도 글로 들어 있다.
   * 제목·항목 이름·값은 남이 쓴 글이다: 글자로만 그린다
   */
  form?: FilledForm
  /** 워크플로: 응답 단추와 누를 사람, 인정된 응답. 다른 응답에서 이어진 글이면 효력이 있는지 */
  flow?: MessageFlow
}

export interface ChatRef {
  kind: 'channel' | 'note'
  id: string
  link: string
  names: string[]
}

/** ready 이 기기에 있음, fetching 받는 중, missing 아직 받지 않음(열거나 저장할 때 받는다) */
export type ChatFileState = 'ready' | 'fetching' | 'missing'

export interface ChatFile {
  name: string
  size: number
  /** 보낸 쪽이 적은 종류(MIME). 표시에만 쓴다 */
  type: string
  /** 앱 안에서 그림으로 보여 줄 수 있는 종류인가 */
  image: boolean
  /** 보낸 쪽이 만든 썸네일(JPEG, base64). AI에게는 주지 않는다 */
  thumb?: string
  state: ChatFileState
}

/** 첨부 찾기(chat.files)의 결과 하나. link는 그 첨부가 든 메시지 */
export interface ChatFileHit {
  ws: string
  workspace: string
  channel: string
  link: string
  author: string
  at: number
  name: string
  size: number
  type: string
  image: boolean
  thumb?: string
}

/** 올리려고 골라 둔 첨부. id를 chat.post의 files에 넣는다 */
export interface StagedFile {
  id: string
  name: string
  size: number
  type: string
  image: boolean
  thumb?: string
}

export interface ChatPage {
  messages: ChatMessage[]
  /** 더 오래된 메시지가 있는가 */
  more: boolean
  /** 이 기기가 받지 않고 미뤄 둔 지난 달 가운데 가장 가까운 달("YYYY-MM"). chat.fetchOlder로 받는다 */
  older?: string
  /** AI가 읽을 때만: 그 채널(과 워크스페이스)의 팀 지침. 그 채널에 쓰는 글은 이것을 따른다 */
  guidance?: string
}

/** chat.requests의 결과: 워크플로 요청(응답 단추가 달린 메시지)과 상태별 수 */
export interface ChatRequests {
  /** 새것부터. 메시지의 flow에 응답할 사람·단추·인정된 응답이 있다 */
  requests: ChatMessage[]
  /** 응답을 기다리는 요청 수(state로 고르기 전) */
  open: number
  /** 응답이 끝난 요청 수 */
  done: number
  /** 기다리는 것 가운데 이 기기의 사용자가 응답할 수 있는 수 */
  mine: number
  /** limit에 잘려 싣지 못한 것이 있는가 */
  more: boolean
}

/** chat.fetchOlder의 결과 */
export interface ChatOlder {
  /** 받기 시작한 달. 미뤄 둔 달이 없으면 없다 */
  seg?: string
  /** 그 달의 변경 수(가진 기기가 알려 준 것) */
  count?: number
  /** 그 뒤에도 남은 미뤄 둔 달의 수 */
  left: number
}

/** 앱 이벤트. 이름 목록은 이 형식 하나로 관리한다. */
export type AppEvent =
  | { name: 'note.created'; meta: NoteMeta }
  | { name: 'note.changed'; meta: NoteMeta; origin: 'app' }
  /** 다른 프로그램이 파일을 고침. content가 파일의 새 내용 */
  | { name: 'note.changed'; meta: NoteMeta; origin: 'external'; content: string }
  | { name: 'note.renamed'; meta: NoteMeta; from: string }
  | { name: 'note.deleted'; id: string }
  /** 노트 폴더 안의 폴더가 생기거나 없어지거나 이름이 바뀜 */
  | { name: 'note.folders' }
  | { name: 'pins.changed' }
  /** 앱 업데이트의 상태가 바뀜(알아보는 중, 새 버전, 내려받는 중, 설치 준비됨) */
  | { name: 'update.changed'; status: UpdateStatus }
  /** 파일 이름을 찾는 곳(설정의 이 컴퓨터 전체 / 폴더만, 훑을 폴더)이 바뀜. 화면은 file.scope를 다시 읽고 검색을 다시 한다 */
  | { name: 'file.scope.changed' }
  | { name: 'vault.opened'; count: number }
  | { name: 'error.reported'; error: SerializedError }
  /** 터미널의 출력. 짧은 간격으로 모아 보낸다 */
  | { name: 'term.data'; id: string; data: string }
  | { name: 'term.exited'; id: string; exitCode: number; signal?: number }
  /** 뒤에서 도는 에이전트의 진행이나 답이 바뀜 */
  | { name: 'agent.changed'; run: AgentRun; /** 끝난 실행이 업무 대화의 한 차례면 그 대화가 든 업무의 ID(알림을 눌러 그 대화를 열 때 쓴다) */ project?: string }
  | { name: 'agent.threads'; project: string }
  /** 폰 연결(설정 > 모바일)의 상태가 바뀜: 기기·연결 표·듣는 주소 */
  | { name: 'mobile.changed' }
  /** 예약 목록이나 상태가 바뀜 */
  | { name: 'agent.schedules' }
  /** AI가 사용자에게 보여 달라고 한 것(ui.show): 파일은 링크만, 마크다운은 글 */
  | { name: 'ui.show'; show: ({ kind: 'file'; title: string; link: string } | { kind: 'link'; title: string; link: string } | { kind: 'markdown'; title: string; text: string } | { kind: 'files'; title: string; items: Extract<AgentShow, { kind: 'file' }>[] }) & { work?: true } }
  | { name: 'ai.changed'; what: 'config' | 'shared' | 'history' | 'changes'; ws?: string; channel?: string; by?: string; remote?: boolean }
  /** 터미널의 상태(작업 중, 기다림, 끝남), 연결한 에이전트, 앞에서 도는 프로그램이 바뀜 */
  | { name: 'term.state'; id: string; state: TermState; reason?: TermWaitReason; agent?: string; program?: string }
  /** 보지 않는 터미널이 사용자를 기다리거나 끝남 */
  | { name: 'term.attention'; id: string; state: 'waiting' | 'done'; reason?: TermWaitReason; title: string; link: string }
  /** AI 에이전트(MCP 클라이언트)가 터미널의 토큰으로 앱에 연결함. client는 에이전트가 스스로 밝힌 이름 */
  | { name: 'ai.connected'; term: string; client: string }
  | { name: 'connector.changed'; id: string }
  /** 아티팩트를 만들거나 고치거나 지움 */
  | { name: 'artifact.changed'; id: string; project: string; deleted?: true }
  | { name: 'connector.draft'; draft: ConnectorDraft }
  | { name: 'plugin.changed'; id: string }
  /** 일정 출처의 설정(보이기, 색)이 바뀜 */
  | { name: 'calendar.changed' }
  | { name: 'calendar.reminder'; reminder: CalendarReminder }
  | { name: 'tasks.changed' }
  /** 빠른 메모 창에서 일정을 고름: 일정 탭의 추가 폼을 그 제목으로 연다 */
  | { name: 'quick.compose'; title: string; when?: { allDay: boolean; start: string; end: string } }
  /** 빠른 메모 창이 떴다(그 창에만 감): 적을 칸을 비우고 고른다 */
  | { name: 'quick.shown' }
  /** 파일 찾기 창이 떴다(그 창만 듣는다) */
  | { name: 'find.shown' }
  /** 빠른 AI 질의 창이 떴다(그 창만 받는다) */
  | { name: 'ask.shown' }
  /** 빠른 일정 추가 창이 떴다(창이 적던 글을 지우고 입력 칸에 커서를 둔다) */
  | { name: 'event.shown' }
  /** 빠른 AI 질의 창에서 "앱에서 열기": 앱 창이 그 업무의 그 대화를 AI 탭에 연다 */
  | { name: 'ask.open'; project: string; id: string }
  /** 파일 찾기 창에서 고른 파일을 앱 창의 파일 보기에서 연다 */
  | { name: 'find.open'; id: string }
  /** 작은 창(파일 찾기)이 앱 창의 설정 창을 그 탭으로 열어 달라고 함 */
  | { name: 'settings.open'; section: 'files' }
  /** 설정에서 밝기(테마)를 바꿈: 붙어 있는 폰도 따라 바꾼다 */
  | { name: 'theme.changed'; theme: 'system' | 'light' | 'dark' }
  /** 회의 중이 되거나 끝남, 모아 둔 알림 수가 바뀜 */
  | { name: 'meeting.changed'; status: MeetingStatus }
  /** AI가 쓰기 명령을 요청해 사용자의 승인을 기다린다 */
  | { name: 'ai.approval'; request: ApprovalInfo }
  | { name: 'ai.approvalClosed'; id: string; result: ApprovalResult }
  /** 워크스페이스 목록, 이 기기의 상태, 멤버, 연결 상태가 바뀜 */
  | { name: 'ws.changed'; ws: string }
  /** 채널 목록이나 메시지가 바뀜. channel이 없으면 채널 목록 */
  | { name: 'chat.changed'; ws: string; channel?: string; thread?: string }
  /** 접속 중(channel 없음)이나 그 채널의 입력 중이 바뀜 */
  | { name: 'chat.presence'; ws: string; channel?: string }
  /** 알릴 글이 왔다(멘션, 알림을 켠 스레드의 답글, 모든 글을 알리는 채널의 글). link는 그 메시지 */
  | { name: 'chat.alert'; ws: string; channel: string; kind: 'mention' | 'thread' | 'message'; link: string; count: number }
  /** 시스템 알림을 눌렀다. 화면이 그 링크를 연다 */
  | { name: 'link.open'; link: string }
  /** 공유 노트의 목록(만들기, 이름, 지우기)이 바뀜 */
  | { name: 'wsnote.changed'; ws: string }
  /** 공유 노트의 본문이 바뀜. update는 Yjs 업데이트(base64). cid는 그 편집을 보낸 창의 clientID(그 창은 다시 적용하지 않는다) */
  | { name: 'wsnote.update'; ws: string; note: string; update: string; cid?: number }
  /** 공유 노트를 보관된 내용으로 되돌림(권한이 줄어 변경이 빠졌거나 편집을 기록하지 못함). 화면은 노트를 다시 연다. note가 없으면 워크스페이스의 모든 노트 */
  | { name: 'wsnote.reset'; ws: string; note?: string; code?: string }

export type AppEventName = AppEvent['name']

// ---- 더한 MCP 서버 ----

/** auth: 서버가 OAuth 로그인을 요구함(설정 창에서 "로그인") */
export type ConnectorState = 'off' | 'connecting' | 'ready' | 'failed' | 'auth'
/** MCP 서버가 명령으로 연 외부 도구 */
export interface ConnectorTool {
  /** 외부 서버가 붙인 도구 이름 */
  name: string
  /** 이 앱의 명령 ID(ext.<MCP 서버>.<도구>). AI에게는 점을 밑줄로 바꾼 이름으로 보인다 */
  command: string
  /** 승인 없이 실행하는가(서버가 읽기 전용이라 밝혔고, 사용자가 그것을 믿기로 함) */
  readOnly: boolean
}
export interface ConnectorInfo {
  id: string
  name: string
  /** 기본 제공 서버면 그 ID(BUILTIN_MCP). 이름·주소는 고치거나 지우지 못하고 켜고 끄기만 한다 */
  builtin?: string
  kind: 'stdio' | 'http'
  command?: string
  args?: string[]
  url?: string
  /** HTTP: OAuth로 로그인해 둠, 로그인 중(브라우저를 기다림) */
  signedIn?: boolean
  signingIn?: boolean
  /** HTTP: 사용자가 준 OAuth 클라이언트 ID와 비밀이 있는가(비밀 값은 주지 않는다) */
  oauthClientId?: string
  oauthSecret?: boolean
  /** 저장한 환경 변수와 헤더의 이름. 값은 화면에 주지 않는다 */
  envKeys: string[]
  headerKeys: string[]
  enabled: boolean
  trustReadOnly: boolean
  state: ConnectorState
  error?: SerializedError
  tools: ConnectorTool[]
  /** 명령으로 열지 못한 도구의 수 */
  skipped: number
  /** 서버가 스스로 밝힌 이름과 버전(믿지 않는 글) */
  server?: { name: string; version: string }
  /** 실패했을 때 서버가 표준 오류로 남긴 끝부분(stdio. 이 기기의 메모리에만 있다) */
  stderr?: string
}
/** MCP 서버를 더하거나 고칠 때. 비밀 값의 value를 비우면 예전 값을 그대로 쓴다 */
export interface ConnectorInput {
  name: string
  kind: 'stdio' | 'http'
  command?: string
  args?: string[]
  url?: string
  env?: { key: string; value?: string }[]
  headers?: { key: string; value?: string }[]
  trustReadOnly?: boolean
  /** HTTP: 동적 등록을 못 하는 권한 서버용 OAuth 클라이언트 ID와 비밀(비밀을 빼면 같은 ID의 예전 값을 쓴다) */
  oauthClientId?: string
  oauthClientSecret?: string
}

/** AI가 채운 MCP 서버 초안. 비밀 값은 없다(환경 변수·헤더는 이름만). 사용자가 설정 창에서 보고 저장해야 MCP 서버가 생긴다 */
export interface ConnectorDraft {
  name: string
  kind: 'stdio' | 'http'
  command?: string
  args?: string[]
  url?: string
  envKeys?: string[]
  headerKeys?: string[]
  /** 사용자가 무엇을 채워야 하는지 AI가 적은 말 */
  note?: string
}

export type InvokeResult<T = unknown> = { ok: true; value: T } | { ok: false; error: SerializedError }

export type MenuAction = 'note.new' | 'event.quick' | 'palette.open' | 'search.here' | 'files.focus' | 'chat.focus' | 'term.toggle' | 'term.new' | 'term.next' | 'term.prev' | 'term.openIn' | 'term.splitRow' | 'term.splitCol' | 'term.paneNext' | 'term.panePrev' | 'term.dock' | 'term.groupNew' | 'term.groupNext' | 'term.groupPrev' | 'settings.open' | 'side.toggle' | 'tab.close' | 'tab.next' | 'tab.prev' | 'agent.board' | 'view.work' | 'view.notes' | 'view.chat' | 'view.calendar' | 'view.plugins' | 'focus.next' | 'focus.prev' | 'guide.quick' | 'guide.move'

/** 앱 설정의 항목 이름. 환경 변수로 고정된 것(locked)과 다시 켜야 적용되는 것(restart)을 가리킬 때 쓴다 */
export type SettingKey = 'theme' | 'notify' | 'syncPort' | 'lan' | 'rtc' | 'termFontSize' | 'termDock' | 'termSize' | 'termRestore' | 'contentIndex' | 'nameScope' | 'ownIndex' | 'filesTab' | 'pluginDev' | 'language' | 'shell' | 'scanRoots' | 'searchTool' | 'vault' | 'quickKey' | 'meetingHold' | 'meetingShare' | 'agentCommand' | 'agentLimit' | 'threadKeep' | 'threadPrune' | 'autoUpdate' | 'shortcuts' | 'globalKeys' | 'aiTools'

/** 설정 창에 주는 앱 설정. 경로가 들어 있어 화면에만 준다(settings.get은 화면 전용) */
export interface AppSettingsView {
  theme: 'system' | 'light' | 'dark'
  /** 시스템 알림을 띄우는가 */
  notify: boolean
  vault: { path: string; custom: boolean }
  /** port는 정해 둔 포트, listening은 지금 실제로 받고 있는 포트(워크스페이스가 없으면 null) */
  sync: { port: number; lan: boolean; rtc: boolean; listening: number | null }
  /** 검색 도구를 쓸 수 없을 때 직접 훑는 폴더. ok가 거짓이면 지금 없는 폴더, deep은 하위 폴더까지 훑는가. content는 이 폴더들의 파일 내용을 색인하는가 */
  /** tab: 파일 탭을 왼쪽 메뉴에 늘 보인다(끄면 파일을 열었을 때만) */
  scan: { roots: { id: string; path: string; ok: boolean; deep: boolean }[]; custom: boolean; content: boolean; names: 'all' | 'folders'; own: boolean; tab: boolean }
  /** Windows에만: Everything 명령줄 도구의 위치(null이면 PATH에서 찾음) */
  searchTool?: { path: string | null }
  /** shell은 shells에서 고른 것의 id. 첫 항목(default)이 OS의 기본 셸. dock은 패널을 두는 곳, size는 그 방향으로 차지하는 몫, restore는 다시 켰을 때 탭을 되살리는가 */
  term: { fontSize: number; shell: string; shells: { id: string; path: string }[]; dock: 'bottom' | 'right'; size: number; restore: boolean }
  /** dev: 서명 없는 플러그인을 설치하고 실행하는가(개발자 모드) */
  plugins: { dev: boolean }
  /** 화면 글의 언어 */
  language: 'en' | 'ko'
  /** 일정에 따른 회의 중: hold 채팅 알림을 모아 두었다가 끝나면 알림, share 멤버에게 회의 중으로 보임 */
  meeting: { hold: boolean; share: boolean }
  /** 일을 맡길 때 터미널에서 띄우는 에이전트 명령 */
  /** limit: 뒤에서 도는 에이전트를 끊는 기준(idle: 진행이 min분 없으면, total: 모두 min분이 지나면, off: 끊지 않음) */
  agent: { command: string; limit: { mode: 'idle' | 'total' | 'off'; min: number } }
  /** AI 대화: keep 업무마다 두는 수, prune 넘으면 오래된 것부터 스스로 지우는가(끄면 지우지 않음) */
  threads: { keep: number; prune: boolean }
  /** 앱 업데이트: auto 새 버전을 스스로 알아보고(설치할 수 있는 곳이면 내려받아) 알리는가. 상태는 update.status */
  update: { auto: boolean }
  /** 빠른 메모 창의 전역 단축키(Electron accelerator, off면 끔. 바꾸는 것은 shortcuts의 quick.open). ok가 거짓이면 다른 프로그램이 그 단축키를 써서 등록하지 못함 */
  quick: { key: string; ok: boolean }
  /** 파일 찾기 창의 전역 단축키를 등록했는가(다른 프로그램이 쓰면 거짓) */
  find: { ok: boolean }
  /** 빠른 AI 질의 창의 전역 단축키를 등록했는가 */
  ask: { ok: boolean }
  /** 지금 쓰는 단축키(shared/shortcuts.ts의 id → Electron accelerator, ''면 끔) */
  shortcuts: Record<string, string>
  /** 전역 단축키: on 단축키마다 앱이 뒤에 있어도 듣는가, failed 다른 프로그램이 써서 걸지 못한 것, fixed 실행 환경이 정해 두어 바꾸지 못하는 것 */
  globals: { on: Record<string, boolean>; failed: string[]; fixed: string[] }
  /** AI가 쓸 수 있는 기능 묶음마다의 권한 */
  aiTools: Record<import('./aitools').AiToolGroup, import('./aitools').AiToolPolicy>
  locked: SettingKey[]
  restart: SettingKey[]
}

/** 일정 출처: 일정 탭에 일정을 주는 플러그인, 또는 앱 자체 일정("내 일정") */
export interface CalendarSource {
  /** 플러그인 ID */
  id: string
  name: string
  /** 플러그인을 켜 두어 지금 읽을 수 있는가 */
  active: boolean
  /** 일정 탭에 보이는가 */
  shown: boolean
  /** #rrggbb */
  color: string
  /** 일정 탭에서 이 출처에 일정을 만들 수 있는가 */
  canCreate: boolean
  /** 앱이 이 기기에 저장하는 일정("내 일정", id local). 고치고 지울 수 있다 */
  local?: true
  /** 플러그인 출처의 일정 알림: 시간 일정·종일 일정마다 시작보다 몇 분 앞(없으면 알리지 않음). 내 일정은 일정마다 정한다 */
  remind?: number
  remindAllDay?: number
}

/** 일정 탭의 일정 하나. 시간 일정의 start·end는 ISO 시각, 종일 일정은 YYYY-MM-DD(end는 다음 날, 포함하지 않음) */
export interface CalendarEvent {
  /** 출처(플러그인 ID, 앱 자체 일정은 local) */
  source: string
  id: string
  title: string
  start: string
  end?: string
  allDay: boolean
  location?: string
  meeting?: string
  url?: string
  organizer?: string
  attendees?: { name: string; email: string }[]
  calendar?: string
  status?: string
  /** 메모(앱 자체 일정만) */
  description?: string
  /** 알림: 시작보다 몇 분 앞(앱 자체 일정만. 종일 일정은 그날 0시 기준) */
  remind?: number
  /** false면 이 일정 동안 채팅 알림을 막지 않음(회의 중 알림 막기). 없으면 막음 */
  hold?: false
  /** 이 일정이 속한 업무 ID들(앱이 노트 폴더에 적어 둔 태그). 없으면 어느 업무에도 붙지 않음 */
  projects?: string[]
}

/** 띄울 일정 알림 */
export interface CalendarReminder {
  /** 같은 알림을 가리는 열쇠 */
  key: string
  source: string
  sourceName: string
  id: string
  title: string
  start: string
  allDay: boolean
  location?: string
  meeting?: string
  /** 누르면 일정 탭의 그 일정(krillspace://event/…) */
  link: string
}

export interface CalendarEventsView {
  from: string
  to: string
  events: CalendarEvent[]
  /** 출처마다의 결과. ok가 거짓이면 code와 message(보일 글) */
  sources: { id: string; ok: boolean; code?: string; message?: string; count: number; truncated?: boolean; failedCalendars?: number }[]
}

/** 할 일 출처: 앱 자체 할 일("내 할 일", id local)과 할 일 플러그인 */
export interface TaskSource {
  id: string
  name: string
  active: boolean
  shown: boolean
  canCreate: boolean
  /** 끝냄 표시·고치기를 할 수 있는가 */
  canUpdate: boolean
  local?: true
}

export interface TaskItem {
  source: string
  id: string
  title: string
  done: boolean
  /** 기한(YYYY-MM-DD) */
  due?: string
  notes?: string
  /** 할 일이 나온 곳(krillspace:// 링크나 https) */
  link?: string
  /** 출처 안의 목록 이름 */
  list?: string
  updated?: string
}

export interface TasksView {
  tasks: TaskItem[]
  sources: { id: string; ok: boolean; code?: string; message?: string; count: number; truncated?: boolean }[]
}

/** 프리로드가 화면에 노출하는 것 전부 */
export interface Bridge {
  invoke(command: string, args: unknown, opId: string): Promise<InvokeResult>
  onEvent(fn: (e: AppEvent) => void): () => void
  onMenu(fn: (a: MenuAction) => void): () => void
  /** 창을 닫기 전에 메인이 저장을 요청한다. 끝나면 done()을 부른다. */
  onFlushRequest(fn: (done: () => void) => void): void
  reportError(info: { name: string; frames: string[] }): void
  platform: string
  /** 처음 여는 탭의 튜토리얼을 저절로 띄우는가(시험에서는 KRILLSPACE_TOUR=0으로 끔) */
  tours?: boolean
}

/** 앱 업데이트의 지금 상태(update.status, 이벤트 update.changed) */
export interface UpdateStatus {
  /** 지금 버전 */
  current: string
  /** "자동 업데이트" 설정 */
  auto: boolean
  /** install 내려받아 설치까지(윈도우 설치판), notify 새 버전을 알리고 내려받는 곳을 엶(맥, 압축을 풀어 쓰는 앱), off 확인하지 않음 */
  mode: 'install' | 'notify' | 'off'
  /** off인 까닭: dev 꾸리지 않은 실행, feed 배포 정보가 없음, env 실행 환경이 끔 */
  reason?: 'dev' | 'feed' | 'env'
  /** idle 아직 알아보지 않음, none 최신, available 새 버전이 있음, ready 내려받아 설치만 남음 */
  state: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'failed'
  /** 새 버전(available·downloading·ready, 내려받다 실패했을 때) */
  latest?: string
  /** 내려받은 정도(0~100) */
  percent?: number
  /** 마지막으로 알아본 때 */
  checkedAt?: number
  /** failed일 때의 오류 코드 */
  code?: string
  /** 내려받는 곳(릴리스 페이지)을 열 수 있는가 */
  page: boolean
}

export interface AppInfo {
  version: string
  device: string
  vault: string
  platform: string
  identity: IdentityStatus
  /** 처음 실행이라 복구 키 만들기를 권할 때인가 */
  recoveryPrompt: boolean
}

/** 폰 연결(설정 > 모바일)로 이은 기기 */
export interface MobileDevice {
  id: string
  /** 폰이 알려 준 이름(브라우저) */
  name: string
  pairedAt: number
  lastSeen?: number
  /** 지금 연결되어 있음 */
  online: boolean
  /** 이 폰이 마지막으로 붙은 길(예전 판에서 이은 폰은 다시 붙을 때까지 모름) */
  via?: MobileVia
  /** 이 폰이 알림을 켰음 */
  push?: boolean
}

/** 폰과 잇는 길: Tailscale 또는 사용자가 띄운 중계 서버. 고른 하나만 쓴다 */
export type MobileVia = 'tailscale' | 'relay'

/** 폰 연결의 상태 */
export interface MobileStatus {
  /** 지금 쓰는 길(설정 > 모바일의 연결 방법) */
  via: MobileVia
  /** 이 PC의 Tailscale 주소(없으면 Tailscale이 꺼져 있거나 없음) */
  address?: string
  /** 폰의 연결을 받는 중 */
  listening: boolean
  /** 기기 키를 OS 키 저장소로 잠글 수 있는가(없으면 잇지 않는다) */
  secure: boolean
  devices: MobileDevice[]
  /** 기다리는 연결 표: QR로 보일 주소와 끝나는 때 */
  /** code: QR을 찍지 못할 때 폰에 치는 연결 코드(XXXXX-XXXXX) */
  pairing?: { url: string; code: string; expiresAt: number }
  /** Tailscale의 https 주소(<이 PC>.<tailnet>.ts.net). http와 함께 열고, 새 QR은 https로. 켰는데 열지 못했으면 failed */
  https: { on: boolean; state: 'off' | 'starting' | 'on' | 'failed'; host?: string }
  /** 정한 중계 서버와 붙은 상태(idle: 이은 폰도 QR도 없어 붙지 않음, denied: 토큰이 틀림) */
  relay?: { url: string; state: 'idle' | 'connecting' | 'online' | 'offline' | 'denied' }
}
