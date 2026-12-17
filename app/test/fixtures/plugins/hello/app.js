// 시험용 화면 플러그인. 앱 화면과는 postMessage로만 말한다
let seq = 0
const waiting = new Map()
const call = (command, args) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    waiting.set(id, { resolve, reject })
    parent.postMessage({ krillspacePlugin: 1, type: 'call', id, command, args }, '*')
  })
const show = (id, text) => (document.getElementById(id).textContent = String(text))
let events = 0
const refresh = () => call('note.list', {}).then((l) => show('count', l.length), (e) => show('count', e.code))

window.addEventListener('message', (e) => {
  const m = e.data
  if (!m || m.krillspacePlugin !== 1) return
  if (m.type === 'result') {
    const w = waiting.get(m.id)
    waiting.delete(m.id)
    if (w) m.ok ? w.resolve(m.value) : w.reject(m.error)
  } else if (m.type === 'event') {
    show('events', ++events)
    void refresh()
  } else if (m.type === 'init') {
    void refresh()
    call('note.create', { title: '플러그인이 쓴 노트' }).then(() => show('denied', 'allowed'), (err) => show('denied', err.code))
    fetch('https://example.com/').then(() => show('net', 'reached'), () => show('net', 'blocked'))
    try {
      show('parent', parent.document.title)
    } catch {
      show('parent', 'isolated')
    }
  }
})
parent.postMessage({ krillspacePlugin: 1, type: 'subscribe', events: ['note.created', 'term.state'] }, '*')
parent.postMessage({ krillspacePlugin: 1, type: 'ready' }, '*')
