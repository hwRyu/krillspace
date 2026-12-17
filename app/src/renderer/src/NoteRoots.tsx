// 노트 폴더(노트 탭): 기본 노트 폴더를 바꾸고, 노트 폴더를 더하거나 목록에서 뺀다.
// 더한 폴더는 노트 트리의 맨 위에 기본 노트 폴더와 나란히 보이고, 그 안에서 폴더와 노트를 기본 노트 폴더처럼 다룬다.
import { useCallback, useEffect, useState } from 'react'
import type { NoteRootsView } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'
import { IconButton } from './Icon'

/** 노트 폴더 목록. 노트 폴더가 바뀌면(note.folders) 다시 읽는다 */
export function useNoteRoots(onError: (e: unknown) => void): [NoteRootsView | null, () => void] {
  const [view, setView] = useState<NoteRootsView | null>(null)
  const load = useCallback(() => void cmd('note.roots', {}).then(setView, onError), [onError])
  useEffect(() => {
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'vault.opened') load()
    })
  }, [load])
  return [view, load]
}

interface Props {
  view: NoteRootsView | null
  onChanged(): void
  onClose(): void
  onError(e: unknown): void
}

export function NoteRootsDialog({ view, onChanged, onClose, onError }: Props) {
  const [busy, setBusy] = useState(false)
  const act = (p: Promise<{ changed: boolean }>) => {
    setBusy(true)
    p.then((r) => r.changed && onChanged(), onError).finally(() => setBusy(false))
  }
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-label={t('Notes folders')} data-testid="note-roots" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{t('Notes folders')}</h2>
        <p className="faint">{t('Notes are .md files in these folders. Add a folder to keep a separate set of documents; in the note list it sits at the top level next to the default folder. Removing a folder from this list leaves its files where they are.')}</p>
        <ul className="plain-list note-roots">
          {view?.roots.map((r) => (
            <li key={r.key || 'primary'} data-testid="note-root" data-key={r.key}>
              <span className="note-root-text">
                <span className="note-root-name">
                  {r.name}
                  {r.primary && <span className="faint"> · {t('Default')}</span>}
                  {!r.ok && <span className="warn"> · {t('Folder not found')}</span>}
                </span>
                <span className="mono faint settings-path">{r.path}</span>
              </span>
              <IconButton icon="external" label={t('Open folder')} data-testid="note-root-open" onClick={() => void cmd('vault.reveal', r.key ? { key: r.key } : {}).catch(onError)} />
              {r.primary ? (
                <IconButton icon="edit" label={view.locked ? t('Set by the environment') : t('Change folder')} data-testid="note-root-change" disabled={busy || view.locked} onClick={() => act(cmd('vault.choose', {}))} />
              ) : (
                <IconButton icon="close" label={t('Remove from list')} data-testid="note-root-remove" disabled={busy} onClick={() => act(cmd('note.rootRemove', { key: r.key }))} />
              )}
            </li>
          ))}
        </ul>
        <div className="dialog-actions">
          <button data-testid="note-root-add" disabled={busy} onClick={() => act(cmd('note.rootAdd', {}))}>
            {t('Add folder')}
          </button>
          <span className="spacer" />
          <button onClick={onClose}>{t('Close')}</button>
        </div>
      </div>
    </div>
  )
}
