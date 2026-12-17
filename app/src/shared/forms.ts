// 양식 메시지: 채널에서 양식(틀)을 골라 항목을 채워 메시지로 보낸다.
// 양식과 채운 내용의 모양, 한도, 검사를 메인(명령·변경 기록 읽기)과 화면(양식 만들기·채우기)이 함께 쓴다.
//
// - 양식(틀): 채널마다 둔다. 모두에게 보이는 것은 변경 기록 'cform'으로, 나만 쓰는 것은 이 기기에만(meta.json).
// - 채운 내용: 메시지의 'fm'에 그때의 제목·항목 이름·값을 통째로 싣는다(양식을 나중에 고치거나 지워도 보낸 글은 그대로).
//   같은 내용을 글(text)로도 싣는다: 예전 판, 검색, 알림, AI는 그 글을 읽는다.
// - 워크플로: 양식에 "보낸 뒤"를 정해 둔 것(flow). 올릴 채널, 응답 단추, 단추를 누를 수 있는 사람(사람 항목), 단추마다 이어질 동작.
//   서버가 없으므로 이어질 동작은 단추를 누른 사람의 기기가 한다. 보낸 메시지에 단추와 동작을 통째로 싣는다(양식을 나중에 고쳐도 보낸 글은 그대로).

/** 항목의 종류: 한 줄 글, 여러 줄 글, 날짜, 날짜와 시각, 체크(선택지가 있으면 여럿 고르기, 없으면 하나의 체크), 하나 고르기, 사람 고르기 */
export type FormFieldType = 'text' | 'long' | 'date' | 'datetime' | 'check' | 'radio' | 'person'
export const FORM_FIELD_TYPES: readonly FormFieldType[] = ['text', 'long', 'date', 'datetime', 'check', 'radio', 'person']

export interface FormField {
  /** 양식 안에서 항목을 가리키는 ID(영문 소문자와 숫자) */
  id: string
  label: string
  type: FormFieldType
  required?: boolean
  /** check: 여럿 고르는 선택지(없으면 체크 하나). radio: 하나 고르는 선택지(둘 이상) */
  options?: string[]
}

/** 단추를 누른 뒤 이어질 동작 하나. 누른 사람의 기기가 한다 */
export type FlowAction =
  /** 그 메시지의 스레드에 답글을 단다(보낸 사람에게 알림이 간다) */
  | { type: 'reply'; text: string }
  /** 다른 채널에 글을 올린다(채운 양식 카드와 함께). 누른 사람이 그 채널에 글을 쓸 수 있어야 한다 */
  | { type: 'post'; channel: string; text: string }
  /** 누른 사람의 브라우저에서 주소를 연다 */
  | { type: 'link'; url: string }
  /** 같은 채널의 다른 양식(워크플로)을 채우는 창을 연다. 이름이 같은 항목은 채워진 채로 열린다 */
  | { type: 'form'; form: string }
export const FLOW_ACTION_TYPES: readonly FlowAction['type'][] = ['reply', 'post', 'link', 'form']
export type FlowStyle = 'primary' | 'danger'

export interface FlowButton {
  /** 워크플로 안에서 단추를 가리키는 ID(영문 소문자와 숫자) */
  id: string
  label: string
  style?: FlowStyle
  actions?: FlowAction[]
}

/** 양식의 워크플로: 보낸 뒤 어디에 올리고, 누가 어떤 단추로 응답하고, 단추마다 무엇이 이어지는가 */
export interface FormFlow {
  /** 올릴 채널. 없으면 양식을 고른 채널 */
  channel?: string
  /** 단추를 누를 수 있는 사람을 정하는 사람 항목들의 ID(꼭 채워야 하는 항목만). 없으면 그 채널의 누구나 */
  who?: string[]
  buttons: FlowButton[]
}

/** 저장할 양식의 내용 */
export interface FormDraft {
  name: string
  description?: string
  fields: FormField[]
  flow?: FormFlow
}

/** 채널의 양식 */
export interface ChannelForm extends FormDraft {
  id: string
  /** 채널의 모든 사람이 쓰는 양식인가. 아니면 이 기기의 나만 쓴다 */
  shared: boolean
  /** 공유 양식을 마지막으로 고친 사람의 이름 */
  byName?: string
  /** 더 새 판의 앱이 만든 양식이라 이 판에서는 쓸 수 없다(항목을 읽지 못함) */
  unsupported?: boolean
}

