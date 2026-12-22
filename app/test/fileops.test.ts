// 파일 탭의 탐색기: 폴더 보기, 복사·옮기기·이름 바꾸기·새 폴더·휴지통
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CommandRegistry } from '../src/main/core/commands'
import { JsonFile } from '../src/main/core/store'
import { checkName, freeName, registerFileOps, typedPath, type ExplorerFile } from '../src/main/files/manage'
import { OsClipboard, pathsOfPlist, pathsOfUriList, plistOf, type ClipLike } from '../src/main/files/osclip'
import { unzipSync, strFromU8 } from 'fflate'
import { pathToFileURL } from 'node:url'
import { FileRegistry, type FilesFile } from '../src/main/files/registry'
import type { ExplorerSession, FileHit, FolderView, Place } from '../src/shared/api'
import { makeLogger, tmp } from './helpers'

const ui: { opId: string; source: 'ui' | 'ai' } = { opId: 'op-fs', source: 'ui' }
const code = (c: string) => expect.objectContaining({ code: c })

function setup(osClip?: { write(paths: string[]): Promise<void>; read(): Promise<string[]> }) {
  const root = tmp()
  const state = tmp()
  mkdirSync(join(root, '가'))
  mkdirSync(join(root, '나'))
  writeFileSync(join(root, '가', '보고서.txt'), '보고')
  writeFileSync(join(root, '가', '.숨김'), 'x')
  mkdirSync(join(root, '가', '안'))
  writeFileSync(join(root, '가', '안', '속.txt'), '속')
  const logger = makeLogger(join(state, 'logs'))
  const log = logger.module('file')
  const commands = new CommandRegistry(logger)
  const registry = new FileRegistry(new JsonFile<FilesFile>(join(state, 'files.json'), () => ({ v: 1, files: [] }), log), log)
  const trashed: string[] = []
  const session = new JsonFile<ExplorerFile>(join(state, 'explorer.json'), () => ({ v: 1, active: 0, panes: [] }), log)
  registerFileOps({ registry, home: root, log, session, trash: async (p) => void trashed.push(p), places: () => [{ key: 'root0', path: root }, { key: 'home', path: join(root, '없는 곳') }], ...(osClip ? { osClip } : {}) }, commands)
  const run = <T>(id: string, args: unknown, ctx = ui) => commands.execute(id, args, ctx) as Promise<T>
  return { root, state, logger, registry, run, trashed, session, log }
}

