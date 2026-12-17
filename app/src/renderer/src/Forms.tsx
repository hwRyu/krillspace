// 양식 메시지: 입력 칸의 양식 단추로 여는 목록(FormPicker), 채우는 창(FormFillDialog), 양식을 만들고 고치는 창(FormEditDialog),
// 메시지에 그리는 카드(FormCard), 워크플로의 응답 단추(MessageFlowView).
// 워크플로는 양식에 "보낸 뒤"를 정해 둔 것이다: 응답 단추, 누를 사람, 단추마다 이어질 동작. 이어질 동작은 누른 사람의 기기가 한다.
// 양식의 이름·항목·선택지와 채운 값은 남이 쓴 글이다: 모두 글자로만 그린다.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cmd } from './api'
import { Help, Icon, IconButton } from './Icon'
import { PeoplePicker, type Person } from './PeoplePicker'
import { getLang, t } from '../../shared/i18n'
import {
  FLOW_ACTION_TYPES,
  FORM_FIELD_TYPES,
  MAX_BUTTON_LABEL,
  MAX_FIELD_LABEL,
  MAX_FIELD_OPTIONS,
  MAX_FORMS,
  MAX_FORM_DESC,
  MAX_FLOW_ACTIONS,
  MAX_FLOW_BUTTONS,
  MAX_FLOW_TEXT,
  MAX_FLOW_URL,
  MAX_FORM_FIELDS,
  MAX_FORM_LONG,
  MAX_FORM_NAME,
  MAX_FORM_PEOPLE,
  MAX_FORM_TEXT,
  MAX_OPTION,
  checkForm,
  emptyValue,
  fillForm,
  isMultiCheck,
  type ChannelForm,
  type FillIssue,
  type FilledField,
  type FilledForm,
  type FlowAction,
  type FlowButton,
  type FlowStyle,
  type FormDraft,
  type FormField,
  type FormFieldType,
  type FormFlow,
  type FormValue,
  type MessageFlow,
} from '../../shared/forms'

/** 양식 창들이 채널에서 얻는 것: 글을 올릴 수 있는 채널들과, 채널마다 고를 수 있는 사람 */
export interface FormCtx {
  channels: { id: string; name: string }[]
  peopleOf(channel: string): Person[]
}

const typeName = (ty: FormFieldType): string =>
  ({ text: t('Short text'), long: t('Long text'), date: t('Date'), datetime: t('Date and time'), check: t('Checkbox'), radio: t('Pick one'), person: t('People') })[ty]

const locale = () => (getLang() === 'ko' ? 'ko-KR' : 'en-US')

