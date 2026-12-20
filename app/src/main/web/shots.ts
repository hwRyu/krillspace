// 앱 브라우저를 찍은 그림(web.shot, krillspace.browser.shot)을 작업 폴더의 screenshots 폴더에 저장한다.
// - 이름은 앱이 짓고(호스트-날짜-시각.png) 있던 파일을 덮어쓰지 않는다. screenshots가 작업 폴더 밖을 가리키는 링크면 쓰지 않는다.
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AppError } from '../../shared/codes'
import { inside } from '../core/show'

export const SHOT_DIR = 'screenshots'

const two = (n: number): string => String(n).padStart(2, '0')

/** 파일 이름(확장자 없이): 호스트-20261220-153012 */
export function shotName(host: string, at: Date): string {
  const site = host.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 80) || 'page'
  return `${site}-${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`
}

/** 저장하고 실제 경로와 작업 폴더 기준의 경로를 돌려준다 */
export async function saveShot(base: string, host: string, png: Buffer, at = new Date()): Promise<{ path: string; file: string }> {
  try {
    const root = await realpath(base)
    await mkdir(join(root, SHOT_DIR), { recursive: true })
    const dir = await realpath(join(root, SHOT_DIR))
    if (!inside(root, dir)) throw new AppError('WEB-0008', { reason: 'outside' })
    const name = shotName(host, at)
    for (let n = 1; ; n++) {
      const file = `${name}${n > 1 ? `-${n}` : ''}.png`
      try {
        await writeFile(join(dir, file), png, { flag: 'wx' })
        return { path: join(dir, file), file: `${SHOT_DIR}/${file}` }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 100) throw e
      }
    }
  } catch (e) {
    if (e instanceof AppError) throw e
    throw new AppError('WEB-0008', { reason: 'write', sysCode: (e as NodeJS.ErrnoException).code }, e)
  }
}
