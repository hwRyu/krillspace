// 시험용 외부 MCP 서버(HTTP)와 그 권한 서버(OAuth). e2e가 띄워 커넥터의 로그인을 확인한다.
// 127.0.0.1의 빈 포트에서 듣고, 표준 출력에 "URL <MCP 주소>"를 한 줄 쓴다.
// 보호 자원 정보 → 권한 서버 정보 → 동적 등록 → 로그인(바로 되돌려 보냄) → 토큰(PKCE 확인) → Bearer로 지킨 /mcp
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'

const valid = new Set()
const codes = new Map()
let n = 0
let base = ''
const readAll = (req) => new Promise((r) => {
  let s = ''
  req.on('data', (c) => (s += c))
  req.on('end', () => r(s))
})
const json = (res, status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))

const server = createServer(async (req, res) => {
  const u = new URL(req.url ?? '/', base)
  if (u.pathname === '/.well-known/oauth-protected-resource/mcp') return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [`${base}/as`] })
  if (u.pathname === '/.well-known/oauth-authorization-server/as')
    return json(res, 200, { issuer: `${base}/as`, authorization_endpoint: `${base}/as/authorize`, token_endpoint: `${base}/as/token`, registration_endpoint: `${base}/as/register`, code_challenge_methods_supported: ['S256'] })
  if (u.pathname === '/as/register') return json(res, 201, { client_id: `client-${++n}` })
  if (u.pathname === '/as/authorize') {
    const back = new URL(u.searchParams.get('redirect_uri'))
    const code = `code-${++n}`
    codes.set(code, u.searchParams.get('code_challenge'))
    back.searchParams.set('code', code)
    back.searchParams.set('state', u.searchParams.get('state'))
    return void res.writeHead(302, { Location: back.toString() }).end()
  }
  if (u.pathname === '/as/token') {
    const f = new URLSearchParams(await readAll(req))
    if (f.get('grant_type') === 'authorization_code' && codes.get(f.get('code')) !== createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url')) return json(res, 400, { error: 'invalid_grant' })
    const access = `fixture-access-${++n}`
    valid.add(access)
    return json(res, 200, { access_token: access, token_type: 'Bearer', refresh_token: `fixture-refresh-${n}`, expires_in: 3600 })
  }
  if (u.pathname === '/mcp') {
    if (!valid.has((req.headers.authorization ?? '').replace(/^Bearer /, '')))
      return void res.writeHead(401, { 'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }).end()
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const body = JSON.parse(await readAll(req))
    const mcp = new McpServer({ name: 'oauth-fixture', version: '1.0.0' })
    mcp.registerTool('who_am_i', { description: '로그인한 사용자', inputSchema: {}, annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: 'signed-in' }] }))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => void transport.close())
    await mcp.connect(transport)
    return void (await transport.handleRequest(req, res, body))
  }
  res.writeHead(404).end()
})
server.listen(0, '127.0.0.1', () => {
  base = `http://127.0.0.1:${server.address().port}`
  process.stdout.write(`URL ${base}/mcp\n`)
})
process.stdin.on('end', () => process.exit(0))
process.stdin.resume()
