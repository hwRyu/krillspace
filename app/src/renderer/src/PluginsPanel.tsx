// 설정 창의 "플러그인" 구역: 개발자 모드, 폴더에서 설치(권한과 서명을 먼저 보여 줌), 켜고 끄기, 워크스페이스 열기, 지우기, 믿는 제작자.
// 플러그인의 이름과 설명은 제작자가 쓴 글이라 글자로만 보여 준다.
import { useCallback, useEffect, useState } from 'react'
import type { AppSettingsView, WorkspaceInfo } from '../../shared/api'
import { BROWSER_CONTROL_PERMISSION, BROWSER_PERMISSION, browserAndSends, browserOrigins, DATA_PERMISSION, NET_PERMISSION, PERMISSIONS, PLUGIN_PLACES, TOOLS_PERMISSION, pluginAiText, toolsAndSends, type PluginInfo, type PluginPlace, type PluginPreview, type PluginPublisher, type PluginRequire, type TrustedPublishers } from '../../shared/plugins'
import { bridge, cmd, CommandError } from './api'
import { t } from '../../shared/i18n'
import { Help, Icon, IconButton } from './Icon'

const STATE: Record<string, string> = {
  off: t('Off'),
  starting: t('Starting'),
  ready: t('Running'),
  failed: t('Stopped'),
}

export function permissionText(p: string): string {
  if (p in PERMISSIONS) return PERMISSIONS[p as keyof typeof PERMISSIONS]
  if (NET_PERMISSION.test(p) && p.startsWith('net:https://*.')) return t('Send requests to every address under {domain}, such as your own company address there (it can send what it received to those addresses)', { domain: p.slice('net:https://*.'.length) })
  if (NET_PERMISSION.test(p)) return t('Send requests to {origin} (it can send what it received to that address)', { origin: p.slice(4) })
  if (BROWSER_PERMISSION.test(p) && p.startsWith('browser:https://*.')) return t('Read the text of web pages under {domain} with the app’s browser, where you stay signed in (read only, never your password or cookies)', { domain: p.slice('browser:https://*.'.length) })
  if (BROWSER_PERMISSION.test(p)) return t('Read the text of web pages on {origin} with the app’s browser, where you stay signed in (read only, never your password or cookies)', { origin: p.slice('browser:'.length) })
  if (BROWSER_CONTROL_PERMISSION.test(p)) return t('Open pages on {origin} in the app’s browser, read them, click and type there as you (except passwords, card numbers and files), and save pictures of them in the work folder', { origin: p.slice('browser-control:'.length) })
  if (DATA_PERMISSION.test(p)) return t('Read the data the plugin “{plugin}” shares with other plugins', { plugin: p.slice(5) })
  if (TOOLS_PERMISSION.test(p)) return t('Use the tools of the plugin “{plugin}” the same way the AI does (writes ask you every time)', { plugin: p.slice(6) })
  return p
}

/** 플러그인 명령의 제목. 메인이 "[플러그인 이름] 제목"으로 붙여 주면 괄호 뒤만 번역한다 */
function commandTitle(title: string): string {
  const m = /^\[(.+?)\] (.*)$/s.exec(title)
  return m ? `[${m[1]}] ${t(m[2])}` : t(title)
}

