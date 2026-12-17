// 앱 데이터 폴더의 작은 JSON 상태 파일. 임시 파일에 쓰고 바꿔 넣어, 쓰다 끊겨도 이전 내용이 남는다.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from './log'

export function writeFileAtomic(path: string, data: string | Uint8Array): void {
  const tmp = `${dirname(path)}/.${basename(path)}.tmp-${process.pid}`
  writeFileSync(tmp, data)
  renameRetry(tmp, path)
}

/** 윈도우에서 바꿔 넣을 때 잠깐 막히는 오류(백신·검색 색인이 파일을 잠시 연 때). 다른 오류는 바로 던진다 */
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY'])

/**
 * 이름 바꾸기. 윈도우에서는 다른 프로그램이 대상 파일을 잠깐 열고 있으면 EPERM·EACCES·EBUSY로 실패하므로
 * 조금씩 기다리며 다시 해 본다(모두 합쳐 1초 남짓). 다른 OS와 다른 오류는 그대로 던진다
 */
export function renameRetry(from: string, to: string, platform: NodeJS.Platform = process.platform, rename: (a: string, b: string) => void = renameSync): void {
  const waits = platform === 'win32' ? [10, 20, 40, 80, 160, 320, 500] : []
  for (let i = 0; ; i++) {
    try {
      rename(from, to)
      return
    } catch (e) {
      if (i >= waits.length || !BUSY.has((e as NodeJS.ErrnoException).code ?? '')) throw e
      // 동기 함수라 잠깐 멈춘다(저장은 짧고 드물다)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waits[i])
    }
  }
}

export class JsonFile<T> {
  constructor(
    private readonly path: string,
    private readonly fallback: () => T,
    private readonly log: ModuleLogger,
  ) {}

  /** 파일이 없으면 기본값. 손상됐으면 .corrupt 로 남기고 기본값으로 시작한다. */
  read(): T {
    const file = basename(this.path)
    let text: string
    try {
      text = readFileSync(this.path, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return this.fallback()
      this.log.error('store.failed', { code: 'STORE-0001', file, cause: describeCause(e) })
      throw new AppError('STORE-0001', { file }, e)
    }
    try {
      return JSON.parse(text) as T
    } catch (e) {
      this.log.error('store.corrupt', { code: 'STORE-0002', file, bytes: text.length })
      try {
        renameSync(this.path, this.path + '.corrupt')
      } catch (e2) {
        this.log.warn('store.failed', { code: 'STORE-0003', file: file + '.corrupt', cause: describeCause(e2) })
      }
      return this.fallback()
    }
  }

  write(value: T): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileAtomic(this.path, JSON.stringify(value, null, 2))
    } catch (e) {
      const file = basename(this.path)
      this.log.error('store.failed', { code: 'STORE-0003', file, cause: describeCause(e) })
      throw new AppError('STORE-0003', { file }, e)
    }
  }
}
