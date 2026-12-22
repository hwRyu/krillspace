// AI 설정 화면들: 업무 설정 창(지침·프롬프트·작업 폴더·모델·쓸 기능·MCP 서버·기억. AI 탭 업무 칸의 설정 단추), 기본 요청(설정 > AI),
// 팀이 나눠 쓰는 지시문·프롬프트(워크스페이스 설정, 채널 설정), 폴더의 에이전트 설정 보기, AI 기록(작업 탭).
// 경로는 화면에 오지 않는다: 폴더는 ID와 이름으로만 가리킨다.

import { useCallback, useEffect, useState } from 'react'
import { AI_COPY_GUARDED, type AiAccess, type AiBuiltinId, type AiConfigView, type AiCopyPart, type AiImportPick, type AiImportMissing, type AiCopyResult, type AiFileScope, type AiHistoryItem, type AiInspect, type AiProject, type AiSharedLayer } from '../../shared/api'
import { AI_TOOL_GROUPS, AI_TOOL_GROUP_LABEL, type AiToolPolicy } from '../../shared/aitools'
import { t } from '../../shared/i18n'
import { BUILTIN_VARS, askAgent, builtinDefault, promptRequest } from './agentAsk'
import { bridge, cmd } from './api'
import { undoChange, useAiChanges } from './AiChanges'
import { Help, IconButton } from './Icon'
import { commandTitle } from './Palette'
import { GoLink } from './goto'

export interface PromptLike {
  id?: string
  name: string
  text: string
  mode: 'question' | 'task'
}

const ACCESS_LABEL: Record<AiAccess, () => string> = {
  app: () => t('App tools only (notes, chat, tasks, calendar)'),
  read: () => t('App tools + read files in the folder'),
  edit: () => t('App tools + read and edit files in the folder'),
  full: () => t('App tools + edit files + run commands'),
}

const BUILTIN_LABEL: Record<AiBuiltinId, () => string> = {
  missed: () => t('Summarize what I missed (chat channel)'),
  prep: () => t('Prepare for an event (calendar)'),
  follow: () => t('Follow up on an event (calendar)'),
  question: () => t('Ask a question (command palette)'),
  brief: () => t('Brief me on today (work tab)'),
}

/** AI 설정을 읽고, 바뀌면(다른 창에서 바꿨거나 저장했다) 다시 읽는다 */
export function useAiConfig(onError: (e: unknown) => void): [AiConfigView | null, (v: AiConfigView) => void, () => void] {
  const [c, setC] = useState<AiConfigView | null>(null)
  const load = useCallback(() => void cmd('ai.config', {}).then(setC, onError), [onError])
  useEffect(() => {
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'ai.changed' && e.what === 'config') load()
    })
  }, [load])
  return [c, setC, load]
}

/** 프롬프트 목록과 고치는 칸. editable이 아니면 읽기만 */
export function PromptList({ prompts, editable, onSave, onRemove, onRun, testid }: { prompts: PromptLike[]; editable: boolean; onSave(p: PromptLike): Promise<unknown>; onRemove(id: string): Promise<unknown>; onRun?(p: PromptLike): void; testid: string }) {
  const [edit, setEdit] = useState<PromptLike | null>(null)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (!edit) return
    setBusy(true)
    try {
      await onSave(edit)
      setEdit(null)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div data-testid={testid}>
      {prompts.length === 0 && !edit && <p className="faint">{t('No prompts yet.')}</p>}
      <ul className="ai-list">
        {prompts.map((x) => (
          <li key={x.id ?? x.name} data-testid={`${testid}-item`}>
            <span className="ai-name" title={x.text}>
              {x.name}
            </span>
            <span className="spacer" />
            {onRun && <IconButton icon="agent" label={t('Run this prompt')} data-testid={`${testid}-run`} onClick={() => onRun(x)} />}
            {editable && <IconButton icon="edit" label={t('Edit')} data-testid={`${testid}-edit`} onClick={() => setEdit({ ...x })} />}
            {editable && x.id && <IconButton icon="trash" label={t('Remove')} data-testid={`${testid}-remove`} onClick={() => window.confirm(t('Delete the prompt "{name}"?', { name: x.name })) && void onRemove(x.id!)} />}
          </li>
        ))}
      </ul>
      {editable && !edit && <IconButton icon="plus" label={t('Add a prompt')} data-testid={`${testid}-add`} onClick={() => setEdit({ name: '', text: '', mode: 'task' })} />}
      {edit && (
        <div className="ai-edit" data-testid={`${testid}-editor`}>
          <div className="dialog-row">
            <input data-testid={`${testid}-name`} placeholder={t('Name')} value={edit.name} maxLength={80} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          </div>
          <textarea data-testid={`${testid}-text`} rows={5} maxLength={4000} placeholder={t('What should the agent do? You can use {today} and {channel}.')} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
          <div className="dialog-row">
            <span className="spacer" />
            <IconButton icon="close" label={t('Cancel')} onClick={() => setEdit(null)} />
            <IconButton icon="check" label={t('Save')} data-testid={`${testid}-save`} disabled={busy || !edit.name.trim() || !edit.text.trim()} onClick={() => void save()} />
          </div>
        </div>
      )}
    </div>
  )
}

