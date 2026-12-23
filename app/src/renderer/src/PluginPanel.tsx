// 화면 플러그인을 띄우는 곳. 플러그인의 문서는 출처가 없는 격리 프레임(sandbox="allow-scripts")에서 돈다.
// 플러그인은 앱 화면에 postMessage로만 말한다. 앱 화면은 보낸 프레임으로 플러그인을 가리고, 요청은 plugin.call로 메인에 넘긴다.
// 권한은 메인이 다시 본다. 여기서는 이벤트만 권한과 열어 준 워크스페이스로 거른다.
// 프레임 안의 문서가 다른 주소로 가면(다른 플러그인의 문서일 수 있다) 더 이상 말을 주고받지 않고 멈춘다.
import { useEffect, useRef, useState } from 'react'
import type { AppEvent } from '../../shared/api'
import { EVENT_PERMISSIONS, PLUGIN_DRAFT_MAX, PLUGIN_MESSAGE, PLUGIN_OPEN_LINK, type PluginContext, type PluginInfo, type PluginOAuthClient, type PluginKeyInfo, type PluginPlace } from '../../shared/plugins'
import { bridge, cmd, CommandError } from './api'
import { t } from '../../shared/i18n'
import { Help, IconButton } from './Icon'

/** 한 번에 기다리는 요청의 수. 넘으면 오류로 답한다 */
const MAX_PENDING = 64
const READY_MS = 15_000
/** ready 뒤에 첫 답이 없어도 기다림 표시를 걷는 때 */
const STARTING_MS = 1500
/** 플러그인이 앱 링크를 열어 달라는 요청 사이의 틈. 더 잦은 것은 버린다(화면이 제멋대로 넘어가지 않게) */
const OPEN_GAP_MS = 500

type Msg = { krillspacePlugin?: number; type?: string; id?: unknown; command?: unknown; args?: unknown; events?: unknown; link?: unknown; text?: unknown; source?: unknown; name?: unknown }

/** 플러그인이 던진 오류(PLUGIN-0009)면 플러그인이 쓴 이유를 그 플러그인 화면에 그대로 돌려준다(자기 글이라 앱 화면에는 쓰지 않는다) */
const ownText = (err: CommandError): string | undefined => {
  const said = err.error.context['peerText']
  return err.error.code === 'PLUGIN-0009' && typeof said === 'string' && said.trim() ? said : undefined
}

/**
 * place: 이 화면이 놓인 자리(플러그인 탭의 설정 화면, 왼쪽 줄의 앱 탭, 채널 탭, 작업 탭의 업무 탭과 옆 칸). context: 채널 탭일 때 그 워크스페이스와 채널, 업무 탭과 옆 칸일 때 그 업무.
 * 둘 다 init 메시지로 플러그인에 알려 준다. 알려 주는 것일 뿐 권한이 아니다(권한과 워크스페이스는 메인이 따로 본다).
 * 옆 칸은 업무를 바꿔도 화면을 다시 읽지 않고 context 메시지로 새 업무를 알린다.
 * bare: 머리 줄(제목·다시 읽기)을 그리지 않는다(놓인 자리가 제목을 그릴 때). onDraft: 작업 탭의 맡기는 칸에 글을 채워 달라는 요청(업무 탭과 옆 칸에서만 받는다)
 * onDbSource, dbSend: 기본 제공 DB 플러그인(db)과 그 옆의 AI 칸이 주고받는 것(고른 데이터 소스, AI가 쓴 SQL 넣기). 다른 플러그인에는 열지 않는다
 */
/** 입력 칸을 채울(draft) 수 있는 자리 */
const DRAFT_PLACES: readonly PluginPlace[] = ['projectTab', 'workPanel', 'threadWidget', 'composer']

