// 연결 프로그램으로 연 파일(electron-builder.yml의 fileAssociations): OS가 넘긴 경로를 받아 창이 뜬 뒤 파일 탭에 연다.
// 맥은 app의 'open-file' 이벤트로(실행 전·후 모두), 윈도우는 실행 인자로(이미 켜져 있으면 'second-instance'의 인자로) 온다.
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

/** 실행 인자에서 연 파일 경로만: 앞의 실행 파일(개발 중에는 스크립트까지)과 옵션(-로 시작)은 빼고, 있는 파일만 */
export function filesFromArgv(argv: readonly string[], packaged: boolean, exe?: string): string[] {
  const out: string[] = []
  for (const a of argv.slice(packaged ? 1 : 2)) {
    if (!a || a.startsWith('-') || !isAbsolute(a) || a === exe) continue
    try {
      if (statSync(a).isFile()) out.push(a)
    } catch {
      // 없는 경로는 건넌다
    }
  }
  return out.slice(0, 20)
}

/** 창이 준비되기 전에 온 경로는 모아 두었다가, 열 곳이 정해지면 한꺼번에 넘긴다 */
export class OsOpenQueue {
  private waiting: string[] = []
  private open?: (path: string) => void

  push(paths: readonly string[]): void {
    for (const p of paths) {
      if (this.open) this.open(p)
      else if (this.waiting.length < 20) this.waiting.push(p)
    }
  }

  /** 열 곳을 정한다: 모아 둔 것도 이때 연다 */
  ready(open: (path: string) => void): void {
    this.open = open
    const list = this.waiting
    this.waiting = []
    for (const p of list) open(p)
  }
}
