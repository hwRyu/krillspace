// 설명서 8판: 업무마다 넣는 변수(vars)와 ${var:이름} 채우기, 필요한 플러그인(requires)
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EventBus } from '../src/main/core/bus'
import { CommandRegistry } from '../src/main/core/commands'
import { aiPack } from '../src/main/plugins/ai'
import { readManifest } from '../src/main/plugins/bundle'
import { manifestSchema, varIssues } from '../src/main/plugins/manifest'
import { PluginManager, type PluginsFile } from '../src/main/plugins/manager'
import { registerPlugins } from '../src/main/plugins/module'
import { PluginStore, type Secrets } from '../src/main/plugins/store'
import { cmpVersion, fillVars, PLUGIN_SPEC, varRefs, withRequired } from '../src/shared/plugins'
import { makeLogger, tmp } from './helpers'

const base = { spec: 8, id: 'companyops', name: '회사 업무', version: '1.0.0' }

/** 회사 서버(주소·토큰)와 로컬 도구 서버를 붙이는 플러그인 */
const ops = {
  ...base,
  permissions: ['ai.extend', 'ai.mcp'],
  vars: {
    baseUrl: { title: '서버 주소', default: 'http://localhost:8099/mcp' },
    token: { title: '토큰', secret: true },
    team: { title: '팀', optional: true },
  },
  ai: {
    instructions: 'ai/GUIDE.md',
    mcp: {
      company: { type: 'http', url: '${var:baseUrl}', headers: { Authorization: 'Bearer ${var:token}' } },
      local: { command: 'uvx', args: ['ops-mcp', '--team', '${var:team}'], env: { OPS_TOKEN: '${var:token}' } },
    },
  },
}

function opsDir(manifest: Record<string, unknown> = ops, guide = '우리 팀은 ${var:team}. 주소는 ${var:baseUrl}'): string {
  const dir = tmp()
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest))
  mkdirSync(join(dir, 'ai'), { recursive: true })
  writeFileSync(join(dir, 'ai', 'GUIDE.md'), guide)
  return dir
}

function fakeSecrets(): Secrets {
  return {
    available: () => true,
    encrypt: (t) => Buffer.from(`K1:${t}`).toString('base64'),
    decrypt: (b) => Buffer.from(b, 'base64').toString().slice(3),
  }
}

function setup() {
  const log = makeLogger()
  const commands = new CommandRegistry(log)
  const file = { data: undefined as unknown }
  const store = new PluginStore(tmp(), fakeSecrets(), log.module('plugin'))
  const m = new PluginManager({
    commands,
    bus: new EventBus(),
    log: log.module('plugin'),
    dir: join(tmp(), 'plugins'),
    file: { read: () => structuredClone(file.data), write: (d: PluginsFile) => (file.data = structuredClone(d)) },
    devMode: () => true,
    makeHost: () => {
      throw new Error('코드 없는 플러그인')
    },
    nodePath: '/app/Krillspace',
    api: { store, auth: {} as never, net: {} as never },
  })
  registerPlugins(m, commands, { pickFolder: async () => undefined })
  const ui = (id: string, args: unknown = {}) => commands.execute(id, args, { opId: 'op', source: 'ui' })
  const install = (manifest: Record<string, unknown>, guide = manifest['vars'] ? undefined : '안내') => m.install(m.inspect(opsDir(manifest, guide)).token)
  return { m, log, store, ui, install }
}

