// 노트 머리 오른쪽의 미리보기/원문 전환 단추. 지금 미리보기면 원문 아이콘(누르면 원문), 원문이면 눈 아이콘(누르면 미리보기)
import { t } from '../../shared/i18n'
import { IconButton } from './Icon'
import { setPreviewMode, usePreview } from './previewMode'

export function PreviewToggle() {
  const preview = usePreview()
  return (
    <IconButton
      icon={preview ? 'code' : 'eye'}
      label={preview ? t('Show source') : t('Show preview')}
      data-testid="note-preview-toggle"
      data-mode={preview ? 'preview' : 'source'}
      onClick={() => setPreviewMode(!preview)}
    />
  )
}
