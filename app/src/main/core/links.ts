// 링크: 노트, 파일, 메시지, 스레드, 터미널 세션에 고유 주소를 준다. 어디서든 서로를 참조하고 역참조한다.
// 주소 형식: krillspace://<종류>/<ID>

import { AppError } from '../../shared/codes'
import { LINK_SCHEME, type LinkTarget } from '../../shared/api'

export interface LinkType {
  /** 예: note */
  type: string
  resolve(id: string): { exists: boolean; title: string }
}

const LINK_RE = new RegExp(`${LINK_SCHEME}://([a-z][a-z0-9-]*)/([A-Za-z0-9_~-]+)`, 'g')

export function makeLink(type: string, id: string): string {
  return `${LINK_SCHEME}://${type}/${id}`
}

export function parseLink(link: string): { type: string; id: string } {
  const m = new RegExp(`^${LINK_RE.source}$`).exec(link)
  if (!m) throw new AppError('CORE-0010', { peerText: link.slice(0, 80) })
  return { type: m[1], id: m[2] }
}

/** 글 안의 krillspace:// 주소를 모두 찾는다. */
export function findLinks(text: string): string[] {
  return [...new Set([...text.matchAll(LINK_RE)].map((m) => m[0]))]
}

export class LinkRegistry {
  private readonly types = new Map<string, LinkType>()
  /** 출처 주소 → 그 글이 가리키는 주소들 */
  private readonly outgoing = new Map<string, Set<string>>()
  /** 대상 주소 → 그것을 가리키는 출처 주소들 */
  private readonly incoming = new Map<string, Set<string>>()

  registerType(t: LinkType): void {
    this.types.set(t.type, t)
  }

  resolve(link: string): LinkTarget {
    const { type, id } = parseLink(link)
    const t = this.types.get(type)
    if (!t) throw new AppError('CORE-0009', { linkType: type })
    return { link, type, id, ...t.resolve(id) }
  }

  /** 출처 글의 내용이 바뀔 때 부른다. 그 글이 가리키는 링크 목록을 바꿔 넣는다. */
  setSource(source: string, text: string | null): void {
    for (const target of this.outgoing.get(source) ?? []) this.incoming.get(target)?.delete(source)
    this.outgoing.delete(source)
    if (text === null) return
    const targets = new Set(findLinks(text))
    targets.delete(source)
    if (!targets.size) return
    this.outgoing.set(source, targets)
    for (const t of targets) {
      let set = this.incoming.get(t)
      if (!set) this.incoming.set(t, (set = new Set()))
      set.add(source)
    }
  }

  clear(): void {
    this.outgoing.clear()
    this.incoming.clear()
  }

  /** 이 주소를 가리키는 글들 */
  backlinks(link: string): LinkTarget[] {
    parseLink(link)
    return [...(this.incoming.get(link) ?? [])].map((s) => this.resolve(s))
  }
}
