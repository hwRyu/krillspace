// 폰의 양식: 채널의 양식을 골라(FormSheet) 채워 보내고(FormFill), 메시지에 채운 카드(FormCard)와 응답 단추(FlowView)를 보인다.
// 양식을 만들고 고치는 것은 PC에서만 한다. 양식의 이름·항목·선택지와 채운 값은 남이 쓴 글이다: 모두 글자로만 그린다.
import { useEffect, useRef, useState } from 'react'
import { emptyValue, fillForm, isMultiCheck, MAX_FORM_LONG, MAX_FORM_PEOPLE, MAX_FORM_TEXT, type ChannelForm, type FilledField, type FilledForm, type FillIssue, type FormValue, type MessageFlow } from '../shared/forms'
import { formDateText, issueText, prefillOf } from '../shared/formView'
import { t } from '../shared/i18n'
import type { MobilePerson } from '../shared/mobileWire'
import { clock, Head, Icon, SheetHead, useApp } from './ui'

/** 양식을 보낼 곳. thread는 답글이면 그 스레드의 첫 메시지 */
export interface FormPlace {
  ws: string
  channel: string
  thread?: string
  /** 채널 ID → 보이는 이름 */
  nameOf(channel: string): string | undefined
}

function Value({ f }: { f: FilledField }) {
  const v = f.value
  const none = <span className="m-faint">—</span>
  if (typeof v === 'boolean') return v ? <>✓ {t('Checked')}</> : <span className="m-faint">{t('Not checked')}</span>
  if (f.type === 'person') return f.names?.length ? <span className="m-mention">{f.names.map((n) => `@${n}`).join(' ')}</span> : none
  if (Array.isArray(v)) return v.length ? <>{v.map((o) => `✓ ${o}`).join('  ')}</> : none
  if (v === '') return none
  if (f.type === 'date' || f.type === 'datetime') return <>{formDateText(v, f.type === 'datetime')}</>
  return <span className="m-pre">{v}</span>
}

