// 워크스페이스의 플러그인 정책: 관리자가 정한 제작자(키)와 "이 제작자의 플러그인만 이 워크스페이스에 닿는다".
//
// 변경 'plg'(format/change.ts)로 멤버 모두에게 간다. 연결 서버 설정('net', sync/rtc.ts의 NetConfigView)과 같이 접는다:
// 그 변경의 위치(m)에서 워크스페이스 관리자인 사용자가 쓴 것 가운데 (논리 시계, 해시)가 가장 큰 것이 남는다.
// 받는 쪽은 관리자가 아닌 사람이 쓴 것을 버린다(PLUGIN-0040). 내용은 워크스페이스 키로 잠긴다.
// 로그에는 워크스페이스 ID 앞부분, 제작자 수만 남긴다(제작자 이름과 키는 남기지 않는다).

import { AppError } from '../../shared/codes'
import { MAX_PLUGIN_IDS, MAX_PLUGIN_PUB_NAME, MAX_PLUGIN_PUBS, type PluginPub } from '../format/change'
import { sha256, hex, short } from '../format/crypto'
import type { Applied, Workspace } from '../sync/workspace'
import type { ModuleLogger } from '../core/log'
import { PLUGIN_ID } from './manifest'
import { keyText, parseKeyText } from './signature'

const enc = new TextEncoder()
/** 플러그인 정책을 적는 문서 */
export const plgDoc = (ws: Uint8Array): Uint8Array => sha256(enc.encode('krillspace/1/doc/plugins\0'), ws).subarray(0, 16)

/** 제작자 하나(키는 글자로 적은 것) */
export interface Publisher {
  key: string
  name: string
  /** 이 키로 허용하는 플러그인 ID. 없으면 그 제작자의 것 모두 */
  ids?: string[]
}

export interface PolicyState {
  pubs: Publisher[]
  only: boolean
  /** 정한 사용자와 시각. 아무도 정하지 않았으면 없다 */
  by?: string
  at?: number
}

export const EMPTY_POLICY: PolicyState = { pubs: [], only: false }

interface Rec {
  clock: number
  hash: string
  dev: Uint8Array
  m: number
  state: Omit<PolicyState, 'by'>
}

export class PolicyView {
  private recs: Rec[] = []
  private logged = new Set<string>()
  private cache?: PolicyState
  private readonly doc: string

  constructor(
    private readonly ws: Workspace,
    private readonly log: ModuleLogger,
  ) {
    this.doc = hex(plgDoc(ws.id))
  }

  /** 'plg' 변경이면 받아 두고 true */
  apply(a: Applied): boolean {
    const c = a.change
    const p = c.payload
    if (p.k !== 'plg') return false
    if (hex(c.doc) !== this.doc || c.scope) {
      this.ignore(hex(a.hash), c.dev, 'doc')
      return true
    }
    if (this.recs.some((r) => r.hash === hex(a.hash))) return true // 문서를 다시 만들 때 같은 변경이 다시 온다
    const pubs = p.pubs.map((x) => ({ key: keyText(x.key), name: x.n, ...(x.ids ? { ids: [...x.ids] } : {}) }))
    this.recs.push({ clock: c.clock, hash: hex(a.hash), dev: c.dev, m: c.m, state: { pubs, only: p.only, at: p.at } })
    this.cache = undefined
    return true
  }

  /** 멤버 목록이 바뀌면 다시 접는다(관리자였는지는 그 자리의 기록으로 보지만, 기록이 늦게 올 수 있다) */
  reset(): void {
    this.cache = undefined
  }

  current(): PolicyState {
    if (this.cache) return this.cache
    const sorted = [...this.recs].sort((a, b) => b.clock - a.clock || (a.hash < b.hash ? 1 : a.hash > b.hash ? -1 : 0))
    for (const r of sorted) {
      const by = this.adminAt(r)
      if (by) return (this.cache = { ...r.state, by })
      this.ignore(r.hash, r.dev, 'not-admin')
    }
    return (this.cache = EMPTY_POLICY)
  }

  private adminAt(r: Rec): string | undefined {
    const m = this.ws.members
    if (r.m > m.length) return undefined // 그 자리의 관리 기록을 아직 받지 못했다
    const info = m.device(r.dev, m.stateAt(r.m)) ?? m.device(r.dev)
    return info && m.roleOf(info.userPub, r.m) === 'admin' ? info.user : undefined
  }

  private ignore(hash: string, dev: Uint8Array, reason: string) {
    if (this.logged.has(hash)) return
    this.logged.add(hash)
    this.log.warn('plugin.policy.ignored', { code: 'PLUGIN-0040', ws: short(this.ws.id), dev: short(dev), reason })
  }
}

