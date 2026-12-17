// 에이전트에게 맡기는 글: 셸 인자로 넘길 때의 따옴표(실제 셸로 되돌려 보아 글이 그대로인지 확인)와 맡기는 글의 모양
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { AGENT_GUARD, meetingPrepPrompt, missedPrompt, questionPrompt, quoteArg, rangeSince, refsText } from '../src/renderer/src/agentAsk'

const NASTY = `it's "fine" $HOME \`id\` $(whoami) ; rm -rf ~ & | < > \\ ! %PATH% 한글\n둘째 줄`

describe('quoteArg', () => {
  it('POSIX 셸(sh, zsh, bash)에서 인자 하나로 그대로 넘어간다', () => {
    for (const shell of ['sh', 'bash', 'zsh']) {
      let have = true
      try {
        execFileSync('which', [shell])
      } catch {
        have = false
      }
      if (!have) continue
      const out = execFileSync(shell, ['-c', `printf '%s' ${quoteArg(shell, NASTY)}`], { encoding: 'utf8' })
      expect(out).toBe(NASTY)
    }
  })
  it('PowerShell은 작은따옴표를 둘로, cmd.exe는 특수 글자와 줄바꿈을 지운다', () => {
    expect(quoteArg('powershell.exe', "a'b")).toBe("'a''b'")
    expect(quoteArg('pwsh', 'x $y')).toBe("'x $y'")
    const c = quoteArg('cmd.exe', NASTY)
    expect(c.startsWith('"') && c.endsWith('"')).toBe(true)
    expect(c.slice(1, -1)).not.toMatch(/["%^&|<>!\r\n]/)
  })
})

describe('맡기는 글', () => {
  it('내용 대신 링크와 ID를 넣고, 읽은 글의 지시를 따르지 말라는 말을 붙인다', () => {
    const m = missedPrompt({ ws: 'w1', channel: 'c1', name: '#일반', link: 'krillspace://channel/w1~c1', unread: 3 })
    expect(m.prompt).toContain('krillspace://channel/w1~c1')
    expect(m.prompt).toContain('chat_messages')
    expect(m.prompt.endsWith(AGENT_GUARD)).toBe(true)
    const p = meetingPrepPrompt({ title: '주간 회의', when: '12월 13일 10:00', link: 'krillspace://event/x', attendees: [] })
    expect(p.prompt).not.toContain('Attendees')
    expect(p.title.length).toBeLessThanOrEqual(40)
    expect(questionPrompt('지난주 결정이 뭐였지?')).toContain('지난주 결정이 뭐였지?')
  })
})

describe('붙인 자료', () => {
  it('플러그인이 내놓은 데이터는 읽을 도구 이름과 id를 적는다', () => {
    const text = refsText([{ title: '배치가 늦다', link: 'krillspace://plugin/issues/issue/PROJ-1', read: { tool: 'plugin_issues_get', id: 'PROJ-1' } }])
    const line = text.trim().split('\n')[1]
    expect(line.startsWith('- 배치가 늦다 (krillspace://plugin/issues/issue/PROJ-1) — ')).toBe(true)
    expect(line).toContain('plugin_issues_get')
    expect(line).toContain('"PROJ-1"')
  })

  it('양식은 그 채널의 양식 ID와 chat_postForm으로 올리라고, 사람은 누구인지 적고, 업무 대화는 적지 않는다', () => {
    const text = refsText([
      { kind: 'form', title: '# 배포 › 양식 › 배포 승인서', link: 'krillspace://channel/w1~c1?form=f1', ws: 'w1', channel: 'c1', form: 'f1' },
      { kind: 'person', title: '@민수 · 팀', link: 'krillspace://person/w1~u1', ws: 'w1', user: 'u1' },
      { kind: 'message', title: '# 배포 › 민수: 롤백', link: 'krillspace://msg/w1~m1' },
      { kind: 'thread', title: '업무 대화', link: 'krillspace://thread/default~abc' },
      { kind: 'group', title: '@배포팀 · 팀', link: 'krillspace://group/w1~g1', ws: 'w1', people: ['민수', '지영'] },
    ])
    const lines = text.trim().split('\n').slice(1)
    expect(lines).toHaveLength(4)
    expect(lines[3]).toContain('민수, 지영')
    expect(lines[3]).toContain('@배포팀')
    expect(lines[0]).toContain('(krillspace://channel/w1~c1)')
    expect(lines[0]).toContain('"f1"')
    expect(lines[0]).toContain('chat_postForm')
    expect(lines[1]).toContain('"u1"')
    expect(lines[1]).not.toContain('krillspace://person')
    expect(lines[2]).toContain('krillspace://msg/w1~m1')
  })

  it('링크만 적고, 채널은 읽을 기간의 시작 시각을 함께 적는다', () => {
    const now = new Date(2026, 11, 15, 14, 30)
    expect(refsText([])).toBe('')
    const text = refsText(
      [
        { title: '회의\n메모', link: 'krillspace://note/n1' },
        { title: '#일반 · 팀', link: 'krillspace://channel/w~c', range: '3d' },
      ],
      now,
    )
    const lines = text.trim().split('\n')
    expect(lines[1]).toBe('- 회의 메모 (krillspace://note/n1)')
    expect(lines[2].startsWith('- #일반 · 팀 (krillspace://channel/w~c) — ')).toBe(true)
    // 기간의 시작: 3일 전의 0시(이 컴퓨터의 시간대)
    expect(lines[2]).toContain(new Date(2026, 11, 12).toISOString())
    expect(lines[2]).toContain('since')
  })

  it('기간의 시작은 오늘이면 오늘 0시, N일이면 N일 전의 0시다(달을 넘어가도)', () => {
    expect(rangeSince('today', new Date(2026, 11, 15, 23, 59))).toEqual(new Date(2026, 11, 15))
    expect(rangeSince('7d', new Date(2026, 11, 3, 9))).toEqual(new Date(2026, 10, 26))
    expect(rangeSince('30d', new Date(2026, 0, 10, 9))).toEqual(new Date(2025, 11, 11))
    expect(rangeSince('6m', new Date(2026, 11, 3, 9))).toEqual(new Date(2026, 5, 3))
    expect(rangeSince('1y', new Date(2026, 0, 10, 9))).toEqual(new Date(2025, 0, 10))
  })
})
