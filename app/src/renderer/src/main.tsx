import { createRoot } from 'react-dom/client'
import { getLang, isLang, setLang } from '../../shared/i18n'
import { bridge, cmd } from './api'
import './styles.css'

// Windows: 확인 창(confirm·alert)을 닫은 뒤 입력 칸에 글자가 들어가지 않는 Electron 문제. 닫힌 뒤 창의 포커스를 메인이 다시 잡는다(app.refocus)
if (bridge.platform === 'win32') {
  const refocus = () => void cmd('app.refocus', {}).catch(() => undefined)
  const confirmRaw = window.confirm.bind(window)
  const alertRaw = window.alert.bind(window)
  window.confirm = (message?: string) => {
    const ok = confirmRaw(message)
    refocus()
    return ok
  }
  window.alert = (message?: string) => {
    alertRaw(message)
    refocus()
  }
}

// 화면 글의 언어를 먼저 정하고 앱을 불러온다(모듈 맨 위에서 t()를 부른 글도 고른 언어가 되게).
// 언어를 바꾸면 화면을 다시 읽는다(App.tsx의 onLanguage)
async function start(): Promise<void> {
  try {
    const s = await cmd('settings.get', {})
    if (isLang(s.language)) setLang(s.language)
  } catch {
    // 설정을 못 읽으면 영어로 띄운다. 실패는 메인이 기록했다
  }
  document.documentElement.lang = getLang()
  // 작은 창들도 아이콘 단추의 이름(마우스를 올리면 뜨는 설명)을 그린다
  const { Tooltip } = await import('./Icon')
  // 빠른 메모 창(전역 단축키로 뜨는 작은 창)은 같은 화면 코드의 다른 시작점이다
  if (location.hash === '#quick') {
    const { QuickCapture } = await import('./Quick')
    createRoot(document.getElementById('root')!).render(<><QuickCapture /><Tooltip /></>)
    return
  }
  // 파일 찾기 창도 같은 화면 코드의 시작점이다
  if (location.hash === '#find') {
    const { FileFinder } = await import('./FileFinder')
    createRoot(document.getElementById('root')!).render(<><FileFinder /><Tooltip /></>)
    return
  }
  // 빠른 AI 질의 창도 같은 화면 코드의 시작점이다
  if (location.hash === '#ask') {
    const { QuickAsk } = await import('./QuickAsk')
    createRoot(document.getElementById('root')!).render(<><QuickAsk /><Tooltip /></>)
    return
  }
  // 빠른 일정 추가 창도 같은 화면 코드의 시작점이다
  if (location.hash === '#event') {
    const { QuickEventWindow } = await import('./QuickEvent')
    createRoot(document.getElementById('root')!).render(<><QuickEventWindow /><Tooltip /></>)
    return
  }
  const { App } = await import('./App')
  createRoot(document.getElementById('root')!).render(<App />)
}

void start()
