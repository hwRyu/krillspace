// AI가 바꾼 것: 대화의 차례와 결과 카드 아래, AI 기록에 보이는 "바꾼 것" 줄들. 노트의 고침은 전과 후를 비교해 보고, 되돌릴 수 있는 것은 되돌린다.
// 기록과 되돌리기는 메인이 한다(ai/changes.ts). 그 뒤에 더 바뀐 것을 되돌리려 하면 먼저 묻는다.
import { diffComm } from 'node-diff3'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AiChange } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { Icon, IconButton } from './Icon'
import { commandTitle } from './Palette'
import { useLinkTitles } from './pins'

/** 바꾼 것 전부(새 것이 앞). 바뀔 때마다 다시 읽는다 */
export function useAiChanges(onError: (e: unknown) => void): AiChange[] {
  const [list, setList] = useState<AiChange[]>([])
  useEffect(() => {
    const load = () => void cmd('ai.changes', {}).then(setList, onError)
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'ai.changed' && e.what === 'changes') load()
    })
  }, [onError])
  return list
}

/** 실행 ID → 그 실행이 바꾼 것(한 순서대로) */
export function changesByRun(list: AiChange[]): Map<string, AiChange[]> {
  const out = new Map<string, AiChange[]>()
  for (const c of [...list].reverse()) if (c.run) out.set(c.run, [...(out.get(c.run) ?? []), c])
  return out
}

/** 되돌린다. 그 뒤에 더 바뀌었으면 물어보고 그래도 하라고 하면 덮는다 */
export async function undoChange(c: AiChange): Promise<void> {
  const r = await cmd('ai.undoChange', { id: c.id })
  if (r.status !== 'conflict') return
  if (!window.confirm(t('This was changed again after the AI changed it. Undo anyway? The later edits will be lost.'))) return
  const again = await cmd('ai.undoChange', { id: c.id, force: true })
  if (again.status === 'conflict') throw new Error(t('It changed again just now. Try once more.'))
}

const ICON: Record<string, string> = { note: 'notes', wsnote: 'notes', tasks: 'todo', calendar: 'calendar', chat: 'chat' }

interface Line {
  kind: 'same' | 'del' | 'add' | 'skip'
  text: string
}

/** 줄 단위 비교. 같은 줄이 길게 이어지면 앞뒤 두 줄만 남기고 접는다 */
export function diffLines(before: string, after: string): Line[] {
  const out: Line[] = []
  for (const h of diffComm(before.split('\n'), after.split('\n'))) {
    if ('common' in h) {
      const c = h.common as string[]
      if (c.length <= 5) out.push(...c.map((text) => ({ kind: 'same' as const, text })))
      else out.push(...c.slice(0, 2).map((text) => ({ kind: 'same' as const, text })), { kind: 'skip', text: String(c.length - 4) }, ...c.slice(-2).map((text) => ({ kind: 'same' as const, text })))
    } else {
      out.push(...(h.buffer1 as string[]).map((text) => ({ kind: 'del' as const, text })), ...(h.buffer2 as string[]).map((text) => ({ kind: 'add' as const, text })))
    }
  }
  return out
}

function DiffDialog({ change, name, onClose, onError }: { change: AiChange; name: string; onClose(): void; onError(e: unknown): void }) {
  const [lines, setLines] = useState<Line[] | null>(null)
  useEffect(() => {
    void cmd('ai.changeDiff', { id: change.id }).then((d) => setLines(diffLines(d.before, d.after)), (e) => (onError(e), onClose()))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [change.id])
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), onClose())
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="dialog wide ai-diff" role="dialog" aria-label={t('What the AI changed')} data-testid="ai-diff" onMouseDown={(e) => e.stopPropagation()}>
        <div className="ai-diff-head">
          <h2>{name || commandTitle(change.title)}</h2>
          <span className="spacer" />
          {change.undo === 'yes' && <IconButton icon="reset" label={t('Undo this change')} data-testid="ai-diff-undo" onClick={() => void undoChange(change).then(onClose, onError)} />}
          <IconButton icon="close" label={t('Close')} data-testid="ai-diff-close" onClick={onClose} />
        </div>
        <p className="faint">{t('Red lines are what was there before the AI changed it; green lines are what the AI wrote.')}</p>
        <pre className="ai-diff-body" data-testid="ai-diff-body">
          {(lines ?? []).map((l, i) =>
            l.kind === 'skip' ? (
              <span key={i} className="ai-diff-skip">
                {t('… {count} unchanged lines', { count: l.text })}
                {'\n'}
              </span>
            ) : (
              <span key={i} className={`ai-diff-${l.kind}`}>
                {l.kind === 'del' ? '− ' : l.kind === 'add' ? '+ ' : '  '}
                {l.text}
                {'\n'}
              </span>
            ),
          )}
        </pre>
      </div>
    </div>
  )
}

/** 바꾼 것들의 줄. compact면 머리("바꾼 것 n") 없이 줄만 */
export function ChangeList({ changes, onOpenLink, onError }: { changes: AiChange[]; onOpenLink(link: string): void; onError(e: unknown): void }) {
  const links = useMemo(() => [...new Set(changes.flatMap((c) => (c.link ? [c.link] : [])))].slice(0, 50), [changes])
  const titles = useLinkTitles(links)
  const [diff, setDiff] = useState<AiChange | null>(null)
  const [busy, setBusy] = useState('')
  const undo = useCallback(
    (c: AiChange) => {
      setBusy(c.id)
      void undoChange(c)
        .catch(onError)
        .finally(() => setBusy(''))
    },
    [onError],
  )
  if (!changes.length) return null
  const nameOf = (c: AiChange) => (c.link ? titles.get(c.link)?.title || '' : '')
  return (
    <div className="ai-changes" data-testid="ai-changes">
      <span className="faint ai-changes-head">{t('Changed {count}', { count: changes.length })}</span>
      <ul>
        {changes.map((c) => (
          <li key={c.id} data-testid="ai-change" data-undo={c.undo} className={c.undo === 'done' ? 'undone' : undefined}>
            <Icon name={ICON[c.command.split('.')[0]] ?? 'edit'} />
            <span className="ai-change-what">{commandTitle(c.title)}</span>
            {c.link && titles.get(c.link)?.exists !== false ? (
              <button className="ai-change-target" title={c.link} onClick={() => onOpenLink(c.link!)}>
                {nameOf(c) || t('Open what changed')}
              </button>
            ) : (
              <span className="ai-change-target faint">{nameOf(c)}</span>
            )}
            <span className="spacer" />
            {c.diff && <IconButton icon="eye" label={t('See what changed')} data-testid="ai-change-diff" onClick={() => setDiff(c)} />}
            {c.undo === 'yes' && <IconButton icon="reset" label={t('Undo this change')} data-testid="ai-change-undo" disabled={busy === c.id} onClick={() => undo(c)} />}
            {c.undo === 'done' && <span className="chip ai-change-done">{t('Undone')}</span>}
          </li>
        ))}
      </ul>
      {diff && <DiffDialog change={changes.find((c) => c.id === diff.id) ?? diff} name={nameOf(diff)} onClose={() => setDiff(null)} onError={onError} />}
    </div>
  )
}
