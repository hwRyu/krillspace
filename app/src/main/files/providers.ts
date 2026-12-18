// 파일 검색 제공자. OS의 검색 도구를 같은 인터페이스 뒤에 둔다.
//   macOS    Spotlight(mdfind 명령)
//   Windows  Everything(es.exe 명령줄 도구). Everything이 실행 중이어야 한다
//   공통     폴더 훑기. 위 도구를 쓸 수 없거나 색인되지 않는 폴더(네트워크 드라이브 등)에 쓴다
// 제공자는 절대 경로 목록만 돌려준다. 크기와 날짜, 순위는 search.ts가 붙인다.

import { spawn } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { AppError } from '../../shared/codes'
import { matchesQuery, type FileQuery } from './query'

export interface FileSearchProvider {
  id: string
  /** 조건에 맞는 경로를 max개까지. 순서는 정해져 있지 않다 */
  find(q: FileQuery, max: number, o?: FindOptions): Promise<string[]>
}

export interface FindOptions {
  /** 방금의 디스크를 봐야 함(옮긴 파일 다시 찾기). 메모리 색인을 건너뛴다 */
  fresh?: boolean
}

export interface RunResult {
  /** 종료 코드. 신호로 끝났으면 null */
  code: number | null
  stdout: Buffer
  /** max개를 채워 우리가 끝냈는가 */
  stopped: boolean
}

/** 명령을 셸 없이 실행한다. 출력이 구분자로 max개 나오면 더 기다리지 않고 끝낸다. */
export type Runner = (cmd: string, args: string[], opts: { timeoutMs: number; stopAfter?: { sep: number; count: number } }) => Promise<RunResult>

const MAX_OUTPUT = 8 * 1024 * 1024

export const runCommand: Runner = (cmd, args, opts) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    const chunks: Buffer[] = []
    let bytes = 0
    let seps = 0
    let stopped = false
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, opts.timeoutMs)
    child.stdout.on('data', (b: Buffer) => {
      chunks.push(b)
      bytes += b.length
      if (opts.stopAfter) for (const x of b) if (x === opts.stopAfter.sep) seps++
      if ((opts.stopAfter && seps >= opts.stopAfter.count) || bytes > MAX_OUTPUT) {
        stopped = true
        child.kill()
      }
    })
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut && !stopped) reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
      else resolve({ code, stdout: Buffer.concat(chunks), stopped })
    })
  })

/** 실행 실패를 오류 코드로 바꾼다 */
function fail(provider: string, e: unknown): never {
  if (e instanceof AppError) throw e
  const sysCode = (e as NodeJS.ErrnoException).code
  if (sysCode === 'ENOENT' || sysCode === 'EACCES') throw new AppError('SEARCH-0001', { provider, sysCode }, e)
  if (sysCode === 'ETIMEDOUT') throw new AppError('SEARCH-0002', { provider }, e)
  throw new AppError('SEARCH-0003', { provider, sysCode }, e)
}

// ---- macOS: Spotlight ----

/** Spotlight 질의 문자열 안의 값. 따옴표, 역슬래시, 와일드카드(*)를 글자 그대로 찾게 한다 */
const mdEscape = (s: string) => s.replace(/[\\\x22*]/g, (c) => '\\' + c) // \x22: 큰따옴표

/** 이름, 확장자, 고친 날 조건만 Spotlight에 넘긴다(받는 수에 한도가 있어, 최근 것만 찾을 때 옛것에 밀리지 않게). 경로 조건은 결과를 받은 뒤에 거른다(matchesQuery) */
export function spotlightQuery(q: FileQuery): string {
  const parts = q.terms.map((t) => `kMDItemFSName == "*${mdEscape(t)}*"cd`)
  if (q.exts.length) parts.push('(' + q.exts.map((e) => `kMDItemFSName == "*.${mdEscape(e)}"c`).join(' || ') + ')')
  // 경로만 준 검색: 이름에 그 글자가 든 것부터 좁힌다. 폴더 안의 것까지 찾으려면 폴더 훑기 제공자를 쓴다
  if (!parts.length) parts.push(...q.paths.map((p) => `kMDItemFSName == "*${mdEscape(p.split('/').filter(Boolean).pop() ?? p)}*"cd`))
  if (!parts.length) return ''
  const day = (t: number) => `$time.iso(${new Date(t).toISOString().replace(/\.\d+Z$/, 'Z')})`
  if (q.after !== undefined) parts.push(`kMDItemFSContentChangeDate >= ${day(q.after)}`)
  if (q.before !== undefined) parts.push(`kMDItemFSContentChangeDate < ${day(q.before)}`)
  return parts.join(' && ')
}

