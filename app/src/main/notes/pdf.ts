// 노트를 PDF로 내보내기. 마크다운을 편집기와 같은 파서(@lezer/markdown, GFM)로 읽어 HTML로 만들고,
// 스크립트를 끈 숨은 창에서 그려 printToPDF로 뽑는다.
// HTML은 글자를 모두 이스케이프해서 만든다(노트 안의 HTML 태그는 글자로 보임). 그림은 노트 폴더 안의 것과 링크한 파일만 data: 주소로 넣고,
// 바깥 주소(http 등)는 불러오지 않는다(CSP default-src 'none'; img-src data:).

import { writeFileSync } from 'node:fs'
import { GFM, parser } from '@lezer/markdown'
import type { SyntaxNode } from '@lezer/common'
import { AppError } from '../../shared/codes'

const md = parser.configure(GFM)

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// 문단 안의 줄바꿈은 그대로 두되(편집기에서 보이는 대로), 목록·인용의 이어진 줄 앞 들여쓰기와 인용 표시 뒤 빈칸은 뺀다
const gap = (s: string): string => esc(s.replace(/\n[ \t]+/g, '\n'))

const MARKS = new Set(['HeaderMark', 'EmphasisMark', 'StrikethroughMark', 'CodeMark', 'LinkMark', 'QuoteMark', 'ListMark', 'TaskMarker', 'TableDelimiter', 'LinkTitle', 'LinkLabel'])

export interface PdfImages {
  /** 그림 주소를 data: 주소로. 넣을 수 없으면 undefined(대신 이름을 글로 보임) */
  image(src: string): string | undefined
}

function children(n: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = []
  for (let c = n.firstChild; c; c = c.nextSibling) out.push(c)
  return out
}

/** 노트 본문을 HTML 문서 한 장으로 */
export function noteHtml(title: string, text: string, imgs: PdfImages): { html: string; images: number } {
  const tree = md.parse(text)
  let images = 0
  const slice = (n: { from: number; to: number }) => text.slice(n.from, n.to)

  /** from~to 사이의 글: 자식 노드는 그 모양대로, 사이의 글은 이스케이프 */
  const inline = (n: SyntaxNode, from = n.from, to = n.to): string => {
    let out = ''
    let at = from
    for (const c of children(n)) {
      if (c.to <= from || c.from >= to) continue
      if (c.from > at) out += gap(text.slice(at, c.from))
      out += inlineNode(c)
      at = c.to
    }
    if (at < to) out += gap(text.slice(at, to))
    return out
  }

  const inlineNode = (n: SyntaxNode): string => {
    if (MARKS.has(n.name)) return ''
    switch (n.name) {
      case 'Emphasis':
        return `<em>${inline(n)}</em>`
      case 'StrongEmphasis':
        return `<strong>${inline(n)}</strong>`
      case 'Strikethrough':
        return `<del>${inline(n)}</del>`
      case 'InlineCode':
        return `<code>${inline(n)}</code>`
      case 'HardBreak':
        return '<br>'
      case 'Escape':
        return esc(slice(n).slice(1))
      case 'Entity':
        return /^&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});$/i.test(slice(n)) ? slice(n) : esc(slice(n))
      case 'URL':
      case 'Autolink': {
        const url = slice(n).replace(/^<(.*)>$/, '$1')
        return /^https?:\/\//i.test(url) ? `<a href="${esc(url)}">${esc(url)}</a>` : esc(url)
      }
      case 'Link': {
        const marks = children(n).filter((c) => c.name === 'LinkMark')
        const label = marks.length >= 2 ? inline(n, marks[0].to, marks[1].from) : esc(slice(n))
        const url = n.getChild('URL')
        const href = url ? slice(url).replace(/^<(.*)>$/, '$1') : ''
        return /^https?:\/\//i.test(href) ? `<a href="${esc(href)}">${label}</a>` : `<span class="link">${label}</span>`
      }
      case 'Image': {
        const marks = children(n).filter((c) => c.name === 'LinkMark')
        const alt = marks.length >= 2 ? text.slice(marks[0].to, marks[1].from) : ''
        const url = n.getChild('URL')
        const data = url ? imgs.image(slice(url).replace(/^<(.*)>$/, '$1')) : undefined
        if (!data) return `<span class="img-missing">[${esc(alt || 'image')}]</span>`
        images++
        return `<img src="${esc(data)}" alt="${esc(alt)}">`
      }
      case 'Comment':
      case 'ProcessingInstruction':
        return ''
      default:
        // HTML 태그 등: 글자 그대로
        return children(n).length ? inline(n) : esc(slice(n))
    }
  }

  const tableRow = (row: SyntaxNode, tag: 'th' | 'td', aligns: string[]): string => {
    const cells = children(row).filter((c) => c.name === 'TableCell')
    return `<tr>${cells.map((c, i) => `<${tag}${aligns[i] ? ` style="text-align:${aligns[i]}"` : ''}>${inline(c)}</${tag}>`).join('')}</tr>`
  }

  const block = (n: SyntaxNode): string => {
    const h = /^(?:ATX|Setext)Heading(\d)$/.exec(n.name)
    if (h) return `<h${h[1]}>${inline(n).trim()}</h${h[1]}>`
    switch (n.name) {
      case 'Paragraph':
        return `<p>${inline(n)}</p>`
      case 'BulletList':
        return `<ul>${children(n).map(block).join('')}</ul>`
      case 'OrderedList': {
        const first = n.firstChild?.getChild('ListMark')
        const start = first ? parseInt(slice(first), 10) : 1
        return `<ol${start > 1 ? ` start="${start}"` : ''}>${children(n).map(block).join('')}</ol>`
      }
      case 'ListItem': {
        const task = n.getChild('Task')
        if (task) {
          const marker = task.getChild('TaskMarker')
          const done = marker ? /x/i.test(slice(marker)) : false
          const rest = children(n).filter((c) => c.name !== 'ListMark' && c.name !== 'Task')
          return `<li class="task"><span class="box">${done ? '☑' : '☐'}</span> ${inline(task, marker ? marker.to : task.from)}${rest.map(block).join('')}</li>`
        }
        return `<li>${children(n)
          .filter((c) => c.name !== 'ListMark')
          .map(block)
          .join('')}</li>`
      }
      case 'Blockquote':
        return `<blockquote>${children(n)
          .filter((c) => c.name !== 'QuoteMark')
          .map(block)
          .join('')}</blockquote>`
      case 'FencedCode': {
        const code = n.getChild('CodeText')
        return `<pre><code>${code ? esc(slice(code)) : ''}</code></pre>`
      }
      case 'CodeBlock':
        return `<pre><code>${esc(
          slice(n)
            .split('\n')
            .map((l) => l.replace(/^( {4}|\t)/, ''))
            .join('\n'),
        )}</code></pre>`
      case 'HorizontalRule':
        return '<hr>'
      case 'Table': {
        const delim = children(n).find((c) => c.name === 'TableDelimiter')
        const aligns = delim
          ? slice(delim)
              .replace(/^\s*\|/, '')
              .replace(/\|\s*$/, '')
              .split('|')
              .map((c) => {
                const s = c.trim()
                return s.startsWith(':') && s.endsWith(':') ? 'center' : s.endsWith(':') ? 'right' : s.startsWith(':') ? 'left' : ''
              })
          : []
        const head = n.getChild('TableHeader')
        const rows = children(n).filter((c) => c.name === 'TableRow')
        return `<table>${head ? `<thead>${tableRow(head, 'th', aligns)}</thead>` : ''}<tbody>${rows.map((r) => tableRow(r, 'td', aligns)).join('')}</tbody></table>`
      }
      case 'LinkReference':
      case 'CommentBlock':
      case 'ProcessingInstructionBlock':
        return ''
      case 'HTMLBlock':
        return `<p>${esc(slice(n))}</p>`
      default:
        return MARKS.has(n.name) ? '' : `<p>${inline(n)}</p>`
    }
  }

  // 본문이 제목으로 시작하지 않으면 노트 제목을 맨 위에 둔다. 첫 줄이 제목과 같은 글이면 그 줄을 제목으로 그린다
  const first = tree.topNode.firstChild
  const sameTitle = !!first && first.name === 'Paragraph' && slice(first).trim().normalize('NFC') === title.trim().normalize('NFC')
  const head = first && /Heading1$/.test(first.name) ? '' : `<h1>${esc(title)}</h1>\n`
  const body = children(tree.topNode)
    .filter((n) => !(sameTitle && n.from === first!.from))
    .map(block)
    .join('\n')
  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${esc(title)}</title>
