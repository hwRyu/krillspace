// 폰 웹 앱의 화면: 업무 고르기 → 대화 목록 → 대화(말 보내기·일하는 중 끼어들기·멈추기), 위에는 승인을 기다리는 요청
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentRun, AgentThread, AgentThreadInfo, ApprovalInfo } from '../shared/api'
import { setLang, isLang, t } from '../shared/i18n'
import type { MobileClient } from './client'
import { Md } from './md'

type Project = { id: string; name: string }

const PROJECT_KEY = 'krillspace-mobile-project'

export function App({ client }: { client: MobileClient }) {
  const [state, setState] = useState(client.state)
  const [, setLangTick] = useState(0)
  useEffect(
    () =>
      client.onState(() => {
        if (isLang(client.lang)) setLang(client.lang)
        setLangTick((x) => x + 1)
        setState(client.state)
      }),
    [client],
  )
  useEffect(() => client.connect(), [client])
  const [projects, setProjects] = useState<Project[]>([])
  const [project, setProject] = useState(() => localStorage.getItem(PROJECT_KEY) ?? 'default')
  const [threads, setThreads] = useState<AgentThreadInfo[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [approvals, setApprovals] = useState<ApprovalInfo[]>([])
  const [error, setError] = useState('')
  const fail = useCallback((e: unknown) => setError(e instanceof Error && e.message !== 'offline' ? e.message : ''), [])

  const loadThreads = useCallback(() => void client.call<AgentThreadInfo[]>({ m: 'threads', project }).then((l) => setThreads(l.filter((x) => !x.done)), fail), [client, project, fail])
  const loadApprovals = useCallback(() => void client.call<ApprovalInfo[]>({ m: 'approvals' }).then(setApprovals, fail), [client, fail])
  useEffect(() => {
    if (state !== 'ready') return
    void client.call<Project[]>({ m: 'projects' }).then((l) => {
      setProjects(l)
      if (!l.some((p) => p.id === project)) setProject('default')
    }, fail)
    loadApprovals()
  }, [state, client, fail, loadApprovals, project])
  useEffect(() => {
    localStorage.setItem(PROJECT_KEY, project)
    if (state === 'ready') loadThreads()
  }, [project, state, loadThreads])
  useEffect(
    () =>
      client.onEvent((e) => {
        if (e.ev === 'agent.threads' && (e.data as { project?: string }).project === project) loadThreads()
        if (e.ev === 'ai.approval' || e.ev === 'ai.approvalClosed') loadApprovals()
      }),
    [client, project, loadThreads, loadApprovals],
  )

  if (state === 'none' || state === 'rejected')
    return (
      <div className="m-empty">
        <img src="/icon-192.png" alt="" width={72} height={72} />
        <h1>Krillspace</h1>
        <p>{state === 'rejected' ? t('This phone is no longer connected, or the QR code expired.') : t('Not connected to a PC yet.')}</p>
        <p className="m-faint">{t('On your PC, open Settings > Mobile and scan the QR code with this phone.')}</p>
        {state === 'rejected' && client.hasDevice && (
          <button className="m-btn" onClick={() => client.connect()}>
            {t('Try again')}
          </button>
        )}
      </div>
    )

  const projectName = projects.find((p) => p.id === project)?.name ?? ''
  return (
    <div className="m-app">
      <header className="m-head">
        {open ? (
          <button className="m-back" aria-label={t('Back')} onClick={() => (setOpen(null), loadThreads())}>
            ‹
          </button>
        ) : (
          <select className="m-project" value={project} aria-label={t('Work')} onChange={(e) => setProject(e.target.value)}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <span className="m-title">{open ? (threads.find((x) => x.id === open)?.title ?? projectName) : ''}</span>
        <span className={`m-dot ${state}`} title={state === 'ready' ? client.pc : t('Reconnecting…')} />
      </header>
      {state !== 'ready' && <div className="m-banner">{t('Reconnecting to {pc}…', { pc: client.pc || 'PC' })}</div>}
      {error && (
        <div className="m-banner err" onClick={() => setError('')}>
          {error}
        </div>
      )}
      {approvals.length > 0 && <Approvals list={approvals} client={client} onError={fail} />}
      {open === null ? (
        <ThreadList threads={threads} onOpen={setOpen} />
      ) : (
        <Conversation key={open} client={client} project={project} id={open} onError={fail} onOpen={setOpen} />
      )}
    </div>
  )
}

function ThreadList({ threads, onOpen }: { threads: AgentThreadInfo[]; onOpen(id: string): void }) {
  const ago = useAgo()
  return (
    <main className="m-list">
      <button className="m-new" onClick={() => onOpen('new')}>
        + {t('New conversation')}
      </button>
      {threads.length === 0 && <p className="m-faint m-pad">{t('No conversations in this work yet.')}</p>}
      <ul>
        {threads.map((x) => (
          <li key={x.id}>
            <button onClick={() => onOpen(x.id)}>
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
  )
}

function useAgo() {
  return (at: number) => {
    const m = Math.round((Date.now() - at) / 60_000)
    if (m < 1) return t('now')
    if (m < 60) return t('{n}m', { n: m })
    const h = Math.round(m / 60)
    return h < 24 ? t('{n}h', { n: h }) : new Date(at).toLocaleDateString()
  }
}

function Conversation({ client, project, id, onError, onOpen }: { client: MobileClient; project: string; id: string; onError(e: unknown): void; onOpen(id: string): void }) {
  const [thread, setThread] = useState<AgentThread | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const bottom = useRef<HTMLDivElement>(null)
  const load = useCallback(() => {
    if (id === 'new') return
    void client.call<AgentThread | null>({ m: 'thread', project, id }).then(setThread, onError)
  }, [client, project, id, onError])
  useEffect(load, [load])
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
  const runs = thread?.runs ?? []
  const running = runs.find((r) => r.state === 'running')
  useLayoutEffect(() => bottom.current?.scrollIntoView({ block: 'end' }), [runs.length, running?.answer, running?.steers?.length])
  const send = () => {
    const body = text.trim()
    if (!body || busy) return
    setBusy(true)
    void client
      .call<AgentRun>({ m: 'send', project, thread: id, text: body })
      .then((r) => {
        setText('')
        if (id === 'new' && r?.thread) onOpen(r.thread)
        else load()
      }, onError)
      .finally(() => setBusy(false))
  }
  return (
    <>
      <main className="m-conv">
        {id === 'new' && <p className="m-faint m-pad">{t('Ask a question or give the AI a task. It runs on your PC.')}</p>}
        {runs.map((r) => (
          <Turn key={r.id} run={r} client={client} onError={onError} />
        ))}
        <div ref={bottom} />
      </main>
      <footer className="m-input">
        <textarea
          value={text}
          rows={1}
          placeholder={running ? t('Tell the AI while it works (it reads this at its next step)') : t('Message the AI')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send()
          }}
        />
        <button className="m-send" disabled={!text.trim() || busy} aria-label={running ? t('Send while it works') : t('Send')} onClick={send}>
          ↑
        </button>
      </footer>
    </>
  )
}

const STATE: Record<AgentRun['state'], () => string> = { running: () => t('Working…'), done: () => '', failed: () => t('Failed'), stopped: () => t('Stopped') }

function Turn({ run, client, onError }: { run: AgentRun; client: MobileClient; onError(e: unknown): void }) {
  const steps = useMemo(() => run.steps.slice(-3).join(', '), [run.steps])
  return (
    <section className={`m-turn ${run.state}`}>
      <div className="m-ask">{run.ask ?? run.title}</div>
      {run.steers?.map((s, i) => (
        <div key={i} className={`m-ask m-steer${s.failed ? ' failed' : ''}`}>
          <span className="m-steer-tag">{s.failed ? t('Not passed on') : t('Sent while working')}</span>
          {s.text}
        </div>
      ))}
      <div className="m-reply">
        <div className="m-meta">
          <span className={`m-dot ${run.state === 'running' ? 'running' : 'idle'}`} />
          {STATE[run.state]()}
          {run.steps.length > 0 && <span className="m-faint"> {t('Used {n} tools', { n: run.steps.length })}: {steps}</span>}
          {run.state === 'running' && (
            <button className="m-stop" onClick={() => void client.call({ m: 'stop', id: run.id }).catch(onError)}>
              {t('Stop')}
            </button>
          )}
        </div>
        {run.error && <p className="m-err">{run.error.user}</p>}
        {run.answer ? <Md text={run.answer} /> : run.state === 'running' ? <p className="m-faint">{t('Looking through your notes, chat and files…')}</p> : null}
      </div>
    </section>
  )
}

function Approvals({ list, client, onError }: { list: ApprovalInfo[]; client: MobileClient; onError(e: unknown): void }) {
  const a = list[0]
  const answer = (allow: boolean) => void client.call({ m: 'answer', id: a.id, allow }).catch(onError)
  return (
    <div className="m-approval">
      <strong>
        {t('The AI asks for approval')}
        {list.length > 1 ? ` (${list.length})` : ''}
      </strong>
      <div className="m-approval-title">{a.title}</div>
      {a.project?.name && <div className="m-faint">{a.project.name}</div>}
      <dl>
        {a.fields.slice(0, 6).map((f, i) => (
          <div key={i}>
            <dt>{f.label}</dt>
            <dd>
              {f.value}
              {f.more ? ` … (+${f.more})` : ''}
            </dd>
          </div>
        ))}
      </dl>
      <div className="m-approval-btns">
        <button className="m-btn ghost" onClick={() => answer(false)}>
          {t('Deny')}
        </button>
        <button className="m-btn" onClick={() => answer(true)}>
          {t('Allow')}
        </button>
      </div>
    </div>
  )
}
