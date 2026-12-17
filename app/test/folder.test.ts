// 공유 폴더 전송: 서로 연결되지 않는 기기들이 같은 폴더의 파일로 기록을 주고받는다.
// 폴더는 시험용 임시 폴더다. 기기 사이의 직접 연결은 따로 잇지 않는 한 없다.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ChannelInfo, ChatMessage, ChatPage, MemberInfo, StagedFile, SyncFolder, WorkspaceInfo, WsNoteDoc, WsNoteInfo } from '../src/shared/api'
import { AppError } from '../src/shared/codes'
import { randomKey } from '../src/main/format/crypto'
import { MAX_FOLDER_FRAME, areaKeyOf, folderDevOf, folderDirOf, openFrame, sealFrame, splitFrames, tagOf } from '../src/main/format/folder'
import { toCbor } from '../src/main/format/wire'
import { sealWith, concat, hex } from '../src/main/format/crypto'
import { Win, world, type App, type WorldOptions } from './app-helpers'
import { tmp } from './helpers'
import { id16, settle } from './sync-helpers'

const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
const events = (n: App, event: string) => n.logger.query({ event }).reverse()
const PASSWORD = '사내암호'

/** a가 만든 워크스페이스와 공유 폴더 하나. 다른 기기는 초대 코드와 암호만 받고, 폴더로만 이어진다 */
async function shared(o: WorldOptions = {}) {
  const w = world(o)
  const dir = tmp()
  const a = w.mk('a')
  const info = await a.run<WorkspaceInfo>('ws.create', { name: '팀', userName: 'a', password: PASSWORD })
  const ws = info.id
  const { invite } = await a.run<{ invite: string }>('ws.invite', { ws })
  await a.mgr.setFolder(ws, dir)
  const apps: App[] = [a]
  /** 폴더로만 참여한다. peer를 주면 그 기기와 직접 연결도 한다 */
  const join_ = async (name: string, opt: { password?: string; folder?: boolean; peer?: string } = {}) => {
    const n = w.mk(name)
    await n.run('ws.join', { invite, password: opt.password ?? PASSWORD, userName: name, peer: opt.peer })
    if (opt.folder !== false) await n.mgr.setFolder(ws, dir)
    apps.push(n)
    return n
  }
  /** 모든 기기가 폴더를 차례로 읽고 쓴다 */
  const round = async (n = 3, who: App[] = apps) => {
    for (let i = 0; i < n; i++) for (const x of who) await x.mgr.syncFolder(ws)
  }
  const root = join(dir, folderDirOf(fromHex(ws)))
  const devDir = (n: App) => join(root, folderDevOf(n.actor.device.publicKey))
  const user = async (name: string) => (await a.run<MemberInfo[]>('ws.members', { ws })).find((m) => m.name === name)!.user
  const texts = async (n: App, channel: string) => (await n.run<ChatPage>('chat.messages', { ws, channel })).messages.map((m) => m.text)
  const post = (n: App, channel: string, text: string, files?: string[]) => n.run<ChatMessage>('chat.post', { ws, channel, text, files })
  return { ...w, dir, root, a, ws, invite, apps, join: join_, round, devDir, user, texts, post }
}

