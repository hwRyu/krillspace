// 플러그인 개발 문서의 "부록: 부를 수 있는 명령 전체"를 만든다.
//   npx tsx scripts/plugin-ref.ts          앱(out/, 먼저 electron-vite build)을 잠깐 띄워 명령 목록을 받아 문서의 부록을 다시 쓴다
//   npx tsx scripts/plugin-ref.ts --check  다시 쓰지 않고, 문서가 코드와 다르면 실패한다
// 한국어 문서(….ko.md)와 영어 문서(….md)를 함께 쓴다. 명령의 설명은 코드에 한국어로 있어, 영어는 scripts/plugin-ref.en.json(한국어 → 영어)에서 찾는다.
// 설명을 새로 쓰거나 고치면 그 표에도 더한다(빠지면 여기서 멈추고 빠진 글을 보여 준다).
// 앱 명령은 실제로 등록된 것에서(KRILLSPACE_DUMP_COMMANDS, src/main/plugins/reference.ts), 기본 제공 코드 플러그인의 도구는
// resources/plugins/*/plugin.json의 commands에서 읽는다. e2e도 같은 비교를 한다(renderRef, applyRef).

import { mkdtempSync, readdirSync, readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CommandRef } from '../src/main/plugins/reference'
import { main as koMain } from '../src/shared/locales/ko/main'

export type RefLang = 'ko' | 'en'
export const DOC_PATHS: Record<RefLang, string> = {
  ko: join(__dirname, '../resources/guide/Krillspace Plugin Guide.ko.md'),
  en: join(__dirname, '../resources/guide/Krillspace Plugin Guide.md'),
}
const EN_PATH = join(__dirname, 'plugin-ref.en.json')
const PLUGINS_DIR = join(__dirname, '../resources/plugins')
const MARKS: Record<RefLang, [string, string]> = {
  ko: ['<!-- 명령 부록: scripts/plugin-ref.ts가 만든다. 손으로 고치지 않는다 -->', '<!-- 명령 부록 끝 -->'],
  en: ['<!-- Command reference: made by scripts/plugin-ref.ts. Do not edit by hand -->', '<!-- End of command reference -->'],
}

/** 권한의 차례와 묶음 제목 */
const GROUPS: [string, Record<RefLang, string>][] = [
  ['always', { ko: '권한 없이', en: 'No permission needed' }],
  ['notes.read', { ko: '내 노트 읽기·찾기', en: 'read and search your notes' }],
  ['notes.write', { ko: '내 노트 만들기·고치기', en: 'create and edit your notes' }],
  ['files.read', { ko: '파일 찾기와 읽기', en: 'find and read files' }],
  ['files.write', { ko: '파일 링크 만들기', en: 'create file links' }],
  ['chat.read', { ko: '채팅과 공유 노트 읽기(열어 준 워크스페이스만)', en: 'read chat and shared notes (only workspaces opened to the plugin)' }],
  ['chat.write', { ko: '채팅에 쓰기, 공유 노트 고치기(열어 준 워크스페이스만)', en: 'post in chat and edit shared notes (only workspaces opened to the plugin)' }],
  ['calendar.read', { ko: '일정 읽기', en: 'read events' }],
  ['calendar.write', { ko: '일정 만들기·고치기·지우기', en: 'create, edit and delete events' }],
  ['calendar.tag', { ko: '일정을 업무에 붙이고 떼기', en: 'link events to projects and unlink them' }],
  ['tasks.read', { ko: '할 일 읽기', en: 'read tasks' }],
  ['tasks.write', { ko: '할 일 만들기·고치기·지우기', en: 'create, edit and delete tasks' }],
  ['projects.read', { ko: '업무 목록과 설정 읽기', en: 'read the project list and settings' }],
  ['work.read', { ko: '업무의 작업 폴더 읽기(spec 11, 플러그인 화면과 main만)', en: 'read the work folder of a project (spec 11, plugin screens and main only)' }],
  ['term.read', { ko: '터미널 목록과 출력 읽기', en: 'read the terminal list and output' }],
  ['diag.read', { ko: '앱의 로그와 오류 읽기', en: 'read the app logs and errors' }],
]

