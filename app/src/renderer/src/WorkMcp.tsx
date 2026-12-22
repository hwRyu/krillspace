// 작업 탭의 MCP 서버(플러그인처럼 고른다).
// - 업무 > MCP 서버: 이 업무가 쓰는 서버. 톱니로 고르기 창을 연다. 기본 제공 서버(BUILTIN_MCP)는 여기서 체크하면 앱에 켜지고 이 업무가 쓴다.
//   앱에 더한 서버는 업무마다 고른다(ai.saveProject connectors, 고르지 않았으면 기본 업무를 따르고, 기본 업무도 안 골랐으면 모두).
//   직접 추가(명령으로 띄우는 로컬 서버, 주소로 붙는 원격 서버)는 설정 > MCP 서버에서 한다. 이 업무만의 서버는 업무 칸 ✏️에서.
// - 대화 위 MCP 단추: 업무가 쓰는 서버 가운데 이 대화에서 뺄 것(agent.setThreadPlugins mcpOff).
// - 플러그인이 붙이는 서버(설명서의 ai.mcp)도 함께 보인다. 어느 플러그인이 붙였는지 적고, 빼려면 그 플러그인을 뺀다.
//   꼭 넣어야 하는 값이 비어 이번에 붙지 않는 서버는 "값 필요"로 보이고, 누르면 그 플러그인의 업무별 창이 뜬다.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { AiConfigView, ConnectorInfo, ThreadPlugins } from '../../shared/api'
import { BUILTIN_MCP } from '../../shared/aifiles'
import { t } from '../../shared/i18n'
import type { PluginInfo } from '../../shared/plugins'
import { bridge, cmd } from './api'
import { GoLink, openProjectPanel, openSettings } from './goto'
import { Help, Icon, IconButton } from './Icon'
import { GroupLabel } from './ProjectPanel'
import { WdSection, WorkDialog, useMissingVars } from './WorkDialog'

/** 설정 창을 MCP 서버 칸으로 연다(App이 받는다) */
export const openMcpSettings = () => openSettings('connectors')
export const openPluginSettings = () => openSettings('plugins')

/** 앱에 더한 서버 목록(바뀌면 다시 읽는다) */
function useConnectors(): [ConnectorInfo[], () => void] {
  const [list, setList] = useState<ConnectorInfo[]>([])
  const load = useCallback(() => void cmd('connector.list', {}).then(setList, () => setList([])), [])
  useEffect(() => {
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'connector.changed') load()
    })
  }, [load])
  return [list, load]
}

/** 이 업무만의 서버 이름(노트 폴더의 mcp.json) */
function useOwnServers(project: string): [string[], () => void] {
  const [names, setNames] = useState<string[]>([])
  const load = useCallback(() => void cmd('ai.projectFiles', { project }).then((d) => setNames((d.own?.mcp ?? []).map((x) => x.name)), () => setNames([])), [project])
  useEffect(load, [load])
  return [names, load]
}

/** 업무가 고른 앱 서버(없으면 기본 업무를 따르고, 기본 업무도 없으면 모두) */
function chosenOf(config: AiConfigView, project: string): string[] | undefined {
  const cur = config.projects.find((p) => p.id === project)
  const def = config.projects.find((p) => p.id === 'default')
  return cur?.connectors ?? (project === 'default' ? undefined : def?.connectors)
}

export interface McpUsed {
  /** 앱 서버면 그 ID, 업무 서버면 이름, 플러그인 서버면 plugin:<ID>:<이름> */
  key: string
  name: string
  app?: ConnectorInfo
  /** 플러그인이 붙인 서버면 그 플러그인 */
  plugin?: { id: string; name: string }
  kind?: 'local' | 'remote'
  /** 꼭 넣어야 하는 값이 비어 이번에 붙지 않는다 */
  needsValue?: boolean
}

