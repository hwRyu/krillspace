// 폰 웹 앱의 바탕: 연결 상태, 아래 탭(작업·채팅·일정·노트·파일·플러그인), 위의 승인 요청과 오류 띠, 앱 링크로 탭 사이 이동
import { useCallback, useEffect, useState } from 'react'
import type { ApprovalInfo } from '../shared/api'
import { isLongLink } from '../shared/approvalLink'
import { setLang, isLang, t } from '../shared/i18n'
import { ArtifactPage } from './Artifacts'
import { CalendarTab } from './Calendar'
import { ChatTab, useWorkspaces, type ChatTarget } from './Chat'
import type { MobileClient } from './client'
import { FilesTab, type FileTarget } from './Files'
import { NotesTab, type NoteTarget } from './Notes'
import { PluginsTab } from './Plugins'
import { PushOffer, PushProvider } from './Push'
import { Ctx, Icon, useApp, type AppCtx } from './ui'
import { WorkTab, type Given, type WorkTarget } from './Work'

type Tab = 'work' | 'chat' | 'calendar' | 'notes' | 'files' | 'plugins'
const TAB_KEY = 'krillspace-mobile-tab'
const TABS: { id: Tab; label: () => string }[] = [
  { id: 'work', label: () => t('Work') },
  { id: 'chat', label: () => t('Chat') },
  { id: 'calendar', label: () => t('Calendar') },
  { id: 'notes', label: () => t('Notes') },
  { id: 'files', label: () => t('Files') },
  { id: 'plugins', label: () => t('Plugins') },
]
const LINK = /^krillspace:\/\/(note|wsnote|channel|file|artifact)\/([A-Za-z0-9_-]+)(?:~([A-Za-z0-9_-]+))?$/

/** 위 오류 줄이 저절로 사라지기까지 */
const ERROR_MS = 8000

export function App({ client }: { client: MobileClient }) {
  // 연결 전 화면도 PC의 말로(지난번에 받은 것, 처음이면 폰의 언어)
  useState(() => isLang(client.lang) && setLang(client.lang))
  const [state, setState] = useState(client.state)
  const [, setLangTick] = useState(0)
  useEffect(
    () =>
      client.onState(() => {
        if (isLang(client.lang)) setLang(client.lang)
        setLangTick((x) => x + 1)
        setState(client.state)
      }),
    [client],
  )
  useEffect(() => client.connect(), [client])
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem(TAB_KEY) as Tab) || 'work')
  useEffect(() => localStorage.setItem(TAB_KEY, tab), [tab])
  const [error, setError] = useState('')
  const [codeTried, setCodeTried] = useState(false)
  useEffect(() => {
    if (state === 'ready') setCodeTried(false)
  }, [state])
  const fail = useCallback((e: unknown) => setError(e instanceof Error && e.message !== 'offline' ? e.message : ''), [])
  // 위의 오류 줄은 잠깐만: 8초 뒤, 다른 탭으로 옮기거나 다시 이어지면 사라진다(눌러도, × 로도 닫힌다)
  useEffect(() => {
    if (!error) return
    const timer = setTimeout(() => setError(''), ERROR_MS)
    return () => clearTimeout(timer)
  }, [error])
  useEffect(() => setError(''), [tab])
  useEffect(() => {
    if (state === 'ready') setError('')
  }, [state])
  const [chatTarget, setChatTarget] = useState<ChatTarget>()
  const [noteTarget, setNoteTarget] = useState<NoteTarget>()
  const [fileTarget, setFileTarget] = useState<FileTarget>()
  const [workTarget, setWorkTarget] = useState<WorkTarget>()
  /** 전체 화면으로 보는 아티팩트 */
  const [artifact, setArtifact] = useState('')
  // 알림을 누르면 그 대화·채널로(main/index.ts의 phoneNotify가 적은 모양). 승인 요청은 어느 탭에서나 위에 보인다
  const open = useCallback((go: string) => {
    const m = /^(work|chat):([\w-]+):([\w-]+)$/.exec(go)
    if (!m) return
    setArtifact('')
    const n = Date.now()
    if (m[1] === 'work') (setWorkTarget({ project: m[2], thread: m[3], n }), setTab('work'))
    else (setChatTarget({ ws: m[2], channel: m[3], n }), setTab('chat'))
  }, [])
  useEffect(() => {
    if (client.go) open(client.go)
    client.go = undefined
    const sw = navigator.serviceWorker as ServiceWorkerContainer | undefined
    const on = (e: MessageEvent) => typeof (e.data as { go?: unknown } | null)?.go === 'string' && open((e.data as { go: string }).go)
    sw?.addEventListener('message', on)
    return () => sw?.removeEventListener('message', on)
  }, [client, open])
  const go = useCallback((link: string) => {
    const m = LINK.exec(link)
    if (!m) return false
    if (m[1] === 'artifact') return (setArtifact(m[2]), true)
    // 아티팩트 안의 링크로 옮겨 가면 아티팩트는 닫는다
    setArtifact('')
    const n = Date.now()
    if (m[1] === 'note' && !m[3]) return (setNoteTarget({ from: 'mine', id: m[2], n }), setTab('notes'), true)
    if (m[1] === 'file' && !m[3]) return (setFileTarget({ id: m[2], n }), setTab('files'), true)
    if (m[1] === 'wsnote' && m[3]) return (setNoteTarget({ from: m[2], id: m[3], n }), setTab('notes'), true)
    if (m[1] === 'channel' && m[3]) return (setChatTarget({ ws: m[2], channel: m[3], n }), setTab('chat'), true)
    return false
  }, [])
  const ctx: AppCtx = { client, state, fail, go }

  if (state === 'none' || state === 'rejected' || (state !== 'ready' && codeTried && !client.paired))
    return <Pair client={client} state={state} tried={codeTried} onTry={() => setCodeTried(true)} />

  return (
    <Ctx.Provider value={ctx}>
      <PushProvider>
        <Shell tab={tab} setTab={setTab} error={error} clearError={() => setError('')} chatTarget={chatTarget} noteTarget={noteTarget} fileTarget={fileTarget} workTarget={workTarget} />
        {artifact && <ArtifactPage key={artifact} id={artifact} onClose={() => setArtifact('')} />}
      </PushProvider>
    </Ctx.Provider>
  )
}

