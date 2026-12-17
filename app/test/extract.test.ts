// 문서의 글 뽑기: 뷰어 쪽의 XML 글 모으기와, 메인 쪽의 일 맡기기·확인·나눠 주기
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CommandRegistry } from '../src/main/core/commands'
import { LinkRegistry } from '../src/main/core/links'
import { SearchRegistry } from '../src/main/core/search'
import { JsonFile } from '../src/main/core/store'
import { DocExtractor, type ExtractRunner, type RunResult } from '../src/main/files/extract'
import { registerFiles } from '../src/main/files/module'
import { MAX_DOC_BYTES, PreviewServer } from '../src/main/files/preview'
import { FolderScanProvider } from '../src/main/files/providers'
import { FileRegistry, type FilesFile } from '../src/main/files/registry'
import { FileSearch } from '../src/main/files/search'
import type { TextKind, FileHit } from '../src/shared/api'
import { decodeXml, docxText, joinCapped, slideNames, slideText } from '../src/viewer/doctext'
import { makeLogger, tmp } from './helpers'

const ui = { opId: 'op-x', source: 'ui' as const }
const ai = { opId: 'op-x', source: 'ai' as const }
const code = (c: string) => expect.objectContaining({ code: c })

describe('뷰어 쪽 글 모으기(doctext)', () => {
  it('Word: 문단마다 줄을 바꾸고, 탭·줄 바꿈·글자 참조를 옮긴다', () => {
    const xml =
      '<w:document><w:body><w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr><w:r><w:t>안건</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve">하나 &amp; 둘 </w:t></w:r></w:p>' +
      '<w:p/><w:p><w:r><w:t>A&lt;B</w:t><w:br/><w:t>&#xAC00;&#45;</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>셀</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'
    expect(docxText(xml)).toBe('안건\t하나 & 둘\n\nA<B\n가-\n셀')
  })

  it('PowerPoint: 슬라이드는 번호 순서로, 글 상자의 문단마다 줄을 바꾼다', () => {
    expect(slideNames(['ppt/slides/slide10.xml', 'ppt/slides/slide2.xml', 'ppt/slides/_rels/slide2.xml.rels', 'ppt/slides/slide1.xml'])).toEqual([
      'ppt/slides/slide1.xml',
      'ppt/slides/slide2.xml',
      'ppt/slides/slide10.xml',
    ])
    expect(slideText('<p:sld><a:p><a:r><a:t>제목</a:t></a:r></a:p><a:p><a:r><a:t>본문</a:t></a:r><a:br/><a:r><a:t>둘째 줄</a:t></a:r></a:p></p:sld>')).toBe('제목\n본문\n둘째 줄')
  })

  it('잘못된 글자 참조는 버리고, 한도를 넘으면 자른다', () => {
    expect(decodeXml('a&#0;b&#x110000;c&bogus;')).toBe('abc&bogus;')
    expect(joinCapped(['abc', 'def'], '\n', 5)).toEqual({ text: 'abc\nd', cut: true })
    expect(joinCapped(['abc', 'de'], '\n', 6)).toEqual({ text: 'abc\nde', cut: false })
  })
})

/** 가짜 숨은 창: 받은 요청을 적고 정해 둔 답을 준다 */
function fakeRunner(answer: (kind: TextKind, src: string) => RunResult | Promise<RunResult>) {
  const calls: { kind: TextKind; src: string; timeoutMs: number }[] = []
  let running = 0
  let most = 0
  const runner: ExtractRunner = {
    async run(kind, src, timeoutMs) {
      calls.push({ kind, src, timeoutMs })
      most = Math.max(most, ++running)
      try {
        await new Promise((r) => setTimeout(r, 5))
        return await answer(kind, src)
      } finally {
        running--
      }
    },
  }
  return { runner, calls, most: () => most }
}

