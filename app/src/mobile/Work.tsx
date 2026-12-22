// 폰의 작업 탭: 업무 고르기 → 대화 목록 → 대화(말 보내기·파일 붙이기·일하는 중 끼어들기·멈추기)
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { agentLabel } from '../shared/agentKind'
import { AGENT_KINDS, AGENT_NAMES, type AgentAttachment, type AgentKind, type AgentMode, type AgentRun, type AgentThread, type AgentThreadInfo, type ArtifactInfo, type NewThreadAgent } from '../shared/api'
import { t } from '../shared/i18n'
import { TASK_STATE, taskMeta, tasksDone, taskState } from '../shared/agentTasks'
import { TurnShows } from './Shows'
import { ArtifactList, TurnArtifacts, useArtifacts } from './Artifacts'
import { Md } from './md'
import { MODES, ModeSheet } from './Mode'
import { ModelSheet } from './Model'
import { PushBell } from './Push'
import { SchedulesPage } from './Schedules'
import { ago, Composer, Head, Icon, useApp, useAttach, type ComposerAction } from './ui'
import { RefPicker, useAiPlaces } from './RefPicker'
import type { RefLine } from '../shared/askRefs'
import type { MobileSlash } from '../shared/mobileWire'

type Project = { id: string; name: string }

/** 파일 탭에서 AI에게 맡긴 PC의 파일(이미 첨부로 올라 있다) */
/** 작업 탭의 새 대화에 넘기는 것: 파일 탭에서 맡긴 파일, 또는 플러그인 화면이 채워 달라는 글 */
export type Given = { file?: AgentAttachment; text?: string; n: number }

const PROJECT_KEY = 'krillspace-mobile-project'

/** 알림을 눌러 열 대화 */
export type WorkTarget = { project: string; thread: string; n: number }

export function WorkTab({ given, target }: { given?: Given; target?: WorkTarget }) {
  const { client, state, fail } = useApp()
  const [projects, setProjects] = useState<Project[]>([])
  const [project, setProject] = useState(() => localStorage.getItem(PROJECT_KEY) ?? 'default')
  const [threads, setThreads] = useState<AgentThreadInfo[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [artifacts, setArtifacts] = useState(false)
  const [schedules, setSchedules] = useState(false)
  // 맡긴 파일은 새 대화의 첨부로. 그 대화를 떠나면 잊는다
  const [give, setGive] = useState<Given>()
  useEffect(() => {
    if (!given) return
    setArtifacts(false)
    setSchedules(false)
    setGive(given)
    setOpen('new')
  }, [given])
  useEffect(() => {
    if (!target) return
    setGive(undefined)
    setArtifacts(false)
    setSchedules(false)
    setProject(target.project)
    setOpen(target.thread)
  }, [target])
  const show = (id: string | null) => (setGive(undefined), setOpen(id))
  /** 연 대화를 맡은 AI와 모델의 이름 */
  const [label, setLabel] = useState('')
  /** 그 대화의 모델을 고르는 창이 열려 있다(머리 줄의 이름을 누르면) */
  const [models, setModels] = useState(false)

  const loadThreads = useCallback(() => void client.call<AgentThreadInfo[]>({ m: 'threads', project }).then((l) => setThreads(l.filter((x) => !x.done)), fail), [client, project, fail])
  useEffect(() => {
    if (state !== 'ready') return
    void client.call<Project[]>({ m: 'projects' }).then((l) => {
      setProjects(l)
      if (!l.some((p) => p.id === project)) setProject('default')
    }, fail)
  }, [state, client, fail, project])
  useEffect(() => {
    localStorage.setItem(PROJECT_KEY, project)
    if (state === 'ready') loadThreads()
  }, [project, state, loadThreads])
  useEffect(
    () =>
      client.onEvent((e) => {
        if (e.ev === 'agent.threads' && (e.data as { project?: string }).project === project) loadThreads()
      }),
    [client, project, loadThreads],
  )

  if (artifacts) return <ArtifactList project={project} onBack={() => setArtifacts(false)} />
  if (schedules) return <SchedulesPage projects={projects} project={project} onBack={() => setSchedules(false)} onOpen={(p, id) => (setSchedules(false), setProject(p), show(id))} />
  if (open !== null)
    return (
      <>
        <Head back={() => (show(null), loadThreads())} title={threads.find((x) => x.id === open)?.title ?? (project === 'default' ? t('Default project') : projects.find((p) => p.id === project)?.name)} sub={label && (
            <button className="m-sub" aria-label={t('Change the model')} data-testid="m-model-open" onClick={() => setModels(true)}>
              {label} <span aria-hidden="true">▾</span>
            </button>
          )} />
        <Conversation key={open} project={project} id={open} given={give} onOpen={show} onLabel={setLabel} models={models} onModels={setModels} />
      </>
    )
  return (
    <>
      <Head
        end={
          <>
            <button className="m-icon-btn" aria-label={t('Schedules')} data-testid="m-schedules-open" onClick={() => setSchedules(true)}>
              <Icon name="clock" />
            </button>
            <button className="m-icon-btn" aria-label={t('Artifacts')} data-testid="m-artifacts-open" onClick={() => setArtifacts(true)}>
              <Icon name="artifact" />
            </button>
            <PushBell />
          </>
        }
      >
        <select className="m-project" value={project} aria-label={t('Work')} onChange={(e) => setProject(e.target.value)}>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.id === 'default' ? t('Default project') : p.name}
            </option>
          ))}
        </select>
      </Head>
      <main className="m-list">
        <button className="m-new" onClick={() => show('new')}>
          + {t('New conversation')}
        </button>
        {threads.length === 0 && <p className="m-faint m-pad">{t('No conversations in this work yet.')}</p>}
        <ul>
          {threads.map((x) => (
            <li key={x.id}>
              <button onClick={() => show(x.id)}>
                <span className={`m-dot ${x.running ? 'running' : x.unread ? 'unread' : 'idle'}`} />
                <span className="m-row-title">
                  {x.pinned ? '📌 ' : ''}
                  {x.title}
                </span>
                <span className="m-faint">{ago(x.at)}</span>
              </button>
            </li>
          ))}
        </ul>
      </main>
    </>
  )
}

