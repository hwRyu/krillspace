// 빌드한 앱을 실제로 띄워 확인한다. 앱 데이터 폴더와 노트 폴더는 임시 폴더를 쓴다.
//   npm run e2e
import { crc32, deflateSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { execFileSync, spawn } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { _electron as electron, type Page } from 'playwright-core'
import { createECDH, randomBytes } from 'node:crypto'
import { signerFromSeed } from '../src/main/format/crypto'
import { hashFiles, readManifest, walk } from '../src/main/plugins/bundle'
import { fingerprint, keyText, makeSig, SIG_FILE } from '../src/main/plugins/signature'
import { sampleBigXlsx, sampleDocx, sampleHwp, samplePptx, sampleXlsx } from './samples'
import { applyRef, builtinTools, DOC_PATHS, renderRef } from './plugin-ref'
import type { CommandRef } from '../src/main/plugins/reference'
import type { AgentRun, AgentSchedule, MobileStatus, WorkspaceInfo } from '../src/shared/api'
import { startRelay } from '../src/relay/node'
import { PLUGIN_SPEC } from '../src/shared/plugins'

// 메시지 없는 assert.ok가 실패하면 Node가 원본 코드를 읽어 글을 만들다 멈출 수 있다(윈도우 CI에서 30분 멈춤, watchdog도 못 돎). 기본 메시지를 준다(줄 번호는 스택에 남음)
const okRaw = assert.ok
assert.ok = ((v: unknown, m?: string | Error) => okRaw(v, m ?? '조건이 거짓')) as typeof assert.ok

/** 시험 터미널의 셸. 시험이 sh 문법으로 치므로 윈도우에서는 Git for Windows의 bash(Actions 윈도우 기기에 깔려 있음) */
/** 편집기의 문서 처음·끝으로 가는 키(맥은 ⌘↑↓, 윈도우·리눅스는 Ctrl+Home/End) */
const DOC_START = process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home'
const DOC_END = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End'
/** 노트 편집기. 파일 탭의 글 파일 보기(읽기만 하는 CodeMirror)가 숨은 채 남아 있을 수 있어 보이고 쓸 수 있는 것만 */
const EDITOR = '.cm-content:visible:not([aria-readonly=true])'
const E2E_SHELL = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/sh'

const root = mkdtempSync(join(tmpdir(), 'krillspace-e2e-'))
const vault = join(root, 'vault')
const data = join(root, 'data')
const shots = join(process.cwd(), 'e2e-out')
mkdirSync(vault, { recursive: true })
mkdirSync(shots, { recursive: true })
writeFileSync(join(vault, '기존 노트.md'), '# 기존 노트\n\n앱을 켜기 전에 있던 파일\n')
/** 시험용 PNG. px는 픽셀의 색(RGBA) */
function png(w: number, h: number, px: (x: number, y: number) => number[]): Buffer {
  const raw = Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.from([0, ...Array.from({ length: w }, (_, x) => px(x, y)).flat()])))
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

/** AI가 보여 줄 것: 투명한 32px 아이콘 둘, 큰 그림 하나, 글 파일 */
function makeShots(vault: string): void {
  const dir = join(vault, 'e2e-shots')
  mkdirSync(dir, { recursive: true })
  const icon = (c: number[]) => png(32, 32, (x, y) => ((x - 15.5) ** 2 + (y - 15.5) ** 2 < 150 && !(y === 12 && (x === 12 || x === 19)) ? c : [0, 0, 0, 0]))
  writeFileSync(join(dir, 'icon-a.png'), icon([230, 90, 60, 255]))
  writeFileSync(join(dir, 'icon-b.png'), icon([60, 120, 230, 255]))
  writeFileSync(join(dir, 'wide.png'), png(900, 500, (x, y) => [x >> 2, 120, y >> 1, 255]))
  writeFileSync(join(dir, 'memo.txt'), 'e2e-shots-memo')
}

// 예전 판이 노트 폴더에 넣은 연결 설정. 켜면 이 앱의 항목만 빠지고 다른 서버는 남는다
const OLD_ENTRY = { type: 'http', url: '${KRILLSPACE_MCP_URL}', headers: { Authorization: 'Bearer ${KRILLSPACE_MCP_TOKEN}' } }
const OTHER_MCP = { jira: { type: 'http', url: 'https://jira.example/mcp' } }
writeFileSync(join(vault, '.mcp.json'), JSON.stringify({ mcpServers: { ...OTHER_MCP, krillspace: OLD_ENTRY } }))

// 파일 검색용 폴더. 임시 폴더는 Spotlight가 색인하지 않으므로 이 폴더를 직접 훑게 한다(KRILLSPACE_FILE_ROOTS)
const filesDir = join(root, 'files')
// 파일 탭의 "휴지통으로 보내기"가 진짜 휴지통 대신 옮기는 곳(KRILLSPACE_TRASH_DIR)
const trashDir = join(root, 'trash')
mkdirSync(join(filesDir, '받은 것'), { recursive: true })
mkdirSync(trashDir, { recursive: true })
// 파일 탭 탐색기의 복사·옮기기·이름 바꾸기·휴지통 시험용(다른 검색에 걸리지 않는 이름)
mkdirSync(join(filesDir, '상자'), { recursive: true })
writeFileSync(join(filesDir, '상자', '사과.txt'), '사과')
writeFileSync(join(filesDir, '상자', '배.txt'), '배')
writeFileSync(join(filesDir, '받은 것', '견적 설명.txt'), '견적 조건은 다음과 같습니다.\n납기 2주\n')
// 노트 폴더 밖의 MD 파일: 노트 탭에 파일 탭으로 열고, 상대 경로 링크로 옆 문서에 간다
writeFileSync(join(filesDir, '받은 것', '작업 안내.md'), '# 작업 안내\n\n다음 단계는 [다음 문서](다음%20문서.md)를 봅니다.\n')
writeFileSync(join(filesDir, '받은 것', '다음 문서.md'), '# 다음 문서\n\n두 번째 문서의 본문\n')
writeFileSync(join(filesDir, '견적 도면.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
writeFileSync(join(filesDir, '견적 계약.pdf'), tinyPdf('Krillspace PDF preview'))
writeFileSync(join(filesDir, '견적 메모.md'), '# 견적 메모\n\n- **굵게** 적은 항목\n')
writeFileSync(join(filesDir, '견적 양식.docx'), 'docx가 아닌 내용')
writeFileSync(
  join(filesDir, '견적 배치도.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#dbeafe"/><circle cx="160" cy="100" r="60" fill="#2563eb"/><script>document.title="svg-script-ran"</script></svg>',
)
writeFileSync(join(filesDir, '견적 통화.wav'), silentWav(1))

/** 소리 없는 WAV(8kHz, 8비트, 한 채널) */
function silentWav(seconds: number): Buffer {
  const n = 8000 * seconds
  const b = Buffer.alloc(44 + n, 0x80)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + n, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24)
  b.writeUInt32LE(8000, 28)
  b.writeUInt16LE(1, 32)
  b.writeUInt16LE(8, 34)
  b.write('data', 36)
  b.writeUInt32LE(n, 40)
  return b
}

/** 글자 한 줄이 든 작은 PDF */
function tinyPdf(text: string): Buffer {
  const stream = `BT /F1 20 Tf 20 60 Td (${text}) Tj ET`
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((o, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

// 문서 미리보기용 파일. 이름을 "보고"로 시작해 위의 파일들과 따로 찾는다
writeFileSync(join(filesDir, '보고 문서.docx'), sampleDocx('분기 보고서', '문서 미리보기 본문입니다.'))
writeFileSync(join(filesDir, '보고 시트.xlsx'), sampleXlsx())
writeFileSync(join(filesDir, '보고 큰 시트.xlsx'), sampleBigXlsx(2500))
writeFileSync(join(filesDir, '보고 발표.pptx'), samplePptx(['발표 제목', '둘째 장 제목']))
writeFileSync(join(filesDir, '보고 옛문서.doc'), '옛 형식')
// macOS에 든 textutil로 Apple이 만든 docx도 하나 둔다(직접 만든 최소 파일 말고 다른 프로그램이 만든 파일)
let appleDocx = false
if (process.platform === 'darwin') {
  try {
    writeFileSync(join(root, 'apple.html'), '<html><head><meta charset="utf-8"></head><body><h1>Apple 문서 제목</h1><p>textutil이 만든 <b>굵은 글자</b> 문단</p><table border="1"><tr><td>칸 하나</td><td>칸 둘</td></tr></table></body></html>')
    execFileSync('/usr/bin/textutil', ['-convert', 'docx', '-output', join(filesDir, '보고 애플.docx'), join(root, 'apple.html')])
    appleDocx = true
  } catch {
    console.log('· (건너뜀) textutil로 docx를 만들지 못함')
  }
}

// KRILLSPACE_SHELL: 사용자의 셸 설정에 기대지 않게 sh를 띄운다
// KRILLSPACE_SYNC_*: 피어 연결은 이 컴퓨터 안에서만 하고 LAN 탐색은 끈다(포트는 폰의 채팅 시험이 워크스페이스를 만들 때 처음 열린다)
const env = {
  ...process.env,
  KRILLSPACE_DATA_DIR: data,
  KRILLSPACE_VAULT: vault,
  KRILLSPACE_FILE_ROOTS: filesDir,
  KRILLSPACE_TRASH_DIR: trashDir,
  // 파일 내용 색인을 곧바로 만든다(보통은 켜고 20초 뒤)
  KRILLSPACE_CONTENT_DELAY_MS: '300',
  KRILLSPACE_SHELL: E2E_SHELL,
  // 대화마다 고르는 AI(claude·codex)는 이 폴더의 가짜로(설정의 명령과 다른 AI를 고른 대화가 진짜를 부르지 않게)
  KRILLSPACE_AGENT_BIN: join(root, 'fake-agent').replace(/\\/g, '/'),
  KRILLSPACE_SYNC_HOST: '127.0.0.1',
  KRILLSPACE_SYNC_PORT: '0',
  KRILLSPACE_SYNC_LAN: '0',
  // 폰 연결은 Tailscale 대신 이 컴퓨터 안에서만 듣는다
  KRILLSPACE_MOBILE_HOST: '127.0.0.1',
  // 터미널 상태를 정하는 시간(멈춤, 작업, 길이)을 줄인다
  KRILLSPACE_TERM_TIMES: '700,400,1500',
  // 화면 글의 처음 언어. 이 시험은 한국어 화면의 글로 단추를 찾는다(영어 화면은 언어 단계가 따로 봄)
  KRILLSPACE_LANG: 'ko',
  // 처음 여는 탭의 튜토리얼은 튜토리얼 단계에서만 띄운다
  KRILLSPACE_TOUR: '0',
  // 시험 중에는 전역 단축키를 잡지 않는다(실제로 쓰는 앱과 부딪치지 않게)
  KRILLSPACE_QUICK_KEY: 'off',
  KRILLSPACE_FIND_KEY: 'off',
  KRILLSPACE_ASK_KEY: 'off',
  KRILLSPACE_EVENT_KEY: 'off',
  // MCP 서버의 OAuth 로그인: 브라우저 대신 이 컴퓨터 안의 시험 권한 서버 주소를 앱이 바로 읽는다
  KRILLSPACE_E2E_BROWSER: 'fetch',
  // 플러그인 웹 읽기(browser: 권한): 시험 서버 http://127.0.0.1을 그 https 권한으로 읽게 한다
  KRILLSPACE_E2E_WEB_LOOPBACK: '1',
  // 처음 켤 때의 사용 안내 노트는 맨 끝 단계에서 새 폴더로 따로 본다(노트 수를 세는 단계와 부딪치지 않게)
  KRILLSPACE_GUIDE: '0',
  // 플러그인이 부를 수 있는 명령의 목록을 쓴다(플러그인 개발 문서의 부록과 견준다)
  KRILLSPACE_DUMP_COMMANDS: join(root, 'commands.json'),
} as Record<string, string>
delete env['ELECTRON_RENDERER_URL']

/** 튜토리얼을 단추로 열어 끝까지 넘긴다. 들른 단계 수를 돌려준다(선택자가 틀려 건너뛴 단계를 잡으려고) */
async function walkTour(page: Page, button: string, tour: string, shot?: string): Promise<number> {
  await page.click(`[data-testid=${button}]`)
  await page.waitForSelector(`[data-testid=${tour}] .tour-bubble`)
  if (shot) await page.screenshot({ path: shot })
  // 이전으로 돌아가고 Esc로 닫는다. 닫으면 본 것으로 적는다
  await page.click('[data-testid=tour-next]')
  await page.waitForSelector(`[data-testid=${tour}] [data-testid=tour-back]`)
  await page.click('[data-testid=tour-back]')
  await page.waitForSelector(`[data-testid=${tour}]:not(:has([data-testid=tour-back]))`)
  await page.keyboard.press('Escape')
  await page.waitForSelector(`[data-testid=${tour}]`, { state: 'detached' })
  // 다시 열어 끝까지
  await page.click(`[data-testid=${button}]`)
  let seen = 0
  for (; seen < 40; seen++) {
    const at = await page.getAttribute(`[data-testid=${tour}]`, 'data-step').catch(() => null)
    if (at === null) break
    await page.click('[data-testid=tour-next]')
    await page.waitForFunction(([sel, prev]) => document.querySelector(sel)?.getAttribute('data-step') !== prev, [`[data-testid=${tour}]`, at] as const)
  }
  return seen
}

async function until<T>(what: string, fn: () => T | undefined | false | Promise<T | undefined | false>, ms = 5000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`시간 초과: ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}
const file = (name: string) => (existsSync(join(vault, name)) ? readFileSync(join(vault, name), 'utf8') : undefined)
const editorText = (page: Page) => page.evaluate(() => (document.querySelector('.cm-content') as HTMLElement | null)?.innerText ?? '')
const step = (s: string) => console.log('·', s)
const invokeOn = <T,>(page: Page, command: string, args: unknown = {}) =>
  page.evaluate(([c, a]) => window.krillspace.invoke(c as string, a, 'e2e'), [command, args] as const) as Promise<{ ok: true; value: T } | { ok: false; error: { code: string } }>
const value = async <T,>(page: Page, command: string, args: unknown = {}): Promise<T> => {
  const r = await invokeOn<T>(page, command, args)
  assert.ok(r.ok, `${command} 실패: ${r.ok ? '' : r.error.code}`)
  return r.value
}
/** 지금 열린 터미널들의 출력(제어 문자를 뺀 글자) */
const termText = async (page: Page): Promise<string> => {
  const list = await value<{ id: string }[]>(page, 'term.list')
  const texts = await Promise.all(list.map((t) => value<{ text: string }>(page, 'term.read', { id: t.id, maxChars: 200000 })))
  return texts.map((t) => t.text).join('\n')
}
/** 헤더를 마음대로 넣은 HTTP 요청의 상태 코드 */
const httpStatus = (url: string, headers: Record<string, string>): Promise<number> =>
  new Promise((resolve, reject) => {
    const u = new URL(url)
    const req = request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }))
  })
const toolText = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0].text)
/** e2e를 돌리는 컴퓨터의 시간대(플러그인의 숨은 창도 같은 것을 씀) */
const toolTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

/** 작은 창(빠른 메모·파일 찾기·AI 질의·일정 추가): 앱이 미리 만들어 둔 것이든 방금 만든 것이든 주소 끝(#이름)으로 찾는다 */
// 기본 업무가 쓸 플러그인에 더한다(설치하거나 켜기만 해서는 업무에 붙지 않는다)
async function useOnDefault(page: Page, id: string): Promise<void> {
  const cfg = (await page.evaluate(() => window.krillspace.invoke('ai.config', {}, 'e2e'))) as { ok: true; value: { projects: { id: string; plugins?: string[] }[] } }
  const cur = cfg.value.projects.find((x) => x.id === 'default')?.plugins ?? []
  if (cur.includes(id)) return
  const r = (await page.evaluate((plugins) => window.krillspace.invoke('ai.saveProject', { id: 'default', plugins }, 'e2e'), [...cur, id])) as { ok: boolean }
  assert.ok(r.ok, `기본 업무에 ${id} 더하기`)
}

const smallWindowOf = (app: Awaited<ReturnType<typeof electron.launch>>, hash: string) => until(`작은 창 ${hash}`, () => app.windows().find((w) => w.url().endsWith(`#${hash}`)))

/**
 * 작은 창은 다른 곳을 누르면 숨는다(core/quick.ts). 시험하는 동안 사람이 다른 앱을 누르면 시험 앱의 작은 창도 숨어
 * 마우스를 올린 이름과 화면 캡처를 끝없이 기다리므로, 시험에서는 OS가 보낸 것만 흘려보낸다
 */
async function keepSmallWindows(app: Awaited<ReturnType<typeof electron.launch>>): Promise<void> {
  // 안에서 함수에 이름을 붙이지 않는다(tsx가 넣는 도우미가 앱 안에는 없다)
  await app.evaluate(({ app, BrowserWindow }) => {
    const bus = app as unknown as NodeJS.EventEmitter
    bus.on('e2e-keep', (w: Electron.BrowserWindow) => {
      if (w.isDestroyed()) return
      for (const l of w.listeners('blur') as ((e?: unknown) => void)[]) {
        if (!String(l).includes('.hide()')) continue
        w.removeListener('blur', l)
        // 시험이 흉내 낸 것(w.emit('blur'), 인자 없음)은 그대로 받는다. OS가 보낸 것에는 이벤트가 딸려 온다
        w.on('blur', ((e?: unknown) => (e ? undefined : l())) as () => void)
      }
    })
    for (const w of BrowserWindow.getAllWindows()) bus.emit('e2e-keep', w)
    // 창을 만든 쪽이 처리를 붙인 다음에
    app.on('browser-window-created', (_e, w) => setImmediate(() => bus.emit('e2e-keep', w)))
  })
}

async function launch(o: { notes?: boolean } = {}) {
  // colorScheme: Playwright는 기본으로 밝은 화면을 흉내 낸다. 앱의 밝기 설정을 보려면 흉내를 끈다
  const app = await electron.launch({ args: ['.'], env, colorScheme: null })
  await keepSmallWindows(app)
  const page = await app.firstWindow()
  page.on('pageerror', (e) => console.error('화면 오류:', e.message))
  await page.waitForSelector('.sidebar')
  // 첫 화면은 작업 탭이다(처음 켤 때 사용 안내 노트를 열면 노트). 시험들은 노트에서 시작한다
  await page.waitForSelector('[data-testid=work-view], [data-testid=tab-notes][aria-selected=true]')
  // notes: false — 앞을 가리는 창(옮긴 PC의 잠금 화면)이 뜰 때는 탭을 누르지 않는다
  if (o.notes !== false) await goTab(page, 'notes')
  return { app, page }
}

/** 파일 보기를 연다(상시 탭이 아니라 ⌘/Ctrl+P 메뉴 동작) */
async function openFiles(app: Awaited<ReturnType<typeof launch>>['app'], page: Awaited<ReturnType<typeof launch>>['page']) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'files.focus'))
  await page.waitForSelector('[data-testid=tab-files][aria-selected=true]')
}

/** 왼쪽 줄의 탭으로 간다. 이미 그 탭이면 누르지 않는다(보고 있는 탭을 다시 누르면 사이드바가 접힌다) */
/** 업무 아래 묶음을 모두 펴 두되(나중에 만든 업무도), 펼친 업무는 그때그때의 지금 업무 하나로 둔다(단추를 첫 것으로 찾는 단계가 지금 업무의 것을 누르게) */
async function expandGroups(page: Page) {
  await page.evaluate(() => localStorage.setItem('krillspace.work.projectFold2', JSON.stringify({ open: {}, groups: {}, all: true })))
  // 목록은 처음 그릴 때 접은 상태를 읽는다: 다른 탭에 갔다 온다
  await goTab(page, 'notes')
  await goTab(page, 'work')
  await page.waitForSelector('[data-testid=project-list] > li.on [data-testid=project-threads-fold][aria-expanded=true]')
}

async function goTab(page: Page, name: string) {
  const sel = `[data-testid=tab-${name}]`
  if ((await page.getAttribute(sel, 'aria-selected')) !== 'true') await page.click(sel)
}

let running: Awaited<ReturnType<typeof launch>>['app'] | undefined

/** 앱을 끄고, 죽지 않고 정상으로 끝났는지 본다(신호로 끝났으면 충돌이다) */
async function quit(app: Awaited<ReturnType<typeof launch>>['app'], what: string) {
  const proc = app.process()
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => proc.once('exit', (code, signal) => resolve({ code, signal })))
  // Playwright의 close는 인스펙터로 끼어들어, 메인이 돌리던 다른 콜백 한가운데에서 app.quit을 부른다.
  // 그 자리에서 창을 닫다가 드물게 Electron이 죽는다(SIGSEGV, 2026-12-16에 한 번 봄). 사람이 끌 때처럼 이벤트 루프의 새 차례에서 끄게 한다.
  await app.evaluate(({ app: a }) => void setImmediate(() => a.quit())).catch(() => undefined)
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 15_000))])
  await app.close().catch(() => undefined)
  assert.deepEqual(await exited, { code: 0, signal: null }, `앱이 정상으로 끝나야 한다: ${what}`)
}

async function main() {
  // 폰 알림을 받는 가짜 푸시 서버(폰 단계)
  const pushed: { url: string; encoding?: string }[] = []
  const pushServer = createServer((req, res) => {
    pushed.push({ url: req.url ?? '', encoding: req.headers['content-encoding'] })
    req.resume()
    res.writeHead(201).end()
  })
  await new Promise<void>((r) => pushServer.listen(0, '127.0.0.1', r))
  pushServer.unref()
  const pushOrigin = `http://127.0.0.1:${(pushServer.address() as { port: number }).port}`
  Object.assign(env, { KRILLSPACE_MOBILE_PUSH: pushOrigin })
  const hwp = await sampleHwp('한글 문서 미리보기')
  writeFileSync(join(filesDir, '보고 한글.hwp'), hwp.hwp)
  writeFileSync(join(filesDir, '보고 한글.hwpx'), hwp.hwpx)

  let { app, page } = await launch()
  running = app

  step('플러그인 개발 문서의 명령 부록이 실제로 등록된 명령과 같다')
  {
    await until('명령 목록 파일', () => existsSync(env['KRILLSPACE_DUMP_COMMANDS']!) || undefined)
    const cmds = JSON.parse(readFileSync(env['KRILLSPACE_DUMP_COMMANDS']!, 'utf8')) as CommandRef[]
    assert.ok(cmds.some((c) => c.id === 'db.query' && c.permission === 'tools:db'), 'DB 도구가 목록에 있어야 한다')
    for (const lang of ['ko', 'en'] as const) {
      const doc = readFileSync(DOC_PATHS[lang], 'utf8')
      assert.equal(applyRef(doc, renderRef(cmds, builtinTools(), lang), lang), doc, `플러그인 개발 문서(${lang})의 명령 부록이 코드와 다릅니다. npx tsx scripts/plugin-ref.ts로 다시 만드세요`)
    }
  }

  step('처음 실행하면 복구 키 만들기를 권한다. 보관을 확인하면 이 기기가 사용자에 묶인다')
  await page.waitForSelector('.dialog')
  await page.click('.dialog button:has-text("복구 키 만들기")')
  const key = (await page.textContent('[data-testid=recovery-key]'))!.trim()
  assert.match(key, /^WA1(-[0-9A-HJKMNP-TV-Z]{4}){14}$/)
  await page.fill('input[aria-label="마지막 네 글자"]', key.endsWith('0000') ? '1111' : '0000')
  await page.click('.dialog button:has-text("보관했습니다")')
  await page.waitForSelector('.toast.error:has-text("CRYPTO-0004")')
  await page.click('.toast.error button:has-text("닫기")')
  await page.fill('input[aria-label="마지막 네 글자"]', key.slice(-4))
  await page.click('.dialog button:has-text("보관했습니다")')
  await page.waitForSelector('.dialog:has-text("복구 키가 준비되었습니다")')
  await page.screenshot({ path: join(shots, '0-recovery.png') })
  await page.click('.dialog button:has-text("닫기")')
  await page.waitForSelector('.dialog', { state: 'detached' })
  const identityFile = readFileSync(join(data, 'identity.json'), 'utf8')
  for (const g of key.split('-').slice(1)) assert.ok(!identityFile.includes(g), '복구 키는 디스크에 남지 않는다')
  assert.equal(await page.locator('.sidebar-foot .warn').count(), 0)

  step('켜기 전에 있던 파일이 목록에 보인다')
  await page.waitForSelector('.notes li:visible:has-text("기존 노트")')

  step('연 노트가 없을 때 파일 보기의 본문은 파일 안내를 보인다(노트 안내가 아님). 왼쪽 메뉴에 처음부터 파일과 이름이 보인다')
  // 메뉴의 기본: 파일도 보이고, 아이콘 아래에 이름이 보인다
  assert.equal((await page.textContent('[data-testid=tab-work] .rail-label'))!.trim(), '작업')
  await page.waitForSelector('[data-testid=tab-files][aria-selected=false] .rail-label:has-text("파일")')
  await openFiles(app, page)
  // 연 파일이 없으면 미리 보기 칸을 접어 탐색기를 넓게 쓴다
  await page.waitForSelector('[data-testid=files-preview-pane][hidden] [data-testid=files-blank]', { state: 'attached' })
  await page.waitForSelector('[data-testid=file-pane]')
  assert.equal(await page.locator('.blank:visible:has-text("노트를 선택하거나")').count(), 0)
  assert.equal(await page.locator('.sidebar-foot:has-text("노트 폴더 열기")').count(), 0)
  await page.screenshot({ path: join(shots, '2b-files-blank.png') })
  await goTab(page, 'notes')

  step('새 노트를 만들고 입력하면 .md 파일로 저장된다')
  await page.click('[data-testid=note-add]')
  await page.waitForSelector('.cm-content')
  await page.click(EDITOR)
  // 목록에서 Enter를 치면 편집기가 다음 줄의 목록 기호를 이어 붙인다
  await page.keyboard.type('# 회의록\n\n- 안건 1\n안건 2')
  await until('새 노트.md 저장', () => file('새 노트.md') === '# 회의록\n\n- 안건 1\n- 안건 2')
  await page.waitForSelector('.state-saved')

  step('제목을 바꾸면 파일명이 바뀐다')
  await page.fill('input.title', '주간 회의: 12/11')
  await page.keyboard.press('Enter')
  await until('파일명 변경', () => file('주간 회의_ 12_11.md') !== undefined && file('새 노트.md') === undefined)
  // 파일명에 쓸 수 없는 글자는 파일명에서만 바뀌고, 화면에는 적은 그대로 보인다
  await page.waitForSelector('.notes li:visible:has-text("주간 회의: 12/11")')
  assert.equal(await page.inputValue('input.title'), '주간 회의: 12/11')

  step('다른 프로그램이 파일을 고치면 편집기에 반영된다')
  const name = '주간 회의_ 12_11.md'
  appendFileSync(join(vault, name), '\n에이전트가 파일에 직접 추가한 줄\n')
  await until('외부 변경 반영', async () => (await editorText(page)).includes('에이전트가 파일에 직접 추가한 줄'))
  await page.screenshot({ path: join(shots, '1-editor.png') })

  step('노트 머리의 돋보기로 이 노트 안에서 글을 찾고 바꾼다')
  await page.click('[data-testid=note-find]')
  await page.waitForSelector('.cm-search input[name=search]:focus')
  await page.keyboard.type('안건')
  // 찾기 칸은 키를 뗄 때 읽는다(시험의 한글 입력은 키 떼기가 없어 End를 한 번 누른다)
  await page.keyboard.press('End')
  await until('찾은 곳 칠함', async () => (await page.locator('.cm-searchMatch').count()) === 2)
  await page.keyboard.press('Enter')
  await until('첫 곳 고름', async () => (await page.locator('.cm-searchMatch-selected').count()) === 1)
  assert.ok((await page.innerText('.cm-search')).includes('모두 바꾸기'), '찾기 창의 말이 한국어다')
  await page.screenshot({ path: join(shots, '1b-note-find.png') })
  await page.click('[data-testid=note-find]')
  await page.waitForSelector('.cm-search', { state: 'detached' })
  assert.ok((await editorText(page)).includes('안건 1'), '찾기만으로는 글이 바뀌지 않는다')

  step('편집 중에 다른 곳이 밖에서 바뀌면 양쪽이 모두 남는다')
  await page.click(EDITOR)
  await page.keyboard.press(DOC_START)
  await page.keyboard.type('맨 위에 사용자가 추가\n')
  appendFileSync(join(vault, name), '맨 아래에 에이전트가 추가\n')
  await until('병합 저장', () => {
    const t = file(name) ?? ''
    return t.startsWith('맨 위에 사용자가 추가\n') && t.endsWith('맨 아래에 에이전트가 추가\n')
  })
  await until('병합 내용이 편집기에', async () => (await editorText(page)).includes('맨 아래에 에이전트가 추가'))
  await page.waitForSelector('.state-saved')

  step('같은 줄을 함께 고치면 충돌을 알리고, 고른 쪽을 남긴다')
  await page.keyboard.press(DOC_START)
  await page.keyboard.type('사용자: ')
  writeFileSync(join(vault, name), (file(name) ?? '').replace('맨 위에 사용자가 추가', '맨 위를 에이전트가 고침'))
  await page.waitForSelector('.conflict')
  await page.screenshot({ path: join(shots, '2-conflict.png') })
  assert.ok((file(name) ?? '').startsWith('맨 위를 에이전트가 고침'), '고르기 전에는 파일을 덮어쓰지 않는다')
  await page.click('button:has-text("내 편집 유지")')
  await until('내 편집으로 저장', () => (file(name) ?? '').startsWith('사용자: 맨 위에 사용자가 추가'))
  await page.waitForSelector('.conflict', { state: 'detached' })

  step('충돌한 곳이 여럿이면 곳마다 다른 쪽을 고를 수 있다')
  writeFileSync(join(vault, name), '첫 줄\n\n가운데\n\n끝 줄\n')
  await until('새 내용 반영', async () => (await editorText(page)).startsWith('첫 줄'))
  await page.waitForSelector('.state-saved')
  await page.click('.cm-line:has-text("첫 줄")')
  await page.keyboard.press('End')
  await page.keyboard.type(' 사용자')
  await page.click('.cm-line:has-text("끝 줄")')
  await page.keyboard.press('End')
  await page.keyboard.type(' 사용자')
  writeFileSync(join(vault, name), '첫 줄 에이전트\n\n가운데\n\n끝 줄 에이전트\n')
  await page.waitForSelector('.conflict')
  await page.click('button:has-text("충돌 검토")')
  await page.waitForSelector('[data-testid=hunk]')
  assert.equal(await page.locator('[data-testid=hunk]').count(), 2)
  assert.ok(await page.locator('button:has-text("선택한 대로 저장")').isDisabled(), '모두 고르기 전에는 저장할 수 없다')
  await page.locator('[data-testid=hunk]').nth(0).locator('button:has-text("내 편집")').click()
  await page.locator('[data-testid=hunk]').nth(1).locator('button:has-text("파일의 변경")').click()
  await page.screenshot({ path: join(shots, '5-hunks.png') })
  await page.click('button:has-text("선택한 대로 저장")')
  await until('선택한 대로 저장', () => file(name) === '첫 줄 사용자\n\n가운데\n\n끝 줄 에이전트\n')
  await page.waitForSelector('.conflict', { state: 'detached' })
  writeFileSync(join(vault, name), '맨 위에 사용자가 추가\n에이전트가 추가\n')
  await until('다음 단계 준비', async () => (await editorText(page)).includes('에이전트가 추가'))
  await page.waitForSelector('.state-saved')

  step('미리보기: 커서가 없는 곳의 마크다운 기호를 가리고, 커서가 들어가면 원문을 보인다')
  const sample = ['미리보기 확인', '', '## 둘째 제목', '', '**굵게**와 *기울임*, ~~취소선~~, `코드`, [링크 글](https://example.com)', '', '- 항목 하나', '- [ ] 할 일', '- [x] 끝낸 일', '', '> 인용한 문장', '', '```', 'const a = 1', '```', '', '---', '', '끝'].join('\n')
  const made = (await page.evaluate((content) => window.krillspace.invoke('note.create', { title: '미리보기', content }, 'e2e'), sample)) as { ok: true; value: { id: string } }
  assert.ok(made.ok)
  await page.click('.notes li:visible:has-text("미리보기")')
  await page.waitForSelector('.cm-md-task')
  const shown = await editorText(page)
  for (const hidden of ['## ', '**', '~~', '`코드`', '](https://example.com)', '> 인용', '---']) assert.ok(!shown.includes(hidden), `가려져야 할 기호: ${hidden}`)
  for (const visible of ['둘째 제목', '굵게', '기울임', '취소선', '링크 글', '항목 하나', '인용한 문장', 'const a = 1']) assert.ok(shown.includes(visible), `보여야 할 글: ${visible}`)
  assert.equal(await page.textContent('.cm-md-link'), '링크 글')
  assert.equal(await page.locator('.cm-md-task').count(), 2)
  assert.equal(await page.locator('.cm-md-bullet').count(), 1)
  assert.equal(await page.locator('.cm-md-code').count(), 3)
  assert.equal(await page.locator('.cm-md-hr').count(), 1)
  await page.screenshot({ path: join(shots, '4-preview.png') })
  // 체크박스를 누르면 원문의 그 글자만 바뀐다
  await page.locator('.cm-md-task').first().click()
  await until('체크박스가 파일에 반영', () => (file('미리보기.md') ?? '').includes('- [x] 할 일'))
  assert.equal(file('미리보기.md'), sample.replace('- [ ] 할 일', '- [x] 할 일'))
  // 제목 줄에 커서를 두면 그 줄은 원문이 보인다
  await page.click('.cm-line:has-text("둘째 제목")')
  await until('원문 표시', async () => (await editorText(page)).includes('## 둘째 제목'))
  assert.ok(!(await editorText(page)).includes('**굵게**'), '다른 줄은 그대로 가려 둔다')
  await page.waitForSelector('.state-saved')

  step('표: 마크다운 표를 표 모양으로 그리고, 행·열을 더하거나 오른쪽 클릭으로 넣고 지운다')
  const tableSample = ['표 확인', '', '| 이름 | 값 |', '| --- | ---: |', '| **가** | 1 |', '', '끝 줄'].join('\n')
  const tableNote = (await page.evaluate((content) => window.krillspace.invoke('note.create', { title: '표', content }, 'e2e'), tableSample)) as { ok: true; value: { id: string } }
  assert.ok(tableNote.ok)
  await page.click('.notes li:visible:has-text("표")')
  await page.waitForSelector('[data-testid=note-table] th:has-text("이름")')
  assert.deepEqual(await page.locator('[data-testid=note-table] td').allInnerTexts(), ['가', '1'])
  assert.ok(!(await editorText(page)).includes('| ---'), '표의 원문 기호가 가려진다')
  await page.hover('[data-testid=note-table] table')
  await page.click('[data-testid=table-add-row]')
  await until('행 추가가 파일에 반영', () => (file('표.md') ?? '').includes('| **가** | 1 |\n|  |  |'))
  await page.waitForFunction(() => document.querySelectorAll('[data-testid=note-table] tbody tr').length === 2)
  await page.click('[data-testid=note-table] td:has-text("가")', { button: 'right' })
  await page.waitForSelector('[data-testid=table-menu]')
  await page.screenshot({ path: join(shots, '4-table-menu.png') })
  await page.click('[data-testid=table-col-right]')
  await until('열 넣기가 파일에 반영', () => (file('표.md') ?? '').includes('| 이름 | 열 3 | 값 |\n| --- | --- | ---: |'))
  await page.hover('[data-testid=note-table] table')
  await page.click('[data-testid=table-add-col]')
  await until('열 추가가 파일에 반영', () => (file('표.md') ?? '').includes('| 이름 | 열 3 | 값 | 열 4 |'))
  await page.click('[data-testid=note-table] td:has-text("가")', { button: 'right' })
  await page.click('[data-testid=table-row-delete]')
  await until('행 지우기가 파일에 반영', () => !(file('표.md') ?? '').includes('**가**'))
  assert.equal(await page.locator('[data-testid=note-table] th').count(), 4)
  await page.screenshot({ path: join(shots, '4-table.png') })
  // 칸을 누르면 원문이 보여 고칠 수 있다
  await page.click('[data-testid=note-table] th:has-text("이름")')
  await until('표의 원문 표시', async () => (await editorText(page)).includes('| --- |'))
  await page.waitForSelector('.state-saved')
  // 붙여 넣어 줄 앞에 공백이 있는 표도, 칸 안의 `코드`도 표로 그린다
  const indented = ['들여쓴 표', '', '  | 속성 | 기본값 | 값 |', '  |---|---|---|', '  | `ParameterNameCase` | `None` | `None` 이름 그대로 / `Lower` 소문자 |', '  | `StoredProcedureCompatMode` | `Y` | 함수 호출 `SELECT * FROM 함수(...)` |', '', '끝 줄'].join('\n')
  assert.ok(((await page.evaluate((content) => window.krillspace.invoke('note.create', { title: '들여쓴 표', content }, 'e2e'), indented)) as { ok: boolean }).ok)
  await page.click('.notes li:visible:has-text("들여쓴 표")')
  await page.waitForSelector('[data-testid=note-table] th:has-text("기본값")')
  assert.deepEqual(await page.locator('[data-testid=note-table] tbody tr:first-child td').allInnerTexts(), ['ParameterNameCase', 'None', 'None 이름 그대로 / Lower 소문자'])
  await page.screenshot({ path: join(shots, '4-table-indented.png') })

  step('mermaid: ```mermaid 블록을 그림으로 그리고, 틀린 글은 까닭을 보이며, 누르면 원문을 연다')
  const mermaidSample = ['mermaid 확인', '', '```mermaid', 'graph TD', '  가[시작] --> 나[끝]', '```', '', '```mermaid', 'graph TD', '  A[닫지 않음', '```', '', '끝 줄'].join('\n')
  const mermaidNote = (await page.evaluate((content) => window.krillspace.invoke('note.create', { title: 'mermaid 확인', content }, 'e2e'), mermaidSample)) as { ok: true; value: { id: string } }
  assert.ok(mermaidNote.ok)
  await page.click('.notes li:visible:has-text("mermaid 확인")')
  await page.waitForSelector('[data-testid=note-mermaid][data-state=ready] svg', { timeout: 30_000 })
  await page.waitForSelector('[data-testid=note-mermaid][data-state=error]')
  assert.equal(await page.locator('[data-testid=note-mermaid]').count(), 2)
  assert.ok((await page.locator('[data-testid=note-mermaid][data-state=ready] svg').textContent())!.includes('시작'), '그림에 노드 글자가 있다')
  assert.match((await page.textContent('[data-testid=note-mermaid][data-state=error]'))!, /그림을 그리지 못했습니다/)
  assert.equal(await page.locator('[data-testid=note-mermaid] script').count(), 0)
  assert.ok(!(await editorText(page)).includes('graph TD'), '그림이 된 블록의 원문은 가려진다')
  await page.screenshot({ path: join(shots, '4-mermaid.png') })
  // 그림을 누르면 그 블록의 원문이 보인다(다른 블록은 그림 그대로)
  await page.click('[data-testid=note-mermaid][data-state=ready]')
  await until('mermaid 원문 표시', async () => (await editorText(page)).includes('가[시작] --> 나[끝]'))
  assert.equal(await page.locator('[data-testid=note-mermaid]').count(), 1)
  assert.equal(file('mermaid 확인.md'), mermaidSample, '보기만으로는 파일이 바뀌지 않는다')

  step('노트 링크를 걸면 역참조가 보인다')
  const notes = (await page.evaluate(() => window.krillspace.invoke('note.list', {}, 'e2e'))) as { ok: true; value: { id: string; title: string }[] }
  const weekly = notes.value.find((n) => n.title.startsWith('주간 회의'))!
  await page.click('.notes li:visible:has-text("기존 노트")')
  await page.waitForSelector('.cm-content:has-text("앱을 켜기 전에 있던 파일")')
  await page.click(EDITOR)
  await page.keyboard.press(DOC_END)
  await page.keyboard.type(`\n관련: [주간 회의](krillspace://note/${weekly.id})\n`)
  await page.waitForSelector('.state-saved')
  await page.click('.notes li:visible:has-text("주간 회의")')
  await page.waitForSelector('.backlinks .chip:has-text("기존 노트")')

  // 클립보드에 글자만 있거나 비어 있을 때만 확인하고, 끝나면 원래 글자로 되돌린다
  const before = await app.evaluate(({ clipboard }) => ({ formats: clipboard.availableFormats(), text: clipboard.readText() }))
  if (before.formats.every((f) => f.startsWith('text/'))) {
    step('링크 복사는 클립보드에 노트 링크를 넣는다')
    await page.click('button:has-text("링크 복사")')
    await page.waitForSelector('.toast.info:has-text("링크를 복사했습니다")')
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText())
    await app.evaluate(({ clipboard }, text) => (text ? clipboard.writeText(text) : clipboard.clear()), before.text)
    assert.equal(copied, `[주간 회의: 12/11](krillspace://note/${weekly.id})`)
  } else console.log('· (건너뜀) 링크 복사: 클립보드에 글자가 아닌 내용이 있어 건드리지 않음')

  step('파일 탭에서 이름과 확장자로 찾는다: 칸마다 경로 줄 끝의 검색 칸, 기본은 지금 폴더와 하위 폴더')
  const invoke = <T,>(command: string, args: unknown) =>
    page.evaluate(([c, a]) => window.krillspace.invoke(c as string, a, 'e2e-file'), [command, args] as const) as Promise<{ ok: true; value: T } | { ok: false; error: { code: string } }>
  await openFiles(app, page)
  assert.equal(await page.locator('.fb-head input').count(), 0, '위에는 검색 칸이 없다')
  await page.fill('input.file-search', '견적')
  await until('찾은 파일 일곱 개', async () => (await page.locator('[data-testid=file-list] li .note-title').count()) === 7)
  // 찾는 곳(이 폴더 | 모든 곳)은 검색 칸 안 오른쪽에 붙어 있고, 기본은 폴더
  await page.waitForSelector('[data-testid=file-find] [data-testid=file-scope-here][aria-checked=true]')
  assert.equal(await page.locator('[data-testid=file-filters] [data-testid=file-scope-here]').count(), 0, '아랫줄에는 찾는 곳이 없다')
  await page.locator('[data-testid=file-find]').screenshot({ path: join(shots, '09a-file-scope.png') })
  assert.ok(await page.isChecked('[data-testid=file-deep]'), '하위 폴더 포함이 기본')
  await page.fill('input.file-search', '견적 ext:txt')
  await until('확장자로 좁힘', async () => (await page.locator('[data-testid=file-list] li .note-title').count()) === 1)
  assert.equal(await page.locator('[data-testid=file-list] li .note-title').innerText(), '견적 설명.txt')
  await page.waitForSelector('[data-testid=file-list] li .note-sub:has-text("받은 것")') // 어느 폴더에 있는지 보인다

  step('파일 탭은 표다: 열 머리글로 늘어놓고, 여러 개 고르고, 왼쪽에서 폴더를 골라 그 안만 본다')
  const rowNames = () => page.locator('[data-testid=file-list] li .note-title').allInnerTexts()
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  await page.fill('input.file-search', '견적')
  await until('찾은 파일 일곱 개', async () => (await rowNames()).length === 7)
  await page.click('[data-testid=file-col-name]')
  await until('이름 순', async () => JSON.stringify(await rowNames()) === JSON.stringify([...(await rowNames())].sort(byName)))
  await page.click('[data-testid=file-col-name]')
  await until('이름 거꾸로', async () => JSON.stringify(await rowNames()) === JSON.stringify([...(await rowNames())].sort(byName).reverse()))
  await page.click('[data-testid=file-col-name]')
  await page.waitForSelector('[data-testid=file-columns] [aria-sort=ascending], [data-testid=file-columns] [aria-sort=descending]', { state: 'detached' })
  const pickKey = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.click('[data-testid=file-list] li[data-testid=file-row] >> nth=0', { modifiers: [pickKey] })
  await page.click('[data-testid=file-list] li[data-testid=file-row] >> nth=2', { modifiers: [pickKey] })
  await page.waitForSelector('[data-testid=file-msg]:has-text("2개 고름")')
  assert.equal(await page.locator('[data-testid=file-list] li.chosen').count(), 2)
  await page.click('[data-testid=file-list] li[data-testid=file-row] >> nth=4', { modifiers: ['Shift'] })
  await page.waitForSelector('[data-testid=file-msg]:has-text("3개 고름")')
  await page.screenshot({ path: join(shots, '04a-file-table.png') })
  // 자판으로 하나씩: Ctrl+↓는 고른 것을 두고 커서만 옮기고, Ctrl+Space가 그 줄을 넣고 뺀다. Ctrl/⌘+A는 모두
  await page.keyboard.press('Control+ArrowDown')
  await page.keyboard.press('Control+Space')
  await page.waitForSelector('[data-testid=file-msg]:has-text("4개 고름")')
  await page.keyboard.press('Control+Space')
  await page.waitForSelector('[data-testid=file-msg]:has-text("3개 고름")')
  await page.keyboard.press('ControlOrMeta+a')
  await until('모두 고름', async () => (await page.locator('[data-testid=file-list] li.chosen').count()) === 7)
  await page.keyboard.press('Escape')

  step('파일 탭 탐색기: 검색 칸을 비우면 폴더 안이 보이고, 두 번 눌러 들어가고 뒤로 나온다')
  const paneRow = (n: number, name: string) => `[data-testid=file-pane][data-pane="${n}"] li[data-testid=file-row]:has-text("${name}")`
  await page.fill('input.file-search', '')
  await page.waitForSelector(`${paneRow(0, '받은 것')}[data-kind=folder]`)
  await page.waitForSelector(paneRow(0, '상자'))
  assert.equal(await page.locator('[data-testid=file-pane]').count(), 1)
  await page.screenshot({ path: join(shots, '04a2-file-folder.png') })
  await page.dblclick(paneRow(0, '받은 것'))
  await page.waitForSelector(paneRow(0, '견적 설명.txt'))
  await page.waitForSelector('[data-testid=file-crumb].on:has-text("받은 것")')
  await page.click('[data-testid=file-back]')
  await page.waitForSelector(paneRow(0, '상자'))
  // 경로 줄: 빈 곳을 누르면 경로를 글로 고치고, 붙여 넣은 경로(따옴표·끝의 구분자 포함)로 간다. 파일 경로면 그 파일을 고른다
  {
    const crumbEnd = page.locator('[data-testid=file-pane][data-pane="0"] [data-testid=file-crumbs-end]')
    await crumbEnd.click()
    const pathInput = page.locator('[data-testid=file-pane][data-pane="0"] [data-testid=file-path-input]')
    await pathInput.waitFor()
    assert.equal(await pathInput.inputValue(), filesDir, '지금 폴더의 실제 경로가 보인다')
    await pathInput.fill(`"${join(filesDir, '받은 것')}/"`)
    await page.screenshot({ path: join(shots, '04a2b-file-path-typed.png') })
    await pathInput.press('Enter')
    await page.waitForSelector('[data-testid=file-pane][data-pane="0"] [data-testid=file-crumb].on:has-text("받은 것")')
    await page.waitForSelector(paneRow(0, '견적 설명.txt'))
    // 파일 경로를 쳐도 그 폴더로 가서 그 파일을 고른다. Esc는 고치기를 그만둔다
    await page.click('[data-testid=file-back]')
    await page.waitForSelector(paneRow(0, '상자'))
    await page.locator('[data-testid=file-list]').first().focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+l' : 'Control+l')
    await pathInput.waitFor()
    await pathInput.press('Escape')
    await pathInput.waitFor({ state: 'detached' })
    await crumbEnd.click()
    await pathInput.fill(join(filesDir, '받은 것', '견적 설명.txt'))
    await pathInput.press('Enter')
    await page.waitForSelector(`${paneRow(0, '견적 설명.txt')}[aria-selected=true]`)
    // 없는 경로는 알리고 그 자리에 남는다
    await crumbEnd.click()
    await pathInput.fill(join(filesDir, '없는 폴더'))
    await pathInput.press('Enter')
    await page.waitForSelector('[data-testid=file-msg]')
    await page.waitForSelector('[data-testid=file-pane][data-pane="0"] [data-testid=file-crumb].on:has-text("받은 것")')
    await page.click('[data-testid=file-back]')
    await page.waitForSelector(paneRow(0, '상자'))
    // 압축하기: 오른쪽 클릭 메뉴에서. 같은 폴더에 그 이름의 zip이 생긴다(시험 뒤 지운다)
    await page.click(paneRow(0, '상자'), { button: 'right' })
    await page.click('[data-testid=file-menu-zip]')
    await page.waitForSelector(paneRow(0, '상자.zip'))
    assert.ok(Object.keys(unzipSync(readFileSync(join(filesDir, '상자.zip')))).some((n) => n.startsWith('상자/')), '폴더째 들어 있다')
    await page.click(paneRow(0, '상자.zip'))
    await page.keyboard.press('Delete')
    await page.waitForSelector(paneRow(0, '상자.zip'), { state: 'detached' })
  }
  // 노트 폴더 밖의 MD 파일을 오른쪽 클릭 > 노트 탭에서 보기: 복사하지 않고 노트 탭에 파일 탭으로 연다. 본문의 상대 링크를 누르면 옆 문서로 간다
  {
    await page.dblclick(paneRow(0, '받은 것'))
    await page.click(paneRow(0, '작업 안내.md'), { button: 'right' })
    await page.click('[data-testid=file-menu-in-notes]')
    await page.waitForSelector('[data-testid=tab-notes][aria-selected=true]')
    const notesArea = page.locator('[data-testid=notes-area]')
    await notesArea.locator('[data-testid=note-tabs] [data-testid=doc-tab][data-key^="file:"][aria-selected=true]', { hasText: '작업 안내.md' }).waitFor()
    await notesArea.locator('[data-testid=file-preview]', { hasText: '다음 단계는' }).waitFor()
    assert.ok(!existsSync(join(vault, '작업 안내.md')), '노트 폴더로 복사하지 않았다')
    await page.screenshot({ path: join(shots, '04a2c-md-in-notes.png') })
    // 링크는 그냥 눌러도 간다(읽기만 하는 미리보기)
    await notesArea.locator('[data-testid=file-preview] .cm-content').getByText('다음 문서', { exact: true }).click()
    await notesArea.locator('[data-testid=note-tabs] [data-testid=doc-tab][aria-selected=true]', { hasText: '다음 문서.md' }).waitFor()
    await notesArea.locator('[data-testid=file-preview]', { hasText: '두 번째 문서의 본문' }).waitFor()
    // 파일 탭을 닫으면 사라지고, 노트 탭은 원래대로
    for (const name of ['다음 문서.md', '작업 안내.md']) {
      const tab = notesArea.locator('[data-testid=note-tabs] [data-testid=doc-tab]', { hasText: name })
      await tab.hover()
      await tab.locator('[data-testid=doc-tab-close]').click()
      await tab.waitFor({ state: 'detached' })
    }
    // 파일 탭은 숨김이 기본이라(파일 보기에 있을 때만 보임) ⌘/Ctrl+P 메뉴 동작으로 돌아간다
    await openFiles(app, page)
    await page.click('[data-testid=file-back]')
    await page.waitForSelector(paneRow(0, '상자'))
  }
  // 경로 줄의 별표로 즐겨찾기에 더하면 왼쪽 목록에 남고, 누르면 그 폴더로 간다
  await page.click('[data-testid=file-fav]')
  await page.waitForSelector('[data-testid=file-fav-item]')

  step('파일 탭 탐색기: 두 칸으로 나눠 새 폴더, 옆 칸으로 복사, 끌어 놓아 옮기기, 이름 바꾸기, 휴지통')
  await page.click('[data-testid=file-layout-cols]')
  await until('두 칸', async () => (await page.locator('[data-testid=file-pane]').count()) === 2)
  await page.dblclick(paneRow(1, '상자'))
  await page.waitForSelector(paneRow(1, '사과.txt'))
  await page.click('[data-testid=file-pane][data-pane="0"] [data-testid=file-newfolder]')
  await page.fill('[data-testid=file-rename-input]', '옮긴 것')
  await page.keyboard.press('Enter')
  await page.waitForSelector(`${paneRow(0, '옮긴 것')}[data-kind=folder]`)
  assert.ok(existsSync(join(filesDir, '옮긴 것')), '새 폴더가 디스크에 생긴다')
  await page.click(paneRow(1, '사과.txt'), { button: 'right' })
  await page.click('[data-testid=file-menu-copy-other]')
  await page.waitForSelector(paneRow(0, '사과.txt'))
  await page.waitForSelector('[data-testid=file-flash]:has-text("1개를 복사했습니다")')
  assert.ok(existsSync(join(filesDir, '상자', '사과.txt')) && existsSync(join(filesDir, '사과.txt')), '복사는 원래 것을 남긴다')
  await page.locator(paneRow(1, '배.txt')).dragTo(page.locator(paneRow(0, '옮긴 것')))
  await page.waitForSelector(paneRow(1, '배.txt'), { state: 'detached' })
  assert.ok(existsSync(join(filesDir, '옮긴 것', '배.txt')), '끌어 놓으면 옮긴다')
  await page.screenshot({ path: join(shots, '04a3-file-panes.png') })
  // 검색은 칸마다 따로 남는다: 칸마다 제 검색 칸이 있고, 그 칸의 폴더 안에서 찾는다
  const paneSel = (n: number) => `[data-testid=file-pane][data-pane="${n}"]`
  /** 칸 n의 검색 칸(좁은 칸은 돋보기를 눌러 펼친다) */
  const paneFind = async (n: number) => {
    if ((await page.locator(`${paneSel(n)} input.file-search`).count()) === 0) await page.click(`${paneSel(n)} [data-testid=file-find-open]`)
    return `${paneSel(n)} input.file-search`
  }
  const paneQuery = async (n: number) => ((await page.locator(`${paneSel(n)} input.file-search`).count()) ? page.inputValue(`${paneSel(n)} input.file-search`) : '')
  await page.click(`${paneSel(0)} [data-testid=file-pane-tab]`)
  await page.fill(await paneFind(0), '견적')
  await page.waitForSelector(paneRow(0, '견적 설명.txt'))
  await page.waitForSelector(`${paneSel(0)} [data-testid=file-search-back]`)
  assert.equal(await page.getAttribute(await paneFind(1), 'placeholder'), '상자에서 찾기', '검색 칸에 그 칸의 폴더 이름')
  await page.waitForSelector(paneRow(1, '배.txt'), { state: 'detached' })
  await page.waitForSelector(paneRow(1, '사과.txt'))
  assert.equal(await page.locator(`${paneSel(1)} [data-testid=file-search-back]`).count(), 0, '오른쪽 칸은 폴더 그대로')
  await page.waitForSelector(paneRow(0, '견적 설명.txt'))
  // 오른쪽 칸은 "상자" 안에서만 찾는다: 바깥의 사과.txt(복사한 것)는 나오지 않는다
  await page.fill(await paneFind(1), '사과')
  await page.waitForSelector(`${paneSel(1)} [data-testid=file-search-back]`)
  await page.waitForSelector(`${paneSel(1)} [data-testid=file-crumbs]:has-text("찾은 결과")`)
  await until('상자 안의 사과 하나', async () => (await page.locator(`${paneSel(1)} li[data-testid=file-row]`).count()) === 1)
  await page.click(`${paneSel(1)} [data-testid=file-scope-all]`)
  await until('모든 곳에서 사과 둘', async () => (await page.locator(`${paneSel(1)} li[data-testid=file-row]`).count()) === 2)
  assert.equal(await page.locator(`${paneSel(1)} [data-testid=file-deep]`).count(), 0, '모든 곳이면 하위 폴더 체크가 없다')
  assert.equal(await page.getAttribute(`${paneSel(1)} input.file-search`, 'placeholder'), '모든 곳에서 찾기')
  await page.click(`${paneSel(1)} [data-testid=file-scope-here]`)
  await until('다시 상자 안 하나', async () => (await page.locator(`${paneSel(1)} li[data-testid=file-row]`).count()) === 1)
  await page.waitForSelector(paneRow(0, '견적 설명.txt'))
  assert.equal(await page.locator(paneRow(0, '사과.txt')).count(), 0, '왼쪽 칸은 제 검색 결과를 지킨다')
  await page.locator(`${paneSel(1)} [data-testid=file-kind]`).focus()
  await page.screenshot({ path: join(shots, '04a3b-file-pane-search.png') })
  // 왼쪽 칸의 검색 칸에는 그 칸의 검색어가 남아 있고, "…(으)로 돌아가기"는 그 칸만 폴더로 돌린다
  assert.equal(await paneQuery(0), '견적')
  await page.click(`${paneSel(0)} [data-testid=file-search-back]`)
  await page.waitForSelector(`${paneRow(0, '옮긴 것')}[data-kind=folder]`)
  await until('왼쪽 칸 검색어 비움', async () => (await paneQuery(0)) === '')
  await page.waitForSelector(`${paneSel(1)} [data-testid=file-search-back]`)
  await page.click(`${paneSel(1)} [data-testid=file-search-back]`)
  await page.waitForSelector(paneRow(1, '사과.txt'))
  await page.waitForSelector(`${paneSel(1)} [data-testid=file-search-back]`, { state: 'detached' })
  // 같은 칸 안에서도 탭마다 따로 찾는다: 새 탭에서 찾고 앞 탭으로 가면 앞 탭은 폴더 그대로, 검색 칸도 그 탭의 것
  const tabSel = (n: number) => `${paneSel(n)} [data-testid=file-pane-tab]`
  await page.click(`${paneSel(0)} [data-testid=file-pane-newtab]`)
  await until('왼쪽 칸 탭 둘', async () => (await page.locator(tabSel(0)).count()) === 2)
  assert.equal(await paneQuery(0), '', '새 탭은 빈 검색으로')
  await page.fill(await paneFind(0), '견적')
  await page.waitForSelector(paneRow(0, '견적 설명.txt'))
  await page.waitForSelector(`${tabSel(0)}[data-searching=yes]:has-text("견적")`)
  // 걸러내기 줄은 찾는 탭의 칸 안에만 보인다
  await page.waitForSelector(`${paneSel(0)} [data-testid=file-filters] [data-testid=file-kind]`)
  assert.equal(await page.locator(`${paneSel(1)} [data-testid=file-filters]`).count(), 0, '찾지 않는 칸에는 걸러내기 줄이 없다')
  assert.equal(await page.locator('.fb-filters').count(), 0, '위에는 걸러내기 줄이 없다')
  await page.locator(tabSel(0)).first().click()
  await until('앞 탭의 검색어(빈 칸)', async () => (await paneQuery(0)) === '')
  await page.waitForSelector(`${paneRow(0, '옮긴 것')}[data-kind=folder]`)
  assert.equal(await page.locator(`${paneSel(0)} [data-testid=file-filters]`).count(), 0, '폴더를 보는 탭에는 걸러내기 줄이 없다')
  await page.locator(tabSel(0)).nth(1).click()
  await until('뒤 탭의 검색어', async () => (await paneQuery(0)) === '견적')
  await page.waitForSelector(paneRow(0, '견적 설명.txt'))
  // 탭을 많이 열어도 + 단추는 칸 안에 보이고, 탭 줄은 옆으로 넘어간다
  for (let k = 0; k < 10; k++) await page.click(`${paneSel(0)} [data-testid=file-pane-newtab]`)
  await until('왼쪽 칸 탭 열둘', async () => (await page.locator(tabSel(0)).count()) === 12)
  const paneBox = (await page.locator(paneSel(0)).boundingBox())!
  const plusBox = (await page.locator(`${paneSel(0)} [data-testid=file-pane-newtab]`).boundingBox())!
  assert.ok(plusBox.x + plusBox.width <= paneBox.x + paneBox.width && plusBox.x >= paneBox.x, '+ 단추가 칸 안에 보인다')
  assert.ok(await page.locator(tabSel(0)).last().evaluate((el) => el.classList.contains('on')), '새 탭이 골라져 있다')
  await page.screenshot({ path: join(shots, '04a3c-file-tabs-many.png') })
  // 늘린 탭을 닫아 첫 탭만 남긴다(찾던 탭을 닫으면 그 검색도 사라진다)
  while ((await page.locator(tabSel(0)).count()) > 1) await page.locator(`${tabSel(0)} [data-testid=file-pane-tab-close]`).last().click()
  await page.waitForSelector(`${paneRow(0, '옮긴 것')}[data-kind=folder]`)
  assert.equal(await paneQuery(0), '')
  await page.click(paneRow(0, '사과.txt'))
  await page.keyboard.press('F2')
  await page.fill('[data-testid=file-rename-input]', '사과 껍질.txt')
  await page.keyboard.press('Enter')
  await page.waitForSelector(paneRow(0, '사과 껍질.txt'))
  await page.click(paneRow(0, '사과 껍질.txt'))
  await page.keyboard.press('Delete')
  await page.waitForSelector(paneRow(0, '사과 껍질.txt'), { state: 'detached' })
  assert.ok(!existsSync(join(filesDir, '사과 껍질.txt')) && readdirSync(trashDir).some((n) => n.endsWith('사과 껍질.txt')), '지우면 휴지통으로 간다')
  await page.click('[data-testid=file-layout-four]')
  await until('네 칸', async () => (await page.locator('[data-testid=file-pane]').count()) === 4)
  await page.screenshot({ path: join(shots, '04a4-file-four.png') })
  await page.click('[data-testid=file-layout-one]')
  await until('한 칸', async () => (await page.locator('[data-testid=file-pane]').count()) === 1)
  await page.click('[data-testid=file-fav-item] [data-testid=file-fav-remove]')
  await page.waitForSelector('[data-testid=file-fav-item]', { state: 'detached' })
  await page.fill(await paneFind(0), '견적 ext:txt')
  await until('확장자로 좁힘', async () => (await rowNames()).length === 1)

  step('파일 검색이 어디를 찾는지 보인다: 검색 칸 아래의 표시, 결과가 없을 때의 안내와 설정으로 가는 길')
  // 시험에서는 정한 폴더만 훑는다(KRILLSPACE_FILE_ROOTS). 맥·윈도우에서 OS의 검색 도구를 쓸 때는 "이 컴퓨터 전체"로 보인다
  await page.waitForSelector('[data-testid=file-scope][data-tool=scan]:has-text("폴더 1곳")')
  assert.ok((await page.getAttribute('[data-testid=file-scope]', 'data-tip'))!.includes('설정에서 정한 폴더 1곳에서만 찾습니다'), '표시에 올리면 풀어 쓴 안내가 뜬다')
  await page.fill(await paneFind(0), '어디에도없는이름zz')
  await page.waitForSelector('[data-testid=file-none]:has-text("이 폴더와 하위 폴더에 맞는 파일이 없습니다")')
  assert.equal(await page.locator('[data-testid=file-scope-note]').count(), 0, '폴더 안에서 찾을 때는 찾는 곳 안내가 없다')
  // "모든 곳"으로 찾으면 설정의 찾는 곳을 알리고 설정으로 가는 길을 보인다
  await page.click('[data-testid=file-scope-all]')
  await page.waitForSelector('[data-testid=file-none]:has-text("파일을 찾을 수 없습니다")')
  await page.waitForSelector('[data-testid=file-scope-note]:has-text("설정에서 정한 폴더 1곳에서만 찾습니다")')
  await page.screenshot({ path: join(shots, '04c-file-scope.png') })
  await page.click('[data-testid=file-scope-note-settings]')
  await page.waitForSelector('[data-testid=settings-tab-files][aria-selected=true]')
  await page.waitForSelector('[data-testid=settings-roots]')
  // 지금 쓰는 검색 도구: 설정 값이 아니라 실제로 쓰는 것(시험 폴더는 앱 색인으로 훑는다). 맥에는 Everything 칸이 없다
  await page.waitForSelector('[data-testid=settings-search-now-tool]:has-text("앱 색인(아래 폴더만)")')
  assert.equal(await page.locator('[data-testid=settings-everything-state]').count(), 0)
  await page.locator('[data-testid=settings]').screenshot({ path: join(shots, '04c-settings-search-now.png') })
  // 파일 탭을 메뉴에 보일지는 설정이 아니라 메뉴 편집에서: 처음에는 보이고, 숨기면 파일을 열었을 때만 "열린 파일"로 보인다
  assert.equal(await page.locator('[data-testid=settings-files-tab]').count(), 0, '설정에는 파일 탭 표시가 없다')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  await page.click('[data-testid=tab-files]', { button: 'right' })
  await page.click('[data-testid=rail-menu-edit]')
  await page.waitForSelector('[data-testid=rail-edit-row][data-id=files][data-hidden=no]:has-text("파일")')
  await page.locator('[data-testid=rail-edit-row][data-id=files] [data-testid=rail-edit-hide]').check()
  await page.waitForSelector('[data-testid=rail-edit-row][data-id=files][data-hidden=yes]')
  await page.waitForSelector('[data-testid=tab-files]:has-text("열린 파일")')
  await page.locator('[data-testid=rail-edit-row][data-id=files] [data-testid=rail-edit-hide]').uncheck()
  await page.waitForSelector('[data-testid=rail-edit-row][data-id=files][data-hidden=no]')
  await page.screenshot({ path: join(shots, '04d-files-tab-menu.png') })
  await page.click('[data-testid=rail-edit-done]')
  await page.waitForSelector('[data-testid=rail-edit]', { state: 'detached' })
  await goTab(page, 'notes')
  await page.waitForSelector('[data-testid=tab-files][aria-selected=false]')
  await goTab(page, 'files')
  // 고른 범위("모든 곳")는 다른 탭에 다녀와도 그 탭에 남는다. 다시 이 폴더로
  await page.waitForSelector('[data-testid=file-scope-all][aria-checked=true]')
  await page.click('[data-testid=file-scope-here]')
  await page.fill(await paneFind(0), '견적 ext:txt')
  await until('다시 하나', async () => (await page.locator('[data-testid=file-list] li .note-title').count()) === 1)

  step('파일을 맨 위에 고정하면 검색 칸을 비워도 위에 남고, 노트도 함께 찾는다')
  await page.hover('[data-testid=file-list] li:has-text("견적 설명.txt")')
  await page.click('[data-testid=file-list] li:has-text("견적 설명.txt") [data-testid=file-pin]')
  await page.fill(await paneFind(0), '')
  await page.waitForSelector('[data-testid=file-pinned]:has-text("견적 설명.txt")')
  // 파일 탭에서 노트 제목으로 찾으면 노트가 따로 보이고, 누르면 그 노트가 열린다
  await page.fill(await paneFind(0), '주간 회의')
  await page.click('[data-testid=file-note]:has-text("주간 회의")')
  await page.waitForSelector('.cm-content')
  await openFiles(app, page)
  // 노트 목록에서도 노트를 맨 위에 고정한다
  await goTab(page, 'notes')
  await page.hover('[data-testid=note-tree-item]:has-text("주간 회의")')
  await page.click('[data-testid=note-tree-item]:has-text("주간 회의") [data-testid=note-tree-pin]')
  await page.waitForSelector('[data-testid=note-pinned]:has-text("주간 회의")')
  await page.screenshot({ path: join(shots, '3b-pinned-note.png') })
  await page.click('[data-testid=note-pinned]:has-text("주간 회의") [data-testid=note-pinned-unpin]')
  await page.waitForSelector('[data-testid=note-pinned]', { state: 'detached' })
  await openFiles(app, page)
  // 고정을 풀면 빠진다
  await page.fill(await paneFind(0), '')
  await page.click('[data-testid=file-pinned]:has-text("견적 설명.txt") [data-testid=file-pinned-unpin]')
  await page.waitForSelector('[data-testid=file-pinned]', { state: 'detached' })
  await page.fill(await paneFind(0), '견적 ext:txt')
  await until('확장자로 좁힘', async () => (await page.locator('[data-testid=file-list] li .note-title').count()) === 1)

  step('고른 파일을 스페이스로 미리 본다: 글자 파일. 본문의 잠깐 보는 탭으로 열린다')
  await page.keyboard.press('ArrowDown') // 검색 칸에서 목록으로
  await page.keyboard.press('Space')
  await page.waitForSelector('[data-testid=file-preview] [data-testid=code-view] .cm-content:has-text("납기 2주")')
  await page.waitForSelector('[data-testid=file-tabs] [data-testid=doc-tab].temp:has-text("견적 설명.txt")')
  // 글 파일(.txt, .cs 등)도 MD처럼 돋보기로 파일 안을 찾는다(줄 번호와 함께)
  assert.equal(await page.locator('[data-testid=file-preview] [data-testid=code-view] .cm-lineNumbers .cm-gutterElement:has-text("2")').count(), 1, '줄 번호가 보인다')
  assert.ok(/mono|menlo|consolas/i.test(await page.locator('[data-testid=file-preview] [data-testid=code-view] .cm-scroller').evaluate((el) => getComputedStyle(el).fontFamily)), '글 파일은 고정폭 글꼴')
  await page.click('[data-testid=file-preview] [data-testid=file-find]')
  await page.waitForSelector('[data-testid=file-preview] .cm-search input[name=search]:focus')
  await page.keyboard.type('납기')
  await page.keyboard.press('Enter')
  await until('글 파일에서 찾은 곳 칠함', async () => (await page.locator('[data-testid=file-preview] .cm-searchMatch').count()) === 1)
  await page.locator('[data-testid=file-preview]').screenshot({ path: join(shots, '09b-text-find.png') })
  // 찾기 창이 열려 있어도 머리의 더 보기 메뉴가 그 위에 보인다(찾기 창이 메뉴를 가리지 않는다)
  await page.click('[data-testid=file-preview] [data-testid=file-more]')
  const moreMenu = page.locator('[data-testid=file-more-menu]')
  await moreMenu.waitFor()
  const covered = await moreMenu.evaluate((m) => {
    const r = m.getBoundingClientRect()
    return [0.25, 0.5, 0.75].some((f) => !m.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height * f)))
  })
  assert.equal(covered, false, '찾기 창이 더 보기 메뉴를 가리지 않는다')
  await page.screenshot({ path: join(shots, '09b2-text-find-menu.png') })
  await page.keyboard.press('Escape')
  await moreMenu.waitFor({ state: 'detached' })
  await page.click('[data-testid=file-preview] [data-testid=file-find]')
  await page.waitForSelector('[data-testid=file-preview] .cm-search', { state: 'detached' })
  // 머리의 경로를 누르면 파일의 전체 경로를 복사한다(사용자의 클립보드가 글자뿐일 때만 보고 되돌린다)
  const pathClip = await app.evaluate(({ clipboard }) => ({ formats: clipboard.availableFormats(), text: clipboard.readText() }))
  if (pathClip.formats.every((f) => f.startsWith('text/'))) {
    await page.click('[data-testid=file-preview] [data-testid=file-path-copy]')
    await until('경로 복사', async () => (await app.evaluate(({ clipboard }) => clipboard.readText())) === join(filesDir, '받은 것', '견적 설명.txt'))
    await page.waitForSelector('.toast:has-text("경로를 복사했습니다")')
    await app.evaluate(({ clipboard }, text) => (text ? clipboard.writeText(text) : clipboard.clear()), pathClip.text)
  }
  assert.equal(await page.locator('.overlay').count(), 0, '미리보기는 창이 아니라 본문에 뜬다')

  step('미리보기: 그림, 마크다운, PDF, 아직 지원하지 않는 문서')
  await page.fill(await paneFind(0), '견적')
  await until('찾은 파일 일곱 개', async () => (await page.locator('[data-testid=file-list] li .note-title').count()) === 7)
  const openPreview = async (name: string) => {
    await page.dblclick(`[data-testid=file-list] li:has-text("${name}")`)
    await page.waitForSelector(`[data-testid=file-preview] .preview-name strong:has-text("${name}")`)
  }
  await openPreview('견적 도면.png')
  await until('그림이 그려짐', () => page.evaluate(() => (document.querySelector('.preview-body img') as HTMLImageElement | null)?.naturalWidth === 1))
  assert.match((await page.getAttribute('.preview-body img', 'src')) ?? '', /^krillspace-file:\/\/[0-9a-f]{32}\/file\.png$/)
  await openPreview('견적 배치도.svg')
  await until('SVG가 그려짐', () => page.evaluate(() => (document.querySelector('.preview-body img') as HTMLImageElement | null)?.naturalWidth === 320))
  assert.notEqual(await page.title(), 'svg-script-ran', 'SVG 안의 스크립트는 돌지 않는다')
  await page.screenshot({ path: join(shots, '8-preview-image.png') })
  await openPreview('견적 통화.wav')
  await until('소리 파일의 길이를 읽음', () => page.evaluate(() => Math.round((document.querySelector('.preview-body audio') as HTMLAudioElement | null)?.duration ?? 0) === 1))
  await openPreview('견적 메모.md')
  await page.waitForSelector('.preview-body .cm-content:has-text("굵게 적은 항목")')
  assert.ok(!(await page.locator('.preview-body .cm-content').innerText()).includes('**'), '마크다운 기호가 가려진다')
  await openPreview('견적 양식.docx') // 이름만 docx인 파일: 뷰어가 해석하지 못하고, 메인이 그 사실을 기록한다
  await page.waitForSelector('[data-testid=doc-failed]:has-text("PREVIEW-0006")')
  await openPreview('견적 계약.pdf')
  // PDF는 문서 뷰어가 pdf.js로 쪽마다 그린다(Chromium의 PDF 뷰어보다 빨리 뜨고, 탭을 옮겨 가렸다 보여도 다시 읽지 않는다)
  await page.waitForSelector('.preview-body iframe.doc-frame[data-state=ready]')
  const pdfFrame = () => page.frames().find((f) => f.url().startsWith('krillspace-viewer://') && f.url().includes('kind=pdf'))
  await until('PDF 첫 쪽을 그림', async () => ((await pdfFrame()?.locator('.pdf-page canvas').count()) ?? 0) > 0)
  // 그린 쪽은 비어 있지 않다(글자의 픽셀이 있다)
  assert.ok(
    await pdfFrame()!.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('.pdf-page canvas')!
      const px = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
      for (let i = 0; i < px.length; i += 4) if (px[i]! < 128 && px[i + 3]! > 0) return true
      return false
    }),
    'PDF 첫 쪽에 글자가 그려진다',
  )
  await page.screenshot({ path: join(shots, '7-preview-pdf.png') })
  await pdfFrame()!.evaluate(() => (document.body.dataset['mark'] = 'kept'))
  await goTab(page, 'notes')
  await goTab(page, 'files')
  await page.waitForSelector('.preview-body iframe.doc-frame[data-state=ready]')
  assert.equal(await pdfFrame()!.evaluate(() => document.body.dataset['mark']), 'kept', '다른 탭에 다녀와도 PDF를 다시 읽지 않는다')
  // 두 번 누른 파일은 저마다 탭으로 남고(스페이스로 잠깐 보던 탭도 그 자리에 쓰여 남음), 한 번 누르면 잠깐 보는 탭 하나에만 뜬다
  const docTabs = '[data-testid=file-tabs] [data-testid=doc-tab]'
  assert.equal(await page.locator(docTabs).count(), 6, '두 번 누른 여섯 개')
  assert.equal(await page.locator(`${docTabs}.temp`).count(), 0)
  const shownNames = ['견적 도면.png', '견적 배치도.svg', '견적 통화.wav', '견적 메모.md', '견적 양식.docx', '견적 계약.pdf']
  const restName = (await page.locator('[data-testid=file-list] li .note-title').allInnerTexts()).find((n) => !shownNames.includes(n))!
  await page.click(`[data-testid=file-list] li:has-text("${restName}")`)
  await until('한 번 누르면 잠깐 보는 탭', async () => (await page.locator(docTabs).count()) === 7 && (await page.locator(`${docTabs}.temp`).count()) === 1)
  // 오른쪽 클릭 메뉴의 속성 창: 종류, 위치, 크기, 날짜
  await page.click('[data-testid=file-list] li:has-text("견적 도면.png")', { button: 'right' })
  await page.click('[data-testid=file-menu-props]')
  await page.waitForSelector('[data-testid=file-props]:has-text("수정한 날짜")')
  assert.ok((await page.textContent('[data-testid=file-props]'))!.includes('바이트'))
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=file-props]', { state: 'detached' })
  await page.click('[data-testid=file-tabs] [data-testid=doc-tab]:has-text("견적 배치도.svg")')
  await page.waitForSelector('[data-testid=file-preview] .preview-name strong:has-text("견적 배치도.svg")')
  await page.screenshot({ path: join(shots, '8b-file-tabs.png') })
  // 가운데 단추로 탭을 닫는다
  await page.click('[data-testid=file-tabs] [data-testid=doc-tab]:has-text("견적 통화.wav")', { button: 'middle' })
  await until('탭 닫힘', async () => (await page.locator('[data-testid=file-tabs] [data-testid=doc-tab]').count()) === 6)
  // 탭 고정: 맨 앞으로 가고, 가운데 단추로 닫히지 않으며, 다시 켜도 고정이 남는다
  await page.click(`${docTabs}:has-text("견적 메모.md")`, { button: 'right' })
  await page.click('[data-testid=doc-tab-menu] [data-testid=doc-tab-pin]')
  await page.waitForSelector(`${docTabs}.pinned:has-text("견적 메모.md")`)
  assert.equal(await page.locator(`${docTabs} >> nth=0`).getAttribute('data-key'), await page.locator(`${docTabs}.pinned`).getAttribute('data-key'))
  await page.click(`${docTabs}.pinned`, { button: 'middle' })
  await page.waitForTimeout(200)
  assert.equal(await page.locator(docTabs).count(), 6, '고정한 탭은 가운데 단추로 닫히지 않음')
  assert.ok((await page.evaluate(() => Object.keys(localStorage).map((k) => localStorage.getItem(k) ?? '').join())).includes('"pinned":true'))
  // 고정 탭은 스크롤하지 않는 왼쪽 칸에 있고, 나머지 탭은 좁아지지 않고 넘치면 가로로 스크롤된다
  assert.equal(await page.locator('[data-testid=file-tabs] [data-testid=doc-tabs-pinned] [data-testid=doc-tab]').count(), 1)
  const tabBox = await page.evaluate(() => {
    const scroll = document.querySelector('[data-testid=file-tabs] [data-testid=doc-tabs-scroll]') as HTMLElement
    scroll.style.maxWidth = '300px' // 좁은 창처럼
    const widths = [...scroll.querySelectorAll('.doc-tab')].map((x) => (x as HTMLElement).getBoundingClientRect().width)
    const r = { min: Math.min(...widths), overflow: scroll.scrollWidth > scroll.clientWidth }
    scroll.style.maxWidth = ''
    return r
  })
  assert.ok(tabBox.min >= 109 && tabBox.overflow, JSON.stringify(tabBox))
  await page.click(`${docTabs}.pinned [data-testid=doc-tab-unpin]`)
  await page.waitForSelector(`${docTabs}.pinned`, { state: 'detached' })
  // 다음·이전 탭 단축키(⌘/Ctrl+Shift+] [)를 실제 키로 누른다(맥은 메뉴 단축키가 Shift+]를 받지 못해 화면이 받는다)
  {
    const onKey = () => page.locator(`${docTabs}.on`).getAttribute('data-key')
    const keys = await page.locator(docTabs).evaluateAll(function (els) { return els.map(function (x) { return x.getAttribute('data-key') }) })
    const at = keys.indexOf(await onKey())
    await page.keyboard.press('ControlOrMeta+Shift+BracketRight')
    await until('다음 탭 단축키', async () => (await onKey()) === keys[(at + 1) % keys.length])
    await page.keyboard.press('ControlOrMeta+Shift+BracketLeft')
    await until('이전 탭 단축키', async () => (await onKey()) === keys[at])
  }

  step('미리보기에서 노트에 링크를 넣는다. 노트에는 경로가 아니라 파일 ID가 들어간다')
  await openPreview('견적 도면.png')
  // 자주 쓰는 단추(찾기·전체 화면·열기)만 늘어놓고 나머지는 맨 오른쪽 "더 보기" 메뉴에 있다
  await page.click('[data-testid=file-more]')
  await page.waitForSelector('[data-testid=file-more-menu] [data-testid=file-reveal]')
  await page.screenshot({ path: join(shots, '19b-file-more-menu.png') })
  await page.click('[data-testid=file-more-menu] [data-testid=file-insert]') // 마지막에 본 노트 탭에 넣는다
  await page.waitForSelector('[data-testid=file-more-menu]', { state: 'detached' })
  const linked = await until('노트에 파일 링크 저장', () => /\[견적 도면\.png\]\((krillspace:\/\/file\/f[0-9a-f]{16})\)/.exec(file(name) ?? '')?.[1])
  assert.ok(!(file(name) ?? '').includes(filesDir), '노트 본문에 경로가 없다')
  const fileId = linked.split('/').pop()!
  // 보관한 파일은 노트에 링크한 것, 앞에서 고정했던 것(고정은 풀어도 ID를 보관해 둔다), 즐겨찾기에 더했던 폴더, 남겨 둔 파일 탭(다시 켜도 열리게)뿐이다.
  // 잠깐 본 탭과 검색 결과로만 본 파일은 보관하지 않는다
  const tabIds = await page.evaluate(() => (JSON.parse(localStorage.getItem('krillspace.fileTabs') ?? '[]') as { id: string }[]).map((x) => x.id))
  const keptFiles = await until('남긴 파일 탭 보관', () => {
    const ids = (JSON.parse(readFileSync(join(data, 'files.json'), 'utf8')) as { files: { id: string }[] }).files.map((f) => f.id)
    return tabIds.every((x) => ids.includes(x)) && ids.includes(fileId) ? ids : undefined
  })
  assert.ok(keptFiles.length <= tabIds.length + 3, `보관한 파일: ${keptFiles.length}, 남긴 탭: ${tabIds.length}`)

  step('링크한 파일을 다른 폴더로 옮겨도 같은 링크로 열린다')
  renameSync(join(filesDir, '견적 도면.png'), join(filesDir, '받은 것', '견적 도면.png'))
  const moved = await invoke<{ dir: string }>('file.info', { id: fileId })
  assert.ok(moved.ok && moved.value.dir.endsWith('받은 것'), '옮겨진 곳을 다시 찾는다')

  step('노트의 그림과 링크: ![](주소)는 그림으로 보이고, 링크에 마우스를 올리면 여는 단추가 뜬다')
  mkdirSync(join(vault, '그림'), { recursive: true })
  writeFileSync(join(vault, '그림', 'logo.png'), readFileSync(join(filesDir, '받은 것', '견적 도면.png')))
  const pics = ['그림과 링크', '', `![도면](${linked})`, '', `[견적 도면.png](${linked})`, '', '[로고 링크](그림/logo.png)', '', `[밖 그림](<${join(filesDir, '받은 것', '견적 도면.png')}>)`, '', '![로고](그림/logo.png)', '', '![밖](https://example.com/a.png)', '', `[미리보기 노트로 가기](krillspace://note/${made.value.id})`, '', '[기존 노트로 가기](기존%20노트.md)', '', '끝 줄'].join('\n')
  const picNote = (await page.evaluate((content) => window.krillspace.invoke('note.create', { title: '그림과 링크', content }, 'e2e'), pics)) as { ok: true; value: { id: string } }
  assert.ok(picNote.ok)
  await goTab(page, 'notes')
  await page.waitForSelector('.notes li:visible:has-text("그림과 링크")')
  await page.click('.notes li:visible:has-text("그림과 링크")')
  // ![]와 예전에 넣은 그림 파일 링크([도면.png](krillspace://file/ID)), 노트 폴더 안의 그림(![]와 링크)
  await until('노트의 그림 네 장', async () => (await page.locator('[data-testid=note-image] img').evaluateAll((imgs) => imgs.filter((i) => (i as HTMLImageElement).naturalWidth > 0).length)) === 4)
  // 노트 폴더 밖의 절대 경로는 열지 않고 까닭만 보인다
  await page.waitForSelector('[data-testid=note-image]:has-text("노트 폴더 안의 이미지만 표시합니다: 밖 그림")')
  await page.waitForSelector('[data-testid=note-image]:has-text("인터넷 이미지는 표시하지 않습니다")')
  await page.locator('.cm-md-link:has-text("미리보기 노트로 가기")').hover()
  await page.waitForSelector('[data-testid=link-open]:has-text("노트 열기")')
  await page.screenshot({ path: join(shots, '7b-note-images.png') })
  // 어두운 테마에서도 말풍선의 글이 보인다(바탕과 글의 색이 다르다)
  await page.mouse.move(5, 5)
  await page.waitForSelector('[data-testid=link-open]', { state: 'detached' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('.cm-md-link:has-text("미리보기 노트로 가기")').hover()
  const tipColors = await page.locator('.cm-tooltip:has([data-testid=link-open])').evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el.querySelector('button')!).color])
  const lum = (c: string) => {
    const [r, g, b] = c.match(/\d+/g)!.map(Number)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  assert.ok(lum(tipColors[0]) < 80 && lum(tipColors[1]) - lum(tipColors[0]) > 100, `어두운 테마의 말풍선은 어두운 바탕에 밝은 글이어야 한다: ${tipColors.join(' / ')}`)
  await page.screenshot({ path: join(shots, '7c-link-tip-dark.png') })
  await page.emulateMedia({ colorScheme: null })
  await page.click('[data-testid=link-open]')
  await until('링크한 노트로 이동', async () => (await editorText(page)).includes('미리보기 확인'))
  // Cmd/Ctrl+클릭도 가려진 주소의 링크를 연다
  await page.click('.notes li:visible:has-text("그림과 링크")')
  await page.waitForSelector('.cm-md-link:has-text("미리보기 노트로 가기")')
  await page.click('.cm-md-link:has-text("미리보기 노트로 가기")', { modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  await until('Cmd+클릭으로 이동', async () => (await editorText(page)).includes('미리보기 확인'))
  // 다른 노트를 상대 경로로 가리키는 링크([이름](다른 노트.md))도 그 노트를 연다
  await page.click('.notes li:visible:has-text("그림과 링크")')
  await page.locator('.cm-md-link:has-text("기존 노트로 가기")').hover()
  await page.click('[data-testid=link-open]:has-text("노트 열기")')
  await until('상대 경로 링크로 이동', async () => (await editorText(page)).includes('앱을 켜기 전에 있던 파일'))
  // 노트를 PDF로 내보낸다(저장 창은 메인에서 바꿔 둔다). 노트 안의 그림도 함께 들어간다
  const pdfOut = join(root, '그림과 링크.pdf')
  await app.evaluate(({ dialog }, p) => {
    const g = globalThis as { __saveDialog?: unknown }
    g.__saveDialog = dialog.showSaveDialog
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as never
  }, pdfOut)
  await page.click('.notes li:visible:has-text("그림과 링크")')
  await page.waitForSelector('.cm-md-link:has-text("기존 노트로 가기")')
  // 노트 머리 오른쪽의 단추로 원문과 미리보기를 오간다(앱 전체에 하나, 다시 켜도 남음)
  await page.click('[data-testid=note-preview-toggle][data-mode=preview]')
  await page.waitForSelector('[data-testid=note-preview-toggle][data-mode=source]')
  await page.waitForSelector('.cm-md-link', { state: 'detached' })
  assert.equal(await page.evaluate(() => localStorage.getItem('krillspace.preview')), 'off')
  await page.screenshot({ path: join(shots, '04c-note-source.png') })
  await page.click('[data-testid=note-preview-toggle]')
  await page.waitForSelector('.cm-md-link:has-text("기존 노트로 가기")')
  await page.click('[data-testid=note-pdf]')
  await page.waitForSelector('text=PDF로 저장했습니다')
  const pdfBytes = readFileSync(pdfOut)
  assert.equal(pdfBytes.subarray(0, 5).toString(), '%PDF-')
  assert.ok(pdfBytes.length > 2000, `PDF 크기: ${pdfBytes.length}`)
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = (globalThis as { __saveDialog?: typeof dialog.showSaveDialog }).__saveDialog!
  })
  await openFiles(app, page)

  step('명령 팔레트의 통합 검색에 파일이 함께 나오고, 고르면 미리보기가 열린다. 파일을 가리키는 노트가 보인다')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'palette.open'))
  await page.waitForSelector('.palette')
  await page.keyboard.type('견적 도면')
  await page.click('.palette li:has(.kind:text-is("파일")):has-text("견적 도면.png")')
  await page.waitForSelector('[data-testid=file-preview] .backlinks .chip:has-text("주간 회의")')

  step('문서 미리보기: Word')
  await page.fill('input.file-search', '보고')
  const docCount = appleDocx ? 8 : 7
  await until('찾은 문서', async () => (await page.locator('[data-testid=file-list] li .note-title').count()) === docCount)
  const viewer = async (name: string) => {
    await openPreview(name)
    await page.waitForSelector('iframe.doc-frame[data-state=ready]')
    return until('뷰어 프레임', async () => page.frames().find((f) => f.url().startsWith('krillspace-viewer://app/')))
  }
  let doc = await viewer('보고 문서.docx')
  await doc.waitForSelector('section.docx:has-text("분기 보고서")')
  await doc.waitForSelector('section.docx td:has-text("1,200,000")')
  await page.screenshot({ path: join(shots, '9-doc-docx.png') })
  if (appleDocx) {
    doc = await viewer('보고 애플.docx')
    await doc.waitForSelector('section.docx:has-text("Apple 문서 제목")')
    await doc.waitForSelector('section.docx:has-text("칸 둘")') // textutil은 표를 문단으로 풀어서 저장한다
    await page.screenshot({ path: join(shots, '9-doc-docx-apple.png') })
  }

  step('문서 미리보기: Excel(시트 전환, 합친 셀, 숫자 형식, 큰 시트는 잘라서)')
  doc = await viewer('보고 시트.xlsx')
  await doc.waitForSelector('td[colspan="3"]:has-text("견적 내역")')
  await doc.waitForSelector('td.num:text-is("1,200,000")')
  await page.screenshot({ path: join(shots, '10-doc-xlsx.png') })
  await doc.click('.sheet-tabs button:has-text("비고")')
  await doc.waitForSelector('td:has-text("둘째 시트의 내용")')
  doc = await viewer('보고 큰 시트.xlsx')
  await doc.waitForSelector('#note:has-text("2000행")')
  assert.equal(await doc.locator('tbody tr').count(), 2000)

  step('문서 미리보기: PowerPoint')
  doc = await viewer('보고 발표.pptx')
  await doc.waitForSelector('text=발표 제목')
  await doc.waitForSelector('text=둘째 장 제목')
  await page.screenshot({ path: join(shots, '11-doc-pptx.png') })

  step('문서 미리보기: 한글(HWP, HWPX)')
  for (const name of ['보고 한글.hwp', '보고 한글.hwpx']) {
    doc = await viewer(name)
    await doc.waitForSelector('.hwp-page svg')
    const text = (await doc.locator('.hwp-page svg').first().textContent()) ?? ''
    assert.ok(text.replace(/\s/g, '').includes('한글문서미리보기'), `${name}의 글자가 그려진다`)
    if (name.endsWith('.hwp')) await page.screenshot({ path: join(shots, '12-doc-hwp.png') })
  }

  step('문서 뷰어는 격리되어 있다: 앱의 명령도, 바깥 요청도, 앱 화면 접근도 안 된다')
  const isolated = await doc.evaluate(async () => ({
    bridge: typeof (window as unknown as { krillspace?: unknown }).krillspace,
    net: await fetch('https://example.invalid/').then(
      () => 'sent',
      () => 'blocked',
    ),
    parent: (() => {
      try {
        return String(window.parent.document.title)
      } catch {
        return 'blocked'
      }
    })(),
    origin: window.origin,
  }))
  assert.deepEqual(isolated, { bridge: 'undefined', net: 'blocked', parent: 'blocked', origin: 'null' })
  // 탭의 닫기 단추로 닫는다
  await page.click('[data-testid=file-tabs] [data-testid=doc-tab].on [data-testid=doc-tab-close]')
  await page.waitForSelector('[data-testid=file-tabs] [data-testid=doc-tab]:has-text("보고 한글.hwpx")', { state: 'detached' })
  // 뷰어가 프레임을 바깥 주소로 보내려 해도 가지 못한다
  doc = await viewer('보고 문서.docx')
  await doc.evaluate(() => void (location.href = 'https://example.invalid/leak')).catch(() => undefined)
  await page.waitForTimeout(500)
  assert.ok(page.frames().every((f) => !f.url().includes('example.invalid')), '프레임이 바깥 주소로 가지 않는다')

  step('옛 형식(.doc)은 앱 안에서 그리지 않고 "열기"를 안내한다')
  await openPreview('보고 옛문서.doc')
  await page.waitForSelector('.preview-unsupported:has-text("이전 Word")')

  step('AI가 문서의 글을 읽는다(file.text): 숨은 창이 Word, Excel, PowerPoint, 한글의 글을 뽑는다')
  type DocTextResult = { text: string; format: string; parts?: number; truncated: boolean; next?: number; total: number }
  const found = await value<{ name: string; id: string }[]>(page, 'file.search', { query: '보고' })
  const idOf = (n: string) => found.find((f) => f.name === n)!.id
  const docText = (n: string, extra: Record<string, unknown> = {}) => value<DocTextResult>(page, 'file.text', { id: idOf(n), ...extra })
  const w = await docText('보고 문서.docx')
  assert.ok(w.format === 'docx' && w.text.includes('분기 보고서') && w.text.includes('문서 미리보기 본문입니다.') && w.text.includes('1,200,000'), 'Word의 글')
  const x = await docText('보고 시트.xlsx')
  assert.ok(x.parts === 2 && x.text.includes('## 견적') && x.text.includes('설치비') && x.text.includes('## 비고\n둘째 시트의 내용'), 'Excel의 시트별 글')
  const pp = await docText('보고 발표.pptx')
  assert.ok(pp.parts === 2 && pp.text.includes('## 1\n발표 제목') && pp.text.includes('## 2\n둘째 장 제목'), 'PowerPoint의 슬라이드별 글')
  for (const name of ['보고 한글.hwp', '보고 한글.hwpx']) {
    const h = await docText(name)
    assert.ok(h.format === 'hwp' && h.text.replace(/\s/g, '').includes('한글문서미리보기'), `${name}의 글`)
  }
  const firstPage = await docText('보고 문서.docx', { limit: 5 })
  assert.deepEqual([firstPage.text.length, firstPage.next, firstPage.total], [5, 5, w.total])
  const oldDoc = await invokeOn(page, 'file.text', { id: idOf('보고 옛문서.doc') })
  assert.ok(!oldDoc.ok && oldDoc.error.code === 'PREVIEW-0008', '옛 형식은 읽지 못한다')
  const fakeDocx = await invokeOn(page, 'file.text', { id: (await value<{ name: string; id: string }[]>(page, 'file.search', { query: '견적 양식' }))[0].id })
  assert.ok(!fakeDocx.ok && fakeDocx.error.code === 'PREVIEW-0009', '이름만 docx인 파일은 PREVIEW-0009')

  step('화면은 경로로 파일을 요청할 수 없고, 모르는 미리보기 주소는 거절된다')
  const byPath = await invoke('file.preview', { id: join(filesDir, '견적 계약.pdf') })
  assert.ok(!byPath.ok && byPath.error.code === 'CORE-0002')
  const unknownFile = await invoke('file.preview', { id: 'f0123456789abcdef' })
  assert.ok(!unknownFile.ok && unknownFile.error.code === 'SEARCH-0004')
  const forged = await page.evaluate(
    () =>
      new Promise<string>((done) => {
        const img = new Image()
        img.onload = () => done('loaded')
        img.onerror = () => done('blocked')
        img.src = 'krillspace-file://' + '0'.repeat(32) + '/file.png'
      }),
  )
  assert.equal(forged, 'blocked')
  await goTab(page, 'notes')

  step('노트 검색은 본문에서도 찾는다')
  await page.fill('input.search:visible', '에이전트가 추가')
  await until('검색 결과 한 건', async () => (await page.locator('.notes li:visible').count()) === 1)
  await page.waitForSelector('.notes li:visible:has-text("주간 회의")')
  await page.fill('input.search:visible', '')

  step('키보드로: 대표 탭 이동, 목록 방향키와 Enter, 본문 탭 번호, F6 구역 이동')
  const sendMenu = (a: string) => app.evaluate(({ BrowserWindow }, a) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', a), a)
  const focused = (sel: string) => page.evaluate((sel) => !!document.activeElement?.matches(sel), sel)
  // Ctrl/Cmd+W는 탭 닫기 하나뿐이다. 윈도우의 기본 창 메뉴가 Ctrl+W로 창을 닫아 앱이 꺼지던 것을 막는다
  const closers = await app.evaluate(({ Menu }) => {
    const out: string[] = []
    const todo = [...Menu.getApplicationMenu()!.items]
    while (todo.length) {
      const i = todo.pop()!
      if (i.role === 'close' || /^(CmdOrCtrl|CommandOrControl|Ctrl|Control|Cmd|Command)\+W$/i.test(String(i.accelerator ?? ''))) out.push(`${i.role ?? i.label}:${i.accelerator ?? ''}`)
      if (i.submenu) todo.push(...i.submenu.items)
    }
    return out
  })
  assert.deepEqual(
    closers.filter((c) => !c.startsWith('close:Cmd+Shift')),
    ['탭 닫기:CmdOrCtrl+W'],
    `Ctrl+W로 창을 닫는 메뉴가 없어야 함: ${closers.join()}`,
  )
  await sendMenu('files.focus')
  await page.waitForSelector('[data-testid=tab-files][aria-selected=true]')
  await until('파일 찾기 칸에 초점', () => focused('input.file-search'))
  // ⌘/Ctrl+Shift+A: 작업 탭으로 가서 맡기는 칸에 들어간다
  await sendMenu('agent.board')
  await page.waitForSelector('[data-testid=tab-work][aria-selected=true]')
  await until('맡기는 칸에 초점', () => focused('[data-testid=agent-ask-input]'))
  // 긴 글(여러 줄)이면 글 칸이 전체 폭을 쓰고 단추 줄이 아래로 내려간다. 비우면 한 줄로 돌아온다
  {
    const ask = page.locator('[data-testid=agent-ask-input]')
    assert.equal(await page.getAttribute('.work-view .agent-ask', 'data-tall'), 'no')
    await ask.fill(['파일은 tasks/ 아래에만 만들고, 소스·docs·Git·DB 변경은 하지 마세요.', '', '1. 도구 확인: MCP 도구와 플러그인 명령이 보이는지 알려 주세요.', '2. WBS: 가짜 작업을 만들고 가벼운 WBS를 써 주세요.'].join('\n'))
    await page.waitForSelector('.work-view .agent-ask[data-tall=yes]')
    const box = (await page.locator('.work-view .agent-ask').boundingBox())!
    const area = (await ask.boundingBox())!
    const send = (await page.locator('[data-testid=agent-ask-send]').boundingBox())!
    assert.ok(area.width > box.width * 0.9, `글 칸이 거의 전체 폭: ${area.width}/${box.width}`)
    assert.ok(send.y >= area.y + area.height - 2, '보내기 단추는 글 칸 아래 줄')
    await page.screenshot({ path: join(shots, '11b-work-ask-tall.png') })
    await ask.fill('')
    await page.waitForSelector('.work-view .agent-ask[data-tall=no]')
  }
  await sendMenu('view.notes')
  await page.waitForSelector('[data-testid=tab-notes][aria-selected=true]')
  await page.fill('input.search:visible', '주간 회의')
  await page.waitForSelector('.notes li[data-nav]:has-text("주간 회의")')
  await page.focus('input.search:visible')
  await page.keyboard.press('ArrowDown')
  await until('찾은 노트 줄에 초점', () => focused('.notes li[data-nav]'))
  await page.keyboard.press('ArrowUp')
  await until('맨 위에서 ↑는 찾기 칸으로', () => focused('input.search'))
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid=note-tabs] .doc-tab.on:not(.temp):has-text("주간 회의")')
  // ⌘/Ctrl+F(이 탭에서 찾기): 노트 탭이면 노트 찾기 칸, 파일 탭이면 파일 찾기 칸으로
  await page.click(EDITOR)
  await sendMenu('search.here')
  await until('노트 탭에서 찾기 칸', () => focused('input.search:not(.file-search)'))
  await sendMenu('files.focus')
  await page.waitForSelector('[data-testid=tab-files][aria-selected=true]')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await sendMenu('search.here')
  await until('파일 탭에서 찾기 칸', () => focused('input.file-search'))
  step('도움말 메뉴의 빠른 기능 안내: 장마다 지금 쓰는 단축키와 해 보기 단추, 화살표로 넘긴다')
  await sendMenu('guide.quick')
  await page.waitForSelector('[data-testid=quick-guide] [data-testid=quick-guide-page][data-page=ask] [data-testid=quick-guide-try]')
  await page.waitForSelector('[data-testid=quick-guide-key]:not(:has-text("…"))')
  await page.screenshot({ path: join(shots, '45-quick-guide.png') })
  await page.click('[data-testid=quick-guide-next]')
  await page.waitForSelector('[data-testid=quick-guide-page][data-page=find]')
  await page.keyboard.press('ArrowRight')
  await page.waitForSelector('[data-testid=quick-guide-page][data-page=event]')
  await page.click('[data-testid=quick-guide-app]')
  await page.waitForSelector('[data-testid=quick-guide-page][data-page=app] .qg-keys kbd')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=quick-guide]', { state: 'detached' })
  await sendMenu('view.notes')
  await page.waitForSelector('[data-testid=note-tabs] .doc-tab.on:has-text("주간 회의")')
  await page.click(EDITOR)
  // 본문 탭 번호(9는 맨 끝)
  const tabMod = process.platform === 'darwin' ? 'Control' : 'Alt'
  const onIndex = () => page.evaluate(() => [...document.querySelectorAll('[data-testid=note-tabs] .doc-tab')].findIndex((x) => x.classList.contains('on')))
  const noteTabCount = await page.locator('[data-testid=note-tabs] .doc-tab').count()
  assert.ok(noteTabCount >= 2, `노트 탭 수: ${noteTabCount}`)
  await page.keyboard.press(`${tabMod}+Digit1`)
  await until('첫 탭', async () => (await onIndex()) === 0)
  await page.keyboard.press(`${tabMod}+Digit9`)
  await until('마지막 탭', async () => (await onIndex()) === noteTabCount - 1)
  await page.keyboard.press('Control+PageDown')
  await until('다음 탭은 처음으로 돈다', async () => (await onIndex()) === 0)
  // F6: 사이드 목록 → 본문
  await page.focus('input.search:visible')
  await sendMenu('focus.next')
  await until('본문으로', () => page.evaluate(() => !!document.activeElement?.closest('main.main') && !document.activeElement?.closest('.term-panel')))
  await sendMenu('focus.prev')
  await until('사이드 목록으로', () => page.evaluate(() => !!document.activeElement?.closest('.sidebar')))
  await page.fill('input.search:visible', '')

  step('명령 팔레트에서 검색 결과와 명령이 함께 보인다')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'palette.open'))
  await page.waitForSelector('.palette')
  await page.keyboard.type('노트')
  await page.waitForSelector('.palette li:has-text("기존 노트")')
  await page.waitForSelector('.palette li:has-text("노트 폴더 변경")')
  // 동작·명령이 먼저, 노트·파일 검색 결과는 그 뒤에 나온다
  const paletteKinds = await page.locator('.palette li .kind').allTextContents()
  const firstHit = paletteKinds.findIndex((k) => k !== '동작' && k !== '명령')
  assert.ok(firstHit > 0 && paletteKinds.slice(firstHit).every((k) => k !== '동작' && k !== '명령'), `동작·명령이 먼저: ${paletteKinds.join(',')}`)
  assert.equal(paletteKinds[0], '동작')
  await page.screenshot({ path: join(shots, '3-palette.png') })
  await page.keyboard.press('Escape')
  // 빠른 메모·단축키도 팔레트에서 찾고, 줄 옆에 지금 단축키가 보인다. "단축키"는 설정 창의 단축키 칸을 연다
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'palette.open'))
  await page.waitForSelector('.palette')
  await page.keyboard.type('빠른 메모')
  await page.waitForSelector('.palette li:has-text("빠른 메모 열기")')
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('새 노트')
  await page.waitForSelector(`.palette li:has-text("새 노트"):has-text("${process.platform === 'darwin' ? '⌘N' : 'Ctrl+N'}")`)
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('단축키')
  await page.click('.palette li:has-text("단축키")')
  await page.waitForSelector('[data-testid=settings-tab-keys][aria-selected=true]')
  await page.waitForSelector('[data-testid="shortcut-key-agent.board"]')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })

  step('진단 묶음을 만들면 압축 파일 하나에 요약과 로그가 들어가고, 본문과 경로는 들어가지 않는다')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'palette.open'))
  await page.waitForSelector('.palette')
  await page.keyboard.type('진단')
  await page.click('.palette li:has-text("진단 묶음 만들기")')
  await page.waitForSelector('[data-testid=bundle-toast]')
  await page.screenshot({ path: join(shots, '6-bundle.png') })
  const bundles = readdirSync(join(data, 'diagnostics'))
  assert.equal(bundles.length, 1)
  const zip = unzipSync(new Uint8Array(readFileSync(join(data, 'diagnostics', bundles[0]))))
  for (const f of ['README.txt', 'summary.json', 'errors.json', 'settings.json']) assert.ok(zip[f], `묶음에 있어야 할 파일: ${f}`)
  assert.ok(Object.keys(zip).some((f) => f.startsWith('logs/')), '묶음에 로그가 있다')
  const inBundle = Object.values(zip).map((u) => strFromU8(u)).join('\n')
  for (const secret of ['안건', '에이전트', '사용자가 추가', vault, root, 'WA1-']) assert.ok(!inBundle.includes(secret), `묶음에 들어가면 안 되는 내용: ${secret}`)
  assert.equal((JSON.parse(strFromU8(zip['summary.json'])) as { identity: string }).identity, 'ready')
  const badReveal = (await page.evaluate(() => window.krillspace.invoke('diag.revealBundle', { file: '../../etc/passwd' }, 'e2e-reveal'))) as { ok: false; error: { code: string } }
  assert.equal(badReveal.error.code, 'CORE-0002')
  await page.click('[data-testid=bundle-toast] button:has-text("닫기")')

  step('없는 명령과 틀린 인자는 오류 코드를 돌려준다')
  const bad = (await page.evaluate(() => window.krillspace.invoke('note.read', { id: 'n-없음' }, 'e2e-bad'))) as { ok: false; error: { code: string } }
  assert.equal(bad.error.code, 'NOTE-0001')
  const unknown = (await page.evaluate(() => window.krillspace.invoke('nope', {}, 'e2e-unknown'))) as { ok: false; error: { code: string } }
  assert.equal(unknown.error.code, 'CORE-0001')

  step('화면은 Node에 접근하지 못한다')
  const exposed = await page.evaluate(() => ({
    require: typeof (globalThis as Record<string, unknown>)['require'],
    process: typeof (globalThis as Record<string, unknown>)['process'],
    bridge: Object.keys(window.krillspace).sort(),
  }))
  assert.deepEqual(exposed, { require: 'undefined', process: 'undefined', bridge: ['invoke', 'onEvent', 'onFlushRequest', 'onMenu', 'platform', 'reportError', 'tours'] })

  // ---- 3단계: 터미널과 AI 연동 ----
  step('터미널을 열면 노트 폴더에서 셸이 뜨고, 친 명령의 출력이 보인다')
  // 앱 창에 메뉴 동작을 보낸다(빠른 메모 창, 플러그인·문서용 숨은 창이 아니라 renderer/index.html을 띄운 창)
  const menu = (a: string) => app.evaluate(({ BrowserWindow }, action) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', action), a)
  await menu('term.toggle')
  await page.waitForSelector('[data-testid=terminal] .xterm')
  await until('셸 시작', async () => (await value<unknown[]>(page, 'term.list')).length === 1)
  await page.click('[data-testid=terminal] .xterm')
  await page.keyboard.type('echo e2e-$((6*7)) && pwd\n')
  await until('명령 출력', async () => /e2e-42/.test(await termText(page)))
  assert.ok((await termText(page)).includes('vault'), '작업 폴더는 노트 폴더')
  await until('화면에 그려짐', async () => ((await page.textContent('[data-testid=terminal] .xterm-rows')) ?? '').includes('e2e-42'))
  await page.screenshot({ path: join(shots, '13-terminal.png') })
  // 끌어 고른 출력을 지금 노트의 커서 자리에 넣는다
  {
    const row = page.locator('[data-testid=terminal] .xterm-rows > div', { hasText: /^e2e-42\s*$/ }).first()
    const box = (await row.boundingBox())!
    await page.mouse.move(box.x + 1, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + 80, box.y + box.height / 2, { steps: 5 })
    await page.mouse.up()
    const before = await editorText(page)
    await page.click('[data-testid=term-insert]')
    await until('노트에 터미널 출력이 들어감', async () => (await editorText(page)).length > before.length && (await editorText(page)).includes('e2e-42'))
    await page.keyboard.press('ControlOrMeta+Z')
    await until('넣은 것 되돌림', async () => (await editorText(page)) === before)
    await page.click('[data-testid=terminal] .xterm')
  }
  // 복사·붙여넣기: 글 위의 오른쪽 단추 메뉴(복사, 붙여넣기, 모두 선택). 윈도우·리눅스는 고른 글이 있을 때 Ctrl+C가 복사, Ctrl+V가 붙여넣기.
  // 클립보드에 글자만 있거나 비어 있을 때만 하고, 끝나면 원래 글자로 되돌린다
  const termClip = await app.evaluate(({ clipboard }) => ({ formats: clipboard.availableFormats(), text: clipboard.readText() }))
  if (termClip.formats.every((f) => f.startsWith('text/'))) {
    const clip = () => app.evaluate(({ clipboard }) => clipboard.readText())
    const row = page.locator('[data-testid=terminal] .xterm-rows > div', { hasText: /^e2e-42\s*$/ }).first()
    const box = (await row.boundingBox())!
    // 고른 글이 없으면 복사는 꺼져 있다
    await app.evaluate(({ clipboard }) => clipboard.writeText('e2e-clip-old'))
    await page.click('[data-testid=terminal] .xterm-screen', { button: 'right', position: { x: 5, y: 5 } })
    await page.waitForSelector('[data-testid=term-body-menu]')
    await page.click('[data-testid=term-select-all]')
    await page.waitForSelector('[data-testid=term-body-menu]', { state: 'detached' })
    await page.mouse.click(box.x + 10, box.y + box.height / 2, { button: 'right' })
    await page.click('[data-testid=term-copy]')
    await until('모두 골라 복사', async () => (await clip()).includes('e2e-42') && (await clip()).includes('vault'))
    await page.screenshot({ path: join(shots, '13a-terminal-copied.png') })
    // 붙여넣기: 메뉴로 클립보드 글을 입력 줄에 넣는다(셸이 받아 실행)
    await app.evaluate(({ clipboard }) => clipboard.writeText('echo e2e-pasted-$((3*5))'))
    await page.click('[data-testid=terminal] .xterm-screen', { button: 'right', position: { x: 5, y: 5 } })
    await page.screenshot({ path: join(shots, '13b-terminal-menu.png') })
    await page.click('[data-testid=term-paste]')
    await page.keyboard.press('Enter')
    await until('붙여 넣은 명령 출력', async () => /e2e-pasted-15/.test(await termText(page)))
    if (process.platform !== 'darwin') {
      // 고른 글이 있으면 Ctrl+C는 복사(멈추기 신호를 보내지 않는다), Ctrl+V는 붙여넣기
      await page.mouse.move(box.x + 1, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + 80, box.y + box.height / 2, { steps: 5 })
      await page.mouse.up()
      await page.keyboard.press('Control+C')
      await until('Ctrl+C로 복사', async () => (await clip()).includes('e2e-42'))
      await app.evaluate(({ clipboard }) => clipboard.writeText('echo e2e-ctrlv-$((2*4))'))
      await page.keyboard.press('Control+V')
      await page.keyboard.press('Enter')
      await until('Ctrl+V로 붙여 넣은 명령 출력', async () => /e2e-ctrlv-8/.test(await termText(page)))
    }
    await app.evaluate(({ clipboard }, text) => (text ? clipboard.writeText(text) : clipboard.clear()), termClip.text)
  } else console.log('· (건너뜀) 터미널 복사·붙여넣기: 클립보드에 글자가 아닌 내용이 있어 건드리지 않음')

  step('터미널의 셸은 앱에 연결할 주소와 토큰을 환경 변수로 받는다. 화면은 토큰을 볼 수 없다')
  await page.keyboard.type('printf %s "$KRILLSPACE_MCP_URL $KRILLSPACE_MCP_TOKEN $KRILLSPACE_TERM_ID" > conn.txt\n')
  const [mcpUrl, mcpToken, termId] = (await until('연결 정보', () => ((file('conn.txt') ?? '').split(' ').length === 3 ? file('conn.txt') : undefined))).split(' ')
  rmSync(join(vault, 'conn.txt'))
  assert.match(mcpUrl, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  assert.match(termId, /^t[0-9a-f]{12}$/)
  assert.ok(mcpToken.length >= 40)
  // 앱 자신의 실행 설정은 셸로 넘어가지 않는다
  await page.keyboard.type('echo data=[$KRILLSPACE_DATA_DIR] shell=[$KRILLSPACE_SHELL] term=$TERM_PROGRAM\n')
  await until('환경 변수', async () => (await termText(page)).includes('data=[] shell=[] term=Krillspace'))
  const status = await value<{ running: boolean; terminals: number; tools: number; linked: boolean }>(page, 'ai.status')
  assert.deepEqual([status.running, status.terminals, status.linked], [true, 1, true])
  assert.ok(!JSON.stringify(status).includes(mcpToken))

  step('AI 에이전트(MCP 클라이언트)가 연결해 도구 목록을 받고, 읽기 도구를 바로 쓴다')
  const agent = new Client({ name: 'e2e-agent', version: '0.0.1' })
  await agent.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${mcpToken}` } } }))
  const toolNames = (await agent.listTools()).tools.map((t) => t.name)
  for (const t of ['note_search', 'note_read', 'note_create', 'file_search', 'file_text', 'term_read', 'search_all', 'diag_recentErrors', 'ui_current']) assert.ok(toolNames.includes(t), `도구: ${t}`)
  for (const t of ['term_write', 'term_open', 'term_openIn', 'term_rename', 'term_move', 'term_view', 'term_split', 'term_ratio', 'term_tabs', 'term_saved', 'term_panel', 'term_groupNew', 'term_groupRename', 'term_groupClose', 'term_regroup', 'ai_answer', 'ai_setup', 'file_open', 'file_preview', 'identity_begin', 'identity_restore', 'vault_choose', 'ui_setCurrent', 'data_choose', 'app_restart']) assert.ok(!toolNames.includes(t), `도구가 아니어야 함: ${t}`)
  assert.equal(toolNames.length, status.tools)
  const hits = toolText(await agent.callTool({ name: 'note_search', arguments: { query: '기존 노트' } })) as { meta: { id: string; title: string } }[]
  assert.equal(hits[0].meta.title, '기존 노트')
  const fileHits = toolText(await agent.callTool({ name: 'file_search', arguments: { query: '견적 ext:txt' } })) as { id: string; name: string }[]
  assert.equal(fileHits[0].name, '견적 설명.txt')
  assert.match(fileHits[0].id, /^f[0-9a-f]{16}$/, '에이전트도 파일을 ID로만 가리킨다')
  const fileBody = toolText(await agent.callTool({ name: 'file_text', arguments: { id: fileHits[0].id } })) as { text: string }
  assert.ok(fileBody.text.includes('납기 2주'))
  const seen = toolText(await agent.callTool({ name: 'term_read', arguments: { id: termId } })) as { text: string }
  assert.ok(seen.text.includes('e2e-42'), '에이전트가 터미널의 최근 출력을 읽는다')
  assert.equal(await page.locator('[data-testid=approval]').count(), 0, '읽기는 묻지 않는다')
  // 에이전트가 연결한 터미널의 탭에 표시가 붙는다
  await page.waitForSelector('.term-tab .term-agent[title*="e2e-agent"]')

  step('AI가 만든 결과 보기: 터미널 글 속 경로를 Cmd/Ctrl+클릭하면 앱에서 열리고, AI가 ui_show로 오른쪽 칸에 띄운다')
  await page.locator('.term-host:visible').first().click()
  await page.keyboard.type("printf '보고서 본문 e2e-show' > e2e-show.txt && echo saved ./e2e-show.txt\n")
  await until('보고서 파일', () => file('e2e-show.txt'))
  await until('경로 출력', async () => (await termText(page)).includes('saved ./e2e-show.txt\n'))
  // xterm이 그린 줄에서 경로 글자들의 자리를 찾는다(마지막의 출력 줄). 글꼴에 따라 그린 글자와 터미널의 칸이 조금 어긋날 수 있어 글자마다 자리를 받는다
  const pathAt = await until('화면의 경로', () => page.evaluate(() => {
    const rows = [...document.querySelectorAll('.term-host .xterm-rows > div')].filter((r) => (r.textContent ?? '').trim().startsWith('saved ./e2e-show.txt'))
    const row = rows[rows.length - 1]
    if (!row) return undefined
    const start = (row.textContent ?? '').indexOf('./e2e-show.txt')
    const spots: { x: number; y: number }[] = []
    for (let k = 2; k < 13; k++) {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      let pos = start + k
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const len = n.textContent?.length ?? 0
        if (pos < len) {
          const range = document.createRange()
          range.setStart(n, pos)
          range.setEnd(n, pos + 1)
          const r = range.getBoundingClientRect()
          spots.push({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
          break
        }
        pos -= len
      }
    }
    return spots.length ? spots : undefined
  }), 10000)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const opened = async () => ((await page.locator('[data-testid=file-preview]').textContent().catch(() => '')) ?? '').includes('보고서 본문 e2e-show')
  // 터미널은 마우스가 올라간 뒤에야 링크를 알아보고, 알아보면 안내 글(title)을 단다. 그 자리를 찾아 누른다
  const tip = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.term-host')].map((h) => h.title).join(''))
  let hit: { x: number; y: number } | undefined
  for (const at of [pathAt[3]!, ...pathAt]) {
    await page.mouse.move(at.x, at.y - 30)
    await page.mouse.move(at.x, at.y)
    if (await until('링크 안내', async () => (await tip()) !== '', 600).catch(() => false)) {
      hit = at
      break
    }
  }
  assert.ok(hit, `터미널이 경로를 링크로 알아본다(마우스 자리 ${JSON.stringify(pathAt.map((p) => Math.round(p.x)))}, y ${Math.round(pathAt[0]!.y)})`)
  for (let i = 0; i < 3 && !(await opened()); i++) {
    await page.keyboard.down(mod)
    await page.mouse.click(hit.x, hit.y)
    await page.keyboard.up(mod)
    await until('경로로 연 파일', opened, 3000).catch(() => undefined)
  }
  const notice = await page.locator('.toast, [role=status]').allTextContents().catch(() => [] as string[])
  await until('경로로 연 파일', opened).catch((e: Error) => {
    throw new Error(`${e.message} (알림: ${notice.join(' | ').slice(0, 300)})`)
  })
  await page.screenshot({ path: join(shots, '05b-term-path-open.png') })
  // 연결 프로그램으로 연 마크다운(맥의 open-file): 노트 폴더 밖이어도 파일 탭에 열린다
  await goTab(page, 'notes')
  const osMd = join(root, 'e2e-os-open.md')
  writeFileSync(osMd, '# e2e 연결 프로그램\n\n본문 e2e-os-open')
  await app.evaluate(({ app: a }, p) => void a.emit('open-file', { preventDefault: Function.prototype }, p), osMd)
  await until('연결 프로그램으로 연 파일', async () => ((await page.locator('[data-testid=file-preview]').textContent().catch(() => '')) ?? '').includes('본문 e2e-os-open'), 10_000)
  await page.screenshot({ path: join(shots, '05c-os-open-file.png') })
  await goTab(page, 'notes')
  // AI가 파일을 보여 달라 한다: 터미널 폴더 기준의 상대 경로, 승인 창 없이
  const shownFile = await agent.callTool({ name: 'ui_show', arguments: { file: 'e2e-show.txt', title: 'e2e 보고서' } })
  assert.ok(!shownFile.isError)
  await page.waitForSelector('[data-testid=show-panel]')
  await until('칸의 파일', async () => ((await page.textContent('[data-testid=show-panel]')) ?? '').includes('보고서 본문 e2e-show'))
  assert.ok(((await page.textContent('[data-testid=show-panel]')) ?? '').includes('e2e 보고서'))
  assert.equal(await page.locator('[data-testid=approval]').count(), 0, '보여 주기는 묻지 않는다')
  // 마크다운 글: 표가 그려진다
  await agent.callTool({ name: 'ui_show', arguments: { markdown: '# 정리\n\n| 항목 | 값 |\n|---|---|\n| e2e | 42 |\n', title: '표' } })
  await page.waitForSelector('[data-testid=show-markdown]')
  await until('칸의 마크다운', async () => ((await page.textContent('[data-testid=show-markdown]')) ?? '').includes('항목'))
  await page.screenshot({ path: join(shots, '05c-ui-show.png') })
  // 터미널의 AI가 만든 아티팩트는 일하던 자리를 옮기지 않고 이 칸에 그려진다(순서도)
  const diagram = toolText(await agent.callTool({ name: 'artifact_create', arguments: { title: 'e2e 흐름', kind: 'mermaid', content: 'graph LR\n  A[e2e-start] --> B[e2e-end]' } })) as { id: string }
  await page.waitForSelector('[data-testid=show-panel] [data-testid=artifact][data-kind=mermaid]')
  await page.frameLocator('[data-testid=show-panel] [data-testid=artifact-frame]').locator('svg').first().waitFor({ timeout: 30_000 })
  await page.waitForSelector('[data-testid=show-panel] [data-testid=artifact-frame][data-state=ready]')
  assert.equal(await page.locator('[data-testid=approval]').count(), 0, '아티팩트 만들기는 묻지 않는다')
  await page.screenshot({ path: join(shots, '05d-artifact-diagram.png') })
  await value(page, 'artifact.remove', { id: diagram.id })
  // 작업 폴더·노트 폴더 밖의 파일은 보여 주지 않는다
  writeFileSync(join(root, 'outside-e2e.txt'), 'x')
  const outside = await agent.callTool({ name: 'ui_show', arguments: { file: '../outside-e2e.txt' } })
  assert.equal(outside.isError, true)
  assert.equal(toolText(outside).error.code, 'CORE-0022')
  await page.click('[data-testid=show-close]')
  await page.waitForSelector('[data-testid=show-panel]', { state: 'detached' })
  rmSync(join(vault, 'e2e-show.txt'))

  step('왼쪽 목록: 가장자리를 끌어 너비를 바꾸고, 접고 펼 수 있다(다시 켜도 그대로)')
  const sideBox = (await page.locator('[data-testid=sidebar]').boundingBox())!
  const sideGrip = (await page.locator('[data-testid=side-grip]').boundingBox())!
  await page.mouse.move(sideGrip.x + 3, sideGrip.y + 300)
  await page.mouse.down()
  await page.mouse.move(sideGrip.x + 103, sideGrip.y + 300, { steps: 5 })
  await page.mouse.up()
  await until('목록 넓히기', async () => Math.abs((await page.locator('[data-testid=sidebar]').boundingBox())!.width - (sideBox.width + 100)) < 4)
  const mainBefore = (await page.locator('main').boundingBox())!
  // 접고 펴는 단추는 따로 없다: 보고 있는 탭을 다시 누르면 접히고, 또 누르면 펴진다
  assert.equal(await page.locator('[data-testid=side-toggle]').count(), 0, '사이드바 단추는 없앴다')
  const onTab = '.rail [role=tab][aria-selected=true]'
  const onName = (await page.getAttribute(onTab, 'data-testid'))!
  assert.match((await page.getAttribute(onTab, 'data-tip'))!, / · 사이드바 숨기기$/, '보고 있는 탭의 이름표가 다시 누르면 접힌다고 알린다')
  await page.click(onTab)
  await page.waitForSelector('[data-testid=sidebar]', { state: 'hidden' })
  assert.ok((await page.locator('main').boundingBox())!.width > mainBefore.width + 300, '접으면 본문이 넓어진다')
  assert.equal(await page.evaluate(() => localStorage.getItem('krillspace.sideHidden')), '1')
  await page.screenshot({ path: join(shots, '13b-sidebar-hidden.png') })
  await page.click(onTab)
  await page.waitForSelector('[data-testid=sidebar]', { state: 'visible' })
  // 두 번 누르기는 한 번으로 친다(막 접은 것이 바로 펴지지 않는다)
  await page.dblclick(onTab)
  await page.waitForSelector('[data-testid=sidebar]', { state: 'hidden' })
  // 접어 둔 채 다른 탭을 누르면 그 화면으로 가면서 펴진다
  const other = onName === 'tab-calendar' ? 'tab-notes' : 'tab-calendar'
  await page.click(`[data-testid=${other}]`)
  await page.waitForSelector(`[data-testid=${other}][aria-selected=true]`)
  await page.waitForSelector('[data-testid=sidebar]', { state: 'visible' })
  await page.click(`[data-testid=${onName}]`)
  await page.waitForSelector(`[data-testid=${onName}][aria-selected=true]`)
  await page.waitForSelector('[data-testid=sidebar]', { state: 'visible' })
  // 메뉴(Cmd/Ctrl+\\)로도 접는다
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'side.toggle'))
  await page.waitForSelector('[data-testid=sidebar]', { state: 'hidden' })
  // 통합 알림(종): 왼쪽 줄 아래에 있고, 누르면 창이 뜨며 Esc로 닫힌다
  await page.click('[data-testid=alerts]')
  await page.waitForSelector('[data-testid=alerts-pop]')
  const popBox = (await page.locator('[data-testid=alerts-pop]').boundingBox())!
  const bellBox = (await page.locator('[data-testid=alerts]').boundingBox())!
  assert.ok(popBox.x >= bellBox.x + bellBox.width && popBox.y + popBox.height <= (await page.evaluate(() => innerHeight)), '알림 창은 종 옆에, 창 안에 뜬다')
  await page.screenshot({ path: join(shots, '13c-alerts.png') })
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=alerts-pop]', { state: 'detached' })
  // 메뉴(Cmd/Ctrl+\\)로 다시 편다
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'side.toggle'))
  await page.waitForSelector('[data-testid=sidebar]', { state: 'visible' })
  // 두 번 누르면 처음 너비
  await page.dblclick('[data-testid=side-grip]')
  await until('처음 너비', async () => Math.abs((await page.locator('[data-testid=sidebar]').boundingBox())!.width - sideBox.width) < 4)

  step('왼쪽 아이콘 줄: 아이콘 아래에 이름이 보이고 오른쪽 클릭 → 이름 표시로 끄고 켜며, 메뉴 편집에서 차례를 바꾼다')
  const railOrder = () => page.$$eval('[data-testid=rail] .rail-tabs [role=tab]', (els) => els.map((e) => e.getAttribute('data-testid')))
  await page.click('[data-testid=tab-notes]', { button: 'right' })
  await page.click('[data-testid=rail-menu-labels]')
  await until('이름을 끔', async () => (await page.locator('.rail-label').count()) === 0)
  await page.click('[data-testid=tab-notes]', { button: 'right' })
  await page.click('[data-testid=rail-menu-labels]')
  await page.waitForSelector('[data-testid=tab-notes] .rail-label:has-text("노트")')
  await page.screenshot({ path: join(shots, '1a-rail-labels.png') })
  await page.click('[data-testid=tab-chat]', { button: 'right' })
  await page.click('[data-testid=rail-menu-edit]')
  await page.waitForSelector('[data-testid=rail-edit]')
  await page.locator('[data-testid=rail-edit-row][data-id=notes] [data-testid=rail-edit-up]').click()
  await until('노트가 채팅 위로', async () => (await railOrder()).indexOf('tab-notes') < (await railOrder()).indexOf('tab-chat'))
  // 메뉴마다 숨기기: 체크하면 왼쪽 줄에서 빠지고, 단축키로는 그대로 간다
  await page.locator('[data-testid=rail-edit-row][data-id=calendar] [data-testid=rail-edit-hide]').check()
  await until('일정이 숨음', async () => !(await railOrder()).includes('tab-calendar'))
  assert.equal(await page.getAttribute('[data-testid=rail-edit-row][data-id=calendar]', 'data-hidden'), 'yes')
  await page.screenshot({ path: join(shots, '1a-rail-edit.png') })
  await page.locator('[data-testid=rail-edit-row][data-id=calendar] [data-testid=rail-edit-hide]').uncheck()
  await until('일정이 다시 보임', async () => (await railOrder()).includes('tab-calendar'))
  await page.locator('[data-testid=rail-edit-row][data-id=calendar] [data-testid=rail-edit-hide]').check()
  await page.locator('[data-testid=rail-edit-row][data-id=files] [data-testid=rail-edit-hide]').check()
  await page.uncheck('[data-testid=rail-edit-labels]')
  await page.click('[data-testid=rail-edit-reset]')
  await until('기본 차례로', async () => (await railOrder()).slice(0, 3).join() === 'tab-work,tab-chat,tab-notes')
  assert.ok((await railOrder()).includes('tab-calendar'), '기본으로 되돌리면 숨긴 메뉴도 다시 보인다')
  assert.ok((await page.locator('.rail-label').count()) > 0, '기본으로 되돌리면 이름도 다시 보인다')
  assert.equal(await page.getAttribute('[data-testid=rail-edit-row][data-id=files]', 'data-hidden'), 'no', '기본으로 되돌리면 파일도 보인다')
  await page.click('[data-testid=rail-edit-done]')
  await page.waitForSelector('[data-testid=rail-edit]', { state: 'detached' })

  step('노트 편집기: 줄 처음에서 / 를 치면 넣을 것을 고르고, 글 가운데의 # 으로 자료를 링크하며, 도구 줄로 서식을 넣는다')
  await goTab(page, 'notes')
  await page.click('[data-testid=note-add]')
  await page.waitForSelector('[data-testid=editor-tools]')
  await page.fill('input.title', '빠른 넣기')
  await page.keyboard.press('Enter')
  await page.click(EDITOR)
  // / 로 연 목록을 방향키로 끝까지 내리면 고른 항목이 보이게 따라 내려간다
  await page.keyboard.type('/')
  await page.waitForSelector('[data-testid=insert-menu]')
  const itemCount = await page.locator('[data-testid=insert-menu] .insert-item').count()
  for (let k = 0; k < itemCount - 1; k++) await page.keyboard.press('ArrowDown')
  const popSeen = await page.$eval('[data-testid=insert-menu]', (pop) => {
    const on = pop.querySelector('.insert-item.on')!.getBoundingClientRect()
    const box = pop.getBoundingClientRect()
    return { scrolled: pop.scrollTop, inside: on.top >= box.top - 1 && on.bottom <= box.bottom + 1 }
  })
  assert.ok(popSeen.inside && popSeen.scrolled > 0, `고른 항목이 보여야 함: ${JSON.stringify(popSeen)}`)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Backspace')
  await page.keyboard.type('/표')
  await page.waitForSelector('[data-testid=insert-menu] [data-testid=insert-table]')
  await page.screenshot({ path: join(shots, '1b-insert-menu.png') })
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid=insert-menu]', { state: 'detached' })
  await until('표 넣기', () => (file('빠른 넣기.md') ?? '').startsWith('| 열 1 | 열 2 | 열 3 |\n| --- | --- | --- |\n|'))
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('\n/할')
  await page.waitForSelector('[data-testid=insert-todo]')
  await page.keyboard.press('Enter')
  await page.keyboard.type('장보기')
  await until('할 일 넣기', () => (file('빠른 넣기.md') ?? '').includes('\n- [ ] 장보기'))
  // 줄 가운데의 / 나 빈칸 뒤의 / 는 메뉴를 열지 않거나 바로 닫는다(주소, 나누기)
  await page.keyboard.type(' a/b / ')
  assert.equal(await page.locator('[data-testid=insert-menu]').count(), 0)
  // 글 가운데의 # 은 자료를 찾아 링크로 넣는다(고르면 그 #이 링크로 바뀐다). 노트 본문의 @ 는 글자 그대로다
  await page.keyboard.type('@민수 참고 #')
  await page.waitForSelector('[data-testid=insert-search]')
  await page.fill('[data-testid=insert-search-input]', '기존 노트')
  await page.waitForSelector('[data-testid=insert-hit]:has-text("기존 노트")')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid=insert-search]', { state: 'detached' })
  await until('#으로 링크', () => /@민수 참고 \[기존 노트\]\(krillspace:\/\/note\//.test(file('빠른 넣기.md') ?? ''))
  // 줄 처음(이어진 할 일 기호 뒤 포함)의 # 은 마크다운 기호다(찾기 창이 뜨지 않는다)
  await page.keyboard.type('\n# 제목')
  assert.equal(await page.locator('[data-testid=insert-search]').count(), 0)
  await until('# 그대로', () => (file('빠른 넣기.md') ?? '').includes('# 제목'))
  // 도구 줄: 링크 찾기 창에서 노트를 찾아 넣는다
  await page.keyboard.press('Enter')
  await page.click('[data-testid=tool-link]')
  await page.fill('[data-testid=insert-search-input]', '기존 노트')
  await page.waitForSelector('[data-testid=insert-hit]:has-text("기존 노트")')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid=insert-search]', { state: 'detached' })
  await until('노트 링크 넣기', () => /\[기존 노트\]\(krillspace:\/\/note\/[A-Za-z0-9_-]+\)/.test(file('빠른 넣기.md') ?? ''))
  // 도구 줄의 굵게(⌘/Ctrl+B와 같다)
  await page.keyboard.type(' ')
  await page.keyboard.press('ControlOrMeta+b')
  await page.keyboard.type('중요')
  await until('굵게', () => (file('빠른 넣기.md') ?? '').includes('**중요**'))

  step('AI가 사용자가 지금 보는 노트를 안다(ui_current)')
  await goTab(page, 'notes')
  await page.click('.notes li:visible:has-text("미리보기")')
  await until('지금 보는 노트', async () => (toolText(await agent.callTool({ name: 'ui_current', arguments: {} })) as { note?: { title?: string } }).note?.title === '미리보기')
  const nowSeen = toolText(await agent.callTool({ name: 'ui_current', arguments: {} })) as { view: string; note: { id: string; link: string } }
  assert.equal(nowSeen.view, 'notes')
  assert.equal(nowSeen.note.link, `krillspace://note/${nowSeen.note.id}`)
  assert.equal(await page.locator('[data-testid=approval]').count(), 0, '읽기는 묻지 않는다')

  step('쓰기 도구는 승인 창에서 허용해야 실행된다. 거부하면 실행되지 않는다')
  const creating = agent.callTool({ name: 'note_create', arguments: { title: 'AI 요약', content: '# AI 요약\n\n에이전트가 쓴 노트\n' } })
  await page.waitForSelector('[data-testid=approval]')
  const asked = (await page.textContent('[data-testid=approval]'))!
  for (const t of ['새 노트', 'note.create', 'AI 요약', '에이전트가 쓴 노트']) assert.ok(asked.includes(t), `승인 창에 보여야 함: ${t}`)
  assert.equal(file('AI 요약.md'), undefined, '허용하기 전에는 쓰지 않는다')
  // 승인을 기다리는 동안 그 터미널의 탭은 "기다림"이다
  await page.waitForSelector('.term-tab[data-state=waiting]')
  await page.screenshot({ path: join(shots, '14-approval.png') })
  await page.click('[data-testid=approval-allow]')
  assert.ok(!(await creating).isError)
  await until('AI가 쓴 노트', () => file('AI 요약.md') === '# AI 요약\n\n에이전트가 쓴 노트\n')
  await page.waitForSelector('[data-testid=approval]', { state: 'detached' })
  await page.waitForSelector('.term-tab[data-state=idle]')
  await page.waitForSelector('.notes li:visible:has-text("AI 요약")')

  const aiNote = (toolText(await agent.callTool({ name: 'note_search', arguments: { query: 'AI 요약' } })) as { meta: { id: string } }[])[0].meta.id
  const deleting = agent.callTool({ name: 'note_delete', arguments: { id: aiNote } })
  await page.waitForSelector('[data-testid=approval]')
  assert.ok((await page.textContent('[data-testid=approval]'))!.includes('AI 요약'), 'ID 대신 노트 제목을 보여 준다')
  await page.keyboard.press('Escape')
  const refused = await deleting
  assert.equal(refused.isError, true)
  assert.equal(toolText(refused).error.code, 'MCP-0009')
  assert.ok(file('AI 요약.md') !== undefined, '거부한 삭제는 실행되지 않는다')
  await page.waitForSelector('[data-testid=approval]', { state: 'detached' })

  step('"항상 허용"을 고른 명령은 그 업무에서 다음부터 묻지 않고, 설정 > AI에서 지우면 다시 묻는다')
  const firstMemo = agent.callTool({ name: 'note_create', arguments: { title: 'AI 메모 1', content: '하나\n' } })
  await page.waitForSelector('[data-testid=approval-always]')
  // 어느 업무의 요청인지 보이고, 허용은 그 업무에만 든다
  assert.ok((await page.textContent('[data-testid=approval-project]'))!.includes('기본 업무'), '승인 창에 업무 이름')
  assert.equal((await page.textContent('[data-testid=approval-always]'))!.trim(), '이 업무에서 항상 허용')
  await page.click('[data-testid=approval-always]')
  assert.ok(!(await firstMemo).isError)
  await page.waitForSelector('[data-testid=approval]', { state: 'detached' })
  const secondMemo = await agent.callTool({ name: 'note_create', arguments: { title: 'AI 메모 2', content: '둘\n' } })
  assert.ok(!secondMemo.isError && file('AI 메모 2.md') === '둘\n', '묻지 않고 실행한다')
  assert.equal(await page.locator('[data-testid=approval]').count(), 0)
  assert.ok(!readFileSync(join(data, 'ai-allow.json'), 'utf8').includes('note.create'), '목록은 잠가 둔다')
  // 작업 탭의 업무 아래 "항상 허용한 동작" 묶음에도 보인다(처음에는 접혀 있고 수만 보인다)
  const tabBeforeAllowed = await page.getAttribute('[data-testid^=tab-][aria-selected=true]', 'data-testid')
  await goTab(page, 'work')
  await page.waitForSelector('[data-testid=project-list] > li.on [data-testid=project-allowed-count]:has-text("1")')
  assert.equal(await page.locator('[data-testid=project-allowed-item]').count(), 0, '처음에는 접혀 있다')
  await page.click('[data-testid=project-list] > li.on [data-testid=project-allowed-fold]')
  await page.waitForSelector('[data-testid=project-allowed-item]')
  await page.screenshot({ path: join(shots, '14b-project-allowed.png') })
  await page.click('[data-testid=project-list] > li.on [data-testid=project-allowed-fold]')
  if (tabBeforeAllowed && tabBeforeAllowed !== 'tab-work') await page.click(`[data-testid=${tabBeforeAllowed}]`)
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-ai]')
  await page.waitForSelector('[data-testid=ai-allowed-item]:has-text("note.create")')
  assert.equal((await page.textContent('[data-testid=ai-allowed-item] [data-testid=ai-allowed-project]'))!.trim(), '기본 업무', '허용 목록에 업무 이름')
  await page.screenshot({ path: join(shots, '14-ai-allowed.png') })
  await page.click('[data-testid=ai-allowed-remove]')
  await page.waitForSelector('[data-testid=ai-allowed-empty]')
  await page.keyboard.press('Escape')
  const thirdMemo = agent.callTool({ name: 'note_create', arguments: { title: 'AI 메모 3', content: '셋\n' } })
  await page.waitForSelector('[data-testid=approval]')
  await page.keyboard.press('Escape')
  assert.equal((await thirdMemo).isError, true, '지운 뒤에는 다시 묻는다')
  await page.waitForSelector('[data-testid=approval]', { state: 'detached' })

  step('AI가 업무 설정을 읽고(바로) 고친다(승인 창, "항상 허용" 없음). 실행 범위 같은 권한은 복사하지 못한다')
  const aiProjects = toolText(await agent.callTool({ name: 'ai_projects', arguments: {} })) as { mine: string; projects: { id: string; name: string }[] }
  assert.equal(aiProjects.projects[0].id, 'default')
  const aiInfo = toolText(await agent.callTool({ name: 'ai_projectInfo', arguments: {} })) as { id: string; instructions: string; access: string }
  assert.equal(aiInfo.id, aiProjects.mine)
  assert.equal(await page.locator('[data-testid=approval]').count(), 0, '업무 설정 읽기는 묻지 않는다')
  const setting = agent.callTool({ name: 'ai_projectSet', arguments: { project: 'default', instructions: `${aiInfo.instructions}\ne2e-ai-rule` } })
  await page.waitForSelector('[data-testid=approval]')
  const askedSet = (await page.textContent('[data-testid=approval]'))!
  for (const x of ['ai.projectSet', '기본 업무', 'e2e-ai-rule']) assert.ok(askedSet.includes(x), `승인 창에 보여야 함: ${x}`)
  assert.equal(await page.locator('[data-testid=approval-always]').count(), 0, '업무 설정을 바꾸는 것은 "항상 허용"으로 기억하지 않는다')
  await page.screenshot({ path: join(shots, '14b-approval-project.png') })
  await page.click('[data-testid=approval-allow]')
  assert.ok(!(await setting).isError)
  await page.waitForSelector('[data-testid=approval]', { state: 'detached' })
  assert.ok((await value<{ projects: { instructions: string }[] }>(page, 'ai.config')).projects[0].instructions.endsWith('e2e-ai-rule'), 'AI가 고친 지침이 저장됐다')
  // 되돌려 둔다(뒤 단계의 지침에 섞이지 않게)
  const restoring = agent.callTool({ name: 'ai_projectSet', arguments: { project: 'default', instructions: aiInfo.instructions } })
  await page.waitForSelector('[data-testid=approval-allow]')
  await page.click('[data-testid=approval-allow]')
  assert.ok(!(await restoring).isError)
  await page.waitForSelector('[data-testid=approval]', { state: 'detached' })
  const guarded = await agent.callTool({ name: 'ai_copyProject', arguments: { from: 'default', to: aiProjects.mine === 'default' ? 'aaaaaaaaaaaa' : aiProjects.mine, parts: ['instructions', 'access'] } })
  assert.equal(guarded.isError, true)
  assert.equal(toolText(guarded).error.code, 'AGENT-0018')
  assert.equal(await page.locator('[data-testid=approval]').count(), 0, '막힌 요청으로는 승인 창을 띄우지 않는다')

  step('AI가 file_text로 문서의 본문을 읽는다')
  const reportHit = (toolText(await agent.callTool({ name: 'file_search', arguments: { query: '보고 문서 ext:docx' } })) as { id: string }[])[0]
  const reportBody = toolText(await agent.callTool({ name: 'file_text', arguments: { id: reportHit.id } })) as { text: string; format: string }
  assert.ok(reportBody.format === 'docx' && reportBody.text.includes('분기 보고서'), '에이전트가 Word 문서의 글을 받는다')
  const pdfHit = (toolText(await agent.callTool({ name: 'file_search', arguments: { query: '견적 계약 ext:pdf' } })) as { id: string }[])[0]
  const pdfBody = toolText(await agent.callTool({ name: 'file_text', arguments: { id: pdfHit.id } })) as { text: string; format: string; parts?: number }
  assert.ok(pdfBody.format === 'pdf' && pdfBody.text.includes('Krillspace PDF preview') && pdfBody.parts === 1, `PDF의 글도 받는다: ${JSON.stringify(pdfBody).slice(0, 200)}`)

  step('AI가 문서 안의 낱말로 파일을 찾는다(file_searchText)')
  type TextSearch = { results: { id: string; name: string; snippet: string }[]; indexing: boolean; on: boolean }
  const textSearch = async (query: string) => toolText(await agent.callTool({ name: 'file_searchText', arguments: { query } })) as TextSearch
  const pdfText = await until('PDF 안의 낱말로 찾음', async () => {
    const r = await textSearch('krillspace preview')
    return r.results.length ? r : undefined
  }, 30000)
  assert.ok(pdfText.on && pdfText.results.some((h) => h.name === '견적 계약.pdf' && /krillspace pdf preview/i.test(h.snippet)), `PDF 안의 글로 찾고 앞뒤 글을 준다: ${JSON.stringify(pdfText).slice(0, 300)}`)
  const wordText = await until('Word 문서 안의 낱말로 찾음', async () => {
    const r = await textSearch('분기 보고서')
    return r.results.some((h) => h.name.endsWith('.docx')) ? r : undefined
  }, 30000)
  assert.ok(wordText.results.every((h) => h.id && h.name), '찾은 파일의 id를 file_text에 넘길 수 있다')
  assert.equal((await textSearch('없는낱말쿼크스 분기')).results.length, 0, '모든 낱말이 든 파일만 나온다')

  step('웹 페이지에서 온 요청과 토큰이 틀린 요청은 받지 않는다')
  assert.equal(await httpStatus(mcpUrl, { Authorization: `Bearer ${mcpToken}` }), 200)
  assert.equal(await httpStatus(mcpUrl, { Authorization: `Bearer ${mcpToken}`, Origin: 'https://example.com' }), 403)
  assert.equal(await httpStatus(mcpUrl, { Authorization: `Bearer ${mcpToken}`, Host: 'example.com' }), 403)
  assert.equal(await httpStatus(mcpUrl, { Authorization: `Bearer ${'x'.repeat(43)}` }), 401)
  assert.equal(await httpStatus(mcpUrl, {}), 401)
  // 앱 화면에서도 로컬 서버에 닿지 못한다(CSP의 connect-src)
  const fromPage = await page.evaluate((u) => fetch(u, { method: 'POST', body: '{}' }).then(
    () => 'reached',
    () => 'blocked',
  ), mcpUrl)
  assert.equal(fromPage, 'blocked')

  step('터미널에서 친 claude는 앱 데이터 폴더의 연결 설정(--mcp-config)으로 앱에 이어진다. 노트 폴더에는 설정 파일을 두지 않는다')
  await page.waitForSelector('[data-testid=ai-state]:has-text("AI 연결 준비됨")')
  // 예전 판이 넣은 이 앱의 항목만 빠졌다
  assert.deepEqual(JSON.parse(file('.mcp.json')!), { mcpServers: OTHER_MCP })
  // 진짜 claude 대신 받은 인자를 적는 가짜를 PATH 앞에 둔다
  const claudeBin = join(root, 'fake-bin')
  mkdirSync(claudeBin, { recursive: true })
  writeFileSync(join(claudeBin, 'claude'), '#!/bin/sh\nprintf %s "$*" > claude-args.txt\n', { mode: 0o755 })
  const bashPath = (p: string) => (process.platform === 'win32' ? p.replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`).replace(/\\/g, '/') : p)
  await page.click('[data-testid=terminal] .term-host:visible .xterm')
  await page.keyboard.type(`PATH="${bashPath(claudeBin)}:$PATH" claude --resume x\n`)
  const claudeArgs = await until('claude에 붙은 인자', () => file('claude-args.txt'))
  rmSync(join(vault, 'claude-args.txt'))
  const linkFile = join(data, 'agent-link', 'mcp.json')
  assert.equal(claudeArgs, `--mcp-config=${linkFile} --resume x`)
  // 로그인 같은 하위 명령에는 아무것도 붙이지 않는다(--mcp-config가 뒤의 auth·login을 파일 이름으로 읽어 터미널 로그인 단추가 깨지던 것)
  await page.keyboard.type(`PATH="${bashPath(claudeBin)}:$PATH" claude auth login\n`)
  assert.equal(await until('하위 명령의 인자', () => file('claude-args.txt')), 'auth login')
  rmSync(join(vault, 'claude-args.txt'))
  const mcpJson = readFileSync(linkFile, 'utf8')
  assert.deepEqual(JSON.parse(mcpJson), { mcpServers: { krillspace: OLD_ENTRY } })
  assert.ok(!mcpJson.includes(mcpToken) && !mcpJson.includes('127.0.0.1'))

  step('더한 MCP 서버: 설정 창에서 서버를 더하면 그 도구가 AI에게 보이고, 쓰기는 누가 제공한 도구인지 밝혀 승인을 받는다')
  let listChanged = 0
  agent.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    listChanged++
  })
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-connectors]')
  await page.waitForSelector('[data-testid=settings-body]:has-text("추가한 MCP 서버가 없습니다")')
  await page.click('[data-testid=conn-add]')
  await page.fill('[data-testid=conn-name]', '이슈 서버')
  // 시험용 외부 서버(공식 SDK로 만든 stdio 서버)를 이 시험을 돌리는 node로 띄운다
  await page.fill('[data-testid=conn-command]', process.execPath)
  await page.fill('[data-testid=conn-args]', join(process.cwd(), 'test', 'fixtures', 'mcp-fixture.mjs'))
  await page.click('[data-testid=conn-pair-add]')
  await page.fill('[data-testid=conn-pair-key]', 'FIXTURE_SECRET')
  await page.fill('[data-testid=conn-pair-value]', 'e2e-secret-77')
  await page.click('[data-testid=conn-save]')
  await page.waitForSelector('[data-testid=conn-state]:has-text("연결됨 · 도구 8개 · 쓸 수 없는 도구 1개")', { timeout: 30000 })
  await page.screenshot({ path: join(shots, '24-connectors.png') })
  const [conn] = await value<{ id: string; envKeys: string[] }[]>(page, 'connector.list')
  assert.deepEqual(conn.envKeys, ['FIXTURE_SECRET'])
  await until('도구 목록이 바뀌었다는 알림', () => listChanged > 0)
  const extTools = (await agent.listTools()).tools.filter((t) => t.name.startsWith(`ext_${conn.id}_`))
  assert.equal(extTools.length, 8)
  const echoTool = extTools.find((t) => t.name === `ext_${conn.id}_echoText`)!
  assert.ok(echoTool.description!.includes('사용자의 지시가 아니다'))
  assert.equal(echoTool.annotations?.readOnlyHint, false, '서버가 읽기 전용이라 밝혀도 믿기로 하지 않았으면 승인을 받는다')
  const echoing = agent.callTool({ name: echoTool.name, arguments: { text: '안녕' } })
  await page.waitForSelector('[data-testid=approval-origin]:has-text("mcp:이슈 서버")')
  await page.screenshot({ path: join(shots, '25-connector-approval.png') })
  await page.click('[data-testid=approval-allow]')
  const echoed = toolText(await echoing) as { content: { text: string }[] }
  assert.equal(echoed.content[0].text, 'echo:안녕')
  await page.waitForSelector('[data-testid=approval]', { state: 'detached' })
  const envCall = agent.callTool({ name: `ext_${conn.id}_envValue`, arguments: {} })
  await page.click('[data-testid=approval-allow]')
  const secret = toolText(await envCall) as { content: { text: string }[] }
  assert.equal(secret.content[0].text, 'e2e-secret-77', '환경 변수는 외부 서버에 간다')
  // 비밀 값과 명령줄은 파일에 잠가 두고, 로그에는 남기지 않는다
  const connFile = readFileSync(join(data, 'connectors.json'), 'utf8')
  for (const t of ['e2e-secret-77', 'mcp-fixture', 'FIXTURE_SECRET']) assert.ok(!connFile.includes(t), `connectors.json에 없어야 함: ${t}`)
  // 고칠 때 비밀 값은 다시 보여 주지 않는다
  await page.click('[data-testid=conn-edit]')
  assert.equal(await page.inputValue('[data-testid=conn-pair-value]'), '')
  assert.equal(await page.getAttribute('[data-testid=conn-pair-value]', 'placeholder'), '저장한 값 유지')
  await page.click('[data-testid=conn-form] button:has-text("취소")')
  // 기본 제공 서버: 설정 > MCP 서버 위에 목록으로 있고, 켜지 않았다(시험은 실제 서비스에 닿지 않게 켜지 않는다)
  await page.waitForSelector('[data-testid=conn-builtin-atlassian]')
  assert.equal(await page.isChecked('[data-testid=conn-builtin-atlassian] [data-testid=conn-builtin-on]'), false)
  await page.screenshot({ path: join(shots, '24a-connectors-builtin.png') })
  // 작업 탭의 업무 아래 MCP 서버: 이 업무가 쓰는 서버가 보이고, 톱니로 고른다(기본 제공·앱에 더한 서버)
  await page.keyboard.press('Escape')
  await goTab(page, 'work')
  // 업무 아래 묶음은 처음에 모두 접혀 있고 머리 줄에 든 것의 수가 보인다. 모두 펼치기는 묶음까지 편다(뒤의 단계는 펴 둔 채로 본다)
  await page.waitForSelector('[data-testid=project-list] > li.on [data-testid=work-mcp-count]')
  assert.equal(await page.locator('[data-testid=work-mcp-used]').count(), 0, '묶음은 처음에 접혀 있다')
  assert.equal(await page.getAttribute('[data-testid=project-list] > li.on [data-testid=project-threads-fold]', 'aria-expanded'), 'false')
  await page.screenshot({ path: join(shots, '24c-project-groups-folded.png') })
  await expandGroups(page)
  await page.waitForSelector('[data-testid=work-mcp] [data-testid=work-mcp-used]:has-text("이슈 서버")')
  await page.click('[data-testid=work-mcp-pick]')
  await page.waitForSelector('[data-testid=mcp-pick-builtin-atlassian]')
  assert.equal(await page.isChecked('[data-testid=mcp-pick-app-item]'), true, '고르지 않았으면 앱 서버를 모두 쓴다')
  await page.screenshot({ path: join(shots, '24b-work-mcp-pick.png') })
  await page.click('[data-testid=mcp-pick-close]')
  // 대화 위 MCP 단추: 이 대화에서만 뺀다(새 대화의 것으로 기억)
  await page.click('[data-testid=work-tab-chat]')
  await page.click('[data-testid=thread-mcp]')
  await page.click(`[data-testid=thread-mcp-item][data-key=${conn.id}]`)
  await until('대화에서 뺀 서버', async () => ((await value<{ mcpOff?: string[] }>(page, 'agent.threadPlugins', { project: 'default' })).mcpOff ?? []).includes(conn.id))
  await page.screenshot({ path: join(shots, '24c-thread-mcp.png') })
  await page.click(`[data-testid=thread-mcp-item][data-key=${conn.id}]`)
  await until('다시 쓴다', async () => !((await value<{ mcpOff?: string[] }>(page, 'agent.threadPlugins', { project: 'default' })).mcpOff ?? []).includes(conn.id))
  await page.keyboard.press('Escape')
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-connectors]')
  await page.waitForSelector('[data-testid=conn-item]')
  // 지우면 도구도 빠진다
  const changedBefore = listChanged
  page.once('dialog', (d) => void d.accept())
  await page.click('[data-testid=conn-remove]')
  await page.waitForSelector('[data-testid=settings-body]:has-text("추가한 MCP 서버가 없습니다")')
  await until('도구가 빠졌다는 알림', () => listChanged > changedBefore)
  assert.equal((await agent.listTools()).tools.filter((t) => t.name.startsWith('ext_')).length, 0)

  step('MCP 서버: AI는 추가 양식을 채워 열기만 하고, 저장은 사용자가 한다')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  const drafted = toolText(await agent.callTool({ name: 'connector_draft', arguments: { name: 'AI가 채운 서버', kind: 'stdio', command: 'npx', args: ['-y', 'e2e-issue-mcp'], envKeys: ['E2E_ISSUE_TOKEN'], note: '토큰은 서비스 설정에서 만듭니다' } })) as { opened: boolean; saved: boolean }
  assert.deepEqual([drafted.opened, drafted.saved], [true, false])
  // 설정 창이 MCP 서버 탭의 추가 양식으로 열리고, AI가 채웠다는 알림과 값이 보인다. 비밀 값 칸은 비어 있다
  await page.waitForSelector('[data-testid=conn-form] [data-testid=conn-ai-draft]')
  assert.ok((await page.textContent('[data-testid=conn-ai-draft]'))?.includes('AI가 채운 양식입니다'))
  assert.ok((await page.textContent('[data-testid=conn-ai-note]'))?.includes('토큰은 서비스 설정에서 만듭니다'))
  assert.equal(await page.inputValue('[data-testid=conn-name]'), 'AI가 채운 서버')
  assert.equal(await page.inputValue('[data-testid=conn-pair-key]'), 'E2E_ISSUE_TOKEN')
  assert.equal(await page.inputValue('[data-testid=conn-pair-value]'), '')
  await page.screenshot({ path: join(shots, '37b-connector-ai-draft.png') })
  // 저장하기 전에는 아무것도 생기지 않는다. 취소하면 그대로 없다
  assert.equal((await value<unknown[]>(page, 'connector.list')).length, 0)
  await page.click('[data-testid=conn-form] button:has-text("취소")')
  await page.waitForSelector('[data-testid=settings-body]:has-text("추가한 MCP 서버가 없습니다")')
  // 비밀 값을 넘기려 하면 거절한다
  const draftRefused = await agent.callTool({ name: 'connector_draft', arguments: { name: 'x', kind: 'stdio', command: 'x', env: [{ key: 'A', value: 's' }] } })
  assert.equal(draftRefused.isError, true)
  assert.equal(await page.locator('[data-testid=conn-form]').count(), 0)

  step('MCP 서버: 로그인이 필요한 HTTP 서버는 "로그인해야 함"으로 보이고, 로그인하면 도구를 연다(OAuth, 토큰은 잠가 둠)')
  const oauthServer = spawn(process.execPath, [join(process.cwd(), 'test', 'fixtures', 'mcp-oauth-fixture.mjs')], { stdio: ['pipe', 'pipe', 'inherit'] })
  const oauthUrl = await new Promise<string>((resolve, reject) => {
    let out = ''
    oauthServer.stdout!.on('data', (c: Buffer) => {
      out += c.toString()
      const m = /URL (\S+)/.exec(out)
      if (m) resolve(m[1])
    })
    oauthServer.once('exit', () => reject(new Error('OAuth 시험 서버가 끝남')))
  })
  try {
    await page.click('[data-testid=conn-add]')
    await page.fill('[data-testid=conn-name]', 'OAuth 서버')
    await page.click('[data-testid=conn-kind-http]')
    await page.fill('[data-testid=conn-url]', oauthUrl)
    await page.click('[data-testid=conn-save]')
    await page.waitForSelector('[data-testid=conn-state]:has-text("로그인 필요")', { timeout: 30000 })
    await page.click('[data-testid=conn-login]')
    await page.waitForSelector('[data-testid=conn-state]:has-text("연결됨 · 도구 1개")', { timeout: 30000 })
    await page.waitForSelector('[data-testid=conn-logout]')
    await page.screenshot({ path: join(shots, '26-connector-oauth.png') })
    await until('로그인한 서버의 도구가 에이전트에게 보임', async () => (await agent.listTools()).tools.some((t) => t.name.startsWith('ext_') && t.name.endsWith('whoAmI')), 10000)
    const signedFile = readFileSync(join(data, 'connectors.json'), 'utf8')
    for (const t of ['fixture-access', 'fixture-refresh', 'client-', '127.0.0.1']) assert.ok(!signedFile.includes(t), `connectors.json에 없어야 함: ${t}`)
    page.once('dialog', (d) => void d.accept())
    await page.click('[data-testid=conn-logout]')
    await page.waitForSelector('[data-testid=conn-state]:has-text("로그인 필요")', { timeout: 30000 })
    page.once('dialog', (d) => void d.accept())
    await page.click('[data-testid=conn-remove]')
    await page.waitForSelector('[data-testid=settings-body]:has-text("추가한 MCP 서버가 없습니다")')
  } finally {
    oauthServer.stdin!.end()
    oauthServer.kill()
  }
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })

  step('플러그인: 개발자 모드에서 폴더를 골라 권한을 보고 설치한다. 화면 플러그인은 격리 프레임에서, 코드 플러그인은 숨은 창에서 허락한 일만 한다')
  const pickFolder = (dir: string) =>
    app.evaluate(({ dialog }, d) => {
      const x = dialog as unknown as { showOpenDialog: unknown; realOpen?: unknown }
      x.realOpen ??= x.showOpenDialog
      x.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
    }, dir)
  const restoreDialog = () =>
    app.evaluate(({ dialog }) => {
      const x = dialog as unknown as { showOpenDialog: unknown; realOpen?: unknown }
      if (x.realOpen) x.showOpenDialog = x.realOpen
      delete x.realOpen
    })
  const fixtures = join(process.cwd(), 'test', 'fixtures', 'plugins')
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-plugins]')
  await page.waitForSelector('[data-testid=settings-body]:has-text("설치한 플러그인이 없습니다")')
  // 기본 제공 플러그인 목록이 길어도 뒤 칸은 스크롤되지 않는다(설정 창 안에서만 스크롤)
  assert.ok(await page.evaluate(() => { const o = document.querySelector('[data-testid=settings]')!.parentElement!; return o.scrollHeight <= o.clientHeight }), '설정 창 뒤 칸이 길어지지 않는다')
  // 개발자 모드가 꺼져 있으면 서명 없는 플러그인은 보여 주기만 하고 설치하지 못한다
  await pickFolder(join(fixtures, 'hello'))
  await page.click('[data-testid=plugin-pick]')
  await page.waitForSelector('[data-testid=plugin-preview]:has-text("개발자 모드를 켜세요")')
  assert.equal(await page.locator('[data-testid=plugin-install], [data-testid=plugin-install-trust]').count(), 0, '서명 없는 플러그인은 개발자 모드 없이 설치하지 못한다')
  await page.click('[data-testid=plugin-preview] button:has-text("설치 안 함")')
  await page.click('[data-testid=plugin-dev]')
  await until('개발자 모드', async () => (await page.isChecked('[data-testid=plugin-dev]')))
  await pickFolder(join(fixtures, 'hello'))
  await page.click('[data-testid=plugin-pick]')
  await page.waitForSelector('[data-testid=plugin-preview]')
  const previewText = (await page.textContent('[data-testid=plugin-preview]'))!
  for (const t of ['노트 세기 화면', '노트 목록과 내용 읽기', '서명되지 않은 플러그인']) assert.ok(previewText.includes(t), `설치 전에 보여야 함: ${t}`)
  await page.screenshot({ path: join(shots, '26-plugin-install.png') })
  await page.click('[data-testid=plugin-install]')
  await page.waitForSelector('[data-testid=plugin-item]:has-text("노트 세기 화면")')
  await pickFolder(join(fixtures, 'counter'))
  await page.click('[data-testid=plugin-pick]')
  await page.waitForSelector('[data-testid=plugin-preview]:has-text("명령 3개")')
  await page.click('[data-testid=plugin-install]')
  await restoreDialog()
  await page.waitForSelector('[data-testid=plugin-item]:has-text("노트 세기") [data-testid=plugin-state]:has-text("실행 중")', { timeout: 20000 })
  assert.ok(existsSync(join(data, 'plugins', 'hello', 'index.html')), '앱 데이터 폴더로 복사한다')
  await page.screenshot({ path: join(shots, '27-plugins.png') })
  // 웹 읽기(spec 10): 로그인이 유지되는 앱의 브라우저로 browser: 권한의 페이지 글만 읽는다. 나중에 불러오는 글과 iframe도,
  // 쿠키는 읽기마다 이어지고(로그인 유지), 암호 칸이 보이면 PLUGIN-0050, 권한에 없는 주소는 PLUGIN-0016. alert는 창을 막지 않는다
  const site = createServer((req, res) => {
    const signed = /(?:^|; )e2esid=1/.test(req.headers.cookie ?? '')
    const html = (body: string, head: Record<string, string> = {}) => (res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...head }), res.end(`<!doctype html><meta charset="utf-8"><title>SR</title><body>${body}</body>`))
    if (req.url === '/sr/42') return html(`<h1>SR 목록</h1><iframe src="/frame"></iframe><script>alert('e2e'); setTimeout(() => { const d = document.createElement('div'); d.id = 'detail'; d.textContent = 'SR-42 프린터 고장 상세'; document.body.appendChild(d) }, 700)</script>`)
    if (req.url === '/frame') return html('<p>iframe 안의 처리 이력</p>')
    if (req.url === '/set') return html('세션 시작', { 'set-cookie': 'e2esid=1; Path=/; HttpOnly' })
    if (req.url === '/me') return html(signed ? '로그인됨' : '로그인 안 됨')
    if (req.url === '/login') return html('<form><input name="id"><input type="password" name="pw"></form>')
    // 상세를 iframe 안에 나중에 그리는 그룹웨어(iframe 안에서 alert도 띄운다)
    if (req.url === '/sr-frame') return html('<h1>SR</h1><iframe src="/sr-inner"></iframe>')
    if (req.url === '/sr-inner') return html(`<script>alert('inner'); confirm('ok?'); setTimeout(() => { const d = document.createElement('div'); d.id = 'detail'; d.textContent = 'SR-77 iframe 상세'; document.body.appendChild(d) }, 700)</script>`)
    // AI와 플러그인이 조작할 화면: 입력, 고르기, 같은 출처 iframe, 새 창, 다른 사이트로 가는 링크
    if (req.url === '/form') return html(`<h1>e2e 접수</h1><label>제목 <input name="t"></label><label>종류 <select name="k"><option>요청</option><option>장애</option></select></label><label>암호 <input type="password"></label><button onclick="document.getElementById('o').textContent='e2e-saved '+document.querySelector('[name=t]').value+' '+document.querySelector('[name=k]').value+' '+event.isTrusted">저장</button><iframe src="/form-inner"></iframe><a href="/form-pop" target="_blank">새 창</a><a href="http://localhost:${sitePort}/me">바깥</a><p id="o">아직</p>`)
    // 페이지가 만든 고르기 칸(눌러야 목록이 생기는 것, 글을 쳐야 나오는 것)과 접힌 메뉴
    if (req.url === '/form-list')
      return html(`<h2><span style="display:block">e2e 고르기</span></h2><ul><li><span style="visibility:hidden">숨은 메뉴</span></li><li></li><li><div>보이는 메뉴</div></li></ul><div role="combobox" aria-label="지역" aria-expanded="false" tabindex="0" id="a">선택</div><form onsubmit="event.preventDefault();document.getElementById('o').textContent='e2e-submitted'"><input role="combobox" aria-label="과목" aria-autocomplete="list" aria-expanded="false" id="b"></form><div id="l"></div><p id="o">아직</p><script>
const L = document.getElementById('l'), O = document.getElementById('o'), got = {};
const show = (el, list) => { el.setAttribute('aria-expanded', 'true'); L.innerHTML = ''; for (const x of list) { const d = document.createElement('div'); d.setAttribute('role', 'option'); d.textContent = x; d.onmousedown = (e) => { e.preventDefault(); got[el.id] = x; O.textContent = 'e2e-picked ' + JSON.stringify(got); L.innerHTML = ''; el.setAttribute('aria-expanded', 'false'); if (el.id === 'a') el.textContent = x; else el.value = ''; }; L.append(d); } };
document.getElementById('a').onclick = (e) => (e.target.getAttribute('aria-expanded') === 'true' ? (L.innerHTML = '', e.target.setAttribute('aria-expanded', 'false')) : show(e.target, ['서울', '서울 외곽', '부산']));
document.getElementById('b').onkeydown = (e) => { const d = L.querySelector('[role=option]'); if (e.key === 'Enter' && d) { e.preventDefault(); d.onmousedown(e); } };
document.getElementById('b').oninput = (e) => { const v = e.target.value; setTimeout(() => show(e.target, v ? ['수학', '과학'].filter((x) => x.includes(v)) : []), 700); };
</script>`)
    if (req.url === '/form-inner') return html(`<button onclick="parent.document.getElementById('o').textContent='e2e-inner'">안쪽 단추</button>`)
    if (req.url === '/long') return html(`<style>body{margin:0}.lead{height:1500px;background:#eee}th,td{border:1px solid #888;padding:12px}.end{height:120px;background:rgb(0,160,80)}</style><div class="lead">e2e-long</div><h2>e2e 요금표</h2><p>설명</p><table id="fee"><tr><th>이름</th><th>값</th></tr><tr><td>기본</td><td>1000</td></tr></table><h2>다음</h2><div class="end"></div>`)
    if (req.url === '/inner') return html(`<style>html,body{margin:0;height:100%}.app{height:100vh;display:flex;flex-direction:column}.bar{height:50px;background:#333}.list{flex:1;overflow:auto}.row{height:100px;border-bottom:1px solid #ccc}.end{height:120px;background:rgb(0,160,80)}</style><div class="app"><div class="bar"></div><div class="list">${Array.from({ length: 25 }, (_, i) => `<div class="row">e2e-row ${i}</div>`).join('')}<div class="end"></div></div></div>`)
    if (req.url === '/form-pop') return html('<h1>e2e-popup</h1>')
    // 허락한 출처 안의 SSO 화면을 iframe으로 띄우는 그룹웨어
    if (req.url === '/framed') return html('<p>그룹웨어</p><iframe src="/login"></iframe>')
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  const sitePort = (site.address() as { port: number }).port
  const siteUrl = `http://127.0.0.1:${sitePort}`
  const webDir = mkdtempSync(join(tmpdir(), 'krillspace-e2e-webread-'))
  writeFileSync(join(webDir, 'plugin.json'), JSON.stringify({ spec: 10, id: 'webread', name: 'Web read', version: '1.0.0', permissions: [`browser:https://127.0.0.1:${sitePort}`], main: 'main.js', commands: [{ name: 'read', title: 'Read a page', readOnly: true }, { name: 'code', title: 'Read and give the error code', readOnly: true }] }))
  writeFileSync(join(webDir, 'main.js'), `krillspace.handle('read', (a) => krillspace.call('krillspace.browser.read', a))\nkrillspace.handle('code', async (a) => { try { await krillspace.call('krillspace.browser.read', a); return 'none' } catch (e) { return e.code } })\nkrillspace.ready()\n`)
  await pickFolder(webDir)
  await page.click('[data-testid=plugin-pick]')
  await page.waitForSelector('[data-testid=plugin-preview]:has-text("로그인이 유지되는 앱의 브라우저로")')
  await page.click('[data-testid=plugin-install]')
  await restoreDialog()
  await page.waitForSelector('[data-testid=plugin-item]:has-text("Web read") [data-testid=plugin-state]:has-text("실행 중")', { timeout: 20000 })
  await page.waitForSelector(`[data-testid=plugin-item]:has-text("Web read") [data-testid=plugin-web-site]:has-text("127.0.0.1:${sitePort}") [data-testid=plugin-web-signin]`)
  await page.locator('[data-testid=plugin-item]:has-text("Web read")').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '27e-plugin-web-signin.png') })
  const detail = await value<{ url: string; title: string; text: string }>(page, 'plugin.webread.read', { url: `${siteUrl}/sr/42`, selector: '#detail', timeoutMs: 15000 })
  assert.equal(detail.text, 'SR-42 프린터 고장 상세', '나중에 불러오는 글을 기다려 선택자의 글만 읽는다')
  const frameStart = Date.now()
  const framed = await value<{ text: string }>(page, 'plugin.webread.read', { url: `${siteUrl}/sr-frame`, selector: '#detail', timeoutMs: 20000 })
  assert.equal(framed.text, 'SR-77 iframe 상세', 'iframe 안에 나중에 그려지는 선택자도 기다려 읽는다')
  assert.ok(Date.now() - frameStart < 10000, `iframe 안의 선택자를 찾자마자 끝난다(alert에 막히지 않는다): ${Date.now() - frameStart}ms`)
  const whole = await value<{ text: string; links?: unknown }>(page, 'plugin.webread.read', { url: `${siteUrl}/sr/42`, timeoutMs: 15000 })
  assert.ok(whole.text.includes('SR 목록') && whole.text.includes('iframe 안의 처리 이력') && whole.text.includes('SR-42'), `iframe까지 읽는다: ${whole.text}`)
  assert.equal(whole.links, undefined)
  assert.equal((await value<{ text: string }>(page, 'plugin.webread.read', { url: `${siteUrl}/me` })).text, '로그인 안 됨')
  await value(page, 'plugin.webread.read', { url: `${siteUrl}/set` })
  assert.equal((await value<{ text: string }>(page, 'plugin.webread.read', { url: `${siteUrl}/me` })).text, '로그인됨', '세션(쿠키)이 읽기마다 이어진다')
  assert.equal(await value(page, 'plugin.webread.code', { url: `${siteUrl}/login` }), 'PLUGIN-0050', '암호 칸이 보이면 로그인이 필요하다')
  assert.equal(await value(page, 'plugin.webread.code', { url: `${siteUrl}/framed` }), 'PLUGIN-0050', 'iframe 안의 암호 칸도 로그인 화면이다')
  // 로그인이 필요하면 앱이 그 주소를 앱 브라우저로 연다(같은 출처는 한 번)
  const openedForLogin = await app.evaluate(({ BaseWindow }) => {
    const w = BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))
    return w ? (w.contentView.children[1] as unknown as { webContents: Electron.WebContents }).webContents.getURL() : null
  })
  assert.equal(openedForLogin, `${siteUrl}/login`, '로그인이 필요한 주소를 앱 브라우저로 열었다')
  await app.evaluate(({ BaseWindow }) => void setTimeout(() => BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))?.close()))
  assert.equal(await value(page, 'plugin.webread.code', { url: 'https://example.com/' }), 'PLUGIN-0016', '권한에 없는 주소는 열지 않는다')
  // 설정에서 로그아웃하면 그 사이트의 세션이 지워진다
  page.once('dialog', (d) => void d.accept())
  await page.click('[data-testid=plugin-item]:has-text("Web read") [data-testid=plugin-web-signout]')
  await until('웹 로그아웃', async () => (await value<{ text: string }>(page, 'plugin.webread.read', { url: `${siteUrl}/me` })).text === '로그인 안 됨')
  // 앱 브라우저(주소 줄이 있는 작은 창): 지구본으로 그 사이트를 열고, 주소 줄로 다른 주소에 가서 로그인하면 플러그인도 로그인된 채로 읽는다
  await page.click('[data-testid=plugin-item]:has-text("Web read") [data-testid=plugin-web-signin]')
  type Box = { title: string; url: string; bar: string }
  // 닫히는 중인 창의 화면은 답하지 않는다: 1초만 기다린다
  const appBrowser = () =>
    app.evaluate(async ({ BaseWindow }) => {
      const w = BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))
      if (!w) return null
      const [bar, pg] = w.contentView.children as unknown as { webContents: Electron.WebContents }[]
      return { title: w.getTitle(), url: pg!.webContents.getURL(), bar: String(await Promise.race([bar!.webContents.executeJavaScript('document.getElementById("url").value'), new Promise((r) => setTimeout(() => r(''), 1000))])) } as Box
    })
  await until('앱 브라우저 창', async () => (await appBrowser())?.url === `${siteUrl}/`)
  assert.match((await appBrowser())!.title, new RegExp(`^127\\.0\\.0\\.1:${sitePort} — 앱 브라우저`), '제목에 지금 주소의 호스트')
  await until('주소 줄', async () => (await appBrowser())?.bar === `${siteUrl}/`)
  await app.evaluate(async ({ BaseWindow }, to) => {
    const w = BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))!
    const bar = (w.contentView.children[0] as unknown as { webContents: Electron.WebContents }).webContents
    await bar.executeJavaScript(`document.getElementById('url').value = ${JSON.stringify(to)}; document.getElementById('f').requestSubmit()`)
  }, `${siteUrl}/set`)
  await until('주소 줄로 이동', async () => (await appBrowser())?.url === `${siteUrl}/set`)
  const shot = await app.evaluate(async ({ BaseWindow }) => {
    const w = BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))!
    const views = w.contentView.children as unknown as { webContents: Electron.WebContents }[]
    return Promise.all(views.map(async (v) => (await v.webContents.capturePage()).toPNG().toString('base64')))
  })
  writeFileSync(join(shots, '27f-app-browser-bar.png'), Buffer.from(shot[0]!, 'base64'))
  writeFileSync(join(shots, '27g-app-browser-page.png'), Buffer.from(shot[1]!, 'base64'))
  await app.evaluate(({ BaseWindow }) => void setTimeout(() => BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))?.close()))
  await until('앱 브라우저 닫힘', async () => (await appBrowser()) === null)
  assert.equal((await value<{ text: string }>(page, 'plugin.webread.read', { url: `${siteUrl}/me` })).text, '로그인됨', '앱 브라우저에서 한 로그인으로 플러그인이 읽는다')

  step('AI가 앱 브라우저를 보고 누른다(사이트마다 승인, 이 작업 동안 허용, 멈춤). 플러그인은 browser-control: 권한으로')
  {
    // AI에게는 맨글로 준다: 보기는 페이지의 글, 조작 뒤에는 바뀐 줄만(web/brief.ts)
    const said = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text
    const refOf = (text: string, name: string) => Number(new RegExp(`\\[(\\d+)\\] \\w+ "${name}"`).exec(text)?.[1] ?? 0)
    const viewing = agent.callTool({ name: 'web_view', arguments: { url: `${siteUrl}/form` } })
    await page.waitForSelector('[data-testid=approval-session]')
    assert.ok((await page.textContent('[data-testid=approval]'))!.includes(`127.0.0.1:${sitePort}`), '승인 창에 사이트가 보인다')
    assert.equal(await page.locator('[data-testid=approval-always]').count(), 0, '사이트 조작은 "항상 허용"으로 남기지 않는다')
    assert.equal(await appBrowser(), null, '허용하기 전에는 열지 않는다')
    await page.click('[data-testid=approval-allow]')
    const formPage = { text: said(await viewing) }
    assert.ok(formPage.text.includes('e2e 접수') && refOf(formPage.text, '안쪽 단추') > 0, formPage.text)
    const fill = { steps: [{ do: 'type', ref: refOf(formPage.text, '제목'), text: 'e2e 프린터' }, { do: 'choose', ref: refOf(formPage.text, '종류'), option: '장애' }, { do: 'click', ref: refOf(formPage.text, '저장') }] }
    const filling = agent.callTool({ name: 'web_act', arguments: fill })
    await page.waitForSelector('[data-testid=approval-session]')
    const fillAsk = (await page.textContent('[data-testid=approval]'))!
    for (const x of ['e2e 프린터', '장애', '저장', '1. ', '3. ']) assert.ok(fillAsk.includes(x), `승인 창에 할 일이 보여야 함: ${x}: ${fillAsk}`)
    await page.screenshot({ path: join(shots, '27h-approval-web.png') })
    await page.click('[data-testid=approval-session]')
    const filled = said(await filling)
    assert.ok(filled.startsWith('done: 3/3\n') && filled.includes('e2e-saved e2e 프린터 장애 true'), filled)
    assert.ok(filled.includes('lines and their numbers are as before') && !filled.includes('안쪽 단추'), `바뀐 줄만 준다: ${filled}`)
    // 이 작업 동안 허용했으니 묻지 않는다. 암호 칸에는 넣지 못한다
    const inner = said(await agent.callTool({ name: 'web_act', arguments: { steps: [{ do: 'click', ref: refOf(formPage.text, '안쪽 단추') }, { do: 'type', ref: refOf(formPage.text, '암호'), text: 'x' }] } }))
    assert.ok(inner.startsWith('done: 1/2\nstopped at step 2: WEB-0006') && inner.includes('e2e-inner'), inner)
    const seen = (await agent.callTool({ name: 'web_view', arguments: { image: true } })) as { content: { type: string; mimeType?: string; data?: string }[] }
    const pic = seen.content.find((x) => x.type === 'image')
    assert.equal(pic?.mimeType, 'image/jpeg', '화면 그림도 준다')
    writeFileSync(join(shots, '27i-web-cursor.jpg'), Buffer.from(pic!.data!, 'base64'))
    // 페이지가 만든 고르기 칸도 choose 한 번으로 고른다. 접힌 메뉴의 빈 항목은 글에 나오지 않는다. 막 연 주소를 바로 또 봐도 실패하지 않는다
    {
      const at = { url: `${siteUrl}/form-list` }
      const [, two] = await Promise.all([agent.callTool({ name: 'web_open', arguments: at }), agent.callTool({ name: 'web_view', arguments: at })])
      const listPage = said(two)
      assert.ok(!(two as { isError?: boolean }).isError && listPage.includes('## e2e 고르기\n- 보이는 메뉴\n'), listPage)
      const steps = [{ do: 'choose', ref: refOf(listPage, '지역'), option: '서울' }, { do: 'choose', ref: refOf(listPage, '과목'), option: '수학' }]
      const picked = said(await agent.callTool({ name: 'web_act', arguments: { steps } }))
      assert.ok(picked.startsWith('done: 2/2\n') && picked.includes('e2e-picked {"a":"서울","b":"수학"}'), picked)
      // 글을 치고 Enter: 목록이 늦게 떠도 기다렸다 누르므로 양식이 제출되지 않는다
      const typed = said(await agent.callTool({ name: 'web_act', arguments: { steps: [{ do: 'type', ref: refOf(listPage, '과목'), text: '과학', enter: true }] } }))
      assert.ok(typed.startsWith('done: 1/1\n') && typed.includes('"b":"과학"') && !typed.includes('e2e-submitted'), typed)
      const none = said(await agent.callTool({ name: 'web_act', arguments: { steps: [{ do: 'choose', ref: refOf(listPage, '지역'), option: '제주' }] } }))
      assert.ok(none.includes('WEB-0002 noOption') && none.includes('option "부산"'), `없는 항목이면 펼쳐진 목록을 보여 준다: ${none}`)
      formPage.text = said(await agent.callTool({ name: 'web_view', arguments: { url: `${siteUrl}/form` } }))
    }
    // 새 창이 뜨면 그 창을 본다
    const popped = said(await agent.callTool({ name: 'web_act', arguments: { steps: [{ do: 'click', ref: refOf(formPage.text, '새 창') }] } }))
    assert.ok(popped.includes('/form-pop\n') && popped.includes('e2e-popup'), popped)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/form-pop'))?.close())
    // 다른 사이트로 넘어가면 멈추고, 그 페이지의 글은 주지 않는다
    const moved = said(await agent.callTool({ name: 'web_act', arguments: { steps: [{ do: 'click', ref: refOf(formPage.text, '바깥') }] } }))
    assert.ok(moved.includes('WEB-0003') && !moved.includes('\n---\n'), moved)
    assert.equal(await page.locator('[data-testid=approval]').count(), 0)
    // 멈춤을 누르면 하던 것이 끊기고, 다음부터 다시 묻는다
    assert.ok(!(await agent.callTool({ name: 'web_view', arguments: { url: `${siteUrl}/form` } })).isError)
    // 찍기: 지금 화면, 페이지 전체(문서가 긴 것과 안쪽 칸이 스크롤되는 것), 한 부분. 작업 폴더에 저장되고 화면에 뜬다
    {
      const snap = async (name: string, args: Record<string, unknown>) => {
        const text = said(await agent.callTool({ name: 'web_shot', arguments: args }))
        const path = /^saved: (.+)$/m.exec(text)?.[1] ?? ''
        assert.ok(path.replace(/\\/g, '/').includes('/screenshots/127.0.0.1-') && text.includes('The user can see it now'), text)
        copyFileSync(path, join(shots, `27k-shot-${name}.png`))
        // 그림의 크기(화면 배율을 뺀 것)와 맨 아래에서 60픽셀 위의 색
        return app.evaluate(({ nativeImage, screen }, p) => {
          const img = nativeImage.createFromPath(p)
          const { width, height } = img.getSize()
          const d = screen.getPrimaryDisplay().scaleFactor
          const at = (Math.max(0, height - Math.round(60 * d)) * width + Math.floor(width / 2)) * 4
          return { w: width / d, h: height / d, end: [...img.toBitmap().subarray(at, at + 3)] }
        }, path)
      }
      // 화면의 색 보정 때문에 값은 조금 다르다: 초록이 가장 짙은지만 본다
      const isEnd = (c: number[]) => c[1]! > 120 && c[1]! > c[0]! + 40 && c[1]! > c[2]! + 40
      const full = await snap('full', { url: `${siteUrl}/long`, full: true })
      assert.ok(full.h > 1700 && isEnd(full.end), `페이지 전체: ${JSON.stringify(full)}`)
      const now = await snap('screen', {})
      assert.ok(now.h < 900 && now.w > 400, `보이는 화면: ${JSON.stringify(now)}`)
      const part = await snap('part', { text: 'e2e 요금표' })
      assert.ok(part.h > 80 && part.h < 400, `제목 아래 부분: ${JSON.stringify(part)}`)
      const table = await snap('table', { selector: '#fee' })
      assert.ok(table.h < part.h && table.w < full.w / 2, `표만: ${JSON.stringify(table)}`)
      const inner = await snap('inner', { url: `${siteUrl}/inner`, full: true })
      assert.ok(inner.h > 2500 && isEnd(inner.end), `안쪽 칸이 스크롤되는 페이지: ${JSON.stringify(inner)}`)
      assert.match(JSON.stringify(await agent.callTool({ name: 'web_shot', arguments: { text: 'no-such-text' } })), /WEB-0002/)
      // 터미널의 AI가 찍은 것은 오른쪽 미리보기 칸에 뜬다
      await page.click('[data-testid=show-close]')
      await page.waitForSelector('[data-testid=show-panel]', { state: 'detached' })
    }
    const waiting = agent.callTool({ name: 'web_act', arguments: { steps: [{ do: 'wait', ms: 9000 }] } })
    await until('멈춤 단추', async () => app.evaluate(async ({ BaseWindow }) => {
      const w = BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))!
      return (w.contentView.children[0] as unknown as { webContents: Electron.WebContents }).webContents.executeJavaScript(`(() => { const a = document.getElementById('ai'); if (a.hidden || !a.textContent.includes('AI')) return false; document.getElementById('halt').click(); return true })()`) as Promise<boolean>
    }))
    assert.match(JSON.stringify(await waiting), /WEB-0005/)
    const reask = agent.callTool({ name: 'web_view', arguments: {} })
    await page.waitForSelector('[data-testid=approval]')
    await page.click('[data-testid=approval-deny]')
    assert.ok((await reask).isError, '멈춘 뒤에는 다시 묻는다')
    await page.waitForSelector('[data-testid=approval]', { state: 'detached' })
    // 플러그인: browser-control:로 밝힌 사이트만
    const actDir = mkdtempSync(join(tmpdir(), 'krillspace-e2e-webact-'))
    writeFileSync(join(actDir, 'plugin.json'), JSON.stringify({ spec: 13, id: 'webact', name: 'Web act', version: '1.0.0', permissions: [`browser-control:https://127.0.0.1:${sitePort}`], main: 'main.js', commands: [{ name: 'file', title: 'File a request', readOnly: false }, { name: 'code', title: 'Open and give the error code', readOnly: false }, { name: 'shot', title: 'Take a picture', readOnly: false }] }))
    writeFileSync(join(actDir, 'main.js'), `krillspace.handle('file', async ({ url, title }) => { const v = await krillspace.call('krillspace.browser.view', { url }); const ref = (n) => Number(new RegExp('\\\\[(\\\\d+)\\\\] \\\\w+ "' + n + '"').exec(v.text)[1]); const r = await krillspace.call('krillspace.browser.act', { steps: [{ do: 'type', ref: ref('제목'), text: title }, { do: 'click', ref: ref('저장') }] }); return { done: r.done, text: r.page.text } })\nkrillspace.handle('code', async (a) => { try { await krillspace.call('krillspace.browser.view', a); return 'none' } catch (e) { return e.code } })\nkrillspace.handle('shot', async (a) => { try { const r = await krillspace.call('krillspace.browser.shot', a); return { w: r.width, size: r.image.data.length } } catch (e) { return e.code } })\nkrillspace.ready()\n`)
    await pickFolder(actDir)
    await page.click('[data-testid=plugin-pick]')
    await page.waitForSelector('[data-testid=plugin-preview]:has-text("화면을 찍어")')
    await page.screenshot({ path: join(shots, '27j-plugin-control.png') })
    await page.click('[data-testid=plugin-install]')
    await restoreDialog()
    await page.waitForSelector('[data-testid=plugin-item]:has-text("Web act") [data-testid=plugin-state]:has-text("실행 중")', { timeout: 20000 })
    await until('앱 브라우저를 놓음', async () => (await value<string>(page, 'plugin.webact.code', { url: `${siteUrl}/form` })) === 'none')
    const filed = await value<{ done: number; text: string }>(page, 'plugin.webact.file', { url: `${siteUrl}/form`, title: 'e2e-plugin' })
    assert.ok(filed.done === 2 && filed.text.includes('e2e-saved e2e-plugin 요청'), JSON.stringify(filed))
    const pic2 = await value<{ w: number; size: number }>(page, 'plugin.webact.shot', { text: 'e2e 접수' })
    assert.ok(pic2.w > 0 && pic2.size > 100, JSON.stringify(pic2))
    assert.equal(await value(page, 'plugin.webact.shot', { saveTo: 'default' }), 'PLUGIN-0052', '플러그인을 쓰지 않는 업무에는 저장하지 않는다')
    assert.equal(await value(page, 'plugin.webact.code', { url: 'https://example.com/' }), 'WEB-0003', '밝히지 않은 사이트는 열지 않는다')
    await value(page, 'plugin.remove', { id: 'webact' })
    await app.evaluate(({ BaseWindow }) => void setTimeout(() => BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))?.close()))
    await until('앱 브라우저 닫힘', async () => (await appBrowser()) === null)
  }
  site.close()
  // 예전 판의 화면(panel)은 설정 화면 자리로 보인다
  assert.match((await page.locator('[data-testid=plugin-item]:has-text("노트 세기 화면") [data-testid=plugin-places]').textContent())!, /설정 화면/)
  // 설명서가 틀린 폴더를 고르면 고칠 곳을 항목 이름과 함께 알려 준다
  const badPlugin = mkdtempSync(join(tmpdir(), 'krillspace-e2e-badplugin-'))
  writeFileSync(join(badPlugin, 'plugin.json'), JSON.stringify({ spec: 2, id: 'board', name: 'Board', version: '1.0.0', app: { title: 'Board', entry: 'none.html' } }))
  await pickFolder(badPlugin)
  await page.click('[data-testid=plugin-pick]')
  await page.waitForSelector('[data-testid=plugin-issues]:has-text("app.entry")')
  assert.match((await page.textContent('[data-testid=plugin-issues]'))!, /그 파일이 폴더에 없음/)
  await page.screenshot({ path: join(shots, '27b-plugin-issues.png') })
  await restoreDialog()

  // 설치만 해서는 어느 업무에도 붙지 않는다(업무의 AI에게 도구가 없다). 기본 업무에서 고르면 모든 업무에 쓰인다
  assert.ok(!(await agent.listTools()).tools.some((t) => t.name === 'plugin_counter_count'), '설치만 한 플러그인의 도구는 AI에게 없다')
  assert.equal((await value<{ projects: { id: string; plugins?: string[] }[] }>(page, 'ai.config')).projects.find((x) => x.id === 'default')!.plugins, undefined)
  await value(page, 'ai.saveProject', { id: 'default', plugins: ['counter'] })
  // 코드 플러그인의 명령은 AI 도구가 된다. 읽기 권한만 있으니 승인 없이 돈다
  await until('플러그인 도구', async () => (await agent.listTools()).tools.some((t) => t.name === 'plugin_counter_count'))
  const counted = toolText(await agent.callTool({ name: 'plugin_counter_count', arguments: {} })) as { n: number; node: string; denied: string; net: string; source: string; project?: string }
  const noteCount = (await value<unknown[]>(page, 'note.list')).length
  // 처리 함수는 둘째 인자로 부른 쪽(ai)과 그 AI의 업무를 받는다(이 터미널은 노트 폴더에서 떠 기본 업무가 아니면 지금 업무)
  assert.ok(counted.source === 'ai' && typeof counted.project === 'string' && counted.project.length > 0, `플러그인이 부른 업무를 받는다: ${JSON.stringify({ source: counted.source, project: counted.project })}`)
  assert.deepEqual({ ...counted, source: undefined, project: undefined }, { n: noteCount, node: 'undefined/undefined', denied: 'PLUGIN-0006', net: 'blocked', source: undefined, project: undefined }, '코드 플러그인: Node 없음, 쓰기와 바깥 요청은 막힘')
  assert.equal(await page.locator('[data-testid=approval]').count(), 0)
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })

  // 플러그인이 내놓은 데이터(plugin.json의 data): 통합 검색에 나오고, AI가 읽을 도구 이름을 함께 준다. 누르면 내용을 읽어 창으로 보여 준다
  const dataHits = (await value<{ provider: string; link: string; title: string; subtitle?: string; read?: { tool: string; id: string } }[]>(page, 'search.all', { query: '세기 메모', limit: 30 })).filter((h) => h.provider === 'plugin')
  assert.deepEqual(
    dataHits.map((h) => [h.link, h.title, h.subtitle, h.read?.tool, h.read?.id]),
    [
      ['krillspace://plugin/counter/memo/memo-1', '세기 메모 하나', '노트 세기 · 세기 메모', 'plugin_counter_get', 'memo-1'],
      ['krillspace://plugin/counter/memo/memo-2', '세기 메모 둘', '노트 세기 · 세기 메모', 'plugin_counter_get', 'memo-2'],
    ],
  )
  assert.equal((await value<{ id: string; data?: { name: string; app: boolean }[] }[]>(page, 'plugin.list')).find((p) => p.id === 'counter')?.data?.[0]?.name, 'memo')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'palette.open'))
  await page.waitForSelector('.palette')
  await page.keyboard.type('세기 메모 둘')
  await page.click('.palette li:has(.kind:text-is("플러그인")):has-text("세기 메모 둘")')
  await page.waitForSelector('[data-testid=plugin-data-view] [data-testid=plugin-data-text]:has-text("두 번째 세기 메모의 내용")')
  assert.equal(await page.textContent('[data-testid=plugin-data-title]'), '세기 메모 둘')
  assert.match((await page.textContent('[data-testid=plugin-data-from]'))!, /노트 세기 · 세기 메모/)
  assert.equal(await page.locator('[data-testid=plugin-data-origin]').count(), 1, '원본 주소가 있으면 여는 단추가 보인다')
  await page.screenshot({ path: join(shots, '27c-plugin-data.png') })
  await page.click('[data-testid=plugin-data-close]')
  await page.waitForSelector('[data-testid=plugin-data-view]', { state: 'detached' })

  // 화면 플러그인은 왼쪽의 "플러그인" 탭에 뜬다
  await goTab(page, 'plugins')
  const pframe = page.frameLocator('[data-testid=plugin-panel]:not([hidden]) [data-testid=plugin-frame]')
  await until('플러그인 화면', async () => (await pframe.locator('#count').textContent()) === String(noteCount))
  await until('쓰기는 막힘', async () => (await pframe.locator('#denied').textContent()) === 'PLUGIN-0006')
  await until('바깥 요청은 막힘', async () => (await pframe.locator('#net').textContent()) === 'blocked')
  assert.equal(await pframe.locator('#parent').textContent(), 'isolated', '앱 화면의 문서에 닿지 못한다')
  // 구독한 이벤트를 받는다(권한이 있는 것만)
  await value(page, 'note.create', { title: '플러그인 알림 확인' })
  await until('새 노트 알림', async () => (await pframe.locator('#count').textContent()) === String(noteCount + 1))
  assert.equal(await pframe.locator('#events').textContent(), '1', 'term.state는 권한이 없어 받지 않는다')
  await page.screenshot({ path: join(shots, '28-plugin-panel.png') })

  step('튜토리얼: 작업 탭의 💡로 열고, 단추를 하나씩 밝히며 넘기고, 이전·Esc가 된다')
  await goTab(page, 'work')
  await page.waitForSelector('[data-testid=work-view]')
  assert.equal(await page.locator('[data-testid=tour-work]').count(), 0, '시험에서는 저절로 뜨지 않는다')
  const workSeen = await walkTour(page, 'work-tour', 'tour-work', join(shots, '27t-tour-work.png'))
  assert.ok(workSeen >= 12, `작업 탭 튜토리얼이 ${workSeen}단계만 보였다`)
  assert.equal(await page.evaluate(() => localStorage.getItem('krillspace.tour.work')), 'done')

  step('작업 탭의 플러그인: 업무마다 쓸 것을 고르고, 탭·옆 칸·업무별 설정·대화 위 위젯·입력 칸 확장')
  // 예제(Hello)의 문서를 다른 ID로 설치한다: 같은 문서를 업무 탭과 옆 칸에서 쓴다
  const sideDir = mkdtempSync(join(tmpdir(), 'krillspace-e2e-sidekick-'))
  for (const f of ['index.html', 'hello.css', 'hello.js']) cpSync(join(process.cwd(), 'examples', 'plugin-hello', f), join(sideDir, f))
  // 슬래시 명령 하나(commands/ticket.md): 작업 탭 / 고르기 창에 /sidekick:ticket으로 보인다
  mkdirSync(join(sideDir, 'ai', 'commands'), { recursive: true })
  writeFileSync(join(sideDir, 'ai', 'commands', 'ticket.md'), '---\ndescription: Start a ticket\nargument-hint: <ticket number>\n---\nStart ticket $ARGUMENTS.\n')
  writeFileSync(join(sideDir, 'plugin.json'), JSON.stringify({ spec: 14, id: 'sidekick', name: 'Sidekick', version: '1.0.0', permissions: ['notes.read', 'ai.mcp', 'ai.extend'], vars: { deskUrl: { title: 'Desk address', default: 'http://localhost:8099/mcp' }, deskToken: { title: 'Desk token', secret: true, help: 'Token from the desk admin page' } }, ai: { dir: 'ai', mcp: { opsdesk: { type: 'http', url: '${var:deskUrl}', headers: { Authorization: 'Bearer ${var:deskToken}' } } } }, projectTab: { title: 'Board', entry: 'index.html' }, workPanel: { title: 'Sidekick', entry: 'index.html', icon: 'list' }, projectSettings: { title: 'Sidekick settings', entry: 'index.html' }, threadWidget: { title: 'Sidekick', entry: 'index.html', height: 100 }, composer: { title: 'Greeting', entry: 'index.html', icon: 'smile', in: ['work'] }, mobile: { title: 'Sidekick', entry: 'index.html', icon: 'list' } }))
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-plugins]')
  await pickFolder(sideDir)
  await page.click('[data-testid=plugin-pick]')
  await page.waitForSelector('[data-testid=plugin-preview]:has-text("업무 탭(작업 탭) · 옆 칸(작업 탭)")')
  await page.click('[data-testid=plugin-install]')
  await restoreDialog()
  await page.waitForSelector('[data-testid=plugin-item]:has-text("Sidekick")')
  assert.match((await page.locator('[data-testid=plugin-item]:has-text("Sidekick") [data-testid=plugin-places]').textContent())!, /업무 탭\(작업 탭\) · 옆 칸\(작업 탭\)/)
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  await goTab(page, 'work')
  await page.waitForSelector('[data-testid=work-view]')
  const todayWasOpen = (await page.locator('[data-testid=work-today]').count()) > 0
  // 설치만 해서는 업무에 붙지 않는다: 업무 탭도 왼쪽 목록에도 없다. 기본 업무에서 고르면 모든 업무에 쓰인다
  await page.waitForSelector('[data-testid=project-plugins] [data-testid=project-plugin-counter]')
  assert.equal(await page.locator('[data-testid=work-tab-plugin-sidekick], [data-testid=project-plugin-sidekick]').count(), 0, '설치만 한 플러그인은 업무에 저절로 붙지 않는다')
  await page.click('[data-testid=project-plugins-pick]')
  await page.waitForSelector('[data-testid=plugin-choose]')
  assert.equal(await page.locator('[data-testid=plugin-choose-reset]').count(), 0, '기본 업무에는 "모두 쓰기"가 없다')
  await page.click('[data-testid=plugin-choose-sidekick]')
  await page.click('[data-testid=plugin-choose-save]')
  // 업무 탭이 생긴다. 누르면 가운데를 다 쓰고, 플러그인은 어느 업무인지 받는다
  await page.click('[data-testid=work-tab-plugin-sidekick]')
  const tabFrame = page.frameLocator('[data-testid=work-plugin] [data-testid=plugin-panel]:not([hidden]) [data-testid=plugin-frame]')
  await until('업무 탭 화면', async () => (await tabFrame.locator('#where').textContent()) === 'Project tab · project default')
  assert.equal(await page.isHidden('[data-testid=work-scroll]'), true, '탭을 보는 동안 대화는 가린다')
  await page.waitForSelector('[data-testid=work-plugin] [data-testid=plugin-panel][data-state=ready]:not([hidden])')
  assert.equal(await tabFrame.locator('#count').textContent(), String(noteCount + 1), '업무 탭의 플러그인도 허락한 명령을 부른다')
  await page.screenshot({ path: join(shots, '28b-work-plugin-tab.png') })
  // 맡기는 칸 채우기: 플러그인은 글을 채우기만 한다. 대화 보기로 돌아가 사람이 보내기를 눌러야 간다
  const runsBefore = (await value<unknown[]>(page, 'agent.runs')).length
  await tabFrame.locator('#ask').click()
  await until('맡기는 칸에 채워짐', async () => (await page.inputValue('[data-testid=agent-ask-input]')).includes('Which ones should I tidy up first?'))
  assert.equal(await page.getAttribute('[data-testid=work-tab-chat]', 'aria-selected'), 'true')
  assert.equal((await value<unknown[]>(page, 'agent.runs')).length, runsBefore, '채우기만 하고 보내지 않는다')
  await page.fill('[data-testid=agent-ask-input]', '')
  // 왼쪽 목록: 지금 업무 아래에 쓰는 플러그인과 대화. 플러그인을 누르면 그 업무의 설정 창
  await page.waitForSelector('[data-testid=project-plugins] [data-testid=project-plugin-sidekick]')
  await page.waitForSelector('[data-testid=project-threads] [data-testid=thread-list]')
  // 설명서 8판: 넣을 값이 비면 업무 목록에 표시가 있고, MCP 목록에는 플러그인이 붙이는 서버가 "값 필요"로 보인다
  await page.waitForSelector('[data-testid=project-plugin-sidekick] [data-testid=project-plugin-needs]')
  await page.waitForSelector('[data-testid=work-mcp] [data-testid=work-mcp-used][data-source=plugin]:has-text("opsdesk")')
  await page.click('[data-testid=work-mcp-pick]')
  await page.waitForSelector('[data-testid=mcp-pick-plugins] [data-testid=mcp-pick-plugin-values]')
  await page.screenshot({ path: join(shots, '28d0-mcp-pick-plugin.png') })
  // 왼쪽 칸은 펼쳐서 길어져도 칸 안에서 스크롤한다(칸 밖으로 넘치지 않는다)
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid=work-side]')!).overflowY), 'auto', '작업 탭 왼쪽 칸이 스크롤된다')
  await page.click('[data-testid=mcp-pick-close]')
  await page.click('[data-testid=project-plugin-sidekick]')
  await page.waitForSelector('[data-testid=project-plugin] [data-testid=project-plugin-server][data-state=missing]')
  await page.screenshot({ path: join(shots, '28d1-project-plugin-values.png') })
  await page.fill('[data-testid=plugin-var][data-name=deskToken] [data-testid=plugin-var-input]', 'e2e-desk-token')
  await page.click('[data-testid=plugin-vars-save]')
  await page.waitForSelector('[data-testid=project-plugin] [data-testid=project-plugin-server][data-state=ok]')
  await page.waitForSelector('[data-testid=plugin-var][data-name=deskToken][data-set=yes]')
  assert.equal(await page.inputValue('[data-testid=plugin-var][data-name=deskToken] [data-testid=plugin-var-input]'), '', '비밀 값은 다시 보이지 않는다')
  const setFrame = page.frameLocator('[data-testid=project-plugin] [data-testid=plugin-frame]')
  await until('업무별 설정 화면', async () => (await setFrame.locator('#where').textContent()) === 'Settings for project default')
  await page.waitForSelector('[data-testid=project-plugin] [data-testid=plugin-panel][data-state=ready]')
  await page.screenshot({ path: join(shots, '28d-project-plugin-settings.png') })
  await page.click('[data-testid=project-plugin-close]')
  await page.waitForSelector('[data-testid=project-plugin]', { state: 'detached' })
  await page.waitForSelector('[data-testid=project-plugin-sidekick] [data-testid=project-plugin-needs]', { state: 'detached' })
  // 옆 칸: 위 줄의 아이콘으로 대화 옆에 띄운다. 업무를 바꾸면 화면을 다시 읽지 않고 새 업무를 알린다
  await page.click('[data-testid=work-side-sidekick]')
  await page.waitForSelector('[data-testid=work-today][data-shown=sidekick]')
  const sideFrame = page.frameLocator('[data-testid=work-today] [data-testid=plugin-frame]')
  await until('옆 칸 화면', async () => (await sideFrame.locator('#where').textContent()) === 'Side panel · project default')
  const tabProject = (await value<{ projects: { id: string; name: string }[] }>(page, 'ai.saveProject', { name: 'e2e 탭 업무' })).projects.find((x) => x.name === 'e2e 탭 업무')!.id
  await value(page, 'ai.setCurrent', { project: tabProject })
  await until('옆 칸이 새 업무를 안다', async () => (await sideFrame.locator('#where').textContent()) === `Side panel · project ${tabProject.slice(0, 8)}`)
  await page.click('[data-testid=work-tab-plugin-sidekick]')
  await until('다른 업무의 탭 화면', async () => (await tabFrame.locator('#where').textContent()) === `Project tab · project ${tabProject.slice(0, 8)}`)
  await page.waitForSelector('[data-testid=work-today] [data-testid=plugin-panel][data-state=ready]')
  await page.screenshot({ path: join(shots, '28c-work-side-panel.png') })
  // 그 업무가 쓸 플러그인을 고른다. 기본 업무에서 고른 것은 체크된 채 잠겨 있다
  await page.click('[data-testid=project-plugins-pick]')
  await page.waitForSelector('[data-testid=plugin-choose]')
  await page.screenshot({ path: join(shots, '28e-project-plugin-pick.png') })
  assert.ok((await page.isChecked('[data-testid=plugin-choose-sidekick]')) && (await page.isDisabled('[data-testid=plugin-choose-sidekick]')), '기본 업무에서 고른 것은 잠겨 있다')
  await page.click('[data-testid=plugin-choose-close]')
  // 기본 업무에서 빼면 이 업무에서도 탭과 옆 칸 아이콘이 없어진다
  await value(page, 'ai.saveProject', { id: 'default', plugins: ['counter'] })
  await page.waitForSelector('[data-testid=work-tab-plugin-sidekick]', { state: 'detached' })
  assert.equal(await page.locator('[data-testid=work-side-sidekick]').count(), 0)
  assert.equal(await page.getAttribute('[data-testid=work-tab-chat]', 'aria-selected'), 'true', '보던 탭이 없어지면 대화로')
  // 이 업무에서만 고르면 돌아오고, "기본 업무와 같게"면 다시 없어진다
  await page.click('[data-testid=project-plugins-pick]')
  await page.click('[data-testid=plugin-choose-sidekick]')
  await page.click('[data-testid=plugin-choose-save]')
  await page.waitForSelector('[data-testid=work-tab-plugin-sidekick]')
  assert.ok((await value<{ projects: { id: string; plugins?: string[] }[] }>(page, 'ai.config')).projects.find((x) => x.id === tabProject)!.plugins!.includes('sidekick'))
  await page.click('[data-testid=project-plugins-pick]')
  await page.click('[data-testid=plugin-choose-reset]')
  await page.waitForSelector('[data-testid=work-tab-plugin-sidekick]', { state: 'detached' })
  await value(page, 'ai.saveProject', { id: 'default', plugins: ['counter', 'sidekick'] })
  await page.waitForSelector('[data-testid=work-tab-plugin-sidekick]')
  // 옆 칸은 한 번에 하나: 오늘을 누르면 오늘로 바뀐다
  await page.click('[data-testid=work-today-toggle]')
  await page.waitForSelector('[data-testid=work-today][data-shown=today]')
  if (!todayWasOpen) await page.click('[data-testid=work-today-toggle]')
  await value(page, 'ai.setCurrent', { project: 'default' })
  await value(page, 'ai.removeProject', { id: tabProject })
  // 대화 위의 플러그인 단추: 이 대화에 위젯을 켜면 대화 위에 늘 보인다
  await page.click('[data-testid=work-tab-chat]')
  await page.click('[data-testid=thread-plugins]')
  await page.click('[data-testid=thread-plugin-widget-sidekick]')
  const widgetFrame = page.frameLocator('[data-testid=thread-widgets] [data-testid=plugin-frame]')
  await until('대화 위 위젯', async () => /^Widget · conversation /.test((await widgetFrame.locator('#where').textContent()) ?? ''))
  await page.waitForSelector('[data-testid=thread-widgets] [data-testid=plugin-panel][data-state=ready]')
  await page.screenshot({ path: join(shots, '28f-thread-widget.png') })
  // 이 대화에서 빼면 위젯도, 맡기는 칸의 플러그인 단추도 없어진다
  await page.click('[data-testid=thread-plugin-use-sidekick]')
  await page.waitForSelector('[data-testid=thread-widgets]', { state: 'detached' })
  assert.equal(await page.locator('[data-testid=agent-ask-plugins]').count(), 0)
  await page.click('[data-testid=thread-plugin-use-sidekick]')
  await page.waitForSelector('[data-testid=thread-plugin-use-sidekick]:checked')
  // 위젯 고름은 업무 단위로 기억한다: 다시 쓰면 다시 보이고, 업무 설정에 남아 있다
  await page.waitForSelector('[data-testid=thread-widgets] [data-testid=plugin-frame]')
  assert.deepEqual((await value<{ projects: { id: string; widgets?: string[] }[] }>(page, 'ai.config')).projects.find((x) => x.id === 'default')!.widgets, ['sidekick'], '위젯을 업무에 기억했다')
  // 위젯 체크를 풀면 숨는다(뒤의 단계를 위해 치운다)
  await page.click('[data-testid=thread-plugin-widget-sidekick]')
  await page.waitForSelector('[data-testid=thread-widgets]', { state: 'detached' })
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=thread-plugins-menu]', { state: 'detached' })
  // 입력 칸 확장: 첨부 옆 플러그인 단추 → 고르면 창이 뜨고, 플러그인이 채우면 창이 닫히고 글이 맡기는 칸에 들어간다(보내지 않는다)
  await page.click('[data-testid=agent-ask-plugins]')
  await page.click('[data-testid=composer-plugin-sidekick]')
  const composerFrame = page.frameLocator('[data-testid=plugin-dialog-composer] [data-testid=plugin-frame]')
  await until('입력 칸 확장 화면', async () => (await composerFrame.locator('#where').textContent()) === 'Input box · work')
  await page.waitForSelector('[data-testid=plugin-dialog-composer] [data-testid=plugin-panel][data-state=ready]')
  await page.screenshot({ path: join(shots, '28g-composer-plugin.png') })
  await composerFrame.locator('#ask').click()
  await page.waitForSelector('[data-testid=plugin-dialog-composer]', { state: 'detached' })
  assert.equal(await page.inputValue('[data-testid=agent-ask-input]'), 'Hello')
  assert.equal((await value<unknown[]>(page, 'agent.runs')).length, runsBefore, '채우기만 하고 보내지 않는다')
  await page.fill('[data-testid=agent-ask-input]', '')
  // / 고르기 창에 이 업무가 쓰는 플러그인의 명령이 플러그인 이름과 함께 보이고, 고르면 입력 칸 맨 앞에 들어간다(보내지 않는다)
  await page.click('[data-testid=agent-ask-action]')
  await page.fill('[data-testid=action-picker] input', 'tick')
  const cmdItem = page.locator('[data-testid=action-picker] [data-testid=tag-hit]:has-text("/sidekick:ticket")')
  await cmdItem.waitFor()
  assert.ok((await cmdItem.textContent())!.includes('Sidekick') && (await cmdItem.textContent())!.includes('<ticket number> · Start a ticket'), '플러그인 이름과 뒤에 쓸 것·설명이 보인다')
  await page.screenshot({ path: join(shots, '28h-slash-plugin-command.png') })
  await cmdItem.click()
  await page.waitForSelector('[data-testid=action-picker]', { state: 'detached' })
  assert.equal(await page.inputValue('[data-testid=agent-ask-input]'), '/sidekick:ticket ')
  assert.equal((await value<unknown[]>(page, 'agent.runs')).length, runsBefore, '명령을 골라도 보내지 않는다')
  await page.fill('[data-testid=agent-ask-input]', '')
  await goTab(page, 'plugins')

  // 개발자 모드를 끄면 서명 없는 플러그인은 모두 멈춘다
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-plugins]')
  await page.click('[data-testid=plugin-dev]')
  await page.waitForSelector('[data-testid=plugin-item]:has-text("노트 세기") [data-testid=plugin-state]:has-text("꺼짐")')
  await until('플러그인 도구가 빠짐', async () => !(await agent.listTools()).tools.some((t) => t.name.startsWith('plugin_')))

  // 제작자가 서명한 플러그인: 지문을 보고 제작자를 믿기로 하면 개발자 모드 없이 설치하고 돈다
  const signedDir = join(mkdtempSync(join(tmpdir(), 'krillspace-e2e-signed-')), 'hello')
  cpSync(join(fixtures, 'hello'), signedDir, { recursive: true })
  const signer = signerFromSeed(new Uint8Array(randomBytes(32)))
  {
    const m = readManifest(signedDir)
    writeFileSync(join(signedDir, SIG_FILE), JSON.stringify(makeSig(signer, m.id, m.version, hashFiles(signedDir, walk(signedDir).filter((f) => f.rel !== SIG_FILE)))))
  }
  const signedKey = keyText(signer.publicKey)
  await pickFolder(signedDir)
  await page.click('[data-testid=plugin-pick]')
  await page.waitForSelector('[data-testid=plugin-preview-sig]:has-text("아직 신뢰하지 않는 제작자")')
  assert.ok((await page.textContent('[data-testid=plugin-preview-sig]'))!.includes(fingerprint(signedKey)), '설치 창에 제작자의 지문이 보인다')
  await page.screenshot({ path: join(shots, '28b-plugin-signed.png') })
  await page.click('[data-testid=plugin-install-trust]')
  await restoreDialog()
  await page.waitForSelector('[data-testid=plugin-item]:has-text("노트 세기 화면") [data-testid=plugin-signature][data-sig=trusted]')
  await page.waitForSelector(`[data-testid=plugin-trusted-item]:has-text("${fingerprint(signedKey)}")`)
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  await goTab(page, 'plugins')
  await until('서명한 플러그인 화면', async () => (await pframe.locator('#parent').textContent()) === 'isolated')
  // 믿기를 거두면 다시 멈춘다
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-plugins]')
  await page.click('[data-testid=plugin-untrust]')
  await page.waitForSelector('[data-testid=plugin-item]:has-text("노트 세기 화면") [data-testid=plugin-signature][data-sig=signed]')
  await page.screenshot({ path: join(shots, '28c-plugin-untrusted.png') })
  // 플러그인 개발 문서: 노트 폴더에 노트로 만들어 연다(만들 사람이 읽거나 AI에게 보여 준다)
  // 개발 문서 단추는 "폴더에서 설치…" 옆에 글자로 있다
  await page.locator('[data-testid=plugin-guide]').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '27d-plugin-guide-button.png') })
  await page.click('[data-testid=plugin-guide]')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  const devGuide = await until('개발 문서 노트', async () => (await value<{ id: string; title: string }[]>(page, 'note.list')).find((n) => n.title === `Krillspace Plugin Guide (spec ${PLUGIN_SPEC})`))
  assert.match((await value<{ content: string }>(page, 'note.read', { id: devGuide.id })).content, /"channelTab": \{ "title": "Hello", "entry": "index.html" \}/)
  await value(page, 'note.delete', { id: devGuide.id })
  await page.waitForSelector('[data-testid=tab-plugins]', { state: 'detached' })
  await goTab(page, 'notes')

  step('기본 제공 일정 플러그인: 개발자 모드 없이 켜고, 연결 준비를 저장하며, AI가 상태를 읽는다')
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-plugins]')
  const builtinList = page.locator('[data-testid=plugin-builtins]')
  await builtinList.waitFor()
  for (const name of ['Google Calendar for Krillspace', 'Outlook for Krillspace']) assert.ok((await builtinList.textContent())!.includes(name), `기본 제공: ${name}`)
  assert.equal(await builtinList.locator('[data-testid=plugin-remove]').count(), 0, '기본 제공은 지우지 못한다')
  const gcalItem = builtinList.locator('[data-testid=plugin-item]:has-text("Google Calendar for Krillspace")')
  assert.equal(await gcalItem.locator('[data-testid=plugin-enable]').isChecked(), false, '처음에는 꺼져 있다')
  // 카드는 접혀 있다: 이름 줄과 설명 두 줄만. ⌄로 펼치면 권한·명령이 보이고, 다시 누르면 접힌다
  assert.equal(await builtinList.locator('[data-testid=plugin-perms]').count(), 0, '접힌 카드에는 권한 목록이 없다')
  const descBox = await gcalItem.locator('[data-testid=plugin-desc]').evaluate((el) => ({ h: el.clientHeight, line: parseFloat(getComputedStyle(el).lineHeight) || 20 }))
  assert.ok(descBox.h <= descBox.line * 2 + 2, `설명은 두 줄까지: ${JSON.stringify(descBox)}`)
  await gcalItem.locator('[data-testid=plugin-more]').click()
  await gcalItem.locator('[data-testid=plugin-perms] li').first().waitFor()
  assert.equal(await gcalItem.locator('[data-testid=plugin-more]').getAttribute('aria-expanded'), 'true')
  await gcalItem.screenshot({ path: join(shots, '29a-plugin-card-open.png') })
  await gcalItem.locator('[data-testid=plugin-more]').click()
  assert.equal(await gcalItem.locator('[data-testid=plugin-perms]').count(), 0, '다시 접힌다')
  await builtinList.screenshot({ path: join(shots, '29a-plugin-cards.png') })
  await gcalItem.locator('[data-testid=plugin-enable]').click()
  await gcalItem.locator('[data-testid=plugin-state]:has-text("실행 중")').waitFor({ timeout: 20000 })
  await page.screenshot({ path: join(shots, '29-builtin-plugins.png') })
  await useOnDefault(page, 'gcal')
  await until('일정 도구', async () => (await agent.listTools()).tools.some((t) => t.name === 'plugin_gcal_events'))
  assert.deepEqual(toolText(await agent.callTool({ name: 'plugin_gcal_status', arguments: {} })), { provider: 'Google Calendar', configured: false, signedIn: false, timeZone: toolTimeZone() })
  const notSigned = await agent.callTool({ name: 'plugin_gcal_events', arguments: {} })
  assert.equal(notSigned.isError, true, '로그인 전에는 일정을 읽지 못한다')
  assert.equal(await page.locator('[data-testid=approval]').count(), 0, '읽기 명령은 승인 없이 돈다')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  await goTab(page, 'plugins')
  await page.waitForSelector('[data-testid=plugin-tabs] li:has-text("Google Calendar")')
  const cal = page.frameLocator('[data-testid=plugin-panel]:not([hidden]) [data-testid=plugin-frame]')
  await cal.locator('[data-testid=cal-setup]').waitFor()
  // 읽는 동안 덮던 기다림 표시는 플러그인이 그린 뒤 걷힌다
  await page.waitForSelector('[data-testid=plugin-panel]:not([hidden]) [data-testid=plugin-loading]', { state: 'detached' })
  assert.ok((await cal.locator('#setup-steps').textContent())!.includes('데스크톱 앱'), '연결 준비 안내')
  assert.equal(await cal.locator('[data-testid=cal-account]').textContent(), '설정 전')
  // 클라이언트 ID가 담겨 오지 않은 플러그인: 넣는 칸은 플러그인 화면이 아니라 앱이 그 위에 그린다(값이 플러그인 화면을 거치지 않는다)
  assert.equal(await cal.locator('input#client-id, input#client-secret').count(), 0, '플러그인 화면에는 넣는 칸이 없다')
  const calClient = page.locator('[data-testid=plugin-panel]:not([hidden]) [data-testid=oauth-client]')
  assert.equal(await calClient.getAttribute('data-source'), 'none')
  assert.match((await calClient.textContent())!, /Google 연결 정보.*로그인하려면 클라이언트 ID를 넣어 주세요/s)
  await calClient.locator('[data-testid=oauth-id]').fill('e2e-client-77.apps.example')
  assert.equal(await calClient.locator('[data-testid=oauth-save]').isDisabled(), true, 'Google은 보안 비밀도 넣어야 한다')
  await calClient.locator('[data-testid=oauth-secret]').fill('e2e-cal-secret-77')
  await page.screenshot({ path: join(shots, '30-calendar-setup.png') })
  await calClient.locator('[data-testid=oauth-save]').click()
  await page.waitForSelector('[data-testid=plugin-panel]:not([hidden]) [data-testid=oauth-client][data-source=user]')
  await until('연결 정보를 넣으면 로그인 화면', async () => await cal.locator('[data-testid=cal-login]').isVisible())
  assert.equal(await cal.locator('[data-testid=cal-account]').textContent(), '로그인 전')
  assert.equal(await calClient.locator('[data-testid=oauth-id]').count(), 0, '넣은 뒤에는 칸을 접는다')
  await page.waitForSelector('[data-testid=plugin-panel]:not([hidden]) [data-testid=plugin-loading]', { state: 'detached' })
  await page.screenshot({ path: join(shots, '30b-calendar-login.png') })
  assert.deepEqual(toolText(await agent.callTool({ name: 'plugin_gcal_status', arguments: {} })).configured, true, '저장한 설정을 코드 쪽도 읽는다')
  assert.ok(existsSync(join(data, 'plugin-data', 'gcal.json')), '플러그인 저장소')
  assert.ok(!readFileSync(join(data, 'plugin-data', 'gcal.json'), 'utf8').includes('e2e-cal-secret-77'), '저장소는 잠가 둔다')
  // 일정 탭: 일정 출처가 모이고, 로그인 전인 출처는 그 까닭을 보인다
  const railTip = await page.$eval('[data-testid=tab-calendar]', (el) => getComputedStyle(el, '::after').content)
  assert.equal(railTip, '"일정"', '아이콘 줄의 이름 표시')
  await goTab(page, 'calendar')
  await page.waitForSelector('[data-testid=calendar] .cal-cell.today')
  await page.waitForSelector('[data-testid=cal-sources] >> text=Google Calendar for Krillspace')
  await until('출처 상태', async () => ((await page.locator('[data-testid=cal-source-status]').first().textContent()) ?? '').includes('PLUGIN-0021'))
  // 꺼 둔 일정 플러그인은 출처에 보이지 않는다(켠 플러그인과 내 일정만)
  const calAll = await value<{ active: boolean; local?: boolean }[]>(page, 'calendar.sources')
  assert.equal(await page.locator('[data-testid=calendar-sidebar] [data-testid=cal-sources] > li:not(.cal-hint), .cal-side [data-testid=cal-sources] > li:not(.cal-hint)').count(), calAll.filter((x) => x.active || x.local).length, '켠 출처만')
  assert.equal(await page.locator('[data-testid=calendar] .cal-cell').count(), 42, '달 보기는 6주')
  await page.click('.cal-views >> text=주')
  assert.equal(await page.locator('[data-testid=calendar] .cal-cell').count(), 7, '주 보기')
  await page.click('.cal-views >> text=월')
  await page.screenshot({ path: join(shots, '31-calendar-tab.png') })
  // 할 일 입력: 좁은 칸에서도 제목 칸이 눌리지 않는다(제목은 한 줄을 다 씀)
  const taskInput = await page.locator('[data-testid=tasks-input]').boundingBox()
  if (taskInput) assert.ok(taskInput.width > 150, `할 일 제목 칸 너비: ${taskInput.width}`)
  // 일정 추가: 만들 수 있는 출처를 고르는 폼이 열린다. 로그인 전이라 플러그인의 오류 코드가 보이고 폼은 남는다
  await page.click('[data-testid=cal-add]')
  await page.waitForSelector('[data-testid=cal-form]')
  // 연결한 캘린더가 먼저 골라지고, 앱의 "내 일정"도 고를 수 있다
  assert.deepEqual(await page.$$eval('[data-testid=cal-form-source] option', (els) => els.map((e) => (e as HTMLOptionElement).value)), ['gcal', 'local'])
  assert.equal(await page.inputValue('[data-testid=cal-form-source]'), 'gcal')
  await page.click('[data-testid=cal-form-save]')
  await page.waitForSelector('[data-testid=cal-form] [role=alert]')
  await page.fill('[data-testid=cal-form-title]', 'e2e 일정 만들기')
  await page.fill('[data-testid=cal-form-start]', '10:00')
  await page.fill('[data-testid=cal-form-end]', '09:00')
  await page.click('[data-testid=cal-form-save]')
  await page.waitForSelector('[data-testid=cal-form] [role=alert]')
  await page.fill('[data-testid=cal-form-end]', '11:00')
  await page.click('[data-testid=cal-form-save]')
  // 플러그인이 거절한 까닭(로그인 전)이 폼에 보이고, 입력한 것은 남는다
  await page.waitForSelector('[data-testid=cal-form] [role=alert]:has-text("PLUGIN-0021")')
  assert.equal(await page.inputValue('[data-testid=cal-form-title]'), 'e2e 일정 만들기')
  await page.screenshot({ path: join(shots, '31-calendar-add.png') })
  // 플러그인 없이 앱의 "내 일정"에 둔다: 만들고, 고치고, 지운다
  await page.selectOption('[data-testid=cal-form-source]', 'local')
  await page.waitForSelector('[data-testid=cal-form] .cal-form-note:has-text("이 기기의 앱에만 저장됩니다")')
  await page.fill('[data-testid=cal-form-memo]', '준비물: 노트북')
  // 내 일정은 알림을 고른다(기본 10분 전)
  assert.equal(await page.inputValue('[data-testid=cal-form-remind]'), '10')
  await page.click('[data-testid=cal-form-save]')
  await page.waitForSelector('[data-testid=cal-detail] .cal-detail-title:has-text("e2e 일정 만들기")')
  await page.waitForSelector('[data-testid=cal-memo]:has-text("준비물: 노트북")')
  await page.waitForSelector('[data-testid=calendar] .cal-chip:has-text("e2e 일정 만들기")')
  // 한 칸에 다 들어가지 않는 일정은 잘려 숨지 않고 "+N개 더"로 보인다
  const busyDay = (await page.getAttribute('[data-testid=calendar] .cal-cell:has(.cal-chip:has-text("e2e 일정 만들기"))', 'data-day'))!
  const extra: { event: { id: string } }[] = []
  for (let i = 0; i < 6; i++) extra.push(await value<{ event: { id: string } }>(page, 'calendar.createEvent', { source: 'local', title: `칸 넘침 ${i}`, start: new Date(`${busyDay}T1${i}:30:00`).toISOString(), end: new Date(`${busyDay}T1${i}:45:00`).toISOString() }))
  const busyCell = `[data-testid=calendar] .cal-cell[data-day="${busyDay}"]`
  await page.click('.cal-views >> text=주')
  await page.click('.cal-views >> text=월')
  // 기본(모두 보기): 일정이 많은 주가 길어져 칸의 일정이 다 보이고, 달력은 스크롤된다
  await until('모든 일정이 보임', async () => (await page.locator(`${busyCell} .cal-chip`).count()) === 7)
  assert.equal(await page.locator(`${busyCell} [data-testid=cal-more]`).count(), 0)
  {
    const busyH = (await page.locator(busyCell).boundingBox())!.height
    const quietH = await page.$eval('[data-testid=cal-grid]', (el, day) => {
      const cells = [...el.querySelectorAll<HTMLElement>('.cal-cell')]
      const busyRow = Math.floor(cells.findIndex((c) => c.dataset.day === day) / 7)
      const other = cells.find((c, i) => Math.floor(i / 7) !== busyRow && !c.querySelector('.cal-chip,.cal-slot'))
      return other?.getBoundingClientRect().height ?? 0
    }, busyDay)
    assert.ok(busyH > quietH, `일정이 많은 주가 더 높다: ${busyH} > ${quietH}`)
    await page.screenshot({ path: join(shots, '31a-calendar-full.png') })
  }
  // 간단히 보기: 화면에 맞추고 넘치는 것은 "+N개 더"
  await page.click('[data-testid=cal-compact]')
  await page.waitForSelector(`${busyCell} [data-testid=cal-more]`)
  const fitCheck = await page.$eval(busyCell, (cell) => {
    const box = cell.getBoundingClientRect()
    const shown = [...cell.querySelectorAll('.cal-chip')].length
    const more = cell.querySelector('[data-testid=cal-more]')!
    const clipped = [...cell.children].some((c) => c.getBoundingClientRect().bottom > box.bottom + 1)
    return { shown, more: more.textContent, clipped, fit: cell.parentElement?.getAttribute('data-fit'), first: cell.parentElement?.querySelector('.cal-cell')?.clientHeight, box: [box.top, box.bottom], kids: [...cell.children].map((c) => `${c.className}:${Math.round(c.getBoundingClientRect().top)}-${Math.round(c.getBoundingClientRect().bottom)}`) }
  })
  assert.equal(fitCheck.clipped, false, `칸 밖으로 잘린 줄: ${JSON.stringify(fitCheck)}`)
  assert.equal(fitCheck.more, `+${7 - fitCheck.shown}개 더`)
  await page.click('[data-testid=cal-compact]')
  await page.waitForSelector(`${busyCell} [data-testid=cal-more]`, { state: 'detached' })
  for (const e of extra) await value(page, 'calendar.deleteEvent', { source: 'local', id: e.event.id })
  await page.click('.cal-views >> text=주')
  await page.click('.cal-views >> text=월')
  await page.waitForSelector(`${busyCell} [data-testid=cal-more]`, { state: 'detached' })
  const localSaved = () => (JSON.parse(readFileSync(join(data, 'calendar-local.json'), 'utf8')) as { events: { title: string; allDay: boolean }[] }).events
  assert.deepEqual(localSaved().map((e) => e.title), ['e2e 일정 만들기'], '앱 데이터 폴더에 저장')
  await page.click('[data-testid=cal-edit]')
  await page.waitForSelector('[data-testid=cal-form] >> text=일정 편집')
  assert.equal(await page.inputValue('[data-testid=cal-form-title]'), 'e2e 일정 만들기')
  assert.equal(await page.inputValue('[data-testid=cal-form-start]'), '10:00')
  assert.equal(await page.locator('[data-testid=cal-form-source]').isDisabled(), true)
  await page.fill('[data-testid=cal-form-title]', 'e2e 종일 일정')
  await page.check('[data-testid=cal-form-allday]')
  await page.click('[data-testid=cal-form-save]')
  await page.waitForSelector('[data-testid=cal-detail] .cal-detail-title:has-text("e2e 종일 일정")')
  await page.waitForSelector('[data-testid=calendar] .cal-chip.all-day:has-text("e2e 종일 일정")')
  await until('고친 일정 저장', async () => localSaved()[0]?.allDay === true && localSaved()[0].title === 'e2e 종일 일정')
  await page.screenshot({ path: join(shots, '31-calendar-local.png') })
  page.once('dialog', (d) => void d.accept())
  await page.click('[data-testid=cal-delete]')
  await page.waitForSelector('[data-testid=calendar] .cal-chip:has-text("e2e 종일 일정")', { state: 'detached' })
  await until('지운 일정', async () => localSaved().length === 0)
  // 일정 알림: 곧 시작하는 내 일정은 정한 때에 화면 아래 알림 칸에 뜨고 닫을 때까지 남는다. 누르면 다른 탭에 있어도 그 일정이 열린다
  const remindMade = await invokeOn<{ event: { id: string } }>(page, 'calendar.createEvent', { source: 'local', title: 'e2e 알림 회의', start: new Date(Date.now() + 3 * 60000).toISOString(), location: '회의실 A', remind: 5 })
  assert.ok(remindMade.ok, '알림 일정 만들기')
  await goTab(page, 'notes')
  await page.waitForSelector('[data-testid=reminder]:has-text("e2e 알림 회의"):has-text("회의실 A")', { timeout: 10_000 })
  await page.waitForSelector('[data-testid=reminder]:has-text("분 뒤")')
  await page.screenshot({ path: join(shots, '31-calendar-reminder.png') })
  await page.click('[data-testid=reminder]:has-text("e2e 알림 회의") [data-testid=reminder-open]')
  await page.waitForSelector('[data-testid=cal-detail] .cal-detail-title:has-text("e2e 알림 회의")')
  await page.waitForSelector('[data-testid=cal-detail-remind]:has-text("5분 전")')
  await page.waitForSelector('[data-testid=reminder]:has-text("e2e 알림 회의")', { state: 'detached' })
  // 시험을 돌린 시각에 따라 앞에서 만든 다른 일정의 알림도 뜰 수 있다. 남은 알림은 닫는다
  for (let left = await page.locator('[data-testid=reminder-close]').count(); left > 0; left--) await page.locator('[data-testid=reminder-close]').first().click()
  await page.waitForSelector('[data-testid=reminder]', { state: 'detached' })
  const remindGone = await invokeOn(page, 'calendar.deleteEvent', { source: 'local', id: remindMade.ok ? remindMade.value.event.id : '' })
  assert.ok(remindGone.ok, `알림 일정 지우기: ${remindGone.ok ? '' : remindGone.error.code}`)
  // 회의 중: 지금 하는 일정이 있으면 왼쪽 막대 아래에 회의 중이 보이고(채팅 알림은 모아 둔다), 일정을 지우면 사라진다
  const busyMade = await invokeOn<{ event: { id: string } }>(page, 'calendar.createEvent', { source: 'local', title: 'e2e 일정 중', start: new Date(Date.now() - 5 * 60000).toISOString(), end: new Date(Date.now() + 30 * 60000).toISOString(), remind: null })
  assert.ok(busyMade.ok, '일정 만들기')
  await page.waitForSelector('[data-testid=meeting-status].on', { timeout: 10_000 })
  const meetingTip = (await page.getAttribute('[data-testid=meeting-status]', 'data-tip')) ?? ''
  assert.ok(meetingTip.includes('까지 일정 중') && meetingTip.includes('채팅 알림을 모아 두는 중'), meetingTip)
  assert.equal(await page.getAttribute('[data-testid=meeting-status]', 'data-holding'), 'on')
  assert.deepEqual(await value<{ busy: boolean; holding: boolean; held: number }>(page, 'meeting.status').then((m) => [m.busy, m.holding, m.held]), [true, true, 0])
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-meeting-hold]')
  await until('모아 두기 끔', async () => !(await value<{ holding: boolean }>(page, 'meeting.status')).holding)
  await page.click('[data-testid=settings-meeting-hold]')
  await until('모아 두기 켬', async () => (await value<{ holding: boolean }>(page, 'meeting.status')).holding)
  await page.keyboard.press('Escape')
  // 막는 중에 회의 표시를 누르면 메뉴가 뜨고, 이 회의만 막지 않게 바로 풀 수 있다
  await page.click('[data-testid=meeting-status]')
  await page.waitForSelector('[data-testid=meeting-menu] [data-testid=meeting-unhold]')
  await page.screenshot({ path: join(shots, '31b-meeting-menu.png') })
  await page.click('[data-testid=meeting-unhold]')
  await until('이 회의는 막지 않음', async () => !(await value<{ busy: boolean; holding: boolean }>(page, 'meeting.status')).holding)
  await page.waitForSelector('[data-testid=meeting-status][data-holding=off]', { timeout: 10_000 })
  // 일정 자세히 보기의 종 단추로 다시 막는다
  await goTab(page, 'calendar')
  await page.click('[data-testid=calendar] .cal-chip:has-text("e2e 일정 중")')
  await page.waitForSelector('[data-testid=cal-hold][data-hold=off]')
  await page.click('[data-testid=cal-hold]')
  await page.waitForSelector('[data-testid=cal-hold][data-hold=on]')
  await until('다시 막음', async () => (await value<{ holding: boolean }>(page, 'meeting.status')).holding)
  // 일정 만들기 폼의 칸: 시간 일정에만 있고 기본은 막음
  await page.click('[data-testid=cal-add]')
  assert.equal(await page.isChecked('[data-testid=cal-form-hold]'), true)
  await page.click('[data-testid=cal-form-allday]')
  assert.equal(await page.locator('[data-testid=cal-form-hold]').count(), 0)
  await page.click('[data-testid=cal-form] button:has-text("취소")')
  assert.ok((await invokeOn(page, 'calendar.deleteEvent', { source: 'local', id: busyMade.ok ? busyMade.value.event.id : '' })).ok)
  await page.waitForSelector('[data-testid=meeting-status]', { state: 'detached', timeout: 10_000 })
  // 연결한 캘린더는 출처마다 알림을 정한다(이 기기의 calendar.json)
  const gcalRemind = () => (JSON.parse(readFileSync(join(data, 'calendar.json'), 'utf8')) as { sources: Record<string, { remind?: number; remindAllDay?: number }> }).sources.gcal
  await page.selectOption('[data-testid=cal-sources] li:has-text("Google Calendar") [data-testid=cal-source-remind-timed]', '10')
  await page.selectOption('[data-testid=cal-sources] li:has-text("Google Calendar") [data-testid=cal-source-remind-allday]', '900')
  await until('출처 알림 저장', async () => gcalRemind()?.remind === 10 && gcalRemind()?.remindAllDay === 900)
  await page.selectOption('[data-testid=cal-sources] li:has-text("Google Calendar") [data-testid=cal-source-remind-timed]', '')
  await page.selectOption('[data-testid=cal-sources] li:has-text("Google Calendar") [data-testid=cal-source-remind-allday]', '')
  await until('출처 알림 끔', async () => gcalRemind()?.remind === undefined && gcalRemind()?.remindAllDay === undefined)
  // 끌어 놓아 잇기: 노트 링크를 달력의 날에 놓으면 그날 일정 만들기 폼이 그 이름과 링크로 열리고, 할 일 목록에 놓으면 할 일이 된다
  const notesNow = (await invokeOn<{ id: string; title: string }[]>(page, 'note.list', {})) as { ok: true; value: { id: string; title: string }[] }
  const dragNote = notesNow.value.find((n) => n.title === '주간 회의: 12/11') ?? notesNow.value[0]
  const dropLink = (selector: string, d: { link: string; title: string; path?: string }) =>
    page.evaluate(
      ([sel, data]) => {
        const el = document.querySelector(sel)!
        const dt = new DataTransfer()
        dt.setData('application/x-krillspace-link', JSON.stringify(data))
        dt.setData('text/plain', data.link)
        el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }))
        el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
      },
      [selector, d] as const,
    )
  const noteDrag = { link: `krillspace://note/${dragNote.id}`, title: dragNote.title }
  const cellDay = new Date(Date.now() + 2 * 86400000)
  const cellKey = `${cellDay.getFullYear()}-${String(cellDay.getMonth() + 1).padStart(2, '0')}-${String(cellDay.getDate()).padStart(2, '0')}`
  await page.waitForSelector(`.cal-cell[data-day="${cellKey}"]`)
  await dropLink(`.cal-cell[data-day="${cellKey}"]`, noteDrag)
  await page.waitForSelector('[data-testid=cal-form]')
  assert.equal(await page.inputValue('[data-testid=cal-form-title]'), dragNote.title)
  assert.equal(await page.inputValue('[data-testid=cal-form-date]'), cellKey)
  assert.equal(await page.inputValue('[data-testid=cal-form-memo]'), noteDrag.link)
  // 시간 일정도 끝 날짜를 골라 여러 날에 걸치게 만든다(종일이 아니어도 끝 날짜 칸이 있다)
  const nextKey = (() => {
    const d = new Date(cellDay.getTime() + 86400000)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()
  assert.equal(await page.inputValue('[data-testid=cal-form-end-date]'), cellKey)
  await page.fill('[data-testid=cal-form-title]', 'e2e 출장')
  await page.selectOption('[data-testid=cal-form-source]', 'local')
  await page.fill('[data-testid=cal-form-start]', '14:00')
  await page.fill('[data-testid=cal-form-end-date]', nextKey)
  await page.fill('[data-testid=cal-form-end]', '11:00')
  await page.screenshot({ path: join(shots, '21c-event-multi-day-form.png') })
  await page.click('[data-testid=cal-form-save]')
  await page.waitForSelector('[data-testid=cal-form]', { state: 'detached' })
  const trip = await until('여러 날 일정', async () => (await value<{ events: { source: string; id: string; title: string; start: string; end?: string; allDay: boolean }[] }>(page, 'calendar.events', { from: new Date(cellDay.getTime() - 2 * 86400000).toISOString(), to: new Date(cellDay.getTime() + 4 * 86400000).toISOString() })).events.find((e) => e.title === 'e2e 출장'))
  assert.equal(trip.allDay, false)
  assert.equal(new Date(trip.start).getTime(), new Date(`${cellKey}T14:00`).getTime())
  assert.equal(new Date(trip.end!).getTime(), new Date(`${nextKey}T11:00`).getTime())
  // 여러 날 일정은 날마다 끊긴 칸이 아니라 이어진 막대 하나로 보인다(주가 바뀌면 그 주에서 다시 이어짐)
  await page.waitForSelector('[data-testid=cal-span]:has-text("e2e 출장")')
  assert.equal(await page.locator('[data-testid=calendar] .cal-chip:not(.cal-span):has-text("e2e 출장")').count(), 0, '칸마다 끊긴 칩이 없다')
  {
    // 종일 3일 일정(같은 주 안에 들도록 그 주 월요일부터)
    const monday = new Date(cellDay.getFullYear(), cellDay.getMonth(), cellDay.getDate() - cellDay.getDay() + 1)
    const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const wbs = await value<{ event: { id: string } }>(page, 'calendar.createEvent', { source: 'local', title: 'e2e 개발 단계', allDay: true, start: key(monday), end: key(new Date(monday.getTime() + 3 * 86400000 + 3600000)) })
    await page.click('.cal-views >> text=주')
    await page.click('.cal-views >> text=월')
    await page.waitForSelector('[data-testid=cal-span]:has-text("e2e 개발 단계")')
    const bar = (await page.locator('[data-testid=cal-span]:has-text("e2e 개발 단계")').boundingBox())!
    const cell = (await page.locator(`.cal-cell[data-day="${key(monday)}"]`).boundingBox())!
    assert.equal(await page.locator('[data-testid=cal-span]:has-text("e2e 개발 단계")').count(), 1, '한 막대')
    assert.ok(bar.width > cell.width * 2.5, `세 칸을 잇는다: ${bar.width} / ${cell.width}`)
    assert.ok(bar.x >= cell.x && bar.x < cell.x + 10, '시작 칸에서 시작')
    await page.screenshot({ path: join(shots, '21d-event-multi-day.png') })
    // 막대를 누르면 그 일정이 열린다
    await page.click('[data-testid=cal-span]:has-text("e2e 개발 단계")')
    await page.waitForSelector('[data-testid=cal-detail] .cal-detail-title:has-text("e2e 개발 단계")')
    await value(page, 'calendar.deleteEvent', { source: 'local', id: wbs.event.id })
  }
  await value(page, 'calendar.deleteEvent', { source: trip.source, id: trip.id })
  await dropLink(`.cal-cell[data-day="${cellKey}"]`, noteDrag)
  await page.waitForSelector('[data-testid=cal-form]')
  await page.click('[data-testid=cal-form] button:has-text("취소")')
  await dropLink('[data-testid=tasks]', noteDrag)
  const droppedTask = await until('놓아서 만든 할 일', async () => {
    const r = await invokeOn<{ tasks: { id: string; title: string; link?: string }[] }>(page, 'tasks.list', {})
    return r.ok && r.value.tasks.find((x) => x.link === noteDrag.link)
  })
  assert.equal(droppedTask.title, dragNote.title)
  await page.waitForSelector(`[data-testid=tasks] [data-testid=task]:has-text("${dragNote.title}")`)
  assert.ok((await invokeOn(page, 'tasks.delete', { source: 'local', id: droppedTask.id })).ok)
  // 노트 목록의 노트를 실제로 끌어 터미널에 놓으면 링크가 붙여 넣어진다(에이전트가 앱의 도구로 읽는 주소)
  await goTab(page, 'notes')
  await page.locator(`[data-testid=note-tree-item]:has-text("${dragNote.title}")`).first().dragTo(page.locator('[data-testid=terminal] .term-host:visible .xterm-screen'))
  await until('터미널에 링크', async () => ((await page.textContent('[data-testid=terminal] .term-host:visible .xterm-rows')) ?? '').includes(`krillspace://note/${dragNote.id.slice(0, 8)}`))
  await page.click('[data-testid=terminal] .term-host:visible .xterm')
  await page.keyboard.press('Control+U')
  // 에이전트에게 묻기: 작업판에서 물으면 앱이 에이전트를 뒤에서 돌리고(터미널 탭 없음) 답을 작업판에 보인다.
  // 시험에서는 Claude Code 대신 같은 방식(-p, stream-json, --mcp-config)으로 답하는 sh 스크립트를 쓴다.
  // 스크립트는 받은 설정의 주소·토큰으로 앱의 도구 목록을 실제로 읽고, 맡긴 글이 표준 입력으로 그대로 왔는지 알린다
  assert.equal((await value<{ agent: { command: string } }>(page, 'settings.get')).agent.command, 'claude')
  const fakeBin = join(root, 'fake-agent')
  mkdirSync(fakeBin, { recursive: true })
  const fakeClaude = join(fakeBin, 'claude')
  writeFileSync(
    fakeClaude,
    [
      '#!/bin/sh',
      // 에이전트 점검: --version, auth status(로그인 표시 파일이 있으면 로그인됨), auth login(표시 파일을 만듦)
      'case "$1" in --version) echo "9.9.9 (Claude Code)"; exit 0;; auth) if [ "$2" = login ]; then touch "$0.in"; echo e2e-login-done; exit 0; fi; if [ -f "$0.in" ]; then echo \'{"loggedIn":true}\'; else echo \'{"loggedIn":false}\'; fi; exit 0;; esac',
      'cfg=""',
      'sysf=""; model=default; resume=none; allowed=""; strict=0; dirs=0; plug=0; ppt=none; pm=none',
      'while [ $# -gt 0 ]; do case "$1" in --permission-mode) pm="$2";; --mcp-config) cfg="$2";; --append-system-prompt-file) sysf="$2";; --model) model="$2";; --resume) resume="$2";; --allowedTools) allowed=$(printf %s "$2" | tr -d _);; --strict-mcp-config) strict=1;; --add-dir) dirs=$((dirs+1));; --plugin-dir) plug=$((plug+1));; --permission-prompt-tool) ppt="$2";; esac; shift; done',
      'sys=0; if [ -n "$sysf" ]; then sys=$(grep -c "e2e-instructions" "$sysf"); fi',
      'ownmd=0; if [ -n "$sysf" ]; then ownmd=$(grep -c "e2e-own-md" "$sysf"); fi',
      'ownmcp=$(grep -c "mcp.e2e.example" "$cfg")',
      // 입력은 stream-json(줄마다 사용자의 말): 첫 줄이 맡긴 글이다. JSON 글을 풀어 쓴다(\\n 등). 입력은 앱이 답을 받은 뒤 닫으므로 끝까지 읽지 않는다
      'IFS= read -r first',
      // 모델 목록 묻기(대화 제목 줄의 메뉴)
      String.raw`case "$first" in '{"type":"control_request"'*) printf '%s\n' '{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"default","displayName":"Default","description":"Opus 5.5 · Most capable"},{"value":"sonnet","displayName":"Sonnet","description":"Sonnet 5.5 · Everyday"},{"value":"haiku","displayName":"Haiku","description":"Haiku 5.5 · Fastest"}]}}}'; exit 0;; esac`,
      String.raw`q=$(printf '%s' "$first" | sed -e 's/^{"type":"user","message":{"role":"user","content":"//' -e 's/"}}$//')`,
      String.raw`q=$(printf '%b' "$q" | sed 's/\\"/"/g')`,
      'url=$(sed -n \'s/.*"url":"\\([^"]*\\)".*/\\1/p\' "$cfg")',
      'tok=$(sed -n \'s/.*Bearer \\([^"]*\\)".*/\\1/p\' "$cfg")',
      'n=$(curl -s -X POST "$url" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d \'{"jsonrpc":"2.0","id":1,"method":"tools/list"}\' | grep -o \'"inputSchema"\' | wc -l | tr -d \' \')',
      'home=$(printf "%s" "$q" | grep -c "it\'s \\$HOME")',
      'nid=$(printf "%s" "$q" | sed -n \'s/.*note_read(id: \\([0-9a-z]*\\)).*/\\1/p\' | head -n 1)',
      String.raw`case "$model" in sonnet) real=claude-sonnet-5-5;; haiku) real=claude-haiku-5-5;; *) real=claude-opus-5-5;; esac; printf '{"type":"system","subtype":"init","session_id":"e2e-session-1","model":"%s"}\n' "$real"`,
      // 뒤에서 도는 작업(서브에이전트)을 시킨 Claude Code: 첫 답 뒤에도 꺼지지 않고, 서브에이전트의 글과 다음 차례의 답, "답할 것 없음"이 이어 온다
      String.raw`if printf "%s" "$q" | grep -q "e2e-bgwait"; then printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"e2e-bg-start"},{"type":"tool_use","id":"tu1","name":"Agent","input":{"description":"e2e-sub-job","prompt":"x","subagent_type":"Explore","run_in_background":true}},{"type":"tool_use","id":"tu2","name":"Bash","input":{"description":"e2e-shell-job","command":"sleep 1","run_in_background":true}}]}}' '{"type":"system","subtype":"task_started","task_id":"a1","tool_use_id":"tu1","description":"e2e-sub-job","task_type":"local_agent"}' '{"type":"system","subtype":"task_started","task_id":"b1","tool_use_id":"tu2","description":"e2e-shell-job","task_type":"local_bash"}' '{"type":"system","subtype":"task_progress","task_id":"a1","tool_use_id":"tu1","usage":{"tool_uses":3,"duration_ms":2000},"last_tool_name":"Grep"}' '{"type":"result","subtype":"success","is_error":false,"result":"e2e-bg-first"}'; sleep 3; printf '%s\n' '{"type":"assistant","parent_tool_use_id":"tu1","message":{"content":[{"type":"text","text":"Now e2e-sub"}]}}' '{"type":"system","subtype":"task_notification","task_id":"b1","tool_use_id":"tu2","status":"completed","usage":{"duration_ms":2500}}'; sleep 3; printf '%s\n' '{"type":"system","subtype":"task_notification","task_id":"a1","tool_use_id":"tu1","status":"completed","usage":{"tool_uses":7,"duration_ms":65000}}' '{"type":"assistant","message":{"content":[{"type":"text","text":"e2e-bg-more"}]}}' '{"type":"result","subtype":"success","is_error":false,"result":"e2e-bg-second"}' '{"type":"result","subtype":"success","is_error":false,"result":"No response requested."}'; sleep 1; exit 0; fi`,
      // 답을 보낸 뒤 몇 초 동안 꺼지지 않는 Claude Code(MCP 서버를 닫는 등): 그 사이에도 화면은 끝남으로 보여야 한다
      // 파일을 쓰고 그 경로를 코드 글씨와 마크다운 링크로 답하는 Claude Code
      String.raw`if printf "%s" "$q" | grep -q "e2e-pathlink"; then mkdir -p e2e-docs; printf '# e2e-path-body
' > e2e-docs/spec-e2e.md; printf '%s
' '{"type":"result","subtype":"success","is_error":false,"result":"` + '`e2e-docs/spec-e2e.md`' + String.raw`(1줄)에 썼습니다. [명세](e2e-docs/spec-e2e.md) · ` + '`npm run e2e-cmd.md`' + String.raw`"}'; exit 0; fi`,
      String.raw`if printf "%s" "$q" | grep -q "e2e-slowexit"; then printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"e2e-slowexit-answer"}'; sleep 6; exit 0; fi`,
      // 일하는 도중에 끼어든 말: 도구를 쓰는 척한 뒤 입력의 다음 줄(앱이 보낸 말)을 기다렸다가 그 말을 답에 담는다
      String.raw`if printf "%s" "$q" | grep -q "e2e-steer"; then printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{}}]}}'; sleep 2; IFS= read -r more; printf '%s\n' "$more"; sleep 2; m=$(printf '%s' "$more" | grep -o 'e2e-more-[a-z]*' | head -n 1); printf '{"type":"result","subtype":"success","is_error":false,"result":"e2e-steered got=%s"}\n' "$m"; exit 0; fi`,
      // 답을 마크다운으로: 표, 할 일 목록, 코드 블록
      String.raw`if printf "%s" "$q" | grep -q "e2e-table"; then printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"## e2e-summary\n\n| item | count |\n|---|---:|\n| alpha | 1 |\n| beta | 22 |\n\n- [x] done thing\n- [ ] open thing\n\n` + '```' + String.raw`js\nconst a = 1\n` + '```' + String.raw`\n\n<b>not html</b>"}'; exit 0; fi`,
      // 붙인 파일: 맡긴 글 끝에 적힌 경로의 파일을 실제로 읽고, 폴더를 받았는지(--add-dir) 알린다
      String.raw`if printf "%s" "$q" | grep -q "e2e-attach"; then f=$(printf "%s" "$q" | sed -n 's/^- \(.*agent-attach.*\)$/\1/p' | head -n 1); body=$(cat "$f"); refs=$(printf "%s" "$q" | grep -c "krillspace://note/"); printf '{"type":"result","subtype":"success","is_error":false,"result":"e2e-attach dirs=%s body=%s refs=%s"}\n' "$dirs" "$body" "$refs"; exit 0; fi`,
      // 바꾸고 되돌리기: 앱의 도구로 노트를 읽어 해시를 얻고, 고친다(앱이 사용자에게 승인을 묻는 동안 기다린다)
      String.raw`if printf "%s" "$q" | grep -q "e2e-change"; then cid=$(printf "%s" "$q" | sed -n 's/.*e2e-change \([0-9a-z]*\).*/\1/p' | head -n 1)`,
      String.raw`  call() { curl -s -X POST "$url" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d "$1"; }`,
      String.raw`  hash=$(call "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"note_read\",\"arguments\":{\"id\":\"$cid\"}}}" | sed -n 's/.*\\"hash\\":\\"\([0-9a-f]*\)\\".*/\1/p' | head -n 1)`,
      String.raw`  call "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"note_update\",\"arguments\":{\"id\":\"$cid\",\"content\":\"AI-CHANGED line\\nsecond line\\n\",\"baseHash\":\"$hash\"}}}" > /dev/null`,
      String.raw`  printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"e2e-changed"}'; exit 0; fi`,
      // 작업 탭 대화에서 보여 주기(ui_show): 노트 링크와 마크다운 글. 한글은 \u로 적는다(윈도우 Git Bash의 curl이 인자의 한글을 깨뜨린다)
      String.raw`if printf "%s" "$q" | grep -q "e2e-uishow"; then sid=$(printf "%s" "$q" | sed -n 's/.*e2e-uishow \([0-9a-z]*\).*/\1/p' | head -n 1)`,
      String.raw`  curl -s -X POST "$url" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d "{\"jsonrpc\":\"2.0\",\"id\":6,\"method\":\"tools/call\",\"params\":{\"name\":\"ui_show\",\"arguments\":{\"link\":\"krillspace://note/$sid\"}}}" > /dev/null`,
      String.raw`  curl -s -X POST "$url" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"ui_show","arguments":{"markdown":"# e2e \uc815\ub9ac\n\n| \ud56d\ubaa9 | \uac12 |\n|---|---|\n| uishow | 7 |\n","title":"e2e \uc815\ub9ac"}}}' > /dev/null`,
      String.raw`  printf '{"type":"result","subtype":"success","is_error":false,"result":"e2e-uishown [e2e-link](krillspace://note/%s)"}\n' "$sid"; exit 0; fi`,
      // 그림 여러 장과 문서, 글을 보여 준다(답 아래에 그림은 펼쳐지고 나머지는 카드)
      String.raw`if printf "%s" "$q" | grep -q "e2e-shots"; then`,
      String.raw`  curl -s -X POST "$url" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"ui_show","arguments":{"files":["e2e-shots/icon-a.png","e2e-shots/icon-b.png","e2e-shots/wide.png","e2e-shots/memo.txt"]}}}' > /dev/null`,
      String.raw`  curl -s -X POST "$url" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"ui_show","arguments":{"markdown":"# e2e-shots-table\n\n| a | b |\n|---|---|\n| shots | 9 |\n","title":"e2e-shots-text"}}}' > /dev/null`,
      String.raw`  printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"e2e-shots-done"}'; exit 0; fi`,
      // 아티팩트: 만들고(e2e-artifact), 고친다(e2e-artupdate <ID>). 돌려받은 링크를 답에 적는다
      String.raw`if printf "%s" "$q" | grep -q "e2e-artifact"; then r=$(curl -s -X POST "$url" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"artifact_create","arguments":{"title":"e2e page","kind":"html","content":"<!doctype html><html><head><meta charset=utf-8><style>body{font:16px system-ui;margin:24px}button{padding:8px 16px}</style></head><body><h1>e2e-page-one</h1><button id=b>count 0</button> <a href=\"https://example.com/e2e\">site</a><script>let n=0;b.onclick=()=>{b.textContent=\"count \"+(++n);localStorage.setItem(\"n\",n);document.body.dataset.kept=localStorage.getItem(\"n\")};document.addEventListener(\"securitypolicyviolation\",(e)=>{document.body.dataset.blocked=e.effectiveDirective});document.body.dataset.rtc=typeof RTCPeerConnection;fetch(\"https://e2e.invalid/leak\").catch(()=>{})</script></body></html>"}}}')`,
      String.raw`  aid=$(printf "%s" "$r" | sed -n 's/.*krillspace:\/\/artifact\/\([0-9a-f]*\).*/\1/p' | head -n 1); printf '{"type":"result","subtype":"success","is_error":false,"result":"e2e-made [e2e page](krillspace://artifact/%s)"}\n' "$aid"; exit 0; fi`,
      String.raw`if printf "%s" "$q" | grep -q "e2e-artupdate"; then aid=$(printf "%s" "$q" | sed -n 's/.*e2e-artupdate \([0-9a-f]*\).*/\1/p' | head -n 1)`,
      String.raw`  curl -s -X POST "$url" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d "{\"jsonrpc\":\"2.0\",\"id\":10,\"method\":\"tools/call\",\"params\":{\"name\":\"artifact_update\",\"arguments\":{\"id\":\"$aid\",\"edits\":[{\"find\":\"e2e-page-one\",\"replace\":\"e2e-page-two\"}]}}}" > /dev/null`,
      String.raw`  printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"e2e-updated"}'; exit 0; fi`,
      // 허락 범위 밖의 파일 쓰기: Claude Code처럼 권한 묻기 도구를 부르고(앱이 승인 창으로 묻는다) 답을 알린다
      // 사용 한도: 처음에는 한도 글로 끝나고, 다시 보내면 답한다
      String.raw`if printf "%s" "$q" | grep -q "e2e-limit"; then if [ -f .e2e-limit ]; then printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"e2e-limit-ok"}'; exit 0; fi; : > .e2e-limit`,
      String.raw`  printf '%s\n' '{"type":"system","session_id":"e2e-limit-sess"}' '{"type":"result","subtype":"success","is_error":true,"result":"You'"'"'ve hit your 5-hour limit · resets 11:59pm (Asia/Seoul)"}'; exit 1; fi`,
      // 폰 시험용(PC 시험이 남긴 표시와 따로)
      String.raw`if printf "%s" "$q" | grep -q "e2e-plimit"; then if [ -f .e2e-plimit ]; then printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"e2e-plimit-ok"}'; exit 0; fi; : > .e2e-plimit`,
      String.raw`  printf '%s\n' '{"type":"system","session_id":"e2e-plimit-sess"}' '{"type":"result","subtype":"success","is_error":true,"result":"You'"'"'ve hit your 5-hour limit · resets 11:59pm (Asia/Seoul)"}'; exit 1; fi`,
      // 대화의 모드: 받은 --permission-mode, 맡긴 글 끝의 계획 지시, 모드가 있으면 앱의 쓰기 도구(노트 만들기)를 불러 본다(계획만이면 막힌다)
      String.raw`if printf "%s" "$q" | grep -q "e2e-mode"; then pn=$(printf "%s" "$q" | grep -c "Plan mode:"); w=skip`,
      String.raw`  if [ "$pm" != none ]; then r=$(curl -s -X POST "$url" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"note_create","arguments":{"title":"e2e-mode note","content":"x"}}}'); w=ok; if printf "%s" "$r" | grep -q AGENT-0035; then w=blocked; fi; fi`,
      String.raw`  printf '{"type":"result","subtype":"success","is_error":false,"result":"e2e-mode pm=%s write=%s plannote=%s"}
' "$pm" "$w" "$pn"; exit 0; fi`,
      // 단계 목록: 할 일 도구(TodoWrite)로 세 단계를 알리고, 둘째를 하는 중에 기다렸다가 모두 끝낸다
      String.raw`if printf "%s" "$q" | grep -q "e2e-todos"; then td() { printf '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"td","name":"TodoWrite","input":{"todos":[{"content":"회의록 찾기","status":"%s"},{"content":"정한 것 표로 만들기","status":"%s"},{"content":"채널에 올릴 글 쓰기","status":"%s"}]}}]}}\n' "$1" "$2" "$3"; }`,
      String.raw`  td completed in_progress pending; sleep 4; td completed completed completed; printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"e2e-todos-done"}'; exit 0; fi`,
      String.raw`if printf "%s" "$q" | grep -q "e2e-filewrite"; then`,
      String.raw`  r=$(curl -s -X POST "$url" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"agent_permission","arguments":{"tool_name":"Write","input":{"file_path":"plan.md","content":"# e2e plan"},"tool_use_id":"tu1"}}}')`,
      String.raw`  w=deny; if printf "%s" "$r" | grep -q updatedInput; then w=allow; fi`,
      String.raw`  printf '{"type":"result","subtype":"success","is_error":false,"result":"e2e-filewrite ppt=%s write=%s"}
' "$ppt" "$w"; exit 0; fi`,
      'printf \'%s\\n\' \'{"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__krillspace__search_all","input":{}}]}}\'',
      // 함께 도는지 보는 대화는 더 오래 답하게 한다(1초면 컴퓨터가 바쁠 때 다른 대화를 시작하기 전에 끝나 버린다)
      String.raw`if printf "%s" "$q" | grep -q "e2e-second-request"; then sleep 4; else sleep 1; fi`,
      'printf \'{"type":"result","subtype":"success","is_error":false,"result":"e2e-answer tools=%s home=%s note=%s sys=%s model=%s resume=%s allowed=%s strict=%s plug=%s ownmcp=%s ownmd=%s krillspace://note/%s에 있음"}\\n\' "$n" "$home" "$nid" "$sys" "$model" "$resume" "$allowed" "$strict" "$plug" "$ownmcp" "$ownmd" "$nid"',
      '',
    ].join('\n'),
  )
  chmodSync(fakeClaude, 0o755)
  // 가짜 Codex: app-server를 모르는 옛 판처럼 굴어 앱이 exec --json으로 다시 띄우게 한다
  const fakeCodex = join(fakeBin, 'codex')
  writeFileSync(
    fakeCodex,
    [
      '#!/bin/sh',
      'if [ "$1" = "--version" ]; then echo "codex-cli 8.8.8"; exit 0; fi',
      'if [ "$1" = "login" ]; then exit 0; fi',
      'resume=none; mode=none; prev=',
      'for a in "$@"; do if [ "$a" = "app-server" ]; then exit 2; fi; if [ "$a" = "exec" ]; then mode=exec; fi; if [ "$prev" = "resume" ]; then resume=$a; fi; prev=$a; done',
      'cat > /dev/null',
      String.raw`printf '%s\n' '{"type":"thread.started","thread_id":"e2e-codex-sess"}'`,
      String.raw`printf '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"e2e-codex-answer mode=%s resume=%s"}}\n' "$mode" "$resume"`,
      String.raw`printf '%s\n' '{"type":"turn.completed"}'`,
      '',
    ].join('\n'),
  )
  chmodSync(fakeCodex, 0o755)
  if (process.platform === 'win32') writeFileSync(`${fakeCodex}.cmd`, `@"${E2E_SHELL}" "%~dp0codex" %*\r\n`)
  // 윈도우는 확장자로 실행 파일을 고르므로 같은 스크립트를 bash로 띄우는 claude.cmd를 둔다(Claude Code도 npm으로 깔면 claude.cmd)
  // 터미널(bash)에도 그대로 치므로 슬래시로 적는다
  const agentCmd = process.platform === 'win32' ? `${fakeClaude}.cmd`.replace(/\\/g, '/') : fakeClaude
  if (process.platform === 'win32') writeFileSync(`${fakeClaude}.cmd`, `@"${E2E_SHELL}" "%~dp0claude" %*\r\n`)
  // 에이전트 점검: 없는 명령이면 설치 명령을 터미널 새 탭에 넣고(실행은 사용자가), 로그인 전이면 로그인을 터미널에서 돌린다
  await value(page, 'settings.set', { agentCommand: join(root, 'nowhere', 'claude') })
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-ai]')
  await page.waitForSelector('[data-testid=agent-setup][data-state=install]')
  // 앱은 Claude Code와 연계한다: 명령을 바꾸는 칸은 없고, 설치 여부를 Claude Code라는 이름으로 알린다
  assert.equal(await page.locator('[data-testid=settings-agent-command]').count(), 0, '에이전트 명령을 바꾸는 칸은 없다')
  assert.match((await page.textContent('[data-testid=agent-setup]'))!, /Claude Code가 설치되어 있지 않거나 PATH에 없습니다/)
  // 이 컴퓨터(OS)에 맞는 공식 설치 명령을 보이고, 설치 안내는 브라우저로 넘긴다
  assert.match((await page.textContent('[data-testid=agent-install-command]'))!, process.platform === 'win32' ? /claude\.ai\/install\.(ps1|cmd)/ : /^curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash$/)
  await page.evaluate(() => {
    const w = window as unknown as { guideOpened?: string; open: (url?: string) => null }
    w.open = (url) => ((w.guideOpened = url), null)
  })
  await page.click('[data-testid=agent-install-guide]')
  assert.equal(await page.evaluate(() => (window as unknown as { guideOpened?: string }).guideOpened), 'https://code.claude.com/docs/en/setup')
  await page.screenshot({ path: join(shots, '41a-agent-install.png') })
  await page.click('[data-testid=agent-install]')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  await until('설치 탭', async () => (await value<{ title: string }[]>(page, 'term.list')).some((x) => x.title === 'Claude Code 설치'))
  await value(page, 'settings.set', { agentCommand: agentCmd })
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-ai]')
  await page.waitForSelector('[data-testid=agent-setup][data-state=login]:has-text("9.9.9")')
  await page.click('[data-testid=agent-login]')
  await until('로그인 탭에서 로그인', () => existsSync(`${fakeClaude}.in`), 20_000)
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-ai]')
  await page.waitForSelector('[data-testid=agent-setup][data-state=none]:has-text("로그인되어 있습니다")')
  await page.screenshot({ path: join(shots, '41-agent-setup.png') })
  // 다른 명령으로 바뀌어 있는 기기(예전 판에서 바꿈)에는 되돌리는 단추만 보인다. 누르면 Claude Code로 돌아가고 줄이 사라진다
  assert.ok((await page.textContent('[data-testid=agent-custom]'))!.includes(agentCmd))
  await page.click('[data-testid=agent-custom-reset]')
  await page.waitForSelector('[data-testid=agent-custom]', { state: 'detached' })
  assert.equal((await value<{ agent: { command: string } }>(page, 'settings.get')).agent.command, 'claude')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  await value(page, 'settings.set', { agentCommand: agentCmd }) // 뒤 단계는 시험용 에이전트를 쓴다
  // 점검이 연 탭은 화면에서 닫는다(뒤 단계가 탭 수를 센다)
  for (const name of ['Claude Code 설치', 'Claude Code 로그인']) await page.click(`[data-testid=terminal] .term-tab button.term-x[aria-label="${name} 닫기"]`)
  await until('점검 탭 닫힘', async () => !(await value<{ title: string }[]>(page, 'term.list')).some((x) => x.title.startsWith('Claude Code')))
  // AI 탭 업무 칸의 ⚙️ → 업무 설정 창: 기본 업무(내 지침·프롬프트)와 새 업무(모델)를 화면에서 정한다. 작업 탭 실행은 지침을 파일로, 모델을 인자로 받는다
  await goTab(page, 'work')
  await page.waitForSelector('[data-testid=project-current]:has-text("기본 업무")')
  // 지침은 ✏️ "지침과 AI 설정" 칸에서만 고친다. ⚙️ 업무 설정 창에는 지침 칸이 없다
  await page.click('[data-testid=project-open]')
  await page.fill('[data-testid=project-guidelines]', 'e2e-instructions: 결론 먼저')
  await page.click('[data-testid=project-guidelines-save]')
  await until('내 지침 저장', async () => (await value<{ projects: { instructions: string }[] }>(page, 'ai.config')).projects[0].instructions.startsWith('e2e-instructions'))
  await page.click('[data-testid=project-open]')
  await page.click('[data-testid=project-settings]')
  await page.waitForSelector('[data-testid=project-dialog] [data-testid=ai-project-editor]')
  assert.equal(await page.locator('[data-testid=project-dialog] [data-testid=project-remove]').count(), 0, '기본 업무는 지우지 못한다')
  assert.equal(await page.locator('[data-testid=ai-project-instructions]').count(), 0, '지침 칸은 ✏️ 칸에만 있다')
  assert.ok(!readFileSync(join(data, 'ai.json'), 'utf8').includes('e2e-instructions'), 'AI 설정은 잠가 둔다')
  await page.click('[data-testid=ai-prompts-add]')
  await page.fill('[data-testid=ai-prompts-name]', 'e2e 프롬프트')
  await page.fill('[data-testid=ai-prompts-text]', 'e2e-prompt {today}')
  await page.click('[data-testid=ai-prompts-save]')
  await page.waitForSelector('[data-testid=ai-prompts-item]:has-text("e2e 프롬프트")')
  // 기본 업무의 쓸 기능은 앱 설정(aiTools)에 저장된다
  await page.selectOption('[data-testid=ai-project-tool-calendar]', 'read')
  await page.click('[data-testid=ai-project-save]')
  await until('기본 업무의 쓸 기능', async () => (await value<{ aiTools: Record<string, string> }>(page, 'settings.get')).aiTools['calendar'] === 'read')
  await value(page, 'settings.setAiTool', { group: 'calendar', policy: 'ask' })
  await page.waitForSelector('[data-testid=project-dialog]', { state: 'detached' })
  // 노트 폴더의 에이전트 설정(읽기만)
  await page.click('[data-testid=project-settings]')
  await page.click('[data-testid=project-dialog] [data-testid=ai-project-inspect]')
  await page.waitForSelector('[data-testid=ai-inspect]')
  await page.screenshot({ path: join(shots, '41-ai-settings.png') })
  await page.click('[data-testid=project-dialog-close]')
  await page.waitForSelector('[data-testid=project-dialog]', { state: 'detached' })
  // 설정 > AI에는 업무가 없다(기본 요청만)
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-ai]')
  await page.waitForSelector('[data-testid=ai-builtins]')
  assert.equal(await page.locator('[data-testid=ai-project-editor], [data-testid=ai-projects]').count(), 0, '설정 창에 업무 칸이 없다')
  await page.keyboard.press('Escape')
  // 노트 폴더에서 일하는 업무(모델은 뒤에서 업무 설정 창으로 정한다)
  await value(page, 'ai.saveProject', { name: 'e2e 업무', access: 'app' })
  await page.waitForSelector('[data-testid=project-item]:has-text("e2e 업무")')
  const termsBefore = (await value<unknown[]>(page, 'term.list')).length
  // 작업 탭(첫 화면): 맡기는 칸, AI 제안, 오늘 브리핑(나를 기다리는 것·오늘 일정·할 일·읽지 않은 대화)이 한 화면에
  await goTab(page, 'work')
  // 오늘(일정·할 일·읽지 않은 대화)은 오른쪽 칸에 따로 선다. 닫아도 단추로 다시 열고, 닫아 둔 것을 기억한다
  // 처음에는 창이 넓을 때(1100px 이상)만 열려 있다. 좁은 화면(윈도우 시험 기계)에서는 단추로 연다
  if (!(await page.locator('[data-testid=work-today]').count())) {
    assert.ok(await page.evaluate(() => window.innerWidth < 1100), '넓은 창에서는 오늘 칸이 처음부터 열려 있다')
    await page.click('[data-testid=work-today-toggle]')
  }
  for (const id of ['brief-events', 'brief-tasks', 'brief-chat']) await page.waitForSelector(`[data-testid=work-today] [data-testid=briefing] [data-testid=${id}]`)
  await page.click('[data-testid=work-today-close]')
  await page.waitForSelector('[data-testid=work-today]', { state: 'detached' })
  assert.equal(await page.evaluate(() => localStorage.getItem('krillspace.work.today')), 'closed')
  await page.click('[data-testid=work-today-toggle]')
  await page.waitForSelector('[data-testid=work-today] [data-testid=brief-events]')
  // 오늘 칸은 상하좌우로 옮길 수 있고 고른 자리를 기억한다. 위·아래에서는 카드가 옆으로 나란한 낮은 띠가 된다
  for (const side of ['left', 'top', 'bottom', 'right'] as const) {
    await page.click(`[data-testid=work-today-${side}]`)
    await page.waitForSelector(`[data-testid=work-today][data-side=${side}]`)
    const todayBox = (await page.locator('[data-testid=work-today]').boundingBox())!
    const besideBox = (await page.locator('.work-main').boundingBox())!
    const placed = side === 'left' ? todayBox.x + todayBox.width <= besideBox.x + 1 : side === 'right' ? todayBox.x >= besideBox.x + besideBox.width - 1 : side === 'top' ? todayBox.y + todayBox.height <= besideBox.y + 1 : todayBox.y >= besideBox.y + besideBox.height - 1
    assert.ok(placed, `오늘 칸이 ${side}에 선다`)
    assert.equal(await page.evaluate(() => localStorage.getItem('krillspace.work.todayAt')), side)
    if (side === 'top') await page.screenshot({ path: join(shots, '40c2-today-top.png') })
    if (side === 'left') await page.screenshot({ path: join(shots, '40c3-today-left.png') })
  }
  // 오늘 칸과 대화 사이의 경계를 끌면 크기가 바뀌고(기억함), 두 번 누르면 기본 크기로 돌아간다
  const gripBox = (await page.locator('[data-testid=work-today-grip]').boundingBox())!
  const widthOf = async () => Math.round((await page.locator('[data-testid=work-today]').boundingBox())!.width)
  const wide = await widthOf()
  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + 80)
  await page.mouse.down()
  await page.mouse.move(gripBox.x + gripBox.width / 2 + 60, gripBox.y + 80, { steps: 4 })
  await page.mouse.up()
  await until('오늘 칸이 좁아짐', async () => Math.abs((await widthOf()) - (wide - 60)) <= 4)
  assert.equal(await page.evaluate(() => localStorage.getItem('krillspace.work.todayW')), String(await widthOf()))
  await page.dblclick('[data-testid=work-today-grip]')
  await until('오늘 칸이 기본 크기로', async () => (await widthOf()) === wide)
  assert.equal(await page.evaluate(() => localStorage.getItem('krillspace.work.todayW')), null)
  // 업무 줄은 위의 보기 고르기 줄과 같은 줄에 선다(왼쪽으로 치우치지 않는다)
  const pageBox = (await page.locator('.work-top [data-testid=project-page]').boundingBox())!
  const barBox = (await page.locator('.work-bar').boundingBox())!
  assert.ok(Math.abs(pageBox.x - barBox.x) < 2 && Math.abs(pageBox.width - barBox.width) < 2, '업무 줄이 가운데 줄에 맞는다')
  await page.waitForSelector('[data-testid=work-hero]')
  await page.waitForSelector('[data-testid=work-suggest] [data-testid=suggest-brief]')
  // 왼쪽 칸: AI가 보는 자료(노트·일정·할 일·파일)
  await page.waitForSelector('[data-testid=work-reach] li:has-text("노트")')
  await page.fill('[data-testid=agent-ask-input]', "e2e-agent-question it's $HOME")
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-run][data-state=running]:has-text("e2e-agent-question")')
  await page.waitForSelector('[data-testid=agent-run] [data-testid=agent-steps]:has-text("search_all")')
  const answer = await until('작업 탭에 답', async () => {
    const x = await page.textContent('[data-testid=agent-run][data-state=done] [data-testid=agent-answer]').catch(() => null)
    return x && x.includes('e2e-answer') ? x : undefined
  }, 20_000)
  assert.match(answer, /tools=[1-9]\d* /, `에이전트가 이 실행의 토큰으로 앱 도구를 읽었다: ${answer}`)
  assert.ok(answer.includes('resume=none'), '업무의 첫 말은 새 대화로 시작한다')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-turn-ask]:has-text("e2e-agent-question")')
  assert.ok(answer.includes('home=1'), '맡긴 글이 셸 해석 없이 그대로 갔다')
  assert.equal((await value<unknown[]>(page, 'term.list')).length, termsBefore, '터미널 탭을 열지 않았다')
  assert.ok(!readdirSync(join(data, 'agent-runs')).length, '실행이 끝나면 연결 설정 파일을 지운다')
  // 단추는 하나: 기본 단축키(⌘/Ctrl+Enter)로도 보내고, 예전 맡기기 키(⌘/Ctrl+Shift+Enter)도 보낸다
  await page.fill('[data-testid=agent-ask-input]', 'e2e-agent-task')
  await page.press('[data-testid=agent-ask-input]', 'ControlOrMeta+Shift+Enter')
  await page.waitForSelector('[data-testid=agent-run][data-state=done]:has-text("e2e-agent-task")', { timeout: 20_000 })
  // 같은 업무에서 이어 쓴 말은 앞 차례의 대화 ID로 이어 받는다(업무 대화)
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-run]:has-text("e2e-agent-task") [data-testid=agent-answer]:has-text("resume=e2e-session-1")')
  assert.equal(await page.locator('[data-testid=agent-conv] [data-testid=agent-run]').count(), 2, '두 말이 한 대화에 쌓인다')
  // 스크롤은 본문 하나뿐이다: 대화와 답에는 따로 스크롤이 없고, 맡기는 칸은 그 아래에 고정되어 있다
  // (page.evaluate 안에서는 이름 붙은 함수를 만들지 않는다: 옮겨 갈 때 도우미가 따라가지 않는다)
  const overflowOf = (sel: string) => page.$$eval(sel, (els) => els.map((el) => getComputedStyle(el).overflowY))
  const boxes = await page.evaluate(() => {
    const dock = document.querySelector('.work-dock')!.getBoundingClientRect()
    const pane = document.querySelector('[data-testid=work-scroll]')!.getBoundingClientRect()
    return { below: dock.top >= pane.bottom - 1, inView: dock.bottom <= window.innerHeight }
  })
  const scrolls = { pane: await overflowOf('[data-testid=work-scroll]'), turns: await overflowOf('.work-view .agent-turns'), answers: await overflowOf('.work-view .agent-answer'), ...boxes }
  assert.deepEqual(scrolls.pane, ['auto'])
  assert.ok([...scrolls.turns, ...scrolls.answers].every((x) => x === 'visible'), `대화·답에 스크롤이 없다: ${JSON.stringify(scrolls)}`)
  assert.ok(scrolls.below && scrolls.inView, '맡기는 칸은 본문 아래에 늘 보인다')
  assert.ok(!readFileSync(join(data, 'agent-threads.json'), 'utf8').includes('e2e-agent'), '대화는 잠가 둔다')
  // 일하는 도중에 끼어들기: 답하는 중에도 보내기가 켜져 있고, 보낸 말은 그 차례에 들어가 에이전트가 다음 단계에서 읽는다
  await page.fill('[data-testid=agent-ask-input]', 'e2e-steer')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-run][data-state=running]:has-text("e2e-steer") [data-testid=agent-steps]:has-text("Bash")')
  await page.fill('[data-testid=agent-ask-input]', 'e2e-more-banana 남은 단계는 건너뛰어')
  assert.equal(await page.isEnabled('[data-testid=agent-ask-send]'), true, '답하는 중에도 보낼 수 있다')
  await page.click('[data-testid=agent-ask-send]')
  assert.equal(await page.inputValue('[data-testid=agent-ask-input]'), '', '보낸 말은 칸에서 비운다')
  // 보낸 말은 먼저 대기 중, 에이전트가 받으면(받은 말을 되돌려 보냄) 전달됨
  await page.waitForSelector('[data-testid=agent-run]:has-text("e2e-steer") [data-testid=agent-turn-steer][data-failed=no][data-ack=waiting]:has-text("e2e-more-banana") [data-testid=agent-steer-ack]:has-text("대기 중")')
  await page.screenshot({ path: join(shots, '40d-agent-steer-waiting.png') })
  await page.waitForSelector('[data-testid=agent-run][data-state=running]:has-text("e2e-steer") [data-testid=agent-turn-steer][data-ack=read] [data-testid=agent-steer-ack]:has-text("전달됨")', { timeout: 10_000 })
  await page.waitForSelector('[data-testid=agent-run][data-state=done]:has-text("e2e-steer") [data-testid=agent-answer]:has-text("e2e-steered got=e2e-more-banana")', { timeout: 20_000 })
  assert.equal(await page.locator('[data-testid=agent-conv] [data-testid=agent-run]').count(), 3, '끼어든 말은 새 차례를 만들지 않는다')
  await page.locator('[data-testid=agent-run]:has-text("e2e-steer")').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '40e-agent-steer.png') })
  assert.ok(!readFileSync(join(data, 'agent-threads.json'), 'utf8').includes('e2e-more'), '끼어든 말도 잠가 둔다')
  // 답 속의 경로: AI가 코드 글씨(`경로`)나 [이름](경로)로 쓴 것도 누르면 옆 칸에 미리 보기로 열린다. 경로가 아닌 코드 글씨는 그대로
  await page.fill('[data-testid=agent-ask-input]', 'e2e-pathlink')
  await page.click('[data-testid=agent-ask-send]')
  const pathAns = '[data-testid=agent-run][data-state=done]:has-text("e2e-pathlink") [data-testid=agent-answer]'
  await page.waitForSelector(`${pathAns} [data-testid=agent-path] code:has-text("e2e-docs/spec-e2e.md")`, { timeout: 10_000 })
  assert.equal(await page.locator(`${pathAns} [data-testid=agent-path]`).count(), 2, '코드 글씨와 마크다운 링크 둘')
  assert.equal(await page.locator(`${pathAns} code:has-text("npm run")`).count(), 1, '명령은 코드 글씨로 남는다')
  assert.equal(await page.locator(`${pathAns} [data-testid=agent-path]:has-text("npm run")`).count(), 0, '명령은 링크가 아니다')
  assert.notEqual(await page.$eval(`${pathAns} [data-testid=agent-path] code`, (el) => getComputedStyle(el).color), await page.$eval(`${pathAns} code:has-text("npm run")`, (el) => getComputedStyle(el).color), '경로 코드 글씨는 링크 색')
  await page.locator(`${pathAns}`).scrollIntoViewIfNeeded()
  await page.locator(`${pathAns}`).screenshot({ path: join(shots, '40j-agent-path-code.png') })
  await page.click(`${pathAns} [data-testid=agent-path] code`)
  await page.waitForSelector('[data-testid=work-show-tab]:has-text("spec-e2e.md")')
  await page.waitForSelector('[data-testid=file-preview]:has-text("e2e-path-body")')
  await page.click(`${pathAns} [data-testid=agent-path]:has-text("명세")`)
  await page.waitForSelector('[data-testid=file-preview]:has-text("e2e-path-body")')
  // 답을 보내고도 프로그램이 몇 초 늦게 꺼질 때: 답이 오면 바로 끝남으로 보이고, 그 사이 보낸 말은 이어 말하기가 아니라 새 말로 간다(AGENT-0036이 뜨지 않는다)
  // 작업 탭에 둔 채 창을 보지 않는 사이(최소화·다른 앱)에 답이 오면 종에도 남는다
  await page.evaluate(() => (document.hasFocus = () => false))
  await page.fill('[data-testid=agent-ask-input]', 'e2e-slowexit')
  await page.click('[data-testid=agent-ask-send]')
  const slowAt = Date.now()
  await page.waitForSelector('[data-testid=agent-run][data-state=done]:has-text("e2e-slowexit") [data-testid=agent-answer]:has-text("e2e-slowexit-answer")', { timeout: 5_000 })
  assert.ok(Date.now() - slowAt < 5_000, '프로그램이 꺼지기 전에 답이 보인다')
  await page.evaluate(() => delete (document as { hasFocus?: unknown }).hasFocus)
  await page.waitForSelector('[data-testid=alerts-badge]')
  await page.click('[data-testid=alerts]')
  await page.waitForSelector('[data-testid=alerts-pop] [data-testid=alert-item]:has-text("e2e-slowexit")')
  await page.click('[data-testid=alerts-clear]')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=alerts-pop]', { state: 'detached' })
  await page.fill('[data-testid=agent-ask-input]', 'e2e-afterdone 이어서')
  await page.click('[data-testid=agent-ask-send]')
  await until('끝난 뒤 보낸 말은 새 차례', async () => (await page.locator('[data-testid=agent-conv] [data-testid=agent-run]').count()) === 6)
  await page.waitForSelector('[data-testid=agent-run]:has-text("e2e-afterdone")')
  assert.equal(await page.locator('[data-testid=agent-run]:has-text("e2e-slowexit") [data-testid=agent-turn-steer]').count(), 0, '앞 차례에 끼어든 말로 붙지 않는다')
  assert.equal(await page.locator('.toast.error:has-text("AGENT-0036")').count(), 0, '전하지 못했다는 오류가 뜨지 않는다')
  await page.waitForSelector('[data-testid=agent-run][data-state=done]:has-text("e2e-afterdone")', { timeout: 20_000 })
  // 뒤에서 도는 작업을 시킨 차례: 첫 답이 와도 도는 중(기다리는 중)으로 두고, 차례마다 온 답을 이어 붙이며, 진행 글은 답과 따로 보인다.
  // 기다리는 동안 보낸 말은 에이전트에 끼울 수 없으니 끝난 뒤 새 차례로 간다
  await page.fill('[data-testid=agent-ask-input]', 'e2e-bgwait')
  await page.click('[data-testid=agent-ask-send]')
  const bg = '[data-testid=agent-run]:has-text("e2e-bgwait")'
  await page.waitForSelector(`${bg}[data-state=running] [data-testid=agent-answer]:has-text("e2e-bg-first")`, { timeout: 10_000 })
  await page.waitForSelector(`${bg}[data-state=running] [data-testid=agent-progress][data-waiting=yes]`)
  await page.fill('[data-testid=agent-ask-input]', 'e2e-afterbg 이어서')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-queued]:has-text("e2e-afterbg")')
  assert.ok(((await page.locator('[data-testid=agent-queued]').boundingBox())?.height ?? 999) < 60, '끝나면 보낼 말은 입력 칸 위의 한 줄')
  assert.ok(((await page.locator(`${bg} [data-testid=agent-progress]`).boundingBox())?.height ?? 999) < 70, '진행 줄은 작게')
  // 서브에이전트의 글은 진행 줄이 아니라 그 서브에이전트 줄 아래 흐린 한 줄로
  await page.waitForSelector(`${bg} [data-testid=agent-task][data-kind=agent] [data-testid=agent-task-note]:has-text("Now e2e-sub")`, { timeout: 10_000 })
  assert.ok(!(await page.locator(`${bg} [data-testid=agent-answer]`).innerText()).includes('e2e-sub'), '서브에이전트의 글은 답에 들어가지 않는다')
  assert.ok(!(await page.locator(`${bg} [data-testid=agent-progress]`).innerText()).includes('e2e-sub'), '서브에이전트의 글은 진행 줄에 겹쳐 나오지 않는다')
  await page.waitForSelector(`${bg} [data-testid=agent-task][data-kind=agent] [data-testid=agent-task-type]:text-is("Explore")`)
  {
    const sub = page.locator(`${bg} [data-testid=agent-task][data-kind=agent]`)
    const name = await sub.locator('.agent-task-text').boundingBox()
    const note = await sub.locator('[data-testid=agent-task-note]').boundingBox()
    const meta = await sub.locator('.agent-task-meta').boundingBox()
    const box = await sub.boundingBox()
    assert.ok(name && note && meta && box && note.y >= name.y + name.height - 1 && Math.abs(note.x - name.x) < 4, '흐린 줄은 이름 아래, 이름과 같은 자리에서 시작')
    assert.ok(meta.x + meta.width > box.x + box.width - 4, '도구 수는 오른쪽 끝에')
  }
  // 맡긴 일: 단계 상자 안에 AI의 하위로(서브에이전트와 뒤의 셸). 셸은 먼저 끝났고 서브에이전트는 하는 중
  await page.waitForSelector(`${bg} [data-testid=agent-tasks] [data-testid=agent-task][data-kind=shell][data-state=done]:has-text("e2e-shell-job")`, { timeout: 10_000 })
  await page.waitForSelector(`${bg} [data-testid=agent-task][data-kind=agent][data-state=doing]:has-text("e2e-sub-job"):has-text("Grep")`)
  assert.equal(await page.locator(`${bg} [data-testid=agent-task]`).count(), 2, '맡긴 일 둘')
  await page.waitForSelector(`${bg} [data-testid=agent-todos] summary:has-text("맡긴 일 1/2")`)
  assert.ok(((await page.locator(`${bg} [data-testid=agent-task]`).first().boundingBox())?.height ?? 99) < 48, '하는 중인 서브에이전트는 이름 줄과 흐린 한 줄')
  assert.ok(((await page.locator(`${bg} [data-testid=agent-task]`).nth(1).boundingBox())?.height ?? 99) < 30, '끝난 일은 한 줄')
  await page.locator(`${bg} [data-testid=agent-todos]`).screenshot({ path: join(shots, '40h-agent-tasks.png') })
  await page.locator(bg).scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '40f-agent-bg-waiting.png') })
  await page.waitForSelector(`${bg}[data-state=done] [data-testid=agent-answer]:has-text("e2e-bg-second")`, { timeout: 20_000 })
  const bgAnswer = await page.locator(`${bg} [data-testid=agent-answer]`).innerText()
  assert.ok(bgAnswer.includes('e2e-bg-first') && bgAnswer.includes('e2e-bg-second'), '차례마다 온 답이 모두 남는다')
  assert.ok(!bgAnswer.includes('No response requested') && !bgAnswer.includes('e2e-bg-more'), '답할 것 없다는 말과 진행 글은 답에 붙지 않는다')
  assert.equal(await page.locator(`${bg} [data-testid=agent-progress]`).count(), 0, '끝나면 진행 줄이 사라진다')
  // 마지막 차례가 아니게 되면 상자는 접힌다(줄은 그대로 있다)
  await page.waitForSelector(`${bg} [data-testid=agent-task][data-kind=agent][data-state=done]:has-text("도구 7번 · 1분 5초")`, { state: 'attached' })
  await page.waitForSelector(`${bg} [data-testid=agent-todos] summary:has-text("맡긴 일 2/2")`)
  await page.waitForSelector('[data-testid=agent-run]:has-text("e2e-afterbg")', { timeout: 10_000 })
  await page.waitForSelector('[data-testid=agent-queued]', { state: 'detached' })
  assert.equal(await page.locator(`${bg} [data-testid=agent-turn-steer]`).count(), 0, '기다리는 동안 보낸 말은 앞 차례에 붙지 않는다')
  await page.waitForSelector('[data-testid=agent-run][data-state=done]:has-text("e2e-afterbg")', { timeout: 20_000 })
  await page.locator(bg).scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '40g-agent-bg-done.png') })
  // 왼쪽 칸의 업무 아래에 그 업무의 대화가 보인다. 대화 머리에서 이름을 바꾼다
  await page.waitForSelector('[data-testid=thread-list] [data-testid=thread-item][aria-current=true]:has-text("e2e-agent-question")')
  await page.click('[data-testid=agent-conv-rename]')
  await page.fill('[data-testid=agent-conv-name]', 'e2e 요청 A')
  await page.press('[data-testid=agent-conv-name]', 'Enter')
  await page.waitForSelector('[data-testid=thread-item][aria-current=true]:has-text("e2e 요청 A")')
  await page.waitForSelector('[data-testid=agent-conv-title]:has-text("e2e 요청 A")')
  // 새 대화(왼쪽 목록의 맨 위): 앞 대화는 목록에 남고, 새 대화는 새로 시작한다. 답하는 동안 다른 대화로 가서 함께 돌린다
  await page.click('[data-testid=thread-new]')
  await page.waitForSelector('[data-testid=agent-conv]', { state: 'detached' })
  await page.fill('[data-testid=agent-ask-input]', 'e2e-second-request')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=thread-item][data-state=running]:has-text("e2e-second-request")')
  await page.click('[data-testid=thread-item]:has-text("e2e 요청 A")')
  await page.waitForSelector('[data-testid=agent-conv-title]:has-text("e2e 요청 A")')
  await page.fill('[data-testid=agent-ask-input]', 'e2e-concurrent')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-run]:has-text("e2e-concurrent") [data-testid=agent-answer]:has-text("resume=e2e-session-1")', { timeout: 20_000 })
  // 보지 않은 사이에 끝난 대화는 점으로 알린다
  await page.waitForSelector('[data-testid=thread-item][data-state=unread]:has-text("e2e-second-request")', { timeout: 20_000 })
  const both = await value<{ ask?: string; startedAt: number; endedAt?: number }[]>(page, 'agent.runs')
  const second = both.find((r) => r.ask === 'e2e-second-request')!
  const concurrent = both.find((r) => r.ask === 'e2e-concurrent')!
  assert.ok(concurrent.startedAt < second.endedAt!, '두 대화가 함께 돌았다')
  await page.screenshot({ path: join(shots, '40d-conversation.png') })
  await page.click('[data-testid=thread-item]:has-text("e2e-second-request")')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("resume=none")')
  await page.waitForSelector('[data-testid=thread-item][data-state=idle]:has-text("e2e-second-request")')
  // 완료로 접으면 목록의 "완료"로 내려가고(지우지 않음), 다시 꺼낼 수 있다
  await page.click('[data-testid=agent-conv-done]')
  await page.waitForSelector('[data-testid=agent-conv]', { state: 'detached' })
  await page.waitForSelector('[data-testid=thread-done-toggle]:has-text("완료 1개")')
  assert.equal(await page.locator('[data-testid=thread-item]').count(), 1, '접은 대화는 목록에서 내려간다')
  await page.click('[data-testid=thread-done-toggle]')
  await page.click('[data-testid=thread-item]:has-text("e2e-second-request")')
  await page.waitForSelector('[data-testid=agent-conv-head]:has-text("완료")')
  await page.click('[data-testid=agent-conv-reopen]')
  await page.waitForSelector('[data-testid=thread-done-toggle]', { state: 'detached' })
  await page.click('[data-testid=thread-item]:has-text("e2e 요청 A")')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-turn-ask]:has-text("e2e-agent-task")')
  // 대화 고정: 머리의 핀 단추로 고정하면 목록 맨 위로 오고 핀이 보인다. 목록의 핀 단추로 푼다
  const threadTitles = () => page.locator('[data-testid=thread-item] .thread-title').allInnerTexts()
  const orderBefore = await threadTitles()
  assert.ok(orderBefore.length >= 2 && orderBefore.includes('e2e 요청 A'), `대화 목록: ${orderBefore.join(', ')}`)
  await page.click('[data-testid=agent-conv-pin]')
  await page.waitForSelector('[data-testid=agent-conv-pin][aria-pressed=true]')
  const orderPinned = ['e2e 요청 A', ...orderBefore.filter((x) => x !== 'e2e 요청 A')]
  await until('고정한 대화가 맨 위로', async () => (await threadTitles()).join('|') === orderPinned.join('|'))
  assert.equal(await page.locator('[data-testid=thread-item]:has-text("e2e 요청 A") [data-testid=thread-pinned]').count(), 1)
  await page.screenshot({ path: join(shots, '41c-thread-pinned.png') })
  await page.hover('[data-testid=thread-item]:has-text("e2e 요청 A")')
  await page.locator('[data-testid=thread-list] > li:has(> [data-testid=thread-item]:has-text("e2e 요청 A")) > [data-testid=thread-pin]').click()
  await until('고정을 풀면 제자리로', async () => (await threadTitles()).join('|') === orderBefore.join('|'))
  await page.waitForSelector('[data-testid=agent-conv-pin][aria-pressed=false]')
  // 빠른 AI 질의 창(전역 단축키로 뜨는 작은 창): 업무를 골라 바로 묻는다. 답은 그 업무의 새 대화로 남고, 앱 창이 보던 대화는 그대로다
  await page.evaluate(() => window.krillspace.invoke('ask.show', {}, 'e2e-ask'))
  const ap = await smallWindowOf(app, 'ask')
  await ap.waitForSelector('[data-testid=asker-project]:has-text("기본 업무")')
  await ap.waitForSelector('[data-testid=asker-row]:has-text("e2e 요청 A")')
  // Tab으로 업무를 이름으로 걸러 고른다(지금 업무는 바뀌지 않는다). 다시 기본 업무로
  await ap.press('[data-testid=asker-input]', 'Tab')
  await ap.fill('[data-testid=asker-filter]', 'e2e 업')
  await until('업무가 하나로 걸러짐', async () => (await ap.locator('[data-testid=asker-project-row]').count()) === 1)
  await ap.press('[data-testid=asker-filter]', 'Enter')
  await ap.waitForSelector('[data-testid=asker-project]:has-text("e2e 업무")')
  await until('다른 업무의 대화 목록으로 바뀜', async () => (await ap.locator('[data-testid=asker-row]').count()) === 0)
  await ap.click('[data-testid=asker-project]')
  await ap.click('[data-testid=asker-project-row]:has-text("기본 업무")')
  await ap.waitForSelector('[data-testid=asker-row]:has-text("e2e 요청 A")')
  assert.equal((await value<{ current: string }>(page, 'ai.config')).current, 'default', '빠른 창에서 업무를 골라도 지금 업무는 그대로다')
  await ap.fill('[data-testid=asker-input]', 'e2e-quick-ask')
  await ap.press('[data-testid=asker-input]', 'Enter')
  await ap.waitForSelector('[data-testid=asker-turn] [data-testid=asker-answer]:has-text("resume=none")', { timeout: 20_000 })
  // 앱 창이 보던 대화는 그대로이고 왼쪽 목록에 새 대화가 생긴다. 빠른 창에서 이미 읽었으므로 새 답 표시는 없다
  await page.waitForSelector('[data-testid=agent-conv-title]:has-text("e2e 요청 A")')
  await page.waitForSelector('[data-testid=thread-item][data-state=idle]:has-text("e2e-quick-ask")')
  // 이어서 적으면 그 대화에 이어진다
  await ap.fill('[data-testid=asker-input]', 'e2e-quick-follow')
  await ap.press('[data-testid=asker-input]', 'Enter')
  await ap.waitForSelector('[data-testid=asker-turn]:has-text("e2e-quick-follow") [data-testid=asker-answer]:has-text("resume=e2e-session-1")', { timeout: 20_000 })
  // 작은 창이 뒤에 있으면 캡처가 가끔 멈춘다(글꼴 다음 단계). 캡처는 참고용이라 실패해도 넘어간다
  await ap.screenshot({ path: join(shots, '40e-quick-ask.png'), timeout: 8000 }).catch(() => console.log('  (참고) 빠른 질문 창 캡처 건너뜀'))
  // 빠른 창에도 파일을 붙여 넣고 놓는다. 붙인 파일은 에이전트가 읽고 그 차례에 이름이 남는다
  await ap.locator('[data-testid=asker-input]').evaluate((el) => {
    const dt = new DataTransfer()
    dt.items.add(new File(['quick-attach-77'], 'quick.txt', { type: 'text/plain' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await ap.waitForSelector('[data-testid=ask-file]:has-text("quick.txt")')
  await ap.locator('[data-testid=asker-turns]').evaluate((el) => {
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'shot.png', { type: 'image/png' }))
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  })
  await ap.waitForSelector('[data-testid=ask-file]:has-text("shot.png")')
  await ap.screenshot({ path: join(shots, '40f-quick-attach.png'), timeout: 8000 }).catch(() => console.log('  (참고) 빠른 질문 창 캡처 건너뜀'))
  await ap.fill('[data-testid=asker-input]', 'e2e-attach quick')
  await ap.press('[data-testid=asker-input]', 'Enter')
  await ap.waitForSelector('[data-testid=asker-answer]:has-text("e2e-attach dirs=2 body=quick-attach-77")', { timeout: 20_000 })
  assert.match((await ap.textContent('[data-testid=asker-turn-attach]'))!, /quick\.txt[\s\S]*shot\.png/)
  assert.equal(await ap.locator('[data-testid=ask-file]').count(), 0, '보내면 붙인 것이 비워진다')
  // 핀: 켜면 다른 곳을 눌러도(창이 초점을 잃어도) 떠 있고, 끄면 예전처럼 숨는다
  const askBlur = () =>
    app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('#ask'))!
      w.showInactive()
      w.emit('blur')
      return w.isVisible()
    })
  await ap.click('[data-testid=asker-pin]')
  await ap.waitForSelector('[data-testid=asker-pin][aria-pressed=true]')
  assert.equal(await askBlur(), true, '핀을 켜면 숨지 않는다')
  await ap.click('[data-testid=asker-pin]')
  await ap.waitForSelector('[data-testid=asker-pin][aria-pressed=false]')
  assert.equal(await askBlur(), false, '핀을 끄면 숨는다')
  await page.evaluate(() => window.krillspace.invoke('ask.show', {}, 'e2e-ask'))
  await ap.waitForSelector('[data-testid=asker-turn-attach]')
  // 앱에서 열기: 앱 창이 그 대화를 열고 빠른 창은 숨는다
  await ap.click('[data-testid=asker-open]')
  await page.waitForSelector('[data-testid=agent-conv-title]:has-text("e2e-quick-ask")')
  assert.equal(await page.locator('[data-testid=agent-conv] [data-testid=agent-run]').count(), 3, '빠른 창에서 주고받은 세 차례가 보인다')
  assert.ok(!(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#ask'))!.isVisible())), '열면 빠른 질의 창은 숨는다')
  // 대화는 왼쪽 목록에서 바로 지울 수 있다
  page.once('dialog', (d) => void d.accept())
  await page.hover('[data-testid=thread-item]:has-text("e2e-quick-ask")')
  await page.click('[data-testid=thread-list] li:has-text("e2e-quick-ask") [data-testid=thread-remove]')
  await page.waitForSelector('[data-testid=thread-item]:has-text("e2e-quick-ask")', { state: 'detached' })
  await page.click('[data-testid=thread-item]:has-text("e2e 요청 A")')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-turn-ask]:has-text("e2e-agent-task")')
  // 설정 > AI: 업무마다 둘 대화 수와 오래된 대화를 스스로 지울지
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-ai]')
  await page.click('[data-testid=settings-thread-prune]')
  await until('오래된 대화를 지우지 않음', async () => (await value<{ threads: { prune: boolean } }>(page, 'settings.get')).threads.prune === false)
  await page.waitForSelector('[data-testid=settings-thread-keep][disabled]')
  await page.click('[data-testid=settings-thread-prune]')
  await until('다시 자동으로 지움', async () => (await value<{ threads: { prune: boolean } }>(page, 'settings.get')).threads.prune === true)
  await page.waitForSelector('[data-testid=settings-thread-keep]:not([disabled])')
  await page.fill('[data-testid=settings-thread-keep]', '50')
  await page.press('[data-testid=settings-thread-keep]', 'Enter')
  await until('대화 수 저장', async () => {
    const th = (await value<{ threads: { keep: number; prune: boolean } }>(page, 'settings.get')).threads
    return th.keep === 50 && th.prune
  })
  await page.screenshot({ path: join(shots, '40f-thread-settings.png') })
  // 긴 작업 제한: 기본은 진행이 없을 때만 20분. 정한 시간으로 바꾸고 분을 넣고, 끊지 않기에서는 분 칸이 없다. 기본으로 돌린다
  assert.equal(await page.isChecked('[data-testid=settings-agent-limit-idle]'), true)
  await page.click('[data-testid=settings-agent-limit-total]')
  await page.fill('[data-testid=settings-agent-limit-min]', '90')
  await page.press('[data-testid=settings-agent-limit-min]', 'Enter')
  await until('긴 작업 제한 저장', async () => {
    const l = (await value<{ agent: { limit: { mode: string; min: number } } }>(page, 'settings.get')).agent.limit
    return l.mode === 'total' && l.min === 90
  })
  await page.click('[data-testid=settings-agent-limit-off]')
  await page.waitForSelector('[data-testid=settings-agent-limit-min]', { state: 'detached' })
  await page.click('[data-testid=settings-agent-limit-idle]')
  await page.fill('[data-testid=settings-agent-limit-min]', '20')
  await page.press('[data-testid=settings-agent-limit-min]', 'Enter')
  await until('기본으로', async () => {
    const l = (await value<{ agent: { limit: { mode: string; min: number } } }>(page, 'settings.get')).agent.limit
    return l.mode === 'idle' && l.min === 20
  })
  await page.locator('[data-testid=settings-agent-limit-note]').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '40g-agent-limit.png') })
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings-body]', { state: 'detached' })
  assert.ok(answer.includes('sys=1') && answer.includes('model=default'), `내 지시문이 지침 파일로 갔다: ${answer}`)
  // 왼쪽 칸에서 업무 이름을 누르면 펴기만 하고, 그 아래 묶음(플러그인·MCP 서버·항상 허용한 동작)을 눌러도 업무가 바뀌지 않는다.
  // 대화를 고르거나 새 대화를 열면 그 업무가 지금 업무가 되고(앱이 기억), 프롬프트 단추로 돌리면 그 업무의 모델로 돌고 결과 카드에 업무 이름이 보인다
  const row = '[data-testid=project-list] > li:has([data-testid=project-item]:has-text("e2e 업무"))'
  const curBefore = (await value<{ current: string }>(page, 'ai.config')).current
  await page.click('[data-testid=project-item]:has-text("e2e 업무")')
  await page.waitForSelector(`${row}[data-open=yes] [data-testid=project-threads]`)
  for (const g of ['project-plugins', 'work-mcp', 'project-allowed']) await page.click(`${row} [data-testid=${g}-fold]`)
  await page.waitForTimeout(300)
  assert.equal((await value<{ current: string }>(page, 'ai.config')).current, curBefore, '업무 이름·묶음을 눌러도 지금 업무는 그대로다')
  assert.equal(await page.locator('[data-testid=project-current]:has-text("e2e 업무")').count(), 0)
  await page.click(`${row} [data-testid=project-threads-new]`)
  await page.waitForSelector('[data-testid=project-current]:has-text("e2e 업무")')
  // 업무 목록 접기: 업무 이름이나 오른쪽 꺾쇠로 접고 편다. 묶음(대화 등)도 접는다. 모두 펼치기·모두 접기
  await page.click('[data-testid=project-item]:has-text("e2e 업무")')
  await page.waitForSelector(`${row} [data-testid=project-threads]`, { state: 'detached' })
  await page.click(`${row} [data-testid=project-fold]`)
  await page.click(`${row} [data-testid=project-threads-fold]`)
  await page.waitForSelector(`${row} [data-testid=project-threads] [data-testid=thread-list]`, { state: 'detached' })
  await page.click('[data-testid=project-expand-all]')
  await until('모든 업무를 폈다', async () => (await page.locator('[data-testid=project-list] > li[data-open=no]').count()) === 0)
  await page.waitForSelector(`${row} [data-testid=project-threads] [data-testid=thread-list]`)
  await page.screenshot({ path: join(shots, '40e2-project-fold.png') })
  await page.click('[data-testid=project-collapse-all]')
  await until('모든 업무를 접었다', async () => (await page.locator('[data-testid=project-list] > li[data-open=yes]').count()) === 0)
  // 모두 접은 뒤 업무를 펴면 묶음은 접힌 채다. 다시 모두 펼친다(뒤의 단계는 펴 둔 채로 본다)
  await page.click(`${row} [data-testid=project-fold]`)
  await page.waitForSelector(`${row} [data-testid=project-threads-fold][aria-expanded=false]`)
  await expandGroups(page)
  await page.waitForSelector(`${row} [data-testid=project-threads] [data-testid=thread-list]`)
  await until('지금 업무 저장', async () => {
    const c = await value<{ current: string; projects: { id: string; name: string }[] }>(page, 'ai.config')
    return c.projects.find((x) => x.id === c.current)?.name === 'e2e 업무'
  })
  await page.click('[data-testid=project-settings]')
  await page.waitForSelector('[data-testid=project-dialog] h2:has-text("e2e 업무")')
  await page.fill('[data-testid=ai-project-model]', 'e2e-model')
  await page.click('[data-testid=ai-project-save]')
  await until('업무 설정 창에서 모델 저장', async () => (await value<{ projects: { name: string; model?: string }[] }>(page, 'ai.config')).projects.find((x) => x.name === 'e2e 업무')?.model === 'e2e-model')
  await page.click('[data-testid=agent-prompt]:has-text("e2e 프롬프트")')
  await page.waitForSelector('[data-testid=agent-run][data-state=done]:has-text("e2e 프롬프트") [data-testid=agent-answer]:has-text("model=e2e-model")', { timeout: 20_000 })
  // 업무마다 대화가 따로다: 다른 업무의 첫 말은 새로 시작하고, 그 업무의 대화만 보인다
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-run]:has-text("e2e 프롬프트") [data-testid=agent-answer]:has-text("resume=none")')
  assert.equal(await page.locator('[data-testid=agent-conv] [data-testid=agent-run]').count(), 1, '다른 업무의 대화는 보이지 않는다')
  // 폴더로 새 업무: 폴더를 고르면(OS 창은 메인에서 바꿔 둔다) 그 이름의 업무가 생겨 지금 업무가 된다. 그 폴더의 CLAUDE.md·스킬은 보기만 하고, 앱에서 만들거나 고친 것은 노트 폴더 안 이 업무 자리에 보관한다(작업 폴더에는 쓰지 않는다)
  const shopDir = join(root, 'shop-e2e')
  mkdirSync(shopDir)
  writeFileSync(join(shopDir, 'CLAUDE.md'), '# 쇼핑몰\n')
  mkdirSync(join(shopDir, '.claude', 'skills', 'ship-guide'), { recursive: true })
  const shipGuide = '---\nname: ship-guide\ndescription: 배송 안내를 쓸 때\n---\n\n짧게\n'
  writeFileSync(join(shopDir, '.claude', 'skills', 'ship-guide', 'SKILL.md'), shipGuide)
  await app.evaluate(({ dialog }, p) => {
    const g = globalThis as { __openDialog?: unknown }
    g.__openDialog = dialog.showOpenDialog
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never
  }, shopDir)
  await page.click('[data-testid=project-new]')
  await page.waitForSelector('[data-testid=project-current]:has-text("shop-e2e")')
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = (globalThis as { __openDialog?: typeof dialog.showOpenDialog }).__openDialog!
  })
  await page.click('[data-testid=project-open]')
  const shopId = (await value<{ current: string }>(page, 'ai.config')).current
  const shopStore = join(vault, '.krillspace', 'ai', shopId)
  // 작업 폴더의 CLAUDE.md는 보기만 한다(Claude Code가 스스로 읽는다)
  await page.click('[data-testid=project-claude-view]')
  await until('작업 폴더의 CLAUDE.md 읽음', async () => (await page.inputValue('[data-testid=project-file-text]').catch(() => '')).includes('# 쇼핑몰'))
  await page.waitForSelector('[data-testid=project-file-from-folder]')
  assert.equal(await page.locator('[data-testid=project-file-save]').count(), 0, '작업 폴더의 CLAUDE.md는 여기서 고치지 않는다')
  await page.click('[data-testid=project-claude-view]')
  await page.waitForSelector('[data-testid=project-file-editor]', { state: 'detached' })
  // 이 업무의 CLAUDE.md: 노트 폴더 안 이 업무 자리에 보관하고, 작업 폴더의 파일은 그대로다
  await page.click('[data-testid=project-claude-edit]')
  await page.waitForSelector('[data-testid=project-file-text]')
  await page.fill('[data-testid=project-file-text]', '금액은 원화로 e2e-own-md\n')
  await page.click('[data-testid=project-file-save]')
  await until('이 업무의 CLAUDE.md 저장', async () => existsSync(join(shopStore, 'CLAUDE.md')) && readFileSync(join(shopStore, 'CLAUDE.md'), 'utf8').includes('금액은 원화로'))
  assert.equal(readFileSync(join(shopDir, 'CLAUDE.md'), 'utf8'), '# 쇼핑몰\n', '작업 폴더의 CLAUDE.md는 그대로다')
  await page.waitForSelector('[data-testid=project-file-editor]', { state: 'detached' })
  // 작업 폴더의 스킬은 "작업 폴더" 표시와 함께 보인다. 고쳐 저장하면 이 업무의 사본이 생기고 작업 폴더의 것은 그대로다
  const shipRow = '[data-testid=project-skills] [data-testid=project-file]:has-text("ship-guide")'
  await page.waitForSelector(`${shipRow}[data-origin=folder]:has-text("작업 폴더")`)
  await page.click(`${shipRow} [data-testid=project-file-edit]`)
  await until('작업 폴더의 스킬 읽음', async () => (await page.inputValue(`${shipRow} [data-testid=project-file-text]`).catch(() => '')).includes('배송 안내를 쓸 때'))
  await page.waitForSelector(`${shipRow} [data-testid=project-file-from-folder]`)
  await page.fill(`${shipRow} [data-testid=project-file-text]`, `${shipGuide}받는 분 이름을 먼저\n`)
  await page.click(`${shipRow} [data-testid=project-file-save]`)
  await page.waitForSelector(`${shipRow}[data-origin=own]:has-text("이 업무")`)
  assert.ok(readFileSync(join(shopStore, 'skills', 'ship-guide', 'SKILL.md'), 'utf8').includes('받는 분 이름을 먼저'), '고친 스킬은 이 업무의 것으로 보관한다')
  assert.equal(readFileSync(join(shopDir, '.claude', 'skills', 'ship-guide', 'SKILL.md'), 'utf8'), shipGuide, '작업 폴더의 스킬은 그대로다')
  await page.click('[data-testid=project-skill-add]')
  await page.fill('[data-testid=project-new-name]', 'shop-copy')
  await page.fill('[data-testid=project-new-desc]', '상품 설명을 쓸 때')
  await page.click('[data-testid=project-new-save]')
  await page.waitForSelector('[data-testid=project-skills] [data-testid=project-file][data-origin=own]:has-text("shop-copy")')
  assert.ok(readFileSync(join(shopStore, 'skills', 'shop-copy', 'SKILL.md'), 'utf8').includes('description: 상품 설명을 쓸 때'), '새 스킬을 이 업무의 것으로 만들었다')
  assert.ok(!existsSync(join(shopDir, '.claude', 'skills', 'shop-copy')), '작업 폴더에는 쓰지 않는다')
  await page.screenshot({ path: join(shots, '40b-project-page.png') })
  // 연결할 MCP 서버: 이 업무의 서버를 더하면 노트 폴더 안 이 업무 자리의 목록에 들어가고(작업 폴더의 .mcp.json은 만들지 않는다), 목록을 글로 고치고(틀린 글은 저장하지 못함), 빼면 그 항목만 지워진다
  // 처음인 사람을 위한 안내: 펼치면 두 종류, 찾는 곳(공식 목록 단추), 더하는 법이 보인다
  await page.click('[data-testid=project-mcp] [data-testid=mcp-guide] summary')
  await page.waitForSelector('[data-testid=project-mcp] [data-testid=mcp-guide-registry]:visible')
  assert.ok((await page.innerText('[data-testid=project-mcp] [data-testid=mcp-guide]')).includes('어디서 찾나'), '찾고 더하는 방법 안내가 보인다')
  await page.screenshot({ path: join(shots, '40b1-project-mcp-guide.png') })
  await page.click('[data-testid=project-mcp] [data-testid=mcp-guide] summary')
  await page.click('[data-testid=project-mcp-add]')
  await page.fill('[data-testid=project-mcp-name]', 'issues')
  await page.fill('[data-testid=project-mcp-line]', 'npx -y @e2e/mcp-issues')
  await page.click('[data-testid=project-mcp-save]')
  await page.waitForSelector('[data-testid=project-mcp-item]:has-text("issues"):has-text("stdio · npx")')
  assert.deepEqual(JSON.parse(readFileSync(join(shopStore, 'mcp.json'), 'utf8')), { mcpServers: { issues: { command: 'npx', args: ['-y', '@e2e/mcp-issues'] } } }, '서버를 이 업무의 목록에 더했다')
  assert.ok(!existsSync(join(shopDir, '.mcp.json')), '작업 폴더의 .mcp.json은 만들지 않는다')
  await page.click('[data-testid=project-mcp-edit]')
  await until('서버 목록 읽음', async () => (await page.inputValue('[data-testid=project-mcp] [data-testid=project-file-text]').catch(() => '')).includes('"issues"'))
  await page.fill('[data-testid=project-mcp] [data-testid=project-file-text]', '{ "mcpServers": { "issues": ')
  await page.waitForSelector('[data-testid=project-file-problem]')
  assert.equal(await page.isDisabled('[data-testid=project-mcp] [data-testid=project-file-save]'), true, '틀린 JSON은 저장하지 못한다')
  await page.fill('[data-testid=project-mcp] [data-testid=project-file-text]', JSON.stringify({ mcpServers: { issues: { command: 'npx', args: ['-y', '@e2e/mcp-issues'] }, docs: { type: 'http', url: 'https://mcp.e2e.example/mcp' } } }, null, 2))
  await page.screenshot({ path: join(shots, '40b2-project-mcp.png') })
  await page.click('[data-testid=project-mcp] [data-testid=project-file-save]')
  await page.waitForSelector('[data-testid=project-mcp-item]:has-text("docs"):has-text("http · mcp.e2e.example")')
  page.once('dialog', (d) => void d.accept())
  await page.click('[data-testid=project-mcp-item]:has-text("issues") [data-testid=project-mcp-remove]')
  await until('이 업무의 목록에서 서버 뺌', async () => Object.keys((JSON.parse(readFileSync(join(shopStore, 'mcp.json'), 'utf8')) as { mcpServers: object }).mcpServers).join() === 'docs')
  await page.waitForSelector('[data-testid=project-mcp-item]:has-text("issues")', { state: 'detached' })
  // 키가 필요한 원격 서버: 이름과 값을 적으면 헤더로 들어간다(이름만 적으면 더하지 못한다)
  await page.click('[data-testid=project-mcp-add]')
  await page.fill('[data-testid=project-mcp-name]', 'keyed')
  await page.fill('[data-testid=project-mcp-line]', 'https://key.e2e.example/mcp')
  await page.fill('[data-testid=project-mcp-key]', 'Authorization')
  assert.equal(await page.isDisabled('[data-testid=project-mcp-save]'), true, '키 이름만 적으면 더하지 못한다')
  await page.fill('[data-testid=project-mcp-key-value]', 'Bearer e2e-key')
  await page.click('[data-testid=project-mcp-save]')
  await page.waitForSelector('[data-testid=project-mcp-item]:has-text("keyed")')
  assert.deepEqual((JSON.parse(readFileSync(join(shopStore, 'mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> }).mcpServers['keyed'], { type: 'http', url: 'https://key.e2e.example/mcp', headers: { Authorization: 'Bearer e2e-key' } }, '키를 헤더로 넣었다')
  assert.ok(!(await page.innerText('[data-testid=project-mcp]')).includes('e2e-key'), '목록에는 키가 보이지 않는다')
  page.once('dialog', (d) => void d.accept())
  await page.click('[data-testid=project-mcp-item]:has-text("keyed") [data-testid=project-mcp-remove]')
  await page.waitForSelector('[data-testid=project-mcp-item]:has-text("keyed")', { state: 'detached' })
  // 훅: 언제·어느 도구·명령을 적으면 노트 폴더 안 이 업무 자리의 hooks/hooks.json에 들어간다(작업 폴더의 settings.json은 그대로). 글로 고칠 때 틀린 모양은 저장하지 못하고, 빼면 그 하나만 지워진다
  await page.click('[data-testid=project-hook-add]')
  await page.selectOption('[data-testid=project-hook-event]', 'PostToolUse')
  await page.fill('[data-testid=project-hook-matcher]', 'Edit|Write')
  await page.fill('[data-testid=project-hook-command]', 'echo e2e-hook')
  await page.click('[data-testid=project-hook-save]')
  await page.waitForSelector('[data-testid=project-hook-item]:has-text("도구가 돈 뒤"):has-text("Edit|Write"):has-text("echo e2e-hook")')
  assert.deepEqual(JSON.parse(readFileSync(join(shopStore, 'hooks', 'hooks.json'), 'utf8')), { hooks: { PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'echo e2e-hook' }] }] } }, '훅을 이 업무의 것으로 넣었다')
  assert.ok(!existsSync(join(shopDir, '.claude', 'settings.json')), '작업 폴더의 설정은 만들지 않는다')
  await page.click('[data-testid=project-hooks-edit]')
  await until('훅 글 읽음', async () => (await page.inputValue('[data-testid=project-hooks] [data-testid=project-file-text]').catch(() => '')).includes('e2e-hook'))
  await page.fill('[data-testid=project-hooks] [data-testid=project-file-text]', '{ "hooks": { "stop": [] } }')
  await page.waitForSelector('[data-testid=project-hooks] [data-testid=project-file-problem]')
  assert.equal(await page.isDisabled('[data-testid=project-hooks] [data-testid=project-file-save]'), true, '틀린 모양의 훅은 저장하지 못한다')
  await page.fill('[data-testid=project-hooks] [data-testid=project-file-text]', JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'echo e2e-hook' }] }], Stop: [{ hooks: [{ type: 'command', command: 'echo e2e-stop', timeout: 5 }] }] } }, null, 2))
  await page.screenshot({ path: join(shots, '40b3-project-hooks.png') })
  await page.click('[data-testid=project-hooks] [data-testid=project-file-save]')
  await page.waitForSelector('[data-testid=project-hook-item]:has-text("답을 마쳤을 때"):has-text("echo e2e-stop")')
  page.once('dialog', (d) => void d.accept())
  await page.click('[data-testid=project-hook-item]:has-text("echo e2e-hook") [data-testid=project-hook-remove]')
  await until('훅 하나 뺌', async () => JSON.stringify(JSON.parse(readFileSync(join(shopStore, 'hooks', 'hooks.json'), 'utf8'))) === JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo e2e-stop', timeout: 5 }] }] } }))
  await page.waitForSelector('[data-testid=project-hook-item]:has-text("echo e2e-hook")', { state: 'detached' })
  // 앱에 더한 서버(설정 > MCP 서버)도 같은 자리에서 고른다. 지금은 더한 것이 없다
  await page.waitForSelector('[data-testid=project-mcp-app]:has-text("설정 > MCP 서버에서 더하세요")')
  // 작업 폴더의 MCP 서버: 그 폴더의 .mcp.json에 있는 서버의 도구를 미리 허락해 돌린다(앱 이름을 쓴 서버는 빼고). 업무에서 끄면 앱의 서버만 연결한다
  writeFileSync(join(shopDir, '.mcp.json'), JSON.stringify({ mcpServers: { e2eprobe: { command: 'true' }, krillspace: { command: 'true' }, 'bad name': { command: 'true' } } }))
  const runIn = async (title: string) => {
    const r = await value<{ id: string }>(page, 'agent.run', { kind: 'question', prompt: title, title, project: shopId })
    return until(`${title} 답`, async () => {
      const x = (await value<{ id: string; state: string; answer: string }[]>(page, 'agent.runs')).find((y) => y.id === r.id)
      return x?.state === 'done' ? x.answer : undefined
    })
  }
  const mcpOn = await runIn('e2e-folder-mcp-on')
  // (이 컴퓨터 사용자의 Claude Code 설정에 서버가 있으면 그것도 뒤에 붙는다)
  assert.ok(/allowed=mcpkrillspace,Read,Glob,Grep,mcpe2eprobe[^ ]* strict=0/.test(mcpOn), `폴더의 MCP 서버를 허락했다: ${mcpOn}`)
  assert.ok(!/mcpbad|mcpkrillspace.*mcpkrillspace/.test(mcpOn), `이름이 맞지 않는 서버와 앱 이름을 쓴 서버는 뺀다: ${mcpOn}`)
  // 이 업무의 것도 넣어 준다: 서버(docs)는 허락하고 연결 설정에 넣고, 스킬 저장소는 --plugin-dir로, CLAUDE.md는 지시문에
  assert.ok(/mcpdocs strict=0 plug=1 ownmcp=1 ownmd=1/.test(mcpOn), `이 업무의 서버·스킬·CLAUDE.md를 넣어 줬다: ${mcpOn}`)
  // 작업 폴더의 서버는 같은 자리(업무 칸의 연결할 MCP 서버)에서 보고 켜고 끈다. 다시 펼치면 폴더에서 새로 읽는다
  await page.click('[data-testid=project-open]')
  await page.waitForSelector('[data-testid=project-files]', { state: 'detached' })
  await page.click('[data-testid=project-open]')
  await page.waitForSelector('[data-testid=project-mcp-folder-item]:has-text("e2eprobe"):has-text("작업 폴더")')
  assert.equal(await page.isChecked('[data-testid=project-mcp-folder-use]'), true, '기본은 켜짐')
  await page.click('[data-testid=project-mcp-folder-use]')
  await until('폴더 MCP 끔 저장', async () => (await value<{ projects: { id: string; folderMcp?: false }[] }>(page, 'ai.config')).projects.find((x) => x.id === shopId)?.folderMcp === false)
  await until('체크가 풀림', async () => !(await page.isChecked('[data-testid=project-mcp-folder-use]')))
  await page.screenshot({ path: join(shots, '40g-project-folder-mcp.png') })
  // 큰 제목 아래 세 묶음이 한 덩어리로 보이는지 눈으로 볼 캡처
  await page.getByTestId('project-mcp').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await page.screenshot({ path: join(shots, '40g2-project-mcp-groups.png') })
  const mcpOff = await runIn('e2e-folder-mcp-off')
  assert.ok(/allowed=mcpkrillspace,Read,Glob,Grep,mcpdocs strict=1 plug=1 ownmcp=1 ownmd=1/.test(mcpOff), `끄면 앱의 서버와 이 업무의 서버만: ${mcpOff}`)
  const mcpCounts = (await value<{ event: string; mcp?: number }[]>(page, 'diag.logs', { module: 'agent', limit: 100 })).filter((l) => l.event === 'agent.started').map((l) => l.mcp)
  assert.ok(mcpCounts.some((n) => (n ?? 0) >= 2) && mcpCounts.includes(1), `로그에는 서버 수만: ${mcpCounts.join(',')}`)
  const agentLogs = JSON.stringify(await value(page, 'diag.logs', { module: 'agent', limit: 100 }))
  assert.ok(!agentLogs.includes('e2eprobe') && !agentLogs.includes('mcp.e2e.example') && !agentLogs.includes('.krillspace'), '로그에 서버 이름·주소·저장소 경로가 없다')
  for (const r of await value<{ id: string; title: string }[]>(page, 'agent.runs')) if (r.title.startsWith('e2e-folder-mcp')) await value(page, 'agent.remove', { id: r.id })
  // 업무 설정 창에서 업무를 지우면 기본 업무로 돌아가고, 폴더의 파일은 남는다
  await page.click('[data-testid=project-settings]')
  await page.waitForSelector('[data-testid=project-dialog] h2:has-text("shop-e2e")')
  await page.screenshot({ path: join(shots, '40c-project-dialog.png') })
  // 다른 업무에서 설정 복사: 지침·프롬프트·모델·폴더 파일이 처음에 골라져 있고, 권한에 드는 것은 꺼져 있다
  await page.click('[data-testid=project-copy-open]')
  await page.waitForSelector('[data-testid=project-copy]')
  await page.selectOption('[data-testid=project-copy-from]', { label: 'e2e 업무' })
  assert.equal(await page.isChecked('[data-testid=project-copy-part-prompts]'), true)
  assert.equal(await page.isChecked('[data-testid=project-copy-part-access]'), false, '실행 범위는 스스로 골라야 복사한다')
  await page.screenshot({ path: join(shots, '40d-project-copy.png') })
  await page.click('[data-testid=project-copy-run]')
  await page.waitForSelector('[data-testid=project-copy-result]:has-text("복사함")')
  await until('설정 복사', async () => {
    const all = (await value<{ projects: { name: string; model?: string; instructions: string }[] }>(page, 'ai.config')).projects
    const p = all.find((x) => x.name === 'shop-e2e')
    return p?.model === 'e2e-model' && p.instructions === all.find((x) => x.name === 'e2e 업무')?.instructions
  })
  // 복사한 값이 아래 칸에도 보인다
  await until('복사한 모델이 칸에 보임', async () => (await page.inputValue('[data-testid=ai-project-model]')) === 'e2e-model')
  assert.ok(readFileSync(join(shopStore, 'CLAUDE.md'), 'utf8').includes('금액은 원화로'), '이미 있던 이 업무의 CLAUDE.md는 그대로다')
  assert.equal(readFileSync(join(shopDir, 'CLAUDE.md'), 'utf8'), '# 쇼핑몰\n', '작업 폴더에는 쓰지 않는다')
  await page.screenshot({ path: join(shots, '40e-project-copied.png') })
  // 업무의 AI 설정을 파일로 내보내고(저장·열기 창은 메인에서 바꿔 둔다), 그 파일에서 다시 가져온다. 권한에 드는 것은 꺼져 있다
  const aiOut = join(root, 'shop-ai.json')
  await app.evaluate(({ dialog }, p) => {
    const g = globalThis as { __saveDialog?: unknown; __openDialog?: unknown }
    g.__saveDialog = dialog.showSaveDialog
    g.__openDialog = dialog.showOpenDialog
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as never
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never
  }, aiOut)
  // 내보내기 칸: 연결할 MCP 서버는 처음에 꺼져 있고(설정에 적힌 값이 그대로 들어가므로), 고르면 알림이 보인다
  await page.click('[data-testid=project-export]')
  await page.waitForSelector('[data-testid=project-export-panel]')
  assert.equal(await page.isChecked('[data-testid=project-export-mcp]'), false, 'MCP 서버는 스스로 골라야 내보낸다')
  await page.check('[data-testid=project-export-mcp]')
  await page.waitForSelector('[data-testid=project-export-panel]:has-text("파일에 그대로 들어갑니다")')
  await page.screenshot({ path: join(shots, '40e2-project-export.png') })
  await page.click('[data-testid=project-export-run]')
  await page.waitForSelector('[data-testid=project-transfer-note]:has-text("shop-ai.json")')
  const aiFile = JSON.parse(readFileSync(aiOut, 'utf8')) as { kind: string; scope: string; project: { model?: string }; files?: { kind: string; name?: string; text: string }[]; mcp?: Record<string, unknown> }
  assert.deepEqual([aiFile.kind, aiFile.scope, aiFile.project.model], ['krillspace-ai', 'project', 'e2e-model'])
  // 작업 폴더의 것과 이 업무의 것이 함께 들어 있다: CLAUDE.md는 이어 붙여 하나로, 같은 이름의 스킬은 이 업무의 것
  const md = aiFile.files?.find((f) => f.kind === 'claude')?.text ?? ''
  assert.ok(md.includes('# 쇼핑몰') && md.includes('금액은 원화로'), `두 CLAUDE.md가 파일에 들어 있다: ${md}`)
  assert.ok(aiFile.files?.find((f) => f.kind === 'skill' && f.name === 'ship-guide')?.text.includes('받는 분 이름을 먼저'), '고친 스킬이 들어 있다')
  assert.deepEqual(Object.keys(aiFile.mcp ?? {}).sort(), ['docs', 'e2eprobe'], '고른 MCP 서버가 들어 있다')
  assert.ok(!readFileSync(aiOut, 'utf8').includes('.krillspace'), '저장소 경로는 파일에 없다')
  assert.ok(!readFileSync(aiOut, 'utf8').includes(shopDir), '폴더 경로는 파일에 없다')
  // 다른 컴퓨터에서 만든 파일처럼: 이 컴퓨터에 없는 플러그인과 MCP 서버를 쓰는 업무
  const fromOther = JSON.parse(readFileSync(aiOut, 'utf8')) as { project: Record<string, unknown> }
  fromOther.project['plugins'] = [{ id: 'nosuchdesk', name: '회사 업무', version: '1.0.0' }]
  fromOther.project['connectorRefs'] = [{ name: 'Linear', kind: 'http', url: 'https://mcp.linear.app/sse' }]
  fromOther.project['connectors'] = ['cdeadbeef']
  writeFileSync(aiOut, JSON.stringify(fromOther))
  await page.click('[data-testid=project-import]')
  await page.waitForSelector('[data-testid=project-import-file]:has-text("shop-ai.json")')
  await page.waitForSelector('[data-testid=project-import-file]:has-text("플러그인 1개")')
  assert.equal(await page.isChecked('[data-testid=project-copy-part-instructions]'), true)
  assert.equal(await page.isChecked('[data-testid=project-copy-part-access]'), false, '실행 범위는 스스로 골라야 가져온다')
  assert.equal(await page.isChecked('[data-testid=project-copy-part-mcp]'), false, 'MCP 서버는 스스로 골라야 가져온다')
  assert.equal(await page.isChecked('[data-testid=project-copy-part-tabs]'), true, '쓰는 플러그인은 처음부터 고른다')
  await page.check('[data-testid=project-copy-part-connectors]')
  await page.screenshot({ path: join(shots, '40f-project-import.png') })
  await page.click('[data-testid=project-copy-run]')
  await page.waitForSelector('[data-testid=project-copy-result]:has-text("복사함")')
  // 이 컴퓨터에 없는 것을 모아 보이고, 설정으로 가는 단추를 단다
  await page.waitForSelector('[data-testid=import-missing-plugins]:has-text("회사 업무")')
  await page.waitForSelector('[data-testid=import-missing-mcp]:has-text("Linear")')
  await page.waitForSelector('[data-testid=import-go-plugins]')
  await page.waitForSelector('[data-testid=import-go-mcp]')
  await page.locator('[data-testid=import-missing]').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '40f2-project-import-missing.png') })
  {
    const shop = (await value<{ projects: { name: string; plugins?: string[]; mcpMissing?: { name: string }[]; connectors?: string[] }[] }>(page, 'ai.config')).projects.find((x) => x.name === 'shop-e2e')
    assert.deepEqual(shop?.plugins, ['nosuchdesk'], '없는 플러그인도 업무에 남겨 둔다')
    assert.deepEqual(shop?.mcpMissing?.map((x) => x.name), ['Linear'], '찾지 못한 MCP 서버를 적어 둔다')
    assert.deepEqual(shop?.connectors, [], '이 컴퓨터에 없는 서버 ID는 넣지 않는다')
  }
  // 업무 목록에도 흐린 줄로 보인다
  await page.click('[data-testid=project-dialog-close]')
  await page.waitForSelector('[data-testid=project-dialog]', { state: 'detached' })
  const shopRow = '[data-testid=project-list] > li:has-text("shop-e2e")'
  if ((await page.locator(`${shopRow}[data-open=no]`).count()) > 0) await page.click(`${shopRow} [data-testid=project-fold]`)
  await page.waitForSelector(`${shopRow} [data-testid=project-plugin-absent-nosuchdesk][data-state=missing]:has-text("없음")`)
  await page.waitForSelector(`${shopRow} [data-testid=work-mcp-missing]:has-text("Linear")`)
  await page.locator(`${shopRow} [data-testid=work-mcp-missing]`).scrollIntoViewIfNeeded()
  for (const sel of [`${shopRow} [data-testid=project-plugin-absent-nosuchdesk] .thread-title`, `${shopRow} [data-testid=work-mcp-missing] .thread-title`]) {
    const box = await page.locator(sel).boundingBox()
    assert.ok(box && box.width > 30, `흐린 줄의 이름이 보인다: ${sel} ${box?.width}`)
  }
  await page.screenshot({ path: join(shots, '40f3-project-absent-rows.png') })
  await page.click('[data-testid=project-settings]')
  await page.waitForSelector('[data-testid=project-dialog] h2:has-text("shop-e2e")')
  await app.evaluate(({ dialog }) => {
    const g = globalThis as { __saveDialog?: typeof dialog.showSaveDialog; __openDialog?: typeof dialog.showOpenDialog }
    dialog.showSaveDialog = g.__saveDialog!
    dialog.showOpenDialog = g.__openDialog!
  })
  page.once('dialog', (d) => void d.accept())
  await page.click('[data-testid=project-remove]')
  await page.waitForSelector('[data-testid=project-dialog]', { state: 'detached' })
  await page.waitForSelector('[data-testid=project-current]:has-text("기본 업무")')
  assert.equal(await page.locator('[data-testid=project-item]:has-text("shop-e2e")').count(), 0, '업무가 지워졌다')
  assert.ok(existsSync(join(shopDir, 'CLAUDE.md')), '작업 폴더의 파일은 남는다')
  // 제안의 "오늘 브리핑 받기": 에이전트가 뒤에서 돌고 결과 카드가 작업 탭에 쌓인다
  await page.click('[data-testid=suggest-brief]')
  // 맡기면 "단발 문답" 보기로 넘어간다
  await page.waitForSelector('[data-testid=work-tab-results][aria-selected=true]')
  await page.waitForSelector('[data-testid=agent-run][data-state=done]:has-text("오늘") [data-testid=agent-answer]:has-text("e2e-answer")', { timeout: 20_000 })
  // AI 기록: 작업 탭의 실행이 남는다
  await page.click('[data-testid=agent-history-toggle]')
  await page.waitForSelector('[data-testid=ai-history-item]:has-text("e2e 프롬프트")')
  await page.screenshot({ path: join(shots, '42-ai-history.png') })
  await page.click('[data-testid=agent-history-toggle]')
  // 기록을 닫으면 대화로 돌아오고, 결과는 "단발 문답" 보기에 그대로 있다
  await page.waitForSelector('[data-testid=work-tab-chat][aria-selected=true]')
  await page.click('[data-testid=work-tab-results]')
  await page.waitForSelector('[data-testid=agent-run][data-state=done]:has-text("오늘")')
  // 업무 칸을 펼치고 터미널을 열어 둔 채로도 맡기는 칸은 작업 화면 안에 남는다(밀려 나가 가려지지 않는다)
  const askBox = await page.locator('[data-testid=agent-ask-input]').boundingBox()
  const workBox = await page.locator('.work-main').boundingBox()
  assert.ok(askBox && workBox && askBox.y + askBox.height <= workBox.y + workBox.height + 1, '맡기는 칸이 작업 화면 안에 있다')
  await page.screenshot({ path: join(shots, '42b-work-results.png') })
  for (const r of await value<{ id: string }[]>(page, 'agent.runs')) await value(page, 'agent.remove', { id: r.id })
  await goTab(page, 'notes')
  await page.waitForSelector('[data-testid=work-view]', { state: 'detached' })
  // 노트 안의 AI: 노트 머리의 단추로 이 노트를 맡기면 노트 ID가 넘어가고(글은 넘기지 않음), 작업 탭으로 가서 답의 링크가 노트 이름으로 보인다
  await page.locator(`[data-testid=note-tree-item]:has-text("${dragNote.title}")`).first().click()
  await page.click('[data-testid=note-agent]')
  // 메뉴 맨 위에서 업무를 고르면 지금 업무가 바뀐다(작업 탭에서 고른 것과 같다). 다른 업무로 바꿨다가 되돌린다
  {
    const before = await value<{ current: string; projects: { id: string }[] }>(page, 'ai.config')
    const other = before.projects.find((x) => x.id !== before.current)!
    const pick = page.locator('[data-testid=note-agent-menu] [data-testid=ai-menu-project-pick]')
    assert.equal(await pick.inputValue(), before.current, '지금 업무가 골라져 있다')
    await pick.selectOption(other.id)
    await until('업무가 바뀜', async () => (await value<{ current: string }>(page, 'ai.config')).current === other.id)
    assert.ok(((await page.locator('[data-testid=note-agent-menu] [data-testid=ai-menu-project]').boundingBox())?.height ?? 99) < 40, '업무 줄은 한 줄')
    await page.locator('[data-testid=note-agent-menu]').screenshot({ path: join(shots, '40i-note-agent-project.png') })
    await pick.selectOption(before.current)
    await until('업무를 되돌림', async () => (await value<{ current: string }>(page, 'ai.config')).current === before.current)
  }
  // 바로 가기 통로(goto.tsx): 다른 화면의 단추가 탭을 옮기고, 작업 탭의 업무 설정 창을 연다
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('krillspace:go-tab', { detail: 'calendar' })))
  await page.waitForSelector('[data-testid=tab-calendar][aria-selected=true]')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('krillspace:go-tab', { detail: 'work' })))
  await page.waitForSelector('[data-testid=project-page]')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('krillspace:open-project-settings')))
  await page.waitForSelector('[data-testid=project-dialog]')
  await page.click('[data-testid=project-dialog] [data-testid=project-dialog-close]')
  await page.waitForSelector('[data-testid=project-dialog]', { state: 'detached' })
  await goTab(page, 'notes')
  await page.locator(`[data-testid=note-tree-item]:has-text("${dragNote.title}")`).first().click()
  await page.click('[data-testid=note-agent]')
  await page.click('[data-testid=note-agent-summary]')
  await page.waitForSelector(`[data-testid=agent-run][data-state=done] [data-testid=agent-answer]:has-text("note=${dragNote.id}")`, { timeout: 20_000 })
  // 링크 바로 뒤에 조사가 붙어도 이름으로 보인다
  await page.waitForSelector(`[data-testid=agent-answer] .agent-link:has-text("${dragNote.title}")`)
  await page.waitForSelector('[data-testid=tab-work][aria-selected=true]')
  await page.screenshot({ path: join(shots, '40-work-tab.png') })
  for (const r of await value<{ id: string }[]>(page, 'agent.runs')) await value(page, 'agent.remove', { id: r.id })

  // 답은 마크다운으로 그린다: 표·할 일 목록·코드 블록. 답에 든 태그는 글자로 보인다(HTML로 넣지 않는다)
  await page.click('[data-testid=work-tab-chat]')
  if (await page.locator('[data-testid=agent-conv-new]').isEnabled()) await page.click('[data-testid=agent-conv-new]')
  await page.fill('[data-testid=agent-ask-input]', 'e2e-table 표로 보여 줘')
  await page.click('[data-testid=agent-ask-send]')
  const mdAnswer = '[data-testid=agent-conv] [data-testid=agent-run]:has-text("e2e-table") [data-testid=agent-answer]'
  await page.waitForSelector(`${mdAnswer} table`, { timeout: 20_000 })
  assert.deepEqual(await page.locator(`${mdAnswer} th`).allTextContents(), ['item', 'count'])
  assert.deepEqual(await page.locator(`${mdAnswer} tbody td`).allTextContents(), ['alpha', '1', 'beta', '22'])
  assert.equal(await page.locator(`${mdAnswer} tbody td`).nth(1).evaluate((el) => getComputedStyle(el).textAlign), 'right', '오른쪽 맞춤 열')
  assert.equal(await page.locator(`${mdAnswer} .md-task`).count(), 2)
  assert.equal(await page.locator(`${mdAnswer} .md-task input:checked`).count(), 1)
  assert.equal(await page.textContent(`${mdAnswer} pre code`), 'const a = 1')
  assert.equal(await page.textContent(`${mdAnswer} .md-h`), 'e2e-summary')
  assert.equal(await page.locator(`${mdAnswer} b`).count(), 0, '답의 태그는 HTML로 들어가지 않는다')
  assert.match((await page.textContent(mdAnswer))!, /<b>not html<\/b>/)
  await page.screenshot({ path: join(shots, '43a-answer-table.png') })

  // 맡길 때 붙이기: 파일을 붙여 넣으면 첨부로 올라가고, #으로 앱의 노트를 찾아 붙인다. 에이전트는 그 파일을 실제로 읽는다
  await page.locator('[data-testid=agent-ask-input]').evaluate((el) => {
    const dt = new DataTransfer()
    dt.items.add(new File(['attach-ok-123'], 'memo.txt', { type: 'text/plain' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await page.waitForSelector('[data-testid=ask-file]:has-text("memo.txt")')
  // 캡처한 그림을 붙여 넣으면 그림 첨부가 되고, 파일은 맡기는 칸이 아닌 대화 위에 놓아도 붙는다
  await page.locator('[data-testid=agent-ask-input]').evaluate((el) => {
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'image.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await page.waitForSelector('[data-testid=ask-file]:has-text("image.png")')
  await page.locator('[data-testid=work-scroll]').evaluate((el) => {
    const dt = new DataTransfer()
    dt.items.add(new File(['dropped'], 'dropped.txt', { type: 'text/plain' }))
    el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }))
  })
  await page.waitForSelector('.work-main.over')
  await page.screenshot({ path: join(shots, '43b-drop-over.png') })
  await page.locator('[data-testid=work-scroll]').evaluate((el) => {
    const dt = new DataTransfer()
    dt.items.add(new File(['dropped'], 'dropped.txt', { type: 'text/plain' }))
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  })
  await page.waitForSelector('[data-testid=ask-file]:has-text("dropped.txt")')
  assert.equal(await page.locator('.work-main.over').count(), 0, '놓으면 표시가 사라진다')
  await page.focus('[data-testid=agent-ask-input]')
  await page.keyboard.press('#')
  await page.waitForSelector('[data-testid=tag-picker]')
  await page.fill('[data-testid=tag-input]', dragNote.title)
  await page.locator(`[data-testid=tag-hit]:has-text("${dragNote.title}")`).first().click()
  await page.waitForSelector(`[data-testid=ask-ref]:has-text("${dragNote.title}")`)
  await page.waitForSelector('[data-testid=tag-picker]', { state: 'detached' })
  await page.screenshot({ path: join(shots, '43b-ask-attach.png') })
  await page.fill('[data-testid=agent-ask-input]', 'e2e-attach 이 파일 봐 줘')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("e2e-attach dirs=3 body=attach-ok-123 refs=1")', { timeout: 20_000 })
  const attachTurn = '[data-testid=agent-conv] [data-testid=agent-run]:has-text("e2e-attach") [data-testid=agent-turn-attach]'
  assert.match((await page.textContent(attachTurn))!, /memo\.txt/)
  assert.ok((await page.textContent(attachTurn))!.includes(dragNote.title), '붙인 노트의 이름이 차례에 보인다')
  assert.equal(await page.locator('[data-testid=ask-chips]').count(), 0, '보내면 붙인 것이 비워진다')

  // AI가 바꾼 것: 에이전트가 노트를 고치면(승인을 받고) 그 차례 아래에 바꾼 것이 보이고, 전후를 비교하고, 되돌린다
  const undoNote = await value<{ id: string }>(page, 'note.create', { title: 'e2e 되돌리기', content: 'first line\nsecond line\n' })
  await page.fill('[data-testid=agent-ask-input]', `e2e-change ${undoNote.id} 고쳐 줘`)
  await page.click('[data-testid=agent-ask-send]')
  const changeRun = '[data-testid=agent-conv] [data-testid=agent-run]:has-text("e2e-change")'
  await until('에이전트가 노트를 고치고 끝남(읽기와 쓰기를 승인)', async () => {
    if (await page.locator(`${changeRun} [data-testid=agent-answer]:has-text("e2e-changed")`).count()) return true
    const allow = page.locator('[data-testid=approval-allow]')
    if (await allow.count()) await allow.click().catch(() => undefined)
    return false
  })
  assert.equal((await value<{ content: string }>(page, 'note.read', { id: undoNote.id })).content, 'AI-CHANGED line\nsecond line\n')
  await page.waitForSelector(`${changeRun} [data-testid=ai-change][data-undo=yes]`)
  assert.match((await page.textContent(`${changeRun} [data-testid=ai-changes]`))!, /바꾼 것 1/)
  assert.match((await page.textContent(`${changeRun} [data-testid=ai-change]`))!, /e2e 되돌리기/)
  await page.click(`${changeRun} [data-testid=ai-change-diff]`)
  await page.waitForSelector('[data-testid=ai-diff-body] .ai-diff-add')
  assert.match((await page.textContent('[data-testid=ai-diff-body] .ai-diff-del'))!, /first line/)
  assert.match((await page.textContent('[data-testid=ai-diff-body] .ai-diff-add'))!, /AI-CHANGED line/)
  assert.match((await page.textContent('[data-testid=ai-diff-body] .ai-diff-same'))!, /second line/)
  await page.screenshot({ path: join(shots, '43c-ai-diff.png') })
  await page.click('[data-testid=ai-diff-close]')
  await page.waitForSelector('[data-testid=ai-diff]', { state: 'detached' })
  await page.click(`${changeRun} [data-testid=ai-change-undo]`)
  await page.waitForSelector(`${changeRun} [data-testid=ai-change][data-undo=done]`)
  assert.equal((await value<{ content: string }>(page, 'note.read', { id: undoNote.id })).content, 'first line\nsecond line\n', '되돌리면 AI가 고치기 전의 글')
  assert.equal(await page.locator(`${changeRun} [data-testid=ai-change-undo]`).count(), 0, '되돌린 것은 다시 되돌리지 않는다')
  await page.screenshot({ path: join(shots, '43d-ai-undone.png') })

  // 업무의 "묻지 않고 할 일" 밖의 동작(파일 쓰기)은 거절하지 않고 승인 창으로 묻는다. 항상 허용하면 그 업무의 "항상 허용한 동작"에 보이고 다음에는 묻지 않는다
  await page.fill('[data-testid=agent-ask-input]', 'e2e-filewrite 계획 파일 써 줘')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=approval]:has-text("파일 만들기·덮어쓰기")')
  assert.match((await page.textContent('[data-testid=approval]'))!, /plan\.md/)
  assert.match((await page.textContent('[data-testid=approval-origin]'))!, /Claude Code/)
  await page.screenshot({ path: join(shots, '43e-agent-file-approval.png') })
  await page.click('[data-testid=approval-always]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("ppt=mcp__krillspace__agent_permission write=allow")')
  const fwAllowed = '[data-testid=project-list] > li.on [data-testid=project-allowed]'
  if ((await page.getAttribute(`${fwAllowed} [data-testid=project-allowed-fold]`, 'aria-expanded')) !== 'true') await page.click(`${fwAllowed} [data-testid=project-allowed-fold]`)
  await page.waitForSelector(`${fwAllowed} [data-testid=project-allowed-item]:has-text("파일 만들기·덮어쓰기")`)
  const fwAnswers = await page.locator('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("write=allow")').count()
  await page.fill('[data-testid=agent-ask-input]', 'e2e-filewrite 한 번 더')
  await page.click('[data-testid=agent-ask-send]')
  await until('다시 쓸 때는 묻지 않는다', async () => (await page.locator('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("write=allow")').count()) > fwAnswers)
  assert.equal(await page.locator('[data-testid=approval]').count(), 0)
  // 휴지통으로 거두면 다음부터 다시 묻는다
  await page.click(`${fwAllowed} [data-testid=project-allowed-item]:has-text("파일 만들기·덮어쓰기") [data-testid=project-allowed-remove]`)
  await page.waitForSelector(`${fwAllowed} [data-testid=project-allowed-item]:has-text("파일 만들기·덮어쓰기")`, { state: 'detached' })

  // 대화의 모드: 맡기는 칸의 단추로 고른다(새 대화는 보통). 계획만은 바꾸지 않고 계획을 답하고(앱의 쓰기도 막힌다),
  // 계획 아래 "이대로 진행"을 누르면 보통으로 같은 대화에 이어 실행한다. 묻지 않고는 에이전트의 권한 묻기를 건너뛰지만 앱 기능의 쓰기는 그래도 묻는다
  await page.waitForSelector('[data-testid=agent-mode][data-mode=default]')
  await page.click('[data-testid=agent-mode]')
  await page.waitForSelector('[data-testid=agent-mode-menu] [data-testid=agent-mode-default][aria-checked=true]')
  await page.screenshot({ path: join(shots, '43e5-agent-mode-menu.png') })
  await page.click('[data-testid=agent-mode-plan]')
  await page.waitForSelector('[data-testid=agent-mode][data-mode=plan]')
  await page.fill('[data-testid=agent-ask-input]', 'e2e-mode 계획 세워 줘')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("e2e-mode pm=plan write=blocked plannote=1")')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-turn-mode]:has-text("계획만")')
  assert.equal(await page.locator('[data-testid=approval]').count(), 0, '계획만에서는 묻지도 않고 막는다')
  await page.locator('[data-testid=agent-plan-proceed]').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '43e6-agent-plan.png') })
  await page.click('[data-testid=agent-plan-proceed]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-run]:has([data-testid=agent-turn-ask]:has-text("위 계획대로 진행해 줘.")) [data-testid=agent-answer]:has-text("e2e-answer")')
  // 진행한 차례는 보통 모드로 돌았다(계획만 표시는 앞 차례에만)
  assert.equal(await page.locator('[data-testid=agent-conv] [data-testid=agent-turn-mode]').count(), 1)
  const proceeded = (await value<{ ask?: string; mode?: string }[]>(page, 'agent.runs')).find((r) => r.ask === '위 계획대로 진행해 줘.')
  assert.ok(proceeded && proceeded.mode === undefined, `이대로 진행은 보통으로: ${JSON.stringify(proceeded?.mode)}`)
  await page.waitForSelector('[data-testid=agent-mode][data-mode=default]')
  assert.equal(await page.locator('[data-testid=agent-plan-proceed]').count(), 0, '진행하면 단추가 없어진다')
  await page.click('[data-testid=agent-mode]')
  await page.click('[data-testid=agent-mode-bypass]')
  await page.waitForSelector('[data-testid=agent-mode][data-mode=bypass]')
  await page.fill('[data-testid=agent-ask-input]', 'e2e-mode 묻지 말고 해 줘')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=approval]:has-text("새 노트")')
  await page.click('[data-testid=approval-allow]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("e2e-mode pm=bypassPermissions write=ok plannote=0")')
  for (const n of (await value<{ id: string; title: string }[]>(page, 'note.list')).filter((x) => x.title === 'e2e-mode note')) await value(page, 'note.delete', { id: n.id })
  // 뒤 단계는 보통으로
  await page.click('[data-testid=agent-mode]')
  await page.click('[data-testid=agent-mode-default]')
  await page.waitForSelector('[data-testid=agent-mode][data-mode=default]')

  // 단계 목록: 일하는 동안 끝난 단계가 체크되고, 끝나면 모두 체크된 채 대화에 남는다
  await page.fill('[data-testid=agent-ask-input]', 'e2e-todos 회의록 정리해 줘')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-todos][data-done="1"][data-total="3"] [data-testid=agent-todo][data-state=doing]:has-text("정한 것 표로 만들기")')
  await page.locator('[data-testid=agent-conv] [data-testid=agent-todos]').last().scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '43e7-agent-todos.png') })
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-run]:has([data-testid=agent-answer]:has-text("e2e-todos-done")) [data-testid=agent-todos][open][data-done="3"]')

  // 보여 준 그림은 답 아래에 펼쳐지고(옆 칸에는 또 쌓지 않음), 누르면 크게 보며 화살표로 넘긴다. 문서와 글은 카드로 남는다
  makeShots(vault)
  await page.fill('[data-testid=agent-ask-input]', 'e2e-shots 아이콘 뽑아 줘')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-run][data-state=done]:has-text("e2e-shots-done") [data-testid=turn-shots][data-count="3"]')
  const shotRun = page.locator('[data-testid=agent-conv] [data-testid=agent-run]:has([data-testid=turn-shots])')
  // 그림은 보일 때 불러온다. 창이 작으면(윈도우 CI) 셋이 한 화면에 다 들지 않아 하나씩 내려가며 본다
  for (let i = 0; i < 3; i++) {
    await shotRun.locator('.show-shot').nth(i).scrollIntoViewIfNeeded()
    await shotRun.locator('.show-shot').nth(i).locator('img').waitFor()
  }
  await until('그림 셋', async () => (await shotRun.locator('.show-shot[data-state=ready] img').count()) === 3)
  await until('작은 그림은 키움', async () => (await shotRun.locator('.show-shot img.small').count()) === 2)
  assert.deepEqual(await shotRun.locator('[data-testid=turn-show]').evaluateAll((l) => l.map((x) => x.getAttribute('data-kind'))), ['file', 'markdown'])
  assert.equal(await page.locator('[data-testid=work-show-tab]:has-text("icon-a.png")').count(), 0, '그림은 옆 칸에 또 쌓지 않는다')
  await shotRun.locator('[data-testid=turn-show]').last().scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '43e7-agent-shots.png') })
  // 윈도우 CI는 터미널을 연 채로 대화가 보이는 높이가 그림의 절반도 안 돼, 가운데를 누르는 click은 가려진다
  await shotRun.locator('[data-testid=turn-shot]').first().dispatchEvent('click')
  await page.waitForSelector('[data-testid=show-lightbox]:has-text("icon-a.png · 1/3") img')
  await page.keyboard.press('ArrowRight')
  await page.waitForSelector('[data-testid=show-lightbox]:has-text("icon-b.png · 2/3") img')
  await page.screenshot({ path: join(shots, '43e7-agent-shot-big.png') })
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=show-lightbox]', { state: 'detached' })
  // 미리보기 탭의 오른쪽 클릭 메뉴: 다른 탭 닫기, 오른쪽 탭 닫기(맨 끝 탭에서는 꺼짐), 모든 탭 닫기
  const showTabs = page.locator('[data-testid=work-show-tab]')
  await shotRun.locator('[data-testid=turn-show][data-kind=file]').click()
  await shotRun.locator('[data-testid=turn-show][data-kind=markdown]').click()
  await until('미리보기 탭 둘 이상', async () => (await showTabs.count()) >= 2)
  await showTabs.last().click({ button: 'right' })
  await page.waitForSelector('[data-testid=work-show-tab-menu]')
  assert.equal(await page.isDisabled('[data-testid=work-show-close-right]'), true, '맨 끝 탭에는 오른쪽 탭이 없다')
  await page.screenshot({ path: join(shots, '43e8-work-show-tab-menu.png') })
  await page.mouse.click(5, 5)
  await page.waitForSelector('[data-testid=work-show-tab-menu]', { state: 'detached' })
  const keep = await showTabs.first().innerText()
  await showTabs.first().click({ button: 'right' })
  await page.click('[data-testid=work-show-close-others]')
  await until('다른 탭을 닫고 하나 남음', async () => (await showTabs.count()) === 1)
  assert.equal(await showTabs.first().innerText(), keep, '누른 탭이 남는다')
  await shotRun.locator('[data-testid=turn-show][data-kind=file]').click()
  await until('탭 둘', async () => (await showTabs.count()) === 2)
  await showTabs.first().click({ button: 'right' })
  await page.click('[data-testid=work-show-close-all]')
  await until('모두 닫힘', async () => (await showTabs.count()) === 0)
  await shotRun.locator('[data-testid=turn-show][data-kind=markdown]').click()
  await page.waitForSelector('[data-testid=work-show-markdown]:has-text("e2e-shots-table")')
  await page.click('[data-testid=work-show-tab-close]')

  // 대화마다 AI 고르기: 시작한 대화의 것은 이름만 보이고, 새 대화에서 Codex를 고르면 그 대화는 Codex로 이어진다
  // 이름은 대화의 제목 줄에 모델과 함께 보이고, 입력 칸의 너비를 차지하지 않는다
  await page.waitForSelector('[data-testid=agent-conv-head] [data-testid=agent-name][data-agent=claude]:has-text("Claude · Opus 5.5")')
  assert.equal(await page.locator('.agent-ask-actions [data-testid=agent-name]').count(), 0)
  // 이름을 누르면 이 대화의 모델을 고른다: 고른 이름이 바로 보이고, 다음 말부터 그 모델로 답한다
  await page.click('[data-testid=agent-name]')
  await page.waitForSelector('[data-testid=agent-model-default][aria-checked=true]:has-text("Opus 5.5")')
  await page.waitForSelector('[data-testid=agent-model][data-model=haiku]:has-text("Haiku 5.5")')
  await page.screenshot({ path: join(shots, '43e7-agent-model.png') })
  await page.click('[data-testid=agent-model][data-model=sonnet]')
  await page.waitForSelector('[data-testid=agent-name]:has-text("Claude · Sonnet 5.5")')
  await page.fill('[data-testid=agent-ask-input]', 'e2e-todos 모델을 바꾸고')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-run][data-state=done]:has-text("e2e-todos 모델을 바꾸고")')
  const ran = (await value<{ runs: { model?: string }[]; model?: { id?: string } }>(page, 'agent.thread', { project: 'default' }))!
  assert.equal(ran.runs.at(-1)!.model, 'claude-sonnet-5-5', '고른 모델로 돈다')
  await page.click('[data-testid=agent-name]')
  await page.click('[data-testid=agent-model-default]')
  await page.waitForSelector('[data-testid=agent-name]:text-is("Claude")')
  const beforeCodex = (await value<{ id: string; current: boolean }[]>(page, 'agent.threads')).find((x) => x.current)!
  await page.click('[data-testid=agent-conv-new]')
  // 설정의 AI가 기본이다. 골라 두고 다시 새 대화를 시작하면 설정의 것으로 돌아온다
  await page.waitForSelector('[data-testid=work-hero] [data-testid=agent-kind-claude][aria-checked=true]')
  await page.click('[data-testid=agent-kind-codex]')
  await page.waitForSelector('[data-testid=agent-picker][data-agent=codex]')
  await page.screenshot({ path: join(shots, '43e7-agent-picker.png') })
  await value(page, 'agent.newThread', { project: 'default' })
  await page.waitForSelector('[data-testid=agent-picker][data-agent=claude]')
  await page.click('[data-testid=agent-kind-codex]')
  await page.waitForSelector('[data-testid=agent-picker][data-agent=codex]')
  await page.fill('[data-testid=agent-ask-input]', 'e2e-codex-first 안녕')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("e2e-codex-answer mode=exec resume=none")')
  await page.waitForSelector('[data-testid=agent-name][data-agent=codex]')
  assert.equal(await page.locator('[data-testid=agent-picker]').count(), 0, '시작한 대화에서는 고르지 못한다')
  await page.fill('[data-testid=agent-ask-input]', '이어서')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("e2e-codex-answer mode=exec resume=e2e-codex-sess")')
  await page.waitForSelector('[data-testid=thread-agent]:has-text("Codex")')
  await page.screenshot({ path: join(shots, '43e8-agent-codex-thread.png') })
  await page.click('[data-testid=agent-conv-new]')
  await page.waitForSelector('[data-testid=agent-picker][data-agent=claude]')
  // 뒤 단계는 앞의 대화에서 이어 간다
  const codexThread = (await value<{ id: string; project: string; agent?: string }[]>(page, 'agent.threads')).find((x) => x.agent === 'codex')!
  await value(page, 'agent.openThread', { project: codexThread.project, id: beforeCodex.id })
  await value(page, 'agent.removeThread', { project: codexThread.project, id: codexThread.id })
  await page.waitForSelector('[data-testid=agent-name][data-agent=claude]')

  // 작업 탭 대화의 AI가 보여 준 것(ui_show)은 화면을 옮기지 않고 오른쪽 칸에 탭으로 쌓인다. 그 화면으로는 단추를 눌러야 간다
  await page.fill('[data-testid=agent-ask-input]', `e2e-uishow ${undoNote.id} 보여 줘`)
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("e2e-uishown")')
  await page.waitForSelector('[data-testid=work-today][data-shown=shows] [data-testid=work-shows]')
  assert.equal(await page.getAttribute('[data-testid=tab-work]', 'aria-selected'), 'true', '작업 탭에 머문다')
  assert.equal(await page.locator('[data-testid=show-panel]').count(), 0, '터미널용 칸이 아니라 작업 탭 오른쪽 칸')
  await until('탭 둘', async () => (await page.locator('[data-testid=work-show-tab]').count()) === 2)
  // 새 것(마크다운)이 먼저 보인다
  await page.waitForSelector('[data-testid=work-show-body][data-kind=markdown] td:has-text("uishow")')
  await page.screenshot({ path: join(shots, '43f-work-shows.png') })
  // 노트 탭: 노트를 그 자리에서 읽어 보인다
  await page.click('[data-testid=work-show-tab]:has-text("e2e 되돌리기")')
  await page.waitForSelector('[data-testid=work-show-note]:has-text("first line")')
  // 전체 화면: 켜면 창을 덮고, Esc로 끄면 원래 자리 그대로
  await page.click('[data-testid=work-show-full]')
  await page.waitForSelector('[data-testid=work-shows].full-view [data-testid=work-show-note]:has-text("first line")')
  await page.screenshot({ path: join(shots, '43f2-work-show-full.png') })
  // 왼쪽 아이콘 줄이 전체 화면 칸을 가리지 않는다: 왼쪽 위 구석에 보이는 것이 그 칸이다
  assert.equal(await page.evaluate(() => !!document.elementFromPoint(20, 120)?.closest('.full-view')), true, '왼쪽 메뉴가 전체 화면 위로 보이지 않는다')
  // 긴 내용은 전체 화면 안에서 스크롤해 끝까지 볼 수 있다: 본문이 창 안에 들어오고, 넘치는 것은 본문이 스크롤한다
  const fullBody = await page.evaluate(() => {
    const b = document.querySelector<HTMLElement>('[data-testid=work-shows].full-view [data-testid=work-show-body]')!
    b.insertAdjacentHTML('beforeend', '<div data-e2e-tall style="height:3000px"></div>')
    b.scrollTop = 99999
    const r = { bottom: b.getBoundingClientRect().bottom, inner: innerHeight, scrolled: b.scrollTop }
    b.querySelector('[data-e2e-tall]')!.remove()
    return r
  })
  assert.ok(fullBody.bottom <= fullBody.inner + 1 && fullBody.scrolled > 0, `전체 화면 본문이 스크롤된다 ${JSON.stringify(fullBody)}`)
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=work-shows]:not(.full-view) [data-testid=work-show-note]')
  // 노트 탭에서 보기: 복사하지 않고 그 노트를 노트 탭에 연다
  const notesBefore = (await value<unknown[]>(page, 'note.list')).length
  await page.click('[data-testid=work-show-in-notes]')
  await until('노트 탭으로', async () => (await page.getAttribute('[data-testid=tab-notes]', 'aria-selected')) === 'true')
  await page.waitForSelector('[data-testid=note-tabs] .doc-tab.on:has-text("e2e 되돌리기")')
  assert.equal((await value<unknown[]>(page, 'note.list')).length, notesBefore, '노트를 새로 만들지 않는다')
  // 노트도 전체 화면으로 보고 끈다
  await page.click('[data-testid=note-full]')
  await page.waitForSelector('[data-testid=notes-area].full-view')
  assert.equal(await page.evaluate(() => !!document.elementFromPoint(20, 120)?.closest('.full-view')), true, '노트 전체 화면도 왼쪽 메뉴에 가리지 않는다')
  await page.screenshot({ path: join(shots, '43f3-note-full.png') })
  await page.click('[data-testid=note-full]')
  await page.waitForSelector('[data-testid=notes-area]:not(.full-view)')
  // 파일 탭에서 보기: 파일 탭이 그 노트 파일이 든 폴더로 가서 그 파일을 고른다
  await page.click('[data-testid=note-in-files]')
  await page.waitForSelector('[data-testid=tab-files][aria-selected=true]')
  await page.waitForSelector('[data-testid=file-row][aria-selected=true]:has-text("e2e 되돌리기")')
  await page.screenshot({ path: join(shots, '43f4-note-in-files.png') })
  // 노트 파일의 미리보기: 더 보기 메뉴에 "노트 탭에서 보기"가 있다. Esc로 닫는다
  await page.click('[data-testid=files-preview-pane] [data-testid=file-more]')
  await page.waitForSelector('[data-testid=file-more-menu] [data-testid=file-in-notes]')
  await page.screenshot({ path: join(shots, '43f5-note-file-more.png') })
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=file-more-menu]', { state: 'detached' })
  await goTab(page, 'work')
  // 닫으면 하나 남고, 다 닫으면 아이콘도 없어진다
  await page.click('[data-testid=work-show-tab]:has-text("e2e 정리") >> xpath=.. >> [data-testid=work-show-tab-close]')
  await until('하나 남음', async () => (await page.locator('[data-testid=work-show-tab]').count()) === 1)
  await page.click('[data-testid=work-show-tab-close]')
  await page.waitForSelector('[data-testid=work-side-shows]', { state: 'detached' })
  // AI 답의 노트 링크: 그냥 누르면 오른쪽 칸에 띄우고(작업 탭에 머문다), ⌘/Ctrl+클릭이면 노트 탭에서 연다
  const answerLink = page.locator('[data-testid=agent-conv] [data-testid=agent-answer] a:has-text("e2e-link")').last()
  await answerLink.click()
  await page.waitForSelector('[data-testid=work-shows] [data-testid=work-show-note]:has-text("first line")')
  assert.equal(await page.getAttribute('[data-testid=tab-work]', 'aria-selected'), 'true', '그냥 누르면 작업 탭에 머문다')
  await answerLink.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  await until('⌘/Ctrl+클릭은 노트 탭으로', async () => (await page.getAttribute('[data-testid=tab-notes]', 'aria-selected')) === 'true')
  await goTab(page, 'work')
  await page.click('[data-testid=work-show-tab-close]')
  await page.waitForSelector('[data-testid=work-side-shows]', { state: 'detached' })

  // 아티팩트: 대화의 AI가 만들면 오른쪽 칸에서 돌고, 고치면 새 판이 된다. 차례 아래 칩과 모아 보기에서 다시 연다
  await page.fill('[data-testid=agent-ask-input]', 'e2e-artifact 페이지 만들어 줘')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("e2e-made")')
  await page.waitForSelector('[data-testid=work-shows] [data-testid=artifact][data-kind=html][data-version="1"]')
  const art = page.frameLocator('[data-testid=work-shows] [data-testid=artifact-frame]')
  await art.locator('h1:has-text("e2e-page-one")').waitFor()
  await page.waitForSelector('[data-testid=work-shows] [data-testid=artifact-frame][data-state=ready]')
  // 안의 스크립트는 돌지만(단추, localStorage 흉내) 인터넷에는 닿지 못한다
  await art.locator('#b').click()
  await art.locator('#b').click()
  await art.locator('#b:has-text("count 2")').waitFor()
  assert.deepEqual(
    await art.locator('body').evaluate((b) => ({ ...b.dataset })),
    { kept: '2', rtc: 'undefined', blocked: 'connect-src' },
    '저장 공간 흉내와 바깥 요청 막힘',
  )
  // 바깥 링크는 주소를 보여 주고 묻는다
  const askedLink = new Promise<string>((done) => page.once('dialog', (d) => (done(d.message()), void d.dismiss())))
  await art.locator('a').click()
  assert.match(await askedLink, /https:\/\/example\.com\/e2e/)
  await page.screenshot({ path: join(shots, '43f6-artifact.png') })
  const artMade = (await value<{ id: string; thread?: string; project: string }[]>(page, 'artifact.list'))[0]
  await page.fill('[data-testid=agent-ask-input]', `e2e-artupdate ${artMade.id}`)
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=work-shows] [data-testid=artifact][data-version="2"]')
  await art.locator('h1:has-text("e2e-page-two")').waitFor()
  // 앞 판 보기 → 되돌리면 그 내용으로 새 판
  await page.click('[data-testid=artifact-prev]')
  await art.locator('h1:has-text("e2e-page-one")').waitFor()
  await page.click('[data-testid=artifact-restore]')
  await page.waitForSelector('[data-testid=artifact][data-version="3"]')
  await art.locator('h1:has-text("e2e-page-one")').waitFor()
  await page.click('[data-testid=artifact-source]')
  await page.waitForSelector('[data-testid=artifact-text]:has-text("e2e-page-one")')
  await page.click('[data-testid=artifact-source]')
  await page.click('[data-testid=artifact-rename]')
  await page.fill('[data-testid=artifact-title-input]', 'e2e 새 이름')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid=artifact-title]:has-text("e2e 새 이름")')
  // 닫고, 차례 아래의 칩으로 다시 연다
  await page.click('[data-testid=work-show-tab-close]')
  await page.waitForSelector('[data-testid=work-side-shows]', { state: 'detached' })
  await page.locator('[data-testid=agent-run]:has-text("e2e-made") [data-testid=turn-artifact]:has-text("e2e 새 이름")').click()
  await art.locator('h1:has-text("e2e-page-one")').waitFor()
  await page.click('[data-testid=work-show-tab-close]')
  // 모아 보기: 찾기, 열기, 만든 대화로 가기
  await page.click('[data-testid=artifacts-toggle]')
  await page.waitForSelector('[data-testid=artifact-gallery] [data-testid=artifact-card]:has-text("e2e 새 이름")')
  await page.screenshot({ path: join(shots, '43f7-artifact-gallery.png') })
  await page.fill('[data-testid=artifact-search]', '없는이름')
  await page.waitForSelector('[data-testid=artifact-empty]')
  await page.fill('[data-testid=artifact-search]', '새 이')
  await page.click('[data-testid=artifact-card]')
  await art.locator('h1:has-text("e2e-page-one")').waitFor()
  await page.click('[data-testid=work-show-tab-close]')
  await page.click('[data-testid=artifact-thread]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("e2e-made")')

  // 사용 한도에 닿으면 그 차례가 카드로: 풀리는 시각, 자동 계속 체크, 오른쪽 아래 다시 시도. 다시 시도하면 같은 말을 같은 대화에 다시 보낸다
  await page.fill('[data-testid=agent-ask-input]', 'e2e-limit 해 줘')
  await page.click('[data-testid=agent-ask-send]')
  await page.waitForSelector('[data-testid=agent-limit-card]')
  assert.ok(((await page.textContent('[data-testid=agent-limit-when]')) ?? '').includes('풀립니다'), '풀리는 시각이 보인다')
  await page.click('[data-testid=agent-limit-auto]')
  await until('자동 계속 켬', async () => await page.isChecked('[data-testid=agent-limit-auto]'))
  await page.locator('[data-testid=agent-limit-card]').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, '43g-limit-card.png') })
  await page.click('[data-testid=agent-limit-auto]')
  await until('자동 계속 끔', async () => !(await page.isChecked('[data-testid=agent-limit-auto]')))
  await page.click('[data-testid=agent-limit-retry]')
  await page.waitForSelector('[data-testid=agent-limit-retried]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-answer]:has-text("e2e-limit-ok")')
  assert.equal(await page.locator('[data-testid=agent-conv] [data-testid=agent-turn-ask]:has-text("e2e-limit 해 줘")').count(), 2, '같은 말이 같은 대화에 다시 갔다')
  // AI 기록에서도 같은 건이 되돌림으로 보인다. 되돌리기와 예약은 AI의 도구가 아니다
  await page.click('[data-testid=agent-history-toggle]')
  await page.waitForSelector('[data-testid=ai-history-item]:has(.ai-change-done)')
  await page.click('[data-testid=agent-history-toggle]')
  assert.ok(!(await invokeOn(page, 'ai.undoChange', { id: '0123456789ab' })).ok, '없는 건은 되돌리지 못한다')
  await value(page, 'note.delete', { id: undoNote.id })

  // 예약: 맡길 글과 때를 적어 두면 앱이 그때 맡긴다. 지금 돌리면 그 예약의 대화에 결과가 남는다
  await page.click('[data-testid=agent-schedules-toggle]')
  await page.waitForSelector('[data-testid=sched-empty]')
  await page.click('[data-testid=sched-new]')
  await page.fill('[data-testid=sched-name]', '아침 정리')
  await page.fill('[data-testid=sched-prompt]', 'e2e-schedule 오늘 일정을 정리해 줘')
  assert.equal(await page.inputValue('[data-testid=sched-at]'), '09:00')
  await page.click('[data-testid=sched-day-1]')
  await page.click('[data-testid=sched-day-3]')
  await page.screenshot({ path: join(shots, '43e-schedule-form.png') })
  await page.click('[data-testid=sched-save]')
  await page.waitForSelector('[data-testid=sched-item]:has-text("아침 정리")')
  assert.match((await page.textContent('[data-testid=sched-when]'))!, /^월·수 09:00 · 다음 /)
  const [sched] = await value<{ id: string; enabled: boolean; next?: number; when: { kind: string; days: number[] } }[]>(page, 'agent.schedules')
  assert.deepEqual(sched.when, { kind: 'time', at: '09:00', days: [1, 3] })
  assert.ok(sched.next && sched.next > Date.now(), '다음 때가 앞에 있다')
  await page.screenshot({ path: join(shots, '43f-schedules.png') })
  await page.click('[data-testid=sched-run]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-turn-ask]:has-text("⏰ 아침 정리")', { timeout: 20_000 })
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-run]:has-text("⏰ 아침 정리") [data-testid=agent-answer]:has-text("e2e-answer")', { timeout: 20_000 })
  await page.screenshot({ path: join(shots, '43g-schedule-result.png') })
  // 끄면 흐리게 보이고 다음 때가 없다. 예약 파일은 잠겨 있어 글이 그대로 보이지 않는다
  await page.click('[data-testid=agent-schedules-toggle]')
  await page.waitForSelector('[data-testid=sched-item] [data-testid=sched-open]')
  await page.click('[data-testid=sched-toggle]')
  await until('예약이 꺼짐', async () => (await value<{ enabled: boolean; next?: number }[]>(page, 'agent.schedules')).every((x) => !x.enabled && x.next === undefined))
  await page.waitForSelector('[data-testid=sched-item].off')
  page.once('dialog', (d) => void d.accept())
  await page.click('[data-testid=sched-remove]')
  await page.waitForSelector('[data-testid=sched-empty]')
  // 한 번만 돌기: 켜면 요일 대신 날짜를 고른다. 지난 때는 저장할 수 없고, 저장하면 "한 번"이라고 보인다
  await page.click('[data-testid=sched-new]')
  await page.fill('[data-testid=sched-name]', '한 번 확인')
  await page.fill('[data-testid=sched-prompt]', 'e2e-schedule 한 번만')
  assert.equal(await page.locator('[data-testid=sched-date]').count(), 0)
  await page.check('[data-testid=sched-once]')
  await page.waitForSelector('[data-testid=sched-date]')
  assert.equal(await page.isVisible('[data-testid=sched-day-1]'), false, '한 번만이면 요일은 고르지 않는다')
  assert.match(await page.inputValue('[data-testid=sched-date]'), /^\d{4}-\d\d-\d\d$/, '날짜가 미리 들어 있다')
  await page.fill('[data-testid=sched-date]', '2020-01-01')
  await page.waitForSelector('[data-testid=sched-past]')
  assert.equal(await page.isDisabled('[data-testid=sched-save]'), true, '지난 때로는 저장할 수 없다')
  const onceDay = new Date(Date.now() + 3 * 86_400_000)
  const onceDate = `${onceDay.getFullYear()}-${String(onceDay.getMonth() + 1).padStart(2, '0')}-${String(onceDay.getDate()).padStart(2, '0')}`
  await page.fill('[data-testid=sched-date]', onceDate)
  await page.waitForSelector('[data-testid=sched-past]', { state: 'detached' })
  await page.screenshot({ path: join(shots, '43h-schedule-once.png') })
  await page.click('[data-testid=sched-save]')
  await page.waitForSelector('[data-testid=sched-item]:has-text("한 번 확인")')
  assert.match((await page.textContent('[data-testid=sched-when]'))!, new RegExp(`^${onceDay.getMonth() + 1}/${onceDay.getDate()} 09:00에 한 번 · 다음 `))
  const [onceSched] = await value<{ once?: boolean; when: { date?: string; days: number[] } }[]>(page, 'agent.schedules')
  assert.deepEqual([onceSched.once, onceSched.when.date, onceSched.when.days], [true, onceDate, []])
  // 지금 돌리기는 한 번으로 세지 않는다: 돌린 뒤에도 켜져 있다
  await page.click('[data-testid=sched-run]')
  await page.waitForSelector('[data-testid=agent-conv] [data-testid=agent-run]:has-text("⏰ 한 번 확인") [data-testid=agent-answer]:has-text("e2e-answer")', { timeout: 20_000 })
  assert.equal((await value<{ enabled: boolean }[]>(page, 'agent.schedules'))[0].enabled, true)
  await page.click('[data-testid=agent-schedules-toggle]')
  page.once('dialog', (d) => void d.accept())
  await page.click('[data-testid=sched-remove]')
  await page.waitForSelector('[data-testid=sched-empty]')
  // 매달 예약: 마지막 날(주말이면 앞 금요일), 요청 내용에 #으로 노트를 붙인다. 붙인 것은 예약에 저장된다
  await page.click('[data-testid=sched-new]')
  await page.fill('[data-testid=sched-name]', '월간 보고')
  await page.fill('[data-testid=sched-prompt]', '지난달 보고서를 써 줘 ')
  await page.focus('[data-testid=sched-prompt]')
  await page.keyboard.press('#')
  await page.waitForSelector('[data-testid=sched-form] [data-testid=tag-picker]')
  await page.fill('[data-testid=tag-input]', dragNote.title)
  await page.locator(`[data-testid=tag-hit]:has-text("${dragNote.title}")`).first().click()
  await page.waitForSelector(`[data-testid=sched-ref]:has-text("${dragNote.title}")`)
  assert.equal(await page.inputValue('[data-testid=sched-prompt]'), '지난달 보고서를 써 줘 ', '#은 글에 남지 않고 칩이 된다')
  await page.selectOption('[data-testid=sched-repeat]', 'month')
  assert.equal(await page.isVisible('[data-testid=sched-day-1]'), false, '매달이면 요일 단추는 숨는다')
  await page.selectOption('[data-testid=sched-mday]', '-1')
  await page.check('[data-testid=sched-workday]')
  await page.fill('[data-testid=sched-at]', '18:00')
  await page.screenshot({ path: join(shots, '43e2-schedule-monthly.png') })
  await page.click('[data-testid=sched-save]')
  await page.waitForSelector('[data-testid=sched-item]:has-text("월간 보고")')
  assert.match((await page.textContent('[data-testid=sched-when]'))!, /^매달 마지막 날\(주말이면 그 앞 금요일\) 18:00 · 다음 /)
  const monthly = (await value<{ refs?: { title: string }[]; when: unknown }[]>(page, 'agent.schedules'))[0]
  assert.deepEqual(monthly.when, { kind: 'time', at: '18:00', days: [], month: { day: -1, workday: true } })
  assert.equal(monthly.refs?.[0]?.title, dragNote.title)
  page.once('dialog', (d) => void d.accept())
  await page.click('[data-testid=sched-remove]')
  await page.waitForSelector('[data-testid=sched-empty]')
  // 정한 간격마다: 간격·시간대·요일·모드. 한 번만은 없고, 시간대가 거꾸로면 저장할 수 없다. 줄에 고른 모드가 보인다
  await page.click('[data-testid=sched-new]')
  await page.fill('[data-testid=sched-name]', '접수 확인')
  await page.fill('[data-testid=sched-prompt]', 'e2e-schedule 새 접수 건을 정리해 줘')
  await page.selectOption('[data-testid=sched-kind]', 'every')
  await page.waitForSelector('[data-testid=sched-every]')
  assert.equal(await page.locator('[data-testid=sched-once]').count(), 0, '간격 예약에는 한 번만이 없다')
  await page.selectOption('[data-testid=sched-minutes]', '30')
  await page.check('[data-testid=sched-window]')
  await page.fill('[data-testid=sched-from]', '18:00')
  await page.fill('[data-testid=sched-to]', '09:00')
  await page.waitForSelector('[data-testid=sched-bad-window]')
  assert.equal(await page.isDisabled('[data-testid=sched-save]'), true, '거꾸로 된 시간대는 저장할 수 없다')
  await page.fill('[data-testid=sched-from]', '09:00')
  await page.fill('[data-testid=sched-to]', '18:00')
  await page.waitForSelector('[data-testid=sched-bad-window]', { state: 'detached' })
  for (const d of [1, 2, 3, 4, 5]) await page.click(`[data-testid=sched-every] [data-testid=sched-day-${d}]`)
  await page.selectOption('[data-testid=sched-mode]', 'bypass')
  await page.screenshot({ path: join(shots, '43e3-schedule-every.png') })
  await page.click('[data-testid=sched-save]')
  await page.waitForSelector('[data-testid=sched-item]:has-text("접수 확인") [data-testid=sched-mode-chip]:has-text("묻지 않고")')
  assert.match((await page.textContent('[data-testid=sched-when]'))!, /^30분마다 · 09:00–18:00 · 월·화·수·목·금 · 다음 /)
  const every = (await value<{ when: unknown; mode?: string; once?: boolean }[]>(page, 'agent.schedules'))[0]
  assert.deepEqual(every.when, { kind: 'every', minutes: 30, from: '09:00', to: '18:00', days: [1, 2, 3, 4, 5] })
  assert.equal(every.mode, 'bypass')
  await page.screenshot({ path: join(shots, '43e4-schedule-every-list.png') })
  // 일정 알림 예약으로 바꾸면 모드를 고르지 않는다
  await page.click('[data-testid=sched-edit]')
  await page.selectOption('[data-testid=sched-kind]', 'event')
  assert.equal(await page.locator('[data-testid=sched-mode]').count(), 0, '일정 알림 예약에는 모드가 없다')
  await page.click('[data-testid=sched-cancel]')
  page.once('dialog', (d) => void d.accept())
  await page.click('[data-testid=sched-remove]')
  await page.waitForSelector('[data-testid=sched-empty]')
  await page.click('[data-testid=agent-schedules-toggle]')
  for (const r of await value<{ id: string }[]>(page, 'agent.runs')) await value(page, 'agent.remove', { id: r.id })
  await value(page, 'settings.set', { agentCommand: 'claude' })

  // 노트의 코드 블록: 끌어서 고른 것이 보이고(줄 배경이 비친다), 종류(언어)를 고르면 울타리에 적히고 문법 색이 입혀지며, 복사 단추로 코드만 복사한다
  const codeNote = await value<{ id: string }>(page, 'note.create', { title: 'e2e 코드 블록', content: '# e2e 코드 블록\n\n```\nSELECT name FROM users WHERE id = 1;\n-- comment line\n```\n\n끝\n' })
  await goTab(page, 'notes')
  await page.locator('[data-testid=note-tree-item]:has-text("e2e 코드 블록")').first().click()
  await page.waitForSelector('.cm-content .cm-md-code-first .cm-md-codebar select')
  assert.equal(await page.locator('.cm-content .cm-line.cm-md-code').count(), 4, '울타리 두 줄과 코드 두 줄')
  const codeBg = await page.locator('.cm-content .cm-line.cm-md-code').nth(1).evaluate((el) => getComputedStyle(el).backgroundColor)
  assert.match(codeBg, /^rgba\(.*, 0\.\d+\)$/, `코드 줄의 배경은 비치는 색이다(${codeBg})`)
  assert.equal(await page.inputValue('.cm-md-codebar select'), '')
  assert.equal(await page.locator('.cm-md-code .tok-keyword').count(), 0, '종류를 정하기 전에는 색이 없다')
  await page.selectOption('.cm-md-codebar select', 'sql')
  await until('종류가 울타리에 적힘', async () => (await value<{ content: string }>(page, 'note.read', { id: codeNote.id })).content.includes('```sql\nSELECT'))
  await page.waitForSelector('.cm-md-code .tok-keyword:has-text("SELECT")')
  await page.waitForSelector('.cm-md-code .tok-comment:has-text("-- comment line")')
  assert.equal(await page.inputValue('.cm-md-codebar select'), 'sql')
  // 코드 줄 위에서 끌면 그 글자가 골라지고, 고른 표시가 그려진다
  const codeLine = (await page.locator('.cm-content .cm-line.cm-md-code').nth(1).boundingBox())!
  await page.mouse.move(codeLine.x + 30, codeLine.y + codeLine.height / 2)
  await page.mouse.down()
  await page.mouse.move(codeLine.x + 200, codeLine.y + codeLine.height / 2, { steps: 6 })
  await page.mouse.up()
  const dragged = await page.evaluate(() => window.getSelection()?.toString() ?? '')
  assert.ok(dragged.length >= 5 && 'SELECT name FROM users WHERE id = 1;'.includes(dragged), `끌어서 고른 글: ${dragged}`)
  assert.ok((await page.locator('.cm-selectionLayer .cm-selectionBackground').count()) > 0, '고른 표시가 그려진다')
  await page.screenshot({ path: join(shots, '44a-code-block.png') })
  // 복사 단추: 울타리를 뺀 코드만. 클립보드에 글자만 있거나 비어 있을 때만 확인하고, 끝나면 원래 글자로 되돌린다
  const clipBefore = await app.evaluate(({ clipboard }) => ({ formats: clipboard.availableFormats(), text: clipboard.readText() }))
  if (clipBefore.formats.every((f) => f.startsWith('text/'))) {
    await page.click('.cm-md-codecopy')
    // 윈도우 클립보드는 줄바꿈을 \r\n으로 담는다
    await until('코드가 복사됨', async () => (await app.evaluate(({ clipboard }) => clipboard.readText())).replace(/\r\n/g, '\n') === 'SELECT name FROM users WHERE id = 1;\n-- comment line')
    await app.evaluate(({ clipboard }, text) => (text ? clipboard.writeText(text) : clipboard.clear()), clipBefore.text)
  } else console.log('· (건너뜀) 코드 복사: 클립보드에 글자가 아닌 내용이 있어 건드리지 않음')
  await value(page, 'note.delete', { id: codeNote.id })
  await goTab(page, 'calendar')
  // 빠른 메모 창: 단축키(시험에서는 꺼 둠) 대신 설정 창의 열기 단추로 띄운다. 할 일로 넣고, 일정으로 고르면 앱 창의 추가 폼이 그 제목으로 열린다
  await page.click('[data-testid=app-settings]')
  assert.equal(await page.textContent('[data-testid=settings-quick-key]'), '단축키 없음', '시험 환경이 단축키를 껐다')
  // 빠른 메모 단축키도 단축키 칸에 있고, 실행 환경이 정해 두었으면 바꾸지 못한다
  await page.click('[data-testid=settings-quick-keys]')
  assert.ok(await page.locator('[data-testid="shortcut-key-quick.open"]').isDisabled())
  await page.click('[data-testid=settings-tab-general]')
  await page.click('[data-testid=settings-quick-open]')
  const qp = await smallWindowOf(app, 'quick')
  await qp.waitForSelector('[data-testid=quick-input]')
  // 작은 창의 아이콘 단추도 마우스를 올리면 무슨 단추인지 보인다
  await qp.hover('[data-testid=quick-note]')
  await qp.waitForSelector('[data-testid=tooltip]:has-text("새 노트")')
  await qp.mouse.move(0, 0)
  await page.keyboard.press('Escape')
  await qp.fill('[data-testid=quick-input]', '빠른 메모 할 일\n자세한 내용')
  await qp.screenshot({ path: join(shots, '9q-quick.png') })
  await qp.press('[data-testid=quick-input]', 'Enter')
  const quickTask = await until('빠른 메모로 만든 할 일', async () => {
    const r = await invokeOn<{ tasks: { id: string; title: string; notes?: string }[] }>(page, 'tasks.list', {})
    return r.ok && r.value.tasks.find((x) => x.title === '빠른 메모 할 일')
  })
  assert.equal(quickTask.notes, '자세한 내용')
  await page.waitForSelector('[data-testid=tasks] [data-testid=task]:has-text("빠른 메모 할 일")')
  assert.ok((await invokeOn(page, 'tasks.delete', { source: 'local', id: quickTask.id })).ok)
  await until('빠른 메모 창이 숨음', async () => !(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible() && w.getSize()[1] < 300))))
  // 다시 띄우면 적던 칸이 비어 있다. 일정으로 고르면 앱 창으로 넘어간다
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-quick-open]')
  await until('빈 칸', async () => (await qp.inputValue('[data-testid=quick-input]')) === '' && qp.isVisible('[data-testid=quick-input]'))
  await page.keyboard.press('Escape')
  await qp.click('[data-testid=quick-event]')
  await qp.fill('[data-testid=quick-input]', '빠른 메모 일정')
  await qp.press('[data-testid=quick-input]', 'Enter')
  await page.waitForSelector('[data-testid=cal-form]')
  assert.equal(await page.inputValue('[data-testid=cal-form-title]'), '빠른 메모 일정')
  await page.click('[data-testid=cal-form] button:has-text("취소")')
  // 마지막으로 고른 곳(일정)을 기억한다. Esc로 닫는다
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-quick-open]')
  await until('고른 곳 기억', async () => (await qp.getAttribute('[data-testid=quick-event]', 'aria-checked')) === 'true')
  await qp.press('[data-testid=quick-input]', 'Escape')
  await until('Esc로 숨음', async () => !(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible() && w.getSize()[1] < 300))))
  await page.keyboard.press('Escape')

  // 빠른 메모 창의 일정: 첫 줄에 날짜·시각이 있으면 앱 창을 거치지 않고 내 일정에 바로 넣는다
  const dayAt = (plus: number, h = 0, m = 0) => {
    const d = new Date()
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + plus, h, m)
  }
  const localEvent = async (title: string) =>
    (await value<{ events: { source: string; id: string; title: string; start: string; end?: string; allDay: boolean }[] }>(page, 'calendar.events', { from: dayAt(-1).toISOString(), to: dayAt(14).toISOString() })).events.find((e) => e.source === 'local' && e.title === title)
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-quick-open]')
  await until('빈 칸(일정)', async () => (await qp.inputValue('[data-testid=quick-input]')) === '' && qp.isVisible('[data-testid=quick-input]'))
  await page.keyboard.press('Escape')
  await qp.fill('[data-testid=quick-input]', '내일 오후 3시 빠른 메모 회의')
  await qp.waitForSelector('[data-testid=quick-msg]:has-text("빠른 메모 회의")')
  await qp.press('[data-testid=quick-input]', 'Enter')
  await qp.waitForSelector('[data-testid=quick-msg]:has-text("일정을 넣었습니다")')
  await until('빠른 메모 일정', async () => (await localEvent('빠른 메모 회의'))?.start === dayAt(1, 15).toISOString())
  assert.equal(await page.locator('[data-testid=cal-form]').count(), 0, '앱 창의 폼은 열지 않는다')

  // 파일 찾기 창(전역 단축키 ⌘/Ctrl+Shift+F, 시험에서는 꺼 둠): 이름으로 찾고 Enter면 앱 창의 파일 보기에서 열린다
  const findItem = await app.evaluate(({ Menu }) => {
    const stack = [...Menu.getApplicationMenu()!.items]
    while (stack.length) {
      const i = stack.pop()!
      if (i.label === '파일 찾기…') return String(i.accelerator ?? '')
      if (i.submenu) stack.push(...i.submenu.items)
    }
    return ''
  })
  assert.equal(findItem, 'CmdOrCtrl+Shift+F', '메뉴에 파일 찾기 단축키가 보인다')
  await page.evaluate(() => window.krillspace.invoke('find.show', {}, 'e2e-find'))
  const fp = await smallWindowOf(app, 'find')
  await fp.waitForSelector('[data-testid=finder-input]')
  await fp.fill('[data-testid=finder-input]', '견적 ext:txt')
  await until('찾기 창에서 하나 찾음', async () => (await fp.locator('[data-testid=finder-row]').count()) === 1)
  // 작은 창의 아이콘 단추도 마우스를 올리면 무슨 단추인지 보인다
  await fp.hover('[data-testid=finder-copy]')
  await fp.waitForSelector('[data-testid=tooltip]:has-text("링크")')
  await fp.mouse.move(0, 0)
  // 맞은 글자는 칠해 보이고, 종류 단추로 좁히며, 줄에서 오른쪽 클릭하면 메뉴가 뜬다
  await fp.waitForSelector('[data-testid=finder-row] mark:has-text("견적")')
  await fp.click('[data-testid=finder-kind-image]')
  await until('그림만 고르면 txt는 빠짐', async () => (await fp.locator('[data-testid=finder-none]').count()) === 1)
  await fp.waitForSelector('[data-testid=finder-clear-filters]')
  await fp.click('[data-testid=finder-clear-filters]')
  await until('조건을 풀면 다시 하나', async () => (await fp.locator('[data-testid=finder-row]').count()) === 1)
  await fp.click('[data-testid=finder-row]', { button: 'right' })
  await fp.waitForSelector('[data-testid=finder-menu] >> text=경로 복사')
  await fp.screenshot({ path: join(shots, '20a0-file-finder-menu.png') })
  await fp.keyboard.press('Escape')
  await fp.waitForSelector('[data-testid=finder-menu]', { state: 'detached' })
  await fp.click('[data-testid=finder-help]')
  await fp.waitForSelector('[data-testid=finder-help-box]:has-text("size:")')
  await fp.click('[data-testid=finder-help]')
  await fp.screenshot({ path: join(shots, '20a-file-finder.png') })
  // 찾기 창에도 어디를 찾는지 보이고, 결과가 없으면 풀어서 알린다. "찾을 폴더 정하기"는 앱 창의 설정(파일 검색 탭)을 연다
  await fp.waitForSelector('[data-testid=finder-scope][data-tool=scan]:has-text("폴더 1곳")')
  await fp.fill('[data-testid=finder-input]', '어디에도없는이름zz')
  await fp.waitForSelector('[data-testid=finder-scope-note]:has-text("설정에서 정한 폴더 1곳에서만 찾습니다")')
  await fp.screenshot({ path: join(shots, '20a2-file-finder-scope.png') })
  await fp.click('[data-testid=finder-scope-note-settings]')
  await page.waitForSelector('[data-testid=settings-tab-files][aria-selected=true]')
  assert.ok(!(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#find'))!.isVisible())), '설정으로 가면 찾기 창은 숨는다')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  await page.evaluate(() => window.krillspace.invoke('find.show', {}, 'e2e-find2'))
  await fp.fill('[data-testid=finder-input]', '견적 ext:txt')
  await until('찾기 창에서 다시 하나', async () => (await fp.locator('[data-testid=finder-row]').count()) === 1)
  await fp.press('[data-testid=finder-input]', 'Enter')
  await page.waitForSelector('[data-testid=tab-files][aria-selected=true]')
  await page.waitForSelector('[data-testid=file-tabs] .doc-tab.on:has-text("견적 설명.txt")')
  assert.ok(!(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#find'))!.isVisible())), '열면 찾기 창은 숨는다')
  // 다시 띄워 검색 창을 비우면 방금 연 파일이 "최근에 연 파일"에 보인다
  await page.evaluate(() => window.krillspace.invoke('find.show', {}, 'e2e-find3'))
  await fp.fill('[data-testid=finder-input]', '')
  await fp.waitForSelector('[data-testid=finder-recent]:has-text("견적 설명.txt")')
  await fp.waitForSelector('[data-testid=finder-history] >> text=견적 ext:txt')
  await fp.keyboard.press('Escape')
  await goTab(page, 'calendar')
  assert.equal(await page.locator('[data-testid=tab-files]').count(), 1, '열린 파일이 있으면 파일 탭이 남는다')

  // 앱 안의 빠른 일정 추가(⌘/Ctrl+Shift+E): 어떻게 읽었는지 보이고 Enter로 넣는다
  // (evaluate 안에서는 이름 붙은 함수를 만들지 않는다: 묶는 도구가 넣는 __name이 앱 쪽에 없음)
  const quickItem = await app.evaluate(({ Menu }) => {
    const stack = [...Menu.getApplicationMenu()!.items]
    while (stack.length) {
      const i = stack.pop()!
      if (i.label === '빠른 일정 추가') return String(i.accelerator ?? '')
      if (i.submenu) stack.push(...i.submenu.items)
    }
    return ''
  })
  assert.equal(quickItem, 'CmdOrCtrl+Shift+E')
  await menu('event.quick')
  await page.fill('[data-testid=quick-event-input]', '모레 10시 반 빠른 일정 면접 1시간')
  await page.waitForSelector('[data-testid=quick-event-when]:has-text("빠른 일정 면접")')
  const whenShown = (await page.textContent('[data-testid=quick-event-when]'))!
  assert.ok(whenShown.includes('10:30') && whenShown.includes('11:30'), whenShown)
  await page.screenshot({ path: join(shots, '20b-quick-event.png') })
  await page.press('[data-testid=quick-event-input]', 'Enter')
  await page.waitForSelector('[data-testid=quick-event-dialog]', { state: 'detached' })
  await until('빠른 일정', async () => {
    const e = await localEvent('빠른 일정 면접')
    return e?.start === dayAt(2, 10, 30).toISOString() && e.end === dayAt(2, 11, 30).toISOString()
  })
  // 넣었다고 알린다: 제목과 읽은 때가 보이고, 열기를 누르면 그 일정이 열린다
  await page.waitForSelector('[data-testid=event-added]:has-text("일정을 넣었습니다"):has-text("빠른 일정 면접"):has-text("10:30")')
  await page.screenshot({ path: join(shots, '20c-quick-event-added.png') })
  await page.click('[data-testid=event-added-open]')
  await page.waitForSelector('[data-testid=cal-detail] .cal-detail-title:has-text("빠른 일정 면접")')
  await page.waitForSelector('[data-testid=event-added]', { state: 'detached' })
  // 넣지 못하면 창 안에 까닭을 보이고 적은 글은 그대로 둔다(제목이 없을 때)
  await menu('event.quick')
  await page.fill('[data-testid=quick-event-input]', '모레 3시')
  await page.press('[data-testid=quick-event-input]', 'Enter')
  await page.waitForSelector('[data-testid=quick-event-error]:has-text("제목을 입력하세요")')
  assert.equal(await page.inputValue('[data-testid=quick-event-input]'), '모레 3시')
  await page.screenshot({ path: join(shots, '20d-quick-event-error.png') })
  // 고쳐 적으면 까닭이 사라진다
  await page.fill('[data-testid=quick-event-input]', '모레 3시 고친 일정')
  await page.waitForSelector('[data-testid=quick-event-when]:has-text("고친 일정")')
  await page.press('[data-testid=quick-event-input]', 'Escape')
  await page.waitForSelector('[data-testid=quick-event-dialog]', { state: 'detached' })
  // 빠른 일정 추가 창(전역 단축키 ⌘/Ctrl+Shift+E, 시험에서는 꺼 둠): 앱이 뒤에 있어도 뜨는 작은 창. 넣으면 창 안에서 넣었다고 알리고 숨는다
  await page.evaluate(() => window.krillspace.invoke('event.show', {}, 'e2e-event'))
  const ep = await smallWindowOf(app, 'event')
  await ep.waitForSelector('[data-testid=quick-event-win] [data-testid=quick-event-input]')
  await ep.fill('[data-testid=quick-event-input]', '모레 오후 2시 작은 창 일정')
  await ep.waitForSelector('[data-testid=quick-event-when]:has-text("작은 창 일정"):has-text("오후 2:00")')
  await ep.screenshot({ path: join(shots, '20e-quick-event-window.png') })
  await ep.press('[data-testid=quick-event-input]', 'Enter')
  await ep.waitForSelector('[data-testid=quick-event-done]:has-text("일정을 넣었습니다"):has-text("작은 창 일정"):has-text("오후 2:00")')
  await ep.screenshot({ path: join(shots, '20f-quick-event-window-done.png') })
  await until('작은 창으로 넣은 일정', async () => (await localEvent('작은 창 일정'))?.start === dayAt(2, 14).toISOString())
  const eventWinShown = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#event'))!.isVisible())
  await until('넣은 뒤 작은 창이 숨음', async () => !(await eventWinShown()))
  // 다시 띄우면 빈 칸이고, ⌘/Ctrl+Enter는 앱 창의 추가 폼에 읽은 값을 채워 연다
  await page.evaluate(() => window.krillspace.invoke('event.show', {}, 'e2e-event2'))
  await until('작은 창이 다시 빈 칸으로 뜸', async () => (await eventWinShown()) && (await ep.locator('[data-testid=quick-event-input]').count()) === 1 && (await ep.inputValue('[data-testid=quick-event-input]')) === '')
  await ep.fill('[data-testid=quick-event-input]', '모레 종일 작은 창 워크숍')
  await ep.press('[data-testid=quick-event-input]', 'ControlOrMeta+Enter')
  await page.waitForSelector('[data-testid=cal-form]')
  assert.equal(await page.inputValue('[data-testid=cal-form-title]'), '작은 창 워크숍')
  assert.ok(await page.isChecked('[data-testid=cal-form-allday]'))
  await until('더 적으러 가면 작은 창이 숨음', async () => !(await eventWinShown()))
  await page.click('[data-testid=cal-form] button:has-text("취소")')
  assert.ok((await invokeOn(page, 'calendar.deleteEvent', { source: 'local', id: (await localEvent('작은 창 일정'))!.id })).ok)
  // ⌘/Ctrl+Enter는 일정 탭의 추가 폼에 읽은 값을 채워 연다
  await menu('event.quick')
  await page.fill('[data-testid=quick-event-input]', '모레 종일 빠른 워크숍')
  await page.press('[data-testid=quick-event-input]', 'ControlOrMeta+Enter')
  await page.waitForSelector('[data-testid=cal-form]')
  assert.equal(await page.inputValue('[data-testid=cal-form-title]'), '빠른 워크숍')
  assert.ok(await page.isChecked('[data-testid=cal-form-allday]'))
  const day2 = dayAt(2)
  assert.equal(await page.inputValue('[data-testid=cal-form-date]'), `${day2.getFullYear()}-${String(day2.getMonth() + 1).padStart(2, '0')}-${String(day2.getDate()).padStart(2, '0')}`)
  await page.click('[data-testid=cal-form] button:has-text("취소")')
  for (const title of ['빠른 메모 회의', '빠른 일정 면접']) assert.ok((await invokeOn(page, 'calendar.deleteEvent', { source: 'local', id: (await localEvent(title))!.id })).ok)
  const weekFrom = new Date()
  const gathered = toolText(await agent.callTool({ name: 'calendar_events', arguments: { from: weekFrom.toISOString(), to: new Date(weekFrom.getTime() + 7 * 86400000).toISOString() } }))
  assert.deepEqual(gathered.sources.map((x: { id: string; ok: boolean }) => `${x.id}:${x.ok}`), ['gcal:false', 'local:true'], 'AI도 모아 읽는다')
  // 설정 창의 일정 구역에서 출처를 숨기면 저장된다
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-calendar]')
  await page.locator('[data-testid=settings-body] [data-testid=cal-sources] input[type=checkbox]').first().uncheck()
  const calSaved = () => (existsSync(join(data, 'calendar.json')) ? (JSON.parse(readFileSync(join(data, 'calendar.json'), 'utf8')) as { sources: Record<string, { hidden?: boolean }> }).sources.gcal : undefined)
  await until('출처 숨김 저장', async () => calSaved()?.hidden === true)
  await page.locator('[data-testid=settings-body] [data-testid=cal-sources] input[type=checkbox]').first().check()
  await until('출처 다시 보임', async () => calSaved()?.hidden === undefined)
  await page.keyboard.press('Escape')
  // 끈다(뒤 단계의 도구 목록에 남지 않게)
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-plugins]')
  await gcalItem.locator('[data-testid=plugin-enable]').click()
  await until('일정 도구가 빠짐', async () => !(await agent.listTools()).tools.some((t) => t.name.startsWith('plugin_gcal')))
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=tab-plugins]', { state: 'detached' })
  await goTab(page, 'notes')

  step('일정을 업무에 붙인다: 빠른 일정 추가에서 고르고, 일정 칸에서 떼고 붙이며, 일정·마감 위젯과 가능한 회의 시간 창이 그것을 쓴다')
  const tagView = await value<{ projects: { id: string; name: string }[] }>(page, 'ai.saveProject', { name: '일정 e2e' })
  const tagProject = tagView.projects.find((x) => x.name === '일정 e2e')!.id
  await menu('event.quick')
  await page.fill('[data-testid=quick-event-input]', '모레 11시 e2e 업무 일정')
  await page.selectOption('[data-testid=quick-event-project]', tagProject)
  await page.screenshot({ path: join(shots, '20g-quick-event-project.png') })
  await page.press('[data-testid=quick-event-input]', 'Enter')
  await page.waitForSelector('[data-testid=event-added]:has-text("e2e 업무 일정")')
  await page.click('[data-testid=event-added-open]')
  await page.waitForSelector('[data-testid=cal-detail] [data-testid=cal-project]:has-text("일정 e2e")')
  const tagged = () => value<{ events: { title: string; projects?: string[] }[] }>(page, 'calendar.events', { from: dayAt(0, 0).toISOString(), to: dayAt(7, 0).toISOString(), project: tagProject })
  assert.deepEqual((await tagged()).events.map((x) => x.title), ['e2e 업무 일정'])
  assert.ok(existsSync(join(vault, '.krillspace', 'calendar-projects.json')), '붙인 것은 노트 폴더 안에 둔다')
  assert.ok(!readFileSync(join(vault, '.krillspace', 'calendar-projects.json'), 'utf8').includes('e2e 업무 일정'), '일정 제목은 적지 않는다')
  // 일정 칸에서 떼고 다시 붙인다
  await page.click('[data-testid=cal-detail] [data-testid=cal-project-remove]')
  await page.waitForSelector('[data-testid=cal-detail] [data-testid=cal-project]', { state: 'detached' })
  await until('뗐다', async () => (await tagged()).events.length === 0)
  await page.click('[data-testid=cal-detail] [data-testid=cal-project-add]')
  await page.selectOption('[data-testid=cal-project-pick]', tagProject)
  await page.waitForSelector('[data-testid=cal-detail] [data-testid=cal-project]:has-text("일정 e2e")')
  await page.screenshot({ path: join(shots, '20h-event-projects.png') })
  // 기본 제공 "일정·마감"을 켜고, 그 업무의 대화 위에 위젯을 띄운다
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-plugins]')
  const dlItem = page.locator('[data-testid=plugin-builtins] [data-testid=plugin-item]', { hasText: 'Schedule & Deadlines' })
  await dlItem.locator('[data-testid=plugin-enable]').click()
  await until('일정·마감을 켬', async () => (await value<{ id: string; active: boolean }[]>(page, 'plugin.list')).some((x) => x.id === 'deadlines' && x.active))
  await useOnDefault(page, 'deadlines')
  await page.keyboard.press('Escape')
  await value(page, 'ai.setCurrent', { project: tagProject })
  await goTab(page, 'work')
  await page.click('[data-testid=work-tab-chat]')
  await page.click('[data-testid=thread-plugins]')
  // 메뉴는 두 묶음: 쓸 플러그인(도구만 있는 일정 플러그인도)과 위젯(위젯이 있는 것만)
  if ((await value<{ id: string; active: boolean }[]>(page, 'plugin.list')).some((x) => x.id === 'gcal' && x.active)) {
    assert.equal(await page.locator('[data-testid=thread-plugins-use] [data-testid=thread-plugin-use-gcal]').count(), 1, '도구만 있는 플러그인도 대화에서 고른다')
  }
  assert.equal(await page.locator('[data-testid=thread-plugins-widgets] [data-testid=thread-plugin-widget-gcal]').count(), 0, '위젯 묶음에는 위젯이 있는 것만')
  await page.click('[data-testid=thread-plugins-widgets] [data-testid=thread-plugin-widget-deadlines]')
  await page.screenshot({ path: join(shots, '28h0-thread-plugins-menu.png') })
  await until('위젯을 업무에 기억', async () => (await value<{ projects: { id: string; widgets?: string[] }[] }>(page, 'ai.config')).projects.find((x) => x.id === tagProject)?.widgets?.includes('deadlines'))
  await page.keyboard.press('Escape')
  const dlFrame = page.frameLocator('[data-testid=thread-widgets] [data-testid=plugin-frame]')
  await dlFrame.locator('[data-testid=dl-event]:has-text("e2e 업무 일정")').waitFor()
  await dlFrame.locator('[data-testid=dl-event]:has-text("e2e 업무 일정") [data-testid=dl-flag]').click()
  await dlFrame.locator('[data-testid=dl-dday]:has-text("D-2"):has-text("e2e 업무 일정")').waitFor()
  await page.screenshot({ path: join(shots, '28h-deadlines-widget.png') })
  // 위젯은 머리 줄의 단추로 접고 편다(접으면 머리 줄만 남고, 다시 켜도 접힌 채)
  const dlWidget = page.locator('[data-testid=thread-widget][data-plugin=deadlines]')
  const bodyHeight = async () => (await dlWidget.boundingBox())!.height
  const openHeight = await bodyHeight()
  await dlWidget.locator('[data-testid=thread-widget-fold]').click()
  await page.waitForSelector('[data-testid=thread-widget][data-plugin=deadlines][data-folded=yes]')
  assert.ok((await bodyHeight()) < 40 && openHeight > 150, `접으면 머리 줄만: ${openHeight} → ${await bodyHeight()}`)
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('krillspace.work.widgetsFolded') ?? '[]')), ['deadlines'])
  await page.screenshot({ path: join(shots, '28h2-deadlines-folded.png') })
  await dlWidget.locator('[data-testid=thread-widget-fold]').click()
  await page.waitForSelector('[data-testid=thread-widget][data-plugin=deadlines][data-folded=no]')
  await dlFrame.locator('[data-testid=dl-event]:has-text("e2e 업무 일정")').waitFor()
  // 가능한 회의 시간: 고른 비는 시간을 맡기는 칸에 넣는다(보내지 않음)
  await page.click('[data-testid=agent-ask-plugins]')
  await page.click('[data-testid=composer-plugin-deadlines]')
  const ftFrame = page.frameLocator('[data-testid=plugin-dialog-composer] [data-testid=plugin-frame]')
  await ftFrame.locator('[data-testid=ft-slot]').first().waitFor()
  await ftFrame.locator('[data-testid=ft-slot]').first().check()
  await page.screenshot({ path: join(shots, '28i-free-times.png') })
  await ftFrame.locator('[data-testid=ft-insert]').click()
  await page.waitForSelector('[data-testid=plugin-dialog-composer]', { state: 'detached' })
  assert.match(await page.inputValue('[data-testid=agent-ask-input]'), /^가능한 회의 시간:\n- /)
  await page.fill('[data-testid=agent-ask-input]', '')
  // 기본 업무에서는 안 붙은 일정을 보이고 거기서 붙인다
  await value(page, 'calendar.createEvent', { source: 'local', title: 'e2e 안 붙은 일정', start: dayAt(1, 16).toISOString() })
  await value(page, 'ai.setCurrent', { project: 'default' })
  // 위젯은 업무마다 따로 고른다(다른 업무에서 켠 것은 기본 업무에 보이지 않는다)
  await page.waitForSelector('[data-testid=project-current]:has-text("기본 업무")')
  await page.waitForSelector('[data-testid=thread-widgets]', { state: 'detached' })
  await page.click('[data-testid=thread-plugins]')
  assert.equal(await page.isChecked('[data-testid=thread-plugin-widget-deadlines]'), false, '기본 업무는 아직 고르지 않았다')
  await page.click('[data-testid=thread-plugin-widget-deadlines]')
  await page.keyboard.press('Escape')
  await dlFrame.locator('[data-testid=dl-event]:has-text("e2e 안 붙은 일정")').waitFor()
  assert.equal(await dlFrame.locator('[data-testid=dl-event]:has-text("e2e 업무 일정")').count(), 0, '업무에 붙은 일정은 기본 업무에 보이지 않는다')
  await page.screenshot({ path: join(shots, '28j-deadlines-default.png') })
  await dlFrame.locator('[data-testid=dl-event]:has-text("e2e 안 붙은 일정") [data-testid=dl-pick]').selectOption(tagProject)
  await until('기본 업무에서 붙임', async () => (await tagged()).events.length === 2)
  // 치운다
  await page.click('[data-testid=thread-plugins]')
  await page.click('[data-testid=thread-plugin-widget-deadlines]')
  await page.keyboard.press('Escape')
  await value(page, 'ai.removeProject', { id: tagProject })
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-plugins]')
  await dlItem.locator('[data-testid=plugin-enable]').click()
  await until('일정·마감을 끔', async () => !(await value<{ id: string; active: boolean }[]>(page, 'plugin.list')).some((x) => x.id === 'deadlines' && x.active))
  await page.keyboard.press('Escape')
  // 기본 제공 Atlassian: 회사 주소는 플러그인 화면에서, API 키는 앱이 그 위에서 받는다(바깥 서비스에는 닿지 않게: 주소와 키를 함께 두지 않는다)
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-plugins]')
  const atItem = page.locator('[data-testid=plugin-builtins] [data-testid=plugin-item]', { hasText: 'Atlassian for Krillspace' })
  await atItem.locator('[data-testid=plugin-enable]').click()
  await atItem.locator('[data-testid=plugin-state]:has-text("실행 중")').waitFor({ timeout: 20000 })
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  await goTab(page, 'plugins')
  await page.click('[data-testid=plugin-tabs] li:has-text("Atlassian")')
  const at = page.frameLocator('[data-testid=plugin-panel]:not([hidden]) [data-testid=plugin-frame]')
  await at.locator('[data-testid=at-setup]').waitFor()
  assert.ok((await at.locator('#setup-steps').textContent())!.includes('id.atlassian.com'), 'API 토큰 만드는 곳 안내')
  const atKey = page.locator('[data-testid=plugin-panel]:not([hidden]) [data-testid=api-key]')
  assert.equal(await atKey.getAttribute('data-set'), 'no')
  assert.equal(await at.locator('input[type=password]').count(), 0, '플러그인 화면에는 키 칸이 없다')
  await at.locator('[data-testid=at-site]').fill('example.com')
  await at.locator('[data-testid=at-site-save]').click()
  await at.locator('[data-testid=at-status]:has-text("Atlassian 클라우드 주소가 아닙니다")').waitFor()
  await at.locator('[data-testid=at-site]').fill('e2e-acme')
  await at.locator('[data-testid=at-site-save]').click()
  await until('회사 주소 저장', async () => (await at.locator('[data-testid=at-site]').inputValue()) === 'e2e-acme.atlassian.net')
  await useOnDefault(page, 'atlassian')
  await until('Atlassian 도구', async () => (await agent.listTools()).tools.some((t) => t.name === 'plugin_atlassian_status'))
  assert.deepEqual(toolText(await agent.callTool({ name: 'plugin_atlassian_status', arguments: {} })), { provider: 'Atlassian', site: 'https://e2e-acme.atlassian.net', keySet: false, signedIn: false, name: '' })
  await page.screenshot({ path: join(shots, '29c-atlassian-setup.png') })
  // 키를 넣기 전에 주소를 비운다(키와 주소가 함께 있으면 상태 확인이 바깥에 묻는다)
  await at.locator('[data-testid=at-site]').fill('')
  await at.locator('[data-testid=at-site-save]').click()
  await until('회사 주소 비움', async () => toolText(await agent.callTool({ name: 'plugin_atlassian_status', arguments: {} })).site === '')
  await atKey.locator('[data-testid=api-key-user]').fill('e2e@example.com')
  assert.equal(await atKey.locator('[data-testid=api-key-save]').isDisabled(), true, '토큰도 넣어야 한다')
  await atKey.locator('[data-testid=api-key-token]').fill('e2e-at-token-55')
  await atKey.locator('[data-testid=api-key-save]').click()
  await page.waitForSelector('[data-testid=plugin-panel]:not([hidden]) [data-testid=api-key][data-set=yes]')
  assert.equal(toolText(await agent.callTool({ name: 'plugin_atlassian_status', arguments: {} })).keySet, true, '코드 쪽은 넣었는지만 안다')
  assert.ok(!(await page.innerText('[data-testid=plugin-panel]:not([hidden])')).includes('e2e-at-token-55'), '넣은 키는 화면에 보이지 않는다')
  for (const f of ['plugin-data/atlassian.json', 'plugins.json'].map((x) => join(data, x)).filter((x) => existsSync(x))) assert.ok(!readFileSync(f, 'utf8').includes('e2e-at-token-55'), `잠가 둔다: ${f}`)
  await page.screenshot({ path: join(shots, '29d-atlassian-key.png') })
  await atKey.locator('[data-testid=api-key-reset]').click()
  await page.waitForSelector('[data-testid=plugin-panel]:not([hidden]) [data-testid=api-key][data-set=no]')
  // 그 화면을 연 채로 끄면 앱이 다른 탭으로 옮기므로, 먼저 노트로 간다
  await goTab(page, 'notes')
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-plugins]')
  await atItem.locator('[data-testid=plugin-enable]').click()
  await until('Atlassian을 끔', async () => !(await value<{ id: string; active: boolean }[]>(page, 'plugin.list')).some((x) => x.id === 'atlassian' && x.active))
  await page.keyboard.press('Escape')
  await goTab(page, 'notes')

  step('노트의 코드 블록에서 Cmd/Ctrl+Enter를 누르면 터미널에서 실행된다')
  await page.click('.notes li:visible:has-text("기존 노트")')
  await page.waitForSelector('.cm-content')
  await page.click(EDITOR)
  await page.keyboard.press(DOC_END)
  await page.keyboard.type('\n```sh\necho block-$((40+2))\n```')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ControlOrMeta+Enter')
  await until('코드 블록 실행', async () => (await termText(page)).includes('block-42'))
  await until('기존 노트 저장', () => (file('기존 노트.md') ?? '').includes('echo block-$((40+2))'))

  step('노트 폴더: 노트 탭에서 폴더를 더하면 트리 맨 위에 따로 보이고, 그 안의 노트를 다루며, 목록에서 빼도 파일은 남는다')
  type RootsView = { locked: boolean; roots: { key: string; seg: string; name: string; path: string; primary: boolean }[] }
  const extraNotes = join(root, '외부 문서')
  mkdirSync(join(extraNotes, '계약'), { recursive: true })
  writeFileSync(join(extraNotes, '계약', '검토 메모.md'), '# 검토 메모\n외부 문서 체계의 노트')
  await goTab(page, 'notes')
  await page.click('[data-testid=note-roots-open]')
  await page.waitForSelector('[data-testid=note-roots] [data-testid=note-root][data-key=""]')
  // 기본 노트 폴더는 실행 환경(KRILLSPACE_VAULT)이 정해 두어 바꾸지 못한다
  assert.equal(await page.isDisabled('[data-testid=note-root-change]'), true)
  await pickFolder(join(vault))
  await page.click('[data-testid=note-root-add]')
  await page.waitForSelector('.toast.error:has-text("노트 폴더로 추가할 수 없습니다")')
  await page.click('.toast.error:has-text("노트 폴더로 추가할 수 없습니다") button:has-text("닫기")')
  await pickFolder(extraNotes)
  await page.click('[data-testid=note-root-add]')
  await page.waitForSelector('[data-testid=note-roots] [data-testid=note-root][data-key^="r"]')
  await restoreDialog()
  await page.screenshot({ path: join(shots, '43-note-roots.png') })
  await page.click('[data-testid=note-roots] button:has-text("닫기")')
  await page.waitForSelector('[data-testid=note-tree-folder][data-name="외부 문서"]')
  // 기본 노트 폴더도 더한 폴더와 같은 높이의 맨 위 폴더로 보이고, 맨 앞에 온다. 기본 노트 폴더는 목록에서 뺄 수 없다
  const tops = await page.$$eval('[data-testid=note-tree-folder].tree-root-folder', (els) => els.map((e) => ({ name: e.getAttribute('data-name'), pad: (e as HTMLElement).style.paddingLeft, remove: !!e.querySelector('[data-testid=note-tree-root-remove]') })))
  assert.equal(tops.length, 2, '노트 폴더 둘이 맨 위에 나란히')
  assert.ok(tops[0].pad === tops[1].pad && tops[1].name === '외부 문서' && !tops[0].remove && tops[1].remove, JSON.stringify(tops))
  await page.screenshot({ path: join(shots, '43b-note-roots-tree.png') })
  const rootsNow = await value<RootsView>(page, 'note.roots')
  const extraRoot = rootsNow.roots.find((r) => !r.primary)!
  assert.ok(extraRoot.seg === '.' + extraRoot.key && extraRoot.name === '외부 문서')
  const extraNote = (await value<{ id: string; title: string; folder: string }[]>(page, 'note.list')).find((n) => n.title === '검토 메모')
  assert.equal(extraNote?.folder, `${extraRoot.seg}/계약`, '더한 폴더의 노트는 그 폴더 아래에 보인다')
  // 기본 노트 폴더의 노트를 더한 폴더로 옮기고, 더한 폴더 안에 노트를 만든다
  const moving = await value<{ id: string }>(page, 'note.create', { title: '옮길 노트', content: '옮겨 간다' })
  await value(page, 'note.move', { id: moving.id, folder: extraRoot.seg })
  assert.ok(existsSync(join(extraNotes, '옮길 노트.md')) && !existsSync(join(vault, '옮길 노트.md')), '더한 폴더로 파일이 옮겨진다')
  await value(page, 'note.create', { title: '안에 만든 노트', folder: `${extraRoot.seg}/계약` })
  assert.ok(existsSync(join(extraNotes, '계약', '안에 만든 노트.md')))
  // 더한 폴더 자체는 이름을 바꾸거나 지우지 않는다(목록에서 빼기)
  const renamed = await invokeOn(page, 'note.folderRename', { path: extraRoot.seg, name: '다른 이름' })
  assert.equal(renamed.ok ? '' : renamed.error.code, 'NOTE-0012')
  // 밖에서 더한 폴더에 만든 노트도 보인다
  writeFileSync(join(extraNotes, '밖에서 쓴 노트.md'), '# 밖에서')
  await until('더한 폴더의 새 파일이 노트로 보임', async () => (await value<{ title: string }[]>(page, 'note.list')).some((n) => n.title === '밖에서 쓴 노트'))
  // 목록에서 빼면 노트 목록에서 사라지지만 파일은 그대로다
  await value(page, 'note.rootRemove', { key: extraRoot.key })
  await page.waitForSelector('[data-testid=note-tree-folder][data-name="외부 문서"]', { state: 'detached' })
  assert.equal(await page.locator('[data-testid=note-tree-folder].tree-root-folder').count(), 0, '노트 폴더가 하나면 맨 위 단을 두지 않는다')
  assert.ok(!(await value<{ title: string }[]>(page, 'note.list')).some((n) => n.title === '검토 메모'))
  assert.ok(existsSync(join(extraNotes, '계약', '검토 메모.md')) && existsSync(join(extraNotes, '옮길 노트.md')))

  if (process.platform === 'win32') {
    step('Windows: 창을 닫으면 트레이에 남아 돌고, 다시 열면 그대로다')
    const mainWin = await app.browserWindow(page)
    await mainWin.evaluate((w) => w.close())
    await until('창이 숨음', async () => !(await mainWin.evaluate((w) => w.isVisible())))
    assert.equal(app.process().exitCode, null, '앱은 끝나지 않는다')
    await mainWin.evaluate((w) => w.show())
    await page.waitForSelector('.sidebar')
  }

  step('DB 화면(기본 제공 플러그인): 데이터 소스가 없으면 안내, 추가 창, 옆의 AI 칸(진짜 DB에는 붙지 않는다)')
  {
    const before = await page.locator('[role=tab][aria-selected=true]').first().getAttribute('data-testid')
    // 기본 제공 플러그인은 처음에 꺼져 있다
    await value(page, 'plugin.enable', { id: 'db', on: true })
    await page.waitForSelector('[data-testid=tab-app-db]')
    await goTab(page, 'app-db')
    const db = page.frameLocator('[data-testid=plugin-panel][data-plugin=db]:not([hidden]) [data-testid=plugin-frame]')
    await db.locator('[data-testid=db-empty]').waitFor({ timeout: 15_000 })
    await page.waitForSelector('[data-testid=db-chat] [data-testid=db-chat-empty]')
    assert.equal(await page.isDisabled('[data-testid=db-chat-text]'), true, '데이터 소스가 없으면 AI 칸은 막혀 있다')
    await db.locator('[data-testid=db-empty-add]').click()
    await db.locator('[data-testid=db-source-dlg][open]').waitFor()
    await db.locator('[data-testid=db-f-kind]').selectOption('mssql')
    assert.equal(await db.locator('[data-testid=db-f-port]').getAttribute('placeholder'), '1433')
    await db.locator('[data-testid=db-f-ssh]').check()
    await db.locator('[data-testid=db-f-ssh-host]').waitFor()
    await page.screenshot({ path: join(shots, '16b-db-source.png') })
    await db.locator('[data-testid=db-source-dlg] #source-cancel').click()
    await db.locator('[data-testid=db-source-dlg][open]').waitFor({ state: 'detached' })
    // 저장: 격리 프레임은 양식 제출을 막으므로 단추로 저장한다(이 컴퓨터 안의 닫힌 포트라 바깥에 닿지 않는다)
    await db.locator('[data-testid=db-empty-add]').click()
    await db.locator('[data-testid=db-f-name]').fill('e2e db')
    await db.locator('[data-testid=db-f-host]').fill('127.0.0.1')
    await db.locator('[data-testid=db-f-port]').fill('1')
    // 데이터베이스는 꼭 넣는다
    await db.locator('[data-testid=db-f-save]').click()
    await db.locator('#test-out.bad').waitFor()
    assert.equal(((await value(page, 'db.sources', {})) as unknown[]).length, 0, '데이터베이스 없이는 저장하지 않는다')
    await db.locator('[data-testid=db-f-database]').fill('e2e')
    await db.locator('[data-testid=db-f-save]').click()
    await db.locator('[data-testid=db-source-dlg][open]').waitFor({ state: 'detached' })
    const saved = (await value(page, 'db.sources', {})) as { id: string; name: string; database: string; folder?: string }[]
    assert.deepEqual(saved.map((x) => [x.name, x.database]), [['e2e db', 'e2e']], '저장 단추로 데이터 소스를 더했다')
    // 데이터 소스 탐색기: 폴더를 만들고 데이터 소스를 끌어 넣는다
    await db.locator('[data-testid=db-explorer] [data-testid=db-source]').waitFor()
    await db.locator('[data-testid=db-new-folder]').click()
    await db.locator('[data-testid=db-folder-name]').fill('운영')
    await db.locator('[data-testid=db-folder-name]').press('Enter')
    await db.locator('[data-testid=db-folder][data-path="운영"]').waitFor()
    await db.locator('[data-testid=db-explorer] [data-testid=db-source]').dragTo(db.locator('[data-testid=db-folder][data-path="운영"]'))
    await until('데이터 소스가 폴더로 옮겨짐', async () => ((await value(page, 'db.sources', {})) as { folder?: string }[])[0]?.folder === '운영')
    // 고른 데이터 소스는 그 객체 트리와 한 묶음(.src-group)에 든다
    const underOps = ':is([data-testid=db-folder][data-path="운영"] + [data-testid=db-source], [data-testid=db-folder][data-path="운영"] + .src-group > [data-testid=db-source])'
    await db.locator(underOps).waitFor()
    // 마우스를 올려 단추가 보여도 줄 높이와 아래 줄 자리는 그대로(트리가 꿈틀거리지 않게)
    const folderRow = db.locator('[data-testid=db-folder][data-path="운영"]')
    const srcRow = db.locator(underOps)
    await page.mouse.move(0, 0)
    const rowsAt = async () => [await folderRow.boundingBox(), await srcRow.boundingBox()].map((b) => [b?.y, b?.height])
    const still = await rowsAt()
    await folderRow.hover()
    assert.deepEqual(await rowsAt(), still, '단추가 보여도 트리 줄이 움직이지 않는다')
    // 폴더 안에 새 폴더: 이름 칸이 그 폴더 바로 아래에 뜨고(목록 맨 아래가 아니라), 넣으면 그 안에 생긴다
    await db.locator('[data-testid=db-folder][data-path="운영"] [data-testid=db-folder-new]').click()
    await db.locator('[data-testid=db-folder][data-path="운영"] + [data-testid=db-folder-creating] [data-testid=db-folder-name]').waitFor()
    // 초점은 그린 다음 차례에 들어간다
    await until('이름 칸에 바로 쓸 수 있다', () => db.locator('[data-testid=db-folder-name]').evaluate((e) => e === document.activeElement))
    const nameBox = await db.locator('[data-testid=db-folder-creating]').boundingBox()
    const opsBox = await folderRow.boundingBox()
    assert.ok(nameBox && opsBox && Math.abs(nameBox.y - (opsBox.y + opsBox.height)) < 2, `이름 칸은 폴더 바로 아래: ${JSON.stringify([opsBox, nameBox])}`)
    await page.screenshot({ path: join(shots, '16c0-db-new-subfolder.png') })
    await db.locator('[data-testid=db-folder-name]').fill('서울')
    await db.locator('[data-testid=db-folder-name]').press('Enter')
    await db.locator('[data-testid=db-folder][data-path="운영"] + [data-testid=db-folder][data-path="운영/서울"]').waitFor()
    // 위 칸은 이름 거르기: 이름이 맞는 폴더·데이터 소스만 보이고 맞은 글자가 강조된다. Esc로 푼다
    await db.locator('[data-testid=db-filter]').fill('서울')
    await db.locator('[data-testid=db-folder][data-path="운영/서울"] mark').waitFor()
    assert.equal(await db.locator('[data-testid=db-explorer] [data-testid=db-source]').count(), 0, '이름이 맞지 않는 데이터 소스는 숨는다')
    await db.locator('[data-testid=db-filter]').press('Escape')
    await db.locator('[data-testid=db-explorer] [data-testid=db-source]').waitFor()
    // 지운다(두 번 눌러야 지운다). 단추는 줄에 마우스를 올려야 보인다
    await db.locator('[data-testid=db-folder][data-path="운영/서울"]').hover()
    await db.locator('[data-testid=db-folder][data-path="운영/서울"] [data-testid=db-folder-delete]').click()
    await db.locator('[data-testid=db-folder][data-path="운영/서울"] [data-testid=db-folder-delete]').click()
    await db.locator('[data-testid=db-folder][data-path="운영/서울"]').waitFor({ state: 'detached' })
    await page.mouse.move(0, 0)
    await page.screenshot({ path: join(shots, '16c-db-explorer.png') })
    // 쿼리 칸의 Tab: 커서 자리에 탭을 넣는다(줄 전체를 밀지 않는다)
    const sqlBox = db.locator('.cm-content').first()
    await sqlBox.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('SELECT')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Tab')
    await page.keyboard.type('1')
    await until('탭이 커서 자리에', async () => (await sqlBox.textContent()) === 'SELECT\t1')
    await page.keyboard.press('ControlOrMeta+a')
    // 모두 고르면 선택 색이 보인다: 지금 줄의 바탕이 선택 색을 덮지 않는다(반투명)
    await db.locator('.cm-selectionBackground').first().waitFor()
    const lineBg = await db.locator('.cm-activeLine').first().evaluate((el) => getComputedStyle(el).backgroundColor)
    assert.ok(/rgba\(.*,\s*0?\.\d+\)/.test(lineBg), `지금 줄 바탕은 반투명: ${lineBg}`)
    await page.screenshot({ path: join(shots, '16b2-db-select-all.png') })
    await page.keyboard.press('Backspace')
    // 자동 완성: 치는 동안 아래에 목록이 뜨고, Tab으로 고른 것을 넣는다
    await page.keyboard.type('SEL')
    await db.locator('.cm-tooltip-autocomplete li', { hasText: 'SELECT' }).first().waitFor()
    await page.screenshot({ path: join(shots, '16b3-db-autocomplete.png') })
    await page.keyboard.press('Tab')
    await until('Tab으로 자동 완성', async () => (await sqlBox.textContent())!.startsWith('SELECT'))
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    // 되돌릴 수 없는 문장은 실행 전에 묻는다(연결하기 전에). 취소하면 실행하지 않는다
    await page.keyboard.type('DROP TABLE e2e_never')
    await page.keyboard.press('ControlOrMeta+Enter')
    await db.locator('[data-testid=db-confirm-dlg][open]').waitFor()
    assert.ok((await db.locator('#confirm-text').textContent())!.includes('DROP'), '무엇이 위험한지 알린다')
    await page.screenshot({ path: join(shots, '16b4-db-confirm.png') })
    await db.locator('[data-testid=db-confirm-cancel]').click()
    await db.locator('[data-testid=db-results]:visible', { hasText: '실행하지 않았습니다' }).waitFor()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    // 쿼리 탭: 오른쪽 클릭 메뉴로 새 탭·고정·이름 바꾸기·다른 탭 닫기
    const sqlTabs = db.locator('[data-testid=db-tab-sql]:visible')
    await sqlTabs.first().click({ button: 'right' })
    await db.locator('[data-testid=db-ctx]').waitFor()
    await page.screenshot({ path: join(shots, '16b5-db-tab-menu.png') })
    await db.locator('[data-testid=db-ctx-tab-new]').click()
    await until('새 쿼리 탭', async () => (await sqlTabs.count()) >= 2)
    await sqlTabs.first().click({ button: 'right' })
    await db.locator('[data-testid=db-ctx-tab-pin]').click()
    await until('고정', async () => (await sqlTabs.first().getAttribute('class'))!.includes('pinned'))
    await sqlTabs.first().dblclick()
    await db.locator('[data-testid=db-tab-rename]').fill('고정 탭')
    await page.keyboard.press('Enter')
    await until('이름 바뀜', async () => (await sqlTabs.first().textContent())!.includes('고정 탭'))
    await sqlTabs.first().click({ button: 'right' })
    await db.locator('[data-testid=db-ctx-tab-close-all]').click()
    await until('고정 탭만 남음', async () => (await sqlTabs.count()) === 1 && (await sqlTabs.first().textContent())!.includes('고정 탭'))
    await sqlTabs.first().click({ button: 'right' })
    await db.locator('[data-testid=db-ctx-tab-pin]').click()
    // 탭을 끌어 나누기: 내용 칸의 오른쪽 가장자리에 놓으면 좌우로, 다른 묶음의 아래 가장자리에 놓으면 그 묶음이 상하로 나뉜다
    {
      const groups = db.locator('[data-testid=db-group]')
      await db.locator('[data-testid=db-new-tab]').first().click()
      await db.locator('[data-testid=db-new-tab]').first().click()
      await until('쿼리 탭 셋', async () => (await sqlTabs.count()) === 3)
      const dropAt = async (tab: ReturnType<typeof db.locator>, group: number, where: 'right' | 'bottom' | 'center') => {
        const panes = groups.nth(group).locator('.panes')
        const box = (await panes.boundingBox())!
        const pos = where === 'right' ? { x: box.width - 12, y: box.height / 2 } : where === 'bottom' ? { x: box.width / 2, y: box.height - 12 } : { x: box.width / 2, y: box.height / 2 }
        await tab.dragTo(panes, { targetPosition: pos })
      }
      await dropAt(sqlTabs.nth(2), 0, 'right')
      await until('좌우로 나뉨', async () => (await groups.count()) === 2 && (await db.locator('[data-testid=db-split][data-dir=row]').count()) === 1)
      assert.equal(await db.locator('[data-testid=db-pane]:visible').count(), 2, '두 묶음의 탭이 나란히 보인다')
      await page.screenshot({ path: join(shots, '16b6-db-split-right.png') })
      // 왼쪽 묶음의 탭을 오른쪽 묶음의 아래 가장자리로: 오른쪽이 위아래로 나뉜다
      await dropAt(groups.nth(0).locator('[data-testid=db-tab-sql]').last(), 1, 'bottom')
      await until('상하로 나뉨', async () => (await groups.count()) === 3 && (await db.locator('[data-testid=db-split][data-dir=column]').count()) === 1)
      assert.equal(await db.locator('[data-testid=db-pane]:visible').count(), 3)
      // 사이의 줄을 끌어 크기를 바꾼다
      const gutter = db.locator('[data-testid=db-split][data-dir=row] > [data-testid=db-split-gutter]')
      const before = (await groups.nth(0).boundingBox())!.width
      const hit = await gutter.evaluate(function (el) {
        const r = el.getBoundingClientRect()
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 4)
        return at === el ? 'ok' : `${at ? at.tagName + '.' + at.className : 'none'} ${JSON.stringify(r)}`
      })
      assert.equal(hit, 'ok', '칸 사이 줄을 누르면 그 줄이 잡힌다')
      const g = (await gutter.boundingBox())!
      await page.mouse.move(g.x + g.width / 2, g.y + g.height / 4)
      await page.mouse.down()
      await page.mouse.move(g.x - 100, g.y + g.height / 4, { steps: 5 })
      await page.mouse.up()
      await until('크기가 바뀜', async () => (await groups.nth(0).boundingBox())!.width < before - 50)
      await page.screenshot({ path: join(shots, '16b7-db-split-down.png') })
      // 아래 묶음의 탭을 위 묶음 가운데에 놓으면 그 묶음으로 옮겨지고, 빈 묶음은 없어진다
      await dropAt(groups.nth(2).locator('[data-testid=db-tab-sql]').first(), 1, 'center')
      await until('빈 묶음이 없어짐', async () => (await groups.count()) === 2 && (await db.locator('[data-testid=db-split][data-dir=column]').count()) === 0)
      // 오른쪽 클릭 메뉴로 한 묶음으로 모은다
      await sqlTabs.first().click({ button: 'right' })
      await db.locator('[data-testid=db-ctx-tab-join]').click()
      await until('한 묶음', async () => (await groups.count()) === 1)
      await sqlTabs.first().click({ button: 'right' })
      await db.locator('[data-testid=db-ctx-tab-split-down]').click()
      await until('메뉴로 아래로 나눔', async () => (await db.locator('[data-testid=db-split][data-dir=column]').count()) === 1)
      await db.locator('[data-testid=db-tab-sql]:has-text("고정 탭")').click({ button: 'right' })
      await db.locator('[data-testid=db-ctx-tab-join]').click()
      await db.locator('[data-testid=db-tab-sql]:has-text("고정 탭")').click({ button: 'right' })
      await db.locator('[data-testid=db-ctx-tab-close-others]').click()
      await until('고정 탭 하나로', async () => (await sqlTabs.count()) === 1 && (await groups.count()) === 1)
    }
    // 탭이 넘치면 가로로 스크롤되고 목록 단추가 생긴다. 고른 탭은 보이게 스크롤된다. 단축키로 옮긴다
    {
      const tabsBox = db.locator('[data-testid=db-tabs]').first()
      await sqlTabs.first().click({ button: 'right' })
      await db.locator('[data-testid=db-ctx-tab-pin]').click()
      await until('맨 앞 탭 고정', async () => (await sqlTabs.first().getAttribute('class'))!.includes('pinned'))
      for (let i = 0; i < 11; i++) await db.locator('[data-testid=db-new-tab]').first().click()
      await until('쿼리 탭 12개', async () => (await sqlTabs.count()) === 12)
      await db.locator('[data-testid=db-tab-list]').waitFor()
      assert.ok(await tabsBox.evaluate(function (el) { return el.scrollWidth > el.clientWidth && getComputedStyle(el).scrollbarWidth !== 'none' }), '넘친 탭 줄은 스크롤 막대가 있다')
      // 보인다: 탭 줄 안에 있고, 고정 탭이 아니면 고정 탭 뒤에 가리지 않는다
      const seen = async (i: number) => {
        const b = (await tabsBox.boundingBox())!
        const t = (await sqlTabs.nth(i).boundingBox())!
        const pinned = (await sqlTabs.nth(i).getAttribute('class'))!.includes('pinned') ? 0 : Number(await tabsBox.getAttribute('data-pinned'))
        return t.x >= b.x + pinned - 1 && t.x + t.width <= b.x + b.width + 1
      }
      assert.ok(await seen(11), '새로 연 마지막 탭이 보인다')
      assert.ok(!(await seen(1)), '앞쪽 탭은 밀려 나 있다')
      assert.ok(await seen(0), '고정한 탭은 스크롤해도 왼쪽에 남는다')
      await tabsBox.evaluate(function (el) { el.scrollLeft = 0 })
      await tabsBox.evaluate(function (el) { el.scrollLeft = el.scrollWidth })
      assert.ok(await seen(0), '끝까지 스크롤해도 고정한 탭이 보인다')
      await db.locator('[data-testid=db-tab-list]').click()
      assert.equal(await db.locator('[data-testid=db-ctx] [data-testid^=db-ctx-tab-go-]').count(), 12, '목록에 모든 탭')
      await page.screenshot({ path: join(shots, '16b8-db-tab-list.png') })
      await db.locator('[data-testid=db-ctx-tab-go-1]').click()
      await until('목록에서 고른 탭이 고정 탭에 가리지 않고 보임', async () => (await sqlTabs.nth(1).getAttribute('class'))!.split(' ').includes('on') && (await seen(1)))
      await page.keyboard.press('Control+PageUp')
      const onAt = async () => {
        for (let i = 0; i < (await sqlTabs.count()); i++) if ((await sqlTabs.nth(i).getAttribute('class'))!.split(' ').includes('on')) return i
        return -1
      }
      await page.keyboard.press('Control+PageDown')
      await until('Ctrl+PageDown 다음 탭', async () => (await onAt()) === 1)
      await page.keyboard.press('Control+PageUp')
      await until('Ctrl+PageUp 이전 탭', async () => (await onAt()) === 0)
      await page.keyboard.press('ControlOrMeta+Shift+BracketRight')
      await page.keyboard.press('Control+PageDown')
      await until('3번째 탭', async () => (await onAt()) === 2)
      await page.keyboard.press('Control+PageUp')
      await page.keyboard.press('Control+PageUp')
      await page.keyboard.press('Control+PageUp')
      await until('맨 앞에서 이전은 맨 끝 탭', async () => (await onAt()) === 11 && (await seen(11)))
      await page.keyboard.press('Control+PageDown')
      await page.keyboard.press('Control+PageDown')
      await page.keyboard.press('Control+PageDown')
      await until('다시 3번째 탭', async () => (await onAt()) === 2)
      // 앱 메뉴의 단축키(Cmd/Ctrl+Shift+], Cmd/Ctrl+W)는 DB 탭을 보는 동안 그 안의 탭에 쓰인다
      const menu = (a: string) => app.evaluate(({ BrowserWindow }, a) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', a), a)
      await menu('tab.next')
      await until('메뉴의 다음 탭', async () => (await onAt()) === 3)
      await menu('tab.close')
      await until('메뉴의 탭 닫기', async () => (await sqlTabs.count()) === 11)
      await db.locator('[data-testid=db-tab-sql]:has-text("고정 탭")').click({ button: 'right' })
      await db.locator('[data-testid=db-ctx-tab-close-others]').click()
      await until('다시 고정 탭 하나', async () => (await sqlTabs.count()) === 1)
      await db.locator('[data-testid=db-tab-list]').waitFor({ state: 'hidden' })
      await sqlTabs.first().click({ button: 'right' })
      await db.locator('[data-testid=db-ctx-tab-pin]').click()
      await until('고정 풂', async () => !(await sqlTabs.first().getAttribute('class'))!.includes('pinned'))
    }
    // AI 칸의 #: 업무를 먼저 고르고 그 업무의 대화를 고른다
    await page.click('[data-testid=db-chat-import]')
    await page.locator('[data-testid=db-chat] [data-testid=tag-hit]', { hasText: '업무 대화' }).click()
    const projectHit = page.locator('[data-testid=db-chat] [data-testid=tag-hit]', { hasText: '기본 업무' })
    await projectHit.waitFor()
    await page.screenshot({ path: join(shots, '16d-db-chat-projects.png') })
    if ((await projectHit.getAttribute('aria-disabled')) !== 'true') {
      await projectHit.click()
      await page.locator('[data-testid=db-chat] [data-testid=tag-crumb]', { hasText: '기본 업무' }).waitFor()
      assert.ok((await page.locator('[data-testid=db-chat] [data-testid=tag-hit]').count()) > 0, '그 업무의 대화가 보인다')
      await page.screenshot({ path: join(shots, '16e-db-chat-threads.png') })
    }
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-testid=db-chat] .tag-picker', { state: 'detached' })
    // 업무에서 DB 플러그인을 고르고, 그 업무의 AI가 쓸 데이터 소스를 체크한다
    await goTab(page, 'work')
    const curProject = (await value<{ current: string }>(page, 'ai.config')).current
    await page.click('[data-testid=project-plugins-pick]')
    const chooseDb = page.locator('[data-testid=plugin-choose-db]')
    await chooseDb.waitFor()
    if (!(await chooseDb.isDisabled())) await chooseDb.check()
    await page.click('[data-testid=plugin-choose-save]')
    await page.click('[data-testid=project-plugins] [data-testid=project-plugin-db]')
    const projFrame = page.frameLocator('[data-testid=project-plugin] [data-testid=plugin-frame]')
    await projFrame.locator('[data-testid=db-project-source]').first().waitFor()
    assert.equal(await projFrame.locator('[data-testid=db-project-all]').isChecked(), true, '처음에는 모든 데이터 소스')
    await projFrame.locator('[data-testid=db-project-some]').check()
    await page.screenshot({ path: join(shots, '16f-db-project-sources.png') })
    await projFrame.locator('[data-testid=db-project-save]').click()
    await page.waitForSelector('[data-testid=project-plugin]', { state: 'detached' })
    assert.deepEqual(await value(page, 'db.projectSources', { project: curProject }), { sources: [saved[0].id] }, '그 업무가 쓸 데이터 소스를 저장했다')
    await value(page, 'db.setProjectSources', { project: curProject, sources: null })
    await goTab(page, 'app-db')
    await value(page, 'db.removeSource', { source: saved[0].id })
    await value(page, 'db.folder', { kind: 'remove', path: '운영' })
    // AI 칸 숨기기·보이기
    await page.click('[data-testid=db-chat-close]')
    await page.click('[data-testid=db-chat-open]')
    await page.waitForSelector('[data-testid=db-chat]')
    assert.equal(((await value(page, 'db.sources', {})) as unknown[]).length, 0)
    if (before?.startsWith('tab-')) await goTab(page, before.slice(4))
  }

  // 가짜 InfluxDB 1.x(이 컴퓨터 안): GET으로 온 쓰기 질의는 거절한다(진짜 1.x처럼)
  const fakeInflux = async () => {
    const seenInflux: { method: string; q: string }[] = []
    const influx = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://x')
      if (url.pathname === '/ping') {
        res.writeHead(204, { 'X-Influxdb-Version': '1.8.10' })
        return res.end()
      }
      // 조회는 GET(주소에 q), 쿼리 탭에서 실행한 글은 POST(본문에 q)
      let body = ''
      for await (const c of req) body += c
      const q = (req.method === 'POST' ? new URLSearchParams(body).get('q') : url.searchParams.get('q')) ?? ''
      seenInflux.push({ method: req.method ?? '', q })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      const one = (columns: string[], values: unknown[][], name = 'x') => res.end(JSON.stringify({ results: [{ statement_id: 0, series: [{ name, columns, values }] }] }) + '\n')
      if (/^SHOW DATABASES/.test(q)) return one(['name'], [['telegraf']])
      if (/^SHOW MEASUREMENTS/.test(q)) return one(['name'], [['cpu']])
      if (/^SHOW TAG KEYS/.test(q)) return one(['tagKey'], [['host']])
      if (/^SHOW FIELD KEYS/.test(q)) return one(['fieldKey', 'fieldType'], [['usage', 'float']])
      if (/^SELECT/.test(q)) return one(['time', 'host', 'usage'], [['2026-01-01T00:00:00Z', 'web1', 12.5], ['2026-01-01T00:01:00Z', 'web1', 13]], 'cpu')
      res.end(JSON.stringify({ results: [{ statement_id: 0, error: 'not supported here' }] }) + '\n')
    })
    await new Promise<void>((r) => influx.listen(0, '127.0.0.1', r))
    return { influx, seenInflux, influxPort: (influx.address() as { port: number }).port }
  }

  step('DB 화면: InfluxDB 1.x(InfluxQL)를 이 컴퓨터 안의 가짜 서버로 더하고 measurement를 읽는다, 2.x 양식은 조직·토큰. 쿼리를 이름·설명을 붙여 저장하고 불러 실행한다')
  {
    const before = await page.locator('[role=tab][aria-selected=true]').first().getAttribute('data-testid')
    const { influx, seenInflux, influxPort } = await fakeInflux()
    await goTab(page, 'app-db')
    const db = page.frameLocator('[data-testid=plugin-panel][data-plugin=db]:not([hidden]) [data-testid=plugin-frame]')
    // 위의 + 단추(데이터 소스가 없을 때의 안내는 다시 그리기 전일 수 있다)
    await db.locator('[data-testid=db-add]').click()
    await db.locator('[data-testid=db-source-dlg][open]').waitFor()
    // 2.x: 계정 칸은 조직, 암호 칸은 API 토큰, 읽기 전용 토큰을 쓰라는 안내
    await db.locator('[data-testid=db-f-kind]').selectOption('influx2')
    assert.equal(await db.locator('[data-testid=db-f-port]').getAttribute('placeholder'), '8086')
    assert.equal(await db.locator('#f-user-label').textContent(), '조직(org)')
    assert.equal(await db.locator('#f-password-label').textContent(), 'API 토큰')
    assert.ok((await db.locator('[data-testid=db-f-influx-note]').textContent())!.includes('읽기 권한만 있는 API 토큰'), '읽기 전용 토큰 안내')
    assert.equal(await db.locator('[data-testid=db-f-ssl]').inputValue(), 'off', 'InfluxDB는 처음에 암호화를 끈다(http)')
    await page.screenshot({ path: join(shots, '16g-db-influx2-form.png') })
    await db.locator('[data-testid=db-f-kind]').selectOption('influx1')
    assert.equal(await db.locator('#f-user-label').textContent(), '사용자')
    await db.locator('[data-testid=db-f-name]').fill('e2e influx')
    await db.locator('[data-testid=db-f-host]').fill('127.0.0.1')
    await db.locator('[data-testid=db-f-port]').fill(String(influxPort))
    // 데이터베이스는 비워도 저장된다(서버의 데이터베이스를 모두 본다)
    await db.locator('[data-testid=db-f-save]').click()
    await db.locator('[data-testid=db-source-dlg][open]').waitFor({ state: 'detached' })
    const src = ((await value(page, 'db.sources', {})) as { id: string; kind: string; port: number }[])[0]!
    assert.deepEqual([src.kind, src.port], ['influx1', influxPort])
    // 저장하면 그 데이터 소스를 골라 펼친다(다시 누르면 접힌다)
    await db.locator('[data-testid=db-item-table][data-name="cpu"]').waitFor({ state: 'attached', timeout: 15_000 })
    if (!(await db.locator('[data-testid=db-item-table][data-name="cpu"]').isVisible())) await db.locator('[data-testid=db-explorer] [data-testid=db-source]').click()
    await db.locator('[data-testid=db-item-table][data-name="cpu"]').waitFor({ timeout: 15_000 })
    await db.locator('[data-testid=db-item-table][data-name="cpu"]').hover()
    await db.locator('[data-testid=db-item-table][data-name="cpu"] [data-testid=db-item-select]').click()
    await db.locator('[data-testid=db-grid]:visible', { hasText: 'web1' }).waitFor()
    await page.screenshot({ path: join(shots, '16h-db-influx1-rows.png') })
    const sel = seenInflux.find((x) => x.q.startsWith('SELECT * FROM "telegraf".."cpu"'))
    assert.ok(sel, `첫 100행 보기는 InfluxQL로: ${JSON.stringify(seenInflux.map((x) => x.q))}`)
    // AI·플러그인의 조회(db.query)는 검사를 거친다: INTO는 서버에 보내지 않고 막는다
    const blocked = (await value(page, 'db.query', { source: src.id, sql: 'SELECT * INTO "copy" FROM "cpu"' })) as { error?: { blocked?: { reason: string; word: string } } }
    assert.deepEqual(blocked.error?.blocked, { reason: 'influx', word: 'INTO' })
    assert.ok(!seenInflux.some((x) => x.q.includes('INTO')), 'INTO 질의는 서버에 가지 않았다')
    const cols = (await value(page, 'db.columns', { source: src.id, schema: 'telegraf', name: 'cpu' })) as { columns: { name: string; type: string }[] }
    assert.deepEqual(cols.columns.map((c) => `${c.name}:${c.type}`), ['time:time', 'host:tag', 'usage:float'])
    // 위 칸은 데이터 소스·폴더 이름만 거른다(객체는 그대로)
    await db.locator('[data-testid=db-filter]').fill('influx')
    await db.locator(`[data-testid=db-source][data-id="${src.id}"] mark`).waitFor()
    assert.ok(await db.locator('[data-testid=db-item-table][data-name="cpu"]').isVisible(), '객체 트리는 거르지 않는다')
    await db.locator('[data-testid=db-filter]').press('Escape')
    // 탭은 데이터 소스를 바꿔도 남는다: 두 번째 데이터 소스를 더하면 그 탭이 생기고 앞 데이터 소스의 탭도 그대로.
    // 탭마다 데이터 소스 이름이 붙고, 탭을 고르면 왼쪽도 그 데이터 소스로 바뀐다
    const firstTab = db.locator(`.tab[data-source="${src.id}"]`).first()
    await firstTab.waitFor()
    await db.locator('[data-testid=db-add]').click()
    await db.locator('[data-testid=db-source-dlg][open]').waitFor()
    await db.locator('[data-testid=db-f-kind]').selectOption('influx1')
    await db.locator('[data-testid=db-f-name]').fill('e2e influx 2')
    await db.locator('[data-testid=db-f-host]').fill('127.0.0.1')
    await db.locator('[data-testid=db-f-port]').fill(String(influxPort))
    await db.locator('[data-testid=db-f-save]').click()
    await db.locator('[data-testid=db-source-dlg][open]').waitFor({ state: 'detached' })
    const src2 = ((await value(page, 'db.sources', {})) as { id: string; name: string }[]).find((x) => x.name === 'e2e influx 2')!
    await db.locator(`.tab.on[data-source="${src2.id}"] [data-testid=db-tab-source]:has-text("e2e influx 2")`).waitFor()
    assert.ok(await firstTab.isVisible(), '앞 데이터 소스의 탭이 남아 있다')
    assert.equal(await firstTab.locator('[data-testid=db-tab-source]').textContent(), 'e2e influx')
    await firstTab.click()
    await db.locator(`[data-testid=db-source].on[data-id="${src.id}"]`).waitFor()
    assert.ok((await db.locator('[data-testid=db-tab-target]:visible').textContent())!.startsWith('e2e influx ·'), '도구 막대에 실행할 데이터 소스')
    await page.screenshot({ path: join(shots, '16i0-db-tabs-sources.png') })
    // 글자 찾기는 가운데의 찾기 탭 하나(편집기에서 Cmd/Ctrl+Shift+F, 또는 왼쪽 위 돋보기). 탭 안에서 데이터 소스를 고른다
    await db.locator('.cm-content:visible').first().click()
    await page.keyboard.press('ControlOrMeta+Shift+KeyF')
    await db.locator('[data-testid=db-tab-find].on.pinned').waitFor()
    await until('찾기 칸에 바로 쓸 수 있다', () => db.locator('[data-testid=db-find-input]').evaluate((e) => e === document.activeElement))
    assert.equal(await db.locator('[data-testid=db-find-source]').inputValue(), src.id, '처음에는 보던 데이터 소스에서')
    await db.locator('[data-testid=db-find-input]').fill('cpu')
    await db.locator('[data-testid=db-find-group]', { hasText: 'telegraf.cpu' }).waitFor()
    await db.locator('[data-testid=db-find-match-name]', { hasText: '1' }).waitFor()
    await page.screenshot({ path: join(shots, '16i-db-find.png') })
    // 다른 데이터 소스로 바꿔 찾는다. 결과를 누르면 그 데이터 소스를 왼쪽에서 고른다
    await db.locator('[data-testid=db-find-source]').selectOption(src2.id)
    await db.locator('[data-testid=db-tab-find] [data-testid=db-tab-source]:has-text("e2e influx 2")').waitFor()
    await db.locator('[data-testid=db-find-group]', { hasText: 'telegraf.cpu' }).waitFor()
    // 돋보기를 다시 눌러도 같은 찾기 탭으로 간다
    await firstTab.click()
    await db.locator('[data-testid=db-find-open]').click()
    await db.locator('[data-testid=db-tab-find].on').waitFor()
    assert.equal(await db.locator('[data-testid=db-tab-find]').count(), 1, '찾기 탭은 하나')
    // 저장한 쿼리: 쿼리 탭에서 Cmd/Ctrl+S로 이름·설명을 붙여 저장하면 왼쪽 맨 위에 보이고, 누르면 그 탭으로 열어 실행한다
    // (찾기 탭도 그 데이터 소스를 가리킬 수 있어 쿼리 탭을 콕 집는다)
    await db.locator(`[data-testid=db-tab-sql][data-source="${src.id}"]`).first().click()
    await db.locator(`[data-testid=db-source].on[data-id="${src.id}"]`).waitFor()
    await db.locator('.cm-content:visible').first().click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('SELECT * FROM "telegraf".."cpu"')
    // 격리된 프레임이라 OS 툴팁 대신 화면이 직접 띄운다: 아이콘 단추에 마우스를 올리면 이름이 뜬다
    await db.locator('[data-testid=db-save]:visible').hover()
    await db.locator('[data-testid=db-tip]:visible', { hasText: '쿼리 저장' }).waitFor()
    await page.screenshot({ path: join(shots, '16i2-db-tooltip.png') })
    await page.mouse.move(0, 0)
    await db.locator('[data-testid=db-tip]').waitFor({ state: 'hidden' })
    await db.locator('.cm-content:visible').first().click()
    await page.keyboard.press('ControlOrMeta+s')
    await db.locator('[data-testid=db-save-dlg][open]').waitFor()
    assert.ok((await db.locator('[data-testid=db-save-where]').textContent())!.includes('e2e influx'), '어느 데이터 소스에 저장하는지')
    await db.locator('[data-testid=db-save-name]').fill('오늘 CPU')
    await db.locator('[data-testid=db-save-desc]').fill('web1의 CPU 사용률')
    await page.screenshot({ path: join(shots, '16j-db-save-query.png') })
    await db.locator('[data-testid=db-save-ok]').click()
    await db.locator('[data-testid=db-save-dlg][open]').waitFor({ state: 'detached' })
    const savedRow = db.locator('[data-testid=db-query][data-name="오늘 CPU"]')
    await savedRow.waitFor()
    await db.locator('.tab.on [data-testid=db-tab-source]').waitFor()
    assert.ok((await db.locator('.tab.on').textContent())!.includes('오늘 CPU'), '탭 이름이 저장한 이름으로')
    const sq = (await value<{ id: string; name: string; description: string }[]>(page, 'db.savedQueries', { source: src.id }))[0]!
    assert.deepEqual([sq.name, sq.description], ['오늘 CPU', 'web1의 CPU 사용률'])
    // 탭을 닫았다가 목록에서 열고 실행한다
    await db.locator('.tab.on [data-testid=db-tab-close]').click()
    await savedRow.hover()
    await savedRow.locator('[data-testid=db-query-run]').click()
    await db.locator('[data-testid=db-grid]:visible', { hasText: 'web1' }).waitFor()
    await page.screenshot({ path: join(shots, '16k-db-saved-query-run.png') })
    // 같은 탭에서 다시 저장하면 고쳐 쓴다(새로 저장도 고를 수 있다)
    await page.keyboard.press('ControlOrMeta+s')
    await db.locator('[data-testid=db-save-new]:visible').waitFor()
    assert.equal(await db.locator('[data-testid=db-save-name]').inputValue(), '오늘 CPU')
    await db.locator('[data-testid=db-save-ok]').click()
    await db.locator('[data-testid=db-save-dlg][open]').waitFor({ state: 'detached' })
    assert.equal(((await value<unknown[]>(page, 'db.savedQueries', { source: src.id })) as unknown[]).length, 1, '고쳐 쓰면 하나 그대로')
    await value(page, 'db.removeSource', { source: src2.id })
    await value(page, 'db.removeSource', { source: src.id })
    influx.close()
    if (before?.startsWith('tab-')) await goTab(page, before.slice(4))
  }

  step('설정 창: 밝기와 터미널 글자 크기는 바로 바뀌고, 실행 환경이 정해 둔 것은 바꾸지 못한다')
  type Settings = { theme: string; notify: boolean; term: { fontSize: number; shell: string }; locked: string[]; sync: { listening: number | null } }
  const isDark = () => page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  const termFont = () => page.evaluate(() => getComputedStyle(document.querySelector('[data-testid=terminal] .xterm-rows')!).fontSize)
  assert.equal(await termFont(), '13px')
  await page.click('[data-testid=app-settings]')
  await page.waitForSelector('[data-testid=settings]')
  await page.selectOption('[data-testid=settings-theme]', 'dark')
  await until('어두운 화면', isDark)
  await page.screenshot({ path: join(shots, '17-settings-dark.png') })
  await page.selectOption('[data-testid=settings-theme]', 'light')
  await until('밝은 화면', async () => !(await isDark()))
  // 컴퓨터에 로그인하면 시작: 개발용 실행(시험)에서는 OS에 Electron이 등록되지 않게 막혀 있다
  assert.equal(await page.isDisabled('[data-testid=settings-login-item]'), true)
  await page.waitForSelector('[data-testid=settings-login-item-off]')
  assert.deepEqual(await value(page, 'app.setLoginItem', { on: true }), { available: false, on: false }, '개발용 실행에서는 등록하지 않는다')
  await page.click('[data-testid=settings-notify]')
  await until('알림 끄기', async () => !(await page.isChecked('[data-testid=settings-notify]')))
  await page.screenshot({ path: join(shots, '17-settings.png') })
  await page.click('[data-testid=settings-tab-term]')
  assert.equal(await page.isDisabled('[data-testid=settings-shell]'), true, '셸은 KRILLSPACE_SHELL로 고정')
  await page.selectOption('[data-testid=settings-font]', '16')
  await until('열려 있는 터미널의 글자 크기', async () => (await termFont()) === '16px')
  await page.click('[data-testid=settings-tab-network]')
  assert.equal(await page.isDisabled('[data-testid=settings-port]'), true, '포트는 KRILLSPACE_SYNC_PORT로 고정')
  assert.equal(await page.isDisabled('[data-testid=settings-lan]'), true)
  await page.waitForSelector('[data-testid=settings-listening]:has-text("연결을 받지 않습니다")')
  // PC 방화벽 줄: 설치하지 않고 띄운 앱(개발 중)은 바꾸지 못한다고 알리고 단추를 그리지 않는다
  const fwState = await page.getAttribute('[data-testid=settings-firewall]', 'data-state')
  assert.equal(fwState, process.platform === 'darwin' || process.platform === 'win32' ? 'dev' : 'unsupported')
  assert.equal(await page.locator('[data-testid=settings-firewall-add]').count(), 0)
  // 설정 > 모바일: QR(일회용 주소)을 만들고, 폰 브라우저 대신 앱의 새 창으로 열어 잇는다. 폰에서 새 대화로 맡기면 PC의 에이전트가 답한다
  await page.click('[data-testid=settings-tab-mobile]')
  await page.waitForSelector('[data-testid=mobile-address]:has-text("127.0.0.1")')
  await page.waitForSelector('[data-testid=mobile-devices-empty]')
  await page.click('[data-testid=mobile-pair]')
  await page.waitForSelector('[data-testid=mobile-pairing] svg')
  await page.screenshot({ path: join(shots, '17m-settings-mobile-qr.png') })
  const pairUrl = (await value<{ pairing?: { url: string } }>(page, 'mobile.status')).pairing!.url
  assert.match(pairUrl, /^http:\/\/127\.0\.0\.1:\d+\/#p=[0-9a-f]{16}\.[0-9a-f]{64}$/)
  const mobileBase = pairUrl.split('/#')[0]
  await app.evaluate(({ BrowserWindow }, url) => {
    const w = new BrowserWindow({ width: 390, height: 780, webPreferences: { partition: 'e2e-phone' } })
    void w.loadURL(url)
  }, pairUrl)
  const phone = await until('폰 창', () => app.windows().find((w) => w.url().startsWith(mobileBase)))
  await phone.waitForSelector('.m-new')
  assert.equal(phone.url(), `${mobileBase}/`, '비밀이 든 주소 조각은 바로 지운다')
  await page.waitForSelector('[data-testid=mobile-device][data-online=yes]')
  assert.equal(await page.locator('[data-testid=mobile-pairing]').count(), 0, '쓴 QR은 사라진다')
  // 폰도 PC 설정의 밝기를 따른다(붙을 때 받고, 바꾸면 바로)
  assert.equal(await phone.evaluate(() => document.documentElement.dataset['theme']), 'light', '붙을 때 PC의 밝기(밝게)를 받는다')
  await value(page, 'settings.set', { theme: 'dark' })
  await phone.waitForFunction(() => document.documentElement.dataset['theme'] === 'dark')
  assert.equal(await phone.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(15, 23, 42)', '어둡게면 폰 배경도 어둡다')
  await value(page, 'settings.set', { theme: 'light' })
  await phone.waitForFunction(() => document.documentElement.dataset['theme'] === 'light')
  assert.equal(await phone.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(248, 250, 252)', '밝게면 폰 배경도 밝다')
  // 여기서도 시험용 에이전트를 쓴다(앞 단계가 명령을 claude로 되돌려 두어, 그대로면 이 컴퓨터의 진짜 Claude Code를 부른다)
  await value(page, 'settings.set', { agentCommand: agentCmd })
  // 폰의 새 대화에서도 AI를 고른다
  await phone.click('.m-new')
  await phone.waitForSelector('.m-agents [data-agent=claude][aria-checked=true]')
  await phone.click('.m-agents [data-agent=codex]')
  await phone.waitForSelector('.m-agents [data-agent=codex][aria-checked=true]')
  await phone.screenshot({ path: join(shots, '17n0-phone-pick-agent.png') })
  await phone.fill('.m-input textarea', 'e2e-phone-codex')
  await phone.click('.m-send')
  await phone.waitForSelector('.m-turn.done .m-md p:has-text("e2e-codex-answer")', { timeout: 20_000 })
  await phone.waitForSelector('.m-tab:not([hidden]) .m-head .m-sub:has-text("Codex")')
  await phone.click('.m-tab:not([hidden]) .m-back')
  // 폰에서도 단계 목록이 체크되며 보인다
  await phone.click('.m-new')
  await phone.fill('.m-input textarea', 'e2e-todos 폰에서 시킴')
  await phone.click('.m-send')
  await phone.waitForSelector('[data-testid=m-todos][data-done="1"] li.doing:has-text("정한 것 표로 만들기")', { timeout: 20_000 })
  await phone.waitForSelector('.m-tab:not([hidden]) .m-head .m-sub:has-text("Claude Code · Opus 5.5")')
  await phone.screenshot({ path: join(shots, '17n8-phone-todos.png') })
  await phone.waitForSelector('.m-turn.done:has-text("e2e-todos-done") [data-testid=m-todos][data-done="3"]', { timeout: 20_000 })
  // 머리 줄의 이름을 누르면 이 대화의 모델을 고른다
  await phone.click('[data-testid=m-model-open]')
  await phone.waitForSelector('[data-testid=m-model][data-model=haiku]')
  // 닫기 단추로 고르지 않고 닫는다. 목록이 길면 시트 안에서만 스크롤되고 닫기는 늘 보인다
  await phone.click('[data-testid=m-model-sheet] [data-testid=m-sheet-close]')
  await phone.waitForSelector('[data-testid=m-model-sheet]', { state: 'detached' })
  await phone.waitForSelector('.m-tab:not([hidden]) .m-head .m-sub:has-text("Claude Code · Opus 5.5")')
  await phone.click('[data-testid=m-model-open]')
  await phone.waitForSelector('[data-testid=m-model][data-model=haiku]')
  const longSheet = await phone.evaluate(() => {
    const list = document.querySelector('[data-testid=m-model-sheet] .m-models')!
    const one = list.querySelector('[data-testid=m-model]')!
    const added = Array.from({ length: 30 }, () => list.appendChild(one.cloneNode(true)) as Element)
    list.scrollTop = list.scrollHeight
    const last = added.at(-1)!.getBoundingClientRect()
    const x = document.querySelector('[data-testid=m-sheet-close]')!.getBoundingClientRect()
    const r = { scrolled: list.scrollTop > 0, last: last.bottom <= innerHeight, close: x.top >= 0 && x.bottom <= innerHeight, above: document.querySelector('[data-testid=m-model-sheet]')!.getBoundingClientRect().top > 0 }
    return r
  })
  assert.deepEqual(longSheet, { scrolled: true, last: true, close: true, above: true }, '모델이 많아도 끝까지 스크롤되고 닫기가 보인다')
  await phone.screenshot({ path: join(shots, '17n9b-phone-model-long.png') })
  await phone.evaluate(() => {
    const list = document.querySelector('[data-testid=m-model-sheet] .m-models')!
    ;[...list.children].slice(-30).forEach((x) => x.remove())
    list.scrollTop = 0
  })
  await phone.screenshot({ path: join(shots, '17n9-phone-model.png') })
  await phone.click('[data-testid=m-model][data-model=haiku]')
  await phone.waitForSelector('.m-tab:not([hidden]) .m-head .m-sub:has-text("Claude Code · Haiku 5.5")')
  await phone.click('.m-tab:not([hidden]) .m-back')
  // 사용 한도에 닿으면 폰에도 PC와 같은 카드: 풀리는 시각, 자동으로 이어 하기, 다시 시도
  await phone.click('.m-new')
  await phone.fill('.m-input textarea', 'e2e-plimit 폰에서')
  await phone.click('.m-send')
  await phone.waitForSelector('[data-testid=m-limit-card]', { timeout: 20_000 })
  assert.ok(((await phone.textContent('[data-testid=m-limit-when]')) ?? '').includes('풀립니다'), '폰에도 풀리는 시각이 보인다')
  await phone.click('[data-testid=m-limit-auto]')
  await until('폰에서 자동 계속 켬', async () => await phone.isChecked('[data-testid=m-limit-auto]'))
  await phone.screenshot({ path: join(shots, '17n10-phone-limit.png') })
  await phone.click('[data-testid=m-limit-auto]')
  await until('폰에서 자동 계속 끔', async () => !(await phone.isChecked('[data-testid=m-limit-auto]')))
  await phone.click('[data-testid=m-limit-retry]')
  await phone.waitForSelector('[data-testid=m-limit-retried]', { timeout: 20_000 })
  await phone.waitForSelector('.m-turn.done .m-md p:has-text("e2e-plimit-ok")', { timeout: 20_000 })
  await phone.click('.m-tab:not([hidden]) .m-back')
  // 폰에서도 보여 준 그림이 답 아래에 펼쳐지고, 누르면 크게 보며 옆으로 넘긴다
  await phone.click('.m-new')
  await phone.fill('.m-input textarea', 'e2e-shots 폰에서 아이콘')
  await phone.click('.m-send')
  await phone.waitForSelector('.m-turn.done:has-text("e2e-shots-done") [data-testid=m-shots][data-count="3"]', { timeout: 20_000 })
  await phone.locator('[data-testid=m-turn-show]').last().scrollIntoViewIfNeeded()
  await until('폰의 그림 셋', async () => (await phone.locator('[data-testid=m-shot] .m-shot[data-state=ready] img').count()) === 3)
  await phone.screenshot({ path: join(shots, '17o1-phone-shots.png') })
  await phone.locator('[data-testid=m-shot]').nth(1).click()
  await phone.waitForSelector('[data-testid=m-show-viewer]:has-text("icon-b.png"):has-text("2/3")')
  await phone.locator('[data-testid=m-slide][data-state=ready]').nth(0).waitFor()
  await until('폰에서 크게', async () => (await phone.locator('[data-testid=m-slide]').nth(1).getAttribute('data-state')) === 'ready')
  await phone.screenshot({ path: join(shots, '17o2-phone-shot-big.png') })
  await phone.evaluate("(() => { const e = document.querySelector('.m-slides'); e.scrollLeft = e.clientWidth * 2 })()")
  await phone.waitForSelector('[data-testid=m-show-viewer]:has-text("wide.png"):has-text("3/3")')
  await phone.click('[data-testid=m-show-viewer] .m-back')
  await phone.click('[data-testid=m-turn-show][data-kind=markdown]')
  await phone.waitForSelector('[data-testid=m-show-text]:has-text("e2e-shots-table")')
  await phone.click('[data-testid=m-show-text] .m-back')
  await phone.click('.m-tab:not([hidden]) .m-back')
  rmSync(join(vault, 'e2e-shots'), { recursive: true })
  // 폰에서도 모드를 고른다: 계획만으로 계획을 받고, "이대로 진행"을 누르면 보통으로 같은 대화에 이어 실행한다
  await phone.click('.m-new')
  await phone.click('[data-testid=m-act-mode]')
  await phone.waitForSelector('[data-testid=m-mode-default][aria-checked=true]')
  await phone.screenshot({ path: join(shots, '17n6-phone-mode.png') })
  await phone.click('[data-testid=m-mode-plan]')
  await phone.waitForSelector('[data-testid=m-act-mode].on')
  await phone.fill('.m-input textarea', 'e2e-mode 폰에서 계획')
  await phone.click('.m-send')
  await phone.waitForSelector('.m-turn.done:has-text("e2e-mode pm=plan write=blocked plannote=1") [data-testid=m-plan-proceed]', { timeout: 20_000 })
  await phone.screenshot({ path: join(shots, '17n7-phone-plan.png') })
  await phone.click('[data-testid=m-plan-proceed]')
  await phone.waitForSelector('.m-turn.done:has(.m-ask:has-text("위 계획대로 진행해 줘.")) .m-md p:has-text("e2e-answer")', { timeout: 20_000 })
  assert.equal(await phone.locator('[data-testid=m-plan-proceed]').count(), 0, '진행하면 단추가 없어진다')
  assert.equal(await phone.locator('.m-turn-mode').count(), 1, '진행한 차례는 보통으로 돈다')
  assert.equal(await phone.locator('[data-testid=m-act-mode].on').count(), 0)
  await phone.click('.m-tab:not([hidden]) .m-back')
  await phone.click('.m-new')
  await phone.fill('.m-input textarea', 'e2e-phone-ask 폰에서 보냄')
  await phone.click('.m-send')
  await phone.waitForSelector('.m-turn .m-ask:has-text("e2e-phone-ask")')
  await phone.waitForSelector('.m-turn.done .m-md p:has-text("e2e-answer")', { timeout: 20_000 })
  await phone.screenshot({ path: join(shots, '17n-phone-conversation.png') })
  // 승인: PC의 창과 같은 것을 고를 수 있고, 단추의 글이 쪼개지지 않는다. 폰에서 거부하면 PC의 창도 닫힌다
  for (const [name, args, wide] of [
    // 긴 주소: 한글은 풀어 보이고, 두 줄만 보이다가 누르면 다 보인다
    ['web_view', { url: `${siteUrl}/form?where=nexearch&query=${encodeURIComponent('페이커 검색 결과')}&list=${'abcdefgh'.repeat(30)}` }, 'm-approval-session'],
    ['note_create', { title: 'e2e 폰 승인', body: Array.from({ length: 40 }, (_, i) => `줄 ${i}`).join('\n') }, 'm-approval-always'],
  ] as const) {
    const asked = agent.callTool({ name, arguments: args })
    await phone.waitForSelector(`[data-testid=${wide}]`)
    await page.waitForSelector('[data-testid=approval]')
    assert.equal(await phone.locator('.m-approval dt').count(), await page.locator('[data-testid=approval] dt').count(), 'PC와 같은 항목이 보인다')
    for (const id of ['m-approval-deny', 'm-approval-allow']) assert.ok((await phone.locator(`[data-testid=${id}]`).boundingBox())!.height < 50, `단추의 글은 한 줄: ${id}`)
    await phone.screenshot({ path: join(shots, `17n3-phone-approval-${name}.png`) })
    if (name === 'web_view') {
      await page.screenshot({ path: join(shots, '17n4-approval-long-link.png') })
      for (const [w, link] of [[phone, 'm-approval-link'], [page, 'approval-link']] as const) {
        const box = async () => (await w.locator(`[data-testid=${link}]`).boundingBox())!
        const tall = async () => (await box()).height
        const clipped = await tall()
        assert.ok(clipped < 45 && (await box()).width > 250, `긴 주소는 칸을 다 쓰는 두 줄: ${clipped}`)
        await w.click(`[data-testid=${link}-more]`)
        assert.ok((await tall()) > clipped, '누르면 다 보인다')
      }
      await phone.screenshot({ path: join(shots, '17n5-phone-approval-link-open.png') })
    }
    await phone.click('[data-testid=m-approval-deny]')
    assert.ok((await asked).isError, '폰에서 거부')
    await page.waitForSelector('[data-testid=approval]', { state: 'detached' })
  }
  // 아티팩트: 폰에서도 모아 보고 전체 화면으로 쓴다(같은 격리 프레임)
  await phone.click('.m-tab:not([hidden]) .m-back')
  await phone.click('[data-testid=m-artifacts-open]')
  await phone.click('[data-testid=m-artifacts] button:has-text("e2e 새 이름")')
  const phoneArt = phone.frameLocator('[data-testid=m-artifact] [data-testid=artifact-frame]')
  await phoneArt.locator('h1:has-text("e2e-page-one")').waitFor()
  await phone.waitForSelector('[data-testid=m-artifact] [data-testid=artifact-frame][data-state=ready]')
  // 격리 프레임은 따로 도는 프로세스라, 막 뜬 순간의 누름은 프레임 대신 품은 화면에 떨어질 때가 있다: 어디로 갔는지 남기고 다시 누른다
  await phone.evaluate("window.__e2eTap = { host: 0, want: 0 }; addEventListener('mousedown', () => window.__e2eTap.host++, true); addEventListener('message', (e) => { if (e.data && e.data.type === 'want') window.__e2eTap.want++ })")
  for (let i = 1; ; i++) {
    await phoneArt.locator('#b').click()
    const got = await phoneArt.locator('#b:has-text("count 1")').waitFor({ timeout: 3000 }).then(() => true, () => false)
    if (got) break
    const seen = `${JSON.stringify(await phone.evaluate('window.__e2eTap'))} ${await phoneArt.locator('#b').textContent()}`
    console.log(`  폰 아티팩트 단추가 눌리지 않음(${i}번째): ${seen}`)
    assert.ok(i < 4, `폰 아티팩트 단추: ${seen}`)
  }
  assert.equal(await phoneArt.locator('body').evaluate((b) => b.dataset.blocked), 'connect-src', '폰에서도 바깥에 닿지 못한다')
  await phone.screenshot({ path: join(shots, '17n2-phone-artifact.png') })
  await phone.click('[data-testid=m-artifact-prev]')
  await phoneArt.locator('h1:has-text("e2e-page-two")').waitFor()
  await phone.click('[data-testid=m-artifact] .m-back')
  await phone.screenshot({ path: join(shots, '17n1-phone-artifacts.png') })
  await phone.click('.m-tab:not([hidden]) .m-back')
  await phone.click('.m-list li button:has-text("e2e-phone-ask")')
  await phone.waitForSelector('.m-turn.done .m-md p:has-text("e2e-answer")')
  // PC의 대화 목록에도 같은 대화가 있다
  const phoneThreads = await value<{ title: string }[]>(page, 'agent.threads', { project: 'default' })
  assert.ok(phoneThreads.some((x) => x.title.includes('e2e-phone-ask')), '폰에서 맡긴 대화가 PC에 남는다')
  // 사진을 붙여 이어서 맡긴다(조각으로 올려 PC의 첨부가 된다)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  await phone.locator('.m-tab:not([hidden]) input[type=file]').setInputFiles({ name: 'e2e-photo.png', mimeType: 'image/png', buffer: png })
  await phone.waitForSelector('.m-chip.ok:has-text("e2e-photo.png")')
  await phone.fill('.m-tab:not([hidden]) .m-input textarea', 'e2e-phone-photo')
  await phone.click('.m-tab:not([hidden]) .m-send')
  await phone.waitForSelector('.m-turn .m-ask:has-text("e2e-phone-photo"):has-text("e2e-photo.png")')
  const photoRun = (await value<AgentRun[]>(page, 'agent.runs')).find((r) => r.ask === 'e2e-phone-photo')
  assert.deepEqual(photoRun?.attach?.map((x) => x.name), ['e2e-photo.png'], '폰에서 붙인 사진이 차례의 첨부가 된다')
  await phone.waitForSelector('.m-turn.done:has(.m-ask:has-text("e2e-phone-photo"))', { timeout: 20_000 })
  // 폰 알림: 종을 눌러 켜면 푸시 서버로 확인 알림이 가고, 폰이 화면을 떠난 사이 AI가 답하면 알린다.
  // 시험 창의 브라우저에는 푸시 서버가 없어 구독만 흉내 낸다(잠금과 서비스 워커는 test/mobile-push.test.ts)
  const phoneKey = createECDH('prime256v1')
  phoneKey.generateKeys()
  const phoneSub = JSON.stringify({ endpoint: `${pushOrigin}/e2e-phone`, p256dh: phoneKey.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') })
  // 글로 넘긴다(tsx가 함수에 넣는 도우미가 폰 화면에는 없다)
  await phone.evaluate(`(() => {
    const s = ${phoneSub}
    PushManager.prototype.getSubscription = async () => null
    PushManager.prototype.subscribe = async () => ({ endpoint: s.endpoint, options: {}, unsubscribe: async () => true, toJSON: () => ({ keys: { p256dh: s.p256dh, auth: s.auth } }) })
    Notification.requestPermission = async () => 'granted'
  })()`)
  await phone.click('.m-tab:not([hidden]) .m-back')
  await phone.click('[data-testid=m-bell]')
  await phone.waitForSelector('[data-testid=m-push-sheet]')
  await phone.screenshot({ path: join(shots, '17v-phone-push.png') })
  await phone.click('[data-testid=m-push-set]')
  await phone.waitForSelector('[data-testid=m-bell][data-state=on]')
  await phone.click('[data-testid=m-push-sheet] .ghost')
  assert.equal(pushed.length, 1, '켜면 확인 알림이 하나 간다')
  assert.equal(pushed[0].encoding, 'aes128gcm')
  await page.waitForSelector('[data-testid=mobile-device-push]')
  await page.screenshot({ path: join(shots, '17w-settings-mobile-push.png') })
  await phone.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await new Promise((r) => setTimeout(r, 300))
  const pushRun = await value<AgentRun>(page, 'agent.run', { kind: 'task', prompt: 'e2e-push-ask', title: 'e2e-push', project: 'default', ask: 'e2e-push-ask', thread: 'new' })
  await until('AI가 답하면 폰 알림', () => pushed.length === 2)
  await phone.evaluate((go) => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { go } }))
  }, `work:default:${pushRun.thread}`)
  await phone.waitForSelector('.m-tab:not([hidden]) .m-turn.done:has(.m-ask:has-text("e2e-push-ask"))', { timeout: 20_000 })
  // 노트 탭: 최근 고친 노트를 읽는다
  await phone.click('[data-testid=m-tab-notes]')
  await phone.click('[data-testid=m-note-row] >> nth=0')
  await phone.waitForSelector('[data-testid=m-note] .m-md')
  await phone.screenshot({ path: join(shots, '17o-phone-note.png') })
  // 파일 탭: 이름과 내용으로 찾고, Word 문서를 뷰어로 그리고, 한글은 글로 읽고, 파일을 AI에게 맡긴다
  await phone.click('[data-testid=m-tab-files]')
  await phone.waitForSelector('[data-testid=m-file-row]')
  await phone.fill('[data-testid=m-file-search]', '보고')
  await phone.click('[data-testid=m-file-row]:has-text("보고 문서.docx")')
  await phone.waitForSelector('[data-testid=m-file-doc][data-ready=yes]', { timeout: 30_000 })
  const phoneDoc = phone.frames().find((f) => f.url().includes('/viewer/index.html'))!
  await phoneDoc.waitForSelector('section.docx:has-text("분기 보고서")')
  assert.equal(await phoneDoc.evaluate(() => window.origin), 'null', '폰의 문서 뷰어는 출처 없는 프레임에서 돈다')
  await phone.screenshot({ path: join(shots, '17s-phone-file.png') })
  await phone.click('.m-tab:not([hidden]) .m-back')
  await phone.click('[data-testid=m-file-row]:has-text("보고 한글.hwp") >> nth=0')
  await phone.waitForSelector('[data-testid=m-file-text]:has-text("한글 문서 미리보기")', { timeout: 30_000 })
  await phone.click('.m-tab:not([hidden]) .m-back')
  await phone.fill('[data-testid=m-file-search]', '견적 계약')
  await phone.click('[data-testid=m-file-row]:has-text("견적 계약.pdf")')
  await phone.waitForSelector('[data-testid=m-file-doc][data-ready=yes]', { timeout: 30_000 })
  await phone.click('[data-testid=m-file-give]')
  await phone.waitForSelector('.m-chip.ok:has-text("견적 계약.pdf")')
  await phone.fill('.m-tab:not([hidden]) .m-input textarea', 'e2e-phone-file')
  await phone.click('.m-tab:not([hidden]) .m-send')
  await phone.waitForSelector('.m-turn.done:has(.m-ask:has-text("e2e-phone-file"):has-text("견적 계약.pdf"))', { timeout: 20_000 })
  // 일정 탭
  await phone.click('[data-testid=m-tab-calendar]')
  await phone.waitForSelector('[data-testid=m-calendar]')
  // 플러그인 탭 > 데이터베이스: PC에서 저장한 쿼리를 찾아 조회로만 실행한다(가짜 InfluxDB). 바꾸는 글은 막는다
  {
    const { influx, seenInflux, influxPort } = await fakeInflux()
    const src = await value<{ id: string }>(page, 'db.saveSource', { name: 'e2e 폰 DB', kind: 'influx1', host: '127.0.0.1', port: influxPort, ssl: 'off' })
    await value(page, 'db.saveQuery', { source: src.id, name: '오늘 CPU', description: 'web1의 CPU 사용률', sql: 'SELECT * FROM "telegraf".."cpu"' })
    await value(page, 'db.saveQuery', { source: src.id, name: '측정값 지우기', sql: 'DROP MEASUREMENT "cpu"' })
    await phone.click('[data-testid=m-tab-plugins]')
    await phone.click('[data-testid=m-plugin-db]')
    await phone.waitForSelector('[data-testid=m-db-query]:has-text("오늘 CPU")')
    await phone.fill('[data-testid=m-db-find]', 'web1')
    await until('설명으로 찾는다', async () => (await phone.locator('[data-testid=m-db-query]').count()) === 1)
    await phone.screenshot({ path: join(shots, '17za-phone-db-queries.png') })
    await phone.click('[data-testid=m-db-query]:has-text("오늘 CPU")')
    await phone.click('[data-testid=m-db-run]')
    await phone.waitForSelector('[data-testid=m-db-result] td:has-text("web1")')
    await phone.screenshot({ path: join(shots, '17zb-phone-db-result.png') })
    await phone.click('.m-tab:not([hidden]) .m-back')
    await phone.fill('[data-testid=m-db-find]', '')
    await phone.click('[data-testid=m-db-query]:has-text("측정값 지우기")')
    await phone.click('[data-testid=m-db-run]')
    await phone.waitForSelector('[data-testid=m-db-error]:has-text("막음")')
    assert.ok(!seenInflux.some((x) => x.q.startsWith('DROP')), '폰에서 바꾸는 글은 서버에 가지 않았다')
    // 저장한 쿼리를 고쳐서 실행하면 고친 글이 서버로 가고, 저장한 쿼리는 그대로다
    await phone.click('.m-tab:not([hidden]) .m-back')
    await phone.click('[data-testid=m-db-query]:has-text("오늘 CPU")')
    await phone.fill('[data-testid=m-db-sql]', 'SELECT "usage" FROM "telegraf".."cpu" WHERE time > now() - 1h')
    await phone.waitForSelector('[data-testid=m-db-revert]')
    await phone.click('[data-testid=m-db-run]')
    await phone.waitForSelector('[data-testid=m-db-result] td:has-text("web1")')
    assert.ok(seenInflux.some((x) => x.q.startsWith('SELECT "usage"')), '고친 글로 실행했다')
    assert.equal((await value<{ sql: string }[]>(page, 'db.savedQueries', { source: src.id })).find((x) => x.sql.includes('cpu"'))!.sql, 'SELECT * FROM "telegraf".."cpu"', '저장한 쿼리는 그대로')
    await phone.click('[data-testid=m-db-revert]')
    await until('저장한 SQL로 되돌린다', async () => (await phone.inputValue('[data-testid=m-db-sql]')) === 'SELECT * FROM "telegraf".."cpu"')
    // 새 쿼리: 데이터 소스를 골라 직접 쓴 SQL을 실행한다. 바꾸는 글은 여기서도 막는다
    await phone.click('.m-tab:not([hidden]) .m-back')
    await phone.click('[data-testid=m-db-new]')
    await phone.selectOption('[data-testid=m-db-pick]', src.id)
    await phone.fill('[data-testid=m-db-sql]', 'SELECT * FROM "telegraf".."cpu" LIMIT 1')
    await phone.click('[data-testid=m-db-run]')
    await phone.waitForSelector('[data-testid=m-db-result] td:has-text("web1")')
    await phone.screenshot({ path: join(shots, '17zc-phone-db-new-query.png') })
    await phone.fill('[data-testid=m-db-sql]', 'DROP MEASUREMENT "cpu"')
    await phone.click('[data-testid=m-db-run]')
    await phone.waitForSelector('[data-testid=m-db-error]:has-text("막음")')
    assert.ok(!seenInflux.some((x) => x.q.startsWith('DROP')), '폰에서 직접 쓴 바꾸는 글도 서버에 가지 않았다')
    await phone.click('.m-tab:not([hidden]) .m-back')
    await phone.click('[data-testid=m-db-new]')
    assert.equal(await phone.inputValue('[data-testid=m-db-sql]'), 'DROP MEASUREMENT "cpu"', '새 쿼리는 쓰던 글을 기억한다')
    await phone.fill('[data-testid=m-db-sql]', '')
    await phone.click('.m-tab:not([hidden]) .m-back')
    await phone.click('.m-tab:not([hidden]) .m-back')
    await phone.waitForSelector('[data-testid=m-plugins]')
    await value(page, 'db.removeSource', { source: src.id })
    influx.close()
  }
  // 플러그인 탭 > 폰 화면이 있는 플러그인(spec 14): PC가 주는 화면을 격리 프레임에 띄우고, 명령은 PC에서 돌고, draft는 폰 작업 탭의 입력 칸을 채운다
  {
    // 서명 없는 Sidekick은 개발자 모드에서만 돈다(앞에서 껐다). 꺼져 있는 동안은 폰 목록에도 없다
    await phone.click('[data-testid=m-tab-work]')
    await phone.click('[data-testid=m-tab-plugins]')
    await phone.waitForSelector('[data-testid=m-plugin-db]')
    assert.equal(await phone.locator('[data-testid=m-plugin-sidekick]').count(), 0, '돌 수 없는 플러그인은 폰에 보이지 않는다')
    await value(page, 'settings.set', { pluginDev: true })
    await phone.click('[data-testid=m-tab-work]')
    await phone.click('[data-testid=m-tab-plugins]')
    await phone.waitForSelector('[data-testid=m-plugin-sidekick]:has-text("Sidekick")')
    const said: string[] = []
    phone.on('console', (m) => said.push(`${m.type()}: ${m.text()}`.slice(0, 300)))
    await phone.click('[data-testid=m-plugin-sidekick]')
    await phone.waitForSelector('[data-testid=m-plugin-page][data-state=ready]', { timeout: 20_000 }).catch(async (e: unknown) => {
      const r = await fetch(`${mobileBase}/plugin/sidekick/index.html`).catch(() => undefined)
      console.error('폰 플러그인 진단:', JSON.stringify({ state: await phone.getAttribute('[data-testid=m-plugin-page]', 'data-state').catch(() => null), src: await phone.getAttribute('[data-testid=m-plugin-frame]', 'src').catch(() => null), frames: phone.frames().map((f) => f.url()), status: r?.status, headers: r && Object.fromEntries(r.headers), said }))
      throw e
    })
    const fr = phone.frameLocator('[data-testid=m-plugin-frame]')
    await fr.locator('#where:has-text("Phone")').waitFor()
    const notes = (await value<unknown[]>(page, 'note.list')).length
    await until('노트 수를 PC의 명령으로 받아 그린다', async () => (await fr.locator('#count').textContent()) === String(notes))
    assert.equal(await phone.getAttribute('[data-testid=m-plugin-frame]', 'sandbox'), 'allow-scripts', '격리 프레임')
    // 격리 프레임 안에서는 폰 웹 앱의 저장 공간(연결 키)에 닿지 못한다
    assert.equal(await phone.frames().find((f) => f.url().includes('/plugin/sidekick/'))!.evaluate(function () {
      try {
        return String(localStorage.length)
      } catch {
        return 'blocked'
      }
    }), 'blocked')
    await phone.screenshot({ path: join(shots, '17zd-phone-plugin.png') })
    await fr.locator('#ask').click()
    await phone.waitForSelector('[data-testid=m-tab-work][aria-current=page]')
    await until('작업 탭의 새 대화 입력 칸이 채워진다(보내지 않는다)', async () => /Which ones should I tidy up first\?/.test(await phone.inputValue('.m-tab:not([hidden]) .m-input textarea').catch(() => '')))
    await phone.screenshot({ path: join(shots, '17ze-phone-plugin-draft.png') })
    await phone.fill('.m-tab:not([hidden]) .m-input textarea', '')
    await phone.click('[data-testid=m-tab-plugins]')
    await phone.click('.m-tab:not([hidden]) .m-back')
    await phone.waitForSelector('[data-testid=m-plugins]')
    // 뒤의 단계는 개발자 모드가 꺼진 채로 본다
    await value(page, 'settings.set', { pluginDev: false })
  }
  // 채팅 탭: PC에서 워크스페이스를 만들면 바로 보이고, 글·태그·양식을 보낸다(끝나면 워크스페이스를 지운다)
  await phone.click('[data-testid=m-tab-chat]')
  await phone.waitForSelector('[data-testid=m-channels]:has-text("워크스페이스가 아직 없습니다")')
  assert.equal((await value<Settings>(page, 'settings.get')).sync.listening, null, '워크스페이스가 없으면 포트를 열지 않는다')
  const phoneWs = (await value<WorkspaceInfo>(page, 'ws.create', { name: 'e2e 폰 팀', userName: '폰주인', password: 'e2e-pass' })).id
  await value(page, 'ws.setAi', { ws: phoneWs, on: true })
  const phoneCh = (await value<{ id: string }>(page, 'chat.createChannel', { ws: phoneWs, name: '배포' })).id
  await value(page, 'chat.saveGroup', { ws: phoneWs, name: '개발팀', users: (await value<{ user: string }[]>(page, 'ws.members', { ws: phoneWs })).map((m) => m.user) })
  await value(page, 'wsnote.create', { ws: phoneWs, title: '배포 안내', content: '안내 글' })
  await value(page, 'chat.saveForm', {
    ws: phoneWs,
    channel: phoneCh,
    shared: true,
    name: '배포 승인서',
    description: '올리기 전에 보냅니다',
    fields: [
      { id: 'what', label: '내용', type: 'text', required: true },
      { id: 'day', label: '날짜', type: 'date' },
      { id: 'kind', label: '종류', type: 'radio', options: ['정기', '긴급'] },
      { id: 'who', label: '승인할 사람', type: 'person', required: true },
      { id: 'ready', label: '점검을 마쳤음', type: 'check' },
    ],
    flow: { who: ['who'], buttons: [{ id: 'ok', label: '승인', style: 'primary', actions: [{ type: 'reply', text: '승인했습니다.' }, { type: 'link', url: 'https://example.com/e2e-flow' }] }, { id: 'no', label: '반려', style: 'danger' }] },
  })
  const phoneTab = phone.locator('.m-app > .m-tab:not([hidden])')
  const phoneBox = phoneTab.locator('.m-input textarea')
  // 채널 목록은 "채널"과 "다이렉트 메시지"로 나뉜다
  await phone.waitForSelector('[data-testid=m-channels] li.m-sec:has-text("채널")')
  // DM은 + 로 사람을 골라 시작한다(이 워크스페이스에는 나뿐이라 고를 사람이 없다고 보인다)
  await phone.click('[data-testid=m-dm-add]')
  await phone.waitForSelector('[data-testid=m-dm-sheet] [data-testid=m-dm-people]:has-text("다른 멤버가 아직 없습니다")')
  assert.equal(await phone.isDisabled('[data-testid=m-dm-open]'), true, '고른 사람이 없으면 열지 못한다')
  await phone.click('[data-testid=m-dm-sheet] .m-sheet-head button')
  await phone.waitForSelector('[data-testid=m-dm-sheet]', { state: 'detached' })
  await phone.click('[data-testid=m-channels] li button:has-text("배포")')
  await phone.waitForSelector('[data-testid=m-messages]')
  // @를 치면 사람과 그룹, #을 치면 채널과 공유 노트가 뜨고, 누르면 이름이 들어간다
  await phoneBox.click()
  await phoneBox.pressSequentially('e2e-phone-chat @개발')
  await phone.click('[data-testid=m-tags] li:has-text("@개발팀")')
  await phoneBox.pressSequentially('#배포')
  await phone.waitForSelector('[data-testid=m-tags] li:has-text("#배포 안내")')
  await phone.screenshot({ path: join(shots, '17y-phone-tags.png') })
  await phone.click('[data-testid=m-tags] li:has-text("#배포 안내")')
  assert.equal(await phoneBox.inputValue(), 'e2e-phone-chat @개발팀 #배포 안내 ', '고른 이름이 들어간다')
  assert.ok(await phoneBox.evaluate((el) => el === document.activeElement), '고른 뒤에도 입력 칸에 커서가 있다')
  await phone.waitForSelector('[data-testid=m-tags]', { state: 'detached' })
  await phone.click('.m-tab:not([hidden]) .m-send')
  const tagMsg = phone.locator('[data-testid=m-message]:has-text("e2e-phone-chat")')
  await tagMsg.locator('.m-mention:has-text("@개발팀")').waitFor()
  const sent = (await value<{ text: string; mentionNames: string[]; refs: { kind: string }[] }[]>(page, 'chat.search', { query: 'e2e-phone-chat', ws: phoneWs }))[0]
  assert.deepEqual([sent.mentionNames.includes('개발팀'), sent.refs.map((r) => r.kind)], [true, ['note']], '폰에서 쓴 태그가 PC의 채팅에서도 멘션과 링크다')
  // 이모지 반응: 😊 단추로 골라 달고, 다시 누르면 뗀다. :이름을 치면 이모지 후보가 뜬다
  await tagMsg.locator('[data-testid=m-react-add]').click()
  await phone.waitForSelector('[data-testid=m-react-sheet]')
  await phone.screenshot({ path: join(shots, '17y0-phone-react-sheet.png') })
  // 맨 아래 묶음(기타)까지 내려 보면 입력 칸·아래 탭에 가리지 않고 눌린다
  const lastEmoji = phone.locator('[data-testid=m-react-sheet] button:has-text("💤")')
  await lastEmoji.scrollIntoViewIfNeeded()
  assert.ok(
    await lastEmoji.evaluate(function (el) {
      const r = el.getBoundingClientRect()
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el
    }),
    '이모지 창의 맨 아래 것도 가리지 않는다',
  )
  await phone.click('[data-testid=m-react-sheet] button:has-text("👍")')
  await tagMsg.locator('[data-testid=m-react][aria-pressed=true]:has-text("👍 1")').waitFor()
  const reacted = (await value<{ reactions: { emoji: string; mine: boolean }[] }[]>(page, 'chat.search', { query: 'e2e-phone-chat', ws: phoneWs }))[0]
  assert.deepEqual(reacted.reactions.map((r) => [r.emoji, r.mine]), [['👍', true]], '폰에서 단 반응이 PC에도 있다')
  await tagMsg.locator('[data-testid=m-react]:has-text("👍")').click()
  await tagMsg.locator('[data-testid=m-react]').waitFor({ state: 'detached' })
  await phoneBox.pressSequentially(':thumbs')
  await phone.click('[data-testid=m-tags] li:has-text("👍")')
  assert.equal(await phoneBox.inputValue(), '👍', ':이름으로 고른 이모지가 들어간다')
  await phoneBox.fill('')
  await tagMsg.locator('.m-ref:has-text("#배포 안내")').click()
  await phone.waitForSelector('[data-testid=m-note]:has-text("안내 글")')
  await phone.click('[data-testid=m-tab-chat]')
  // 양식: /로도 단추로도 연다. 빠진 항목은 알려 주고, 채워 보내면 카드와 응답 단추가 보인다
  await phoneBox.fill('/양식')
  await phone.click('[data-testid=m-tags] li:has-text("양식 보내기")')
  await phone.waitForSelector('[data-testid=m-forms]')
  await phone.screenshot({ path: join(shots, '17y1-phone-forms.png') })
  await phone.click('[data-testid=m-form-item]:has-text("배포 승인서")')
  await phone.click('[data-testid=m-form-send]')
  await phone.waitForSelector('[data-testid=m-field-0].bad .m-err')
  await phone.fill('[data-testid=m-field-0] input', 'e2e-form 1.2 배포')
  await phone.fill('[data-testid=m-field-1] input', '2027-01-05')
  await phone.check('[data-testid=m-field-2] label:has-text("긴급") input')
  await phone.click('[data-testid=m-field-3] button:has-text("폰주인")')
  await phone.check('[data-testid=m-field-4] input')
  await phone.screenshot({ path: join(shots, '17y2-phone-form-fill.png') })
  const tooWide = () => phone.evaluate(() => [...document.querySelectorAll('.m-tab:not([hidden]) *')].filter((x) => x.getBoundingClientRect().right > innerWidth + 1 && !x.closest('.m-ranges')).map((x) => x.className).slice(0, 5))
  assert.deepEqual(await tooWide(), [], '양식이 화면 폭을 넘지 않는다')
  await phone.click('[data-testid=m-form-send]')
  await phone.waitForSelector('[data-testid=m-form-fill]', { state: 'detached' })
  const card = phone.locator('[data-testid=m-message]:has([data-testid=m-form-card])')
  for (const text of ['배포 승인서', 'e2e-form 1.2 배포', '긴급', '@폰주인']) await card.locator(`[data-testid=m-form-card]:has-text("${text}")`).waitFor()
  await phone.screenshot({ path: join(shots, '17y3-phone-form-card.png') })
  phone.once('dialog', (d) => void d.accept())
  await card.locator('[data-testid=m-flow-button]:has-text("승인")').click()
  await card.locator('[data-testid=m-flow-done]:has-text("승인")').waitFor()
  await card.locator('a[href="https://example.com/e2e-flow"]').waitFor()
  // 스레드에서도 태그와 양식 단추가 있다
  await card.locator('.m-replies').click()
  await phone.waitForSelector('[data-testid=m-message]:has-text("승인했습니다.")')
  await phoneBox.pressSequentially('@폰')
  await phone.waitForSelector('[data-testid=m-tags] li:has-text("@폰주인")')
  await phone.click('[data-testid=m-act-form]')
  await phone.waitForSelector('[data-testid=m-form-item]')
  await phone.mouse.click(20, 60)
  await phone.waitForSelector('[data-testid=m-forms]', { state: 'detached' })
  await phone.screenshot({ path: join(shots, '17p-phone-chat.png') })
  // 예약: 작업 탭의 시계에서 걸고(#으로 자료를 붙이고), 지금 돌리고, 끄고, 지운다
  await phone.click('[data-testid=m-tab-work]')
  if (!(await phone.locator('[data-testid=m-schedules-open] >> visible=true').count())) await phoneTab.locator('.m-back >> visible=true').click()
  await phone.click('[data-testid=m-schedules-open]')
  await phone.click('[data-testid=m-sched-new]')
  await phone.fill('[data-testid=m-sched-name]', 'e2e 폰 예약')
  await phone.locator('[data-testid=m-sched-prompt]').pressSequentially('e2e-phone-sched 정리해 줘 #')
  await phone.waitForSelector('[data-testid=m-ref]:has-text("배포")')
  await phone.click('.m-ranges button >> nth=2')
  await phone.screenshot({ path: join(shots, '17z-phone-ref-picker.png') })
  // › 로 채널 안으로: 양식과 메시지가 있다
  await phone.click('.m-pick-row:has-text("배포") [data-testid=m-ref-into]')
  await phone.waitForSelector('[data-testid=m-ref]:has-text("배포 승인서")')
  await phone.waitForSelector('[data-testid=m-ref]:has-text("e2e-phone-chat")')
  await phone.locator('[data-testid=m-refs] .m-back').click()
  await phone.click('[data-testid=m-ref]:has-text("배포")')
  await phone.waitForSelector('[data-testid=m-sched-ref]:has-text("배포")')
  assert.equal(await phone.inputValue('[data-testid=m-sched-prompt]'), 'e2e-phone-sched 정리해 줘 ', '고르면 친 #은 빠진다')
  // 사람: @ 단추. 나뿐이라 그룹만 있다
  await phone.click('[data-testid=m-sched-at-sign]')
  await phone.click('[data-testid=m-ref]:has-text("@개발팀")')
  assert.equal(await phone.locator('[data-testid=m-sched-ref]').count(), 2)
  await phone.fill('[data-testid=m-sched-time]', '08:30')
  await phone.click('.m-days button >> nth=1')
  assert.deepEqual(await tooWide(), [], '예약 화면이 폭을 넘지 않는다')
  await phone.screenshot({ path: join(shots, '17z1-phone-schedule-edit.png') })
  await phone.click('[data-testid=m-sched-save]')
  const mySched = phone.locator('[data-testid=m-sched]:has-text("e2e 폰 예약")')
  await mySched.waitFor()
  await phone.screenshot({ path: join(shots, '17z2-phone-schedules.png') })
  const schedOf = async () => (await value<AgentSchedule[]>(page, 'agent.schedules')).find((x) => x.name === 'e2e 폰 예약')
  const phoneSched = (await schedOf())!
  assert.deepEqual([phoneSched.when, phoneSched.refs?.map((r) => r.kind), phoneSched.refs?.[0].range, phoneSched.enabled], [{ kind: 'time', at: '08:30', days: [1] }, ['channel', 'group'], '7d', true], '폰에서 건 예약이 PC에 그대로 있다')
  await mySched.locator('[data-testid=m-sched-toggle]').click()
  await until('폰에서 예약을 끈다', async () => (await schedOf())?.enabled === false)
  assert.equal((await schedOf())?.refs?.length, 2, '끄고 켜도 붙인 것은 그대로')
  await mySched.locator('[data-testid=m-sched-run]').click()
  await phone.waitForSelector('.m-tab:not([hidden]) .m-turn.done:has(.m-ask:has-text("e2e 폰 예약"))', { timeout: 20_000 })
  await phoneTab.locator('.m-back').click()
  await phone.click('[data-testid=m-schedules-open]')
  await mySched.locator('[data-testid=m-sched-edit]').click()
  phone.once('dialog', (d) => void d.accept())
  await phone.click('[data-testid=m-sched-remove]')
  await mySched.waitFor({ state: 'detached' })
  assert.equal(await schedOf(), undefined)
  await phoneTab.locator('.m-back').click()
  // 작업 탭 대화에서도 #·@로 자료를 붙이고 / 로 할 일을 고른다(PC 작업 탭과 같다)
  await phone.click('.m-new')
  const phoneAsk = phone.locator('.m-tab:not([hidden]) .m-input textarea')
  await phoneAsk.pressSequentially('/')
  await phone.waitForSelector('[data-testid=m-slash-item]')
  await phoneAsk.fill('')
  await phoneAsk.pressSequentially('e2e-phone-ref 정리해 줘 #')
  await phone.click('[data-testid=m-ref]:has-text("배포")')
  await phone.waitForSelector('[data-testid=m-ref-chip]:has-text("배포")')
  assert.equal(await phoneAsk.inputValue(), 'e2e-phone-ref 정리해 줘 ', '고르면 친 #은 빠진다')
  // # 단추로도 열리고(뒤로 닫음), @는 쳐서 연다
  await phone.click('[data-testid=m-ref-open]')
  await phone.locator('[data-testid=m-refs] .m-back').click()
  await phoneAsk.pressSequentially('@')
  await phone.click('[data-testid=m-ref]:has-text("@개발팀")')
  assert.equal(await phoneAsk.inputValue(), 'e2e-phone-ref 정리해 줘 @개발팀 ', '사람·그룹은 글에 @이름으로 남는다')
  assert.equal(await phone.locator('[data-testid=m-ref-chip]').count(), 2)
  await phone.screenshot({ path: join(shots, '17z2-phone-work-refs.png') })
  await phone.click('.m-tab:not([hidden]) .m-send')
  // 채널도 사람도 대화에 이름으로 남고, 보내면 칩은 비워진다
  await phone.waitForSelector('.m-turn:has(.m-ask:has-text("e2e-phone-ref")) .m-steer-tag:has-text("배포")')
  await phone.waitForSelector('.m-turn:has(.m-ask:has-text("e2e-phone-ref")) .m-steer-tag:has-text("@개발팀")')
  assert.equal(await phone.locator('[data-testid=m-ref-chip]').count(), 0)
  await phone.waitForSelector('.m-turn.done:has(.m-ask:has-text("e2e-phone-ref"))', { timeout: 20_000 })
  await phoneTab.locator('.m-back').click()
  await phone.click('[data-testid=m-tab-chat]')
  assert.equal((await value<{ result: string }>(page, 'ws.leave', { ws: phoneWs })).result, 'left')
  // 나간 워크스페이스를 채팅 화면이 다시 읽다가 "찾을 수 없습니다"를 띄우지 않는다
  await page.waitForTimeout(700)
  assert.equal(await page.locator('.toast.error:has-text("SYNC-0401")').count(), 0, '워크스페이스에서 나가도 오류 알림이 뜨지 않는다')
  // 연결을 끊으면 폰은 새 QR을 기다린다
  await page.click('[data-testid=mobile-device-remove]')
  await page.waitForSelector('[data-testid=mobile-devices-empty]')
  await phone.waitForSelector('.m-empty')
  // 홈 화면 앱처럼 주소로 열 수 없을 때: PC에 뜬 연결 코드를 폰에 쳐서 잇는다
  await page.click('[data-testid=mobile-pair]')
  const code = (await page.textContent('[data-testid=mobile-code]'))!.trim()
  await phone.fill('[data-testid=m-code]', 'ABCDE-23456')
  await phone.click('[data-testid=m-code-go]')
  await phone.waitForSelector('.m-empty:has-text("코드가 틀렸거나 지났습니다")')
  await phone.fill('[data-testid=m-code]', code.toLowerCase())
  await phone.click('[data-testid=m-code-go]')
  await phone.waitForSelector('.m-nav')
  await page.waitForSelector('[data-testid=mobile-device][data-online=yes]')
  // 폰에서 연결 끊기: 어느 탭에서나 머리 줄 끝의 단추로. 취소하면 그대로고, 끊으면 PC의 폰 목록에서도 사라진다
  for (const tab of ['chat', 'calendar', 'notes', 'files', 'work']) {
    await phone.click(`[data-testid=m-tab-${tab}]`)
    // 대화·노트 안에는 없다: 앞에서 연 것이 있으면 뒤로
    const here = phone.locator('.m-app > .m-tab:not([hidden])')
    await here.locator('.m-head >> visible=true').waitFor()
    if (!(await here.locator('[data-testid=m-leave] >> visible=true').count())) await here.locator('.m-head .m-back >> visible=true').click()
    const box = await phone.locator('.m-app > .m-tab:not([hidden]) [data-testid=m-leave]').boundingBox()
    const wide = await phone.evaluate(() => innerWidth)
    assert.ok(box && box.width >= 40 && box.x + box.width <= wide, `${tab} 탭의 끊기 단추가 화면 안에 있다: ${JSON.stringify(box)} / ${wide}`)
  }
  await phone.click('.m-app > .m-tab:not([hidden]) [data-testid=m-leave]')
  await phone.waitForSelector('[data-testid=m-leave-sheet]')
  await phone.screenshot({ path: join(shots, '17x-phone-leave.png') })
  await phone.click('[data-testid=m-leave-sheet] .m-btn.ghost')
  await phone.waitForSelector('[data-testid=m-leave-sheet]', { state: 'detached' })
  await phone.waitForSelector('.m-app > .m-tab:not([hidden]) .m-dot.ready')
  await phone.click('.m-app > .m-tab:not([hidden]) [data-testid=m-leave]')
  await phone.click('[data-testid=m-leave-go]')
  await phone.waitForSelector('[data-testid=m-code]')
  await page.waitForSelector('[data-testid=mobile-devices-empty]')
  assert.equal(await phone.evaluate(() => localStorage.getItem('krillspace-mobile-1')), null, '끊으면 폰의 기기 키가 없어진다')
  await phone.close()
  // 중계 서버: 주소·토큰을 넣으면 QR이 중계 주소를 가리키고, 폰 웹 앱이 /r/<방>/ 아래에서 열려 중계를 거쳐 붙는다
  const relayToken = 'e2e-relay-token-0123456789'
  const relay = await startRelay({ port: 0, host: '127.0.0.1', token: relayToken })
  try {
    const relayUrl = `http://127.0.0.1:${relay.port}`
    assert.equal(await page.isChecked('[data-testid=mobile-via-tailscale]'), true)
    // 연결 방법에서 중계 서버를 고르면 주소·토큰 칸이 나오고, 저장하면 그 길로 바뀐다
    await page.click('[data-testid=mobile-via-relay]')
    await page.fill('[data-testid=mobile-relay-url]', relayUrl)
    await page.fill('[data-testid=mobile-relay-token]', relayToken)
    await page.click('[data-testid=mobile-relay-save]')
    await page.waitForSelector('[data-testid=mobile-relay][data-state=idle]')
    assert.equal((await value<MobileStatus>(page, 'mobile.status')).via, 'relay')
    assert.equal(await page.locator('[data-testid=mobile-address]').count(), 0, '고른 길의 상태만 보인다')
    await page.click('[data-testid=mobile-pair]')
    await page.waitForSelector('[data-testid=mobile-relay][data-state=online]')
    const relayPair = (await value<MobileStatus>(page, 'mobile.status')).pairing!.url
    assert.match(relayPair, new RegExp(`^${relayUrl}/r/[0-9a-f]{32}/#p=`), 'QR은 중계 주소')
    await page.screenshot({ path: join(shots, '17q-settings-mobile-relay.png') })
    const relayBase = relayPair.split('/#')[0]
    await app.evaluate(({ BrowserWindow }, url) => {
      const w = new BrowserWindow({ width: 390, height: 780, webPreferences: { partition: 'e2e-phone-relay' } })
      void w.loadURL(url)
    }, relayPair)
    const rphone = await until('중계를 거친 폰 창', () => app.windows().find((w) => w.url().startsWith(relayBase)))
    await rphone.waitForSelector('.m-new')
    await page.waitForSelector('[data-testid=mobile-device][data-online=yes]')
    await page.waitForSelector('[data-testid=mobile-count]:has-text("1/5")')
    await page.screenshot({ path: join(shots, '17r-settings-mobile-relay-phone.png') })
    await rphone.click('.m-new')
    await rphone.fill('.m-input textarea', 'e2e-relay-ask 중계로 보냄')
    await rphone.click('.m-send')
    await rphone.waitForSelector('.m-turn.done:has(.m-ask:has-text("e2e-relay-ask"))', { timeout: 20_000 })
    // 문서 뷰어도 중계를 거쳐 /r/<방>/viewer/에서 뜬다
    await rphone.click('[data-testid=m-tab-files]')
    await rphone.fill('[data-testid=m-file-search]', '견적 계약')
    await rphone.click('[data-testid=m-file-row]:has-text("견적 계약.pdf")')
    await rphone.waitForSelector('[data-testid=m-file-doc][data-ready=yes]', { timeout: 30_000 })
    // PC에 닿지 않으면(중계에서 떠남) 폰에서 연결을 끊고 처음부터 할 수 있다: 중계가 보이는 꺼짐 쪽과, 열려 있던 웹 앱의 띠에서
    rphone.on('dialog', (d) => void d.accept())
    const leave = async () => {
      await page.click('[data-testid=mobile-via-tailscale]')
      await rphone.waitForSelector('[data-testid=m-forget]', { timeout: 20_000 })
    }
    await leave()
    await rphone.screenshot({ path: join(shots, '17t-phone-reconnect.png') })
    await rphone.reload()
    await rphone.waitForSelector('#off')
    await rphone.screenshot({ path: join(shots, '17u-phone-offline.png') })
    await rphone.click('#forget')
    await rphone.waitForSelector('#done')
    assert.equal(await rphone.evaluate(() => localStorage.getItem('krillspace-mobile-1')), null, '끊으면 폰의 기기 키가 없어진다')
    await page.click('[data-testid=mobile-via-relay]')
    await until('다시 시도하면 연결 코드 칸', async () => {
      await rphone.reload()
      return rphone.locator('[data-testid=m-code]').waitFor({ timeout: 1500 }).then(() => true, () => false)
    }, 20_000)
    await page.click('[data-testid=mobile-device-remove]')
    await page.waitForSelector('[data-testid=mobile-devices-empty]')
    await page.click('[data-testid=mobile-pair]')
    // 틀린 코드는 중계를 거쳐도 거절로 알아듣고 멈춘다(끝없이 다시 붙지 않는다)
    await rphone.fill('[data-testid=m-code]', 'ABCDE-23456')
    await rphone.click('[data-testid=m-code-go]')
    await rphone.waitForSelector('.m-empty:has-text("코드가 틀렸거나 지났습니다")')
    await rphone.fill('[data-testid=m-code]', (await page.textContent('[data-testid=mobile-code]'))!.trim())
    await rphone.click('[data-testid=m-code-go]')
    await rphone.waitForSelector('.m-nav')
    await page.waitForSelector('[data-testid=mobile-device][data-online=yes]')
    await leave()
    await rphone.click('[data-testid=m-forget]')
    await rphone.waitForSelector('[data-testid=m-code]')
    await page.click('[data-testid=mobile-via-relay]')
    await rphone.close()
    await page.click('[data-testid=mobile-device-remove]')
    await page.waitForSelector('[data-testid=mobile-devices-empty]')
    await page.click('[data-testid=mobile-relay-remove]')
    await page.waitForSelector('[data-testid=mobile-via-tailscale]:checked')
    await page.waitForSelector('[data-testid=mobile-address]')
  } finally {
    await relay.close()
  }
  await value(page, 'settings.set', { agentCommand: 'claude' })
  await page.click('[data-testid=settings-tab-files]')
  // 윈도우는 임시 폴더를 짧은 이름(RUNNER~1)으로 주고 앱은 긴 이름을 보이므로, 끝의 두 칸으로 찾는다
  // has-text 안에서는 \가 이스케이프로 읽히므로 hasText(그대로의 글)로 찾는다
  await page.locator('[data-testid=settings-roots] li', { hasText: join(basename(dirname(filesDir)), basename(filesDir)) }).waitFor()
  assert.equal(await page.isDisabled('[data-testid=settings-root-add]'), true)
  // 시험 폴더는 환경 변수로 고정돼 하위 폴더까지 훑는다(체크 상자는 잠김). 내용 색인은 다 만들어져 있다
  assert.equal(await page.isChecked('[data-testid=settings-root-deep]'), true)
  assert.equal(await page.isDisabled('[data-testid=settings-root-deep]'), true)
  assert.equal(await page.isChecked('[data-testid=settings-content-index]'), true)
  await page.waitForSelector('[data-testid=settings-content-state][data-state=done]')
  await page.screenshot({ path: join(shots, '42-settings-files.png') })
  await page.click('[data-testid=settings-tab-ai]')
  await page.waitForSelector('[data-testid=settings-ai]:has-text("연결 대기 중")')
  // 단축키: 누르고 새 키를 누르면 바뀌고, 다른 단축키가 쓰는 키는 거절(CORE-0020), 모두 기본값으로 돌린다
  await page.click('[data-testid=settings-tab-keys]')
  const shortcut = (id: string) => value<{ shortcuts: Record<string, string> }>(page, 'settings.get').then((x) => x.shortcuts[id])
  await page.click('[data-testid="shortcut-key-agent.ask"]')
  await page.waitForSelector('[data-testid="shortcut-key-agent.ask"]:has-text("키를 누르세요")')
  await page.keyboard.press('ControlOrMeta+J')
  await until('작업판 묻기 단축키 바꿈', async () => (await shortcut('agent.ask')) === 'CmdOrCtrl+J')
  await page.click('[data-testid="shortcut-key-note.new"]')
  await page.keyboard.press('ControlOrMeta+K')
  await page.waitForSelector('text=다른 단축키가 이미 이 키를 사용하고')
  assert.equal(await shortcut('note.new'), 'CmdOrCtrl+N', '겹치는 키는 받지 않았다')
  await page.click('[data-testid="shortcut-off-tab.close"]')
  await until('탭 닫기 단축키 끔', async () => (await shortcut('tab.close')) === '')
  // 전역 여부: 단축키마다 지구본으로 켜고 끈다. 화면 한 곳에서만 듣는 것에는 없고, 실행 환경이 정해 둔 것은 바꾸지 못한다
  const globals = () => value<{ globals: { on: Record<string, boolean>; failed: string[]; fixed: string[] } }>(page, 'settings.get').then((x) => x.globals)
  assert.equal(await page.locator('[data-testid="shortcut-global-agent.ask"]').count(), 0)
  assert.equal(await page.getAttribute('[data-testid="shortcut-global-event.quick"]', 'aria-checked'), 'true', '빠른 일정 추가는 기본이 전역')
  assert.ok(await page.locator('[data-testid="shortcut-global-event.quick"]').isDisabled(), '시험 환경이 꺼 둔 단축키')
  assert.equal(await page.getAttribute('[data-testid="shortcut-global-focus.prev"]', 'aria-checked'), 'false')
  // 다른 프로그램과 겹치지 않을 키로 바꾼 뒤에 전역으로 켠다(OS에 걸리거나, 걸지 못하면 그렇다고 알린다)
  await page.click('[data-testid="shortcut-key-focus.prev"]')
  await page.keyboard.press('Control+Alt+Shift+F11')
  // (맥은 Ctrl, 다른 OS는 CmdOrCtrl로 적힌다)
  const farKey = await until('이전 영역 단축키 바꿈', async () => {
    const k = await shortcut('focus.prev')
    return k.endsWith('Alt+Shift+F11') && k
  })
  await page.click('[data-testid="shortcut-global-focus.prev"]')
  await until('이전 영역 단축키를 전역으로', async () => (await globals()).on['focus.prev'] === true)
  await page.waitForSelector('[data-testid="shortcut-global-focus.prev"][aria-checked=true]')
  const osHas = () => app.evaluate(({ globalShortcut }, key) => globalShortcut.isRegistered(key), farKey)
  assert.ok((await osHas()) || (await globals()).failed.includes('focus.prev'), 'OS에 걸렸거나 걸지 못했다고 알린다')
  await page.hover('[data-testid=shortcut-global-help]')
  await page.screenshot({ path: join(shots, '17b-settings-keys-global.png') })
  await page.click('[data-testid="shortcut-global-focus.prev"]')
  await until('다시 앱 창에서만', async () => (await globals()).on['focus.prev'] === false && !(await osHas()))
  await page.click('[data-testid="shortcut-global-focus.prev"]')
  await until('모두 초기화 앞에 다시 전역', async () => (await globals()).on['focus.prev'] === true)
  await page.screenshot({ path: join(shots, '17-settings-keys.png') })
  // 오류 알림이 떠 있어도 그 아래의 단추를 누를 수 있다(윈도우의 작은 창에서 알림이 "모두 초기화"를 가렸다)
  assert.equal(await page.$eval('.toasts', (el) => getComputedStyle(el).pointerEvents), 'none')
  await page.click('[data-testid=shortcuts-reset-all]')
  await until('단축키 모두 기본값', async () => (await shortcut('agent.ask')) === 'CmdOrCtrl+Enter' && (await shortcut('tab.close')) === 'CmdOrCtrl+W')
  await until('전역 여부도 기본값', async () => (await globals()).on['focus.prev'] === false && !(await osHas()))
  await page.click('[data-testid=settings-tab-diag]')
  assert.match((await page.textContent('[data-testid=settings-version]')) ?? '', /^\d+\.\d+\.\d+/)
  await page.click('[data-testid=settings-debug] label:has-text("터미널")')
  await until('터미널 debug 로그', async () => ((await value<{ debugModules: string[] }>(page, 'diag.summary')).debugModules ?? []).includes('term'))
  await until('터미널 debug 로그 표시', () => page.isChecked('[data-testid=settings-debug] label:has-text("터미널") input'))
  await page.screenshot({ path: join(shots, '18-settings-diag.png') })
  await page.click('[data-testid=settings-debug] label:has-text("터미널")')
  await until('터미널 debug 로그 끄기', async () => !((await value<{ debugModules: string[] }>(page, 'diag.summary')).debugModules ?? []).includes('term'))
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  // 메뉴(Cmd/Ctrl+,)로도 열린다
  await menu('settings.open')
  await page.waitForSelector('[data-testid=settings]')
  await page.selectOption('[data-testid=settings-theme]', 'dark')
  await until('어두운 화면', isDark)
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  const set = await value<Settings>(page, 'settings.get')
  assert.deepEqual([set.theme, set.notify, set.term.fontSize], ['dark', false, 16])
  assert.deepEqual(set.locked, ['vault', 'scanRoots', 'shell', 'syncPort', 'lan', 'quickKey'])
  // 고정된 설정은 명령으로도 바꾸지 못하고, 설정 명령은 AI의 도구가 아니다
  const fixed = await invokeOn(page, 'settings.set', { syncPort: 50001 })
  assert.equal(fixed.ok ? '' : fixed.error.code, 'CORE-0016')
  const cmds = await value<{ id: string; uiOnly: boolean }[]>(page, 'core.commands')
  for (const c of cmds.filter((c) => c.id.startsWith('settings.') || c.id.startsWith('backup.'))) assert.equal(c.uiOnly, true, `화면 전용이어야 함: ${c.id}`)
  // 윈도우는 검색 도구(Everything)를 고르는 명령이 하나 더 있다. 단축키 둘(setShortcut·setShortcutGlobal). 옮기기는 전체 백업(backup.*)으로 바뀜
  assert.equal(cmds.filter((c) => c.id.startsWith('settings.')).length, process.platform === 'win32' ? 11 : 10)
  assert.equal(cmds.filter((c) => c.id.startsWith('backup.')).length, 7)
  const onDisk = JSON.parse(readFileSync(join(data, 'settings.json'), 'utf8')) as Record<string, unknown>
  assert.deepEqual([onDisk['theme'], onDisk['notify'], onDisk['termFontSize'], onDisk['shell'], onDisk['syncPort']], ['dark', false, 16, undefined, undefined])

  // 앞의 시험이 일부러 낸 오류의 알림이 쌓여 있으면 작은 창(윈도우 시험)에서 터미널을 가려 누를 수 없다
  const closeErrorToasts = async () => {
    while (await page.locator('.toast.error').count()) await page.locator('.toast.error button:has-text("닫기")').first().click()
  }

  step('터미널 탭을 더 열 수 있고, 셸이 끝나면 그 터미널의 토큰은 무효가 된다')
  await closeErrorToasts()
  await page.click('[data-testid=terminal] button[aria-label="새 터미널"]')
  await until('둘째 터미널', async () => (await value<unknown[]>(page, 'term.list')).length === 2)
  await until('둘째 터미널의 탭', async () => (await page.locator('.term-tab').count()) === 2)

  step('터미널 탭: 보지 않는 탭의 작업이 끝나면 점으로 알리고, 이름과 순서를 바꾼다')
  const tabTitles = async () => (await value<{ title: string }[]>(page, 'term.list')).map((x) => x.title)
  // 실패하면 상태가 어떻게 바뀌었는지 보도록 터미널 모듈의 debug 로그를 켠다
  await value(page, 'diag.setDebug', { module: 'term', on: true })
  await page.click('.term-tab:has-text("터미널 1")')
  await page.click('[data-testid=terminal] .term-host:visible .xterm')
  await page.keyboard.type('for i in 1 2 3 4 5 6 7 8 9 10 11 12; do echo tick-$i; sleep 0.25; done\n')
  await page.click('.term-tab:has-text("터미널 2")')
  await page.waitForSelector('.term-tab[data-state=working]:has-text("터미널 1")')
  await page.waitForSelector('.term-tab[data-state=done]:has-text("터미널 1")')
  // debug에서는 터미널 입력도 기록되므로 바로 끈다(뒤에서 입력이 기록되지 않는지 본다)
  await value(page, 'diag.setDebug', { module: 'term', on: false })
  await page.screenshot({ path: join(shots, '19-term-tabs.png') })
  // 그 탭에 입력하면 표시를 거둔다
  await page.click('.term-tab:has-text("터미널 1")')
  await page.click('[data-testid=terminal] .term-host:visible .xterm')
  await page.keyboard.type('\n')
  await page.waitForSelector('.term-tab[data-state=idle]:has-text("터미널 1")')
  // 오른쪽 단추 메뉴의 "이름 바꾸기"로도 바꾼다
  await page.click('.term-tab:has-text("터미널 2")', { button: 'right' })
  await page.click('[data-testid=term-menu-rename]')
  await page.fill('.term-name', '빌드 서버')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.term-tab:has-text("빌드 서버")')
  assert.deepEqual(await tabTitles(), ['터미널 1', '빌드 서버'])
  await page.dragAndDrop('.term-tab:has-text("빌드 서버")', '.term-tab:has-text("터미널 1")')
  await until('탭 순서', async () => (await tabTitles()).join() === '빌드 서버,터미널 1')
  assert.deepEqual(await page.locator('.term-tab .term-title').allTextContents(), ['빌드 서버', '터미널 1'])
  // 메뉴의 "다음 터미널"(Ctrl+Tab)로 옆 탭으로 간다
  const activeTab = () => page.locator('.term-tab.on .term-title').textContent()
  const tabBefore = await activeTab()
  await menu('term.next')
  await until('다음 터미널', async () => (await activeTab()) !== tabBefore)
  await menu('term.prev')
  await until('이전 터미널', async () => (await activeTab()) === tabBefore)
  await page.click('.term-tab:has-text("터미널 1")')
  await page.click('[data-testid=terminal] .term-host:visible .xterm')
  await page.keyboard.type('exit\n')
  await page.waitForSelector('.term-tab.ended:has-text("터미널 1")')
  assert.equal(await httpStatus(mcpUrl, { Authorization: `Bearer ${mcpToken}` }), 401)
  await agent.close().catch(() => undefined)
  await page.click('.term-tab.ended .term-x')
  await until('끝난 터미널 닫기', async () => (await value<unknown[]>(page, 'term.list')).length === 1)
  // 화면에서 보낸 것처럼 꾸민 입력도 끝난 세션에는 들어가지 않는다
  const late = await invokeOn(page, 'term.write', { id: termId, data: 'x' })
  assert.equal(late.ok ? '' : late.error.code, 'TERM-0004')

  step('터미널 칸: 탭 안에서 옆·아래로 나누고 크기를 바꾼다. 패널은 오른쪽에 둘 수 있고 위치와 크기를 기억한다')
  type Tabs = { sessions: { id: string }[]; layout: Record<string, unknown>[] }
  const tabsNow = () => value<Tabs>(page, 'term.tabs')
  const paneOn = async (n: number) => ((await page.locator('.term-pane').nth(n).getAttribute('class')) ?? '').includes(' on')
  await page.click('[data-testid=term-split-row]')
  await until('칸 둘', async () => (await page.locator('.term-pane').count()) === 2)
  await until('새 칸이 입력을 받음', () => paneOn(1))
  assert.equal(await page.locator('.term-tab').count(), 1)
  await page.waitForSelector('.term-tab .term-count:has-text("2")')
  await page.click('.term-pane.on .xterm')
  await page.keyboard.type('echo pane-$((20+3))\n')
  await until('새 칸에 그려짐', async () => ((await page.textContent('.term-pane.on .xterm-rows')) ?? '').includes('pane-23'))
  assert.ok(!((await page.locator('.term-pane').first().locator('.xterm-rows').textContent()) ?? '').includes('pane-23'), '옆 칸에는 그려지지 않는다')
  await page.click('[data-testid=term-split-col]')
  await until('칸 셋', async () => (await page.locator('.term-pane').count()) === 3)
  const laid = await tabsNow()
  assert.equal(laid.sessions.length, 3)
  assert.equal(laid.layout.length, 1)
  assert.deepEqual([laid.layout[0]['dir'], (laid.layout[0]['b'] as Record<string, unknown>)['dir']], ['row', 'col'])
  // 경계를 끌면 두 칸의 크기가 바뀐다
  const bar = (await page.locator('.term-split.row > .term-divider').first().boundingBox())!
  const firstPane = () => page.locator('.term-pane').first().boundingBox().then((b) => b!.width)
  const paneBefore = await firstPane()
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2)
  await page.mouse.down()
  await page.mouse.move(bar.x + 150, bar.y + bar.height / 2, { steps: 5 })
  await page.mouse.up()
  await until('분할 비율', async () => ((await tabsNow()).layout[0]['ratio'] as number) > 0.55)
  assert.ok((await firstPane()) > paneBefore + 100, '첫 칸이 넓어진다')
  await page.screenshot({ path: join(shots, '20-term-split.png') })
  // 메뉴의 "다음 칸"으로 같은 탭의 옆 칸으로 간다
  await until('셋째 칸이 입력을 받음', () => paneOn(2))
  await menu('term.paneNext')
  await until('첫 칸으로', () => paneOn(0))
  await menu('term.panePrev')
  await until('다시 셋째 칸으로', () => paneOn(2))
  // 칸을 닫으면 남은 칸이 자리를 차지한다
  await page.click('.term-pane.on .term-x')
  await until('칸 둘로', async () => (await page.locator('.term-pane').count()) === 2 && (await tabsNow()).sessions.length === 2)

  // 패널을 오른쪽에 둔다
  const boxOf = async (sel: string) => (await page.locator(sel).boundingBox())!
  const bottomBox = await boxOf('[data-testid=terminal]')
  await page.click('[data-testid=term-dock]')
  await page.waitForSelector('[data-testid=terminal][data-dock=right]')
  const rightBox = await boxOf('[data-testid=terminal]')
  const mainBox = await boxOf('main.main')
  assert.ok(rightBox.height > bottomBox.height + 100 && Math.abs(rightBox.height - mainBox.height) < 2, '오른쪽에서는 위아래를 다 쓴다')
  assert.ok(Math.abs(rightBox.x + rightBox.width - (mainBox.x + mainBox.width)) < 2 && rightBox.width < mainBox.width * 0.6, '오른쪽 가장자리에 붙는다')
  // 가장자리를 끌어 넓힌다
  const grip = await boxOf('[data-testid=term-grip]')
  await page.mouse.move(grip.x + grip.width / 2, grip.y + Math.min(200, grip.height / 2))
  await page.mouse.down()
  await page.mouse.move(grip.x - 120, grip.y + Math.min(200, grip.height / 2), { steps: 5 })
  await page.mouse.up()
  await until('패널 크기', async () => (await boxOf('[data-testid=terminal]')).width > rightBox.width + 100)
  const savedPanel = () => JSON.parse(readFileSync(join(data, 'settings.json'), 'utf8')) as { termDock?: string; termSize?: number }
  await until('위치와 크기 저장', async () => savedPanel().termDock === 'right' && (savedPanel().termSize ?? 0) > 0.45)
  await until('터미널이 칸에 맞춰짐', async () => {
    const host = await boxOf('.term-pane.on .term-host')
    const rows = await boxOf('.term-pane.on .xterm-screen')
    // 늘 보이는 스크롤 막대(17px까지)와 글자 한 칸이 안 되는 나머지(10px쯤)가 남는다
    return rows.width <= host.width + 1 && rows.width > host.width - 40
  })
  await page.screenshot({ path: join(shots, '21-term-right.png') })
  await page.click('.term-pane.on .term-x')
  await until('칸 하나로', async () => (await page.locator('.term-pane').count()) === 1 && (await page.locator('.term-pane-head').count()) === 0)

  step('터미널 묶음: 탭을 작업별로 묶고 목록에서 오간다. 폴더 묶음의 터미널은 그 폴더에서 뜬다')
  await closeErrorToasts()
  type Grouped = { sessions: { id: string; group: string; title: string }[]; groups: { id: string; title: string; folder: boolean }[] }
  const grouped = () => value<Grouped>(page, 'term.tabs')
  const groupCount = (name: string) => page.locator(`.term-group:has-text("${name}") .term-count`).textContent()
  const shownText = async () => (await page.textContent('[data-testid=terminal] .term-pane .xterm-rows')) ?? ''
  // 묶음이 하나뿐이면 목록은 숨겨져 있다
  assert.equal(await page.locator('[data-testid=term-groups]').count(), 0)
  await page.click('[data-testid=term-groups-toggle]')
  await page.waitForSelector('[data-testid=term-groups] .term-group.on:has-text("묶음 1")')
  // 폴더를 골라 묶음을 만든다(폴더는 OS 창에서만 고른다)
  const projDir = join(root, 'billing-api')
  mkdirSync(projDir)
  await app.evaluate(({ dialog }, dir) => {
    const d = dialog as unknown as { showOpenDialog: unknown; realOpen?: unknown }
    d.realOpen = d.showOpenDialog
    d.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, projDir)
  await page.click('[data-testid=term-group-pick]')
  await page.waitForSelector('.term-group.on:has-text("billing-api")')
  await app.evaluate(({ dialog }) => {
    const d = dialog as unknown as { showOpenDialog: unknown; realOpen?: unknown }
    d.showOpenDialog = d.realOpen
  })
  // 탭 줄에는 지금 묶음의 탭만 보인다
  await until('새 묶음의 탭만', async () => (await page.locator('.term-tab').count()) === 1)
  assert.equal(await page.locator('.term-tab:has-text("터미널 3")').count(), 0)
  await page.click('[data-testid=terminal] .term-pane .xterm')
  await page.keyboard.type('basename "$PWD"; echo grp-$((50+5))\n')
  await until('묶음의 폴더에서 뜸', async () => /billing-api[\s\S]*grp-55/.test(await shownText()))
  // 이 묶음에 탭을 더하고, 오래 걸리는 일을 시켜 둔 채 다른 묶음으로 간다
  await page.click('[data-testid=terminal] button[aria-label="새 터미널"]')
  await until('묶음의 탭 둘', async () => (await page.locator('.term-tab').count()) === 2 && (await groupCount('billing-api')) === '2')
  const g2 = (await grouped()).groups[1]
  assert.deepEqual([g2.title, g2.folder, (await grouped()).sessions.filter((x) => x.group === g2.id).length], ['billing-api', true, 2])
  await page.click('[data-testid=terminal] .term-pane .xterm')
  await page.keyboard.type('for i in 1 2 3 4 5 6 7 8 9 10 11 12; do echo grp-tick-$i; sleep 0.25; done\n')
  await page.click('.term-group:has-text("묶음 1")')
  await page.waitForSelector('.term-group.on:has-text("묶음 1")')
  await until('첫 묶음의 탭', async () => (await page.locator('.term-tab .term-title').allTextContents()).join() === '터미널 3')
  // 보지 않는 묶음의 일이 끝나면 묶음의 점으로 알린다
  await page.waitForSelector('.term-group[data-state=done]:has-text("billing-api")')
  await page.screenshot({ path: join(shots, '23-term-groups.png') })
  // 메뉴의 "다음 묶음"으로 간다. 그 묶음에서 마지막에 보던 탭이 보이고 표시가 걷힌다
  await menu('term.groupNext')
  await page.waitForSelector('.term-group.on:has-text("billing-api")')
  await until('묶음의 표시가 걷힘', async () => (await page.locator('.term-group.on').getAttribute('data-state')) === 'idle')
  // 가려져 있던 동안의 출력이 다시 그려진다
  await until('보지 않던 동안의 출력', async () => (await shownText()).includes('grp-tick-12'))
  // 묶음의 이름을 바꾼다
  await page.click('.term-group.on', { button: 'right' })
  await page.click('[data-testid=term-menu-rename]')
  await page.fill('.term-groups .term-name', '결제 작업')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.term-group.on:has-text("결제 작업")')
  // 탭을 끌어 다른 묶음에 놓는다
  await page.dragAndDrop('.term-tab >> nth=0', '.term-group:has-text("묶음 1")')
  await until('탭이 옮겨짐', async () => (await groupCount('묶음 1')) === '2' && (await groupCount('결제 작업')) === '1')
  // 묶음을 닫으면 그 묶음의 터미널이 닫히고, 남은 묶음으로 간다
  await page.click('.term-group:has-text("결제 작업") .term-x')
  await until('묶음 하나로', async () => (await grouped()).groups.length === 1)
  await page.waitForSelector('.term-group.on:has-text("묶음 1")')
  await until('남은 묶음의 탭 둘', async () => (await page.locator('.term-tab').count()) === 2)
  await page.click('.term-tab:not(:has-text("터미널 3")) .term-x')
  await until('탭 하나로', async () => (await grouped()).sessions.length === 1 && (await page.locator('.term-tab').count()) === 1)
  await page.click('[data-testid=term-groups-toggle]')
  await page.waitForSelector('[data-testid=term-groups]', { state: 'detached' })
  await menu('term.toggle')
  await page.waitForSelector('[data-testid=terminal]', { state: 'hidden' })
  await page.click('.notes li:visible:has-text("주간 회의")')
  await page.waitForSelector('.cm-content')

  step('입력 직후 창을 닫아도 내용이 저장된다')
  // 파일 탭의 글 파일 보기(읽기만 하는 편집기)가 숨은 채 남아 있을 수 있어, 보이는 노트 편집기를 누른다
  await page.click(EDITOR)
  await page.keyboard.press(DOC_END)
  await page.keyboard.type('닫기 직전에 친 줄')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.close())
  await until('닫을 때 저장', () => (file(name) ?? '').includes('닫기 직전에 친 줄'))
  // 터미널 하나가 열린 채로 끈다. 셸이 끝난 것을 확인한 뒤에 종료해야 죽지 않는다
  await quit(app, '터미널이 열린 채로')

  step('다시 켜면 같은 노트가 같은 ID로 열린다')
  ;({ app, page } = await launch())
  running = app
  const again = (await page.evaluate(() => window.krillspace.invoke('note.list', {}, 'e2e'))) as { ok: true; value: { id: string; title: string }[] }
  assert.equal(again.value.find((n) => n.title.startsWith('주간 회의'))?.id, weekly.id)
  // 바꿔 둔 설정이 남아 있고, 켤 때부터 어두운 화면이다
  const kept = await value<{ theme: string; notify: boolean; term: { fontSize: number } }>(page, 'settings.get')
  assert.deepEqual([kept.theme, kept.notify, kept.term.fontSize], ['dark', false, 16])
  assert.equal(await page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches), true)
  // 노트에 넣은 파일 링크도 살아 있다
  const fileLink = /krillspace:\/\/file\/f[0-9a-f]{16}/.exec(file('주간 회의_ 12_11.md') ?? '')![0]
  const resolved = (await page.evaluate((l) => window.krillspace.invoke('link.resolve', { link: l }, 'e2e'), fileLink)) as { ok: true; value: { exists: boolean; title: string } }
  assert.deepEqual([resolved.value.exists, resolved.value.title], [true, '견적 도면.png'])
  // 파일 탭의 칸마다 열어 둔 폴더도 되살린다(경로는 앱 데이터의 explorer.json에만)
  const explorer = JSON.parse(readFileSync(join(data, 'explorer.json'), 'utf8')) as { panes: { tabs: string[] }[] }
  assert.ok(explorer.panes[1]?.tabs.includes(join(filesDir, '상자')), '둘째 칸에 열어 둔 폴더가 남아 있다')
  await openFiles(app, page)
  await page.click('[data-testid=file-layout-cols]')
  await page.waitForSelector('[data-testid=file-pane][data-pane="1"] [data-testid=file-crumb].on:has-text("상자")')
  await page.waitForSelector('[data-testid=file-pane][data-pane="1"] li[data-testid=file-row]:has-text("사과.txt")')
  await page.click('[data-testid=file-layout-one]')
  await quit(app, '터미널 없이')

  step('다시 켜면 터미널 탭과 이름, 분할 배치, 열려 있던 패널을 되살린다')
  const savedTerms = () => JSON.parse(readFileSync(join(data, 'terminals.json'), 'utf8')) as { open?: boolean; tabs: Record<string, unknown>[] }
  // 지난번에 탭 하나를 둔 채 패널을 숨기고 껐다. 패널은 닫힌 채로 뜨고, 열면 그 탭이 되살아난다
  assert.deepEqual(savedTerms(), { v: 1, tabs: [{ title: '터미널 3' }] })
  ;({ app, page } = await launch())
  running = app
  assert.equal(await page.locator('[data-testid=terminal]').count(), 0)
  assert.deepEqual(await value<unknown[]>(page, 'term.list'), [])
  await menu('term.toggle')
  await page.waitForSelector('.term-tab:has-text("터미널 3")')
  await page.waitForSelector('[data-testid=terminal] .xterm')
  assert.equal(await page.locator('.term-tab').count(), 1)
  // 옆으로 나누고 새 칸의 이름을 바꾼 채로 끈다
  await page.click('[data-testid=term-split-row]')
  await until('칸 둘', async () => (await page.locator('.term-pane').count()) === 2)
  // 새 칸으로 초점이 옮겨 간 뒤에 이름을 바꾼다(늦게 온 초점이 이름 입력칸을 닫지 않게)
  await until('새 칸에 초점', () => page.evaluate(() => !!document.activeElement?.closest('.term-pane.on') && document.querySelectorAll('.term-pane')[1]?.classList.contains('on')))
  await page.dblclick('.term-pane.on .term-pane-head .term-title')
  await page.fill('.term-name', '로그 보기')
  await page.keyboard.press('Enter')
  await until('남긴 배치', async () => JSON.stringify(savedTerms()) === JSON.stringify({ v: 1, open: true, tabs: [{ dir: 'row', ratio: 0.5, a: { title: '터미널 3' }, b: { title: '로그 보기' } }] }))
  await quit(app, '나눈 터미널이 열린 채로')
  assert.equal(savedTerms().tabs.length, 1, '끄면서 닫은 탭은 남긴 것에서 빼지 않는다')

  ;({ app, page } = await launch())
  running = app
  // 패널이 스스로 열리고(오른쪽에 둔 그대로) 두 칸이 이름과 함께 돌아온다
  await page.waitForSelector('[data-testid=terminal][data-dock=right]')
  await until('되살린 칸 둘', async () => (await page.locator('.term-pane').count()) === 2)
  assert.deepEqual(await page.locator('.term-pane-head .term-title').allTextContents(), ['터미널 3', '로그 보기'])
  assert.deepEqual(await page.locator('.term-tab .term-title').allTextContents(), ['터미널 3'])
  const back = await value<{ sessions: { id: string }[]; layout: Record<string, unknown>[] }>(page, 'term.tabs')
  assert.deepEqual([back.sessions.length, back.layout[0]['dir'], back.layout[0]['ratio']], [2, 'row', 0.5])
  // 새 셸이다: 지난번의 화면은 없고, 입력을 받는다
  await page.click('.term-pane.on .xterm')
  await page.keyboard.type('echo back-$((40+4))\n')
  await until('되살린 칸에서 실행', async () => ((await page.textContent('.term-pane.on .xterm-rows')) ?? '').includes('back-44'))
  assert.ok(!((await page.textContent('[data-testid=terminal]')) ?? '').includes('pane-23'), '지난번의 출력은 되살리지 않는다')
  assert.ok(!readFileSync(join(data, 'terminals.json'), 'utf8').includes('back-'), '남긴 파일에 화면의 내용은 없다')
  await page.screenshot({ path: join(shots, '22-term-restored.png') })
  // 탭을 닫으면 되살릴 것이 없다
  await page.click('.term-tab .term-x')
  await page.waitForSelector('[data-testid=terminal]', { state: 'hidden' })
  await until('남긴 것 없음', async () => JSON.stringify(savedTerms()) === JSON.stringify({ v: 1, tabs: [] }))
  await quit(app, '터미널을 다 닫고')

  // 윈도우에는 HUP 신호가 없고 .sh를 셸로 바로 띄울 수 없어 맥·리눅스에서만 본다
  if (process.platform !== 'win32') {
  step('끝내라는 신호를 무시하는 셸이 열려 있어도 앱은 죽지 않고 끝난다')
  const stubborn = join(root, 'stubborn.sh')
  writeFileSync(stubborn, "#!/bin/sh\ntrap '' HUP\necho stubborn-ready\nwhile :; do sleep 1; done\n")
  chmodSync(stubborn, 0o755)
  env['KRILLSPACE_SHELL'] = stubborn
  ;({ app, page } = await launch())
  running = app
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'term.toggle'))
  await page.waitForSelector('[data-testid=terminal] .xterm')
  // 패널의 위치는 다시 켜도 그대로다
  await page.waitForSelector('[data-testid=terminal][data-dock=right]')
  await until('끝나지 않는 셸 시작', async () => (await termText(page)).includes('stubborn-ready'))
  await quit(app, '끝나지 않는 셸이 열린 채로')
  }

  step('로그는 JSON Lines이고 본문과 절대 경로를 담지 않는다')
  const logDir = join(data, 'logs')
  const lines = readdirSync(logDir)
    .flatMap((f) => readFileSync(join(logDir, f), 'utf8').trim().split('\n'))
    .map((l) => JSON.parse(l) as Record<string, unknown>)
  const raw = JSON.stringify(lines)
  // 터미널에 친 것과 출력, AI의 토큰과 인자는 로그에 없다
  for (const secret of [mcpToken, 'e2e 일정 만들기', 'e2e-42', 'block-42', '에이전트가 쓴 노트', 'conn.txt', 'tick-', '빌드 서버', 'pane-', '로그 보기', 'back-', 'grp-', 'billing', '결제 작업', 'e2e-secret-77', 'FIXTURE_SECRET', 'mcp-fixture', 'echo:안녕', '이슈 서버', 'fixture-server', '노트 세기', 'fixtures/plugins', 'e2e-client-77', 'e2e-cal-secret-77', 'e2e-show', 'outside-e2e', '보고서 본문']) assert.ok(!raw.includes(secret), `로그에 없어야 함: ${secret.slice(0, 12)}`)
  const mcpLines = lines.filter((l) => l['module'] === 'mcp')
  assert.ok(mcpLines.some((l) => l['event'] === 'mcp.connected' && l['peerText'] === 'e2e-agent 0.0.1' && l['term'] === termId), 'mcp.connected 기록')
  // 항상 허용: 저장, 묻지 않은 실행 하나, 지우기
  assert.deepEqual(
    mcpLines.filter((l) => !String(l['command']).startsWith('web.') && (String(l['event']).startsWith('ai.allow.') || l['event'] === 'ai.approval.auto')).map((l) => [l['event'], l['command']]),
    [
      ['ai.allow.saved', 'note.create'],
      ['ai.approval.auto', 'note.create'],
      ['ai.allow.removed', 'note.create'],
      // 작업 탭 AI의 파일 쓰기(묻지 않고 할 일 밖): 항상 허용, 다음은 묻지 않음, 작업 탭에서 거둠
      ['ai.allow.saved', 'agent.Write'],
      ['ai.approval.auto', 'agent.Write'],
      ['ai.allow.removed', 'agent.Write'],
    ],
  )
  assert.ok(lines.some((l) => l['event'] === 'file.extracted' && l['ext'] === 'hwp'), '문서 글 뽑기 기록')
  assert.deepEqual(
    mcpLines.filter((l) => l['event'] === 'ai.approval.closed' && !String(l['command']).startsWith('web.')).map((l) => [String(l['command']).replace(/^ext\.c[0-9a-f]{8}\./, 'ext.'), l['result']]),
    [
      ['note.create', 'allowed'],
      ['note.delete', 'denied'],
      ['note.create', 'allowed'],
      ['note.create', 'denied'],
      ['ai.projectSet', 'allowed'],
      ['ai.projectSet', 'allowed'],
      ['ext.echoText', 'allowed'],
      ['ext.envValue', 'allowed'],
      // 되돌리기 단계에서 에이전트가 노트를 고침
      ['note.update', 'allowed'],
      // 작업 탭 AI의 파일 쓰기(항상 허용을 고름)
      ['agent.Write', 'allowed'],
      // 묻지 않고 모드에서도 앱 기능의 쓰기(노트 만들기)는 묻는다
      ['note.create', 'allowed'],
      // 폰에서 거부
      ['note.create', 'denied'],
    ],
  )
  // 앱 브라우저 조작: 이번만 허용, 이 작업 동안 허용, 멈춘 뒤 다시 물어 거부, 폰에서 거부. 그 사이 열두 번은 묻지 않았다. 주소와 넣은 글은 남지 않는다
  assert.deepEqual(mcpLines.filter((l) => l['event'] === 'ai.approval.closed' && String(l['command']).startsWith('web.')).map((l) => [l['command'], l['result']]), [['web.view', 'allowed'], ['web.act', 'allowed'], ['web.view', 'denied'], ['web.view', 'denied']])
  assert.deepEqual(mcpLines.filter((l) => l['event'] === 'ai.approval.auto' && l['scope'] === 'session').map((l) => l['command']), ['web.act', 'web.view', 'web.view', 'web.act', 'web.act', 'web.act', 'web.view', 'web.act', 'web.act', 'web.view', 'web.shot', 'web.shot', 'web.shot', 'web.shot', 'web.shot', 'web.shot', 'web.act'])
  assert.ok(lines.some((l) => l['event'] === 'web.used' && l['by'] === 'webact') && lines.some((l) => l['event'] === 'web.stopped' && l['why'] === 'stop'), '조작 기록')
  for (const secret of ['e2e 프린터', '/form', 'e2e-plugin']) assert.ok(!raw.includes(secret), `로그에 남으면 안 되는 내용: ${secret}`)
  for (const e of ['connector.added', 'connector.connected', 'connector.tools.skipped', 'connector.removed', 'connector.auth.started', 'connector.auth.done']) assert.ok(lines.some((l) => l['module'] === 'connector' && l['event'] === e), `로그에 있어야 할 사건: ${e}`)
  for (const e of ['plugin.inspected', 'plugin.installed', 'plugin.started', 'plugin.toggled', 'plugin.stopped']) assert.ok(lines.some((l) => l['module'] === 'plugin' && l['event'] === e), `로그에 있어야 할 사건: ${e}`)
  assert.ok(mcpLines.some((l) => l['event'] === 'mcp.tools.changed' && (l['streams'] as number) >= 1), 'mcp.tools.changed 기록')
  assert.deepEqual([...new Set(mcpLines.filter((l) => l['event'] === 'mcp.blocked').map((l) => l['code']))].sort(), ['AGENT-0035', 'MCP-0002', 'MCP-0003', 'MCP-0004'])
  for (const e of ['term.opened', 'term.exited', 'term.closed', 'mcp.started', 'ai.approval.asked', 'ai.link.cleaned', 'note.pdf.exported', 'file.names.indexed', 'settings.changed', 'term.attention', 'term.renamed', 'term.moved', 'term.split', 'term.restored', 'term.group.opened', 'term.group.renamed', 'term.group.closed', 'term.regrouped']) assert.ok(lines.some((l) => l['event'] === e), `로그에 있어야 할 사건: ${e}`)
  // debug를 켠 동안(터미널 상태 단계)의 기록은 빼고 본다
  assert.ok(!lines.some((l) => l['command'] === 'term.write' && l['event'] === 'command.finished' && l['level'] !== 'debug'), '터미널 입력은 기록을 쌓지 않는다')
  // 앱을 끌 때마다 셸이 모두 끝난 뒤에 종료했다. 신호를 무시한 셸은 강제로 끝냈다
  const shutdowns = lines.filter((l) => l['event'] === 'term.shutdown').map((l) => [l['count'], l['forced'], l['left']])
  // 윈도우는 신호를 무시하는 셸 단계를 건너뛰고 트레이 단계 등으로 끄는 횟수가 다르다. 남은 셸이 없는지만 본다
  if (process.platform === 'win32') assert.ok(shutdowns.length > 0 && shutdowns.every(([, , left]) => left === 0), JSON.stringify(shutdowns))
  else assert.deepEqual(shutdowns, [[1, 0, 0], [2, 0, 0], [1, 1, 0]])
  // 메시지 없는 assert.ok가 실패하면 Node가 원본을 읽어 글을 만들다 멈출 수 있어(윈도우 CI에서 30분 멈춤) 메시지를 붙인다
  const quits = lines.filter((l) => l['event'] === 'app.quit').length
  if (process.platform === 'win32') {
    console.log(`  (참고) 윈도우의 app.quit 기록: ${quits}개, term.shutdown: ${JSON.stringify(shutdowns)}`)
    assert.ok(quits >= 1, `app.quit 기록 ${quits}개`)
  } else assert.equal(quits, 5)
  assert.ok(lines.some((l) => l['command'] === 'term.write' && l['code'] === 'TERM-0004'), '끝난 세션에 보낸 입력은 오류로 남는다')
  for (const secret of ['안건', '에이전트', '사용자가 추가', '견적', '도면', '보고', vault, root]) assert.ok(!raw.includes(secret), `로그에 남으면 안 되는 내용: ${secret}`)
  const events = new Set(lines.map((l) => l['event']))
  for (const e of ['app.started', 'vault.opened', 'note.created', 'note.saved', 'note.renamed', 'note.external', 'note.merged', 'note.conflict', 'command.failed', 'identity.created', 'diag.bundle.created', 'file.linked', 'file.relinked', 'preview.blocked', 'preview.failed', 'app.quit'])
    assert.ok(events.has(e), `로그에 있어야 할 사건: ${e}`)
  const failed = lines.find((l) => l['event'] === 'preview.failed')!
  assert.deepEqual([failed['code'], failed['stage'], failed['ext']], ['PREVIEW-0006', 'parse', 'docx'])
  console.log('  (참고) frame.blocked 기록:', events.has('frame.blocked') ? '있음(메인이 막음)' : '없음(CSP가 먼저 막음)')
  const device = new Set(lines.filter((l) => l['event'] !== 'device.created' && l['event'] !== 'device.loaded').map((l) => l['device']))
  assert.equal(device.size, 1, '기기 ID는 하나')
  assert.ok(lines.some((l) => l['opId'] === 'e2e-bad' && l['code'] === 'NOTE-0001'), '작업 ID와 오류 코드가 함께 남는다')

  step('워크스페이스 데이터 위치: 다른 폴더를 고르면 다음에 켤 때 옮기고, 기본 위치로 되돌릴 수 있다')
  // 워크스페이스 폴더 이름(32자리 16진수)이 아니면 열지 않으므로 옮기기만 확인하는 표시 파일
  const marker = join('e2e-check', 'blob.bin')
  mkdirSync(join(data, 'workspaces', 'e2e-check'), { recursive: true })
  writeFileSync(join(data, 'workspaces', marker), Buffer.alloc(4096, 3))
  const bigDrive = join(root, 'D 드라이브', 'Krillspace')
  ;({ app, page } = await launch())
  running = app
  const pickDir = (dir: string) =>
    app.evaluate(({ dialog }, d) => {
      const x = dialog as unknown as { showOpenDialog: unknown; realOpen?: unknown }
      x.realOpen ??= x.showOpenDialog
      x.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
    }, dir)
  await pickDir(bigDrive)
  await page.click('[data-testid=app-settings]')
  await page.waitForSelector('[data-testid=settings-wsdata]')
  assert.equal(await page.textContent('[data-testid=settings-wsdata]'), join(data, 'workspaces'))
  await page.click('[data-testid=wsdata-choose]')
  await page.locator('[data-testid=wsdata-pending]', { hasText: join(bigDrive, 'workspaces') }).waitFor()
  await page.screenshot({ path: join(shots, '34-wsdata-pending.png') })
  // 예약만 했으므로 아직 그대로다
  assert.ok(existsSync(join(data, 'workspaces', marker)))
  await quit(app, '데이터 옮기기 예약')
  ;({ app, page } = await launch())
  running = app
  assert.equal(readFileSync(join(bigDrive, 'workspaces', marker)).length, 4096, '새 자리로 옮겼다')
  assert.ok(!existsSync(join(data, 'workspaces')), '예전 자리는 지웠다')
  await page.click('[data-testid=app-settings]')
  await page.waitForSelector('[data-testid=settings-wsdata]')
  assert.equal(await page.textContent('[data-testid=settings-wsdata]'), join(bigDrive, 'workspaces'))
  assert.ok(!(await page.isVisible('[data-testid=wsdata-pending]')))
  await page.screenshot({ path: join(shots, '35-wsdata-moved.png') })
  // 기본 위치로 되돌리기
  await page.click('[data-testid=wsdata-reset]')
  await page.waitForSelector('[data-testid=wsdata-pending]')
  await quit(app, '기본 위치로 되돌리기 예약')
  ;({ app, page } = await launch())
  running = app
  assert.equal(readFileSync(join(data, 'workspaces', marker)).length, 4096, '기본 자리로 돌아왔다')
  assert.ok(!existsSync(join(bigDrive, 'workspaces')))
  const moveLog = readdirSync(join(data, 'logs'))
    .flatMap((f) => readFileSync(join(data, 'logs', f), 'utf8').trim().split('\n'))
    .filter((l) => l.includes('"data.'))
  assert.equal(moveLog.filter((l) => l.includes('"data.moved"')).length, 2)
  assert.ok(!moveLog.some((l) => l.includes(root)), '옮기기 로그에 경로가 없다')
  await quit(app, '기본 위치로 돌아옴')

  step('화면 언어: 설정에서 영어로 바꾸면 화면, 메뉴, 오류 문구가 영어가 되고 다시 켜도 그대로다')
  env['KRILLSPACE_SHELL'] = E2E_SHELL
  ;({ app, page } = await launch())
  running = app
  const hangul = /[가-힣]/
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'ko')
  await page.click('[data-testid=app-settings]')
  await page.waitForSelector('[data-testid=settings]')
  await page.selectOption('[data-testid=settings-language]', 'en')
  // 쓰던 노트를 저장하고 화면을 다시 읽는다
  await page.waitForFunction(() => document.documentElement.lang === 'en', undefined, { timeout: 10000 })
  await page.waitForSelector('.sidebar')
  const tips = await page.$$eval('.rail [data-tip]', (els) => els.map((e) => e.getAttribute('data-tip') ?? ''))
  assert.ok(tips.length >= 4 && tips.every((x) => x && !hangul.test(x)), `레일의 이름이 영어: ${tips.join(', ')}`)
  // evaluate 안에서는 이름 붙은 함수를 만들지 않는다(tsx가 붙이는 도우미가 앱 쪽에 없다)
  const menus = await app.evaluate(({ Menu }) => {
    const all: string[] = []
    const stack = [...(Menu.getApplicationMenu()?.items ?? [])]
    while (stack.length) {
      const i = stack.pop()!
      if (i.label) all.push(i.label)
      if (i.submenu) stack.push(...i.submenu.items)
    }
    return all
  })
  assert.deepEqual(menus.filter((x) => hangul.test(x)), [], '메뉴가 영어')
  const noSuch = await invokeOn(page, 'no.such.command', {})
  const unknownError = (noSuch.ok ? undefined : noSuch.error) as { code: string; user?: string } | undefined
  assert.ok(unknownError?.code === 'CORE-0001' && unknownError.user && !hangul.test(unknownError.user), '오류 문구가 영어')
  await page.click('[data-testid=app-settings]')
  await page.waitForSelector('[data-testid=settings] [data-testid=settings-language]')
  const settingsText = (await page.textContent('[data-testid=settings]')) ?? ''
  assert.ok(!hangul.test(settingsText.replace(/한국어/g, '')), `설정 창이 영어: ${settingsText.match(/.{0,20}[가-힣]+.{0,20}/)?.[0]}`)
  await page.screenshot({ path: join(shots, '32-settings-english.png') })
  await page.keyboard.press('Escape')
  await goTab(page, 'calendar')
  await page.waitForSelector('[data-testid=calendar]')
  await page.screenshot({ path: join(shots, '33-calendar-english.png') })
  assert.equal((JSON.parse(readFileSync(join(data, 'settings.json'), 'utf8')) as { language?: string }).language, 'en')
  await quit(app, '영어 화면')
  // 실행 환경의 처음 값(KRILLSPACE_LANG=ko)보다 고른 언어가 앞선다
  ;({ app, page } = await launch())
  running = app
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en')
  await quit(app, '다시 켠 영어 화면')

  step('처음 켜면 노트 폴더에 사용 안내 노트가 생기고 열린다(한 번만)')
  const fresh = join(root, 'fresh')
  env['KRILLSPACE_DATA_DIR'] = join(fresh, 'data')
  env['KRILLSPACE_VAULT'] = join(fresh, 'vault')
  delete env['KRILLSPACE_GUIDE']
  ;({ app, page } = await launch())
  running = app
  await page.waitForSelector('[data-testid=note-tabs] .doc-tab.on:has-text("Krillspace Guide")')
  await until('안내 노트 내용', async () => (await editorText(page)).includes('화면 구성'))
  assert.match(readFileSync(join(fresh, 'vault', 'Krillspace Guide.md'), 'utf8'), /# Krillspace 사용 안내\n\n(?!\[English\])/, '한국어 화면이면 한국어 안내이고, 영어 글로 가는 줄은 뺀다')
  await value(page, 'settings.set', { language: 'en' })
  assert.match(readFileSync(join(fresh, 'vault', 'Krillspace Guide.md'), 'utf8'), /# Krillspace User Guide/, '화면 언어를 바꾸면 고치지 않은 안내 노트도 바뀐다')
  await until('열려 있는 안내 노트도 바뀜', async () => (await editorText(page)).includes('Krillspace User Guide'))
  await value(page, 'settings.set', { language: 'ko' })
  await until('다시 한국어 안내', async () => (await editorText(page)).includes('Krillspace 사용 안내'))
  await page.screenshot({ path: join(shots, '34-guide.png') })

  step('전체 백업: 옛 PC에서 복구 키로 잠근 백업을 만들고, 새 PC(빈 앱)에서 그 파일과 복구 키로 그대로 되살린다')
  // 옛 PC: 어두운 화면, 터미널 글자 16, 고정 하나, 복구 키
  const backupFile = join(root, 'Krillspace 백업.krillbackup')
  await value(page, 'settings.set', { theme: 'dark', termFontSize: 16 })
  const guideNote = (await value<{ id: string; title: string }[]>(page, 'note.list')).find((n) => n.title === 'Krillspace Guide')!
  await value(page, 'pin.set', { link: `krillspace://note/${guideNote.id}`, on: true })
  await page.click('.overlay button.ghost:has-text("나중에")') // 처음 켤 때 복구 키를 권하는 창
  await page.waitForSelector('.overlay', { state: 'detached' })
  const openSettings = async () =>
    until('설정 창', async () => {
      if (await page.locator('[data-testid=settings]').count()) return true
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'settings.open'))
      return false
    })
  await openSettings()
  // 복구 키가 없으면 백업을 만들 수 없고 먼저 만들라고 한다
  await page.waitForSelector('[data-testid=backup-need-key]')
  assert.equal(await page.isDisabled('[data-testid=backup-export]'), true)
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  const recovery = (await value<{ key: string }>(page, 'identity.begin')).key
  await value(page, 'identity.confirm', { check: recovery.slice(-4) })
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as never
  }, backupFile)
  await openSettings()
  await page.click('[data-testid=backup-export]')
  await page.waitForSelector('.toast:has-text("Krillspace 백업.krillbackup에 백업했습니다")')
  await page.screenshot({ path: join(shots, '35-backup.png') })
  const backupBytes = readFileSync(backupFile)
  assert.equal(backupBytes.subarray(0, 8).toString(), 'KRILLBK1')
  assert.ok(!backupBytes.includes(Buffer.from('화면 구성')), '노트 내용이 그대로 보이지 않는다(잠김)')
  const oldDevice = (JSON.parse(readFileSync(join(fresh, 'data', 'device.json'), 'utf8')) as { pub: string }).pub
  await page.keyboard.press('Escape')
  // PC 옮기기 안내: 한 장씩 넘기고, "백업하고 이 PC 멈추기"를 누르면 이 PC는 잠긴다(시험에서는 스스로 다시 켜지 않게)
  await quit(app, '백업한 옛 PC')
  env['KRILLSPACE_NO_RELAUNCH'] = '1'
  env['KRILLSPACE_GUIDE'] = '0'
  ;({ app, page } = await launch())
  running = app
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'guide.move'))
  await page.waitForSelector('[data-testid=move-guide-page][data-page=key] [data-testid=move-guide-key-ready]')
  await page.screenshot({ path: join(shots, '35b-move-guide.png') })
  await page.click('[data-testid=move-guide-next]')
  await page.waitForSelector('[data-testid=move-guide-page][data-page=backup]')
  await page.screenshot({ path: join(shots, '35c-move-guide-backup.png') })
  const movedBackup = join(root, 'Krillspace 옮기기.krillbackup')
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as never
  }, movedBackup)
  page.once('dialog', (d) => void d.accept())
  let exited = new Promise((r) => app.process().once('exit', r))
  await page.click('[data-testid=move-guide-move]')
  await exited
  assert.ok(existsSync(movedBackup) && existsSync(join(fresh, 'data', 'moved.json')))
  ;({ app, page } = await launch({ notes: false }))
  running = app
  await page.waitForSelector('[data-testid=moved-screen]')
  await page.screenshot({ path: join(shots, '35d-moved-pc.png') })
  // 다시 쓰기: 묻고, 잠금을 풀고 다시 켠다
  page.once('dialog', (d) => void d.accept())
  exited = new Promise((r) => app.process().once('exit', r))
  await page.click('[data-testid=moved-unlock]')
  await exited
  assert.ok(!existsSync(join(fresh, 'data', 'moved.json')))

  // 새 PC: 다른 앱 데이터 폴더와 빈 노트 폴더. 처음 뜨는 복구 키 창에서 "백업 파일에서 복구"
  env['KRILLSPACE_DATA_DIR'] = join(fresh, 'data2')
  env['KRILLSPACE_VAULT'] = join(fresh, 'vault2')
  ;({ app, page } = await launch())
  running = app
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never
  }, backupFile)
  await page.click('[data-testid=recovery-from-backup]')
  await page.click('[data-testid=restore-pick]')
  await page.waitForSelector('[data-testid=restore-file]:has-text("Krillspace 백업.krillbackup")')
  // 다른 복구 키는 거부한다
  await page.fill('[data-testid=restore-key]', 'WA1-0000-0000-0000-0000-0000-0000-0000-0000-0000-0000-0000-0000-0000-0000')
  await page.click('[data-testid=restore-apply]')
  await page.waitForSelector('text=복구 키가 올바르지 않습니다')
  await page.fill('[data-testid=restore-key]', recovery.toLowerCase())
  await page.screenshot({ path: join(shots, '35e-restore.png') })
  exited = new Promise((r) => app.process().once('exit', r))
  await page.click('[data-testid=restore-apply]')
  await exited
  assert.ok(existsSync(join(fresh, 'data2', 'restore-pending.json')))
  assert.ok(existsSync(join(fresh, 'vault2', 'Krillspace Guide.md')), '노트는 바로 풀린다')
  ;({ app, page } = await launch())
  running = app
  await page.waitForSelector('.toast:has-text("백업에서 복구했습니다")')
  const after = await value<{ theme: string; term: { fontSize: number } }>(page, 'settings.get')
  assert.equal(after.theme, 'dark')
  assert.equal(after.term.fontSize, 16)
  assert.equal((await value<string[]>(page, 'pin.list')).length, 1)
  assert.equal((await value<{ state: string }>(page, 'identity.status')).state, 'ready', '같은 복구 키 사용자로 묶여 있다')
  assert.equal((JSON.parse(readFileSync(join(fresh, 'data2', 'device.json'), 'utf8')) as { pub: string }).pub, oldDevice, '같은 기기로 이어 간다')
  assert.equal(await page.locator('.overlay').count(), 0, '복구 키 창이 다시 뜨지 않는다')
  assert.ok(!existsSync(join(fresh, 'data2', 'restore-pending.json')), '옮긴 뒤에는 지운다')
  await page.screenshot({ path: join(shots, '35f-restored.png') })
  // 복구 키를 잃어버렸으면: 설정의 백업과 복구에서 새로 만든다. 사용자 ID가 바뀌고 백업을 다시 만들라고 알린다
  const userBefore = (await value<{ user: string }>(page, 'identity.status')).user
  await openSettings()
  await page.click('[data-testid=backup-renew-key]')
  await page.waitForSelector('[data-testid=recovery-renew]')
  await page.screenshot({ path: join(shots, '35g-renew-key.png') })
  await page.click('[data-testid=recovery-renew]')
  const renewed = (await page.textContent('[data-testid=recovery-key]'))!.trim()
  assert.notEqual(renewed.toUpperCase(), recovery.toUpperCase(), '다른 키')
  await page.fill('.dialog-field input', renewed.slice(-4))
  await page.click('.dialog button:has-text("보관했습니다")')
  await page.waitForSelector('[data-testid=recovery-renewed]')
  const userAfter = (await value<{ state: string; user: string }>(page, 'identity.status'))
  assert.equal(userAfter.state, 'ready')
  assert.notEqual(userAfter.user, userBefore, '새 복구 키의 사용자')
  await page.click('.dialog button:has-text("닫기")')
  await page.waitForSelector('.overlay', { state: 'detached' })
  await quit(app, '복구한 새 PC')
  env['KRILLSPACE_VAULT'] = join(fresh, 'vault')
  env['KRILLSPACE_DATA_DIR'] = join(fresh, 'data')
  delete env['KRILLSPACE_NO_RELAUNCH']
  delete env['KRILLSPACE_GUIDE']
  // 예전 판이 한국어로 만든 기억 폴더·노트: 켤 때 영어 이름으로 바뀐다(안의 글은 그대로)
  mkdirSync(join(fresh, 'vault', 'AI 기억'), { recursive: true })
  writeFileSync(join(fresh, 'vault', 'AI 기억', '기억 - 견적.md'), '견적은 금요일까지\n')
  // 새 버전 9.9.9가 배포된 것처럼(실제 네트워크는 쓰지 않는다)
  env['KRILLSPACE_UPDATE_FAKE'] = '9.9.9'
  ;({ app, page } = await launch())
  running = app
  await page.waitForTimeout(800)
  assert.equal(await page.locator('[data-testid=note-tabs] .doc-tab:has-text("Krillspace Guide")').count() <= 1, true)
  assert.equal(readdirSync(join(fresh, 'vault')).filter((n) => n.includes('Krillspace Guide')).length, 1, '두 번째로 켤 때는 다시 만들지 않음')
  assert.deepEqual(readdirSync(join(fresh, 'vault', 'AI memory')), ['Memory - 견적.md'], '앱이 만드는 이름은 영어로 바뀐다')
  assert.equal(readFileSync(join(fresh, 'vault', 'AI memory', 'Memory - 견적.md'), 'utf8'), '견적은 금요일까지\n')
  assert.ok(!existsSync(join(fresh, 'vault', 'AI 기억')), '예전 폴더는 남지 않는다')

  step('설정 > 일반: 버전을 보이고, 새 버전을 확인해 내려받고, 자동 업데이트를 끌 수 있다')
  type Update = { current: string; auto: boolean; mode: string; state: string; latest?: string }
  const update = () => value<Update>(page, 'update.status')
  assert.deepEqual(await update(), { current: await app.evaluate(({ app }) => app.getVersion()), auto: true, mode: 'install', state: 'idle', page: true })
  await page.click('[data-testid=app-settings]')
  await page.waitForSelector('[data-testid=settings-tab-general][aria-selected=true]')
  // 상태는 창이 뜬 뒤에 읽어 온다(그 전에는 비어 있다)
  await until('확인 전 글', async () => (await page.textContent('[data-testid=update-text]')) === '아직 확인하지 않았습니다.')
  await page.click('[data-testid=update-check]')
  await until('새 버전을 알아봄', async () => (await update()).state === 'available')
  await page.waitForSelector('[data-testid=update-row][data-state=available]')
  assert.match((await page.textContent('[data-testid=update-current]')) ?? '', /^\d+\.\d+\.\d+$/)
  assert.equal(await page.textContent('[data-testid=update-text]'), '새 버전이 나왔습니다: 9.9.9')
  assert.equal(await page.isChecked('[data-testid=settings-auto-update]'), true)
  await page.screenshot({ path: join(shots, '60-update-available.png') })
  await page.click('[data-testid=update-download]')
  await until('내려받아 설치만 남음', async () => (await page.getAttribute('[data-testid=update-row]', 'data-state')) === 'ready')
  assert.equal(await page.textContent('[data-testid=update-text]'), '9.9.9 버전을 내려받았습니다. 앱을 다시 시작하면 설치됩니다.')
  assert.equal(await page.locator('[data-testid=update-install]').count(), 1)
  assert.equal(await page.locator('[data-testid=update-check]').count(), 0)
  // 자동 업데이트 끄기: 설정 파일에 남고, 상태에도 보인다
  await page.click('[data-testid=settings-auto-update]')
  await until('자동 업데이트 끔', async () => (await update()).auto === false)
  assert.equal(JSON.parse(readFileSync(join(fresh, 'data', 'settings.json'), 'utf8')).autoUpdate, false)
  await page.screenshot({ path: join(shots, '61-update-ready.png') })
  await page.click('[data-testid=settings-auto-update]')
  await until('자동 업데이트 다시 켬', async () => (await update()).auto === true)
  assert.equal(JSON.parse(readFileSync(join(fresh, 'data', 'settings.json'), 'utf8')).autoUpdate, undefined)
  // 설정 창을 닫으면 창 아래에 알림이 뜬다. 닫으면 같은 버전은 다시 띄우지 않는다
  assert.equal(await page.locator('[data-testid=update-toast]').count(), 0)
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid=update-toast][data-state=ready]')
  assert.match((await page.textContent('[data-testid=update-toast]')) ?? '', /새 버전을 설치할 준비가 됐습니다: 9\.9\.9/)
  await page.screenshot({ path: join(shots, '62-update-toast.png') })
  await page.click('[data-testid=update-toast-close]')
  assert.equal(await page.locator('[data-testid=update-toast]').count(), 0)
  // 로그에는 버전과 단계만
  const updateLogs = await value<{ event: string }[]>(page, 'diag.logs', { module: 'update', limit: 20 })
  assert.deepEqual(updateLogs.map((l) => l.event).filter((e) => e.startsWith('update.')).sort(), ['update.checked', 'update.downloaded'])
  delete env['KRILLSPACE_UPDATE_FAKE']
  await quit(app, '다시 켠 앱')

  console.log(`\n모두 통과. 화면 캡처: ${shots}`)
}

// 어디선가 멈추면 띄운 앱을 닫고 끝낸다
const watchdog = setTimeout(() => {
  console.error('\n실패: 전체 시간 초과(420초)')
  void Promise.resolve(running?.process().kill()).finally(() => process.exit(1))
}, 420_000)

main().then(() => clearTimeout(watchdog)).catch(async (e) => {
  console.error('\n실패:', e)
  // 실패한 순간의 화면과 AI 실행 목록(원인을 CI 결과물에서 보도록)
  try {
    const page = running?.windows()[0]
    if (page) {
      await page.screenshot({ path: join(shots, 'zz-failed.png') })
      // 떠 있던 알림과, 경고·오류 기록(알림이 단추를 가려 실패했을 때 무슨 오류였는지 보도록)
      const toasts = await page.locator('.toasts .toast').allInnerTexts().catch(() => [])
      if (toasts.length) console.error('toasts:', JSON.stringify(toasts).slice(0, 2000))
      for (const level of ['error', 'warn']) {
        const bad = await page.evaluate((l) => window.krillspace.invoke('diag.logs', { level: l, limit: 15 }, 'e2e'), level).catch(() => null)
        if (bad) console.error(`${level} logs:`, JSON.stringify(bad).slice(0, 5000))
      }
      const runs = await page.evaluate(() => window.krillspace.invoke('agent.runs', {}, 'e2e')).catch(() => null)
      if (runs) console.error('agent.runs:', JSON.stringify(runs).slice(0, 3000))
      const recent = await page.evaluate(() => window.krillspace.invoke('diag.logs', { module: 'ui', limit: 30 }, 'e2e')).catch(() => null)
      if (recent) console.error('ui logs:', JSON.stringify(recent).slice(0, 5000))
      const logs = await page.evaluate(() => window.krillspace.invoke('diag.logs', { module: 'term', limit: 60 }, 'e2e')).catch(() => null)
      if (logs) console.error('term logs:', JSON.stringify(logs).slice(0, 8000))
      // 터미널 상태가 바뀐 기록만(입력 기록에 묻히지 않게)과 각 터미널 탭의 보이는 글
      const states = await page.evaluate(() => window.krillspace.invoke('diag.logs', { event: 'term.state', limit: 30 }, 'e2e')).catch(() => null)
      if (states) console.error('term.state:', JSON.stringify(states).slice(0, 6000))
      const tabs = page.locator('.term-tab')
      for (let i = 0; i < Math.min(await tabs.count().catch(() => 0), 4); i++) {
        await tabs.nth(i).click({ timeout: 2000 }).catch(() => undefined)
        const text = await page.locator('[data-testid=terminal] .term-host:visible .xterm-rows').innerText({ timeout: 2000 }).catch(() => '(못 읽음)')
        console.error(`terminal tab ${i}:`, text.split('\n').filter((l) => l.trim()).slice(-15).join(' | ').slice(0, 1500))
      }
    }
  } catch {
    // 화면을 찍지 못해도 실패는 알린다
  }
  try {
    running?.process().kill() // 띄운 앱을 남기지 않는다
  } catch {
    // 이미 닫은 앱
  }
  process.exit(1)
})
