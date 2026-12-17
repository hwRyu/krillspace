// 플러그인이 내놓은 데이터 하나를 보여 주는 창(krillspace://plugin/... 링크를 눌렀을 때).
// 내용은 그 플러그인이 준 글이라 글자로만 그린다(마크다운·HTML로 풀지 않는다). 원본 주소(https)가 있으면 브라우저로 연다.
import { useEffect, useState } from 'react'
import type { PluginDataDoc } from '../../shared/plugins'
import { t } from '../../shared/i18n'
import { cmd } from './api'

export function PluginDataView({ link, onError, onClose }: { link: string; onError(e: unknown): void; onClose(): void }) {
  const [doc, setDoc] = useState<PluginDataDoc | null>(null)
  useEffect(() => {
    let gone = false
    cmd('plugin.dataOpen', { link })
      .then((d) => !gone && setDoc(d))
      .catch((e) => {
        if (gone) return
        onError(e)
        onClose()
      })
    return () => {
      gone = true
    }
    // 링크가 바뀔 때만 다시 읽는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link])
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="dialog plugin-data" role="dialog" aria-label={t('Plugin data')} data-testid="plugin-data-view" onMouseDown={(e) => e.stopPropagation()}>
        {!doc && <p className="faint">{t('Loading…')}</p>}
        {doc && (
          <>
            <div className="plugin-data-from faint" data-testid="plugin-data-from">
              {doc.pluginName} · {doc.sourceTitle}
            </div>
            <h2 data-testid="plugin-data-title">{doc.title}</h2>
            <pre className="plugin-data-text" data-testid="plugin-data-text">
              {doc.text}
            </pre>
          </>
        )}
        <div className="dialog-actions">
          {doc?.link && (
            <button data-testid="plugin-data-origin" onClick={() => window.open(doc.link)}>
              {t('Open the original')}
            </button>
          )}
          <button className="primary" data-testid="plugin-data-close" onClick={onClose}>
            {t('Close')}
          </button>
        </div>
      </div>
    </div>
  )
}
