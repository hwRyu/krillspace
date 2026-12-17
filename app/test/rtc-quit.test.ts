// 앱을 끌 때 WebRTC 연결: 남은 것은 기다리지 않고 닫고, 그 뒤에는 새로 만들지 않는다
// (열린 채로 끝나면 node-datachannel의 정리 코드가 잠금을 기다리며 멈춰 앱이 끝나지 않는다)
import { describe, expect, it } from 'vitest'
import { closeAllRtc, offerRtc, type RtcLib } from '../src/main/net/rtc'

function fakeLib() {
  const made: { closed: number }[] = []
  const lib = {
    PeerConnection: class {
      rec = { closed: 0 }
      constructor() {
        made.push(this.rec)
      }
      close() {
        this.rec.closed++
      }
      createDataChannel() {
        return { sendMessageBinary: () => true, close: () => {}, isOpen: () => false, onOpen: () => {}, onClosed: () => {}, onError: () => {}, onMessage: () => {} }
      }
      setRemoteDescription() {}
      localDescription() {
        return null
      }
      gatheringState() {
        return 'new'
      }
      state() {
        return 'new'
      }
      onGatheringStateChange() {}
      onStateChange() {}
      onDataChannel() {}
      getSelectedCandidatePair() {
        return null
      }
    },
  } as unknown as RtcLib
  return { lib, made }
}

describe('앱을 끌 때 WebRTC', () => {
  it('남은 연결을 바로 닫고, 그 뒤의 시도는 연결을 만들지 않고 실패한다', async () => {
    const { lib, made } = fakeLib()
    let down = false
    const opts = { ice: [], timeoutMs: 60_000, via: 'hub' as const, remote: 'dev', stopped: () => down }
    const a = offerRtc(lib, opts)
    expect(made).toHaveLength(1)
    down = true
    expect(closeAllRtc()).toBe(1)
    expect(made[0].closed).toBe(1)
    a.cancel() // 이미 닫은 연결을 다시 닫아도 된다
    expect(closeAllRtc()).toBe(0)

    const late = offerRtc(lib, opts)
    expect(made).toHaveLength(1)
    await expect(late.link).rejects.toMatchObject({ code: 'NET-0020' })
  })
})
