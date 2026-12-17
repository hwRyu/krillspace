// 워크스페이스 만들기, 참여, 설정(초대 코드, 멤버와 관리 동작, 관리자 복구, 연결할 주소, AI 접근).
// 그룹 암호는 이 창의 입력 칸에만 있고, 명령을 부른 뒤 지운다. 화면 쪽 어디에도 저장하지 않는다.
import { SharedAiSettings } from './AiSettings'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { InviteInfo, MemberInfo, SyncFolder, SyncPeer, WorkspaceInfo, WsDevice, WsRecovery } from '../../shared/api'
import { bridge, cmd } from './api'
import { NetServersSection } from './NetServers'
import { Help } from './Icon'
import { PluginPolicySection } from './WorkspacePlugins'
import { PluginPickDialog } from './WorkPlugins'
import type { PluginInfo } from '../../shared/plugins'
import { parseHub } from '../../shared/netaddr'
import { matchName, PeoplePicker, Search, SEARCH_FROM } from './PeoplePicker'
import { t } from '../../shared/i18n'

export type WorkspaceDialogMode = { kind: 'create' } | { kind: 'join' } | { kind: 'settings'; ws: WorkspaceInfo }

interface Props {
  mode: WorkspaceDialogMode
  onDone(ws?: WorkspaceInfo): void
  onError(e: unknown): void
  onClose(): void
  flash(text: string): void
}

const ROLE: Record<string, string> = { admin: t('Admin'), member: t('Member'), readonly: t('Read-only') }
const PEER_STATE: Record<SyncPeer['state'], string> = { connected: t('Connected'), waiting: t('Connecting'), self: t('This device') }
const VIA: Record<SyncPeer['via'], string> = { list: t('Added manually'), lan: t('Found automatically'), in: t('Incoming'), rtc: 'WebRTC' }
const FOLDER_STATE: Record<SyncFolder['state'], string> = { waiting: t('Reading'), ok: t('Synced'), error: t('Not accessible') }

/** 번역한 문장의 {dev} 자리에 기기 ID를 고정폭 글자로 넣어 그린다 */
function withDev(text: string, dev: string) {
  const [a, b] = text.split('{dev}')
  return (
    <>
      {a}
      <span className="mono">{dev}</span>
      {b}
    </>
  )
}

/** 관리자 기기를 이만큼 못 보면 설정 창 맨 위에 알린다 */
const ADMIN_QUIET_DAYS = 14

