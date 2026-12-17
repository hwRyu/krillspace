import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppEvent } from '../src/shared/api'
import { hashOf } from '../src/main/notes/vault'
import { makeStore, sleep, tmp, waitFor } from './helpers'

const ofName = <N extends AppEvent['name']>(events: AppEvent[], name: N) =>
  events.filter((e): e is Extract<AppEvent, { name: N }> => e.name === name)

describe('노트 저장소', () => {
  it('만들고, 저장하고, 읽는다. 디스크에는 .md 파일이 원본으로 남는다', async () => {
    const { store, vault, events } = await makeStore()
    const meta = store.create('회의록')
    expect(meta).toMatchObject({ title: '회의록', path: '회의록.md', folder: '' })
    const r = store.update(meta.id, '# 회의록\r\n\r\n- 안건\r\n', meta.hash)
    expect(r.status).toBe('saved')
    // 줄바꿈은 LF로 통일
    expect(readFileSync(join(vault, '회의록.md'), 'utf8')).toBe('# 회의록\n\n- 안건\n')
    expect(store.read(meta.id).content).toBe('# 회의록\n\n- 안건\n')
    expect(r.meta.hash).toBe(hashOf('# 회의록\n\n- 안건\n'))
    expect(r.meta.rev).toBe(meta.rev + 1)
    expect(events.map((e) => e.name)).toEqual(['vault.opened', 'note.created', 'note.changed'])
  })

  it('noteAt: 노트 폴더 안의 노트 파일이면 그 노트의 ID(링크로 밖을 가리키는 경로와 노트가 아닌 파일은 아님)', async () => {
    const { store, vault } = await makeStore()
    const m = store.create('회의록')
    expect(store.noteAt(join(vault, '회의록.md'))).toBe(m.id)
    expect(store.noteAt(join(vault, '없음.md'))).toBeUndefined()
    const out = tmp()
    writeFileSync(join(out, '밖.md'), '# 밖\n')
    expect(store.noteAt(join(out, '밖.md'))).toBeUndefined()
    // 노트 폴더 안의 링크가 밖의 파일을 가리켜도 노트로 보지 않는다
    symlinkSync(join(out, '밖.md'), join(vault, '링크.md'))
    expect(store.noteAt(join(vault, '링크.md'))).toBeUndefined()
  })

  it('제목 없이 만들면 겹치지 않는 이름을 붙인다', async () => {
    const { store } = await makeStore()
    expect(store.create().title).toBe('새 노트')
    expect(store.create().title).toBe('새 노트 2')
  })

  it('NOTE-0004 같은 이름(대소문자 무시), NOTE-0006 쓸 수 없는 제목, NOTE-0001 없는 노트', async () => {
    const { store } = await makeStore()
    store.create('Plan')
    expect(() => store.create('plan')).toThrowError(expect.objectContaining({ code: 'NOTE-0004' }))
    expect(() => store.create('   ')).toThrowError(expect.objectContaining({ code: 'NOTE-0006' }))
    expect(() => store.read('n-없음')).toThrowError(expect.objectContaining({ code: 'NOTE-0001' }))
    expect(() => store.update('n-없음', 'x', 'h')).toThrowError(expect.objectContaining({ code: 'NOTE-0001' }))
  })

  it('금지 문자가 든 제목은 바꿔서 파일명으로 쓴다', async () => {
    const { store, vault } = await makeStore()
    const m = store.create('회의: 3/4')
    expect(m.path).toBe('회의_ 3_4.md')
    expect(existsSync(join(vault, '회의_ 3_4.md'))).toBe(true)
  })

  it('파일명에 쓸 수 없는 글자가 든 제목도 화면에는 적은 그대로 보인다', async () => {
    const { store, vault, state } = await makeStore()
    const m = store.create('회의: 3/4')
    expect(m).toMatchObject({ title: '회의: 3/4', path: '회의_ 3_4.md' })
    expect(store.search('회의: 3', 5).map((r) => r.meta.id)).toEqual([m.id])
    // 파일명은 그대로고 제목만 달라지는 변경
    expect(store.rename(m.id, '회의_ 3:4')).toMatchObject({ title: '회의_ 3:4', path: '회의_ 3_4.md' })
    // 다른 이름으로 바꾸면 그 제목을 따른다
    expect(store.rename(m.id, '주간 "회의"')).toMatchObject({ title: '주간 "회의"', path: '주간 _회의_.md' })
    // 껐다 켜도 유지된다
    await store.close()
    const again = await makeStore({ vault, state })
    expect(again.store.list()[0]).toMatchObject({ id: m.id, title: '주간 "회의"' })
    // 밖에서 파일명을 바꾸면 파일명이 제목이 된다
    renameSync(join(vault, '주간 _회의_.md'), join(vault, '바깥에서 바꿈.md'))
    await waitFor(() => again.store.list()[0]?.title === '바깥에서 바꿈')
    expect(again.store.list()[0].id).toBe(m.id)
  })

  it('이름을 바꿔도 ID가 유지된다', async () => {
    const { store, vault, events } = await makeStore()
    const a = store.create('초안')
    store.create('다른 노트')
    const b = store.rename(a.id, '최종')
    expect(b).toMatchObject({ id: a.id, title: '최종', path: '최종.md' })
    expect(existsSync(join(vault, '초안.md'))).toBe(false)
    expect(() => store.rename(a.id, '다른 노트')).toThrowError(expect.objectContaining({ code: 'NOTE-0004' }))
    expect(ofName(events, 'note.renamed')[0].from).toBe('초안.md')
    // 감시기가 이름 바꾸기를 삭제+생성으로 잘못 처리하지 않는다
    await sleep(600)
    expect(store.list().map((n) => n.title).sort()).toEqual(['다른 노트', '최종'])
    expect(ofName(events, 'note.deleted')).toEqual([])
  })

  it('삭제는 휴지통으로 보낸다', async () => {
    const { store, vault, trashed, events } = await makeStore()
    const a = store.create('버릴 것')
    await store.remove(a.id)
    expect(trashed).toEqual([join(vault, '버릴 것.md')])
    expect(store.list()).toEqual([])
    expect(ofName(events, 'note.deleted')).toEqual([{ name: 'note.deleted', id: a.id }])
  })

  it('제목과 본문에서 찾는다', async () => {
    const { store } = await makeStore()
    const a = store.create('A 설비 점검', '펌프 압력이 낮음\n밸브 교체 필요\n')
    store.create('주간 보고', 'A 설비는 정상\n')
    store.create('무관한 노트', '내용 없음\n')
    const r = store.search('a 설비', 10)
    expect(r.map((x) => x.meta.title)).toEqual(['A 설비 점검', '주간 보고'])
    expect(r[1].snippet).toBe('A 설비는 정상')
    expect(store.search('밸브', 10)[0]).toMatchObject({ meta: { id: a.id }, snippet: '밸브 교체 필요' })
  })
})

