// 설정 창의 "MCP 서버" 구역: 외부 MCP 서버를 더하고, 상태를 보고, 고치고, 지운다.
// 저장한 환경 변수와 헤더의 값은 메인이 화면에 주지 않는다. 고칠 때 값을 비워 두면 예전 값을 그대로 쓴다.
import { Help } from './Icon'
import { McpGuide } from './McpGuide'
import { useCallback, useEffect, useState } from 'react'
import type { ConnectorDraft, ConnectorInfo, ConnectorInput } from '../../shared/api'
import { bridge, cmd } from './api'
import { t } from '../../shared/i18n'
import { BUILTIN_MCP } from '../../shared/aifiles'

const STATE: Record<ConnectorInfo['state'], string> = { off: t('Off'), connecting: t('Connecting…'), ready: t('Connected'), failed: t('Failed'), auth: t('Sign-in needed') }

interface Row {
  key: string
  value: string
  /** 저장해 둔 값이 있다(비우면 그대로 쓴다) */
  kept: boolean
}

interface Draft {
  id?: string
  name: string
  kind: 'stdio' | 'http'
  command: string
  /** 한 줄에 인자 하나(셸 문법으로 나누지 않는다) */
  args: string
  url: string
  env: Row[]
  headers: Row[]
  trustReadOnly: boolean
  /** OAuth 클라이언트 ID(비우면 동적 등록)와 비밀(비우면 저장한 것을 그대로) */
  clientId: string
  clientSecret: string
  secretKept: boolean
  /** AI가 채운 초안이다(양식 위에 알림). note는 AI가 적은 말 */
  ai?: { note?: string }
}

const EMPTY: Draft = { name: '', kind: 'stdio', command: '', args: '', url: '', env: [], headers: [], trustReadOnly: false, clientId: '', clientSecret: '', secretKept: false }

function draftOf(c: ConnectorInfo): Draft {
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    command: c.command ?? '',
    args: (c.args ?? []).join('\n'),
    url: c.url ?? '',
    env: c.envKeys.map((key) => ({ key, value: '', kept: true })),
    headers: c.headerKeys.map((key) => ({ key, value: '', kept: true })),
    trustReadOnly: c.trustReadOnly,
    clientId: c.oauthClientId ?? '',
    clientSecret: '',
    secretKept: c.oauthSecret === true,
  }
}

/** AI가 채운 초안을 양식으로. 환경 변수·헤더는 이름만 있고 값은 사용자가 넣는다 */
function draftOfAi(a: ConnectorDraft): Draft {
  const rows = (keys: string[] | undefined): Row[] => (keys ?? []).map((key) => ({ key, value: '', kept: false }))
  return { ...EMPTY, name: a.name, kind: a.kind, command: a.command ?? '', args: (a.args ?? []).join('\n'), url: a.url ?? '', env: rows(a.envKeys), headers: rows(a.headerKeys), ai: a.note ? { note: a.note } : {} }
}

function inputOf(d: Draft): ConnectorInput {
  const pairs = (rows: Row[]) => rows.filter((r) => r.key.trim()).map((r) => ({ key: r.key.trim(), ...(r.value || !r.kept ? { value: r.value } : {}) }))
  return d.kind === 'stdio'
    ? { name: d.name, kind: 'stdio', command: d.command, args: d.args.split('\n').filter((a) => a.trim() !== ''), env: pairs(d.env), trustReadOnly: d.trustReadOnly }
    : {
        name: d.name,
        kind: 'http',
        url: d.url.trim(),
        headers: pairs(d.headers),
        trustReadOnly: d.trustReadOnly,
        oauthClientId: d.clientId.trim(),
        ...(d.clientSecret || !d.secretKept ? { oauthClientSecret: d.clientSecret } : {}),
      }
}

