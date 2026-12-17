// 파일 탭의 탐색기: 폴더 보기, 복사·옮기기·이름 바꾸기·새 폴더·휴지통
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CommandRegistry } from '../src/main/core/commands'
import { JsonFile } from '../src/main/core/store'
import { checkName, freeName, registerFileOps, type ExplorerFile } from '../src/main/files/manage'
import { FileRegistry, type FilesFile } from '../src/main/files/registry'
import type { ExplorerSession, FileHit, FolderView, Place } from '../src/shared/api'
import { makeLogger, tmp } from './helpers'

const ui: { opId: string; source: 'ui' | 'ai' } = { opId: 'op-fs', source: 'ui' }
const code = (c: string) => expect.objectContaining({ code: c })

function setup() {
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
  registerFileOps({ registry, home: root, log, session, trash: async (p) => void trashed.push(p), places: () => [{ key: 'root0', path: root }, { key: 'home', path: join(root, '없는 곳') }] }, commands)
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
})