describe('공유 폴더의 파일 형식', () => {
  const ws = id16('ws')
  const key = areaKeyOf(randomKey())

  it('프레임을 잠가 쓰고, 나눠 읽고, 그 영역의 키로 푼다. 끝의 덜 쓰인 프레임은 남긴다', () => {
    const f1 = sealFrame(key, ws, { t: 'chg', r: [new Uint8Array([1, 2, 3]), new Uint8Array([4])] })
    const f2 = sealFrame(key, ws, { t: 'kd', to: new Uint8Array(8), m: new Uint8Array(16), w: new Uint8Array(96) })
    const all = concat(f1, f2)
    const cut = splitFrames(all.subarray(0, all.length - 5), 100)
    expect(cut).toMatchObject({ next: 100 + f1.length, bad: false })
    expect(cut.frames).toHaveLength(1)
    expect(cut.frames[0]).toMatchObject({ at: 100, tag: hex(tagOf(key)) })
    const whole = splitFrames(all, 0)
    expect(whole.frames.map((f) => f.at)).toEqual([0, f1.length])
    expect(openFrame(key, ws, whole.frames[0].body)).toEqual({ t: 'chg', r: [new Uint8Array([1, 2, 3]), new Uint8Array([4])] })
    expect(openFrame(key, ws, whole.frames[1].body)).toMatchObject({ t: 'kd' })
    // 영역 표는 키에서 나온다: 키가 다르면 표도 다르다
    expect(hex(tagOf(areaKeyOf(randomKey())))).not.toBe(hex(tagOf(key)))
  })

  it('NET-0017 다른 키나 다른 워크스페이스의 프레임, 바뀐 프레임, 필드가 틀린 메시지는 열리지 않는다. 모르는 종류는 건너뛴다', () => {
    const { body } = splitFrames(sealFrame(key, ws, { t: 'reg', r: [new Uint8Array([9])] }), 0).frames[0]
    const reason = (fn: () => unknown) => {
      try {
        fn()
      } catch (e) {
        if (e instanceof AppError && e.code === 'NET-0017') return e.context.reason
        throw e
      }
      return undefined
    }
    expect(reason(() => openFrame(areaKeyOf(randomKey()), ws, body))).toBe('seal')
    expect(reason(() => openFrame(key, id16('other'), body))).toBe('seal')
    const flipped = body.slice()
    flipped[flipped.length - 1] ^= 1
    expect(reason(() => openFrame(key, ws, flipped))).toBe('seal')
    const raw = (msg: unknown) => sealWith(key, 'folder', toCbor(msg), ws)
    expect(reason(() => openFrame(key, ws, raw({ t: 'chg', r: [] })))).toBe('field')
    expect(reason(() => openFrame(key, ws, raw({ t: 'gate', g: new Uint8Array(8), e: 0, w: new Uint8Array(96) })))).toBe('field')
    expect(reason(() => openFrame(key, ws, raw({ t: 'kd', to: new Uint8Array(4), m: new Uint8Array(16), w: new Uint8Array(96) })))).toBe('field')
    expect(reason(() => openFrame(key, ws, raw([1, 2])))).toBe('shape')
    expect(reason(() => openFrame(key, ws, sealWith(key, 'folder', new Uint8Array([0xff, 0xff]), ws)))).toBe('cbor')
    expect(openFrame(key, ws, raw({ t: 'later', x: 1 }))).toEqual({ t: 'other' })
  })

  it('길이가 말이 안 되는 프레임을 만나면 거기서 멈춘다', () => {
    const f = sealFrame(key, ws, { t: 'adm', r: [new Uint8Array([1])] })
    const big = Buffer.alloc(4)
    big.writeUInt32BE(MAX_FOLDER_FRAME + 1)
    expect(splitFrames(concat(f, big, new Uint8Array(40)), 0)).toMatchObject({ next: f.length, bad: true })
    expect(splitFrames(concat(new Uint8Array(4), f), 0)).toMatchObject({ next: 0, bad: true, frames: [] })
  })
})

