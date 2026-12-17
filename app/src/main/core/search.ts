// 통합 검색: 모듈과 플러그인이 검색 제공자를 등록하고, 결과를 한 창에 모아 보여 준다.
// 파일명 검색(Everything, Spotlight)은 2단계에서 같은 인터페이스의 제공자로 추가한다.

import type { SearchHit } from '../../shared/api'

export interface SearchProvider {
  id: string
  /** source는 부른 쪽(ui, ai 등). AI에게 닫힌 것을 가진 제공자는 이것을 보고 거른다 */
  search(query: string, limit: number, source?: string): SearchHit[] | Promise<SearchHit[]>
}

export class SearchRegistry {
  private readonly providers = new Map<string, SearchProvider>()

  registerProvider(p: SearchProvider): void {
    this.providers.set(p.id, p)
  }

  async search(query: string, limit = 30, source?: string): Promise<SearchHit[]> {
    const q = query.trim()
    if (!q) return []
    const results = await Promise.all([...this.providers.values()].map((p) => p.search(q, limit, source)))
    return results
      .flat()
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
  }
}
