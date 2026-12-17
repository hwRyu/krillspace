import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NameTable } from '../src/main/files/nametable'
import { parseFileQuery } from '../src/main/files/query'

const R = NameTable.rootRef(0)

function sample() {
  const t = new NameTable([join('/', 'home')])
  const docs = t.add(R, '문서', true)
  const box = t.add(docs, 'Box', true)
  t.add(box, '견적 Report.PDF', false)
  t.add(docs, '견적 메모.txt', false)
  t.add(R, '사진.png', false)
  return { t, docs, box }
}
const rel = (paths: string[]) => paths.map((p) => p.slice(join('/', 'home').length + 1).split('\\').join('/')).sort()

describe('빽빽한 이름 표', () => {
  it('낱말·확장자·경로 조건으로 찾고, 대소문자를 가리지 않는다', () => {
    const { t } = sample()
    expect(rel(t.find(parseFileQuery('견적'), 10))).toEqual(['문서/Box/견적 Report.PDF', '문서/견적 메모.txt'].map((p) => p.split('/').join('/')).sort())
    expect(rel(t.find(parseFileQuery('report'), 10))).toEqual(['문서/Box/견적 Report.PDF'])
    expect(rel(t.find(parseFileQuery('ext:pdf'), 10))).toEqual(['문서/Box/견적 Report.PDF'])
    expect(rel(t.find(parseFileQuery('ext:pdf;png'), 10))).toEqual(['문서/Box/견적 Report.PDF', '사진.png'])
    expect(rel(t.find(parseFileQuery('견적 path:box'), 10))).toEqual(['문서/Box/견적 Report.PDF'])
    const q = parseFileQuery('견적')
    q.under = join('/', 'home', '문서', 'Box')
    expect(rel(t.find(q, 10))).toEqual(['문서/Box/견적 Report.PDF'])
    expect(t.find(parseFileQuery('견적'), 1)).toHaveLength(1)
  })

  it('이름 안에서 낱말이 두 번 나와도 한 번만 돌려준다', () => {
    const t = new NameTable(['/r'])
    t.add(R, 'aa aa aa.txt', false)
    expect(t.find(parseFileQuery('aa'), 10)).toHaveLength(1)
  })

  it('지운 폴더 아래도 함께 빠지고, 이름이 같은 항목을 부모로 가려 찾는다', () => {
    const { t, docs, box } = sample()
    expect(t.child(docs, 'Box')).toBe(box)
    expect(t.child(R, 'Box')).toBe(-1)
    t.kill(docs)
    t.settle()
    expect(t.size).toBe(1)
    expect(t.find(parseFileQuery('견적'), 10)).toEqual([])
    expect(t.child(docs, 'Box')).toBe(-1)
  })

  it('지운 것이 많으면 당겨 채워도 경로가 그대로다', () => {
    const t = new NameTable(['/r'])
    const keep = t.add(R, 'keep', true)
    for (let i = 0; i < 30_000; i++) t.add(R, `junk${i}`, false)
    const tail = t.add(keep, '끝.txt', false)
    for (let i = 1; i <= 30_000; i++) t.kill(i)
    t.settle()
    expect(t.size).toBe(2)
    expect(t.find(parseFileQuery('끝'), 5)).toEqual([join('/r', 'keep', '끝.txt')])
    expect(tail).toBeGreaterThan(1)
    expect(t.child(t.child(R, 'keep'), '끝.txt')).toBe(1)
  })
})
