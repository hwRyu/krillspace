// DB 화면(기본 제공 플러그인 db) 옆의 AI 칸. 앱이 그린다(플러그인 프레임 밖).
// 묻는 말은 db.ask로 간다: 앱이 Claude Code를 돌리되 db 도구만, DB 화면에서 고른 데이터 소스 하나만 쓰게 한다.
// 답에 든 ```sql 묶음은 단추 하나로 DB 화면의 새 쿼리 탭에 넣는다(실행은 사람이 누른다).
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentRun, AgentThread } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import type { AskRef } from './AskAttach'
import { Icon, IconButton } from './Icon'
import { RunProgress, toolCount } from './RunProgress'
import { sigilAt, TagPicker, TagRulesButton } from './TagPicker'
import { Answer, RUN_STATE } from './WorkView'

// InfluxDB 2.x의 답은 ```flux 묶음
const SQL_BLOCK = /```(?:sql|flux|influxql)[^\n]*\n([\s\S]*?)```/gi

/** 답에 든 SQL 묶음들(빈 것은 뺀다) */
export function sqlBlocks(text: string): string[] {
  return [...text.matchAll(SQL_BLOCK)].map((m) => m[1]!.trim()).filter(Boolean).slice(0, 20)
}

function DbTurn({ run, onInsert, onOpenLink, onError }: { run: AgentRun; onInsert(sql: string): void; onOpenLink(link: string): void; onError(e: unknown): void }) {
  const blocks = run.state === 'running' ? [] : sqlBlocks(run.answer)
  return (
    <li className={`agent-turn ${run.state}`} data-testid="db-chat-turn" data-state={run.state}>
      <div className="agent-turn-ask">
        {run.ask ?? run.title}
        {run.attach && run.attach.length > 0 && (
          <span className="agent-turn-attach">
            {run.attach.map((x, i) => (
              <span key={i} className="chip">
                <Icon name="history" /> {x.name}
              </span>
            ))}
          </span>
        )}
      </div>
      <div className="agent-turn-reply">
        <div className="agent-turn-meta">
          <span className={`term-dot ${run.state === 'running' ? 'working' : run.state === 'done' ? 'done' : 'waiting'}`} />
          {run.state !== 'done' && <span className={`agent-state ${run.state}`}>{RUN_STATE[run.state]()}</span>}
          {run.steps.length > 0 && (
            <span className="faint agent-steps" title={run.steps.join(', ')}>
              {t('Used {n} tools', { n: toolCount(run) })}
            </span>
          )}
          <span className="spacer" />
          {run.state === 'running' && <IconButton icon="stop" label={t('Stop')} onClick={() => void cmd('agent.stop', { id: run.id }).catch(onError)} />}
          {run.state !== 'running' && run.answer && <IconButton icon="copy" label={t('Copy the answer')} onClick={() => void navigator.clipboard.writeText(run.answer)} />}
        </div>
        {run.error && <p className="agent-error">{run.error.user}</p>}
        {run.answer ? <Answer text={run.answer} from={`agent-${run.id}`} onOpenLink={onOpenLink} onError={onError} /> : null}
        {!run.limit && <RunProgress run={run} placeholder={t('Looking through the database…')} />}
        {blocks.length > 0 && (
          <div className="db-chat-sql">
            {blocks.map((sql, i) => (
              <button key={i} className="chip" data-testid="db-chat-insert" title={sql.slice(0, 400)} onClick={() => onInsert(sql)}>
                <Icon name="code" /> {blocks.length > 1 ? t('Put SQL {n} in a new query tab', { n: i + 1 }) : t('Put the SQL in a new query tab')}
              </button>
            ))}
          </div>
        )}
      </div>
    </li>
  )
}

