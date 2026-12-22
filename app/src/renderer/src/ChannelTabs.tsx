// 채널 위의 탭 줄. "메시지"(지금의 대화)는 늘 있고, 그 옆에 공유 노트·링크·플러그인 탭을 더한다.
//   - 노트 탭: 노트가 하나면 바로 열고, 여럿이면 탭 아래에 목록이 뜨고 고른 노트를 그 탭에서 연다
//   - 링크 탭: 브라우저로 연다(앱 안에서 띄우지 않는다). 여럿이면 목록에서 고른다
//   - 플러그인 탭: 채널 탭 자리가 있는 플러그인의 화면을 그 탭에서 띄운다. 이 기기에 그 플러그인이 없으면 설치하라고 알린다
// 탭은 나만 보는 것(이 기기의 보기 설정)과 채널의 모든 사람에게 보이는 것(기록 'ctab')이 있다.
// 탭 이름, 링크의 이름과 주소, 플러그인 이름은 남이 쓴 글일 수 있다: 글자로만 그리고, 링크는 http/https만 연다.
import { useEffect, useRef, useState } from 'react'
import type { ChannelInfo, ChannelTabInfo, WsNoteInfo } from '../../shared/api'
import type { PluginInfo } from '../../shared/plugins'
import { cmd } from './api'
import { t } from '../../shared/i18n'
import { Help, Icon, IconButton } from './Icon'
import { GoLink, GO_PLUGINS, openSettings } from './goto'

const MAX_ITEMS = 20
const MAX_TABS = 10
const URL_OK = /^https?:\/\/[^\s\p{Cc}]+$/u

/** 탭이 가리키는 노트 가운데 이 기기에 있는 것(순서대로) */
export const tabNotes = (tab: ChannelTabInfo, notes: WsNoteInfo[]): WsNoteInfo[] => (tab.notes ?? []).map((id) => notes.find((n) => n.id === id)).filter((n): n is WsNoteInfo => !!n)

const ICON: Record<ChannelTabInfo['kind'], string> = { note: 'notes', link: 'globe', plugin: 'plugins' }

interface BarProps {
  channel: ChannelInfo
  notes: WsNoteInfo[]
  /** 지금 보는 탭(null이면 메시지) */
  active: string | null
  /** 탭을 연다. 노트 탭이면 고른 노트도 */
  onPick(tab: ChannelTabInfo | null, note?: string): void
  onOpenLink(url: string): void
  /** 탭을 더하거나(tab 없음) 고친다 */
  onEdit(tab?: ChannelTabInfo): void
  /** 모두에게 보이는 탭을 이 사용자가 바꿀 수 있는가 */
  canShare: boolean
  flash(text: string): void
}

