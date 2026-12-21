// 터미널 패널. 화면은 글자를 그리고 키 입력을 넘길 뿐이고, 셸은 메인 프로세스가 띄운다.
// 세션과 탭별 배치(분할)는 메인에 있으므로 창을 다시 띄워도 이어서 볼 수 있다(목록, 배치, 최근 출력을 다시 받는다).
// 탭 하나는 칸 하나이거나, 좌우·위아래로 나눈 여러 칸이다. 칸 하나가 터미널 세션 하나다.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { getDragLink, hasDragLink, shellPath } from './dragLink'
import { quoteArg } from './agentAsk'
import { agentKindOf } from '../../shared/agentKind'
import { findTermLinks, joinLines, pathContinues } from '../../shared/termlinks'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { AiStatus, TermGroup, TermInfo, TermNode, TermState, TermTabs, TermWaitReason } from '../../shared/api'
import { bridge, cmd, errorCode } from './api'
import { t, getLang } from '../../shared/i18n'
import { Help, IconButton } from './Icon'

export type TermDock = 'bottom' | 'right'

export interface TerminalHandle {
  /** 코드를 지금 보는 터미널에 붙여 넣고 실행한다. 터미널이 없으면 새로 연다 */
  run(code: string): Promise<void>
  /** pick이면 OS 창에서 폴더를 골라 거기서 연다 */
  newSession(pick?: boolean): Promise<void>
  /** 옆 탭으로 간다(1: 다음, -1: 이전) */
  step(delta: number): void
  /** 지금 칸을 나누고 새 터미널을 연다(row: 옆으로, col: 아래로) */
  split(dir: 'row' | 'col'): Promise<void>
  /** 같은 탭의 옆 칸으로 간다 */
  pane(delta: number): void
  /** 새 묶음을 만든다. pick이면 OS 창에서 폴더를 골라 그 폴더의 묶음으로 */
  newGroup(pick?: boolean): Promise<void>
  /** 옆 묶음으로 간다 */
  group(delta: number): void
  /** 그 터미널의 칸을 보인다. 없는 터미널이면 false */
  select(id: string): boolean
  /**
   * 에이전트를 새 탭에서 띄운다: 에이전트 명령 뒤에 맡길 글을 인자로 붙이거나(prompt),
   * 작업 탭에서 뒤에서 돌린 대화를 이어 한다(resume: Claude Code의 대화 ID). 연 터미널의 ID.
   * channel이면 그 채널에 이은 폴더에서 열고, 그 탭의 에이전트는 채널의 팀 지침을 받는다
   */
  ask(req: { command: string; prompt?: string; resume?: string; title: string; channel?: { ws: string; channel: string } }): Promise<string | undefined>
  focus(): void
  /** 새 탭을 열어 명령을 넣는다. enter면 실행까지(설치 명령처럼 사용자가 보고 실행할 것은 넣기만) */
  type(req: { code: string; title: string; enter: boolean }): Promise<string | undefined>
}

interface Props {
  visible: boolean
  onError(e: unknown): void
  onNotice(text: string): void
  onClose(): void
  /** 선택한 출력을 노트에 넣는다. 열린 노트가 없으면 undefined */
  onInsert?: (markdown: string) => void
  /** 글자 크기(앱 설정). 바꾸면 열려 있는 터미널에도 바로 반영한다 */
  fontSize?: number
  /** 패널을 두는 곳과 크기(그 방향으로 차지하는 몫) */
  dock: TermDock
  size: number
  onDock(dock: TermDock): void
  /** done은 끌기를 마쳤을 때(이때 저장한다) */
  onSize(size: number, done: boolean): void
  /** 터미널 글 속의 krillspace:// 링크나 파일 경로를 Cmd/Ctrl+클릭했다(파일은 링크로 바꿔 준다) */
  onOpenLink(link: string): void
}

interface View {
  term: Terminal
  fit: FitAddon
  host: HTMLDivElement
  exited: boolean
}

export const TERM_SIZE_MIN = 0.2
export const TERM_SIZE_MAX = 0.8
const RATIO_MIN = 0.15

const dark = () => window.matchMedia('(prefers-color-scheme: dark)').matches
const theme = () =>
  dark()
    ? { background: '#1c1c1b', foreground: '#e8e7e3', cursor: '#6ea2f5', selectionBackground: '#2c4470' }
    : { background: '#ffffff', foreground: '#1f1f1d', cursor: '#2f6fde', selectionBackground: '#cfe0fb' }

const panesOf = (n: TermNode): string[] => ('pane' in n ? [n.pane] : [...panesOf(n.a), ...panesOf(n.b)])
const withRatio = (n: TermNode, split: string, ratio: number): TermNode =>
  'pane' in n ? n : n.split === split ? { ...n, ratio } : { ...n, a: withRatio(n.a, split, ratio), b: withRatio(n.b, split, ratio) }
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
/** 고른 글을 클립보드에(줄 끝 빈칸은 뺀다) */
const copyTerm = (term: Terminal) => {
  const text = term.getSelection().replace(/[ \t]+$/gm, '')
  if (text) void navigator.clipboard.writeText(text)
}
/** 클립보드 글을 터미널에 붙여 넣는다(여러 줄은 터미널의 붙여넣기 방식으로, 셸이 한 번에 받는다) */
const pasteTerm = (term: Terminal, onError: (e: unknown) => void) =>
  void cmd('term.clipboard', {}).then((text) => text && term.paste(text), onError)

