// 파일 검색, 파일 ID 등록부, 미리보기
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CommandRegistry } from '../src/main/core/commands'
import { LinkRegistry } from '../src/main/core/links'
import { SearchRegistry } from '../src/main/core/search'
import { JsonFile } from '../src/main/core/store'
import { keepLinkedFiles, registerFiles } from '../src/main/files/module'
import { docOf, kindOf, MAX_DOC_BYTES, MAX_TEXT_BYTES, PreviewServer, readTextPreview } from '../src/main/files/preview'
import { VIEWER_CSP, ViewerAssets } from '../src/main/files/viewer-assets'
import { EverythingProvider, everythingQuery, FolderScanProvider, parseEverythingCsv, SpotlightProvider, spotlightQuery, type Runner } from '../src/main/files/providers'
import { matchesMeta, matchesQuery, parseDate, parseFileQuery, parseSize } from '../src/main/files/query'
import { FileRegistry, type FilesFile } from '../src/main/files/registry'
import { nameScopeOf } from '../src/main/core/settings'
import { FileSearch } from '../src/main/files/search'
import type { FileHit, FilePreview, FileScope } from '../src/shared/api'
import { makeLogger, tmp } from './helpers'

/** 홈 폴더를 ~로 줄인 폴더. 구분자는 OS의 것(Windows는 \\) */
const home = (d: string) => `~${sep}${d}`

const ui: { opId: string; source: 'ui' | 'ai' } = { opId: 'op-f', source: 'ui' }
const code = (c: string) => expect.objectContaining({ code: c })

/** 임시 폴더에 파일을 만들고, 그 폴더를 훑는 파일 모듈을 세운다 */
function setup(opts: { files?: Record<string, string | Buffer>; platform?: string; open?: (p: string) => Promise<string>; noteAsset?: (note: string, src: string) => { path: string } | { problem: 'missing' | 'outside' }; wholeDrive?: () => { indexing: boolean; own?: boolean } | undefined; everything?: () => 'found' | 'missing' | undefined; noteAt?: (path: string) => string | undefined } = {}) {
  const root = tmp()
  const state = tmp()
  for (const [rel, body] of Object.entries(opts.files ?? {})) {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), body)
  }
  const logger = makeLogger(join(state, 'logs'))
  const log = logger.module('file')
  const commands = new CommandRegistry(logger)
  const links = new LinkRegistry()
  const search = new SearchRegistry()
  const registry = new FileRegistry(new JsonFile<FilesFile>(join(state, 'files.json'), () => ({ v: 1, files: [] }), log), log)
  const fileSearch = new FileSearch([new FolderScanProvider([root])], log)
  const opened: string[] = []
  const looked: string[] = []
  registerFiles(
    {
      registry,
      search: fileSearch,
      preview: new PreviewServer(),
      log,
      home: root,
      roots: () => [{ path: root, deep: false }],
      platform: opts.platform ?? 'darwin',
      open: opts.open ?? (async (p) => (opened.push(p), '')),
      reveal: (p) => opened.push('reveal:' + p),
      quickLook: (p) => looked.push(p),
      thumbnail: async () => undefined,
      noteAsset: opts.noteAsset,
      noteAt: opts.noteAt,
      wholeDrive: opts.wholeDrive,
      everything: opts.everything,
    },
    commands,
    links,
    search,
  )
  const run = <T>(id: string, args: unknown, ctx = ui) => commands.execute(id, args, ctx) as Promise<T>
  const find = async (query: string) => run<FileHit[]>('file.search', { query })
  return { root, state, logger, commands, links, search, registry, run, find, opened, looked }
}

describe('찾는 곳 알리기', () => {
  it('file.scope: 쓰는 검색 도구와 훑을 폴더의 수·이름을 화면에만 알린다', async () => {
    const { run, root } = setup({ files: { 'a.txt': 'x' } })
    expect(await run('file.scope', {})).toMatchObject({ tool: 'scan', folders: 1, deep: 0, names: [basename(root)], content: false, roots: [{ name: basename(root), deep: false }] })
    // 폴더 이름이 들어 있어 AI에게는 주지 않는다
    await expect(run('file.scope', {}, { opId: 'op-ai', source: 'ai' })).rejects.toEqual(code('CORE-0011'))
  })

  it('윈도우에서 앱이 드라이브 전체를 색인하면 drives, 만드는 중인지와 설정에서 고른 것인지를 붙인다', async () => {
    let drive: { indexing: boolean; own?: boolean } | undefined = { indexing: true }
    const { run } = setup({ wholeDrive: () => drive })
    const a = await run<FileScope>('file.scope', {})
    expect([a.tool, a.indexing, a.own]).toEqual(['drives', true, undefined])
    drive = { indexing: false, own: true }
    const b = await run<FileScope>('file.scope', {})
    expect([b.tool, b.indexing, b.own]).toEqual(['drives', undefined, true])
    drive = undefined
    expect((await run<FileScope>('file.scope', {})).tool).toBe('scan')
  })

  it('윈도우에서 Everything을 알아본 결과를 함께 알린다(알아보기 전이면 없음)', async () => {
    let state: 'found' | 'missing' | undefined
    const { run } = setup({ everything: () => state })
    expect((await run<FileScope>('file.scope', {})).everything).toBeUndefined()
    state = 'missing'
    expect((await run<FileScope>('file.scope', {})).everything).toBe('missing')
    state = 'found'
    expect((await run<FileScope>('file.scope', {})).everything).toBe('found')
  })
})