/** 채운 값: 글·날짜·하나 고르기는 문자열, 체크 하나는 참/거짓, 여럿 고르기는 고른 선택지들, 사람 고르기는 사용자 ID들 */
export type FormValue = string | boolean | string[]

export interface FilledField {
  label: string
  type: FormFieldType
  value: FormValue
  /** 사람 고르기: 고른 사람의 이름(value와 같은 순서). 기록에는 싣지 않고 보이는 쪽이 지금 아는 이름으로 채운다 */
  names?: string[]
}

/** 메시지에 실린 워크플로(기록 그대로) */
export interface MsgFlowRaw {
  /** 단추를 누를 수 있는 사용자 ID(전체). 없으면 누구나 */
  who?: string[]
  buttons?: FlowButton[]
  /** 이 워크플로의 양식이 있는 채널('form' 동작이 양식을 찾는 곳) */
  home?: string
  /** 이 글을 만든 응답: 어느 메시지의 어느 단추를 눌러 이어진 글인가 */
  from?: { msg: string; button: string }
  /** 카드 위에 보이는 글(다른 채널에 올린 글) */
  note?: string
}

/** 화면에 보이는 메시지의 워크플로 */
export interface MessageFlow {
  note?: string
  who: { user: string; name: string }[]
  buttons: { id: string; label: string; style?: FlowStyle }[]
  /** 이 기기의 사용자가 지금 단추를 누를 수 있는가 */
  canPress: boolean
  /** 인정된 응답(먼저 한 것 하나) */
  done?: { button: string; label: string; style?: FlowStyle; byName: string; mine: boolean; at: number }
  /** 다른 응답이 먼저 인정되어 효력이 없는 글(늦은 응답이 이어 올린 글) */
  void?: boolean
}

/** 메시지에 실린 채운 양식 */
export interface FilledForm {
  /** 채울 때 쓴 양식의 ID(지금은 없을 수 있다) */
  form?: string
  title: string
  fields: FilledField[]
}

/** 채널마다 둘 수 있는 양식 수(공유, 개인 따로) */
export const MAX_FORMS = 30
export const MAX_FORM_FIELDS = 20
export const MAX_FORM_NAME = 60
export const MAX_FORM_DESC = 300
export const MAX_FIELD_LABEL = 80
export const MAX_FIELD_OPTIONS = 20
export const MAX_OPTION = 80
/** 한 줄 글과 여러 줄 글에 적을 수 있는 글자 수 */
export const MAX_FORM_TEXT = 200
export const MAX_FORM_LONG = 2000

/** 사람 고르기 항목 하나에서 고를 수 있는 사람 수 */
export const MAX_FORM_PEOPLE = 10
export const MAX_FLOW_BUTTONS = 5
export const MAX_FLOW_ACTIONS = 5
export const MAX_BUTTON_LABEL = 30
export const MAX_FLOW_TEXT = 500
export const MAX_FLOW_URL = 2000

export const FORM_ID = /^[0-9a-f]{16}$/
export const FIELD_ID = /^[a-z0-9]{1,12}$/
/** 사용자 ID: 화면은 앞 16자를 쓰고, 기록에는 전체(64자)를 싣는다 */
export const USER_REF = /^[0-9a-f]{16,64}$/
const USER_ID = /^[0-9a-f]{64}$/
const CHANNEL_ID = /^[0-9a-f]{32}$/
/** 메시지 ID(그 변경의 해시, base64url) */
const MESSAGE_ID = /^[A-Za-z0-9_-]{43}$/
const CONTROL = /\p{Cc}/u
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/

/** 달력에 있는 날짜인가("YYYY-MM-DD") */
export function isFormDate(s: string): boolean {
  const m = DATE.exec(s)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const t = new Date(Date.UTC(y, mo - 1, d))
  return y >= 1 && t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d
}

/** 날짜와 시각인가("YYYY-MM-DDTHH:mm". 시간대는 적지 않고 쓴 그대로 보인다) */
export function isFormDateTime(s: string): boolean {
  const m = DATETIME.exec(s)
  return !!m && isFormDate(s.slice(0, 10)) && Number(m[4]) < 24 && Number(m[5]) < 60
}

export type FlowPart = 'channel' | 'who' | 'buttons' | 'label' | 'text' | 'url' | 'action'
export type FormIssue = { reason: 'name' | 'desc' | 'fields' | 'id' | 'label' | 'type' | 'options' | 'flow'; field?: number; part?: FlowPart; button?: number }

