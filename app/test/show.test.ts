import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CommandRegistry } from '../src/main/core/commands'
import { findBySuffix, registerShow, type ShowRequest } from '../src/main/core/show'
import type { AgentShow } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { smallScale } from '../src/shared/shows'
import { findTermLinks, hrefPath, joinLines, pathContinues, wholePath } from '../src/shared/termlinks'
import { lastOsc7, winFolder } from '../src/main/term/manager'
import { linkShell, writeLink } from '../src/main/mcp/link'
import { makeLogger } from './helpers'

const texts = (line: string) => findTermLinks(line).map((h) => `${h.kind}:${h.text}`)

describe('터미널 글 속 링크 찾기', () => {
  it('미리 볼 수 있는 확장자로 끝나는 경로와 앱 링크를 잡는다', () => {
    expect(texts('report.md를 만들었습니다.')).toEqual(['path:report.md'])
    expect(texts('Saved to ./out/chart.png.')).toEqual(['path:./out/chart.png'])
    expect(texts('~/Desktop/보고서.pdf')).toEqual(['path:~/Desktop/보고서.pdf'])
    expect(texts('C:\\Users\\me\\a.docx done')).toEqual(['path:C:\\Users\\me\\a.docx'])
    expect(texts('(see /tmp/a.html)')).toEqual(['path:/tmp/a.html'])
    expect(texts('file "out/x y.png"')).toEqual(['path:out/x y.png'])
    expect(texts('[a](docs/a.md) krillspace://note/abc123')).toEqual(['path:docs/a.md', 'app:krillspace://note/abc123'])
  })

  it('버전·주소·확장자 없는 글은 잡지 않는다', () => {
    expect(texts('v0.1.2 e2e-42 node_modules')).toEqual([])
    expect(texts('see https://x.com/a/b.md now')).toEqual([])
  })

  it('위치는 글 안의 위치다', () => {
    const [h] = findTermLinks('ab ./c.md')
    expect(h).toMatchObject({ start: 3, end: 9 })
  })

  it('코드 글씨 전체가 경로 하나일 때만 경로로 본다(줄 번호는 뗀다)', () => {
    expect(wholePath('tasks/DOCS-20261222/docs-build/spec-pda-maui.md')).toBe('tasks/DOCS-20261222/docs-build/spec-pda-maui.md')
    expect(wholePath('docs/a.md:42')).toBe('docs/a.md')
    expect(wholePath('src/x.ts:10-20')).toBe('src/x.ts')
    expect(wholePath('/Users/x/My Docs/회의 메모.md')).toBe('/Users/x/My Docs/회의 메모.md')
    for (const s of ['cat a.md', 'npm run build', 'a.md b.md', 'v0.1.2', '']) expect(wholePath(s)).toBeNull()
  })

  it('[이름](주소)의 주소: 웹·메일·# 은 아니고, file:// 과 %인코딩은 푼다', () => {
    expect(hrefPath('docs/spec.md')).toBe('docs/spec.md')
    expect(hrefPath('docs/spec.md#L3')).toBe('docs/spec.md')
    expect(hrefPath('file:///Users/x/a%20b.md')).toBe('/Users/x/a b.md')
    for (const s of ['https://x.com/a.md', 'mailto:a@b.md', '#top', 'krillspace://note/abc']) expect(hrefPath(s)).toBeNull()
  })
})

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'krill-show-'))
  const work = join(root, 'work')
  const notes = join(root, 'notes')
  const other = join(root, 'other')
  for (const d of [work, join(work, 'out'), notes, other]) mkdirSync(d, { recursive: true })
  writeFileSync(join(work, 'out', 'chart.png'), 'x')
  writeFileSync(join(notes, 'a.md'), '# a')
  writeFileSync(join(other, 'secret.md'), 's')
  symlinkSync(join(other, 'secret.md'), join(work, 'link.md'))
  const shown: ShowRequest[] = []
  const kept: { term: string; items: AgentShow[] }[] = []
  const ids = new Map<string, string>()
  const commands = new CommandRegistry(makeLogger())
  registerShow(commands, {
    foldersOf: (term) => (term === 't1' || term?.startsWith('agent-') ? [join(work, 'out'), work] : []),
    noteRoots: () => [notes],
    fileId: (p) => {
      if (!ids.has(p)) ids.set(p, `f${String(ids.size).padStart(16, '0')}`)
      return ids.get(p)!
    },
    show: (r) => shown.push(r),
    keep: (term, items) => (term === 'agent-chat' ? (kept.push({ term, items }), true) : false),
    titleOf: () => '링크의 제목',
    log: makeLogger().module('ui'),
  })
  const ai = (args: unknown, term = 't1') => commands.execute('ui.show', args, { opId: 'o', source: 'ai', term })
  const ui = (args: unknown) => commands.execute('ui.openPath', args, { opId: 'o', source: 'ui' })
  return { work, notes, other, shown, kept, ids, commands, ai, ui }
}

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p
    return 'ok'
  } catch (e) {
    return e instanceof AppError ? e.code : String(e)
  }
}

