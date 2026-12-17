// 3자 병합. 기준(base)에서 갈라진 두 내용을 줄 단위로 합친다.
// 메인 프로세스(파일 저장)와 화면(편집 중 반영)이 같은 함수를 쓴다.

import { diff3Merge } from 'node-diff3'
import { t } from './i18n'

export type MergeResult =
  | { clean: true; text: string }
  | { clean: false; text: string; conflicts: number }

export interface MergeLabels {
  ours: string
  theirs: string
}

const lines = (s: string) => (s === '' ? [] : s.split(/(?<=\n)/))
const endLine = (s: string) => (s === '' || s.endsWith('\n') ? s : s + '\n')

/**
 * @param base   양쪽이 마지막으로 같았던 내용
 * @param ours   앱 쪽 현재 내용
 * @param theirs 파일(외부) 쪽 현재 내용
 * 충돌하면 text에 충돌 표시(<<<<<<< ======= >>>>>>>)를 넣어 돌려준다. 표시의 이름표는 부를 때의 언어로 쓴다.
 */
export function merge3(
  base: string,
  ours: string,
  theirs: string,
  labels: MergeLabels = { ours: t('Edited in app'), theirs: t('Changes in file') },
): MergeResult {
  if (ours === theirs) return { clean: true, text: ours }
  if (base === ours) return { clean: true, text: theirs }
  if (base === theirs) return { clean: true, text: ours }

  const regions = diff3Merge(lines(ours), lines(base), lines(theirs), { excludeFalseConflicts: true })
  let text = ''
  let conflicts = 0
  for (const r of regions) {
    if (r.ok) text += r.ok.join('')
    else if (r.conflict) {
      conflicts++
      text =
        endLine(text) +
        `<<<<<<< ${labels.ours}\n` +
        endLine(r.conflict.a.join('')) +
        '=======\n' +
        endLine(r.conflict.b.join('')) +
        `>>>>>>> ${labels.theirs}\n`
    }
  }
  return conflicts ? { clean: false, text, conflicts } : { clean: true, text }
}

/** 병합 결과를 구간으로 나눈 것. 충돌한 곳마다 어느 쪽을 남길지 고를 때 쓴다. */
export type MergeRegion = { kind: 'same'; text: string } | { kind: 'conflict'; ours: string; theirs: string }
export type Choice = 'ours' | 'theirs' | 'both'

export function mergeRegions(base: string, ours: string, theirs: string): MergeRegion[] {
  const out: MergeRegion[] = []
  for (const r of diff3Merge(lines(ours), lines(base), lines(theirs), { excludeFalseConflicts: true })) {
    if (r.ok) {
      const text = r.ok.join('')
      const last = out[out.length - 1]
      if (last?.kind === 'same') last.text += text
      else if (text) out.push({ kind: 'same', text })
    } else if (r.conflict) out.push({ kind: 'conflict', ours: r.conflict.a.join(''), theirs: r.conflict.b.join('') })
  }
  return out
}

/** 충돌한 곳마다 고른 쪽으로 내용을 만든다. choices는 충돌 구간의 순서대로다. 둘 다는 내 편집 다음에 파일의 변경을 둔다. */
export function resolveRegions(regions: MergeRegion[], choices: Choice[]): string {
  let i = 0
  let text = ''
  for (const r of regions) {
    if (r.kind === 'same') {
      text += r.text
      continue
    }
    const c = choices[i++] ?? 'both'
    text += c === 'ours' ? r.ours : c === 'theirs' ? r.theirs : endLine(r.ours) + r.theirs
  }
  return text
}
