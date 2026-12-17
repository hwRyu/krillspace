// 워크스페이스 하나의 공유 노트. 받아들인 변경으로 노트 목록(목차의 note, noten, noted)과 노트별 Yjs 문서(y)를 만든다.
//
// 노트의 원본은 Y.Text 'md'에 담은 마크다운 원문이다. 기기마다 메인 프로세스에 노트별 Y.Doc을 하나 두고(받는 문서),
// 창은 자기 Y.Doc으로 편집해 업데이트를 보낸다. 받는 문서는 항목을 만들지 않는다: Yjs는 자기 clientID가 든 변경을
// 밖에서 받으면 clientID를 바꾸기 때문이다. 메인이 글을 써야 할 때(AI, 명령의 본문 저장)는 따로 둔 쓰는 문서를 쓴다.
//
// clientID: 창마다, 실행마다 새 53비트 값. 그 노트에 처음 쓸 때 'cid' 변경으로 선언한다. 받는 쪽은 'y' 변경에
// 새로 든 항목의 clientID가 서명한 기기의 선언에 있는지 본다(format/yupdate.ts, 워크스페이스가 받아들일 때 확인한다).
//
// 서명: 창에서 온 편집은 받는 문서에 바로 넣고, 묶어서(format/batch.ts) 변경 하나로 서명한다. 서명한 변경이 디스크에
// 내려간 뒤에야 다른 기기로 간다(Workspace.write). 서명하지 못하면 그 노트를 보관된 변경으로 되돌린다(NOTE-0104).
//
// 어느 순서로 받아도 결과가 같다: 본문은 Yjs가 합치고, 이름은 (논리 시계, 해시)가 가장 큰 것이 남고, 지우기는 되돌리지 않는다.
//
// 채널: 노트는 채널에 속한다(ch). 공개 채널의 노트와 채널 없는 노트는 목차 문서에 적고, 비공개 채널의 노트는 그 채널의 정보 문서(chanDoc)에
// 적으며 본문 문서도 그 채널의 문서다(scope, 채널 키로 잠김). 그래서 비공개 채널의 노트는 그 채널에 든 기기만 받는다.
// 노트의 이름 바꾸기와 지우기는 노트를 만든 기록과 같은 문서(home)에 쓴 것만 본다. 공개 채널의 노트는 다른 공개 채널로 옮길 수 있다('notec').
//
// 폴더: 채널 안에 폴더를 둔다('nfo', 폴더 안에 폴더를 3단계까지). 노트는 'notef'로 폴더에 넣는다. 둘 다 노트 목록과 같은 문서에 적고
// (논리 시계, 해시)가 가장 큰 것이 남는다. 폴더가 지워졌거나, 노트가 다른 채널로 옮겨져 폴더의 채널과 다르면 위 폴더(없으면 맨 위)로 본다.
// 폴더끼리 서로를 위 폴더로 가리키게 되면(동시에 옮김) 그 폴더들은 맨 위로 본다.

import { createHash, randomBytes } from 'node:crypto'
import * as Y from 'yjs'
import { AppError, type ErrorCode } from '../../shared/codes'
import type { WsNoteDoc, WsNoteFolder, WsNoteInfo, WsNoteOpen } from '../../shared/api'
import { merge3 } from '../../shared/merge'
import { textEdits } from '../../shared/textdiff'
import { makeLink } from '../core/links'
import type { ModuleLogger } from '../core/log'
import { Batcher, type BatchOptions } from '../format/batch'
import type { Change } from '../format/change'
import { hex, sha256, short } from '../format/crypto'
import { NOTE_TEXT, checkYUpdate } from '../format/yupdate'
import { docKey, type Applied, type Workspace } from '../sync/workspace'
import { chanDoc, tocDoc } from '../chat/view'

const enc = new TextEncoder()
/** 노트 하나의 본문 문서 */
export const noteDoc = (note: Uint8Array) => sha256(enc.encode('krillspace/1/doc/note\0'), note).subarray(0, 16)
/** 본문 전체를 받는 저장의 한도(글자 수). 변경 하나가 기록 크기 한도(1MiB)를 넘지 않게 한다 */
export const MAX_NOTE_CHARS = 300_000
/** 창이 한 번에 보내는 편집의 한도 */
export const MAX_PUSH_BYTES = 900 * 1024
const BASES_MAX = 8
/** 폴더 안에 폴더를 둘 수 있는 깊이(맨 위 폴더가 1) */
export const MAX_FOLDER_DEPTH = 3
/** 최근 편집 시각을 기억하는 노트 수 */
const EDITED_MAX = 5000
const EDITED_SAVE_MS = 5000

export const hashOf = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32)

