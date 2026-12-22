// 폰 웹 앱의 공용 부품: 연결과 이동(문맥), 머리 줄, 아이콘, 시각 글, 파일 올리기
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '../shared/i18n'
import type { AgentAttachment } from '../shared/api'
import { MOBILE_UPLOAD_MAX, MOBILE_UPLOAD_PART, MOBILE_UPLOADS, toHex } from '../shared/mobileWire'
import { filterCands, triggerQuery, type MentionCand } from '../shared/tags'
import { emojiCands } from '../shared/emoji'
import { rangeLabel, type RefLine } from '../shared/askRefs'
import type { ConnState, MobileClient } from './client'

export interface AppCtx {
  client: MobileClient
  state: ConnState
  fail(e: unknown): void
  /** 앱 안 링크(krillspace://)를 폰 화면에서 연다. 열 수 없으면 false */
  go(link: string): boolean
}

export const Ctx = createContext<AppCtx>(null as unknown as AppCtx)
export const useApp = () => useContext(Ctx)

/** sub: 제목 아래의 작은 글 */
export function Head({ back, title, sub, children, end }: { back?: () => void; title?: ReactNode; sub?: ReactNode; children?: ReactNode; end?: ReactNode }) {
  const { client, state } = useApp()
  return (
    <header className="m-head">
      {back && (
        <button className="m-back" aria-label={t('Back')} onClick={back}>
          ‹
        </button>
      )}
      {children}
      <span className="m-title">
        {title}
        {sub}
      </span>
      {end}
      <span className={`m-dot ${state}`} title={state === 'ready' ? client.pc : t('Reconnecting…')} />
      {!back && <Leave />}
    </header>
  )
}

/** 아래에서 올라오는 고르기 창의 머리: 이름과 닫기. 목록이 길어도 스크롤되지 않고 늘 보인다 */
export function SheetHead({ title, onClose }: { title: string; onClose(): void }) {
  return (
    <div className="m-sheet-head">
      <strong>{title}</strong>
      <button aria-label={t('Close')} onClick={onClose} data-testid="m-sheet-close">
        <Icon name="close" size={20} />
      </button>
    </div>
  )
}

