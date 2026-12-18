// 파일 탭의 탐색기: 폴더 안을 보이고, 복사·옮기기·이름 바꾸기·새 폴더·휴지통으로 보내기를 한다(앱 창에서만, uiOnly).
// 화면은 여기서도 파일과 폴더를 ID로만 가리킨다(등록부 FileRegistry). 처음 보일 곳(fs.places)과 목록(fs.list)이 ID를 붙여 준다.
// 지우기는 언제나 휴지통으로 보낸다(완전히 지우지 않는다). 같은 이름이 있으면 복사·옮기기는 "이름 (2)"로 피하고, 이름 바꾸기·새 폴더는 FS-0003.
// 앱이 옮기거나 이름을 바꾼 것은 등록부의 같은 ID가 새 자리를 가리키게 한다(노트의 링크가 따라간다).
// 로그에는 개수와 ID만 남긴다(이름·경로는 남기지 않는다).

import { z } from 'zod'
import { constants } from 'node:fs'
import { access, cp, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, sep } from 'node:path'
import { AppError } from '../../shared/codes'
import type { ExplorerSession, FileHit, FolderView, Place } from '../../shared/api'
import type { CommandRegistry } from '../core/commands'
import type { JsonFile } from '../core/store'
import { makeLink } from '../core/links'
import { describeCause, type ModuleLogger } from '../core/log'
import { kindOf } from './preview'
import { FileRegistry } from './registry'

export interface FileOpsDeps {
  registry: FileRegistry
  home: string
  log: ModuleLogger
  /** 휴지통으로 보낸다(Electron의 shell.trashItem) */
  trash(path: string): Promise<void>
  /** 처음 보일 곳들: 홈·바탕 화면·문서·다운로드·훑을 폴더·디스크. 없는 곳은 빼고 보인다 */
  places(): { key: string; path: string; name?: string }[]
  /** 칸마다 열어 둔 폴더(다시 켜도 그대로 열리게). 경로는 이 기기의 이 파일에만 둔다 */
  session: JsonFile<ExplorerFile>
}

/** explorer.json: 칸마다 탭의 폴더 경로와 고른 탭, 지금 칸 */
export interface ExplorerFile {
  v: 1
  active: number
  panes: { at: number; tabs: string[] }[]
}

/** 한 폴더에서 보일 항목 수의 한도 */
export const MAX_LIST = 5000
const id = z.string().min(1).max(64)


