import { afterEach, describe, expect, it, vi } from 'vitest'
import { FILES_MOVED_KEY, loadRail, orderRail } from '../src/renderer/src/RailEdit'

describe('왼쪽 아이콘 줄의 차례', () => {
  const items = ['work', 'chat', 'notes', 'calendar', 'app:db'].map((id) => ({ id }))
  it('정한 차례대로 놓고, 차례에 없는 탭(새로 깐 플러그인 등)은 기본 자리 차례로 뒤에 붙는다', () => {
    expect(orderRail(items, ['notes', 'work']).map((x) => x.id)).toEqual(['notes', 'work', 'chat', 'calendar', 'app:db'])
    expect(orderRail(items, []).map((x) => x.id)).toEqual(['work', 'chat', 'notes', 'calendar', 'app:db'])
    // 지운 플러그인의 ID가 차례에 남아 있어도 문제없다
    expect(orderRail(items, ['app:gone', 'app:db', 'calendar']).map((x) => x.id)).toEqual(['app:db', 'calendar', 'work', 'chat', 'notes'])
  })
})

describe('파일 메뉴(메뉴 편집에서 숨김이 기본)', () => {
  const store = new Map<string, string>()
  const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
  afterEach(() => (store.clear(), vi.unstubAllGlobals()))
  it('처음과 예전 저장값에서는 파일을 숨기고, 옮겨 온 뒤에는 고른 대로 둔다', () => {
    vi.stubGlobal('localStorage', fake)
    expect(loadRail().hidden).toEqual(['files'])
    // 파일 메뉴가 생기기 전에 저장한 값: 예전처럼 숨긴 채로
    store.set('krillspace.rail', JSON.stringify({ order: ['notes'], labels: true, hidden: ['calendar'] }))
    expect(loadRail()).toEqual({ order: ['notes'], labels: true, hidden: ['calendar', 'files'] })
    // 옮겨 온 뒤 사용자가 숨김을 풀었으면 그대로 보인다
    store.set(FILES_MOVED_KEY, '1')
    expect(loadRail().hidden).toEqual(['calendar'])
  })
})
