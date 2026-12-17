// 노트 미리보기의 mermaid 그림: ```mermaid 코드 블록을 그림으로 바꿔 보인다(preview.ts의 livePreview가 붙인다).
// - 커서가 블록에 닿아 있으면 원문을 보인다. 그림을 누르면 커서를 블록 안으로 옮겨 원문을 연다.
// - 라이브러리(mermaid)는 처음 그릴 때 읽는다(앱을 켤 때 무겁지 않게). 바깥에서 불러오지 않는다.
// - 노트는 남(공유 노트)이나 AI가 쓸 수 있으니 securityLevel 'strict'로 그린다: 그림 안의 HTML·스크립트·누르면 도는 동작을 막는다.
// - 문법이 틀리면 그림 대신 까닭 한 줄을 보인다. 같은 글은 다시 그리지 않는다(최근 것만 기억).
// - 어두운 화면이면 어두운 테마로 그린다(앱 테마가 바뀌면 다시 그린다).

import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Extension, type Range, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, ViewPlugin, WidgetType } from '@codemirror/view'
import { t } from '../../shared/i18n'

/** 그릴 글의 최대 글자 수. 넘으면 그리지 않고 원문으로 둔다 */
export const MAX_MERMAID = 20_000
/** 기억해 둘 그림 수 */
const CACHE = 40

type Mermaid = (typeof import('mermaid'))['default']
let lib: Promise<Mermaid> | undefined
let theme = ''
let queue: Promise<unknown> = Promise.resolve()
let seq = 0
const cache = new Map<string, string>()

const isDark = (): boolean => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches

/** 코드 블록의 종류가 mermaid인가(```mermaid, ```Mermaid {..} 등 첫 낱말) */
export const isMermaidInfo = (info: string): boolean => info.trim().split(/\s+/)[0]?.toLowerCase() === 'mermaid'

/** 글을 SVG로 그린다. 한 번에 하나씩(mermaid는 동시에 여럿 그리면 섞인다) */
export function renderMermaid(text: string, dark = isDark()): Promise<string> {
  const key = `${dark ? 'd' : 'l'}\n${text}`
  const hit = cache.get(key)
  if (hit !== undefined) return Promise.resolve(hit)
  const job = queue.then(async () => {
    lib ??= import('mermaid').then((m) => m.default)
    const m = await lib
    const want = dark ? 'dark' : 'default'
    if (theme !== want) {
      m.initialize({ startOnLoad: false, securityLevel: 'strict', theme: want, maxTextSize: MAX_MERMAID, fontFamily: 'var(--sans)' })
      theme = want
    }
    const id = `krillspace-mermaid-${++seq}`
    try {
      const { svg } = await m.render(id, text)
      cache.set(key, svg)
      if (cache.size > CACHE) cache.delete(cache.keys().next().value!)
      return svg
    } finally {
      // 틀린 글이면 mermaid가 문서 끝에 남긴 임시 요소를 치운다
      document.getElementById(id)?.remove()
      document.getElementById(`d${id}`)?.remove()
    }
  })
  queue = job.catch(() => undefined)
  return job
}

/** 오류에서 사용자에게 보일 한 줄(줄 번호가 있으면 함께) */
function reasonOf(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  const line = msg.split('\n').find((l) => l.trim()) ?? ''
  return line.slice(0, 200)
}

class MermaidView extends WidgetType {
  constructor(
    readonly text: string,
    readonly dark: boolean,
  ) {
    super()
  }
  eq(o: MermaidView): boolean {
    return o.text === this.text && o.dark === this.dark
  }
  get estimatedHeight(): number {
    return 160
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-md-mermaid'
    wrap.dataset.testid = 'note-mermaid'
    wrap.dataset.state = 'loading'
    wrap.title = t('Click to edit the diagram')
    const body = document.createElement('div')
    body.className = 'cm-md-mermaid-body'
    body.textContent = t('Drawing the diagram…')
    wrap.append(body)
    renderMermaid(this.text, this.dark).then(
      (svg) => {
        body.innerHTML = svg
        wrap.dataset.state = 'ready'
        view.requestMeasure()
      },
      (e) => {
        body.replaceChildren()
        const head = document.createElement('div')
        head.className = 'cm-md-mermaid-error'
        head.textContent = t('The diagram could not be drawn: {reason}', { reason: reasonOf(e) })
        body.append(head)
        wrap.dataset.state = 'error'
        view.requestMeasure()
      },
    )
    // 누르면 원문을 연다(블록의 첫 내용 줄로 커서를 옮긴다)
    wrap.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      const pos = view.posAtDOM(wrap)
      const line = view.state.doc.lineAt(pos)
      const inside = line.number < view.state.doc.lines ? view.state.doc.line(line.number + 1).from : line.from
      view.dispatch({ selection: { anchor: inside }, scrollIntoView: true })
      view.focus()
    })
    return wrap
  }
  ignoreEvent(): boolean {
    return true
  }
}