describe('파일 탭의 탐색기', () => {
  it('처음 보일 곳은 있는 폴더만, 폴더 안은 숨김 파일을 빼고 이름 순, 경로 줄과 위 폴더가 함께 온다. AI는 부를 수 없다', async () => {
    const { run, root } = setup()
    const places = await run<Place[]>('fs.places', {})
    expect(places.map((p) => p.key)).toEqual(['root0'])
    const top = await run<FolderView>('fs.list', { id: places[0].id })
    expect(top.entries.map((e) => [e.name, e.kind])).toEqual([
      ['가', 'folder'],
      ['나', 'folder'],
    ])
    const ga = await run<FolderView>('fs.list', { id: top.entries[0].id })
    expect(ga.entries.map((e) => e.name)).toEqual(['보고서.txt', '안'])
    expect(ga.parent).toBe(places[0].id)
    expect(ga.crumbs.at(-1)).toEqual({ id: top.entries[0].id, name: '가' })
    expect(ga.path).toBe(join('~', '가'))
    expect((await run<FolderView>('fs.list', { id: top.entries[0].id, hidden: true })).entries.map((e) => e.name)).toContain('.숨김')
    await expect(run('fs.list', { id: ga.entries[0].id })).rejects.toEqual(code('FS-0001'))
    await expect(run('fs.list', { id: places[0].id }, { opId: 'op-ai', source: 'ai' })).rejects.toEqual(code('CORE-0011'))
    expect(root).toBeTruthy()
  })

  it('경로 줄에 친 경로(fs.goto): 폴더면 그 폴더로, 파일이면 든 폴더와 고를 파일. 따옴표·끝의 구분자·file:// 주소도. 상대 경로·없는 곳은 FS-0001, AI는 못 부름', async () => {
    const { run, root } = setup()
    const ga = await run<{ id: string; name: string; select?: string }>('fs.goto', { path: `  "${join(root, '가')}${process.platform === 'win32' ? '\\' : '/'}"  ` })
    expect(ga).toEqual({ id: expect.any(String), name: '가' })
    expect((await run<FolderView>('fs.list', { id: ga.id })).full).toBe(join(root, '가'))
    const file = await run<{ id: string; select?: string }>('fs.goto', { path: join(root, '가', '보고서.txt') })
    expect(file.id).toBe(ga.id)
    expect(file.select).toEqual(expect.any(String))
    const url = await run<{ id: string }>('fs.goto', { path: `file://${process.platform === 'win32' ? '/' : ''}${join(root, '가').replace(/\\/g, '/')}` })
    expect(url.id).toBe(ga.id)
    expect((await run<{ name: string }>('fs.goto', { path: '~/나' })).name).toBe('나')
    await expect(run('fs.goto', { path: '가/안' })).rejects.toEqual(code('FS-0001'))
    await expect(run('fs.goto', { path: join(root, '없음') })).rejects.toEqual(code('FS-0001'))
    await expect(run('fs.goto', { path: root }, { opId: 'op-ai', source: 'ai' })).rejects.toEqual(code('CORE-0011'))
  })

  it('typedPath: 윈도우 경로(D:\\…, D:/…, D:, \\\\서버\\공유, file:///D:/…)와 맥 경로', () => {
    const W = (x: string) => typedPath(x, 'C:\\Users\\me', 'win32')
    expect(W('D:\\UCHEFD\\source\\tasks\\REQ-20261218-01')).toBe('D:\\UCHEFD\\source\\tasks\\REQ-20261218-01')
    expect(W(' "D:\\UCHEFD\\source\\" ')).toBe('D:\\UCHEFD\\source')
    expect(W('d:/a/b/')).toBe('d:\\a\\b')
    expect(W('D:')).toBe('D:\\')
    expect(W('D:\\')).toBe('D:\\')
    expect(W('\\\\srv\\share\\x\\')).toBe('\\\\srv\\share\\x')
    expect(W('file:///D:/a%20b/c')).toBe('D:\\a b\\c')
    expect(W('~\\docs')).toBe('C:\\Users\\me\\docs')
    expect(W('relative\\x')).toBeUndefined()
    expect(W('/x')).toBeUndefined()
    const M = (x: string) => typedPath(x, '/Users/me', 'darwin')
    expect(M('/Users/me/a/')).toBe('/Users/me/a')
    expect(M("'/tmp/a b'")).toBe('/tmp/a b')
    expect(M('~')).toBe('/Users/me')
    expect(M('/')).toBe('/')
    expect(M('a/b')).toBeUndefined()
    expect(M('D:\\x')).toBeUndefined()
    expect(M('/a\nb')).toBeUndefined()
  })

  it('복사는 같은 이름을 "이름 (2)"로 피하고, 옮기면 같은 ID가 새 자리를 가리킨다(안의 파일도). 자기 안으로는 못 옮긴다', async () => {
    const { run, root, registry, logger } = setup()
    const top = await run<FolderView>('fs.list', { id: (await run<Place[]>('fs.places', {}))[0].id })
    const [ga, na] = top.entries
    const inGa = (await run<FolderView>('fs.list', { id: ga.id })).entries
    const report = inGa.find((e) => e.name === '보고서.txt')!
    const inner = inGa.find((e) => e.name === '안')!
    await run('fs.copy', { ids: [report.id], to: ga.id })
    expect(existsSync(join(root, '가', '보고서 (2).txt'))).toBe(true)
    const deep = (await run<FolderView>('fs.list', { id: inner.id })).entries[0]
    await run('fs.move', { ids: [inner.id, report.id], to: na.id })
    expect(existsSync(join(root, '나', '안', '속.txt'))).toBe(true)
    expect(existsSync(join(root, '가', '보고서.txt'))).toBe(false)
    expect(registry.get(report.id).path).toBe(join(root, '나', '보고서.txt'))
    expect(registry.get(deep.id).path).toBe(join(root, '나', '안', '속.txt'))
    await expect(run('fs.move', { ids: [na.id], to: inner.id })).rejects.toEqual(code('FS-0004'))
    await expect(run('fs.copy', { ids: [ga.id], to: ga.id })).rejects.toEqual(code('FS-0004'))
    const logs = JSON.stringify(logger.query({}))
    expect(logs).not.toContain('보고서')
  })

  it('이름 바꾸기와 새 폴더: 쓸 수 없는 이름은 FS-0002, 같은 이름은 FS-0003. 지우기는 휴지통으로만', async () => {
    const { run, root, trashed } = setup()
    const top = await run<FolderView>('fs.list', { id: (await run<Place[]>('fs.places', {}))[0].id })
    const [ga, na] = top.entries
    const report = (await run<FolderView>('fs.list', { id: ga.id })).entries[0]
    const renamed = await run<FileHit>('fs.rename', { id: report.id, name: ' 주간 보고.txt ' })
    expect([renamed.id, renamed.name, readFileSync(join(root, '가', '주간 보고.txt'), 'utf8')]).toEqual([report.id, '주간 보고.txt', '보고'])
    await expect(run('fs.rename', { id: report.id, name: '안' })).rejects.toEqual(code('FS-0003'))
    for (const bad of ['', 'a/b', '..', 'x.', 'a:b']) await expect(run('fs.rename', { id: report.id, name: bad })).rejects.toEqual(code('FS-0002'))
    const made = await run<FileHit>('fs.mkdir', { in: na.id, name: '새 폴더' })
    expect(made.kind).toBe('folder')
    await expect(run('fs.mkdir', { in: na.id, name: '새 폴더' })).rejects.toEqual(code('FS-0003'))
    await run('fs.trash', { ids: [made.id, report.id] })
    expect(trashed).toEqual([join(root, '나', '새 폴더'), join(root, '가', '주간 보고.txt')])
  })

  it('칸마다 열어 둔 폴더를 경로로 남겨, 다시 켜면 남은 폴더만 새 ID로 되살린다', async () => {
    const { run, root, state, log } = setup()
    const top = await run<FolderView>('fs.list', { id: (await run<Place[]>('fs.places', {}))[0].id })
    const [ga, na] = top.entries
    expect(await run('fs.session.load', {})).toEqual({ active: 0, panes: [] })
    await run('fs.session.save', { active: 1, panes: [{ at: 1, tabs: [top.id, ga.id] }, { at: 0, tabs: [na.id, 'f-unknown'] }] })
    const saved = JSON.parse(readFileSync(join(state, 'explorer.json'), 'utf8')) as ExplorerFile
    expect(saved.panes[1].tabs).toEqual([join(root, '나')]) // 모르는 ID는 빠진다
    rmSync(join(root, '가'), { recursive: true })
    // 다시 켠 것처럼: 새 등록부와 새 명령
    const commands = new CommandRegistry(makeLogger())
    const registry = new FileRegistry(new JsonFile<FilesFile>(join(state, 'files.json'), () => ({ v: 1, files: [] }), log), log)
    registerFileOps({ registry, home: root, log, session: new JsonFile<ExplorerFile>(join(state, 'explorer.json'), () => ({ v: 1, active: 0, panes: [] }), log), trash: async () => undefined, places: () => [] }, commands)
    const back = (await commands.execute('fs.session.load', {}, ui)) as ExplorerSession
    expect(back.active).toBe(1)
    expect(back.panes.map((p) => [p.at, p.tabs.map((x) => x.name)])).toEqual([
      [0, [top.name]],
      [0, ['나']],
    ])
    expect(registry.get(back.panes[1].tabs[0].id).path).toBe(join(root, '나'))
  })

  it('휴지통으로 보내지 못하면 FS-0006, 이름 도우미', async () => {
    const root = tmp()
    writeFileSync(join(root, 'a.txt'), 'x')
    writeFileSync(join(root, 'a (2).txt'), 'x')
    expect(await freeName(root, 'a.txt')).toBe('a (3).txt')
    expect(await freeName(root, 'b.txt')).toBe('b.txt')
    expect(checkName(' 보고 ')).toBe('보고')
    const logger = makeLogger()
    const log = logger.module('file')
    const commands = new CommandRegistry(logger)
    const registry = new FileRegistry(new JsonFile<FilesFile>(join(tmp(), 'files.json'), () => ({ v: 1, files: [] }), log), log)
    registerFileOps({ registry, home: root, log, session: new JsonFile<ExplorerFile>(join(tmp(), 'explorer.json'), () => ({ v: 1, active: 0, panes: [] }), log), trash: async () => Promise.reject(new Error('no trash')), places: () => [] }, commands)
    const fid = registry.handle(join(root, 'a.txt'))
    await expect(commands.execute('fs.trash', { ids: [fid] }, ui)).rejects.toEqual(code('FS-0006'))
    expect(logger.query({ level: 'warn' }).find((l) => l.event === 'fs.failed')).toMatchObject({ event: 'fs.failed', code: 'FS-0006', op: 'trash' })
  })

  it('Finder·탐색기와 주고받기: 복사하면 클립보드에 경로를 두고, 붙여 넣을 때 클립보드에 다른 파일이 있으면 그것을, 앱에서 복사한 그대로면 앱의 것(잘라 두기는 옮김)을', async () => {
    let board: string[] = []
    const { run, root } = setup({ write: async (ps) => void (board = ps), read: async () => board.filter((x) => existsSync(x)) })
    const top = await run<FolderView>('fs.list', { id: (await run<Place[]>('fs.places', {}))[0].id })
    const [ga, na] = top.entries
    const report = (await run<FolderView>('fs.list', { id: ga.id })).entries.find((e) => e.name === '보고서.txt')!
    await run('fs.clipCopy', { ids: [report.id] })
    expect(board).toEqual([join(root, '가', '보고서.txt')])
    // 앱에서 잘라 둔 것과 클립보드가 같으면 옮긴다
    const moved = await run<{ done: number; from: string }>('fs.paste', { to: na.id, ids: [report.id], cut: true })
    expect(moved).toMatchObject({ done: 1, from: 'app' })
    expect(existsSync(join(root, '나', '보고서.txt'))).toBe(true)
    expect(existsSync(join(root, '가', '보고서.txt'))).toBe(false)
    // 밖에서 복사한 파일(클립보드에만 있는 것)은 복사한다. 같은 이름이 있으면 "이름 (2)"
    const outside = tmp()
    writeFileSync(join(outside, '보고서.txt'), '밖')
    board = [join(outside, '보고서.txt'), join(outside, '없는 파일.txt')]
    const pasted = await run<{ done: number; from: string }>('fs.paste', { to: na.id, ids: [report.id], cut: false })
    expect(pasted).toMatchObject({ done: 1, from: 'os' })
    expect(readFileSync(join(root, '나', '보고서 (2).txt'), 'utf8')).toBe('밖')
    expect(existsSync(join(outside, '보고서.txt'))).toBe(true)
    // 둘 다 없으면 아무것도 하지 않는다
    board = []
    expect(await run('fs.paste', { to: na.id })).toMatchObject({ done: 0, from: 'none' })
    await expect(run('fs.paste', { to: na.id }, { opId: 'op-ai', source: 'ai' })).rejects.toEqual(code('CORE-0011'))
  })

  it('클립보드가 없거나 읽기에 실패하면 앱 안의 것만으로 붙여 넣는다', async () => {
    const { run, root } = setup({ write: async () => Promise.reject(new Error('busy')), read: async () => Promise.reject(new Error('busy')) })
    const top = await run<FolderView>('fs.list', { id: (await run<Place[]>('fs.places', {}))[0].id })
    const [ga, na] = top.entries
    const report = (await run<FolderView>('fs.list', { id: ga.id })).entries.find((e) => e.name === '보고서.txt')!
    expect(await run('fs.clipCopy', { ids: [report.id] })).toEqual({ ok: false })
    expect(await run('fs.paste', { to: na.id, ids: [report.id] })).toMatchObject({ done: 1, from: 'app' })
    expect(existsSync(join(root, '나', '보고서.txt'))).toBe(true)
  })

  it('압축하기: 하나면 그 이름(파일은 확장자를 떼고), 여럿이면 Archive.zip. 같은 폴더에, 폴더는 안까지 한글 이름 그대로', async () => {
    const { run, root } = setup()
    const top = await run<FolderView>('fs.list', { id: (await run<Place[]>('fs.places', {}))[0].id })
    const [ga, na] = top.entries
    const inGa = (await run<FolderView>('fs.list', { id: ga.id })).entries
    const one = await run<FileHit>('fs.zip', { ids: [inGa.find((e) => e.name === '보고서.txt')!.id] })
    expect(one.name).toBe('보고서.zip')
    expect(Object.keys(unzipSync(readFileSync(join(root, '가', '보고서.zip'))))).toEqual(['보고서.txt'])
    const folder = await run<FileHit>('fs.zip', { ids: [ga.id] })
    expect(folder.name).toBe('가.zip')
    const got = unzipSync(readFileSync(join(root, '가.zip')))
    expect(Object.keys(got).sort()).toEqual(['가/', '가/.숨김', '가/보고서.txt', '가/보고서.zip', '가/안/', '가/안/속.txt'])
    expect(strFromU8(got['가/안/속.txt'])).toBe('속')
    expect((await run<FileHit>('fs.zip', { ids: [ga.id, na.id] })).name).toBe('Archive.zip')
    expect((await run<FileHit>('fs.zip', { ids: [ga.id, na.id] })).name).toBe('Archive (2).zip')
    await expect(run('fs.zip', { ids: [ga.id] }, { opId: 'op-ai', source: 'ai' })).rejects.toEqual(code('CORE-0011'))
  })
})

