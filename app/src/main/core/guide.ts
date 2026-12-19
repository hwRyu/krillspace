// 사용 안내 노트. 앱과 함께 배포하는 resources/guide의 md를 노트 폴더에 노트로 만든다.
// 처음 켤 때 한 번 만들어 열고(settings.guideShown), 그 뒤에는 명령 팔레트의 "사용 안내 열기"로 다시 연다(지웠으면 다시 만든다).
// 글은 화면 언어를 따른다: 영어는 ….md, 한국어는 ….ko.md(노트 이름은 같음). 저장소에서 두 글을 오가는 둘째 줄의 링크는 노트에서는 뺀다.
// 사용자가 고친 안내 노트는 덮어쓰지 않는다: 같은 경로의 노트가 있으면 그 노트를 연다.
// 앱이 스스로 만드는 파일·폴더 이름은 영어로 둔다(안의 글은 한국어여도). 예전 한국어 이름은 켤 때 영어로 바꾼다(renameLegacy).
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AppError } from '../../shared/codes'
import type { NoteDoc, NoteMeta } from '../../shared/api'
import { getLang, LANGS, type Lang } from '../../shared/i18n'

export const GUIDE_TITLE = 'Krillspace Guide'
/** 0.2.17까지의 안내 노트 이름 */
export const LEGACY_GUIDE_TITLE = 'Krillspace 사용 안내' // i18n-ok 예전 이름
const localized = (resources: string, name: string, lang: Lang): string => join(resources, 'guide', `${name}${lang === 'ko' ? '.ko' : ''}.md`)
export const guideFile = (resources: string, lang: Lang = getLang()): string => localized(resources, GUIDE_TITLE, lang)

export interface GuideNotes {
  list(): NoteMeta[]
  create(title?: string, content?: string): NoteMeta
}

/** 업무의 기억 노트를 두는 폴더(노트 폴더 맨 위) */
export const MEMORY_FOLDER = 'AI memory'
/** 0.2.17까지의 기억 폴더 이름(화면 언어로 정했다) */
export const LEGACY_MEMORY_FOLDERS = ['AI 기억'] // i18n-ok 예전 이름
/** 기억 노트 이름 */
export const memoryTitle = (project?: string): string => (project ? `Memory - ${project}` : 'Memory')

export interface LegacyNotes extends GuideNotes {
  folders(): string[]
  renameFolder(path: string, name: string): string
  rename(id: string, title: string): NoteMeta
}

/**
 * 예전 판이 한국어로 만든 이름을 영어로 바꾼다(켤 때마다 불러도 된다: 바꿀 것이 없으면 아무것도 하지 않음).
 * 노트 ID는 그대로라 기억 노트를 잇는 설정과 링크가 그대로 산다. 같은 영어 이름이 이미 있으면 그것은 건너뛴다.
 * 돌려주는 값은 바꾼 수(로그용)
 */
export function renameLegacy(notes: LegacyNotes): number {
  let n = 0
  const folders = notes.folders()
  for (const old of LEGACY_MEMORY_FOLDERS) {
    if (!folders.includes(old) || folders.includes(MEMORY_FOLDER)) continue
    notes.renameFolder(old, MEMORY_FOLDER)
    n++
  }
  const list = notes.list()
  const taken = new Set(list.map((m) => m.path))
  const retitle = (m: NoteMeta, title: string, folder: string) => {
    const path = `${folder ? folder + '/' : ''}${title}.md`
    if (taken.has(path)) return
    notes.rename(m.id, title)
    taken.add(path)
    n++
  }
  for (const m of list) {
    if (m.folder === MEMORY_FOLDER && /^기억( - |$)/.test(m.title)) retitle(m, m.title.replace(/^기억/, 'Memory'), m.folder) // i18n-ok 예전 이름
    else if (m.folder === '' && m.title === LEGACY_GUIDE_TITLE) retitle(m, GUIDE_TITLE, '')
    else if (m.folder === '' && m.title.startsWith(`${LEGACY_PLUGIN_GUIDE} (spec `)) retitle(m, PLUGIN_GUIDE_FILE + m.title.slice(LEGACY_PLUGIN_GUIDE.length), '')
  }
  return n
}

