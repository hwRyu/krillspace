// 튜토리얼(둘러보기): 화면을 어둡게 하고 단추 하나를 밝혀 말풍선으로 무엇을 하는지 알려 준다.
// 탭마다 처음 한 번 저절로 뜨고, 그 탭의 💡 단추로 다시 본다. 본 것은 이 기기의 localStorage에 적는다.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../shared/i18n'

export interface TourStep {
  /** 밝힐 것(CSS 선택자). 지금 화면에 없으면 그 단계는 건너뛴다 */
  target: string
  title: string
  body: string
}

const KEY = (id: string): string => `krillspace.tour.${id}`
const GAP = 12
const PAD = 6
const WIDTH = 320

export function tourSeen(id: string): boolean {
  return localStorage.getItem(KEY(id)) === 'done'
}

/** 처음이면 ready가 된 뒤 저절로 연다(시험에서는 KRILLSPACE_TOUR=0으로 끔). start로 다시 본다 */
export function useTour(id: string, ready: boolean): { open: boolean; start(): void; close(): void } {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!ready || window.krillspace.tours === false || tourSeen(id)) return
    const timer = setTimeout(() => setOpen(true), 700)
    return () => clearTimeout(timer)
  }, [id, ready])
  const close = useCallback(() => {
    localStorage.setItem(KEY(id), 'done')
    setOpen(false)
  }, [id])
  const start = useCallback(() => setOpen(true), [])
  return { open, start, close }
}

function find(sel: string): HTMLElement | null {
  const el = document.querySelector(sel)
  return el instanceof HTMLElement && el.getClientRects().length > 0 ? el : null
}

export function Tour({ steps, onClose, testid = 'tour' }: { steps: TourStep[]; onClose(): void; testid?: string }) {
  const [at, setAt] = useState(() => steps.findIndex((s) => find(s.target)))
  const [rect, setRect] = useState<DOMRect | null>(null)
  const bubble = useRef<HTMLDivElement>(null)
  const present = steps.map((s, i) => (find(s.target) ? i : -1)).filter((i) => i >= 0)
  const next = present.find((i) => i > at)
  const prev = [...present].reverse().find((i) => i < at)
  const go = useCallback((i: number | undefined) => (i === undefined ? onClose() : setAt(i)), [onClose])

  // 지금 단계의 것을 찾아 자리를 따라간다. 없어졌으면 다음으로
  useLayoutEffect(() => {
    if (at < 0) return void onClose()
    const el = find(steps[at]!.target)
    if (!el) return void go(present.find((i) => i > at))
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const update = (): void => setRect(el.getBoundingClientRect())
    update()
    const timer = setInterval(update, 250)
    window.addEventListener('resize', update)
    return () => (clearInterval(timer), window.removeEventListener('resize', update))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at])

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight' || e.key === 'Enter') go(next)
      else if (e.key === 'ArrowLeft') prev !== undefined && setAt(prev)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [next, prev, go, onClose])

  if (at < 0 || !rect) return null
  const step = steps[at]!
  const h = bubble.current?.offsetHeight ?? 160
  const vw = window.innerWidth
  const vh = window.innerHeight
  const clampX = (x: number): number => Math.max(GAP, Math.min(x, vw - WIDTH - GAP))
  const clampY = (y: number): number => Math.max(GAP, Math.min(y, vh - h - GAP))
  let pos: CSSProperties
  if (rect.bottom + PAD + GAP + h < vh) pos = { left: clampX(rect.left), top: rect.bottom + PAD + GAP }
  else if (rect.top - PAD - GAP - h > 0) pos = { left: clampX(rect.left), top: rect.top - PAD - GAP - h }
  else if (rect.right + PAD + GAP + WIDTH < vw) pos = { left: rect.right + PAD + GAP, top: clampY(rect.top) }
  else if (rect.left - PAD - GAP - WIDTH > 0) pos = { left: rect.left - PAD - GAP - WIDTH, top: clampY(rect.top) }
  else pos = { left: clampX(rect.left + rect.width / 2 - WIDTH / 2), top: clampY(rect.top + rect.height / 2 - h / 2) }
  const n = present.indexOf(at) + 1

  return createPortal(
    <div className="tour" role="dialog" aria-modal="true" aria-label={step.title} data-testid={testid} data-step={at}>
      <div className="tour-block" onMouseDown={(e) => e.preventDefault()} />
      <div className="tour-hole" style={{ left: rect.left - PAD, top: rect.top - PAD, width: rect.width + PAD * 2, height: rect.height + PAD * 2 }} />
      <div className="tour-bubble" ref={bubble} style={{ ...pos, width: WIDTH }}>
        <div className="tour-count faint">
          {n} / {present.length}
        </div>
        <strong className="tour-title">{step.title}</strong>
        <p className="tour-body">{step.body}</p>
        <div className="tour-actions">
          <button type="button" className="ghost" data-testid="tour-skip" onClick={onClose}>
            {t('Skip')}
          </button>
          <span className="spacer" />
          {prev !== undefined && (
            <button type="button" className="ghost" data-testid="tour-back" onClick={() => setAt(prev)}>
              {t('Back')}
            </button>
          )}
          <button type="button" className="primary" data-testid="tour-next" autoFocus onClick={() => go(next)}>
            {next === undefined ? t('Finish') : t('Next')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
