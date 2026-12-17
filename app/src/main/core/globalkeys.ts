// 전역 단축키: 앱이 뒤에 있어도 듣는 단축키를 OS에 걸고 푼다.
// 무엇을 걸지는 설정이 정하고(settings.ts의 globalPlan: 단축키 표의 기본값과 사용자가 단축키마다 바꾼 것), 여기는 달라진 것만 다시 건다.
// 다른 프로그램이 이미 쓰는 키는 걸지 못한다(CORE-0018). 설정 창이 그 단축키 옆에 알린다.
// 로그에는 단축키의 ID만 남긴다(키 조합은 남기지 않음).

import type { ModuleLogger } from './log'

export interface GlobalKeysDeps {
  /** OS에 건다. 걸지 못하면 거짓 */
  register(key: string, run: () => void): boolean
  unregister(key: string): void
  log: ModuleLogger
}

export class GlobalKeys {
  /** 지금 걸려 있는 것(id → 키) */
  private bound = new Map<string, string>()
  /** 걸지 못한 것 */
  private bad = new Set<string>()
  private stopped = false

  /** run: 그 단축키가 눌렸을 때 */
  constructor(private d: GlobalKeysDeps, private run: (id: string) => void) {}

  /** 걸 것들을 (다시) 정한다. 빠진 것과 키가 바뀐 것은 풀고, 아직 걸리지 않은 것을 건다(앞서 못 건 것도 다시 해 본다) */
  apply(want: { id: string; key: string }[]): void {
    if (this.stopped) return
    const next = new Map(want.map((w) => [w.id, w.key]))
    // 먼저 모두 푼 뒤에 건다(두 단축키가 키를 맞바꾼 때)
    for (const [id, key] of [...this.bound]) {
      if (next.get(id) === key) continue
      this.d.unregister(key)
      this.bound.delete(id)
    }
    this.bad = new Set()
    for (const [id, key] of next) {
      if (this.bound.has(id)) continue
      let done = false
      try {
        done = this.d.register(key, () => this.run(id))
      } catch {
        // 표기가 틀리면 Electron이 던진다. 걸지 못한 것으로 알린다
        done = false
      }
      if (done) this.bound.set(id, key)
      else {
        this.bad.add(id)
        this.d.log.warn('quick.shortcut.failed', { code: 'CORE-0018', shortcut: id })
      }
    }
  }

  /** 걸지 못한 단축키의 ID(다른 프로그램이 쓰는 키) */
  failed(): string[] {
    return [...this.bad]
  }

  /** 지금 OS에 걸려 있는가 */
  has(id: string): boolean {
    return this.bound.has(id)
  }

  /** 앱을 끌 때: 모두 풀고 다시 걸지 않는다 */
  dispose(): void {
    this.stopped = true
    for (const key of this.bound.values()) this.d.unregister(key)
    this.bound.clear()
    this.bad.clear()
  }
}
