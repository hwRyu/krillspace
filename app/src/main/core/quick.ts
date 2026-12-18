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

export class QuickWindow {
  private win: BrowserWindow | undefined
  /** 핀: 다른 곳을 눌러도 숨지 않는다(빠른 AI 질의 창에 다른 앱의 파일을 끌어올 때). 앱을 끄면 풀린다 */
  private pinned = false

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
      webPreferences: { preload: this.d.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
    })
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    w.webContents.on('will-navigate', (e) => e.preventDefault())
    // 다른 곳을 누르면 숨는다(적던 글은 화면이 다음에 뜰 때 지운다)
    w.on('blur', () => !this.pinned && !w.isDestroyed() && w.hide())
    w.on('closed', () => {
      if (this.win === w) this.win = undefined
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
    const w = this.make()
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const [width] = w.getSize()
    w.setPosition(Math.round(area.x + (area.width - width) / 2), Math.round(area.y + area.height * 0.18))
    const go = () => {
      w.show()
      w.focus()
      w.webContents.send('event', { name: this.shownName() })
    }
    if (w.webContents.isLoading()) w.webContents.once('did-finish-load', go)
    else go()
    this.d.log.info(this.shownName(), {})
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
