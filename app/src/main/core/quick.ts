// 전역 단축키로 뜨는 작은 창: 앱이 뒤에 있어도 뜬다. 빠른 메모(index.html#quick), 파일 찾기(index.html#find), 빠른 AI 질의(index.html#ask), 빠른 일정 추가(index.html#event)가 이것을 쓴다.
// 화면은 앱 화면과 같은 코드이고 같은 프리로드로 명령만 부른다. 다른 곳을 누르면 숨는다(핀을 켠 창은 그대로 둔다).
// 단축키를 OS에 거는 것은 globalkeys.ts가 한다(여기는 창만).
// 창은 앱이 뜬 뒤 메인(index.ts)이 하나씩 미리 만들어 둔다(warm). 미리 만들지 않았으면 처음 띄울 때 만든다.

import { BrowserWindow, screen } from 'electron'
import type { ModuleLogger } from './log'

export interface QuickDeps {
  preload: string
  /** 개발 서버 주소(있으면) 또는 묶은 화면 파일 */
  devUrl?: string
  file: string
  log: ModuleLogger
  /** 화면의 시작점(index.html#<hash>). 기본은 빠른 메모 */
  hash?: 'quick' | 'find' | 'ask' | 'event'
  width?: number
  height?: number
}

type Area = { x: number; y: number; width: number; height: number }

/** 창 자리: 그 화면의 위쪽 가운데(높이의 18%). 화면보다 크면 화면에 맞춘다 */
export function quickBounds(area: Area, size: { width: number; height: number }): Area {
  const width = Math.min(size.width, area.width)
  const height = Math.min(size.height, area.height)
  const x = Math.round(area.x + (area.width - width) / 2)
  const y = Math.round(Math.min(area.y + area.height * 0.18, area.y + area.height - height))
  return { x, y, width, height }
}

export class QuickWindow {
  private win: BrowserWindow | undefined
  /** 핀: 다른 곳을 눌러도 숨지 않는다(빠른 AI 질의 창에 다른 앱의 파일을 끌어올 때). 앱을 끄면 풀린다 */
  private pinned = false
  /** 빈 화면을 다시 읽은 적이 있는가(되풀이하지 않게 한 번만) */
  private reloaded = false

  constructor(private d: QuickDeps) {}

  /** 이 창이 보낸 IPC인가 */
  owns(sender: unknown, frame: unknown): boolean {
    const w = this.win
    return !!w && !w.isDestroyed() && sender === w.webContents && frame === w.webContents.mainFrame
  }

  private make(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win
    const w = new BrowserWindow({
      width: this.d.width ?? 560,
      height: this.d.height ?? 236,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: 'Krillspace',
      // 숨어 있는 동안에도 화면을 멈추지 않는다: 윈도우에서 멈춘 화면이 다시 뜰 때 그려지지 않고 빈 회색 창으로 남는 일이 있다
      webPreferences: { preload: this.d.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false },
    })
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    w.webContents.on('will-navigate', (e) => e.preventDefault())
    // 다른 곳을 누르면 숨는다(적던 글은 화면이 다음에 뜰 때 지운다)
    w.on('blur', () => !this.pinned && !w.isDestroyed() && w.hide())
    w.on('closed', () => {
      if (this.win === w) this.win = undefined
    })
    // 숨어 있는 동안 화면 프로세스가 죽으면 창을 버린다(그대로 띄우면 빈 창). 다음에 띄울 때 새로 만든다
    w.webContents.on('render-process-gone', (_e, d) => {
      this.d.log.warn('quick.gone', { hash: this.d.hash ?? 'quick', reason: d.reason, exitCode: d.exitCode })
      if (this.win === w) this.win = undefined
      if (!w.isDestroyed()) w.destroy()
    })
    const hash = this.d.hash ?? 'quick'
    if (this.d.devUrl) void w.loadURL(`${this.d.devUrl}#${hash}`)
    else void w.loadFile(this.d.file, { hash })
    this.win = w
    return w
  }