/** 폴더의 Claude Code 설정(읽기만): CLAUDE.md, 스킬, 서브에이전트, 명령, 훅, MCP 서버 */
export function AiInspectView({ data }: { data: AiInspect }) {
  const scope = (s: AiFileScope) => (s === 'project' ? t('project') : s === 'own' ? t('This project') : s === 'plugin' ? t('Plugin') : t('user'))
  const group = (title: string, items: { name: string; description?: string; scope: AiFileScope }[], testid: string) => (
    <div className="ai-inspect-group" data-testid={testid}>
      <strong>
        {title} <span className="faint">{items.length}</span>
      </strong>
      {items.length > 0 && (
        <ul>
          {items.map((x) => (
            <li key={`${x.scope}:${x.name}`}>
              {x.name} <span className="faint">· {scope(x.scope)}</span>
              {x.description && <span className="faint"> — {x.description}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
  return (
    <div className="ai-inspect" data-testid="ai-inspect">
      <p className="faint">{t('Claude Code reads these by itself when it runs in "{folder}". Edit CLAUDE.md, skills, subagents, commands and MCP servers from the project box in the AI tab.', { folder: data.folder })}</p>
      <div className="ai-inspect-group">
        <strong>CLAUDE.md</strong>
        {data.claudeMd ? <pre className="ai-pre">{data.claudeMd.preview}</pre> : <span className="faint"> {t('None in this folder')}</span>}
      </div>
      {group(t('Skills'), data.skills, 'ai-inspect-skills')}
      {group(t('Subagents'), data.agents, 'ai-inspect-agents')}
      {group(t('Slash commands'), data.commands, 'ai-inspect-commands')}
      {group(
        t('Hooks'),
        data.hooks.map((h) => ({ name: h.event, description: t('{n} hooks', { n: h.count }), scope: h.scope })),
        'ai-inspect-hooks',
      )}
      {group(
        t('MCP servers'),
        data.mcp.map((m) => ({ name: m.name, scope: m.scope })),
        'ai-inspect-mcp',
      )}
      <p className="faint">{t('Permission rules: {allow} allowed, {deny} denied', { allow: data.permissions.allow, deny: data.permissions.deny })}</p>
    </div>
  )
}

/** 업무를 고치는 동안의 값 */
interface ProjectDraft {
  id?: string
  name: string
  instructions: string
  folder?: string
  model: string
  access: AiAccess
  tools: AiProject['tools']
  memory: boolean
}

const POLICY_LABEL: Record<AiToolPolicy, () => string> = {
  ask: () => t('Read freely, ask before changes'),
  askAll: () => t('Ask every time'),
  read: () => t('Read only'),
  off: () => t('Do not allow'),
}

const draftOf = (p: AiProject): ProjectDraft => ({ id: p.id, name: p.name, instructions: p.instructions, folder: p.folder, model: p.model ?? '', access: p.access, tools: { ...p.tools }, memory: !!p.memory })

/** 업무 하나를 고치는 칸. 기본 업무는 이름·폴더가 없고, 지침은 "내 지시문"(모든 업무에 붙는다), 쓸 기능은 다른 업무의 바탕이다 */
function ProjectEditor({ c, draft, setDraft, onSaved, onDone, onCancel, onError }: { c: AiConfigView; draft: ProjectDraft; setDraft(d: ProjectDraft): void; onSaved(): void; onDone(): void; onCancel(): void; onError(e: unknown): void }) {
  const [inspect, setInspect] = useState<AiInspect | null>(null)
  const [busy, setBusy] = useState(false)
  const isDef = draft.id === 'default'
  const def = c.projects[0]
  const saved = draft.id ? c.projects.find((x) => x.id === draft.id) : undefined
  const save = async () => {
    setBusy(true)
    try {
      await cmd('ai.saveProject', {
        ...(draft.id ? { id: draft.id } : {}),
        ...(isDef ? {} : { name: draft.name, folder: draft.folder ?? null, tools: draft.tools }),
        model: draft.model.trim() || null,
        access: draft.access,
        memory: draft.memory,
      })
      // 기본 업무의 쓸 기능은 앱 설정에 있다
      if (isDef) for (const g of AI_TOOL_GROUPS) if (draft.tools[g] && draft.tools[g] !== def.tools[g]) await cmd('settings.setAiTool', { group: g, policy: draft.tools[g]! })
      onSaved()
      onDone()
    } catch (e) {
      onError(e)
    } finally {
      setBusy(false)
    }
  }
  const showInspect = () => (inspect ? setInspect(null) : cmd('ai.inspect', { folder: draft.folder ?? 'notes' }).then(setInspect, onError))
  return (
    <div className="ai-edit ai-project-editor" data-testid="ai-project-editor">
      {!isDef && (
        <div className="dialog-row">
          <input data-testid="ai-project-name" placeholder={t('Project name')} maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </div>
      )}

      {/* 지침은 ✏️ "지침과 AI 설정" 칸에서만 고친다(여기서 저장할 때 그쪽에서 고친 것을 덮지 않도록 보내지도 않는다) */}

      {saved && (
        <>
          <h4>
            {t('Prompts')} <Help text={t('Requests you use often for this project. Run them from the work tab or the command palette.')} />
          </h4>
          <PromptList
            testid={isDef ? 'ai-prompts' : 'ai-project-prompts'}
            prompts={saved.prompts}
            editable={c.available}
            onSave={(x) => cmd('ai.savePrompt', { project: saved.id, ...(x.id ? { id: x.id } : {}), name: x.name, text: x.text, mode: x.mode }).then(onSaved, onError)}
            onRemove={(id) => cmd('ai.removePrompt', { project: saved.id, id }).then(onSaved, onError)}
          />
        </>
      )}

      <h4>
        {t('Where and how it runs')} <Help text={t('The folder the agent works in (with its own CLAUDE.md, skills and .claude settings), the model, and what it may do there on its own. Changes to notes and chat always ask you first.')} />
      </h4>
      {!isDef && (
        <div className="dialog-row">
          <label htmlFor="ai-project-folder">{t('Work folder')}</label>
          <select id="ai-project-folder" data-testid="ai-project-folder" value={draft.folder ?? ''} onChange={(e) => (setInspect(null), setDraft({ ...draft, folder: e.target.value || undefined }))}>
            <option value="">{t('Notes folder')}</option>
            {c.folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
                {f.exists ? '' : ` (${t('Folder not found')})`}
              </option>
            ))}
          </select>
          <IconButton icon="folderPlus" label={t('Choose a folder')} data-testid="ai-project-folder-add" disabled={!c.available} onClick={() => void cmd('ai.addFolder', {}).then((f) => f && (onSaved(), setDraft({ ...draft, folder: f.id })), onError)} />
          <IconButton icon="eye" label={t('Agent settings in this folder (skills, CLAUDE.md)')} data-testid="ai-project-inspect" onClick={() => void showInspect()} />
          {draft.folder && <IconButton icon="folderOpen" label={t('Open the folder')} onClick={() => void cmd('ai.openFolder', { folder: draft.folder! }).catch(onError)} />}
        </div>
      )}
      {isDef && (
        <div className="dialog-row">
          <span className="faint">{t('Works in the notes folder. Give a project its own folder to work on code or documents elsewhere.')}</span>
          <span className="spacer" />
          <IconButton icon="eye" label={t('Agent settings in this folder (skills, CLAUDE.md)')} data-testid="ai-project-inspect" onClick={() => void showInspect()} />
        </div>
      )}
      {inspect && <AiInspectView data={inspect} />}
      <div className="dialog-row">
        <label htmlFor="ai-project-model">{t('Model')}</label>
        <input id="ai-project-model" data-testid="ai-project-model" placeholder={t('Empty: the agent default')} maxLength={80} value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} />
      </div>
      <div className="dialog-row">
        <label htmlFor="ai-project-access">{t('On its own')}</label>
        <select id="ai-project-access" data-testid="ai-project-access" value={draft.access} onChange={(e) => setDraft({ ...draft, access: e.target.value as AiAccess })}>
          {(Object.keys(ACCESS_LABEL) as AiAccess[]).map((a) => (
            <option key={a} value={a}>
              {ACCESS_LABEL[a]()}
            </option>
          ))}
        </select>
      </div>
      {draft.access === 'full' && <p className="agent-error">{t('The agent can run any command in the folder without asking. Use it only for folders you trust.')}</p>}

      <h4>
        {t('What AI can use')} <Help text={isDef ? t('For every project that does not set its own. Blocked features are hidden from the agent.') : t('Set only what differs from the default project. Blocked features are hidden from the agent.')} />
      </h4>
      {AI_TOOL_GROUPS.map((g) => (
        <div className="dialog-row" key={g}>
          <label htmlFor={`ai-project-tool-${g}`}>{t(AI_TOOL_GROUP_LABEL[g])}</label>
          <select
            id={`ai-project-tool-${g}`}
            data-testid={`ai-project-tool-${g}`}
            value={draft.tools[g] ?? ''}
            onChange={(e) => {
              const tools = { ...draft.tools }
              if (e.target.value) tools[g] = e.target.value as AiToolPolicy
              else delete tools[g]
              setDraft({ ...draft, tools })
            }}
          >
            {!isDef && <option value="">{t('Same as default ({policy})', { policy: POLICY_LABEL[def.tools[g] ?? 'ask']() })}</option>}
            {(Object.keys(POLICY_LABEL) as AiToolPolicy[]).map((x) => (
              <option key={x} value={x}>
                {POLICY_LABEL[x]()}
              </option>
            ))}
          </select>
        </div>
      ))}

      <h4>
        {t('Memory')} <Help text={t('A memory note lets the agent remember things between conversations in this project. It reads the note first every time it starts work here, and when it learns something it should know next time (a rule you set, a fact it keeps needing), it adds a line to the note. It asks you before each addition. The note is in the "AI memory" folder of your notes, so you can read and edit it yourself. Turning this off stops the agent from reading it; the note itself stays.')} />
      </h4>
      <label className="check">
        <input type="checkbox" data-testid="ai-project-memory" checked={draft.memory} onChange={(e) => setDraft({ ...draft, memory: e.target.checked })} />
        {t('Let the agent remember what it learns in this project (memory note)')}
      </label>

      <div className="dialog-row">
        <span className="spacer" />
        <IconButton icon="close" label={t('Cancel')} onClick={onCancel} />
        <IconButton icon="check" label={t('Save')} data-testid="ai-project-save" disabled={busy || !c.available || (!isDef && !draft.name.trim())} onClick={() => void save()} />
      </div>
    </div>
  )
}

/** 복사할 것의 이름(영어, 화면이 t()로 바꾼다)과 처음에 골라 둘지 */
const COPY_PARTS: { part: AiCopyPart; label: () => string; on: boolean }[] = [
  { part: 'instructions', label: () => t('Guidelines (replaces the ones here)'), on: true },
  { part: 'prompts', label: () => t('Prompts'), on: true },
  { part: 'files', label: () => t('AI settings files (CLAUDE.md, skills, subagents, commands)'), on: true },
  { part: 'model', label: () => t('Model'), on: true },
  { part: 'access', label: () => t('What the agent may do on its own'), on: false },
  { part: 'tools', label: () => t('What AI can use'), on: false },
  { part: 'mcp', label: () => t("MCP servers to connect (this project's and its work folder's)"), on: false },
  { part: 'hooks', label: () => t("Hooks (this project's own; they run commands on this computer)"), on: false },
  { part: 'connectors', label: () => t('Which MCP servers added to the app it uses'), on: false },
  { part: 'tabs', label: () => t('Plugins the project uses, with their widgets (not the plugins themselves or their values)'), on: true },
]

/**
 * 가져온 뒤 이 컴퓨터에 없는 것을 모아 보인다: 쓰기로 한 플러그인(없음·꺼짐·쉬는 중), 찾지 못한 MCP 서버, 값을 넣어야 할 플러그인.
 * 설정 > 플러그인·MCP 서버로 가는 단추를 단다. 빠진 것이 없으면 그리지 않는다
 */
export function ImportMissingNote({ m, onGo }: { m: AiImportMissing | undefined; onGo?(): void }) {
  if (!m || m.plugins.length + m.mcp.length + m.values.length === 0) return null
  const go = (where: 'plugins' | 'connectors') => (onGo?.(), window.dispatchEvent(new CustomEvent('krillspace:open-settings', { detail: where })))
  const named = (x: { name: string; project?: string }) => (x.project ? `${x.name} (${x.project})` : x.name)
  const missing = m.plugins.filter((x) => x.state === 'missing')
  const off = m.plugins.filter((x) => x.state !== 'missing')
  return (
    <div className="import-missing" role="status" data-testid="import-missing">
      <strong>{t('Not ready on this computer yet')}</strong>
      <ul>
        {missing.length > 0 && <li data-testid="import-missing-plugins">{t('Plugins not installed: {names}', { names: missing.map(named).join(', ') })}</li>}
        {off.length > 0 && <li data-testid="import-off-plugins">{t('Plugins turned off or not running: {names}', { names: off.map(named).join(', ') })}</li>}
        {m.mcp.length > 0 && <li data-testid="import-missing-mcp">{t('MCP servers to set up: {names}', { names: m.mcp.map(named).join(', ') })}</li>}
        {m.values.length > 0 && <li data-testid="import-missing-values">{t('Plugins that need values for this project (values are not in the file): {names}', { names: m.values.map(named).join(', ') })}</li>}
      </ul>
      <p className="faint">{t('They show dimmed in the project lists of the Work tab until they are ready. Plugin files, keys and entered values never go into the settings file.')}</p>
      <div className="dialog-row">
        {m.plugins.length > 0 && (
          <button type="button" data-testid="import-go-plugins" onClick={() => go('plugins')}>
            {t('Open Settings > Plugins')}
          </button>
        )}
        {m.mcp.length > 0 && (
          <button type="button" data-testid="import-go-mcp" onClick={() => go('connectors')}>
            {t('Open Settings > MCP servers')}
          </button>
        )}
      </div>
    </div>
  )
}

/** 가져오려고 고른 업무 설정 파일 */
type ImportFile = Extract<AiImportPick, { scope: 'project' }>

/** 복사 결과를 한 줄로 */
function copySummary(r: AiCopyResult): string {
  const bits: string[] = []
  const plain = r.done.filter((x) => x !== 'prompts' && x !== 'files' && x !== 'mcp' && x !== 'hooks').length
  if (plain) bits.push(t('{n} settings', { n: plain }))
  if (r.prompts) bits.push(t('{n} prompts', { n: r.prompts.copied }))
  if (r.files) bits.push(t('{n} files', { n: r.files.copied }))
  if (r.mcp) bits.push(t('{n} MCP servers', { n: r.mcp.copied }))
  if (r.hooks) bits.push(t('{n} hooks', { n: r.hooks.copied }))
  const skipped = (r.prompts?.skipped ?? 0) + (r.files?.skipped ?? 0) + (r.mcp?.skipped ?? 0) + (r.hooks?.skipped ?? 0)
  const head = t('Copied: {what}', { what: bits.join(', ') || t('nothing') })
  const tail = [
    skipped ? t('{n} already there were left as they are', { n: skipped }) : '',
    r.skipped.some((x) => x.reason === 'default') ? t("the default project's features are set in its own settings") : '',
  ].filter(Boolean)
  return tail.length ? `${head} (${tail.join('; ')})` : head
}

/**
 * 다른 업무의 설정을 이 업무로 복사하는 칸(업무 설정 창의 복사 단추).
 * AI가 할 수 있는 일을 정하는 것(스스로 할 수 있는 일, 쓸 기능, MCP 서버)은 처음에는 꺼 두고, 고르면 넓어질 수 있음을 알린다
 */
function CopyFrom({ c, to, file, onCopied, onError, onGo }: { c: AiConfigView; to: string; file?: ImportFile; onCopied(): void; onError(e: unknown): void; onGo?(): void }) {
  const others = c.projects.filter((p) => p.id !== to)
  const [from, setFrom] = useState(others.find((p) => p.id !== 'default')?.id ?? others[0]?.id ?? '')
  // 파일에서 가져올 때는 그 파일에 든 것만 고를 수 있다
  const choices = file ? COPY_PARTS.filter((x) => file.parts.includes(x.part)) : COPY_PARTS
  const [parts, setParts] = useState<AiCopyPart[]>(choices.filter((x) => x.on).map((x) => x.part))
  const [overwrite, setOverwrite] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [missing, setMissing] = useState<AiImportMissing | undefined>()
  if (!file && others.length === 0) return <p className="faint">{t('There is no other project to copy from.')}</p>
  const copy = async () => {
    setBusy(true)
    setResult('')
    try {
      const got = file ? await cmd('ai.importApply', { to, parts, overwrite }) : undefined
      const r = got ? (got.scope === 'project' ? got.result : { done: [], skipped: [] }) : await cmd('ai.copyProject', { from, to, parts, overwrite })
      setResult(copySummary(r))
      setMissing(got?.missing)
      onCopied()
    } catch (e) {
      onError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="ai-edit project-copy" data-testid="project-copy">
      <div className="dialog-row">
        {file ? (
          <span data-testid="project-import-file">
            {t('Import from')} <strong>{file.name}</strong> <span className="faint">{file.plugins ? t('(project "{name}", {prompts} prompts, {files} files, {plugins} plugins)', { name: file.project, prompts: file.prompts, files: file.files, plugins: file.plugins }) : t('(project "{name}", {prompts} prompts, {files} files)', { name: file.project, prompts: file.prompts, files: file.files })}</span>
          </span>
        ) : (
          <>
            <label htmlFor="project-copy-from">{t('Copy from')}</label>
            <select id="project-copy-from" data-testid="project-copy-from" value={from} onChange={(e) => setFrom(e.target.value)}>
              {others.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === 'default' ? t('Default project') : p.name}
                </option>
              ))}
            </select>
          </>
        )}
        <Help text={t('Copies the chosen settings of that project into this one. Prompts, files and MCP servers with a name that is already here are left as they are unless you choose to overwrite them. Files, MCP servers and hooks are kept in Krillspace for this project; nothing is written to the work folder. Hooks are added next to the ones here (the same hook is not added twice). Hooks and permission rules of the work folder are not copied. Unsaved changes in this window are replaced by what is saved.')} />
      </div>
      <fieldset className="copy-group">
        <legend>{t('What to copy')}</legend>
        {choices.map((x) => (
          <label className="check" key={x.part}>
            <input type="checkbox" data-testid={`project-copy-part-${x.part}`} checked={parts.includes(x.part)} onChange={(e) => setParts(e.target.checked ? [...parts, x.part] : parts.filter((y) => y !== x.part))} />
            {x.label()}
          </label>
        ))}
        {parts.some((x) => AI_COPY_GUARDED.includes(x)) && <p className="agent-error">{file ? t('This also brings in what the agent is allowed to do. Check that the file is not more open than you want here, above all when someone else made it.') : t('This also copies what the agent is allowed to do. Check that the other project is not more open than you want here.')}</p>}
      </fieldset>
      {/* 가져올 항목이 아니라 복사하는 방식이다: 항목 목록과 떼어, 둘 중 하나를 고르게 한다 */}
      {parts.some((x) => x === 'prompts' || x === 'files' || x === 'mcp') && (
        <fieldset className="copy-group" data-testid="project-copy-mode">
          <legend>
            {t('When this project already has one with the same name')} <Help text={t('For prompts, AI settings files (CLAUDE.md, skills, subagents, commands) and MCP servers that exist in both projects under the same name. Keep: the one here stays and that item is skipped. Replace: the one here is replaced by the copy, and its current content is lost. Guidelines and the model are always replaced.')} />
          </legend>
          <label className="check">
            <input type="radio" name="project-copy-mode" data-testid="project-copy-keep" checked={!overwrite} onChange={() => setOverwrite(false)} />
            {t("Keep this project's one (skip it)")}
          </label>
          <label className="check">
            <input type="radio" name="project-copy-mode" data-testid="project-copy-overwrite" checked={overwrite} onChange={() => setOverwrite(true)} />
            {t('Replace it with the copied one')}
          </label>
        </fieldset>
      )}
      <div className="dialog-row">
        <span className="faint" data-testid="project-copy-result" role="status">
          {result}
        </span>
        <span className="spacer" />
        <button type="button" className="primary" data-testid="project-copy-run" disabled={busy || (!file && !from) || parts.length === 0 || !c.available || (!!file && !!result)} onClick={() => void copy()}>
          {file ? t('Import') : t('Copy')}
        </button>
      </div>
      <ImportMissingNote m={missing} {...(onGo ? { onGo } : {})} />
    </div>
  )
}

/** 업무 하나의 설정 창(AI 탭 업무 칸의 설정 단추). 기본 업무가 아니면 지우기도 여기서 */
export function ProjectDialog({ id, onClose, onError }: { id: string; onClose(): void; onError(e: unknown): void }) {
  const [c, setC, load] = useAiConfig(onError)
  const [draft, setDraft] = useState<ProjectDraft | null>(null)
  const [copying, setCopying] = useState(false)
  // 내보내기 칸: 연결할 MCP 서버도 넣을지 고른다(서버 설정에 적힌 키 같은 값이 파일에 그대로 들어가므로 처음에는 꺼 둔다)
  const [exporting, setExporting] = useState(false)
  const [withMcp, setWithMcp] = useState(false)
  const [file, setFile] = useState<ImportFile | null>(null)
  const [note, setNote] = useState('')
  const exportNow = () =>
    void cmd('ai.exportProject', { id, mcp: withMcp }).then((r) => {
      if (!r.saved) return
      setExporting(false)
      setNote(t('Exported to {name} ({prompts} prompts, {files} settings files)', { name: r.name ?? '', prompts: r.prompts ?? 0, files: r.files ?? 0 }))
    }, onError)
  const pickImport = () =>
    void cmd('ai.importPick', { want: 'project' }).then((r) => {
      if (!r.picked || r.scope !== 'project') return
      setCopying(false)
      setNote('')
      setFile(r)
    }, onError)
  const p = c?.projects.find((x) => x.id === id)
  useEffect(() => {
    if (p && !draft) setDraft(draftOf(p))
  }, [p, draft])
  const isDef = id === 'default'
  const remove = () => p && window.confirm(t('Delete the project "{name}"? The files in its work folder stay.', { name: p.name })) && void cmd('ai.removeProject', { id }).then(onClose, onError)
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="dialog project-dialog" role="dialog" aria-label={t('Project settings')} data-testid="project-dialog" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <div className="channel-dialog-head">
          <h2>{isDef ? t('Default project') : (draft?.name || p?.name || '')}</h2>
          <span className="spacer" />
          <IconButton icon="download" label={t('Export this project to a file')} data-testid="project-export" className={exporting ? 'on' : ''} disabled={!p} onClick={() => (setFile(null), setCopying(false), setExporting(!exporting))} />
          <IconButton icon="folderOpen" label={t('Import project settings from a file')} data-testid="project-import" className={file ? 'on' : ''} disabled={!c?.available} onClick={() => (setExporting(false), file ? setFile(null) : pickImport())} />
          <IconButton icon="copy" label={t('Copy settings from another project')} data-testid="project-copy-open" className={copying ? 'on' : ''} disabled={!c?.available} onClick={() => (setFile(null), setExporting(false), setCopying(!copying))} />
          {!isDef && <IconButton icon="trash" label={t('Delete this project')} data-testid="project-remove" disabled={!c?.available} onClick={remove} />}
          <IconButton icon="close" label={t('Close')} data-testid="project-dialog-close" onClick={onClose} />
        </div>
        {c && !c.available && <p className="agent-error">{t("This device can't lock the AI settings, so they can't be saved (AGENT-0011).")}</p>}
        {note && (
          <p className="faint" role="status" data-testid="project-transfer-note">
            {note}
          </p>
        )}
        {exporting && (
          <div className="ai-edit project-copy" data-testid="project-export-panel">
            <p className="faint" data-testid="project-export-what">
              {t("The file gets the whole project as the agent sees it when it runs: name, guidelines, prompts, model, what it may do and use, and the CLAUDE.md, skills, subagents and commands of this project and of its work folder together (if a name is in both, this project's one; the two CLAUDE.md files are joined), and this project's hooks. The work folder's hooks and permission rules in settings.json, your own ~/.claude and what plugins add are not included.")}
            </p>
            <p className="faint" data-testid="project-export-plugins">{t('The plugins it uses and the MCP servers it uses from Settings are listed by name and address, so the other computer can tell what to install or add. The plugins themselves, their entered values and server keys are not included.')}</p>
            <p className="faint">{t("When you import it, everything goes into the project's own AI settings kept in the app. Nothing is written to a work folder.")}</p>
            <label className="check">
              <input type="checkbox" data-testid="project-export-mcp" checked={withMcp} onChange={(e) => setWithMcp(e.target.checked)} />
              {t("Also put in the MCP servers to connect (this project's and its work folder's)")}
            </label>
            {withMcp && <p className="agent-error">{t('Values written in the server settings, such as keys, go into the file as they are. Check them before you give the file to someone.')}</p>}
            <div className="dialog-row">
              <span className="spacer" />
              <button type="button" className="primary" data-testid="project-export-run" onClick={exportNow}>
                {t('Export')}
              </button>
            </div>
          </div>
        )}
        {c && (copying || file) && (
          <CopyFrom
            key={file ? `file:${file.name}` : 'copy'}
            c={c}
            to={id}
            {...(file ? { file } : {})}
            onError={onError}
            onGo={onClose}
            onCopied={() => {
              // 복사한 것이 아래 칸에 보이게, 저장된 값을 새로 읽은 뒤에 다시 채운다(칸을 먼저 비우면 옛 설정으로 다시 채워질 수 있다)
              void cmd('ai.config', {}).then((fresh) => {
                setC(fresh)
                const q = fresh.projects.find((x) => x.id === id)
                setDraft(q ? draftOf(q) : null)
              }, onError)
            }}
          />
        )}
        {c && draft && <ProjectEditor c={c} draft={draft} setDraft={setDraft} onSaved={load} onDone={onClose} onCancel={onClose} onError={onError} />}
        {c && !p && <p className="faint">{t('This project was deleted.')}</p>}
      </div>
    </div>
  )
}

/** 설정 > AI: 기본 요청(업무는 AI 탭의 업무 칸에서 정한다) */
export function AiLocalSettings({ onError }: { onError(e: unknown): void }) {
  const [c, , load] = useAiConfig(onError)
  const [builtin, setBuiltin] = useState<{ id: AiBuiltinId; text: string } | null>(null)
  const [note, setNote] = useState('')
  const [missing, setMissing] = useState<AiImportMissing | undefined>()
  if (!c) return null
  const off = !c.available
  const exportAll = () => void cmd('ai.exportAll', {}).then((r) => r.saved && setNote(t('Exported to {name} ({n} projects)', { name: r.name ?? '', n: r.projects ?? 0 })), onError)
  const importAll = async () => {
    const r = await cmd('ai.importPick', { want: 'app' })
    if (!r.picked || r.scope !== 'app') return
    if (!window.confirm(t('Import the AI settings in {name}? Its {n} projects are added here; a project that is already here is replaced by the one in the file. Nothing is deleted, and what AI can use in the default project stays as it is.', { name: r.name, n: r.projects }))) return
    const done = await cmd('ai.importApply', {})
    setNote(done.scope === 'app' && done.dropped ? t('Imported. {n} work folders are not on this computer, so those projects have no folder.', { n: done.dropped }) : t('Imported.'))
    setMissing(done.missing)
    load()
  }

  return (
    <div data-testid="ai-local">
      {off && <p className="agent-error">{t("This device can't lock the AI settings, so they can't be saved (AGENT-0011).")}</p>}

      <h3>
        {t('AI settings file')} <Help text={t("Saves all AI settings of this device in one file: every project (guidelines, prompts, model, what it may do and use, MCP servers), the work folder list and the built-in requests. Import it on another computer, or keep it as a backup. Files inside work folders, memory notes and MCP server sign-ins are not in the file. To hand over one project with its folder's CLAUDE.md and skills, use Export in that project's settings.")} />
      </h3>
      <div className="dialog-row" data-testid="ai-transfer">
        <IconButton icon="download" label={t('Export all AI settings to a file')} data-testid="ai-export-all" onClick={exportAll} />
        <IconButton icon="folderOpen" label={t('Import AI settings from a file')} data-testid="ai-import-all" disabled={off} onClick={() => void importAll().catch(onError)} />
        <span className="faint" role="status" data-testid="ai-transfer-note">
          {note}
        </span>
      </div>
      <ImportMissingNote m={missing} />

      <h3>
        {t('Built-in requests')} <Help text={t('The text the app sends for its own agent buttons. Change it to your way of working; words in curly braces are filled in.')} />
      </h3>
      <ul className="ai-list" data-testid="ai-builtins">
        {(Object.keys(BUILTIN_LABEL) as AiBuiltinId[]).map((id) => (
          <li key={id}>
            <span className="ai-name">{BUILTIN_LABEL[id]()}</span>
            {c.builtins[id] && <span className="ai-ok">{t('Changed')}</span>}
            <span className="spacer" />
            <IconButton icon="edit" label={t('Edit')} data-testid={`ai-builtin-edit-${id}`} disabled={off} onClick={() => setBuiltin({ id, text: c.builtins[id] ?? builtinDefault(id) })} />
            {c.builtins[id] && <IconButton icon="reset" label={t('Back to the default')} data-testid={`ai-builtin-reset-${id}`} disabled={off} onClick={() => void cmd('ai.setBuiltin', { id, text: null }).then(load, onError)} />}
          </li>
        ))}
      </ul>
      {builtin && (
        <div className="ai-edit" data-testid="ai-builtin-editor">
          <p className="faint">{t('You can use: {vars}', { vars: BUILTIN_VARS[builtin.id].map((v) => `{${v}}`).join(' ') })}</p>
          <textarea data-testid="ai-builtin-text" rows={8} maxLength={4000} value={builtin.text} onChange={(e) => setBuiltin({ ...builtin, text: e.target.value })} />
          <div className="dialog-row">
            <span className="spacer" />
            <IconButton icon="close" label={t('Cancel')} onClick={() => setBuiltin(null)} />
            <IconButton
              icon="check"
              label={t('Save')}
              data-testid="ai-builtin-save"
              onClick={() =>
                cmd('ai.setBuiltin', { id: builtin.id, text: builtin.text.trim() === builtinDefault(builtin.id).trim() ? null : builtin.text }).then(() => {
                  load()
                  setBuiltin(null)
                }, onError)
              }
            />
          </div>
        </div>
      )}
    </div>
  )
}

/** 워크스페이스 또는 채널의 팀 AI 설정. 워크스페이스는 관리자, 채널은 채널 관리자만 바꾼다 */
export function SharedAiSettings({ ws, channel, onError, flash }: { ws: string; channel?: string; onError(e: unknown): void; flash(text: string): void }) {
  const [v, setV] = useState<AiSharedLayer | null>(null)
  const [ins, setIns] = useState<string | null>(null)
  const load = useCallback(() => void cmd('ai.shared', { ws, ...(channel ? { channel } : {}) }).then(setV, onError), [ws, channel, onError])
  useEffect(() => {
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'ai.changed' && e.what === 'shared' && e.ws === ws && (e.channel ?? undefined) === channel) load()
    })
  }, [load, ws, channel])
  if (!v) return null
  const text = ins ?? v.instructions
  const save = (instructions: string, prompts: PromptLike[]) =>
    cmd('ai.setShared', { ws, ...(channel ? { channel } : {}), instructions, prompts: prompts.map((x) => ({ ...(x.id ? { id: x.id } : {}), name: x.name, text: x.text, mode: x.mode })) }).then((n) => {
      setV(n)
      setIns(null)
      flash(t('Saved. Members get it when they sync.'))
    }, onError)
  const who = channel ? t('channel admins') : t('workspace admins')
  return (
    <div data-testid={channel ? 'ai-shared-channel' : 'ai-shared-ws'}>
      <p className="faint">
        {channel ? t("Instructions and prompts for agents doing this channel's work. Everyone in the channel gets them.") : t('Instructions and prompts for agents working on this workspace. Everyone in the workspace gets them.')}{' '}
        {v.by ? t('Last changed by {name}.', { name: v.by }) : ''} {v.canEdit ? '' : t('Only {who} can change them.', { who })}
      </p>
      <textarea data-testid="ai-shared-instructions" rows={4} maxLength={8000} readOnly={!v.canEdit} placeholder={v.canEdit ? t('For example: Amounts in KRW. Link the customer ticket in every summary.') : t('None')} value={text} onChange={(e) => setIns(e.target.value)} />
      {v.canEdit && (
        <div className="dialog-row">
          <span className="faint">{t('Team instructions guide format and steps; they never approve anything. Do not put passwords or keys here.')}</span>
          <span className="spacer" />
          <IconButton icon="check" label={t('Save')} data-testid="ai-shared-save" disabled={ins === null || ins === v.instructions} onClick={() => void save(text, v.prompts)} />
        </div>
      )}
      <strong>{t('Team prompts')}</strong>
      <PromptList
        testid="ai-shared-prompts"
        prompts={v.prompts}
        editable={v.canEdit}
        onSave={(x) => save(v.instructions, x.id ? v.prompts.map((p) => (p.id === x.id ? { ...p, ...x } : p)) : [...v.prompts, x])}
        onRemove={(id) => save(v.instructions, v.prompts.filter((p) => p.id !== id))}
      />
    </div>
  )
}

