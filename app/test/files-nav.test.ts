import { describe, expect, it } from 'vitest'
import { clearFilesSearch, filesNavState, goFolder, searchOf, setFilesFilter, setFilesQuery, setFilesTab } from '../src/renderer/src/filesNav'

describe('파일 탭 탐색기의 탭마다 검색', () => {
  it('검색어·거르기는 그 탭에만 들고, 지금 탭을 바꾸면 그 탭의 검색어가 보인다', () => {
    setFilesTab('a')
    setFilesQuery('견적')
    setFilesFilter({ kind: 'doc' })
    setFilesTab('b')
    expect(filesNavState().query).toBe('')
    setFilesQuery('사과')
    // 지금 탭이 아닌 탭도 키로 바꾼다(칸 안의 거르기 줄)
    setFilesFilter({ size: 'big' }, 'a')
    expect(searchOf(filesNavState().searches, 'a')).toEqual({ q: '견적', kind: 'doc', date: '', size: 'big' })
    expect(searchOf(filesNavState().searches, 'b')).toEqual({ q: '사과', kind: '', date: '', size: '' })
    expect(searchOf(filesNavState().searches, 'c')).toEqual({ q: '', kind: '', date: '', size: '' })
    setFilesTab('a')
    expect(filesNavState().query).toBe('견적')
  })
  it('돌아가기·탭 닫기는 그 탭의 검색만 지우고, 왼쪽 목록의 폴더는 지금 탭의 검색을 끝낸다', () => {
    clearFilesSearch('b')
    expect(filesNavState().searches['b']).toBeUndefined()
    expect(filesNavState().query).toBe('견적')
    goFolder('dir-1')
    expect(filesNavState().searches['a']).toBeUndefined()
    expect(filesNavState().query).toBe('')
    expect(filesNavState().go?.id).toBe('dir-1')
  })
})