describe('파일 검색어', () => {
  it('이름, 확장자, 경로 조건으로 나눈다', () => {
    expect(parseFileQuery('보고서 2026 ext:PDF;docx path:프로젝트')).toEqual({ terms: ['보고서', '2026'], exts: ['pdf', 'docx'], paths: ['프로젝트'] })
    expect(parseFileQuery('"주간 보고" .hwp')).toEqual({ terms: ['주간 보고'], exts: ['hwp'], paths: [] })
    expect(parseFileQuery('   ')).toEqual({ terms: [], exts: [], paths: [] })
  })

  it('종류·고친 날·크기 조건(type:, folder:, dm:, size:)을 알아듣고 걸러 낸다', () => {
    const now = new Date(2026, 11, 16, 15, 0).getTime()
    const today = new Date(2026, 11, 16).getTime()
    const q = parseFileQuery('보고서 type:doc dm:today size:>1mb', now)
    expect(q.terms).toEqual(['보고서'])
    expect(q.exts).toContain('hwp')
    expect(q.after).toBe(today)
    expect(q.minSize).toBe(1024 ** 2 + 1)
    expect(matchesMeta(q, { size: 2 * 1024 ** 2, mtime: today + 1000, isDir: false })).toBe(true)
    expect(matchesMeta(q, { size: 2 * 1024 ** 2, mtime: today - 1000, isDir: false })).toBe(false)
    expect(matchesMeta(q, { size: 1000, mtime: today + 1000, isDir: false })).toBe(false)
    expect(parseFileQuery('folder: 회의').only).toBe('folder')
    expect(parseFileQuery('type:folder 회의').only).toBe('folder')
    expect(parseDate('7days', now)).toEqual([now - 7 * 86_400_000, undefined])
    expect(parseDate('yesterday', now)).toEqual([today - 86_400_000, today])
    expect(parseDate('2026-11-01..2026-11-30', now)).toEqual([new Date(2026, 10, 1).getTime(), new Date(2026, 11, 1).getTime()])
    expect(parseDate('>2025', now)).toEqual([new Date(2026, 0, 1).getTime(), undefined])
    expect(parseDate('엉터리', now)).toBeUndefined()
    expect(parseSize('1mb..10mb')).toEqual([1024 ** 2, 10 * 1024 ** 2])
    expect(parseSize('<500kb')).toEqual([undefined, 500 * 1024 - 1])
    // ext:와 type:을 함께 쓰면 둘 다 맞는 것만
    expect(parseFileQuery('a ext:txt;png type:image').exts).toEqual(['png'])
    expect(parseFileQuery('a ext:txt type:image').never).toBe(true)
    // 모르는 값은 조건 없이 넘긴다
    expect(parseFileQuery('size:크게 dm:언젠가 type:없음 a')).toEqual({ terms: ['a'], exts: [], paths: [] })
  })

  it('자소가 풀린 이름(macOS)도 같은 글자로 맞춘다', () => {
    const q = parseFileQuery('회의록')
    expect(matchesQuery(q, '회의록.md'.normalize('NFD'), '/x')).toBe(true)
    expect(matchesQuery(parseFileQuery('회의 ext:md path:업무/2026'), '주간 회의.MD', '/home/업무/2026')).toBe(true)
    expect(matchesQuery(parseFileQuery('회의 ext:pdf'), '주간 회의.md', '/x')).toBe(false)
  })
})