/** http나 https 주소인가 */
export function isHttpUrl(s: unknown): s is string {
  if (typeof s !== 'string' || s.length > MAX_FLOW_URL || CONTROL.test(s) || /\s/.test(s)) return false
  try {
    const u = new URL(s)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname !== ''
  } catch {
    return false
  }
}

/** 여러 줄 글(줄바꿈과 탭 말고는 제어 문자가 없다) */
const block = (s: unknown, max: number): s is string => typeof s === 'string' && s.trim() !== '' && s.length <= max && !/[^\P{Cc}\n\t]/u.test(s)

/** 단추들이 규칙에 맞는지 본다(양식의 워크플로와 메시지에 실린 것이 같은 규칙이다) */
export function checkButtons(buttons: unknown): { part: FlowPart; button?: number } | undefined {
  if (!Array.isArray(buttons) || buttons.length === 0 || buttons.length > MAX_FLOW_BUTTONS) return { part: 'buttons' }
  const ids = new Set<string>()
  for (let i = 0; i < buttons.length; i++) {
    const b = buttons[i] as FlowButton
    if (typeof b !== 'object' || b === null) return { part: 'buttons', button: i }
    if (typeof b.id !== 'string' || !FIELD_ID.test(b.id) || ids.has(b.id)) return { part: 'buttons', button: i }
    ids.add(b.id)
    if (!line(b.label, MAX_BUTTON_LABEL)) return { part: 'label', button: i }
    if (b.style !== undefined && b.style !== 'primary' && b.style !== 'danger') return { part: 'buttons', button: i }
    if (b.actions === undefined) continue
    if (!Array.isArray(b.actions) || b.actions.length > MAX_FLOW_ACTIONS) return { part: 'action', button: i }
    for (const a of b.actions) {
      if (typeof a !== 'object' || a === null) return { part: 'action', button: i }
      if (a.type === 'reply' || a.type === 'post') {
        if (!block(a.text, MAX_FLOW_TEXT)) return { part: 'text', button: i }
        if (a.type === 'post' && (typeof a.channel !== 'string' || !CHANNEL_ID.test(a.channel))) return { part: 'channel', button: i }
      } else if (a.type === 'link') {
        if (!isHttpUrl(a.url)) return { part: 'url', button: i }
      } else if (a.type === 'form') {
        if (typeof a.form !== 'string' || !FORM_ID.test(a.form)) return { part: 'action', button: i }
      } else return { part: 'action', button: i }
    }
  }
  return undefined
}

/** 양식의 워크플로가 규칙에 맞는지 본다. 누를 사람을 정하는 항목은 꼭 채워야 하는 사람 항목이어야 한다 */
function checkFlow(flow: FormFlow, fields: FormField[]): { part: FlowPart; button?: number } | undefined {
  if (typeof flow !== 'object' || flow === null) return { part: 'buttons' }
  if (flow.channel !== undefined && (typeof flow.channel !== 'string' || !CHANNEL_ID.test(flow.channel))) return { part: 'channel' }
  if (flow.who !== undefined) {
    if (!Array.isArray(flow.who) || flow.who.length === 0 || new Set(flow.who).size !== flow.who.length) return { part: 'who' }
    for (const id of flow.who) {
      const f = fields.find((x) => x.id === id)
      if (!f || f.type !== 'person' || !f.required) return { part: 'who' }
    }
  }
  return checkButtons(flow.buttons)
}

/** 메시지에 실린 워크플로가 규칙에 맞는가(받은 것을 믿지 않고 본다) */
export function checkMsgFlow(f: MsgFlowRaw): boolean {
  if (typeof f !== 'object' || f === null) return false
  if (f.who !== undefined && !(Array.isArray(f.who) && f.who.length > 0 && f.who.length <= MAX_FORM_FIELDS * MAX_FORM_PEOPLE && f.who.every((u) => typeof u === 'string' && USER_ID.test(u)))) return false
  if (f.buttons !== undefined && checkButtons(f.buttons)) return false
  // 누를 사람은 단추가 있을 때만 뜻이 있다
  if (f.who !== undefined && f.buttons === undefined) return false
  if (f.home !== undefined && (typeof f.home !== 'string' || !CHANNEL_ID.test(f.home))) return false
  if (f.from !== undefined && (typeof f.from !== 'object' || f.from === null || typeof f.from.msg !== 'string' || !MESSAGE_ID.test(f.from.msg) || typeof f.from.button !== 'string' || !FIELD_ID.test(f.from.button))) return false
  if (f.note !== undefined && !block(f.note, MAX_FLOW_TEXT)) return false
  return f.buttons !== undefined || f.from !== undefined
}