describe('파일 시스템 오류', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('NOTE-0002 읽을 수 없는 파일', async () => {
    const { store, vault, logger } = await makeStore()
    const m = store.create('잠긴 노트', '내용')
    chmodSync(join(vault, '잠긴 노트.md'), 0o000)
    try {
      expect(() => store.read(m.id)).toThrowError(expect.objectContaining({ code: 'NOTE-0002' }))
    } finally {
      chmodSync(join(vault, '잠긴 노트.md'), 0o644)
    }
    expect(logger.query({ level: 'error' })[0]).toMatchObject({ event: 'note.failed', code: 'NOTE-0002', note: m.id, sysCode: 'EACCES', path: '잠긴 노트.md' })
  })

  it('NOTE-0007 노트 폴더를 벗어나는 경로는 쓰지 않는다', async () => {
    const { store } = await makeStore()
    // 지금은 제목에서 경로 구분자를 바꾸므로 밖에서 이 경로에 닿을 길이 없다. 안쪽 검사가 살아 있는지만 본다
    const absOf = (rel: string) => (store as unknown as { absOf(rel: string): string }).absOf(rel)
    expect(() => absOf('../밖.md')).toThrowError(expect.objectContaining({ code: 'NOTE-0007' }))
    expect(() => absOf('안/../../밖.md')).toThrowError(expect.objectContaining({ code: 'NOTE-0007' }))
    expect(absOf('안/노트.md').endsWith('노트.md')).toBe(true)
  })

  it('NOTE-0010 휴지통으로 옮기지 못하면 노트를 목록에 되돌린다', async () => {
    const { store, vault, logger, events } = await makeStore({
      trash: async () => {
        throw Object.assign(new Error('휴지통 없음'), { code: 'EPERM' })
      },
    })
    const m = store.create('지울 노트', '내용')
    await expect(store.remove(m.id)).rejects.toMatchObject({ code: 'NOTE-0010' })
    expect(store.list().map((n) => n.id)).toEqual([m.id])
    expect(existsSync(join(vault, '지울 노트.md'))).toBe(true)
    expect(ofName(events, 'note.deleted')).toEqual([])
    expect(logger.query({ level: 'error' })[0]).toMatchObject({ code: 'NOTE-0010', note: m.id, sysCode: 'EPERM' })
  })

  it('NOTE-0011 파일 감시기의 오류를 기록한다', async () => {
    const { store, logger } = await makeStore()
    const watcher = (store as unknown as { watcher: { emit(name: string, e: unknown): void } }).watcher
    watcher.emit('error', Object.assign(new Error('감시 한도'), { code: 'ENOSPC' }))
    expect(logger.query({ level: 'error' })[0]).toMatchObject({ event: 'vault.watch.failed', code: 'NOTE-0011', sysCode: 'ENOSPC' })
  })
})

