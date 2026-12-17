// 양식 메시지의 공용 규칙(shared/forms.ts): 양식 검사, 값 채우기, 글로 옮기기
import { describe, expect, it } from 'vitest'
import { checkFilled, checkForm, checkMsgFlow, fillForm, formText, isFormDate, isFormDateTime, isHttpUrl, type FormDraft, type FormFlow } from '../src/shared/forms'

const form: FormDraft = {
  name: '점검',
  fields: [
    { id: 'a', label: '제목', type: 'text', required: true },
    { id: 'b', label: '내용', type: 'long' },
    { id: 'c', label: '상태', type: 'radio', options: ['정상', '이상'] },
    { id: 'd', label: '확인', type: 'check' },
  ],
}

describe('양식의 공용 규칙', () => {
  it('날짜와 시각은 달력에 있는 것만 받는다', () => {
    expect(isFormDate('2028-02-29')).toBe(true)
    expect(isFormDate('2027-02-29')).toBe(false)
    expect(isFormDate('2027-2-9')).toBe(false)
    expect(isFormDateTime('2027-01-31T23:59')).toBe(true)
    expect(isFormDateTime('2027-01-31T24:00')).toBe(false)
    expect(isFormDateTime('2027-01-32T10:00')).toBe(false)
  })

  it('양식 검사는 틀린 곳을 알려 준다', () => {
    expect(checkForm(form)).toBeUndefined()
    expect(checkForm({ ...form, name: '줄\n바꿈' })).toEqual({ reason: 'name' })
    expect(checkForm({ ...form, fields: [] })).toEqual({ reason: 'fields' })
    expect(checkForm({ ...form, fields: [{ id: 'A!', label: '가', type: 'text' }] })).toEqual({ reason: 'id', field: 0 })
    expect(checkForm({ ...form, fields: [form.fields[0], { id: 'z', label: '', type: 'text' }] })).toEqual({ reason: 'label', field: 1 })
    expect(checkForm({ ...form, fields: [{ id: 'z', label: '가', type: 'text', options: ['x'] }] })).toEqual({ reason: 'options', field: 0 })
    expect(checkForm({ ...form, fields: [{ id: 'z', label: '가', type: 'radio', options: ['x', 'x'] }] })).toEqual({ reason: 'options', field: 0 })
    expect(checkForm({ ...form, fields: [{ id: 'z', label: '가', type: 'num' as never }] })).toEqual({ reason: 'type', field: 0 })
  })

  it('채운 값은 빈 항목까지 순서대로 싣고, 틀리면 항목의 순번을 알려 준다', () => {
    expect(fillForm(form, { a: '서버' })).toEqual({
      ok: true,
      fields: [
        { label: '제목', type: 'text', value: '서버' },
        { label: '내용', type: 'long', value: '' },
        { label: '상태', type: 'radio', value: '' },
        { label: '확인', type: 'check', value: false },
      ],
    })
    expect(fillForm(form, {})).toEqual({ ok: false, reason: 'required', field: 0 })
    expect(fillForm(form, { a: '서버', b: '가'.repeat(2001) })).toEqual({ ok: false, reason: 'long', field: 1 })
    expect(fillForm(form, { a: '서버', c: '모름' })).toEqual({ ok: false, reason: 'option', field: 2 })
    expect(fillForm(form, { a: '서버', d: 'yes' })).toEqual({ ok: false, reason: 'type', field: 3 })
    expect(fillForm(form, { a: '한 줄\n두 줄' })).toEqual({ ok: false, reason: 'type', field: 0 })
  })

  it('글로 옮긴 것이 너무 길면 끝을 자르고, 받은 채운 양식은 모양을 본다', () => {
    const filled = fillForm(form, { a: '서버', b: '가'.repeat(2000), c: '정상', d: true })
    if (!filled.ok) throw new Error('채우지 못함')
    const card = { title: '점검', fields: filled.fields }
    expect(formText(card, 16000).split('\n')[0]).toBe('📋 점검')
    const cut = formText(card, 100)
    expect(cut).toHaveLength(100)
    expect(cut.endsWith('…')).toBe(true)
    expect(checkFilled(card)).toBe(true)
    expect(checkFilled({ ...card, form: 'xyz' })).toBe(false)
    expect(checkFilled({ title: '점검', fields: [] })).toBe(false)
    expect(checkFilled({ title: '점검', fields: [{ label: '날', type: 'date', value: '내일' }] })).toBe(false)
    expect(checkFilled({ title: '점검', fields: [{ label: '확인', type: 'check', value: 'x' }] })).toBe(false)
  })

  it('사람 고르기: 사용자 ID들을 받고, 꼭 채워야 하면 한 명 이상, 열 명까지', () => {
    const f: FormDraft = { name: '결재', fields: [{ id: 'p', label: '승인자', type: 'person', required: true }] }
    expect(checkForm(f)).toBeUndefined()
    const u = (c: string) => c.repeat(16)
    expect(fillForm(f, { p: [u('a'), u('b'), u('a')] })).toEqual({ ok: true, fields: [{ label: '승인자', type: 'person', value: [u('a'), u('b')] }] })
    expect(fillForm(f, {})).toMatchObject({ ok: false, reason: 'required' })
    expect(fillForm(f, { p: ['홍길동'] })).toMatchObject({ ok: false, reason: 'type' })
    expect(fillForm(f, { p: '0123456789abcdef'.split('').map(u).slice(0, 11) })).toMatchObject({ ok: false, reason: 'long' })
    // 메시지에는 전체 ID(64자)를 싣는다. 글에는 이름을 적는다
    const full = 'ab'.repeat(32)
    expect(checkFilled({ title: '결재', fields: [{ label: '승인자', type: 'person', value: [full] }] })).toBe(true)
    expect(checkFilled({ title: '결재', fields: [{ label: '승인자', type: 'person', value: [u('a')] }] })).toBe(false)
    expect(checkFilled({ title: '결재', fields: [{ label: '승인자', type: 'person', value: [full, full] }] })).toBe(false)
    expect(formText({ title: '결재', fields: [{ label: '승인자', type: 'person', value: [full], names: ['비'] }] }, 100)).toBe('📋 결재\n승인자: @비')
  })

  it('워크플로: 단추는 1~5개, 누를 사람을 정하는 항목은 꼭 채워야 하는 사람 항목, 이어질 동작마다 필요한 값이 있다', () => {
    const fields: FormDraft['fields'] = [
      { id: 'job', label: '작업', type: 'text', required: true },
      { id: 'apv', label: '승인자', type: 'person', required: true },
      { id: 'cc', label: '참조', type: 'person' },
    ]
    const ch = 'c'.repeat(32)
    const ok: FormFlow = {
      channel: ch,
      who: ['apv'],
      buttons: [
        { id: 'ok', label: '승인', style: 'primary', actions: [{ type: 'reply', text: '승인' }, { type: 'post', channel: ch, text: '알림\n둘째 줄' }, { type: 'link', url: 'https://example.com/a?b=1' }, { type: 'form', form: 'f'.repeat(16) }] },
        { id: 'no', label: '반려' },
      ],
    }
    const check = (flow: unknown) => checkForm({ name: '긴급 작업', fields, flow: flow as FormFlow })
    expect(check(ok)).toBeUndefined()
    expect(check({ ...ok, who: ['cc'] })).toEqual({ reason: 'flow', part: 'who' })
    expect(check({ ...ok, who: ['job'] })).toEqual({ reason: 'flow', part: 'who' })
    expect(check({ ...ok, who: [] })).toEqual({ reason: 'flow', part: 'who' })
    expect(check({ ...ok, channel: '일반' })).toEqual({ reason: 'flow', part: 'channel' })
    expect(check({ ...ok, buttons: [] })).toEqual({ reason: 'flow', part: 'buttons' })
    expect(check({ ...ok, buttons: Array.from({ length: 6 }, (_, i) => ({ id: `b${i}`, label: '단추' })) })).toEqual({ reason: 'flow', part: 'buttons' })
    expect(check({ ...ok, buttons: [{ id: 'a', label: '가' }, { id: 'a', label: '나' }] })).toEqual({ reason: 'flow', part: 'buttons', button: 1 })
    expect(check({ ...ok, buttons: [{ id: 'a', label: '  ' }] })).toEqual({ reason: 'flow', part: 'label', button: 0 })
    expect(check({ ...ok, buttons: [{ id: 'a', label: '가', style: 'big' }] })).toEqual({ reason: 'flow', part: 'buttons', button: 0 })
    const act = (a: unknown) => check({ ...ok, buttons: [{ id: 'a', label: '가', actions: [a] }] })
    expect(act({ type: 'reply', text: ' ' })).toEqual({ reason: 'flow', part: 'text', button: 0 })
    expect(act({ type: 'post', channel: '', text: '글' })).toEqual({ reason: 'flow', part: 'channel', button: 0 })
    expect(act({ type: 'link', url: 'javascript:alert(1)' })).toEqual({ reason: 'flow', part: 'url', button: 0 })
    expect(act({ type: 'form', form: '' })).toEqual({ reason: 'flow', part: 'action', button: 0 })
    expect(act({ type: 'run', cmd: 'x' })).toEqual({ reason: 'flow', part: 'action', button: 0 })
    expect(isHttpUrl('https://example.com')).toBe(true)
    expect(isHttpUrl('file:///etc/passwd')).toBe(false)
    expect(isHttpUrl('https://exa mple.com')).toBe(false)
  })

  it('메시지에 실린 워크플로: 단추가 있거나 어느 응답에서 이어졌는지가 있어야 하고, 누를 사람은 전체 ID다', () => {
    const user = 'ab'.repeat(32)
    const buttons = [{ id: 'ok', label: '승인' }]
    const from = { msg: 'A'.repeat(43), button: 'ok' }
    expect(checkMsgFlow({ who: [user], buttons, home: 'c'.repeat(32) })).toBe(true)
    expect(checkMsgFlow({ from })).toBe(true)
    expect(checkMsgFlow({ from, note: '승인된 작업' })).toBe(true)
    expect(checkMsgFlow({})).toBe(false)
    expect(checkMsgFlow({ who: [user] })).toBe(false)
    expect(checkMsgFlow({ who: ['a'.repeat(16)], buttons })).toBe(false)
    expect(checkMsgFlow({ buttons: [] })).toBe(false)
    expect(checkMsgFlow({ from: { msg: '짧음', button: 'ok' } })).toBe(false)
    expect(checkMsgFlow({ from, note: ' ' })).toBe(false)
  })
})
