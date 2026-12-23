// 메인 프로세스. 공통 기반을 만들고, 모듈을 등록하고, 창을 연다.
// 화면은 Node에 접근하지 못한다(컨텍스트 격리, 샌드박스). 화면이 할 수 있는 일은 명령 호출뿐이다.

import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, powerMonitor, protocol, safeStorage, session, shell, Notification, Tray } from 'electron'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { rename as fsRename, realpath as fsRealpath } from 'node:fs/promises'
import { filesFromArgv, OsOpenQueue } from './core/osOpen'
import { basename, delimiter, dirname, extname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { z } from 'zod'
import { AppError } from '../shared/codes'
import type { AgentKind, AgentRun, AppInfo, MeetingStatus, MenuAction, NoteRootsView, BackupStatus } from '../shared/api'
import { EventBus } from './core/bus'
import { CommandRegistry } from './core/commands'
import { loadOrCreateDevice, type DeviceKey } from './core/device'
import { reportRejection, reportUncaught, reportWindowGone } from './core/faults'
import { Identity, registerIdentity } from './core/identity'
import { makeCommandHandler, makeRendererErrorHandler, type IpcSender } from './core/ipc'
import { LinkRegistry, makeLink, parseLink } from './core/links'
import { describeCause, Logger, newOpId } from './core/log'
import { DataLocation } from './core/datalocation'
import { applyRestore, AUTO_KEEP, BACKUP_EXT, BACKUP_STATE, backupKeyFrom, emptyDir, extractBackup, freeDir, MOVED_FILE, readBackupHeader, RESTORE_PENDING, STAGING_DIR, writeBackup, type BackupHeader, type BackupSecrets, type RestorePending } from './core/backup'
import { Firewall, registerFirewall } from './net/firewall'
import { fakeEngine, feedOf, registerUpdate, releasePage, Updater, type UpdateMode, type UpdateOffReason } from './core/update'
import { electronEngine } from './core/update-engine'
import { ArtifactStore } from './artifacts/store'
import { registerArtifacts } from './artifacts/module'
import { registerShow } from './core/show'
import { registerCurrent } from './core/current'
import { registerPins, type PinFile } from './core/pins'
import { registerCore } from './core/module'
import { SearchRegistry } from './core/search'
import { globalsOf, shortcutsOf } from '../shared/shortcuts'
import { agentCommandOf, agentLimitOf, autoUpdateOf, globalPlan, threadLimitOf, isRunnable, languageOf, nameScopeOf, registerSettings, type SettingsData } from './core/settings'
import { QuickWindow } from './core/quick'
import { GlobalKeys } from './core/globalkeys'
import { hostname } from 'node:os'
import { getLang, setLang, t } from '../shared/i18n'
import { JsonFile } from './core/store'
import { keepLinkedFiles, registerFiles } from './files/module'
import { registerFileOps, type ExplorerFile } from './files/manage'
import { OsClipboard } from './files/osclip'
import { extOf, PREVIEW_SCHEME, PreviewServer } from './files/preview'
import { VIEWER_SCHEME, ViewerAssets } from './files/viewer-assets'
import { DocExtractor } from './files/extract'
import { WindowRunner } from './files/extract-window'
import { AllowList, type AllowFile } from './mcp/allow'
import { EverythingProvider, FolderScanProvider, localDrives, SpotlightProvider, type FileSearchProvider, type ScanRoot } from './files/providers'
import { IndexedScanProvider, NameIndex, REFRESH_MS } from './files/nameindex'
import { imageData, MAX_PDF_IMAGE, noteHtml, savePdf } from './notes/pdf'
import { aiToolsOf } from '../shared/aitools'
import { FileRegistry, type FilesFile } from './files/registry'
import { FileSearch, PROVIDER_RETRY_MS } from './files/search'
import { Approvals } from './mcp/approvals'
import { registerAi } from './mcp/module'
import { ENV_CONFIG, ENV_MARK, ENV_PLUGIN, ENV_PLUGIN_ALL, ENV_PLUGIN_EXTRA, linkShell, unlinkConfig, writeLink, type LinkFiles } from './mcp/link'
import { AiConfig, type AiConfigFile } from './ai/config'
import { AiHistory } from './ai/history'
import { AiChanges, type ChangeBefore } from './ai/changes'
import { AgentAttachments } from './agent/attach'
import { AgentSchedules, registerSchedules } from './agent/schedules'
import { registerAiSettings, type AiModule } from './ai/module'
import { registerWorkFiles } from './ai/workfiles'
import { AiShared } from './ai/shared'
import { ENV_TOKEN, ENV_URL, McpServer } from './mcp/server'
import { pluginCommandRef } from './plugins/reference'
import { indexLinks, registerNotes } from './notes/module'
import { checkNewRoot, NoteStore, overlaps, type NoteRoot } from './notes/vault'
import { ensureGuide, guideToLang, MEMORY_FOLDER, memoryTitle, pluginGuideTitle, readGuide, readPluginGuide, renameLegacy } from './core/guide'
import { PLUGIN_SPEC, threadPlugins } from '../shared/plugins'
import { mergeById, mergePins, mergeSettings, PENDING_FILE, readTransfer, type PathCheck, type TransferFile } from './core/transfer'
import { TermManager, type SavedTerms } from './term/manager'
import { registerTerm } from './term/module'
import { ConnectorOAuth } from './connectors/oauth'
import { ConnectorManager, type ConnectorsFile } from './connectors/manager'
import { registerConnectors } from './connectors/module'
import { DbSources, type DbSourcesFile } from './db/sources'
import { DbSessions } from './db/session'
import { registerDb } from './db/module'
import { registerDbChat } from './db/chat'
import { teamGuidance } from './ai/compose'
import { PluginStore } from './plugins/store'
import { PluginAuth } from './plugins/oauth'
import { allowUrl, PluginNet } from './plugins/net'
import { PluginBrowser } from './plugins/browser'
import { ElectronWeb } from './plugins/web-electron'
import { WebControl } from './web/control'
import { ElectronWebDriver } from './web/driver'
import { registerWebControl } from './web/module'
import { PluginManager, type PluginsFile } from './plugins/manager'
import { registerPlugins } from './plugins/module'
import { PluginPolicies } from './plugins/policy'
import { DeviceTrust, type TrustFile } from './plugins/trust'
import { makeElectronHost, PLUGIN_SCHEME } from './plugins/host'
import { loadPty } from './term/pty'
import { registerChat } from './chat/module'
import { registerWsNotes } from './wsnotes/module'
import { LanDiscovery } from './net/lan'
import { TlsTransport } from './net/tls'
import { SyncManager } from './sync/manager'
import { registerCalendar, type CalendarBusy, type CalendarFile, type LocalCalendarFile } from './calendar/module'
import { EventTags, tagsPath } from './calendar/tags'
import { registerTasks, type LocalTasksFile, type TasksFile } from './tasks/module'
import { CloudFiles } from './plugins/cloudfiles'
import { PluginData } from './plugins/data'
import { agentKindOf, commandFor } from '../shared/agentKind'
import { AgentRunner, type AgentLaunch } from './agent/runner'
import { checkAgent, installCommand } from './agent/check'
import { AgentModels } from './agent/models'
import { ContentIndex } from './files/content'
import { LocalBox } from './sync/local'
import { registerAgent } from './agent/module'
import { MobileGateway, type MobileFile } from './mobile/gateway'
import type { PushNote } from './mobile/push'
import { tailnetCert } from './mobile/tailscale'
import { registerMobile } from './mobile/module'
import { AgentThreads, type ThreadsFile } from './agent/threads'
import { execFile, spawn } from 'node:child_process'
import { reminderWhen } from '../shared/remind'
import { registerSync } from './sync/module'
import { resolveWindowsCommand, windowsSpawn, withUserBins } from './core/winspawn'

/** 앱 아이콘(크릴 떼). 원본과 후보는 resources/icon/ */
const APP_ICON = join(__dirname, '../../resources/icon/icon.png')

const VERSIONS = { app: app.getVersion(), protocol: 1, format: 1 }
const DEV_URL = process.env['ELECTRON_RENDERER_URL']

// 미리보기 주소. 앱이 준비되기 전에 등록해야 한다. stream: 동영상을 건너뛰며 볼 수 있게 한다
// 문서 뷰어(krillspace-viewer)는 출처가 없는 격리 프레임에서 돌며, 미리보기 주소에서 파일 바이트를 fetch로 받는다
protocol.registerSchemesAsPrivileged([
  { scheme: PREVIEW_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: VIEWER_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  // 화면 플러그인(격리 프레임)과 코드 플러그인(숨은 샌드박스 창)의 파일
  { scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
])

// 시험과 개발용: 앱 데이터 폴더와 노트 폴더를 바꿔 실제 데이터를 건드리지 않게 한다
if (process.env['KRILLSPACE_DATA_DIR']) app.setPath('userData', process.env['KRILLSPACE_DATA_DIR'])

type Settings = SettingsData

/** 이 OS에서 고를 수 있는 셸. 있는 것만 준다 */
function listShells(): string[] {
  if (process.platform === 'win32') {
    const root = process.env['SystemRoot'] ?? 'C:\\Windows'
    return [join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), join(root, 'System32', 'cmd.exe')].filter((p) => existsSync(p))
  }
  try {
    return readFileSync('/etc/shells', 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('/') && existsSync(l))
      .slice(0, 20)
  } catch {
    // 목록 파일이 없는 OS: 기본 셸과 직접 고른 것만 보인다
    return []
  }
}


/**
 * 예약한 워크스페이스 데이터 옮기기를 한다. 1초 넘게 걸리면 작은 진행 창을 띄운다(창에는 스크립트가 없고 주기적으로 다시 그린다)
 */
async function settleDataMove(loc: DataLocation): Promise<void> {
  if (!loc.view().pending && !loc.cleaning()) return
  let win: BrowserWindow | undefined
  let pct = 0
  const html = () =>
    'data:text/html;charset=utf-8,' +
    encodeURIComponent(
      `<!doctype html><meta charset="utf-8"><body style="font:14px system-ui,sans-serif;margin:24px;color:#222;background:#fff">` +
        `<p>${t('Moving workspace data… {pct}%', { pct })}</p><p style="color:#777;font-size:12px">${t("Don't turn off the computer.")}</p></body>`,
    )
  const show = setTimeout(() => {
    win = new BrowserWindow({ width: 420, height: 150, resizable: false, minimizable: false, maximizable: false, closable: false, title: 'Krillspace', webPreferences: { sandbox: true, contextIsolation: true, javascript: false } })
    void win.loadURL(html())
  }, 1000)
  let drawn = 0
  await loc.settle((done, total) => {
    pct = total ? Math.floor((done / total) * 100) : 100
    if (win && Date.now() - drawn > 500) {
      drawn = Date.now()
      void win.loadURL(html())
    }
  })
  clearTimeout(show)
  win?.destroy()
}

let logger: Logger
let device: DeviceKey
let store: NoteStore
let files: FileRegistry
let win: BrowserWindow | undefined
/** 빠른 메모 창(전역 단축키로 뜸) */
let quick: QuickWindow | undefined
/** 파일 찾기 창(전역 단축키로 뜨는 작은 창. 빠른 메모 창과 같은 틀) */
let finder: QuickWindow | undefined
/** 빠른 AI 질의 창(전역 단축키) */
let asker: QuickWindow | undefined
/** 빠른 일정 추가 창(전역 단축키. 앱 창을 보고 있을 때는 앱 안의 창이 뜬다) */
let eventer: QuickWindow | undefined
/** OS 전체에 건 단축키들(어느 것을 걸지는 설정: 단축키마다 전역 여부) */
let globalKeys: GlobalKeys | undefined

/** 전역 단축키가 눌렸다. 작은 창이 있는 것은 그 창을 띄우고(다시 누르면 숨김), 그 밖의 것은 앱 창을 앞으로 가져와 그 동작을 한다 */
function onGlobalKey(id: string) {
  if (id === 'quick.open') return quick?.toggle()
  if (id === 'files.find') return finder?.toggle()
  if (id === 'ai.ask') return asker?.toggle()
  // 빠른 일정 추가: 앱 창을 보고 있으면 앱 안의 창으로, 아니면 작은 창으로
  if (id === 'event.quick' && !(win && !win.isDestroyed() && win.isFocused())) return eventer?.toggle()
  showWindow()
  const w = win
  if (!w) return
  const send = () => w.webContents.send('menu', id as MenuAction)
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send)
  else send()
}
/** Windows: 창을 닫으면 알림 영역(트레이)에 남아 뒤에서 돈다. 트레이 메뉴에서 끝낸다 */
let tray: Tray | undefined
const TRAY_ON = process.platform === 'win32' && process.env['KRILLSPACE_TRAY'] !== '0'
/** 트레이에 남는다고 처음 알릴 때만 참(설정에 기억한다. main에서 채운다) */
let firstTrayHint: () => boolean = () => false

/** 연결 프로그램으로 연 파일(맥 open-file, 윈도우 실행 인자): 창과 파일 등록부가 준비되면 파일 탭에 연다 */
const osOpened = new OsOpenQueue()
/** 창의 화면이 이벤트를 받을 준비가 됐는가(ui.takeOpened를 부른 뒤). 창을 새로 만들면 다시 거짓 */
let rendererReady = false
/** 화면이 준비되기 전에 열려던 링크: 화면이 ui.takeOpened로 가져간다 */
const pendingLinks: string[] = []

/** 숨긴 창을 다시 보인다(트레이, 두 번째 실행) */
function showWindow() {
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  win.webContents.focus()
}

function setupTray() {
  if (!TRAY_ON || tray) return
  const icon = nativeImage.createFromPath(APP_ICON).resize({ width: 16, height: 16, quality: 'best' })
  tray = new Tray(icon)
  tray.setToolTip('Krillspace')
  const menu = () =>
    Menu.buildFromTemplate([
      { label: t('Open Krillspace'), click: showWindow },
      { label: t('Quick memo'), click: () => quick?.show(), enabled: !!quick },
      { type: 'separator' },
      { label: t('Quit Krillspace'), click: () => app.quit() },
    ])
  tray.setContextMenu(menu())
  tray.on('click', showWindow)
  // 화면 언어를 바꾸면 메뉴 글도 바꾼다
  tray.on('right-click', () => tray?.setContextMenu(menu()))
}
/** 앱 종료 중인가. 창이 저장을 마친 뒤 종료를 이어 간다. */
let quitting = false
/** 앱이 뜬 뒤 작은 창(빠른 메모·파일 찾기·AI 질의·일정 추가)을 미리 만들기까지 기다리는 시간 */
const QUICK_WARM_MS = 3000
const bus = new EventBus()
const links = new LinkRegistry()
const search = new SearchRegistry()
/** 링크 색인을 비운 뒤 채팅 메시지의 링크를 다시 넣는다 */
let reindexChat: (() => void) | undefined
/** 피어가 연결할 때 쓰는 기본 포트. 다른 프로그램이 쓰고 있으면 빈 포트를 고른다 */
const SYNC_PORT = 47801

/** 파일인가(없거나 읽을 수 없으면 거짓) */
function isFileSafe(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** 폴더인가(없거나 읽을 수 없으면 거짓) */
function isDirSafe(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

async function openVault(dir: string, roots: NoteRoot[] = []): Promise<void> {
  const next = new NoteStore({
    vaultDir: dir,
    roots,
    indexPath: join(app.getPath('userData'), 'notes-index.json'),
    log: logger.module('note'),
    bus,
    trash: (p) => shell.trashItem(p),
  })
  links.clear()
  reindexChat?.()
  indexLinks(next, links, (text) => keepLinkedFiles(files, text))
  await store?.close()
  store = next
  await next.open()
}

async function main() {
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  // 맥: 연결 프로그램으로 연 파일은 실행 전에도 이 이벤트로 온다(ready 전에 들어야 한다)
  app.on('open-file', (e, path) => {
    e.preventDefault()
    osOpened.push([path])
  })
  if (process.platform !== 'darwin') osOpened.push(filesFromArgv(process.argv, app.isPackaged, process.execPath))
  // Windows는 앱 ID(설치한 바로가기의 AppUserModelID = electron-builder.yml의 appId)가 맞아야 시스템 알림을 띄운다. 개발 중에는 실행 파일 경로
  if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'com.krillspace.app' : process.execPath)
  // Windows: 다른 창에 가려졌다고 판단한 창의 화면 그리기를 멈추는 기능을 끈다. 숨겼다 다시 띄운 빠른 창이 빈 회색으로 남는 원인으로 알려져 있다
  if (process.platform === 'win32') app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
  await app.whenReady()
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(APP_ICON)

  const dataDir = app.getPath('userData')
  logger = new Logger({ dir: join(dataDir, 'logs'), device: 'unknown', versions: VERSIONS })
  const log = logger.module('core')

  process.on('uncaughtException', (e) => reportUncaught(log, bus, e))
  process.on('unhandledRejection', (e) => reportRejection(log, e))

  logger.prune()
  // 백업에서 복구를 예약해 두었으면 기기 키를 읽기 전에 풀어 둔 것을 제자리로 옮긴다(core/backup.ts)
  const restored = applyRestore({ dataDir, wsRoot: new DataLocation(dataDir, logger.module('core')).root(), log })
  // "PC 옮기기"로 다른 PC에 넘긴 PC: 같은 기기가 두 곳에서 기록을 쓰지 않게 워크스페이스를 열지 않는다
  const movedAway = existsSync(join(dataDir, MOVED_FILE))
  device = loadOrCreateDevice(
    join(dataDir, 'device.json'),
    {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (b) => safeStorage.encryptString(b.toString('base64')),
      decrypt: (b) => Buffer.from(safeStorage.decryptString(b), 'base64'),
    },
    log,
  )
  logger.device = device.id
  log.info('app.started', { platform: process.platform, arch: process.arch, electron: process.versions.electron, packaged: app.isPackaged })

  const settingsFile = new JsonFile<Settings>(join(dataDir, 'settings.json'), () => ({ v: 1 }), log)
  const settings = settingsFile.read()
  // 설정 옮기기(core/transfer.ts): 이 기기에만 있는 것들. 가져오기로 둔 내용은 모듈들이 파일을 읽기 전에 여기서 합친다
  const pathCheck: PathCheck = { isDir: isDirSafe, isFile: isFileSafe }
  const calendarFile = new JsonFile<CalendarFile>(join(dataDir, 'calendar.json'), () => ({ v: 1, sources: {} }), log)
  const calendarLocalFile = new JsonFile<LocalCalendarFile>(join(dataDir, 'calendar-local.json'), () => ({ v: 1, events: [] }), log)
  const tasksLocalFile = new JsonFile<LocalTasksFile>(join(dataDir, 'tasks-local.json'), () => ({ v: 1, tasks: [] }), log)
  const pinsFile = new JsonFile<PinFile>(join(dataDir, 'pins.json'), () => ({ v: 1, links: [] }), log)
  const pendingPath = join(dataDir, PENDING_FILE)
  let pendingImport: TransferFile | undefined
  if (existsSync(pendingPath)) {
    try {
      pendingImport = readTransfer(pendingPath)
      const { next, skipped } = mergeSettings(settings, pendingImport.settings, pathCheck)
      for (const k of Object.keys(settings)) delete (settings as unknown as Record<string, unknown>)[k]
      Object.assign(settings, next)
      settingsFile.write(settings)
      const cal = calendarFile.read()
      calendarFile.write({ ...cal, sources: { ...cal.sources, ...pendingImport.calendarSources } })
      const local = calendarLocalFile.read()
      calendarLocalFile.write({ ...local, events: mergeById(local.events, pendingImport.events as unknown as LocalCalendarFile['events']) })
      const tasks = tasksLocalFile.read()
      tasksLocalFile.write({ ...tasks, tasks: mergeById(tasks.tasks, pendingImport.tasks as unknown as LocalTasksFile['tasks']) })
      const pins = pinsFile.read()
      pinsFile.write({ ...pins, links: mergePins(pins.links, pendingImport.pins) })
      log.info('settings.imported', { settings: Object.keys(pendingImport.settings).length, events: pendingImport.events.length, tasks: pendingImport.tasks.length, pins: pendingImport.pins.length, skipped })
    } catch (e) {
      pendingImport = undefined
      log.warn('settings.imported', { code: e instanceof AppError ? e.code : undefined })
      rmSync(pendingPath, { force: true })
    }
  }
  firstTrayHint = () => {
    if (settings.trayHinted) return false
    settings.trayHinted = true
    settingsFile.write(settings)
    return true
  }
  // 화면 글의 언어(메뉴, OS 창, 알림, 오류 문구). 화면(렌더러)은 settings.get으로 같은 값을 받는다
  setLang(languageOf(settings, process.env))
  // 화면의 밝기: OS를 따르거나 정해 둔 대로. CSS의 prefers-color-scheme과 OS 창이 함께 따른다
  nativeTheme.themeSource = settings.theme ?? 'system'
  // 워크스페이스 데이터의 자리. 예약한 옮기기는 워크스페이스를 열기 전에 여기서 한다(core/datalocation.ts)
  const dataLoc = new DataLocation(dataDir, logger.module('core'))
  await settleDataMove(dataLoc)
  dataLoc.checkPresent()
  // 기본 노트 폴더: 예전 이름(노트)이 이미 있으면 그대로 쓰고, 없으면 Notes
  const defaultVault = (() => {
    const old = join(app.getPath('documents'), 'Krillspace', '노트') // i18n-ok
    return existsSync(old) ? old : join(app.getPath('documents'), 'Krillspace', 'Notes')
  })()
  const vaultDir = () => process.env['KRILLSPACE_VAULT'] ?? settings.vault ?? defaultVault
  const noteRoots = (): NoteRoot[] => (settings.noteRoots ?? []).map((r) => ({ key: r.key, dir: r.path }))
  const reopenVault = async () => {
    await openVault(vaultDir(), noteRoots())
    bus.emit({ name: 'note.folders' })
  }

  const commands = new CommandRegistry(logger)
  registerCore(commands, links, search, logger, {
    summary: () => ({
      app: VERSIONS,
      platform: process.platform,
      arch: process.arch,
      os: process.getSystemVersion(),
      electron: process.versions.electron,
      device: device.id,
      notes: store.list().length,
      commands: commands.list().length,
      identity: identity.status().state,
      fileSearch: fileSearch.providerIds,
      terminals: term.list().length,
      ai: { running: mcp.running, tools: mcp.tools().length, terminals: mcp.tokenCount, pendingApprovals: approvals.list().length },
      // 워크스페이스별 상태, 연결된 기기 수, 문서와 변경 수, 보류와 거부 건수. 주소와 이름은 넣지 않는다
      sync: sync.status(),
      chat: [...chat.views.values()].map((v) => ({ ws: v.ws.hex.slice(0, 8), ...v.counts() })),
    }),
    // 진단 묶음에 싣는 설정. 경로는 넣지 않고 정해 두었는지만 적는다
    settings: () => ({
      v: settings.v,
      vaultCustom: !!settings.vault,
      vaultFromEnv: !!process.env['KRILLSPACE_VAULT'],
      recoveryPrompted: !!settings.recoveryPrompted,
      theme: settings.theme ?? 'system',
      notify: settings.notify !== false,
      syncPort: settings.syncPort ?? SYNC_PORT,
      lan: settings.lan !== false,
      shellCustom: !!settings.shell,
      termFontSize: settings.termFontSize,
      scanRootsCustom: settings.scanRoots?.length,
      searchToolCustom: !!settings.esPath,
    }),
    bundleDir: join(dataDir, 'diagnostics'),
    reveal: (path) => shell.showItemInFolder(path),
  })
  registerNotes(() => store, commands, links, search)

  // ---- 파일 검색과 미리보기 ----
  // KRILLSPACE_FILE_ROOTS: 시험용. OS의 검색 도구 대신 이 폴더들만 훑는다(임시 폴더는 Spotlight가 색인하지 않는다)
  const envRoots = process.env['KRILLSPACE_FILE_ROOTS']?.split(delimiter).filter(Boolean)
  const defaultRoots = [app.getPath('documents'), app.getPath('desktop'), app.getPath('downloads')]
  // 훑을 폴더는 설정에서 바꾸면 다음 검색부터 따른다
  // 시험용 폴더(envRoots)는 하위 폴더까지, 설정의 폴더는 고른 것만 하위 폴더까지 훑는다
  const scanRoots = () => envRoots ?? (settings.scanRoots ?? defaultRoots).map((path) => ({ path, deep: settings.scanDeep?.includes(path) ?? false }))
  const osProviders: FileSearchProvider[] = envRoots
    ? []
    : process.platform === 'darwin'
      ? [new SpotlightProvider()]
      : process.platform === 'win32'
        ? [new EverythingProvider(settings.esPath ?? 'es.exe', app.getPath('temp'))]
        : []
  // 윈도우에서 찾는 곳이 "이 컴퓨터 전체"인데 Everything을 쓸 수 없으면(설치 안 됨, 꺼짐) 앱이 드라이브 전체의 이름을 색인한다(wholeDrive)
  // 설정에서 "Everything이 있어도 앱이 직접 색인"을 켜면(ownIndex) Everything을 쓰지 않고 늘 그렇게 한다
  let everythingMissing = false
  let everythingProbed = false
  let drives = ['C:\\']
  let searchRef: FileSearch | undefined
  const ownIndex = () => process.platform === 'win32' && settings.ownIndex === true
  const wholeDrive = () => process.platform === 'win32' && !envRoots && nameScopeOf(settings) === 'all' && (ownIndex() || everythingMissing || !!searchRef?.isDown('everything'))
  /** 드라이브 전체를 훑을 때 건너뛰는 곳: 윈도우 폴더, 휴지통, 시스템 폴더, 사용자마다의 AppData(늘 바뀌어 다시 훑게 만든다) */
  const driveSkip = (path: string) => wholeDrive() && /^[a-z]:\\(windows|\$recycle\.bin|system volume information|recovery|users\\[^\\]+\\appdata)$/i.test(path)
  const indexRoots = (): ScanRoot[] => (wholeDrive() ? drives.map((path) => ({ path, deep: true })) : scanRoots())
  // 파일 이름은 뒤에서 한 번 훑어 메모리에 둔다(files/nameindex.ts). 검색할 때마다 훑지 않는다
  // 다 만들 때마다 이 기기의 저장용 키로 잠가 두고, 다시 켜면 새로 훑는 동안 그것으로 찾는다
  const namesFile = join(dataDir, 'names-index.bin')
  const namesBox = new LocalBox(device.storageKey)
  const nameIndex = new NameIndex({
    roots: indexRoots,
    skip: driveSkip,
    // 드라이브 전체는 감시가 바뀐 자리를 고치므로 6시간마다만 통째로 다시 훑는다
    refreshMs: () => (wholeDrive() ? 6 * 60 * 60_000 : REFRESH_MS),
    onBuilt: () => wholeDrive() && bus.emit({ name: 'file.scope.changed' }),
    log: logger.module('file'),
    load: () => (existsSync(namesFile) ? namesBox.open(readFileSync(namesFile), 'names-index') : undefined),
    save: (data) => {
      const tmp = `${namesFile}.tmp`
      writeFileSync(tmp, namesBox.seal(data, 'names-index'), { mode: 0o600 })
      renameSync(tmp, namesFile)
    },
  })
  // 윈도우는 Everything을 알아본 뒤에(아래 probe) 만든다: 그래야 지난번의 드라이브 전체 색인을 버리지 않는다
  if (process.platform !== 'win32' || envRoots) setTimeout(() => void nameIndex.refresh(), 2000).unref()
  app.on('will-quit', () => nameIndex.close())
  const scanProvider = new IndexedScanProvider(nameIndex, new FolderScanProvider(scanRoots))
  // 설정의 찾는 곳이 "고른 폴더만"이면 OS 검색 도구를 쓰지 않고 그 폴더의 이름 색인에서 찾는다
  // 앱이 직접 색인하기로 했거나(ownIndex) Everything을 찾지 못했으면 Everything을 쓰지 않는다(찾는 곳 표시도 앱 색인으로)
  const osUsed = (): FileSearchProvider[] => (nameScopeOf(settings) === 'folders' || ownIndex() || (process.platform === 'win32' && everythingMissing) ? [] : osProviders)
  const providers = (): FileSearchProvider[] => [...osUsed(), scanProvider]
  files = new FileRegistry(new JsonFile<FilesFile>(join(dataDir, 'files.json'), () => ({ v: 1, files: [] }), log), logger.module('file'))
  // 칸마다 폴더 안 찾기: 이름 색인이 덮는 폴더는 색인에서, 아니면 OS 도구를 그 폴더로 좁혀서(찾는 곳이 "이 컴퓨터 전체"일 때), 그것도 안 되면 직접 훑는다
  const fileSearch = new FileSearch(providers, logger.module('file'), { index: nameIndex, os: osUsed })
  searchRef = fileSearch
  if (process.platform === 'win32' && !envRoots) {
    // Everything을 쓸 수 있는지 켤 때와 10분마다 알아본다. 없으면 드라이브 전체 색인으로, 생기면 다시 Everything으로
    const probe = () =>
      void osProviders[0]
        ?.find({ terms: ['krillspace-probe'], exts: [], paths: [] }, 1)
        .then(
          () => false,
          (e: unknown) => e instanceof AppError && e.code === 'SEARCH-0001',
        )
        .then((missing) => {
          if (missing !== everythingMissing) bus.emit({ name: 'file.scope.changed' })
          everythingMissing = missing
          everythingProbed = true
        })
        .then(() => void nameIndex.refresh())
    void localDrives().then((d) => {
      if (d.length) drives = d
      probe()
    })
    setInterval(probe, PROVIDER_RETRY_MS).unref()
  }
  const previews = new PreviewServer()
  // AI가 문서의 글을 읽을 때: 문서 뷰어와 같은 격리를 받은 숨은 창이 글을 뽑는다(src/main/files/extract.ts)
  const extractor = new DocExtractor({
    runner: new WindowRunner({ preloadDir: join(__dirname, '../preload'), serveViewer: (url) => viewer.serve(url), servePreview: (url, range) => previews.serve(url, range) }),
    grant: (path, name) => previews.grant(path, name),
    log: logger.module('file'),
  })
  // 파일 내용 색인: 훑을 폴더의 글을 뽑아 두고 낱말로 찾는다(files/content.ts). 뽑은 글은 이 기기의 저장용 키로 잠가 둔다
  const contentFile = join(dataDir, 'content-index.bin')
  const contentBox = new LocalBox(device.storageKey)
  const content = new ContentIndex({
    roots: scanRoots,
    skip: () => store.roots().map((r) => r.dir),
    on: () => settings.contentIndex !== false && process.env['KRILLSPACE_CONTENT_INDEX'] !== '0',
    extract: async (f) => (await extractor.extract({ id: `f${f.key.slice(1, 17)}`, path: f.path, name: f.name, ext: extOf(f.name), kind: f.kind, key: f.key })).text,
    load: () => {
      if (!existsSync(contentFile)) return undefined
      const opened = contentBox.open(readFileSync(contentFile), 'content-index')
      if (!opened) throw new Error('sealed')
      return opened
    },
    save: (data) => {
      const tmp = `${contentFile}.tmp`
      writeFileSync(tmp, contentBox.seal(data, 'content-index'), { mode: 0o600 })
      renameSync(tmp, contentFile)
    },
    log: logger.module('file'),
  })
  // 켜고 잠시 뒤 한 번, 그 뒤 30분마다(바뀐 파일만 다시 뽑는다)
  const contentDelay = Number(process.env['KRILLSPACE_CONTENT_DELAY_MS'] ?? 20_000)
  setTimeout(() => void content.scan(), contentDelay).unref()
  setInterval(() => void content.scan(), 30 * 60_000).unref()
  app.on('will-quit', () => content.stop())
  registerFiles(
    {
      registry: files,
      search: fileSearch,
      chosenOnly: () => !envRoots && nameScopeOf(settings) === 'folders',
      wholeDrive: () => (wholeDrive() ? { indexing: !nameIndex.ready, ...(ownIndex() ? { own: true } : {}) } : undefined),
      everything: () => (process.platform !== 'win32' || envRoots || !everythingProbed ? undefined : everythingMissing || searchRef?.isDown('everything') ? 'missing' : 'found'),
      preview: previews,
      extractor,
      content,
      log: logger.module('file'),
      home: app.getPath('home'),
      roots: scanRoots,
      platform: process.platform,
      open: (path) => shell.openPath(path),
      reveal: (path) => shell.showItemInFolder(path),
      quickLook: (path, name) => win?.previewFile(path, name),
      noteAsset: (note, src) => store.assetPath(note, src),
      noteAt: (path) => store.noteAt(path),
      thumbnail: async (path, size) => {
        try {
          return (await nativeImage.createThumbnailFromPath(path, { width: size, height: size })).toDataURL()
        } catch {
          return undefined // OS가 작은 그림을 만들지 못하는 종류. 화면은 종류 표시로 대신한다
        }
      },
    },
    commands,
    links,
    search,
  )
  // 파일 탭의 탐색기: 처음 보일 곳은 홈·바탕 화면·문서·다운로드·훑을 폴더·디스크(시험에서는 시험 폴더만)
  registerFileOps(
    {
      registry: files,
      home: app.getPath('home'),
      log: logger.module('file'),
      // 시험에서는 진짜 휴지통 대신 정한 폴더로 옮긴다(KRILLSPACE_TRASH_DIR)
      trash: (path) => {
        const fake = process.env['KRILLSPACE_TRASH_DIR']
        return fake ? fsRename(path, join(fake, `${Date.now()}-${basename(path)}`)) : shell.trashItem(path)
      },
      session: new JsonFile<ExplorerFile>(join(dataDir, 'explorer.json'), () => ({ v: 1, active: 0, panes: [] }), log),
      // Finder·탐색기와 파일 복사·붙여 넣기를 주고받는다
      osClip: new OsClipboard(clipboard),
      places: () => {
        if (envRoots) return envRoots.map((path, i) => ({ key: `root${i}`, path }))
        const out: { key: string; path: string; name?: string }[] = [
          { key: 'home', path: app.getPath('home') },
          { key: 'desktop', path: app.getPath('desktop') },
          { key: 'documents', path: app.getPath('documents') },
          { key: 'downloads', path: app.getPath('downloads') },
          ...(settings.scanRoots ?? []).map((path, i) => ({ key: `root${i}`, path })),
        ]
        if (process.platform === 'win32') {
          for (const l of 'CDEFGHIJKLMNOPQRSTUVWXYZ') if (existsSync(`${l}:\\`)) out.push({ key: 'disk', path: `${l}:\\`, name: `${l}:` })
        } else if (process.platform === 'darwin') {
          try {
            for (const v of readdirSync('/Volumes')) out.push({ key: 'disk', path: join('/Volumes', v), name: v })
          } catch {
            // 디스크 목록을 못 읽어도 나머지 곳은 보인다
          }
        } else out.push({ key: 'disk', path: '/', name: '/' })
        return out
      },
    },
    commands,
  )
  protocol.handle(PREVIEW_SCHEME, (req) => {
    try {
      const r = previews.serve(req.url, req.headers.get('range'))
      return new Response(r.body ? (Readable.toWeb(r.body) as ReadableStream) : null, { status: r.status, headers: r.headers })
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('PREVIEW-0002', {}, e)
      logger.module('file').warn('preview.blocked', { code: err.code, ...err.context })
      return new Response(null, { status: err.code === 'PREVIEW-0001' ? 404 : 500 })
    }
  })

  const viewer = new ViewerAssets(join(__dirname, '../viewer'))
  protocol.handle(VIEWER_SCHEME, (req) => {
    try {
      const r = viewer.serve(req.url)
      return new Response(Readable.toWeb(r.body) as ReadableStream, { status: r.status, headers: r.headers })
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('PREVIEW-0007', {}, e)
      logger.module('file').warn('preview.viewer.missing', { code: err.code, ...err.context })
      return new Response(null, { status: 404 })
    }
  })

  // ---- 터미널과 AI 연동 ----
  // 로컬 MCP 서버는 명령 등록소의 명령(화면 전용 제외)을 도구로 연다. 쓰기 명령은 승인 창을 거친다.
  // 5단계에서 플러그인과 외부 MCP가 명령을 등록하면 같은 경로로 도구가 되고, 같은 승인 창을 거친다.
  // '항상 허용' 목록은 OS 키 저장소로 잠가 둔다(터미널의 AI가 파일을 고쳐 스스로 허용을 늘리지 못하게)
  const allow = new AllowList({
    file: new JsonFile<AllowFile>(join(dataDir, 'ai-allow.json'), () => ({ v: 1 }), log),
    secrets: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (text) => safeStorage.encryptString(text).toString('base64'),
      decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
    },
    log: logger.module('mcp'),
  })
  const approvals = new Approvals({
    bus,
    allow,
    // '항상 허용'은 요청한 에이전트의 업무에서만 통한다
    projectOf: (id) => {
      const project = id ? termProject(id) : 'default'
      return { id: project, name: aiMod?.projectNames().get(project) ?? '' }
    },
    sessionOf: (id) => aiSession(id),
    log: logger.module('mcp'),
    hasWindow: () => !!win && !win.isDestroyed(),
    attention: () => {
      if (win?.isMinimized()) win.restore()
      win?.show()
    },
  })
  // AI 설정(이 기기): 업무(지침·프롬프트·작업 폴더·모델·쓸 기능·MCP 서버·기억)와 채널 잇기. AI가 고치지 못하게 잠가 둔다(ai/config.ts)
  const aiSecrets = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (text: string) => safeStorage.encryptString(text).toString('base64'),
    decrypt: (b64: string) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
  }
  const isDir = (p: string) => {
    try {
      return statSync(p).isDirectory()
    } catch {
      return false
    }
  }
  const aiConfig = new AiConfig({ file: new JsonFile<AiConfigFile>(join(dataDir, 'ai.json'), () => ({ v: 1 }), log), secrets: aiSecrets, log: logger.module('ai'), isDir })
  if (pendingImport) {
    if (pendingImport.ai !== undefined) {
      try {
        aiConfig.importData(pendingImport.ai)
      } catch (e) {
        log.warn('settings.imported', { code: e instanceof AppError ? e.code : undefined, part: 'ai' })
      }
    }
    rmSync(pendingPath, { force: true })
  }
  const aiHistory = new AiHistory({ file: new JsonFile<AiConfigFile>(join(dataDir, 'ai-history.json'), () => ({ v: 1 }), log), secrets: aiSecrets, log: logger.module('ai'), changed: () => bus.emit({ name: 'ai.changed', what: 'history' }) })
  /** 조심해서 도는 예약 실행(일정 알림·채널 글로 시작): 쓰기 도구를 그때마다 묻는다 */
  const guardedRuns = new Set<string>()
  // AI가 바꾼 것(되돌리기). 바꾸기 전 상태 읽기와 되돌리기는 사용자 자격으로 명령을 부른다
  const aiChanges = new AiChanges({
    file: new JsonFile<AiConfigFile>(join(dataDir, 'ai-changes.json'), () => ({ v: 1 }), log),
    secrets: aiSecrets,
    log: logger.module('ai'),
    changed: () => bus.emit({ name: 'ai.changed', what: 'changes' }),
    exec: (id, args, opId) => commands.execute(id, args, { opId: opId ?? newOpId(), source: 'ui' }),
  })
  /** 워크스페이스가 열린 뒤에 생긴다(팀 지침을 읽는다) */
  let aiMod: AiModule | undefined
  /** 그 터미널(또는 작업 탭 실행 agent-<run>)의 업무 ID */
  const termProject = (id: string): string => {
    if (!aiMod) return 'default'
    if (id.startsWith('agent-')) return agents.projectOf(id.slice(6)) ?? 'default'
    return aiMod.projectOf({ ...(term.channelOf(id) ?? {}), dir: term.dirOf(id) })
  }
  /** 그 요청이 든 작업: 작업 탭이면 대화(단발 문답이면 그 실행), 터미널이면 그 터미널 */
  const aiSession = (id?: string): string => {
    const run = id?.startsWith('agent-') ? id.slice(6) : undefined
    const thread = run ? agentThreads.threadOfRun(run) : undefined
    return thread ? `thread:${thread}` : (id ?? 'none')
  }
  /** DB 화면 옆 AI 칸의 실행인가 */
  const dbRun = (id: string): boolean => id.startsWith('agent-') && !!agents.dbSourceOf(id.slice(6))
  const mcp = new McpServer({
    commands,
    links,
    log: logger.module('mcp'),
    version: VERSIONS.app,
    // 일정 알림·채널 글로 시작한 예약 실행은 '항상 허용'이어도 쓰기를 그때마다 묻는다(남이 쓴 글을 읽고 도는 실행)
    approve: (ask) => approvals.request(ask.term?.startsWith('agent-') && guardedRuns.has(ask.term.slice(6)) ? { ...ask, alwaysAsk: true } : ask),
    connected: (term, client) => bus.emit({ name: 'ai.connected', term, client }),
    // 업무마다의 권한: 작업 탭 실행은 그 실행의 업무, 터미널은 그 채널·셸이 뜬 폴더의 업무(없으면 기본 업무 = 앱 설정의 aiTools)
    // DB 화면 옆 AI 칸의 실행은 db 묶음만(그 권한은 기본 업무 = 앱 설정의 것), 외부 MCP 서버는 없음
    policy: (g, id) => (id && dbRun(id) ? (g === 'db' ? (aiMod ? aiMod.policy('default', 'db') : aiToolsOf(settings.aiTools).db) : 'off') : aiMod && id ? aiMod.policy(termProject(id), g) : aiToolsOf(settings.aiTools)[g]),
    // 작업 탭 실행이면 그 대화에서 뺀 서버도 거른다
    connector: (c, id) => {
      if (id && dbRun(id)) return false
      if (!aiMod || !id) return true
      const project = termProject(id)
      const thread = id.startsWith('agent-') ? agents.threadOf(id.slice(6)) : undefined
      if (thread && agentThreads.pluginsOf(project, thread)?.mcpOff?.includes(c)) return false
      return aiMod.connectorOk(project, c)
    },
    // 업무가 쓰는 플러그인만(기본 업무가 고른 것 + 그 업무가 고른 것, 작업 탭 실행이면 그 대화가 더하고 뺀 것까지)
    // 꺼 둔 플러그인의 도구는 어디에도 열지 않는다(터미널을 모를 때도: 상태의 도구 수가 터미널이 받는 수와 맞게)
    plugin: (pid, id) => {
      if (id && dbRun(id)) return true
      const all = plugins.list().filter((p) => p.active).map((p) => p.id)
      if (!aiMod || !id) return all.includes(pid)
      const project = termProject(id)
      const list = aiMod.projectPluginIds(project, all)
      const thread = id.startsWith('agent-') ? agents.threadOf(id.slice(6)) : undefined
      return (thread ? threadPlugins(list, all, agentThreads.pluginsOf(project, thread)) : list).includes(pid)
    },
    // 계획만 모드의 작업 탭 실행: 바꾸는 일은 막는다
    planOnly: (id) => id.startsWith('agent-') && agents.modeOf(id.slice(6)) === 'plan',
    // 터미널의 에이전트: 그 업무의 지침과 팀 지침, 내 지시문. 작업 탭 실행은 지침을 파일로 따로 받는다
    instructions: (id) => (id.startsWith('agent-') ? '' : (aiMod?.terminalInstructions(term.dirOf(id), term.channelOf(id)) ?? '')),
    record: (e) =>
      aiHistory.add({
        via: e.term.startsWith('agent-') ? 'run' : 'term',
        command: e.command,
        title: e.title,
        approval: e.approval,
        ok: e.ok,
        ...(e.code ? { code: e.code } : {}),
        ...(e.link ? { link: e.link } : {}),
        ...(e.term.startsWith('agent-') ? { run: e.term.slice(6, 26) } : {}),
        ...(e.change ? { change: e.change } : {}),
      }),
    changes: {
      before: (command, args) => aiChanges.before(command, args),
      after: async (e) => {
        const run = e.term.startsWith('agent-') ? e.term.slice(6, 26) : undefined
        return aiChanges.after({ via: run ? 'run' : 'term', ...(run ? { run } : {}), command: e.command, title: e.title, args: e.args, value: e.value, before: e.before as ChangeBefore | undefined, ...(e.link ? { link: e.link } : {}) })
      },
    },
  })
  try {
    await mcp.start()
  } catch (e) {
    // 서버가 기록했다(MCP-0001). 터미널은 AI 연결 없이 쓴다
    bus.emit({ name: 'error.reported', error: (e as AppError).serialize() })
  }
  // KRILLSPACE_TERM_TIMES="멈춤,작업,길이"(밀리초): 시험용. 터미널 상태를 정하는 시간을 줄인다
  const termTimes = (text: string | undefined) => {
    const [quietMs, busyAfterMs, longMs] = (text ?? '').split(',').map(Number)
    return [quietMs, busyAfterMs, longMs].every((n) => Number.isInteger(n) && n >= 50) ? { quietMs, busyAfterMs, longMs } : undefined
  }
  const defaultShell = process.platform === 'win32' ? 'powershell.exe' : process.env['SHELL'] || '/bin/zsh'
  /** 설정에서 고른 셸. 고른 파일이 없어졌으면 기본 셸 */
  const userShell = () => (settings.shell && isRunnable(settings.shell, process.platform) ? settings.shell : defaultShell)
  // 앱의 터미널에서 친 claude를 앱에 잇는 파일들(앱 데이터 폴더의 agent-link). 쓰지 못하면 터미널은 그대로 열고 잇지만 않는다
  let agentLink: LinkFiles | undefined
  /**
   * 그 터미널의 업무가 앱에 보관하는 설정을 claude에 넣어 줄 환경 변수(ai/own.ts): 스킬 등이 든 저장소의 자리와,
   * 연결할 MCP 서버가 있으면 앱의 연결 설정에 그 서버를 합친 터미널마다의 파일. 터미널이 뜰 때의 폴더로 업무를 정한다.
   */
  const termOwn = (id: string, cwd: string | undefined, link: LinkFiles): Record<string, string> => {
    try {
      const own = aiMod?.terminalOwn(cwd)
      if (!own) return {}
      const out: Record<string, string> = { [ENV_PLUGIN_ALL]: own.pluginAll, ...(own.plugin ? { [ENV_PLUGIN]: own.plugin } : {}) }
      own.plugins.slice(0, ENV_PLUGIN_EXTRA.length).forEach((dir, i) => (out[ENV_PLUGIN_EXTRA[i]] = dir))
      if (Object.keys(own.mcp).length) {
        const dir = join(dirname(link.config), 'terms')
        mkdirSync(dir, { recursive: true })
        const file = join(dir, `${id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
        const base = JSON.parse(readFileSync(link.config, 'utf8')) as { mcpServers: Record<string, unknown> }
        // 업무의 서버를 먼저 넣고 앱의 서버를 뒤에 넣는다(같은 이름으로 앱인 척하지 못한다). 서버 설정에 키가 들 수 있어 이 사용자만 읽게 둔다
        writeFileSync(file, JSON.stringify({ mcpServers: { ...own.mcp, ...base.mcpServers } }), { mode: 0o600 })
        out[ENV_CONFIG] = file
      }
      return out
    } catch {
      return {}
    }
  }
  try {
    agentLink = writeLink(join(dataDir, 'agent-link'))
  } catch (e) {
    logger.module('mcp').warn('ai.link.failed', { code: 'MCP-0015', reason: 'write', cause: describeCause(e) })
  }
  // 터미널마다 돌고 있는 claude 대화의 ID를 셸이 적는 곳. 지난번 것은 끌 때 터미널 배치에 옮겨 두었으므로 비우고 시작한다
  const claudeMarks = join(dataDir, 'agent-link', 'claude')
  try {
    rmSync(claudeMarks, { recursive: true, force: true })
    mkdirSync(claudeMarks, { recursive: true })
  } catch (e) {
    logger.module('mcp').warn('ai.link.failed', { code: 'MCP-0015', reason: 'marks', cause: describeCause(e) })
  }
  // 예전 판이 노트 폴더·AI 작업 폴더의 .mcp.json에 넣은 이 앱의 항목은 뺀다(다른 서버는 그대로)
  const unlinkOld = () => {
    for (const dir of new Set([vaultDir(), ...noteRoots().map((r) => r.dir), ...aiConfig.folderPaths()])) unlinkConfig(dir, logger.module('mcp'))
  }
  unlinkOld()
  const term = new TermManager({
    spawn: await loadPty(logger.module('term')),
    bus,
    log: logger.module('term'),
    // KRILLSPACE_SHELL: 시험과 개발용. 사용자의 셸 설정에 기대지 않게 한다
    // 설정에서 고른 셸은 다음에 여는 터미널부터 쓴다. 고른 파일이 없어졌으면 기본 셸로 연다
    shell: () => {
      const file = process.env['KRILLSPACE_SHELL'] ?? userShell()
      const name = file.toLowerCase()
      const args = process.env['KRILLSPACE_SHELL'] ? [] : name.endsWith('powershell.exe') || name.endsWith('pwsh.exe') ? ['-NoLogo'] : process.platform === 'win32' ? [] : ['-l']
      // 이 터미널에서 친 claude가 앱에 저절로 연결되게 셸이 처음 읽는 곳에 claude 함수를 더한다(mcp/link.ts)
      if (!agentLink) return { file, args }
      return { file, args: linkShell(file, args, agentLink).args }
    },
    cwd: () => store.vaultDir,
    fallbackCwd: app.getPath('home'),
    exists: existsSync,
    env: (id, cwd) => ({ ...shellEnv(id, mcp), ...(agentLink ? { [ENV_CONFIG]: agentLink.config, [ENV_MARK]: join(claudeMarks, id), ...linkShell(process.env['KRILLSPACE_SHELL'] ?? userShell(), [], agentLink).env, ...termOwn(id, cwd, agentLink) } : {}) }),
    claudeOf: (id) => {
      try {
        return readFileSync(join(claudeMarks, id), 'utf8').trim().slice(0, 64)
      } catch {
        return undefined // 그 터미널에서 claude가 돌고 있지 않다
      }
    },
    onEnd: (id) => {
      mcp.revoke(id)
      rmSync(join(claudeMarks, id), { force: true })
    },
    activity: termTimes(process.env['KRILLSPACE_TERM_TIMES']),
    // 다시 켰을 때 되살릴 탭과 배치(이 기기에만 둠)
    saved: new JsonFile<SavedTerms>(join(dataDir, 'terminals.json'), () => ({ v: 1, tabs: [] }), log),
    restore: () => settings.termRestore !== false,
  })
  registerTerm(term, commands, links, {
    bus,
    clipboardText: () => clipboard.readText(),
    pickFolder: async () => {
      const r = await dialog.showOpenDialog(win!, { title: t('Folder to open terminal in'), properties: ['openDirectory'] })
      return r.canceled ? undefined : r.filePaths[0]
    },
    channelDir: (ws, channel) => {
      if (!aiMod) throw new AppError('CHAT-0004', { ws: ws.slice(0, 16) })
      return aiMod.channelDir(ws, channel)
    },
  })
  registerAi({ server: mcp, approvals, allow, projects: () => aiMod?.projectNames(), log: logger.module('mcp') }, commands)

  // 뒤에서 도는 에이전트(작업 탭의 질문·맡긴 일). 로그인 셸을 거쳐 띄운다(Finder에서 띄운 앱에는 사용자의 PATH가 없다)
  const agentShell = () => process.env['KRILLSPACE_SHELL'] ?? userShell()
  const agentSpawn = (l: AgentLaunch) =>
    process.platform !== 'win32'
      ? spawn(agentShell(), ['-l', '-c', 'exec "$0" "$@"', ...l.words, ...l.args], { env: l.env, cwd: l.cwd, stdio: ['pipe', 'pipe', 'pipe'] })
      : winAgent(l)
  // 업무 대화(AI 탭 입력 칸의 말과 답). AI 기록처럼 잠가 둔다
  // 대화가 정한 AI의 명령(정하지 않았으면 설정의 것). KRILLSPACE_AGENT_BIN: 시험이 두 AI를 가짜로 바꿀 때 쓰는 폴더
  const agentCommand = (agent?: AgentKind): string => {
    const command = commandFor(agentCommandOf(settings), agent)
    const bin = process.env['KRILLSPACE_AGENT_BIN']
    return bin && command === agent ? `${bin}/${agent}${process.platform === 'win32' ? '.cmd' : ''}` : command
  }
  const agentThreads = new AgentThreads({ file: new JsonFile<ThreadsFile>(join(dataDir, 'agent-threads.json'), () => ({ v: 1 }), log), secrets: aiSecrets, log: logger.module('agent'), changed: (project) => bus.emit({ name: 'agent.threads', project }), limit: () => threadLimitOf(settings), agent: () => agentKindOf(agentCommandOf(settings)) })
  // DB 화면 옆 AI 칸의 대화(데이터 소스마다). 작업 탭의 대화 목록에는 보이지 않게 따로 둔다
  const dbThreads = new AgentThreads({ file: new JsonFile<ThreadsFile>(join(dataDir, 'db-threads.json'), () => ({ v: 1 }), log), secrets: aiSecrets, log: logger.module('db'), agent: () => agentKindOf(agentCommandOf(settings)) })
  // 보고 있지 않을 때 대화의 답이 끝나면 알린다(알림 함수가 생긴 뒤에 정한다)
  let answered: ((run: AgentRun) => void) | undefined
  /** 폰 알림(mobile/gateway.ts가 뜬 뒤에 정해진다) */
  let phoneNotify: ((n: PushNote) => void) | undefined
  const agents = new AgentRunner({
    command: agentCommand,
    limit: () => agentLimitOf(settings),
    spawn: (l) => agentSpawn(l),
    mcp: (run) => (mcp.url ? { url: mcp.url, token: mcp.issueToken(`agent-${run}`) } : undefined),
    // 프로세스가 끝났을 때만 온다(답이 온 뒤에도 일이 이어질 수 있다): 그때 늘 묻기도 푼다
    revoke: (run) => (guardedRuns.delete(run), mcp.revoke(`agent-${run}`)),
    env: () => baseEnv(),
    cwd: () => store.vaultDir,
    tmpDir: join(dataDir, 'agent-runs'),
    log: logger.module('agent'),
    changed: (run) => {
      agentThreads.record(run)
      dbThreads.record(run)
      // 끝났을 때만 어느 업무의 대화인지 덧붙인다(화면의 알림이 그 대화를 열 수 있게)
      const at = run.state !== 'running' && run.thread ? agentThreads.where(run.thread) : undefined
      bus.emit({ name: 'agent.changed', run, ...(at ? { project: at.project } : {}) })
      // 끝난 실행 하나를 AI 기록에 남긴다
      // 답 뒤에 일이 이어졌다: 다시 끝나면 그때 또 알린다(AI 기록은 한 번만)
      if (run.state === 'running') recordedRuns.delete(run.id)
      if (run.state !== 'running' && !recordedRuns.has(run.id)) {
        recordedRuns.add(run.id)
        if (run.thread) answered?.(run)
        if (historyRuns.has(run.id)) return
        historyRuns.add(run.id)
        aiHistory.add({ via: 'run', command: 'agent.run', title: run.title, approval: 'none', ok: run.state === 'done', ...(run.error ? { code: run.error.code } : {}), run: run.id })
      }
    },
  })
  const recordedRuns = new Set<string>()
  const historyRuns = new Set<string>()
  // 예약: 정한 때에 앱이 맡긴다. 결과는 그 업무의 대화로 남는다(예약마다 대화 하나, 차례마다 새로 시작)
  const agentSchedules = new AgentSchedules({
    file: new JsonFile<AiConfigFile>(join(dataDir, 'agent-schedules.json'), () => ({ v: 1 }), log),
    secrets: aiSecrets,
    log: logger.module('agent'),
    changed: () => bus.emit({ name: 'agent.schedules' }),
    ready: () => !!aiMod,
    projectOk: (id) => (aiMod ? aiMod.projectNames().has(id) : id === 'default'),
    aiAllowed: (ws) => sync.workspaces.get(ws)?.meta.aiAccess === true,
    start: (s, x) => {
      let o = aiMod?.prepare({ project: s.project, ...(x.ws ? { ws: x.ws, channel: x.channel } : {}) }) ?? {}
      // 남이 쓴 글을 읽고 도는 실행: 파일은 읽기까지만, 앱의 MCP 서버만
      if (x.guarded) o = { ...o, access: o.access === 'app' || !o.access ? 'app' : 'read', mcpServers: [], strictMcp: true, ownMcp: undefined }
      const begin = (target: string) => agentThreads.begin(o.projectId ?? 'default', o.cwd ?? '', x.ask, target, { fresh: true })
      let b: ReturnType<typeof begin>
      try {
        b = begin(x.thread ?? 'new')
      } catch (e) {
        // 그 대화가 지워졌으면 새로 만든다
        if (!(e instanceof AppError && e.code === 'AGENT-0004' && x.thread)) throw e
        b = begin('new')
      }
      // 예약의 모드(사용자가 만든 시간·간격 예약만. 조심해서 도는 실행에는 오지 않는다)
      const run = agents.start('task', x.prompt, s.name, newOpId(), { ...o, thread: b.thread, ask: x.ask, ...(b.agent ? { agent: b.agent } : {}), ...(x.mode ? { mode: x.mode } : {}) })
      if (x.guarded) guardedRuns.add(run.id)
      agentThreads.record(run)
      return run
    },
  })
  registerSchedules(commands, agentSchedules)
  bus.on('calendar.reminder', (e) => agentSchedules.onReminder(e.reminder))
  // 맡길 때 붙이는 파일(앱 데이터 폴더). 오래된 것은 켤 때 지운다
  const agentAttachments = new AgentAttachments({ dir: join(dataDir, 'agent-attach'), log: logger.module('agent') })
  agentAttachments.prune()
  const agentModels = new AgentModels({ command: agentCommand, spawn: agentSpawn, env: () => baseEnv(), cwd: () => store.vaultDir })
  registerAgent(
    commands,
    agents,
    (a) => aiMod?.prepare(a) ?? {},
    async (agent) => {
      const r = await checkAgent({ command: () => agentCommand(agent), spawn: agentSpawn, env: () => baseEnv(), cwd: () => store.vaultDir })
      logger.module('agent').info('agent.checked', { claude: r.claude, codex: !!r.codex, found: r.found, loggedIn: r.loggedIn ?? null })
      return r.claude || r.codex || !r.found ? { ...r, install: installCommand(process.platform, userShell(), !!r.codex) } : r
    },
    agentThreads,
    {
      attachments: agentAttachments,
      pickFiles: async () => {
        const r = await dialog.showOpenDialog(win!, { title: t('Files to hand to the AI'), properties: ['openFile', 'multiSelections'] })
        return r.canceled ? [] : r.filePaths
      },
      filePath: async (id) => (await files.locate(id, (name) => fileSearch.findByName(name))).entry.path,
    },
    (agent) => agentModels.list(agent),
    (project, agent) => (agent === agentKindOf(agentCommandOf(settings)) ? aiConfig.project(project).model : undefined),
  )

  // ---- 더한 MCP 서버(5단계) ----
  // 사용자가 설정 창에서 더한 MCP 서버의 도구를 명령으로 등록한다. 명령이 더해지거나 빠지면 AI에게 도구 목록이 바뀌었다고 알린다
  commands.watch(() => mcp.toolsChanged())
  const connectors = new ConnectorManager({
    commands,
    bus,
    log: logger.module('connector'),
    file: new JsonFile<ConnectorsFile>(join(dataDir, 'connectors.json'), () => ({ v: 1, connectors: [] }), log),
    secrets: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (text) => safeStorage.encryptString(text).toString('base64'),
      decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
    },
    // stdio 서버는 로그인 셸을 거쳐 띄운다(Finder에서 띄운 앱에는 사용자의 PATH가 없다)
    shell: () => (process.platform === 'win32' ? undefined : { file: process.env['KRILLSPACE_SHELL'] ?? userShell(), args: ['-l'] }),
    env: () => baseEnv(),
    platform: process.platform,
    oauth: new ConnectorOAuth({
      // KRILLSPACE_E2E_BROWSER=fetch: 시험(e2e)에서 브라우저 대신 이 컴퓨터 안의 로그인 주소를 바로 읽는다(넘겨주기를 따라 되돌아올 주소까지)
      openExternal: async (url) => {
        if (process.env['KRILLSPACE_E2E_BROWSER'] === 'fetch' && new URL(url).hostname === '127.0.0.1') return void (await fetch(url).then((r) => r.body?.cancel()))
        await shell.openExternal(url)
      },
    }),
  })
  // DB 플러그인: 데이터 소스와 연결은 앱 본체에, 화면은 기본 제공 플러그인 db에(db/module.ts)
  const dbLog = logger.module('db')
  let dbSessions: DbSessions | undefined
  const dbSources = new DbSources({
    file: new JsonFile<DbSourcesFile>(join(dataDir, 'db-sources.json'), () => ({ v: 1, sources: [] }), dbLog),
    secrets: aiSecrets,
    log: dbLog,
    changed: (id) => dbSessions?.closeSource(id),
  })
  dbSessions = new DbSessions({ sources: dbSources, log: dbLog })
  // DB 화면 옆 AI 칸에서 시작한 실행은 그 데이터 소스만 쓴다(agents는 아래에서 생긴다. 부를 때는 이미 있다)
  registerDb({ sources: dbSources, sessions: dbSessions, log: dbLog, scopeOf: (term) => (term.startsWith('agent-') ? agents.dbSourceOf(term.slice(6)) : undefined), projectOf: (term) => termProject(term) }, commands)
  app.on('will-quit', () => dbSessions?.closeAll())
  registerDbChat({ sources: dbSources, runner: agents, threads: dbThreads, work: agentThreads }, commands)
  registerConnectors(connectors, commands, {
    log: logger.module('connector'),
    // AI가 채운 초안: 앱 창의 설정 > MCP 서버 양식으로 연다(저장은 사용자가 한다)
    draft: (draft) => {
      if (!win) createWindow()
      const w = win!
      const send = () => bus.emit({ name: 'connector.draft', draft })
      if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send)
      else send()
      if (w.isMinimized()) w.restore()
      w.show()
    },
  })
  connectors.start()

  // ---- 플러그인(5단계) ----
  // 화면 플러그인은 앱 화면의 격리 프레임에서, 코드 플러그인은 숨은 샌드박스 창에서 돈다. 둘 다 허락한 권한 안의 명령만 부른다
  const pluginLog = logger.module('plugin')
  const pluginSecrets = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (text: string) => safeStorage.encryptString(text).toString('base64'),
    decrypt: (b64: string) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
  }
  const pluginStore = new PluginStore(join(dataDir, 'plugin-data'), pluginSecrets, pluginLog)
  const pluginAuth = new PluginAuth({
    store: pluginStore,
    log: pluginLog,
    allowUrl: (url, granted) => allowUrl(url, granted),
    // 브라우저를 열기 전에 묻는다. 플러그인 이름은 플러그인이 정한 글이므로 따옴표 안에 글자로만 보인다
    confirm: async ({ pluginName, host }) => {
      const r = await dialog.showMessageBox(win!, {
        type: 'question',
        buttons: [t('Sign in with browser'), t('Cancel')],
        defaultId: 0,
        cancelId: 1,
        message: t('Plugin "{name}" wants to sign in', { name: pluginName.slice(0, 60) }),
        detail: t(
          'Opens the {host} sign-in page in your browser. Once you sign in, this plugin can access that account within the scope you allow. The token is locked on this device and never given to the plugin.',
          { host },
        ),
      })
      return r.response === 0
    },
    openExternal: (url) => shell.openExternal(url),
  })
  const pluginNet = new PluginNet({ log: pluginLog })
  // 로그인이 유지되는 앱의 브라우저로 웹 페이지의 글을 읽는다(browser: 권한, 읽기만). 로그인 창을 열기 전에 묻는다
  const appWeb = new ElectronWeb({ preloadDir: join(__dirname, '../preload') })
  // 앱 브라우저 조작: AI는 사이트마다 승인받고(web.view·web.act·web.shot), 플러그인은 browser-control: 권한으로
  const webControl = new WebControl({ driver: new ElectronWebDriver(appWeb), log: logger.module('web'), forget: () => approvals.forget('web:') })
  const pluginWeb = new PluginBrowser({
    log: pluginLog,
    loader: appWeb,
    control: webControl,
    workDir: (project, plugin) => {
      if (!aiMod?.projectNames().has(project)) throw new AppError('PLUGIN-0052', { reason: 'project' })
      const all = plugins.list().filter((p) => p.active).map((p) => p.id)
      if (!aiMod.projectPluginIds(project, all).includes(plugin)) throw new AppError('PLUGIN-0052', { reason: 'unused', plugin })
      return aiMod.workDir(project)
    },
    // 시험에서만: http://127.0.0.1(권한은 https로 적은 것)
    allowLoopback: process.env['KRILLSPACE_E2E_WEB_LOOPBACK'] === '1',
    confirm: async ({ pluginName, host }) => {
      const r = await dialog.showMessageBox(win!, {
        type: 'question',
        buttons: [t('Open sign-in window'), t('Cancel')],
        defaultId: 0,
        cancelId: 1,
        message: t('Plugin "{name}" needs you to sign in to {host}', { name: pluginName.slice(0, 60), host }),
        detail: t(
          'Opens {host} in an app window. Sign in there and close the window when done; the app remembers the sign-in on this device. The plugin can only read the text of pages it is allowed to, and never gets your password or cookies.',
          { host },
        ),
      })
      return r.response === 0
    },
  })
  // 앱 브라우저로 주소 열기: 채널의 링크 탭("앱 브라우저로 열기"), 그리고 AI(플러그인이 사이트를 못 읽을 때 사용자가 로그인하게).
  // 보이는 창을 열 뿐 앱의 자료는 바꾸지 않으므로 readOnly. 페이지의 글은 돌려주지 않는다
  commands.register({
    id: 'web.open',
    title: 'Open an address in the app browser',
    help: 'Open an http(s) address in the app browser for the user to see (sign-ins persist there). Does not return the page: to read it, call web_view with the url instead. When a plugin needs a sign-in (PLUGIN-0050) or could not read in time (PLUGIN-0051 timeout), open that address, let the user sign in or check it, and ask them to tell you when to try again. Never sign in for them.',
    module: 'web',
    readOnly: true,
    args: z.object({ url: z.string().min(1).max(2000) }),
    run: (a, ctx) => pluginWeb.openUrl(a.url, ctx.source === 'ui' ? 'link' : 'ai'),
  })
  /** 그 터미널(또는 작업 탭 실행 agent-<run>)이 일하는 폴더들 */
  const foldersOf = (who?: string): string[] => {
    if (!who) return []
    if (who.startsWith('agent-')) {
      // 지난 실행(앱을 다시 켠 뒤)은 그 대화가 돌던 폴더로, 그것도 모르면 노트 폴더로
      const d = agents.dirOf(who.slice(6)) ?? agentThreads.dirOfRun(who.slice(6))
      return [d || vaultDir()]
    }
    const l = term.foldersOf(who)
    return l.length ? l : [vaultDir()]
  }
  registerWebControl(commands, {
    control: webControl,
    session: (id) => aiSession(id),
    folder: (id) => foldersOf(id).find(isDir) ?? vaultDir(),
  })
  // 이 기기에서 믿는 플러그인 제작자. OS 키 저장소로 잠가 둔다(터미널의 AI가 파일을 고쳐 아무 키나 믿게 하지 못하게)
  const pluginTrust = new DeviceTrust({ file: new JsonFile<TrustFile>(join(dataDir, 'plugin-trust.json'), () => ({ v: 1 }), log), secrets: pluginSecrets, log: pluginLog })
  // 워크스페이스 관리자가 정한 플러그인 정책. 동기화 관리자를 만든 뒤에 붙인다(아래)
  let pluginPolicies: PluginPolicies | undefined
  const plugins: PluginManager = new PluginManager({
    commands,
    bus,
    log: logger.module('plugin'),
    dir: join(dataDir, 'plugins'),
    file: new JsonFile<PluginsFile>(join(dataDir, 'plugins.json'), () => ({ v: 1, plugins: [] }), log),
    devMode: () => settings.pluginDev === true,
    makeHost: (spec, cb) => makeElectronHost(plugins, join(__dirname, '../preload'))(spec, cb),
    // AI가 부른 플러그인 명령: 그 AI의 업무를 처리 함수에 알려 준다
    projectOf: (term) => termProject(term),
    builtinDir: join(__dirname, '../../resources/plugins'),
    api: { store: pluginStore, auth: pluginAuth, net: pluginNet, web: pluginWeb },
    trust: { device: pluginTrust, policies: () => pluginPolicies?.list() ?? [] },
    // AI 예약: 플러그인은 schedules.read·write 권한으로 읽고, 자기가 만든 것만 고친다(언제나 조심 실행)
    schedules: agentSchedules,
    // 다른 플러그인이 내놓은 데이터(아래 pluginData. 부를 때는 이미 만들어져 있다)
    data: {
      sources: (c) => pluginData.sources(c),
      searchFor: (c, plugin, name, query, limit) => pluginData.searchFor(c, plugin, name, query, limit),
      readFor: (c, plugin, name, id) => pluginData.readFor(c, plugin, name, id),
    },
    // 플러그인이 다른 플러그인의 쓰기 도구(예: 체크한 프로시저 실행)를 부름: AI처럼 매번 묻는다. 이름은 플러그인이 정한 글이라 따옴표 안에 글자로만
    confirm: async (p, def) => {
      const r = await dialog.showMessageBox(win!, {
        type: 'warning',
        buttons: [t('Allow'), t('Deny')],
        defaultId: 1,
        cancelId: 1,
        message: t('Plugin "{name}" wants to run: {title}', { name: p.name.slice(0, 60), title: t(def.title) }),
        detail: def.target ? def.target.slice(0, 600) : '',
      })
      pluginLog.info('plugin.confirm', { plugin: p.id, command: def.id, allowed: r.response === 0 })
      if (r.response !== 0) throw new AppError('MCP-0009', { command: def.id, plugin: p.id })
    },
  })
  // 플러그인이 내놓는 데이터(plugin.json의 data): 통합 검색(작업 탭의 @, 노트의 링크 넣기)에 붙이고, 링크를 누르면 내용을 읽어 보여 준다
  const pluginData = new PluginData({ plugins: () => plugins.list(), commands, log: logger.module('plugin') })
  search.registerProvider(pluginData)
  commands.register({
    id: 'plugin.dataOpen',
    title: 'Open plugin data',
    module: 'plugin',
    readOnly: true,
    uiOnly: true,
    args: z.object({ link: z.string().max(1000) }),
    run: (a) => pluginData.open(a.link),
  })
  protocol.handle(PLUGIN_SCHEME, (req) => {
    try {
      const r = plugins.serve(req.url)
      return new Response(typeof r.body === 'string' ? r.body : new Uint8Array(r.body), { status: r.status, headers: r.headers })
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('PLUGIN-0012', {}, e)
      logger.module('plugin').warn('plugin.asset.blocked', { code: err.code, ...err.context })
      return new Response(null, { status: 404 })
    }
  })
  registerPlugins(plugins, commands, {
    trust: pluginTrust,
    policies: () => pluginPolicies,
    pickFolder: async () => {
      const r = await dialog.showOpenDialog(win!, { title: t('Choose plugin folder'), properties: ['openDirectory'] })
      return r.canceled ? undefined : r.filePaths[0]
    },
  })
  plugins.start()
  // 클라우드 파일(Google Drive, OneDrive): 파일 출처 플러그인의 검색을 통합 검색에 붙인다(화면의 검색만)
  search.registerProvider(new CloudFiles({ plugins: () => plugins.list(), commands, log: logger.module('plugin') }))
  registerTasks(commands, {
    plugins: () => plugins.list(),
    file: new JsonFile<TasksFile>(join(dataDir, 'tasks.json'), () => ({ v: 1, sources: {} }), log),
    local: tasksLocalFile,
    log: logger.module('tasks'),
    changed: () => bus.emit({ name: 'tasks.changed' }),
  })
  // 회의 중(일정에 따라): 채팅 알림을 모아 두었다가 끝나면 한 번 알리고, 멤버에게 회의 중으로 보인다(일정 이름은 보내지 않는다)
  // KRILLSPACE_MEETING=1: 시험용. 일정과 상관없이 회의 중으로 둔다(0이면 회의 중이 아니다)
  const meeting = { busy: undefined as CalendarBusy | undefined, held: 0, link: undefined as string | undefined, forcedUnhold: false }
  const meetingForced = process.env['KRILLSPACE_MEETING']
  const busyNow = (): CalendarBusy | undefined => {
    if (meetingForced === undefined) return meeting.busy
    if (meetingForced !== '1') return undefined
    const until = new Date(Date.now() + 3600_000).toISOString()
    return { until, count: 1, ...(meeting.forcedUnhold ? {} : { holdUntil: until }) }
  }
  /** 지금 채팅 알림을 모아 두는가: 설정에서 켰고, 알림을 막는 일정을 하는 중 */
  const holdingNow = () => settings.meetingHold !== false && !!busyNow()?.holdUntil
  const meetingStatus = (): MeetingStatus => ({ busy: !!busyNow(), holding: holdingNow(), until: busyNow()?.until, held: meeting.held })
  const meetingChanged = () => bus.emit({ name: 'meeting.changed', status: meetingStatus() })
  const releaseHeld = () => {
    if (meeting.held === 0) return
    logger.module('chat').info('meeting.held', { count: meeting.held })
    notifier?.({ title: t('Your event is over'), body: t('{count} notifications came in during the event.', { count: meeting.held }), link: meeting.link ?? 'krillspace://chat' })
    meeting.held = 0
    meeting.link = undefined
  }
  commands.register({
    id: 'meeting.status',
    title: 'Busy status',
    module: 'calendar',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    help: '지금 일정에 따라 회의 중인지, 회의 동안 모아 둔 채팅 알림 수.',
    args: z.object({}),
    run: meetingStatus,
  })
  commands.register({
    id: 'meeting.release',
    title: 'Show held notifications now',
    module: 'calendar',
    readOnly: true,
    uiOnly: true,
    help: '회의 동안 모아 둔 채팅 알림을 지금 한 번에 알린다.',
    args: z.object({}),
    run: () => {
      releaseHeld()
      meetingChanged()
      return meetingStatus()
    },
  })
  commands.register({
    id: 'meeting.unhold',
    title: 'Stop holding notifications for this event',
    module: 'calendar',
    readOnly: false,
    uiOnly: true,
    help: '지금 하는 일정들 동안은 채팅 알림을 막지 않게 하고, 모아 둔 알림을 지금 알린다. 다음 회의는 그대로 막는다.',
    args: z.object({}),
    run: async () => {
      if (meetingForced === '1') meeting.forcedUnhold = true
      else await calendar.unholdNow()
      releaseHeld()
      meetingChanged()
      return meetingStatus()
    },
  })
  const calendar = registerCalendar(commands, {
    plugins: () => plugins.list(),
    file: calendarFile,
    log: logger.module('calendar'),
    changed: () => bus.emit({ name: 'calendar.changed' }),
    local: calendarLocalFile,
    // 일정 알림: 앱 안의 알림 칸(닫을 때까지 남음)과, 창을 보고 있지 않으면 시스템 알림
    remind: (r) => {
      bus.emit({ name: 'calendar.reminder', reminder: r })
      notifier?.({ title: r.title || t('(Untitled)'), body: [reminderWhen(r.start, r.allDay, Date.now()), r.location].filter(Boolean).join(' · '), link: r.link })
    },
    tickMs: Number(process.env['KRILLSPACE_CAL_TICK_MS']) || undefined,
    watchBusy: () => settings.meetingHold !== false || settings.meetingShare !== false,
    // 일정과 업무를 잇는 태그는 노트 폴더 안에(업무 AI 설정과 같은 자리)
    tags: new EventTags(() => (store.vaultDir ? tagsPath(store.vaultDir) : undefined)),
    projectExists: (id) => !!aiMod?.projectNames().has(id),
    // 업무 대화(작업 탭 실행·업무 폴더의 터미널)의 AI가 만든 일정은 그 업무에 붙인다
    callerProject: (ctx) => (ctx.source === 'ai' && ctx.term ? termProject(ctx.term) : undefined),
    busyChanged: (b) => {
      const ended = !!meeting.busy && !b
      const started = !meeting.busy && !!b
      const holdEnded = !!meeting.busy?.holdUntil && !b?.holdUntil
      meeting.busy = b
      if (ended || holdEnded) releaseHeld()
      if (ended || started) sync.beacons.refresh()
      meetingChanged()
    },
  })
  // 셸이 다 끝난 뒤에 종료한다. 끝났다는 알림이 앱 정리 도중에 오면 프로세스가 abort로 죽는다(term.shutdown의 설명)
  let termsDown = false
  app.on('will-quit', (e) => {
    agents.dispose()
    calendar.stop()
    approvals.dispose()
    connectors.shutdown()
    plugins.shutdown()
    void mcp.stop()
    if (termsDown || term.liveCount === 0) return
    e.preventDefault()
    void term.shutdown().finally(() => {
      termsDown = true
      app.quit()
    })
  })

  registerSettings(commands, {
    data: settings,
    save: () => settingsFile.write(settings),
    log,
    env: process.env,
    platform: process.platform,
    defaults: { scanRoots: defaultRoots, shell: defaultShell, syncPort: SYNC_PORT },
    vaultDir: () => store.vaultDir,
    shells: listShells,
    listening: () => sync.status().listening,
    pickFolder: async (title) => {
      const r = await dialog.showOpenDialog(win!, { title, properties: ['openDirectory'] })
      return r.canceled ? undefined : r.filePaths[0]
    },
    pickFile: async (title) => {
      const r = await dialog.showOpenDialog(win!, { title, properties: ['openFile'] })
      return r.canceled ? undefined : r.filePaths[0]
    },
    apply: (keys) => {
      if (keys.includes('theme')) {
        nativeTheme.themeSource = settings.theme ?? 'system'
        bus.emit({ name: 'theme.changed', theme: settings.theme ?? 'system' })
      }
      if (keys.includes('language')) {
        setLang(languageOf(settings, process.env))
        // 고치지 않은 안내 노트는 새 언어의 글로 바꾼다
        try {
          const count = guideToLang(store, join(__dirname, '../../resources'), PLUGIN_SPEC)
          if (count) log.info('app.guide.lang', { count })
        } catch (e) {
          log.warn('app.guide.lang', { code: e instanceof AppError ? e.code : undefined })
        }
      }
      if (keys.includes('language') || keys.includes('shortcuts') || keys.includes('globalKeys')) buildMenu(shortcutsOf(settings.keys, process.platform === 'darwin'), globalsOf(settings.globalKeys))
      if (keys.includes('pluginDev')) plugins.devChanged()
      if (keys.includes('autoUpdate')) {
        updater.schedule()
        bus.emit({ name: 'update.changed', status: updater.status() })
      }
      // 설정의 AI가 바뀌면 새 대화를 맡을 AI를 다시 읽게 한다
      if (keys.includes('agentCommand')) {
        agentThreads.resetNewAgent()
        bus.emit({ name: 'ai.changed', what: 'config' })
      }
      // 막은 기능의 도구는 에이전트의 목록에서도 빠진다
      if (keys.includes('aiTools')) mcp.toolsChanged()
      if (keys.includes('contentIndex')) {
        if (settings.contentIndex === false) content.clear()
        else void content.scan()
      }
      if (keys.includes('scanRoots')) {
        void content.scan()
        void nameIndex.build()
      }
      // 찾는 곳이 바뀌면 파일 탭·파일 찾기 창의 표시와 결과를 바로 바꾸게 알린다
      if (keys.includes('nameScope') || keys.includes('ownIndex') || keys.includes('scanRoots') || keys.includes('searchTool')) bus.emit({ name: 'file.scope.changed' })
      // 윈도우: 드라이브 전체를 색인할지가 바뀌면 색인할 곳도 바뀐다(같으면 refresh는 아무것도 하지 않는다)
      if (process.platform === 'win32' && (keys.includes('nameScope') || keys.includes('ownIndex'))) void nameIndex.refresh()
      // 워크스페이스 동기화는 아래에서 만든다. 설정을 바꾸는 것은 창이 뜬 뒤라 이미 있다
      if (keys.includes('rtc')) sync.setRtc(settings.rtc !== false)
      // 전역 단축키: 키나 전역 여부가 바뀌면 달라진 것만 다시 건다
      if (keys.includes('quickKey') || keys.includes('shortcuts') || keys.includes('globalKeys')) globalKeys?.apply(globalPlan(settings, process.env, process.platform === 'darwin'))
      if (keys.includes('meetingShare')) sync.beacons.refresh()
      if (keys.includes('meetingHold') || keys.includes('meetingShare')) void calendar.tick()
      if (keys.includes('meetingHold')) {
        if (settings.meetingHold === false) releaseHeld()
        meetingChanged()
      }
    },
    globalFailed: () => globalKeys?.failed() ?? [],
  })

  const identity = new Identity(join(dataDir, 'identity.json'), device, logger.module('identity'))
  registerIdentity(commands, () => identity)

  // 워크스페이스와 채팅. 받는 포트와 LAN 탐색은 워크스페이스가 하나라도 있을 때만 연다
  // KRILLSPACE_SYNC_HOST, KRILLSPACE_SYNC_PORT, KRILLSPACE_SYNC_LAN=0: 시험용. 이 컴퓨터 안에서만 연결하고 탐색을 끈다
  const syncPort = Number(process.env['KRILLSPACE_SYNC_PORT'] ?? settings.syncPort ?? SYNC_PORT)
  // KRILLSPACE_SNAP_EVERY: 시험용. 노트의 낱개 변경이 이만큼 쌓이면 스냅샷으로 압축한다(기본은 sync/workspace.ts의 SNAP_EVERY)
  const snapEvery = Number(process.env['KRILLSPACE_SNAP_EVERY'])
  // KRILLSPACE_FOLDER_POLL_MS: 시험용. 공유 폴더를 읽는 주기(기본은 sync/folder.ts의 FOLDER_POLL_MS)
  const folderPollMs = Number(process.env['KRILLSPACE_FOLDER_POLL_MS'])
  const sync = new SyncManager({
    root: dataLoc.root(),
    device: { publicKey: device.publicKey, sign: (d) => device.sign(d), boxPublicKey: device.boxPublicKey, dh: (p) => device.dh(p), storageKey: device.storageKey },
    me: () => {
      const b = identity.binding()
      return b && { user: b.user, bind: b.bind }
    },
    log: logger.module('sync'),
    transport: new TlsTransport({ host: process.env['KRILLSPACE_SYNC_HOST'], port: Number.isInteger(syncPort) && syncPort >= 0 && syncPort < 65536 ? syncPort : SYNC_PORT, log: logger.module('net') }),
    lan: process.env['KRILLSPACE_SYNC_LAN'] === '0' || (process.env['KRILLSPACE_SYNC_LAN'] === undefined && settings.lan === false) ? undefined : new LanDiscovery({ log: logger.module('net') }),
    versions: { protocol: [1, VERSIONS.protocol], format: [1, VERSIONS.format] },
    changed: (ws) => bus.emit({ name: 'ws.changed', ws }),
    // 시험에서는 이 컴퓨터를 실제로 쓰는지와 상관없이 정한 값을 쓴다(KRILLSPACE_IDLE_S)
    idleSeconds: () => (process.env['KRILLSPACE_IDLE_S'] !== undefined ? Number(process.env['KRILLSPACE_IDLE_S']) || 0 : powerMonitor.getSystemIdleTime()),
    meeting: () => settings.meetingShare !== false && !!busyNow(),
    presenceChanged: (ws, channel) => bus.emit({ name: 'chat.presence', ws, channel }),
    snapEvery: Number.isInteger(snapEvery) && snapEvery > 0 ? snapEvery : undefined,
    folderPollMs: Number.isInteger(folderPollMs) && folderPollMs >= 200 ? folderPollMs : undefined,
    // KRILLSPACE_RTC=0이면 WebRTC를 끈다. KRILLSPACE_RTC_BIND: 시험용. 연결 후보를 이 주소에서만 모은다(127.0.0.1)
    rtc: {
      enabled: process.env['KRILLSPACE_RTC'] === undefined ? settings.rtc !== false : process.env['KRILLSPACE_RTC'] !== '0',
      bindAddress: process.env['KRILLSPACE_RTC_BIND'] || undefined,
      mailboxPollMs: Number.isInteger(folderPollMs) && folderPollMs >= 200 ? folderPollMs : undefined,
    },
  })
  // 정책이 바뀌면(받거나, 멤버가 바뀌면) 플러그인을 다시 본다. 앱을 켤 때 기록을 읽으며 여러 번 오므로 모아서 한 번
  let trustTimer: NodeJS.Timeout | undefined
  pluginPolicies = new PluginPolicies({
    sync,
    log: pluginLog,
    changed: () => {
      clearTimeout(trustTimer)
      trustTimer = setTimeout(() => plugins.trustChanged(), 50)
    },
  })
  // 고정한 파일·노트·채널(이 기기에만)
  registerPins(commands, {
    file: pinsFile,
    log: logger.module('pin'),
    changed: () => bus.emit({ name: 'pins.changed' }),
  })
  // ---- 앱 업데이트(설정 > 일반) ----
  // 배포 정보(어느 GitHub 저장소의 Release인지)는 꾸린 앱에만 있다. 없으면(publish 없이 만든 빌드) 알아보지 않는다
  const updateFeed = (() => {
    if (!app.isPackaged) return undefined
    const file = join(process.resourcesPath, 'app-update.yml')
    return existsSync(file) ? feedOf(readFileSync(file, 'utf8')) : undefined
  })()
  // 시험: 꾸리지 않은 실행에서 정해 둔 버전이 배포된 것처럼(KRILLSPACE_UPDATE_FAKE=1.2.3 또는 1.2.3:notify)
  const updateFake = app.isPackaged ? null : /^(\d+\.\d+\.\d+)(?::(install|notify))?$/.exec(process.env['KRILLSPACE_UPDATE_FAKE'] ?? '')
  const updateOff: UpdateOffReason | undefined = process.env['KRILLSPACE_UPDATE'] === '0' ? 'env' : updateFake ? undefined : !app.isPackaged ? 'dev' : !updateFeed ? 'feed' : undefined
  // 설치까지 하는 곳은 윈도우에 설치 파일로 설치한 앱뿐이다(설치 폴더에 제거 프로그램이 있다). 압축을 풀어 쓰는 앱과 맥은 알리기만 한다
  const updateMode: UpdateMode = updateOff
    ? 'off'
    : updateFake
      ? ((updateFake[2] as UpdateMode | undefined) ?? 'install')
      : process.platform === 'win32' && existsSync(join(dirname(process.execPath), 'Uninstall Krillspace.exe'))
        ? 'install'
        : 'notify'
  const updater = new Updater({
    current: app.getVersion(),
    mode: updateMode,
    ...(updateOff ? { reason: updateOff } : {}),
    ...(updateOff ? {} : { engine: updateFake ? fakeEngine(updateFake[1]!) : electronEngine() }),
    auto: () => autoUpdateOf(settings, process.env),
    ...(updateFeed ? { openPage: () => shell.openExternal(releasePage(updateFeed)) } : updateFake ? { openPage: () => shell.openExternal('https://update.example/releases/latest') } : {}),
    // 트레이가 있는 윈도우에서는 창을 닫으면 숨기기만 한다. 설치하려고 끝낼 때는 닫히게 한다
    beforeInstall: () => {
      quitting = true
    },
    log: logger.module('update'),
    changed: (status) => bus.emit({ name: 'update.changed', status }),
  })
  registerUpdate(commands, updater)
  updater.schedule()
  app.on('will-quit', () => updater.stop())

  // 사용자가 지금 화면에서 보는 것(AI 도구 ui_current)
  // 설정 > 네트워크: 이 PC 방화벽에 앱의 들어오는 연결 허용 넣기·빼기(권한 창은 OS가 띄움)
  registerFirewall(
    commands,
    new Firewall({
      platform: process.platform,
      exe: process.execPath,
      packaged: app.isPackaged,
      exec: (file, args) =>
        new Promise((res) => {
          execFile(file, args, { timeout: 180_000, windowsHide: true }, (err, stdout, stderr) => {
            const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0
            res({ code, out: `${stdout}\n${stderr}` })
          })
        }),
      log: logger.module('net'),
    }),
  )
  // AI가 만든 결과를 화면에 보여 주기(ui.show), 터미널 글 속의 경로 열기(ui.openPath)
  registerShow(commands, {
    foldersOf,
    noteRoots: () => [vaultDir(), ...noteRoots().map((r) => r.dir)],
    fileId: (p) => files.handle(p),
    show: (req) => bus.emit({ name: 'ui.show', show: req }),
    keep: (who, items) => {
      const run = who.slice(6)
      // 다시 켠 뒤에도 열리게 파일 ID를 남긴다
      const thread = agents.threadOf(run)
      if (!thread || !agentThreads.where(thread) || !agents.addShows(run, items)) return false
      for (const x of items) if (x.kind === 'file') files.keep(parseLink(x.link).id)
      return true
    },
    titleOf: (link) => {
      try {
        return links.resolve(link).title
      } catch {
        return undefined // 이름을 모르는 링크. 화면이 종류로 보인다
      }
    },
    log: logger.module('ui'),
  })
  // 아티팩트: AI가 만든 웹 페이지·문서·순서도 등을 모아 두고 판을 쌓는다
  const artifacts = new ArtifactStore({ dir: join(dataDir, 'artifacts'), secrets: aiSecrets, log: logger.module('artifact'), changed: (e) => bus.emit({ name: 'artifact.changed', ...e }) })
  registerArtifacts(commands, links, artifacts, {
    from: (who) => {
      const run = who.startsWith('agent-') ? who.slice(6) : undefined
      const thread = run ? agentThreads.threadOfRun(run) : undefined
      return { project: termProject(who) ?? 'default', ...(run ? { run } : {}), ...(thread ? { thread } : {}) }
    },
    show: (e) => bus.emit({ name: 'ui.show', show: { kind: 'link', title: e.title, link: makeLink('artifact', e.id), ...(e.work ? { work: true as const } : {}) } }),
    saveFile: async (name, text) => {
      const opts = { defaultPath: join(app.getPath('documents'), name) }
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      if (r.canceled || !r.filePath) return false
      writeFileSync(r.filePath, text)
      return true
    },
  })
  registerCurrent(commands, {
    links,
    aiAccess: (ws) => sync.workspaces.get(ws)?.meta.aiAccess,
    aiHidden: (ws, ch) => !!sync.workspaces.get(ws)?.meta.aiHidden?.includes(ch),
  })
  registerSync(commands, sync, {
    pickFolder: async () => {
      const r = await dialog.showOpenDialog(win!, { title: t('Select shared folder'), properties: ['openDirectory', 'createDirectory'] })
      return r.canceled ? undefined : r.filePaths[0]
    },
  })
  // 띄운 시스템 알림을 붙잡아 둔다. 놓으면 Electron이 치우면서 누름 처리가 사라져, 윈도우 알림 센터에 남은 것을 눌러도 그 자리로 가지 않는다.
  // 누르면 놓는다. 맥은 닫혀도 놓는다(윈도우는 알림 센터로 들어갈 때도 close가 오므로 놓지 않는다). 오래된 것부터 최대 50개
  const heldNotes = new Set<Notification>()
  const hold = (note: Notification): Notification => {
    heldNotes.add(note)
    if (heldNotes.size > 50) heldNotes.delete(heldNotes.values().next().value!)
    note.on('click', () => heldNotes.delete(note))
    if (process.platform !== 'win32') note.on('close', () => heldNotes.delete(note))
    return note
  }
  // 시스템 알림: 창을 보고 있지 않을 때만 띄운다. KRILLSPACE_NOTIFY=0이면 띄우지 않는다(시험용)
  const notifier =
    process.env['KRILLSPACE_NOTIFY'] === '0'
      ? undefined
      : (n: { title: string; body: string; link: string }) => {
          // 설정에서 끄면 띄우지 않는다(앱 안의 알림과 배지는 그대로다)
          if (process.env['KRILLSPACE_NOTIFY'] === undefined && settings.notify === false) return
          // 창을 보고 있을 때만 앱 안의 알림으로 갈음한다. 최소화하거나 트레이로 숨긴 창은 포커스가 남아 있어도 보고 있지 않은 것이다(Windows)
          if (!Notification.isSupported() || (win && !win.isDestroyed() && win.isFocused() && win.isVisible() && !win.isMinimized())) return
          const note = hold(new Notification({ title: n.title, body: n.body }))
          note.on('click', () => {
            if (!win || win.isDestroyed()) return
            if (win.isMinimized()) win.restore()
            win.show()
            win.focus()
            bus.emit({ name: 'link.open', link: n.link })
          })
          note.show()
        }
  // 업무 대화의 답이 끝남: 앱 창도 빠른 질의 창도 보고 있지 않으면 알린다. 누르면 앱 창이 그 대화를 연다
  answered = (run) => {
    // 폰에도(알림을 켠 폰이 있으면). 사용자가 멈춘 것은 알리지 않는다
    const where = run.state !== 'stopped' && run.thread ? agentThreads.where(run.thread) : undefined
    if (where) phoneNotify?.({ title: run.state === 'done' ? t('The AI answered') : t('The AI stopped without an answer'), body: where.title, go: `work:${where.project}:${run.thread}` })
    if (process.env['KRILLSPACE_NOTIFY'] === '0' || (process.env['KRILLSPACE_NOTIFY'] === undefined && settings.notify === false)) return
    if (!Notification.isSupported() || asker?.visible() || (win && !win.isDestroyed() && win.isFocused() && win.isVisible() && !win.isMinimized())) return
    const at = run.thread ? agentThreads.where(run.thread) : undefined
    if (!at) return
    const note = hold(new Notification({ title: run.state === 'done' ? t('The AI answered') : t('The AI stopped without an answer'), body: at.title }))
    note.on('click', () => {
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      bus.emit({ name: 'ask.open', project: at.project, id: run.thread! })
    })
    note.show()
  }
  // 보지 않는 터미널이 사용자를 기다리거나 끝나면 알린다(창을 보고 있으면 앱 안의 알림만 뜬다)
  // MCP 서버가 더해지면: 가져온 업무가 찾지 못했던 서버와 맞으면 그 업무에 넣는다
  bus.on('connector.changed', () => aiMod?.resolveMcp())
  bus.on('term.attention', (e) => notifier?.({ title: e.title, body: e.state === 'done' ? t('Task finished.') : t('Needs your attention.'), link: e.link }))
  // 일정 알림은 알림 함수(notifier)가 생긴 뒤에 살피기 시작한다
  calendar.start()
  const chat = registerChat({
    commands,
    sync,
    bus,
    links,
    search,
    log: logger.module('chat'),
    // AI가 채널을 읽거나 양식을 볼 때 그 채널의 팀 지침을 함께 준다(어디서 시작한 실행이든 그 채널 일에는 그 지침을 따르게)
    guidance: (ws, ch) => {
      try {
        return teamGuidance(sync.workspaces.get(ws)?.name ?? '', aiShared.workspace(ws), chat.views.get(ws)?.channelName(ch) ?? '', aiShared.channel(ws, ch))
      } catch {
        return undefined
      }
    },
    incoming: (e) => agentSchedules.onChat(e),
    // 회의 중이면 모아 둔다(끝나면 한 번에). 설정에서 끌 수 있다
    notifier: (n) => {
      if (holdingNow()) {
        meeting.held++
        meeting.link = n.link
        meetingChanged()
        return
      }
      notifier?.(n)
      phoneNotify?.({ title: n.title, body: n.body, go: `chat:${n.ws}:${n.channel}` })
    },
    pickFiles: async () => {
      const r = await dialog.showOpenDialog(win!, { title: t('Select files to attach'), properties: ['openFile', 'multiSelections'] })
      return r.canceled ? [] : r.filePaths
    },
    savePath: async (name) => {
      const r = await dialog.showSaveDialog(win!, { title: t('Save attachment'), defaultPath: join(app.getPath('downloads'), name) })
      return r.canceled ? undefined : r.filePath
    },
    // 썸네일: 긴 쪽 360px의 JPEG. 한도에 들 때까지 품질과 크기를 낮춘다. 읽지 못하는 그림(GIF 등)은 썸네일 없이 올린다
    thumb: (bytes, maxBytes) => {
      const img = nativeImage.createFromBuffer(Buffer.from(bytes))
      if (img.isEmpty()) return undefined
      const { width, height } = img.getSize()
      for (const [side, quality] of [
        [360, 72],
        [360, 50],
        [240, 50],
        [160, 40],
      ]) {
        const scale = Math.min(1, side / Math.max(width, height))
        const out = img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' }).toJPEG(quality)
        if (out.length > 0 && out.length <= maxBytes) return new Uint8Array(out)
      }
      return undefined
    },
  })
  const wsnotes = registerWsNotes({ commands, sync, bus, links, search, log: logger.module('wsnote') })
  // 팀 AI 설정(워크스페이스·채널 지시문과 프롬프트)과 AI 설정 명령
  const aiShared = new AiShared({
    sync,
    chat: (ws) => chat.views.get(ws),
    log: logger.module('ai'),
    changed: (e) => bus.emit({ name: 'ai.changed', what: 'shared', ws: e.ws, ...(e.channel ? { channel: e.channel } : {}), ...(e.by ? { by: e.by } : {}), remote: e.remote }),
  })
  aiMod = registerAiSettings(
    {
      config: aiConfig,
      shared: aiShared,
      history: aiHistory,
      changes: aiChanges,
      log: logger.module('ai'),
      notesDir: () => store.vaultDir,
      home: () => app.getPath('home'),
      pickFolder: async () => {
        const r = await dialog.showOpenDialog(win!, { title: t('Folder for the agent to work in'), properties: ['openDirectory'] })
        return r.canceled ? undefined : r.filePaths[0]
      },
      open: (p) => void shell.openPath(p),
      trash: (p) => shell.trashItem(p),
      saveFile: async (name) => {
        const opts = { defaultPath: join(app.getPath('documents'), name), filters: [{ name: t('AI settings file'), extensions: ['json'] }] }
        const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
        return r.canceled || !r.filePath ? undefined : r.filePath
      },
      openFile: async () => {
        const opts = { properties: ['openFile' as const], filters: [{ name: t('AI settings file'), extensions: ['json'] }] }
        const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
        return r.canceled ? undefined : r.filePaths[0]
      },
      appVersion: () => app.getVersion(),
      wsName: (ws) => sync.workspaces.get(ws)?.name,
      channel: (ws, ch) => {
        const v = chat.views.get(ws)
        // AI에게 숨긴 채널은 없는 것처럼(그 채널의 이름·팀 지침을 실행에 넣지 않는다)
        if (!v || v.deleted(ch) || v.ws.meta.aiHidden?.includes(ch)) return undefined
        return { name: v.channelName(ch), link: makeLink('channel', `${ws}~${ch}`) }
      },
      aiAllowed: (ws) => sync.workspaces.get(ws)?.meta.aiAccess === true,
      // 업무가 쓰는 플러그인(켜져 있는 것 가운데 기본 업무·그 업무가 고른 것)이 업무의 AI에게 더하는 것
      pluginAi: (projectId) => {
        const all = plugins.list().filter((p) => p.active && p.ai).map((p) => p.id)
        return all.length && aiMod ? plugins.aiPacks(aiMod.projectPluginIds(projectId, all), projectId) : []
      },
      pluginRequires: (id) => plugins.list().find((p) => p.id === id)?.requires?.map((r) => r.id) ?? [],
      connectorList: () => connectors.list(),
      pluginStates: () => plugins.list().map((p) => ({ id: p.id, name: p.name, version: p.version, enabled: p.enabled, active: p.active })),
      pluginNeedsValues: (id, project) => {
        try {
          return plugins.varsView(id, project).missing.length > 0
        } catch {
          return false
        }
      },
      defaultTools: () => aiToolsOf(settings.aiTools),
      makeMemory: (name) => {
        // 노트 폴더의 "AI memory" 폴더에 업무마다 노트 하나(앱이 만드는 이름은 화면 언어와 상관없이 영어)
        const folder = MEMORY_FOLDER
        if (!store.folders().includes(folder)) store.createFolder(folder)
        const title = memoryTitle(name)
        let made
        for (let i = 1; !made; i++) {
          const tt = i === 1 ? title : `${title} ${i}`
          if (!store.list().some((n) => n.folder === folder && n.title === tt)) made = store.create(tt, '', folder)
        }
        return made.id
      },
      memoryLink: (id) => (store.has(id) ? makeLink('note', id) : undefined),
      termProject: (id) => termProject(id),
      changed: () => {
        bus.emit({ name: 'ai.changed', what: 'config' })
        // 업무의 쓸 기능·MCP 서버가 바뀌었을 수 있다
        mcp.toolsChanged()
      },
    },
    commands,
  )
  // 플러그인이 업무의 작업 폴더를 읽는다(spec 11, work.read): 그 플러그인을 쓰는 업무의 것만
  registerWorkFiles(
    {
      dirOf: (project) => aiMod?.workDir(project),
      exists: (project) => !!aiMod?.projectNames().has(project),
      uses: (project, plugin) => {
        const all = plugins.list().filter((p) => p.active).map((p) => p.id)
        return !!aiMod && aiMod.projectPluginIds(project, all).includes(plugin)
      },
      termProject,
      log: logger.module('ai'),
    },
    commands,
  )
  app.on('will-quit', () => (aiHistory.flush(), aiChanges.flush(), agentThreads.flush(), dbThreads.flush(), agentSchedules.dispose()))
  // 폰 연결(설정 > 모바일): Tailscale 주소에서만 듣는다. 시험은 KRILLSPACE_MOBILE_HOST로 주소를 정한다
  const mobile = new MobileGateway({
    file: new JsonFile<MobileFile>(join(dataDir, 'mobile.json'), () => ({ v: 1 }), log),
    secrets: aiSecrets,
    log: logger.module('mobile'),
    commands,
    bus,
    staticDir: join(__dirname, '../mobile'),
    viewerDir: join(__dirname, '../viewer'),
    // 플러그인의 폰 화면(spec 14)
    pluginFile: (id, rel) => plugins.serveMobile(id, rel),
    ...(process.env['KRILLSPACE_MOBILE_HOST'] ? { address: () => process.env['KRILLSPACE_MOBILE_HOST'] } : {}),
    cert: () => tailnetCert(),
    // 앱 창을 보고 있고 1분 안에 이 PC를 만졌으면 폰에 알리지 않는다(시험용 푸시 서버를 쓰면 늘 알린다)
    atPc: () => !process.env['KRILLSPACE_MOBILE_PUSH'] && powerMonitor.getSystemIdleTime() < 60 && !!(asker?.visible() || (win && !win.isDestroyed() && win.isFocused() && win.isVisible() && !win.isMinimized())),
    post: (url, init) => net.fetch(url, init),
    ...(process.env['KRILLSPACE_MOBILE_PUSH'] ? { pushOrigin: process.env['KRILLSPACE_MOBILE_PUSH'] } : {}),
    pcName: () => hostname().replace(/\.local$/, '').slice(0, 60),
    lang: () => getLang(),
    theme: () => settings.theme ?? 'system',
  })
  phoneNotify = (n) => mobile.notify(n)
  registerMobile(mobile, commands)
  mobile.start()
  app.on('will-quit', () => mobile.stop())
  reindexChat = () => {
    chat.reindex()
    wsnotes.reindex()
  }
  if (movedAway) log.info('backup.moved', { state: 'locked' })
  else sync.init()
  app.on('will-quit', () => {
    // 아직 서명하지 않은 공유 노트 편집을 기록한 뒤에 연결을 닫는다
    wsnotes.flush()
    void sync.shutdown()
  })
  // ---- 전체 백업과 복구(core/backup.ts) ----
  // OS 키 저장소로 잠근 값은 백업 안에서 풀고, 복구할 때 이 PC의 키 저장소로 다시 잠근다
  const backupSecrets: BackupSecrets = {
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (blob) => safeStorage.decryptString(blob),
  }
  interface BackupStateFile {
    v: 1
    /** 자동 백업을 둘 폴더(이 PC에만 맞는 경로라 백업에 넣지 않는다) */
    dir?: string
    last?: string
    /** 자동 백업으로 만든 파일 이름. 오래된 것부터 지운다(만든 것만) */
    made?: string[]
    error?: string
  }
  const backupState = new JsonFile<BackupStateFile>(join(dataDir, BACKUP_STATE), () => ({ v: 1 }), log)
  const two = (n: number) => String(n).padStart(2, '0')
  // 앱이 만드는 파일 이름이라 화면 언어와 상관없이 영어
  const backupName = (d: Date) => `Krillspace backup ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())}.${BACKUP_EXT}`
  const makeBackup = async (out: string, o: { move?: boolean; auto?: boolean }) => {
    const b = identity.binding()
    if (!b) throw new AppError('BACKUP-0003', { state: identity.status().state })
    // 아직 파일에 쓰지 않은 대화·변경 기록을 먼저 쓴다
    aiHistory.flush()
    aiChanges.flush()
    agentThreads.flush()
    dbThreads.flush()
    wsnotes.flush()
    return writeBackup({
      out,
      to: b.backup,
      app: app.getVersion(),
      secrets: backupSecrets,
      log,
      ...o,
      sources: { dataDir, wsRoot: dataLoc.root(), vault: vaultDir(), roots: noteRoots().map((r) => ({ key: r.key, path: r.dir })), device: device.id },
    })
  }
  const backupView = (): BackupStatus => {
    const st = backupState.read()
    return {
      ready: identity.binding() !== undefined,
      moved: movedAway,
      restored,
      auto: st.dir ? { dir: st.dir, last: st.last, error: st.error } : undefined,
    }
  }
  const restartSoon = () =>
    setTimeout(() => {
      if (process.env['KRILLSPACE_NO_RELAUNCH'] !== '1') app.relaunch()
      app.quit()
    }, 100)
  let autoRunning = false
  const runAuto = async (force = false) => {
    const st = backupState.read()
    if (!st.dir || movedAway || autoRunning || !identity.binding()) return
    if (!force && st.last && Date.now() - Date.parse(st.last) < 23 * 3600_000) return
    autoRunning = true
    try {
      if (!isDirSafe(st.dir)) throw new AppError('BACKUP-0006')
      const now = new Date()
      const name = backupName(now)
      await makeBackup(join(st.dir, name), { auto: true })
      const made = [...(st.made ?? []).filter((n) => n !== name), name]
      const drop = made.slice(0, Math.max(0, made.length - AUTO_KEEP))
      // 지우는 것은 자동 백업이 만든 파일뿐이고, 휴지통으로 보낸다
      for (const n of drop) if (n.endsWith(`.${BACKUP_EXT}`) && basename(n) === n) await shell.trashItem(join(st.dir, n)).catch(() => undefined)
      if (drop.length) log.info('backup.auto.pruned', { count: drop.length })
      backupState.write({ ...backupState.read(), last: now.toISOString(), made: made.slice(-AUTO_KEEP), error: undefined })
    } catch (e) {
      const code = e instanceof AppError ? e.code : 'BACKUP-0004'
      log.warn('backup.failed', { code, auto: true })
      backupState.write({ ...backupState.read(), error: code })
    } finally {
      autoRunning = false
    }
  }
  setTimeout(() => void runAuto(), 2 * 60_000).unref()
  setInterval(() => void runAuto(), 60 * 60_000).unref()
  let pickedBackup: { path: string; header: BackupHeader & { headerBytes: number; hh: Buffer } } | undefined
  commands.register({ id: 'backup.status', title: 'Backup status', module: 'core', readOnly: true, uiOnly: true, args: z.object({}), run: () => backupView() })
  commands.register({
    id: 'backup.export',
    title: 'Back up everything to a file',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    // move: PC 옮기기. 다 쓰면 이 PC를 멈추고(워크스페이스를 열지 않음) 다시 켠다
    args: z.object({ move: z.boolean().optional() }),
    run: async (a) => {
      if (!identity.binding()) throw new AppError('BACKUP-0003', { state: identity.status().state })
      const opts = { defaultPath: join(app.getPath('documents'), backupName(new Date())), filters: [{ name: 'Krillspace', extensions: [BACKUP_EXT] }] }
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      if (r.canceled || !r.filePath) return { saved: false }
      const out = r.filePath.endsWith(`.${BACKUP_EXT}`) ? r.filePath : `${r.filePath}.${BACKUP_EXT}`
      const made = await makeBackup(out, { move: a.move })
      if (a.move) {
        writeFileSync(join(dataDir, MOVED_FILE), JSON.stringify({ v: 1, at: new Date().toISOString() }))
        log.info('backup.moved', { state: 'made' })
        restartSoon()
      }
      return { saved: true, name: basename(out), ...made }
    },
  })
  commands.register({
    id: 'backup.pick',
    title: 'Choose a backup file to restore',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    args: z.object({}),
    run: async () => {
      const opts = { properties: ['openFile' as const], filters: [{ name: 'Krillspace', extensions: [BACKUP_EXT] }] }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      const path = r.filePaths[0]
      if (r.canceled || !path) return { picked: false }
      const header = await readBackupHeader(path)
      pickedBackup = { path, header }
      return { picked: true, name: basename(path), createdAt: header.createdAt, app: header.app, move: header.move === true, bytes: statSync(path).size }
    },
  })
  commands.register({
    id: 'backup.restore',
    title: 'Restore from the chosen backup and restart',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({ key: z.string().max(200) }),
    // 노트는 비어 있는 노트 폴더(없으면 기본 자리 옆 새 폴더)에 바로 풀고, 앱 데이터와 워크스페이스는 다시 켤 때 제자리로 옮긴다
    run: async (a) => {
      if (!pickedBackup) throw new AppError('BACKUP-0001', { reason: 'none' })
      const { path, header } = pickedBackup
      const key = backupKeyFrom(header, a.key)
      const base = dirname(defaultVault)
      const plan = await extractBackup({
        path,
        key,
        header,
        secrets: backupSecrets,
        log,
        targets: {
          staging: join(dataDir, STAGING_DIR),
          vault: () => (emptyDir(vaultDir()) ? vaultDir() : freeDir(defaultVault)),
          root: (k, original) => freeDir(join(base, original.split(/[\\/]/).filter(Boolean).pop() ?? k)),
        },
      })
      key.fill(0)
      const pending: RestorePending = { v: 1, vault: plan.vault, roots: plan.roots, files: plan.count.files }
      writeFileSync(join(dataDir, RESTORE_PENDING), JSON.stringify(pending))
      pickedBackup = undefined
      restartSoon()
      return { files: plan.count.files }
    },
  })
  commands.register({
    id: 'backup.unlock',
    title: 'Use Krillspace on this PC again',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: () => {
      rmSync(join(dataDir, MOVED_FILE), { force: true })
      log.info('backup.unlocked', {})
      restartSoon()
      return {}
    },
  })
  commands.register({
    id: 'backup.autoPick',
    title: 'Choose the automatic backup folder',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: async () => {
      if (!identity.binding()) throw new AppError('BACKUP-0003', { state: identity.status().state })
      const opts = { properties: ['openDirectory' as const, 'createDirectory' as const] }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      const dir = r.filePaths[0]
      if (r.canceled || !dir) return backupView()
      backupState.write({ ...backupState.read(), dir, error: undefined, made: [] })
      await runAuto(true)
      return backupView()
    },
  })
  commands.register({
    id: 'backup.autoOff',
    title: 'Turn off automatic backup',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: () => {
      backupState.write({ v: 1 })
      return backupView()
    },
  })
  commands.register({
    id: 'identity.dismiss',
    title: 'Postpone recovery key',
    module: 'identity',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: () => {
      settings.recoveryPrompted = true
      settingsFile.write(settings)
    },
  })
  commands.register({
    id: 'app.info',
    title: 'App info',
    module: 'core',
    readOnly: true,
    args: z.object({}),
    run: (): AppInfo => {
      const id = identity.status()
      return { version: VERSIONS.app, device: device.id, vault: store.vaultDir, platform: process.platform, identity: id, recoveryPrompt: id.state === 'none' && !settings.recoveryPrompted }
    },
  })
  commands.register({
    id: 'vault.reveal',
    title: 'Open notes folder',
    module: 'note',
    readOnly: true,
    uiOnly: true,
    palette: true,
    args: z.object({ key: z.string().max(20).optional() }),
    run: async (a) => {
      const r = store.roots().find((x) => x.key === (a.key ?? ''))
      if (!r) throw new AppError('NOTE-0014', {})
      await shell.openPath(r.dir)
    },
  })
  // 파일 탭에서 보기: 노트나 파일이 든 폴더와 그 항목의 ID(파일 탭은 그 폴더로 가서 그 항목을 고른다)
  commands.register({
    id: 'fs.locate',
    title: 'Find a note or file in the Files tab',
    module: 'file',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    args: z.union([z.object({ note: z.string().min(1).max(64) }), z.object({ file: z.string().min(1).max(64) })]),
    run: (a): { folder: string; file: string } => {
      const path = 'note' in a ? store.absPath(a.note) : files.get(a.file).path
      return { folder: files.handle(dirname(path)), file: files.handle(path) }
    },
  })
  commands.register({
    id: 'note.reveal',
    title: 'Show note in folder',
    module: 'note',
    readOnly: true,
    uiOnly: true,
    args: z.object({ id: z.string().min(1).max(64) }),
    run: (a) => shell.showItemInFolder(store.absPath(a.id)),
  })
  // 노트를 PDF로: 고른 자리에 쓴다(notes/pdf.ts). 저장 창은 화면에서 부를 때만 뜬다
  let pdfDir = app.getPath('documents')
  commands.register({
    id: 'note.exportPdf',
    title: 'Export note as PDF',
    module: 'note',
    readOnly: true,
    uiOnly: true,
    args: z.object({ id: z.string().min(1).max(64) }),
    run: async (a, ctx): Promise<{ saved: boolean }> => {
      const started = Date.now()
      const doc = store.read(a.id)
      const safe = doc.meta.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120) || 'note'
      const pick = await dialog.showSaveDialog(win!, { title: t('Export as PDF'), defaultPath: join(pdfDir, `${safe}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] })
      if (pick.canceled || !pick.filePath) return { saved: false }
      pdfDir = dirname(pick.filePath)
      const image = (src: string): string | undefined => {
        let path: string | undefined
        const linked = /^krillspace:\/\/file\/(f[0-9a-f]{16})$/.exec(src)
        if (linked) {
          try {
            path = files.get(linked[1]).path
          } catch {
            return undefined
          }
        } else {
          const r = store.assetPath(a.id, src)
          if ('problem' in r) return undefined
          path = r.path
        }
        try {
          if (statSync(path).size > MAX_PDF_IMAGE) return undefined
          return imageData(basename(path), readFileSync(path))
        } catch {
          return undefined
        }
      }
      const { html, images } = noteHtml(doc.meta.title, doc.content, { image })
      // 그림이 든 HTML은 data: 주소로 싣기에 커서 임시 파일로 연다. 스크립트를 끄고 바깥 요청은 CSP가 막는다
      const tmp = join(app.getPath('temp'), `krillspace-pdf-${randomBytes(8).toString('hex')}.html`)
      const w = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'krillspace-pdf' } })
      let data: Uint8Array
      try {
        writeFileSync(tmp, html)
        await w.loadFile(tmp)
        data = await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { top: 0.7, bottom: 0.7, left: 0.6, right: 0.6 } })
      } catch (e) {
        const err = new AppError('NOTE-0016', { reason: 'render' }, e)
        logger.module('note').warn('note.pdf.failed', { code: err.code, reason: 'render', note: a.id, opId: ctx.opId, cause: describeCause(e) })
        throw err
      } finally {
        w.destroy()
        rmSync(tmp, { force: true })
      }
      try {
        savePdf(pick.filePath, data)
      } catch (e) {
        logger.module('note').warn('note.pdf.failed', { code: 'NOTE-0016', reason: 'write', note: a.id, opId: ctx.opId, cause: describeCause((e as AppError).cause ?? e) })
        throw e
      }
      logger.module('note').info('note.pdf.exported', { note: a.id, bytes: data.length, images, ms: Date.now() - started, opId: ctx.opId })
      return { saved: true }
    },
  })
  // 노트 폴더 목록(노트 탭): 기본 노트 폴더와 더한 폴더들. seg는 노트 경로의 맨 위 이름
  commands.register({
    id: 'note.roots',
    title: 'Notes folders',
    module: 'note',
    readOnly: true,
    uiOnly: true,
    args: z.object({}),
    run: (): NoteRootsView => ({
      locked: !!process.env['KRILLSPACE_VAULT'],
      roots: store.roots().map((r) => ({ key: r.key, seg: r.seg, name: basename(r.dir) || r.dir, path: r.dir, primary: !r.key, ok: isDirSafe(r.dir) })),
    }),
  })
  commands.register({
    id: 'note.rootAdd',
    title: 'Add notes folder',
    module: 'note',
    readOnly: false,
    uiOnly: true,
    palette: true,
    args: z.object({}),
    run: async (): Promise<{ changed: boolean }> => {
      const r = await dialog.showOpenDialog(win!, { title: t('Select a folder to add as notes folder'), properties: ['openDirectory', 'createDirectory'] })
      const path = r.filePaths[0]
      if (r.canceled || !path) return { changed: false }
      const list = settings.noteRoots ?? []
      checkNewRoot(path, isDirSafe(path), store.roots().map((x) => x.dir), list.length)
      settings.noteRoots = [...list, { key: 'r' + randomBytes(4).toString('hex'), path }]
      settingsFile.write(settings)
      await reopenVault()
      return { changed: true }
    },
  })
  commands.register({
    id: 'note.rootRemove',
    title: 'Remove notes folder from the list',
    module: 'note',
    readOnly: false,
    uiOnly: true,
    args: z.object({ key: z.string().max(20) }),
    run: async (a): Promise<{ changed: boolean }> => {
      const list = settings.noteRoots ?? []
      if (!list.some((r) => r.key === a.key)) throw new AppError('NOTE-0014', {})
      // 목록에서만 뺀다. 폴더와 그 안의 노트는 그대로 있다
      const left = list.filter((r) => r.key !== a.key)
      settings.noteRoots = left.length ? left : undefined
      settingsFile.write(settings)
      await reopenVault()
      return { changed: true }
    },
  })
  commands.register({
    id: 'vault.choose',
    title: 'Change notes folder',
    module: 'note',
    readOnly: false,
    uiOnly: true,
    palette: true,
    args: z.object({}),
    run: async (): Promise<{ changed: boolean }> => {
      const r = await dialog.showOpenDialog(win!, { title: t('Select notes folder'), properties: ['openDirectory', 'createDirectory'] })
      if (r.canceled || !r.filePaths[0]) return { changed: false }
      if (process.env['KRILLSPACE_VAULT']) throw new AppError('CORE-0016', { key: 'vault' })
      if (store.roots().some((x) => x.key && overlaps(x.dir, r.filePaths[0]!))) throw new AppError('NOTE-0015', { reason: 'overlap' })
      await openVault(r.filePaths[0], noteRoots())
      settings.vault = r.filePaths[0]
      settingsFile.write(settings)
      return { changed: true }
    },
  })

  // 워크스페이스 데이터 위치(설정 창). 옮기기는 다음에 켤 때 한다
  commands.register({
    id: 'data.location',
    title: 'Workspace data location',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    args: z.object({}),
    run: async () => dataLoc.view(),
  })
  commands.register({
    id: 'data.choose',
    title: 'Change workspace data location',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({ reset: z.boolean().optional() }),
    run: async (a) => {
      if (a.reset) return dataLoc.schedule(null)
      const r = await dialog.showOpenDialog(win!, { title: t('Select a folder for workspace data'), properties: ['openDirectory', 'createDirectory'] })
      if (r.canceled || !r.filePaths[0]) return dataLoc.view()
      return dataLoc.schedule(r.filePaths[0])
    },
  })
  commands.register({
    id: 'data.cancelMove',
    title: 'Cancel moving workspace data',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: async () => {
      dataLoc.cancel()
      return dataLoc.view()
    },
  })
  commands.register({
    id: 'data.ackFailed',
    title: 'Dismiss data move error',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    quiet: true,
    args: z.object({}),
    run: async () => {
      dataLoc.clearFailed()
      return dataLoc.view()
    },
  })
  commands.register({
    id: 'app.refocus',
    title: 'Give keyboard focus back to the window',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    args: z.object({}),
    // Windows에서 확인 창(window.confirm·alert)을 닫은 뒤 입력 칸에 글자가 들어가지 않는 Electron 문제를 푼다: 창의 포커스를 한 번 뺐다 돌려준다
    run: async () => {
      if (process.platform === 'win32' && win && !win.isDestroyed() && win.isVisible()) {
        win.blur()
        win.focus()
        win.webContents.focus()
      }
      return {}
    },
  })
  // 컴퓨터에 로그인하면 앱을 띄울지. 값은 OS가 가진다(앱 설정 파일에 두지 않는다). 개발 중 실행(electron-vite)은 Electron 자체가 등록되므로 막는다
  const loginItem = () => {
    if (!app.isPackaged || (process.platform !== 'darwin' && process.platform !== 'win32')) return { available: false, on: false }
    const s = app.getLoginItemSettings()
    // macOS 13부터: 서명 없는 앱은 시스템 설정 > 로그인 항목에서 사용자가 허용해야 돈다
    const status = (s as { status?: string }).status
    return { available: true, on: s.openAtLogin, ...(status === 'requires-approval' ? { needsApproval: true } : {}) }
  }
  commands.register({
    id: 'app.loginItem',
    title: 'Whether Krillspace starts when you log in to the computer',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    args: z.object({}),
    run: async () => loginItem(),
  })
  commands.register({
    id: 'app.setLoginItem',
    title: 'Start Krillspace when you log in to the computer',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({ on: z.boolean() }),
    run: async (a) => {
      if (loginItem().available) app.setLoginItemSettings({ openAtLogin: a.on })
      return loginItem()
    },
  })
  commands.register({
    id: 'app.restart',
    title: 'Restart Krillspace',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    run: async () => {
      app.relaunch()
      app.quit()
      return {}
    },
  })

  let vaultError: AppError | undefined
  try {
    await openVault(vaultDir(), noteRoots())
  } catch (e) {
    // 폴더를 열지 못해도 창은 띄워서 사용자가 다른 폴더를 고를 수 있게 한다
    vaultError = e instanceof AppError ? e : new AppError('NOTE-0009', {}, e)
  }

  // 예전 판이 한국어로 만든 이름(AI 기억 폴더, 기억 노트, 안내 노트)을 영어로 바꾼다. ID는 그대로
  if (!vaultError) {
    try {
      const renamed = renameLegacy(store)
      if (renamed) log.info('note.legacy.renamed', { count: renamed })
    } catch (e) {
      log.warn('note.legacy.renamed', { code: e instanceof AppError ? e.code : undefined })
    }
  }
  // 처음 켤 때 사용 안내 노트를 노트 폴더에 만들어 둔다. 화면은 app.guide {first: true}로 한 번 받아 연다(core/guide.ts)
  const guideRead = readGuide(join(__dirname, '../../resources'))
  let guidePending: string | undefined
  if (!vaultError && !settings.guideShown && process.env['KRILLSPACE_GUIDE'] !== '0') {
    settings.guideShown = true
    settingsFile.write(settings)
    try {
      guidePending = ensureGuide(store, guideRead)
      log.info('app.guide.made', { note: guidePending })
    } catch (e) {
      log.warn('app.guide.made', { code: e instanceof AppError ? e.code : undefined })
    }
  }
  commands.register({
    id: 'app.guide',
    title: 'Open the user guide',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({ first: z.boolean().optional() }),
    // first: 처음 켤 때 만든 안내 노트(한 번만). 아니면 안내 노트를 찾거나 다시 만든다
    run: async (a) => {
      if (a.first) {
        const id = guidePending
        guidePending = undefined
        return { id }
      }
      return { id: ensureGuide(store, guideRead) }
    },
  })
  commands.register({
    id: 'app.pluginGuide',
    title: 'Open the plugin development guide',
    module: 'core',
    readOnly: false,
    uiOnly: true,
    args: z.object({}),
    // 플러그인 개발 문서를 노트 폴더에 노트로 만들어(있으면 그 노트를) 돌려준다. 만들 사람이 읽거나 AI에게 보여 준다
    run: async () => ({ id: ensureGuide(store, readPluginGuide(join(__dirname, '../../resources')), pluginGuideTitle(PLUGIN_SPEC)) }),
  })

  // ---- IPC: 화면이 할 수 있는 일은 명령 호출뿐 ----
  const ipc = {
    commands,
    logger,
    fromApp: (e: IpcSender) => (!!win && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame) || !!quick?.owns(e.sender, e.senderFrame) || !!finder?.owns(e.sender, e.senderFrame) || !!asker?.owns(e.sender, e.senderFrame) || !!eventer?.owns(e.sender, e.senderFrame),
  }
  ipcMain.handle('cmd', makeCommandHandler(ipc))
  ipcMain.on('renderer-error', makeRendererErrorHandler(ipc))

  bus.onAny((e) => {
    if (win && !win.isDestroyed()) win.webContents.send('event', e)
    // 빠른 AI 질의 창은 답의 진행과 대화 목록, 승인 요청만 받는다
    if (e.name === 'agent.changed' || e.name === 'agent.threads' || e.name === 'ai.approval' || e.name === 'ai.approvalClosed' || e.name === 'ai.changed') asker?.send(e)
  })

  hardenSession()
  buildMenu(shortcutsOf(settings.keys, process.platform === 'darwin'), globalsOf(settings.globalKeys))
  createWindow()
  // 시간 예약을 보기 시작한다(지나친 것은 12시간 안이면 지금 한 번)
  agentSchedules.start()
  quick = new QuickWindow({ preload: join(__dirname, '../preload/index.js'), devUrl: DEV_URL, file: join(__dirname, '../renderer/index.html'), log: logger.module('core') })
  commands.register({
    id: 'quick.show',
    title: 'Open quick capture',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '빠른 메모 창을 띄운다(전역 단축키와 같음).',
    args: z.object({}),
    run: () => quick?.show(),
  })
  commands.register({
    id: 'quick.hide',
    title: 'Hide quick capture',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '빠른 메모 창을 숨긴다.',
    args: z.object({}),
    run: () => quick?.hide(),
  })
  commands.register({
    id: 'quick.toMain',
    title: 'Continue in the app window',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '빠른 메모 창이나 빠른 일정 추가 창에서 적은 것을 앱 창의 일정 추가 폼에서 이어 한다(when이 있으면 읽은 날짜·시각도 채움). 앱 창을 앞으로 가져온다.',
    args: z.object({ title: z.string().max(300), when: z.object({ allDay: z.boolean(), start: z.string().max(40), end: z.string().max(40) }).optional() }),
    run: (a) => {
      quick?.hide()
      eventer?.hide()
      if (!win) createWindow()
      const w = win!
      const send = () => bus.emit({ name: 'quick.compose', title: a.title, ...(a.when ? { when: a.when } : {}) })
      if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send)
      else send()
      if (w.isMinimized()) w.restore()
      w.show()
      w.focus()
    },
  })
  finder = new QuickWindow({ preload: join(__dirname, '../preload/index.js'), devUrl: DEV_URL, file: join(__dirname, '../renderer/index.html'), log: logger.module('core'), hash: 'find', width: 720, height: 500 })
  commands.register({
    id: 'find.show',
    title: 'Open file finder',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '파일 찾기 창을 띄운다(전역 단축키와 같음).',
    args: z.object({}),
    run: () => finder?.show(),
  })
  commands.register({
    id: 'find.hide',
    title: 'Hide file finder',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '파일 찾기 창을 숨긴다.',
    args: z.object({}),
    run: () => finder?.hide(),
  })
  commands.register({
    id: 'find.open',
    title: 'Open a found file in the app',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '파일 찾기 창에서 고른 파일을 앱 창의 파일 보기에서 연다. 앱 창을 앞으로 가져온다.',
    args: z.object({ id: z.string().regex(/^f[0-9a-f]{16}$/) }),
    run: (a) => {
      finder?.hide()
      if (!win) createWindow()
      const w = win!
      const send = () => bus.emit({ name: 'find.open', id: a.id })
      if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send)
      else send()
      if (w.isMinimized()) w.restore()
      w.show()
      w.focus()
    },
  })
  commands.register({
    id: 'find.settings',
    title: 'Open file search settings',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '파일 찾기 창에서 "검색할 폴더 정하기": 앱 창을 앞으로 가져와 설정 창의 파일 검색 탭을 연다.',
    args: z.object({}),
    run: () => {
      finder?.hide()
      if (!win) createWindow()
      const w = win!
      const send = () => bus.emit({ name: 'settings.open', section: 'files' })
      if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send)
      else send()
      if (w.isMinimized()) w.restore()
      w.show()
      w.focus()
    },
  })
  // 빠른 AI 질의 창: 업무를 골라 바로 묻는다. 답은 그 업무의 대화로 남는다(agent.run의 thread)
  asker = new QuickWindow({ preload: join(__dirname, '../preload/index.js'), devUrl: DEV_URL, file: join(__dirname, '../renderer/index.html'), log: logger.module('core'), hash: 'ask', width: 660, height: 500 })
  // 빠른 일정 추가 창: 한 줄로 적어 바로 넣는다(앱 안의 빠른 일정 추가와 같은 폼)
  eventer = new QuickWindow({ preload: join(__dirname, '../preload/index.js'), devUrl: DEV_URL, file: join(__dirname, '../renderer/index.html'), log: logger.module('core'), hash: 'event', width: 600, height: 212 })
  commands.register({
    id: 'event.show',
    title: 'Open quick add event',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '빠른 일정 추가 창을 띄운다(전역 단축키와 같음).',
    args: z.object({}),
    run: () => eventer?.show(),
  })
  commands.register({
    id: 'event.hide',
    title: 'Hide quick add event',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '빠른 일정 추가 창을 숨긴다.',
    args: z.object({}),
    run: () => eventer?.hide(),
  })
  // 작은 창들이 생긴 뒤에 전역 단축키를 건다
  globalKeys = new GlobalKeys({ register: (key, run) => globalShortcut.register(key, run), unregister: (key) => globalShortcut.unregister(key), log: logger.module('core') }, onGlobalKey)
  globalKeys.apply(globalPlan(settings, process.env, process.platform === 'darwin'))
  // 작은 창은 처음 띄울 때 창을 만들고 화면을 읽느라 늦다. 앱이 뜬 뒤 하나씩 보이지 않게 만들어 둔다(KRILLSPACE_QUICK_WARM=0이면 하지 않음)
  if (process.env['KRILLSPACE_QUICK_WARM'] !== '0') {
    for (const [i, w] of [finder, asker, quick, eventer].entries()) {
      const timer = setTimeout(() => !quitting && win && !win.isDestroyed() && w?.warm(), QUICK_WARM_MS + i * 800)
      timer.unref()
    }
  }
  commands.register({
    id: 'ask.show',
    title: 'Open quick AI ask',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '빠른 AI 질의 창을 띄운다(전역 단축키와 같음).',
    args: z.object({}),
    run: () => asker?.show(),
  })
  commands.register({
    id: 'ask.hide',
    title: 'Hide quick AI ask',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '빠른 AI 질의 창을 숨긴다.',
    args: z.object({}),
    run: () => asker?.hide(),
  })
  commands.register({
    id: 'ask.pin',
    title: 'Keep quick AI ask open',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '빠른 AI 질의 창을 다른 곳을 눌러도 숨지 않게 하거나(on: true) 푼다. 앱을 끄면 풀린다.',
    args: z.object({ on: z.boolean() }),
    run: (a) => asker?.pin(a.on),
  })
  commands.register({
    id: 'ask.open',
    title: 'Open a conversation in the app',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '빠른 AI 질의 창에서 보던 대화를 앱 창의 AI 탭에서 연다. 앱 창을 앞으로 가져온다.',
    args: z.object({ project: z.string().regex(/^(default|[0-9a-f]{12})$/), id: z.string().regex(/^[0-9a-f]{12}$/) }),
    run: (a) => {
      asker?.hide()
      if (!win) createWindow()
      const w = win!
      const send = () => bus.emit({ name: 'ask.open', project: a.project, id: a.id })
      if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send)
      else send()
      if (w.isMinimized()) w.restore()
      w.show()
      w.focus()
    },
  })
  commands.register({
    id: 'ask.link',
    title: 'Show the app from quick AI ask',
    module: 'core',
    readOnly: true,
    uiOnly: true,
    help: '빠른 AI 질의 창에서 앱 창을 앞으로 가져온다(승인 창을 보러 갈 때). link가 있으면 답에 나온 그 링크를 앱 창에서 연다.',
    args: z.object({ link: z.string().regex(/^krillspace:\/\/[^\s]{1,2000}$/).optional() }),
    run: (a) => {
      asker?.hide()
      if (!win) createWindow()
      const w = win!
      const link = a.link
      if (link) {
        const send = () => bus.emit({ name: 'link.open', link })
        if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send)
        else send()
      }
      if (w.isMinimized()) w.restore()
      w.show()
      w.focus()
    },
  })
  if (vaultError) win!.webContents.once('did-finish-load', () => bus.emit({ name: 'error.reported', error: vaultError!.serialize() }))

  app.on('second-instance', (_e, argv) => {
    if (win || TRAY_ON) showWindow()
    // 윈도우: 켜져 있는데 연결 프로그램으로 파일을 또 열면 두 번째 실행의 인자로 온다
    osOpened.push(filesFromArgv(argv, app.isPackaged, process.execPath))
  })
  /** 링크를 앱 창에서 연다: 창이 없으면 만들고, 화면이 아직 준비 전이면 준비된 뒤에(ui.takeOpened) */
  const openInWindow = (link: string) => {
    if (!win) createWindow()
    if (rendererReady) bus.emit({ name: 'link.open', link })
    else if (pendingLinks.length < 20) pendingLinks.push(link)
    showWindow()
  }
  commands.register({
    id: 'ui.takeOpened',
    title: 'Take links opened before the window was ready',
    module: 'ui',
    readOnly: true,
    uiOnly: true,
    help: '앱 화면이 뜬 뒤 한 번 부른다. 그 전에 열려던 링크(연결 프로그램으로 연 파일 등)를 돌려주고, 이후 링크는 link.open 이벤트로 보낸다.',
    args: z.object({}),
    run: () => {
      rendererReady = true
      return { links: pendingLinks.splice(0) }
    },
  })
  osOpened.ready((path) => {
    void fsRealpath(path).then(
      (real) => {
        const id = files.handle(real)
        log.info('ui.file.osOpened', { file: id, ext: extname(real).slice(1, 9).toLowerCase() })
        openInWindow(makeLink('file', id))
      },
      (e: unknown) => log.warn('ui.file.osOpened', { ok: false, errno: (e as NodeJS.ErrnoException)?.code }),
    )
  })
  setupTray()
  // KRILLSPACE_DUMP_COMMANDS=<파일>: 시험·문서용. 플러그인이 부를 수 있는 명령의 목록을 그 파일에 쓴다(scripts/plugin-ref.ts, e2e)
  const dumpCommands = process.env['KRILLSPACE_DUMP_COMMANDS']
  if (dumpCommands) writeFileSync(dumpCommands, JSON.stringify(pluginCommandRef(commands), null, 1))
  app.on('activate', () => {
    if (!win) createWindow()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('before-quit', () => {
    quitting = true
  })
  app.on('will-quit', () => {
    tray?.destroy()
    tray = undefined
  })
  app.on('will-quit', (e) => {
    globalKeys?.dispose()
    quick?.dispose()
    finder?.dispose()
    asker?.dispose()
    eventer?.dispose()
    // 셸이 끝나기를 기다리느라 미룬 종료는 기록하지 않는다(곧 다시 온다)
    if (!e.defaultPrevented) log.info('app.quit', {})
  })
}

function createWindow() {
  const log = logger.module('core')
  rendererReady = false
  win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'Krillspace',
    // 창 아이콘(Windows·Linux). macOS는 아래에서 Dock 아이콘을 바꾼다. 묶은 앱은 묶을 때의 아이콘을 쓴다
    icon: APP_ICON,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      // Chromium에 든 PDF 뷰어를 미리보기에 쓴다. 다른 플러그인은 없다
      plugins: true,
    },
  })
  const w = win
  w.once('ready-to-show', () => w.show())
  // Windows: 창이 포커스를 받아도(트레이에서 다시 열기, 확인 창을 닫음, 다른 프로그램에서 돌아옴) 화면 안에는 키보드 포커스가 가지 않아
  // 입력 칸에 글자가 들어가지 않는 일이 있다. 창이 포커스를 받을 때마다 화면에도 준다
  if (process.platform === 'win32') w.on('focus', () => !w.isDestroyed() && w.webContents.focus())
  log.info('window.created', {})

  // 앱 화면 밖으로 이동하지 못하게 하고, 새 창은 열지 않는다. http(s) 링크는 기본 브라우저로 넘긴다.
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  w.webContents.on('will-navigate', (e, url) => {
    if (DEV_URL && url.startsWith(DEV_URL)) return
    // 같은 앱 화면을 다시 읽는 것은 된다(화면 언어를 바꾸면 화면이 스스로 다시 읽는다)
    const page = (u: string) => u.split('#')[0]
    if (page(url) === page(w.webContents.getURL())) return
    e.preventDefault()
  })
  // 안쪽 프레임(미리보기)은 앱이 내보내는 주소로만 갈 수 있다. 문서 속 링크나 뷰어의 스크립트가 프레임을 밖으로 보내지 못한다
  w.webContents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame || FRAME_ALLOWED.some((prefix) => e.url.startsWith(prefix))) return
    e.preventDefault()
    log.warn('frame.blocked', { scheme: e.url.slice(0, e.url.indexOf(':')).slice(0, 20) })
  })
  w.webContents.on('render-process-gone', (_e, d) => {
    if (reportWindowGone(log, d) && !w.isDestroyed()) w.reload()
  })

  // 닫기 전에 화면이 편집 중인 내용을 저장하게 한다
  let closing = false
  w.on('close', (e) => {
    // Windows: 끝내는 중이 아니면 창만 숨기고 트레이에 남는다. 처음 한 번은 트레이에 있다고 알린다
    if (tray && !quitting && !w.webContents.isCrashed()) {
      e.preventDefault()
      w.hide()
      if (firstTrayHint()) {
        tray.displayBalloon({ title: 'Krillspace', content: t('Krillspace is still running here. To quit, right-click this icon and choose Quit.'), iconType: 'info' })
      }
      log.info('window.hidden', {})
      return
    }
    if (closing || w.webContents.isCrashed()) return
    e.preventDefault()
    closing = true
    const finish = () => {
      clearTimeout(timer)
      ipcMain.removeListener('flushed', onFlushed)
      if (!w.isDestroyed()) w.destroy()
      if (quitting) app.quit() // 저장을 기다리느라 멈춘 종료를 이어 간다
    }
    const onFlushed = (ev: Electron.IpcMainEvent) => {
      if (ev.sender === w.webContents) finish()
    }
    const timer = setTimeout(finish, 2000)
    ipcMain.on('flushed', onFlushed)
    w.webContents.send('flush')
  })
  w.on('closed', () => {
    if (win === w) win = undefined
    // macOS가 아니면 본 창을 닫으면 앱이 끝난다. 숨은 빠른 메모 창이 남아 끝나지 않는 일이 없게 치운다
    if (process.platform !== 'darwin') {
      globalKeys?.dispose()
      quick?.dispose()
      finder?.dispose()
      asker?.dispose()
      eventer?.dispose()
    }
  })

  if (DEV_URL) void w.loadURL(DEV_URL)
  else void w.loadFile(join(__dirname, '../renderer/index.html'))
}

