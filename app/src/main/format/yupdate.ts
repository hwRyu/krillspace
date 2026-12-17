// 공유 노트의 Yjs 업데이트 확인. 체인과 권한을 통과한 'y' 변경에 대해 본다(format/chain.ts의 7번).
//
//   - 업데이트를 해석할 수 없으면 SYNC-0112.
//   - 새로 넣은 항목의 clientID가 서명한 기기가 이 문서에 선언한 것이 아니면 SYNC-0104.
//     남의 clientID로 항목을 넣으면 그 사람이 쓴 글처럼 보이고, 같은 번호의 다른 항목과 부딪혀 문서가 기기마다 달라진다.
//     삭제 집합은 확인하지 않는다(누구의 글이든 지울 수 있다).
//   - 노트는 글 하나(Y.Text 'md')뿐이다. 글자와 지운 자리가 아닌 내용(다른 타입, 하위 문서, 서식, 바이너리)이 들었으면 SYNC-0112.
// 같은 업데이트와 같은 선언 목록에는 언제나 같은 답을 낸다. 기기마다 받는 순서가 달라도 남는 변경이 같아야 한다.

import * as Y from 'yjs'
import { AppError } from '../../shared/codes'
import type { ChangeCheck } from './chain'
import { short } from './crypto'

/** 노트의 마크다운 원문을 담는 Y.Text의 이름 */
export const NOTE_TEXT = 'md'

/** 53비트 clientID의 상한 */
export const MAX_CLIENT_ID = Number.MAX_SAFE_INTEGER

export function checkYUpdate(update: Uint8Array, declared: ReadonlySet<number>, context: Record<string, unknown> = {}): void {
  let structs: { id: { client: number } }[]
  try {
    structs = Y.decodeUpdate(update).structs
  } catch {
    throw new AppError('SYNC-0112', { ...context, bytes: update.length })
  }
  for (const s of structs) {
    if (!declared.has(s.id.client)) throw new AppError('SYNC-0104', { ...context, declared: declared.size })
    if (!(s instanceof Y.Item)) continue // 지워져 정리된 자리(GC)와 빈 구간(Skip)
    const plain = s.content instanceof Y.ContentString || s.content instanceof Y.ContentDeleted
    const parent = s.parent as unknown // 해석만 한 항목의 parent는 뿌리 이름(문자열)이거나 ID이거나 null이다
    const inText = (parent === null || parent === NOTE_TEXT) && s.parentSub === null
    if (!plain || !inText) throw new AppError('SYNC-0112', { ...context, reason: 'content' })
  }
}

/** 워크스페이스가 변경을 받아들일 때 부른다 */
export const yCheck: ChangeCheck = (c, chain) => {
  if (c.payload.k === 'y') checkYUpdate(c.payload.update, chain.declared(c.dev), { dev: short(c.dev), seq: c.seq })
}

/**
 * 스냅샷에 담을 노트의 상태를 만든다: 앞선 상태와 그 뒤의 업데이트를 문서 하나에 넣어 다시 적는다.
 * 지운 글자의 내용은 빠지고 자리만 남는다. 이어지지 않는 업데이트가 있으면(앞 항목이 빠졌으면) undefined.
 */
export function compactY(parts: Uint8Array[]): Uint8Array | undefined {
  const doc = new Y.Doc()
  try {
    for (const p of parts) Y.applyUpdate(doc, p)
    if (doc.store.pendingStructs || doc.store.pendingDs) return undefined
    return Y.encodeStateAsUpdate(doc)
  } finally {
    doc.destroy()
  }
}

/** 상태 여러 개를 하나로 합친다(스냅샷을 둘 이상 받았을 때) */
export const mergeY = (parts: Uint8Array[]): Uint8Array => (parts.length === 1 ? parts[0] : Y.mergeUpdates(parts))

/**
 * 압축 전의 상태·업데이트(parts)를 모은 것과 스냅샷의 상태(state)가 같은 노트인가.
 * 넣은 항목과 지운 자리가 같고(Y.snapshot) 글도 같아야 한다. 항목 번호를 같게 맞추고 글자만 바꾼 위조도 글에서 드러난다.
 * 이어지지 않는 업데이트가 남으면 같지 않다고 본다.
 */
export function sameY(parts: Uint8Array[], state: Uint8Array): boolean {
  const a = new Y.Doc()
  const b = new Y.Doc()
  try {
    for (const p of parts) Y.applyUpdate(a, p)
    Y.applyUpdate(b, state)
    if (a.store.pendingStructs || a.store.pendingDs || b.store.pendingStructs || b.store.pendingDs) return false
    if (!Y.equalSnapshots(Y.snapshot(a), Y.snapshot(b))) return false
    return a.getText(NOTE_TEXT).toString() === b.getText(NOTE_TEXT).toString()
  } catch {
    return false
  } finally {
    a.destroy()
    b.destroy()
  }
}
