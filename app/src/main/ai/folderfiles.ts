// 업무의 Claude Code 설정 파일을 앱에서 읽고 고친다: CLAUDE.md, 스킬, 서브에이전트, 슬래시 명령, 연결할 MCP 서버 목록.
// 파일이 놓이는 곳(FileRoot)은 둘이다.
//   작업 폴더(글자 그대로의 경로): Claude Code의 자리(CLAUDE.md, .claude/skills·agents·commands, .mcp.json). 앱은 **읽기만** 한다(명령은 여기에 쓰지 않는다).
//   업무의 저장소({ store }): 노트 폴더 안 .krillspace/ai/<업무 ID>/. Claude Code 플러그인 모양(skills·agents·commands, CLAUDE.md, mcp.json)이라
//     실행할 때 그대로 넣어 준다(own.ts, --plugin-dir·--mcp-config). 앱에서 고친 것은 모두 여기에 쓴다. 작업 폴더의 것을 고치면 여기에 사본이 생긴다.
// 경로는 화면에서 받지 않는다: 자리·종류·이름으로 여기서 만든다. 이름은 소문자·숫자·하이픈만.
// 링크(바로가기)는 따라가지 않는다(밖에 쓰게 될 수 있다: AGENT-0014). 읽은 뒤 밖에서 바뀌었으면 덮어쓰지 않는다(AGENT-0013).
// 지우기는 휴지통으로 옮긴다(스킬은 폴더째: 스크립트 등 딸린 파일이 있다). 권한은 다루지 않는다.
// 훅(종류 hooks)은 업무의 저장소에만 둔다(hooks/hooks.json, 플러그인의 훅 자리). 작업 폴더의 훅은 settings.json에 있고 앱은 보여 주기만 한다(inspect.ts). 화면에서만 고친다.
// MCP 서버 목록(종류 mcp)은 화면에서만 고친다: 서버는 명령을 실행하므로 AI 도구로는 열지 않는다(module.ts의 aiFile). 모양이 틀리면 쓰지 않는다(AGENT-0029).
// 복사(copyFolderFiles)·내보내기(collectFolderFiles)·가져오기(writePortableFiles)도 같은 규칙이다: 이름 규칙에 맞는 것만, 링크는 따라가지 않고, 스킬은 딸린 파일까지 폴더째.
// 파일 내용과 경로는 로그에 넣지 않는다(종류와 글자 수만).

import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FOLDER_FILE_NAME, MAX_FOLDER_FILE, hooksFileProblem, hooksOf, mcpFileProblem, type FolderFile, type FolderFileKind, type FolderUiKind } from '../../shared/aifiles'
export type { FolderFile }
import { AppError } from '../../shared/codes'

/** 설정 파일이 놓인 곳: 작업 폴더(경로 글자)이거나 업무의 저장소 */
export type FileRoot = string | { store: string }
export const storeRoot = (dir: string): FileRoot => ({ store: dir })
const baseOf = (r: FileRoot): string => (typeof r === 'string' ? r : r.store)
const KIND_DIR = { skill: 'skills', agent: 'agents', command: 'commands' } as const
/** 그 종류가 모여 있는 폴더까지의 조각: 작업 폴더는 .claude 아래, 저장소는 바로 아래(플러그인 모양) */
const kindDir = (r: FileRoot, kind: keyof typeof KIND_DIR): string[] => (typeof r === 'string' ? ['.claude', KIND_DIR[kind]] : [KIND_DIR[kind]])