export function WorkspaceDialog({ mode, onDone, onError, onClose, flash }: Props) {
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [userName, setUserName] = useState(() => localStorage.getItem('krillspace.userName') ?? '')
  const [password, setPassword] = useState('')
  const [invite, setInvite] = useState('')
  const [peer, setPeer] = useState('')
  /** 시그널 서버 칸. 초대 코드에 실려 있으면 채우고, 사용자가 고치면 그 뒤로는 덮지 않는다 */
  const [hub, setHub] = useState('')
  const [hubTouched, setHubTouched] = useState(false)
  const [code, setCode] = useState<InviteInfo | null>(null)
  /** 연결 서버 칸에 저장하지 않은 변경이 있는가(닫기 전에 묻는다) */
  const netDirty = useRef(false)
  const close = () => {
    if (netDirty.current && !window.confirm(t('The connection server changes are not saved. Close without saving?'))) return
    onClose()
  }

  async function guard<T>(p: Promise<T>): Promise<T | undefined> {
    setBusy(true)
    try {
      return await p
    } catch (e) {
      onError(e)
      return undefined
    } finally {
      setBusy(false)
    }
  }

  async function create() {
    const ws = await guard(cmd('ws.create', { name, userName, password }))
    setPassword('')
    if (!ws) return
    localStorage.setItem('krillspace.userName', userName.trim())
    onDone(ws)
  }

  async function readInvite(v: string) {
    setInvite(v)
    if (!v.trim()) return setCode(null)
    // 적는 중인 코드는 틀릴 수 있다: 오류 대신 valid: false가 온다
    const info = await cmd('ws.inviteInfo', { invite: v }).catch(() => null)
    setCode(info)
    if (info?.valid && !hubTouched) setHub(info.hub ?? '')
  }

  const badHub = hub.trim() !== '' && !parseHub(hub)
  const hubFromCode = !!code?.hub && hub.trim() === code.hub

  async function join() {
    const ws = await guard(cmd('ws.join', { invite, password, userName, peer: peer.trim() || undefined, hub: hub.trim() }))
    setPassword('')
    if (!ws) return
    localStorage.setItem('krillspace.userName', userName.trim())
    onDone(ws)
  }

  return (
    <div className="overlay" onMouseDown={close}>
      <div className="dialog" role="dialog" aria-label={t('Workspace')} onMouseDown={(e) => e.stopPropagation()}>
        {mode.kind === 'create' && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void create()
            }}
          >
            <h2>
              {t('Create workspace')} <Help text={t('This device becomes the admin device. Others join with the invite code and the group password.')} />
            </h2>
            <label className="form-field">
              {t('Workspace name')}
              <input data-testid="ws-name" value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="form-field">
              {t('Your name')}
              <input data-testid="ws-user" value={userName} maxLength={60} onChange={(e) => setUserName(e.target.value)} />
            </label>
            <label className="form-field">
              {t('Group password')}
              <input data-testid="ws-password" type="password" value={password} maxLength={256} onChange={(e) => setPassword(e.target.value)} />
              <span className="faint">{t('At least 4 characters. Tell it to the people joining separately from the invite code. It is not saved in the app.')}</span>
            </label>
            <div className="dialog-actions">
              <button type="submit" className="primary" data-testid="ws-submit" disabled={busy || !name.trim() || !userName.trim() || password.length < 4}>
                {t('Create')}
              </button>
              <button type="button" className="ghost" onClick={onClose}>
                {t('Close')}
              </button>
            </div>
          </form>
        )}
        {mode.kind === 'join' && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void join()
            }}
          >
            <h2>{t('Join workspace')}</h2>
            <label className="form-field">
              {t('Invite code')}
              <input data-testid="ws-invite" className="mono" value={invite} maxLength={6500} autoFocus placeholder="WS1-…" onChange={(e) => void readInvite(e.target.value)} />
            </label>
            <label className="form-field">
              {t('Group password')}
              <input data-testid="ws-password" type="password" value={password} maxLength={256} onChange={(e) => setPassword(e.target.value)} />
            </label>
            <label className="form-field">
              {t('Your name')}
              <input data-testid="ws-user" value={userName} maxLength={60} onChange={(e) => setUserName(e.target.value)} />
            </label>
            <label className="form-field">
              <span>
                {t('Signal server (optional)')} <Help text={t('Used for the first connection from another network. After joining, the admin\'s connection server settings are used.')} />
              </span>
              <input
                data-testid="ws-hub"
                className={badHub ? 'mono bad' : 'mono'}
                aria-invalid={badHub}
                value={hub}
                maxLength={256}
                placeholder="wss://signal.example.com"
                onChange={(e) => {
                  setHub(e.target.value)
                  setHubTouched(true)
                }}
              />
              {badHub ? (
                <span className="net-bad" data-testid="ws-hub-bad">{t('The address starts with wss:// or ws://.')}</span>
              ) : (
                hubFromCode && <span className="faint">{code?.token ? t('Filled in from the invite code. Its token is unlocked with the group password.') : t('Filled in from the invite code.')}</span>
              )}
            </label>
            <label className="form-field">
              <span>
                {t('Member device address (optional)')} <Help text={t('On the same network, leave it empty and the device is found automatically. From another network, leave it empty and the signal server connects you.') + ' ' + t('If no device can be reached, join anyway and choose the shared folder in this workspace\'s settings.')} />
              </span>
              <input data-testid="ws-peer" className="mono" value={peer} maxLength={280} placeholder="192.168.0.12:47801" onChange={(e) => setPeer(e.target.value)} />
            </label>
            <div className="dialog-actions">
              <button type="submit" className="primary" data-testid="ws-submit" disabled={busy || !invite.trim() || !userName.trim() || badHub}>
                {t('Join')}
              </button>
              <button type="button" className="ghost" onClick={onClose}>
                {t('Close')}
              </button>
            </div>
          </form>
        )}
        {mode.kind === 'settings' && <Settings ws={mode.ws} onError={onError} onClose={close} onDone={onDone} flash={flash} onNetDirty={(d) => {
              netDirty.current = d
            }} />}
      </div>
    </div>
  )
}

