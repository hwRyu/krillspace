// AI가 보여 준 것(ui.show)을 답 아래에: 그림은 펼쳐 놓고(여러 장이면 바둑판), 누르면 크게 보며 옆으로 넘긴다. 문서·노트·글은 카드로.
// 폰은 src/mobile/Shows.tsx.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentShow } from '../../shared/api'
import { t } from '../../shared/i18n'
import { showIcon, showName, smallScale } from '../../shared/shows'
import { cmd } from './api'
import { Icon, IconButton } from './Icon'

type Shot = Extract<AgentShow, { kind: 'file' }>

const idOf = (link: string) => link.slice(link.lastIndexOf('/') + 1)

/** 그림 하나. 보일 때 주소를 받는다. 작은 그림(픽셀 아트, 아이콘)은 또렷하게 키운다 */
function Picture({ x, box, now }: { x: Shot; box: number; now?: boolean }) {
  const [src, setSrc] = useState<string>()
  const [gone, setGone] = useState(false)
  const [scale, setScale] = useState<{ width: number } | null>(null)
  const at = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let live = true
    const load = () => void cmd('file.preview', { id: idOf(x.link) }).then((f) => live && (f.url ? setSrc(f.url) : setGone(true)), () => live && setGone(true))
    if (now || !at.current) {
      load()
      return () => void (live = false)
    }
    const seen = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && (seen.disconnect(), load()), { rootMargin: '200px' })
    seen.observe(at.current)
    return () => ((live = false), seen.disconnect())
  }, [x.link, now])
  return (
    <span ref={at} className="show-shot" data-state={gone ? 'gone' : src ? 'ready' : 'loading'}>
      {gone ? (
        <span className="faint">{t("Couldn't open this picture. It may have been moved or deleted.")}</span>
      ) : src ? (
        <img
          src={src}
          alt={x.title}
          draggable={false}
          className={scale ? 'small' : undefined}
          style={scale ?? undefined}
          onError={() => setGone(true)}
          onLoad={(e) => {
            const { naturalWidth: w, naturalHeight: h } = e.currentTarget
            const k = smallScale(w, h, box)
            setScale(k > 1 ? { width: w * k } : null)
          }}
        />
      ) : null}
    </span>
  )
}

function Lightbox({ list, at, onAt, onClose, onOpen }: { list: Shot[]; at: number; onAt(i: number): void; onClose(): void; onOpen(x: AgentShow): void }) {
  const x = list[at]
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
      if (e.key !== 'Escape' && !step) return
      e.preventDefault()
      e.stopPropagation()
      if (!step) onClose()
      else if (list[at + step]) onAt(at + step)
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [list, at, onAt, onClose])
  return createPortal(
    <div className="lightbox show-lightbox" role="dialog" aria-label={t('Image viewer')} data-testid="show-lightbox" onClick={onClose}>
      <Picture key={x.link} x={x} box={640} now />
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        {list.length > 1 && <IconButton icon="chevronLeft" label={t('Previous')} data-testid="show-prev" disabled={at === 0} onClick={() => onAt(at - 1)} />}
        <span>
          {x.title}
          {list.length > 1 ? ` · ${at + 1}/${list.length}` : ''}
        </span>
        {list.length > 1 && <IconButton icon="chevronRight" label={t('Next')} data-testid="show-next" disabled={at === list.length - 1} onClick={() => onAt(at + 1)} />}
        <IconButton icon="file" label={t('Open the file')} data-testid="show-file" onClick={() => (onClose(), onOpen(x))} />
        <IconButton icon="close" label={t('Close')} data-testid="show-lightbox-close" onClick={onClose} />
      </div>
    </div>,
    document.body,
  )
}

export function TurnShows({ items, onOpen }: { items?: AgentShow[]; onOpen(x: AgentShow): void }) {
  const [big, setBig] = useState<number | null>(null)
  if (!items?.length) return null
  const shots = items.filter((x): x is Shot => x.kind === 'file' && !!x.image)
  const cards = items.filter((x) => !(x.kind === 'file' && x.image))
  return (
    <>
      {shots.length > 0 && (
        <div className={`turn-shots${shots.length === 1 ? ' one' : ''}`} data-testid="turn-shots" data-count={shots.length}>
          {shots.map((x, i) => (
            <button key={x.link} title={x.title} aria-label={t('View {name} larger', { name: x.title })} data-testid="turn-shot" onClick={() => setBig(i)}>
              <Picture x={x} box={shots.length === 1 ? 256 : 128} />
              <span className="show-shot-name faint">{x.title}</span>
            </button>
          ))}
        </div>
      )}
      {cards.length > 0 && (
        <div className="turn-artifacts" data-testid="turn-shows">
          {cards.map((x, i) => (
            <button key={x.kind === 'markdown' ? i : x.link} data-testid="turn-show" data-kind={x.kind} onClick={() => onOpen(x)}>
              <Icon name={showIcon(x)} />
              <span className="artifact-name">{x.title || showName(x)}</span>
              <span className="faint">{showName(x)}</span>
            </button>
          ))}
        </div>
      )}
      {big !== null && shots[big] && <Lightbox list={shots} at={big} onAt={setBig} onClose={() => setBig(null)} onOpen={onOpen} />}
    </>
  )
}
