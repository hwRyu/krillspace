// 앱의 터미널에서 친 claude가 앱에 저절로 연결되게 한다(노트 폴더에 .mcp.json을 두지 않는다).
//
// 앱 데이터 폴더의 agent-link/mcp.json에 연결 설정을 하나 두고(주소와 토큰은 환경 변수 이름만), 셸마다 그 셸이 처음 읽는 곳에
// claude 함수를 더해 `claude --mcp-config <그 파일> ...`로 띄운다. --mcp-config는 더하기라서 그 폴더의 .mcp.json, .claude의 스킬·훅,
// 사용자 설정(~/.claude.json)은 그대로 함께 쓰인다. 셸의 사용자 설정 파일은 고치지 않고, 앱의 터미널에서만 함수가 생긴다.
//   zsh: ZDOTDIR을 이 폴더로 돌려 사용자의 .zshenv·.zprofile·.zshrc·.zlogin을 차례로 읽은 뒤 함수를 더하고 ZDOTDIR을 되돌린다
//   bash: --init-file로 원래 읽을 파일을 읽은 뒤 함수를 더한다. 로그인 셸(-l)로 띄우려던 것이면 /etc/profile과 ~/.bash_profile
//     (없으면 .bash_login, .profile), 아니면 ~/.bashrc(Windows의 Git Bash는 로그인 셸이 아니게 띄운다. 그 /etc/profile은 홈으로 옮겨 간다)
//   sh(dash 등): 대화형 sh가 읽는 ENV 파일
//   fish: --init-command, PowerShell: -NoExit -Command(스크립트 파일이 아니라 실행 정책에 걸리지 않음), cmd: doskey
// 그 밖의 셸은 그대로 띄운다(연결되지 않음).
// 대화 이어 하기: 새 대화로 띄울 때 --session-id를 정해 붙이고(이어 하기·한 번 묻기·하위 명령이면 붙이지 않는다), 그 대화 ID를
// 터미널마다의 표시 파일(KRILLSPACE_CLAUDE_MARK)에 적는다. claude가 끝나면 지운다. 앱을 끄면 셸이 함께 끝나 파일이 남고,
// 다시 켜서 그 탭을 되살릴 때 claude --resume <ID>를 쳐 그 대화를 잇는다(term/manager의 restore).
// 업무가 앱에 보관하는 설정: 스킬·서브에이전트·명령은 그 터미널이 뜰 때의 업무 저장소를 환경 변수(KRILLSPACE_PLUGIN·_ALL)로 알려 주고
// claude 함수가 --plugin-dir로 넣는다(하위 명령에는 붙이지 않는다. cmd는 넣지 않는다). MCP 서버는 터미널마다의 연결 설정 파일에 합쳐 둔다(index.ts의 터미널 env).
// 예전 판이 노트 폴더 등에 만든 .mcp.json에서는 이 앱의 항목만 뺀다(unlinkConfig). 다른 서버는 그대로 둔다.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import { CONFIG_FILE, SERVER_ENTRY, SERVER_NAME } from './module'

/** 셸이 설정 파일의 자리를 받는 환경 변수 */
export const ENV_CONFIG = 'KRILLSPACE_MCP_CONFIG'
/** 그 터미널에서 돌고 있는 claude 대화의 ID를 적는 파일 */
export const ENV_MARK = 'KRILLSPACE_CLAUDE_MARK'
/** 그 터미널의 업무가 앱에 보관하는 스킬·서브에이전트·명령이 든 폴더(ai/own.ts. Claude Code 플러그인 모양), 기본 업무의 것. 설명서 파일이 있을 때만 --plugin-dir로 넣는다 */
export const ENV_PLUGIN = 'KRILLSPACE_PLUGIN'
export const ENV_PLUGIN_ALL = 'KRILLSPACE_PLUGIN_ALL'
/** 그 업무가 쓰는 플러그인이 더한 스킬 등의 자리(plugins/ai.ts). 셸마다 목록을 나누는 법이 달라 자리마다 변수 하나를 쓴다 */
export const ENV_PLUGIN_EXTRA = ['KRILLSPACE_PLUGIN_1', 'KRILLSPACE_PLUGIN_2', 'KRILLSPACE_PLUGIN_3', 'KRILLSPACE_PLUGIN_4', 'KRILLSPACE_PLUGIN_5', 'KRILLSPACE_PLUGIN_6', 'KRILLSPACE_PLUGIN_7', 'KRILLSPACE_PLUGIN_8'] as const
/**
 * claude의 하위 명령(대화가 아니다). 여기에는 앱이 아무것도 붙이지 않는다: --mcp-config는 값을 여러 개 받아서
 * `claude --mcp-config 파일 auth login`이면 auth·login까지 설정 파일 이름으로 읽는다(터미널 로그인 단추가 깨졌던 까닭).
 * 대화에는 --mcp-config=파일로 붙여 값을 하나만 넘긴다(cmd처럼 가르지 못하는 셸도 뒤의 글을 파일로 읽지 않게)
 */
