// 파일 탭의 탐색기: 폴더 안을 보이고, 복사·옮기기·이름 바꾸기·새 폴더·휴지통으로 보내기를 한다(앱 창에서만, uiOnly).
// 화면은 여기서도 파일과 폴더를 ID로만 가리킨다(등록부 FileRegistry). 처음 보일 곳(fs.places)과 목록(fs.list)이 ID를 붙여 준다.
// 지우기는 언제나 휴지통으로 보낸다(완전히 지우지 않는다). 같은 이름이 있으면 복사·옮기기는 "이름 (2)"로 피하고, 이름 바꾸기·새 폴더는 FS-0003.
// 앱이 옮기거나 이름을 바꾼 것은 등록부의 같은 ID가 새 자리를 가리키게 한다(노트의 링크가 따라간다).
// 로그에는 개수와 ID만 남긴다(이름·경로는 남기지 않는다).

import { z } from 'zod'
import { constants, createReadStream, createWriteStream } from 'node:fs'
import { access, cp, lstat, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, sep } from 'node:path'
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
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
  /** 운영 체제 클립보드의 파일 목록(osclip.ts). 없으면 앱 안에서만 복사·붙여 넣는다 */
  osClip?: { write(paths: string[]): Promise<void>; read(): Promise<string[]> }
}

/** 압축 한 번에 넣을 항목 수(폴더 안까지) */
export const ZIP_MAX_ENTRIES = 50_000
/** 경로가 같은가(맥·윈도우는 대소문자를 가리지 않는다) */
const samePath = (a: string, b: string) => {
  const n = (s: string) => (process.platform === 'linux' ? s : s.toLowerCase()).normalize('NFC').replace(/[\\/]+$/, '')
  return n(a) === n(b)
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

  const transfer = (move: boolean) => async (a: { ids: string[]; to: string }) => copyPaths(a.ids.map((fid) => reg.get(fid).path), await folderOf(a.to), move, a.ids)
  /** 경로들을 to 폴더로 복사하거나 옮긴다. ids는 옮길 때 그 파일의 ID(그대로 둔다) */
  const copyPaths = async (paths: string[], to: string, move: boolean, ids?: string[]) => {
    const out: string[] = []
    let skipped = 0
    for (const [i, from] of paths.entries()) {
      const fid = ids?.[i] ?? ''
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
        failed(move ? 'move' : 'copy', e, i, paths.length)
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

  // ── 운영 체제 클립보드(Finder·탐색기와 주고받기) ──
  commands.register({
    id: 'fs.clipCopy',
    title: 'Put files on the system clipboard',
    module: 'file',
    readOnly: true,
    uiOnly: true,
    args: z.object({ ids }),
    run: async (a) => {
      if (!d.osClip) return { ok: false }
      try {
        await d.osClip.write(a.ids.map((fid) => reg.get(fid).path))
        return { ok: true }
      } catch (e) {
        // 앱 안의 복사는 그대로 된다: 알리지 않고 남기기만
        d.log.warn('fs.clipboard', { op: 'write', count: a.ids.length, cause: describeCause(e) })
        return { ok: false }
      }
    },
  })
  commands.register({
    id: 'fs.paste',
    title: 'Paste files',
    module: 'file',
    readOnly: false,
    uiOnly: true,
    // ids·cut: 앱 안에서 복사하거나 잘라 둔 것. 클립보드에 다른 파일(Finder·탐색기에서 복사한 것)이 있으면 그것을 복사한다
    args: z.object({ to: id, ids: ids.optional(), cut: z.boolean().optional() }),
    run: async (a) => {
      const to = await folderOf(a.to)
      let os: string[] = []
      if (d.osClip)
        try {
          os = await d.osClip.read()
        } catch (e) {
          d.log.warn('fs.clipboard', { op: 'read', cause: describeCause(e) })
        }
      const mine = (a.ids ?? []).flatMap((fid) => {
        try {
          return [reg.get(fid).path]
        } catch {
          return []
        }
      })
      // 앱에서 복사한 것이 그대로 클립보드에 있으면 앱의 것으로(잘라 두기는 옮긴다)
      const same = mine.length > 0 && os.length === mine.length && os.every((p) => mine.some((m) => samePath(m, p)))
      if (os.length && !same) return { ...(await copyPaths(os, to, false)), from: 'os' as const }
      if (a.ids?.length) return { ...(await copyPaths(a.ids.map((fid) => reg.get(fid).path), to, !!a.cut, a.ids)), from: 'app' as const }
      return { done: 0, ids: [] as string[], from: 'none' as const }
    },
  })

  // ── 압축하기: 고른 것들을 같은 폴더에 .zip으로(하나면 그 이름, 여럿이면 Archive.zip) ──
  commands.register({
    id: 'fs.zip',
    title: 'Compress to a zip file',
    module: 'file',
    readOnly: false,
    uiOnly: true,
    args: z.object({ ids }),
    run: async (a) => {
      const paths = a.ids.map((fid) => reg.get(fid).path)
      const dir = dirname(paths[0])
      const one = paths.length === 1 ? basename(paths[0]).normalize('NFC') : ''
      const stem = one ? (extname(one) && extname(one) !== one && !(await stat(paths[0])).isDirectory() ? one.slice(0, -extname(one).length) : one) : 'Archive'
      const target = join(dir, await freeName(dir, `${stem}.zip`))
      let files = 0
      let bytes = 0
      try {
        await new Promise<void>((resolve, reject) => {
          const outFile = createWriteStream(target, { flags: 'wx' })
          let failedOnce = false
          const fail = (e: unknown) => {
            if (failedOnce) return
            failedOnce = true
            outFile.destroy()
            reject(e)
          }
          outFile.on('error', fail)
          const zip = new Zip((err, chunk, final) => {
            if (err) return fail(err)
            outFile.write(chunk)
            if (final) outFile.end(() => resolve())
          })
          let entries = 0
          const addFile = async (path: string, name: string) => {
            if (++entries > ZIP_MAX_ENTRIES) throw new AppError('FS-0005', { op: 'zip', reason: 'tooMany', done: 0, total: entries })
            const st = await lstat(path)
            if (st.isSymbolicLink()) return // 바로 가기는 넣지 않는다(밖의 것을 끌어오지 않게)
            if (st.isDirectory()) {
              const dirEntry = new ZipPassThrough(`${name}/`)
              dirEntry.mtime = st.mtime
              zip.add(dirEntry)
              dirEntry.push(new Uint8Array(0), true)
              for (const child of (await readdir(path)).sort()) await addFile(join(path, child), `${name}/${child.normalize('NFC')}`)
              return
            }
            const entry = new ZipDeflate(name, { level: 6 })
            entry.mtime = st.mtime
            zip.add(entry)
            for await (const buf of createReadStream(path)) {
              entry.push(buf as Uint8Array)
              bytes += (buf as Buffer).length
            }
            entry.push(new Uint8Array(0), true)
            files++
          }
          void (async () => {
            for (const p of paths) await addFile(p, basename(p).normalize('NFC'))
            zip.end()
          })().catch(fail)
        })
      } catch (e) {
        await rm(target, { force: true }).catch(() => undefined)
        failed('zip', e, 0, paths.length)
      }
      d.log.info('fs.zipped', { count: paths.length, files, bytes })
      return (await hitOf(target))!
    },
  })
}