describe('공유 폴더로 주고받기', () => {
  it('직접 연결 없이 폴더만으로 참여하고 대화가 오간다. 폴더에는 풀린 내용이 없다', async () => {
    const t = await shared()
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    await t.post(t.a, ch.id, '폴더로 보내는 첫 글')
    await t.a.mgr.syncFolder(t.ws)
    const b = await t.join('b')
    expect(b.ws(t.ws).phase()).toBe('joining')
    await t.round()

    expect(b.ws(t.ws).phase()).toBe('active')
    expect((await t.a.run<MemberInfo[]>('ws.members', { ws: t.ws })).map((m) => m.name).sort()).toEqual(['a', 'b'])
    expect(await t.texts(b, ch.id)).toEqual(['폴더로 보내는 첫 글'])
    await t.post(b, ch.id, 'b의 답')
    await t.round()
    expect(await t.texts(t.a, ch.id)).toEqual(['폴더로 보내는 첫 글', 'b의 답'])
    // 연결된 기기는 없다
    expect(t.a.mgr.peerCount(t.a.ws(t.ws))).toEqual({ connected: 0, synced: 0 })
    expect(b.mgr.peerCount(b.ws(t.ws))).toEqual({ connected: 0, synced: 0 })

    // b는 그룹 암호로 가입 영역을 열었고, 워크스페이스 키는 a가 b 앞으로 감싸 둔 것을 받았다
    expect(events(b, 'folder.gate.opened')[0]).toMatchObject({ ep: 1 })
    expect(events(b, 'ws.key.received')[0]).toMatchObject({ via: 'folder', count: 1 })
    expect(events(b, 'ws.admitted')).toHaveLength(1)
    expect(events(t.a, 'folder.synced').length).toBeGreaterThan(0)
    expect(events(t.a, 'folder.set')).toHaveLength(1)
    // 키를 다 받은 뒤에는 암호에서 만든 씨앗을 두지 않는다
    expect(b.ws(t.ws).needsGate()).toBe(false)

    // 폴더: 워크스페이스 자리 아래에 표식, 기기마다의 자리, 첨부 자리. 워크스페이스 ID는 이름에 드러나지 않는다
    expect(readdirSync(t.dir)).toEqual([folderDirOf(fromHex(t.ws))])
    expect(folderDirOf(fromHex(t.ws))).not.toContain(t.ws.slice(0, 8))
    expect(readdirSync(t.root).sort()).toEqual([folderDevOf(t.a.actor.device.publicKey), folderDevOf(b.actor.device.publicKey), 'blobs', 'id'].sort())
    for (const n of [t.a, b]) {
      const bytes = readFileSync(join(t.devDir(n), '000000.seg'))
      for (const secret of ['폴더로 보내는 첫 글', 'b의 답', '일반', '팀', PASSWORD]) expect(bytes.includes(Buffer.from(secret))).toBe(false)
      expect(bytes.includes(Buffer.from(t.ws, 'hex'))).toBe(false)
      expect(bytes.includes(Buffer.from(n.actor.device.publicKey))).toBe(false)
    }
    // 로그에 폴더의 경로가 없다
    for (const n of [t.a, b]) expect(JSON.stringify(n.logger.query({}))).not.toContain(t.dir)
  })

  it('틀린 암호로 참여한 기기는 가입 영역을 열지 못해 거절로 안다. 암호를 다시 넣으면 참여된다', async () => {
    const t = await shared()
    await t.a.mgr.syncFolder(t.ws)
    const c = await t.join('c', { password: '틀린암호' })
    await t.round()
    expect(c.ws(t.ws).phase()).toBe('refused')
    expect(events(c, 'ws.refused')[0]).toMatchObject({ code: 'SYNC-0405', remote: 'NET-0007' })
    // 틀린 암호로 만든 등록 기록은 폴더에 쓰이지 않는다(가입 영역을 열지 못한다)
    expect(existsSync(join(t.devDir(c), '000000.seg'))).toBe(false)
    expect((await t.a.run<MemberInfo[]>('ws.members', { ws: t.ws })).map((m) => m.name)).toEqual(['a'])

    await c.run('ws.rejoin', { ws: t.ws, password: PASSWORD })
    await t.round()
    expect(c.ws(t.ws).phase()).toBe('active')
    expect((await t.a.run<MemberInfo[]>('ws.members', { ws: t.ws })).map((m) => m.name).sort()).toEqual(['a', 'c'])
  })

  it('폴더를 보는 기기 하나가 직접 연결된 기기들의 기록을 폴더로 건네고, 폴더의 것을 연결된 기기로 건넨다', async () => {
    const t = await shared()
    await t.a.mgr.clearFolder(t.ws) // a는 폴더를 보지 않는다
    expect(events(t.a, 'folder.cleared')).toHaveLength(1)
    const b = await t.join('b', { peer: t.a.addr })
    const wired = () => settle(t.wire, [t.a, b], t.clock, 3)
    await wired()
    expect(b.ws(t.ws).phase()).toBe('active')
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    await t.post(t.a, ch.id, 'a가 쓴 글')
    await wired()
    await b.mgr.syncFolder(t.ws)

    // c는 폴더만 본다. a는 꺼져 있어도 된다: a의 기록은 b가 폴더에 써 두었다
    const c = await t.join('c')
    await t.round(3, [b, c])
    expect(c.ws(t.ws).phase()).toBe('active')
    expect(await t.texts(c, ch.id)).toEqual(['a가 쓴 글'])
    await t.post(c, ch.id, 'c가 쓴 글')
    await t.round(1, [c, b])
    await wired()
    expect(await t.texts(t.a, ch.id)).toEqual(['a가 쓴 글', 'c가 쓴 글'])
    expect((await t.a.run<MemberInfo[]>('ws.members', { ws: t.ws })).map((m) => m.name).sort()).toEqual(['a', 'b', 'c'])
    // a의 자리는 폴더에 없다
    expect(readdirSync(t.root)).not.toContain(folderDevOf(t.a.actor.device.publicKey))
  })

  it('비공개 채널의 기록은 그 채널에 든 기기만 연다. 나중에 든 기기는 건네받은 키로 지난 글까지 읽는다', async () => {
    const t = await shared()
    const b = await t.join('b')
    const c = await t.join('c')
    await t.round()
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '인사', private: true, members: [await t.user('b')] })
    await t.post(t.a, ch.id, '둘만 보는 글')
    await t.round()
    expect(await t.texts(b, ch.id)).toEqual(['둘만 보는 글'])
    await t.post(b, ch.id, 'b의 답')
    await t.round()
    expect(await t.texts(t.a, ch.id)).toEqual(['둘만 보는 글', 'b의 답'])

    // c는 그 채널이 있는 줄도 모른다: 채널의 영역을 열 키가 없다
    expect(c.ws(t.ws).channelViews()).toEqual([])
    expect((await c.run<ChannelInfo[]>('chat.channels', { ws: t.ws })).map((x) => x.name)).toEqual([])
    expect(c.ws(t.ws).folderAreas().every((x) => !x.scope)).toBe(true)
    expect(events(c, 'folder.frame.rejected')).toEqual([])

    await t.a.run('chat.addMember', { ws: t.ws, channel: ch.id, user: await t.user('c') })
    await t.round()
    expect((await c.run<ChannelInfo[]>('chat.channels', { ws: t.ws })).find((x) => x.id === ch.id)).toMatchObject({ kind: 'private', name: '인사', ready: true })
    expect(await t.texts(c, ch.id)).toEqual(['둘만 보는 글', 'b의 답'])
    expect(events(c, 'ws.key.received').some((e) => e.via === 'folder')).toBe(true)
  })

  it('멤버를 내보내면 키가 바뀌고, 남은 기기는 폴더의 관리 기록에서 새 키를 받아 이어 간다. 내보낸 기기는 폴더를 더 읽지 않는다', async () => {
    const t = await shared()
    const b = await t.join('b')
    const c = await t.join('c')
    await t.round()
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    await t.post(t.a, ch.id, '셋이 보는 글')
    await t.round()
    expect(await t.texts(c, ch.id)).toEqual(['셋이 보는 글'])

    await t.a.run('ws.removeMember', { ws: t.ws, user: await t.user('c') })
    await t.post(t.a, ch.id, '둘이 보는 글')
    await t.round()
    expect(c.ws(t.ws).phase()).toBe('revoked')
    expect(events(b, 'ws.key.received').at(-1)).toMatchObject({ via: 'record', ep: 2 })
    expect(await t.texts(b, ch.id)).toEqual(['셋이 보는 글', '둘이 보는 글'])
    await t.post(b, ch.id, 'b의 답')
    await t.round()
    expect(await t.texts(t.a, ch.id)).toEqual(['셋이 보는 글', '둘이 보는 글', 'b의 답'])
    // c는 새 키의 영역을 열 수 없고, 빠진 뒤에는 폴더를 읽지도 쓰지도 않는다
    expect(await t.texts(c, ch.id)).toEqual(['셋이 보는 글'])
    expect(c.ws(t.ws).folderAreas().filter((x) => x.full).map((x) => x.epoch)).toEqual([1])
    const size = statSync(join(t.devDir(c), '000000.seg')).size
    await t.round()
    expect(statSync(join(t.devDir(c), '000000.seg')).size).toBe(size)
  })

  it('다시 켜면 읽은 자리에서 이어 읽는다. 보관한 상태는 잠겨 있고 경로는 이 기기의 설정에만 있다', async () => {
    const t = await shared()
    const b = await t.join('b')
    await t.round()
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    for (const text of ['하나', '둘', '셋']) await t.post(t.a, ch.id, text)
    await t.round()
    expect(await t.texts(b, ch.id)).toEqual(['하나', '둘', '셋'])
    await b.mgr.shutdown()
    const state = readFileSync(join(b.root, t.ws, 'folder.json'), 'utf8')
    expect(Object.keys(JSON.parse(state))).toEqual(['v', 'sealed'])
    expect(state).not.toContain(t.dir)
    expect(readFileSync(join(b.root, t.ws, 'meta.json'), 'utf8')).not.toContain(t.dir)

    await t.post(t.a, ch.id, '넷')
    await t.a.mgr.syncFolder(t.ws)
    const b2 = t.mk('b', b.root)
    // 폴더는 설정에서 다시 붙는다
    expect(b2.mgr.folder(t.ws)).toMatchObject({ path: t.dir, state: 'waiting' })
    await b2.mgr.syncFolder(t.ws)
    expect(await t.texts(b2, ch.id)).toEqual(['하나', '둘', '셋', '넷'])
    // 새로 읽은 것은 그 사이에 쓰인 글 하나뿐이다
    expect(events(b2, 'folder.synced')).toMatchObject([{ read: 1 }])
    expect(b2.mgr.folder(t.ws)).toMatchObject({ state: 'ok', devices: 2 })
    expect(b2.mgr.status().workspaces[0].folder).toMatchObject({ state: 'ok', devices: 2 })
  })

  it('NET-0018 폴더가 비워지면 처음부터 다시 읽고 가진 것을 다시 쓴다. 새 기기는 그것으로 참여한다', async () => {
    const t = await shared()
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    await t.post(t.a, ch.id, '지워지기 전의 글')
    await t.a.mgr.syncFolder(t.ws)
    rmSync(t.root, { recursive: true, force: true })
    await t.a.mgr.syncFolder(t.ws)
    expect(events(t.a, 'folder.reset')).toMatchObject([{ code: 'NET-0018', reason: 'mark' }])
    const b = await t.join('b')
    await t.round()
    expect(await t.texts(b, ch.id)).toEqual(['지워지기 전의 글'])

    // 파일이 줄어든 것도 알아챈다. 잦은 되풀이는 막는다(1분에 한 번)
    writeFileSync(join(t.devDir(t.a), '000000.seg'), '')
    await b.mgr.syncFolder(t.ws)
    expect(events(b, 'folder.reset')).toMatchObject([{ code: 'NET-0018', reason: 'shrunk' }])
    rmSync(t.devDir(t.a), { recursive: true, force: true })
    await b.mgr.syncFolder(t.ws)
    expect(events(b, 'folder.reset')).toHaveLength(1)
    t.clock.advance(61_000)
    await b.mgr.syncFolder(t.ws)
    expect(events(b, 'folder.reset').at(-1)).toMatchObject({ reason: 'missing' })
  })

  it('NET-0016 길이가 깨진 파일은 그 자리부터 읽지 않고, NET-0017 열리지 않는 프레임은 건너뛴다. 다른 기기의 파일은 그대로 읽는다', async () => {
    const t = await shared()
    const b = await t.join('b')
    const c = await t.join('c')
    await t.round()
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    await t.round()

    // b의 파일 끝에 이 앱이 쓰지 않은 바이트가 붙었다
    const junk = Buffer.alloc(64, 0xff)
    appendFileSync(join(t.devDir(b), '000000.seg'), junk)
    // c의 파일에는 영역 표는 맞는데 풀리지 않는 프레임이 끼었다
    const area = t.a.ws(t.ws).folderAreas().find((x) => x.full && !x.scope)!
    const forged = Buffer.alloc(4 + 8 + 60)
    forged.writeUInt32BE(8 + 60)
    Buffer.from(area.tag, 'hex').copy(forged, 4)
    appendFileSync(join(t.devDir(c), '000000.seg'), forged)
    await t.post(c, ch.id, 'c의 글')
    await c.mgr.syncFolder(t.ws)
    await t.a.mgr.syncFolder(t.ws)

    expect(events(t.a, 'folder.file.bad')).toMatchObject([{ code: 'NET-0016', dev: folderDevOf(b.actor.device.publicKey).slice(0, 16), file: '000000' }])
    expect(events(t.a, 'folder.frame.rejected')).toMatchObject([{ code: 'NET-0017', reason: 'seal' }])
    expect(await t.texts(t.a, ch.id)).toEqual(['c의 글'])
    // 깨진 파일은 다음 차례에도 다시 적지 않는다
    await t.a.mgr.syncFolder(t.ws)
    expect(events(t.a, 'folder.file.bad')).toHaveLength(1)

    // b는 다시 켜면 깨진 파일을 두고 새 파일에 이어 쓴다. 다른 기기는 그 파일을 읽는다
    await b.mgr.shutdown()
    const b2 = t.mk('b', b.root)
    await b2.mgr.syncFolder(t.ws)
    await t.post(b2, ch.id, 'b의 글')
    await b2.mgr.syncFolder(t.ws)
    expect(readdirSync(t.devDir(b)).sort()).toEqual(['000000.seg', '000001.seg'])
    await t.a.mgr.syncFolder(t.ws)
    expect(await t.texts(t.a, ch.id)).toEqual(['c의 글', 'b의 글'])
  })

  it('NET-0013 닿지 않는 폴더, NET-0014 쓸 수 없는 폴더, NET-0015 읽을 수 없는 파일', async () => {
    const t = await shared()
    const b = await t.join('b')
    await t.round()
    // 없는 폴더와 폴더가 아닌 것은 고를 수 없다
    const file = join(tmp(), 'file.txt')
    writeFileSync(file, 'x')
    expect(await codeOfAsync(t.a.mgr.setFolder(t.ws, join(t.dir, 'none')))).toBe('NET-0013')
    expect(await codeOfAsync(t.a.mgr.setFolder(t.ws, file))).toBe('NET-0013')
    expect(events(t.a, 'folder.failed').map((e) => [e.code, e.op, e.reason])).toEqual([
      ['NET-0013', 'probe', undefined],
      ['NET-0013', 'probe', 'not-dir'],
    ])
    expect(t.a.mgr.folder(t.ws)).toMatchObject({ path: t.dir }) // 고르지 못하면 전의 폴더 그대로다

    // Windows는 권한 표시(chmod)로 읽기·쓰기를 막지 않는다
    if (process.platform !== 'win32') {
      // b의 자리를 읽을 수 없다: 그 자리만 건너뛴다
      chmodSync(t.devDir(b), 0o000)
      await t.a.mgr.syncFolder(t.ws)
      chmodSync(t.devDir(b), 0o755)
      expect(events(t.a, 'folder.failed').at(-1)).toMatchObject({ code: 'NET-0015', op: 'list', count: 1 })
      expect(t.a.mgr.folder(t.ws)).toMatchObject({ state: 'ok' })

      // 자기 자리에 쓸 수 없다: 쓰지 못한 것은 남아 있다가 다음에 쓰인다
      const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
      await t.post(t.a, ch.id, '쓰지 못한 글')
      chmodSync(join(t.devDir(t.a), '000000.seg'), 0o444)
      chmodSync(t.devDir(t.a), 0o555)
      await t.a.mgr.syncFolder(t.ws)
      expect(events(t.a, 'folder.failed').at(-1)).toMatchObject({ code: 'NET-0014' })
      expect(t.a.mgr.folder(t.ws)).toMatchObject({ state: 'error', lastError: 'NET-0014' })
      chmodSync(t.devDir(t.a), 0o755)
      chmodSync(join(t.devDir(t.a), '000000.seg'), 0o644)
      await t.round()
      expect(t.a.mgr.folder(t.ws)).toMatchObject({ state: 'ok' })
      expect(await t.texts(b, ch.id)).toEqual(['쓰지 못한 글'])
    }

    // 폴더가 통째로 사라졌다
    rmSync(t.dir, { recursive: true, force: true })
    await t.a.mgr.syncFolder(t.ws)
    expect(events(t.a, 'folder.failed').at(-1)).toMatchObject({ code: 'NET-0013', op: 'root' })
    expect(existsSync(t.dir)).toBe(false) // 고른 폴더를 앱이 다시 만들지 않는다
    expect(JSON.stringify(t.a.logger.query({}))).not.toContain(t.dir)
  })

  it('첨부 파일은 폴더에 올려 두고, 다른 기기는 볼 때 폴더에서 받는다', async () => {
    const t = await shared()
    const b = await t.join('b')
    await t.round()
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    const bytes = new Uint8Array(300_000).map((_, i) => (i * 7) % 251)
    const f = await t.a.run<StagedFile>('chat.stageFile', { ws: t.ws, name: '보고서.bin', data: Buffer.from(bytes).toString('base64') })
    const m = await t.post(t.a, ch.id, '첨부합니다', [f.id])
    await t.round()
    expect(events(t.a, 'folder.blob.put')).toMatchObject([{ count: 1 }])
    const names = readdirSync(join(t.root, 'blobs'))
    expect(names).toHaveLength(1)
    // 폴더의 첨부는 잠긴 바이트다
    expect(readFileSync(join(t.root, 'blobs', names[0])).includes(Buffer.from(bytes.subarray(0, 64)))).toBe(false)

    // a가 꺼져 있어도 b는 받는다
    await t.a.mgr.shutdown()
    b.dialogs.save = join(tmp(), 'out.bin')
    expect(await b.run('chat.saveFile', { ws: t.ws, message: m.id, index: 0 })).toEqual({ saved: true })
    expect(new Uint8Array(readFileSync(b.dialogs.save))).toEqual(bytes)
    expect(events(b, 'blob.fetched')).toHaveLength(1)
  })

  it('노트의 스냅샷도 폴더로 건너간다. 새 기기는 스냅샷에서 시작한다', async () => {
    const t = await shared({ snapEvery: 10 })
    const info = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '회의', content: '안건\n' })
    const w = await Win.open(t.a, t.ws, info.id)
    for (const [i, ch] of [...'열다섯글자를하나씩쳐서압축한다'].entries()) {
      w.insert(i, ch)
      await w.flush()
    }
    expect(events(t.a, 'sync.snap.made').length).toBeGreaterThan(0)
    await t.a.mgr.syncFolder(t.ws)
    const b = await t.join('b')
    await t.round()
    expect((await b.run<WsNoteDoc>('wsnote.read', { ws: t.ws, note: info.id })).content).toBe(w.text)
    expect(events(b, 'sync.snap.applied').length).toBeGreaterThan(0)
    // b도 이어 쓴다
    const wb = await Win.open(b, t.ws, info.id)
    wb.insert(0, '!')
    await wb.flush()
    await t.round()
    await w.pull()
    expect(w.text).toBe(wb.text)
  })

  it('관리 기록이 갈라져도 폴더의 기록으로 한 갈래에 모인다: 넘겨받은 기기의 갈래가 남는다', async () => {
    const t = await shared()
    const b = await t.join('b')
    const c = await t.join('c')
    await t.round()
    const dev = (who: App) => hex(who.actor.device.publicKey)
    await t.a.run('ws.setBackup', { ws: t.ws, dev: dev(b) })
    await t.round()
    expect(b.ws(t.ws).adminRole()).toBe('backup')

    // 같은 자리에 두 기록이 생긴다: a는 역할을 바꾸고, b는 a의 그 기록을 보지 못한 채 넘겨받는다
    await t.a.run('ws.setRole', { ws: t.ws, user: await t.user('c'), role: 'readonly' })
    await t.a.run('ws.changePassword', { ws: t.ws, password: '또다른암호' })
    await b.run('ws.takeover', { ws: t.ws })
    // 읽는 순서가 어떻든 같아야 한다: c는 a의 것부터, a는 b의 것부터 본다
    await t.a.mgr.syncFolder(t.ws)
    await c.mgr.syncFolder(t.ws)
    await b.mgr.syncFolder(t.ws)
    await t.round()
    for (const n of [t.a, b, c]) {
      expect(n.ws(t.ws).members.latest()?.adminDev).toBe(dev(b))
      expect(hex(n.ws(t.ws).members.hashAt(n.ws(t.ws).members.length)!)).toBe(hex(b.ws(t.ws).members.hashAt(b.ws(t.ws).members.length)!))
    }
    // a가 갈라진 뒤에 쓴 기록은 버려졌다: c는 읽기 전용이 아니다
    expect(c.ws(t.ws).phase()).toBe('active')
    expect(t.a.ws(t.ws).adminRole()).toBeUndefined()
  })

  it('주기 작업이 폴더를 읽고 쓴다: 새 글은 곧 쓰고, 읽기는 정해진 간격으로 한다', async () => {
    const t = await shared()
    const b = await t.join('b')
    await t.round()
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    await t.round()
    const seg = join(t.devDir(t.a), '000000.seg')
    const until = async (what: () => boolean | Promise<boolean>) => {
      for (let i = 0; i < 200; i++) {
        if (await what()) return
        await new Promise((r) => setTimeout(r, 10))
      }
      throw new Error('기다리던 일이 일어나지 않음')
    }
    // 읽을 때가 아니어도, 글을 쓰면 0.3초 뒤의 주기 작업이 폴더에 쓴다
    const before = statSync(seg).size
    await t.post(t.a, ch.id, '주기 작업으로 가는 글')
    t.a.mgr.tick(t.clock.now())
    await new Promise((r) => setTimeout(r, 30))
    expect(statSync(seg).size).toBe(before)
    t.clock.advance(400)
    t.a.mgr.tick(t.clock.now())
    await until(() => statSync(seg).size > before)
    // b는 읽을 때(5초 간격)가 되어야 읽는다
    b.mgr.tick(t.clock.now())
    await new Promise((r) => setTimeout(r, 30))
    expect(await t.texts(b, ch.id)).toEqual([])
    t.clock.advance(5000)
    b.mgr.tick(t.clock.now())
    await until(async () => (await t.texts(b, ch.id)).length === 1)
    expect(await t.texts(b, ch.id)).toEqual(['주기 작업으로 가는 글'])
  })

  it('참여하는 중에 앱을 다시 켜도 그룹 암호를 다시 묻지 않고 이어서 참여한다', async () => {
    const t = await shared() // a는 아직 폴더에 아무것도 쓰지 않았다
    const c = await t.join('c')
    await c.mgr.syncFolder(t.ws)
    expect(c.ws(t.ws).phase()).toBe('joining')
    await c.mgr.shutdown()
    expect(existsSync(join(c.root, t.ws, 'folder.json'))).toBe(false) // 참여 중에는 읽은 자리를 보관하지 않는다
    const c2 = t.mk('c', c.root)
    expect(c2.ws(t.ws).needsGate()).toBe(true)
    await t.round(3, [t.a, c2])
    expect(c2.ws(t.ws).phase()).toBe('active')
    expect(c2.ws(t.ws).needsGate()).toBe(false)
  })

  it('폴더를 읽는 도중에 앱을 꺼도 기록을 놓치지 않는다: 다시 켜면 이어서 받는다', async () => {
    const t = await shared()
    const b = await t.join('b')
    await t.round()
    const priv = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '인사', private: true, members: [await t.user('b')] })
    const ch = await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    for (let i = 0; i < 30; i++) await t.post(t.a, i % 2 ? ch.id : priv.id, `글 ${i}`)
    await t.a.mgr.syncFolder(t.ws)
    // b가 읽기 시작하자마자 끈다(읽던 차례는 중간에 그친다). 여러 시점에서 해 본다
    let cur = b
    for (const wait of [0, 1, 3, 8]) {
      const going = cur.mgr.syncFolder(t.ws)
      await new Promise((r) => setTimeout(r, wait))
      await cur.mgr.shutdown()
      await going
      cur = t.mk('b', b.root)
    }
    await t.round(3, [t.a, cur])
    expect(await t.texts(cur, ch.id)).toEqual(Array.from({ length: 15 }, (_, i) => `글 ${i * 2 + 1}`))
    expect(await t.texts(cur, priv.id)).toEqual(Array.from({ length: 15 }, (_, i) => `글 ${i * 2}`))
    expect(events(cur, 'folder.reset')).toEqual([])
  })

  it('이 기기가 쓸 자리가 링크로 바뀌어 있으면 쓰지 않는다', async () => {
    const t = await shared()
    await t.a.mgr.syncFolder(t.ws)
    const b = await t.join('b', { folder: false })
    // 누군가 b의 자리 이름으로, 다른 곳을 가리키는 링크를 걸어 두었다
    const elsewhere = tmp()
    symlinkSync(elsewhere, t.devDir(b))
    await b.mgr.setFolder(t.ws, t.dir)
    await b.mgr.syncFolder(t.ws)
    expect(events(b, 'folder.failed').at(-1)).toMatchObject({ code: 'NET-0013', op: 'mkdir', reason: 'link' })
    expect(readdirSync(elsewhere)).toEqual([])
    // 자리는 진짜인데 파일이 링크다
    rmSync(t.devDir(b))
    const victim = join(elsewhere, 'victim.txt')
    writeFileSync(victim, '남의 파일')
    mkdirSync(t.devDir(b))
    symlinkSync(victim, join(t.devDir(b), '000000.seg'))
    t.clock.advance(120_000)
    await b.mgr.syncFolder(t.ws)
    expect(readFileSync(victim, 'utf8')).toBe('남의 파일')
    expect(b.mgr.folder(t.ws)).toMatchObject({ state: 'error', lastError: 'NET-0014' })
    await t.a.mgr.syncFolder(t.ws)
    expect((await t.a.run<MemberInfo[]>('ws.members', { ws: t.ws })).map((m) => m.name)).toEqual(['a'])
  })

  it('폴더는 화면에서만 고른다. 경로는 명령의 인자가 아니고 OS 창에서 받는다', async () => {
    const t = await shared()
    await t.a.mgr.clearFolder(t.ws)
    expect(await t.a.run('sync.folder', { ws: t.ws })).toBeNull()
    // 창을 그냥 닫으면 바뀌지 않는다
    expect(await t.a.run('sync.pickFolder', { ws: t.ws })).toBeNull()
    t.a.dialogs.folder = t.dir
    expect(await t.a.run<SyncFolder>('sync.pickFolder', { ws: t.ws })).toMatchObject({ path: t.dir, state: 'waiting', devices: 0 })
    await t.a.mgr.syncFolder(t.ws)
    expect(await t.a.run<SyncFolder>('sync.folder', { ws: t.ws })).toMatchObject({ path: t.dir, state: 'ok', devices: 1 })
    for (const id of ['sync.folder', 'sync.pickFolder', 'sync.clearFolder']) expect(await t.a.code(id, { ws: t.ws }, 'ai')).toBe('CORE-0011')
    expect(await t.a.code('sync.pickFolder', { ws: 'f'.repeat(32) })).toBe('SYNC-0401')
    await t.a.run('sync.clearFolder', { ws: t.ws })
    expect(await t.a.run('sync.folder', { ws: t.ws })).toBeNull()
    await new Promise((r) => setTimeout(r, 60)) // 화면에 알리는 것은 잠깐 모았다가 한다
    expect(t.a.changed).toContain(t.ws)
    // 뗀 뒤에는 폴더에 쓰지 않는다
    const size = statSync(join(t.devDir(t.a), '000000.seg')).size
    await t.a.run<ChannelInfo>('chat.createChannel', { ws: t.ws, name: '일반' })
    await t.a.mgr.syncFolder(t.ws)
    expect(statSync(join(t.devDir(t.a), '000000.seg')).size).toBe(size)
  })
})

async function codeOfAsync(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p
  } catch (e) {
    if (e instanceof AppError) return e.code
    throw e
  }
  return undefined
}
