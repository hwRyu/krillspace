// 채널 설정 창: 위쪽의 채널 이름을 누르면 열린다. 정보(이름·설명·알림·링크, 나가기·보관·지우기), 멤버(관리자 정하기, 비공개 채널의 멤버 더하기·빼기·소유자 넘기기), 권한(누가 글을 쓰는가).
// 바꾸는 것은 메인의 명령이 다시 확인한다(chat.renameChannel, chat.setChannel, chat.addMember, chat.removeMember, chat.deleteChannel, chat.transferChannel). 여기서는 보여 줄 것만 가린다.

import { SharedAiSettings } from './AiSettings'
import { useEffect, useState } from 'react'
import type { ChannelInfo, ChannelSettings, ChatNotifyMode, MemberInfo } from '../../shared/api'
import { t } from '../../shared/i18n'
import { cmd } from './api'
import { channelTitle, PresenceDot } from './ChatExtras'
import { IconButton } from './Icon'
import { matchName, PersonAdder, Search, SEARCH_FROM } from './PeoplePicker'

export type ChannelTab = 'about' | 'members' | 'permissions' | 'ai'

interface Props {
  ws: string
  channel: ChannelInfo
  /** 워크스페이스의 멤버(비공개 채널에 더할 사람을 고를 때) */
  members: MemberInfo[]
  /** 이 기기에서 워크스페이스에 쓸 수 있는가(읽기 전용, 참여 중이면 아니다) */
  canWrite: boolean
  tab: ChannelTab
  onTab(tab: ChannelTab): void
  onNotify(mode: ChatNotifyMode): void
  onAddMember(user: string): Promise<void>
  onRemoveMember(user: string): Promise<void>
  /** 이 채널에서 나간다(묻는 것은 부르는 쪽이 한다) */
  onLeave(): void
  /** 설정을 바꾼 뒤 채널 목록을 다시 읽는다 */
  onChanged(): Promise<void>
  onError(e: unknown): void
  flash(text: string): void
  onClose(): void
}

