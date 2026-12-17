import { describe, expect, it } from 'vitest'
import * as nav from '../src/renderer/src/filesNav'
import { clearFilesSearch, goFolder, setFilesFilter, setFilesPane, setFilesQuery } from '../src/renderer/src/filesNav'

describe('파일 탭의 칸마다 검색', () => {
  it('검색어·거르기는 지금 칸에만 들고, 칸을 바꾸면 그 칸의 검색어가 보인다', () => {
    setFilesPane(0)
    setFilesQuery('견적')
    setFilesFilter({ kind: 'doc' })
    setFilesPane(1)
    expect(nav.filesNavState().query).toBe('')
    setFilesQuery('사과')
    expect(nav.filesNavState().searches.slice(0, 2)).toEqual([
      { q: '견적', kind: 'doc', date: '', size: '' },
      { q: '사과', kind: '', date: '', size: '' },
    ])
    setFilesPane(0)
    expect(nav.filesNavState().query).toBe('견적')
  })
  it('돌아가기는 그 칸의 검색만 끝내고, 왼쪽 목록의 폴더는 지금 칸의 검색을 끝낸다', () => {
    clearFilesSearch(1)
    expect(nav.filesNavState().searches[1].q).toBe('')
    expect(nav.filesNavState().query).toBe('견적')
    goFolder('dir-1')
    expect(nav.filesNavState().searches[0]).toEqual({ q: '', kind: '', date: '', size: '' })
    expect(nav.filesNavState().query).toBe('')
    expect(nav.filesNavState().go?.id).toBe('dir-1')
  })
})
