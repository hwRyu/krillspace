// 업무·대화·입력 칸의 플러그인(설명서 spec 4).
// - 업무가 쓰는 플러그인: 기본 업무가 고른 것은 모든 업무에 쓰이고, 다른 업무는 그 위에 더 고른다(ai.saveProject plugins).
//   작업 탭 왼쪽 목록의 업무 > 플러그인에 보이고, 누르면 그 업무의 설정 창(projectSettings 자리)이 뜬다.
// - 대화마다: 업무가 쓰는 것에서 더하거나 빼고, 대화 위에 보일 위젯(threadWidget 자리)을 고른다(agent.setThreadPlugins).
// - 입력 칸 확장(composer 자리): 입력 칸의 플러그인 단추 → 고르면 창이 뜨고, 플러그인이 draft로 입력 칸을 채운다(보내기는 사람이).

import { useEffect, useMemo, useRef, useState } from 'react'
import type { AiConfigView, ThreadPlugins } from '../../shared/api'
import { t } from '../../shared/i18n'
import { PLUGIN_ICONS, isWorkPlugin, projectPlugins, threadPlugins, withRequired, type ComposerWhere, type PluginContext, type PluginInfo, type PluginPlace, type PluginRequire } from '../../shared/plugins'
import { PluginPanel } from './PluginPanel'
import { bridge, cmd } from './api'
import { Help, Icon, IconButton } from './Icon'
import { GroupLabel } from './ProjectPanel'
import { PluginVarsForm, WdSection, WorkDialog, useMissingVars, usePluginVars } from './WorkDialog'
import { openPluginSettings } from './WorkMcp'
import { GoLink, GO_PLUGINS, openSettings } from './goto'

/** 업무가 고른 플러그인 가운데 지금 쓸 수 없는 것: 없음(설치 안 됨), 꺼짐, 쉬는 중(필요한 플러그인이 없음 등) */
export type AbsentPlugin = { id: string; name: string; state: 'missing' | 'off' | 'waiting' }
function useAbsentPlugins(ids: string[], names: Record<string, string> | undefined, active: PluginInfo[]): AbsentPlugin[] {
  const gone = ids.filter((id) => !active.some((p) => p.id === id))
  const key = gone.join(',')
  const [all, setAll] = useState<PluginInfo[] | null>(null)
  useEffect(() => {
    if (!key) return
    let live = true
    cmd('plugin.list', {}).then(
      (l) => live && setAll(l),
      () => live && setAll([]),
    )
    return () => {
      live = false
    }
  }, [key])
  return gone.map((id) => {
    const p = all?.find((x) => x.id === id)
    return { id, name: p?.name ?? names?.[id] ?? id, state: !p ? 'missing' : !p.enabled ? 'off' : 'waiting' }
  })
}

/** 업무가 쓰는 플러그인(켜진 것 가운데). 설정을 아직 못 읽었으면 빈 목록 */
export function projectPluginsOf(config: AiConfigView | null, plugins: PluginInfo[], project: string | undefined): PluginInfo[] {
  if (!config || !project) return []
  const def = config.projects.find((p) => p.id === 'default')
  const cur = config.projects.find((p) => p.id === project)
  const all = plugins.map((p) => p.id)
  // 고른 플러그인이 필요로 하는 플러그인도 함께 쓴다(설명서 8판의 requires. 앱의 AI 실행과 같은 규칙)
  const ids = withRequired(projectPlugins(all, def?.plugins, cur?.plugins, project === 'default'), all, (id) => plugins.find((p) => p.id === id)?.requires?.map((r) => r.id) ?? [])
  return ids.map((id) => plugins.find((p) => p.id === id)!).filter(Boolean)
}

/** 그 대화가 쓰는 플러그인(업무의 것에서 더하고 뺀 것) */
export function threadPluginsOf(used: PluginInfo[], plugins: PluginInfo[], own: ThreadPlugins | undefined): PluginInfo[] {
  const ids = threadPlugins(
    used.map((p) => p.id),
    plugins.map((p) => p.id),
    own,
  )
  return ids.map((id) => plugins.find((p) => p.id === id)!).filter(Boolean)
}

