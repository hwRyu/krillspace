// 플러그인 웹 읽기(browser.ts)의 Electron 쪽: 로그인이 유지되는 세션 하나와, 읽을 때마다 여는 숨은 창, 사용자가 로그인하는 보이는 창.
// - 세션 WEB_PARTITION은 디스크에 남는다(쿠키는 Chromium이 OS 키 저장소로 잠근다). 권한 요청·내려받기는 모두 막는다.
// - 숨은 창: 프리로드(web.js)가 alert·confirm·prompt를 막고, 새 창은 열지 않는다. 페이지의 스크립트는 돈다(나중에 불러오는 화면을 읽으려고).
//   글이 더 늘지 않고 문서가 다 열릴 때까지(선택자를 주었으면 그것이 나올 때까지) 기다린 뒤, 주 프레임과 허락한 출처의 하위 프레임에서 글을 뽑는다.
//   허락하지 않은 출처(SSO 로그인 등)에 머물거나 보이는 암호 칸이 있으면 잠깐 더 보고 그대로 돌려준다(browser.ts가 PLUGIN-0050으로).
// - 앱 브라우저(로그인할 때 쓰는 작은 브라우저 창): 위에 주소 줄(뒤로·앞으로·새로 고침·주소 칸), 아래에 페이지. 창은 하나만 열고 다시 부르면 그 창에서 연다.
//   세션은 숨은 창과 같아서 여기서 로그인하면 플러그인이 로그인된 채로 읽는다. 제목에 지금 주소의 호스트를 늘 보인다. SSO가 띄우는 창은 같은 세션으로 연다.

import { BaseWindow, BrowserWindow, ipcMain, session, WebContentsView, type Session } from 'electron'
import { join } from 'node:path'
import { t } from '../../shared/i18n'
import { webAddress, type PageRead, type WebLoader } from './browser'

export const WEB_PARTITION = 'persist:krillspace-browser'
/** 글이 늘지 않는지 보는 간격과, 몇 번 같아야 다 열렸다고 보는가 */
const POLL_MS = 400
/** 페이지 안에서 한 번 살피는 데 기다리는 가장 긴 시간(멈춘 페이지·프레임) */
const PROBE_MS = 3000
const STABLE = 2

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** 앱 브라우저의 주소 줄 높이 */
const BAR_H = 44

const esc = (x: string) => x.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** 앱 브라우저의 주소 줄 화면(그림은 SVG, 글은 앱의 언어로) */
function barHtml(): string {
  const icon = (d: string) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`
  const btn = (id: string, label: string, d: string) => `<button id="${id}" title="${esc(label)}" aria-label="${esc(label)}">${icon(d)}</button>`
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
:root { color-scheme: light dark; --bg: #f4f4f5; --fg: #27272a; --line: #d4d4d8; --field: #fff; --hover: #e4e4e7; }
@media (prefers-color-scheme: dark) { :root { --bg: #232326; --fg: #e4e4e7; --line: #3f3f46; --field: #18181b; --hover: #34343a; } }
html, body { margin: 0; height: 100%; background: var(--bg); color: var(--fg); font: 13px system-ui, -apple-system, "Segoe UI", sans-serif; }
body { display: flex; align-items: center; gap: 4px; padding: 0 8px; box-sizing: border-box; border-bottom: 1px solid var(--line); }
button { width: 30px; height: 30px; display: grid; place-items: center; border: 0; border-radius: 7px; background: none; color: inherit; cursor: pointer; flex: none; }
button:hover:not(:disabled) { background: var(--hover); }
button:disabled { opacity: .35; cursor: default; }
form { flex: 1; display: flex; }
input { flex: 1; height: 30px; padding: 0 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--field); color: inherit; font: inherit; outline: none; }
input:focus { border-color: #3b82f6; }
</style></head><body>
${btn('back', t('Back'), '<path d="M15 18l-6-6 6-6"/>')}
${btn('forward', t('Forward'), '<path d="M9 18l6-6-6-6"/>')}
${btn('reload', t('Reload'), '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>')}
<form id="f"><input id="url" spellcheck="false" autocomplete="off" placeholder="${esc(t('Enter an address'))}" aria-label="${esc(t('Address'))}"></form>
<script>
const $ = (id) => document.getElementById(id)
let loading = false, editing = false
$('back').onclick = () => bar.back()
$('forward').onclick = () => bar.forward()
$('reload').onclick = () => (loading ? bar.stop() : bar.reload())
$('f').onsubmit = (e) => { e.preventDefault(); editing = false; bar.go($('url').value); $('url').blur() }
$('url').onfocus = () => { editing = true; $('url').select() }
$('url').onblur = () => { editing = false }
bar.onState((s) => {
  if (!editing) $('url').value = s.url
  $('back').disabled = !s.back
  $('forward').disabled = !s.forward
  loading = s.loading
})
</script></body></html>`
}

