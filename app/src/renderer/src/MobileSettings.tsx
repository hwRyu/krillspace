// 설정 > 모바일: 폰을 이 PC에 잇는다(Tailscale 안에서, 또는 사용자가 띄운 중계 서버를 거쳐). QR을 폰으로 찍으면 폰 브라우저에 작업 탭 대화가 열린다
import { useEffect, useMemo, useState } from 'react'
import { renderSVG } from 'uqr'
import type { MobileStatus, MobileVia } from '../../shared/api'
import { getLang, t } from '../../shared/i18n'
import { bridge, cmd, CommandError } from './api'
import { Help, Icon, IconButton } from './Icon'

/** 연결 방법마다 이을 수 있는 폰 수(main/mobile/gateway.ts의 MAX_DEVICES) */
const MAX_PHONES = 5
const TAILSCALE = 'https://tailscale.com/download'
/** Tailscale 관리 화면: MagicDNS와 HTTPS Certificates를 켜는 곳 */
const TAILSCALE_DNS = 'https://login.tailscale.com/admin/dns'
const relayGuide = () => `https://github.com/hwRyu/krillspace/blob/main/app/relay-cloudflare/README${getLang() === 'ko' ? '.ko' : ''}.md`

export function MobileSettings({ onError }: { onError(e: unknown): void }) {
  const [s, setS] = useState<MobileStatus | null>(null)
  const [now, setNow] = useState(Date.now())
  const [pick, setPick] = useState<MobileVia>()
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
  // 중계 서버를 아직 넣지 않았으면 고른 것만 보이고(주소·토큰 칸), 저장할 때 길이 바뀐다
  const via = pick ?? s.via
  // 폰 목록과 대수는 연결 방법마다 따로다(길을 모르는 예전 폰은 지금 길에 보인다)
  const phonesOf = (v: MobileVia) => s.devices.filter((d) => (d.via ?? s.via) === v)
  const phones = phonesOf(via)
  const left = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0
  const pair = () => void cmd('mobile.pair', {}).then((v) => (setNow(Date.now()), setS(v)), onError)
  const choose = (v: MobileVia) => {
    if (v === 'relay' && !s.relay) return setPick(v)
    setPick(undefined)
    if (v !== s.via) void cmd('mobile.setVia', { via: v }).then(setS, onError)
  }
  const done = (v: MobileStatus) => (setPick(undefined), setS(v))
  return (
    <>
      <h3>
        {t('Use from your phone')}{' '}
        <Help
          testid="settings-mobile-help"
          text={`${t('Your phone opens the Work tab conversations of this PC in its browser: read answers, send messages (also while the AI is working), stop, and answer approvals.')} ${t('Everything is end-to-end encrypted with a key from the QR code.')} ${t('On the phone, add the page to the home screen to open it like an app.')}`}
        />
      </h3>
      <div className="mobile-via" role="radiogroup" aria-label={t('How phones connect')}>
        {(
          [
            ['tailscale', 'Tailscale', t('Install Tailscale on this PC and your phone and sign in with the same account. No server in between.')],
            ['relay', t('Relay server'), t('Goes through a small server you run under your own account. The phone needs nothing installed.')],
          ] as const
        ).map(([v, label, note]) => (
          <label key={v} data-on={via === v ? 'yes' : 'no'}>
            <input type="radio" name="mobile-via" data-testid={`mobile-via-${v}`} checked={via === v} onChange={() => choose(v)} />
            <span>
              <b>
                {label} {phonesOf(v).length > 0 && <span className="mobile-via-count">{t('{n} phones', { n: phonesOf(v).length })}</span>}
              </b>
              <span className="faint">{note}</span>
            </span>
          </label>
        ))}
      </div>
      {!s.secure && (
        <p className="banner" data-testid="mobile-insecure">
          {t("This PC can't keep the phone's key safely (no system key storage), so phones can't be connected.")}
        </p>
      )}
      {via === 'relay' ? (
        <Relay s={s} setS={done} onError={onError} />
      ) : !s.address ? (
        <div className="banner mobile-banner" data-testid="mobile-no-tailscale">
          <span>{t('Tailscale is not connected on this PC. Install Tailscale on this PC and your phone, sign in with the same account, and turn it on.')}</span>
          <button className="with-icon no-shrink" onClick={() => window.open(TAILSCALE)}>
            <Icon name="external" /> {t('Get Tailscale')}
          </button>
        </div>
      ) : (
        <p className="faint" data-testid="mobile-address">
          {s.listening ? t('Waiting for phones at {address}.', { address: s.address }) : t('This PC on Tailscale: {address}', { address: s.address })}
        </p>
      )}
      {via === 'tailscale' && s.address && <Https s={s} setS={setS} onError={onError} />}
      {pairing ? (
        <div className="mobile-pair" data-testid="mobile-pairing">
          <div className="mobile-qr" role="img" aria-label={t('QR code to connect a phone')} dangerouslySetInnerHTML={{ __html: qr }} />
          <div>
            <p>{s.via === 'relay' ? t('Scan this with the phone camera. It opens through the relay server, so Tailscale is not needed on the phone.') : t('Scan this with the phone camera. The phone must be on Tailscale too.')}</p>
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
        <button className="primary with-icon" data-testid="mobile-pair" disabled={!s.secure || via !== s.via || (via === 'tailscale' && !s.address)} onClick={pair}>
          <Icon name="plus" /> {t('Connect a phone')}
        </button>
      )}
      <h3 data-testid="mobile-count">
        {t('Connected phones')} <span className="faint">{phones.length}/{MAX_PHONES}</span>
      </h3>
      {phones.length === 0 ? (
        <p className="faint" data-testid="mobile-devices-empty">
          {t('None yet.')}
        </p>
      ) : (
        <ul className="mobile-devices" data-testid="mobile-devices">
          {phones.map((d) => (
            <li key={d.id} data-testid="mobile-device" data-online={d.online ? 'yes' : 'no'}>
              <span className={`term-dot ${d.online ? 'done' : 'waiting'}`} />
              <span className="grow">{d.name}</span>
              {d.push && (
                <span className="mobile-push-on" role="img" data-testid="mobile-device-push" data-tip={t('Notifications are on')} aria-label={t('Notifications are on')}>
                  <Icon name="bell" />
                </span>
              )}
              <span className="faint">{d.online ? t('Connected now') : d.lastSeen ? t('Last seen {when}', { when: new Date(d.lastSeen).toLocaleString() }) : ''}</span>
              <IconButton icon="trash" label={t('Disconnect this phone')} data-testid="mobile-device-remove" onClick={() => void cmd('mobile.removeDevice', { id: d.id }).then(setS, onError)} />
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

/** Tailscale의 https 주소: 폰 알림은 https로 연 폰에서만 된다. http로 이은 폰은 그대로 쓴다 */
function Https({ s, setS, onError }: { s: MobileStatus; setS(v: MobileStatus): void; onError(e: unknown): void }) {
  const [busy, setBusy] = useState(false)
  const [need, setNeed] = useState(false)
  const set = (on: boolean) => {
    setBusy(true)
    setNeed(false)
    void cmd('mobile.setHttps', { on })
      .then(setS, (e) => (e instanceof CommandError && e.error.code === 'MOBILE-0013' ? setNeed(true) : onError(e)))
      .finally(() => setBusy(false))
  }
  return (
    <div className="mobile-https" data-testid="mobile-https" data-state={s.https.state}>
      <label>
        <input type="checkbox" checked={s.https.on} disabled={busy} onChange={(e) => set(e.target.checked)} data-testid="mobile-https-on" />
        <span>{t('Also use https (needed for phone notifications)')}</span>
      </label>
      <Help
        testid="mobile-https-help"
        text={`${t('Phones already connected over http keep working. To get notifications, connect the phone again with a new QR code.')} ${t("Tailscale gets the certificate from Let's Encrypt, so this PC's Tailscale name appears in the public certificate log.")}`}
      />
      {busy && !s.https.on ? (
        <p className="faint">{t('Getting a certificate from Tailscale. The first time can take a minute.')}</p>
      ) : s.https.state === 'on' ? (
        <p className="faint">{t('New QR codes open {host}.', { host: s.https.host ?? '' })}</p>
      ) : s.https.state === 'starting' ? (
        <p className="faint">{t('Getting a certificate from Tailscale. The first time can take a minute.')}</p>
      ) : s.https.state === 'failed' ? (
        <p className="faint">{t("Couldn't open https, so new QR codes use http. Trying again every few minutes.")}</p>
      ) : null}
      {need && (
        <div className="banner mobile-banner" data-testid="mobile-https-need">
          <span>{t('HTTPS is off in your Tailscale network. On the DNS page of the Tailscale admin console, turn on MagicDNS and HTTPS Certificates, then check this again.')}</span>
          <button className="with-icon no-shrink" onClick={() => window.open(TAILSCALE_DNS)}>
            <Icon name="external" /> {t('Open the admin console')}
          </button>
        </div>
      )}
    </div>
  )
}

const RELAY_STATE: Record<NonNullable<MobileStatus['relay']>['state'], { dot: string; text(): string }> = {
  idle: { dot: 'none', text: () => t('Connects when a phone is connected or you show a QR code.') },
  connecting: { dot: 'working', text: () => t('Connecting…') },
  online: { dot: 'done', text: () => t('Connected') },
  offline: { dot: 'waiting', text: () => t("Can't reach the server. Retrying.") },
  denied: { dot: 'waiting', text: () => t('The server refused the token.') },
}

/** 중계 서버: Tailscale 없이 밖에서 쓰려면 사용자가 자기 계정으로 띄운 중계 서버의 주소와 토큰을 넣는다 */
function Relay({ s, setS, onError }: { s: MobileStatus; setS(v: MobileStatus): void; onError(e: unknown): void }) {
  const [edit, setEdit] = useState(false)
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const save = () =>
    void cmd('mobile.setRelay', { url, token }).then((v) => {
      setS(v)
      setEdit(false)
      setToken('')
    }, onError)
  const st = s.relay ? RELAY_STATE[s.relay.state] : undefined
  return (
    <div className="mobile-relay-box">
      {s.relay && st && !edit ? (
        <div className="mobile-relay" data-testid="mobile-relay" data-state={s.relay.state}>
          <span className={`term-dot ${st.dot}`} />
          <span className="grow">
            {s.relay.url}
            <span className="faint"> · {st.text()}</span>
          </span>
          <IconButton icon="edit" label={t('Change the relay server')} data-testid="mobile-relay-edit" onClick={() => (setUrl(s.relay!.url), setEdit(true))} />
          <IconButton icon="trash" label={t('Remove the relay server')} data-testid="mobile-relay-remove" onClick={() => void cmd('mobile.clearRelay', {}).then(setS, onError)} />
        </div>
      ) : (
        <form
          className="mobile-relay-form"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://krillspace-relay.<name>.workers.dev" aria-label={t('Relay server address')} data-testid="mobile-relay-url" spellCheck={false} />
          <input value={token} onChange={(e) => setToken(e.target.value)} type="password" placeholder={t('Token')} aria-label={t('Relay server token')} data-testid="mobile-relay-token" autoComplete="off" />
          <button className="primary" disabled={!url.trim() || token.trim().length < 16 || !s.secure} data-testid="mobile-relay-save">
            {t('Save')}
          </button>
          {edit && (
            <IconButton icon="close" label={t('Cancel')} onClick={() => setEdit(false)} />
          )}
        </form>
      )}
      {!s.relay && <p className="faint">{t('When you save, phones connect through this server instead of Tailscale.')}</p>}
      <button className="with-icon" data-testid="mobile-relay-guide" onClick={() => window.open(relayGuide())}>
        <Icon name="external" /> {t('How to set up a relay server')}
      </button>
      <Help testid="settings-relay-help" text={t('The relay only passes encrypted messages; it cannot read your conversations.')} />
    </div>
  )
}
