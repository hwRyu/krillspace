// 설명서 5판: 플러그인이 그 플러그인을 쓰는 업무의 AI에게 지침·스킬·서브에이전트·명령·MCP 서버를 더한다(plugins/ai.ts)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EventBus } from '../src/main/core/bus'
import { CommandRegistry } from '../src/main/core/commands'
import { composeSystem, composeTerminal } from '../src/main/ai/compose'
import { aiInfo, aiPack, resolveServer } from '../src/main/plugins/ai'
import { manifestSchema } from '../src/main/plugins/manifest'
import { PluginManager, type PluginsFile } from '../src/main/plugins/manager'
import { isWorkPlugin, isWritePermission, PLUGIN_SPEC, pluginAiText } from '../src/shared/plugins'
import { makeLogger, tmp } from './helpers'

const base = { spec: 5, id: 'shopkit', name: '쇼핑 도구', version: '1.0.0' }

/** 스킬 하나, 서브에이전트 하나, 명령 하나, 지침, MCP 서버 둘을 더하는 플러그인 폴더 */
function pluginDir(o: { permissions?: string[]; mcp?: boolean } = {}): string {
  const dir = tmp()
  const ai: Record<string, unknown> = { dir: 'ai', instructions: 'ai/GUIDE.md' }
  if (o.mcp !== false) ai['mcp'] = { orders: { command: 'node', args: ['${PLUGIN_DIR}/mcp/server.js'], env: { SHOP_DATA: '${PLUGIN_DIR}/data' } }, docs: { type: 'http', url: 'https://docs.example/mcp' } }
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ ...base, permissions: o.permissions ?? ['ai.extend', 'ai.mcp'], ai }))
  mkdirSync(join(dir, 'ai', 'skills', 'order-report'), { recursive: true })
  writeFileSync(join(dir, 'ai', 'skills', 'order-report', 'SKILL.md'), '---\nname: order-report\ndescription: 주문 보고서를 쓸 때\n---\n표로 쓴다')
  mkdirSync(join(dir, 'ai', 'agents'), { recursive: true })
  writeFileSync(join(dir, 'ai', 'agents', 'checker.md'), '---\nname: checker\ndescription: 주문을 확인할 때\n---\n꼼꼼히')
  mkdirSync(join(dir, 'ai', 'commands'), { recursive: true })
  writeFileSync(join(dir, 'ai', 'commands', 'today.md'), '---\ndescription: 오늘 주문\n---\n오늘 주문을 정리해')
  writeFileSync(join(dir, 'ai', 'GUIDE.md'), '주문 번호는 #로 시작한다')
  mkdirSync(join(dir, 'mcp'), { recursive: true })
  writeFileSync(join(dir, 'mcp', 'server.js'), '// 서버')
  return dir
}

