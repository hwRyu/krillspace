// 코드 플러그인의 프리로드. 플러그인 스크립트에 krillspace 객체 하나만 열어 준다(ipcRenderer는 넘기지 않는다).
//   krillspace.call(command, args)  앱의 명령을 부른다. 허락한 권한 안의 것만 된다. 실패하면 { code, message }를 던진다
//   krillspace.handle(name, fn)     plugin.json에 밝힌 명령을 처리한다. fn(args, meta)의 값(또는 Promise)이 결과가 된다.
//                                   meta는 { source, project? }: 누가 불렀나, 어느 업무에서 불렀나(모르면 project 없음)
//   krillspace.subscribe(events)    앱 이벤트를 받는다(권한이 있는 것만). krillspace.on(fn)으로 받는다
//   krillspace.ready()              준비가 끝났다고 알린다. 15초 안에 불러야 한다

import { contextBridge, ipcRenderer } from 'electron'

type Handler = (args: unknown, meta: unknown) => unknown
const handlers = new Map<string, Handler>()
const listeners = new Set<(event: unknown) => void>()

ipcRenderer.on('plugin:invoke', async (_e, seq: number, name: string, args: unknown, meta: unknown) => {
  const fn = handlers.get(name)
  try {
    // 플러그인 개발자에게 보이는 글(플러그인이 처리 함수를 달지 않음). 이 창은 화면 언어를 모르므로 영어로 둔다
    if (!fn) throw new Error(`No handler for command: ${name}`)
    const value = await fn(args, meta && typeof meta === 'object' ? { ...(meta as object) } : { source: 'internal' })
    ipcRenderer.send('plugin:reply', seq, true, value)
  } catch (err) {
    ipcRenderer.send('plugin:reply', seq, false, null, errorText(err))
  }
})
ipcRenderer.on('plugin:event', (_e, event: unknown) => {
  for (const fn of listeners) {
    try {
      fn(event)
    } catch (err) {
      console.error(err)
    }
  }
})

/** 처리 함수가 던진 것의 글. krillspace.call이 던진 { code, message }를 그대로 다시 던져도 코드가 남게 한다 */
function errorText(err: unknown): string {
  if (err instanceof Error) return err.message
  if (err && typeof err === 'object') {
    const { code, message } = err as { code?: unknown; message?: unknown }
    if (typeof message === 'string') return typeof code === 'string' ? `${code} ${message}` : message
  }
  return String(err)
}

contextBridge.exposeInMainWorld('krillspace', {
  call: async (command: string, args?: unknown) => {
    const r = (await ipcRenderer.invoke('plugin:call', command, args ?? {})) as { ok: boolean; value?: unknown; error?: { code: string; message: string } }
    // contextBridge는 Error의 다른 속성을 넘기지 않으므로 보통 객체로 던진다
    if (!r.ok) throw { code: r.error?.code ?? 'CORE-0003', message: r.error?.message ?? '' }
    return r.value
  },
  handle: (name: string, fn: Handler) => {
    if (typeof name === 'string' && typeof fn === 'function') handlers.set(name, fn)
  },
  subscribe: (events: string[]) => ipcRenderer.send('plugin:subscribe', Array.isArray(events) ? events.map(String) : []),
  on: (fn: (event: unknown) => void) => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  },
  ready: () => ipcRenderer.send('plugin:ready'),
})
