// 플러그인이 웹 페이지를 읽는 숨은 창(src/main/plugins/web-electron.ts)의 프리로드. 페이지에는 아무것도 열어 주지 않는다.
// 페이지의 스크립트보다 먼저 alert·confirm·prompt·print를 막는다(사람이 없는 창에서 앱 창이 막히지 않게, 확인 창으로 무언가 제출되지 않게).
import { contextBridge } from 'electron'

contextBridge.executeInMainWorld({
  func: () => {
    const w = window as unknown as Record<string, unknown>
    w['alert'] = () => undefined
    w['confirm'] = () => false
    w['prompt'] = () => null
    w['print'] = () => undefined
  },
})