function Conversation({ project, id, given, onOpen, onLabel, models, onModels }: { project: string; id: string; given?: Given; onOpen(id: string): void; onLabel(label: string): void; models: boolean; onModels(open: boolean): void }) {
  const { client, state, fail } = useApp()
  const [thread, setThread] = useState<AgentThread | null>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const load = useCallback(() => {
    if (id === 'new') return
    void client.call<AgentThread | null>({ m: 'thread', project, id }).then(setThread, fail)
  }, [client, project, id, fail])
  // 다시 붙으면(폰에서 앱으로 돌아오면) 새로 읽는다
  useEffect(() => {
    if (state === 'ready') load()
  }, [state, load])
  useEffect(
    () =>
      client.onEvent((e) => {
        if (e.ev === 'agent.changed' && (e.data as AgentRun).thread === id) {
          const run = e.data as AgentRun
          // 진행은 바로 고치고, 끝나면 다시 읽는다(대화에 남은 그대로)
          setThread((th) => (th ? { ...th, runs: th.runs.some((r) => r.id === run.id) ? th.runs.map((r) => (r.id === run.id ? run : r)) : [...th.runs, run] } : th))
          if (run.state !== 'running') load()
        }
      }),
    [client, id, load],
  )
  // 대화의 모드: 새 대화는 보통에서 시작하고, 고른 것을 첫 말과 함께 보낸다(PC에서 미리 고른 것은 건드리지 않는다)
  const [mode, setMode] = useState<AgentMode>('default')
  const [picking, setPicking] = useState(false)
  useEffect(() => {
    if (thread) setMode(thread.mode ?? 'default')
  }, [thread])
  const changeMode = (m: AgentMode) => client.call({ m: 'setMode', project, thread: id, mode: m }).then(() => (setMode(m), load()))
  // 새 대화를 맡을 AI: 설정에서 고른 것에서 시작하고, 첫 말을 보내면 정해진다
  const [agent, setAgent] = useState<AgentKind | null>(null)
  useEffect(() => {
    if (id === 'new' && state === 'ready') void client.call<NewThreadAgent>({ m: 'newAgent', project }).then((r) => setAgent((a) => a ?? r.base), fail)
  }, [client, state, project, id, fail])
  const made = useArtifacts(project)
  const runs = thread?.runs ?? []
  // 대화를 맡은 AI와 모델의 이름은 머리 줄에 보인다
  const label = thread?.agent ? agentLabel(AGENT_NAMES[thread.agent], thread) : ''
  useEffect(() => onLabel(label), [label, onLabel])
  useEffect(() => () => (onLabel(''), onModels(false)), [onLabel, onModels])
  const running = runs.find((r) => r.state === 'running')
  const attach = useAttach(useMemo(() => ({ to: 'agent' as const }), []), given?.file)
  useLayoutEffect(() => bottom.current?.scrollIntoView({ block: 'end' }), [runs.length, running?.answer, running?.progress, running?.waiting, running?.steers?.length])
  // #·@로 붙인 자료와 사람(PC 작업 탭과 같다). 고르기 화면의 채널·사람 목록은 처음 열 때 읽는다
  const [refs, setRefs] = useState<RefLine[]>([])
  const [placesOn, setPlacesOn] = useState(false)
  const places = useAiPlaces(placesOn)
  // / 로 고르는 것: 이 업무 AI의 슬래시 명령과 업무 프롬프트
  const [slash, setSlash] = useState<MobileSlash[]>([])
  useEffect(() => {
    if (state === 'ready') void client.call<MobileSlash[]>({ m: 'slash', project }).then(setSlash, () => setSlash([]))
  }, [client, state, project])
  const slashActions: ComposerAction[] = slash.map((x, i) =>
    x.kind === 'command'
      ? { key: `c:${x.name}`, label: `/${x.name}`, keys: x.hint ?? '', hint: x.hint, icon: 'terminal', slashOnly: true, insert: `/${x.name} ` }
      : { key: `p:${i}`, label: `🤖 ${x.name}`, keys: x.text?.slice(0, 200) ?? '', icon: 'list', slashOnly: true, insert: x.text ?? '' },
  )
  const send = (text: string, files: string[], picked: RefLine[] = []) =>
    client.call<AgentRun>({ m: 'send', project, thread: id, text: text || t('Please look at the attached files.'), ...(files.length ? { attach: files } : {}), ...(picked.length ? { refs: picked } : {}), ...(id === 'new' && agent ? { agent } : {}), ...(id === 'new' ? { mode } : {}) }).then(
      (r) => {
        if (id === 'new' && r?.thread) onOpen(r.thread)
        else load()
      },
      (e) => {
        fail(e)
        throw e
      },
    )
  /** 계획만으로 받은 계획을 실행: 대화를 보통 모드로 바꾸고 같은 대화에 이어 보낸다(PC의 단추와 같다) */
  const [going, setGoing] = useState(false)
  const proceed = () => {
    setGoing(true)
    void changeMode('default')
      .then(() => send(t('Go ahead with the plan above.'), []).catch(() => undefined), fail)
      .finally(() => setGoing(false))
  }
  return (
    <>
      <main className="m-conv">
        {id === 'new' && <p className="m-faint m-pad">{t('Ask a question or give the AI a task. It runs on your PC.')}</p>}
        {id === 'new' && (
          <div className="m-agents" role="radiogroup" aria-label={t('AI for this conversation')}>
            {AGENT_KINDS.map((a) => (
              <button key={a} role="radio" aria-checked={a === agent} className={a === agent ? 'on' : ''} data-agent={a} onClick={() => setAgent(a)}>
                {AGENT_NAMES[a]}
              </button>
            ))}
          </div>
        )}
        {runs.map((r, i) => (
          <Turn key={r.id} run={r} artifacts={made} last={i === runs.length - 1} onProceed={i === runs.length - 1 && !going ? proceed : undefined} />
        ))}
        <div ref={bottom} />
      </main>
      <Composer
        placeholder={running ? t('Tell the AI while it works') : t('Message the AI')}
        // 일하는 중에 끼어드는 말에는 파일을 붙이지 못한다
        attach={running ? null : attach}
        actions={[{ key: 'mode', label: t('Mode: {name}', { name: MODES[mode].name() }), keys: '', icon: MODES[mode].icon, on: mode !== 'default', run: () => setPicking(true) }, ...slashActions]}
        refs={{
          list: refs,
          set: setRefs,
          picker: (sigil, onPick, onBack) => {
            if (!placesOn) setTimeout(() => setPlacesOn(true))
            return <RefPicker sigil={sigil} places={places} onPick={onPick} onBack={onBack} />
          },
        }}
        fill={given?.text ? { text: given.text, n: given.n } : undefined}
        onSend={send}
      />
      {models && thread && (
        <ModelSheet
          thread={thread}
          onClose={() => onModels(false)}
          onPick={(model) => {
            onModels(false)
            if ((model ?? undefined) !== thread.model?.id) void client.call({ m: 'setModel', project, thread: id, model }).then(load, fail)
          }}
        />
      )}
      {picking && (
        <ModeSheet
          mode={mode}
          onClose={() => setPicking(false)}
          onPick={(m) => {
            setPicking(false)
            if (id === 'new') setMode(m)
            else if (m !== mode) void changeMode(m).catch(fail)
          }}
        />
      )}
    </>
  )
}

