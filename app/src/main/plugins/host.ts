// 코드 플러그인을 띄우는 곳: 화면이 없는 숨은 창(Chromium 렌더러 프로세스, OS 샌드박스, Node 없음).
// 플러그인마다 따로 메모리 세션을 쓰고, 그 세션에서는 자기 파일과 허락한 바깥 출처에만 요청이 나간다(webRequest로 거름. CSP와 별개로).
// 플러그인은 프리로드(src/preload/plugin.ts)가 열어 준 krillspace 객체로만 앱과 말한다. 어느 플러그인인지는 보낸 창으로 가린다.

import { BrowserWindow, ipcMain, session, type WebContents } from 'electron'
import { join } from 'node:path'
import type { AppEvent } from '../../shared/api'
import { AppError } from '../../shared/codes'
import type { CodeHost, HostCallbacks, HostSpec, InvokeMeta, PluginManager } from './manager'
import { scriptErrorText } from './manifest'

export const PLUGIN_SCHEME = 'krillspace-plugin'
/** 플러그인이 ready를 보내기까지 기다리는 시간 */
const START_MS = 15_000

const hosts = new Map<number, ElectronHost>()
let wired = false

/** IPC는 한 번만 단다. 보낸 창으로 플러그인을 찾고, 모르는 창의 메시지는 버린다 */
function wire(): void {
  if (wired) return
  wired = true
  ipcMain.handle('plugin:call', (e, command: unknown, args: unknown) => {
    const h = hosts.get(e.sender.id)
    if (!h) return { ok: false, error: { code: 'PLUGIN-0004', message: 'unknown sender' } }
    return h.fromPlugin(String(command).slice(0, 80), args)
  })
  ipcMain.on('plugin:ready', (e) => hosts.get(e.sender.id)?.ready())
  ipcMain.on('plugin:subscribe', (e, events: unknown) => {
    if (Array.isArray(events)) hosts.get(e.sender.id)?.cb.subscribe(events.filter((x): x is string => typeof x === 'string'))
  })
  ipcMain.on('plugin:reply', (e, seq: unknown, ok: unknown, value: unknown, message: unknown) => hosts.get(e.sender.id)?.reply(Number(seq), ok === true, value, message))
}

export function makeElectronHost(plugins: PluginManager, preloadDir: string) {
  return (spec: HostSpec, cb: HostCallbacks): CodeHost => new ElectronHost(plugins, spec, cb, preloadDir)
}

