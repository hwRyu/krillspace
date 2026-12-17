import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imageData, noteHtml, savePdf } from '../src/main/notes/pdf'

const none = { image: () => undefined }

describe('노트를 PDF용 HTML로', () => {
  it('제목·강조·목록·할 일·표·코드·인용을 그린다', () => {
    const md = ['# 공정', '', '본문 **굵게** *기울임* ~~취소~~ `코드`', '', '- 하나', '  - 둘', '- [x] 끝낸 일', '- [ ] 할 일', '', '3. 셋째', '', '> 인용', '', '```js', 'let a = 1 < 2', '```', '', '| 이름 | 값 |', '|:--|--:|', '| 가 | 1 |', '', '---'].join('\n')
    const { html } = noteHtml('공정', md, none)
    expect(html).toContain('<h1>공정</h1>')
    expect(html.match(/<h1>/g)).toHaveLength(1) // 본문이 제목으로 시작하면 노트 제목을 더하지 않는다
    expect(html).toContain('<strong>굵게</strong> <em>기울임</em> <del>취소</del> <code>코드</code>')
    expect(html).toContain('<ul><li><p>하나</p><ul><li><p>둘</p></li></ul></li>')
    expect(html).toContain('<li class="task"><span class="box">☑</span>  끝낸 일</li>')
    expect(html).toContain('☐')
    expect(html).toContain('<ol start="3">')
    expect(html).toContain('<blockquote><p>인용</p></blockquote>')
    expect(html).toContain('<pre><code>let a = 1 &lt; 2</code></pre>')
    expect(html).toContain('<th style="text-align:left">이름</th><th style="text-align:right">값</th>')
    expect(html).toContain('<hr>')
  })

  it('HTML 태그는 글자로, 바깥 그림은 넣지 않고, 링크는 웹 주소만 링크로', () => {
    const md = '<script>alert(1)</script>\n\n<b>굵게</b> [웹](https://example.com) [노트](다른.md) ![밖](https://x.com/a.png) ![안](그림.png)'
    const { html, images } = noteHtml('메모', md, { image: (src) => (src === '그림.png' ? 'data:image/png;base64,AAAA' : undefined) })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('&lt;b&gt;굵게&lt;/b&gt;')
    expect(html).toContain('<a href="https://example.com">웹</a>')
    expect(html).toContain('<span class="link">노트</span>')
    expect(html).toContain('<span class="img-missing">[밖]</span>')
    expect(html).toContain('<img src="data:image/png;base64,AAAA" alt="안">')
    expect(images).toBe(1)
    // 제목으로 시작하지 않으면 노트 제목을 맨 위에
    expect(html).toContain('<body><h1>메모</h1>')
    expect(html).toContain("default-src 'none'; img-src data:")
  })
})

describe('PDF 저장', () => {
  it('쓸 수 없는 자리면 NOTE-0016(write)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pdf-'))
    expect(() => savePdf(join(dir, '없는 폴더', 'a.pdf'), new Uint8Array([1]))).toThrow(expect.objectContaining({ code: 'NOTE-0016' }))
  })
  it('그림 종류만 data: 주소로', () => {
    expect(imageData('a.PNG', new Uint8Array([1, 2]))).toBe('data:image/png;base64,AQI=')
    expect(imageData('a.exe', new Uint8Array([1]))).toBeUndefined()
  })
})

describe('노트 제목', () => {
  it('첫 줄이 제목과 같으면 두 번 쓰지 않는다', () => {
    const { html } = noteHtml('그림과 링크', '그림과 링크\n\n본문', none)
    expect(html.match(/그림과 링크/g)).toHaveLength(2) // <title>과 <h1>
    expect(html).toContain('<h1>그림과 링크</h1>\n<p>본문</p>')
  })
})
