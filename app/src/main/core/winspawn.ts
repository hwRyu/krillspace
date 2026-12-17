// Windows에서 명령을 셸 문법으로 해석하지 않고 띄우기.
// - 명령 이름은 PATH와 PATHEXT로 찾는다(지금 폴더는 보지 않는다). 못 찾으면 undefined → 부르는 쪽이 "명령을 못 띄움"으로 알린다.
// - .exe·.com은 셸 없이 바로 띄운다(인자는 Node가 Windows 규칙대로 따옴표를 붙인다).
// - .cmd·.bat(npx, claude 같은 npm 설치 명령)는 cmd.exe만 띄울 수 있다(Node는 셸 없이 띄우지 않는다). 그래서 cmd.exe /d /s /c "…"로 띄우되,
//   인자마다 큰따옴표로 감싸고 cmd가 해석하는 글자(& | < > ^ % ! 등) 앞에 ^를 붙여 글자 그대로 넘긴다(cross-spawn과 같은 규칙).
//   node_modules\.bin의 .cmd는 안에서 cmd를 한 번 더 거치므로 한 번 더 막는다.

import { existsSync, statSync } from 'node:fs'
import { win32 } from 'node:path'

const META = /([()\][%!^"`<>&|;, *?])/g
const SHIM = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i

const DEFAULT_EXT = '.COM;.EXE;.BAT;.CMD'

/** 대소문자를 가리지 않고 환경 변수를 읽는다(Windows의 Path와 PATH) */
function envGet(env: Record<string, string | undefined>, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name)
  return key === undefined ? undefined : env[key]
}

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/**
 * 에이전트 명령이 흔히 깔리는 폴더를 PATH 끝에 더한다(이미 있거나 없는 폴더는 빼고). 고친 env를 돌려준다.
 *   %USERPROFILE%\.local\bin  Claude Code의 설치 프로그램(install.ps1). 설치 프로그램이 PATH에 넣지 않는 때가 있다
 *   %APPDATA%\npm            npm으로 깐 명령(claude, codex)
 * PATH를 고친 뒤 앱을 다시 켜지 않아도 찾게 한다(앱이 켜질 때의 PATH만 물려받으므로).
 */
export function withUserBins(env: Record<string, string>, isDir: (p: string) => boolean = (p) => existsSync(p) && statSync(p).isDirectory()): Record<string, string> {
  const home = envGet(env, 'USERPROFILE')
  const appData = envGet(env, 'APPDATA')
  const want = [home && win32.join(home, '.local', 'bin'), appData && win32.join(appData, 'npm')].filter((d): d is string => !!d)
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'Path'
  const have = (env[key] ?? '').split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '').toLowerCase())
  const add = want.filter((d) => !have.includes(d.toLowerCase()) && isDir(d))
  if (add.length) env[key] = [env[key], ...add].filter(Boolean).join(';')
  return env
}

/** 실행할 수 있는 확장자(PATHEXT, 소문자) */
export function runnableExts(env: Record<string, string | undefined> = process.env): string[] {
  return (envGet(env, 'PATHEXT') ?? DEFAULT_EXT)
    .split(';')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => /^\.[a-z0-9]+$/.test(e))
}

/**
 * 명령을 실제 파일로 찾는다. 경로가 들어 있으면 그 자리만, 아니면 PATH의 폴더들을 차례로 본다.
 * 확장자가 없으면 PATHEXT의 확장자를 붙여 본다. 실행할 수 없는 확장자의 파일(예: .js)은 고르지 않는다.
 */
export function resolveWindowsCommand(command: string, env: Record<string, string | undefined> = process.env, exists: (p: string) => boolean = isFile): string | undefined {
  const exts = runnableExts(env)
  const ext = win32.extname(command).toLowerCase()
  const names = exts.includes(ext) ? [command] : exts.map((e) => command + e)
  const hasDir = /[\\/]/.test(command) || win32.isAbsolute(command)
  const dirs = hasDir
    ? ['']
    : (envGet(env, 'PATH') ?? '')
        .split(';')
        .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
        .filter(Boolean)
  for (const dir of dirs) for (const n of names) {
    const p = dir ? win32.join(dir, n) : n
    if (exists(p)) return p
  }
  return undefined
}

/** cmd.exe에 넘길 인자 하나: 큰따옴표로 감싸고(안의 따옴표와 그 앞의 \는 Windows 규칙대로) cmd의 글자를 ^로 막는다 */
export function cmdQuote(arg: string, double: boolean): string {
  let a = arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"')
  a = a.replace(/(?=(\\+?)?)\1$/, '$1$1')
  a = `"${a}"`.replace(META, '^$1')
  return double ? a.replace(META, '^$1') : a
}

/** 찾은 파일을 띄울 방법. .cmd·.bat이면 cmd.exe와 글자 그대로의 명령줄(windowsVerbatimArguments) */
export function windowsSpawn(file: string, args: string[], env: Record<string, string | undefined> = process.env): { file: string; args: string[]; verbatim: boolean } {
  if (!/\.(cmd|bat)$/i.test(file)) return { file, args, verbatim: false }
  const double = SHIM.test(file)
  const line = [win32.normalize(file).replace(META, '^$1'), ...args.map((a) => cmdQuote(a, double))].join(' ')
  return { file: envGet(env, 'COMSPEC') || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true }
}

/** Windows에서 고른 파일을 실행할 수 있는가: 파일이고 확장자가 PATHEXT에 있음 */
export function windowsRunnable(path: string, env: Record<string, string | undefined> = process.env): boolean {
  return runnableExts(env).includes(win32.extname(path).toLowerCase()) && existsSync(path) && isFile(path)
}