/** 부록의 틀에 쓰는 글 */
const WORDS = {
  ko: {
    count: (lo: unknown, hi: unknown) => `${lo}–${hi}개`,
    key: '이름',
    from: (t: string, lo: unknown) => `${t} ${lo} 이상`,
    iso: 'string (ISO 시각)',
    hex: 'string (32자리 16진수 ID)',
    max: (n: unknown) => `string (${n}자까지)`,
    read: '읽기',
    write: '쓰기',
    noArgs: '- 인자 없음: `{}`',
    def: '기본',
    wsList: '`init`의 `workspaces`에 든 ID',
    tools: (a: string) => `${a}.* 명령`,
    toolsOf: (perm: string, name: string) => `\`${perm}\`: 기본 제공 ${name} 플러그인의 도구`,
    db: 'DB의 안전 장치가 그대로 걸립니다(6장): 조회만(임시 테이블은 예외), 프로시저는 체크한 것만 매번 승인을 받고, 돌려주는 행은 그 데이터 소스의 "AI 행 수"까지입니다. `source`는 `db.sources`의 `id`입니다.',
    plugin: (id: string, first: string) => `부를 때의 이름은 \`plugin.${id}.<이름>\`입니다(예: \`plugin.${id}.${first}\`). 사용자가 그 플러그인에 로그인해 두어야 합니다.`,
    head: [
      '## 부록: 부를 수 있는 명령 전체',
      '',
      '플러그인이 `call`(화면) 또는 `krillspace.call`(코드)로 부를 수 있는 것을 **빠짐없이** 적은 목록입니다. 앱의 코드에서 만든 것이라 여기에 없는 명령은 없습니다.',
      '',
      '- 읽는 법: `- 이름? — 형식: 설명`. 이름 뒤에 `?`가 있으면 넣지 않아도 됩니다. `integer 1–50`은 1부터 50까지의 정수입니다.',
      '- 답의 모양은 6장의 "자주 쓰는 명령의 인자와 답" 표와 9장에 있습니다. 거기 없는 명령은 한 번 불러 보고 `JSON.stringify`로 찍어 확인합니다.',
      '- 설명은 AI에게 보이는 글을 옮긴 것입니다. 그 안에 밑줄이 든 이름(예: `ws_members`, `ai_projectFile`)이 나오면 AI만 쓰는 도구라 플러그인은 부를 수 없습니다.',
      '- 쓰기 명령은 AI가 그 플러그인의 명령을 부를 때 승인을 받습니다(6장). 채팅·공유 노트 명령의 `ws`는 열어 준 워크스페이스여야 합니다.',
      '',
    ],
  },
  en: {
    count: (lo: unknown, hi: unknown) => `${lo}–${hi} items`,
    key: 'name',
    from: (t: string, lo: unknown) => `${t} ${lo} or more`,
    iso: 'string (ISO time)',
    hex: 'string (32-digit hex ID)',
    max: (n: unknown) => `string (up to ${n} characters)`,
    read: 'read',
    write: 'write',
    noArgs: '- No arguments: `{}`',
    def: 'default',
    wsList: 'an ID from `workspaces` in `init`',
    tools: (a: string) => `${a}.* commands`,
    toolsOf: (perm: string, name: string) => `\`${perm}\`: tools of the built-in ${name} plugin`,
    db: 'The safeguards of the Databases plugin apply as they are (chapter 6): queries that read only (temporary tables excepted), only the procedures that are checked and with approval every time, and no more rows than the "AI rows" setting of that data source. `source` is the `id` from `db.sources`.',
    plugin: (id: string, first: string) => `Call these as \`plugin.${id}.<name>\` (for example \`plugin.${id}.${first}\`). The user has to be signed in to that plugin.`,
    head: [
      '## Appendix: every command you can call',
      '',
      'This is the **complete** list of what a plugin can call with `call` (screens) or `krillspace.call` (code). It is made from the code of the app, so there is no command that is missing here.',
      '',
      '- How to read it: `- name? — type: description`. A `?` after the name means you can leave it out. `integer 1–50` is a whole number from 1 to 50.',
      '- The shape of the answers is in the table of common commands in chapter 6 and in chapter 9. For a command that is not there, call it once and print the answer with `JSON.stringify`.',
      '- The descriptions are the text shown to the AI. A name with an underscore in them (such as `ws_members` or `ai_projectFile`) is a tool only the AI can use, so a plugin cannot call it.',
      '- Write commands need approval when the AI calls the command of your plugin (chapter 6). The `ws` of chat and shared note commands has to be a workspace opened to the plugin.',
      '',
    ],
  },
}

