// 공유 노트: 목록, 함께 편집(Yjs), clientID 선언과 확인, 묶어 서명하기, 본문 전체 저장, 권한이 줄었을 때 되돌리기, AI 접근.
import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { SearchHit, WsNoteDoc, WsNoteInfo } from '../src/shared/api'
import { tocDoc } from '../src/main/chat/view'
import { makeChange } from '../src/main/format/change'
import { hex } from '../src/main/format/crypto'
import { NOTE_TEXT, checkYUpdate } from '../src/main/format/yupdate'
import { MAX_NOTE_CHARS, newClientId, noteDoc } from '../src/main/wsnotes/view'
import { applyEdits, textEdits } from '../src/shared/textdiff'
import { Win, team, type App } from './app-helpers'
import { codeOf, id16 } from './sync-helpers'

const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const docOf = (note: string) => noteDoc(fromHex(note))
const kinds = (n: App, ws: string, note: string) =>
  n
    .ws(ws)
    .docChanges(docOf(note))
const read = (n: App, ws: string, note: string) => n.run<WsNoteDoc>('wsnote.read', { ws, note })

/** 한 기기의 clientID로 만든 Yjs 업데이트 */
function updateBy(cid: number, edit: (d: Y.Doc) => void): Uint8Array {
  const d = new Y.Doc()
  d.clientID = cid
  const parts: Uint8Array[] = []
  d.on('update', (u: Uint8Array) => parts.push(u))
  edit(d)
  return Y.mergeUpdates(parts)
}

async function withNote(names?: string[], content = '# 회의\n\n안건\n') {
  const t = await team(names)
  const info = await t.a.run<WsNoteInfo>('wsnote.create', { ws: t.ws, title: '주간 회의', content })
  await t.sync()
  return { ...t, note: info.id, info }
}

describe('글 비교', () => {
  it('바뀐 줄의 바뀐 글자만 고치는 편집을 낸다', () => {
    const a = '하나\n둘\n셋\n넷\n'
    const b = '하나\n둘째\n셋\n넷\n다섯\n'
    const edits = textEdits(a, b)
    expect(edits).toEqual([
      { at: 4, del: 0, ins: '째' },
      { at: a.length, del: 0, ins: '다섯\n' },
    ])
    expect(applyEdits(a, edits)).toBe(b)
    expect(textEdits(a, a)).toEqual([])
    for (const [x, y] of [
      ['', '새 글'],
      ['지울 글\n', ''],
      ['끝에 줄바꿈 없음', '끝에 줄바꿈 없음\n'],
      ['이모지 😀 하나\n', '이모지 😁 하나\n'],
      ['a\nb\nc\n', 'c\nb\na\n'],
    ])
      expect(applyEdits(x, textEdits(x, y))).toBe(y)
  })
})