describe('검색 제공자', () => {
  it('Spotlight: 따옴표와 별표를 글자 그대로 찾게 바꿔 넘긴다', () => {
    expect(spotlightQuery(parseFileQuery('a*b ext:pdf'))).toBe('kMDItemFSName == "*a\\*b*"cd && (kMDItemFSName == "*.pdf"c)')
    // 고친 날은 Spotlight에 넘긴다(받는 수의 한도 때문에 최근 것이 옛것에 밀리지 않게)
    expect(spotlightQuery(parseFileQuery('a dm:>=2026-11-01'))).toMatch(/^kMDItemFSName == "\*a\*"cd && kMDItemFSContentChangeDate >= \$time\.iso\(2026-1[01]-\d\dT\d\d:00:00Z\)$/)
    expect(spotlightQuery(parseFileQuery('dm:today'))).toBe('')
    expect(spotlightQuery({ terms: ['x" || kMDItemFSName == "*'], exts: [], paths: [] })).toBe('kMDItemFSName == "*x\\" || kMDItemFSName == \\"\\**"cd')
  })

  it('Spotlight: mdfind를 셸 없이 부르고 NUL로 나뉜 경로를 읽는다', async () => {
    const calls: { cmd: string; args: string[] }[] = []
    const run: Runner = async (cmd, args) => (calls.push({ cmd, args }), { code: 0, stdout: Buffer.from('/a/보고서.pdf\0/b/줄\n바꿈.pdf\0'), stopped: false })
    expect(await new SpotlightProvider(run).find(parseFileQuery('보고서; rm -rf ~'), 10)).toEqual(['/a/보고서.pdf', '/b/줄\n바꿈.pdf'])
    expect(calls[0].cmd).toBe('/usr/bin/mdfind')
    expect(calls[0].args[0]).toBe('-0')
    expect(calls[0].args).toHaveLength(2) // 검색어는 인자 하나로만 들어간다
  })

  it('SEARCH-0001 도구를 실행할 수 없음, SEARCH-0002 시간 초과, SEARCH-0003 오류로 끝남', async () => {
    const failing = (c: string): Runner => async () => {
      throw Object.assign(new Error('x'), { code: c })
    }
    const q = parseFileQuery('a')
    await expect(new SpotlightProvider(failing('ENOENT')).find(q, 5)).rejects.toMatchObject({ code: 'SEARCH-0001', context: { provider: 'spotlight', sysCode: 'ENOENT' } })
    await expect(new SpotlightProvider(failing('ETIMEDOUT')).find(q, 5)).rejects.toMatchObject({ code: 'SEARCH-0002' })
    await expect(new SpotlightProvider(async () => ({ code: 1, stdout: Buffer.alloc(0), stopped: false })).find(q, 5)).rejects.toMatchObject({ code: 'SEARCH-0003', context: { exitCode: 1 } })
  })

  it('Everything: 검색 문법으로 바꾸고, 내보낸 CSV에서 경로를 읽는다', async () => {
    expect(everythingQuery(parseFileQuery('"주간 보고" -x ext:hwp;pdf path:업무/2026'))).toBe('"주간 보고" "-x" ext:hwp;pdf path:업무\\2026')
    expect(parseEverythingCsv('\uFEFFName,Path,Size\r\n"보고, 최종.pdf","C:\\업무",12\r\n')).toEqual(['C:\\업무\\보고, 최종.pdf'])
    expect(parseEverythingCsv('Filename\r\n"C:\\a ""b"".txt"\r\n')).toEqual(['C:\\a "b".txt'])
    const dir = tmp()
    const run: Runner = async (_c, args) => {
      writeFileSync(args[args.indexOf('-export-csv') + 1], '\uFEFFFilename\r\n"C:\\x\\a.txt"\r\n')
      return { code: 0, stdout: Buffer.alloc(0), stopped: false }
    }
    expect(await new EverythingProvider('es.exe', dir, run).find(parseFileQuery('a'), 5)).toEqual(['C:\\x\\a.txt'])
    // 종료 코드 8: Everything이 실행 중이 아님
    await expect(new EverythingProvider('es.exe', dir, async () => ({ code: 8, stdout: Buffer.alloc(0), stopped: false })).find(parseFileQuery('a'), 5)).rejects.toMatchObject({ code: 'SEARCH-0001', context: { exitCode: 8 } })
  })

  it('찾는 곳을 "고른 폴더만"으로 정하면 OS 검색 도구를 쓰지 않는다(정하지 않았으면 폴더를 직접 골랐을 때 그렇게)', async () => {
    expect([nameScopeOf({}), nameScopeOf({ scanRoots: ['/a'] }), nameScopeOf({ scanRoots: ['/a'], nameScope: 'all' }), nameScopeOf({ nameScope: 'folders' })]).toEqual(['all', 'folders', 'all', 'folders'])
    const root = tmp()
    writeFileSync(join(root, '보고서.txt'), 'x')
    let asked = 0
    const spot = new SpotlightProvider(async () => {
      asked++
      return { code: 0, stdout: Buffer.from('/elsewhere/보고서.txt\0'), stderr: Buffer.alloc(0) } as never
    })
    const scan = new FolderScanProvider([root])
    let scope: 'all' | 'folders' = 'folders'
    const s = new FileSearch(() => (scope === 'folders' ? [scan] : [spot, scan]), makeLogger().module('file'))
    expect((await s.search('보고서', 10)).map((f) => f.path)).toEqual([join(root, '보고서.txt')])
    expect([asked, s.active()]).toEqual([0, 'scan'])
    scope = 'all'
    expect(s.active()).toBe('spotlight')
  })

  it('폴더 하나 안에서만 찾는다: 이름이 없어도 그 폴더의 파일, 다른 폴더의 같은 이름은 빼고, OS 검색 도구는 묻지 않는다', async () => {
    const root = tmp()
    mkdirSync(join(root, '가'))
    mkdirSync(join(root, '가나'))
    writeFileSync(join(root, '가', '보고서.txt'), 'x')
    writeFileSync(join(root, '가나', '보고서.txt'), 'x')
    let asked = 0
    const spot = new SpotlightProvider(async () => {
      asked++
      return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) } as never
    })
    const s = new FileSearch([spot, new FolderScanProvider([root])], makeLogger().module('file'))
    expect((await s.search('보고서', 10, { under: join(root, '가') })).map((f) => f.path)).toEqual([join(root, '가', '보고서.txt')])
    expect((await s.search('', 10, { under: join(root, '가나') })).map((f) => f.path)).toEqual([join(root, '가나', '보고서.txt')])
    expect(asked).toBe(0)
    expect(await s.search('', 10)).toEqual([])
  })

  it('앞의 도구를 쓸 수 없으면 다음 도구로 찾고, 그 사실을 기록한다', async () => {
    const root = tmp()
    writeFileSync(join(root, '견적서.txt'), 'x')
    const logger = makeLogger()
    const none: Runner = async () => {
      throw Object.assign(new Error('x'), { code: 'ENOENT' })
    }
    const s = new FileSearch([new SpotlightProvider(none), new FolderScanProvider([root])], logger.module('file'))
    expect((await s.search('견적', 10)).map((f) => f.name)).toEqual(['견적서.txt'])
    expect(logger.query({ level: 'warn' })[0]).toMatchObject({ event: 'file.search.failed', code: 'SEARCH-0001', provider: 'spotlight' })
    // 한 번 못 쓴 도구는 한동안 건너뛰어, 찾을 때마다 다시 띄우거나 경고를 쌓지 않는다
    let tried = 0
    const counting = new FileSearch([new SpotlightProvider(async () => { tried++; throw Object.assign(new Error('x'), { code: 'ENOENT' }) }), new FolderScanProvider([root])], logger.module('file'))
    const warned = logger.query({ level: 'warn' }).length
    for (let i = 0; i < 3; i++) expect((await counting.search('견적', 10)).map((f) => f.name)).toEqual(['견적서.txt'])
    expect([tried, logger.query({ level: 'warn' }).length - warned]).toEqual([1, 1])
    // 화면이 알리는 "찾는 곳"도 그때부터 폴더 훑기다(쓸 수 있을 때는 앞의 도구)
    expect([s.active(), new FileSearch([new SpotlightProvider(none), new FolderScanProvider([root])], logger.module('file')).active()]).toEqual(['scan', 'spotlight'])
    // 훑을 폴더도 열 수 없으면 실패를 알린다
    const broken = new FileSearch([new FolderScanProvider([join(root, '없는 폴더')])], logger.module('file'))
    await expect(broken.search('견적', 10)).rejects.toMatchObject({ code: 'SEARCH-0001', context: { provider: 'scan' } })
  })
})

