// 사용 안내 노트. 앱과 함께 배포하는 resources/guide의 md를 노트 폴더에 노트로 만든다.
// 처음 켤 때 한 번 만들어 열고(settings.guideShown), 그 뒤에는 명령 팔레트의 "사용 안내 열기"로 다시 연다(지웠으면 다시 만든다).
// 사용자가 고친 안내 노트는 덮어쓰지 않는다: 같은 경로의 노트가 있으면 그 노트를 연다.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AppError } from '../../shared/codes'
import type { NoteMeta } from '../../shared/api'

export const GUIDE_TITLE = 'Krillspace 사용 안내' // i18n-ok 안내 글이 한국어라 노트 이름도 한국어
export const guideFile = (resources: string): string => join(resources, 'guide', `${GUIDE_TITLE}.md`)

export interface GuideNotes {
  list(): NoteMeta[]
  create(title?: string, content?: string): NoteMeta
}

/**
 * 플러그인 개발 문서. 플러그인을 만들 사람이 읽거나 AI에게 보여 주는 글이다(설명서 형식, 자리, 권한, 메시지, 예제).
 * 설정 > 플러그인의 "개발 문서 열기"로 노트 폴더에 노트로 만들어 연다. 형식의 판이 오르면 노트 이름이 달라져 새로 만들어진다.
 */
export const PLUGIN_GUIDE_FILE = 'Krillspace 플러그인 개발 문서' // i18n-ok 문서가 한국어라 이름도 한국어
export const pluginGuideTitle = (spec: number): string => `${PLUGIN_GUIDE_FILE} (spec ${spec})`
export const pluginGuideFile = (resources: string): string => join(resources, 'guide', `${PLUGIN_GUIDE_FILE}.md`)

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

export const readGuide = (resources: string) => (): string => readFileSync(guideFile(resources), 'utf8')
export const readPluginGuide = (resources: string) => (): string => readFileSync(pluginGuideFile(resources), 'utf8')
