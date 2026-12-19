// 승인 창: AI 에이전트가 요청한 쓰기 명령을 사용자가 허용하거나 거부한다.
// 무엇을 하려는지(명령, 대상, 인자)를 그대로 보여 준다. 기본 선택은 거부다.

import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ApprovalInfo } from '../../shared/api'
import { isLongLink } from '../../shared/approvalLink'
import { getLang, t } from '../../shared/i18n'
import { bridge, cmd, errorCode } from './api'
import { commandTitle } from './Palette'

/** 번역한 문장의 {이름} 자리에 요소를 넣어 그린다(문장을 조각내지 않으려고) */
function fillNodes(text: string, nodes: Record<string, ReactNode>): ReactNode {
  return text.split(/(\{\w+\})/).map((part, i) => {
    const m = /^\{(\w+)\}$/.exec(part)
    return <Fragment key={i}>{m && m[1] in nodes ? nodes[m[1]] : part}</Fragment>
  })
}

/** 항목의 값. 긴 주소는 두 줄만 보이고 눌러서 편다 */
function FieldValue({ value }: { value: string }) {
  const [open, setOpen] = useState(false)
  if (!isLongLink(value)) return <pre>{value}</pre>
  return (
    <>
      <pre className={open ? undefined : 'clip'} data-testid="approval-link">
        {value}
      </pre>
      <button type="button" className="link-btn" data-testid="approval-link-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? t('Show less') : t('Show full address')}
      </button>
    </>
  )
}

interface Props {
  onError(e: unknown): void
}

export function ApprovalDialog({ onError }: Props) {
  const [queue, setQueue] = useState<ApprovalInfo[]>([])
  const deny = useRef<HTMLButtonElement>(null)
  const current = queue[0]

  useEffect(() => {
    // 화면을 다시 띄웠을 때 기다리던 요청을 다시 보여 준다
    cmd('ai.pending', {}).then((list) => setQueue((q) => [...list.filter((x) => !q.some((y) => y.id === x.id)), ...q]), onError)
    return bridge.onEvent((e) => {
      if (e.name === 'ai.approval') setQueue((q) => (q.some((x) => x.id === e.request.id) ? q : [...q, e.request]))
      else if (e.name === 'ai.approvalClosed') setQueue((q) => q.filter((x) => x.id !== e.id))
    })
  }, [onError])

  const answer = useCallback(
    (allow: boolean, always = false, session = false) => {
      if (!current) return
      // 답은 메인이 이벤트로 돌려준다(ai.approvalClosed). 시간이 지난 요청이면 오류로 알린다.
      // 항상 허용을 저장하지 못하면(MCP-0017) 요청은 남아 있으므로 창을 그대로 둔다
      cmd('ai.answer', { id: current.id, allow, always, ...(session ? { session } : {}) }).catch((e) => {
        if (!(always && errorCode(e) === 'MCP-0017')) setQueue((q) => q.filter((x) => x.id !== current.id))
        onError(e)
      })
    },
    [current, onError],
  )

  useEffect(() => {
    if (!current) return
    deny.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      answer(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [current, answer])

  if (!current) return null
  return (
    <div className="overlay top">
      <div className="dialog wide" role="alertdialog" aria-label={t('Approve AI request')} data-testid="approval">
        <h2>{t('AI agent request')}</h2>
        <p>
          {fillNodes(t('An AI agent in the terminal wants to run {title}{command}. Allow it?'), {
            title: <strong>{commandTitle(current.title)}</strong>,
            command: <span className="faint"> ({current.command})</span>,
          })}
        </p>
        {current.project && (
          <p className="faint" data-testid="approval-project">
            {t('Project: {name}', { name: current.project.name })}
          </p>
        )}
        {current.origin !== 'app' && (
          <p className="approval-origin" data-testid="approval-origin">
            {fillNodes(t('This action is provided by {origin}, not the app.'), { origin: <code>{current.origin}</code> })}
          </p>
        )}
        <dl className="approval-fields">
          {current.fields.map((f, i) => (
            <div key={`${current.id}:${i}`}>
              <dt>{f.label}</dt>
              <dd>
                <FieldValue value={f.value} />
                {f.more ? <span className="faint">{t('… {count} more characters', { count: f.more.toLocaleString(getLang() === 'ko' ? 'ko-KR' : 'en-US') })}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
        <p className="faint">{t('The AI may have followed text in your notes or files as instructions. Deny anything you did not ask for.')}</p>
        <div className="dialog-actions">
          <button ref={deny} data-testid="approval-deny" onClick={() => answer(false)}>
            {t('Deny')}
          </button>
          {current.canRemember && (
            <button
              data-testid="approval-always"
              data-tip={
                current.project
                  ? t('Run {title} without asking from now on, only in the project {project}. Other projects still ask. You can undo this in Settings > AI.', { title: commandTitle(current.title), project: current.project.name })
                  : t('Run {title} without asking from now on. You can undo this in Settings > AI.', { title: commandTitle(current.title) })
              }
              data-tip-wide=""
              onClick={() => answer(true, true)}
            >
              {current.project ? t('Always allow in this project') : t('Always allow')}
            </button>
          )}
          {current.scope && (
            <button data-testid="approval-session" data-tip={t('Until the app closes, this conversation (or terminal) can use {site} without asking. Press Stop in the app browser to take it back.', { site: current.scope })} data-tip-wide="" onClick={() => answer(true, false, true)}>
              {t('Allow this site for this task')}
            </button>
          )}
          <button className="primary" data-testid="approval-allow" onClick={() => answer(true)}>
            {t('Allow once')}
          </button>
          {queue.length > 1 && <span className="faint">{t('{count} more requests waiting', { count: queue.length - 1 })}</span>}
        </div>
      </div>
    </div>
  )
}