describe('AI가 보여 주기(ui.show)', () => {
  it('작업 폴더 기준의 상대 경로 파일을 파일 링크로 띄운다', async () => {
    const t = setup()
    expect(await t.ai({ file: 'out/chart.png', title: '차트' })).toEqual({ shown: true, kind: 'file' })
    expect(t.shown).toEqual([{ kind: 'file', title: '차트', link: 'krillspace://file/f0000000000000000' }])
  })

  it('노트 폴더 안의 파일은 절대 경로로 띄울 수 있다', async () => {
    const t = setup()
    expect(await t.ai({ file: join(t.notes, 'a.md') })).toEqual({ shown: true, kind: 'file' })
  })

  it('작업 폴더와 노트 폴더 밖의 파일은 CORE-0022(바로가기로 밖을 가리켜도)', async () => {
    const t = setup()
    expect(await codeOf(t.ai({ file: join(t.other, 'secret.md') }))).toBe('CORE-0022')
    expect(await codeOf(t.ai({ file: 'link.md' }))).toBe('CORE-0022')
    expect(await codeOf(t.ai({ file: '../other/secret.md' }))).toBe('CORE-0022')
    expect(t.shown).toEqual([])
  })

  it('없는 파일·폴더는 CORE-0021, 기준 폴더를 모르는 상대 경로도', async () => {
    const t = setup()
    expect(await codeOf(t.ai({ file: 'nope.md' }))).toBe('CORE-0021')
    expect(await codeOf(t.ai({ file: 'out' }))).toBe('CORE-0021')
    expect(await codeOf(t.ai({ file: 'out/chart.png' }, 'unknown'))).toBe('CORE-0021')
  })

  it('마크다운 글과 앱 링크는 그대로 넘긴다. 하나만 받는다', async () => {
    const t = setup()
    await t.ai({ markdown: '| a | b |\n|---|---|' })
    await t.ai({ link: 'krillspace://note/n1', title: '회의' })
    expect(t.shown).toEqual([
      { kind: 'markdown', title: '', text: '| a | b |\n|---|---|' },
      { kind: 'link', title: '회의', link: 'krillspace://note/n1' },
    ])
    expect(await codeOf(t.ai({ markdown: 'a', link: 'krillspace://note/n1' }))).not.toBe('ok')
    expect(await codeOf(t.ai({}))).not.toBe('ok')
    expect(await codeOf(t.ai({ link: 'https://example.com' }))).not.toBe('ok')
  })

  it('작업 탭 대화에서 보여 준 것은 차례에 남고, 그림은 옆 칸에 또 띄우지 않는다', async () => {
    const t = setup()
    writeFileSync(join(t.work, 'b.PNG'), 'x')
    writeFileSync(join(t.work, 'memo.md'), 'x')
    expect(await t.ai({ files: ['out/chart.png', 'b.PNG', 'memo.md', './out/chart.png'] }, 'agent-chat')).toEqual({ shown: true, kind: 'file', count: 3 })
    expect(t.kept[0].items).toMatchObject([
      { kind: 'file', title: 'chart.png', image: true },
      { kind: 'file', title: 'b.PNG', image: true },
      { kind: 'file', title: 'memo.md' },
    ])
    expect(t.kept[0].items[2]).not.toHaveProperty('image')
    expect(t.shown).toMatchObject([{ kind: 'file', title: 'memo.md', work: true }])
    await t.ai({ link: 'krillspace://note/n1' }, 'agent-chat')
    expect(t.kept[1].items).toEqual([{ kind: 'link', title: '링크의 제목', link: 'krillspace://note/n1' }])
    // 대화에 남지 않는 실행(채널에서 맡긴 일)은 그림도 옆 칸에. 첫 파일이 맨 앞에 오게 거꾸로 온다
    t.shown.length = 0
    await t.ai({ files: ['out/chart.png', 'b.PNG'] }, 'agent-other')
    expect(t.shown).toMatchObject([{ title: 'b.PNG', work: true }, { title: 'chart.png', work: true }])
  })

  it('터미널에서 여러 장은 한 번에 띄우고, 하나라도 볼 수 없는 파일이면 아무것도 띄우지 않는다', async () => {
    const t = setup()
    writeFileSync(join(t.work, 'b.png'), 'x')
    await t.ai({ files: ['out/chart.png', 'b.png'], title: '아이콘' })
    expect(t.shown).toMatchObject([{ kind: 'files', title: '아이콘', items: [{ title: 'chart.png' }, { title: 'b.png' }] }])
    expect(t.kept).toEqual([])
    expect(await codeOf(t.ai({ files: ['b.png', join(t.other, 'secret.md')] }))).toBe('CORE-0022')
    expect(await codeOf(t.ai({ files: ['b.png'], file: 'b.png' }))).not.toBe('ok')
    expect(await codeOf(t.ai({ files: Array.from({ length: 25 }, () => 'b.png') }))).not.toBe('ok')
    expect(t.shown).toHaveLength(1)
  })

  it('작은 그림만 정수 배로 키운다', () => {
    expect([smallScale(32, 32, 128), smallScale(32, 16, 100), smallScale(100, 100, 128), smallScale(2000, 10, 128), smallScale(0, 0, 128)]).toEqual([4, 3, 1, 1, 1])
  })

  it('보여 주기만 하므로 AI가 승인 없이 부른다', () => {
    const t = setup()
    expect(t.commands.aiTools().find((x) => x.id === 'ui.show')).toMatchObject({ readOnly: true })
  })
})

