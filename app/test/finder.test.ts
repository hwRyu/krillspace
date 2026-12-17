import { describe, expect, it } from 'vitest'
import { markTerms, pickRows, sortByColumn, sortHits, splitMarks } from '../src/renderer/src/finderList'

describe('파일 찾기 창', () => {
  it('이름에 칠할 낱말은 조건 낱말(ext:, dm:, .pdf 등)을 뺀다', () => {
    expect(markTerms('보고서 "주간 회의" ext:pdf dm:today .hwp 2026')).toEqual(['보고서', '주간 회의', '2026'])
  })
  it('맞은 글자를 조각으로 나눈다(대소문자 무시, 여러 번)', () => {
    expect(splitMarks('Report-2026-report.pdf', ['report'])).toEqual([
      { text: 'Report', hit: true },
      { text: '-2026-', hit: false },
      { text: 'report', hit: true },
      { text: '.pdf', hit: false },
    ])
  })
  it('최근 고친 순·이름 순·큰 것부터로 늘어놓는다', () => {
    const h = [
      { name: 'b10', size: 5, mtime: 1, kind: 'pdf' },
      { name: 'b9', size: 50, mtime: 3, kind: 'pdf' },
      { name: 'a', size: 0, mtime: 2, kind: 'folder' },
    ]
    expect(sortHits(h, 'best').map((x) => x.name)).toEqual(['b10', 'b9', 'a'])
    expect(sortHits(h, 'recent').map((x) => x.name)).toEqual(['b9', 'a', 'b10'])
    expect(sortHits(h, 'name').map((x) => x.name)).toEqual(['a', 'b9', 'b10'])
    expect(sortHits(h, 'size').map((x) => x.name)).toEqual(['b9', 'b10', 'a'])
  })
})

describe('파일 탭의 표', () => {
  const h = (name: string, dir: string, size: number, mtime: number, kind = 'text') => ({ name, dir, size, mtime, kind })
  const rows = [h('b 2.txt', '~/B', 30, 3), h('a 10.txt', '~/A', 10, 1), h('폴더', '~/C', 0, 2, 'folder'), h('a 9.txt', '~/A', 20, 5)]
  it('머리글로 늘어놓는다: 이름은 숫자를 숫자로, 크기에서 폴더는 언제나 아래, 열이 없으면 받은 차례', () => {
    expect(sortByColumn(rows, null, false)).toBe(rows)
    expect(sortByColumn(rows, 'name', false).map((r) => r.name)).toEqual(['a 9.txt', 'a 10.txt', 'b 2.txt', '폴더'])
    expect(sortByColumn(rows, 'size', true).map((r) => r.name)).toEqual(['b 2.txt', 'a 9.txt', 'a 10.txt', '폴더'])
    expect(sortByColumn(rows, 'size', false).map((r) => r.name)).toEqual(['a 10.txt', 'a 9.txt', 'b 2.txt', '폴더'])
    expect(sortByColumn(rows, 'mtime', true).map((r) => r.mtime)).toEqual([5, 3, 2, 1])
    expect(sortByColumn(rows, 'dir', false).map((r) => r.name)).toEqual(['a 9.txt', 'a 10.txt', 'b 2.txt', '폴더'])
  })
  it('여러 개 고르기: 하나, ⌘/Ctrl로 더하고 빼기, Shift로 이어서', () => {
    const ids = ['a', 'b', 'c', 'd', 'e']
    expect([...pickRows(ids, new Set(['a']), 2, 0, 'one')]).toEqual(['c'])
    expect([...pickRows(ids, new Set(['a']), 2, 0, 'toggle')].sort()).toEqual(['a', 'c'])
    expect([...pickRows(ids, new Set(['a', 'c']), 2, 0, 'toggle')]).toEqual(['a'])
    expect([...pickRows(ids, new Set(), 3, 1, 'range')]).toEqual(['b', 'c', 'd'])
    expect([...pickRows(ids, new Set(), 0, 2, 'range')]).toEqual(['a', 'b', 'c'])
  })
})
