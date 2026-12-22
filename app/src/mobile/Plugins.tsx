// 폰의 플러그인 탭: 폰에서 쓸 수 있는 플러그인을 고른다(아래 탭은 그대로 두고 여기 한 칸에 모은다).
// - 데이터베이스(기본 제공, 앱이 그린다): PC의 DB 탭에서 저장한 쿼리를 찾아 실행하거나, 데이터 소스를 골라 SQL을 직접 써서 실행하고 결과를 표로 본다.
//   폰에서는 조회만 된다(데이터를 바꾸는 문장·프로시저는 막힌다). 쿼리를 저장하고 고쳐 두는 것은 PC에서
// - 설명서에 폰 화면(mobile, spec 14)을 밝힌 플러그인: PC가 주는 그 화면(plugin/<ID>/<entry>)을 출처 없는 격리 프레임에 띄운다.
//   PC의 플러그인 화면(renderer/PluginPanel)과 같은 postMessage로 말하고, 명령은 폰 통로로 PC에 넘긴다(권한은 PC가 다시 본다)
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { t } from '../shared/i18n'
import { PLUGIN_DRAFT_MAX, PLUGIN_MESSAGE, PLUGIN_OPEN_LINK } from '../shared/plugins'
import { MOBILE_DB_SQL, type MobileDbQuery, type MobileDbResult, type MobileDbSource, type MobilePlugin } from '../shared/mobileWire'
import { hasIcon, Head, Icon, useApp } from './ui'

const OPEN_KEY = 'krillspace-mobile-plugin'
/** 새 쿼리에서 마지막으로 고른 데이터 소스와 쓰던 글 */
const SOURCE_KEY = 'krillspace-mobile-db-source'
const DRAFT_KEY = 'krillspace-mobile-db-draft'

/** draft: 플러그인 화면이 작업 탭의 입력 칸을 채워 달라고 함(보내기는 사람이) */
/** shown: 이 탭이 보일 때마다 목록을 다시 받는다(PC에서 켜고 끈 플러그인) */
export function PluginsTab({ shown, onDraft }: { shown: boolean; onDraft(text: string): void }) {
  const { client, state, fail } = useApp()
  const [list, setList] = useState<MobilePlugin[] | null>(null)
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) ?? '')
  useEffect(() => {
    if (state === 'ready' && shown) void client.call<MobilePlugin[]>({ m: 'plugins' }).then(setList, fail)
  }, [client, state, fail, shown])
  useEffect(() => localStorage.setItem(OPEN_KEY, open), [open])
  const opened = list?.find((p) => p.id === open)
  if (opened?.builtin && opened.id === 'db') return <DbPlugin onBack={() => setOpen('')} />
  if (opened && !opened.builtin) return <PluginView key={opened.id} p={opened} onBack={() => setOpen('')} onDraft={onDraft} />
  return (
    <>
      <Head title={t('Plugins')} />
      <main className="m-list" data-testid="m-plugins">
        {list?.length === 0 && <p className="m-faint m-pad">{t('No plugins you can use on the phone are turned on.')}</p>}
        <ul>
          {list?.map((p) => (
            <li key={p.id}>
              <button onClick={() => setOpen(p.id)} data-testid={`m-plugin-${p.id}`}>
                {p.builtin ? (
                  <>
                    <Icon name="database" />
                    <span className="m-row-title">
                      {t('Databases')}
                      <small className="m-faint m-row-sub">{t('Run saved queries or your own SQL')}</small>
                    </span>
                  </>
                ) : (
                  <>
                    <Icon name={p.icon && hasIcon(p.icon) ? p.icon : 'plugins'} />
                    <span className="m-row-title">
                      {p.title}
                      {p.title !== p.name && <small className="m-faint m-row-sub">{p.name}</small>}
                    </span>
                  </>
                )}
              </button>
            </li>
          ))}
        </ul>
      </main>
    </>
  )
}

/** 플러그인이 ready를 보내기까지 기다리는 시간과 한 번에 기다리는 요청 수, 링크·입력 칸 채우기 사이의 틈(PC와 같다) */
const READY_MS = 15_000
const MAX_PENDING = 64
const GAP_MS = 500

type PluginMsg = { krillspacePlugin?: number; type?: string; id?: unknown; command?: unknown; args?: unknown; events?: unknown; link?: unknown; text?: unknown }

