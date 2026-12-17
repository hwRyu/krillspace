import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NameIndex } from '../src/main/files/nameindex'
import { everythingQuery, localDrives, SpotlightProvider, type FileSearchProvider, type Runner } from '../src/main/files/providers'
import { parseFileQuery } from '../src/main/files/query'
import { FileSearch } from '../src/main/files/search'
import { makeLogger, tmp } from './helpers'

function tree() {
  const root = tmp()
  mkdirSync(join(root, '상자', '안쪽', '더 안쪽'), { recursive: true })
  writeFileSync(join(root, '견적 바깥.txt'), 'x')
  writeFileSync(join(root, '상자', '견적 1.txt'), 'x')
  writeFileSync(join(root, '상자', '안쪽', '견적 2.txt'), 'x')
  writeFileSync(join(root, '상자', '안쪽', '더 안쪽', '견적 3.pdf'), 'x')
  writeFileSync(join(root, '상자', '.숨김 견적.txt'), 'x')
  return root
}

const names = (r: { files: { name: string }[] }) => r.files.map((f) => f.name).sort()

describe('폴더 안에서 찾기(파일 탭의 칸마다 검색)', () => {
  it('이 폴더만: 목록에서 거른다. 하위 폴더와 숨은 파일은 넣지 않는다', async () => {
    const root = tree()
    const s = new FileSearch([], makeLogger().module('file'))
    const r = await s.searchIn('견적', join(root, '상자'), false, 50)
    expect(r.via).toBe('list')
    expect(names(r)).toEqual(['견적 1.txt'])
  })

  it('하위 폴더까지: 이름 색인이 그 폴더를 덮으면 색인에서 찾고 폴더 밖 것은 뺀다', async () => {
    const root = tree()
    const idx = new NameIndex({ roots: () => [{ path: root, deep: true }], log: makeLogger().module('file'), watch: false })
    await idx.build()
    expect(idx.covers(join(root, '상자'))).toBe(true)
    const s = new FileSearch([], makeLogger().module('file'), { index: idx })
    const r = await s.searchIn('견적', join(root, '상자'), true, 50)
    expect(r.via).toBe('index')
    expect(names(r)).toEqual(['견적 1.txt', '견적 2.txt', '견적 3.pdf'])
    expect(names(await s.searchIn('견적 ext:pdf', join(root, '상자'), true, 50))).toEqual(['견적 3.pdf'])
  })

  it('하위 폴더를 훑지 않는 색인은 덮지 않는다고 본다(OS 도구나 직접 훑기로)', async () => {
    const root = tree()
    const idx = new NameIndex({ roots: () => [{ path: root, deep: false }], log: makeLogger().module('file'), watch: false })
    await idx.build()
    expect(idx.covers(join(root, '상자'))).toBe(false)
    const s = new FileSearch([], makeLogger().module('file'), { index: idx })
    const r = await s.searchIn('견적', join(root, '상자'), true, 50)
    expect(r.via).toBe('walk')
    expect(names(r)).toEqual(['견적 1.txt', '견적 2.txt', '견적 3.pdf'])
  })

  it('색인 밖이면 OS 도구를 그 폴더로 좁혀 쓴다. 폴더 밖 결과는 버린다', async () => {
    const root = tree()
    const seen: string[] = []
    const os: FileSearchProvider = {
      id: 'spotlight',
      find: async (q) => {
        seen.push(q.under ?? '')
        return [join(root, '견적 바깥.txt'), join(root, '상자', '안쪽', '견적 2.txt')]
      },
    }
    const s = new FileSearch([], makeLogger().module('file'), { os: () => [os] })
    const r = await s.searchIn('견적', join(root, '상자'), true, 50)
    expect(seen).toEqual([join(root, '상자')])
    expect(r.via).toBe('spotlight')
    expect(names(r)).toEqual(['견적 2.txt'])
  })

  it('OS 도구를 쓸 수 없거나 아무것도 못 찾으면 직접 훑는다. 한도를 넘으면 일부라고 알린다', async () => {
    const root = tree()
    const down: FileSearchProvider = {
      id: 'everything',
      find: async () => {
        const { AppError } = await import('../src/shared/codes')
        throw new AppError('SEARCH-0001', { provider: 'everything' })
      },
    }
    const logger = makeLogger()
    const s = new FileSearch([], logger.module('file'), { os: () => [down] })
    const r = await s.searchIn('견적', join(root, '상자'), true, 50)
    expect(r).toMatchObject({ via: 'walk', partial: false })
    expect(names(r)).toEqual(['견적 1.txt', '견적 2.txt', '견적 3.pdf'])
    expect(logger.query({ event: 'file.search.failed' })).toMatchObject([{ code: 'SEARCH-0001' }])

    const empty: FileSearchProvider = { id: 'spotlight', find: async () => [] }
    const small = new FileSearch([], makeLogger().module('file'), { os: () => [empty], maxVisited: 3 })
    const cut = await small.searchIn('견적', join(root, '상자'), true, 50)
    expect(cut).toMatchObject({ via: 'walk', partial: true })
  })

  it('없는 폴더는 FS-0001', async () => {
    const s = new FileSearch([], makeLogger().module('file'))
    await expect(s.searchIn('견적', join(tmp(), '없음'), false, 50)).rejects.toMatchObject({ code: 'FS-0001' })
    await expect(s.searchIn('견적', join(tmp(), '없음'), true, 50)).rejects.toMatchObject({ code: 'FS-0001' })
  })

  it('윈도우의 로컬 디스크 목록(PowerShell 출력)을 읽고, 실패하면 빈 목록', async () => {
    const ok: Runner = async () => ({ code: 0, stdout: Buffer.from('C:\r\nd:\r\n\r\n'), stopped: false })
    expect(await localDrives(ok)).toEqual(['C:\\', 'D:\\'])
    const missing: Runner = async () => {
      throw Object.assign(new Error('x'), { code: 'ENOENT' })
    }
    expect(await localDrives(missing)).toEqual([])
  })

  it('Spotlight는 -onlyin으로, Everything은 폴더 경로 낱말로 좁힌다', async () => {
    const calls: string[][] = []
    const run: Runner = async (_cmd, args) => {
      calls.push(args)
      return { code: 0, stdout: Buffer.alloc(0), stopped: false }
    }
    const q = parseFileQuery('견적')
    q.under = '/Users/me/상자'
    await new SpotlightProvider(run).find(q, 10)
    expect(calls[0].slice(0, 3)).toEqual(['-0', '-onlyin', '/Users/me/상자'])
    const w = parseFileQuery('견적 ext:pdf')
    w.under = 'C:\\일\\상자\\'
    expect(everythingQuery(w)).toBe('"C:\\일\\상자\\" 견적 ext:pdf')
  })
})