/** 날짜("YYYY-MM-DD")와 날짜·시각("YYYY-MM-DDTHH:mm")을 읽기 좋게. 쓴 그대로의 날과 시각을 보인다(시간대를 옮기지 않음) */
export function formDateText(v: string, time: boolean): string {
  const d = new Date(time ? v : `${v}T00:00`)
  if (Number.isNaN(d.getTime())) return v
  return time
    ? d.toLocaleString(locale(), { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' })
}

// ---- 메시지의 양식 카드 ----

function CardValue({ f }: { f: FilledField }) {
  const v = f.value
  if (typeof v === 'boolean')
    return v ? (
      <span className="form-card-yes">
        <Icon name="check" /> {t('Checked')}
      </span>
    ) : (
      <span className="faint">{t('Not checked')}</span>
    )
  if (f.type === 'person')
    return f.names?.length ? (
      <span className="form-card-picks">
        {f.names.map((n, i) => (
          <span key={i} className="form-card-person">
            @{n}
          </span>
        ))}
      </span>
    ) : (
      <span className="faint">—</span>
    )
  if (Array.isArray(v))
    return v.length ? (
      <span className="form-card-picks">
        {v.map((o) => (
          <span key={o} className="form-card-pick">
            <Icon name="check" /> {o}
          </span>
        ))}
      </span>
    ) : (
      <span className="faint">—</span>
    )
  if (v === '') return <span className="faint">—</span>
  if (f.type === 'date' || f.type === 'datetime') return <span>{formDateText(v, f.type === 'datetime')}</span>
  return <span className={f.type === 'long' ? 'form-card-long' : undefined}>{v}</span>
}

/** 메시지에 실린 채운 양식 */
export function FormCard({ form }: { form: FilledForm }) {
  return (
    <div className="form-card" data-testid="form-card">
      <div className="form-card-title">
        <Icon name="form" />
        <span>{form.title}</span>
      </div>
      <dl>
        {form.fields.map((f, i) => (
          <div key={i} className="form-card-row" data-testid="form-card-row">
            <dt>{f.label}</dt>
            <dd>
              <CardValue f={f} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

// ---- 메시지의 워크플로: 응답 단추와 인정된 응답 ----

const timeText = (at: number) => new Date(at).toLocaleString(locale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** 이어 여는 양식에 미리 채울 값: 원래 글의 항목 가운데 이름과 종류가 같은 것 */
function prefillOf(from: FilledForm | undefined, to: ChannelForm): Record<string, FormValue> {
  const out: Record<string, FormValue> = {}
  for (const f of to.fields) {
    const src = from?.fields.find((x) => x.label === f.label && x.type === f.type)
    if (!src) continue
    const v = src.value
    if (f.type === 'person') out[f.id] = (v as string[]).map((u) => u.slice(0, 16))
    else if (f.type === 'radio') f.options!.includes(v as string) && (out[f.id] = v)
    else if (f.type === 'check' && isMultiCheck(f)) Array.isArray(v) && (out[f.id] = v.filter((o) => f.options!.includes(o)))
    else if (f.type === 'check') typeof v === 'boolean' && (out[f.id] = v)
    else out[f.id] = v
  }
  return out
}

interface FlowViewProps {
  ws: string
  message: string
  flow: MessageFlow
  /** 그 메시지에 실린 채운 양식(이어 여는 양식에 미리 채운다) */
  form?: FilledForm
  ctx: FormCtx
  onError(e: unknown): void
}

/** 메시지의 응답 단추. 누르면 응답을 남기고, 이어질 동작(링크 열기, 다음 양식 열기)을 이 기기에서 한다 */
export function MessageFlowView({ ws, message, flow, form, ctx, onError }: FlowViewProps) {
  const [busy, setBusy] = useState(false)
  /** 단추가 이어 연 양식들(차례로 채운다) */
  const [next, setNext] = useState<{ channel: string; form: ChannelForm; button: string }[]>([])
  const press = (b: MessageFlow['buttons'][number]) => {
    if (busy || !flow.canPress) return
    if (!window.confirm(t('Respond with "{label}"? A response cannot be changed, and what this button is set to do next happens right away.', { label: b.label }))) return
    setBusy(true)
    cmd('chat.pressButton', { ws, message, button: b.id })
      .then((r) => {
        for (const url of r.links) window.open(url)
        setNext(r.forms.map((f) => ({ ...f, button: b.id })))
      }, onError)
      .finally(() => setBusy(false))
  }
  const d = flow.done
  return (
    <>
      {flow.void && (
        <p className="flow-void" data-testid="flow-void">
          <Icon name="stop" /> {t('Another response was counted first, so this message has no effect.')}
        </p>
      )}
      {flow.buttons.length > 0 && (
        <div className="flow-bar" data-testid="flow-bar">
          {d ? (
            <span className={`flow-done${d.style ? ` ${d.style}` : ''}`} data-testid="flow-done">
              <Icon name="check" />
              <strong>{d.label}</strong>
              <span className="faint">
                {d.mine ? t('You') : d.byName || t('(no name)')} · {timeText(d.at)}
              </span>
            </span>
          ) : (
            <>
              <div className="flow-buttons">
                {flow.buttons.map((b) => (
                  <button key={b.id} type="button" className={b.style} data-testid="flow-button" disabled={busy || !flow.canPress} data-tip={flow.canPress ? undefined : t('Only the people named below can respond')} onClick={() => press(b)}>
                    {b.label}
                  </button>
                ))}
              </div>
              <span className="faint flow-who" data-testid="flow-who">
                {flow.who.length ? t('Waiting for: {names}', { names: flow.who.map((w) => w.name || t('(no name)')).join(', ') }) : t('Anyone in this channel can respond')}
              </span>
            </>
          )}
        </div>
      )}
      {next.length > 0 && (
        <FormFillDialog
          key={next[0].form.id}
          ws={ws}
          channel={next[0].channel}
          form={next[0].form}
          ctx={ctx}
          prefill={prefillOf(form, next[0].form)}
          from={{ message, button: next[0].button }}
          onSent={() => setNext((l) => l.slice(1))}
          onClose={() => setNext((l) => l.slice(1))}
          onError={onError}
        />
      )}
    </>
  )
}

// ---- 입력 칸의 양식 목록 ----

interface PickerProps {
  ws: string
  channel: string
  /** 스레드의 답글로 보낼 때 그 스레드의 첫 메시지 */
  thread?: string
  ctx: FormCtx
  onClose(): void
  onError(e: unknown): void
}

/** 채널의 양식을 보이고, 고르면 채우는 창을 연다. 양식을 만들고 고치는 것도 여기서 한다 */
export function FormPicker({ ws, channel, thread, ctx, onClose, onError }: PickerProps) {
  const [forms, setForms] = useState<ChannelForm[] | null>(null)
  const [canShare, setCanShare] = useState(false)
  const [q, setQ] = useState('')
  const [fill, setFill] = useState<ChannelForm | null>(null)
  /** 만들거나 고치는 창: 'new' 또는 고칠 양식 */
  const [edit, setEdit] = useState<ChannelForm | 'new' | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const modal = fill !== null || edit !== null

  const load = useCallback(() => {
    cmd('chat.forms', { ws, channel }).then(
      (r) => {
        setForms(r.forms)
        setCanShare(r.canShare)
      },
      (e) => {
        setForms([])
        onError(e)
      },
    )
  }, [ws, channel, onError])
  useEffect(load, [load])
  useEffect(() => {
    if (!modal) input.current?.focus()
  }, [modal, forms])
  useEffect(() => {
    if (modal) return
    const down = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose()
    document.addEventListener('mousedown', down)
    return () => document.removeEventListener('mousedown', down)
  }, [onClose, modal])

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return (forms ?? []).filter((f) => words.every((w) => `${f.name} ${f.description ?? ''}`.toLowerCase().includes(w)))
  }, [forms, q])

  if (fill) return <FormFillDialog ws={ws} channel={channel} thread={thread} form={fill} ctx={ctx} onSent={onClose} onClose={() => setFill(null)} onError={onError} />
  if (edit)
    return (
      <FormEditDialog
        ws={ws}
        channel={channel}
        form={edit === 'new' ? undefined : edit}
        ctx={ctx}
        others={(forms ?? []).filter((f) => f.shared && !f.unsupported)}
        counts={{ shared: (forms ?? []).filter((f) => f.shared).length, own: (forms ?? []).filter((f) => !f.shared).length }}
        canShare={canShare}
        onDone={() => (setEdit(null), load())}
        onClose={() => setEdit(null)}
        onError={onError}
      />
    )
  return (
    <div className="event-share form-pick" ref={box} role="dialog" aria-label={t('Send a form')} data-testid="form-pick">
      {(forms?.length ?? 0) > 6 && (
        <input
          ref={input}
          value={q}
          placeholder={t('Find a form')}
          data-testid="form-pick-search"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') (e.preventDefault(), onClose())
            else if (e.key === 'Enter' && shown.length === 1 && !shown[0].unsupported) (e.preventDefault(), setFill(shown[0]))
          }}
        />
      )}
      <ul onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        {forms === null && <li className="faint empty">{t('Loading…')}</li>}
        {forms !== null && forms.length === 0 && (
          <li className="faint empty" data-testid="form-pick-empty">
            {t('No forms in this channel yet. Make one, then pick it here to fill it in and send it.')}
          </li>
        )}
        {forms !== null && forms.length > 0 && shown.length === 0 && <li className="faint empty">{t('No forms match.')}</li>}
        {shown.map((f) => (
          <li key={f.id} className="event-share-row form-pick-row">
            <button type="button" data-testid="form-pick-item" disabled={f.unsupported} data-tip={f.unsupported ? t('Made with a newer version of the app. Update the app to use it.') : undefined} onClick={() => setFill(f)}>
              <Icon name={f.shared ? 'form' : 'eye'} />
              <span className="event-share-title">{f.name}</span>
              {f.flow && (
                <span className="form-pick-flow" data-testid="form-pick-flow" data-tip={t('Workflow: the sent message gets response buttons ({buttons})', { buttons: f.flow.buttons.map((b) => b.label).join(', ') })}>
                  <Icon name="check" />
                </span>
              )}
              <span className="faint event-share-where">{f.shared ? t('{count} fields', { count: f.fields.length }) : t('Only me')}</span>
            </button>
            {!f.unsupported && (f.shared ? canShare : true) && <IconButton icon="edit" label={t('Edit this form')} data-testid="form-pick-edit" onClick={() => setEdit(f)} />}
          </li>
        ))}
      </ul>
      <div className="form-pick-foot">
        <button type="button" className="link" data-testid="form-new" onClick={() => setEdit('new')}>
          <Icon name="plus" /> {t('New form')}
        </button>
      </div>
    </div>
  )
}

// ---- 양식 채우기 ----

const issueText = (r: FillIssue['reason']): string =>
  ({ required: t('Fill this in.'), type: t('This answer is not valid.'), long: t('This answer is too long.'), option: t('Pick one of the choices.'), date: t('Enter a valid date.'), person: t('Pick people who are in the channel this is posted to.') })[r]

interface FillProps {
  ws: string
  channel: string
  thread?: string
  form: ChannelForm
  ctx: FormCtx
  /** 미리 채울 값(다른 메시지의 단추에서 이어 연 양식) */
  prefill?: Record<string, FormValue>
  /** 이 양식을 연 응답(메시지와 단추) */
  from?: { message: string; button: string }
  onSent(): void
  onClose(): void
  onError(e: unknown): void
}

export function FormFillDialog({ ws, channel, thread, form, ctx, prefill, from, onSent, onClose, onError }: FillProps) {
  const [values, setValues] = useState<Record<string, FormValue>>(() => Object.fromEntries(form.fields.map((f) => [f.id, prefill?.[f.id] ?? emptyValue(f)])))
  // 워크플로가 다른 채널에 올리면 그 채널의 사람 가운데서 고른다
  const target = form.flow?.channel ?? channel
  const people = useMemo(() => ctx.peopleOf(target), [ctx, target])
  const targetName = form.flow?.channel && form.flow.channel !== channel ? ctx.channels.find((c) => c.id === form.flow!.channel)?.name : undefined
  const whoLabels = form.fields.filter((f) => form.flow?.who?.includes(f.id)).map((f) => f.label)
  const [issue, setIssue] = useState<FillIssue | null>(null)
  const [busy, setBusy] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const set = (id: string, v: FormValue) => {
    setValues((cur) => ({ ...cur, [id]: v }))
    setIssue(null)
  }
  useEffect(() => {
    body.current?.querySelector<HTMLElement>('input, textarea')?.focus()
  }, [])

  const send = () => {
    if (busy) return
    const r = fillForm(form, values)
    if (!r.ok) {
      setIssue(r)
      body.current?.querySelectorAll<HTMLElement>('[data-field]')[r.field]?.scrollIntoView({ block: 'nearest' })
      return
    }
    setBusy(true)
    cmd('chat.postForm', { ws, channel, thread, form: form.id, values, from })
      .then(onSent, onError)
      .finally(() => setBusy(false))
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="dialog form-dialog"
        role="dialog"
        aria-label={form.name}
        data-testid="form-fill"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose()
          else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), send())
        }}
      >
        <div className="channel-dialog-head">
          <h2>{form.name}</h2>
          <IconButton icon="close" label={t('Close')} onClick={onClose} />
        </div>
        {form.description && <p className="faint form-desc">{form.description}</p>}
        {form.flow && (
          <p className="faint form-flow-hint" data-testid="form-flow-hint">
            <Icon name="check" />{' '}
            {[
              form.flow.channel && form.flow.channel !== channel ? t('Posted to {channel}.', { channel: targetName ?? t('another channel') }) : '',
              t('The message gets these buttons: {buttons}.', { buttons: form.flow.buttons.map((b) => b.label).join(', ') }),
              whoLabels.length ? t('Only the people you pick in "{fields}" can press them.', { fields: whoLabels.join(', ') }) : t('Anyone in the channel can press them.'),
            ]
              .filter(Boolean)
              .join(' ')}
          </p>
        )}
        <div className="form-fields" ref={body}>
          {form.fields.map((f, i) => {
            const v = values[f.id]
            const bad = issue?.field === i
            const tid = `form-field-${i}`
            return (
              <div key={f.id} className={`form-field${bad ? ' bad' : ''}`} data-field={f.id}>
                {f.type === 'check' && !isMultiCheck(f) ? (
                  <label className="chtab-radio">
                    <input type="checkbox" data-testid={tid} checked={v === true} onChange={(e) => set(f.id, e.target.checked)} />
                    <span>
                      {f.label}
                      {f.required && <span className="form-req"> *</span>}
                    </span>
                  </label>
                ) : (
                  <>
                    <div className="form-label">
                      {f.label}
                      {f.required && <span className="form-req"> *</span>}
                    </div>
                    {f.type === 'text' && <input className="search" data-testid={tid} maxLength={MAX_FORM_TEXT} value={v as string} onChange={(e) => set(f.id, e.target.value)} />}
                    {f.type === 'long' && <textarea className="search" data-testid={tid} rows={4} maxLength={MAX_FORM_LONG} value={v as string} onChange={(e) => set(f.id, e.target.value)} />}
                    {f.type === 'date' && <input className="search form-date" type="date" data-testid={tid} max="9999-12-31" value={v as string} onChange={(e) => set(f.id, e.target.value)} />}
                    {f.type === 'datetime' && <input className="search form-date" type="datetime-local" data-testid={tid} max="9999-12-31T23:59" value={v as string} onChange={(e) => set(f.id, e.target.value.slice(0, 16))} />}
                    {f.type === 'person' && (
                      <PeoplePicker
                        people={people}
                        picked={v as string[]}
                        onToggle={(u) => set(f.id, (v as string[]).includes(u) ? (v as string[]).filter((x) => x !== u) : [...(v as string[]), u])}
                        max={MAX_FORM_PEOPLE}
                        empty={t('No one to pick in this channel.')}
                        testid={tid}
                        itemTestid={`${tid}-person`}
                      />
                    )}
                    {f.type === 'radio' && (
                      <div className="form-options" role="radiogroup" aria-label={f.label}>
                        {f.options!.map((o, j) => (
                          <label key={o} className="chtab-radio">
                            {/* 꼭 고르지 않아도 되는 항목은 고른 것을 다시 눌러 푼다 */}
                            <input type="radio" name={`form-${f.id}`} data-testid={`${tid}-${j}`} checked={v === o} onChange={() => set(f.id, o)} onClick={() => !f.required && v === o && set(f.id, '')} />
                            <span>{o}</span>
                          </label>
                        ))}
                      </div>
                    )}
                    {f.type === 'check' && (
                      <div className="form-options">
                        {f.options!.map((o, j) => {
                          const picked = (v as string[]).includes(o)
                          return (
                            <label key={o} className="chtab-radio">
                              <input type="checkbox" data-testid={`${tid}-${j}`} checked={picked} onChange={() => set(f.id, picked ? (v as string[]).filter((x) => x !== o) : [...(v as string[]), o])} />
                              <span>{o}</span>
                            </label>
                          )
                        })}
                      </div>
                    )}
                  </>
                )}
                {bad && (
                  <p className="error-text" data-testid="form-field-bad">
                    {issueText(issue.reason)}
                  </p>
                )}
              </div>
            )
          })}
        </div>
        <div className="dialog-actions">
          <button type="button" className="primary" data-testid="form-send" disabled={busy} onClick={send}>
            {thread && !targetName ? t('Send as reply') : t('Send')}
          </button>
          <button type="button" onClick={onClose}>
            {t('Cancel')}
          </button>
        </div>
      </div>
    </div>
  )
}