function Settings({
  ws,
  onError,
  onClose,
  onDone,
  flash,
  onNetDirty,
}: {
  ws: WorkspaceInfo
  onError(e: unknown): void
  onClose(): void
  onDone(ws?: WorkspaceInfo): void
  flash(text: string): void
  onNetDirty(dirty: boolean): void
}) {
  const [info, setInfo] = useState(ws)
  const [invite, setInvite] = useState<{ invite: string; port: number | null } | null>(null)
  const [members, setMembers] = useState<MemberInfo[]>([])
  const [peers, setPeers] = useState<SyncPeer[]>([])
  const [addr, setAddr] = useState('')
  const [password, setPassword] = useState('')
  const [devices, setDevices] = useState<WsDevice[]>([])
  const [newPassword, setNewPassword] = useState('')
  const [folder, setFolder] = useState<SyncFolder | null>(null)
  const [recovery, setRecovery] = useState<WsRecovery | null>(null)
  /** 복구 담당으로 고르는 중인 멤버. null이면 지금 정해진 대로 */
  const [picked, setPicked] = useState<string[] | null>(null)
  const isAdmin = info.adminDevice === 'admin'
  const need = recovery?.need ?? 2
  const recoveryUsers = recovery?.users ?? []
  const picks = picked ?? recoveryUsers
  const pickedChanged = picked !== null && (picked.length !== recoveryUsers.length || picked.some((u) => !recoveryUsers.includes(u)))
  /** 멤버 목록에서 찾는 이름 */
  const [find, setFind] = useState('')
  const shownMembers = find.trim() ? members.filter((m) => matchName(m.name, find)) : members

  const load = useCallback(() => {
    cmd('ws.invite', { ws: ws.id }).then(setInvite, onError)
    cmd('ws.members', { ws: ws.id }).then(setMembers, onError)
    cmd('ws.devices', { ws: ws.id }).then(setDevices, onError)
    cmd('ws.recovery', { ws: ws.id }).then(setRecovery, onError)
    cmd('sync.peers', { ws: ws.id }).then(setPeers, onError)
    cmd('sync.folder', { ws: ws.id }).then(setFolder, onError)
    cmd('ws.list', {}).then((all) => {
      const cur = all.find((w) => w.id === ws.id)
      if (cur) setInfo(cur)
    }, onError)
  }, [ws.id, onError])

  useEffect(() => {
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'ws.changed' && e.ws === ws.id) load()
    })
  }, [load, ws.id])

  const addPeer = async () => {
    try {
      await cmd('sync.addPeer', { ws: ws.id, addr })
      setAddr('')
      load()
    } catch (e) {
      onError(e)
    }
  }

  /** 관리 동작 하나를 하고 화면을 다시 읽는다 */
  const act = (p: Promise<unknown>, done: string) =>
    p.then(() => {
      flash(done)
      load()
    }, onError)

  return (
    <>
      <h2>{info.name || t('Workspace')}</h2>
      {(info.adminQuietDays ?? 0) >= ADMIN_QUIET_DAYS && info.phase === 'active' && (
        <div className="banner" data-testid="ws-admin-quiet">
          {t('This device has not connected to the admin device for {days} days. Until it does, new members cannot join and people cannot be removed.', { days: info.adminQuietDays ?? 0 })}{' '}
          {info.adminDevice === 'backup'
            ? t('If the admin device is lost, take over as admin below.')
            : t('Ask the admin to turn on that device. If it is lost, the backup admin device can take over, and if both are lost, use admin recovery below.')}
        </div>
      )}
      {info.adminDevice === 'backup' && (
        <div className="banner" data-testid="ws-backup">
          <div>{t('This device is the backup admin device. If the admin device is lost or unusable, it can take over as admin.')}</div>
          <div className="inline-form">
            <button
              data-testid="ws-takeover"
              onClick={() => {
                if (window.confirm(t('This device will become the admin device. The current admin device will no longer be able to manage members. Take over?'))) void act(cmd('ws.takeover', { ws: ws.id }), t('Took over as admin'))
              }}
            >
              {t('Take over as admin')}
            </button>
          </div>
        </div>
      )}
      {recovery?.requests.map((r) => (
        <div className="banner" key={r.dev} data-testid="ws-recover-request">
          <div>
            {withDev(t("{name}'s device {dev} requested admin recovery. Approvals: {approvals}/{need}", { name: r.name, approvals: r.approvals, need }), r.dev.slice(0, 8))}
            {r.approved ? ` · ${t('Approved')}` : ''}
          </div>
          {recovery.me && !r.approved && (
            <div className="inline-form">
              <button
                data-testid="ws-recover-approve"
                onClick={() => {
                  if (
                    window.confirm(
                      t("You agree that {name}'s device {dev} becomes the admin device of this workspace. Once {need} recovery contacts approve, the current admin device can no longer manage members.\n\nApprove only after checking with the requester directly. Approve?", { name: r.name, dev: r.dev.slice(0, 8), need }),
                    )
                  )
                    void act(cmd('ws.approveRecover', { ws: ws.id, dev: r.dev }), t('Approved the recovery request'))
                }}
              >
                {t('Approve')}
              </button>
            </div>
          )}
        </div>
      ))}
      {recovery?.mine && (
        <div className="banner" data-testid="ws-recover-mine">
          <div>
            {recovery.mine.stale
              ? t("This device's admin recovery request is no longer valid because the admin records changed after it. Request again if needed.")
              : t('You asked for this device to become the admin device. Approvals: {approvals}/{need}. Ask the recovery contacts to approve. Once enough approve, this device becomes the admin device.', { approvals: recovery.mine.approvals, need })}
          </div>
          <div className="inline-form">
            {recovery.mine.stale && (
              <button data-testid="ws-recover-again" onClick={() => void act(cmd('ws.requestRecover', { ws: ws.id }), t('Requested again'))}>
                {t('Request again')}
              </button>
            )}
            <button className="ghost" data-testid="ws-recover-cancel" onClick={() => void act(cmd('ws.cancelRecover', { ws: ws.id }), t('Withdrew the recovery request'))}>
              {t('Withdraw request')}
            </button>
          </div>
        </div>
      )}
      {info.phase === 'joining' && <p className="banner">{t("Not connected to another device yet. A member's app must be running. If it is not found automatically, enter an address below.")}</p>}
      {info.phase === 'refused' && (
        <form
          className="banner"
          onSubmit={(e) => {
            e.preventDefault()
            cmd('ws.rejoin', { ws: ws.id, password }).then((w) => {
              setPassword('')
              setInfo(w)
              flash(t('Sent the password again'))
            }, onError)
          }}
        >
          <div>{t('Could not join because the password was wrong. Enter the group password again.')}</div>
          <div className="inline-form">
            <input data-testid="ws-repassword" type="password" value={password} maxLength={256} onChange={(e) => setPassword(e.target.value)} />
            <button type="submit" disabled={!password}>
              {t('Rejoin')}
            </button>
          </div>
        </form>
      )}

      <h3>
        {t('Invite')}{' '}
        <Help
          testid="ws-invite-help"
          text={`${t('To invite someone, send them this invite code and the group password. Send the password another way (in person, by phone or another messenger) so that the code alone is not enough.')} ${t('If a signal server is set under Connection servers below, the code carries its address too.')}`}
        />
      </h3>
      <div className="recovery-key" data-testid="ws-invite-code">
        {invite?.invite ?? ''}
      </div>
      <div className="dialog-row">
        <button onClick={() => invite && void navigator.clipboard.writeText(invite.invite).then(() => flash(t('Copied the invite code')))}>{t('Copy invite code')}</button>
        <span className="faint">{invite?.port ? t('This device accepts connections on port {port}', { port: invite.port }) : t('This device cannot accept connections right now.')}</span>
      </div>

      {isAdmin && (
        <>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (!window.confirm(t('Changing the group password also changes the invite code. The old password and invite code can no longer be used to join. Members who already joined stay. Change it?'))) return
              const pw = newPassword
              setNewPassword('')
              void act(cmd('ws.changePassword', { ws: ws.id, password: pw }), t('Changed the group password. Share the new invite code'))
            }}
          >
            <input data-testid="ws-new-password" type="password" placeholder={t('New group password (at least 4 characters)')} maxLength={256} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
            <button type="submit" data-testid="ws-change-password" disabled={newPassword.length < 4}>
              {t('Change password')}
            </button>
          </form>
        </>
      )}

      <h3>
        {t('{count} members', { count: members.length })}{' '}
        <Help
          testid="ws-members-help"
          text={`${t('Roles: an admin changes settings and manages people, a member reads and writes, and read-only can only read.')} ${t("Each person's devices are listed under their name. The admin device is the one device that does admin work; the backup admin device takes over if it is lost.")}${isAdmin ? '' : ` ${t('Only the admin device can change roles, remove members, revoke devices or change the password.')}`}`}
        />
      </h3>
      {members.length >= SEARCH_FROM && <Search value={find} onChange={setFind} testid="ws-members-search" />}
      <ul className="plain-list member-list" data-testid="ws-members">
        {members.length > 0 && shownMembers.length === 0 && <li className="faint">{t('No one matches "{q}".', { q: find.trim() })}</li>}
        {shownMembers.map((m) => {
          const devs = devices.filter((d) => d.user === m.user)
          const holdsAdmin = devs.some((d) => d.admin)
          return (
            <li key={m.user} className="member" data-testid="ws-member">
              <div className="member-row">
                <span>
                  {m.name}
                  {m.me ? ` (${t('you')})` : ''}
                  {recoveryUsers.includes(m.user) && (
                    <span className="faint" data-testid="ws-recovery-mark">
                      {' '}
                      · {t('Recovery contact')}
                    </span>
                  )}
                </span>
                <span className="faint">
                  {isAdmin && !holdsAdmin ? (
                    <>
                      <select
                        aria-label={t('Role of {name}', { name: m.name })}
                        data-testid="ws-role"
                        value={m.role}
                        onChange={(e) => {
                          const role = e.target.value as MemberInfo['role']
                          if (role === 'readonly' && !window.confirm(t('Make {name} read-only? Only posts this device has received so far are kept; posts not received yet are discarded.', { name: m.name }))) return
                          void act(cmd('ws.setRole', { ws: ws.id, user: m.user, role }), t('Changed the role'))
                        }}
                      >
                        <option value="admin">{ROLE.admin}</option>
                        <option value="member">{ROLE.member}</option>
                        <option value="readonly">{ROLE.readonly}</option>
                      </select>{' '}
                      <button
                        className="link warn"
                        data-testid="ws-remove"
                        onClick={() => {
                          if (window.confirm(t('Remove {name} from the workspace? None of their devices will be able to receive or write anymore. Their earlier posts stay.', { name: m.name }))) void act(cmd('ws.removeMember', { ws: ws.id, user: m.user }), t('Removed the member'))
                        }}
                      >
                        {t('Remove from workspace')}
                      </button>
                    </>
                  ) : (
                    ROLE[m.role]
                  )}
                </span>
              </div>
              {devs.map((d) => (
                <div key={d.dev} className="member-row device faint" data-testid="ws-device">
                  <span className="mono">
                    {t('Device {id}', { id: d.dev.slice(0, 8) })}
                    {d.me ? ` · ${t('This device')}` : ''}
                    {d.admin ? ` · ${t('Admin device')}` : ''}
                    {d.backup ? ` · ${t('Backup admin')}` : ''}
                  </span>
                  {isAdmin && !d.admin && (
                    <span>
                      {m.role === 'admin' && (
                        <>
                          <button
                            className="link"
                            data-testid="ws-transfer"
                            onClick={() => {
                              if (window.confirm(t("Hand the admin device role to {name}'s device {dev}? This device will no longer be able to manage members. To undo, it must be handed back from that device.", { name: m.name, dev: d.dev.slice(0, 8) })))
                                void act(cmd('ws.transfer', { ws: ws.id, dev: d.dev }), t('Handed over the admin device'))
                            }}
                          >
                            {t('Hand over admin')}
                          </button>{' '}
                        </>
                      )}
                      <button className="link" data-testid="ws-backup-set" onClick={() => void act(cmd('ws.setBackup', { ws: ws.id, dev: d.backup ? null : d.dev }), d.backup ? t('Removed the backup admin') : t('Set as the backup admin device'))}>
                        {d.backup ? t('Unset backup') : t('Make backup admin')}
                      </button>{' '}
                      <button
                        className="link warn"
                        data-testid="ws-revoke"
                        onClick={() => {
                          if (window.confirm(t('Revoke device {dev}? It will no longer be able to receive or write (use this for lost devices).', { dev: d.dev.slice(0, 8) }))) void act(cmd('ws.revokeDevice', { ws: ws.id, dev: d.dev }), t('Revoked the device'))
                        }}
                      >
                        {t('Revoke')}
                      </button>
                    </span>
                  )}
                </div>
              ))}
            </li>
          )
        })}
      </ul>

      <h3>
        {t('Admin recovery')} <Help text={t('If both the admin device and the backup admin device become unusable, a new admin device is chosen with the approval of {need} of the 3 recovery contacts.', { need })} />
      </h3>
      <p className="faint" data-testid="ws-recovery-state">
        {recoveryUsers.length === 0
          ? t('No recovery contacts have been chosen yet.')
          : recovery && recovery.usable < recoveryUsers.length
            ? t('{count} of the recovery contacts left the workspace. Choose again on the admin device.', { count: recoveryUsers.length - recovery.usable })
            : t('Recovery contacts are marked in the member list.')}
      </p>
      {isAdmin && (
        <>
          <PeoplePicker
            people={members}
            picked={picks.filter((u) => members.some((x) => x.user === u))}
            onToggle={(u) => setPicked(picks.includes(u) ? picks.filter((x) => x !== u) : [...picks.filter((x) => members.some((m) => m.user === x)), u])}
            max={3}
            empty={t('No members yet.')}
            testid="ws-recovery-pick"
            itemTestid="ws-recovery-member"
          />
          <div className="dialog-row">
            <button
              data-testid="ws-recovery-save"
              disabled={!pickedChanged || picks.length !== 3}
              onClick={() =>
                void act(
                  cmd('ws.setRecovery', { ws: ws.id, users: picks }).then(() => setPicked(null)),
                  t('Set the recovery contacts'),
                )
              }
            >
              {t('Set recovery contacts')}
            </button>
            {members.length < 3 && <span className="faint">{t('You need at least 3 members to set them.')}</span>}
          </div>
        </>
      )}
      {!isAdmin && info.phase === 'active' && recovery && recovery.usable >= need && !recovery.mine && (
        <div className="dialog-row">
          <button
            data-testid="ws-recover-start"
            onClick={() => {
              if (window.confirm(t('Request that this device become the new admin device? Use this only when both the admin device and the backup admin device are unusable. Once {need} recovery contacts approve, this device becomes the admin device.', { need })))
                void act(cmd('ws.requestRecover', { ws: ws.id }), t('Requested admin recovery'))
            }}
          >
            {t('Request admin recovery')}
          </button>
          <span className="faint">{t('Use only if the admin device is lost.')}</span>
        </div>
      )}

      <h3>
        {t('Devices connected now')}{' '}
        <Help text={`${t('Devices on the same network (the same router or office network) are found automatically.')} ${t('If a device is not found, add its address: its IP address and the port shown under Invite on that device, for example 192.168.0.12:47801.')}`} />
      </h3>
      <ul className="plain-list" data-testid="ws-peers">
        {peers.map((p) => (
          <li key={`${p.via}|${p.addr}`}>
            <span className="mono">{p.via === 'rtc' ? p.peer : p.addr}</span>
            <span className="faint">
              {VIA[p.via]} · {PEER_STATE[p.state]}
              {p.lastError ? ` · ${p.lastError}` : ''}
              {p.via === 'list' && (
                <button className="link" onClick={() => cmd('sync.removePeer', { ws: ws.id, addr: p.addr }).then(load, onError)}>
                  {t('Remove')}
                </button>
              )}
            </span>
          </li>
        ))}
        {peers.length === 0 && <li className="faint">{t('No connected devices.')}</li>}
      </ul>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault()
          void addPeer()
        }}
      >
        <input className="mono" value={addr} maxLength={280} placeholder="192.168.0.12:47801" onChange={(e) => setAddr(e.target.value)} />
        <button type="submit" disabled={!addr.trim()}>
          {t('Add address')}
        </button>
      </form>

      <h3>
        {t('Shared folder')}{' '}
        <Help
          text={`${t('Choose a folder that a sync app copies to every member\'s computer (Google Drive, OneDrive, Dropbox or a company file server). Each device chooses its own copy of that folder.')} ${t('Devices then exchange records through it even when they cannot connect to each other. Everything put in it is encrypted. It is slower than a direct connection, by however long the sync app takes.')} ${t('Share the folder only with members, and remove people you remove from the workspace from the folder sharing too. A workspace made before shared folders were added needs its group password changed once before new members can join through the folder alone.')}`}
        />
      </h3>
      <div className="dialog-row folder-row" data-testid="ws-folder">
        {folder ? (
          <>
            <span className="mono" data-testid="ws-folder-path">
              {folder.path}
            </span>
            <span className="faint" data-testid="ws-folder-state">
              {FOLDER_STATE[folder.state]}
              {folder.state !== 'waiting' ? ` · ${t('{count} devices', { count: folder.devices })}` : ''}
              {folder.lastError ? ` · ${folder.lastError}` : ''}
            </span>
          </>
        ) : (
          <span className="faint">{t('No folder set.')}</span>
        )}
      </div>
      <div className="dialog-row">
        <button data-testid="ws-folder-pick" onClick={() => cmd('sync.pickFolder', { ws: ws.id }).then(setFolder, onError)}>
          {folder ? t('Change folder') : t('Choose folder')}
        </button>
        {folder && (
          <button data-testid="ws-folder-clear" onClick={() => cmd('sync.clearFolder', { ws: ws.id }).then(load, onError)}>
            {t('Detach folder')}
          </button>
        )}
      </div>

      <NetServersSection ws={ws.id} onError={onError} flash={flash} onDirty={onNetDirty} />

      <h3>
        AI <Help text={t('When on, AI reads and searches channels, messages and shared notes. Posting or editing notes runs only after you allow it in the approval dialog each time.')} />
      </h3>
      <label className="check">
        <input
          type="checkbox"
          data-testid="ws-ai"
          checked={info.aiAccess}
          onChange={(e) =>
            cmd('ws.setAi', { ws: ws.id, on: e.target.checked }).then((w) => {
              setInfo(w)
              onDone(w)
            }, onError)
          }
        />
        {t("Let AI in the terminal read this workspace's chat and shared notes")}
      </label>
      <SharedAiSettings ws={ws.id} onError={onError} flash={flash} />

      <PluginPolicySection ws={ws.id} onError={onError} flash={flash} />

      <ComposerPluginsSection info={info} onError={onError} onSaved={() => cmd('ws.list', {}).then((l) => { const w = l.find((x) => x.id === ws.id); if (w) (setInfo(w), onDone(w)) }, onError)} />

      <h3>{t('Leave workspace')}</h3>
      <div className="dialog-row">
        <span className="faint">
          {isAdmin && members.length > 1
            ? t('This device is the admin device. Hand over the admin role to another member first, then leave.')
            : t("Leaving removes you from the member list and deletes this workspace's chats, shared notes and files from this device. Files in the shared folder stay.")}
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="danger no-shrink"
          data-testid="ws-leave"
          disabled={isAdmin && members.length > 1}
          onClick={() => {
            const alone = members.length === 1
            const ok = window.confirm(
              alone
                ? t('You are the only member, so leaving deletes the workspace "{name}". Delete it from this device?', { name: info.name })
                : t('Leave the workspace "{name}"? Its chats, shared notes and files will be deleted from this device. To come back you need a new invite.', { name: info.name }),
            )
            if (!ok) return
            cmd('ws.leave', { ws: ws.id }).then((r) => {
              flash(r.result === 'left' ? t('Left the workspace') : t('Left the workspace. Its data is deleted from this device once the admin device sees it.'))
              onDone()
              onClose()
            }, onError)
          }}
        >
          {t('Leave')}
        </button>
      </div>

      <div className="dialog-actions">
        <button className="ghost" onClick={onClose}>
          {t('Close')}
        </button>
      </div>
    </>
  )
}

