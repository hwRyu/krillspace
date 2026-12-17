// 일정과 업무를 잇는 태그. 어느 출처(내 일정·플러그인 캘린더)의 일정이든 출처 ID와 일정 ID로 가리키고, 그 일정이 속한 업무 ID들을 둔다.
// 서비스(Google·Outlook)의 일정은 건드리지 않고, 노트 폴더 안 <노트 폴더>/.krillspace/calendar-projects.json에 둔다
// (업무 AI 설정과 같은 자리. 노트 폴더를 옮기거나 다른 기기와 함께 쓰면 따라간다). 제목·장소 같은 일정 내용은 적지 않는다.
// 파일은 밖에서 바뀔 수 있으므로(노트 폴더를 동기화하는 경우) 쓸 때마다 바뀐 때를 보고 다시 읽는다.

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from '../core/store'

/** 태그를 둘 수 있는 일정 수. 넘으면 시작이 가장 이른 것부터 지운다 */
export const MAX_TAGGED = 5000
/** 일정 하나에 붙일 수 있는 업무 수 */
export const MAX_EVENT_PROJECTS = 8
/** 파일 이름(노트 폴더의 .krillspace 안) */
export const TAGS_FILE = 'calendar-projects.json'

export interface EventTagFile {
  v: 1
  /** 열쇠: 출처·일정 ID의 해시 앞 24자 */
  events: Record<string, { source: string; id: string; start?: string; projects: string[] }>
}

export function tagsPath(notesDir: string): string {
  return join(notesDir, '.krillspace', TAGS_FILE)
}

const stamp = (path: string): string => {
  const st = statSync(path)
  return `${st.mtimeMs}:${st.ctimeMs}:${st.size}`
}

const keyOf = (source: string, id: string) => createHash('sha256').update(`${source}\n${id}`).digest('hex').slice(0, 24)
const PROJECT = /^[a-z0-9-]{1,40}$/

export class EventTags {
  // 파일이 바뀌었는지는 바뀐 시각·상태 바뀐 시각·크기로 본다. 윈도우에서는 막 쓴 파일의 바뀐 시각이 그대로일 때가 있다
  private cache: { path: string; mtime: string; data: EventTagFile } | undefined

  /** path: 지금 노트 폴더의 태그 파일(노트 폴더가 없으면 undefined) */
  constructor(private readonly path: () => string | undefined) {}

  private load(): { path: string; data: EventTagFile } | undefined {
    const path = this.path()
    if (!path) return undefined
    let mtime = ''
    try {
      mtime = stamp(path)
    } catch {
      return { path, data: { v: 1, events: {} } }
    }
    if (this.cache?.path === path && this.cache.mtime === mtime) return this.cache
    let data: EventTagFile = { v: 1, events: {} }
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<EventTagFile>
      if (raw?.v === 1 && raw.events && typeof raw.events === 'object') {
        for (const [k, x] of Object.entries(raw.events)) {
          if (!x || typeof x.source !== 'string' || typeof x.id !== 'string' || !Array.isArray(x.projects)) continue
          const projects = x.projects.filter((p): p is string => typeof p === 'string' && PROJECT.test(p)).slice(0, MAX_EVENT_PROJECTS)
          if (projects.length) data.events[k] = { source: x.source, id: x.id, ...(typeof x.start === 'string' ? { start: x.start } : {}), projects }
        }
      }
    } catch {
      // 틀린 파일은 빈 것으로 본다(다음에 쓸 때 고쳐진다)
    }
    this.cache = { path, mtime, data }
    return this.cache
  }

  private save(path: string, data: EventTagFile): void {
    const list = Object.entries(data.events)
    if (list.length > MAX_TAGGED) {
      list.sort(([, a], [, b]) => (a.start ?? '').localeCompare(b.start ?? ''))
      data = { v: 1, events: Object.fromEntries(list.slice(list.length - MAX_TAGGED)) }
    }
    mkdirSync(dirname(path), { recursive: true })
    writeFileAtomic(path, JSON.stringify(data))
    this.cache = { path, mtime: stamp(path), data }
  }

  /** 노트 폴더가 있어 태그를 둘 수 있는가 */
  available(): boolean {
    return !!this.path()
  }

  /** 그 일정이 속한 업무들 */
  of(source: string, id: string): string[] {
    return this.load()?.data.events[keyOf(source, id)]?.projects ?? []
  }

  /** 그 일정에 업무를 붙이거나(on) 뗀다. 바뀐 뒤의 업무들. 노트 폴더가 없으면 undefined */
  set(source: string, id: string, start: string | undefined, project: string, on: boolean): string[] | undefined {
    const got = this.load()
    if (!got) return undefined
    const k = keyOf(source, id)
    const was = got.data.events[k]
    const cur = was?.projects ?? []
    const next = on ? (cur.includes(project) ? cur : [...cur, project].slice(-MAX_EVENT_PROJECTS)) : cur.filter((p) => p !== project)
    if (next.length === cur.length && next.every((p, i) => p === cur[i]) && (!on || was?.start === (start ?? was?.start))) return cur
    const events = { ...got.data.events }
    if (next.length) events[k] = { source, id, ...(start ?? was?.start ? { start: start ?? was!.start } : {}), projects: next }
    else delete events[k]
    this.save(got.path, { v: 1, events })
    return next
  }

  /** 그 일정의 태그를 모두 지운다(일정을 지웠을 때) */
  forget(source: string, id: string): void {
    const got = this.load()
    const k = keyOf(source, id)
    if (!got?.data.events[k]) return
    const events = { ...got.data.events }
    delete events[k]
    this.save(got.path, { v: 1, events })
  }

  /** 태그가 붙은 일정 수(로그·진단용) */
  count(): number {
    return Object.keys(this.load()?.data.events ?? {}).length
  }
}