describe('설명서 8판: 변수', () => {
  it('글 속의 ${var:이름}을 찾고 채운다. 판을 견준다', () => {
    expect(PLUGIN_SPEC).toBeGreaterThanOrEqual(8)
    expect(varRefs('a ${var:x} b ${var:y} ${var:x}')).toEqual(['x', 'y'])
    expect(fillVars('Bearer ${var:token}', (n) => (n === 'token' ? 'abc' : undefined))).toBe('Bearer abc')
    expect(fillVars('${var:none}!', () => undefined)).toBe('!')
    expect(cmpVersion('1.2.10', '1.2.9')).toBeGreaterThan(0)
    expect(cmpVersion('1.0.0', '1.0.0')).toBe(0)
    expect(cmpVersion('0.9.9', '1.0.0')).toBeLessThan(0)
  })

  it('설명서: 밝히지 않은 변수, 주소·인자의 비밀 변수, 명령의 변수는 받지 않는다', () => {
    expect(manifestSchema.safeParse(ops).success).toBe(true)
    const vars = { baseUrl: { secret: false }, token: { secret: true }, team: { secret: false } }
    const bad = (mcp: Record<string, Record<string, unknown>>) => varIssues({ vars, ai: { mcp } })
    expect(manifestSchema.safeParse({ ...ops, ai: { mcp: { a: { command: '${var:team}' } } } }).success).toBe(false)
    expect(bad({ a: { type: 'http', url: 'https://x.example/${var:nope}' } }).map((i) => i.kind)).toEqual(['unknownVar'])
    expect(bad({ a: { type: 'http', url: 'https://x.example/?t=${var:token}' } }).map((i) => i.kind)).toEqual(['secretVar'])
    expect(bad({ a: { command: 'x', args: ['${var:token}'] } }).map((i) => i.kind)).toEqual(['secretVar'])
    expect(bad({ a: { command: '${var:team}' } }).map((i) => i.kind)).toEqual(['varNotAllowed'])
    expect(bad({ a: { command: 'x', env: { T: '${var:token}' } } })).toEqual([])
    expect(manifestSchema.safeParse({ ...ops, vars: { token: { title: 't', secret: true, default: 'x' } } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...ops, vars: { 'Bad-Name': { title: 't' } } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...ops, requires: { companyops: '*' } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...ops, requires: { atlassian: '1.x' } }).success).toBe(false)
    expect(manifestSchema.safeParse({ ...ops, requires: { atlassian: '1.0.0', db: '*' } }).success).toBe(true)
    // 지침 파일 속의 비밀 변수도 받지 않는다
    expect(() => readManifest(opsDir(ops, '토큰은 ${var:token}'))).toThrow(expect.objectContaining({ code: 'PLUGIN-0002' }))
    expect(() => readManifest(opsDir(ops, '모르는 ${var:nope}'))).toThrow(expect.objectContaining({ code: 'PLUGIN-0002' }))
  })

  it('AI 묶음: 값을 채우고, 꼭 넣을 값이 빈 서버는 빼고 남긴다', () => {
    const dir = opsDir()
    const manifest = manifestSchema.parse(ops)
    const values: Record<string, string> = { baseUrl: 'https://ops.example/mcp', token: 'tok-1', team: '결제' }
    const pack = aiPack({ id: 'companyops', manifest, root: dir, granted: manifest.permissions, node: 'n', vars: (n) => values[n] })!
    expect(pack.mcp['company']).toEqual({ type: 'http', url: 'https://ops.example/mcp', headers: { Authorization: 'Bearer tok-1' } })
    expect(pack.mcp['local']).toEqual({ command: 'uvx', args: ['ops-mcp', '--team', '결제'], env: { OPS_TOKEN: 'tok-1' } })
    expect(pack.instructions).toBe('우리 팀은 결제. 주소는 https://ops.example/mcp')
    expect(pack.missing).toBeUndefined()
    expect(pack.servers).toEqual([
      { name: 'company', kind: 'remote', vars: ['baseUrl', 'token'] },
      { name: 'local', kind: 'local', vars: ['team', 'token'] },
    ])
    // 토큰이 없으면 두 서버 모두 빠진다. 선택 변수(team)가 비면 빈 글로
    const empty = aiPack({ id: 'companyops', manifest, root: dir, granted: manifest.permissions, node: 'n', vars: (n) => (n === 'baseUrl' ? 'https://ops.example/mcp' : undefined) })!
    expect(empty.mcp).toEqual({})
    expect(empty.missing).toEqual([
      { server: 'company', vars: ['token'] },
      { server: 'local', vars: ['token'] },
    ])
    expect(empty.instructions).toBe('우리 팀은 . 주소는 https://ops.example/mcp')
    // 채운 주소가 http(s)가 아니면 붙이지 않는다
    const wrong = aiPack({ id: 'companyops', manifest, root: dir, granted: manifest.permissions, node: 'n', vars: (n) => ({ baseUrl: 'file:///etc', token: 't' })[n] })!
    expect(Object.keys(wrong.mcp)).toEqual(['local'])
    expect(wrong.missing?.[0]?.server).toBe('company')
  })

  it('업무마다 값: 그 업무 → 기본 업무 → 처음 값. 비밀 값은 화면과 플러그인에 주지 않는다', async () => {
    const t = setup()
    t.install(ops)
    const v0 = (await t.ui('plugin.vars', { id: 'companyops', project: 'p1' })) as { vars: { name: string; set: boolean; value?: string; inherited: boolean }[]; missing: string[] }
    expect(v0.missing).toEqual(['token'])
    expect(v0.vars.find((v) => v.name === 'baseUrl')).toMatchObject({ set: true, inherited: true, value: 'http://localhost:8099/mcp' })
    await t.ui('plugin.setVars', { id: 'companyops', project: 'default', values: { token: 'tok-default', team: '공통' } })
    await t.ui('plugin.setVars', { id: 'companyops', project: 'p1', values: { team: '결제', baseUrl: 'https://p1.example/mcp' } })
    const v1 = (await t.ui('plugin.vars', { id: 'companyops', project: 'p1' })) as typeof v0
    expect(v1.missing).toEqual([])
    expect(v1.vars.find((v) => v.name === 'token')).toEqual({ name: 'token', set: true, inherited: true })
    expect(v1.vars.find((v) => v.name === 'team')).toMatchObject({ value: '결제', inherited: false })
    // AI 묶음은 그 업무의 값으로
    const [pack] = t.m.aiPacks(['companyops'], 'p1')
    expect(pack!.mcp['company']).toEqual({ type: 'http', url: 'https://p1.example/mcp', headers: { Authorization: 'Bearer tok-default' } })
    const [other] = t.m.aiPacks(['companyops'], 'p2')
    expect(other!.instructions).toBe('우리 팀은 공통. 주소는 http://localhost:8099/mcp')
    // 플러그인이 읽을 때 비밀 값은 넣었는지만
    expect(await t.m.call('companyops', 'krillspace.vars.get', { project: 'p1' })).toEqual({ vars: { baseUrl: 'https://p1.example/mcp', token: { set: true }, team: '결제' } })
    // null은 그 업무의 값을 지워 기본 업무를 따른다. 밝히지 않은 이름은 받지 않는다
    await t.ui('plugin.setVars', { id: 'companyops', project: 'p1', values: { team: null } })
    expect(((await t.ui('plugin.vars', { id: 'companyops', project: 'p1' })) as typeof v0).vars.find((v) => v.name === 'team')).toMatchObject({ value: '공통', inherited: true })
    await expect(t.ui('plugin.setVars', { id: 'companyops', project: 'p1', values: { nope: 'x' } })).rejects.toMatchObject({ code: 'CORE-0002' })
    // 로그에는 값이 없다
    const logs = JSON.stringify(t.log.query({}))
    expect(logs).toContain('plugin.vars.saved')
    expect(logs).not.toContain('tok-default')
    // 값이 빈 업무로 띄우면 빠진 서버를 남긴다
    await t.ui('plugin.setVars', { id: 'companyops', project: 'default', values: { token: null } })
    const [none] = t.m.aiPacks(['companyops'], 'p3')
    expect(none!.missing?.map((x) => x.server)).toEqual(['company', 'local'])
    expect(JSON.stringify(t.log.query({}))).toContain('plugin.ai.varsMissing')
  })
})