/** 코드에 있는 한국어 설명의 영어(표에 없으면 missing에 모아 두었다가 한꺼번에 알린다) */
const enText: Record<string, string> = existsSync(EN_PATH) ? (JSON.parse(readFileSync(EN_PATH, 'utf8')) as Record<string, string>) : {}
const missing = new Set<string>()
function say(text: string, lang: RefLang): string {
  if (lang === 'ko' || !/[가-힣]/.test(text)) return text
  const en = enText[text]
  if (!en) missing.add(text)
  return en ?? text
}

type Schema = Record<string, unknown>

/** JSON Schema 한 값을 짧은 글로(예: `integer 1–50`, `'open' | 'done'`, `string[]`) */
export function typeText(s: Schema | undefined, lang: RefLang = 'ko'): string {
  const w = WORDS[lang]
  if (!s || typeof s !== 'object') return 'any'
  const any = (s['anyOf'] ?? s['oneOf']) as Schema[] | undefined
  if (any) return [...new Set(any.map((x) => typeText(x, lang)))].join(' | ')
  if ('const' in s) return JSON.stringify(s['const'])
  const en = s['enum'] as unknown[] | undefined
  if (en) return en.map((v) => JSON.stringify(v)).join(' | ')
  const t = s['type']
  if (Array.isArray(t)) return t.join(' | ')
  if (t === 'array') {
    const inner = typeText(s['items'] as Schema, lang)
    const n = [s['minItems'], s['maxItems']]
    return `${/[ |]/.test(inner) ? `(${inner})` : inner}[]${n[1] !== undefined ? ` (${w.count(n[0] ?? 0, n[1])})` : ''}`
  }
  if (t === 'object') {
    const props = s['properties'] as Record<string, Schema> | undefined
    if (!props || !Object.keys(props).length) return s['additionalProperties'] ? `{ [${w.key}]: ${typeText(s['additionalProperties'] as Schema, lang)} }` : '{}'
    const req = new Set((s['required'] as string[] | undefined) ?? [])
    return `{ ${Object.entries(props)
      .map(([k, v]) => `${k}${req.has(k) ? '' : '?'}: ${typeText(v, lang)}`)
      .join(', ')} }`
  }
  if (t === 'integer' || t === 'number') {
    const lo = s['minimum'] ?? s['exclusiveMinimum']
    // 정수의 한계(MAX_SAFE_INTEGER 등)는 사실상 위 끝이 없는 것이다
    const hi = typeof s['maximum'] === 'number' && s['maximum'] >= 2 ** 31 ? undefined : (s['maximum'] ?? s['exclusiveMaximum'])
    if (lo !== undefined && hi === undefined) return w.from(t, lo)
    return lo !== undefined || hi !== undefined ? `${t} ${lo ?? ''}–${hi ?? ''}` : String(t)
  }
  if (t === 'string') {
    if (s['format'] === 'date-time' || s['format'] === 'datetime') return w.iso
    if (typeof s['pattern'] === 'string' && /\[0-9a-f\]\{32\}/.test(s['pattern'])) return w.hex
    // 아주 긴 한도(본문 등)는 적지 않는다
    return typeof s['maxLength'] === 'number' && s['maxLength'] <= 100_000 ? w.max(s['maxLength']) : 'string'
  }
  return typeof t === 'string' ? t : 'any'
}