describe('공유 노트', () => {
  it('만든 노트가 다른 기기에 보이고, 두 기기에서 동시에 친 글이 같은 내용으로 합쳐진다', async () => {
    const t = await withNote()
    const listed = await t.b.run<WsNoteInfo[]>('wsnote.list', { ws: t.ws })
    expect(listed.map((n) => n.title)).toEqual(['주간 회의'])
    expect(listed[0].link).toBe(`krillspace://wsnote/${t.ws}~${t.note}`)
    expect((await read(t.b, t.ws, t.note)).content).toBe('# 회의\n\n안건\n')
    expect(t.b.links.resolve(listed[0].link)).toMatchObject({ exists: true, title: '주간 회의' })

    const wa = await Win.open(t.a, t.ws, t.note)
    const wb = await Win.open(t.b, t.ws, t.note)
    expect(wb.text).toBe('# 회의\n\n안건\n')
    // 서로의 글을 받기 전에 각자 친다
    wa.type(wa.text.length, '- 에이가 적음\n')
    wb.type(0, '비가 맨 위에 적음\n')
    await wa.flush()
    await wb.flush()
    await t.sync()

    const want = '비가 맨 위에 적음\n# 회의\n\n안건\n- 에이가 적음\n'
    expect(wa.text).toBe(want)
    expect(wb.text).toBe(want)
    expect((await read(t.a, t.ws, t.note)).content).toBe(want)
    expect((await read(t.b, t.ws, t.note)).content).toBe(want)
    expect(wa.errors).toEqual([])
    expect(wb.errors).toEqual([])
    // 같은 자리에 동시에 넣어도 양쪽이 같은 순서로 본다
    wa.type(0, 'AAA')
    wb.type(0, 'BBB')
    await wa.flush()
    await wb.flush()
    await t.sync()
    expect(wa.text).toBe(wb.text)
    expect(wa.text).toMatch(/^(AAABBB|BBBAAA)비가/)
    // 로그에 제목과 본문이 없다
    for (const n of [t.a, t.b]) {
      const all = JSON.stringify([...n.logger.query({}), ...n.modLog.query({})])
      for (const secret of ['주간 회의', '에이가 적음', '비가 맨 위에']) expect(all).not.toContain(secret)
    }
  })

  it('친 글은 묶어서 변경 하나로 서명하고, 창은 처음 쓸 때 clientID를 한 번만 선언한다', async () => {
    const t = await withNote()
    const before = kinds(t.b, t.ws, t.note).length
    const wb = await Win.open(t.b, t.ws, t.note)
    wb.type(0, '서른 글자를 한 글자씩 쳐도 변경은 하나만 생긴다 ')
    await wb.flush()
    const mine = kinds(t.b, t.ws, t.note).slice(before)
    expect(mine.map((c) => c.payload.k)).toEqual(['cid', 'y'])
    expect(mine[0].payload).toEqual({ k: 'cid', id: wb.cid })
    wb.type(0, '더 ')
    await wb.flush()
    await wb.flush() // 칠 것이 없으면 아무것도 쓰지 않는다
    expect(
      kinds(t.b, t.ws, t.note)
        .slice(before)
        .map((c) => c.payload.k),
    ).toEqual(['cid', 'y', 'y'])
    // 같은 기기의 다른 창은 자기 값을 따로 선언한다
    const wb2 = await Win.open(t.b, t.ws, t.note)
    expect(wb2.cid).not.toBe(wb.cid)
    wb2.insert(0, '둘째 창 ')
    await wb2.flush()
    expect(wb.text).toBe(wb2.text) // 같은 기기의 창끼리도 바로 보인다
    expect(t.b.ws(t.ws).declared(docOf(t.note))).toEqual(new Set([wb.cid, wb2.cid]))
    await t.sync()
    expect((await read(t.a, t.ws, t.note)).content).toBe(wb.text)
  })

  it('SYNC-0104 선언하지 않은 clientID로 넣은 항목은 받지 않는다', async () => {
    const t = await withNote()
    const doc = docOf(t.note)
    const wsA = t.a.ws(t.ws)
    const wsB = t.b.ws(t.ws)
    const cid = newClientId()
    const forged = updateBy(cid, (d) => d.getText(NOTE_TEXT).insert(0, '남의 이름으로'))
    // 선언 없이: 자기 기기에서도, 받은 쪽에서도 거부한다
    expect(codeOf(() => wsB.write(doc, { k: 'y', update: forged }))).toBe('SYNC-0104')
    const raw = makeChange(t.b.actor.device, { ws: wsB.id, doc, seq: 1, prev: null, m: wsB.members.length, clock: 99, payload: wsB.sealFor(doc, 1, { k: 'y', update: forged }) }).raw
    expect(wsA.receive(raw)).toMatchObject({ status: 'rejected', code: 'SYNC-0104' })
    // 다른 기기가 선언한 값도 안 된다
    const wa = await Win.open(t.a, t.ws, t.note)
    wa.insert(0, '에이 ')
    await wa.flush()
    await t.sync()
    const stolen = updateBy(wa.cid, (d) => d.getText(NOTE_TEXT).insert(0, '에이인 척'))
    expect(codeOf(() => wsB.write(doc, { k: 'y', update: stolen }))).toBe('SYNC-0104')
    expect(await t.b.code('wsnote.push', { ws: t.ws, note: t.note, cid: wa.cid, update: b64(stolen) })).toBe('SYNC-0109')
    // 창이 말한 clientID와 업데이트의 것이 다르면 받지 않는다
    expect(await t.b.code('wsnote.push', { ws: t.ws, note: t.note, cid: newClientId(), update: b64(forged) })).toBe('SYNC-0104')
    // 지우는 것은 누구의 글이든 된다(삭제 집합은 확인하지 않는다)
    const wb = await Win.open(t.b, t.ws, t.note)
    wb.remove(0, 3)
    await wb.flush()
    await t.sync()
    expect(wb.errors).toEqual([])
    expect(wa.text.startsWith('# 회의')).toBe(true)
    expect((await read(t.a, t.ws, t.note)).content).not.toContain('남의 이름으로')
  })

  it('SYNC-0112 해석할 수 없거나 글이 아닌 것이 든 업데이트는 받지 않는다', async () => {
    const t = await withNote()
    const doc = docOf(t.note)
    const wsB = t.b.ws(t.ws)
    const cid = newClientId()
    wsB.write(doc, { k: 'cid', id: cid })
    expect(codeOf(() => wsB.write(doc, { k: 'y', update: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]) }))).toBe('SYNC-0112')
    const map = updateBy(cid, (d) => d.getMap('x').set('a', 1))
    expect(codeOf(() => wsB.write(doc, { k: 'y', update: map }))).toBe('SYNC-0112')
    const other = updateBy(cid, (d) => d.getText('other').insert(0, '다른 글'))
    expect(codeOf(() => wsB.write(doc, { k: 'y', update: other }))).toBe('SYNC-0112')
    const embed = updateBy(cid, (d) => d.getText(NOTE_TEXT).insertEmbed(0, { img: 'x' }))
    expect(codeOf(() => checkYUpdate(embed, new Set([cid])))).toBe('SYNC-0112')
    expect(await t.b.code('wsnote.push', { ws: t.ws, note: t.note, cid, update: b64(map) })).toBe('SYNC-0112')
    // 글자만 든 업데이트는 된다
    const ok = updateBy(cid, (d) => d.getText(NOTE_TEXT).insert(0, '정상'))
    expect(codeOf(() => wsB.write(doc, { k: 'y', update: ok }))).toBeUndefined()
  })

  it('NOTE-0101 NOTE-0102 이름 바꾸기와 지우기가 전해지고, 없는 노트와 목차 밖의 노트 기록은 받지 않는다', async () => {
    const t = await withNote()
    expect(await t.a.code('wsnote.read', { ws: t.ws, note: 'f'.repeat(32) })).toBe('NOTE-0101')
    // 앞에서 생긴 알림이 다 나간 뒤부터 센다
    await new Promise((r) => setTimeout(r, 80))
    const noticed = () => t.a.events.filter((e) => e.name === 'wsnote.changed' && e.ws === t.ws).length
    const before = noticed()
    t.clock.advance(1000)
    await t.b.run('wsnote.rename', { ws: t.ws, note: t.note, title: '주간 회의' })
    t.clock.advance(1000)
    await t.b.run('wsnote.rename', { ws: t.ws, note: t.note, title: '주간 회의(12월)' })
    await t.sync()
    expect((await t.a.run<WsNoteInfo[]>('wsnote.list', { ws: t.ws }))[0].title).toBe('주간 회의(12월)')
    // 알림은 잠깐 모았다가 보낸다: 함께 도착한 두 번의 이름 바꾸기가 알림 하나가 된다
    await new Promise((r) => setTimeout(r, 80))
    expect(noticed() - before).toBe(1)

    // 목차가 아닌 문서에 적은 노트 기록
    t.a.ws(t.ws).write(id16('아무 문서'), { k: 'note', id: id16('가짜'), title: '가짜 노트', at: 1 })
    await t.sync()
    for (const n of [t.a, t.b]) {
      expect((await n.run<WsNoteInfo[]>('wsnote.list', { ws: t.ws })).length).toBe(1)
      expect(n.modLog.query({ code: 'NOTE-0102' }).length).toBe(1)
    }

    await t.b.run('wsnote.delete', { ws: t.ws, note: t.note })
    await t.sync()
    for (const n of [t.a, t.b]) {
      expect(await n.run<WsNoteInfo[]>('wsnote.list', { ws: t.ws })).toEqual([])
      expect(await n.code('wsnote.read', { ws: t.ws, note: t.note })).toBe('NOTE-0101')
      expect(await n.code('wsnote.push', { ws: t.ws, note: t.note, cid: 5, update: 'AAA=' })).toBe('NOTE-0101')
      expect(n.links.resolve(`krillspace://wsnote/${t.ws}~${t.note}`)).toMatchObject({ exists: false })
    }
    // 목차는 목차 문서에 있다
    expect(
      t.a
        .ws(t.ws)
        .docChanges(tocDoc(fromHex(t.ws)))
        .map((c) => c.payload.k),
    ).toEqual(['note', 'noten', 'noten', 'noted'])
  })

  it('NOTE-0103 본문 전체 저장: 다른 곳을 고쳤으면 합치고, 같은 곳을 고쳤거나 기준을 모르면 실패한다', async () => {
    const t = await withNote(undefined, '첫 줄\n둘째 줄\n셋째 줄\n')
    const base = await read(t.a, t.ws, t.note)
    // 읽은 그대로면 바로 저장한다. 바뀐 글자만 들어간다
    const saved = await t.a.run<WsNoteDoc & { status: string }>('wsnote.update', { ws: t.ws, note: t.note, content: '첫 줄\r\n둘째 줄(고침)\n셋째 줄\n', baseHash: base.hash })
    expect(saved).toMatchObject({ status: 'saved', content: '첫 줄\n둘째 줄(고침)\n셋째 줄\n' })
    await t.sync()
    expect((await read(t.b, t.ws, t.note)).content).toBe(saved.content)

    // 그 사이 비가 셋째 줄을 고친다
    const wb = await Win.open(t.b, t.ws, t.note)
    wb.insert(wb.text.length - 1, '(비)')
    await wb.flush()
    await t.sync()
    const merged = await t.a.run<WsNoteDoc & { status: string }>('wsnote.update', { ws: t.ws, note: t.note, content: '첫 줄(에이)\n둘째 줄(고침)\n셋째 줄\n', baseHash: saved.hash })
    expect(merged).toMatchObject({ status: 'merged', content: '첫 줄(에이)\n둘째 줄(고침)\n셋째 줄(비)\n' })
    await t.sync()
    expect(wb.text).toBe(merged.content)

    // 같은 줄을 고쳤다
    expect(await t.a.code('wsnote.update', { ws: t.ws, note: t.note, content: '첫 줄(에이)\n둘째 줄(고침)\n셋째 줄(에이)\n', baseHash: saved.hash })).toBe('NOTE-0103')
    // 내준 적 없는 기준
    expect(await t.a.code('wsnote.update', { ws: t.ws, note: t.note, content: 'x', baseHash: 'f'.repeat(32) })).toBe('NOTE-0103')
    expect((await read(t.a, t.ws, t.note)).content).toBe(merged.content)
    // 메인이 쓴 글은 메인의 clientID로 들어가고, 그 값은 한 번만 선언된다
    const mine = kinds(t.a, t.ws, t.note).filter((c) => hex(c.dev) === hex(t.a.actor.device.publicKey))
    expect(mine.map((c) => c.payload.k)).toEqual(['cid', 'y', 'y', 'y'])
  })

  it('NOTE-0104 SYNC-0407 읽기 전용이 되면 서명하지 못한 편집은 버리고 노트를 되돌린다. 그 전에 서명한 글은 남는다', async () => {
    const t = await withNote()
    const wb = await Win.open(t.b, t.ws, t.note)
    wb.insert(0, '서명한 글\n')
    await wb.flush()
    await t.sync()
    wb.insert(0, '서명했지만 관리자에게 닿지 않은 글\n')
    await wb.flush()
    // 서명 전의 편집도 남긴 채 역할이 낮아진다
    wb.insert(0, '묶음에만 있는 글\n')
    await (wb as unknown as { sending: Promise<void> }).sending
    const member = (await t.a.run<{ user: string; me: boolean }[]>('ws.members', { ws: t.ws })).find((m) => !m.me)!
    await t.a.run('ws.setRole', { ws: t.ws, user: member.user, role: 'readonly' })
    await t.sync()

    expect(t.b.ws(t.ws).phase()).toBe('readonly')
    expect(t.b.modLog.query({ event: 'wsnote.write.failed', code: 'NOTE-0104' }).length).toBe(1)
    expect(wb.resets).toBeGreaterThan(0)
    // 관리자가 받은 데까지만 인정된다(역할을 낮추는 기록에 적힌 마지막 변경). 닿지 않은 변경은 서명했어도 빠진다
    const want = '서명한 글\n# 회의\n\n안건\n'
    expect((await read(t.b, t.ws, t.note)).content).toBe(want)
    expect((await read(t.a, t.ws, t.note)).content).toBe(want)
    // 읽기 전용 기기는 볼 수는 있고 쓸 수는 없다
    const again = await Win.open(t.b, t.ws, t.note)
    expect(again.text).toBe(want)
    expect((await again.pull()).writable).toBe(false)
    again.insert(0, 'x')
    await again.flush()
    expect(again.errors).toEqual(['SYNC-0407'])
    expect(await t.b.code('wsnote.create', { ws: t.ws, title: '새 노트' })).toBe('SYNC-0407')
  })

  it('NOTE-0104 디스크에 내리지 못한 편집은 버리고 그 노트만 보관된 내용으로 되돌린다', async () => {
    const t = await withNote()
    const wa = await Win.open(t.a, t.ws, t.note)
    wa.insert(0, '보관된 글\n')
    await wa.flush()
    const file = join(t.a.root, t.ws, 'docs', `${hex(docOf(t.note))}.log`)
    wa.insert(0, '보관되지 못할 글\n')
    await (wa as unknown as { sending: Promise<void> }).sending
    chmodSync(file, 0o400)
    try {
      await t.a.run('wsnote.flush', { ws: t.ws, note: t.note })
    } finally {
      chmodSync(file, 0o600)
    }
    expect(t.a.modLog.query({ event: 'wsnote.write.failed' })[0]).toMatchObject({ code: 'NOTE-0104', reason: 'STORE-0006' })
    expect(t.a.events.filter((e) => e.name === 'wsnote.reset')).toMatchObject([{ ws: t.ws, note: t.note, code: 'NOTE-0104' }])
    expect((await read(t.a, t.ws, t.note)).content).toBe('보관된 글\n# 회의\n\n안건\n')
    // 창은 새 clientID로 다시 연다
    const again = await Win.open(t.a, t.ws, t.note)
    expect(again.text).toBe('보관된 글\n# 회의\n\n안건\n')
    again.insert(0, '다시 ')
    await again.flush()
    await t.sync()
    expect((await read(t.b, t.ws, t.note)).content).toBe('다시 보관된 글\n# 회의\n\n안건\n')
  })

  it('NOTE-0105 너무 긴 본문은 받지 않는다', async () => {
    const t = await withNote()
    const v = t.a.notes.views.get(t.ws)!
    expect(codeOf(() => v.create('큰 노트', 'x'.repeat(MAX_NOTE_CHARS + 1)))).toBe('NOTE-0105')
    expect(codeOf(() => v.update(t.note, 'x'.repeat(MAX_NOTE_CHARS + 1), ''))).toBe('NOTE-0105')
    expect(codeOf(() => v.push(t.note, 7, new Uint8Array(901 * 1024)))).toBe('NOTE-0105')
    expect(await t.a.code('wsnote.create', { ws: t.ws, title: '큰 노트', content: 'x'.repeat(MAX_NOTE_CHARS + 1) })).toBe('CORE-0002')
  })

  it('꺼져 있던 기기는 빠진 편집만 받고, 다시 켜면 보관된 변경으로 노트를 다시 만든다', async () => {
    const t = await withNote()
    const wb = await Win.open(t.b, t.ws, t.note)
    wb.insert(0, '비가 먼저 ')
    await wb.flush()
    await t.sync()
    await t.b.mgr.shutdown()
    const wa = await Win.open(t.a, t.ws, t.note)
    wa.type(wa.text.length, '비가 꺼진 동안 에이가 적음\n')
    await wa.flush()
    const b2 = t.mk('b', t.b.root)
    expect((await read(b2, t.ws, t.note)).content).toBe('비가 먼저 # 회의\n\n안건\n')
    await b2.run('sync.addPeer', { ws: t.ws, addr: t.a.addr })
    await t.sync([t.a, b2])
    expect((await read(b2, t.ws, t.note)).content).toBe(wa.text)
    // 다시 켠 뒤의 창은 새 clientID를 선언한다
    const wb2 = await Win.open(b2, t.ws, t.note)
    wb2.insert(0, '다시 켬 ')
    await wb2.flush()
    await t.sync([t.a, b2])
    expect(wa.text).toBe(wb2.text)
    expect(b2.ws(t.ws).declared(docOf(t.note)).size).toBe(2)
  })

  it('CHAT-0004 CORE-0011 CORE-0013 AI는 접근을 켠 워크스페이스의 공유 노트만 읽고, 쓰기는 승인을 거치며, 편집기용 명령은 부를 수 없다', async () => {
    const t = await withNote()
    for (const [id, args] of [
      ['wsnote.list', { ws: t.ws }],
      ['wsnote.read', { ws: t.ws, note: t.note }],
    ] as const)
      expect(await t.a.code(id, args, 'ai')).toBe('CHAT-0004')
    const found = async (source: string) => (await t.a.search.search('안건', 10, source)).filter((h: SearchHit) => h.provider === 'wsnote')
    expect(await found('ai')).toEqual([])
    expect(await found('ui')).toMatchObject([{ title: '주간 회의', subtitle: '팀' }])

    await t.a.run('ws.setAi', { ws: t.ws, on: true })
    const doc = await t.a.run<WsNoteDoc>('wsnote.read', { ws: t.ws, note: t.note }, 'ai')
    expect(doc.content).toBe('# 회의\n\n안건\n')
    expect((await found('ai')).length).toBe(1)
    // 쓰기는 승인 없이는 안 된다
    expect(await t.a.code('wsnote.update', { ws: t.ws, note: t.note, content: doc.content + 'AI가 덧붙임\n', baseHash: doc.hash }, 'ai')).toBe('CORE-0013')
    await t.a.run('wsnote.update', { ws: t.ws, note: t.note, content: doc.content + 'AI가 덧붙임\n', baseHash: doc.hash }, 'ai', true)
    await t.sync()
    expect((await read(t.b, t.ws, t.note)).content).toBe('# 회의\n\n안건\nAI가 덧붙임\n')
    for (const id of ['wsnote.open', 'wsnote.push', 'wsnote.flush'])
      expect(await t.a.code(id, { ws: t.ws, note: t.note, cid: 5, update: 'AAA=' }, 'ai')).toBe('CORE-0011')
  })
})
