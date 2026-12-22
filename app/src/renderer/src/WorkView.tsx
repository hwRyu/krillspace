// "작업" 탭: AI가 머무는 자리이자 앱의 첫 화면.
// 본문(WorkMain)의 배치: 스크롤은 본문 하나뿐이다(답과 대화 안에 따로 스크롤을 두지 않는다).
//   - 위(고정): 지금 업무, 보기 고르기(대화 | 결과 | AI 기록), 오늘 칸 여닫기
//   - 가운데(스크롤): 지금 대화, 또는 맡긴 일의 결과 카드, 또는 AI 기록
//   - 아래(고정): 제안·프롬프트와 맡기는 칸. 대화가 길어도 늘 같은 자리에 있다
//   - 오른쪽 칸(여닫음): 오늘(나를 기다리는 것, 오늘 일정, 할 일, 읽지 않은 대화). 대화를 내려도 그대로 보인다
// 맡긴 일은 앱이 터미널 에이전트를 뒤에서 돌리고(agent.run) 진행과 답을 결과 카드로 보인다. 터미널은 "터미널에서 이어 하기"를 누를 때만 연다.
// 맡기는 칸과 업무 프롬프트로 보낸 것은 지금 업무의 지금 대화(Conversation)에 차례로 쌓이고, 에이전트는 앞 대화를 이어 받는다(agent.thread).
// 업무 하나에 대화가 여럿이고(왼쪽 칸의 업무 아래 목록에서 오간다) 따로 돈다. 대화 머리(ConvHead)에서 이름을 바꾸고 완료로 접는다.
// 브리핑·회의 준비처럼 한 번 돌고 끝나는 것과 다른 화면에서 맡긴 일은 결과 카드로 모인다.
// 다른 화면의 ✨ 메뉴에서 맡긴 일도 이 탭으로 모인다(App.tsx의 onAskAgent).
// 왼쪽 칸(WorkSide): 업무 목록(누르면 지금 업무), AI가 보는 자료, 터미널에서 직접 띄운 에이전트들의 상태와 "항상 허용"으로 기억한 권한.
// 본문 위의 지금 업무 칸(ProjectPage)에서 그 업무의 지침과 작업 폴더의 파일을 고친다.
// 브리핑은 앱이 가진 자료(일정·할 일·채널의 읽지 않은 수·승인 대기)를 그대로 모아 보이고, 요약은 사용자가 누를 때만 에이전트에게 맡긴다(briefPrompt).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { WorkShows, type WorkShow } from './WorkShows'
import type { AgentShow, AgentRun, AgentSteer, AgentThread, ArtifactInfo, AiChange, AiInspect, AiSharedLayer, ApprovalInfo, CalendarEvent, ChannelInfo, TaskItem, TermInfo, WorkspaceInfo } from '../../shared/api'

import { findAppLinks, splitAppLinks } from '../../shared/applink'
import { t } from '../../shared/i18n'
import { eventLink } from '../../shared/remind'
import { askAgent, briefPrompt, meetingPrepPrompt, missedPrompt, promptRequest, refsText, taskPrompt } from './agentAsk'
import { AskChips, dropHandlers, pasteHandler, putMention, runRefs, useAskAttachments } from './AskAttach'
import { ActionPicker, PeoplePicker, sigilAt, TagPicker, TagRulesButton, type ActionItem } from './TagPicker'
import { AgentSetupNotice, type TerminalTyper } from './AgentSetup'
import { AgentName, AgentPicker, useNewAgent } from './AgentPick'
import { TurnShows } from './TurnShows'
import { ArtifactGallery, TurnArtifacts, useArtifacts } from './ArtifactView'
import { TodoList } from './TodoList'
import { AgentModeButton, MODE_INFO, usePendingMode } from './AgentMode'
import { ChangeList, changesByRun, useAiChanges } from './AiChanges'
import { SchedulesView } from './Schedules'
import { AiHistoryList, useAiConfig } from './AiSettings'
import { bridge, cmd, CommandError } from './api'
import { eventsOn, meetingInfo, spanOf, timeText } from './Calendar'
import { channelTitle } from './ChatExtras'
import { isMacUi, keyLabel, matchesKey } from '../../shared/shortcuts'
import { Icon, IconButton } from './Icon'
import { RunProgress, toolCount } from './RunProgress'
import { Markdown } from './Markdown'
import { commandTitle } from './Palette'
import { PathLinks, pathRenderers } from './PathLinks'
import { PluginPanel } from './PluginPanel'
import { PLUGIN_ICONS, type PluginInfo } from '../../shared/plugins'
import { useLinkTitles } from './pins'
import { ProjectList, ProjectPage } from './ProjectPanel'
import { Tour, useTour, type TourStep } from './Tour'
import { ThreadMcpButton, pluginServers, useProjectMcp } from './WorkMcp'
import { useMissingVars } from './WorkDialog'
import { ComposerPluginButton, ThreadPluginsButton, ThreadWidgets, projectPluginsOf, threadPluginsOf, usePendingThreadPlugins } from './WorkPlugins'
import { openProjectSettings } from './goto'

const STATE: Record<TermInfo['state'], () => string> = {
  idle: () => t('Idle'),
  working: () => t('Working'),
  waiting: () => t('Waiting for you'),
  done: () => t('Finished'),
}

/** 끼어든 말이 에이전트에 닿았는지(AgentSteer.ack) */
const STEER_ACK: Record<NonNullable<AgentSteer['ack']>, () => string> = {
  waiting: () => t('Waiting'),
  read: () => t('Passed on'),
  unknown: () => t('Not confirmed'),
}
const steerTip = (ack: AgentSteer['ack']) =>
  ack === 'read'
    ? t('The AI got this and works it into this answer.')
    : ack === 'unknown'
      ? t('The answer finished before the AI said it got this. If the answer does not reflect it, send it again.')
      : ack === 'waiting'
        ? t('Sent while the AI was working. The AI has not picked it up yet; it reads it at its next step.')
        : t('Sent while the AI was working. It reads this at its next step.')

export const RUN_STATE: Record<AgentRun['state'], () => string> = {
  running: () => t('Working…'),
  done: () => t('Answered'),
  failed: () => t('Failed'),
  stopped: () => t('Stopped'),
}

/** 브리핑의 한 칸에 보일 줄 수(넘치면 "외 n개") */
/** / 고르기 창의 명령 설명: 뒤에 쓸 것(argument-hint)과 설명 */
const commandTip = (c: { description?: string; hint?: string }): string | undefined => [c.hint, c.description].filter(Boolean).join(' · ') || undefined
const BRIEF_ROWS = 6

/** 답의 글. krillspace:// 링크는 이름으로 보이고 누르면 연다. 파일 경로도 누르면 그 실행의 폴더 기준으로 찾아 연다(from: agent-<실행 ID>) */
export function Answer({ text, from, onOpenLink, onError }: { text: string; from: string; onOpenLink(link: string): void; onError(e: unknown): void }) {
  const links = useMemo(() => findAppLinks(text), [text])
  const titles = useLinkTitles(links)
  // 보통 글 속의 앱 링크와 파일 경로(마크다운의 [글](주소)는 Markdown이 그린다)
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
            onOpenLink(p)
          }}
        >
          {titles.get(p)?.title || p}
        </a>
      ) : (
        <PathLinks key={i} text={p} from={from} onOpen={onOpenLink} onError={onError} />
      ),
    )
  return (
    <div className="agent-answer md" data-testid="agent-answer">
      <Markdown text={text} renderText={renderText} onLink={onOpenLink} {...pathRenderers({ from, onOpen: onOpenLink, onError })} />
    </div>
  )
}

function RunCard({ run, changes, open, onToggle, onOpenLink, onError, onContinue }: { run: AgentRun; changes?: AiChange[]; open: boolean; onToggle(): void; onOpenLink(link: string): void; onError(e: unknown): void; onContinue(r: AgentRun): void }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (run.state !== 'running') return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [run.state])
  const secs = Math.max(0, Math.round(((run.endedAt ?? now) - run.startedAt) / 1000))
  const last = run.steps.slice(-3)
  return (
    <li className={`agent-run ${run.state}`} data-testid="agent-run" data-state={run.state}>
      <div className="agent-run-head">
        <button className="agent-run-title" onClick={onToggle} aria-expanded={open}>
          <span className={`term-dot ${run.state === 'running' ? 'working' : run.state === 'done' ? 'done' : 'waiting'}`} />
          <span className="agent-name">{run.title}</span>
          <span className={`agent-state ${run.state}`}>{RUN_STATE[run.state]()}</span>
          {run.project && (
            <span className="chip agent-run-project" data-testid="agent-run-project">
              {run.project}
            </span>
          )}
          <span className="faint">{t('{n}s', { n: secs })}</span>
        </button>
        {run.state === 'running' && <IconButton icon="stop" label={t('Stop')} data-testid="agent-run-stop" onClick={() => void cmd('agent.stop', { id: run.id }).catch(onError)} />}
        {run.state !== 'running' && run.answer && <IconButton icon="copy" label={t('Copy the answer')} onClick={() => void navigator.clipboard.writeText(run.answer)} />}
        {run.state !== 'running' && run.session && <IconButton icon="terminal" label={t('Continue in the terminal')} data-testid="agent-run-continue" onClick={() => onContinue(run)} />}
        {run.state !== 'running' && <IconButton icon="close" label={t('Remove')} data-testid="agent-run-remove" onClick={() => void cmd('agent.remove', { id: run.id }).catch(onError)} />}
      </div>
      {open && (
        <div className="agent-run-body">
          {run.steps.length > 0 && (
            <p className="faint agent-steps" data-testid="agent-steps">
              {t('Used {n} tools', { n: toolCount(run) })}: {last.join(', ')}
              {run.steps.length > last.length ? '…' : ''}
            </p>
          )}
          <TodoList run={run} open />
          {run.limit ? <LimitCard run={run} onError={onError} /> : run.error && <p className="agent-error">{run.error.user}</p>}
          {run.limit ? null : run.answer ? <Answer text={run.answer} from={`agent-${run.id}`} onOpenLink={onOpenLink} onError={onError} /> : null}
          {!run.limit && <RunProgress run={run} placeholder={t('Looking through your notes, chat and files…')} />}
          {changes && <ChangeList changes={changes} onOpenLink={onOpenLink} onError={onError} />}
        </div>
      )}
    </li>
  )
}

