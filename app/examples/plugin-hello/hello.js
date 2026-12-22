// Hello 플러그인의 화면. 한 문서를 모든 자리(설정 화면, 앱 탭, 채널 탭, 작업 탭의 업무 탭·옆 칸·업무별 설정·대화 위 위젯, 입력 칸 확장, 폰 화면)에서 같이 쓴다.
// 앱과는 postMessage로만 말한다. 받은 글은 textContent로만 그린다(innerHTML을 쓰지 않는다).
'use strict'

const $ = (id) => document.getElementById(id)

// ---- 앱에 요청하기: { type: 'call', id, command, args } 를 보내고 같은 id의 result를 기다린다 ----
let seq = 0
const waiting = new Map()
function call(command, args) {
  return new Promise((resolve, reject) => {
    const id = ++seq
    waiting.set(id, { resolve, reject })
    parent.postMessage({ krillspacePlugin: 1, type: 'call', id, command, args: args || {} }, '*')
  })
}
const fail = (e) => ($('status').textContent = `${(e && e.code) || ''} ${(e && e.message) || 'Something went wrong.'}`)

// 이 화면이 놓인 자리를 글로. context는 채널 탭이면 { ws, channel }, 작업 탭의 자리면 { project }(위젯은 thread도),
// 입력 칸 확장이면 { where }와 그 자리의 것(채팅 { ws, channel }, 작업 { project }, 노트 { note }), 아니면 {}
function where(place, context) {
  if (place === 'projectSettings') return `Settings for project ${String(context.project).slice(0, 8)}`
  if (place === 'threadWidget') return `Widget · conversation ${String(context.thread || 'new').slice(0, 8)}`
  if (place === 'composer') return `Input box · ${context.where}`
  if (place === 'channelTab') return `Channel tab · channel ${String(context.channel).slice(0, 8)}`
  if (place === 'projectTab') return `Project tab · project ${String(context.project).slice(0, 8)}`
  if (place === 'workPanel') return `Side panel · project ${String(context.project || '-').slice(0, 8)}`
  if (place === 'mobile') return 'Phone'
  return place === 'app' ? 'App tab' : 'Settings page'
}

async function start(init) {
  // init.place: 이 화면이 놓인 자리. 'settings' | 'app' | 'channelTab' | 'projectTab' | 'workPanel' | 'projectSettings' | 'threadWidget' | 'composer' | 'mobile'
  $('where').textContent = where(init.place, init.context)
  // 입력 칸을 채우는 단추(채우기만 한다. 보내기는 사람이 누른다). 작업 탭의 자리, 입력 칸 확장, 폰 화면(폰의 작업 탭 입력 칸)에서만
  $('ask').hidden = !['projectTab', 'workPanel', 'threadWidget', 'composer', 'mobile'].includes(init.place)
  if (init.place === 'composer') $('ask').textContent = 'Insert the greeting'
  composer = init.place === 'composer'
  // 설정은 설정 화면에서만 바꾼다
  $('setup').hidden = init.place !== 'settings'
  try {
    // 플러그인마다 따로인 저장소(이 기기에만, 잠가서 둔다)
    const saved = await call('krillspace.storage.get', { key: 'greeting' })
    const text = typeof saved === 'string' && saved ? saved : 'Hello'
    $('greeting').textContent = text
    $('text').value = text
    // 앱의 명령: notes.read 권한으로 노트 목록을 읽는다
    const notes = await call('note.list', {})
    $('count').textContent = String(notes.length)
  } catch (e) {
    fail(e)
  }
}

window.addEventListener('message', (e) => {
  const m = e.data
  if (!m || m.krillspacePlugin !== 1) return
  if (m.type === 'init') void start(m)
  // 옆 칸: 사용자가 다른 업무로 옮기면 화면을 다시 읽지 않고 새 업무를 알려 준다
  else if (m.type === 'context') $('where').textContent = where(m.place, m.context)
  else if (m.type === 'result') {
    const w = waiting.get(m.id)
    waiting.delete(m.id)
    if (w) (m.ok ? w.resolve(m.value) : w.reject(m.error))
  } else if (m.type === 'event' && m.event.name.startsWith('note.')) {
    // 노트가 바뀌면 수를 다시 센다
    call('note.list', {}).then((notes) => ($('count').textContent = String(notes.length)), fail)
  }
})

// form의 submit은 막혀 있으므로(격리 프레임) 단추의 click으로 받는다
$('save').addEventListener('click', () => {
  const text = $('text').value.trim() || 'Hello'
  call('krillspace.storage.set', { key: 'greeting', value: text }).then(() => {
    $('greeting').textContent = text
    $('status').textContent = 'Saved.'
  }, fail)
})

let composer = false
$('ask').addEventListener('click', () => {
  // 입력 칸 확장: 인사말을 넣는다(앱이 창을 닫는다). 다른 자리: AI에게 물을 글을 맡기는 칸에 채운다
  const text = composer ? $('greeting').textContent : `I have ${$('count').textContent} notes. Which ones should I tidy up first?`
  parent.postMessage({ krillspacePlugin: 1, type: 'draft', text }, '*')
})

// 받을 이벤트를 고르고(권한이 있는 것만 온다), 준비가 끝났다고 알린다. 앱은 ready를 받은 뒤에 init을 보낸다
parent.postMessage({ krillspacePlugin: 1, type: 'subscribe', events: ['note.created', 'note.deleted'] }, '*')
parent.postMessage({ krillspacePlugin: 1, type: 'ready' }, '*')