/** source: DB 화면에서 고른 데이터 소스. 없으면(아직 고르지 않음) 묻는 칸을 막는다 */
export function DbChat({ source, onInsert, onClose, onOpenLink, onError }: { source: { id: string; name: string } | null; onInsert(sql: string): void; onClose(): void; onOpenLink(link: string): void; onError(e: unknown): void }) {
  const [thread, setThread] = useState<AgentThread | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  /** 가져올 작업 탭의 업무 대화(다음 물음과 함께 간다) */
  /** # 으로 가리킨 작업 탭의 업무 대화(다음 물음과 함께 간다). 이 칸의 #은 업무 대화를 가리킨다(데이터 소스는 이미 고른 하나) */
  const [from, setFrom] = useState<AskRef | null>(null)
  /** # 고르기 창: key면 #을 쳐서 연 것(고르지 않고 Esc로 닫으면 #을 글자로 넣는다) */
  const [picker, setPicker] = useState<'key' | 'button' | null>(null)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const closePicker = (literal?: boolean) => {
    if (literal && picker === 'key') setText((v) => v + '#')
    setPicker(null)
    textRef.current?.focus()
  }
  const list = useRef<HTMLOListElement>(null)
  const seq = useRef(0)
  const id = source?.id
  const load = useCallback(() => {
    const mine = ++seq.current
    if (!id) return setThread(null)
    void cmd('db.chat', { source: id }).then((th) => mine === seq.current && setThread(th), onError)
  }, [id, onError])
  useEffect(() => {
    load()
    return bridge.onEvent((e) => {
      if (e.name !== 'agent.changed' || !e.run.thread) return
      const run = e.run
      // 이 대화의 차례면 그것만 고친다. 끝났으면 다시 읽는다(대화 ID 등이 바뀐다)
      setThread((th) => (th && th.id === run.thread ? { ...th, runs: th.runs.some((r) => r.id === run.id) ? th.runs.map((r) => (r.id === run.id ? run : r)) : [...th.runs, run] } : th))
      if (run.state !== 'running') load()
    })
  }, [load])
  const last = thread?.runs.at(-1)
  useEffect(() => {
    const el = list.current
    if (el) el.scrollTop = el.scrollHeight
  }, [thread?.id, thread?.runs.length, last?.answer.length, last?.progress])
  const running = last?.state === 'running'
  const send = async () => {
    const ask = text.trim()
    if (!ask || !id || busy || running) return
    setBusy(true)
    try {
      const run = await cmd('db.ask', { source: id, ask, ...(from?.project && from.thread ? { from: { project: from.project, thread: from.thread } } : {}) })
      setText('')
      setFrom(null)
      setThread((th) => (th && th.id === run.thread ? { ...th, runs: [...th.runs, run] } : th))
      load()
    } catch (e) {
      onError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <aside className="db-chat" data-testid="db-chat" aria-label={t('AI for this database')}>
      <div className="db-chat-head">
        <Icon name="agent" />
        <span className="db-chat-title" title={source?.name}>
          {source ? source.name : t('AI')}
        </span>
        <span className="spacer" />
        <IconButton icon="plus" label={t('New conversation')} data-testid="db-chat-new" disabled={!id || !thread} onClick={() => id && void cmd('db.chatNew', { source: id }).then(load, onError)} />
        <IconButton icon="close" label={t('Hide the AI pane')} data-testid="db-chat-close" onClick={onClose} />
      </div>
      <ol className="agent-turns db-chat-turns" ref={list}>
        {!thread?.runs.length && (
          <li className="faint db-chat-empty" data-testid="db-chat-empty">
            {source
              ? t('Ask about this database: find a procedure, explain what it does, or have a query written. The AI only reads; it asks you before running a checked procedure.')
              : t('Add or choose a data source first.')}
          </li>
        )}
        {thread?.runs.map((r) => <DbTurn key={r.id} run={r} onInsert={onInsert} onOpenLink={onOpenLink} onError={onError} />)}
      </ol>
      {from && (
        <div className="db-chat-from">
          <span className="chip" data-testid="db-chat-from" title={t('This conversation goes with your next question')}>
            <Icon name="history" /> {from.title}
            <IconButton icon="close" label={t('Remove')} onClick={() => setFrom(null)} />
          </span>
        </div>
      )}
      <div className="db-chat-input">
        {picker && <TagPicker what={{ threads: true }} onPick={(r) => (setFrom(r), closePicker())} onClose={closePicker} />}
        <IconButton icon="hash" label={t('Point to a work conversation to continue (or type #)')} data-testid="db-chat-import" aria-pressed={!!picker} disabled={!id} onClick={() => setPicker((v) => (v ? null : 'button'))} />
        <textarea
          ref={textRef}
          data-testid="db-chat-text"
          value={text}
          rows={3}
          disabled={!id}
          placeholder={id ? t('Ask about this database (Enter sends, Shift+Enter for a new line)') : ''}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // 낱말 처음의 #: 업무 대화를 가리킨다(앱 전체의 # 규칙)
            if (!e.nativeEvent.isComposing && sigilAt(e.currentTarget, e.key) === '#') return (e.preventDefault(), setPicker('key'))
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <TagRulesButton />
        <IconButton icon="send" label={t('Send')} data-testid="db-chat-send" disabled={!id || !text.trim() || busy || running} onClick={() => void send()} />
      </div>
    </aside>
  )
}