/** 파일 이름으로 쓸 수 없는 글자(윈도우와 같이 쓸 수 있게 넉넉히 막는다) */
const BAD_NAME = /[/\\:*?"<>|\u0000-\u001f]/

/**
 * 사람이 붙여 넣은 경로를 절대 경로로. 앞뒤 빈칸·따옴표를 벗기고, file:// 주소와 ~를 풀고, 끝의 구분자를 뗀다.
 * 상대 경로나 읽을 수 없는 글이면 undefined. 윈도우에서는 /도 구분자로 받는다(D:/a)
 */
export function typedPath(raw: string, home: string, platform: NodeJS.Platform = process.platform): string | undefined {
  let s = raw.trim().replace(/^(["'])(.*)\1$/s, '$2').trim()
  if (!s || /[\r\n\0]/.test(s)) return undefined
  if (/^file:\/\//i.test(s)) {
    try {
      const u = new URL(s)
      s = decodeURIComponent(u.pathname)
      // file:///D:/a → D:/a, file://서버/공유 → \\서버\공유
      if (/^\/[A-Za-z]:/.test(s)) s = s.slice(1)
      else if (u.host) s = `//${u.host}${s}`
    } catch {
      return undefined
    }
  }
  const win = platform === 'win32'
  if (s === '~' || s.startsWith('~/') || (win && s.startsWith('~\\'))) s = home + s.slice(1)
  if (win) {
    s = s.replace(/\//g, '\\')
    // D: 만 쓰면 그 드라이브의 맨 위
    if (/^[A-Za-z]:$/.test(s)) s += '\\'
    if (!/^[A-Za-z]:\\/.test(s) && !/^\\\\[^\\]+\\[^\\]+/.test(s)) return undefined
    // 끝의 \는 뗀다(드라이브 맨 위 D:\는 남긴다)
    const out = s.replace(/\\+$/, '')
    return /^[A-Za-z]:$/.test(out) ? out + '\\' : out
  }
  if (!s.startsWith('/')) return undefined
  return s.length > 1 ? s.replace(/\/+$/, '') || '/' : s
}

export function checkName(raw: string): string {
  const name = raw.normalize('NFC').trim()
  if (!name || name === '.' || name === '..' || name.length > 255 || BAD_NAME.test(name) || /[. ]$/.test(name)) throw new AppError('FS-0002', { length: name.length })
  return name
}

const exists = async (p: string) =>
  access(p, constants.F_OK).then(
    () => true,
    () => false,
  )

/** 같은 이름이 있으면 "이름 (2).확장자"처럼 비어 있는 이름 */
export async function freeName(dir: string, name: string): Promise<string> {
  if (!(await exists(join(dir, name)))) return name
  const ext = extname(name)
  const stem = ext && ext !== name ? name.slice(0, -ext.length) : name
  for (let n = 2; n < 1000; n++) {
    const next = `${stem} (${n})${ext && ext !== name ? ext : ''}`
    if (!(await exists(join(dir, next)))) return next
  }
  throw new AppError('FS-0003', {})
}

/** to가 from이거나 from 안에 있는가 */
const inside = (from: string, to: string) => to === from || to.startsWith(from.endsWith(sep) ? from : from + sep)

export function registerFileOps(d: FileOpsDeps, commands: CommandRegistry): void {
  const reg = d.registry
  const hitOf = async (path: string): Promise<FileHit | undefined> => {
    try {
      const st = await stat(path)
      const fid = reg.handle(path)
      const name = basename(path).normalize('NFC')
      return { id: fid, link: makeLink('file', fid), name, dir: FileRegistry.displayDir(path, d.home), size: st.size, mtime: Math.round(st.mtimeMs), kind: kindOf(name, st.isDirectory()) }
    } catch {
      return undefined // 읽는 사이 없어졌거나 볼 수 없는 항목
    }
  }
  /** 폴더 ID → 경로. 폴더가 아니면 FS-0001 */
  const folderOf = async (fid: string): Promise<string> => {
    const p = reg.get(fid).path
    const st = await stat(p).catch((e: unknown) => {
      throw new AppError('FS-0001', { reason: 'missing' }, e)
    })
    if (!st.isDirectory()) throw new AppError('FS-0001', { reason: 'notFolder' })
    return p
  }
  const failed = (op: string, e: unknown, done: number, total: number): never => {
    const err = e instanceof AppError ? e : new AppError('FS-0005', { op, done, total }, e)
    d.log.warn('fs.failed', { code: err.code, op, done, total, cause: err.cause === undefined ? undefined : describeCause(err.cause) })
    throw err
  }

  commands.register({
    id: 'fs.places',
    title: 'Places to browse',
    module: 'file',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    args: z.object({}),
    run: async () => {
      const out: Place[] = []
      const seen = new Set<string>()
      for (const p of d.places()) {
        if (seen.has(p.path)) continue
        const st = await stat(p.path).catch(() => undefined)
        if (!st?.isDirectory()) continue
        seen.add(p.path)
        out.push({ id: reg.handle(p.path), key: p.key, name: (p.name ?? (basename(p.path) || p.path)).normalize('NFC') })
      }
      return out
    },
  })

  // 칸마다 열어 둔 폴더: 화면은 ID로 보내고, 메인이 경로로 바꿔 둔다. 다시 켜면 남아 있는 폴더만 새 ID로 돌려준다
  commands.register({
    id: 'fs.session.save',
    title: 'Remember open folders',
    module: 'file',
    readOnly: false,
    uiOnly: true,
    quiet: true,
    args: z.object({ active: z.number().int().min(0).max(3), panes: z.array(z.object({ at: z.number().int().min(0).max(11), tabs: z.array(id).max(12) })).max(4) }),
    run: async (a) => {
      const pathOf = (fid: string) => {
        try {
          return reg.get(fid).path
        } catch {
          return undefined // 앱이 모르는 ID(지난번 실행의 것)는 빼고 남긴다
        }
      }
      d.session.write({ v: 1, active: a.active, panes: a.panes.map((p) => ({ at: p.at, tabs: p.tabs.map(pathOf).filter((x): x is string => !!x) })) })
      return { ok: true }
    },
  })
  commands.register({
    id: 'fs.session.load',
    title: 'Open folders from last time',
    module: 'file',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    args: z.object({}),
    run: async (): Promise<ExplorerSession | null> => {
      const f = d.session.read()
      if (f?.v !== 1 || !Array.isArray(f.panes)) return null
      const panes: ExplorerSession['panes'] = []
      for (const p of f.panes.slice(0, 4)) {
        const tabs: { id: string; name: string }[] = []
        let at = 0
        for (const [i, path] of (Array.isArray(p?.tabs) ? p.tabs : []).slice(0, 12).entries()) {
          if (typeof path !== 'string' || !(await stat(path).catch(() => undefined))?.isDirectory()) continue // 지워졌거나 빠진 디스크
          if (i === p.at) at = tabs.length
          tabs.push({ id: reg.handle(path), name: (basename(path) || path).normalize('NFC') })
        }
        panes.push({ at, tabs })
      }
      return { active: Number.isInteger(f.active) ? Math.max(0, Math.min(3, f.active)) : 0, panes }
    },
  })

  commands.register({
    id: 'fs.list',
    title: 'List a folder',
    module: 'file',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    args: z.object({ id, hidden: z.boolean().default(false) }),
    run: async (a): Promise<FolderView> => {
      const dir = await folderOf(a.id)
      let names: string[]
      try {
        names = await readdir(dir)
      } catch (e) {
        throw new AppError('FS-0001', { reason: 'read' }, e)
      }
      const shown = names.filter((n) => a.hidden || !n.startsWith('.')).sort((x, y) => x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }))
      const entries = (await Promise.all(shown.slice(0, MAX_LIST).map((n) => hitOf(join(dir, n))))).filter((h): h is FileHit => !!h)
      // 경로 줄: 맨 위부터. 너무 깊으면 아래 12단계만
      const chain: string[] = []
      for (let p = dir; chain.length < 12; ) {
        chain.unshift(p)
        const up = dirname(p)
        if (up === p || p === d.home) break // 홈 폴더 안이면 홈에서 시작한다(위로 가기로는 더 올라갈 수 있다)
        p = up
      }
      const up = dirname(dir)
      return {
        id: a.id,
        name: (basename(dir) || dir).normalize('NFC'),
        path: FileRegistry.displayDir(join(dir, '_'), d.home),
        full: dir.normalize('NFC'),
        crumbs: chain.map((p) => ({ id: reg.handle(p), name: (basename(p) || p).normalize('NFC') })),
        ...(up !== dir ? { parent: reg.handle(up) } : {}),
        entries,
        more: shown.length > MAX_LIST,
      }
    },
  })

  // 경로 줄에 붙여 넣거나 친 경로(D:\\a\\b, /Users/a, ~/a, \\\\서버\\공유, file:// 주소, 따옴표로 감싼 것)를 폴더 ID로.
  // 파일 경로면 그 파일이 든 폴더와, 가서 고를 파일
  commands.register({
    id: 'fs.goto',
    title: 'Go to a typed folder path',
    module: 'file',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    args: z.object({ path: z.string().min(1).max(4096) }),
    run: async (a): Promise<{ id: string; name: string; select?: string }> => {
      const p = typedPath(a.path, d.home)
      if (!p) throw new AppError('FS-0001', { reason: 'path' })
      const st = await stat(p).catch((e: unknown) => {
        throw new AppError('FS-0001', { reason: 'missing' }, e)
      })
      const dir = st.isDirectory() ? p : dirname(p)
      return { id: reg.handle(dir), name: (basename(dir) || dir).normalize('NFC'), ...(st.isDirectory() ? {} : { select: reg.handle(p) }) }
    },
  })

  const transfer = (move: boolean) => async (a: { ids: string[]; to: string }) => {
    const to = await folderOf(a.to)
    const out: string[] = []
    let skipped = 0
    for (const [i, fid] of a.ids.entries()) {
      const from = reg.get(fid).path
      try {
        if (inside(from, to)) throw new AppError('FS-0004', {})
        if (move && dirname(from) === to) {
          skipped++
          continue
        }
        const target = join(to, await freeName(to, basename(from)))
        if (move) {
          try {
            await rename(from, target)
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
            // 다른 디스크로: 복사한 뒤 원래 것을 지운다
            await cp(from, target, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
            await rm(from, { recursive: true, force: true })
          }
          reg.moved(from, target)
          out.push(fid)
        } else {
          await cp(from, target, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
          out.push(reg.handle(target))
        }
      } catch (e) {
        failed(move ? 'move' : 'copy', e, i, a.ids.length)
      }
    }
    d.log.info(move ? 'fs.moved' : 'fs.copied', { count: out.length, skipped })
    return { done: out.length, ids: out }
  }
  const ids = z.array(id).min(1).max(500)

  commands.register({
    id: 'fs.copy',
    title: 'Copy files',
    module: 'file',
    readOnly: false,
    uiOnly: true,
    args: z.object({ ids, to: id }),
    run: transfer(false),
  })
  commands.register({
    id: 'fs.move',
    title: 'Move files',
    module: 'file',
    readOnly: false,
    uiOnly: true,
    args: z.object({ ids, to: id }),
    run: transfer(true),
  })
  commands.register({
    id: 'fs.rename',
    title: 'Rename',
    module: 'file',
    readOnly: false,
    uiOnly: true,
    args: z.object({ id, name: z.string().max(300) }),
    run: async (a): Promise<FileHit> => {
      const from = reg.get(a.id).path
      const name = checkName(a.name)
      if (name === basename(from).normalize('NFC')) return (await hitOf(from))!
      const target = join(dirname(from), name)
      // 대소문자만 바꾸는 것은 같은 파일이다(맥·윈도우)
      if ((await exists(target)) && target.toLowerCase() !== from.toLowerCase()) throw new AppError('FS-0003', {})
      try {
        await rename(from, target)
      } catch (e) {
        failed('rename', e, 0, 1)
      }
      reg.moved(from, target)
      d.log.info('fs.renamed', { file: a.id })
      return (await hitOf(target))!
    },
  })
  commands.register({
    id: 'fs.mkdir',
    title: 'New folder',
    module: 'file',
    readOnly: false,
    uiOnly: true,
    args: z.object({ in: id, name: z.string().max(300) }),
    run: async (a): Promise<FileHit> => {
      const dir = await folderOf(a.in)
      const name = checkName(a.name)
      const target = join(dir, name)
      if (await exists(target)) throw new AppError('FS-0003', {})
      try {
        await mkdir(target)
      } catch (e) {
        failed('mkdir', e, 0, 1)
      }
      d.log.info('fs.created', { count: 1 })
      return (await hitOf(target))!
    },
  })
  commands.register({
    id: 'fs.trash',
    title: 'Move to Trash',
    module: 'file',
    readOnly: false,
    uiOnly: true,
    args: z.object({ ids }),
    run: async (a) => {
      let done = 0
      for (const fid of a.ids) {
        const p = reg.get(fid).path
        try {
          await d.trash(p)
        } catch (e) {
          const err = new AppError('FS-0006', { done, total: a.ids.length }, e)
          d.log.warn('fs.failed', { code: err.code, op: 'trash', done, total: a.ids.length, cause: describeCause(e) })
          throw err
        }
        done++
      }
      d.log.info('fs.trashed', { count: done })
      return { done }
    },
  })
}