/** 풀리는 시각: 오늘이면 시각만, 다른 날이면 날짜와 시각 */
function resetText(at: number): string {
  const d = new Date(at)
  const same = d.toDateString() === new Date().toDateString()
  return same ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/**
 * 에이전트의 사용 한도에 닿은 차례(AGENT-0033): 풀리는 시각, 풀리면 자동으로 이어서 할지(켜면 앱이 그 시각에 다시 보낸다),
 * 오른쪽 아래의 다시 시도(같은 말을 같은 대화에 다시 보낸다). 다시 보낸 뒤에는 그렇다고만 보인다
 */
function LimitCard({ run, onError }: { run: AgentRun; onError(e: unknown): void }) {
  const limit = run.limit!
  const [busy, setBusy] = useState(false)
  const act = (p: Promise<unknown>) => {
    setBusy(true)
    void p.catch(onError).finally(() => setBusy(false))
  }
  return (
    <div className="agent-limit-card" data-testid="agent-limit-card">
      <div className="agent-limit-head">
        <Icon name="clock" />
        <strong>{t("You've reached the agent's usage limit")}</strong>
      </div>
      <p className="agent-limit-when" data-testid="agent-limit-when">
        {limit.resetAt ? t('It resets at {time}.', { time: resetText(limit.resetAt) }) : t("The agent didn't say when it resets.")}
      </p>
      {run.answer && <p className="faint agent-limit-said">{run.answer}</p>}
      {limit.retried ? (
        <p className="faint" data-testid="agent-limit-retried">
          {t('Sent again below.')}
        </p>
      ) : (
        <div className="agent-limit-foot">
          <label className="check" title={limit.resetAt ? undefined : t("The agent didn't say when it resets.")}>
            <input type="checkbox" data-testid="agent-limit-auto" checked={!!limit.auto} disabled={busy || !limit.resetAt} onChange={(e) => act(cmd('agent.autoRetry', { id: run.id, on: e.target.checked }))} />
            <span>{t('Continue automatically when the limit resets')}</span>
          </label>
          <span className="spacer" />
          <button className="primary" data-testid="agent-limit-retry" disabled={busy} onClick={() => act(cmd('agent.retry', { id: run.id }))}>
            {t('Retry')}
          </button>
        </div>
      )}
    </div>
  )
}

/** 업무 대화의 한 차례: 사용자가 쓴 말과 에이전트의 답 */
function Turn({ run, changes, artifacts, last, onOpenShow, onOpenLink, onError, onContinue, onProceed }: { run: AgentRun; changes?: AiChange[]; artifacts: ArtifactInfo[]; last: boolean; onOpenShow(x: AgentShow): void; onOpenLink(link: string): void; onError(e: unknown): void; onContinue(r: AgentRun): void; onProceed?(): void }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (run.state !== 'running') return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [run.state])
  const secs = Math.max(0, Math.round(((run.endedAt ?? now) - run.startedAt) / 1000))
  const last3 = run.steps.slice(-3)
  // 계획만으로 받은 마지막 답: 이대로 진행하면 보통 모드로 같은 대화에 이어 실행한다
  const canProceed = last && !!onProceed && run.mode === 'plan' && run.state === 'done' && !!run.answer
  return (
    <li className={`agent-turn ${run.state}`} data-testid="agent-run" data-state={run.state}>
      <div className="agent-turn-ask" data-testid="agent-turn-ask">
        {run.ask ?? run.title}
        {run.attach && run.attach.length > 0 && (
          <span className="agent-turn-attach" data-testid="agent-turn-attach">
            {run.attach.map((x, i) =>
              x.link ? (
                <button key={i} className="chip" title={x.link} onClick={() => onOpenLink(x.link!)}>
                  <Icon name="link" /> {x.name}
                </button>
              ) : (
                <span key={i} className="chip" data-testid={x.name.startsWith('@') ? 'agent-turn-person' : undefined}>
                  <Icon name={x.name.startsWith('@') ? 'at' : 'attach'} /> {x.name}
                </span>
              ),
            )}
          </span>
        )}
      </div>
      {run.steers?.map((s, i) => (
        <div key={i} className={`agent-turn-ask agent-turn-steer${s.failed ? ' failed' : ''}`} data-testid="agent-turn-steer" data-failed={s.failed ? 'yes' : 'no'} data-ack={s.ack ?? ''}>
          <span className="agent-steer-tag" data-tip={s.failed ? t('The answer had already finished, so this did not reach the AI. Send it again.') : steerTip(s.ack)}>
            <Icon name="reply" /> {s.failed ? t('Not passed on') : t('Sent while working')}
            {!s.failed && s.ack && (
              <span className={`agent-steer-ack ${s.ack}`} data-testid="agent-steer-ack">
                {s.ack === 'read' && <Icon name="check" />}
                {STEER_ACK[s.ack]()}
              </span>
            )}
          </span>
          {s.text}
        </div>
      ))}
      <div className="agent-turn-reply">
        <div className="agent-turn-meta">
          <span className={`term-dot ${run.state === 'running' ? 'working' : run.state === 'done' ? 'done' : 'waiting'}`} />
          {run.state !== 'done' && <span className={`agent-state ${run.state}`}>{RUN_STATE[run.state]()}</span>}
          {run.mode && (
            <span className={`agent-turn-mode mode-${run.mode}`} data-testid="agent-turn-mode" data-tip={MODE_INFO[run.mode].detail()}>
              <Icon name={MODE_INFO[run.mode].icon} /> {MODE_INFO[run.mode].name()}
            </span>
          )}
          {run.steps.length > 0 && (
            <span className="faint agent-steps" data-testid="agent-steps" title={run.steps.join(', ')}>
              {t('Used {n} tools', { n: toolCount(run) })}: {last3.join(', ')}
              {run.steps.length > last3.length ? '…' : ''}
            </span>
          )}
          <span className="faint">{t('{n}s', { n: secs })}</span>
          <span className="spacer" />
          {run.state === 'running' && <IconButton icon="stop" label={t('Stop')} data-testid="agent-run-stop" onClick={() => void cmd('agent.stop', { id: run.id }).catch(onError)} />}
          {run.state !== 'running' && run.answer && <IconButton icon="copy" label={t('Copy the answer')} onClick={() => void navigator.clipboard.writeText(run.answer)} />}
          {last && run.state !== 'running' && run.session && <IconButton icon="terminal" label={t('Continue in the terminal')} data-testid="agent-run-continue" onClick={() => onContinue(run)} />}
        </div>
        <TodoList run={run} open={last || run.state === 'running'} />
        {run.limit ? <LimitCard run={run} onError={onError} /> : run.error && <p className="agent-error">{run.error.user}</p>}
        {run.limit ? null : run.answer ? <Answer text={run.answer} from={`agent-${run.id}`} onOpenLink={onOpenLink} onError={onError} /> : null}
          {!run.limit && <RunProgress run={run} placeholder={t('Looking through your notes, chat and files…')} />}
        <TurnShows items={run.shows} onOpen={onOpenShow} />
        <TurnArtifacts run={run.id} items={artifacts} onOpenLink={onOpenLink} />
        {changes && <ChangeList changes={changes} onOpenLink={onOpenLink} onError={onError} />}
        {canProceed && (
          <div className="agent-proceed">
            <button className="primary" data-testid="agent-plan-proceed" onClick={onProceed}>
              <Icon name="check" /> {t('Go ahead with this plan')}
            </button>
          </div>
        )}
      </div>
    </li>
  )
}

/** 그 업무의 지금 대화. 차례가 바뀌면(agent.changed) 고친다 */
function useThread(project: string | undefined, onError: (e: unknown) => void): [AgentThread | null, () => void] {
  const [thread, setThread] = useState<AgentThread | null>(null)
  // 읽기를 여러 번 걸면 늦게 온 예전 답이 새 답을 덮지 않게, 마지막에 건 읽기의 답만 쓴다
  const seq = useRef(0)
  const load = useCallback(() => {
    const mine = ++seq.current
    if (!project) return setThread(null)
    void cmd('agent.thread', { project }).then((th) => mine === seq.current && setThread(th), onError)
  }, [project, onError])
  useEffect(() => {
    load()
    return bridge.onEvent((e) => {
      // 목록·상태가 바뀜(새 대화, 다른 대화 열기, 이름, 완료, 차례의 시작과 끝): 다시 읽는다
      if (e.name === 'agent.threads') return void (e.project === project && load())
      // 답이 쓰이는 중: 받은 것으로 그 차례만 고친다
      if (e.name !== 'agent.changed' || !e.run.thread) return
      // 지금 들고 있는 대화를 기준으로 고친다(다른 대화로 막 옮긴 참이면 그 대화를 예전 대화로 되돌리지 않게, 그릴 때의 값이 아니라 최신 값을 본다)
      const run = e.run
      setThread((th) => (th && th.id === run.thread && th.runs.some((r) => r.id === run.id) ? { ...th, runs: th.runs.map((r) => (r.id === run.id ? run : r)) } : th))
    })
  }, [load, project])
  return [thread, load]
}

/** 대화 머리: 이름(바꿀 수 있음), 완료로 접기·다시 꺼내기, 지우기 */
function ConvHead({ thread, onError }: { thread: AgentThread; onError(e: unknown): void }) {
  const [name, setName] = useState<string | null>(null)
  useEffect(() => setName(null), [thread.id])
  const busy = thread.runs.some((r) => r.state === 'running')
  const ids = { project: thread.project, id: thread.id }
  const save = () => {
    const title = (name ?? '').trim()
    setName(null)
    if (title && title !== thread.title) void cmd('agent.renameThread', { ...ids, title }).catch(onError)
  }
  return (
    <div className="agent-conv-head" data-testid="agent-conv-head">
      {name === null ? (
        <>
          <strong className="agent-conv-title" data-testid="agent-conv-title" title={thread.title}>
            {thread.title}
          </strong>
          {thread.done && <span className="chip agent-conv-done">{t('Folded as done')}</span>}
          <IconButton icon="edit" label={t('Rename this conversation')} data-testid="agent-conv-rename" onClick={() => setName(thread.title)} />
        </>
      ) : (
        <input
          className="agent-conv-name"
          data-testid="agent-conv-name"
          autoFocus
          maxLength={80}
          value={name}
          aria-label={t('Conversation name')}
          onChange={(e) => setName(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') save()
            else if (e.key === 'Escape') setName(null)
          }}
        />
      )}
      <span className="spacer" />
      {thread.agent && <AgentName thread={thread} agent={thread.agent} onError={onError} />}
      <IconButton
        icon="pin"
        className={thread.pinned ? 'on' : ''}
        label={thread.pinned ? t('Unpin this conversation') : t('Pin this conversation to the top')}
        aria-pressed={thread.pinned}
        data-testid="agent-conv-pin"
        onClick={() => void cmd('agent.pinThread', { ...ids, pinned: !thread.pinned }).catch(onError)}
      />
      {thread.done ? (
        <IconButton icon="reset" label={t('Reopen this conversation')} data-testid="agent-conv-reopen" onClick={() => void cmd('agent.setThreadDone', { ...ids, done: false }).catch(onError)} />
      ) : (
        <IconButton icon="check" label={busy ? t('The AI is still answering') : t('Mark done: fold it away (kept, not deleted)')} data-testid="agent-conv-done" disabled={busy} onClick={() => void cmd('agent.setThreadDone', { ...ids, done: true }).catch(onError)} />
      )}
      <IconButton
        icon="trash"
        label={t('Delete this conversation')}
        data-testid="agent-conv-remove"
        disabled={busy}
        onClick={() => {
          if (!window.confirm(t('Delete the conversation "{name}"? The AI will no longer continue it from here.', { name: thread.title.slice(0, 60) }))) return
          void cmd('agent.removeThread', ids).catch(onError)
        }}
      />
    </div>
  )
}

