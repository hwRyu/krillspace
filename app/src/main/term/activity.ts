// 터미널의 상태 판정: 작업 중인지, 사용자를 기다리는지, 보지 않는 사이에 끝났는지.
// 아는 것으로 정한다: AI의 승인 요청(앱이 직접 안다), 터미널의 알림 신호(벨, OSC 9·99·777), 출력이 이어지다 멈춘 것, 앞에서 도는 프로그램.
// 출력의 내용은 보지 않는다(신호가 있는지만 본다). 로그에는 세션 ID와 상태만 남긴다.

import type { TermState, TermWaitReason } from '../../shared/api'

export interface ActivityView {
  state: TermState
  reason?: TermWaitReason
  /** 이 터미널에서 앱에 연결한 AI 에이전트가 스스로 밝힌 이름 */
  agent?: string
  /** 앞에서 도는 프로그램의 이름. 셸이면 없다 */
  program?: string
}

export interface ActivityDeps {
  now?(): number
  /** 앞에서 도는 프로그램의 이름. 셸이거나 알 수 없으면 undefined */
  program(id: string): string | undefined
  /** 상태, 에이전트, 프로그램 가운데 하나가 바뀜 */
  changed(id: string, view: ActivityView): void
  /** 보지 않는 터미널이 사용자를 기다리거나 끝남 */
  attention(id: string, state: 'waiting' | 'done', reason: TermWaitReason | undefined, ms: number): void
  /** 출력이 이만큼 멈추면 작업이 멈춘 것으로 본다 */
  quietMs?: number
  /** 출력이 이만큼 이어져야 작업 중으로 본다(프롬프트를 다시 그리는 짧은 출력은 넘긴다) */
  busyAfterMs?: number
  /** 작업이 이만큼 이어졌어야 끝났을 때 알린다 */
  longMs?: number
  /** 입력 뒤 이 시간 안의 출력은 친 글자가 되돌아온 것으로 본다 */
  echoMs?: number
}

export const QUIET_MS = 3000
export const BUSY_AFTER_MS = 2000
export const LONG_MS = 10_000
export const ECHO_MS = 300
/** 에이전트 이름의 길이 */
const AGENT_CHARS = 40

interface Rec extends ActivityView {
  /** 이어지는 출력이 시작된 때 */
  burst?: number
  lastOut: number
  lastIn: number
  timer?: ReturnType<typeof setTimeout>
  /** 답을 기다리는 승인 요청 */
  approvals: Set<string>
  /** 출력 조각이 OSC 시퀀스 중간에서 끝남(다음 조각의 끝 표시를 벨로 세지 않는다) */
  osc: boolean
}

const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
// OSC 9(iTerm2), 99(kitty), 777(urxvt)는 알림이다. "9;4;"는 진행률이라 뺀다
const NOTIFY = /\x1b\](?:9;(?!4;)|99;|777;notify;)/

export class TermActivity {
  private readonly recs = new Map<string, Rec>()
  private viewing = new Set<string>()

  constructor(private readonly d: ActivityDeps) {}

  start(id: string): void {
    this.recs.set(id, { state: 'idle', lastOut: 0, lastIn: 0, approvals: new Set(), osc: false })
  }

  /** 닫힌 세션 */
  end(id: string): void {
    const r = this.recs.get(id)
    if (!r) return
    clearTimeout(r.timer)
    this.recs.delete(id)
    this.viewing.delete(id)
  }

  /** 셸이 끝난 세션. 목록에는 남지만 상태는 없다 */
  exited(id: string): void {
    const r = this.recs.get(id)
    if (!r) return
    clearTimeout(r.timer)
    r.timer = undefined
    r.burst = undefined
    r.approvals.clear()
    r.agent = undefined
    r.program = undefined
    this.set(id, r, 'idle')
  }

  viewOf(id: string): ActivityView {
    const r = this.recs.get(id)
    return r ? pick(r) : { state: 'idle' }
  }

  /** 셸의 출력 */
  output(id: string, data: string): void {
    const r = this.recs.get(id)
    if (!r) return
    const now = this.now()
    if (this.signal(r, data)) {
      // 알림 뒤에 이어지는 출력(입력 칸을 그리는 것)으로 다시 작업 중이 되지 않게 새로 잰다
      r.burst = undefined
      if (!this.viewing.has(id) && r.approvals.size === 0) this.raise(id, r, 'waiting', 'signal', 0)
      return
    }
    if (now - r.lastIn < (this.d.echoMs ?? ECHO_MS)) return
    r.lastOut = now
    if (r.burst === undefined) r.burst = now
    if (r.state !== 'working' && r.approvals.size === 0 && now - r.burst >= (this.d.busyAfterMs ?? BUSY_AFTER_MS)) {
      r.program = this.d.program(id)
      this.set(id, r, 'working')
    }
    r.timer ??= setTimeout(() => this.check(id), this.d.quietMs ?? QUIET_MS)
  }

