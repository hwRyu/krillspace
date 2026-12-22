// 맡기는 칸에 붙이는 것: 파일(끌어 놓기, 붙여넣기, 고르기)과 앱의 자료(노트·채널·일정 등을 끌어 놓거나 @로 찾아 고름).
// 파일은 앱 데이터 폴더에 올려 두고(agent.attach) 보낼 때 ID만 넘긴다. 에이전트는 그 파일을 자신의 읽기 도구로 읽는다.
// 앱의 자료는 링크만 맡길 글에 적어, 에이전트가 앱의 도구로 읽게 한다(내용을 화면이 넘기지 않는다).
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentAttachment } from '../../shared/api'
import { t } from '../../shared/i18n'
import { rangeLabel, type AskRange } from './agentAsk'
import { cmd } from './api'
import { sizeText } from './ChatExtras'
import { getDragLink, hasDragLink } from './dragLink'
import { Icon, IconButton } from './Icon'

/** 한 번에 붙일 수 있는 수(메인의 MAX_ATTACH와 같다) */
export const MAX_FILES = 8
export const MAX_REFS = 10
const MAX_BYTES = 10 * 1024 * 1024

export interface AskRef {
  title: string
  /** 칩을 가리는 열쇠이자 AI가 읽을 앱 링크(양식은 채널 링크 뒤에 ?form=, 사람·업무 대화는 앱 안에서만 쓰는 모양) */
  link: string
  /** 무엇을 붙였나(# 자료·장소의 단계, @ 사람). 없으면 찾아 붙인 앱의 자료 */
  kind?: 'channel' | 'message' | 'form' | 'person' | 'group' | 'thread'
  /** 채널을 붙였을 때: 읽을 기간 */
  range?: AskRange
  /** 플러그인이 내놓은 데이터: AI가 내용을 읽을 도구 이름과 넘길 id */
  read?: { tool: string; id: string }
  /** 채널·메시지·양식·사람이 든 워크스페이스와 채널 */
  ws?: string
  channel?: string
  /** 양식 ID */
  form?: string
  /** 사람의 사용자 ID 앞부분 */
  user?: string
  /** 그룹에 든 사람들의 이름 */
  people?: string[]
  /** 업무 대화(업무 ID와 대화 ID) */
  project?: string
  thread?: string
}

/**
 * 사람·그룹을 고르면 글 안의 커서 자리에 "@이름 "을 넣는다(채팅과 같다). 글 속 @이름이 끝에 적힌 붙임의 그 사람임을 AI가 알고,
 * 보낸 대화에도 누구에게 맡긴 일인지 보인다. 다른 것(#)은 이름표로만 붙는다
 */
export function putMention(r: AskRef, el: HTMLTextAreaElement | null, setText: (f: (v: string) => string) => void): void {
  if (r.kind !== 'person' && r.kind !== 'group') return
  const name = `${r.title.split(' · ')[0]} `
  const at = el ? el.selectionStart : null
  let caret = 0
  setText((v) => {
    const i = at ?? v.length
    const before = v.slice(0, i)
    const pad = before && !/\s$/.test(before) ? ' ' : ''
    caret = before.length + pad.length + name.length
    return before + pad + name + v.slice(i)
  })
  requestAnimationFrame(() => el?.setSelectionRange(caret, caret))
}

/** 실행 기록에 남길 붙임(양식은 그 채널로). 사람·그룹도 이름으로 남는다(대화에 누구를 붙였는지 보이게, 링크로 열지는 않는다). 업무 대화는 남기지 않는다 */
export const runRefs = (refs: AskRef[]) => refs.filter((r) => r.kind !== 'thread').map((r) => ({ title: refTitle(r), link: r.link.split('?')[0] }))

/** 칩과 보낸 글에 보일 이름(채널은 기간을 붙인다) */
export const refTitle = (r: AskRef) => (r.range ? `${r.title} · ${rangeLabel(r.range)}` : r.title)

export interface AskAttachments {
  files: AgentAttachment[]
  refs: AskRef[]
  /** 올리는 중인 파일 수 */
  busy: number
  addFiles(list: Iterable<File>): void
  pick(): void
  addRef(r: AskRef): void
  removeFile(id: string): void
  removeRef(link: string): void
  /** 보낸 뒤: 목록만 비운다(파일은 실행이 쓴다) */
  sent(): void
}

