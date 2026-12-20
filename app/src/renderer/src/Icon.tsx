// 아이콘(왼쪽 아이콘 줄과 도구 단추). 선 그림(stroke)이라 글자 색(currentColor)을 따른다
import { useEffect, useState, type ButtonHTMLAttributes } from 'react'

const PATHS: Record<string, string[]> = {
  // 편집기 도구: 굵게(B), 기울임(I), 취소선(S), 코드(`), 제목(H), 목록, 번호 목록, 할 일, 인용, 표, 코드 블록, 구분선
  bold: ['M7 5h6a3.5 3.5 0 0 1 0 7H7z', 'M7 12h7a3.5 3.5 0 0 1 0 7H7z'],
  italic: ['M10 5h8', 'M6 19h8', 'M14 5l-4 14'],
  strike: ['M4 12h16', 'M16.5 7.5C16 6 14.3 5 12 5c-2.8 0-4.5 1.4-4.5 3.2 0 1.4.9 2.3 2.5 2.8', 'M8 16.5C8.6 18 10.3 19 12.5 19c2.7 0 4.5-1.3 4.5-3.2 0-.7-.2-1.3-.6-1.8'],
  codeInline: ['M9 7l-5 5 5 5', 'M15 7l5 5-5 5'],
  heading: ['M6 5v14', 'M16 5v14', 'M6 12h10', 'M19 19v-6l-1.5 1'],
  list: ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M4.5 6h.01', 'M4.5 12h.01', 'M4.5 18h.01'],
  listNumber: ['M10 6h10', 'M10 12h10', 'M10 18h10', 'M4 5l1.5-1v5', 'M3.5 14.5a1.3 1.3 0 0 1 2.5.4c0 .8-2.5 2.1-2.5 3.1h2.6'],
  todo: ['M4 5h5v5H4z', 'M5.3 7.6l1.2 1.2 2.3-2.6', 'M12 7.5h8', 'M4 14h5v5H4z', 'M12 16.5h8'],
  quote: ['M5 6v12', 'M9 8h10', 'M9 12h10', 'M9 16h6'],
  table: ['M3 5h18v14H3z', 'M3 10h18', 'M3 15h18', 'M9 5v14', 'M15 5v14'],
  database: ['M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z', 'M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6', 'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3'],
  code: ['M4 4h16v16H4z', 'M10 9l-3 3 3 3', 'M14 9l3 3-3 3'],
  divider: ['M4 12h16', 'M8 7h8', 'M8 17h8'],
  // 사이드바: 왼쪽 칸이 있는 창
  sidebar: ['M3 5h18v14H3z', 'M9 5v14'],
  // 되돌리기: 왼쪽으로 도는 화살표
  reset: ['M4 12a8 8 0 1 0 2.3-5.6', 'M4 4v5h5'],
  // 노트: 접힌 모서리가 있는 종이와 줄
  notes: ['M6 3h8l4 4v14H6z', 'M14 3v4h4', 'M9 12h6', 'M9 16h6'],
  // 파일 한 개: 접힌 모서리가 있는 종이
  file: ['M6 3h8l4 4v14H6z', 'M14 3v4h4'],
  // 파일: 폴더
  files: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  // 채팅: 말풍선
  chat: ['M4 5h16v11H9l-4 4v-4H4z', 'M8 10h8', 'M8 13h5'],
  // 일정: 달력
  bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0'],
  // 알림 막음: 빗금 친 종
  bellOff: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0', 'M3 3l18 18'],
  calendar: ['M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z', 'M4 10h16', 'M8 2v4', 'M16 2v4', 'M8 14h2', 'M14 14h2', 'M8 17h2'],
  // 플러그인: 퍼즐 조각
  plugins: ['M10 4a2 2 0 0 1 4 0v2h4v4h-2a2 2 0 0 0 0 4h2v4h-4v-2a2 2 0 0 0-4 0v2H6v-4h2a2 2 0 0 0 0-4H6V6h4z'],
  // 설정: 톱니바퀴
  settings: [
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  ],
  // 도구 단추
  reply: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5V20'],
  edit: ['M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z', 'M15 5l4 4'],
  trash: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6', 'M10 11v6', 'M14 11v6'],
  link: ['M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7', 'M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7'],
  close: ['M18 6 6 18', 'M6 6l12 12'],
  // 고정: 압정
  pin: ['M9 3h6', 'M10 3v6l-3 4h10l-3-4V3', 'M12 13v8'],
  // 보관: 상자
  archive: ['M3 4h18v4H3z', 'M5 8v12h14V8', 'M10 12h4'],
  // 나가기: 문과 화살표
  leave: ['M14 4h5v16h-5', 'M10 8l-4 4 4 4', 'M6 12h10'],
  search: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M21 21l-5-5'],
  chevronDown: ['M6 9l6 6 6-6'],
  chevronUp: ['M6 15l6-6 6 6'],
  chevronRight: ['M9 6l6 6-6 6'],
  chevronLeft: ['M15 6l-6 6 6 6'],
  // 모두 펼치기·모두 접기: 겹친 꺾쇠
  expandAll: ['M7 6l5 5 5-5', 'M7 13l5 5 5-5'],
  collapseAll: ['M7 11l5-5 5 5', 'M7 18l5-5 5 5'],
  // 양식: 줄이 그어진 종이와 체크
  form: ['M5 3h14v18H5z', 'M8.5 8l1.2 1.2L12 7', 'M14 8h2.5', 'M8.5 13h7', 'M8.5 17h7'],
  plus: ['M12 5v14', 'M5 12h14'],
  noteAdd: ['M6 3h8l4 4v14H6z', 'M14 3v4h4', 'M12 11v6', 'M9 14h6'],
  folderPlus: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M12 10v6', 'M9 13h6'],
  layers: ['M12 3 2 8l10 5 10-5z', 'M2 13l10 5 10-5'],
  splitRight: ['M4 4h16v16H4z', 'M12 4v16'],
  // 나란히 보기: 오른쪽 칸에 노트
  sideNote: ['M3 4h18v16H3z', 'M13 4v16', 'M15.5 9h3', 'M15.5 12h3', 'M15.5 15h2'],
  // 크게 보기: 바깥으로 뻗는 모서리
  expand: ['M15 3h6v6', 'M9 21H3v-6', 'M21 3l-7 7', 'M3 21l7-7'],
  shrink: ['M4 14h6v6', 'M20 10h-6V4', 'M14 10l7-7', 'M3 21l7-7'],
  // 첨부: 클립
  image: ['M4 5h16v14H4z', 'M4 16l4.5-4.5 3.5 3.5 3-3 5 5', 'M8.5 9.5h.01'],
  hash: ['M9 4 7 20', 'M17 4l-2 16', 'M4.5 9h16', 'M3.5 15h16'],
  // 할 일(/): 빗금
  slash: ['M16 4 8 20'],
  // 도움말: 동그라미 안 물음표
  // 튜토리얼 다시 보기: 전구
  tour: ['M9 18h6', 'M10 21h4', 'M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.2h5c0-.9.4-1.7 1.1-2.2A6 6 0 0 0 12 3z'],
  help: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M9.6 9.4a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .8-1 1.5v.4', 'M12 16.8v.2'],
  at: ['M16 12a4 4 0 1 0-1.2 2.8', 'M16 8v5.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1'],
  clock: ['M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'M12 9v4l2.5 1.5', 'M5 3 2 6', 'M22 6l-3-3', 'M6.4 18.7 4 21', 'M17.6 18.7 20 21'],
  attach: ['M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9'],
  // 이모지: 웃는 얼굴
  smile: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M8 14s1.5 2 4 2 4-2 4-2', 'M9 9.5h.01', 'M15 9.5h.01'],
  // 대화에 보내기: 종이비행기
  share: ['M22 2 11 13', 'M22 2l-7 20-4-9-9-4z'],
  splitDown: ['M4 4h16v16H4z', 'M4 12h16'],
  dockBottom: ['M4 4h16v16H4z', 'M4 15h16'],
  dockRight: ['M4 4h16v16H4z', 'M15 4v16'],
  dockLeft: ['M4 4h16v16H4z', 'M9 4v16'],
  dockTop: ['M4 4h16v16H4z', 'M4 9h16'],
  hide: ['M6 9l6 6 6-6'],
  download: ['M12 4v11', 'M7 10l5 5 5-5', 'M5 20h14'],
  eye: ['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
  external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v6H4V6h6'],
  folderOpen: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H7l-4 9z', 'M3 19l4-9h16l-4 9z'],
  stop: ['M7 7h10v10H7z'],
  terminal: ['M3 5h18v14H3z', 'M7 10l3 2-3 2', 'M12 15h5'],
  // 에이전트: 반짝임 두 개(일을 맡기는 곳)
  agent: ['M10 3l1.8 4.7L16.5 9.5l-4.7 1.8L10 16l-1.8-4.7L3.5 9.5l4.7-1.8z', 'M18 14l.9 2.1L21 17l-2.1.9L18 20l-.9-2.1L15 17l2.1-.9z'],
  check: ['M5 12.5l4.5 4.5L19 7'],
  shield: ['M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6z', 'M9 12l2 2 4-4'],
  globe: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M3 12h18', 'M12 3c2.6 2.5 4 5.6 4 9s-1.4 6.5-4 9c-2.6-2.5-4-5.6-4-9s1.4-6.5 4-9z'],
  // AI 기록: 시계
  history: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v5l3 2'],
  // 폴더를 이 앱에 잇기(.mcp.json): 플러그
  plug: ['M9 3v5', 'M15 3v5', 'M6 8h12v3a6 6 0 0 1-12 0z', 'M12 17v4'],
  // 더 보기(메시지의 나머지 동작): 점 셋
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  // 보내기: 위로 가는 화살표
  send: ['M12 19V5', 'M6 11l6-6 6 6'],
  // 묻지 않고(대화의 모드): 번개
  bolt: ['M13 3L5 13.5h6L10 21l8-10.5h-6z'],
  // 반응 더하기: 웃는 얼굴과 더하기
  react: ['M20.5 11.5A8.5 8.5 0 1 1 12.5 3.5', 'M8.5 14s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8', 'M9 9.5h.01', 'M15 9.5h.01', 'M19 2.5v5', 'M16.5 5h5'],
}

/**
 * 아이콘만 있는 단추. 이름(label)은 마우스를 올리면 보이고(data-tip, Tooltip이 그림), 화면 읽기 프로그램에는 숨은 글로 읽힌다.
 * 숨은 글이 있으므로 시험은 단추를 글로 찾을 수 있다
 */
export function IconButton({ icon, label, className, ...rest }: { icon: string; label: string } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'title'>) {
  return (
    <button type="button" {...rest} className={`icon-btn${className ? ` ${className}` : ''}`} data-tip={label} aria-label={label}>
      <Icon name={icon} />
      <span className="sr-only">{label}</span>
    </button>
  )
}

/**
 * 물음표 배지. 설명(text)은 마우스를 올리거나 키보드로 고르면 뜬다(긴 글이라 여러 줄로 그림).
 * 화면에 늘어놓으면 어지러운 설명을 여기에 둔다
 */
export function Help({ text, testid }: { text: string; testid?: string }) {
  return (
    <span className="help-badge" tabIndex={0} role="img" aria-label={text} data-tip={text} data-tip-wide="" data-testid={testid}>
      ?
    </span>
  )
}

/** [data-tip]을 단 것에 마우스를 올리면 그 이름을 띄운다(왼쪽 아이콘 줄은 CSS로 따로 그림). 앱에 하나만 둔다 */
export function Tooltip() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; above: boolean; wide: boolean } | undefined>()
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let current: Element | null = null
    const over = (e: Event) => {
      const el = e.target instanceof Element ? e.target.closest('[data-tip]') : null
      if (el === current) return
      current = el
      clearTimeout(timer)
      setTip(undefined)
      // 왼쪽 줄의 단추는 CSS로 이름을 보인다(그 안에 뜬 알림 창의 단추는 여기서 보인다)
      if (!el || (el.closest('.rail') && !el.closest('.rail-alerts-pop'))) return
      timer = setTimeout(() => {
        const r = el.getBoundingClientRect()
        const wide = el.hasAttribute('data-tip-wide')
        // 긴 설명은 여러 줄이라 아래에 자리가 넉넉해야 하고, 좌우로 창 밖에 나가지 않게 가운데를 당긴다
        const above = r.bottom + (wide ? 200 : 34) > window.innerHeight
        const half = wide ? Math.min(170, window.innerWidth / 2 - 8) : 0
        // 짧은 이름도 창 가장자리의 단추(작은 창의 오른쪽 끝 등)에서 잘리지 않게 안쪽으로 당긴다
        const room = wide ? half : Math.min(110, window.innerWidth / 2 - 8)
        const x = Math.max(room + 8, Math.min(window.innerWidth - room - 8, r.left + r.width / 2))
        setTip({ text: el.getAttribute('data-tip') ?? '', x, y: above ? r.top - 6 : r.bottom + 6, above, wide })
      }, 350)
    }
    const hide = () => {
      clearTimeout(timer)
      current = null
      setTip(undefined)
    }
    window.addEventListener('mouseover', over)
    window.addEventListener('focusin', over)
    window.addEventListener('mousedown', hide)
    window.addEventListener('blur', hide)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('mouseover', over)
      window.removeEventListener('focusin', over)
      window.removeEventListener('mousedown', hide)
      window.removeEventListener('blur', hide)
    }
  }, [])
  if (!tip?.text) return null
  return (
    <div className={`tooltip${tip.above ? ' above' : ''}${tip.wide ? ' wide' : ''}`} data-testid="tooltip" role="tooltip" style={{ left: tip.x, top: tip.y }}>
      {tip.text}
    </div>
  )
}

export function Icon({ name }: { name: keyof typeof PATHS | string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {(PATHS[name] ?? []).map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}

/** React 밖(편집기 안의 꾸밈 등)에서 쓰는 아이콘. Icon과 같은 그림이다 */
export function iconSvg(name: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v)
  for (const d of PATHS[name] ?? []) {
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}
