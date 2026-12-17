import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { IndexedScanProvider, NameIndex, REFRESH_MS } from '../src/main/files/nameindex'
import type { FileSearchProvider, ScanRoot } from '../src/main/files/providers'
import { parseFileQuery } from '../src/main/files/query'
import { makeLogger, tmp } from './helpers'

function tree() {
  const root = tmp()
  mkdirSync(join(root, 'a', 'b'), { recursive: true })
  mkdirSync(join(root, 'node_modules'), { recursive: true })
  writeFileSync(join(root, '보고서 1분기.pdf'), 'x')
  writeFileSync(join(root, 'a', '보고서 2분기.docx'), 'x')
  writeFileSync(join(root, 'a', 'b', '보고서 3분기.xlsx'), 'x')
  writeFileSync(join(root, 'node_modules', '보고서.js'), 'x')
  writeFileSync(join(root, '.숨김 보고서.txt'), 'x')
  return root
}

describe('파일 이름 색인', () => {
  it('한 번 훑어 두고 메모리에서 찾는다. 하위 폴더는 고른 폴더만', async () => {
    const root = tree()
    let roots: ScanRoot[] = [{ path: root, deep: true }]
    const logger = makeLogger()
    const idx = new NameIndex({ roots: () => roots, log: logger.module('file'), watch: false })
    // 아직 없으면 undefined(부르는 쪽이 직접 훑음)하고 뒤에서 만든다
    expect(idx.find(parseFileQuery('보고서'), 50)).toBeUndefined()
    await idx.build()
    expect(idx.ready).toBe(true)
    const names = (q: string) => idx.find(parseFileQuery(q), 50)!.map((p) => p.slice(root.length + 1)).sort()
    expect(names('보고서')).toEqual(['a/b/보고서 3분기.xlsx', 'a/보고서 2분기.docx', '보고서 1분기.pdf'].map((p) => p.split('/').join(process.platform === 'win32' ? '\\' : '/')).sort())
    expect(names('보고서 ext:pdf')).toEqual(['보고서 1분기.pdf'])
    expect(logger.query({ event: 'file.names.indexed' })).toMatchObject([{ files: 6, cut: false }])
    // 폴더를 바꾸면 그 색인은 쓰지 않는다
    roots = [{ path: root, deep: false }]
    expect(idx.ready).toBe(false)
    expect(idx.find(parseFileQuery('보고서'), 50)).toBeUndefined()
    await idx.build()
    expect(names('보고서')).toEqual(['보고서 1분기.pdf'])
    idx.close()
  })

  it('한도를 넘으면 자르고, 오래되면 찾을 때 뒤에서 다시 만든다', async () => {
    const root = tree()
    let now = 1000
    const logger = makeLogger()
    const idx = new NameIndex({ roots: () => [root], log: logger.module('file'), watch: false, now: () => now, maxEntries: 3 })
    await idx.build()
    expect(idx.size).toBe(3)
    expect(logger.query({ event: 'file.names.indexed' })).toMatchObject([{ files: 3, cut: true }])
    now += REFRESH_MS + 1
    expect(idx.find(parseFileQuery('보고서'), 50)).toBeDefined()
    await idx.build()
    expect(logger.query({ event: 'file.names.indexed' })).toHaveLength(2)
    idx.close()
  })

  it('색인이 없으면 직접 훑는 제공자로 찾는다', async () => {
    const root = tree()
    const idx = new NameIndex({ roots: () => [root], log: makeLogger().module('file'), watch: false })
    const calls: string[] = []
    const fallback: FileSearchProvider = { id: 'scan', find: async () => (calls.push('scan'), ['직접']) }
    const p = new IndexedScanProvider(idx, fallback)
    expect(await p.find(parseFileQuery('보고서'), 10)).toEqual(['직접'])
    await idx.build()
    expect((await p.find(parseFileQuery('1분기'), 10)).length).toBe(1)
    expect(calls).toEqual(['scan'])
    // 방금의 디스크를 봐야 하면(옮긴 파일 다시 찾기) 색인을 건너뛴다
    expect(await p.find(parseFileQuery('1분기'), 10, { fresh: true })).toEqual(['직접'])
    idx.close()
  })

  it('새 파일과 함께 그 폴더도 바뀌었다고 알려도(윈도우) 한 번만 들어간다', async () => {
    const root = tree()
    const idx = new NameIndex({ roots: () => [{ path: root, deep: true }], log: makeLogger().module('file'), watch: false })
    await idx.build()
    writeFileSync(join(root, 'a', '새 보고서.md'), 'x')
    // 윈도우의 알림 차례: 파일, 그 폴더(또는 반대). 감시 대신 직접 알린다
    const notify = idx as unknown as { changed(r: { path: string; deep: boolean }, name: string): void; apply(): Promise<void> }
    notify.changed({ path: root, deep: true }, join('a', '새 보고서.md'))
    notify.changed({ path: root, deep: true }, 'a')
    await notify.apply()
    expect(idx.find(parseFileQuery('새 보고서'), 10)).toEqual([join(root, 'a', '새 보고서.md')])
    expect(idx.find(parseFileQuery('3분기'), 10)).toHaveLength(1)
    idx.close()
  })

  it('다 만들면 두고, 다시 켜면 훑을 곳이 같을 때 그것으로 바로 찾는다(오래된 것은 뒤에서 다시)', async () => {
    const root = tree()
    let now = 5000
    let saved: Uint8Array | undefined
    const roots = () => [{ path: root, deep: true }]
    const first = new NameIndex({ roots, log: makeLogger().module('file'), watch: false, now: () => now, save: (b) => (saved = b) })
    await first.build()
    expect(saved).toBeDefined()
    first.close()
    now += REFRESH_MS + 1
    const logger = makeLogger()
    const again = new NameIndex({ roots, log: logger.module('file'), watch: false, now: () => now, load: () => saved })
    expect(again.ready).toBe(true)
    expect(again.find(parseFileQuery('3분기'), 10)).toHaveLength(1)
    expect(logger.query({ event: 'file.names.loaded' })).toMatchObject([{ files: 6 }])
    // 오래됐으니 refresh가 다시 훑는다
    await again.refresh()
    expect(logger.query({ event: 'file.names.indexed' })).toHaveLength(1)
    // 훑을 곳이 다르면 쓰지 않는다. 망가진 것도 쓰지 않는다
    expect(new NameIndex({ roots: () => [{ path: root, deep: false }], log: makeLogger().module('file'), watch: false, load: () => saved }).ready).toBe(false)
    expect(new NameIndex({ roots, log: makeLogger().module('file'), watch: false, load: () => saved!.subarray(0, saved!.length - 3) }).ready).toBe(false)
    again.close()
  })

  it('건너뛸 폴더는 훑지 않고, 그 안의 바뀜은 세지도 않는다', async () => {
    const root = tree()
    const idx = new NameIndex({ roots: () => [{ path: root, deep: true }], log: makeLogger().module('file'), watch: false, skip: (p) => p === join(root, 'a') })
    await idx.build()
    expect(idx.find(parseFileQuery('분기'), 10)).toEqual([join(root, '보고서 1분기.pdf')])
    const notify = idx as unknown as { changed(r: { path: string; deep: boolean }, name: string): void; pending: Map<string, unknown> }
    notify.changed({ path: root, deep: true }, join('a', 'b', '새것.txt'))
    notify.changed({ path: root, deep: true }, join('node_modules', 'x.js'))
    expect(notify.pending.size).toBe(0)
    idx.close()
  })

  // 운영체제의 폴더 변경 알림을 기다리는 시험이라 바쁜 CI 기계에서는 알림이 늦을 수 있다: 두 번까지 다시 돈다
  it.skipIf(process.platform === 'linux')('폴더가 바뀌면 바뀐 자리만 곧바로 고친다(옮김, 지움, 새 폴더)', { retry: 2, timeout: 20_000 }, async () => {
    const root = tree()
    const logger = makeLogger()
    const idx = new NameIndex({ roots: () => [{ path: root, deep: true }], log: logger.module('file') })
    await idx.build()
    const found = (q: string) => (idx.find(parseFileQuery(q), 5) ?? []).map((p) => p.slice(root.length + 1).split(sep).join('/'))
    const until = async (what: string, ok: () => boolean) => {
      const deadline = Date.now() + 10_000
      while (!ok()) {
        if (Date.now() > deadline) throw new Error(`시간 초과: ${what}`)
        await new Promise((r) => setTimeout(r, 50))
      }
    }
    writeFileSync(join(root, 'a', '새 보고서.md'), 'x')
    await until('새 파일', () => found('새 보고서').length === 1)
    renameSync(join(root, '보고서 1분기.pdf'), join(root, 'a', 'b', '보고서 1분기.pdf'))
    await until('옮긴 파일', () => found('1분기').join() === 'a/b/보고서 1분기.pdf')
    const moved = join(tmp(), '받은 폴더')
    mkdirSync(join(moved, '안'), { recursive: true })
    writeFileSync(join(moved, '안', '계약서.pdf'), 'x')
    renameSync(moved, join(root, '받은 폴더'))
    await until('옮겨 온 폴더 안의 파일', () => found('계약서').join() === '받은 폴더/안/계약서.pdf')
    rmSync(join(root, 'a'), { recursive: true })
    await until('지운 폴더 아래', () => found('분기').length === 0)
    // 통째로 다시 훑지 않았다
    expect(logger.query({ event: 'file.names.indexed' })).toHaveLength(1)
    idx.close()
  })
})