/** 플러그인들이 붙이는 서버. missing: 플러그인 ID → 이 업무에서 비어 있는 꼭 넣을 값의 이름 */
export function pluginServers(plugins: PluginInfo[], missing: Record<string, string[]> = {}): McpUsed[] {
  return plugins.flatMap((p) =>
    (p.ai?.servers ?? (p.ai?.mcp ?? []).map((name) => ({ name, kind: 'local' as const, vars: [] as string[] }))).map((s) => {
      const empty = (missing[p.id] ?? []).length > 0 && s.vars.some((v) => (missing[p.id] ?? []).includes(v))
      return { key: `plugin:${p.id}:${s.name}`, name: s.name, plugin: { id: p.id, name: p.name }, kind: s.kind, ...(empty ? { needsValue: true } : {}) }
    }),
  )
}

/** 이 업무가 쓰는 서버: 켜 둔 앱 서버 가운데 고른 것, 그리고 이 업무만의 서버 */
export function useProjectMcp(config: AiConfigView | null, project: string | undefined): McpUsed[] {
  const [list] = useConnectors()
  const [own] = useOwnServers(project ?? 'default')
  if (!config || !project) return []
  const chosen = chosenOf(config, project)
  return [...list.filter((c) => c.enabled && (!chosen || chosen.includes(c.id))).map((c) => ({ key: c.id, name: c.name, app: c })), ...own.map((n) => ({ key: n, name: n }))]
}

const dotOf = (c?: ConnectorInfo) => (c ? (c.state === 'ready' ? 'ok' : c.state === 'failed' || c.state === 'auth' ? 'bad' : 'wait') : 'ok')

/** 플러그인 업무별 창을 열어 달라(ProjectPluginList가 받는다) */
export const openProjectPlugin = (id: string) => window.dispatchEvent(new CustomEvent('krillspace:open-project-plugin', { detail: id }))

/** 작업 탭 왼쪽 목록의 지금 업무 아래: 이 업무가 쓰는 MCP 서버. 톱니는 고르기 창 */
export function ProjectMcpList({ config, project, plugins = [], onError, folded = false, onFold }: { config: AiConfigView; project: string; plugins?: PluginInfo[]; onError(e: unknown): void; folded?: boolean; onFold?(): void }) {
  const [picking, setPicking] = useState(false)
  const missing = useMissingVars(plugins, project)
  const byPlugin = pluginServers(plugins, missing)
  const used = [...useProjectMcp(config, project), ...byPlugin]
  const isDef = project === 'default'
  // 가져온 설정에서 이 컴퓨터에 없던 서버: 흐린 줄로 알리고, 같은 서버를 더하면 앱이 맞춰 넣는다
  const lost = config.projects.find((p) => p.id === project)?.mcpMissing ?? []
  const forget = (i: number) => void cmd('ai.saveProject', { id: project, mcpMissing: lost.filter((_, j) => j !== i) }).catch(onError)
  return (
    <div className="project-group" data-testid="work-mcp">
      <GroupLabel
        label={t('MCP servers')}
        icon="plug"
        count={used.length + lost.length}
        testid="work-mcp"
        folded={folded}
        onFold={() => onFold?.()}
        right={<IconButton icon="settings" label={isDef ? t('Choose MCP servers for every project') : t('Choose MCP servers for this project')} data-testid="work-mcp-pick" onClick={() => setPicking(true)} />}
      />
      {folded ? null : used.length === 0 && lost.length === 0 ? (
        <p className="faint project-group-empty" data-testid="work-mcp-none">
          {t('None in use')}
        </p>
      ) : (
        <ul className="thread-list">
          {used.map((x) => (
            <li key={x.key}>
              <button
                className={x.plugin || x.app?.state === 'auth' ? undefined : 'plain'}
                data-testid="work-mcp-used"
                data-source={x.plugin ? 'plugin' : x.app ? 'app' : 'own'}
                data-tip={
                  x.plugin
                    ? x.needsValue
                      ? t('Added by the {plugin} plugin. Enter its values for this project to attach it.', { plugin: x.plugin.name })
                      : t('Added by the {plugin} plugin. Leave the plugin out to remove it.', { plugin: x.plugin.name })
                    : x.app
                      ? x.app.state === 'auth'
                        ? t('Sign-in needed. Open the MCP servers settings and press Sign in.')
                        : x.name
                      : t('A server of this project only. Click to change it in the project AI settings.')
                }
                onClick={() => (x.plugin ? openProjectPlugin(x.plugin.id) : x.app ? x.app.state === 'auth' && openMcpSettings() : openProjectPanel())}
              >
                <span className={`mcp-dot ${x.needsValue ? 'bad' : dotOf(x.app)}`} aria-hidden />
                <span className="thread-title">{x.name}</span>
                {x.plugin && <span className="mcp-source faint">{x.plugin.name}</span>}
              </button>
            </li>
          ))}
          {lost.map((x, i) => (
            <li key={`lost:${x.kind}:${x.name}`} className="work-absent">
              <button
                data-testid="work-mcp-missing"
                data-tip={t('Not on this computer (from imported settings): {where}. Add the same server in Settings > MCP servers and it is attached to this project.', { where: x.url ?? [x.command, ...(x.args ?? [])].filter(Boolean).join(' ') ?? x.name })}
                onClick={openMcpSettings}
              >
                <span className="mcp-dot bad" aria-hidden />
                <span className="thread-title">{x.name}</span>
                <span className="mcp-source faint">{t('Not set up')}</span>
              </button>
              <IconButton icon="close" className="thread-remove" label={t('Remove from this project')} data-testid="work-mcp-missing-remove" onClick={() => forget(i)} />
            </li>
          ))}
        </ul>
      )}
      {picking && <McpPickDialog config={config} project={project} byPlugin={byPlugin} onClose={() => setPicking(false)} onError={onError} />}
    </div>
  )
}

