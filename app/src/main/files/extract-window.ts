// 문서 글 뽑기의 숨은 창(Electron). 일 하나에 창 하나를 띄우고, 답을 받거나 시간이 지나면 닫는다.
// 창은 메모리 세션을 따로 쓰고, 그 세션에서는 문서 뷰어 파일과 미리보기 주소 말고는 어떤 요청도 나가지 않는다.

import { app, BrowserWindow, ipcMain, session, type Session } from 'electron'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { TextKind } from '../../shared/api'
import type { ExtractRunner, RunResult } from './extract'
import { PREVIEW_SCHEME, type Served } from './preview'
import { VIEWER_SCHEME, type ServedAsset } from './viewer-assets'

const EXTRACT_URL = `${VIEWER_SCHEME}://app/extract.html`

export interface WindowRunnerDeps {
  preloadDir: string
  serveViewer(url: string): ServedAsset
  servePreview(url: string, range: string | null): Served
}

/** 지금 일을 맡긴 창(보낸 창으로 답을 가린다) */
const waiting = new Map<number, (reply: unknown) => void>()
/** 떠 있는 창마다 일을 끝내는 함수(앱을 끌 때 먼저 닫는다) */
const live = new Set<(r: RunResult) => void>()
let wired = false
let quitting = false

function wire() {
  if (wired) return
  wired = true
  ipcMain.on('extract:done', (e, reply: unknown) => waiting.get(e.sender.id)?.(reply))
  // 앱을 끌 때: 새 창을 띄우지 않고, 떠 있는 숨은 창은 Electron이 모든 창을 닫기 전에 우리가 없앤다.
  // (끄는 중에 Electron이 닫는 창의 'closed'에서 그 창을 다시 없애면 macOS에서 프로세스가 죽는다)
  app.on('before-quit', () => {
    quitting = true
    for (const f of [...live]) f({ failed: 'crash', reason: 'quit' })
  })
}

export class WindowRunner implements ExtractRunner {
  private ses?: Session

  constructor(private readonly d: WindowRunnerDeps) {}

  private session(): Session {
    if (this.ses) return this.ses
    // 메모리 세션: 디스크에 아무것도 남기지 않는다
    const ses = session.fromPartition('krillspace-extract')
    ses.protocol.handle(VIEWER_SCHEME, (req) => {
      try {
        const r = this.d.serveViewer(req.url)
        return new Response(Readable.toWeb(r.body) as ReadableStream, { status: r.status, headers: r.headers })
      } catch {
        return new Response(null, { status: 404 }) // 실패는 창이 load 단계로 알린다
      }
    })
    ses.protocol.handle(PREVIEW_SCHEME, (req) => {
      try {
        const r = this.d.servePreview(req.url, req.headers.get('range'))
        return new Response(r.body ? (Readable.toWeb(r.body) as ReadableStream) : null, { status: r.status, headers: r.headers })
      } catch {
        return new Response(null, { status: 404 }) // 실패는 창이 fetch 단계로 알린다
      }
    })
    ses.webRequest.onBeforeRequest((details, done) => done({ cancel: !(details.url.startsWith(`${VIEWER_SCHEME}://app/`) || details.url.startsWith(`${PREVIEW_SCHEME}://`)) }))
    ses.setPermissionRequestHandler((_wc, _perm, done) => done(false))
    ses.setPermissionCheckHandler(() => false)
    this.ses = ses
    return ses
  }

  run(kind: TextKind, src: string, timeoutMs: number): Promise<RunResult> {
    wire()
    if (quitting) return Promise.resolve({ failed: 'crash', reason: 'quit' })
    const win = new BrowserWindow({
      show: false,
      width: 1024,
      height: 768,
      webPreferences: {
        session: this.session(),
        preload: join(this.d.preloadDir, 'extract.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
        spellcheck: false,
      },
    })
    const wc = win.webContents
    const id = wc.id
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (e) => e.preventDefault())
    return new Promise<RunResult>((resolve) => {
      let settled = false
      /** closed: 창이 이미 닫히는 중이라 없애지 않는다 */
      const finish = (r: RunResult, closed = false) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        waiting.delete(id)
        live.delete(finish)
        if (!closed && !win.isDestroyed()) win.destroy()
        resolve(r)
      }
      live.add(finish)
      const timer = setTimeout(() => finish({ failed: 'timeout' }), timeoutMs)
      waiting.set(id, (reply) => finish({ reply }))
      wc.on('render-process-gone', (_e, d) => finish({ failed: 'crash', reason: d.reason }))
      wc.on('did-fail-load', (_e, _code, _desc, _url, isMain) => isMain && finish({ failed: 'load' }))
      win.on('closed', () => finish({ failed: 'crash', reason: 'closed' }, true))
      const q = new URLSearchParams({ kind, src })
      void win.loadURL(`${EXTRACT_URL}#${q.toString()}`).catch(() => undefined) // 실패는 did-fail-load가 알린다
    })
  }
}
