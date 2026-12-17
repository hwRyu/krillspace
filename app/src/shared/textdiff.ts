// 글 하나를 다른 글로 바꾸는 편집 목록. 본문 전체를 받아 저장하는 경로(AI, 명령)가 공유 노트의 원본(Y.Text)에
// 바뀐 곳만 넣고 지우도록 할 때 쓴다. 전체를 지우고 다시 넣으면 그 사이 다른 사람이 친 글이 지워진다.

import { diffIndices } from 'node-diff3'

export interface TextEdit {
  /** 원래 글에서의 위치(UTF-16 단위) */
  at: number
  /** 지울 길이 */
  del: number
  ins: string
}

const lines = (s: string) => (s === '' ? [] : s.split(/(?<=\n)/))

/** a를 b로 바꾸는 편집. 줄 단위로 바뀐 곳을 찾고, 그 안에서 앞뒤의 같은 글자는 뺀다. 위치가 작은 것부터 겹치지 않게 돌려준다. */
export function textEdits(a: string, b: string): TextEdit[] {
  if (a === b) return []
  const la = lines(a)
  const lb = lines(b)
  const startA: number[] = [0]
  for (const l of la) startA.push(startA[startA.length - 1] + l.length)
  const out: TextEdit[] = []
  for (const h of diffIndices(la, lb)) {
    let at = startA[h.buffer1[0]]
    let old = la.slice(h.buffer1[0], h.buffer1[0] + h.buffer1[1]).join('')
    let ins = lb.slice(h.buffer2[0], h.buffer2[0] + h.buffer2[1]).join('')
    let head = 0
    const max = Math.min(old.length, ins.length)
    while (head < max && old.charCodeAt(head) === ins.charCodeAt(head)) head++
    // 대리 쌍의 가운데에서 자르지 않는다
    if (head > 0 && isHigh(old.charCodeAt(head - 1))) head--
    at += head
    old = old.slice(head)
    ins = ins.slice(head)
    let tail = 0
    const maxTail = Math.min(old.length, ins.length)
    while (tail < maxTail && old.charCodeAt(old.length - 1 - tail) === ins.charCodeAt(ins.length - 1 - tail)) tail++
    if (tail > 0 && isLow(old.charCodeAt(old.length - tail))) tail--
    if (tail > 0) {
      old = old.slice(0, old.length - tail)
      ins = ins.slice(0, ins.length - tail)
    }
    if (old.length > 0 || ins.length > 0) out.push({ at, del: old.length, ins })
  }
  return out
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff

/** 편집을 글에 적용한다(확인용) */
export function applyEdits(a: string, edits: TextEdit[]): string {
  let out = ''
  let pos = 0
  for (const e of edits) {
    out += a.slice(pos, e.at) + e.ins
    pos = e.at + e.del
  }
  return out + a.slice(pos)
}
