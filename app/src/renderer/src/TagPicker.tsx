// 앱 전체의 기호 규칙(어느 입력 칸에서나 같다)
//   #  자료와 장소를 가리킨다: 채널, 노트, 공유 노트, 파일, 일정, 플러그인 데이터, 업무 대화.
//      고르기 창에서 → 로 안으로 들어가 좁힌다(예: #배포 › 양식 › 배포 승인서, #배포 › 메시지 › 그 글).
//   @  사람을 가리킨다.
//   /  할 일을 한다(넣기 메뉴, 프롬프트, 양식 채우기).
// 이 파일은 AI에게 맡기는 칸(작업 탭, 빠른 질의, DB AI 칸)이 쓰는 고르기 창과 규칙 도움말이다.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AgentThreadInfo, AiProject, ChannelInfo, ChatGroup, ChatMessage, MemberInfo, SearchHit, WorkspaceInfo } from '../../shared/api'
import type { ChannelForm } from '../../shared/forms'
import { t } from '../../shared/i18n'
import { hitKind } from '../../shared/tags'
import { ASK_RANGES, rangeLabel, rangeSince, type AskRange } from './agentAsk'
import type { AskRef } from './AskAttach'
import { cmd } from './api'
import { channelTitle } from './ChatExtras'
import { GoLink } from './goto'
import { IconButton } from './Icon'
import { keepSeen } from './keynav'

const refOf = (h: SearchHit): AskRef => ({ title: h.title, link: h.link, ...(h.read ? { read: h.read } : {}) })

interface ChannelRow {
  ws: WorkspaceInfo
  c: ChannelInfo
}

/** # 고르기 창의 단계 */
type Level =
  | { kind: 'root' }
  | { kind: 'channel'; row: ChannelRow }
  | { kind: 'periods'; row: ChannelRow }
  | { kind: 'messages'; row: ChannelRow }
  | { kind: 'forms'; row: ChannelRow }
  | { kind: 'projects' }
  | { kind: 'threads'; project: string; name: string }

interface Item {
  key: string
  kind?: string
  title: string
  sub?: string
  /** 고를 수 없는 까닭 */
  off?: string
  offTip?: string
  /** 고를 수 없는 까닭을 그 자리에서 푸는 단추(AI 접근 켜기 등). 풀면 줄을 다시 그린다 */
  fix?: { label: string; run(): Promise<unknown> }
  /** → 로 들어갈 단계 */
  enter?: Level
  /** Enter로 붙일 것. 없으면 Enter도 들어간다 */
  pick?: () => AskRef
  on?: boolean
}

/** 읽을 수 있는 워크스페이스(참여 중이거나 읽기 전용) */
async function workspaces(): Promise<WorkspaceInfo[]> {
  return (await cmd('ws.list', {}).catch(() => [] as WorkspaceInfo[])).filter((w) => w.phase === 'active' || w.phase === 'readonly')
}

// channelTitle이 기호를 붙여 준다(# 이름, 🔒 이름). DM만 @를 붙인다
const projectName = (p: AiProject) => (p.id === 'default' ? t('Default project') : p.name)
const chanLabel = (c: ChannelInfo) => (c.kind === 'dm' ? `@${channelTitle(c)}` : channelTitle(c))
/** 에이전트가 읽을 수 없는 채널(AI 접근이 꺼진 워크스페이스, AI에게 숨긴 채널)은 고를 수 없다. 줄의 단추로 그 자리에서 켠다(이 기기의 설정) */
const chanOff = (r: ChannelRow) => (!r.ws.aiAccess ? t('AI access off') : r.c.aiHidden ? t('Hidden from AI') : '')
const chanOffTip = (r: ChannelRow) => (!r.ws.aiAccess ? t("AI access is off for this workspace, so the AI can't read it.") : r.c.aiHidden ? t('This channel is hidden from AI.') : undefined)
const chanRef = (r: ChannelRow, range: AskRange): AskRef => ({ kind: 'channel', title: `${chanLabel(r.c)} · ${r.ws.name}`, link: r.c.link, range, ws: r.ws.id, channel: r.c.id })