/** 탭마다 머리 줄 끝에: 이 폰의 연결을 끊는다(한 번 더 묻는다) */
function Leave() {
  const { client, state } = useApp()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <>
      <button className="m-leave" aria-label={t('Disconnect this phone')} onClick={() => setOpen(true)} data-testid="m-leave">
        <Icon name="leave" size={20} />
      </button>
      {open && (
        <div className="m-sheet-back" onClick={() => !busy && setOpen(false)}>
          <div className="m-sheet" role="dialog" aria-label={t('Disconnect this phone')} onClick={(e) => e.stopPropagation()} data-testid="m-leave-sheet">
            <strong>{t('Disconnect this phone')}</strong>
            <p>
              {state === 'ready'
                ? t('This phone is also removed from the list on {pc}. To connect again, make a new QR code or connection code on the PC. Work you gave the AI keeps running.', { pc: client.pc || 'PC' })
                : t("The PC can't be reached right now, so this phone stays in its list. Remove it there later, in Settings > Mobile. To connect again, make a new QR code or connection code on the PC.")}
            </p>
            <div className="m-approval-btns">
              <button className="m-btn ghost" disabled={busy} onClick={() => setOpen(false)}>
                {t('Cancel')}
              </button>
              <button className="m-btn danger" disabled={busy} onClick={() => (setBusy(true), void client.leave())} data-testid="m-leave-go">
                {t('Disconnect')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

const PATHS: Record<string, ReactNode> = {
  close: <path d="M18 6 6 18M6 6l12 12" />,
  terminal: <path d="M3 5h18v14H3zM7 10l3 2-3 2M12 15h5" />,
  work: <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />,
  chat: <path d="M4 5h16v11H9.5L5 20v-4H4z" />,
  calendar: (
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
  notes: <path d="M6 3h8.5L19 7.5V21H6zM14 3v5h5M9 12.5h7M9 16.5h7" />,
  clip: <path d="M20.5 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.4 8.4a1.8 1.8 0 0 1-2.6-2.6l7.6-7.6" />,
  files: <path d="M3.5 6.5h6l2 2.5h9v10.5h-17z" />,
  save: <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14" />,
  artifact: <path d="M12 3 3 8l9 5 9-5zM3 13l9 5 9-5" />,
  source: <path d="M8.5 7l-5 5 5 5M15.5 7l5 5-5 5" />,
  file: <path d="M7 3h7l4 4v14H7zM14 3v4h4" />,
  form: <path d="M6 4h12v17H6zM9 4V2.5h6V4M9 10h6M9 14h6M9 18h3" />,
  check: <path d="M4.5 12.5l5 5 10-11" />,
  // 대화의 모드(보통·계획만·묻지 않고)
  shield: <path d="M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6zM9 12l2 2 4-4" />,
  list: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
  bolt: <path d="M13 3L5 13.5h6L10 21l8-10.5h-6z" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
  repeat: <path d="M4 11a8 8 0 0 1 14-4.5L20 8M20 3.5V8h-4.5M20 13a8 8 0 0 1-14 4.5L4 16M4 20.5V16h4.5" />,
  play: <path d="M7 4.5v15l12-7.5z" />,
  leave: <path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H10" />,
  bell: <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />,
  plugins: <path d="M9 4.5a2 2 0 0 1 4 0V6h4v4h-1.5a2 2 0 0 0 0 4H17v4h-4v-1.5a2 2 0 0 0-4 0V18H5v-4h1.5a2 2 0 0 0 0-4H5V6h4z" />,
  database: <path d="M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />,
  bookmark: <path d="M6 3h12v18l-6-4.5L6 21z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  smile: <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01" />,
  bellOff: <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0M3 3l18 18" />,
}

/** 받은 파일을 폰에 저장한다. https(중계 서버)에서는 폰의 공유 창으로(사진 앱·파일 앱에 저장), http(Tailscale)에는 공유 창이 없어 내려받기로. 한 번 더 눌러야 하면 false */
export async function saveToPhone(file: File): Promise<boolean> {
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return true
    } catch (e) {
      const name = (e as Error).name
      if (name === 'AbortError') return true
      // 받는 데 오래 걸리면 브라우저가 공유 창을 막는다: 다 받았으니 한 번 더 누르면 된다
      if (name === 'NotAllowedError') return false
    }
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return true
}

/** 폰 앱에 든 아이콘인가(플러그인이 밝힌 이름이 없으면 기본 아이콘을 쓴다) */
export const hasIcon = (name: string): boolean => Object.prototype.hasOwnProperty.call(PATHS, name)

export function Icon({ name, size = 22 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  )
}

export function ago(at: number): string {
  const m = Math.round((Date.now() - at) / 60_000)
  if (m < 1) return t('now')
  if (m < 60) return t('{n}m', { n: m })
  const h = Math.round(m / 60)
  return h < 24 ? t('{n}h', { n: h }) : new Date(at).toLocaleDateString()
}

export function clock(at: number): string {
  const d = new Date(at)
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? hm : `${d.toLocaleDateString([], { month: 'numeric', day: 'numeric' })} ${hm}`
}

export function size(n: number): string {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`
}

// ── 파일 올리기 ──

export type UploadTarget = { to: 'agent' } | { to: 'chat'; ws: string }

export interface Picked {
  key: string
  name: string
  size: number
  /** 그림이면 미리 보기 주소(이 폰 안에서만) */
  preview?: string
  state: 'up' | 'ok' | 'err'
  id?: string
}

function b64(u: Uint8Array): string {
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s)
}

/** 큰 사진은 줄여서 보낸다(긴 변 2048px, JPEG). 줄이지 못하면 그대로 */
async function prepare(file: File): Promise<{ name: string; type: string; bytes: Uint8Array }> {
  if (/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type) && file.size > 1_500_000) {
    try {
      const bmp = await createImageBitmap(file)
      const scale = Math.min(1, 2048 / Math.max(bmp.width, bmp.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(bmp.width * scale)
      canvas.height = Math.round(bmp.height * scale)
      canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85))
      if (blob && blob.size < file.size) return { name: file.name.replace(/\.[^.]+$/, '') + '.jpg', type: 'image/jpeg', bytes: new Uint8Array(await blob.arrayBuffer()) }
    } catch {
      // 그대로 보낸다
    }
  }
  return { name: file.name || 'file', type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) }
}

async function upload(client: MobileClient, file: File, target: UploadTarget): Promise<string> {
  const { name, type, bytes } = await prepare(file)
  if (bytes.length === 0) throw new Error(t('This file is empty.'))
  if (bytes.length > MOBILE_UPLOAD_MAX) throw new Error(t('Files up to 10 MB can be attached.'))
  const up = toHex(crypto.getRandomValues(new Uint8Array(8)))
  for (let i = 0, part = 0; i < bytes.length; i += MOBILE_UPLOAD_PART, part++) await client.call({ m: 'upload', up, part, data: b64(bytes.subarray(i, i + MOBILE_UPLOAD_PART)) })
  const r = await client.call<{ id: string }>({ m: 'stage', up, name, ...(type ? { type } : {}), ...target })
  return r.id
}

/** 붙일 파일 목록: 고르면 바로 올리고, 보낼 때 ID를 쓴다. given은 이미 PC에 붙어 있는 것(파일 탭에서 맡긴 파일) */
export function useAttach(target: UploadTarget | undefined, given?: AgentAttachment) {
  const { client, fail } = useApp()
  const [items, setItems] = useState<Picked[]>([])
  const input = useRef<HTMLInputElement>(null)
  const urls = useRef<string[]>([])
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), [])
  useEffect(() => {
    if (given) setItems((l) => (l.length >= MOBILE_UPLOADS || l.some((x) => x.id === given.id) ? l : [...l, { key: given.id, name: given.name, size: given.size, state: 'ok', id: given.id }]))
  }, [given])
  const add = useCallback(
    (files: FileList | null) => {
      if (!files || !target) return
      const room = MOBILE_UPLOADS - items.length
      for (const file of [...files].slice(0, Math.max(0, room))) {
        const key = toHex(crypto.getRandomValues(new Uint8Array(6)))
        const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined
        if (preview) urls.current.push(preview)
        setItems((l) => [...l, { key, name: file.name || 'file', size: file.size, preview, state: 'up' }])
        const set = (p: Partial<Picked>) => setItems((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)))
        upload(client, file, target).then(
          (id) => set({ state: 'ok', id }),
          (e) => (set({ state: 'err' }), fail(e)),
        )
      }
    },
    [client, target, items.length, fail],
  )
  const remove = (key: string) => setItems((l) => l.filter((x) => x.key !== key))
  const clear = () => setItems([])
  const ids = items.filter((x) => x.state === 'ok').map((x) => x.id!)
  const busy = items.some((x) => x.state === 'up')
  const picker = (
    <input
      ref={input}
      type="file"
      multiple
      hidden
      onChange={(e) => {
        add(e.target.files)
        e.target.value = ''
      }}
    />
  )
  const chips =
    items.length > 0 ? (
      <div className="m-chips">
        {items.map((x) => (
          <span key={x.key} className={`m-chip ${x.state}`}>
            {x.preview ? <img src={x.preview} alt="" /> : <Icon name="file" size={16} />}
            <span className="m-chip-name">{x.name}</span>
            {x.state === 'up' && <span className="m-dot running" />}
            <button aria-label={t('Remove')} onClick={() => remove(x.key)}>
              ×
            </button>
          </span>
        ))}
      </div>
    ) : null
  return { items, ids, busy, clear, chips, picker, pick: () => input.current?.click() }
}

/** 입력 칸에서 /로 고르는 할 일 */
export interface ComposerAction {
  key: string
  label: string
  /** 찾을 때 쓰는 다른 말 */
  keys: string
  icon: string
  /** 기본이 아닌 것을 골라 둠(색으로 보인다) */
  on?: boolean
  /** 단추로 보이지 않고 / 목록에만 */
  slashOnly?: boolean
  /** 흐리게 보일 설명(/ 목록) */
  hint?: string
  /** 고르면 입력 칸을 이 글로 바꾼다(run 대신) */
  insert?: string
  run?(): void
}

/** 작업 탭처럼 #·@로 붙인 것을 칩으로 따로 들고 보낼 때: 고르기 화면(RefPicker)은 부르는 쪽이 그린다(서로 부르지 않게) */
export interface ComposerRefs {
  list: RefLine[]
  set(list: RefLine[]): void
  picker(sigil: '#' | '@', onPick: (r: RefLine) => void, onBack: () => void): ReactNode
}
/** 한 번에 붙일 수 있는 수(서버의 예약과 같은 한도) */
const MAX_REFS = 10

/**
 * 입력 칸: 글, 파일 붙이기 단추(있으면), 보내기.
 * tags를 주면 @로 사람, #으로 채널·공유 노트를 고르고(PC의 채팅 입력과 같은 규칙), 글 맨 앞의 /로 actions의 할 일을 고른다
 */
export function Composer({
  placeholder,
  disabled,
  attach,
  tags,
  actions = [],
  refs,
  fill,
  onSend,
}: {
  placeholder: string
  disabled?: boolean
  /** 바깥(플러그인 화면 등)이 채워 달라는 글. n이 바뀔 때마다 쓰던 글 아래에 붙인다(보내기는 사람이) */
  fill?: { text: string; n: number }
  attach?: ReturnType<typeof useAttach> | null
  tags?: { people: MentionCand[]; refs: MentionCand[] }
  /** 단추로도 보인다 */
  actions?: ComposerAction[]
  refs?: ComposerRefs
  onSend(text: string, files: string[], refs: RefLine[]): Promise<unknown>
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [caret, setCaret] = useState(0)
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!fill) return
    setText((x) => {
      const next = x.trim() ? `${x.replace(/\s+$/, '')}\n${fill.text}` : fill.text
      setCaret(next.length)
      return next
    })
  }, [fill?.n])
  /** 다음에 그린 뒤 커서를 둘 자리 */
  const moveTo = useRef<number | null>(null)
  useLayoutEffect(() => {
    const pos = moveTo.current
    if (pos === null) return
    moveTo.current = null
    area.current?.focus()
    area.current?.setSelectionRange(pos, pos)
  })
  const q = disabled || !tags ? null : triggerQuery(text, caret)
  const hits = !q ? [] : q.sigil === ':' ? emojiCands(q.query) : filterCands(q.sigil === '@' ? tags!.people : tags!.refs, q.query)
  const choose = (c: MentionCand) => {
    // :이름은 이모지로 바뀐다
    const s = c.insert ?? `${q!.sigil}${c.name} `
    setText(text.slice(0, q!.from) + s + text.slice(caret))
    moveTo.current = q!.from + s.length
    setCaret(moveTo.current)
  }
  // #·@ 고르기 화면(refs가 있을 때). typed: 글자를 쳐서 연 것(고르면 그 글자를 지운다, 그냥 닫으면 남긴다)
  const [tag, setTag] = useState<{ sigil: '#' | '@'; typed: boolean } | null>(null)
  const addRef = (r: RefLine) => {
    if (!refs) return
    // 사람·그룹은 글 안에 "@이름 "으로 남긴다(AI가 글 속 @이름이 그 사람임을 알고, 대화에도 보인다). #은 친 글자를 지우고 이름표로만
    const mention = r.kind === 'person' || r.kind === 'group' ? `${r.title.split(' · ')[0]} ` : ''
    const base = tag?.typed ? text.slice(0, -1) : text
    const next = mention ? `${base}${base && !/\s$/.test(base) ? ' ' : ''}${mention}` : base
    if (next !== text) {
      setText(next)
      setCaret(next.length)
    }
    // 같은 것을 다시 고르면 그 자리의 것을 바꾼다(채널의 기간을 바꿔 고를 때)
    refs.set(refs.list.some((x) => x.link === r.link) ? refs.list.map((x) => (x.link === r.link ? r : x)) : refs.list.length >= MAX_REFS ? refs.list : [...refs.list, r])
    setTag(null)
    moveTo.current = next.length
  }
  const typed = (v: string, at: number) => {
    // 글 끝에서(앞이 비었거나 빈칸) #·@를 치면 고르기 화면(PC 작업 탭과 같다)
    const m = refs && !disabled && v.length === text.length + 1 && v.startsWith(text) && at === v.length ? /(?:^|\s)([#@])$/.exec(v) : null
    setText(v)
    setCaret(at)
    if (m) setTag({ sigil: m[1] as '#' | '@', typed: true })
  }
  const slash = disabled || (!tags && !refs) || caret !== text.length ? null : (/^\/([^\s/]*)$/.exec(text)?.[1].toLowerCase() ?? null)
  const todo = slash === null ? [] : [...actions, ...(attach ? [{ key: 'attach', label: t('Attach files or photos'), keys: 'file attach upload 파일 사진 첨부 올리기', icon: 'clip', run: attach.pick }] : [])].filter((a) => a.label.toLowerCase().includes(slash) || a.keys.toLowerCase().includes(slash)) // i18n-ok
  const runTodo = (a: ComposerAction) => {
    if (a.insert === undefined) return (setText(''), setCaret(0), a.run?.())
    setText(a.insert)
    moveTo.current = a.insert.length
    setCaret(a.insert.length)
  }
  const ready = !disabled && !busy && !attach?.busy && (text.trim().length > 0 || (attach?.ids.length ?? 0) > 0)
  const send = () => {
    if (!ready) return
    setBusy(true)
    void onSend(text.trim(), attach?.ids ?? [], refs?.list ?? [])
      .then(() => (setText(''), attach?.clear(), refs?.set([])))
      .catch(() => undefined)
      .finally(() => setBusy(false))
  }
  return (
    <footer className="m-input-wrap">
      {(hits.length > 0 || todo.length > 0) && (
        // 누를 때 입력 칸이 초점을 잃지 않게(자판이 내려갔다 올라오지 않는다)
        <ul className="m-tags" role="listbox" data-testid="m-tags" onMouseDown={(e) => e.preventDefault()}>
          {hits.map((c) => (
            <li key={`${c.name}${c.insert ?? ''}`} role="option" aria-selected={false} onClick={() => choose(c)}>
              {c.insert ? `${c.insert} :${c.name}` : `${q!.sigil}${c.name}`} {!c.insert && <small>{c.hint}</small>}
            </li>
          ))}
          {todo.map((a) => (
            <li key={a.key} role="option" aria-selected={false} data-testid="m-slash-item" onClick={() => runTodo(a)}>
              <Icon name={a.icon} size={18} /> {a.label}
              {a.hint && <small>{a.hint}</small>}
            </li>
          ))}
        </ul>
      )}
      {attach?.chips}
      {refs && refs.list.length > 0 && (
        <div className="m-chips">
          {refs.list.map((r) => (
            <span key={r.link} className="m-chip" data-testid="m-ref-chip">
              <span className="m-chip-name">{r.range ? `${r.title} · ${rangeLabel(r.range)}` : r.title}</span>
              <button aria-label={t('Remove')} onClick={() => refs.set(refs.list.filter((x) => x.link !== r.link))}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="m-input">
        {attach && (
          <button className="m-clip" aria-label={t('Attach files or photos')} onClick={attach.pick} disabled={disabled}>
            <Icon name="clip" />
          </button>
        )}
        {attach?.picker}
        {refs && (
          <button className="m-clip m-sigil" aria-label={t('Point to a place, resource or person (# or @)')} disabled={disabled} onClick={() => setTag({ sigil: '#', typed: false })} data-testid="m-ref-open">
            #
          </button>
        )}
        {actions.filter((a) => !a.slashOnly).map((a) => (
          <button key={a.key} className={a.on ? 'm-clip on' : 'm-clip'} aria-label={a.label} disabled={disabled} onClick={a.run} data-testid={`m-act-${a.key}`}>
            <Icon name={a.icon} />
          </button>
        ))}
        <textarea
          ref={area}
          value={text}
          rows={1}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(e) => typed(e.target.value, e.target.selectionStart)}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send()
          }}
        />
        <button className="m-send" disabled={!ready} aria-label={t('Send')} onClick={send}>
          ↑
        </button>
      </div>
      {tag && refs?.picker(tag.sigil, addRef, () => (setTag(null), area.current?.focus()))}
    </footer>
  )
}
