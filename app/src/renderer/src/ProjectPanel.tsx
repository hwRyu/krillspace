// AI 탭의 업무: 왼쪽 칸의 업무 목록(ProjectList. 지금 업무 아래에는 쓰는 플러그인 ProjectPluginList와 그 업무의 대화들 ThreadList)과 본문 위의 지금 업무 칸(ProjectPage).
// 업무는 폴더 하나를 고르면 바로 생기고(ai.newProject), 목록에서 누르면 지금 업무가 된다(ai.setCurrent: 어디서 맡기든 이 업무로 돈다).
// 지금 업무 칸을 펼치면 지침과 그 업무의 AI 설정(CLAUDE.md·스킬·서브에이전트·명령, 연결할 MCP 서버)을 보고 고친다(ai.projectFiles·readFile·writeFile·trashFile).
// 고친 것은 이 업무의 것으로 노트 폴더 안에 보관하고 실행할 때 넣어 준다(main/ai/own.ts). 작업 폴더의 파일은 읽기만 한다.
// 두 자리의 나눔: ✏️ "지침과 AI 설정"은 이 업무가 AI에게 주는 것(지침, CLAUDE.md·스킬·서브에이전트·명령, MCP 서버, 플러그인이 더한 것)만,
// ⚙️ "업무 설정"은 업무 자체(이름·작업 폴더·모델·실행 범위·쓸 기능·기억·프롬프트, 업무 전체의 내보내기·가져오기·복사·지우기). 지침은 ✏️에서만 고친다.

import { useEffect, useState, type ReactNode } from 'react'
import { AGENT_SHORT } from './AgentPick'
import type { AgentThreadInfo, AiConfigView, AiInspect, AiProject, ConnectorInfo } from '../../shared/api'
import { FOLDER_FILE_NAME, HOOK_EVENTS, HOOK_TOOL_EVENTS, HOOKS_FILE_TEMPLATE, MAX_HOOK_COMMAND, MCP_FILE_TEMPLATE, MCP_SERVER_NAME, folderFileTemplate, hooksFileProblem, hooksFileWith, mcpFileProblem, mcpFileWith, mcpServerOf, type FolderFile, type FolderFileKind, type FolderUiKind, type HookEntry } from '../../shared/aifiles'
import { t } from '../../shared/i18n'
import { ProjectDialog } from './AiSettings'
import { McpGuide } from './McpGuide'
import { bridge, cmd } from './api'
import { Help, Icon, IconButton } from './Icon'
import { commandTitle } from './Palette'
import { useAllowedActions } from './allowed'
import { ProjectPluginList, projectPluginsOf } from './WorkPlugins'
import { ProjectMcpList } from './WorkMcp'
import type { PluginInfo } from '../../shared/plugins'
import { GoLink, GO_MCP, openSettings } from './goto'

const nameOf = (p: AiProject) => (p.id === 'default' ? t('Default project') : p.name)
const folderOf = (c: AiConfigView, p: AiProject) => (p.folder ? (c.folders.find((f) => f.id === p.folder)?.name ?? t('(Removed folder)')) : t('Notes folder'))

/** 왼쪽 칸: 업무 목록. 누르면 지금 업무, +는 폴더를 골라 새 업무 */
/** 모든 업무의 대화 목록. 목록이나 상태가 바뀌면(agent.threads) 다시 읽는다 */
function useThreadList(onError: (e: unknown) => void): AgentThreadInfo[] {
  const [list, setList] = useState<AgentThreadInfo[]>([])
  useEffect(() => {
    const load = () => void cmd('agent.threads', {}).then(setList, onError)
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'agent.threads') load()
    })
  }, [onError])
  return list
}

const dotOf = (x: { running: boolean; unread: boolean }) => (x.running ? 'working' : x.unread ? 'done' : 'none')

/** 업무를 바꾸는 것은 대화를 고르거나 새 대화를 열 때뿐이다: 다른 업무의 것이면 먼저 그 업무로 바꾸고 그 대화로 간다.
 *  묶음(플러그인·MCP 서버·항상 허용한 동작)을 펴거나 고치고 업무 이름을 눌러 접고 펴는 것으로는 바꾸지 않는다(살펴보기만 하다가 대화방이 바뀌지 않게) */
function goThread(project: string, current: string | undefined, then: () => Promise<unknown>, onError: (e: unknown) => void): void {
  void (project === current ? Promise.resolve() : cmd('ai.setCurrent', { project })).then(then).catch(onError)
}

/** 업무 아래의 대화들: 진행 중인 것, 접어 둔 완료. 누르면 그 대화로(다른 업무의 것이면 그 업무로 바꾸고) */
function ThreadList({ project, current, threads, onError }: { project: string; current: string | undefined; threads: AgentThreadInfo[]; onError(e: unknown): void }) {
  const [showDone, setShowDone] = useState(false)
  const open = threads.filter((x) => !x.done)
  const done = threads.filter((x) => x.done)
  // 두 AI를 섞어 쓰는 업무에서만 어느 AI의 대화인지 적는다
  const mixed = new Set(threads.flatMap((x) => x.agent ?? [])).size > 1
  const row = (x: AgentThreadInfo) => (
    <li key={x.id} className={x.current ? 'on' : undefined}>
      <button data-testid="thread-item" data-state={x.running ? 'running' : x.unread ? 'unread' : 'idle'} aria-current={x.current || undefined} title={x.title} onClick={() => goThread(project, current, () => cmd('agent.openThread', { project, id: x.id }), onError)}>
        <span className={`term-dot ${dotOf(x)}`} aria-label={x.running ? t('Answering') : x.unread ? t('New answer') : undefined} />
        {x.pinned && (
          <span className="thread-pinned" data-testid="thread-pinned" aria-label={t('Pinned')}>
            <Icon name="pin" />
          </span>
        )}
        <span className="thread-title">{x.title}</span>
        {mixed && x.agent && <span className="thread-agent" data-testid="thread-agent">{AGENT_SHORT[x.agent]}</span>}
      </button>
      <IconButton
        icon="pin"
        className={`thread-pin${x.pinned ? ' on' : ''}`}
        label={x.pinned ? t('Unpin this conversation') : t('Pin this conversation to the top')}
        aria-pressed={x.pinned}
        data-testid="thread-pin"
        onClick={() => void cmd('agent.pinThread', { project, id: x.id, pinned: !x.pinned }).catch(onError)}
      />
      {!x.running && (
        <IconButton
          icon="trash"
          className="thread-remove"
          label={t('Delete this conversation')}
          data-testid="thread-remove"
          onClick={() => {
            if (!window.confirm(t('Delete the conversation "{name}"? The AI will no longer continue it from here.', { name: x.title.slice(0, 60) }))) return
            void cmd('agent.removeThread', { project, id: x.id }).catch(onError)
          }}
        />
      )}
    </li>
  )
  return (
    <ul className="thread-list" data-testid="thread-list">
      <li className={threads.some((x) => x.current) ? undefined : 'on'}>
        <button data-testid="thread-new" onClick={() => goThread(project, current, () => cmd('agent.newThread', { project }), onError)}>
          <Icon name="plus" />
          <span className="thread-title">{t('New conversation')}</span>
        </button>
      </li>
      {open.map(row)}
      {done.length > 0 && (
        <li>
          <button className="thread-done-toggle" data-testid="thread-done-toggle" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            <Icon name="check" />
            <span className="thread-title">{t('Done ({n})', { n: done.length })}</span>
          </button>
        </li>
      )}
      {showDone && done.map(row)}
    </ul>
  )
}

