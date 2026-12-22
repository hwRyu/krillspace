// 빠른 AI 질의 창: 전역 단축키(기본 Ctrl+Alt+Space, 맥 ⌃⇧Space)로 뜨는 작은 창의 화면(index.html#ask).
// 업무를 고르고(Tab: 이름으로 걸러 고른다. 처음은 지금 업무) 질문을 적어 Enter.
// 답은 그 업무의 새 대화로 남고(agent.run의 thread: 'new') 이 창에 바로 보인다. 이어서 적으면 그 대화에 이어진다.
// ↑↓로 그 업무의 진행 중인 대화를 골라 이어 말하거나(적고 Enter) 열어 볼 수 있다(빈 칸에서 Enter).
// ⌘/Ctrl+Enter 앱에서 열기, ⌘/Ctrl+N 새 질문, Esc 한 단계 뒤로(업무 고르기 → 적던 글 → 대화 → 닫기).
// 파일과 그림은 창에 끌어다 놓거나 칸에 붙여 넣는다. 다른 곳을 누르면 창이 숨으므로, 핀을 켜 두면 그대로 떠 있어 탐색기에서 끌어올 수 있다.
// 앱 창이 보던 대화와 지금 업무는 바꾸지 않는다. AI가 무언가를 바꾸려 하면 앱 창의 승인 창이 뜬다(여기서는 알리기만 한다).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentRun, AgentThread, AgentThreadInfo, AiConfigView, AiProject } from '../../shared/api'
import { findAppLinks, splitAppLinks } from '../../shared/applink'
import { t } from '../../shared/i18n'
import { refsText, taskPrompt } from './agentAsk'
import { AskChips, dropHandlers, pasteHandler, putMention, runRefs, useAskAttachments } from './AskAttach'
import { bridge, cmd, CommandError } from './api'
import { Icon, IconButton } from './Icon'
import { RunProgress, toolCount } from './RunProgress'
import { Markdown } from './Markdown'
import { TurnShows } from './TurnShows'
import { PathLinks, pathRenderers } from './PathLinks'
import { useLinkTitles } from './pins'
import { PeoplePicker, sigilAt, TagPicker, TagRulesButton } from './TagPicker'
import { TodoList } from './TodoList'

const mac = () => bridge.platform === 'darwin'
const mod = () => (mac() ? '⌘' : 'Ctrl+')
/** 목록에 보이는 진행 중인 대화 수 */
const MAX_ROWS = 30

const nameOf = (p: AiProject) => (p.id === 'default' ? t('Default project') : p.name)
const folderOf = (c: AiConfigView, p: AiProject) => (p.folder ? (c.folders.find((f) => f.id === p.folder)?.name ?? t('(Removed folder)')) : t('Notes folder'))
const textOf = (e: unknown) => (e instanceof CommandError ? e.message : t('Failed'))

/** 답의 글. krillspace:// 링크는 이름으로 보이고 누르면 앱 창에서 연다 */
function Answer({ text, from, onError }: { text: string; from: string; onError(e: unknown): void }) {
  const links = useMemo(() => findAppLinks(text), [text])
  const titles = useLinkTitles(links)
  const open = (link: string) => void cmd('ask.link', { link }).catch(onError)
  const renderText = (v: string) =>
    splitAppLinks(v).map((p, i) =>
      i % 2 === 1 ? (
        <a
          key={i}
          className="agent-link"
          href={p}
          title={p}
          onClick={(e) => {
            e.preventDefault()
            void cmd('ask.link', { link: p }).catch(() => undefined)
          }}
        >
          {titles.get(p)?.title || p}
        </a>
      ) : (
        <PathLinks key={i} text={p} from={from} onOpen={open} onError={onError} />
      ),
    )
  // 이 창에서는 앱의 링크만 연다(웹 주소는 글로 보인다)
  return (
    <div className="agent-answer md" data-testid="asker-answer">
      <Markdown text={text} renderText={renderText} onLink={(href) => (href.startsWith('krillspace://') ? open(href) : undefined)} {...pathRenderers({ from, onOpen: open, onError })} />
    </div>
  )
}