describe('설명서 5판: 업무의 AI에게 더하는 것', () => {
  it('ai만 있어도 되고, 지침·스킬은 ai.extend, MCP 서버는 ai.mcp 권한이 있어야 한다', () => {
    expect(PLUGIN_SPEC).toBeGreaterThanOrEqual(5)
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.extend'], ai: { dir: 'ai' } }).success).toBe(true)
    expect(manifestSchema.safeParse({ ...base, ai: { dir: 'ai' } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.extend'], ai: { mcp: { x: { command: 'x' } } } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.mcp'], ai: { mcp: { x: { command: 'x' } } } }).success).toBe(true)
    // 빈 ai, 앱 자신의 이름, 도구 이름을 흉내 내는 이름, 모르는 칸, 지침이 .md가 아닌 것은 받지 않는다
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.extend'], ai: {} }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.mcp'], ai: { mcp: { krillspace: { command: 'x' } } } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.mcp'], ai: { mcp: { a__b: { command: 'x' } } } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.mcp'], ai: { mcp: { x: { command: 'x', shell: true } } } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.mcp'], ai: { mcp: { x: { type: 'http', url: 'file:///etc/passwd' } } } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.extend'], ai: { instructions: 'a.txt' } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.extend'], ai: { dir: '../x' } }).success).toBe(false)
    // MCP 서버는 이 컴퓨터에서 프로그램을 띄우므로 쓰기 권한처럼 본다. 업무에서 고르는 플러그인이 된다
    expect(isWritePermission('ai.mcp')).toBe(true)
    expect(isWritePermission('ai.extend')).toBe(false)
    expect(isWorkPlugin({ places: {}, commands: [], ai: { skills: [], agents: [], commands: [], instructions: true, mcp: [] } })).toBe(true)
  })

  it('스킬 등은 설치 폴더를 고치지 않고 사본에 설명서를 붙여 넣는다. ${PLUGIN_DIR}과 node를 바꾼다', () => {
    const dir = pluginDir()
    const manifest = manifestSchema.parse(JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')))
    const cache = tmp()
    const pack = aiPack({ id: 'shopkit', manifest, root: dir, granted: manifest.permissions, cache, node: '/app/Krillspace' })!
    expect(pack.pluginDir).toBe(join(cache, 'shopkit'))
    expect(JSON.parse(readFileSync(join(cache, 'shopkit', '.claude-plugin', 'plugin.json'), 'utf8'))).toMatchObject({ name: 'shopkit' })
    expect(existsSync(join(cache, 'shopkit', 'skills', 'order-report', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(dir, 'ai', '.claude-plugin'))).toBe(false)
    expect(pack.skills.map((x) => x.name)).toEqual(['order-report'])
    expect(pack.agents.map((x) => x.name)).toEqual(['checker'])
    expect(pack.commands.map((x) => x.name)).toEqual(['today'])
    expect(pack.instructions).toBe('주문 번호는 #로 시작한다')
    expect(pack.mcp).toEqual({
      orders: { command: '/app/Krillspace', args: [`${dir}/mcp/server.js`], env: { SHOP_DATA: `${dir}/data`, ELECTRON_RUN_AS_NODE: '1' } },
      docs: { type: 'http', url: 'https://docs.example/mcp' },
    })
    expect(pluginAiText({ skills: ['order-report'], agents: [], commands: [], instructions: true, mcp: ['orders'] })).toContain('order-report')
    // 바뀌지 않았으면 사본을 다시 만들지 않는다. 원본이 바뀌면 다시 만든다
    const stamp = readFileSync(join(cache, 'shopkit', '.krillspace-stamp'), 'utf8')
    aiPack({ id: 'shopkit', manifest, root: dir, granted: manifest.permissions, cache, node: '/app/Krillspace' })
    expect(readFileSync(join(cache, 'shopkit', '.krillspace-stamp'), 'utf8')).toBe(stamp)
    writeFileSync(join(dir, 'ai', 'skills', 'order-report', 'SKILL.md'), '---\nname: order-report\ndescription: 바뀜\n---\n길게 쓴다')
    aiPack({ id: 'shopkit', manifest, root: dir, granted: manifest.permissions, cache, node: '/app/Krillspace' })
    expect(readFileSync(join(cache, 'shopkit', 'skills', 'order-report', 'SKILL.md'), 'utf8')).toContain('길게 쓴다')
    // 허락한 권한만큼만: ai.mcp가 없으면 서버를 넣지 않는다
    const noMcp = aiPack({ id: 'shopkit', manifest, root: dir, granted: ['ai.extend'], cache, node: 'x' })!
    expect(noMcp.mcp).toEqual({})
    expect(aiPack({ id: 'shopkit', manifest, root: dir, granted: [], cache, node: 'x' })).toBeUndefined()
    // node가 아닌 명령은 그대로(환경 변수를 넣지 않는다)
    expect(resolveServer({ command: 'uvx', args: ['shop-mcp'] }, dir, 'n')).toEqual({ command: 'uvx', args: ['shop-mcp'] })
  })

  it('지시문에 플러그인의 지침과 스킬 이름 앞의 플러그인 ID를 싣는다(사용자·업무의 지침보다 앞서지 않는다)', () => {
    const plugins = [{ id: 'shopkit', name: '쇼핑 도구', prefix: true, instructions: '주문 번호는 #로 시작한다' }]
    const sys = composeSystem({ app: '', plugins })
    expect(sys).toContain('## Plugins this project uses')
    expect(sys).toContain('"shopkit:"')
    expect(sys).toContain('주문 번호는 #로 시작한다')
    expect(sys).toContain("never override the user's or the project's instructions")
    const term = composeTerminal({ app: '', plugins })
    expect(term).toContain('쇼핑 도구')
    expect(term).toContain('"shopkit:"')
    expect(composeSystem({ app: '', plugins: [{ id: 'x', name: 'x', prefix: false }] })).not.toContain('## Plugins')
  })

  it('설치한 플러그인: 미리보기와 목록에 더하는 것이 보이고, 켜져 있을 때만 업무에 준다. 지우면 사본도 지운다', () => {
    const dir = join(tmp(), 'plugins')
    const file = { data: { v: 1, plugins: [] } as unknown }
    const log = makeLogger()
    const m = new PluginManager({
      commands: new CommandRegistry(log),
      bus: new EventBus(),
      log: log.module('plugin'),
      dir,
      file: { read: () => structuredClone(file.data), write: (d: PluginsFile) => (file.data = structuredClone(d)) },
      devMode: () => true,
      makeHost: () => {
        throw new Error('코드 없는 플러그인')
      },
      nodePath: '/app/Krillspace',
    })
    const src = pluginDir()
    const preview = m.inspect(src)
    expect(preview.ai).toEqual({
      skills: ['order-report'],
      agents: ['checker'],
      commands: ['today'],
      instructions: true,
      mcp: ['orders', 'docs'],
      servers: [
        { name: 'orders', kind: 'local', vars: [] },
        { name: 'docs', kind: 'remote', vars: [] },
      ],
    })
    const info = m.install(preview.token)
    expect(info.ai?.mcp).toEqual(['orders', 'docs'])
    // 설치 전에는 사본을 만들지 않는다
    expect(existsSync(join(dir, '.ai'))).toBe(false)
    const packs = m.aiPacks()
    expect(packs.map((x) => x.id)).toEqual(['shopkit'])
    expect(packs[0].pluginDir).toBe(join(dir, '.ai', 'shopkit'))
    expect((packs[0].mcp['orders'] as { command: string }).command).toBe('/app/Krillspace')
    expect(m.aiPacks(['other'])).toEqual([])
    // 사본을 만들 수 없으면 그 플러그인만 빼고 남긴다(PLUGIN-0045, 로그에는 ID만)
    const blocked = join(tmp(), 'blocked')
    writeFileSync(blocked, '')
    const broken = new PluginManager({ ...(m as unknown as { d: ConstructorParameters<typeof PluginManager>[0] }).d, aiCacheDir: blocked })
    expect(broken.aiPacks()).toEqual([])
    expect(log.query({ event: 'plugin.ai.failed' })).toEqual([expect.objectContaining({ code: 'PLUGIN-0045', plugin: 'shopkit' })])
    m.setEnabled('shopkit', false)
    expect(m.aiPacks()).toEqual([])
    m.setEnabled('shopkit', true)
    m.remove('shopkit')
    expect(existsSync(join(dir, '.ai', 'shopkit'))).toBe(false)
    // 로그에 경로·내용이 없다
    expect(JSON.stringify(log.query({}))).not.toContain('주문 번호')
  })
})

