// 전체 백업과 복구의 화면: 설정 > 일반의 "백업과 복구", 백업에서 복구하는 창, 옮긴 PC의 잠금 화면, PC 옮기기 안내.
// 메인은 core/backup.ts. 복구 키는 복구하는 창에서만 받고 화면 쪽 어디에도 저장하지 않는다.
import { useEffect, useState } from 'react'
import type { BackupPicked, BackupStatus } from '../../shared/api'
import { t } from '../../shared/i18n'
import { cmd } from './api'
import { Help, Icon, IconButton } from './Icon'

export const openRecovery = (renew = false) => window.dispatchEvent(new CustomEvent('krillspace:recovery', { detail: { renew } }))
export const openRestore = () => window.dispatchEvent(new Event('krillspace:restore'))
export const openMoveGuide = () => window.dispatchEvent(new Event('krillspace:move-guide'))

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : '')
const size = (n?: number) => (n === undefined ? '' : n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(1)} GB` : n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

/** 백업 파일 만들기. move면 묻고, 다 만든 뒤 앱이 이 PC를 멈추고 다시 켠다 */
export async function exportBackup(move: boolean, onNotice?: (text: string) => void): Promise<void> {
  if (move && !window.confirm(t('Make a backup and stop using Krillspace on this PC?\n\nAfter the backup is made, the app restarts and does not open workspaces on this PC, so the same records are not written on two PCs. Restore the backup on the new PC.'))) return
  const r = await cmd('backup.export', { move })
  if (r.saved) onNotice?.(t('Backed up to {name} ({size})', { name: r.name ?? '', size: size(r.bytes) }))
}

/** 설정 > 일반의 "백업과 복구" */
export function BackupSettings(p: { onError: (e: unknown) => void; onNotice?: (text: string) => void }) {
  const [s, setS] = useState<BackupStatus | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => void cmd('backup.status', {}).then(setS, p.onError), [p.onError])
  if (!s) return null
  const guard = async (job: Promise<unknown>) => {
    setBusy(true)
    try {
      await job
    } catch (e) {
      p.onError(e)
    } finally {
      setBusy(false)
      cmd('backup.status', {}).then(setS, p.onError)
    }
  }
  return (
    <>
      <h3>{t('Backup and restore')}</h3>
      {!s.ready && (
        <p className="warn" data-testid="backup-need-key">
          {t('Backups are locked with your recovery key. Create your recovery key first.')}{' '}
          <button type="button" className="link" onClick={() => openRecovery()}>
            {t('Create recovery key')}
          </button>
        </p>
      )}
      {s.ready && (
        <p className="faint" data-testid="backup-lost-key">
          {t('Lost your recovery key? The app does not keep it, so you cannot see it again.')}{' '}
          <button type="button" className="link" data-testid="backup-renew-key" onClick={() => openRecovery(true)}>
            {t('Create a new recovery key')}
          </button>
        </p>
      )}
      <div className="dialog-row">
        <IconButton icon="download" label={t('Back up everything to a file')} data-testid="backup-export" disabled={!s.ready || busy} onClick={() => void guard(exportBackup(false, p.onNotice))} />
        <IconButton icon="history" label={t('Restore from a backup file')} data-testid="backup-restore" disabled={busy} onClick={openRestore} />
        <button type="button" className="ghost" data-testid="backup-guide" onClick={openMoveGuide}>
          <Icon name="tour" /> {t('Moving to another PC')}
        </button>
        <Help
          text={t(
            'Puts settings, notes, chats, channels and shared notes, AI projects, plugins and their values, and MCP servers into one file. The file is locked with your recovery key, so nobody can open it without that key, even if it is on shared storage. On the new PC, restore it with the file and your recovery key.',
          )}
        />
      </div>
      {busy && <p className="faint" data-testid="backup-busy">{t('Backing up… This can take a few minutes if you have many files.')}</p>}
      <label className="check">
        <input
          type="checkbox"
          data-testid="backup-auto"
          checked={s.auto !== undefined}
          disabled={!s.ready || busy}
          onChange={(e) => void guard(e.target.checked ? cmd('backup.autoPick', {}).then(setS) : cmd('backup.autoOff', {}).then(setS))}
        />
        {t('Back up automatically every day')}{' '}
        <Help text={t('Choose a folder on Google Drive, Dropbox, OneDrive or a NAS. If this PC breaks suddenly, restore from the latest file there. The latest 3 backups are kept.')} />
      </label>
      {s.auto && (
        <p className="faint" data-testid="backup-auto-info">
          {t('Folder: {dir}', { dir: s.auto.dir })}
          {' · '}
          {s.auto.last ? t('Last backup: {time}', { time: when(s.auto.last) }) : t('Not backed up yet')}{' '}
          <button type="button" className="link" disabled={busy} onClick={() => void guard(cmd('backup.autoPick', {}).then(setS))}>
            {t('Change folder')}
          </button>
        </p>
      )}
      {s.auto?.error && (
        <p className="error" data-testid="backup-auto-error">
          {t("The last automatic backup didn't work. Check that the folder is available.")}
        </p>
      )}
    </>
  )
}

/** 백업 파일과 복구 키로 되살리기. 되살리면 앱이 다시 켜진다 */
export function RestoreDialog(p: { onError: (e: unknown) => void; onClose: () => void }) {
  const [picked, setPicked] = useState<BackupPicked | null>(null)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const pick = async () => {
    try {
      const r = await cmd('backup.pick', {})
      if (r.picked) setPicked(r)
    } catch (e) {
      p.onError(e)
    }
  }
  const restore = async () => {
    setBusy(true)
    try {
      await cmd('backup.restore', { key })
      setKey('')
      setDone(true)
    } catch (e) {
      p.onError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="overlay" onMouseDown={() => !busy && !done && p.onClose()}>
      <div className="dialog restore-dialog" role="dialog" aria-label={t('Restore from a backup file')} data-testid="restore-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{t('Restore from a backup file')}</h2>
        {done ? (
          <p data-testid="restore-done">{t('Restored. Krillspace is restarting…')}</p>
        ) : (
          <>
            <p>{t('Choose the backup file you made on your old PC, then enter your recovery key. Settings, notes, chats and channels, AI projects, plugins and MCP servers come back as they were.')}</p>
            <div className="dialog-row">
              <button type="button" data-testid="restore-pick" disabled={busy} onClick={() => void pick()}>
                <Icon name="folderOpen" /> {picked ? t('Choose another file') : t('Choose backup file')}
              </button>
            </div>
            {picked && (
              <>
                <p className="faint" data-testid="restore-file">
                  {picked.name} · {t('Made {time}', { time: when(picked.createdAt) })} · {size(picked.bytes)}
                  {picked.move ? ` · ${t('Made for moving PCs')}` : ''}
                </p>
                <label className="dialog-field">
                  {t('Recovery key')}
                  <textarea
                    className="recovery-input"
                    data-testid="restore-key"
                    value={key}
                    rows={3}
                    autoFocus
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="WA1-XXXX-XXXX-…"
                    onChange={(e) => setKey(e.target.value)}
                  />
                </label>
                <p className="faint">{t('What is on this PC now is set aside and replaced with the backup. Krillspace restarts when it is done.')}</p>
              </>
            )}
            {busy && <p className="faint" data-testid="restore-busy">{t('Restoring… This can take a few minutes if the backup is large.')}</p>}
            <div className="dialog-actions">
              <button className="primary" data-testid="restore-apply" disabled={busy || !picked || key.trim().length < 20} onClick={() => void restore()}>
                {t('Restore and restart')}
              </button>
              <button type="button" className="ghost" disabled={busy} onClick={p.onClose}>
                {t('Cancel')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/** "PC 옮기기"로 다른 PC에 넘긴 PC: 워크스페이스를 열지 않고 이 화면만 보인다 */
export function MovedScreen(p: { onError: (e: unknown) => void }) {
  const unlock = () => {
    if (!window.confirm(t('Use Krillspace on this PC again?\n\nChoose this only if you did not restore this backup on another PC. If both PCs are used, chat records get tangled.'))) return
    void cmd('backup.unlock', {}).catch(p.onError)
  }
  return (
    <div className="overlay moved-screen" data-testid="moved-screen">
      <div className="dialog" role="dialog" aria-label={t('Krillspace was moved to another PC')}>
        <h2>{t('Krillspace was moved to another PC')}</h2>
        <p>{t('A backup for moving PCs was made here. Restore it on the new PC with your recovery key.')}</p>
        <p className="faint">{t('If the same device writes records on two PCs, chats get tangled, so workspaces are not opened on this PC.')}</p>
        <div className="dialog-actions">
          <button className="primary" type="button" onClick={openMoveGuide}>
            {t('Moving to another PC')}
          </button>
          <button type="button" data-testid="moved-unlock" onClick={unlock}>
            {t('Use this PC again')}
          </button>
        </div>
      </div>
    </div>
  )
}

interface Page {
  id: string
  icon: string
  title: string
  lines: string[]
}

const PAGES: Page[] = [
  {
    id: 'key',
    icon: 'help',
    title: 'Get your recovery key ready',
    lines: [
      'The backup file is locked with your recovery key. On the new PC you cannot open it without the key.',
      'The recovery key is the long code (WA1-XXXX-…) shown once when you first started Krillspace, in the "Store your recovery key" window. The app does not keep it.',
      'Find where you stored it (paper, password manager, a memo). If you cannot find it, create a new one here. Backups made before that open only with the old key.',
      'Do not put the recovery key in the same place as the backup file.',
    ],
  },
  {
    id: 'backup',
    icon: 'download',
    title: 'Make the backup file',
    lines: [
      'Settings, notes, chats and channels, shared notes, AI projects, plugins and their values, and MCP servers go into one file.',
      'If you will reset this PC or stop using it, choose "Back up and stop this PC". It keeps the same records from being written on two PCs.',
      'If you keep using this PC, choose "Back up only". Use this for a regular backup too.',
    ],
  },
  {
    id: 'upload',
    icon: 'share',
    title: 'Put the file somewhere safe',
    lines: [
      'Upload the file to team storage (Google Drive, Dropbox, OneDrive, a NAS) or copy it to a USB drive.',
      'Because it is locked with your recovery key, other people on the shared storage cannot open it.',
      'Before resetting the PC, check that the drive app has finished uploading. Resetting erases Krillspace on this PC too.',
    ],
  },
  {
    id: 'restore',
    icon: 'history',
    title: 'Restore on the new PC',
    lines: [
      'Install Krillspace on the new PC (or the reset PC) and open it.',
      'In the recovery key window that appears first, choose "Restore from a backup file". If you closed it, go to Settings > General > Backup and restore.',
      'Download the backup file from team storage, choose it, and enter your recovery key. Krillspace restarts and everything is back.',
    ],
  },
  {
    id: 'check',
    icon: 'check',
    title: 'Check after restoring',
    lines: [
      'See that chats, channels, notes, AI projects and plugins are as they were.',
      'Automatic backup is set per PC. Choose the folder again in Settings > General > Backup and restore.',
      'If an MCP server or plugin asks you to sign in again, sign in once more. Some services check the computer.',
      'If you kept the old PC, do not use Krillspace on it anymore.',
    ],
  },
]

/** PC 옮기기 안내: 한 장씩 넘기며 복구 키 준비 → 백업 → 올려 두기 → 새 PC에서 복구 → 확인 */
export function MoveGuide(p: { onClose: () => void; onError: (e: unknown) => void; onNotice?: (text: string) => void }) {
  const [at, setAt] = useState(0)
  const [s, setS] = useState<BackupStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const page = PAGES[at]!
  useEffect(() => {
    const load = () => void cmd('backup.status', {}).then(setS, p.onError)
    load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [p.onError])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') p.onClose()
      else if (e.key === 'ArrowRight') setAt((a) => Math.min(a + 1, PAGES.length - 1))
      else if (e.key === 'ArrowLeft') setAt((a) => Math.max(a - 1, 0))
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [p])
  const make = async (move: boolean) => {
    setBusy(true)
    try {
      await exportBackup(move, p.onNotice)
    } catch (e) {
      p.onError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="overlay" onMouseDown={p.onClose}>
      <div className="dialog quick-guide" role="dialog" aria-modal="true" aria-label={t('Moving to another PC')} data-testid="move-guide" onMouseDown={(e) => e.stopPropagation()}>
        <div className="qg-head">
          <h2>{t('Moving to another PC')}</h2>
        </div>
        <div className="qg-body">
          <nav className="qg-nav" aria-label={t('Steps')}>
            {PAGES.map((x, i) => (
              <button key={x.id} type="button" className={i === at ? 'on' : ''} aria-current={i === at} data-testid={`move-guide-${x.id}`} onClick={() => setAt(i)}>
                <Icon name={x.icon} />
                <span>
                  {i + 1}. {t(x.title)}
                </span>
              </button>
            ))}
          </nav>
          <section className="qg-page" data-testid="move-guide-page" data-page={page.id}>
            <div className="qg-title">
              <span className="qg-icon">
                <Icon name={page.icon} />
              </span>
              <h3>{t(page.title)}</h3>
            </div>
            <p className="faint qg-where">{at < 3 ? t('On the old PC') : t('On the new PC')}</p>
            <ol className="qg-steps">
              {page.lines.map((x) => (
                <li key={x}>{t(x)}</li>
              ))}
            </ol>
            <div className="qg-actions">
              {page.id === 'key' &&
                (s?.ready ? (
                  <>
                    <span className="ok" data-testid="move-guide-key-ready">
                      <Icon name="check" /> {t('This PC has a recovery key.')}
                    </span>
                    <button type="button" data-testid="move-guide-renew-key" onClick={() => openRecovery(true)}>
                      {t('Lost it? Create a new one')}
                    </button>
                  </>
                ) : (
                  <button type="button" className="primary" data-testid="move-guide-make-key" onClick={() => openRecovery()}>
                    {t('Create recovery key')}
                  </button>
                ))}
              {page.id === 'backup' && (
                <>
                  <button type="button" className="primary" data-testid="move-guide-move" disabled={!s?.ready || busy} onClick={() => void make(true)}>
                    {t('Back up and stop this PC')}
                  </button>
                  <button type="button" data-testid="move-guide-export" disabled={!s?.ready || busy} onClick={() => void make(false)}>
                    {t('Back up only')}
                  </button>
                </>
              )}
              {page.id === 'restore' && (
                <button type="button" data-testid="move-guide-restore" onClick={() => (p.onClose(), openRestore())}>
                  {t('Restore from a backup file')}
                </button>
              )}
            </div>
            {page.id === 'backup' && !s?.ready && <p className="warn">{t('Create your recovery key first (step 1).')}</p>}
            {busy && <p className="faint">{t('Backing up… This can take a few minutes if you have many files.')}</p>}
          </section>
        </div>
        <div className="qg-foot">
          <span className="faint">
            {at + 1} / {PAGES.length}
          </span>
          <span className="spacer" />
          {at > 0 && (
            <button type="button" className="ghost" data-testid="move-guide-back" onClick={() => setAt(at - 1)}>
              {t('Back')}
            </button>
          )}
          <button type="button" className="primary" data-testid="move-guide-next" onClick={() => (at < PAGES.length - 1 ? setAt(at + 1) : p.onClose())}>
            {at < PAGES.length - 1 ? t('Next') : t('Finish')}
          </button>
        </div>
      </div>
    </div>
  )
}
