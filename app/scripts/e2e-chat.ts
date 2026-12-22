// 빌드한 앱 두 개를 띄워 워크스페이스 참여와 채팅 동기화를 확인한다. 각자 임시 앱 데이터 폴더와 노트 폴더를 쓴다.
// 연결은 이 컴퓨터 안(127.0.0.1)에서만 하고, LAN 탐색은 끈다(실제 네트워크에 아무것도 보내지 않는다).
//   npm run e2e:chat
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'

// 메시지 없는 assert.ok가 실패하면 Node가 원본 코드를 읽어 글을 만들다 멈출 수 있다(윈도우 CI에서 30분 멈춤, watchdog도 못 돎). 기본 메시지를 준다(줄 번호는 스택에 남음)
const okRaw = assert.ok
assert.ok = ((v: unknown, m?: string | Error) => okRaw(v, m ?? '조건이 거짓')) as typeof assert.ok

/** 시험 터미널의 셸. 시험이 sh 문법으로 치므로 윈도우에서는 Git for Windows의 bash(Actions 윈도우 기기에 깔려 있음) */
const E2E_SHELL = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/sh'

const root = mkdtempSync(join(tmpdir(), 'krillspace-e2e-chat-'))
const shots = join(process.cwd(), 'e2e-out')
mkdirSync(shots, { recursive: true })

const PASSWORD = '사내암호-e2e'
const NEW_PASSWORD = '바꾼암호-e2e'
const started = Date.now()
const step = (s: string) => console.log(`· [${Math.round((Date.now() - started) / 1000)}s]`, s)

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