/** 고르기 창의 뼈대: 위의 길(빵 부스러기), 찾는 칸, 목록, 아래의 키 안내. 세 기호의 창이 같은 모양과 키를 쓴다 */
function Shell(p: {
  testid: string
  label: string
  sigil: '#' | '@' | '/'
  crumbs: string[]
  q: string
  setQ(q: string): void
  placeholder: string
  items: Item[]
  loading: boolean
  empty: ReactNode
  extra?: ReactNode
  hints: string
  onPick(it: Item): void
  onEnter(it: Item): void
  onUp(): boolean
  onTab?(back: boolean): void
  onClose(literal?: boolean): void
}) {
  const [i, setI] = useState(0)
  const [help, setHelp] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [p.crumbs.length])
  useEffect(() => setI(0), [p.q, p.crumbs.length])
  const at = Math.min(i, Math.max(0, p.items.length - 1))
  const cur = p.items[at]
  return (
    <div className="ask-refs tag-picker" data-testid={p.testid} role="dialog" aria-label={p.label}>
      <div className="tag-crumb" data-testid="tag-crumb">
        <span className="tag-sigil">{p.sigil}</span>
        {p.crumbs.map((c, k) => (
          <span key={k} className="tag-crumb-part">
            {c}
          </span>
        ))}
        <IconButton icon="help" label={t('How #, @ and / work')} data-testid="tag-help" aria-pressed={help} tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => setHelp((v) => !v)} />
      </div>
      {help && <TagRules />}
      <input
        ref={input}
        value={p.q}
        data-testid="tag-input"
        placeholder={p.placeholder}
        onChange={(e) => p.setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          const el = e.currentTarget
          if (e.key === 'ArrowDown') (e.preventDefault(), setI(Math.min(at + 1, p.items.length - 1)))
          else if (e.key === 'ArrowUp') (e.preventDefault(), setI(Math.max(at - 1, 0)))
          else if (e.key === 'Enter') {
            e.preventDefault()
            if (cur && !cur.off) p.onPick(cur)
            // 고를 수 없지만 그 자리에서 풀 수 있는 줄: Enter로 푼다(단추와 같다)
            else if (cur?.off && cur.fix) void cur.fix.run().catch(() => undefined)
          } else if (e.key === 'ArrowRight' && el.selectionStart === el.value.length && cur?.enter && !cur.off) (e.preventDefault(), p.onEnter(cur))
          else if (e.key === 'ArrowLeft' && el.selectionStart === 0 && el.selectionEnd === 0) {
            if (p.onUp()) e.preventDefault()
          } else if (e.key === 'Backspace' && !p.q) {
            e.preventDefault()
            if (!p.onUp()) p.onClose()
          } else if (e.key === 'Tab' && p.onTab) (e.preventDefault(), p.onTab(e.shiftKey))
          else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), p.onClose(!p.q && p.crumbs.length === 0))
        }}
        onBlur={() => setTimeout(() => !document.activeElement?.closest('.ask-refs') && p.onClose(), 0)}
      />
      {p.extra}
      <div className="insert-results" role="listbox" onMouseDown={(e) => e.preventDefault()}>
        {!p.loading && p.items.length === 0 && <div className="faint insert-empty">{p.empty}</div>}
        {p.items.map((it, k) => (
          <div
            key={it.key}
            role="option"
            aria-selected={k === at}
            aria-disabled={!!it.off && !it.fix}
            data-off={it.off ? 'yes' : undefined}
            ref={keepSeen(k === at)}
            className={`insert-item hit${k === at ? ' on' : ''}${it.off ? ' off' : ''}${it.on ? ' picked' : ''}`}
            data-testid="tag-hit"
            title={it.offTip}
            onMouseEnter={() => setI(k)}
            onClick={() => !it.off && p.onPick(it)}
          >
            <span className="insert-kind">{it.kind ?? ''}</span>
            <span className="insert-title">
              {it.title}
              {it.enter && !it.off && (
                <button type="button" className="tag-enter" data-testid="tag-enter" tabIndex={-1} aria-label={t('Go inside')} onClick={(e) => (e.stopPropagation(), p.onEnter(it))}>
                  ›
                </button>
              )}
            </span>
            {(it.sub || it.off) && (
              <span className="insert-sub faint">
                {it.off ? `${it.sub ? `${it.sub} · ` : ''}${it.off}` : it.sub}
                {it.off && it.fix && <FixButton fix={it.fix} />}
              </span>
            )}
          </div>
        ))}
      </div>
      <div className="tag-keys faint">{p.hints}</div>
    </div>
  )
}

