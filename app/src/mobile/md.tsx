// 폰 웹 앱에서 AI의 답을 그린다(shared/mdlite로 나눈 덩어리를 요소로. HTML 글을 만들지 않는다).
// 웹 주소는 새 탭으로 열고, 그 밖의 링크(krillspace://, 노트의 상대 경로)는 누르면 onLink(없으면 폰 화면에서 열 수 있는 앱 링크만)로 연다.
import { createContext, memo, useContext } from 'react'
import { t } from '../shared/i18n'
import { parseInline, parseMd, type MdBlock, type MdInline } from '../shared/mdlite'
import { useApp } from './ui'

const LinkCtx = createContext<(href: string) => void>(() => undefined)

function Inline({ nodes }: { nodes: MdInline[] }) {
  return (
    <>
      {nodes.map((n, i) => {
        if (n.t === 'text') return <span key={i}>{n.v}</span>
        if (n.t === 'code') return <code key={i}>{n.v}</code>
        if (n.t === 'link') {
          if (/^https?:\/\//.test(n.href))
            return (
              <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">
                {n.c.length ? <Inline nodes={n.c} /> : n.href}
              </a>
            )
          return <AppLink key={i} href={n.href} nodes={n.c} />
        }
        const Tag = n.t
        return (
          <Tag key={i}>
            <Inline nodes={n.c} />
          </Tag>
        )
      })}
    </>
  )
}

function AppLink({ href, nodes }: { href: string; nodes: MdInline[] }) {
  const open = useContext(LinkCtx)
  return (
    <button className="m-applink" title={href} onClick={() => open(href)}>
      {nodes.length ? <Inline nodes={nodes} /> : href}
    </button>
  )
}

const Line = ({ text }: { text: string }) => <Inline nodes={parseInline(text)} />

function Block({ b }: { b: MdBlock }) {
  switch (b.t) {
    case 'heading':
      return (
        <h3 className={`m-h${b.level}`}>
          <Line text={b.text} />
        </h3>
      )
    case 'para':
      return (
        <p>
          <Line text={b.text} />
        </p>
      )
    case 'code':
      return (
        <pre>
          <code>{b.text}</code>
        </pre>
      )
    case 'quote':
      return (
        <blockquote>
          <Blocks blocks={b.blocks} />
        </blockquote>
      )
    case 'hr':
      return <hr />
    case 'list': {
      const items = b.items.map((it, i) => (
        <li key={i}>
          {it.checked !== undefined && (it.checked ? '☑ ' : '☐ ')}
          <Line text={it.text} />
          {it.blocks.length > 0 && <Blocks blocks={it.blocks} />}
        </li>
      ))
      return b.ordered ? <ol start={b.start}>{items}</ol> : <ul>{items}</ul>
    }
    case 'table':
      return (
        <div className="m-table">
          <table>
            <thead>
              <tr>
                {b.head.map((c, i) => (
                  <th key={i}>
                    <Line text={c} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, k) => (
                <tr key={k}>
                  {r.map((c, i) => (
                    <td key={i}>
                      <Line text={c} />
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

function Blocks({ blocks }: { blocks: MdBlock[] }) {
  return (
    <>
      {blocks.map((b, i) => (
        <Block key={i} b={b} />
      ))}
    </>
  )
}

export const Md = memo(function Md({ text, onLink }: { text: string; onLink?(href: string): void }) {
  const { go, fail } = useApp()
  const open = onLink ?? ((href: string) => void (go(href) || fail(new Error(t('This link opens only on the PC.')))))
  return (
    <LinkCtx.Provider value={open}>
      <div className="m-md">
        <Blocks blocks={parseMd(text)} />
      </div>
    </LinkCtx.Provider>
  )
})
