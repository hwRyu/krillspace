// 클라우드 파일 검색: plugin.json에 files를 밝힌 플러그인(Google Drive, OneDrive)의 검색 명령을 통합 검색의 제공자로 붙인다.
// 화면의 검색(Cmd/Ctrl+K)에서만 쓰고, AI는 플러그인의 명령을 직접 부른다(그쪽이 승인·믿음 규칙을 그대로 탄다).
// 플러그인이 준 값은 믿지 않으므로 모양과 길이를 확인하고, 링크는 https만 받는다. 로그에는 플러그인 ID·수·코드만 남긴다(검색어·파일 이름은 남기지 않음).

import { z } from 'zod'
import type { SearchHit } from '../../shared/api'
import { AppError } from '../../shared/codes'
import type { PluginInfo } from '../../shared/plugins'
import type { CommandRegistry } from '../core/commands'
import type { ModuleLogger } from '../core/log'
import type { SearchProvider } from '../core/search'

/** 이보다 짧은 검색어로는 묻지 않는다(바깥 서비스에 글자마다 묻지 않게) */
export const MIN_QUERY = 3
/** 한 출처를 기다리는 시간. 넘으면 그 출처는 빼고 보여 준다 */
export const WAIT_MS = 2500
/** 한 출처에서 받는 수 */
export const PER_SOURCE = 8
/** 로컬 결과보다 아래에 오도록 낮은 점수 */
const SCORE = 0.15

const fileShape = z.object({
  id: z.string().min(1).max(1024),
  name: z.string().min(1).max(1000).transform((s) => s.slice(0, 300)),
  link: z.string().max(2000).regex(/^https:\/\//i),
  modified: z.string().max(40).optional(),
  kind: z.string().max(100).optional(),
})
const reply = z.object({ files: z.array(z.unknown()).max(200) })

export interface CloudFilesDeps {
  plugins(): PluginInfo[]
  commands: CommandRegistry
  log: ModuleLogger
}

export class CloudFiles implements SearchProvider {
  readonly id = 'cloud'
  constructor(private readonly d: CloudFilesDeps) {}

  async search(query: string, limit: number, source?: string): Promise<SearchHit[]> {
    if (source === 'ai' || query.trim().length < MIN_QUERY) return []
    const sources = this.d.plugins().filter((p) => p.active && p.files)
    const parts = await Promise.all(sources.map((p) => this.one(p, query, Math.min(limit, PER_SOURCE))))
    return parts.flat()
  }

  private async one(p: PluginInfo, query: string, limit: number): Promise<SearchHit[]> {
    let timer: NodeJS.Timeout | undefined
    try {
      const got = await Promise.race([
        this.d.commands.execute(p.files!.search, { query, limit }, { opId: 'search', source: 'internal' }),
        new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new AppError('PLUGIN-0041', { plugin: p.id, ms: WAIT_MS })), WAIT_MS))),
      ])
      const r = reply.safeParse(got)
      if (!r.success) throw new AppError('PLUGIN-0042', { plugin: p.id, issues: r.error.issues.length })
      const out: SearchHit[] = []
      let bad = 0
      for (const raw of r.data.files) {
        const f = fileShape.safeParse(raw)
        if (!f.success) {
          bad++
          continue
        }
        if (out.length >= limit) break
        const when = f.data.modified && !Number.isNaN(Date.parse(f.data.modified)) ? new Date(f.data.modified).toISOString().slice(0, 10) : ''
        out.push({ provider: 'cloud', link: f.data.link, title: f.data.name, subtitle: [p.name, when].filter(Boolean).join(' · '), score: SCORE })
      }
      if (bad) this.d.log.warn('search.cloud.failed', { code: 'PLUGIN-0042', plugin: p.id, bad })
      return out
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('PLUGIN-0042', { plugin: p.id }, e)
      // 로그인 전, 파일 검색을 켜지 않음 같은 것은 조용히 뺀다. 그 밖에는 경고로 남긴다
      this.d.log.warn('search.cloud.failed', { code: err.code, plugin: p.id })
      return []
    } finally {
      clearTimeout(timer)
    }
  }
}
