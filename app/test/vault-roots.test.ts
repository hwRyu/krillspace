import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkNewRoot, MAX_NOTE_ROOTS, overlaps } from '../src/main/notes/vault'
import { makeStore, tmp, waitFor } from './helpers'

const code = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return (e as { code?: string }).code
  }
  return 'none'
}

describe('여러 노트 폴더', () => {
  it('더한 폴더의 노트는 맨 위의 .<key> 폴더 아래에 보이고, 다시 열어도 ID가 그대로다', async () => {
    const extra = tmp()
    mkdirSync(join(extra, '계약'))
    writeFileSync(join(extra, '계약', '검토.md'), '# 검토\n위약금 조항')
    const state = tmp()
    const vault = tmp()
    const roots = [{ key: 'r0a1b2c3', dir: extra }]
    const a = await makeStore({ vault, state, roots })
    const note = a.store.list().find((n) => n.title === '검토')!
    expect(note).toMatchObject({ path: '.r0a1b2c3/계약/검토.md', folder: '.r0a1b2c3/계약' })
    expect(a.store.folders()).toEqual(['.r0a1b2c3', '.r0a1b2c3/계약'])
    expect(a.store.read(note.id).content).toContain('위약금')
    expect(a.store.search('위약금', 5)[0]!.meta.id).toBe(note.id)
    expect(a.store.noteAt(join(extra, '계약', '검토.md'))).toBe(note.id)
    expect(a.store.roots().map((r) => r.seg)).toEqual(['', '.r0a1b2c3'])
    await a.store.close()
    const b = await makeStore({ vault, state, roots })
    expect(b.store.list().find((n) => n.title === '검토')?.id).toBe(note.id)
  })

  it('더한 폴더 안에 노트와 폴더를 만들고, 폴더 사이로 옮긴다. 더한 폴더 자체는 이름을 바꾸거나 지우지 않는다', async () => {
    const extra = tmp()
    const { store, vault } = await makeStore({ roots: [{ key: 'rabcdef', dir: extra }] })
    const sub = store.createFolder('보고서', '.rabcdef')
    expect(sub).toBe('.rabcdef/보고서')
    expect(existsSync(join(extra, '보고서'))).toBe(true)
    const m = store.create('분기', '# 분기\n', sub)
    expect(readFileSync(join(extra, '보고서', '분기.md'), 'utf8')).toBe('# 분기\n')
    const home = store.create('집')
    store.move(home.id, '.rabcdef')
    expect(existsSync(join(extra, '집.md')) && !existsSync(join(vault, '집.md'))).toBe(true)
    store.move(m.id, '')
    expect(existsSync(join(vault, '분기.md'))).toBe(true)
    expect(store.renameFolder('.rabcdef/보고서', '연간')).toBe('.rabcdef/연간')
    expect(code(() => store.renameFolder('.rabcdef', '다른'))).toBe('NOTE-0012')
    expect(code(() => store.deleteFolder('.rabcdef'))).toBe('NOTE-0012')
    // 없는 자리(.키)나 노트 폴더 밖으로는 가지 않는다
    expect(code(() => store.create('x', '', '.rzzzzzz'))).toBe('NOTE-0012')
    expect(code(() => store.create('x', '', '.rabcdef/../..'))).toBe('NOTE-0012')
  })

  // 파일 감시는 컴퓨터가 바쁘면(전체 시험을 함께 돌릴 때) 늦게 알리기도 해서 두 번까지 다시 본다
  it('밖에서 더한 폴더에 만든 파일도 노트로 받는다. 그림 주소는 그 노트 폴더 기준이다', { retry: 2, timeout: 20_000 }, async () => {
    const extra = tmp()
    const { store } = await makeStore({ roots: [{ key: 'r123456', dir: extra }] })
    writeFileSync(join(extra, '밖.md'), '# 밖\n![](그림.png)')
    writeFileSync(join(extra, '그림.png'), 'png')
    const m = await waitFor(() => store.list().find((n) => n.title === '밖'), 10_000)
    expect(m.path).toBe('.r123456/밖.md')
    expect(store.assetPath(m.id, '그림.png')).toEqual({ path: expect.stringContaining('그림.png') })
    expect(store.assetPath(m.id, '/그림.png')).toEqual({ path: expect.stringContaining('그림.png') })
  })

  it('겹치는 폴더와 잘못된 키는 쓰지 않고, 없는 폴더는 건너뛴다', async () => {
    const vault = tmp()
    mkdirSync(join(vault, '안'))
    const gone = join(tmp(), '없음')
    const ok = tmp()
    const { store, logger } = await makeStore({
      vault,
      roots: [
        { key: 'r111111', dir: join(vault, '안') },
        { key: 'bad', dir: tmp() },
        { key: 'r222222', dir: gone },
        { key: 'r333333', dir: ok },
        { key: 'r444444', dir: ok },
      ],
    })
    expect(store.roots().map((r) => r.key)).toEqual(['', 'r222222', 'r333333'])
    expect(logger.query({ event: 'vault.root.missing' })).toHaveLength(1)
    expect(overlaps('/a/b', '/a')).toBe(true)
    expect(overlaps('/a', '/a/b')).toBe(true)
    expect(overlaps('/a/b', '/a/bc')).toBe(false)
  })

  it('NOTE-0015 더할 수 없는 노트 폴더: 폴더가 아님, 겹침, 너무 많음', () => {
    expect(code(() => checkNewRoot('/x', false, ['/v'], 0))).toBe('NOTE-0015')
    expect(code(() => checkNewRoot('/v/안', true, ['/v'], 0))).toBe('NOTE-0015')
    expect(code(() => checkNewRoot('/', true, ['/v'], 0))).toBe('NOTE-0015')
    expect(code(() => checkNewRoot('/w', true, ['/v'], MAX_NOTE_ROOTS))).toBe('NOTE-0015')
    expect(code(() => checkNewRoot('/w', true, ['/v'], 0))).toBe('none')
  })
})