/**
 * 셸에 넘기는 환경 변수. 앱 자신의 실행 설정(ELECTRON_*, KRILLSPACE_*)은 빼고,
 * 이 터미널의 에이전트가 앱에 연결할 주소와 토큰을 더한다. 토큰은 이 세션이 끝나면 무효가 된다.
 */
function shellEnv(id: string, mcp: McpServer): Record<string, string> {
  const env = baseEnv()
  env['TERM_PROGRAM'] = 'Krillspace'
  env['COLORTERM'] = 'truecolor'
  env['KRILLSPACE_TERM_ID'] = id
  if (mcp.url) {
    env[ENV_URL] = mcp.url
    env[ENV_TOKEN] = mcp.issueToken(id)
  }
  return env
}

/** 앱이 띄우는 프로그램(셸, 외부 MCP 서버)에 주는 환경 변수. 앱 자신의 실행 설정(ELECTRON_*, KRILLSPACE_*)은 뺀다 */
function baseEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('ELECTRON_') || k.startsWith('KRILLSPACE_') || k === 'NODE_OPTIONS') continue
    env[k] = v
  }
  // Finder에서 띄운 앱에는 LANG이 없어 한글이 깨진다
  if (process.platform !== 'win32' && !env['LANG'] && !env['LC_ALL']) env['LANG'] = 'en_US.UTF-8'
  // 윈도우: Claude Code·npm의 기본 설치 폴더가 PATH에 없어도 claude·codex를 찾게 한다
  return process.platform === 'win32' ? withUserBins(env) : env
}

