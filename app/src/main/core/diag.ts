// 진단 묶음: 문제를 살필 때 필요한 것을 압축 파일 하나로 만든다.
// 넣는 것: 앱 상태 요약, 최근 오류, 최근 로그, 비밀 값을 뺀 설정.
// 넣지 않는 것: 키, 암호, 복구 키, 노트 본문, 절대 경로. 로그는 처음부터 이런 것을 담지 않는다(log.ts).

import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { AppError } from '../../shared/codes'
import { t } from '../../shared/i18n'
import type { Logger } from './log'

const NAME = /^krillspace-diag-\d{8}-\d{6}\.zip$/
/** 묶음에 넣는 로그의 양 */
const MAX_LOG_BYTES = 20 * 1024 * 1024
const MAX_LOG_DAYS = 7
/** 보관하는 묶음 수 */
const KEEP = 5

export interface BundleInput {
  /** 묶음을 둘 폴더(앱 데이터 폴더의 diagnostics) */
  dir: string
  logger: Logger
  /** 비밀 값을 뺀 앱 상태 요약 */
  summary: Record<string, unknown>
  /** 비밀 값과 경로를 뺀 설정 */
  settings: Record<string, unknown>
  now?: Date
}

export interface BundleResult {
  /** 파일 이름. 위치는 앱 데이터 폴더의 diagnostics */
  file: string
  bytes: number
  entries: string[]
}

/** 묶음 안의 README.txt(지금 언어로) */
const readme = () => `${t('Krillspace diagnostic bundle')}

summary.json   ${t('App and OS versions, device ID, note count, recovery key status')}
errors.json    ${t('Recent warnings and errors (with error codes and operation IDs)')}
settings.json  ${t('Settings, without secret values and paths')}
logs/          ${t('Recent logs (JSON Lines, one event per line)')}

${t('This bundle contains no keys, passwords, recovery keys, note contents, or absolute paths.')}
${t('How to read the logs and what to check for each symptom is in AGENTS.md in the repository.')}
`

export function isBundleName(name: string): boolean {
  return NAME.test(name)
}

export function makeBundle(input: BundleInput): BundleResult {
  const now = input.now ?? new Date()
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  const file = `krillspace-diag-${stamp}.zip`
  try {
    const files: Record<string, Uint8Array> = {
      'README.txt': strToU8(readme()),
      'summary.json': strToU8(JSON.stringify({ createdAt: now.toISOString(), runId: input.logger.runId, ...input.summary }, null, 2)),
      'errors.json': strToU8(JSON.stringify(input.logger.query({ level: 'warn', limit: 500 }), null, 2)),
      'settings.json': strToU8(JSON.stringify(input.settings, null, 2)),
    }
    // 최근 로그부터, 정해 둔 양까지
    const logs = readdirSync(input.logger.dir)
      .filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n))
      .sort()
      .reverse()
      .slice(0, MAX_LOG_DAYS)
    let total = 0
    for (const name of logs) {
      const path = join(input.logger.dir, name)
      const size = statSync(path).size
      if (total > 0 && total + size > MAX_LOG_BYTES) break
      files[`logs/${name}`] = new Uint8Array(readFileSync(path))
      total += size
    }
    const zip = zipSync(files, { level: 6 })
    mkdirSync(input.dir, { recursive: true })
    writeFileSync(join(input.dir, file), zip)
    // 오래된 묶음은 지운다
    const old = readdirSync(input.dir).filter(isBundleName).sort().reverse().slice(KEEP)
    for (const name of old) rmSync(join(input.dir, name), { force: true })
    return { file, bytes: zip.length, entries: Object.keys(files).sort() }
  } catch (e) {
    if (e instanceof AppError) throw e
    throw new AppError('CORE-0012', {}, e)
  }
}
