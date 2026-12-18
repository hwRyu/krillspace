// 빌드한 앱 세 개를 띄워 관리자 넘겨주기와 관리자 복구를 확인한다. 각자 임시 앱 데이터 폴더와 노트 폴더를 쓴다.
// 연결은 이 컴퓨터 안(127.0.0.1)에서만 하고, LAN 탐색은 끈다(실제 네트워크에 아무것도 보내지 않는다).
//   npm run e2e:admin
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'

/** 시험 터미널의 셸. 시험이 sh 문법으로 치므로 윈도우에서는 Git for Windows의 bash(Actions 윈도우 기기에 깔려 있음) */
const E2E_SHELL = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/sh'

const root = mkdtempSync(join(tmpdir(), 'krillspace-e2e-admin-'))
const shots = join(process.cwd(), 'e2e-out')
mkdirSync(shots, { recursive: true })

const PASSWORD = '사내암호-e2e'
const step = (s: string) => console.log('·', s)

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
  app: ElectronApplication
  page: Page
}
const running: ElectronApplication[] = []

async function launch(name: string): Promise<Inst> {
  const data = join(root, name, 'data')
  const vault = join(root, name, 'vault')
  mkdirSync(vault, { recursive: true })
  const env = {
    ...process.env,
    KRILLSPACE_DATA_DIR: data,
    KRILLSPACE_VAULT: vault,
    KRILLSPACE_FILE_ROOTS: vault,
    KRILLSPACE_SHELL: E2E_SHELL,
    KRILLSPACE_SYNC_HOST: '127.0.0.1',
    KRILLSPACE_SYNC_PORT: '0',
    KRILLSPACE_SYNC_LAN: '0',
    // 폰 연결은 Tailscale 대신 이 컴퓨터 안에서만 듣는다
    KRILLSPACE_MOBILE_HOST: '127.0.0.1',
    KRILLSPACE_NOTIFY: '0',
    // 화면 글의 처음 언어. 이 시험은 한국어 화면의 글로 단추를 찾는다(영어 화면은 e2e.ts의 언어 단계가 따로 봄)
    KRILLSPACE_LANG: 'ko',
    // 처음 여는 탭의 튜토리얼은 튜토리얼 단계에서만 띄운다
    KRILLSPACE_TOUR: '0',
    // 시험 중에는 전역 단축키를 잡지 않는다(실제로 쓰는 앱과 부딪치지 않게)
    KRILLSPACE_QUICK_KEY: 'off',
  } as Record<string, string>
  delete env['ELECTRON_RENDERER_URL']
  const app = await electron.launch({ args: ['.'], env })
  running.push(app)
  const page = await app.firstWindow()
  page.on('pageerror', (e) => console.error(`화면 오류(${name}):`, e.message))
  // 넘겨주기·복구 요청·승인의 확인 창은 받아들인다
  page.on('dialog', (d) => void d.accept())
  await page.waitForSelector('.sidebar')
  // 첫 화면은 작업 탭이다. 시험들은 노트에서 시작한다
  await page.click('[data-testid=tab-notes]')
  return { name, data, app, page }
}

async function quit(i: Inst) {
  const proc = i.app.process()
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => proc.once('exit', (code, signal) => resolve({ code, signal })))
  await i.app.close()
  running.splice(running.indexOf(i.app), 1)
  assert.deepEqual(await exited, { code: 0, signal: null }, `앱이 정상으로 끝나야 한다: ${i.name}`)
}

type Result<T> = { ok: true; value: T } | { ok: false; error: { code: string } }
const invoke = async <T,>(page: Page, command: string, args: unknown = {}) =>
  (await page.evaluate(([c, a]) => window.krillspace.invoke(c as string, a, 'e2e'), [command, args] as const)) as Result<T>