const STATE: Record<AgentRun['state'], () => string> = { running: () => t('Working…'), done: () => '', failed: () => t('Failed'), stopped: () => t('Stopped') }

/** AI가 세운 단계 목록: 끝난 것을 체크해 보인다(PC의 TodoList.tsx와 같다) */
/** AI가 세운 단계와 AI가 맡긴 일(서브에이전트·뒤의 셸). 앱 화면의 TodoList와 같은 모양: 맡긴 일은 왼쪽 안내선으로 들여 쓴다 */
function Todos({ run, open }: { run: AgentRun; open: boolean }) {
  const list = run.todos ?? []
  const tasks = run.tasks ?? []
  if (!list.length && !tasks.length) return null
  const done = list.filter((x) => x.state === 'done').length
  const handed = tasksDone(run)
  return (
    <details className="m-todos" open={open} data-testid="m-todos" data-done={done}>
      <summary>{[list.length ? t('Steps {done}/{total}', { done, total: list.length }) : '', tasks.length ? t('Handed off {done}/{total}', { done: handed, total: tasks.length }) : ''].filter(Boolean).join(' · ')}</summary>
      {list.length > 0 && (
        <ol>
          {list.map((x, i) => {
            const state = x.state === 'doing' && run.state !== 'running' ? 'todo' : x.state
            return (
              <li key={i} className={state}>
                <span className="m-todo-mark" role="img" aria-label={state === 'done' ? t('Finished') : state === 'doing' ? t('In progress') : t('Not started')}>
                  {state === 'done' ? <Icon name="check" size={12} /> : state === 'doing' ? <span className="m-dot running" /> : null}
                </span>
                <span>{x.text}</span>
              </li>
            )
          })}
        </ol>
      )}
      {tasks.length > 0 && (
        <div className="m-tasks" data-testid="m-tasks">
          {list.length > 0 && <div className="m-tasks-head">{t('Handed off')}</div>}
          <ul>
            {tasks.map((x) => {
              const state = taskState(x, run)
              const meta = taskMeta(x, run)
              return (
                <li key={x.id} className={`m-task ${state}`}>
                  <div className="m-task-row">
                    <span className="m-task-mark" role="img" aria-label={TASK_STATE[state]()}>
                      {state === 'done' ? <Icon name="check" size={10} /> : state === 'failed' ? <Icon name="close" size={10} /> : state === 'doing' ? <span className="m-dot running" /> : null}
                    </span>
                    {x.kind === 'shell' && <Icon name="terminal" size={14} />}
                    <span className="m-task-text">{x.text}</span>
                    {x.type && <span className="m-task-type">{x.type}</span>}
                    {meta && <span className="m-task-meta">{meta}</span>}
                  </div>
                  {state === 'doing' && x.note && <div className="m-task-note">{x.note}</div>}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </details>
  )
}

/** 풀리는 시각: 오늘이면 시각만, 다른 날이면 날짜와 시각 */
function resetText(at: number): string {
  const d = new Date(at)
  const same = d.toDateString() === new Date().toDateString()
  return same ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** 사용 한도에 닿은 차례(PC의 WorkView LimitCard와 같다): 풀리는 시각, 풀리면 자동으로 이어 하기, 다시 시도 */
function LimitCard({ run }: { run: AgentRun }) {
  const { client, fail } = useApp()
  const limit = run.limit!
  const [busy, setBusy] = useState(false)
  const act = (p: Promise<unknown>) => {
    setBusy(true)
    void p.catch(fail).finally(() => setBusy(false))
  }
  return (
    <div className="m-limit" data-testid="m-limit-card">
      <div className="m-limit-head">
        <Icon name="clock" size={18} />
        <strong>{t("You've reached the agent's usage limit")}</strong>
      </div>
      <p className="m-limit-when" data-testid="m-limit-when">
        {limit.resetAt ? t('It resets at {time}.', { time: resetText(limit.resetAt) }) : t("The agent didn't say when it resets.")}
      </p>
      {run.answer && <p className="m-faint">{run.answer}</p>}
      {limit.retried ? (
        <p className="m-faint" data-testid="m-limit-retried">
          {t('Sent again below.')}
        </p>
      ) : (
        <>
          <label className="m-check">
            <input type="checkbox" data-testid="m-limit-auto" checked={!!limit.auto} disabled={busy || !limit.resetAt} onChange={(e) => act(client.call({ m: 'autoRetry', id: run.id, on: e.target.checked }))} />
            <span>{t('Continue automatically when the limit resets')}</span>
          </label>
          <button className="m-btn m-limit-retry" data-testid="m-limit-retry" disabled={busy} onClick={() => act(client.call({ m: 'retry', id: run.id }))}>
            {t('Retry')}
          </button>
        </>
      )}
    </div>
  )
}

function Turn({ run, artifacts, last, onProceed }: { run: AgentRun; artifacts: ArtifactInfo[]; last: boolean; /** 계획대로 실행(마지막 차례에만) */ onProceed?(): void }) {
  const { client, fail } = useApp()
  const steps = useMemo(() => run.steps.slice(-3).join(', '), [run.steps])
  return (
    <section className={`m-turn ${run.state}`}>
      <div className="m-ask">
        {run.ask ?? run.title}
        {run.attach?.length ? <span className="m-steer-tag">{run.attach.map((a) => (a.name.startsWith('@') ? a.name : `📎 ${a.name}`)).join(', ')}</span> : null}
      </div>
      {run.steers?.map((s, i) => (
        <div key={i} className={`m-ask m-steer${s.failed ? ' failed' : ''}`}>
          <span className="m-steer-tag">
            {s.failed ? t('Not passed on') : t('Sent while working')}
            {!s.failed && s.ack && (
              <span className={`m-steer-ack ${s.ack}`} data-testid="m-steer-ack" data-ack={s.ack}>
                {' · '}
                {s.ack === 'read' ? t('Passed on') : s.ack === 'waiting' ? t('Waiting') : t('Not confirmed')}
              </span>
            )}
          </span>
          {s.text}
        </div>
      ))}
      <div className="m-reply">
        <div className="m-meta">
          <span className={`m-dot ${run.state === 'running' ? 'running' : 'idle'}`} />
          {STATE[run.state]()}
          {run.mode && (
            <span className="m-turn-mode">
              <Icon name={MODES[run.mode].icon} size={14} /> {MODES[run.mode].name()}
            </span>
          )}
          {run.steps.length > 0 && (
            <span className="m-faint">
              {' '}
              {t('Used {n} tools', { n: run.tools ?? run.steps.length })}: {steps}
            </span>
          )}
          {run.state === 'running' && (
            <button className="m-stop" onClick={() => void client.call({ m: 'stop', id: run.id }).catch(fail)}>
              {t('Stop')}
            </button>
          )}
        </div>
        <Todos run={run} open={last || run.state === 'running'} />
        {run.limit ? <LimitCard run={run} /> : run.error && <p className="m-err">{run.error.user}</p>}
        {run.limit ? null : run.answer ? <Md text={run.answer} /> : null}
        {/* 도는 중의 진행: 뒤의 작업을 기다리는 중이거나, 에이전트가 마지막으로 쓴 글(답과 따로) */}
        {!run.limit && run.state === 'running' && (run.waiting || run.progress ? (
          <p className="m-faint m-progress" data-waiting={run.waiting ? 'yes' : 'no'}>
            {run.waiting ? t('Waiting for work running in the background') : ''}
            {run.waiting && run.progress ? ' · ' : ''}
            {run.progress ?? ''}
          </p>
        ) : run.answer ? null : <p className="m-faint">{t('Looking through your notes, chat and files…')}</p>)}
        <TurnShows items={run.shows} />
        <TurnArtifacts run={run.id} items={artifacts} />
        {onProceed && run.mode === 'plan' && run.state === 'done' && run.answer && (
          <button className="m-btn m-proceed" onClick={onProceed} data-testid="m-plan-proceed">
            {t('Go ahead with this plan')}
          </button>
        )}
      </div>
    </section>
  )
}
