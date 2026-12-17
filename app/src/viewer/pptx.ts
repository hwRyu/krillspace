// PowerPoint(.pptx): pptx-preview가 슬라이드를 차례로 그린다.
import { init } from 'pptx-preview'
import type { Render } from './main'

const render: Render = async (data, root) => {
  const width = Math.max(320, Math.min(root.clientWidth - 32, 1100))
  const viewer = init(root, { width, height: Math.round((width * 9) / 16), mode: 'list' })
  await viewer.preview(data)
  return {}
}
export default render
