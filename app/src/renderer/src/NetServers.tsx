// 워크스페이스 설정의 "연결 서버": WebRTC가 쓰는 STUN, TURN, 시그널 서버(허브).
// 워크스페이스 관리자만 고치고, 다른 멤버는 관리자가 정한 것을 자동으로 받아 여기서 본다.
// 비밀번호와 토큰은 메인이 돌려주지 않는다. 비워 두고 저장하면 지금 값을 그대로 쓴다(sync.setNetConfig).

import { useCallback, useEffect, useRef, useState } from 'react'
import type { NetServers, RtcStatus } from '../../shared/api'
import { t } from '../../shared/i18n'
import { parseHub, parseStun, parseTurn } from '../../shared/netaddr'
import { bridge, cmd } from './api'
import { Help, IconButton } from './Icon'

interface Draft {
  stun: string[]
  turn: { u: string; n: string; p: string; hasPass: boolean }[]
  hub: { u: string; t: string; hasToken: boolean }[]
  pub: boolean
}

const draftOf = (s: NetServers): Draft => ({
  stun: [...s.stun],
  turn: s.turn.map((x) => ({ u: x.u, n: x.n, p: '', hasPass: x.hasPass })),
  hub: s.hub.map((x) => ({ u: x.u, t: '', hasToken: x.hasToken })),
  pub: s.pub,
})

const same = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b)

const HUB_STATE: Record<RtcStatus['hubs'][number]['state'], string> = { connecting: t('Connecting'), open: t('Connected'), closed: t('Not connected') }

function statusText(s: RtcStatus | null): string {
  if (!s) return ''
  if (!s.enabled) return t('WebRTC is off on this device (app settings).')
  if (s.available === false) return t("WebRTC isn't available on this device.")
  const parts = [t('Found {count} devices', { count: s.present }), t('{count} connected from other networks', { count: s.connected })]
  if (s.folder) parts.push(t('Finding devices through the shared folder'))
  return `${t('Now:')} ${parts.join(' · ')}`
}

/** 비어 있지 않은데 모양이 틀린 주소(빈 줄은 저장할 때 버린다) */
const bad = (u: string, ok: (u: string) => unknown) => u.trim() !== '' && !ok(u)

