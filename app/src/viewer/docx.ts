// Word(.docx): docx-preview가 쪽 모양의 HTML로 그린다.
import { renderAsync } from 'docx-preview'
import type { Render } from './main'

const render: Render = async (data, root) => {
  const styles = document.createElement('div')
  const body = document.createElement('div')
  root.append(styles, body)
  await renderAsync(data, body, styles, {
    inWrapper: true,
    // 그림과 글꼴을 data: 주소로 넣는다(뷰어의 CSP가 그 밖의 주소를 막는다)
    useBase64URL: true,
    renderComments: false,
    renderChanges: false,
    experimental: false,
  })
  return {}
}
export default render
