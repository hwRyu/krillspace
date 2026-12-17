// 파일 검색어. OS마다 검색 도구의 문법이 다르므로 공통 부분(이름, 경로, 확장자)만 쓴다.
//   보고서 2026        이름에 두 낱말이 모두 들어간 것
//   "주간 보고"        공백이 든 낱말
//   ext:pdf;docx       확장자(.pdf 처럼 써도 된다)
//   path:프로젝트      경로에 들어간 글자
//   type:doc           종류(doc 문서, image 그림, media 영상·소리, zip 압축, code 코드). folder: 폴더만, file: 파일만
//   dm:today           고친 날(today, yesterday, 7days, 30days, thisweek, thismonth, thisyear, 2026, 2026-12-01, >2026-11-01, 2026-11-01..2026-11-30)
//   size:>10mb         크기(>, <, 1mb..10mb, 단위 b·kb·mb·gb)

export interface FileQuery {
  /** 이름에 모두 들어가야 하는 낱말(소문자, NFC) */
  terms: string[]
  /** 확장자(점 없이, 소문자). 하나라도 맞으면 된다 */
  exts: string[]
  /** 경로에 모두 들어가야 하는 글자(소문자, NFC) */
  paths: string[]
  /** 폴더만 또는 파일만 */
  only?: 'folder' | 'file'
  /** 맞을 수 없는 조건(ext:txt type:image처럼 겹치는 것이 없음) */
  never?: true
  /** 고친 시각의 범위(ms, 이상·미만) */
  after?: number
  before?: number
  /** 크기 범위(바이트, 이상·이하) */
  minSize?: number
  maxSize?: number
  /** 이 폴더(전체 경로) 안에서만. 파일 탭에서 고른 폴더 하나로 좁힐 때 */
  under?: string
}

