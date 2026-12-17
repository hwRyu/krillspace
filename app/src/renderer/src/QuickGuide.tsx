// 빠른 기능 안내: 전역 단축키로 뜨는 작은 창들(빠른 AI 질문·파일 찾기·일정 추가·메모)과 앱 안의 단축키를 한 장씩 보여 준다.
// 장마다 지금 쓰는 단축키(설정에서 바꾼 것)와 "지금 해 보기" 단추가 있다.
// 도움말 메뉴, 설정의 단축키 칸에서 연다. 처음에는 작업 탭 둘러보기를 본 뒤 한 번 저절로 뜬다(Tour.tsx의 useTour).

import { useEffect, useState } from 'react'
import { t } from '../../shared/i18n'
import { keyLabel } from '../../shared/shortcuts'
import { bridge, cmd } from './api'
import { Icon } from './Icon'

interface Page {
  id: string
  icon: string
  title: string
  /** 전역 단축키의 id(SHORTCUTS) */
  key?: string
  lines: string[]
  /** 지금 해 보기: 띄울 작은 창 */
  show?: 'ask.show' | 'find.show' | 'event.show' | 'quick.show'
}

const PAGES: Page[] = [
  {
    id: 'ask',
    icon: 'agent',
    title: 'Ask the AI quickly',
    key: 'ai.ask',
    show: 'ask.show',
    lines: [
      'Press the shortcut in any app and a small window opens on top. You do not have to switch to Krillspace.',
      'Pick a project with Tab, type your question and press Enter. The answer shows up right there and is kept as a new conversation in that project.',
      'Use ↑↓ to pick an ongoing conversation and keep talking. Press {enter} to open it in the app.',
    ],
  },
  {
    id: 'find',
    icon: 'search',
    title: 'Find files quickly',
    key: 'files.find',
    show: 'find.show',
    lines: [
      'Type part of a file name and results appear as you type.',
      'Narrow by kind and date with the buttons, or type ext:pdf, dm:today or size:>10mb.',
      'Enter opens the file in Krillspace, {enter} opens it in its own app, and dragging a row into a note or chat adds a link.',
    ],
  },
  {
    id: 'event',
    icon: 'calendar',
    title: 'Quick add event',
    key: 'event.quick',
    show: 'event.show',
    lines: [
      'Write one line such as "Meeting tomorrow at 3pm". The date and time are read as you type.',
      'Press Enter to add it right away. {enter} opens the full form to add a place or a reminder.',
      'It works even when Krillspace is behind other windows.',
    ],
  },
  {
    id: 'capture',
    icon: 'noteAdd',
    title: 'Quick capture',
    key: 'quick.open',
    show: 'quick.show',
    lines: [
      'Jot down whatever comes to mind without leaving what you are doing.',
      'Choose where it goes: a to-do, a new note, an event or a channel message.',
      'Enter saves, Shift+Enter starts a new line and Esc closes. It remembers the last place you chose.',
    ],
  },
  {
    id: 'app',
    icon: 'tour',
    title: 'Shortcuts inside the app',
    lines: [],
  },
]

/** 앱 안 단축키 장에 보일 것 */
const IN_APP: { id: string; label: string }[] = [
  { id: 'palette.open', label: 'Search everything and run commands' },
  { id: 'files.focus', label: 'Open the Files tab' },
  { id: 'search.here', label: 'Search in this tab (notes or files)' },
  { id: 'agent.board', label: 'Write a request to the AI (Work tab)' },
  { id: 'view.work', label: 'Go to Work' },
  { id: 'term.toggle', label: 'Toggle terminal' },
]

export function QuickGuide({ onClose, onShortcuts }: { onClose(): void; onShortcuts(): void }) {
  const [at, setAt] = useState(0)
  const [keys, setKeys] = useState<Record<string, string> | null>(null)
  const mac = bridge.platform === 'darwin'
  const page = PAGES[at]!

  useEffect(() => {
    cmd('settings.get', {}).then(
      (s) => setKeys(s.shortcuts),
      () => setKeys({}), // 단축키를 못 읽어도 안내는 보인다
    )
  }, [])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight') setAt((a) => Math.min(a + 1, PAGES.length - 1))
      else if (e.key === 'ArrowLeft') setAt((a) => Math.max(a - 1, 0))
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onClose])

  const shown = (id: string) => (keys === null ? '…' : keys[id] ? keyLabel(keys[id], mac) : t('No shortcut'))
  const line = (s: string) => t(s, { enter: mac ? '⌘Enter' : 'Ctrl+Enter' })

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="dialog quick-guide" role="dialog" aria-modal="true" aria-label={t('Quick features guide')} data-testid="quick-guide" onMouseDown={(e) => e.stopPropagation()}>
        <div className="qg-head">
          <h2>{t('Quick features guide')}</h2>
        </div>
        <div className="qg-body">
          <nav className="qg-nav" aria-label={t('Quick features')}>
            {PAGES.map((p, i) => (
              <button key={p.id} type="button" className={i === at ? 'on' : ''} aria-current={i === at} data-testid={`quick-guide-${p.id}`} onClick={() => setAt(i)}>
                <Icon name={p.icon} />
                <span>{t(p.title)}</span>
              </button>
            ))}
          </nav>
          <section className="qg-page" data-testid="quick-guide-page" data-page={page.id}>
            <div className="qg-title">
              <span className="qg-icon">
                <Icon name={page.icon} />
              </span>
              <h3>{t(page.title)}</h3>
              {page.key && (
                <kbd className="qg-key" data-testid="quick-guide-key">
                  {shown(page.key)}
                </kbd>
              )}
            </div>
            {page.key && <p className="faint qg-where">{t('Works from any app while Krillspace is running.')}</p>}
            {page.lines.length > 0 && (
              <ol className="qg-steps">
                {page.lines.map((s) => (
                  <li key={s}>{line(s)}</li>
                ))}
              </ol>
            )}
            {page.id === 'app' && (
              <table className="qg-keys">
                <tbody>
                  {IN_APP.map((k) => (
                    <tr key={k.id}>
                      <td>
                        <kbd>{shown(k.id)}</kbd>
                      </td>
                      <td>{t(k.label)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="qg-actions">
              {page.show && (
                <button type="button" className="primary" data-testid="quick-guide-try" onClick={() => void cmd(page.show!, {}).catch(() => undefined)}>
                  {t('Try it now')}
                </button>
              )}
              <button type="button" className="ghost" data-testid="quick-guide-keys" onClick={onShortcuts}>
                {t('Change shortcuts')}
              </button>
            </div>
          </section>
        </div>
        <div className="qg-foot">
          <span className="faint">
            {at + 1} / {PAGES.length}
          </span>
          <span className="spacer" />
          {at > 0 && (
            <button type="button" className="ghost" data-testid="quick-guide-back" onClick={() => setAt(at - 1)}>
              {t('Back')}
            </button>
          )}
          <button type="button" className="primary" data-testid="quick-guide-next" onClick={() => (at < PAGES.length - 1 ? setAt(at + 1) : onClose())}>
            {at < PAGES.length - 1 ? t('Next') : t('Finish')}
          </button>
        </div>
      </div>
    </div>
  )
}