/** 입력 칸 플러그인: 이 워크스페이스의 채팅 입력 칸(첨부 옆 플러그인 단추)에서 쓸 것. 채널마다는 채널 메뉴에서 이 가운데 고른다 */
function ComposerPluginsSection({ info, onError, onSaved }: { info: WorkspaceInfo; onError(e: unknown): void; onSaved(): void }) {
  const [plugins, setPlugins] = useState<PluginInfo[]>([])
  const [picking, setPicking] = useState(false)
  useEffect(() => void cmd('plugin.list', {}).then((l) => setPlugins(l.filter((p) => p.active && p.places.composer?.in.includes('chat'))), onError), [onError])
  const chosen = info.plugins ? plugins.filter((p) => info.plugins!.includes(p.id)) : plugins
  const save = (ids: string[] | null) => void cmd('chat.setPlugins', { ws: info.id, plugins: ids }).then(onSaved, onError)
  return (
    <>
      <h3>
        {t('Input box plugins')} <Help text={t('Plugins that fill the chat input box from the plugin button next to attach. Each channel picks from these in its right-click menu. Only on this device.')} />
      </h3>
      <div className="dialog-row">
        <span data-testid="ws-plugins-summary">{plugins.length === 0 ? t('No input box plugin is installed.') : chosen.length ? chosen.map((p) => p.name).join(', ') : t('None in use')}</span>
        <span className="spacer" />
        <button type="button" data-testid="ws-plugins-pick" disabled={plugins.length === 0} onClick={() => setPicking(true)}>
          {t('Choose…')}
        </button>
      </div>
      {picking && (
        <PluginPickDialog
          title={t('Input box plugins')}
          intro={t('Choose the plugins to use in the chat input box of this workspace. Each channel can use some of them.')}
          candidates={plugins}
          chosen={chosen.map((p) => p.id)}
          onSave={(ids) => save(ids)}
          {...(info.plugins ? { onReset: () => save(null), resetLabel: t('Use every plugin') } : {})}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  )
}
