// README에 넣는 화면 사진을 찍는다: 빌드한 앱 두 개를 임시 폴더로 띄우고, 지어낸 예시 자료를 넣어 docs/images에 저장한다.
//   npx electron-vite build && npm run build:viewer && npm run build:mobile && npx tsx scripts/readme-shots.ts
// 사진마다 모서리를 둥글게 하고 옅은 테두리를 두른다(흰 배경의 GitHub에서 화면의 끝이 보이게). hero.png는 PC와 폰 화면을 겹친 것.
// 실제 네트워크와 실제 에이전트는 쓰지 않는다(127.0.0.1만, 에이전트는 아래의 가짜 스크립트).
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { sampleDocx, sampleHwp, samplePptx } from './samples'
import * as XLSX from 'xlsx'

const root = mkdtempSync(join(tmpdir(), 'krillspace-shots-'))
const out = join(process.cwd(), '..', 'docs', 'images')
mkdirSync(out, { recursive: true })
const apps: ElectronApplication[] = []
const step = (s: string) => console.log('·', s)

async function until<T>(what: string, fn: () => T | undefined | false | Promise<T | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`시간 초과: ${what}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

const call = async <T = unknown>(page: Page, command: string, args: unknown = {}): Promise<T> => {
  const r = (await page.evaluate(([c, a]) => window.krillspace.invoke(c as string, a, 'shots'), [command, args] as const)) as { ok: true; value: T } | { ok: false; error: { code: string } }
  if (!r.ok) throw new Error(`${command} 실패: ${r.error.code}`)
  return r.value
}
async function goTab(page: Page, name: string) {
  const sel = `[data-testid=tab-${name}]`
  if ((await page.getAttribute(sel, 'aria-selected')) !== 'true') await page.click(sel)
}

async function launch(name: string, files: string) {
  const vault = join(root, name, 'Notes')
  mkdirSync(vault, { recursive: true })
  const env = {
    ...process.env,
    KRILLSPACE_DATA_DIR: join(root, name, 'data'),
    KRILLSPACE_VAULT: vault,
    KRILLSPACE_FILE_ROOTS: files,
    KRILLSPACE_GUIDE: '0',
    KRILLSPACE_SHELL: '/bin/sh',
    PS1: '\\W $ ',
    KRILLSPACE_SYNC_HOST: '127.0.0.1',
    KRILLSPACE_SYNC_PORT: '0',
    KRILLSPACE_SYNC_LAN: '0',
    KRILLSPACE_MOBILE_HOST: '127.0.0.1',
    KRILLSPACE_IDLE_S: '0',
    KRILLSPACE_NOTIFY: '0',
    KRILLSPACE_LANG: 'ko',
    KRILLSPACE_TOUR: '0',
    KRILLSPACE_QUICK_KEY: 'off',
    KRILLSPACE_FIND_KEY: 'off',
    KRILLSPACE_ASK_KEY: 'off',
    KRILLSPACE_EVENT_KEY: 'off',
  } as Record<string, string>
  delete env['ELECTRON_RENDERER_URL']
  const app = await electron.launch({ args: ['.'], env, colorScheme: null })
  apps.push(app)
  const page = await app.firstWindow()
  page.on('dialog', (d) => void d.accept())
  await page.waitForSelector('.sidebar')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.setContentSize(1360, 850))
  // 복구 키
  await page.waitForSelector('.dialog')
  await page.click('.dialog button:has-text("복구 키 만들기")')
  const key = (await page.textContent('[data-testid=recovery-key]'))!.trim()
  await page.fill('input[aria-label="마지막 네 글자"]', key.slice(-4))
  await page.click('.dialog button:has-text("보관했습니다")')
  await page.waitForSelector('.dialog:has-text("복구 키가 준비되었습니다")')
  await page.click('.dialog button:has-text("닫기")')
  await page.waitForSelector('.dialog', { state: 'detached' })
  return { app, page }
}

/** 찍기 전에: 마우스를 치우고 잠깐 뜨는 알림이 사라지길 기다린다 */
async function shot(page: Page, name: string, o: { keep?: boolean; radius?: number; /** 이 부분만 */ of?: string; clip?: { x: number; y: number; width: number; height: number } } = {}) {
  if (!o.keep) {
    await page.mouse.move(0, 0)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
  }
  await pause(500)
  await save(name, [{ png: o.of ? await page.locator(o.of).first().screenshot() : await page.screenshot(o.clip ? { clip: o.clip } : {}), x: 0, y: 0, w: 0 }], o.radius)
}

type Layer = { png: Buffer; x: number; y: number; /** 그릴 폭(0이면 그대로) */ w: number; radius?: number }
/** 그림을 겹치거나 쌓아 저장한다. 화면마다 모서리를 둥글게 하고 옅은 테두리를 두른다 */
async function save(name: string, layers: Layer[], radius = 20, whole = false, shrink = !name.endsWith('-dark') && name !== 'work') {
  // 글로 넘긴다(tsx가 함수에 넣는 도우미가 화면에는 없다)
  const made = (await painter!.evaluate(`(async () => {
    const layers = ${JSON.stringify(layers.map((l) => ({ ...l, png: l.png.toString('base64') })))}
    const whole = ${whole}
    const imgs = []
    for (const l of layers) {
      const bytes = Uint8Array.from(atob(l.png), (c) => c.charCodeAt(0))
      const b = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const w = l.w || b.width
      imgs.push({ b, x: l.x, y: l.y, w, h: Math.round((b.height * w) / b.width), r: l.radius ?? ${radius} })
    }
    const c = document.createElement('canvas')
    const W = Math.max(...imgs.map((i) => i.x + i.w)), H = Math.max(...imgs.map((i) => i.y + i.h))
    // GitHub는 글 폭(약 880)에 맞춰 보이므로 그 두 배면 넉넉하다
    const k = ${shrink} ? Math.min(1, 1760 / W) : 1
    c.width = Math.round(W * k)
    c.height = Math.round(H * k)
    const g = c.getContext('2d')
    g.scale(k, k)
    g.imageSmoothingQuality = 'high'
    const frame = (x, y, w, h, r, draw, shadow) => {
      if (shadow) { g.save(); g.shadowColor = 'rgba(15,23,42,.35)'; g.shadowBlur = 60; g.shadowOffsetY = 16; g.beginPath(); g.roundRect(x, y, w, h, r); g.fillStyle = '#fff'; g.fill(); g.restore() }
      g.save(); g.beginPath(); g.roundRect(x, y, w, h, r); g.clip(); draw(); g.restore()
      g.beginPath(); g.roundRect(x + 1, y + 1, w - 2, h - 2, r); g.lineWidth = 2; g.strokeStyle = '#c9ced6'; g.stroke()
    }
    if (whole) frame(0, 0, W, H, ${radius}, () => { for (const i of imgs) g.drawImage(i.b, i.x, i.y, i.w, i.h) })
    else imgs.forEach((i, n) => frame(i.x, i.y, i.w, i.h, i.r, () => g.drawImage(i.b, i.x, i.y, i.w, i.h), n > 0))
    return c.toDataURL('image/png').split(',')[1]
  })()`)) as string
  writeFileSync(join(out, `${name}.png`), Buffer.from(made, 'base64'))
  step(name)
}
/** 그림을 다듬을 때 쓰는 창(b의 화면) */
let painter: Page | undefined

const at = (days: number, h: number, m = 0) => {
  const d = new Date()
  d.setDate(d.getDate() + days)
  d.setHours(h, m, 0, 0)
  return d
}
const day = (days: number) => {
  const d = at(days, 12)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Claude Code 대신 답하는 가짜 에이전트. 맡긴 글의 낱말을 보고 준비한 답을 낸다. "잡아"가 있으면 앱의 도구로 일정을 만들어 승인 창을 띄운다 */
function fakeAgent(ids: Record<string, unknown>): string {
  const dir = join(root, 'agent')
  mkdirSync(dir, { recursive: true })
  const js = join(dir, 'agent.mjs')
  writeFileSync(
    js,
    `
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const ids = ${JSON.stringify(ids)}
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.0.0 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0) }
const cfg = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.krillspace
const out = (o) => console.log(JSON.stringify(o))
const tool = (name) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__krillspace__' + name, input: {} }] } })
const mcp = async (name, a) => {
  const r = await fetch(cfg.url, { method: 'POST', headers: { ...cfg.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: a } }) })
  const t = await r.text()
  const text = JSON.parse(t.replace(/^[\\s\\S]*?data: /, '')).result.content[0].text
  try { return JSON.parse(text) } catch { return text }
}
const done = (result) => { out({ type: 'result', subtype: 'success', is_error: false, result }); process.exit(0) }
createInterface({ input: process.stdin }).once('line', async (l) => {
  const q = JSON.parse(l).message.content
  out({ type: 'system', subtype: 'init', session_id: 'demo-1' })
  if (q.includes('페이지로')) {
    tool('calendar_events'); tool('chat_messages'); tool('artifact_create')
    const a = await mcp('artifact_create', { title: '배포 준비 현황', kind: 'html', content: ids.board })
    done('배포 준비 현황을 한 페이지로 만들었습니다. 오른쪽에서 바로 눌러 볼 수 있고, 고칠 것을 말하면 새 판으로 바꿉니다.\\n\\n[배포 준비 현황](krillspace://artifact/' + a.id + ')')
  }
  if (q.includes('70%까지')) {
    tool('artifact_list'); tool('artifact_update')
    const [x] = await mcp('artifact_list', {})
    await mcp('artifact_update', { id: x.id, edits: [{ find: '<b>40%</b>', replace: '<b>70%</b>' }, { find: 'width:40%', replace: 'width:70%' }] })
    done('알림 문구를 70%로 바꿨습니다. 앞의 판은 그대로 남아 있습니다.')
  }
  if (q.includes('되돌리는 순서도')) {
    tool('artifact_create')
    await mcp('artifact_create', ids.more.at(-1))
    done('배포하고 되돌리는 순서를 그렸습니다. 결제 시험에서 실패하면 앞 판으로 되돌립니다.')
  }
  if (q.includes('세는 SQL')) {
    tool('artifact_create')
    for (const a of ids.more.slice(0, -1)) await mcp('artifact_create', a)
    done('SQL과 안내문 초안을 만들었습니다.')
  }
  if (q.includes('배포 날짜 적어')) {
    tool('note_read'); tool('note_update')
    const n = await mcp('note_read', { id: ids.meeting })
    const text = n.content.replace('| 시험 서버부터 | 박도윤 |', '| 시험 서버 통과, ' + ids.checkDay + ' 배포 | 박도윤 |').replace('- [ ] 배포 순서 정하기', '- [x] 배포 순서 정하기\\n- [ ] 배포 전 점검(' + ids.checkDay + ' 11시)')
    await mcp('note_update', { id: ids.meeting, content: text, baseHash: n.meta?.hash ?? n.hash })
    done('회의록의 **결제 연동** 줄에 배포 날짜를 적고, 할 일을 고쳤습니다.')
  }
  if (q.includes('정해야 할 것만')) {
    for (const t of ['notes_search', 'chat_messages']) tool(t)
    done(['이번 주에 정할 것은 두 가지입니다.', '', '1. **알림을 받는 시각** – 이서연 님이 내일까지 정하기로 했습니다.', '2. **배포를 되돌리는 기준** – 회의록에 아직 빈칸입니다.'].join('\\n'))
  }
  if (q.includes('접수해')) {
    tool('web_view')
    const seen = String(await mcp('web_view', { url: ids.desk }))
    const ref = (n) => Number(new RegExp('\\\\[(\\\\d+)\\\\] \\\\w+ "' + n + '"').exec(seen)?.[1])
    tool('web_act')
    await mcp('web_act', { steps: [{ do: 'type', ref: ref('제목'), text: '결제 시험 계정 권한 요청' }, { do: 'choose', ref: ref('종류'), option: '권한' }, { do: 'type', ref: ref('내용'), text: '예약 서비스 2.4 배포 전 점검에 필요합니다. 기간은 점검하는 날 하루입니다.' }, { do: 'click', ref: ref('접수') }, { do: 'wait', ms: 6000 }] })
    done('서비스데스크에 접수했습니다.')
  }
  if (q.includes('잡아')) {
    tool('calendar_createEvent')
    await mcp('calendar_createEvent', { source: 'local', title: '배포 전 점검', start: ids.checkStart, end: ids.checkEnd, location: '회의실 B', description: '결제 흐름과 알림 문구를 확인합니다.' })
    done('**배포 전 점검** 일정을 잡았습니다.')
  }
  for (const t of ['calendar_events', 'notes_search', 'chat_messages', 'tasks_list']) tool(t)
  done([
    '내일 10시 **설계 검토** 준비를 마쳤습니다. 회의록, 채널 글, 할 일을 함께 봤습니다.',
    '',
    '| 안건 | 지금 상태 | 정할 것 |',
    '| --- | --- | --- |',
    '| 예약 화면 개편 | 시안 2차 완료 | 시안 A·B 가운데 고르기 |',
    '| 결제 연동 | 시험 서버에서 통과 | 배포 날짜 |',
    '| 알림 문구 | 이서연 님 검토 중 | 받는 시각 |',
    '',
    '**먼저 볼 것**',
    '',
    '- [x] 지난 회의에서 미룬 일 2건 확인',
    '- [ ] 결제 담당자에게 배포 날짜 묻기',
    '',
    '자세한 내용은 krillspace://note/' + ids.meeting + '에 정리되어 있습니다.',
  ].join('\\n'))
})
`,
  )
  const bin = join(dir, 'claude')
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`)
  chmodSync(bin, 0o755)
  return bin
}

