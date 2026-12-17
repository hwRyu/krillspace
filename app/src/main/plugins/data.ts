// 플러그인이 내놓는 데이터(plugin.json의 data): 플러그인이 자기 데이터를 찾고 읽는 명령을 밝히고, 누구에게 허용할지 정한다.
// - 앱(app: true): 통합 검색의 제공자로 붙는다. 그래서 작업 탭의 @, 노트의 링크 넣기, 빠른 찾기에 함께 나온다.
//   결과의 링크는 krillspace://plugin/<플러그인>/<이름>/<id>이고, 화면에서 누르면 읽는 명령으로 내용을 받아 보여 준다(open).
//   AI에게는 이 검색 결과를 주지 않는다: AI는 그 플러그인의 명령을 직접 부른다(그쪽이 승인·믿음 규칙을 그대로 탄다).
//   작업 탭에서 붙인 것은 결과의 read(도구 이름과 id)로 AI에게 어느 도구로 읽을지 알려 준다.
// - 다른 플러그인(plugins: 'all' 또는 ID들): 읽는 쪽이 data:<내놓는 플러그인 ID> 권한을 허락받았을 때만 krillspace.data.*로 찾고 읽는다.
//   내놓는 쪽이 허용하지 않았거나 읽는 쪽에 권한이 없으면 PLUGIN-0044.
// 플러그인이 준 값은 믿지 않으므로 모양과 길이를 확인하고, 링크는 https만 받는다. 로그에는 플러그인 ID·수·코드만 남긴다(검색어·제목·내용은 남기지 않음).

import { z } from 'zod'
import type { SearchHit } from '../../shared/api'
import { AppError } from '../../shared/codes'
import { parsePluginDataLink, pluginDataLink, type PluginDataDoc, type PluginDataItem, type PluginDataSource, type PluginInfo } from '../../shared/plugins'
import type { CommandRegistry } from '../core/commands'
import type { ModuleLogger } from '../core/log'
import type { SearchProvider } from '../core/search'

/** 이보다 짧은 검색어로는 묻지 않는다(통합 검색에서. 글자마다 플러그인을 부르지 않게) */
export const MIN_QUERY = 2
/** 한 출처를 기다리는 시간. 넘으면 통합 검색에서는 그 출처를 빼고, 직접 부른 것은 PLUGIN-0041 */
export const WAIT_MS = 2500
/** 통합 검색에서 한 출처에서 받는 수 */
export const PER_SOURCE = 8
/** 한 번에 받는 가장 많은 수 */
export const MAX_ITEMS = 50
/** 읽은 내용의 글자 수 한도(넘으면 자른다) */
export const MAX_TEXT = 200_000
/** 파일보다는 위, 노트·채팅보다는 아래에 오는 점수 */
const SCORE = 0.2

const clean = (max: number) =>
  z
    .string()
    .min(1)
    .max(4000)
    .transform((s) => s.replace(/\p{Cc}+/gu, ' ').trim().slice(0, max))
    .refine((s) => s.length > 0)
