// 아티팩트(artifacts): 만들고 고치면 판이 쌓이고, 앞의 판으로 되돌리며, 앱을 다시 켜도 남는다. 화면은 격리된 프레임에서 돈다
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { registerArtifacts } from '../src/main/artifacts/module'
import { ARTIFACT_MAX_CHARS, ARTIFACT_MAX_VERSIONS, ArtifactStore } from '../src/main/artifacts/store'
import { CommandRegistry } from '../src/main/core/commands'
import { LinkRegistry } from '../src/main/core/links'
import { ARTIFACT_PAGE, artifactCsp, VIEWER_CSP, ViewerAssets } from '../src/main/files/viewer-assets'
import type { ArtifactInfo } from '../src/shared/api'
import { makeLogger, tmp } from './helpers'
import { codeOf } from './sync-helpers'

const secrets = (o = { on: true, bad: false }) => ({
  available: () => o.on,
  encrypt: (t: string) => Buffer.from(`K1:${t}`).toString('base64'),
  decrypt: (b: string) => {
    if (o.bad) throw new Error('locked')
    return Buffer.from(b, 'base64').toString().slice(3)
  },
})

function store(dir = join(tmp(), 'artifacts'), s = secrets()) {
  const logs = tmp()
  const logger = makeLogger(logs)
  const logText = () => readdirSync(logs).map((f) => readFileSync(join(logs, f), 'utf8')).join('')
  const events: { id: string; project: string; deleted?: true }[] = []
  let at = 1000
  const st = new ArtifactStore({ dir, secrets: s, log: logger.module('artifact'), changed: (e) => events.push(e), now: () => ++at })
  return { st, dir, events, logger, logText }
}

const ai = { by: 'ai' as const, project: 'default', thread: 'aaaaaaaaaaaa', run: 'bbbbbbbbbbbb' }

describe('아티팩트 저장소', () => {
  it('고치면 새 판이 쌓이고, 앞의 판을 읽고, 되돌리면 그 내용으로 새 판이 생긴다. 다시 켜도 남고 파일에는 내용이 그대로 보이지 않는다', () => {
    const { st, dir, events } = store()
    const x = st.create({ title: ' 월간\n보고 ', kind: 'html', content: '<h1>하나</h1>' }, ai)
    expect(x).toMatchObject({ title: '월간 보고', project: 'default', thread: 'aaaaaaaaaaaa', versions: [{ n: 1, by: 'ai', run: 'bbbbbbbbbbbb' }] })
    st.update({ id: x.id, edits: [{ find: '하나', replace: '둘 $& $1' }] }, { ...ai, run: 'cccccccccccc' })
    expect(st.read(x.id).content).toBe('<h1>둘 $& $1</h1>')
    expect(st.read(x.id, 1).content).toBe('<h1>하나</h1>')
    st.restore(x.id, 1)
    expect(st.read(x.id)).toMatchObject({ version: 3, content: '<h1>하나</h1>' })
    expect(st.info(x.id)!.versions[2]).toMatchObject({ by: 'user', from: 1 })
    // 지금 판으로 되돌리면 아무 일도 없다
    expect(st.restore(x.id, 3).versions).toHaveLength(3)
    // 이름만 바꾸면 판은 그대로
    expect(st.update({ id: x.id, title: '새 이름' }, { by: 'user' }).versions).toHaveLength(3)
    expect(events).toHaveLength(4)

    const again = store(dir).st
    expect(again.read(x.id, 2).content).toBe('<h1>둘 $& $1</h1>')
    expect(again.list()[0].title).toBe('새 이름')
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f), 'utf8')).not.toMatch(/하나|새 이름/)

    again.remove(x.id)
    expect(readdirSync(dir).filter((f) => f.startsWith(x.id))).toEqual([])
    expect(codeOf(() => again.read(x.id))).toBe('ARTIFACT-0001')
  })

  it('찾는 글이 없거나 여러 번 나오면 고치지 않고, 너무 크면 거절한다', () => {
    const { st } = store()
    const x = st.create({ title: 'a', kind: 'code', lang: 'python', content: 'x = 1\ny = 1\n' }, ai)
    expect(x.lang).toBe('python')
    expect(codeOf(() => st.update({ id: x.id, edits: [{ find: 'y = 1', replace: 'y = 2' }, { find: 'z', replace: '' }] }, ai))).toBe('ARTIFACT-0002')
    expect(codeOf(() => st.update({ id: x.id, edits: [{ find: ' = 1', replace: '' }] }, ai))).toBe('ARTIFACT-0002')
    expect(codeOf(() => st.update({ id: x.id, content: 'a'.repeat(ARTIFACT_MAX_CHARS + 1) }, ai))).toBe('ARTIFACT-0003')
    expect(codeOf(() => st.read(x.id, 9))).toBe('ARTIFACT-0001')
    expect(st.read(x.id)).toMatchObject({ version: 1, content: 'x = 1\ny = 1\n' })
  })

  it('판이 한도를 넘으면 오래된 것부터 지우고, 번호는 이어진다', () => {
    const { st, dir } = store()
    const x = st.create({ title: 'a', kind: 'svg', content: '0' }, ai)
    for (let i = 1; i <= ARTIFACT_MAX_VERSIONS; i++) st.update({ id: x.id, content: String(i) }, ai)
    const v = st.info(x.id)!.versions
    expect(v).toHaveLength(ARTIFACT_MAX_VERSIONS)
    expect([v[0].n, v.at(-1)!.n]).toEqual([2, ARTIFACT_MAX_VERSIONS + 1])
    expect(existsSync(join(dir, `${x.id}-1.json`))).toBe(false)
  })

  it('잠글 수 없는 기기에서는 파일에 남기지 않고, 풀 수 없으면 목록을 덮지 않고 옆에 남긴다', () => {
    const off = store(undefined, secrets({ on: false, bad: false }))
    const y = off.st.create({ title: 'a', kind: 'markdown', content: '# 글' }, ai)
    expect(off.st.read(y.id).content).toBe('# 글')
    expect(existsSync(join(off.dir, 'index.json'))).toBe(false)

    const on = store()
    const x = on.st.create({ title: 'a', kind: 'markdown', content: '# 글' }, ai)
    const before = JSON.parse(readFileSync(join(on.dir, 'index.json'), 'utf8')).sealed
    const bad = store(on.dir, secrets({ on: true, bad: true }))
    expect(bad.st.list()).toEqual([])
    expect(bad.logText()).toContain('ARTIFACT-0004')
    expect(JSON.parse(readFileSync(join(on.dir, 'index.unread.json'), 'utf8')).sealed).toBe(before)
    // 한 판의 파일이 깨지면 그 판만 읽지 못한다
    on.st.update({ id: x.id, content: '둘' }, ai)
    writeFileSync(join(on.dir, `${x.id}-1.json`), '{"v":1}')
    expect(codeOf(() => on.st.read(x.id, 1))).toBe('ARTIFACT-0004')
    expect(on.st.read(x.id).content).toBe('둘')
  })
})

