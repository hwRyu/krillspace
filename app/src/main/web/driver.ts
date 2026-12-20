// 앱 브라우저 조작(control.ts)의 Electron 쪽. 창은 plugins/web-electron.ts의 앱 브라우저 하나이고, 페이지가 띄운 새 창이 있으면 그 창을 만진다.
// - 보기와 자리 찾기는 페이지의 스크립트와 갈라진 세계에서 도는 글(page.ts)로, 누르기와 글 넣기는 디버거 프로토콜(CDP)의 입력으로 한다.
//   그래서 사용자가 다른 창에서 일하고 있어도 앱 브라우저가 앞으로 나오지 않고, 사용자의 마우스와 키보드를 쓰지 않는다.
// - 페이지가 멈추거나 확인 창(alert·confirm)이 떠 있으면 답이 없다: 모두 정한 시간만 기다린다. 확인 창은 사용자가 누른다.
import { nativeImage, type WebContents } from 'electron'
import type { ElectronWeb } from '../plugins/web-electron'
import type { ShotImage, ShotPart, WebDriver, WebImage, WebKey } from './control'
import { PAGE_SETUP, PAGE_WORLD, type Frame, type Located, type Look } from './page'

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const within = <T>(p: Promise<T>, ms: number, none: T): Promise<T> => Promise.race([p.catch(() => none), sleep(ms).then(() => none)])
const SCRIPT_MS = 5000
const INPUT_MS = 3000
const IMAGE_W = 1200
/** 찍는 그림의 가장 긴 변(이보다 길면 줄이고, 원래 크기보다 작아질 만큼 길면 아래를 자른다). 그래픽 장치가 한 장에 그릴 수 있는 크기 */
const SHOT_SIDE = 16_000
const WALK_MS = 8000

const KEYS: Record<WebKey, { key: string; code: number; text?: string }> = {
  Enter: { key: 'Enter', code: 13, text: '\r' },
  Escape: { key: 'Escape', code: 27 },
  Tab: { key: 'Tab', code: 9 },
  Backspace: { key: 'Backspace', code: 8 },
  Delete: { key: 'Delete', code: 46 },
  ArrowUp: { key: 'ArrowUp', code: 38 },
  ArrowDown: { key: 'ArrowDown', code: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 37 },
  ArrowRight: { key: 'ArrowRight', code: 39 },
  PageUp: { key: 'PageUp', code: 33 },
  PageDown: { key: 'PageDown', code: 34 },
  Home: { key: 'Home', code: 36 },
  End: { key: 'End', code: 35 },
  Space: { key: ' ', code: 32, text: ' ' },
}

export class ElectronWebDriver implements WebDriver {
  /** 입력을 보내려고 디버거를 붙인 페이지 */
  private readonly attached = new Set<WebContents>()

  constructor(private readonly web: ElectronWeb) {}

  current(): string | undefined {
    const url = this.web.page()?.getURL()
    return url && /^https?:/.test(url) ? url : undefined
  }

  open(url: string): Promise<boolean> {
    return this.web.load(url).then(async (ok) => {
      if (ok) await this.settle(5000)
      return ok && !!this.current()
    })
  }

  look(max: number, query?: string): Promise<Look | null> {
    return this.run<Look | null>(`look(${max}, ${JSON.stringify(query ?? '')})`, null, 10_000)
  }

  async image(): Promise<WebImage | null> {
    const r = await this.cdp<{ data?: string } | null>('Page.captureScreenshot', { format: 'png' }, null, 8000)
    if (!r?.data) return null
    let img = nativeImage.createFromBuffer(Buffer.from(r.data, 'base64'))
    if (img.isEmpty()) return null
    if (img.getSize().width > IMAGE_W) img = img.resize({ width: IMAGE_W, quality: 'good' })
    return { mime: 'image/jpeg', data: img.toJPEG(75).toString('base64') }
  }

