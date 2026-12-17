// 목록 맨 위의 "고정됨" 줄들. 로컬 노트·파일·채팅 사이드바가 같이 쓴다(<ul> 안에 <li>로 그린다).
// 이름을 모르는 링크(파일, 다른 워크스페이스의 공유 노트)는 link.resolve로 읽고, 없어진 것은 흐리게 보인다.
import { t } from '../../shared/i18n'
import { Icon, IconButton } from './Icon'
import { useLinkTitles } from './pins'

const ICON: Record<string, string> = { note: 'notes', wsnote: 'notes', file: 'files', channel: 'chat' }
const typeOf = (link: string) => /^krillspace:\/\/([a-z]+)\//.exec(link)?.[1] ?? ''

export function PinnedRows(p: {
  links: string[]
  /** 이미 아는 이름(없으면 링크에서 읽는다) */
  titleOf?(link: string): string | undefined
  /** 그리지 않을 링크(이 기기에서 없어진 노트 등) */
  skip?(link: string): boolean
  selected?(link: string): boolean
  onOpen(link: string): void
  onUnpin(link: string): void
  testid: string
}) {
  const shown = p.links.filter((l) => !p.skip?.(l))
  const titles = useLinkTitles(shown.filter((l) => p.titleOf?.(l) === undefined))
  if (shown.length === 0) return null
  return (
    <>
      <li className="section-label faint pinned-label">
        <Icon name="pin" /> {t('Pinned')}
      </li>
      {shown.map((l) => {
        const known = p.titleOf?.(l)
        const r = titles.get(l)
        const gone = known === undefined && r !== undefined && !r.exists
        return (
          <li key={l} tabIndex={-1} className={`tree-row tree-item pinned-row${p.selected?.(l) ? ' selected' : ''}${gone ? ' gone' : ''}`} data-testid={p.testid} data-link={l} onClick={() => !gone && p.onOpen(l)}>
            <Icon name={ICON[typeOf(l)] ?? 'link'} />
            <span className="tree-text">
              <span className="tree-title">{known ?? r?.title ?? '…'}</span>
            </span>
            <span className="tree-pin on" onClick={(e) => e.stopPropagation()}>
              <IconButton icon="pin" label={t('Unpin')} data-testid={`${p.testid}-unpin`} aria-pressed onClick={() => p.onUnpin(l)} />
            </span>
          </li>
        )
      })}
    </>
  )
}