function Turn({ run, thread, onError }: { run: AgentRun; thread: AgentThread; onError(e: unknown): void }) {
  return (
    <li className={`agent-turn ${run.state}`} data-testid="asker-turn" data-state={run.state}>
      <div className="agent-turn-ask">
        {run.ask ?? run.title}
        {run.attach && run.attach.length > 0 && (
          <span className="agent-turn-attach" data-testid="asker-turn-attach">
            {run.attach.map((x, i) => (
              <span key={i} className="chip">
                <Icon name={x.link ? 'link' : x.name.startsWith('@') ? 'at' : 'attach'} /> {x.name}
              </span>
            ))}
          </span>
        )}
      </div>
      <div className="agent-turn-reply">
        <div className="agent-turn-meta">
          <span className={`term-dot ${run.state === 'running' ? 'working' : run.state === 'done' ? 'done' : 'waiting'}`} />
          {run.state !== 'done' && <span className={`agent-state ${run.state}`}>{run.state === 'running' ? t('Working…') : run.state === 'failed' ? t('Failed') : t('Stopped')}</span>}
          {run.steps.length > 0 && (
            <span className="faint agent-steps" title={run.steps.join(', ')}>
              {t('Used {n} tools', { n: toolCount(run) })}
            </span>
          )}
          <span className="spacer" />
          {run.state === 'running' && <IconButton icon="stop" label={t('Stop')} data-testid="asker-stop" onClick={() => void cmd('agent.stop', { id: run.id }).catch(onError)} />}
          {run.state !== 'running' && run.answer && <IconButton icon="copy" label={t('Copy the answer')} onClick={() => void navigator.clipboard.writeText(run.answer)} />}
        </div>
        <TodoList run={run} open={run.state === 'running'} />
        {run.error && <p className="agent-error">{run.error.user}</p>}
        {run.answer ? <Answer text={run.answer} from={`agent-${run.id}`} onError={onError} /> : null}
        {!run.limit && <RunProgress run={run} placeholder={t('Looking through your notes, chat and files…')} />}
        {/* 이 창에는 문서를 보이는 칸이 없다: 노트·파일은 앱 창에서, 글은 앱 창의 그 대화에서 */}
        <TurnShows items={run.shows} onOpen={(x) => void (x.kind === 'markdown' ? cmd('ask.open', { project: thread.project, id: thread.id }) : cmd('ask.link', { link: x.link })).catch(onError)} />
      </div>
    </li>
  )
}

