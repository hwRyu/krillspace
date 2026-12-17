// 이벤트: 새 메시지, 파일 변경, 작업 종료 같은 사건을 알린다. 자동화와 알림이 이것을 듣는다.

import type { AppEvent, AppEventName } from '../../shared/api'

type Handler<N extends AppEventName> = (e: Extract<AppEvent, { name: N }>) => void

export class EventBus {
  private readonly all = new Set<(e: AppEvent) => void>()
  private readonly byName = new Map<AppEventName, Set<(e: AppEvent) => void>>()

  emit(e: AppEvent): void {
    for (const h of this.byName.get(e.name) ?? []) h(e)
    for (const h of this.all) h(e)
  }

  on<N extends AppEventName>(name: N, fn: Handler<N>): () => void {
    let set = this.byName.get(name)
    if (!set) this.byName.set(name, (set = new Set()))
    const h = fn as (e: AppEvent) => void
    set.add(h)
    return () => set.delete(h)
  }

  /** 모든 이벤트를 듣는다(화면으로 전달할 때 쓴다). */
  onAny(fn: (e: AppEvent) => void): () => void {
    this.all.add(fn)
    return () => this.all.delete(fn)
  }
}