export function PluginPanel({
  plugin,
  place = 'settings',
  context,
  hidden,
  bare,
  onOpenLink,
  onDraft,
  onClose,
  onDbSource,
  dbSend,
  dbTab,
}: {
  plugin: PluginInfo
  place?: PluginPlace
  context?: PluginContext
  hidden?: boolean
  bare?: boolean
  onOpenLink?(link: string): void
  onDraft?(text: string): void
  /** 창으로 띄운 화면(입력 칸 확장, 업무별 설정)을 플러그인이 닫는다({ type: 'close' }) */
  onClose?(): void
  onDbSource?(source: { id: string; name: string }): void
  dbSend?: { current: ((sql: string) => void) | null }
  /** 앱 메뉴의 탭 단축키(다음·이전·닫기)를 DB 화면에 넘긴다 */
  dbTab?: { current: ((action: 'next' | 'prev' | 'close') => void) | null }
}) {
  const at = plugin.places[place]
  const open = useRef(onOpenLink)
  open.current = onOpenLink
  const draft = useRef(onDraft)
  draft.current = onDraft
  const close = useRef(onClose)
  close.current = onClose
  const dbSource = useRef(onDbSource)
  dbSource.current = onDbSource
  const isDb = plugin.id === 'db' && plugin.signature === 'builtin'
  const ctx = useRef(context)
  ctx.current = context
  /** init을 보낸 뒤에만 context를 다시 알린다 */
  const tell = useRef<((m: Record<string, unknown>) => void) | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  // loading: 프레임을 읽는 중, starting: ready는 왔고 첫 답을 기다리는 중(플러그인이 상태를 읽어 그리는 동안), ready: 다 그림
  const [state, setState] = useState<'loading' | 'starting' | 'ready' | 'moved' | 'slow'>('loading')
  const [gen, setGen] = useState(0)
  const live = useRef(plugin)
  live.current = plugin
  const loads = useRef(0)
  // 오래 ready가 오지 않을 때: 앱이 이 플러그인을 멈춘 까닭(파일이 바뀜, 서명 불일치 등)이 있으면 그것을 보인다
  const [why, setWhy] = useState('')
  useEffect(() => {
    if (state !== 'slow') return setWhy('')
    let live = true
    cmd('plugin.list', {}).then(
      (l) => live && setWhy(l.find((x) => x.id === plugin.id)?.problem?.user ?? ''),
      () => undefined, // 목록을 못 읽으면 기본 안내만
    )
    return () => {
      live = false
    }
  }, [state, plugin.id])
  const reload = () => {
    setState('loading')
    setGen((g) => g + 1)
  }

  useEffect(() => {
    loads.current = 0
    setState('loading')
    let stopped = false
    let pending = 0
    let opened = 0
    let drafted = 0
    tell.current = null
    const subscribed = new Set<string>()
    const post = (m: Record<string, unknown>) => {
      if (stopped) return
      // 출처가 없는 프레임이라 '*' 말고는 보낼 수 없다. 받는 쪽은 frame.contentWindow로 정해져 있다
      frame.current?.contentWindow?.postMessage({ krillspacePlugin: PLUGIN_MESSAGE, ...m }, '*')
    }
    const onMessage = (e: MessageEvent) => {
      if (stopped || e.source !== frame.current?.contentWindow) return
      const m = e.data as Msg | null
      if (m?.krillspacePlugin !== PLUGIN_MESSAGE) return
      if (m.type === 'ready') {
        setState('starting')
        // 플러그인이 첫 요청의 답을 받아 그릴 때까지 기다림 표시를 둔다(요청이 없거나 늦으면 잠시 뒤에 걷는다)
        setTimeout(() => !stopped && setState((s) => (s === 'starting' ? 'ready' : s)), STARTING_MS)
        post({ type: 'init', plugin: live.current.id, permissions: live.current.permissions, workspaces: live.current.workspaces, place, context: ctx.current ?? {} })
        tell.current = post
        if (isDb && dbSend) dbSend.current = (sql: string) => post({ type: 'dbInsert', sql: sql.slice(0, 200_000) })
        if (isDb && dbTab) dbTab.current = (action) => post({ type: 'dbTab', action })
      } else if (m.type === 'dbSource' && isDb && typeof m.source === 'string' && /^[0-9a-f]{12}$/.test(m.source)) {
        dbSource.current?.({ id: m.source, name: typeof m.name === 'string' ? m.name.slice(0, 60) : '' })
      } else if (m.type === 'subscribe' && Array.isArray(m.events)) {
        for (const name of m.events.slice(0, 32)) {
          const need = typeof name === 'string' ? EVENT_PERMISSIONS[name] : undefined
          if (need && live.current.permissions.includes(need)) subscribed.add(name as string)
        }
      } else if (m.type === 'open' && typeof m.link === 'string') {
        // 앱 안의 자리(노트·채널·메시지)를 열어 달라는 요청. 앱 링크만, 채팅의 것은 열어 준 워크스페이스의 것만
        const hit = PLUGIN_OPEN_LINK.exec(m.link)
        const now = Date.now()
        if (!hit || (hit[1] && !live.current.workspaces.includes(hit[1])) || now - opened < OPEN_GAP_MS) return
        opened = now
        open.current?.(m.link)
      } else if (m.type === 'close' && (place === 'composer' || place === 'projectSettings')) {
        close.current?.()
      } else if (m.type === 'draft' && typeof m.text === 'string' && DRAFT_PLACES.includes(place)) {
        // 입력 칸에 글을 채워 달라는 요청. 채우기만 하고 보내지 않는다(보내기는 사람이 누른다)
        const body = m.text.trim().slice(0, PLUGIN_DRAFT_MAX)
        const now = Date.now()
        if (!body || now - drafted < OPEN_GAP_MS) return
        drafted = now
        draft.current?.(body)
      } else if (m.type === 'call' && (typeof m.id === 'number' || typeof m.id === 'string') && typeof m.command === 'string') {
        const id = m.id
        if (pending >= MAX_PENDING) return post({ type: 'result', id, ok: false, error: { code: 'busy', message: t('Too many requests.') } })
        pending++
        // 업무 자리의 화면이면 그 업무를 함께 넘긴다(플러그인 코드가 handle의 meta.project로 받는다)
        cmd('plugin.call', { plugin: live.current.id, command: m.command.slice(0, 80), args: m.args ?? {}, ...(ctx.current?.project ? { project: ctx.current.project } : {}) })
          .then(
            (value) => {
              post({ type: 'result', id, ok: true, value })
              // 답을 받은 플러그인이 그릴 틈을 주고 기다림 표시를 걷는다
              setTimeout(() => !stopped && setState((s) => (s === 'starting' ? 'ready' : s)), 80)
            },
            (err: unknown) =>
              post({
                type: 'result',
                id,
                ok: false,
                error:
                  err instanceof CommandError
                    ? {
                        code: err.error.code,
                        message: ownText(err) ?? err.error.user,
                        // DB 서버의 글(연결 실패 까닭 등). 기본 제공 DB 플러그인에만
                        ...(isDb && err.error.code.startsWith('DB-') && typeof err.error.context?.['detail'] === 'string' ? { detail: (err.error.context['detail'] as string).slice(0, 1000) } : {}),
                      }
                    : { code: 'CORE-0003', message: t('Could not process the request.') },
              }),
          )
          .finally(() => pending--)
      }
    }
    const offEvents = bridge.onEvent((e: AppEvent) => {
      if (!subscribed.has(e.name)) return
      const ws = (e as { ws?: string }).ws
      if (ws !== undefined && !live.current.workspaces.includes(ws)) return
      post({ type: 'event', event: e })
    })
    const onLoad = () => {
      loads.current++
      // 처음 읽은 뒤에 다시 읽혔다: 프레임 안의 문서가 다른 곳으로 갔다
      if (loads.current > 1) {
        stopped = true
        setState('moved')
      }
    }
    const el = frame.current
    el?.addEventListener('load', onLoad)
    window.addEventListener('message', onMessage)
    const timer = setTimeout(() => setState((s) => (s === 'loading' || s === 'starting' ? 'slow' : s)), READY_MS)
    return () => {
      stopped = true
      tell.current = null
      if (dbSend) dbSend.current = null
      if (dbTab) dbTab.current = null
      clearTimeout(timer)
      offEvents()
      el?.removeEventListener('load', onLoad)
      window.removeEventListener('message', onMessage)
    }
  }, [plugin.id, plugin.version, gen, place, context?.ws, context?.channel])

  // 옆 칸·대화 위 위젯: 보는 업무나 대화가 바뀌면 화면을 다시 읽지 않고 알린다
  useEffect(() => {
    if (place === 'workPanel' || place === 'threadWidget') tell.current?.({ type: 'context', place, context: ctx.current ?? {} })
  }, [place, context?.project, context?.thread])

  if (!at) return null
  const src = `krillspace-plugin://${plugin.id}/${at.entry.split('/').map(encodeURIComponent).join('/')}`
  return (
    <div className="plugin-panel" data-testid="plugin-panel" data-plugin={plugin.id} data-place={place} data-state={state} hidden={hidden}>
      {!bare && (
        <div className="plugin-head">
          <strong>{t(at.title)}</strong>
          <span className="faint">
            {plugin.name} {plugin.version} · {plugin.signature === 'builtin' ? t('Built-in') : t('Unsigned (developer mode)')}
          </span>
          <button className="link" data-testid="plugin-reload" onClick={reload}>
            {t('Reload')}
          </button>
        </div>
      )}
      {/* 연결 정보는 앱이 그린다(플러그인 프레임 밖): 넣은 값이 플러그인 화면을 거치지 않는다 */}
      {place === 'settings' && (plugin.oauth.length > 0 || (plugin.keys?.length ?? 0) > 0) && (
        <div className="oauth-clients" data-testid="oauth-clients">
          {plugin.oauth.map((c) => (
            <OAuthClientRow key={c.name} plugin={plugin.id} client={c} onChanged={reload} />
          ))}
          {(plugin.keys ?? []).map((k) => (
            <ApiKeyRow key={`key:${k.name}`} plugin={plugin.id} k={k} onChanged={reload} />
          ))}
        </div>
      )}
      {state === 'moved' ? (
        <div className="preview-unsupported" data-testid="plugin-moved">
          <p>{t('The plugin view navigated to another page and was stopped.')}</p>
          <button onClick={reload}>{t('Reload')}</button>
        </div>
      ) : (
        <div className="plugin-body">
          {state === 'slow' && (why ? <p className="agent-error plugin-slow" data-testid="plugin-problem">{why}</p> : <p className="faint plugin-slow">{t('The plugin is not ready yet (it has not sent ready).')}</p>)}
          {(state === 'loading' || state === 'starting') && (
            <div className="plugin-loading" data-testid="plugin-loading" role="status">
              <span className="spinner" aria-hidden="true" />
              {t('Loading {name}…', { name: t(at.title) })}
            </div>
          )}
          <iframe
            key={`${plugin.id}:${place}:${gen}`}
            ref={frame}
            className="plugin-frame"
            data-testid="plugin-frame"
            title={t(at.title)}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            src={src}
          />
        </div>
      )}
    </div>
  )
}

