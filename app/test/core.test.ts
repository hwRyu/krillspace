import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AppError, CODES } from '../src/shared/codes'
import { CommandRegistry } from '../src/main/core/commands'
import { loadOrCreateDevice, type Protector } from '../src/main/core/device'
import { LinkRegistry, findLinks, makeLink } from '../src/main/core/links'
import { describeCause, shortFrame } from '../src/main/core/log'
import { SearchRegistry } from '../src/main/core/search'
import { JsonFile } from '../src/main/core/store'
import { makeLogger, tmp } from './helpers'

const ctx = { opId: 'op1', source: 'ui' as const }

describe('명령', () => {
  function setup() {
    const logger = makeLogger()
    const commands = new CommandRegistry(logger)
    commands.register({
      id: 'demo.echo',
      title: '되돌려주기',
      module: 'demo',
      readOnly: true,
      args: z.object({ text: z.string() }),
      run: (a) => a.text,
    })
    commands.register({
      id: 'demo.boom',
      title: '예외',
      module: 'demo',
      readOnly: false,
      args: z.object({}),
      run: () => {
        throw new Error('본문이 섞인 메시지: 비밀 회의 /Users/someone/secret.md')
      },
    })
    return { logger, commands }
  }

  it('실행 결과를 돌려주고 작업 ID와 걸린 시간을 기록한다', async () => {
    const { logger, commands } = setup()
    expect(await commands.execute('demo.echo', { text: 'hi' }, ctx)).toBe('hi')
    const [l] = logger.query({ event: 'command.finished' })
    expect(l).toMatchObject({ module: 'demo', command: 'demo.echo', opId: 'op1', source: 'ui', level: 'info' })
    expect(l.ms).toBeTypeOf('number')
  })

  it('CORE-0001 등록되지 않은 명령', async () => {
    const { logger, commands } = setup()
    await expect(commands.execute('nope.x', {}, ctx)).rejects.toMatchObject({ code: 'CORE-0001' })
    expect(logger.query({ code: 'CORE-0001' })).toHaveLength(1)
  })

  it('CORE-0002 인자 형식 오류: 값이 아니라 위치와 종류만 기록한다', async () => {
    const { logger, commands } = setup()
    await expect(commands.execute('demo.echo', { text: 12345 }, ctx)).rejects.toMatchObject({ code: 'CORE-0002' })
    const [l] = logger.query({ code: 'CORE-0002' })
    expect(l.issues).toEqual([{ path: 'text', kind: 'invalid_type' }])
    expect(JSON.stringify(l)).not.toContain('12345')
  })

  it('CORE-0003 분류되지 않은 예외: 메시지는 기록하지 않고 위치만 남긴다', async () => {
    const { logger, commands } = setup()
    await expect(commands.execute('demo.boom', {}, ctx)).rejects.toMatchObject({ code: 'CORE-0003' })
    const [l] = logger.query({ code: 'CORE-0003' })
    expect(l.level).toBe('error')
    expect(l.cause?.name).toBe('Error')
    expect(l.cause?.frames.length).toBeGreaterThan(0)
    const raw = JSON.stringify(l)
    expect(raw).not.toContain('비밀')
    expect(raw).not.toContain('/Users/someone')
  })

  it('명령 목록과 인자 스키마를 내준다', () => {
    const { commands } = setup()
    expect(commands.list().map((c) => c.id)).toEqual(['demo.echo', 'demo.boom'])
    expect(commands.schemaOf('demo.echo')).toMatchObject({ type: 'object', required: ['text'] })
  })
})

