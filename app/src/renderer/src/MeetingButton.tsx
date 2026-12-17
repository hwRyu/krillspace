// 왼쪽 줄 아래의 회의 표시. 회의 중(일정을 하는 중)이거나 모아 둔 알림이 있을 때만 보인다.
// 누르면 작은 메뉴: 모아 둔 알림 지금 보기, 이 회의는 알림 막지 않기(meeting.unhold), 일정 열기.
// 알림을 막는 중이면 빗금 친 종, 아니면 달력 아이콘.

import { useEffect, useRef, useState } from 'react'
import type { MeetingStatus } from '../../shared/api'
import { cmd } from './api'
import { Icon } from './Icon'
import { t } from '../../shared/i18n'

export function MeetingButton({ meeting, onChange, onError, onCalendar }: { meeting: MeetingStatus; onChange(s: MeetingStatus): void; onError(e: unknown): void; onCalendar(): void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  const when = meeting.busy && meeting.until ? t('In a meeting until {time}', { time: new Date(meeting.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }) : t('Meeting is over')
  const tip =
    when +
    (meeting.holding ? ` · ${t('Holding chat notifications')}` : meeting.busy ? ` · ${t('Not holding notifications')}` : '') +
    (meeting.held > 0 ? ` · ${t('{count} notifications held', { count: meeting.held })}` : '')
  const run = (f: () => Promise<MeetingStatus>) => {
    setOpen(false)
    f().then(onChange, onError)
  }
  return (
    <div className="rail-meeting-box" ref={box}>
      <button
        className={`rail-meeting${meeting.busy ? ' on' : ''}${meeting.holding ? ' holding' : ''}`}
        data-testid="meeting-status"
        data-holding={meeting.holding ? 'on' : 'off'}
        data-tip={open ? undefined : tip}
        aria-label={t('Meeting status')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name={meeting.holding ? 'bellOff' : 'calendar'} />
        {meeting.held > 0 && <span className="badge" data-testid="meeting-held">{meeting.held > 99 ? '99+' : meeting.held}</span>}
      </button>
      {open && (
        <div className="rail-meeting-menu" role="menu" aria-label={t('Meeting status')} data-testid="meeting-menu">
          <div className="rail-meeting-when">{when}</div>
          {meeting.held > 0 && (
            <button role="menuitem" data-testid="meeting-release" onClick={() => run(() => cmd('meeting.release', {}))}>
              <Icon name="bell" />
              <span>{t('Show {count} held notifications now', { count: meeting.held })}</span>
            </button>
          )}
          {meeting.holding && (
            <button role="menuitem" data-testid="meeting-unhold" onClick={() => run(() => cmd('meeting.unhold', {}))}>
              <Icon name="bell" />
              <span>{t('Stop holding notifications for this meeting')}</span>
            </button>
          )}
          <button
            role="menuitem"
            data-testid="meeting-calendar"
            onClick={() => {
              setOpen(false)
              onCalendar()
            }}
          >
            <Icon name="calendar" />
            <span>{t('Open calendar')}</span>
          </button>
        </div>
      )}
    </div>
  )
}