/** AI가 만든 것처럼 보일 아티팩트: 배포 준비 현황 */
const BOARD = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>
body{font:15px/1.5 system-ui;margin:0;padding:24px;background:#f6f8fb;color:#172033}h1{font-size:21px;margin:0 0 2px}small{color:#68748a}
.k{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:18px 0}.k div{background:#fff;border-radius:12px;padding:12px 14px}.k b{display:block;font-size:23px}
.c{background:#fff;border-radius:12px;padding:14px 16px;margin-bottom:10px}.r{display:flex;justify-content:space-between;margin-bottom:6px}
.b{height:9px;border-radius:5px;background:#e6ebf3;overflow:hidden}.b i{display:block;height:100%;border-radius:5px;background:#3867e0}
label{display:flex;gap:8px;padding:4px 0}input{width:16px;height:16px}
</style></head><body><h1>예약 서비스 2.4 배포 준비</h1><small>회의록, 채널, 할 일에서 모음</small>
<div class="k"><div><small>남은 날</small><b>D-3</b></div><div><small>끝난 일</small><b id="n"></b></div><div><small>막힌 것</small><b>1건</b></div></div>
<div class="c"><div class="r"><span>예약 화면</span><b>90%</b></div><div class="b"><i style="width:90%"></i></div></div>
<div class="c"><div class="r"><span>결제 연동</span><b>100%</b></div><div class="b"><i style="width:100%;background:#2f9e62"></i></div></div>
<div class="c"><div class="r"><span>알림 문구</span><b>40%</b></div><div class="b"><i style="width:40%;background:#e0973a"></i></div></div>
<div class="c" id="t"><b>배포 전 점검</b><label><input type="checkbox" checked>결제 성공·실패·취소 시험</label><label><input type="checkbox" checked>승인서 올리기</label><label><input type="checkbox">알림 문구 정하기</label><label><input type="checkbox">되돌리는 순서 적기</label></div>
<script>const s=()=>{const a=[...document.querySelectorAll('input')];n.textContent=a.filter(x=>x.checked).length+' / '+a.length};t.onchange=s;s()</script></body></html>`

/** 모아 보기에 함께 보일 아티팩트(마지막 것은 따로 부탁해 만든다) */
const MORE = [
  { title: '고객 안내문 초안', kind: 'markdown', content: '# 예약 화면이 바뀝니다\n\n날짜와 시간을 한 화면에서 고르고, 결제까지 이어서 마칠 수 있습니다.\n' },
  { title: '취소된 예약 세기', kind: 'code', lang: 'sql', content: "select date(canceled_at) as d, count(*)\nfrom reservations\nwhere status = 'canceled'\ngroup by d\norder by d;\n" },
  { title: '배포와 되돌리기 순서', kind: 'mermaid', content: 'flowchart TD\n  A[예약 서버 배포] --> B{결제 시험}\n  B -->|통과| C[알림 서버 배포]\n  B -->|실패| D[앞 판으로 되돌리기]\n  C --> E[채널에 알리기]\n  D --> F[원인 적기]' },
]

/** AI가 조작할 예시 사이트 */
const DESK = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>서비스데스크</title><style>
body{font:15px/1.5 system-ui;margin:0;background:#f3f5f8;color:#1c2433}header{background:#22304a;color:#fff;padding:14px 28px;font-weight:700}main{max-width:820px;margin:22px auto;background:#fff;border-radius:12px;padding:22px 28px}
h1{font-size:20px;margin:0 0 14px}label{display:block;font-weight:600;margin:12px 0}input,select,textarea{display:block;width:100%;box-sizing:border-box;margin-top:5px;padding:9px 11px;border:1px solid #ccd3de;border-radius:8px;font:inherit}
button{margin-top:6px;padding:10px 22px;border:0;border-radius:8px;background:#2f6fde;color:#fff;font:inherit;font-weight:600}#o{margin:16px 0 0;padding:12px 14px;border-radius:8px;background:#e8f6ee;color:#1d6b41}#o:empty{display:none}
</style></head><body><header>서비스데스크</header><main><h1>새 요청</h1><label>제목<input aria-label="제목"></label><label>종류<select aria-label="종류"><option>문의</option><option>권한</option><option>장애</option></select></label><label>내용<textarea aria-label="내용" rows="3"></textarea></label><button onclick="o.textContent='접수했습니다. 요청 번호 SR-1042 · '+document.querySelector('input').value">접수</button><p id="o"></p></main></body></html>`

async function main() {
  const files = join(root, '업무 자료')
  for (const d of ['예약 서비스/견적', '예약 서비스/설계', '보고서', '계약']) mkdirSync(join(files, d), { recursive: true })
  const book = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([
    ['항목', '수량', '단가', '금액'],
    ['예약 화면 개발', 1, 12000000, 12000000],
    ['결제 연동', 1, 8000000, 8000000],
    ['알림 발송', 1, 3500000, 3500000],
    ['시험·배포', 1, 2500000, 2500000],
    ['합계', '', '', 26000000],
  ])
  for (const k of Object.keys(sheet)) if (/^[CD]\d/.test(k) && sheet[k].t === 'n') sheet[k].z = '#,##0'
  sheet['!cols'] = [{ wch: 22 }, { wch: 8 }, { wch: 14 }, { wch: 14 }]
  XLSX.utils.book_append_sheet(book, sheet, '견적')
  writeFileSync(join(files, '예약 서비스/견적/견적서_v2.xlsx'), XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer)
  writeFileSync(join(files, '예약 서비스/견적/견적 조건.txt'), '납기 6주, 검수 뒤 지급\n')
  writeFileSync(join(files, '예약 서비스/견적/견적 요청서.docx'), sampleDocx('견적 요청서', '예약 서비스 개편 견적을 요청합니다.'))
  writeFileSync(join(files, '예약 서비스/설계/화면 흐름.pptx'), samplePptx(['예약 화면 흐름', '결제 흐름']))
  writeFileSync(join(files, '예약 서비스/설계/API 명세.md'), '# API 명세\n\n- `POST /reservations` 예약 만들기\n- `GET /reservations/{id}` 예약 보기\n')
  writeFileSync(join(files, '보고서/주간 보고 12월 3주.docx'), sampleDocx('주간 보고', '예약 화면 시안 2차를 마쳤습니다.'))
  writeFileSync(join(files, '보고서/분기 발표.pptx'), samplePptx(['4분기 정리', '다음 분기 계획']))
  writeFileSync(join(files, '계약/용역 계약서.hwp'), (await sampleHwp('용역 계약서')).hwp)

  writeFileSync(join(files, '예약 서비스/test.sh'), `printf '\\033[32m✓\\033[0m 예약 만들기 (12)\\n\\033[32m✓\\033[0m 예약 바꾸기 (8)\\n\\033[32m✓\\033[0m 결제 성공·실패·취소 (15)\\n\\033[32m✓\\033[0m 알림 발송 (6)\\n\\n\\033[1m시험 41개 통과\\033[0m  3.2초\\n'\n`)

  const a = await launch('a', files)
  const b = await launch('b', files)
  painter = b.page
  // AI가 조작할 사이트(이 컴퓨터 안의 예시 서비스데스크)
  const desk = createServer((_q, r) => void r.setHeader('Content-Type', 'text/html; charset=utf-8').end(DESK))
  await new Promise<void>((done) => desk.listen(0, '127.0.0.1', done))
  desk.unref()
  const deskUrl = `http://127.0.0.1:${(desk.address() as AddressInfo).port}/`
  const { app, page } = a
  await call(page, 'settings.set', { theme: 'light' })

  // 노트
  const note = (title: string, content: string, folder?: string) => call<{ id: string }>(page, 'note.create', { title, content, ...(folder ? { folder } : {}) })
  await call(page, 'note.folderCreate', { name: '예약 서비스' })
  await call(page, 'note.folderCreate', { name: '회의' })
  const api = await note('예약 API 정리', '# 예약 API 정리\n\n예약 만들기, 바꾸기, 취소하기.\n', '예약 서비스')
  await note('결제 연동 메모', '# 결제 연동 메모\n\n시험 서버 확인 완료\n', '예약 서비스')
  await note('배포 순서', '# 배포 순서\n\n1. 예약\n2. 결제\n3. 알림\n', '예약 서비스')
  await note('1:1 면담', '# 1:1 면담\n', '회의')
  const meeting = await note(
    '설계 검토 회의록',
    `# 설계 검토 회의록

**참석** 김하늘, 박도윤, 이서연

## 정한 것

| 안건 | 결정 | 담당 |
| --- | --- | --- |
| 예약 화면 | 시안 A로 진행 | 이서연 |
| 결제 연동 | 시험 서버부터 | 박도윤 |

## 예약 흐름

\`\`\`mermaid
flowchart LR
  A[날짜 고르기] --> B[예약] --> C{결제}
  C -->|성공| D[확정 알림]
  C -->|실패| A
\`\`\`

## 할 일

- [x] 시안 2차 공유
- [ ] 배포 순서 정하기
- [ ] 알림 문구 검토

참고: [예약 API 정리](krillspace://note/${api.id})
`,
    '회의',
  )

  // 일정과 할 일
  const ev = (title: string, d: number, h: number, m: number, mins: number, location?: string) =>
    call(page, 'calendar.createEvent', { source: 'local', title, start: at(d, h, m).toISOString(), end: new Date(at(d, h, m).getTime() + mins * 60000).toISOString(), remind: null, hold: false, ...(location ? { location } : {}) })
  const all = (title: string, from: number, to: number) => call(page, 'calendar.createEvent', { source: 'local', title, allDay: true, start: day(from), end: day(to + 1), remind: null, hold: false })
  await ev('팀 아침 회의', 0, 9, 30, 30, '회의실 A')
  await ev('이서연 님 시안 리뷰', 0, 16, 0, 60)
  await ev('설계 검토', 1, 10, 0, 90, '회의실 B')
  await ev('결제사 통화', 4, 14, 0, 30)
  await ev('주간 보고', -3, 17, 0, 30)
  await ev('고객 미팅', -2, 13, 0, 60)
  await ev('면접', 6, 11, 0, 60)
  await ev('팀 아침 회의', 3, 9, 30, 30)
  await ev('팀 아침 회의', 5, 9, 30, 30)
  await ev('1:1 면담', -8, 15, 0, 30)
  await all('예약 화면 개발', -11, -7)
  await all('결제 연동 시험', -4, -1)
  await all('예약 서비스 배포 주간', 3, 6)
  await all('견적서 마감', 7, 7)
  await call(page, 'tasks.create', { title: '결제 담당자에게 배포 날짜 묻기', due: day(0) })
  await call(page, 'tasks.create', { title: '알림 문구 검토', due: day(1) })
  await call(page, 'tasks.create', { title: '견적서 v2 보내기', due: day(4) })

  // 업무: 폴더를 고르는 창 대신 정한 폴더를 준다
  const addWork = async (name: string, folder: string) => {
    await app.evaluate(({ dialog }, p) => {
      ;(dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
    }, folder)
    const f = await call<{ id: string }>(page, 'ai.addFolder')
    const view = await call<{ projects: { id: string; name: string }[] }>(page, 'ai.saveProject', { name, folder: f.id })
    return view.projects.find((p) => p.name === name)!.id
  }
  const work = await addWork('예약 서비스', join(files, '예약 서비스'))
  await addWork('보고서', join(files, '보고서'))
  await call(page, 'settings.set', { agentCommand: fakeAgent({ board: BOARD, more: MORE, checkDay: `${at(3, 11).getMonth() + 1}월 ${at(3, 11).getDate()}일`, desk: deskUrl, meeting: meeting.id, checkStart: at(3, 11).toISOString(), checkEnd: at(3, 11, 30).toISOString() }) })

  // 워크스페이스와 채널
  step('워크스페이스')
  const PASSWORD = 'readme-demo-pass'
  await goTab(page, 'chat')
  await page.click('[data-testid=ws-create]')
  await page.fill('[data-testid=ws-name]', '예약 서비스 팀')
  await page.fill('[data-testid=ws-user]', '김하늘')
  await page.fill('[data-testid=ws-password]', PASSWORD)
  await page.click('[data-testid=ws-submit]')
  const invite = await until('초대 코드', async () => {
    const t = (await page.textContent('[data-testid=ws-invite-code]'))?.trim()
    return t && /^WS1-/.test(t) ? t : undefined
  })
  const ws = (await call<{ id: string }[]>(page, 'ws.list'))[0].id
  const port = await until('받는 포트', async () => (await call<{ port: number | null }>(page, 'ws.invite', { ws })).port)
  await page.click('.dialog button:has-text("닫기")')
  await goTab(b.page, 'chat')
  await b.page.click('[data-testid=ws-join]')
  await b.page.fill('[data-testid=ws-invite]', invite)
  await b.page.fill('[data-testid=ws-password]', PASSWORD)
  await b.page.fill('[data-testid=ws-user]', '박도윤')
  await b.page.fill('[data-testid=ws-peer]', `127.0.0.1:${port}`)
  await b.page.click('[data-testid=ws-submit]')
  const ch: Record<string, string> = {}
  for (const n of ['일반', '예약-개발', '디자인', '배포']) ch[n] = (await call<{ id: string }>(page, 'chat.createChannel', { ws, name: n })).id
  await until('두 사람', async () => (await call<{ members?: unknown[] } | unknown[]>(page, 'ws.members', { ws }).then((m) => (Array.isArray(m) ? m : (m.members ?? [])).length)) === 2)
  await until('채널이 b에 보임', async () => (await call<{ id: string }[]>(b.page, 'chat.channels', { ws })).some((c) => c.id === ch['배포']))
  const members = await call<unknown>(page, 'ws.members', { ws })
  await call(page, 'ws.setAi', { ws, on: true })
  const list = (Array.isArray(members) ? members : (members as { members: unknown[] }).members) as { user: string; name: string }[]
  const me = list.find((m) => m.name.includes('김하늘'))!.user
  const dev = ch['예약-개발']
  const post = (p: Page, text: string, thread?: string, channel = dev) => call<{ id: string }>(p, 'chat.post', { ws, channel, text, ...(thread ? { thread } : {}) })
  const seen = (p: Page, text: string, channel = dev) => until(`글 ${text}`, async () => (await call<{ messages: { text: string }[] }>(p, 'chat.messages', { ws, channel })).messages.some((m) => m.text.includes(text)))
  await post(page, '내일 배포 전에 결제 흐름을 한 번 더 확인할게요.')
  await seen(b.page, '결제 흐름')
  const m1 = await post(b.page, '시험 서버에서 결제 성공·실패·취소 모두 통과했습니다. 로그는 스레드에 붙일게요.')
  await seen(page, '모두 통과')
  await call(page, 'chat.react', { ws, message: m1.id, emoji: '👍' })
  await post(b.page, '취소 응답이 평균 0.4초입니다.', m1.id)
  await post(page, `회의록 올려 두었어요. 알림 문구만 정하면 됩니다.`)
  await seen(b.page, '회의록 올려')
  await post(b.page, '확인했습니다. 배포 승인 요청 올립니다.')
  await seen(page, '승인 요청 올립니다')
  const form = await call<{ id: string }>(page, 'chat.saveForm', {
    ws,
    channel: dev,
    shared: true,
    name: '배포 승인서',
    fields: [
      { id: 'f1', label: '배포할 것', type: 'text', required: true },
      { id: 'f2', label: '배포 날짜', type: 'date', required: true },
      { id: 'f3', label: '승인자', type: 'person', required: true },
    ],
    flow: { who: ['f3'], buttons: [{ id: 'b1', label: '승인', style: 'primary', actions: [{ type: 'reply', text: '승인했습니다. 진행해 주세요.' }, { type: 'post', channel: ch['배포'], text: '승인되었습니다. 배포를 시작합니다.' }] }, { id: 'b2', label: '반려', style: 'danger' }] },
  })
  await until('양식이 b에 보임', async () => (await call<{ forms: { id: string }[] }>(b.page, 'chat.forms', { ws, channel: dev })).forms.some((f) => f.id === form.id))
  await call(b.page, 'chat.postForm', { ws, channel: dev, form: form.id, values: { f1: '예약 서비스 2.4', f2: day(3), f3: [me] } })
  await page.click('[data-testid=channels] li:has-text("예약-개발")')
  await page.waitForSelector('[data-testid=msgs] button:has-text("승인")')
  await shot(page, 'chat')
  await page.click('[data-testid$=-form][aria-pressed]')
  await page.hover('[data-testid=form-pick-item]')
  await page.click('[data-testid=form-pick-edit]')
  await page.waitForSelector('[data-testid=form-edit] [data-testid=form-flow]')
  await page.locator('[data-testid=form-flow-who]').first().evaluate((e) => e.scrollIntoView({ block: 'start' }))
  await shot(page, 'form-edit', { of: '[data-testid=form-edit]' })
  await page.click('[data-testid=form-edit] .dialog-actions button:has-text("취소")')
  await page.waitForSelector('[data-testid=form-edit]', { state: 'detached' })
  await page.keyboard.press('Escape')

  // 작업
  step('작업')
  await post(b.page, '점심 뭐 드실래요?', undefined, ch['일반'])
  await call(page, 'ai.setCurrent', { project: work })
  await goTab(page, 'work')
  // 잠깐 뜨는 멘션 알림이 사진에 들지 않게 사라지길 기다린다
  await page.waitForSelector('text=나를 멘션했습니다', { timeout: 8000 }).catch(() => undefined)
  await page.waitForSelector('text=나를 멘션했습니다', { state: 'detached', timeout: 20_000 })
  const ask = async (text: string) => {
    // 탭을 막 열었을 때는 화면이 다시 그려지며 쓴 글이 지워질 수 있어, 보낼 수 있을 때까지 다시 쓴다
    await until('보내기 단추', async () => {
      await page.fill('[data-testid=agent-ask-input]', text)
      await pause(300)
      return page.locator('[data-testid=agent-ask-send]').isEnabled()
    })
    await page.click('[data-testid=agent-ask-send]')
  }
  await ask('내일 설계 검토 준비해 줘')
  await page.waitForSelector('[data-testid=agent-answer] table')
  await shot(page, 'work')
  await call(page, 'settings.set', { theme: 'dark' })
  await until('어두운 화면', () => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
  await shot(page, 'work-dark')
  await call(page, 'settings.set', { theme: 'light' })
  await ask(`${'일월화수목금토'[at(3, 11).getDay()]}요일 11시에 배포 전 점검 30분 잡아 줘`)
  await page.waitForSelector('[data-testid=approval]')
  await page.click('[data-testid=approval-allow]')
  await page.waitForSelector('[data-testid=agent-answer]:has-text("일정을 잡았습니다")')

  // 아티팩트
  await page.click('[data-testid=agent-conv-new]')
  await ask('배포 준비 현황을 한 페이지로 만들어 줘')
  await page.waitForSelector('[data-testid=work-shows] [data-testid=artifact-frame][data-state=ready]')
  await page.frameLocator('[data-testid=work-shows] [data-testid=artifact-frame]').locator('#n:has-text("2 / 4")').waitFor()
  await ask('알림 문구는 70%까지 왔어. 반영해 줘')
  await page.waitForSelector('[data-testid=work-shows] [data-testid=artifact][data-version="2"]')
  await page.waitForSelector('[data-testid=agent-answer]:has-text("70%로 바꿨습니다")')
  await page.frameLocator('[data-testid=work-shows] [data-testid=artifact-frame]').locator('b:has-text("70%")').waitFor()
  await pause(800)
  await shot(page, 'artifact')
  await ask('배포하고 문제가 생기면 되돌리는 순서도 그려 줘')
  await page.waitForSelector('[data-testid=agent-answer]:has-text("되돌리는 순서를 그렸습니다")')
  await page.waitForSelector('[data-testid=work-shows] [data-testid=artifact]:has-text("배포와 되돌리기 순서")')
  await pause(1500)
  await shot(page, 'artifact-flow')
  await ask('취소된 예약 세는 SQL이랑 고객 안내문도 만들어 줘')
  await page.waitForSelector('[data-testid=agent-answer]:has-text("안내문 초안을 만들었습니다")')
  while (await page.locator('[data-testid=work-show-tab-close]').count()) await page.locator('[data-testid=work-show-tab-close]').first().click()
  await page.click('[data-testid=artifacts-toggle]')
  await until('아티팩트 네 개', async () => (await page.locator('[data-testid=artifact-gallery] [data-testid=artifact-card]').count()) >= 4)
  await shot(page, 'artifact-list', { clip: { x: 332, y: 0, width: 728, height: 300 } })
  await page.click('[data-testid=artifacts-toggle]')

  // AI가 바꾼 것: 노트를 고치게 하고 앞뒤를 견준다
  await page.click('[data-testid=agent-conv-new]')
  await ask('회의록에 배포 날짜 적어 줘')
  await until('회의록을 고침', async () => {
    if (await page.locator('[data-testid=agent-answer]:has-text("배포 날짜를 적고")').count()) return true
    if (await page.locator('[data-testid=approval-allow]').count()) await page.click('[data-testid=approval-allow]', { timeout: 1000 }).catch(() => undefined)
    return false
  })
  await page.locator('[data-testid=ai-change-diff]').last().click()
  await page.waitForSelector('[data-testid=ai-diff-body] .ai-diff-add')
  await shot(page, 'diff', { of: '[data-testid=ai-diff]' })
  await page.click('[data-testid=ai-diff-close]')

  // 자료 붙이기: 채널 안으로 들어가 고른다
  await page.click('[data-testid=agent-conv-new]')
  await page.click('[data-testid=agent-ask-channel]')
  await page.fill('[data-testid=tag-input]', '예약-개발')
  await page.locator('[data-testid=tag-hit]:has-text("예약-개발") [data-testid=tag-enter]').first().click()
  await page.waitForSelector('[data-testid=tag-crumb]:has-text("예약-개발")')
  await pause(600)
  await page.mouse.move(0, 0)
  await shot(page, 'attach', { keep: true, clip: { x: 332, y: 396, width: 728, height: 389 } })
  await page.keyboard.press('Escape')

  // 빠른 AI 질의 창
  await call(page, 'ask.show')
  const quick = await until('빠른 질의 창', () => app.windows().find((w) => w.url().endsWith('#ask')))
  await quick.waitForSelector('[data-testid=asker-input]')
  await quick.fill('[data-testid=asker-input]', '이번 주에 정해야 할 것만 짧게')
  await quick.press('[data-testid=asker-input]', 'Enter')
  await quick.waitForSelector('[data-testid=asker-answer]:has-text("두 가지입니다")')
  await shot(quick, 'quick-ask')
  await call(page, 'ask.hide')

  // 사이트 조작: 승인 창과, AI가 조작하는 앱 브라우저(주소 줄과 페이지를 이어 붙인다)
  await ask('서비스데스크에 결제 시험 계정 권한 요청 접수해 줘')
  await page.waitForSelector('[data-testid=approval]')
  await page.click('[data-testid=approval-allow]')
  await page.waitForSelector('[data-testid=approval]:has-text("접수")')
  await page.waitForSelector('[data-testid=approval]:has-text("결제 시험 계정")')
  await shot(page, 'approval', { of: '[data-testid=approval]' })
  await page.click('[data-testid=approval-session]')
  const grab = () =>
    app.evaluate(async ({ BaseWindow }) => {
      const w = BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))!
      const views = w.contentView.children as unknown as { webContents: Electron.WebContents }[]
      if (!String(await views[1].webContents.executeJavaScript('document.getElementById("o").textContent')).includes('SR-1042')) return null
      return Promise.all(views.map(async (v) => (await v.webContents.capturePage()).toPNG().toString('base64')))
    })
  await until('접수됨', grab)
  await pause(700)
  const [bar, pg] = (await grab())!.map((x) => Buffer.from(x, 'base64'))
  await save('web-control', [{ png: bar, x: 0, y: 0, w: 0 }, { png: pg, x: 0, y: bar.readUInt32BE(20), w: 0 }], 20, true)
  await page.waitForSelector('[data-testid=agent-answer]:has-text("접수했습니다")', { timeout: 30_000 })
  await app.evaluate(({ BaseWindow }) => void setTimeout(() => BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))?.close()))

  // 예약
  const sched = (o: object) => call(page, 'agent.saveSchedule', { project: work, refs: [], enabled: true, ...o })
  await sched({ name: '아침 브리핑', prompt: '오늘 일정과 밤사이 채널 글을 정리해 줘', when: { kind: 'time', at: '08:50', days: [1, 2, 3, 4, 5] } })
  await sched({ name: '주간 보고 초안', prompt: '이번 주에 한 일을 주간 보고로 써 줘', when: { kind: 'time', at: '16:00', days: [5] } })
  await sched({ name: '회의 준비', prompt: '이 회의에 필요한 자료를 모아 줘', when: { kind: 'event', match: '검토' } })
  await sched({ name: '요청 정리', prompt: '나를 부른 글에 답할 초안을 써 줘', when: { kind: 'chat', ws, channel: dev, on: 'mention' } })
  await page.click('[data-testid=agent-schedules-toggle]')
  await page.waitForSelector('[data-testid=sched-item]:has-text("요청 정리")')
  await shot(page, 'schedules', { clip: { x: 332, y: 0, width: 588, height: 400 } })
  await page.click('[data-testid=agent-schedules-toggle]')

  // 업무의 지침과 AI 설정
  await page.click('[data-testid=project-open]')
  await page.fill('[data-testid=project-guidelines]', '결론부터 쓰고, 날짜는 요일까지 적는다.\n코드를 고치면 시험을 돌린 결과를 함께 알려 준다.')
  await page.click('[data-testid=project-guidelines-save]')
  const addFile = async (kind: string, name: string, desc: string) => {
    await page.click(`[data-testid=project-${kind}-add]`)
    await page.fill('[data-testid=project-new-name]', name)
    await page.fill('[data-testid=project-new-desc]', desc)
    await page.click('[data-testid=project-new-save]')
    await page.waitForSelector(`[data-testid=project-file]:has-text("${name}")`)
  }
  await addFile('skill', 'weekly-report', '주간 보고를 쓸 때')
  await addFile('skill', 'release-note', '배포 안내문을 쓸 때')
  await addFile('agent', 'reviewer', '고친 코드를 검토할 때')
  await addFile('command', 'review', '내가 바꾼 파일을 검토해 줘')
  await page.click('[data-testid=project-mcp-add]')
  await page.fill('[data-testid=project-mcp-name]', 'reservation-db')
  await page.fill('[data-testid=project-mcp-line]', 'node tools/db-server.mjs')
  await page.click('[data-testid=project-mcp-save]')
  await page.waitForSelector('[data-testid=project-mcp-item]:has-text("reservation-db")')
  await page.click('[data-testid=project-hook-add]')
  await page.selectOption('[data-testid=project-hook-event]', 'PostToolUse')
  await page.fill('[data-testid=project-hook-matcher]', 'Edit|Write')
  await page.fill('[data-testid=project-hook-command]', 'npx prettier --write .')
  await page.click('[data-testid=project-hook-save]')
  await page.waitForSelector('[data-testid=project-hook-item]:has-text("prettier")')
  await page.mouse.click(700, 20)
  // 이 컴퓨터 사용자의 Claude Code 설정(~/.claude.json의 서버 이름 등)은 사진에 넣지 않는다. 빈 안내 줄도 빼서 한 장에 담는다
  await page.evaluate(`(() => {
    for (const s of ['[data-testid=project-mcp-folder]', '[data-testid=project-mcp-app]', '[data-testid=project-hooks-folder]', '[data-testid=project-plugin-ai]']) document.querySelectorAll(s).forEach((x) => (x.style.display = 'none'))
    document.querySelectorAll('[data-testid=project-file][data-origin=folder]').forEach((x) => (x.style.display = 'none'))
    document.querySelectorAll('.project-body details').forEach((x) => (x.style.display = 'none'))
    document.querySelector('[data-testid=project-guidelines]').style.height = '54px'
    // 업무 칸 아래의 대화와 맡기는 칸을 잠깐 빼서 설정이 한눈에 들어오게 한다
    const top = document.querySelector('.work-top')
    for (const x of top.parentElement.children) if (x !== top) (x.dataset.shotHid = '1'), x.style.setProperty('display', 'none', 'important')
    const b = document.querySelector('.project-body')
    b.style.maxHeight = '690px'
    b.scrollTo(0, 0)
  })()`)
  await pause(500)
  const seenText = await page.evaluate(`document.querySelector('.project-page').innerText`) as string
  if (seenText.includes('내 Claude Code 설정')) throw new Error('사진에 이 컴퓨터의 설정이 보인다')
  await shot(page, 'project', { of: '.project-page' })
  await page.evaluate(`document.querySelectorAll('[data-shot-hid]').forEach((x) => x.style.removeProperty('display'))`)
  await page.click('[data-testid=project-open]')

  // 노트, 파일, 일정
  await goTab(page, 'notes')
  await page.click('[data-testid=note-tree-item]:has-text("설계 검토 회의록")').catch(async () => {
    await page.click('[data-testid=note-tree] >> text=회의')
    await page.click('[data-testid=note-tree-item]:has-text("설계 검토 회의록")')
  })
  await page.waitForSelector('.cm-content svg', { timeout: 20_000 })
  await shot(page, 'notes')

  // 터미널: 노트를 보면서 아래에서 두 칸
  const menu = (id: string) => app.evaluate(({ BrowserWindow }, m) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', m), id)
  await menu('term.toggle')
  await page.waitForSelector('.xterm')
  const type = async (line: string) => {
    await page.locator('.term-pane.on .xterm, .xterm').last().click()
    await page.keyboard.type(line + '\n')
    await pause(400)
  }
  await pause(800)
  await type(`cd "${join(files, '예약 서비스')}" && clear`)
  await type('sh test.sh')
  await page.click('[data-testid=term-split-row]')
  await until('칸 둘', async () => (await page.locator('.term-pane').count()) === 2)
  await pause(800)
  await type(`cd "${join(files, '예약 서비스')}" && clear`)
  await type('ls */')
  await shot(page, 'terminal', { keep: true })
  await menu('term.toggle')

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'files.focus'))
  await page.waitForSelector('[data-testid=file-pane]')
  const pane = page.locator('[data-testid=file-pane]').first()
  const enter = (n: string) => pane.locator(`[data-testid=file-row]:has-text("${n}")`).first().dblclick()
  if (await pane.locator('[data-testid=file-row]:has-text("업무 자료")').count()) await enter('업무 자료')
  await enter('예약 서비스')
  await enter('견적')
  await pane.locator('[data-testid=file-row]:has-text("견적서_v2")').first().click()
  await until('표 미리보기', async () => {
    for (const f of page.frames()) if (await f.locator('td:has-text("예약 화면 개발")').count().catch(() => 0)) return true
    return false
  })
  // 임시 폴더의 긴 경로는 ~로 줄여 보인다
  await page.evaluate((base) => {
    for (const el of document.querySelectorAll<HTMLElement>('[data-testid=file-crumb]')) {
      if (el.textContent?.trim() === '업무 자료') break
      el.style.display = 'none'
      if (el.nextElementSibling?.getAttribute('data-testid') !== 'file-crumb') (el.nextElementSibling as HTMLElement | null)?.style.setProperty('display', 'none')
    }
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (w.nextNode()) if (w.currentNode.nodeValue?.includes(base)) w.currentNode.nodeValue = w.currentNode.nodeValue.replace(/\/[^ ]*krillspace-shots-[^/]+/, '~')
  }, root.split('/').pop()!)
  await shot(page, 'files')

  await goTab(page, 'calendar')
  await page.click('.cal-views >> text=월')
  await page.waitForSelector('[data-testid=cal-span]')
  await shot(page, 'calendar')

  // 폰 연결 설정
  step('설정')
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-mobile]')
  await page.click('[data-testid=mobile-pair]')
  await page.waitForSelector('[data-testid=mobile-pairing] svg')
  await shot(page, 'phone-connect', { of: '[data-testid=settings]' })

  // 폰
  step('폰')
  const R = 44
  const url = (await call<{ pairing: { url: string } }>(page, 'mobile.status')).pairing.url
  await app.evaluate(({ BrowserWindow }, u) => void new BrowserWindow({ width: 390, height: 800, useContentSize: true, webPreferences: { partition: 'shots-phone' } }).loadURL(u), url)
  const phone = await until('폰 창', () => app.windows().find((w) => w.url().startsWith(url.split('/#')[0])))
  // 폰에는 스크롤 막대가 보이지 않는다
  await phone.waitForSelector('.m-new')
  await phone.addStyleTag({ content: '*::-webkit-scrollbar{display:none}' }).catch(() => undefined)
  await phone.evaluate(`(() => { const s = new CSSStyleSheet(); s.replaceSync('*::-webkit-scrollbar{display:none}'); document.adoptedStyleSheets = [s] })()`)
  const tab = '.m-app > .m-tab:not([hidden])'
  const back = () => phone.locator(`${tab} .m-back >> visible=true`).last().click()
  await phone.selectOption(`${tab} select.m-project`, work)
  await phone.waitForSelector(`${tab} >> text=내일 설계 검토`)
  await phone.locator('button:has-text("내일 설계 검토"), li:has-text("내일 설계 검토")').first().click()
  await phone.waitForSelector('.m-turn .m-md')
  await phone.evaluate(`document.querySelectorAll('.m-turn').forEach((x) => x.parentElement.scrollTo(0, 0))`)
  await shot(phone, 'phone-work', { radius: R })
  // 답 속의 노트 링크를 누르면 폰의 노트 탭에서 열린다
  await phone.click('.m-applink:has-text("설계 검토 회의록")')
  await phone.waitForSelector('[data-testid=m-note]:has-text("정한 것")')
  // 폰에서 맡기고 폰에서 승인한다
  await phone.click('[data-testid=m-tab-work]')
  await back()
  await phone.click('.m-new')
  await phone.fill(`${tab} .m-input textarea`, '서비스데스크에 시험 계정 권한 접수해 줘')
  await phone.click(`${tab} .m-send`)
  await phone.click('[data-testid=m-approval-allow]')
  await phone.waitForSelector('[data-testid=m-approval]:has-text("접수")')
  await phone.waitForSelector('[data-testid=m-approval]:has-text("결제 시험 계정")')
  await shot(phone, 'phone-approval', { radius: R })
  await phone.click('[data-testid=m-approval-deny]')
  await phone.waitForSelector(`${tab} .m-turn.done .m-md`)
  await app.evaluate(({ BaseWindow }) => void setTimeout(() => BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))?.close()))
  await back()
  await phone.click('[data-testid=m-schedules-open]')
  await phone.waitForSelector('[data-testid=m-sched]:has-text("아침 브리핑")')
  await shot(phone, 'phone-schedules', { radius: R })
  await back()
  await phone.click('[data-testid=m-artifacts-open]')
  await phone.click('[data-testid=m-artifacts] button:has-text("배포 준비 현황")')
  await phone.frameLocator('[data-testid=m-artifact] [data-testid=artifact-frame]').locator('#n:has-text("2 / 4")').waitFor()
  await pause(800)
  await shot(phone, 'phone-artifact', { radius: R })
  await phone.click('[data-testid=m-artifact] .m-back')
  await phone.click('[data-testid=m-tab-chat]')
  await phone.locator('[data-testid=m-channels] li button:has-text("예약-개발")').first().click()
  await phone.waitForSelector('[data-testid=m-flow-button]')
  await shot(phone, 'phone-chat', { radius: R })
  await phone.click('[data-testid=m-act-form]')
  await phone.click('[data-testid=m-form-item]:has-text("배포 승인서")')
  await phone.fill('[data-testid=m-field-0] input', '예약 서비스 2.4.1')
  await phone.fill('[data-testid=m-field-1] input', day(4))
  await phone.click('[data-testid=m-field-2] button:has-text("박도윤")')
  await shot(phone, 'phone-form', { radius: R })
  await back()
  await phone.mouse.click(20, 60)
  await phone.click('[data-testid=m-tab-calendar]')
  await phone.waitForSelector('[data-testid=m-calendar]')
  await shot(phone, 'phone-calendar', { radius: R })
  await phone.click('[data-testid=m-tab-files]')
  await phone.waitForSelector(`${tab} button:has-text("견적서_v2")`, { timeout: 30_000 })
  // 임시 폴더의 긴 경로는 ~로 줄여 보인다
  await phone.evaluate(`(() => {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (w.nextNode()) w.currentNode.nodeValue = w.currentNode.nodeValue.replace(/\\/[^ ]*krillspace-shots-[^/]+/, '~')
  })()`)
  await shot(phone, 'phone-files', { radius: R })

  // 맨 위 그림: PC 화면 오른쪽 아래에 폰 화면을 겹친다
  const raw = (n: string) => readFileSync(join(out, `${n}.png`))
  for (const [name, base] of [['hero', 'work'], ['hero-dark', 'work-dark']] as const) await save(name, [{ png: raw(base), x: 0, y: 0, w: 0 }, { png: raw('phone-work'), x: 2120, y: 410, w: 560, radius: 32 }], 20, false, true)
  for (const n of ['work', 'work-dark']) rmSync(join(out, `${n}.png`))
}

main()
  .catch(async (e: unknown) => {
    console.error('실패:', e)
    for (const [i, a] of apps.entries()) await a.windows()[0]?.screenshot({ path: join(root, `fail-${i}.png`), timeout: 8000 }).catch(() => undefined)
    console.error('실패한 화면:', root)
    process.exitCode = 1
  })
  .finally(async () => {
    for (const a of apps) await a.close().catch(() => undefined)
    if (!process.exitCode) rmSync(root, { recursive: true, force: true })
  })
