// 파일 검색이 어디를 찾는지 알린다. 파일 찾기 창(FileFinder)과 파일 검색 화면(FilesPane)이 함께 쓴다.
// 이름 검색은 OS의 검색 도구(맥 Spotlight, 윈도우 Everything)가 있으면 이 컴퓨터 전체를, 없으면 설정의 "훑을 폴더"만 찾는다(file.scope).
// 찾는 곳을 모르면 "왜 안 나오지?"가 되므로, 검색 칸 옆에 늘 보이고 결과가 없을 때는 풀어서 알린다.

import { useEffect, useState } from 'react'
import type { FileScope } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd } from './api'

/** 지금 찾는 곳. tick이 바뀌면 다시 읽는다(검색 도구를 쓸 수 없어 폴더 훑기로 넘어갔을 수 있다).
 *  설정에서 찾는 곳을 바꾸면(file.scope.changed) 바로 다시 읽는다 */
export function useFileScope(tick: unknown): FileScope | null {
  const [scope, setScope] = useState<FileScope | null>(null)
  const [changed, setChanged] = useState(0)
  useEffect(
    () =>
      bridge.onEvent((e) => {
        if (e.name === 'file.scope.changed') setChanged((n) => n + 1)
      }),
    [],
  )
  useEffect(() => {
    let stale = false
    cmd('file.scope', {}).then(
      (s) => !stale && setScope(s),
      () => undefined, // 알리지 못해도 검색은 된다. 실패는 메인이 기록한다
    )
    return () => {
      stale = true
    }
  }, [tick, changed])
  return scope
}

const whole = (s: FileScope) => s.tool !== 'scan'

/** 한두 낱말: 검색 칸 옆의 표시 */
export function scopeShort(s: FileScope): string {
  return whole(s) ? t('All of this computer') : t('{count} folders', { count: s.folders })
}

/** 풀어 쓴 글: 툴팁과 결과가 없을 때의 안내 */
export function scopeText(s: FileScope): string {
  if (s.tool === 'spotlight') return t('File names are searched across this computer, using Spotlight.')
  if (s.tool === 'everything') return t('File names are searched across this computer, using Everything.')
  if (s.tool === 'drives' && s.own)
    return s.indexing
      ? t('The app is indexing the file names on this computer\'s drives. Until it finishes, only the folders chosen in Settings are searched.')
      : t("File names are searched across this computer, using the app's own index.")
  if (s.tool === 'drives')
    return s.indexing
      ? t("Everything isn't available, so the app is indexing the file names on this computer's drives. Until it finishes, only the folders chosen in Settings are searched.")
      : t("File names are searched across this computer, using the app's own index (Everything isn't available).")
  if (s.folders === 0) return t('No folders to search are chosen yet.')
  const names = s.names.join(', ') + (s.folders > s.names.length ? ', …' : '')
  const text = t('Only the {count} folders chosen in Settings are searched: {names}.', { count: s.folders, names })
  return s.deep < s.folders ? `${text} ${t('Folders inside them are searched only where "Subfolders" is on.')}` : text
}

/** 검색 칸 옆의 작은 표시. 누르면 설정의 파일 검색 탭 */
export function ScopeChip({ scope, onSettings, testid }: { scope: FileScope | null; onSettings(): void; testid: string }) {
  if (!scope) return null
  return (
    <button type="button" className="scope-chip" data-testid={testid} data-tool={scope.tool} data-tip={`${scopeText(scope)} ${t('Click to open the search settings.')}`} data-tip-wide="" onClick={onSettings}>
      {scopeShort(scope)}
    </button>
  )
}

/** 결과가 없을 때: 어디를 찾았는지와, 폴더만 찾는 때에는 폴더를 정하러 가는 길 */
export function ScopeNote({ scope, onSettings, testid }: { scope: FileScope | null; onSettings(): void; testid: string }) {
  if (!scope) return null
  return (
    <div className="scope-note" data-testid={testid}>
      {scopeText(scope)}
      {whole(scope) ? ` ${t('Hidden files, system folders and disks the search tool has not indexed do not show up.')}` : ''}{' '}
      {!whole(scope) && (
        <button type="button" className="link" data-testid={`${testid}-settings`} onClick={onSettings}>
          {t('Choose folders to search')}
        </button>
      )}
    </div>
  )
}
