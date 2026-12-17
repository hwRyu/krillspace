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
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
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