/** 아직 시작하지 않은 새 대화에서 고른 플러그인(대화가 바뀌면 다시 읽는다) */
export function usePendingThreadPlugins(project: string | undefined, onError: (e: unknown) => void): ThreadPlugins {
  const [own, setOwn] = useState<ThreadPlugins>({})
  useEffect(() => {
    if (!project) return setOwn({})
    const load = () => void cmd('agent.threadPlugins', { project }).then(setOwn, onError)
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'agent.threads' && e.project === project) load()
    })
  }, [project, onError])
  return own
}

/** 플러그인의 아이콘(자리가 밝힌 이름. 모르는 이름이면 제목의 첫 글자) */
export function PluginGlyph({ icon, title }: { icon?: string; title: string }) {
  const known = (PLUGIN_ICONS as readonly string[]).includes(icon ?? '') ? icon : undefined
  return known ? <Icon name={known} /> : <span className="rail-letter" aria-hidden="true">{[...title.trim()][0]?.toUpperCase() ?? '?'}</span>
}

const iconOf = (p: PluginInfo): string | undefined => p.places.composer?.icon ?? p.places.workPanel?.icon ?? p.places.app?.icon

/** 필요한 플러그인의 상태를 한 줄로 */
function requireText(r: PluginRequire): string {
  const name = r.name ?? r.id
  if (r.state === 'missing') return t('{name} is not installed', { name })
  if (r.state === 'old') return t('{name} {have} is too old (needs {min} or later)', { name, have: r.have ?? '', min: r.min })
  if (r.state === 'off') return t('{name} is turned off', { name })
  return name
}

/** 필요한 플러그인이 갖춰지지 않아 쉬는가 */
export const waitingOn = (p: PluginInfo): PluginRequire[] => (p.requires ?? []).filter((r) => r.state !== 'ok')

/**
 * 쓸 플러그인 고르기 창(업무, 워크스페이스, 채널이 같이 쓴다).
 * candidates: 고를 수 있는 것, locked: 위에서 이미 고른 것(체크된 채 바꿀 수 없다), chosen: 지금 고른 것
 */
