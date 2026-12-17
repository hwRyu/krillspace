// 워크스페이스 설정 창의 "플러그인" 구역: 관리자가 정하는 믿는 제작자와 "이 제작자의 플러그인만".
// 관리자가 아니면 볼 수만 있다. 제작자 이름은 관리자가 적은 글이라 글자로만 보인다.
import { useCallback, useEffect, useState } from 'react'
import type { PluginPolicyView } from '../../shared/plugins'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { Help, IconButton } from './Icon'

type Draft = { key: string; name: string; ids?: string[]; fp?: string }[]

export function PluginPolicySection({ ws, onError, flash }: { ws: string; onError(e: unknown): void; flash(text: string): void }) {
  const [view, setView] = useState<PluginPolicyView | null>(null)
  const [draft, setDraft] = useState<{ pubs: Draft; only: boolean } | null>(null)
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  const [ids, setIds] = useState('')

  const load = useCallback(() => cmd('plugin.policy', { ws }).then(setView, onError), [ws, onError])
  useEffect(() => {
    void load()
    return bridge.onEvent((e) => {
      if (e.name === 'plugin.changed' || (e.name === 'ws.changed' && e.ws === ws)) void load()
    })
  }, [load, ws])
  if (!view) return null

  const cur = draft ?? { pubs: view.pubs, only: view.only }
  const edit = (next: { pubs: Draft; only: boolean }) => setDraft(next)
  const add = () => {
    const list = ids
      .split(/[\s,]+/)
      .map((x) => x.trim())
      .filter(Boolean)
    edit({ ...cur, pubs: [...cur.pubs, { key: key.trim(), name: name.trim(), ...(list.length ? { ids: list } : {}) }] })
    setKey('')
    setName('')
    setIds('')
  }
  const save = () =>
    cmd('plugin.setPolicy', { ws, pubs: cur.pubs.map((p) => ({ key: p.key, name: p.name, ...(p.ids ? { ids: p.ids } : {}) })), only: cur.only }).then(() => {
      setDraft(null)
      flash(t('Saved plugin settings for this workspace.'))
      return load()
    }, onError)

  return (
    <>
      <h3>
        {t('Plugins')}{' '}
        <Help
          testid="ws-plugins-help"
          text={`${t("Members' devices run plugins signed by these publishers without developer mode. With \"Only these publishers\" on, other plugins can't read or post in this workspace's chat and shared notes. Built-in plugins are always allowed.")}${view.canEdit ? '' : ` ${t('Only the admin device can change this.')}`}`}
        />
      </h3>
      {cur.pubs.length === 0 ? (
        <p className="faint" data-testid="ws-plugins-empty">
          {t('No publishers chosen.')}
        </p>
      ) : (
        <ul className="plain-list" data-testid="ws-plugins">
          {cur.pubs.map((p, i) => (
            <li key={p.key} data-testid="ws-plugins-item">
              <span>
                {p.name} {p.fp && <span className="mono faint">{p.fp}</span>}
                {p.ids && <span className="faint"> · {p.ids.join(', ')}</span>}
              </span>
              {view.canEdit && <IconButton icon="trash" label={t('Remove')} data-testid="ws-plugins-remove" onClick={() => edit({ ...cur, pubs: cur.pubs.filter((_, j) => j !== i) })} />}
            </li>
          ))}
        </ul>
      )}
      <label className="check">
        <input type="checkbox" data-testid="ws-plugins-only" checked={cur.only} disabled={!view.canEdit} onChange={(e) => edit({ ...cur, only: e.target.checked })} />
        {t("Only these publishers' plugins can use this workspace")}
      </label>
      {view.canEdit && (
        <div className="settings-line">
          <input className="mono" style={{ flex: 1, minWidth: 0 }} placeholder={t('Publisher public key')} value={key} onChange={(e) => setKey(e.target.value)} data-testid="ws-plugins-key" />
          <input placeholder={t('Name')} value={name} onChange={(e) => setName(e.target.value)} data-testid="ws-plugins-name" />
          <input placeholder={t('Plugin IDs (optional)')} value={ids} onChange={(e) => setIds(e.target.value)} data-testid="ws-plugins-ids" />
          <button disabled={!key.trim() || !name.trim()} onClick={add} data-testid="ws-plugins-add">
            {t('Add')}
          </button>
        </div>
      )}
      {draft && (
        <div className="settings-line">
          <button className="strong" onClick={() => void save()} data-testid="ws-plugins-save">
            {t('Save')}
          </button>
          <button onClick={() => setDraft(null)}>{t('Cancel')}</button>
        </div>
      )}
      {view.by !== undefined && view.at !== undefined && <p className="faint">{t('Last changed by {name}, {time}.', { name: view.by || '?', time: new Date(view.at).toLocaleString() })}</p>}
    </>
  )
}