/** 업무 대화: 차례들(오래된 것이 위). 새 차례가 오면 맨 아래로 */
function Conversation({ thread, changes, artifacts, onOpenShow, onOpenLink, onError, onContinue, onProceed }: { thread: AgentThread; changes: Map<string, AiChange[]>; artifacts: ArtifactInfo[]; onOpenShow(x: AgentShow): void; onOpenLink(link: string): void; onError(e: unknown): void; onContinue(r: AgentRun): void; onProceed(): void }) {
  const box = useRef<HTMLOListElement>(null)
  const last = thread.runs.at(-1)
  // 스크롤은 본문 하나다. 새 차례가 오면 맨 아래로 가고, 답이 쓰이는 동안에는 아래를 보고 있을 때만 따라 내려간다(위를 읽는 중이면 두지 않는다)
  const pane = () => box.current?.closest<HTMLElement>('.work-scroll')
  useEffect(() => {
    const el = pane()
    if (el) el.scrollTop = el.scrollHeight
  }, [thread.id, thread.runs.length])
  useEffect(() => {
    const el = pane()
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight
  }, [last?.answer.length, last?.progress, last?.waiting, last?.state])
  return (
    <section className="agent-conv" data-testid="agent-conv" aria-label={t('Conversation')}>
      <ConvHead thread={thread} onError={onError} />
      <ol className="agent-turns" ref={box}>
        {thread.runs.map((r) => (
          <Turn key={r.id} run={r} changes={changes.get(r.id)} artifacts={artifacts} last={r === last} onOpenShow={onOpenShow} onOpenLink={onOpenLink} onError={onError} onContinue={onContinue} onProceed={onProceed} />
        ))}
      </ol>
      {last && last.state !== 'running' && !thread.remembers && (
        <p className="faint agent-conv-note" data-testid="agent-conv-fresh">
          {t("The AI won't see the messages above: your next message starts it fresh.")}
        </p>
      )}
    </section>
  )
}

// ─── 오늘 브리핑 ───────────────────────────────────────────

interface UnreadChannel {
  ws: WorkspaceInfo
  c: ChannelInfo
}

interface Brief {
  /** 오늘 일정. 읽지 못했으면 null */
  events: CalendarEvent[] | null
  /** 끝내지 않은 할 일(기한 순). 읽지 못했으면 null */
  tasks: TaskItem[] | null
  /** 읽지 않은 글이 있는 채널(멘션 많은 순) */
  chats: UnreadChannel[]
}

const pad = (n: number) => String(n).padStart(2, '0')
const dayKeyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** 오늘 브리핑의 자료. 처음, 1분마다, 일정·할 일·채팅이 바뀌면(1초 모아서) 다시 읽는다 */
function useBriefing(): [Brief | null, () => void] {
  const [brief, setBrief] = useState<Brief | null>(null)
  const load = useCallback(() => {
    void (async () => {
      const now = new Date()
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate())
      const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1)
      const [ev, tasks, wss] = await Promise.all([
        cmd('calendar.events', { from: from.toISOString(), to: to.toISOString() }).catch(() => null),
        cmd('tasks.list', { done: false }).catch(() => null),
        cmd('ws.list', {}).catch(() => [] as WorkspaceInfo[]),
      ])
      const lists = await Promise.all(
        wss
          .filter((w) => w.phase === 'active' || w.phase === 'readonly')
          .map((w) =>
            cmd('chat.channels', { ws: w.id }).then(
              (l) => l.map((c) => ({ ws: w, c })),
              () => [] as UnreadChannel[],
            ),
          ),
      )
      const chats = lists
        .flat()
        .filter(({ c }) => c.unread > 0 && !c.archived && !c.left && (c.notify !== 'mute' || c.mentions > 0))
        .sort((a, b) => b.c.mentions - a.c.mentions || b.c.unread - a.c.unread || b.c.lastAt - a.c.lastAt)
      const open = (tasks?.tasks ?? []).filter((x) => !x.done)
      // 기한이 있는 것을 기한 순으로 먼저, 기한이 없는 것은 뒤에
      open.sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'))
      setBrief({ events: ev ? eventsOn(ev.events, now) : null, tasks: tasks ? open : null, chats })
    })()
  }, [])
  useEffect(() => {
    load()
    let timer: ReturnType<typeof setTimeout> | undefined
    const soon = () => {
      clearTimeout(timer)
      timer = setTimeout(load, 1000)
    }
    const off = bridge.onEvent((e) => {
      if (e.name === 'calendar.changed' || e.name === 'tasks.changed' || e.name === 'chat.changed') soon()
    })
    const every = setInterval(load, 60_000)
    return () => (off(), clearTimeout(timer), clearInterval(every))
  }, [load])
  return [brief, load]
}

function BriefCard({ title, icon, count, testid, children, empty, more, wide }: { title: string; icon: string; count?: number; testid: string; children: React.ReactNode; empty?: string; more?: number; wide?: boolean }) {
  return (
    <section className={`brief-card${wide ? ' wide' : ''}`} data-testid={testid}>
      <h4>
        <Icon name={icon} />
        <span>{title}</span>
        {count ? <span className="brief-count">{count}</span> : null}
      </h4>
      {empty ? <p className="faint brief-empty">{empty}</p> : <ul className="brief-list">{children}</ul>}
      {more ? <p className="faint brief-more">{t('and {count} more', { count: more })}</p> : null}
    </section>
  )
}

function Briefing({ brief, pending, waiting, onOpenLink, onError, onCalendar }: { brief: Brief | null; pending: ApprovalInfo[]; waiting: TermInfo[]; onOpenLink(link: string): void; onError(e: unknown): void; onCalendar(): void }) {
  const now = Date.now()
  const today = dayKeyOf(new Date())
  if (!brief) return <p className="faint">{t('Reading today…')}</p>
  const events = brief.events ?? []
  const tasks = brief.tasks ?? []
  const needs = pending.length + waiting.length
  return (
    <div className="brief-grid" data-testid="briefing">
      {needs > 0 && (
      <BriefCard title={t('Needs you')} icon="bell" testid="brief-needs" count={needs} wide>
        {pending.map((p) => (
          <li key={p.id} className="brief-row" data-testid="brief-approval">
            <span className="term-dot waiting" />
            <span className="brief-main">{t('Approve: {action}', { action: commandTitle(p.title) })}</span>
            <span className="faint">{p.origin !== 'app' ? p.origin : ''}</span>
          </li>
        ))}
        {waiting.map((x) => (
          <li key={x.id} className="brief-row">
            <button className="brief-main" onClick={() => onOpenLink(x.link)} title={t('Show this terminal')}>
              <span className="term-dot waiting" /> {t('{agent} is waiting in the terminal', { agent: x.agent ?? x.title })}
            </button>
          </li>
        ))}
      </BriefCard>
      )}
      <BriefCard
        title={t('Today\'s schedule')}
        icon="calendar"
        testid="brief-events"
        count={events.length}
        empty={brief.events === null ? t('Could not read the calendar.') : events.length === 0 ? t('No events today.') : undefined}
        more={Math.max(0, events.length - BRIEF_ROWS)}
      >
        {events.slice(0, BRIEF_ROWS).map((e) => {
          const past = spanOf(e)[1] <= now && !e.allDay
          return (
            <li key={`${e.source}:${e.id}`} className={`brief-row${past ? ' past' : ''}`} data-testid="brief-event">
              <button className="brief-main" onClick={() => onOpenLink(eventLink(e.source, e.id, e.start, e.allDay))}>
                <span className="brief-time">{timeText(e)}</span>
                <span className="brief-text">{e.title || t('(Untitled)')}</span>
              </button>
              {!past && <IconButton icon="agent" label={t('Prepare for this event')} data-testid="brief-prep" onClick={() => askAgent(meetingPrepPrompt(meetingInfo(e)))} />}
            </li>
          )
        })}
      </BriefCard>
      <BriefCard
        title={t('Tasks')}
        icon="todo"
        testid="brief-tasks"
        count={tasks.length}
        empty={brief.tasks === null ? t('Could not read tasks.') : tasks.length === 0 ? t('No open tasks.') : undefined}
        more={Math.max(0, tasks.length - BRIEF_ROWS)}
      >
        {tasks.slice(0, BRIEF_ROWS).map((x) => {
          const late = !!x.due && x.due < today
          return (
            <li key={`${x.source}:${x.id}`} className="brief-row" data-testid="brief-task">
              <input
                type="checkbox"
                aria-label={t('Mark as done')}
                data-testid="brief-task-done"
                onChange={() => void cmd('tasks.update', { source: x.source, id: x.id, done: true }).catch(onError)}
              />
              <button className="brief-main" onClick={() => (x.link?.startsWith('krillspace://') ? onOpenLink(x.link) : onCalendar())}>
                <span className="brief-text">{x.title}</span>
              </button>
              {x.due && <span className={`brief-due${late ? ' late' : x.due === today ? ' today' : ''}`}>{late ? t('Overdue') : x.due === today ? t('Today') : x.due.slice(5).replace('-', '/')}</span>}
            </li>
          )
        })}
      </BriefCard>
      <BriefCard
        title={t('Unread chat')}
        icon="chat"
        testid="brief-chat"
        count={brief.chats.length}
        empty={brief.chats.length === 0 ? t('You are all caught up.') : undefined}
        more={Math.max(0, brief.chats.length - BRIEF_ROWS)}
      >
        {brief.chats.slice(0, BRIEF_ROWS).map(({ ws, c }) => (
          <li key={`${ws.id}:${c.id}`} className="brief-row" data-testid="brief-channel">
            <button className="brief-main" onClick={() => onOpenLink(c.link)}>
              <span className="brief-text">
                {c.kind === 'dm' ? '@' : ''}
                {channelTitle(c)}
              </span>
              <span className="faint">{ws.name}</span>
            </button>
            <span className={`brief-badge${c.mentions > 0 ? ' mention' : ''}`}>{c.mentions > 0 ? `@${c.mentions}` : c.unread}</span>
            {ws.aiAccess && !c.aiHidden && (
              <IconButton icon="agent" label={t('Summarize what I missed')} data-testid="brief-missed" onClick={() => askAgent(missedPrompt({ ws: ws.id, channel: c.id, name: channelTitle(c), link: c.link, unread: c.unread }))} />
            )}
          </li>
        ))}
      </BriefCard>
    </div>
  )
}

// ─── AI 제안 ───────────────────────────────────────────

interface Suggestion {
  key: string
  label: string
  title: string
  run(): void
}