/** 새 Yjs clientID(53비트, 0이 아님) */
export function newClientId(): number {
  const b = randomBytes(7)
  return (b[0] & 0x1f) * 2 ** 48 + b.readUIntBE(1, 6) || 1
}

interface Stamp {
  clock: number
  hash: string
}
const newer = (a: Stamp, b: Stamp | undefined) => !b || a.clock > b.clock || (a.clock === b.clock && a.hash > b.hash)

interface Note extends Stamp {
  id: string
  doc: Uint8Array
  /** 본문 문서의 키(docKey: 비공개 채널이면 채널 ID가 붙음) */
  docHex: string
  title: string
  at: number
  /** 노트를 만든 기록이 놓인 문서(목차 또는 비공개 채널의 정보 문서). 이름 바꾸기·지우기는 같은 문서의 것만 본다 */
  home: string
  /** 비공개 채널의 노트면 그 채널 */
  scope?: Uint8Array
  /** 만들 때 정한 채널(hex) */
  ch?: string
}

interface Folder extends Stamp {
  id: string
  name: string
  /** 폴더가 있는 채널(hex). 비공개 채널의 폴더는 그 채널 */
  ch?: string
  /** 적힌 위 폴더 */
  p?: string
  del: boolean
  /** 폴더를 적은 문서(목차 또는 비공개 채널의 정보 문서) */
  home: string
  scope?: Uint8Array
}

/** 노트를 만든 문서와 노트 ID로 짝을 짓는다 */
const homed = (home: string, id: string) => `${home}:${id}`

/** 노트가 어느 채널에 들어갈지: 공개 채널(목차에 적음) 또는 비공개 채널(그 채널의 문서에 적음) */
export interface NoteChannel {
  id: Uint8Array
  private: boolean
}

interface Body {
  docId: Uint8Array
  docHex: string
  scope?: Uint8Array
  y: Y.Doc
  text: Y.Text
  /** 메인이 글을 쓸 때만 만든다. 선언한 clientID(mainCid)를 쓴다 */
  writer?: Y.Doc
  batch: Batcher<Uint8Array>
  /** 최근에 read로 내준 내용(해시 → 글). 본문 전체 저장을 합칠 때의 기준 */
  bases: Map<string, string>
}

export type NoteNotice =
  | { kind: 'list' }
  /** cid는 그 편집을 보낸 창 */
  | { kind: 'update'; note: string; update: Uint8Array; cid?: number }
  | { kind: 'reset'; note?: string; code?: ErrorCode }

export interface NotesViewOptions {
  now?: () => number
  /** 묶기의 타이머(시험용) */
  timers?: Pick<BatchOptions<Uint8Array>, 'setTimer' | 'clearTimer' | 'idleMs' | 'maxWaitMs' | 'maxBytes'>
}

export class NotesView {
  private readonly toc: string
  private readonly tocId: Uint8Array
  private notes = new Map<string, Note>()
  /** homed(home, id) → 가장 최근 이름 */
  private renames = new Map<string, Stamp & { title: string }>()
  /** homed(home, id) → 지운 기록 */
  private dels = new Map<string, Stamp>()
  /** 공개 채널 노트의 옮기기(목차의 것만) */
  private moves = new Map<string, Stamp & { ch?: string }>()
  /** homed(home, 폴더 ID) → 폴더의 가장 최근 상태 */
  private folders = new Map<string, Folder>()
  /** homed(home, 노트 ID) → 노트를 넣은 폴더 */
  private places = new Map<string, Stamp & { f?: string }>()
  /** 노트 → 마지막 편집을 본 시각(이 기기). meta.noteEdited에 모아 쓴다 */
  private editedMap?: Map<string, number>
  /** 처음 쓸 때 meta.json에서 읽는다(워크스페이스를 만드는 중에는 아직 없다) */
  private get edited(): Map<string, number> {
    return (this.editedMap ??= new Map(Object.entries(this.ws.meta?.noteEdited ?? {}).sort((x, y) => x[1] - y[1])))
  }
  private editedTimer?: ReturnType<typeof setTimeout>
  /** 본문 문서 → 노트 */
  private byDoc = new Map<string, string>()
  private bodies = new Map<string, Body>()
  /** 이번 실행에서 메인이 쓰는 clientID. 노트를 되돌리면 새로 만든다 */
  private mainCid = newClientId()
  private resetting = false
  private readonly now: () => number
  gen = 1
  ignored = 0

  constructor(
    readonly ws: Workspace,
    private readonly log: ModuleLogger,
    private readonly notify: (n: NoteNotice) => void,
    private readonly o: NotesViewOptions = {},
  ) {
    this.tocId = tocDoc(ws.id)
    this.toc = hex(this.tocId)
    this.now = o.now ?? Date.now
  }

  // ---------------------------------------------------------------------------------------------
  // 받은 변경
  // ---------------------------------------------------------------------------------------------

