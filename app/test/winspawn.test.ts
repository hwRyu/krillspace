import { describe, expect, it } from 'vitest'
import { cmdQuote, resolveWindowsCommand, runnableExts, windowsSpawn, withUserBins } from '../src/main/core/winspawn'

// Windows에서 명령을 셸 문법으로 해석하지 않고 띄우는 규칙(파일 찾기는 가짜 exists로)
describe('Windows 명령 띄우기', () => {
  const env = { Path: 'C:\\Tools;"C:\\Program Files\\nodejs";', PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: 'C:\\Windows\\system32\\cmd.exe' }
  const files = new Set(['C:\\Program Files\\nodejs\\npx.cmd', 'C:\\Tools\\server.exe', 'C:\\Tools\\tool.js', 'D:\\bin\\run.bat'])
  const exists = (p: string) => files.has(p)

  it('PATH와 PATHEXT로 찾는다. 경로가 있으면 그 자리만, 실행할 수 없는 확장자는 고르지 않는다', () => {
    expect(runnableExts(env)).toEqual(['.com', '.exe', '.bat', '.cmd'])
    expect(resolveWindowsCommand('npx', env, exists)).toBe('C:\\Program Files\\nodejs\\npx.cmd')
    expect(resolveWindowsCommand('server', env, exists)).toBe('C:\\Tools\\server.exe')
    expect(resolveWindowsCommand('server.exe', env, exists)).toBe('C:\\Tools\\server.exe')
    expect(resolveWindowsCommand('D:\\bin\\run', env, exists)).toBe('D:\\bin\\run.bat')
    expect(resolveWindowsCommand('tool.js', env, exists)).toBeUndefined()
    expect(resolveWindowsCommand('/nonexistent/bin/server', env, exists)).toBeUndefined()
    expect(resolveWindowsCommand('none', {}, exists)).toBeUndefined()
  })

  it('.exe는 셸 없이, .cmd는 cmd.exe에 글자 그대로(셸 글자는 ^로 막음)', () => {
    expect(windowsSpawn('C:\\Tools\\server.exe', ['a b', '&x'], env)).toEqual({ file: 'C:\\Tools\\server.exe', args: ['a b', '&x'], verbatim: false })
    const w = windowsSpawn('C:\\Program Files\\nodejs\\npx.cmd', ['-y', 'pkg@1', 'a & calc', '%PATH%', 'say "hi"'], env)
    expect(w.file).toBe('C:\\Windows\\system32\\cmd.exe')
    expect(w.verbatim).toBe(true)
    expect(w.args.slice(0, 3)).toEqual(['/d', '/s', '/c'])
    const line = w.args[3]
    expect(line).toBe('"C:\\Program^ Files\\nodejs\\npx.cmd ^"-y^" ^"pkg@1^" ^"a^ ^&^ calc^" ^"^%PATH^%^" ^"say^ \\^"hi\\^"^""')
    // 막지 않은 & | < > %가 남지 않는다(^ 바로 뒤가 아니면)
    expect(/(^|[^^])[&|<>%]/.test(line.slice(1, -1))).toBe(false)
  })

  it('node_modules\\.bin의 .cmd는 한 번 더 막는다. 끝의 \\는 두 겹으로', () => {
    expect(cmdQuote('a&b', false)).toBe('^"a^&b^"')
    expect(cmdQuote('a&b', true)).toBe('^^^"a^^^&b^^^"')
    expect(cmdQuote('C:\\dir\\', false)).toBe('^"C:\\dir\\\\^"')
    const w = windowsSpawn('C:\\p\\node_modules\\.bin\\srv.cmd', ['x|y'], env)
    expect(w.args[3]).toContain('^^^"x^^^|y^^^"')
  })
})

describe('윈도우에서 에이전트 설치 폴더를 PATH에 더하기', () => {
  const dirs = new Set(['C:\\Users\\me\\.local\\bin', 'C:\\Users\\me\\AppData\\Roaming\\npm'])
  const isDir = (p: string) => dirs.has(p)
  it('없는 것만 끝에 더하고, Path처럼 이름의 대소문자가 달라도 그 키를 고친다', () => {
    const env = withUserBins({ USERPROFILE: 'C:\\Users\\me', APPDATA: 'C:\\Users\\me\\AppData\\Roaming', Path: 'C:\\Windows;C:\\Users\\me\\AppData\\Roaming\\npm\\' }, isDir)
    expect(env['Path']).toBe('C:\\Windows;C:\\Users\\me\\AppData\\Roaming\\npm\\;C:\\Users\\me\\.local\\bin')
    expect(env['PATH']).toBeUndefined()
  })
  it('폴더가 없으면 그대로 둔다', () => {
    expect(withUserBins({ USERPROFILE: 'D:\\x', PATH: 'C:\\Windows' }, isDir)).toEqual({ USERPROFILE: 'D:\\x', PATH: 'C:\\Windows' })
  })
})
