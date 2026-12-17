// 화면 쪽 저장 세션: 편집기 내용, 메인의 저장 결과, 외부 변경 알림이 어떤 순서로 와도 글자를 잃지 않는지
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { NoteMeta, UpdateResult } from '../src/shared/api'
import { NoteSession, type SaveState } from '../src/renderer/src/session'
import { makeStore } from './helpers'

async function setup(initial: string) {
  const env = await makeStore()
  const meta = env.store.create('노트', initial)
  let text = initial
  const states: SaveState[] = []
  const errors: unknown[] = []
  /** 메인의 응답을 늦춰 그 사이에 일어나는 일을 시험한다 */
  let gate: Promise<void> | undefined
  const session = new NoteSession(
    { meta, content: initial },
    {
      editor: { getText: () => text, setText: (t) => (text = t) },
      update: async (id, content, baseHash): Promise<UpdateResult> => {
        const r = env.store.update(id, content, baseHash)
        if (gate) await gate
        return r
      },
      onState: (s) => states.push(s),
      onError: (e) => errors.push(e),
      onMeta: () => {},
      saveDelayMs: 10_000, // 시험에서는 flush로 직접 저장한다
    },
  )
  // 메인의 외부 변경 이벤트를 세션에 전달
  env.bus.on('note.changed', (e) => {
    if (e.origin === 'external') session.onExternal(e.meta, e.content)
  })
  const type = (t: string) => {
    text = t
    session.onLocalEdit()
  }
  const external = (t: string) => {
    writeFileSync(join(env.vault, '노트.md'), t)
    env.store.read(meta.id) // 감시기를 기다리지 않고 바로 읽어 들이게 한다
  }
  const file = () => readFileSync(join(env.vault, '노트.md'), 'utf8')
  return { ...env, meta, session, states, errors, type, external, file, getText: () => text, setGate: (g?: Promise<void>) => (gate = g) }
}