describe('로그', () => {
  it('한 줄에 사건 하나, 필수 필드를 갖는다', () => {
    const dir = tmp()
    const logger = makeLogger(dir)
    logger.module('note').info('note.saved', { note: 'n1', bytes: 10, opId: 'op9' })
    const file = readdirSync(dir).find((f) => f.endsWith('.jsonl'))!
    const line = JSON.parse(readFileSync(join(dir, file), 'utf8').trim())
    expect(line).toMatchObject({ level: 'info', module: 'note', event: 'note.saved', device: 'testdevice0000ab', note: 'n1', opId: 'op9' })
    expect(line.ts).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/)
    expect(line.runId).toHaveLength(8)
    expect(line.v).toEqual({ app: '0.0.0', protocol: 1, format: 1 })
  })

  it('debug는 모듈별로 켠 것만 남는다', () => {
    const logger = makeLogger()
    logger.module('note').debug('note.saved', {})
    expect(logger.query({ event: 'note.saved' })).toHaveLength(0)
    logger.setDebug('note', true)
    logger.module('note').debug('note.saved', {})
    logger.module('core').debug('command.finished', {})
    expect(logger.query({ level: 'debug', event: 'note.saved' })).toHaveLength(1)
    expect(logger.query({ level: 'debug', event: 'command.finished' })).toHaveLength(0)
  })

  it('밖에서 온 문자열은 길이를 제한한다', () => {
    const logger = makeLogger()
    logger.module('core').warn('ipc.blocked', { peerText: 'x'.repeat(500) })
    expect(logger.query({ event: 'ipc.blocked' })[0].peerText).toHaveLength(120)
  })

  it('보관 기간이 지난 파일과 용량을 넘는 오래된 파일을 지운다', () => {
    const dir = tmp()
    const now = new Date('2026-12-20T10:00:00Z')
    writeFileSync(join(dir, '2026-12-01.jsonl'), '{}\n')
    writeFileSync(join(dir, '2026-12-10.jsonl'), '{}\n')
    const logger = makeLogger(dir, () => now)
    logger.prune()
    expect(existsSync(join(dir, '2026-12-01.jsonl'))).toBe(false)
    expect(existsSync(join(dir, '2026-12-10.jsonl'))).toBe(true)
  })

  it('조건으로 걸러 새것부터 돌려준다', () => {
    const logger = makeLogger()
    const m = logger.module('note')
    m.info('note.saved', { note: 'a' })
    m.warn('note.conflict', { note: 'b', code: 'NOTE-0005' })
    m.error('note.failed', { note: 'a', code: 'NOTE-0003' })
    expect(logger.query({ level: 'warn' }).map((l) => l.code)).toEqual(['NOTE-0003', 'NOTE-0005'])
    expect(logger.query({ note: 'a' }).map((l) => l.event)).toEqual(['note.failed', 'note.saved'])
    expect(logger.query({ limit: 1 })).toHaveLength(1)
  })

  it('스택 위치에서 절대 경로를 줄인다', () => {
    expect(shortFrame('    at run (/Users/alice/Desktop/repo/app/src/main/notes/vault.ts:10:5)')).toBe('at run (notes/vault.ts:10:5)')
    expect(shortFrame('at f (C:\\Users\\alice\\app\\src\\main\\index.ts:1:1)')).toBe('at f (main\\index.ts:1:1)')
    expect(describeCause(Object.assign(new Error('x'), { code: 'ENOSPC' })).sysCode).toBe('ENOSPC')
  })
})

describe('링크', () => {
  it('글 안의 주소를 찾는다', () => {
    const a = makeLink('note', 'n1')
    expect(findLinks(`참고: [회의록](${a}), 또 ${a} 그리고 krillspace://file/abc-1.`)).toEqual([a, 'krillspace://file/abc-1'])
  })

  it('역참조를 유지한다', () => {
    const links = new LinkRegistry()
    const titles: Record<string, string> = { n1: '하나', n2: '둘', n3: '셋' }
    links.registerType({ type: 'note', resolve: (id) => ({ exists: id in titles, title: titles[id] ?? '' }) })
    const [l1, l2, l3] = ['n1', 'n2', 'n3'].map((i) => makeLink('note', i))
    links.setSource(l2, `[하나](${l1})`)
    links.setSource(l3, `${l1} ${l2} ${l3}`)
    expect(links.backlinks(l1).map((t) => t.title).sort()).toEqual(['둘', '셋'])
    expect(links.backlinks(l3)).toEqual([]) // 자기 자신은 세지 않는다
    links.setSource(l3, '링크를 지움')
    expect(links.backlinks(l1).map((t) => t.id)).toEqual(['n2'])
    links.setSource(l2, null)
    expect(links.backlinks(l1)).toEqual([])
  })

  it('CORE-0009 알 수 없는 링크 종류, CORE-0010 형식 오류', () => {
    const links = new LinkRegistry()
    expect(() => links.resolve('krillspace://thread/t1')).toThrowError(expect.objectContaining({ code: 'CORE-0009' }))
    expect(() => links.resolve('https://example.com')).toThrowError(expect.objectContaining({ code: 'CORE-0010' }))
  })
})

describe('통합 검색', () => {
  it('제공자 결과를 점수순으로 모은다', async () => {
    const s = new SearchRegistry()
    s.registerProvider({ id: 'a', search: () => [{ provider: 'a', link: 'krillspace://note/1', title: 'A', score: 1 }] })
    s.registerProvider({ id: 'b', search: async () => [{ provider: 'b', link: 'krillspace://file/2', title: 'B', score: 5 }] })
    expect((await s.search('x')).map((h) => h.title)).toEqual(['B', 'A'])
    expect(await s.search('  ')).toEqual([])
  })
})