describe('터미널 경로 열기(ui.openPath)', () => {
  it('그 터미널의 폴더 기준으로 풀어 파일 링크를 준다. 화면 전용', async () => {
    const t = setup()
    expect(await t.ui({ term: 't1', path: './out/chart.png' })).toEqual({ link: 'krillspace://file/f0000000000000000' })
    expect(await codeOf(t.ui({ term: 't1', path: 'missing.pdf' }))).toBe('CORE-0021')
    expect(t.commands.aiTools().some((x) => x.id === 'ui.openPath')).toBe(false)
    expect(await codeOf(t.commands.execute('ui.openPath', { term: 't1', path: 'out/chart.png' }, { opId: 'o', source: 'ai' }))).not.toBe('ok')
  })
})

describe('글 속의 경로가 온전하지 않을 때', () => {
  it('잘려서 뒷부분만 남았거나 다른 폴더 기준이면, 그 터미널의 폴더 아래에서 이름과 뒤쪽 마디로 찾는다', async () => {
    const t = setup()
    mkdirSync(join(t.work, 'docs', 'My Reports', '2026'), { recursive: true })
    mkdirSync(join(t.work, 'archive', '2026'), { recursive: true })
    writeFileSync(join(t.work, 'docs', 'My Reports', '2026', 'report.md'), 'new')
    writeFileSync(join(t.work, 'archive', '2026', 'report.md'), 'old')
    const real = (p: string) => [...t.ids.entries()].find(([, id]) => id === p.slice('krillspace://file/'.length))![0]
    const open = async (path: string) => real(((await t.ui({ term: 't1', path })) as { link: string }).link)
    // 폴더 이름의 띄어쓰기에서 끊겨 뒷부분만 잡힌 경로: "…/docs/My Reports/2026/report.md" → "Reports/2026/report.md"
    expect(await open('Reports/2026/report.md')).toMatch(/My Reports[\\/]2026[\\/]report\.md$/)
    // 터미널 폭에서 잘린 절대 경로의 뒷부분
    expect(await open('rchive/2026/report.md')).toMatch(/archive[\\/]2026[\\/]report\.md$/)
    // 다른 폴더 기준의 상대 경로, 없는 절대 경로도 이름으로 찾는다
    expect(await open('nowhere/chart.png')).toMatch(/out[\\/]chart\.png$/)
    expect(await open('C:\\Users\\someone\\work\\out\\chart.png')).toMatch(/out[\\/]chart\.png$/)
    // 어디에도 없는 이름은 그대로 CORE-0021
    expect(await codeOf(t.ui({ term: 't1', path: 'docs/none.pdf' }))).toBe('CORE-0021')
    // AI가 부르는 ui.show는 추측하지 않는다(정확한 경로만)
    expect(await codeOf(t.ai({ file: 'Reports/2026/report.md' }))).toBe('CORE-0021')
    expect(await findBySuffix('report.md', [t.work], { entries: 0, ms: 1500 })).toBeUndefined()
  })

  it('터미널 폭에서 두 줄로 잘린 경로를 이어서 한 경로로 잡는다', () => {
    const a = '  ⎿  Wrote 12 lines to C:\\Users\\alice\\Documents\\proj'
    const b = '     ect\\output\\report.md'
    expect(pathContinues(a, b)).toBe(true)
    const j = joinLines([a, b])
    const hit = findTermLinks(j.text).find((h) => h.kind === 'path')!
    expect(hit.text).toBe('C:\\Users\\alice\\Documents\\project\\output\\report.md')
    // 글자마다 원래 줄과 위치를 안다(밑줄을 두 줄에 걸쳐 긋는다)
    expect(j.at[hit.start]).toEqual({ line: 0, index: a.indexOf('C:') })
    expect(j.at[hit.end - 1]).toEqual({ line: 1, index: b.length - 1 })
    // 이미 끝난 경로나 경로가 아닌 글은 잇지 않는다
    expect(pathContinues('saved to out/report.md', 'Done')).toBe(false)
    expect(pathContinues('Reading the file', 'next line')).toBe(false)
    expect(pathContinues('see docs/', '')).toBe(false)
    // 터미널이 넘긴 줄은 빈칸도 그대로 잇는다
    expect(joinLines(['ab ', ' cd'], [false, true]).text).toBe('ab  cd')
  })
})