/** 고를 수 없는 줄을 그 자리에서 푸는 작은 단추 */
function FixButton({ fix }: { fix: NonNullable<Item['fix']> }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className="go-link"
      data-testid="tag-fix"
      tabIndex={-1}
      disabled={busy}
      onClick={(e) => {
        e.stopPropagation()
        setBusy(true)
        fix.run().finally(() => setBusy(false))
      }}
    >
      {fix.label}
    </button>
  )
}

/** 고른 기간 단추(Tab으로도 바꾼다) */
function Ranges({ range, setRange }: { range: AskRange; setRange(r: AskRange): void }) {
  return (
    <div className="ask-ranges" role="radiogroup" aria-label={t('Period to read (Tab to change)')} title={t('Period to read (Tab to change)')} onMouseDown={(e) => e.preventDefault()}>
      {ASK_RANGES.map((r) => (
        <button key={r} type="button" role="radio" aria-checked={r === range} className={r === range ? 'on' : ''} data-testid={`ask-range-${r}`} tabIndex={-1} onClick={() => setRange(r)}>
          {rangeLabel(r)}
        </button>
      ))}
    </div>
  )
}

/**
 * # 고르기 창: 자료와 장소를 가리킨다. 채널은 → 로 들어가 기간·메시지·양식으로 좁히고, 글을 치면 노트·파일·일정·메시지 등 앱 전체에서 찾는다.
 * what: 이 칸에서 붙일 수 있는 것(작업 탭은 채널과 찾기, DB AI 칸은 업무 대화)
 */