const SUBCOMMANDS = ['mcp', 'config', 'update', 'doctor', 'install', 'setup-token', 'migrate-installer', 'plugin', 'plugins', 'agents', 'auth']
/** 새 대화가 아닌 실행(이미 정한 대화, 한 번 묻기, 도움말) */
const NOT_NEW = ['--resume', '-r', '--continue', '-c', '--session-id', '--print', '-p', '--help', '-h', '--version', '-v']

export interface LinkFiles {
  /** 연결 설정(--mcp-config에 넘김) */
  config: string
  zdotdir: string
  bashInit: string
  shInit: string
}

// 설정 파일이 있을 때만 붙인다(앱을 끈 뒤에 남은 셸, 지운 파일)
const POSIX_FN = `__krillspace_sid() {
  __ks_prev=""
  __ks_new=1
  for __ks_a in "$@"; do
    case "$__ks_prev" in --resume|-r|--session-id) printf '%s' "$__ks_a"; return 0;; esac
    case "$__ks_a" in
      --resume=*|--session-id=*) printf '%s' "\${__ks_a#*=}"; return 0;;
      ${NOT_NEW.join('|')}) __ks_new=0;;
    esac
    __ks_prev="$__ks_a"
  done
  [ "$__ks_new" = 1 ] || return 0
  case "\${1:-}" in ${SUBCOMMANDS.join('|')}) return 0;; esac
  __ks_u=$(uuidgen 2>/dev/null || cat /proc/sys/kernel/random/uuid 2>/dev/null)
  [ -n "$__ks_u" ] && printf 'new:%s' "$__ks_u" | tr 'A-Z' 'a-z'
  return 0
}
claude() {
  if [ -n "\${${ENV_CONFIG}:-}" ] && [ -f "\${${ENV_CONFIG}}" ]; then
    __ks_sid=$(__krillspace_sid "$@")
    case "\${1:-}" in
      ${SUBCOMMANDS.join('|')}) command claude "$@"; return $?;;
      *) for __ks_p in "\${${ENV_PLUGIN}:-}" "\${${ENV_PLUGIN_ALL}:-}" ${ENV_PLUGIN_EXTRA.map((v) => `"\${${v}:-}"`).join(' ')}; do
        if [ -n "$__ks_p" ] && [ -f "$__ks_p/.claude-plugin/plugin.json" ]; then set -- --plugin-dir "$__ks_p" "$@"; fi
      done;;
    esac
    if [ -n "$__ks_sid" ] && [ -n "\${${ENV_MARK}:-}" ]; then printf '%s\\n' "\${__ks_sid#new:}" > "\${${ENV_MARK}}" 2>/dev/null; fi
    case "$__ks_sid" in
      new:*) command claude --mcp-config="\${${ENV_CONFIG}}" --session-id "\${__ks_sid#new:}" "$@";;
      *) command claude --mcp-config="\${${ENV_CONFIG}}" "$@";;
    esac
    __ks_rc=$?
    [ -n "\${${ENV_MARK}:-}" ] && rm -f "\${${ENV_MARK}}"
    return $__ks_rc
  else
    command claude "$@"
  fi
}`
// 프롬프트마다 지금 폴더를 터미널에 알린다(OSC 7). 터미널 글 속의 상대 경로를 cd 한 뒤의 폴더 기준으로 풀려고(`term/manager.ts`의 `lastOsc7`)
const ZSH_OSC7 = `__krillspace_osc7() { printf '\\e]7;file://%s%s\\a' "$HOST" "$PWD" }
typeset -ga precmd_functions
precmd_functions+=(__krillspace_osc7)`
const BASH_OSC7 = `__krillspace_osc7() { printf '\\033]7;file://%s%s\\007' "$HOSTNAME" "$PWD"; }
PROMPT_COMMAND="__krillspace_osc7\${PROMPT_COMMAND:+; $PROMPT_COMMAND}"`

