// 시그널 허브를 띄운다: npm run hub -- --port 8787 [--host 0.0.0.0] [--token 비밀값]
// 토큰은 환경 변수 KRILLSPACE_HUB_TOKEN으로도 줄 수 있다(명령줄에 남기지 않으려면 이쪽).

import { startHub } from '../src/hub/server'

const args = process.argv.slice(2)
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}

const port = Number(arg('port') ?? process.env['KRILLSPACE_HUB_PORT'] ?? 8787)
const host = arg('host') ?? '0.0.0.0'
const token = arg('token') ?? process.env['KRILLSPACE_HUB_TOKEN'] ?? undefined

startHub({
  port,
  host,
  token,
  log: (event, ctx) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...ctx })),
}).then(
  (h) => {
    console.log(`krillspace hub: ws://${host}:${h.port}${token ? ' (토큰 필요)' : ''}`)
    const stop = () => void h.close().then(() => process.exit(0))
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
  },
  (e) => {
    console.error(`허브를 띄우지 못했습니다: ${(e as Error).message}`)
    process.exit(1)
  },
)