/** 자리 안의 상대 경로 조각들. 작업 폴더의 스킬은 [.claude, skills, 이름, SKILL.md], 저장소의 스킬은 [skills, 이름, SKILL.md] */
function partsOf(root: FileRoot, kind: FolderUiKind, name?: string): string[] {
  const folder = baseOf(root)
  // 저장소의 목록은 mcp.json: 플러그인의 .mcp.json 자리에 두면 Claude Code가 서버 이름을 바꿔(plugin_…) 읽는다
  if (kind === 'mcp') return [typeof root === 'string' ? '.mcp.json' : 'mcp.json']
  if (kind === 'hooks') {
    if (typeof root === 'string') throw new AppError('CORE-0002', { field: 'kind' })
    return ['hooks', 'hooks.json']
  }
  if (kind === 'claude') {
    // 폴더 바로 아래 CLAUDE.md가 없고 .claude/CLAUDE.md가 있으면 그것을 읽는다(Claude Code는 둘 다 읽는다)
    const top = ['CLAUDE.md']
    const inner = ['.claude', 'CLAUDE.md']
    return typeof root === 'string' && !isFile(join(folder, ...top)) && isFile(join(folder, ...inner)) ? inner : top
  }
  if (!name || !FOLDER_FILE_NAME.test(name)) throw new AppError('CORE-0002', { field: 'name' })
  if (kind === 'skill') return [...kindDir(root, 'skill'), name, 'SKILL.md']
  return [...kindDir(root, kind), `${name}.md`]
}

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/** 폴더에서 파일까지 있는 조각 가운데 링크가 있으면 막는다. 없는 조각부터는 앱이 만든다 */
function checkLinks(folder: string, parts: string[]): void {
  let p = folder
  for (const part of parts) {
    p = join(p, part)
    let st
    try {
      st = lstatSync(p)
    } catch {
      return
    }
    if (st.isSymbolicLink()) throw new AppError('AGENT-0014', { at: parts.indexOf(part) })
  }
}

const revOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)

export function readFolderFile(root: FileRoot, kind: FolderUiKind, name?: string): FolderFile {
  const folder = baseOf(root)
  const parts = partsOf(root, kind, name)
  checkLinks(folder, parts)
  const p = join(folder, ...parts)
  let text: string
  try {
    const st = statSync(p)
    if (!st.isFile()) throw new AppError('AGENT-0015', { op: 'read', reason: 'notFile' })
    if (st.size > MAX_FOLDER_FILE * 4) throw new AppError('AGENT-0015', { op: 'read', reason: 'size' })
    text = readFileSync(p, 'utf8')
  } catch (e) {
    if (e instanceof AppError) throw e
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false, text: '', rev: '' }
    throw new AppError('AGENT-0015', { op: 'read', sysCode: (e as NodeJS.ErrnoException).code }, e)
  }
  return { exists: true, text, rev: revOf(text) }
}

/** rev: 읽었을 때의 표(새로 만들 때는 ''). 그 사이에 바뀌었거나 이미 있으면 AGENT-0013 */
export function writeFolderFile(root: FileRoot, kind: FolderUiKind, name: string | undefined, text: string, rev: string): { rev: string; created: boolean } {
  const folder = baseOf(root)
  if (text.length > MAX_FOLDER_FILE) throw new AppError('CORE-0002', { field: 'text' })
  if (kind === 'mcp') {
    // 틀린 글을 쓰면 Claude Code가 그 폴더의 서버를 하나도 읽지 못한다
    const reason = mcpFileProblem(text)
    if (reason) throw new AppError('AGENT-0029', { reason })
  }
  if (kind === 'hooks') {
    // 틀린 글을 쓰면 Claude Code가 이 업무의 플러그인을 읽지 못한다
    const reason = hooksFileProblem(text)
    if (reason) throw new AppError('AGENT-0031', { reason })
  }
  const now = readFolderFile(root, kind, name)
  if (now.rev !== rev) throw new AppError('AGENT-0013', { reason: rev === '' ? 'exists' : now.exists ? 'changed' : 'gone' })
  const parts = partsOf(root, kind, name)
  const p = join(folder, ...parts)
  const tmp = `${p}.${randomBytes(4).toString('hex')}.tmp`
  try {
    mkdirSync(join(folder, ...parts.slice(0, -1)), { recursive: true })
    // 만든 뒤에도 링크가 끼어들지 않았는지 다시 본다
    checkLinks(folder, parts)
    writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' })
    renameSync(tmp, p)
  } catch (e) {
    if (e instanceof AppError) throw e
    throw new AppError('AGENT-0015', { op: 'write', sysCode: (e as NodeJS.ErrnoException).code }, e)
  }
  return { rev: revOf(text), created: !now.exists }
}

