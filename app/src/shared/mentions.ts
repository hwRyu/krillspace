// 글 속의 멘션(@이름). 보내는 쪽(메인)이 글을 풀어 누구를 멘션했는지 변경에 적고, 화면은 같은 규칙으로 강조할 곳을 찾는다.
//
// 규칙
//   - @ 앞이 글자·숫자·밑줄·마침표가 아니어야 한다(메일 주소의 @는 멘션이 아니다).
//   - @ 바로 뒤가 후보 이름으로 시작하면 멘션이다. 후보가 여럿 맞으면 가장 긴 이름을 고른다.
//     이름 뒤에 글자가 이어져도 된다("@홍길동님").
//   - 영문은 대소문자를 가리지 않는다.
// 후보: 멤버 이름, 그룹 이름, 채널의 모두(@channel @everyone @채널 @모두), 지금 켜 둔 사람(@here @여기).
// 채널 링크(#채널이름)도 같은 규칙으로 찾는다. 주소의 #(https://…/a#b)처럼 앞이 글자인 것은 채널이 아니다.

export const ALL_ALIASES = ['channel', 'everyone', '채널', '모두'] // i18n-ok: 사용자가 적는 예약어(언어와 상관없이 모두 받는다)
export const HERE_ALIASES = ['here', '여기'] // i18n-ok: 사용자가 적는 예약어

export interface MentionSpan {
  /** @의 위치와 이름 끝 */
  from: number
  to: number
  /** 후보 목록에서의 위치 */
  index: number
}

const WORD_BEFORE = /[\p{L}\p{N}_.]/u

/** names 가운데 글에서 멘션된 곳. 겹치지 않게 앞에서부터. sigil은 이름 앞의 글자(@는 멘션, #은 채널) */
export function findMentions(text: string, names: string[], sigil = '@'): MentionSpan[] {
  const cands = names
    .map((n, index) => ({ lower: n.normalize('NFC').toLowerCase(), len: n.normalize('NFC').length, index }))
    .filter((c) => c.len > 0)
    .sort((a, b) => b.len - a.len)
  const out: MentionSpan[] = []
  if (cands.length === 0) return out
  for (let i = text.indexOf(sigil); i >= 0; i = text.indexOf(sigil, i + 1)) {
    if (i > 0 && WORD_BEFORE.test(text[i - 1])) continue
    for (const c of cands) {
      if (text.substr(i + 1, c.len).toLowerCase() !== c.lower) continue
      out.push({ from: i, to: i + 1 + c.len, index: c.index })
      i += c.len
      break
    }
  }
  return out
}

export interface MentionTargets {
  /** user는 사용자 ID(hex) */
  members: { user: string; name: string }[]
  groups: { id: string; name: string; users: string[] }[]
}

export interface ParsedMentions {
  users: string[]
  groups: string[]
  all?: 'ch' | 'here'
}

/** 글의 @이름을 풀어 멘션한 사용자와 그룹을 찾는다. 그룹을 멘션하면 그 멤버도 users에 든다. 이름이 같은 멤버는 모두 든다. */
export function parseMentions(text: string, t: MentionTargets): ParsedMentions {
  type Cand = { name: string; users?: string[]; group?: string; all?: 'ch' | 'here' }
  const byName = new Map<string, Cand>()
  const add = (c: Cand) => {
    const key = c.name.normalize('NFC').toLowerCase()
    if (!key) return
    const had = byName.get(key)
    // 같은 이름: 멤버끼리는 합치고, 종류가 다르면 먼저 넣은 것(예약어, 그룹, 멤버 순)이 남는다
    if (had) {
      if (had.users && c.users && !had.group && !c.group) had.users.push(...c.users)
      return
    }
    byName.set(key, { ...c, users: c.users && [...c.users] })
  }
  for (const a of ALL_ALIASES) add({ name: a, all: 'ch' })
  for (const a of HERE_ALIASES) add({ name: a, all: 'here' })
  for (const g of t.groups) add({ name: g.name, group: g.id, users: g.users })
  for (const m of t.members) add({ name: m.name, users: [m.user] })
  const cands = [...byName.values()]
  const users = new Set<string>()
  const groups = new Set<string>()
  let all: 'ch' | 'here' | undefined
  for (const s of findMentions(
    text,
    cands.map((c) => c.name),
  )) {
    const c = cands[s.index]
    for (const u of c.users ?? []) users.add(u)
    if (c.group) groups.add(c.group)
    if (c.all === 'ch' || (c.all === 'here' && all !== 'ch')) all = c.all
  }
  return { users: [...users], groups: [...groups], all }
}

/**
 * 글의 #이름이 가리키는 것. targets는 채널을 먼저, 공유 노트를 뒤에 둔다(이름이 같으면 앞의 것이 이긴다).
 * 글에 나온 순서대로, 겹치지 않게 돌려준다
 */
export function parseRefs<T extends { name: string }>(text: string, targets: T[]): T[] {
  const named = targets.filter((c) => c.name)
  const out: T[] = []
  for (const s of findMentions(
    text,
    named.map((c) => c.name),
    '#',
  )) {
    if (!out.includes(named[s.index])) out.push(named[s.index])
  }
  return out
}