describe('운영 체제 클립보드의 파일 목록', () => {
  it('맥: 경로 목록(plist)을 쓰고 읽는다. 특수 글자도 그대로, 없는 파일은 뺀다', async () => {
    const dir = tmp()
    // < > 는 윈도우 파일 이름에 쓸 수 없어 plist 글로만 본다
    expect(pathsOfPlist(plistOf(['/a & <b>.txt', '/없음']))).toEqual(['/a & <b>.txt', '/없음'])
    const a = join(dir, 'a & b.txt')
    writeFileSync(a, 'x')
    const store = new Map<string, Buffer>()
    const clip: ClipLike = { writeBuffer: (f, b) => void store.set(f, b), readBuffer: (f) => store.get(f) ?? Buffer.alloc(0), read: (f) => store.get(f)?.toString('utf8') ?? '' }
    const mac = new OsClipboard(clip, 'darwin')
    await mac.write([a, join(dir, '없음.txt')])
    expect(await mac.read()).toEqual([a])
    // 파일 하나(public.file-url)만 있을 때
    store.clear()
    store.set('public.file-url', Buffer.from(pathToFileURL(a).href))
    expect(await mac.read()).toEqual([a])
  })
  it('리눅스: text/uri-list(설명 줄과 다른 주소는 건너뛴다)', async () => {
    const dir = tmp()
    const a = join(dir, '한글 파일.txt')
    writeFileSync(a, 'x')
    expect(pathsOfUriList(`# 설명\r\n${pathToFileURL(a).href}\r\nhttps://example.com\r\n`)).toEqual([a])
    const store = new Map<string, Buffer>()
    const linux = new OsClipboard({ writeBuffer: (f, b) => void store.set(f, b), readBuffer: (f) => store.get(f) ?? Buffer.alloc(0), read: () => '' }, 'linux')
    await linux.write([a])
    expect(await linux.read()).toEqual([a])
  })
})
