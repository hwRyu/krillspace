import { describe, expect, it } from 'vitest'
import { orderRail } from '../src/renderer/src/RailEdit'

describe('왼쪽 아이콘 줄의 차례', () => {
  const items = ['work', 'chat', 'notes', 'calendar', 'app:db'].map((id) => ({ id }))
  it('정한 차례대로 놓고, 차례에 없는 탭(새로 깐 플러그인 등)은 기본 자리 차례로 뒤에 붙는다', () => {
    expect(orderRail(items, ['notes', 'work']).map((x) => x.id)).toEqual(['notes', 'work', 'chat', 'calendar', 'app:db'])
    expect(orderRail(items, []).map((x) => x.id)).toEqual(['work', 'chat', 'notes', 'calendar', 'app:db'])
    // 지운 플러그인의 ID가 차례에 남아 있어도 문제없다
    expect(orderRail(items, ['app:gone', 'app:db', 'calendar']).map((x) => x.id)).toEqual(['app:db', 'calendar', 'work', 'chat', 'notes'])
  })
})
