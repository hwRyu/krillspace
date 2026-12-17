// AI의 답을 덩어리로 나누는 것(shared/mdlite.ts): 표, 목록, 코드, 줄 안의 꾸밈
import { describe, expect, it } from 'vitest'
import { parseInline, parseMd, tableCells } from '../src/shared/mdlite'

describe('parseMd', () => {
  it('표를 머리·맞춤·줄로 나눈다', () => {
    const [b] = parseMd('| 이름 | 수 |\n|:--|--:|\n| 가 | 1 |\n| 나 `a|b` | 2 | 넘침 |\n| 다 |')
    expect(b).toEqual({ t: 'table', head: ['이름', '수'], align: ['left', 'right'], rows: [['가', '1'], ['나 `a|b`', '2'], ['다', '']] })
  })

  it('가르는 줄이 없으면 표가 아니다', () => {
    expect(parseMd('a | b\nc | d')).toEqual([{ t: 'para', text: 'a | b\nc | d' }])
    // 칸 수가 다르면 표로 보지 않는다(문단과 구분선)
    expect(parseMd('a | b\n---').map((x) => x.t)).toEqual(['para', 'hr'])
  })

  it('표 앞뒤의 글은 따로 둔다', () => {
    expect(parseMd('앞 글\n| a | b |\n|---|---|\n| 1 | 2 |\n\n뒤 글').map((x) => x.t)).toEqual(['para', 'table', 'para'])
  })

  it('제목, 구분선, 인용', () => {
    expect(parseMd('## 제목 ##\n\n---\n> 인용\n> 둘째 줄')).toEqual([
      { t: 'heading', level: 2, text: '제목' },
      { t: 'hr' },
      { t: 'quote', blocks: [{ t: 'para', text: '인용\n둘째 줄' }] },
    ])
  })

  it('코드는 안의 글을 그대로 두고, 닫지 않았으면 끝까지 코드다', () => {
    expect(parseMd('```ts\nconst a = 1\n| x | y |\n```\n글')).toEqual([
      { t: 'code', lang: 'ts', text: 'const a = 1\n| x | y |' },
      { t: 'para', text: '글' },
    ])
    expect(parseMd('```\n쓰는 중')).toEqual([{ t: 'code', lang: '', text: '쓰는 중' }])
  })

  it('목록: 안쪽 목록, 번호, 체크', () => {
    const [ul] = parseMd('- 하나\n  - 안쪽\n  - 안쪽 둘\n- 둘\n이어지는 줄')
    expect(ul).toEqual({
      t: 'list',
      ordered: false,
      start: 1,
      items: [
        { text: '하나', blocks: [{ t: 'list', ordered: false, start: 1, items: [{ text: '안쪽', blocks: [] }, { text: '안쪽 둘', blocks: [] }] }] },
        { text: '둘\n이어지는 줄', blocks: [] },
      ],
    })
    const [ol] = parseMd('3. 셋\n4. 넷')
    expect(ol).toMatchObject({ t: 'list', ordered: true, start: 3 })
    const [task] = parseMd('- [x] 끝남\n- [ ] 남음')
    expect(task).toMatchObject({ items: [{ text: '끝남', checked: true }, { text: '남음', checked: false }] })
  })

  it('항목 사이에 빈 줄이 있어도 한 목록이고, 목록 뒤의 글은 문단이다', () => {
    const out = parseMd('1. 가\n\n2. 나\n\n끝')
    expect(out.map((x) => x.t)).toEqual(['list', 'para'])
    expect(out[0]).toMatchObject({ items: [{ text: '가' }, { text: '나' }] })
  })

  it('번호 목록과 글머리 목록은 따로다', () => {
    expect(parseMd('- 가\n1. 나').map((x) => x.t)).toEqual(['list', 'list'])
  })

  it('굵은 글로 시작하는 줄은 목록이 아니다', () => {
    expect(parseMd('**결론** 입니다')).toEqual([{ t: 'para', text: '**결론** 입니다' }])
  })
})

describe('parseInline', () => {
  it('코드, 굵게, 기울임, 취소, 링크', () => {
    expect(parseInline('가 `a*b` **굵게 *안*** ~~뺌~~ [노트](krillspace://note/1)')).toEqual([
      { t: 'text', v: '가 ' },
      { t: 'code', v: 'a*b' },
      { t: 'text', v: ' ' },
      { t: 'strong', c: [{ t: 'text', v: '굵게 ' }, { t: 'em', c: [{ t: 'text', v: '안' }] }] },
      { t: 'text', v: ' ' },
      { t: 'del', c: [{ t: 'text', v: '뺌' }] },
      { t: 'text', v: ' ' },
      { t: 'link', href: 'krillspace://note/1', c: [{ t: 'text', v: '노트' }] },
    ])
  })

  it('곱셈표와 밑줄 이름은 꾸밈이 아니다', () => {
    expect(parseInline('2 * 3 * 4 그리고 snake_case_name')).toEqual([{ t: 'text', v: '2 * 3 * 4 그리고 snake_case_name' }])
  })

  it('태그는 글자 그대로 둔다', () => {
    expect(parseInline('<img src=x onerror=alert(1)>')).toEqual([{ t: 'text', v: '<img src=x onerror=alert(1)>' }])
  })

  it('역슬래시로 표시를 글자로', () => {
    expect(parseInline('\\*별\\*')).toEqual([{ t: 'text', v: '*별*' }])
  })
})

describe('tableCells', () => {
  it('앞뒤 세로줄을 떼고, \\| 는 글자다', () => {
    expect(tableCells('| a \\| b | c |')).toEqual(['a | b', 'c'])
  })
})