export function ChannelTabBar({ channel, notes, active, onPick, onOpenLink, onEdit, canShare, flash }: BarProps) {
  // 여러 개를 담은 탭을 누르면 그 아래에 뜨는 목록(탭 ID)
  const [open, setOpen] = useState<string | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => setOpen(null), [channel.id])
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e instanceof MouseEvent && e.target instanceof Node && bar.current?.contains(e.target)) return
      setOpen(null)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', close)
    }
  }, [open])

  // 링크 탭: 기본 브라우저, 또는 탭을 만들 때 고른 앱 브라우저(로그인이 이 기기의 앱에 남는 작은 창)
  const openLink = (url: string, app?: boolean) => {
    if (!URL_OK.test(url)) return
    if (!app) return (onOpenLink(url), flash(t('Opened in your browser.')))
    void cmd('web.open', { url }).then(
      () => flash(t('Opened in the app browser.')),
      () => flash(t("Couldn't open the app browser.")),
    )
  }
  const click = (tab: ChannelTabInfo) => {
    if (tab.kind === 'plugin') return (setOpen(null), onPick(tab))
    if (tab.kind === 'link') {
      const links = tab.links ?? []
      if (links.length === 1) return (setOpen(null), openLink(links[0].url, tab.app))
      return setOpen(open === tab.id ? null : tab.id)
    }
    const live = tabNotes(tab, notes)
    // 노트가 하나거나 하나도 못 찾았으면 바로 탭을 연다(못 찾았다는 말은 탭 안에서 한다)
    if (live.length <= 1) return (setOpen(null), onPick(tab, live[0]?.id))
    setOpen(open === tab.id ? null : tab.id)
  }

  return (
    <div className="chtabs" role="tablist" aria-label={t('Channel tabs')} data-testid="chtabs" ref={bar}>
      <button type="button" role="tab" aria-selected={active === null} className={`chtab${active === null ? ' on' : ''}`} data-testid="chtab-messages" onClick={() => (setOpen(null), onPick(null))}>
        <Icon name="chat" />
        <span>{t('Messages')}</span>
      </button>
      {channel.tabs.map((tab) => {
        const editable = tab.shared ? canShare : true
        const count = tab.kind === 'note' ? (tab.notes?.length ?? 0) : tab.kind === 'link' ? (tab.links?.length ?? 0) : 1
        const where = tab.shared ? t('Everyone in this channel sees this tab') : t('Only you see this tab (on this device)')
        return (
          <span key={tab.id} className="chtab-wrap">
            <button
              type="button"
              role="tab"
              aria-selected={active === tab.id}
              aria-haspopup={count > 1 ? 'menu' : undefined}
              aria-expanded={count > 1 ? open === tab.id : undefined}
              className={`chtab${active === tab.id ? ' on' : ''}`}
              data-testid="chtab"
              data-tab={tab.id}
              data-kind={tab.kind}
              data-shared={tab.shared ? '1' : '0'}
              data-tip={tab.kind === 'link' ? `${where} · ${tab.app ? t('Opens in the app browser') : t('Opens in your browser')}` : where}
              data-app={tab.kind === 'link' && tab.app ? '1' : undefined}
              onClick={() => click(tab)}
            >
              <Icon name={ICON[tab.kind]} />
              <span className="chtab-name">{tab.name}</span>
              {count > 1 && <span className="chtab-count">{count}</span>}
              {!tab.shared && <span className="chtab-own" aria-hidden="true"><Icon name="eye" /></span>}
            </button>
            {editable && <IconButton icon="edit" className="chtab-edit" data-testid="chtab-edit" label={t('Edit tab')} onClick={() => (setOpen(null), onEdit(tab))} />}
            {open === tab.id && (
              <ul className="chtab-list" role="menu" data-testid="chtab-list">
                {tab.kind === 'note' &&
                  tabNotes(tab, notes).map((n) => (
                    <li key={n.id}>
                      <button type="button" role="menuitem" data-testid="chtab-item" onClick={() => (setOpen(null), onPick(tab, n.id))}>
                        <Icon name="notes" />
                        <span>{n.title}</span>
                      </button>
                    </li>
                  ))}
                {tab.kind === 'link' &&
                  (tab.links ?? []).map((l, i) => (
                    <li key={i}>
                      <button type="button" role="menuitem" data-testid="chtab-item" data-url={l.url} title={l.url} onClick={() => (setOpen(null), openLink(l.url, tab.app))}>
                        <Icon name="external" />
                        <span>{l.label || l.url}</span>
                        {l.label && <span className="faint chtab-url">{l.url}</span>}
                      </button>
                    </li>
                  ))}
              </ul>
            )}
          </span>
        )
      })}
      <IconButton icon="plus" className="chtab-add" data-testid="chtab-add" label={t('Add a tab')} onClick={() => (setOpen(null), onEdit())} />
    </div>
  )
}

interface DialogProps {
  ws: string
  channel: ChannelInfo
  /** 고칠 탭. 없으면 새 탭 */
  tab?: ChannelTabInfo
  /** 이 채널의 공유 노트 */
  notes: WsNoteInfo[]
  /** 채널 탭 자리가 있는, 켜져 있는 플러그인 */
  plugins: PluginInfo[]
  canShare: boolean
  /** 모두에게 보이는 탭을 만들 수 없는 까닭(canShare가 false일 때) */
  shareWhy?: string
  onSaved(id: string): void
  onDeleted(id: string): void
  onError(e: unknown): void
  onClose(): void
}

type Row = { url: string; label: string }

