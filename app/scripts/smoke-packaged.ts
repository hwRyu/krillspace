// 꾸린 앱(설치 파일 안의 실행 파일)이 실제로 뜨고, 네이티브 모듈(터미널, WebRTC)과 기본 플러그인이 도는지 본다.
// GitHub Actions의 배포 단계가 맥과 윈도우에서 설치 파일을 만든 뒤 돌린다(.github/workflows/release.yml).
// 쓰기: npx tsx scripts/smoke-packaged.ts <실행 파일 경로>
//   맥: dist/mac-arm64/Krillspace.app/Contents/MacOS/Krillspace
//   윈도우: dist/win-unpacked/Krillspace.exe
// 데이터는 임시 폴더에만 쓰고, 연결은 이 컴퓨터 안(127.0.0.1)에서만 한다.

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type Page } from 'playwright-core'

const exe = process.argv[2]
if (!exe) {
  console.error('쓰기: npx tsx scripts/smoke-packaged.ts <실행 파일 경로>')
  process.exit(2)
}

const root = mkdtempSync(join(tmpdir(), 'krill-smoke-'))
const env = {
  ...process.env,
  KRILLSPACE_DATA_DIR: join(root, 'data'),
  KRILLSPACE_VAULT: join(root, 'vault'),
  KRILLSPACE_FILE_ROOTS: root,
  KRILLSPACE_SYNC_HOST: '127.0.0.1',
  KRILLSPACE_SYNC_PORT: '0',
  KRILLSPACE_SYNC_LAN: '0',
  KRILLSPACE_QUICK_KEY: 'off',
  KRILLSPACE_LANG: 'ko',
  // 처음 여는 탭의 튜토리얼은 튜토리얼 단계에서만 띄운다
  KRILLSPACE_TOUR: '0',
  ...(process.platform === 'win32' ? {} : { KRILLSPACE_SHELL: '/bin/sh' }),
} as Record<string, string>
// 자동 업데이트는 꺼 둔다(꾸린 앱은 켠 뒤 스스로 새 버전을 알아보는데, 시험은 밖의 네트워크를 쓰지 않는다)
mkdirSync(join(root, 'data'), { recursive: true })
writeFileSync(join(root, 'data', 'settings.json'), JSON.stringify({ v: 1, autoUpdate: false }))
delete env['ELECTRON_RENDERER_URL']
delete env['ELECTRON_RUN_AS_NODE']

const step = (s: string) => console.log('·', s)
async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 20000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`시간 초과: ${what}`)
    await new Promise((r) => setTimeout(r, 200))
  }
}
const value = async <T,>(page: Page, command: string, args: unknown = {}): Promise<T> => {
  const r = (await page.evaluate(([c, a]) => window.krillspace.invoke(c as string, a, 'e2e'), [command, args] as const)) as { ok: true; value: T } | { ok: false; error: { code: string } }
  assert.ok(r.ok, `${command} 실패: ${r.ok ? '' : r.error.code}`)
  return r.value
}

async function main() {
  const app = await electron.launch({ executablePath: exe, args: [], env })
  try {
    const page = await app.firstWindow()
    page.on('pageerror', (e) => console.error('화면 오류:', e.message))
    await page.waitForSelector('.sidebar', { timeout: 60000 })
    step('앱이 뜨고 화면이 그려진다')

    const packaged = await app.evaluate(({ app }) => app.isPackaged)
    assert.equal(packaged, true, '꾸린 앱이어야 한다')

    // 터미널(node-pty): 셸을 띄우고 명령의 출력을 읽는다
    const t = await value<{ id: string }>(page, 'term.open', { cols: 100, rows: 30 })
    await value(page, 'term.write', { id: t.id, data: 'echo krill-$((6*7))\r' })
    if (process.platform === 'win32') await value(page, 'term.write', { id: t.id, data: 'echo krill-smoke-win\r' })
    await until('터미널 출력', async () => {
      const r = await value<{ text: string }>(page, 'term.read', { id: t.id, maxChars: 20000 })
      return r.text.includes(process.platform === 'win32' ? 'krill-smoke-win' : 'krill-42')
    })
    step('터미널이 셸을 띄우고 출력을 읽는다')

    // WebRTC(node-datachannel): 네이티브 파일이 불러와지는지
    const rtc = await app.evaluate(async ({ app }) => {
      try {
        // 앱의 package.json 자리에서 찾는다(앱의 main 번들이 찾는 것과 같은 node_modules)
        const mod = process.getBuiltinModule('node:module') as typeof import('node:module')
        const m = mod.createRequire(`${app.getAppPath()}/package.json`)('node-datachannel') as { PeerConnection?: unknown }
        return m?.PeerConnection ? 'ok' : 'missing'
      } catch (e) {
        return `error: ${(e as Error).message.slice(0, 200)}`
      }
    })
    assert.equal(rtc, 'ok', `WebRTC 모듈: ${rtc}`)
    step('WebRTC 모듈을 불러온다')

    // 앱 업데이트: 라이브러리(electron-updater)가 꾸린 앱에 들어 있고, 배포 정보가 있으면 읽어 새 버전을 볼 준비가 된다
    const lib = await app.evaluate(async ({ app }) => {
      try {
        const mod = process.getBuiltinModule('node:module') as typeof import('node:module')
        const fs = process.getBuiltinModule('node:fs') as typeof import('node:fs')
        const m = mod.createRequire(`${app.getAppPath()}/package.json`)('electron-updater') as { autoUpdater?: { checkForUpdates?: unknown } }
        return { lib: typeof m.autoUpdater?.checkForUpdates === 'function' ? 'ok' : 'missing', feed: fs.existsSync(`${process.resourcesPath}/app-update.yml`) }
      } catch (e) {
        return { lib: `error: ${(e as Error).message.slice(0, 200)}`, feed: false }
      }
    })
    assert.equal(lib.lib, 'ok', `업데이트 모듈: ${lib.lib}`)
    const update = await value<{ current: string; auto: boolean; mode: string; reason?: string; state: string; page: boolean }>(page, 'update.status')
    assert.match(update.current, /^\d+\.\d+\.\d+$/)
    assert.equal(update.auto, false)
    assert.equal(update.state, 'idle', '스스로 알아보지 않는다')
    // 설치 파일로 설치한 것이 아니라(풀어 놓은 폴더) 알리기만 한다. 배포 정보 없이 만든 것이면 확인하지 않는다
    if (lib.feed) assert.deepEqual([update.mode, update.page], ['notify', true])
    else assert.deepEqual([update.mode, update.reason], ['off', 'feed'])
    step(lib.feed ? '업데이트 모듈과 배포 정보를 읽는다' : '업데이트 모듈을 불러온다(배포 정보 없는 빌드)')

    // 기본 플러그인(앱 안 resources/plugins)이 목록에 있다
    const plugins = await value<{ id: string }[]>(page, 'plugin.list')
    for (const id of ['gcal', 'outlook', 'github', 'requests']) assert.ok(plugins.some((p) => p.id === id), `기본 플러그인 ${id}`)
    step('기본 플러그인이 보인다')

    // 노트를 만들어 저장된다
    await value(page, 'note.create', { title: 'smoke' })
    step('노트를 만든다')

    // 플러그인 개발 문서(앱 안 resources/guide)를 읽어 노트로 만든다
    const devGuide = await value<{ id: string }>(page, 'app.pluginGuide')
    assert.ok(devGuide.id, '플러그인 개발 문서')
    step('플러그인 개발 문서를 연다')

    await app.close()
    console.log('\n꾸린 앱 확인 통과')
  } catch (e) {
    await app.close().catch(() => undefined)
    throw e
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