/** 페이지 안에서 돌릴 글. 선택자는 JSON으로만 넣는다 */
function probeScript(selector: string | undefined, take: boolean, links: boolean): string {
  return `(() => {
    const sel = ${JSON.stringify(selector ?? null)};
    const root = sel ? document.querySelector(sel) : document.body;
    const pw = Array.from(document.querySelectorAll('input[type=password]')).some((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; });
    const text = root ? (root.innerText || '') : '';
    const out = { ready: document.readyState, found: !!root, len: text.length, pw, title: document.title || '' };
    if (${take}) out.text = text;
    if (${links} && root) out.links = Array.from(root.querySelectorAll('a[href]')).slice(0, 500).map((a) => ({ text: (a.innerText || '').trim().slice(0, 300), href: String(a.href).slice(0, 2000) }));
    return out;
  })()`
}

/** 하위 프레임(출처를 가리지 않음)에 보이는 암호 칸이 있는가 */
async function framePassword(wc: Electron.WebContents, left: () => number): Promise<boolean> {
  const check = `Array.from(document.querySelectorAll('input[type=password]')).some((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; })`
  let frames: Electron.WebFrameMain[] = []
  try {
    frames = wc.mainFrame.framesInSubtree.filter((f) => f !== wc.mainFrame)
  } catch {
    return false
  }
  // 멈춘 프레임이 있어도 남은 시간(PROBE_MS까지)만 기다린다
  const ms = Math.min(PROBE_MS, left() + 200)
  const seen = await Promise.all(frames.map((f) => Promise.race([(f.executeJavaScript(check, true) as Promise<unknown>).catch(() => false), sleep(ms).then(() => false)])))
  return seen.some((x) => x === true)
}

interface Probe {
  ready: string
  found: boolean
  len: number
  pw: boolean
  title: string
  text?: string
  links?: { text: string; href: string }[]
}

export class ElectronWeb implements WebLoader {
  private ses?: Session

  constructor(private readonly d: { preloadDir: string }) {}

  session(): Session {
    if (this.ses) return this.ses
    const ses = session.fromPartition(WEB_PARTITION)
    // 앱 이름이 든 사용자 에이전트를 받지 않는 사이트가 있어 보통 Chrome처럼 보낸다
    ses.setUserAgent(ses.getUserAgent().replace(/\s(?:Electron|Krillspace|krillspace)\/\S+/g, ''))
    ses.setPermissionRequestHandler((_wc, _perm, done) => done(false))
    ses.setPermissionCheckHandler(() => false)
    ses.on('will-download', (e) => e.preventDefault())
    this.ses = ses
    return ses
  }

