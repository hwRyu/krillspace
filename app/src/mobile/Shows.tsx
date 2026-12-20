// AI가 보여 준 것(ui.show)을 답 아래에: 그림은 펼쳐 놓고, 누르면 크게 보며 옆으로 넘긴다. 문서·노트·글은 카드로.
// PC는 src/renderer/src/TurnShows.tsx. 답 아래에는 작은 그림만 받고, 크게 볼 때 원본을 조각으로 받는다.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentShow } from '../shared/api'
import { t } from '../shared/i18n'
import type { MobileFileInfo } from '../shared/mobileWire'
import { showIcon, showName, smallScale } from '../shared/shows'
import { AUTO_MAX, useBytes } from './Files'
import { Md } from './md'
import { Head, Icon, useApp } from './ui'

type Shot = Extract<AgentShow, { kind: 'file' }>

const idOf = (link: string) => link.slice(link.lastIndexOf('/') + 1)

/** 화면에 들어왔는가(한 번 들어오면 계속 true) */
function useSeen() {
  const at = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    if (!at.current) return
    const o = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && (o.disconnect(), setSeen(true)), { rootMargin: '100px' })
    o.observe(at.current)
    return () => o.disconnect()
  }, [])
  return { at, seen }
}

/** 그림 한 장. 작은 그림(픽셀 아트, 아이콘)은 또렷하게 키운다 */
function Img({ src, alt, box, onBad }: { src: string; alt: string; box: number; onBad?(): void }) {
  const [width, setWidth] = useState<number>()
  return (
    <img
      src={src}
      alt={alt}
      className={width ? 'small' : undefined}
      style={width ? { width } : undefined}
      onError={onBad}
      onLoad={(e) => {
        const k = smallScale(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight, box)
        setWidth(k > 1 ? e.currentTarget.naturalWidth * k : undefined)
      }}
    />
  )
}

function Tile({ x, one, onOpen }: { x: Shot; one: boolean; onOpen(): void }) {
  const { client, state } = useApp()
  const { at, seen } = useSeen()
  const [src, setSrc] = useState<string | null>()
  useEffect(() => {
    if (!seen || src !== undefined || state !== 'ready') return
    let live = true
    client.call<string | null>({ m: 'fileThumb', id: idOf(x.link), big: true }).then((r) => live && setSrc(r), (e: unknown) => live && !(e instanceof Error && e.message === 'offline') && setSrc(null))
    return () => void (live = false)
  }, [client, state, seen, src, x.link])
  return (
    <button aria-label={t('View {name} larger', { name: x.title })} data-testid="m-shot" onClick={onOpen}>
      <div ref={at} className="m-shot" data-state={src ? 'ready' : src === null ? 'none' : 'loading'}>
        {src ? <Img src={src} alt={x.title} box={one ? 256 : 96} /> : src === null ? <Icon name="file" size={28} /> : null}
      </div>
      <span className="m-shot-name m-faint">{x.title}</span>
    </button>
  )
}

/** 크게 보기의 한 장: 화면에 들어오면 원본을 받는다 */
function Slide({ x }: { x: Shot }) {
  const { client, state, fail } = useApp()
  const { at, seen } = useSeen()
  const [f, setF] = useState<MobileFileInfo | null>(null)
  const [error, setError] = useState('')
  const [src, setSrc] = useState('')
  const { load, blob, loading, failed } = useBytes(client, f, fail)
  useEffect(() => {
    if (!seen || f || state !== 'ready') return
    client.call<MobileFileInfo>({ m: 'file', id: idOf(x.link) }).then(setF, (e: unknown) => e instanceof Error && e.message !== 'offline' && setError(e.message))
  }, [client, state, seen, f, x.link])
  const big = !!f && f.size > AUTO_MAX
  useEffect(() => {
    if (f && !big && state === 'ready' && !failed) void load()
  }, [f, big, state, failed, load])
  useEffect(() => {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [blob])
  return (
    <div ref={at} className="m-slide" data-testid="m-slide" data-state={src ? 'ready' : 'loading'}>
      {error ? <p>{error}</p> : src ? <Img src={src} alt={x.title} box={320} onBad={() => setError(t("This kind of file can't be shown here. You can save it or give it to the AI."))} /> : (big || failed) && !loading ? <p>{t('Open the file to see it.')}</p> : <p>{t('Loading…')}</p>}
    </div>
  )
}

function Viewer({ list, first, onClose }: { list: Shot[]; first: number; onClose(): void }) {
  const { go } = useApp()
  const box = useRef<HTMLDivElement>(null)
  const [i, setI] = useState(first)
  useEffect(() => {
    const el = box.current
    if (el) el.scrollLeft = first * el.clientWidth
  }, [first])
  return (
    <div className="m-show-page dark" data-testid="m-show-viewer">
      <Head
        back={onClose}
        title={list[i].title}
        sub={list.length > 1 && <small className="m-sub">{`${i + 1}/${list.length}`}</small>}
        end={
          <button className="m-icon-btn" aria-label={t('Open the file')} data-testid="m-show-file" onClick={() => (onClose(), go(list[i].link))}>
            <Icon name="file" />
          </button>
        }
      />
      <div ref={box} className="m-slides" onScroll={(e) => setI(Math.min(list.length - 1, Math.max(0, Math.round(e.currentTarget.scrollLeft / (e.currentTarget.clientWidth || 1)))))}>
        {list.map((x) => (
          <Slide key={x.link} x={x} />
        ))}
      </div>
    </div>
  )
}

export function TurnShows({ items }: { items?: AgentShow[] }) {
  const { go, fail } = useApp()
  const [big, setBig] = useState<number | null>(null)
  const [text, setText] = useState<Extract<AgentShow, { kind: 'markdown' }> | null>(null)
  if (!items?.length) return null
  const shots = items.filter((x): x is Shot => x.kind === 'file' && !!x.image)
  const cards = items.filter((x) => !(x.kind === 'file' && x.image))
  const open = (x: AgentShow) => (x.kind === 'markdown' ? setText(x) : go(x.link) || fail(new Error(t('This link opens only on the PC.'))))
  return (
    <>
      {shots.length > 0 && (
        <div className={`m-shots${shots.length === 1 ? ' one' : ''}`} data-testid="m-shots" data-count={shots.length}>
          {shots.map((x, i) => (
            <Tile key={x.link} x={x} one={shots.length === 1} onOpen={() => setBig(i)} />
          ))}
        </div>
      )}
      {cards.length > 0 && (
        <div className="m-artifacts" data-testid="m-turn-shows">
          {cards.map((x, i) => (
            <button key={x.kind === 'markdown' ? i : x.link} data-testid="m-turn-show" data-kind={x.kind} onClick={() => open(x)}>
              <Icon name={showIcon(x)} size={20} />
              <span className="m-row-title">{x.title || showName(x)}</span>
              <span className="m-faint">{showName(x)}</span>
            </button>
          ))}
        </div>
      )}
      {big !== null && createPortal(<Viewer list={shots} first={big} onClose={() => setBig(null)} />, document.body)}
      {text &&
        createPortal(
          <div className="m-show-page" data-testid="m-show-text">
            <Head back={() => setText(null)} title={text.title || showName(text)} />
            <div className="m-body">
              <Md text={text.text} onLink={(href) => (setText(null), void (go(href) || fail(new Error(t('This link opens only on the PC.')))))} />
              {text.cut && <p className="m-faint">{t('This was long, so only the first part is kept here.')}</p>}
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
