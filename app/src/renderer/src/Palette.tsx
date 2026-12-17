// 명령 팔레트: 통합 검색 결과와 인자 없이 실행할 수 있는 명령을 한 창에 보여 준다.

import { askAgent, questionPrompt } from './agentAsk'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { CommandInfo, SearchHit } from '../../shared/api'
import { cmd } from './api'
import { t } from '../../shared/i18n'

/** 명령 제목을 지금 언어로. 플러그인 명령은 메인이 "[플러그인 이름] 영어 제목"으로 주므로 괄호 뒤만 바꾼다 */
export function commandTitle(title: string): string {
  const m = /^\[(.+?)\] (.*)$/s.exec(title)
  return m ? `[${m[1]}] ${t(m[2])}` : t(title)
}

export interface PaletteAction {
  id: string
  title: string
  hint?: string
  run(): void
}

interface Row {
  key: string
  title: string
  detail?: string
  kind: string
  run(): void
}

export function Palette(props: {
  actions: PaletteAction[]
  /** 지금 보는 채널(AI가 읽어도 되는 것). 에이전트에게 묻는 줄이 이 채널을 기준으로 돈다 */
  where?: { ws: string; channel: string }
  commands: CommandInfo[]
  onRunCommand(id: string): void
  onOpenLink(link: string): void
  onClose(): void
}) {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => input.current?.focus(), [])

  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setHits([])
      return
    }
    let stale = false
    const timer = setTimeout(() => {
      cmd('search.all', { query: q, limit: 12 })
        .then((r) => !stale && setHits(r))
        .catch(() => !stale && setHits([])) // 검색 실패는 메인이 코드를 붙여 기록한다. 팔레트는 명령만 보여 준다.
    }, 120)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [query])

  const rows = useMemo<Row[]>(() => {
    const q = query.trim().toLowerCase()
    const match = (s: string) => !q || s.toLowerCase().includes(q)
    // 질문 검색: 찾는 말이 질문처럼 보이면 에이전트에게 묻는 줄을 맨 위에, 아니면 맨 아래에 둔다
    const raw = query.trim()
    const ask: Row[] = raw.length >= 4 ? [{ key: 'ask', title: t('Ask the agent: {question}', { question: raw }), detail: t('Searches notes, chat and files, then answers with links'), kind: t('Agent'), run: () => askAgent({ kind: 'question', title: `❓ ${raw}`.slice(0, 40), prompt: questionPrompt(raw), ...props.where }) }] : []
    const question = /[?？]$|^(who|what|when|where|why|how|which)\b|(무엇|뭐|언제|어디|누가|누구|왜|어떻게|어떤|몇|나요|까요|니까)\s*$/i.test(raw) // i18n-ok
    // 순서: 동작 → 명령 → (질문이면 에이전트에게 묻기) → 노트·파일 검색 결과 → (질문이 아니면 묻기).
    // 검색 결과는 늦게 도착하므로 뒤에 두어야 동작·명령 줄이 밀려 내려가지 않는다
    const acts: Row[] = props.actions.filter((a) => match(a.title)).map((a) => ({ key: 'act:' + a.id, title: a.title, detail: a.hint, kind: t('Action'), run: a.run }))
    const cmds: Row[] = props.commands
      .filter((c) => c.palette && match(commandTitle(c.title)))
      .map((c) => ({ key: 'cmd:' + c.id, title: commandTitle(c.title), detail: c.id, kind: t('Command'), run: () => props.onRunCommand(c.id) }))
    return [
      ...acts,
      ...cmds,
      ...(question ? ask : []),
      ...hits.map((h) => ({
        key: 'hit:' + h.link,
        title: h.title,
        detail: h.snippet ?? h.subtitle,
        kind: h.provider === 'note' ? t('Note') : h.provider === 'file' ? t('File') : h.provider === 'filetext' ? t('In file') : h.provider === 'cloud' ? t('Cloud file') : h.provider === 'plugin' ? t('Plugin') : h.provider,
        run: () => props.onOpenLink(h.link),
      })),
      ...(question ? [] : ask),
    ]
  }, [hits, query, props])

  useEffect(() => setActive(0), [rows.length, query])
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const choose = (r: Row | undefined) => {
    if (!r) return
    props.onClose()
    r.run()
  }

  return (
    <div className="overlay" onMouseDown={props.onClose}>
      <div className="palette" role="dialog" aria-label={t('Command palette')} onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={input}
          value={query}
          placeholder={t('Search notes and files or run a command')}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return // 한글 조합 중의 Enter는 무시
            if (e.key === 'Escape') props.onClose()
            else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setActive((a) => Math.min(a + 1, rows.length - 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((a) => Math.max(a - 1, 0))
            } else if (e.key === 'Enter') choose(rows[active])
          }}
        />
        <ul ref={list}>
          {rows.map((r, i) => (
            <li key={r.key} className={i === active ? 'active' : ''} onMouseEnter={() => setActive(i)} onClick={() => choose(r)}>
              <span className="kind">{r.kind}</span>
              <span className="title">{r.title}</span>
              {r.detail && <span className="detail">{r.detail}</span>}
            </li>
          ))}
          {rows.length === 0 && <li className="empty">{t('No results')}</li>}
        </ul>
      </div>
    </div>
  )
}
