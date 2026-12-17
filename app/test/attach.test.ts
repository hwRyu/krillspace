// 첨부 파일(보관, 기기 사이 전송, 메시지에 싣기)과 #채널·#공유노트 링크. 기기 사이는 메모리 안의 연결망으로 잇는다.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ChannelInfo, ChatFileHit, ChatMessage, ChatPage, SearchHit, StagedFile, WsNoteInfo } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { cleanFileName, sniffImage } from '../src/main/chat/module'
import { segDoc, segOf } from '../src/main/chat/view'
import { BLOB_CHUNK, openBlob, sealBlob, sealedSize } from '../src/main/format/blob'
import { BlobStore, CHUNK_BYTES } from '../src/main/sync/blobs'
import { findMentions, parseRefs } from '../src/shared/mentions'
import { makeLogger, tmp } from './helpers'
import { team, type App } from './app-helpers'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8])
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const codeOf = async (p: Promise<unknown>) => p.then(() => undefined, (e) => (e instanceof AppError ? e.code : String(e)))

async function setup() {
  const t = await team(['a', 'b', 'c'], ['민수', '지영', '철수'])
  const [a, b, c] = t.apps
  const ch = await a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
  await t.sync()
  const stage = (who: App, name: string, bytes: Uint8Array, type?: string) => who.run<StagedFile>('chat.stageFile', { ws: t.ws, name, type, data: b64(bytes) })
  const post = async (who: App, text: string, files?: string[], thread?: string) => {
    const m = await who.run<ChatMessage>('chat.post', { ws: t.ws, channel: ch.id, text, files, thread })
    await t.sync()
    return m
  }
  const msg = async (who: App, id: string) => (await who.run<ChatMessage[]>('chat.thread', { ws: t.ws, message: id })).find((m) => m.id === id)!
  /** 받는 동안 연결망을 돌린다 */
  const during = async <T>(p: Promise<T>, who: App[] = t.apps): Promise<T> => {
    let done = false
    const q = p.finally(() => (done = true))
    q.catch(() => {})
    for (let i = 0; i < 200 && !done; i++) await t.sync(who, 1)
    return q
  }
  const blobDir = (who: App) => join(who.root, t.ws, 'blobs')
  return { ...t, a, b, c, ch, stage, post, msg, during, blobDir }
}