/** 설명서가 틀렸을 때(PLUGIN-0002) 고칠 곳을 사람이 읽을 글로. 항목 이름은 플러그인 제작자가 쓴 것이라 글자로만 그린다 */
function manifestIssues(context: Record<string, unknown>): string[] {
  const reason = context['reason']
  if (reason === 'json') return [t('plugin.json is not valid JSON.')]
  if (reason === 'size') return [t('plugin.json is too large (256KB at most).')]
  const KIND: Record<string, string> = {
    missing: t('the file is not in the folder'),
    empty: t('needs at least one of settings, app, channelTab, projectTab, workPanel, projectSettings, threadWidget, composer or main'),
    commandsNeedMain: t('commands need main'),
    duplicateCommand: t('two commands have the same name'),
    calendarCommand: t('calendar.events must name a readOnly command'),
    calendarCreate: t('calendar.create must name a command that is not readOnly'),
    tasksCommand: t('tasks.list must name a readOnly command'),
    tasksWrite: t('tasks.create and tasks.update must name commands that are not readOnly'),
    filesCommand: t('files.search must name a readOnly command'),
    oauthSecretNeedsId: t('clientSecret needs clientId'),
    oauthNeedsSecret: t('needsSecret is true, so a bundled clientId also needs clientSecret'),
    oauthCount: t('too many oauth entries (8 at most)'),
    permission: t('unknown permission'),
    invalid_type: t('missing or the wrong type'),
    too_big: t('too long or too large (a newer spec than this app knows, if this is spec)'),
    too_small: t('too short or empty'),
    invalid_format: t('wrong format'),
    invalid_string: t('wrong format'),
  }
  const list = Array.isArray(context['issues']) ? (context['issues'] as { path?: unknown; kind?: unknown }[]) : []
  return list.slice(0, 5).map((i) => {
    const path = typeof i.path === 'string' && i.path ? i.path.slice(0, 80) : 'plugin.json'
    const kind = typeof i.kind === 'string' ? i.kind : ''
    return `${path}: ${KIND[kind] ?? t('wrong value')}`
  })
}

/** 플러그인의 화면이 나타나는 자리의 이름 */
const PLACE: Record<PluginPlace, string> = { settings: t('Settings page'), app: t('App tab'), channelTab: t('Channel tab'), projectTab: t('Project tab (Work)'), workPanel: t('Side panel (Work)'), projectSettings: t('Per-project settings (Work)'), threadWidget: t('Widget above a conversation (Work)'), composer: t('Input box extension'), mobile: t('Phone screen') }
const placeNames = (places: PluginPlace[]): string[] => PLUGIN_PLACES.filter((p) => places.includes(p)).map((p) => PLACE[p])

function size(n: number): string {
  return n < 1024 * 1024 ? `${Math.ceil(n / 1024)}KB` : `${(n / 1024 / 1024).toFixed(1)}MB`
}

