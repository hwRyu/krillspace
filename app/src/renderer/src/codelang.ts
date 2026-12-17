// 코드 블록의 종류(언어): 고를 수 있는 목록, 울타리 뒤에 적은 이름으로 문법 찾기, 글에 문법 색 입히기.
// 노트 편집기(Editor.tsx: 코드 블록 안을 그 언어로 색칠, preview.ts: 종류 고르기)와 AI 답의 코드 블록(Markdown.tsx)이 함께 쓴다.
// 문법은 CodeMirror의 것(@codemirror/lang-*, @codemirror/legacy-modes)이고 처음 쓸 때 만든다. 색은 styles.css의 .tok-*.
import { cssLanguage } from '@codemirror/lang-css'
import { htmlLanguage } from '@codemirror/lang-html'
import { javascriptLanguage, jsxLanguage, tsxLanguage, typescriptLanguage } from '@codemirror/lang-javascript'
import { type Language, StreamLanguage, type StreamParser } from '@codemirror/language'
import { c, cpp, csharp, java, kotlin } from '@codemirror/legacy-modes/mode/clike'
import { diff } from '@codemirror/legacy-modes/mode/diff'
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile'
import { go } from '@codemirror/legacy-modes/mode/go'
import { json } from '@codemirror/legacy-modes/mode/javascript'
import { lua } from '@codemirror/legacy-modes/mode/lua'
import { powerShell } from '@codemirror/legacy-modes/mode/powershell'
import { properties } from '@codemirror/legacy-modes/mode/properties'
import { python } from '@codemirror/legacy-modes/mode/python'
import { ruby } from '@codemirror/legacy-modes/mode/ruby'
import { rust } from '@codemirror/legacy-modes/mode/rust'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { msSQL, mySQL, pgSQL, standardSQL } from '@codemirror/legacy-modes/mode/sql'
import { swift } from '@codemirror/legacy-modes/mode/swift'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { xml } from '@codemirror/legacy-modes/mode/xml'
import { yaml } from '@codemirror/legacy-modes/mode/yaml'
import { classHighlighter, highlightCode } from '@lezer/highlight'

export interface CodeLang {
  /** 울타리 뒤에 적는 이름 */
  id: string
  /** 고르는 목록에 보일 이름 */
  label: string
  /** 같은 것으로 읽는 다른 이름 */
  alias?: string[]
  make?: () => Language
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const stream = (mode: StreamParser<any>) => () => StreamLanguage.define(mode)

/** 고를 수 있는 종류(자주 쓰는 것이 앞) */
export const CODE_LANGS: CodeLang[] = [
  { id: 'bash', label: 'Bash', alias: ['sh', 'shell', 'zsh', 'console', 'shellscript'], make: stream(shell) },
  { id: 'powershell', label: 'PowerShell', alias: ['ps1', 'pwsh', 'ps'], make: stream(powerShell) },
  { id: 'sql', label: 'SQL', make: stream(standardSQL) },
  { id: 'csharp', label: 'C#', alias: ['cs', 'c#', 'dotnet'], make: stream(csharp) },
  { id: 'javascript', label: 'JavaScript', alias: ['js', 'node', 'mjs', 'cjs'], make: () => javascriptLanguage },
  { id: 'typescript', label: 'TypeScript', alias: ['ts'], make: () => typescriptLanguage },
  { id: 'python', label: 'Python', alias: ['py'], make: stream(python) },
  { id: 'java', label: 'Java', make: stream(java) },
  { id: 'kotlin', label: 'Kotlin', alias: ['kt'], make: stream(kotlin) },
  { id: 'c', label: 'C', alias: ['h'], make: stream(c) },
  { id: 'cpp', label: 'C++', alias: ['c++', 'cc', 'hpp', 'cxx'], make: stream(cpp) },
  { id: 'go', label: 'Go', alias: ['golang'], make: stream(go) },
  { id: 'rust', label: 'Rust', alias: ['rs'], make: stream(rust) },
  { id: 'swift', label: 'Swift', make: stream(swift) },
  { id: 'ruby', label: 'Ruby', alias: ['rb'], make: stream(ruby) },
  { id: 'lua', label: 'Lua', make: stream(lua) },
  { id: 'json', label: 'JSON', alias: ['jsonc', 'json5'], make: stream(json) },
  { id: 'yaml', label: 'YAML', alias: ['yml'], make: stream(yaml) },
  { id: 'toml', label: 'TOML', make: stream(toml) },
  { id: 'ini', label: 'INI', alias: ['properties', 'conf', 'env', 'dotenv'], make: stream(properties) },
  { id: 'xml', label: 'XML', alias: ['xaml', 'svg', 'csproj', 'plist'], make: stream(xml) },
  { id: 'html', label: 'HTML', alias: ['htm'], make: () => htmlLanguage },
  { id: 'css', label: 'CSS', make: () => cssLanguage },
  { id: 'dockerfile', label: 'Dockerfile', alias: ['docker'], make: stream(dockerFile) },
  { id: 'diff', label: 'Diff', alias: ['patch'], make: stream(diff) },
  { id: 'text', label: 'Text', alias: ['txt', 'plain', 'plaintext'] },
]

/** 목록에는 없지만 이름을 알아보는 것 */
const EXTRA: CodeLang[] = [
  { id: 'jsx', label: 'JSX', make: () => jsxLanguage },
  { id: 'tsx', label: 'TSX', make: () => tsxLanguage },
  { id: 'mysql', label: 'MySQL', alias: ['mariadb'], make: stream(mySQL) },
  { id: 'pgsql', label: 'PostgreSQL', alias: ['postgres', 'postgresql', 'plpgsql'], make: stream(pgSQL) },
  { id: 'tsql', label: 'T-SQL', alias: ['mssql', 'sqlserver'], make: stream(msSQL) },
]

const byName = new Map<string, CodeLang>()
for (const l of [...CODE_LANGS, ...EXTRA]) for (const n of [l.id, ...(l.alias ?? [])]) byName.set(n, l)
const made = new Map<string, Language>()

/** 울타리 뒤에 적은 글(첫 낱말)로 종류를 찾는다. 모르는 이름이면 undefined */
export function codeLangOf(info: string): CodeLang | undefined {
  const name = info.trim().split(/[\s,{:]/)[0]?.toLowerCase() ?? ''
  return name ? byName.get(name) : undefined
}

/** 그 이름의 문법(색칠용). 모르는 이름이나 일반 글이면 null */
export function codeLanguage(info: string): Language | null {
  const l = codeLangOf(info)
  if (!l?.make) return null
  let lang = made.get(l.id)
  if (!lang) made.set(l.id, (lang = l.make()))
  return lang
}

/** 색칠은 이 길이까지만(긴 코드는 그대로 보인다) */
const MAX_HIGHLIGHT = 30_000

/** 코드를 색 입힐 조각들로 나눈다(cls는 tok-* 클래스들, 없으면 ''). 모르는 종류나 너무 긴 코드는 undefined */
export function highlightTokens(code: string, info: string): { text: string; cls: string }[] | undefined {
  if (code.length > MAX_HIGHLIGHT) return undefined
  const lang = codeLanguage(info)
  if (!lang) return undefined
  const out: { text: string; cls: string }[] = []
  try {
    highlightCode(
      code,
      lang.parser.parse(code),
      classHighlighter,
      (text, cls) => out.push({ text, cls }),
      () => out.push({ text: '\n', cls: '' }),
    )
  } catch {
    return undefined
  }
  return out
}