const itemShape = z.object({
  // id는 링크에 들어간다: 제어 글자와 공백은 받지 않는다
  id: z.string().min(1).max(200).regex(/^[^\p{Cc}\s]+$/u),
  title: clean(300),
  detail: clean(300).optional(),
  link: z.string().max(2000).regex(/^https:\/\//i).optional(),
})
const searchReply = z.object({ items: z.array(z.unknown()).max(500) })
const readReply = z.object({
  title: clean(300).optional(),
  text: z.string().max(2_000_000),
  link: z.string().max(2000).regex(/^https:\/\//i).optional(),
})

export interface PluginDataDeps {
  plugins(): PluginInfo[]
  commands: CommandRegistry
  log: ModuleLogger
  waitMs?: number
}

/** 데이터를 읽으려는 플러그인 */
export interface DataConsumer {
  id: string
  granted: readonly string[]
}

/** 읽는 플러그인에게 보여 주는 출처 하나 */
export interface DataSourceView {
  plugin: string
  pluginName: string
  name: string
  title: string
  /** 내용을 읽을 수 있는가(읽는 명령이 있는가) */
  canRead: boolean
}

export class PluginData implements SearchProvider {
  readonly id = 'plugin'
  constructor(private readonly d: PluginDataDeps) {}

  // ---- 앱(통합 검색) ----

  async search(query: string, limit: number, source?: string): Promise<SearchHit[]> {
    if (source === 'ai' || query.trim().length < MIN_QUERY) return []
    const jobs: Promise<SearchHit[]>[] = []
    for (const p of this.d.plugins()) {
      if (!p.active) continue
      for (const s of p.data ?? []) {
        if (!s.app) continue
        jobs.push(
          this.items(p, s, query, Math.min(limit, PER_SOURCE)).then(
            (items) =>
              items.map((x) => ({
                provider: 'plugin',
                link: pluginDataLink(p.id, s.name, x.id),
                title: x.title,
                subtitle: [p.name, s.title].join(' · '),
                ...(x.detail ? { snippet: x.detail } : {}),
                score: SCORE,
                // 도구 이름은 명령 ID의 점을 밑줄로 바꾼 것(mcp/server.ts의 toolName)
                ...(s.read ? { read: { tool: s.read.replace(/\./g, '_'), id: x.id } } : {}),
              })),
            (e) => {
              // 로그인 전 같은 것은 조용히 뺀다. 경고로만 남긴다
              const err = e instanceof AppError ? e : new AppError('PLUGIN-0042', { plugin: p.id }, e)
              this.d.log.warn('plugin.data.failed', { code: err.code, plugin: p.id, op: 'search' })
              return []
            },
          ),
        )
      }
    }
    return (await Promise.all(jobs)).flat()
  }

  /** 화면에서 플러그인 데이터 링크를 열었다: 내용을 읽어 준다. 읽는 명령이 없으면 PLUGIN-0044(reason: read) */
  async open(link: string): Promise<PluginDataDoc> {
    const ref = parsePluginDataLink(link)
    if (!ref) throw new AppError('PLUGIN-0044', { reason: 'link' })
    const { p, s } = this.find(ref.plugin, ref.name)
    if (!s.app) throw new AppError('PLUGIN-0044', { plugin: p.id, reason: 'denied' })
    return this.doc(p, s, ref.id)
  }

  // ---- 다른 플러그인(krillspace.data.*) ----

  /** 그 플러그인이 읽을 수 있는 출처: 내놓는 쪽이 허용했고, 읽는 쪽이 data:<내놓는 쪽> 권한을 받은 것 */
  sources(c: DataConsumer): DataSourceView[] {
    const out: DataSourceView[] = []
    for (const p of this.d.plugins()) {
      if (!p.active || p.id === c.id || !c.granted.includes(`data:${p.id}`)) continue
      for (const s of p.data ?? []) if (allows(s, c.id)) out.push({ plugin: p.id, pluginName: p.name, name: s.name, title: s.title, canRead: !!s.read })
    }
    return out
  }

  async searchFor(c: DataConsumer, plugin: string, name: string, query: string, limit: number): Promise<{ items: PluginDataItem[] }> {
    const { p, s } = this.permitted(c, plugin, name)
    const items = await this.items(p, s, query, Math.max(1, Math.min(limit, MAX_ITEMS)))
    this.d.log.info('plugin.data.used', { plugin: p.id, by: c.id, op: 'search', count: items.length })
    return { items }
  }

  async readFor(c: DataConsumer, plugin: string, name: string, id: string): Promise<PluginDataDoc> {
    const { p, s } = this.permitted(c, plugin, name)
    const doc = await this.doc(p, s, id)
    this.d.log.info('plugin.data.used', { plugin: p.id, by: c.id, op: 'read', chars: doc.text.length })
    return doc
  }

  // ---- 안쪽 ----

  private find(plugin: string, name: string): { p: PluginInfo; s: PluginDataSource } {
    const p = this.d.plugins().find((x) => x.id === plugin)
    if (!p || !p.active) throw new AppError('PLUGIN-0044', { plugin, reason: 'off' })
    const s = (p.data ?? []).find((x) => x.name === name)
    if (!s) throw new AppError('PLUGIN-0044', { plugin, reason: 'source' })
    return { p, s }
  }

  private permitted(c: DataConsumer, plugin: string, name: string): { p: PluginInfo; s: PluginDataSource } {
    // 읽는 쪽의 권한을 먼저 본다: 권한이 없는 플러그인에게는 어떤 출처가 있는지도 알려 주지 않는다
    if (plugin === c.id || !c.granted.includes(`data:${plugin}`)) throw new AppError('PLUGIN-0044', { plugin, by: c.id, reason: 'permission' })
    const found = this.find(plugin, name)
    if (!allows(found.s, c.id)) throw new AppError('PLUGIN-0044', { plugin, by: c.id, reason: 'denied' })
    return found
  }

  private async call(p: PluginInfo, command: string, args: Record<string, unknown>): Promise<unknown> {
    const ms = this.d.waitMs ?? WAIT_MS
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        this.d.commands.execute(command, args, { opId: 'plugin-data', source: 'internal' }),
        new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new AppError('PLUGIN-0041', { plugin: p.id, ms })), ms))),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  private async items(p: PluginInfo, s: PluginDataSource, query: string, limit: number): Promise<PluginDataItem[]> {
    const got = await this.call(p, s.search, { query: query.slice(0, 200), limit })
    const r = searchReply.safeParse(got)
    if (!r.success) throw new AppError('PLUGIN-0042', { plugin: p.id, issues: r.error.issues.length })
    const out: PluginDataItem[] = []
    let bad = 0
    for (const raw of r.data.items) {
      const x = itemShape.safeParse(raw)
      if (!x.success) {
        bad++
        continue
      }
      if (out.length >= limit) break
      out.push({ id: x.data.id, title: x.data.title, ...(x.data.detail ? { detail: x.data.detail } : {}), ...(x.data.link ? { link: x.data.link } : {}) })
    }
    if (bad) this.d.log.warn('plugin.data.failed', { code: 'PLUGIN-0042', plugin: p.id, op: 'search', bad })
    return out
  }

  private async doc(p: PluginInfo, s: PluginDataSource, id: string): Promise<PluginDataDoc> {
    if (!s.read) throw new AppError('PLUGIN-0044', { plugin: p.id, reason: 'read' })
    if (!id || id.length > 200) throw new AppError('PLUGIN-0044', { plugin: p.id, reason: 'link' })
    const got = await this.call(p, s.read, { id })
    const r = readReply.safeParse(got)
    if (!r.success) throw new AppError('PLUGIN-0042', { plugin: p.id, issues: r.error.issues.length })
    return {
      plugin: p.id,
      pluginName: p.name,
      source: s.name,
      sourceTitle: s.title,
      id,
      title: r.data.title ?? id,
      text: r.data.text.slice(0, MAX_TEXT),
      ...(r.data.link ? { link: r.data.link } : {}),
    }
  }
}

function allows(s: PluginDataSource, consumer: string): boolean {
  return s.plugins === 'all' || s.plugins.includes(consumer)
}
