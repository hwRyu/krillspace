// 프리로드. 화면에 노출하는 것은 Bridge 하나뿐이다. ipcRenderer 자체는 넘기지 않는다.

import { contextBridge, ipcRenderer } from 'electron'
import type { AppEvent, Bridge, MenuAction } from '../shared/api'

const bridge: Bridge = {
  invoke: (command, args, opId) => ipcRenderer.invoke('cmd', command, args, opId),
  onEvent: (fn) => {
    const h = (_e: unknown, ev: AppEvent) => fn(ev)
    ipcRenderer.on('event', h)
    return () => ipcRenderer.removeListener('event', h)
  },
  onMenu: (fn) => {
    const h = (_e: unknown, a: MenuAction) => fn(a)
    ipcRenderer.on('menu', h)
    return () => ipcRenderer.removeListener('menu', h)
  },
  onFlushRequest: (fn) => {
    ipcRenderer.on('flush', () => fn(() => ipcRenderer.send('flushed')))
  },
  reportError: (info) => ipcRenderer.send('renderer-error', info),
  platform: process.platform,
  tours: process.env['KRILLSPACE_TOUR'] !== '0',
}

contextBridge.exposeInMainWorld('krillspace', bridge)
