// 플러그인 개발 문서의 "부록: 부를 수 있는 명령 전체"를 만든다.
//   npx tsx scripts/plugin-ref.ts          앱(out/, 먼저 electron-vite build)을 잠깐 띄워 명령 목록을 받아 문서의 부록을 다시 쓴다
//   npx tsx scripts/plugin-ref.ts --check  다시 쓰지 않고, 문서가 코드와 다르면 실패한다
// 앱 명령은 실제로 등록된 것에서(KRILLSPACE_DUMP_COMMANDS, src/main/plugins/reference.ts), 기본 제공 코드 플러그인의 도구는
// resources/plugins/*/plugin.json의 commands에서 읽는다. e2e도 같은 비교를 한다(renderRef, applyRef).

import { mkdtempSync, readdirSync, readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CommandRef } from '../src/main/plugins/reference'
import { main as koMain } from '../src/shared/locales/ko/main'

export const DOC_PATH = join(__dirname, '../resources/guide/Krillspace Plugin Guide.md')
const PLUGINS_DIR = join(__dirname, '../resources/plugins')
const BEGIN = '<!-- 명령 부록: scripts/plugin-ref.ts가 만든다. 손으로 고치지 않는다 -->'
const END = '<!-- 명령 부록 끝 -->'

/** 권한의 차례와 묶음 제목 */
const GROUPS: [string, string][] = [
  ['always', '권한 없이'],
  ['notes.read', '`notes.read`: 내 노트 읽기·찾기'],
  ['notes.write', '`notes.write`: 내 노트 만들기·고치기'],
  ['files.read', '`files.read`: 파일 찾기와 읽기'],
  ['files.write', '`files.write`: 파일 링크 만들기'],
  ['chat.read', '`chat.read`: 채팅과 공유 노트 읽기(열어 준 워크스페이스만)'],
  ['chat.write', '`chat.write`: 채팅에 쓰기, 공유 노트 고치기(열어 준 워크스페이스만)'],
  ['calendar.read', '`calendar.read`: 일정 읽기'],
  ['calendar.write', '`calendar.write`: 일정 만들기·고치기·지우기'],
  ['calendar.tag', '`calendar.tag`: 일정을 업무에 붙이고 떼기'],
  ['tasks.read', '`tasks.read`: 할 일 읽기'],
  ['tasks.write', '`tasks.write`: 할 일 만들기·고치기·지우기'],
  ['projects.read', '`projects.read`: 업무 목록과 설정 읽기'],
  ['work.read', '`work.read`: 업무의 작업 폴더 읽기(spec 11, 플러그인 화면과 main만)'],
  ['term.read', '`term.read`: 터미널 목록과 출력 읽기'],
  ['diag.read', '`diag.read`: 앱의 로그와 오류 읽기'],
]

type Schema = Record<string, unknown>