/** 그림으로 바꿀 블록들(시험에서도 쓴다) */
export function mermaidDecorations(state: EditorState, dark: boolean): DecorationSet {
  const out: Range<Decoration>[] = []
  const ranges = state.selection.ranges
  syntaxTree(state).iterate({
    enter(n) {
      if (n.name !== 'FencedCode') return n.name === 'Document' || n.name === 'Blockquote' || n.name.endsWith('List') || n.name === 'ListItem'
      const info = n.node.getChild('CodeInfo')
      if (!info || !isMermaidInfo(state.sliceDoc(info.from, info.to))) return false
      // 닫는 ``` 가 있어야 그린다(쓰는 중인 블록은 원문 그대로)
      if (n.node.getChildren('CodeMark').length < 2) return false
      const from = state.doc.lineAt(n.from).from
      const to = state.doc.lineAt(n.to).to
      // 줄 앞에 다른 것(목록, 인용)이 있는 블록과 커서가 닿은 블록은 원문을 보인다
      if (from !== n.from || ranges.some((r) => r.from <= to && r.to >= from)) return false
      const code = n.node.getChild('CodeText')
      const text = code ? state.sliceDoc(code.from, code.to) : ''
      if (!text.trim() || text.length > MAX_MERMAID) return false
      out.push(Decoration.replace({ widget: new MermaidView(text, dark), block: true }).range(from, to))
      return false
    },
  })
  return Decoration.set(out)
}

/** 앱 테마가 바뀌었다 */
const themeChanged = StateEffect.define<boolean>()

const field = StateField.define<{ dark: boolean; deco: DecorationSet }>({
  create: (state) => {
    const dark = isDark()
    return { dark, deco: mermaidDecorations(state, dark) }
  },
  update(v, tr) {
    const changed = tr.effects.find((e) => e.is(themeChanged))
    const dark = changed ? (changed.value as boolean) : v.dark
    if (changed || tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)) return { dark, deco: mermaidDecorations(tr.state, dark) }
    return { dark, deco: v.deco.map(tr.changes) }
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
})

/** 앱의 밝음·어두움이 바뀌면 그림을 다시 그린다 */
const watchTheme = ViewPlugin.fromClass(
  class {
    private mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined
    private on = (e: MediaQueryListEvent) => this.view.dispatch({ effects: themeChanged.of(e.matches) })
    constructor(readonly view: EditorView) {
      this.mq?.addEventListener('change', this.on)
    }
    destroy() {
      this.mq?.removeEventListener('change', this.on)
    }
  },
)

const style = EditorView.baseTheme({
  '.cm-md-mermaid': { margin: '4px 0', padding: '10px', border: '1px solid var(--border)', borderRadius: '6px', cursor: 'pointer', overflowX: 'auto', textAlign: 'center' },
  '.cm-md-mermaid:hover': { borderColor: 'var(--muted)' },
  '.cm-md-mermaid-body': { color: 'var(--muted)', fontSize: '0.9em' },
  '.cm-md-mermaid-body svg': { maxWidth: '100%', height: 'auto' },
  '.cm-md-mermaid-error': { color: 'var(--danger, #c0392b)', textAlign: 'left', fontFamily: 'var(--sans)', whiteSpace: 'pre-wrap' },
})

export function mermaidBlocks(): Extension {
  return [field, watchTheme, style]
}
