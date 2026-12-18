// PDF: pdf.js로 쪽마다 canvas에 그린다. 보이는 쪽과 그 가까이만 그려서 첫 쪽이 금방 보인다.
// Chromium에 든 PDF 뷰어는 열 때마다 띄우는 데 오래 걸리고, 가렸다가(다른 탭) 보이면 다시 읽는다.
// canvas는 가려져도 그대로 남는다.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import legacyWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { t } from '../shared/i18n'
import type { RenderResult } from './main'

/** 미리보기에서 그리는 쪽 수의 한도(넘으면 아래에 알린다) */
const MAX_PAGES = 1000
/** 화면에서 이만큼 떨어진 쪽까지 미리 그린다 */
const AHEAD = '1200px'
const GAP = 16

export default async function render(data: ArrayBuffer, root: HTMLElement): Promise<RenderResult> {
  // 폰의 브라우저는 오래된 것일 수 있어 호환판을 쓴다
  const phone = document.body.dataset['phone'] === '1'
  const pdfjs = phone ? await import('pdfjs-dist/legacy/build/pdf.mjs') : await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = phone ? legacyWorkerUrl : workerUrl
  const base = new URL('./pdfjs/', location.href).href
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    // PDF 안의 스크립트와 양식(XFA)은 돌리지 않는다. 보기만 한다
    enableXfa: false,
    stopAtErrors: false,
  })
  const doc = await task.promise
  const count = Math.min(doc.numPages, MAX_PAGES)
  const first = await doc.getPage(1)
  const unit = first.getViewport({ scale: 1 })
  const list = document.createElement('div')
  list.className = 'pdf-pages'
  root.append(list)

  // 쪽 너비: 칸 너비에 맞추되 원래 크기의 1.6배를 넘지 않는다
  const scaleFor = (w: number): number => Math.min((Math.max(root.clientWidth, 320) - GAP * 2) / w, 1.6)
  const pages: HTMLDivElement[] = []
  for (let i = 1; i <= count; i++) {
    const box = document.createElement('div')
    box.className = 'pdf-page'
    box.dataset['page'] = String(i)
    const s = scaleFor(unit.width)
    // 모르는 쪽은 첫 쪽의 비율로 자리만 잡아 두고, 그릴 때 맞춘다
    box.style.width = `${Math.round(unit.width * s)}px`
    box.style.height = `${Math.round(unit.height * s)}px`
    list.append(box)
    pages.push(box)
  }

  // 폰은 canvas에 쓸 수 있는 메모리가 적다: 멀리 지나간 쪽은 지우고 돌아오면 다시 그린다
  const frugal = phone
  const near = new Set<number>([1])
  const drawn = new Set<number>()
  const drop = (i: number) => {
    if (!frugal || near.has(i)) return
    const c = pages[i - 1]!.querySelector('canvas')
    if (!c) return
    c.width = c.height = 0
    c.remove()
    drawn.delete(i)
  }
  const draw = async (i: number): Promise<void> => {
    if (drawn.has(i)) return
    drawn.add(i)
    const page = i === 1 ? first : await doc.getPage(i)
    const view = page.getViewport({ scale: scaleFor(page.getViewport({ scale: 1 }).width) })
    const ratio = frugal ? Math.min(window.devicePixelRatio || 1, 2) : window.devicePixelRatio || 1
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(view.width * ratio)
    canvas.height = Math.floor(view.height * ratio)
    const box = pages[i - 1]!
    box.style.width = `${Math.round(view.width)}px`
    box.style.height = `${Math.round(view.height)}px`
    await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport: view, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] }).promise
    box.replaceChildren(canvas)
    page.cleanup()
    drop(i)
  }

  // 첫 쪽은 바로 그린 뒤 알린다(그 전까지 "불러오는 중")
  await draw(1)
  const seen = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const i = Number((e.target as HTMLElement).dataset['page'])
        if (e.isIntersecting) {
          near.add(i)
          void draw(i).catch(() => undefined)
        } else {
          near.delete(i)
          drop(i)
        }
      }
    },
    { root, rootMargin: AHEAD },
  )
  for (const p of pages) seen.observe(p)
  return doc.numPages > count ? { note: t('Showing only the first {count} of {total} pages.', { count, total: doc.numPages }) } : {}
}
