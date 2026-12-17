// 문서의 글 뽑기. 메인이 띄운 숨은 창(src/main/files/extract.ts)에서 돈다.
//
// 문서 뷰어와 같은 격리를 받는다: 같은 CSP(미리보기 주소 말고는 요청을 보낼 수 없음), sandbox, Node 없음.
// 다른 점은 화면에 그리지 않고, 프리로드(src/preload/extract.ts)가 연 krillspaceExtract.done 하나로 결과를 메인에 넘기는 것이다.
// 메인은 받은 글의 모양과 길이를 다시 확인한다(이 창이 잘못 동작해도 믿지 않는다).

import { unzipSync, strFromU8 } from 'fflate'
import type { TextKind, ViewerStage } from '../shared/api'
import { docxText, type Extracted, joinCapped, MAX_EXTRACT_CHARS, slideNames, slideText, tidy } from './doctext'

export type ExtractReply = ({ ok: true } & Extracted) | { ok: false; stage: ViewerStage }

declare global {
  interface Window {
    krillspaceExtract?: { done(reply: ExtractReply): void }
  }
}

/** 시트 하나에서 읽는 한도 */
const MAX_ROWS = 5000

/** 압축 안에서 읽을 파일만 푼다(모든 그림을 메모리에 풀지 않게) */
function unzip(data: ArrayBuffer, want: (name: string) => boolean): Record<string, string> {
  const files = unzipSync(new Uint8Array(data), { filter: (f) => want(f.name) })
  return Object.fromEntries(Object.entries(files).map(([n, b]) => [n, strFromU8(b)]))
}

/** 종류마다 라이브러리를 불러와(engine 단계) 해석하는 함수를 돌려준다(parse 단계) */
/** PDF에서 읽는 쪽 수의 한도 */
const MAX_PAGES = 2000

type ParseAsync = (data: ArrayBuffer) => Extracted | Promise<Extracted>
const engines: Record<TextKind, () => Promise<ParseAsync>> = {
  pdf: async () => {
    const pdfjs = await import('pdfjs-dist')
    const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
    return async (data) => {
      // 글꼴·그림을 바깥에서 받지 않는다(뷰어의 CSP도 막는다). 글만 읽는다
      const task = pdfjs.getDocument({ data: new Uint8Array(data), disableFontFace: true, useSystemFonts: false, stopAtErrors: false, enableXfa: false })
      const doc = await task.promise
      try {
        const pages: string[] = []
        let size = 0
        const count = Math.min(doc.numPages, MAX_PAGES)
        for (let i = 1; i <= count && size < MAX_EXTRACT_CHARS; i++) {
          const page = await doc.getPage(i)
          const content = await page.getTextContent()
          const lines: string[] = []
          let line = ''
          for (const item of content.items) {
            if (!('str' in item)) continue
            line += item.str
            if (item.hasEOL) {
              lines.push(line)
              line = ''
            }
          }
          if (line) lines.push(line)
          const text = `## ${i}\n${tidy(lines.join('\n'))}`
          pages.push(text)
          size += text.length
          page.cleanup()
        }
        const { text, cut } = joinCapped(pages)
        return { text, cut: cut || count < doc.numPages, parts: doc.numPages }
      } finally {
        void task.destroy()
      }
    }
  },
  docx: async () => (data) => {
    const files = unzip(data, (n) => n === 'word/document.xml')
    const xml = files['word/document.xml']
    if (xml === undefined) throw new Error('no document')
    const { text, cut } = joinCapped([docxText(xml)])
    return { text, cut }
  },
  pptx: async () => (data) => {
    const files = unzip(data, (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    const names = slideNames(Object.keys(files))
    const { text, cut } = joinCapped(names.map((n, i) => `## ${i + 1}\n${slideText(files[n])}`))
    return { text, cut, parts: names.length }
  },
  sheet: async () => {
    const { read, utils } = await import('xlsx')
    return (data) => {
      const wb = read(data, { type: 'array', sheetRows: MAX_ROWS, cellFormula: false, cellHTML: false, cellStyles: false })
      let rowsCut = false
      const parts = wb.SheetNames.map((name) => {
        const ws = wb.Sheets[name]
        if (ws['!fullref'] && ws['!fullref'] !== ws['!ref']) rowsCut = true
        return `## ${name}\n${tidy(utils.sheet_to_csv(ws, { blankrows: false }))}`
      })
      const { text, cut } = joinCapped(parts)
      return { text, cut: cut || rowsCut, parts: wb.SheetNames.length }
    }
  },
  hwp: async () => {
    const { default: init, HwpDocument } = await import('@rhwp/core')
    const { default: wasmUrl } = await import('@rhwp/core/rhwp_bg.wasm?url')
    await init({ module_or_path: wasmUrl })
    return (data) => {
      const doc = new HwpDocument(new Uint8Array(data))
      try {
        // 문서 전체의 글(한/글의 "글 파일로 저장"과 같은 것). JSON 글자열로 온다
        const raw: unknown = JSON.parse(doc.getTextFileUnicode())
        const body = typeof raw === 'string' ? raw : raw && typeof raw === 'object' && typeof (raw as { text?: unknown }).text === 'string' ? (raw as { text: string }).text : undefined
        if (body === undefined) throw new Error('no text')
        const { text, cut } = joinCapped([tidy(body.replace(/\r\n?/g, '\n'))])
        return { text, cut, parts: doc.pageCount() }
      } finally {
        doc.free()
      }
    }
  },
}

async function run(): Promise<void> {
  const done = window.krillspaceExtract?.done
  if (!done) return // 메인이 띄운 창이 아니다
  const params = new URLSearchParams(location.hash.slice(1))
  const kind = params.get('kind') as TextKind
  const src = params.get('src') ?? ''
  let stage: ViewerStage = 'fetch'
  try {
    if (!(kind in engines) || !/^krillspace-file:\/\/[0-9a-f]{32}\//.test(src)) throw new Error('bad request')
    const res = await fetch(src)
    if (!res.ok) throw new Error('fetch')
    const data = await res.arrayBuffer()
    stage = 'engine'
    const parse = await engines[kind]()
    stage = 'parse'
    const r = await parse(data)
    done({ ok: true, text: r.text.slice(0, MAX_EXTRACT_CHARS), parts: r.parts, cut: r.cut || undefined })
  } catch {
    // 여기서는 기록할 수 없다. 실패한 단계를 메인에 알리면 메인이 PREVIEW-0009로 기록한다
    done({ ok: false, stage })
  }
}

void run()
