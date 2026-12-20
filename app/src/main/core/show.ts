// 터미널의 AI가 만든 결과(문서, 그림, 마크다운)를 앱 화면에 보여 준다. 터미널은 글자 화면이라 그림과 서식을 그리지 못하기 때문이다.
// - ui.show(AI 도구): AI가 파일·마크다운 글·앱 링크를 넘기면 화면 오른쪽의 미리보기 칸에 뜬다. 보여 주기만 하고 데이터를 바꾸지 않으므로 승인을 받지 않는다.
//   작업 탭 대화에서 부르면 그 차례에 남아(run.shows) 답 아래에 그림은 펼쳐, 나머지는 카드로 보인다.
//   파일은 부른 터미널(또는 작업 탭 실행)의 폴더나 노트 폴더 안의 것만 보여 준다(CORE-0022). 경로는 메인에서만 풀고 화면에는 파일 ID만 준다.
// - ui.openPath(화면 전용): 터미널 글 속의 파일 경로를 사용자가 눌렀을 때 그 터미널의 폴더를 기준으로 풀어 파일 ID를 준다.
//   글 속의 경로가 온전하지 않을 수 있다(터미널 폭에서 줄이 잘려 뒷부분만 남음, 폴더 이름의 띄어쓰기에서 끊김, 다른 폴더 기준의 상대 경로):
//   그대로는 없으면 그 터미널의 폴더 아래에서 이름과 뒤쪽 마디가 같은 파일을 찾아(findBySuffix) 가장 잘 맞는 것을 연다.
// 로그에는 종류·크기·확장자만 남기고 경로·파일 이름·글은 남기지 않는다.
import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { z } from 'zod'
import type { AgentShow } from '../../shared/api'
import { AppError } from '../../shared/codes'
import { kindOf } from '../files/preview'
import type { CommandRegistry } from './commands'
import type { ModuleLogger } from './log'
import { makeLink } from './links'

export const SHOW_MAX_CHARS = 200_000
/** 한 번에 보여 줄 수 있는 파일 수 */
export const SHOW_MAX_FILES = 24

/** work: 작업 탭의 실행(agent-<ID>)이 부름. 화면은 탭을 옮기지 않고 작업 탭 오른쪽 칸에 쌓는다 */
export type ShowRequest = ({ kind: 'file'; title: string; link: string } | { kind: 'markdown'; title: string; text: string } | { kind: 'link'; title: string; link: string } | { kind: 'files'; title: string; items: Extract<AgentShow, { kind: 'file' }>[] }) & { work?: true }

export interface ShowDeps {
  /** 부른 터미널(또는 작업 탭 실행 agent-<ID>)의 폴더들. 앞의 것부터 상대 경로를 풀어 본다(터미널은 셸이 알린 지금 폴더, 셸이 뜬 폴더 순). 모르면 빈 목록 */
  foldersOf(term: string | undefined): string[]
  /** 노트 폴더들(기본 노트 폴더와 더한 폴더) */
  noteRoots(): string[]
  /** 경로를 파일 ID로(파일 등록부). 이름은 등록부가 기억한다 */
  fileId(path: string): string
  /** 화면에 띄운다(이벤트 ui.show) */
  show(req: ShowRequest): void
  /** 작업 탭 실행이 보여 준 것을 그 차례에 남긴다. 대화 화면의 답 아래에 보이면 true(그림은 거기서 바로 보이므로 옆 칸에 또 띄우지 않는다) */
  keep?(term: string, items: AgentShow[]): boolean
  /** 앱 링크가 가리키는 것의 제목 */
  titleOf?(link: string): string | undefined
  log: ModuleLogger
}

const LINK = /^krillspace:\/\/[a-z]+\/[A-Za-z0-9~_.-]{1,200}$/

/** base 안(같거나 아래)인가 */
export function inside(base: string, p: string): boolean {
  const r = relative(base, p)
  return r === '' || (!isAbsolute(r) && r.split(sep)[0] !== '..')
}

