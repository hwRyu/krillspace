// 열려 있는 노트 하나의 저장 상태. 편집을 모아 메인에 저장하고, 외부 변경을 편집기에 반영한다.
//
// 화면은 "메인이 마지막으로 확인해 준 내용"(synced)을 기준으로 편집한다.
// 저장할 때 그 기준의 해시를 함께 보내고, 그 사이 파일이 밖에서 바뀌었으면 메인이 3자 병합한다.

import type { NoteDoc, NoteMeta, UpdateResult } from '../../shared/api'
import { merge3, mergeRegions, resolveRegions, type Choice, type MergeRegion } from '../../shared/merge'

export type SaveState = 'saved' | 'dirty' | 'saving' | 'conflict' | 'failed'

export interface Conflict {
  /** 파일의 현재 내용 */
  theirs: string
  theirsHash: string
  theirsRev: number
  code: 'NOTE-0005' | 'NOTE-0008'
}

export interface EditorPort {
  getText(): string
  /** 커서를 되도록 유지하며 내용을 바꾼다. 이 변경은 onLocalEdit를 부르지 않는다. */
  setText(text: string): void
}

export interface SessionDeps {
  editor: EditorPort
  /** 메인의 note.update 명령 */
  update(id: string, content: string, baseHash: string): Promise<UpdateResult>
  onState(s: SaveState, c: Conflict | undefined): void
  onError(e: unknown): void
  onMeta(m: NoteMeta): void
  saveDelayMs?: number
}

export class NoteSession {
  readonly id: string
  private syncedText: string
  private syncedHash: string
  private syncedRev: number
  private timer: ReturnType<typeof setTimeout> | undefined
  private inFlight: Promise<void> | undefined
  private closed = false
  state: SaveState = 'saved'
  conflict: Conflict | undefined

  private readonly editor: EditorPort

  constructor(
    doc: NoteDoc,
    private readonly d: SessionDeps,
  ) {
    this.editor = d.editor
    this.id = doc.meta.id
    this.syncedText = doc.content
    this.syncedHash = doc.meta.hash
    this.syncedRev = doc.meta.rev
  }

  private set(state: SaveState) {
    this.state = state
    if (state !== 'conflict') this.conflict = undefined
    if (!this.closed) this.d.onState(state, this.conflict)
  }

  private adopt(meta: NoteMeta, text: string) {
    this.syncedText = text
    this.syncedHash = meta.hash
    this.syncedRev = meta.rev
    this.d.onMeta(meta)
  }

  /** 사용자가 편집기를 고쳤다. */
  onLocalEdit() {
    if (this.closed || this.state === 'conflict') return // 고를 때까지 저장하지 않는다
    this.set('dirty')
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), this.d.saveDelayMs ?? 350)
  }

  /** 지금 저장한다. 노트를 바꾸거나 창을 닫기 전에 부른다. */
  async flush(): Promise<void> {
    if (this.closed) return
    clearTimeout(this.timer)
    if (this.inFlight) await this.inFlight
    if (this.state === 'conflict') return
    if (this.editor.getText() === this.syncedText) {
      if (this.state !== 'failed') this.set('saved')
      return
    }
    this.inFlight = this.save().finally(() => (this.inFlight = undefined))
    await this.inFlight
  }

  private async save(): Promise<void> {
    const sent = this.editor.getText()
    this.set('saving')
    try {
      const r = await this.d.update(this.id, sent, this.syncedHash)
      if (r.status === 'conflict') {
        this.conflict = { theirs: r.theirs, theirsHash: r.meta.hash, theirsRev: r.meta.rev, code: r.code }
        this.set('conflict')
        return
      }
      const stored = r.status === 'merged' ? r.content : sent
      if (r.status === 'merged') {
        // 저장을 기다리는 동안 더 친 글자가 있으면 그것까지 합친다
        const now = this.editor.getText()
        this.editor.setText(now === sent ? stored : merge3(sent, now, stored).text)
      }
      this.adopt(r.meta, stored)
      if (this.editor.getText() === stored) this.set('saved')
      else this.onLocalEdit()
    } catch (e) {
      this.set('failed')
      this.d.onError(e)
    }
  }

  /** 다른 프로그램이 파일을 고쳤다는 알림. */
  onExternal(meta: NoteMeta, content: string) {
    if (this.closed || meta.rev <= this.syncedRev) return // 이미 반영한 변경
    if (this.state === 'conflict' && this.conflict) {
      this.conflict = { ...this.conflict, theirs: content, theirsHash: meta.hash, theirsRev: meta.rev }
      this.d.onState('conflict', this.conflict)
      return
    }
    if (this.inFlight) return // 진행 중인 저장을 메인이 이 변경과 병합한다
    if (this.editor.getText() === this.syncedText) {
      this.editor.setText(content)
      this.adopt(meta, content)
      this.set('saved')
    } else {
      void this.flush() // 편집 중: 저장하면 메인이 병합한다
    }
  }

  /** 충돌: 내 편집을 남긴다(파일의 변경을 덮어쓴다). */
  async keepMine() {
    await this.resolveWith(this.editor.getText())
  }

  /** 충돌: 파일의 내용을 쓴다(내 편집을 버린다). */
  takeTheirs() {
    const c = this.conflict
    if (!c) return
    this.editor.setText(c.theirs)
    this.syncedText = c.theirs
    this.syncedHash = c.theirsHash
    this.syncedRev = c.theirsRev
    this.set('saved')
  }

  /** 충돌: 양쪽을 충돌 표시와 함께 모두 남긴다. */
  async keepBoth() {
    const c = this.conflict
    if (!c) return
    await this.resolveWith(merge3(this.syncedText, this.editor.getText(), c.theirs).text)
  }

  /** 충돌을 구간으로 나눈 것. 기준은 메인이 마지막으로 확인해 준 내용이다. */
  conflictRegions(): MergeRegion[] {
    return this.conflict ? mergeRegions(this.syncedText, this.editor.getText(), this.conflict.theirs) : []
  }

  /** 충돌: 충돌한 곳마다 고른 쪽을 남긴다. */
  async resolveChoices(choices: Choice[]) {
    await this.resolveWith(resolveRegions(this.conflictRegions(), choices))
  }

  private async resolveWith(text: string) {
    const c = this.conflict
    if (!c) return
    this.editor.setText(text)
    this.syncedText = c.theirs
    this.syncedHash = c.theirsHash
    this.syncedRev = c.theirsRev
    this.set('dirty')
    await this.flush()
  }

  /** 저장하고 닫는다. 여러 번 불러도 한 번만 동작한다. */
  async close() {
    if (this.closed) return
    await this.flush()
    this.closed = true
    clearTimeout(this.timer)
  }

  /** 저장하지 않고 닫는다(노트가 삭제됐을 때). */
  discard() {
    this.closed = true
    clearTimeout(this.timer)
  }
}