  /** 워크스페이스가 문서를 다시 만들기 시작한다(권한이 줄어든 기록). 이어서 남은 변경이 다시 온다 */
  reset(): void {
    this.resetting = true
    // 아직 서명하지 않은 편집은 지금 서명해 본다. 권한이 남아 있으면 다시 만들 때 함께 확인된다
    for (const b of this.bodies.values()) b.batch.flush()
    this.resetting = false
    for (const b of this.bodies.values()) this.dispose(b)
    this.notes = new Map()
    this.renames = new Map()
    this.dels = new Map()
    this.moves = new Map()
    this.folders = new Map()
    this.places = new Map()
    this.byDoc = new Map()
    this.bodies = new Map()
    this.mainCid = newClientId()
    this.gen++
    this.log.warn('wsnote.reset', { ws: short(this.ws.id), gen: this.gen })
    this.notify({ kind: 'reset' })
    this.notify({ kind: 'list' })
  }

  private dispose(b: Body) {
    b.y.destroy()
    b.writer?.destroy()
  }

  private ignore(c: Change) {
    this.ignored++
    this.log.warn('wsnote.event.ignored', { code: 'NOTE-0102', ws: short(this.ws.id), k: c.payload.k, doc: short(c.doc), dev: short(c.dev), seq: c.seq, opId: c.op })
  }

  apply(a: Applied): void {
    const c = a.change
    const p = c.payload
    const doc = hex(c.doc)
    const stamp: Stamp = { clock: c.clock, hash: hex(a.hash) }
    // 노트 목록을 적는 문서: 목차, 또는 비공개 채널의 정보 문서
    const listDoc = c.scope ? doc === hex(chanDoc(c.scope)) : doc === this.toc
    switch (p.k) {
      case 'note': {
        if (!listDoc) return this.ignore(c)
        const id = hex(p.id)
        const had = this.notes.get(id)
        // 같은 ID로 두 번 만들면 먼저 것(시계가 작은 것)이 남는다
        if (had && !newer(had, stamp)) return
        const docId = noteDoc(p.id)
        const docHex = docKey(docId, c.scope)
        if (had) this.byDoc.delete(had.docHex)
        // 비공개 채널의 노트는 언제나 그 채널에 속한다
        const ch = c.scope ? hex(c.scope) : p.ch && hex(p.ch)
        this.notes.set(id, { ...stamp, id, doc: docId, docHex, title: p.title, at: p.at, home: doc, scope: c.scope, ch })
        this.byDoc.set(docHex, id)
        return this.notify({ kind: 'list' })
      }
      case 'noten': {
        if (!listDoc) return this.ignore(c)
        const key = homed(doc, hex(p.id))
        const r = { ...stamp, title: p.title }
        if (!newer(r, this.renames.get(key))) return
        this.renames.set(key, r)
        if (!a.replay) this.touch(hex(p.id))
        return this.notify({ kind: 'list' })
      }
      case 'noted': {
        if (!listDoc) return this.ignore(c)
        const key = homed(doc, hex(p.id))
        if (this.dels.has(key)) return
        this.dels.set(key, stamp)
        return this.notify({ kind: 'list' })
      }
      case 'notec': {
        if (c.scope || doc !== this.toc) return this.ignore(c)
        const id = hex(p.id)
        const r = { ...stamp, ch: p.ch && hex(p.ch) }
        if (!newer(r, this.moves.get(id))) return
        this.moves.set(id, r)
        return this.notify({ kind: 'list' })
      }
      case 'nfo': {
        if (!listDoc) return this.ignore(c)
        const id = hex(p.id)
        const key = homed(doc, id)
        const r: Folder = { ...stamp, id, name: p.name, ch: c.scope ? hex(c.scope) : p.ch && hex(p.ch), p: p.p && hex(p.p), del: p.del === true, home: doc, scope: c.scope }
        const old = this.folders.get(key)
        // 지우기는 되돌리지 않는다: 지운 것과 동시에 이름을 바꾸거나 옮긴 기록이 나중이어도 지운 채로 둔다(받는 순서와 상관없이 같은 결과)
        if (old?.del && !r.del) return
        if (!r.del && !newer(r, old)) return
        if (r.del && old?.del && !newer(r, old)) return
        this.folders.set(key, r)
        return this.notify({ kind: 'list' })
      }
      case 'notef': {
        if (!listDoc) return this.ignore(c)
        const key = homed(doc, hex(p.id))
        const r = { ...stamp, f: p.f && hex(p.f) }
        if (!newer(r, this.places.get(key))) return
        this.places.set(key, r)
        if (!a.replay) this.touch(hex(p.id))
        return this.notify({ kind: 'list' })
      }
      case 'y': {
        if (listDoc) return
        if (!a.replay) {
          const note = this.byDoc.get(docKey(c.doc, c.scope))
          if (note) this.touch(note)
        }
        // 이 기기의 창이 보낸 편집은 받을 때 이미 넣었다
        if (a.local && !a.replay) return
        Y.applyUpdate(this.bodyOf(c.doc, c.scope).y, p.update, a.replay ? 'replay' : 'peer')
        return
      }
      default:
        return
    }
  }

