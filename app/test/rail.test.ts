import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadRail, orderRail, saveRail } from '../src/renderer/src/RailEdit'

describe('왼쪽 아이콘 줄의 차례', () => {
  const items = ['work', 'chat', 'notes', 'calendar', 'app:db'].map((id) => ({ id }))
  it('정한 차례대로 놓고, 차례에 없는 탭(새로 깐 플러그인 등)은 기본 자리 차례로 뒤에 붙는다', () => {
    expect(orderRail(items, ['notes', 'work']).map((x) => x.id)).toEqual(['notes', 'work', 'chat', 'calendar', 'app:db'])
    expect(orderRail(items, []).map((x) => x.id)).toEqual(['work', 'chat', 'notes', 'calendar', 'app:db'])
    // 지운 플러그인의 ID가 차례에 남아 있어도 문제없다
    expect(orderRail(items, ['app:gone', 'app:db', 'calendar']).map((x) => x.id)).toEqual(['app:db', 'calendar', 'work', 'chat', 'notes'])
  })
})

describe('메뉴의 기본값(파일도 보이고 아이콘 아래에 이름도 보임)', () => {
  const store = new Map<string, string>()
  const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
  const fresh = { order: [], labels: true, hidden: [] }
  afterEach(() => (store.clear(), vi.unstubAllGlobals()))
  it('처음과, 예전 기본값 그대로 저장된 것은 새 기본값으로 연다', () => {
    vi.stubGlobal('localStorage', fake)
    expect(loadRail()).toEqual(fresh)
    store.set('krillspace.rail', JSON.stringify({ order: [], labels: false, hidden: ['files'] }))
    expect(loadRail()).toEqual(fresh)
    store.set('krillspace.rail', '깨진 값')
    expect(loadRail()).toEqual(fresh)
  })
  it('예전에 하나라도 바꿔 둔 것은 그대로 둔다', () => {
    vi.stubGlobal('localStorage', fake)
    for (const v of [{ order: ['notes'], labels: false, hidden: ['files'] }, { order: [], labels: true, hidden: ['files'] }, { order: [], labels: false, hidden: ['calendar', 'files'] }, { order: [], labels: false, hidden: [] }]) {
      store.set('krillspace.rail', JSON.stringify(v))
      expect(loadRail()).toEqual(v)
    }
  })
  it('새 판에서 파일을 숨기고 이름을 끄면 다음에도 그대로다', () => {
    vi.stubGlobal('localStorage', fake)
    const mine = { order: [], labels: false, hidden: ['files'] }
    saveRail(mine)
    expect(loadRail()).toEqual(mine)
  })
})
