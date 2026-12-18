// 플러그인 웹 읽기(browser.ts)의 Electron 쪽: 로그인이 유지되는 세션 하나와, 읽을 때마다 여는 숨은 창, 사용자가 로그인하는 보이는 창.
// - 세션 WEB_PARTITION은 디스크에 남는다(쿠키는 Chromium이 OS 키 저장소로 잠근다). 권한 요청·내려받기는 모두 막는다.
// - 숨은 창: 프리로드(web.js)가 alert·confirm·prompt를 막고, 새 창은 열지 않는다. 페이지의 스크립트는 돈다(나중에 불러오는 화면을 읽으려고).
//   글이 더 늘지 않고 문서가 다 열릴 때까지(선택자를 주었으면 그것이 나올 때까지) 기다린 뒤, 주 프레임과 허락한 출처의 하위 프레임에서 글을 뽑는다.
//   허락하지 않은 출처(SSO 로그인 등)에 머물거나 보이는 암호 칸이 있으면 잠깐 더 보고 그대로 돌려준다(browser.ts가 PLUGIN-0050으로).
// - 보이는 로그인 창: 제목에 지금 주소의 호스트를 늘 보인다(어디에 입력하는지 알게). SSO가 띄우는 창은 같은 세션으로 연다.

import { BrowserWindow, session, type Session } from 'electron'
import { join } from 'node:path'
import { t } from '../../shared/i18n'
import type { PageRead, WebLoader } from './browser'

export const WEB_PARTITION = 'persist:krillspace-browser'
/** 글이 늘지 않는지 보는 간격과, 몇 번 같아야 다 열렸다고 보는가 */
const POLL_MS = 400
const STABLE = 2

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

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
    try {
      await Promise.race([wc.loadURL(url).catch(() => undefined), sleep(o.timeoutMs)])
      let last = -1
      let same = 0
      while (Date.now() < deadline && !win.isDestroyed() && !failed) {
        const p = (await wc.executeJavaScript(probeScript(o.selector, false, false), true).catch(() => null)) as Probe | null
        if (p) {
          // 로그인 화면(허락하지 않은 출처, 보이는 암호 칸)이어도 넘어가는 중일 수 있으니 바뀌지 않을 때까지 본다
          const done = p.ready === 'complete' && (p.found || !o.selector || p.pw || !o.allowed(wc.getURL()))
          same = done && p.len === last ? same + 1 : 0
          last = p.len
          if (same >= STABLE) break
        }
        await sleep(POLL_MS)
      }
      if (win.isDestroyed()) return { url, title: '', text: '', password: false, found: false, failed: true }
      const at = wc.getURL() || url
      // 주 프레임과, 허락한 출처의 하위 프레임(그룹웨어는 내용을 iframe에 두는 일이 많다)
      const frames = wc.mainFrame.framesInSubtree.filter((f) => f === wc.mainFrame || o.allowed(f.url))
      const got: Probe[] = []
      for (const f of frames) {
        const p = (await f.executeJavaScript(probeScript(o.selector, true, o.links), true).catch(() => null)) as Probe | null
        if (p) got.push(p)
      }
      const main = got[0]
      const hit = o.selector ? got.filter((g) => g.found).slice(0, 1) : got.filter((g) => g.text)
      return {
        url: at,
        title: main?.title ?? '',
        text: hit.map((g) => g.text ?? '').join('\n\n'),
        ...(o.links ? { links: hit.flatMap((g) => g.links ?? []) } : {}),
        ...(status !== undefined ? { status } : {}),
        password: got.some((g) => g.pw),
        found: hit.length > 0,
        ...(failed ? { failed } : {}),
      }
    } finally {
      // 떠날 때 묻는 페이지(beforeunload)가 있어도 닫히게 없앤다
      if (!win.isDestroyed()) win.destroy()
    }
  }

  login(url: string): Promise<void> {
    const ses = this.session()
    const prefs = { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false }
    const win = new BrowserWindow({ width: 1000, height: 780, autoHideMenuBar: true, title: t('Sign in'), webPreferences: prefs })
    const wc = win.webContents
    // 제목에는 늘 지금 주소의 호스트(페이지가 정한 제목만으로는 어디인지 알 수 없다)
    const title = () => {
      if (win.isDestroyed()) return
      let host = ''
      try {
        host = new URL(wc.getURL()).host
      } catch {
        host = ''
      }
      win.setTitle(`${host} — ${t('Sign in')} (Krillspace)`)
    }
    win.on('page-title-updated', (e) => (e.preventDefault(), title()))
    wc.on('did-navigate', title)
    wc.on('did-navigate-in-page', title)
    // SSO가 여는 창은 같은 세션의 창으로
    wc.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: prefs } }))
    return new Promise((resolve) => {
      win.on('closed', () => resolve())
      void win.loadURL(url).catch(() => undefined)
    })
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