/** 설명서에 폰 화면을 밝힌 플러그인의 화면. 출처 없는 격리 프레임이라 폰 앱의 저장 공간·연결 키에 닿지 못한다 */
function PluginView({ p, onBack, onDraft }: { p: MobilePlugin; onBack(): void; onDraft(text: string): void }) {
  const { client, state, go } = useApp()
  const frame = useRef<HTMLIFrameElement>(null)
  const [view, setView] = useState<'loading' | 'ready' | 'moved' | 'slow'>('loading')
  const [gen, setGen] = useState(0)
  /** 받겠다고 한 이벤트: 다시 이어지면(PC가 새 연결로 본다) 다시 알린다 */
  const wanted = useRef<string[]>([])
  const back = useRef(onBack)
  back.current = onBack
  const draft = useRef(onDraft)
  draft.current = onDraft
  // 다시 이어지면 목록을 새로 받아 p가 바뀐다. 프레임은 그대로 두고 권한·워크스페이스만 새 값을 본다
  const info = useRef(p)
  info.current = p
  const id = p.id
  useEffect(() => {
    let stopped = false
    let pending = 0
    let opened = 0
    let drafted = 0
    let loads = 0
    setView('loading')
    const post = (m: Record<string, unknown>) => {
      // 출처가 없는 프레임이라 '*' 말고는 보낼 수 없다. 받는 쪽은 frame.contentWindow로 정해져 있다
      if (!stopped) frame.current?.contentWindow?.postMessage({ krillspacePlugin: PLUGIN_MESSAGE, ...m }, '*')
    }
    const onMessage = (e: MessageEvent) => {
      if (stopped || e.source !== frame.current?.contentWindow) return
      const m = e.data as PluginMsg | null
      if (m?.krillspacePlugin !== PLUGIN_MESSAGE) return
      if (m.type === 'ready') {
        setView('ready')
        post({ type: 'init', plugin: id, permissions: info.current.permissions ?? [], workspaces: info.current.workspaces ?? [], place: 'mobile', context: {} })
      } else if (m.type === 'subscribe' && Array.isArray(m.events)) {
        wanted.current = m.events.filter((x): x is string => typeof x === 'string').slice(0, 32)
        void client.call({ m: 'pluginSubscribe', plugin: id, events: wanted.current }).catch(() => undefined)
      } else if (m.type === 'open' && typeof m.link === 'string') {
        // 앱 안의 자리(노트·채널·메시지)를 폰 화면에서 연다. 채팅의 것은 열어 준 워크스페이스의 것만
        const hit = PLUGIN_OPEN_LINK.exec(m.link)
        const now = Date.now()
        if (!hit || (hit[1] && !(info.current.workspaces ?? []).includes(hit[1])) || now - opened < GAP_MS) return
        opened = now
        go(m.link)
      } else if (m.type === 'close') {
        back.current()
      } else if (m.type === 'draft' && typeof m.text === 'string') {
        // 작업 탭의 입력 칸에 채우기만 한다(보내기는 사람이)
        const body = m.text.trim().slice(0, PLUGIN_DRAFT_MAX)
        const now = Date.now()
        if (!body || now - drafted < GAP_MS) return
        drafted = now
        draft.current(body)
      } else if (m.type === 'call' && (typeof m.id === 'number' || typeof m.id === 'string') && typeof m.command === 'string') {
        const rid = m.id
        if (pending >= MAX_PENDING) return post({ type: 'result', id: rid, ok: false, error: { code: 'busy', message: t('Too many requests.') } })
        pending++
        client
          .call({ m: 'pluginCall', plugin: id, command: m.command.slice(0, 80), args: m.args ?? {} })
          .then(
            (value) => post({ type: 'result', id: rid, ok: true, value }),
            (err: unknown) => {
              const e = err as { code?: unknown; message?: unknown }
              post({ type: 'result', id: rid, ok: false, error: { code: typeof e.code === 'string' ? e.code : 'CORE-0003', message: typeof e.message === 'string' && e.message !== 'offline' ? e.message : t('Could not process the request.') } })
            },
          )
          .finally(() => pending--)
      }
    }
    const off = client.onEvent((e) => {
      const d = e.data as { plugin?: string; event?: unknown } | null
      if (e.ev === 'plugin.event' && d?.plugin === id) post({ type: 'event', event: d.event })
    })
    const el = frame.current
    // 처음 읽은 뒤에 다시 읽혔다: 프레임 안의 문서가 다른 곳으로 갔다. 더 말을 주고받지 않는다
    const onLoad = () => {
      if (++loads > 1) (stopped = true, setView('moved'))
    }
    el?.addEventListener('load', onLoad)
    window.addEventListener('message', onMessage)
    const timer = setTimeout(() => setView((s) => (s === 'loading' ? 'slow' : s)), READY_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
      off()
      el?.removeEventListener('load', onLoad)
      window.removeEventListener('message', onMessage)
      // 떠나면 이벤트를 그만 받는다
      if (wanted.current.length) void client.call({ m: 'pluginSubscribe', plugin: id, events: [] }).catch(() => undefined)
      wanted.current = []
    }
  }, [client, go, id, gen])
  // 다시 이어지면 받던 이벤트를 다시 알린다
  useEffect(() => {
    if (state === 'ready' && wanted.current.length) void client.call({ m: 'pluginSubscribe', plugin: id, events: wanted.current }).catch(() => undefined)
  }, [client, state, id])
  const src = `plugin/${p.id}/${(p.entry ?? '').split('/').map(encodeURIComponent).join('/')}`
  return (
    <>
      <Head
        back={onBack}
        title={p.title ?? p.name}
        end={
          <button className="m-icon-btn" aria-label={t('Reload')} title={t('Reload')} data-testid="m-plugin-reload" onClick={() => setGen((g) => g + 1)}>
            <Icon name="repeat" />
          </button>
        }
      />
      <main className="m-plugin-page" data-testid="m-plugin-page" data-plugin={p.id} data-state={view}>
        {view === 'slow' && <p className="m-faint m-pad">{t("The plugin isn't responding. Check it on the PC under Settings > Plugins.")}</p>}
        {view === 'moved' && <p className="m-faint m-pad">{t('The plugin page moved to another address, so it was stopped. Reload to start it again.')}</p>}
        <iframe key={gen} ref={frame} className="m-plugin-frame" title={p.title ?? p.name} sandbox="allow-scripts" src={src} data-testid="m-plugin-frame" hidden={view === 'moved'} />
      </main>
    </>
  )
}

