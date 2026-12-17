// 이 PC의 방화벽에 앱의 들어오는 연결을 허용하는 규칙을 넣고 뺀다(설정 > 네트워크의 단추).
// - Windows: netsh로 이 앱 실행 파일의 인바운드 허용 규칙(이름 "Krillspace"). 관리자 권한이 필요해 UAC 창을 띄운다(사용자가 직접 허락).
// - macOS: 응용 프로그램 방화벽(socketfilterfw)에 앱을 넣고 허용한다. 관리자 암호 창을 띄운다(사용자가 직접 넣음).
// - 그 밖의 OS는 지원하지 않는다.
// 프로그램 단위 규칙이라 포트를 바꿔도 다시 할 필요가 없고, WebRTC(UDP)도 함께 허용된다.
// 화면 전용 명령이다(AI·플러그인은 부르지 못함). 로그에는 OS와 결과만 남기고 경로는 남기지 않는다.
import { z } from 'zod'
import { AppError } from '../../shared/codes'
import type { CommandRegistry } from '../core/commands'
import type { ModuleLogger } from '../core/log'

export const RULE_NAME = 'Krillspace'

export type FirewallState = 'allowed' | 'missing' | 'off' | 'unsupported' | 'dev'

export interface FirewallStatus {
  state: FirewallState
  platform: string
}

/** 프로그램을 돌려 끝 코드와 출력을 받는다(셸을 거치지 않음) */
export type Exec = (file: string, args: string[]) => Promise<{ code: number; out: string }>

export interface FirewallDeps {
  platform: string
  /** 앱 실행 파일 경로(process.execPath) */
  exe: string
  /** 설치된 앱인가(개발 중 실행이면 Electron 자체를 등록하게 되므로 막는다) */
  packaged: boolean
  exec: Exec
  log: ModuleLogger
}

const SOCKETFW = '/usr/libexec/ApplicationFirewall/socketfilterfw'

/** macOS: 실행 파일이 든 .app 묶음 */
export const macBundle = (exe: string): string => /^(.*?\.app)(\/|$)/.exec(exe)?.[1] ?? exe

/** PowerShell의 작은따옴표 글 */
const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`
/** AppleScript의 큰따옴표 글 */
const asQuote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
/** sh의 작은따옴표 글 */
const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** Windows: 관리자 권한으로 netsh를 돌리는 PowerShell 명령. 끝 코드를 돌려준다 */
export function winElevated(netshArgs: string): string[] {
  // 권한 창을 닫으면 Start-Process가 오류를 내므로 멈추게 해 끝 코드가 1이 되게 한다("canceled by the user")
  const script = `$ErrorActionPreference = 'Stop'; $p = Start-Process -FilePath netsh -ArgumentList ${psQuote(netshArgs)} -Verb RunAs -Wait -PassThru -WindowStyle Hidden; exit $p.ExitCode`
  return ['-NoProfile', '-NonInteractive', '-Command', script]
}

export function winAddArgs(exe: string): string {
  return `advfirewall firewall add rule name="${RULE_NAME}" dir=in action=allow program="${exe}" enable=yes profile=any`
}

export function winDeleteArgs(): string {
  return `advfirewall firewall delete rule name="${RULE_NAME}"`
}

/** macOS: 관리자 암호 창을 띄워 socketfilterfw를 돌리는 osascript 인자 */
export function macElevated(commands: string[][]): string[] {
  const sh = commands.map((c) => c.map(shQuote).join(' ')).join(' && ')
  return ['-e', `do shell script ${asQuote(sh)} with administrator privileges`]
}

export class Firewall {
  constructor(private d: FirewallDeps) {}

  private get app(): string {
    return this.d.platform === 'darwin' ? macBundle(this.d.exe) : this.d.exe
  }

  async status(): Promise<FirewallStatus> {
    const platform = this.d.platform
    if (platform !== 'win32' && platform !== 'darwin') return { state: 'unsupported', platform }
    if (!this.d.packaged) return { state: 'dev', platform }
    if (platform === 'win32') {
      const r = await this.d.exec('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${RULE_NAME}`])
      return { state: r.code === 0 ? 'allowed' : 'missing', platform }
    }
    const g = await this.d.exec(SOCKETFW, ['--getglobalstate'])
    // "Firewall is disabled. (State = 0)"
    if (/State = 0|disabled/i.test(g.out)) return { state: 'off', platform }
    const b = await this.d.exec(SOCKETFW, ['--getappblocked', this.app])
    return { state: /permitted|is not blocked|allowed/i.test(b.out) && !/does not exist|not part of/i.test(b.out) ? 'allowed' : 'missing', platform }
  }

  /** on이면 허용 규칙을 넣고, 아니면 뺀다. 사용자가 권한 창을 닫으면 NET-0029 */
  async set(on: boolean, opId: string): Promise<FirewallStatus> {
    const now = await this.status()
    if (now.state === 'unsupported' || now.state === 'dev') throw new AppError('NET-0028', { platform: now.platform, reason: now.state })
    // 이미 그 상태면(방화벽이 꺼져 있어도) 권한 창을 띄우지 않는다
    if (now.state === 'off' || (on ? now.state === 'allowed' : now.state === 'missing')) return now
    let r: { code: number; out: string }
    if (this.d.platform === 'win32') {
      r = await this.d.exec('powershell.exe', winElevated(on ? winAddArgs(this.d.exe) : winDeleteArgs()))
    } else {
      const cmds = on ? [[SOCKETFW, '--add', this.app], [SOCKETFW, '--unblockapp', this.app]] : [[SOCKETFW, '--remove', this.app]]
      r = await this.d.exec('osascript', macElevated(cmds))
    }
    const canceled = r.code !== 0 && /cancel|취소|-128|1223/i.test(r.out) // i18n-ok 한국어 Windows의 취소 글
    this.d.log.info('net.firewall.set', { opId, on, ok: r.code === 0, canceled, exit: r.code })
    if (canceled) throw new AppError('NET-0029', { on })
    const after = await this.status()
    if (on ? after.state !== 'allowed' : after.state === 'allowed') throw new AppError('NET-0028', { platform: this.d.platform, reason: 'exit', exit: r.code })
    return after
  }
}

export function registerFirewall(commands: CommandRegistry, fw: Firewall): void {
  commands.register({
    id: 'net.firewall',
    title: 'Firewall status',
    module: 'net',
    readOnly: true,
    uiOnly: true,
    args: z.object({}),
    run: () => fw.status(),
  })
  commands.register({
    id: 'net.firewallSet',
    title: 'Allow or block in this PC firewall',
    module: 'net',
    readOnly: false,
    // 이 PC의 보안 설정을 바꾸므로 사용자가 화면에서 누를 때만
    uiOnly: true,
    args: z.object({ on: z.boolean() }),
    run: (a, ctx) => fw.set(a.on, ctx.opId),
  })
}
