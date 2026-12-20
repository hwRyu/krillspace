// 앱 브라우저 조작(src/main/web/control.ts): 단계, 사이트 경계, 사람이 넣을 칸, 멈춤, 한 번에 한쪽, 이 작업 동안의 허용.
import { existsSync, mkdtempSync, readdirSync, readFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { EventBus } from '../src/main/core/bus'
import { CommandRegistry } from '../src/main/core/commands'
import { Approvals } from '../src/main/mcp/approvals'
import { allowBrowserUrl, PluginBrowser } from '../src/main/plugins/browser'
import { HALT_MS, IDLE_MS, MAX_STEPS, webStep, WebControl, type WebDriver, type WebKey, type WebWho } from '../src/main/web/control'
import { ACT_SCHEMA, registerWebControl } from '../src/main/web/module'
import type { Located, Look } from '../src/main/web/page'
import { saveShot, shotName } from '../src/main/web/shots'
import type { ApprovalInfo } from '../src/shared/api'
import { BROWSER_CONTROL_PERMISSION, browserOrigins, isWritePermission } from '../src/shared/plugins'
import { makeLogger } from './helpers'

const A = 'https://a.example.com'

class FakeDriver implements WebDriver {
  url: string | undefined = `${A}/list`
  did: string[] = []
  shown: string | null = null
  fields: Record<number, string> = { 2: 'text', 3: 'password', 4: 'file' }
  places: Record<number, Located> = {}
  onClick?: (n: number) => void
  clicks = 0
  stop: (why: 'stop' | 'closed') => void = () => undefined
  current() {
    return this.url
  }
  async open(url: string) {
    this.did.push(`open ${url}`)
    this.url = url
    return true
  }
  async look(): Promise<Look | null> {
    return { title: 'T', text: `at ${this.url}`, more: 0, names: { 1: 'button "저장"', 2: 'input "제목"' } }
  }
  async image() {
    return { mime: 'image/jpeg', data: 'AAAA' }
  }
  shots: unknown[] = []
  async shot(part: { text?: string }) {
    this.shots.push(part)
    return part.text === '없음' ? (false as const) : { png: Buffer.from('png'), width: 20, height: 10 }
  }
  async locate(ref: number): Promise<Located | null> {
    return this.places[ref] ?? { ok: true, x: ref, y: ref, kind: ref === 4 ? 'file' : 'button' }
  }
  async point() {}
  async click(x: number) {
    this.did.push(`click ${x}`)
    this.onClick?.(x)
  }
  async field(ref: number) {
    return this.fields[ref] ?? 'gone'
  }
  async insert(text: string, replace: boolean) {
    this.did.push(`${replace ? 'set' : 'append'} ${text}`)
    return true
  }
  async setValue() {
    return true
  }
  /** 페이지가 만든 고르기 칸의 번호 → 펼쳤을 때 바로 보이는 항목, 글을 쳐야 나오는 항목 */
  lists: Record<number, { now: string[]; typed?: string[]; open?: boolean }> = {}
  async choose(ref: number, option: string) {
    const l = this.lists[ref]
    return l ? (l.open ? ('open' as const) : ('list' as const)) : option === '있음'
  }
  async pick(ref: number, option: string) {
    const l = this.lists[ref]!
    return l.now.includes(option) ? 70 : l.typed?.includes(option) && this.did.at(-1) === `set ${option}` ? 71 : 0
  }
  async key(key: WebKey) {
    this.did.push(`key ${key}`)
  }
  async scroll() {
    return true
  }
  async has(text: string) {
    return text === '있음'
  }
  back() {
    return false
  }
  reload() {}
  /** 잠잠해지기를 기다린 때, 그 바로 앞에 한 것 */
  waited: string[] = []
  async settle() {
    this.waited.push(this.did.at(-1) ?? '')
  }
  control(on: { name: string } | null) {
    this.shown = on?.name ?? null
  }
  onStop(cb: (why: 'stop' | 'closed') => void) {
    this.stop = cb
  }
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'web-control-'))
  const logger = makeLogger(dir)
  const driver = new FakeDriver()
  let now = 1_000_000
  let forgot = 0
  const c = new WebControl({ driver, log: logger.module('web'), forget: () => forgot++, now: () => now })
  return { c, driver, logger, logs: () => readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n'), tick: (ms: number) => (now += ms), forgot: () => forgot }
}
const ai: WebWho = { key: 'thread:1', name: 'AI', log: 'ai', allowed: () => true }