function setup(answer: (kind: TextKind, src: string) => RunResult | Promise<RunResult>, files: Record<string, string | Buffer>) {
  const root = tmp()
  const state = tmp()
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), body)
  }
  const logger = makeLogger(join(state, 'logs'))
  const log = logger.module('file')
  const commands = new CommandRegistry(logger)
  const preview = new PreviewServer()
  const fake = fakeRunner(answer)
  const extractor = new DocExtractor({ runner: fake.runner, grant: (p, n) => preview.grant(p, n), log, timeoutMs: 1234 })
  registerFiles(
    {
      registry: new FileRegistry(new JsonFile<FilesFile>(join(state, 'files.json'), () => ({ v: 1, files: [] }), log), log),
      search: new FileSearch([new FolderScanProvider([root])], log),
      preview,
      extractor,
      log,
      home: root,
      platform: 'darwin',
      open: async () => '',
      reveal: () => undefined,
      quickLook: () => undefined,
      thumbnail: async () => undefined,
    },
    commands,
    new LinkRegistry(),
    new SearchRegistry(),
  )
  const run = <T>(id: string, args: unknown, ctx: { opId: string; source: 'ui' | 'ai' } = ai) => commands.execute(id, args, ctx) as Promise<T>
  const ids = async (q: string) => Object.fromEntries((await run<FileHit[]>('file.search', { query: q }, ui)).map((h) => [h.name, h.id]))
  return { root, logger, run, ids, fake }
}

interface TextResult {
  text: string
  offset: number
  total: number
  next?: number
  truncated: boolean
  format: string
  parts?: number
}

