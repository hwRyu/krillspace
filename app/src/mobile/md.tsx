// 폰 웹 앱에서 AI의 답을 그린다(shared/mdlite로 나눈 덩어리를 요소로. HTML 글을 만들지 않는다).
// 글에 그냥 적힌 앱 링크(krillspace://)는 PC에서 이름을 받아 이름으로 보인다. 웹 주소는 새 탭으로 열고, 그 밖의 링크(krillspace://, 노트의 상대 경로)는 누르면 onLink(없으면 폰 화면에서 열 수 있는 앱 링크만)로 연다.
import { createContext, memo, useContext, useEffect, useMemo, useState } from 'react'
import { findAppLinks, splitAppLinks } from '../shared/applink'
import { t } from '../shared/i18n'
import type { ChatRef } from '../shared/api'
import { splitTags } from '../shared/tags'
import { parseInline, parseMd, type MdBlock, type MdInline } from '../shared/mdlite'
import { useApp } from './ui'

/** 채팅 글의 태그: 멘션된 이름과 #이름이 가리키는 곳 */
export type MdTags = { names: string[]; refs: ChatRef[] }

const LinkCtx = createContext<{ open(href: string): void; titles: Map<string, string>; tags?: MdTags }>({ open: () => undefined, titles: new Map() })

/** 글 속 앱 링크의 이름. 아직 못 받았거나 모르는 것은 없다(주소 그대로 보인다) */
function useTitles(text: string): Map<string, string> {
  const { client, state } = useApp()
  const [titles, setTitles] = useState(new Map<string, string>())
  const links = useMemo(() => findAppLinks(text), [text])
  const key = links.join('\n')
  useEffect(() => {
    if (!links.length || state !== 'ready') return
    let live = true
    client.call<string[]>({ m: 'linkTitles', links }).then(
      (r) => live && setTitles(new Map(links.map((l, i) => [l, r[i] ?? '']))),
      () => undefined,
    )
    return () => void (live = false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, state, client])
  return titles
}

const Text = ({ v }: { v: string }) => <span>{splitAppLinks(v).map((p, i) => (i % 2 === 1 ? <AppLink key={i} href={p} nodes={[]} /> : <Plain key={i} v={p} />))}</span>

/** 그냥 글. 채팅이면 @이름을 강조하고 #이름은 눌러서 연다 */
function Plain({ v }: { v: string }) {
  const { open, tags } = useContext(LinkCtx)
  if (!tags || !(tags.names.length || tags.refs.length)) return <>{v}</>
  return (
    <>
      {splitTags(v, tags.names, tags.refs).map((p) =>
        p.ref ? (
          <button key={p.at} className="m-applink m-ref" onClick={() => open(p.ref!.link)}>
            {p.text}
          </button>
        ) : p.mention ? (
          <span key={p.at} className="m-mention">
            {p.text}
          </span>
        ) : (
          p.text
        ),
      )}
    </>
  )
}

function Inline({ nodes }: { nodes: MdInline[] }) {
  return (
    <>
      {nodes.map((n, i) => {
        if (n.t === 'text') return <Text key={i} v={n.v} />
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
  const { open, titles } = useContext(LinkCtx)
  // 글 없이 적힌 링크와 글도 주소 그대로인 링크는 이름으로 보인다
  const bare = !nodes.length || (nodes.length === 1 && nodes[0].t === 'text' && nodes[0].v === href)
  return (
    <button className="m-applink" title={href} onClick={() => open(href)}>
      {bare ? titles.get(href) || href : <Inline nodes={nodes} />}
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

export const Md = memo(function Md({ text, onLink, tags }: { text: string; onLink?(href: string): void; tags?: MdTags }) {
  const { go, fail } = useApp()
  const titles = useTitles(text)
  const open = onLink ?? ((href: string) => void (go(href) || fail(new Error(t('This link opens only on the PC.')))))
  return (
    <LinkCtx.Provider value={{ open, titles, tags }}>
      <div className="m-md">
        <Blocks blocks={parseMd(text)} />
      </div>
    </LinkCtx.Provider>
  )
})