describe('앱 브라우저 조작', () => {
  it('단계를 차례로 하고 바뀐 페이지를 돌려준다. 로그에 주소와 글이 없다', async () => {
    const { c, driver, logs } = setup()
    const r = await c.act(ai, { steps: [{ do: 'type', ref: 2, text: 'secret-text', enter: true }, { do: 'click', ref: 1 }] }, 'a.example.com')
    expect(r).toMatchObject({ done: 2, page: { url: `${A}/list`, text: `at ${A}/list` } })
    expect(r.stopped).toBeUndefined()
    expect(driver.did).toEqual(['click 2', 'set secret-text', 'key Enter', 'click 1'])
    expect(driver.shown).toBe('AI')
    expect(logs()).toContain('web.used')
    expect(logs()).not.toMatch(/secret-text|example\.com/)
  })

  it('못 하는 단계에서 멈추고 까닭을 알린다', async () => {
    const { c, driver } = setup()
    driver.places[5] = { ok: false, reason: 'covered', by: '알림' }
    expect(await c.act(ai, { steps: [{ do: 'click', ref: 1 }, { do: 'click', ref: 5 }, { do: 'click', ref: 1 }] })).toMatchObject({ done: 1, stopped: { step: 2, code: 'WEB-0002', reason: 'covered: 알림' } })
    expect((await c.act(ai, { steps: [{ do: 'choose', ref: 1, option: '없음' }] })).stopped).toMatchObject({ code: 'WEB-0002', reason: 'noOption' })
    expect((await c.act(ai, { steps: [{ do: 'back' }] })).stopped).toMatchObject({ code: 'WEB-0002', reason: 'noHistory' })
    await expect(c.act(ai, { steps: Array.from({ length: MAX_STEPS + 1 }, () => ({ do: 'reload' })) })).rejects.toMatchObject({ code: 'CORE-0002' })
    await expect(c.act(ai, { steps: [{ do: 'eval', code: '1' }] })).rejects.toMatchObject({ code: 'CORE-0002' })
  })

  it('암호와 파일 칸에는 넣지 않는다', async () => {
    const { c, driver } = setup()
    expect((await c.act(ai, { steps: [{ do: 'type', ref: 3, text: 'pw' }] })).stopped).toMatchObject({ code: 'WEB-0006', reason: 'password' })
    expect((await c.act(ai, { steps: [{ do: 'click', ref: 4 }] })).stopped).toMatchObject({ code: 'WEB-0006', reason: 'file' })
    expect(driver.did).toEqual([])
  })

  it('다른 사이트로 옮겨 가면 거기서 멈추고 그 페이지의 글은 주지 않는다', async () => {
    const { c, driver } = setup()
    driver.onClick = () => (driver.url = 'https://b.example.com/in?token=1')
    const r = await c.act(ai, { steps: [{ do: 'click', ref: 1 }, { do: 'click', ref: 1 }] }, 'a.example.com')
    expect(r).toEqual({ done: 1, stopped: { step: 2, code: 'WEB-0003', reason: 'moved' }, page: { url: 'https://b.example.com/in', title: '', text: '' } })
    expect(driver.did).toEqual(['click 1'])
    // 승인받은 때와 지금의 사이트가 다르면 하지 않는다
    await expect(c.act(ai, { steps: [{ do: 'click', ref: 1 }] }, 'a.example.com')).rejects.toMatchObject({ code: 'WEB-0003' })
    await expect(c.view(ai, {}, 'a.example.com')).rejects.toMatchObject({ code: 'WEB-0003' })
    driver.url = undefined
    await expect(c.view(ai, {})).rejects.toMatchObject({ code: 'WEB-0001' })
    expect(() => c.site()).toThrow()
  })

  it('한 번에 한쪽만 쓰고, 쉬면 다른 쪽이 쓴다', async () => {
    const { c, tick } = setup()
    const other = { ...ai, key: 'thread:2' }
    await c.view(ai, {})
    await expect(c.view(other, {})).rejects.toMatchObject({ code: 'WEB-0004' })
    tick(IDLE_MS + 1)
    await c.view(other, {})
  })

  it('멈추면 하던 것이 끊기고 허용을 거둔다. 플러그인은 잠시 쓰지 못한다', async () => {
    const { c, driver, forgot, tick } = setup()
    const plug = { ...ai, key: 'plugin:x', log: 'x' }
    driver.onClick = () => driver.stop('stop')
    await expect(c.act(plug, { steps: [{ do: 'click', ref: 1 }, { do: 'click', ref: 1 }] })).rejects.toMatchObject({ code: 'WEB-0005' })
    expect(driver.did).toEqual(['click 1'])
    expect(driver.shown).toBeNull()
    expect(forgot()).toBe(1)
    await expect(c.view(plug, {})).rejects.toMatchObject({ code: 'WEB-0005' })
    await c.view(ai, {})
    tick(HALT_MS + IDLE_MS + 1)
    await c.view(plug, {})
  })
})

