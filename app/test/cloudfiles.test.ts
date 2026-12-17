// 클라우드 파일 검색: 파일 출처 플러그인의 검색 명령을 통합 검색에 붙이는 것(plugins/cloudfiles.ts)
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { PluginInfo } from '../src/shared/plugins'
import { CommandRegistry } from '../src/main/core/commands'
import { SearchRegistry } from '../src/main/core/search'
import { CloudFiles, WAIT_MS } from '../src/main/plugins/cloudfiles'
import { makeLogger, tmp } from './helpers'

function setup(reply: (args: { query: string; limit: number }) => unknown | Promise<unknown>, active = true) {
  const dir = join(tmp(), 'logs')
  const logger = makeLogger(dir)
  const commands = new CommandRegistry(logger)
  const calls: unknown[] = []
  commands.register({
    id: 'plugin.gcal.files',
    title: 'Search files',
    module: 'plugin',
    readOnly: true,
    args: z.object({ query: z.string(), limit: z.number() }),
    run: async (a, ctx) => (calls.push(ctx.source), reply(a)),
  })
  const plugin = { id: 'gcal', name: 'Google Calendar for Krillspace', active, files: { search: 'plugin.gcal.files' } } as unknown as PluginInfo
  const search = new SearchRegistry()
  search.registerProvider(new CloudFiles({ plugins: () => [plugin], commands, log: logger.module('plugin') }))
  const warns = () =>
    readdirSync(dir)
      .flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n'))
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((e) => e['event'] === 'search.cloud.failed')
  return { search, calls, warns }
}

describe('클라우드 파일 검색', () => {
  it('화면의 검색에만 붙고, https 링크만 받으며 로컬 결과보다 아래에 둔다', async () => {
    const t = setup(() => ({ files: [{ id: '1', name: '예산안', link: 'https://docs.google.com/x', modified: '2026-12-10T00:00:00Z' }, { id: '2', name: '나쁜 것', link: 'javascript:alert(1)' }, { id: '3', link: 'https://x' }] }))
    const hits = await t.search.search('예산안', 30, 'ui')
    expect(hits).toEqual([{ provider: 'cloud', link: 'https://docs.google.com/x', title: '예산안', subtitle: 'Google Calendar for Krillspace · 2026-12-10', score: 0.15 }])
    expect(t.calls).toEqual(['internal'])
    expect(t.warns()[0]).toMatchObject({ code: 'PLUGIN-0042', plugin: 'gcal', bad: 2 })
    // AI는 플러그인의 명령을 직접 부른다. 짧은 검색어로는 묻지 않는다
    expect(await t.search.search('예산안', 30, 'ai')).toEqual([])
    expect(await t.search.search('예산', 30, 'ui')).toEqual([])
    expect(t.calls).toHaveLength(1)
  })

  it('꺼진 플러그인은 부르지 않고, 늦으면(PLUGIN-0041) 빼며, 틀린 답(PLUGIN-0042)도 빼고 계속한다', async () => {
    expect(await setup(() => ({ files: [] }), false).search.search('보고서', 30, 'ui')).toEqual([])
    vi.useFakeTimers()
    try {
      const slow = setup(() => new Promise(() => undefined))
      const p = slow.search.search('보고서', 30, 'ui')
      await vi.advanceTimersByTimeAsync(WAIT_MS + 10)
      expect(await p).toEqual([])
      expect(slow.warns()[0]).toMatchObject({ code: 'PLUGIN-0041', plugin: 'gcal' })
    } finally {
      vi.useRealTimers()
    }
    const bad = setup(() => ({ nope: true }))
    expect(await bad.search.search('보고서', 30, 'ui')).toEqual([])
    expect(bad.warns()[0]).toMatchObject({ code: 'PLUGIN-0042' })
  })
})
