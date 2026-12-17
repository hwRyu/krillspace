// 가능한 회의 시간: 입력 칸 옆 플러그인 단추로 뜨는 창. 앞으로 평일 5일의 일정(보이는 모든 캘린더)을 읽어
// 정한 시간대(기본 9~18시) 안의 비는 시간 가운데 회의 길이 이상인 것을 보이고, 고른 것을 글로 입력 칸에 넣는다(draft).
// 종일 일정과 취소된 일정은 막지 않는 것으로 본다. 일정 제목은 쓰지 않는다(비는 시간만 넣음).
/* global K, tr, call, el, $, dayStart, addDays, onMessage */
'use strict'

const DAYS = 5
const LENGTHS = [30, 60, 90, 120]
const state = { busy: [], days: [], picked: new Set(), ready: false }

const lenText = (m) => (m % 60 === 0 ? tr('{n} hr', { n: m / 60 }) : tr('{n} min', { n: m }))
const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
const dayLabel = (d) => new Intl.DateTimeFormat(K.locale(), { month: 'numeric', day: 'numeric', weekday: 'short' }).format(d)

function workDays() {
  const out = []
  for (let d = addDays(dayStart(new Date()), 1); out.length < DAYS; d = addDays(d, 1)) if (d.getDay() !== 0 && d.getDay() !== 6) out.push(d)
  return out
}

/** 하루의 비는 구간들(밀리초). 바쁜 구간을 빼고 len분 이상인 것만 */
function freeOn(day, from, to, len) {
  const start = day.getTime() + from * 3600_000
  const end = day.getTime() + to * 3600_000
  const busy = state.busy.filter(([s, e]) => e > start && s < end).sort((a, b) => a[0] - b[0])
  const out = []
  let t = start
  for (const [s, e] of busy) {
    if (s > t) out.push([t, s])
    t = Math.max(t, e)
  }
  if (t < end) out.push([t, end])
  return out.filter(([s, e]) => e - s >= len * 60_000)
}

function render() {
  const len = Number($('len').value)
  const from = Number($('from').value)
  const to = Number($('to').value)
  const box = $('slots')
  box.replaceChildren()
  state.picked.clear()
  let any = false
  for (const day of state.days) {
    const free = to > from ? freeOn(day, from, to, len) : []
    if (!free.length) continue
    any = true
    const g = el('div', 'day')
    g.append(el('div', 'label', dayLabel(day)))
    for (const [s, e] of free) {
      const text = `${dayLabel(day)} ${hm(new Date(s))}–${hm(new Date(e))}`
      const l = el('label', 'slot')
      const c = document.createElement('input')
      c.type = 'checkbox'
      c.dataset.testid = 'ft-slot'
      c.addEventListener('change', () => {
        if (c.checked) state.picked.add(text)
        else state.picked.delete(text)
        $('insert').disabled = state.picked.size === 0
      })
      l.append(c, el('span', '', `${hm(new Date(s))}–${hm(new Date(e))}`))
      g.append(l)
    }
    box.append(g)
  }
  if (!any) box.append(el('p', 'faint', tr('No free time of that length.')))
  $('insert').disabled = true
}

async function boot() {
  await K.load()
  K.translatePage(document.body)
  for (const m of LENGTHS) $('len').append(new Option(lenText(m), String(m)))
  $('len').value = '60'
  for (let h = 6; h <= 22; h++) {
    $('from').append(new Option(tr('From {h}', { h }), String(h)))
    $('to').append(new Option(tr('To {h}', { h }), String(h)))
  }
  $('from').value = '9'
  $('to').value = '18'
  state.days = workDays()
  try {
    const r = await call('calendar.events', { from: state.days[0].toISOString(), to: addDays(state.days[state.days.length - 1], 1).toISOString() })
    state.busy = r.events.filter((e) => !e.allDay && e.status !== 'cancelled' && e.end).map((e) => [Date.parse(e.start), Date.parse(e.end)])
    if (r.sources.some((s) => !s.ok)) $('status').textContent = tr('Some calendars could not be read. Check them in the Calendar tab.')
  } catch (e) {
    $('status').textContent = `${(e && e.message) || tr('Something went wrong.')}${e && e.code ? ` (${e.code})` : ''}`
    $('status').className = 'error'
  }
  render()
}

for (const id of ['len', 'from', 'to']) $(id).addEventListener('change', render)
$('insert').addEventListener('click', () => {
  const lines = [...state.picked].map((x) => `- ${x}`)
  if (!lines.length) return
  parent.postMessage({ krillspacePlugin: 1, type: 'draft', text: `${tr('Possible meeting times:')}\n${lines.join('\n')}` }, '*')
})

onMessage({ init: () => void boot() })
