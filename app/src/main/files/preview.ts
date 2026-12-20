// 미리보기: 파일 종류를 정하고, 화면이 그릴 수 있게 내용을 건넨다.
// - 이미지, PDF, 동영상, 소리는 Chromium이 직접 그린다. 화면에는 토큰이 든 주소(krillspace-file://<토큰>/…)만 준다.
//   토큰은 메인이 미리보기를 열 때 만들고, 그 파일 하나만 가리킨다. 경로는 화면에 넘기지 않는다.
// - 글자 파일은 메인이 읽어 글자로 건넨다. HTML도 글자로만 보여 주고 실행하지 않는다.
// - 문서(Office, HWP)는 다음 작업에서 종류별 제공자를 붙인다.

import { randomBytes } from 'node:crypto'
import { closeSync, createReadStream, openSync, readSync, statSync } from 'node:fs'
import { extname } from 'node:path'
import type { Readable } from 'node:stream'
import { AppError } from '../../shared/codes'
import type { DocKind, PreviewKind, TextKind } from '../../shared/api'

const MIME: Record<string, [PreviewKind, string]> = {
  png: ['image', 'image/png'],
  jpg: ['image', 'image/jpeg'],
  jpeg: ['image', 'image/jpeg'],
  gif: ['image', 'image/gif'],
  webp: ['image', 'image/webp'],
  bmp: ['image', 'image/bmp'],
  ico: ['image', 'image/x-icon'],
  avif: ['image', 'image/avif'],
  svg: ['image', 'image/svg+xml'],
  pdf: ['pdf', 'application/pdf'],
  mp4: ['video', 'video/mp4'],
  m4v: ['video', 'video/mp4'],
  webm: ['video', 'video/webm'],
  mov: ['video', 'video/quicktime'],
  mp3: ['audio', 'audio/mpeg'],
  m4a: ['audio', 'audio/mp4'],
  wav: ['audio', 'audio/wav'],
  ogg: ['audio', 'audio/ogg'],
  flac: ['audio', 'audio/flac'],
}

/** 문서 뷰어(src/viewer)가 그리는 종류. 옛 형식인 doc, ppt는 그리지 못한다 */
const DOCS: Record<string, [DocKind, string]> = {
  docx: ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  xlsx: ['sheet', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  xlsm: ['sheet', 'application/vnd.ms-excel.sheet.macroEnabled.12'],
  xls: ['sheet', 'application/vnd.ms-excel'],
  pptx: ['pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  hwp: ['hwp', 'application/x-hwp'],
  hwpx: ['hwp', 'application/hwp+zip'],
}

/** 이보다 큰 문서는 앱 안에서 그리지 않는다. 뷰어가 파일 전체를 메모리에 올리기 때문이다 */
export const MAX_DOC_BYTES = 64 * 1024 * 1024

export const docOf = (name: string): DocKind | undefined => DOCS[extOf(name)]?.[0]
/** 글을 뽑을 수 있는 종류(file.text, 내용 검색): 문서 뷰어의 종류와 PDF */
export const textKindOf = (name: string): TextKind | undefined => docOf(name) ?? (extOf(name) === 'pdf' ? 'pdf' : undefined)

const TEXT_EXTS = new Set(
  'txt log csv tsv json jsonl xml yaml yml toml ini conf cfg env properties html htm css js mjs cjs ts tsx jsx py rb java kt c h cpp hpp cs go rs swift php sh zsh bash bat cmd ps1 sql r lua pl tex srt vtt gitignore editorconfig'.split(' '),
)
const OFFICE_EXTS = new Set(['doc', 'docx', 'xls', 'xlsx', 'xlsm', 'ppt', 'pptx'])
const HWP_EXTS = new Set(['hwp', 'hwpx'])

export const extOf = (name: string) => extname(name).slice(1).toLowerCase()

export function kindOf(name: string, isDir = false): PreviewKind {
  if (isDir) return 'folder'
  const ext = extOf(name)
  if (MIME[ext]) return MIME[ext][0]
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (TEXT_EXTS.has(ext)) return 'text'
  if (OFFICE_EXTS.has(ext)) return 'office'
  if (HWP_EXTS.has(ext)) return 'hwp'
  return 'other'
}

export const mimeOf = (name: string): string | undefined => (MIME[extOf(name)] ?? DOCS[extOf(name)])?.[1]

// ---- 글자 파일 ----

export const MAX_TEXT_BYTES = 2 * 1024 * 1024

export interface TextPreview {
  text: string
  /** 앞부분만 읽었는가 */
  truncated: boolean
  encoding: 'utf-8' | 'utf-16le' | 'euc-kr'
}

/** 글자 파일의 앞부분을 읽는다. UTF-8이 아니면 한글 Windows의 옛 인코딩(EUC-KR/CP949)으로 읽어 본다 */
export function readTextPreview(path: string, file: string): TextPreview {
  let buf: Buffer
  let size: number
  try {
    size = statSync(path).size
    buf = Buffer.alloc(Math.min(size, MAX_TEXT_BYTES))
    const fd = openSync(path, 'r')
    try {
      readSync(fd, buf, 0, buf.length, 0)
    } finally {
      closeSync(fd)
    }
  } catch (e) {
    throw new AppError('PREVIEW-0002', { file, sysCode: (e as NodeJS.ErrnoException).code }, e)
  }
  const truncated = size > buf.length
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: clean(new TextDecoder('utf-16le').decode(buf)), truncated, encoding: 'utf-16le' }
  if (buf.subarray(0, 8192).includes(0)) throw new AppError('PREVIEW-0003', { file, ext: extOf(path) })
  try {
    // 앞부분만 읽었으면 끝이 글자 중간일 수 있다. 이어 읽는 방식으로 해석해 끝의 반쪽 글자는 버린다
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf, { stream: truncated })
    return { text: clean(text), truncated, encoding: 'utf-8' }
  } catch {
    // UTF-8이 아니다. 아래에서 EUC-KR로 읽는다
  }
  return { text: clean(new TextDecoder('euc-kr').decode(buf)), truncated, encoding: 'euc-kr' }
}

