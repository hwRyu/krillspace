// AI에게 가는 페이지의 글 줄이기(web/brief.ts): 긴 페이지는 나눠 주고, 조작 뒤에는 바뀐 줄만 준다.
import { describe, expect, it } from 'vitest'
import { actText, changedLines, findLines, shortLine, VIEW_MAX, viewText } from '../src/main/web/brief'

const page = (text: string) => ({ url: 'https://a.example.com/list', title: '목록', text })
const rows = Array.from({ length: 60 }, (_, i) => `[${i + 1}] link "요청 ${i + 1}" | 접수`)

describe('AI에게 줄 페이지의 글', () => {
  it('긴 페이지는 줄 끝에서 자르고, from으로 빠짐없이 이어 본다', () => {
    const text = Array.from({ length: 1500 }, (_, i) => `${i} 줄의 글입니다`).join('\n')
    let from = 0
    let got = ''
    for (let i = 0; i < 10; i++) {
      const body = viewText(page(text), { from }).split('\n---\n')[1]!
      const more = /\n\((\d+) more characters\. web_view with from: (\d+), or query\)$/.exec(body)
      got += more ? body.slice(0, more.index) : body
      if (!more) break
      expect(body.length).toBeLessThan(VIEW_MAX + 100)
      from = Number(more[2])
      got += '\n'
    }
    expect(got).toBe(text)
  })

  it('query면 그 말이 든 줄과 앞뒤만', () => {
    expect(findLines(rows.join('\n'), '요청 30"').split('\n')).toEqual(rows.slice(27, 32))
    expect(viewText(page(rows.join('\n')), { query: '없는 말' })).toContain('(no line has that text)')
  })

  it('query의 답이 길면 긴 줄은 그 말이 나온 곳의 앞뒤만 준다. 짧으면 그대로 준다', () => {
    const para = `시작 ${'앞글 '.repeat(200)}물 12% ${'뒷글 '.repeat(200)}끝`
    expect(viewText(page(para), { query: '물 12' })).toContain(para)
    const many = viewText(page([para, '짧은 줄', para, '다른 줄', para].join('\n')), { query: '물 12' })
    expect(many.length).toBeLessThan(1200)
    expect(many.match(/물 12%/g)).toHaveLength(3)
    expect(many).toContain('짧은 줄')
    expect(many).toContain('Long lines are shortened')
    // 그 말이 줄의 처음이나 끝에 있어도 빠지지 않고, 가까운 것끼리는 이어 준다
    expect(shortLine(`물 ${'글 '.repeat(300)}물`, '물')).toMatch(/^물 .*… ….*물$/)
    expect(shortLine(`물 물 ${'글 '.repeat(300)}`, '물').match(/…/g)).toHaveLength(1)
    expect(shortLine(`물 ${'가'.repeat(500)}`, '물').startsWith('물')).toBe(true)
  })
  it('조작 뒤에는 바뀐 줄만: 같은 글의 줄이 여럿이어도 수를 센다', () => {
    const before = ['# 목록', ...rows, '확인', '확인'].join('\n')
    const after = ['# 목록', ...rows.map((r, i) => (i === 4 ? r.replace('접수', '완료') : r)), '저장됨', '확인'].join('\n')
    const t = actText({ done: 1, page: page(after) }, 2, before)
    expect(t).toContain('done: 1/2')
    expect(t).toContain('+ [5] link "요청 5" | 완료')
    expect(t).toContain('+ 저장됨')
    expect(t).toContain('- 확인')
    expect(t).not.toContain('요청 30')
    expect(t.length).toBeLessThan(500)
    expect(actText({ done: 1, page: page(after) }, 1, after)).toContain('(nothing changed on the page)')
  })

  it('다른 페이지로 갔거나 처음 보는 것이면 그 페이지를 준다. 허락받지 않은 사이트면 글이 없다', () => {
    const other = Array.from({ length: 40 }, (_, i) => `다른 페이지의 줄 ${i}입니다`).join('\n')
    expect(changedLines(rows.join('\n'), other)).toBeUndefined()
    expect(actText({ done: 1, page: page(other) }, 1, rows.join('\n'))).toContain('다른 페이지의 줄 39')
    expect(actText({ done: 1, page: page(other) }, 1, undefined)).toContain('다른 페이지의 줄 39')
    const moved = actText({ done: 1, stopped: { step: 1, code: 'WEB-0003', reason: 'moved' }, page: { url: 'https://b.example.com/', title: '', text: '' } }, 1, rows.join('\n'))
    expect(moved).toBe('done: 1/1\nstopped at step 1: WEB-0003 moved\nurl: https://b.example.com/')
  })
})
