// 설정 > 일반의 "앱 업데이트": 지금 버전, 새 버전이 있는지, 자동 업데이트를 켜고 끄는 스위치.
// 무엇을 할 수 있는지는 실행 환경이 정한다(mode): 윈도우 설치판은 내려받아 설치까지, 맥과 압축을 풀어 쓰는 앱은 알리고 내려받는 곳을 연다.
// 상태는 메인이 알린다(update.changed). 창 아래의 알림(UpdateToast)은 스스로 알아본 새 버전을 알린다.
import { useEffect, useState } from 'react'
import type { AppSettingsView, UpdateStatus } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { Help, IconButton } from './Icon'

export function useUpdateStatus(onError?: (e: unknown) => void): UpdateStatus | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  useEffect(() => {
    cmd('update.status', {}).then(setStatus, (e) => onError?.(e))
    return bridge.onEvent((e) => {
      if (e.name === 'update.changed') setStatus(e.status)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return status
}

const OFF: Record<NonNullable<UpdateStatus['reason']>, () => string> = {
  dev: () => t('This is a development run, so it does not check for updates.'),
  feed: () => t('This build does not know where new versions are published, so it does not check for updates.'),
  env: () => t('Updates are turned off by the environment.'),
}

/** 지금 상태를 한 줄로 */
export function updateText(u: UpdateStatus): string {
  if (u.mode === 'off') return OFF[u.reason ?? 'feed']()
  const version = u.latest ?? ''
  switch (u.state) {
    case 'checking':
      return t('Checking for a new version…')
    case 'none':
      return t('You have the latest version.')
    case 'available':
      return t('Version {version} is available.', { version })
    case 'downloading':
      return t('Downloading version {version}… {percent}%', { version, percent: u.percent ?? 0 })
    case 'ready':
      return t('Version {version} is downloaded. It is installed when you restart the app.', { version })
    case 'failed':
      return u.code === 'CORE-0027' ? t("Couldn't download the new version. Try again later.") : t("Couldn't check for a new version. Check your internet connection.")
    default:
      return u.auto ? t('Not checked yet.') : t('Automatic updates are off. Check by hand with the button.')
  }
}

export function UpdateSettings({ s, apply, onError }: { s: AppSettingsView; apply(job: Promise<AppSettingsView>): void; onError(e: unknown): void }) {
  const u = useUpdateStatus(onError)
  const [busy, setBusy] = useState(false)
  const run = (job: Promise<unknown>) => {
    setBusy(true)
    // 실패는 상태 줄에 보인다(메인이 update.changed로 알림). 그 밖의 오류만 띄운다
    void job.catch((e) => (/CORE-002[67]/.test(String((e as { code?: unknown })?.code)) ? undefined : onError(e))).finally(() => setBusy(false))
  }
  const locked = s.locked.includes('autoUpdate')
  const working = busy || u?.state === 'checking' || u?.state === 'downloading'
  return (
    <>
      <h3>
        {t('App update')}{' '}
        <Help
          testid="update-help"
          text={t(
            'With automatic updates on, Krillspace looks for a new version shortly after it starts and then once a day. On Windows (installed with the installer) it downloads the new version and installs it the next time the app quits or when you press Restart to update. On a Mac, and when you run the app from an unzipped folder, it only tells you and opens the download page. With automatic updates off, nothing is checked until you press the check button.',
          )}
        />
      </h3>
      <div className="dialog-row" data-testid="update-row" data-state={u?.state ?? ''} data-mode={u?.mode ?? ''}>
        <span className="faint">{t('Version')}</span>
        <span className="mono" data-testid="update-current">
          {u?.current ?? ''}
        </span>
        <span data-testid="update-text" className={u?.state === 'failed' ? 'error' : undefined}>
          {u ? updateText(u) : ''}
        </span>
        {u && u.mode !== 'off' && u.state !== 'ready' && <IconButton icon="reset" label={t('Check for a new version now')} data-testid="update-check" disabled={working} onClick={() => run(cmd('update.check', {}))} />}
        {u?.mode === 'install' && (u.state === 'available' || (u.state === 'failed' && u.latest)) && (
          <IconButton icon="download" label={t('Download the new version')} data-testid="update-download" disabled={working} onClick={() => run(cmd('update.download', {}))} />
        )}
        {u?.mode === 'install' && u.state === 'ready' && (
          <button data-testid="update-install" disabled={busy} onClick={() => run(cmd('update.install', {}))}>
            {t('Restart to update')}
          </button>
        )}
        {u?.mode === 'notify' && u.state === 'available' && u.page && (
          <button data-testid="update-open" onClick={() => run(cmd('update.openPage', {}))}>
            {t('Open the download page')}
          </button>
        )}
      </div>
      {u?.checkedAt && u.mode !== 'off' && (
        <p className="faint" data-testid="update-checked">
          {t('Last checked: {when}', { when: new Date(u.checkedAt).toLocaleString() })}
        </p>
      )}
      <label className="check">
        <input type="checkbox" data-testid="settings-auto-update" checked={s.update.auto} disabled={locked || u?.mode === 'off'} onChange={(e) => apply(cmd('settings.set', { autoUpdate: e.target.checked }))} />
        {t('Update automatically')}
      </label>
      {locked && <span className="faint">{t('Locked by the environment')}</span>}
    </>
  )
}

/**
 * 창 아래의 알림: 설치만 남았을 때(윈도우 설치판)와 새 버전이 나왔을 때(알리기만 하는 곳).
 * 같은 버전은 닫으면 다시 띄우지 않는다. 설정 창이 열려 있으면 거기서 보이므로 띄우지 않는다
 */
export function UpdateToast({ hidden, onError }: { hidden: boolean; onError(e: unknown): void }) {
  const u = useUpdateStatus()
  const [closed, setClosed] = useState('')
  if (!u || hidden) return null
  const show = (u.mode === 'install' && u.state === 'ready') || (u.mode === 'notify' && u.state === 'available')
  const key = `${u.state}:${u.latest ?? ''}`
  if (!show || closed === key) return null
  return (
    <div className="toast info" role="status" data-testid="update-toast" data-state={u.state}>
      <div className="toast-text">{u.state === 'ready' ? t('Version {version} is ready to install.', { version: u.latest ?? '' }) : t('Version {version} is available.', { version: u.latest ?? '' })}</div>
      {u.state === 'ready' ? (
        <button className="link" data-testid="update-toast-install" onClick={() => void cmd('update.install', {}).catch(onError)}>
          {t('Restart to update')}
        </button>
      ) : (
        u.page && (
          <button
            className="link"
            data-testid="update-toast-open"
            onClick={() => {
              void cmd('update.openPage', {}).catch(onError)
              setClosed(key)
            }}
          >
            {t('Open the download page')}
          </button>
        )
      )}
      <IconButton icon="close" label={t('Dismiss')} data-testid="update-toast-close" onClick={() => setClosed(key)} />
    </div>
  )
}