/** JSON Schema 한 값을 짧은 글로(예: `integer 1–50`, `'open' | 'done'`, `string[]`) */
export function typeText(s: Schema | undefined): string {
  if (!s || typeof s !== 'object') return 'any'
  const any = (s['anyOf'] ?? s['oneOf']) as Schema[] | undefined
  if (any) return [...new Set(any.map(typeText))].join(' | ')
  if ('const' in s) return JSON.stringify(s['const'])
  const en = s['enum'] as unknown[] | undefined
  if (en) return en.map((v) => JSON.stringify(v)).join(' | ')
  const t = s['type']
  if (Array.isArray(t)) return t.join(' | ')
  if (t === 'array') {
    const inner = typeText(s['items'] as Schema)
    const n = [s['minItems'], s['maxItems']]
    return `${/[ |]/.test(inner) ? `(${inner})` : inner}[]${n[1] !== undefined ? ` (${n[0] ?? 0}–${n[1]}개)` : ''}`
  }
  if (t === 'object') {
    const props = s['properties'] as Record<string, Schema> | undefined
    if (!props || !Object.keys(props).length) return s['additionalProperties'] ? `{ [이름]: ${typeText(s['additionalProperties'] as Schema)} }` : '{}'
    const req = new Set((s['required'] as string[] | undefined) ?? [])
    return `{ ${Object.entries(props)
      .map(([k, v]) => `${k}${req.has(k) ? '' : '?'}: ${typeText(v)}`)
      .join(', ')} }`
  }
  if (t === 'integer' || t === 'number') {
    const lo = s['minimum'] ?? s['exclusiveMinimum']
    // 정수의 한계(MAX_SAFE_INTEGER 등)는 사실상 위 끝이 없는 것이다
    const hi = typeof s['maximum'] === 'number' && s['maximum'] >= 2 ** 31 ? undefined : (s['maximum'] ?? s['exclusiveMaximum'])
    if (lo !== undefined && hi === undefined) return `${t} ${lo} 이상`
    return lo !== undefined || hi !== undefined ? `${t} ${lo ?? ''}–${hi ?? ''}` : String(t)
  }
  if (t === 'string') {
    if (s['format'] === 'date-time' || s['format'] === 'datetime') return 'string (ISO 시각)'
    if (typeof s['pattern'] === 'string' && /\[0-9a-f\]\{32\}/.test(s['pattern'])) return 'string (32자리 16진수 ID)'
    // 아주 긴 한도(본문 등)는 적지 않는다
    return typeof s['maxLength'] === 'number' && s['maxLength'] <= 100_000 ? `string (${s['maxLength']}자까지)` : 'string'
  }
  return typeof t === 'string' ? t : 'any'
}

/**
 * 설명 글을 플러그인이 부르는 이름으로: AI에게 보이는 도구 이름(note_read, db_columns)을 명령 ID(note.read)로,
 * "db_ 도구"처럼 묶음을 가리키는 것은 "db.* 명령"으로
 */
export function pluginNames(text: string, ids: ReadonlySet<string>): string {
  return text
    // 플러그인은 워크스페이스 목록을 부르지 않고 init에서 받는다
    .replace(/\bws_list의 id\b/g, '`init`의 `workspaces`에 든 ID')
    .replace(/\b([a-z]+)_([a-zA-Z]+)\b/g, (m, a: string, b: string) => (ids.has(`${a}.${b}`) ? `${a}.${b}` : m))
    .replace(/\b([a-z]+)_ 도구/g, (m, a: string) => ([...ids].some((id) => id.startsWith(`${a}.`)) ? `${a}.* 명령` : m))
}