const clean = (s: string) => s.replace(/^﻿/, '').replace(/\r\n?/g, '\n')

// ---- Chromium이 직접 그리는 파일: 토큰이 든 주소로 건넨다 ----

export const PREVIEW_SCHEME = 'krillspace-file'
const MAX_TOKENS = 256

interface Grant {
  path: string
  mime: string
  /** 문서 뷰어가 fetch로 받아 가는 파일인가 */
  doc: boolean
}

export interface Served {
  status: number
  headers: Record<string, string>
  body: Readable | null
}

export class PreviewServer {
  private readonly grants = new Map<string, Grant>()

  /** 이 파일 하나를 가리키는 주소를 만든다. 종류를 모르는 파일은 주소를 만들지 않는다 */
  grant(path: string, name: string): string | undefined {
    const mime = mimeOf(name)
    if (!mime) return undefined
    // 같은 파일은 같은 주소를 다시 준다(노트의 그림을 그릴 때마다 토큰이 늘어 다른 것을 밀어내지 않게)
    for (const [token, g] of this.grants)
      if (g.path === path && g.mime === mime) {
        this.grants.delete(token)
        this.grants.set(token, g)
        return `${PREVIEW_SCHEME}://${token}/file.${extOf(name)}`
      }
    const token = randomBytes(16).toString('hex')
    this.grants.set(token, { path, mime, doc: docOf(name) !== undefined || mime === 'application/pdf' })
    while (this.grants.size > MAX_TOKENS) this.grants.delete(this.grants.keys().next().value!)
    return `${PREVIEW_SCHEME}://${token}/file.${extOf(name)}`
  }

  /** 미리보기 주소로 온 요청에 답한다. 동영상을 건너뛰며 볼 수 있게 범위 요청을 받는다 */
  serve(url: string, range: string | null): Served {
    let token = ''
    try {
      token = new URL(url).hostname
    } catch {
      token = '' // 주소 형식이 아님. 아래에서 모르는 토큰으로 거절한다
    }
    const g = this.grants.get(token)
    if (!g) throw new AppError('PREVIEW-0001', {})
    let size: number
    try {
      const st = statSync(g.path)
      if (!st.isFile()) throw Object.assign(new Error('not a file'), { code: 'EISDIR' })
      size = st.size
    } catch (e) {
      throw new AppError('PREVIEW-0002', { sysCode: (e as NodeJS.ErrnoException).code }, e)
    }
    const headers: Record<string, string> = {
      'Content-Type': g.mime,
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      // 파일 안의 스크립트가 돌지 않게 한다(SVG 등). PDF는 Chromium의 뷰어가 그리므로 뺀다
      ...(g.mime === 'application/pdf' ? {} : { 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" }),
      // 문서 뷰어는 출처가 없는 격리 프레임이라, 이 머리글이 있어야 바이트를 받을 수 있다. 주소의 토큰이 곧 권한이다
      ...(g.doc ? { 'Access-Control-Allow-Origin': '*' } : {}),
    }
    const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null
    if (m && (m[1] || m[2]) && size > 0) {
      let start = m[1] ? Number(m[1]) : Math.max(size - Number(m[2]), 0)
      let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
      if (start >= size || start > end) return { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` }, body: null }
      start = Math.max(start, 0)
      end = Math.max(end, start)
      return {
        status: 206,
        headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) },
        body: createReadStream(g.path, { start, end }),
      }
    }
    return { status: 200, headers: { ...headers, 'Content-Length': String(size) }, body: size ? createReadStream(g.path) : null }
  }
}