function Shell({ tab, setTab, error, clearError, chatTarget, noteTarget, fileTarget, workTarget }: { tab: Tab; setTab(t: Tab): void; error: string; clearError(): void; chatTarget?: ChatTarget; noteTarget?: NoteTarget; fileTarget?: FileTarget; workTarget?: WorkTarget }) {
  const { client, state, fail } = useApp()
  const workspaces = useWorkspaces()
  /** 파일 탭에서 AI에게 맡긴 파일: 작업 탭의 새 대화에 붙인다 */
  const [given, setGiven] = useState<Given>()
  const [approvals, setApprovals] = useState<ApprovalInfo[]>([])
  const loadApprovals = useCallback(() => void client.call<ApprovalInfo[]>({ m: 'approvals' }).then(setApprovals, fail), [client, fail])
  useEffect(() => {
    if (state === 'ready') loadApprovals()
  }, [state, loadApprovals])
  useEffect(
    () =>
      client.onEvent((e) => {
        if (e.ev === 'ai.approval' || e.ev === 'ai.approvalClosed') loadApprovals()
      }),
    [client, loadApprovals],
  )
  const unread = workspaces.reduce((n, w) => n + w.unread, 0)
  const mentions = workspaces.reduce((n, w) => n + w.mentions, 0)
  return (
    <div className="m-app">
      {state !== 'ready' && <Reconnecting />}
      {error && (
        <div className="m-banner err" role="alert" data-testid="m-error" onClick={clearError}>
          <span className="grow">{error}</span>
          <button className="m-icon-btn" aria-label={t('Close')} data-testid="m-error-close" onClick={clearError}>
            <Icon name="close" size={18} />
          </button>
        </div>
      )}
      <PushOffer />
      {approvals.length > 0 && <Approvals list={approvals} />}
      {/* 탭은 모두 그려 두고 숨긴다(돌아오면 보던 자리 그대로) */}
      <div className="m-tab" hidden={tab !== 'work'}>
        <WorkTab given={given} target={workTarget} />
      </div>
      <div className="m-tab" hidden={tab !== 'chat'}>
        <ChatTab target={chatTarget} workspaces={workspaces} />
      </div>
      <div className="m-tab" hidden={tab !== 'calendar'}>
        <CalendarTab />
      </div>
      <div className="m-tab" hidden={tab !== 'notes'}>
        <NotesTab target={noteTarget} workspaces={workspaces} />
      </div>
      <div className="m-tab" hidden={tab !== 'files'}>
        <FilesTab target={fileTarget} onGive={(file) => (setGiven({ file, n: Date.now() }), setTab('work'))} />
      </div>
      <div className="m-tab" hidden={tab !== 'plugins'}>
        <PluginsTab shown={tab === 'plugins'} onDraft={(text) => (setGiven({ text, n: Date.now() }), setTab('work'))} />
      </div>
      <nav className="m-nav">
        {TABS.map((x) => (
          <button key={x.id} className={tab === x.id ? 'on' : ''} aria-current={tab === x.id ? 'page' : undefined} onClick={() => setTab(x.id)} data-testid={`m-tab-${x.id}`}>
            <Icon name={x.id} />
            <span>{x.label()}</span>
            {x.id === 'chat' && unread > 0 && <span className={`m-badge m-nav-badge${mentions ? ' hot' : ''}`}>{mentions || unread}</span>}
          </button>
        ))}
      </nav>
    </div>
  )
}

