// 터미널 엔진(node-pty)을 불러온다. 불러오지 못해도 앱은 뜨고, 터미널을 열 때 TERM-0001로 알린다.

import { chmodSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import type { PtySpawn } from './manager'

export async function loadPty(log: ModuleLogger): Promise<PtySpawn> {
  try {
    if (process.platform !== 'win32') fixHelper(log)
    // import()가 아니라 require로 부른다. 메인 프로세스의 import()는 가끔 끝나지 않아 창이 뜨지 않았다(시험에서 재현)
    const pty = createRequire(__filename)('node-pty') as typeof import('node-pty')
    return (file, args, opts) => pty.spawn(file, args, opts)
  } catch (e) {
    log.error('term.failed', { code: 'TERM-0001', platform: process.platform, arch: process.arch, cause: describeCause(e) })
    return () => {
      throw new AppError('TERM-0001', { platform: process.platform, arch: process.arch }, e)
    }
  }
}

/**
 * node-pty 1.1.0의 macOS용 빌드는 spawn-helper에 실행 권한이 빠진 채 배포된다(셸을 띄우면 posix_spawnp failed).
 * 권한이 없으면 붙인다. 못 붙이면 셸을 띄울 때 TERM-0002가 난다.
 */
function fixHelper(log: ModuleLogger): void {
  const require = createRequire(__filename)
  const root = dirname(require.resolve('node-pty/package.json')).replace('app.asar', 'app.asar.unpacked')
  const helper = join(root, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper')
  let mode: number
  try {
    mode = statSync(helper).mode
  } catch {
    return // 직접 빌드한 node-pty(build/Release)에는 이 파일이 없다
  }
  if (mode & 0o111) return
  chmodSync(helper, 0o755)
  log.info('term.helper.fixed', {})
}
