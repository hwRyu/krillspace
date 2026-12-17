// 복구 키 만들기와 보관 확인. 복구 키는 이 창에만 보이고, 화면 쪽 어디에도 저장하지 않는다.
import { useEffect, useState } from 'react'
import type { IdentityStatus } from '../../shared/api'
import { cmd } from './api'
import { t } from '../../shared/i18n'

type Step = 'intro' | 'show' | 'restore' | 'done' | 'renew'

interface Props {
  status: IdentityStatus
  onChanged(status: IdentityStatus): void
  onError(e: unknown): void
  onClose(): void
  /** 백업 파일에서 복구(새 PC나 초기화한 PC) */
  onRestore?(): void
  /** 복구 키를 잃어버려 새로 만들기 화면부터 연다 */
  renew?: boolean
}

export function RecoveryDialog({ status, onChanged, onError, onClose, onRestore, renew }: Props) {
  const has = status.state === 'ready' || status.state === 'rebind'
  const [step, setStep] = useState<Step>(renew && has ? 'renew' : status.state === 'rebind' ? 'restore' : status.state === 'ready' ? 'done' : 'intro')
  // 새로 만들고 있으면 확인 뒤 백업을 다시 만들라고 알린다
  const [renewing, setRenewing] = useState(false)
  const [key, setKey] = useState('')
  const [check, setCheck] = useState('')
  const [input, setInput] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)

  // 만들다 만 키가 있으면 이어서 보여 준다
  useEffect(() => {
    if (status.state === 'pending') void begin()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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

  async function begin(again = false) {
    const r = await guard(cmd('identity.begin', again ? { renew: true } : {}))
    if (!r) return
    setRenewing(again)
    setKey(r.key)
    setStep('show')
  }

  async function confirm() {
    const s = await guard(cmd('identity.confirm', { check }))
    if (!s) return
    setKey('')
    onChanged(s)
    setStep('done')
  }

  async function restore() {
    const s = await guard(cmd('identity.restore', { key: input }))
    if (!s) return
    setInput('')
    onChanged(s)
    setStep('done')
  }

  async function close() {
    // 확인하지 않고 닫으면 만든 키를 버린다. 다음에 새로 만든다
    if (step === 'show') await cmd('identity.cancel', {}).catch(onError)
    onClose()
  }

  return (
    <div className="overlay" onMouseDown={() => step !== 'show' && void close()}>
      <div className="dialog" role="dialog" aria-label={t('Recovery key')} onMouseDown={(e) => e.stopPropagation()}>
        {step === 'intro' && (
          <>
            <h2>{t('Create recovery key')}</h2>
            <p>{t('The recovery key proves who you are in this app. Even if you lose all your devices, the recovery key brings you back as the same user, and only this key can open backups.')}</p>
            <p className="faint">{t('The recovery key is not saved on this device. If you lose it you cannot see it again, so write it on paper or keep it in a password manager.')}</p>
            {onRestore && <p className="faint">{t('Moving from another PC? Choose "Restore from a backup file" to bring everything back with your backup file and recovery key.')}</p>}
            <div className="dialog-actions">
              <button className="primary" disabled={busy} onClick={() => void begin()}>
                {t('Create recovery key')}
              </button>
              <button disabled={busy} onClick={() => setStep('restore')}>
                {t('I already have a recovery key')}
              </button>
              {onRestore && (
                <button disabled={busy} data-testid="recovery-from-backup" onClick={onRestore}>
                  {t('Restore from a backup file')}
                </button>
              )}
              <button className="ghost" onClick={() => void close()}>
                {t('Later')}
              </button>
            </div>
          </>
        )}

        {step === 'show' && (
          <>
            <h2>{t('Store your recovery key')}</h2>
            <p>{t('Copy the key below to a safe place. You cannot see it again after closing this window.')}</p>
            <div className="recovery-key" data-testid="recovery-key">
              {key}
            </div>
            <div className="dialog-row">
              <button
                onClick={() =>
                  void navigator.clipboard.writeText(key).then(() => {
                    setCopied(true)
                    setTimeout(() => setCopied(false), 2000)
                  }, onError)
                }
              >
                {copied ? t('Copied') : t('Copy')}
              </button>
              <span className="faint">{t('If you copied it, overwrite the clipboard with something else after storing it.')}</span>
            </div>
            <label className="dialog-field">
              {t('Last four characters of the stored key')}
              <input
                value={check}
                maxLength={4}
                autoFocus
                spellCheck={false}
                autoComplete="off"
                aria-label={t('Last four characters')}
                onChange={(e) => setCheck(e.target.value.toUpperCase())}
                onKeyDown={(e) => e.key === 'Enter' && check.length === 4 && void confirm()}
              />
            </label>
            <div className="dialog-actions">
              <button className="primary" disabled={busy || check.length !== 4} onClick={() => void confirm()}>
                {t('I stored it')}
              </button>
              <button className="ghost" onClick={() => void close()}>
                {t('Cancel')}
              </button>
            </div>
          </>
        )}

        {step === 'restore' && (
          <>
            <h2>{status.state === 'rebind' ? t('Rebind this device with the recovery key') : t('Enter your recovery key')}</h2>
            <p>
              {status.state === 'rebind'
                ? t("This device's key was recreated. Enter your stored recovery key to continue as the same user.")
                : t('Enter your stored recovery key to bind this device to the same user.')}
            </p>
            <textarea
              className="recovery-input"
              value={input}
              autoFocus
              rows={3}
              spellCheck={false}
              placeholder="WA1-XXXX-XXXX-…"
              aria-label={t('Recovery key')}
              onChange={(e) => setInput(e.target.value)}
            />
            <div className="dialog-actions">
              <button className="primary" disabled={busy || input.trim().length < 20} onClick={() => void restore()}>
                {t('Confirm')}
              </button>
              {status.state !== 'rebind' && (
                <button disabled={busy} onClick={() => setStep('intro')}>
                  {t('Back')}
                </button>
              )}
              {status.state === 'rebind' && (
                <button disabled={busy} data-testid="recovery-lost" onClick={() => setStep('renew')}>
                  {t('I lost my recovery key')}
                </button>
              )}
              <button className="ghost" onClick={() => void close()}>
                {t('Later')}
              </button>
            </div>
          </>
        )}

        {step === 'done' && (
          <>
            <h2>{t('Recovery key is ready')}</h2>
            <p>{t("This device is bound to the recovery key's user. The recovery key was not saved on this device.")}</p>
            {status.user && (
              <p className="faint">
                {t('User ID')} <code>{status.user}</code>
              </p>
            )}
            {renewing && (
              <p className="warn" data-testid="recovery-renewed">
                {t('Backups made before this open only with the old key. Make a new backup now in Settings > General > Backup and restore.')}
              </p>
            )}
            <div className="dialog-actions">
              <button className="primary" onClick={onClose}>
                {t('Close')}
              </button>
              {!renewing && (
                <button className="ghost" data-testid="recovery-lost" onClick={() => setStep('renew')}>
                  {t('Lost it? Create a new one')}
                </button>
              )}
            </div>
          </>
        )}

        {step === 'renew' && (
          <>
            <h2>{t('Create a new recovery key')}</h2>
            <p>{t('The app does not keep your recovery key, so a lost key cannot be shown again. Instead, make a new one and bind this PC to it.')}</p>
            <ul className="recovery-notes">
              <li>{t('Backups you make from now on are locked with the new key. Backup files made before open only with the old key.')}</li>
              <li>{t('Workspaces you already joined keep working on this PC.')}</li>
              <li>{t('The old key can no longer be entered on this PC. Another PC already bound with the old key stays as it is.')}</li>
            </ul>
            <div className="dialog-actions">
              <button className="primary" data-testid="recovery-renew" disabled={busy} onClick={() => void begin(true)}>
                {t('Create a new recovery key')}
              </button>
              <button className="ghost" onClick={() => void close()}>
                {t('Cancel')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
