import { followTreeOrder } from './tree-order.js'
import type { ApiNode, FolderNode, RequestNode } from '../shared/models/api-node.model.js'

export type Side = 'local' | 'remote'
export type SyncConflict = { id: string; local: ApiNode | null; remote: ApiNode | null; winner: Side }
type FlatNode = { node: RequestNode | Omit<FolderNode, 'children'>; parentId: string; order: number }
type Choices = Record<string, Side>

export function stripLocalFilePaths(tree: ApiNode[]): ApiNode[] {
  return tree.map((node) => {
    if (node.kind === 'folder') return { ...node, children: stripLocalFilePaths(node.children) }
    const { bodyPath: _bodyPath, ...request } = node
    return {
      ...request,
      ...(node.bodyFields ? { bodyFields: node.bodyFields.map(({ filePath: _filePath, ...field }) => field) } : {}),
    }
  })
}

// updatedAt is stamped by the server when a commit changes a node. It says when, not what, so it is left out of the comparison.
function comparableNode(node: FlatNode['node']): FlatNode['node'] {
  const { updatedAt: _updatedAt, ...base } = node
  if (base.kind !== 'request') return base
  const { bodyPath: _bodyPath, ...request } = base
  return {
    ...request,
    ...(base.bodyFields ? { bodyFields: base.bodyFields.map(({ filePath: _filePath, ...field }) => field) } : {}),
  }
}

function isFolder(node: ApiNode): node is FolderNode {
  return node.kind === 'folder'
}

function flatten(tree: ApiNode[]): Map<string, FlatNode> {
  const result = new Map<string, FlatNode>()
  function visit(nodes: ApiNode[], parentId: string) {
    nodes.forEach((node, order) => {
      const flatNode = isFolder(node) ? withoutChildren(node) : node
      result.set(node.id, { node: flatNode, parentId, order })
      if (isFolder(node)) visit(node.children, node.id)
    })
  }
  visit(tree, '')
  return result
}

function withoutChildren(folder: FolderNode): Omit<FolderNode, 'children'> {
  const { children: _children, ...rest } = folder
  return rest
}

function sameState(left: FlatNode | undefined, right: FlatNode | undefined): boolean {
  if (!left || !right) return left === right
  return left.parentId === right.parentId && JSON.stringify(comparableNode(left.node)) === JSON.stringify(comparableNode(right.node))
}

// A node with no time, from before times were kept, counts as the oldest change.
function changedAt(entry: FlatNode | undefined): number {
  const time = Date.parse(entry?.node.updatedAt ?? '')
  return Number.isNaN(time) ? 0 : time
}

// The newer change wins. A choice from the caller overrides that. When one side deleted the request, the side that kept it wins, so nothing is lost silently. A tie goes to remote (main).
function winnerOf(id: string, mine: FlatNode | undefined, theirs: FlatNode | undefined, choices: Choices): Side {
  if (choices[id]) return choices[id]
  if (!mine) return 'remote'
  if (!theirs) return 'local'
  return changedAt(mine) > changedAt(theirs) ? 'local' : 'remote'
}

// Each side can move a folder into one the other side moved into it. Such a loop hangs off no root, so both would be lost.
function breakLoops(selected: Map<string, FlatNode>, local: Map<string, FlatNode>, base: Map<string, FlatNode>): void {
  for (const start of [...selected.keys()]) {
    for (;;) {
      const path: string[] = []
      let id = start
      while (selected.has(id) && !path.includes(id)) {
        path.push(id)
        id = selected.get(id)?.parentId ?? ''
      }
      if (!selected.has(id)) break
      let moved = false
      for (const member of path.slice(path.indexOf(id))) {
        const entry = selected.get(member)
        // Back to where this device has it, which has no loop.
        const home = local.get(member)?.parentId ?? base.get(member)?.parentId
        if (!entry || home === undefined || home === entry.parentId) continue
        selected.set(member, { ...entry, parentId: home })
        moved = true
      }
      const entry = selected.get(id)
      if (!moved && entry) selected.set(id, { ...entry, parentId: '' })
    }
  }
}

