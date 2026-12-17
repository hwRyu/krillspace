// 일정을 붙일 업무 고르기(빠른 일정 추가, 일정 추가 폼). 고르지 않아도 된다(어느 업무에도 안 붙음).
// 기본 업무는 "어느 업무에도 안 붙은 것"이라 목록에 없다. 기본 업무 말고 업무가 없으면 아무것도 그리지 않는다.
import { useEffect, useState } from 'react'
import { t } from '../../shared/i18n'
import { cmd } from './api'

export function useProjectChoices(): { id: string; name: string }[] {
  const [list, setList] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    let live = true
    cmd('ai.config', {}).then(
      (c) => live && setList(c.projects.filter((p) => p.id !== 'default').map((p) => ({ id: p.id, name: p.name }))),
      () => live && setList([]),
    )
    return () => void (live = false)
  }, [])
  return list
}

export function ProjectSelect({ value, onChange, testid, className }: { value: string; onChange(id: string): void; testid: string; className?: string }) {
  const list = useProjectChoices()
  if (!list.length) return null
  return (
    <select className={className} data-testid={testid} aria-label={t('Project')} title={t('Add to a project (optional)')} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t('No project')}</option>
      {list.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  )
}