describe('아티팩트 명령', () => {
  function setup() {
    const { st, logger } = store()
    const commands = new CommandRegistry(logger)
    const links = new LinkRegistry()
    const shown: { id: string; title: string; work: boolean }[] = []
    const saved: [string, string][] = []
    registerArtifacts(commands, links, st, {
      from: (term) => (term === 'agent-bbbbbbbbbbbb' ? { project: 'default', thread: 'aaaaaaaaaaaa', run: 'bbbbbbbbbbbb' } : { project: 'default' }),
      show: (e) => shown.push(e),
      saveFile: async (name, text) => (saved.push([name, text]), true),
    })
    return { st, commands, links, shown, saved }
  }

  it('AI가 만들면 승인 없이 실행의 대화에 묶여 화면에 뜨고, 돌려받은 링크는 제목으로 풀린다', async () => {
    const { commands, links, shown, st } = setup()
    const r = (await commands.execute('artifact.create', { title: '달력', kind: 'html', content: '<p>1</p>' }, { opId: 'o', source: 'ai', term: 'agent-bbbbbbbbbbbb' })) as { id: string; link: string; version: number }
    expect(r).toMatchObject({ link: `krillspace://artifact/${r.id}`, version: 1 })
    expect(st.info(r.id)).toMatchObject({ thread: 'aaaaaaaaaaaa', versions: [{ run: 'bbbbbbbbbbbb' }] })
    expect(await links.resolve(r.link)).toMatchObject({ exists: true, title: '달력' })
    await commands.execute('artifact.update', { id: r.id, edits: [{ find: '1', replace: '2' }] }, { opId: 'o', source: 'ai', term: 't1' })
    expect(shown).toEqual([
      { id: r.id, title: '달력', work: true },
      { id: r.id, title: '달력', work: false },
    ])
    // AI의 목록에는 내용도 판 기록도 없다
    expect(await commands.execute('artifact.list', {}, { opId: 'o', source: 'ai' })).toEqual([expect.objectContaining({ id: r.id, version: 2 })])
    expect(((await commands.execute('artifact.list', { project: 'default' }, { opId: 'o', source: 'ui' })) as ArtifactInfo[])[0].versions).toHaveLength(2)
  })

  it('지우기·되돌리기·이름 바꾸기·저장은 사람만 한다', async () => {
    const { commands, st, saved } = setup()
    const x = st.create({ title: 'a/b: 표', kind: 'code', lang: 'python', content: 'x' }, ai)
    for (const [id, args] of [['artifact.remove', {}], ['artifact.restore', { version: 1 }], ['artifact.rename', { title: 'z' }], ['artifact.save', {}]] as const)
      await expect(commands.execute(id, { id: x.id, ...args }, { opId: 'o', source: 'ai' })).rejects.toThrow()
    await commands.execute('artifact.save', { id: x.id }, { opId: 'o', source: 'ui' })
    expect(saved).toEqual([['a b 표.py', 'x']])
    await commands.execute('artifact.rename', { id: x.id, title: 'z' }, { opId: 'o', source: 'ui' })
    expect(st.info(x.id)!.title).toBe('z')
    await expect(commands.execute('artifact.update', { id: x.id }, { opId: 'o', source: 'ui' })).rejects.toThrow()
  })
})

describe('아티팩트 칸의 CSP', () => {
  it('아티팩트 페이지만 자기 안의 스크립트를 돌리고, 바깥으로는 아무것도 보내지 못한다. 문서 뷰어는 그대로다', () => {
    const dir = join(tmp(), 'viewer')
    const csp = artifactCsp('krillspace-viewer:')
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain('sandbox allow-scripts')
    expect(csp).not.toMatch(/connect-src|allow-same-origin|https?:|\*/)
    expect(VIEWER_CSP).not.toContain("script-src krillspace-viewer: 'unsafe-inline'")
    expect(ARTIFACT_PAGE).toBe('artifact.html')
    expect(codeOf(() => new ViewerAssets(dir).serve('krillspace-viewer://app/artifact.html'))).toBe('PREVIEW-0007')
  })
})