// zsh는 이미 claude라는 별칭이 있으면 'name() {}' 꼴에서 별칭을 풀어 오류가 나므로 function 꼴로 쓴다(별칭이 있으면 별칭이 이긴다)
const ZSH_FN = POSIX_FN.replace(/^claude\(\) \{/m, 'function claude {')

const zshFile = (name: string, last: string) => `# Made by Krillspace for its terminals only. Reads your ${name}
KRILLSPACE_LINK_DIR="$ZDOTDIR"
ZDOTDIR="\${KRILLSPACE_USER_ZDOTDIR:-$HOME}"
[ -f "$ZDOTDIR/${name}" ] && . "$ZDOTDIR/${name}"
KRILLSPACE_USER_ZDOTDIR="$ZDOTDIR"
ZDOTDIR="$KRILLSPACE_LINK_DIR"
${last}`

// 마지막에 읽는 파일에서 ZDOTDIR을 사용자의 것으로 되돌린다(대화형이면 .zshrc, 로그인 셸이면 .zlogin이 마지막)
const RESTORE = `ZDOTDIR="$KRILLSPACE_USER_ZDOTDIR"
unset KRILLSPACE_USER_ZDOTDIR KRILLSPACE_LINK_DIR`

const BASH_INIT = `# Made by Krillspace for its terminals only. Reads your bash settings, then adds a claude function
if [ -n "\${KRILLSPACE_BASH_LOGIN:-}" ]; then
  unset KRILLSPACE_BASH_LOGIN
  [ -f /etc/profile ] && . /etc/profile
  if [ -f ~/.bash_profile ]; then . ~/.bash_profile
  elif [ -f ~/.bash_login ]; then . ~/.bash_login
  elif [ -f ~/.profile ]; then . ~/.profile
  fi
elif [ -f ~/.bashrc ]; then . ~/.bashrc
fi
${POSIX_FN}
${BASH_OSC7}
`

/** 앱 데이터 폴더 아래에 연결 설정과 셸별 시작 파일을 쓴다(켤 때마다 다시 써서 판이 바뀌어도 맞춘다) */
export function writeLink(dir: string): LinkFiles {
  const zdotdir = join(dir, 'zsh')
  mkdirSync(zdotdir, { recursive: true })
  const files: LinkFiles = { config: join(dir, 'mcp.json'), zdotdir, bashInit: join(dir, 'init.bash'), shInit: join(dir, 'init.sh') }
  writeFileSync(files.config, JSON.stringify({ mcpServers: { [SERVER_NAME]: SERVER_ENTRY } }, null, 2) + '\n')
  writeFileSync(join(zdotdir, '.zshenv'), zshFile('.zshenv', ''))
  writeFileSync(join(zdotdir, '.zprofile'), zshFile('.zprofile', ''))
  writeFileSync(join(zdotdir, '.zshrc'), zshFile('.zshrc', `${ZSH_FN}\n${ZSH_OSC7}\n[[ -o login ]] || { ${RESTORE.replace('\n', '; ')}; }\n`))
  writeFileSync(join(zdotdir, '.zlogin'), zshFile('.zlogin', `${RESTORE}\n`))
  writeFileSync(files.bashInit, BASH_INIT)
  writeFileSync(files.shInit, `# Made by Krillspace for its terminals only\n${POSIX_FN}\n`)
  return files
}

/** 셸 파일 이름(경로·.exe 뺀 소문자) */
export const shellName = (file: string): string =>
  basename(file.replace(/\\/g, '/'))
    .toLowerCase()
    .replace(/\.exe$/, '')

/**
 * 셸을 띄울 인자와 더할 환경 변수. args는 원래 인자(-l, -NoLogo 등).
 * 모르는 셸이면 그대로 돌려준다(연결되지 않음)
 */
export function linkShell(file: string, args: string[], files: LinkFiles, env: Record<string, string | undefined> = process.env): { args: string[]; env: Record<string, string> } {
  const name = shellName(file)
  if (name === 'zsh') {
    // 사용자가 ZDOTDIR을 쓰고 있었으면 그 자리를 넘겨 그 파일들을 읽는다
    return { args, env: { ZDOTDIR: files.zdotdir, KRILLSPACE_USER_ZDOTDIR: env['ZDOTDIR'] || env['HOME'] || '' } }
  }
  if (name === 'bash') {
    // 로그인 셸(-l)은 --init-file을 읽지 않으므로, 대화형 셸로 띄우고 init 파일이 로그인 셸의 파일들을 읽는다
    const login = args.some((a) => a === '-l' || a === '--login')
    return { args: [...args.filter((a) => a !== '-l' && a !== '--login'), '--init-file', files.bashInit, '-i'], env: login ? { KRILLSPACE_BASH_LOGIN: '1' } : {} }
  }
  if (name === 'sh' || name === 'dash' || name === 'ksh' || name === 'mksh') return { args, env: { ENV: files.shInit } }
  if (name === 'fish') {
    const fn = [
      'function claude',
      `  if not set -q ${ENV_CONFIG}; or not test -f "$${ENV_CONFIG}"; command claude $argv; return $status; end`,
      // 하위 명령에는 아무것도 붙이지 않는다(--mcp-config가 뒤의 글을 파일 이름으로 읽는다)
      `  if test (count $argv) -gt 0; and contains -- $argv[1] ${SUBCOMMANDS.join(' ')}; command claude $argv; return $status; end`,
      '  set -l sid; set -l new 1; set -l prev ""',
      '  for a in $argv',
      '    if contains -- $prev --resume -r --session-id; set sid $a; set new 0; break; end',
      "    if string match -q -- '--resume=*' $a; or string match -q -- '--session-id=*' $a; set sid (string split -m1 = -- $a)[2]; set new 0; break; end",
      `    if contains -- $a ${NOT_NEW.join(' ')}; set new 0; end`,
      '    set prev $a',
      '  end',
      `  if test (count $argv) -gt 0; and contains -- $argv[1] ${SUBCOMMANDS.join(' ')}; set new 0; end`,
      '  set -l extra',
      '  if test $new = 1; set sid (uuidgen 2>/dev/null | string lower); and set extra --session-id $sid; end',
      `  if test -n "$sid"; and set -q ${ENV_MARK}; printf '%s\\n' $sid > $${ENV_MARK} 2>/dev/null; end`,
      `  if not begin; test (count $argv) -gt 0; and contains -- $argv[1] ${SUBCOMMANDS.join(' ')}; end`,
      `    for p in $${ENV_PLUGIN_ALL} $${ENV_PLUGIN} ${ENV_PLUGIN_EXTRA.map((v) => `$${v}`).join(' ')}; if test -f "$p/.claude-plugin/plugin.json"; set -a extra --plugin-dir $p; end; end`,
      '  end',
      `  command claude --mcp-config="$${ENV_CONFIG}" $extra $argv`,
      '  set -l rc $status',
      `  set -q ${ENV_MARK}; and rm -f $${ENV_MARK}`,
      '  return $rc',
      'end',
    ].join('\n')
    const osc7 = "function __krillspace_osc7 --on-event fish_prompt; printf '\\e]7;file://%s%s\\a' (hostname) $PWD; end"
    return { args: [...args, '--init-command', `${fn}\n${osc7}`], env: {} }
  }
  if (name === 'powershell' || name === 'pwsh') {
    // 진짜 claude(설치한 claude.exe·claude.cmd·claude.ps1)를 찾아 부른다. 함수 자신을 다시 부르지 않게 Application·ExternalScript만 찾는다
    const fn =
      'function global:claude { $c = Get-Command claude -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1; ' +
      "if (-not $c) { Write-Error 'claude: command not found'; return }; " +
      `if (-not ($env:${ENV_CONFIG} -and (Test-Path -LiteralPath $env:${ENV_CONFIG}))) { & $c.Source @args; return }; ` +
      // 하위 명령(auth login 등)에는 아무것도 붙이지 않는다(--mcp-config가 뒤의 글을 파일 이름으로 읽는다)
      `if ($args.Count -gt 0 -and ([string]$args[0]) -in ${SUBCOMMANDS.map((x) => `'${x}'`).join(',')}) { & $c.Source @args; return }; ` +
      '$sid = $null; $new = $true; ' +
      'for ($i = 0; $i -lt $args.Count; $i++) { $a = [string]$args[$i]; ' +
      "if ($a -in '--resume','-r','--session-id') { $new = $false; if ($i + 1 -lt $args.Count) { $sid = [string]$args[$i + 1] }; break }; " +
      "if ($a -like '--resume=*' -or $a -like '--session-id=*') { $new = $false; $sid = $a.Split('=', 2)[1]; break }; " +
      `if ($a -in ${NOT_NEW.map((x) => `'${x}'`).join(',')}) { $new = $false } }; ` +
      `if ($args.Count -gt 0 -and ([string]$args[0]) -in ${SUBCOMMANDS.map((x) => `'${x}'`).join(',')}) { $new = $false }; ` +
      "$extra = @(); if ($new) { $sid = [guid]::NewGuid().ToString(); $extra = @('--session-id', $sid) }; " +
      `if (-not ($args.Count -gt 0 -and ([string]$args[0]) -in ${SUBCOMMANDS.map((x) => `'${x}'`).join(',')})) { foreach ($p in @($env:${ENV_PLUGIN_ALL}, $env:${ENV_PLUGIN}, ${ENV_PLUGIN_EXTRA.map((v) => `$env:${v}`).join(', ')})) { if ($p -and (Test-Path -LiteralPath (Join-Path $p '.claude-plugin/plugin.json'))) { $extra += @('--plugin-dir', $p) } } }; ` +
      `if ($sid -and $env:${ENV_MARK}) { Set-Content -LiteralPath $env:${ENV_MARK} -Value $sid -ErrorAction SilentlyContinue }; ` +
      `try { & $c.Source "--mcp-config=$env:${ENV_CONFIG}" @extra @args } finally { if ($env:${ENV_MARK}) { Remove-Item -LiteralPath $env:${ENV_MARK} -ErrorAction SilentlyContinue } } }`
    // 사용자의 프롬프트(프로필에서 정한 것 포함)를 감싸 지금 폴더를 알린다
    const osc7 =
      '; $global:__krillspacePrompt = $function:prompt; function global:prompt { $l = $executionContext.SessionState.Path.CurrentLocation; ' +
      "if ($l.Provider.Name -eq 'FileSystem') { [Console]::Write([string][char]27 + ']7;file://localhost/' + ($l.ProviderPath -replace '\\\\', '/') + [char]7) }; " +
      'if ($global:__krillspacePrompt) { & $global:__krillspacePrompt } else { "PS $l> " } }'
    return { args: [...args, '-NoExit', '-Command', fn + osc7], env: {} }
  }
  // cmd는 프롬프트 글($E = ESC, $P = 지금 폴더)로 지금 폴더를 알린다. 사용자의 PROMPT는 그 뒤에 그대로
  if (name === 'cmd') return { args: [...args, '/K', `doskey claude=claude "--mcp-config=%${ENV_CONFIG}%" $*`], env: { PROMPT: `$E]7;file://localhost/$P$E\\${env['PROMPT'] || '$P$G'}` } }
  return { args, env: {} }
}

const sameEntry = (v: unknown): boolean => JSON.stringify(v) === JSON.stringify(SERVER_ENTRY)

/**
 * 예전 판이 폴더의 .mcp.json에 넣은 이 앱의 항목을 뺀다. 사용자가 고친 항목(내용이 다름)과 다른 서버는 그대로 둔다.
 * 빼고 나서 아무것도 남지 않으면 파일을 지운다. 뺐으면 true
 */
export function unlinkConfig(dir: string, log: ModuleLogger): boolean {
  const path = join(dir, CONFIG_FILE)
  if (!existsSync(path)) return false
  let cfg: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return false
    cfg = parsed as Record<string, unknown>
  } catch {
    return false // 사용자가 직접 쓴 파일일 수 있다. 읽지 못하면 건드리지 않는다
  }
  const servers = cfg['mcpServers'] as Record<string, unknown> | undefined
  if (!servers || typeof servers !== 'object' || !sameEntry(servers[SERVER_NAME])) return false
  const { [SERVER_NAME]: _ours, ...rest } = servers
  try {
    if (!Object.keys(rest).length && Object.keys(cfg).length === 1) rmSync(path)
    else writeFileSync(path, JSON.stringify({ ...cfg, mcpServers: rest }, null, 2) + '\n')
  } catch (e) {
    const err = new AppError('MCP-0015', { reason: 'write' }, e)
    log.warn('mcp.failed', { code: err.code, reason: 'write', cause: describeCause(e) })
    return false
  }
  log.info('ai.link.cleaned', { left: Object.keys(rest).length })
  return true
}
