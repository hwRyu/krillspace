// 로컬 노트의 폴더: 노트 폴더 안의 진짜 폴더를 그대로 트리로 보이고, 만들고 이름을 바꾸고 지우고 노트를 옮긴다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeStore, waitFor } from './helpers'

describe('로컬 노트 폴더', () => {
  it('빈 폴더와 숨김 폴더를 가려 목록을 내고, 폴더 안에 노트를 만들고 다른 폴더로 옮긴다. 노트 ID는 그대로다', async () => {
    const { store, vault, events } = await makeStore()
    mkdirSync(join(vault, '회의', '2026'), { recursive: true })
    mkdirSync(join(vault, '.obsidian'))
    expect(store.folders()).toEqual(['회의', '회의/2026'])
    const n = store.create('주간 회의', '# 주간\n', '회의/2026')
    expect(n).toMatchObject({ path: '회의/2026/주간 회의.md', folder: '회의/2026' })
    expect(readFileSync(join(vault, '회의', '2026', '주간 회의.md'), 'utf8')).toBe('# 주간\n')
    // 제목 없이 만들면 그 폴더 안에서 겹치지 않는 이름
    expect(store.create(undefined, '', '회의').path).toBe('회의/새 노트.md')
    expect(store.create(undefined, '', '회의').path).toBe('회의/새 노트 2.md')
    // 옮기기: 같은 ID, 새 경로, note.renamed
    const moved = store.move(n.id, '회의')
    expect(moved).toMatchObject({ id: n.id, path: '회의/주간 회의.md', folder: '회의' })
    expect(existsSync(join(vault, '회의', '2026', '주간 회의.md'))).toBe(false)
    expect(store.move(n.id, '').path).toBe('주간 회의.md')
    expect(events.filter((e) => e.name === 'note.renamed').length).toBe(2)
    // 밖에서 만든 폴더도 알린다
    mkdirSync(join(vault, '자료'))
    await waitFor(() => events.some((e) => e.name === 'note.folders'))
    expect(store.folders()).toContain('자료')
  })

  it('폴더 이름을 바꾸면 안의 노트가 함께 옮겨지고, 빈 폴더만 지운다', async () => {
    const { store, vault, events } = await makeStore()
    expect(store.createFolder('프로젝트')).toBe('프로젝트')
    expect(store.createFolder('설계', '프로젝트')).toBe('프로젝트/설계')
    const a = store.create('개요', '', '프로젝트/설계')
    const to = store.renameFolder('프로젝트', '제품')
    expect(to).toBe('제품')
    expect(store.read(a.id).meta.path).toBe('제품/설계/개요.md')
    expect(events.filter((e) => e.name === 'note.renamed').map((e) => (e as { from: string }).from)).toEqual(['프로젝트/설계/개요.md'])
    // 대소문자만 바꾸는 것도 된다
    expect(store.renameFolder('제품', '제품')).toBe('제품')
    // 시스템이 만든 표시 파일만 있는 폴더는 빈 폴더다
    store.createFolder('빈 폴더')
    writeFileSync(join(vault, '빈 폴더', '.DS_Store'), 'x')
    store.deleteFolder('빈 폴더')
    expect(existsSync(join(vault, '빈 폴더'))).toBe(false)
    expect(store.folders()).toEqual(['제품', '제품/설계'])
  })

  it('NOTE-0012 NOTE-0013 NOTE-0014 쓸 수 없는 이름·같은 이름·너무 깊음, 비어 있지 않은 폴더, 없는 폴더', async () => {
    const { store, vault } = await makeStore()
    store.createFolder('자료')
    expect(() => store.createFolder('자료')).toThrowError(expect.objectContaining({ code: 'NOTE-0012', context: expect.objectContaining({ reason: 'exists' }) }))
    expect(() => store.createFolder('   ')).toThrowError(expect.objectContaining({ code: 'NOTE-0012', context: expect.objectContaining({ reason: 'name' }) }))
    expect(() => store.create('x', '', '../밖')).toThrowError(expect.objectContaining({ code: 'NOTE-0012' }))
    let deep = '자료'
    for (let i = 0; i < 7; i++) deep = store.createFolder(`d${i}`, deep)
    expect(() => store.createFolder('넘침', deep)).toThrowError(expect.objectContaining({ code: 'NOTE-0012', context: expect.objectContaining({ reason: 'depth' }) }))
    // 노트나 다른 파일(그림)이 있으면 지우지 않는다
    writeFileSync(join(vault, '자료', '그림.png'), 'png')
    expect(() => store.deleteFolder('자료')).toThrowError(expect.objectContaining({ code: 'NOTE-0013' }))
    expect(existsSync(join(vault, '자료', '그림.png'))).toBe(true)
    expect(() => store.create('x', '', '없는 폴더')).toThrowError(expect.objectContaining({ code: 'NOTE-0014' }))
    const n = store.create('노트')
    expect(() => store.move(n.id, '없는 폴더')).toThrowError(expect.objectContaining({ code: 'NOTE-0014' }))
    expect(() => store.renameFolder('없는 폴더', 'x')).toThrowError(expect.objectContaining({ code: 'NOTE-0014' }))
    // 옮길 곳에 같은 이름이 있으면 NOTE-0004
    store.create('노트', '', '자료')
    expect(() => store.move(n.id, '자료')).toThrowError(expect.objectContaining({ code: 'NOTE-0004' }))
  })
})