describe('AI용 문서 글 읽기(file.text)', () => {
  it('문서는 숨은 창에 맡겨 글을 받고, 같은 파일은 다시 맡기지 않는다', async () => {
    const t = setup((kind) => ({ reply: { ok: true, text: kind === 'sheet' ? '## 시트1\n이름,금액\n가,1' : '제목\n본문 '.repeat(3), parts: 2 } }), {
      '보고서.docx': 'PK-docx',
      '예산.xlsx': 'PK-xlsx',
      '안내.hwp': 'HWP',
    })
    const id = await t.ids('ext:docx;xlsx;hwp')
    const r = await t.run<TextResult>('file.text', { id: id['보고서.docx'] })
    expect(r).toMatchObject({ format: 'docx', text: '제목\n본문 제목\n본문 제목\n본문 ', offset: 0, total: 18, truncated: false, parts: 2 })
    expect(r.next).toBeUndefined()
    expect(t.fake.calls[0]).toMatchObject({ kind: 'docx', timeoutMs: 1234 })
    expect(t.fake.calls[0].src).toMatch(/^krillspace-file:\/\/[0-9a-f]{32}\/file\.docx$/)
    expect(await t.run<TextResult>('file.text', { id: id['예산.xlsx'] })).toMatchObject({ format: 'sheet', text: '## 시트1\n이름,금액\n가,1' })
    expect(await t.run<TextResult>('file.text', { id: id['안내.hwp'] })).toMatchObject({ format: 'hwp' })
    // 다시 읽으면 메모리의 것을 쓴다
    await t.run('file.text', { id: id['보고서.docx'] })
    expect(t.fake.calls.map((c) => c.kind)).toEqual(['docx', 'sheet', 'hwp'])
    const logs = t.logger.query({ event: 'file.extracted' })
    expect(logs.map((l) => [l['ext'], l['chars']]).reverse()).toEqual([
      ['docx', 18],
      ['xlsx', 16],
      ['hwp', 18],
    ])
    // 로그에 글과 파일 이름이 없다
    expect(JSON.stringify(t.logger.query({ limit: 500 }))).not.toMatch(/본문|보고서|금액/)
  })

  it('긴 글은 offset과 limit으로 나눠 주고, 글자 파일도 같다', async () => {
    const t = setup(() => ({ reply: { ok: true, text: 'abcdefghij', cut: true } }), { '긴 문서.pptx': 'PK', '메모.txt': '0123456789' })
    const id = await t.ids('ext:pptx;txt')
    expect(await t.run<TextResult>('file.text', { id: id['긴 문서.pptx'], limit: 4 })).toMatchObject({ text: 'abcd', offset: 0, total: 10, next: 4, truncated: true, format: 'pptx' })
    expect(await t.run<TextResult>('file.text', { id: id['긴 문서.pptx'], offset: 8, limit: 4 })).toMatchObject({ text: 'ij', offset: 8, total: 10 })
    expect(await t.run<TextResult>('file.text', { id: id['긴 문서.pptx'], offset: 20 })).toMatchObject({ text: '', total: 10 })
    expect(await t.run<TextResult>('file.text', { id: id['메모.txt'], offset: 3, limit: 2 })).toMatchObject({ text: '34', next: 5, total: 10, format: 'text', truncated: false })
  })

  it('한 번에 한 문서씩 맡긴다', async () => {
    const t = setup(() => ({ reply: { ok: true, text: 'x' } }), { 'a.docx': '1', 'b.docx': '2', 'c.docx': '3' })
    const id = await t.ids('ext:docx')
    await Promise.all(['a.docx', 'b.docx', 'c.docx'].map((n) => t.run('file.text', { id: id[n] })))
    expect(t.fake.calls).toHaveLength(3)
    expect(t.fake.most()).toBe(1)
  })

  it('PREVIEW-0009 창이 해석하지 못하거나, 뜨지 않거나, 죽거나, 틀린 모양으로 답함', async () => {
    const answers: RunResult[] = [
      { reply: { ok: false, stage: 'parse' } },
      { failed: 'load' },
      { failed: 'crash', reason: 'oom' },
      { reply: { ok: true, text: 'x', extra: '<script>' } },
      { reply: { ok: true, text: 'x'.repeat(5_000_001) } },
      // 창이 실패를 흉내 내도 창이 보낸 답으로만 본다
      { reply: { failed: 'crash', reason: '본문을 흘림' } },
    ]
    let i = 0
    const t = setup(() => answers[i++], Object.fromEntries(answers.map((_, j) => [`d${j}.docx`, String(j)])))
    const id = await t.ids('ext:docx')
    for (let j = 0; j < answers.length; j++) await expect(t.run('file.text', { id: id[`d${j}.docx`] })).rejects.toEqual(code('PREVIEW-0009'))
    const failed = t.logger.query({ event: 'file.extract.failed' }).reverse()
    expect(failed.map((l) => [l.code, l['stage']])).toEqual([
      ['PREVIEW-0009', 'parse'],
      ['PREVIEW-0009', 'load'],
      ['PREVIEW-0009', 'crash'],
      ['PREVIEW-0009', 'reply'],
      ['PREVIEW-0009', 'reply'],
      ['PREVIEW-0009', 'reply'],
    ])
    expect(failed[2]['reason']).toBe('oom')
    expect(JSON.stringify(failed)).not.toContain('본문')
    // 실패한 것은 기억하지 않는다: 다시 맡긴다
    i = 0
    answers[0] = { reply: { ok: true, text: '이제 됨' } }
    expect(await t.run<TextResult>('file.text', { id: id['d0.docx'] })).toMatchObject({ text: '이제 됨' })
  })

  it('PREVIEW-0010 시간 안에 답이 없음, PREVIEW-0011 너무 큰 문서, PREVIEW-0008 뽑을 수 없는 종류', async () => {
    const t = setup(() => ({ failed: 'timeout' }), { '느림.hwpx': 'x', '옛것.doc': 'x', '옛것.ppt': 'x' })
    const id = await t.ids('ext:hwpx;doc;ppt')
    await expect(t.run('file.text', { id: id['느림.hwpx'] })).rejects.toEqual(code('PREVIEW-0010'))
    expect(t.logger.query({ event: 'file.extract.failed' })[0]).toMatchObject({ code: 'PREVIEW-0010', timeoutMs: 1234, ext: 'hwpx' })
    await expect(t.run('file.text', { id: id['옛것.doc'] })).rejects.toEqual(code('PREVIEW-0008'))
    await expect(t.run('file.text', { id: id['옛것.ppt'] })).rejects.toEqual(code('PREVIEW-0008'))

    const big = setup(() => ({ reply: { ok: true, text: 'x' } }), { '큰 표.xlsx': 'x' })
    const bid = await big.ids('ext:xlsx')
    const { truncateSync } = await import('node:fs')
    truncateSync(join(big.root, '큰 표.xlsx'), MAX_DOC_BYTES + 1)
    await expect(big.run('file.text', { id: bid['큰 표.xlsx'] })).rejects.toEqual(code('PREVIEW-0011'))
    expect(big.fake.calls).toHaveLength(0)
  })
})
