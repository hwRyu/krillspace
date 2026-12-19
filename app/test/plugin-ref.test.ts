// 플러그인 개발 문서의 명령 부록 만들기(scripts/plugin-ref.ts): 인자 형식 글, 이름 바꾸기, 문서에 넣기
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { applyRef, builtinTools, pluginNames, renderRef, typeText } from '../scripts/plugin-ref'
import { permissionFor } from '../src/main/plugins/manifest'

const schema = (s: z.ZodType) => z.toJSONSchema(s, { io: 'input' }) as Record<string, unknown>

describe('plugin-ref', () => {
  it('인자 형식을 짧은 글로 쓴다', () => {
    expect(typeText(schema(z.number().int().min(1).max(50)))).toBe('integer 1–50')
    expect(typeText(schema(z.number().int().min(0)))).toBe('integer 0 이상')
    expect(typeText(schema(z.enum(['open', 'done'])))).toBe('"open" | "done"')
    expect(typeText(schema(z.array(z.string()).max(6)))).toBe('string[] (0–6개)')
    expect(typeText(schema(z.string().max(200)))).toBe('string (200자까지)')
    // 아주 긴 한도는 적지 않는다
    expect(typeText(schema(z.string().max(1_000_000)))).toBe('string')
    expect(typeText(schema(z.string().regex(/^[0-9a-f]{32}$/)))).toBe('string (32자리 16진수 ID)')
    expect(typeText(schema(z.string().nullable()))).toBe('string | null')
  })

  it('AI용 도구 이름을 명령 ID로 바꾼다(아는 명령만)', () => {
    const ids = new Set(['note.read', 'db.columns', 'db.query'])
    expect(pluginNames('본문은 note_read로, 열은 db_columns로', ids)).toBe('본문은 note.read로, 열은 db.columns로')
    expect(pluginNames('다른 db_ 도구에 넣는다', ids)).toBe('다른 db.* 명령에 넣는다')
    // 플러그인이 부를 수 없는 것은 그대로 둔다
    expect(pluginNames('ws_members의 user', ids)).toBe('ws_members의 user')
    expect(pluginNames('ws는 ws_list의 id.', ids)).toBe('ws는 `init`의 `workspaces`에 든 ID.')
  })

  it('권한마다 묶고, 기본 제공 플러그인의 도구를 plugin.<ID>.<이름>으로 적는다', () => {
    const md = renderRef(
      [
        { id: 'note.search', permission: 'notes.read', readOnly: true, title: 'Search notes', help: '노트를 찾는다', schema: schema(z.object({ query: z.string().max(200), limit: z.number().int().min(1).max(100).default(30) })) },
        { id: 'db.query', permission: 'tools:db', readOnly: true, title: 'Run a read-only SQL query', schema: schema(z.object({ source: z.string() })) },
      ],
      [{ id: 'github', name: 'GitHub', commands: [{ name: 'status', title: 'Connection status', readOnly: true, inputSchema: { type: 'object', properties: {} } }] }],
    )
    expect(md).toContain('### `notes.read`')
    expect(md).toContain('- `query` — string (200자까지)')
    expect(md).toContain('- `limit`? — integer 1–100 (기본 30)')
    expect(md).toContain('### `tools:db`: 기본 제공 Databases 플러그인의 도구')
    expect(md).toContain('#### `plugin.github.status` (읽기)')
    expect(md.indexOf('### `notes.read`')).toBeLessThan(md.indexOf('### `tools:db`'))
  })

  it('영어 부록: 틀의 글은 영어이고, 영어가 없는 설명은 무엇이 빠졌는지 알리며 멈춘다', () => {
    const one = (help: string) => [{ id: 'note.search', permission: 'notes.read', readOnly: true, title: 'Search notes', help, schema: schema(z.object({ query: z.string().max(200) })) }]
    const md = renderRef(one('노트의 제목과 본문에서 찾는다. 결과의 meta.id를 note_read에 넘긴다.'), [], 'en')
    expect(md).toContain('#### `note.search` (read)')
    expect(md).toContain('- `query` — string (up to 200 characters)')
    expect(md).not.toMatch(/[가-힣]/)
    expect(() => renderRef(one('대조표에 없는 설명'), [], 'en')).toThrow('대조표에 없는 설명')
  })

  it('표지 사이만 바꾸고, 없으면 끝에 붙인다', () => {
    const first = applyRef('# 문서\n\n본문\n', 'A')
    expect(first).toMatch(/본문\n\n---\n\n<!-- 명령 부록.*-->\n\nA\n\n<!-- 명령 부록 끝 -->\n$/s)
    const again = applyRef(first.replace('본문', '본문 바뀜'), 'B')
    expect(again).toContain('본문 바뀜')
    expect(again).toContain('\n\nB\n\n')
    expect(again).not.toContain('\n\nA\n\n')
    expect(applyRef(again, 'B')).toBe(again)
  })

  it('기본 제공 플러그인의 도구는 tools:<ID> 권한으로 부른다', () => {
    const tools = builtinTools()
    expect(tools.map((t) => t.id)).toEqual(expect.arrayContaining(['github', 'atlassian', 'gcal', 'outlook']))
    expect(permissionFor({ id: 'plugin.github.status', module: 'plugin', readOnly: true, origin: 'plugin:github' })).toBe('tools:github')
  })
})