/**
 * Windows에서 에이전트 띄우기. PATH에서 찾아 셸 없이 띄우고, claude처럼 .cmd인 명령만 cmd.exe에 인자를 글자 그대로 넘긴다(winspawn.ts).
 * 못 찾으면 그 이름 그대로 띄워 Node의 ENOENT로 알린다
 */
function winAgent(l: { words: string[]; args: string[]; env: Record<string, string | undefined>; cwd: string }) {
  const [cmd = '', ...rest] = l.words
  const w = windowsSpawn(resolveWindowsCommand(cmd, l.env) ?? cmd, [...rest, ...l.args], l.env)
  return spawn(w.file, w.args, { env: l.env, cwd: l.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: w.verbatim })
}

/** 안쪽 프레임이 갈 수 있는 주소: 미리보기 파일, 문서 뷰어, Chromium에 든 PDF 뷰어 */
// 화면 플러그인의 프레임은 플러그인 주소로만. 다른 플러그인의 문서로 가면 앱 화면이 알아채고 멈춘다(PluginPanel.tsx)
const FRAME_ALLOWED = [`${PREVIEW_SCHEME}://`, `${VIEWER_SCHEME}://app/`, `${PLUGIN_SCHEME}://`, 'about:blank', 'about:srcdoc', 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/']

function hardenSession() {
  // 화면은 카메라, 마이크, 위치 같은 권한을 쓰지 않는다.
  // 허용하는 것은 앱 창이 사용자 동작으로 클립보드에 쓰는 것 하나다(링크 복사, 진단 정보 복사).
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(perm === 'clipboard-sanitized-write' && wc === win?.webContents))
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (e) => e.preventDefault())
  })
}

