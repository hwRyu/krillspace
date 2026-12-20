// AI가 보여 준 것(run.shows)을 PC와 폰이 같은 말과 모양으로 보이게 하는 것들.
import type { AgentShow } from './api'
import { t } from './i18n'

/** 카드에 적는 종류 */
export function showName(x: AgentShow): string {
  if (x.kind === 'markdown') return t('Text')
  if (x.kind === 'file') return t('File')
  const type = /^krillspace:\/\/([a-z]+)\//.exec(x.link)?.[1]
  return type === 'note' || type === 'wsnote' ? t('Note') : type === 'artifact' ? t('Artifact') : type === 'file' ? t('File') : t('Link')
}

/** 카드의 아이콘(PC와 폰 모두에 있는 이름) */
export const showIcon = (x: AgentShow): 'file' | 'notes' | 'artifact' => (x.kind === 'link' ? (x.link.includes('//artifact/') ? 'artifact' : 'notes') : 'file')

/** 작은 그림을 box 안에서 몇 배로 키울지(정수 배라야 픽셀이 또렷하다). 키울 것이 없으면 1 */
export const smallScale = (w: number, h: number, box: number): number => (w > 0 && h > 0 ? Math.max(1, Math.floor(box / Math.max(w, h))) : 1)
