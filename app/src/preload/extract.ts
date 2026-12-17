// 문서 글 뽑기 창의 프리로드(src/main/files/extract.ts가 띄우는 숨은 창). 결과를 메인에 넘기는 함수 하나만 연다.
// ipcRenderer는 넘기지 않는다. 메인은 보낸 창이 지금 일을 맡긴 창인지 확인하고, 받은 것의 모양과 길이를 다시 본다.

import { contextBridge, ipcRenderer } from 'electron'

let sent = false
contextBridge.exposeInMainWorld('krillspaceExtract', {
  done: (reply: unknown) => {
    if (sent) return
    sent = true
    ipcRenderer.send('extract:done', reply)
  },
})
