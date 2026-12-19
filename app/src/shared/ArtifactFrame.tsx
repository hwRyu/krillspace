// 아티팩트의 웹 페이지·그림·순서도를 격리된 프레임(src/viewer/artifact.ts)에 띄운다. PC 앱과 폰 웹 앱이 함께 쓴다.
// 프레임은 앱의 명령도 인터넷도 쓰지 못한다. 바깥 링크는 여기로 알려 오고, 사용자가 고르면 브라우저에서 연다.
import { useEffect, useRef, useState } from 'react'
import type { ArtifactKind } from './api'
import { t } from './i18n'

const KIND: Record<ArtifactKind, () => string> = {
  html: () => t('Web page'),
  markdown: () => t('Document'),
  mermaid: () => t('Diagram'),
  svg: () => t('Picture'),
  code: () => t('Code'),
}
export const artifactKindName = (kind: ArtifactKind): string => KIND[kind]()

export function ArtifactFrame({ src, kind, content, title, onEsc }: { src: string; kind: ArtifactKind; content: string; title: string; onEsc?(): void }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [dark, setDark] = useState(false)
  const [error, setError] = useState('')
  const esc = useRef(onEsc)
  esc.current = onEsc
  useEffect(() => {
    setState('loading')
    setError('')
    const on = (e: MessageEvent) => {
      const m = e.data as { krillspaceViewer?: number; type?: string; dark?: unknown; text?: unknown; href?: unknown; key?: unknown } | null
      if (e.source !== frame.current?.contentWindow || m?.krillspaceViewer !== 1) return
      if (m.type === 'want') frame.current?.contentWindow?.postMessage({ krillspaceViewer: 1, type: 'artifact', kind, content }, '*')
      else if (m.type === 'ready') (setDark(m.dark === true), setState('ready'))
      else if (m.type === 'error') (setError(typeof m.text === 'string' ? m.text : ''), setState('error'))
      else if (m.type === 'key' && m.key === 'Escape') esc.current?.()
      else if (m.type === 'link' && typeof m.href === 'string' && /^https?:\/\//.test(m.href) && m.href.length <= 4000) {
        // 아티팩트의 스크립트가 주소에 무엇을 담아 내보내려 할 수 있다: 주소를 보여 주고 사용자가 고를 때만 연다
        if (window.confirm(`${t('Open this link in the browser?')}\n\n${m.href}`)) window.open(m.href, '_blank', 'noopener')
      }
    }
    window.addEventListener('message', on)
    return () => window.removeEventListener('message', on)
  }, [src, kind, content])
  return (
    <>
      {state === 'error' && (
        <p className="artifact-error" data-testid="artifact-error">
          {t('Could not draw this artifact: {reason}', { reason: error })}
        </p>
      )}
      <iframe
        key={`${kind}:${content.length}:${hash(content)}`}
        ref={frame}
        className="artifact-frame"
        data-testid="artifact-frame"
        data-state={state}
        hidden={state === 'error'}
        style={{ background: dark ? '#121212' : '#fff' }}
        title={title}
        sandbox="allow-scripts allow-forms"
        src={src}
      />
    </>
  )
}

/** 내용이 바뀌면 프레임을 새로 띄우게 하는 값 */
function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return h
}