/**
 * 플러그인 개발 문서. 플러그인을 만들 사람이 읽거나 AI에게 보여 주는 글이다(설명서 형식, 자리, 권한, 메시지, 예제).
 * 설정 > 플러그인의 "개발 문서 열기"로 노트 폴더에 노트로 만들어 연다. 형식의 판이 오르면 노트 이름이 달라져 새로 만들어진다.
 */
export const PLUGIN_GUIDE_FILE = 'Krillspace Plugin Guide'
export const pluginGuideTitle = (spec: number): string => `${PLUGIN_GUIDE_FILE} (spec ${spec})`
/** 0.2.17까지의 플러그인 개발 문서 노트 이름(판 번호 앞) */
export const LEGACY_PLUGIN_GUIDE = 'Krillspace 플러그인 개발 문서' // i18n-ok 예전 이름
/** 문서 첫 줄 */
export const pluginGuideHeading = (spec: number, lang: Lang = getLang()): string => `# ${lang === 'ko' ? LEGACY_PLUGIN_GUIDE : 'Krillspace Plugin Development Guide'} (spec ${spec})`
export const pluginGuideFile = (resources: string, lang: Lang = getLang()): string => localized(resources, PLUGIN_GUIDE_FILE, lang)

/** 안내 노트의 ID. 노트 폴더 맨 위에 없으면 만든다. title을 주면 그 이름의 노트로(플러그인 개발 문서) */
export function ensureGuide(notes: GuideNotes, read: () => string, title: string = GUIDE_TITLE): string {
  const had = notes.list().find((m) => m.path === `${title}.md`)
  if (had) return had.id
  let text: string
  try {
    text = read()
  } catch (e) {
    throw new AppError('CORE-0023', { sysCode: (e as NodeJS.ErrnoException).code }, e)
  }
  return notes.create(title, text).id
}

/** 다른 언어의 글로 가는 줄을 뺀다(노트 폴더에는 그 파일이 없다) */
const forNote = (text: string): string => text.replace(/^(# .*\n)\n\[(?:한국어|English)\]\([^)\n]*\)\n/, '$1') // i18n-ok 문서의 링크
/**
 * 화면 언어를 바꾸면 안내 노트의 글도 그 언어로 바꾼다(앱은 영어로 시작하므로 처음 만든 안내가 영어다).
 * 배포한 다른 언어의 글과 똑같은 노트만 바꾼다: 사용자가 한 글자라도 고쳤으면 그대로 둔다. 돌려주는 값은 바꾼 수
 */
export function guideToLang(notes: { list(): NoteMeta[]; read(id: string): NoteDoc; absPath(id: string): string }, resources: string, spec: number): number {
  const lang = getLang()
  let n = 0
  for (const [title, file] of [[GUIDE_TITLE, guideFile], [pluginGuideTitle(spec), pluginGuideFile]] as const) {
    const had = notes.list().find((m) => m.path === `${title}.md`)
    if (!had) continue
    const text = (l: Lang) => forNote(readFileSync(file(resources, l), 'utf8'))
    const doc = notes.read(had.id)
    if (!LANGS.some((l) => l.id !== lang && text(l.id) === doc.content)) continue
    // 파일을 바깥에서 고친 것처럼 쓰고 다시 읽게 한다: 열려 있는 편집기도 새 글을 받는다
    writeFileSync(notes.absPath(had.id), text(lang))
    notes.read(had.id)
    n++
  }
  return n
}

export const readGuide = (resources: string) => (): string => forNote(readFileSync(guideFile(resources), 'utf8'))
export const readPluginGuide = (resources: string) => (): string => forNote(readFileSync(pluginGuideFile(resources), 'utf8'))