  /** 사용자의 입력. 들여다보고 있다는 뜻이므로 알리던 것을 거둔다 */
  input(id: string): void {
    const r = this.recs.get(id)
    if (!r) return
    r.lastIn = this.now()
    this.settle(id, r)
  }

  /** 크기를 바꾸면 프로그램이 화면을 다시 그린다. 그 출력은 작업으로 세지 않는다 */
  resized(id: string): void {
    const r = this.recs.get(id)
    if (r) r.lastIn = this.now()
  }

  /** 사용자가 지금 보고 있는 터미널들. 아무것도 보고 있지 않으면 빈 목록 */
  view(ids: string[]): void {
    this.viewing = new Set(ids.filter((id) => this.recs.has(id)))
    for (const id of this.viewing) this.settle(id, this.recs.get(id)!)
  }

  /** 이 터미널에서 실행한 AI 에이전트가 앱에 연결함 */
  agent(id: string, name: string): void {
    const r = this.recs.get(id)
    if (!r) return
    // 에이전트가 스스로 밝힌 이름이다. 글자만 남기고 길이를 줄인다
    const clean = name.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, AGENT_CHARS) || 'AI'
    if (r.agent === clean) return
    r.agent = clean
    this.d.changed(id, pick(r))
  }

  /** AI가 쓰기 명령의 승인을 기다림 */
  approval(id: string, approval: string): void {
    const r = this.recs.get(id)
    if (!r) return
    r.approvals.add(approval)
    // 승인 창은 앱이 따로 띄우고 창을 앞으로 가져온다. 여기서는 탭에 표시만 한다
    this.set(id, r, 'waiting', 'approval')
  }

  approvalClosed(approval: string): void {
    for (const [id, r] of this.recs) {
      if (!r.approvals.delete(approval)) continue
      if (r.approvals.size === 0 && r.reason === 'approval') {
        r.burst = undefined
        this.set(id, r, 'idle')
      }
    }
  }

  private now(): number {
    return this.d.now?.() ?? Date.now()
  }

  /** 출력 조각에 알림 신호가 있는가 */
  private signal(r: Rec, data: string): boolean {
    let text = data
    if (r.osc) {
      // 앞 조각에서 시작한 OSC의 나머지를 버린다
      const end = /\x07|\x1b\\/.exec(text)
      if (!end) return false
      text = text.slice(end.index + end[0].length)
      r.osc = false
    }
    const notify = NOTIFY.test(text)
    text = text.replace(OSC, '')
    const open = text.lastIndexOf('\x1b]')
    if (open >= 0) {
      r.osc = true
      text = text.slice(0, open)
    }
    return notify || text.includes('\x07')
  }

  private check(id: string): void {
    const r = this.recs.get(id)
    if (!r) return
    r.timer = undefined
    if (r.burst === undefined) return
    const quiet = this.d.quietMs ?? QUIET_MS
    const idle = this.now() - r.lastOut
    if (idle < quiet) {
      r.timer = setTimeout(() => this.check(id), quiet - idle)
      return
    }
    const ms = r.lastOut - r.burst
    r.burst = undefined
    if (r.state !== 'working') return
    r.program = this.d.program(id)
    if (this.viewing.has(id) || ms < (this.d.longMs ?? LONG_MS)) this.set(id, r, 'idle')
    // 프로그램이 아직 돌고 있는데 멈췄으면 입력을 기다리는 것이고, 셸로 돌아왔으면 끝난 것이다
    else if (r.program) this.raise(id, r, 'waiting', 'quiet', ms)
    else this.raise(id, r, 'done', undefined, ms)
  }

  /** 알리던 것(끝남, 신호·멈춤으로 기다림)을 거둔다. 승인을 기다리는 것과 작업 중은 그대로다 */
  private settle(id: string, r: Rec): void {
    if (r.state === 'done' || (r.state === 'waiting' && r.reason !== 'approval')) this.set(id, r, 'idle')
  }

  private raise(id: string, r: Rec, state: 'waiting' | 'done', reason: TermWaitReason | undefined, ms: number): void {
    const was = r.state
    this.set(id, r, state, reason)
    if (was !== state) this.d.attention(id, state, reason, ms)
  }

  private set(id: string, r: Rec, state: TermState, reason?: TermWaitReason): void {
    const before = pick(r)
    r.state = state
    r.reason = state === 'waiting' ? reason : undefined
    const after = pick(r)
    if (before.state !== after.state || before.reason !== after.reason || before.program !== after.program || before.agent !== after.agent) this.d.changed(id, after)
  }
}

const pick = (r: ActivityView): ActivityView => ({
  state: r.state,
  ...(r.reason ? { reason: r.reason } : {}),
  ...(r.agent ? { agent: r.agent } : {}),
  ...(r.program ? { program: r.program } : {}),
})
