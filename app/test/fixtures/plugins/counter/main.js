// 시험용 코드 플러그인. 숨은 샌드박스 창에서 돈다. Node는 없고 krillspace 객체만 있다
// 둘째 인자 meta: 누가(source), 어느 업무에서(project) 불렀나
krillspace.handle('count', async (_args, meta) => {
  const notes = await krillspace.call('note.list', {})
  let denied = 'allowed'
  try {
    await krillspace.call('note.delete', { id: notes[0] && notes[0].id })
  } catch (e) {
    denied = e.code
  }
  let net = 'reached'
  try {
    await fetch('https://example.com/')
  } catch {
    net = 'blocked'
  }
  return { n: notes.length, node: typeof require + '/' + typeof process, denied, net, source: meta.source, project: meta.project }
})
// 내놓는 데이터(plugin.json의 data): 찾는 명령과 읽는 명령
const MEMOS = [
  { id: 'memo-1', title: '세기 메모 하나', detail: '첫 번째', text: '첫 번째 세기 메모의 내용' },
  { id: 'memo-2', title: '세기 메모 둘', text: '두 번째 세기 메모의 내용' },
]
krillspace.handle('find', async (a) => ({ items: MEMOS.filter((m) => m.title.includes(String((a && a.query) || ''))).map((m) => ({ id: m.id, title: m.title, detail: m.detail })) }))
krillspace.handle('get', async (a) => {
  const m = MEMOS.find((x) => x.id === (a && a.id))
  if (!m) throw new Error('no memo')
  return { title: m.title, text: m.text, link: 'https://example.com/memo' }
})
krillspace.ready()