/** 글 속의 경로를 실제 파일 경로로. ~는 홈, 상대 경로는 bases를 앞에서부터 기준으로 삼아 처음 있는 것. 없거나 파일이 아니면 CORE-0021 */
export async function resolveFile(path: string, bases: string[]): Promise<string> {
  const raw = path.trim().replace(/^["'`]|["'`]$/g, '')
  const expanded = raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\') ? join(homedir(), raw.slice(1)) : raw
  if (!isAbsolute(expanded) && !bases.length) throw new AppError('CORE-0021', { reason: 'base' })
  const tries = isAbsolute(expanded) ? [resolve(expanded)] : bases.map((b) => resolve(b, expanded))
  let dir = false
  let cause: unknown
  for (const abs of tries) {
    try {
      const real = await realpath(abs)
      if ((await stat(real)).isFile()) return real
      dir = true
    } catch (e) {
      cause = e
    }
  }
  throw new AppError('CORE-0021', { reason: dir ? 'dir' : 'missing', tried: tries.length }, cause)
}

/** 아래로 찾을 때 들어가지 않는 폴더 */
const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', '.venv', 'venv', '__pycache__', '.cache', 'Library', 'AppData', '$RECYCLE.BIN'])
const WALK_MAX_ENTRIES = 40_000
const WALK_MAX_DEPTH = 8
const WALK_MAX_MS = 1500

/**
 * 글 속의 경로와 이름이 같고 뒤쪽 마디가 가장 많이 겹치는 파일을 bases 아래에서 찾는다(없으면 undefined).
 * 첫 마디는 잘린 조각일 수 있으므로 끝이 같기만 하면 겹친 것으로 친다. 같은 만큼 겹치면 가장 최근에 고친 파일.
 */
export async function findBySuffix(path: string, bases: string[], limit = { entries: WALK_MAX_ENTRIES, ms: WALK_MAX_MS }): Promise<string | undefined> {
  const segs = path
    .trim()
    .replace(/^["'`]|["'`]$/g, '')
    .split(/[\\/]+/)
    .filter((s) => s && s !== '.' && s !== '..' && s !== '~' && !/^[A-Za-z]:$/.test(s))
  const name = segs.at(-1)?.toLowerCase()
  if (!name) return undefined
  const want = segs.slice(0, -1).map((s) => s.toLowerCase())
  const until = Date.now() + limit.ms
  let seen = 0
  let best: { path: string; score: number; mtime: number } | undefined
  const visited = new Set<string>()
  for (const base of bases) {
    let level = [base]
    for (let depth = 0; depth <= WALK_MAX_DEPTH && level.length; depth++) {
      const next: string[] = []
      for (const dir of level) {
        if (visited.has(dir)) continue
        visited.add(dir)
        if (seen > limit.entries || Date.now() > until) return best?.path
        const list = await readdir(dir, { withFileTypes: true }).catch(() => [])
        seen += list.length
        for (const e of list) {
          if (e.isDirectory()) {
            if (!SKIP_DIRS.has(e.name) && !(e.name.startsWith('.') && e.name !== '.claude')) next.push(join(dir, e.name))
            continue
          }
          if (!e.isFile() || e.name.toLowerCase() !== name) continue
          const full = join(dir, e.name)
          // 위쪽 폴더 이름이 글 속의 마디와 뒤에서부터 몇 개 겹치는가
          const dirs = relative(base, dir).split(sep).filter(Boolean).map((s) => s.toLowerCase())
          let score = 0
          while (score < want.length && score < dirs.length) {
            const w = want[want.length - 1 - score]!
            const have = dirs[dirs.length - 1 - score]!
            // 글의 맨 앞 마디는 잘린 조각일 수 있다
            if (have === w || (score === want.length - 1 && have.endsWith(w))) score++
            else break
          }
          const mtime = (await stat(full).catch(() => undefined))?.mtimeMs ?? 0
          if (!best || score > best.score || (score === best.score && mtime > best.mtime)) best = { path: full, score, mtime }
        }
      }
      level = next
    }
  }
  return best?.path
}

export function registerShow(commands: CommandRegistry, d: ShowDeps): void {
  const realOf = async (p: string) => realpath(p).catch(() => p)

  commands.register({
    id: 'ui.show',
    title: 'Show to the user',
    module: 'ui',
    // 화면에 보여 주기만 한다(데이터를 바꾸지 않음): 승인 없이
    readOnly: true,
    help:
      '터미널은 글자만 보이므로, 만든 문서·그림·표·보고서를 사용자에게 보여 줄 때 이것을 부른다. 앱 화면 오른쪽의 미리보기 칸에 뜬다(작업 탭 대화에서 부르면 답 아래에 그림은 펼쳐지고 문서는 카드로 남는다). ' + // i18n-ok
      '그림이 여러 장이면 files로 한 번에 준다. 답에 그림 주소나 ![]()를 적어도 사용자에게는 그림이 보이지 않으니, 파일로 저장한 뒤 이것으로 보여 준다. ' + // i18n-ok
      '하나만 준다: files(파일 경로 여러 개, 24개까지), file(파일 경로. 상대 경로는 지금 작업 폴더 기준이고, 작업 폴더나 노트 폴더 안의 파일만. 마크다운·그림·PDF·Word·Excel·PowerPoint·한글·글자 파일), ' + // i18n-ok
      'markdown(마크다운 글을 그대로 보여 줌. 표·목록·코드 블록), link(krillspace:// 링크: 노트·파일·채널을 앱에서 엶). title은 칸의 제목.', // i18n-ok
    args: z
      .object({
        title: z.string().max(120).optional(),
        file: z.string().min(1).max(1024).optional(),
        files: z.array(z.string().min(1).max(1024)).min(1).max(SHOW_MAX_FILES).optional(),
        markdown: z.string().min(1).max(SHOW_MAX_CHARS).optional(),
        link: z.string().regex(LINK).optional(),
      })
      .refine((a) => [a.file, a.files, a.markdown, a.link].filter((x) => x !== undefined).length === 1, { message: 'Give exactly one of file, files, markdown, link' }),
    run: async (a, ctx): Promise<{ shown: true; kind: ShowRequest['kind']; count?: number }> => {
      const title = a.title?.trim() ?? ''
      const agent = ctx.term?.startsWith('agent-') ? ctx.term : undefined
      const work = agent ? ({ work: true } as const) : {}
      const keep = (items: AgentShow[]) => !!agent && !!d.keep?.(agent, items)
      if (a.markdown !== undefined) {
        keep([{ kind: 'markdown', title, text: a.markdown }])
        d.show({ kind: 'markdown', title, text: a.markdown, ...work })
        d.log.info('ui.shown', { opId: ctx.opId, kind: 'markdown', chars: a.markdown.length })
        return { shown: true, kind: 'markdown' }
      }
      if (a.link !== undefined) {
        keep([{ kind: 'link', title: title || d.titleOf?.(a.link) || '', link: a.link }])
        d.show({ kind: 'link', title, link: a.link, ...work })
        d.log.info('ui.shown', { opId: ctx.opId, kind: 'link' })
        return { shown: true, kind: 'link' }
      }
      const bases = d.foldersOf(ctx.term)
      const paths = a.files ?? [a.file!]
      const reals = await Promise.all(paths.map((p) => resolveFile(p, bases)))
      // AI가 보여 줄 수 있는 것은 그 AI의 작업 폴더와 노트 폴더 안의 파일뿐
      const allowed = await Promise.all([...bases, ...d.noteRoots()].map(realOf))
      if (!reals.every((real) => allowed.some((b) => inside(b, real)))) throw new AppError('CORE-0022', { folders: allowed.length })
      const items = [...new Set(reals)].map((real) => {
        const name = basename(real).normalize('NFC')
        const id = d.fileId(real)
        d.log.info('ui.shown', { opId: ctx.opId, kind: 'file', file: id, ext: extname(real).slice(1, 9).toLowerCase() })
        return { kind: 'file' as const, title: a.file !== undefined && title ? title : name, link: makeLink('file', id), ...(kindOf(name) === 'image' ? { image: true } : {}) }
      })
      const kept = keep(items)
      // 터미널에서 부른 여러 장은 오른쪽 칸에 한꺼번에
      if (!agent && items.length > 1) d.show({ kind: 'files', title, items })
      // 옆 칸은 새것을 앞에 두므로 거꾸로 보내 첫 파일이 앞에 오게 한다
      else for (const x of [...items].reverse()) if (!(kept && x.image)) d.show({ kind: 'file', title: a.file !== undefined ? title : x.title, link: x.link, ...work })
      return { shown: true, kind: 'file', ...(a.files ? { count: items.length } : {}) }
    },
  })

  commands.register({
    id: 'ui.openPath',
    title: 'Open a path from the terminal',
    module: 'ui',
    readOnly: true,
    // 터미널 글 속의 경로를 사용자가 누른 때만(경로를 받는 명령이라 화면 전용)
    uiOnly: true,
    // term: 터미널 ID, 또는 AI 탭의 답에 나온 경로면 그 실행(agent-<실행 ID>)
    args: z.object({ term: z.string().min(1).max(64), path: z.string().min(1).max(1024) }),
    run: async (a, ctx): Promise<{ link: string }> => {
      const bases = d.foldersOf(a.term)
      let guessed = false
      const real = await resolveFile(a.path, bases).catch(async (e: unknown) => {
        // 글 속의 경로가 잘렸거나 다른 폴더 기준일 수 있다: 그 폴더들 아래에서 이름과 뒤쪽 마디로 찾는다
        const found = await findBySuffix(a.path, bases)
        if (!found) throw e
        guessed = true
        return realpath(found).catch(() => found)
      })
      const id = d.fileId(real)
      d.log.info('ui.path.opened', { opId: ctx.opId, file: id, ext: extname(real).slice(1, 9).toLowerCase(), guessed })
      return { link: makeLink('file', id) }
    },
  })
}
