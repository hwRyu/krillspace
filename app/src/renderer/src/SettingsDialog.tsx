// 앱 설정 창. 이 기기의 설정을 한곳에 모은다. 워크스페이스마다의 설정은 워크스페이스 설정 창에 있고 여기서 연다.
import { useCallback, useEffect, useState } from 'react'
import { BackupSettings } from './Backup'
import type { AiStatus, ConnectorDraft, ContentIndexStatus, AppInfo, AppSettingsView, SettingKey, WorkspaceInfo } from '../../shared/api'
import { UpdateSettings } from './UpdateSettings'
import { cmd, type DataLocationView, type LoginItemView } from './api'
import { AiLocalSettings } from './AiSettings'
import { ConnectorsPanel } from './ConnectorsPanel'
import { PluginsPanel } from './PluginsPanel'
import { LANGS, t } from '../../shared/i18n'
import { CalendarSettings } from './Calendar'
import { Help, Icon, IconButton } from './Icon'
import { commandTitle } from './Palette'
import { useAllowedActions } from './allowed'
import { useFileScope } from './SearchScope'
import { canBeGlobal, defaultKey, isMacUi, keyFromEvent, keyLabel, keyOfCode, SHORTCUTS } from '../../shared/shortcuts'
import { AgentSetup, type TerminalTyper } from './AgentSetup'
import { MobileSettings } from './MobileSettings'

type Section = 'general' | 'keys' | 'account' | 'network' | 'mobile' | 'files' | 'term' | 'calendar' | 'ai' | 'connectors' | 'plugins' | 'diag'

const SECTIONS: [Section, string][] = [
  ['general', t('General')],
  ['keys', t('Keyboard shortcuts')],
  ['account', t('Account & workspaces')],
  ['network', t('Network')],
  ['mobile', t('Mobile')],
  ['files', t('File search')],
  ['term', t('Terminal')],
  ['calendar', t('Calendar')],
  ['ai', 'AI'],
  ['connectors', t('MCP servers')],
  ['plugins', t('Plugins')],
  ['diag', t('Diagnostics')],
]

const IDENTITY: Record<AppInfo['identity']['state'], string> = { none: t('Not created yet'), pending: t('Being created (confirmation pending)'), ready: t('Created'), rebind: t('Must be entered again on this device') }
const ROLE: Record<string, string> = { admin: t('Admin'), member: t('Member'), readonly: t('Read-only') }
const PHASE: Record<string, string> = { joining: t('Joining'), refused: t('Wrong password'), revoked: t('No longer a member') }
const FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24]
/** debug 로그를 켤 수 있는 모듈 */
const LOG_MODULES: [string, string][] = [
  ['core', t('Core')],
  ['note', t('Notes')],
  ['file', t('Files')],
  ['term', t('Terminal')],
  ['mcp', t('AI integration')],
  ['connector', t('MCP servers')],
  ['plugin', t('Plugins')],
  ['sync', t('Sync')],
  ['net', t('Network')],
  ['chat', t('Chat')],
  ['wsnote', t('Shared notes')],
]

interface Props {
  info: AppInfo | null
  /** 처음 보일 칸. 없으면 일반 */
  section?: Section
  /** AI가 채운 MCP 서버 초안(오면 MCP 서버 탭의 추가 양식으로 연다)과, 양식이 받아 갔다는 알림 */
  connectorDraft?: ConnectorDraft | null
  onConnectorDraftTaken?(): void
  /** 노트의 미리보기(이 창의 화면 설정) */
  preview: boolean
  onPreview(on: boolean): void
  /** 바뀐 설정을 앱에 알린다(터미널의 글자 크기처럼 화면이 따르는 것) */
  onChanged(s: AppSettingsView): void
  onRecovery(): void
  /** 화면 아래의 짧은 알림 */
  onNotice?(text: string): void
  onWorkspace(mode: { kind: 'create' } | { kind: 'join' } | { kind: 'settings'; ws: WorkspaceInfo }): void
  onCopyDiag(): void
  /** 플러그인 개발 문서를 노트로 연다(설정 창은 닫힌다) */
  onPluginGuide?(): void
  /** 터미널 새 탭에 명령을 넣는다(에이전트 설치·로그인) */
  onTerminal: TerminalTyper
  onBundle(file: string): void
  onError(e: unknown): void
  flash(text: string): void
  onClose(): void
  /** 화면 언어를 바꿨다(앱이 노트를 저장하고 화면을 다시 읽는다) */
  onLanguage(): void
}

/** 업무마다 둘 AI 대화 수(칸을 벗어나거나 Enter를 치면 저장) */
function ThreadKeep({ value, disabled, onSave }: { value: number; disabled: boolean; onSave(v: number): void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const save = () => {
    const v = Math.round(Number(text))
    if (Number.isFinite(v) && v !== value) onSave(Math.max(10, Math.min(2000, v)))
    else setText(String(value))
  }
  return <input id="settings-thread-keep" data-testid="settings-thread-keep" type="number" min={10} max={2000} step={10} disabled={disabled} value={text} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} />
}

/** 긴 작업을 끊는 분(1~1440). 칸을 떠나거나 Enter를 누르면 저장 */
function LimitMinutes({ value, disabled, onSave }: { value: number; disabled: boolean; onSave(v: number): void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const save = () => {
    const v = Math.round(Number(text))
    if (Number.isFinite(v) && v !== value) onSave(Math.max(1, Math.min(1440, v)))
    else setText(String(value))
  }
  return <input id="settings-agent-limit-min" data-testid="settings-agent-limit-min" type="number" min={1} max={1440} step={5} disabled={disabled} value={text} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} />
}

/** 파일 내용 색인의 상태: 넣은 파일 수, 만드는 중인지, 지금 다시 훑기 */
type FirewallState = 'allowed' | 'missing' | 'off' | 'unsupported' | 'dev'