/** 휴지통으로 옮긴다. 스킬은 그 폴더째. trash는 Electron shell.trashItem */
export async function trashFolderFile(root: FileRoot, kind: FolderUiKind, name: string | undefined, rev: string, trash: (path: string) => Promise<void>): Promise<void> {
  const folder = baseOf(root)
  const now = readFolderFile(root, kind, name)
  if (!now.exists || now.rev !== rev) throw new AppError('AGENT-0013', { reason: now.exists ? 'changed' : 'gone' })
  const parts = partsOf(root, kind, name)
  const target = join(folder, ...(kind === 'skill' ? parts.slice(0, -1) : parts))
  try {
    await trash(target)
  } catch (e) {
    throw new AppError('AGENT-0015', { op: 'trash' }, e)
  }
}

/** 복사 한도: 스킬 하나에 딸린 파일 수·깊이, 한 번에 옮기는 바이트 */
const COPY_MAX_FILES = 400
const COPY_MAX_BYTES = 16 * 1024 * 1024
const COPY_MAX_DEPTH = 6

const names = (dir: string): string[] => {
  try {
    return readdirSync(dir).sort()
  } catch {
    return []
  }
}

/** 그 자리에 있는 것의 표(종류:이름, CLAUDE.md는 claude). 이름 규칙에 맞는 것만 */
export function fileKeys(root: FileRoot): Set<string> {
  const base = baseOf(root)
  const out = new Set<string>()
  if (isFile(join(base, ...partsOf(root, 'claude')))) out.add('claude')
  for (const kind of ['agent', 'command'] as const) for (const file of names(join(base, ...kindDir(root, kind)))) if (file.endsWith('.md') && FOLDER_FILE_NAME.test(file.slice(0, -3))) out.add(`${kind}:${file.slice(0, -3)}`)
  for (const name of names(join(base, ...kindDir(root, 'skill')))) if (FOLDER_FILE_NAME.test(name) && isFile(join(base, ...kindDir(root, 'skill'), name, 'SKILL.md'))) out.add(`skill:${name}`)
  // 저장소의 훅: 하나라도 있으면 플러그인으로 넣어 줄 것이 있다(own.ts)
  if (typeof root !== 'string' && storeHooks(base).length) out.add('hooks')
  return out
}
/** 저장소에 있는 명령 훅. 없거나 읽지 못하면 빈 것 */
export function storeHooks(store: string): ReturnType<typeof hooksOf> {
  try {
    const f = readFolderFile(storeRoot(store), 'hooks')
    return f.exists ? hooksOf(f.text) : []
  } catch {
    return []
  }
}
export const fileKey = (kind: FolderFileKind, name?: string): string => (kind === 'claude' ? 'claude' : `${kind}:${name ?? ''}`)

/** 스킬 하나를 딸린 파일까지 다른 자리로 옮겨 담는다(작업 폴더의 스킬을 업무의 것으로 고치기 시작할 때). 링크는 옮기지 않는다 */
export function copySkill(from: FileRoot, to: FileRoot, name: string): void {
  if (!FOLDER_FILE_NAME.test(name)) throw new AppError('CORE-0002', { field: 'name' })
  const src = join(baseOf(from), ...kindDir(from, 'skill'), name)
  try {
    if (!lstatSync(src).isDirectory()) return
  } catch {
    return
  }
  const parts = [...kindDir(to, 'skill'), name]
  checkLinks(baseOf(to), [...parts, 'SKILL.md'])
  try {
    copyTree(src, join(baseOf(to), ...parts), 0, { files: COPY_MAX_FILES, bytes: COPY_MAX_BYTES })
  } catch (e) {
    if (e instanceof AppError) throw e
    throw new AppError('AGENT-0015', { op: 'copy', sysCode: (e as NodeJS.ErrnoException).code }, e)
  }
}