/** type: 묶음. 찾기 창의 종류 단추와 같다 */
export const TYPE_EXTS: Record<string, string[]> = {
  doc: ['pdf', 'doc', 'docx', 'hwp', 'hwpx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'rtf', 'odt', 'ods', 'odp', 'csv', 'key', 'pages', 'numbers'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'heic', 'svg', 'tif', 'tiff', 'ico'],
  media: ['mp4', 'mov', 'avi', 'mkv', 'wmv', 'webm', 'm4v', 'mp3', 'wav', 'm4a', 'flac', 'aac', 'ogg'],
  zip: ['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'alz', 'egg'],
  code: ['js', 'ts', 'tsx', 'jsx', 'py', 'java', 'kt', 'go', 'rs', 'c', 'cpp', 'h', 'cs', 'rb', 'php', 'swift', 'sql', 'json', 'yaml', 'yml', 'xml', 'html', 'css', 'sh'],
}
const TYPE_ALIAS: Record<string, string> = { docs: 'doc', document: 'doc', documents: 'doc', img: 'image', images: 'image', picture: 'image', video: 'media', audio: 'media', music: 'media', archive: 'zip', compressed: 'zip' }

const DAY = 86_400_000
const startOfDay = (t: number) => {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** 날짜 하나 → [시작, 끝). 2026, 2026-12, 2026-12-01 */
function dateSpan(v: string): [number, number] | undefined {
  const m = /^(\d{4})(?:[-./](\d{1,2})(?:[-./](\d{1,2}))?)?$/.exec(v)
  if (!m) return undefined
  const y = Number(m[1])
  if (m[3]) {
    const a = new Date(y, Number(m[2]) - 1, Number(m[3])).getTime()
    return [a, a + DAY]
  }
  if (m[2]) return [new Date(y, Number(m[2]) - 1, 1).getTime(), new Date(y, Number(m[2]), 1).getTime()]
  return [new Date(y, 0, 1).getTime(), new Date(y + 1, 0, 1).getTime()]
}

/** dm: 값 → [이상, 미만). 모르는 값이면 undefined */
export function parseDate(v: string, now = Date.now()): [number | undefined, number | undefined] | undefined {
  const today = startOfDay(now)
  const n = /^(\d{1,4})(days?|weeks?|months?|d|w)$/.exec(v)
  if (n) {
    const k = Number(n[1])
    const unit = n[2].startsWith('w') ? 7 : n[2].startsWith('m') ? 30 : 1
    return [now - k * unit * DAY, undefined]
  }
  if (v === 'today') return [today, undefined]
  if (v === 'yesterday') return [today - DAY, today]
  if (v === 'thisweek' || v === 'week') {
    const d = new Date(today)
    return [today - ((d.getDay() + 6) % 7) * DAY, undefined]
  }
  if (v === 'thismonth' || v === 'month') {
    const d = new Date(today)
    return [new Date(d.getFullYear(), d.getMonth(), 1).getTime(), undefined]
  }
  if (v === 'thisyear' || v === 'year') return [new Date(new Date(today).getFullYear(), 0, 1).getTime(), undefined]
  const range = /^(.+)\.\.(.+)$/.exec(v)
  if (range) {
    const a = dateSpan(range[1])
    const b = dateSpan(range[2])
    return a && b ? [a[0], b[1]] : undefined
  }
  const cmp = /^(>=?|<=?)(.+)$/.exec(v)
  if (cmp) {
    const s = dateSpan(cmp[2])
    if (!s) return undefined
    if (cmp[1] === '>') return [s[1], undefined]
    if (cmp[1] === '>=') return [s[0], undefined]
    if (cmp[1] === '<') return [undefined, s[0]]
    return [undefined, s[1]]
  }
  return dateSpan(v)
}

const UNITS: Record<string, number> = { b: 1, k: 1024, kb: 1024, m: 1024 ** 2, mb: 1024 ** 2, g: 1024 ** 3, gb: 1024 ** 3, t: 1024 ** 4, tb: 1024 ** 4 }
function bytes(v: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)\s*([kmgt]?b?)$/.exec(v)
  return m ? Math.round(Number(m[1]) * (UNITS[m[2] || 'b'] ?? 1)) : undefined
}

/** size: 값 → [이상, 이하] */
export function parseSize(v: string): [number | undefined, number | undefined] | undefined {
  const range = /^(.+)\.\.(.+)$/.exec(v)
  if (range) {
    const a = bytes(range[1])
    const b = bytes(range[2])
    return a !== undefined && b !== undefined ? [a, b] : undefined
  }
  const cmp = /^(>=?|<=?)(.+)$/.exec(v)
  const b = bytes(cmp ? cmp[2] : v)
  if (b === undefined) return undefined
  if (!cmp) return [b, b]
  return cmp[1].startsWith('>') ? [cmp[1] === '>' ? b + 1 : b, undefined] : [undefined, cmp[1] === '<' ? b - 1 : b]
}

const MAX_PARTS = 12

export function parseFileQuery(text: string, now = Date.now()): FileQuery {
  const q: FileQuery = { terms: [], exts: [], paths: [] }
  /** type:으로 받은 확장자. ext:와 함께 쓰면 둘 다 맞는 것만 */
  let typed: string[] | undefined
  const parts = [...text.normalize('NFC').matchAll(/(\w+:)?"([^"]*)"|(\S+)/g)].slice(0, MAX_PARTS)
  for (const m of parts) {
    const quoted = m[2] !== undefined
    let key = quoted ? (m[1] ?? '').slice(0, -1).toLowerCase() : ''
    let value = quoted ? m[2] : m[3]
    if (!quoted) {
      const k = /^(ext|path|type|dm|datemodified|size|folder|file):(.*)$/i.exec(value)
      if (k) {
        key = k[1].toLowerCase()
        value = k[2]
      }
    }
    value = value.replace(/"/g, '').trim().toLowerCase()
    if (key === 'folder' || key === 'file') {
      q.only = key
      if (!value) continue
      key = ''
    }
    if (!value) continue
    if (key === 'type') {
      const ty = TYPE_ALIAS[value] ?? value
      if (ty === 'folder') q.only = 'folder'
      else if (TYPE_EXTS[ty]) typed = [...(typed ?? []), ...TYPE_EXTS[ty]]
      continue
    }
    if (key === 'dm' || key === 'datemodified') {
      const r = parseDate(value, now)
      if (r) [q.after, q.before] = r
      continue
    }
    if (key === 'size') {
      const r = parseSize(value)
      if (r) [q.minSize, q.maxSize] = r
      continue
    }
    if (key === 'ext') q.exts.push(...value.split(/[;,]/).map(cleanExt).filter(Boolean))
    else if (key === 'path') q.paths.push(value)
    else if (!quoted && /^\.[a-z0-9]{1,10}$/.test(value)) q.exts.push(value.slice(1))
    else q.terms.push(value)
  }
  if (typed) {
    if (!q.exts.length) q.exts = typed
    else {
      q.exts = q.exts.filter((e) => typed!.includes(e))
      if (!q.exts.length) q.never = true
    }
  }
  q.exts = [...new Set(q.exts)]
  return q
}

const cleanExt = (e: string) => e.trim().replace(/^\./, '').replace(/[^a-z0-9_+-]/g, '')

/** 날짜·크기·종류 조건이 있는가(이름으로만 찾을 때보다 결과를 넉넉히 받아 거른다) */
export function hasMetaFilter(q: FileQuery): boolean {
  return q.only !== undefined || q.after !== undefined || q.before !== undefined || q.minSize !== undefined || q.maxSize !== undefined
}

/** 크기·날짜·종류 조건에 맞는가 */
export function matchesMeta(q: FileQuery, f: { size: number; mtime: number; isDir: boolean }): boolean {
  if (q.only === 'folder' && !f.isDir) return false
  if (q.only === 'file' && f.isDir) return false
  if (q.after !== undefined && f.mtime < q.after) return false
  if (q.before !== undefined && f.mtime >= q.before) return false
  if (q.minSize !== undefined && (f.isDir || f.size < q.minSize)) return false
  if (q.maxSize !== undefined && (f.isDir || f.size > q.maxSize)) return false
  return true
}

export function isEmptyQuery(q: FileQuery): boolean {
  return q.terms.length === 0 && q.exts.length === 0 && q.paths.length === 0 && !q.under
}

/** 폴더 dir이 under 안(같거나 그 아래)인가. 구분자와 유니코드 모양은 따지지 않는다 */
export function isUnder(dir: string, under: string): boolean {
  const norm = (s: string) => s.normalize('NFC').replace(/\\/g, '/').replace(/\/+$/, '')
  const d = norm(dir)
  const u = norm(under)
  return d === u || d.startsWith(u + '/')
}

/** 경로 하나가 검색어에 맞는가. 검색 도구가 느슨하게 돌려준 결과를 한 번 더 거른다. */
export function matchesQuery(q: FileQuery, name: string, dir: string): boolean {
  const n = name.normalize('NFC').toLowerCase()
  if (!q.terms.every((t) => n.includes(t))) return false
  if (q.exts.length && !q.exts.some((e) => n.endsWith('.' + e))) return false
  if (q.under && !isUnder(dir, q.under)) return false
  if (q.paths.length) {
    const full = (dir + '/' + name).normalize('NFC').toLowerCase().replace(/\\/g, '/')
    if (!q.paths.every((p) => full.includes(p.replace(/\\/g, '/')))) return false
  }
  return true
}

/** 이름이 검색어에 얼마나 잘 맞는가(클수록 위). 같으면 최근에 고친 것이 위다. */
export function scoreName(q: FileQuery, name: string): number {
  const n = name.normalize('NFC').toLowerCase()
  const stem = n.replace(/\.[^.]+$/, '')
  const joined = q.terms.join(' ')
  if (!joined) return 10
  if (stem === joined || n === joined) return 100
  if (n.startsWith(joined)) return 80
  if (n.includes(joined)) return 60
  return 40
}