  /**
   * 보이지 않게 미리 만들어 둔다. 처음 띄울 때 창을 만들고 화면을 읽느라 늦는 것을 없앤다(만들어 둔 창은 show가 바로 보인다).
   * 앱을 끄는 중에는 부르지 않는다
   */
  warm(): void {
    this.make()
  }

  /** 띄운다: 마우스가 있는 화면의 위쪽 가운데 */
  show(): void {
    let w = this.make()
    if (w.webContents.isCrashed()) {
      this.d.log.warn('quick.gone', { hash: this.d.hash ?? 'quick', reason: 'crashed' })
      w.destroy()
      this.win = undefined
      w = this.make()
    }
    // 위치와 크기를 함께 다시 맞춘다: 윈도우는 화면 배율이 다른 모니터를 오가면 숨은 창의 자리·크기가 어긋난다
    // 배율이 다른 화면으로 옮기면 윈도우가 창 크기를 배율에 따라 다시 잰다(720→576처럼 줄어듦). 옮긴 뒤 한 번 더 맞춰야 정한 크기가 된다
    const place = () => {
      if (w.isDestroyed()) return
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
      const want = quickBounds(area, { width: this.d.width ?? 560, height: this.d.height ?? 236 })
      w.setBounds(want)
      const got = w.getBounds()
      if (got.x !== want.x || got.y !== want.y || got.width !== want.width || got.height !== want.height) w.setBounds(want)
    }
    place()
    const go = () => {
      if (w.isDestroyed()) return
      w.show()
      place()
      // 창을 옮기거나 크기를 바꾼 뒤 화면을 처음부터 다시 그리게 한다(그리지 않은 회색 창으로 남지 않게)
      w.webContents.invalidate()
      w.focus()
      w.webContents.send('event', { name: this.shownName() })
      this.checkDrawn(w)
    }
    if (w.webContents.isLoading()) w.webContents.once('did-finish-load', go)
    else go()
    this.d.log.info(this.shownName(), {})
  }

  /** 띄운 뒤 화면이 비어 있으면(화면을 다 읽지 못함, 조각 파일을 못 읽음 등) 한 번 다시 읽는다 */
  private checkDrawn(w: BrowserWindow): void {
    if (this.reloaded) return
    // 막 만든 창은 화면 조각을 읽는 중일 수 있어 잠깐 기다렸다가 본다
    setTimeout(() => {
      if (w.isDestroyed() || !w.isVisible()) return
      void w.webContents
      .executeJavaScript('(document.getElementById("root")?.childElementCount ?? 0) > 0', true)
      .catch(() => false)
      .then((drawn) => {
        if (drawn || w.isDestroyed()) return
        this.reloaded = true
        this.d.log.warn('quick.blank', { hash: this.d.hash ?? 'quick' })
        w.webContents.once('did-finish-load', () => !w.isDestroyed() && w.webContents.send('event', { name: this.shownName() }))
        w.webContents.reload()
      })
    }, 1500)
  }

  private shownName(): 'quick.shown' | 'find.shown' | 'ask.shown' | 'event.shown' {
    const h = this.d.hash ?? 'quick'
    return h === 'find' ? 'find.shown' : h === 'ask' ? 'ask.shown' : h === 'event' ? 'event.shown' : 'quick.shown'
  }

  /** 이 창의 화면에 이벤트를 보낸다(창을 띄운 적이 있을 때만. 빠른 AI 질의 창이 답의 진행을 받는다) */
  send(event: unknown): void {
    const w = this.win
    if (w && !w.isDestroyed() && !w.webContents.isLoading()) w.webContents.send('event', event)
  }

  /** 지금 화면에 떠 있는가 */
  visible(): boolean {
    return !!this.win && !this.win.isDestroyed() && this.win.isVisible()
  }

  pin(on: boolean): void {
    this.pinned = on
  }

  hide(): void {
    if (this.win && !this.win.isDestroyed()) this.win.hide()
  }

  toggle(): void {
    if (this.win && !this.win.isDestroyed() && this.win.isVisible() && this.win.isFocused()) this.hide()
    else this.show()
  }

  /** 앱을 끌 때, 본 창을 닫을 때 */
  dispose(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = undefined
  }
}