describe('저장 세션', () => {
  it('편집을 저장한다', async () => {
    const t = await setup('a\n')
    t.type('a\nb\n')
    expect(t.session.state).toBe('dirty')
    await t.session.flush()
    expect(t.file()).toBe('a\nb\n')
    expect(t.session.state).toBe('saved')
    expect(t.states).toEqual(['dirty', 'saving', 'saved'])
  })

  it('편집하지 않은 동안의 외부 변경은 편집기에 그대로 반영한다', async () => {
    const t = await setup('a\n')
    t.external('a\n에이전트가 씀\n')
    expect(t.getText()).toBe('a\n에이전트가 씀\n')
    expect(t.session.state).toBe('saved')
    // 그 뒤의 편집은 새 내용을 기준으로 저장된다
    t.type('a\n에이전트가 씀\n사용자가 씀\n')
    await t.session.flush()
    expect(t.file()).toBe('a\n에이전트가 씀\n사용자가 씀\n')
  })

  it('편집 중의 외부 변경은 병합해서 편집기와 파일 양쪽에 남긴다', async () => {
    const t = await setup('제목\n\n본문\n')
    t.type('제목(사용자)\n\n본문\n')
    t.external('제목\n\n본문\n에이전트 추가\n')
    await t.session.flush()
    const merged = '제목(사용자)\n\n본문\n에이전트 추가\n'
    expect(t.getText()).toBe(merged)
    expect(t.file()).toBe(merged)
    expect(t.session.state).toBe('saved')
    expect(t.errors).toEqual([])
  })

  it('저장을 기다리는 동안 더 친 글자도 병합 결과에 남는다', async () => {
    const t = await setup('1\n2\n3\n')
    let open!: () => void
    t.setGate(new Promise((r) => (open = r)))
    t.type('1 사용자\n2\n3\n')
    // 감시기보다 저장이 먼저 간 경우: 파일만 바뀌어 있고 세션은 아직 모른다
    writeFileSync(join(t.vault, '노트.md'), '1\n2\n3\n에이전트\n')
    const saving = t.session.flush()
    await Promise.resolve()
    t.type('1 사용자\n2 더 침\n3\n') // 응답을 기다리는 동안 계속 침
    t.setGate(undefined)
    open()
    await saving
    await t.session.flush()
    const want = '1 사용자\n2 더 침\n3\n에이전트\n'
    expect(t.getText()).toBe(want)
    expect(t.file()).toBe(want)
  })

  it('같은 곳을 함께 고치면 충돌 상태가 되고, 고를 때까지 파일을 덮어쓰지 않는다', async () => {
    const t = await setup('한 줄\n')
    t.type('한 줄(사용자)\n')
    t.external('한 줄(에이전트)\n')
    await t.session.flush()
    expect(t.session.state).toBe('conflict')
    expect(t.session.conflict).toMatchObject({ theirs: '한 줄(에이전트)\n', code: 'NOTE-0005' })
    expect(t.file()).toBe('한 줄(에이전트)\n')
    expect(t.getText()).toBe('한 줄(사용자)\n')
    // 충돌 중에는 더 쳐도 저장하지 않는다
    t.type('한 줄(사용자) 더\n')
    await t.session.flush()
    expect(t.file()).toBe('한 줄(에이전트)\n')
  })

  it('충돌: 내 편집 유지', async () => {
    const t = await setup('한 줄\n')
    t.type('한 줄(사용자)\n')
    t.external('한 줄(에이전트)\n')
    await t.session.flush()
    await t.session.keepMine()
    expect(t.file()).toBe('한 줄(사용자)\n')
    expect(t.session.state).toBe('saved')
  })

  it('충돌: 파일 내용 사용', async () => {
    const t = await setup('한 줄\n')
    t.type('한 줄(사용자)\n')
    t.external('한 줄(에이전트)\n')
    await t.session.flush()
    t.session.takeTheirs()
    expect(t.getText()).toBe('한 줄(에이전트)\n')
    expect(t.session.state).toBe('saved')
    t.type('한 줄(에이전트)\n이어서\n')
    await t.session.flush()
    expect(t.file()).toBe('한 줄(에이전트)\n이어서\n')
  })

  it('충돌: 둘 다 남기기는 충돌 표시와 함께 저장한다', async () => {
    const t = await setup('한 줄\n')
    t.type('한 줄(사용자)\n')
    t.external('한 줄(에이전트)\n')
    await t.session.flush()
    await t.session.keepBoth()
    const want = '<<<<<<< 앱에서 편집\n한 줄(사용자)\n=======\n한 줄(에이전트)\n>>>>>>> 파일의 변경\n'
    expect(t.file()).toBe(want)
    expect(t.getText()).toBe(want)
    expect(t.session.state).toBe('saved')
  })

  it('충돌: 충돌한 곳마다 고른 쪽을 남긴다', async () => {
    const t = await setup('하나\n\n둘\n\n셋\n')
    t.type('하나(사용자)\n\n둘\n\n셋(사용자)\n')
    t.external('하나(에이전트)\n\n둘\n\n셋(에이전트)\n넷\n')
    await t.session.flush()
    expect(t.session.state).toBe('conflict')
    expect(t.session.conflictRegions().filter((r) => r.kind === 'conflict').length).toBe(2)
    await t.session.resolveChoices(['ours', 'theirs'])
    const want = '하나(사용자)\n\n둘\n\n셋(에이전트)\n넷\n'
    expect(t.file()).toBe(want)
    expect(t.getText()).toBe(want)
    expect(t.session.state).toBe('saved')
  })

  it('충돌 중에 파일이 또 바뀌면 최신 내용을 기준으로 고른다', async () => {
    const t = await setup('한 줄\n')
    t.type('한 줄(사용자)\n')
    t.external('한 줄(에이전트)\n')
    await t.session.flush()
    t.external('한 줄(에이전트 2)\n')
    expect(t.session.conflict?.theirs).toBe('한 줄(에이전트 2)\n')
    t.session.takeTheirs()
    expect(t.getText()).toBe('한 줄(에이전트 2)\n')
  })

  it('닫은 뒤에는 저장하지 않는다(편집기가 없어진 뒤의 옛 내용을 쓰지 않는다)', async () => {
    const t = await setup('a\n')
    t.type('a\nb\n')
    await t.session.close()
    expect(t.file()).toBe('a\nb\n')
    t.type('옛 편집기의 내용\n')
    await t.session.flush()
    await t.session.close()
    expect(t.file()).toBe('a\nb\n')
  })

  it('저장에 실패하면 실패 상태가 되고 오류를 알린다. 다시 치면 다시 시도한다', async () => {
    const t = await setup('a\n')
    const meta: NoteMeta = t.meta
    await t.store.remove(meta.id)
    t.type('a\nb\n')
    await t.session.flush()
    expect(t.session.state).toBe('failed')
    expect(t.errors[0]).toMatchObject({ code: 'NOTE-0001' })
  })
})