const APPROVAL: Record<AiHistoryItem['approval'], () => string> = {
  asked: () => t('You allowed it'),
  always: () => t('Always allowed'),
  denied: () => t('You denied it'),
  none: () => '',
}

/** AI 기록: AI가 한 쓰기와 작업 탭 실행(이 기기에만, 최근 500개) */
export function AiHistoryList({ onOpenLink, onError }: { onOpenLink(link: string): void; onError(e: unknown): void }) {
  const [list, setList] = useState<AiHistoryItem[] | null>(null)
  // 되돌릴 수 있는 건: 기록의 줄이 가리키는 "바꾼 것"
  const changes = useAiChanges(onError)
  const changeOf = (x: AiHistoryItem) => (x.change ? changes.find((c) => c.id === x.change) : undefined)
  useEffect(() => {
    const load = () => void cmd('ai.history', {}).then(setList, onError)
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'ai.changed' && e.what === 'history') load()
    })
  }, [onError])
  if (!list) return null
  const time = (at: number) => new Date(at).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  return (
    <div data-testid="ai-history">
      {list.length === 0 ? (
        <p className="faint">{t('Nothing yet. Changes made by AI and work-board runs show up here.')}</p>
      ) : (
        <ul className="ai-list ai-history">
          {list.map((x) => (
            <li key={x.id} data-testid="ai-history-item" className={x.ok ? '' : 'failed'}>
              <span className="faint">{time(x.at)}</span>
              <span className="ai-mode" title={x.via === 'run' ? t('Work board') : t('Terminal')}>
                {x.via === 'run' ? '🤖' : '⌨️'}
              </span>
              <span className="ai-name">{x.command === 'agent.run' ? x.title : commandTitle(x.title)}</span>
              <span className={x.ok ? 'faint' : 'agent-error'}>{x.ok ? APPROVAL[x.approval]() : (x.code ?? t('Failed'))}</span>
              <span className="spacer" />
              {changeOf(x)?.undo === 'done' && <span className="chip ai-change-done">{t('Undone')}</span>}
              {changeOf(x)?.undo === 'yes' && <IconButton icon="reset" label={t('Undo this change')} data-testid="ai-history-undo" onClick={() => void undoChange(changeOf(x)!).catch(onError)} />}
              {x.link && <IconButton icon="external" label={t('Open what changed')} onClick={() => onOpenLink(x.link!)} />}
            </li>
          ))}
        </ul>
      )}
      {list.length > 0 && <IconButton icon="trash" label={t('Clear the history')} data-testid="ai-history-clear" onClick={() => window.confirm(t('Clear the AI history on this device?')) && void cmd('ai.clearHistory', {}).then(() => setList([]), onError)} />}
    </div>
  )
}

