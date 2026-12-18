// 폰 알림: 이 폰에서 켜고 끈다(웹 푸시). https로 열렸을 때만 되고, iPhone은 홈 화면에 추가한 앱에서만 된다
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { t } from '../shared/i18n'
import type { MobilePushSub } from '../shared/mobileWire'
import { Icon, useApp } from './ui'

/** insecure: http로 열림, install: iPhone의 Safari(홈 화면 앱이 아님), denied: 폰이 막음 */
type PushState = 'insecure' | 'install' | 'unsupported' | 'denied' | 'off' | 'on'
const LATER_KEY = 'krillspace-mobile-push-later'

interface Push {
  state: PushState
  busy: boolean
  set(on: boolean): Promise<void>
}
const PushCtx = createContext<Push>({ state: 'unsupported', busy: false, set: () => Promise.resolve() })

function support(): PushState | undefined {
  if (!window.isSecureContext) return 'insecure'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    const ios = /iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
    return ios && !matchMedia('(display-mode: standalone)').matches ? 'install' : 'unsupported'
  }
  return Notification.permission === 'denied' ? 'denied' : undefined
}

const bytes = (b64u: string) => Uint8Array.from(atob(b64u.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

/** 이 PC의 키로 구독한다. 다른 키로 한 것이 있으면(PC의 키가 바뀜) 새로 */
async function subscribe(key: string): Promise<MobilePushSub> {
  await navigator.serviceWorker.register('sw.js')
  const reg = await navigator.serviceWorker.ready
  const want = bytes(key)
  let sub = await reg.pushManager.getSubscription()
  const had = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : undefined
  if (sub && had && (had.length !== want.length || had.some((x, i) => x !== want[i]))) {
    await sub.unsubscribe()
    sub = null
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want })
  const j = sub.toJSON()
  return { endpoint: sub.endpoint, p256dh: j.keys?.p256dh ?? '', auth: j.keys?.auth ?? '' }
}

export function PushProvider({ children }: { children: ReactNode }) {
  const { client, state: conn, fail } = useApp()
  const [state, setState] = useState<PushState>(() => support() ?? 'off')
  const [busy, setBusy] = useState(false)
  // 붙을 때마다 맞춘다: PC가 켜진 것으로 알면 지금 구독을 다시 알려 준다(브라우저가 주소를 바꿀 수 있다)
  useEffect(() => {
    if (conn !== 'ready') return
    const no = support()
    if (no) return setState(no)
    void (async () => {
      const r = await client.call<{ key: string; on: boolean }>({ m: 'push' })
      if (!r.on || Notification.permission !== 'granted') return setState('off')
      await client.call({ m: 'pushOn', sub: await subscribe(r.key), quiet: true })
      setState('on')
    })().catch(() => setState('off'))
  }, [client, conn])
  const set = useCallback(
    async (on: boolean) => {
      setBusy(true)
      try {
        if (on) {
          // 허락은 누른 바로 그때 물어야 한다(iPhone)
          if ((await Notification.requestPermission()) !== 'granted') return setState(support() ?? 'off')
          const { key } = await client.call<{ key: string }>({ m: 'push' })
          await client.call({ m: 'pushOn', sub: await subscribe(key) })
          setState('on')
        } else {
          await client.call({ m: 'pushOff' })
          setState('off')
          await (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription())?.unsubscribe()
        }
      } catch (e) {
        fail(e)
      } finally {
        setBusy(false)
      }
    },
    [client, fail],
  )
  return <PushCtx.Provider value={{ state, busy, set }}>{children}</PushCtx.Provider>
}

const NOTE: Record<PushState, () => string> = {
  insecure: () => t('Notifications need an https address, and this page was opened over http. On your PC, turn on https in Settings > Mobile (or use a relay server), then connect this phone again.'),
  install: () => t('On iPhone, notifications work only in the home screen app. Tap Share > Add to Home Screen in Safari, open Krillspace from there, and turn them on.'),
  unsupported: () => t("This browser can't receive notifications."),
  denied: () => t('Notifications are blocked on this phone. Allow them for Krillspace in the phone settings, then open this again.'),
  off: () => t('Get a notification when the AI finishes, when it asks for approval, and when someone mentions you or replies to your thread in chat.'),
  on: () => t('You get a notification when the AI finishes, when it asks for approval, and when someone mentions you or replies to your thread in chat. Nothing is sent while you are using the app on the PC or on this phone.'),
}

/** 작업 탭 머리의 종: 누르면 지금 상태와 켜기·끄기 */
export function PushBell() {
  const { state, busy, set } = useContext(PushCtx)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className={`m-bell ${state}`} aria-label={t('Notifications')} onClick={() => setOpen(true)} data-testid="m-bell" data-state={state}>
        <Icon name={state === 'on' ? 'bell' : 'bellOff'} size={20} />
      </button>
      {open && (
        <div className="m-sheet-back" onClick={() => setOpen(false)}>
          <div className="m-sheet" role="dialog" aria-label={t('Notifications')} onClick={(e) => e.stopPropagation()} data-testid="m-push-sheet">
            <strong>{t('Notifications')}</strong>
            <p>{NOTE[state]()}</p>
            <div className="m-approval-btns">
              <button className="m-btn ghost" onClick={() => setOpen(false)}>
                {t('Close')}
              </button>
              {(state === 'on' || state === 'off') && (
                <button className="m-btn" disabled={busy} onClick={() => void set(state === 'off')} data-testid="m-push-set">
                  {state === 'off' ? t('Turn on') : t('Turn off')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

/** 켤 수 있는데 아직 켜지 않은 폰에 한 번 권한다 */
export function PushOffer() {
  const { state, busy, set } = useContext(PushCtx)
  const { state: conn } = useApp()
  const [later, setLater] = useState(() => !!localStorage.getItem(LATER_KEY))
  if (later || conn !== 'ready' || state !== 'off' || Notification.permission !== 'default') return null
  const dismiss = () => (localStorage.setItem(LATER_KEY, '1'), setLater(true))
  return (
    <div className="m-banner m-reconnect" data-testid="m-push-offer">
      <span>{NOTE.off()}</span>
      <button onClick={dismiss}>{t('Not now')}</button>
      <button disabled={busy} onClick={() => void set(true)} data-testid="m-push-offer-on">
        {t('Turn on')}
      </button>
    </div>
  )
}
