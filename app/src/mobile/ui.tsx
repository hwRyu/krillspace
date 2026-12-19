// 폰 웹 앱의 공용 부품: 연결과 이동(문맥), 머리 줄, 아이콘, 시각 글, 파일 올리기
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '../shared/i18n'
import type { AgentAttachment } from '../shared/api'
import { MOBILE_UPLOAD_MAX, MOBILE_UPLOAD_PART, MOBILE_UPLOADS, toHex } from '../shared/mobileWire'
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

export function Head({ back, title, children, end }: { back?: () => void; title?: ReactNode; children?: ReactNode; end?: ReactNode }) {
  const { client, state } = useApp()
  return (
    <header className="m-head">
      {back && (
        <button className="m-back" aria-label={t('Back')} onClick={back}>
          ‹
        </button>
      )}
      {children}
      <span className="m-title">{title}</span>
      {end}
      <span className={`m-dot ${state}`} title={state === 'ready' ? client.pc : t('Reconnecting…')} />
      {!back && <Leave />}
    </header>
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
  leave: <path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H10" />,
  bell: <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />,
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

/** 입력 칸: 글, 파일 붙이기 단추(있으면), 보내기 */
export function Composer({
  placeholder,
  disabled,
  attach,
  onSend,
}: {
  placeholder: string
  disabled?: boolean
  attach?: ReturnType<typeof useAttach> | null
  onSend(text: string, files: string[]): Promise<unknown>
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const ready = !disabled && !busy && !attach?.busy && (text.trim().length > 0 || (attach?.ids.length ?? 0) > 0)
  const send = () => {
    if (!ready) return
    setBusy(true)
    void onSend(text.trim(), attach?.ids ?? [])
      .then(() => (setText(''), attach?.clear()))
      .catch(() => undefined)
      .finally(() => setBusy(false))
  }
  return (
    <footer className="m-input-wrap">
      {attach?.chips}
      <div className="m-input">
        {attach && (
          <button className="m-clip" aria-label={t('Attach files or photos')} onClick={attach.pick} disabled={disabled}>
            <Icon name="clip" />
          </button>
        )}
        {attach?.picker}
        <textarea
          value={text}
          rows={1}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send()
          }}
        />
        <button className="m-send" disabled={!ready} aria-label={t('Send')} onClick={send}>
          ↑
        </button>
      </div>
    </footer>
  )
}
