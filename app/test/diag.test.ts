// 진단 묶음: 압축 파일 하나에 요약, 최근 오류, 로그, 설정이 들어가는지
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { isBundleName, makeBundle } from '../src/main/core/diag'
import { AppError } from '../src/shared/codes'
import { makeLogger, tmp } from './helpers'

describe('진단 묶음', () => {
  it('요약, 최근 오류, 로그, 설정을 압축 파일 하나로 묶는다', () => {
    const logger = makeLogger()
    logger.module('note').info('note.saved', { note: 'n1', bytes: 10 })
    logger.module('note').error('note.failed', { code: 'NOTE-0003', note: 'n1', opId: 'op-9' })
    const dir = tmp()
    const r = makeBundle({ dir, logger, summary: { app: { app: '0.1.0' }, notes: 3 }, settings: { v: 1, vaultCustom: false }, now: new Date('2026-12-11T09:08:07Z') })
    expect(r.file).toBe('krillspace-diag-20261211-090807.zip')
    expect(isBundleName(r.file)).toBe(true)
    const zip = unzipSync(new Uint8Array(readFileSync(join(dir, r.file))))
    expect(Object.keys(zip).sort()).toEqual(r.entries)
    expect(r.entries).toEqual(expect.arrayContaining(['README.txt', 'errors.json', 'settings.json', 'summary.json']))
    expect(r.entries.filter((e) => e.startsWith('logs/')).length).toBe(1)
    expect(JSON.parse(strFromU8(zip['summary.json']))).toMatchObject({ notes: 3, runId: logger.runId, createdAt: '2026-12-11T09:08:07.000Z' })
    const errors = JSON.parse(strFromU8(zip['errors.json'])) as { code: string; opId: string }[]
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ code: 'NOTE-0003', opId: 'op-9' })
    const log = strFromU8(zip[r.entries.find((e) => e.startsWith('logs/'))!])
    expect(log.trim().split('\n').map((l) => JSON.parse(l).event)).toEqual(['note.saved', 'note.failed'])
  })

  it('묶음은 다섯 개까지만 남긴다', () => {
    const logger = makeLogger()
    const dir = tmp()
    for (let i = 0; i < 7; i++) makeBundle({ dir, logger, summary: {}, settings: {}, now: new Date(Date.UTC(2026, 11, 11, 9, 0, i)) })
    const left = readdirSync(dir).sort()
    expect(left).toHaveLength(5)
    expect(left[0]).toBe('krillspace-diag-20261211-090002.zip')
  })

  it('쓸 수 없는 곳이면: CORE-0012', () => {
    const blocked = join(tmp(), 'file')
    writeFileSync(blocked, 'x') // 폴더 자리에 파일이 있다
    let err: unknown
    try {
      makeBundle({ dir: blocked, logger: makeLogger(), summary: {}, settings: {} })
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('CORE-0012')
  })

  it('묶음 이름 모양이 아닌 것은 열지 않는다', () => {
    for (const bad of ['../../etc/passwd', 'krillspace-diag-20261211-090807.zip/..', 'x.zip', '']) expect(isBundleName(bad)).toBe(false)
  })
})