/** 데이터베이스: 저장한 쿼리 목록(데이터 소스별로 묶고 이름·설명으로 거른다)과 새 쿼리 */
function DbPlugin({ onBack }: { onBack(): void }) {
  const { client, state, fail } = useApp()
  const [list, setList] = useState<MobileDbQuery[] | null>(null)
  const [sources, setSources] = useState<MobileDbSource[] | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<MobileDbQuery | 'new' | null>(null)
  const load = useCallback(() => {
    void client.call<MobileDbQuery[]>({ m: 'dbQueries' }).then(setList, fail)
    void client.call<MobileDbSource[]>({ m: 'dbSources' }).then(setSources, fail)
  }, [client, fail])
  useEffect(() => {
    if (state === 'ready') load()
  }, [state, load])
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const shown = (list ?? []).filter((x) => !q || x.name.toLowerCase().includes(q) || x.description.toLowerCase().includes(q) || x.sourceName.toLowerCase().includes(q))
    const by = new Map<string, MobileDbQuery[]>()
    for (const x of shown) by.set(x.source, [...(by.get(x.source) ?? []), x])
    return [...by.values()].sort((a, b) => a[0].sourceName.localeCompare(b[0].sourceName))
  }, [list, query])
  if (open) return <QueryView q={open === 'new' ? null : open} sources={sources ?? []} onBack={() => (setOpen(null), load())} />
  return (
    <>
      <Head
        back={onBack}
        title={t('Databases')}
        end={
          !!sources?.length && (
            <button className="m-icon-btn" aria-label={t('New query')} title={t('New query')} data-testid="m-db-new" onClick={() => setOpen('new')}>
              <Icon name="plus" />
            </button>
          )
        }
      />
      <main className="m-list" data-testid="m-db">
        {sources?.length === 0 && <p className="m-faint m-pad">{t('No data sources yet. Add one in the Databases tab on the PC.')}</p>}
        {!!list?.length && (
          <div className="m-search">
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Find a saved query')} aria-label={t('Find a saved query')} data-testid="m-db-find" />
          </div>
        )}
        {list?.length === 0 && !!sources?.length && <p className="m-faint m-pad">{t('No saved queries yet. In the Databases tab on the PC, press Cmd/Ctrl+S in a query tab to save one. Saved queries show up here.')}</p>}
        {list && list.length > 0 && !groups.length && <p className="m-faint m-pad">{t('Nothing matches.')}</p>}
        {groups.map((g) => (
          <section key={g[0].source} data-testid="m-db-source">
            <h3 className="m-db-source">{g[0].sourceName}</h3>
            <ul>
              {g.map((x) => (
                <li key={x.id}>
                  <button onClick={() => setOpen(x)} data-testid="m-db-query">
                    <Icon name="bookmark" />
                    <span className="m-row-title">
                      {x.name}
                      {x.description && <small className="m-faint m-row-sub">{x.description}</small>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </main>
    </>
  )
}

/** 저장한 쿼리 하나(설명과 SQL을 보고, 고쳐서도 실행한다) 또는 새 쿼리(데이터 소스를 골라 SQL을 쓴다). 실행은 조회만 */
function QueryView({ q, sources, onBack }: { q: MobileDbQuery | null; sources: MobileDbSource[]; onBack(): void }) {
  const { client, fail } = useApp()
  const [source, setSource] = useState(() => {
    if (q) return q.source
    const last = localStorage.getItem(SOURCE_KEY)
    return last && sources.some((s) => s.id === last) ? last : (sources[0]?.id ?? '')
  })
  const [sql, setSql] = useState(() => q?.sql ?? localStorage.getItem(DRAFT_KEY) ?? '')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<MobileDbResult | null>(null)
  // 새 쿼리는 고른 데이터 소스와 쓰던 글을 기억한다(다시 들어오면 이어 쓴다)
  useEffect(() => {
    if (q) return
    localStorage.setItem(SOURCE_KEY, source)
    localStorage.setItem(DRAFT_KEY, sql)
  }, [q, source, sql])
  const edited = !!q && sql !== q.sql
  const src = sources.find((s) => s.id === source)
  const run = () => {
    if (!sql.trim() || !source) return
    setBusy(true)
    // 저장한 그대로면 저장한 쿼리로, 고쳤거나 새로 쓴 글은 그 글로 실행한다
    void client
      .call<MobileDbResult>(q && !edited ? { m: 'dbRun', source: q.source, id: q.id } : { m: 'dbQuery', source, sql })
      .then(setResult, fail)
      .finally(() => setBusy(false))
  }
  return (
    <>
      <Head back={onBack} title={q ? q.name : t('New query')} />
      <main className="m-body" data-testid="m-db-view">
        {q ? (
          <div className="m-faint">{q.sourceName}</div>
        ) : (
          <label className="m-field m-db-pick">
            <span>{t('Data source')}</span>
            <select value={source} onChange={(e) => setSource(e.target.value)} data-testid="m-db-pick">
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {q?.description && <p className="m-db-desc">{q.description}</p>}
        <textarea
          className="m-db-sql"
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          maxLength={MOBILE_DB_SQL}
          placeholder={src?.kind === 'influx2' ? 'from(bucket: "…") |> range(start: -1h)' : 'SELECT …'}
          aria-label="SQL"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          data-testid="m-db-sql"
        />
        <div className="m-db-acts">
          <button className="m-btn m-db-run" disabled={busy || !sql.trim() || !source} onClick={run} data-testid="m-db-run">
            <Icon name="play" size={18} /> {busy ? t('Running…') : result ? t('Run again') : t('Run')}
          </button>
          {q && edited && (
            <button className="m-btn ghost" onClick={() => setSql(q.sql)} data-testid="m-db-revert">
              {t('Back to the saved SQL')}
            </button>
          )}
        </div>
        <p className="m-faint">{edited ? t('Runs the edited SQL. The saved query stays as it was; change it on the PC.') : t('Only queries run from the phone. Statements that change data are blocked.')}</p>
        {result && <Result r={result} />}
      </main>
    </>
  )
}

function Result({ r }: { r: MobileDbResult }) {
  const where = (n: number) => (r.count > 1 ? t('Statement {n}: ', { n }) : '')
  return (
    <div data-testid="m-db-result">
      {r.sets.map((s, i) => (
        <section key={i} className="m-db-set">
          <div className="m-faint">
            {s.columns.length
              ? s.truncated
                ? t('First {n} of {total} rows', { n: s.rows.length, total: s.total })
                : t('{n} rows', { n: s.rows.length })
              : t('{n} rows changed', { n: s.affected ?? 0 })}
            {i === r.sets.length - 1 && !r.error ? ` · ${r.ms} ms` : ''}
          </div>
          {s.columns.length > 0 && (
            <div className="m-table">
              <table>
                <thead>
                  <tr>
                    {s.columns.map((c, k) => (
                      <th key={k}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {s.rows.map((row, k) => (
                    <tr key={k}>
                      {row.map((v, j) => (
                        <td key={j} className={v === null ? 'm-null' : undefined}>
                          {v === null ? 'NULL' : String(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
      {r.error && (
        <p className="m-err" data-testid="m-db-error">
          {where(r.error.statement)}
          {r.error.kind === 'blocked' ? t('Blocked: the phone runs only queries, and this statement changes data.') : r.error.kind === 'timeout' ? t('Stopped: the time limit passed.') : r.error.message}
        </p>
      )}
      {!r.sets.length && !r.error && <p className="m-faint">{t('Done. No rows came back. ({ms} ms)', { ms: r.ms })}</p>}
    </div>
  )
}
