// 사람을 고르는 칸: 비공개 채널 만들기, DM 시작, 사용자 그룹, 관리자 복구 담당자, 채널에 멤버 더하기.
// 사람이 많아도 쓰게 한다: 목록은 정한 높이 안에서 스크롤하고, 사람이 몇 명을 넘으면 이름으로 찾는 칸을 보인다.
// 고른 사람은 목록 위에 따로 보여서, 찾는 글자로 목록이 줄어도 누구를 골랐는지 안다.
// 찾는 칸에서 Enter는 첫 번째 사람을 고르고(폼을 보내지 않는다), Esc는 찾는 글자를 지운다.

import { useMemo, useState } from 'react'
import { t } from '../../shared/i18n'
import { Icon, IconButton } from './Icon'

export interface Person {
  user: string
  name: string
  me?: boolean
}

/** 이 수 이상이면 찾는 칸과 고른 사람 줄을 보인다 */
export const SEARCH_FROM = 6

const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/\s+/g, '')
/** 이름에 찾는 글자가 들어 있는가(대소문자와 띄어쓰기를 가리지 않는다) */
export const matchName = (name: string, q: string): boolean => norm(name).includes(norm(q))

const label = (p: Person) => p.name || t('(no name)')

interface PickProps {
  people: Person[]
  picked: string[]
  onToggle(user: string): void
  /** 고를 수 있는 최대 수. 다 고르면 나머지 칸을 끈다 */
  max?: number
  disabled?: boolean
  /** 고를 사람이 아무도 없을 때 */
  empty: string
  /** 칸 전체의 data-testid. 찾는 칸은 `${testid}-search` */
  testid: string
  /** 체크 상자마다의 data-testid */
  itemTestid: string
  /** 사람 수와 상관없이 찾는 칸을 늘 보인다(DM 시작처럼 사람을 찾는 것이 먼저인 곳) */
  alwaysSearch?: boolean
  /** 열자마자 찾는 칸에 초점 */
  autoFocus?: boolean
  /** 찾는 칸이 비었을 때 Enter(고른 사람으로 마무리) */
  onDone?(): void
}

/** 여러 사람을 고른다(체크 상자) */
export function PeoplePicker(p: PickProps) {
  const [q, setQ] = useState('')
  const many = p.people.length >= SEARCH_FROM || (!!p.alwaysSearch && p.people.length > 0)
  const shown = useMemo(() => (q.trim() ? p.people.filter((x) => matchName(x.name, q)) : p.people), [p.people, q])
  const full = p.max !== undefined && p.picked.length >= p.max
  const byUser = useMemo(() => new Map(p.people.map((x) => [x.user, x])), [p.people])
  const pickedPeople = p.picked.map((u) => byUser.get(u)).filter((x): x is Person => !!x)
  const canPick = (x: Person) => !p.disabled && (p.picked.includes(x.user) || !full)
  return (
    <div className="people-pick" data-testid={p.testid}>
      {many && (
        <Search
          value={q}
          onChange={setQ}
          testid={`${p.testid}-search`}
          autoFocus={p.autoFocus}
          onEnter={() => {
            if (!q.trim()) return p.onDone?.()
            const first = shown.find(canPick)
            if (!first) return
            p.onToggle(first.user)
            setQ('')
          }}
        />
      )}
      {many && pickedPeople.length > 0 && (
        <div className="people-chips" data-testid={`${p.testid}-picked`}>
          {pickedPeople.map((x) => (
            <span key={x.user} className="people-chip">
              {label(x)}
              {!p.disabled && <IconButton icon="close" label={t('Remove {name}', { name: label(x) })} onClick={() => p.onToggle(x.user)} />}
            </span>
          ))}
        </div>
      )}
      <div className="people-list" role="group">
        {p.people.length === 0 && <span className="faint">{p.empty}</span>}
        {p.people.length > 0 && shown.length === 0 && <span className="faint">{t('No one matches "{q}".', { q: q.trim() })}</span>}
        {shown.map((x) => (
          <label key={x.user} className="check">
            <input type="checkbox" data-testid={p.itemTestid} checked={p.picked.includes(x.user)} disabled={!canPick(x)} onChange={() => p.onToggle(x.user)} /> {label(x)}
            {x.me && <span className="faint"> {t('(me)')}</span>}
          </label>
        ))}
      </div>
      {(many || p.max !== undefined) && p.people.length > 0 && (
        <span className="faint people-count" data-testid={`${p.testid}-count`}>
          {p.max !== undefined ? t('{count} of {max} picked', { count: p.picked.length, max: p.max }) : t('{count} picked', { count: p.picked.length })}
        </span>
      )}
    </div>
  )
}

interface AddProps {
  people: Person[]
  onAdd(user: string): void
  disabled?: boolean
  testid: string
  placeholder: string
}

/** 한 사람씩 더한다(채널에 멤버 더하기). 찾는 칸에 적으면 맞는 사람이 정한 높이 안에 나온다 */
export function PersonAdder(p: AddProps) {
  const [q, setQ] = useState('')
  const shown = useMemo(() => (q.trim() ? p.people.filter((x) => matchName(x.name, q)) : p.people), [p.people, q])
  const add = (user: string) => {
    p.onAdd(user)
    setQ('')
  }
  return (
    <div className="people-pick" data-testid={p.testid}>
      <Search value={q} onChange={setQ} testid={`${p.testid}-search`} placeholder={p.placeholder} onEnter={() => shown[0] && !p.disabled && add(shown[0].user)} />
      <ul className="people-list people-add">
        {shown.length === 0 && <li className="faint">{t('No one matches "{q}".', { q: q.trim() })}</li>}
        {shown.map((x) => (
          <li key={x.user}>
            <span className="who">{label(x)}</span>
            <IconButton icon="plus" label={t('Add {name}', { name: label(x) })} data-testid={`${p.testid}-item`} disabled={p.disabled} onClick={() => add(x.user)} />
          </li>
        ))}
      </ul>
    </div>
  )
}

/** 사람 목록 위의 찾는 칸(목록만 줄인다: 채널의 멤버, 워크스페이스 멤버) */
export function Search(p: { value: string; onChange(v: string): void; onEnter?(): void; testid: string; placeholder?: string; autoFocus?: boolean }) {
  return (
    <label className="people-search">
      <Icon name="search" />
      <input
        type="search"
        data-testid={p.testid}
        autoFocus={p.autoFocus}
        value={p.value}
        maxLength={60}
        placeholder={p.placeholder ?? t('Search by name')}
        aria-label={p.placeholder ?? t('Search by name')}
        onChange={(e) => p.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            p.onEnter?.()
          } else if (e.key === 'Escape' && p.value) {
            e.stopPropagation()
            p.onChange('')
          }
        }}
      />
    </label>
  )
}