describe('파일 보관소', () => {
  it('내용의 해시로 보관하고, 조각으로 읽으며, 받은 것은 해시가 맞을 때만 둔다', async () => {
    const dir = tmp()
    const store = new BlobStore(join(dir, 'blobs'), makeLogger().module('sync'), 'ws')
    const bytes = new Uint8Array(randomBytes(CHUNK_BYTES + 1000))
    const { hash, size } = store.put(bytes)
    expect(hash).toBe(sha(bytes))
    expect(size).toBe(bytes.length)
    expect(store.has(hash)).toBe(true)
    expect(store.read(hash, 0, CHUNK_BYTES)!.length).toBe(CHUNK_BYTES)
    expect(store.read(hash, CHUNK_BYTES, CHUNK_BYTES)!.length).toBe(1000)
    expect(Buffer.from(store.readAll(hash, 1 << 20)!).equals(Buffer.from(bytes))).toBe(true)
    expect(store.readAll(hash, 10)).toBeUndefined()
    expect(store.read('0'.repeat(64), 0, 10)).toBeUndefined()
    expect(store.has('../../etc/passwd')).toBe(false)

    // 받은 것: 해시가 다르면 버린다
    const other = new Uint8Array(randomBytes(500))
    const bad = store.incoming(sha(other), 500)
    bad.write(new Uint8Array(500))
    expect(bad.finish()).toBe(false)
    expect(store.has(sha(other))).toBe(false)
    const good = store.incoming(sha(other), 500)
    expect(good.write(other)).toBe(true)
    expect(good.finish()).toBe(true)
    expect(store.has(sha(other))).toBe(true)
    // 받다 만 파일이 남지 않는다
    expect(readdirSync(join(dir, 'blobs')).filter((f) => f.endsWith('.part'))).toEqual([])
  })

  it('파일을 복사해 넣는다. 없는 파일은 CHAT-0008, 너무 크면 CHAT-0009', async () => {
    const dir = tmp()
    const store = new BlobStore(join(dir, 'blobs'), makeLogger().module('sync'), 'ws')
    const src = join(dir, '보고서.bin')
    const bytes = new Uint8Array(randomBytes(300_000))
    writeFileSync(src, bytes)
    expect(await store.importFile(src)).toEqual({ hash: sha(bytes), size: bytes.length })
    expect(await codeOf(store.importFile(join(dir, '없음.bin')))).toBe('CHAT-0008')
    expect(await codeOf(store.importFile(dir))).toBe('CHAT-0008')
    expect(await codeOf(store.importFile(src, 1000))).toBe('CHAT-0009')
    expect(readdirSync(join(dir, 'blobs')).filter((f) => f.endsWith('.part'))).toEqual([])
  })

  it('보관소에 쓰지 못하면 CHAT-0013', async () => {
    const dir = tmp()
    // blobs 자리에 파일이 있어 폴더를 만들 수 없다
    writeFileSync(join(dir, 'blobs'), 'x')
    const log = makeLogger()
    const store = new BlobStore(join(dir, 'blobs'), log.module('sync'), 'ws')
    const code = (fn: () => unknown) => {
      try {
        fn()
      } catch (e) {
        return e instanceof AppError ? e.code : String(e)
      }
      return undefined
    }
    expect(code(() => store.put(new Uint8Array(3)))).toBe('CHAT-0013')
    expect(code(() => store.incoming('a'.repeat(64), 3))).toBe('CHAT-0013')
    expect(log.query({ code: 'CHAT-0013' }).map((r) => r['op'])).toEqual(expect.arrayContaining(['put', 'receive']))

    // 저장할 곳에 쓰지 못할 때도 같다. 없는 것을 저장하려 하면 CHAT-0011
    const ok = new BlobStore(join(dir, 'ok'), log.module('sync'), 'ws')
    const { hash } = ok.put(new Uint8Array(3))
    expect(code(() => ok.copyTo(hash, join(dir, '없는폴더', 'a.bin')))).toBe('CHAT-0013')
    expect(code(() => ok.copyTo('b'.repeat(64), join(dir, 'a.bin')))).toBe('CHAT-0011')
  })

  it('파일 이름에서 경로와 제어 문자를 떼고, 그림은 바이트로 알아본다', () => {
    expect(cleanFileName('C:\\Users\\me\\견적서.xlsx')).toBe('견적서.xlsx')
    expect(cleanFileName('../../etc/passwd')).toBe('passwd')
    expect(cleanFileName('a\u0000b\n.txt')).toBe('ab.txt')
    expect(cleanFileName('..')).toBe('파일')
    expect(sniffImage(PNG)).toBe('image/png')
    expect(sniffImage(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeUndefined()
  })
})

describe('첨부', () => {
  it('붙여넣은 그림을 글 없이 올리면, 받는 쪽은 썸네일을 바로 보고 원본은 열 때 받는다. 로그에 파일 이름이 없다', async () => {
    const t = await setup()
    const f = await t.stage(t.a, '화면 캡처.png', PNG, 'image/png')
    expect(f).toMatchObject({ name: '화면 캡처.png', size: PNG.length, type: 'image/png', image: true })
    expect(f.thumb).toBeTruthy()
    // 보관하는 것은 파일마다 만든 키로 잠근 바이트다. 이름은 잠근 바이트의 해시이고, 키는 화면으로 나가지 않는다
    expect(f.id).toMatch(/^[0-9a-f]{64}$/)
    expect(f.id).not.toBe(sha(PNG))
    expect(Object.keys(f).sort()).toEqual(['id', 'image', 'name', 'size', 'thumb', 'type'])
    const stored = readFileSync(join(t.blobDir(t.a), f.id))
    expect(sha(stored)).toBe(f.id)
    expect(stored.length).toBe(sealedSize(PNG.length))
    expect(stored.includes(Buffer.from(PNG).subarray(0, 8))).toBe(false)
    const m = await t.post(t.a, '', [f.id])
    expect(m.text).toBe('')
    expect(m.files).toEqual([{ name: '화면 캡처.png', size: PNG.length, type: 'image/png', image: true, thumb: f.thumb, state: 'ready' }])

    // 받는 쪽: 메시지와 썸네일은 왔고 원본은 아직 없다
    const got = await t.msg(t.b, m.id)
    expect(got.files[0]).toMatchObject({ name: '화면 캡처.png', thumb: f.thumb, state: 'missing' })
    expect(existsSync(join(t.blobDir(t.a), f.id))).toBe(true)
    expect(existsSync(join(t.blobDir(t.b), f.id))).toBe(false)

    // 열면 받아 온다
    t.b.events.length = 0
    const data = await t.during(t.b.run<{ type: string; data: string } | null>('chat.fileData', { ws: t.ws, message: m.id, index: 0 }))
    expect(data).toEqual({ type: 'image/png', data: b64(PNG) })
    expect((await t.msg(t.b, m.id)).files[0].state).toBe('ready')
    expect(t.b.logger.query({ event: 'blob.fetched' })[0]).toMatchObject({ bytes: sealedSize(PNG.length), tried: 1 })
    // 받은 쪽에도 잠긴 바이트만 있다
    expect(readFileSync(join(t.blobDir(t.b), f.id)).equals(stored)).toBe(true)

    // 올려 둔 것은 한 번 쓰면 사라진다. 모르는 첨부는 CHAT-0010
    expect(await t.a.code('chat.post', { ws: t.ws, channel: t.ch.id, text: '또', files: [f.id] })).toBe('CHAT-0010')
    expect(await t.a.code('chat.post', { ws: t.ws, channel: t.ch.id, text: '', files: [] })).toBe('CORE-0002')
    expect(await t.a.code('chat.fileData', { ws: t.ws, message: m.id, index: 3 })).toBe('CHAT-0002')

    for (const n of [t.a, t.b]) {
      const all = JSON.stringify([...n.logger.query({}), ...n.modLog.query({})])
      expect(all).not.toContain('화면')
      expect(all).not.toContain('캡처')
    }
    expect(t.a.modLog.query({ event: 'chat.file.staged' })[0]).toMatchObject({ count: 1, bytes: PNG.length, via: 'paste' })
    expect(t.a.modLog.query({ event: 'chat.posted' }).at(-1)).toMatchObject({ files: 1 })
  })

  it('고른 큰 파일을 스레드에 올리고, 받는 쪽이 여러 조각으로 받아 저장한다. 올린 기기가 꺼져도 받은 기기에서 받는다', async () => {
    const t = await setup()
    const root = await t.post(t.a, '자료 올립니다')
    const bytes = new Uint8Array(randomBytes(CHUNK_BYTES * 2 + 12345))
    const src = join(tmp(), '3분기 실적.xlsx')
    writeFileSync(src, bytes)
    t.a.dialogs.pick = [src]
    const [f] = await t.a.run<StagedFile[]>('chat.pickFiles', { ws: t.ws })
    expect(f).toMatchObject({ name: '3분기 실적.xlsx', size: bytes.length, image: false })
    expect(f.thumb).toBeUndefined()
    const m = await t.post(t.a, '첨부 확인 부탁', [f.id], root.id)
    expect(m.thread).toBe(root.id)

    // b가 저장한다
    const dest = join(tmp(), '받은파일.xlsx')
    t.b.dialogs.save = dest
    expect(await t.during(t.b.run('chat.saveFile', { ws: t.ws, message: m.id, index: 0 }))).toEqual({ saved: true })
    expect(readFileSync(dest).equals(Buffer.from(bytes))).toBe(true)
    expect(t.b.modLog.query({ event: 'chat.file.saved' })[0]).toMatchObject({ bytes: bytes.length })
    // 저장 창을 닫으면 저장하지 않는다
    t.b.dialogs.save = undefined
    expect(await t.b.run('chat.saveFile', { ws: t.ws, message: m.id, index: 0 })).toEqual({ saved: false })

    // 올린 기기가 꺼졌다. c는 가진 기기와 이어져 있지 않으면 CHAT-0011, b와 이으면 b에서 받는다
    await t.a.mgr.shutdown()
    await t.sync([t.b, t.c])
    expect(await codeOf(t.during(t.c.run('chat.saveFile', { ws: t.ws, message: m.id, index: 0 }), [t.b, t.c]))).toBe('CHAT-0011')
    expect(t.c.logger.query({ code: 'CHAT-0011' }).length).toBe(1)
    await t.c.run('sync.addPeer', { ws: t.ws, addr: t.b.addr })
    await t.sync([t.b, t.c])
    t.c.dialogs.save = join(tmp(), 'c.xlsx')
    expect(await t.during(t.c.run('chat.saveFile', { ws: t.ws, message: m.id, index: 0 }), [t.b, t.c])).toEqual({ saved: true })
    expect(readFileSync(t.c.dialogs.save).equals(Buffer.from(bytes))).toBe(true)

    // 파일 이름으로 찾는다
    const hits = await t.b.run<ChatMessage[]>('chat.search', { ws: t.ws, query: '실적' })
    expect(hits.map((h) => h.id)).toEqual([m.id])

    for (const n of [t.a, t.b, t.c]) expect(JSON.stringify([...n.logger.query({}), ...n.modLog.query({})])).not.toContain('실적')
  })

  it('보관된 파일이 상했으면 받은 것을 버리고 CHAT-0012를 남긴다', async () => {
    const t = await setup()
    const bytes = new Uint8Array(randomBytes(5000))
    const f = await t.stage(t.a, 'data.bin', bytes)
    const m = await t.post(t.a, '파일', [f.id])
    writeFileSync(join(t.blobDir(t.a), f.id), randomBytes(sealedSize(5000)))

    expect(await codeOf(t.during(t.b.run('chat.fileData', { ws: t.ws, message: m.id, index: 0 })))).toBe('CHAT-0011')
    expect(t.b.logger.query({ code: 'CHAT-0012' })[0]).toMatchObject({ event: 'blob.rejected', reason: 'hash' })
    expect((await t.msg(t.b, m.id)).files[0].state).toBe('missing')
    expect(readdirSync(t.blobDir(t.b)).length).toBe(0)

    // 크기가 다른 것도 버린다
    writeFileSync(join(t.blobDir(t.a), f.id), randomBytes(100))
    expect(await codeOf(t.during(t.b.run('chat.fileData', { ws: t.ws, message: m.id, index: 0 })))).toBe('CHAT-0011')
    expect(t.b.logger.query({ code: 'CHAT-0012' }).map((r) => r['reason']).sort()).toEqual(['chunk', 'hash'])
    // 올린 기기에서도 상한 것은 풀리지 않는다: 그림으로 넘기지 않고, 저장하려 하면 CHAT-0012
    expect(await t.a.run('chat.fileData', { ws: t.ws, message: m.id, index: 0 })).toBeNull()
    writeFileSync(join(t.blobDir(t.a), f.id), randomBytes(sealedSize(5000)))
    const dest = join(tmp(), 'bad.bin')
    t.a.dialogs.save = dest
    expect(await t.a.code('chat.saveFile', { ws: t.ws, message: m.id, index: 0 })).toBe('CHAT-0012')
    expect(existsSync(dest)).toBe(false)
    expect(t.a.logger.query({ code: 'CHAT-0012' }).every((r) => r['reason'] === 'open')).toBe(true)
  })

  it('첨부의 암호화: 조각 경계에서도 크기가 맞고, 조각을 빼거나 바꾸거나 자르면 풀리지 않는다', () => {
    const key = new Uint8Array(randomBytes(32))
    for (const n of [0, 1, BLOB_CHUNK - 1, BLOB_CHUNK, BLOB_CHUNK + 1, BLOB_CHUNK * 2, BLOB_CHUNK * 2 + 7]) {
      const plain = new Uint8Array(randomBytes(n))
      const sealed = sealBlob(key, plain)
      expect(sealed.length).toBe(sealedSize(n))
      expect(Buffer.from(openBlob(key, sealed)!).equals(Buffer.from(plain))).toBe(true)
      expect(openBlob(new Uint8Array(randomBytes(32)), sealed)).toBeUndefined()
    }
    const sealed = sealBlob(key, new Uint8Array(randomBytes(BLOB_CHUNK * 2 + 7)))
    const piece = BLOB_CHUNK + 16
    // 끝을 잘라 낸다(조각 단위로도), 조각의 순서를 바꾼다, 한 바이트를 고친다
    expect(openBlob(key, sealed.subarray(0, sealed.length - 1))).toBeUndefined()
    expect(openBlob(key, sealed.subarray(0, piece * 2))).toBeUndefined()
    expect(openBlob(key, sealed.subarray(0, piece))).toBeUndefined()
    expect(openBlob(key, Buffer.concat([sealed.subarray(piece, piece * 2), sealed.subarray(0, piece), sealed.subarray(piece * 2)]))).toBeUndefined()
    const flipped = Uint8Array.from(sealed)
    flipped[piece + 3] ^= 1
    expect(openBlob(key, flipped)).toBeUndefined()
  })

  it('그림이 아닌 파일은 화면에 바이트를 넘기지 않고, 지운 메시지의 첨부는 없으며, 다시 켜도 첨부가 남는다', async () => {
    const t = await setup()
    const html = new TextEncoder().encode('<script>alert(1)</script>')
    // 이름은 그림이지만 내용은 아니다
    const f = await t.stage(t.a, 'fake.png', html, 'image/png')
    expect(f.thumb).toBeUndefined()
    const g = await t.stage(t.a, '메모.txt', new TextEncoder().encode('안녕'))
    const m = await t.post(t.a, '둘', [f.id, g.id])
    expect(m.files.map((x) => x.name)).toEqual(['fake.png', '메모.txt'])
    expect(await t.a.run('chat.fileData', { ws: t.ws, message: m.id, index: 0 })).toBeNull()

    // 다시 켠다
    await t.b.mgr.shutdown()
    const b2 = t.mk('b', t.b.root)
    await b2.run('sync.addPeer', { ws: t.ws, addr: t.a.addr })
    await t.sync([t.a, b2, t.c])
    const again = (await b2.run<ChatPage>('chat.messages', { ws: t.ws, channel: t.ch.id })).messages.find((x) => x.id === m.id)!
    expect(again.files.map((x) => [x.name, x.state])).toEqual([
      ['fake.png', 'missing'],
      ['메모.txt', 'missing'],
    ])

    await t.a.run('chat.delete', { ws: t.ws, message: m.id })
    await t.sync([t.a, b2, t.c])
    expect((await t.msg(t.c, m.id)).files).toEqual([])
    expect(await t.c.code('chat.fileData', { ws: t.ws, message: m.id, index: 0 })).toBe('CHAT-0002')
  })

  it('AI는 첨부를 올리거나 받을 수 없고, 메시지를 읽을 때 썸네일은 받지 않는다. 너무 큰 붙여넣기는 CHAT-0009', async () => {
    const t = await setup()
    await t.a.run('ws.setAi', { ws: t.ws, on: true })
    const f = await t.stage(t.a, 'a.png', PNG)
    const m = await t.post(t.a, '그림', [f.id])
    for (const id of ['chat.pickFiles', 'chat.stageFile', 'chat.fileData', 'chat.saveFile']) expect(await t.a.code(id, { ws: t.ws, name: 'x', data: '', message: m.id, index: 0 }, 'ai')).toBe('CORE-0011')
    const page = await t.a.run<ChatPage>('chat.messages', { ws: t.ws, channel: t.ch.id }, 'ai')
    expect(page.messages.at(-1)!.files).toEqual([{ name: 'a.png', size: PNG.length, type: 'image/png', image: true, state: 'ready' }])
    // AI가 임의의 해시를 첨부로 넣을 수 없다
    expect(await codeOf(t.a.run('chat.post', { ws: t.ws, channel: t.ch.id, text: 'x', files: ['0'.repeat(64)] }, 'ai', true))).toBe('CHAT-0010')
    expect(await codeOf(t.a.run('chat.post', { ws: t.ws, channel: t.ch.id, text: 'x', files: ['../x'] }, 'ai', true))).toBe('CORE-0002')

    expect(await t.a.code('chat.stageFile', { ws: t.ws, name: 'big.bin', data: b64(new Uint8Array(10 * 1024 * 1024 + 1)) })).toBe('CHAT-0009')
  })

  it('다른 기기가 보낸 첨부 정보는 모양이 맞을 때만 받는다', async () => {
    const t = await setup()
    const ws = t.a.ws(t.ws)
    const chId = new Uint8Array(Buffer.from(t.ch.id, 'hex'))
    const at = t.clock.now()
    const seg = segOf(at)
    const write = (fs: unknown) => {
      try {
        ws.write(segDoc(chId, seg), { k: 'msg', ch: chId, seg, text: '', at, fs } as never)
      } catch (e) {
        return e instanceof AppError ? e.code : String(e)
      }
      return undefined
    }
    const h = new Uint8Array(32)
    expect(write([{ h, n: 'ok.txt', s: 3 }])).toBeUndefined()
    expect(write([{ h, n: '../evil', s: 3 }])).toBe('SYNC-0111')
    expect(write([{ h, n: 'a\nb', s: 3 }])).toBe('SYNC-0111')
    expect(write([{ h: new Uint8Array(8), n: 'a', s: 3 }])).toBe('SYNC-0111')
    expect(write([{ h, n: 'a', s: 200 * 1024 * 1024 }])).toBe('SYNC-0111')
    expect(write([{ h, n: 'a.png', s: 3, th: new Uint8Array([1, 2, 3, 4]) }])).toBe('SYNC-0111')
    expect(write([{ h, n: 'a.png', s: 3, th: new Uint8Array(40 * 1024).fill(0xff) }])).toBe('SYNC-0111')
    expect(write(Array.from({ length: 11 }, () => ({ h, n: 'a', s: 1 })))).toBe('SYNC-0111')
    expect(write([])).toBe('SYNC-0111')
    // 글도 첨부도 없는 메시지는 없다
    expect(write(undefined)).toBe('SYNC-0111')
  })
})

describe('첨부 찾기', () => {
  it('모든 워크스페이스의 첨부를 이름으로 찾고, 통합 검색에도 첨부로 나온다. AI 접근이 꺼진 곳은 AI에게 주지 않는다', async () => {
    const t = await setup()
    const f = await t.stage(t.a, '분기 보고서.png', PNG, 'image/png')
    const m = await t.post(t.a, '자료 올립니다', [f.id])
    await t.post(t.b, '보고서 고맙습니다')
    const hits = await t.b.run<ChatFileHit[]>('chat.files', { query: '보고서' })
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ ws: t.ws, name: '분기 보고서.png', link: m.link, author: '민수', channel: '#일반', image: true, size: PNG.length })
    // 찾는 글이 없으면 최근 첨부
    expect((await t.b.run<ChatFileHit[]>('chat.files', {})).map((h) => h.name)).toEqual(['분기 보고서.png'])
    const all = await t.b.run<SearchHit[]>('search.all', { query: '보고서' })
    expect(all.filter((h) => h.provider === 'attachment').map((h) => [h.title, h.link])).toEqual([['분기 보고서.png', m.link]])
    // 글에만 든 것은 메시지로(첨부의 이름만 맞은 메시지는 메시지로 다시 나오지 않는다)
    expect(all.filter((h) => h.provider === 'chat')).toHaveLength(1)
    // AI: 썸네일은 주지 않고, AI 접근이 꺼지면 아무것도 주지 않는다
    await t.b.run('ws.setAi', { ws: t.ws, on: true })
    const ai = await t.b.run<ChatFileHit[]>('chat.files', { query: '보고서' }, 'ai')
    expect(ai).toHaveLength(1)
    expect(ai[0].thumb).toBeUndefined()
    await t.b.run('ws.setAi', { ws: t.ws, on: false })
    expect(await t.b.run<ChatFileHit[]>('chat.files', { query: '보고서' }, 'ai')).toEqual([])
  })
})