<style>${PDF_CSS}</style></head>
<body>${head}${body}</body></html>`
  return { html, images }
}

const PDF_CSS = `
body { font-family: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", "Segoe UI", system-ui, sans-serif; font-size: 11pt; line-height: 1.6; color: #1d1d1f; }
h1, h2, h3, h4, h5, h6 { line-height: 1.3; margin: 1.2em 0 0.5em; page-break-after: avoid; }
h1 { font-size: 20pt; } h2 { font-size: 16pt; } h3 { font-size: 13pt; }
p { margin: 0.5em 0; white-space: pre-wrap; }
li > p { margin: 0; }
ul, ol { padding-left: 1.6em; }
li.task { list-style: none; margin-left: -1.3em; }
.box { display: inline-block; width: 1.2em; }
code { font-family: "SF Mono", Menlo, Consolas, monospace; font-size: 0.92em; background: #f2f2f4; padding: 0.1em 0.3em; border-radius: 3px; }
pre { background: #f5f5f7; padding: 10px 12px; border-radius: 6px; white-space: pre-wrap; word-break: break-word; page-break-inside: avoid; }
pre code { background: none; padding: 0; }
blockquote { margin: 0.6em 0; padding: 0 0 0 12px; border-left: 3px solid #d0d0d6; color: #555; }
table { border-collapse: collapse; margin: 0.6em 0; page-break-inside: avoid; }
th, td { border: 1px solid #d0d0d6; padding: 4px 8px; }
th { background: #f5f5f7; }
img { max-width: 100%; }
hr { border: 0; border-top: 1px solid #d0d0d6; margin: 1.2em 0; }
a, .link { color: #0a5bd3; text-decoration: none; }
.img-missing { color: #888; }
`

/** 뽑은 PDF를 고른 자리에 쓴다. 못 쓰면 NOTE-0016(write) */
export function savePdf(path: string, data: Uint8Array): void {
  try {
    writeFileSync(path, data)
  } catch (e) {
    throw new AppError('NOTE-0016', { reason: 'write' }, e)
  }
}

const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp' }
/** PDF에 넣는 그림 한 장의 한도 */
export const MAX_PDF_IMAGE = 20 * 1024 * 1024

/** 그림 파일의 data: 주소. 그림 종류가 아니거나 너무 크면 undefined */
export function imageData(name: string, bytes: Uint8Array): string | undefined {
  const mime = IMAGE_MIME[name.split('.').pop()?.toLowerCase() ?? '']
  if (!mime || bytes.length > MAX_PDF_IMAGE) return undefined
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
}
