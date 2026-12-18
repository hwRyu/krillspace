// 폰 중계 서버(Node판)를 띄운다: npm run relay -- --port 8790 --token 비밀값 [--host 0.0.0.0]
// 토큰은 환경 변수 KRILLSPACE_RELAY_TOKEN으로도 줄 수 있다(명령줄에 남기지 않으려면 이쪽). Cloudflare에 띄우려면 relay-cloudflare/

import { startRelay } from '../src/relay/node'

const args = process.argv.slice(2)
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}

const port = Number(arg('port') ?? process.env['KRILLSPACE_RELAY_PORT'] ?? 8790)
const host = arg('host') ?? '0.0.0.0'
const token = arg('token') ?? process.env['KRILLSPACE_RELAY_TOKEN'] ?? ''
if (token.length < 16) {
  console.error('토큰이 필요합니다(16글자 이상): --token 또는 KRILLSPACE_RELAY_TOKEN')
  process.exit(1)
}

startRelay({ port, host, token, log: (event, ctx) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...ctx })) }).then(
  (r) => {
    console.log(`krillspace relay: http://${host}:${r.port} (앞에 https 리버스 프록시를 두세요)`)
    const stop = () => void r.close().then(() => process.exit(0))
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
  },
  (e) => {
    console.error(`중계 서버를 띄우지 못했습니다: ${(e as Error).message}`)
    process.exit(1)
  },
)