export function NetServersSection({ ws, onError, flash, onDirty }: { ws: string; onError(e: unknown): void; flash(text: string): void; onDirty?(dirty: boolean): void }) {
  const [view, setView] = useState<NetServers | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)

  /** 지금 화면에 받은 설정(고치는 중인지 견줄 때 쓴다) */
  const base = useRef<Draft | null>(null)

  const load = useCallback(() => {
    cmd('sync.netConfig', { ws }).then((v) => {
      const prev = base.current
      const next = draftOf(v)
      base.current = next
      setView(v)
      // 고치는 중이 아니면 받은 것으로 바꾼다(다른 관리자가 바꿨을 수 있다)
      setDraft((d) => (d && prev && !same(d, prev) ? d : next))
    }, onError)
  }, [ws, onError])

  useEffect(() => {
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'ws.changed' && e.ws === ws) load()
    })
  }, [load, ws])

  const dirty = !!view && !!draft && view.canEdit && !same(draft, draftOf(view))
  useEffect(() => {
    onDirty?.(dirty)
  }, [dirty, onDirty])

  if (!view || !draft) return null
  const edit = view.canEdit
  const badHub = draft.hub.map((h) => bad(h.u, parseHub))
  const badStun = draft.stun.map((u) => bad(u, parseStun))
  const badTurn = draft.turn.map((x) => bad(x.u, (u) => parseTurn({ u })))
  const anyBad = [...badHub, ...badStun, ...badTurn].some(Boolean)
  const set = (f: (d: Draft) => void) =>
    setDraft((d) => {
      const n = structuredClone(d!)
      f(n)
      return n
    })

  const save = async () => {
    setBusy(true)
    try {
      const v = await cmd('sync.setNetConfig', {
        ws,
        stun: draft.stun,
        turn: draft.turn.map((x) => ({ u: x.u, n: x.n || undefined, p: x.p || undefined })),
        hub: draft.hub.map((x) => ({ u: x.u, t: x.t || undefined })),
        pub: draft.pub,
      })
      base.current = draftOf(v)
      setView(v)
      setDraft(base.current)
      flash(t('Saved the connection servers. Members get them automatically.'))
    } catch (e) {
      onError(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="net-servers" data-testid="net-servers">
      <h3>
        {t('Connection servers')}{' '}
        <Help
          testid="net-help"
          text={`${t('Only needed when members are on different networks (another office, home, a phone hotspot). If everyone is on the same office network, leave this empty.')} ${edit ? t('Members get these settings automatically.') : t('The admin device sets these, and this device gets them automatically. Ask an admin to change them.')}`}
        />
      </h3>
      {view.by !== undefined && view.at !== undefined && <p className="faint">{t('Last changed by {name}, {time}.', { name: view.by || '?', time: new Date(view.at).toLocaleString() })}</p>}

      <h4>
        {t('Signaling servers')}{' '}
        <Help
          text={`${t('A small server that introduces devices on different networks to each other so they can connect directly. Messages and files do not pass through it.')} ${t('Enter the address of the server your company runs (npm run hub). It starts with wss:// or ws://. The token is the secret set when the server was started; leave it empty if there is none.')} ${t('Without one, devices find each other through the shared folder, which takes longer.')}`}
        />
        {edit && <IconButton icon="plus" label={t('Add signaling server')} data-testid="net-hub-add" disabled={draft.hub.length >= 4} onClick={() => set((d) => void d.hub.push({ u: '', t: '', hasToken: false }))} />}
      </h4>
      {draft.hub.length === 0 && <p className="faint">{t('None set.')}</p>}
      {draft.hub.map((h, i) => (
        <div className="net-row" key={`hub${i}`} data-testid="net-hub">
          <input className={badHub[i] ? 'mono bad' : 'mono'} aria-invalid={badHub[i]} data-testid="net-hub-url" value={h.u} readOnly={!edit} maxLength={256} placeholder="wss://hub.example.com" onChange={(e) => set((d) => void (d.hub[i].u = e.target.value))} />
          {edit && (
            <input
              type="password"
              data-testid="net-hub-token"
              value={h.t}
              maxLength={256}
              placeholder={h.hasToken ? t('Token (unchanged)') : t('Token (optional)')}
              onChange={(e) => set((d) => void (d.hub[i].t = e.target.value))}
            />
          )}
          {view.status?.hubs[i] && !dirty && (
            <span className="faint" data-testid="net-hub-state">
              {HUB_STATE[view.status.hubs[i].state]}
              {view.status.hubs[i].error ? ` · ${view.status.hubs[i].error}` : ''}
            </span>
          )}
          {edit && <IconButton icon="trash" label={t('Remove')} onClick={() => set((d) => void d.hub.splice(i, 1))} />}
        </div>
      ))}

      <h4>
        {t('STUN servers')}{' '}
        <Help
          text={`${t('Tells each device its own address as seen from the internet. A device needs it to connect to a device on another network.')} ${t("Add your company's STUN server if it has one. If not, turning on the public STUN servers below is enough.")} ${t('A STUN server only sees the public IP address of each device. Messages and files never pass through it.')}`}
        />
        {edit && <IconButton icon="plus" label={t('Add STUN server')} data-testid="net-stun-add" disabled={draft.stun.length >= 8} onClick={() => set((d) => void d.stun.push(''))} />}
      </h4>
      {draft.stun.map((u, i) => (
        <div className="net-row" key={`stun${i}`} data-testid="net-stun">
          <input className={badStun[i] ? 'mono bad' : 'mono'} aria-invalid={badStun[i]} data-testid="net-stun-url" value={u} readOnly={!edit} maxLength={256} placeholder="stun:stun.example.com:3478" onChange={(e) => set((d) => void (d.stun[i] = e.target.value))} />
          {edit && <IconButton icon="trash" label={t('Remove')} onClick={() => set((d) => void d.stun.splice(i, 1))} />}
        </div>
      ))}
      <label className="check">
        <input type="checkbox" data-testid="net-pub" checked={draft.pub} disabled={!edit} onChange={(e) => set((d) => void (d.pub = e.target.checked))} />
        {t('Also use public STUN servers (Google, Cloudflare)')}
      </label>

      <h4>
        {t('TURN servers')}{' '}
        <Help
          text={`${t('Passes the connection along when two devices cannot connect directly, for example behind a strict company firewall. The connection stays encrypted, so the TURN server cannot read it.')} ${t('Most places do not need one. Add one only if some devices never connect. The user name and password come from whoever runs the TURN server.')}`}
        />
        {edit && <IconButton icon="plus" label={t('Add TURN server')} data-testid="net-turn-add" disabled={draft.turn.length >= 8} onClick={() => set((d) => void d.turn.push({ u: '', n: '', p: '', hasPass: false }))} />}
      </h4>
      {draft.turn.length === 0 && <p className="faint">{t('None set.')}</p>}
      {draft.turn.map((x, i) => (
        <div className="net-row" key={`turn${i}`} data-testid="net-turn">
          <input className={badTurn[i] ? 'mono bad' : 'mono'} aria-invalid={badTurn[i]} data-testid="net-turn-url" value={x.u} readOnly={!edit} maxLength={256} placeholder="turn:turn.example.com:3478" onChange={(e) => set((d) => void (d.turn[i].u = e.target.value))} />
          <input data-testid="net-turn-user" value={x.n} readOnly={!edit} maxLength={256} placeholder={t('User name')} onChange={(e) => set((d) => void (d.turn[i].n = e.target.value))} />
          {edit && (
            <input
              type="password"
              data-testid="net-turn-pass"
              value={x.p}
              maxLength={256}
              placeholder={x.hasPass ? t('Password (unchanged)') : t('Password')}
              onChange={(e) => set((d) => void (d.turn[i].p = e.target.value))}
            />
          )}
          {edit && <IconButton icon="trash" label={t('Remove')} onClick={() => set((d) => void d.turn.splice(i, 1))} />}
        </div>
      ))}

      {edit && (
        <div className="dialog-row">
          <button data-testid="net-save" disabled={!dirty || busy || anyBad} onClick={() => void save()}>
            {t('Save')}
          </button>
          {dirty && (
            <button className="ghost" data-testid="net-revert" onClick={() => setDraft(draftOf(view))}>
              {t('Cancel')}
            </button>
          )}
          {anyBad ? (
            <span className="net-bad" data-testid="net-bad">
              {t('Check the addresses in red. They start with stun:, turn:, turns:, wss:// or ws://.')}
            </span>
          ) : (
            dirty && <span className="faint">{t('Not saved yet')}</span>
          )}
        </div>
      )}
      <p className="faint" data-testid="net-status">
        {statusText(view.status)}
      </p>
    </div>
  )
}
