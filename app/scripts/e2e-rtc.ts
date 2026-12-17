// 빌드한 앱 두 개를 띄워 연결 서버 설정과 WebRTC 연결을 확인한다.
// 시그널 허브는 이 시험이 127.0.0.1에 띄우고, WebRTC는 연결 후보를 127.0.0.1에서만 모은다(KRILLSPACE_RTC_BIND).
// 공개 STUN은 설정에서 끈다. TURN은 127.0.0.1의 닫힌 포트를 적는다. 실제 네트워크에는 아무것도 보내지 않는다.
//   npm run e2e:rtc
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { startHub } from '../src/hub/server'

/** 시험 터미널의 셸. 시험이 sh 문법으로 치므로 윈도우에서는 Git for Windows의 bash(Actions 윈도우 기기에 깔려 있음) */
const E2E_SHELL = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/sh'

const root = mkdtempSync(join(tmpdir(), 'krillspace-e2e-rtc-'))
const shots = join(process.cwd(), 'e2e-out')
mkdirSync(shots, { recursive: true })

const PASSWORD = '사내암호-e2e'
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
    KRILLSPACE_RTC_BIND: '127.0.0.1',
    KRILLSPACE_NOTIFY: '0',
    KRILLSPACE_LANG: 'ko',
    // 처음 여는 탭의 튜토리얼은 튜토리얼 단계에서만 띄운다
    KRILLSPACE_TOUR: '0',
    // 시험 중에는 전역 단축키를 잡지 않는다(실제로 쓰는 앱과 부딪치지 않게)
    KRILLSPACE_QUICK_KEY: 'off',
  } as Record<string, string>
  delete env['ELECTRON_RENDERER_URL']
  delete env['KRILLSPACE_RTC']
  const app = await electron.launch({ args: ['.'], env })
  running.push(app)
  const page = await app.firstWindow()
  page.on('pageerror', (e) => console.error(`화면 오류(${name}):`, e.message))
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

const logsOf = (i: Inst) =>
  readdirSync(join(i.data, 'logs'))
    .flatMap((f) => readFileSync(join(i.data, 'logs', f), 'utf8').trim().split('\n'))
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)

interface WsInfo {
  id: string
  phase: string
  members: number
  peers: number
}
interface NetServers {
  stun: string[]
  turn: { u: string; n: string; hasPass: boolean }[]
  hub: { u: string; hasToken: boolean }[]
  pub: boolean
  canEdit: boolean
  by?: string
  status: { enabled: boolean; available: boolean | null; hubs: { state: string }[]; present: number; connected: number } | null
}

