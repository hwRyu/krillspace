// 폰에서 AI에게 맡길 글에 자료(#)와 사람(@)을 붙이는 고르기 화면. PC의 고르기 창(TagPicker)과 같은 규칙:
// #은 채널(기간을 골라)·노트·파일·일정 등이고, 채널은 › 로 안으로 들어가 메시지나 양식 하나로 좁힌다. @는 사람과 그룹이다.
import { useEffect, useState } from 'react'
import type { SearchHit } from '../shared/api'
import { ASK_RANGES, rangeLabel, rangeSince, type AskRange, type RefLine } from '../shared/askRefs'
import type { ChannelForm } from '../shared/forms'
import { t } from '../shared/i18n'
import type { MobileAiPlace } from '../shared/mobileWire'
import { channelTitle, hitKind } from '../shared/tags'
import { clock, Head, useApp } from './ui'

type Channel = { ws: MobileAiPlace; c: MobileAiPlace['channels'][number] }
type Row = { key: string; kind: string; title: string; sub?: string; ref: RefLine; enter?: Channel }
type FoundMessage = { id: string; link: string; at: number; authorName: string; text: string }

const labelOf = (c: Channel['c']) => (c.kind === 'dm' ? `@${channelTitle(c)}` : channelTitle(c))

/** on이 거짓이면 아직 읽지 않는다(작업 탭은 고르기 화면을 처음 열 때 읽는다) */
export function useAiPlaces(on = true): MobileAiPlace[] | null {
  const { client, state, fail } = useApp()
  const [places, setPlaces] = useState<MobileAiPlace[] | null>(null)
  useEffect(() => {
    if (on && state === 'ready') void client.call<MobileAiPlace[]>({ m: 'aiPlaces' }).then(setPlaces, fail)
  }, [client, state, fail, on])
  return places
}