  /**
   * 스냅샷에 담긴 본문(워크스페이스가 확인하고 푼 것). 그 문서의 변경보다 먼저 오고, 겹쳐 받아도 결과는 같다.
   * 새로 받은 것이면 열어 둔 창에도 전해진다.
   */
  snapshot(docId: Uint8Array, scope: Uint8Array | undefined, state: Uint8Array, replay: boolean): void {
    if (hex(docId) === this.toc || (scope && hex(docId) === hex(chanDoc(scope)))) return
    Y.applyUpdate(this.bodyOf(docId, scope).y, state, replay ? 'replay' : 'peer')
  }

  private bodyOf(docId: Uint8Array, scope?: Uint8Array): Body {
    const docHex = docKey(docId, scope)
    const had = this.bodies.get(docHex)
    if (had) return had
    const y = new Y.Doc()
    const b: Body = {
      docId,
      docHex,
      scope,
      y,
      text: y.getText(NOTE_TEXT),
      bases: new Map(),
      batch: new Batcher<Uint8Array>({
        merge: (items) => Y.mergeUpdates(items),
        size: (u) => u.length,
        emit: (merged) => this.sign(b, merged),
        ...this.o.timers,
      }),
    }
    y.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'replay') return
      const note = this.byDoc.get(docHex)
      if (note) this.notify({ kind: 'update', note, update, cid: typeof origin === 'number' ? origin : undefined })
    })
    this.bodies.set(docHex, b)
    return b
  }

  // ---------------------------------------------------------------------------------------------
  // 서명
  // ---------------------------------------------------------------------------------------------

  /** 창에서 온 편집 묶음을 변경 하나로 서명한다. 못 하면 그 노트를 보관된 내용으로 되돌린다 */
  private sign(b: Body, merged: Uint8Array) {
    try {
      this.ws.write(b.docId, { k: 'y', update: merged }, undefined, b.scope)
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      this.log.error('wsnote.write.failed', { code: 'NOTE-0104', reason: e.code, ws: short(this.ws.id), doc: short(b.docId), bytes: merged.length })
      if (this.resetting) return
      this.revert(b)
    }
  }

  /** 노트 하나의 받는 문서를 보관된 변경으로 다시 만든다 */
  private revert(b: Body) {
    this.dispose(b)
    this.bodies.delete(b.docHex)
    const fresh = this.bodyOf(b.docId, b.scope)
    const state = this.ws.docState(b.docId, b.scope)
    if (state) Y.applyUpdate(fresh.y, state, 'replay')
    for (const c of this.ws.docChanges(b.docId, b.scope)) {
      const p = c.payload
      if (p.k === 'y') Y.applyUpdate(fresh.y, p.update, 'replay')
    }
    this.mainCid = newClientId()
    this.gen++
    const note = this.byDoc.get(b.docHex)
    if (note) this.notify({ kind: 'reset', note, code: 'NOTE-0104' })
  }

  /** 아직 서명하지 않은 편집을 지금 서명한다(창이 뒤로 가거나 닫힐 때, 앱을 끌 때) */
  flush(note?: string): void {
    if (note) this.bodies.get(this.need(note).docHex)?.batch.flush()
    else {
      for (const b of [...this.bodies.values()]) b.batch.flush()
      if (this.editedTimer) this.saveEdited()
    }
  }

  private declare(b: Body, cid: number) {
    if (!this.ws.declared(b.docId, undefined, b.scope).has(cid)) this.ws.write(b.docId, { k: 'cid', id: cid }, undefined, b.scope)
  }

  // ---------------------------------------------------------------------------------------------
  // 읽기
  // ---------------------------------------------------------------------------------------------

  private gone(n: Note): boolean {
    return this.dels.has(homed(n.home, n.id))
  }

  private need(id: string): Note {
    const n = this.notes.get(id)
    if (!n || this.gone(n)) throw new AppError('NOTE-0101', { ws: short(this.ws.id), note: id.slice(0, 8) })
    return n
  }

  has(id: string): boolean {
    const n = this.notes.get(id)
    return !!n && !this.gone(n)
  }

  titleOf(id: string): string | undefined {
    const n = this.notes.get(id)
    return n && (this.renames.get(homed(n.home, n.id))?.title ?? n.title)
  }

  /**
   * 노트 본문 문서(범위가 없는 것)가 지금 속한 공개 채널. 채널이 없거나 지운 노트면 null, 모르는 문서면 undefined.
   * 엔진이 채널 관리자의 스냅샷을 누가 만들고 받을지 정할 때 쓴다(ws.snapChannels)
   */
  channelOfDoc(doc: Uint8Array): string | null | undefined {
    const id = this.byDoc.get(docKey(doc))
    const n = id === undefined ? undefined : this.notes.get(id)
    if (!n) return undefined
    if (n.scope || this.gone(n)) return null
    return this.channelOf(n) ?? null
  }

  /** 노트가 지금 속한 채널(hex). 공개 채널의 노트는 옮긴 기록이 이긴다 */
  channelOf(n: Note): string | undefined {
    if (n.scope) return n.ch
    const m = this.moves.get(n.id)
    return m && newer(m, n) ? m.ch : n.ch
  }

  private info(n: Note): WsNoteInfo {
    const ch = this.channelOf(n)
    return compactInfo({
      id: n.id,
      link: makeLink('wsnote', `${this.ws.hex}~${n.id}`),
      title: this.titleOf(n.id) ?? n.title,
      createdAt: n.at,
      chars: this.bodies.get(n.docHex)?.text.length ?? 0,
      channel: ch,
      private: n.scope ? true : undefined,
      folder: this.folderOfNote(n),
      edited: Math.max(n.at, this.edited.get(n.id) ?? 0),
    })
  }

  // ---------------------------------------------------------------------------------------------
  // 폴더
  // ---------------------------------------------------------------------------------------------

  /** 살아 있는 폴더면 그 폴더, 지운 폴더면 살아 있는 위 폴더. 채널이 다르거나 모르는 폴더면 없음(맨 위) */
  private liveFolder(home: string, id: string | undefined, ch: string | undefined): string | undefined {
    const seen = new Set<string>()
    while (id && !seen.has(id)) {
      seen.add(id)
      const f = this.folders.get(homed(home, id))
      if (!f || f.ch !== ch) return undefined
      if (!f.del) return id
      id = f.p
    }
    return undefined
  }

  /** 폴더의 위 폴더(지운 것은 건너뜀). 위로 따라가다 자기로 돌아오면 맨 위로 본다 */
  private parentOf(f: Folder): string | undefined {
    const up = this.liveFolder(f.home, f.p, f.ch)
    const seen = new Set<string>([f.id])
    for (let x = up; x; ) {
      if (seen.has(x)) return undefined
      seen.add(x)
      const g = this.folders.get(homed(f.home, x))
      x = g && this.liveFolder(f.home, g.p, g.ch)
    }
    return up
  }

  private folderOfNote(n: Note): string | undefined {
    return this.liveFolder(n.home, this.places.get(homed(n.home, n.id))?.f, this.channelOf(n))
  }

  /** 폴더의 깊이(맨 위 폴더가 1) */
  private depthOf(f: Folder): number {
    let d = 1
    for (let x = this.parentOf(f); x && d <= MAX_FOLDER_DEPTH + 1; d++) {
      const g = this.folders.get(homed(f.home, x))
      x = g && this.parentOf(g)
    }
    return d
  }

  /** 살아 있는 폴더(NOTE-0108 missing) */
  private needFolder(id: string): Folder {
    for (const f of this.folders.values()) if (f.id === id && !f.del) return f
    throw new AppError('NOTE-0108', { ws: short(this.ws.id), folder: id.slice(0, 8), reason: 'missing' })
  }

  private folderInfo(f: Folder): WsNoteFolder {
    const i: WsNoteFolder = { id: f.id, name: f.name }
    if (f.ch) i.channel = f.ch
    const p = this.parentOf(f)
    if (p) i.parent = p
    if (f.scope) i.private = true
    return i
  }

  /** 살아 있는 폴더들 */
  folderList(): WsNoteFolder[] {
    return [...this.folders.values()].filter((f) => !f.del).map((f) => this.folderInfo(f)).sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
  }

  /** 폴더를 만든다. parent를 주면 그 안에(채널은 위 폴더의 것), 아니면 channel의 맨 위에 */
  createFolder(name: string, channel: NoteChannel | undefined, parent: string | undefined, op?: string): WsNoteFolder {
    const id = new Uint8Array(randomBytes(16))
    const at = this.now()
    if (parent) {
      const pf = this.needFolder(parent)
      if (this.depthOf(pf) >= MAX_FOLDER_DEPTH) throw new AppError('NOTE-0108', { ws: short(this.ws.id), folder: parent.slice(0, 8), reason: 'depth' })
      if (channel && hex(channel.id) !== pf.ch) throw new AppError('NOTE-0108', { ws: short(this.ws.id), folder: parent.slice(0, 8), reason: 'channel' })
      this.writeFolder({ id, name, ch: pf.scope ? undefined : pf.ch, p: fromHex(pf.id), at }, pf.home, pf.scope, op)
    } else if (channel?.private) this.writeFolder({ id, name, at }, hex(chanDoc(channel.id)), channel.id, op)
    else this.writeFolder({ id, name, ch: channel?.id && hex(channel.id), at }, this.toc, undefined, op)
    const f = this.needFolder(hex(id))
    this.log.info('wsnote.folder.created', { ws: short(this.ws.id), folder: f.id.slice(0, 8), scope: f.scope && short(f.scope), opId: op })
    return this.folderInfo(f)
  }

  private writeFolder(s: { id: Uint8Array; name: string; ch?: string; p?: Uint8Array; del?: true; at: number }, home: string, scope: Uint8Array | undefined, op?: string) {
    this.ws.write(fromHex(home), { k: 'nfo', id: s.id, name: s.name, ...(s.ch ? { ch: fromHex(s.ch) } : {}), ...(s.p ? { p: s.p } : {}), ...(s.del ? { del: true as const } : {}), at: s.at }, op, scope)
  }

  /** 폴더 상태를 고쳐 다시 적는다(이름, 지우기). 위 폴더는 지금 보이는 것으로 적는다 */
  private rewrite(f: Folder, patch: { name?: string; del?: true }, op?: string) {
    const p = this.parentOf(f)
    this.writeFolder({ id: fromHex(f.id), name: patch.name ?? f.name, ch: f.scope ? undefined : f.ch, p: p ? fromHex(p) : undefined, del: patch.del, at: this.now() }, f.home, f.scope, op)
  }

  renameFolder(id: string, name: string, op?: string): WsNoteFolder {
    const f = this.needFolder(id)
    this.rewrite(f, { name }, op)
    this.log.info('wsnote.folder.renamed', { ws: short(this.ws.id), folder: id.slice(0, 8), opId: op })
    return this.folderInfo(this.needFolder(id))
  }

  /** 폴더를 지운다. 안의 노트와 폴더는 위 폴더(없으면 맨 위)로 올라간다 */
  deleteFolder(id: string, op?: string): void {
    const f = this.needFolder(id)
    this.rewrite(f, { del: true }, op)
    this.log.info('wsnote.folder.deleted', { ws: short(this.ws.id), folder: id.slice(0, 8), opId: op })
  }

  /** 노트를 폴더에 넣는다(folder가 없으면 채널의 맨 위로). 노트와 같은 채널의 폴더만(NOTE-0108 channel) */
  place(note: string, folder: string | undefined, op?: string): WsNoteInfo {
    const n = this.need(note)
    let f: Folder | undefined
    if (folder) {
      f = this.needFolder(folder)
      if (f.home !== n.home || f.ch !== this.channelOf(n)) throw new AppError('NOTE-0108', { ws: short(this.ws.id), folder: folder.slice(0, 8), reason: 'channel' })
    }
    this.ws.write(fromHex(n.home), f ? { k: 'notef', id: fromHex(n.id), f: fromHex(f.id), at: this.now() } : { k: 'notef', id: fromHex(n.id), at: this.now() }, op, n.scope)
    this.log.info('wsnote.placed', { ws: short(this.ws.id), note: n.id.slice(0, 8), opId: op })
    return this.info(n)
  }

  /** 폴더가 어느 채널의 것인지(노트를 그 폴더에 만들 때) */
  folderChannel(id: string): { channel?: string; private: boolean } {
    const f = this.needFolder(id)
    return { channel: f.ch, private: !!f.scope }
  }

  /** 노트를 고친 것을 봤다. 모아 두었다가 meta.json에 쓴다 */
  private touch(note: string) {
    this.edited.delete(note)
    this.edited.set(note, this.now())
    if (this.editedTimer) return
    this.editedTimer = setTimeout(() => this.saveEdited(), EDITED_SAVE_MS)
    this.editedTimer.unref?.()
  }

  saveEdited(): void {
    if (this.editedTimer) clearTimeout(this.editedTimer)
    this.editedTimer = undefined
    while (this.edited.size > EDITED_MAX) this.edited.delete(this.edited.keys().next().value!)
    this.ws.meta.noteEdited = Object.fromEntries(this.edited)
    this.ws.saveMeta()
  }

  list(): WsNoteInfo[] {
    return [...this.notes.values()]
      .filter((n) => !this.gone(n))
      .map((n) => this.info(n))
      .sort((a, b) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1))
  }

  textOf(id: string): string {
    const n = this.need(id)
    return this.bodyOf(n.doc, n.scope).text.toString()
  }

  read(id: string): WsNoteDoc {
    const n = this.need(id)
    const b = this.bodyOf(n.doc, n.scope)
    const content = b.text.toString()
    const hash = hashOf(content)
    b.bases.delete(hash)
    b.bases.set(hash, content)
    if (b.bases.size > BASES_MAX) b.bases.delete(b.bases.keys().next().value!)
    return { info: this.info(n), content, hash }
  }

  /** 제목이나 본문에 검색어가 든 노트 */
  search(query: string, limit: number): { info: WsNoteInfo; snippet: string }[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const out: { info: WsNoteInfo; snippet: string }[] = []
    for (const info of this.list()) {
      const text = this.textOf(info.id)
      const at = text.toLowerCase().indexOf(q)
      if (at < 0 && !info.title.toLowerCase().includes(q)) continue
      const from = Math.max(0, at - 40)
      out.push({ info, snippet: at < 0 ? '' : text.slice(from, at + q.length + 100).replace(/\s+/g, ' ') })
      if (out.length >= limit) break
    }
    return out
  }

  /** 링크 색인용: 노트의 링크와 본문 */
  texts(): [link: string, text: string][] {
    return this.list().map((i) => [i.link, this.textOf(i.id)])
  }

  // ---------------------------------------------------------------------------------------------
  // 쓰기
  // ---------------------------------------------------------------------------------------------

  /** 노트를 만든다. channel이 없으면 채널 없는 노트, 비공개 채널이면 그 채널의 문서에 적고 본문도 채널 키로 잠근다 */
  create(title: string, content: string, op?: string, channel?: NoteChannel): WsNoteInfo {
    if (content.length > MAX_NOTE_CHARS) throw new AppError('NOTE-0105', { size: content.length, max: MAX_NOTE_CHARS })
    const id = new Uint8Array(randomBytes(16))
    const at = this.now()
    if (channel?.private) this.ws.write(chanDoc(channel.id), { k: 'note', id, title, at, ch: channel.id }, op, channel.id)
    else this.ws.write(this.tocId, channel ? { k: 'note', id, title, at, ch: channel.id } : { k: 'note', id, title, at }, op)
    const n = this.need(hex(id))
    if (content) this.writeText(this.bodyOf(n.doc, n.scope), content, op)
    this.touch(n.id)
    this.log.info('wsnote.created', { ws: short(this.ws.id), note: n.id.slice(0, 8), chars: content.length, scope: n.scope && short(n.scope), opId: op })
    return this.info(n)
  }

  /** 노트를 만든 기록과 같은 문서에 쓴다 */
  private writeHome(n: Note, payload: { k: 'noten'; id: Uint8Array; title: string; at: number } | { k: 'noted'; id: Uint8Array; at: number }, op?: string) {
    this.ws.write(fromHex(n.home), payload, op, n.scope)
  }

  rename(id: string, title: string, op?: string): WsNoteInfo {
    const n = this.need(id)
    this.writeHome(n, { k: 'noten', id: fromHex(n.id), title, at: this.now() }, op)
    this.log.info('wsnote.renamed', { ws: short(this.ws.id), note: n.id.slice(0, 8), opId: op })
    return this.info(n)
  }

  remove(id: string, op?: string): void {
    const n = this.need(id)
    this.bodies.get(n.docHex)?.batch.flush()
    this.writeHome(n, { k: 'noted', id: fromHex(n.id), at: this.now() }, op)
    this.log.info('wsnote.deleted', { ws: short(this.ws.id), note: n.id.slice(0, 8), opId: op })
  }

  /** 공개 채널의 노트를 다른 공개 채널로(채널을 주지 않으면 채널 없는 노트로) 옮긴다. 비공개 채널의 노트는 옮기지 않는다(NOTE-0106) */
  move(id: string, channel: Uint8Array | undefined, op?: string): WsNoteInfo {
    const n = this.need(id)
    if (n.scope) throw new AppError('NOTE-0106', { ws: short(this.ws.id), note: n.id.slice(0, 8), reason: 'private' })
    this.ws.write(this.tocId, channel ? { k: 'notec', id: fromHex(n.id), ch: channel, at: this.now() } : { k: 'notec', id: fromHex(n.id), at: this.now() }, op)
    this.log.info('wsnote.moved', { ws: short(this.ws.id), note: n.id.slice(0, 8), opId: op })
    return this.info(n)
  }

  /** 화면이 노트를 연다. sv는 화면의 문서가 이미 가진 데까지(Yjs 상태 벡터) */
  open(id: string, sv?: Uint8Array): WsNoteOpen & { bytes: Uint8Array } {
    const n = this.need(id)
    const b = this.bodyOf(n.doc, n.scope)
    let bytes: Uint8Array
    try {
      bytes = Y.encodeStateAsUpdate(b.y, sv)
    } catch {
      bytes = Y.encodeStateAsUpdate(b.y)
    }
    return { info: this.info(n), update: '', bytes, gen: this.gen, writable: this.ws.phase() === 'active' }
  }

  /**
   * 창에서 온 편집. cid는 그 창의 clientID이고, 업데이트에 새로 든 항목은 모두 그 clientID여야 한다.
   * 이 노트에 처음 쓰는 clientID면 먼저 선언한다. 받는 문서에 바로 넣고, 서명은 묶어서 한다.
   */
  push(id: string, cid: number, update: Uint8Array): void {
    const n = this.need(id)
    if (update.length > MAX_PUSH_BYTES) throw new AppError('NOTE-0105', { size: update.length, max: MAX_PUSH_BYTES })
    const phase = this.ws.phase()
    if (phase !== 'active') throw new AppError('SYNC-0407', { ws: short(this.ws.id), reason: phase })
    checkYUpdate(update, new Set([cid]), { note: n.id.slice(0, 8) })
    const b = this.bodyOf(n.doc, n.scope)
    this.declare(b, cid)
    Y.applyUpdate(b.y, update, cid)
    this.touch(n.id)
    b.batch.push(update)
  }

  /**
   * 본문 전체를 바꾼다(AI, 명령). baseHash는 read가 내준 해시다. 그 뒤로 다른 사람이 고쳤으면 줄 단위로 합치고,
   * 같은 곳을 고쳤거나 기준을 모르면 NOTE-0103.
   */
  update(id: string, content: string, baseHash: string, op?: string): { status: 'saved' | 'merged' } & WsNoteDoc {
    const n = this.need(id)
    if (content.length > MAX_NOTE_CHARS) throw new AppError('NOTE-0105', { size: content.length, max: MAX_NOTE_CHARS })
    const b = this.bodyOf(n.doc, n.scope)
    const current = b.text.toString()
    let next = content
    let status: 'saved' | 'merged' = 'saved'
    if (hashOf(current) !== baseHash) {
      const base = b.bases.get(baseHash)
      if (base === undefined) throw new AppError('NOTE-0103', { ws: short(this.ws.id), note: n.id.slice(0, 8), reason: 'base' })
      const m = merge3(base, content, current)
      if (!m.clean) throw new AppError('NOTE-0103', { ws: short(this.ws.id), note: n.id.slice(0, 8), reason: 'conflict', count: m.conflicts })
      next = m.text
      status = 'merged'
    }
    this.writeText(b, next, op)
    this.log.info('wsnote.updated', { ws: short(this.ws.id), note: n.id.slice(0, 8), status, chars: next.length, opId: op })
    return { status, ...this.read(id) }
  }

  /** 메인이 글을 고친다. 쓰는 문서에서 바뀐 곳만 넣고 지워 변경 하나로 서명한 뒤 받는 문서에 넣는다 */
  private writeText(b: Body, next: string, op?: string) {
    b.batch.flush()
    let w = b.writer
    if (!w) {
      w = b.writer = new Y.Doc()
      w.clientID = this.mainCid
    }
    Y.applyUpdate(w, Y.encodeStateAsUpdate(b.y, Y.encodeStateVector(w)), 'sync')
    const cid = w.clientID
    const t = w.getText(NOTE_TEXT)
    const edits = textEdits(t.toString(), next)
    if (edits.length === 0) return
    const parts: Uint8Array[] = []
    const collect = (u: Uint8Array, origin: unknown) => {
      if (origin !== 'sync') parts.push(u)
    }
    w.on('update', collect)
    w.transact(() => {
      // 뒤에서부터 고치면 앞의 위치가 바뀌지 않는다
      for (let i = edits.length - 1; i >= 0; i--) {
        const e = edits[i]
        if (e.del) t.delete(e.at, e.del)
        if (e.ins) t.insert(e.at, e.ins)
      }
    })
    w.off('update', collect)
    if (parts.length === 0) return
    const update = parts.length === 1 ? parts[0] : Y.mergeUpdates(parts)
    const note = this.byDoc.get(b.docHex)
    if (note) this.touch(note)
    try {
      this.declare(b, cid)
      this.ws.write(b.docId, { k: 'y', update }, op, b.scope)
    } catch (e) {
      // 쓰는 문서에만 남은 편집은 버린다. 다음에 새로 만든다
      w.destroy()
      b.writer = undefined
      this.mainCid = newClientId()
      throw e
    }
    Y.applyUpdate(b.y, update, 'main')
  }
}

const fromHex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
const compactInfo = (i: WsNoteInfo): WsNoteInfo => {
  if (i.channel === undefined) delete i.channel
  if (i.private === undefined) delete i.private
  if (i.folder === undefined) delete i.folder
  return i
}