describe('파일 검색 명령', () => {
  it('이름이 잘 맞는 것, 최근에 고친 것 순으로 돌려준다. 경로 대신 ID와 ~로 줄인 폴더를 준다', async () => {
    const t = setup({ files: { '업무/보고서.pdf': 'a', '업무/주간 보고서 초안.docx': 'b', '.숨김/보고서.txt': 'c', '사진.png': 'd' } })
    const hits = await t.find('보고서')
    expect(hits.map((h) => h.name)).toEqual(['보고서.pdf', '주간 보고서 초안.docx'])
    expect(hits[0]).toMatchObject({ dir: home('업무'), kind: 'pdf', size: 1, link: `krillspace://file/${hits[0].id}` })
    expect(JSON.stringify(hits)).not.toContain(t.root)
    expect((await t.find('ext:png'))[0]).toMatchObject({ name: '사진.png', kind: 'image' })
    expect(await t.find('업무')).toMatchObject([{ name: '업무', kind: 'folder' }])
  })

  it('MD 파일의 상대 링크(file.relative)는 그 파일의 폴더 기준으로 찾고, 노트 폴더의 노트면 노트 ID를 준다(file.noteOf도). 없으면 SEARCH-0004', async () => {
    const t = setup({ files: { '업무/안내.md': '[다음](다음%20문서.md)', '업무/다음 문서.md': 'b', '노트/회의.md': 'c' }, noteAt: (p) => (p.endsWith(`${sep}노트${sep}회의.md`) ? 'n1' : undefined) })
    const from = (await t.find('안내'))[0]!
    const next = await t.run<{ id: string; name: string; note?: string }>('file.relative', { from: from.id, href: '다음%20문서.md#제목' })
    expect(next).toEqual({ id: expect.any(String), name: '다음 문서.md' })
    expect((await t.run<{ note?: string }>('file.relative', { from: from.id, href: '../노트/회의.md' })).note).toBe('n1')
    await expect(t.run('file.relative', { from: from.id, href: '없음.md' })).rejects.toMatchObject({ code: 'SEARCH-0004' })
    await expect(t.run('file.relative', { from: from.id, href: 'https://x.com/a.md' })).rejects.toMatchObject({ code: 'SEARCH-0004' })
    expect(await t.run('file.noteOf', { id: from.id })).toEqual({})
    await expect(t.run('file.relative', { from: from.id, href: 'a.md' }, { opId: 'op', source: 'ai' } as never)).rejects.toMatchObject({ code: 'CORE-0011' })
  })

  it('통합 검색에 파일이 함께 나온다. 파일 검색이 실패해도 다른 결과는 나온다', async () => {
    const t = setup({ files: { '회의 자료.pdf': 'a' } })
    t.search.registerProvider({ id: 'note', search: () => [{ provider: 'note', link: 'krillspace://note/n1', title: '회의 노트', score: 90 }] })
    const all = await t.search.search('회의')
    expect(all.map((h) => [h.provider, h.title])).toEqual([
      ['note', '회의 노트'],
      ['file', '회의 자료.pdf'],
    ])
    rmSync(t.root, { recursive: true })
    expect((await t.search.search('회의')).map((h) => h.provider)).toEqual(['note'])
  })

  it('SEARCH-0004 모르는 파일 ID. 경로를 인자로 받는 명령은 없다', async () => {
    const t = setup({ files: { 'a.txt': 'x' } })
    await expect(t.run('file.preview', { id: 'f0123456789abcdef' })).rejects.toEqual(code('SEARCH-0004'))
    await expect(t.run('file.preview', { id: join(t.root, 'a.txt') })).rejects.toEqual(code('CORE-0002'))
    await expect(t.run('file.open', { id: '../../etc/passwd' })).rejects.toEqual(code('CORE-0002'))
  })

  it('file.bytes: 조각으로 읽고, 화면(과 폰)에서만 부른다. 폴더는 거절한다', async () => {
    const t = setup({ files: { '자료/큰 파일.bin': '0123456789' } })
    const [h] = await t.find('큰 파일')
    const read = (offset: number, limit: number) => t.run<{ data: string; total: number; mtime: number }>('file.bytes', { id: h.id, offset, limit })
    const text = (r: { data: string }) => Buffer.from(r.data, 'base64').toString()
    expect(text(await read(0, 4))).toBe('0123')
    expect(await read(8, 4)).toMatchObject({ data: Buffer.from('89').toString('base64'), total: 10, mtime: h.mtime })
    expect(text(await read(50, 4))).toBe('')
    await expect(t.run('file.bytes', { id: h.id, offset: 0, limit: 1 }, { opId: 'op-ai', source: 'ai' })).rejects.toEqual(code('CORE-0011'))
    const dir = (await t.run<FileHit[]>('file.search', { query: '자료 folder:' }))[0]
    if (dir) await expect(t.run('file.bytes', { id: dir.id, offset: 0, limit: 1 })).rejects.toEqual(code('PREVIEW-0002'))
  })

  it('미리보기, 열기, 작은 그림은 화면에서만 부를 수 있다', async () => {
    const t = setup({ files: { 'a.txt': 'x' } })
    const [h] = await t.find('a.txt')
    for (const id of ['file.preview', 'file.open', 'file.reveal', 'file.quickLook', 'file.thumbnail'])
      await expect(t.run(id, { id: h.id }, { opId: 'op-ai', source: 'ai' })).rejects.toEqual(code('CORE-0011'))
    expect(t.opened).toEqual([])
  })
})

