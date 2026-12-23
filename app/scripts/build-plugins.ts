// 기본 제공 플러그인을 만든다: plugins-src의 원본 → resources/plugins/<ID>/ (앱이 그대로 읽는 폴더)
// 일정 플러그인 두 개(gcal, outlook)는 공통 코드(common/)에 서비스별 연결부(provider.js)와 설명서(plugin.json)만 다르다.
//   main.js    = i18n.js + common.js + provider.js + core.js (코드 플러그인은 스크립트 하나만 띄우므로 합친다)
//   화면       = index.html, panel.css, i18n.js, common.js, provider.js, panel.js
// i18n.js는 플러그인 안의 작은 사전이다(영어 소스 → 한국어). 언어는 앱이 krillspace.locale로 알려 준다.
// 명령 목록은 calendar/commands.json 하나를 두 설명서에 넣고, 서비스에만 있는 명령은 <ID>/commands.json에서 더한다.
// GitHub 플러그인(github/)은 따로 만든다: 코드는 i18n.js + gh.js + core.js. Atlassian(atlassian/)도 같은 모양(i18n.js + at.js + core.js).
// 요청 현황판(requests/)은 화면뿐인 플러그인이라(코드 없음) 파일을 그대로 옮긴다.
// DB(db/)는 앱형 화면뿐이다(연결과 실행은 앱 본체 src/main/db). SQL 편집기(editor.js)는 CodeMirror를 esbuild로 묶어 한 파일로 만든다.
// 결과 폴더는 지우고 다시 만든다. test/builtin-plugins.test.ts가 결과가 원본과 맞는지 본다.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildSync } from 'esbuild'

export const CALENDARS = ['gcal', 'outlook'] as const
/** 기본 제공 플러그인 모두 */
export const BUILTINS = [...CALENDARS, 'github', 'atlassian', 'requests', 'deadlines', 'db'] as const

