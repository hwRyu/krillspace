// 플러그인 도구의 문: 어떤 플러그인의 도구든, 업무가 그 플러그인을 고르지 않았으면 AI에게 보이지 않고 부를 수도 없다.
// 설치한 플러그인의 명령(plugin.<ID>.이름)뿐 아니라, 기본 제공 플러그인이 화면인 앱 기능(allowPlugin. 예: db.*)도 같다.
// 예전에 DB 도구가 앱 본체 명령이라 이 문을 건너뛰어, 업무에서 고르지 않아도 모든 업무의 AI에게 열려 있었다(0.2.10에서 고침).
// 새 기본 제공 플러그인을 앱 본체에 만들 때 이 시험이 같은 잘못을 막는다.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { CommandRegistry } from '../src/main/core/commands'
import { LinkRegistry } from '../src/main/core/links'
import { JsonFile } from '../src/main/core/store'
import { registerDb } from '../src/main/db/module'
import { DbSessions } from '../src/main/db/session'
import { DbSources, type DbSourcesFile } from '../src/main/db/sources'
import { McpServer, pluginOf } from '../src/main/mcp/server'
import { manifestSchema, placesOf } from '../src/main/plugins/manifest'
import { isWorkPlugin } from '../src/shared/plugins'
import { makeLogger, tmp } from './helpers'

const ROOT = join(import.meta.dirname, '..')
const stops: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const s of stops.splice(0)) await s()
})

/** 기본 제공 플러그인의 설명 파일들(plugins-src/<ID>/plugin.json, 달력처럼 한 원본에서 나오는 것은 resources 쪽) */
function builtinManifests(): Map<string, z.output<typeof manifestSchema>> {
  const out = new Map<string, z.output<typeof manifestSchema>>()
  for (const base of [join(ROOT, 'resources', 'plugins'), join(ROOT, 'plugins-src')]) {
    if (!existsSync(base)) continue
    for (const dir of readdirSync(base)) {
      const f = join(base, dir, 'plugin.json')
      if (!existsSync(f)) continue
      const m = manifestSchema.parse(JSON.parse(readFileSync(f, 'utf8')))
      out.set(m.id, m)
    }
  }
  return out
}

function app() {
  const log = makeLogger()
  const commands = new CommandRegistry(log)
  const dbLog = log.module('db')
  const sources = new DbSources({
    file: new JsonFile<DbSourcesFile>(join(tmp(), 'db-sources.json'), () => ({ v: 1, sources: [] }), dbLog),
    secrets: { available: () => true, encrypt: (t) => t, decrypt: (t) => t },
    log: dbLog,
  })
  registerDb({ sources, sessions: new DbSessions({ sources, log: dbLog }), log: dbLog }, commands)
  // 설치한 플러그인의 명령 모양(앱이 plugin.<ID>.이름으로 등록한다)
  commands.register({ id: 'plugin.board.list', title: 'Board items', module: 'plugin', origin: 'plugin:board', readOnly: true, args: z.object({}), run: async () => [] })
  // 앱 자체의 도구(플러그인과 상관없이 늘 보인다)
  commands.register({ id: 'core.ping', title: 'Ping', module: 'core', readOnly: true, args: z.object({}), run: async () => 'pong' })
  return { commands, log, sources }
}

describe('플러그인 도구의 문', () => {
  it('업무가 고르지 않은 플러그인의 도구는 기본 제공(db)이든 설치한 것이든 목록에 없고 부르면 막힌다', async () => {
    const { commands, log } = app()
    const chosen = new Set<string>()
    const server = new McpServer({ commands, links: new LinkRegistry(), log: log.module('mcp'), version: '1', approve: async () => undefined, policy: () => 'ask', plugin: (id) => chosen.has(id) })
    await server.start()
    stops.push(() => server.stop())
    const client = new Client({ name: 'gate', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url!), { requestInit: { headers: { Authorization: `Bearer ${server.issueToken('t000000000001')}` } } }))
    stops.push(() => client.close())

    const names = async () => (await client.listTools()).tools.map((t) => t.name)
    let list = await names()
    expect(list).toContain('core_ping')
    expect(list.filter((n) => n.startsWith('db_'))).toEqual([])
    expect(list).not.toContain('plugin_board_list')
    const r = (await client.callTool({ name: 'db_sources', arguments: {} })) as { isError?: boolean; content: { text: string }[] }
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toContain('MCP-0018')

    chosen.add('db')
    chosen.add('board')
    list = await names()
    expect(list).toContain('db_query')
    expect(list).toContain('db_sources')
    expect(list).toContain('plugin_board_list')
    const ok = (await client.callTool({ name: 'db_sources', arguments: {} })) as { isError?: boolean }
    expect(ok.isError).toBe(false)
  })

  it('AI에게 여는 플러그인 도구는 모두 주인이 찾히고, 그 주인은 업무에서 고를 수 있는 플러그인이다', () => {
    const { commands } = app()
    const manifests = builtinManifests()
    const owners = new Set<string>()
    for (const t of commands.aiTools()) {
      if (t.module === 'db') expect(pluginOf(t), `${t.id}의 주인`).toBe('db')
      const o = pluginOf(t)
      if (o && manifests.has(o)) owners.add(o)
    }
    expect([...owners]).toContain('db')
    for (const id of owners) {
      const m = manifests.get(id)!
      expect(isWorkPlugin({ places: placesOf(m), ...(m.ai ? { ai: {} as never } : {}), commands: m.commands }), `${id}는 업무의 플러그인 고르기에 떠야 한다`).toBe(true)
    }
  })

  it('기본 제공 플러그인 ID를 모듈 이름으로 쓰는 앱 본체 명령은 allowPlugin을 밝힌다(밝히지 않으면 업무와 상관없이 열린다)', () => {
    const ids = [...builtinManifests().keys()]
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []))
    const bad: string[] = []
    for (const f of walk(join(ROOT, 'src', 'main'))) {
      const src = readFileSync(f, 'utf8')
      if (!src.includes('commands.register(')) continue
      // 공통 값(const base = { module, allowPlugin })을 펼쳐 쓰는 파일도 있다
      const base = /const base = \{([^}]*)\}/.exec(src)?.[1] ?? ''
      for (const chunk of src.split('commands.register(').slice(1)) {
        const block = chunk.slice(0, chunk.indexOf('run:') > 0 ? chunk.indexOf('run:') : 600)
        const spread = block.includes('...base')
        const all = spread ? `${base}\n${block}` : block
        // 화면 전용 명령은 AI 도구가 아니다
        if (/uiOnly: true/.test(block)) continue
        for (const id of ids) if (new RegExp(`module: '${id}'`).test(all) && !/allowPlugin/.test(all)) bad.push(`${f.slice(ROOT.length + 1)} (${id}) ${/id: '([^']+)'/.exec(block)?.[1] ?? ''}`)
      }
    }
    expect(bad).toEqual([])
  })
})
