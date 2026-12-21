// 이 대화의 모델 고르기(머리 줄의 이름을 누르면 아래에서 올라온다). PC의 AgentPick.tsx와 같다. 목록은 PC가 그 AI에게 물어 준다
import { useEffect, useState } from 'react'
import { AGENT_NAMES, type AgentThread, type ThreadModelChoices } from '../shared/api'
import { t } from '../shared/i18n'
import { SheetHead, useApp } from './ui'

export function ModelSheet({ thread, onPick, onClose }: { thread: AgentThread; onPick(model: string | null): void; onClose(): void }) {
  const { client } = useApp()
  const [got, setGot] = useState<ThreadModelChoices | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    void client.call<ThreadModelChoices>({ m: 'models', project: thread.project, thread: thread.id }).then(
      (r) => live && setGot(r),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    )
    return () => void (live = false)
  }, [client, thread.project, thread.id])
  const now = thread.model?.id
  return (
    <div className="m-sheet-back" onClick={onClose}>
      <div className="m-sheet" role="dialog" aria-label={t('Model')} onClick={(e) => e.stopPropagation()} data-testid="m-model-sheet">
        <SheetHead title={t('Model')} onClose={onClose} />
        <div className="m-modes m-models" role="radiogroup" aria-label={t('Model')}>
          <button role="radio" aria-checked={!now} className={now ? '' : 'on'} data-testid="m-model-default" onClick={() => onPick(null)}>
            <span>
              <b>{t('Default')}</b>
              {got?.base && <small>{got.base.from === 'project' ? t('Project settings: {model}', { model: got.base.name }) : got.base.name}</small>}
            </span>
          </button>
          {got?.models.map((m) => (
            <button key={m.id} role="radio" aria-checked={m.id === now} className={m.id === now ? 'on' : ''} data-testid="m-model" data-model={m.id} onClick={() => onPick(m.id)}>
              <b>{m.name}</b>
            </button>
          ))}
        </div>
        {!got && !error && <p className="m-faint">{t('Getting the model list…')}</p>}
        {error && <p className="m-err">{error}</p>}
        {got && !got.models.length && thread.agent && <p className="m-faint">{t("Couldn't get the model list from {name}.", { name: AGENT_NAMES[thread.agent] })}</p>}
      </div>
    </div>
  )
}