async function until<T>(what: string, fn: () => T | undefined | false | Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`시간 초과: ${what}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

interface Inst {
  name: string
  data: string
  vault: string
  /** 받아들인 확인 창의 글(차례대로) */
  asked: string[]
  app: ElectronApplication
  page: Page
}
const running: ElectronApplication[] = []

/** 왼쪽 줄의 탭으로 간다. 이미 그 탭이면 누르지 않는다(보고 있는 탭을 다시 누르면 사이드바가 접힌다) */
async function goTab(page: Page, name: string) {
  const sel = `[data-testid=tab-${name}]`
  if ((await page.getAttribute(sel, 'aria-selected')) !== 'true') await page.click(sel)
}

async function launch(name: string): Promise<Inst> {
  const data = join(root, name, 'data')
  const vault = join(root, name, 'vault')
  mkdirSync(vault, { recursive: true })
  const env = {
    ...process.env,
    KRILLSPACE_DATA_DIR: data,
    KRILLSPACE_VAULT: vault,
    KRILLSPACE_FILE_ROOTS: vault,
    KRILLSPACE_GUIDE: '0',
    KRILLSPACE_SHELL: E2E_SHELL,
    KRILLSPACE_SYNC_HOST: '127.0.0.1',
    // 자리 비움은 이 컴퓨터의 실제 입력에 달려 있어, 시험에서는 늘 쓰는 중으로 둔다
    KRILLSPACE_IDLE_S: '0',
    KRILLSPACE_SYNC_PORT: '0',
    KRILLSPACE_SYNC_LAN: '0',
    // 시스템 알림은 띄우지 않는다(앱 안의 알림 이벤트만 확인한다)
    KRILLSPACE_NOTIFY: '0',
    // 화면 글의 처음 언어. 이 시험은 한국어 화면의 글로 단추를 찾는다(영어 화면은 e2e.ts의 언어 단계가 따로 봄)
    KRILLSPACE_LANG: 'ko',
    // 처음 여는 탭의 튜토리얼은 튜토리얼 단계에서만 띄운다
    KRILLSPACE_TOUR: '0',
    // 시험 중에는 전역 단축키를 잡지 않는다(실제로 쓰는 앱과 부딪치지 않게)
    KRILLSPACE_QUICK_KEY: 'off',
    KRILLSPACE_FIND_KEY: 'off',
    KRILLSPACE_ASK_KEY: 'off',
    KRILLSPACE_EVENT_KEY: 'off',
    // 노트의 변경이 8개 쌓이면 스냅샷으로 압축한다(기본은 500)
    KRILLSPACE_SNAP_EVERY: '8',
    // 공유 폴더는 0.5초마다 읽는다(기본은 5초)
    KRILLSPACE_FOLDER_POLL_MS: '500',
  } as Record<string, string>
  delete env['ELECTRON_RENDERER_URL']
  const app = await electron.launch({ args: ['.'], env })
  running.push(app)
  const page = await app.firstWindow()
  page.on('pageerror', (e) => console.error(`화면 오류(${name}):`, e.message))
  // 지우기·역할 바꾸기 같은 확인 창은 받아들인다
  const asked: string[] = []
  page.on('dialog', (d) => (asked.push(d.message()), void d.accept()))
  await page.waitForSelector('.sidebar')
  // 첫 화면은 작업 탭이다. 시험들은 노트에서 시작한다
  await goTab(page, 'notes')
  return { name, data, vault, app, page, asked }
}

async function quit(i: Inst) {
  const proc = i.app.process()
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => proc.once('exit', (code, signal) => resolve({ code, signal })))
  await i.app.close()
  running.splice(running.indexOf(i.app), 1)
  assert.deepEqual(await exited, { code: 0, signal: null }, `앱이 정상으로 끝나야 한다: ${i.name}`)
}

const value = async <T,>(page: Page, command: string, args: unknown = {}): Promise<T> => {
  const r = (await page.evaluate(([c, a]) => window.krillspace.invoke(c as string, a, 'e2e'), [command, args] as const)) as { ok: true; value: T } | { ok: false; error: { code: string } }
  assert.ok(r.ok, `${command} 실패: ${r.ok ? '' : r.error.code}`)
  return r.value
}

async function makeRecoveryKey(page: Page) {
  await page.waitForSelector('.dialog')
  await page.click('.dialog button:has-text("복구 키 만들기")')
  const key = (await page.textContent('[data-testid=recovery-key]'))!.trim()
  await page.fill('input[aria-label="마지막 네 글자"]', key.slice(-4))
  await page.click('.dialog button:has-text("보관했습니다")')
  await page.waitForSelector('.dialog:has-text("복구 키가 준비되었습니다")')
  await page.click('.dialog button:has-text("닫기")')
  await page.waitForSelector('.dialog', { state: 'detached' })
}

const texts = (page: Page) => page.locator('[data-testid=msgs] [data-testid=msg]').allInnerTexts()
const send = async (page: Page, text: string, where = 'composer') => {
  await page.fill(`[data-testid=${where}]`, text)
  await page.press(`[data-testid=${where}]`, 'Enter')
}
const logsOf = (i: Inst) =>
  readdirSync(join(i.data, 'logs'))
    .flatMap((f) => readFileSync(join(i.data, 'logs', f), 'utf8').trim().split('\n'))
    .map((l) => JSON.parse(l) as Record<string, unknown>)

async function main() {
  const a = await launch('a')
  let b = await launch('b')

  step('복구 키가 없으면 워크스페이스를 만들 수 없다고 알려 준다')
  await a.page.waitForSelector('.dialog')
  await a.page.click('.dialog button.ghost')
  await a.page.waitForSelector('.dialog', { state: 'detached' })
  await goTab(a.page, 'chat')
  await a.page.waitForSelector('[data-testid=chat-empty]:has-text("복구 키가 필요합니다")')
  await a.page.click('[data-testid=chat-empty] button:has-text("복구 키 만들기")')
  await makeRecoveryKey(a.page)
  await makeRecoveryKey(b.page)

  step('튜토리얼: 워크스페이스가 없을 때는 만들기와 참여를 알려 준다')
  await a.page.waitForSelector('[data-testid=ws-create]')
  const emptySeen = await walkTour(a.page, 'chat-tour', 'tour-chat', join(shots, 'chat-0t-tour-empty.png'))
  assert.equal(emptySeen, 4, '워크스페이스란, 만들기, 참여, 다시 보기')
  // 따로 적는다: 워크스페이스가 생긴 뒤 채널 튜토리얼이 처음 한 번 저절로 뜰 수 있게
  assert.deepEqual(await a.page.evaluate(() => [localStorage.getItem('krillspace.tour.chat-start'), localStorage.getItem('krillspace.tour.chat')]), ['done', null])

  step('워크스페이스를 만들면 초대 코드가 나온다. 받는 포트는 이 컴퓨터 안에서만 연다')
  await a.page.click('[data-testid=ws-create]')
  await a.page.fill('[data-testid=ws-name]', '개발팀')
  await a.page.fill('[data-testid=ws-user]', '김에이')
  await a.page.fill('[data-testid=ws-password]', PASSWORD)
  await a.page.click('[data-testid=ws-submit]')
  const invite = await until('초대 코드', async () => {
    const t = (await a.page.textContent('[data-testid=ws-invite-code]'))?.trim()
    return t && /^WS1-/.test(t) ? t : undefined
  })
  const ws = (await value<{ id: string }[]>(a.page, 'ws.list'))[0].id
  const port = await until('받는 포트', async () => (await value<{ port: number | null }>(a.page, 'ws.invite', { ws })).port)
  await a.page.screenshot({ path: join(shots, 'chat-1-settings.png') })
  await a.page.click('.dialog button:has-text("닫기")')

  step('채널을 만들고 메시지를 올린다')
  await a.page.click('[data-testid=channel-add]')
  await a.page.fill('[data-testid=channel-name]', '일반')
  await a.page.press('[data-testid=channel-name]', 'Enter')
  await a.page.waitForSelector('[data-testid=channel-title]:has-text("# 일반")')
  await send(a.page, '안녕하세요, 첫 글입니다')
  await until('a의 첫 글', async () => (await texts(a.page)).some((t) => t.includes('첫 글입니다')))

  step('틀린 암호로 참여하면 받아 주지 않는다. 암호를 다시 넣으면 참여하고 지난 글을 받는다')
  await goTab(b.page, 'chat')
  await b.page.click('[data-testid=ws-join]')
  await b.page.fill('[data-testid=ws-invite]', invite.toLowerCase())
  await b.page.fill('[data-testid=ws-password]', '틀린-암호')
  await b.page.fill('[data-testid=ws-user]', '박비')
  await b.page.fill('[data-testid=ws-peer]', `127.0.0.1:${port}`)
  await b.page.click('[data-testid=ws-submit]')
  await b.page.waitForSelector('[data-testid=ws-banner]:has-text("암호가 맞지 않아")', { timeout: 15_000 })
  await b.page.click('[data-testid=ws-banner] button')
  await b.page.fill('[data-testid=ws-repassword]', PASSWORD)
  await b.page.click('.dialog button:has-text("다시 참여")')
  await b.page.click('.dialog button:has-text("닫기")')
  await b.page.waitForSelector('[data-testid=channels] li:has-text("# 일반")', { timeout: 15_000 })
  await until('b가 받은 첫 글', async () => (await texts(b.page)).some((t) => t.includes('김에이') && t.includes('첫 글입니다')))
  await b.page.waitForSelector('[data-testid=ws-status]:has-text("멤버 2명 · 기기 1대 연결됨")')
  await a.page.waitForSelector('[data-testid=ws-status]:has-text("멤버 2명 · 기기 1대 연결됨")')

  step('다른 기기가 올린 글이 바로 보이고, 채팅을 보고 있지 않으면 읽지 않은 수가 뜬다')
  await goTab(a.page, 'notes')
  await send(b.page, '반갑습니다 https://example.com/doc 참고하세요')
  await a.page.waitForSelector('[data-testid=tab-chat] .badge:has-text("1")')
  await goTab(a.page, 'chat')
  await until('a가 받은 글', async () => (await texts(a.page)).some((t) => t.includes('박비') && t.includes('반갑습니다')))
  await a.page.waitForSelector('[data-testid=tab-chat] .badge', { state: 'detached' })
  // 글은 글자 그대로 보인다(주소만 누를 수 있다)
  assert.equal(await a.page.locator('[data-testid=msgs] .msg-text button.link').count(), 1)

  step('스레드에 답글을 달고, 반응·수정·삭제가 양쪽에 반영된다')
  const first = b.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '첫 글입니다' })
  await first.hover()
  await first.locator('.msg-tools button:has-text("답글")').click()
  await b.page.waitForSelector('[data-testid=thread]')
  // 스레드 칸의 왼쪽 가장자리를 끌어 넓힌다(창이 좁으면 넓힐 자리가 없다: 화면이 1024x768인 윈도우 시험 기기)
  if ((await b.page.evaluate(() => window.innerWidth)) >= 1200) {
    const thBox = (await b.page.locator('[data-testid=thread]').boundingBox())!
    const thGrip = (await b.page.locator('[data-testid=thread-grip]').boundingBox())!
    await b.page.mouse.move(thGrip.x + thGrip.width / 2, thGrip.y + Math.min(200, thGrip.height / 2))
    await b.page.mouse.down()
    await b.page.mouse.move(thGrip.x - 120, thGrip.y + Math.min(200, thGrip.height / 2), { steps: 5 })
    await b.page.mouse.up()
    await until('스레드 칸 넓히기', async () => (await b.page.locator('[data-testid=thread]').boundingBox())!.width > thBox.width + 80)
  }
  await send(b.page, '스레드에 단 답글', 'thread-composer')
  await a.page.waitForSelector('[data-testid=replies]:has-text("답글 1개")')
  const mine = a.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '첫 글입니다' })
  await mine.hover()
  await mine.locator('.msg-tools button:has-text("👍")').click()
  await b.page.waitForSelector('[data-testid=msgs] .chip:has-text("👍 1")')
  await mine.hover()
  // 편집·삭제는 도구 줄의 '더 보기' 메뉴에 있다
  await mine.locator('[data-testid=msg-more]').click()
  await a.page.click('[data-testid=msg-menu] [data-testid=msg-menu-edit]')
  await a.page.fill('.msg-edit textarea', '안녕하세요, 고친 글입니다')
  await a.page.press('.msg-edit textarea', 'Enter')
  await until('b에 보이는 수정', async () => (await texts(b.page)).some((t) => t.includes('고친 글입니다') && t.includes('(수정됨)')))
  const theirs = b.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '반갑습니다' })
  await theirs.hover()
  await theirs.locator('[data-testid=msg-more]').click()
  await b.page.click('[data-testid=msg-menu] [data-testid=msg-menu-delete]')
  await until('a에 보이는 삭제', async () => (await texts(a.page)).some((t) => t.includes('삭제된 메시지입니다')))
  await a.page.screenshot({ path: join(shots, 'chat-2-a.png') })
  await b.page.screenshot({ path: join(shots, 'chat-3-b-thread.png') })
  // 스레드 칸을 가장 좁게 해도 도구 줄은 칸 안에 뜨고, 가로 스크롤이 생기지 않으며, 단추가 눌린다
  {
    const g = (await b.page.locator('[data-testid=thread-grip]').boundingBox())!
    const y = g.y + Math.min(200, g.height / 2)
    await b.page.mouse.move(g.x + g.width / 2, y)
    await b.page.mouse.down()
    await b.page.mouse.move(g.x + 900, y, { steps: 5 })
    await b.page.mouse.up()
    await until('스레드 칸 좁히기', async () => (await b.page.locator('[data-testid=thread]').boundingBox())!.width <= 262)
    const reply = b.page.locator('[data-testid=thread] [data-testid=msg]', { hasText: '스레드에 단 답글' })
    await reply.hover()
    const fit = await reply.evaluate((el) => {
      const list = el.closest('ul')!
      const tools = el.querySelector('.msg-tools')!.getBoundingClientRect()
      const box = el.closest('[data-testid=thread]')!.getBoundingClientRect()
      return { scroll: list.scrollWidth - list.clientWidth, inside: tools.width > 0 && tools.left >= box.left && tools.right <= box.right }
    })
    assert.deepEqual(fit, { scroll: 0, inside: true })
    await b.page.screenshot({ path: join(shots, 'chat-3b-thread-narrow.png') })
    await reply.locator('.msg-tools button:has-text("👍")').click()
    await reply.locator('.chip:has-text("👍 1")').waitFor()
    await reply.locator('.chip:has-text("👍 1")').click()
    await reply.locator('.chip').waitFor({ state: 'detached' })
    await b.page.dblclick('[data-testid=thread-grip]')
  }

  step('스레드를 노트로 정리하면 노트 폴더에 파일이 생기고 그 노트가 열린다')
  await a.page.click('[data-testid=replies]')
  await a.page.waitForSelector('[data-testid=thread]')
  await a.page.click('[data-testid=thread-note]')
  await a.page.waitForSelector('.cm-content')
  const noteFile = await until('스레드 노트 파일', () => readdirSync(a.vault).find((f) => f.includes('스레드')))
  const note = readFileSync(join(a.vault, noteFile), 'utf8')
  assert.match(note, /\*\*김에이\*\*.*고친 글입니다/)
  assert.match(note, /\*\*박비\*\*.*스레드에 단 답글/)
  assert.match(note, /^#일반 · \[스레드 열기\]\(krillspace:\/\/thread\/[0-9a-f]{32}~/)
  assert.ok(!noteFile.includes('일반'), '채널 이름은 파일 이름에 넣지 않는다(파일 이름은 로그에 남는다)')

  const channelId = (await value<{ id: string }[]>(a.page, 'chat.channels', { ws }))[0].id
  const channelOf = async (i: Inst) => (await value<{ unread: number; mentions: number; notify: string }[]>(i.page, 'chat.channels', { ws }))[0]

  step('@를 치면 멘션 후보가 뜨고, 멘션된 사람에게 표시와 배지가 간다. 모아보기에서 그 글로 갈 수 있다')
  await b.page.click('[data-testid=composer]')
  await b.page.keyboard.type('@김')
  await b.page.waitForSelector('[data-testid=mention-menu] li.selected:has-text("@김에이")')
  await b.page.keyboard.press('Enter')
  assert.equal(await b.page.inputValue('[data-testid=composer]'), '@김에이 ')
  await b.page.keyboard.type('확인 부탁드립니다')
  assert.equal(await b.page.inputValue('[data-testid=composer]'), '@김에이 확인 부탁드립니다', '후보를 고른 바로 뒤에 친 글자가 제자리에 들어간다')
  await b.page.keyboard.press('Enter')
  await a.page.waitForSelector('[data-testid=chat-badge]:has-text("@1")')
  assert.equal((await channelOf(a)).mentions, 1)
  // 종(통합 알림)에도 쌓인다: 배지가 뜨고, 창에서 그 알림을 누르면 그 글이 있는 채널로 간다
  await a.page.waitForSelector('[data-testid=alerts-badge]')
  await a.page.click('[data-testid=alerts]')
  await a.page.waitForSelector('[data-testid=alert-item].fresh:has-text("#일반에서 나를 멘션했습니다")')
  await a.page.waitForSelector('[data-testid=alerts-badge]', { state: 'detached' })
  await a.page.screenshot({ path: join(shots, 'chat-4a-alerts.png') })
  await a.page.click('[data-testid=alert-item]:has-text("나를 멘션했습니다") .rail-alerts-item')
  await a.page.waitForSelector('[data-testid=alerts-pop]', { state: 'detached' })
  await a.page.waitForSelector('[data-testid=tab-chat][aria-selected=true]')
  await a.page.waitForSelector('[data-testid=channel-title]:has-text("# 일반")')
  // 그 채널을 열어 봤으니 종에 쌓인 그 채널의 알림은 비워진다
  await a.page.click('[data-testid=alerts]')
  await a.page.waitForSelector('[data-testid=alerts-pop]')
  await until('열어 본 채널의 알림은 지워짐', async () => (await a.page.locator('[data-testid=alert-item]:has-text("일반")').count()) === 0)
  await a.page.keyboard.press('Escape')
  await a.page.waitForSelector('[data-testid=alerts-pop]', { state: 'detached' })
  await goTab(a.page, 'chat')
  await a.page.waitForSelector('[data-testid=msgs] .msg.mentions-me .mention:has-text("@김에이")')
  await b.page.waitForSelector('[data-testid=msgs] .msg .mention:has-text("@김에이")')
  assert.equal(await b.page.locator('[data-testid=msgs] .msg.mentions-me').count(), 0, '멘션한 사람 자신에게는 표시하지 않는다')
  await a.page.click('[data-testid=activity-item]')
  await a.page.click('[data-testid=activity-mention]:has-text("확인 부탁드립니다")')
  await a.page.waitForSelector('[data-testid=channel-title]:has-text("# 일반")')
  await a.page.screenshot({ path: join(shots, 'chat-4-mention.png') })

  step('사용자 그룹을 만들면 다른 기기에도 보이고, @그룹이름으로 그룹의 멤버를 멘션한다')
  await a.page.click('[data-testid=group-add]')
  await a.page.fill('[data-testid=group-name]', '기획조')
  await a.page.locator('[data-testid=group-members] label', { hasText: '박비' }).locator('input').check()
  await a.page.screenshot({ path: join(shots, 'chat-5-group.png') })
  await a.page.click('[data-testid=group-save]')
  await a.page.waitForSelector('[data-testid=group-dialog]', { state: 'detached' })
  await b.page.waitForSelector('[data-testid=group-item]:has-text("@기획조")')
  await send(a.page, '@기획조 회의 시작합니다')
  await b.page.waitForSelector('[data-testid=msgs] .msg.mentions-me .mention:has-text("@기획조")')
  const act = await value<{ mentions: { text: string }[] }>(b.page, 'chat.activity', { ws })
  assert.deepEqual(
    act.mentions.map((m) => m.text),
    ['@기획조 회의 시작합니다'],
  )

  step('스레드 알림을 끄고 켤 수 있고, 채널 알림을 끄면 채널이 흐리게 보인다')
  await b.page.waitForSelector('[data-testid=thread-follow]:has-text("알림 켜짐")') // 답글을 단 스레드는 저절로 켜진다
  await b.page.click('[data-testid=thread-follow]')
  await b.page.waitForSelector('[data-testid=thread-follow]:has-text("알림 꺼짐")')
  await b.page.click('[data-testid=thread-follow]')
  await b.page.waitForSelector('[data-testid=thread-follow]:has-text("알림 켜짐")')
  await a.page.selectOption('[data-testid=channel-notify]', 'mute')
  await a.page.waitForSelector('[data-testid=channel-item].muted')
  assert.equal((await channelOf(a)).notify, 'mute')
  await a.page.selectOption('[data-testid=channel-notify]', 'mentions')
  await a.page.waitForSelector('[data-testid=channel-item].muted', { state: 'detached' })

  step('채널 머리의 "이 채널로 AI 열기"는 AI 접근을 켠 워크스페이스에서만 되고, ✨ 메뉴에서 터미널 탭을 열어 에이전트를 띄운다. 채널에서 넘어간 작업 탭도 그 채널을 기준으로 돈다')
  await value(a.page, 'settings.set', { agentCommand: 'echo' }) // 시험에서는 진짜 에이전트를 띄우지 않는다
  // AI 접근이 꺼져 있어도 ✨ 메뉴는 열리고, 까닭과 그 자리에서 켜는 단추만 보인다. 누르면 켜지고 메뉴가 바뀐다
  assert.equal(await a.page.isDisabled('[data-testid=channel-ai-menu]'), false, '꺼져 있어도 막지 않는다')
  await a.page.click('[data-testid=channel-ai-menu][data-off=yes]')
  await a.page.waitForSelector('[data-testid=channel-ai-menu-pop] [data-testid=ai-off]:has-text("AI 접근이 꺼져")')
  assert.equal(await a.page.locator('[data-testid=channel-ai-menu-pop] [data-testid=channel-missed]').count(), 0, '꺼져 있으면 맡길 일은 보이지 않는다')
  await a.page.locator('[data-testid=channel-ai-menu-pop]').screenshot({ path: join(shots, 'chat-ai-off.png') })
  await a.page.click('[data-testid=channel-ai-menu-pop] [data-testid=ai-off-fix]:has-text("AI 접근 켜기")')
  await until('AI 접근이 켜짐', async () => (await value<{ id: string; aiAccess?: boolean }[]>(a.page, 'ws.list')).find((x) => x.id === ws)?.aiAccess === true)
  // 채널 머리의 ✨ 하나: 놓친 대화 요약, 작업판, 터미널, 팀 프롬프트가 한 메뉴에
  await a.page.waitForSelector('[data-testid=channel-ai-menu-pop] [data-testid=channel-missed]')
  await a.page.waitForSelector('[data-testid=channel-ai-menu-pop] [data-testid=channel-prompts]')
  // 메뉴 맨 위에 이 메뉴의 일이 어느 업무로 도는지 보인다
  await a.page.waitForSelector('[data-testid=channel-ai-menu-pop] [data-testid=ai-menu-project]:has-text("기본 업무")')
  await a.page.screenshot({ path: join(shots, 'chat-ai-menu.png') })
  await a.page.click('[data-testid=channel-ai]')
  await a.page.waitForSelector('[data-testid=channel-ai-menu-pop]', { state: 'detached' })
  type Tabs = { sessions: { id: string; title: string }[] }
  await until('채널 AI 탭', async () => (await value<Tabs>(a.page, 'term.tabs')).sessions.some((x) => x.title.startsWith('🤖')))
  const aiTab = (await value<Tabs>(a.page, 'term.tabs')).sessions.find((x) => x.title.startsWith('🤖'))!
  await until('에이전트 명령을 침', async () => (await a.page.$$eval('[data-testid=terminal] .xterm-rows', (els) => els.map((e) => (e as HTMLElement).innerText).join('\n'))).includes('echo'))
  await a.page.screenshot({ path: join(shots, 'chat-ai-channel.png') })
  await value(a.page, 'term.close', { id: aiTab.id })
  // ✨ 메뉴의 "작업 탭에서 맡기기"로 작업 탭에 가면 그 채널은 저절로 붙지 않고 "#일반 붙이기" 제안으로 보인다. 누르면 칩이 붙고 그 채널의 지침을 따른다고 보인다
  await a.page.click('[data-testid=channel-ai-menu]')
  await a.page.click('[data-testid=channel-ai-menu-pop] [data-testid=channel-board]')
  await a.page.waitForSelector('[data-testid=tab-work][aria-selected=true]')
  await a.page.waitForSelector('[data-testid=agent-context]:has-text("일반")')
  assert.equal(await a.page.locator('[data-testid=agent-context-on]').count(), 0, '붙이기 전에는 지침이 붙지 않는다')
  await a.page.click('[data-testid=agent-context]')
  await a.page.waitForSelector('[data-testid=ask-ref]:has-text("일반"):has-text("오늘")')
  await a.page.waitForSelector('[data-testid=agent-context-on]:has-text("일반")')
  await a.page.waitForSelector('[data-testid=agent-context]', { state: 'detached' })
  await a.page.click('[data-testid=ask-ref-remove]')
  await a.page.waitForSelector('[data-testid=agent-context]:has-text("일반")')
  // 맡기는 칸에서 #을 치면 자료·장소 고르기 창. Tab으로 기간을 바꾸고, Enter로 채널을 그 기간으로 붙인다
  await a.page.focus('[data-testid=agent-ask-input]')
  await a.page.keyboard.press('#')
  await a.page.waitForSelector('[data-testid=tag-picker] [data-testid=tag-hit]:has-text("# 일반")')
  assert.equal(await a.page.getAttribute('[data-testid=ask-range-today]', 'aria-checked'), 'true')
  await a.page.keyboard.press('Tab')
  assert.equal(await a.page.getAttribute('[data-testid=ask-range-3d]', 'aria-checked'), 'true')
  await a.page.fill('[data-testid=tag-input]', '일반')
  await a.page.screenshot({ path: join(shots, 'chat-ask-channel.png') })
  await a.page.keyboard.press('Enter')
  await a.page.waitForSelector('[data-testid=tag-picker]', { state: 'detached' })
  await a.page.waitForSelector('[data-testid=ask-ref]:has-text("# 일반"):has-text("최근 3일")')
  assert.equal(await a.page.inputValue('[data-testid=agent-ask-input]'), '', '고르면 #은 글에 남지 않는다')
  // 같은 채널을 다른 기간으로 다시 고르면 그 칩이 바뀐다(둘이 되지 않는다)
  await a.page.click('[data-testid=agent-ask-channel]')
  await a.page.click('[data-testid=ask-range-7d]')
  await a.page.locator('[data-testid=tag-hit]:has-text("# 일반")').first().click()
  await a.page.waitForSelector('[data-testid=ask-ref]:has-text("최근 7일")')
  assert.equal(await a.page.locator('[data-testid=ask-ref]').count(), 1)
  await a.page.click('[data-testid=ask-ref-remove]')
  await a.page.waitForSelector('[data-testid=ask-ref]', { state: 'detached' })
  // → 로 채널 안에 들어가 좁힌다: 기간·메시지·양식. 메시지 단계에서 그 기간의 글 하나를 붙인다. Backspace로 한 단계 위로
  await a.page.focus('[data-testid=agent-ask-input]')
  await a.page.keyboard.press('#')
  await a.page.fill('[data-testid=tag-input]', '일반')
  await a.page.waitForSelector('[data-testid=tag-hit]:has-text("# 일반")')
  await a.page.keyboard.press('ArrowRight')
  await a.page.waitForSelector('[data-testid=tag-crumb]:has-text("일반")')
  assert.equal(await a.page.locator('[data-testid=tag-hit]').count(), 3, '기간, 메시지, 양식')
  await a.page.keyboard.press('ArrowDown')
  await a.page.keyboard.press('ArrowRight')
  await a.page.waitForSelector('[data-testid=tag-crumb]:has-text("메시지")')
  await a.page.click('[data-testid=ask-range-1y]')
  await a.page.waitForSelector('[data-testid=tag-picker] [data-testid=tag-hit]')
  await a.page.screenshot({ path: join(shots, 'chat-ask-message.png') })
  await a.page.keyboard.press('Backspace')
  await a.page.waitForSelector('[data-testid=tag-hit]:has-text("메시지")')
  await a.page.keyboard.press('ArrowDown')
  await a.page.keyboard.press('ArrowRight')
  await a.page.waitForSelector('[data-testid=tag-crumb]:has-text("메시지")')
  await a.page.waitForSelector('[data-testid=tag-picker] [data-testid=tag-hit]')
  await a.page.keyboard.press('Enter')
  await a.page.waitForSelector('[data-testid=tag-picker]', { state: 'detached' })
  await a.page.waitForSelector('[data-testid=ask-ref]:has-text("# 일반 ›")')
  await a.page.waitForSelector('[data-testid=agent-context-on]:has-text("일반")')
  await a.page.click('[data-testid=ask-ref-remove]')
  // 고르지 않고 Esc로 닫으면 #이 글자로 들어간다. @는 사람 고르기, ? 는 규칙 도움말
  await a.page.focus('[data-testid=agent-ask-input]')
  await a.page.keyboard.press('#')
  await a.page.waitForSelector('[data-testid=tag-picker]')
  await a.page.click('[data-testid=tag-help]')
  await a.page.waitForSelector('[data-testid=tag-picker] [data-testid=tag-rules]')
  await a.page.keyboard.press('Escape')
  await a.page.waitForSelector('[data-testid=tag-picker]', { state: 'detached' })
  assert.equal(await a.page.inputValue('[data-testid=agent-ask-input]'), '#')
  await a.page.fill('[data-testid=agent-ask-input]', '')
  await a.page.keyboard.press('@')
  await a.page.waitForSelector('[data-testid=person-picker]')
  await a.page.keyboard.press('Escape')
  await a.page.waitForSelector('[data-testid=person-picker]', { state: 'detached' })
  assert.equal(await a.page.inputValue('[data-testid=agent-ask-input]'), '@')
  await a.page.fill('[data-testid=agent-ask-input]', '이 사람 글 정리 ')
  await a.page.keyboard.press('@')
  await a.page.locator('[data-testid=person-picker] [data-testid=tag-hit]:has-text("@")').first().click()
  await a.page.waitForSelector('[data-testid=person-picker]', { state: 'detached' })
  assert.match(await a.page.inputValue('[data-testid=agent-ask-input]'), /^이 사람 글 정리 @\S/, '고른 사람이 글에 @이름으로 들어간다')
  await a.page.waitForSelector('[data-testid=ask-ref]:has-text("@")')
  await a.page.click('[data-testid=ask-ref]:has-text("@") [data-testid=ask-ref-remove]')
  await a.page.fill('[data-testid=agent-ask-input]', '')
  // AI에게 숨긴 채널은 흐리게 보이고 눌러도 붙지 않는다
  await value(a.page, 'chat.setAiHidden', { ws, channel: channelId, hidden: true })
  await a.page.click('[data-testid=agent-ask-channel]')
  await a.page.waitForSelector('[data-testid=tag-hit][data-off=yes]:has-text("# 일반")')
  await a.page.locator('[data-testid=tag-hit]:has-text("# 일반") .insert-title').first().click() // 줄을 눌러도 붙지 않는다
  assert.equal(await a.page.locator('[data-testid=ask-ref]').count(), 0)
  // 그 줄의 "AI가 읽게 하기"로 그 자리에서 풀면 고를 수 있게 된다
  await a.page.click('[data-testid=tag-hit][data-off=yes]:has-text("# 일반") [data-testid=tag-fix]')
  await a.page.waitForSelector('[data-testid=tag-hit]:not([data-off]):has-text("# 일반")')
  await until('숨김이 풀림', async () => !(await value<{ id: string; aiHidden?: boolean }[]>(a.page, 'chat.channels', { ws })).find((x) => x.id === channelId)?.aiHidden)
  await a.page.keyboard.press('Escape')
  await a.page.waitForSelector('[data-testid=tag-picker]', { state: 'detached' })
  await value(a.page, 'chat.setAiHidden', { ws, channel: channelId, hidden: false })
  await goTab(a.page, 'chat')
  await a.page.waitForSelector('[data-testid=work-view]', { state: 'detached' })
  // AI에게 숨긴 채널에서는 채널 머리의 AI 단추가 막힌다
  await value(a.page, 'chat.setAiHidden', { ws, channel: channelId, hidden: true })
  await a.page.click('[data-testid=channel-ai-menu][data-off=yes]')
  await a.page.waitForSelector('[data-testid=channel-ai-menu-pop] [data-testid=ai-off]:has-text("숨겨")')
  await a.page.click('[data-testid=channel-ai-menu-pop] [data-testid=ai-off-fix]')
  await a.page.waitForSelector('[data-testid=channel-ai-menu]:not([data-off])')
  // 팀 프롬프트가 없으면 채널 설정의 AI 칸으로 바로 간다
  await a.page.waitForSelector('[data-testid=channel-ai-menu-pop] [data-testid=channel-prompts-setup]')
  await a.page.click('[data-testid=channel-ai-menu-pop] [data-testid=channel-prompts-setup]')
  await a.page.waitForSelector('[data-testid=channel-dialog] [data-testid=channel-tab-ai][aria-selected=true]')
  await a.page.click('[data-testid=channel-dialog-close]')
  await value(a.page, 'ws.setAi', { ws, on: false })
  await value(a.page, 'settings.set', { agentCommand: 'claude' })

  step('이모지 표에서 골라 반응을 달고, 글에도 넣는다')
  const called = b.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '회의 시작합니다' })
  await called.hover()
  await called.locator('[data-testid=react-more]').click()
  await b.page.click('[data-testid=emoji-picker] button:has-text("🚀")')
  await a.page.waitForSelector('[data-testid=msgs] .chip:has-text("🚀 1")')
  await a.page.click('[data-testid=composer-emoji]')
  await a.page.click('[data-testid=emoji-picker] button:has-text("🙏")')
  assert.equal(await a.page.inputValue('[data-testid=composer]'), '🙏')
  await a.page.press('[data-testid=composer]', 'Enter')
  await until('b가 받은 이모지 글', async () => (await texts(b.page)).some((t) => t.includes('🙏')))

  step('공유 노트를 채널 아래에 만들어 양쪽에서 함께 고치면 같은 내용이 된다')
  // 고른 채널(# 일반) 아래에 만든다
  await a.page.click('[data-testid=channel-item]:has-text("# 일반")')
  await a.page.click('[data-testid=wsnote-add]')
  await a.page.fill('[data-testid=wsnote-name]', '회의록')
  await a.page.press('[data-testid=wsnote-name]', 'Enter')
  await a.page.waitForSelector('[data-testid=wsnote] .cm-content')
  await a.page.click('[data-testid=wsnote] .cm-content')
  await a.page.keyboard.type('안건 하나')
  const generalCh = (await value<{ id: string; name: string }[]>(a.page, 'chat.channels', { ws })).find((c) => c.name === '일반')!
  assert.equal((await value<{ title: string; channel?: string }[]>(a.page, 'wsnote.list', { ws })).find((n) => n.title === '회의록')?.channel, generalCh.id)
  await a.page.waitForSelector('[data-testid=wsnote-tree-item]:has-text("회의록")')
  // b에서는 채널 줄의 노트 단추로 펼치고, 채널 아래 "노트"를 눌러 노트 화면을 연다
  await b.page.click('[data-testid=channel-item]:has-text("# 일반") [data-testid=channel-notes]', { timeout: 15_000 })
  await b.page.click(`[data-testid=channel-notes-open][data-channel="${generalCh.id}"]`)
  await b.page.waitForSelector('[data-testid=note-browser]')
  await b.page.click('[data-testid=wsnote-tree-item]:has-text("회의록")')
  assert.equal(await b.page.inputValue('[data-testid=wsnote-channel]'), generalCh.id)
  await b.page.waitForSelector('[data-testid=wsnote] .cm-content:has-text("안건 하나")', { timeout: 15_000 })
  await b.page.click('[data-testid=wsnote] .cm-content')
  await b.page.keyboard.press('Meta+ArrowDown')
  await b.page.keyboard.type(' 그리고 비가 덧붙임')
  await a.page.waitForSelector('[data-testid=wsnote] .cm-content:has-text("비가 덧붙임")', { timeout: 15_000 })
  const noteId = (await value<{ id: string }[]>(a.page, 'wsnote.list', { ws }))[0].id
  const shared = await until('양쪽의 같은 노트', async () => {
    const [x, y] = [await value<{ content: string }>(a.page, 'wsnote.read', { ws, note: noteId }), await value<{ content: string }>(b.page, 'wsnote.read', { ws, note: noteId })]
    return x.content === y.content && x.content.includes('안건 하나') && x.content.includes('비가 덧붙임') ? x.content : undefined
  })
  assert.ok(shared.length > 0)
  await a.page.screenshot({ path: join(shots, 'chat-6-shared-note.png') })

  step('공유 노트에 댓글을 달고 @멘션하면 상대의 댓글 칸에 멘션 표시와 함께 보이고, 채널에서도 그 노트의 댓글로 보인다')
  await b.page.click('[data-testid=wsnote-comments]')
  await b.page.waitForSelector('[data-testid=note-comments-empty]')
  await b.page.click('[data-testid=note-comment-input]')
  await b.page.keyboard.type('@김에')
  await b.page.waitForSelector('[data-testid=note-comment-mentions] li.selected:has-text("@김에이")')
  await b.page.keyboard.press('Enter')
  await b.page.keyboard.type('안건 숫자 확인해 주세요')
  await b.page.keyboard.press('Enter')
  await b.page.waitForSelector('[data-testid=note-comment]:has-text("안건 숫자 확인해 주세요")')
  assert.equal(await b.page.inputValue('[data-testid=note-comment-input]'), '')
  await a.page.click('[data-testid=wsnote-comments]')
  await a.page.waitForSelector('[data-testid=note-comment].mention:has-text("안건 숫자 확인해 주세요") .mention:has-text("@김에이")', { timeout: 15_000 })
  await a.page.screenshot({ path: join(shots, 'chat-6a-note-comments.png') })
  const noteTalk = await value<{ text: string; mentionsMe: boolean; channel: string; refs: { kind: string; id: string }[] }[]>(a.page, 'chat.noteComments', { ws, note: noteId })
  assert.deepEqual(
    noteTalk.map((m) => [m.text, m.mentionsMe, m.channel, m.refs.map((r) => `${r.kind}:${r.id}`)]),
    [['@김에이 안건 숫자 확인해 주세요', true, generalCh.id, [`note:${noteId}`]]],
  )
  // 댓글 칸은 닫아도 이 기기에 기억한다(다음 단계에 방해되지 않게 닫는다)
  await a.page.click('[data-testid=wsnote-comments]')
  await b.page.click('[data-testid=wsnote-comments]')
  await a.page.waitForSelector('[data-testid=note-comments]', { state: 'detached' })

  step('노트를 여러 번 고치면 관리자 기기가 기록을 압축하고, 다른 기기는 스냅샷을 받아 같은 내용으로 이어 쓴다')
  const docFiles = (i: Inst) => (existsSync(join(i.data, 'workspaces', ws, 'docs')) ? readdirSync(join(i.data, 'workspaces', ws, 'docs')) : [])
  assert.equal(docFiles(a).filter((f) => f.endsWith('.snap')).length, 0)
  await a.page.click('[data-testid=wsnote] .cm-content')
  await a.page.keyboard.press('Meta+ArrowDown')
  // 입력이 잠깐 멈출 때마다 변경 하나로 서명된다
  for (let i = 1; i <= 10; i++) {
    await a.page.keyboard.type(` 압축${i}`)
    await a.page.waitForTimeout(450)
  }
  await until('a가 만든 스냅샷', () => docFiles(a).some((f) => f.endsWith('.snap')))
  await until('b가 받은 스냅샷', () => docFiles(b).some((f) => f.endsWith('.snap')))
  // 스냅샷에 담긴 낱개 변경은 따로 두었다
  for (const i of [a, b]) assert.ok(docFiles(i).some((f) => /\.old\.\d+$/.test(f)), `${i.name}: 따로 둔 낱개 변경`)
  await b.page.waitForSelector('[data-testid=wsnote] .cm-content:has-text("압축10")', { timeout: 15_000 })
  await b.page.click('[data-testid=wsnote] .cm-content')
  await b.page.keyboard.press('Meta+ArrowDown')
  await b.page.keyboard.type(' 스냅샷 뒤에 비가 씀')
  const compacted = await until('스냅샷 뒤에도 같은 노트', async () => {
    const [x, y] = [await value<{ content: string }>(a.page, 'wsnote.read', { ws, note: noteId }), await value<{ content: string }>(b.page, 'wsnote.read', { ws, note: noteId })]
    return x.content === y.content && x.content.includes('압축10') && x.content.includes('스냅샷 뒤에 비가 씀') ? x.content : undefined
  })
  assert.ok(compacted.includes('안건 하나') && compacted.includes('비가 덧붙임'))

  step('채널의 노트 화면에서 폴더로 정리하고, 제목과 본문으로 찾는다')
  // 노트를 연 화면의 왼쪽이 그 채널의 폴더 트리다
  await a.page.click('[data-testid=note-browser-new-folder]')
  await a.page.fill('[data-testid=wsnote-tree-folder-name]', '회의 모음')
  await a.page.press('[data-testid=wsnote-tree-folder-name]', 'Enter')
  await a.page.waitForSelector('[data-testid=wsnote-tree-folder][data-name="회의 모음"]')
  // 노트를 끌어다 폴더에 놓는다
  // Playwright의 끌기는 Electron 창에서 사용자 정의 형식을 싣지 못할 때가 있어, 같은 DataTransfer로 끌기 사건을 직접 보낸다
  // (tsx가 함수에 이름 붙이는 코드를 넣으므로 글로 보낸다)
  await a.page.evaluate(`(() => {
    const src = [...document.querySelectorAll('[data-testid=wsnote-tree-item]')].find((e) => e.textContent.includes('회의록'))
    const dst = document.querySelector('[data-testid=wsnote-tree-folder][data-name="회의 모음"]')
    const dt = new DataTransfer()
    for (const [el, type] of [[src, 'dragstart'], [dst, 'dragenter'], [dst, 'dragover'], [dst, 'drop'], [src, 'dragend']])
      el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
  })()`)
  const folderId = await until('폴더에 든 노트', async () => {
    const f = (await value<{ id: string; name: string }[]>(a.page, 'wsnote.folders', { ws })).find((x) => x.name === '회의 모음')
    const n = (await value<{ id: string; folder?: string }[]>(a.page, 'wsnote.list', { ws })).find((x) => x.id === noteId)
    return f && n?.folder === f.id ? f.id : undefined
  })
  // 노트를 넣은 폴더는 펴지고, 연 노트가 들어 있어도 꺾쇠로 다시 접힌다
  await a.page.waitForSelector('[data-testid=wsnote-tree-item]:has-text("회의록")')
  await a.page.click('[data-testid=wsnote-tree-folder][data-name="회의 모음"] [data-testid=wsnote-tree-caret]')
  await until('접힌 폴더', async () => (await a.page.locator('[data-testid=wsnote-tree-item]').count()) === 0)
  await a.page.click('[data-testid=wsnote-tree-folder][data-name="회의 모음"] [data-testid=wsnote-tree-caret]')
  await a.page.waitForSelector('[data-testid=wsnote-tree-item]:has-text("회의록")')
  // b도 같은 폴더를 본다. 폴더를 고르면 오른쪽에 그 폴더의 노트 표
  await b.page.waitForSelector('[data-testid=wsnote-tree-folder][data-name="회의 모음"]', { timeout: 15_000 })
  await until('b가 받은 노트의 폴더', async () => (await value<{ id: string; folder?: string }[]>(b.page, 'wsnote.list', { ws })).find((x) => x.id === noteId)?.folder === folderId)
  await b.page.click('[data-testid=wsnote-tree-folder][data-name="회의 모음"]')
  await b.page.waitForSelector('[data-testid=note-browser-row]:has-text("회의록")')
  await b.page.screenshot({ path: join(shots, 'chat-6c-note-browser.png') })
  // 본문으로 찾아 연다
  await b.page.fill('[data-testid=note-browser-search]', '압축10')
  await until('본문으로 찾은 노트', async () => (await b.page.locator('[data-testid=note-browser-hit]').count()) === 1)
  await b.page.click('[data-testid=note-browser-hit]')
  await b.page.waitForSelector('[data-testid=wsnote] .cm-content:has-text("압축10")')
  await b.page.fill('[data-testid=note-browser-search]', '')
  // 모든 노트의 표에서 맨 위로 옮긴다
  await b.page.click('[data-testid=note-browser-all]')
  await b.page.selectOption('[data-testid=note-browser-row]:has-text("회의록") [data-testid=note-browser-move]', '')
  await until('맨 위로 옮긴 노트', async () => (await value<{ id: string; folder?: string }[]>(a.page, 'wsnote.list', { ws })).find((x) => x.id === noteId)?.folder === undefined)
  // 노트를 맨 위에 고정하면 사이드바의 "고정됨"에 보이고, 누르면 열린다
  await b.page.click('[data-testid=note-browser-all]')
  await b.page.hover('[data-testid=wsnote-tree-item]:has-text("회의록")')
  await b.page.click('[data-testid=wsnote-tree-item]:has-text("회의록") [data-testid=wsnote-tree-pin]')
  await b.page.waitForSelector('[data-testid=pinned-note]:has-text("회의록")')
  await b.page.click('[data-testid=note-browser-close]')
  await a.page.click('[data-testid=note-browser-close]')
  await b.page.click('[data-testid=pinned-note]:has-text("회의록")')
  await b.page.waitForSelector('[data-testid=wsnote] .cm-content:has-text("압축10")')
  // 고정은 이 기기에만 있다
  assert.equal(await a.page.locator('[data-testid=pinned-note]').count(), 0)
  await b.page.click('[data-testid=pinned-note]:has-text("회의록") [data-testid=pinned-note-unpin]')
  await b.page.waitForSelector('[data-testid=pinned-note]', { state: 'detached' })
  await b.page.click('[data-testid=note-browser-close]')

  step('공유 노트를 대화 옆에 띄워 놓고 채널에 보내면, 받은 쪽은 노트 이름을 눌러 대화 옆에서 함께 본다')
  // 채널 줄의 노트가 접혀 있으면 편다
  if ((await a.page.locator(`[data-testid=channel-notes-open][data-channel="${generalCh.id}"]`).count()) === 0) await a.page.click('[data-testid=channel-item]:has-text("# 일반") [data-testid=channel-notes]')
  await a.page.click(`[data-testid=channel-notes-open][data-channel="${generalCh.id}"]`)
  await a.page.click('[data-testid=note-browser] [data-testid=wsnote-tree-item]:has-text("회의록")')
  await a.page.click('[data-testid=wsnote] [data-testid=wsnote-beside]')
  // 채널의 대화와 노트가 나란히 보인다
  await a.page.waitForSelector('[data-testid=side-note] [data-testid=wsnote] .cm-content:has-text("압축10")')
  await a.page.waitForSelector('[data-testid=msgs]')
  await a.page.click('[data-testid=side-note-share]')
  await a.page.waitForSelector('[data-testid=msgs] [data-testid=ref-chip]:has-text("회의록")')
  // 받은 쪽: 주소가 아니라 노트 이름으로 보이고, 누르면 대화를 떠나지 않고 옆에 열린다
  await b.page.click('[data-testid=channel-item]:has-text("# 일반")')
  await b.page.click('[data-testid=msgs] [data-testid=ref-chip]:has-text("회의록")', { timeout: 15_000 })
  await b.page.waitForSelector('[data-testid=side-note] [data-testid=wsnote] .cm-content:has-text("압축10")')
  await b.page.waitForSelector('[data-testid=composer]')
  // 옆의 노트를 고치면서 이야기한다
  await b.page.click('[data-testid=side-note] .cm-content')
  await b.page.keyboard.press('Meta+ArrowDown')
  await b.page.keyboard.type(' 옆에서 고침')
  await a.page.waitForSelector('[data-testid=side-note] .cm-content:has-text("옆에서 고침")', { timeout: 15_000 })
  await b.page.screenshot({ path: join(shots, 'chat-6d-note-beside.png') })
  // 스레드가 열려 있으면 스레드에도 보낼 수 있다
  const shareMsg = b.page.locator('[data-testid=msgs] [data-testid=msg]:has([data-testid=ref-chip])').last()
  await shareMsg.hover()
  await shareMsg.locator('.msg-tools button:has-text("답글")').click()
  await b.page.waitForSelector('[data-testid=thread]')
  await b.page.click('[data-testid=side-note-share-thread]')
  await b.page.waitForSelector('[data-testid=thread] [data-testid=ref-chip]:has-text("회의록")')
  await b.page.click('[data-testid=side-note-close]')
  await b.page.waitForSelector('[data-testid=side-note]', { state: 'detached' })

  step('입력 칸의 일정 단추로 일정을 골라 바로 보낸다(플러그인 없이 앱의 "내 일정"에 둔 일정)')
  await b.page.click('[data-testid=composer-event]')
  await b.page.waitForSelector('[data-testid=event-share]:has-text("앞으로 2주 동안 일정이 없습니다")')
  await b.page.keyboard.press('Escape')
  await b.page.waitForSelector('[data-testid=event-share]', { state: 'detached' })
  const soon = new Date(Date.now() + 2 * 3600000)
  await value(b.page, 'calendar.createEvent', { source: 'local', title: '설계 검토 e2e', start: soon.toISOString(), location: '회의실 B' })
  // 참석 여부를 묻지 않고 보내면(처음 값) 알리기만 하는 일정 글이라 참석 단추가 없다
  await value(b.page, 'calendar.createEvent', { source: 'local', title: '내 작업 e2e', start: soon.toISOString() })
  await b.page.click('[data-testid=composer-event]')
  assert.equal(await b.page.isChecked('[data-testid=event-share-ask]'), false)
  await b.page.fill('[data-testid=event-share-search]', '내 작업')
  await b.page.click('[data-testid=event-share-item]:has-text("내 작업 e2e")')
  await b.page.waitForSelector('[data-testid=msgs] [data-testid=msg]:has-text("🗓️ 내 작업 e2e")')
  assert.equal(await b.page.locator('[data-testid=msgs] [data-testid=msg]:has-text("🗓️ 내 작업 e2e") [data-testid=msg-rsvp]').count(), 0, '알리기만 하는 일정에는 참석 단추가 없다')
  await b.page.fill('[data-testid=composer]', '쓰던 글')
  await b.page.click('[data-testid=composer-event]')
  await b.page.check('[data-testid=event-share-ask]')
  await b.page.fill('[data-testid=event-share-search]', '설계')
  await b.page.click('[data-testid=event-share-item]:has-text("설계 검토 e2e")')
  await b.page.waitForSelector('[data-testid=event-share]', { state: 'detached' })
  // 채널에 일정 글이 올라가고 상대도 받는다. 쓰던 글은 그대로다
  await b.page.waitForSelector('[data-testid=msgs] [data-testid=msg]:has-text("📅 설계 검토 e2e"):has-text("회의실 B")')
  await a.page.waitForSelector('[data-testid=msgs] [data-testid=msg]:has-text("📅 설계 검토 e2e")', { timeout: 15_000 })
  assert.equal(await b.page.inputValue('[data-testid=composer]'), '쓰던 글')
  await b.page.fill('[data-testid=composer]', '')
  await b.page.screenshot({ path: join(shots, 'chat-6e-event-share.png') })
  await b.page.click('[data-testid=thread] button[aria-label="스레드 닫기"]')

  step('채팅에 올린 일정에 참석·미정·불참으로 답하고(하나만), 메시지를 오른쪽 클릭해 할 일로 더하고 노트에 담는다')
  const eventMsg = (p: Page) => p.locator('[data-testid=msgs] [data-testid=msg]:has-text("📅 설계 검토 e2e")')
  await eventMsg(b.page).locator('[data-testid=rsvp-yes]').click()
  await a.page.waitForSelector('[data-testid=msgs] [data-testid=msg]:has-text("📅 설계 검토 e2e") [data-testid=rsvp-yes]:has-text("참석 1")', { timeout: 15_000 })
  await eventMsg(b.page).locator('[data-testid=rsvp-maybe]').click()
  await a.page.waitForSelector('[data-testid=msgs] [data-testid=msg]:has-text("📅 설계 검토 e2e") [data-testid=rsvp-maybe]:has-text("미정 1")', { timeout: 15_000 })
  await until('참석은 거둠', async () => (await eventMsg(a.page).locator('[data-testid=rsvp-yes]').textContent())?.trim() === '✅ 참석')
  assert.equal(await eventMsg(b.page).locator('[data-testid=rsvp-maybe]').getAttribute('aria-pressed'), 'true')
  // 카드에는 수만 있고(이름을 늘어놓지 않음), 명단 단추를 누르면 창에서 응답별로 이름을 본다. 단추의 풍선 도움말에도 이름
  assert.equal(await eventMsg(a.page).locator('[data-testid=rsvp-maybe-who]').count(), 0)
  assert.equal(await eventMsg(a.page).locator('[data-testid=rsvp-maybe]').getAttribute('title'), '박비')
  // 참석 반응은 아래 반응 줄에 따로 보이지 않는다
  assert.equal(await eventMsg(a.page).locator('.msg-foot .chip').count(), 0)
  await a.page.screenshot({ path: join(shots, 'chat-6f-rsvp.png') })
  await eventMsg(a.page).locator('[data-testid=rsvp-who-open]').click()
  // 응답별 탭 하나만 보인다. 처음에는 응답이 있는 첫 탭(미정), 탭에 수
  await a.page.waitForSelector('[data-testid=rsvp-dialog] [data-testid=rsvp-maybe-who]:has-text("박비")')
  assert.equal(await a.page.getAttribute('[data-testid=rsvp-dialog] [data-testid=rsvp-maybe-tab]', 'aria-selected'), 'true')
  assert.ok((await a.page.textContent('[data-testid=rsvp-dialog] [data-testid=rsvp-maybe-tab]'))!.includes('1'))
  assert.equal(await a.page.locator('[data-testid=rsvp-filter]').count(), 0, '사람이 적으면 이름 찾기 칸은 없다')
  await a.page.screenshot({ path: join(shots, 'chat-6g-rsvp-dialog.png') })
  await a.page.keyboard.press('ArrowLeft')
  await a.page.waitForSelector('[data-testid=rsvp-dialog] [data-testid=rsvp-yes-who]:has-text("아직 없음")')
  await a.page.keyboard.press('Escape')
  await a.page.waitForSelector('[data-testid=rsvp-dialog]', { state: 'detached' })
  await a.page.fill('[data-testid=composer]', '금요일까지 보고서 정리\n표 숫자 다시 확인')
  await a.page.press('[data-testid=composer]', 'Enter')
  const report = a.page.locator('[data-testid=msgs] [data-testid=msg]:has-text("금요일까지 보고서 정리")')
  await report.waitFor()
  await report.click({ button: 'right', position: { x: 60, y: 8 } })
  await a.page.click('[data-testid=msg-menu] [data-testid=msg-menu-task]')
  const tasks = () => value<{ tasks: { title: string; notes?: string; link?: string }[] }>(a.page, 'tasks.list', {})
  await until('할 일로 더함', async () => (await tasks()).tasks.some((x) => x.title === '금요일까지 보고서 정리'))
  const task = (await tasks()).tasks.find((x) => x.title === '금요일까지 보고서 정리')!
  assert.ok(task.link?.startsWith('krillspace://msg/'), '할 일에 메시지 링크')
  assert.ok(task.notes?.includes('표 숫자 다시 확인'), '여러 줄이면 글 전체가 메모')
  // 노트에 담기: 새 노트로 담고 그 노트가 열린다
  await report.click({ button: 'right', position: { x: 60, y: 8 } })
  await a.page.click('[data-testid=msg-menu] [data-testid=msg-menu-note]')
  await a.page.click('[data-testid=note-picker] [data-testid=note-picker-new]')
  await a.page.waitForSelector('.cm-content:has-text("표 숫자 다시 확인")')
  await a.page.waitForSelector('.cm-content:has-text("원래 메시지")')
  // 할 일 목록(일정 탭)에서 나온 곳을 열면 그 메시지로 간다
  await goTab(a.page, 'calendar')
  const row = a.page.locator('[data-testid=tasks] [data-testid=task]:has-text("금요일까지 보고서 정리")')
  await row.waitFor()
  await a.page.screenshot({ path: join(shots, 'chat-6g-tasks.png') })
  await row.hover()
  await row.locator('[data-testid=task-link]').click()
  await a.page.waitForSelector('[data-testid=msgs] [data-testid=msg]:has-text("금요일까지 보고서 정리")')
  await goTab(a.page, 'calendar')
  // 끝낸 할 일은 곧 목록에서 빠지므로 check()(눌린 상태를 다시 확인함) 말고 click()으로 누르고 결과는 명령으로 본다
  await row.locator('[data-testid=task-done]').click()
  await until('할 일 끝냄', async () => !(await tasks()).tasks.some((x) => x.title === '금요일까지 보고서 정리'))
  await goTab(a.page, 'chat')

  step('채널을 오른쪽 클릭해 맨 위에 고정하고, 빈 곳을 오른쪽 클릭해 만들기 메뉴를 연다')
  await a.page.click('[data-testid=channel-item]:has-text("# 일반")', { button: 'right' })
  await a.page.click('[data-testid=channel-menu] [data-testid=menu-pin]')
  await a.page.waitForSelector('[data-testid=pinned-header]')
  // 고정한 채널은 "고정됨" 바로 아래로 옮겨 간다
  await until('고정됨 아래의 채널', () => a.page.$eval('[data-testid=pinned-header]', (el) => el.nextElementSibling?.textContent?.includes('# 일반')))
  assert.equal(await a.page.locator('[data-testid=channel-item]:has-text("# 일반")').count(), 1)
  await a.page.click('[data-testid=channel-item]:has-text("# 일반")', { button: 'right' })
  await a.page.click('[data-testid=channel-menu] [data-testid=menu-pin]')
  await a.page.waitForSelector('[data-testid=pinned-header]', { state: 'detached' })
  // 빈 곳의 메뉴
  await a.page.click('[data-testid=section-default]', { button: 'right' })
  await a.page.click('[data-testid=side-menu] [data-testid=side-menu-channel]')
  await a.page.waitForSelector('[data-testid=channel-name]')
  await a.page.press('[data-testid=channel-name]', 'Escape')
  await a.page.click('[data-testid=channel-item]:has-text("# 일반")')
  await b.page.click('[data-testid=channel-item]:has-text("# 일반")')

  step('그림을 붙여넣어 올리면 받는 쪽은 썸네일을 보고, 누르면 원본을 받아 크게 본다. 끌어다 놓은 파일도 올라간다')
  // 화면에서 그림을 만들어 붙여넣는다(실제 PNG여야 썸네일이 만들어진다)
  await a.page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 400
    const g = canvas.getContext('2d')!
    g.fillStyle = '#2f6fde'
    g.fillRect(0, 0, 640, 400)
    g.fillStyle = '#ffffff'
    g.font = '48px sans-serif'
    g.fillText('E2E', 260, 220)
    const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/png'))
    const dt = new DataTransfer()
    dt.items.add(new File([blob], '캡처 화면.png', { type: 'image/png' }))
    document.querySelector('[data-testid=composer]')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await a.page.waitForSelector('[data-testid=staged] .file-chip:has-text("캡처 화면.png") img')
  await a.page.click('[data-testid=composer-send]')
  await a.page.waitForSelector('[data-testid=staged]', { state: 'detached' })
  const shot = b.page.locator('[data-testid=msgs] [data-testid=file]', { hasText: '캡처 화면.png' })
  await shot.locator('[data-testid=file-open] img').waitFor()
  assert.equal(await shot.getAttribute('data-state'), 'missing', '원본은 열 때 받는다')
  const blobsOf = (i: Inst) => (existsSync(join(i.data, 'workspaces', ws, 'blobs')) ? readdirSync(join(i.data, 'workspaces', ws, 'blobs')) : [])
  assert.deepEqual(blobsOf(b), [])
  await shot.locator('[data-testid=file-open]').click()
  await b.page.waitForSelector('[data-testid=lightbox] img')
  await b.page.screenshot({ path: join(shots, 'chat-8-attach.png') })
  await b.page.click('[data-testid=lightbox-close]')
  await until('b가 받은 원본', () => blobsOf(b).length === 1 && blobsOf(b)[0] === blobsOf(a)[0])
  assert.ok(readFileSync(join(b.data, 'workspaces', ws, 'blobs', blobsOf(b)[0])).equals(readFileSync(join(a.data, 'workspaces', ws, 'blobs', blobsOf(a)[0]))))
  await until('받은 뒤의 표시', async () => (await shot.getAttribute('data-state')) === 'ready')
  // b가 글과 함께 파일을 끌어다 놓는다
  await b.page.evaluate(() => {
    const dt = new DataTransfer()
    dt.items.add(new File(['분기 계획 초안'], '회의 자료.txt', { type: 'text/plain' }))
    document.querySelector('[data-testid=composer-box]')!.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  })
  await b.page.waitForSelector('[data-testid=staged] .file-chip:has-text("회의 자료.txt")')
  await send(b.page, '자료 올립니다')
  const doc = a.page.locator('[data-testid=msgs] [data-testid=file]', { hasText: '회의 자료.txt' })
  await doc.waitFor()
  assert.equal(await doc.getAttribute('data-state'), 'missing')
  const docMsg = (await value<{ messages: { id: string; files: { name: string }[] }[] }>(a.page, 'chat.messages', { ws, channel: channelId })).messages.find((m) => m.files[0]?.name === '회의 자료.txt')!
  // 그림이 아닌 파일은 화면에 넘기지 않지만, 받아 두기는 한다
  assert.equal(await value(a.page, 'chat.fileData', { ws, message: docMsg.id, index: 0 }), null)
  await until('a가 받은 파일', () => blobsOf(a).length === 2)
  // 첨부는 파일마다 만든 키로 잠근 바이트로 보관하고 주고받는다(위에서 연 그림은 풀어서 보여 준 것이다)
  for (const i of [a, b]) for (const f of blobsOf(i)) assert.ok(!readFileSync(join(i.data, 'workspaces', ws, 'blobs', f)).includes('분기 계획 초안'), '첨부가 평문으로 보관되면 안 된다')
  await until('받은 뒤의 표시', async () => (await doc.getAttribute('data-state')) === 'ready')

  step('#으로 채널과 공유 노트를 잇고, :이름:으로 이모지를 넣는다')
  await value(a.page, 'chat.createChannel', { ws, name: '공지' })
  await a.page.waitForSelector('[data-testid=channel-item]:has-text("# 공지")')
  await a.page.click('[data-testid=composer]')
  await a.page.keyboard.type('#회')
  await a.page.waitForSelector('[data-testid=ref-menu] li.selected:has-text("#회의록")')
  await a.page.keyboard.press('Enter')
  assert.equal(await a.page.inputValue('[data-testid=composer]'), '#회의록 ')
  await a.page.keyboard.type('정리했고 #공')
  await a.page.waitForSelector('[data-testid=ref-menu] li.selected:has-text("#공지")')
  await a.page.keyboard.press('Enter')
  await a.page.keyboard.type('에도 올릴게요 :tha')
  await a.page.waitForSelector('[data-testid=emoji-menu] li.selected:has-text("🙏")')
  await a.page.keyboard.press('Enter')
  assert.equal(await a.page.inputValue('[data-testid=composer]'), '#회의록 정리했고 #공지 에도 올릴게요 🙏')
  // 시각의 :은 이모지 후보를 내지 않는다
  await a.page.keyboard.type(' 10:30')
  assert.equal(await a.page.locator('[data-testid=emoji-menu]').count(), 0)
  await a.page.keyboard.press('Enter')
  const linked = b.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '에도 올릴게요' })
  await linked.locator('[data-testid=ref-link]:has-text("#공지")').click()
  await b.page.waitForSelector('[data-testid=channel-title]:has-text("# 공지")')
  await b.page.click('[data-testid=channel-item]:has-text("# 일반")')
  await linked.locator('[data-testid=ref-link]:has-text("#회의록")').click()
  await b.page.waitForSelector('[data-testid=wsnote] .cm-content:has-text("안건 하나")')
  await b.page.click('[data-testid=channel-item]:has-text("# 일반")')
  await a.page.screenshot({ path: join(shots, 'chat-9-links.png') })

  step('채널 이름을 누르면 설정 창: 설명을 적고, 관리자만 쓰게 하면 멤버의 입력 칸이 막히고 답글은 된다')
  await a.page.click('[data-testid=channel-item]:has-text("# 공지")')
  await b.page.click('[data-testid=channel-item]:has-text("# 공지")')
  await b.page.click('[data-testid=channel-title]')
  await b.page.waitForSelector('[data-testid=channel-dialog]')
  // 관리자가 아닌 멤버는 이름과 설명을 못 바꾼다
  assert.equal(await b.page.isDisabled('[data-testid=channel-rename]'), true)
  assert.equal(await b.page.locator('[data-testid=channel-save]').count(), 0)
  await b.page.click('[data-testid=channel-dialog-close]')
  await a.page.click('[data-testid=channel-title]')
  await a.page.fill('[data-testid=channel-description]', '전체 공지를 올리는 곳')
  await a.page.click('[data-testid=channel-save]')
  await a.page.waitForSelector('[data-testid=channel-topic]:has-text("전체 공지를 올리는 곳")')
  await a.page.click('[data-testid=channel-tab-members]')
  await a.page.waitForSelector('[data-testid=channel-person]:has-text("박비") [data-testid=channel-manager-toggle]')
  await a.page.click('[data-testid=channel-tab-permissions]')
  await a.page.check('[data-testid=channel-posting-mgr]')
  await a.page.screenshot({ path: join(shots, 'chat-11-channel-settings.png') })
  // AI 탭: 모두에게 같은 팀 설정만(어느 업무로 일할지는 AI 탭에서 고른다)
  await a.page.click('[data-testid=channel-tab-ai]')
  await a.page.waitForSelector('[data-testid=ai-shared-prompts]')
  assert.equal(await a.page.locator('[data-testid=ai-link-project]').count(), 0, '채널마다 업무를 정하는 칸은 없다')
  await a.page.screenshot({ path: join(shots, 'chat-11b-channel-ai.png') })
  await a.page.click('[data-testid=channel-dialog-close]')
  // 좁은 화면(윈도우 CI)에서는 옆 칸 때문에 설명 칸이 너비 0으로 줄어 안 보일 수 있다: 글만 본다
  await b.page.waitForSelector('[data-testid=channel-topic]:has-text("전체 공지를 올리는 곳")', { timeout: 15_000, state: 'attached' })
  await until('b의 입력 칸이 막힘', () => b.page.isDisabled('[data-testid=composer]'))
  await send(a.page, '이번 주 공지입니다')
  const notice = b.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '이번 주 공지입니다' })
  await notice.waitFor({ timeout: 15_000 })
  await notice.hover()
  await notice.locator('.msg-tools button:has-text("답글")').click()
  await b.page.waitForSelector('[data-testid=thread]')
  await send(b.page, '공지 확인했습니다', 'thread-composer')
  await a.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '이번 주 공지입니다' }).locator('[data-testid=replies]:has-text("답글 1개")').waitFor({ timeout: 15_000 })
  await b.page.screenshot({ path: join(shots, 'chat-12-posting-admins.png') })
  // 다음 단계를 위해 되돌린다
  await a.page.click('[data-testid=channel-title]')
  await a.page.click('[data-testid=channel-tab-permissions]')
  await a.page.check('[data-testid=channel-posting-all]')
  await a.page.click('[data-testid=channel-dialog-close]')
  await until('b의 입력 칸이 풀림', async () => !(await b.page.isDisabled('[data-testid=composer]')))
  await b.page.click('[data-testid=thread] button:has-text("스레드 닫기")')
  await a.page.click('[data-testid=channel-item]:has-text("# 일반")')
  await b.page.click('[data-testid=channel-item]:has-text("# 일반")')

  step('채널을 섹션으로 묶는다: 오른쪽 클릭으로 새 섹션에 넣고, 끌어다 놓고, 접고, 지운다. 섹션은 이 기기에만 있다')
  await a.page.click('[data-testid=channel-item]:has-text("# 공지")', { button: 'right' })
  await a.page.click('[data-testid=channel-menu] [data-testid=menu-new-section]')
  await a.page.fill('[data-testid=section-name]', '중요한 것')
  await a.page.keyboard.press('Enter')
  const important = '[data-testid=section-header][data-section="중요한 것"]'
  await a.page.waitForSelector(important)
  await a.page.waitForSelector('[data-testid=section-default]')
  // 섹션 머리 바로 아래에 그 채널이 온다
  await until('섹션 머리 아래의 채널', () => a.page.$eval(important, (el) => el.nextElementSibling?.textContent?.includes('# 공지')))
  await a.page.dragAndDrop('[data-testid=channel-item]:has-text("# 일반")', important)
  const secs = () => value<{ name: string; channels: string[]; collapsed: boolean }[]>(a.page, 'chat.sections', { ws })
  await until('끌어다 놓은 채널', async () => (await secs())[0]?.channels.length === 2)
  await a.page.screenshot({ path: join(shots, 'chat-9b-sections.png') })
  // 접으면 보고 있는 채널만 남는다
  await a.page.click('[data-testid=channel-item]:has-text("# 일반")')
  await a.page.click(important)
  await until('섹션 접힘', async () => (await a.page.locator('[data-testid=channel-item]:has-text("# 공지")').count()) === 0)
  assert.equal(await a.page.locator('[data-testid=channel-item]:has-text("# 일반")').count(), 1)
  await a.page.click(important)
  await a.page.waitForSelector('[data-testid=channel-item]:has-text("# 공지")')
  // 다른 기기에는 섹션이 없다
  assert.equal(await b.page.locator('[data-testid=section-header]').count(), 0)
  // 오른쪽 클릭으로 섹션에서 빼고, 섹션을 지우면 채널은 기본 묶음으로 돌아간다
  await a.page.click('[data-testid=channel-item]:has-text("# 공지")', { button: 'right' })
  await a.page.click('[data-testid=channel-menu] [data-testid=menu-no-section]')
  await until('섹션에서 뺌', async () => (await secs())[0]?.channels.length === 1)
  await a.page.hover(important)
  await a.page.click(`${important} [data-testid=section-delete]`)
  await a.page.waitForSelector('[data-testid=section-header]', { state: 'detached' })
  assert.ok(a.asked.at(-1)?.includes('섹션을 지울까요'), '섹션을 지우기 전에 묻는다')
  assert.equal(await a.page.locator('[data-testid=channel-item]:has-text("# 일반")').count(), 1)

  step('글을 쓰는 중이면 상대에게 보이고, 켜져 있는 멤버가 보인다')
  // 앞 단계의 오른쪽 클릭으로 a가 다른 채널을 보고 있을 수 있다. 둘 다 같은 채널을 본다
  await a.page.click('[data-testid=channel-item]:has-text("# 일반")')
  await b.page.click('[data-testid=channel-item]:has-text("# 일반")')
  await b.page.fill('[data-testid=composer]', '쓰는 중')
  await a.page.waitForSelector('[data-testid=typing]:has-text("박비 님이 입력 중")', { timeout: 15_000 })
  await a.page.screenshot({ path: join(shots, 'chat-14-typing.png') })
  await b.page.fill('[data-testid=composer]', '')
  await a.page.waitForSelector('[data-testid=typing]:not(:has-text("입력 중"))', { timeout: 15_000 })
  const presence = await until('켜져 있는 b', async () => (await value<{ name: string; presence?: string }[]>(a.page, 'ws.members', { ws })).find((m) => m.name === '박비')?.presence)
  assert.equal(presence, 'on')

  step('메시지를 채널에 고정하면 모두에게 고정 목록이 보이고, 누르면 그 메시지로 간다')
  await send(a.page, '이번 분기 목표는 이것입니다')
  const goal = a.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '이번 분기 목표는 이것입니다' })
  await goal.hover()
  await goal.locator('[data-testid=msg-pin]').click()
  const goalB = b.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '이번 분기 목표는 이것입니다' })
  await goalB.locator('[data-testid=msg-pinned]').waitFor({ timeout: 15_000 })
  await b.page.waitForSelector('.pins-count:has-text("1")')
  await b.page.click('[data-testid=pins-open]')
  await b.page.waitForSelector('[data-testid=pins] [data-testid=pin-item]:has-text("김에이 님이 고정")')
  assert.match(await goalB.locator('[data-testid=msg-pinned]').innerText(), /김에이 님이 고정/)
  await b.page.screenshot({ path: join(shots, 'chat-15-pins.png') })
  // 고정한 글이 화면 밖으로 밀려나 있어도, 목록에서 누르면 그 글로 스크롤하고 잠깐 강조한다
  await b.page.keyboard.press('Escape')
  const generalId = (await value<{ id: string; name: string }[]>(a.page, 'chat.channels', { ws })).find((c) => c.name === '일반')!.id
  for (let i = 1; i <= 30; i++) await value(a.page, 'chat.post', { ws, channel: generalId, text: `밀어내는 글 ${i}` })
  await b.page.waitForSelector('[data-testid=msgs] [data-testid=msg]:has-text("밀어내는 글 30")')
  await b.page.evaluate(() => {
    const el = document.querySelector('[data-testid=msgs]')!
    el.scrollTop = el.scrollHeight
  })
  const seen = (l: typeof goalB) =>
    l.evaluate((el) => {
      const box = el.closest('[data-testid=msgs]')!.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      return r.top >= box.top && r.bottom <= box.bottom
    })
  assert.equal(await seen(goalB), false, '고정한 글이 화면 밖에 있어야 한다')
  if ((await b.page.locator('[data-testid=pins]').count()) === 0) await b.page.click('[data-testid=pins-open]')
  await b.page.click('[data-testid=pins] .pin-open')
  await b.page.waitForSelector('[data-testid=pins]', { state: 'detached' })
  await b.page.waitForSelector('[data-testid=msgs] [data-testid=msg].lit:has-text("이번 분기 목표는 이것입니다")')
  assert.equal(await seen(goalB), true, '고정한 글로 스크롤해야 한다')
  await b.page.screenshot({ path: join(shots, 'chat-15b-pin-jump.png') })
  // a도 맨 아래에서 올라와 그 글을 본다(아래에서 푼다)
  await goal.scrollIntoViewIfNeeded()
  // 푼다
  await goal.hover()
  await goal.locator('[data-testid=msg-pin]').click()
  await goalB.locator('[data-testid=msg-pinned]').waitFor({ state: 'detached', timeout: 15_000 })

  step('양식 메시지: 입력 칸에서 /양식(또는 양식 단추)으로 양식을 만들고, 골라 채워 보내면 양쪽에 카드로 보인다. 상대도 같은 양식을 골라 쓴다')
  // 글 처음의 / 는 할 일 메뉴: 친 글로 거르고 Enter로 한다(친 /글자는 지워진다)
  await a.page.focus('[data-testid=composer]')
  await a.page.keyboard.type('/')
  await a.page.waitForSelector('[data-testid=action-menu] [data-testid=action-form]')
  await a.page.keyboard.type('form')
  await a.page.waitForSelector('[data-testid=action-menu] [data-testid=action-emoji]', { state: 'detached' })
  await a.page.keyboard.press('Enter')
  await a.page.waitForSelector('[data-testid=form-pick] [data-testid=form-pick-empty]')
  assert.equal(await a.page.inputValue('[data-testid=composer]'), '')
  await a.page.waitForSelector('[data-testid=form-pick] [data-testid=form-pick-empty]')
  await a.page.click('[data-testid=form-new]')
  await a.page.waitForSelector('[data-testid=form-edit]')
  // 이름 없이 저장하면 무엇이 빠졌는지 알린다
  await a.page.click('[data-testid=form-save]')
  await a.page.waitForSelector('[data-testid=form-edit-bad]:has-text("양식 이름")')
  await a.page.fill('[data-testid=form-name]', '휴가 신청')
  await a.page.fill('[data-testid=form-description]', '하루 전까지 올려 주세요')
  const formRows: [label: string, type: string, required: boolean, options?: string][] = [
    ['사유', 'text', true],
    ['날짜', 'date', true],
    ['시작', 'datetime', false],
    ['종류', 'radio', false, '연차\n반차'],
    ['필요한 것', 'check', false, '노트북\n모니터\n의자'],
    ['규정을 읽었습니다', 'check', true],
  ]
  for (const [i, [label, type, required, options]] of formRows.entries()) {
    if (i > 0) await a.page.click('[data-testid=form-row-add]')
    const row = a.page.locator('[data-testid=form-row]').nth(i)
    await row.locator('[data-testid=form-row-label]').fill(label)
    await row.locator('[data-testid=form-row-type]').selectOption(type)
    if (required) await row.locator('[data-testid=form-row-required]').check()
    if (options) await row.locator('[data-testid=form-row-options]').fill(options)
  }
  await a.page.click('[data-testid=form-who-all]')
  await a.page.screenshot({ path: join(shots, 'chat-16a-form-edit.png') })
  await a.page.click('[data-testid=form-save]')
  await a.page.waitForSelector('[data-testid=form-edit]', { state: 'detached' })
  await a.page.waitForSelector('[data-testid=form-pick] [data-testid=form-pick-item]:has-text("휴가 신청")')
  assert.ok((await a.page.locator('[data-testid=form-pick-item] .event-share-title').boundingBox())!.width > 40, '목록에서 양식 이름이 보여야 한다')
  await a.page.screenshot({ path: join(shots, 'chat-16b-form-pick.png') })
  await a.page.click('[data-testid=form-pick] [data-testid=form-pick-item]')
  await a.page.waitForSelector('[data-testid=form-fill]:has-text("하루 전까지 올려 주세요")')
  // 꼭 채워야 하는 항목을 비우고 보내면 그 항목을 알린다
  await a.page.click('[data-testid=form-send]')
  await a.page.waitForSelector('[data-testid=form-field-bad]:has-text("이 항목을 채워 주세요")')
  await a.page.fill('[data-testid=form-field-0]', '가족 행사')
  await a.page.fill('[data-testid=form-field-1]', '2026-12-24')
  await a.page.check('[data-testid=form-field-3-1]')
  await a.page.check('[data-testid=form-field-4-0]')
  await a.page.check('[data-testid=form-field-4-2]')
  await a.page.check('[data-testid=form-field-5]')
  await a.page.screenshot({ path: join(shots, 'chat-16c-form-fill.png') })
  await a.page.click('[data-testid=form-send]')
  await a.page.waitForSelector('[data-testid=form-fill]', { state: 'detached' })
  assert.equal(await a.page.locator('[data-testid=form-pick]').count(), 0, '보낸 뒤에는 양식 목록도 닫힌다')
  const cardA = a.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '가족 행사' })
  await cardA.locator('[data-testid=form-card]').waitFor()
  assert.equal(await cardA.locator('[data-testid=form-card-row]').count(), 6)
  const cardB = b.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '가족 행사' }).locator('[data-testid=form-card]')
  await cardB.waitFor({ timeout: 15_000 })
  const cardText = await cardB.innerText()
  for (const word of ['휴가 신청', '사유', '2026', '반차', '노트북', '의자', '체크함']) assert.ok(cardText.includes(word), `카드에 "${word}"가 보여야 한다: ${cardText}`)
  assert.ok(!cardText.includes('모니터'), '고르지 않은 선택지는 카드에 없다')
  await cardB.scrollIntoViewIfNeeded()
  await b.page.screenshot({ path: join(shots, 'chat-16d-form-card.png') })
  // 같은 내용이 글로도 간다(검색, 알림, AI, 양식을 모르는 판은 글을 읽는다). 양식 메시지는 고치는 메뉴가 없다
  const formMsg = (await value<{ messages: { text: string; form?: { title: string } }[] }>(b.page, 'chat.messages', { ws, channel: generalId })).messages.at(-1)!
  assert.match(formMsg.text, /^📋 휴가 신청\n사유: 가족 행사\n날짜: 2026-12-24\n시작: -\n종류: 반차\n필요한 것: 노트북, 의자\n규정을 읽었습니다: ✓$/)
  assert.equal(formMsg.form?.title, '휴가 신청')
  await cardA.hover()
  await cardA.locator('[data-testid=msg-more]').click()
  await a.page.waitForSelector('[data-testid=msg-menu] [data-testid=msg-menu-delete]')
  assert.equal(await a.page.locator('[data-testid=msg-menu] [data-testid=msg-menu-edit]').count(), 0, '양식 메시지는 고치지 않는다')
  await a.page.keyboard.press('Escape')
  // b도 같은 양식을 골라 스레드의 답글로 보낸다
  await cardB.hover()
  await b.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '가족 행사' }).locator('.msg-tools button:has-text("답글")').click()
  await b.page.waitForSelector('[data-testid=thread-composer]')
  await b.page.click('[data-testid=thread-composer-form]')
  await b.page.click('[data-testid=form-pick] [data-testid=form-pick-item]:has-text("휴가 신청")')
  await b.page.fill('[data-testid=form-field-0]', '병원')
  await b.page.fill('[data-testid=form-field-1]', '2026-12-28')
  await b.page.check('[data-testid=form-field-5]')
  await b.page.click('[data-testid=form-send]')
  await b.page.waitForSelector('[data-testid=form-fill]', { state: 'detached' })
  await b.page.waitForSelector('[data-testid=thread] [data-testid=form-card]:has-text("병원")')
  await until('a가 답글 수를 봄', async () => (await value<{ messages: { replies: number; form?: unknown }[] }>(a.page, 'chat.messages', { ws, channel: generalId })).messages.at(-1)!.replies === 1)
  await b.page.screenshot({ path: join(shots, 'chat-16e-form-reply.png') })
  await b.page.locator('[data-testid=thread] .chat-head .icon-btn').last().click()
  await b.page.waitForSelector('[data-testid=thread]', { state: 'detached' })

  step('워크플로: 양식에 응답 단추를 달면 지정한 사람만 단추로 응답하고, 정해 둔 다음 일(스레드 답글)이 이어진다. 응답은 한 번뿐이다')
  await a.page.click('[data-testid=composer-form]')
  await a.page.click('[data-testid=form-new]')
  await a.page.waitForSelector('[data-testid=form-edit]')
  await a.page.fill('[data-testid=form-name]', '구매 요청')
  for (const [i, [label, type]] of [['품목', 'text'], ['승인자', 'person']].entries()) {
    if (i > 0) await a.page.click('[data-testid=form-row-add]')
    const row = a.page.locator('[data-testid=form-row]').nth(i)
    await row.locator('[data-testid=form-row-label]').fill(label)
    await row.locator('[data-testid=form-row-type]').selectOption(type)
    await row.locator('[data-testid=form-row-required]').check()
  }
  // 워크플로를 켜면 승인·반려 단추가 스레드 답글과 함께 들어와 있다. 응답할 사람은 양식의 "승인자" 칸에서 고른 사람으로
  await a.page.check('[data-testid=form-flow-on]')
  assert.equal(await a.page.locator('[data-testid=flow-btn]').count(), 2)
  assert.equal(await a.page.locator('[data-testid=flow-btn]').first().locator('[data-testid=flow-btn-label]').inputValue(), '승인')
  await a.page.check('[data-testid=form-flow-who]')
  await a.page.click('[data-testid=form-who-all]')
  await a.page.locator('[data-testid=form-flow]').scrollIntoViewIfNeeded()
  await a.page.screenshot({ path: join(shots, 'chat-16g-flow-edit.png') })
  await a.page.click('[data-testid=form-save]')
  await a.page.waitForSelector('[data-testid=form-edit]', { state: 'detached' })
  await a.page.waitForSelector('[data-testid=form-pick-item]:has-text("구매 요청") [data-testid=form-pick-flow]')
  await a.page.click('[data-testid=form-pick] [data-testid=form-pick-item]:has-text("구매 요청")')
  await a.page.waitForSelector('[data-testid=form-flow-hint]')
  await a.page.fill('[data-testid=form-field-0]', '모니터 암')
  await a.page.locator('[data-testid=form-field-1] label.check', { hasText: '박비' }).locator('[data-testid=form-field-1-person]').check()
  await a.page.click('[data-testid=form-send]')
  await a.page.waitForSelector('[data-testid=form-fill]', { state: 'detached' })
  const flowA = a.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '모니터 암' })
  const flowB = b.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '모니터 암' })
  await flowA.locator('[data-testid=flow-bar]').waitFor()
  // 보낸 사람(a)은 응답할 사람이 아니라 단추를 누르지 못하고, 누가 응답할 수 있는지 보인다
  assert.equal(await flowA.locator('[data-testid=flow-button]').count(), 2)
  assert.ok(await flowA.locator('[data-testid=flow-button]').first().isDisabled(), '지정되지 않은 사람은 누르지 못한다')
  assert.ok((await flowA.locator('[data-testid=flow-who]').innerText()).includes('박비'))
  await flowB.locator('[data-testid=flow-bar]').waitFor({ timeout: 15_000 })
  await flowB.scrollIntoViewIfNeeded()
  await b.page.screenshot({ path: join(shots, 'chat-16h-flow-buttons.png') })
  // b가 승인: 묻고 나서 응답하고, 단추 자리에 결과가 남으며, 정해 둔 답글이 b의 이름으로 스레드에 달린다
  await flowB.locator('[data-testid=flow-button]', { hasText: '승인' }).click()
  assert.ok(b.asked.at(-1)?.includes('승인'), `응답하기 전에 묻는다: ${b.asked.at(-1)}`)
  await flowB.locator('[data-testid=flow-done]:has-text("승인")').waitFor()
  assert.equal(await flowB.locator('[data-testid=flow-button]').count(), 0, '응답한 뒤에는 단추가 없다')
  await flowA.locator('[data-testid=flow-done]:has-text("승인")').waitFor({ timeout: 15_000 })
  const flowMsg = await until('a가 워크플로의 답글을 봄', async () => {
    const m = (await value<{ messages: { id: string; text: string; replies: number; flow?: { buttons: { id: string }[]; done?: { label: string; byName: string } } }[] }>(a.page, 'chat.messages', { ws, channel: generalId })).messages.find((x) => x.text.includes('모니터 암'))
    return m && m.replies === 1 && m.flow?.done ? m : undefined
  })
  assert.deepEqual([flowMsg.flow!.done!.label, flowMsg.flow!.done!.byName], ['승인', '박비'])
  // 응답은 한 번뿐이다(다시 누르면 CHAT-0043)
  const again = (await b.page.evaluate(([w, m, btn]) => window.krillspace.invoke('chat.pressButton', { ws: w, message: m, button: btn }, 'e2e'), [ws, flowMsg.id, flowMsg.flow!.buttons[0].id] as const)) as { ok: boolean; error?: { code: string } }
  assert.equal(again.error?.code, 'CHAT-0043', '이미 응답한 메시지는 다시 응답하지 못한다')
  await flowA.scrollIntoViewIfNeeded()
  await a.page.screenshot({ path: join(shots, 'chat-16i-flow-done.png') })

  step('채널 탭: 메시지 옆에 노트·링크·플러그인 탭을 더한다. 모두에게 보이는 탭은 상대에게도 보이고, 나만 보는 탭은 내 기기에만 있다')
  for (const title of ['탭 노트 하나', '탭 노트 둘']) await value(a.page, 'wsnote.create', { ws, title, content: `${title}의 내용`, channel: generalId })
  await until('b가 탭에 넣을 노트를 받음', async () => (await value<{ title: string }[]>(b.page, 'wsnote.list', { ws })).filter((n) => n.title.startsWith('탭 노트')).length === 2)
  // 링크는 브라우저로 넘긴다. 시험에서는 실제 브라우저를 띄우지 않고 넘긴 주소만 적어 둔다
  await a.page.evaluate(() => {
    const w = window as unknown as { opened: string[] }
    w.opened = []
    window.open = ((u: string) => (w.opened.push(String(u)), null)) as typeof window.open
  })
  await a.page.waitForSelector('[data-testid=chtab-messages][aria-selected=true]')
  // 1) 노트 두 개를 담은, 모두에게 보이는 탭
  await a.page.click('[data-testid=chtab-add]')
  await a.page.waitForSelector('[data-testid=chtab-dialog]')
  for (const title of ['탭 노트 하나', '탭 노트 둘']) await a.page.locator('[data-testid=chtab-notes] label', { hasText: title }).locator('input').check()
  await a.page.fill('[data-testid=chtab-name]', '자료함')
  await a.page.click('[data-testid=chtab-who-all]')
  await a.page.screenshot({ path: join(shots, 'chat-15c-tab-add.png') })
  await a.page.click('[data-testid=chtab-save]')
  await a.page.waitForSelector('[data-testid=chtab-dialog]', { state: 'detached' })
  const boxB = b.page.locator('[data-testid=chtab]', { hasText: '자료함' })
  await boxB.waitFor({ timeout: 15_000 })
  assert.equal(await boxB.getAttribute('data-shared'), '1')
  // b: 탭을 누르면 노트 목록이 뜨고, 고른 노트가 그 탭에서 열린다
  await boxB.click()
  await b.page.waitForSelector('[data-testid=chtab-list] [data-testid=chtab-item]:has-text("탭 노트 둘")')
  assert.equal(await b.page.locator('[data-testid=chtab-list] [data-testid=chtab-item]').count(), 2)
  await b.page.click('[data-testid=chtab-list] [data-testid=chtab-item]:has-text("탭 노트 둘")')
  await b.page.waitForSelector('[data-testid=chtab-body]:has-text("탭 노트 둘의 내용")', { timeout: 15_000 })
  assert.equal(await b.page.locator('[data-testid=composer]').isVisible(), false, '다른 탭을 보는 동안 대화는 가려진다')
  await b.page.screenshot({ path: join(shots, 'chat-15d-tab-note.png') })
  await b.page.click('[data-testid=chtab-messages]')
  await until('대화로 돌아옴', () => b.page.locator('[data-testid=composer]').isVisible())

  // 2) 링크 두 개를 담은, 나만 보는 탭. 브라우저로 열 수 없는 주소는 받지 않는다
  await a.page.click('[data-testid=chtab-add]')
  await a.page.click('.chtab-kind:has([data-testid=chtab-kind-link])')
  await a.page.fill('[data-testid=chtab-link-url]', 'ftp://tab.example')
  await a.page.waitForSelector('[data-testid=chtab-link-bad]')
  assert.equal(await a.page.isDisabled('[data-testid=chtab-save]'), true)
  await a.page.fill('[data-testid=chtab-link-label]', '위키')
  await a.page.fill('[data-testid=chtab-link-url]', 'https://tab.example/wiki')
  await a.page.click('[data-testid=chtab-link-add]')
  await a.page.locator('[data-testid=chtab-link-url]').nth(1).fill('https://tab.example/board')
  await a.page.fill('[data-testid=chtab-name]', '바로가기')
  await a.page.click('[data-testid=chtab-save]')
  await a.page.waitForSelector('[data-testid=chtab-dialog]', { state: 'detached' })
  const linksA = a.page.locator('[data-testid=chtab]', { hasText: '바로가기' })
  await linksA.waitFor()
  assert.equal(await linksA.getAttribute('data-shared'), '0')
  await linksA.click()
  await a.page.waitForSelector('[data-testid=chtab-list] [data-testid=chtab-item]:has-text("위키")')
  assert.equal(await a.page.locator('[data-testid=chtab-list] [data-testid=chtab-item]').count(), 2)
  await a.page.screenshot({ path: join(shots, 'chat-15e-tab-links.png') })
  await a.page.click('[data-testid=chtab-list] [data-testid=chtab-item]:has-text("위키")')
  assert.deepEqual(await a.page.evaluate(() => (window as unknown as { opened: string[] }).opened), ['https://tab.example/wiki'], '링크는 브라우저로 넘긴다')
  assert.equal(await a.page.locator('[data-testid=chtab-messages]').getAttribute('aria-selected'), 'true', '링크 탭은 앱 안에서 열리지 않는다')
  assert.equal(await b.page.locator('[data-testid=chtab]', { hasText: '바로가기' }).count(), 0, '나만 보는 탭은 상대에게 없다')
  // 링크 탭을 "앱 브라우저"로 열게 고르면: 기본 브라우저로 넘기지 않고 앱 브라우저(작은 창)에 연다
  const site = createServer((_req, res) => (res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }), res.end('<!doctype html><title>GW</title><p>그룹웨어</p>')))
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  const gw = `http://127.0.0.1:${(site.address() as { port: number }).port}/home`
  await a.page.click('[data-testid=chtab-add]')
  await a.page.click('.chtab-kind:has([data-testid=chtab-kind-link])')
  await a.page.fill('[data-testid=chtab-link-url]', gw)
  await a.page.fill('[data-testid=chtab-name]', '그룹웨어')
  assert.equal(await a.page.isChecked('[data-testid=chtab-open-browser]'), true, '처음에는 기본 브라우저')
  await a.page.check('[data-testid=chtab-open-app]')
  await a.page.screenshot({ path: join(shots, 'chat-15f-tab-app-browser.png') })
  await a.page.click('[data-testid=chtab-save]')
  await a.page.waitForSelector('[data-testid=chtab-dialog]', { state: 'detached' })
  const gwTab = a.page.locator('[data-testid=chtab][data-app="1"]', { hasText: '그룹웨어' })
  await gwTab.click()
  const appBrowserUrl = () =>
    a.app.evaluate(({ BaseWindow }) => {
      const w = BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))
      return w ? (w.contentView.children[1] as unknown as { webContents: Electron.WebContents }).webContents.getURL() : null
    })
  await until('앱 브라우저로 열림', async () => (await appBrowserUrl()) === gw)
  assert.deepEqual(await a.page.evaluate(() => (window as unknown as { opened: string[] }).opened), ['https://tab.example/wiki'], '기본 브라우저로는 넘기지 않는다')
  await a.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().find((x) => x.getTitle().includes('앱 브라우저'))?.close())
  await until('앱 브라우저 닫힘', async () => (await appBrowserUrl()) === null)
  site.close()

  // 3) 플러그인 탭: a만 예제 플러그인(설정 화면·앱 탭·채널 탭)을 설치한다. 없는 b에게는 설치하라는 안내가 보인다
  // 예제에 OAuth 연결 하나를 더해 설치한다(클라이언트 ID를 담아 배포한 플러그인: 설정 화면에 넣는 칸이 뜨지 않아야 한다)
  const helloDir = join(mkdtempSync(join(tmpdir(), 'krillspace-e2e-hello-')), 'plugin-hello')
  cpSync(join(process.cwd(), 'examples', 'plugin-hello'), helloDir, { recursive: true })
  writeFileSync(join(helloDir, 'plugin.json'), JSON.stringify({ ...(JSON.parse(readFileSync(join(helloDir, 'plugin.json'), 'utf8')) as object), oauth: { demo: { title: 'Demo', clientId: 'bundled-demo-client' } } }))
  await a.app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [d] })) as unknown as typeof dialog.showOpenDialog
  }, helloDir)
  await a.page.click('[data-testid=app-settings]')
  await a.page.click('[data-testid=settings-tab-plugins]')
  await a.page.click('[data-testid=plugin-dev]')
  await until('개발자 모드', () => a.page.isChecked('[data-testid=plugin-dev]'))
  await a.page.click('[data-testid=plugin-pick]')
  await a.page.waitForSelector('[data-testid=plugin-preview]:has-text("설정 화면 · 앱 탭 · 채널 탭")')
  await a.page.click('[data-testid=plugin-install]')
  await a.page.waitForSelector('[data-testid=plugin-item]:has-text("Hello") [data-testid=plugin-places]:has-text("채널 탭")')
  await a.page.keyboard.press('Escape')
  await a.page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  await a.page.waitForSelector('[data-testid=tab-app-hello]')
  await a.page.click('[data-testid=chtab-add]')
  await a.page.click('.chtab-kind:has([data-testid=chtab-kind-plugin])')
  await a.page.locator('[data-testid=chtab-plugins] label', { hasText: 'Hello' }).locator('input').check()
  await a.page.click('[data-testid=chtab-who-all]')
  await a.page.click('[data-testid=chtab-save]')
  await a.page.waitForSelector('[data-testid=chtab-dialog]', { state: 'detached' })
  await a.page.click('[data-testid=chtab][data-kind=plugin]')
  const tabFrame = a.page.frameLocator('[data-testid=chtab-body] [data-testid=plugin-frame]')
  await until('채널 탭의 플러그인이 채널을 안다', async () => (await tabFrame.locator('#where').textContent()) === `Channel tab · channel ${generalId.slice(0, 8)}`)
  await until('플러그인이 노트 수를 읽음', async () => /^\d+$/.test((await tabFrame.locator('#count').textContent()) ?? ''))
  assert.equal(await tabFrame.locator('#setup').isVisible(), false, '설정은 설정 화면에서만')
  await a.page.waitForSelector('[data-testid=chtab-body] [data-testid=plugin-loading]', { state: 'detached' })
  await a.page.mouse.move(600, 500)
  await a.page.screenshot({ path: join(shots, 'chat-15f-tab-plugin.png') })
  const plugB = b.page.locator('[data-testid=chtab][data-kind=plugin]')
  await plugB.waitFor({ timeout: 15_000 })
  await plugB.click()
  await b.page.waitForSelector('[data-testid=chtab-missing]:has-text("Hello")')
  await b.page.screenshot({ path: join(shots, 'chat-15g-tab-plugin-missing.png') })
  await b.page.click('[data-testid=chtab-messages]')
  // 같은 플러그인의 다른 자리: 왼쪽 줄의 앱 탭, 플러그인 탭의 설정 화면(여기서 바꾼 값을 앱 탭이 다시 읽는다)
  await goTab(a.page, 'app-hello')
  const appFrame = a.page.frameLocator('[data-testid=plugin-panel][data-place=app]:not([hidden]) [data-testid=plugin-frame]')
  await until('앱 탭', async () => (await appFrame.locator('#where').textContent()) === 'App tab')
  await a.page.waitForSelector('[data-testid=plugin-panel][data-place=app]:not([hidden]) [data-testid=plugin-loading]', { state: 'detached' })
  await a.page.screenshot({ path: join(shots, 'chat-15h-plugin-app-tab.png') })
  await goTab(a.page, 'plugins')
  const setFrame = a.page.frameLocator('[data-testid=plugin-panel][data-place=settings]:not([hidden]) [data-testid=plugin-frame]')
  await until('설정 화면', async () => (await setFrame.locator('#where').textContent()) === 'Settings page')
  await setFrame.locator('#text').fill('Hi there')
  await setFrame.locator('#save').click()
  await until('저장됨', async () => (await setFrame.locator('#status').textContent()) === 'Saved.')
  // 연결 정보: 플러그인에 담겨 왔으면 넣는 칸이 없다. 단추로 내 것을 넣으면 그것을 쓰고, 되돌리면 담긴 것으로 돌아간다
  const oauthRow = a.page.locator('[data-testid=plugin-panel][data-place=settings]:not([hidden]) [data-testid=oauth-client]')
  assert.equal(await oauthRow.getAttribute('data-source'), 'bundled')
  assert.match((await oauthRow.textContent())!, /Demo 연결 정보.*플러그인에 담긴 값을 씁니다/s)
  assert.equal(await oauthRow.locator('[data-testid=oauth-id]').count(), 0, '담겨 온 값이 있으면 넣는 칸을 보이지 않는다')
  assert.equal(await oauthRow.locator('[data-testid=oauth-reset]').count(), 0)
  await a.page.waitForSelector('[data-testid=plugin-panel][data-place=settings]:not([hidden]) [data-testid=plugin-loading]', { state: 'detached' })
  await a.page.screenshot({ path: join(shots, 'chat-15i-plugin-oauth-bundled.png') })
  await oauthRow.locator('[data-testid=oauth-edit]').click()
  assert.equal(await oauthRow.locator('[data-testid=oauth-secret]').count(), 0, '보안 비밀이 필요 없는 서비스는 ID만 받는다')
  assert.equal(await oauthRow.locator('[data-testid=oauth-save]').isDisabled(), true)
  await oauthRow.locator('[data-testid=oauth-id]').fill('my-demo-client')
  await a.page.screenshot({ path: join(shots, 'chat-15j-plugin-oauth-edit.png') })
  await oauthRow.locator('[data-testid=oauth-save]').click()
  await a.page.waitForSelector('[data-testid=plugin-panel][data-place=settings]:not([hidden]) [data-testid=oauth-client][data-source=user]')
  assert.match((await oauthRow.textContent())!, /직접 넣은 값을 씁니다/)
  assert.equal(await oauthRow.locator('[data-testid=oauth-id]').count(), 0, '넣은 값은 다시 보여 주지 않는다')
  // 바꾸면 플러그인 화면을 다시 읽는다
  await until('설정 화면을 다시 읽음', async () => (await setFrame.locator('#where').textContent()) === 'Settings page')
  assert.deepEqual((await value<{ id: string; oauth: unknown[] }[]>(a.page, 'plugin.list')).find((x) => x.id === 'hello')!.oauth, [{ name: 'demo', title: 'Demo', needsSecret: false, bundled: true, source: 'user' }])
  await oauthRow.locator('[data-testid=oauth-reset]').click()
  await a.page.waitForSelector('[data-testid=plugin-panel][data-place=settings]:not([hidden]) [data-testid=oauth-client][data-source=bundled]')
  await goTab(a.page, 'app-hello')
  await a.page.click('[data-testid=plugin-panel][data-place=app]:not([hidden]) [data-testid=plugin-reload]')
  await until('앱 탭이 바뀐 값을 읽음', async () => (await appFrame.locator('#greeting').textContent()) === 'Hi there')
  await goTab(a.page, 'chat')
  await a.page.waitForSelector('[data-testid=chtab-messages][aria-selected=true]')

  // 4) 탭을 없앤다: 모두에게 보이던 탭은 상대에게서도 사라진다
  for (const name of ['자료함', '바로가기', 'Hello']) {
    const wrap = a.page.locator('.chtab-wrap', { hasText: name })
    await wrap.hover()
    await wrap.locator('[data-testid=chtab-edit]').click()
    await a.page.click('[data-testid=chtab-remove]')
    await wrap.waitFor({ state: 'detached' })
  }
  await b.page.waitForSelector('[data-testid=chtab]', { state: 'detached', timeout: 15_000 })

  step('요청 현황판(기본 제공 플러그인): 채널 탭에서 그 채널의 요청을 상태별로 모아 보고, 누르면 그 메시지로 간다')
  // a가 요청을 하나 더 보낸다(응답할 사람은 b): 끝난 것 하나, 기다리는 것 하나
  const buyForm = (await value<{ forms: { id: string; name: string; fields: { id: string; type: string }[] }[] }>(a.page, 'chat.forms', { ws, channel: generalId })).forms.find((f) => f.name === '구매 요청')!
  const bUser = (await value<{ people: { user: string; name: string }[] }>(a.page, 'chat.channelSettings', { ws, channel: generalId })).people.find((x) => x.name === '박비')!.user
  const chair = await value<{ id: string }>(a.page, 'chat.postForm', { ws, channel: generalId, form: buyForm.id, values: { [buyForm.fields[0].id]: '회의실 의자', [buyForm.fields.find((f) => f.type === 'person')!.id]: [bUser] } })
  await b.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '회의실 의자' }).locator('[data-testid=flow-bar]').waitFor({ timeout: 15_000 })
  // b가 현황판을 켜고 이 워크스페이스를 열어 준 뒤 채널 탭으로 더한다(나만 보는 탭)
  await b.page.click('[data-testid=app-settings]')
  await b.page.click('[data-testid=settings-tab-plugins]')
  const boardItem = b.page.locator('[data-testid=plugin-builtins] [data-testid=plugin-item]', { hasText: 'Request Board' })
  await boardItem.locator('[data-testid=plugin-enable]').click()
  await until('현황판을 켬', async () => (await value<{ id: string; active: boolean }[]>(b.page, 'plugin.list')).some((x) => x.id === 'requests' && x.active))
  await boardItem.locator('[data-testid=plugin-ws]').first().click()
  await until('워크스페이스를 열어 줌', async () => (await value<{ id: string; workspaces: string[] }[]>(b.page, 'plugin.list')).some((x) => x.id === 'requests' && x.workspaces.includes(ws)))
  await b.page.keyboard.press('Escape')
  await b.page.waitForSelector('[data-testid=settings]', { state: 'detached' })
  await b.page.click('[data-testid=chtab-add]')
  await b.page.click('.chtab-kind:has([data-testid=chtab-kind-plugin])')
  await b.page.locator('[data-testid=chtab-plugins] label', { hasText: '요청 현황' }).locator('input').check()
  await b.page.click('[data-testid=chtab-save]')
  await b.page.waitForSelector('[data-testid=chtab-dialog]', { state: 'detached' })
  const boardTab = b.page.locator('[data-testid=chtab][data-kind=plugin]', { hasText: '요청 현황' })
  await boardTab.click()
  const board = b.page.frameLocator('[data-testid=chtab-body] [data-testid=plugin-frame]')
  await board.locator('[data-testid=rq-board]').waitFor()
  // 나를 기다리는 것이 있으면 그 보기로 시작한다
  await until('현황판이 수를 보임', async () => (await board.locator('#n-mine').textContent()) === '1' && (await board.locator('#n-open').textContent()) === '1' && (await board.locator('#n-done').textContent()) === '1')
  assert.equal(await board.locator('[data-testid=rq-filter-mine]').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await board.locator('[data-testid=rq-item]').allInnerTexts().then((x) => x.map((t) => [t.includes('회의실 의자'), t.includes('내 차례'), t.includes('대기')])), [[true, true, true]])
  await board.locator('[data-testid=rq-filter-all]').click()
  await until('모두 보기', async () => (await board.locator('[data-testid=rq-item]').count()) === 2)
  assert.ok((await board.locator('[data-testid=rq-item][data-state=done]').innerText()).includes('모니터 암'))
  assert.ok((await board.locator('[data-testid=rq-item][data-state=done]').innerText()).includes('승인'))
  await b.page.waitForSelector('[data-testid=chtab-body] [data-testid=plugin-loading]', { state: 'detached' })
  await b.page.mouse.move(600, 500)
  await b.page.screenshot({ path: join(shots, 'chat-15k-request-board.png') })
  // 응답하면 현황판이 스스로 다시 읽는다
  await value(b.page, 'chat.pressButton', { ws, message: chair.id, button: (await value<{ messages: { id: string; flow?: { buttons: { id: string; label: string }[] } }[] }>(b.page, 'chat.messages', { ws, channel: generalId })).messages.find((x) => x.id === chair.id)!.flow!.buttons.find((x) => x.label === '반려')!.id })
  await until('현황판이 응답을 반영', async () => (await board.locator('#n-mine').textContent()) === '0' && (await board.locator('#n-done').textContent()) === '2')
  assert.ok((await board.locator('[data-testid=rq-item]', { hasText: '회의실 의자' }).innerText()).includes('반려'))
  // 요청을 누르면 메시지 보기로 돌아가 그 메시지로 간다
  await board.locator('[data-testid=rq-item]', { hasText: '모니터 암' }).click()
  await b.page.waitForSelector('[data-testid=chtab-messages][aria-selected=true]')
  await b.page.locator('[data-testid=msgs] [data-testid=msg]', { hasText: '모니터 암' }).waitFor({ state: 'visible' })
  // AI도 같은 것을 읽는다(chat.requests)
  const reqs = await value<{ open: number; done: number; mine: number; requests: { text: string }[] }>(b.page, 'chat.requests', { ws, channel: generalId })
  assert.deepEqual([reqs.open, reqs.done, reqs.mine, reqs.requests.length], [0, 2, 0, 2])
  const boardWrap = b.page.locator('.chtab-wrap', { hasText: '요청 현황' })
  // 탭을 걷는다(옆에 띄운 노트가 탭 줄의 단추를 가리는 좁은 창이라 명령으로 지운다)
  const boardTabId = (await value<{ id: string; tabs: { id: string; name: string }[] }[]>(b.page, 'chat.channels', { ws })).find((c) => c.id === generalId)!.tabs.find((x) => x.name === '요청 현황')!.id
  await value(b.page, 'chat.deleteTab', { ws, channel: generalId, id: boardTabId })
  await boardWrap.waitFor({ state: 'detached' })

  step('메시지로 일정을 만들면 일정 탭의 추가 폼이 그 글과 링크로 채워져 열린다')
  await goal.hover()
  await goal.locator('[data-testid=msg-more]').click()
  await a.page.click('[data-testid=msg-menu] [data-testid=msg-menu-event]')
  await a.page.waitForSelector('[data-testid=cal-form]')
  assert.equal(await a.page.inputValue('[data-testid=cal-form-title]'), '이번 분기 목표는 이것입니다')
  assert.match(await a.page.inputValue('[data-testid=cal-form-memo]'), /이번 분기 목표는 이것입니다\n\nkrillspace:\/\/msg\//)
  await a.page.click('[data-testid=cal-form] button:has-text("취소")')
  await goTab(a.page, 'chat')
  // 파일 탭: 채팅에 올라온 첨부가 이 컴퓨터의 파일과 함께 보이고, 누르면 그 메시지로 간다
  // 파일 보기는 상시 탭이 아니라 ⌘/Ctrl+P(메뉴 동작)로 연다
  await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL()))!.webContents.send('menu', 'files.focus'))
  await a.page.waitForSelector('[data-testid=tab-files][aria-selected=true]')
  await a.page.fill('.file-search', '캡처')
  await a.page.waitForSelector('[data-testid=file-att]:has-text("캡처 화면.png")')
  await a.page.screenshot({ path: join(shots, 'chat-15b-file-atts.png') })
  await a.page.click('[data-testid=file-att]:has-text("캡처 화면.png")')
  await a.page.waitForSelector('[data-testid=tab-chat][aria-selected=true]')

  step('보관한 채널은 읽기만 하고 아래 묶음으로 간다. 보관을 풀면 돌아온다')
  await a.page.click('[data-testid=channel-item]:has-text("# 공지")')
  await a.page.click('[data-testid=channel-title]')
  await a.page.click('[data-testid=channel-archive]')
  await a.page.waitForSelector('[data-testid=channel-archive]:has-text("보관 해제")')
  await a.page.click('[data-testid=channel-dialog-close]')
  await a.page.waitForSelector('[data-testid=channel-archived]')
  assert.equal(await a.page.isDisabled('[data-testid=composer]'), true)
  await b.page.waitForSelector('[data-testid=shelf-header]:has-text("보관·나간 채널 (1)")', { timeout: 15_000 })
  assert.equal(await b.page.locator('[data-testid=channel-item]:has-text("# 공지")').count(), 0)
  await b.page.click('[data-testid=shelf-header]')
  await b.page.click('[data-testid=shelf-item]:has-text("# 공지")')
  await b.page.waitForSelector('[data-testid=channel-archived]')
  assert.equal(await b.page.isDisabled('[data-testid=composer]'), true)
  // 관리자가 아니면 보관을 풀 단추가 없다
  assert.equal(await b.page.locator('[data-testid=channel-unarchive]').count(), 0)
  await b.page.screenshot({ path: join(shots, 'chat-16-archived.png') })
  await a.page.click('[data-testid=channel-unarchive]')
  await b.page.waitForSelector('[data-testid=channel-item]:has-text("# 공지")', { timeout: 15_000 })
  await until('b의 입력 칸이 풀림(보관 해제)', async () => !(await b.page.isDisabled('[data-testid=composer]')))

  step('채널에서 나가면 이 기기에서만 숨고, 다시 들어올 수 있다')
  await b.page.click('[data-testid=channel-item]:has-text("# 공지")', { button: 'right' })
  await b.page.click('[data-testid=channel-menu] [data-testid=menu-leave]')
  await b.page.waitForSelector('[data-testid=channel-item]:has-text("# 공지")', { state: 'detached' })
  // 앞 단계에서 펼쳐 둔 묶음은 그대로 펼쳐져 있다
  if ((await b.page.locator('[data-testid=shelf-item]:has-text("# 공지")').count()) === 0) await b.page.click('[data-testid=shelf-header]')
  await b.page.click('[data-testid=shelf-item]:has-text("# 공지")')
  await b.page.waitForSelector('[data-testid=channel-left]')
  // 나간 채널은 열어도(목록에서든 #채널·글 링크로든 같은 화면이다) 대화와 탭이 보이지 않고, 다시 참여하라는 안내만 있다
  await b.page.waitForSelector('[data-testid=channel-gone]')
  assert.equal(await b.page.locator('[data-testid=msgs]:visible').count(), 0, '나간 채널의 대화는 보이지 않는다')
  assert.equal(await b.page.locator('[data-testid=composer]:visible, [data-testid=thread]:visible').count(), 0, '나간 채널에는 쓰는 칸도 스레드도 없다')
  await b.page.screenshot({ path: join(shots, 'chat-16e2-left-channel.png') })
  assert.equal(await a.page.locator('[data-testid=channel-item]:has-text("# 공지")').count(), 1)
  await b.page.click('[data-testid=channel-rejoin]')
  await b.page.waitForSelector('[data-testid=channel-item]:has-text("# 공지")')

  step('나간 채널은 내 목록에서 지울 수 있다. 채널은 그대로이고, 지운 채널 창에서 다시 두거나 다시 들어간다')
  // 들어와 있는 채널의 메뉴에는 지우기가 없다(먼저 나가야 한다)
  await b.page.click('[data-testid=channel-item]:has-text("# 공지")', { button: 'right' })
  assert.equal(await b.page.locator('[data-testid=channel-menu] [data-testid=menu-forget]').count(), 0)
  await b.page.click('[data-testid=channel-menu] [data-testid=menu-leave]')
  await b.page.waitForSelector('[data-testid=channel-item]:has-text("# 공지")', { state: 'detached' })
  if ((await b.page.locator('[data-testid=shelf-item]:has-text("# 공지")').count()) === 0) await b.page.click('[data-testid=shelf-header]')
  // 지우기 전에 묻고(시험은 확인 창을 받아들인다), 물음은 채널이 지워지지 않는다는 것을 밝힌다
  await b.page.click('[data-testid=shelf-item]:has-text("# 공지")', { button: 'right' })
  await b.page.click('[data-testid=channel-menu] [data-testid=menu-forget]')
  await b.page.waitForSelector('[data-testid=shelf-item]:has-text("# 공지")', { state: 'detached' })
  assert.ok(b.asked.at(-1)?.includes('채널과 메시지는 지워지지 않고'), '지우기 전에 채널은 지워지지 않는다고 알리며 묻는다')
  await b.page.waitForSelector('[data-testid=shelf-header]:has-text("보관·나간 채널 (0)")')
  // 다른 사람에게는 채널이 그대로이고 글도 쓸 수 있다
  assert.equal(await a.page.locator('[data-testid=channel-item]:has-text("# 공지")').count(), 1)
  // 지운 채널 창: 다시 두면 나간 채널로 돌아온다
  await b.page.click('[data-testid=gone-open]')
  await b.page.waitForSelector('[data-testid=gone-item]:has-text("# 공지")')
  await b.page.screenshot({ path: join(shots, 'chat-16f-gone-channels.png') })
  await b.page.click('[data-testid=gone-item]:has-text("# 공지") [data-testid=gone-restore]')
  await b.page.waitForSelector('[data-testid=gone-item]', { state: 'detached' })
  await b.page.click('[data-testid=gone-close]')
  await b.page.waitForSelector('[data-testid=shelf-item]:has-text("# 공지")')
  assert.equal(await b.page.locator('[data-testid=gone-open]').count(), 0, '지운 채널이 없으면 단추도 없다')
  // 다시 지운 뒤 창에서 바로 다시 들어간다
  await b.page.click('[data-testid=shelf-item]:has-text("# 공지")', { button: 'right' })
  await b.page.click('[data-testid=channel-menu] [data-testid=menu-forget]')
  await b.page.waitForSelector('[data-testid=shelf-item]:has-text("# 공지")', { state: 'detached' })
  await b.page.click('[data-testid=gone-open]')
  await b.page.click('[data-testid=gone-item]:has-text("# 공지") [data-testid=gone-rejoin]')
  await b.page.waitForSelector('[data-testid=gone-dialog]', { state: 'detached' })
  await b.page.waitForSelector('[data-testid=channel-item]:has-text("# 공지")')
  assert.equal(await b.page.locator('[data-testid=shelf-header]').count(), 0, '보관·나간 채널도 지운 채널도 없으면 묶음이 없다')

  step('지운 채널은 모든 기기에서 사라진다')
  await a.page.click('[data-testid=channel-add]')
  await a.page.fill('[data-testid=channel-name]', '임시')
  await a.page.click('[data-testid=channel-create]')
  await a.page.waitForSelector('[data-testid=channel-title]:has-text("# 임시")')
  await b.page.waitForSelector('[data-testid=channel-item]:has-text("# 임시")', { timeout: 15_000 })
  await a.page.click('[data-testid=channel-title]')
  await a.page.click('[data-testid=channel-delete]')
  await a.page.waitForSelector('[data-testid=channel-dialog]', { state: 'detached' })
  await a.page.waitForSelector('[data-testid=channel-item]:has-text("# 임시")', { state: 'detached' })
  await b.page.waitForSelector('[data-testid=channel-item]:has-text("# 임시")', { state: 'detached', timeout: 15_000 })
  await a.page.click('[data-testid=channel-item]:has-text("# 일반")')
  await b.page.click('[data-testid=channel-item]:has-text("# 일반")')

  step('관리자가 멤버를 읽기 전용으로 바꾸면 그 멤버는 쓸 수 없고, 되돌리면 다시 쓴다. 그룹 암호를 바꾸면 초대 코드가 바뀐다')
  await a.page.click('[data-testid=ws-settings]')
  await a.page.selectOption('[data-testid=ws-role]', 'readonly')
  await b.page.waitForSelector('[data-testid=composer][disabled]', { timeout: 15_000 })
  await b.page.waitForSelector('[data-testid=ws-status]:has-text("읽기 전용")')
  await a.page.screenshot({ path: join(shots, 'chat-7-admin.png') })
  await a.page.selectOption('[data-testid=ws-role]', 'member')
  await b.page.waitForSelector('[data-testid=composer]:not([disabled])', { timeout: 15_000 })
  await a.page.fill('[data-testid=ws-new-password]', NEW_PASSWORD)
  await a.page.click('[data-testid=ws-change-password]')
  const invite2 = await until('바뀐 초대 코드', async () => {
    const t = (await a.page.textContent('[data-testid=ws-invite-code]'))?.trim()
    return t && /^WS1-/.test(t) && t !== invite ? t : undefined
  })
  await a.page.click('.dialog button:has-text("닫기")')
  await a.page.waitForSelector('.dialog', { state: 'detached' })
  await send(b.page, '권한이 돌아왔습니다')
  await until('a가 받은 글', async () => (await texts(a.page)).some((t) => t.includes('권한이 돌아왔습니다')))
  assert.ok(channelId)

  step('한쪽이 꺼져 있던 동안의 글은 다시 켜면 받는다. 받은 글은 디스크에 남아 있다')
  await quit(b)
  await goTab(a.page, 'chat')
  await send(a.page, '꺼져 있는 동안 올린 글')
  await a.page.waitForSelector('[data-testid=ws-status]:has-text("기기 0대 연결됨")')
  b = await launch('b')
  await goTab(b.page, 'chat')
  await b.page.waitForSelector('[data-testid=channels] li:has-text("# 일반")')
  await until('다시 켠 b의 지난 글', async () => (await texts(b.page)).some((t) => t.includes('고친 글입니다')))
  await until('다시 켠 b가 받은 새 글', async () => (await texts(b.page)).some((t) => t.includes('꺼져 있는 동안 올린 글')))
  await send(b.page, '다시 왔습니다')
  await until('a가 받은 글', async () => (await texts(a.page)).some((t) => t.includes('다시 왔습니다')))
  // 다시 켠 기기는 보관해 둔 스냅샷과 그 뒤의 변경으로 노트를 만든다
  {
    const [x, y] = [await value<{ content: string }>(a.page, 'wsnote.read', { ws, note: noteId }), await value<{ content: string }>(b.page, 'wsnote.read', { ws, note: noteId })]
    assert.equal(y.content, x.content)
    assert.ok(y.content.includes('압축10') && y.content.includes('스냅샷 뒤에 비가 씀'))
  }
  // 이 기기들은 처음부터 있었으므로 미뤄 둔 지난 달이 없다
  const general = (await value<{ id: string; name: string }[]>(b.page, 'chat.channels', { ws })).find((c) => c.name === '일반')!
  assert.deepEqual(await value(b.page, 'chat.fetchOlder', { ws, channel: general.id }), { left: 0 })
  assert.equal(await b.page.locator('[data-testid=older]').count(), 0)

  step('비공개 채널은 고른 멤버에게만 보이고, 채널 관리자만 멤버를 뺀다')
  await a.page.click('[data-testid=channel-add]')
  await a.page.fill('[data-testid=channel-name]', '인사평가')
  await a.page.check('[data-testid=channel-private]')
  await a.page.waitForSelector('[data-testid=channel-members]:has-text("박비")')
  await a.page.check('[data-testid=channel-member]')
  await a.page.click('[data-testid=channel-create]')
  await a.page.waitForSelector('[data-testid=channel-title]:has-text("🔒 인사평가")')
  await send(a.page, '연봉 이야기입니다')
  await b.page.click('[data-testid=channels] li:has-text("🔒 인사평가")', { timeout: 15_000 })
  await until('b가 받은 비공개 채널의 글', async () => (await texts(b.page)).some((t) => t.includes('연봉 이야기입니다')))
  await send(b.page, '확인했습니다, 비공개로요')
  await until('a가 받은 비공개 채널의 글', async () => (await texts(a.page)).some((t) => t.includes('비공개로요')))
  // 멤버 창: 소유자가 아닌 기기에는 빼기 단추가 없다
  await b.page.click('[data-testid=channel-members-open]')
  await b.page.waitForSelector('[data-testid=channel-person]:has-text("김에이"):has-text("소유자")')
  assert.equal(await b.page.locator('[data-testid=channel-member-remove]').count(), 0)
  assert.equal(await b.page.locator('[data-testid=channel-manager-toggle]').count(), 0)
  await b.page.click('[data-testid=channel-dialog-close]')
  await a.page.click('[data-testid=channel-members-open]')
  await a.page.waitForSelector('[data-testid=channel-member-remove]')
  await a.page.screenshot({ path: join(shots, 'chat-6-private.png') })
  await a.page.click('[data-testid=channel-dialog-close]')
  const chans = await value<{ id: string; kind: string; name: string; ready?: boolean; members?: unknown[] }[]>(b.page, 'chat.channels', { ws })
  assert.deepEqual(chans.filter((c) => c.kind === 'private').map((c) => [c.name, c.ready, c.members?.length]), [['인사평가', true, 2]])

  step('비공개 채널 아래의 노트는 그 채널에 든 사람만 보고 함께 고친다')
  await a.page.click('[data-testid=channels] li:has-text("🔒 인사평가")')
  await a.page.click('[data-testid=wsnote-add]')
  await a.page.fill('[data-testid=wsnote-name]', '평가 메모')
  await a.page.press('[data-testid=wsnote-name]', 'Enter')
  await a.page.waitForSelector('[data-testid=wsnote-channel-private]')
  await a.page.click('[data-testid=wsnote] .cm-content')
  await a.page.keyboard.type('비밀 메모')
  await b.page.click('[data-testid=channels] li:has-text("🔒 인사평가") [data-testid=channel-notes]', { timeout: 15_000 })
  await b.page.click(`[data-testid=channel-notes-open][data-channel="${chans.find((c) => c.kind === 'private')!.id}"]`)
  await b.page.click('[data-testid=wsnote-tree-item]:has-text("평가 메모")')
  await b.page.waitForSelector('[data-testid=wsnote] .cm-content:has-text("비밀 메모")', { timeout: 15_000 })
  const privNote = (await value<{ title: string; private?: boolean }[]>(b.page, 'wsnote.list', { ws })).find((n) => n.title === '평가 메모')
  assert.equal(privNote?.private, true)
  await b.page.screenshot({ path: join(shots, 'chat-6b-private-note.png') })

  step('DM은 상대의 이름으로 보이고, 둘만 읽는다')
  await b.page.click('[data-testid=dm-add]')
  // +를 누르면 대화 상자가 뜨고 찾는 칸에 초점이 간다. 이름으로 찾아 Enter로 고르고, 빈 칸에서 Enter를 한 번 더 누르면 대화가 열린다
  await b.page.waitForSelector('[data-testid=dm-dialog]')
  assert.ok(await b.page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'dm-members-search'))
  await b.page.keyboard.type('김에')
  await b.page.keyboard.press('Enter')
  assert.ok(await b.page.isChecked('[data-testid=dm-member]'))
  await b.page.keyboard.press('Enter')
  await b.page.waitForSelector('[data-testid=dm-dialog]', { state: 'detached' })
  await b.page.waitForSelector('[data-testid=channel-title]:has-text("김에이")')
  await send(b.page, '둘만의 이야기입니다')
  await a.page.click('[data-testid=dm-item]:has-text("박비")', { timeout: 15_000 })
  await until('a가 받은 DM', async () => (await texts(a.page)).some((t) => t.includes('둘만의 이야기입니다')))
  await send(a.page, '네, 여기서 이야기해요')
  await until('b가 받은 DM', async () => (await texts(b.page)).some((t) => t.includes('여기서 이야기해요')))
  // 상대가 켜져 있으면 이름 앞에 초록 점
  await a.page.waitForSelector('[data-testid=dm-item]:has-text("박비") [data-presence=on]', { timeout: 15_000 })
  await a.page.screenshot({ path: join(shots, 'chat-7-dm.png') })

  step('튜토리얼: 채팅의 💡로 열고, 단추를 하나씩 밝히며 넘긴다')
  const chatSeen = await walkTour(a.page, 'chat-tour', 'tour-chat', join(shots, 'chat-7t-tour.png'))
  assert.ok(chatSeen >= 10, `채팅 튜토리얼이 ${chatSeen}단계만 보였다`)
  assert.equal(await a.page.evaluate(() => localStorage.getItem('krillspace.tour.chat')), 'done')

  step('비공개 채널의 소유자를 넘기면 받은 사람의 기기가 멤버를 고친다')
  await a.page.click('[data-testid=channel-add]')
  await a.page.fill('[data-testid=channel-name]', '인수인계')
  await a.page.check('[data-testid=channel-private]')
  await a.page.check('[data-testid=channel-member]')
  await a.page.click('[data-testid=channel-create]')
  await a.page.waitForSelector('[data-testid=channel-title]:has-text("🔒 인수인계")')
  await b.page.click('[data-testid=channels] li:has-text("🔒 인수인계")', { timeout: 15_000 })
  await a.page.click('[data-testid=channel-members-open]')
  await a.page.click('[data-testid=channel-person]:has-text("박비") [data-testid=channel-transfer]')
  await a.page.waitForSelector('[data-testid=channel-member-remove]', { state: 'detached', timeout: 15_000 })
  await a.page.click('[data-testid=channel-dialog-close]')
  await b.page.click('[data-testid=channel-members-open]')
  await b.page.waitForSelector('[data-testid=channel-person]:has-text("박비"):has-text("소유자")', { timeout: 15_000 })
  await b.page.waitForSelector('[data-testid=channel-member-remove]')
  await b.page.screenshot({ path: join(shots, 'chat-17-transfer.png') })
  await b.page.click('[data-testid=channel-dialog-close]')
  await b.page.click('[data-testid=dm-item]:has-text("김에이")')

  step('채널에서 뺀 멤버에게는 채널이 보이지 않는다')
  await a.page.click('[data-testid=channels] li:has-text("🔒 인사평가")')
  await a.page.click('[data-testid=channel-members-open]')
  await a.page.click('[data-testid=channel-member-remove]')
  assert.ok(a.asked.at(-1)?.includes('이 채널에서 뺄까요'), '채널에서 빼기 전에 묻는다')
  await b.page.waitForSelector('[data-testid=channels] li:has-text("🔒 인사평가")', { state: 'detached', timeout: 15_000 })
  await a.page.click('[data-testid=channel-dialog-close]')
  await send(a.page, '뺀 뒤에 올린 글')
  await until('a의 새 글', async () => (await texts(a.page)).some((t) => t.includes('뺀 뒤에 올린 글')))
  await a.page.click('[data-testid=channels] li:has-text("# 일반")')
  await b.page.click('[data-testid=channels] li:has-text("# 일반")')

  step('메시지 링크로 그 메시지가 있는 채널을 찾고, 진단 요약에 동기화 상태가 실린다')
  const page1 = await value<{ messages: { link: string; text: string }[] }>(a.page, 'chat.messages', { ws, channel: (await value<{ id: string }[]>(a.page, 'chat.channels', { ws }))[0].id })
  const target = await value<{ exists: boolean; title: string }>(a.page, 'link.resolve', { link: page1.messages[0].link })
  assert.deepEqual([target.exists, target.title], [true, '#일반의 메시지'])
  const summary = await value<{ sync: { listening: number; lan: boolean; workspaces: { phase: string; connected: number; changes: number; rejected: number }[] } }>(a.page, 'diag.summary')
  assert.equal(summary.sync.lan, false)
  assert.equal(summary.sync.listening, port)
  assert.equal(summary.sync.workspaces[0].phase, 'active')
  assert.equal(summary.sync.workspaces[0].connected, 1)
  assert.equal(summary.sync.workspaces[0].rejected, 0)
  const commands = await value<{ id: string; uiOnly: boolean }[]>(a.page, 'core.commands')
  for (const id of ['ws.create', 'ws.join', 'ws.setAi', 'sync.addPeer']) assert.equal(commands.find((c) => c.id === id)?.uiOnly, true, `화면 전용이어야 함: ${id}`)
  for (const id of ['chat.post', 'chat.messages', 'chat.thread']) assert.equal(commands.find((c) => c.id === id)?.uiOnly, false, `AI의 도구여야 함: ${id}`)

  step('공유 폴더를 정하면, 연결되지 않은 기기가 그 폴더만으로 참여하고 글을 주고받는다')
  const sharedDir = join(root, 'shared')
  mkdirSync(sharedDir)
  // 폴더는 OS의 창에서 고른다. 여기서는 그 창이 이 폴더를 돌려주게 해 둔다
  const answerDialog = (i: Inst) =>
    i.app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as unknown as typeof dialog.showOpenDialog
    }, sharedDir)
  type Folder = { path: string; state: string; devices: number } | null
  await answerDialog(a)
  await a.page.click('[data-testid=ws-settings]')
  await a.page.waitForSelector('[data-testid=ws-folder]:has-text("지정한 폴더가 없습니다")')
  await a.page.click('[data-testid=ws-folder-pick]')
  await a.page.waitForSelector('[data-testid=ws-folder-path]:has-text("shared")')
  await a.page.click('.dialog button:has-text("닫기")')
  await a.page.waitForSelector('.dialog', { state: 'detached' })
  await until('a가 폴더에 쓴 것', async () => (await value<Folder>(a.page, 'sync.folder', { ws }))?.state === 'ok')
  await a.page.click('[data-testid=ws-settings]')
  await a.page.waitForSelector('[data-testid=ws-folder-state]:has-text("동기화됨 · 기기 1대")')
  await a.page.locator('[data-testid=ws-folder-clear]').scrollIntoViewIfNeeded()
  await a.page.screenshot({ path: join(shots, 'chat-12-folder.png') })
  await a.page.click('.dialog button:has-text("닫기")')
  await a.page.waitForSelector('.dialog', { state: 'detached' })

  // c는 주소를 넣지 않는다: 어느 기기와도 직접 연결되지 않는다
  const c = await launch('c')
  await makeRecoveryKey(c.page)
  await answerDialog(c)
  await goTab(c.page, 'chat')
  await c.page.click('[data-testid=ws-join]')
  await c.page.fill('[data-testid=ws-invite]', invite2)
  await c.page.fill('[data-testid=ws-password]', NEW_PASSWORD)
  await c.page.fill('[data-testid=ws-user]', '최씨')
  await c.page.click('[data-testid=ws-submit]')
  await c.page.waitForSelector('[data-testid=ws-banner]:has-text("연결")', { timeout: 15_000 })
  await c.page.click('[data-testid=ws-banner] button')
  await c.page.click('[data-testid=ws-folder-pick]')
  await c.page.waitForSelector('[data-testid=ws-folder-path]:has-text("shared")')
  await c.page.click('.dialog button:has-text("닫기")')
  await c.page.waitForSelector('[data-testid=channels] li:has-text("# 일반")', { timeout: 30_000 })
  await c.page.click('[data-testid=channels] li:has-text("# 일반")')
  await until('c가 폴더에서 받은 지난 글', async () => (await texts(c.page)).some((t) => t.includes('권한이 돌아왔습니다')), 30_000)
  await a.page.waitForSelector('[data-testid=ws-status]:has-text("멤버 3명")', { timeout: 30_000 })
  await send(c.page, '폴더로 온 글입니다')
  await until('a가 폴더에서 받은 글', async () => (await texts(a.page)).some((t) => t.includes('최씨') && t.includes('폴더로 온 글입니다')), 30_000)
  // a가 받은 것은 연결된 b에게도 간다
  await until('b가 a를 거쳐 받은 글', async () => (await texts(b.page)).some((t) => t.includes('폴더로 온 글입니다')), 30_000)
  await send(b.page, '폴더로 간 답입니다')
  await until('c가 폴더에서 받은 답', async () => (await texts(c.page)).some((t) => t.includes('박비') && t.includes('폴더로 간 답입니다')), 30_000)
  const summaryC = await value<{ sync: { workspaces: { phase: string; connected: number; rejected: number; folder?: { state: string; devices: number } }[] } }>(c.page, 'diag.summary')
  assert.deepEqual([summaryC.sync.workspaces[0].phase, summaryC.sync.workspaces[0].connected, summaryC.sync.workspaces[0].rejected], ['active', 0, 0])
  assert.deepEqual(summaryC.sync.workspaces[0].folder, { ...summaryC.sync.workspaces[0].folder, state: 'ok', devices: 2 })
  await c.page.screenshot({ path: join(shots, 'chat-13-folder-only.png') })

  step('워크스페이스 나가기: 멤버가 나가면 관리자 기기가 빼고, 나간 기기에서 그 워크스페이스가 지워진다')
  // 관리자 기기에서는 다른 멤버가 있는 동안 나가기 단추가 잠겨 있다
  await a.page.click('[data-testid=ws-settings]')
  await a.page.locator('[data-testid=ws-leave]').scrollIntoViewIfNeeded()
  assert.ok(await a.page.locator('[data-testid=ws-leave]').isDisabled(), '관리자는 넘기기 전에 나갈 수 없다')
  await a.page.click('.dialog button:has-text("닫기")')
  await a.page.waitForSelector('.dialog', { state: 'detached' })
  await c.page.click('[data-testid=ws-settings]')
  await c.page.locator('[data-testid=ws-leave]').scrollIntoViewIfNeeded()
  await c.page.screenshot({ path: join(shots, 'chat-14-leave.png') })
  await c.page.click('[data-testid=ws-leave]')
  await c.page.waitForSelector('.dialog', { state: 'detached' })
  await c.page.waitForSelector('[data-testid=chat-empty]')
  await until('a에서 최씨가 빠짐', async () => !(await value<{ name: string }[]>(a.page, 'ws.members', { ws })).some((m) => m.name === '최씨'), 60_000)
  await until('c에서 워크스페이스 폴더가 지워짐', () => !existsSync(join(c.data, 'workspaces', ws)), 60_000)

  await quit(a)
  await quit(b)
  await quit(c)

  step('공유 폴더의 파일은 잠겨 있고, 이름에서 워크스페이스나 기기를 알 수 없다')
  const folderFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? folderFiles(join(dir, e.name)) : [join(dir, e.name)]))
  const inFolder = folderFiles(sharedDir)
  assert.ok(inFolder.some((f) => f.endsWith('.seg')) && inFolder.some((f) => basename(f) === 'id'), '폴더에 기록 파일과 표식이 있어야 한다')
  assert.equal(readdirSync(sharedDir).length, 1)
  assert.ok(!inFolder.some((f) => f.includes(ws) || f.includes(ws.slice(0, 16))), '파일 이름에 워크스페이스 ID가 없어야 한다')
  for (const f of inFolder) {
    const bytes = readFileSync(f)
    for (const secret of [PASSWORD, NEW_PASSWORD, '개발팀', '김에이', '박비', '최씨', '일반', '첫 글', '폴더로 온 글', '폴더로 간 답', '인사평가', '회의록'])
      assert.ok(!bytes.includes(secret), `공유 폴더의 파일에 평문이 없어야 한다: ${secret.slice(0, 4)}`)
  }

  step('로그에 암호, 초대 코드, 메시지의 글, 이름, 주소가 없다')
  const la = logsOf(a)
  const lb = logsOf(b)
  const lc = logsOf(c)
  const raw = JSON.stringify([...la, ...lb, ...lc])
  const secrets = [PASSWORD, NEW_PASSWORD, '틀린-암호', invite, invite.replace(/-/g, ''), invite2, '첫 글', '고친 글', '반갑습니다', '답글', '개발팀', '김에이', '박비', '일반', `127.0.0.1:${port}`, root]
  secrets.push('확인 부탁', '기획조', '회의 시작', '회의록', '안건 하나', '덧붙임', '권한이 돌아')
  secrets.push('캡처 화면', '회의 자료', '분기 계획', '공지', '올릴게요')
  secrets.push('인사평가', '연봉', '비공개로요', '둘만의', '여기서 이야기', '뺀 뒤에', '평가 메모', '비밀 메모')
  secrets.push('압축1', '스냅샷 뒤에', '중요한 것')
  secrets.push('최씨', '폴더로 온', '폴더로 간', sharedDir)
  secrets.push('탭 노트', '자료함', '바로가기', 'tab.example', '위키', 'bundled-demo-client', 'my-demo-client')
  for (const secret of secrets)
    assert.ok(!raw.includes(secret), `로그에 남으면 안 되는 내용: ${secret.slice(0, 6)}`)
  const has = (lines: Record<string, unknown>[], event: string, code?: string) => lines.some((l) => l['event'] === event && (!code || l['code'] === code))
  for (const e of ['ws.created', 'sync.started', 'peer.connected', 'chat.channel.created', 'chat.posted', 'sync.stopped', 'chat.group.saved', 'chat.alerted', 'wsnote.created', 'member.record.added', 'chat.file.staged', 'blob.fetched'])
    assert.ok(has(la, e), `a의 로그에 있어야 할 사건: ${e}`)
  for (const e of ['ws.joined', 'ws.admitted', 'ws.opened', 'peer.connected', 'chat.posted', 'chat.file.staged', 'blob.fetched']) assert.ok(has(lb, e), `b의 로그에 있어야 할 사건: ${e}`)
  assert.ok(has(la, 'peer.refused', 'NET-0007'), '틀린 암호의 연결을 거절한 기록')
  assert.ok(has(lb, 'ws.refused', 'SYNC-0405'), '거절당한 쪽의 기록')
  assert.ok(!has(la, 'sync.change.rejected') && !has(lb, 'sync.change.rejected'), '거부된 변경이 없어야 한다')
  for (const e of ['ws.key.rotated', 'chat.channel.member']) assert.ok(has(la, e), `a의 로그에 있어야 할 사건: ${e}`)
  assert.ok(has(lb, 'ws.key.received'), 'b가 키를 받은 기록')
  assert.ok(!has(la, 'sync.store.locked') && !has(lb, 'sync.store.locked'), '풀리지 않는 보관 파일이 없어야 한다')
  assert.ok(has(la, 'sync.snap.made') && has(la, 'sync.snap.applied'), 'a가 스냅샷을 만든 기록')
  assert.ok(has(lb, 'sync.snap.applied') && !has(lb, 'sync.snap.made'), 'b는 스냅샷을 받기만 한다')
  for (const l of [la, lb]) assert.ok(!has(l, 'sync.snap.rejected') && !has(l, 'sync.snap.dropped') && !has(l, 'sync.snap.skipped'), '받지 않거나 버린 스냅샷이 없어야 한다')
  assert.ok(lb.some((l) => l['event'] === 'ws.opened' && Number(l['snaps']) >= 1), '다시 켠 b가 보관해 둔 스냅샷을 읽은 기록')
  for (const e of ['folder.set', 'folder.synced']) assert.ok(has(la, e) && has(lc, e), `a와 c의 로그에 있어야 할 사건: ${e}`)
  for (const e of ['ws.joined', 'folder.gate.opened', 'ws.admitted', 'chat.posted']) assert.ok(has(lc, e), `c의 로그에 있어야 할 사건: ${e}`)
  assert.ok(lc.some((l) => l['event'] === 'ws.key.received' && l['via'] === 'folder'), 'c가 폴더에서 키를 받은 기록')
  assert.ok(!has(lc, 'peer.connected'), 'c는 어느 기기와도 연결되지 않았다')
  for (const l of [la, lc]) for (const e of ['folder.failed', 'folder.file.bad', 'folder.frame.rejected', 'folder.reset']) assert.ok(!has(l, e), `폴더에서 생긴 문제가 없어야 한다: ${e}`)
  assert.ok(!has(lc, 'sync.change.rejected') && !has(lc, 'sync.store.locked'))

  step('워크스페이스 폴더의 파일은 잠겨 있다: 암호, 이름, 글이 평문으로 없다')
  const filesUnder = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]))
  for (const i of [a, b]) {
    const dir = join(i.data, 'workspaces', ws)
    for (const f of ['admin.log', 'meta.json', 'keys.json', 'chan', 'docs']) assert.ok(existsSync(join(dir, f)), `${i.name}: ${f}이 있어야 한다`)
    const files = filesUnder(dir)
    assert.ok(files.length > 5)
    for (const f of files) {
      const bytes = readFileSync(f)
      for (const secret of [PASSWORD, NEW_PASSWORD, '개발팀', '김에이', '박비', '일반', '첫 글', '고친 글', '인사평가', '연봉 이야기', '둘만의 이야기', '회의록', '기획조'])
        assert.ok(!bytes.includes(secret), `${i.name}의 보관 파일에 평문이 없어야 한다: ${secret.slice(0, 4)}`)
    }
  }
  // 뺀 뒤의 글은 빠진 기기에 가지 않았다: b가 가진 그 채널의 문서가 a의 것보다 짧다. DM의 문서는 양쪽이 같다
  const scopedDocs = (i: Inst) => {
    const dir = join(i.data, 'workspaces', ws, 'docs')
    return new Map(readdirSync(dir).filter((f) => /^[0-9a-f]{32}\.[0-9a-f]{32}\.log$/.test(f)).map((f) => [f, statSync(join(dir, f)).size] as const))
  }
  const [da, db] = [scopedDocs(a), scopedDocs(b)]
  assert.ok(da.size >= 3 && db.size === da.size, '비공개 채널과 DM의 문서가 양쪽에 있어야 한다')
  const shorter = [...da].filter(([f, n]) => (db.get(f) ?? 0) < n)
  assert.equal(shorter.length, 1, '뺀 뒤의 글은 빠진 기기에 가지 않아야 한다')
  assert.equal([...da].filter(([f, n]) => db.get(f) === n).length, da.size - 1)

  console.log(`\n모두 통과. 화면 캡처: ${shots}`)
}

const watchdog = setTimeout(async () => {
  console.error('\n실패: 전체 시간 초과(420초)')
  // 멈춘 순간의 화면을 남긴다
  for (const [i, app] of running.entries()) await app.windows()[0]?.screenshot({ path: join(shots, `chat-fail-${i}.png`), timeout: 3000 }).catch(() => undefined)
  for (const app of running) app.process().kill()
  process.exit(1)
}, Number(process.env.E2E_LIMIT_MS ?? 420_000))

main().then(
  () => clearTimeout(watchdog),
  async (e) => {
    console.error('\n실패:', e)
    // 실패한 순간의 화면을 남긴다
    for (const [i, app] of running.entries()) {
      try {
        await app.windows()[0]?.screenshot({ path: join(shots, `chat-fail-${i}.png`) })
      } catch {
        // 창이 이미 닫혔다
      }
    }
    // 띄운 앱을 남기지 않는다
    for (const app of running) {
      try {
        app.process().kill()
      } catch {
        // 이미 닫은 앱
      }
    }
    process.exit(1)
  },
)
