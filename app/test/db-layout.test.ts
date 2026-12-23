// DB 화면의 탭 묶음 배치(plugins-src/db/layout.js): 좌우·상하로 나누기, 옮기기, 빈 묶음 없애기, 저장과 되살리기
import { describe, expect, it } from 'vitest'
import '../plugins-src/db/layout.js'

type Group = { kind: 'group'; id: string; tabs: string[]; active: string }
type Split = { kind: 'split'; id: string; dir: 'row' | 'column'; a: Node; b: Node; ratio: number }
type Node = Group | Split
const L = (globalThis as unknown as { DBLayout: {
  MAX_GROUPS: number
  make(): Node
  groups(n: Node): Group[]
  groupOf(n: Node, tab: string): Group | undefined
  addTab(n: Node, gid: string, tab: string, index?: number): Group
  removeTab(n: Node, tab: string): { root: Node; group?: Group; gone: boolean }
  moveTab(n: Node, tab: string, gid: string, index?: number): Node
  canSplit(n: Node, tab: string, gid: string): boolean
  split(n: Node, tab: string, gid: string, side: string): { root: Node; group: Group } | undefined
  setRatio(n: Node, sid: string, r: number): Node
  save(n: Node, key: (id: string) => string | undefined): unknown
  load(saved: unknown, lookup: (k: string) => string | undefined, rest: string[]): Node
} }).DBLayout

/** 모양을 글로: 묶음은 [탭…], 나눔은 row(a|b) · column(a/b) */
const shape = (n: Node): string => (n.kind === 'group' ? `[${n.tabs.join(',')}]` : n.dir === 'row' ? `(${shape(n.a)}|${shape(n.b)})` : `(${shape(n.a)}/${shape(n.b)})`)

function three() {
  const root = L.make()
  const g = L.groups(root)[0]!
  for (const t of ['t1', 't2', 't3']) L.addTab(root, g.id, t)
  return { root, g }
}

describe('DB 탭 묶음 배치', () => {
  it('가장자리로 끌면 그 쪽에 새 묶음이 생기고, 좌우·상하를 겹쳐 나눌 수 있다', () => {
    let { root, g } = three()
    const right = L.split(root, 't2', g.id, 'right')!
    root = right.root
    expect(shape(root)).toBe('([t1,t3]|[t2])')
    expect(right.group.active).toBe('t2')
    // 오른쪽 묶음의 위로 다른 탭을 끌면 그 묶음이 위아래로 나뉜다
    root = L.split(root, 't3', right.group.id, 'top')!.root
    expect(shape(root)).toBe('([t1]|([t3]/[t2]))')
    expect(L.groups(root).map((x) => x.tabs.join())).toEqual(['t1', 't3', 't2'])
  })

  it('탭이 홀로 있는 묶음은 자기 가장자리로 나누지 않는다. 묶음은 정한 수까지', () => {
    const root = L.make()
    const g = L.groups(root)[0]!
    L.addTab(root, g.id, 'a')
    expect(L.canSplit(root, 'a', g.id)).toBe(false)
    expect(L.split(root, 'a', g.id, 'right')).toBeUndefined()
    L.addTab(root, g.id, 'b')
    expect(L.split(root, 'a', g.id, 'middle')).toBeUndefined()
    let r: Node = root
    for (let i = 0; i < 10; i++) L.addTab(r, L.groups(r)[0]!.id, `x${i}`)
    while (L.groups(r).length < L.MAX_GROUPS) r = L.split(r, `x${L.groups(r).length}`, L.groups(r)[0]!.id, 'bottom')!.root
    expect(L.canSplit(r, 'x9', L.groups(r)[0]!.id)).toBe(false)
  })

  it('탭을 다른 묶음으로 옮기면 빈 묶음은 없어지고 짝이 자리를 넘겨받는다', () => {
    let { root, g } = three()
    const right = L.split(root, 't3', g.id, 'right')!
    root = right.root
    root = L.moveTab(root, 't3', g.id, 0)
    expect(shape(root)).toBe('[t3,t1,t2]')
    expect(L.groups(root)[0]!.active).toBe('t3')
  })

  it('같은 묶음 안에서 차례를 바꾼다(앞·뒤, 같은 자리면 그대로)', () => {
    let { root, g } = three()
    root = L.moveTab(root, 't1', g.id, 3)
    expect(shape(root)).toBe('[t2,t3,t1]')
    root = L.moveTab(root, 't1', g.id, 0)
    expect(shape(root)).toBe('[t1,t2,t3]')
    root = L.moveTab(root, 't2', g.id, 2)
    expect(shape(root)).toBe('[t1,t2,t3]')
  })

  it('탭을 닫으면 그 묶음의 옆 탭이 보이고, 마지막 탭이면 묶음이 없어진다(하나 남은 묶음은 남는다)', () => {
    let { root, g } = three()
    g.active = 't2'
    const r1 = L.removeTab(root, 't2')
    expect(r1.group!.active).toBe('t3')
    root = L.split(r1.root, 't3', g.id, 'bottom')!.root
    const r2 = L.removeTab(root, 't3')
    expect(r2.gone).toBe(true)
    expect(shape(r2.root)).toBe('[t1]')
    const r3 = L.removeTab(r2.root, 't1')
    expect(r3.gone).toBe(false)
    expect(shape(r3.root)).toBe('[]')
  })

  it('나눈 크기는 15~85%로 묶는다', () => {
    let { root, g } = three()
    root = L.split(root, 't1', g.id, 'left')!.root
    const s = root as Split
    L.setRatio(root, s.id, 0.02)
    expect(s.ratio).toBe(0.15)
    L.setRatio(root, s.id, 0.6)
    expect(s.ratio).toBe(0.6)
  })

  it('저장한 모양으로 되살리고, 없어진 탭은 빼며, 배치에 없는 탭은 첫 묶음 끝에 붙인다. 틀린 모양은 한 묶음', () => {
    let { root, g } = three()
    root = L.split(root, 't2', g.id, 'right')!.root
    L.setRatio(root, (root as Split).id, 0.3)
    const key = (id: string) => (id === 't1' ? 'src:0' : id === 't2' ? 'src:1' : undefined)
    const saved = JSON.parse(JSON.stringify(L.save(root, key)))
    expect(saved).toEqual({ dir: 'row', ratio: 0.3, a: { tabs: ['src:0'], active: 'src:0' }, b: { tabs: ['src:1'], active: 'src:1' } })
    const back = L.load(saved, (k) => ({ 'src:0': 'n1', 'src:1': 'n2' })[k], ['n1', 'n2', 'n3'])
    expect(shape(back)).toBe('([n1,n3]|[n2])')
    expect((back as Split).ratio).toBe(0.3)
    // 오른쪽 탭이 없어졌으면 오른쪽 묶음도 없다
    expect(shape(L.load(saved, (k) => (k === 'src:0' ? 'n1' : undefined), ['n1']))).toBe('[n1]')
    for (const bad of [null, 7, { dir: 'diagonal', a: {}, b: {} }, { tabs: 'x' }]) expect(shape(L.load(bad, () => undefined, ['n1']))).toBe('[n1]')
  })
})
