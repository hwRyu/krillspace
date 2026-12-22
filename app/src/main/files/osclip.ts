// 운영 체제 클립보드의 "파일 목록": 파일 탭에서 복사한 것을 Finder·탐색기에 붙여 넣고, 거기서 복사한 것을 파일 탭에 붙여 넣는다.
// - macOS: NSFilenamesPboardType(경로들을 담은 plist). 읽을 때는 public.file-url(파일 하나)도 본다
// - Windows: Electron이 CF_HDROP을 다루지 못하므로 PowerShell의 Set-Clipboard -LiteralPath / Get-Clipboard -Format FileDropList를 쓴다.
//   경로는 명령 글에 넣지 않고 환경 변수(JSON)로 넘긴다(따옴표·특수 글자로 명령이 바뀌지 않게)
// - 그 밖(리눅스): text/uri-list
// 경로는 앱이 가진 파일 ID에서 얻은 것만 쓰고, 읽은 경로는 있는 것만 돌려준다(복사할지는 부르는 쪽이 정한다).
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Electron clipboard 중 쓰는 것만(시험에서 바꿔 끼운다) */
export interface ClipLike {
  writeBuffer(format: string, buffer: Buffer): void
  readBuffer(format: string): Buffer
  read(format: string): string
}

/** 한 번에 넘길 경로 수(PowerShell 환경 변수는 32K 글자까지) */
export const OS_CLIP_MAX = 300

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const xmlUnescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

/** macOS의 경로 목록(plist) */
export function plistOf(paths: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<array>\n${paths.map((p) => `\t<string>${xmlEscape(p)}</string>`).join('\n')}\n</array>\n</plist>\n`
}
export function pathsOfPlist(xml: string): string[] {
  return [...xml.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => xmlUnescape(m[1]))
}
/** text/uri-list: 줄마다 file:// 주소(# 줄은 설명) */
export function pathsOfUriList(text: string): string[] {
  const out: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const v = line.trim()
    if (!v || v.startsWith('#') || !v.startsWith('file://')) continue
    try {
      out.push(fileURLToPath(v))
    } catch {
      // 다른 컴퓨터의 file:// 주소 같은 것은 건너뛴다
    }
  }
  return out
}

function powershell(): string {
  const root = process.env['SystemRoot'] || 'C:\\Windows'
  const p = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return existsSync(p) ? p : 'powershell.exe'
}
function runPs(script: string, env: Record<string, string> = {}): Promise<string> {
  // -EncodedCommand: 스크립트를 UTF-16LE base64로(따옴표 걱정 없이)
  const encoded = Buffer.from(`[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n${script}`, 'utf16le').toString('base64')
  return new Promise((resolve, reject) =>
    execFile(powershell(), ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded], { env: { ...process.env, ...env }, timeout: 15_000, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
  )
}

export class OsClipboard {
  constructor(
    private readonly clip: ClipLike,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  /** 파일들을 클립보드에 둔다(다른 프로그램에서 붙여 넣을 수 있게) */
  async write(paths: string[]): Promise<void> {
    const list = paths.slice(0, OS_CLIP_MAX)
    if (!list.length) return
    if (this.platform === 'darwin') return this.clip.writeBuffer('NSFilenamesPboardType', Buffer.from(plistOf(list), 'utf8'))
    if (this.platform === 'win32') {
      await runPs('$p = $env:KRILLSPACE_CLIP_PATHS | ConvertFrom-Json\nSet-Clipboard -LiteralPath $p', { KRILLSPACE_CLIP_PATHS: JSON.stringify(list) })
      return
    }
    this.clip.writeBuffer('text/uri-list', Buffer.from(list.map((p) => pathToFileURL(p).href).join('\r\n') + '\r\n', 'utf8'))
  }

  /** 클립보드에 있는 파일들(없으면 빈 목록). 지금 있는 것만 */
  async read(): Promise<string[]> {
    let paths: string[] = []
    if (this.platform === 'darwin') {
      const xml = this.clip.read('NSFilenamesPboardType')
      paths = xml ? pathsOfPlist(xml) : []
      if (!paths.length) {
        const url = this.clip.read('public.file-url')
        if (url) paths = pathsOfUriList(url)
      }
    } else if (this.platform === 'win32') {
      const out = await runPs('Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }')
      paths = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    } else {
      paths = pathsOfUriList(this.clip.readBuffer('text/uri-list').toString('utf8'))
    }
    return [...new Set(paths)].slice(0, OS_CLIP_MAX).filter((p) => existsSync(p))
  }
}