export function RefPicker({ sigil, places, onPick, onBack }: { sigil: '#' | '@'; places: MobileAiPlace[] | null; onPick(r: RefLine): void; onBack(): void }) {
  const { client, fail } = useApp()
  const [q, setQ] = useState('')
  const [range, setRange] = useState<AskRange>('today')
  const [inside, setInside] = useState<Channel | null>(null)
  const [hits, setHits] = useState<SearchHit[]>([])
  const [forms, setForms] = useState<ChannelForm[]>([])
  const [msgs, setMsgs] = useState<FoundMessage[]>([])
  const [busy, setBusy] = useState(false)
  const word = q.trim()
  const low = word.toLowerCase()
  // 맨 위에서 글을 치면 앱 전체에서 찾고, 채널 안에서는 그 기간의 메시지를 찾는다
  useEffect(() => {
    if (sigil === '@' || (!inside && !word)) return (setHits([]), setBusy(false))
    let live = true
    setBusy(true)
    const timer = setTimeout(
      () => {
        const load = inside
          ? client.call<FoundMessage[]>({ m: 'refMessages', ws: inside.ws.id, channel: inside.c.id, since: rangeSince(range).toISOString(), ...(word ? { query: word } : {}) }).then((l) => live && setMsgs(l))
          : client.call<SearchHit[]>({ m: 'refSearch', query: word }).then((l) => live && setHits(l))
        void load.catch((e) => live && fail(e)).finally(() => live && setBusy(false))
      },
      word ? 250 : 0,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [client, fail, sigil, inside, range, word])
  useEffect(() => {
    setForms([])
    if (!inside) return
    let live = true
    client.call<ChannelForm[]>({ m: 'forms', ws: inside.ws.id, channel: inside.c.id }).then((l) => live && setForms(l.filter((f) => !f.unsupported)), fail)
    return () => void (live = false)
  }, [client, fail, inside])

  const channelRef = (x: Channel): RefLine => ({ kind: 'channel', title: `${labelOf(x.c)} · ${x.ws.name}`, link: x.c.link, range, ws: x.ws.id, channel: x.c.id })
  const has = (...s: string[]) => !low || s.some((x) => x.toLowerCase().includes(low))
  let rows: Row[]
  if (sigil === '@')
    rows = (places ?? []).flatMap((ws) => [
      ...ws.members.filter((m) => has(m.name, ws.name)).map((m): Row => ({ key: `${ws.id}:${m.user}`, kind: t('Person'), title: `@${m.name}`, sub: ws.name, ref: { kind: 'person', title: `@${m.name} · ${ws.name}`, link: `krillspace://person/${ws.id}~${m.user}`, ws: ws.id, user: m.user } })),
      ...ws.groups
        .filter((g) => has(g.name, ws.name, ...g.members.map((m) => m.name)))
        .map((g): Row => ({ key: `${ws.id}:g:${g.id}`, kind: t('Chat group'), title: `@${g.name}`, sub: `${ws.name} · ${t('Group · {count} people', { count: g.members.length })}`, ref: { kind: 'group', title: `@${g.name} · ${ws.name}`, link: `krillspace://group/${ws.id}~${g.id}`, ws: ws.id, people: g.members.map((m) => m.name).slice(0, 50) } })),
    ])
  else if (inside) {
    const { ws, c } = inside
    rows = [
      ...(word ? [] : [{ key: 'all', kind: t('Channel'), title: t('The whole channel'), sub: rangeLabel(range), ref: channelRef(inside) }]),
      ...forms.filter((f) => has(f.name)).map((f): Row => ({ key: f.id, kind: t('Form'), title: f.name, sub: f.fields.map((x) => x.label).join(', '), ref: { kind: 'form', title: `${labelOf(c)} › ${t('Form')} › ${f.name}`, link: `${c.link}?form=${f.id}`, ws: ws.id, channel: c.id, form: f.id } })),
      ...msgs.map((m): Row => {
        const text = m.text.replace(/\s+/g, ' ')
        return { key: m.id, kind: t('Message'), title: text.slice(0, 120) || t('(attachment)'), sub: `${m.authorName} · ${clock(m.at)}`, ref: { kind: 'message', title: `${labelOf(c)} › ${m.authorName}: ${text.slice(0, 40)}`, link: m.link, ws: ws.id, channel: c.id } }
      }),
    ]
  } else {
    const chans = (places ?? []).flatMap((ws) => ws.channels.map((c) => ({ ws, c }))).filter((x) => has(channelTitle(x.c), x.ws.name))
    rows = chans.map((x): Row => ({ key: x.c.link, kind: x.c.kind === 'dm' ? t('DM') : t('Channel'), title: labelOf(x.c), sub: `${x.ws.name} · ${rangeLabel(range)}`, ref: channelRef(x), enter: x }))
    rows.push(...hits.filter((h) => !chans.some((x) => x.c.link === h.link)).map((h): Row => ({ key: h.link, kind: hitKind(h.provider), title: h.title, sub: h.snippet || h.subtitle, ref: { title: h.title || h.link, link: h.link, ...(h.read ? { read: h.read } : {}) } })))
  }
  return (
    <div className="m-page" role="dialog" aria-label={sigil === '#' ? t('Point to a place or resource (#)') : t('Point to a person or group (@)')} data-testid="m-refs">
      <Head back={() => (inside ? (setInside(null), setQ('')) : onBack())} title={inside ? labelOf(inside.c) : sigil === '#' ? `# ${t('Places and resources')}` : `@ ${t('People to point to')}`} />
      <div className="m-search">
        <input type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={sigil === '@' ? t('Find a person or group') : inside ? t('Find a message in this period') : t('Find a channel, note, file or event')} data-testid="m-refs-q" />
      </div>
      {sigil === '#' && (
        <div className="m-ranges" role="radiogroup" aria-label={t('Period to read')}>
          {ASK_RANGES.map((r) => (
            <button key={r} role="radio" aria-checked={r === range} className={r === range ? 'on' : ''} onClick={() => setRange(r)}>
              {rangeLabel(r)}
            </button>
          ))}
        </div>
      )}
      <main className="m-body">
        {rows.length === 0 && <p className="m-faint">{busy || places === null ? t('Loading…') : word || inside ? t('No matches') : t('No workspace lets the AI read its chat. Turn on AI access in the workspace settings on your PC, or type to find notes and files.')}</p>}
        <div className="m-pick">
          {rows.map((r) => (
            <div key={r.key} className="m-pick-row">
              <button onClick={() => onPick(r.ref)} data-testid="m-ref">
                <span>
                  {r.title}
                  <small>{[r.kind, r.sub].filter(Boolean).join(' · ')}</small>
                </span>
              </button>
              {r.enter && (
                <button className="m-into" aria-label={t('Go inside')} onClick={() => (setInside(r.enter!), setQ(''), setMsgs([]))} data-testid="m-ref-into">
                  ›
                </button>
              )}
            </div>
          ))}
        </div>
      </main>
    </div>
  )
}
