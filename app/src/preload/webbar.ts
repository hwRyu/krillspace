// 앱 브라우저(src/main/plugins/web-electron.ts)의 주소 줄 프리로드. 주소 줄 화면에만 붙는다(페이지에는 붙지 않는다).
import { contextBridge, ipcRenderer } from 'electron'

type BarState = { url: string; back: boolean; forward: boolean; loading: boolean; ai?: string }

contextBridge.exposeInMainWorld('bar', {
  go: (url: string) => ipcRenderer.send('webbar', 'go', String(url)),
  back: () => ipcRenderer.send('webbar', 'back'),
  forward: () => ipcRenderer.send('webbar', 'forward'),
  reload: () => ipcRenderer.send('webbar', 'reload'),
  halt: () => ipcRenderer.send('webbar', 'halt'),
  stop: () => ipcRenderer.send('webbar', 'stop'),
  onState: (cb: (s: BarState) => void) => ipcRenderer.on('webbar-state', (_e, s: BarState) => cb(s)),
})