const line = (s: unknown, max: number): s is string => typeof s === 'string' && s.trim() !== '' && s.length <= max && !CONTROL.test(s)

/** 양식(틀)이 규칙에 맞는지 본다. 맞으면 undefined, 아니면 틀린 곳(field는 항목의 순번) */
export function checkForm(f: FormDraft): FormIssue | undefined {
  if (!line(f.name, MAX_FORM_NAME)) return { reason: 'name' }
  if (f.description !== undefined && (typeof f.description !== 'string' || f.description.length > MAX_FORM_DESC)) return { reason: 'desc' }
  if (!Array.isArray(f.fields) || f.fields.length === 0 || f.fields.length > MAX_FORM_FIELDS) return { reason: 'fields' }
  const ids = new Set<string>()
  for (let i = 0; i < f.fields.length; i++) {
    const x = f.fields[i]
    if (typeof x !== 'object' || x === null) return { reason: 'type', field: i }
    if (typeof x.id !== 'string' || !FIELD_ID.test(x.id) || ids.has(x.id)) return { reason: 'id', field: i }
    ids.add(x.id)
    if (!line(x.label, MAX_FIELD_LABEL)) return { reason: 'label', field: i }
    if (!FORM_FIELD_TYPES.includes(x.type)) return { reason: 'type', field: i }
    if (x.required !== undefined && typeof x.required !== 'boolean') return { reason: 'type', field: i }
    const picks = x.type === 'check' || x.type === 'radio'
    if (x.options !== undefined) {
      if (!picks || !Array.isArray(x.options) || x.options.length > MAX_FIELD_OPTIONS) return { reason: 'options', field: i }
      if (!x.options.every((o) => line(o, MAX_OPTION)) || new Set(x.options).size !== x.options.length) return { reason: 'options', field: i }
    }
    if (x.type === 'radio' && (x.options?.length ?? 0) < 2) return { reason: 'options', field: i }
  }
  if (f.flow !== undefined) {
    const bad = checkFlow(f.flow, f.fields)
    if (bad) return { reason: 'flow', ...bad }
  }
  return undefined
}

/** 여럿 고르는 체크 항목인가(선택지가 있는 체크) */
export const isMultiCheck = (f: Pick<FormField, 'type' | 'options'>): boolean => f.type === 'check' && !!f.options?.length

/** 아무것도 채우지 않았을 때의 값 */
export function emptyValue(f: Pick<FormField, 'type' | 'options'>): FormValue {
  if (f.type === 'check') return isMultiCheck(f) ? [] : false
  if (f.type === 'person') return []
  return ''
}

export type FillIssue = { reason: 'required' | 'type' | 'long' | 'option' | 'date' | 'person'; field: number }

/**
 * 채운 값을 양식에 맞춰 본다. 맞으면 메시지에 실을 항목들, 아니면 틀린 곳(field는 항목의 순번).
 * 값이 없는 항목은 빈 값으로 싣는다(꼭 채워야 하는 항목이면 틀린 것).
 */