/**
 * 설명 글을 플러그인이 부르는 이름으로: AI에게 보이는 도구 이름(note_read, db_columns)을 명령 ID(note.read)로,
 * "db_ 도구"처럼 묶음을 가리키는 것은 "db.* 명령"으로
 */
export function pluginNames(text: string, ids: ReadonlySet<string>, lang: RefLang = 'ko'): string {
  const w = WORDS[lang]
  return text
    // 플러그인은 워크스페이스 목록을 부르지 않고 init에서 받는다
    .replace(/\bws_list의 id\b|\b(?:the |an )?id from ws_list\b/g, w.wsList)
    .replace(/\b([a-z]+)_([a-zA-Z]+)\b/g, (m, a: string, b: string) => (ids.has(`${a}.${b}`) ? `${a}.${b}` : m))
    .replace(/\b([a-z]+)_ (?:도구|tools\b)/g, (m, a: string) => ([...ids].some((id) => id.startsWith(`${a}.`)) ? w.tools(a) : m))
}

/** 한 명령의 글: 제목 줄, 설명, 인자 목록. 설명이 없으면 제목(한국어 사전에 있으면 한국어) */
function commandText(o: { name: string; readOnly: boolean; title: string; help?: string; schema: Schema }, ids: ReadonlySet<string> = new Set(), lang: RefLang = 'ko'): string {
  const w = WORDS[lang]
  const lines = [`#### \`${o.name}\` (${o.readOnly ? w.read : w.write})`, '', pluginNames(say((o.help ?? (lang === 'ko' ? koMain[o.title] : undefined) ?? o.title).trim(), lang), ids, lang), '']
  const props = (o.schema['properties'] ?? {}) as Record<string, Schema>
  const req = new Set((o.schema['required'] as string[] | undefined) ?? [])
  const names = Object.keys(props)
  if (!names.length) lines.push(w.noArgs)
  else
    for (const k of names) {
      const d = props[k]!
      const desc = typeof d['description'] === 'string' ? `: ${pluginNames(say(d['description'].replace(/\s+/g, ' ').trim(), lang), ids, lang)}` : ''
      const def = d['default'] !== undefined ? ` (${w.def} ${JSON.stringify(d['default'])})` : ''
      lines.push(`- \`${k}\`${req.has(k) ? '' : '?'} — ${typeText(d, lang)}${def}${desc}`)
    }
  return lines.join('\n')
}

export interface PluginTools {
  id: string
  name: string
  commands: { name: string; title: string; readOnly?: boolean; help?: string; inputSchema?: Schema }[]
}

/** 기본 제공 플러그인 가운데 도구(commands)를 가진 것 */
export function builtinTools(dir = PLUGINS_DIR): PluginTools[] {
  return readdirSync(dir)
    .filter((d) => existsSync(join(dir, d, 'plugin.json')))
    .sort()
    .map((d) => JSON.parse(readFileSync(join(dir, d, 'plugin.json'), 'utf8')) as PluginTools)
    .filter((m) => m.commands?.length)
}