export function buildPlugins(root: string, out: string): string[] {
  const src = join(root, 'plugins-src', 'calendar')
  const read = (...p: string[]) => readFileSync(join(src, ...p), 'utf8')
  const commands = JSON.parse(read('commands.json')) as unknown[]
  const written: string[] = []
  for (const id of CALENDARS) {
    const dir = join(out, id)
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    // 서비스에만 있는 명령(예: Google Drive의 fileText)은 <ID>/commands.json에 두고 뒤에 붙인다
    const own = existsSync(join(src, id, 'commands.json')) ? (JSON.parse(read(id, 'commands.json')) as unknown[]) : []
    const manifest = { ...(JSON.parse(read(id, 'plugin.json')) as Record<string, unknown>), commands: [...commands, ...own] }
    const files: Record<string, string> = {
      'plugin.json': JSON.stringify(manifest, null, 2) + '\n',
      'main.js': ['common/i18n.js', 'common/common.js', `${id}/provider.js`, 'common/core.js'].map((f) => `// ---- ${f} ----\n${read(...f.split('/'))}`).join('\n'),
      'index.html': read('common', 'index.html'),
      'panel.css': read('common', 'panel.css'),
      'panel.js': read('common', 'panel.js'),
      'i18n.js': read('common', 'i18n.js'),
      'common.js': read('common', 'common.js'),
      'provider.js': read(id, 'provider.js'),
    }
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, name), text)
      written.push(`${id}/${name}`)
    }
  }
  // GitHub: 코드는 i18n.js + gh.js + core.js를 합친 main.js, 화면은 그대로
  const gh = join(root, 'plugins-src', 'github')
  const ghRead = (f: string) => readFileSync(join(gh, f), 'utf8')
  const ghDir = join(out, 'github')
  rmSync(ghDir, { recursive: true, force: true })
  mkdirSync(ghDir, { recursive: true })
  const ghFiles: Record<string, string> = {
    'plugin.json': ghRead('plugin.json'),
    'main.js': ['i18n.js', 'gh.js', 'core.js'].map((f) => `// ---- ${f} ----\n${ghRead(f)}`).join('\n'),
    'index.html': ghRead('index.html'),
    'panel.css': ghRead('panel.css'),
    'panel.js': ghRead('panel.js'),
    'i18n.js': ghRead('i18n.js'),
    'gh.js': ghRead('gh.js'),
  }
  for (const [name, text] of Object.entries(ghFiles)) {
    writeFileSync(join(ghDir, name), text)
    written.push(`github/${name}`)
  }
  // Atlassian: GitHub와 같은 모양(코드는 i18n.js + at.js + core.js)
  const at = join(root, 'plugins-src', 'atlassian')
  const atRead = (f: string) => readFileSync(join(at, f), 'utf8')
  const atDir = join(out, 'atlassian')
  rmSync(atDir, { recursive: true, force: true })
  mkdirSync(atDir, { recursive: true })
  const atFiles: Record<string, string> = {
    'plugin.json': atRead('plugin.json'),
    'main.js': ['i18n.js', 'at.js', 'core.js'].map((f) => `// ---- ${f} ----\n${atRead(f)}`).join('\n'),
    'index.html': atRead('index.html'),
    'panel.css': atRead('panel.css'),
    'panel.js': atRead('panel.js'),
    'i18n.js': atRead('i18n.js'),
    'at.js': atRead('at.js'),
  }
  for (const [name, text] of Object.entries(atFiles)) {
    writeFileSync(join(atDir, name), text)
    written.push(`atlassian/${name}`)
  }
  // 요청 현황판: 채널 탭 화면뿐이다. 그대로 옮긴다
  const rq = join(root, 'plugins-src', 'requests')
  const rqDir = join(out, 'requests')
  rmSync(rqDir, { recursive: true, force: true })
  mkdirSync(rqDir, { recursive: true })
  for (const name of ['plugin.json', 'index.html', 'board.css', 'board.js', 'i18n.js']) {
    writeFileSync(join(rqDir, name), readFileSync(join(rq, name), 'utf8'))
    written.push(`requests/${name}`)
  }
  // 일정·마감: 대화 위 위젯과 입력 칸 창뿐이다. 그대로 옮긴다
  const dl = join(root, 'plugins-src', 'deadlines')
  const dlDir = join(out, 'deadlines')
  rmSync(dlDir, { recursive: true, force: true })
  mkdirSync(dlDir, { recursive: true })
  for (const name of ['plugin.json', 'widget.html', 'widget.js', 'free.html', 'free.js', 'common.js', 'style.css']) {
    writeFileSync(join(dlDir, name), readFileSync(join(dl, name), 'utf8'))
    written.push(`deadlines/${name}`)
  }
  // DB: 화면 파일은 그대로, 편집기는 묶는다
  const db = join(root, 'plugins-src', 'db')
  const dbDir = join(out, 'db')
  rmSync(dbDir, { recursive: true, force: true })
  mkdirSync(dbDir, { recursive: true })
  for (const name of ['plugin.json', 'index.html', 'app.css', 'app.js', 'i18n.js', 'layout.js', 'project.html', 'project.js']) {
    writeFileSync(join(dbDir, name), readFileSync(join(db, name), 'utf8'))
    written.push(`db/${name}`)
  }
  const bundle = buildSync({ entryPoints: [join(db, 'editor.js')], bundle: true, format: 'iife', minify: true, write: false, target: 'chrome120', legalComments: 'none', absWorkingDir: root, logLevel: 'silent' })
  writeFileSync(join(dbDir, 'editor.js'), bundle.outputFiles[0]!.text)
  written.push('db/editor.js')
  return written
}

if (process.argv[1]?.endsWith('build-plugins.ts')) {
  const root = join(import.meta.dirname, '..')
  const files = buildPlugins(root, join(root, 'resources', 'plugins'))
  console.log(`기본 제공 플러그인 ${BUILTINS.length}개, 파일 ${files.length}개`) // i18n-ok 개발 도구의 출력
}