/** 한 명령의 글: 제목 줄, 설명, 인자 목록. 설명이 없으면 제목(한국어 사전에 있으면 한국어) */
function commandText(o: { name: string; readOnly: boolean; title: string; help?: string; schema: Schema }, ids: ReadonlySet<string> = new Set()): string {
  const lines = [`#### \`${o.name}\` (${o.readOnly ? '읽기' : '쓰기'})`, '', pluginNames((o.help ?? koMain[o.title] ?? o.title).trim(), ids), '']
  const props = (o.schema['properties'] ?? {}) as Record<string, Schema>
  const req = new Set((o.schema['required'] as string[] | undefined) ?? [])
  const names = Object.keys(props)
  if (!names.length) lines.push('- 인자 없음: `{}`')
  else
    for (const k of names) {
      const d = props[k]!
      const desc = typeof d['description'] === 'string' ? `: ${pluginNames(d['description'].replace(/\s+/g, ' ').trim(), ids)}` : ''
      const def = d['default'] !== undefined ? ` (기본 ${JSON.stringify(d['default'])})` : ''
      lines.push(`- \`${k}\`${req.has(k) ? '' : '?'} — ${typeText(d)}${def}${desc}`)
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
export function renderRef(cmds: CommandRef[], plugins: PluginTools[]): string {
  const out: string[] = [
    '## 부록: 부를 수 있는 명령 전체',
    '',
    '플러그인이 `call`(화면) 또는 `krillspace.call`(코드)로 부를 수 있는 것을 **빠짐없이** 적은 목록입니다. 앱의 코드에서 만든 것이라 여기에 없는 명령은 없습니다.',
    '',
    '- 읽는 법: `- 이름? — 형식: 설명`. 이름 뒤에 `?`가 있으면 넣지 않아도 됩니다. `integer 1–50`은 1부터 50까지의 정수입니다.',
    '- 답의 모양은 6장의 "자주 쓰는 명령의 인자와 답" 표와 9장에 있습니다. 거기 없는 명령은 한 번 불러 보고 `JSON.stringify`로 찍어 확인합니다.',
    '- 설명은 AI에게 보이는 글을 옮긴 것입니다. 그 안에 밑줄이 든 이름(예: `ws_members`, `ai_projectFile`)이 나오면 AI만 쓰는 도구라 플러그인은 부를 수 없습니다.',
    '- 쓰기 명령은 AI가 그 플러그인의 명령을 부를 때 승인을 받습니다(6장). 채팅·공유 노트 명령의 `ws`는 열어 준 워크스페이스여야 합니다.',
    '',
  ]
  const ids = new Set(cmds.map((c) => c.id))
  const known = new Set(GROUPS.map(([p]) => p))
  const extra = [...new Set(cmds.map((c) => c.permission).filter((p) => !known.has(p)))].sort()
  const groups: [string, string][] = [...GROUPS, ...extra.map((p): [string, string] => [p, p.startsWith('tools:') ? `\`${p}\`: 기본 제공 ${p.slice(6) === 'db' ? 'Databases' : p.slice(6)} 플러그인의 도구` : `\`${p}\``])]
  for (const [perm, title] of groups) {
    const list = cmds.filter((c) => c.permission === perm)
    if (!list.length) continue
    out.push(`### ${title}`, '')
    if (perm === 'tools:db')
      out.push(
        'DB의 안전 장치가 그대로 걸립니다(6장): 조회만(임시 테이블은 예외), 프로시저는 체크한 것만 매번 승인을 받고, 돌려주는 행은 그 데이터 소스의 "AI 행 수"까지입니다. `source`는 `db.sources`의 `id`입니다.',
        '',
      )
    for (const c of list) out.push(commandText({ name: c.id, readOnly: c.readOnly, title: c.title, ...(c.help ? { help: c.help } : {}), schema: c.schema }, ids), '')
  }
  for (const p of plugins) {
    out.push(
      `### \`tools:${p.id}\`: 기본 제공 ${p.name} 플러그인의 도구`,
      '',
      `부를 때의 이름은 \`plugin.${p.id}.<이름>\`입니다(예: \`plugin.${p.id}.${p.commands[0]!.name}\`). 사용자가 그 플러그인에 로그인해 두어야 합니다.`,
      '',
    )
    for (const c of p.commands) out.push(commandText({ name: `plugin.${p.id}.${c.name}`, readOnly: c.readOnly === true, title: c.title, ...(c.help ? { help: c.help } : {}), schema: c.inputSchema ?? {} }, ids), '')
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()
}

/** 문서에 부록을 넣는다(표지가 있으면 그 사이를 바꾸고, 없으면 맨 끝에 붙인다) */
export function applyRef(doc: string, body: string): string {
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
  const doc = readFileSync(DOC_PATH, 'utf8')
  const next = applyRef(doc, renderRef(await dumpCommands(), builtinTools()))
  if (check) {
    if (next !== doc) {
      console.error('플러그인 개발 문서의 명령 부록이 코드와 다릅니다. npx tsx scripts/plugin-ref.ts로 다시 만드세요')
      process.exit(1)
    }
    console.log('플러그인 명령 부록: 코드와 같음')
    return
  }
  if (next === doc) console.log('플러그인 명령 부록: 바뀐 것 없음')
  else {
    writeFileSync(DOC_PATH, next)
    console.log('플러그인 명령 부록을 다시 썼습니다')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main().catch((e) => {
  console.error(e)
  process.exit(1)
})