/**
 * 업무 목록에서 접고 편 것(이 기기에만). open: 업무를 폈는지(없으면 지금 업무만 편다).
 * groups: 업무 아래 묶음("업무:묶음")을 폈는지. 없으면 all(모두 펼치기를 눌렀으면 true), 그것도 없으면 접는다(처음에는 모두 접힘)
 */
interface Fold {
  open: Record<string, boolean>
  groups: Record<string, boolean>
  all: boolean
}
const FOLD_KEY = 'krillspace.work.projectFold2'
const bools = (o: unknown, max: number): Record<string, boolean> => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([, x]) => typeof x === 'boolean').slice(0, max)) : {})
function readFold(): Fold {
  try {
    const v = JSON.parse(localStorage.getItem(FOLD_KEY) ?? '{}') as Partial<Fold>
    return { open: bools(v.open, 200), groups: bools(v.groups, 800), all: v.all === true }
  } catch {
    return { open: {}, groups: {}, all: false }
  }
}
export type ProjectGroup = 'plugins' | 'mcp' | 'threads' | 'allowed'
const GROUPS: ProjectGroup[] = ['plugins', 'mcp', 'threads', 'allowed']

/**
 * 업무 아래 묶음의 머리 줄: 줄 어디든 누르면 접고 편다. 묶음 아이콘과 든 것의 수(count), 접혀 있을 때 알릴 점(dot),
 * 오른쪽에는 그 묶음의 단추(right. 누르면 접고 펴지 않는다)
 */
export function GroupLabel({ label, icon, count, dot, folded, onFold, testid, right }: { label: string; icon?: string; count?: number; dot?: 'working' | 'done'; folded: boolean; onFold(): void; testid: string; right?: ReactNode }) {
  return (
    <h5 className={`project-group-label${folded ? '' : ' open'}`}>
      <button className="project-group-fold" data-testid={`${testid}-fold`} aria-expanded={!folded} data-tip={folded ? t('Expand {name}', { name: label }) : t('Fold {name}', { name: label })} onClick={onFold}>
        <span className="project-group-chevron">
          <Icon name={folded ? 'chevronRight' : 'chevronDown'} />
        </span>
        {icon && <Icon name={icon} />}
        <span className="project-group-name">{label}</span>
        {count !== undefined && count > 0 && (
          <span className="project-group-count" data-testid={`${testid}-count`}>
            {count}
          </span>
        )}
        {folded && dot && <span className={`term-dot ${dot}`} data-testid={`${testid}-dot`} data-state={dot} />}
      </button>
      {right && <span className="project-group-tools">{right}</span>}
    </h5>
  )
}

