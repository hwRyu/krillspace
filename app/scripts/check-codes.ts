// 소스에 쓰인 오류 코드가 모두 목록(src/shared/codes.ts)에 있는지 검사한다. 없으면 실패하고 빌드가 멈춘다.
// 목록에 있는데 어디서도 쓰지 않는 코드와, 그 코드를 일으키는 테스트가 없는 코드도 알려 준다.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { CODES } from '../src/shared/codes'

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : []
  })
}

const CODE = /['"`]([A-Z]+-\d{4})['"`]/g
const known = new Set(Object.keys(CODES))
const used = new Set<string>()
const unknown: string[] = []
for (const file of walk('src')) {
  if (file.endsWith(join('shared', 'codes.ts'))) continue
  for (const m of readFileSync(file, 'utf8').matchAll(CODE)) {
    used.add(m[1])
    if (!known.has(m[1])) unknown.push(`${file}: ${m[1]}`)
  }
}
const tested = new Set<string>()
for (const file of walk('test')) for (const m of readFileSync(file, 'utf8').matchAll(CODE)) tested.add(m[1])

if (unknown.length) {
  console.error('목록에 없는 오류 코드:\n  ' + unknown.join('\n  '))
  process.exit(1)
}
const unused = [...known].filter((c) => !used.has(c))
const untested = [...known].filter((c) => !tested.has(c))
console.log(`오류 코드 ${known.size}개, 소스에 쓰인 코드는 모두 목록에 있음`)
if (unused.length) console.log(`쓰이지 않는 코드: ${unused.join(', ')}`)
if (untested.length) console.log(`테스트가 없는 코드: ${untested.join(', ')}`)
