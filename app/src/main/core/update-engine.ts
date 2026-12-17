// 업데이트 엔진: electron-updater를 감싸 update.ts의 UpdateEngine으로 내준다.
// 배포 정보는 꾸린 앱의 resources/app-update.yml(설치 파일을 만들 때 electron-builder가 publish 설정으로 적음)을 라이브러리가 읽는다.
// 내려받은 설치 파일은 라이브러리가 배포 정보(latest.yml)의 sha512와 견준 뒤에만 쓴다.
// 처음 쓸 때 불러온다(꾸리지 않은 실행과 업데이트를 끈 실행에서는 불러오지 않는다).
import { createRequire } from 'node:module'
import { AppError } from '../../shared/codes'
import type { UpdateEngine } from './update'

type Lib = typeof import('electron-updater')

export function electronEngine(load: () => Lib = () => createRequire(__filename)('electron-updater') as Lib): UpdateEngine {
  let au: Lib['autoUpdater'] | undefined
  const updater = () => {
    if (au) return au
    au = load().autoUpdater
    // 언제 내려받을지는 Updater가 정한다
    au.autoDownload = false
    // 다 받은 것은 "다시 시작"을 누르지 않아도 앱을 끌 때 설치한다
    au.autoInstallOnAppQuit = true
    au.allowPrerelease = false
    au.allowDowngrade = false
    // 라이브러리의 로그는 주소와 경로를 담으므로 받지 않는다(단계와 코드는 Updater가 남긴다)
    au.logger = null
    // 같은 실패를 checkForUpdates·downloadUpdate가 던져서 Updater가 기록한다. 듣는 곳이 없으면 'error' 이벤트가 예외가 되어 앱을 죽이므로 받아만 둔다
    au.on('error', () => undefined)
    return au
  }
  return {
    check: async () => {
      const r = await updater().checkForUpdates()
      // 꾸리지 않은 실행에서는 라이브러리가 알아보지 않고 null을 준다
      if (!r) throw new AppError('CORE-0028', { reason: 'dev' })
      return { version: String(r.updateInfo.version) }
    },
    download: async (progress) => {
      const u = updater()
      const on = (p: { percent: number }) => progress(p.percent)
      u.on('download-progress', on)
      try {
        await u.downloadUpdate()
      } finally {
        u.removeListener('download-progress', on)
      }
    },
    // 조용히 설치하고(설치 창을 띄우지 않음) 끝나면 앱을 다시 켠다
    install: () => updater().quitAndInstall(true, true),
  }
}