export function ConnectorsPanel({ onError, flash, incoming, onTaken }: { onError(e: unknown): void; flash(text: string): void; incoming?: ConnectorDraft | null; onTaken?(): void }) {
  const [list, setList] = useState<ConnectorInfo[] | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => cmd('connector.list', {}).then(setList, onError), [onError])
  useEffect(() => {
    void load()
    return bridge.onEvent((e) => {
      if (e.name === 'connector.changed') void load()
    })
  }, [load])

  // AI가 채운 초안이 오면 추가 양식을 그 값으로 연다
  useEffect(() => {
    if (!incoming) return
    setDraft(draftOfAi(incoming))
    onTaken?.()
  }, [incoming, onTaken])

  const save = async () => {
    if (!draft) return
    setBusy(true)
    try {
      if (draft.id) await cmd('connector.update', { id: draft.id, ...inputOf(draft) })
      else await cmd('connector.add', inputOf(draft))
      flash(draft.id ? t('Updated the MCP server') : t('Added the MCP server'))
      setDraft(null)
      await load()
    } catch (e) {
      onError(e)
    } finally {
      setBusy(false)
    }
  }

  const act = (job: Promise<unknown>) => job.then(load, onError)

  const rowOf = (c: ConnectorInfo) => (
          <div key={c.id} className={`conn ${c.state}`} data-testid="conn-item">
            <div className="conn-head">
              <span className={`conn-dot ${c.state}`} aria-hidden />
              <strong className="conn-name">{c.name}</strong>
              <span className="faint">{c.kind === 'stdio' ? t('Command') : 'HTTP'}</span>
              <span className="conn-state" data-testid="conn-state">
                {STATE[c.state]}
                {c.state === 'ready' && ` · ${t('{count} tools', { count: c.tools.length })}`}
                {c.skipped > 0 && ` · ${t('{count} unusable tools', { count: c.skipped })}`}
              </span>
            </div>
            <div className="conn-where mono">{c.kind === 'stdio' ? [c.command, ...(c.args ?? [])].join(' ') : c.url}</div>
            {c.signingIn && (
              <p className="faint" data-testid="conn-signing-in">
                {t('Finish signing in in your browser. This waits up to 5 minutes.')}
              </p>
            )}
            {(c.state === 'failed' || (c.state === 'auth' && c.error?.code !== 'CONN-0019')) && c.error && (
              <p className="conn-error" data-testid="conn-error">
                {c.error.user} <span className="mono faint">{c.error.code}</span>
              </p>
            )}
            {c.state === 'failed' && c.stderr && (
              <details className="conn-stderr">
                <summary>{t('Server output')}</summary>
                <pre>{c.stderr}</pre>
              </details>
            )}
            {open === c.id && (
              <ul className="conn-tools" data-testid="conn-tools">
                {c.tools.map((tool) => (
                  <li key={tool.command}>
                    <span className="mono">{tool.name}</span>
                    <span className="faint">{tool.readOnly ? t('Runs without approval') : t('Needs approval')}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="conn-actions">
              {c.kind === 'http' && (c.state === 'auth' || c.signingIn) && (
                <button className="primary" data-testid="conn-login" onClick={() => act(cmd('connector.login', { id: c.id }).then(() => flash(t('Signed in to {name}', { name: c.name }))))}>
                  {c.signingIn ? t('Sign in again') : t('Sign in')}
                </button>
              )}
              {c.kind === 'http' && c.signedIn && !c.signingIn && (
                <button data-testid="conn-logout" onClick={() => window.confirm(t('Sign out of "{name}"? Its saved sign-in is deleted from this device.', { name: c.name })) && act(cmd('connector.logout', { id: c.id }))}>
                  {t('Sign out')}
                </button>
              )}
              {c.state === 'ready' && c.tools.length > 0 && <button onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? t('Hide tools') : t('Show tools')}</button>}
              {(c.enabled || !c.builtin) && <button data-testid="conn-reconnect" onClick={() => act(cmd('connector.reconnect', { id: c.id }))}>
                {c.enabled ? t('Reconnect') : t('Turn on')}
              </button>}
              {c.enabled && !c.builtin && <button onClick={() => act(cmd('connector.enable', { id: c.id, on: false }))}>{t('Turn off')}</button>}
              {!c.builtin && <button data-testid="conn-edit" onClick={() => setDraft(draftOf(c))}>
                {t('Edit…')}
              </button>}
              {!c.builtin && <button
                className="ghost danger"
                data-testid="conn-remove"
                onClick={() => window.confirm(t('Delete the MCP server "{name}"? Its saved environment variables and headers are deleted too.', { name: c.name })) && act(cmd('connector.remove', { id: c.id }))}
              >
                {t('Delete')}
              </button>}
            </div>
          </div>
  )

  if (draft) return <ConnectorForm draft={draft} busy={busy} onChange={setDraft} onSave={save} onCancel={() => setDraft(null)} />

  return (
    <>
      <h3>
        {t('External MCP servers')}{' '}
        <Help
          testid="connector-help"
          text={`${t('An MCP server you add here gives its tools (for example an issue tracker) to the AI agents in your terminal.')} ${t('A server started by a command runs that command on this computer, so add only servers you trust. Put one argument per line. The first run of npx can take a while because it downloads the server.')} ${t('Turning on read-only trust lets tools the server marks as read-only run without asking. If an HTTP server needs sign-in, the server shows Sign in: your browser opens and the token is locked on this device. If an agent does not see new tools, ask it to reload its tool list.')}`}
        />
      </h3>
      <p className="faint">
        {t("Tools from connected servers become app commands and are visible to AI agents run in the app's terminal. By default, every external tool needs approval before it runs.")}
      </p>
      <McpGuide where="settings" />
      <h4>
        {t('Built-in MCP servers')}{' '}
        <Help testid="conn-builtins-help" text={t("Servers that services run themselves. Turn one on and it is added to the app; then choose it for each project in the project's MCP servers, like plugins.")} />
      </h4>
      <div className="conn-builtins" data-testid="conn-builtins">
        {BUILTIN_MCP.map((b) => {
          const c = list?.find((x) => x.builtin === b.id)
          return (
            <div key={b.id} className="conn-builtin" data-testid={`conn-builtin-${b.id}`}>
              <div className="conn-builtin-head">
                <label>
                  <input type="checkbox" data-testid="conn-builtin-on" checked={!!c?.enabled} onChange={(e) => act(cmd('connector.builtin', { builtin: b.id, on: e.target.checked }))} />
                  {t(b.title)}
                </label>
              </div>
              <p className="faint conn-builtin-note">{t(b.note)}</p>
              {c?.enabled && rowOf(c)}
            </div>
          )
        })}
      </div>
      <h4>{t('Added servers')}</h4>
      {list !== null && list.filter((c) => !c.builtin).length === 0 && <p className="faint">{t('No MCP servers added.')}</p>}
      <div className="conn-list" data-testid="conn-list">
        {list?.filter((c) => !c.builtin).map((c) => rowOf(c))}
      </div>
      <div className="dialog-row">
        <button className="primary" data-testid="conn-add" onClick={() => setDraft({ ...EMPTY })}>
          {t('Add an MCP server')}
        </button>
      </div>
      <p className="faint">
        {t('The command type runs that command on this computer. Add only servers you trust. For HTTP servers that need sign-in, press Sign in after adding, or put a token in the headers.')}
      </p>
    </>
  )
}

function ConnectorForm({ draft: d, busy, onChange, onSave, onCancel }: { draft: Draft; busy: boolean; onChange(d: Draft): void; onSave(): void; onCancel(): void }) {
  const set = (patch: Partial<Draft>) => onChange({ ...d, ...patch })
  const rowsKey = d.kind === 'stdio' ? 'env' : 'headers'
  const rows = d[rowsKey]
  const setRows = (next: Row[]) => set({ [rowsKey]: next } as Partial<Draft>)
  const ready = d.name.trim() && (d.kind === 'stdio' ? d.command.trim() : d.url.trim())
  return (
    <form
      className="conn-form"
      data-testid="conn-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready && !busy) onSave()
      }}
    >
      <h3>{d.id ? t('Edit the MCP server') : t('Add an MCP server')}</h3>
      {d.ai && (
        <div className="conn-ai" data-testid="conn-ai-draft">
          <p>{t('The AI filled in this form. Check each value, enter secret values (tokens, keys) yourself, then save. Nothing is added until you save.')}</p>
          {d.ai.note && (
            <p className="faint" data-testid="conn-ai-note">
              {t('From the AI:')} {d.ai.note}
            </p>
          )}
        </div>
      )}
      <label className="conn-field">
        <span>{t('Name')}</span>
        <input data-testid="conn-name" value={d.name} maxLength={40} placeholder={t('e.g. Issue tracker')} onChange={(e) => set({ name: e.target.value })} autoFocus />
      </label>
      <div className="conn-field">
        <span>{t('Type')}</span>
        <div className="conn-kinds" role="radiogroup">
          <label className="check">
            <input type="radio" name="conn-kind" checked={d.kind === 'stdio'} onChange={() => set({ kind: 'stdio' })} />
            {t('Run a command (stdio)')}
          </label>
          <label className="check">
            <input type="radio" name="conn-kind" data-testid="conn-kind-http" checked={d.kind === 'http'} onChange={() => set({ kind: 'http' })} />
            {t('Address (HTTP)')}
          </label>
        </div>
      </div>
      {d.kind === 'stdio' ? (
        <>
          <label className="conn-field">
            <span>{t('Command')}</span>
            <input data-testid="conn-command" className="mono" value={d.command} placeholder={t('e.g. npx')} onChange={(e) => set({ command: e.target.value })} />
          </label>
          <label className="conn-field">
            <span>{t('Arguments (one per line)')}</span>
            <textarea data-testid="conn-args" className="mono" rows={3} value={d.args} placeholder={t('e.g.') + '\n-y\n@modelcontextprotocol/server-everything'} onChange={(e) => set({ args: e.target.value })} />
          </label>
          <p className="faint">{t('The command is looked up in the login shell PATH. Shell syntax (quotes, pipes, variables) is not interpreted.')}</p>
        </>
      ) : (
        <label className="conn-field">
          <span>{t('Address')}</span>
          <input data-testid="conn-url" className="mono" value={d.url} placeholder="https://example.com/mcp" onChange={(e) => set({ url: e.target.value })} />
        </label>
      )}
      <div className="conn-field">
        <span>{d.kind === 'stdio' ? t('Environment variables') : t('Headers')}</span>
        {rows.map((r, i) => (
          <div className="conn-pair" key={i}>
            <input
              className="mono"
              data-testid="conn-pair-key"
              value={r.key}
              placeholder={d.kind === 'stdio' ? 'API_KEY' : 'Authorization'}
              onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, key: e.target.value, kept: false } : x)))}
            />
            <input
              className="mono"
              type="password"
              data-testid="conn-pair-value"
              value={r.value}
              placeholder={r.kept ? t('Keep saved value') : d.kind === 'stdio' ? t('Value') : 'Bearer …'}
              onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
            />
            <button type="button" className="ghost" aria-label={t('Remove')} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              ✕
            </button>
          </div>
        ))}
        <div>
          <button type="button" data-testid="conn-pair-add" onClick={() => setRows([...rows, { key: '', value: '', kept: false }])}>
            {d.kind === 'stdio' ? t('Add environment variable') : t('Add header')}
          </button>
        </div>
        <p className="faint">{t("Values are locked with this device's key store and are not shown again.")}</p>
      </div>
      {d.kind === 'http' && (
        <details className="conn-field" open={!!d.clientId}>
          <summary>{t('OAuth sign-in (optional)')}</summary>
          <p className="faint">
            {t('Most servers register Krillspace by themselves, so leave these empty. Enter a client ID only if the server owner gave you one. Use http://127.0.0.1/callback (any port) as its redirect address.')}
          </p>
          <label className="conn-field">
            <span>{t('Client ID')}</span>
            <input data-testid="conn-client-id" className="mono" value={d.clientId} maxLength={400} onChange={(e) => set({ clientId: e.target.value })} />
          </label>
          <label className="conn-field">
            <span>{t('Client secret')}</span>
            <input
              data-testid="conn-client-secret"
              className="mono"
              type="password"
              value={d.clientSecret}
              maxLength={400}
              placeholder={d.secretKept ? t('Keep saved value') : t('Only if given')}
              onChange={(e) => set({ clientSecret: e.target.value })}
            />
          </label>
        </details>
      )}
      <label className="check">
        <input type="checkbox" data-testid="conn-trust" checked={d.trustReadOnly} onChange={(e) => set({ trustReadOnly: e.target.checked })} />
        {t('Run tools the server marks as "read-only" without approval')}
      </label>
      <div className="dialog-actions">
        <button type="submit" className="primary" data-testid="conn-save" disabled={!ready || busy}>
          {busy ? t('Saving…') : d.id ? t('Save') : t('Add')}
        </button>
        <button type="button" onClick={onCancel}>
          {t('Cancel')}
        </button>
      </div>
    </form>
  )
}