export function ChannelDialog(p: Props) {
  const { channel } = p
  const [s, setS] = useState<ChannelSettings | null>(null)
  const [name, setName] = useState(channel.name)
  const [desc, setDesc] = useState(channel.description)
  const [busy, setBusy] = useState(false)

  // 채널 목록이 바뀌면(다른 기기에서 바꿨거나 내가 바꿨다) 다시 읽는다
  useEffect(() => {
    let live = true
    cmd('chat.channelSettings', { ws: p.ws, channel: channel.id }).then((x) => live && setS(x), p.onError)
    return () => {
      live = false
    }
  }, [p.ws, channel])
  useEffect(() => {
    setName(channel.name)
    setDesc(channel.description)
  }, [channel.id, channel.name, channel.description])

  const dm = channel.kind === 'dm'
  const manage = p.canWrite && !!s?.manager
  const dirty = !dm && (name.trim() !== channel.name || desc.trim() !== channel.description)
  const run = async (f: () => Promise<unknown>, done?: string) => {
    setBusy(true)
    try {
      await f()
      await p.onChanged()
      if (done) p.flash(done)
    } catch (e) {
      p.onError(e)
    } finally {
      setBusy(false)
    }
  }
  const saveAbout = () =>
    run(async () => {
      if (name.trim() && name.trim() !== channel.name) await cmd('chat.renameChannel', { ws: p.ws, channel: channel.id, name: name.trim() })
      if (desc.trim() !== channel.description) await cmd('chat.setChannel', { ws: p.ws, channel: channel.id, description: desc.trim() })
    }, t('Saved channel settings'))
  const setManager = (user: string, on: boolean) => {
    if (!s) return
    const now = s.people.filter((x) => x.manager).map((x) => x.user)
    const managers = on ? [...now, user] : now.filter((u) => u !== user)
    void run(() => cmd('chat.setChannel', { ws: p.ws, channel: channel.id, managers }).then(setS))
  }
  // 누른 것이 바로 보이게 하고, 저장이 끝나면(실패해도) 받은 설정을 따른다
  const [picked, setPicked] = useState<'all' | 'mgr' | null>(null)
  const posting = picked ?? s?.posting ?? channel.posting
  const setArchived = (on: boolean) => {
    if (on && !window.confirm(t('Archive this channel? Everyone can still read it, but no one can post, reply, react or pin until a channel admin unarchives it.'))) return
    void run(() => cmd('chat.setChannel', { ws: p.ws, channel: channel.id, archived: on }).then(setS), on ? t('Archived the channel') : t('Unarchived the channel'))
  }
  const remove = () => {
    if (!window.confirm(t('Delete this channel for everyone? Its messages disappear from every device. This cannot be undone. To keep the messages readable, archive it instead.'))) return
    void run(() => cmd('chat.deleteChannel', { ws: p.ws, channel: channel.id }), t('Deleted the channel')).then(p.onClose)
  }
  const transfer = (user: string, name: string) => {
    if (!window.confirm(t('Make {name} the owner of this channel? Their device will add and remove members from now on, and you can no longer do that.', { name: name || t('(no name)') }))) return
    void run(() => cmd('chat.transferChannel', { ws: p.ws, channel: channel.id, user }), t('Handed over the channel'))
  }
  const setPosting = (po: 'all' | 'mgr') => {
    setPicked(po)
    void run(() => cmd('chat.setChannel', { ws: p.ws, channel: channel.id, posting: po }).then(setS)).finally(() => setPicked(null))
  }

  const people = s?.people ?? []
  const [find, setFind] = useState('')
  const shownPeople = find.trim() ? people.filter((x) => matchName(x.name, find)) : people
  const inside = new Set(people.map((x) => x.user))
  const addable = p.members.filter((m) => !inside.has(m.user))
  const tabs: [ChannelTab, string][] = dm
    ? [
        ['about', t('About')],
        ['members', t('Members')],
      ]
    : [
        ['about', t('About')],
        ['members', t('Members')],
        ['permissions', t('Permissions')],
        ['ai', 'AI'],
      ]

  return (
    <div className="overlay" onMouseDown={p.onClose}>
      <div className="dialog channel-dialog" role="dialog" aria-label={t('Channel settings')} data-testid="channel-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="channel-dialog-head">
          <h2>{channelTitle(channel)}</h2>
          <IconButton icon="close" label={t('Close')} data-testid="channel-dialog-close" onClick={p.onClose} />
        </div>
        <div className="tabs" role="tablist">
          {tabs.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={p.tab === id} className={p.tab === id ? 'on' : ''} data-testid={`channel-tab-${id}`} onClick={() => p.onTab(id)}>
              {label}
              {id === 'members' && <span className="faint"> {people.length || channel.members?.length || ''}</span>}
            </button>
          ))}
        </div>

        {p.tab === 'about' && (
          <div className="tab-body" data-testid="channel-about">
            {!dm && (
              <>
                <label className="dialog-field">
                  {t('Name')}
                  <input className="search" data-testid="channel-rename" maxLength={80} disabled={!manage} value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label className="dialog-field">
                  {t('Description')}
                  <textarea className="search" data-testid="channel-description" rows={3} maxLength={250} disabled={!manage} value={desc} placeholder={manage ? t('What is this channel for?') : ''} onChange={(e) => setDesc(e.target.value)} />
                </label>
                {!manage && <p className="faint">{t('Only channel admins can change the name and description.')}</p>}
              </>
            )}
            <label className="dialog-field">
              {t('Notifications on this device')}
              <select className="search" data-testid="channel-dialog-notify" value={channel.notify} onChange={(e) => p.onNotify(e.target.value as ChatNotifyMode)}>
                <option value="all">{t('All messages')}</option>
                <option value="mentions">{t('Mentions & threads only')}</option>
                <option value="mute">{t('Mute')}</option>
              </select>
            </label>
            <div className="dialog-actions">
              {manage && (
                <button type="button" className="primary" data-testid="channel-save" disabled={!dirty || !name.trim() || busy} onClick={() => void saveAbout()}>
                  {t('Save')}
                </button>
              )}
              <button type="button" onClick={() => void navigator.clipboard.writeText(`[${channel.kind === 'public' ? `#${channel.name}` : channelTitle(channel)}](${channel.link})`).then(() => p.flash(t('Copied channel link')))}>
                {t('Copy link')}
              </button>
            </div>
            <div className="channel-danger">
              <div className="channel-danger-row">
                <span>
                  <strong>{dm ? t('Close conversation') : channel.left ? t('Rejoin channel') : t('Leave channel')}</strong>
                  <span className="faint">
                    {dm
                      ? t('Hides it on this device until a new message arrives.')
                      : channel.kind === 'public'
                        ? t('Hides it on this device and stops notifications. Others still see it.')
                        : t('Takes you out of this private channel. Someone in it has to add you again to come back.')}
                  </span>
                </span>
                <button type="button" data-testid="channel-leave" disabled={busy || (channel.kind === 'private' && !p.canWrite)} onClick={p.onLeave}>
                  {dm ? t('Close') : channel.left ? t('Rejoin') : t('Leave')}
                </button>
              </div>
              {!dm && manage && (
                <div className="channel-danger-row">
                  <span>
                    <strong>{s?.archived ? t('Unarchive channel') : t('Archive channel')}</strong>
                    <span className="faint">{t('An archived channel stays readable for everyone, but no one can write in it.')}</span>
                  </span>
                  <button type="button" data-testid="channel-archive" disabled={busy || !s} onClick={() => setArchived(!s?.archived)}>
                    {s?.archived ? t('Unarchive') : t('Archive')}
                  </button>
                </div>
              )}
              {!dm && manage && (
                <div className="channel-danger-row">
                  <span>
                    <strong>{t('Delete channel')}</strong>
                    <span className="faint">{t('Removes the channel and its messages from every device. This cannot be undone.')}</span>
                  </span>
                  <button type="button" className="danger" data-testid="channel-delete" disabled={busy} onClick={remove}>
                    {t('Delete')}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {p.tab === 'members' && (
          <div className="tab-body" data-testid="channel-members-panel">
            {people.length >= SEARCH_FROM && <Search value={find} onChange={setFind} testid="channel-people-search" />}
            <ul className="plain-list people">
              {people.length > 0 && shownPeople.length === 0 && <li className="faint">{t('No one matches "{q}".', { q: find.trim() })}</li>}
              {shownPeople.map((x) => {
                const fixed = x.owner || x.wsRole === 'admin'
                return (
                  <li key={x.user} data-testid="channel-person">
                    <span className="who">
                      <PresenceDot presence={p.members.find((m) => m.user === x.user)?.presence} meeting={p.members.find((m) => m.user === x.user)?.meeting} />
                      {x.name || t('(no name)')}
                      {x.me && <span className="faint"> {t('(me)')}</span>}
                    </span>
                    <span className="roles">
                      {x.owner && <span className="role">{t('Owner')}</span>}
                      {!dm && (x.manager || fixed) && <span className="role">{t('Channel admin')}</span>}
                      {x.wsRole === 'admin' && <span className="role faint">{t('Workspace admin')}</span>}
                      {x.wsRole === 'readonly' && <span className="role faint">{t('Read-only')}</span>}
                    </span>
                    {manage && !dm && !fixed && (
                      <button type="button" className="link" data-testid="channel-manager-toggle" disabled={busy} onClick={() => setManager(x.user, !x.manager)}>
                        {x.manager ? t('Remove admin') : t('Make admin')}
                      </button>
                    )}
                    {s?.membersEditable && p.canWrite && !x.owner && !dm && (
                      <button type="button" className="link" data-testid="channel-transfer" disabled={busy} title={t('Their device will add and remove members from now on')} onClick={() => transfer(x.user, x.name)}>
                        {t('Make owner')}
                      </button>
                    )}
                    {s?.membersEditable && p.canWrite && !x.owner && (
                      <IconButton icon="trash" label={t('Remove from channel')} className="danger" data-testid="channel-member-remove" disabled={busy} onClick={() => window.confirm(t('Remove {name} from this channel? They can no longer read or post here.', { name: x.name || t('(no name)') })) && void run(() => p.onRemoveMember(x.user))} />
                    )}
                  </li>
                )
              })}
            </ul>
            {s?.membersEditable &&
              p.canWrite &&
              (addable.length > 0 ? (
                <PersonAdder people={addable} onAdd={(u) => void run(() => p.onAddMember(u))} disabled={busy} testid="channel-member-add" placeholder={t('Add member (they will also see past messages)')} />
              ) : (
                <p className="faint">{t('All workspace members are already in.')}</p>
              ))}
            {channel.kind === 'public' && <p className="faint">{t('Everyone in the workspace is in public channels.')}</p>}
            {channel.kind === 'private' && !s?.membersEditable && <p className="faint">{t("Members are added and removed on the channel owner's device.")}</p>}
            {dm && <p className="faint">{t('You cannot add or remove people in a DM. Start a new DM with others.')}</p>}
            {!dm && <p className="faint">{t('Channel admins change the name, description and who can post. Workspace admins are admins of every channel.')}</p>}
          </div>
        )}

        {p.tab === 'ai' && !dm && (
          <div className="tab-body" data-testid="channel-ai">
            {/* 모든 멤버에게 같은 팀 설정(동기화). 어느 업무로 일할지는 AI 탭에서 고른다 */}
            <SharedAiSettings ws={p.ws} channel={channel.id} onError={p.onError} flash={p.flash} />
          </div>
        )}

        {p.tab === 'permissions' && !dm && (
          <div className="tab-body" data-testid="channel-permissions">
            <fieldset className="radio-group" disabled={!manage || busy}>
              <legend>{t('Who can post')}</legend>
              <label>
                <input type="radio" name="posting" data-testid="channel-posting-all" checked={posting === 'all'} onChange={() => setPosting('all')} /> {t('Everyone')}
              </label>
              <label>
                <input type="radio" name="posting" data-testid="channel-posting-mgr" checked={posting === 'mgr'} onChange={() => setPosting('mgr')} /> {t('Only channel admins')}
              </label>
            </fieldset>
            <p className="faint">{t('Anyone can still reply in threads and add reactions.')}</p>
            <p className="faint">{t('Read-only workspace members cannot post in any channel.')}</p>
            {!manage && <p className="faint">{t('Only channel admins can change this.')}</p>}
          </div>
        )}
      </div>
    </div>
  )
}
