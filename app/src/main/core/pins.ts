// 고정: 사용자가 자주 쓰는 파일·노트·공유 노트·채널을 목록 맨 위에 둔다.
// 이 기기의 앱 데이터 폴더 pins.json에만 있고 동기화하지 않는다(채널 섹션처럼 사람마다, 기기마다 다르다).
// 링크(krillspace://종류/ID)만 담는다. 이름은 화면이 link.resolve로 그때그때 읽는다.

import { z } from 'zod'
import { AppError } from '../../shared/codes'
import type { CommandRegistry } from './commands'
import { parseLink } from './links'
import type { ModuleLogger } from './log'
import type { JsonFile } from './store'

export const MAX_PINS = 200
/** 고정할 수 있는 링크 종류 */
export const PIN_TYPES = ['file', 'note', 'wsnote', 'channel'] as const

export interface PinFile {
  v: 1
  /** 고정한 순서(앞이 먼저 고정한 것) */
  links: string[]
}

export interface PinDeps {
  file: JsonFile<PinFile>
  log: ModuleLogger
  changed(): void
}

export function registerPins(commands: CommandRegistry, d: PinDeps): void {
  let data: PinFile | undefined
  const load = (): PinFile => {
    if (data) return data
    const r = d.file.read()
    // 손으로 고쳤을 수 있다: 모양이 맞고 아는 종류인 링크만 남긴다
    const links = Array.isArray(r?.links) ? r.links.filter((l): l is string => typeof l === 'string' && kindOk(l)) : []
    data = { v: 1, links: [...new Set(links)].slice(0, MAX_PINS) }
    return data
  }

  commands.register({
    id: 'pin.list',
    title: 'List pinned items',
    module: 'pin',
    readOnly: true,
    uiOnly: true,
    quiet: true,
    args: z.object({}),
    run: () => load().links,
  })
  commands.register({
    id: 'pin.set',
    title: 'Pin or unpin',
    module: 'pin',
    readOnly: false,
    uiOnly: true,
    args: z.object({ link: z.string().max(300), on: z.boolean() }),
    run: (a, ctx) => {
      if (!kindOk(a.link)) throw new AppError('CORE-0017', { reason: 'kind' })
      const cur = load()
      const has = cur.links.includes(a.link)
      if (a.on === has) return cur.links
      if (a.on && cur.links.length >= MAX_PINS) throw new AppError('CORE-0017', { reason: 'count', max: MAX_PINS })
      const links = a.on ? [...cur.links, a.link] : cur.links.filter((l) => l !== a.link)
      d.file.write({ v: 1, links })
      data = { v: 1, links }
      d.log.info('pin.changed', { kind: parseLink(a.link).type, on: a.on, count: links.length, opId: ctx.opId })
      d.changed()
      return links
    },
  })
}

function kindOk(link: string): boolean {
  try {
    return (PIN_TYPES as readonly string[]).includes(parseLink(link).type)
  } catch {
    return false // 모양이 틀린 링크는 고정하지 않는다(부르는 쪽이 CORE-0017을 받음)
  }
}