/** MCP 서버 고르기 창: 기본 제공, 앱에 더한 서버, 이 업무만의 서버 */
function McpPickDialog({ config, project, byPlugin, onClose, onError }: { config: AiConfigView; project: string; byPlugin: McpUsed[]; onClose(): void; onError(e: unknown): void }) {
  const [list, reload] = useConnectors()
  const [own] = useOwnServers(project)
  const [busy, setBusy] = useState(false)
  const isDef = project === 'default'
  const cur = config.projects.find((p) => p.id === project)
  const chosen = chosenOf(config, project)
  const uses = (c: ConnectorInfo) => c.enabled && (!chosen || chosen.includes(c.id))
  const save = (ids: string[] | null) => cmd('ai.saveProject', { id: project, connectors: ids })
  /** 앱 서버 하나를 이 업무에서 쓰거나 뺀다(지금 쓰는 것을 바탕으로 목록을 정해 둔다) */
  const setUse = (id: string, on: boolean, all = list) => {
    const now = all.filter((c) => !chosen || chosen.includes(c.id)).map((c) => c.id)
    return save(on ? [...new Set([...now, id])] : now.filter((x) => x !== id))
  }
  const run = (job: () => Promise<unknown>) => {
    setBusy(true)
    job()
      .then(reload, onError)
      .finally(() => setBusy(false))
  }
  /** 기본 제공 서버: 체크하면 앱에 켜고 이 업무가 쓴다. 풀면 이 업무에서만 뺀다(다른 업무는 그대로) */
  const toggleBuiltin = (builtin: string, on: boolean) =>
    run(async () => {
      if (!on) {
        const c = list.find((x) => x.builtin === builtin)
        if (c) await setUse(c.id, false)
        return
      }
      const c = await cmd('connector.builtin', { builtin, on: true })
      if (chosen && !chosen.includes(c.id)) await setUse(c.id, true, [...list.filter((x) => x.id !== c.id), c])
    })
  const added = list.filter((c) => !c.builtin)
  return (
    <WorkDialog
      title={isDef ? t('MCP servers for every project') : t('MCP servers for this project')}
      intro={t('The AI gets the tools of the servers ticked here when it works on this project. In a conversation you can leave some out with the MCP button above it.')}
      testid="mcp-pick"
      onClose={onClose}
    >
      <WdSection title={t('Built-in')} testid="mcp-pick-builtins" aside={<Help testid="mcp-pick-builtin-help" text={t('Servers that services run themselves. Tick one and the app turns it on and this project uses it. The first time, press Sign in in Settings > MCP servers and allow access in your browser.')} />}>
        <ul className="pick-list">
          {BUILTIN_MCP.map((b) => {
            const c = list.find((x) => x.builtin === b.id)
            const on = !!c && uses(c)
            return (
              <li key={b.id} className={on ? 'on' : undefined}>
                <label>
                  <input type="checkbox" disabled={busy} data-testid={`mcp-pick-builtin-${b.id}`} checked={on} onChange={(e) => toggleBuiltin(b.id, e.target.checked)} />
                  <span className="pick-glyph">
                    <Icon name="plug" />
                  </span>
                  <span className="pick-main">
                    <span className="pick-name">{t(b.title)}</span>
                    <span className="pick-sub faint">{t(b.note)}</span>
                  </span>
                  {c?.state === 'auth' && (
                    <button type="button" className="link pick-tag warn" data-testid="mcp-pick-signin" onClick={openMcpSettings}>
                      {t('Sign-in needed')}
                    </button>
                  )}
                </label>
              </li>
            )
          })}
        </ul>
      </WdSection>
      <WdSection
        title={t('Servers added to the app')}
        testid="mcp-pick-app"
        aside={
          <>
            <Help testid="mcp-pick-app-help" text={t('Servers you added yourself in Settings > MCP servers: a local server started by a command, or a remote server at an address.')} />
            <span className="spacer" />
            {cur?.connectors && <IconButton icon="reset" label={isDef ? t('Use all of them again') : t('Follow the default project again')} data-testid="mcp-pick-reset" onClick={() => run(() => save(null))} />}
            <IconButton icon="plus" label={t('Add a server yourself…')} data-testid="mcp-pick-add" onClick={() => (onClose(), openMcpSettings())} />
          </>
        }
      >
        {added.length === 0 ? (
          <p className="faint wd-inline">{t('None yet.')}</p>
        ) : (
          <ul className="pick-list">
            {added.map((c) => (
              <li key={c.id} className={uses(c) ? 'on' : undefined}>
                <label>
                  <input type="checkbox" disabled={busy || !c.enabled} data-testid="mcp-pick-app-item" checked={uses(c)} onChange={(e) => run(() => setUse(c.id, e.target.checked))} />
                  <span className="pick-glyph">
                    <Icon name={c.kind === 'stdio' ? 'terminal' : 'globe'} />
                  </span>
                  <span className="pick-main">
                    <span className="pick-name">{c.name}</span>
                    <span className="pick-sub faint">{c.enabled ? (c.kind === 'stdio' ? t('Local') : t('Remote')) : <GoLink label={t('Turned off in Settings')} testid="mcp-pick-go-settings" onClick={() => openMcpSettings()} />}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </WdSection>
      {byPlugin.length > 0 && (
        <WdSection title={t('Attached by plugins')} testid="mcp-pick-plugins" aside={<Help text={t('Servers that plugins used on this project attach. Leave the plugin out in Plugins above to remove them.')} />}>
          <ul className="pick-list">
            {byPlugin.map((x) => (
              <li key={x.key} className={x.needsValue ? undefined : 'on'}>
                <label>
                  <input type="checkbox" checked={!x.needsValue} disabled />
                  <span className="pick-glyph">
                    <Icon name={x.kind === 'remote' ? 'globe' : 'terminal'} />
                  </span>
                  <span className="pick-main">
                    <span className="pick-name">{x.name}</span>
                    <span className="pick-sub faint">{t('From the {plugin} plugin', { plugin: x.plugin!.name })}</span>
                  </span>
                  {x.needsValue && (
                    <button type="button" className="link pick-tag warn" data-testid="mcp-pick-plugin-values" onClick={() => (onClose(), openProjectPlugin(x.plugin!.id))}>
                      {t('Values needed')}
                    </button>
                  )}
                </label>
              </li>
            ))}
          </ul>
        </WdSection>
      )}
      {own.length > 0 && (
        <WdSection title={t('Servers of this project only')} testid="mcp-pick-own" aside={<Help text={t('Servers written for this project only. Add or remove them in the AI settings of this project.')} />}>
          <ul className="pick-list">
            {own.map((n) => (
              <li key={n} className="on">
                <label>
                  <input type="checkbox" checked disabled />
                  <span className="pick-glyph">
                    <Icon name="file" />
                  </span>
                  <span className="pick-main">
                    <span className="pick-name">{n}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </WdSection>
      )}
    </WorkDialog>
  )
}

/** 대화 위의 MCP 단추: 업무가 쓰는 서버 가운데 이 대화에서 쓸 것 */
export function ThreadMcpButton({ project, thread, own, used, byPlugin = [], onError }: { project: string; thread: string; own: ThreadPlugins; used: McpUsed[]; byPlugin?: McpUsed[]; onError(e: unknown): void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => (document.removeEventListener('mousedown', away), document.removeEventListener('keydown', esc))
  }, [open])
  const off = own.mcpOff ?? []
  const count = used.filter((x) => !off.includes(x.key)).length + byPlugin.filter((x) => !x.needsValue).length
  const toggle = (key: string) => {
    const next = off.includes(key) ? off.filter((x) => x !== key) : [...off, key]
    void cmd('agent.setThreadPlugins', { project, id: thread, add: own.add ?? [], remove: own.remove ?? [], widgets: own.widgets ?? [], mcpOff: next }).catch(onError)
  }
  return (
    <span className="work-tab-add" ref={box}>
      <IconButton icon="plug" label={t('MCP servers in this conversation ({n})', { n: count })} aria-expanded={open} className={open ? 'on' : undefined} data-testid="thread-mcp" onClick={() => setOpen((v) => !v)} />
      {open && (
        <div className="work-tab-menu thread-plugins-menu" role="menu" data-testid="thread-mcp-menu">
          <h4 className="thread-plugins-head">
            {t('MCP servers in this conversation')}
            <Help testid="thread-mcp-help" text={t('Servers this project uses. Untick the ones the AI does not need in this conversation. Choose the servers of the project under the project in the list on the left.')} />
          </h4>
          {used.length + byPlugin.length === 0 && <p className="faint">{t('This project uses no MCP server. Choose them under the project in the list on the left.')}</p>}
          {used.map((x) => (
            <div key={x.key} className="thread-plugin-row">
              <label>
                <input type="checkbox" data-testid="thread-mcp-item" data-key={x.key} checked={!off.includes(x.key)} onChange={() => toggle(x.key)} />
                <span className={`mcp-dot ${dotOf(x.app)}`} aria-hidden />
                <span>{x.name}</span>
                {off.includes(x.key) && <span className="faint">{t('(left out here)')}</span>}
              </label>
            </div>
          ))}
          {byPlugin.map((x) => (
            <div key={x.key} className="thread-plugin-row" data-testid="thread-mcp-plugin" data-tip={t('Added by the {plugin} plugin. Leave the plugin out with the plugin button to remove it here.', { plugin: x.plugin!.name })}>
              <label>
                <input type="checkbox" checked={!x.needsValue} disabled />
                <span className={`mcp-dot ${x.needsValue ? 'bad' : 'ok'}`} aria-hidden />
                <span>{x.name}</span>
                <span className="faint">{x.needsValue ? t('(values needed)') : x.plugin!.name}</span>
              </label>
            </div>
          ))}
        </div>
      )}
    </span>
  )
}
