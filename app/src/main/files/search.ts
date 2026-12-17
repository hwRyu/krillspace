// 파일 검색: 제공자가 준 경로에 크기와 날짜를 붙이고, 검색어에 맞는 것만 순위를 매겨 돌려준다.

import { stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import type { FileSearchProvider } from './providers'
import { hasMetaFilter, isEmptyQuery, matchesMeta, matchesQuery, parseFileQuery, scoreName } from './query'

export interface FoundFile {
  path: string
  name: string
  size: number
  mtime: number
  isDir: boolean
  score: number
}

/** 쓸 수 없던 검색 제공자를 다시 해 보기까지 */
export const PROVIDER_RETRY_MS = 10 * 60_000

export class FileSearch {
  constructor(
    /** 앞의 것부터 쓴다. 앞의 것을 쓸 수 없으면(SEARCH-0001) 다음 것으로 넘어간다. 함수면 찾을 때마다 읽는다(설정의 찾는 곳) */
    private readonly source: FileSearchProvider[] | (() => FileSearchProvider[]),
    private readonly log: ModuleLogger,
  ) {}

  private get providers(): FileSearchProvider[] {
    return typeof this.source === 'function' ? this.source() : this.source
  }

  get providerIds(): string[] {
    return this.providers.map((p) => p.id)
  }

  /** 지금 이름 검색에 쓰는 제공자: 쓸 수 없다고 알려진 것(SEARCH-0001)을 건너뛴 첫 것. 화면이 "어디에서 찾는지" 알리는 데 쓴다 */
  active(now = Date.now()): string {
    return (this.providers.find((p) => (this.down.get(p.id) ?? 0) <= now) ?? this.providers[0])?.id ?? 'none'
  }

  /** under: 이 폴더 안에서만(앱이 훑는 폴더 중 하나여야 한다. 이름 목록으로만 찾는다) */
  async search(text: string, limit: number, o: { under?: string } = {}): Promise<FoundFile[]> {
    const q = parseFileQuery(text)
    if (o.under) q.under = o.under
    if (isEmptyQuery(q) || q.never) return []
    // 순위를 매긴 뒤 자르므로 넉넉히 받는다.
    // 경로 조건은 받은 뒤에 거르므로(Spotlight는 경로로 찾지 못한다) 그때는 더 많이 받는다
    // 날짜·크기·종류 조건도 받은 뒤에 거르므로 넉넉히 받는다
    const paths = await this.find((p) => p.find(q, q.paths.length || q.under || hasMetaFilter(q) ? 5000 : Math.min(limit * 5, 1000)), q.under ? 'scan' : undefined)
    const found = await Promise.all(
      [...new Set(paths)].map(async (path): Promise<FoundFile | undefined> => {
        const name = basename(path)
        if (!matchesQuery(q, name, dirname(path))) return undefined
        try {
          const st = await stat(path)
          if (!matchesMeta(q, { size: st.size, mtime: st.mtimeMs, isDir: st.isDirectory() })) return undefined
          return { path, name: name.normalize('NFC'), size: st.size, mtime: Math.round(st.mtimeMs), isDir: st.isDirectory(), score: scoreName(q, name) }
        } catch {
          return undefined // 색인에는 있으나 지금은 없는 파일
        }
      }),
    )
    return found
      .filter((f): f is FoundFile => !!f)
      .sort((a, b) => b.score - a.score || b.mtime - a.mtime)
      .slice(0, limit)
  }

  /** 이름이 정확히 같은 파일들. 옮겨진 링크를 다시 찾을 때 쓴다 */
  async findByName(name: string): Promise<string[]> {
    const want = name.normalize('NFC').toLowerCase()
    const paths = await this.find((p) => p.find({ terms: [want], exts: [], paths: [] }, 200, { fresh: true }))
    return paths.filter((p) => basename(p).normalize('NFC').toLowerCase() === want)
  }

  /** 쓸 수 없던 제공자(SEARCH-0001: 도구가 없거나 Everything이 꺼짐) → 다시 해 볼 시각. 그때까지 건너뛰고 경고도 다시 남기지 않는다 */
  private readonly down = new Map<string, number>()

  private async find(run: (p: FileSearchProvider) => Promise<string[]>, only?: string): Promise<string[]> {
    let last: unknown
    const now = Date.now()
    const all = only && this.providers.some((p) => p.id === only) ? this.providers.filter((p) => p.id === only) : this.providers
    const usable = all.filter((p) => (this.down.get(p.id) ?? 0) <= now)
    for (const p of usable.length ? usable : all) {
      try {
        const found = await run(p)
        this.down.delete(p.id)
        return found
      } catch (e) {
        last = e
        const err = e instanceof AppError ? e : new AppError('SEARCH-0003', { provider: p.id }, e)
        this.log.warn('file.search.failed', { code: err.code, ...err.context, cause: err.cause === undefined ? undefined : describeCause(err.cause) })
        if (err.code !== 'SEARCH-0001') throw err
        // 찾을 때마다 다시 띄워 보고 경고를 쌓지 않게, 한동안 다음 제공자로 바로 넘어간다(그사이 설치하거나 켜면 그 뒤에 다시 씀)
        this.down.set(p.id, now + PROVIDER_RETRY_MS)
      }
    }
    throw last ?? new AppError('SEARCH-0001', { provider: 'none' })
  }
}