// ---- 양식 만들기·고치기 ----

type Row = { id: string; label: string; type: FormFieldType; required: boolean; options: string }
const newId = () => Math.random().toString(36).slice(2, 8).padEnd(6, '0')
const rowOf = (f: FormField): Row => ({ id: f.id, label: f.label, type: f.type, required: !!f.required, options: (f.options ?? []).join('\n') })
const optionsOf = (r: Row): string[] => (r.type === 'check' || r.type === 'radio' ? [...new Set(r.options.split('\n').map((o) => o.trim()).filter(Boolean))] : [])
/** 워크플로를 고치는 동안의 모양: 동작마다 종류와, 종류별로 쓰는 값 */
type ActRow = { key: string; type: FlowAction['type']; text: string; channel: string; url: string; form: string }
type BtnRow = { id: string; label: string; style: '' | FlowStyle; actions: ActRow[] }
interface FlowState {
  on: boolean
  /** 올릴 채널. ''이면 양식을 고른 채널 */
  channel: string
  /** 단추를 누를 사람을 정하는 사람 항목의 ID */
  who: string[]
  buttons: BtnRow[]
}
const actRow = (a?: FlowAction): ActRow => ({
  key: newId(),
  type: a?.type ?? 'reply',
  text: a && (a.type === 'reply' || a.type === 'post') ? a.text : '',
  channel: a?.type === 'post' ? a.channel : '',
  url: a?.type === 'link' ? a.url : '',
  form: a?.type === 'form' ? a.form : '',
})
const btnRow = (b: FlowButton): BtnRow => ({ id: b.id, label: b.label, style: b.style ?? '', actions: (b.actions ?? []).map(actRow) })
/** 워크플로를 켰을 때의 첫 모양: 승인과 반려, 누르면 스레드에 답글로 알린다 */
const starterButtons = (): BtnRow[] => [
  { id: newId(), label: t('Approve'), style: 'primary', actions: [actRow({ type: 'reply', text: t('Approved.') })] },
  { id: newId(), label: t('Decline'), style: 'danger', actions: [actRow({ type: 'reply', text: t('Declined.') })] },
]
const flowState = (f?: FormFlow): FlowState => (f ? { on: true, channel: f.channel ?? '', who: f.who ?? [], buttons: f.buttons.map(btnRow) } : { on: false, channel: '', who: [], buttons: [] })
const actionOf = (a: ActRow): FlowAction =>
  a.type === 'reply' ? { type: 'reply', text: a.text.trim() } : a.type === 'post' ? { type: 'post', channel: a.channel, text: a.text.trim() } : a.type === 'link' ? { type: 'link', url: a.url.trim() } : { type: 'form', form: a.form }