export function TagPicker({ onPick, onClose, what = { channels: true, search: true } }: { onPick(r: AskRef): void; /** literal: Esc로 닫음(#을 쳐서 열었으면 그 글자를 넣는다) */ onClose(literal?: boolean): void; what?: { channels?: boolean; search?: boolean; threads?: boolean } }) {
  const [path, setPath] = useState<Level[]>([{ kind: 'root' }])
  const level = path[path.length - 1]
  const [q, setQ] = useState('')
  const [range, setRange] = useState<AskRange>('today')
  const [rows, setRows] = useState<ChannelRow[] | null>(what.channels ? null : [])
  const [hits, setHits] = useState<SearchHit[]>([])
  const [msgs, setMsgs] = useState<ChatMessage[] | null>(null)
  const [forms, setForms] = useState<ChannelForm[] | null>(null)
  const [threads, setThreads] = useState<AgentThreadInfo[] | null>(null)
  const [projects, setProjects] = useState<AiProject[] | null>(null)
  const [busy, setBusy] = useState(false)
  // 채널 목록(최근에 말이 오간 것부터)
  useEffect(() => {
    if (!what.channels) return
    let gone = false
    void (async () => {
      const wss = await workspaces()
      const lists = await Promise.all(wss.map((w) => cmd('chat.channels', { ws: w.id }).then((l) => l.filter((c) => !c.left && !c.forgotten).map((c) => ({ ws: w, c })), () => [] as ChannelRow[])))
      if (!gone) setRows(lists.flat().sort((a, b) => b.c.lastAt - a.c.lastAt))
    })()
    return () => {
      gone = true
    }
  }, [what.channels])
  // 맨 위에서 글을 치면 앱 전체에서 찾는다
  const word = q.trim()
  useEffect(() => {
    if (!what.search || level.kind !== 'root' || !word) return setHits([])
    let gone = false
    const timer = setTimeout(() => {
      setBusy(true)
      void cmd('search.all', { query: word, limit: 30 })
        .then((r) => !gone && setHits(r))
        .catch(() => !gone && setHits([]))
        .finally(() => !gone && setBusy(false))
    }, 150)
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [word, level.kind, what.search])
  // 채널의 메시지: 고른 기간 안에서(글을 치면 그 기간 안에서 찾는다)
  const msgRow = level.kind === 'messages' ? level.row : undefined
  useEffect(() => {
    if (!msgRow) return setMsgs(null)
    let gone = false
    const since = rangeSince(range)
    const timer = setTimeout(
      () => {
        setBusy(true)
        const load = word
          ? cmd('chat.search', { query: word, ws: msgRow.ws.id, limit: 100 }).then((l) => l.filter((m) => m.channel === msgRow.c.id && m.at >= since.getTime()))
          : cmd('chat.messages', { ws: msgRow.ws.id, channel: msgRow.c.id, since: since.toISOString(), limit: 100 }).then((p) => [...p.messages].reverse())
        void load
          .then((l) => !gone && setMsgs(l.filter((m) => !m.deleted)))
          .catch(() => !gone && setMsgs([]))
          .finally(() => !gone && setBusy(false))
      },
      word ? 150 : 0,
    )
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [msgRow, range, word])
  // 채널에 등록된 양식
  const formRow = level.kind === 'forms' ? level.row : undefined
  useEffect(() => {
    if (!formRow) return setForms(null)
    let gone = false
    void cmd('chat.forms', { ws: formRow.ws.id, channel: formRow.c.id }).then(
      (r) => !gone && setForms(r.forms),
      () => !gone && setForms([]),
    )
    return () => {
      gone = true
    }
  }, [formRow])
  // 작업 탭의 업무 대화: 업무를 먼저 고르고, 그 업무의 대화를 고른다
  useEffect(() => {
    if ((level.kind !== 'projects' && level.kind !== 'threads') || threads) return
    void cmd('agent.threads', {}).then(
      (l) => setThreads(l.filter((x) => !x.running)),
      () => setThreads([]),
    )
    void cmd('ai.config', {}).then(
      (c) => setProjects(c.projects),
      () => setProjects([]),
    )
  }, [level.kind, threads])

  const go = (l: Level) => (setPath((p) => [...p, l]), setQ(''))
  // AI 접근 켜기·숨김 풀기: 켠 뒤 줄을 고를 수 있게 바꾼다
  const chanFix = (r: ChannelRow): NonNullable<Item['fix']> =>
    !r.ws.aiAccess
      ? { label: t('Turn on AI access'), run: () => cmd('ws.setAi', { ws: r.ws.id, on: true }).then((w) => setRows((all) => all && all.map((x) => (x.ws.id === w.id ? { ...x, ws: w } : x)))) }
      : { label: t('Let AI read this channel'), run: () => cmd('chat.setAiHidden', { ws: r.ws.id, channel: r.c.id, hidden: false }).then(() => setRows((all) => all && all.map((x) => (x.ws.id === r.ws.id && x.c.id === r.c.id ? { ...x, c: { ...x.c, aiHidden: false } } : x)))) }
  const up = () => {
    if (path.length <= 1) return false
    setPath((p) => p.slice(0, -1))
    setQ('')
    return true
  }
  const low = word.toLowerCase()
  const has = (...s: (string | undefined)[]) => !low || s.some((x) => x?.toLowerCase().includes(low))
  const items: Item[] = useMemo(() => {
    const chanItem = (r: ChannelRow): Item => ({
      key: r.c.link,
      kind: r.c.kind === 'dm' ? t('DM') : t('Channel'),
      title: chanLabel(r.c),
      sub: `${r.ws.name} · ${rangeLabel(range)}`,
      off: chanOff(r),
      offTip: chanOffTip(r),
      ...(!r.ws.aiAccess || r.c.aiHidden ? { fix: chanFix(r) } : {}),
      enter: { kind: 'channel', row: r },
      pick: () => chanRef(r, range),
    })
    switch (level.kind) {
      case 'root': {
        const out: Item[] = []
        if (what.threads && has(t('Work conversations'))) out.push({ key: 'cat:threads', kind: t('Work'), title: t('Work conversations'), sub: t('Pick a project, then one of its conversations'), enter: { kind: 'projects' } })
        out.push(...(rows ?? []).filter((r) => has(channelTitle(r.c), r.ws.name)).map(chanItem))
        if (word) out.push(...hits.filter((h) => !out.some((x) => x.key === h.link)).map((h) => ({ key: h.link, kind: hitKind(h.provider), title: h.title, sub: h.snippet || h.subtitle, pick: () => refOf(h) })))
        return out
      }
      case 'channel': {
        const r = level.row
        return [
          { key: 'periods', kind: t('Period'), title: rangeLabel(range), sub: t('The AI reads this channel for this period'), enter: { kind: 'periods', row: r } as Level, pick: () => chanRef(r, range) },
          { key: 'messages', kind: t('Message'), title: t('Messages'), sub: t('Pick one message ({range})', { range: rangeLabel(range) }), enter: { kind: 'messages', row: r } as Level },
          { key: 'forms', kind: t('Form'), title: t('Forms'), sub: t('Forms registered in this channel'), enter: { kind: 'forms', row: r } as Level },
        ].filter((x) => has(x.title, x.kind))
      }
      case 'periods':
        return ASK_RANGES.filter((x) => has(rangeLabel(x))).map((x) => ({ key: x, kind: t('Period'), title: rangeLabel(x), on: x === range, pick: () => chanRef(level.row, x) }))
      case 'messages': {
        const r = level.row
        return (msgs ?? []).map((m) => ({
          key: m.id,
          kind: m.authorName,
          title: m.text.replace(/\s+/g, ' ').slice(0, 120) || t('(attachment)'),
          sub: new Date(m.at).toLocaleString(),
          pick: () => ({ kind: 'message', title: `${chanLabel(r.c)} › ${m.authorName}: ${m.text.replace(/\s+/g, ' ').slice(0, 40)}`, link: m.link, ws: r.ws.id, channel: r.c.id }) as AskRef,
        }))
      }
      case 'forms': {
        const r = level.row
        return (forms ?? [])
          .filter((f) => has(f.name))
          .map((f) => ({
            key: f.id,
            kind: t('Form'),
            title: f.name,
            sub: f.fields.map((x) => x.label).join(', ').slice(0, 120),
            off: f.unsupported ? t('Not usable in this version') : undefined,
            pick: () => ({ kind: 'form', title: `${chanLabel(r.c)} › ${t('Form')} › ${f.name}`, link: `${r.c.link}?form=${f.id}`, ws: r.ws.id, channel: r.c.id, form: f.id }) as AskRef,
          }))
      }
      case 'projects':
        return (projects ?? [])
          .map((p) => ({ p, name: projectName(p), n: (threads ?? []).filter((x) => x.project === p.id).length }))
          .filter((x) => has(x.name))
          .map(({ p, name, n }) => ({
            key: `project:${p.id}`,
            kind: t('Project'),
            title: name,
            sub: t('{n} conversations', { n }),
            off: n ? undefined : t('No conversations yet'),
            enter: { kind: 'threads', project: p.id, name } as Level,
          }))
      case 'threads': {
        const lv = level
        return (threads ?? [])
          .filter((x) => x.project === lv.project && has(x.title))
          .slice(0, 200)
          .map((x) => ({
            key: x.id,
            kind: t('Conversation'),
            title: x.title,
            sub: `${t('{n} turns', { n: x.turns })} · ${new Date(x.at).toLocaleDateString()}`,
            pick: () => ({ kind: 'thread', title: `${lv.name} › ${x.title}`, link: `krillspace://thread/${x.project}~${x.id}`, project: x.project, thread: x.id }) as AskRef,
          }))
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level, rows, hits, msgs, forms, threads, projects, range, low, word])

  const crumbs = path.slice(1).map((l) => (l.kind === 'channel' ? chanLabel(l.row.c) : l.kind === 'periods' ? t('Period') : l.kind === 'messages' ? `${t('Messages')} · ${rangeLabel(range)}` : l.kind === 'forms' ? t('Forms') : l.kind === 'projects' ? t('Work conversations') : l.kind === 'threads' ? l.name : ''))
  const withRange = level.kind === 'root' || level.kind === 'channel' || level.kind === 'messages'
  const loading = (level.kind === 'root' && (rows === null || busy)) || (level.kind === 'messages' && (msgs === null || busy)) || (level.kind === 'forms' && forms === null) || ((level.kind === 'threads' || level.kind === 'projects') && (threads === null || projects === null))
  const placeholder =
    level.kind === 'root'
      ? what.channels
        ? t('Find a channel, note, file or event')
        : t('Find a work conversation')
      : level.kind === 'messages'
        ? t('Find a message in this period')
        : t('Type to narrow')
  return (
    <Shell
      testid="tag-picker"
      label={t('Point to a place or resource (#)')}
      sigil="#"
      crumbs={crumbs}
      q={q}
      setQ={setQ}
      placeholder={placeholder}
      items={items}
      loading={loading}
      empty={level.kind === 'root' && rows?.length === 0 && !word ? t('There are no channels yet.') : level.kind === 'forms' ? t('This channel has no forms yet.') : level.kind === 'threads' && !word ? t('No conversations yet') : t('No matches')}
      extra={withRange && what.channels ? <Ranges range={range} setRange={setRange} /> : undefined}
      hints={t('↑↓ move · → go inside · Enter attach · ← back · Tab period · Esc close')}
      onPick={(it) => (it.pick ? onPick(it.pick()) : it.enter && go(it.enter))}
      onEnter={(it) => it.enter && go(it.enter)}
      onUp={up}
      onTab={withRange && what.channels ? (back) => setRange((r) => ASK_RANGES[(ASK_RANGES.indexOf(r) + (back ? ASK_RANGES.length - 1 : 1)) % ASK_RANGES.length]) : undefined}
      onClose={onClose}
    />
  )
}

interface PersonRow {
  ws: WorkspaceInfo
  m?: MemberInfo
  g?: ChatGroup
}

/** @ 고르기 창: 사람과 그룹을 가리킨다(모든 워크스페이스의 멤버와 그룹. 나는 빼고) */
export function PeoplePicker({ onPick, onClose }: { onPick(r: AskRef): void; onClose(literal?: boolean): void }) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<PersonRow[] | null>(null)
  useEffect(() => {
    let gone = false
    void (async () => {
      const wss = await workspaces()
      const lists = await Promise.all(
        wss.map((w) =>
          Promise.all([
            cmd('ws.members', { ws: w.id }).then((l) => l.filter((m) => !m.me).map((m): PersonRow => ({ ws: w, m })), () => [] as PersonRow[]),
            cmd('chat.groups', { ws: w.id }).then((l) => l.map((g): PersonRow => ({ ws: w, g })), () => [] as PersonRow[]),
          ]).then(([a, b]) => [...a, ...b]),
        ),
      )
      // 사람 먼저, 그다음 그룹(각각 이름 차례)
      if (!gone) setRows(lists.flat().sort((a, b) => Number(!!a.g) - Number(!!b.g) || (a.m?.name ?? a.g!.name).localeCompare(b.m?.name ?? b.g!.name)))
    })()
    return () => {
      gone = true
    }
  }, [])
  const low = q.trim().toLowerCase()
  const items: Item[] = (rows ?? [])
    .filter((r) => !low || (r.m?.name ?? r.g!.name).toLowerCase().includes(low) || r.ws.name.toLowerCase().includes(low) || !!r.g?.members.some((x) => x.name.toLowerCase().includes(low)))
    .map((r) => {
      const off = r.ws.aiAccess ? undefined : t('AI access off')
      const fix = off ? { label: t('Turn on AI access'), run: () => cmd('ws.setAi', { ws: r.ws.id, on: true }).then((w) => setRows((all) => all && all.map((x) => (x.ws.id === w.id ? { ...x, ws: w } : x)))) } : undefined
      if (r.g) {
        const g = r.g
        return {
          key: `${r.ws.id}:g:${g.id}`,
          kind: t('Chat group'),
          title: `@${g.name}`,
          sub: `${r.ws.name} · ${t('Group · {count} people', { count: g.members.length })}`,
          off,
          fix,
          pick: () => ({ kind: 'group', title: `@${g.name} · ${r.ws.name}`, link: `krillspace://group/${r.ws.id}~${g.id}`, ws: r.ws.id, people: g.members.map((x) => x.name).slice(0, 50) }) as AskRef,
        }
      }
      const m = r.m!
      return {
        key: `${r.ws.id}:${m.user}`,
        kind: t('Person'),
        title: `@${m.name}`,
        sub: r.ws.name,
        off,
        fix,
        pick: () => ({ kind: 'person', title: `@${m.name} · ${r.ws.name}`, link: `krillspace://person/${r.ws.id}~${m.user}`, ws: r.ws.id, user: m.user }) as AskRef,
      }
    })
  return (
    <Shell
      testid="person-picker"
      label={t('Point to a person or group (@)')}
      sigil="@"
      crumbs={[]}
      q={q}
      setQ={setQ}
      placeholder={t('Find a person or group')}
      items={items}
      loading={rows === null}
      empty={rows?.length === 0 ? t('There is no one else in your workspaces yet.') : t('No matches')}
      hints={t('↑↓ move · Enter attach · Esc close')}
      onPick={(it) => it.pick && onPick(it.pick())}
      onEnter={() => undefined}
      onUp={() => false}
      onClose={onClose}
    />
  )
}

export interface ActionItem {
  key: string
  label: string
  title?: string
  kind?: string
  run(): void
}

/** / 고르기 창: 할 일(제안, 프롬프트 등)을 골라 바로 한다 */
export function ActionPicker({ actions, onClose, onSetup }: { actions: ActionItem[]; onClose(literal?: boolean): void; /** 업무 설정 창을 연다(프롬프트를 더하는 곳) */ onSetup?(): void }) {
  const [q, setQ] = useState('')
  const low = q.trim().toLowerCase()
  const items: Item[] = actions.filter((a) => !low || a.label.toLowerCase().includes(low)).map((a) => ({ key: a.key, kind: a.kind, title: a.label, sub: a.title }))
  return (
    <Shell
      testid="action-picker"
      label={t('Do something (/)')}
      sigil="/"
      crumbs={[]}
      q={q}
      setQ={setQ}
      placeholder={t('Find something to do')}
      items={items}
      loading={false}
      empty={
        actions.length === 0 ? (
          <>
            {t('Nothing to do here yet. Add prompts in the project settings.')}
            {onSetup && <GoLink label={t('Open project settings')} testid="action-go-setup" onClick={() => (onClose(), onSetup())} />}
          </>
        ) : (
          t('No matches')
        )
      }
      hints={t('↑↓ move · Enter run · Esc close')}
      onPick={(it) => {
        const a = actions.find((x) => x.key === it.key)
        onClose()
        a?.run()
      }}
      onEnter={() => undefined}
      onUp={() => false}
      onClose={onClose}
    />
  )
}

/** 기호 규칙 도움말(고르기 창의 ? 단추와 입력 칸의 ? 단추가 같은 것을 보인다) */
export function TagRules() {
  return (
    <div className="tag-rules" data-testid="tag-rules">
      <div className="tag-rule">
        <span className="tag-sigil">#</span>
        <span>
          <b>{t('Places and resources')}</b> — {t('channels, notes, shared notes, files, events, plugin data and work conversations. Press → to go inside and narrow down, e.g. #deploy › Forms › Release approval, or #deploy › Messages › that message.')}
        </span>
      </div>
      <div className="tag-rule">
        <span className="tag-sigil">@</span>
        <span>
          <b>{t('People to point to')}</b> — {t('mention someone (in chat they get a notification; for the AI it means "about this person").')}
        </span>
      </div>
      <div className="tag-rule">
        <span className="tag-sigil">/</span>
        <span>
          <b>{t('Actions')}</b> — {t('do something: the insert menu in notes, prompts in AI boxes, filling a form in chat.')}
        </span>
      </div>
      <div className="tag-rule">
        <span className="tag-sigil">:</span>
        <span>
          <b>{t('Emoji')}</b> — {t('in chat.')}
        </span>
      </div>
      <div className="faint">{t('Keys: ↑↓ move · → go inside · Enter attach · ← or Backspace back · Esc close (the symbol is typed as is).')}</div>
    </div>
  )
}

/** 입력 칸 옆의 ? 단추: 누르면 기호 규칙이 뜬다 */
export function TagRulesButton() {
  const [open, setOpen] = useState(false)
  return (
    <span className="tag-rules-wrap">
      <IconButton icon="help" label={t('How #, @ and / work')} data-testid="tag-rules-open" aria-pressed={open} onClick={() => setOpen((v) => !v)} onBlur={() => setTimeout(() => setOpen(false), 150)} />
      {open && (
        <div className="tag-rules-pop">
          <TagRules />
        </div>
      )}
    </span>
  )
}

/** 낱말 처음에서 친 #·@·/ 인가(입력 칸 끝에서, 앞이 비었거나 빈칸) */
export function sigilAt(el: HTMLTextAreaElement | HTMLInputElement, key: string): '#' | '@' | '/' | null {
  if (key !== '#' && key !== '@' && key !== '/') return null
  const at = el.selectionStart ?? 0
  if (at !== el.value.length || at !== (el.selectionEnd ?? 0)) return null
  const before = el.value.slice(0, at)
  return !before || /\s$/.test(before) ? key : null
}

