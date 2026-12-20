// AI가 보여 달라고 한 것(ui.show)을 띄우는 오른쪽 칸. 터미널은 글자만 보이므로 문서·그림·표는 여기서 본다.
// 키보드 입력은 가져가지 않는다(터미널에서 계속 쓰게). 새로 보여 달라고 하면 바꿔 그린다.
import type { AgentShow } from '../../shared/api'
import { t } from '../../shared/i18n'
import { ArtifactView } from './ArtifactView'
import { Editor } from './Editor'
import { FileView } from './FileView'
import { IconButton } from './Icon'
import { TurnShows } from './TurnShows'
import { FullButton, useFullView } from './fullview'

export type ShowItem = { kind: 'file'; title: string; link: string } | { kind: 'artifact'; title: string; id: string } | { kind: 'markdown'; title: string; text: string } | { kind: 'files'; title: string; items: AgentShow[] }

interface Props {
  item: ShowItem
  onOpenLink(link: string): void
  /** 마크다운 글을 노트로 저장한다 */
  onSaveNote(title: string, text: string): void
  onError(e: unknown): void
  flash(text: string): void
  onClose(): void
  /** 여러 개 가운데 하나를 이 칸에서 연다 */
  onPick(x: AgentShow): void
}

export function ShowPanel(props: Props) {
  const { item } = props
  const fileId = item.kind === 'file' ? item.link.replace(/^krillspace:\/\/file\//, '') : undefined
  const title = item.title || (item.kind === 'file' ? t('File from the AI') : t('From the AI'))
  const full = useFullView()
  return (
    <aside className={`show-panel${full.cls}`} data-testid="show-panel" aria-label={title}>
      <div className="show-panel-head">
        <span className="show-panel-title" title={title}>✨ {title}</span>
        <span className="spacer" />
        <FullButton full={full.full} onToggle={full.toggle} testid="show-full" />
        {/* 파일은 본문(FileView)의 "파일 탭에서 보기"·"노트 탭에서 보기"로 옮긴다 */}
        {item.kind === 'markdown' && <IconButton icon="notes" label={t('Save as a note')} data-testid="show-save" onClick={() => props.onSaveNote(item.title || t('From the AI'), item.text)} />}
        <IconButton icon="close" label={t('Close')} data-testid="show-close" onClick={props.onClose} />
      </div>
      <div className="show-panel-body">
        {item.kind === 'file' ? (
          <FileView key={fileId} id={fileId!} inFiles onOpenLink={props.onOpenLink} onError={props.onError} flash={props.flash} />
        ) : item.kind === 'artifact' ? (
          <ArtifactView key={item.id} id={item.id} onOpenLink={props.onOpenLink} onSaveNote={props.onSaveNote} onError={props.onError} onEsc={full.exit} onRemoved={props.onClose} />
        ) : item.kind === 'files' ? (
          <div className="show-panel-files" data-testid="show-files">
            <TurnShows items={item.items} onOpen={props.onPick} />
          </div>
        ) : (
          <div className="show-panel-md" data-testid="show-markdown">
            <Editor key={item.text} initialText={item.text} preview readOnly onLocalEdit={() => {}} onOpenLink={props.onOpenLink} />
          </div>
        )}
      </div>
    </aside>
  )
}
