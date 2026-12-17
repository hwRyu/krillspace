import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ContentIndex, indexable, matchText, termsOf, type ContentDeps } from '../src/main/files/content'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function setup(over: Partial<ContentDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ks-content-'))
  dirs.push(root)
  const docs = join(root, 'docs')
  const vault = join(docs, 'notes')
  mkdirSync(join(docs, 'sub'), { recursive: true })
  mkdirSync(vault, { recursive: true })
  writeFileSync(join(docs, '회의 메모.txt'), '3분기 견적 단가를 다시 맞춘다.\n담당: 김에이')
  writeFileSync(join(docs, 'sub', 'plan.md'), '# Plan\nBudget review on Friday')
  writeFileSync(join(docs, '계약.pdf'), 'pdf-bytes')
  writeFileSync(join(docs, 'image.png'), 'png')
  writeFileSync(join(docs, 'bin.txt'), Buffer.from([1, 0, 2, 3]))
  writeFileSync(join(vault, '노트.md'), '견적 노트는 노트 검색이 찾는다')
  let saved: Uint8Array | undefined
  const extracted: string[] = []
  const logs: { level: string; event: string; ctx: Record<string, unknown> }[] = []
  const log = {
    info: (event: string, ctx: Record<string, unknown> = {}) => logs.push({ level: 'info', event, ctx }),
    warn: (event: string, ctx: Record<string, unknown> = {}) => logs.push({ level: 'warn', event, ctx }),
    error: () => undefined,
    debug: () => undefined,
  }
  let on = true
  const deps: ContentDeps = {
    roots: () => [docs],
    skip: () => [vault],
    on: () => on,
    extract: async (f) => {
      extracted.push(f.kind)
      return `## 1\n계약 기간은 2027년까지이고 위약금 조항이 있다 (${f.name})`
    },
    load: () => saved,
    save: (d) => {
      saved = d
    },
    log: log as never,
    restMs: 0,
    ...over,
  }
  const index = new ContentIndex(deps)
  return { index, docs, deps, extracted, logs, saved: () => saved, setOn: (v: boolean) => (on = v) }
}

describe('파일 내용 검색', () => {
  it('낱말 나누기와 맞추기', () => {
    expect(termsOf('견적  "다시 맞춘다" Budget 견적')).toEqual(['견적', '다시 맞춘다', 'budget'])
    expect(matchText('3분기 견적 단가', 'a.txt', ['견적', '단가'])?.snippet).toBe('3분기 견적 단가')
    expect(matchText('3분기 견적', 'a.txt', ['견적', '없는말'])).toBeUndefined()
    // 파일 이름에 든 낱말도 친다
    expect(matchText('단가 표', '견적서.xlsx', ['견적', '단가'])).toBeDefined()
    expect([indexable('a.pdf'), indexable('a.docx'), indexable('a.md'), indexable('a.png')]).toEqual(['pdf', 'docx', 'text', undefined])
  })

  it('폴더를 훑어 글을 뽑고, 모든 낱말이 든 파일만 찾는다. 노트 폴더와 글자가 아닌 파일은 넣지 않는다', async () => {
    const t = setup()
    await t.index.scan()
    expect(t.index.size.files).toBe(4) // 메모, plan, 계약.pdf, bin.txt(빈 글)
    expect(t.extracted).toEqual(['pdf'])
    expect(t.index.search('견적 단가', 10).map((h) => h.path.endsWith('회의 메모.txt'))).toEqual([true])
    expect(t.index.search('budget friday', 10)).toHaveLength(1)
    expect(t.index.search('위약금', 10)[0]!.snippet).toContain('위약금 조항')
    expect(t.index.search('노트 검색이', 10)).toEqual([])
    expect(t.index.status()).toMatchObject({ on: true, files: 4, running: false })
    expect(t.logs.find((l) => l.event === 'file.index.done')?.ctx).toMatchObject({ files: 4, added: 4, failed: 0 })
    // 로그에는 파일 이름·글이 없다
    expect(JSON.stringify(t.logs)).not.toMatch(/회의|견적|plan/)
  })

  it('하위 폴더를 고르지 않은 폴더는 바로 안의 파일만 넣는다', async () => {
    const t = setup()
    const shallow = new ContentIndex({ ...t.deps, roots: () => [{ path: t.docs, deep: false }] })
    await shallow.scan()
    expect(shallow.search('budget', 5)).toEqual([])
    expect(shallow.search('견적 단가', 5)).toHaveLength(1)
  })

  it('바뀐 파일만 다시 뽑고, 없어진 파일은 뺀다. 잠근 파일에서 다시 읽는다', async () => {
    const t = setup()
    await t.index.scan()
    expect(t.extracted).toHaveLength(1)
    await t.index.scan()
    expect(t.extracted).toHaveLength(1)
    writeFileSync(join(t.docs, '회의 메모.txt'), '바뀐 내용: 일정 조정')
    utimesSync(join(t.docs, '회의 메모.txt'), new Date(), new Date(Date.now() + 5000))
    rmSync(join(t.docs, 'sub', 'plan.md'))
    await t.index.scan()
    expect(t.index.search('일정 조정', 5)).toHaveLength(1)
    expect(t.index.search('budget', 5)).toHaveLength(0)
    // 새로 만든 색인이 저장한 것을 읽는다(앱을 다시 켬)
    const again = new ContentIndex({ ...t.deps, load: () => t.saved() })
    expect(again.search('위약금', 5)).toHaveLength(1)
  })

  it('끄면 찾지 않고, 지우면 저장한 글도 비운다. 열지 못하는 색인은 처음부터 다시 만든다', async () => {
    const t = setup()
    await t.index.scan()
    t.setOn(false)
    expect(t.index.search('견적', 5)).toEqual([])
    t.index.clear()
    t.setOn(true)
    expect(t.index.search('견적', 5)).toEqual([])
    const broken = new ContentIndex({ ...t.deps, load: () => new Uint8Array([1, 2, 3]) })
    expect(broken.search('견적', 5)).toEqual([])
    expect(t.logs.some((l) => l.event === 'file.index.reset')).toBe(true)
  })

  it('문서 하나를 뽑지 못하면 세고 넘어가고, 저장하지 못하면 SEARCH-0006을 남긴다', async () => {
    const t = setup({
      extract: async () => {
        throw new Error('viewer')
      },
      save: () => {
        throw Object.assign(new Error('disk'), { code: 'ENOSPC' })
      },
    })
    await t.index.scan()
    const failed = t.logs.find((l) => l.event === 'file.index.failed')
    expect(failed?.ctx).toMatchObject({ code: 'SEARCH-0006' })
    expect(t.index.status().running).toBe(false)
  })
})
