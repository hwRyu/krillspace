// 설정 > 모바일: 폰을 이 PC에 잇는다(Tailscale 안에서만). QR을 폰으로 찍으면 폰 브라우저에 작업 탭 대화가 열린다
import { useEffect, useMemo, useState } from 'react'
import { renderSVG } from 'uqr'
import type { MobileStatus } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { Help, Icon, IconButton } from './Icon'

const TAILSCALE = 'https://tailscale.com/download'

export function MobileSettings({ onError }: { onError(e: unknown): void }) {
  const [s, setS] = useState<MobileStatus | null>(null)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const load = () => void cmd('mobile.status', {}).then(setS, onError)
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'mobile.changed') load()
    })
  }, [onError])
  const pairing = s?.pairing && s.pairing.expiresAt > now ? s.pairing : undefined
  useEffect(() => {
    if (!pairing) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [pairing])
  // QR은 화면에서 그린다(주소에 든 비밀은 이 창 밖으로 나가지 않는다)
  const qr = useMemo(() => (pairing ? renderSVG(pairing.url, { ecc: 'M', border: 2, pixelSize: 6 }) : ''), [pairing])
  if (!s) return null
  const left = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0
  const pair = () => void cmd('mobile.pair', {}).then((v) => (setNow(Date.now()), setS(v)), onError)
  return (
    <>
      <h3>
        {t('Use from your phone')}{' '}
        <Help
          testid="settings-mobile-help"
          text={`${t('Your phone opens the Work tab conversations of this PC in its browser: read answers, send messages (also while the AI is working), stop, and answer approvals.')} ${t('It works only inside your Tailscale network: install Tailscale on this PC and your phone and sign in with the same account. There is no server in between, and everything is end-to-end encrypted with a key from the QR code.')} ${t('On the phone, add the page to the home screen to open it like an app.')}`}
        />
      </h3>
      {!s.secure ? (
        <p className="banner" data-testid="mobile-insecure">
          {t("This PC can't keep the phone's key safely (no system key storage), so phones can't be connected.")}
        </p>
      ) : !s.address ? (
        <div className="banner mobile-banner" data-testid="mobile-no-tailscale">
          <span>{t('Tailscale is not connected on this PC. Install Tailscale on this PC and your phone, sign in with the same account, and turn it on.')}</span>
          <button className="with-icon no-shrink" onClick={() => window.open(TAILSCALE)}>
            <Icon name="external" /> {t('Get Tailscale')}
          </button>
        </div>
      ) : (
        <p className="faint" data-testid="mobile-address">
          {s.listening ? t('Waiting for phones at {address} (Tailscale).', { address: s.address }) : t('This PC on Tailscale: {address}', { address: s.address })}
        </p>
      )}
      {pairing ? (
        <div className="mobile-pair" data-testid="mobile-pairing">
          <div className="mobile-qr" role="img" aria-label={t('QR code to connect a phone')} dangerouslySetInnerHTML={{ __html: qr }} />
          <div>
            <p>{t('Scan this with the phone camera. The phone must be on Tailscale too.')}</p>
            <p className="faint">{t('If you open Krillspace from the home screen icon, enter this code there instead:')}</p>
            <p className="mobile-code" data-testid="mobile-code">
              {pairing.code}
            </p>
            <p className="faint">{t('Valid for {s} more seconds, once.', { s: left })}</p>
            <div className="row">
              <IconButton icon="copy" label={t('Copy the link (to open it on the phone another way)')} data-testid="mobile-copy" onClick={() => void navigator.clipboard.writeText(pairing.url)} />
              <IconButton icon="close" label={t('Cancel')} data-testid="mobile-cancel" onClick={() => void cmd('mobile.cancelPair', {}).then(setS, onError)} />
            </div>
          </div>
        </div>
      ) : (
        <button className="primary with-icon" data-testid="mobile-pair" disabled={!s.secure || !s.address} onClick={pair}>
          <Icon name="plus" /> {t('Connect a phone')}
        </button>
      )}
      <h3>{t('Connected phones')}</h3>
      {s.devices.length === 0 ? (
        <p className="faint" data-testid="mobile-devices-empty">
          {t('None yet.')}
        </p>
      ) : (
        <ul className="mobile-devices" data-testid="mobile-devices">
          {s.devices.map((d) => (
            <li key={d.id} data-testid="mobile-device" data-online={d.online ? 'yes' : 'no'}>
              <span className={`term-dot ${d.online ? 'done' : 'waiting'}`} />
              <span className="grow">{d.name}</span>
              <span className="faint">{d.online ? t('Connected now') : d.lastSeen ? t('Last seen {when}', { when: new Date(d.lastSeen).toLocaleString() }) : ''}</span>
              <IconButton icon="trash" label={t('Disconnect this phone')} data-testid="mobile-device-remove" onClick={() => void cmd('mobile.removeDevice', { id: d.id }).then(setS, onError)} />
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