  async shot(part: ShotPart): Promise<ShotImage | false | null> {
    await this.run('hideCursor()', false, 1000)
    const was = await this.run<{ x: number; y: number; inner: number } | null>('scrolls()', null)
    if (!was) return null
    const find = () => this.run<Frame | false | null>(`frame(${JSON.stringify(part)})`, null)
    let grown = false
    try {
      if (part.full) await this.run<unknown>(`walk(${WALK_MS})`, null, WALK_MS + 2000)
      let f = await find()
      if (!f) return f
      if (f.grow > 0) {
        // 안쪽 칸이 스크롤되는 페이지(사내 사이트에 많다): 화면을 잠깐 길게 해서 다 펼친다
        grown = true
        await this.cdp('Emulation.setDeviceMetricsOverride', { width: f.vw, height: Math.min(SHOT_SIDE, f.vh + f.grow), deviceScaleFactor: 0, mobile: false }, undefined)
        await sleep(400)
        f = await find()
        if (!f) return f
      } else if (!part.full) await sleep(150)
      const h = Math.min(f.h, SHOT_SIDE)
      const w = Math.min(f.w, SHOT_SIDE)
      const scale = Math.min(1, SHOT_SIDE / (Math.max(w, h) * f.dpr))
      const r = await this.cdp<{ data?: string } | null>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: f.x, y: f.y, width: w, height: h, scale } }, null, 20_000)
      if (!r?.data) return null
      const png = Buffer.from(r.data, 'base64')
      // PNG 머리에 적힌 크기
      if (png.length < 24) return null
      return { png, width: png.readUInt32BE(16), height: png.readUInt32BE(20), ...(f.h > h ? { cut: true } : {}) }
    } finally {
      if (grown) await this.cdp('Emulation.clearDeviceMetricsOverride', {}, undefined)
      await this.run(`unscroll(${JSON.stringify(was)})`, false, 1000)
    }
  }

  locate(ref: number): Promise<Located | null> {
    return this.run<Located | null>(`locate(${ref})`, null)
  }

  async point(x: number, y: number): Promise<void> {
    await this.run(`cursor(${x}, ${y}, false)`, false, 1500)
    await this.mouse('mouseMoved', x, y, 0)
  }

  async click(x: number, y: number, count: number): Promise<void> {
    await this.run(`cursor(${x}, ${y}, true)`, false, 1500)
    for (let n = 1; n <= count; n++) {
      await this.mouse('mousePressed', x, y, n)
      await this.mouse('mouseReleased', x, y, n)
    }
  }

  field(ref: number): Promise<string | null> {
    return this.run<string | null>(`field(${ref})`, null)
  }

  async insert(text: string, replace: boolean): Promise<boolean> {
    if (!(await this.run(`aim(${replace})`, false))) return false
    if (text) await this.cdp('Input.insertText', { text }, undefined)
    else if (replace) await this.key('Backspace')
    return true
  }

  setValue(ref: number, value: string): Promise<boolean> {
    return this.run(`setValue(${ref}, ${JSON.stringify(value)})`, false)
  }

  choose(ref: number, option: string): Promise<boolean | null | 'list' | 'open'> {
    return this.run<boolean | null | 'list' | 'open'>(`choose(${ref}, ${JSON.stringify(option)})`, null)
  }

  pick(ref: number, option: string): Promise<number> {
    return this.run(`pick(${ref}, ${JSON.stringify(option)})`, 0)
  }

  async key(key: WebKey): Promise<void> {
    const k = KEYS[key]
    const base = { key: k.key, code: key, windowsVirtualKeyCode: k.code, nativeVirtualKeyCode: k.code }
    await this.cdp('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) }, undefined)
    await this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, undefined)
  }

  scroll(ref: number | undefined, to: 'up' | 'down'): Promise<boolean | null> {
    return this.run<boolean | null>(`scroll(${ref ?? 0}, ${JSON.stringify(to)})`, null)
  }

  has(text: string): Promise<boolean> {
    return this.run(`has(${JSON.stringify(text)})`, false)
  }

  back(): boolean {
    const nav = this.web.page()?.navigationHistory
    if (!nav?.canGoBack()) return false
    nav.goBack()
    return true
  }

  reload(): void {
    this.web.page()?.reload()
  }

  /** 문서가 다 열리고 글과 요소의 수가 세 번 이어서 같을 때까지. 새 창이 열리는 중이면 그 창의 주소가 정해질 때까지 */
  async settle(ms: number): Promise<void> {
    const end = Date.now() + ms
    let last = ''
    let same = 0
    await sleep(120)
    while (Date.now() < end) {
      const wc = this.web.page()
      if (!wc && !this.web.opening()) return
      const m = wc && !this.web.opening() && !wc.isLoadingMainFrame() ? await this.run<{ ready: string; len: number } | null>('measure()', null, Math.max(200, end - Date.now())) : null
      const now = m && m.ready === 'complete' ? `${wc!.getURL()} ${m.len}` : ''
      same = now && now === last ? same + 1 : 0
      last = now
      if (same >= 2) return
      await sleep(Math.min(200, Math.max(1, end - Date.now())))
    }
  }

  control(on: { name: string } | null): void {
    this.web.control(on)
    if (on) return
    for (const wc of this.attached) {
      if (wc.isDestroyed()) continue
      void this.run('hideCursor()', false, 1000, wc)
      try {
        if (wc.debugger.isAttached()) wc.debugger.detach()
      } catch {
        // 이미 떨어짐
      }
    }
    this.attached.clear()
  }

  onStop(cb: (why: 'stop' | 'closed') => void): void {
    this.web.onHalt = cb
  }

  private mouse(type: 'mouseMoved' | 'mousePressed' | 'mouseReleased', x: number, y: number, clickCount: number): Promise<unknown> {
    return this.cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount }, undefined)
  }

  private run<T>(code: string, none: T, ms = SCRIPT_MS, wc = this.web.page()): Promise<T> {
    if (!wc) return Promise.resolve(none)
    return within(wc.executeJavaScriptInIsolatedWorld(PAGE_WORLD, [{ code: `${PAGE_SETUP};globalThis.__krillspace.${code}` }], true) as Promise<T>, ms, none)
  }

  private async cdp<T>(method: string, params: Record<string, unknown>, none: T, ms = INPUT_MS): Promise<T> {
    const wc = this.web.page()
    if (!wc) return none
    try {
      if (!wc.debugger.isAttached()) {
        wc.debugger.attach('1.3')
        this.attached.add(wc)
        // 앱 브라우저가 앞에 없어도 페이지는 초점이 있는 것처럼(초점을 잃으면 닫히는 목록 등)
        await within(wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }), INPUT_MS, undefined)
      }
      return await within(wc.debugger.sendCommand(method, params) as Promise<T>, ms, none)
    } catch {
      return none
    }
  }
}