class ElectronHost implements CodeHost {
  private win?: BrowserWindow
  private wc?: WebContents
  private seq = 0
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void; timer: NodeJS.Timeout }>()
  private started?: { resolve(): void; reject(e: unknown): void }
  private stopped = false
  private wcId = -1
  /** 준비 전에 스크립트가 낸 첫 오류(예: Uncaught ReferenceError). 15초가 지나면 이것을 까닭으로 알린다 */
  private scriptError?: string

  constructor(
    private readonly plugins: PluginManager,
    private readonly spec: HostSpec,
    readonly cb: HostCallbacks,
    private readonly preloadDir: string,
  ) {}

  start(): Promise<void> {
    wire()
    const { spec } = this
    // 메모리 세션: 디스크에 쿠키·저장소를 남기지 않는다
    const ses = session.fromPartition(`plugin-${spec.id}`)
    if (!ses.protocol.isProtocolHandled(PLUGIN_SCHEME))
      ses.protocol.handle(PLUGIN_SCHEME, (req) => {
        // 이 세션에서는 자기 파일만
        if (!req.url.startsWith(`${PLUGIN_SCHEME}://${spec.id}/`)) return new Response(null, { status: 404 })
        try {
          const r = this.plugins.serve(req.url)
          return new Response(typeof r.body === 'string' ? r.body : new Uint8Array(r.body), { status: r.status, headers: r.headers })
        } catch {
          return new Response(null, { status: 404 })
        }
      })
    const allowed = (url: string) => url.startsWith(`${PLUGIN_SCHEME}://${spec.id}/`) || spec.net.some((o) => url === o || url.startsWith(o + '/'))
    ses.webRequest.onBeforeRequest((details, done) => done({ cancel: !allowed(details.url) }))
    ses.setPermissionRequestHandler((_wc, _perm, done) => done(false))
    ses.setPermissionCheckHandler(() => false)

    const win = new BrowserWindow({
      show: false,
      width: 400,
      height: 300,
      webPreferences: {
        session: ses,
        preload: join(this.preloadDir, 'plugin.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
        spellcheck: false,
      },
    })
    this.win = win
    this.wc = win.webContents
    this.wcId = win.webContents.id
    hosts.set(this.wcId, this)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    // 준비 전의 스크립트 오류를 잡아 둔다(Electron 41: 첫 인자에 level·message·lineNumber·sourceId. 예전 모양도 받는다)
    win.webContents.on('console-message', (...a: unknown[]) => {
      if (!this.started || this.scriptError) return
      const e = (a[0] ?? {}) as { level?: unknown; message?: unknown; lineNumber?: unknown; sourceId?: unknown }
      const level = e.level ?? a[1]
      if (level !== 'error' && level !== 3) return
      this.scriptError = scriptErrorText(e.message ?? a[2], e.lineNumber ?? a[3], e.sourceId ?? a[4])
    })
    win.webContents.on('render-process-gone', (_e, d) => this.gone('PLUGIN-0008', { reason: d.reason, exitCode: d.exitCode }))
    win.webContents.on('did-fail-load', (_e, errorCode, _desc, _url, isMain) => {
      if (isMain) this.gone('PLUGIN-0008', { reason: 'load', netCode: errorCode })
    })
    win.on('closed', () => {
      hosts.delete(this.wcId)
      // 닫히는 중인 창을 다시 없애지 않는다(앱을 끌 때 macOS에서 프로세스가 죽을 수 있음)
      this.win = undefined
      this.gone('PLUGIN-0008', { reason: 'closed' })
    })
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.started = undefined
        reject(this.scriptError ? new AppError('PLUGIN-0049', { plugin: spec.id, stage: 'start', peerText: this.scriptError }) : new AppError('PLUGIN-0007', { plugin: spec.id, stage: 'start', ms: START_MS }))
      }, START_MS)
      this.started = {
        resolve: () => {
          clearTimeout(timer)
          resolve()
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      }
      void win.loadURL(spec.url).catch(() => undefined) // 실패는 did-fail-load가 알린다
    })
  }

  ready(): void {
    const s = this.started
    this.started = undefined
    s?.resolve()
  }

  async fromPlugin(command: string, args: unknown): Promise<{ ok: true; value: unknown } | { ok: false; error: { code: string; message: string } }> {
    try {
      return { ok: true, value: await this.cb.call(command, args) }
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('CORE-0003', {}, e)
      return { ok: false, error: { code: err.code, message: err.serialize().user } }
    }
  }

  invoke(name: string, args: unknown, timeoutMs: number, meta: InvokeMeta = { source: 'internal' }): Promise<unknown> {
    const wc = this.wc
    if (!wc || wc.isDestroyed() || this.stopped) return Promise.reject(new AppError('PLUGIN-0008', { plugin: this.spec.id, reason: 'notReady' }))
    const seq = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq)
        reject(new AppError('PLUGIN-0007', { plugin: this.spec.id, stage: 'invoke', ms: timeoutMs }))
      }, timeoutMs)
      this.pending.set(seq, { resolve, reject, timer })
      wc.send('plugin:invoke', seq, name, args, meta)
    })
  }

  reply(seq: number, ok: boolean, value: unknown, message: unknown): void {
    const p = this.pending.get(seq)
    if (!p) return
    clearTimeout(p.timer)
    this.pending.delete(seq)
    if (!ok) return p.reject(new AppError('PLUGIN-0009', { plugin: this.spec.id, peerText: String(message ?? '').slice(0, 200) }))
    p.resolve(value) // 크기는 관리자가 본다(manager.ts의 MAX_RESULT)
  }

  emit(event: AppEvent): void {
    if (this.wc && !this.wc.isDestroyed()) this.wc.send('plugin:event', event)
  }

  private gone(code: 'PLUGIN-0008', fields: Record<string, unknown>): void {
    if (this.stopped) return
    this.stopped = true
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(new AppError(code, { plugin: this.spec.id, ...fields }))
    }
    this.pending.clear()
    if (this.started) this.started.reject(new AppError(code, { plugin: this.spec.id, ...fields }))
    else this.cb.exited(code, fields)
    this.destroy()
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(new AppError('PLUGIN-0008', { plugin: this.spec.id, reason: 'stopped' }))
    }
    this.pending.clear()
    this.started?.reject(new AppError('PLUGIN-0008', { plugin: this.spec.id, reason: 'stopped' }))
    this.started = undefined
    this.destroy()
  }

  private destroy(): void {
    hosts.delete(this.wcId)
    const w = this.win
    this.win = undefined
    if (w && !w.isDestroyed()) w.destroy()
  }
}