async function main() {
  const hub = await startHub({ port: 0, host: '127.0.0.1', token: 'e2e-hub-token' })
  const hubUrl = `ws://127.0.0.1:${hub.port}`
  const a = await launch('a')
  let b = await launch('b')
  for (const i of [a, b]) {
    await makeRecoveryKey(i.page)
    await i.page.click('[data-testid=tab-chat]')
  }

  step('두 기기가 직접 연결로 한 워크스페이스에 참여한다')
  const ws = (await value<WsInfo>(a.page, 'ws.create', { name: '원격팀', userName: '김에이', password: PASSWORD })).id
  const info = async (i: Inst) => (await value<WsInfo[]>(i.page, 'ws.list')).find((w) => w.id === ws)!
  const { invite } = await value<{ invite: string }>(a.page, 'ws.invite', { ws })
  const portA = await until('a의 받는 포트', async () => (await value<{ port: number | null }>(a.page, 'ws.invite', { ws })).port)
  await value(b.page, 'ws.join', { invite, password: PASSWORD, userName: '박비', peer: `127.0.0.1:${portA}` })
  await until('참여', async () => (await info(b)).phase === 'active' && (await info(a)).members === 2)
  assert.equal((await value<{ sync: { rtc: boolean } }>(a.page, 'settings.get')).sync.rtc, true, 'WebRTC는 처음에 켜져 있다')

  step('관리자가 워크스페이스 설정에서 시그널 서버, TURN을 넣고 공개 STUN을 끈다')
  await a.page.click('[data-testid=ws-settings]')
  await a.page.waitForSelector('[data-testid=net-servers]')
  await a.page.click('[data-testid=net-hub-add]')
  await a.page.fill('[data-testid=net-hub-url]', hubUrl)
  await a.page.fill('[data-testid=net-hub-token]', 'e2e-hub-token')
  await a.page.click('[data-testid=net-turn-add]')
  await a.page.fill('[data-testid=net-turn-url]', 'turn:127.0.0.1:9')
  await a.page.fill('[data-testid=net-turn-user]', 'e2e')
  await a.page.fill('[data-testid=net-turn-pass]', 'e2e-fake-pass')
  await a.page.uncheck('[data-testid=net-pub]')
  await a.page.click('[data-testid=net-save]')
  await a.page.waitForSelector('[data-testid=net-turn-pass][placeholder="비밀번호(변경 없음)"]')
  await a.page.waitForSelector('[data-testid=net-hub-state]:has-text("연결됨")')
  await a.page.locator('[data-testid=net-servers]').screenshot({ path: join(shots, 'rtc-1-admin.png') })
  // 틀린 주소는 그 칸을 빨갛게 보이고 저장하지 못한다
  await a.page.click('[data-testid=net-stun-add]')
  await a.page.fill('[data-testid=net-stun-url]', 'stun.example.com')
  await a.page.waitForSelector('[data-testid=net-stun-url][aria-invalid=true]')
  await a.page.getByText('빨간색으로 표시된 주소를 확인하세요').waitFor()
  assert.ok(await a.page.locator('[data-testid=net-save]').isDisabled(), '틀린 주소가 있으면 저장 단추가 꺼진다')
  // 저장하지 않고 닫으려 하면 묻는다(취소하면 창이 그대로)
  let asked = ''
  a.page.once('dialog', (d) => {
    asked = d.message()
    void d.dismiss()
  })
  await a.page.click('.dialog-actions button.ghost')
  assert.match(asked, /저장하지 않고 닫을까요/)
  await a.page.waitForSelector('[data-testid=net-servers]')
  await a.page.click('[data-testid=net-revert]')

  step('멤버는 관리자의 설정을 자동으로 받아 읽기만 한다')
  const got = await until('b가 설정을 받음', async () => {
    const v = await value<NetServers>(b.page, 'sync.netConfig', { ws })
    return v.hub.length === 1 && v
  })
  assert.deepEqual([got.hub, got.turn, got.pub, got.canEdit, got.by], [[{ u: hubUrl, hasToken: true }], [{ u: 'turn:127.0.0.1:9', n: 'e2e', hasPass: true }], false, false, '김에이'])
  await b.page.click('[data-testid=ws-settings]')
  await b.page.waitForSelector('[data-testid=net-help][data-tip*="관리자 기기에서 설정하며, 이 기기는 자동으로 받습니다"]')
  assert.equal(await b.page.locator('[data-testid=net-save]').count(), 0, '멤버에게는 저장 단추가 없다')
  assert.equal(await b.page.locator('[data-testid=net-hub-url]').getAttribute('readonly'), '')
  await b.page.locator('[data-testid=net-servers]').screenshot({ path: join(shots, 'rtc-2-member.png') })

  step('b가 a의 주소를 지우고 다시 켠다. 이제 직접 연결할 길이 없어 WebRTC로 이어진다')
  await value(b.page, 'sync.removePeer', { ws, addr: `127.0.0.1:${portA}` })
  await quit(b)
  b = await launch('b')
  const rtcUp = async (i: Inst) => ((await value<NetServers>(i.page, 'sync.netConfig', { ws })).status?.connected ?? 0) > 0
  await until('WebRTC 연결', async () => (await rtcUp(a)) && (await rtcUp(b)), 45_000)
  const peers = await value<{ via: string }[]>(a.page, 'sync.peers', { ws })
  assert.ok(peers.some((p) => p.via === 'rtc'), 'a의 연결 목록에 WebRTC 연결이 있다')

  step('WebRTC 연결 위로 메시지가 오간다')
  const ch = await value<{ id: string }>(a.page, 'chat.createChannel', { ws, name: '원격' })
  await value(a.page, 'chat.post', { ws, channel: ch.id, text: 'WebRTC로 보낸 메시지' })
  await until('b가 메시지를 받음', async () => {
    const r = await invoke<{ messages: { text: string }[] }>(b.page, 'chat.messages', { ws, channel: ch.id })
    return r.ok && r.value.messages.some((m) => m.text === 'WebRTC로 보낸 메시지')
  })
  await b.page.click('[data-testid=tab-chat]')
  await b.page.click('[data-testid=ws-settings]')
  await b.page.waitForSelector('[data-testid=net-status]:has-text("다른 네트워크에서 연결된 기기 1대")')
  await b.page.screenshot({ path: join(shots, 'rtc-3-connected.png') })

  step('c는 화면에 초대 코드와 그룹 암호만 넣는다. 시그널 서버 칸이 초대 코드에서 채워지고, 직접 연결 없이 시그널 서버로 참여한다')
  const c = await launch('c')
  await makeRecoveryKey(c.page)
  await c.page.click('[data-testid=tab-chat]')
  const invite2 = (await value<{ invite: string }>(a.page, 'ws.invite', { ws })).invite
  assert.ok(invite2.length > invite.length, '초대 코드에 시그널 서버가 실린다')
  await c.page.click('[data-testid=ws-join]')
  await c.page.fill('[data-testid=ws-invite]', invite2)
  await until('시그널 서버 칸이 채워짐', async () => (await c.page.inputValue('[data-testid=ws-hub]')) === hubUrl)
  await c.page.getByText('초대 코드에서 채웠습니다. 서버 토큰은 그룹 암호로 해제됩니다.').waitFor()
  await c.page.fill('[data-testid=ws-password]', PASSWORD)
  await c.page.fill('[data-testid=ws-user]', '최씨')
  assert.equal(await c.page.inputValue('[data-testid=ws-peer]'), '', '멤버 기기의 주소는 비워 둔다')
  await c.page.locator('.dialog').screenshot({ path: join(shots, 'rtc-4-join.png') })
  await c.page.click('[data-testid=ws-submit]')
  await until(
    'c가 시그널 서버로 참여해 지난 메시지를 받음',
    async () => {
      if ((await info(c))?.phase !== 'active') return false
      const r = await invoke<{ messages: { text: string }[] }>(c.page, 'chat.messages', { ws, channel: ch.id })
      return r.ok && r.value.messages.some((m) => m.text === 'WebRTC로 보낸 메시지')
    },
    60_000,
  )
  const cPeers = await value<{ via: string }[]>(c.page, 'sync.peers', { ws })
  assert.ok(cPeers.length > 0 && cPeers.every((p) => p.via === 'rtc'), 'c는 WebRTC로만 이어져 있다')

  step('로그에는 서버 주소와 비밀번호, 토큰이 없다')
  await quit(a)
  await quit(b)
  await quit(c)
  for (const i of [a, b, c]) {
    const text = JSON.stringify(logsOf(i))
    for (const secret of [hubUrl, 'e2e-hub-token', 'e2e-fake-pass', 'turn:127.0.0.1']) assert.ok(!text.includes(secret), `${i.name}의 로그에 ${secret}이 없어야 한다`)
  }
  assert.ok(logsOf(a).some((l) => l.event === 'hub.connected'), 'a가 허브에 연결했다')
  await hub.close()
  console.log(`\n모두 통과. 화면 캡처: ${shots}`)
}

const watchdog = setTimeout(() => {
  console.error('\n실패: 전체 시간 초과(300초)')
  for (const app of running) app.process().kill()
  process.exit(1)
}, 300_000)

main().then(
  () => clearTimeout(watchdog),
  async (e) => {
    console.error('\n실패:', e)
    for (const [i, app] of running.entries()) {
      try {
        await app.windows()[0]?.screenshot({ path: join(shots, `rtc-fail-${i}.png`) })
      } catch {
        // 창이 이미 닫혔다
      }
    }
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
