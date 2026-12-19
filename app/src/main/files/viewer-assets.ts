// 문서 뷰어의 화면 파일(out/viewer)을 krillspace-viewer://app/… 주소로 내보낸다.
// 뷰어는 Word, Excel, PowerPoint, HWP를 그리는 외부 라이브러리가 도는 곳이다. 앱 화면과 출처가 달라
// 명령을 부를 수 없고(프리로드가 없다), 아래 CSP 때문에 밖으로 요청을 보낼 수 없다.

import { createReadStream, statSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import type { Readable } from 'node:stream'
import { AppError } from '../../shared/codes'

export const VIEWER_SCHEME = 'krillspace-viewer'
export const VIEWER_URL = `${VIEWER_SCHEME}://app/index.html`

/** 뷰어가 할 수 있는 일: 자기 스크립트와 WASM 실행, 미리보기 주소에서 파일 바이트 받기. 그 밖의 요청은 모두 막는다 */
export const VIEWER_CSP = [
  "default-src 'none'",
  `script-src ${VIEWER_SCHEME}: 'wasm-unsafe-eval'`,
  `style-src ${VIEWER_SCHEME}: 'unsafe-inline'`,
  'img-src data: blob:',
  'font-src data: blob:',
  `connect-src ${VIEWER_SCHEME}: krillspace-file:`,
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

/** 아티팩트 칸(artifact.html): AI가 쓴 페이지라 그 안의 스크립트를 돌리지만, 출처가 없고 바깥으로 아무 요청도 보내지 못한다. self는 자기 스크립트의 출처 */
export const artifactCsp = (self: string): string =>
  [
    'sandbox allow-scripts allow-forms',
    "default-src 'none'",
    `script-src ${self} 'unsafe-inline' 'unsafe-eval'`,
    `style-src ${self} 'unsafe-inline'`,
    'img-src data: blob:',
    'font-src data: blob:',
    'media-src data: blob:',
    // WebRTC는 connect-src에 걸리지 않으므로 따로 막는다(아티팩트 쪽 준비 스크립트도 지운다)
    "webrtc 'block'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
export const ARTIFACT_PAGE = 'artifact.html'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  // PDF 글 뽑기의 작업자(pdf.js의 worker)
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  // pdf.js가 PDF 안에 글꼴이 없을 때 쓰는 문자표(한중일 글자)와 표준 글꼴
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
}

export interface ServedAsset {
  status: number
  headers: Record<string, string>
  body: Readable
}

export class ViewerAssets {
  constructor(private readonly dir: string) {}

  serve(url: string): ServedAsset {
    let rel = ''
    try {
      const u = new URL(url)
      rel = u.hostname === 'app' ? decodeURIComponent(u.pathname).replace(/^\/+/, '') : ''
    } catch {
      rel = '' // 주소 형식이 아님. 아래에서 없는 파일로 거절한다
    }
    const type = TYPES[extname(rel)]
    const path = normalize(join(this.dir, rel))
    // 뷰어 폴더 밖이거나 내보내지 않는 종류
    if (!rel || !type || !path.startsWith(this.dir + sep)) throw new AppError('PREVIEW-0007', { asset: safeName(rel) })
    let size: number
    try {
      const st = statSync(path)
      if (!st.isFile()) throw Object.assign(new Error('not a file'), { code: 'EISDIR' })
      size = st.size
    } catch (e) {
      throw new AppError('PREVIEW-0007', { asset: safeName(rel), sysCode: (e as NodeJS.ErrnoException).code }, e)
    }
    return {
      status: 200,
      headers: {
        'Content-Type': type,
        'Content-Length': String(size),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-cache',
        // 뷰어 프레임은 출처가 없어서(sandbox), 자기 스크립트도 이 머리글이 있어야 불러온다
        'Access-Control-Allow-Origin': '*',
        ...(type.startsWith('text/html') ? { 'Content-Security-Policy': rel === ARTIFACT_PAGE ? artifactCsp(`${VIEWER_SCHEME}:`) : VIEWER_CSP } : {}),
      },
      body: createReadStream(path),
    }
  }
}

/** 로그에 넣을 파일 이름. 앱이 만든 파일 이름 모양일 때만 남긴다 */
const safeName = (rel: string) => (/^[\w./-]{1,80}$/.test(rel) && !rel.includes('..') ? rel : '(other)')