/**
 * 한 자리의 CLAUDE.md·스킬·서브에이전트·명령을 다른 자리로 복사한다(업무 설정 복사: 작업 폴더나 저장소 → 받는 업무의 저장소). skip이 참인 것은 건너뛴다(세지 않음).
 * 받는 쪽에 같은 이름이 있으면 overwrite일 때만 덮어쓴다(스킬은 파일을 덮어쓸 뿐 받는 쪽에만 있는 파일은 지우지 않는다).
 * 이름 규칙에 맞지 않는 것, 링크, 너무 큰 것은 건너뛴다. 훅·권한·MCP 서버 설정은 복사하지 않는다(명령을 실행하는 설정).
 * copied: 옮긴 항목 수(CLAUDE.md, 스킬 하나, 서브에이전트 하나, 명령 하나가 각각 1), skipped: 건너뛴 항목 수
 */
export function copyFolderFiles(fromRoot: FileRoot, toRoot: FileRoot, overwrite: boolean, skip?: (key: string) => boolean): { copied: number; skipped: number } {
  const from = baseOf(fromRoot)
  const to = baseOf(toRoot)
  let copied = 0
  let skipped = 0
  const budget = { files: COPY_MAX_FILES, bytes: COPY_MAX_BYTES }
  /** CLAUDE.md·서브에이전트·명령: 파일 하나 */
  const one = (kind: FolderFileKind, name?: string) => {
    if (skip?.(fileKey(kind, name))) return
    let src: FolderFile
    try {
      src = readFolderFile(fromRoot, kind, name)
    } catch {
      // 링크이거나 너무 크거나 읽지 못하는 것
      skipped++
      return
    }
    if (!src.exists) return
    if (src.text.length > MAX_FOLDER_FILE) return void skipped++
    const dst = readFolderFile(toRoot, kind, name)
    if (dst.exists && (!overwrite || dst.text === src.text)) return void skipped++
    writeFolderFile(toRoot, kind, name, src.text, dst.rev)
    copied++
  }
  one('claude')
  for (const kind of ['agent', 'command'] as const) {
    for (const file of names(join(from, ...kindDir(fromRoot, kind)))) {
      if (!file.endsWith('.md')) continue
      const base = file.slice(0, -3)
      if (!FOLDER_FILE_NAME.test(base)) {
        skipped++
        continue
      }
      one(kind, base)
    }
  }
  for (const name of names(join(from, ...kindDir(fromRoot, 'skill')))) {
    if (skip?.(fileKey('skill', name))) continue
    const src = join(from, ...kindDir(fromRoot, 'skill'), name)
    let ok = false
    try {
      ok = FOLDER_FILE_NAME.test(name) && lstatSync(src).isDirectory() && lstatSync(join(src, 'SKILL.md')).isFile()
    } catch {
      ok = false
    }
    if (!ok) {
      // 스킬이 아닌 것(낱개 파일 등)은 세지 않고, 이름이 틀리거나 링크인 스킬은 건너뛴 것으로 센다
      if (isFile(join(src, 'SKILL.md'))) skipped++
      continue
    }
    const parts = [...kindDir(toRoot, 'skill'), name]
    checkLinks(to, [...parts, 'SKILL.md'])
    const had = isFile(join(to, ...parts, 'SKILL.md'))
    if (had && !overwrite) {
      skipped++
      continue
    }
    try {
      copyTree(src, join(to, ...parts), 0, budget)
    } catch (e) {
      if (e instanceof AppError) throw e
      throw new AppError('AGENT-0015', { op: 'copy', sysCode: (e as NodeJS.ErrnoException).code }, e)
    }
    copied++
  }
  return { copied, skipped }
}