/** 이 PC 방화벽에 앱의 들어오는 연결 허용(설정 > 네트워크). 단추를 누르면 OS가 관리자 권한 창을 띄운다 */
function FirewallRow({ onError, flash }: { onError(e: unknown): void; flash(text: string): void }) {
  const [st, setSt] = useState<FirewallState | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void cmd('net.firewall', {}).then((r) => setSt(r.state), () => setSt(null))
  }, [])
  const change = (on: boolean) => {
    setBusy(true)
    cmd('net.firewallSet', { on })
      .then((r) => {
        setSt(r.state)
        flash(on ? t('Allowed in this PC firewall') : t('Removed from this PC firewall'))
      }, onError)
      .finally(() => setBusy(false))
  }
  if (st === null) return null
  const text: Record<FirewallState, string> = {
    allowed: t('This PC firewall allows connections to this app.'),
    missing: t('This PC firewall has no rule for this app. Allow it if other devices cannot connect to this one.'),
    off: t("This PC's firewall is off, so nothing needs to be allowed."),
    unsupported: t("Change this OS's firewall in its own settings."),
    dev: t('Only the installed app can change the firewall.'),
  }
  const can = st === 'allowed' || st === 'missing'
  return (
    <div className="settings-line" data-testid="settings-firewall" data-state={st}>
      <span>{t('PC firewall')}</span>
      <span className="faint" data-testid="settings-firewall-state">{text[st]}</span>
      {can && (
        <>
          <IconButton icon="check" label={t('Allow this app in the PC firewall (asks for administrator permission)')} data-testid="settings-firewall-add" disabled={busy || st === 'allowed'} onClick={() => change(true)} />
          <IconButton icon="trash" label={t('Remove this app from the PC firewall (asks for administrator permission)')} data-testid="settings-firewall-remove" disabled={busy || st === 'missing'} onClick={() => change(false)} />
        </>
      )}
    </div>
  )
}

function ContentIndexState({ onError }: { onError(e: unknown): void }) {
  const [st, setSt] = useState<ContentIndexStatus | null>(null)
  useEffect(() => {
    const load = () => void cmd('file.indexStatus', {}).then(setSt, onError)
    load()
    const timer = setInterval(load, 2000)
    return () => clearInterval(timer)
  }, [onError])
  if (!st) return null
  return (
    <div className="dialog-row" data-testid="settings-content-state" data-state={st.running ? 'running' : st.done ? 'done' : 'waiting'}>
      <span className="faint">
        {st.running ? t('Reading documents… {count} files so far', { count: st.files }) : st.done ? t('{count} files are searchable.', { count: st.files }) : t('Waiting to read documents.')}
      </span>
      <span className="spacer" />
      <IconButton icon="reset" label={t('Read again now')} data-testid="settings-content-reindex" disabled={st.running} onClick={() => cmd('file.reindex', {}).then(setSt, onError)} />
    </div>
  )
}

/** Electron 단축키 표기를 이 OS의 글로 */
const keyText = (k: string) => keyLabel(k, isMacUi())

const KEY_GROUPS: [ShortcutGroup, string][] = [
  ['app', t('App')],
  ['move', t('Moving around')],
  ['agent', t('Agent')],
  ['terminal', t('Terminal')],
]
type ShortcutGroup = (typeof SHORTCUTS)[number]['group']

/** 걸지 못한 전역 단축키를 알리는 글의 testid(앞서 있던 셋은 이름을 그대로 둔다) */
const FAILED_TESTID: Record<string, string> = { 'quick.open': 'shortcut-quick-failed', 'files.find': 'shortcut-find-failed', 'ai.ask': 'shortcut-ask-failed' }

/**
 * 단축키 목록: 누른 뒤 새 키 조합을 누르면 바꾼다. Esc는 그만두기.
 * 지구본 단추는 그 단축키를 앱이 뒤에 있어도 듣게(전역) 켜고 끈다. 화면 한 곳에서만 듣는 것(local)에는 없다
 */
