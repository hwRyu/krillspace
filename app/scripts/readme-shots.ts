// README에 넣는 화면 사진을 찍는다: 빌드한 앱 두 개를 임시 폴더로 띄우고, 지어낸 예시 자료를 넣어 docs/images에 저장한다.
//   npx electron-vite build && npm run build:mobile && npx tsx scripts/readme-shots.ts
// 실제 네트워크와 실제 에이전트는 쓰지 않는다(127.0.0.1만, 에이전트는 아래의 가짜 스크립트).
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  const app = await electron.launch({ args: ['.'], env })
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
async function shot(page: Page, name: string) {
  await page.mouse.move(0, 0)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
  await pause(500)
  await page.screenshot({ path: join(out, `${name}.png`) })
  step(name)
}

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
function fakeAgent(ids: Record<string, string>): string {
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
  return JSON.parse(JSON.parse(t.replace(/^[\\s\\S]*?data: /, '')).result.content[0].text)
}
const done = (result) => { out({ type: 'result', subtype: 'success', is_error: false, result }); process.exit(0) }
createInterface({ input: process.stdin }).once('line', async (l) => {
  const q = JSON.parse(l).message.content
  out({ type: 'system', subtype: 'init', session_id: 'demo-1' })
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

  const a = await launch('a', files)
  const b = await launch('b', files)
  const { app, page } = a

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
  await call(page, 'settings.set', { agentCommand: fakeAgent({ meeting: meeting.id, checkStart: at(3, 11).toISOString(), checkEnd: at(3, 11, 30).toISOString() }) })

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
    flow: { who: ['f3'], buttons: [{ id: 'b1', label: '승인', style: 'primary', actions: [{ type: 'reply', text: '승인했습니다. 진행해 주세요.' }] }, { id: 'b2', label: '반려', style: 'danger' }] },
  })
  await until('양식이 b에 보임', async () => (await call<{ forms: { id: string }[] }>(b.page, 'chat.forms', { ws, channel: dev })).forms.some((f) => f.id === form.id))
  await call(b.page, 'chat.postForm', { ws, channel: dev, form: form.id, values: { f1: '예약 서비스 2.4', f2: day(3), f3: [me] } })
  await page.click('[data-testid=channels] li:has-text("예약-개발")')
  await page.waitForSelector('[data-testid=msgs] button:has-text("승인")')
  await shot(page, 'chat')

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
  await ask('월요일 11시에 배포 전 점검 30분 잡아 줘')
  await page.waitForSelector('[data-testid=approval]')
  await shot(page, 'approval')
  await page.click('[data-testid=approval-allow]')
  await page.waitForSelector('[data-testid=agent-answer]:has-text("일정을 잡았습니다")')

  // 노트, 파일, 일정
  await goTab(page, 'notes')
  await page.click('[data-testid=note-tree-item]:has-text("설계 검토 회의록")').catch(async () => {
    await page.click('[data-testid=note-tree] >> text=회의')
    await page.click('[data-testid=note-tree-item]:has-text("설계 검토 회의록")')
  })
  await page.waitForSelector('.cm-content svg', { timeout: 20_000 })
  await shot(page, 'notes')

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

  // 폰
  step('폰')
  await page.click('[data-testid=app-settings]')
  await page.click('[data-testid=settings-tab-mobile]')
  await page.click('[data-testid=mobile-pair]')
  await page.waitForSelector('[data-testid=mobile-pairing] svg')
  const url = (await call<{ pairing: { url: string } }>(page, 'mobile.status')).pairing.url
  await app.evaluate(({ BrowserWindow }, u) => void new BrowserWindow({ width: 390, height: 780, useContentSize: true, webPreferences: { partition: 'shots-phone' } }).loadURL(u), url)
  const phone = await until('폰 창', () => app.windows().find((w) => w.url().startsWith(url.split('/#')[0])))
  await phone.waitForSelector('.m-new')
  await phone.selectOption('.m-tab:not([hidden]) select.m-project', work)
  await phone.waitForSelector('.m-tab:not([hidden]) >> text=내일 설계 검토')
  await phone.locator('button:has-text("내일 설계 검토"), li:has-text("내일 설계 검토")').first().click()
  await phone.waitForSelector('.m-turn .m-md')
  await shot(phone, 'phone-work')
  // 답 속의 노트 링크를 누르면 폰의 노트 탭에서 열린다
  await phone.click('.m-applink:has-text("설계 검토 회의록")')
  await phone.waitForSelector('[data-testid=m-note]:has-text("정한 것")')
  await phone.click('[data-testid=m-tab-chat]')
  await phone.locator('[data-testid=m-channels] li button:has-text("예약-개발")').first().click()
  await phone.waitForSelector('[data-testid=m-messages]')
  await shot(phone, 'phone-chat')
  await phone.click('[data-testid=m-tab-calendar]')
  await phone.waitForSelector('[data-testid=m-calendar]')
  await shot(phone, 'phone-calendar')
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