/** 스킬 폴더를 통째로. 링크는 옮기지 않고, 받는 쪽의 링크에는 쓰지 않는다 */
function copyTree(src: string, dst: string, depth: number, budget: { files: number; bytes: number }): void {
  if (depth > COPY_MAX_DEPTH) return
  mkdirSync(dst, { recursive: true })
  for (const name of names(src)) {
    const s = join(src, name)
    const d = join(dst, name)
    const st = lstatSync(s)
    let there
    try {
      there = lstatSync(d)
    } catch {
      there = undefined
    }
    if (st.isSymbolicLink() || there?.isSymbolicLink()) continue
    if (st.isDirectory()) {
      if (there && !there.isDirectory()) continue
      copyTree(s, d, depth + 1, budget)
    } else if (st.isFile()) {
      if (there && !there.isFile()) continue
      if (budget.files <= 0 || st.size > budget.bytes) throw new AppError('AGENT-0015', { op: 'copy', reason: 'size' })
      budget.files--
      budget.bytes -= st.size
      copyFileSync(s, d)
    }
  }
}

/** 파일로 내보낼 글 하나: CLAUDE.md, 서브에이전트, 명령, 스킬의 SKILL.md */
export interface PortableFolderFile {
  kind: FolderFileKind
  name?: string
  text: string
}

/**
 * 작업 폴더에서 내보낼 글을 모은다(AI 설정 내보내기). 이름 규칙에 맞는 것만, 링크와 너무 큰 것은 건너뛴다.
 * 스킬은 SKILL.md만 넣는다(딸린 파일은 넣지 않는다). 훅·권한·MCP 서버 설정은 넣지 않는다
 */
export function collectFolderFiles(root: FileRoot, max: number, skip?: (key: string) => boolean): { files: PortableFolderFile[]; skipped: number } {
  const folder = baseOf(root)
  const files: PortableFolderFile[] = []
  let skipped = 0
  const one = (kind: FolderFileKind, name?: string) => {
    if (skip?.(fileKey(kind, name))) return
    if (files.length >= max) return void skipped++
    let src: FolderFile
    try {
      src = readFolderFile(root, kind, name)
    } catch {
      return void skipped++
    }
    if (!src.exists) return
    if (src.text.length > MAX_FOLDER_FILE) return void skipped++
    files.push({ kind, ...(name ? { name } : {}), text: src.text })
  }
  one('claude')
  for (const kind of ['agent', 'command'] as const) {
    for (const file of names(join(folder, ...kindDir(root, kind)))) {
      if (!file.endsWith('.md')) continue
      const base = file.slice(0, -3)
      if (FOLDER_FILE_NAME.test(base)) one(kind, base)
      else skipped++
    }
  }
  for (const name of names(join(folder, ...kindDir(root, 'skill')))) {
    if (!isFile(join(folder, ...kindDir(root, 'skill'), name, 'SKILL.md'))) continue
    if (FOLDER_FILE_NAME.test(name)) one('skill', name)
    else skipped++
  }
  return { files, skipped }
}

/** 가져온 글을 작업 폴더에 쓴다(AI 설정 가져오기). 같은 이름이 있으면 overwrite일 때만 덮어쓴다. 규칙은 writeFolderFile과 같다 */
export function writePortableFiles(to: FileRoot, files: PortableFolderFile[], overwrite: boolean): { copied: number; skipped: number } {
  let copied = 0
  let skipped = 0
  for (const f of files) {
    const dst = readFolderFile(to, f.kind, f.name)
    if (dst.exists && (!overwrite || dst.text === f.text)) {
      skipped++
      continue
    }
    writeFolderFile(to, f.kind, f.name, f.text, dst.rev)
    copied++
  }
  return { copied, skipped }
}