function Shortcuts({ keys, fixed, globals, onSet, onGlobal, onResetAll }: { keys: Record<string, string>; fixed: string[]; globals: AppSettingsView['globals']; onSet(id: string, key: string | null): void; onGlobal(id: string, global: boolean): void; onResetAll(): void }) {
  const mac = isMacUi()
  const [recording, setRecording] = useState<string | null>(null)
  const changed = SHORTCUTS.some((s) => keys[s.id] !== defaultKey(s, mac) || (globals.on[s.id] ?? false) !== (s.where === 'global'))
  return (
    <>
      <p className="faint shortcut-note" data-testid="shortcut-global-note">
        <Icon name="globe" /> {t('Works even when the app is in the background')}
        <Help text={t('Turn the globe on and the shortcut works from any app, even when Krillspace is behind other windows or closed to the tray. While Krillspace runs, other apps cannot use that key combination. Turn it off and the shortcut works only while you are looking at the Krillspace window.')} testid="shortcut-global-help" />
      </p>
      {KEY_GROUPS.map(([group, title]) => (
        <div key={group}>
          <h3>{title}</h3>
          <ul className="shortcut-list">
            {SHORTCUTS.filter((s) => s.group === group).map((s) => {
              const key = keys[s.id] ?? ''
              const isDefault = key === defaultKey(s, mac)
              // 실행 환경이 정해 둔 것(시험의 빠른 메모)은 바꾸지 못한다
              const isFixed = fixed.includes(s.id)
              const isGlobal = globals.on[s.id] ?? false
              return (
                <li key={s.id} data-testid={`shortcut-${s.id}`}>
                  <span className="shortcut-name">
                    {t(s.label)}
                    {globals.failed.includes(s.id) && key && (
                      <span className="error" data-testid={FAILED_TESTID[s.id] ?? `shortcut-failed-${s.id}`}>
                        {' '}
                        {t('Another app is using this shortcut. Choose a different one.')}
                      </span>
                    )}
                  </span>
                  {canBeGlobal(s) ? (
                    <IconButton
                      icon="globe"
                      className={`shortcut-global${isGlobal ? ' on' : ''}`}
                      label={isGlobal ? t('Works even when the app is in the background. Click to use it only in the app window.') : t('Works only in the app window. Click to make it work even when the app is in the background.')}
                      data-testid={`shortcut-global-${s.id}`}
                      role="switch"
                      aria-checked={isGlobal}
                      disabled={isFixed}
                      onClick={() => onGlobal(s.id, !isGlobal)}
                    />
                  ) : (
                    <span className="shortcut-global-none" />
                  )}
                  <button
                    disabled={isFixed}
                    className={`shortcut-key${recording === s.id ? ' recording' : ''}${key ? '' : ' off'}`}
                    data-testid={`shortcut-key-${s.id}`}
                    title={t('Click, then press the new keys. Esc cancels.')}
                    onClick={() => setRecording(recording === s.id ? null : s.id)}
                    onBlur={() => setRecording((r) => (r === s.id ? null : r))}
                    onKeyDown={(e) => {
                      if (recording !== s.id) return
                      e.preventDefault()
                      e.stopPropagation()
                      if (e.key === 'Escape') return setRecording(null)
                      // 수식 키만 누른 것은 다음 키를 기다린다
                      const bare = keyOfCode(e.nativeEvent.code)
                      if (!bare) return
                      setRecording(null)
                      // 쓸 수 없는 조합(수식 키 없는 글자 등)도 보내서 메인이 까닭을 알리게 한다(CORE-0019)
                      onSet(s.id, keyFromEvent(e.nativeEvent, mac) ?? bare)
                    }}
                  >
                    {recording === s.id ? t('Press keys…') : key ? keyLabel(key, mac) : t('Off')}
                  </button>
                  <span className="shortcut-tools">
                    {key && !isFixed && <IconButton icon="close" label={t('Turn off this shortcut')} data-testid={`shortcut-off-${s.id}`} onClick={() => onSet(s.id, '')} />}
                    {!isDefault && !isFixed && <IconButton icon="reset" label={t('Back to default ({key})', { key: keyLabel(defaultKey(s, mac), mac) })} data-testid={`shortcut-reset-${s.id}`} onClick={() => onSet(s.id, null)} />}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
      <h3>{t('Other keys')}</h3>
      <ul className="key-help" data-testid="key-help">
        {[
          [mac ? '⌃1 – ⌃9' : 'Alt+1 – Alt+9', t('Go to tab 1 to 9 (9 is the last). In Chat, the channels in the list')],
          ['Ctrl+PageDown / PageUp', t('Next or previous tab')],
          ['↑ ↓  Home End', t('Move through the side list (from the search box too)')],
          [t('Space'), t('Take a quick look (a tab that the next pick replaces)')],
          ['Enter', t('Open in a tab that stays')],
          ['← →', t('Fold or unfold a folder, or go to the folder above')],
          [mac ? 'Shift+F10' : 'Shift+F10 / ≣', t('Open the menu of the row (like a right-click)')],
          ['Esc', t('Close a menu or dialog, or clear the search box')],
        ].map(([k, what]) => (
          <li key={k} style={{ display: 'contents' }}>
            <kbd>{k}</kbd>
            <span>{what}</span>
          </li>
        ))}
      </ul>
      <div className="dialog-row">
        <span className="spacer" />
        <button data-testid="shortcuts-reset-all" disabled={!changed} onClick={onResetAll}>
          {t('Reset all')}
        </button>
      </div>
    </>
  )
}

export function SettingsDialog(p: Props) {
  const [section, setSection] = useState<Section>(p.section ?? 'general')
  // AI가 채운 MCP 서버 초안이 오면 MCP 서버 탭으로 간다(설정 창이 이미 다른 탭으로 열려 있어도)
  useEffect(() => {
    if (p.connectorDraft) setSection('connectors')
  }, [p.connectorDraft])
  const [s, setS] = useState<AppSettingsView | null>(null)
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([])
  const [ai, setAi] = useState<AiStatus | null>(null)
  const [debug, setDebug] = useState<string[]>([])
  const [port, setPort] = useState('')
  const { onChanged, onError } = p

  const took = useCallback(
    (next: AppSettingsView) => {
      setS(next)
      setPort(String(next.sync.port))
      onChanged(next)
    },
    [onChanged],
  )
  const apply = (job: Promise<AppSettingsView>) => job.then(took, onError)

  useEffect(() => {
    cmd('settings.get', {}).then(took, onError)
    cmd('ws.list', {}).then(setWorkspaces, onError)
    cmd('ai.status', {}).then(setAi, onError)
    cmd('diag.summary', {}).then((d) => setDebug(Array.isArray(d['debugModules']) ? (d['debugModules'] as string[]) : []), onError)
    // 창을 열 때 한 번만 읽는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && p.onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [p])

  const locked = (k: SettingKey) => !!s?.locked.includes(k)
  const Locked = ({ k }: { k: SettingKey }) => (locked(k) ? <span className="faint">{t('Locked by the environment')}</span> : null)
  const portNumber = Number(port)
  const portOk = Number.isInteger(portNumber) && portNumber >= 1024 && portNumber <= 65535

  return (
    <div className="overlay" onMouseDown={p.onClose}>
      <div className="dialog settings" role="dialog" aria-label={t('Settings')} data-testid="settings" onMouseDown={(e) => e.stopPropagation()}>
        <nav className="settings-nav" role="tablist" aria-orientation="vertical">
          <h2>{t('Settings')}</h2>
          {SECTIONS.map(([id, title]) => (
            <button key={id} role="tab" aria-selected={section === id} className={section === id ? 'on' : ''} data-testid={`settings-tab-${id}`} onClick={() => setSection(id)}>
              {title}
            </button>
          ))}
          <button className="ghost settings-close" onClick={p.onClose}>
            {t('Close')}
          </button>
        </nav>

        <div className="settings-body" data-testid="settings-body">
          {!s ? (
            <p className="faint">{t('Reading…')}</p>
          ) : section === 'general' ? (
            <>
              <UpdateSettings s={s} apply={apply} onError={onError} />

              <StartupSettings onError={onError} />

              <WorkspaceDataSection onError={onError} />

              <h3>{t('Display')}</h3>
              <label className="settings-line">
                <span>{t('Language')}</span>
                <select
                  data-testid="settings-language"
                  value={s.language}
                  onChange={(e) => {
                    const language = e.target.value as AppSettingsView['language']
                    cmd('settings.set', { language }).then(() => p.onLanguage(), onError)
                  }}
                >
                  {LANGS.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="settings-line">
                <span>{t('Theme')}</span>
                <select data-testid="settings-theme" value={s.theme} onChange={(e) => apply(cmd('settings.set', { theme: e.target.value as AppSettingsView['theme'] }))}>
                  <option value="system">{t('Follow system')}</option>
                  <option value="light">{t('Light')}</option>
                  <option value="dark">{t('Dark')}</option>
                </select>
              </label>
              <label className="check">
                <input type="checkbox" data-testid="settings-preview" checked={p.preview} onChange={(e) => p.onPreview(e.target.checked)} />
                {t('Show formatting while writing notes (preview)')}
              </label>

              <h3>{t('Notifications')}</h3>
              <label className="check">
                <input type="checkbox" data-testid="settings-notify" checked={s.notify} disabled={locked('notify')} onChange={(e) => apply(cmd('settings.set', { notify: e.target.checked }))} />
                {t('Show mentions and replies as system notifications')}
              </label>
              <Locked k="notify" />
              <label className="check">
                <input type="checkbox" data-testid="settings-meeting-hold" checked={s.meeting.hold} onChange={(e) => apply(cmd('settings.set', { meetingHold: e.target.checked }))} />
                {t('During an event on my calendar, hold chat notifications and show them when it ends')}
              </label>
              <label className="check">
                <input type="checkbox" data-testid="settings-meeting-share" checked={s.meeting.share} onChange={(e) => apply(cmd('settings.set', { meetingShare: e.target.checked }))} />
                {t('Show workspace members that I am busy (event names are not shared)')}
              </label>

              <BackupSettings onError={onError} onNotice={p.onNotice} />

              <h3>{t('Quick capture')}</h3>
              <p className="faint">{t('A small window for jotting down a task, note, event or message, even when the app is in the background.')}</p>
              <div className="dialog-row">
                <span data-testid="settings-quick-key">{s.quick.key === 'off' ? t('No shortcut') : keyText(s.quick.key)}</span>
                <button className="ghost" data-testid="settings-quick-keys" onClick={() => setSection('keys')}>
                  {t('Change in Keyboard shortcuts')}
                </button>
                <IconButton icon="external" label={t('Open quick capture')} data-testid="settings-quick-open" onClick={() => void cmd('quick.show', {})} />
              </div>
              {!s.quick.ok && <p className="error" data-testid="settings-quick-failed">{t('Another app is using this shortcut. Choose a different one.')}</p>}
              <Locked k="quickKey" />
            </>
          ) : section === 'keys' ? (
            <>
            <p className="settings-guide-line">
              <button type="button" className="link" data-testid="settings-quick-guide" onClick={() => window.dispatchEvent(new Event('krillspace:quick-guide'))}>
                {t('See the quick features guide')}
              </button>
            </p>
            <Shortcuts keys={s.shortcuts} fixed={s.globals.fixed} globals={s.globals} onSet={(id, key) => apply(cmd('settings.setShortcut', { id, key }))} onGlobal={(id, global) => apply(cmd('settings.setShortcutGlobal', { id, global }))} onResetAll={() => apply(cmd('settings.reset', { key: 'shortcuts' }))} />
            </>
          ) : section === 'account' ? (
            <>
              <h3>{t('Recovery key')}</h3>
              <div className="dialog-row">
                <span data-testid="settings-identity">{p.info ? IDENTITY[p.info.identity.state] : ''}</span>
                <button onClick={p.onRecovery}>{t('Manage recovery key')}</button>
              </div>

              <h3>{t('This device')}</h3>
              <div className="dialog-row">
                <span className="faint">{t('Device ID')}</span>
                <span className="mono">{p.info?.device}</span>
              </div>

              <h3>{t('Workspaces')}</h3>
              <ul className="plain-list" data-testid="settings-workspaces">
                {workspaces.map((w) => (
                  <li key={w.id}>
                    <span>
                      {w.name || t('(joining)')}
                      <span className="faint">
                        {' '}
                        · {PHASE[w.phase] ?? (w.role ? ROLE[w.role] : '')} · {t('{count} members', { count: w.members })}
                      </span>
                    </span>
                    <button className="link" onClick={() => p.onWorkspace({ kind: 'settings', ws: w })}>
                      {t('Settings')}
                    </button>
                  </li>
                ))}
                {workspaces.length === 0 && (
                  <li>
                    <span className="faint">{t('You have not joined any workspace.')}</span>
                  </li>
                )}
              </ul>
              <div className="dialog-row">
                <button disabled={p.info?.identity.state !== 'ready'} onClick={() => p.onWorkspace({ kind: 'create' })}>
                  {t('Create workspace')}
                </button>
                <button disabled={p.info?.identity.state !== 'ready'} onClick={() => p.onWorkspace({ kind: 'join' })}>
                  {t('Join…')}
                </button>
              </div>
            </>
          ) : section === 'network' ? (
            <>
              <h3>
                {t('Accept connections from other devices')}{' '}
                <Help
                  testid="settings-network-help"
                  text={`${t('Members\' apps connect to this port to sync directly with this device. Change it only if another program uses it; the new port applies after a restart.')} ${t('Finding devices on this network finds members on the same router or office network by itself. Turn it off on public Wi-Fi.')} ${t('Items marked as fixed were set when the app was launched (KRILLSPACE_ environment variables) and cannot be changed here.')}`}
                />
              </h3>
              <form
                className="settings-line"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (portOk) apply(cmd('settings.set', { syncPort: portNumber }))
                }}
              >
                <span>{t('Listening port')}</span>
                <input className="mono" data-testid="settings-port" inputMode="numeric" value={port} maxLength={5} disabled={locked('syncPort')} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} />
                <button type="submit" data-testid="settings-port-save" disabled={locked('syncPort') || !portOk || portNumber === s.sync.port}>
                  {t('Change')}
                </button>
                {s.sync.port !== 47801 && !locked('syncPort') && (
                  <button type="button" className="link" onClick={() => apply(cmd('settings.reset', { key: 'syncPort' }))}>
                    {t('Reset to default')}
                  </button>
                )}
              </form>
              <p className="faint" data-testid="settings-listening">
                {s.sync.listening === null ? t('Not listening now (no workspace).') : t('Listening on port: {port}', { port: s.sync.listening })} <Locked k="syncPort" />
              </p>
              <FirewallRow onError={onError} flash={p.flash} />
              <label className="check">
                <input type="checkbox" data-testid="settings-lan" checked={s.sync.lan} disabled={locked('lan')} onChange={(e) => apply(cmd('settings.set', { lan: e.target.checked }))} />
                {t('Find devices on the same network automatically')}
              </label>
              <Locked k="lan" />
              <label className="check">
                <input type="checkbox" data-testid="settings-rtc" checked={s.sync.rtc} disabled={locked('rtc')} onChange={(e) => apply(cmd('settings.set', { rtc: e.target.checked }))} />
                {t('Connect to devices on other networks with WebRTC')}
              </label>
              <Locked k="rtc" />
              <p className="faint">{t("Uses the STUN, TURN and signaling servers set in each workspace's settings.")}</p>
              {(s.restart.includes('syncPort') || s.restart.includes('lan')) && (
                <p className="banner" data-testid="settings-restart">
                  {t('Changes take effect after you restart the app.')}
                </p>
              )}
            </>
          ) : section === 'mobile' ? (
            <MobileSettings onError={onError} />
          ) : section === 'files' ? (
            <>
              <h3>
                {t('Where to find file names')}{' '}
                <Help testid="settings-names-help" text={t("All of this computer uses the computer's own file search (Spotlight on Mac, Everything on Windows). On Windows without Everything, or if you choose to, the app indexes the file names on the drives itself. Only the folders below searches just those folders, with the app's own index of their file names.")} />
              </h3>
              <div className="settings-radio" role="radiogroup" data-testid="settings-name-scope">
                <label className="check">
                  <input type="radio" name="name-scope" data-testid="settings-name-scope-folders" checked={s.scan.names === 'folders'} onChange={() => apply(cmd('settings.set', { nameScope: 'folders' }))} />
                  {t('Only the folders below')}
                </label>
                <label className="check">
                  <input type="radio" name="name-scope" data-testid="settings-name-scope-all" checked={s.scan.names === 'all'} onChange={() => apply(cmd('settings.set', { nameScope: 'all' }))} />
                  {t('All of this computer')}
                </label>
              </div>
              {s.searchTool && s.scan.names === 'all' && (
                <label className="check settings-sub" title={t("Index the drives with the app's own index instead of Everything. Uses some memory (about 50 MB per million files).")}>
                  <input type="checkbox" data-testid="settings-own-index" checked={s.scan.own} onChange={(e) => apply(cmd('settings.set', { ownIndex: e.target.checked }))} />
                  {t("Use the app's own index even if Everything is installed")}
                </label>
              )}
              <SearchNow />
              <h3>
                {t('Folders to scan')} <Help testid="settings-scan-help" text={t('File names are searched in these folders when "Only the folders below" is chosen, and document contents are always searched only in these folders. Tick Subfolders to include the folders inside.')} />
              </h3>
              <ul className="plain-list" data-testid="settings-roots">
                {s.scan.roots.map((r) => (
                  <li key={r.id}>
                    <span className="mono settings-path">
                      {r.path}
                      {!r.ok && <span className="faint"> · {t('Folder not found')}</span>}
                    </span>
                    <label className="check" title={t('Also search the folders inside this folder')}>
                      <input type="checkbox" data-testid="settings-root-deep" checked={r.deep} disabled={locked('scanRoots')} onChange={(e) => apply(cmd('settings.setScanDeep', { id: r.id, deep: e.target.checked }))} />
                      {t('Subfolders')}
                    </label>
                    <button className="link warn" disabled={locked('scanRoots')} onClick={() => apply(cmd('settings.removeScanRoot', { id: r.id }))}>
                      {t('Remove')}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="dialog-row">
                <button data-testid="settings-root-add" disabled={locked('scanRoots')} onClick={() => apply(cmd('settings.addScanRoot', {}))}>
                  {t('Add folder')}
                </button>
                {s.scan.custom && !locked('scanRoots') && (
                  <button className="link" onClick={() => apply(cmd('settings.reset', { key: 'scanRoots' }))}>
                    {t('Reset to default')}
                  </button>
                )}
                <Locked k="scanRoots" />
              </div>
              <h3>
                {t('Content search')}{' '}
                <Help
                  testid="settings-content-help"
                  text={t('Reads the text of text files, Word, Excel, PowerPoint, Hangul and PDF documents in the folders above so you and AI can search inside them. The text is kept on this device, locked with its storage key. Scanned PDFs have no text to read.')}
                />
              </h3>
              <label className="check">
                <input type="checkbox" data-testid="settings-content-index" checked={s.scan.content} onChange={(e) => apply(cmd('settings.set', { contentIndex: e.target.checked }))} />
                {t('Search inside documents')}
              </label>
              {s.scan.content && <ContentIndexState onError={onError} />}
              {s.searchTool && (
                <>
                  <h3>{t('Where Everything is (es.exe)')}</h3>
                  <div className="dialog-row folder-row">
                    {s.searchTool.path ? <span className="mono">{s.searchTool.path}</span> : <span className="faint">{t('Not chosen. The app looks for es.exe in PATH.')}</span>}
                  </div>
                  <EverythingState />
                  <div className="dialog-row">
                    <button onClick={() => apply(cmd('settings.pickSearchTool', {}))}>{t('Choose es.exe')}</button>
                    {s.searchTool.path && (
                      <button className="link" onClick={() => apply(cmd('settings.reset', { key: 'searchTool' }))}>
                        {t('Reset to default')}
                      </button>
                    )}
                  </div>
                  {s.restart.includes('searchTool') && <p className="banner">{t('Changes take effect after you restart the app.')}</p>}
                </>
              )}
            </>
          ) : section === 'term' ? (
            <>
              <h3>{t('Shell')}</h3>
              <div className="settings-line">
                <select data-testid="settings-shell" value={s.term.shell} disabled={locked('shell')} onChange={(e) => apply(cmd('settings.set', { shell: e.target.value }))}>
                  {s.term.shells.map((sh) => (
                    <option key={sh.id} value={sh.id}>
                      {sh.id === 'default' ? t('Default shell ({path})', { path: sh.path }) : sh.path}
                    </option>
                  ))}
                </select>
                <button disabled={locked('shell')} onClick={() => apply(cmd('settings.pickShell', {}))}>
                  {t('Choose…')}
                </button>
              </div>
              <p className="faint">
                {t('Applies to terminals you open from now on.')} <Locked k="shell" />
              </p>

              <h3>{t('Font')}</h3>
              <label className="settings-line">
                <span>{t('Size')}</span>
                <select data-testid="settings-font" value={s.term.fontSize} onChange={(e) => apply(cmd('settings.set', { termFontSize: Number(e.target.value) }))}>
                  {FONT_SIZES.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>

              <h3>
                {t('Panel')}{' '}
                <Help
                  testid="settings-panel-help"
                  text={t('Split a tab into panes with the buttons in the terminal bar, and move between panes and tabs with the keys in Keyboard shortcuts. Drag the line between panes or the edge of the panel to resize. The panel can sit at the bottom or on the right.')}
                />
              </h3>
              <label className="settings-line">
                <span>{t('Position')}</span>
                <select data-testid="settings-dock" value={s.term.dock} onChange={(e) => apply(cmd('settings.set', { termDock: e.target.value as 'bottom' | 'right' }))}>
                  <option value="bottom">{t('Bottom')}</option>
                  <option value="right">{t('Right')}</option>
                </select>
                <button data-testid="settings-size-reset" onClick={() => apply(cmd('settings.reset', { key: 'termSize' }))}>
                  {t('Reset size')}
                </button>
              </label>

              <h3>
                {t('On restart')} <Help testid="settings-restore-help" text={t('Brings back tabs, their names, splits, groups and folders. Shells start fresh: programs that were running and what was on the screen do not come back, and tabs you closed yourself are not restored.')} />
              </h3>
              <label className="settings-line">
                <input type="checkbox" data-testid="settings-restore" checked={s.term.restore} onChange={(e) => apply(cmd('settings.set', { termRestore: e.target.checked }))} />
                <span>{t('Restore tabs, names and split layout')}</span>
              </label>
              <p className="faint">{t('Shells start fresh. Running programs and screen contents are not restored.')}</p>
            </>
          ) : section === 'ai' ? (
            <>
              <h3>{t("AI agents run in the app's terminal")}</h3>
              <p data-testid="settings-ai">
                {ai === null ? '' : ai.running ? t('Accepting connections · {tools} tools · {terminals} open terminals', { tools: ai.tools, terminals: ai.terminals }) : t('Could not start the local connection server (MCP-0001).')}
              </p>
              <p className="faint">{t("When you run claude in the app's terminal, it connects to the app automatically. No settings file is added to your folders, and the folder's own .claude settings and .mcp.json still apply.")}</p>

              <AiLocalSettings onError={onError} />

              <h3>
                {t('Agent')} <Help testid="settings-agent-help" text={t('The AI features of this app (the Work tab, the sparkle menus, quick ask, AI in notes) hand the work to an agent program on this computer: Claude Code or Codex. It has to be installed and signed in. The app never calls a model itself.')} />
              </h3>
              <div className="settings-line agent-pick" role="radiogroup" aria-label={t('Agent')}>
                {(
                  [
                    ['claude', 'Claude Code'],
                    ['codex', 'Codex'],
                  ] as const
                ).map(([v, label]) => (
                  <label key={v} className="check">
                    <input type="radio" name="agent-pick" data-testid={`agent-pick-${v}`} checked={s.agent.command === v} onChange={() => apply(cmd('settings.set', { agentCommand: v }))} />
                    {label}
                  </label>
                ))}
              </div>
              {s.agent.command === 'codex' && <p className="faint" data-testid="agent-codex-note">{t('With Codex, MCP servers and skills you keep in a work are not passed in yet. Your own Codex settings (~/.codex/config.toml) apply.')}</p>}
              <AgentSetup command={s.agent.command} onTerminal={p.onTerminal} onError={onError} />
              {/* 예전 판에서 다른 명령으로 바꿔 둔 기기: 바꾸는 칸은 없애고 되돌리는 단추만 둔다 */}
              {s.agent.command !== 'claude' && s.agent.command !== 'codex' && (
                <div className="dialog-row" data-testid="agent-custom">
                  <span>
                    {t('This computer is set to run another command instead:')} <code>{s.agent.command}</code>
                  </span>
                  <span className="spacer" />
                  <button data-testid="agent-custom-reset" onClick={() => apply(cmd('settings.set', { agentCommand: 'claude' }))}>
                    {t('Go back to Claude Code')}
                  </button>
                </div>
              )}

              <h3>
                {t('Long tasks')} <Help text={t('How long the agent may run when you hand it work in the Work tab, a schedule or the DB AI. When it is stopped, the conversation shows why and you can ask it to continue.')} />
              </h3>
              <div className="settings-line agent-limit" role="radiogroup" aria-label={t('Long tasks')}>
                {(
                  [
                    ['idle', t('Stop only if the agent hangs')],
                    ['total', t('Stop after a set time')],
                    ['off', t("Don't stop")],
                  ] as const
                ).map(([v, label]) => (
                  <label key={v} className="check">
                    <input type="radio" name="agent-limit" data-testid={`settings-agent-limit-${v}`} checked={s.agent.limit.mode === v} onChange={() => apply(cmd('settings.set', { agentLimitMode: v }))} />
                    {label}
                  </label>
                ))}
              </div>
              {s.agent.limit.mode !== 'off' && (
                <div className="dialog-row">
                  <label htmlFor="settings-agent-limit-min">{s.agent.limit.mode === 'idle' ? t('Treat as hung after (minutes)') : t('Time limit (minutes)')}</label>
                  <LimitMinutes value={s.agent.limit.min} disabled={false} onSave={(v) => apply(cmd('settings.set', { agentLimitMin: v }))} />
                </div>
              )}
              <p className="faint" data-testid="settings-agent-limit-note">
                {s.agent.limit.mode === 'idle'
                  ? t('This is a timeout for one task you handed over. While the agent keeps working (reading, writing, running commands), it is not stopped however long it takes. It is stopped only when the agent itself puts out nothing for this long, for example a command that hangs. Pausing the conversation yourself does not count.')
                  : s.agent.limit.mode === 'total'
                    ? t('One task is stopped when this much time passes from its start, even if the agent is still working.')
                    : t('The agent runs until it finishes. Stop it yourself with the stop button if it hangs.')}
              </p>

              <h3>
                {t('AI conversations')} <Help text={t('Conversations are kept on this device, locked. You can always delete one yourself: open it in the AI tab and use the trash button, or use the trash button next to it in the list on the left.')} />
              </h3>
              <label className="check">
                <input type="checkbox" data-testid="settings-thread-prune" checked={s.threads.prune} onChange={(e) => apply(cmd('settings.set', { threadPrune: e.target.checked }))} />
                <span>{t('Delete old conversations automatically')}</span>
              </label>
              <div className="dialog-row">
                <label htmlFor="settings-thread-keep">{t('Conversations to keep per work')}</label>
                <ThreadKeep value={s.threads.keep} disabled={!s.threads.prune} onSave={(v) => apply(cmd('settings.set', { threadKeep: v }))} />
              </div>
              <p className="faint" data-testid="settings-thread-note">
                {s.threads.prune
                  ? t('When a work has more than this, starting a new conversation deletes the oldest ones: conversations marked done first, then the rest. Running conversations and the one you are in are kept.')
                  : t('Nothing is deleted automatically. Conversations stay until you delete them yourself.')}
              </p>

              <AllowedActions onError={onError} />

              <h3>{t('Reading workspace chat and shared notes')}</h3>
              {workspaces.filter((w) => w.phase !== 'joining' && w.phase !== 'refused').length === 0 && <p className="faint">{t('You have not joined any workspace.')}</p>}
              {workspaces
                .filter((w) => w.phase !== 'joining' && w.phase !== 'refused')
                .map((w) => (
                  <label className="check" key={w.id}>
                    <input
                      type="checkbox"
                      data-testid="settings-ws-ai"
                      checked={w.aiAccess}
                      onChange={(e) => cmd('ws.setAi', { ws: w.id, on: e.target.checked }).then((next) => setWorkspaces((list) => list.map((x) => (x.id === next.id ? next : x))), onError)}
                    />
                    {w.name}
                  </label>
                ))}
            </>
          ) : section === 'connectors' ? (
            <ConnectorsPanel onError={onError} flash={p.flash} incoming={p.connectorDraft} onTaken={p.onConnectorDraftTaken} />
          ) : section === 'calendar' ? (
            <CalendarSettings onError={onError} />
          ) : section === 'plugins' ? (
            <PluginsPanel s={s} apply={apply} onError={onError} flash={p.flash} onGuide={p.onPluginGuide} />
          ) : (
            <>
              <h3>{t('App')}</h3>
              <div className="dialog-row">
                <span className="faint">{t('Version')}</span>
                <span className="mono" data-testid="settings-version">
                  {p.info?.version}
                </span>
                <span className="faint">{t('Device ID')}</span>
                <span className="mono">{p.info?.device}</span>
              </div>

              <h3>{t('Reporting a problem')}</h3>
              <div className="dialog-row">
                <button onClick={p.onCopyDiag}>{t('Copy diagnostics')}</button>
                <button data-testid="settings-bundle" onClick={() => cmd('diag.bundle', {}).then((r) => p.onBundle(r.file), onError)}>
                  {t('Create diagnostics bundle')}
                </button>
              </div>

              <h3>
                {t('Detailed logs')} <Help testid="settings-debug-help" text={t('Turn on only the area where a problem happens, reproduce it, then copy diagnostics or make a diagnostic bundle. Detailed logs never contain your notes, messages or passwords, but they grow quickly, so turn them off afterwards.')} />
              </h3>
              <div className="settings-grid" data-testid="settings-debug">
                {LOG_MODULES.map(([id, title]) => (
                  <label className="check" key={id}>
                    <input type="checkbox" checked={debug.includes(id)} onChange={(e) => cmd('diag.setDebug', { module: id, on: e.target.checked }).then(setDebug, onError)} />
                    {title}
                  </label>
                ))}
              </div>
              <p className="faint">{t('Turns off when the app quits.')}</p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * 워크스페이스 데이터(채널·채팅 기록, 공유 노트, 첨부 파일)의 자리. 고르면 다음에 켤 때 옮긴다(main/core/datalocation.ts)
 */
function WorkspaceDataSection({ onError }: { onError(e: unknown): void }) {
  const [v, setV] = useState<DataLocationView | null>(null)
  useEffect(() => void cmd('data.location', {}).then(setV, onError), [onError])
  if (!v) return null
  const run = (job: Promise<DataLocationView>) => job.then(setV, onError)
  return (
    <>
      <h3>
        {t('Workspace data')}{' '}
        <Help
          text={t(
            'Channel and chat records, shared notes and attachments. Choose another folder (for example on a bigger drive) and Krillspace moves the data there the next time it starts. Settings and keys stay in the app data folder.',
          )}
        />
      </h3>
      <div className="dialog-row folder-row">
        <span className="mono" data-testid="settings-wsdata">
          {v.path}
        </span>
        <IconButton icon="folderOpen" label={t('Choose another folder')} data-testid="wsdata-choose" onClick={() => run(cmd('data.choose', {}))} />
        {v.custom && !v.pending && <IconButton icon="reset" label={t('Back to the default location')} data-testid="wsdata-reset" onClick={() => run(cmd('data.choose', { reset: true }))} />}
      </div>
      {v.missing && (
        <p className="state-failed" data-testid="wsdata-missing">
          {t("This folder isn't available. Reconnect the drive and restart Krillspace.")}
        </p>
      )}
      {v.failed && (
        <div className="dialog-row" data-testid="wsdata-failed">
          <span className="state-failed">{t("Couldn't move the workspace data. Still using the previous location.")}</span>
          <IconButton icon="close" label={t('Close')} onClick={() => run(cmd('data.ackFailed', {}))} />
        </div>
      )}
      {v.pending && (
        <div className="dialog-row" data-testid="wsdata-pending">
          <span>
            {t('Moves to {path} the next time Krillspace starts.', { path: v.pending })}
          </span>
          <button className="primary" data-testid="wsdata-restart" onClick={() => void cmd('app.restart', {}).catch(onError)}>
            {t('Restart now')}
          </button>
          <IconButton icon="close" label={t("Don't move")} data-testid="wsdata-cancel" onClick={() => run(cmd('data.cancelMove', {}))} />
        </div>
      )}
    </>
  )
}

/** '항상 허용'으로 기억한 AI 동작. 허용한 업무에서만 통하고, 지우면 다음부터 다시 묻는다. project를 주면 그 업무의 것만 보인다 */
export function AllowedActions({ onError, project }: { onError(e: unknown): void; project?: string }) {
  const { state, forget } = useAllowedActions(onError)
  if (!state) return null
  const list = project ? state.list.filter((a) => a.project === project) : state.list
  return (
    <>
      <h3>
        {t('Always allowed')}{' '}
        <Help
          text={`${t('AI actions you chose "Always allow" for run without asking, only in the project where you allowed them. Other projects still ask. Remove one to be asked again.')} ${state.available ? '' : t('This computer has no system key store, so choices cannot be remembered.')}`.trim()}
        />
      </h3>
      {list.length === 0 ? (
        <p className="faint" data-testid="ai-allowed-empty">
          {t('None. Every AI action that changes something asks first.')}
        </p>
      ) : (
        <ul className="plain-list" data-testid="ai-allowed">
          {list.map((a) => (
            <li key={`${a.project}|${a.origin}|${a.command}`} data-testid="ai-allowed-item">
              <span>
                {!project && a.projectName ? (
                  <span className="allowed-project" data-testid="ai-allowed-project">
                    {a.projectName}
                  </span>
                ) : null}
                {commandTitle(a.title)} <span className="faint">({a.command}{a.origin !== 'app' ? ` · ${a.origin}` : ''})</span>
              </span>
              <IconButton icon="trash" label={t('Ask again')} data-testid="ai-allowed-remove" onClick={() => forget(a)} />
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

/** 컴퓨터에 로그인하면 앱을 띄울지(값은 OS가 가진다) */
function StartupSettings({ onError }: { onError(e: unknown): void }) {
  const [v, setV] = useState<LoginItemView | null>(null)
  useEffect(() => void cmd('app.loginItem', {}).then(setV, onError), [onError])
  if (!v) return null
  return (
    <>
      <h3>{t('Startup')}</h3>
      <label className="check">
        <input type="checkbox" data-testid="settings-login-item" checked={v.on} disabled={!v.available} onChange={(e) => void cmd('app.setLoginItem', { on: e.target.checked }).then(setV, onError)} />
        {t('Start Krillspace when I log in to this computer')}
      </label>
      {!v.available && <p className="faint" data-testid="settings-login-item-off">{t('Not available when Krillspace runs from the developer build.')}</p>}
      {v.needsApproval && <p className="warn">{t('Allow Krillspace in System Settings > General > Login Items so it can start.')}</p>}
    </>
  )
}

/** 윈도우: Everything(es.exe)을 실제로 찾았는지 */
function EverythingState() {
  const scope = useFileScope(0)
  if (!scope?.everything) return null
  return (
    <p className={scope.everything === 'found' ? 'faint' : 'settings-missing'} data-testid="settings-everything-state">
      {scope.everything === 'found' ? t('Everything was found.') : t("Everything wasn't found (not installed, or not running).")}
    </p>
  )
}

/** 지금 파일 이름을 무엇으로 찾는지(설정 값이 아니라 실제로 쓰는 것) */
function SearchNow() {
  const scope = useFileScope(0)
  if (!scope) return null
  const tool =
    scope.tool === 'spotlight'
      ? 'Spotlight'
      : scope.tool === 'everything'
        ? 'Everything'
        : scope.tool === 'drives'
          ? scope.indexing
            ? t("The app's own index of the drives (building)")
            : t("The app's own index of the drives")
          : t("The app's own index of the folders below")
  const why =
    scope.tool === 'drives'
      ? scope.own
        ? t("You chose the app's own index above.")
        : scope.everything === 'missing'
          ? t("Everything wasn't found, so the app indexes the drives itself.")
          : t("Everything can't be used right now, so the app indexes the drives itself.")
      : scope.tool === 'scan' && !scope.chosen
        ? t("This computer's search tool can't be used, so only the folders below are searched.")
        : ''
  return (
    <div className="settings-now" data-testid="settings-search-now">
      <span className="faint">{t('Searching with')}</span> <b data-testid="settings-search-now-tool">{tool}</b>
      {why && <div className="faint">{why}</div>}
    </div>
  )
}
