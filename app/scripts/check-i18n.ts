// 화면 글이 영어 소스 + 사전(locales)으로 되어 있는지 본다: 소스에 남은 한글 문구를 찾아 알린다.
// 주석, AI에게 주는 설명(help:), 개발자용 오류 설명(codes.ts의 meaning·when·check), 사전 파일은 보지 않는다.
// 한글이 남아야 하는 줄(예: 한국어 조사를 다루는 규칙)은 줄 끝에 // i18n-ok 를 붙인다.
// 사용: npx tsx scripts/check-i18n.ts [폴더나 파일 ...]   (없으면 src 전체와 plugins-src)
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const HANGUL = /[가-힣ㄱ-ㆎ]/
const targets = process.argv.slice(2).length ? process.argv.slice(2) : ['src', 'plugins-src']

function walk(p: string): string[] {
  if (statSync(p).isFile()) return [p]
  return readdirSync(p).flatMap((f) => walk(join(p, f)))
}

/** 줄의 주석을 지운다(문자열 안의 // 는 남김) */
function stripComments(src: string): string[] {
  let out = ''
  let i = 0
  let q: string | null = null
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (q) {
      out += c
      if (c === '\\') {
        out += n ?? ''
        i += 2
        continue
      }
      if (c === q) q = null
      i++
      continue
    }
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2)
      const body = src.slice(i, end < 0 ? src.length : end + 2)
      out += body.replace(/[^\n]/g, ' ')
      i = end < 0 ? src.length : end + 2
      continue
    }
    if (c === '"' || c === "'" || c === '`') q = c
    out += c
    i++
  }
  return out.split('\n')
}

let found = 0
for (const t of targets) {
  for (const file of walk(t)) {
    if (!/\.(tsx?|js|html|json)$/.test(file)) continue
    // 사전 파일(앱의 locales, 플러그인의 i18n.js)은 한국어가 있어야 한다
    if (file.includes(join('shared', 'locales')) || file.endsWith('i18n.ts') || file.endsWith('i18n.js')) continue
    const raw = readFileSync(file, 'utf8').split('\n')
    const lines = /\.(tsx?|js)$/.test(file) ? stripComments(raw.join('\n')) : raw
    const isCodes = file.endsWith(join('shared', 'codes.ts'))
    lines.forEach((line, i) => {
      if (!HANGUL.test(line)) return
      if (raw[i]?.includes('i18n-ok')) return
      // 정규식 속 따옴표 때문에 주석을 코드로 잘못 읽는 일을 막는다: 원래 줄에서 주석 부분을 빼고 다시 본다
      const code = (raw[i] ?? '').trim()
      if (/^(\/\/|\/\*|\*)/.test(code) || !HANGUL.test(code.split(/\s\/\/\s/)[0])) return
      if (/^\s*<!--/.test(line)) return
      if (/^\s*(help|description)\s*:/.test(line) || /"help"\s*:/.test(line) || /"description"\s*:/.test(line)) return
      if (isCodes && /^\s*(meaning|when|check)\s*:/.test(line)) return
      found++
      console.log(`${file}:${i + 1}: ${line.trim().slice(0, 140)}`)
    })
  }
}
console.log(found ? `\n남은 한글 화면 글: ${found}줄` : '남은 한글 화면 글 없음')
process.exitCode = found ? 1 : 0