const actionName = (ty: FlowAction['type']): string =>
  ({ reply: t('Reply in the thread'), post: t('Post to another channel'), link: t('Open a link'), form: t('Open another form') })[ty]

const draftOf = (name: string, description: string, rows: Row[], flow: FlowState, here: string): FormDraft => {
  // 누를 사람을 정하는 항목은 꼭 채워야 한다(비면 누를 사람이 없다)
  const who = flow.on ? flow.who.filter((id) => rows.some((r) => r.id === id && r.type === 'person')) : []
  return {
    name: name.trim(),
    ...(description.trim() ? { description: description.trim() } : {}),
    fields: rows.map((r) => {
      const options = optionsOf(r)
      return { id: r.id, label: r.label.trim(), type: r.type, ...(r.required || who.includes(r.id) ? { required: true } : {}), ...(options.length ? { options } : {}) }
    }),
    ...(flow.on
      ? {
          flow: {
            ...(flow.channel && flow.channel !== here ? { channel: flow.channel } : {}),
            ...(who.length ? { who } : {}),
            buttons: flow.buttons.map((b) => ({ id: b.id, label: b.label.trim(), ...(b.style ? { style: b.style } : {}), ...(b.actions.length ? { actions: b.actions.map(actionOf) } : {}) })),
          },
        }
      : {}),
  }
}

