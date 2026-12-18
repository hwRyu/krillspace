// Tailscale의 https 주소(<이 PC>.<tailnet>.ts.net)를 쓰기 위해 설치된 tailscale 명령에게 이름과 인증서를 묻는다.
// 인증서는 Tailscale이 Let's Encrypt에서 받아 들고 있고(새로 받는 것도 Tailscale), 우리는 메모리에만 둔다.

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { AppError } from '../../shared/codes'

export interface TailnetCert {
  host: string
  cert: string
  key: string
}

const PLACES: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale'],
  win32: ['C:\\Program Files\\Tailscale\\tailscale.exe'],
  linux: ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/usr/sbin/tailscale'],
}

type Run = (args: string[], ms: number) => Promise<string>

function runner(): Run {
  const bin = (PLACES[process.platform] ?? []).find((p) => existsSync(p))
  if (!bin) throw new AppError('MOBILE-0014', { reason: 'cli' })
  return (args, ms) =>
    new Promise((resolve, reject) =>
      // TAILSCALE_BE_CLI: macOS 앱의 실행 파일이 창을 띄우지 않고 명령으로 돈다
      execFile(bin, args, { timeout: ms, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, TAILSCALE_BE_CLI: '1' } }, (e, out) => (e ? reject(e) : resolve(out))),
    )
}

const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i

/** 이 PC의 이름과 인증서. https를 켜지 않은 tailnet이면 MOBILE-0013, 그 밖에 받지 못하면 MOBILE-0014 */
export async function tailnetCert(run: Run = runner()): Promise<TailnetCert> {
  let st: { Self?: { DNSName?: string }; CertDomains?: string[] | null }
  try {
    st = JSON.parse(await run(['status', '--json', '--peers=false'], 15_000))
  } catch (e) {
    throw new AppError('MOBILE-0014', { reason: 'status' }, e)
  }
  const name = (st.Self?.DNSName ?? '').replace(/\.$/, '')
  const host = (st.CertDomains ?? []).find((d) => d === name) ?? st.CertDomains?.[0]
  if (!host || !HOST.test(host)) throw new AppError('MOBILE-0013')
  let out: string
  try {
    // 처음 받을 때는 Let's Encrypt를 기다린다
    out = await run(['cert', '--cert-file=-', '--key-file=-', host], 120_000)
  } catch (e) {
    throw new AppError('MOBILE-0014', { reason: 'cert' }, e)
  }
  const cert = (out.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []).join('\n')
  const key = /-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]+?-----END \1PRIVATE KEY-----/.exec(out)?.[0]
  if (!cert || !key) throw new AppError('MOBILE-0014', { reason: 'shape' })
  return { host, cert: `${cert}\n`, key: `${key}\n` }
}
