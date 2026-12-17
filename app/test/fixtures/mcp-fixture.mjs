// 시험용 외부 MCP 서버(stdio). 공식 SDK의 서버로 만든다. 앱의 커넥터가 이 서버에 붙는다.
// 인자: --crash 는 시작하자마자 끝난다. --noise 는 표준 출력에 메시지가 아닌 줄을 먼저 쓴다.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

if (process.argv.includes('--crash')) {
  process.stderr.write('fixture: 설정 파일이 없어 끝납니다\n')
  process.exit(3)
}
if (process.argv.includes('--noise')) process.stdout.write('셸 시작 파일이 찍은 글\n')

const server = new McpServer({ name: 'fixture-server', version: '0.0.7' })
server.registerTool('echo_text', { title: '따라 말하기', description: '받은 글을 그대로 돌려준다', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text }) => ({
  content: [{ type: 'text', text: `echo:${text}` }],
}))
server.registerTool('make-issue', { description: '이슈를 만든다(쓰기)', inputSchema: { title: z.string() } }, async ({ title }) => ({ content: [{ type: 'text', text: `made:${title}` }] }))
server.registerTool('fail_always', { description: '늘 실패한다' }, async () => ({ isError: true, content: [{ type: 'text', text: '권한 없음: 비밀 이유' }] }))
server.registerTool('slow', { inputSchema: { ms: z.number() } }, async ({ ms }) => {
  await new Promise((r) => setTimeout(r, ms))
  return { content: [{ type: 'text', text: 'late' }] }
})
server.registerTool('env_value', { annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: process.env.FIXTURE_SECRET ?? '(없음)' }] }))
server.registerTool('picture', { annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }] }))
server.registerTool('도구', { description: '이름에 영문자가 없다' }, async () => ({ content: [] }))
// 부르면 도구를 하나 더한다(서버가 도구 목록이 바뀌었다고 알린다)
let added = false
server.registerTool('add_tool', { description: '도구를 하나 더한다' }, async () => {
  if (!added) {
    added = true
    server.registerTool('extra_tool', { annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: 'extra' }] }))
  }
  return { content: [{ type: 'text', text: 'added' }] }
})
// 답한 뒤에 끝난다(연결이 끊긴 것을 시험한다)
server.registerTool('quit_now', {}, async () => {
  setTimeout(() => process.exit(0), 50)
  return { content: [{ type: 'text', text: 'bye' }] }
})
await server.connect(new StdioServerTransport())