describe('외부 변경', () => {
  it('앱이 쓴 변경은 외부 변경으로 보지 않는다', async () => {
    const { store, events } = await makeStore()
    const m = store.create('노트')
    store.update(m.id, '앱이 씀\n', m.hash)
    await sleep(500)
    expect(ofName(events, 'note.changed').map((e) => e.origin)).toEqual(['app'])
  })

  it('다른 프로그램이 파일을 고치면 받아들이고 이벤트로 알린다', async () => {
    const { store, vault, events, logger } = await makeStore()
    const m = store.create('노트', '처음\n')
    writeFileSync(join(vault, '노트.md'), '처음\r\n외부에서 추가\r\n')
    const e = await waitFor(() => ofName(events, 'note.changed').find((x) => x.origin === 'external'))
    expect(e.origin === 'external' && e.content).toBe('처음\n외부에서 추가\n')
    expect(e.meta.rev).toBe(m.rev + 1)
    expect(store.read(m.id).content).toBe('처음\n외부에서 추가\n')
    expect(logger.query({ event: 'note.external' })[0]).toMatchObject({ note: m.id, path: '노트.md' })
  })

  it('화면이 편집하는 동안 파일이 밖에서 바뀌면 3자 병합해서 저장한다', async () => {
    const { store, vault, logger } = await makeStore()
    const m = store.create('노트', '제목\n\n첫 줄\n둘째 줄\n')
    // AI 에이전트가 파일 끝에 덧붙임
    writeFileSync(join(vault, '노트.md'), '제목\n\n첫 줄\n둘째 줄\n에이전트가 추가\n')
    // 화면은 아직 옛 내용을 기준으로 첫 줄을 고쳐 저장
    const r = store.update(m.id, '제목\n\n첫 줄(사용자)\n둘째 줄\n', m.hash)
    expect(r.status).toBe('merged')
    const expected = '제목\n\n첫 줄(사용자)\n둘째 줄\n에이전트가 추가\n'
    expect(r.status === 'merged' && r.content).toBe(expected)
    expect(readFileSync(join(vault, '노트.md'), 'utf8')).toBe(expected)
    expect(logger.query({ event: 'note.merged' })).toHaveLength(1)
  })

  it('NOTE-0005 같은 곳을 함께 고치면 저장하지 않고 충돌로 돌려준다', async () => {
    const { store, vault, logger } = await makeStore()
    const m = store.create('노트', '한 줄\n')
    writeFileSync(join(vault, '노트.md'), '한 줄(외부)\n')
    const r = store.update(m.id, '한 줄(사용자)\n', m.hash)
    expect(r).toMatchObject({ status: 'conflict', code: 'NOTE-0005', theirs: '한 줄(외부)\n' })
    // 파일은 외부 변경 그대로
    expect(readFileSync(join(vault, '노트.md'), 'utf8')).toBe('한 줄(외부)\n')
    expect(logger.query({ code: 'NOTE-0005' })[0]).toMatchObject({ note: m.id, conflicts: 1, level: 'warn' })
    // 사용자가 "내 편집 유지"를 고르면 파일의 현재 해시를 기준으로 다시 저장한다
    const r2 = store.update(m.id, '한 줄(사용자)\n', r.meta.hash)
    expect(r2.status).toBe('saved')
    expect(readFileSync(join(vault, '노트.md'), 'utf8')).toBe('한 줄(사용자)\n')
  })

  it('NOTE-0008 기준 내용을 모르면 병합하지 않고 충돌로 돌려준다', async () => {
    const { store, logger } = await makeStore()
    const m = store.create('노트', 'a\n')
    const r = store.update(m.id, 'b\n', 'f'.repeat(32))
    expect(r).toMatchObject({ status: 'conflict', code: 'NOTE-0008', theirs: 'a\n' })
    expect(logger.query({ code: 'NOTE-0008' })).toHaveLength(1)
  })

  it('밖에서 만든 파일과 지운 파일을 반영한다', async () => {
    const { store, vault, events } = await makeStore()
    mkdirSync(join(vault, '프로젝트'))
    writeFileSync(join(vault, '프로젝트', '메모.md'), '외부에서 만듦\n')
    const created = await waitFor(() => ofName(events, 'note.created')[0])
    expect(created.meta).toMatchObject({ title: '메모', path: '프로젝트/메모.md', folder: '프로젝트' })
    rmSync(join(vault, '프로젝트', '메모.md'))
    const deleted = await waitFor(() => ofName(events, 'note.deleted')[0])
    expect(deleted.id).toBe(created.meta.id)
    expect(store.list()).toEqual([])
  })

  it('밖에서 이름을 바꾸면 같은 노트로 본다(ID 유지)', async () => {
    const { store, vault, events } = await makeStore()
    const m = store.create('옛 이름', '내용이 같으면 같은 노트\n')
    renameSync(join(vault, '옛 이름.md'), join(vault, '새 이름.md'))
    const e = await waitFor(() => ofName(events, 'note.renamed')[0])
    expect(e.meta).toMatchObject({ id: m.id, title: '새 이름' })
    await sleep(500)
    expect(ofName(events, 'note.deleted')).toEqual([])
    expect(store.list()).toHaveLength(1)
  })

  it('.md가 아닌 파일과 숨김 파일은 무시한다', async () => {
    const { store, vault } = await makeStore()
    writeFileSync(join(vault, '그림.png'), 'x')
    writeFileSync(join(vault, '.숨김.md'), 'x')
    await sleep(400)
    expect(store.list()).toEqual([])
  })
})

