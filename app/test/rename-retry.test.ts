import { describe, expect, it } from 'vitest'
import { renameRetry } from '../src/main/core/store'

const busy = (code: string) => Object.assign(new Error(code), { code })

describe('renameRetry', () => {
  it('윈도우에서 잠깐 막히면(EPERM) 다시 해서 바꿔 넣는다', () => {
    let calls = 0
    renameRetry('a', 'b', 'win32', () => {
      if (++calls < 3) throw busy('EPERM')
    })
    expect(calls).toBe(3)
  })

  it('계속 막히면 결국 오류를 던진다', () => {
    let calls = 0
    expect(() =>
      renameRetry('a', 'b', 'win32', () => {
        calls++
        throw busy('EBUSY')
      }),
    ).toThrow('EBUSY')
    expect(calls).toBe(8)
  })

  it('다른 OS나 다른 오류는 다시 하지 않는다', () => {
    let calls = 0
    expect(() =>
      renameRetry('a', 'b', 'darwin', () => {
        calls++
        throw busy('EPERM')
      }),
    ).toThrow('EPERM')
    expect(calls).toBe(1)
    calls = 0
    expect(() =>
      renameRetry('a', 'b', 'win32', () => {
        calls++
        throw busy('ENOSPC')
      }),
    ).toThrow('ENOSPC')
    expect(calls).toBe(1)
  })
})
