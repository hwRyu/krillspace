// AI의 답 속 파일 경로를 누를 수 있게: 누르면 그 실행이 돈 폴더를 기준으로 풀어(ui.openPath) 앱에서 연다.
// 터미널 글 속의 경로와 같은 규칙으로 찾는다(shared/termlinks.ts: 앱이 미리 볼 수 있는 확장자로 끝나는 것만).
// `코드 글씨` 전체가 경로 하나이거나 [이름](경로)의 주소가 경로면 그것도 링크로(AI는 경로를 대개 코드 글씨로 쓴다).
import type { ReactNode } from 'react'
import { t } from '../../shared/i18n'
import { findTermLinks, hrefPath, wholePath } from '../../shared/termlinks'
import { cmd } from './api'

type Open = { from: string; onOpen(link: string): void; onError(e: unknown): void }

function PathLink({ path, from, onOpen, onError, title, children }: Open & { path: string; title?: string; children: ReactNode }) {
  return (
    <a
      className="agent-link agent-path"
      data-testid="agent-path"
      href="#"
      title={title ?? t('Open in the app')}
      onClick={(e) => {
        e.preventDefault()
        void cmd('ui.openPath', { term: from, path }).then((r) => onOpen(r.link), onError)
      }}
    >
      {children}
    </a>
  )
}

/** 마크다운의 `코드`와 [이름](경로)를 경로 링크로 그리는 함수(Markdown의 renderCode·renderPath) */
export function pathRenderers(o: Open): { renderCode(v: string, key: number): ReactNode | null; renderPath(href: string, label: ReactNode, key: number): ReactNode | null } {
  return {
    renderCode: (v, key) => {
      const p = wholePath(v)
      return p ? (
        <PathLink key={key} path={p} {...o}>
          <code>{v}</code>
        </PathLink>
      ) : null
    },
    renderPath: (href, label, key) => {
      const p = hrefPath(href)
      return p ? (
        <PathLink key={key} path={p} title={p} {...o}>
          {label}
        </PathLink>
      ) : null
    },
  }
}

/** from: 경로를 풀 기준(그 실행이면 agent-<실행 ID>). onOpen은 받은 파일 링크를 연다 */
export function PathLinks({ text, from, onOpen, onError }: { text: string; from: string; onOpen(link: string): void; onError(e: unknown): void }) {
  const out: ReactNode[] = []
  let pos = 0
  for (const h of findTermLinks(text)) {
    if (h.kind !== 'path') continue
    if (h.start > pos) out.push(text.slice(pos, h.start))
    out.push(
      <PathLink key={h.start} path={h.text} from={from} onOpen={onOpen} onError={onError}>
        {h.text}
      </PathLink>,
    )
    pos = h.end
  }
  if (pos < text.length) out.push(text.slice(pos))
  return <>{out}</>
}