describe('다시 열기', () => {
  it('앱을 껐다 켜도 노트 ID가 유지된다', async () => {
    const vault = tmp()
    const state = tmp()
    const first = await makeStore({ vault, state })
    const a = first.store.create('하나', '1\n')
    const b = first.store.create('둘', '2\n')
    await first.store.close()

    const second = await makeStore({ vault, state })
    const ids = Object.fromEntries(second.store.list().map((n) => [n.title, n.id]))
    expect(ids).toEqual({ 하나: a.id, 둘: b.id })
  })

  it('꺼진 동안 고친 파일은 새 내용으로, 옮긴 파일은 같은 ID로 읽는다', async () => {
    const vault = tmp()
    const state = tmp()
    const first = await makeStore({ vault, state })
    const a = first.store.create('하나', '1\n')
    const b = first.store.create('둘', '옮겨질 노트\n')
    await first.store.close()

    writeFileSync(join(vault, '하나.md'), '꺼진 동안 고침\n')
    mkdirSync(join(vault, '보관'))
    renameSync(join(vault, '둘.md'), join(vault, '보관', '둘(이동).md'))
    writeFileSync(join(vault, '셋.md'), '새 파일\n')

    const second = await makeStore({ vault, state })
    expect(second.store.read(a.id).content).toBe('꺼진 동안 고침\n')
    expect(second.store.read(b.id).meta.path).toBe('보관/둘(이동).md')
    expect(second.store.list()).toHaveLength(3)
    expect(second.logger.query({ event: 'vault.opened' })[0]).toMatchObject({ count: 3, moved: 1 })
  })

  it('NOTE-0009 노트 폴더를 열 수 없음', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'file'), 'x')
    await expect(makeStore({ vault: join(dir, 'file', 'notes') })).rejects.toMatchObject({ code: 'NOTE-0009' })
  })
})