/** 정책이 이 플러그인(서명한 키)을 허용하는가 */
export function pubAllows(pubs: readonly Publisher[], id: string, key: string | undefined): boolean {
  return !!key && pubs.some((p) => p.key === key && (!p.ids || p.ids.includes(id)))
}

// ---------------------------------------------------------------------------------------------
// 워크스페이스마다의 정책을 모아 두고, 관리자가 바꾸는 곳
// ---------------------------------------------------------------------------------------------

export interface PolicySync {
  /** 워크스페이스가 열릴 때마다(기록을 읽기 전에) 불린다 */
  attach(fn: (ws: Workspace) => void): void
  /** 이 기기에서 워크스페이스를 지울 때 불린다 */
  onForget?(fn: (id: string) => void): void
  /** 지금 있는 워크스페이스(나간 것은 빠진다) */
  readonly workspaces: Map<string, Workspace>
  get(id: string): Workspace
  now(): number
}

/** 화면이 보낸 정책 */
export interface PolicyInput {
  pubs: { key: string; name: string; ids?: string[] }[]
  only: boolean
}

export class PluginPolicies {
  private readonly views = new Map<string, { ws: Workspace; view: PolicyView }>()

  constructor(private readonly d: { sync: PolicySync; log: ModuleLogger; changed: () => void }) {
    d.sync.onForget?.((id) => {
      if (this.views.delete(id)) d.changed()
    })
    d.sync.attach((ws) => {
      const view = new PolicyView(ws, d.log)
      this.views.set(ws.hex, { ws, view })
      ws.on({
        change: (a) => {
          if (view.apply(a) && !a.replay && !a.local) {
            d.log.info('plugin.policy.received', { ws: short(ws.id), dev: short(a.change.dev), pubs: view.current().pubs.length, only: view.current().only })
            d.changed()
          }
        },
        members: () => {
          view.reset()
          d.changed()
        },
      })
    })
  }

  /** 지금 멤버인 워크스페이스들의 정책(정한 것이 있는 것만) */
  list(): { ws: string; pubs: Publisher[]; only: boolean }[] {
    const out: { ws: string; pubs: Publisher[]; only: boolean }[] = []
    for (const [id, ws] of this.d.sync.workspaces) {
      const v = this.views.get(id)
      if (!v || v.ws !== ws || !ws.self()) continue
      const c = v.view.current()
      if (c.pubs.length || c.only) out.push({ ws: id, pubs: c.pubs, only: c.only })
    }
    return out
  }

  get(id: string): PolicyState & { canEdit: boolean; byName?: string } {
    const ws = this.d.sync.get(id)
    const c = this.views.get(id)?.view.current() ?? EMPTY_POLICY
    const byName = c.by === undefined ? undefined : (ws.members.users().find((u) => u.user === c.by)?.name ?? '')
    return { ...c, byName, canEdit: ws.self()?.role === 'admin' }
  }

  /** 관리자가 정책을 바꾼다. 전체를 새로 쓴다 */
  set(id: string, input: PolicyInput, opId?: string): void {
    const ws = this.d.sync.get(id)
    if (ws.self()?.role !== 'admin') throw new AppError('PLUGIN-0036', { ws: short(ws.id) })
    if (input.pubs.length > MAX_PLUGIN_PUBS) throw new AppError('PLUGIN-0037', { reason: 'count', max: MAX_PLUGIN_PUBS })
    const seen = new Set<string>()
    const pubs: PluginPub[] = input.pubs.map((p) => {
      const key = parseKeyText(p.key)
      if (!key || seen.has(p.key.trim())) throw new AppError('PLUGIN-0037', { reason: 'key' })
      seen.add(p.key.trim())
      const n = p.name.trim()
      if (!n || n.length > MAX_PLUGIN_PUB_NAME || /\p{Cc}/u.test(n)) throw new AppError('PLUGIN-0037', { reason: 'name' })
      const ids = p.ids?.map((i) => i.trim()).filter(Boolean)
      if (ids && (ids.length > MAX_PLUGIN_IDS || !ids.every((i) => PLUGIN_ID.test(i)))) throw new AppError('PLUGIN-0037', { reason: 'ids' })
      return ids?.length ? { key, n, ids: [...new Set(ids)] } : { key, n }
    })
    ws.write(plgDoc(ws.id), { k: 'plg', pubs, only: input.only, at: this.d.sync.now() }, opId)
    this.d.log.info('plugin.policy.set', { ws: short(ws.id), opId, pubs: pubs.length, only: input.only })
    this.d.changed()
  }
}