/** keys: 지금 쓰는 단축키(shared/shortcuts.ts), globals: 단축키마다 OS 전체에 거는가. 설정에서 바꾸면 메뉴를 다시 만든다 */
function buildMenu(keys: Record<string, string>, globals: Record<string, boolean>) {
  const send = (a: MenuAction) => () => win?.webContents.send('menu', a)
  const isMac = process.platform === 'darwin'
  // 끈 단축키('')는 accelerator를 두지 않는다
  // 전역으로 거는 단축키는 메뉴에 보이기만 하고 걸지 않는다(globalShortcut이 받는다)
  const accel = (id: string) => (keys[id] ? { accelerator: keys[id], ...(globals[id] ? { registerAccelerator: false } : {}) } : {})
  const item = (a: MenuAction & keyof typeof keys, label: string) => ({ label, click: send(a), ...accel(a) })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac
        ? [
            {
              label: app.name,
              submenu: [
                { role: 'about' as const },
                { type: 'separator' as const },
                item('settings.open', t('Settings…')),
                { type: 'separator' as const },
                { role: 'services' as const },
                { type: 'separator' as const },
                { role: 'hide' as const },
                { role: 'hideOthers' as const },
                { role: 'unhide' as const },
                { type: 'separator' as const },
                { role: 'quit' as const },
              ],
            },
          ]
        : []),
      {
        label: t('File'),
        submenu: [
          item('note.new', t('New note')),
          item('event.quick', t('Quick add event')),
          item('tab.close', t('Close tab')),
          ...(isMac ? [] : [{ type: 'separator' as const }, item('settings.open', t('Settings…'))]),
          { type: 'separator' },
          isMac ? { role: 'close', accelerator: 'Cmd+Shift+W' } : { role: 'quit' },
        ],
      },
      { role: 'editMenu', label: t('Edit') },
      {
        label: t('Go'),
        submenu: [
          item('view.work', t('Work tab')),
          item('view.chat', t('Chat')),
          item('view.notes', t('Notes')),
          item('view.calendar', t('Calendar')),
          item('view.plugins', t('Plugins')),
          { type: 'separator' },
          item('tab.next', t('Next tab')),
          item('tab.prev', t('Previous tab')),
          { type: 'separator' },
          item('focus.next', t('Next area')),
          item('focus.prev', t('Previous area')),
        ],
      },
      {
        label: t('View'),
        submenu: [
          item('palette.open', t('Command palette')),
          item('search.here', t('Search in this tab')),
          { label: t('Find files…'), click: () => finder?.show(), ...accel('files.find') },
          item('files.focus', t('Open the file view')),
          item('chat.focus', t('Chat')),
          item('agent.board', t('Write a request to the AI')),
          { label: t('Ask the AI quickly…'), click: () => asker?.show(), ...accel('ai.ask') },
          item('side.toggle', t('Toggle sidebar')),
          item('term.toggle', t('Toggle terminal')),
          item('term.new', t('New terminal')),
          { label: t('New terminal in folder…'), click: send('term.openIn') },
          item('term.next', t('Next terminal')),
          item('term.prev', t('Previous terminal')),
          { type: 'separator' },
          item('term.splitRow', t('Split terminal right')),
          item('term.splitCol', t('Split terminal down')),
          item('term.paneNext', t('Next pane')),
          item('term.panePrev', t('Previous pane')),
          { label: t('Move terminal panel right or down'), click: send('term.dock') },
          { type: 'separator' },
          item('term.groupNew', t('New terminal group')),
          item('term.groupNext', t('Next group')),
          item('term.groupPrev', t('Previous group')),
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { role: 'togglefullscreen' },
          ...(app.isPackaged ? [] : [{ type: 'separator' as const }, { role: 'toggleDevTools' as const }, { role: 'reload' as const }]),
        ],
      },
      // 윈도우·리눅스의 기본 창 메뉴에는 Ctrl+W로 창을 닫는 항목이 있어 "탭 닫기"를 가로채고, 창이 하나뿐이라 앱이 꺼진다. 그래서 직접 만든다
      isMac ? { role: 'windowMenu', label: t('Window') } : { label: t('Window'), submenu: [{ role: 'minimize' }] },
      { role: 'help', label: t('Help'), submenu: [{ label: t('Quick features guide'), click: send('guide.quick') }, { label: t('Moving to another PC'), click: send('guide.move') }] },
    ]),
  )
}

void main()
