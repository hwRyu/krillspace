import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { ComposerPluginButton } from './WorkPlugins'
import type { AgentShow, AppInfo, BackupStatus, CommandInfo, LinkTarget, MeetingStatus, NoteDoc, NoteMeta } from '../../shared/api'
import { findNoteByPath, isNoteHref, resolveNoteHref } from '../../shared/notelink'
import type { SerializedError } from '../../shared/codes'
import { bridge, cmd, CommandError, errorCode, newOpId, runPaletteCommand } from './api'
import { cycleFocus, focusList, listKeys } from './keynav'
import { keyLabel, matchesKey } from '../../shared/shortcuts'
import { ConflictDialog } from './ConflictDialog'
import { Editor, type EditorHandle, type EditorViewState } from './Editor'
import { FileView } from './FileView'
import { DocTabBar, idOfKey, tabKey, useDocTabs } from './DocTabs'
import { FilesPane } from './FilesPane'
import { QuickGuide } from './QuickGuide'
import { exportBackup, MoveGuide, MovedScreen, RestoreDialog } from './Backup'
import { tourSeen, useTour } from './Tour'
import { FileExplorer, FilesSplitter, type FileExplorerHandle } from './FileExplorer'
import { Palette, type PaletteAction } from './Palette'
import { ApprovalDialog } from './ApprovalDialog'
import { ChatMain, ChatSidebar, useChat } from './Chat'
import { WorkspaceDialog, type WorkspaceDialogMode } from './WorkspaceDialog'
import { SettingsDialog } from './SettingsDialog'
import { UpdateToast } from './UpdateSettings'
import { PluginPanel } from './PluginPanel'
import { DbChat } from './DbChat'
import { loadRail, RailEditDialog, RailMenu, saveRail, visibleRail, type RailItem, type RailPrefs } from './RailEdit'
import { Icon, IconButton, Tooltip } from './Icon'
import { FolderTree, type TreeFolder } from './FolderTree'
import { NoteRootsDialog, useNoteRoots } from './NoteRoots'
import { PinnedRows } from './PinnedRows'
import { usePins } from './pins'
import { CalendarMain, CalendarSidebar, meetingNote, useCalendar } from './Calendar'
import { MeetingButton } from './MeetingButton'
import { AlertsButton, useAlerts } from './Alerts'
import { QuickEventDialog, eventWhen, whenText } from './QuickEvent'
import { PreviewToggle } from './PreviewToggle'
import { setPreviewMode, usePreview } from './previewMode'
import type { CalendarEvent, CalendarReminder, ChatMessage, ConnectorDraft } from '../../shared/api'
import { firstLine, quoteOf } from './MessageActions'
import { eventLink, parseEventLink, reminderWhen } from '../../shared/remind'
import { PLUGIN_ICONS, type PluginInfo } from '../../shared/plugins'
import { PluginDataView } from './PluginDataView'
import { PLUGIN_DATA_LINK } from '../../shared/plugins'
import { RecoveryDialog } from './RecoveryDialog'
import { TerminalPanel, type TermDock, type TerminalHandle } from './TerminalPanel'
import { askAgent, onAskAgent, onChannelAi, onOpenBoard, promptRequest, setBuiltinOverrides } from './agentAsk'
import { useAiConfig } from './AiSettings'
import { ARTIFACT_LINK } from './ArtifactView'
import { ShowPanel, type ShowItem } from './ShowPanel'
import { modClick, setShowHandlers, showInFiles } from './showIn'
import { goFolder } from './filesNav'
import { FullButton, useFullView } from './fullview'
import { WorkMain, WorkSide } from './WorkView'
import { addWorkShow, type WorkShow } from './WorkShows'
import { NoteAgent } from './NoteAgent'
import { channelTitle } from './ChatExtras'
import { NoteSession, type Conflict, type SaveState } from './session'
import { commandFor } from '../../shared/agentKind'
import { getLang, t } from '../../shared/i18n'

interface Toast {
  key: number
  error: SerializedError
  opId?: string
}

const STATE_LABEL: Record<SaveState, string> = {
  saved: t('Saved'),
  dirty: t('Editing'),
  saving: t('Saving'),
  conflict: t('Conflict'),
  failed: t('Save failed'),
}

const noteLink = (id: string) => `krillspace://note/${id}`
/** 노트 트리에서 기본 노트 폴더 자리의 ID(':'는 폴더 이름에 쓸 수 없다) */
const PRIMARY_ROOT = ':notes'

const RAIL_W = 52
/** 아이콘 아래에 이름을 보일 때의 왼쪽 줄 너비 */
const RAIL_W_LABELS = 68
const SIDE_DEFAULT = 280
/** 파일 탭의 왼쪽 목록(즐겨찾기·위치)은 따로, 더 좁게 둔다 */
const FILES_SIDE_DEFAULT = 200
const SIDE_MIN = 200
const SIDE_COLLAPSE = 120
const clampSide = (w: number, min = SIDE_MIN) => Math.round(Math.min(Math.max(w, min), Math.max(min, Math.min(640, window.innerWidth - 420))))
const FILES_SIDE_MIN = 150

/** 왼쪽 탭 줄의 대표 탭 */
type Mode = 'work' | 'notes' | 'files' | 'chat' | 'calendar' | 'plugins' | 'app'
/** 왼쪽 줄에 앱 탭으로 보이는 플러그인의 최대 수(넘는 것은 설정 > 플러그인에서 꺼야 보인다) */
const MAX_APP_TABS = 6

