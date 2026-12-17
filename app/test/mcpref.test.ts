import { describe, expect, it } from 'vitest'
import { connectorRef, matchConnector, resolveConnectors, safeArgs, safeUrl } from '../src/shared/mcpref'

describe('다른 PC의 MCP 서버 맞추기', () => {
  it('비밀일 수 있는 인자와 주소의 로그인 정보·물음표 뒤는 파일에 넣지 않는다', () => {
    expect(safeArgs(['-y', 'pkg', '--api-key', 'abc', '--token=xyz', 'API_KEY=1', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '--port', '3000'])).toEqual(['-y', 'pkg', '--port', '3000'])
    expect(safeUrl('https://user:pw@x.example.com/mcp?key=1#a')).toBe('https://x.example.com/mcp')
    expect(connectorRef({ id: 'c1', name: 'X', kind: 'http', url: 'https://x.example.com/mcp?t=1', command: 'no' })).toEqual({ name: 'X', kind: 'http', url: 'https://x.example.com/mcp' })
  })

  it('기본 제공 ID → 주소 → 명령과 인자 → 이름 순으로 맞추고, 못 찾은 것은 따로 준다', () => {
    const list = [
      { id: 'a', name: 'Notion', kind: 'http' as const, url: 'https://n.example/mcp', builtin: 'notion' },
      { id: 'b', name: 'git', kind: 'stdio' as const, command: '/opt/bin/uvx', args: ['mcp-git'] },
      { id: 'c', name: 'Wiki', kind: 'http' as const, url: 'https://other.example/mcp' },
    ]
    expect(matchConnector({ name: '다른 이름', kind: 'http', builtin: 'notion' }, list)?.id).toBe('a')
    expect(matchConnector({ name: '?', kind: 'http', url: 'https://N.example/mcp/' }, list)?.id).toBe('a')
    expect(matchConnector({ name: '?', kind: 'stdio', command: 'uvx.exe', args: ['mcp-git'] }, list)?.id).toBe('b')
    expect(matchConnector({ name: '?', kind: 'stdio', command: 'uvx', args: ['mcp-other'] }, list)).toBeUndefined()
    expect(matchConnector({ name: 'wiki', kind: 'http', url: 'https://wiki.example/mcp' }, list)?.id).toBe('c')
    expect(matchConnector({ name: 'wiki', kind: 'stdio', command: 'wiki' }, list)).toBeUndefined()
    expect(resolveConnectors([{ name: 'Notion', kind: 'http', builtin: 'notion' }, { name: 'N2', kind: 'http', url: 'https://n.example/mcp' }, { name: 'Jira', kind: 'http', url: 'https://j.example' }], list)).toEqual({ ids: ['a'], missing: [{ name: 'Jira', kind: 'http', url: 'https://j.example' }] })
  })
})