export function fillForm(form: FormDraft, values: Record<string, unknown>): { ok: true; fields: FilledField[] } | ({ ok: false } & FillIssue) {
  const out: FilledField[] = []
  for (let i = 0; i < form.fields.length; i++) {
    const f = form.fields[i]
    const fail = (reason: FillIssue['reason']) => ({ ok: false as const, reason, field: i })
    const raw = values[f.id]
    let value: FormValue
    if (f.type === 'person') {
      // 사람 고르기: 사용자 ID들(화면은 앞 16자). 누구인지는 보내는 쪽(메인)이 멤버에서 찾아 전체 ID로 바꾼다
      if (raw !== undefined && (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string' && USER_REF.test(x)))) return fail('type')
      value = [...new Set((raw as string[] | undefined) ?? [])]
      if (value.length > MAX_FORM_PEOPLE) return fail('long')
      if (f.required && value.length === 0) return fail('required')
    } else if (f.type === 'check' && isMultiCheck(f)) {
      if (raw !== undefined && (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string'))) return fail('type')
      const picked = new Set((raw as string[] | undefined) ?? [])
      for (const p of picked) if (!f.options!.includes(p)) return fail('option')
      // 양식에 적힌 순서대로 싣는다
      value = f.options!.filter((o) => picked.has(o))
      if (f.required && value.length === 0) return fail('required')
    } else if (f.type === 'check') {
      if (raw !== undefined && typeof raw !== 'boolean') return fail('type')
      value = raw === true
      if (f.required && !value) return fail('required')
    } else {
      if (raw !== undefined && typeof raw !== 'string') return fail('type')
      let s = ((raw as string | undefined) ?? '').normalize('NFC').replace(/\r\n?/g, '\n')
      s = f.type === 'long' ? s.replace(/[^\S\n]+$/gm, '').replace(/^\n+|\n+$/g, '') : s.trim()
      if (f.type === 'text' && (CONTROL.test(s) || s.length > MAX_FORM_TEXT)) return fail(s.length > MAX_FORM_TEXT ? 'long' : 'type')
      if (f.type === 'long' && (s.length > MAX_FORM_LONG || /[^\P{Cc}\n\t]/u.test(s))) return fail(s.length > MAX_FORM_LONG ? 'long' : 'type')
      if (s !== '') {
        if (f.type === 'date' && !isFormDate(s)) return fail('date')
        if (f.type === 'datetime' && !isFormDateTime(s)) return fail('date')
        if (f.type === 'radio' && !f.options!.includes(s)) return fail('option')
      } else if (f.required) return fail('required')
      value = s
    }
    out.push({ label: f.label, type: f.type, value })
  }
  return { ok: true, fields: out }
}

/** 메시지에 실린 채운 양식이 규칙에 맞는가(받은 것을 믿지 않고 본다) */
export function checkFilled(f: FilledForm): boolean {
  if (f.form !== undefined && !FORM_ID.test(f.form)) return false
  if (!line(f.title, MAX_FORM_NAME)) return false
  if (!Array.isArray(f.fields) || f.fields.length === 0 || f.fields.length > MAX_FORM_FIELDS) return false
  return f.fields.every((x) => {
    if (typeof x !== 'object' || x === null || !line(x.label, MAX_FIELD_LABEL) || !FORM_FIELD_TYPES.includes(x.type)) return false
    const v = x.value
    switch (x.type) {
      case 'text':
        return typeof v === 'string' && v.length <= MAX_FORM_TEXT && !CONTROL.test(v)
      case 'long':
        return typeof v === 'string' && v.length <= MAX_FORM_LONG
      case 'date':
        return typeof v === 'string' && (v === '' || isFormDate(v))
      case 'datetime':
        return typeof v === 'string' && (v === '' || isFormDateTime(v))
      case 'radio':
        return typeof v === 'string' && v.length <= MAX_OPTION && !CONTROL.test(v)
      case 'check':
        return typeof v === 'boolean' || (Array.isArray(v) && v.length <= MAX_FIELD_OPTIONS && v.every((o) => line(o, MAX_OPTION)))
      case 'person':
        return Array.isArray(v) && v.length <= MAX_FORM_PEOPLE && v.every((u) => typeof u === 'string' && USER_ID.test(u)) && new Set(v).size === v.length
    }
  })
}

/** 값을 한 줄 글로(글로 싣는 내용과 알림에 쓴다). 비었으면 '-' */
export function valueText(f: FilledField): string {
  const v = f.value
  if (typeof v === 'boolean') return v ? '✓' : '-'
  if (f.type === 'person') return f.names?.length ? f.names.map((n) => `@${n}`).join(', ') : '-'
  if (Array.isArray(v)) return v.length ? v.join(', ') : '-'
  if (v === '') return '-'
  return f.type === 'datetime' ? v.replace('T', ' ') : v
}

/**
 * 채운 양식을 글로 옮긴다: 메시지의 text에 싣는 내용(양식을 모르는 예전 판, 검색, 알림, AI가 읽는다).
 * max를 넘으면 끝을 자른다(채운 값 전체는 메시지의 fm에 있다).
 */
export function formText(f: FilledForm, max: number): string {
  const lines = [`📋 ${f.title}`]
  for (const x of f.fields) {
    const v = valueText(x)
    lines.push(x.type === 'long' && v.includes('\n') ? `${x.label}:\n${v}` : `${x.label}: ${v}`)
  }
  const text = lines.join('\n')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
