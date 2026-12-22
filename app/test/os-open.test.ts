import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { filesFromArgv, OsOpenQueue } from '../src/main/core/osOpen'

describe('연결 프로그램으로 연 파일', () => {
  const dir = mkdtempSync(join(tmpdir(), 'krillspace-osopen-'))
  const md = join(dir, '메모.md')
  writeFileSync(md, '# x')
  mkdirSync(join(dir, 'folder'))
  const exe = join(dir, 'Krillspace.exe')
  writeFileSync(exe, '')

  it('실행 인자에서 있는 파일의 절대 경로만 고른다(실행 파일·옵션·폴더·상대 경로·없는 파일은 뺀다)', () => {
    expect(filesFromArgv([exe, '--allow-file-access-from-files', md, join(dir, 'folder'), 'rel.md', join(dir, 'none.md'), exe], true, exe)).toEqual([md])
    // 개발 중에는 앞의 두 개(electron, 스크립트)를 건넌다
    expect(filesFromArgv(['electron', md], false)).toEqual([])
    expect(filesFromArgv(['electron', '.', md], false)).toEqual([md])
  })

  it('열 곳이 정해지기 전에 온 경로는 모아 두었다가 차례대로 열고, 그 뒤로는 바로 연다', () => {
    const q = new OsOpenQueue()
    const got: string[] = []
    q.push(['a', 'b'])
    expect(got).toEqual([])
    q.ready((p) => got.push(p))
    expect(got).toEqual(['a', 'b'])
    q.push(['c'])
    expect(got).toEqual(['a', 'b', 'c'])
  })
})
