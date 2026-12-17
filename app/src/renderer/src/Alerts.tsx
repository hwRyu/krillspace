// 통합 알림: 왼쪽 줄 아래의 종 단추와 그 창. 앱 안에서 잠깐 떴다 사라지는 알림(채팅의 멘션·스레드·새 글,
// 다른 화면에 있을 때 끝난 AI 답, 사용자를 기다리거나 끝난 터미널, 일정 알림, 팀 AI 지침 변경)을 한곳에 모아 둔다.
// 이 창(화면)의 메모리에만 있고 앱을 끄면 비워진다(읽지 않은 채팅 수는 채팅 탭의 배지가 따로 센다).
// 글에는 다른 사람이 쓴 이름이 섞이므로 글자로만 그리고, 어디에도 기록하지 않는다.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon, IconButton } from './Icon'
import { t } from '../../shared/i18n'

export interface AlertItem {
  /** 같은 일을 가리는 열쇠. 같은 열쇠가 또 오면 맨 위로 올리고 수를 더한다 */
  key: string
  icon: string
  text: string
  /** 아랫줄에 덧붙일 말(업무 이름, 일정의 달력 이름 등) */
  sub?: string
  at: number
  /** 아직 보지 않은 동안 겹친 수 */
  count: number
  seen: boolean
  /** 누르면 그곳을 연다(없으면 누를 수 없는 알림) */
  open?: () => void
}

/** 모아 두는 알림 수(넘으면 오래된 것부터 버린다) */
const MAX = 50

export interface Alerts {
  items: AlertItem[]
  push(a: { key: string; icon: string; text: string; sub?: string; count?: number; open?: () => void }): void
  /** 모두 본 것으로 친다(창을 닫을 때) */
  seen(): void
  remove(key: string): void
  /** 열쇠가 이 말로 시작하는 알림을 지운다(그 채널을 열어 봤을 때 등) */
  drop(prefix: string): void
  clear(): void
}

export function useAlerts(): Alerts {
  const [items, setItems] = useState<AlertItem[]>([])
  const push = useCallback<Alerts['push']>(
    (a) =>
      setItems((all) => {
        const had = all.find((x) => x.key === a.key)
        const count = (had && !had.seen ? had.count : 0) + Math.max(1, a.count ?? 1)
        return [{ key: a.key, icon: a.icon, text: a.text, sub: a.sub, open: a.open, at: Date.now(), seen: false, count }, ...all.filter((x) => x.key !== a.key)].slice(0, MAX)
      }),
    [],
  )
  const seen = useCallback(() => setItems((all) => (all.some((x) => !x.seen) ? all.map((x) => (x.seen ? x : { ...x, seen: true })) : all)), [])
  const remove = useCallback((key: string) => setItems((all) => all.filter((x) => x.key !== key)), [])
  const drop = useCallback((prefix: string) => setItems((all) => (all.some((x) => x.key.startsWith(prefix)) ? all.filter((x) => !x.key.startsWith(prefix)) : all)), [])
  const clear = useCallback(() => setItems([]), [])
  return { items, push, seen, remove, drop, clear }
}

function ago(ms: number): string {
  const diff = Date.now() - ms
  if (diff < 60_000) return t('Just now')
  if (diff < 3600_000) return t('{n} min ago', { n: Math.floor(diff / 60_000) })
  if (diff < 86400_000) return t('{n} h ago', { n: Math.floor(diff / 3600_000) })
  return new Date(ms).toLocaleDateString()
}

export function AlertsButton({ alerts }: { alerts: Alerts }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const seen = alerts.seen
  const close = useCallback(() => {
    setOpen(false)
    seen()
  }, [seen])
  // "몇 분 전"을 열어 둔 동안 다시 그린다
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => !box.current?.contains(e.target as Node) && close()
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close()
    const timer = setInterval(() => setTick((n) => n + 1), 30_000)
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    return () => {
      clearInterval(timer)
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', key)
    }
  }, [open, close])
  const fresh = alerts.items.filter((x) => !x.seen).length
  const tip = fresh > 0 ? `${t('Notifications')} · ${t('{count} new', { count: fresh })}` : t('Notifications')
  return (
    <div className="rail-alerts-box" ref={box}>
      <button className={`rail-alerts${open ? ' open' : ''}`} data-testid="alerts" data-tip={open ? undefined : tip} aria-label={t('Notifications')} aria-haspopup="dialog" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        <Icon name="bell" />
        {fresh > 0 && !open && (
          <span className="badge" data-testid="alerts-badge">
            {fresh > 99 ? '99+' : fresh}
          </span>
        )}
      </button>
      {open && (
        <div className="rail-alerts-pop" role="dialog" aria-label={t('Notifications')} data-testid="alerts-pop">
          <div className="rail-alerts-head">
            <strong>{t('Notifications')}</strong>
            {alerts.items.length > 0 && <IconButton icon="trash" label={t('Clear all notifications')} data-testid="alerts-clear" onClick={alerts.clear} />}
          </div>
          {alerts.items.length === 0 ? (
            <div className="rail-alerts-empty" data-testid="alerts-empty">
              {t('No notifications yet.')}
            </div>
          ) : (
            <ul className="rail-alerts-list">
              {alerts.items.map((a) => (
                <li key={a.key} className={a.seen ? undefined : 'fresh'} data-testid="alert-item">
                  <button
                    type="button"
                    className="rail-alerts-item"
                    disabled={!a.open}
                    onClick={() => {
                      close()
                      a.open?.()
                    }}
                  >
                    <Icon name={a.icon} />
                    <span className="rail-alerts-text">
                      <span className="rail-alerts-title">
                        {a.text}
                        {a.count > 1 && <em>{a.count > 99 ? '99+' : a.count}</em>}
                      </span>
                      <span className="rail-alerts-sub">{[a.sub, ago(a.at)].filter(Boolean).join(' · ')}</span>
                    </span>
                  </button>
                  <IconButton icon="close" label={t('Dismiss')} data-testid="alert-dismiss" onClick={() => alerts.remove(a.key)} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