describe('설명서 8판: 필요한 플러그인', () => {
  const lib = { spec: 8, id: 'jiralib', name: '지라', version: '1.2.0', permissions: ['ai.extend'], ai: { instructions: 'ai/GUIDE.md' } }
  const app = { spec: 8, id: 'opsapp', name: '운영', version: '1.0.0', permissions: ['ai.extend'], ai: { instructions: 'ai/GUIDE.md' }, requires: { jiralib: '1.1.0' } }

  it('없거나, 판이 낮거나, 꺼져 있으면 쉬고(PLUGIN-0047), 갖추면 돈다', async () => {
    const t = setup()
    t.install(app)
    expect(t.m.list().find((p) => p.id === 'opsapp')).toMatchObject({ active: false, requires: [{ id: 'jiralib', state: 'missing' }] })
    await expect(t.m.call('opsapp', 'krillspace.vars.get', { project: 'p1' })).rejects.toMatchObject({ code: 'PLUGIN-0047' })
    expect(t.m.aiPacks(['opsapp'], 'p1')).toEqual([])
    t.install({ ...lib, version: '1.0.0' })
    expect(t.m.list().find((p) => p.id === 'opsapp')?.requires?.[0]).toMatchObject({ state: 'old', have: '1.0.0' })
    t.install(lib)
    expect(t.m.list().find((p) => p.id === 'opsapp')).toMatchObject({ active: true, requires: [{ id: 'jiralib', state: 'ok', name: '지라' }] })
    // 끄기 전에 누가 필요로 하는지 알 수 있다. 끄면 쉰다
    expect(await t.ui('plugin.dependents', { id: 'jiralib' })).toEqual([{ id: 'opsapp', name: '운영' }])
    await t.ui('plugin.enable', { id: 'jiralib', on: false })
    expect(t.m.list().find((p) => p.id === 'opsapp')).toMatchObject({ active: false, requires: [{ state: 'off' }] })
    await t.ui('plugin.enable', { id: 'jiralib', on: true })
    expect(t.m.list().find((p) => p.id === 'opsapp')?.active).toBe(true)
  })

  it('서로 필요로 하면 둘 다 쉰다. 설치 창에 필요한 것이 보인다', () => {
    const t = setup()
    t.install({ ...lib, requires: { opsapp: '*' } })
    t.install(app)
    expect(t.m.list().filter((p) => p.active)).toEqual([])
    const preview = t.m.inspect(opsDir({ ...app, id: 'opsapp2' }, '안내'))
    expect(preview.requires).toEqual([{ id: 'jiralib', min: '1.1.0', state: 'off', name: '지라', have: '1.2.0' }])
  })

  it('업무가 고른 플러그인에 필요한 것을 함께 넣는다(겹치거나 돌아도 한 번씩)', () => {
    const req: Record<string, string[]> = { a: ['b'], b: ['c', 'a'], c: [] }
    expect(withRequired(['a'], ['a', 'b', 'c', 'd'], (id) => req[id] ?? [])).toEqual(['a', 'b', 'c'])
    // 설치되지 않은 것은 넣지 않는다
    expect(withRequired(['a'], ['a', 'c'], (id) => req[id] ?? [])).toEqual(['a'])
  })
})