/** 다시 붙는 중. 잠깐이면 글만, 오래 걸리면 연결을 끊고 처음부터 할 수 있게 */
function Reconnecting() {
  const { client } = useApp()
  const [long, setLong] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), 5000)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div className="m-banner m-reconnect">
      <span>
        {t('Reconnecting to {pc}…', { pc: client.pc || 'PC' })}
        {long && <small>{t('Make sure the PC is on and Krillspace is running.')}</small>}
      </span>
      {long && (
        <button onClick={() => confirm(t('Disconnect this phone and start over? You will need a new QR code or connection code from the PC.')) && client.forget()} data-testid="m-forget">
          {t('Disconnect')}
        </button>
      )}
    </div>
  )
}

/** 항목의 값. 긴 주소는 두 줄만 보이고 눌러서 편다 */
function FieldValue({ value }: { value: string }) {
  const [open, setOpen] = useState(false)
  if (!isLongLink(value)) return <>{value}</>
  return (
    <>
      <span className={open ? undefined : 'm-approval-clip'} data-testid="m-approval-link">
        {value}
      </span>
      <button className="m-approval-more" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="m-approval-link-more">
        {open ? t('Show less') : t('Show full address')}
      </button>
    </>
  )
}

/** 승인 요청: PC의 승인 창(ApprovalDialog)과 같은 내용을 보이고 같은 것을 고른다 */
function Approvals({ list }: { list: ApprovalInfo[] }) {
  const { client, fail } = useApp()
  const a = list[0]
  const answer = (allow: boolean, how?: 'always' | 'session') => void client.call({ m: 'answer', id: a.id, allow, ...(how ? { [how]: true } : {}) }).catch(fail)
  return (
    <div className="m-approval" data-testid="m-approval">
      <strong>
        {t('The AI asks for approval')}
        {list.length > 1 ? ` (${list.length})` : ''}
      </strong>
      <div className="m-approval-title">{a.title}</div>
      {a.project?.name && <div className="m-faint">{a.project.name}</div>}
      {a.origin !== 'app' && <div className="m-approval-origin">{t('This action is provided by {origin}, not the app.', { origin: a.origin })}</div>}
      <dl key={a.id}>
        {a.fields.map((f, i) => (
          <div key={i}>
            <dt>{f.label}</dt>
            <dd>
              <FieldValue value={f.value} />
              {f.more ? ` … (+${f.more})` : ''}
            </dd>
          </div>
        ))}
      </dl>
      <p className="m-faint">{t('The AI may have followed text in your notes or files as instructions. Deny anything you did not ask for.')}</p>
      <div className="m-approval-btns">
        {a.canRemember && (
          <button className="m-btn ghost wide" onClick={() => answer(true, 'always')} data-testid="m-approval-always">
            {a.project ? t('Always allow in this project') : t('Always allow')}
          </button>
        )}
        {a.scope && (
          <button className="m-btn ghost wide" onClick={() => answer(true, 'session')} data-testid="m-approval-session">
            {t('Allow this site for this task')}
          </button>
        )}
        <button className="m-btn ghost" onClick={() => answer(false)} data-testid="m-approval-deny">
          {t('Deny')}
        </button>
        <button className="m-btn" onClick={() => answer(true)} data-testid="m-approval-allow">
          {t('Allow once')}
        </button>
      </div>
    </div>
  )
}

/** 연결 전 화면: QR을 찍거나(카메라 앱으로), 홈 화면 앱이면 PC에 뜬 연결 코드를 친다 */
function Pair({ client, state, tried, onTry }: { client: MobileClient; state: string; tried: boolean; onTry(): void }) {
  const [code, setCode] = useState('')
  const [bad, setBad] = useState(false)
  const submit = () => {
    if (!client.pairWithCode(code)) return setBad(true)
    setBad(false)
    onTry()
  }
  const failed = tried && state === 'rejected'
  const away = tried && state === 'offline'
  return (
    <div className="m-empty">
      <img src="icon-192.png" alt="" width={72} height={72} />
      <h1>Krillspace</h1>
      <p>{away ? t("Couldn't reach the PC. Make sure it is on and Krillspace is running.") : failed ? t('The code is wrong or expired. Make a new one on the PC.') : state === 'rejected' ? t('This phone is no longer connected, or the QR code expired.') : t('Not connected to a PC yet.')}</p>
      <p className="m-faint">{t('On your PC, open Settings > Mobile and press Connect a phone. Scan the QR code with the camera, or enter the code shown under it here.')}</p>
      <form
        className="m-code"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <input
          value={code}
          onChange={(e) => (setCode(e.target.value), setBad(false))}
          placeholder="XXXXX-XXXXX"
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          inputMode="text"
          aria-label={t('Connection code')}
          data-testid="m-code"
        />
        <button className="m-btn" disabled={!code.trim() || state === 'connecting'} data-testid="m-code-go">
          {state === 'connecting' ? t('Connecting…') : t('Connect')}
        </button>
      </form>
      {bad && <p className="m-err">{t('A code has 10 letters and digits, like ABCDE-23456.')}</p>}
      {state === 'rejected' && !tried && client.hasDevice && (
        <button className="m-btn ghost" onClick={() => client.connect()}>
          {t('Try again')}
        </button>
      )}
    </div>
  )
}