export class SpotlightProvider implements FileSearchProvider {
  readonly id = 'spotlight'
  constructor(
    private readonly run: Runner = runCommand,
    private readonly timeoutMs = 5000,
  ) {}

  async find(q: FileQuery, max: number): Promise<string[]> {
    const query = spotlightQuery(q)
    if (!query) return []
    let r: RunResult
    try {
      // -0: 경로를 NUL로 구분해 내보낸다(경로에 줄바꿈이 들어갈 수 있다)
      // under: 그 폴더 안에서만(-onlyin)
      r = await this.run('/usr/bin/mdfind', ['-0', ...(q.under ? ['-onlyin', q.under] : []), query], { timeoutMs: this.timeoutMs, stopAfter: { sep: 0, count: max } })
    } catch (e) {
      fail(this.id, e)
    }
    if (r.code !== 0 && !r.stopped) throw new AppError('SEARCH-0003', { provider: this.id, exitCode: r.code })
    return r.stdout.toString('utf8').split('\0').filter(Boolean).slice(0, max)
  }
}

// ---- Windows: Everything ----

/** Everything 검색 문법으로 바꾼다. 공백이 들었거나 스위치로 읽힐 수 있는 낱말은 따옴표로 감싼다 */
export function everythingQuery(q: FileQuery): string {
  const quote = (s: string) => (/[\s;|!<>]/.test(s) || /^[-/]/.test(s) ? `"${s}"` : s)
  const parts = q.terms.map(quote)
  if (q.exts.length) parts.push('ext:' + q.exts.join(';'))
  parts.push(...q.paths.map((p) => 'path:' + quote(p.replace(/\//g, '\\'))))
  // under: 그 폴더 안에서만. 역슬래시가 든 낱말은 전체 경로와 맞춘다(끝의 \\로 그 폴더 아래만)
  if (q.under && parts.length) parts.unshift(`"${q.under.replace(/\//g, '\\').replace(/\\+$/, '')}\\"`)
  return parts.join(' ')
}

/** es.exe가 내보낸 CSV에서 전체 경로를 뽑는다. 첫 줄은 열 이름이다 */
export function parseEverythingCsv(text: string): string[] {
  const rows = parseCsv(text.replace(/^﻿/, ''))
  if (rows.length < 2) return []
  const head = rows[0].map((h) => h.trim().toLowerCase())
  const full = head.findIndex((h) => h === 'filename' || h === 'full path' || h === 'full path and name')
  const name = head.indexOf('name')
  const path = head.indexOf('path')
  const out: string[] = []
  for (const r of rows.slice(1)) {
    if (full >= 0 && r[full]) out.push(r[full])
    else if (name >= 0 && path >= 0 && r[name]) out.push(r[path] ? r[path].replace(/[\\/]$/, '') + '\\' + r[name] : r[name])
  }
  return out
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      cell = ''
      if (row.some((x) => x !== '')) rows.push(row)
      row = []
    } else cell += c
  }
  row.push(cell)
  if (row.some((x) => x !== '')) rows.push(row)
  return rows
}

/** es.exe의 종료 코드 8: Everything이 실행 중이 아님 */
const ES_NOT_RUNNING = 8

/**
 * Everything의 명령줄 도구(es.exe)로 찾는다. 화면 출력의 문자 인코딩이 문서에 정해져 있지 않아,
 * 결과를 UTF-8 파일로 내보내게 한 뒤 읽는다. Windows에서 실제로 돌려 보지 않았다(README의 남은 것).
 */
export class EverythingProvider implements FileSearchProvider {
  readonly id = 'everything'
  private seq = 0
  constructor(
    private readonly esPath: string,
    private readonly tmpDir: string,
    private readonly run: Runner = runCommand,
    private readonly timeoutMs = 5000,
  ) {}

  async find(q: FileQuery, max: number): Promise<string[]> {
    const query = everythingQuery(q)
    if (!query) return []
    const out = join(this.tmpDir, `es-${process.pid}-${++this.seq}.csv`)
    try {
      const r = await this.run(this.esPath, ['-n', String(max), '-export-csv', out, '-utf8-bom', query], { timeoutMs: this.timeoutMs })
      if (r.code === ES_NOT_RUNNING) throw new AppError('SEARCH-0001', { provider: this.id, exitCode: r.code })
      if (r.code !== 0) throw new AppError('SEARCH-0003', { provider: this.id, exitCode: r.code })
      return parseEverythingCsv(readFileSync(out, 'utf8')).slice(0, max)
    } catch (e) {
      fail(this.id, e)
    } finally {
      rmSync(out, { force: true })
    }
  }
}

/** 윈도우의 로컬 디스크(C:\\ 등). 네트워크·이동식 드라이브는 빼고, 알아내지 못하면 빈 목록 */
export async function localDrives(run: Runner = runCommand): Promise<string[]> {
  try {
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object { $_.DeviceID }'], { timeoutMs: 15_000 })
    if (r.code !== 0) return []
    return r.stdout
      .toString('utf8')
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter((x) => /^[A-Za-z]:$/.test(x))
      .map((x) => x.toUpperCase() + '\\')
  } catch {
    return []
  }
}

// ---- 공통: 폴더 훑기 ----

const SKIP_DIRS = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information'])

/** 훑을 폴더. 글자만 주면 하위 폴더까지 훑는다 */
export type ScanRoot = string | { path: string; deep: boolean }
export const rootOf = (r: ScanRoot): { path: string; deep: boolean } => (typeof r === 'string' ? { path: r, deep: true } : r)

/** 정해 둔 폴더를 직접 훑는다. 색인이 없어 느리므로 들여다보는 항목 수를 제한한다 */
export class FolderScanProvider implements FileSearchProvider {
  readonly id = 'scan'
  constructor(
    /** 훑을 폴더. 설정에서 바꾸면 다음 검색부터 따르도록 그때마다 묻는다 */
    private readonly roots: ScanRoot[] | (() => ScanRoot[]),
    private readonly maxVisited = 200_000,
  ) {}

  async find(q: FileQuery, max: number): Promise<string[]> {
    const r = await scanFolders((typeof this.roots === 'function' ? this.roots() : this.roots).map(rootOf), q, max, this.maxVisited)
    if (!r.opened && r.failed) throw new AppError('SEARCH-0001', { provider: this.id, sysCode: (r.failed as NodeJS.ErrnoException).code }, r.failed)
    return r.paths
  }
}

/** 폴더들을 직접 훑어 맞는 경로를 max개까지. 들여다본 항목이 maxVisited를 넘으면 멈춘다(partial) */
export async function scanFolders(roots: { path: string; deep: boolean }[], q: FileQuery, max: number, maxVisited: number): Promise<{ paths: string[]; partial: boolean; opened: number; failed?: unknown }> {
  const out: string[] = []
  const queue = roots.map((r) => ({ dir: r.path, deep: r.deep }))
  let visited = 0
  let failed: unknown
  let opened = 0
  while (queue.length && out.length < max && visited < maxVisited) {
    const { dir, deep } = queue.shift()!
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
      opened++
    } catch (e) {
      failed = e // 권한이 없는 폴더는 건너뛴다. 하나도 열지 못했으면 부르는 쪽이 알린다
      continue
    }
    for (const e of entries) {
      visited++
      if (e.name.startsWith('.')) continue
      const isDir = e.isDirectory()
      if (isDir && deep && !SKIP_DIRS.has(e.name)) queue.push({ dir: join(dir, e.name), deep })
      if ((isDir || e.isFile()) && matchesQuery(q, e.name, dir)) {
        out.push(join(dir, e.name))
        if (out.length >= max) break
      }
    }
  }
  return { paths: out, partial: visited >= maxVisited && queue.length > 0, opened, failed }
}