/** 오늘의 자료에서 AI에게 바로 맡길 만한 일을 고른다: 오늘 브리핑, 다음 회의 준비, 멘션이 있는(없으면 가장 많이 쌓인) 채널의 놓친 대화, 밀린 할 일 정리 */
function suggestionsOf(brief: Brief | null, briefMe: () => void): Suggestion[] {
  if (!brief) return []
  const now = Date.now()
  const today = dayKeyOf(new Date())
  const out: Suggestion[] = [{ key: 'brief', label: `☀️ ${t('Brief me on today')}`, title: t('The agent reads today\'s schedule, tasks and unread chat and tells you what needs you first. It changes nothing.'), run: briefMe }]
  const next = (brief.events ?? []).find((e) => !e.allDay && spanOf(e)[0] > now)
  if (next) {
    const name = next.title || t('(Untitled)')
    out.push({ key: 'prep', label: `🗓 ${t('Prepare for {title} ({time})', { title: name.slice(0, 30), time: timeText(next) })}`, title: t('Find related notes, chat and tasks and write a short brief'), run: () => askAgent(meetingPrepPrompt(meetingInfo(next))) })
  }
  const chat = brief.chats.find(({ ws, c }) => ws.aiAccess && !c.aiHidden)
  if (chat) {
    const name = channelTitle(chat.c)
    out.push({ key: 'missed', label: `📋 ${t('Catch up on {channel} ({count})', { channel: `${chat.c.kind === 'dm' ? '@' : ''}${name}`.slice(0, 30), count: chat.c.unread })}`, title: t('Summarize what I missed'), run: () => askAgent(missedPrompt({ ws: chat.ws.id, channel: chat.c.id, name, link: chat.c.link, unread: chat.c.unread })) })
  }
  const due = (brief.tasks ?? []).filter((x) => x.due && x.due <= today)
  if (due.length > 0) {
    out.push({
      key: 'tasks',
      label: `✅ ${t('Plan {count} tasks due', { count: due.length })}`,
      title: t('The agent looks at tasks that are due or overdue and proposes an order and next steps. It asks before changing anything.'),
      run: () =>
        askAgent({
          kind: 'task',
          title: `✅ ${t('Tasks due')}`,
          prompt: taskPrompt(t('Look at my open tasks that are due today or overdue (tasks_list) and related notes or chat. Propose an order for today with a short next step for each. Ask me before changing due dates or marking anything done.')),
        }),
    })
  }
  return out
}

// ─── 본문 ───────────────────────────────────────────

/** 실행 기록과 승인 대기·터미널 상태를 읽고 이벤트로 맞춘다(본문과 왼쪽 칸이 함께 쓴다) */
function useAgentState(onError: (e: unknown) => void): { terms: TermInfo[]; pending: ApprovalInfo[]; runs: AgentRun[] } {
  const [terms, setTerms] = useState<TermInfo[]>([])
  const [pending, setPending] = useState<ApprovalInfo[]>([])
  const [runs, setRuns] = useState<AgentRun[]>([])
  useEffect(() => {
    const loadTerms = () => void cmd('term.list', {}).then(setTerms, onError)
    const loadPending = () => void cmd('ai.pending', {}).then(setPending, () => setPending([]))
    const loadRuns = () => void cmd('agent.runs', {}).then(setRuns, onError)
    loadTerms()
    loadPending()
    loadRuns()
    const off = bridge.onEvent((e) => {
      if (e.name === 'agent.changed') {
        setRuns((l) => (l.some((x) => x.id === e.run.id) ? l.map((x) => (x.id === e.run.id ? e.run : x)) : [e.run, ...l]))
      } else if (e.name === 'term.state') setTerms((l) => l.map((x) => (x.id === e.id ? { ...x, state: e.state, reason: e.reason, agent: e.agent, program: e.program } : x)))
      else if (e.name === 'term.exited' || e.name === 'ai.connected') loadTerms()
      else if (e.name === 'ai.approval' || e.name === 'ai.approvalClosed') loadPending()
    })
    // 탭이 새로 열리거나 닫히는 것, 실행이 지워지는 것은 이벤트가 없어 가끔 다시 읽는다
    const timer = setInterval(() => (loadTerms(), loadRuns()), 3000)
    return () => (off(), clearInterval(timer))
  }, [onError])
  return { terms, pending, runs }
}

/** 터미널의 에이전트: 에이전트가 붙은 터미널을 먼저, 그다음 무언가 도는 터미널. 아무것도 돌지 않는 셸은 보이지 않는다 */
function agentTerms(terms: TermInfo[]): TermInfo[] {
  const rank = (x: TermInfo) => (x.agent ? 0 : 1)
  return [...terms].filter((x) => !x.exited && (x.agent || x.program)).sort((a, b) => rank(a) - rank(b) || b.startedAt - a.startedAt)
}

/** 오늘 칸을 둘 수 있는 자리 */
type TodaySide = 'left' | 'right' | 'top' | 'bottom'
const TODAY_SIDES: { side: TodaySide; icon: 'dockLeft' | 'dockRight' | 'dockTop' | 'dockBottom'; label(): string }[] = [
  { side: 'left', icon: 'dockLeft', label: () => t('Put Today on the left') },
  { side: 'right', icon: 'dockRight', label: () => t('Put Today on the right') },
  { side: 'top', icon: 'dockTop', label: () => t('Put Today on top') },
  { side: 'bottom', icon: 'dockBottom', label: () => t('Put Today at the bottom') },
]

/** 맡기는 칸에 쓰다 만 글(업무마다). 작업 탭을 떠나 화면이 다시 그려져도 남는다 */
const workDrafts = new Map<string, string>()

/** 작업 탭 튜토리얼의 단계(화면에 없는 것은 건너뛴다) */
export function workTour(): TourStep[] {
  return [
    { target: '[data-testid=project-list]', title: t('Projects'), body: t('A project is a bundle of work for the AI: a work folder, instructions and the plugins it uses. Press + to make one for a folder. The Default project is used when you pick nothing.') },
    { target: '[data-testid=project-plugins]', title: t('Plugins of this project'), body: t('Only the plugins chosen here show in the Work tab and give tools to the AI. Press ⚙︎ to choose. What you choose on the Default project is used on every project.') },
    { target: '[data-testid=project-threads]', title: t('Conversations'), body: t('Each conversation with the AI is kept here. Start a new one, pin one, or pick an old one up again.') },
    { target: '.work-tabs', title: t('What to show'), body: t('Conversation shows your talk with the AI. Results lists one-off answers. Plugins the project uses add their own tabs here.') },
    { target: '[data-testid=agent-ask-input]', title: t('Hand work to the AI'), body: t('Write what you want done, as you would to a colleague, and send. The AI works with your notes, files, calendar and chat, and asks before it changes anything.') },
    { target: '[data-testid=agent-ask-channel]', title: t('Point to things: # @ /'), body: t('# points to a channel, message, form, note, file or event. @ points to a person. / runs a suggestion or a saved prompt. You can also just type the sign in the box.') },
    { target: '[data-testid=agent-ask-attach]', title: t('Attach files'), body: t('Attach files here, or drag or paste them into the box. The plugin button next to it lets a plugin fill in the box for you.') },
    { target: '[data-testid=thread-plugins]', title: t('Plugins in this conversation'), body: t('Add or leave out plugins for this conversation only, and choose which plugin widgets show above the conversations of this project.') },
    { target: '[data-testid=agent-schedules-toggle]', title: t('Schedules'), body: t('Hand work to the AI at a set time, or when something happens, such as a new message in a channel.') },
    { target: '[data-testid=agent-history-toggle]', title: t('AI history'), body: t('Everything the AI changed, in order. You can see each change and undo it.') },
    { target: '[data-testid=work-today-toggle]', title: t('Today'), body: t("Today's schedule, tasks and unread chat beside the conversation. Move it to another side or resize it from its top bar.") },
    { target: '[data-testid=work-side]', title: t('What the AI sees'), body: t('The sources the AI can read and how it is connected. Press one to check or change it.') },
    { target: '[data-testid=work-tour]', title: t('See this again'), body: t('Press this whenever you want to go through the tutorial again.') },
  ]
}

