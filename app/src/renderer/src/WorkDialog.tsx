// 작업 탭의 업무 > 플러그인·MCP 서버에서 뜨는 창의 틀과, 플러그인 변수(설명서 8판의 vars)를 넣는 칸.
// 틀: 머리(제목은 자르지 않고 줄을 바꾼다, 설명 한 줄, 닫기) · 본문(넘치면 본문만 스크롤) · 아래 단추 줄(오른쪽 정렬).

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../shared/i18n'
import type { PluginInfo, PluginVarsView } from '../../shared/plugins'
import { bridge, cmd, CommandError } from './api'
import { IconButton } from './Icon'

/**
 * 창 틀. 바깥을 누르거나 Esc면 닫는다.
 * 왼쪽 목록 안에서 열어도 그 목록의 단추·글 스타일을 물려받지 않게 body 바로 아래에 그린다
 */
export function WorkDialog({ title, intro, testid, wide, onClose, footer, children }: { title: string; intro?: ReactNode; testid: string; wide?: boolean; onClose(): void; footer?: ReactNode; children: ReactNode }) {
  return createPortal(
    <div className="overlay top" data-testid={testid} onMouseDown={onClose} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
      <div className={`dialog work-dialog${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <header className="wd-head">
          <div className="wd-titles">
            <h2>{title}</h2>
            {intro && <p className="faint">{intro}</p>}
          </div>
          <IconButton icon="close" label={t('Close')} data-testid={`${testid}-close`} onClick={onClose} />
        </header>
        <div className="wd-body">{children}</div>
        {footer && <footer className="wd-foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  )
}

/** 창 안의 묶음 제목 */
export function WdSection({ title, aside, children, testid }: { title: string; aside?: ReactNode; children: ReactNode; testid?: string }) {
  return (
    <section className="wd-section" data-testid={testid}>
      <h3>
        <span>{title}</span>
        {aside}
      </h3>
      {children}
    </section>
  )
}

/** 업무에서 그 플러그인의 변수 상태(바뀌면 다시 읽는다). 변수가 없는 플러그인이면 undefined */
export function usePluginVars(plugin: PluginInfo | undefined, project: string): [PluginVarsView | undefined, () => void] {
  const [view, setView] = useState<PluginVarsView>()
  const id = plugin?.vars?.length ? plugin.id : undefined
  const load = useCallback(() => {
    if (!id) return setView(undefined)
    void cmd('plugin.vars', { id, project }).then(setView, () => setView(undefined))
  }, [id, project])
  useEffect(() => {
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'plugin.changed' && (!('id' in e) || e.id === id)) load()
    })
  }, [load, id])
  return [view, load]
}

/** 업무가 쓰는 플러그인들 가운데 꼭 넣어야 하는 값이 빈 것(플러그인 ID → 빈 변수의 이름) */
export function useMissingVars(plugins: PluginInfo[], project: string): Record<string, string[]> {
  const [out, setOut] = useState<Record<string, string[]>>({})
  const ids = plugins.filter((p) => p.vars?.length).map((p) => p.id).join(',')
  useEffect(() => {
    const list = plugins.filter((p) => p.vars?.length)
    const load = () =>
      void Promise.all(list.map((p) => cmd('plugin.vars', { id: p.id, project }).then((v) => [p.id, v.missing] as const, () => [p.id, [] as string[]] as const))).then((rows) =>
        setOut(Object.fromEntries(rows.filter(([, m]) => m.length))),
      )
    load()
    return bridge.onEvent((e) => {
      if (e.name === 'plugin.changed') load()
    })
    // 목록이 바뀔 때만 다시 읽는다(ids)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, project])
  return out
}

/**
 * 플러그인의 변수 칸(업무별). 기본 업무가 아니면 칸마다 "기본 업무 값 쓰기"가 있다.
 * 비밀 변수는 값을 보이지 않고, 비워 두고 저장하면 넣어 둔 값을 그대로 둔다
 */
export function PluginVarsForm({ plugin, project, view, onSaved }: { plugin: PluginInfo; project: string; view: PluginVarsView; onSaved(): void }) {
  const isDef = project === 'default'
  const [inherit, setInherit] = useState<Record<string, boolean>>({})
  const [text, setText] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  // 읽어 온 값으로 칸을 맞춘다(저장한 뒤 다시 읽을 때도)
  useEffect(() => {
    setInherit(Object.fromEntries(view.vars.map((v) => [v.name, !isDef && v.inherited])))
    setText(Object.fromEntries(view.vars.map((v) => [v.name, v.inherited ? '' : (v.value ?? '')])))
  }, [view, isDef])
  const decl = (name: string) => plugin.vars?.find((x) => x.name === name)
  const save = async () => {
    setBusy(true)
    setError('')
    setSaved(false)
    const values: Record<string, string | null> = {}
    for (const v of view.vars) {
      const d = decl(v.name)
      if (!d) continue
      if (!isDef && inherit[v.name]) {
        if (!v.inherited) values[v.name] = null
        continue
      }
      const typed = (text[v.name] ?? '').trim()
      // 비밀 값: 새로 넣지 않았으면 그대로 둔다
      if (d.secret && typed === '' && v.set && !v.inherited) continue
      if (!d.secret && typed === (v.inherited ? '' : (v.value ?? '')) && !v.inherited) continue
      values[v.name] = typed === '' && isDef ? null : typed
    }
    try {
      if (Object.keys(values).length) await cmd('plugin.setVars', { id: plugin.id, project, values })
      setSaved(true)
      onSaved()
    } catch (e) {
      setError(e instanceof CommandError ? e.error.user : t('Could not process the request.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="var-form" data-testid="plugin-vars">
      {view.vars.map((v) => {
        const d = decl(v.name)
        if (!d) return null
        const useDef = !isDef && !!inherit[v.name]
        const empty = !v.set && !d.optional
        return (
          <div key={v.name} className={`var-row${empty ? ' empty' : ''}`} data-testid="plugin-var" data-name={v.name} data-set={v.set ? 'yes' : 'no'}>
            <label className="var-label" htmlFor={`var-${plugin.id}-${v.name}`}>
              {d.title}
              {d.optional && <span className="faint"> {t('(optional)')}</span>}
              {d.secret && <span className="var-tag">{t('secret')}</span>}
            </label>
            {d.help && <p className="faint var-help">{d.help}</p>}
            <div className="var-input">
              <input
                id={`var-${plugin.id}-${v.name}`}
                data-testid="plugin-var-input"
                type={d.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                disabled={busy || useDef}
                value={useDef ? (d.secret ? '' : (v.value ?? '')) : (text[v.name] ?? '')}
                placeholder={
                  useDef
                    ? v.set
                      ? d.secret
                        ? t('Saved on the Default project')
                        : ''
                      : t('Empty on the Default project')
                    : d.secret && v.set && !v.inherited
                      ? t('Saved. Type a new value to change it.')
                      : (d.default ?? '')
                }
                onChange={(e) => (setSaved(false), setText((x) => ({ ...x, [v.name]: e.target.value })))}
                onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void save()}
              />
            </div>
            {!isDef && (
              <label className="var-inherit">
                <input type="checkbox" data-testid="plugin-var-inherit" disabled={busy} checked={useDef} onChange={(e) => (setSaved(false), setInherit((x) => ({ ...x, [v.name]: e.target.checked })))} />
                {t('Use the value of the Default project')}
              </label>
            )}
          </div>
        )
      })}
      <div className="var-actions">
        {error && (
          <span className="warn" data-testid="plugin-vars-error">
            {error}
          </span>
        )}
        {saved && !error && (
          <span className="faint" data-testid="plugin-vars-saved">
            {t('Saved.')}
          </span>
        )}
        <span className="spacer" />
        <button type="button" className="primary" data-testid="plugin-vars-save" disabled={busy} onClick={() => void save()}>
          {t('Save')}
        </button>
      </div>
    </div>
  )
}
