// 플러그인 묶음(폴더) 읽기: 설명서, 파일 목록, 해시. 서명 도구(scripts/plugin-sign.ts)도 쓰므로 가벼운 것만 불러온다.

import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AppError } from '../../shared/codes'
import { varRefs } from '../../shared/plugins'
import { MANIFEST_FILE, manifestSchema, type Manifest } from './manifest'

/** 묶음 하나의 한도 */
export const MAX_FILES = 2000
export const MAX_BYTES = 50 * 1024 * 1024
const MAX_DEPTH = 12

export function readManifest(dir: string): Manifest {
  let text: string
  try {
    const path = join(dir, MANIFEST_FILE)
    if (!lstatSync(path).isFile()) throw Object.assign(new Error('not a file'), { code: 'EISDIR' })
    text = readFileSync(path, 'utf8')
  } catch (e) {
    throw new AppError('PLUGIN-0001', { sysCode: (e as NodeJS.ErrnoException).code }, e)
  }
  if (text.length > 256 * 1024) throw new AppError('PLUGIN-0002', { reason: 'size' })
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new AppError('PLUGIN-0002', { reason: 'json' })
  }
  const r = manifestSchema.safeParse(raw)
  if (!r.success) throw new AppError('PLUGIN-0002', { issues: r.error.issues.slice(0, 5).map((i) => ({ path: i.path.join('.'), kind: i.code === 'custom' ? i.message : i.code })) })
  const m = r.data
  // 가리킨 파일이 묶음에 있어야 한다
  const named: [string, string | undefined][] = [
    ['panel.entry', m.panel?.entry],
    ['settings.entry', m.settings?.entry],
    ['app.entry', m.app?.entry],
    ['channelTab.entry', m.channelTab?.entry],
    ['projectTab.entry', m.projectTab?.entry],
    ['workPanel.entry', m.workPanel?.entry],
    ['main', m.main],
  ]
  for (const [path, rel] of named) {
    if (!rel) continue
    try {
      if (!lstatSync(join(dir, rel)).isFile()) throw new Error('not a file')
    } catch {
      throw new AppError('PLUGIN-0002', { issues: [{ path, kind: 'missing' }] })
    }
  }
  // 지침에는 비밀이 아닌 변수만(spec 8): AI가 그대로 읽는다
  if (m.ai?.instructions) {
    let guide = ''
    try {
      guide = readFileSync(join(dir, m.ai.instructions), 'utf8').slice(0, 200_000)
    } catch {
      // 지침 파일이 없으면 넣지 않는다(ai.ts)
    }
    for (const name of varRefs(guide)) {
      const v = m.vars?.[name]
      if (!v) throw new AppError('PLUGIN-0002', { issues: [{ path: 'ai.instructions', kind: 'unknownVar' }] })
      if (v.secret) throw new AppError('PLUGIN-0002', { issues: [{ path: 'ai.instructions', kind: 'secretVar' }] })
    }
  }
  return m
}

/** 묶음의 파일 목록. 링크는 받지 않고, 점으로 시작하는 이름(.git 등)은 건너뛴다 */
export function walk(dir: string): { rel: string; bytes: number }[] {
  const out: { rel: string; bytes: number }[] = []
  let total = 0
  const visit = (rel: string, depth: number) => {
    if (depth > MAX_DEPTH) throw new AppError('PLUGIN-0003', { reason: 'depth' })
    let names: string[]
    try {
      names = readdirSync(join(dir, rel)).sort()
    } catch (e) {
      throw new AppError('PLUGIN-0001', { sysCode: (e as NodeJS.ErrnoException).code }, e)
    }
    for (const name of names) {
      if (name.startsWith('.')) continue
      const r = rel ? `${rel}/${name}` : name
      const st = lstatSync(join(dir, r))
      if (st.isSymbolicLink()) throw new AppError('PLUGIN-0003', { reason: 'link' })
      if (st.isDirectory()) visit(r, depth + 1)
      else if (st.isFile()) {
        if (!/^[A-Za-z0-9._/-]{1,200}$/.test(r)) throw new AppError('PLUGIN-0003', { reason: 'name' })
        out.push({ rel: r, bytes: st.size })
        total += st.size
        if (out.length > MAX_FILES) throw new AppError('PLUGIN-0003', { reason: 'files', count: out.length })
        if (total > MAX_BYTES) throw new AppError('PLUGIN-0003', { reason: 'bytes', bytes: total })
      }
    }
  }
  visit('', 0)
  return out
}

/** 파일 이름과 내용의 해시. 같은 묶음이면 같은 값 */
export function hashFiles(dir: string, files: { rel: string }[]): string {
  return digestFiles(dir, files).hash
}

/** 묶음의 해시와 파일마다의 내용 해시 */
export function digestFiles(dir: string, files: { rel: string }[]): { hash: string; map: Map<string, string> } {
  const h = createHash('sha256')
  const map = new Map<string, string>()
  for (const f of files) {
    const d = createHash('sha256').update(readFileSync(join(dir, f.rel))).digest()
    h.update(f.rel + '\0')
    h.update(d)
    map.set(f.rel, d.toString('hex'))
  }
  return { hash: h.digest('hex'), map }
}