export function QuickAsk() {
  const [config, setConfig] = useState<AiConfigView | null>(null)
  /** 사용자가 이 창에서 고른 업무(없으면 지금 업무) */
  const [picked, setPicked] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [filter, setFilter] = useState('')
  const [text, setText] = useState('')
  const [threads, setThreads] = useState<AgentThreadInfo[]>([])
  /** 목록에서 고른 줄: 0은 새 대화, 그 뒤는 진행 중인 대화 */
  const [sel, setSel] = useState(0)
  const [thread, setThread] = useState<AgentThread | null>(null)
  const [busy, setBusy] = useState(false)
  const [approvals, setApprovals] = useState<string[]>([])
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const pickInput = useRef<HTMLInputElement>(null)
  const turns = useRef<HTMLOListElement>(null)
  const list = useRef<HTMLUListElement>(null)

  const onError = useCallback((e: unknown) => setMsg({ text: textOf(e), error: true }), [])
  // # 자료·장소, @ 사람(앱 전체의 기호 규칙). / 할 일은 앱 창에서
  const attach = useAskAttachments(onError, 'asker', true)
  const [over, setOver] = useState(false)
  /** 핀: 다른 곳을 눌러도 숨지 않는다 */
  const [pinned, setPinned] = useState(false)
  const pin = () => void cmd('ask.pin', { on: !pinned }).then(() => setPinned(!pinned), onError)
  const [tag, setTag] = useState<{ sigil: '#' | '@'; key: boolean } | null>(null)
  const closeTag = (literal?: boolean) => {
    if (literal && tag?.key) setText((v) => v + tag.sigil)
    setTag(null)
    input.current?.focus()
  }
  const project = config ? (config.projects.some((p) => p.id === picked) ? picked! : config.current) : 'default'
  const cur = config?.projects.find((p) => p.id === project)
  const state = useRef({ project, thread, text })
  state.current = { project, thread, text }

  const loadConfig = useCallback(() => void cmd('ai.config', {}).then(setConfig, onError), [onError])
  const loadThreads = useCallback((p: string) => void cmd('agent.threads', { project: p }).then((l) => setThreads(l.filter((x) => !x.done).slice(0, MAX_ROWS)), onError), [onError])
  /** 보던 대화를 다시 읽는다(읽으면 "새 답" 표시가 지워진다. 창이 떠 있을 때만) */
  const reread = useCallback(() => {
    const th = state.current.thread
    if (!th || document.visibilityState !== 'visible') return
    void cmd('agent.readThread', { project: th.project, id: th.id }).then(setThread, () => setThread(null))
  }, [])

  useEffect(() => {
    document.documentElement.classList.add('quick-root')
    const shown = () => {
      setMsg(null)
      setPicking(false)
      // 하던 것이 없으면 지금 업무에서 시작한다
      if (!state.current.thread && !state.current.text) setPicked(null)
      loadConfig()
      loadThreads(state.current.project)
      reread()
      requestAnimationFrame(() => input.current?.focus())
    }
    shown()
    void cmd('ai.pending', {}).then((l) => setApprovals(l.map((x) => x.id)), () => undefined)
    return bridge.onEvent((e) => {
      if (e.name === 'ask.shown') shown()
      else if (e.name === 'ai.changed' && e.what === 'config') loadConfig()
      else if (e.name === 'ai.approval') setApprovals((a) => (a.includes(e.request.id) ? a : [...a, e.request.id]))
      else if (e.name === 'ai.approvalClosed') setApprovals((a) => a.filter((x) => x !== e.id))
      else if (e.name === 'agent.threads') {
        if (e.project === state.current.project) loadThreads(e.project)
        if (e.project === state.current.thread?.project) reread()
      } else if (e.name === 'agent.changed' && e.run.thread) {
        // 답이 쓰이는 중: 받은 것으로 그 차례만 고친다
        setThread((th) => (th && th.id === e.run.thread && th.runs.some((r) => r.id === e.run.id) ? { ...th, runs: th.runs.map((r) => (r.id === e.run.id ? e.run : r)) } : th))
      }
    })
  }, [loadConfig, loadThreads, reread])

  useEffect(() => {
    setSel(0)
    loadThreads(project)
  }, [project, loadThreads])
  useEffect(() => {
    if (picking) pickInput.current?.focus()
    else input.current?.focus()
  }, [picking, thread?.id])
  // 새 차례가 붙거나 답이 길어지면 아래로
  const tail = thread?.runs.at(-1)
  useEffect(() => {
    const el = turns.current
    if (el) el.scrollTop = el.scrollHeight
  }, [thread?.id, thread?.runs.length, tail?.answer.length, tail?.progress, tail?.state])
  useEffect(() => {
    list.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
  }, [sel, picking])

  const projects = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return (config?.projects ?? []).filter((p) => !q || nameOf(p).toLowerCase().includes(q) || (config ? folderOf(config, p).toLowerCase().includes(q) : false))
  }, [config, filter])
  const answering = !!thread?.runs.some((r) => r.state === 'running')

  const pick = (p: AiProject | undefined) => {
    if (!p) return
    setPicked(p.id)
    setPicking(false)
    setFilter('')
    setThread(null)
  }
  const view = (id: string) => void cmd('agent.readThread', { project, id }).then(setThread, onError)
  const send = () => {
    const body = text.trim()
    if (!body || busy || answering || attach.busy > 0) return
    const target = thread ? thread.id : sel === 0 ? 'new' : (threads[sel - 1]?.id ?? 'new')
    const at = thread?.project ?? project
    setBusy(true)
    setMsg(null)
    // # 으로 붙인 채널의 첫째가 이 일의 채널이다(그 채널의 팀 지침이 붙는다)
    const ch = attach.refs.find((r) => r.ws && r.channel)
    cmd('agent.run', {
      kind: 'task',
      prompt: taskPrompt(body + refsText(attach.refs)),
      title: `🤖 ${body.split('\n')[0].slice(0, 30)}`,
      project: at,
      ask: body,
      thread: target,
      ...(ch ? { ws: ch.ws!, channel: ch.channel! } : {}),
      ...(attach.files.length ? { attach: attach.files.map((f) => f.id) } : {}),
      ...(attach.refs.length ? { refs: runRefs(attach.refs) } : {}),
    })
      .then((run) => {
        setText('')
        attach.sent()
        return cmd('agent.readThread', { project: at, id: run.thread! }).then(setThread)
      })
      .catch(onError)
      .finally(() => setBusy(false))
  }
  /** 보던 대화(없으면 목록에서 고른 대화)를 앱 창의 AI 탭에서 연다 */
  const openTarget = thread ? { project: thread.project, id: thread.id } : sel > 0 && threads[sel - 1] ? { project, id: threads[sel - 1].id } : undefined
  const openInApp = () => openTarget && void cmd('ask.open', openTarget).catch(onError)
  const fresh = () => {
    setThread(null)
    setSel(0)
    setMsg(null)
  }

  const keys = (e: React.KeyboardEvent) => {
    // 한글을 조합하는 중의 Enter는 글자를 끝내는 것이다
    if (e.nativeEvent.isComposing) return
    // 고르기 창의 키는 그 창이 받는다
    if ((e.target as HTMLElement).closest?.('.ask-refs, .tag-rules-wrap')) return
    const cmdKey = mac() ? e.metaKey : e.ctrlKey
    if (e.key === 'Escape') {
      e.preventDefault()
      if (picking) setPicking(false)
      else if (text) setText('')
      else if (thread) fresh()
      else void cmd('ask.hide', {})
    } else if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault()
      setPicking((v) => !v)
      setSel(0)
    } else if (cmdKey && e.key.toLowerCase() === 'n') {
      e.preventDefault()
      fresh()
    } else if (picking) {
      if (e.key === 'ArrowDown') (e.preventDefault(), setSel((s) => Math.min(s + 1, projects.length - 1)))
      else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((s) => Math.max(s - 1, 0)))
      else if (e.key === 'Enter') (e.preventDefault(), pick(projects[sel]))
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (cmdKey) openInApp()
      else if (text.trim()) send()
      else if (!thread && sel > 0 && threads[sel - 1]) view(threads[sel - 1].id)
    } else if (!thread && !text.includes('\n') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      setSel((s) => Math.max(0, Math.min(threads.length, s + (e.key === 'ArrowDown' ? 1 : -1))))
    }
  }

  const placeholder = thread ? t('Continue this conversation') : sel > 0 && threads[sel - 1] ? t('Continue "{name}"', { name: threads[sel - 1].title.slice(0, 40) }) : t('Ask the AI about this work')
  return (
    <div className={`quick asker${thread ? ' conv' : ''}${over && !picking ? ' over' : ''}`} data-testid="asker" onKeyDown={keys} {...(picking ? {} : dropHandlers(attach, setOver))}>
      <div className="asker-head">
        <button type="button" className="chip asker-project" data-testid="asker-project" data-tip={`${t('Change the work')} (Tab)`} aria-expanded={picking} onClick={() => (setPicking((v) => !v), setSel(0))}>
          <Icon name="layers" />
          <span>{cur ? nameOf(cur) : ''}</span>
        </button>
        {picking ? (
          <input ref={pickInput} className="finder-input" data-testid="asker-filter" value={filter} placeholder={t('Find a work by name')} aria-label={t('Find a work by name')} onChange={(e) => (setFilter(e.target.value), setSel(0))} />
        ) : (
          <textarea ref={input} className="finder-input asker-input" data-testid="asker-input" rows={2} maxLength={20000} value={text}
            placeholder={placeholder}
            aria-label={t('Ask the AI')}
            onChange={(e) => setText(e.target.value)}
            onPaste={pasteHandler(attach)}
            onKeyDown={(e) => {
              const sig = e.nativeEvent.isComposing ? null : sigilAt(e.currentTarget, e.key)
              if (sig === '#' || sig === '@') (e.preventDefault(), e.stopPropagation(), setTag({ sigil: sig, key: true }))
            }}
          />
        )}
        {tag?.sigil === '#' && <TagPicker onPick={(r) => (attach.addRef(r), closeTag())} onClose={closeTag} />}
        {tag?.sigil === '@' && <PeoplePicker onPick={(r) => (attach.addRef(r), putMention(r, input.current, setText), closeTag())} onClose={closeTag} />}
        {!picking && <IconButton icon="hash" label={t('Point to a channel, message, form, note, file or event (or type #)')} data-testid="asker-tag" aria-pressed={tag?.sigil === '#'} onClick={() => setTag((v) => (v?.sigil === '#' ? null : { sigil: '#', key: false }))} />}
        {!picking && <TagRulesButton />}
        {!picking && <IconButton icon="agent" label={answering ? t('The AI is still answering') : `${t('Ask')} (Enter)`} data-testid="asker-send" disabled={!text.trim() || busy || answering || attach.busy > 0} onClick={send} />}
      </div>
      {!picking && <AskChips a={attach} />}

      {picking ? (
        <ul className="finder-list asker-list" ref={list} role="listbox" aria-label={t('Works')} data-testid="asker-projects">
          {projects.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === sel} className={i === sel ? 'selected' : ''} data-testid="asker-project-row" onMouseMove={() => i !== sel && setSel(i)} onClick={() => pick(p)}>
              <Icon name={p.folder ? 'folderOpen' : 'file'} />
              <span className="asker-row-name">{nameOf(p)}</span>
              <span className="faint asker-row-sub">{config ? folderOf(config, p) : ''}</span>
              {config?.current === p.id && <span className="chip">{t('Current')}</span>}
            </li>
          ))}
          {projects.length === 0 && <li className="empty">{t('No work with that name')}</li>}
        </ul>
      ) : thread ? (
        <>
          <div className="asker-conv-head">
            <strong className="agent-conv-title" data-testid="asker-title" title={thread.title}>
              {thread.title}
            </strong>
            <span className="spacer" />
            <IconButton icon="plus" label={`${t('New question')} (${mod()}N)`} data-testid="asker-new" onClick={fresh} />
          </div>
          <ol className="agent-turns asker-turns" ref={turns} data-testid="asker-turns">
            {thread.runs.map((r) => (
              <Turn key={r.id} run={r} thread={thread} onError={onError} />
            ))}
          </ol>
        </>
      ) : (
        <ul className="finder-list asker-list" ref={list} role="listbox" aria-label={t('Conversations of this work')} data-testid="asker-threads">
          <li role="option" aria-selected={sel === 0} className={sel === 0 ? 'selected' : ''} data-testid="asker-row-new" onMouseMove={() => sel !== 0 && setSel(0)} onClick={() => (setSel(0), input.current?.focus())}>
            <Icon name="plus" />
            <span className="asker-row-name">{t('Ask in a new conversation')}</span>
          </li>
          {threads.map((x, i) => (
            <li key={x.id} role="option" aria-selected={sel === i + 1} className={sel === i + 1 ? 'selected' : ''} data-testid="asker-row" data-state={x.running ? 'running' : x.unread ? 'unread' : 'idle'} onMouseMove={() => sel !== i + 1 && setSel(i + 1)} onClick={() => view(x.id)}>
              <span className={`term-dot ${x.running ? 'working' : x.unread ? 'done' : 'none'}`} />
              <span className="asker-row-name">{x.title}</span>
              <span className="faint asker-row-sub">{x.running ? t('Answering') : x.unread ? t('New answer') : t('{n} turns', { n: x.turns })}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="quick-bar">
        <IconButton icon="external" label={`${t('Open in the app')} (${mod()}Enter)`} data-testid="asker-open" disabled={!openTarget} onClick={openInApp} />
        <IconButton icon="pin" label={pinned ? t('Pinned: stays open when you click elsewhere. Click to unpin') : t('Keep this window open when you click elsewhere (to drag files in)')} data-testid="asker-pin" aria-pressed={pinned} className={pinned ? 'on' : undefined} onClick={pin} />
        {approvals.length > 0 && (
          <button type="button" className="chip asker-approval" data-testid="asker-approval" onClick={() => void cmd('ask.link', {}).catch(onError)}>
            {t('The AI is waiting for your approval in the app')}
          </button>
        )}
        <span className={`quick-msg${msg?.error ? ' error' : ''}`} data-testid="asker-msg" role="status">
          {msg?.text ?? (picking ? t('↑↓ choose · Enter select · Esc back') : thread ? t('Enter send · Esc back to the list') : t('Enter ask · Tab change the work · ↑↓ continue a conversation'))}
        </span>
      </div>
    </div>
  )
}