/**
 * 플러그인이 설명서에 밝힌 OAuth 연결 하나의 "연결 정보"(클라이언트 ID·보안 비밀).
 * 플러그인에 담겨 왔으면 넣는 칸을 보이지 않고, 없으면 바로 보인다. 담겨 왔어도 단추로 자기 값을 넣어 바꿀 수 있다.
 * 값은 메인이 잠가 두고 돌려주지 않으므로 고칠 때는 빈 칸에서 다시 넣는다. 서비스 이름은 플러그인이 쓴 글이라 글자로만 그린다
 */
/**
 * 설명서(keys)에 밝힌 API 키 하나: 넣지 않았으면 칸이 바로 보이고, 넣었으면 바꾸기·지우기 단추만.
 * 값은 메인이 잠가 두고 돌려주지 않는다. 서비스 이름과 사용자 칸 이름은 플러그인이 쓴 글이라 글자로만 그린다
 */
function ApiKeyRow({ plugin, k, onChanged }: { plugin: string; k: PluginKeyInfo; onChanged: () => void }) {
  const [editing, setEditing] = useState(false)
  const [user, setUser] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const open = editing || !k.set
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await work()
      setEditing(false)
      setUser('')
      setToken('')
      onChanged()
    } catch (e) {
      setError(e instanceof CommandError ? e.error.user : t('Could not process the request.'))
    } finally {
      setBusy(false)
    }
  }
  const ready = token.trim() !== '' && (!k.user || user.trim() !== '')
  const save = () => ready && void run(() => cmd('plugin.setKey', { id: plugin, name: k.name, token: token.trim(), ...(k.user ? { user: user.trim() } : {}) }))
  const enter = (e: React.KeyboardEvent) => e.key === 'Enter' && !e.nativeEvent.isComposing && save()
  return (
    <div className="oauth-client" data-testid="api-key" data-name={k.name} data-set={k.set ? 'yes' : 'no'}>
      <div className="oauth-client-line">
        <strong>{t('{name} API key', { name: k.title })}</strong>
        <Help testid="api-key-help" text={t("The plugin signs in to the service with this key. It is locked in this device's keychain and added to the plugin's requests by Krillspace; the plugin, its pages and the AI never see it.")} />
        <span className={k.set ? 'oauth-state faint' : 'oauth-state warn'} data-testid="api-key-state">
          {k.set ? t('Saved.') : t('Enter the API key to connect.')}
        </span>
        {!open && <IconButton icon="edit" label={t('Change the API key')} data-testid="api-key-edit" disabled={busy} onClick={() => setEditing(true)} />}
        {!open && <IconButton icon="trash" label={t('Remove the API key')} data-testid="api-key-reset" disabled={busy} onClick={() => void run(() => cmd('plugin.resetKey', { id: plugin, name: k.name }))} />}
      </div>
      {open && (
        <div className="oauth-client-form">
          {k.user && <input data-testid="api-key-user" placeholder={k.user} aria-label={k.user} value={user} autoComplete="off" spellCheck={false} onChange={(e) => setUser(e.target.value)} onKeyDown={enter} />}
          <input data-testid="api-key-token" type="password" placeholder={t('API key')} aria-label={t('API key')} value={token} autoComplete="off" spellCheck={false} onChange={(e) => setToken(e.target.value)} onKeyDown={enter} />
          <button data-testid="api-key-save" disabled={busy || !ready} onClick={save}>
            {t('Save')}
          </button>
          {editing && (
            <button data-testid="api-key-cancel" disabled={busy} onClick={() => (setEditing(false), setUser(''), setToken(''), setError(''))}>
              {t('Cancel')}
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="oauth-error warn" data-testid="api-key-error">
          {error}
        </p>
      )}
    </div>
  )
}

function OAuthClientRow({ plugin, client: c, onChanged }: { plugin: string; client: PluginOAuthClient; onChanged: () => void }) {
  const [editing, setEditing] = useState(false)
  const [id, setId] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const open = editing || c.source === 'none'
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await work()
      setEditing(false)
      setId('')
      setSecret('')
      // 플러그인 화면이 새 상태(로그인이 풀림)를 다시 읽게 한다
      onChanged()
    } catch (e) {
      setError(e instanceof CommandError ? e.error.user : t('Could not process the request.'))
    } finally {
      setBusy(false)
    }
  }
  const ready = id.trim() !== '' && (!c.needsSecret || secret.trim() !== '')
  const save = () => ready && void run(() => cmd('plugin.setOauthClient', { id: plugin, name: c.name, clientId: id.trim(), ...(secret.trim() ? { clientSecret: secret.trim() } : {}) }))
  return (
    <div className="oauth-client" data-testid="oauth-client" data-name={c.name} data-source={c.source}>
      <div className="oauth-client-line">
        <strong>{t('{name} connection info', { name: c.title })}</strong>
        <Help
          testid="oauth-help"
          text={t(
            "The client ID (and client secret) tell the service which app is signing in. If the plugin came with them, there's nothing to enter. You can use your own instead: they're locked in this device's keychain, used only to sign in, and never shown to the plugin. Changing them signs you out of this service.",
          )}
        />
        <span className={c.source === 'none' ? 'oauth-state warn' : 'oauth-state faint'} data-testid="oauth-state">
          {c.source === 'user' ? t('Using your own client ID.') : c.source === 'bundled' ? t('Using the values that came with the plugin.') : t('Enter a client ID to sign in.')}
        </span>
        {!open && <IconButton icon="edit" label={c.source === 'user' ? t('Change connection info') : t('Use my own client ID')} data-testid="oauth-edit" disabled={busy} onClick={() => setEditing(true)} />}
        {!open && c.source === 'user' && (
          <IconButton
            icon="reset"
            label={c.bundled ? t("Go back to the plugin's values") : t('Remove my connection info')}
            data-testid="oauth-reset"
            disabled={busy}
            onClick={() => void run(() => cmd('plugin.resetOauthClient', { id: plugin, name: c.name }))}
          />
        )}
      </div>
      {open && (
        <div className="oauth-client-form">
          <input data-testid="oauth-id" placeholder={t('Client ID')} aria-label={t('Client ID')} value={id} autoComplete="off" spellCheck={false} onChange={(e) => setId(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && save()} />
          {c.needsSecret && (
            <input
              data-testid="oauth-secret"
              type="password"
              placeholder={t('Client secret')}
              aria-label={t('Client secret')}
              value={secret}
              autoComplete="off"
              onChange={(e) => setSecret(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && save()}
            />
          )}
          <button data-testid="oauth-save" disabled={busy || !ready} onClick={save}>
            {t('Save')}
          </button>
          {editing && (
            <button data-testid="oauth-cancel" disabled={busy} onClick={() => (setEditing(false), setId(''), setSecret(''), setError(''))}>
              {t('Cancel')}
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="oauth-error warn" data-testid="oauth-error">
          {error}
        </p>
      )}
    </div>
  )
}
