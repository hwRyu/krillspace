// 파일 속성 창: 이름, 위치, 종류, 크기, 만든·고친·연 시각. 파일 찾기 결과의 오른쪽 클릭 메뉴에서 연다
import { useEffect, useState } from 'react'
import type { FileProps } from '../../shared/api'
import { bridge, cmd } from './api'
import { getLang, t } from '../../shared/i18n'
import { formatSize } from './FilesPane'

const KIND: Record<string, () => string> = {
  image: () => t('Image'),
  pdf: () => 'PDF',
  text: () => t('Text'),
  markdown: () => 'Markdown',
  audio: () => t('Audio'),
  video: () => t('Video'),
  office: () => t('Document'),
  hwp: () => t('Document'),
  folder: () => t('Folder'),
}

export function FilePropsDialog(p: { id: string; onClose(): void; onError(e: unknown): void }) {
  const [info, setInfo] = useState<FileProps | null>(null)
  const { id, onClose, onError } = p
  useEffect(() => {
    cmd('file.props', { id }).then(setInfo, (e) => (onError(e), onClose()))
  }, [id, onClose, onError])
  const when = (ms: number) => (ms > 0 ? new Date(ms).toLocaleString(getLang() === 'ko' ? 'ko-KR' : 'en-US') : '—')
  const dir = info ? info.path.slice(0, info.path.length - info.name.length).replace(/[\\/]$/, '') : ''
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="dialog file-props"
        role="dialog"
        aria-label={t('Properties')}
        data-testid="file-props"
        tabIndex={-1}
        ref={(el) => el?.focus()}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <h2>{info?.name ?? t('Properties')}</h2>
        {info && (
          <dl className="props-list">
            <dt>{t('Kind')}</dt>
            <dd>{(KIND[info.kind] ?? (() => t('File')))()}</dd>
            <dt>{t('File location')}</dt>
            <dd className="props-path" title={dir}>
              {dir}
            </dd>
            <dt>{info.isDir ? t('Items') : t('Size')}</dt>
            <dd>{info.isDir ? (info.items ?? '—') : `${formatSize(info.size)} (${info.size.toLocaleString()} ${t('bytes')})`}</dd>
            <dt>{t('Date created')}</dt>
            <dd>{when(info.created)}</dd>
            <dt>{t('Date modified')}</dt>
            <dd>{when(info.modified)}</dd>
            <dt>{t('Date last opened')}</dt>
            <dd>{when(info.accessed)}</dd>
            {info.readOnly && (
              <>
                <dt>{t('Permissions')}</dt>
                <dd>{t('Read only')}</dd>
              </>
            )}
          </dl>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={() => info && void navigator.clipboard.writeText(info.path)}>
            {t('Copy path')}
          </button>
          <button type="button" onClick={() => void cmd('file.reveal', { id }).catch(onError)}>
            {bridge.platform === 'darwin' ? t('Show in Finder') : t('Show in File Explorer')}
          </button>
          <button type="button" className="primary" data-testid="file-props-close" onClick={onClose}>
            {t('Close')}
          </button>
        </div>
      </div>
    </div>
  )
}