  async read(url: string, o: { selector?: string; links: boolean; timeoutMs: number; allowed(url: string): boolean }): Promise<PageRead> {
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        session: this.session(),
        preload: join(this.d.preloadDir, 'web.js'),
        // 하위 프레임(iframe)에도 프리로드를 붙여 alert·confirm을 막는다(샌드박스라 Node는 없다)
        nodeIntegrationInSubFrames: true,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
        spellcheck: false,
        images: false,
      },
    })
    const wc = win.webContents
    wc.setAudioMuted(true)
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    let status: number | undefined
    let failed = false
    wc.on('did-navigate', (_e, _url, code) => (status = code > 0 ? code : status))
    // -3(ABORTED)은 넘겨주기 중에 생기므로 실패로 보지 않는다
    wc.on('did-fail-load', (_e, code, _desc, _url, isMain) => isMain && code !== -3 && (failed = true))
    const deadline = Date.now() + o.timeoutMs
    // 페이지가 멈춰도(무한 루프, 알림창) 기다림이 정한 시간을 넘지 않게: 페이지 안에서 돌리는 것은 모두 남은 시간 안에서만 기다린다
    const left = () => Math.max(0, deadline - Date.now())
    const within = <T,>(p: Promise<T>, ms: number, none: T): Promise<T> => Promise.race([p.catch(() => none), sleep(ms).then(() => none)])
    const run = <T,>(f: Electron.WebFrameMain, code: string, none: T, ms = Math.min(PROBE_MS, left() + 200)) => within(f.executeJavaScript(code, true) as Promise<T>, ms, none)
    /** 주 프레임과 허락한 출처의 하위 프레임(그룹웨어는 내용을 iframe에 두는 일이 많다) */
    const frames = () => {
      try {
        return wc.mainFrame.framesInSubtree.filter((f) => f === wc.mainFrame || o.allowed(f.url))
      } catch {
        return []
      }
    }
    try {
      await within(wc.loadURL(url), o.timeoutMs, undefined)
      let last = -1
      let same = 0
      let settled = false
      while (left() > 0 && !win.isDestroyed() && !failed) {
        // 프레임마다 살핀다: 선택자는 어느 프레임에 있어도 되고, 글 길이는 모두 더해 늘지 않는지 본다
        const ps = (await Promise.all(frames().map((f) => run<Probe | null>(f, probeScript(o.selector, false, false), null)))).filter((x): x is Probe => !!x)
        const main = ps[0]
        if (main) {
          const pw = ps.some((x) => x.pw) || (await framePassword(wc, left))
          const found = ps.some((x) => x.found)
          const len = ps.reduce((n, x) => n + x.len, 0)
          // 로그인 화면(허락하지 않은 출처, 보이는 암호 칸)이어도 넘어가는 중일 수 있으니 바뀌지 않을 때까지 본다
          const done = main.ready === 'complete' && (found || !o.selector || pw || !o.allowed(wc.getURL()))
          same = done && len === last ? same + 1 : 0
          last = len
          if (same >= STABLE) {
            settled = true
            break
          }
        }
        await sleep(Math.min(POLL_MS, left()))
      }
      if (win.isDestroyed()) return { url, title: '', text: '', password: false, found: false, failed: true }
      const at = wc.getURL() || url
      // 주 프레임과, 허락한 출처의 하위 프레임(그룹웨어는 내용을 iframe에 두는 일이 많다)
      // 글을 뽑는 것은 정한 시간이 지났어도 잠깐(PROBE_MS) 더 준다. 멈춘 프레임은 건너뛴다
      const got = (await Promise.all(frames().map((f) => run<Probe | null>(f, probeScript(o.selector, true, o.links), null, PROBE_MS)))).filter((x): x is Probe => !!x)
      const main = got[0]
      const hit = o.selector ? got.filter((g) => g.found).slice(0, 1) : got.filter((g) => g.text)
      return {
        url: at,
        title: main?.title ?? '',
        text: hit.map((g) => g.text ?? '').join('\n\n'),
        ...(o.links ? { links: hit.flatMap((g) => g.links ?? []) } : {}),
        ...(status !== undefined ? { status } : {}),
        password: got.some((g) => g.pw) || (await framePassword(wc, () => PROBE_MS)),
        found: hit.length > 0,
        ...(failed ? { failed } : {}),
        ...(!settled && !failed ? { timedOut: true } : {}),
      }
    } finally {
      // 떠날 때 묻는 페이지(beforeunload)가 있어도 닫히게 없앤다
      if (!win.isDestroyed()) win.destroy()
    }
  }

  /** 앱 브라우저를 연다(이미 열려 있으면 그 창에서 url을 연다). 사용자가 창을 닫으면 끝난다 */
  login(url?: string, o: { inactive?: boolean } = {}): Promise<void> {
    if (this.box && !this.box.win.isDestroyed()) {
      const box = this.box
      if (url) box.go(url)
      if (box.win.isMinimized()) box.win.restore()
      if (o.inactive) box.win.showInactive()
      else box.win.focus()
      return box.closed
    }
    const box = this.openBox(url, o.inactive)
    this.box = box
    return box.closed
  }

  private box?: { win: BaseWindow; go(url: string): void; closed: Promise<void> }

  private openBox(first?: string, inactive = false): { win: BaseWindow; go(url: string): void; closed: Promise<void> } {
    const ses = this.session()
    const prefs = { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false }
    const win = new BaseWindow({ width: 1100, height: 820, minWidth: 480, minHeight: 320, autoHideMenuBar: true, show: !inactive, title: `${t('App browser')} (Krillspace)` })
    // 읽다가 로그인이 필요해 앱이 연 창은 앞으로 가져오지 않는다(입력하던 곳의 글자를 빼앗지 않게)
    if (inactive) win.showInactive()
    const bar = new WebContentsView({ webPreferences: { preload: join(this.d.preloadDir, 'webbar.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } })
    const page = new WebContentsView({ webPreferences: prefs })
    win.contentView.addChildView(bar)
    win.contentView.addChildView(page)
    const layout = () => {
      if (win.isDestroyed()) return
      const { width, height } = win.getContentBounds()
      bar.setBounds({ x: 0, y: 0, width, height: BAR_H })
      page.setBounds({ x: 0, y: BAR_H, width, height: Math.max(0, height - BAR_H) })
    }
    layout()
    win.on('resize', layout)
    const wc = page.webContents
    const state = () => {
      if (win.isDestroyed() || bar.webContents.isDestroyed() || wc.isDestroyed()) return
      const u = wc.getURL()
      let host = ''
      try {
        host = new URL(u).host
      } catch {
        host = ''
      }
      // 제목에는 늘 지금 주소의 호스트(페이지가 정한 제목만으로는 어디인지 알 수 없다)
      win.setTitle(`${host ? `${host} — ` : ''}${t('App browser')} (Krillspace)`)
      bar.webContents.send('webbar-state', { url: u === 'about:blank' ? '' : u, back: wc.navigationHistory.canGoBack(), forward: wc.navigationHistory.canGoForward(), loading: wc.isLoading() })
    }
    for (const ev of ['did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading', 'page-title-updated'] as const) wc.on(ev as 'did-stop-loading', state)
    bar.webContents.on('did-finish-load', state)
    // SSO가 여는 창은 같은 세션의 창으로
    wc.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: prefs } }))
    const go = (input: string) => {
      const url = webAddress(input)
      if (url) void wc.loadURL(url).catch(() => undefined)
    }
    const onBar = (e: Electron.IpcMainEvent, kind: unknown, value: unknown) => {
      if (e.sender !== bar.webContents || wc.isDestroyed()) return
      if (kind === 'go' && typeof value === 'string') go(value)
      else if (kind === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
      else if (kind === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
      else if (kind === 'reload') wc.reload()
      else if (kind === 'stop') wc.stop()
    }
    ipcMain.on('webbar', onBar)
    const closed = new Promise<void>((resolve) => {
      win.on('closed', () => {
        ipcMain.removeListener('webbar', onBar)
        if (!wc.isDestroyed()) wc.close()
        if (!bar.webContents.isDestroyed()) bar.webContents.close()
        if (this.box?.win === win) this.box = undefined
        resolve()
      })
    })
    void bar.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(barHtml())}`).catch(() => undefined)
    if (first) go(first)
    else bar.webContents.once('did-finish-load', () => bar.webContents.focus())
    return { win, go, closed }
  }

  async clear(origin: string): Promise<number> {
    const ses = this.session()
    const wild = origin.startsWith('https://*.')
    const host = wild ? origin.slice('https://*.'.length) : new URL(origin).hostname
    // 그 호스트의 쿠키와 그 위 도메인의 쿠키(SSO가 .회사.com에 두는 것). *.x면 x 아래 모두
    const hit = (domain: string) => {
      const d = domain.replace(/^\./, '')
      return d === host || host.endsWith(`.${d}`) || (wild && d.endsWith(`.${host}`))
    }
    const all = await ses.cookies.get({})
    let n = 0
    for (const c of all) {
      if (!c.domain || !hit(c.domain)) continue
      await ses.cookies.remove(`https://${c.domain.replace(/^\./, '')}${c.path ?? '/'}`, c.name).catch(() => undefined)
      n++
    }
    if (!wild) await ses.clearStorageData({ origin, storages: ['localstorage', 'indexdb', 'serviceworkers', 'cachestorage'] }).catch(() => undefined)
    return n
  }
}
