import { describe, expect, it } from 'vitest'
import { merge3, mergeRegions, resolveRegions } from '../src/shared/merge'
import { normalizeNewlines, titleToFileName, toRel, titleOf, folderOf } from '../src/shared/text'

describe('OS 중립 데이터 규칙', () => {
  it('줄바꿈은 LF로 통일한다', () => {
    expect(normalizeNewlines('a\r\nb\rc\n')).toBe('a\nb\nc\n')
  })
  it('Windows 금지 문자를 바꾼다', () => {
    expect(titleToFileName('회의: 3/4 <초안>?')).toBe('회의_ 3_4 _초안__')
    expect(titleToFileName('끝에 점...  ')).toBe('끝에 점')
    expect(titleToFileName('.숨김')).toBe('_숨김')
    expect(titleToFileName('CON')).toBe('CON_')
    expect(titleToFileName('  ')).toBe('')
    expect(titleToFileName('...')).toBe('_')
  })
  it('파일명은 NFC로 정규화한다', () => {
    const nfd = '한글'.normalize('NFD')
    expect(nfd).not.toBe('한글')
    expect(titleToFileName(nfd)).toBe('한글')
    expect(toRel(`폴더\\${nfd}.md`)).toBe('폴더/한글.md')
  })
  it('상대 경로에서 제목과 폴더를 얻는다', () => {
    expect(titleOf('a/b/회의록.md')).toBe('회의록')
    expect(folderOf('a/b/회의록.md')).toBe('a/b')
    expect(folderOf('회의록.md')).toBe('')
  })
})

describe('3자 병합', () => {
  const base = '제목\n\n첫 줄\n둘째 줄\n셋째 줄\n'
  it('서로 다른 곳을 고치면 합친다', () => {
    const ours = base.replace('첫 줄', '첫 줄(앱)')
    const theirs = base.replace('셋째 줄', '셋째 줄(외부)')
    expect(merge3(base, ours, theirs)).toEqual({ clean: true, text: '제목\n\n첫 줄(앱)\n둘째 줄\n셋째 줄(외부)\n' })
  })
  it('한쪽만 바뀌었으면 그쪽을 쓴다', () => {
    expect(merge3(base, base, 'x')).toEqual({ clean: true, text: 'x' })
    expect(merge3(base, 'y', base)).toEqual({ clean: true, text: 'y' })
  })
  it('양쪽이 같은 내용으로 고쳤으면 충돌이 아니다', () => {
    const same = base.replace('둘째 줄', '둘째')
    expect(merge3(base, same, same)).toEqual({ clean: true, text: same })
    const a = same + '앱이 덧붙임\n'
    expect(merge3(base, a, same)).toEqual({ clean: true, text: a })
  })
  it('같은 줄을 다르게 고치면 충돌로 표시한다', () => {
    const r = merge3(base, base.replace('둘째 줄', '둘째 A'), base.replace('둘째 줄', '둘째 B'))
    expect(r.clean).toBe(false)
    if (r.clean) return
    expect(r.conflicts).toBe(1)
    expect(r.text).toBe('제목\n\n첫 줄\n<<<<<<< 앱에서 편집\n둘째 A\n=======\n둘째 B\n>>>>>>> 파일의 변경\n셋째 줄\n')
  })
  it('끝에 줄바꿈이 없어도 충돌 표시가 줄을 깨지 않는다', () => {
    const r = merge3('a', 'b', 'c')
    expect(r.text).toBe('<<<<<<< 앱에서 편집\nb\n=======\nc\n>>>>>>> 파일의 변경\n')
  })
})

describe('충돌한 곳마다 고르기', () => {
  const base = '제목\n\n첫 문단\n\n가운데\n\n끝 문단\n'
  const ours = '제목(앱)\n\n첫 문단 앱\n\n가운데\n\n끝 문단 앱\n'
  const theirs = '제목\n\n첫 문단 파일\n\n가운데\n\n끝 문단 파일\n추가\n'

  it('충돌하지 않은 부분은 합치고, 충돌한 곳만 구간으로 나눈다', () => {
    const regions = mergeRegions(base, ours, theirs)
    expect(regions.filter((r) => r.kind === 'conflict')).toEqual([
      { kind: 'conflict', ours: '첫 문단 앱\n', theirs: '첫 문단 파일\n' },
      { kind: 'conflict', ours: '끝 문단 앱\n', theirs: '끝 문단 파일\n추가\n' },
    ])
    expect(regions[0]).toEqual({ kind: 'same', text: '제목(앱)\n\n' }) // 한쪽만 고친 곳은 이미 반영됨
  })

  it('곳마다 고른 쪽으로 내용을 만든다', () => {
    const regions = mergeRegions(base, ours, theirs)
    expect(resolveRegions(regions, ['ours', 'theirs'])).toBe('제목(앱)\n\n첫 문단 앱\n\n가운데\n\n끝 문단 파일\n추가\n')
    expect(resolveRegions(regions, ['theirs', 'ours'])).toBe('제목(앱)\n\n첫 문단 파일\n\n가운데\n\n끝 문단 앱\n')
    expect(resolveRegions(regions, ['both', 'ours'])).toBe('제목(앱)\n\n첫 문단 앱\n첫 문단 파일\n\n가운데\n\n끝 문단 앱\n')
  })

  it('모두 한쪽으로 고르면 그쪽 내용에 다른 쪽의 충돌 없는 변경이 더해진 것과 같다', () => {
    const regions = mergeRegions('a\nb\nc\n', 'a\nB1\nc\n', 'a\nB2\nc\nd\n')
    expect(resolveRegions(regions, ['ours'])).toBe('a\nB1\nc\nd\n')
    expect(resolveRegions(regions, ['theirs'])).toBe('a\nB2\nc\nd\n')
    // 줄바꿈 없이 끝나는 쪽과 둘 다를 고르면 줄을 나눠 붙인다
    expect(resolveRegions(mergeRegions('x', 'x1', 'x2'), ['both'])).toBe('x1\nx2')
  })
})

import { codeBlockAt } from '../src/shared/codeblock'

describe('커서가 든 코드 블록 찾기', () => {
  const doc = ['# 배포 절차', '', '```sh', 'npm ci', 'npm run build', '```', '', '설명', '', '~~~~python title', 'print("```")', '~~~', '~~~~', '끝'].join('\n')
  const at = (needle: string) => doc.indexOf(needle)

  it('블록 안이나 울타리 줄에 커서가 있으면 내용을 돌려준다', () => {
    expect(codeBlockAt(doc, at('npm run'))).toEqual({ code: 'npm ci\nnpm run build', lang: 'sh' })
    expect(codeBlockAt(doc, at('```sh'))).toEqual({ code: 'npm ci\nnpm run build', lang: 'sh' })
    expect(codeBlockAt(doc, at('```\n\n설명') + 3)).toEqual({ code: 'npm ci\nnpm run build', lang: 'sh' })
  })
  it('블록 밖이면 없다', () => {
    expect(codeBlockAt(doc, at('# 배포'))).toBeUndefined()
    expect(codeBlockAt(doc, at('설명'))).toBeUndefined()
    expect(codeBlockAt(doc, at('끝'))).toBeUndefined()
  })
  it('더 긴 울타리로 닫아야 하고, 안의 다른 울타리는 내용이다', () => {
    expect(codeBlockAt(doc, at('print'))).toEqual({ code: 'print("```")\n~~~', lang: 'python' })
  })
  it('닫히지 않은 블록은 끝까지', () => {
    expect(codeBlockAt('```\nls -la', 6)).toEqual({ code: 'ls -la', lang: '' })
  })
})