export const TerminalPanel = forwardRef<TerminalHandle, Props>(function TerminalPanel(props, ref) {
  const [sessions, setSessions] = useState<TermInfo[]>([])
  const [layout, setLayout] = useState<TermNode[]>([])
  const [groups, setGroups] = useState<TermGroup[]>([])
  /** 묶음이 하나뿐일 때도 목록을 보이기 */
  const [rail, setRail] = useState(false)
  const [renamingGroup, setRenamingGroup] = useState<{ id: string; text: string } | null>(null)
  /** 탭·묶음의 오른쪽 단추 메뉴 */
  const [tabMenu, setTabMenu] = useState<{ kind: 'tab' | 'group'; id: string; x: number; y: number } | null>(null)
  /** 터미널 글 위의 오른쪽 단추 메뉴(복사, 붙여넣기, 모두 선택) */
  const [bodyMenu, setBodyMenu] = useState<{ term: Terminal; x: number; y: number; sel: boolean } | null>(null)
  useEffect(() => {
    if (!bodyMenu) return
    const shut = () => setBodyMenu(null)
    window.addEventListener('mousedown', shut)
    window.addEventListener('blur', shut)
    return () => {
      window.removeEventListener('mousedown', shut)
      window.removeEventListener('blur', shut)
    }
  }, [bodyMenu])
  useEffect(() => {
    if (!tabMenu) return
    const shut = () => setTabMenu(null)
    window.addEventListener('mousedown', shut)
    window.addEventListener('blur', shut)
    return () => {
      window.removeEventListener('mousedown', shut)
      window.removeEventListener('blur', shut)
    }
  }, [tabMenu])
  /** 입력을 받는 칸 */
  const [active, setActive] = useState<string | null>(null)
  const [ai, setAi] = useState<AiStatus | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  /** 보이지 않는 탭의 터미널 화면을 두는 곳 */
  const park = useRef<HTMLDivElement>(null)
  /** 지금 그려진 칸의 자리 */
  const slots = useRef(new Map<string, HTMLDivElement>())
  const views = useRef(new Map<string, View>())
  /** 최근에 본 칸의 순서(탭을 누르면 그 탭에서 마지막에 보던 칸으로 간다) */
  const recent = useRef<string[]>([])
  const activeRef = useRef<string | null>(null)
  activeRef.current = active
  const layoutRef = useRef<TermNode[]>([])
  layoutRef.current = layout
  const sessionsRef = useRef<TermInfo[]>([])
  sessionsRef.current = sessions
  const groupsRef = useRef<TermGroup[]>([])
  groupsRef.current = groups
  /** 그 터미널이 든 묶음 */
  const groupIdOf = (id: string | null | undefined) => sessionsRef.current.find((s) => s.id === id)?.group
  /** 그 묶음의 탭들 */
  const tabsIn = (group: string | undefined, list = layoutRef.current) => list.filter((n) => groupIdOf(panesOf(n)[0]) === group)
  const cb = useRef(props)
  cb.current = props
  const loaded = useRef(false)
  const opening = useRef<Promise<string | undefined> | null>(null)
  /** 이름을 고치는 터미널 */
  const [renaming, setRenaming] = useState<{ id: string; text: string; at: 'tab' | 'pane' } | null>(null)
  const dragging = useRef<string | null>(null)

  const tabOf = (id: string | null, list = layoutRef.current) => (id ? list.find((n) => panesOf(n).includes(id)) : undefined)
  const activeTab = tabOf(active, layout)
  const shown = activeTab ? panesOf(activeTab) : []
  const shownKey = shown.join()

  /** 보이는 칸들의 글자 칸 수를 자리에 맞춘다 */
  const fitShown = useCallback(() => {
    // 가려진 패널은 크기가 0이라 맞출 수 없다
    if (!stage.current || stage.current.offsetHeight < 20) return
    for (const [id, slot] of slots.current) {
      if (slot.offsetWidth >= 20 && slot.offsetHeight >= 20) views.current.get(id)?.fit.fit()
    }
  }, [])

  const fontSize = props.fontSize ?? 13
  useEffect(() => {
    for (const v of views.current.values()) v.term.options.fontSize = fontSize
    // 글자 크기가 바뀌면 칸 수가 달라진다
    fitShown()
  }, [fontSize, fitShown])

  /** 초점을 줄 칸. 자리(slot)에 놓이기 전이면 놓인 뒤(배치 효과)에 준다 */
  const pendingFocus = useRef<string | null>(null)
  const tryFocus = useCallback(() => {
    const id = pendingFocus.current
    if (!id) return
    // 그 사이에 다른 칸으로 갔으면 두어야 한다
    if (activeRef.current !== id) return void (pendingFocus.current = null)
    const v = views.current.get(id)
    // 치워 둔 자리에 있으면 아직이다. 자리를 옮기면(appendChild) 초점이 풀리므로 놓인 뒤에 준다
    if (!v || v.host.parentElement === park.current || v.host.style.display === 'none') return
    pendingFocus.current = null
    // 패널 안의 이름 입력칸에 쓰는 중이면 초점을 빼앗지 않는다(빼앗으면 입력칸이 닫힌다)
    const typing = document.activeElement
    if (typing instanceof HTMLInputElement && typing.closest('.term-panel')) return
    v.term.focus()
  }, [])

  const focusPane = useCallback(
    (id: string) => {
      recent.current = [id, ...recent.current.filter((x) => x !== id)]
      setActive(id)
      activeRef.current = id
      pendingFocus.current = id
      // 이미 자리에 있으면 지금 준다. 아니면 배치 효과가 자리에 놓은 뒤에 준다
      tryFocus()
    },
    [tryFocus],
  )

  /** 세션 하나를 그릴 화면을 만든다. id는 셸이 뜬 뒤에 정해지므로 함수로 받는다 */
  const makeView = useCallback((getId: () => string | undefined): View => {
    const host = document.createElement('div')
    host.className = 'term-host'
    park.current!.appendChild(host)
    const term = new Terminal({ cursorBlink: true, fontSize: cb.current.fontSize ?? 13, fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, 'D2Coding', monospace", scrollback: 5000, theme: theme(), macOptionClickForcesSelection: true })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    const v: View = { term, fit, host, exited: false }
    // 복사·붙여넣기. mac은 편집 메뉴의 Cmd+C·Cmd+V가 그대로 된다. 윈도우·리눅스는 고른 글이 있을 때 Ctrl+C가 복사(고른 글이 없으면
    // 그대로 ^C로 멈추기), Ctrl+Shift+C도 복사, Ctrl+V·Ctrl+Shift+V는 붙여넣기(윈도우 터미널과 같다)
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || bridge.platform === 'darwin' || !e.ctrlKey || e.altKey || e.metaKey) return true
      const k = e.key.toLowerCase()
      if (k === 'c' && (e.shiftKey || term.hasSelection())) {
        e.preventDefault()
        copyTerm(term)
        term.clearSelection()
        return false
      }
      if (k === 'v') {
        e.preventDefault()
        pasteTerm(term, cb.current.onError)
        return false
      }
      return true
    })
    host.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      setBodyMenu({ term, x: Math.max(4, Math.min(e.clientX, window.innerWidth - 190)), y: e.clientY, sel: term.hasSelection() })
    })
    // 글 속의 앱 링크와 파일 경로: Cmd/Ctrl+클릭하면 앱에서 연다(AI가 만든 문서·그림을 바로 보게)
    term.registerLinkProvider({
      provideLinks: (y, done) => {
        // 한글처럼 두 칸을 쓰는 글자가 있어 글 위치와 칸 위치가 다르다: 글자마다 칸을 적어 둔다
        const read = (row: number) => {
          const line = term.buffer.active.getLine(row - 1)
          if (!line) return undefined
          let text = ''
          const col: number[] = []
          for (let x = 0; x < line.length; x++) {
            const c = line.getCell(x)
            if (!c || c.getWidth() === 0) continue
            const ch = c.getChars() || ' '
            for (let i = 0; i < ch.length; i++) col.push(x)
            text += ch
          }
          // 줄 끝의 빈칸은 뺀다(잘린 경로를 이을 때 윗줄의 끝을 알려고)
          const trimmed = text.trimEnd()
          return { row, line, text: trimmed, col, wrapped: line.isWrapped }
        }
        const cur = read(y)
        if (!cur) return done(undefined)
        // 긴 경로는 터미널 폭에서 두 줄로 잘린다(터미널이 넘겼거나, Claude Code 같은 화면이 스스로 나눴거나): 이어진 줄을 붙여서 찾는다
        const rows = [cur]
        const prev = read(y - 1)
        if (prev && (cur.wrapped || pathContinues(prev.text, cur.text))) rows.unshift(prev)
        const next = read(y + 1)
        if (next && (next.wrapped || pathContinues(cur.text, next.text))) rows.push(next)
        const joined = joinLines(rows.map((r) => r.text), rows.map((r) => r.wrapped))
        const mine = rows.indexOf(cur)
        // 이 줄에 걸친 것만
        const hits = findTermLinks(joined.text).filter((h) => joined.at.slice(h.start, h.end).some((p) => p.line === mine))
        if (!hits.length) return done(undefined)
        const cellOf = (i: number, end: boolean) => {
          const p = joined.at[i]!
          const r = rows[p.line]!
          const x = r.col[p.index]!
          return { x: x + 1 + (end && r.line.getCell(x)?.getWidth() === 2 ? 1 : 0), y: r.row }
        }
        done(
          hits.map((h) => ({
            text: h.text,
            range: { start: cellOf(h.start, false), end: cellOf(h.end - 1, true) },
            decorations: { underline: true, pointerCursor: true },
            activate: (e: MouseEvent) => {
              if (!(e.metaKey || e.ctrlKey)) return
              if (h.kind === 'app') return cb.current.onOpenLink(h.text)
              const id = getId()
              if (!id) return
              cmd('ui.openPath', { term: id, path: h.text }).then(
                (r) => cb.current.onOpenLink(r.link),
                // 못 찾은 경로는 무엇을 찾았는지 화면에만 알린다(경로는 로그에 넣지 않음)
                (err) => (errorCode(err) === 'CORE-0021' ? cb.current.onNotice(t("Can't find {path} from this terminal's folder.", { path: h.text.slice(0, 200) })) : cb.current.onError(err)),
              )
            },
            hover: () => {
              host.title = t(bridge.platform === 'darwin' ? 'Cmd+click to open in the app' : 'Ctrl+click to open in the app')
            },
            leave: () => {
              host.title = ''
            },
          })),
        )
      },
    })
    host.addEventListener('dragover', (e) => {
      if (!hasDragLink(e) || v.exited) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    })
    host.addEventListener('drop', (e) => {
      const dl = getDragLink(e)
      if (!dl || v.exited) return
      e.preventDefault()
      term.paste(`${dl.path ? shellPath(dl.path) : dl.link} `)
      term.focus()
    })
    term.onData((data) => {
      const id = getId()
      if (id && !v.exited) cmd('term.write', { id, data }).catch((e) => cb.current.onError(e))
    })
    term.onResize(({ cols, rows }) => {
      const id = getId()
      if (id && !v.exited) cmd('term.resize', { id, cols, rows }).catch((e) => cb.current.onError(e))
    })
    // 칸을 누르면 그 칸이 입력을 받는다
    host.addEventListener('focusin', () => {
      const id = getId()
      if (id && activeRef.current !== id) {
        recent.current = [id, ...recent.current.filter((x) => x !== id)]
        activeRef.current = id
        setActive(id)
      }
    })
    return v
  }, [])

  const dropView = (id: string) => {
    const v = views.current.get(id)
    v?.term.dispose()
    v?.host.remove()
    views.current.delete(id)
    recent.current = recent.current.filter((x) => x !== id)
  }

  /** 새 터미널의 크기. 자리에 놓이면 다시 맞춘다 */
  const sizeHint = () => {
    const v = activeRef.current ? views.current.get(activeRef.current) : undefined
    return v ? { cols: v.term.cols, rows: v.term.rows } : { cols: 80, rows: 24 }
  }

  const open = useCallback(
    (how: { pick?: boolean; split?: 'row' | 'col'; group?: 'new' | 'pick'; title?: string; channel?: { ws: string; channel: string } } = {}): Promise<string | undefined> => {
      // 여는 중에 또 누르면 같은 세션을 기다린다
      opening.current ??= (async () => {
        let id: string | undefined
        const v = makeView(() => id)
        const fail = () => {
          v.term.dispose()
          v.host.remove()
          return undefined
        }
        try {
          const beside = how.split ? activeRef.current : null
          // 새 탭은 패널을 다 쓰므로 치워 둔 자리(패널과 같은 크기)에서 미리 맞춘다
          if (!beside && stage.current && stage.current.offsetHeight >= 20) v.fit.fit()
          const size = beside ? sizeHint() : { cols: v.term.cols, rows: v.term.rows }
          if (beside) {
            const r = await cmd('term.split', { id: beside, dir: how.split!, ...size })
            id = r.id
            views.current.set(r.id, v)
            setSessions(r.sessions)
            setLayout(r.layout)
            setGroups(r.groups)
          } else {
            // 지금 보는 묶음에 탭을 더한다
            const group = groupIdOf(activeRef.current)
            const info = how.group
              ? await cmd('term.groupNew', { ...size, pick: how.group === 'pick' })
              : how.channel
                ? await cmd('term.openChannel', { ...size, ...how.channel, title: how.title })
                : how.pick
                ? await cmd('term.openIn', { ...size, group })
                : await cmd('term.open', { ...size, group, title: how.title })
            // 폴더 고르기를 그만둠
            if (!info) return fail()
            id = info.id
            views.current.set(info.id, v)
            const tabs = await cmd('term.tabs', {})
            sessionsRef.current = tabs.sessions
            setSessions(tabs.sessions)
            setLayout(tabs.layout)
            setGroups(tabs.groups)
          }
          focusPane(id!)
          void cmd('ai.status', {}).then(setAi, () => undefined)
          return id
        } catch (e) {
          cb.current.onError(e)
          return fail()
        } finally {
          opening.current = null
        }
      })()
      return opening.current
    },
    [makeView, focusPane],
  )

  /** 받은 목록과 배치로 바꾸고, 입력을 받던 칸이 없어졌으면 옮긴다 */
  const took = useCallback(
    (tabs: TermTabs, near: string[] = []) => {
      sessionsRef.current = tabs.sessions
      setSessions(tabs.sessions)
      setLayout(tabs.layout)
      setGroups(tabs.groups)
      const alive = new Set(tabs.sessions.map((s) => s.id))
      if (activeRef.current && alive.has(activeRef.current)) return
      // 같은 탭에 남은 칸, 그다음은 최근에 본 칸
      const next = [...near, ...recent.current, ...tabs.sessions.map((s) => s.id).reverse()].find((id) => alive.has(id))
      if (next) focusPane(next)
      else {
        setActive(null)
        cb.current.onClose()
      }
    },
    [focusPane],
  )

  const close = useCallback(
    async (ids: string[]) => {
      const near = ids.flatMap((id) => panesOf(tabOf(id) ?? { pane: id })).filter((id) => !ids.includes(id))
      let tabs: TermTabs | undefined
      for (const id of ids) {
        try {
          tabs = await cmd('term.close', { id })
          dropView(id)
        } catch (e) {
          cb.current.onError(e)
        }
      }
      if (tabs) took(tabs, near)
    },
    [took],
  )

  // 처음 보일 때: 메인에 남아 있는 세션을 이어 받고, 없으면 하나 연다
  useEffect(() => {
    if (!props.visible) return
    if (loaded.current) {
      requestAnimationFrame(() => {
        fitShown()
        if (activeRef.current) views.current.get(activeRef.current)?.term.focus()
        else void open()
      })
      return
    }
    loaded.current = true
    void (async () => {
      void cmd('ai.status', {}).then(setAi, () => undefined)
      let tabs: TermTabs = { sessions: [], layout: [], groups: [] }
      try {
        // 앱을 켜고 처음이면 지난번의 탭과 배치를 되살린다
        tabs = await cmd('term.tabs', { restore: true })
      } catch (e) {
        cb.current.onError(e)
      }
      for (const info of tabs.sessions) {
        const v = makeView(() => info.id)
        v.exited = !!info.exited
        views.current.set(info.id, v)
        try {
          const snap = await cmd('term.snapshot', { id: info.id })
          v.term.write(snap.text)
          if (info.exited) v.term.write(endedText(info.exited.exitCode))
        } catch (e) {
          cb.current.onError(e)
        }
      }
      // 그 사이에 연 터미널이 있으면 뒤에 둔다
      const known = new Set(tabs.sessions.map((s) => s.id))
      setSessions((cur) => [...tabs.sessions, ...cur.filter((s) => !known.has(s.id))])
      setLayout((cur) => [...tabs.layout, ...cur.filter((n) => !panesOf(n).some((id) => known.has(id)))])
      setGroups((cur) => [...tabs.groups, ...cur.filter((g) => !tabs.groups.some((x) => x.id === g.id))])
      if (activeRef.current && views.current.has(activeRef.current)) return
      if (tabs.sessions.length) focusPane(tabs.sessions.at(-1)!.id)
      else await open()
    })()
  }, [props.visible, fitShown, makeView, open, focusPane])

  useEffect(() => {
    const off = bridge.onEvent((e) => {
      if (e.name === 'term.data') views.current.get(e.id)?.term.write(e.data)
      else if (e.name === 'term.state') setSessions((s) => s.map((x) => (x.id === e.id ? { ...x, state: e.state, reason: e.reason, agent: e.agent, program: e.program } : x)))
      else if (e.name === 'term.exited') {
        const v = views.current.get(e.id)
        if (v) {
          v.exited = true
          v.term.write(endedText(e.exitCode))
        }
        setSessions((s) => s.map((x) => (x.id === e.id ? { ...x, exited: { exitCode: e.exitCode, signal: e.signal }, state: 'idle', reason: undefined, agent: undefined, program: undefined } : x)))
      }
    })
    const ro = new ResizeObserver(() => fitShown())
    if (stage.current) ro.observe(stage.current)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onScheme = () => {
      for (const v of views.current.values()) v.term.options.theme = theme()
    }
    mq.addEventListener('change', onScheme)
    const all = views.current
    return () => {
      off()
      ro.disconnect()
      mq.removeEventListener('change', onScheme)
      // 화면만 없앤다. 셸은 메인에서 계속 돈다
      for (const v of all.values()) v.term.dispose()
      all.clear()
    }
  }, [fitShown])

  // 터미널 화면을 보이는 칸의 자리에 놓고, 보이지 않는 탭의 것은 치워 둔다
  useLayoutEffect(() => {
    for (const [id, v] of views.current) {
      const slot = slots.current.get(id)
      if (slot) {
        if (v.host.parentElement !== slot) slot.appendChild(v.host)
        v.host.style.display = ''
      } else {
        if (park.current && v.host.parentElement !== park.current) park.current.appendChild(v.host)
        v.host.style.display = 'none'
      }
    }
    fitShown()
    tryFocus()
  }, [layout, shownKey, sessions.length, props.visible, props.dock, props.size, fitShown, tryFocus])

  // 지금 보이는 터미널들을 메인에 알린다. 보고 있는 터미널은 끝나도 알리지 않고, 알리던 표시는 거둔다
  useEffect(() => {
    const tell = () => void cmd('term.view', { ids: props.visible && document.hasFocus() && shownKey ? shownKey.split(',') : [] }).catch(() => undefined)
    tell()
    window.addEventListener('focus', tell)
    window.addEventListener('blur', tell)
    return () => {
      window.removeEventListener('focus', tell)
      window.removeEventListener('blur', tell)
    }
  }, [shownKey, props.visible])

  /** 그 탭에서 마지막에 보던 칸 */
  const paneIn = (tab: TermNode) => {
    const ids = panesOf(tab)
    return recent.current.find((id) => ids.includes(id)) ?? ids[0]
  }

  useImperativeHandle(ref, () => ({
    async run(code: string) {
      let id = activeRef.current ?? undefined
      const cur = id ? views.current.get(id) : undefined
      if (!cur || cur.exited) id = await open()
      const v = id ? views.current.get(id) : undefined
      if (!v) return
      // paste는 셸이 붙여넣기 모드를 켰으면 그에 맞게 감싸 보낸다(여러 줄이 한 덩어리로 들어간다)
      v.term.paste(code.replace(/\n+$/, ''))
      v.term.input('\r')
      v.term.focus()
    },
    async newSession(pick) {
      await open({ pick })
    },
    step(delta) {
      // 같은 묶음의 탭들 안에서 돈다
      const list = tabsIn(groupIdOf(activeRef.current))
      const at = list.findIndex((n) => activeRef.current !== null && panesOf(n).includes(activeRef.current))
      if (list.length > 1 && at >= 0) focusPane(paneIn(list[(at + delta + list.length) % list.length]))
    },
    async split(dir) {
      await open({ split: dir })
    },
    pane(delta) {
      const tab = tabOf(activeRef.current)
      const ids = tab ? panesOf(tab) : []
      const at = ids.indexOf(activeRef.current ?? '')
      if (ids.length > 1 && at >= 0) focusPane(ids[(at + delta + ids.length) % ids.length])
    },
    async newGroup(pick) {
      await open({ group: pick ? 'pick' : 'new' })
    },
    group(delta) {
      const list = groupsRef.current
      const at = list.findIndex((g) => g.id === groupIdOf(activeRef.current))
      if (list.length > 1 && at >= 0) goGroup(list[(at + delta + list.length) % list.length].id)
    },
    select(id) {
      if (!views.current.has(id)) return false
      focusPane(id)
      return true
    },
    async ask({ command, prompt, resume, title, channel }) {
      const id = await open({ title, channel })
      const v = id ? views.current.get(id) : undefined
      const info = sessionsRef.current.find((x) => x.id === id)
      if (!id || !v || !info) return undefined
      try {
        const tail = resume && /^[A-Za-z0-9-]{1,100}$/.test(resume) ? (agentKindOf(command) === 'codex' ? `resume ${resume}` : `--resume ${resume}`) : prompt ? quoteArg(info.shell, prompt) : ''
        v.term.paste(`${command} ${tail}`.trim())
        v.term.input('\r')
        v.term.focus()
      } catch (e) {
        props.onError(e)
      }
      return id
    },
    focus: () => (activeRef.current ? views.current.get(activeRef.current)?.term.focus() : undefined),
    async type({ code, title, enter }) {
      const id = await open({ title })
      const v = id ? views.current.get(id) : undefined
      if (!v) return undefined
      v.term.paste(code)
      if (enter) v.term.input('\r')
      v.term.focus()
      return id
    },
  }))

  const rename = async () => {
    const r = renaming
    setRenaming(null)
    const title = r?.text.trim()
    if (!r || !title || title === sessions.find((s) => s.id === r.id)?.title) return
    try {
      const info = await cmd('term.rename', { id: r.id, title })
      setSessions((s) => s.map((x) => (x.id === info.id ? { ...x, title: info.title } : x)))
    } catch (e) {
      props.onError(e)
    }
  }

  /** 그 묶음에서 마지막에 보던 칸으로 간다 */
  const goGroup = (group: string) => {
    const ids = tabsIn(group).flatMap(panesOf)
    const next = recent.current.find((id) => ids.includes(id)) ?? ids[0]
    if (next) focusPane(next)
  }

  const renameGroup = async () => {
    const r = renamingGroup
    setRenamingGroup(null)
    const title = r?.text.trim()
    if (!r || !title || title === groups.find((g) => g.id === r.id)?.title) return
    try {
      took(await cmd('term.groupRename', { group: r.id, title }))
    } catch (e) {
      props.onError(e)
    }
  }

  /** 묶음을 닫는다: 그 묶음의 터미널을 모두 닫는다 */
  const closeGroup = async (g: TermGroup) => {
    const ids = sessions.filter((s) => s.group === g.id).map((s) => s.id)
    if (ids.length > 1 && !window.confirm(t('Close {count} terminals in the "{group}" group?', { group: g.title, count: ids.length }))) return
    try {
      const tabs = await cmd('term.groupClose', { group: g.id })
      for (const id of ids) dropView(id)
      took(tabs)
    } catch (e) {
      props.onError(e)
    }
  }

  /** 끌어온 탭을 그 묶음으로 옮긴다 */
  const dropOnGroup = async (group: string) => {
    const id = dragging.current
    dragging.current = null
    if (!id || groupIdOf(id) === group) return
    try {
      took(await cmd('term.regroup', { id, group }))
    } catch (e) {
      props.onError(e)
    }
  }

  /** 끌어온 탭을 target 탭의 자리에 놓는다(같은 묶음 안에서) */
  const drop = async (target: string) => {
    const id = dragging.current
    dragging.current = null
    const mine = tabsIn(groupIdOf(target), layout)
    const to = mine.findIndex((n) => panesOf(n).includes(target))
    if (!id || to < 0 || panesOf(mine[to]).includes(id)) return
    try {
      took(await cmd('term.move', { id, to }))
    } catch (e) {
      props.onError(e)
    }
  }

  /** 분할의 경계를 끌어 두 칸의 크기를 바꾼다 */
  const dragSplit = (e: ReactPointerEvent<HTMLDivElement>, node: Extract<TermNode, { split: string }>) => {
    const el = e.currentTarget
    const box = el.parentElement!.getBoundingClientRect()
    let ratio = node.ratio
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      ratio = clamp(node.dir === 'row' ? (ev.clientX - box.left) / box.width : (ev.clientY - box.top) / box.height, RATIO_MIN, 1 - RATIO_MIN)
      setLayout((l) => l.map((n) => withRatio(n, node.split, ratio)))
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      cmd('term.ratio', { split: node.split, ratio }).catch((err) => cb.current.onError(err))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  /** 패널의 가장자리를 끌어 패널의 크기를 바꾼다 */
  const dragPanel = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    const box = el.parentElement!.parentElement!.getBoundingClientRect()
    el.setPointerCapture(e.pointerId)
    let size = cb.current.size
    const move = (ev: PointerEvent) => {
      size = clamp(cb.current.dock === 'right' ? (box.right - ev.clientX) / box.width : (box.bottom - ev.clientY) / box.height, TERM_SIZE_MIN, TERM_SIZE_MAX)
      cb.current.onSize(size, false)
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      cb.current.onSize(size, true)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  const insertSelection = () => {
    // 고른 글이 있는 칸(나눈 칸이면 지금 칸을 먼저)
    const all = [...(active ? [views.current.get(active)] : []), ...views.current.values()]
    const v = all.find((x) => x?.term.hasSelection())
    const text = v?.term.getSelection().replace(/\s+$/, '') ?? ''
    // 마우스를 쓰는 프로그램(claude 등) 안에서는 끌어도 고르지 못한다: mac은 Option, 그 밖은 Shift를 누른 채 끈다
    if (!text) return props.onNotice(t(bridge.platform === 'darwin' ? 'Drag to select terminal output to insert into the note. Inside programs like claude, hold Option while dragging' : 'Drag to select terminal output to insert into the note. Inside programs like claude, hold Shift while dragging'))
    const fence = text.includes('```') ? '~~~~' : '```'
    props.onInsert?.(`\n${fence}text\n${text}\n${fence}\n*${t('Terminal output, {time}', { time: new Date().toLocaleString(getLang() === 'ko' ? 'ko-KR' : 'en-US') })}*\n`)
  }

  const byId = new Map(sessions.map((s) => [s.id, s]))

  /** 이름. 두 번 누르면 고친다 */
  const title = (s: TermInfo, at: 'tab' | 'pane') =>
    renaming?.id === s.id && renaming.at === at ? (
      <input
        className="term-name"
        aria-label={t('Terminal name')}
        autoFocus
        maxLength={40}
        value={renaming.text}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setRenaming({ id: s.id, text: e.target.value, at })}
        onBlur={() => void rename()}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter') void rename()
          else if (e.key === 'Escape') setRenaming(null)
        }}
      />
    ) : (
      <span className="term-title" title={t('Double-click or right-click to rename')} onDoubleClick={() => setRenaming({ id: s.id, text: s.title, at })}>
        {s.title}
      </span>
    )

  const dot = (state: TermState, reason?: TermWaitReason) =>
    state === 'idle' ? null : <span className={`term-dot ${state}`} role="img" aria-label={stateText(state, reason)} title={stateText(state, reason)} />

  const agentMark = (name: string) => (
    <span className="term-agent" title={t('Connected AI agent: {name}', { name })}>
      AI
    </span>
  )

  const renderNode = (n: TermNode, multi: boolean): ReactNode => {
    if ('pane' in n) {
      const s = byId.get(n.pane)
      return (
        <div key={n.pane} className={`term-pane${multi && n.pane === active ? ' on' : ''}`} data-pane={n.pane} data-state={s?.exited ? 'ended' : s?.state}>
          {multi && s && (
            <div className={`term-pane-head${s.exited ? ' ended' : ''}`} onMouseDown={() => focusPane(s.id)}>
              {!s.exited && dot(s.state, s.reason)}
              {title(s, 'pane')}
              {!s.exited && s.program && <span className="term-prog">{s.program}</span>}
              {!s.exited && s.agent && agentMark(s.agent)}
              <button className="term-x" title={t('Close pane')} aria-label={t('Close pane {name}', { name: s.title })} onMouseDown={(e) => e.stopPropagation()} onClick={() => void close([s.id])}>
                ×
              </button>
            </div>
          )}
          <div
            className="term-pane-body"
            ref={(el) => {
              if (el) slots.current.set(n.pane, el)
              else slots.current.delete(n.pane)
            }}
          />
        </div>
      )
    }
    return (
      <div key={n.split} className={`term-split ${n.dir}`}>
        <div className="term-cell" style={{ flex: `${n.ratio} 1 0` }}>
          {renderNode(n.a, true)}
        </div>
        <div className="term-divider" role="separator" aria-orientation={n.dir === 'row' ? 'vertical' : 'horizontal'} aria-label={t('Resize pane')} onPointerDown={(e) => dragSplit(e, n)} />
        <div className="term-cell" style={{ flex: `${1 - n.ratio} 1 0` }}>
          {renderNode(n.b, true)}
        </div>
      </div>
    )
  }

  const full = sessions.length >= 16
  const activeGroup = active ? byId.get(active)?.group : undefined
  const railShown = groups.length > 1 || rail
  /** 여럿 가운데 가장 급한 상태(기다림, 끝남, 작업 중 순) */
  const urgent = (list: TermInfo[]) => (['waiting', 'done', 'working'] as const).map((st) => list.find((s) => s.state === st)).find(Boolean)
  const right = props.dock === 'right'

  return (
    <section
      className={`term-panel ${props.dock}`}
      data-testid="terminal"
      data-dock={props.dock}
      style={props.visible ? (right ? { width: `${props.size * 100}%` } : { height: `${props.size * 100}%` }) : { display: 'none' }}
      aria-label={t('Terminal')}
    >
      <div className="term-grip" role="separator" aria-orientation={right ? 'vertical' : 'horizontal'} aria-label={t('Resize terminal panel')} data-testid="term-grip" onPointerDown={dragPanel} />
      {railShown && (
        <aside className="term-groups" data-testid="term-groups" aria-label={t('Terminal groups')}>
          <div className="term-group-list">
            {groups.map((g) => {
              const mine = sessions.filter((s) => s.group === g.id)
              const live = mine.filter((s) => !s.exited)
              const top = urgent(live)
              const agent = live.find((s) => s.agent)?.agent
              const count = layout.filter((n) => byId.get(panesOf(n)[0])?.group === g.id).length
              return (
                <div
                  key={g.id}
                  className={`term-group${g.id === activeGroup ? ' on' : ''}`}
                  data-state={top?.state ?? 'idle'}
                  aria-current={g.id === activeGroup}
                  onClick={() => goGroup(g.id)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setTabMenu({ kind: 'group', id: g.id, x: e.clientX, y: e.clientY })
                  }}
                  onDragOver={(e) => dragging.current && e.preventDefault()}
                  onDrop={(e) => (e.preventDefault(), void dropOnGroup(g.id))}
                >
                  {top ? dot(top.state, top.reason) : <span className="term-dot none" />}
                  {renamingGroup?.id === g.id ? (
                    <input
                      className="term-name"
                      aria-label={t('Group name')}
                      autoFocus
                      maxLength={40}
                      value={renamingGroup.text}
                      onClick={(e) => e.stopPropagation()}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) => setRenamingGroup({ id: g.id, text: e.target.value })}
                      onBlur={() => void renameGroup()}
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.key === 'Enter') void renameGroup()
                        else if (e.key === 'Escape') setRenamingGroup(null)
                      }}
                    />
                  ) : (
                    <span className="term-title" title={g.folder ? t('Folder group: new terminals open in that folder. Double-click or right-click to rename') : t('Double-click or right-click to rename')} onDoubleClick={() => setRenamingGroup({ id: g.id, text: g.title })}>
                      {g.title}
                    </span>
                  )}
                  <span className="term-count" title={t('{count} tabs', { count })}>
                    {count}
                  </span>
                  {agent && agentMark(agent)}
                  <button className="term-x" title={t('Close group')} aria-label={t('Close group {name}', { name: g.title })} onClick={(e) => (e.stopPropagation(), void closeGroup(g))}>
                    ×
                  </button>
                </div>
              )
            })}
          </div>
          <div className="term-group-tools">
            <button className="ghost" data-testid="term-group-new" title={t('New group')} disabled={full} onClick={() => void open({ group: 'new' })}>
              + {t('Group')}
            </button>
            <button className="ghost" data-testid="term-group-pick" title={t('New group from a folder: its terminals open in that folder')} disabled={full} onClick={() => void open({ group: 'pick' })}>
              {t('Folder…')}
            </button>
          </div>
        </aside>
      )}
      <div className="term-main">
      {bodyMenu && (
        <div className="channel-menu term-menu" role="menu" data-testid="term-body-menu" style={{ position: 'fixed', left: bodyMenu.x, top: bodyMenu.y }} onMouseDown={(e) => e.stopPropagation()}>
          <button role="menuitem" data-testid="term-copy" disabled={!bodyMenu.sel} onClick={() => (copyTerm(bodyMenu.term), setBodyMenu(null), bodyMenu.term.focus())}>
            {t('Copy')}
            <kbd>{bridge.platform === 'darwin' ? '⌘C' : 'Ctrl+C'}</kbd>
          </button>
          <button role="menuitem" data-testid="term-paste" onClick={() => (pasteTerm(bodyMenu.term, props.onError), setBodyMenu(null), bodyMenu.term.focus())}>
            {t('Paste')}
            <kbd>{bridge.platform === 'darwin' ? '⌘V' : 'Ctrl+V'}</kbd>
          </button>
          <button role="menuitem" data-testid="term-select-all" onClick={() => (bodyMenu.term.selectAll(), setBodyMenu(null), bodyMenu.term.focus())}>
            {t('Select all')}
          </button>
        </div>
      )}
      {tabMenu && (
        <div className="channel-menu term-menu" role="menu" data-testid="term-menu" style={{ position: 'fixed', left: tabMenu.x, top: tabMenu.y }} onMouseDown={(e) => e.stopPropagation()}>
          <button
            role="menuitem"
            data-testid="term-menu-rename"
            onClick={() => {
              if (tabMenu.kind === 'tab') {
                const s = byId.get(tabMenu.id)
                if (s) setRenaming({ id: s.id, text: s.title, at: 'tab' })
              } else {
                const g = groups.find((x) => x.id === tabMenu.id)
                if (g) setRenamingGroup({ id: g.id, text: g.title })
              }
              setTabMenu(null)
            }}
          >
            {t('Rename')}
          </button>
          <button
            role="menuitem"
            data-testid="term-menu-close"
            onClick={() => {
              if (tabMenu.kind === 'tab') {
                const tab = layout.find((n) => panesOf(n).includes(tabMenu.id))
                void close(tab ? panesOf(tab) : [tabMenu.id])
              } else {
                const g = groups.find((x) => x.id === tabMenu.id)
                if (g) void closeGroup(g)
              }
              setTabMenu(null)
            }}
          >
            {tabMenu.kind === 'tab' ? t('Close terminal') : t('Close group')}
          </button>
        </div>
      )}
      <div className="term-bar">
        <div className="term-tabs" role="tablist">
          {layout.filter((tab) => byId.get(panesOf(tab)[0])?.group === activeGroup).map((tab) => {
            const panes = panesOf(tab)
              .map((id) => byId.get(id))
              .filter((s): s is TermInfo => !!s)
            const first = panes[0]
            if (!first) return null
            const live = panes.filter((s) => !s.exited)
            // 칸이 여럿이면 가장 급한 상태를 보인다
            const top = urgent(live)
            const on = tab === activeTab
            const agent = live.find((s) => s.agent)?.agent
            return (
              <div
                key={first.id}
                role="tab"
                aria-selected={on}
                data-state={live.length === 0 ? 'ended' : (top?.state ?? 'idle')}
                className={`term-tab${on ? ' on' : ''}${live.length === 0 ? ' ended' : ''}`}
                draggable={renaming?.id !== first.id}
                onDragStart={(e) => {
                  dragging.current = first.id
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragOver={(e) => dragging.current && e.preventDefault()}
                onDrop={(e) => (e.preventDefault(), void drop(first.id))}
                onDragEnd={() => (dragging.current = null)}
                onClick={() => focusPane(paneIn(tab))}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setTabMenu({ kind: 'tab', id: first.id, x: e.clientX, y: e.clientY })
                }}
              >
                {top && dot(top.state, top.reason)}
                {title(first, 'tab')}
                {panes.length > 1 && (
                  <span className="term-count" title={t('{count} panes', { count: panes.length })}>
                    {panes.length}
                  </span>
                )}
                {panes.length === 1 && live.length === 1 && first.program && <span className="term-prog">{first.program}</span>}
                {agent && agentMark(agent)}
                <button className="term-x" title={t('Close terminal')} aria-label={t('Close {name}', { name: first.title })} onClick={(e) => (e.stopPropagation(), void close(panes.map((s) => s.id)))}>
                  ×
                </button>
              </div>
            )
          })}
          <button className="ghost" title={t('New terminal')} aria-label={t('New terminal')} disabled={full} onClick={() => void open()}>
            +
          </button>
          <IconButton icon="folderPlus" label={t('New terminal from a folder')} disabled={full} onClick={() => void open({ pick: true })} />
        </div>
        <div className="term-tools">
          {ai &&
            (ai.running ? (
              <span className="term-ai on" data-testid="ai-state" title={t("Run claude in this terminal and it connects to the app automatically, using your notes and file search as tools. Changes go through an approval dialog")}>
                {t('AI connection ready')}
              </span>
            ) : (
              <span className="term-ai off" data-testid="ai-state" title={t('Could not start the local MCP server (MCP-0001). The terminal still works')}>
                {t('AI connection off')}
              </span>
            ))}
          {props.onInsert && (
            <IconButton icon="noteAdd" data-testid="term-insert" label={t('Insert the selected output at the cursor in the current note')} onClick={insertSelection} />
          )}
          <IconButton icon="layers" className={railShown ? 'on' : undefined} data-testid="term-groups-toggle" label={t('Show or hide the terminal group list')} disabled={groups.length > 1} onClick={() => setRail((r) => !r)} />
          <IconButton icon="splitRight" data-testid="term-split-row" label={t('Split the current pane side by side')} disabled={full || !active} onClick={() => void open({ split: 'row' })} />
          <IconButton icon="splitDown" data-testid="term-split-col" label={t('Split the current pane top and bottom')} disabled={full || !active} onClick={() => void open({ split: 'col' })} />
          <IconButton icon={right ? 'dockBottom' : 'dockRight'} data-testid="term-dock" label={right ? t('Move the panel to the bottom') : t('Move the panel to the right')} onClick={() => props.onDock(right ? 'bottom' : 'right')} />
          <IconButton icon="hide" label={t('Hide panel (terminals keep running)')} onClick={props.onClose} />
          <Help
            testid="term-help"
            text={`${t('The dot on a tab: blue means working, orange means it may be waiting for you (a guess when a program stops printing), green means finished while you were away.')} ${t('Double-click a tab or group to rename it, and drag tabs to reorder them or drop them on a group.')} ${t('Groups keep the tabs of one task together. A folder group opens its new terminals in that folder, and its plug button connects AI there. Closing a group closes all its terminals.')}`}
          />
        </div>
      </div>
      <div className="term-stage" ref={stage}>
        {activeTab && renderNode(activeTab, shown.length > 1)}
        <div className="term-park" ref={park} aria-hidden="true" />
      </div>
      </div>
    </section>
  )
})

const stateText = (state: TermState, reason?: TermWaitReason) =>
  state === 'working' ? t('Working') : state === 'done' ? t('Finished') : reason === 'approval' ? t('Waiting for approval') : reason === 'signal' ? t('Waiting for you to check') : t('Seems to be waiting for input')

const endedText = (code: number) => `\r\n\x1b[2m[${t('Shell exited. Exit code {code}', { code })}]\x1b[0m\r\n`