describe('페이지가 만든 고르기 칸(choose)', () => {
  const pick = async (list: { now: string[]; typed?: string[]; open?: boolean }, option: string, field = 'text') => {
    const { c, driver } = setup()
    driver.lists[9] = list
    driver.fields[9] = field
    const r = await c.act(ai, { steps: [{ do: 'choose', ref: 9, option }] })
    return { did: driver.did, stopped: r.stopped }
  }
  it('눌러 펼쳐 그 항목을 누른다. 이미 펼쳐져 있으면 다시 누르지 않는다(닫히므로)', async () => {
    expect(await pick({ now: ['NCR'] }, 'NCR')).toEqual({ did: ['click 9', 'click 70'], stopped: undefined })
    expect(await pick({ now: ['NCR'], open: true }, 'NCR')).toEqual({ did: ['click 70'], stopped: undefined })
  })
  it('펼쳐도 없으면 글을 쳐서 찾는다', async () => {
    expect(await pick({ now: [], typed: ['Maths'] }, 'Maths')).toEqual({ did: ['click 9', 'set Maths', 'click 71'], stopped: undefined })
  })
  it('목록이 펼쳐지는 칸에 글을 치고 Enter를 누를 때는 펼쳐지기를 기다린다(안 그러면 양식이 제출된다)', async () => {
    const { c, driver } = setup()
    driver.fields[9] = 'list'
    driver.lists[9] = { now: [] }
    setTimeout(() => (driver.lists[9]!.open = true), 300)
    const r = c.act(ai, { steps: [{ do: 'type', ref: 9, text: 'Maths', enter: true }] })
    await new Promise((x) => setTimeout(x, 100))
    expect([driver.did, driver.waited]).toEqual([['click 9', 'set Maths'], ['set Maths']])
    await r
    expect(driver.did).toEqual(['click 9', 'set Maths', 'key Enter'])
  })
  it('없는 항목이면 친 글을 지우고 noOption으로 멈춘다. 암호 칸 등에는 치지 않는다', async () => {
    expect(await pick({ now: ['NCR'] }, '없는 것')).toEqual({ did: ['click 9', 'set 없는 것', 'set '], stopped: { step: 1, code: 'WEB-0002', reason: 'noOption' } })
    expect(await pick({ now: ['NCR'] }, '없는 것', 'card')).toEqual({ did: ['click 9'], stopped: { step: 1, code: 'WEB-0002', reason: 'noOption' } })
  })
})