export function App() {
  const [notes, setNotes] = useState<NoteMeta[]>([])
  /** 노트 폴더 안의 폴더(빈 폴더 포함) */
  const [folders, setFolders] = useState<string[]>([])
  const [newFolder, setNewFolder] = useState(false)
  const [rootsOpen, setRootsOpen] = useState(false)
  const [doc, setDoc] = useState<NoteDoc | null>(null)
  const [title, setTitle] = useState('')
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [conflict, setConflict] = useState<Conflict | undefined>()
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ meta: NoteMeta; snippet: string }[] | null>(null)
  const [backlinks, setBacklinks] = useState<LinkTarget[]>([])
  const [paletteOpen, setPaletteOpen] = useState(false)
  // 빠른 기능 안내: 도움말 메뉴·설정의 단축키 칸에서 열고, 작업 탭 둘러보기를 본 뒤 처음 한 번 저절로 뜬다
  const quickGuide = useTour('quick', tourSeen('work'))
  useEffect(() => {
    const open = () => (setSettingsOpen(false), quickGuide.start())
    window.addEventListener('krillspace:quick-guide', open)
    return () => window.removeEventListener('krillspace:quick-guide', open)
  }, [quickGuide.start])
  // 전체 백업과 복구(Backup.tsx): 복구 창, PC 옮기기 안내, 옮긴 PC의 잠금 화면
  const [restoreOpen, setRestoreOpen] = useState(false)
  const [moveGuideOpen, setMoveGuideOpen] = useState(false)
  const [backup, setBackup] = useState<BackupStatus | null>(null)
  useEffect(() => {
    const restore = () => (setSettingsOpen(false), setMoveGuideOpen(false), setRestoreOpen(true))
    const guide = () => (setSettingsOpen(false), setMoveGuideOpen(true))
    const recovery = (e: Event) => (setSettingsOpen(false), setRecoveryRenew((e as CustomEvent<{ renew?: boolean } | null>).detail?.renew === true), setRecoveryOpen(true))
    window.addEventListener('krillspace:restore', restore)
    window.addEventListener('krillspace:move-guide', guide)
    window.addEventListener('krillspace:recovery', recovery)
    return () => {
      window.removeEventListener('krillspace:restore', restore)
      window.removeEventListener('krillspace:move-guide', guide)
      window.removeEventListener('krillspace:recovery', recovery)
    }
  }, [])
  const [commands, setCommands] = useState<CommandInfo[]>([])
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  // 통합 알림(왼쪽 줄 아래의 종): 잠깐 떴다 사라지는 알림을 모아 둔다
  const alerts = useAlerts()
  const alertsRef = useRef(alerts)
  alertsRef.current = alerts
  // 일정 알림: 닫을 때까지 화면 아래에 남는다(최근 5개)
  const [reminders, setReminders] = useState<CalendarReminder[]>([])
  // 알림의 "언제"(몇 분 뒤)를 1분마다 다시 그린다
  const [, setMinute] = useState(0)
  useEffect(() => {
    if (reminders.length === 0) return
    const timer = setInterval(() => setMinute((n) => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [reminders.length])
  const [notice, setNotice] = useState('')
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  // 복구 키를 잃어버려 새로 만들기 화면부터 연다
  const [recoveryRenew, setRecoveryRenew] = useState(false)
  /** 열어 보는 플러그인 데이터의 링크 */
  const [pluginData, setPluginData] = useState<string | null>(null)
  const [quickEventOpen, setQuickEventOpen] = useState(false)
  /** 빠른 일정 추가로 방금 넣은 일정(화면 아래에 넣었다고 알리고, 누르면 그 일정을 연다) */
  const [added, setAdded] = useState<{ key: number; title: string; when: string; link: string } | null>(null)
  useEffect(() => {
    if (!added) return
    const timer = setTimeout(() => setAdded((a) => (a?.key === added.key ? null : a)), 6000)
    return () => clearTimeout(timer)
  }, [added])
  const [settingsOpen, setSettingsOpen] = useState(false)
  /** 설정 창을 열 때 처음 보일 칸(팔레트의 "단축키"는 단축키 칸으로 연다) */
  /** 파일 탭을 메뉴에 늘 보이는가(설정 > 파일 검색) */
  const [settingsSection, setSettingsSection] = useState<'general' | 'keys' | 'ai' | 'connectors' | 'files' | 'plugins'>('general')
  // AI가 채운 MCP 서버 초안: 설정 창의 MCP 서버 양식이 받아 가면 비운다
  const [connectorDraft, setConnectorDraft] = useState<ConnectorDraft | null>(null)
  const connectorDraftTaken = useCallback(() => setConnectorDraft(null), [])
  useEffect(
    () =>
      bridge.onEvent((e) => {
        if (e.name !== 'connector.draft') return
        setConnectorDraft(e.draft)
        setSettingsSection('connectors')
        setSettingsOpen(true)
      }),
    [],
  )
  // 다른 화면(작업 탭의 MCP 서버 고르기 등)이 설정 창의 한 칸을 연다
  useEffect(() => {
    const open = (e: Event) => {
      const s = (e as CustomEvent<string>).detail
      if (s === 'connectors' || s === 'general' || s === 'ai' || s === 'plugins') (setSettingsSection(s), setSettingsOpen(true))
    }
    window.addEventListener('krillspace:open-settings', open)
    // 다른 화면의 바로 가기 단추가 왼쪽 메뉴의 탭으로 옮겨 달라 한다(goto.tsx)
    const go = (e: Event) => {
      const tab = (e as CustomEvent<string>).detail
      if (tab === 'work' || tab === 'notes' || tab === 'files' || tab === 'chat' || tab === 'calendar') (setSettingsOpen(false), setMode(tab))
    }
    window.addEventListener('krillspace:go-tab', go)
    return () => (window.removeEventListener('krillspace:open-settings', open), window.removeEventListener('krillspace:go-tab', go))
  }, [])
  /** 터미널의 글자 크기(앱 설정) */
  const [termFont, setTermFont] = useState(13)
  /** 지금 쓰는 단축키(설정에서 바꿀 수 있음). 메뉴의 것은 메인이 걸고, 화면 한 곳에서만 듣는 것(작업 탭)을 화면이 쓴다 */
  const [shortcuts, setShortcuts] = useState<Record<string, string>>({})
  const [termDock, setTermDock] = useState<TermDock>('bottom')
  const [termSize, setTermSize] = useState(0.42)
  const [hunksOpen, setHunksOpen] = useState(false)
  const [bundle, setBundle] = useState('')
  const preview = usePreview()

  /** 사이드바에 보이는 것 */
  // 첫 화면은 작업 탭(AI가 머무는 자리)
  const [mode, setMode] = useState<Mode>('work')
  /** 켜 둔 화면 플러그인과 지금 보는 것 */
  /** 켜져 있는 플러그인 모두. panels는 플러그인 탭에 설정 화면을 두는 것, apps는 왼쪽 줄에 자기 탭을 두는 것 */
  const [plugins, setPlugins] = useState<PluginInfo[]>([])
  const panels = useMemo(() => plugins.filter((p) => p.places.settings), [plugins])
  const apps = useMemo(() => plugins.filter((p) => p.places.app).slice(0, MAX_APP_TABS), [plugins])
  const [appId, setAppId] = useState<string | null>(null)
  // DB 화면(기본 제공 플러그인 db) 옆 AI 칸: 고른 데이터 소스, AI가 쓴 SQL을 DB 화면에 넣는 통로, 칸 보이기
  const [dbSource, setDbSource] = useState<{ id: string; name: string } | null>(null)
  const dbSend = useRef<((sql: string) => void) | null>(null)
  const dbTab = useRef<((action: 'next' | 'prev' | 'close') => void) | null>(null)
  const [dbChatOn, setDbChatOn] = useState(() => localStorage.getItem('krillspace.dbChat') !== 'off')
  const toggleDbChat = (on: boolean) => {
    setDbChatOn(on)
    localStorage.setItem('krillspace.dbChat', on ? 'on' : 'off')
  }
  const [panelId, setPanelId] = useState<string | null>(null)
  const [wsDialog, setWsDialog] = useState<WorkspaceDialogMode | null>(null)
  /** 본문의 탭: 노트 쪽은 노트 탭, 파일 쪽은 파일 탭. 노트 탭의 고른 것이 doc이다 */
  const noteTabs = useDocTabs('krillspace.noteTabs', 'note')
  const fileTabs = useDocTabs('krillspace.fileTabs', 'file')
  // 노트 탭에 연 노트 폴더 밖의 MD 파일(복사하지 않고 그 자리의 파일을 본다)
  const noteFile = noteTabs.current?.kind === 'file' ? noteTabs.current : undefined
  /** 노트 탭을 바꿨다 돌아올 때 되살릴 커서와 스크롤(이번 실행 안에서만) */
  const viewStates = useRef(new Map<string, EditorViewState>())
  /** 노트 목록을 한 번이라도 받았는가(지난번에 열어 둔 탭을 되살리는 때) */
  const [listed, setListed] = useState(false)

  /** 터미널 패널. 한 번 열면 숨겨도 화면을 없애지 않는다(출력이 이어진다) */
  const [termOpen, setTermOpen] = useState(false)
  const [termUsed, setTermUsed] = useState(false)
  const terminal = useRef<TerminalHandle>(null)
  const showTerminal = useCallback(() => {
    setTermUsed(true)
    setTermOpen(true)
  }, [])
  // 에이전트에게 일 맡기기(agentAsk.ts): 터미널 패널을 열고 새 탭에서 에이전트를 띄운다
  useEffect(
    () =>
      // 맡긴 일은 앱이 뒤에서 돌리고(agent.run), 진행과 답은 작업 탭의 결과 카드로 모인다
      onAskAgent((req) => {
        setMode('work')
        void cmd('agent.run', { kind: req.kind ?? 'task', prompt: req.prompt, title: req.title, ...(req.project ? { project: req.project } : {}), ...(req.ws && req.channel ? { ws: req.ws, channel: req.channel } : {}), ...(req.ask ? { ask: req.ask } : {}), ...(req.attach?.length ? { attach: req.attach } : {}), ...(req.refs?.length ? { refs: req.refs } : {}) }).catch((e) => showErrorRef.current(e))
      }),
    [],
  )
  useEffect(() => onOpenBoard(() => setMode('work')), [])
  // 채널 AI: 그 채널의 폴더에서 터미널 탭을 열고 에이전트를 띄운다. 채널의 팀 지침은 앱 연결로 받는다
  useEffect(
    () =>
      onChannelAi((c) => {
        showTerminal()
        void (async () => {
          try {
            const { agent } = await cmd('settings.get', {})
            for (let i = 0; i < 100 && !terminal.current; i++) await new Promise((res) => setTimeout(res, 30))
            await terminal.current?.ask({ command: agent.command, title: `🤖 ${c.name}`.slice(0, 40), channel: { ws: c.ws, channel: c.channel } })
          } catch (e) {
            showErrorRef.current(e)
          }
        })()
      }),
    [showTerminal],
  )

  const editor = useRef<EditorHandle | null>(null)
  const filesPane = useRef<FileExplorerHandle>(null)
  // 파일 탭 오른쪽의 미리 보기: 보이는가와 너비(px, 0이면 기본)
  const [filesPreview, setFilesPreview] = useState(() => localStorage.getItem('krillspace.files.preview') !== 'off')
  const [filesPreviewW, setFilesPreviewW] = useState(() => Number(localStorage.getItem('krillspace.files.previewWidth')) || 0)
  const showFilesPreview = useCallback((on: boolean) => {
    setFilesPreview(on)
    localStorage.setItem('krillspace.files.preview', on ? 'on' : 'off')
  }, [])
  const session = useRef<NoteSession | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const toastKey = useRef(0)
  const docId = doc?.meta.id

  // ---- 오류 표시: 짧은 문구와 코드를 함께 보여 준다 ----
  const showError = useCallback((e: unknown) => {
    if (e instanceof CommandError) {
      setToasts((t) => [...t.slice(-3), { key: ++toastKey.current, error: e.error, opId: e.opId }])
    } else {
      // 명령 오류가 아니면 화면 쪽 버그다. 메인 로그에 남긴다.
      const err = e instanceof Error ? e : new Error(String(e))
      bridge.reportError({ name: err.name, frames: (err.stack ?? '').split('\n').filter((l) => l.trim().startsWith('at ')).slice(0, 8) })
    }
  }, [])
  const run = useCallback(<T,>(p: Promise<T>): Promise<T | undefined> => p.catch((e) => (showError(e), undefined)), [showError])
  const showErrorRef = useRef(showError)
  // AI 설정: 팔레트의 프롬프트와, 고친 기본 요청 틀(agentAsk.ts)
  const [aiConfig] = useAiConfig(showError)
  useEffect(() => setBuiltinOverrides(aiConfig?.builtins ?? {}), [aiConfig])
  showErrorRef.current = showError
  /** 작업 탭(WorkView.tsx)의 맡기는 칸에 들어가라는 신호(⌘/Ctrl+Shift+A)와, 사용자를 기다리는 에이전트가 있는지(작업 탭의 점) */
  const [workFocus, setWorkFocus] = useState(0)
  const boardOpen = mode === 'work'
  /** AI가 보여 달라고 한 것(ui.show) */
  const [shown, setShown] = useState<ShowItem | null>(null)
  /** 작업 탭 대화의 AI가 보여 달라고 한 것: 작업 탭 오른쪽 칸에 쌓는다(화면을 옮기지 않는다). seq는 새 것이 온 횟수 */
  const [workShows, setWorkShows] = useState<{ list: WorkShow[]; seq: number }>({ list: [], seq: 0 })
  const [agentWaiting, setAgentWaiting] = useState(false)
  const boardOpenRef = useRef(boardOpen)
  boardOpenRef.current = boardOpen
  useEffect(() => {
    const states = new Map<string, boolean>()
    /** 종에 이미 남긴 실행(같은 실행의 바뀜이 여러 번 와도 한 번만 남긴다) */
    const told = new Set<string>()
    const off = bridge.onEvent((e) => {
      if (e.name === 'agent.changed') {
        // 다른 화면에 있거나 창을 보고 있지 않은(최소화·다른 앱) 사이에 답이 오면 종에 남긴다. 작업 탭의 점과 잠깐 뜨는 알림은 다른 화면에 있을 때만
        const away = !boardOpenRef.current
        if (e.run.state === 'running') told.delete(e.run.id)
        else if ((away || !document.hasFocus()) && !told.has(e.run.id)) {
          told.add(e.run.id)
          if (told.size > 200) told.delete(told.values().next().value!)
          const text = e.run.state === 'done' ? t('The agent answered: {title}', { title: e.run.title }) : t('The agent stopped: {title}', { title: e.run.title })
          if (away) {
            states.set(`run:${e.run.id}`, true)
            setNotice(text)
            setTimeout(() => setNotice((n) => (n === text ? '' : n)), 4000)
          }
          // 종에도 남긴다: 누르면 그 대화를 연다(어느 업무의 대화인지 모르면 작업 탭만 연다)
          const at = e.project && e.run.thread ? { project: e.project, id: e.run.thread } : undefined
          alertsRef.current.push({
            key: `run:${e.run.thread ?? e.run.id}`,
            icon: 'agent',
            text,
            sub: e.run.project,
            open: () => {
              if (!at) return setMode('work')
              void cmd('ai.setCurrent', { project: at.project })
                .then(() => cmd('agent.openThread', at))
                .then(() => setMode('work'), (err) => showErrorRef.current(err))
            },
          })
        }
      } else if (e.name === 'term.state') {
        if (e.agent && e.state === 'waiting') states.set(e.id, true)
        else states.delete(e.id)
      } else return
      setAgentWaiting(states.size > 0)
    })
    // 작업 탭을 열면 본 것으로 친다
    const seen = () => {
      for (const k of [...states.keys()]) if (k.startsWith('run:')) states.delete(k)
      setAgentWaiting(states.size > 0)
    }
    window.addEventListener('krillspace:agent-seen', seen)
    return () => (off(), window.removeEventListener('krillspace:agent-seen', seen))
  }, [])
  useEffect(() => {
    if (boardOpen) window.dispatchEvent(new Event('krillspace:agent-seen'))
  }, [boardOpen])

  const flash = useCallback((text: string) => {
    setNotice(text)
    setTimeout(() => setNotice((n) => (n === text ? '' : n)), 2500)
  }, [])

  const chat = useChat(mode === 'chat', showError)
  const calendar = useCalendar(mode === 'calendar', showError)
  // 빠른 메모 창에서 "일정으로"를 고름: 일정 탭의 추가 폼을 그 제목으로 연다
  const calRef = useRef(calendar)
  calRef.current = calendar
  useEffect(
    () =>
      bridge.onEvent((e) => {
        if (e.name !== 'quick.compose') return
        setMode('calendar')
        calRef.current.compose(true, { title: e.title, memo: '', ...(e.when ? { when: e.when } : {}) })
      }),
    [],
  )
  const calendarRef = useRef(calendar)
  calendarRef.current = calendar
  // 왼쪽 목록(노트·파일·채널)의 너비와 접힘. 이 기기의 화면에만 둔다
  // 왼쪽 아이콘 줄: 탭 차례와 이름 표시(오른쪽 클릭 메뉴). 이름을 보이면 줄이 조금 넓어진다
  const [rail, setRailState] = useState<RailPrefs>(loadRail)
  const setRail = useCallback((p: RailPrefs) => (saveRail(p), setRailState(p)), [])
  const [railMenu, setRailMenu] = useState<{ x: number; y: number } | null>(null)
  const closeRailMenu = useCallback(() => setRailMenu(null), [])
  const [railEdit, setRailEdit] = useState(false)
  const railW = rail.labels ? RAIL_W_LABELS : RAIL_W
  const [side, setSide] = useState(() => ({
    w: clampSide(Number(localStorage.getItem('krillspace.sideWidth')) || SIDE_DEFAULT),
    fw: clampSide(Number(localStorage.getItem('krillspace.filesSideWidth')) || FILES_SIDE_DEFAULT, FILES_SIDE_MIN),
    hidden: localStorage.getItem('krillspace.sideHidden') === '1',
  }))
  // 지금 탭의 왼쪽 목록 너비(파일 탭만 따로)
  const sideW = mode === 'files' ? side.fw : side.w
  useEffect(() => {
    localStorage.setItem('krillspace.sideWidth', String(side.w))
    localStorage.setItem('krillspace.filesSideWidth', String(side.fw))
    localStorage.setItem('krillspace.sideHidden', side.hidden ? '1' : '0')
  }, [side])
  const dragSide = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    const left = el.parentElement!.getBoundingClientRect().left + railW
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      const w = ev.clientX - left
      // 아주 좁게 끌면 접는다
      setSide(w < SIDE_COLLAPSE ? (s) => ({ ...s, hidden: true }) : (s) => (mode === 'files' ? { ...s, fw: clampSide(w, FILES_SIDE_MIN), hidden: false } : { ...s, w: clampSide(w), hidden: false }))
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  // 지금 보는 것을 메인에 알린다. 터미널의 AI가 ui_current로 읽는다("이 스레드 요약해 줘")
  const chatView = mode === 'chat' && chat.ws ? (chat.activity ? 'activity' : chat.note ? 'wsnote' : 'channel') : undefined
  const current = {
    view: mode,
    note: mode === 'notes' && !noteFile ? doc?.meta.id : undefined,
    file: mode === 'files' ? fileTabs.current?.id : mode === 'notes' ? noteFile?.id : undefined,
    ws: chatView ? chat.ws?.id : undefined,
    channel: chatView === 'channel' ? chat.channel?.id : undefined,
    thread: chatView === 'channel' ? chat.thread?.[0]?.id : undefined,
    wsnote: chatView === 'wsnote' ? chat.note?.id : undefined,
    plugin: mode === 'plugins' ? (panels.find((p) => p.id === panelId) ?? panels[0])?.id : mode === 'app' ? appId ?? undefined : undefined,
  }
  const currentKey = JSON.stringify(current)
  // 지금 보는 채널(AI가 읽어도 되는 채널만). 명령 창에서 보내는 일이 이 채널에 이은 업무·팀 지침으로 돈다
  const aiChannel = useMemo(
    () => (chatView === 'channel' && chat.ws?.aiAccess && chat.channel && !chat.channel.aiHidden ? { ws: chat.ws.id, channel: chat.channel.id, name: channelTitle(chat.channel) } : undefined),
    [chatView, chat.ws, chat.channel],
  )
  // 작업 탭은 마지막으로 본 채널을 기준으로 돈다(채널에서 ⌘/Ctrl+Shift+A로 넘어온 경우. 사용자가 뺄 수 있다)
  const [workChannel, setWorkChannel] = useState<typeof aiChannel>()
  useEffect(() => {
    if (aiChannel) setWorkChannel(aiChannel)
    else if (mode === 'chat') setWorkChannel(undefined)
  }, [aiChannel, mode])
  useEffect(() => {
    void cmd('ui.setCurrent', JSON.parse(currentKey) as typeof current).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentKey])
  // 링크를 여는 함수가 채팅 상태가 바뀔 때마다 새로 만들어지지 않게 한다(편집기에 넘기는 값이다)
  const chatRef = useRef(chat)
  chatRef.current = chat

  // ---- 목록 ----
  const reload = useCallback(async () => {
    const [list, dirs] = await Promise.all([run(cmd('note.list', {})), run(cmd('note.folders', {}))])
    if (list) {
      setNotes(list)
      setListed(true)
    }
    if (dirs) setFolders(dirs)
  }, [run])
  const reloadFolders = useCallback(async () => {
    const dirs = await run(cmd('note.folders', {}))
    if (dirs) setFolders(dirs)
  }, [run])

  const refreshBacklinks = useCallback(
    async (id: string) => {
      const b = await run(cmd('link.backlinks', { link: noteLink(id) }))
      if (b) setBacklinks(b)
    },
    [run],
  )

  // ---- 노트 열기와 닫기 ----
  const closeCurrent = useCallback(async () => {
    const s = session.current
    session.current = null
    if (s) await s.close()
  }, [])

  const openSeq = useRef(0)
  const noteTabsRef = useRef(noteTabs)
  noteTabsRef.current = noteTabs
  /** 노트를 노트 탭으로 연다(이미 있으면 그 탭을 고른다) */
  /** 노트를 노트 탭으로 연다. temp면 잠깐 보는 탭(목록에서 한 번 누름. 두 번 누르면 남겨 두는 탭) */
  const openNote = useCallback(
    async (id: string, o?: { temp?: boolean }) => {
      noteTabsRef.current.open(id, o?.temp ? { temp: true } : undefined)
      if (session.current?.id === id) return
      const seq = ++openSeq.current
      // 떠나는 노트의 커서와 스크롤을 기억한다
      const vs = editor.current?.viewState()
      if (vs && session.current) viewStates.current.set(session.current.id, vs)
      await closeCurrent()
      const d = await run(cmd('note.read', { id }))
      if (seq !== openSeq.current) return // 그 사이에 다른 탭을 골랐다
      if (!d) {
        noteTabsRef.current.retain((x) => x.id !== id)
        return
      }
      noteTabsRef.current.setTitle(id, d.meta.title)
      setDoc(d)
      setTitle(d.meta.title)
      setSaveState('saved')
      setConflict(undefined)
      void refreshBacklinks(id)
    },
    [closeCurrent, run, refreshBacklinks],
  )
  /** 노트 탭 줄의 탭을 고른다: 노트면 노트를 열고, 파일(노트 폴더 밖의 MD)이면 그 탭을 앞으로 */
  const openNoteKey = useCallback(
    (key: string) => {
      if (key.startsWith('file:')) noteTabsRef.current.open(idOfKey(key), { kind: 'file' })
      else void openNote(idOfKey(key))
    },
    [openNote],
  )

  // 편집기가 새 노트로 만들어진 뒤에 저장 세션을 붙인다
  useEffect(() => {
    if (!doc || !editor.current) return
    const s = new NoteSession(doc, {
      editor: editor.current,
      update: (id, content, baseHash) => cmd('note.update', { id, content, baseHash }),
      onState: (st, c) => {
        setSaveState(st)
        setConflict(c)
        // 잠깐 보던 노트를 고치기 시작하면 남겨 두는 탭이 된다
        if (st === 'dirty' && noteTabsRef.current.tabs.find((x) => x.id === doc.meta.id)?.temp) void noteTabsRef.current.open(doc.meta.id)
      },
      onError: showError,
      onMeta: (m) => setNotes((list) => list.map((n) => (n.id === m.id ? m : n)).sort((a, b) => b.mtime - a.mtime)),
    })
    session.current = s
    return () => {
      if (session.current === s) session.current = null
      void s.close()
    }
    // 노트가 바뀔 때만 다시 만든다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId])

  /** 새 노트. folder를 주면 그 폴더 안에 만든다 */
  const createNote = useCallback(async (folder?: string) => {
    const meta = await run(cmd('note.create', folder ? { folder } : {}))
    if (!meta) return
    await reload()
    await openNote(meta.id)
    editor.current?.focus()
  }, [run, reload, openNote])

  const renameNote = useCallback(async () => {
    if (!doc) return
    const next = title.trim()
    if (!next || next === doc.meta.title) {
      setTitle(doc.meta.title)
      return
    }
    const meta = await run(cmd('note.rename', { id: doc.meta.id, title: next }))
    if (meta) {
      setDoc((d) => (d && d.meta.id === meta.id ? { ...d, meta } : d))
      setTitle(meta.title)
      void reload()
    } else setTitle(doc.meta.title)
  }, [doc, title, run, reload])

  const deleteNote = useCallback(async () => {
    if (!doc) return
    if (!window.confirm(t('Move "{title}" to the trash?', { title: doc.meta.title }))) return
    const id = doc.meta.id
    session.current?.discard() // 지울 노트는 저장하지 않는다
    session.current = null
    setDoc(null)
    const next = noteTabs.retain((x) => x.id !== id)
    await run(cmd('note.delete', { id }))
    void reload()
    if (next) openNoteKey(next)
  }, [doc, run, reload, noteTabs, openNoteKey])

  /** 노트 탭을 닫는다. 보던 탭이면 옆 탭을 연다 */
  const closeNoteTab = useCallback(
    async (key: string) => {
      const id = idOfKey(key)
      const wasActive = noteTabs.active === key
      const next = noteTabs.close(key)
      viewStates.current.delete(id)
      // 파일 탭을 닫으면 옆 탭을 보인다(노트면 그 노트를 연다)
      if (key.startsWith('file:')) {
        if (wasActive && next) openNoteKey(next)
        return
      }
      if (session.current?.id !== id) return
      openSeq.current++
      await closeCurrent()
      if (next && !next.startsWith('file:')) openNoteKey(next)
      else {
        setDoc(null)
        if (next) openNoteKey(next)
      }
    },
    [noteTabs, closeCurrent, openNoteKey],
  )

  // 남겨 두는 파일 탭(잠깐 보는 탭이 아닌 것)은 파일 ID를 보관해 둔다. 검색 결과의 ID는 임시라 앱을 다시 켜면 사라져,
  // 되살린 탭이 켤 때마다 SEARCH-0004로 실패했다. 보관은 고정과 같은 file.link(files.json에 ID만)
  const keptFiles = useRef(new Set<string>())
  useEffect(() => {
    for (const x of fileTabs.tabs) {
      if (x.temp || keptFiles.current.has(x.id)) continue
      keptFiles.current.add(x.id)
      // 예전에 임시 ID로 남긴 탭(다시 켜서 ID가 사라짐)은 여기서 한꺼번에 닫는다
      void cmd('file.link', { id: x.id }).catch((e) => {
        if (errorCode(e) === 'SEARCH-0004') fileTabs.close(tabKey({ kind: 'file', id: x.id }))
      })
    }
  }, [fileTabs.tabs])

  /** 파일을 파일 탭으로 연다. keep이 아니면 잠깐 보는 탭 */
  const openFile = useCallback(
    (id: string, keep = true) => {
      setMode('files')
      showFilesPreview(true)
      fileTabs.open(id, { temp: !keep })
    },
    [fileTabs, showFilesPreview],
  )
  // 파일 찾기 창(⌘/Ctrl+Shift+F)에서 고른 파일을 파일 보기의 남겨 두는 탭으로 연다
  const openFileRef = useRef(openFile)
  openFileRef.current = openFile
  useEffect(
    () =>
      bridge.onEvent((e) => {
        if (e.name === 'find.open') openFileRef.current(e.id, true)
        if (e.name === 'settings.open') (setSettingsSection(e.section), setSettingsOpen(true))
        // 빠른 AI 질의 창의 "앱에서 열기"(또는 답이 끝났다는 알림): 그 업무를 지금 업무로 하고 그 대화를 AI 탭에 연다
        else if (e.name === 'ask.open')
          void cmd('ai.setCurrent', { project: e.project })
            .then(() => cmd('agent.openThread', { project: e.project, id: e.id }))
            .then(() => setMode('work'), (err) => showErrorRef.current(err))
      }),
    [],
  )

  /** 노트 폴더 밖의 마크다운 파일을 노트로 복사해 노트 탭으로 연다 */
  const importFile = useCallback(
    async (name: string, text: string) => {
      const meta = await run(cmd('note.create', { title: name.replace(/\.(md|markdown)$/i, '').slice(0, 120) || t('Untitled'), content: text }))
      if (!meta) return
      await reload()
      setMode('notes')
      await openNote(meta.id)
      flash(t('Copied into notes'))
    },
    [run, reload, openNote, flash],
  )

  // 상대 경로 링크를 풀 때 쓰는 지금 노트의 경로와 노트 목록
  const linkFrom = useRef<{ path: string; notes: NoteMeta[] } | undefined>(undefined)
  linkFrom.current = doc ? { path: doc.meta.path, notes } : undefined
  const openLink = useCallback(
    (link: string) => {
      const m = /^krillspace:\/\/note\/(.+)$/.exec(link)
      const f = /^krillspace:\/\/file\/(.+)$/.exec(link)
      const c = /^krillspace:\/\/(channel|msg|thread)\/([0-9a-f]{32})~(.+)$/.exec(link)
      const sn = /^krillspace:\/\/wsnote\/([0-9a-f]{32})~([0-9a-f]{32})$/.exec(link)
      const tm = /^krillspace:\/\/term\/(t[0-9a-f]{12})$/.exec(link)
      const ev = parseEventLink(link)
      // 아티팩트는 작업 탭 옆 칸에서 본다
      if (ARTIFACT_LINK.test(link)) {
        setWorkShows((s) => ({ list: addWorkShow(s.list, { kind: 'link', title: '', link, id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` }), seq: s.seq + 1 }))
        return setMode('work')
      }
      // 플러그인이 내놓은 데이터: 내용을 읽어 작은 창으로 보여 준다
      if (PLUGIN_DATA_LINK.test(link)) return setPluginData(link)
      // 노트 본문의 상대 경로 링크([공정](0._공정_프로세스.md)): 지금 노트의 폴더 기준으로 다른 노트를 찾는다
      if (isNoteHref(link)) {
        const from = linkFrom.current
        const target = from ? resolveNoteHref(from.path, link) : undefined
        const hit = target ? findNoteByPath(from!.notes, target) : undefined
        if (hit) {
          setMode('notes')
          void openNote(hit.id)
        } else flash(t('No note at that link: {path}', { path: target ?? link }))
        return
      }
      if (ev) {
        setMode('calendar')
        calendarRef.current.focus(ev)
        return
      }
      if (tm) {
        showTerminal()
        // 패널이 막 떴으면 세션 목록을 받은 뒤에 고른다
        const pick = (left: number) => {
          if (!terminal.current?.select(tm[1]) && left > 0) setTimeout(() => pick(left - 1), 100)
        }
        pick(10)
        return
      }
      if (sn) {
        setMode('chat')
        void chatRef.current.goto({ ws: sn[1], note: sn[2] })
      } else if (m) {
        setMode('notes')
        void openNote(m[1])
      } else if (c) {
        setMode('chat')
        void chatRef.current.goto(c[1] === 'channel' ? { ws: c[2], channel: c[3] } : { ws: c[2], message: c[3] })
      } else if (f) openFile(f[1])
      else if (/^https?:\/\//.test(link)) window.open(link) // 메인이 기본 브라우저로 넘긴다
      else void run(cmd('link.resolve', { link })) // 아직 열 수 없는 종류: 메인이 사유 코드를 돌려준다
    },
    [openNote, openFile, run, flash],
  )

  // 지난번에 열어 둔 노트 탭을 되살린다: 노트 목록을 받은 뒤에, 없어진 노트의 탭은 빼고
  const restored = useRef(false)
  useEffect(() => {
    if (!listed || restored.current) return
    restored.current = true
    const ids = new Set(notes.map((n) => n.id))
    const active = noteTabs.retain((x) => x.kind === 'file' || ids.has(x.id))
    if (active && !session.current) openNoteKey(active)
    // 처음 한 번만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listed])

  /** 스레드를 노트로 옮기고 그 노트를 연다 */
  const threadToNote = useCallback(
    async (noteTitle: string, content: string) => {
      const meta = await run(cmd('note.create', { title: noteTitle, content }))
      if (!meta) return
      await reload()
      setMode('notes')
      await openNote(meta.id)
      flash(t('Moved the thread to a note'))
    },
    [run, reload, openNote, flash],
  )

  // 메시지를 내 할 일로 더한다(첫 줄이 제목, 여러 줄이면 글 전체를 메모로, 메시지 링크를 달아 둠)
  const messageToTask = useCallback(
    async (m: ChatMessage) => {
      const title = firstLine(m.text, 500)
      if (!title) return
      const notes = m.text.trim() !== title ? m.text.trim().slice(0, 8000) : undefined
      const made = await run(cmd('tasks.create', { title, link: m.link, ...(notes ? { notes } : {}) }))
      if (made) flash(t('Added to tasks'))
    },
    [run, flash],
  )

  // 메시지를 노트에 담는다: 고른 노트의 끝에 인용으로 붙이거나 새 노트를 만든다. 담은 뒤 그 노트를 연다
  const messageToNote = useCallback(
    async (m: ChatMessage, n: NoteMeta | null) => {
      const quote = quoteOf(m)
      let id: string
      if (!n) {
        const meta = await run(cmd('note.create', { title: firstLine(m.text, 120) || t('Saved message'), content: quote }))
        if (!meta) return
        id = meta.id
      } else {
        const doc = await run(cmd('note.read', { id: n.id }))
        if (!doc) return
        const sep = doc.content === '' ? '' : doc.content.endsWith('\n\n') ? '' : doc.content.endsWith('\n') ? '\n' : '\n\n'
        const r = await run(cmd('note.update', { id: n.id, content: `${doc.content}${sep}${quote}`, baseHash: doc.meta.hash }))
        if (!r) return
        if (r.status === 'conflict') {
          flash(t('The note changed while saving. Try again.'))
          return
        }
        id = n.id
      }
      await reload()
      flash(t('Saved to the note'))
      setMode('notes')
      await openNote(id)
    },
    [run, reload, openNote, flash],
  )

  // 일정 탭의 일정으로 회의 노트를 만들고 연다
  const calendarNote = useCallback(
    async (e: CalendarEvent) => {
      const n = meetingNote(e, calendar.nameOf(e.source))
      const meta = await run(cmd('note.create', n))
      if (!meta) return
      await reload()
      setMode('notes')
      await openNote(meta.id)
      flash(t('Created an event note'))
    },
    [run, reload, openNote, flash, calendar],
  )

  /** 터미널 새 탭에 명령을 넣는다(에이전트 설치·로그인). 패널이 처음 뜨는 것을 잠깐 기다린다 */
  const typeInTerminal = (req: { code: string; title: string; enter: boolean }) => {
    setTermUsed(true)
    setTermOpen(true)
    void (async () => {
      for (let i = 0; i < 100 && !terminal.current; i++) await new Promise((res) => setTimeout(res, 30))
      await terminal.current?.type(req)
    })().catch(showError)
  }

  const copyDiag = useCallback(
    async (opId?: string) => {
      const summary = await run(cmd('diag.summary', {}))
      if (!summary) return
      await navigator.clipboard.writeText(JSON.stringify({ opId, ...summary }, null, 2))
      flash(t('Copied diagnostics'))
    },
    [run, flash],
  )

  // 패널을 열거나 숨긴 것을 메인에 알린다(다시 켰을 때 그대로 둔다). 지난번의 값을 읽기 전에는 알리지 않는다
  const panelKnown = useRef(false)
  useEffect(() => {
    if (panelKnown.current) void cmd('term.panel', { open: termOpen }).catch(showError)
  }, [termOpen, showError])

  /** 터미널 패널을 두는 곳을 바꾸고 기억한다 */
  const dock = useCallback(
    (to: TermDock) => {
      setTermDock(to)
      void run(cmd('settings.set', { termDock: to }))
    },
    [run],
  )
  const dockRef = useRef(() => {})
  dockRef.current = () => {
    showTerminal()
    dock(termDock === 'right' ? 'bottom' : 'right')
  }

  // ---- 화면 플러그인 ----
  useEffect(() => {
    const load = () =>
      cmd('plugin.list', {}).then(
        (l) => setPlugins(l.filter((p) => p.active)),
        () => setPlugins([]), // 실패는 메인이 기록한다. 플러그인 탭만 숨긴다
      )
    void load()
    const off = bridge.onEvent((e) => {
      if (e.name === 'plugin.changed') void load()
    })
    return off
  }, [])
  const panel = panels.find((p) => p.id === panelId) ?? panels[0]
  // 파일 탭은 한 번 연 뒤로 붙여 둔다(다른 탭에 갔다 와도 검색어와 결과가 남게)
  const [filesSeen, setFilesSeen] = useState(false)
  const filesFocus = useRef(false)
  useEffect(() => {
    if (mode !== 'files' || !filesFocus.current || !filesPane.current) return
    filesFocus.current = false
    filesPane.current.focus()
  })
  useEffect(() => {
    if (mode === 'files') setFilesSeen(true)
  }, [mode])
  // 노트 탭에서 보기·파일 탭에서 보기(AI가 보여 준 것, 노트, 파일 미리보기에서 부른다)
  useEffect(
    () =>
      setShowHandlers({
        files: (x) => {
          void cmd('fs.locate', x).then((r) => {
            setSide((s) => ({ ...s, hidden: false }))
            // 미리보기 탭에도 연다(파일 탭에서 보던 그대로)
            openFile(r.file, true)
            goFolder(r.folder, r.file)
          }, showError)
        },
        notes: (id) => {
          setMode('notes')
          void openNote(id)
        },
        fileInNotes: (file, title) => {
          setMode('notes')
          noteTabsRef.current.open(file, { kind: 'file', title })
        },
      }),
    [openNote, showError, openFile],
  )
  // 작업 탭 AI 답의 노트·파일 링크: 그냥 누르면 오른쪽 칸에 띄우고, ⌘/Ctrl+클릭이면 그 탭(노트 탭, 파일 탭)에서 연다
  const workLink = useCallback(
    (link: string) => {
      const note = /^krillspace:\/\/note\/[^/]+$/.test(link)
      const file = /^krillspace:\/\/file\/[^/]+$/.test(link)
      if ((note || file) && !modClick()) {
        setWorkShows((s) => ({ list: addWorkShow(s.list, { kind: note ? 'link' : 'file', title: '', link, id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` }), seq: s.seq + 1 }))
        return
      }
      openLink(link)
    },
    [openLink],
  )
  // 답 아래의 카드: 글은 오른쪽 칸에, 노트·파일은 답 속 링크와 같게
  const openShow = useCallback(
    (x: AgentShow) => {
      if (x.kind !== 'markdown') return workLink(x.link)
      setWorkShows((s) => ({ list: addWorkShow(s.list, { kind: 'markdown', title: x.title, text: x.cut ? `${x.text}\n\n---\n\n${t('This was long, so only the first part is kept here.')}` : x.text, id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` }), seq: s.seq + 1 }))
    },
    [workLink],
  )
  // 전체 화면(켜고 끄기): 노트와 파일 미리보기. 다른 탭으로 가면 끈다
  const noteFull = useFullView()
  const fileFull = useFullView()
  const { exit: noteExit } = noteFull
  const { exit: fileExit } = fileFull
  useEffect(() => {
    if (mode !== 'notes') noteExit()
    if (mode !== 'files') fileExit()
  }, [mode, noteExit, fileExit])
  const [opened, setOpened] = useState<string[]>([])
  useEffect(() => {
    if (mode === 'plugins' && panel && !opened.includes(panel.id)) setOpened((o) => [...o, panel.id])
  }, [mode, panel, opened])
  const openedPanels = panels.filter((p) => opened.includes(p.id))
  // 앱형 플러그인의 화면도 한 번 연 뒤로 살려 둔다
  const app = apps.find((p) => p.id === appId)
  const [openedApps, setOpenedApps] = useState<string[]>([])
  useEffect(() => {
    if (mode === 'app' && app && !openedApps.includes(app.id)) setOpenedApps((o) => [...o, app.id])
  }, [mode, app, openedApps])
  useEffect(() => {
    if (mode === 'plugins' && panels.length === 0) setMode('notes')
    // 보던 앱형 플러그인이 꺼지거나 지워지면 노트로 돌아간다
    if (mode === 'app' && !app) setMode('notes')
  }, [mode, panels.length, app])

  // ---- 시작 ----
  useEffect(() => {
    void reload()
    // 처음 켤 때 만든 사용 안내 노트를 연다
    void run(cmd('app.guide', { first: true })).then((g) => {
      if (!g?.id) return
      setMode('notes')
      void live.current.reload().then(() => live.current.openNote(g.id!))
    })
    void run(cmd('core.commands', {})).then((c) => c && setCommands(c))
    void run(cmd('settings.get', {})).then((s) => {
      if (!s) return
      setShortcuts(s.shortcuts)
      setTermFont(s.term.fontSize)
      setTermDock(s.term.dock)
      setTermSize(s.term.size)
    })
    // 끌 때 패널이 열려 있었고 되살릴 탭이 있으면 패널을 연다(패널이 탭을 되살린다)
    void cmd('term.saved', {})
      .then((r) => {
        if (r.open && r.tabs > 0) showTerminal()
      }, showError)
      .finally(() => (panelKnown.current = true))
    void run(cmd('app.info', {})).then((i) => {
      if (!i) return
      setInfo(i)
      // 처음 실행이면 복구 키 만들기를 한 번 권한다. 기기 키가 바뀌었으면 다시 묶어야 한다
      if (i.recoveryPrompt || i.identity.state === 'rebind') setRecoveryOpen(true)
    })
    // 백업에서 되살린 뒤 처음 켰으면 알린다. 옮긴 PC면 잠금 화면
    void cmd('backup.status', {}).then((b) => {
      setBackup(b)
      if (b.restored && 'files' in b.restored) flash(t('Restored from the backup ({count} files).', { count: b.restored.files }))
      else if (b.restored) showError({ code: b.restored.failed })
    }, showError)
  }, [reload, run])

  // ---- 메인에서 오는 이벤트 ----
  /** 본문 탭 닫기·옮기기. 채팅에서는 채널 사이를 옮긴다. tab.goto는 n번째(9는 맨 끝) */
  const tabAction = (a: 'tab.close' | 'tab.next' | 'tab.prev' | 'tab.goto', n = 1) => {
    if (mode === 'chat') {
      if (a === 'tab.close') return
      const rows = [...document.querySelectorAll<HTMLElement>('.sidebar [data-testid=channel-item], .sidebar [data-testid=dm-item]')]
      if (rows.length === 0) return
      const cur = rows.findIndex((r) => r.classList.contains('selected'))
      const i = a === 'tab.goto' ? (n === 9 ? rows.length - 1 : n - 1) : (cur + (a === 'tab.next' ? 1 : -1) + rows.length) % rows.length
      rows[i]?.click()
      return
    }
    // DB 탭을 보고 있으면 그 안의 쿼리 탭 사이를 옮긴다(n번째 탭으로 가기는 쓰지 않음)
    if (mode === 'app' && appId === 'db') return a === 'tab.goto' ? undefined : dbTab.current?.(a === 'tab.close' ? 'close' : a === 'tab.next' ? 'next' : 'prev')
    const tabs = mode === 'files' ? fileTabs : mode === 'notes' ? noteTabs : null
    if (!tabs) return
    if (a === 'tab.close') {
      if (!tabs.active) return
      if (mode === 'files') fileTabs.close(tabs.active)
      else void closeNoteTab(tabs.active)
      return
    }
    let key: string | null
    if (a === 'tab.goto') {
      const tab = n === 9 ? tabs.tabs[tabs.tabs.length - 1] : tabs.tabs[n - 1]
      key = tab ? tabKey(tab) : null
    } else key = tabs.step(a === 'tab.next' ? 1 : -1)
    if (!key) return
    if (mode === 'files') fileTabs.open(idOfKey(key), { temp: fileTabs.tabs.find((x) => tabKey(x) === key)?.temp })
    else openNoteKey(key)
  }
  /** 터미널에서 고른 출력을 지금 노트의 커서 자리에. 다른 탭을 보고 있으면 노트로 가서 보이게 한다 */
  const insertToNote = (md: string) => {
    if (mode !== 'notes') setMode('notes')
    requestAnimationFrame(() => {
      editor.current?.insertText(md)
      flash(t('Inserted into the note'))
    })
  }
  /** F6: 왼쪽 탭 줄 → 사이드 목록 → 본문 → 터미널 */
  const moveFocus = (dir: 1 | -1) =>
    cycleFocus([document.querySelector<HTMLElement>('.rail'), document.querySelector<HTMLElement>('.sidebar'), document.querySelector<HTMLElement>('main.main'), document.querySelector<HTMLElement>('.term-panel')], dir)
  /** 대표 탭으로(단축키). 사이드바를 보이고 그 목록이나 찾기 칸에 들어간다 */
  const goView = (m: Mode) => {
    if ((m === 'plugins' && panels.length === 0) || m === 'app') return
    setMode(m)
    // 작업 탭은 목록이 아니라 맡기는 칸에 들어간다
    if (m === 'work') return setWorkFocus((n) => n + 1)
    setSide((s) => ({ ...s, hidden: false }))
    // 바뀐 화면이 그려진 뒤에 들어간다(숨은 칸에는 초점이 가지 않는다)
    requestAnimationFrame(() => setTimeout(() => {
      const side = document.querySelector<HTMLElement>('.sidebar')
      if (m === 'files') filesPane.current?.focus()
      else if (!focusList(side)) [...(side?.querySelectorAll<HTMLElement>('input.search') ?? [])].find((el) => el.offsetParent)?.focus()
    }))
  }
  /** 플러그인 개발 문서를 노트로 만들어(있으면 그 노트를) 연다 */
  const openPluginGuide = () =>
    void run(cmd('app.pluginGuide', {})).then((g) => {
      if (!g?.id) return
      setSettingsOpen(false)
      setMode('notes')
      void live.current.reload().then(() => live.current.openNote(g.id))
    })
  const live = useRef({ openNote, openNoteKey, createNote, reload, reloadFolders, refreshBacklinks, docId, tabAction, noteTabs, goView, mode, openPluginGuide, shortcuts })
  live.current = { openNote, openNoteKey, createNote, reload, reloadFolders, refreshBacklinks, docId, tabAction, noteTabs, goView, mode, openPluginGuide, shortcuts }
  // 본문 탭 번호로 가기(mac ⌃1~9, 그 밖 Alt+1~9. 9는 맨 끝), Ctrl+PageDown/PageUp으로 다음·이전 탭. 터미널 안에서는 셸에 맡긴다
  useEffect(() => {
    const mac = bridge.platform === 'darwin'
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      // 다음·이전 탭(기본 ⌘/Ctrl+Shift+] [): 메뉴에도 걸려 있지만 맥은 Shift+]를 '}'로 받아 메뉴 단축키가 맞지 않는다.
      // 그래서 화면이 키 자리(code)로 먼저 받는다. 받으면 기본 동작을 막아 메뉴가 한 번 더 하지 않는다. 터미널 안에서도
      const keys = live.current.shortcuts
      const step = matchesKey(keys['tab.next'] ?? '', e, mac) ? 'tab.next' : matchesKey(keys['tab.prev'] ?? '', e, mac) ? 'tab.prev' : null
      if (step) {
        e.preventDefault()
        e.stopPropagation()
        live.current.tabAction(step)
        return
      }
      if (e.target instanceof Element && e.target.closest('.term-panel')) return
      const d = /^Digit([1-9])$/.exec(e.code)
      const mod = mac ? e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey : e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey
      if (d && mod) {
        e.preventDefault()
        live.current.tabAction('tab.goto', Number(d[1]))
      } else if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.key === 'PageDown' || e.key === 'PageUp')) {
        e.preventDefault()
        live.current.tabAction(e.key === 'PageDown' ? 'tab.next' : 'tab.prev')
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  useEffect(() => {
    const offEvent = bridge.onEvent((e) => {
      const cur = live.current
      switch (e.name) {
        case 'note.changed':
          setNotes((list) => list.map((n) => (n.id === e.meta.id ? e.meta : n)).sort((a, b) => b.mtime - a.mtime))
          if (e.origin === 'external' && session.current?.id === e.meta.id) session.current.onExternal(e.meta, e.content)
          if (cur.docId) void cur.refreshBacklinks(cur.docId)
          break
        case 'note.renamed':
          if (cur.docId === e.meta.id) {
            setDoc((d) => (d ? { ...d, meta: e.meta } : d))
            setTitle(e.meta.title)
          }
          void cur.reload()
          break
        case 'note.deleted': {
          const next = cur.noteTabs.retain((x) => x.id !== e.id)
          if (cur.docId === e.id) {
            session.current?.discard()
            session.current = null
            setDoc(null)
            flash(t('The open note was deleted'))
            if (next) cur.openNoteKey(next)
          }
          void cur.reload()
          break
        }
        case 'note.created':
          void cur.reload()
          break
        case 'note.folders':
          void cur.reloadFolders()
          break
        case 'vault.opened':
          // 노트 폴더가 바뀌면 이제 없는 노트의 탭만 닫는다(노트 폴더를 더하거나 빼도 남은 노트는 열린 채로)
          void cmd('note.list', {}).then((list) => {
            const ids = new Set(list.map((m) => m.id))
            const now = live.current
            if (now.docId && !ids.has(now.docId)) {
              session.current?.discard()
              session.current = null
              setDoc(null)
            }
            now.noteTabs.retain((x) => x.kind === 'file' || ids.has(x.id))
          }, showError)
          void cur.reload()
          void cmd('app.info', {}).then(setInfo, showError)
          break
        case 'error.reported':
          setToasts((t) => [...t.slice(-3), { key: ++toastKey.current, error: e.error }])
          break
      }
    })
    const offMenu = bridge.onMenu((a) => {
      if (a === 'note.new') void live.current.createNote()
      else if (a === 'palette.open') setPaletteOpen(true)
      else if (a === 'guide.quick') window.dispatchEvent(new Event('krillspace:quick-guide'))
      else if (a === 'guide.move') window.dispatchEvent(new Event('krillspace:move-guide'))
      else if (a === 'settings.open') (setSettingsSection('general'), setSettingsOpen(true))
      else if (a === 'event.quick') setQuickEventOpen(true)
      else if (a === 'agent.board') (live.current.goView('work'), setWorkFocus((n) => n + 1))
      else if (a === 'side.toggle') setSide((s) => ({ ...s, hidden: !s.hidden }))
      else if (a === 'tab.close' || a === 'tab.next' || a === 'tab.prev') live.current.tabAction(a)
      else if (a === 'view.work' || a === 'view.notes' || a === 'view.chat' || a === 'view.calendar' || a === 'view.plugins') live.current.goView(a.slice(5) as Mode)
      else if (a === 'focus.next' || a === 'focus.prev') moveFocus(a === 'focus.next' ? 1 : -1)
      else if (a === 'search.here') {
        // 지금 보는 탭의 검색 칸: 파일 탭이면 파일 찾기, 노트 탭이면 노트 찾기, 그 밖은 명령 팔레트
        const m = live.current.mode
        if (m === 'files' || m === 'notes') {
          setSide((s) => ({ ...s, hidden: false }))
          setTimeout(() => (m === 'files' ? filesPane.current?.focus() : searchInput.current?.focus()))
        } else setPaletteOpen(true)
      } else if (a === 'files.focus') {
        setSide((s) => ({ ...s, hidden: false }))
        setMode('files')
        // 파일 칸을 처음 여는 때는 아직 그려지지 않았다: 그려진 뒤(아래 효과)에 초점을 준다
        filesFocus.current = true
        setTimeout(() => filesPane.current?.focus())
      } else if (a === 'chat.focus') {
        setMode('chat')
      } else if (a === 'term.toggle') {
        setTermUsed(true)
        setTermOpen((o) => {
          if (o) setTimeout(() => editor.current?.focus())
          return !o
        })
      } else if (a === 'term.new' || a === 'term.openIn') {
        setTermUsed(true)
        setTermOpen(true)
        // 패널이 처음 뜰 때는 스스로 터미널 하나를 연다
        setTimeout(() => void terminal.current?.newSession(a === 'term.openIn'))
      } else if (a === 'term.next' || a === 'term.prev') {
        terminal.current?.step(a === 'term.next' ? 1 : -1)
      } else if (a === 'term.paneNext' || a === 'term.panePrev') {
        terminal.current?.pane(a === 'term.paneNext' ? 1 : -1)
      } else if (a === 'term.splitRow' || a === 'term.splitCol') {
        // 패널이 아직 없으면 터미널 하나를 여는 것으로 한다
        if (terminal.current) void terminal.current.split(a === 'term.splitRow' ? 'row' : 'col')
        setTermUsed(true)
        setTermOpen(true)
      } else if (a === 'term.dock') {
        dockRef.current()
      } else if (a === 'term.groupNew') {
        setTermUsed(true)
        setTermOpen(true)
        setTimeout(() => void terminal.current?.newGroup())
      } else if (a === 'term.groupNext' || a === 'term.groupPrev') {
        terminal.current?.group(a === 'term.groupNext' ? 1 : -1)
      }
    })
    bridge.onFlushRequest((done) => {
      const s = session.current
      if (s) s.flush().then(done, done)
      else done()
    })
    const onError = (ev: ErrorEvent | PromiseRejectionEvent) => {
      const err = 'reason' in ev ? ev.reason : ev.error
      const e = err instanceof Error ? err : new Error('non-error')
      bridge.reportError({ name: e.name, frames: (e.stack ?? '').split('\n').filter((l) => l.trim().startsWith('at ')).slice(0, 8) })
    }
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onError)
    // 창이 뒤로 가면 바로 저장한다
    const onBlur = () => void session.current?.flush()
    window.addEventListener('blur', onBlur)
    return () => {
      offEvent()
      offMenu()
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onError)
      window.removeEventListener('blur', onBlur)
    }
  }, [flash, showError])

  // ---- 채팅 알림 ----
  // 시스템 알림을 누르면 그 메시지를 연다. 창을 보고 있을 때 온 알림은 화면 아래에 잠깐 띄운다(보고 있는 채널의 것은 빼고)
  // 일정에 따라 회의 중인가. 회의 중에는 채팅 알림을 모아 둔다(메인이 시스템 알림을, 여기서는 앱 안의 알림을)
  const [meeting, setMeeting] = useState<MeetingStatus>({ busy: false, holding: false, held: 0 })
  useEffect(() => {
    void cmd('meeting.status', {}).then(setMeeting, () => undefined)
    return bridge.onEvent((e) => {
      if (e.name === 'meeting.changed') setMeeting(e.status)
    })
  }, [])
  const alertLive = useRef({ openLink, mode, channel: chat.channel?.id, channels: chat.channels, holding: meeting.holding })
  alertLive.current = { openLink, mode, channel: chat.channel?.id, channels: chat.channels, holding: meeting.holding }
  useEffect(
    () =>
      bridge.onEvent((e) => {
        const cur = alertLive.current
        if (e.name === 'link.open') cur.openLink(e.link)
        if (e.name === 'ui.show') {
          const { work, ...v } = e.show
          if (work && v.kind !== 'files') {
            // 작업 탭 대화에서 부름: 작업 탭 오른쪽 칸에 탭으로 쌓는다. 옮기는 것은 사용자가 그 탭에서 고른다
            setWorkShows((s) => ({ list: addWorkShow(s.list, { ...v, id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` }), seq: s.seq + 1 }))
            if (cur.mode !== 'work') flash(t('New preview in the Work tab'))
          }
          // 아티팩트는 터미널에서 일하던 자리를 옮기지 않고 오른쪽 칸에
          else if (v.kind === 'link' && ARTIFACT_LINK.test(v.link)) setShown({ kind: 'artifact', title: v.title, id: ARTIFACT_LINK.exec(v.link)![1] })
          // 앱 링크(노트·채널)는 그 화면을 열고, 파일과 마크다운은 오른쪽 칸에 띄운다
          else if (v.kind === 'link') cur.openLink(v.link)
          else setShown(v)
        }
        // 잠깐 뜨는 알림은 종(통합 알림)에도 남긴다. 누르면 그때의 화면에서 그 링크를 연다
        const keep = alertsRef.current.push
        const go = (link: string) => () => alertLive.current.openLink(link)
        if (e.name === 'calendar.reminder') {
          setReminders((all) => [...all.filter((x) => x.key !== e.reminder.key), e.reminder].slice(-5))
          keep({ key: `cal:${e.reminder.key}`, icon: 'calendar', text: e.reminder.title || t('(Untitled)'), sub: [reminderWhen(e.reminder.start, e.reminder.allDay, Date.now()), e.reminder.sourceName].filter(Boolean).join(' · '), open: go(e.reminder.link) })
        }
        // 보지 않는 터미널이 사용자를 기다리거나 끝남(시스템 알림은 메인이 창을 보고 있지 않을 때 띄운다)
        if (e.name === 'term.attention') {
          const text = `${e.title}: ${e.state === 'done' ? t('Task finished') : t('Needs your attention')}`
          if (document.hasFocus()) flash(text)
          keep({ key: `term:${e.id}`, icon: 'terminal', text, open: go(e.link) })
        }
        // 다른 사람이 워크스페이스·채널의 팀 AI 지침을 바꿨다(이후 에이전트 실행에 쓰인다)
        if (e.name === 'ai.changed' && e.what === 'shared' && e.remote) {
          const text = t('{name} changed the team AI instructions', { name: e.by ?? '?' })
          flash(text)
          keep({ key: `ai:${e.ws ?? ''}:${e.channel ?? ''}`, icon: 'agent', text })
        }
        // 지금 보고 있는 채널의 글은 알리지 않는다(창을 보고 있지 않으면 보고 있는 것이 아니다)
        if (e.name !== 'chat.alert' || (cur.mode === 'chat' && cur.channel === e.channel && document.hasFocus())) return
        const name = cur.channels.find((c) => c.id === e.channel)?.name
        const what =
          e.kind === 'mention'
            ? name ? t('You were mentioned in #{name}', { name }) : t('You were mentioned')
            : e.kind === 'thread'
              ? name ? t('New thread reply in #{name}', { name }) : t('New thread reply')
              : name ? t('New message in #{name}', { name }) : t('New message')
        // 회의 중에 모아 두는 알림도 종에는 조용히 쌓인다(띠로 띄우지는 않는다)
        keep({ key: `chat:${e.channel}:${e.kind}`, icon: 'chat', text: what, count: e.count, open: go(e.link) })
        if (cur.holding || !document.hasFocus()) return
        flash(what + (e.count > 1 ? t(' ({count})', { count: e.count }) : ''))
      }),
    [flash],
  )
  // 화면이 뜨기 전에 열려던 링크(연결 프로그램으로 연 파일 등)를 받아 연다. 이 뒤로는 link.open 이벤트로 온다
  useEffect(() => {
    void cmd('ui.takeOpened', {}).then(
      (r) => r.links.forEach((l) => alertLive.current.openLink(l)),
      () => undefined,
    )
  }, [])

  // 채널을 열어 보면 종에 쌓인 그 채널의 알림은 지운다
  const dropAlerts = alerts.drop
  const seenChannel = mode === 'chat' ? chat.channel?.id : undefined
  useEffect(() => {
    if (seenChannel) dropAlerts(`chat:${seenChannel}:`)
  }, [seenChannel, dropAlerts])

  // ---- 검색 ----
  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setFound(null)
      return
    }
    let stale = false
    const timer = setTimeout(() => {
      void run(cmd('note.search', { query: q, limit: 50 })).then((r) => !stale && r && setFound(r))
    }, 120)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [query, run, notes])

  const actions = useMemo<PaletteAction[]>(() => {
    // 팔레트 줄 옆에 지금 단축키를 보인다(설정에서 바꾼 것 그대로)
    const mac = bridge.platform === 'darwin'
    const hint = (id: string) => (shortcuts[id] ? keyLabel(shortcuts[id], mac) : undefined)
    const openSettings = (section: 'general' | 'keys' | 'ai') => (setSettingsSection(section), setSettingsOpen(true))
    return [
      { id: 'note.new', title: t('New note'), hint: hint('note.new'), run: () => void createNote() },
      { id: 'event.quick', title: t('Quick add event'), hint: hint('event.quick'), run: () => setQuickEventOpen(true) },
      { id: 'quick.open', title: t('Open quick capture'), hint: hint('quick.open'), run: () => void cmd('quick.show', {}) },
      { id: 'files.find', title: t('Find files'), hint: hint('files.find'), run: () => void cmd('find.show', {}) },
      { id: 'ai.ask', title: t('Ask the AI quickly'), hint: hint('ai.ask'), run: () => void cmd('ask.show', {}) },
      { id: 'agent.board', title: t('Write a request to the AI'), hint: hint('agent.board'), run: () => (setMode('work'), setWorkFocus((n) => n + 1)) },
      { id: 'keys.open', title: t('Keyboard shortcuts'), run: () => openSettings('keys') },
      { id: 'ai.settings', title: t('AI settings'), run: () => openSettings('ai') },
      // 업무마다의 프롬프트(업무 설정 창): 고르면 그 업무로 작업 탭에서 바로 돈다
      ...(aiConfig?.projects ?? []).flatMap((p) =>
        p.prompts.map((x) => ({
          id: `prompt.${x.id}`,
          title: `🤖 ${p.id === 'default' ? t('Prompt: {name}', { name: x.name }) : t('Prompt: {name} ({project})', { name: x.name, project: p.name })}`,
          run: () => askAgent(promptRequest(x, aiChannel ? { channel: aiChannel.name } : {}, { ...(p.id !== 'default' ? { project: p.id } : {}), ...(aiChannel ? { ws: aiChannel.ws, channel: aiChannel.channel } : {}) })),
        })),
      ),
      { id: 'diag.copy', title: t('Copy diagnostics'), run: () => void copyDiag() },
      { id: 'settings.open', title: t('Settings'), hint: hint('settings.open'), run: () => openSettings('general') },
      { id: 'identity.open', title: t('Recovery key'), run: () => setRecoveryOpen(true) },
      { id: 'chat.open', title: t('Chat'), hint: hint('chat.focus'), run: () => setMode('chat') },
      { id: 'term.toggle', title: termOpen ? t('Hide terminal') : t('Open terminal'), hint: hint('term.toggle'), run: () => (termOpen ? setTermOpen(false) : showTerminal()) },
      {
        id: 'term.openIn',
        title: t('New terminal in folder'),
        run: () => {
          showTerminal()
          setTimeout(() => void terminal.current?.newSession(true))
        },
      },
      { id: 'term.next', title: t('Next terminal'), hint: hint('term.next'), run: () => (showTerminal(), terminal.current?.step(1)) },
      { id: 'term.splitRow', title: t('Split terminal right'), hint: hint('term.splitRow'), run: () => (showTerminal(), void terminal.current?.split('row')) },
      { id: 'term.splitCol', title: t('Split terminal down'), hint: hint('term.splitCol'), run: () => (showTerminal(), void terminal.current?.split('col')) },
      {
        id: 'term.groupNew',
        title: t('New terminal group'),
        run: () => {
          showTerminal()
          setTimeout(() => void terminal.current?.newGroup())
        },
      },
      {
        id: 'term.groupPick',
        title: t('New terminal group in folder'),
        run: () => {
          showTerminal()
          setTimeout(() => void terminal.current?.newGroup(true))
        },
      },
      { id: 'term.groupNext', title: t('Next terminal group'), hint: hint('term.groupNext'), run: () => (showTerminal(), terminal.current?.group(1)) },
      { id: 'term.dock', title: termDock === 'right' ? t('Move terminal panel to bottom') : t('Move terminal panel to right'), run: () => dockRef.current() },
      {
        id: 'view.preview',
        title: preview ? t('Show source only') : t('Turn on preview'),
        run: () => setPreviewMode(!preview),
      },
      { id: 'backup.export', title: t('Back up everything to a file'), run: () => void exportBackup(false, flash).catch(showError) },
      { id: 'backup.restore', title: t('Restore from a backup file'), run: () => setRestoreOpen(true) },
      { id: 'guide.move', title: t('Moving to another PC'), run: () => (setSettingsOpen(false), setMoveGuideOpen(true)) },
      {
        id: 'app.guide',
        title: t('Open the user guide'),
        run: () =>
          void run(cmd('app.guide', {})).then((g) => {
            if (!g?.id) return
            setMode('notes')
            void live.current.reload().then(() => live.current.openNote(g.id!))
          }),
      },
      {
        id: 'app.pluginGuide',
        title: t('Open the plugin development guide'),
        run: () => live.current.openPluginGuide(),
      },
    ]
  }, [createNote, copyDiag, preview, termOpen, termDock, showTerminal, shortcuts, aiConfig, aiChannel])

  /** 노트의 코드 블록을 터미널에서 실행한다(Cmd/Ctrl+Enter). 사용자가 직접 누른 것만 실행한다 */
  const runCode = useCallback(
    (code: string) => {
      showTerminal()
      // 패널이 막 떴으면 그려진 뒤에 넘긴다
      setTimeout(() => void terminal.current?.run(code), 50)
    },
    [showTerminal],
  )

  const runCommand = useCallback(
    async (id: string) => {
      if (id === 'diag.bundle') {
        const r = await run(cmd('diag.bundle', {}))
        if (r) setBundle(r.file)
        return
      }
      await run(runPaletteCommand(id, newOpId()))
    },
    [run, flash],
  )

  const rows = found ?? notes.map((meta) => ({ meta, snippet: '' }))
  /** 폴더 트리: 디스크의 폴더와, 노트가 든 폴더(감시기가 아직 알리지 않은 것)의 위 폴더까지 */
  const pins = usePins()
  const [noteRoots, reloadRoots] = useNoteRoots(showError)
  const primaryRoot = noteRoots?.roots.find((r) => r.primary)
  // 노트 폴더를 더했으면 기본 노트 폴더도 더한 폴더와 같은 높이의 맨 위 폴더로 보인다(하나뿐이면 단을 두지 않는다)
  const wrapRoot = !!primaryRoot && !!noteRoots?.roots.some((r) => !r.primary)
  const treeFolders = useMemo((): TreeFolder[] => {
    const all = new Set(folders)
    for (const n of notes) for (let f = n.folder; f; f = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '') all.add(f)
    // 더한 노트 폴더는 맨 위의 '.<key>' 폴더로 온다. 이름은 그 폴더의 이름으로 보인다
    const roots = new Map((noteRoots?.roots ?? []).filter((r) => r.seg).map((r) => [r.seg, r]))
    const list: TreeFolder[] = [...all].map((path) => {
      const i = path.lastIndexOf('/')
      const root = i < 0 ? roots.get(path) : undefined
      const parent = i < 0 ? (wrapRoot && !root ? PRIMARY_ROOT : undefined) : path.slice(0, i)
      return { id: path, name: root ? root.name : i < 0 ? path : path.slice(i + 1), parent, ...(root ? { root: { path: root.path } } : {}) }
    })
    if (wrapRoot && primaryRoot) list.push({ id: PRIMARY_ROOT, name: primaryRoot.name, root: { path: primaryRoot.path, primary: true } })
    return list
  }, [folders, notes, noteRoots, wrapRoot, primaryRoot])
  /** 트리의 폴더 ID를 노트 폴더 경로로: 기본 노트 폴더 자리는 맨 위('') */
  const realFolder = (f?: string) => (f === PRIMARY_ROOT ? undefined : f)
  // 앱형 플러그인의 탭은 왼쪽 목록이 없다: 칸을 접어 화면 전체를 준다(사용자가 고른 접힘은 건드리지 않음)
  const sideOff = side.hidden || mode === 'app'
  // 왼쪽 줄의 탭을 누름: 다른 탭이면 그 화면으로 가며 사이드바를 펴고, 보고 있는 탭이면 사이드바를 접거나 편다.
  // 두 번 누르기의 둘째 누름은 넘긴다(막 편 사이드바가 바로 접히지 않게). 앱형 플러그인 화면에는 사이드바가 없다
  const pickTab = (e: { detail: number }, next: Mode, app?: string) => {
    const same = mode === next && (next !== 'app' || appId === app)
    if (app) setAppId(app)
    if (!same) setMode(next)
    if (next === 'app' || (same && e.detail > 1)) return
    setSide((s) => (same ? { ...s, hidden: !s.hidden } : s.hidden ? { ...s, hidden: false } : s))
  }
  /** 탭의 이름표: 보고 있는 탭에는 다시 누르면 일어나는 일을 덧붙인다 */
  const tabTip = (name: string, on: boolean) => (on ? `${name} · ${side.hidden ? t('Show sidebar') : t('Hide sidebar')}` : name)

  // 왼쪽 아이콘 줄의 대표 탭(차례를 바꿀 수 있다)
  // 영어의 아이콘 이름은 다른 메뉴처럼 한 낱말로(Work). t('Work')는 한국어로 "업무"라 쓰지 않는다
  const workName = t('Work tab').replace(/ tab$/, '')
  const railLabel = (name: string) => (rail.labels ? <span className="rail-label">{name}</span> : null)
  const railTabs: (RailItem & { node: ReactNode })[] = [
    {
      id: 'work',
      name: workName,
      icon: 'agent',
      node: (
        <button key="work" role="tab" data-testid="tab-work" data-tip={tabTip(agentWaiting ? `${t('Work tab')} · ${t('An agent is waiting for you')}` : t('Work tab'), mode === 'work')} aria-label={t('Work tab')} aria-selected={mode === 'work'} className={`rail-agent${mode === 'work' ? ' on' : ''}${agentWaiting ? ' waiting' : ''}`} onClick={(e) => pickTab(e, 'work')}>
          <Icon name="agent" />
          {agentWaiting && <span className="dot" />}
          {railLabel(workName)}
        </button>
      ),
    },
    {
      id: 'chat',
      name: t('Chat'),
      icon: 'chat',
      node: (
        <button key="chat" role="tab" data-testid="tab-chat" data-tip={tabTip(t('Chat'), mode === 'chat')} aria-label={t('Chat')} aria-selected={mode === 'chat'} className={mode === 'chat' ? 'on' : ''} onClick={(e) => pickTab(e, 'chat')}>
          <Icon name="chat" />
          {chat.unread > 0 && mode !== 'chat' && (
            <span className={`badge${chat.mentions > 0 ? ' mention' : ''}`} data-testid="chat-badge">
              {chat.mentions > 0 ? `@${chat.mentions}` : chat.unread}
            </span>
          )}
          {railLabel(t('Chat'))}
        </button>
      ),
    },
    {
      id: 'notes',
      name: t('Notes'),
      icon: 'notes',
      node: (
        <button key="notes" role="tab" data-testid="tab-notes" data-tip={tabTip(t('Notes'), mode === 'notes')} aria-label={t('Notes')} aria-selected={mode === 'notes'} className={mode === 'notes' ? 'on' : ''} onClick={(e) => pickTab(e, 'notes')}>
          <Icon name="notes" />
          {railLabel(t('Notes'))}
        </button>
      ),
    },
    {
      id: 'calendar',
      name: t('Calendar'),
      icon: 'calendar',
      node: (
        <button key="calendar" role="tab" data-testid="tab-calendar" data-tip={tabTip(t('Calendar'), mode === 'calendar')} aria-label={t('Calendar')} aria-selected={mode === 'calendar'} className={mode === 'calendar' ? 'on' : ''} onClick={(e) => pickTab(e, 'calendar')}>
          <Icon name="calendar" />
          {railLabel(t('Calendar'))}
        </button>
      ),
    },
    ...(panels.length > 0
      ? [
          {
            id: 'plugins',
            name: t('Plugins'),
            icon: 'plugins',
            node: (
              <button key="plugins" role="tab" data-testid="tab-plugins" data-tip={tabTip(t('Plugins'), mode === 'plugins')} aria-label={t('Plugins')} aria-selected={mode === 'plugins'} className={mode === 'plugins' ? 'on' : ''} onClick={(e) => pickTab(e, 'plugins')}>
                <Icon name="plugins" />
                {railLabel(t('Plugins'))}
              </button>
            ),
          },
        ]
      : []),
    // 앱형 플러그인: 플러그인마다 탭 하나. 이름과 아이콘 이름은 플러그인이 쓴 글이라 글자로만 그린다
    ...apps.map((p) => {
      const a = p.places.app!
      const on = mode === 'app' && appId === p.id
      const icon = (PLUGIN_ICONS as readonly string[]).includes(a.icon ?? '') ? a.icon : undefined
      const letter = [...a.title.trim()][0]?.toUpperCase() ?? '?'
      return {
        id: `app:${p.id}`,
        name: t(a.title),
        icon,
        letter,
        node: (
          <button key={p.id} role="tab" data-testid={`tab-app-${p.id}`} data-tip={t(a.title)} aria-label={t(a.title)} aria-selected={on} className={`rail-app${on ? ' on' : ''}`} onClick={(e) => pickTab(e, 'app', p.id)}>
            {icon ? <Icon name={icon} /> : <span className="rail-letter" aria-hidden="true">{letter}</span>}
            {railLabel(t(a.title))}
          </button>
        ),
      }
    }),
    // 파일 보기: 메뉴 편집에서 숨겨도 파일을 열어 두었거나 파일 화면에 있으면 맨 아래에 "열린 파일"로 보인다
    {
      id: 'files',
      name: t('Files'),
      icon: 'files',
      node: (
        <button key="files" role="tab" data-testid="tab-files" data-tip={tabTip(t('Files'), mode === 'files')} aria-label={t('Files')} aria-selected={mode === 'files'} className={`rail-files${mode === 'files' ? ' on' : ''}`} onClick={(e) => pickTab(e, 'files')}>
          <Icon name="files" />
          {railLabel(t('Files'))}
        </button>
      ),
    },
  ]
  const shownRail = visibleRail(railTabs, rail)
  const filesShown = shownRail.some((x) => x.id === 'files')

  return (
    <div className={`app${sideOff ? ' side-hidden' : ''}`} style={{ gridTemplateColumns: `${railW}px ${sideOff ? 0 : sideW}px minmax(0, 1fr)` }}>
      <nav className={`rail${rail.labels ? ' labels' : ''}`} aria-label={t('Choose view')} data-testid="rail" onContextMenu={(e) => (e.preventDefault(), setRailMenu({ x: e.clientX, y: e.clientY }))}>
        <div
          className="rail-tabs"
          role="tablist"
          aria-orientation="vertical"
          onKeyDown={(e) => {
            // 위아래 화살표로 대표 탭 사이를 옮긴다. →는 사이드 목록으로
            const tabs = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]')]
            const at = tabs.indexOf(document.activeElement as HTMLButtonElement)
            if (at < 0) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const next = tabs[(at + (e.key === 'ArrowDown' ? 1 : tabs.length - 1)) % tabs.length]
              next.click()
              next.focus()
            } else if (e.key === 'ArrowRight') {
              e.preventDefault()
              moveFocus(1)
            }
          }}
        >
          {/* 대표 탭: 기본 차례는 작업 · 채팅 · 노트 · 일정 · 플러그인 · 앱형 플러그인. 오른쪽 클릭 → 메뉴 편집으로 차례를 바꾼다(⌘/Ctrl+1~5는 차례와 상관없이 그 화면).
              파일 보기를 메뉴 편집에서 숨기면 파일을 열었을 때(찾기 창 ⌘/Ctrl+Shift+F, 링크, ⌘/Ctrl+P)만 맨 아래에 보이고, 열린 파일이 없으면 다른 곳으로 가면 사라진다 */}
          {shownRail.map((x) => x.node)}
          {!filesShown && (mode === 'files' || fileTabs.tabs.length > 0) && (
            <button role="tab" data-testid="tab-files" data-tip={tabTip(t('Open files'), mode === 'files')} aria-label={t('Open files')} aria-selected={mode === 'files'} className={`rail-files${mode === 'files' ? ' on' : ''}`} onClick={(e) => pickTab(e, 'files')}>
              <Icon name="files" />
              {railLabel(t('Open files'))}
            </button>
          )}
        </div>
        <div className="rail-bottom">
        {(meeting.busy || meeting.held > 0) && (
          <MeetingButton meeting={meeting} onChange={setMeeting} onError={showError} onCalendar={() => setMode('calendar')} />
        )}
        <AlertsButton alerts={alerts} />
        <button className="rail-gear" data-testid="app-settings" data-tip={t('Settings')} aria-label={t('Settings')} onClick={() => (setSettingsSection('general'), setSettingsOpen(true))}>
          <Icon name="settings" />
        </button>
        </div>
      </nav>
      {shown && (
        <ShowPanel
          item={shown}
          onOpenLink={openLink}
          onSaveNote={(title, text) => void importFile(title, text)}
          onError={showError}
          flash={flash}
          onPick={(x) => x.kind === 'file' && setShown({ kind: 'file', title: x.title, link: x.link })}
          onClose={() => setShown(null)}
        />
      )}
      <aside className="sidebar" hidden={sideOff} data-testid="sidebar" onKeyDown={(e) => listKeys(e, () => [...e.currentTarget.querySelectorAll<HTMLElement>('input.search')].find((el) => el.offsetParent)?.focus())}>
        {(filesSeen || mode === 'files') && (
          <div className="files-keep" hidden={mode !== 'files'}>
            <FilesPane activeId={fileTabs.current?.id} onOpenFile={(id) => openFile(id, true)} onError={showError} onOpenLink={openLink} onScopeSettings={() => (setSettingsSection('files'), setSettingsOpen(true))} />
          </div>
        )}
        {mode === 'work' ? (
          <WorkSide plugins={plugins} onOpenLink={openLink} onError={showError} onGo={(p) => (p === 'settings' ? (setSettingsSection('ai'), setSettingsOpen(true)) : p === 'files' ? void cmd('find.show', {}) : setMode(p))} />
        ) : mode === 'chat' ? (
          <ChatSidebar
            chat={chat}
            identityReady={info?.identity.state === 'ready'}
            onRecovery={() => setRecoveryOpen(true)}
            onCreate={() => setWsDialog({ kind: 'create' })}
            onJoin={() => setWsDialog({ kind: 'join' })}
            onSettings={(ws) => setWsDialog({ kind: 'settings', ws })}
            onError={showError}
          />
        ) : mode === 'calendar' ? (
          <CalendarSidebar cal={calendar} onMeetingNote={(e) => void calendarNote(e)} onError={showError} onOpenLink={openLink} />
        ) : mode === 'plugins' ? (
          <ul className="notes plugin-tabs" data-testid="plugin-tabs">
            {panels.map((p) => (
              <li key={p.id} data-nav tabIndex={-1} className={p.id === panel?.id ? 'selected' : ''} onClick={() => setPanelId(p.id)}>
                <div className="note-title">{p.places.settings!.title}</div>
                <div className="note-sub">{p.name}</div>
              </li>
            ))}
          </ul>
        ) : mode === 'files' || mode === 'app' ? null : (
          <>
            <div className="sidebar-head">
              <input
                ref={searchInput}
                className="search"
                placeholder={t('Search notes')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setQuery('')
                  else if (e.key === 'ArrowDown' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    focusList(e.currentTarget.closest('.sidebar'))
                  } else if (e.key === 'Enter' && found && rows[0] && !e.nativeEvent.isComposing) void openNote(rows[0].meta.id)
                }}
              />
              <IconButton icon="layers" label={t('Notes folders')} data-testid="note-roots-open" onClick={() => setRootsOpen(true)} />
              <IconButton icon="folderPlus" label={t('New folder')} data-testid="note-folder-add" onClick={() => setNewFolder(true)} />
              <IconButton icon="noteAdd" label={t('New note')} data-testid="note-add" onClick={() => void createNote()} />
            </div>
            {found ? (
              <ul className="notes">
                {rows.map(({ meta, snippet }) => (
                  <li key={meta.id} data-nav tabIndex={-1} className={meta.id === docId ? 'selected' : ''} onClick={() => void openNote(meta.id, { temp: true })} onDoubleClick={() => void openNote(meta.id)}>
                    <div className="note-title">{meta.title}</div>
                    <div className="note-sub">{snippet || [meta.folder, formatTime(meta.mtime)].filter(Boolean).join(' · ')}</div>
                  </li>
                ))}
                {rows.length === 0 && <li className="empty">{t('No notes found')}</li>}
              </ul>
            ) : (
              <ul className="notes tree" data-testid="note-tree">
                {/* 고정한 노트(로컬 노트와 공유 노트) */}
                <PinnedRows
                  links={pins.links.filter((l) => l.startsWith('krillspace://note/') || l.startsWith('krillspace://wsnote/'))}
                  titleOf={(l) => notes.find((m) => noteLink(m.id) === l)?.title}
                  skip={(l) => l.startsWith('krillspace://note/') && !notes.some((m) => noteLink(m.id) === l)}
                  selected={(l) => !!docId && l === noteLink(docId)}
                  onOpen={(l) => (l.startsWith('krillspace://note/') ? void openNote(l.slice('krillspace://note/'.length)) : openLink(l))}
                  onUnpin={(l) => void run(pins.set(l, false))}
                  testid="note-pinned"
                />
                <FolderTree
                  folders={treeFolders}
                  items={notes.map((m) => ({ id: m.id, title: m.title, folder: m.folder || (wrapRoot ? PRIMARY_ROOT : undefined), sub: formatTime(m.mtime), selected: m.id === docId, pinned: pins.has(noteLink(m.id)) }))}
                  onPin={(id, on) => void run(pins.set(noteLink(id), on))}
                  dragLinkOf={(id) => ({ link: noteLink(id), title: notes.find((m) => m.id === id)?.title ?? '' })}
                  openKey="krillspace.noteFolders"
                  maxDepth={wrapRoot ? 9 : 8}
                  canWrite
                  testid="note-tree"
                  reveal={doc?.meta.folder || (wrapRoot ? PRIMARY_ROOT : undefined)}
                  rootNew={newFolder}
                  rootParent={wrapRoot ? PRIMARY_ROOT : undefined}
                  onRootNewDone={() => setNewFolder(false)}
                  onOpenItem={(id) => void openNote(id, { temp: true })}
                  onKeepItem={(id) => void openNote(id)}
                  onNewItem={(folder) => void createNote(realFolder(folder))}
                  onNewFolder={(name, parent) => void run(cmd('note.folderCreate', realFolder(parent) ? { name, parent: realFolder(parent) } : { name })).then(() => reloadFolders())}
                  onRenameFolder={(path, name) => void run(cmd('note.folderRename', { path, name })).then(() => reload())}
                  onDeleteFolder={(f) => {
                    if (window.confirm(t('Delete the folder "{name}"?', { name: f.name }))) void run(cmd('note.folderDelete', { path: f.id })).then(() => reloadFolders())
                  }}
                  onMoveItem={(id, folder) => void run(cmd('note.move', { id, folder: realFolder(folder) ?? '' })).then(() => reload())}
                  onRemoveRoot={(f) => {
                    const key = f.id.slice(1)
                    if (window.confirm(t('Remove "{name}" from the notes folders? The folder and its notes stay where they are.', { name: f.name }))) void run(cmd('note.rootRemove', { key })).then(() => reloadRoots())
                  }}
                  onRevealRoot={(f) => void run(cmd('vault.reveal', f.id === PRIMARY_ROOT ? {} : { key: f.id.slice(1) }))}
                  empty={<li className="empty">{t('No notes yet. Press + to create one.')}</li>}
                />
              </ul>
            )}
          </>
        )}
        {(mode === 'notes' || (mode === 'files' && info && info.identity.state !== 'ready')) && (
        <div className="sidebar-foot" title={mode === 'notes' ? info?.vault : undefined}>
          {mode === 'notes' && (
            <button className="link" onClick={() => void run(cmd('vault.reveal', {}))}>
              {t('Open notes folder')}
            </button>
          )}
          {info && info.identity.state !== 'ready' && (
            <button className="link warn" onClick={() => setRecoveryOpen(true)}>
              {info.identity.state === 'rebind' ? t('Enter recovery key') : t('Create recovery key')}
            </button>
          )}
          {mode === 'notes' && <span className="faint">{t('{count} notes', { count: notes.length })}</span>}
        </div>
        )}
      </aside>

      {!sideOff && (
        <div
          className="side-grip"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('Resize sidebar')}
          data-testid="side-grip"
          style={{ left: railW + sideW - 3 }}
          onPointerDown={dragSide}
          onDoubleClick={() => setSide((s) => (mode === 'files' ? { ...s, fw: FILES_SIDE_DEFAULT, hidden: false } : { ...s, w: SIDE_DEFAULT, hidden: false }))}
        />
      )}
      <main className={`main${termUsed && termOpen && termDock === 'right' ? ' term-right' : ''}`}>
        {mode === 'work' && (
          <div className="main-top">
            <WorkMain
              shows={workShows}
              onCloseShow={(id) => setWorkShows((s) => ({ ...s, list: s.list.filter((x) => x.id !== id) }))}
              onOpenShow={openShow}
              onSaveNote={(title, text) => void importFile(title, text)}
              flash={flash}
              keys={shortcuts}
              focusSignal={workFocus}
              context={workChannel}
              plugins={plugins}
              onOpenLink={workLink}
              onError={showError}
              onCalendar={() => setMode('calendar')}
              onTerminal={typeInTerminal}
              onContinue={(r) => {
                // 뒤에서 돌린 대화를 그 차례를 돌린 AI로 터미널에서 이어 한다(claude --resume, codex resume)
                setTermUsed(true)
                setTermOpen(true)
                void (async () => {
                  try {
                    const { agent } = await cmd('settings.get', {})
                    for (let i = 0; i < 100 && !terminal.current; i++) await new Promise((res) => setTimeout(res, 30))
                    await terminal.current?.ask({ command: commandFor(agent.command, r.agent), resume: r.session, title: r.title })
                  } catch (e) {
                    showError(e)
                  }
                })()
              }}
            />
          </div>
        )}
        {mode === 'chat' && (
          <div className="main-top">
            <ChatMain chat={chat} plugins={plugins} onOpenLink={openLink} onSettings={(ws) => setWsDialog({ kind: 'settings', ws })} onThreadToNote={(t, c) => void threadToNote(t, c)} flash={flash} onError={showError} preview={preview} onMakeEvent={(m) => {
              // 메시지의 첫 줄을 제목으로, 글과 메시지 링크를 메모로
              const first = m.text.split('\n').find((l) => l.trim())?.trim() ?? ''
              setMode('calendar')
              calendar.compose(true, { title: first.slice(0, 120), memo: `${m.text.trim()}\n\n${m.link}`.trim() })
            }} onMakeTask={(m) => void messageToTask(m)} onSaveToNote={(m, n) => void messageToNote(m, n)} />
          </div>
        )}
        {mode === 'calendar' && (
          <div className="main-top">
            <CalendarMain cal={calendar} />
          </div>
        )}
        {/* 한 번 연 플러그인 화면은 살려 두어 다시 고를 때 바로 보인다(꺼진 플러그인은 빠진다) */}
        {openedPanels.length > 0 && (
          <div className="main-top" hidden={mode !== 'plugins'}>
            {openedPanels.map((p) => (
              <PluginPanel key={p.id} plugin={p} place="settings" hidden={p.id !== panel?.id} onOpenLink={openLink} />
            ))}
          </div>
        )}
        {apps.some((p) => openedApps.includes(p.id)) && (
          <div className="main-top" hidden={mode !== 'app'}>
            {apps
              .filter((p) => openedApps.includes(p.id))
              .map((p) =>
                p.id === 'db' && p.signature === 'builtin' ? (
                  <div key={p.id} className="db-app" hidden={p.id !== appId}>
                    <PluginPanel plugin={p} place="app" hidden={p.id !== appId} onOpenLink={openLink} onDbSource={setDbSource} dbSend={dbSend} dbTab={p.id === 'db' ? dbTab : undefined} />
                    {dbChatOn ? (
                      <DbChat source={dbSource} onInsert={(sql) => dbSend.current?.(sql)} onClose={() => toggleDbChat(false)} onOpenLink={openLink} onError={showError} />
                    ) : (
                      <div className="db-chat-rail">
                        <IconButton icon="agent" label={t('Show the AI pane')} data-testid="db-chat-open" onClick={() => toggleDbChat(true)} />
                      </div>
                    )}
                  </div>
                ) : (
                  <PluginPanel key={p.id} plugin={p} place="app" hidden={p.id !== appId} onOpenLink={openLink} />
                ),
              )}
          </div>
        )}
        <div className={`main-top doc-area${noteFull.cls}`} hidden={mode !== 'notes'} data-testid="notes-area">
        {noteTabs.tabs.length > 0 && (
          <DocTabBar
            testid="note-tabs"
            tabs={noteTabs.tabs}
            active={noteTabs.active}
            titleOf={(x) => (x.kind === 'file' ? x.title : notes.find((m) => m.id === x.id)?.title) ?? x.title ?? '…'}
            dirty={docId && saveState !== 'saved' ? tabKey({ kind: 'note', id: docId }) : undefined}
            onActivate={(key) => openNoteKey(key)}
            onClose={(key) => void closeNoteTab(key)}
            onCloseOthers={(key) => {
              noteTabs.closeOthers(key)
              openNoteKey(key)
            }}
            onKeep={noteTabs.keep}
            onPin={noteTabs.pin}
            onMove={noteTabs.move}
            onNew={() => void createNote()}
            newLabel={t('New note')}
          />
        )}
        {noteFile && (
          <FileView
            key={noteFile.id}
            id={noteFile.id}
            inNotes
            onOpenLink={openLink}
            full={{ full: noteFull.full, onToggle: noteFull.toggle }}
            onLoaded={(f) => noteTabs.setTitle(f.id, f.name)}
            onError={(e) => {
              if (errorCode(e) === 'SEARCH-0004') void closeNoteTab(tabKey(noteFile))
              showError(e)
            }}
            flash={flash}
          />
        )}
        <div className="note-doc" hidden={!!noteFile}>
        {doc ? (
          <>
            {conflict && (
              <div className="conflict" role="alert">
                <div>
                  <strong>{t('Another program changed the same place.')}</strong> {t('Choose which version to keep.')} <code>{conflict.code}</code>
                </div>
                <div className="conflict-actions">
                  <button className="strong" onClick={() => setHunksOpen(true)}>
                    {t('Review conflicts')}
                  </button>
                  <button onClick={() => void session.current?.keepMine()}>{t('Keep my edits')}</button>
                  <button onClick={() => session.current?.takeTheirs()}>{t('Use file version')}</button>
                  {conflict.code === 'NOTE-0005' && <button onClick={() => void session.current?.keepBoth()}>{t('Keep both')}</button>}
                </div>
              </div>
            )}
            <div className="note-head">
              <input
                className="title"
                value={title}
                aria-label={t('Note title')}
                onChange={(e) => setTitle(e.target.value)}
                onBlur={() => void renameNote()}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    editor.current?.focus()
                  }
                }}
              />
              <span className={`state state-${saveState}`}>{STATE_LABEL[saveState]}</span>
              <PreviewToggle />
              <FullButton full={noteFull.full} onToggle={noteFull.toggle} testid="note-full" />
              <IconButton icon="search" label={t('Find in this note')} data-testid="note-find" onClick={() => editor.current?.toggleFind()} />
              <IconButton icon="pin" className={pins.has(noteLink(doc.meta.id)) ? 'on' : ''} label={pins.has(noteLink(doc.meta.id)) ? t('Unpin') : t('Pin to top')} onClick={() => void run(pins.set(noteLink(doc.meta.id), !pins.has(noteLink(doc.meta.id))))} />
              <NoteAgent note={{ kind: 'local', id: doc.meta.id, title: doc.meta.title, link: noteLink(doc.meta.id) }} lines={() => editor.current?.selectedLines()} />
              {/* 입력 칸 확장 플러그인: 채운 글은 커서 자리에 들어간다 */}
              {!preview && <ComposerPluginButton plugins={plugins} where="note" context={{ note: doc.meta.id }} testid="note" onDraft={(body) => editor.current?.insertText(body)} onOpenLink={openLink} />}
              <IconButton icon="link" label={t('Copy link')} onClick={() => void navigator.clipboard.writeText(`[${doc.meta.title}](${noteLink(doc.meta.id)})`).then(() => flash(t('Copied link')))} />
              <IconButton icon="files" label={t('Show in the Files tab')} data-testid="note-in-files" onClick={() => (noteFull.exit(), showInFiles({ note: doc.meta.id }))} />
              <IconButton icon="folderOpen" label={bridge.platform === 'darwin' ? t('Show in Finder') : t('Show in File Explorer')} data-testid="note-reveal" onClick={() => void run(cmd('note.reveal', { id: doc.meta.id }))} />
              <IconButton
                icon="download"
                label={t('Export as PDF')}
                data-testid="note-pdf"
                onClick={() => void run(cmd('note.exportPdf', { id: doc.meta.id })).then((r) => r?.saved && flash(t('Saved as PDF')))}
              />
              <IconButton icon="trash" className="danger" label={t('Delete note')} onClick={() => void deleteNote()} />
            </div>
            <Editor key={doc.meta.id} ref={editor} initialText={doc.content} initialView={viewStates.current.get(doc.meta.id)} preview={preview} onLocalEdit={() => session.current?.onLocalEdit()} onOpenLink={openLink} onRunCode={runCode} resolveImage={(src) => cmd('file.embed', { note: doc.meta.id, src })} />
            {backlinks.length > 0 && (
              <div className="backlinks">
                <span className="faint">{t('Linked from')}</span>
                {backlinks.map((b) => (
                  <button key={b.link} className="chip" onClick={() => openLink(b.link)}>
                    {b.title}
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="blank">
            <span className="blank-icon"><Icon name="notes" /></span>
            <p>{t('Pick a note on the left or create a new one.')}</p>
            <p className="faint">{t('Press {key} to search and run commands.', { key: bridge.platform === 'darwin' ? '⌘K' : 'Ctrl+K' })}</p>
          </div>
        )}
        </div>
        </div>
        <div className="main-top doc-area files-area" hidden={mode !== 'files'}>
        {(filesSeen || mode === 'files') && (
          <FileExplorer
            ref={filesPane}
            activeId={fileTabs.current?.id}
            onPreview={(id, keep) => openFile(id, keep)}
            onError={showError}
            onScopeSettings={() => (setSettingsSection('files'), setSettingsOpen(true))}
            previewShown={filesPreview}
            onTogglePreview={() => showFilesPreview(!filesPreview)}
          />
        )}
        {filesPreview && fileTabs.tabs.length > 0 && (
          <FilesSplitter
            onWidth={(w, done) => {
              setFilesPreviewW(w)
              if (done) localStorage.setItem('krillspace.files.previewWidth', String(w))
            }}
          />
        )}
        <div className={`files-preview${fileFull.cls}`} data-testid="files-preview-pane" hidden={!filesPreview || fileTabs.tabs.length === 0} style={filesPreviewW && !fileFull.full ? { flexBasis: filesPreviewW } : undefined}>
        {fileTabs.tabs.length > 0 && (
          <DocTabBar
            testid="file-tabs"
            tabs={fileTabs.tabs}
            active={fileTabs.active}
            titleOf={(x) => x.title ?? '…'}
            onActivate={(key) => fileTabs.open(idOfKey(key), { temp: fileTabs.tabs.find((x) => tabKey(x) === key)?.temp })}
            onClose={(key) => fileTabs.close(key)}
            onCloseOthers={fileTabs.closeOthers}
            onKeep={fileTabs.keep}
            onPin={fileTabs.pin}
            onMove={fileTabs.move}
          />
        )}
        {fileTabs.current ? (
          <FileView
            key={fileTabs.current.id}
            id={fileTabs.current.id}
            onOpenLink={openLink}
            onInsert={doc ? (markdown) => insertToNote(markdown) : undefined}
            insertTitle={doc?.meta.title}
            onImport={(name, text) => void importFile(name, text)}
            full={{ full: fileFull.full, onToggle: fileFull.toggle }}
            // 노트 폴더의 노트 파일은 여기서 미리 보고, 고치려면 "노트 탭에서 보기"로 노트 탭에 연다
            onLoaded={(f) => fileTabs.setTitle(f.id, f.name)}
            onError={(e) => {
              // 더는 찾을 수 없는 파일(예전에 남긴 임시 ID 등): 탭을 닫고 조용히 알린다
              if (errorCode(e) === 'SEARCH-0004' && fileTabs.current) {
                fileTabs.close(tabKey({ kind: 'file', id: fileTabs.current.id }))
                flash(t("A file tab was closed because the file can't be found anymore. Search for it again."))
                return
              }
              showError(e)
            }}
            flash={flash}
          />
        ) : (
          <div className="blank" data-testid="files-blank">
            <span className="blank-icon"><Icon name="files" /></span>
            <p>{t('Click a file to preview it here.')}</p>
            <p className="faint">{t('Each file opens in its own tab. Press Space in the list to take a quick look.')}</p>
          </div>
        )}
        </div>
        </div>
        {termUsed && (
          <TerminalPanel
            ref={terminal}
            visible={termOpen}
            onError={showError}
            onNotice={flash}
            onClose={() => setTermOpen(false)}
            onOpenLink={openLink}
            onInsert={doc ? (md) => insertToNote(md) : undefined}
            fontSize={termFont}
            dock={termDock}
            size={termSize}
            onDock={dock}
            onSize={(size, done) => {
              setTermSize(size)
              if (done) void run(cmd('settings.set', { termSize: size }))
            }}
          />
        )}
      </main>
      <ApprovalDialog onError={showError} />

      {quickGuide.open && (
        <QuickGuide
          onClose={quickGuide.close}
          onShortcuts={() => {
            quickGuide.close()
            setSettingsSection('keys')
            setSettingsOpen(true)
          }}
        />
      )}
      {paletteOpen && (
        <Palette actions={actions} where={aiChannel ? { ws: aiChannel.ws, channel: aiChannel.channel } : undefined} commands={commands} onRunCommand={(id) => void runCommand(id)} onOpenLink={openLink} onClose={() => setPaletteOpen(false)} />
      )}

      {hunksOpen && conflict && session.current && (
        <ConflictDialog
          regions={session.current.conflictRegions()}
          onApply={(choices) => {
            setHunksOpen(false)
            void session.current?.resolveChoices(choices)
          }}
          onClose={() => setHunksOpen(false)}
        />
      )}

      {wsDialog && (
        <WorkspaceDialog
          mode={wsDialog}
          onError={showError}
          flash={flash}
          onClose={() => setWsDialog(null)}
          onDone={(ws) => {
            void chat.reloadWorkspaces(wsDialog.kind === 'settings' ? undefined : ws?.id)
            // 만든 뒤에는 초대 코드를 바로 보여 준다
            if (wsDialog.kind === 'create' && ws) setWsDialog({ kind: 'settings', ws })
            else if (wsDialog.kind === 'join') setWsDialog(null)
          }}
        />
      )}

      {quickEventOpen && (
        <QuickEventDialog
          onClose={() => setQuickEventOpen(false)}
          onAdded={(ev, q) => {
            setQuickEventOpen(false)
            setAdded({ key: Date.now(), title: ev.title, when: whenText(q), link: eventLink(ev.source, ev.id, ev.start, ev.allDay) })
            calendarRef.current.reload()
          }}
          onMore={(q) => {
            setQuickEventOpen(false)
            setMode('calendar')
            calendarRef.current.compose(true, { title: q.title, memo: '', when: eventWhen(q) })
          }}
        />
      )}

      {settingsOpen && (
        <SettingsDialog
          info={info}
          onLanguage={() => {
            // 쓰던 노트를 저장한 뒤 화면을 다시 읽어 새 언어로 그린다
            void closeCurrent().finally(() => location.reload())
          }}
          preview={preview}
          onPreview={setPreviewMode}
          section={settingsSection}
          connectorDraft={connectorDraft}
          onConnectorDraftTaken={connectorDraftTaken}
          onChanged={(s) => {
            setShortcuts(s.shortcuts)
            setTermFont(s.term.fontSize)
            setTermDock(s.term.dock)
            setTermSize(s.term.size)
            // 노트 폴더를 바꿨으면 아래쪽에 보이는 경로도 따라간다
            setInfo((i) => (i && i.vault !== s.vault.path ? { ...i, vault: s.vault.path } : i))
          }}
          onRecovery={() => {
            setSettingsOpen(false)
            setRecoveryOpen(true)
          }}
          onNotice={flash}
          onWorkspace={(m) => {
            setSettingsOpen(false)
            setMode('chat')
            setWsDialog(m)
          }}
          onTerminal={(req) => {
            setSettingsOpen(false)
            typeInTerminal(req)
          }}
          onCopyDiag={() => void copyDiag()}
          onPluginGuide={() => live.current.openPluginGuide()}
          onBundle={setBundle}
          onError={showError}
          flash={flash}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {rootsOpen && <NoteRootsDialog view={noteRoots} onChanged={reloadRoots} onClose={() => setRootsOpen(false)} onError={showError} />}
      {pluginData && <PluginDataView link={pluginData} onError={showError} onClose={() => setPluginData(null)} />}
      {recoveryOpen && info && (
        <RecoveryDialog
          status={info.identity}
          renew={recoveryRenew}
          onChanged={(identity) => setInfo((i) => (i ? { ...i, identity, recoveryPrompt: false } : i))}
          onError={showError}
          onClose={() => {
            setRecoveryOpen(false)
            setRecoveryRenew(false)
            if (info.recoveryPrompt) {
              setInfo((i) => (i ? { ...i, recoveryPrompt: false } : i))
              void run(cmd('identity.dismiss', {}))
            }
          }}
          onRestore={() => {
            setRecoveryOpen(false)
            setRestoreOpen(true)
          }}
        />
      )}

      {restoreOpen && <RestoreDialog onError={showError} onClose={() => setRestoreOpen(false)} />}
      {moveGuideOpen && <MoveGuide onError={showError} onNotice={flash} onClose={() => setMoveGuideOpen(false)} />}
      {backup?.moved && !moveGuideOpen && <MovedScreen onError={showError} />}
      <Tooltip />
      {railMenu && <RailMenu x={railMenu.x} y={railMenu.y} prefs={rail} onPrefs={setRail} onEdit={() => setRailEdit(true)} onClose={closeRailMenu} />}
      {railEdit && <RailEditDialog items={railTabs} prefs={rail} onPrefs={setRail} onClose={() => setRailEdit(false)} />}
      <div className="toasts">
        {reminders.map((r) => (
          <div key={r.key} className="toast reminder" role="status" data-testid="reminder">
            <span className="reminder-icon">
              <Icon name="bell" />
            </span>
            <div className="toast-text">
              <div className="reminder-title">{r.title || t('(Untitled)')}</div>
              <div className="reminder-when">
                {[reminderWhen(r.start, r.allDay, Date.now()), r.location, r.sourceName].filter(Boolean).join(' · ')}
              </div>
            </div>
            {r.meeting && /^https:\/\//i.test(r.meeting) && (
              <a className="button" href={r.meeting} target="_blank" rel="noreferrer" data-testid="reminder-join">
                {t('Join')}
              </a>
            )}
            <button
              className="link"
              data-testid="reminder-open"
              onClick={() => {
                openLink(r.link)
                setReminders((all) => all.filter((x) => x.key !== r.key))
              }}
            >
              {t('Open')}
            </button>
            <IconButton icon="close" label={t('Dismiss')} data-testid="reminder-close" onClick={() => setReminders((all) => all.filter((x) => x.key !== r.key))} />
          </div>
        ))}
        {added && (
          <div key={added.key} className="toast added" role="status" data-testid="event-added">
            <span className="added-icon">
              <Icon name="check" />
            </span>
            <div className="toast-text">
              <div className="added-head">{t('Event added')}</div>
              <div className="added-what">{added.title}</div>
              <div className="added-when">{added.when}</div>
            </div>
            <button
              className="link"
              data-testid="event-added-open"
              onClick={() => {
                openLink(added.link)
                setAdded(null)
              }}
            >
              {t('Open')}
            </button>
            <IconButton icon="close" label={t('Dismiss')} data-testid="event-added-close" onClick={() => setAdded(null)} />
          </div>
        )}
        <UpdateToast hidden={settingsOpen} onError={showError} />
        {notice && <div className="toast info">{notice}</div>}
        {bundle && (
          <div className="toast info" data-testid="bundle-toast">
            <div className="toast-text">
              {t('Created a diagnostics bundle.')} <code>{bundle}</code>
            </div>
            <button className="link" onClick={() => void run(cmd('diag.revealBundle', { file: bundle }))}>
              {t('Open location')}
            </button>
            <IconButton icon="close" label={t('Close')} onClick={() => setBundle('')} />
          </div>
        )}
        {toasts.map((toast) => (
          <div key={toast.key} className="toast error" role="alert">
            <div className="toast-text">
              {toast.error.user} <code>{toast.error.code}</code>
            </div>
            <button className="link" onClick={() => void copyDiag(toast.opId)}>
              {t('Copy diagnostics')}
            </button>
            <IconButton icon="close" label={t('Close')} onClick={() => setToasts((all) => all.filter((x) => x.key !== toast.key))} />
          </div>
        ))}
      </div>
    </div>
  )
}

function formatTime(ms: number): string {
  const diff = Date.now() - ms
  if (diff < 60_000) return t('Just now')
  if (diff < 3600_000) return t('{n} min ago', { n: Math.floor(diff / 60_000) })
  if (diff < 86400_000) return t('{n} h ago', { n: Math.floor(diff / 3600_000) })
  const d = new Date(ms)
  if (getLang() !== 'ko') return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`
}
