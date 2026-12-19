// 채팅 글의 태그(@사람, #채널·공유 노트): 입력 칸에 띄울 후보와, 보낸 글에서 강조할 곳. PC 화면과 폰 웹 앱이 함께 쓴다.
import type { ChannelInfo, ChatGroup, ChatRef, MemberInfo, WsNoteInfo } from './api'
import { t } from './i18n'
import { findMentions } from './mentions'

export interface MentionCand {
  name: string
  hint: string
  /** 고르면 넣을 글자. 없으면 기호와 이름 */
  insert?: string
}

/** 화면에 적는 채널 이름: 공개 채널은 # 이름, 비공개 채널은 🔒 이름, DM은 상대의 이름 */
export function channelTitle(c: Pick<ChannelInfo, 'kind' | 'name'>): string {
  return c.kind === 'dm' ? c.name || t('(former member)') : `${c.kind === 'private' ? '🔒' : '#'} ${c.name || t('(loading name)')}`
}

/** #으로 고르는 것: 채널이 먼저, 공유 노트가 뒤 */
export function refCands(channels: Pick<ChannelInfo, 'kind' | 'name'>[], notes: Pick<WsNoteInfo, 'title'>[]): MentionCand[] {
  const seen = new Set<string>()
  const out: MentionCand[] = []
  const add = (name: string, hint: string) => {
    const key = name.toLowerCase()
    if (!name || seen.has(key)) return
    seen.add(key)
    out.push({ name, hint })
  }
  // 비공개 채널과 DM은 #으로 가리키지 않는다(가리키면 그 대화가 있다는 것이 글을 읽는 모두에게 드러난다)
  for (const c of channels) if (c.kind === 'public') add(c.name, t('Channel'))
  for (const n of notes) add(n.title, t('Shared note'))
  return out
}

export function mentionCands(members: Pick<MemberInfo, 'name' | 'role' | 'me'>[], groups: Pick<ChatGroup, 'name' | 'members'>[]): MentionCand[] {
  const seen = new Set<string>()
  const out: MentionCand[] = []
  const add = (name: string, hint: string) => {
    const key = name.toLowerCase()
    if (!name || seen.has(key)) return
    seen.add(key)
    out.push({ name, hint })
  }
  for (const m of members) add(m.name, m.me ? t('Me') : m.role === 'readonly' ? t('Read-only') : t('Member'))
  for (const g of groups) add(g.name, t('Group · {count} people', { count: g.members.length }))
  add('channel', t('Everyone in this channel'))
  add('here', t('People with the app open now'))
  return out
}

const WORD_BEFORE = /[\p{L}\p{N}_.]/u

export type Sigil = '@' | '#' | ':'

/**
 * 커서 바로 앞이 쓰는 중인 @이름, #이름, :이모지이름이면 그 기호와 자리와 글자.
 * 기호 앞이 글자이면(메일 주소, 10:30, 주소의 #) 후보를 내지 않는다. 이모지는 두 글자부터 찾는다
 */
export function triggerQuery(text: string, caret: number): { sigil: Sigil; from: number; query: string } | null {
  const before = text.slice(0, caret)
  const found = (['@', '#', ':'] as Sigil[]).map((sigil) => ({ sigil, from: before.lastIndexOf(sigil) })).sort((a, b) => b.from - a.from)
  for (const { sigil, from } of found) {
    if (from < 0) return null
    if (from > 0 && WORD_BEFORE.test(before[from - 1])) continue
    const query = before.slice(from + 1)
    if (query.length > 40 || query.includes('\n')) continue
    if (sigil === ':' ? !/^[\p{L}\p{N}_+-]{2,}$/u.test(query) : query.includes(sigil)) continue
    return { sigil, from, query }
  }
  return null
}

export function filterCands(cands: MentionCand[], query: string): MentionCand[] {
  const q = query.toLowerCase()
  const starts = cands.filter((c) => c.name.toLowerCase().startsWith(q))
  // 이름을 다 쓰고 글을 이어 쓰는 중이면 후보를 내지 않는다
  if (q.includes(' ') && starts.length === 0) return []
  const rest = q ? cands.filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q)) : []
  return [...starts, ...rest].slice(0, 8)
}

/** 글을 조각으로: 그냥 글, @이름(mention), #이름(ref) */
export type TagPart = { text: string; at: number; mention?: true; ref?: ChatRef }

/** 보낸 글에서 강조할 @이름(names)과 누를 수 있는 #이름(refs)을 찾아 나눈다. 이름 하나에 대상 하나(먼저 나온 것) */
export function splitTags(text: string, names: string[], refs: ChatRef[]): TagPart[] {
  const refNames: string[] = []
  const refOf: ChatRef[] = []
  for (const r of refs)
    for (const n of r.names)
      if (!refNames.some((x) => x.toLowerCase() === n.toLowerCase())) {
        refNames.push(n)
        refOf.push(r)
      }
  const spans = [
    ...(names.length ? findMentions(text, names) : []).map((sp) => ({ ...sp, ref: undefined as ChatRef | undefined })),
    ...(refNames.length ? findMentions(text, refNames, '#') : []).map((sp) => ({ ...sp, ref: refOf[sp.index] as ChatRef | undefined })),
  ].sort((a, b) => a.from - b.from)
  const out: TagPart[] = []
  let at = 0
  for (const sp of spans) {
    if (sp.from < at) continue
    if (sp.from > at) out.push({ text: text.slice(at, sp.from), at })
    out.push({ text: text.slice(sp.from, sp.to), at: sp.from, ...(sp.ref ? { ref: sp.ref } : { mention: true as const }) })
    at = sp.to
  }
  if (at < text.length) out.push({ text: text.slice(at), at })
  return out
}

/** # 고르기에서 찾은 것의 종류 이름 */
export function hitKind(provider: string): string {
  const names: Record<string, string> = {
    note: t('Note'),
    wsnote: t('Shared note'),
    file: t('File'),
    filetext: t('In file'),
    attachment: t('Attachment'),
    chat: t('Message'),
    cloud: t('Cloud file'),
    plugin: t('Plugin'),
  }
  return names[provider] ?? provider
}
