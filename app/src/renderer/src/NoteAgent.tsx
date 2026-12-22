// 노트 안의 AI: 노트 머리의 단추로 에이전트에게 이 노트(고른 줄이 있으면 그 줄만)에 대한 일을 맡긴다.
// 글을 넣지 않고 노트의 링크·ID와 줄 번호만 넘겨, 에이전트가 앱의 도구로 읽고 고친다(고치기는 앱의 승인 창을 거침).

import { useState } from 'react'
import { t } from '../../shared/i18n'
import { AGENT_GUARD, askAgent } from './agentAsk'
import { AiOffNote, type AiOff } from './AiMenu'
import { IconButton } from './Icon'
import { CurrentProjectLine } from './ProjectPanel'

export type NoteRef = { kind: 'local'; id: string; title: string; link: string } | { kind: 'shared'; ws: string; id: string; title: string; link: string; channel?: string }

const PRESETS: { key: string; label: () => string; task: () => string }[] = [
  { key: 'summary', label: () => t('Summarize'), task: () => t('Write a short summary at the top of the note.') },
  { key: 'polish', label: () => t('Polish the writing'), task: () => t('Improve the writing: fix spelling and grammar and make it clearer, keeping the meaning, language and Markdown structure.') },
  { key: 'actions', label: () => t('Pull out action items'), task: () => t('Pull out the action items as a Markdown checklist (- [ ]) with owners and dates when known, and offer to create them as tasks (tasks_create).') },
  { key: 'continue', label: () => t('Continue writing'), task: () => t('Continue writing from where the text ends, in the same tone and language.') },
  { key: 'translate', label: () => t('Translate'), task: () => t('Translate it into English if it is mostly Korean, otherwise into Korean, keeping the Markdown structure.') },
]

export function notePrompt(note: NoteRef, task: string, lines?: { from: number; to: number }): string {
  const read = note.kind === 'local' ? t('Read it with the Krillspace tool note_read (id: {id}) and change it with note_update.', { id: note.id }) : t('Read it with the Krillspace tool wsnote_read (ws: {ws}, note: {id}) and change it with wsnote_update.', { ws: note.ws, id: note.id })
  return [
    t('Work on my note "{title}" ({link}).', { title: note.title, link: note.link }),
    read,
    lines ? t('Only work on lines {from}–{to} of the note; leave the rest as it is.', { from: lines.from, to: lines.to }) : '',
    `${t('Task:')} ${task}`,
    t('Show me what you will change first. The app asks for my approval before the note changes.'),
    AGENT_GUARD,
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** off: AI를 쓸 수 없는 까닭(있으면 메뉴에 까닭과 켜는 단추만 보인다). 공유 노트는 그 워크스페이스·채널을 기준으로 돈다(채널에 이은 업무·팀 지침) */
export function NoteAgent({ note, lines, readOnly, off }: { note: NoteRef; lines(): { from: number; to: number } | undefined; readOnly?: boolean; off?: AiOff }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const go = (task: string) => {
    const sel = lines()
    const where = note.kind === 'shared' ? { ws: note.ws, ...(note.channel ? { channel: note.channel } : {}) } : {}
    // 읽기만 되는 노트는 고치지 말고 답으로 달라고 한다(미리 둔 단추든 직접 쓴 글이든)
    const body = readOnly ? `${task} ${t('The note is read-only for me: reply with the answer instead of changing it.')}` : task
    askAgent({ kind: readOnly ? 'question' : 'task', title: `✍️ ${note.title}`.slice(0, 40), prompt: notePrompt(note, body, sel), ...where })
    setOpen(false)
    setText('')
  }
  return (
    <span className="note-agent-anchor">
      <IconButton icon="agent" label={t('Ask the agent about this note (or the selected lines)') + (off ? ` · ${off.text}` : '')} data-off={off ? 'yes' : undefined} aria-pressed={open} className={open ? 'on' : ''} data-testid="note-agent" onClick={() => setOpen((o) => !o)} />
      {open && off && (
        <div className="note-agent" data-testid="note-agent-menu" role="dialog" aria-label={t('Ask the agent')}>
          <AiOffNote off={off} />
        </div>
      )}
      {open && !off && (
        <div className="note-agent" data-testid="note-agent-menu" role="dialog" aria-label={t('Ask the agent')}>
          <CurrentProjectLine />
          {PRESETS.filter((p) => !readOnly || p.key === 'summary' || p.key === 'actions').map((p) => (
            <button key={p.key} data-testid={`note-agent-${p.key}`} onClick={() => go(p.task())}>
              {p.label()}
            </button>
          ))}
          <input
            data-testid="note-agent-input"
            autoFocus
            value={text}
            placeholder={t('Or describe what to do, then Enter')}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && text.trim()) go(text.trim())
              else if (e.key === 'Escape') setOpen(false)
            }}
          />
        </div>
      )}
    </span>
  )
}