describe('파일 링크', () => {
  it('링크하면 다시 켜도 남고, 노트 본문에는 경로가 들어가지 않는다', async () => {
    const t = setup({ files: { '설계 [최종].pdf': 'pdf-body' } })
    const [h] = await t.find('설계')
    const { link, markdown } = await t.run<{ link: string; markdown: string }>('file.link', { id: h.id })
    expect(markdown).toBe(`[설계 \\[최종\\].pdf](${link})`)
    expect(markdown).not.toContain(t.root)
    expect(t.links.resolve(link)).toMatchObject({ exists: true, title: '설계 [최종].pdf' })
    const saved = JSON.parse(readFileSync(join(t.state, 'files.json'), 'utf8')) as FilesFile
    expect(saved.files).toMatchObject([{ id: h.id, size: 8 }])
    // 다시 켠 것처럼 등록부를 새로 읽는다
    const log = t.logger.module('file')
    const again = new FileRegistry(new JsonFile<FilesFile>(join(t.state, 'files.json'), () => ({ v: 1, files: [] }), log), log)
    expect(again.nameOf(h.id)).toBe('설계 [최종].pdf')
  })

  it('검색만 한 파일의 ID는 남기지 않는다. 노트에 링크가 들어오면 남긴다', async () => {
    const t = setup({ files: { 'a.txt': 'x', 'b.txt': 'y' } })
    const [a, b] = await t.find('ext:txt')
    expect(t.registry.isKept(a.id)).toBe(false)
    keepLinkedFiles(t.registry, `본문 ${a.link} 그리고 krillspace://file/f0000000000000000 krillspace://note/n1`)
    expect(t.registry.isKept(a.id)).toBe(true)
    expect(t.registry.isKept(b.id)).toBe(false)
  })

  it('링크한 파일이 옮겨지면 같은 이름과 내용으로 다시 찾는다', async () => {
    const t = setup({ files: { '받은 것/계약서.pdf': 'contract', '다른 곳/계약서.pdf': 'other-contract' } })
    const hit = (await t.find('계약서')).find((h) => h.dir === home('받은 것'))!
    await t.run('file.link', { id: hit.id })
    mkdirSync(join(t.root, '보관'))
    renameSync(join(t.root, '받은 것/계약서.pdf'), join(t.root, '보관/계약서.pdf'))
    expect(await t.run<FileHit>('file.info', { id: hit.id })).toMatchObject({ id: hit.id, dir: home('보관'), name: '계약서.pdf' })
    expect(t.logger.query({}).some((l) => l.event === 'file.relinked' && l['file'] === hit.id)).toBe(true)
    const saved = JSON.parse(readFileSync(join(t.state, 'files.json'), 'utf8')) as FilesFile
    expect(saved.files[0].path).toBe(join(t.root, '보관/계약서.pdf'))
  })

  it('SEARCH-0005 링크한 파일이 지워졌거나 내용이 다른 파일만 남음', async () => {
    const t = setup({ files: { '계약서.pdf': 'contract', '다른 곳/계약서.pdf': 'different' } })
    const hit = (await t.find('계약서')).find((h) => h.dir === '~')!
    await t.run('file.link', { id: hit.id })
    rmSync(join(t.root, '계약서.pdf'))
    await expect(t.run('file.info', { id: hit.id })).rejects.toEqual(code('SEARCH-0005'))
    expect(t.logger.query({ level: 'warn' }).some((l) => l.event === 'file.missing' && l.code === 'SEARCH-0005')).toBe(true)
  })

  it('파일을 가리키는 노트가 역참조로 나온다', async () => {
    const t = setup({ files: { '도면.png': 'png' } })
    const [h] = await t.find('도면')
    t.links.registerType({ type: 'note', resolve: () => ({ exists: true, title: '현장 노트' }) })
    t.links.setSource('krillspace://note/n1', `도면은 ${h.link} 참고`)
    const p = await t.run<FilePreview>('file.preview', { id: h.id })
    expect(p.backlinks).toMatchObject([{ link: 'krillspace://note/n1', title: '현장 노트' }])
  })
})

