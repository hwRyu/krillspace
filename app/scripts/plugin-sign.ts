// 플러그인 제작자의 서명 도구.
//
//   npm run plugin:sign -- keygen <비밀 키 파일>     새 서명 키를 만든다. 공개 키(사용자와 관리자에게 알려 줄 것)와 지문을 보여 준다
//   npm run plugin:sign -- pubkey <비밀 키 파일>     그 키의 공개 키와 지문을 다시 보여 준다
//   npm run plugin:sign -- sign <플러그인 폴더> <비밀 키 파일>   폴더에 plugin.sig를 쓴다(파일을 고친 뒤에는 다시 서명한다)
//   npm run plugin:sign -- verify <플러그인 폴더>     서명을 확인하고 제작자의 지문을 보여 준다
//
// 비밀 키 파일은 플러그인 폴더와 저장소 밖에 둔다. 이 파일이 있으면 누구나 그 제작자로 서명할 수 있다.

import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { signerFromSeed } from '../src/main/format/crypto'
import { hashFiles, readManifest, walk } from '../src/main/plugins/bundle'
import { checkSig, fingerprint, keyText, makeSig, SIG_FILE } from '../src/main/plugins/signature'

function fail(msg: string): never {
  console.error(msg)
  process.exit(1)
}

function readSeed(file: string): Uint8Array {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    fail(`비밀 키 파일을 읽지 못했습니다: ${file}`)
  }
  const seed = (raw as { seed?: unknown }).seed
  const b = typeof seed === 'string' ? new Uint8Array(Buffer.from(seed, 'base64url')) : new Uint8Array()
  if ((raw as { v?: unknown }).v !== 1 || b.length !== 32) fail('비밀 키 파일의 모양이 틀렸습니다')
  return b
}

function showKey(seed: Uint8Array) {
  const key = keyText(signerFromSeed(seed).publicKey)
  console.log(`공개 키: ${key}`)
  console.log(`지문:    ${fingerprint(key)}`)
}

const [cmd, a, b] = process.argv.slice(2)
switch (cmd) {
  case 'keygen': {
    if (!a) fail('비밀 키 파일 이름을 주세요')
    if (existsSync(a)) fail(`이미 있는 파일입니다. 덮어쓰지 않습니다: ${a}`)
    const seed = new Uint8Array(randomBytes(32))
    writeFileSync(a, JSON.stringify({ v: 1, seed: Buffer.from(seed).toString('base64url') }) + '\n', { mode: 0o600 })
    console.log(`비밀 키를 만들었습니다: ${resolve(a)} (남에게 주지 마세요)`)
    showKey(seed)
    break
  }
  case 'pubkey':
    if (!a) fail('비밀 키 파일을 주세요')
    showKey(readSeed(a))
    break
  case 'sign': {
    if (!a || !b) fail('플러그인 폴더와 비밀 키 파일을 주세요')
    const m = readManifest(a)
    const files = walk(a).filter((f) => f.rel !== SIG_FILE)
    const signer = signerFromSeed(readSeed(b))
    writeFileSync(join(a, SIG_FILE), JSON.stringify(makeSig(signer, m.id, m.version, hashFiles(a, files)), null, 2) + '\n')
    console.log(`${m.id} ${m.version}에 서명했습니다(파일 ${files.length}개)`)
    showKey(readSeed(b))
    break
  }
  case 'verify': {
    if (!a) fail('플러그인 폴더를 주세요')
    const m = readManifest(a)
    const r = checkSig(a, walk(a), m.id, m.version, (f) => hashFiles(a, f))
    if (r.state === 'signed') console.log(`서명이 맞습니다. 제작자 지문: ${r.fp}\n공개 키: ${r.key}`)
    else if (r.state === 'unsigned') fail('서명이 없습니다')
    else fail(`서명이 맞지 않습니다(${r.reason})`)
    break
  }
  default:
    fail('쓰는 법: keygen <키 파일> | pubkey <키 파일> | sign <폴더> <키 파일> | verify <폴더>')
}
