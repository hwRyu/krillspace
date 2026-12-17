// 이 기기의 사용자가 믿기로 한 플러그인 제작자(키). 이 키로 서명한 플러그인은 개발자 모드 없이 설치하고 실행한다.
//
// 목록은 앱 데이터 폴더의 plugin-trust.json에 OS 키 저장소(safeStorage)로 잠가 둔다. 터미널의 AI나 다른 프로그램이 파일을 고쳐
// 아무 키나 믿게 만들 수 없게 한다(고친 파일은 풀리지 않아 목록을 비운다, PLUGIN-0039).
// 더하기와 빼기는 화면 전용 명령(plugin.trust, plugin.install의 trust, plugin.untrust)으로만 한다.
// 로그에는 키의 지문과 수만 남긴다(이름은 남기지 않는다).

import { z } from 'zod'
import { AppError } from '../../shared/codes'
import { describeCause, type ModuleLogger } from '../core/log'
import type { JsonFile } from '../core/store'
import { fingerprint, KEY_TEXT, parseKeyText } from './signature'
import type { Secrets } from './store'

export interface TrustFile {
  v: 1
  sealed?: string
}

/** 믿는 제작자 하나 */
export interface TrustedKey {
  key: string
  /** 사용자가 알아보는 이름(믿을 때의 제작자 이름이나 사용자가 적은 이름) */
  name: string
  at: number
}

export const MAX_TRUSTED = 100
const NAME = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}]+$/u)
const listShape = z.array(z.object({ key: z.string().regex(KEY_TEXT), name: NAME, at: z.number().int().min(0) }).strict()).max(MAX_TRUSTED)

export class DeviceTrust {
  private keys: TrustedKey[] = []

  constructor(private readonly d: { file: JsonFile<TrustFile>; secrets: Secrets; log: ModuleLogger; now?: () => number }) {
    this.load()
  }

  available(): boolean {
    return this.d.secrets.available()
  }

  list(): TrustedKey[] {
    return [...this.keys]
  }

  has(key: string): boolean {
    return this.keys.some((k) => k.key === key)
  }

  add(key: string, name: string, opId?: string): void {
    if (!parseKeyText(key)) throw new AppError('PLUGIN-0037', { reason: 'key' })
    const clean = NAME.safeParse(name)
    if (!clean.success) throw new AppError('PLUGIN-0037', { reason: 'name' })
    if (!this.available()) throw new AppError('PLUGIN-0038', {})
    if (this.has(key)) return
    if (this.keys.length >= MAX_TRUSTED) throw new AppError('PLUGIN-0037', { reason: 'count', max: MAX_TRUSTED })
    this.keys.push({ key, name: clean.data, at: (this.d.now ?? Date.now)() })
    this.save()
    this.d.log.info('plugin.trust.saved', { fp: fingerprint(key), count: this.keys.length, opId })
  }

  remove(key: string, opId?: string): boolean {
    const before = this.keys.length
    this.keys = this.keys.filter((k) => k.key !== key)
    if (this.keys.length === before) return false
    this.save()
    this.d.log.info('plugin.trust.removed', { fp: fingerprint(key), count: this.keys.length, opId })
    return true
  }

  private load(): void {
    const f = this.d.file.read()
    if (!f.sealed) return
    let raw: unknown
    try {
      raw = JSON.parse(this.d.secrets.decrypt(f.sealed))
    } catch (e) {
      this.invalid('decrypt', e)
      return
    }
    const r = listShape.safeParse(raw)
    if (!r.success) {
      this.invalid('shape')
      return
    }
    this.keys = r.data
  }

  /** 풀리지 않거나 모양이 틀린 목록은 버린다(믿는 것을 줄이는 쪽) */
  private invalid(reason: 'decrypt' | 'shape', cause?: unknown): void {
    this.d.log.warn('plugin.trust.invalid', { code: 'PLUGIN-0039', reason, cause: cause === undefined ? undefined : describeCause(cause) })
    this.d.file.write({ v: 1 })
  }

  private save(): void {
    this.d.file.write(this.keys.length ? { v: 1, sealed: this.d.secrets.encrypt(JSON.stringify(this.keys)) } : { v: 1 })
  }
}
