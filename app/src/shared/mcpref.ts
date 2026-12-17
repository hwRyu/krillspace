// MCP 서버를 다른 PC에서도 알아보게 하는 일(업무 설정 내보내기·가져오기).
// 서버 ID는 PC마다 따로 만들어지므로, 파일에는 이름·주소·명령을 적고 가져올 때 이 PC의 서버와 맞춘다.
// 맞추는 순서: 기본 제공 서버의 ID → 주소(HTTP) → 명령과 인자(로컬) → 같은 종류의 같은 이름.

import type { AiConnectorRef } from './api'

/** 맞출 때 쓰는 이 PC의 서버(ConnectorInfo의 일부) */
export interface ConnectorLike {
  id: string
  name: string
  kind: 'stdio' | 'http'
  url?: string
  command?: string
  args?: string[]
  builtin?: string
}

/** 비밀일 수 있는 인자: --token 같은 이름 뒤의 값, 이름=값, 길고 무작위로 보이는 글 */
const SECRET_FLAG = /^--?[\w-]*(token|key|secret|password|passwd|pass|auth|credential)[\w-]*$/i
const looksSecret = (a: string) => /^[\w-]*(token|key|secret|password|pass|auth)[\w-]*=/i.test(a) || /^[A-Za-z0-9_\-+/]{24,}={0,2}$/.test(a)
/** 파일에 넣을 인자: 비밀일 수 있는 것은 뺀다(맞출 때도 같은 규칙으로 뺀 것끼리 견준다) */
export function safeArgs(args: string[] | undefined): string[] {
  const out: string[] = []
  let skip = false
  for (const a of args ?? []) {
    if (skip) {
      skip = false
      continue
    }
    if (SECRET_FLAG.test(a)) {
      skip = !a.includes('=')
      continue
    }
    if (!looksSecret(a)) out.push(a)
  }
  return out
}
/** 파일에 넣을 주소: 로그인 정보와 물음표 뒤(키가 들어 있기도 하다)는 뺀다 */
export function safeUrl(u: string): string {
  try {
    const x = new URL(u)
    return `${x.protocol}//${x.host}${x.pathname}`
  } catch {
    return u.split(/[?#]/)[0]!.slice(0, 2000)
  }
}

/** 이 PC의 서버를 파일에 적을 모양으로(키·헤더·환경 변수 값과 비밀일 수 있는 인자는 넣지 않는다) */
export function connectorRef(c: ConnectorLike): AiConnectorRef {
  const args = safeArgs(c.args)
  return {
    name: c.name.slice(0, 80) || 'MCP',
    kind: c.kind,
    ...(c.builtin ? { builtin: c.builtin.slice(0, 40) } : {}),
    ...(c.kind === 'http' && c.url ? { url: safeUrl(c.url) } : {}),
    ...(c.kind === 'stdio' && c.command ? { command: c.command.slice(0, 1000), ...(args.length ? { args: args.slice(0, 64).map((x) => x.slice(0, 1000)) } : {}) } : {}),
  }
}

const normUrl = (u: string) => {
  try {
    const x = new URL(u)
    return `${x.protocol}//${x.host.toLowerCase()}${x.pathname.replace(/\/+$/, '')}`
  } catch {
    return u.trim().split(/[?#]/)[0]!.replace(/\/+$/, '')
  }
}
const normCmd = (c: string) => c.trim().split(/[\\/]/).pop()!.replace(/\.(exe|cmd|bat)$/i, '').toLowerCase()

/** 파일의 서버와 같은 이 PC의 서버(없으면 undefined) */
export function matchConnector(ref: AiConnectorRef, list: ConnectorLike[]): ConnectorLike | undefined {
  if (ref.builtin) {
    const b = list.find((c) => c.builtin === ref.builtin)
    if (b) return b
  }
  if (ref.kind === 'http' && ref.url) {
    const u = normUrl(ref.url)
    const hit = list.find((c) => c.kind === 'http' && c.url && normUrl(c.url) === u)
    if (hit) return hit
  }
  if (ref.kind === 'stdio' && ref.command) {
    const cmd = normCmd(ref.command)
    const args = safeArgs(ref.args).join('\u0000')
    const hit = list.find((c) => c.kind === 'stdio' && c.command && normCmd(c.command) === cmd && safeArgs(c.args).join('\u0000') === args)
    if (hit) return hit
  }
  const name = ref.name.trim().toLowerCase()
  return list.find((c) => c.kind === ref.kind && c.name.trim().toLowerCase() === name)
}

/** 파일의 서버들을 이 PC의 서버 ID와, 찾지 못한 것으로 나눈다 */
export function resolveConnectors(refs: AiConnectorRef[], list: ConnectorLike[]): { ids: string[]; missing: AiConnectorRef[] } {
  const ids: string[] = []
  const missing: AiConnectorRef[] = []
  for (const r of refs) {
    const hit = matchConnector(r, list)
    if (hit) {
      if (!ids.includes(hit.id)) ids.push(hit.id)
    } else if (!missing.some((m) => m.name === r.name && m.kind === r.kind)) missing.push(r)
  }
  return { ids, missing }
}
