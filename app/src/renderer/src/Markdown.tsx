// AI의 답을 마크다운으로 그린다(제목, 목록, 표, 코드, 인용, 굵게·기울임, 링크).
// 덩어리로 나누는 것은 shared/mdlite.ts가 하고, 여기는 요소로 그리기만 한다(HTML 글을 넣지 않는다).
// 보통 글은 부른 쪽이 그린다(text): krillspace:// 링크를 이름으로, 파일 경로를 누를 수 있게 하는 것은 화면마다 다르다.
import { memo, useMemo, type ReactNode } from 'react'
import { t } from '../../shared/i18n'
import { parseInline, parseMd, type MdBlock, type MdInline } from '../../shared/mdlite'
import { codeLangOf, highlightTokens } from './codelang'
import { IconButton } from './Icon'

interface Ctx {
  /** 보통 글 한 토막을 그린다 */
  text(v: string): ReactNode
  /** [글](주소)를 누름. 없거나 열 수 없는 주소면 글로만 보인다 */
  onLink?(href: string): void
}

/** 누를 수 있는 주소(앱의 링크와 웹 주소만) */
const OPENABLE = /^(krillspace:\/\/|https?:\/\/)/i

function Inline({ nodes, ctx }: { nodes: MdInline[]; ctx: Ctx }) {
  return (
    <>
      {nodes.map((n, i) => {
        if (n.t === 'text') return <span key={i}>{ctx.text(n.v)}</span>
        if (n.t === 'code') return <code key={i}>{n.v}</code>
        if (n.t !== 'link') {
          const Tag = n.t
          return (
            <Tag key={i}>
              <Inline nodes={n.c} ctx={ctx} />
            </Tag>
          )
        }
        if (!ctx.onLink || !OPENABLE.test(n.href))
          return (
            <span key={i}>
              <Inline nodes={n.c} ctx={ctx} /> ({n.href})
            </span>
          )
        return (
          <a
            key={i}
            className="agent-link"
            href={n.href}
            title={n.href}
            onClick={(e) => {
              e.preventDefault()
              ctx.onLink!(n.href)
            }}
          >
            {n.c.length ? <Inline nodes={n.c} ctx={ctx} /> : n.href}
          </a>
        )
      })}
    </>
  )
}

const Line = ({ text, ctx }: { text: string; ctx: Ctx }) => <Inline nodes={parseInline(text)} ctx={ctx} />

/** 코드 블록의 글: 종류를 알면 문법 색을 입힌다(색은 styles.css의 .tok-*) */
function Code({ text, lang }: { text: string; lang: string }) {
  const tokens = useMemo(() => (lang ? highlightTokens(text, lang) : undefined), [text, lang])
  if (!tokens) return <code>{text}</code>
  return (
    <code>
      {tokens.map((x, k) =>
        x.cls ? (
          <span key={k} className={x.cls}>
            {x.text}
          </span>
        ) : (
          x.text
        ),
      )}
    </code>
  )
}

function Block({ b, ctx }: { b: MdBlock; ctx: Ctx }) {
  switch (b.t) {
    case 'heading': {
      // 답 안의 제목은 화면의 제목보다 작게: 단계만 나눈다
      const Tag = `h${Math.min(6, b.level + 2)}` as 'h3'
      return (
        <Tag className={`md-h md-h${b.level}`}>
          <Line text={b.text} ctx={ctx} />
        </Tag>
      )
    }
    case 'para':
      return (
        <p>
          <Line text={b.text} ctx={ctx} />
        </p>
      )
    case 'code':
      return (
        <div className="md-code">
          {b.lang && <span className="md-code-lang">{codeLangOf(b.lang)?.label ?? b.lang}</span>}
          <IconButton icon="copy" label={t('Copy the code')} onClick={() => void navigator.clipboard.writeText(b.text)} />
          <pre>
            <Code text={b.text} lang={b.lang} />
          </pre>
        </div>
      )
    case 'quote':
      return (
        <blockquote>
          <Blocks blocks={b.blocks} ctx={ctx} />
        </blockquote>
      )
    case 'hr':
      return <hr />
    case 'list': {
      const items = b.items.map((it, i) => (
        <li key={i} className={it.checked !== undefined ? 'md-task' : undefined}>
          {it.checked !== undefined && <input type="checkbox" checked={it.checked} readOnly disabled aria-label={it.checked ? t('Done') : t('Not done')} />}
          <Line text={it.text} ctx={ctx} />
          {it.blocks.length > 0 && <Blocks blocks={it.blocks} ctx={ctx} />}
        </li>
      ))
      return b.ordered ? <ol start={b.start}>{items}</ol> : <ul>{items}</ul>
    }
    case 'table':
      return (
        // 넓은 표는 표 안에서만 옆으로 민다(본문은 그대로)
        <div className="md-table">
          <table>
            <thead>
              <tr>
                {b.head.map((c, i) => (
                  <th key={i} style={b.align[i] ? { textAlign: b.align[i]! } : undefined}>
                    <Line text={c} ctx={ctx} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, k) => (
                <tr key={k}>
                  {r.map((c, i) => (
                    <td key={i} style={b.align[i] ? { textAlign: b.align[i]! } : undefined}>
                      <Line text={c} ctx={ctx} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
  }
}

function Blocks({ blocks, ctx }: { blocks: MdBlock[]; ctx: Ctx }) {
  return (
    <>
      {blocks.map((b, i) => (
        <Block key={i} b={b} ctx={ctx} />
      ))}
    </>
  )
}

export const Markdown = memo(function Markdown({ text, renderText, onLink }: { text: string; renderText(v: string): ReactNode; onLink?(href: string): void }) {
  const blocks = useMemo(() => parseMd(text), [text])
  return <Blocks blocks={blocks} ctx={{ text: renderText, onLink }} />
})
