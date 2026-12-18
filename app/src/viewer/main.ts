// 문서 뷰어. Word, Excel, PowerPoint, HWP 파일을 받아 이 프레임 안에 그린다.
//
// 이 화면은 앱 화면과 떨어져 있다: 출처가 다른 sandbox 프레임이라 앱의 명령을 부를 수 없고,
// CSP 때문에 미리보기 주소(krillspace-file:) 말고는 어디에도 요청을 보낼 수 없다.
// 밖에서 받은 문서와 그것을 해석하는 외부 라이브러리가 잘못 동작해도 여기서 끝난다.
// 앱 화면과는 postMessage로 상태와 몇 가지 키만 주고받는다.

import type { DocKind, ViewerStage } from '../shared/api'
import { isLang, setLang, t } from '../shared/i18n'

export interface RenderResult {
  /** 화면 아래에 보일 안내(잘라서 보여 줄 때 등) */
  note?: string
}
export type Render = (data: ArrayBuffer, root: HTMLElement) => Promise<RenderResult>

/** 뷰어가 앱 화면에 보내는 것 */
export type ViewerMessage = { krillspaceViewer: 1 } & ({ type: 'ready' } | { type: 'want' } | { type: 'error'; stage: ViewerStage } | { type: 'key'; key: string })

const post = (m: ViewerMessage) => window.parent.postMessage(m, '*')

const engines: Record<DocKind, () => Promise<{ default: Render }>> = {
  docx: () => import('./docx'),
  sheet: () => import('./sheet'),
  pptx: () => import('./pptx'),
  hwp: () => import('./hwp'),
  pdf: () => import('./pdf'),
}

async function fetched(src: string): Promise<ArrayBuffer> {
  if (!/^krillspace-file:\/\/[0-9a-f]{32}\//.test(src)) throw new Error('bad request')
  const res = await fetch(src)
  if (!res.ok) throw new Error('fetch')
  return res.arrayBuffer()
}

function handed(): Promise<ArrayBuffer> {
  return new Promise((resolve) => {
    window.addEventListener('message', (e) => {
      const m = e.data as { krillspaceViewer?: number; type?: string; data?: unknown } | null
      if (e.source === window.parent && m?.krillspaceViewer === 1 && m.type === 'file' && m.data instanceof ArrayBuffer) resolve(m.data)
    })
    post({ krillspaceViewer: 1, type: 'want' })
  })
}

async function run(): Promise<void> {
  const status = document.getElementById('status')!
  const root = document.getElementById('doc')!
  const params = new URLSearchParams(location.hash.slice(1))
  // 화면 글의 언어는 앱 화면이 주소의 lang으로 알려 준다(이 프레임은 앱 설정을 읽을 수 없다). 없으면 영어
  const lang = params.get('lang')
  setLang(isLang(lang) ? lang : 'en')
  document.documentElement.lang = isLang(lang) ? lang : 'en'
  document.title = t('Document preview')
  status.textContent = t('Loading…')
  const kind = params.get('kind') as DocKind
  const src = params.get('src') ?? ''
  let stage: ViewerStage = 'fetch'
  try {
    if (!(kind in engines)) throw new Error('bad request')
    // 폰 웹 앱 안에서는 파일 주소가 없다: 준비됐다고 알리고, 웹 앱이 통로로 받은 바이트를 건네받는다
    const phone = params.get('phone') === '1'
    if (phone) document.body.dataset['phone'] = '1'
    const data = phone ? await handed() : await fetched(src)
    stage = 'engine'
    const render = (await engines[kind]()).default
    stage = 'parse'
    document.body.dataset['kind'] = kind
    const result = await render(data, root)
    status.remove()
    if (result.note) {
      const note = document.createElement('p')
      note.id = 'note'
      note.textContent = result.note
      document.body.append(note)
    }
    post({ krillspaceViewer: 1, type: 'ready' })
  } catch {
    // 여기서는 기록할 수 없다. 실패한 단계를 앱 화면에 알리면 메인이 PREVIEW-0006으로 기록한다
    root.replaceChildren()
    status.textContent = t("Couldn't display this document.")
    post({ krillspaceViewer: 1, type: 'error', stage })
  }
}

// 초점이 이 프레임에 있어도 미리보기를 닫고 넘길 수 있게, 그 키만 앱 화면에 넘긴다
window.addEventListener('keydown', (e) => {
  if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
  if (e.key === 'Escape' || e.key === ' ' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault()
    post({ krillspaceViewer: 1, type: 'key', key: e.key })
  }
})

void run()