describe('셸이 알린 지금 폴더(OSC 7)', () => {
  it('마지막 알림의 경로를 읽는다. Windows 꼴과 퍼센트 부호도', () => {
    expect(lastOsc7('a\x1b]7;file://mac/Users/me/a\x07b\x1b]7;file://mac/Users/me/%EB%B3%B4%EA%B3%A0\x07')).toBe('/Users/me/보고')
    expect(lastOsc7('\x1b]7;file://localhost/C:/Users/me\x07')).toBe('C:/Users/me')
    expect(lastOsc7('\x1b]7;file://localhost/C:\\Users\\me\x1b\\C:\\Users\\me>')).toBe('C:\\Users\\me')
    expect(lastOsc7('\x1b]7;file://h/50%\x07')).toBe('/50%')
    expect(lastOsc7('\x1b]7;relative/path\x07')).toBeUndefined()
    expect(lastOsc7('no osc')).toBeUndefined()
  })

  it('윈도우의 Git Bash가 알린 폴더(/c/…)는 윈도우 경로로 바꾸고, 드라이브를 모르는 것은 쓰지 않는다', () => {
    expect(winFolder('/d/a/내 노트')).toBe('D:\\a\\내 노트')
    expect(winFolder('/c')).toBe('C:\\')
    expect(winFolder('C:/Users/me')).toBe('C:\\Users\\me')
    expect(winFolder('C:\\Users\\me')).toBe('C:\\Users\\me')
    expect(winFolder('/tmp/x')).toBeUndefined()
  })

  it('셸 시작 글이 프롬프트마다 알리게 한다(zsh·bash·fish·PowerShell·cmd)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'krill-link-'))
    const f = writeLink(dir)
    expect(readFileSync(join(f.zdotdir, '.zshrc'), 'utf8')).toContain('precmd_functions+=(__krillspace_osc7)')
    expect(readFileSync(f.bashInit, 'utf8')).toContain('PROMPT_COMMAND="__krillspace_osc7')
    expect(linkShell('fish', [], f).args.at(-1)).toContain('--on-event fish_prompt')
    expect(linkShell('pwsh.exe', [], f).args.at(-1)).toContain("']7;file://localhost/'")
    expect(linkShell('cmd.exe', [], f, { PROMPT: '$N$G' }).env['PROMPT']).toBe('$E]7;file://localhost/$P$E\\$N$G')
  })
})