/** 부록 본문(표지 사이) */
export function renderRef(cmds: CommandRef[], plugins: PluginTools[], lang: RefLang = 'ko'): string {
  const w = WORDS[lang]
  const out: string[] = [...w.head]
  const ids = new Set(cmds.map((c) => c.id))
  const known = new Set(GROUPS.map(([p]) => p))
  const extra = [...new Set(cmds.map((c) => c.permission).filter((p) => !known.has(p)))].sort()
  const groups: [string, string][] = [
    ...GROUPS.map(([p, t]): [string, string] => [p, p === 'always' ? t[lang] : `\`${p}\`: ${t[lang]}`]),
    ...extra.map((p): [string, string] => [p, p.startsWith('tools:') ? w.toolsOf(p, p.slice(6) === 'db' ? 'Databases' : p.slice(6)) : `\`${p}\``]),
  ]
  for (const [perm, title] of groups) {
    const list = cmds.filter((c) => c.permission === perm)
    if (!list.length) continue
    out.push(`### ${title}`, '')
    if (perm === 'tools:db')
      out.push(w.db, '')
    for (const c of list) out.push(commandText({ name: c.id, readOnly: c.readOnly, title: c.title, ...(c.help ? { help: c.help } : {}), schema: c.schema }, ids, lang), '')
  }
  for (const p of plugins) {
    out.push(`### ${w.toolsOf(`tools:${p.id}`, p.name)}`, '', w.plugin(p.id, p.commands[0]!.name), '')
    for (const c of p.commands) out.push(commandText({ name: `plugin.${p.id}.${c.name}`, readOnly: c.readOnly === true, title: c.title, ...(c.help ? { help: c.help } : {}), schema: c.inputSchema ?? {} }, ids, lang), '')
  }
  if (missing.size) {
    const list = [...missing]
    missing.clear()
    throw new Error(`scripts/plugin-ref.en.json에 영어가 없는 설명 ${list.length}개:\n${JSON.stringify(list, null, 1)}`)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()
}

/** 문서에 부록을 넣는다(표지가 있으면 그 사이를 바꾸고, 없으면 맨 끝에 붙인다) */
export function applyRef(doc: string, body: string, lang: RefLang = 'ko'): string {
  const [BEGIN, END] = MARKS[lang]
  const block = `${BEGIN}\n\n${body}\n\n${END}`
  const a = doc.indexOf(BEGIN)
  const b = doc.indexOf(END)
  if (a >= 0 && b > a) return doc.slice(0, a) + block + doc.slice(b + END.length)
  return `${doc.trimEnd()}\n\n---\n\n${block}\n`
}

/** 앱을 띄워 명령 목록을 받는다 */
async function dumpCommands(): Promise<CommandRef[]> {
  const { _electron: electron } = await import('playwright-core')
  const root = mkdtempSync(join(tmpdir(), 'krillspace-ref-'))
  const out = join(root, 'commands.json')
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('KRILLSPACE_') && k !== 'ELECTRON_RENDERER_URL') env[k] = v
  Object.assign(env, {
    KRILLSPACE_DATA_DIR: join(root, 'data'),
    KRILLSPACE_VAULT: join(root, 'vault'),
    KRILLSPACE_SYNC_HOST: '127.0.0.1',
    KRILLSPACE_SYNC_PORT: '0',
    KRILLSPACE_SYNC_LAN: '0',
    KRILLSPACE_TOUR: '0',
    KRILLSPACE_GUIDE: '0',
    KRILLSPACE_QUICK_KEY: 'off',
    KRILLSPACE_FIND_KEY: 'off',
    KRILLSPACE_ASK_KEY: 'off',
    KRILLSPACE_EVENT_KEY: 'off',
    KRILLSPACE_DUMP_COMMANDS: out,
  })
  const app = await electron.launch({ args: [join(__dirname, '..')], env })
  try {
    for (let i = 0; i < 300 && !existsSync(out); i++) await new Promise((r) => setTimeout(r, 100))
    if (!existsSync(out)) throw new Error('앱이 명령 목록을 쓰지 않았습니다(먼저 npx electron-vite build)')
    return JSON.parse(readFileSync(out, 'utf8')) as CommandRef[]
  } finally {
    await app.evaluate(({ app: a }) => void setImmediate(() => a.quit())).catch(() => undefined)
    await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
}

async function main() {
  const check = process.argv.includes('--check')
  const cmds = await dumpCommands()
  for (const lang of ['ko', 'en'] as const) {
    const path = DOC_PATHS[lang]
    const doc = readFileSync(path, 'utf8')
    const next = applyRef(doc, renderRef(cmds, builtinTools(), lang), lang)
    if (check && next !== doc) {
      console.error(`플러그인 개발 문서(${lang})의 명령 부록이 코드와 다릅니다. npx tsx scripts/plugin-ref.ts로 다시 만드세요`)
      process.exit(1)
    }
    if (next !== doc) writeFileSync(path, next)
    console.log(`플러그인 명령 부록(${lang}): ${next === doc ? '코드와 같음' : '다시 씀'}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main().catch((e) => {
  console.error(e)
  process.exit(1)
})