export function PluginPickDialog({
  title,
  intro,
  candidates,
  locked = [],
  lockedNote,
  chosen,
  onSave,
  onReset,
  resetLabel,
  onClose,
}: {
  title: string
  intro: string
  candidates: PluginInfo[]
  locked?: string[]
  lockedNote?: string
  chosen: string[]
  onSave(ids: string[]): void
  onReset?(): void
  resetLabel?: string
  onClose(): void
}) {
  const [on, setOn] = useState(() => new Set(chosen))
  const flip = (id: string) =>
    setOn((v) => {
      const n = new Set(v)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  // 고른 것(위에서 고른 것 포함)이 필요로 하는 플러그인: 체크된 채 잠근다. 누가 필요로 하는지 적는다
  const needBy = useMemo(() => {
    const out = new Map<string, string[]>()
    const seen = new Set<string>()
    const walk = (id: string) => {
      if (seen.has(id)) return
      seen.add(id)
      const p = candidates.find((x) => x.id === id)
      for (const r of p?.requires ?? []) {
        out.set(r.id, [...(out.get(r.id) ?? []), p!.name])
        walk(r.id)
      }
    }
    for (const id of [...on, ...locked]) walk(id)
    return out
  }, [on, locked, candidates])
  const footer = (
    <>
      {onReset && (
        <button type="button" data-testid="plugin-choose-reset" onClick={() => (onReset(), onClose())}>
          {resetLabel}
        </button>
      )}
      <span className="spacer" />
      <button type="button" data-testid="plugin-choose-cancel" onClick={onClose}>
        {t('Cancel')}
      </button>
      <button
        type="button"
        className="primary"
        data-testid="plugin-choose-save"
        onClick={() => {
          onSave(candidates.filter((p) => (on.has(p.id) || needBy.has(p.id)) && !locked.includes(p.id)).map((p) => p.id))
          onClose()
        }}
      >
        {t('Save')}
      </button>
    </>
  )
  return (
    <WorkDialog title={title} intro={intro} testid="plugin-choose" onClose={onClose} footer={footer}>
      {candidates.length === 0 ? (
        <p className="faint" data-testid="plugin-choose-none">
          {t('No plugin to choose here yet. Install or turn one on in Settings > Plugins.')}
          <GoLink label={GO_PLUGINS()} onClick={() => (onClose(), openSettings('plugins'))} />
        </p>
      ) : (
        <ul className="pick-list">
          {candidates.map((p) => {
            const lock = locked.includes(p.id)
            const need = needBy.get(p.id)
            const checked = lock || on.has(p.id) || !!need
            const wait = waitingOn(p)
            return (
              <li key={p.id} className={checked ? 'on' : undefined}>
                <label>
                  <input type="checkbox" data-testid={`plugin-choose-${p.id}`} checked={checked} disabled={lock || (!!need && !on.has(p.id))} onChange={() => flip(p.id)} />
                  <span className="pick-glyph">
                    <PluginGlyph icon={iconOf(p)} title={p.name} />
                  </span>
                  <span className="pick-main">
                    <span className="pick-name">{p.name}</span>
                    <span className="pick-sub faint">{placesText(p)}</span>
                    {wait.length > 0 && <span className="pick-sub warn">{wait.map(requireText).join(' · ')}</span>}
                  </span>
                  {lock ? (
                    <span className="pick-tag">{lockedNote}</span>
                  ) : need && !on.has(p.id) ? (
                    <span className="pick-tag" data-testid="plugin-choose-needed">
                      {t('Needed by {names}', { names: [...new Set(need)].join(', ') })}
                    </span>
                  ) : null}
                </label>
              </li>
            )
          })}
        </ul>
      )}
    </WorkDialog>
  )
}

/** 그 플러그인이 어디에 나타나나(고르기 창에 작게) */
function placesText(p: PluginInfo): string {
  const out: string[] = []
  if (p.places.projectTab) out.push(t('tab'))
  if (p.places.workPanel) out.push(t('side panel'))
  if (p.places.threadWidget) out.push(t('widget'))
  if (p.places.composer) out.push(t('input box'))
  if (p.places.projectSettings || p.vars?.length) out.push(t('per-project settings'))
  if (p.ai?.mcp.length) out.push(t('MCP servers'))
  if (p.commands.length) out.push(t('AI tools'))
  if (p.ai) out.push(t('AI settings'))
  return out.join(' · ')
}

/** 플러그인 화면 하나를 창으로(업무별 설정, 입력 칸 확장) */
export function PluginDialog({ plugin, place, context, onDraft, onClose, onOpenLink }: { plugin: PluginInfo; place: PluginPlace; context: PluginContext; onDraft?(text: string): void; onClose(): void; onOpenLink?(link: string): void }) {
  const at = plugin.places[place] as { title?: string } | undefined
  return (
    <WorkDialog title={at?.title ? t(at.title) : plugin.name} testid={`plugin-dialog-${place}`} wide={place !== 'composer'} onClose={onClose}>
      <div className={`plugin-dialog-body ${place}`}>
        <PluginPanel plugin={plugin} place={place} context={context} bare onDraft={onDraft} onClose={onClose} onOpenLink={onOpenLink} />
      </div>
    </WorkDialog>
  )
}

/**
 * 업무 > 플러그인에서 하나를 누르면 뜨는 창: 이 업무에서 그 플러그인이 하는 일을 한곳에.
 * 넣을 값(vars) · AI에게 주는 것(MCP 서버, 스킬…) · 함께 쓰는 플러그인 · 플러그인이 그리는 업무별 설정(projectSettings)
 */
function ProjectPluginDialog({ plugin: p, project, plugins, onClose }: { plugin: PluginInfo; project: string; plugins: PluginInfo[]; onClose(): void }) {
  const [view, reload] = usePluginVars(p, project)
  const isDef = project === 'default'
  const missing = new Set(view?.missing ?? [])
  const servers = p.ai?.servers ?? (p.ai?.mcp ?? []).map((name) => ({ name, kind: 'local' as const, vars: [] as string[] }))
  const titleOf = (n: string) => p.vars?.find((v) => v.name === n)?.title ?? n
  const extras = [
    p.ai?.skills.length ? t('Skills {n}', { n: p.ai.skills.length }) : '',
    p.ai?.agents.length ? t('Agents {n}', { n: p.ai.agents.length }) : '',
    p.ai?.commands.length ? t('Commands {n}', { n: p.ai.commands.length }) : '',
    p.ai?.instructions ? t('Instructions') : '',
    p.commands.length ? t('Tools {n}', { n: p.commands.length }) : '',
  ].filter(Boolean)
  const wait = waitingOn(p)
  const empty = !p.vars?.length && !servers.length && !extras.length && !p.requires?.length && !p.places.projectSettings
  return (
    <WorkDialog
      title={p.name}
      intro={isDef ? t('What this plugin brings to every project. Values entered here are used on every project unless a project sets its own.') : t('What this plugin brings to this project.')}
      testid="project-plugin"
      wide={!!p.places.projectSettings}
      onClose={onClose}
    >
      {wait.length > 0 && (
        <p className="wd-warn" data-testid="project-plugin-waiting">
          {t('Waiting: {list}. Check it in Settings > Plugins.', { list: wait.map(requireText).join(' · ') })}
          <GoLink label={GO_PLUGINS()} onClick={() => (onClose(), openSettings('plugins'))} />
        </p>
      )}
      {p.vars?.length && view ? (
        <WdSection title={t('Values')} testid="project-plugin-vars" aside={<Help text={t('Values this plugin asks for, such as an address or a token. They are filled into its MCP servers and instructions when the AI starts. Secret values are kept in the keychain and never shown again.')} />}>
          <PluginVarsForm plugin={p} project={project} view={view} onSaved={reload} />
        </WdSection>
      ) : null}
      {servers.length > 0 && (
        <WdSection title={t('MCP servers it adds')} testid="project-plugin-mcp" aside={<Help text={t('These servers are attached for the AI on this project while the plugin is used here. Leave the plugin out to remove them.')} />}>
          <ul className="wd-list">
            {servers.map((s) => {
              const need = s.vars.filter((v) => missing.has(v))
              return (
                <li key={s.name} data-testid="project-plugin-server" data-state={need.length ? 'missing' : 'ok'}>
                  <Icon name={s.kind === 'remote' ? 'globe' : 'terminal'} />
                  <span className="wd-list-name">{s.name}</span>
                  <span className="faint">{s.kind === 'remote' ? t('Remote') : t('Local')}</span>
                  <span className="spacer" />
                  {need.length ? <span className="pick-tag warn">{t('Enter {names} to attach', { names: need.map(titleOf).join(', ') })}</span> : <span className="pick-tag ok">{t('Attaches to the AI')}</span>}
                </li>
              )
            })}
          </ul>
        </WdSection>
      )}
      {extras.length > 0 && (
        <WdSection title={t('AI settings it adds')}>
          <p className="faint wd-inline">{extras.join(' · ')}</p>
        </WdSection>
      )}
      {p.requires?.length ? (
        <WdSection title={t('Plugins it needs')} testid="project-plugin-requires" aside={<Help text={t('Used together with this plugin on this project.')} />}>
          <ul className="wd-list">
            {p.requires.map((r) => {
              const dep = plugins.find((x) => x.id === r.id)
              return (
                <li key={r.id}>
                  {dep ? <PluginGlyph icon={iconOf(dep)} title={dep.name} /> : <Icon name="plugins" />}
                  <span className="wd-list-name">{r.name ?? r.id}</span>
                  {r.min !== '*' && <span className="faint">{t('{min} or later', { min: r.min })}</span>}
                  <span className="spacer" />
                  <span className={`pick-tag ${r.state === 'ok' ? 'ok' : 'warn'}`}>{r.state === 'ok' ? t('Ready') : requireText(r)}</span>
                </li>
              )
            })}
          </ul>
        </WdSection>
      ) : null}
      {p.places.projectSettings && (
        <WdSection title={p.places.projectSettings.title ? t(p.places.projectSettings.title) : t('Settings of this plugin')}>
          <div className="plugin-dialog-body projectSettings">
            <PluginPanel plugin={p} place="projectSettings" context={{ project }} bare onClose={onClose} />
          </div>
        </WdSection>
      )}
      {empty && (
        <p className="faint">
          {t('{name} has no settings per project. Set it up in Settings > Plugins.', { name: p.name })}
          <GoLink label={GO_PLUGINS()} onClick={() => (onClose(), openSettings('plugins'))} />
        </p>
      )}
    </WorkDialog>
  )
}

/** 작업 탭 왼쪽 목록의 지금 업무 아래: 이 업무가 쓰는 플러그인. 누르면 업무별 설정, 톱니는 고르기 창 */
export function ProjectPluginList({ config, project, plugins, onError, folded = false, onFold }: { config: AiConfigView; project: string; plugins: PluginInfo[]; onError(e: unknown): void; folded?: boolean; onFold?(): void }) {
  const [picking, setPicking] = useState(false)
  const [setting, setSetting] = useState<PluginInfo | null>(null)
  const used = projectPluginsOf(config, plugins, project).filter(isWorkPlugin)
  const candidates = plugins.filter(isWorkPlugin)
  const missing = useMissingVars(used, project)
  // MCP 목록에서 "값 필요" 서버를 누르면 그 플러그인의 창을 연다
  useEffect(() => {
    const open = (e: Event) => {
      const p = plugins.find((x) => x.id === (e as CustomEvent<string>).detail)
      if (p) setSetting(p)
    }
    window.addEventListener('krillspace:open-project-plugin', open)
    return () => window.removeEventListener('krillspace:open-project-plugin', open)
  }, [plugins])
  const def = config.projects.find((p) => p.id === 'default')
  const cur = config.projects.find((p) => p.id === project)
  const isDef = project === 'default'
  const locked = isDef ? [] : (def?.plugins ?? [])
  // 이 업무가 고른 것 가운데 이 컴퓨터에서 지금 못 쓰는 것(다른 컴퓨터에서 가져온 설정 등). 고르기 창에서 저장해도 지우지 않는다
  const absent = useAbsentPlugins(cur?.plugins ?? [], cur?.pluginNames, plugins)
  const save = (ids: string[] | null) => void cmd('ai.saveProject', { id: project, plugins: ids && [...ids, ...absent.map((x) => x.id).filter((id) => !ids.includes(id))] }).catch(onError)
  const drop = (id: string) => void cmd('ai.saveProject', { id: project, plugins: (cur?.plugins ?? []).filter((x) => x !== id) }).catch(onError)
  return (
    <div className="project-group" data-testid="project-plugins">
      <GroupLabel
        label={t('Plugins')}
        icon="plugins"
        count={used.length + absent.length}
        testid="project-plugins"
        folded={folded}
        onFold={() => onFold?.()}
        right={<IconButton icon="settings" label={isDef ? t('Choose plugins for every project') : t('Choose plugins for this project')} data-testid="project-plugins-pick" onClick={() => setPicking(true)} />}
      />
      {folded ? null : used.length === 0 && absent.length === 0 ? (
        <p className="faint project-group-empty" data-testid="project-plugins-none">
          {t('None in use')}
        </p>
      ) : (
        <ul className="thread-list">
          {used.map((p) => (
            <li key={p.id}>
              <button
                data-testid={`project-plugin-${p.id}`}
                data-tip={
                  missing[p.id]
                    ? t('Enter {names} for this project', { names: missing[p.id]!.map((n) => p.vars?.find((v) => v.name === n)?.title ?? n).join(', ') })
                    : waitingOn(p).length
                      ? waitingOn(p).map(requireText).join(' · ')
                      : t('What {name} brings to this project', { name: p.name })
                }
                onClick={() => setSetting(p)}
              >
                <PluginGlyph icon={iconOf(p)} title={p.name} />
                <span className="thread-title">{p.name}</span>
                {(missing[p.id] || waitingOn(p).length > 0) && <span className="mcp-dot bad" data-testid="project-plugin-needs" aria-label={t('Needs attention')} />}
              </button>
            </li>
          ))}
          {absent.map((x) => (
            <li key={`absent:${x.id}`} className="work-absent">
              <button
                data-testid={`project-plugin-absent-${x.id}`}
                data-state={x.state}
                data-tip={
                  x.state === 'missing'
                    ? t('{name} is not installed on this computer. Install it in Settings > Plugins.', { name: x.name })
                    : x.state === 'off'
                      ? t('{name} is turned off. Turn it on in Settings > Plugins.', { name: x.name })
                      : t('{name} is not running. See why in Settings > Plugins.', { name: x.name })
                }
                onClick={openPluginSettings}
              >
                <PluginGlyph title={x.name} />
                <span className="thread-title">{x.name}</span>
                <span className="mcp-source faint">{x.state === 'missing' ? t('Not installed') : x.state === 'off' ? t('Off') : t('Not running')}</span>
              </button>
              <IconButton icon="close" className="thread-remove" label={t('Remove from this project')} data-testid="project-plugin-absent-remove" onClick={() => drop(x.id)} />
            </li>
          ))}
        </ul>
      )}
      {picking && (
        <PluginPickDialog
          title={isDef ? t('Plugins for every project') : t('Plugins for this project')}
          intro={
            isDef
              ? t('What you choose on the Default project is used on every project. Only the chosen plugins show in the Work tab and give tools to the AI.')
              : t('Choose plugins on top of those of the Default project. Only the chosen plugins show in the Work tab and give tools to the AI.')
          }
          candidates={candidates}
          locked={locked}
          lockedNote={t('Chosen on the Default project')}
          chosen={used.map((p) => p.id)}
          onSave={(ids) => save(ids)}
          {...(!isDef && cur?.plugins !== undefined ? { onReset: () => save(null), resetLabel: t('Same as the Default project') } : {})}
          onClose={() => setPicking(false)}
        />
      )}
      {setting && <ProjectPluginDialog plugin={plugins.find((x) => x.id === setting.id) ?? setting} project={project} plugins={plugins} onClose={() => setSetting(null)} />}
    </div>
  )
}

/**
 * 대화 위의 플러그인 단추: 두 묶음. ① 이 대화에서 쓸 플러그인(업무의 것에서 더하고 빼기, 도구를 쓰는 것)
 * ② 대화 위 위젯(위젯이 있는 것 가운데 위에 보일 것). 위젯 고름은 업무 단위로 기억한다(AiProject.widgets)
 */
export function ThreadPluginsButton({ project, thread, own, used, plugins, widgets, onError }: { project: string; thread: string; own: ThreadPlugins; used: PluginInfo[]; plugins: PluginInfo[]; widgets: string[]; onError(e: unknown): void }) {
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
  const candidates = useMemo(() => plugins.filter(isWorkPlugin), [plugins])
  const usedIds = used.map((p) => p.id)
  const mine = threadPluginsOf(used, plugins, own).map((p) => p.id)
  const put = (next: ThreadPlugins) => void cmd('agent.setThreadPlugins', { project, id: thread, add: next.add ?? [], remove: next.remove ?? [], widgets: next.widgets ?? [], mcpOff: next.mcpOff ?? [] }).catch(onError)
  const toggleUse = (id: string) => {
    const add = new Set(own.add ?? [])
    const remove = new Set(own.remove ?? [])
    const on = mine.includes(id)
    if (usedIds.includes(id)) {
      if (on) remove.add(id)
      else remove.delete(id)
    } else if (on) add.delete(id)
    else add.add(id)
    put({ ...own, add: [...add], remove: [...remove] })
  }
  const toggleWidget = (id: string) =>
    void cmd('ai.saveProject', { id: project, widgets: widgets.includes(id) ? widgets.filter((x) => x !== id) : [...widgets, id] }).catch(onError)
  const count = mine.filter((id) => candidates.some((p) => p.id === id)).length
  // 위젯 묶음: 이 대화에서 쓰는 것 가운데 대화 위 위젯이 있는 것
  const widgetOnes = candidates.filter((p) => p.places.threadWidget && mine.includes(p.id))
  return (
    <span className="work-tab-add" ref={box}>
      <IconButton icon="plugins" label={t('Plugins in this conversation ({n})', { n: count })} aria-expanded={open} className={open ? 'on' : undefined} data-testid="thread-plugins" onClick={() => setOpen((v) => !v)} />
      {open && (
        <div className="work-tab-menu thread-plugins-menu" role="menu" data-testid="thread-plugins-menu">
          <h4 className="thread-plugins-head">
            {t('Plugins in this conversation')}
            <Help testid="thread-plugins-use-help" text={t('Plugins this conversation uses, and whose tools the AI gets here. Add or leave out ones for this conversation only.')} />
          </h4>
          <div data-testid="thread-plugins-use">
            {candidates.length === 0 && (
              <p className="faint">
                {t('No plugin to choose here yet. Install or turn one on in Settings > Plugins.')}
                <GoLink label={GO_PLUGINS()} onClick={() => openSettings('plugins')} />
              </p>
            )}
            {candidates.map((p) => {
              const on = mine.includes(p.id)
              const fromProject = usedIds.includes(p.id)
              return (
                <div key={p.id} className="thread-plugin-row">
                  <label>
                    <input type="checkbox" data-testid={`thread-plugin-use-${p.id}`} checked={on} onChange={() => toggleUse(p.id)} />
                    <PluginGlyph icon={iconOf(p)} title={p.name} />
                    <span>{p.name}</span>
                    {!fromProject && on && <span className="faint">{t('(this conversation only)')}</span>}
                    {fromProject && !on && <span className="faint">{t('(left out here)')}</span>}
                  </label>
                </div>
              )
            })}
          </div>
          <h4 className="thread-plugins-head">
            {t('Widgets above the conversation')}
            <Help testid="thread-plugins-widget-help" text={t('Plugins with a widget can show it above this conversation. Uncheck the ones you do not need to keep the view clean.')} />
          </h4>
          <div data-testid="thread-plugins-widgets">
            {widgetOnes.length === 0 && <p className="faint">{t('No plugin with a widget is used here.')}</p>}
            {widgetOnes.map((p) => (
              <div key={p.id} className="thread-plugin-row">
                <label>
                  <input type="checkbox" data-testid={`thread-plugin-widget-${p.id}`} checked={widgets.includes(p.id)} onChange={() => toggleWidget(p.id)} />
                  <PluginGlyph icon={iconOf(p)} title={p.name} />
                  <span>{p.places.threadWidget?.title ?? p.name}</span>
                </label>
              </div>
            ))}
          </div>
        </div>
      )}
    </span>
  )
}

/** 대화 위에 늘 보이는 위젯들 */
/** 접어 둔 대화 위 위젯(플러그인 ID). 이 기기에만, 모든 대화에 같게 */
const FOLDED_KEY = 'krillspace.work.widgetsFolded'
function readFolded(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 64) : []
  } catch {
    return []
  }
}