export function WorkMain({
  keys,
  focusSignal,
  onOpenLink,
  onError,
  onContinue,
  onTerminal,
  onCalendar,
  context,
  plugins,
  shows,
  onCloseShow,
  onOpenShow,
  onSaveNote,
  flash,
}: {
  /** 작업 탭 대화의 AI가 보여 달라고 한 것(새 것이 앞). seq가 늘면 오른쪽 칸을 그것으로 연다 */
  shows: { list: WorkShow[]; seq: number }
  onCloseShow(id: string): void
  /** 답 아래의 카드를 누름: 오른쪽 칸에서 연다 */
  onOpenShow(x: AgentShow): void
  onSaveNote(title: string, text: string): void
  flash(text: string): void
  keys: Record<string, string>
  /** 켜져 있는 플러그인(업무 위의 탭과 옆 칸에 놓일 것을 여기서 고른다) */
  plugins: PluginInfo[]
  /** 바뀌면 맡기는 칸에 들어간다(⌘/Ctrl+Shift+A) */
  focusSignal: number
  /** 마지막으로 본 채팅 채널. 있으면 보내는 일에 그 채널의 팀 지침이 붙는다(사용자가 뺄 수 있다) */
  context?: { ws: string; channel: string; name: string }
  onOpenLink(link: string): void
  onError(e: unknown): void
  onContinue(r: AgentRun): void
  /** 에이전트 설치·로그인 명령을 터미널 새 탭에 넣는다 */
  onTerminal: TerminalTyper
  /** 일정 탭으로(링크가 없는 할 일) */
  onCalendar(): void
}) {
  const mac = isMacUi()
  // 설정을 아직 못 읽었으면 기본값
  const askKey = keys['agent.ask'] ?? 'CmdOrCtrl+Enter'
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (focusSignal) input.current?.focus()
  }, [focusSignal])
  const hint = (k: string) => (k ? ` (${keyLabel(k, mac)})` : '')
  const { terms, pending, runs } = useAgentState(onError)
  // AI가 바꾼 것(차례와 결과 카드 아래에 보이고 되돌린다)
  const allChanges = useAiChanges(onError)
  const changes = useMemo(() => changesByRun(allChanges), [allChanges])
  const [brief] = useBriefing()
  const [shut, setShut] = useState<Set<string>>(new Set())
  const [config] = useAiConfig(onError)
  // 튜토리얼: 처음 이 탭을 열면 한 번, 위 줄의 💡로 다시
  const tour = useTour('work', !!config)
  // tab:<플러그인 ID>는 업무 위에 더한 플러그인 탭
  const [view, setView] = useState<'chat' | 'results' | 'artifacts' | 'history' | 'schedules' | `tab:${string}`>('chat')
  // 오늘 칸: 창이 넓으면 열어 두고, 사용자가 여닫은 것을 기억한다
  const [today, setToday] = useState(() => {
    const saved = localStorage.getItem('krillspace.work.today')
    return saved ? saved === 'open' : window.innerWidth >= 1100
  })
  const toggleToday = () =>
    setToday((v) => {
      localStorage.setItem('krillspace.work.today', v ? 'closed' : 'open')
      return !v
    })
  // 옆 칸에 보일 것: 오늘, 또는 옆 칸 자리를 밝힌 플러그인 하나(한 번에 하나만 보인다)
  // 지금 업무가 쓰는 플러그인(기본 업무가 고른 것 + 이 업무가 고른 것)만 탭·옆 칸·위젯·입력 칸 확장에 보인다
  const usedPlugins = useMemo(() => {
    const id = config ? (config.projects.some((x) => x.id === config.current) ? config.current : config.projects[0]?.id) : undefined
    return projectPluginsOf(config, plugins, id)
  }, [config, plugins])
  const sidePlugins = useMemo(() => usedPlugins.filter((p) => p.places.workPanel), [usedPlugins])
  const [side, setSide] = useState(() => localStorage.getItem('krillspace.work.side') ?? 'today')
  const sidePlugin = sidePlugins.find((p) => p.id === side)
  /** 옆 칸에 AI가 보여 준 것 */
  const sideShows = !sidePlugin && side === 'shows' && shows.list.length > 0
  const shown = sidePlugin ? sidePlugin.id : sideShows ? 'shows' : 'today'
  /** 옆 칸 아이콘: 보고 있는 것을 다시 누르면 닫고, 다른 것을 누르면 그것으로 바꾼다 */
  const showSide = (which: string) => {
    const same = today && shown === which
    localStorage.setItem('krillspace.work.today', same ? 'closed' : 'open')
    localStorage.setItem('krillspace.work.side', which)
    setSide(which)
    setToday(!same)
  }
  const [sideGen, setSideGen] = useState(0)
  // AI가 새로 보여 준 것이 오면 옆 칸을 그것으로 연다(화면은 옮기지 않는다)
  const showSeq = useRef(shows.seq)
  useEffect(() => {
    if (shows.seq === showSeq.current) return
    showSeq.current = shows.seq
    localStorage.setItem('krillspace.work.today', 'open')
    localStorage.setItem('krillspace.work.side', 'shows')
    setSide('shows')
    setToday(true)
  }, [shows.seq])

  // 오늘 칸의 자리(오른쪽·왼쪽·위·아래). 사용자가 고른 것을 기억한다
  const [todayAt, setTodayAt] = useState<TodaySide>(() => {
    const saved = localStorage.getItem('krillspace.work.todayAt')
    return TODAY_SIDES.some((x) => x.side === saved) ? (saved as TodaySide) : 'right'
  })
  const moveToday = (side: TodaySide) => {
    localStorage.setItem('krillspace.work.todayAt', side)
    setTodayAt(side)
  }
  // 오늘 칸의 크기: 옆에 섰을 때의 너비와 위·아래에 섰을 때의 높이를 따로 기억한다(0이면 기본 크기). 경계를 끌어 바꾸고 두 번 누르면 되돌린다
  const [todaySize, setTodaySize] = useState(() => ({ w: Number(localStorage.getItem('krillspace.work.todayW')) || 0, h: Number(localStorage.getItem('krillspace.work.todayH')) || 0 }))
  const todayFlat = todayAt === 'top' || todayAt === 'bottom'
  const dragToday = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    const box = el.parentElement!.getBoundingClientRect()
    const side = todayAt
    el.setPointerCapture(e.pointerId)
    let size = 0
    const move = (ev: PointerEvent) => {
      // 대화 자리는 남긴다: 옆으로는 360px, 위아래로는 200px
      if (side === 'left' || side === 'right') size = Math.round(Math.min(Math.max(side === 'right' ? box.right - ev.clientX : ev.clientX - box.left, 220), Math.max(220, box.width - 360)))
      else size = Math.round(Math.min(Math.max(side === 'bottom' ? box.bottom - ev.clientY : ev.clientY - box.top, 96), Math.max(96, box.height - 200)))
      setTodaySize((v) => (side === 'left' || side === 'right' ? { ...v, w: size } : { ...v, h: size }))
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      if (size) localStorage.setItem(side === 'left' || side === 'right' ? 'krillspace.work.todayW' : 'krillspace.work.todayH', String(size))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const resetTodaySize = () => {
    localStorage.removeItem(todayFlat ? 'krillspace.work.todayH' : 'krillspace.work.todayW')
    setTodaySize((v) => (todayFlat ? { ...v, h: 0 } : { ...v, w: 0 }))
  }

  /** 지금 업무(왼쪽 칸에서 고른 것) */
  const current = config ? (config.projects.find((x) => x.id === config.current) ?? config.projects[0]) : undefined
  const project = current?.id
  // 붙인 파일과 앱의 자료(보낼 때 함께 간다)
  const attach = useAskAttachments(onError, `work:${project ?? ''}`)
  // # 으로 붙인 채널(메시지·양식 포함)의 첫째가 이 일의 채널이다: 그 채널의 팀 지침과 팀 프롬프트가 붙는다.
  // 마지막으로 본 채널은 저절로 붙지 않고 "#채널 붙이기" 제안으로만 보인다(채널 일이 아닌 일에 지침이 끼지 않게)
  const chanRef = attach.refs.find((r) => r.ws && r.channel)
  const ctx = chanRef ? { ws: chanRef.ws!, channel: chanRef.channel!, name: chanRef.title.split(/ · | › /)[0].replace(/^[#🔒@]\s*/, '') } : undefined
  const where = ctx ? { ws: ctx.ws, channel: ctx.channel } : {}
  const offer = context && !attach.refs.some((r) => r.ws === context.ws && r.channel === context.channel) ? context : undefined
  // 채널을 붙이면 그 채널과 워크스페이스의 팀 프롬프트도 보인다
  const [team, setTeam] = useState<AiSharedLayer['prompts']>([])
  useEffect(() => {
    if (!ctx) return setTeam([])
    let live = true
    Promise.all([cmd('ai.shared', { ws: ctx.ws, channel: ctx.channel }), cmd('ai.shared', { ws: ctx.ws })]).then(
      ([c, w]) => live && setTeam([...c.prompts, ...w.prompts]),
      () => live && setTeam([]),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx?.ws, ctx?.channel])
  // 맡기는 칸의 글: 업무마다 남겨 두어 다른 탭에 다녀오거나 업무를 바꿔도 쓰던 글이 그대로다
  const [text, setTextState] = useState(() => workDrafts.get(project ?? '') ?? '')
  // 글이 두 줄을 넘으면 글 칸을 칸 전체 폭으로 쓰고 단추 줄은 아래로 내린다(채널 입력 칸처럼).
  // 넓어져 한 줄로 돌아와도 글을 비울 때까지는 그대로 둔다(오가며 깜빡이지 않게)
  const [tall, setTall] = useState(false)
  useLayoutEffect(() => {
    const el = input.current
    if (!text) return setTall(false)
    if (tall || !el) return
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20
    if (text.includes('\n') || el.scrollHeight > line * 2.2) setTall(true)
  }, [text, tall])
  const draftKey = useRef(project ?? '')
  const setText = useCallback((v: string | ((old: string) => string)) => {
    setTextState((old) => {
      const next = typeof v === 'function' ? v(old) : v
      if (next) workDrafts.set(draftKey.current, next)
      else workDrafts.delete(draftKey.current)
      return next
    })
  }, [])
  useEffect(() => {
    const k = project ?? ''
    if (draftKey.current === k) return
    draftKey.current = k
    setTextState(workDrafts.get(k) ?? '')
  }, [project])
  /** 그 업무의 프롬프트와(기본이 아니면) 기본 업무의 프롬프트 */
  const prompts = current ? [...current.prompts, ...(current.id !== 'default' ? config!.projects[0].prompts : [])] : []
  const [thread] = useThread(project, onError)
  // 답하는 중인 차례. 그때 보낸 말(끼어들기)은 그 차례에 들어가 대화에서 사용자 말 아래에 작게 보인다
  const runningRun = thread?.runs.find((r) => r.state === 'running')
  const answering = !!runningRun
  // 업무 위의 플러그인 탭: 이 업무가 쓰는 플러그인 가운데 탭 자리를 밝힌 것(쓸 플러그인은 왼쪽 목록의 업무 > 플러그인에서 고른다)
  const tabs = usedPlugins.filter((p) => p.places.projectTab)
  // 이 대화가 쓰는 플러그인(업무의 것에서 더하고 뺀 것)과 대화 위에 보일 위젯. 아직 시작하지 않은 새 대화는 미리 고른 것
  const pendingPlugins = usePendingThreadPlugins(project, onError)
  const threadOwn = thread ? (thread.plugins ?? {}) : pendingPlugins
  const usedMcp = useProjectMcp(config, project)
  const threadUsed = useMemo(() => threadPluginsOf(usedPlugins, plugins, threadOwn), [usedPlugins, plugins, threadOwn])
  // 이 대화가 쓰는 플러그인이 붙이는 MCP 서버(값이 빈 것은 "값 필요"로)
  const threadMissing = useMissingVars(threadUsed, project ?? 'default')
  const threadMcp = useMemo(() => pluginServers(threadUsed, threadMissing), [threadUsed, threadMissing])
  // 대화 위 위젯: 업무 단위로 고른 것(이 대화가 쓰는 플러그인 가운데 위젯이 있는 것만)
  const projectWidgets = useMemo(() => config?.projects.find((x) => x.id === project)?.widgets ?? [], [config, project])
  const widgets = threadUsed.filter((p) => p.places.threadWidget && projectWidgets.includes(p.id))
  const tabId = view.startsWith('tab:') ? view.slice(4) : ''
  const tabOn = tabs.find((p) => p.id === tabId)
  // 보던 탭이 없어졌으면(업무를 바꿈, 탭을 뺌, 플러그인을 끔) 대화로 돌아간다
  useEffect(() => {
    if (tabId && config && !tabOn) setView('chat')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, !!tabOn, !!config])
  // 한 번 연 탭은 살려 두어 다시 고를 때 바로 보인다(다른 업무의 것은 내린다)
  const [openedTabs, setOpenedTabs] = useState<string[]>([])
  const tabKey = project && tabOn ? `${project}:${tabOn.id}` : ''
  useEffect(() => {
    if (tabKey) setOpenedTabs((v) => (v.includes(tabKey) ? v : [...v.filter((k) => k.startsWith(`${project}:`)), tabKey]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabKey])
  /** 플러그인이 맡기는 칸에 글을 채운다(쓰던 글이 있으면 그 아래에). 보내지는 않는다 */
  const draftIn = (body: string) => {
    setText((v) => (v.trim() ? `${v.replace(/\s+$/, '')}\n${body}` : body))
    setView((v) => (v.startsWith('tab:') || v === 'artifacts' || v === 'history' || v === 'schedules' ? 'chat' : v))
    requestAnimationFrame(() => input.current?.focus())
  }
  /** 맡기는 칸과 업무 프롬프트는 지금 업무의 대화로 간다(에이전트가 앞 대화를 이어 받는다) */
  const converse = project ? { project, ...where } : where
  const [over, setOver] = useState(false)
  /** 열린 고르기 창(#·@·/)과 어떻게 열었나: key면 그 기호를 쳐서 연 것(고르지 않고 Esc로 닫으면 기호를 글자로 넣는다) */
  const [picker, setPicker] = useState<{ sigil: '#' | '@' | '/'; key: boolean } | null>(null)
  const closePicker = (literal?: boolean) => {
    if (literal && picker?.key) setText((v) => v + picker.sigil)
    setPicker(null)
    input.current?.focus()
  }
  const togglePicker = (sigil: '#' | '@' | '/') => setPicker((v) => (v?.sigil === sigil ? null : { sigil, key: false }))
  /** 이 업무의 AI에 들어가는 슬래시 명령(쓰는 플러그인의 것과 업무 설정의 것). / 고르기 창을 열 때 읽는다 */
  const [slash, setSlash] = useState<{ project: string; files: AiInspect } | null>(null)
  const slashOpen = picker?.sigil === '/'
  useEffect(() => {
    if (!slashOpen || !project) return
    let live = true
    void cmd('ai.projectFiles', { project }).then((files) => live && setSlash({ project, files }), () => undefined)
    return () => {
      live = false
    }
  }, [slashOpen, project])
  /** 명령을 고르면 입력 칸 맨 앞에 넣는다(뒤에 SR 번호 같은 것을 이어 쓰게 보내지는 않는다) */
  const putCommand = (name: string) => {
    setText((v) => `/${name} ${v.replace(/^\/\S*\s*/, '')}`)
    setTimeout(() => input.current?.focus())
  }
  /**
   * 답은 왔고 뒤에서 도는 작업을 기다리는 중에 보낸 말: 에이전트에 끼울 수 없으므로 차례가 끝나면 이어서 보낸다.
   * 그 사이에 더 보내면 이어 붙인다. 다른 대화로 옮기면 버리고 입력 칸에 되돌린다
   */
  const [queued, setQueued] = useState<{ thread: string | undefined; body: string; refs: typeof attach.refs } | null>(null)
  const queue = (body: string, refs: typeof attach.refs) => setQueued((q) => (q ? { ...q, body: `${q.body}\n\n${body}`, refs: [...q.refs, ...refs] } : { thread: thread?.id, body, refs }))
  /** 답하는 중이면 보낸 말은 그 차례에 끼어든다(에이전트가 다음 단계에서 읽음). 파일은 함께 보내지 못한다 */
  const steer = (body: string) => {
    if (!runningRun || attach.files.length > 0) return
    const refs = attach.refs
    attach.sent()
    setText('')
    if (runningRun.waiting) return queue(body, refs)
    void cmd('agent.steer', { id: runningRun.id, text: body + refsText(refs) }).catch((e) => {
      // 보내는 사이에 답이 끝났으면(ended) 같은 말을 새 말로 보낸다(앞 대화를 이어 받는다). 뒤의 작업을 기다리는 중이면(waiting) 끝난 뒤 보낸다
      if (e instanceof CommandError && e.error.code === 'AGENT-0036' && e.error.context?.reason === 'ended') return ask(body, refs, [])
      if (e instanceof CommandError && e.error.code === 'AGENT-0036' && e.error.context?.reason === 'waiting') return queue(body, refs)
      setText((v) => v || body)
      onError(e)
    })
  }
  const ask = (body: string, refs: typeof attach.refs, files: string[]) => {
    const first = body.split('\n')[0].slice(0, 30)
    askAgent({ kind: 'task', prompt: taskPrompt(body + refsText(refs)), title: `🤖 ${first}`, ...converse, ...(project ? { ask: body } : {}), attach: files, refs: runRefs(refs) })
  }
  useEffect(() => {
    if (!queued) return
    // 다른 대화로 옮김: 보내지 않고 입력 칸에 되돌린다
    if (queued.thread !== thread?.id) {
      setText((v) => v || queued.body)
      return setQueued(null)
    }
    if (answering) return
    setQueued(null)
    ask(queued.body, queued.refs, [])
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 차례가 끝나거나 대화가 바뀔 때만
  }, [queued, answering, thread?.id])
  const send = (value = text) => {
    const body = value.trim()
    if (body && answering && attach.busy === 0) return steer(body)
    if (!body || answering || attach.busy > 0) return
    ask(body, attach.refs, attach.files.map((f) => f.id))
    attach.sent()
    setText('')
    setView(project ? 'chat' : 'results')
  }
  const turns = thread?.runs.length ?? 0
  // 대화의 모드: 지금 대화의 것, 아직 시작하지 않은 새 대화면 미리 고른 것
  const pendingMode = usePendingMode(project, onError)
  const mode = thread ? (thread.mode ?? 'default') : pendingMode
  const artifacts = useArtifacts(onError)
  // 맡을 AI: 시작한 대화의 것은 정해져 있고, 새 대화에서만 고른다
  const newAgent = useNewAgent(project, onError)
  const agent = turns ? (thread?.agent ?? null) : newAgent
  /** 계획만으로 받은 계획을 실행: 대화를 보통 모드로 바꾸고 같은 대화에 이어 보낸다 */
  const proceed = () => {
    if (!project || !thread || answering) return
    const body = t('Go ahead with the plan above.')
    void cmd('agent.setThreadMode', { project, id: thread.id, mode: 'default' }).then(
      () => askAgent({ kind: 'task', prompt: taskPrompt(body), title: `🤖 ${body.slice(0, 30)}`, ...converse, ask: body }),
      onError,
    )
  }
  const newThread = () => {
    if (!project) return
    void cmd('agent.newThread', { project }).then(() => input.current?.focus(), onError)
  }
  const briefMe = () => {
    if (!brief) return
    const ok = brief.chats.filter(({ ws, c }) => ws.aiAccess && !c.aiHidden).slice(0, 20)
    askAgent(briefPrompt({ today: dayKeyOf(new Date()), channels: ok.map(({ ws, c }) => ({ name: channelTitle(c), link: c.link, ws: ws.id, channel: c.id, unread: c.unread, mentions: c.mentions })) }))
  }

  const suggestions = suggestionsOf(brief, briefMe)
  // / 로 여는 할 일: 제안, 팀 프롬프트(채널을 붙였을 때), 업무 프롬프트. 위의 칩과 같은 것을 자판으로 고른다
  const actions: ActionItem[] = [
    ...suggestions.map((x) => ({ key: `s:${x.key}`, kind: t('Suggestion'), label: x.label, title: x.title, run: x.run })),
    ...(ctx ? team.map((x, i) => ({ key: `t:${x.id ?? i}`, kind: t('Team'), label: `👥 ${x.name}`, title: x.text, run: () => (toChat(), askAgent(promptRequest(x, { channel: ctx.name }, { ...converse, ...(project ? { ask: `👥 ${x.name}` } : {}) }))) })) : []),
    ...prompts.map((x) => ({ key: `p:${x.id}`, kind: t('Prompt'), label: `🤖 ${x.name}`, title: x.text, run: () => (toChat(), askAgent(promptRequest(x, ctx ? { channel: ctx.name } : {}, { ...converse, ...(project ? { ask: `🤖 ${x.name}` } : {}) }))) })),
    // 명령: 업무 설정의 것은 /이름, 플러그인의 것은 /플러그인ID:이름(에이전트가 그 이름으로 부른다). 고르면 입력 칸에 넣는다
    ...(slash && slash.project === project
      ? [
          ...(slash.files.own?.commands ?? []).map((c) => ({ key: `c::${c.name}`, kind: t('Command'), label: `/${c.name}`, title: commandTip(c), run: () => putCommand(c.name) })),
          ...(slash.files.plugins ?? []).flatMap((p) => p.commands.map((c) => ({ key: `c:${p.id}:${c.name}`, kind: p.name, label: `/${p.id}:${c.name}`, title: commandTip(c), run: () => putCommand(`${p.id}:${c.name}`) }))),
        ]
      : []),
  ]
  const results = runs.filter((r) => !r.thread)
  // 새 결과(브리핑, 회의 준비, 다른 화면에서 맡긴 일)가 돌기 시작하면(또는 그 직후에 이 탭에 오면) 결과 보기로 간다
  const newest = results[0]?.id
  const seen = useRef<string | undefined>(undefined)
  useEffect(() => {
    // 다른 화면에서 방금 맡기고 넘어온 것은 벌써 끝났을 수도 있다
    if (newest && newest !== seen.current && (results[0].state === 'running' || Date.now() - results[0].startedAt < 15_000)) setView('results')
    seen.current = newest
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest])
  // 업무 프롬프트는 지금 대화로 간다
  const toChat = () => project && setView('chat')
  // 터미널을 크게 열어 자리가 낮으면 제안 줄을 접어 대화 자리를 남긴다
  const main = useRef<HTMLDivElement>(null)
  const [short, setShort] = useState(false)
  useEffect(() => {
    const el = main.current
    if (!el) return
    const watch = new ResizeObserver(() => setShort(el.clientHeight < 330))
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const working = results.filter((r) => r.state === 'running').length

  // 가장 최근 실행만 펼쳐 둔다(사용자가 접은 것은 접은 채로)
  const openOf = (r: AgentRun, i: number) => (shut.has(r.id) ? false : i === 0 || r.state === 'running' || shut.has(`open:${r.id}`))
  const toggle = (r: AgentRun, i: number) =>
    setShut((s) => {
      const n = new Set(s)
      if (openOf(r, i)) (n.add(r.id), n.delete(`open:${r.id}`))
      else (n.delete(r.id), n.add(`open:${r.id}`))
      return n
    })
  const waiting = agentTerms(terms).filter((x) => x.agent && x.state === 'waiting')
  const date = new Date().toLocaleDateString(undefined, { month: 'long', day: 'numeric', weekday: 'long' })
  const hour = new Date().getHours()
  const hello = hour < 12 ? t('Good morning') : hour < 18 ? t('Good afternoon') : t('Good evening')

  const needs = pending.length + waiting.length
  return (
    <div className={`work-view today-${todayAt}`} data-testid="work-view">
      {/* 파일은 맡기는 칸뿐 아니라 대화 위 어디에 놓아도 붙는다(플러그인 탭을 볼 때는 맡기는 칸이 없어 받지 않는다) */}
      <div className={`work-main${short ? ' short' : ''}${over && !tabOn ? ' over' : ''}`} ref={main} {...(tabOn ? {} : dropHandlers(attach, setOver))}>
        <div className="work-top">
          <div className="work-bar">
            <div className="work-tabs" role="tablist" aria-label={t('What to show')}>
              <button role="tab" data-testid="work-tab-chat" aria-selected={view === 'chat'} className={view === 'chat' ? 'on' : ''} onClick={() => setView('chat')}>
                {t('Conversation')}
              </button>
              <button role="tab" data-testid="work-tab-results" aria-selected={view === 'results'} className={view === 'results' ? 'on' : ''} data-tip={t('One-off asks such as briefings and meeting prep, and what you hand over from other screens. They do not continue as a conversation.')} onClick={() => setView('results')}>
                {t('One-off Q&A')}
                {results.length > 0 && <span className={`work-tab-count${working ? ' working' : ''}`}>{results.length}</span>}
              </button>
              {/* 이 업무가 쓰는 플러그인의 탭. 이름은 플러그인이 쓴 글이라 글자로만 그린다 */}
              {tabs.map((p) => {
                const on = tabOn?.id === p.id
                return (
                  <span key={p.id} className="work-tab-plugin">
                    <button role="tab" data-testid={`work-tab-plugin-${p.id}`} aria-selected={on} className={on ? 'on' : ''} data-tip={p.name} onClick={() => setView(`tab:${p.id}`)}>
                      {t(p.places.projectTab!.title)}
                    </button>
                  </span>
                )
              })}
            </div>
            {/* 대화 위의 플러그인 단추: 이 대화에서 쓸 것과 위에 보일 위젯 */}
            {project && view === 'chat' && <ThreadPluginsButton project={project} thread={thread?.id ?? 'new'} own={threadOwn} used={usedPlugins} plugins={plugins} widgets={projectWidgets} onError={onError} />}
            {project && view === 'chat' && <ThreadMcpButton project={project} thread={thread?.id ?? 'new'} own={threadOwn} used={usedMcp} byPlugin={threadMcp} onError={onError} />}
            <span className="spacer" />
            <IconButton icon="archive" label={view === 'artifacts' ? t('Back to the conversation') : t('Artifacts: pages, documents and diagrams the AI made')} aria-pressed={view === 'artifacts'} data-testid="artifacts-toggle" className={view === 'artifacts' ? 'on' : undefined} onClick={() => setView((v) => (v === 'artifacts' ? 'chat' : 'artifacts'))} />
            <IconButton icon="clock" label={view === 'schedules' ? t('Back to the conversation') : t('Schedules: hand work to the AI at a set time or when something happens')} aria-pressed={view === 'schedules'} data-testid="agent-schedules-toggle" className={view === 'schedules' ? 'on' : undefined} onClick={() => setView((v) => (v === 'schedules' ? 'chat' : 'schedules'))} />
            <IconButton icon="history" label={view === 'history' ? t('Back to the conversation') : t('AI history: what AI changed')} aria-pressed={view === 'history'} data-testid="agent-history-toggle" className={view === 'history' ? 'on' : undefined} onClick={() => setView((v) => (v === 'history' ? 'chat' : 'history'))} />
            <IconButton
              icon={TODAY_SIDES.find((x) => x.side === todayAt)!.icon}
              label={today && shown === 'today' ? t('Hide today') : needs > 0 ? t('Show today ({count} waiting for you)', { count: needs }) : t('Show today: schedule, tasks and unread chat')}
              aria-pressed={today && shown === 'today'}
              data-testid="work-today-toggle"
              className={`${today && shown === 'today' ? 'on' : ''}${!(today && shown === 'today') && needs > 0 ? ' alert' : ''}`}
              onClick={() => showSide('today')}
            />
            {shows.list.length > 0 && (
              <IconButton
                icon="agent"
                label={today && shown === 'shows' ? t('Hide preview') : t('Preview ({count})', { count: shows.list.length })}
                aria-pressed={today && shown === 'shows'}
                data-testid="work-side-shows"
                className={today && shown === 'shows' ? 'on' : undefined}
                onClick={() => showSide('shows')}
              />
            )}
            {/* 옆 칸형 플러그인: 플러그인마다 아이콘 하나. 아이콘 이름을 모르면 제목의 첫 글자 */}
            {sidePlugins.map((p) => {
              const a = p.places.workPanel!
              const on = today && shown === p.id
              const icon = (PLUGIN_ICONS as readonly string[]).includes(a.icon ?? '') ? a.icon : undefined
              return (
                <button key={p.id} type="button" className={`icon-btn work-side-plugin${on ? ' on' : ''}`} data-tip={on ? t('Hide {name}', { name: t(a.title) }) : t('Show {name} beside the conversation', { name: t(a.title) })} aria-label={t(a.title)} aria-pressed={on} data-testid={`work-side-${p.id}`} onClick={() => showSide(p.id)}>
                  {icon ? <Icon name={icon} /> : <span className="rail-letter" aria-hidden="true">{[...a.title.trim()][0]?.toUpperCase() ?? '?'}</span>}
                </button>
              )
            })}
            <IconButton
              icon="tour"
              label={t('Tutorial: what each part of the Work tab does')}
              data-testid="work-tour"
              onClick={() => {
                setView('chat')
                tour.start()
              }}
            />
          </div>
          {tour.open && <Tour steps={workTour()} onClose={tour.close} testid="tour-work" />}
          <AgentSetupNotice agent={agent ?? undefined} onTerminal={onTerminal} onError={onError} />
          {config && <ProjectPage config={config} onError={onError} />}
        </div>

        {/* 업무 위의 플러그인 탭: 고르면 가운데를 다 쓴다(대화와 맡기는 칸은 가린다) */}
        {project && openedTabs.some((k) => k.startsWith(`${project}:`)) && (
          <div className="work-plugin" data-testid="work-plugin" hidden={!tabOn}>
            {tabs
              .filter((p) => openedTabs.includes(`${project}:${p.id}`))
              .map((p) => (
                <PluginPanel key={`${project}:${p.id}`} plugin={p} place="projectTab" context={{ project }} hidden={p.id !== tabOn?.id} onOpenLink={onOpenLink} onDraft={draftIn} />
              ))}
          </div>
        )}

        {/* 대화 위 위젯: 이 대화에서 켠 것이 대화 위에 늘 보인다 */}
        {project && view === 'chat' && !tabOn && <ThreadWidgets project={project} thread={thread?.id ?? 'new'} plugins={widgets} onDraft={draftIn} onOpenLink={onOpenLink} />}

        <div className="work-scroll" data-testid="work-scroll" hidden={!!tabOn}>
          <div className="work-inner">
            {view === 'artifacts' ? (
              <ArtifactGallery
                items={artifacts}
                project={project ?? 'default'}
                projects={config?.projects ?? []}
                onOpen={onOpenLink}
                onOpenThread={(p, id) =>
                  void (p === project ? Promise.resolve() : cmd('ai.setCurrent', { project: p }))
                    .then(() => cmd('agent.openThread', { project: p, id }))
                    .then(() => setView('chat'), onError)
                }
                onError={onError}
              />
            ) : view === 'history' ? (
              <AiHistoryList onOpenLink={onOpenLink} onError={onError} />
            ) : view === 'schedules' ? (
              <SchedulesView
                projects={(config?.projects ?? []).map((p) => ({ id: p.id, name: p.id === 'default' ? t('Default project') : p.name }))}
                project={project ?? 'default'}
                onOpenThread={(p, id) =>
                  void (p === project ? Promise.resolve() : cmd('ai.setCurrent', { project: p }))
                    .then(() => cmd('agent.openThread', { project: p, id }))
                    .then(() => setView('chat'), onError)
                }
                onError={onError}
              />
            ) : view === 'results' ? (
              results.length > 0 ? (
                <ul className="agent-runs">
                  {results.map((r, i) => (
                    <RunCard key={r.id} run={r} changes={changes.get(r.id)} open={openOf(r, i)} onToggle={() => toggle(r, i)} onOpenLink={onOpenLink} onError={onError} onContinue={onContinue} />
                  ))}
                </ul>
              ) : (
                <p className="faint work-empty" data-testid="agent-board-empty">
                  {t('One-off asks collect here: briefings, meeting prep and what you start from ✨ in chat, notes and the calendar. Each is asked once and answered once. The AI asks you before it changes anything.')}
                </p>
              )
            ) : thread && turns > 0 ? (
              <Conversation thread={thread} changes={changes} artifacts={artifacts} onOpenShow={onOpenShow} onOpenLink={onOpenLink} onError={onError} onContinue={onContinue} onProceed={proceed} />
            ) : (
              <div className="work-hero" data-testid="work-hero">
                <p className="work-date">{date}</p>
                <h2>{hello}</h2>
                <p className="faint work-lead">{t('Your notes, chat, calendar, tasks and files in one place. Ask the AI and it works across all of them.')}</p>
                {project && <AgentPicker project={project} agent={agent} onError={onError} />}
              </div>
            )}
          </div>
        </div>

        <div className="work-dock" hidden={!!tabOn}>
          <div className="work-inner">
            {(suggestions.length > 0 || prompts.length > 0 || team.length > 0 || offer || ctx) && (
              <div className="work-chips">
                {offer && (
                  <button
                    type="button"
                    className="chip suggest agent-context"
                    data-testid="agent-context"
                    title={t("Attach the channel you just viewed. The AI then reads it and follows its team guidelines.")}
                    onClick={() => attach.addRef({ kind: 'channel', title: offer.name, link: `krillspace://channel/${offer.ws}~${offer.channel}`, range: 'today', ws: offer.ws, channel: offer.channel })}
                  >
                    {t('Attach {channel}', { channel: offer.name })}
                  </button>
                )}
                {ctx && (
                  <span className="agent-context faint" data-testid="agent-context-on">
                    {t("Follows #{channel}'s team guidelines", { channel: ctx.name })}
                  </span>
                )}
                {suggestions.length > 0 && (
                  <div className="agent-prompts work-suggest" data-testid="work-suggest" aria-label={t('Suggestions')}>
                    {suggestions.map((x) => (
                      <button key={x.key} className="chip suggest" data-testid={`suggest-${x.key}`} title={x.title} onClick={x.run}>
                        {x.label}
                      </button>
                    ))}
                  </div>
                )}
                {(prompts.length > 0 || team.length > 0) && (
                  <div className="agent-prompts" data-testid="agent-prompts">
                    {ctx &&
                      team.map((x, i) => (
                        <button key={`team:${x.id ?? i}`} className="chip" data-testid="agent-team-prompt" title={`${t('Team prompts (agent)')}: ${x.text}`} disabled={answering} onClick={() => (toChat(), askAgent(promptRequest(x, { channel: ctx.name }, { ...converse, ...(project ? { ask: `👥 ${x.name}` } : {}) })))}>
                          👥 {x.name}
                        </button>
                      ))}
                    {prompts.map((x) => (
                      <button key={x.id} className="chip" data-testid="agent-prompt" title={x.text} disabled={answering} onClick={() => (toChat(), askAgent(promptRequest(x, ctx ? { channel: ctx.name } : {}, { ...converse, ...(project ? { ask: `🤖 ${x.name}` } : {}) })))}>
                        🤖 {x.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <AskChips a={attach} />
            {queued && (
              <div className="agent-queued" data-testid="agent-queued">
                <Icon name="clock" />
                <span className="agent-queued-text">
                  <span className="faint">{t('Sends when the AI finishes')}</span> {queued.body}
                </span>
                <IconButton icon="close" label={t('Cancel sending and put it back in the box')} data-testid="agent-queued-cancel" onClick={() => (setText((v) => v || queued.body), setQueued(null))} />
              </div>
            )}
            <div className={`agent-ask${over ? ' over' : ''}${tall ? ' tall' : ''}`} data-tall={tall ? 'yes' : 'no'}>
              {picker?.sigil === '#' && <TagPicker onPick={(r) => (attach.addRef(r), closePicker())} onClose={closePicker} />}
              {picker?.sigil === '@' && <PeoplePicker onPick={(r) => (attach.addRef(r), putMention(r, input.current, setText), closePicker())} onClose={closePicker} />}
              {picker?.sigil === '/' && <ActionPicker actions={actions} onClose={closePicker} onSetup={openProjectSettings} />}
              {project && <IconButton icon="plus" label={t('New conversation (this one keeps going in the list on the left)')} data-testid="agent-conv-new" disabled={!turns} onClick={() => (setView('chat'), newThread())} />}
              <textarea
                ref={input}
                data-testid="agent-ask-input"
                rows={1}
                value={text}
                placeholder={runningRun?.waiting ? t('The AI is waiting for background work. What you send now goes when it finishes') : answering ? t('Tell the AI while it works (it reads this at its next step)') : turns ? t('Reply to keep this conversation going') : t('e.g. Get me ready for tomorrow\'s meeting · What did I miss in #general? · Turn this week\'s notes into tasks')}
                onChange={(e) => setText(e.target.value)}
                onPaste={pasteHandler(attach)}
                onKeyDown={(e) => {
                  // 낱말 처음의 # 자료·장소, @ 사람, / 할 일: 앱 전체에서 같은 규칙의 고르기 창을 연다
                  const sig = e.nativeEvent.isComposing ? null : sigilAt(e.currentTarget, e.key)
                  if (sig) return (e.preventDefault(), setPicker({ sigil: sig, key: true }))
                  // 예전의 맡기기 키(⌘/Ctrl+Shift+Enter)도 보낸다
                  if (matchesKey(askKey, e, mac) || matchesKey('CmdOrCtrl+Shift+Enter', e, mac)) {
                    e.preventDefault()
                    const el = e.currentTarget
                    // 한글을 쓰는 중이면 마지막 글자가 아직 조합 중이다: 칸을 잠깐 떠나 글자를 확정한 뒤 보낸다
                    // (조합 중인 글자도 칸의 값에 들어 있다. 확정하지 않고 비우면 그 글자가 빈 칸에 다시 들어온다)
                    if (e.nativeEvent.isComposing || e.keyCode === 229) {
                      const value = el.value
                      el.blur()
                      setTimeout(() => (send(value), el.focus()))
                    } else send(el.value)
                  }
                }}
              />
              <div className="agent-ask-actions">
                {project && <AgentModeButton project={project} thread={thread?.id ?? 'new'} mode={mode} onError={onError} />}
                <IconButton icon="attach" label={t('Attach files (you can also drag or paste)')} data-testid="agent-ask-attach" disabled={attach.busy > 0} onClick={attach.pick} />
                {project && <ComposerPluginButton plugins={threadUsed} where="work" context={{ project, ...(thread ? { thread: thread.id } : {}) }} onDraft={draftIn} testid="agent-ask" onOpenLink={onOpenLink} />}
                <IconButton icon="hash" label={t('Point to a channel, message, form, note, file or event (or type #)')} data-testid="agent-ask-channel" aria-pressed={picker?.sigil === '#'} onClick={() => togglePicker('#')} />
                <IconButton icon="at" label={t('Point to a person or group (or type @)')} data-testid="agent-ask-ref" aria-pressed={picker?.sigil === '@'} onClick={() => togglePicker('@')} />
                <IconButton icon="slash" label={t('Run a suggestion or prompt (or type /)')} data-testid="agent-ask-action" aria-pressed={picker?.sigil === '/'} onClick={() => togglePicker('/')} />
                <TagRulesButton />
                <IconButton icon="agent" label={answering ? (attach.files.length > 0 ? t('Files can be sent after the answer finishes') : runningRun?.waiting ? t('Sends when the AI finishes') : t('Tell the AI while it works: it reads this at its next step and keeps going') + hint(askKey)) : t('Send to the agent: it answers questions with links and does tasks with your approval') + hint(askKey)} data-testid="agent-ask-send" disabled={!text.trim() || attach.busy > 0 || (answering && attach.files.length > 0)} onClick={() => send()} />
              </div>
            </div>
          </div>
        </div>
      </div>

      {today && <div className="work-today-grip" role="separator" aria-orientation={todayFlat ? 'horizontal' : 'vertical'} aria-label={t('Resize Today (double-click to reset)')} data-testid="work-today-grip" onPointerDown={dragToday} onDoubleClick={resetTodaySize} />}
      {today && (
        <aside
          className={`work-today${sidePlugin ? ' plugin' : ''}`}
          data-testid="work-today"
          data-side={todayAt}
          data-shown={shown}
          aria-label={sidePlugin ? t(sidePlugin.places.workPanel!.title) : t('Today')}
          style={todayFlat ? (todaySize.h ? { height: todaySize.h, maxHeight: 'none' } : undefined) : todaySize.w ? { width: todaySize.w } : undefined}
        >
          <div className="work-today-head">
            <div>
              <h3>{sidePlugin ? t(sidePlugin.places.workPanel!.title) : sideShows ? t('Preview') : t('Today')}</h3>
              <p className="faint">{sidePlugin ? sidePlugin.name : sideShows ? t('{count} items', { count: shows.list.length }) : date}</p>
            </div>
            <span className="spacer" />
            {sidePlugin && <IconButton icon="reset" label={t('Reload')} data-testid="work-side-reload" onClick={() => setSideGen((g) => g + 1)} />}
            <div className="work-today-sides" role="group" aria-label={t('Where to put Today')}>
              {TODAY_SIDES.map((x) => (
                <IconButton key={x.side} icon={x.icon} label={x.label()} aria-pressed={todayAt === x.side} className={todayAt === x.side ? 'on' : ''} data-testid={`work-today-${x.side}`} onClick={() => moveToday(x.side)} />
              ))}
            </div>
            <IconButton icon="close" label={sidePlugin ? t('Hide {name}', { name: t(sidePlugin.places.workPanel!.title) }) : t('Hide today')} data-testid="work-today-close" onClick={toggleToday} />
          </div>
          {sidePlugin ? (
            <PluginPanel key={`${sidePlugin.id}:${sideGen}`} plugin={sidePlugin} place="workPanel" context={project ? { project } : {}} bare onOpenLink={onOpenLink} onDraft={draftIn} />
          ) : sideShows ? (
            <WorkShows items={shows.list} onClose={onCloseShow} onOpenLink={onOpenLink} onSaveNote={onSaveNote} onError={onError} flash={flash} />
          ) : (
            <Briefing brief={brief} pending={pending} waiting={waiting} onOpenLink={onOpenLink} onError={onError} onCalendar={onCalendar} />
          )}
        </aside>
      )}
    </div>
  )
}

type Place = 'notes' | 'chat' | 'calendar' | 'files' | 'settings'

interface ReachRow {
  key: string
  icon: string
  name: string
  detail: string
  /** AI가 읽지 못하는 곳(꺼 둠) */
  off?: boolean
  go: Place
}

/** AI가 보는 자료: 앱이 가진 자료의 출처와, 에이전트가 앱의 도구로 읽을 수 있는지. 처음과 1분마다 읽는다 */
function useReach(): ReachRow[] {
  const [rows, setRows] = useState<ReachRow[]>([])
  useEffect(() => {
    const load = () =>
      void (async () => {
        const [notes, wss, cals, tasks, files, conns] = await Promise.all([
          cmd('note.list', {}).catch(() => null),
          cmd('ws.list', {}).catch(() => [] as WorkspaceInfo[]),
          cmd('calendar.sources', {}).catch(() => []),
          cmd('tasks.sources', {}).catch(() => []),
          cmd('file.indexStatus', {}).catch(() => null),
          cmd('connector.list', {}).catch(() => []),
        ])
        const out: ReachRow[] = []
        if (notes) out.push({ key: 'notes', icon: 'notes', name: t('Notes'), detail: t('{count} notes', { count: notes.length }), go: 'notes' })
        for (const w of wss.filter((x) => x.phase === 'active' || x.phase === 'readonly'))
          // AI 접근이 꺼졌으면 누르면 켜는 곳(설정 > AI)으로
          out.push({ key: `ws:${w.id}`, icon: 'chat', name: w.name, detail: w.aiAccess ? t('Chat · AI can read') : t('Chat · AI access off'), off: !w.aiAccess, go: w.aiAccess ? 'chat' : 'settings' })
        const calOn = cals.filter((x) => x.active || x.local)
        if (calOn.length) out.push({ key: 'cal', icon: 'calendar', name: t('Calendar'), detail: calOn.map((x) => x.name).join(', '), go: 'calendar' })
        const taskOn = tasks.filter((x) => x.active || x.local)
        if (taskOn.length) out.push({ key: 'tasks', icon: 'todo', name: t('Tasks'), detail: taskOn.map((x) => x.name).join(', '), go: 'calendar' })
        if (files) out.push({ key: 'files', icon: 'files', name: t('Files'), detail: files.on ? t('{count} files indexed', { count: files.files }) : t('Names only (contents not indexed)'), go: 'files' })
        for (const c of conns.filter((x) => x.enabled)) out.push({ key: `conn:${c.id}`, icon: 'plugins', name: c.name, detail: t('MCP server · {count} tools', { count: c.tools.length }), off: c.state !== 'ready', go: 'settings' })
        setRows(out)
      })()
    load()
    const off = bridge.onEvent((e) => {
      if (e.name === 'ws.changed' || e.name === 'connector.changed') load()
    })
    const every = setInterval(load, 60_000)
    return () => (off(), clearInterval(every))
  }, [])
  return rows
}

/** 작업 탭의 왼쪽 칸: 업무 목록, AI가 보는 자료, 터미널에서 직접 띄운 에이전트, "항상 허용"한 권한 */
export function WorkSide({ plugins, onOpenLink, onError, onGo }: { plugins: PluginInfo[]; onOpenLink(link: string): void; onError(e: unknown): void; onGo(place: Place): void }) {
  const { terms } = useAgentState(onError)
  const [config] = useAiConfig(onError)
  const list = agentTerms(terms)
  const reach = useReach()
  return (
    <div className="work-side" data-testid="work-side">
      <ProjectList config={config} plugins={plugins} onError={onError} />
      <h4 className="side-label">{t('What the AI can see')}</h4>
      <ul className="reach-list" data-testid="work-reach">
        {reach.map((r) => (
          <li key={r.key} className={r.off ? 'off' : undefined}>
            <button onClick={() => onGo(r.go)} title={r.detail}>
              <Icon name={r.icon} />
              <span className="reach-text">
                <span className="reach-name">{r.name}</span>
                <span className="reach-detail">{r.detail}</span>
              </span>
              <span className={`reach-dot${r.off ? ' off' : ''}`} />
            </button>
          </li>
        ))}
      </ul>
      <h4 className="side-label">{t('Agents in the terminal')}</h4>
      {list.length === 0 ? (
        <p className="faint work-side-empty">{t('Agents you start in the terminal show up here.')}</p>
      ) : (
        <ul className="agent-list">
          {list.map((x) => (
            <li key={x.id} data-testid="agent-item" data-state={x.state}>
              <button onClick={() => onOpenLink(x.link)} title={t('Show this terminal')}>
                <span className={`term-dot ${x.state === 'idle' ? 'none' : x.state}`} />
                <span className="agent-name">{x.title}</span>
                <span className={`agent-state ${x.state}`}>{STATE[x.state]()}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