export function ChannelTabDialog({ ws, channel, tab, notes, plugins, canShare, shareWhy, onSaved, onDeleted, onError, onClose }: DialogProps) {
  const [kind, setKind] = useState<ChannelTabInfo['kind']>(tab?.kind ?? 'note')
  const [name, setName] = useState(tab?.name ?? '')
  const [picked, setPicked] = useState<string[]>(tab?.notes?.filter((id) => notes.some((n) => n.id === id)) ?? [])
  const [links, setLinks] = useState<Row[]>(tab?.links?.length ? tab.links.map((l) => ({ ...l })) : [{ url: '', label: '' }])
  const [plugin, setPlugin] = useState<string>(tab?.plugin?.id ?? '')
  const [inApp, setInApp] = useState(tab?.app === true)
  const [shared, setShared] = useState(tab ? tab.shared : false)
  const [busy, setBusy] = useState(false)

  const rows = links.filter((l) => l.url.trim())
  const badUrl = rows.find((l) => !URL_OK.test(l.url.trim()))
  const chosen = plugins.find((p) => p.id === plugin)
  // 이름을 비워 두면 고른 것의 이름을 쓴다
  const auto = kind === 'note' ? (notes.find((n) => n.id === picked[0])?.title ?? '') : kind === 'link' ? (rows[0]?.label.trim() || hostOf(rows[0]?.url)) : chosen?.places.channelTab ? t(chosen.places.channelTab.title) : ''
  const finalName = (name.trim() || auto).slice(0, 40)
  const ready = !!finalName && !badUrl && (kind === 'note' ? picked.length > 0 : kind === 'link' ? rows.length > 0 : !!chosen)
  const full = !tab && channel.tabs.filter((x) => x.shared === shared).length >= MAX_TABS

  const save = () => {
    if (!ready || busy || full) return
    setBusy(true)
    cmd('chat.saveTab', {
      ws,
      channel: channel.id,
      id: tab?.id,
      shared,
      name: finalName,
      kind,
      notes: kind === 'note' ? picked : undefined,
      links: kind === 'link' ? rows.map((l) => ({ url: l.url.trim(), label: l.label.trim() })) : undefined,
      app: kind === 'link' && inApp ? true : undefined,
      plugin: kind === 'plugin' && chosen ? { id: chosen.id, name: chosen.name } : undefined,
    })
      .then((r) => onSaved(r.id), onError)
      .finally(() => setBusy(false))
  }
  const remove = () => {
    if (!tab || busy) return
    if (!window.confirm(tab.shared ? t('Remove the tab "{name}" for everyone in this channel?', { name: tab.name }) : t('Remove the tab "{name}"?', { name: tab.name }))) return
    setBusy(true)
    cmd('chat.deleteTab', { ws, channel: channel.id, id: tab.id })
      .then(() => onDeleted(tab.id), onError)
      .finally(() => setBusy(false))
  }
  const setRow = (i: number, part: Partial<Row>) => setLinks((l) => l.map((r, j) => (j === i ? { ...r, ...part } : r)))

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="dialog chtab-dialog" role="dialog" aria-label={tab ? t('Edit tab') : t('Add a tab')} data-testid="chtab-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="channel-dialog-head">
          <h2>{tab ? t('Edit tab') : t('Add a tab')}</h2>
          <IconButton icon="close" label={t('Close')} data-testid="chtab-dialog-close" onClick={onClose} />
        </div>

        <fieldset className="chtab-group">
          <legend>{t('What the tab shows')}</legend>
          <div className="chtab-kinds">
            {(
              [
                ['note', t('Notes'), t('Notes of this channel, opened in the tab')],
                ['link', t('Links'), t('Websites, opened in a browser')],
                ['plugin', t('Plugin'), t('A plugin screen, shown in the tab')],
              ] as const
            ).map(([k, label, hint]) => (
              <label key={k} className={`chtab-kind${kind === k ? ' on' : ''}`}>
                <input type="radio" name="chtab-kind" data-testid={`chtab-kind-${k}`} checked={kind === k} onChange={() => setKind(k)} />
                <Icon name={ICON[k]} />
                <span>
                  <strong>{label}</strong>
                  <span className="faint">{hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {kind === 'note' && (
          <fieldset className="chtab-group" data-testid="chtab-notes">
            <legend>{t('Notes to show ({count} selected)', { count: picked.length })}</legend>
            {notes.length === 0 ? (
              <p className="faint">{t('This channel has no notes yet. Create a note in this channel first (the note button at the top of the channel).')}</p>
            ) : (
              <ul className="chtab-picks">
                {notes.map((n) => (
                  <li key={n.id}>
                    <label>
                      <input
                        type="checkbox"
                        data-testid="chtab-note"
                        checked={picked.includes(n.id)}
                        disabled={!picked.includes(n.id) && picked.length >= MAX_ITEMS}
                        onChange={(e) => setPicked((p) => (e.target.checked ? [...p, n.id] : p.filter((x) => x !== n.id)))}
                      />
                      <span>{n.title}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <p className="faint">{t('With one note, the tab opens it right away. With several, the tab shows a list to pick from.')}</p>
          </fieldset>
        )}

        {kind === 'link' && (
          <fieldset className="chtab-group" data-testid="chtab-links">
            <legend>{t('Links to open')}</legend>
            {links.map((l, i) => (
              <div key={i} className="chtab-link-row">
                <input className="search" data-testid="chtab-link-label" maxLength={80} placeholder={t('Name (optional)')} value={l.label} onChange={(e) => setRow(i, { label: e.target.value })} />
                <input className="search chtab-link-url" data-testid="chtab-link-url" maxLength={2000} placeholder="https://" spellCheck={false} value={l.url} onChange={(e) => setRow(i, { url: e.target.value })} />
                <IconButton icon="trash" label={t('Remove this link')} disabled={links.length === 1} onClick={() => setLinks((x) => x.filter((_, j) => j !== i))} />
              </div>
            ))}
            {links.length < MAX_ITEMS && (
              <button type="button" className="link" data-testid="chtab-link-add" onClick={() => setLinks((x) => [...x, { url: '', label: '' }])}>
                {t('Add another link')}
              </button>
            )}
            {badUrl && (
              <p className="error-text" data-testid="chtab-link-bad">
                {t('A link must start with http:// or https:// and have no spaces.')}
              </p>
            )}
            <div className="chtab-open" role="radiogroup" aria-label={t('Open links in')}>
              <span className="faint">{t('Open links in')}</span>
              <label>
                <input type="radio" name="chtab-open" data-testid="chtab-open-browser" checked={!inApp} onChange={() => setInApp(false)} />
                {t('Your browser')}
              </label>
              <label>
                <input type="radio" name="chtab-open" data-testid="chtab-open-app" checked={inApp} onChange={() => setInApp(true)} />
                {t('App browser')}
              </label>
              <Help text={t('Your browser: the browser you normally use. App browser: a small browser window in this app that remembers sign-ins on this device. Use it for company sites you sign in to once, such as a groupware or service desk. Plugins that read sites use the same sign-ins.')} />
            </div>
            <p className="faint">{t('With several links, the tab shows a list to pick from.')}</p>
          </fieldset>
        )}

        {kind === 'plugin' && (
          <fieldset className="chtab-group" data-testid="chtab-plugins">
            <legend>{t('Plugin to show')}</legend>
            {plugins.length === 0 ? (
              <p className="faint">
                {t('No installed plugin can be shown as a channel tab. Install one in Settings > Plugins.')}
                <GoLink label={GO_PLUGINS()} onClick={() => (onClose(), openSettings('plugins'))} />
              </p>
            ) : (
              <ul className="chtab-picks">
                {plugins.map((p) => (
                  <li key={p.id}>
                    <label>
                      <input type="radio" name="chtab-plugin" data-testid="chtab-plugin" checked={plugin === p.id} onChange={() => setPlugin(p.id)} />
                      <span>{t(p.places.channelTab!.title)}</span>
                      <span className="faint">{p.name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <p className="faint">{t('People who do not have this plugin see a note asking them to install it.')}</p>
          </fieldset>
        )}

        <label className="dialog-field">
          {t('Tab name')}
          <input className="search" data-testid="chtab-name" maxLength={40} placeholder={auto || t('Tab name')} value={name} onChange={(e) => setName(e.target.value)} />
        </label>

        <fieldset className="chtab-group" data-testid="chtab-who">
          <legend>{t('Who sees this tab')}</legend>
          {tab ? (
            <p className="faint">{tab.shared ? t('Everyone in this channel sees this tab') : t('Only you see this tab (on this device)')}</p>
          ) : (
            <>
              <label className="chtab-radio">
                <input type="radio" name="chtab-who" data-testid="chtab-who-me" checked={!shared} onChange={() => setShared(false)} />
                <span>
                  {t('Only me')} <span className="faint">{t('Kept on this device. Your other devices do not get it.')}</span>
                </span>
              </label>
              <label className="chtab-radio">
                <input type="radio" name="chtab-who" data-testid="chtab-who-all" checked={shared} disabled={!canShare} onChange={() => setShared(true)} />
                <span>
                  {t('Everyone in this channel')} {!canShare && shareWhy && <span className="faint">{shareWhy}</span>}
                </span>
              </label>
            </>
          )}
        </fieldset>

        {full && <p className="error-text">{t('This channel already has 10 tabs of this kind. Remove one first.')}</p>}
        <div className="dialog-actions">
          <button type="button" className="primary" data-testid="chtab-save" disabled={!ready || busy || full} onClick={save}>
            {tab ? t('Save') : t('Add tab')}
          </button>
          <button type="button" onClick={onClose}>
            {t('Cancel')}
          </button>
          {tab && (
            <button type="button" className="danger chtab-remove" data-testid="chtab-remove" disabled={busy} onClick={remove}>
              {t('Remove tab')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function hostOf(url: string | undefined): string {
  if (!url) return ''
  try {
    return new URL(url.trim()).hostname
  } catch {
    return ''
  }
}