describe('로그에 본문이 남지 않는다', () => {
  it('노트 내용과 절대 경로는 기록하지 않는다', async () => {
    const { store, vault, logger } = await makeStore()
    const m = store.create('비밀 계획', '극비 본문 내용\n')
    store.update(m.id, '극비 본문 내용 수정\n', m.hash)
    writeFileSync(join(vault, '비밀 계획.md'), '외부 극비\n')
    store.read(m.id)
    for (const l of logger.query({ limit: 500 })) {
      const raw = JSON.stringify(l)
      expect(raw).not.toContain('극비')
      expect(raw).not.toContain(vault)
    }
  })
})

describe('노트 안의 그림 경로', () => {
  it('노트가 든 폴더 기준, /로 시작하면 노트 폴더 기준으로 푼다. 노트 폴더 밖은 풀지 않는다', async () => {
    const outside = tmp()
    writeFileSync(join(outside, 'secret.png'), 'x')
    const vault = tmp()
    mkdirSync(join(vault, '회의', '그림'), { recursive: true })
    writeFileSync(join(vault, '회의', '주간.md'), '![](그림/도면 1.png)\n')
    writeFileSync(join(vault, '회의', '그림', '도면 1.png'), 'png')
    writeFileSync(join(vault, 'logo.png'), 'png')
    symlinkSync(join(outside, 'secret.png'), join(vault, '회의', 'link.png'))
    const { store } = await makeStore({ vault })
    const meta = store.list().find((m) => m.path === '회의/주간.md')!
    const real = (p: string) => realpathSync(p)
    expect(store.assetPath(meta.id, '그림/도면 1.png')).toEqual({ path: real(join(vault, '회의', '그림', '도면 1.png')) })
    expect(store.assetPath(meta.id, '그림/도면%201.png?x=1')).toEqual({ path: real(join(vault, '회의', '그림', '도면 1.png')) })
    expect(store.assetPath(meta.id, '<그림/도면 1.png>')).toEqual({ path: real(join(vault, '회의', '그림', '도면 1.png')) })
    expect(store.assetPath(meta.id, '../logo.png')).toEqual({ path: real(join(vault, 'logo.png')) })
    expect(store.assetPath(meta.id, '/logo.png')).toEqual({ path: real(join(vault, 'logo.png')) })
    expect(store.assetPath(meta.id, '../../secret.png')).toEqual({ problem: 'outside' })
    expect(store.assetPath(meta.id, join(outside, 'secret.png'))).toEqual({ problem: 'outside' })
    expect(store.assetPath(meta.id, '/없는/곳/a.png')).toEqual({ problem: 'missing' })
    expect(store.assetPath(meta.id, 'link.png')).toEqual({ problem: 'outside' })
    expect(store.assetPath(meta.id, 'file:///etc/passwd')).toEqual({ problem: 'outside' })
    expect(store.assetPath(meta.id, '//server/share/a.png')).toEqual({ problem: 'outside' })
    expect(store.assetPath(meta.id, '그림')).toEqual({ problem: 'missing' })
    expect(store.assetPath(meta.id, '없음.png')).toEqual({ problem: 'missing' })
    expect(store.assetPath('n-none', 'logo.png')).toEqual({ problem: 'missing' })
  })
})
