// 한글(.hwp, .hwpx): rhwp(WASM)가 쪽마다 SVG로 그린다.
import init, { HwpDocument } from '@rhwp/core'
import wasmUrl from '@rhwp/core/rhwp_bg.wasm?url'
import { t } from '../shared/i18n'
import type { Render } from './main'

/** 한 번에 그리는 쪽 수의 한도 */
const MAX_PAGES = 100

// rhwp는 글자 폭을 이 함수로 묻는다(줄 나눔 계산). WASM에는 글꼴이 없어서 브라우저의 캔버스로 잰다
let ctx: CanvasRenderingContext2D | null = null
let lastFont = ''
;(globalThis as unknown as { measureTextWidth: (font: string, text: string) => number }).measureTextWidth = (font, text) => {
  ctx ??= document.createElement('canvas').getContext('2d')
  if (!ctx) return text.length * 8
  if (font !== lastFont) {
    ctx.font = font
    lastFont = font
  }
  return ctx.measureText(text).width
}

const render: Render = async (data, root) => {
  await init({ module_or_path: wasmUrl })
  const doc = new HwpDocument(new Uint8Array(data))
  try {
    const total = doc.pageCount()
    const count = Math.min(total, MAX_PAGES)
    for (let i = 0; i < count; i++) {
      const page = document.createElement('div')
      page.className = 'hwp-page'
      // SVG 글자를 그대로 넣는다. 이 프레임의 CSP가 스크립트와 바깥 주소를 막는다
      page.innerHTML = doc.renderPageSvg(i)
      root.append(page)
      // 긴 문서를 그리는 동안 화면이 멈추지 않게 틈을 준다
      if (i % 4 === 3) await new Promise((r) => setTimeout(r))
    }
    return { note: total > count ? t('Showing only the first {count} of {total} pages.', { count, total }) : undefined }
  } finally {
    doc.free()
  }
}
export default render