describe('미리보기', () => {
  it('확장자로 종류를 정한다', () => {
    expect(['a.PNG', 'b.pdf', 'c.mp4', 'd.mp3', 'e.md', 'f.json', 'g.docx', 'h.hwp', 'i.bin', 'j.html'].map((n) => kindOf(n))).toEqual([
      'image', 'pdf', 'video', 'audio', 'markdown', 'text', 'office', 'hwp', 'other', 'text',
    ])
    expect(kindOf('폴더.pdf', true)).toBe('folder')
  })

  it('글자 파일은 내용을, 그림은 토큰이 든 주소를 준다. 주소에는 경로가 없다', async () => {
    const t = setup({ files: { '메모.txt': '첫 줄\r\n둘째 줄', '그림.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]), '문서.docx': 'x' } })
    const by = Object.fromEntries((await t.find('ext:txt;png;docx')).map((h) => [h.name, h.id]))
    expect(await t.run<FilePreview>('file.preview', { id: by['메모.txt'] })).toMatchObject({ kind: 'text', text: '첫 줄\n둘째 줄', truncated: false, encoding: 'utf-8' })
    const img = await t.run<FilePreview>('file.preview', { id: by['그림.png'] })
    expect(img.url).toMatch(/^krillspace-file:\/\/[0-9a-f]{32}\/file\.png$/)
    expect(img.text).toBeUndefined()
    // 문서는 뷰어가 받아 갈 주소와 뷰어 종류를 준다
    const docx = await t.run<FilePreview>('file.preview', { id: by['문서.docx'] })
    expect(docx).toMatchObject({ kind: 'office', doc: 'docx' })
    expect(docx.url).toMatch(/^krillspace-file:\/\/[0-9a-f]{32}\/file\.docx$/)
  })

  it('옛 한글 인코딩(EUC-KR)과 큰 파일의 앞부분', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'old.txt'), Buffer.from([0xc7, 0xd1, 0xb1, 0xdb])) // "한글"의 EUC-KR
    expect(readTextPreview(join(dir, 'old.txt'), 'f1')).toMatchObject({ text: '한글', encoding: 'euc-kr' })
    writeFileSync(join(dir, 'big.log'), '가'.repeat(MAX_TEXT_BYTES / 3 + 10))
    const big = readTextPreview(join(dir, 'big.log'), 'f2')
    expect(big).toMatchObject({ truncated: true, encoding: 'utf-8' })
    expect(Buffer.byteLength(big.text)).toBeLessThanOrEqual(MAX_TEXT_BYTES + 3)
  })

  it('AI용 글자 읽기(file.text): 글자 파일은 내용을 주고, 다른 종류는 PREVIEW-0008', async () => {
    const t = setup({ files: { '회의 메모.txt': '안건 하나\n안건 둘\n', '도면.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]), '깨짐.txt': Buffer.from([1, 2, 0, 3]) } })
    const by = Object.fromEntries((await t.find('ext:txt;png')).map((h) => [h.name, h.id]))
    expect(await t.run('file.text', { id: by['회의 메모.txt'] })).toMatchObject({ id: by['회의 메모.txt'], name: '회의 메모.txt', text: '안건 하나\n안건 둘\n', truncated: false })
    await expect(t.run('file.text', { id: by['도면.png'] })).rejects.toEqual(code('PREVIEW-0008'))
    await expect(t.run('file.text', { id: by['깨짐.txt'] })).rejects.toEqual(code('PREVIEW-0003'))
    await expect(t.run('file.text', { id: 'f0000000000000000' })).rejects.toEqual(code('SEARCH-0004'))
    const failed = t.logger.query({ event: 'preview.failed' })
    expect(failed.map((l) => [l.code, l['ext']])).toEqual(expect.arrayContaining([['PREVIEW-0008', 'png'], ['PREVIEW-0003', 'txt']]))
    expect(JSON.stringify(failed)).not.toContain('도면')
  })

  it('PREVIEW-0003 글자가 아닌 내용, PREVIEW-0002 읽을 수 없는 파일', async () => {
    const t = setup({ files: { '이름만.txt': Buffer.from([1, 2, 0, 3]), '잠김.txt': 'x' } })
    const by = Object.fromEntries((await t.find('ext:txt')).map((h) => [h.name, h.id]))
    await expect(t.run('file.preview', { id: by['이름만.txt'] })).rejects.toEqual(code('PREVIEW-0003'))
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      chmodSync(join(t.root, '잠김.txt'), 0o000)
      try {
        await expect(t.run('file.preview', { id: by['잠김.txt'] })).rejects.toMatchObject({ code: 'PREVIEW-0002', context: { sysCode: 'EACCES' } })
      } finally {
        chmodSync(join(t.root, '잠김.txt'), 0o644)
      }
      expect(t.logger.query({ level: 'warn' }).some((l) => l.event === 'preview.failed' && l.code === 'PREVIEW-0002')).toBe(true)
    }
  })

  it('미리보기 주소: 준 파일만 내보내고, 범위 요청을 받는다', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'v.mp4'), '0123456789')
    const s = new PreviewServer()
    const url = s.grant(join(dir, 'v.mp4'), 'v.mp4')!
    const read = async (range: string | null) => {
      const r = s.serve(url, range)
      const chunks: Buffer[] = []
      if (r.body) for await (const c of r.body) chunks.push(c as Buffer)
      return { status: r.status, headers: r.headers, body: Buffer.concat(chunks).toString() }
    }
    expect(await read(null)).toMatchObject({ status: 200, body: '0123456789', headers: { 'Content-Type': 'video/mp4', 'X-Content-Type-Options': 'nosniff' } })
    expect(await read('bytes=2-5')).toMatchObject({ status: 206, body: '2345', headers: { 'Content-Range': 'bytes 2-5/10' } })
    expect(await read('bytes=7-')).toMatchObject({ status: 206, body: '789' })
    expect(await read('bytes=-3')).toMatchObject({ status: 206, body: '789' })
    expect(await read('bytes=50-')).toMatchObject({ status: 416 })
    // 종류를 모르는 파일은 주소를 만들지 않는다. HTML도 주소로 내보내지 않는다(글자로만 보여 준다)
    expect(s.grant(join(dir, 'x.html'), 'x.html')).toBeUndefined()
    expect(s.grant(join(dir, 'x.exe'), 'x.exe')).toBeUndefined()
  })

  it('PREVIEW-0001 모르는 토큰, PREVIEW-0002 그 사이 지워진 파일', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'a.png'), 'x')
    const s = new PreviewServer()
    const url = s.grant(join(dir, 'a.png'), 'a.png')!
    expect(() => s.serve('krillspace-file://' + '0'.repeat(32) + '/file.png', null)).toThrowError(code('PREVIEW-0001'))
    // 경로 부분은 쓰지 않는다. 토큰이 가리키는 파일만 나온다
    const odd = s.serve(url.replace(/\/file\.png$/, '/../../etc/passwd'), null)
    expect(odd).toMatchObject({ status: 200, headers: { 'Content-Type': 'image/png', 'Content-Length': '1' } })
    for await (const chunk of odd.body!) expect((chunk as Buffer).toString()).toBe('x')
    expect(() => s.serve('엉뚱한 주소', null)).toThrowError(code('PREVIEW-0001'))
    rmSync(join(dir, 'a.png'))
    expect(() => s.serve(url, null)).toThrowError(code('PREVIEW-0002'))
  })

  it('PREVIEW-0004 열 프로그램이 없음, PREVIEW-0005 macOS가 아닌 곳의 훑어보기', async () => {
    const t = setup({ files: { 'a.xyz': 'x' }, platform: 'win32', open: async () => 'No application' })
    const [h] = await t.find('a.xyz')
    await expect(t.run('file.open', { id: h.id })).rejects.toMatchObject({ code: 'PREVIEW-0004', context: { ext: 'xyz' } })
    await expect(t.run('file.quickLook', { id: h.id })).rejects.toEqual(code('PREVIEW-0005'))
    const mac = setup({ files: { 'a.xyz': 'x' } })
    const [m] = await mac.find('a.xyz')
    await mac.run('file.quickLook', { id: m.id })
    await mac.run('file.open', { id: m.id })
    expect(mac.looked).toEqual([join(mac.root, 'a.xyz')])
    expect(mac.opened).toEqual([join(mac.root, 'a.xyz')])
  })
})