describe('#링크', () => {
  it('글에서 #이름을 찾는다. 주소의 #은 링크가 아니다', () => {
    const names = ['일반', '일반 공지', 'dev']
    expect(findMentions('#일반 공지 보세요, #DEV 도', names, '#').map((s) => names[s.index])).toEqual(['일반 공지', 'dev'])
    expect(findMentions('https://example.test/a#일반 과 이슈#dev', names, '#')).toEqual([])
    const targets = [
      { kind: 'channel', name: '회의' },
      { kind: 'note', name: '회의' },
      { kind: 'note', name: '회의록' },
    ]
    // 이름이 같으면 앞의 것(채널), 더 긴 이름이 맞으면 그것
    expect(parseRefs('#회의 와 #회의록', targets)).toEqual([targets[0], targets[2]])
  })

  it('#채널과 #공유노트는 보낸 때의 대상으로 이어지고, 이름을 바꿔도 따라간다. 고치면 다시 푼다', async () => {
    const t = await setup()
    const dev = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '개발' })
    const note = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '주간 회의', content: '' })
    await t.sync()

    const m = await t.post(t.b, '#개발 에서 이야기해요. 안건은 #주간 회의 참고, #없는채널 은 그대로')
    const got = await t.msg(t.c, m.id)
    expect(got.refs).toEqual([
      { kind: 'channel', id: dev.id, link: dev.link, names: ['개발'] },
      { kind: 'note', id: note.id, link: note.link, names: ['주간 회의'] },
    ])

    // 이름을 바꾸면 지금 이름과 옛 이름을 함께 준다(글에는 옛 이름이 적혀 있다)
    await t.a.run('chat.renameChannel', { ws: t.ws, channel: dev.id, name: '개발팀' })
    await t.a.run('wsnote.rename', { ws: t.ws, note: note.id, title: '주간 회의록' })
    await t.sync()
    expect((await t.msg(t.c, m.id)).refs.map((r) => r.names)).toEqual([
      ['개발팀', '개발'],
      ['주간 회의록', '주간 회의'],
    ])
    // 같은 이름의 채널이 새로 생겨도 옛 글은 처음 대상을 가리킨다
    const dev2 = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '개발' })
    await t.sync()
    expect((await t.msg(t.c, m.id)).refs[0].id).toBe(dev.id)
    expect(dev2.id).not.toBe(dev.id)

    // 고치면 그때의 이름으로 다시 푼다
    await t.b.run('chat.edit', { ws: t.ws, message: m.id, text: '#일반 으로 옮겼어요' })
    await t.sync()
    expect((await t.msg(t.c, m.id)).refs).toEqual([{ kind: 'channel', id: t.ch.id, link: t.ch.link, names: ['일반'] }])

    // 지운 노트는 링크가 되지 않는다
    const n2 = await t.post(t.b, '#주간 회의록 봐 주세요')
    expect((await t.msg(t.a, n2.id)).refs.map((r) => r.kind)).toEqual(['note'])
    await t.a.run('wsnote.delete', { ws: t.ws, note: note.id })
    await t.sync()
    expect((await t.msg(t.a, n2.id)).refs).toEqual([])

    // 로그에 채널 이름과 노트 제목이 없다
    for (const n of [t.a, t.b, t.c]) {
      const all = JSON.stringify([...n.logger.query({}), ...n.modLog.query({})])
      expect(all).not.toContain('주간')
      expect(all).not.toContain('개발')
    }
  })
})
