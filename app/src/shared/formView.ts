// 양식을 보이고 채우는 화면이 함께 쓰는 글과 규칙(PC 화면, 폰 웹 앱).
import { isMultiCheck, type ChannelForm, type FillIssue, type FilledForm, type FormValue } from './forms'
import { getLang, t } from './i18n'

export const locale = () => (getLang() === 'ko' ? 'ko-KR' : 'en-US')

/** 날짜("YYYY-MM-DD")와 날짜·시각("YYYY-MM-DDTHH:mm")을 읽기 좋게. 쓴 그대로의 날과 시각을 보인다(시간대를 옮기지 않음) */
export function formDateText(v: string, time: boolean): string {
  const d = new Date(time ? v : `${v}T00:00`)
  if (Number.isNaN(d.getTime())) return v
  return time
    ? d.toLocaleString(locale(), { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' })
}

/** 이어 여는 양식에 미리 채울 값: 원래 글의 항목 가운데 이름과 종류가 같은 것 */
export function prefillOf(from: FilledForm | undefined, to: ChannelForm): Record<string, FormValue> {
  const out: Record<string, FormValue> = {}
  for (const f of to.fields) {
    const src = from?.fields.find((x) => x.label === f.label && x.type === f.type)
    if (!src) continue
    const v = src.value
    if (f.type === 'person') out[f.id] = (v as string[]).map((u) => u.slice(0, 16))
    else if (f.type === 'radio') f.options!.includes(v as string) && (out[f.id] = v)
    else if (f.type === 'check' && isMultiCheck(f)) Array.isArray(v) && (out[f.id] = v.filter((o) => f.options!.includes(o)))
    else if (f.type === 'check') typeof v === 'boolean' && (out[f.id] = v)
    else out[f.id] = v
  }
  return out
}

export const issueText = (r: FillIssue['reason']): string =>
  ({ required: t('Fill this in.'), type: t('This answer is not valid.'), long: t('This answer is too long.'), option: t('Pick one of the choices.'), date: t('Enter a valid date.'), person: t('Pick people who are in the channel this is posted to.') })[r]
