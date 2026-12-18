import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { NoteMeta } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { ensureGuide, GUIDE_TITLE, renameLegacy, MEMORY_FOLDER, guideFile, PLUGIN_GUIDE_FILE, pluginGuideFile, pluginGuideHeading, pluginGuideTitle } from '../src/main/core/guide'
import { readManifest } from '../src/main/plugins/manager'
import { placesOf } from '../src/main/plugins/manifest'
import { EVENT_PERMISSIONS, PERMISSIONS, PLUGIN_ICONS, PLUGIN_PLACES, PLUGIN_SPEC } from '../src/shared/plugins'

const meta = (id: string, path: string): NoteMeta => ({ id, path, title: path.replace(/\.md$/, ''), folder: '', mtime: 0, size: 0, hash: '' }) as NoteMeta

function fakeNotes(start: NoteMeta[] = []) {
  const list = [...start]
  const made: { title?: string; content?: string }[] = []
  return {
    made,
    list: () => list,
    create: (title?: string, content?: string) => {
      made.push({ title, content })
      const m = meta(`n${list.length + 1}`, `${title}.md`)
      list.push(m)
      return m
    },
  }
}

describe('사용 안내 노트', () => {
  it('없으면 배포한 안내 글로 만들고, 있으면 그 노트를 그대로 쓴다(덮어쓰지 않음)', () => {
    const notes = fakeNotes([meta('x', '다른 노트.md')])
    const id = ensureGuide(notes, () => '# 안내')
    expect(notes.made).toEqual([{ title: GUIDE_TITLE, content: '# 안내' }])
    expect(ensureGuide(notes, () => '바뀐 글')).toBe(id)
    expect(notes.made).toHaveLength(1)
  })

  it('안내 글을 읽지 못하면 CORE-0023', () => {
    const notes = fakeNotes()
    let err: unknown
    try {
      ensureGuide(notes, () => {
        throw Object.assign(new Error('없음'), { code: 'ENOENT' })
      })
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('CORE-0023')
    expect(notes.made).toHaveLength(0)
  })

  it('배포 묶음에 안내 글이 있고, 단축키·연결 방법을 담는다', () => {
    const text = readFileSync(guideFile(join(__dirname, '..', 'resources')), 'utf8')
    expect(text.startsWith('# Krillspace 사용 안내')).toBe(true)
    for (const word of ['⌘/Ctrl+K', 'F6', '공유 폴더', 'WebRTC', '직접 연결']) expect(text).toContain(word)
    expect(readFileSync(join(__dirname, '..', 'electron-builder.yml'), 'utf8')).toContain('resources/guide/**')
  })
})

describe('플러그인 개발 문서', () => {
  const root = join(__dirname, '..')
  const text = readFileSync(pluginGuideFile(join(root, 'resources')), 'utf8')

  it('형식의 판마다 다른 이름의 노트로 만든다(판이 오르면 새 문서가 생긴다)', () => {
    const notes = fakeNotes()
    const id = ensureGuide(notes, () => text, pluginGuideTitle(PLUGIN_SPEC))
    expect(notes.made[0].title).toBe(`${PLUGIN_GUIDE_FILE} (spec ${PLUGIN_SPEC})`)
    expect(ensureGuide(notes, () => text, pluginGuideTitle(PLUGIN_SPEC))).toBe(id)
    expect(ensureGuide(notes, () => text, pluginGuideTitle(PLUGIN_SPEC + 1))).not.toBe(id)
    expect(text.startsWith(pluginGuideHeading(PLUGIN_SPEC))).toBe(true)
  })

  it('문서가 코드와 맞는다: 권한, 이벤트, 아이콘 이름, 자리, 메시지 표시', () => {
    for (const p of Object.keys(PERMISSIONS)) expect(text).toContain(`\`${p}\``)
    for (const e of Object.keys(EVENT_PERMISSIONS)) expect(text).toContain(`\`${e}\``)
    for (const i of PLUGIN_ICONS) expect(text).toContain(`\`${i}\``)
    for (const word of ['`settings`', '`app`', '`channelTab`', '`projectTab`', '`workPanel`', "type: 'draft'", "type: 'context'", 'krillspacePlugin: 1', "type: 'ready'", "type: 'init'", 'krillspace.storage.get', 'krillspace.http.request', 'krillspace.oauth.login', 'krillspace.locale']) expect(text).toContain(word)
  })

  it('문서의 예제가 저장소의 예제 폴더와 글자 하나까지 같고, 그 예제는 설치할 수 있는 묶음이다', () => {
    const dir = join(root, 'examples', 'plugin-hello')
    const lang: Record<string, string> = { 'plugin.json': 'json', 'index.html': 'html', 'hello.css': 'css', 'hello.js': 'js' }
    for (const [name, l] of Object.entries(lang)) {
      const file = readFileSync(join(dir, name), 'utf8')
      expect(text, name).toContain(`\`${name}\`\n\n\`\`\`${l}\n${file}\`\`\`\n`)
    }
    const m = readManifest(dir)
    expect(m.spec).toBe(PLUGIN_SPEC)
    expect(Object.keys(placesOf(m))).toEqual([...PLUGIN_PLACES])
  })
})


describe('앱이 만드는 이름은 영어', () => {
  function legacy(start: { id: string; path: string }[], folders: string[]) {
    const list = start.map((x) => ({ ...meta(x.id, x.path), folder: x.path.includes('/') ? x.path.slice(0, x.path.lastIndexOf('/')) : '', title: x.path.replace(/^.*\//, '').replace(/\.md$/, '') }))
    const fs = [...folders]
    const done: string[] = []
    return {
      done,
      list: () => list,
      folders: () => fs,
      create: () => {
        throw new Error('만들지 않음')
      },
      renameFolder: (from: string, to: string) => {
        done.push(`folder ${from} -> ${to}`)
        fs[fs.indexOf(from)] = to
        for (const m of list) if (m.folder === from) Object.assign(m, { folder: to, path: `${to}/${m.title}.md` })
        return to
      },
      rename: (id: string, title: string) => {
        const m = list.find((x) => x.id === id)!
        done.push(`note ${m.title} -> ${title}`)
        Object.assign(m, { title, path: `${m.folder ? m.folder + '/' : ''}${title}.md` })
        return m
      },
    }
  }

  it('예전 한국어 이름(AI 기억 폴더, 기억 노트, 안내 노트, 개발 문서)을 영어로 바꾸고, 두 번째는 아무것도 하지 않는다', () => {
    const n = legacy(
      [
        { id: 'm1', path: 'AI 기억/기억 - 견적.md' },
        { id: 'm2', path: 'AI 기억/기억.md' },
        { id: 'm3', path: 'AI 기억/내가 쓴 메모.md' },
        { id: 'g', path: 'Krillspace 사용 안내.md' },
        { id: 'p', path: 'Krillspace 플러그인 개발 문서 (spec 8).md' },
        { id: 'u', path: '회의/기억 - 남길 것.md' },
      ],
      ['AI 기억', '회의'],
    )
    expect(renameLegacy(n)).toBe(5)
    expect(n.done).toEqual([
      `folder AI 기억 -> ${MEMORY_FOLDER}`,
      'note 기억 - 견적 -> Memory - 견적',
      'note 기억 -> Memory',
      `note Krillspace 사용 안내 -> ${GUIDE_TITLE}`,
      `note Krillspace 플러그인 개발 문서 (spec 8) -> ${PLUGIN_GUIDE_FILE} (spec 8)`,
    ])
    expect(renameLegacy(n)).toBe(0)
  })

  it('같은 영어 이름이 이미 있으면 건너뛴다(덮어쓰지 않음)', () => {
    const n = legacy(
      [
        { id: 'g', path: 'Krillspace 사용 안내.md' },
        { id: 'g2', path: `${GUIDE_TITLE}.md` },
        { id: 'm1', path: 'AI 기억/기억.md' },
      ],
      ['AI 기억', MEMORY_FOLDER],
    )
    expect(renameLegacy(n)).toBe(0)
    expect(n.done).toEqual([])
  })
})
