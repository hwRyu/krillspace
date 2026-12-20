// 고를 수 있는 모델 목록: 설치된 에이전트에게 물어본다(모델은 부르지 않으므로 사용량이 들지 않는다).
// - Claude Code: stream-json의 control_request(initialize)에 대한 답의 models. 같은 답에 든 계정 정보는 읽지도 넘기지도 않는다.
// - Codex: app-server의 model/list와, 설정에 적힌 모델(config/read의 model만 읽는다).
import type { AgentKind, AgentModel } from '../../shared/api'
import type { AgentLaunch, SpawnedAgent } from './runner'

const LIMIT_MS = 15_000
const KEEP_MS = 10 * 60_000
const MAX_LINE = 1024 * 1024
const MAX_MODELS = 40
/** 명령줄에 그대로 싣는 값이다 */
export const MODEL_ID = /^[A-Za-z0-9._:[\]-]{1,80}$/

export interface ModelListing {
  models: AgentModel[]
  /** 고르지 않았을 때 그 프로그램이 쓰는 모델의 이름 */
  base?: string
  /** 그 ID(Codex만) */
  baseId?: string
}

const str = (v: unknown, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** Claude Code의 목록: value가 default인 것은 기본 모델의 설명이다. 이름은 설명 앞부분("Sonnet 4.6 · …")에 판이 적혀 있다 */
export function claudeModels(list: unknown): ModelListing {
  const out: ModelListing = { models: [] }
  for (const x of (Array.isArray(list) ? list : []) as Record<string, unknown>[]) {
    const id = str(x?.value)
    const head = str(x?.description, 400).split(' · ')[0]
    const name = /^[A-Z][A-Za-z]* \d/.test(head) ? head.slice(0, 60) : str(x?.displayName, 60) || id
    if (id === 'default') out.base = name
    else if (MODEL_ID.test(id) && out.models.length < MAX_MODELS) out.models.push({ id, name })
  }
  return out
}

/** Codex의 목록(숨긴 것은 뺀다). set은 사용자의 Codex 설정에 적힌 모델: 있으면 그것이 기본이다 */
export function codexModels(list: unknown, set?: unknown): ModelListing {
  const out: ModelListing = { models: [] }
  for (const x of (Array.isArray(list) ? list : []) as Record<string, unknown>[]) {
    const id = str(x?.model) || str(x?.id)
    if (!MODEL_ID.test(id) || x.hidden === true || out.models.length >= MAX_MODELS) continue
    const name = str(x.displayName, 60) || id
    out.models.push({ id, name })
    if (x.isDefault === true) ((out.base = name), (out.baseId = id))
  }
  const own = str(set)
  if (MODEL_ID.test(own)) ((out.base = out.models.find((m) => m.id === own)?.name ?? own), (out.baseId = own))
  return out
}

export interface AgentModelsDeps {
  command(agent: AgentKind): string
  spawn(l: AgentLaunch): SpawnedAgent
  env(): Record<string, string>
  cwd(): string
  now?(): number
}

export class AgentModels {
  private kept = new Map<AgentKind, { at: number; got: Promise<ModelListing | undefined> }>()

  constructor(
    private d: AgentModelsDeps,
    private ms = LIMIT_MS,
  ) {}

  /** 목록. 받지 못하면 undefined(설치되지 않음, 로그인하지 않음, 이 기능이 없는 옛 판) */
  list(agent: AgentKind): Promise<ModelListing | undefined> {
    const now = (this.d.now ?? Date.now)()
    const had = this.kept.get(agent)
    if (had && now - had.at < KEEP_MS) return had.got
    const got = this.ask(agent).then((r) => {
      // 받지 못한 것은 남기지 않는다(로그인한 뒤 다시 누르면 다시 묻게)
      if (!r && this.kept.get(agent)?.got === got) this.kept.delete(agent)
      return r
    })
    this.kept.set(agent, { at: now, got })
    return got
  }

  private ask(agent: AgentKind): Promise<ModelListing | undefined> {
    const claude = agent === 'claude'
    const words = this.d.command(agent).split(/\s+/).filter(Boolean)
    const args = claude ? ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config'] : ['app-server']
    return new Promise((resolve) => {
      let proc: SpawnedAgent | undefined
      let timer: NodeJS.Timeout | undefined
      const finish = (r?: ModelListing) => {
        clearTimeout(timer)
        try {
          proc?.kill()
        } catch {
          // 이미 끝남
        }
        resolve(r?.models.length ? r : undefined)
      }
      try {
        proc = this.d.spawn({ words, args, env: this.d.env(), cwd: this.d.cwd() })
      } catch {
        return finish()
      }
      timer = setTimeout(finish, this.ms)
      const say = (o: unknown) => {
        try {
          proc!.stdin.write(`${JSON.stringify(o)}\n`)
        } catch {
          // close에서 끝난다
        }
      }
      ;(proc.stdin as NodeJS.WritableStream & { on?(ev: 'error', fn: () => void): void }).on?.('error', () => undefined)
      let buf = ''
      let own: unknown
      proc.stdout.on('data', (c: Buffer | string) => {
        buf += c.toString()
        for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 1)
          let m: { type?: unknown; id?: unknown; response?: { response?: { models?: unknown } }; result?: { data?: unknown; config?: { model?: unknown } } } | null
          try {
            m = JSON.parse(line) as typeof m
          } catch {
            continue
          }
          if (claude && m?.type === 'control_response') return finish(claudeModels(m.response?.response?.models))
          if (!claude && m?.id === 1) {
            say({ method: 'initialized' })
            say({ method: 'config/read', id: 2, params: {} })
          }
          if (!claude && m?.id === 2) {
            own = m.result?.config?.model
            say({ method: 'model/list', id: 3, params: {} })
          }
          if (!claude && m?.id === 3) return finish(codexModels(m.result?.data, own))
        }
        if (buf.length > MAX_LINE) finish()
      })
      proc.stderr.on('data', () => undefined)
      proc.on('error', () => finish())
      proc.on('close', () => finish())
      say(claude ? { type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } } : { method: 'initialize', id: 1, params: { clientInfo: { name: 'krillspace', title: 'Krillspace', version: '1' } } })
    })
  }
}