describe('앱 브라우저 조작의 승인', () => {
  it('AI에게 보이는 web_act의 줄인 인자 모양은 검사하는 모양의 단계와 칸을 빠짐없이 담는다', () => {
    const item = ACT_SCHEMA.properties.steps.items
    const fields = new Set(webStep.options.flatMap((o) => Object.keys(o.shape)))
    expect(new Set(Object.keys(item.properties))).toEqual(fields)
    expect(item.properties.do.enum).toEqual(['click', 'type', 'choose', 'key', 'scroll', 'wait', 'back', 'reload'])
    expect(JSON.stringify(ACT_SCHEMA).length).toBeLessThan(700)
  })

  const make = () => {
    const s = setup()
    const bus = new EventBus()
    const infos: ApprovalInfo[] = []
    bus.on('ai.approval', (e) => void infos.push(e.request))
    const approvals = new Approvals({ bus, log: s.logger.module('mcp'), hasWindow: () => true, sessionOf: (id) => `t:${id}` })
    const commands = new CommandRegistry(s.logger)
    const folder = mkdtempSync(join(tmpdir(), 'web-shot-'))
    const shown: unknown[] = []
    commands.register({ id: 'ui.show', title: 'Show', module: 'ui', readOnly: true, args: z.object({ file: z.string(), title: z.string().max(120).optional() }), run: async (a) => void shown.push(a) })
    registerWebControl(commands, { control: s.c, session: (id) => `t:${id}`, folder: () => folder })
    let n = 0
    const run = (id: string, args: unknown, term = '1', alwaysAsk = false) => {
      const opId = `op${++n}`
      return commands.execute(id, args, {
        opId,
        source: 'ai',
        term,
        confirm: async (_a, def) => void (await approvals.request({ opId, term, command: def.id, title: def.title, origin: def.origin, fields: def.fields ?? [], ...(def.scope ? { scope: def.scope } : {}), ...(alwaysAsk ? { alwaysAsk } : {}) } as never)),
      })
    }
    const until = async (count: number) => {
      for (let i = 0; i < 100 && infos.length < count; i++) await new Promise((r) => setTimeout(r, 5))
      expect(infos.length).toBe(count)
      return infos[count - 1]!
    }
    return { ...s, approvals, run, until, infos, folder, shown }
  }

  it('사이트와 할 일을 사람이 읽을 말로 보이고, 이 작업 동안 허용하면 같은 작업의 같은 사이트는 묻지 않는다', async () => {
    const { approvals, run, until, infos, driver } = make()
    const first = run('web.view', {})
    const a = await until(1)
    expect(a).toMatchObject({ scope: 'a.example.com', canRemember: false })
    approvals.answer(a.id, true, false, undefined, true)
    await first
    await run('web.act', { steps: [{ do: 'click', ref: 1 }] })
    expect(infos.length).toBe(1)
    // 다른 작업은 묻는다
    const other = run('web.act', { steps: [{ do: 'click', ref: 1 }, { do: 'type', ref: 2, text: '회의' }] }, '2')
    const b = await until(2)
    expect(b.fields.at(-1)!.value).toMatch(/^1\. \S+ \S*"저장"\n2\. /)
    expect(b.fields.at(-1)!.value).not.toContain('button')
    expect(JSON.stringify(b.fields)).toContain('회의')
    approvals.answer(b.id, false)
    await expect(other).rejects.toBeTruthy()
    // 다른 사이트는 묻는다
    const site = run('web.view', { url: 'https://b.example.com/' })
    const c = await until(3)
    expect(c.scope).toBe('b.example.com')
    approvals.answer(c.id, true)
    await site
    // 남이 쓴 글로 도는 예약 실행(늘 묻기)은 이 작업 동안 허용을 고를 수 없다
    driver.url = `${A}/list`
    const guarded = run('web.act', { steps: [{ do: 'click', ref: 1 }] }, '1', true)
    const d = await until(4)
    expect(d.scope).toBeUndefined()
    approvals.answer(d.id, false)
    await expect(guarded).rejects.toBeTruthy()
    // 멈추면 다시 묻는다
    approvals.forget('web:')
    const again = run('web.view', {})
    approvals.answer((await until(5)).id, true)
    await again
  })

  it('승인을 기다리는 사이 페이지가 다른 사이트로 갔으면 하지 않는다', async () => {
    const { approvals, run, until, driver } = make()
    const p = run('web.act', { steps: [{ do: 'click', ref: 1 }] })
    const a = await until(1)
    driver.url = 'https://evil.example.net/'
    approvals.answer(a.id, true)
    await expect(p).rejects.toMatchObject({ code: 'WEB-0003' })
    expect(driver.did).toEqual([])
  })

  it('찍은 그림은 작업 폴더의 screenshots에 저장하고 사용자에게 보여 준다. 같은 사이트를 허용했으면 묻지 않는다', async () => {
    const { approvals, run, until, infos, folder, shown, driver, logs } = make()
    const first = run('web.shot', { text: '요금표' })
    const a = await until(1)
    expect(a.scope).toBe('a.example.com')
    expect(a.fields.at(-1)!.value).toContain('요금표')
    expect(a.fields.at(-1)!.value).toContain('screenshots')
    approvals.answer(a.id, true, false, undefined, true)
    const said = ((await first) as { text: string }).text
    const [file] = readdirSync(join(folder, 'screenshots'))
    expect(file).toMatch(/^a\.example\.com-\d{8}-\d{6}\.png$/)
    expect(said).toContain(file)
    expect(said).toContain('20x10')
    expect(shown).toEqual([{ file: expect.stringContaining(file!), title: 'T' }])
    await run('web.shot', { full: true })
    expect(infos).toHaveLength(1)
    expect(readdirSync(join(folder, 'screenshots'))).toHaveLength(2)
    expect(driver.shots).toEqual([{ text: '요금표' }, { full: true }])
    await expect(run('web.shot', { text: '없음' })).rejects.toMatchObject({ code: 'WEB-0002' })
    await expect(run('web.shot', { full: true, text: 'x' })).rejects.toBeTruthy()
    expect(logs()).not.toMatch(/요금표|\.png/)
  })

  it('있던 그림을 덮어쓰지 않고, 작업 폴더 밖을 가리키는 screenshots에는 쓰지 않는다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'web-shot-'))
    const at = new Date(2026, 11, 20, 9, 5, 7)
    expect(shotName('Desk.example.com:8080', at)).toBe('desk.example.com-8080-20261220-090507')
    expect((await saveShot(dir, 'a.com', Buffer.from('1'), at)).file).toBe('screenshots/a.com-20261220-090507.png')
    expect((await saveShot(dir, 'a.com', Buffer.from('2'), at)).file).toBe('screenshots/a.com-20261220-090507-2.png')
    expect(readFileSync(join(dir, 'screenshots/a.com-20261220-090507.png'), 'utf8')).toBe('1')
    const out = mkdtempSync(join(tmpdir(), 'web-shot-out-'))
    const linked = mkdtempSync(join(tmpdir(), 'web-shot-'))
    symlinkSync(out, join(linked, 'screenshots'), 'junction')
    await expect(saveShot(linked, 'a.com', Buffer.from('1'), at)).rejects.toMatchObject({ code: 'WEB-0008' })
    expect(readdirSync(out)).toEqual([])
    await expect(saveShot(join(dir, 'none'), 'a.com', Buffer.from('1'), at)).rejects.toMatchObject({ code: 'WEB-0008' })
  })
})

