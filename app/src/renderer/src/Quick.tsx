// 빠른 메모 창: 전역 단축키로 뜨는 작은 창의 화면(index.html#quick).
// 한 줄(또는 몇 줄)을 적고 어디에 넣을지 고른다: 할 일, 새 노트, 일정, 채널 메시지.
// 일정은 첫 줄에 날짜나 시각이 있으면("내일 3시 회의") 바로 넣고, 없으면 앱 창의 추가 폼을 그 제목으로 연다.
// Enter 넣기, Shift+Enter 줄 바꿈, Esc 닫기. 마지막으로 고른 곳을 기억한다.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChannelInfo } from '../../shared/api'
import { t } from '../../shared/i18n'
import { bridge, cmd, CommandError } from './api'
import { Icon, IconButton } from './Icon'
import { parseQuickEvent } from '../../shared/quickEvent'
import { defaultSource, eventArgs, whenText } from './QuickEvent'

type Target = 'task' | 'note' | 'event' | 'chat'
const TARGETS: { id: Target; icon: string; label: () => string }[] = [
  { id: 'task', icon: 'todo', label: () => t('Add as a task') },
  { id: 'note', icon: 'noteAdd', label: () => t('Save as a new note') },
  { id: 'event', icon: 'calendar', label: () => t('Add as an event') },
  { id: 'chat', icon: 'chat', label: () => t('Send to a channel') },
]
const KEY = 'krillspace.quick'
/** 넣은 뒤 넣었다는 글을 보여 주는 시간 */
const DONE_MS = 1400

interface Channel {
  ws: string
  id: string
  name: string
}

export function QuickCapture() {
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? '{}') as { target?: Target; channel?: string }
    } catch {
      return {}
    }
  })()
  const [text, setText] = useState('')
  const [target, setTarget] = useState<Target>(saved.target ?? 'task')
  const [channels, setChannels] = useState<Channel[]>([])
  const [channel, setChannel] = useState(saved.channel ?? '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ text: string; error?: boolean; ok?: boolean } | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)

  const loadChannels = async () => {
    try {
      const wss = (await cmd('ws.list', {})).filter((w) => w.phase === 'active')
      const out: Channel[] = []
      for (const w of wss) {
        const list: ChannelInfo[] = await cmd('chat.channels', { ws: w.id }).catch(() => [])
        for (const c of list) if (c.canPost && c.ready !== false) out.push({ ws: w.id, id: c.id, name: `${wss.length > 1 ? `${w.name} · ` : ''}${c.kind === 'dm' ? '@' : '#'}${c.name}` })
      }
      setChannels(out)
    } catch {
      setChannels([])
    }
  }

  useEffect(() => {
    document.documentElement.classList.add('quick-root')
    const shown = () => {
      setText('')
      setMsg(null)
      setBusy(false)
      void loadChannels()
      requestAnimationFrame(() => area.current?.focus())
    }
    shown()
    return bridge.onEvent((e) => {
      if (e.name === 'quick.shown') shown()
    })
  }, [])

  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify({ target, channel }))
  }, [target, channel])

  // 일정으로 넣을 때 첫 줄을 어떻게 읽었는지(날짜나 시각이 있을 때만)
  const parsed = useMemo(() => {
    if (target !== 'event' || !text.trim()) return null
    const q = parseQuickEvent(text.split('\n')[0])
    return q.hasDate || q.hasTime ? q : null
  }, [target, text])
  const chosen = channels.find((c) => `${c.ws}~${c.id}` === channel) ?? channels[0]

  const submit = async () => {
    const body = text.trim()
    if (!body || busy) return
    const first = body.split('\n')[0].trim().slice(0, 300)
    setBusy(true)
    setMsg(null)
    try {
      if (target === 'task') {
        const rest = body.split('\n').slice(1).join('\n').trim()
        await cmd('tasks.create', rest ? { title: first, notes: rest.slice(0, 8000) } : { title: first })
        setMsg({ text: t('Added to tasks'), ok: true })
      } else if (target === 'note') {
        await cmd('note.create', { title: first.slice(0, 200), content: body })
        setMsg({ text: t('Saved as a note'), ok: true })
      } else if (target === 'event' && parsed) {
        const source = defaultSource(await cmd('calendar.sources', {}))
        if (!source) throw new Error('no source')
        if (!parsed.title) {
          setMsg({ text: t('Enter a title.'), error: true })
          return
        }
        await cmd('calendar.createEvent', eventArgs(source, parsed))
        setMsg({ text: t('Added event: {title}', { title: whenText(parsed) }), ok: true })
      } else if (target === 'event') {
        // 날짜와 시각이 없으면 앱 창의 일정 추가 폼에서 고른다
        await cmd('quick.toMain', { title: first })
        setText('')
        setBusy(false)
        return
      } else {
        if (!chosen) throw new Error('no channel')
        await cmd('chat.post', { ws: chosen.ws, channel: chosen.id, text: body })
        setMsg({ text: t('Sent'), ok: true })
      }
      setText('')
      // 넣었다는 글을 읽을 수 있게 잠깐 보인 뒤에 숨는다
      setTimeout(() => void cmd('quick.hide', {}), DONE_MS)
    } catch (e) {
      setMsg({ text: e instanceof CommandError ? `${e.error.user} (${e.error.code})` : target === 'event' ? t('No source can create events') : t('No channel to send to.'), error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="quick" data-testid="quick">
      <textarea
        ref={area}
        className="quick-input"
        data-testid="quick-input"
        rows={3}
        value={text}
        placeholder={t('Write it down, then press Enter')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            void cmd('quick.hide', {})
          } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void submit()
          } else if ((e.metaKey || e.ctrlKey) && /^[1-4]$/.test(e.key)) {
            e.preventDefault()
            setTarget(TARGETS[Number(e.key) - 1].id)
          }
        }}
      />
      <div className="quick-bar">
        <div className="quick-targets" role="radiogroup" aria-label={t('Where to put it')}>
          {TARGETS.map((x, i) => (
            <IconButton
              key={x.id}
              icon={x.icon}
              label={`${x.label()} (${navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+'}${i + 1})`}
              role="radio"
              aria-checked={target === x.id}
              className={target === x.id ? 'on' : ''}
              data-testid={`quick-${x.id}`}
              onClick={() => (setTarget(x.id), area.current?.focus())}
            />
          ))}
        </div>
        {target === 'chat' && (
          <select className="quick-channel" data-testid="quick-channel" value={chosen ? `${chosen.ws}~${chosen.id}` : ''} onChange={(e) => setChannel(e.target.value)} aria-label={t('Channel')}>
            {channels.length === 0 && <option value="">{t('No channel to send to.')}</option>}
            {channels.map((c) => (
              <option key={`${c.ws}~${c.id}`} value={`${c.ws}~${c.id}`}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <span className={`quick-msg${msg?.error ? ' error' : msg?.ok ? ' ok' : ''}`} data-testid="quick-msg" role="status">
          {msg?.ok && <Icon name="check" />}
          {msg?.text ?? (parsed ? `${whenText(parsed)} · ${parsed.title || t('Enter a title.')}` : '')}
        </span>
        <IconButton icon="plus" label={`${TARGETS.find((x) => x.id === target)!.label()} (Enter)`} className="quick-go" data-testid="quick-go" disabled={busy || !text.trim() || (target === 'chat' && !chosen)} onClick={() => void submit()} />
      </div>
    </div>
  )
}
