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
    KRILLSPACE_LANG: 'en',
    KRILLSPACE_TOUR: '0',
    KRILLSPACE_QUICK_KEY: 'off',
    KRILLSPACE_FIND_KEY: 'off',
    KRILLSPACE_ASK_KEY: 'off',
    KRILLSPACE_EVENT_KEY: 'off',
  } as Record<string, string>
  delete env['ELECTRON_RENDERER_URL']
  const app = await electron.launch({ args: ['.', '--lang=en-US', '-AppleLanguages', '(en)'], env, colorScheme: null })
  apps.push(app)
  const page = await app.firstWindow()
  page.on('dialog', (d) => void d.accept())
  await page.waitForSelector('.sidebar')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.setContentSize(1360, 850))
  // 복구 키
  await page.waitForSelector('.dialog')
  await page.click('.dialog button:has-text("Create recovery key")')
  const key = (await page.textContent('[data-testid=recovery-key]'))!.trim()
  await page.fill('input[aria-label="Last four characters"]', key.slice(-4))
  await page.click('.dialog button:has-text("I stored it")')
  await page.waitForSelector('.dialog:has-text("Recovery key is ready")')
  await page.click('.dialog button:has-text("Close")')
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
const rl = createInterface({ input: process.stdin })
rl.once('line', async (l) => {
  const q = JSON.parse(l).message.content
  out({ type: 'system', subtype: 'init', session_id: 'demo-1' })
  if (q.includes('one-page deploy status')) {
    tool('calendar_events'); tool('chat_messages'); tool('artifact_create')
    const a = await mcp('artifact_create', { title: 'Deploy status', kind: 'html', content: ids.board })
    done('The status board is ready. Try it on the right, and tell me what to change. Each change becomes a new version.\\n\\n[Deploy status](krillspace://artifact/' + a.id + ')')
  }
  if (q.includes('is at 70%')) {
    tool('artifact_list'); tool('artifact_update')
    const [x] = await mcp('artifact_list', {})
    await mcp('artifact_update', { id: x.id, edits: [{ find: '<b>40%</b>', replace: '<b>70%</b>' }, { find: 'width:40%', replace: 'width:70%' }] })
    done('Alert wording is now 70%. The earlier version is still there.')
  }
  if (q.includes('rollback flowchart')) {
    tool('artifact_create')
    await mcp('artifact_create', ids.more.at(-1))
    done('Here is the deploy and rollback flow. If the payment test fails, it goes back to the previous version.')
  }
  if (q.includes('SQL that counts')) {
    tool('artifact_create')
    for (const a of ids.more.slice(0, -1)) await mcp('artifact_create', a)
    done('The SQL and the draft notice are ready.')
  }
  if (q.includes('Add the deploy date')) {
    tool('note_read'); tool('note_update')
    const n = await mcp('note_read', { id: ids.meeting })
    const text = n.content.replace('| Staging first | Daniel Park |', '| Passed on staging, ' + ids.checkDay + ' deploy | Daniel Park |').replace('- [ ] Decide the deploy order', '- [x] Decide the deploy order\\n- [ ] Pre-deploy check (' + ids.checkDay + ', 11 AM)')
    await mcp('note_update', { id: ids.meeting, content: text, baseHash: n.meta?.hash ?? n.hash })
    done('I added the deploy date to the **Payments** row and updated the to-dos.')
  }
  if (q.includes('Draft my weekly report')) {
    // 일하는 도중에 온 말(입력의 다음 줄)을 기다렸다가 답에 반영한다
    tool('calendar_events'); tool('tasks_list')
    await new Promise((r) => rl.once('line', r))
    tool('chat_messages')
    await new Promise((r) => setTimeout(r, 1500))
    done([
      'Here is the report as a table, with next week added.',
      '',
      '| | This week | Next week |',
      '| --- | --- | --- |',
      '| Booking screen | Second draft done | Build draft A |',
      '| Payments | Passed on staging | Deploy on ' + ids.checkDay + ' |',
      '| Alert wording | In review | Decide when alerts go out |',
    ].join('\\n'))
  }
  if (q.includes('still need to decide')) {
    for (const t of ['notes_search', 'chat_messages']) tool(t)
    done(['There are two things to decide this week.', '', '1. **When alerts go out** – Sara Lee will decide by tomorrow.', '2. **When to roll back** – still blank in the meeting notes.'].join('\\n'))
  }
  if (q.includes('File a service desk')) {
    tool('web_view')
    const seen = String(await mcp('web_view', { url: ids.desk }))
    const ref = (n) => Number(new RegExp('\\\\[(\\\\d+)\\\\] \\\\w+ "' + n + '"').exec(seen)?.[1])
    tool('web_act')
    await mcp('web_act', { steps: [{ do: 'type', ref: ref('Title'), text: 'Payment test account access' }, { do: 'choose', ref: ref('Type'), option: 'Access' }, { do: 'type', ref: ref('Details'), text: 'Needed for the check before we deploy Booking app 2.4. One day only.' }, { do: 'click', ref: ref('Submit') }, { do: 'wait', ms: 6000 }] })
    done('The request is filed.')
  }
  if (q.includes('Book a 30-minute')) {
    tool('calendar_createEvent')
    await mcp('calendar_createEvent', { source: 'local', title: 'Pre-deploy check', start: ids.checkStart, end: ids.checkEnd, location: 'Room B', description: 'Check the payment flow and alert wording.' })
    done('Booked **Pre-deploy check**. It is on your calendar.')
  }
  for (const t of ['calendar_events', 'notes_search', 'chat_messages', 'tasks_list']) tool(t)
  done([
    'You are ready for the **Design review** at 10 tomorrow. I went through the meeting notes, the channel and your to-dos.',
    '',
    '| Topic | Status | To decide |',
    '| --- | --- | --- |',
    '| New booking screen | Second draft done | Pick draft A or B |',
    '| Payments | Passed on staging | Deploy date |',
    '| Alert wording | Sara Lee is reviewing | When alerts go out |',
    '',
    '**Look at these first**',
    '',
    '- [x] Check the 2 items left from last time',
    '- [ ] Ask payments for the deploy date',
    '',
    'The details are in krillspace://note/' + ids.meeting + '.',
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
const BOARD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
body{font:15px/1.5 system-ui;margin:0;padding:24px;background:#f6f8fb;color:#172033}h1{font-size:21px;margin:0 0 2px}small{color:#68748a}
.k{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:18px 0}.k div{background:#fff;border-radius:12px;padding:12px 14px}.k b{display:block;font-size:23px}
.c{background:#fff;border-radius:12px;padding:14px 16px;margin-bottom:10px}.r{display:flex;justify-content:space-between;margin-bottom:6px}
.b{height:9px;border-radius:5px;background:#e6ebf3;overflow:hidden}.b i{display:block;height:100%;border-radius:5px;background:#3867e0}
label{display:flex;gap:8px;padding:4px 0}input{width:16px;height:16px}
</style></head><body><h1>Booking app 2.4 deploy</h1><small>From meeting notes, channels and to-dos</small>
<div class="k"><div><small>Days left</small><b>3</b></div><div><small>Done</small><b id="n"></b></div><div><small>Blocked</small><b>1</b></div></div>
<div class="c"><div class="r"><span>Booking screen</span><b>90%</b></div><div class="b"><i style="width:90%"></i></div></div>
<div class="c"><div class="r"><span>Payments</span><b>100%</b></div><div class="b"><i style="width:100%;background:#2f9e62"></i></div></div>
<div class="c"><div class="r"><span>Alert wording</span><b>40%</b></div><div class="b"><i style="width:40%;background:#e0973a"></i></div></div>
<div class="c" id="t"><b>Pre-deploy check</b><label><input type="checkbox" checked>Test payment success, failure and cancel</label><label><input type="checkbox" checked>Post the approval form</label><label><input type="checkbox">Decide the alert wording</label><label><input type="checkbox">Write down the rollback steps</label></div>
<script>const s=()=>{const a=[...document.querySelectorAll('input')];n.textContent=a.filter(x=>x.checked).length+' / '+a.length};t.onchange=s;s()</script></body></html>`

/** 모아 보기에 함께 보일 아티팩트(마지막 것은 따로 부탁해 만든다) */
const MORE = [
  { title: 'Customer notice draft', kind: 'markdown', content: '# The booking screen is changing\n\nPick a date and time on one screen and go straight on to payment.\n' },
  { title: 'Count canceled bookings', kind: 'code', lang: 'sql', content: "select date(canceled_at) as d, count(*)\nfrom reservations\nwhere status = 'canceled'\ngroup by d\norder by d;\n" },
  { title: 'Deploy and rollback flow', kind: 'mermaid', content: 'flowchart TD\n  A[Deploy booking server] --> B{Payment test}\n  B -->|Pass| C[Deploy alert server]\n  B -->|Fail| D[Roll back]\n  C --> E[Tell the channel]\n  D --> F[Note the cause]' },
]

/** AI가 조작할 예시 사이트 */
const DESK = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Service desk</title><style>
body{font:15px/1.5 system-ui;margin:0;background:#f3f5f8;color:#1c2433}header{background:#22304a;color:#fff;padding:14px 28px;font-weight:700}main{max-width:820px;margin:22px auto;background:#fff;border-radius:12px;padding:22px 28px}
h1{font-size:20px;margin:0 0 14px}label{display:block;font-weight:600;margin:12px 0}input,select,textarea{display:block;width:100%;box-sizing:border-box;margin-top:5px;padding:9px 11px;border:1px solid #ccd3de;border-radius:8px;font:inherit}
button{margin-top:6px;padding:10px 22px;border:0;border-radius:8px;background:#2f6fde;color:#fff;font:inherit;font-weight:600}#o{margin:16px 0 0;padding:12px 14px;border-radius:8px;background:#e8f6ee;color:#1d6b41}#o:empty{display:none}
</style></head><body><header>Service desk</header><main><h1>New request</h1><label>Title<input aria-label="Title"></label><label>Type<select aria-label="Type"><option>Question</option><option>Access</option><option>Incident</option></select></label><label>Details<textarea aria-label="Details" rows="3"></textarea></label><button onclick="o.textContent='Filed. Request SR-1042 · '+document.querySelector('input').value">Submit</button><p id="o"></p></main></body></html>`

async function main() {
  const files = join(root, 'Work files')
  for (const d of ['Booking app/Quotes', 'Booking app/Design', 'Reports', 'Contracts']) mkdirSync(join(files, d), { recursive: true })
  const book = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Item', 'Qty', 'Price', 'Amount'],
    ['Booking screen', 1, 12000, 12000],
    ['Payments', 1, 8000, 8000],
    ['Alerts', 1, 3500, 3500],
    ['Testing and deploy', 1, 2500, 2500],
    ['Total', '', '', 26000],
  ])
  for (const k of Object.keys(sheet)) if (/^[CD]\d/.test(k) && sheet[k].t === 'n') sheet[k].z = '#,##0'
  sheet['!cols'] = [{ wch: 22 }, { wch: 8 }, { wch: 14 }, { wch: 14 }]
  XLSX.utils.book_append_sheet(book, sheet, 'Quotes')
  writeFileSync(join(files, 'Booking app/Quotes/Quote_v2.xlsx'), XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer)
  writeFileSync(join(files, 'Booking app/Quotes/Terms.txt'), 'Six weeks, paid after acceptance\n')
  writeFileSync(join(files, 'Booking app/Quotes/Request for quote.docx'), sampleDocx('Request for quote', 'We would like a quote for the new booking app.'))
  writeFileSync(join(files, 'Booking app/Design/Screen flow.pptx'), samplePptx(['Booking screens', 'Payment flow']))
  writeFileSync(join(files, 'Booking app/Design/API spec.md'), '# API spec\n\n- `POST /reservations` create a booking\n- `GET /reservations/{id}` read a booking\n')
  writeFileSync(join(files, 'Reports/Weekly report Dec week 3.docx'), sampleDocx('Weekly report', 'The second draft of the booking screen is done.'))
  writeFileSync(join(files, 'Reports/Quarterly review.pptx'), samplePptx(['Q4 summary', 'Next quarter']))
  writeFileSync(join(files, 'Contracts/Service agreement.hwp'), (await sampleHwp('Service agreement')).hwp)

  writeFileSync(join(files, 'Booking app/test.sh'), `printf '\\033[32m✓\\033[0m create booking (12)\\n\\033[32m✓\\033[0m change booking (8)\\n\\033[32m✓\\033[0m payment ok, fail, cancel (15)\\n\\033[32m✓\\033[0m send alerts (6)\\n\\n\\033[1m41 tests passed\\033[0m  3.2s\\n'\n`)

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
  await call(page, 'note.folderCreate', { name: 'Booking app' })
  await call(page, 'note.folderCreate', { name: 'Meetings' })
  const api = await note('Booking API notes', '# Booking API notes\n\nCreate, change and cancel a booking.\n', 'Booking app')
  await note('Payments memo', '# Payments memo\n\nChecked on staging\n', 'Booking app')
  await note('Deploy order', '# Deploy order\n\n1. Booking\n2. Payments\n3. Alerts\n', 'Booking app')
  await note('1:1 catch-up', '# 1:1 catch-up\n', 'Meetings')
  const meeting = await note(
    'Design review notes',
    `# Design review notes

**Attendees** Hana Kim, Daniel Park, Sara Lee

## Decisions

| Topic | Decision | Owner |
| --- | --- | --- |
| Booking screen | Go with draft A | Sara Lee |
| Payments | Staging first | Daniel Park |

## Booking flow

\`\`\`mermaid
flowchart LR
  A[Pick a date] --> B[Book] --> C{Payment}
  C -->|OK| D[Confirmation]
  C -->|Fail| A
\`\`\`

## To-do

- [x] Share the second draft
- [ ] Decide the deploy order
- [ ] Review the alert wording

See: [Booking API notes](krillspace://note/${api.id})
`,
    'Meetings',
  )

  // 일정과 할 일
  const ev = (title: string, d: number, h: number, m: number, mins: number, location?: string) =>
    call(page, 'calendar.createEvent', { source: 'local', title, start: at(d, h, m).toISOString(), end: new Date(at(d, h, m).getTime() + mins * 60000).toISOString(), remind: null, hold: false, ...(location ? { location } : {}) })
  const all = (title: string, from: number, to: number) => call(page, 'calendar.createEvent', { source: 'local', title, allDay: true, start: day(from), end: day(to + 1), remind: null, hold: false })
  await ev('Team standup', 0, 9, 30, 30, 'Room A')
  await ev('Draft review with Sara', 0, 16, 0, 60)
  await ev('Design review', 1, 10, 0, 90, 'Room B')
  await ev('Payment provider call', 4, 14, 0, 30)
  await ev('Weekly report', -3, 17, 0, 30)
  await ev('Customer meeting', -2, 13, 0, 60)
  await ev('Interview', 6, 11, 0, 60)
  await ev('Team standup', 3, 9, 30, 30)
  await ev('Team standup', 5, 9, 30, 30)
  await ev('1:1 catch-up', -8, 15, 0, 30)
  await all('Build the booking screen', -11, -7)
  await all('Payment testing', -4, -1)
  await all('Booking app deploy week', 3, 6)
  await all('Quote due', 7, 7)
  await call(page, 'tasks.create', { title: 'Ask payments for the deploy date', due: day(0) })
  await call(page, 'tasks.create', { title: 'Review the alert wording', due: day(1) })
  await call(page, 'tasks.create', { title: 'Send quote v2', due: day(4) })

  // 업무: 폴더를 고르는 창 대신 정한 폴더를 준다
  const addWork = async (name: string, folder: string) => {
    await app.evaluate(({ dialog }, p) => {
      ;(dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
    }, folder)
    const f = await call<{ id: string }>(page, 'ai.addFolder')
    const view = await call<{ projects: { id: string; name: string }[] }>(page, 'ai.saveProject', { name, folder: f.id })
    return view.projects.find((p) => p.name === name)!.id
  }
  const work = await addWork('Booking app', join(files, 'Booking app'))
  await addWork('Reports', join(files, 'Reports'))
  await call(page, 'settings.set', { agentCommand: fakeAgent({ board: BOARD, more: MORE, checkDay: at(3, 11).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), desk: deskUrl, meeting: meeting.id, checkStart: at(3, 11).toISOString(), checkEnd: at(3, 11, 30).toISOString() }) })

  // 워크스페이스와 채널
  step('워크스페이스')
  const PASSWORD = 'readme-demo-pass'
  await goTab(page, 'chat')
  await page.click('[data-testid=ws-create]')
  await page.fill('[data-testid=ws-name]', 'Booking team')
  await page.fill('[data-testid=ws-user]', 'Hana Kim')
  await page.fill('[data-testid=ws-password]', PASSWORD)
  await page.click('[data-testid=ws-submit]')
  const invite = await until('초대 코드', async () => {
    const t = (await page.textContent('[data-testid=ws-invite-code]'))?.trim()
    return t && /^WS1-/.test(t) ? t : undefined
  })
  const ws = (await call<{ id: string }[]>(page, 'ws.list'))[0].id
  const port = await until('받는 포트', async () => (await call<{ port: number | null }>(page, 'ws.invite', { ws })).port)
  await page.click('.dialog button:has-text("Close")')
  await goTab(b.page, 'chat')
  await b.page.click('[data-testid=ws-join]')
  await b.page.fill('[data-testid=ws-invite]', invite)
  await b.page.fill('[data-testid=ws-password]', PASSWORD)
  await b.page.fill('[data-testid=ws-user]', 'Daniel Park')
  await b.page.fill('[data-testid=ws-peer]', `127.0.0.1:${port}`)
  await b.page.click('[data-testid=ws-submit]')
  const ch: Record<string, string> = {}
  for (const n of ['general', 'booking-dev', 'design', 'deploy']) ch[n] = (await call<{ id: string }>(page, 'chat.createChannel', { ws, name: n })).id
  await until('두 사람', async () => (await call<{ members?: unknown[] } | unknown[]>(page, 'ws.members', { ws }).then((m) => (Array.isArray(m) ? m : (m.members ?? [])).length)) === 2)
  await until('채널이 b에 보임', async () => (await call<{ id: string }[]>(b.page, 'chat.channels', { ws })).some((c) => c.id === ch['deploy']))
  const members = await call<unknown>(page, 'ws.members', { ws })
  await call(page, 'ws.setAi', { ws, on: true })
  const list = (Array.isArray(members) ? members : (members as { members: unknown[] }).members) as { user: string; name: string }[]
  const me = list.find((m) => m.name.includes('Hana Kim'))!.user
  const dev = ch['booking-dev']
  const post = (p: Page, text: string, thread?: string, channel = dev) => call<{ id: string }>(p, 'chat.post', { ws, channel, text, ...(thread ? { thread } : {}) })
  const seen = (p: Page, text: string, channel = dev) => until(`글 ${text}`, async () => (await call<{ messages: { text: string }[] }>(p, 'chat.messages', { ws, channel })).messages.some((m) => m.text.includes(text)))
  await post(page, 'I will check the payment flow once more before we deploy tomorrow.')
  await seen(b.page, 'payment flow')
  const m1 = await post(b.page, 'Payment success, failure and cancel all passed on staging. Logs are in the thread.')
  await seen(page, 'all passed')
  await call(page, 'chat.react', { ws, message: m1.id, emoji: '👍' })
  await post(b.page, 'Cancel takes 0.4 s on average.', m1.id)
  await post(page, `Meeting notes are up. We only need to settle the alert wording.`)
  await seen(b.page, 'Meeting notes are up')
  await post(b.page, 'Looks good. Posting the deploy approval now.')
  await seen(page, 'Posting the deploy approval')
  const form = await call<{ id: string }>(page, 'chat.saveForm', {
    ws,
    channel: dev,
    shared: true,
    name: 'Deploy approval',
    fields: [
      { id: 'f1', label: 'What to deploy', type: 'text', required: true },
      { id: 'f2', label: 'Deploy date', type: 'date', required: true },
      { id: 'f3', label: 'Approver', type: 'person', required: true },
    ],
    flow: { who: ['f3'], buttons: [{ id: 'b1', label: 'Approve', style: 'primary', actions: [{ type: 'reply', text: 'Approved. Please go ahead.' }, { type: 'post', channel: ch['deploy'], text: 'Approved. Starting the deploy.' }] }, { id: 'b2', label: 'Reject', style: 'danger' }] },
  })
  await until('양식이 b에 보임', async () => (await call<{ forms: { id: string }[] }>(b.page, 'chat.forms', { ws, channel: dev })).forms.some((f) => f.id === form.id))
  await call(b.page, 'chat.postForm', { ws, channel: dev, form: form.id, values: { f1: 'Booking app 2.4', f2: day(3), f3: [me] } })
  await page.click('[data-testid=channels] li:has-text("booking-dev")')
  await page.waitForSelector('[data-testid=msgs] button:has-text("Approve")')
  await shot(page, 'chat')
  await page.click('[data-testid$=-form][aria-pressed]')
  await page.hover('[data-testid=form-pick-item]')
  await page.click('[data-testid=form-pick-edit]')
  await page.waitForSelector('[data-testid=form-edit] [data-testid=form-flow]')
  await page.locator('[data-testid=form-flow-who]').first().evaluate((e) => e.scrollIntoView({ block: 'start' }))
  await shot(page, 'form-edit', { of: '[data-testid=form-edit]' })
  await page.click('[data-testid=form-edit] .dialog-actions button:has-text("Cancel")')
  await page.waitForSelector('[data-testid=form-edit]', { state: 'detached' })
  await page.keyboard.press('Escape')

  // 작업
  step('작업')
  await post(b.page, 'What are we doing for lunch?', undefined, ch['general'])
  await call(page, 'ai.setCurrent', { project: work })
  await goTab(page, 'work')
  // 잠깐 뜨는 멘션 알림이 사진에 들지 않게 사라지길 기다린다
  await page.waitForSelector('text=You were mentioned', { timeout: 8000 }).catch(() => undefined)
  await page.waitForSelector('text=You were mentioned', { state: 'detached', timeout: 20_000 })
  const ask = async (text: string) => {
    // 탭을 막 열었을 때는 화면이 다시 그려지며 쓴 글이 지워질 수 있어, 보낼 수 있을 때까지 다시 쓴다
    await until('보내기 단추', async () => {
      await page.fill('[data-testid=agent-ask-input]', text)
      await pause(300)
      return page.locator('[data-testid=agent-ask-send]').isEnabled()
    })
    await page.click('[data-testid=agent-ask-send]')
  }
  await ask('Prepare for the design review tomorrow')
  await page.waitForSelector('[data-testid=agent-answer] table')
  await shot(page, 'work')
  await call(page, 'settings.set', { theme: 'dark' })
  await until('어두운 화면', () => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
  await shot(page, 'work-dark')
  await call(page, 'settings.set', { theme: 'light' })
  await ask(`Book a 30-minute pre-deploy check on ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][at(3, 11).getDay()]} at 11`)
  await page.waitForSelector('[data-testid=approval]')
  await page.click('[data-testid=approval-allow]')
  await page.waitForSelector('[data-testid=agent-answer]:has-text("It is on your calendar")')

  // 아티팩트
  await page.click('[data-testid=agent-conv-new]')
  await ask('Make a one-page deploy status board')
  await page.waitForSelector('[data-testid=work-shows] [data-testid=artifact-frame][data-state=ready]')
  await page.frameLocator('[data-testid=work-shows] [data-testid=artifact-frame]').locator('#n:has-text("2 / 4")').waitFor()
  await ask('Alert wording is at 70% now. Update it')
  await page.waitForSelector('[data-testid=work-shows] [data-testid=artifact][data-version="2"]')
  await page.waitForSelector('[data-testid=agent-answer]:has-text("Alert wording is now 70%")')
  await page.frameLocator('[data-testid=work-shows] [data-testid=artifact-frame]').locator('b:has-text("70%")').waitFor()
  await pause(800)
  await shot(page, 'artifact')
  await ask('Draw a deploy and rollback flowchart')
  await page.waitForSelector('[data-testid=agent-answer]:has-text("Here is the deploy and rollback flow")')
  await page.waitForSelector('[data-testid=work-shows] [data-testid=artifact]:has-text("Deploy and rollback flow")')
  await pause(1500)
  await shot(page, 'artifact-flow')
  await ask('Also write SQL that counts canceled bookings, and a customer notice')
  await page.waitForSelector('[data-testid=agent-answer]:has-text("the draft notice are ready")')
  while (await page.locator('[data-testid=work-show-tab-close]').count()) await page.locator('[data-testid=work-show-tab-close]').first().click()
  await page.click('[data-testid=artifacts-toggle]')
  await until('아티팩트 네 개', async () => (await page.locator('[data-testid=artifact-gallery] [data-testid=artifact-card]').count()) >= 4)
  await shot(page, 'artifact-list', { clip: { x: 332, y: 0, width: 728, height: 300 } })
  await page.click('[data-testid=artifacts-toggle]')

  // 일하는 도중에 끼어들기
  await page.click('[data-testid=agent-conv-new]')
  await ask('Draft my weekly report')
  await page.waitForSelector('[data-testid=agent-run][data-state=running] [data-testid=agent-steps]:has-text("tasks_list")')
  await ask('Make it a table, and add next week too')
  await page.waitForSelector('[data-testid=agent-turn-steer][data-failed=no]')
  await page.waitForSelector('[data-testid=agent-answer]:has-text("with next week added") table')
  await pause(500)
  await shot(page, 'steer', { clip: { x: 332, y: 0, width: 728, height: 390 } })

  // AI가 바꾼 것: 노트를 고치게 하고 앞뒤를 견준다
  await page.click('[data-testid=agent-conv-new]')
  await ask('Add the deploy date to the meeting notes')
  await until('회의록을 고침', async () => {
    if (await page.locator('[data-testid=agent-answer]:has-text("I added the deploy date")').count()) return true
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
  await page.fill('[data-testid=tag-input]', 'booking-dev')
  await page.locator('[data-testid=tag-hit]:has-text("booking-dev") [data-testid=tag-enter]').first().click()
  await page.waitForSelector('[data-testid=tag-crumb]:has-text("booking-dev")')
  await pause(600)
  await page.mouse.move(0, 0)
  await shot(page, 'attach', { keep: true, clip: { x: 332, y: 396, width: 728, height: 389 } })
  await page.keyboard.press('Escape')

  // 빠른 AI 질의 창
  await call(page, 'ask.show')
  const quick = await until('빠른 질의 창', () => app.windows().find((w) => w.url().endsWith('#ask')))
  await quick.waitForSelector('[data-testid=asker-input]')
  await quick.fill('[data-testid=asker-input]', 'What do we still need to decide this week?')
  await quick.press('[data-testid=asker-input]', 'Enter')
  await quick.waitForSelector('[data-testid=asker-answer]:has-text("There are two things")')
  await shot(quick, 'quick-ask')
  await call(page, 'ask.hide')

  // 사이트 조작: 승인 창과, AI가 조작하는 앱 브라우저(주소 줄과 페이지를 이어 붙인다)
  await ask('File a service desk request for payment test account access')
  await page.waitForSelector('[data-testid=approval]')
  await page.click('[data-testid=approval-allow]')
  await page.waitForSelector('[data-testid=approval]:has-text("Submit")')
  await page.waitForSelector('[data-testid=approval]:has-text("Payment test account")')
  await shot(page, 'approval', { of: '[data-testid=approval]' })
  await page.click('[data-testid=approval-session]')
  const grab = () =>
    app.evaluate(async ({ BaseWindow }) => {
      const w = BaseWindow.getAllWindows().find((x) => x.getTitle().includes('App browser'))!
      const views = w.contentView.children as unknown as { webContents: Electron.WebContents }[]
      if (!String(await views[1].webContents.executeJavaScript('document.getElementById("o").textContent')).includes('SR-1042')) return null
      return Promise.all(views.map(async (v) => (await v.webContents.capturePage()).toPNG().toString('base64')))
    })
  await until('접수됨', grab)
  await pause(700)
  const [bar, pg] = (await grab())!.map((x) => Buffer.from(x, 'base64'))
  await save('web-control', [{ png: bar, x: 0, y: 0, w: 0 }, { png: pg, x: 0, y: bar.readUInt32BE(20), w: 0 }], 20, true)
  await page.waitForSelector('[data-testid=agent-answer]:has-text("The request is filed")', { timeout: 30_000 })
  await app.evaluate(({ BaseWindow }) => void setTimeout(() => BaseWindow.getAllWindows().find((x) => x.getTitle().includes('App browser'))?.close()))

  // 예약
  const sched = (o: object) => call(page, 'agent.saveSchedule', { project: work, refs: [], enabled: true, ...o })
  await sched({ name: 'Morning briefing', prompt: 'Sum up my day and what was posted overnight', when: { kind: 'time', at: '08:50', days: [1, 2, 3, 4, 5] } })
  await sched({ name: 'Weekly report draft', prompt: 'Write up this week as a weekly report', when: { kind: 'time', at: '16:00', days: [5] } })
  await sched({ name: 'Meeting prep', prompt: 'Gather what I need for this meeting', when: { kind: 'event', match: 'review' } })
  await sched({ name: 'Reply drafts', prompt: 'Draft a reply to the message that mentions me', when: { kind: 'chat', ws, channel: dev, on: 'mention' } })
  await page.click('[data-testid=agent-schedules-toggle]')
  await page.waitForSelector('[data-testid=sched-item]:has-text("Reply drafts")')
  await shot(page, 'schedules', { clip: { x: 332, y: 0, width: 588, height: 400 } })
  await page.click('[data-testid=agent-schedules-toggle]')

  // 업무의 지침과 AI 설정
  await page.click('[data-testid=project-open]')
  await page.fill('[data-testid=project-guidelines]', 'Start with the conclusion. Write dates with the day of the week.\nAfter changing code, run the tests and include the result.')
  await page.click('[data-testid=project-guidelines-save]')
  const addFile = async (kind: string, name: string, desc: string) => {
    await page.click(`[data-testid=project-${kind}-add]`)
    await page.fill('[data-testid=project-new-name]', name)
    await page.fill('[data-testid=project-new-desc]', desc)
    await page.click('[data-testid=project-new-save]')
    await page.waitForSelector(`[data-testid=project-file]:has-text("${name}")`)
  }
  await addFile('skill', 'weekly-report', 'When writing the weekly report')
  await addFile('skill', 'release-note', 'When writing release notes')
  await addFile('agent', 'reviewer', 'When reviewing changed code')
  await addFile('command', 'review', 'Review the files I changed')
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
  if (seenText.includes('My Claude Code settings')) throw new Error('사진에 이 컴퓨터의 설정이 보인다')
  await shot(page, 'project', { of: '.project-page' })
  await page.evaluate(`document.querySelectorAll('[data-shot-hid]').forEach((x) => x.style.removeProperty('display'))`)
  await page.click('[data-testid=project-open]')

  // 노트, 파일, 일정
  await goTab(page, 'notes')
  await page.click('[data-testid=note-tree-item]:has-text("Design review notes")').catch(async () => {
    await page.click('[data-testid=note-tree] >> text=Meetings')
    await page.click('[data-testid=note-tree-item]:has-text("Design review notes")')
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
  await type(`cd "${join(files, 'Booking app')}" && clear`)
  await type('sh test.sh')
  await page.click('[data-testid=term-split-row]')
  await until('칸 둘', async () => (await page.locator('.term-pane').count()) === 2)
  await pause(800)
  await type(`cd "${join(files, 'Booking app')}" && clear`)
  await type('ls */')
  await shot(page, 'terminal', { keep: true })
  await menu('term.toggle')

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'files.focus'))
  await page.waitForSelector('[data-testid=file-pane]')
  const pane = page.locator('[data-testid=file-pane]').first()
  const enter = (n: string) => pane.locator(`[data-testid=file-row]:has-text("${n}")`).first().dblclick()
  if (await pane.locator('[data-testid=file-row]:has-text("Work files")').count()) await enter('Work files')
  await enter('Booking app')
  await enter('Quotes')
  await pane.locator('[data-testid=file-row]:has-text("Quote_v2")').first().click()
  await until('표 미리보기', async () => {
    for (const f of page.frames()) if (await f.locator('td:has-text("Booking screen")').count().catch(() => 0)) return true
    return false
  })
  // 임시 폴더의 긴 경로는 ~로 줄여 보인다
  await page.evaluate((base) => {
    for (const el of document.querySelectorAll<HTMLElement>('[data-testid=file-crumb]')) {
      if (el.textContent?.trim() === 'Work files') break
      el.style.display = 'none'
      if (el.nextElementSibling?.getAttribute('data-testid') !== 'file-crumb') (el.nextElementSibling as HTMLElement | null)?.style.setProperty('display', 'none')
    }
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (w.nextNode()) if (w.currentNode.nodeValue?.includes(base)) w.currentNode.nodeValue = w.currentNode.nodeValue.replace(/\/[^ ]*krillspace-shots-[^/]+/, '~')
  }, root.split('/').pop()!)
  await shot(page, 'files')

  await goTab(page, 'calendar')
  await page.click('.cal-views >> text=Month')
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
  await phone.waitForSelector(`${tab} >> text=Prepare for the design review`)
  await phone.locator('button:has-text("Prepare for the design review"), li:has-text("Prepare for the design review")').first().click()
  await phone.waitForSelector('.m-turn .m-md')
  await phone.evaluate(`document.querySelectorAll('.m-turn').forEach((x) => x.parentElement.scrollTo(0, 0))`)
  await shot(phone, 'phone-work', { radius: R })
  // 답 속의 노트 링크를 누르면 폰의 노트 탭에서 열린다
  await phone.click('.m-applink:has-text("Design review notes")')
  await phone.waitForSelector('[data-testid=m-note]:has-text("Decisions")')
  // 폰에서 맡기고 폰에서 승인한다
  await phone.click('[data-testid=m-tab-work]')
  await back()
  await phone.click('.m-new')
  await phone.fill(`${tab} .m-input textarea`, 'File a service desk request for test account access')
  await phone.click(`${tab} .m-send`)
  await phone.click('[data-testid=m-approval-allow]')
  await phone.waitForSelector('[data-testid=m-approval]:has-text("Submit")')
  await phone.waitForSelector('[data-testid=m-approval]:has-text("Payment test account")')
  await shot(phone, 'phone-approval', { radius: R })
  await phone.click('[data-testid=m-approval-deny]')
  await phone.waitForSelector(`${tab} .m-turn.done .m-md`)
  await app.evaluate(({ BaseWindow }) => void setTimeout(() => BaseWindow.getAllWindows().find((x) => x.getTitle().includes('App browser'))?.close()))
  await back()
  await phone.click('[data-testid=m-schedules-open]')
  await phone.waitForSelector('[data-testid=m-sched]:has-text("Morning briefing")')
  await shot(phone, 'phone-schedules', { radius: R })
  await back()
  await phone.click('[data-testid=m-artifacts-open]')
  await phone.click('[data-testid=m-artifacts] button:has-text("Deploy status")')
  await phone.frameLocator('[data-testid=m-artifact] [data-testid=artifact-frame]').locator('#n:has-text("2 / 4")').waitFor()
  await pause(800)
  await shot(phone, 'phone-artifact', { radius: R })
  await phone.click('[data-testid=m-artifact] .m-back')
  await phone.click('[data-testid=m-tab-chat]')
  await phone.locator('[data-testid=m-channels] li button:has-text("booking-dev")').first().click()
  await phone.waitForSelector('[data-testid=m-flow-button]')
  await shot(phone, 'phone-chat', { radius: R })
  await phone.click('[data-testid=m-act-form]')
  await phone.click('[data-testid=m-form-item]:has-text("Deploy approval")')
  await phone.fill('[data-testid=m-field-0] input', 'Booking app 2.4.1')
  await phone.fill('[data-testid=m-field-1] input', day(4))
  await phone.click('[data-testid=m-field-2] button:has-text("Daniel Park")')
  await shot(phone, 'phone-form', { radius: R })
  await back()
  await phone.mouse.click(20, 60)
  await phone.click('[data-testid=m-tab-calendar]')
  await phone.waitForSelector('[data-testid=m-calendar]')
  await shot(phone, 'phone-calendar', { radius: R })
  await phone.click('[data-testid=m-tab-files]')
  await phone.waitForSelector(`${tab} button:has-text("Quote_v2")`, { timeout: 30_000 })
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
