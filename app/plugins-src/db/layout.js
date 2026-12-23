// DB 화면의 탭 묶음 배치: 탭 묶음(group)을 좌우·상하로 나눈 나무. 화면(DOM)과 상관없는 규칙만 둔다(시험: test/db-layout.test.ts).
// 마디는 둘 중 하나다.
//   { kind: 'group', id, tabs: [탭 ID…], active: 탭 ID | '' }
//   { kind: 'split', id, dir: 'row'(좌우) | 'column'(상하), a: 마디, b: 마디, ratio: a가 차지하는 몫(0.15~0.85) }
// 묶음은 MAX_GROUPS개까지. 빈 묶음은 하나만 남았을 때 말고는 바로 없애고, 그 짝이 자리를 넘겨받는다.
/* exported DBLayout */
'use strict'

const DBLayout = (() => {
  const MAX_GROUPS = 6
  const MIN_RATIO = 0.15
  let seq = 0
  const nextId = (p) => `${p}${++seq}`
  const clampRatio = (r) => (typeof r === 'number' && Number.isFinite(r) ? Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, r)) : 0.5)

  const group = (tabs = [], active = '') => ({ kind: 'group', id: nextId('g'), tabs: [...tabs], active: active || tabs[0] || '' })
  const make = () => group()

  /** 왼쪽 위부터 차례대로 모든 묶음 */
  function groups(node, out = []) {
    if (node.kind === 'group') out.push(node)
    else (groups(node.a, out), groups(node.b, out))
    return out
  }
  const findGroup = (root, gid) => groups(root).find((g) => g.id === gid)
  const groupOf = (root, tab) => groups(root).find((g) => g.tabs.includes(tab))

  /** node를 next로 바꾼 새 나무(바꿀 것이 루트면 next) */
  function replace(root, node, next) {
    if (root === node) return next
    if (root.kind === 'split') {
      root.a = replace(root.a, node, next)
      root.b = replace(root.b, node, next)
    }
    return root
  }
  /** 빈 묶음을 없앤다(마지막 하나는 남긴다). 짝이 그 split의 자리를 넘겨받는다 */
  function prune(root) {
    if (root.kind === 'group') return root
    root.a = prune(root.a)
    root.b = prune(root.b)
    const empty = (n) => n.kind === 'group' && !n.tabs.length
    if (empty(root.a)) return root.b
    if (empty(root.b)) return root.a
    return root
  }

  /** 묶음 gid의 index 자리에(없으면 끝에) 탭을 넣는다 */
  function addTab(root, gid, tab, index) {
    const g = findGroup(root, gid) || groups(root)[0]
    const at = typeof index === 'number' ? Math.max(0, Math.min(g.tabs.length, index)) : g.tabs.length
    g.tabs.splice(at, 0, tab)
    if (!g.active) g.active = tab
    return g
  }

  /** 탭을 뺀다. 그 묶음이 보던 탭이면 옆 탭을 보이게. 빈 묶음은 없앤다. { root, group: 탭이 있던 묶음, gone: 묶음이 없어졌나 } */
  function removeTab(root, tab) {
    const g = groupOf(root, tab)
    if (!g) return { root, group: undefined, gone: false }
    const i = g.tabs.indexOf(tab)
    g.tabs.splice(i, 1)
    if (g.active === tab) g.active = g.tabs[Math.min(i, g.tabs.length - 1)] || ''
    const next = prune(root)
    return { root: next, group: g, gone: !groups(next).includes(g) }
  }

  /** 탭을 묶음 gid의 index 자리로(같은 묶음 안에서 차례 바꾸기도). 옮긴 탭이 그 묶음에서 보인다 */
  function moveTab(root, tab, gid, index) {
    const from = groupOf(root, tab)
    const to = findGroup(root, gid)
    if (!from || !to) return root
    let at = typeof index === 'number' ? index : to.tabs.length
    // 같은 묶음 안에서 뒤로 옮기면 뺀 만큼 자리가 당겨진다
    if (from === to && from.tabs.indexOf(tab) < at) at -= 1
    if (from === to && from.tabs.indexOf(tab) === at) return root
    from.tabs.splice(from.tabs.indexOf(tab), 1)
    if (from.active === tab) from.active = from.tabs[0] || ''
    to.tabs.splice(Math.max(0, Math.min(to.tabs.length, at)), 0, tab)
    to.active = tab
    return prune(root)
  }

  /** 나눌 수 있나: 묶음이 꽉 차지 않았고, 탭이 홀로 있는 묶음을 자기 가장자리로 나누는 것이 아니면 */
  function canSplit(root, tab, gid) {
    const from = groupOf(root, tab)
    const to = findGroup(root, gid)
    if (!from || !to || groups(root).length >= MAX_GROUPS) return false
    return !(from === to && from.tabs.length === 1)
  }

  /** 탭을 묶음 gid의 side(left·right·top·bottom) 쪽 새 묶음으로 옮긴다. { root, group: 새 묶음 } 또는 나눌 수 없으면 undefined */
  function split(root, tab, gid, side) {
    if (!['left', 'right', 'top', 'bottom'].includes(side) || !canSplit(root, tab, gid)) return undefined
    const from = groupOf(root, tab)
    const to = findGroup(root, gid)
    from.tabs.splice(from.tabs.indexOf(tab), 1)
    if (from.active === tab) from.active = from.tabs[0] || ''
    const fresh = group([tab], tab)
    const first = side === 'left' || side === 'top'
    const node = { kind: 'split', id: nextId('s'), dir: side === 'left' || side === 'right' ? 'row' : 'column', a: first ? fresh : to, b: first ? to : fresh, ratio: 0.5 }
    return { root: prune(replace(root, to, node)), group: fresh }
  }

  function findSplit(node, sid) {
    if (node.kind !== 'split') return undefined
    return node.id === sid ? node : findSplit(node.a, sid) || findSplit(node.b, sid)
  }
  function setRatio(root, sid, ratio) {
    const s = findSplit(root, sid)
    if (s) s.ratio = clampRatio(ratio)
    return root
  }

  /** 저장할 모양: 탭 ID 대신 key(tab)가 주는 이름. 이름이 없는 탭(저장하지 않는 탭)은 뺀다 */
  function save(node, key) {
    if (node.kind === 'group') {
      const tabs = node.tabs.map(key).filter((k) => typeof k === 'string')
      const active = key(node.active)
      return { tabs, ...(typeof active === 'string' && tabs.includes(active) ? { active } : {}) }
    }
    return { dir: node.dir, ratio: Math.round(node.ratio * 1000) / 1000, a: save(node.a, key), b: save(node.b, key) }
  }

  /**
   * 저장한 모양으로 다시 짓는다. lookup(이름)은 지금 열린 탭 ID(없으면 undefined), rest는 배치에 없는 열린 탭(첫 묶음 끝에 붙인다).
   * 모양이 틀렸거나 깊으면 한 묶음으로. 빈 묶음은 없앤다
   */
  function load(saved, lookup, rest) {
    const used = new Set()
    let count = 0
    const build = (n, depth) => {
      if (!n || typeof n !== 'object' || depth > 8) return undefined
      if (Array.isArray(n.tabs)) {
        if (++count > MAX_GROUPS) return undefined
        const tabs = []
        for (const k of n.tabs.slice(0, 200)) {
          const id = typeof k === 'string' ? lookup(k) : undefined
          if (id && !used.has(id)) (used.add(id), tabs.push(id))
        }
        const active = typeof n.active === 'string' ? lookup(n.active) : undefined
        return group(tabs, active && tabs.includes(active) ? active : '')
      }
      if (n.dir !== 'row' && n.dir !== 'column') return undefined
      const a = build(n.a, depth + 1)
      const b = build(n.b, depth + 1)
      if (!a || !b) return a || b
      return { kind: 'split', id: nextId('s'), dir: n.dir, a, b, ratio: clampRatio(n.ratio) }
    }
    let root = build(saved, 0) || make()
    const first = groups(root)[0]
    for (const id of rest) if (!used.has(id)) first.tabs.push(id)
    if (!first.active) first.active = first.tabs[0] || ''
    root = prune(root)
    return root
  }

  return { MAX_GROUPS, make, groups, findGroup, groupOf, addTab, removeTab, moveTab, canSplit, split, setRatio, save, load, clampRatio }
})()

if (typeof globalThis !== 'undefined') globalThis.DBLayout = DBLayout
