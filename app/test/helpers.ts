import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import type { AppEvent } from '../src/shared/api'
import { EventBus } from '../src/main/core/bus'
import { Logger } from '../src/main/core/log'
import { NoteStore } from '../src/main/notes/vault'

const dirs: string[] = []
const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const c of closers.splice(0)) await c()
  // 윈도우는 방금 닫은 파일을 잠깐 잡고 있어 EPERM이 날 수 있다: 몇 번 다시 해 본다
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

export function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'krillspace-test-'))
  dirs.push(d)
  return d
}

export function makeLogger(dir = tmp(), now?: () => Date) {
  return new Logger({ dir, device: 'testdevice0000ab', versions: { app: '0.0.0', protocol: 1, format: 1 }, now })
}

export async function makeStore(opts: { vault?: string; state?: string; trash?: (p: string) => Promise<void>; roots?: { key: string; dir: string }[] } = {}) {
  const vault = opts.vault ?? tmp()
  const state = opts.state ?? tmp()
  const logger = makeLogger(join(state, 'logs'))
  const bus = new EventBus()
  const events: AppEvent[] = []
  bus.onAny((e) => events.push(e))
  const trashed: string[] = []
  const store = new NoteStore({
    vaultDir: vault,
    roots: opts.roots,
    indexPath: join(state, 'notes-index.json'),
    log: logger.module('note'),
    bus,
    trash:
      opts.trash ??
      (async (p) => {
        trashed.push(p)
        rmSync(p)
      }),
    moveWindowMs: 300,
  })
  await store.open()
  closers.push(() => store.close())
  // 맥은 폴더를 지켜보기 시작한 직후(0.1초 안쪽)의 변경을 가끔 알리지 않는다(320번에 3번). 시험은 열자마자 파일을 바꾸므로 잠깐 기다린다
  if (process.platform === 'darwin') await new Promise((r) => setTimeout(r, 100))
  return { store, vault, state, logger, bus, events, trashed }
}

export async function waitFor<T>(fn: () => T | undefined | false, ms = 3000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('waitFor: 시간 초과')
    await new Promise((r) => setTimeout(r, 20))
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