const value = async <T,>(page: Page, command: string, args: unknown = {}): Promise<T> => {
  const r = await invoke<T>(page, command, args)
  assert.ok(r.ok, `${command} 실패: ${r.ok ? '' : r.error.code}`)
  return r.value
}
const codeOf = async (page: Page, command: string, args: unknown = {}) => {
  const r = await invoke(page, command, args)
  return r.ok ? undefined : r.error.code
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

interface WsInfo {
  id: string
  phase: string
  role?: string
  members: number
  peers: number
  adminDevice?: string
  recoverRequests: number
}
interface Recovery {
  users: string[]
  usable: number
  me: boolean
  mine?: { approvals: number; stale: boolean }
  requests: { name: string; approvals: number; approved: boolean }[]
}
const logsOf = (i: Inst) =>
  readdirSync(join(i.data, 'logs'))
    .flatMap((f) => readFileSync(join(i.data, 'logs', f), 'utf8').trim().split('\n'))
    .map((l) => JSON.parse(l) as Record<string, unknown>)

const closeDialog = async (page: Page) => {
  await page.click('.dialog button:has-text("닫기")')
  await page.waitForSelector('.dialog', { state: 'detached' })
}
const openSettings = async (page: Page) => {
  await page.click('[data-testid=ws-settings]')
  await page.waitForSelector('[data-testid=ws-members]')
}
const member = (page: Page, name: string) => page.locator('[data-testid=ws-member]', { hasText: name })

async function main() {
  let a = await launch('a')
  let b = await launch('b')
  const c = await launch('c')
  for (const i of [a, b, c]) {
    await makeRecoveryKey(i.page)
    await i.page.click('[data-testid=tab-chat]')
  }

  step('세 기기가 한 워크스페이스에 참여하고 서로 연결한다')
  const ws = (await value<WsInfo>(a.page, 'ws.create', { name: '운영팀', userName: '김에이', password: PASSWORD })).id
  const info = async (i: Inst) => (await value<WsInfo[]>(i.page, 'ws.list')).find((w) => w.id === ws)!
  const recovery = (i: Inst) => value<Recovery>(i.page, 'ws.recovery', { ws })
  const portOf = (i: Inst) => until(`${i.name}의 받는 포트`, async () => (await value<{ port: number | null }>(i.page, 'ws.invite', { ws })).port)
  const { invite } = await value<{ invite: string }>(a.page, 'ws.invite', { ws })
  const portA = await portOf(a)
  await value(b.page, 'ws.join', { invite, password: PASSWORD, userName: '박비', peer: `127.0.0.1:${portA}` })
  await value(c.page, 'ws.join', { invite, password: PASSWORD, userName: '최씨', peer: `127.0.0.1:${portA}` })
  await until('모두 참여', async () => (await Promise.all([a, b, c].map(info))).every((w) => w.phase === 'active' && w.members === 3))
  // 관리자 기기가 꺼져도 남은 기기끼리 닿도록 b의 주소를 넣어 둔다. a는 다시 켰을 때 b에게 건다
  const portB = await portOf(b)
  await value(c.page, 'sync.addPeer', { ws, addr: `127.0.0.1:${portB}` })
  await value(a.page, 'sync.addPeer', { ws, addr: `127.0.0.1:${portB}` })
  await until('b와 c가 서로 연결', async () => (await info(c)).peers >= 2 && (await info(b)).peers >= 2)
  assert.equal((await info(a)).adminDevice, 'admin')

  step('폰(b의 앱에 이은 웹 앱)의 채팅 탭: 채널을 열어 글을 올리면 a에게 가고, a의 글은 폰에 바로 뜬다')
  const general = await value<{ id: string }>(a.page, 'chat.createChannel', { ws, name: '일반' })
  await until('b가 채널을 받음', async () => (await value<{ id: string; ready?: boolean }[]>(b.page, 'chat.channels', { ws })).some((x) => x.id === general.id && x.ready !== false))
  const pairUrl = (await value<{ pairing?: { url: string } }>(b.page, 'mobile.pair')).pairing!.url
  const phoneBase = pairUrl.split('/#')[0]
  await b.app.evaluate(({ BrowserWindow }, url) => {
    const w = new BrowserWindow({ width: 390, height: 780, webPreferences: { partition: 'e2e-admin-phone' } })
    void w.loadURL(url)
  }, pairUrl)
  const phone = await until('폰 창', () => b.app.windows().find((w) => w.url().startsWith(phoneBase)))
  await phone.waitForSelector('[data-testid=m-tab-chat]')
  await phone.click('[data-testid=m-tab-chat]')
  await phone.click('[data-testid=m-channels] li button >> nth=0')
  await phone.waitForSelector('[data-testid=m-messages]')
  await phone.fill('.m-tab:not([hidden]) .m-input textarea', 'e2e-phone-chat 폰에서 올림')
  await phone.click('.m-tab:not([hidden]) .m-send')
  await phone.waitForSelector('[data-testid=m-message]:has-text("e2e-phone-chat")')
  await until('a가 폰의 글을 받음', async () => (await value<{ text: string }[]>(a.page, 'chat.search', { query: 'e2e-phone-chat', ws })).length > 0)
  await value(a.page, 'chat.post', { ws, channel: general.id, text: 'e2e-pc-reply PC에서 답함' })
  await phone.waitForSelector('[data-testid=m-message]:has-text("e2e-pc-reply")')
  // 보고 있는 채널의 글은 읽은 것으로 쳐서 아래 탭에 배지가 남지 않는다
  await phone.waitForSelector('[data-testid=m-tab-chat] .m-badge', { state: 'detached' })
  await phone.screenshot({ path: join(shots, 'admin-phone-chat.png') })
  await phone.close()
  await value(b.page, 'mobile.removeDevice', { id: (await value<{ devices: { id: string }[] }>(b.page, 'mobile.status')).devices[0].id })

  step('설정 창의 설명은 물음표 배지에 마우스를 올리면 뜬다')
  await openSettings(a.page)
  assert.equal(await a.page.locator('.dialog p:has-text("초대 코드와 그룹 암호를 보내세요")').count(), 0, '설명이 화면에 늘어서 있지 않다')
  await a.page.hover('[data-testid=ws-invite-help]')
  await a.page.waitForSelector('[data-testid=tooltip].wide:has-text("그룹 암호")')
  await a.page.screenshot({ path: join(shots, 'admin-0-help.png') })
  await a.page.mouse.move(0, 0)

  step('관리자 역할을 준 멤버의 기기로 관리자를 넘기고, 그 기기에서 되돌려 넘긴다')
  assert.equal(await member(a.page, '박비').locator('[data-testid=ws-transfer]').count(), 0, '보통 멤버의 기기에는 넘겨주기가 없다')
  await member(a.page, '박비').locator('[data-testid=ws-role]').selectOption('admin')
  await member(a.page, '박비').locator('[data-testid=ws-transfer]').click()
  await until('b가 관리자 기기', async () => (await info(b)).adminDevice === 'admin')
  await until('a는 관리자 기기가 아님', async () => (await info(a)).adminDevice === undefined)
  await a.page.waitForSelector('[data-testid=ws-members-help][data-tip*="관리자 기기에서만 할 수 있습니다"]')
  assert.equal(await a.page.locator('[data-testid=ws-role]').count(), 0, '넘긴 기기에는 관리 동작이 없다')
  assert.equal(await codeOf(a.page, 'ws.setBackup', { ws, dev: null }), 'SYNC-0409')
  await openSettings(b.page)
  await b.page.waitForSelector('[data-testid=ws-device]:has-text("이 기기"):has-text("관리자 기기")')
  await member(b.page, '김에이').locator('[data-testid=ws-transfer]').click()
  await until('a가 다시 관리자 기기', async () => (await info(a)).adminDevice === 'admin')
  await closeDialog(b.page)

  step('관리자 기기에서 복구 담당 3명을 정한다')
  await a.page.waitForSelector('[data-testid=ws-recovery-pick]')
  await a.page.waitForSelector('[data-testid=ws-recovery-state]:has-text("아직 복구 담당이 지정되지 않았습니다")')
  assert.equal(await a.page.locator('[data-testid=ws-recovery-save]').isDisabled(), true)
  for (const box of await a.page.locator('[data-testid=ws-recovery-pick] input[type=checkbox]').all()) await box.check()
  await a.page.click('[data-testid=ws-recovery-save]')
  await until('복구 담당 표시 3명', async () => (await a.page.locator('[data-testid=ws-recovery-mark]').count()) === 3)
  await until('담당 지정이 전해짐', async () => (await recovery(b)).users.length === 3 && (await recovery(c)).users.length === 3)
  await a.page.screenshot({ path: join(shots, 'admin-1-recovery.png') })
  assert.equal(await codeOf(a.page, 'ws.requestRecover', { ws }), 'SYNC-0411', '관리자 기기는 복구를 요청할 수 없다')
  await closeDialog(a.page)

  step('관리자 기기를 잃었다. 남은 기기에서 복구를 요청하면 복구 담당에게 알림이 뜬다')
  await quit(a)
  await until('a가 끊김', async () => (await info(b)).peers === 1)
  await openSettings(b.page)
  await b.page.click('[data-testid=ws-recover-start]')
  // 요청한 사람이 복구 담당이면 요청이 승인 하나다
  await b.page.waitForSelector('[data-testid=ws-recover-mine]:has-text("승인 1/2")')
  await b.page.screenshot({ path: join(shots, 'admin-2-requested.png') })
  await c.page.waitForSelector('[data-testid=ws-recover-notice]')
  assert.equal((await info(c)).recoverRequests, 1)
  await c.page.click('[data-testid=ws-recover-notice]')
  await c.page.waitForSelector('[data-testid=ws-recover-request]:has-text("박비"):has-text("승인 1/2")')
  await c.page.screenshot({ path: join(shots, 'admin-3-approve.png') })

  step('복구 담당이 승인하면 요청한 기기가 관리자 기기가 된다')
  await c.page.click('[data-testid=ws-recover-approve]')
  await until('b가 관리자 기기', async () => (await info(b)).adminDevice === 'admin')
  await b.page.waitForSelector('[data-testid=ws-recover-mine]', { state: 'detached' })
  await b.page.waitForSelector('[data-testid=ws-device]:has-text("이 기기"):has-text("관리자 기기")')
  await c.page.waitForSelector('[data-testid=ws-recover-request]', { state: 'detached' })
  await closeDialog(c.page)
  await c.page.waitForSelector('[data-testid=ws-recover-notice]', { state: 'detached' })
  assert.deepEqual((await recovery(c)).requests, [])
  assert.equal(await codeOf(c.page, 'ws.approveRecover', { ws, dev: 'f'.repeat(64) }), 'SYNC-0412')
  await b.page.screenshot({ path: join(shots, 'admin-4-recovered.png') })

  step('새 관리자 기기가 관리한다: 역할을 바꾸면 상대에게 반영된다')
  await member(b.page, '최씨').locator('[data-testid=ws-role]').selectOption('readonly')
  await until('c가 읽기 전용', async () => (await info(c)).phase === 'readonly')
  await member(b.page, '최씨').locator('[data-testid=ws-role]').selectOption('member')
  await until('c가 다시 멤버', async () => (await info(c)).phase === 'active')
  await closeDialog(b.page)

  step('새 관리자 기기를 껐다 켜도 관리자 기기이고, 옛 관리자 기기는 돌아와도 관리할 수 없다')
  const adminLen = (i: Inst) => value<{ workspaces: { admin: number }[] }>(i.page, 'sync.status').then((s) => s.workspaces[0].admin)
  const len = await adminLen(b)
  await quit(b)
  b = await launch('b')
  await b.page.click('[data-testid=tab-chat]')
  assert.equal((await info(b)).adminDevice, 'admin')
  assert.equal(await adminLen(b), len, '다시 켜도 관리 기록이 그대로다')
  // b의 받는 포트가 바뀌었다. 다른 기기에 새 주소를 알려 준다
  const portB2 = await portOf(b)
  await value(c.page, 'sync.addPeer', { ws, addr: `127.0.0.1:${portB2}` })
  a = await launch('a')
  await a.page.click('[data-testid=tab-chat]')
  assert.equal((await info(a)).adminDevice, 'admin', '아직 복구를 받지 못한 옛 관리자 기기')
  await value(a.page, 'sync.addPeer', { ws, addr: `127.0.0.1:${portB2}` })
  await until('a가 복구 기록을 받음', async () => (await info(a)).adminDevice === undefined && (await adminLen(a)) === len)
  assert.equal(await codeOf(a.page, 'ws.setBackup', { ws, dev: null }), 'SYNC-0409')
  assert.equal((await info(a)).phase, 'active')

  step('관리 동작과 복구 명령은 화면 전용이다')
  const commands = await value<{ id: string; uiOnly: boolean }[]>(a.page, 'core.commands')
  for (const id of ['ws.transfer', 'ws.setRecovery', 'ws.recovery', 'ws.requestRecover', 'ws.cancelRecover', 'ws.approveRecover'])
    assert.equal(commands.find((x) => x.id === id)?.uiOnly, true, `화면 전용이어야 함: ${id}`)

  await quit(a)
  await quit(b)
  await quit(c)

  step('로그에 암호, 초대 코드, 이름, 주소가 없고, 복구의 사건이 남아 있다')
  const [la, lb, lc] = [logsOf(a), logsOf(b), logsOf(c)]
  const raw = JSON.stringify([...la, ...lb, ...lc])
  for (const secret of [PASSWORD, invite, invite.replace(/-/g, ''), '운영팀', '김에이', '박비', '최씨', `127.0.0.1:${portA}`, `127.0.0.1:${portB}`, root])
    assert.ok(!raw.includes(secret), `로그에 남으면 안 되는 내용: ${secret.slice(0, 6)}`)
  const has = (lines: Record<string, unknown>[], event: string, k?: string) => lines.some((l) => l['event'] === event && (!k || l['k'] === k))
  assert.ok(has(la, 'member.record.added', 'transfer') && has(la, 'member.record.added', 'recovery'), 'a가 쓴 넘겨주기와 복구 담당 지정')
  assert.ok(has(lb, 'ws.recover.requested') && has(lb, 'ws.recover.approved') && has(lb, 'ws.recover.done'), 'b의 요청과 완료')
  assert.ok(has(lb, 'member.record.added', 'recover'), 'b가 쓴 복구 기록')
  assert.ok(has(lc, 'ws.recover.approved') && has(lc, 'member.record.added', 'recover'), 'c의 승인과 받은 복구 기록')
  for (const [name, lines] of [['a', la], ['b', lb], ['c', lc]] as const) {
    assert.ok(!has(lines, 'sync.store.invalid'), `${name}: 다시 켤 때 버린 기록이 없어야 한다`)
    assert.ok(!has(lines, 'sync.change.rejected') && !has(lines, 'ws.recover.ignored'), `${name}: 거부된 변경이 없어야 한다`)
  }

  console.log(`\n모두 통과. 화면 캡처: ${shots}`)
}

const watchdog = setTimeout(() => {
  console.error('\n실패: 전체 시간 초과(240초)')
  for (const app of running) app.process().kill()
  process.exit(1)
}, 240_000)

main().then(
  () => clearTimeout(watchdog),
  async (e) => {
    console.error('\n실패:', e)
    // 실패한 순간의 화면을 남긴다
    for (const [i, app] of running.entries()) {
      try {
        await app.windows()[0]?.screenshot({ path: join(shots, `admin-fail-${i}.png`) })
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
