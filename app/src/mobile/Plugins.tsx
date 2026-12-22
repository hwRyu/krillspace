// 폰의 플러그인 탭: 폰에서 쓸 수 있는 플러그인을 고른다(아래 탭은 그대로 두고 여기 한 칸에 모은다).
// 지금은 데이터베이스: PC의 DB 탭에서 저장한 쿼리를 찾아 실행하거나, 데이터 소스를 골라 SQL을 직접 써서 실행하고 결과를 표로 본다.
// 폰에서는 조회만 된다(데이터를 바꾸는 문장·프로시저는 막힌다). 쿼리를 저장하고 고쳐 두는 것은 PC에서
import { useCallback, useEffect, useMemo, useState } from 'react'
import { t } from '../shared/i18n'
import { MOBILE_DB_SQL, type MobileDbQuery, type MobileDbResult, type MobileDbSource, type MobilePlugin } from '../shared/mobileWire'
import { Head, Icon, useApp } from './ui'

const OPEN_KEY = 'krillspace-mobile-plugin'
/** 새 쿼리에서 마지막으로 고른 데이터 소스와 쓰던 글 */
const SOURCE_KEY = 'krillspace-mobile-db-source'
const DRAFT_KEY = 'krillspace-mobile-db-draft'

export function PluginsTab() {
  const { client, state, fail } = useApp()
  const [list, setList] = useState<MobilePlugin[] | null>(null)
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) ?? '')
  useEffect(() => {
    if (state === 'ready') void client.call<MobilePlugin[]>({ m: 'plugins' }).then(setList, fail)
  }, [client, state, fail])
  useEffect(() => localStorage.setItem(OPEN_KEY, open), [open])
  if (open === 'db' && list?.some((p) => p.id === 'db')) return <DbPlugin onBack={() => setOpen('')} />
  return (
    <>
      <Head title={t('Plugins')} />
      <main className="m-list" data-testid="m-plugins">
        {list?.length === 0 && <p className="m-faint m-pad">{t('No plugins you can use on the phone are turned on.')}</p>}
        <ul>
          {list?.map((p) => (
            <li key={p.id}>
              <button onClick={() => setOpen(p.id)} data-testid={`m-plugin-${p.id}`}>
                <Icon name="database" />
                <span className="m-row-title">
                  {t('Databases')}
                  <small className="m-faint m-row-sub">{t('Run saved queries or your own SQL')}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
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