/**
 * 대화 위 위젯. 위젯마다 머리 줄(접기·펴기 단추와 이름)이 있어, 접으면 머리 줄만 남아 대화 칸이 넓어진다.
 * 접어도 화면은 지우지 않고 감춘다(다시 펴면 읽은 것이 그대로)
 */
export function ThreadWidgets({ project, thread, plugins, onDraft, onOpenLink }: { project: string; thread: string; plugins: PluginInfo[]; onDraft(text: string): void; onOpenLink(link: string): void }) {
  const [folded, setFolded] = useState<string[]>(readFolded)
  if (plugins.length === 0) return null
  const toggle = (id: string) =>
    setFolded((cur) => {
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
      localStorage.setItem(FOLDED_KEY, JSON.stringify(next))
      return next
    })
  return (
    <div className="thread-widgets" data-testid="thread-widgets">
      {plugins.map((p) => {
        const w = p.places.threadWidget!
        const shut = folded.includes(p.id)
        const name = t(w.title)
        return (
          <div key={p.id} className={`thread-widget${shut ? ' folded' : ''}`} data-testid="thread-widget" data-plugin={p.id} data-folded={shut ? 'yes' : 'no'}>
            <div className="thread-widget-head">
              <IconButton
                icon={shut ? 'chevronDown' : 'chevronUp'}
                label={shut ? t('Expand {name}', { name }) : t('Fold {name}', { name })}
                aria-expanded={!shut}
                data-testid="thread-widget-fold"
                onClick={() => toggle(p.id)}
              />
              <span className="thread-widget-title" onClick={() => toggle(p.id)}>
                {name}
              </span>
            </div>
            <div className="thread-widget-body" style={{ height: w.height }} hidden={shut}>
              <PluginPanel plugin={p} place="threadWidget" context={{ project, ...(thread !== 'new' ? { thread } : {}) }} bare onDraft={onDraft} onOpenLink={onOpenLink} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

/**
 * 입력 칸의 플러그인 단추(첨부 옆). 입력 칸 확장 플러그인을 고르면 그 창이 뜨고, 플러그인이 채운 글은 입력 칸에 들어간다.
 * 고를 것이 없으면 그리지 않는다
 */
export function ComposerPluginButton({ plugins, where, context, onDraft, testid, disabled, onOpenLink }: { plugins: PluginInfo[]; where: ComposerWhere; context: PluginContext; onDraft(text: string): void; testid: string; disabled?: boolean; onOpenLink?(link: string): void }) {
  const list = plugins.filter((p) => p.places.composer?.in.includes(where))
  const [open, setOpen] = useState(false)
  const [running, setRunning] = useState<PluginInfo | null>(null)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => (document.removeEventListener('mousedown', away), document.removeEventListener('keydown', esc))
  }, [open])
  if (list.length === 0) return null
  return (
    <span className="composer-plugins" ref={box}>
      <IconButton icon="plugins" label={t('Plugins: fill the input box from a plugin')} aria-expanded={open} data-testid={`${testid}-plugins`} disabled={disabled} onClick={() => setOpen((v) => !v)} />
      {open && (
        <div className="work-tab-menu composer-plugins-menu" role="menu" data-testid={`${testid}-plugins-menu`}>
          {list.map((p) => (
            <button key={p.id} role="menuitem" data-testid={`composer-plugin-${p.id}`} onClick={() => (setOpen(false), setRunning(p))}>
              <PluginGlyph icon={p.places.composer!.icon} title={p.places.composer!.title} />
              <span>{t(p.places.composer!.title)}</span>
              <span className="faint">{p.name}</span>
            </button>
          ))}
        </div>
      )}
      {running && (
        <PluginDialog
          plugin={running}
          place="composer"
          context={{ ...context, where }}
          onDraft={(text) => (onDraft(text), setRunning(null))}
          onClose={() => setRunning(null)}
          onOpenLink={onOpenLink}
        />
      )}
    </span>
  )
}