export function FormCard({ form }: { form: FilledForm }) {
  return (
    <div className="m-form-card" data-testid="m-form-card">
      <strong>
        <Icon name="form" size={16} /> {form.title}
      </strong>
      <dl>
        {form.fields.map((f, i) => (
          <div key={i}>
            <dt>{f.label}</dt>
            <dd>
              <Value f={f} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** 응답 단추. 누르면 응답을 남기고, 이어질 링크와 양식을 이 폰에서 연다 */
export function FlowView({ ws, message, flow, form, nameOf }: { ws: string; message: string; flow: MessageFlow; form?: FilledForm; nameOf: FormPlace['nameOf'] }) {
  const { client, fail } = useApp()
  const [busy, setBusy] = useState(false)
  const [links, setLinks] = useState<string[]>([])
  const [next, setNext] = useState<{ channel: string; form: ChannelForm; button: string }[]>([])
  const press = (b: MessageFlow['buttons'][number]) => {
    if (busy || !flow.canPress || !confirm(t('Respond with "{label}"? A response cannot be changed, and what this button is set to do next happens right away.', { label: b.label }))) return
    setBusy(true)
    void client
      .call<{ links: string[]; forms: { channel: string; form: ChannelForm }[] }>({ m: 'pressButton', ws, message, button: b.id })
      .then((r) => (setLinks(r.links), setNext(r.forms.map((f) => ({ ...f, button: b.id })))), fail)
      .finally(() => setBusy(false))
  }
  const d = flow.done
  return (
    <>
      {flow.void && <p className="m-err">{t('Another response was counted first, so this message has no effect.')}</p>}
      {flow.buttons.length > 0 &&
        (d ? (
          <p className={`m-flow-done ${d.style ?? ''}`} data-testid="m-flow-done">
            <Icon name="check" size={16} /> <strong>{d.label}</strong>{' '}
            <span className="m-faint">
              {d.mine ? t('You') : d.byName || t('(no name)')} · {clock(d.at)}
            </span>
          </p>
        ) : (
          <div className="m-flow">
            {flow.buttons.map((b) => (
              <button key={b.id} className={b.style} disabled={busy || !flow.canPress} data-testid="m-flow-button" onClick={() => press(b)}>
                {b.label}
              </button>
            ))}
            <span className="m-faint">{flow.who.length ? t('Waiting for: {names}', { names: flow.who.map((w) => w.name || t('(no name)')).join(', ') }) : t('Anyone in this channel can respond')}</span>
          </div>
        ))}
      {/* 폰은 답을 기다린 뒤에는 새 탭을 스스로 열지 못한다: 눌러 열게 보인다 */}
      {links.map((url) => (
        <a key={url} className="m-flow-link" href={url} target="_blank" rel="noopener noreferrer">
          {url}
        </a>
      ))}
      {next.length > 0 && (
        <FormFill key={next[0].form.id} place={{ ws, channel: next[0].channel, nameOf }} form={next[0].form} prefill={prefillOf(form, next[0].form)} from={{ message, button: next[0].button }} onDone={() => setNext((l) => l.slice(1))} onBack={() => setNext((l) => l.slice(1))} />
      )}
    </>
  )
}

/** 채널의 양식 목록(아래 시트). 고르면 채우는 화면이 뜬다 */
export function FormSheet({ place, onClose, onSent }: { place: FormPlace; onClose(): void; onSent(): void }) {
  const { client, fail } = useApp()
  const [forms, setForms] = useState<ChannelForm[] | null>(null)
  const [fill, setFill] = useState<ChannelForm | null>(null)
  useEffect(() => {
    let live = true
    client.call<ChannelForm[]>({ m: 'forms', ws: place.ws, channel: place.channel }).then(
      (l) => live && setForms(l),
      (e) => live && (fail(e), onClose()),
    )
    return () => void (live = false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, fail, place.ws, place.channel])
  if (fill) return <FormFill place={place} form={fill} onBack={() => setFill(null)} onDone={onSent} />
  return (
    <div className="m-sheet-back" onClick={onClose}>
      <div className="m-sheet" role="dialog" aria-label={t('Send a form')} onClick={(e) => e.stopPropagation()} data-testid="m-forms">
        <SheetHead title={t('Send a form')} onClose={onClose} />
        {forms === null && <p>{t('Loading…')}</p>}
        {forms?.length === 0 && <p>{t('No forms in this channel yet. Make one on your PC.')}</p>}
        <div className="m-pick">
          {forms?.map((f) => (
            <button key={f.id} disabled={f.unsupported} onClick={() => setFill(f)} data-testid="m-form-item">
              <Icon name="form" />
              <span>
                {f.name}
                <small>{f.unsupported ? t('Not usable in this version') : f.description || f.fields.map((x) => x.label).join(', ')}</small>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

/** 양식 채우기: 탭 화면을 덮는다(승인 요청은 그 위에 그대로 보인다) */
function FormFill({ place, form, prefill, from, onBack, onDone }: { place: FormPlace; form: ChannelForm; prefill?: Record<string, FormValue>; from?: { message: string; button: string }; onBack(): void; onDone(): void }) {
  const { client, fail } = useApp()
  const { ws, channel, thread, nameOf } = place
  const [values, setValues] = useState<Record<string, FormValue>>(() => Object.fromEntries(form.fields.map((f) => [f.id, prefill?.[f.id] ?? emptyValue(f)])))
  const [issue, setIssue] = useState<FillIssue | null>(null)
  const [busy, setBusy] = useState(false)
  const [people, setPeople] = useState<MobilePerson[]>([])
  const body = useRef<HTMLElement>(null)
  // 워크플로가 다른 채널에 올리면 그 채널의 사람 가운데서 고른다
  const target = form.flow?.channel ?? channel
  const asksPeople = form.fields.some((f) => f.type === 'person')
  useEffect(() => {
    if (asksPeople) void client.call<MobilePerson[]>({ m: 'channelPeople', ws, channel: target }).then(setPeople, fail)
  }, [client, fail, ws, target, asksPeople])
  const moved = target !== channel
  const whoLabels = form.fields.filter((f) => form.flow?.who?.includes(f.id)).map((f) => f.label)
  const set = (id: string, v: FormValue) => (setValues((cur) => ({ ...cur, [id]: v })), setIssue(null))
  const send = () => {
    if (busy) return
    const r = fillForm(form, values)
    if (!r.ok) {
      setIssue(r)
      body.current?.querySelectorAll('.m-field')[r.field]?.scrollIntoView({ block: 'center' })
      return
    }
    setBusy(true)
    void client
      .call({ m: 'postForm', ws, channel, form: form.id, values, ...(thread ? { thread } : {}), ...(from ? { from } : {}) })
      .then(onDone, fail)
      .finally(() => setBusy(false))
  }
  return (
    <div className="m-page" role="dialog" aria-label={form.name} data-testid="m-form-fill">
      <Head back={onBack} title={form.name} />
      <main className="m-body" ref={body}>
        {form.description && <p className="m-faint m-pre">{form.description}</p>}
        {form.flow && (
          <p className="m-faint">
            {[
              moved ? t('Posted to {channel}.', { channel: nameOf(target) ?? t('another channel') }) : '',
              t('The message gets these buttons: {buttons}.', { buttons: form.flow.buttons.map((b) => b.label).join(', ') }),
              whoLabels.length ? t('Only the people you pick in "{fields}" can press them.', { fields: whoLabels.join(', ') }) : t('Anyone in the channel can press them.'),
            ]
              .filter(Boolean)
              .join(' ')}
          </p>
        )}
        {form.fields.map((f, i) => {
          const v = values[f.id]
          const name = (
            <>
              {f.label}
              {f.required && <b className="m-req"> *</b>}
            </>
          )
          const list = Array.isArray(v) ? v : []
          const flip = (x: string) => set(f.id, list.includes(x) ? list.filter((y) => y !== x) : [...list, x])
          return (
            <div key={f.id} className={`m-field${issue?.field === i ? ' bad' : ''}`} data-testid={`m-field-${i}`}>
              {f.type === 'check' && !isMultiCheck(f) ? (
                <label className="m-check">
                  <input type="checkbox" checked={v === true} onChange={(e) => set(f.id, e.target.checked)} />
                  <span>{name}</span>
                </label>
              ) : (
                <>
                  <span className="m-label">{name}</span>
                  {f.type === 'text' && <input aria-label={f.label} maxLength={MAX_FORM_TEXT} value={v as string} onChange={(e) => set(f.id, e.target.value)} />}
                  {f.type === 'long' && <textarea aria-label={f.label} rows={4} maxLength={MAX_FORM_LONG} value={v as string} onChange={(e) => set(f.id, e.target.value)} />}
                  {f.type === 'date' && <input aria-label={f.label} type="date" max="9999-12-31" value={v as string} onChange={(e) => set(f.id, e.target.value)} />}
                  {f.type === 'datetime' && <input aria-label={f.label} type="datetime-local" max="9999-12-31T23:59" value={v as string} onChange={(e) => set(f.id, e.target.value.slice(0, 16))} />}
                  {f.type === 'person' && <People people={people} picked={list} onToggle={flip} />}
                  {f.type === 'radio' &&
                    f.options!.map((o) => (
                      <label key={o} className="m-check">
                        {/* 꼭 고르지 않아도 되는 항목은 고른 것을 다시 눌러 푼다 */}
                        <input type="radio" name={`m-form-${f.id}`} checked={v === o} onChange={() => set(f.id, o)} onClick={() => !f.required && v === o && set(f.id, '')} />
                        <span>{o}</span>
                      </label>
                    ))}
                  {f.type === 'check' &&
                    f.options!.map((o) => (
                      <label key={o} className="m-check">
                        <input type="checkbox" checked={list.includes(o)} onChange={() => flip(o)} />
                        <span>{o}</span>
                      </label>
                    ))}
                </>
              )}
              {issue?.field === i && <p className="m-err">{issueText(issue.reason)}</p>}
            </div>
          )
        })}
        <button className="m-btn m-wide" disabled={busy} onClick={send} data-testid="m-form-send">
          {thread && !moved ? t('Send as reply') : t('Send')}
        </button>
      </main>
    </div>
  )
}

/** 사람 고르기: 눌러서 켜고 끈다. 많으면 찾는 칸이 함께 보인다 */
function People({ people, picked, onToggle }: { people: MobilePerson[]; picked: string[]; onToggle(user: string): void }) {
  const [q, setQ] = useState('')
  const low = q.trim().toLowerCase()
  const shown = people.filter((p) => picked.includes(p.user) || p.name.toLowerCase().includes(low))
  return (
    <>
      {people.length > 8 && <input type="search" placeholder={t('Find a person or group')} value={q} onChange={(e) => setQ(e.target.value)} />}
      <div className="m-toggles">
        {shown.map((p) => {
          const on = picked.includes(p.user)
          return (
            <button key={p.user} type="button" aria-pressed={on} className={on ? 'on' : ''} disabled={!on && picked.length >= MAX_FORM_PEOPLE} onClick={() => onToggle(p.user)}>
              {p.name}
              {p.me ? ` (${t('Me')})` : ''}
            </button>
          )
        })}
      </div>
    </>
  )
}