describe('플러그인의 앱 브라우저 조작(spec 12)', () => {
  it('browser-control:은 쓰기 권한이고, 밝힌 출처만 만진다', async () => {
    expect(BROWSER_CONTROL_PERMISSION.test('browser-control:https://a.example.com')).toBe(true)
    expect(BROWSER_CONTROL_PERMISSION.test('browser-control:https://*.example.com')).toBe(true)
    expect(BROWSER_CONTROL_PERMISSION.test('browser-control:https://*.com')).toBe(false)
    expect(BROWSER_CONTROL_PERMISSION.test('browser-control:http://a.example.com')).toBe(false)
    expect(isWritePermission('browser-control:https://a.example.com')).toBe(true)
    expect(browserOrigins(['browser:https://a.example.com', 'browser-control:https://a.example.com', 'net:https://c.example.com'])).toEqual([A])
    // 읽기 권한만으로는 조작하지 못한다
    expect(allowBrowserUrl(`${A}/x`, [`browser:${A}`], false, true)).toBe(false)
    expect(allowBrowserUrl(`${A}/x`, [`browser-control:${A}`])).toBe(true)
    const { c, driver, logger } = setup()
    const web = new PluginBrowser({ log: logger.module('plugin'), loader: {} as never, confirm: async () => true, control: c })
    const p = { id: 'x', name: 'X', granted: [`browser-control:${A}`] }
    expect(await web.drive(p, 'view', { url: `${A}/new` })).toMatchObject({ url: `${A}/new` })
    expect(await web.drive(p, 'act', { steps: [{ do: 'click', ref: 1 }] })).toMatchObject({ done: 1 })
    await expect(web.drive(p, 'view', { url: 'https://b.example.com/' })).rejects.toMatchObject({ code: 'WEB-0003' })
    driver.url = 'https://b.example.com/'
    await expect(web.drive(p, 'view', {})).rejects.toMatchObject({ code: 'WEB-0003' })
    await expect(web.drive({ ...p, granted: [`browser:${A}`] }, 'view', {})).rejects.toMatchObject({ code: 'PLUGIN-0016' })
  })

  it('찍은 그림을 받거나(기본), saveTo로 업무의 작업 폴더에 저장한다(spec 13)', async () => {
    const { c, driver, logger } = setup()
    const dir = mkdtempSync(join(tmpdir(), 'web-shot-'))
    const web = new PluginBrowser({ log: logger.module('plugin'), loader: {} as never, confirm: async () => true, control: c, workDir: (project, plugin) => (project === 'w1' && plugin === 'x' ? dir : undefined) })
    const p = { id: 'x', name: 'X', granted: [`browser-control:${A}`] }
    expect(await web.drive(p, 'shot', {})).toEqual({ url: `${A}/list`, title: 'T', width: 20, height: 10, image: { mime: 'image/png', data: Buffer.from('png').toString('base64') } })
    const saved = (await web.drive(p, 'shot', { selector: 'table', saveTo: 'w1' })) as { file: string }
    expect(saved).not.toHaveProperty('image')
    expect(existsSync(join(dir, saved.file))).toBe(true)
    expect(driver.shots).toEqual([{}, { selector: 'table' }])
    await expect(web.drive(p, 'shot', { saveTo: 'w2' })).rejects.toMatchObject({ code: 'PLUGIN-0052' })
    await expect(web.drive(p, 'shot', { saveTo: '../x' })).rejects.toMatchObject({ code: 'CORE-0002' })
    await expect(web.drive(p, 'shot', { url: 'https://b.example.com/' })).rejects.toMatchObject({ code: 'WEB-0003' })
    expect(driver.shots).toHaveLength(2)
  })
})