// The ids a side put somewhere: new ones, ones moved to another folder, and ones reordered among their siblings.
function placedBy(base: Map<string, FlatNode>, side: Map<string, FlatNode>): Set<string> {
  const placed = new Set<string>()
  const stayed = new Map<string, Array<{ id: string; before: number }>>()
  for (const [id, entry] of side) {
    const before = base.get(id)
    if (!before || before.parentId !== entry.parentId) placed.add(id)
    else stayed.set(entry.parentId, [...(stayed.get(entry.parentId) ?? []), { id, before: before.order }])
  }
  for (const siblings of stayed.values()) {
    // The longest run that keeps the base order did not move. The rest did.
    const runs: Array<Array<{ id: string; before: number }>> = []
    for (const sibling of siblings) {
      const longest = runs
        .filter((run) => run.every((item) => item.before < sibling.before))
        .reduce<typeof siblings>((best, run) => (run.length > best.length ? run : best), [])
      runs.push([...longest, sibling])
    }
    const kept = new Set(runs.reduce<typeof siblings>((best, run) => (run.length > best.length ? run : best), []).map((item) => item.id))
    for (const sibling of siblings) if (!kept.has(sibling.id)) placed.add(sibling.id)
  }
  return placed
}

export function mergeTreeSnapshots(
  baseTree: ApiNode[],
  localTree: ApiNode[],
  remoteTree: ApiNode[],
  choices: Choices = {},
): { tree: ApiNode[]; conflicts: SyncConflict[] } {
  const base = flatten(baseTree)
  const local = flatten(localTree)
  const remote = flatten(remoteTree)
  const ids = new Set([...base.keys(), ...local.keys(), ...remote.keys()])
  const selected = new Map<string, FlatNode>()
  const conflicts: SyncConflict[] = []

  function resolve(id: string, mine: FlatNode | undefined, theirs: FlatNode | undefined): FlatNode | undefined {
    const winner = winnerOf(id, mine, theirs, choices)
    conflicts.push({
      id,
      local: mine ? localTreeNode(mine, local) : null,
      remote: theirs ? localTreeNode(theirs, remote) : null,
      winner,
    })
    return winner === 'local' ? mine : theirs
  }

  for (const id of ids) {
    const before = base.get(id)
    const mine = local.get(id)
    const theirs = remote.get(id)
    let choice: FlatNode | undefined
    if (!before) {
      choice = mine && theirs && !sameState(mine, theirs) ? resolve(id, mine, theirs) : (mine ?? theirs)
    } else if (sameState(mine, before)) choice = theirs
    else if (sameState(theirs, before)) choice = mine
    else if (sameState(mine, theirs)) choice = mine
    else choice = resolve(id, mine, theirs)
    if (choice) selected.set(id, choice)
  }
  breakLoops(selected, local, base)

  // Siblings start in base order. A node taken from the local tree is then placed where it sits there.
  const rank = (id: string) => base.get(id)?.order ?? Number.MAX_SAFE_INTEGER
  const lists = new Map<string, string[]>()
  for (const id of [...selected.keys()].sort((a, b) => rank(a) - rank(b))) {
    const entry = selected.get(id)
    if (!entry) continue
    const parentId = entry.parentId && selected.has(entry.parentId) ? entry.parentId : ''
    lists.set(parentId, [...(lists.get(parentId) ?? []), id])
  }
  // A node each side placed goes where that side has it. This device comes last, so it wins when both placed one.
  const placedIn = (side: Map<string, FlatNode>) =>
    new Set([...placedBy(base, side)].filter((id) => selected.get(id)?.parentId === side.get(id)?.parentId))
  followTreeOrder(lists, remoteTree, placedIn(remote))
  followTreeOrder(lists, localTree, placedIn(local))

  function build(parentId: string, path = new Set<string>()): ApiNode[] {
    return (lists.get(parentId) ?? []).flatMap((id): ApiNode[] => {
      const entry = selected.get(id)
      if (!entry) return []
      if (entry.node.kind === 'request') return [entry.node]
      if (path.has(id)) return [{ ...entry.node, children: [] }]
      return [{ ...entry.node, children: build(id, new Set(path).add(id)) }]
    })
  }

  return { tree: build(''), conflicts }
}

function localTreeNode(entry: FlatNode, source: Map<string, FlatNode>): ApiNode {
  if (entry.node.kind === 'request') return entry.node
  const children = [...source.entries()]
    .filter(([, child]) => child.parentId === entry.node.id)
    .sort((a, b) => a[1].order - b[1].order)
    .map(([, child]) => localTreeNode(child, source))
  return { ...entry.node, children }
}