describe('노트의 그림', () => {
  it('링크한 그림 파일과 노트 폴더 안의 그림에 미리보기 주소를 준다. 같은 파일은 같은 주소', async () => {
    const t = setup({
      files: { '도면.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]), '메모.txt': 'x', 'notes/img/a.png': 'png' },
      noteAsset: (note, src) => (note === 'n1' && src === 'img/a.png' ? { path: join(t.root, 'notes', 'img', 'a.png') } : { problem: src.includes('..') ? 'outside' : 'missing' }),
    })
    const by = Object.fromEntries((await t.find('ext:png;txt')).map((h) => [h.name, h.id]))
    const { link, markdown } = await t.run<{ link: string; markdown: string }>('file.link', { id: by['도면.png'] })
    // 그림은 노트에 바로 보이게 ![]로 넣는다
    expect(markdown).toBe(`![도면.png](${link})`)
    const a = await t.run<{ url?: string }>('file.embed', { src: link })
    expect(a.url).toMatch(/^krillspace-file:\/\/[0-9a-f]{32}\/file\.png$/)
    expect(await t.run('file.embed', { src: link })).toEqual(a)
    expect(await t.run('file.embed', { note: 'n1', src: 'img/a.png' })).toMatchObject({ url: expect.stringMatching(/^krillspace-file:/) })
    const txt = (await t.run<{ link: string }>('file.link', { id: by['메모.txt'] })).link
    expect(await t.run('file.embed', { src: txt })).toEqual({ problem: 'type' })
    expect(await t.run('file.embed', { src: 'https://example.com/a.png' })).toEqual({ problem: 'remote' })
    expect(await t.run('file.embed', { note: 'n1', src: '../밖.png' })).toEqual({ problem: 'outside' })
    expect(await t.run('file.embed', { note: 'n1', src: 'img/없음.png' })).toEqual({ problem: 'missing' })
    expect(await t.run('file.embed', { src: 'img/a.png' })).toEqual({ problem: 'outside' })
    expect(await t.run('file.embed', { src: 'krillspace://file/f0000000000000000' })).toEqual({ problem: 'missing' })
    // 미리보기 주소를 주므로 화면에서만
    await expect(t.run('file.embed', { src: link }, { opId: 'op-ai', source: 'ai' })).rejects.toEqual(code('CORE-0011'))
  })
})

describe('문서 미리보기', () => {
  const read = async (body: NodeJS.ReadableStream) => {
    const chunks: Buffer[] = []
    for await (const c of body) chunks.push(c as Buffer)
    return Buffer.concat(chunks).toString()
  }

  it('확장자로 뷰어 종류를 정한다. 옛 형식(doc, ppt)은 뷰어가 없다', () => {
    expect(['a.docx', 'b.XLSX', 'c.xls', 'd.pptx', 'e.hwp', 'f.hwpx', 'g.doc', 'h.ppt', 'i.pdf'].map((n) => docOf(n))).toEqual(['docx', 'sheet', 'sheet', 'pptx', 'hwp', 'hwp', undefined, undefined, undefined])
  })

  it('옛 형식과 너무 큰 문서는 주소를 주지 않는다', async () => {
    const t = setup({ files: { '옛.doc': 'x', '큰.xlsx': 'x', '한글.hwp': 'x' } })
    truncateSync(join(t.root, '큰.xlsx'), MAX_DOC_BYTES + 1) // 내용 없이 크기만 키운다
    const by = Object.fromEntries((await t.find('ext:doc;xlsx;hwp')).map((h) => [h.name, h.id]))
    const old = await t.run<FilePreview>('file.preview', { id: by['옛.doc'] })
    expect([old.kind, old.doc, old.url, old.skipped]).toEqual(['office', undefined, undefined, undefined])
    const big = await t.run<FilePreview>('file.preview', { id: by['큰.xlsx'] })
    expect([big.kind, big.doc, big.url, big.skipped]).toEqual(['office', undefined, undefined, 'size'])
    expect(await t.run<FilePreview>('file.preview', { id: by['한글.hwp'] })).toMatchObject({ kind: 'hwp', doc: 'hwp' })
  })

  it('문서의 바이트는 격리된 뷰어가 받아 갈 수 있게 내보낸다. 그림 같은 다른 종류에는 그 머리글이 없다', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'a.docx'), 'x')
    writeFileSync(join(dir, 'a.png'), 'x')
    const s = new PreviewServer()
    const doc = s.serve(s.grant(join(dir, 'a.docx'), 'a.docx')!, null)
    const img = s.serve(s.grant(join(dir, 'a.png'), 'a.png')!, null)
    expect(doc.headers['Access-Control-Allow-Origin']).toBe('*')
    expect(img.headers['Access-Control-Allow-Origin']).toBeUndefined()
    expect([await read(doc.body!), await read(img.body!)]).toEqual(['x', 'x'])
  })

  it('PREVIEW-0006 뷰어가 알린 실패를 단계와 함께 기록한다. 화면에서만 부를 수 있다', async () => {
    const t = setup({ files: { '깨진.docx': 'x' } })
    const [h] = await t.find('깨진')
    expect(await t.run('file.previewFailed', { id: h.id, stage: 'parse' })).toMatchObject({ code: 'PREVIEW-0006' })
    expect(t.logger.query({ level: 'warn' })).toMatchObject([{ event: 'preview.failed', code: 'PREVIEW-0006', file: h.id, ext: 'docx', stage: 'parse' }])
    await expect(t.run('file.previewFailed', { id: h.id, stage: '<script>' })).rejects.toEqual(code('CORE-0002'))
    await expect(t.run('file.previewFailed', { id: h.id, stage: 'parse' }, { opId: 'op-ai', source: 'ai' })).rejects.toEqual(code('CORE-0011'))
  })

  it('뷰어 화면 파일: 뷰어 폴더 안의 파일만 내보내고, 화면에는 바깥 요청을 막는 CSP를 붙인다', async () => {
    const dir = tmp()
    mkdirSync(join(dir, 'viewer/assets'), { recursive: true })
    writeFileSync(join(dir, 'viewer/index.html'), '<html></html>')
    writeFileSync(join(dir, 'viewer/assets/a.js'), 'export {}')
    writeFileSync(join(dir, 'viewer/assets/a.wasm'), 'w')
    writeFileSync(join(dir, 'secret.js'), 'secret')
    const v = new ViewerAssets(join(dir, 'viewer'))
    const html = v.serve('krillspace-viewer://app/index.html')
    expect(html.headers).toMatchObject({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': VIEWER_CSP, 'Access-Control-Allow-Origin': '*' })
    expect(await read(html.body)).toBe('<html></html>')
    const js = v.serve('krillspace-viewer://app/assets/a.js?x=1#y')
    expect(js.headers['Content-Type']).toBe('text/javascript; charset=utf-8')
    expect(js.headers['Content-Security-Policy']).toBeUndefined()
    expect(await read(js.body)).toBe('export {}')
    const wasm = v.serve('krillspace-viewer://app/assets/a.wasm')
    expect(wasm.headers['Content-Type']).toBe('application/wasm')
    expect(await read(wasm.body)).toBe('w')
    // 뷰어가 할 수 있는 요청은 자기 파일과 미리보기 주소뿐이다
    expect(VIEWER_CSP).toContain("default-src 'none'")
    expect(VIEWER_CSP).toContain('connect-src krillspace-viewer: krillspace-file:')
    expect(VIEWER_CSP).not.toMatch(/https?:|\*|'unsafe-eval'|'unsafe-inline'.*script/)
  })

  it('PREVIEW-0007 뷰어 폴더 밖, 내보내지 않는 종류, 없는 파일', () => {
    const dir = tmp()
    mkdirSync(join(dir, 'viewer'))
    writeFileSync(join(dir, 'viewer/index.html'), 'x')
    writeFileSync(join(dir, 'viewer/notes.txt'), 'x')
    writeFileSync(join(dir, 'secret.js'), 'secret')
    const v = new ViewerAssets(join(dir, 'viewer'))
    for (const url of [
      'krillspace-viewer://app/../secret.js',
      'krillspace-viewer://app/%2e%2e%2fsecret.js',
      'krillspace-viewer://app/..%5csecret.js',
      'krillspace-viewer://other/index.html',
      'krillspace-viewer://app/notes.txt',
      'krillspace-viewer://app/assets/none.js',
      'krillspace-viewer://app/',
      '엉뚱한 주소',
    ])
      expect(() => v.serve(url), url).toThrowError(code('PREVIEW-0007'))
    // 빌드하지 않아 뷰어 폴더가 없을 때
    expect(() => new ViewerAssets(join(dir, '없음')).serve('krillspace-viewer://app/index.html')).toThrowError(expect.objectContaining({ code: 'PREVIEW-0007', context: { asset: 'index.html', sysCode: 'ENOENT' } }))
  })
})

describe('로그', () => {
  it('파일 이름, 경로, 검색어를 남기지 않는다', async () => {
    const t = setup({ files: { '비밀 인사 자료.txt': '내용' } })
    const [h] = await t.find('비밀 인사')
    await t.run('file.link', { id: h.id })
    await t.run('file.preview', { id: h.id })
    await t.run('file.open', { id: h.id })
    rmSync(join(t.root, '비밀 인사 자료.txt'))
    await t.run('file.info', { id: h.id }).catch(() => undefined)
    const raw = JSON.stringify(t.logger.query({ limit: 500 }))
    for (const secret of ['비밀', '인사', t.root]) expect(raw).not.toContain(secret)
    expect(raw).toContain(h.id)
  })
})

