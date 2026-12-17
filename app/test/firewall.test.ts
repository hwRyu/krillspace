import { describe, expect, it } from 'vitest'
import { CommandRegistry } from '../src/main/core/commands'
import { Firewall, macBundle, macElevated, registerFirewall, winAddArgs, winElevated, type Exec } from '../src/main/net/firewall'
import { AppError } from '../src/shared/codes'
import { makeLogger } from './helpers'

/** 방화벽 상태를 흉내 내는 가짜 실행기: 부른 것을 적고, 규칙이 있는지를 기억한다 */
function fake(platform: string, o: { rule?: boolean; off?: boolean; cancel?: boolean; fail?: boolean } = {}) {
  let rule = !!o.rule
  const calls: { file: string; args: string[] }[] = []
  const exec: Exec = async (file, args) => {
    calls.push({ file, args })
    if (file === 'netsh') return { code: rule ? 0 : 1, out: rule ? 'Rule Name: Krillspace' : 'No rules match the specified criteria.' }
    if (file.endsWith('socketfilterfw')) {
      if (args[0] === '--getglobalstate') return { code: 0, out: o.off ? 'Firewall is disabled. (State = 0)' : 'Firewall is enabled. (State = 1)' }
      return { code: 0, out: rule ? 'The application /Applications/Krillspace.app is permitted' : 'The application /Applications/Krillspace.app is not part of the firewall' }
    }
    // 권한 창을 거쳐 실행(powershell, osascript)
    if (o.cancel) return { code: 1, out: platform === 'darwin' ? 'execution error: User canceled. (-128)' : 'The operation was canceled by the user.' }
    if (o.fail) return { code: 1, out: '' }
    const text = args.join(' ')
    rule = /add rule|--add/.test(text)
    return { code: 0, out: '' }
  }
  return { exec, calls }
}

const make = (platform: string, o: Parameters<typeof fake>[1] = {}, packaged = true) => {
  const f = fake(platform, o)
  const exe = platform === 'darwin' ? '/Applications/Krillspace.app/Contents/MacOS/Krillspace' : "C:\\Program Files\\Krill's\\Krillspace.exe"
  return { ...f, fw: new Firewall({ platform, exe, packaged, exec: f.exec, log: makeLogger().module('net') }) }
}

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p
    return 'ok'
  } catch (e) {
    return e instanceof AppError ? e.code : String(e)
  }
}

describe('PC 방화벽 허용 규칙', () => {
  it('Windows: 관리자 권한 창을 거쳐 netsh로 넣고 뺀다', async () => {
    const t = make('win32')
    expect(await t.fw.status()).toEqual({ state: 'missing', platform: 'win32' })
    expect(await t.fw.set(true, 'o')).toEqual({ state: 'allowed', platform: 'win32' })
    const ps = t.calls.find((c) => c.file === 'powershell.exe')!
    expect(ps.args.join(' ')).toContain('-Verb RunAs')
    // 실행 파일 경로의 작은따옴표는 PowerShell 글 안에서 두 번 적는다
    expect(ps.args.join(' ')).toContain("program=\"C:\\Program Files\\Krill''s\\Krillspace.exe\"")
    expect(await t.fw.set(false, 'o')).toEqual({ state: 'missing', platform: 'win32' })
  })

  it('macOS: .app 묶음을 관리자 암호 창(osascript)으로 socketfilterfw에 넣는다', async () => {
    const t = make('darwin')
    expect(await t.fw.set(true, 'o')).toEqual({ state: 'allowed', platform: 'darwin' })
    const os = t.calls.find((c) => c.file === 'osascript')!
    expect(os.args[1]).toContain('with administrator privileges')
    expect(os.args[1]).toContain("'/Applications/Krillspace.app'")
    expect(os.args[1]).toContain('--unblockapp')
  })

  it('이미 그 상태거나 방화벽이 꺼져 있으면 권한 창을 띄우지 않는다', async () => {
    const on = make('win32', { rule: true })
    expect((await on.fw.set(true, 'o')).state).toBe('allowed')
    const off = make('darwin', { off: true })
    expect((await off.fw.set(true, 'o')).state).toBe('off')
    expect([...on.calls, ...off.calls].some((c) => c.file === 'powershell.exe' || c.file === 'osascript')).toBe(false)
  })

  it('권한 창을 닫으면 NET-0029, 바뀌지 않으면 NET-0028', async () => {
    expect(await codeOf(make('win32', { cancel: true }).fw.set(true, 'o'))).toBe('NET-0029')
    expect(await codeOf(make('darwin', { cancel: true }).fw.set(true, 'o'))).toBe('NET-0029')
    expect(await codeOf(make('win32', { fail: true }).fw.set(true, 'o'))).toBe('NET-0028')
  })

  it('설치하지 않은 앱과 그 밖의 OS는 바꾸지 않는다(NET-0028)', async () => {
    const dev = make('win32', {}, false)
    expect((await dev.fw.status()).state).toBe('dev')
    expect(await codeOf(dev.fw.set(true, 'o'))).toBe('NET-0028')
    const linux = make('linux')
    expect((await linux.fw.status()).state).toBe('unsupported')
    expect(await codeOf(linux.fw.set(true, 'o'))).toBe('NET-0028')
    expect(dev.calls.length + linux.calls.length).toBe(0)
  })

  it('명령은 화면 전용이라 AI 도구가 아니다', () => {
    const commands = new CommandRegistry(makeLogger())
    registerFirewall(commands, make('win32').fw)
    expect(commands.aiTools().some((x) => x.id.startsWith('net.firewall'))).toBe(false)
  })

  it('따옴표와 묶음 경로', () => {
    expect(macBundle('/Applications/Krillspace.app/Contents/MacOS/Krillspace')).toBe('/Applications/Krillspace.app')
    expect(winAddArgs('C:\\a.exe')).toBe('advfirewall firewall add rule name="Krillspace" dir=in action=allow program="C:\\a.exe" enable=yes profile=any')
    expect(winElevated("x'y").join(' ')).toContain("-ArgumentList 'x''y'")
    expect(macElevated([['/bin/x', "a'b"]])[1]).toBe(`do shell script "'/bin/x' 'a'\\\\''b'" with administrator privileges`)
  })
})