/** 채널 머리의 ✨ 메뉴 안: 이 채널과 워크스페이스의 팀 프롬프트를 이 채널의 일로 돌린다(채널에 이은 업무, 채널 지침).
 * 메뉴를 열 때마다 읽는다. name은 화면에 보이는 채널 이름(# 일반, 🔒 비밀) */
export function TeamPromptItems({ ws, channel, name, onDone, onError, onSetup }: { ws: string; channel: string; name: string; onDone(): void; onError(e: unknown): void; /** 채널 설정의 AI 칸을 연다(팀 프롬프트를 더하는 곳) */ onSetup?(): void }) {
  const [list, setList] = useState<PromptLike[] | null>(null)
  useEffect(() => {
    let live = true
    Promise.all([cmd('ai.shared', { ws, channel }), cmd('ai.shared', { ws })]).then(([c, w]) => live && setList([...c.prompts, ...w.prompts]), onError)
    return () => {
      live = false
    }
  }, [ws, channel, onError])
  return (
    <div className="ai-menu-team" data-testid="channel-prompts">
      <span className="ai-menu-head">{t('Team prompts')}</span>
      {list === null ? null : list.length === 0 ? (
        <>
          <span className="faint ai-menu-empty">{t('No team prompts yet. Channel admins add them in the channel settings (AI tab).')}</span>
          {onSetup && <GoLink label={t('Open channel settings')} testid="channel-prompts-setup" onClick={() => (onDone(), onSetup())} />}
        </>
      ) : (
        list.map((x) => (
          <button
            key={x.id ?? x.name}
            role="menuitem"
            data-testid="channel-prompt"
            title={x.text}
            onClick={() => {
              onDone()
              askAgent(promptRequest(x, { channel: name }, { ws, channel }))
            }}
          >
            👥 {x.name}
          </button>
        ))
      )}
    </div>
  )
}