describe('상태 파일', () => {
  it('STORE-0002 손상된 파일은 .corrupt로 남기고 기본값으로 시작한다', () => {
    const dir = tmp()
    const logger = makeLogger()
    const path = join(dir, 'settings.json')
    writeFileSync(path, '{ 깨진 JSON')
    const f = new JsonFile(path, () => ({ a: 1 }), logger.module('core'))
    expect(f.read()).toEqual({ a: 1 })
    expect(existsSync(path + '.corrupt')).toBe(true)
    expect(logger.query({ code: 'STORE-0002' })).toHaveLength(1)
    f.write({ a: 2 })
    expect(f.read()).toEqual({ a: 2 })
  })

  it('STORE-0001 읽기 실패, STORE-0003 쓰기 실패', () => {
    const dir = tmp()
    const logger = makeLogger()
    // 폴더를 파일처럼 읽고, 파일 아래에 쓰려 하면 실패한다
    const asDir = new JsonFile(dir, () => ({}), logger.module('core'))
    expect(() => asDir.read()).toThrowError(expect.objectContaining({ code: 'STORE-0001' }))
    writeFileSync(join(dir, 'file'), 'x')
    const under = new JsonFile(join(dir, 'file', 'x.json'), () => ({}), logger.module('core'))
    expect(() => under.write({})).toThrowError(expect.objectContaining({ code: 'STORE-0003' }))
    expect(logger.query({ code: 'STORE-0001' })).toHaveLength(1)
    expect(logger.query({ code: 'STORE-0003' })).toHaveLength(1)
  })
})

describe('기기 키', () => {
  const xor: Protector = {
    available: () => true,
    encrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)),
    decrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)),
  }

  it('처음에는 만들고, 다음에는 같은 키를 읽는다', () => {
    const path = join(tmp(), 'device.json')
    const logger = makeLogger()
    const a = loadOrCreateDevice(path, xor, logger.module('core'))
    const b = loadOrCreateDevice(path, xor, logger.module('core'))
    expect(a.created).toBe(true)
    expect(b.created).toBe(false)
    expect(b.id).toBe(a.id)
    expect(a.id).toHaveLength(16)
    expect(a.sign(new Uint8Array([1, 2, 3]))).toHaveLength(64)
    // 개인 키가 평문으로 저장되지 않는다
    const saved = JSON.parse(readFileSync(path, 'utf8'))
    expect(Object.keys(saved).sort()).toEqual(['createdAt', 'encPriv', 'encPrivX', 'pub', 'pubX', 'v'])
    // 키 교환용 키도 다시 읽으면 같다
    expect(a.boxPublicKey).toHaveLength(32)
    expect(Buffer.from(b.boxPublicKey).equals(Buffer.from(a.boxPublicKey))).toBe(true)
  })

  it('4단계 전에 만든 기기 파일에는 서명 키를 그대로 두고 키 교환용 키만 더한다', () => {
    const path = join(tmp(), 'device.json')
    const logger = makeLogger()
    const a = loadOrCreateDevice(path, xor, logger.module('core'))
    const { pubX: _p, encPrivX: _e, ...old } = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, JSON.stringify(old))
    const b = loadOrCreateDevice(path, xor, logger.module('core'))
    const c = loadOrCreateDevice(path, xor, logger.module('core'))
    expect(b.created).toBe(false)
    expect(b.id).toBe(a.id)
    expect(b.boxPublicKey).toHaveLength(32)
    expect(Buffer.from(c.boxPublicKey).equals(Buffer.from(b.boxPublicKey))).toBe(true)
  })

  it('CRYPTO-0001 키 저장소를 쓸 수 없으면 만들지 않는다', () => {
    const logger = makeLogger()
    expect(() => loadOrCreateDevice(join(tmp(), 'd.json'), { ...xor, available: () => false }, logger.module('core'))).toThrowError(
      expect.objectContaining({ code: 'CRYPTO-0001' }),
    )
  })

  it('CRYPTO-0002 복호화하지 못하면 새 키를 만들고 옛 키의 지문을 남긴다', () => {
    const path = join(tmp(), 'device.json')
    const logger = makeLogger()
    const a = loadOrCreateDevice(path, xor, logger.module('core'))
    const broken: Protector = { ...xor, decrypt: () => { throw new Error('키체인 초기화') } }
    const b = loadOrCreateDevice(path, broken, logger.module('core'))
    expect(b.id).not.toBe(a.id)
    expect(b.created).toBe(true)
    expect(JSON.parse(readFileSync(path, 'utf8')).replaced).toEqual([a.id])
    expect(logger.query({ code: 'CRYPTO-0002' })).toHaveLength(1)
  })
})

describe('오류 코드 목록', () => {
  it('모든 코드가 영역-번호 형식이고 네 항목을 갖는다', () => {
    for (const [code, info] of Object.entries(CODES)) {
      expect(code).toMatch(/^(NOTE|SEARCH|TERM|CHAT|CORE|MCP|SYNC|NET|MEMBER|CRYPTO|PREVIEW|PLUGIN|CONN|CAL|TASK|AGENT|STORE|UPDATE|DB|FS|BACKUP|MOBILE|ARTIFACT|WEB)-\d{4}$/)
      for (const k of ['meaning', 'when', 'check', 'user'] as const) expect(info[k].length).toBeGreaterThan(3)
    }
    expect(new AppError('NOTE-0001', { note: 'x' }).serialize()).toMatchObject({ code: 'NOTE-0001', retryable: false, context: { note: 'x' } })
  })
})
