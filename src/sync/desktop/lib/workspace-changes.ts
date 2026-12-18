import { followTreeOrder } from './tree-order.js'
import {
  emptyWorkspaceVariables,
  shareableWorkspaceVariables,
  type WorkspaceVariables,
  workspaceVariablesChangeId,
} from './workspace-variables.js'
import type { ApiNode, FolderNode, RequestNode } from '../shared/models/api-node.model.js'

export type ChangeStatus = 'added' | 'modified' | 'deleted'
// method and folder say where a request or folder sits. Workspace variables have neither.
export type WorkspaceChange = { id: string; name: string; status: ChangeStatus; method?: string; folder?: string }
type FlatResource = Omit<FolderNode, 'children'> | RequestNode
type FlatNode = { node: FlatResource; parentId: string; order: number }
const nodeSignatures = new WeakMap<FlatResource, string>()

function nodeSignature(node: FlatResource): string {
  const cached = nodeSignatures.get(node)
  if (cached !== undefined) return cached
  const signature = JSON.stringify(comparableNode(node))
  nodeSignatures.set(node, signature)
  return signature
}

function flatten(tree: ApiNode[]) {
  const entries = new Map<string, FlatNode>()
  function visit(nodes: ApiNode[], parentId: string) {
    nodes.forEach((node, order) => {
      const flatNode: FlatResource = node.kind === 'folder' ? { id: node.id, kind: 'folder', name: node.name } : node
      entries.set(node.id, { node: flatNode, parentId, order })
      if (node.kind === 'folder') visit(node.children, node.id)
    })
  }
  visit(tree, '')
  return entries
}

function sameEntry(left: FlatNode | undefined, right: FlatNode | undefined) {
  if (!left || !right) return left === right
  return (
    left.parentId === right.parentId &&
    left.order === right.order &&
    (left.node === right.node || nodeSignature(left.node) === nodeSignature(right.node))
  )
}

// updatedAt is stamped by the server when a commit changes a node. It says when, not what, so it is left out.
function comparableNode(node: FlatResource): FlatResource {
  const { updatedAt: _updatedAt, ...base } = node
  if (base.kind !== 'request') return base
  const { bodyPath: _bodyPath, ...request } = base
  return { ...request, ...(base.bodyFields ? { bodyFields: base.bodyFields.map(({ filePath: _filePath, ...field }) => field) } : {}) }
}

export function getWorkspaceChanges(
  baseTree: ApiNode[],
  workingTree: ApiNode[],
  baseVariables: WorkspaceVariables = emptyWorkspaceVariables(),
  workingVariables: WorkspaceVariables = emptyWorkspaceVariables(),
): WorkspaceChange[] {
  const base = flatten(baseTree)
  const working = flatten(workingTree)
  const changes: WorkspaceChange[] = []
  for (const id of new Set([...base.keys(), ...working.keys()])) {
    const before = base.get(id)
    const after = working.get(id)
    if (sameEntry(before, after)) continue
    const entry = after ?? before
    if (!entry) continue
    const { node, parentId } = entry
    const folder = (after ? working : base).get(parentId)?.node.name
    changes.push({
      id,
      name: node.name,
      status: !before ? 'added' : !after ? 'deleted' : 'modified',
      ...(node.kind === 'request' ? { method: node.method } : {}),
      ...(folder ? { folder } : {}),
    })
  }
  if (JSON.stringify(shareableWorkspaceVariables(baseVariables)) !== JSON.stringify(shareableWorkspaceVariables(workingVariables))) {
    changes.push({ id: workspaceVariablesChangeId, name: 'Workspace variables', status: 'modified' })
  }
  return changes
}

export function buildStagedSnapshot(baseTree: ApiNode[], workingTree: ApiNode[], stagedIds: Set<string>): ApiNode[] {
  const base = flatten(baseTree)
  const working = flatten(workingTree)
  const selected = new Map(base)
  for (const id of stagedIds) {
    const entry = working.get(id)
    if (entry) selected.set(id, entry)
    else selected.delete(id)
  }

  // Siblings start in base order. A staged node is then placed where it sits in the working tree.
  const rank = (id: string) => base.get(id)?.order ?? Number.MAX_SAFE_INTEGER
  const lists = new Map<string, string[]>()
  const ids = [...selected.keys()].sort((a, b) => rank(a) - rank(b))
  for (const id of ids) {
    const entry = selected.get(id)
    if (!entry) continue
    const parentId = entry.parentId && selected.has(entry.parentId) ? entry.parentId : ''
    lists.set(parentId, [...(lists.get(parentId) ?? []), id])
  }
  followTreeOrder(lists, workingTree, new Set([...stagedIds].filter((id) => working.has(id))))

  function build(parentId: string): ApiNode[] {
    return (lists.get(parentId) ?? []).flatMap((id): ApiNode[] => {
      const entry = selected.get(id)
      if (!entry) return []
      if (entry.node.kind === 'request') return [entry.node]
      return [{ ...entry.node, children: build(id) }]
    })
  }
  return build('')
}
