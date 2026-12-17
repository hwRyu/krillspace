// 로컬 편집을 묶어 서명한다. 키 입력마다 서명하면 변경 수가 타수만큼 늘어난다(프로토타입: 600타에 601개).
//
// 묶는 규칙
//   - 입력이 SIGN_IDLE_MS 동안 멈추면 그때까지를 변경 하나로 서명한다.
//   - 멈추지 않고 계속 쳐도 첫 입력에서 SIGN_MAX_WAIT_MS가 지나면 서명한다. 상대 화면에 늦어도 이 시간 안에 보인다.
//   - 묶음이 SIGN_MAX_BYTES를 넘으면 바로 서명한다(큰 붙여넣기).
//   - 창이 뒤로 가거나 닫힐 때, 노트를 바꿀 때는 flush()로 바로 서명한다.
// 채팅 메시지처럼 한 번에 끝나는 것은 묶지 않고 바로 서명한다.

export const SIGN_IDLE_MS = 250
export const SIGN_MAX_WAIT_MS = 1000
export const SIGN_MAX_BYTES = 64 * 1024

export interface BatchOptions<T> {
  /** 묶음을 하나로 합친다. Yjs 업데이트는 Y.mergeUpdates */
  merge(items: T[]): T
  size(item: T): number
  /** 합친 것을 서명해 내보낸다 */
  emit(merged: T, count: number): void
  idleMs?: number
  maxWaitMs?: number
  maxBytes?: number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
}

export class Batcher<T> {
  private items: T[] = []
  private bytes = 0
  private idle: unknown
  private cap: unknown
  private readonly idleMs: number
  private readonly maxWaitMs: number
  private readonly maxBytes: number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (t: unknown) => void

  constructor(private readonly o: BatchOptions<T>) {
    this.idleMs = o.idleMs ?? SIGN_IDLE_MS
    this.maxWaitMs = o.maxWaitMs ?? SIGN_MAX_WAIT_MS
    this.maxBytes = o.maxBytes ?? SIGN_MAX_BYTES
    this.setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  }

  get pending(): number {
    return this.items.length
  }

  push(item: T): void {
    this.items.push(item)
    this.bytes += this.o.size(item)
    if (this.bytes >= this.maxBytes) return this.flush()
    this.clearTimer(this.idle)
    this.idle = this.setTimer(() => this.flush(), this.idleMs)
    if (this.items.length === 1) this.cap = this.setTimer(() => this.flush(), this.maxWaitMs)
  }

  flush(): void {
    this.clearTimer(this.idle)
    this.clearTimer(this.cap)
    if (this.items.length === 0) return
    const items = this.items
    this.items = []
    this.bytes = 0
    this.o.emit(items.length === 1 ? items[0] : this.o.merge(items), items.length)
  }
}