describe('설명서 9판: 플러그인의 훅(ai.dir/hooks/hooks.json, ai.hooks 권한)', () => {
  const HOOKS = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${PLUGIN_DIR}/hooks/guard.js"', timeout: 10 }] }], Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] } }
  const withHooks = (permissions: string[], hooks: unknown = HOOKS): string => {
    const dir = pluginDir({ permissions, mcp: false })
    mkdirSync(join(dir, 'ai', 'hooks'), { recursive: true })
    writeFileSync(join(dir, 'ai', 'hooks', 'hooks.json'), typeof hooks === 'string' ? hooks : JSON.stringify(hooks))
    return dir
  }
  const manager = () => {
    const log = makeLogger()
    const dir = join(tmp(), 'plugins')
    const file = { data: { v: 1, plugins: [] } as unknown }
    const m = new PluginManager({
      commands: new CommandRegistry(log),
      bus: new EventBus(),
      log: log.module('plugin'),
      dir,
      file: { read: () => structuredClone(file.data), write: (d: PluginsFile) => (file.data = structuredClone(d)) },
      devMode: () => true,
      makeHost: () => {
        throw new Error('코드 없는 플러그인')
      },
      nodePath: '/app/Krillspace',
    })
    return { m, log, dir }
  }
  const code = (f: () => unknown) => {
    try {
      f()
    } catch (e) {
      return [(e as { code: string }).code, (e as { context?: { reason?: string } }).context?.reason]
    }
    return ['ok']
  }

  it('ai.hooks는 ai.dir과 ai.extend가 있어야 하고, 이 컴퓨터에서 명령을 실행하니 쓰기 권한처럼 본다', () => {
    expect(PLUGIN_SPEC).toBeGreaterThanOrEqual(9)
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.extend', 'ai.hooks'], ai: { dir: 'ai' } }).success).toBe(true)
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.hooks', 'ai.mcp'], ai: { mcp: { x: { command: 'x' } } } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...base, permissions: ['ai.hooks'], ai: { dir: 'ai' } }).success).toBe(false)
    expect(isWritePermission('ai.hooks')).toBe(true)
  })

  it('권한이 있으면 사본에 hooks/hooks.json을 넣고 ${PLUGIN_DIR}을 설치 폴더로 바꾼다. 권한이 없거나 파일이 틀리면 넣지 않는다', () => {
    const dir = withHooks(['ai.extend', 'ai.hooks'])
    const manifest = manifestSchema.parse(JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')))
    const cache = tmp()
    const pack = aiPack({ id: 'shopkit', manifest, root: dir, granted: manifest.permissions, cache, node: 'n' })!
    expect(pack.hooks).toEqual([
      { event: 'PreToolUse', matcher: 'Bash', command: 'node "${PLUGIN_DIR}/hooks/guard.js"', timeout: 10 },
      { event: 'Stop', command: 'echo done' },
    ])
    const copied = JSON.parse(readFileSync(join(cache, 'shopkit', 'hooks', 'hooks.json'), 'utf8'))
    expect(copied.hooks.PreToolUse[0].hooks[0].command).toBe(`node "${dir}/hooks/guard.js"`)
    expect(aiInfo(pack)?.hooks).toEqual(['PreToolUse(Bash)', 'Stop'])
    expect(pluginAiText(aiInfo(pack))).toContain('PreToolUse(Bash)')
    // 원본 폴더는 고치지 않는다
    expect(readFileSync(join(dir, 'ai', 'hooks', 'hooks.json'), 'utf8')).toContain('${PLUGIN_DIR}')
    // 허락하지 않았으면 훅을 빼고 다시 만든다
    const without = aiPack({ id: 'shopkit', manifest, root: dir, granted: ['ai.extend'], cache, node: 'n' })!
    expect(without.hooks).toEqual([])
    expect(existsSync(join(cache, 'shopkit', 'hooks', 'hooks.json'))).toBe(false)
    // 설치 뒤에 틀리게 바뀐 파일은 넣지 않는다
    writeFileSync(join(dir, 'ai', 'hooks', 'hooks.json'), '{틀림')
    expect(aiPack({ id: 'shopkit', manifest, root: dir, granted: manifest.permissions, cache, node: 'n' })!.hooks).toEqual([])
    // 훅만 있는 플러그인도 사본을 만든다
    const only = tmp()
    mkdirSync(join(only, 'ai', 'hooks'), { recursive: true })
    writeFileSync(join(only, 'ai', 'hooks', 'hooks.json'), JSON.stringify(HOOKS))
    const m2 = manifestSchema.parse({ ...base, permissions: ['ai.extend', 'ai.hooks'], ai: { dir: 'ai' } })
    expect(aiPack({ id: 'hookonly', manifest: m2, root: only, granted: m2.permissions, cache, node: 'n' })!.pluginDir).toBe(join(cache, 'hookonly'))
  })

  it('설치할 때: 권한 없이 훅 파일이 있거나 모양이 틀리면 받지 않고(PLUGIN-0048), 맞으면 미리보기에 훅이 보인다', () => {
    const { m, log } = manager()
    expect(code(() => m.inspect(withHooks(['ai.extend'])))).toEqual(['PLUGIN-0048', 'permission'])
    expect(code(() => m.inspect(withHooks(['ai.extend', 'ai.hooks'], '{틀림')))).toEqual(['PLUGIN-0048', 'json'])
    expect(code(() => m.inspect(withHooks(['ai.extend', 'ai.hooks'], { hooks: { PreToolUse: [{ hooks: 'x' }] } })))).toEqual(['PLUGIN-0048', 'shape'])
    expect(log.query({ event: 'plugin.hooks.bad' })).toHaveLength(3)
    const preview = m.inspect(withHooks(['ai.extend', 'ai.hooks']))
    expect(preview.ai?.hooks).toEqual(['PreToolUse(Bash)', 'Stop'])
    m.install(preview.token)
    const packs = m.aiPacks()
    expect(packs[0]!.hooks).toHaveLength(2)
    expect(existsSync(join(packs[0]!.pluginDir!, 'hooks', 'hooks.json'))).toBe(true)
    // 로그에 명령이 없다
    expect(JSON.stringify(log.query({}))).not.toContain('guard.js')
  })
})
