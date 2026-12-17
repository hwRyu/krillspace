// 충돌한 곳마다 어느 쪽을 남길지 고른다. 충돌하지 않은 부분은 이미 합쳐져 있다.
import { useEffect, useState } from 'react'
import type { Choice, MergeRegion } from '../../shared/merge'
import { t } from '../../shared/i18n'

interface Props {
  regions: MergeRegion[]
  onApply(choices: Choice[]): void
  onClose(): void
}

const LABEL: Record<Choice, string> = { ours: t('My edits'), theirs: t('File changes'), both: t('Both') }
/** 충돌한 곳 바로 앞의 두 줄을 보여 위치를 알린다 */
const tail = (text: string) => text.replace(/\n$/, '').split('\n').slice(-2).join('\n')

export function ConflictDialog({ regions, onApply, onClose }: Props) {
  const conflicts = regions.flatMap((r, i) => (r.kind === 'conflict' ? [{ ...r, before: regions[i - 1]?.kind === 'same' ? tail((regions[i - 1] as { text: string }).text) : '' }] : []))
  const [choices, setChoices] = useState<(Choice | undefined)[]>([])
  // 고르는 동안 파일이 또 바뀌어 충돌한 곳이 달라지면 처음부터 고른다
  const shape = conflicts.map((c) => `${c.ours}\u0000${c.theirs}`).join('\u0001')
  useEffect(() => setChoices([]), [shape])
  const done = conflicts.length > 0 && conflicts.every((_, i) => choices[i])

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="dialog wide" role="dialog" aria-label={t('Choose conflict resolutions')} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{t('{count} conflicts', { count: conflicts.length })}</h2>
        <p className="faint">{t('The app and another program changed the same places. Choose which side to keep for each. Everything else is already merged.')}</p>
        <div className="hunks">
          {conflicts.map((c, i) => (
            <section className="hunk" key={i} data-testid="hunk">
              {c.before && <pre className="hunk-context">{c.before}</pre>}
              <div className="hunk-sides">
                {(['ours', 'theirs'] as const).map((side) => (
                  <div key={side} className={`hunk-side ${choices[i] === side || choices[i] === 'both' ? 'chosen' : ''}`}>
                    <div className="hunk-label">{LABEL[side]}</div>
                    <pre>{c[side] || <span className="faint">{t('(deleted)')}</span>}</pre>
                  </div>
                ))}
              </div>
              <div className="hunk-choice" role="radiogroup" aria-label={t('Conflict {n}', { n: i + 1 })}>
                {(['ours', 'theirs', 'both'] as const).map((choice) => (
                  <button
                    key={choice}
                    role="radio"
                    aria-checked={choices[i] === choice}
                    className={choices[i] === choice ? 'on' : ''}
                    onClick={() => setChoices((all) => Object.assign([...all], { [i]: choice }))}
                  >
                    {LABEL[choice]}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
        <div className="dialog-actions">
          <button className="primary" disabled={!done} onClick={() => onApply(choices as Choice[])}>
            {t('Save choices')}
          </button>
          <button className="ghost" onClick={onClose}>
            {t('Cancel')}
          </button>
        </div>
      </div>
    </div>
  )
}