interface EditProps {
  ws: string
  channel: string
  /** 고칠 양식. 없으면 새로 만든다 */
  form?: ChannelForm
  ctx: FormCtx
  /** 이 채널의 모두가 쓰는 양식(단추가 이어 열 양식으로 고른다) */
  others: ChannelForm[]
  /** 지금 있는 양식 수(한도를 알리는 데 쓴다) */
  counts: { shared: number; own: number }
  canShare: boolean
  onDone(): void
  onClose(): void
  onError(e: unknown): void
}

export function FormEditDialog({ ws, channel, form, ctx, others, counts, canShare, onDone, onClose, onError }: EditProps) {
  const [flow, setFlow] = useState<FlowState>(() => flowState(form?.flow))
  const setBtn = (i: number, part: Partial<BtnRow>) => setFlow((f) => ({ ...f, buttons: f.buttons.map((b, j) => (j === i ? { ...b, ...part } : b)) }))
  const setAct = (i: number, k: number, part: Partial<ActRow>) => setFlow((f) => ({ ...f, buttons: f.buttons.map((b, j) => (j === i ? { ...b, actions: b.actions.map((a, n) => (n === k ? { ...a, ...part } : a)) } : b)) }))
  const [name, setName] = useState(form?.name ?? '')
  const [description, setDescription] = useState(form?.description ?? '')
  const [rows, setRows] = useState<Row[]>(() => (form?.fields.length ? form.fields.map(rowOf) : [{ id: newId(), label: '', type: 'text', required: false, options: '' }]))
  const [shared, setShared] = useState(form ? form.shared : false)
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)

  const draft = draftOf(name, description, rows, flow, channel)
  const personRows = rows.filter((r) => r.type === 'person')
  const targets = ctx.channels.filter((c) => c.id !== channel)
  const issue = checkForm(draft)
  const full = !form && (shared ? counts.shared : counts.own) >= MAX_FORMS
  const setRow = (i: number, part: Partial<Row>) => setRows((l) => l.map((r, j) => (j === i ? { ...r, ...part } : r)))
  const move = (i: number, by: number) =>
    setRows((l) => {
      const j = i + by
      if (j < 0 || j >= l.length) return l
      const out = [...l]
      ;[out[i], out[j]] = [out[j], out[i]]
      return out
    })
  const why = !issue
    ? ''
    : issue.reason === 'name'
      ? t('Give the form a name.')
      : issue.reason === 'label'
        ? t('Every field needs a name.')
        : issue.reason === 'options'
          ? t('"Pick one" needs at least two different choices, one per line (up to {max}).', { max: MAX_FIELD_OPTIONS })
          : issue.reason === 'flow'
            ? issue.part === 'label'
              ? t('Every button needs a name.')
              : issue.part === 'text'
                ? t('Write the message for each "reply" or "post" step.')
                : issue.part === 'channel'
                  ? t('Pick the channel to post to.')
                  : issue.part === 'url'
                    ? t('Enter a link that starts with http:// or https://.')
                    : issue.part === 'action'
                      ? t('Pick the form to open.')
                      : t('Check the workflow buttons.')
            : t('Check the fields.')

  const save = () => {
    setTried(true)
    if (issue || busy || full) return
    setBusy(true)
    cmd('chat.saveForm', { ws, channel, id: form?.id, shared, ...draft })
      .then(onDone, onError)
      .finally(() => setBusy(false))
  }
  const remove = () => {
    if (!form || busy) return
    if (!window.confirm(form.shared ? t('Remove the form "{name}" for everyone in this channel? Messages already sent with it stay.', { name: form.name }) : t('Remove the form "{name}"? Messages already sent with it stay.', { name: form.name }))) return
    setBusy(true)
    cmd('chat.deleteForm', { ws, channel, id: form.id })
      .then(onDone, onError)
      .finally(() => setBusy(false))
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="dialog chtab-dialog form-dialog" role="dialog" aria-label={form ? t('Edit form') : t('New form')} data-testid="form-edit" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <div className="channel-dialog-head">
          <h2>{form ? t('Edit form') : t('New form')}</h2>
          <IconButton icon="close" label={t('Close')} onClick={onClose} />
        </div>
        <label className="dialog-field">
          {t('Form name')}
          <input className="search" data-testid="form-name" autoFocus maxLength={MAX_FORM_NAME} placeholder={t('e.g. Leave request')} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="dialog-field">
          {t('Description (optional)')}
          <input className="search" data-testid="form-description" maxLength={MAX_FORM_DESC} placeholder={t('Shown above the fields when filling it in')} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>

        <fieldset className="chtab-group" data-testid="form-rows">
          <legend>{t('Fields ({count})', { count: rows.length })}</legend>
          {rows.map((r, i) => (
            <div key={r.id} className={`form-row${tried && issue?.field === i ? ' bad' : ''}`} data-testid="form-row">
              <div className="chtab-link-row">
                <input className="search" data-testid="form-row-label" maxLength={MAX_FIELD_LABEL} placeholder={t('Field name')} value={r.label} onChange={(e) => setRow(i, { label: e.target.value })} />
                <select className="form-type" data-testid="form-row-type" aria-label={t('Kind of field')} value={r.type} onChange={(e) => setRow(i, { type: e.target.value as FormFieldType })}>
                  {FORM_FIELD_TYPES.map((ty) => (
                    <option key={ty} value={ty}>
                      {typeName(ty)}
                    </option>
                  ))}
                </select>
                <label className="form-row-req" data-tip={flow.on && flow.who.includes(r.id) && r.type === 'person' ? t('Required, because this field decides who can press the buttons') : t('People must fill this in before sending')}>
                  <input type="checkbox" data-testid="form-row-required" checked={r.required || (flow.on && flow.who.includes(r.id) && r.type === 'person')} disabled={flow.on && flow.who.includes(r.id) && r.type === 'person'} onChange={(e) => setRow(i, { required: e.target.checked })} />
                  <span>{t('Required')}</span>
                </label>
                <IconButton icon="chevronUp" label={t('Move up')} disabled={i === 0} onClick={() => move(i, -1)} />
                <IconButton icon="chevronDown" label={t('Move down')} disabled={i === rows.length - 1} onClick={() => move(i, 1)} />
                <IconButton icon="trash" label={t('Remove this field')} data-testid="form-row-remove" disabled={rows.length === 1} onClick={() => setRows((l) => l.filter((_, j) => j !== i))} />
              </div>
              {(r.type === 'radio' || r.type === 'check') && (
                <textarea
                  className="search form-row-options"
                  data-testid="form-row-options"
                  rows={Math.min(6, Math.max(2, r.options.split('\n').length))}
                  maxLength={(MAX_OPTION + 1) * MAX_FIELD_OPTIONS}
                  placeholder={r.type === 'radio' ? t('Choices, one per line') : t('Choices, one per line (leave empty for a single checkbox)')}
                  value={r.options}
                  onChange={(e) => setRow(i, { options: e.target.value })}
                />
              )}
            </div>
          ))}
          {rows.length < MAX_FORM_FIELDS && (
            <button type="button" className="link" data-testid="form-row-add" onClick={() => setRows((l) => [...l, { id: newId(), label: '', type: 'text', required: false, options: '' }])}>
              {t('Add a field')}
            </button>
          )}
        </fieldset>

        <fieldset className="chtab-group" data-testid="form-flow">
          <legend>
            {t('Workflow')}{' '}
            <Help
              testid="form-flow-help"
              text={t(
                'A workflow adds response buttons (such as Approve and Decline) to the message this form sends. The first response counts and cannot be changed. What a button does next (reply, post to another channel, open a link, open another form) is done by the app of the person who pressed it, in their name. There is no server, so nothing runs until someone presses.',
              )}
            />
          </legend>
          <label className="chtab-radio">
            <input type="checkbox" data-testid="form-flow-on" checked={flow.on} onChange={(e) => setFlow((f) => ({ ...f, on: e.target.checked, buttons: e.target.checked && f.buttons.length === 0 ? starterButtons() : f.buttons }))} />
            <span>
              {t('Add response buttons to the sent message')} <span className="faint">{t('For approvals and requests that need an answer.')}</span>
            </span>
          </label>
          {flow.on && (
            <div className="flow-edit">
              <label className="dialog-field">
                {t('Post the message to')}
                <select className="form-type" data-testid="form-flow-channel" value={flow.channel} onChange={(e) => setFlow((f) => ({ ...f, channel: e.target.value }))}>
                  <option value="">{t('The channel where the form is filled in')}</option>
                  {targets.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="form-label flow-edit-label">{t('Who can press the buttons')}</div>
              {personRows.length === 0 ? (
                <p className="faint" data-testid="form-flow-anyone">
                  {t('Anyone in the channel. To limit it, add a "People" field above (for example "Approver") and tick it here.')}
                </p>
              ) : (
                <>
                  {personRows.map((r) => (
                    <label key={r.id} className="chtab-radio">
                      <input type="checkbox" data-testid="form-flow-who" checked={flow.who.includes(r.id)} onChange={(e) => setFlow((f) => ({ ...f, who: e.target.checked ? [...f.who, r.id] : f.who.filter((x) => x !== r.id) }))} />
                      <span>{t('The people picked in "{field}"', { field: r.label.trim() || t('Field name') })}</span>
                    </label>
                  ))}
                  {!flow.who.some((id) => personRows.some((r) => r.id === id)) && <p className="faint">{t('Nothing ticked: anyone in the channel can press them.')}</p>}
                </>
              )}
              <div className="form-label flow-edit-label">{t('Buttons ({count})', { count: flow.buttons.length })}</div>
              {flow.buttons.map((b, i) => (
                <div key={b.id} className={`flow-btn${tried && issue?.reason === 'flow' && issue.button === i ? ' bad' : ''}`} data-testid="flow-btn">
                  <div className="chtab-link-row">
                    <input className="search" data-testid="flow-btn-label" maxLength={MAX_BUTTON_LABEL} placeholder={t('Button name')} value={b.label} onChange={(e) => setBtn(i, { label: e.target.value })} />
                    <select className="form-type" data-testid="flow-btn-style" aria-label={t('Button look')} value={b.style} onChange={(e) => setBtn(i, { style: e.target.value as BtnRow['style'] })}>
                      <option value="">{t('Plain')}</option>
                      <option value="primary">{t('Highlighted')}</option>
                      <option value="danger">{t('Red')}</option>
                    </select>
                    <IconButton icon="trash" label={t('Remove this button')} data-testid="flow-btn-remove" disabled={flow.buttons.length === 1} onClick={() => setFlow((f) => ({ ...f, buttons: f.buttons.filter((_, j) => j !== i) }))} />
                  </div>
                  {b.actions.map((a, k) => (
                    <div key={a.key} className="chtab-link-row flow-act" data-testid="flow-act">
                      <span className="faint flow-act-then">{k === 0 ? t('Then') : t('and')}</span>
                      <select className="form-type" data-testid="flow-act-type" aria-label={t('What happens next')} value={a.type} onChange={(e) => setAct(i, k, { type: e.target.value as FlowAction['type'] })}>
                        {FLOW_ACTION_TYPES.map((ty) => (
                          <option key={ty} value={ty}>
                            {actionName(ty)}
                          </option>
                        ))}
                      </select>
                      {a.type === 'post' && (
                        <select className="form-type" data-testid="flow-act-channel" aria-label={t('Channel to post to')} value={a.channel} onChange={(e) => setAct(i, k, { channel: e.target.value })}>
                          <option value="">{t('Pick a channel')}</option>
                          {ctx.channels.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      )}
                      {(a.type === 'reply' || a.type === 'post') && <input className="search" data-testid="flow-act-text" maxLength={MAX_FLOW_TEXT} placeholder={t('Message to post')} value={a.text} onChange={(e) => setAct(i, k, { text: e.target.value })} />}
                      {a.type === 'link' && <input className="search" data-testid="flow-act-url" maxLength={MAX_FLOW_URL} placeholder="https://" value={a.url} onChange={(e) => setAct(i, k, { url: e.target.value })} />}
                      {a.type === 'form' && (
                        <select className="form-type flow-act-form" data-testid="flow-act-form" aria-label={t('Form to open')} value={a.form} onChange={(e) => setAct(i, k, { form: e.target.value })}>
                          <option value="">{t('Pick a form')}</option>
                          {others.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                      )}
                      <IconButton icon="close" label={t('Remove this step')} data-testid="flow-act-remove" onClick={() => setBtn(i, { actions: b.actions.filter((_, n) => n !== k) })} />
                    </div>
                  ))}
                  {b.actions.length < MAX_FLOW_ACTIONS && (
                    <button type="button" className="link flow-act-add" data-testid="flow-act-add" onClick={() => setBtn(i, { actions: [...b.actions, actRow()] })}>
                      {b.actions.length === 0 ? t('Add what happens after this button') : t('Add another step')}
                    </button>
                  )}
                </div>
              ))}
              {flow.buttons.length < MAX_FLOW_BUTTONS && (
                <button type="button" className="link" data-testid="flow-btn-add" onClick={() => setFlow((f) => ({ ...f, buttons: [...f.buttons, { id: newId(), label: '', style: '', actions: [] }] }))}>
                  {t('Add a button')}
                </button>
              )}
            </div>
          )}
        </fieldset>

        <fieldset className="chtab-group" data-testid="form-who">
          <legend>{t('Who can use this form')}</legend>
          {form ? (
            <p className="faint">{form.shared ? t('Everyone in this channel can use this form') : t('Only you use this form (on this device)')}</p>
          ) : (
            <>
              <label className="chtab-radio">
                <input type="radio" name="form-who" data-testid="form-who-me" checked={!shared} onChange={() => setShared(false)} />
                <span>
                  {t('Only me')} <span className="faint">{t('Kept on this device. Your other devices do not get it.')}</span>
                </span>
              </label>
              <label className="chtab-radio">
                <input type="radio" name="form-who" data-testid="form-who-all" checked={shared} disabled={!canShare} onChange={() => setShared(true)} />
                <span>
                  {t('Everyone in this channel')} {!canShare && <span className="faint">{t('Only channel admins can change the forms everyone uses here.')}</span>}
                </span>
              </label>
            </>
          )}
        </fieldset>

        {full && <p className="error-text">{t('This channel already has 30 forms of this kind. Remove one first.')}</p>}
        {tried && issue && (
          <p className="error-text" data-testid="form-edit-bad">
            {why}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="primary" data-testid="form-save" disabled={busy || full} onClick={save}>
            {form ? t('Save') : t('Create form')}
          </button>
          <button type="button" onClick={onClose}>
            {t('Cancel')}
          </button>
          {form && (
            <button type="button" className="danger chtab-remove" data-testid="form-remove" disabled={busy} onClick={remove}>
              {t('Remove form')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