async function upload(file: File, small: boolean): Promise<AgentAttachment> {
  if (file.size > MAX_BYTES) throw new Error(small ? t('Dropped or pasted files can be up to 10MB. Attach larger files with the 📎 button in the Work tab.') : t('Dropped or pasted files can be up to 10MB. Choose larger files with the 📎 button.'))
  const bytes = new Uint8Array(await file.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return cmd('agent.attach', { name: file.name || t('Pasted file'), type: file.type || undefined, data: btoa(bin) })
}

/** 보내지 않은 붙임(맡기는 칸마다). 다른 탭에 다녀와 화면이 다시 그려져도 남는다(앱을 끄면 없어진다) */
const kept = new Map<string, { files: AgentAttachment[]; refs: AskRef[] }>()

/**
 * key: 맡기는 칸의 이름(예: 업무 ID). 주면 보내지 않은 붙임을 그 이름으로 남겨 두었다가 다시 그릴 때 되살린다.
 * small: 파일 고르기 단추가 없는 작은 창(빠른 AI 질의). 큰 파일은 작업 탭에서 붙이라고 알린다
 */
export function useAskAttachments(onError: (e: unknown) => void, key?: string, small = false): AskAttachments {
  const [files, setFiles] = useState<AgentAttachment[]>(() => (key ? (kept.get(key)?.files ?? []) : []))
  const [refs, setRefs] = useState<AskRef[]>(() => (key ? (kept.get(key)?.refs ?? []) : []))
  // 칸이 바뀌면(다른 업무) 그 칸의 것을 꺼낸다
  const shownKey = useRef(key)
  useEffect(() => {
    if (shownKey.current === key) return
    shownKey.current = key
    setFiles(key ? (kept.get(key)?.files ?? []) : [])
    setRefs(key ? (kept.get(key)?.refs ?? []) : [])
  }, [key])
  useEffect(() => {
    if (!key || shownKey.current !== key) return
    if (files.length || refs.length) kept.set(key, { files, refs })
    else kept.delete(key)
  }, [key, files, refs])
  const [busy, setBusy] = useState(0)
  const count = useRef(0)
  count.current = files.length + busy
  const put = useCallback(
    (list: AgentAttachment[]) =>
      setFiles((cur) => {
        const room = Math.max(0, MAX_FILES - cur.length)
        // 넘친 것은 바로 지운다
        for (const x of list.slice(room)) void cmd('agent.attachDrop', { id: x.id }).catch(() => undefined)
        return [...cur, ...list.slice(0, room)]
      }),
    [],
  )
  const addFiles = useCallback(
    (list: Iterable<File>) => {
      const all = [...list]
      const take = all.slice(0, Math.max(0, MAX_FILES - count.current))
      if (take.length < all.length) onError(new Error(t('You can attach up to {max} files at a time.', { max: MAX_FILES })))
      for (const f of take) {
        setBusy((n) => n + 1)
        upload(f, small)
          .then((a) => put([a]), onError)
          .finally(() => setBusy((n) => n - 1))
      }
    },
    [onError, put, small],
  )
  const pick = useCallback(() => {
    setBusy((n) => n + 1)
    cmd('agent.attachPick', {})
      .then(put, onError)
      .finally(() => setBusy((n) => n - 1))
  }, [onError, put])
  const addRef = useCallback(
    (r: AskRef) =>
      setRefs((cur) => {
        const next: AskRef = { ...r, title: r.title || r.link }
        // 같은 것을 다시 고르면 그 자리의 것을 바꾼다(채널의 기간을 바꿔 고를 때)
        if (cur.some((x) => x.link === r.link)) return cur.map((x) => (x.link === r.link ? next : x))
        return cur.length >= MAX_REFS ? cur : [...cur, next]
      }),
    [],
  )
  const removeFile = useCallback((id: string) => {
    setFiles((cur) => cur.filter((x) => x.id !== id))
    void cmd('agent.attachDrop', { id }).catch(() => undefined)
  }, [])
  const removeRef = useCallback((link: string) => setRefs((cur) => cur.filter((x) => x.link !== link)), [])
  const sent = useCallback(() => (setFiles([]), setRefs([])), [])
  return { files, refs, busy, addFiles, pick, addRef, removeFile, removeRef, sent }
}

/** 맡기는 칸의 onPaste: 그림이나 파일을 붙여 넣으면 첨부로 올린다(글은 그대로 붙는다) */
export const pasteHandler = (a: AskAttachments) => (e: React.ClipboardEvent) => {
  if (!e.clipboardData.files.length) return
  e.preventDefault()
  a.addFiles(e.clipboardData.files)
}

/** 끌어 놓기를 받는 곳에 줄 것: 파일은 올리고, 앱에서 끈 것(노트·파일·공유 노트)은 자료로 붙인다 */
export function dropHandlers(a: AskAttachments, setOver: (on: boolean) => void) {
  const mine = (e: React.DragEvent) => hasDragLink(e) || e.dataTransfer.types.includes('Files')
  return {
    onDragOver: (e: React.DragEvent) => {
      if (!mine(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
      setOver(true)
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
    },
    onDrop: (e: React.DragEvent) => {
      if (!mine(e)) return
      e.preventDefault()
      setOver(false)
      const link = getDragLink(e)
      if (link) return a.addRef({ title: link.title, link: link.link })
      if (e.dataTransfer.files.length) a.addFiles(e.dataTransfer.files)
    },
  }
}

/** 붙인 것들(맡기는 칸 위의 줄) */
export function AskChips({ a }: { a: AskAttachments }) {
  if (!a.files.length && !a.refs.length && !a.busy) return null
  return (
    <ul className="ask-chips" data-testid="ask-chips" aria-label={t('Attached')}>
      {a.files.map((f) => (
        <li key={f.id} className="ask-chip" data-testid="ask-file" title={f.name}>
          <Icon name={f.image ? 'image' : 'attach'} />
          <span className="ask-chip-name">{f.name}</span>
          <span className="faint">{sizeText(f.size)}</span>
          <IconButton icon="close" label={t('Remove')} data-testid="ask-file-remove" onClick={() => a.removeFile(f.id)} />
        </li>
      ))}
      {a.refs.map((r) => (
        <li key={r.link} className="ask-chip" data-testid="ask-ref" title={r.link}>
          <Icon name={r.kind === 'person' || r.kind === 'group' ? 'at' : r.kind === 'form' ? 'form' : r.kind === 'thread' ? 'history' : r.range || r.kind === 'message' ? 'chat' : 'link'} />
          <span className="ask-chip-name">{refTitle(r)}</span>
          <IconButton icon="close" label={t('Remove')} data-testid="ask-ref-remove" onClick={() => a.removeRef(r.link)} />
        </li>
      ))}
      {a.busy > 0 && <li className="ask-chip faint">{t('Attaching…')}</li>}
    </ul>
  )
}
