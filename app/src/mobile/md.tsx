// 폰 웹 앱에서 AI의 답을 그린다(shared/mdlite로 나눈 덩어리를 요소로. HTML 글을 만들지 않는다).
// 앱 안 링크(krillspace://)는 폰에서 열 수 없어 이름만, 웹 주소는 새 탭으로 연다.
import { memo } from 'react'
import { parseInline, parseMd, type MdBlock, type MdInline } from '../shared/mdlite'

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
          return (
            <span key={i} className="m-applink" title={n.href}>
              {n.c.length ? <Inline nodes={n.c} /> : n.href}
            </span>
          )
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

export const Md = memo(function Md({ text }: { text: string }) {
  return (
    <div className="m-md">
      <Blocks blocks={parseMd(text)} />
    </div>
  )
})
