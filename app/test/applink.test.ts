// AI의 답 속에 그냥 적힌 앱 링크 찾기(shared/applink.ts)
import { describe, expect, it } from 'vitest'
import { findAppLinks, splitAppLinks } from '../src/shared/applink'

const N = 'krillspace://note/n2ba58e97d3daa45a'

describe('글 속의 앱 링크', () => {
  it('바로 뒤에 붙은 조사와 문장 부호는 주소에 넣지 않는다', () => {
    expect(splitAppLinks(`자세한 내용은 ${N}에 있습니다.`)).toEqual(['자세한 내용은 ', N, '에 있습니다.'])
    for (const tail of ['입니다', '.', ',', '!', '。', ')', '`', '"', '...', '.그리고', '/', '~', ' 끝', '']) expect(findAppLinks(N + tail), tail).toEqual([N])
  })
  it('아이디에 쓰는 기호는 그대로 둔다', () => {
    const links = ['krillspace://wsnote/0a~1b', 'krillspace://event/google~1797552000000~abc%3D%3D_x.y', 'krillspace://plugin/jira/issue/KEY-1%2F2', 'krillspace://file/f_a-b']
    for (const l of links) expect(findAppLinks(`${l}를 보세요`)).toEqual([l])
  })
  it('같은 링크는 하나로 세고, 앱 링크가 아니면 그대로 둔다', () => {
    expect(findAppLinks(`${N}와 ${N}, https://example.com/a`)).toEqual([N])
    expect(splitAppLinks('https://example.com/가')).toEqual(['https://example.com/가'])
  })
})