export function PluginsPanel({ s, apply, onError, flash, onGuide }: { s: AppSettingsView; apply(p: Promise<AppSettingsView>): unknown; onError(e: unknown): void; flash(text: string): void; onGuide?(): void }) {
  const [list, setList] = useState<PluginInfo[] | null>(null)
  const [preview, setPreview] = useState<PluginPreview | null>(null)
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([])
  const [busy, setBusy] = useState(false)
  const [trusted, setTrusted] = useState<TrustedPublishers | null>(null)

  const loadTrusted = useCallback(() => cmd('plugin.trusted', {}).then(setTrusted, onError), [onError])
  const load = useCallback(() => {
    void loadTrusted()
    return cmd('plugin.list', {}).then(setList, onError)
  }, [onError, loadTrusted])
  const wsName = (id: string) => workspaces.find((w) => w.id === id)?.name ?? id.slice(0, 8)
  const trustText = (by: string[]) => by.map((b) => (b === 'device' ? t('this device') : wsName(b))).join(', ')
  useEffect(() => {
    void load()
    cmd('ws.list', {}).then(
      (l) => setWorkspaces(l.filter((w) => w.phase === 'active' || w.phase === 'readonly')),
      () => setWorkspaces([]),
    )
    return bridge.onEvent((e) => {
      if (e.name === 'plugin.changed') void load()
    })
  }, [load])

  const replace = (next: PluginInfo) => setList((l) => l?.map((x) => (x.id === next.id ? next : x)) ?? l)
  // 고른 폴더의 설명서(plugin.json)가 틀렸을 때 고칠 곳. 플러그인을 만드는 사람이 보고 고친다
  const [issues, setIssues] = useState<string[] | null>(null)
  /** 펼친 카드: 접힌 카드는 이름 줄과 설명 두 줄, 알릴 것(문제·오류·필요한 것 없음)과 고르는 것(워크스페이스·사이트 로그인)만 보인다 */
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const toggle = (id: string) => setOpened((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])))
  const pick = async () => {
    setBusy(true)
    setIssues(null)
    try {
      setPreview(await cmd('plugin.inspect', {}))
    } catch (e) {
      if (e instanceof CommandError && e.error.code === 'PLUGIN-0002') setIssues(manifestIssues(e.error.context))
      onError(e)
    } finally {
      setBusy(false)
    }
  }
  const install = async (trust = false) => {
    if (!preview) return
    setBusy(true)
    try {
      const info = await cmd('plugin.install', { token: preview.token, ...(trust ? { trust } : {}) })
      setPreview(null)
      flash(t('Installed plugin: {name}', { name: info.name }))
      await load()
    } catch (e) {
      onError(e)
    } finally {
      setBusy(false)
    }
  }

  /** 끌 때: 이 플러그인을 필요로 하는 켜진 플러그인이 있으면 먼저 묻는다 */
  const setEnabled = async (p: PluginInfo, on: boolean) => {
    try {
      if (!on) {
        const deps = await cmd('plugin.dependents', { id: p.id })
        if (deps.length && !confirm(t('{names} need the plugin "{name}" and will wait until it is back on. Turn it off anyway?', { name: p.name, names: deps.map((d) => d.name).join(', ') }))) return
      }
      replace(await cmd('plugin.enable', { id: p.id, on }))
      // 이 플러그인을 기다리던(필요로 하던) 것들의 상태도 바뀐다
      await load()
    } catch (e) {
      onError(e)
    }
  }

  const item = (p: PluginInfo) => {
    const builtin = p.signature === 'builtin'
    const shown = opened.has(p.id)
    const needsOk = !p.requires?.some((r) => r.state !== 'ok')
    return (
      <li key={p.id} className={`plugin-item${shown ? ' open' : ''}`} data-testid="plugin-item">
        <div className="plugin-row">
          <label>
            <input type="checkbox" data-testid="plugin-enable" checked={p.enabled} onChange={(e) => void setEnabled(p, e.target.checked)} />
            <strong>{p.name}</strong>
          </label>
          {builtin && <span className="plugin-badge">{t('Built-in')}</span>}
          {!builtin && <SignatureBadge sig={p.signature} pub={p.publisher} trustText={trustText} />}
          <span className="faint mono">
            {p.id} {p.version}
          </span>
          <span className="faint" data-testid="plugin-places">{[...placeNames(Object.keys(p.places) as PluginPlace[]), (p.calendar || p.tasks || p.files) && t('Data link'), p.code && t('Code')].filter(Boolean).join(' · ')}</span>
          {p.code && (
            <span className={`plugin-state ${p.code.state}`} data-testid="plugin-state">
              {STATE[p.code.state]}
            </span>
          )}
          <span className="grow" />
          <IconButton icon={shown ? 'chevronUp' : 'chevronDown'} label={shown ? t('Show less') : t('Show details')} data-testid="plugin-more" aria-expanded={shown} onClick={() => toggle(p.id)} />
          {p.code && p.enabled && (
            <button className="link" data-testid="plugin-restart" onClick={() => cmd('plugin.restart', { id: p.id }).then(replace, onError)}>
              {t('Restart')}
            </button>
          )}
          {!builtin && (
            <button
              className="link danger"
              data-testid="plugin-remove"
              onClick={() => {
                void cmd('plugin.dependents', { id: p.id }).then((deps) => {
                  const ask = deps.length ? t('{names} need the plugin "{name}" and will wait until it is back. Delete it anyway?', { name: p.name, names: deps.map((d) => d.name).join(', ') }) : t('Delete the plugin "{name}"?', { name: p.name })
                  if (confirm(ask)) cmd('plugin.remove', { id: p.id }).then(load, onError)
                }, onError)
              }}
            >
              {t('Delete')}
            </button>
          )}
        </div>
        {p.description &&
          (shown ? (
            <p className="plugin-desc" data-testid="plugin-desc">
              {t(p.description)}
            </p>
          ) : (
            // 접힌 카드: 두 줄까지만. 누르면 펼친다
            <p className="plugin-desc short" data-testid="plugin-desc" onClick={() => toggle(p.id)}>
              {t(p.description)}
            </p>
          ))}
        {p.requires?.length && (shown || !needsOk) ? (
          <p className={p.requires.some((r) => r.state !== 'ok') ? 'warn' : 'faint'} data-testid="plugin-requires">
            {t('Needs: {list}', { list: p.requires.map((r) => (r.state === 'ok' ? (r.name ?? r.id) : requireLine(r))).join(' · ') })}
          </p>
        ) : null}
        {p.problem && (
          <p className="warn" data-testid="plugin-problem">
            {p.problem.user} <code>{p.problem.code}</code>
          </p>
        )}
        {p.code?.error && p.code.error.code !== p.problem?.code && (
          <p className="warn" data-testid="plugin-error">
            {p.code.error.user} <code>{p.code.error.code}</code>
            {p.code.error.detail && (
              <code className="plugin-error-detail" data-testid="plugin-error-detail">
                {p.code.error.detail}
              </code>
            )}
          </p>
        )}
        {shown && (
          <>
            <ul className="plugin-perms" data-testid="plugin-perms">
              {p.permissions.length === 0 && <li className="faint">{t('No permissions')}</li>}
              {p.permissions.map((perm) => (
                <li key={perm}>{permissionText(perm)}</li>
              ))}
            </ul>
            {p.ai && <p className="faint" data-testid="plugin-ai">{pluginAiText(p.ai)}</p>}
            {p.commands.length > 0 && <p className="faint">{t('Commands: {list}', { list: p.commands.map((c) => (c.readOnly ? commandTitle(c.title) : t('{title} (approval when AI calls it)', { title: commandTitle(c.title) }))).join(', ') })}</p>}
          </>
        )}
        {p.permissions.some((x) => x.startsWith('chat.')) && (
          <div className="plugin-ws">
            <span className="faint">{t('Allowed workspaces')}</span>
            {workspaces.length === 0 && <span className="faint">{t('None')}</span>}
            {workspaces.map((w) => (
              <label key={w.id}>
                <input
                  type="checkbox"
                  data-testid="plugin-ws"
                  checked={p.workspaces.includes(w.id)}
                  onChange={(e) =>
                    cmd('plugin.setWorkspace', {
                      id: p.id,
                      ws: w.id,
                      on: e.target.checked,
                    }).then(replace, onError)
                  }
                />
                {w.name}
              </label>
            ))}
            {p.blockedWorkspaces.map((ws) => (
              <label key={ws} className="faint" data-testid="plugin-ws-blocked" data-tip={t("This workspace's admin allows only plugins from chosen publishers. This plugin can't reach it.")}>
                <input type="checkbox" checked={false} disabled />
                {wsName(ws)} · {t('Blocked by admin')}
              </label>
            ))}
          </div>
        )}
        {browserOrigins(p.permissions).length > 0 && (
          <div className="plugin-ws plugin-web" data-testid="plugin-web">
            <span className="faint">
              {t('Site sign-in')}
              <Help text={t('The plugin reads these sites with the app browser, where you stay signed in. Open the site in the app browser, sign in, then close it. To forget the sign-in on this device, sign out.')} />
            </span>
            {browserOrigins(p.permissions).map((origin) => {
                const site = origin.replace('https://', '')
                return (
                  <span key={origin} className="plugin-web-site" data-testid="plugin-web-site">
                    <span>{site}</span>
                    <IconButton icon="globe" label={t('Open in the app browser')} data-testid="plugin-web-signin" onClick={() => void cmd('plugin.webSignIn', { id: p.id, origin }).catch(onError)} />
                    <IconButton
                      icon="leave"
                      label={t('Sign out')}
                      data-testid="plugin-web-signout"
                      onClick={() => {
                        if (window.confirm(t('Sign out of {site} on this device? Plugins that read it will need you to sign in again.', { site }))) void cmd('plugin.webSignOut', { id: p.id, origin }).catch(onError)
                      }}
                    />
                  </span>
                )
              })}
          </div>
        )}
      </li>
    )
  }
  const builtins = list?.filter((p) => p.signature === 'builtin') ?? []
  const mine = list?.filter((p) => p.signature !== 'builtin') ?? []

  return (
    <>
      {builtins.length > 0 && (
        <>
          <h3>{t('Built-in plugins')}</h3>
          <p className="faint">{t('These plugins ship with the app. They start turned off. Open a card (⌄) to review its permissions, then turn it on: its settings page appears under "Plugins" on the left, and a plugin with its own tab adds that tab to the left rail.')}</p>
          <ul className="plugin-list" data-testid="plugin-builtins">
            {builtins.map(item)}
          </ul>
        </>
      )}

      <h3>
        {t('Developer mode')}{' '}
        <Help
          testid="plugin-dev-help"
          text={t(
            'Plugins signed by a publisher you trust run without developer mode. Developer mode also installs and runs unsigned plugins and plugins from publishers you do not trust. Install only plugins you made or trust. Turning this off stops those plugins.',
          )}
        />
      </h3>
      <label className="settings-line">
        <input type="checkbox" data-testid="plugin-dev" checked={s.plugins.dev} onChange={(e) => apply(cmd('settings.set', { pluginDev: e.target.checked }))} />
        <span>{t('Install and run unsigned plugins')}</span>
      </label>

      <TrustedList trusted={trusted} wsName={wsName} onChanged={load} onError={onError} />

      <h3>{t('Installed plugins')}</h3>
      {list === null ? (
        <p className="faint">{t('Loading…')}</p>
      ) : mine.length === 0 ? (
        <p className="faint">{t('No plugins installed.')}</p>
      ) : (
        <ul className="plugin-list" data-testid="plugin-list">
          {mine.map(item)}
        </ul>
      )}

      <h3>
        {t('Install')}{' '}
        <Help
          testid="plugin-make-help"
          text={`${t('A plugin is a folder with plugin.json at the top. It says where it appears: a settings page under Plugins, its own tab on the left, a tab on top of a channel, or data for the calendar, tasks and search. The development guide has the format, the permission list and a full example; you can show it to an AI and ask for a plugin.')} ${t('Chat permissions work only in workspaces you open to the plugin. If a plugin has write or net: permissions, AI calls to its commands also ask for approval.')}`}
        />
      </h3>
      {preview ? (
        <div className="plugin-preview" data-testid="plugin-preview">
          <p>
            <strong>{preview.name}</strong>{' '}
            <span className="mono faint">
              {preview.id} {preview.version}
            </span>
            {preview.author && <span className="faint"> · {preview.author}</span>}
          </p>
          {preview.description && <p className="plugin-desc">{t(preview.description)}</p>}
          <p className="faint">
            {[...placeNames(preview.places), preview.code && t('Code')].filter(Boolean).join(' · ')} · {t('{count} files', { count: preview.files })} · {size(preview.bytes)}
            {preview.commands > 0 && ` · ${t('{count} commands', { count: preview.commands })}`}
          </p>
          {preview.replaces !== undefined && <p className="warn">{t('Replaces the installed version {version}. Allowed workspaces stay as they are.', { version: preview.replaces })}</p>}
          <p>{t('What this plugin wants to do:')}</p>
          <ul className="plugin-perms" data-testid="plugin-preview-perms">
            {preview.permissions.length === 0 && <li className="faint">{t('Does not access app data')}</li>}
            {preview.permissions.map((perm) => (
              <li key={perm} className={perm.endsWith('.write') || perm.startsWith('net:') ? 'warn' : ''}>
                {permissionText(perm)}
              </li>
            ))}
          </ul>
          {preview.ai && (
            <p className={preview.ai.mcp.length || preview.ai.hooks?.length ? 'warn' : 'faint'} data-testid="plugin-preview-ai">
              {pluginAiText(preview.ai)}
              {preview.ai.mcp.length > 0 && ` ${t('Its MCP servers run programs on this computer whenever such a project runs.')}`}
              {(preview.ai.hooks?.length ?? 0) > 0 && ` ${t('Its hooks run commands on this computer while the AI of such a project works.')}`}
            </p>
          )}
          {preview.requires?.length ? (
            <div data-testid="plugin-preview-requires">
              <p className="faint">{t('Plugins it needs. It waits until all of them are installed and on:')}</p>
              <ul className="plugin-perms">
                {preview.requires.map((r) => (
                  <li key={r.id} className={r.state === 'ok' ? '' : 'warn'}>
                    {r.state === 'ok' ? `${r.name ?? r.id} ${r.have ?? ''}` : requireLine(r)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {preview.vars?.length ? (
            <p className="faint" data-testid="plugin-preview-vars">
              {t('Asks for values per project: {list}. Enter them under the project in the Work tab.', { list: preview.vars.map((v) => v.title).join(', ') })}
            </p>
          ) : null}
          {browserAndSends(preview.permissions) && (
            <p className="warn" data-testid="plugin-preview-browser-net">
              {t('This plugin can read pages of a site you are signed in to and send requests outside. Install it only if you trust where it sends data.')}
            </p>
          )}
          {toolsAndSends(preview.permissions) && (
            <p className="warn" data-testid="plugin-preview-tools-net">
              {t('This plugin can read through another plugin’s tools (for example a database) and send requests outside. Install it only if you trust where it sends data.')}
            </p>
          )}
          {preview.signature === 'unsigned' ? (
            <p className="warn" data-testid="plugin-preview-sig">
              {t('This plugin is unsigned. The app cannot verify who made it.')}
            </p>
          ) : (
            <p className={preview.signature === 'trusted' ? '' : 'warn'} data-testid="plugin-preview-sig">
              {preview.signature === 'trusted'
                ? t('Signed by a trusted publisher ({by}).', { by: trustText(preview.publisher!.trustedBy) })
                : t("Signed by a publisher you don't trust yet. Check that this fingerprint matches the one the publisher gave you.")}{' '}
              <span className="mono">{preview.publisher!.fp}</span>
            </p>
          )}
          {preview.signerChanged && <p className="warn">{t('The installed version was signed differently. Make sure this update comes from the same publisher.')}</p>}
          <div className="settings-line">
            {!preview.needsDev ? (
              <button className="strong" data-testid="plugin-install" disabled={busy} onClick={() => void install()}>
                {t('Allow and install')}
              </button>
            ) : preview.canTrust ? (
              <button className="strong" data-testid="plugin-install-trust" disabled={busy} onClick={() => void install(true)}>
                {t('Trust publisher and install')}
              </button>
            ) : (
              <span className="faint">{t('Turn on developer mode to install unsigned plugins.')}</span>
            )}
            <button disabled={busy} onClick={() => setPreview(null)}>
              {t("Don't install")}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="settings-line">
            <button data-testid="plugin-pick" disabled={busy} onClick={() => void pick()}>
              {t('Install from folder…')}
            </button>
            {/* 만드는 법(형식·권한·예제). 아이콘만으로는 무엇인지 알기 어려워 글자로 */}
            {onGuide && (
              <button className="with-icon" data-testid="plugin-guide" title={t('Open the plugin development guide')} onClick={onGuide}>
                <Icon name="notes" />
                {t('Development guide')}
              </button>
            )}
          </div>
          {issues && (
            <div className="plugin-issues" role="status" data-testid="plugin-issues">
              <strong>{t('What to fix in plugin.json')}</strong>
              <ul>
                {issues.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </>
  )
}

function SignatureBadge({ sig, pub, trustText }: { sig: PluginInfo['signature']; pub?: PluginPublisher; trustText(by: string[]): string }) {
  const label: Record<PluginInfo['signature'], string> = {
    builtin: t('Built-in'),
    trusted: t('Signed'),
    signed: t('Untrusted publisher'),
    unsigned: t('Unsigned'),
    invalid: t('Bad signature'),
    changed: t('Files changed'),
  }
  const tip = pub ? `${t('Publisher fingerprint: {fp}', { fp: pub.fp })}${pub.trustedBy.length ? ` · ${t('Trusted by: {by}', { by: trustText(pub.trustedBy) })}` : ''}` : undefined
  return (
    <span className={`plugin-badge sig-${sig}`} data-testid="plugin-signature" data-sig={sig} data-tip={tip}>
      {label[sig]}
    </span>
  )
}

/** 믿는 제작자: 이 기기에서 믿기로 한 것(지울 수 있음)과 워크스페이스 관리자가 정한 것(볼 수만 있음) */
function TrustedList({ trusted, wsName, onChanged, onError }: { trusted: TrustedPublishers | null; wsName(id: string): string; onChanged(): unknown; onError(e: unknown): void }) {
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  if (!trusted) return null
  const add = () =>
    cmd('plugin.trust', { key: key.trim(), name: name.trim() }).then(() => {
      setKey('')
      setName('')
      return onChanged()
    }, onError)
  return (
    <>
      <h3>
        {t('Trusted publishers')}{' '}
        <Help
          testid="plugin-trust-help"
          text={`${t("Plugins signed with these keys install and run without developer mode. Compare the fingerprint with the one the publisher gave you before trusting a key. Keys your workspace admins chose apply while you're a member.")}${trusted.available ? '' : ` ${t('This computer has no system key store, so this device cannot remember publishers.')}`}`}
        />
      </h3>
      {trusted.device.length === 0 && trusted.workspaces.length === 0 ? (
        <p className="faint" data-testid="plugin-trusted-empty">
          {t('None.')}
        </p>
      ) : (
        <ul className="plain-list" data-testid="plugin-trusted">
          {trusted.device.map((k) => (
            <li key={`d-${k.key}`} data-testid="plugin-trusted-item">
              <span>
                {k.name} <span className="mono faint">{k.fp}</span> <span className="faint">· {t('this device')}</span>
              </span>
              <IconButton icon="trash" label={t('Stop trusting')} data-testid="plugin-untrust" onClick={() => void cmd('plugin.untrust', { key: k.key }).then(onChanged, onError)} />
            </li>
          ))}
          {trusted.workspaces.map((k) => (
            <li key={`w-${k.ws}-${k.key}`} data-testid="plugin-trusted-ws">
              <span>
                {k.name} <span className="mono faint">{k.fp}</span> <span className="faint">· {t('Workspace: {name}', { name: wsName(k.ws) })}</span>
                {k.ids && <span className="faint"> · {k.ids.join(', ')}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {trusted.available && (
        <div className="settings-line">
          <input className="mono" style={{ flex: 1, minWidth: 0 }} placeholder={t('Publisher public key')} value={key} onChange={(e) => setKey(e.target.value)} data-testid="plugin-trust-key" />
          <input placeholder={t('Name')} value={name} onChange={(e) => setName(e.target.value)} data-testid="plugin-trust-name" />
          <button disabled={!key.trim() || !name.trim()} onClick={() => void add()} data-testid="plugin-trust-add">
            {t('Trust')}
          </button>
        </div>
      )}
    </>
  )
}

/** 갖춰지지 않은 필요한 플러그인 한 줄 */
function requireLine(r: PluginRequire): string {
  const name = r.name ?? r.id
  if (r.state === 'missing') return t('{name} is not installed', { name })
  if (r.state === 'old') return t('{name} {have} is too old (needs {min} or later)', { name, have: r.have ?? '', min: r.min })
  return t('{name} is turned off', { name })
}