/** 이 업무에서 '항상 허용'한 AI 동작. 지우면 다음부터 다시 묻는다(전체 목록은 설정 > AI) */
function ProjectAllowedList({ project, allowed, folded, onFold }: { project: string; allowed: ReturnType<typeof useAllowedActions>; folded: boolean; onFold(): void }) {
  const list = (allowed.state?.list ?? []).filter((a) => a.project === project)
  return (
    <div className="project-group" data-testid="project-allowed">
      <GroupLabel label={t('Always allowed')} icon="shield" count={list.length} testid="project-allowed" folded={folded} onFold={onFold} />
      {folded ? null : list.length === 0 ? (
        <p className="faint project-group-empty" data-testid="project-allowed-none">
          {t('None. Every AI action that changes something asks first.')}
        </p>
      ) : (
        <ul className="thread-list">
          {list.map((a) => (
            <li key={`${a.origin}|${a.command}`} data-testid="project-allowed-item">
              <button className="plain" title={`${a.command}${a.origin !== 'app' ? ` · ${a.origin}` : ''}`}>
                <Icon name="check" />
                <span className="thread-title">{commandTitle(a.title)}</span>
              </button>
              <IconButton icon="trash" className="thread-remove" label={t('Ask again')} data-testid="project-allowed-remove" onClick={() => allowed.forget(a)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function ProjectList({ config, plugins, onError }: { config: AiConfigView | null; plugins: PluginInfo[]; onError(e: unknown): void }) {
  const threads = useThreadList(onError)
  const allowed = useAllowedActions(onError)
  const [fold, setFoldState] = useState<Fold>(readFold)
  // 지금 업무가 바뀌면(다른 화면에서 바꿔도) 그 업무를 편다
  const current = config?.current
  useEffect(() => {
    if (!current) return
    setFoldState((f) => {
      if (f.open[current] !== false) return f
      const next = { ...f, open: { ...f.open, [current]: true } }
      localStorage.setItem(FOLD_KEY, JSON.stringify(next))
      return next
    })
  }, [current])
  if (!config) return null
  const setFold = (next: Fold) => {
    setFoldState(next)
    localStorage.setItem(FOLD_KEY, JSON.stringify(next))
  }
  const isOpen = (id: string) => fold.open[id] ?? id === config.current
  const setOpen = (id: string, on: boolean) => setFold({ ...fold, open: { ...fold.open, [id]: on } })
  const shut = (id: string, g: ProjectGroup) => !(fold.groups[`${id}:${g}`] ?? fold.all)
  const toggleGroup = (id: string, g: ProjectGroup) => setFold({ ...fold, groups: { ...fold.groups, [`${id}:${g}`]: shut(id, g) } })
  // 모두 펼치기는 묶음까지 펴고, 나중에 더한 업무의 묶음도 펴 둔다. 모두 접기는 업무와 묶음을 다 접는다
  const all = (on: boolean) => setFold({ open: Object.fromEntries(config.projects.map((p) => [p.id, on])), groups: {}, all: on })
  const allOpen = config.projects.every((p) => isOpen(p.id) && !GROUPS.some((g) => shut(p.id, g)))
  const allShut = config.projects.every((p) => !isOpen(p.id))
  const pickRaw = (id: string) => void cmd('ai.setCurrent', { project: id }).catch(onError)
  const add = () =>
    void cmd('ai.newProject', {}).then((r) => r && pickRaw(r.id), onError)
  return (
    <>
      <h4 className="side-label side-label-row">
        {t('Projects')}
        <Help text={t('Open a conversation of a project, or start a new one, to work with that project. Everything you hand to the AI, here or from ✨ in chat, notes and the calendar, uses it. Opening its other groups does not switch. Press + and choose a folder to make a project for it.')} />
        <span className="spacer" />
        <IconButton icon="expandAll" label={t('Expand all')} data-testid="project-expand-all" disabled={allOpen} onClick={() => all(true)} />
        <IconButton icon="collapseAll" label={t('Collapse all')} data-testid="project-collapse-all" disabled={allShut} onClick={() => all(false)} />
        <IconButton icon="plus" label={t('New project from a folder')} data-testid="project-new" disabled={!config.available} onClick={add} />
      </h4>
      <ul className="reach-list project-list" data-testid="project-list">
        {config.projects.map((p) => (
          <li key={p.id} className={`project-row${p.id === config.current ? ' on' : ''}`} data-open={isOpen(p.id) ? 'yes' : 'no'}>
            <IconButton
              icon={isOpen(p.id) ? 'chevronDown' : 'chevronRight'}
              className="project-fold"
              label={isOpen(p.id) ? t('Fold {name}', { name: nameOf(p) }) : t('Expand {name}', { name: nameOf(p) })}
              aria-expanded={isOpen(p.id)}
              data-testid="project-fold"
              onClick={() => setOpen(p.id, !isOpen(p.id))}
            />
            <button data-testid="project-item" aria-current={p.id === config.current} disabled={!config.available} onClick={() => setOpen(p.id, !isOpen(p.id))} title={folderOf(config, p)}>
              <Icon name={p.folder ? 'files' : 'notes'} />
              <span className="reach-text">
                <span className="reach-name">{nameOf(p)}</span>
                <span className="reach-detail">{folderOf(config, p)}</span>
              </span>
              {p.id !== config.current && (() => {
                // 다른 업무: 답하는 중이거나 보지 않은 답이 있으면 점으로 알린다
                const mine = threads.filter((x) => x.project === p.id && !x.done)
                const state = dotOf({ running: mine.some((x) => x.running), unread: mine.some((x) => x.unread) })
                return state === 'none' ? null : <span className={`term-dot ${state}`} data-testid="project-dot" data-state={state} />
              })()}
            </button>
            {/* 편 업무 아래: 쓰는 플러그인, MCP 서버, 대화들, 항상 허용한 동작. 업무를 바꾸는 것은 대화를 고르거나 새 대화를 열 때뿐(goThread) */}
            {isOpen(p.id) && (
              <div className="project-groups">
                <ProjectPluginList config={config} project={p.id} plugins={plugins} onError={onError} folded={shut(p.id, 'plugins')} onFold={() => toggleGroup(p.id, 'plugins')} />
                <ProjectMcpList config={config} project={p.id} plugins={projectPluginsOf(config, plugins, p.id)} onError={onError} folded={shut(p.id, 'mcp')} onFold={() => toggleGroup(p.id, 'mcp')} />
                {(() => {
                  const mine = threads.filter((x) => x.project === p.id)
                  const live = mine.filter((x) => !x.done)
                  const dot = dotOf({ running: live.some((x) => x.running), unread: live.some((x) => x.unread) })
                  return (
                    <div className="project-group" data-testid="project-threads">
                      <GroupLabel
                        label={t('Conversations')}
                        icon="chat"
                        count={live.length}
                        {...(dot !== 'none' ? { dot } : {})}
                        testid="project-threads"
                        folded={shut(p.id, 'threads')}
                        onFold={() => toggleGroup(p.id, 'threads')}
                        right={<IconButton icon="plus" label={t('New conversation')} data-testid="project-threads-new" onClick={() => goThread(p.id, config.current, () => cmd('agent.newThread', { project: p.id }), onError)} />}
                      />
                      {!shut(p.id, 'threads') && <ThreadList project={p.id} current={config.current} threads={mine} onError={onError} />}
                    </div>
                  )
                })()}
                <ProjectAllowedList project={p.id} allowed={allowed} folded={shut(p.id, 'allowed')} onFold={() => toggleGroup(p.id, 'allowed')} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </>
  )
}

/** ✨ 메뉴 맨 위: 이 메뉴에서 맡기는 일이 어느 업무로 도는지 */
/** 맡기기 메뉴 맨 위: 어느 업무로 일할지. 고르면 작업 탭에서 고른 것과 같이 지금 업무가 바뀐다 */
export function CurrentProjectLine() {
  const [config, setConfig] = useState<AiConfigView>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    cmd('ai.config', {}).then(
      (c) => live && setConfig(c),
      () => {},
    )
    return () => {
      live = false
    }
  }, [])
  if (!config?.projects.length) return null
  const current = config.projects.find((x) => x.id === config.current) ?? config.projects[0]
  const pick = (id: string) => {
    setFailed(false)
    void cmd('ai.setCurrent', { project: id }).then(setConfig, () => setFailed(true))
  }
  return (
    <label className="ai-menu-project faint" data-testid="ai-menu-project" data-tip={t('Changes the current project, the same as picking it in the Work tab')}>
      <span>{t('Project')}</span>
      <select data-testid="ai-menu-project-pick" value={current.id} onChange={(e) => pick(e.target.value)}>
        {config.projects.map((p) => (
          <option key={p.id} value={p.id}>
            {nameOf(p)}
          </option>
        ))}
      </select>
      {failed && <span className="ai-menu-project-fail">{t("Couldn't change it")}</span>}
    </label>
  )
}

/** 본문 위: 지금 업무와, 펼치면 그 업무의 지침과 AI 설정(CLAUDE.md·스킬·서브에이전트·명령·연결할 MCP 서버) */
export function ProjectPage({ config, onError }: { config: AiConfigView; onError(e: unknown): void }) {
  const p = config.projects.find((x) => x.id === config.current) ?? config.projects[0]
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState(false)
  // 다른 화면의 바로 가기(goto.tsx): 업무 칸을 펼치거나 업무 설정 창을 연다
  useEffect(() => {
    const panel = () => setOpen(true)
    const dialog = () => setSettings(true)
    window.addEventListener('krillspace:open-project-panel', panel)
    window.addEventListener('krillspace:open-project-settings', dialog)
    return () => (window.removeEventListener('krillspace:open-project-panel', panel), window.removeEventListener('krillspace:open-project-settings', dialog))
  }, [])
  return (
    <div className="project-page" data-testid="project-page">
      <div className="project-head">
        <Icon name={p.folder ? 'files' : 'notes'} />
        <strong data-testid="project-current">{nameOf(p)}</strong>
        <span className="faint">{folderOf(config, p)}</span>
        <span className="spacer" />
        <IconButton icon="edit" label={open ? t('Close') : t('Guidelines and AI settings')} data-testid="project-open" aria-pressed={open} className={open ? 'on' : undefined} onClick={() => setOpen(!open)} />
        <IconButton icon="settings" label={t('Project settings (name, folder, model, what it may do and use, memory, export)')} data-testid="project-settings" onClick={() => setSettings(true)} />
      </div>
      {open && (
        <div className="project-body">
          <Guidelines key={`${p.id}:${p.instructions}`} project={p} disabled={!config.available} onError={onError} />
          <ProjectFiles key={`f:${p.id}`} project={p} config={config} onError={onError} />
        </div>
      )}
      {settings && <ProjectDialog id={p.id} onClose={() => setSettings(false)} onError={onError} />}
    </div>
  )
}

function Guidelines({ project, disabled, onError }: { project: AiProject; disabled: boolean; onError(e: unknown): void }) {
  const [text, setText] = useState(project.instructions)
  const [busy, setBusy] = useState(false)
  const changed = text !== project.instructions
  const save = () => {
    setBusy(true)
    cmd('ai.saveProject', { id: project.id, instructions: text })
      .catch(onError)
      .finally(() => setBusy(false))
  }
  return (
    <div className="project-section">
      <h4>
        {project.id === 'default' ? t('My instructions (every project)') : t('Guidelines')}{' '}
        <Help text={project.id === 'default' ? t('Given to the agent in every project.') : t('Given to the agent with this project, after your instructions in the default project.')} />
      </h4>
      <textarea data-testid="project-guidelines" rows={3} value={text} disabled={disabled} placeholder={t('e.g. Answer in Korean. Prices are in won.')} onChange={(e) => setText(e.target.value)} />
      {changed && (
        <div className="dialog-row">
          <span className="spacer" />
          <IconButton icon="close" label={t('Cancel')} onClick={() => setText(project.instructions)} />
          <IconButton icon="check" label={t('Save')} data-testid="project-guidelines-save" disabled={busy || disabled} onClick={save} />
        </div>
      )}
    </div>
  )
}

type Kind = Exclude<FolderFileKind, 'claude'>
const KIND: Record<Kind, { title: () => string; help: () => string; key: 'skills' | 'agents' | 'commands' }> = {
  skill: { title: () => t('Skills'), help: () => t('A skill is a written guide for one kind of job. When a task matches the skill\'s "When to use it", the agent reads the guide by itself and follows it. Example: how to write the weekly report.'), key: 'skills' },
  agent: { title: () => t('Subagents'), help: () => t('A subagent is a helper that does one kind of job and has its own instructions. The agent hands that part of the work to it while working. Example: a reviewer that only checks code.'), key: 'agents' },
  command: { title: () => t('Slash commands'), help: () => t('A slash command is something you often ask for, saved under a name. Type /name to the agent in the terminal and the saved text is sent as your request. Example: save "Review the files I changed" as review, then just type /review.'), key: 'commands' },
}

/** 훅이 도는 때(사건)의 이름. 모르는 사건은 그 이름 그대로 */
const HOOK_WHEN: Record<string, () => string> = {
  PreToolUse: () => t('Before a tool runs'),
  PostToolUse: () => t('After a tool runs'),
  UserPromptSubmit: () => t('When a request is sent'),
  Stop: () => t('When the answer is done'),
  SubagentStop: () => t('When a subagent is done'),
  SessionStart: () => t('When a conversation starts'),
  SessionEnd: () => t('When a conversation ends'),
  Notification: () => t('When the agent notifies you'),
  PreCompact: () => t('Before the conversation is shortened'),
}
const hookWhen = (event: string): string => HOOK_WHEN[event]?.() ?? event

/** 어디의 것인가: own은 이 업무의 것(앱이 노트 폴더 안에 보관, 여기서 고친다), folder는 작업 폴더의 것(보기만. 고치면 이 업무의 사본이 생긴다) */
type Origin = 'own' | 'folder'
function Tag({ origin, every }: { origin: Origin; every?: boolean }) {
  return <span className={`project-tag ${origin}`}>{origin === 'folder' ? t('Work folder') : every ? t('Every project') : t('This project')}</span>
}

/**
 * 업무의 AI 설정: CLAUDE.md·스킬·서브에이전트·명령과 연결할 MCP 서버.
 * 여기서 만들거나 고친 것은 이 업무의 것으로 노트 폴더 안에 보관하고(ai.writeFile), 이 업무로 실행할 때 넣어 준다. 작업 폴더의 파일은 읽기만 한다.
 */
function ProjectFiles({ project, config, onError }: { project: AiProject; config: AiConfigView; onError(e: unknown): void }) {
  const pid = project.id
  const isDef = pid === 'default'
  const [data, setData] = useState<AiInspect | null>(null)
  const [edit, setEdit] = useState<{ kind: FolderUiKind; name?: string; origin?: Origin } | null>(null)
  const [adding, setAdding] = useState<Kind | 'mcp' | 'hooks' | null>(null)
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([])
  const load = () => void cmd('ai.projectFiles', { project: pid }).then(setData, onError)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [pid])
  useEffect(() => void cmd('connector.list', {}).then(setConnectors, () => setConnectors([])), [])
  if (!data) return null
  const own = data.own ?? { skills: [], agents: [], commands: [], mcp: [], hooks: [] }
  const editing = (kind: FolderUiKind, name?: string, origin?: Origin) => edit?.kind === kind && edit.name === name && edit.origin === origin
  const toggle = (kind: FolderUiKind, name?: string, origin?: Origin) => setEdit(editing(kind, name, origin) ? null : { kind, ...(name ? { name } : {}), ...(origin ? { origin } : {}) })
  // 이 업무의 서버 목록에서 하나를 뺀다: 목록을 읽어 그 항목만 지우고 다시 쓴다(그 사이에 바뀌었으면 쓰지 않는다)
  const removeMcp = (name: string) => {
    if (!window.confirm(t('Remove the MCP server "{name}" from this project?', { name }))) return
    void cmd('ai.readFile', { project: pid, kind: 'mcp' })
      .then((f) => {
        const text = mcpFileWith(f.text, name)
        if (text === undefined) throw Object.assign(new Error('AGENT-0029'), { code: 'AGENT-0029' })
        return cmd('ai.writeFile', { project: pid, kind: 'mcp', text, rev: f.rev })
      })
      .then(() => {
        setEdit(null)
        load()
      }, onError)
  }
  // 이 업무의 훅에서 하나를 뺀다(목록을 읽어 그 항목만 지우고 다시 쓴다)
  const removeHook = (h: HookEntry) => {
    if (!window.confirm(t('Remove this hook from this project?'))) return
    void cmd('ai.readFile', { project: pid, kind: 'hooks' })
      .then((f) => {
        const text = hooksFileWith(f.text, { remove: h })
        if (text === undefined) throw Object.assign(new Error('AGENT-0031'), { code: 'AGENT-0031' })
        return cmd('ai.writeFile', { project: pid, kind: 'hooks', text, rev: f.rev })
      })
      .then(() => {
        setEdit(null)
        load()
      }, onError)
  }
  const editor = (kind: FolderUiKind, name?: string, origin?: Origin) =>
    editing(kind, name, origin) && (
      <FileEditor
        project={pid}
        kind={kind}
        name={name}
        origin={origin}
        onClose={() => {
          setEdit(null)
          load()
        }}
        onError={onError}
      />
    )
  // 앱에 더한 서버: 고르지 않았으면 기본 업무를 따르고, 기본 업무도 고르지 않았으면 모두 쓴다
  const def = config.projects[0]
  const chosen = project.connectors ?? (isDef ? undefined : def?.connectors)
  const uses = (id: string) => !chosen || chosen.includes(id)
  const setConnectorsOf = (ids: string[] | null) => void cmd('ai.saveProject', { id: pid, connectors: ids }).catch(onError)
  const folderServers = data.mcp
  const folderUse = project.folderMcp !== false
  return (
    <div className="project-section" data-testid="project-files">
      <h4>
        {isDef ? t('AI settings for every project') : t('AI settings of this project')}{' '}
        <Help
          testid="project-files-help"
          text={`${t('What you make or change here is kept in Krillspace as this project\'s own (in a hidden place of the notes folder) and is given to the agent whenever it runs with this project. The files in the work folder are never changed.')} ${t('Things that are already in the work folder are shown with "Work folder": Claude Code reads them by itself. If you change one here, a copy is saved for this project and that copy is used.')}${isDef ? ` ${t('What is kept in the default project is given in every project.')}` : ''}`}
        />
        <span className="spacer" />
        {data.folder && <span className="faint project-folder-name">{t('Work folder: {folder}', { folder: data.folder })}</span>}
        <IconButton icon="external" label={t('Open the folder')} onClick={() => void cmd('ai.openFolder', { folder: project.folder ?? 'notes' }).catch(onError)} />
      </h4>
      <div className="project-group">
      <ul className="project-files">
        <li data-testid="project-claude-own">
          <span className="project-file-name">CLAUDE.md</span>
          <Tag origin="own" every={isDef} />
          <span className="faint project-file-desc">{own.claudeMd ? t('{n} characters', { n: own.claudeMd.chars }) : t('None yet')}</span>
          <Help text={t("Written for this project and added to the work folder's CLAUDE.md when the agent runs. Where the two differ, the agent is told to follow this one.")} />
          <IconButton icon={own.claudeMd ? 'edit' : 'plus'} label={own.claudeMd ? t('Edit') : t('Create')} data-testid="project-claude-edit" onClick={() => toggle('claude', undefined, 'own')} />
        </li>
        {editor('claude', undefined, 'own')}
        {data.claudeMd && (
          <li data-testid="project-claude-folder">
            <span className="project-file-name">CLAUDE.md</span>
            <Tag origin="folder" />
            <span className="faint project-file-desc">{t('{n} characters', { n: data.claudeMd.chars })}</span>
            <IconButton icon="eye" label={t('View')} data-testid="project-claude-view" onClick={() => toggle('claude', undefined, 'folder')} />
          </li>
        )}
        {editor('claude', undefined, 'folder')}
      </ul>
      {(Object.keys(KIND) as Kind[]).map((kind) => {
        const mine = own[KIND[kind].key]
        const taken = new Set(mine.map((x) => x.key ?? x.name))
        // 같은 이름이 이 업무에 있으면 작업 폴더의 것은 가려진다(이 업무의 것을 쓴다)
        const items = [...mine, ...data[KIND[kind].key].filter((x) => x.scope === 'project' && !taken.has(x.key ?? x.name))]
        return (
          <div key={kind} data-testid={`project-${kind}s`}>
            <h5>
              {KIND[kind].title()} <Help text={KIND[kind].help()} />
              <span className="spacer" />
              <IconButton icon="plus" label={t('Add')} data-testid={`project-${kind}-add`} onClick={() => setAdding(adding === kind ? null : kind)} />
            </h5>
            {adding === kind && (
              <NewFile
                kind={kind}
                taken={items.map((x) => x.key ?? x.name)}
                project={pid}
                onDone={(name) => {
                  setAdding(null)
                  load()
                  setEdit({ kind, name })
                }}
                onCancel={() => setAdding(null)}
                onError={onError}
              />
            )}
            {items.length === 0 && adding !== kind && <p className="faint project-none">{t('None yet')}</p>}
            <ul className="project-files">
              {items.map((x) => (
                <li key={`${x.scope}:${x.name}`} data-testid="project-file" data-origin={x.scope === 'own' ? 'own' : 'folder'}>
                  <span className="project-file-name">{x.name}</span>
                  <Tag origin={x.scope === 'own' ? 'own' : 'folder'} every={isDef} />
                  <span className="faint project-file-desc">{x.description ?? ''}</span>
                  {x.key ? (
                    <IconButton icon="edit" label={t('Edit')} data-testid="project-file-edit" onClick={() => toggle(kind, x.key)} />
                  ) : (
                    <span className="faint" title={t('Only names with lowercase letters, numbers and hyphens can be edited here.')}>
                      {t('View only')}
                    </span>
                  )}
                  {editor(kind, x.key)}
                </li>
              ))}
            </ul>
          </div>
        )
      })}
      </div>
      <div className="project-block" data-testid="project-mcp">
        <h4>
          {t('MCP servers to connect')}{' '}
          <Help testid="project-mcp-help" text={t('An MCP server gives the agent more tools, for example a database or an issue tracker. When the agent runs with this project, it is connected to the servers chosen below: the ones of this project, the ones of the work folder, and the ones added to the app.')} />
        </h4>
        <McpGuide where="project" />
        <div className="project-group">
        <h5>
          {isDef ? t('Servers for every project') : t("This project's servers")}{' '}
          <Help
            text={`${t("Servers you add here are kept in Krillspace as this project's own and connected whenever the agent runs with this project. The work folder's .mcp.json is not changed.")} ${t('Values written here, such as keys, are stored as plain text in the notes folder. Do not put secrets here if the notes folder is shared.')}`}
          />
          <span className="spacer" />
          <IconButton icon="plus" label={t('Add a server')} data-testid="project-mcp-add" onClick={() => setAdding(adding === 'mcp' ? null : 'mcp')} />
          <IconButton icon="edit" label={t('Edit the list as text')} data-testid="project-mcp-edit" aria-pressed={editing('mcp')} onClick={() => toggle('mcp')} />
        </h5>
        {adding === 'mcp' && (
          <NewMcp
            project={pid}
            taken={own.mcp.map((x) => x.name)}
            onDone={() => {
              setAdding(null)
              setEdit(null)
              load()
            }}
            onCancel={() => setAdding(null)}
            onError={onError}
          />
        )}
        {own.mcp.length === 0 && adding !== 'mcp' && <p className="faint project-none">{t('None yet')}</p>}
        <ul className="project-files">
          {own.mcp.map((x) => (
            <li key={x.name} data-testid="project-mcp-item">
              <span className="project-file-name">{x.name}</span>
              <span className="faint project-file-desc">{x.description ?? ''}</span>
              <IconButton icon="trash" label={t('Remove')} data-testid="project-mcp-remove" onClick={() => removeMcp(x.name)} />
            </li>
          ))}
          {editor('mcp')}
        </ul>
        <div data-testid="project-mcp-folder">
          <h5>
            {t('Servers of the work folder')}{' '}
            <Help text={t("Servers written in the work folder's .mcp.json and in your own Claude Code settings. Claude Code connects to them by itself when it runs in that folder, and the agent may use their tools without asking. They are only shown here; change them in those files.")} />
          </h5>
          {!isDef && project.folder && (
            <label className="check">
              <input type="checkbox" data-testid="project-mcp-folder-use" checked={folderUse} onChange={(e) => void cmd('ai.saveProject', { id: pid, folderMcp: e.target.checked }).catch(onError)} />
              {t('Connect to these servers in this project')}{' '}
              <Help text={t('Turn this off for a folder you got from someone else, or when you do not know what its servers do. Then tasks in this project connect only to the servers of this project and of the app. A claude you start yourself in the terminal still reads the folder as usual.')} />
            </label>
          )}
          {folderServers.length === 0 && <p className="faint project-none">{t('None yet')}</p>}
          <ul className={`project-files${folderUse ? '' : ' off'}`}>
            {folderServers.map((x) => (
              <li key={`${x.scope}:${x.name}`} data-testid="project-mcp-folder-item">
                <span className="project-file-name">{x.name}</span>
                <span className="project-tag folder">{x.scope === 'project' ? t('Work folder') : t('My Claude Code settings')}</span>
                <span className="faint project-file-desc">{x.description ?? ''}</span>
              </li>
            ))}
          </ul>
        </div>
        <div data-testid="project-mcp-app">
          <h5>
            {t('Servers added to the app')}{' '}
            <Help text={t('Servers you added in Settings > MCP servers. The app keeps them connected and hands their tools to the agent. Tick the ones this project may use.')} />
            <span className="faint project-mcp-now">{project.connectors ? '' : isDef || !def?.connectors ? t('(now: all of them)') : t('(now: same as the default project)')}</span>
            <span className="spacer" />
            {project.connectors && <IconButton icon="reset" label={isDef ? t('Use all of them again') : t('Follow the default project again')} data-testid="project-mcp-app-reset" onClick={() => setConnectorsOf(null)} />}
          </h5>
          {connectors.length === 0 && (
            <p className="faint project-none">
              {t('None yet. Add them in Settings > MCP servers.')}
              <GoLink label={GO_MCP()} onClick={() => openSettings('connectors')} />
            </p>
          )}
          <ul className="project-files">
            {connectors.map((x) => (
              <li key={x.id}>
                <label className="check">
                  <input
                    type="checkbox"
                    data-testid="project-mcp-app-item"
                    checked={uses(x.id)}
                    onChange={(e) => {
                      const now = connectors.filter((y) => uses(y.id)).map((y) => y.id)
                      setConnectorsOf(e.target.checked ? [...now, x.id] : now.filter((y) => y !== x.id))
                    }}
                  />
                  <span className="project-file-name">{x.name}</span>
                </label>
                <span className="faint project-file-desc">{x.enabled ? '' : <GoLink label={t('Turned off in Settings')} onClick={() => openSettings('connectors')} />}</span>
              </li>
            ))}
          </ul>
        </div>
        </div>
      </div>
      <div className="project-block" data-testid="project-hooks">
        <h4>
          {t('Hooks')}{' '}
          <Help
            testid="project-hooks-help"
            text={`${t('A hook is a command that runs on this computer by itself at a set moment while the agent works: for example, tidy a file after the agent edits it, or stop a command you never want run. The command gets the details of the moment as JSON on its input; before a tool runs, a command that ends with code 2 stops that tool.')} ${t('They run whether Claude Code or Codex does the task.')}`}
          />
        </h4>
        <div className="project-group">
          <h5>
            {isDef ? t('Hooks for every project') : t("This project's hooks")}{' '}
            <Help text={`${t("Hooks you add here are kept in Krillspace as this project's own and go in whenever Claude Code runs with this project. The work folder's settings are not changed.")} ${t('They run any command you write, with your permissions. Add only commands you understand, and check hooks you get from someone else before turning them on.')}`} />
            <span className="spacer" />
            <IconButton icon="plus" label={t('Add a hook')} data-testid="project-hook-add" onClick={() => setAdding(adding === 'hooks' ? null : 'hooks')} />
            <IconButton icon="edit" label={t('Edit the hooks as text')} data-testid="project-hooks-edit" aria-pressed={editing('hooks')} onClick={() => toggle('hooks')} />
          </h5>
          {adding === 'hooks' && (
            <NewHook
              project={pid}
              onDone={() => {
                setAdding(null)
                setEdit(null)
                load()
              }}
              onCancel={() => setAdding(null)}
              onError={onError}
            />
          )}
          {own.hooks.length === 0 && adding !== 'hooks' && <p className="faint project-none">{t('None yet')}</p>}
          <ul className="project-files">
            {own.hooks.map((h, i) => (
              <li key={`${i}:${h.event}:${h.command}`} data-testid="project-hook-item">
                <span className="project-file-name">{hookWhen(h.event)}</span>
                {h.matcher && <span className="project-tag own">{h.matcher}</span>}
                <code className="faint project-file-desc project-hook-command">{h.command}</code>
                <IconButton icon="trash" label={t('Remove')} data-testid="project-hook-remove" onClick={() => removeHook(h)} />
              </li>
            ))}
            {editor('hooks')}
          </ul>
          <div data-testid="project-hooks-folder">
            <h5>
              {t('Hooks of the work folder')}{' '}
              <Help text={t("Hooks written in the work folder's .claude/settings.json and in your own Claude Code settings. Claude Code runs them by itself in that folder. They are only shown here; change them in those files.")} />
            </h5>
            {data.hooks.length === 0 && <p className="faint project-none">{t('None yet')}</p>}
            <ul className="project-files">
              {data.hooks.map((x) => (
                <li key={`${x.scope}:${x.event}`} data-testid="project-hooks-folder-item">
                  <span className="project-file-name">{hookWhen(x.event)}</span>
                  <span className="project-tag folder">{x.scope === 'project' ? t('Work folder') : t('My Claude Code settings')}</span>
                  <span className="faint project-file-desc">{t('{n} hooks', { n: x.count })}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
      {data.plugins?.length ? <PluginAi plugins={data.plugins} /> : null}
    </div>
  )
}

/** 새 훅: 언제(사건), 어느 도구에(도구 사건만), 무슨 명령을 돌릴지 적으면 이 업무의 훅에 더한다. 시간 제한 같은 나머지는 글로 고쳐 넣는다 */
function NewHook({ project, onDone, onCancel, onError }: { project: string; onDone(): void; onCancel(): void; onError(e: unknown): void }) {
  const [event, setEvent] = useState<string>('PreToolUse')
  const [matcher, setMatcher] = useState('')
  const [command, setCommand] = useState('')
  const [busy, setBusy] = useState(false)
  const tool = HOOK_TOOL_EVENTS.includes(event)
  const line = command.trim()
  const add = () => {
    if (!line) return
    setBusy(true)
    cmd('ai.readFile', { project, kind: 'hooks' })
      .then((f) => {
        const text = hooksFileWith(f.exists ? f.text : HOOKS_FILE_TEMPLATE, { add: { event, ...(tool && matcher.trim() ? { matcher: matcher.trim() } : {}), command: line } })
        if (text === undefined) throw Object.assign(new Error('AGENT-0031'), { code: 'AGENT-0031' })
        return cmd('ai.writeFile', { project, kind: 'hooks', text, rev: f.rev })
      })
      .then(onDone, onError)
      .finally(() => setBusy(false))
  }
  return (
    <div className="ai-edit project-new" data-testid="project-new-hook">
      <div className="dialog-row">
        <label htmlFor="project-hook-event">{t('When')}</label>
        <select id="project-hook-event" data-testid="project-hook-event" value={event} onChange={(e) => setEvent(e.target.value)}>
          {HOOK_EVENTS.map((x) => (
            <option key={x} value={x}>
              {hookWhen(x)}
            </option>
          ))}
        </select>
      </div>
      {tool && (
        <div className="dialog-row">
          <label htmlFor="project-hook-matcher">{t('Which tools')}</label>
          <input id="project-hook-matcher" data-testid="project-hook-matcher" value={matcher} placeholder="Bash, Edit|Write" spellCheck={false} onChange={(e) => setMatcher(e.target.value)} />
          <Help text={t('The name of the tool, such as Bash (running commands) or Edit|Write (changing files). Separate several with |. Leave it empty for every tool.')} />
        </div>
      )}
      <div className="dialog-row">
        <label htmlFor="project-hook-command">{t('Command')}</label>
        <input id="project-hook-command" data-testid="project-hook-command" value={command} maxLength={MAX_HOOK_COMMAND} placeholder={t('e.g. npx prettier --write .')} spellCheck={false} onChange={(e) => setCommand(e.target.value)} />
        <Help text={t('The command runs in the folder the agent works in. To give it more time or more settings, edit the hooks as text after adding.')} />
      </div>
      <div className="dialog-row">
        <span className="spacer" />
        <IconButton icon="close" label={t('Cancel')} onClick={onCancel} />
        <IconButton icon="check" label={t('Add')} data-testid="project-hook-save" disabled={busy || !line} onClick={add} />
      </div>
    </div>
  )
}

/** 이 업무가 쓰는 플러그인이 더하는 것(읽기만): 업무 > 플러그인에서 그 플러그인을 빼면 함께 빠진다 */
function PluginAi({ plugins }: { plugins: NonNullable<AiInspect['plugins']> }) {
  const line = (x: { name: string; description?: string }, kind: string) => (
    <li key={`${kind}:${x.name}`} data-testid="project-plugin-item">
      <span className="project-file-name">{x.name}</span>
      <span className="project-tag plugin">{kind}</span>
      <span className="faint project-file-desc">{x.description ?? ''}</span>
    </li>
  )
  return (
    <div className="project-block" data-testid="project-plugin-ai">
      <h4>
        {t('Added by plugins')}{' '}
        <Help text={t('Plugins this project uses can add guidelines, skills, subagents, commands, MCP servers and hooks. They go into every run of this project. Remove the plugin from the project to stop them.')} />
      </h4>
      {plugins.map((p) => (
        <div key={p.id} data-testid="project-plugin-ai-one">
          <h5>{p.name}</h5>
          <ul className="project-files">
            {p.instructions && line({ name: t('Guidelines'), description: p.instructions.preview.replace(/\s+/g, ' ').slice(0, 120) }, t('Guidelines'))}
            {p.skills.map((x) => line({ ...x, name: `${p.id}:${x.name}` }, t('Skill')))}
            {p.agents.map((x) => line({ ...x, name: `${p.id}:${x.name}` }, t('Subagent')))}
            {p.commands.map((x) => line({ ...x, name: `/${p.id}:${x.name}` }, t('Command')))}
            {p.mcp.map((x) => line(x, t('MCP server')))}
            {(p.hooks ?? []).map((h, i) => (
              <li key={`hook:${i}`} data-testid="project-plugin-item">
                <span className="project-file-name">{hookWhen(h.event)}{h.matcher ? ` · ${h.matcher}` : ''}</span>
                <span className="project-tag plugin">{t('Hook')}</span>
                <span className="faint project-file-desc mono">{h.command.slice(0, 160)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

/** 새 MCP 서버: 이름과 한 줄(실행할 명령 또는 주소)을 적으면 이 업무의 서버 목록에 더한다. 환경 변수 같은 나머지는 목록을 글로 고쳐 넣는다 */
function NewMcp({ project, taken, onDone, onCancel, onError }: { project: string; taken: string[]; onDone(): void; onCancel(): void; onError(e: unknown): void }) {
  const [name, setName] = useState('')
  const [line, setLine] = useState('')
  const [busy, setBusy] = useState(false)
  const bad = name !== '' && !MCP_SERVER_NAME.test(name)
  const dup = taken.includes(name)
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const base = mcpServerOf(line)
  // 주소로 붙는 서버의 키는 헤더로, 명령으로 띄우는 서버의 키는 환경 변수로 넘긴다
  const http = !!base && 'url' in base
  const k = key.trim()
  const v = value.trim()
  const pairBad = (k !== '') !== (v !== '') || (k !== '' && !/^[A-Za-z0-9_-]+$/.test(k))
  const server = base && k && v ? { ...base, [http ? 'headers' : 'env']: { [k]: v } } : base
  const add = () => {
    if (!server || pairBad) return
    setBusy(true)
    cmd('ai.readFile', { project, kind: 'mcp' })
      .then((f) => {
        const text = mcpFileWith(f.exists ? f.text : MCP_FILE_TEMPLATE, name, server)
        if (text === undefined) throw Object.assign(new Error('AGENT-0029'), { code: 'AGENT-0029' })
        return cmd('ai.writeFile', { project, kind: 'mcp', text, rev: f.rev })
      })
      .then(onDone, onError)
      .finally(() => setBusy(false))
  }
  return (
    <div className="ai-edit project-new" data-testid="project-new-mcp">
      <div className="dialog-row">
        <label htmlFor="project-mcp-name">{t('Name')}</label>
        <input id="project-mcp-name" data-testid="project-mcp-name" value={name} placeholder="github" onChange={(e) => setName(e.target.value)} />
      </div>
      {bad && <p className="agent-error">{t('Use letters, numbers, hyphens and underscores.')}</p>}
      {dup && <p className="agent-error">{t('That name is already used.')}</p>}
      <div className="dialog-row">
        <label htmlFor="project-mcp-line">{t('Command or address')}</label>
        <input id="project-mcp-line" data-testid="project-mcp-line" value={line} placeholder={t('https://… or npx -y package-name')} spellCheck={false} onChange={(e) => setLine(e.target.value)} />
        <Help text={t("Paste what the service's help pages give you: the address of a remote server (https://…), or the whole command that starts the server on this computer (it begins with npx or uvx, followed by a package name). To add environment variables or headers, edit the list as text after adding.")} />
      </div>
      <div className="dialog-row">
        <label htmlFor="project-mcp-key">{t('Key (if needed)')}</label>
        <input id="project-mcp-key" data-testid="project-mcp-key" value={key} placeholder={http ? 'Authorization' : 'API_KEY'} spellCheck={false} onChange={(e) => setKey(e.target.value)} />
        <input data-testid="project-mcp-key-value" type="password" value={value} placeholder={http ? 'Bearer …' : t('Value')} spellCheck={false} autoComplete="off" onChange={(e) => setValue(e.target.value)} />
        <Help
          testid="project-mcp-key-help"
          text={`${t('Fill this in only when the service gave you a key (API key, token). Left: the name the help pages of the service show. Right: the key.')} ${t('For an address it is sent as a header: most services want the name Authorization and the value "Bearer " followed by the key. For a command it is passed as an environment variable.')} ${t('It is stored as plain text in the notes folder. To keep a key locked on this device, add the server in Settings > MCP servers instead.')}`}
        />
      </div>
      {pairBad && <p className="agent-error">{t('Write both the name and the value of the key. The name takes letters, numbers, hyphens and underscores.')}</p>}
      <div className="dialog-row">
        <span className="spacer" />
        <IconButton icon="close" label={t('Cancel')} onClick={onCancel} />
        <IconButton icon="check" label={t('Add')} data-testid="project-mcp-save" disabled={busy || !name || bad || dup || !server || pairBad} onClick={add} />
      </div>
    </div>
  )
}

/** 새 스킬·서브에이전트·명령: 이름과 언제 쓸지 적으면 처음 글을 넣어 이 업무의 것으로 만든다 */
function NewFile({ kind, taken, project, onDone, onCancel, onError }: { kind: Kind; taken: string[]; project: string; onDone(name: string): void; onCancel(): void; onError(e: unknown): void }) {
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [busy, setBusy] = useState(false)
  const bad = name !== '' && !FOLDER_FILE_NAME.test(name)
  const dup = taken.includes(name)
  const make = () => {
    setBusy(true)
    const body = kind === 'command' ? t('Write what the agent should do when you type this command.') : t('Write the instructions here.')
    cmd('ai.writeFile', { project, kind, name, text: folderFileTemplate(kind, name, desc, body), rev: '' })
      .then(() => onDone(name), onError)
      .finally(() => setBusy(false))
  }
  return (
    <div className="ai-edit project-new" data-testid="project-new-file">
      <div className="dialog-row">
        <label htmlFor="project-new-name">{t('Name')}</label>
        <input id="project-new-name" data-testid="project-new-name" value={name} placeholder="shop-copy" onChange={(e) => setName(e.target.value.toLowerCase())} />
      </div>
      {bad && <p className="agent-error">{t('Use lowercase letters, numbers and hyphens.')}</p>}
      {dup && <p className="agent-error">{t('That name is already used.')}</p>}
      <div className="dialog-row">
        <label htmlFor="project-new-desc">{kind === 'command' ? t('What it does') : t('When to use it')}</label>
        <input id="project-new-desc" data-testid="project-new-desc" value={desc} placeholder={kind === 'skill' ? t('e.g. When writing product descriptions') : ''} onChange={(e) => setDesc(e.target.value)} />
      </div>
      <div className="dialog-row">
        <span className="spacer" />
        <IconButton icon="close" label={t('Cancel')} onClick={onCancel} />
        <IconButton icon="check" label={t('Create')} data-testid="project-new-save" disabled={busy || !name || bad || dup || !desc.trim()} onClick={make} />
      </div>
    </div>
  )
}

/**
 * 설정 파일 하나를 읽어 고친다. 저장하면 이 업무의 것으로 보관한다: 작업 폴더의 것을 열었으면 이 업무의 사본이 생긴다(작업 폴더의 파일은 그대로).
 * 작업 폴더의 CLAUDE.md는 보기만 한다(이 업무의 CLAUDE.md가 거기에 더해진다). 연 뒤 밖에서 바뀌었으면 저장하지 않는다(AGENT-0013): 다시 읽기로 최신을 본다.
 */
function FileEditor({ project, kind, name, origin, onClose, onError }: { project: string; kind: FolderUiKind; name?: string; origin?: Origin; onClose(): void; onError(e: unknown): void }) {
  const [file, setFile] = useState<FolderFile | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const read = () =>
    void cmd('ai.readFile', { project, kind, ...(name ? { name } : {}), ...(origin ? { origin } : {}) }).then((f) => {
      setFile(f)
      // 아직 없는 서버 목록은 빈 목록에서 시작한다
      setText(kind === 'mcp' && !f.exists ? MCP_FILE_TEMPLATE : kind === 'hooks' && !f.exists ? HOOKS_FILE_TEMPLATE : f.text)
    }, onError)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(read, [project, kind, name, origin])
  if (!file) return null
  const fromFolder = file.exists && file.origin === 'folder'
  const viewOnly = kind === 'claude' && origin === 'folder'
  const fileName = kind === 'mcp' ? t('MCP server list') : kind === 'hooks' ? t('Hooks') : (name ?? 'CLAUDE.md')
  // 서버 목록은 틀린 글을 쓰면 서버를 하나도 읽지 못한다: 저장하기 전에 알린다(메인도 본다: AGENT-0029)
  const problem = kind === 'mcp' ? mcpFileProblem(text) : kind === 'hooks' ? hooksFileProblem(text) : undefined
  const save = () => {
    setBusy(true)
    cmd('ai.writeFile', { project, kind, ...(name ? { name } : {}), text, rev: file.rev })
      .then(onClose, onError)
      .finally(() => setBusy(false))
  }
  const trash = () => {
    if (!window.confirm(t('Move "{name}" to the trash?', { name: fileName }))) return
    cmd('ai.trashFile', { project, kind, ...(name ? { name } : {}), rev: file.rev }).then(onClose, onError)
  }
  return (
    <div className="ai-edit project-editor" data-testid="project-file-editor">
      {fromFolder && (
        <p className="faint" data-testid="project-file-from-folder">
          {viewOnly
            ? t("This is the work folder's CLAUDE.md. Claude Code reads it by itself, so it is only shown here. Write what to add or do differently in this project's CLAUDE.md above.")
            : t("This one is in the work folder. If you save, a copy is kept for this project in Krillspace and that copy is used; the file in the work folder stays as it is.")}
        </p>
      )}
      <textarea data-testid="project-file-text" rows={12} value={text} spellCheck={false} readOnly={viewOnly} onChange={(e) => setText(e.target.value)} />
      {problem && (
        <p className="agent-error" data-testid="project-file-problem">
          {problem === 'json'
            ? t('This is not valid JSON yet. Check the commas, quotes and brackets.')
            : kind === 'hooks'
              ? problem === 'many'
                ? t('A project can have up to 100 hooks.')
                : t('It must be shaped like { "hooks": { "PreToolUse": [ { "matcher": "Bash", "hooks": [ { "type": "command", "command": "…" } ] } ] } }.')
              : t('It must be shaped like { "mcpServers": { "name": { … } } }.')}
        </p>
      )}
      <div className="dialog-row">
        {file.exists && !fromFolder && <IconButton icon="trash" label={t('Move to the trash')} data-testid="project-file-trash" onClick={trash} />}
        <IconButton icon="reset" label={t('Read it again')} onClick={read} />
        <span className="spacer" />
        <IconButton icon="close" label={t('Close')} onClick={onClose} />
        {!viewOnly && <IconButton icon="check" label={fromFolder ? t("Save as this project's own") : t('Save')} data-testid="project-file-save" disabled={busy || !!problem || (file.exists && !fromFolder && text === file.text)} onClick={save} />}
      </div>
    </div>
  )
}
