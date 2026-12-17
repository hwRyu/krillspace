// 플러그인 묶음의 서명.
//
// 제작자는 Ed25519 키로 묶음에 서명해 묶음 맨 위에 plugin.sig를 둔다(scripts/plugin-sign.ts).
// 서명하는 것은 sigInput(플러그인 ID, 버전, plugin.sig를 뺀 모든 파일의 해시)이다. 파일 하나라도 바뀌면 서명이 맞지 않는다.
// 서명이 맞아도 그 키를 믿는지는 따로 정한다: 이 기기의 사용자가 믿기로 한 제작자, 또는 워크스페이스 관리자가 정한 제작자(trust.ts, policy.ts).
// 형식은 한 번 내보내면 바꾸지 않는다(필드는 더하기만). 이름표 krillspace/1/plugin-sig도 바꾸지 않는다.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { sha256, verifySig, type Signer } from '../format/crypto'

export const SIG_FILE = 'plugin.sig'
const SIG_TAG = 'krillspace/1/plugin-sig\0'
const KEY_TAG = 'krillspace/1/plugin-key\0'
/** 제작자 키를 글자로 적은 것(base64url, 32바이트) */
export const KEY_TEXT = /^[A-Za-z0-9_-]{43}$/

const enc = new TextEncoder()
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url')

export function keyText(pub: Uint8Array): string {
  return b64(pub)
}

export function parseKeyText(s: string): Uint8Array | undefined {
  const t = s.trim()
  if (!KEY_TEXT.test(t)) return undefined
  const b = new Uint8Array(Buffer.from(t, 'base64url'))
  return b.length === 32 && keyText(b) === t ? b : undefined
}

/** 사람이 견주어 보는 제작자 키의 지문(16자리, 넷씩 끊음) */
export function fingerprint(key: string): string {
  const pub = parseKeyText(key)
  const h = Buffer.from(sha256(enc.encode(KEY_TAG), pub ?? enc.encode(key))).toString('hex').slice(0, 16)
  return h.match(/.{4}/g)!.join('-')
}

/** 서명하는 바이트. 다른 플러그인 ID나 버전으로 옮겨 쓸 수 없다 */
export function sigInput(id: string, version: string, bundleHash: string): Uint8Array {
  return sha256(enc.encode(SIG_TAG), enc.encode(`${id}\0${version}\0`), Buffer.from(bundleHash, 'hex'))
}

const sigShape = z
  .object({
    v: z.literal(1),
    key: z.string().regex(KEY_TEXT),
    sig: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
    at: z.number().int().min(0).optional(),
  })
  .strict()
export type SigFile = z.infer<typeof sigShape>

export function makeSig(signer: Signer, id: string, version: string, bundleHash: string, at = Date.now()): SigFile {
  return { v: 1, key: keyText(signer.publicKey), sig: b64(signer.sign(sigInput(id, version, bundleHash))), at }
}

export type SigCheck =
  | { state: 'unsigned' }
  /** plugin.sig가 있으나 읽을 수 없거나(shape) 맞지 않음(verify) */
  | { state: 'invalid'; reason: 'shape' | 'verify' }
  | { state: 'signed'; key: string; fp: string }

/**
 * 묶음의 서명을 확인한다. files는 walk()의 결과, hashOf는 그 가운데 고른 파일들의 해시(manager.ts의 hashFiles).
 * 서명 파일이 없으면 unsigned. 예외를 던지지 않는다
 */
export function checkSig(dir: string, files: { rel: string }[], id: string, version: string, hashOf: (files: { rel: string }[]) => string): SigCheck {
  if (!files.some((f) => f.rel === SIG_FILE)) return { state: 'unsigned' }
  let raw: unknown
  try {
    const text = readFileSync(join(dir, SIG_FILE), 'utf8')
    if (text.length > 1024) return { state: 'invalid', reason: 'shape' }
    raw = JSON.parse(text)
  } catch {
    return { state: 'invalid', reason: 'shape' }
  }
  const r = sigShape.safeParse(raw)
  const pub = r.success ? parseKeyText(r.data.key) : undefined
  if (!r.success || !pub) return { state: 'invalid', reason: 'shape' }
  const hash = hashOf(files.filter((f) => f.rel !== SIG_FILE))
  const sig = new Uint8Array(Buffer.from(r.data.sig, 'base64url'))
  if (!verifySig(pub, sigInput(id, version, hash), sig)) return { state: 'invalid', reason: 'verify' }
  return { state: 'signed', key: r.data.key, fp: fingerprint(r.data.key) }
}
