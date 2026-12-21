import { normalizeTree } from '../../collection/index.js'
import { mergeTreeSnapshots, type SyncConflict } from '../../../lib/merge.js'
import { getWorkspaceChanges } from '../../../lib/workspace-changes.js'
import {
  mergeWorkspaceVariables,
  normalizeWorkspaceVariables,
  shareableWorkspaceVariables,
  type WorkspaceVariables,
  workspaceVariablesChangeId,
} from '../../../lib/workspace-variables.js'
import type { ApiNode, RequestNode } from '../../../shared/models/api-node.model.js'

// Puts the work of this device (unpushed commits, then uncommitted edits) on top of a newer cloud head, like git pull --rebase.

export type Snapshot = { tree: ApiNode[]; variables: WorkspaceVariables }
export type RebaseChoices = Record<string, 'local' | 'remote'>

export type LocalWork = {
  // The content the first commit, or the working tree when there is none, was made from.
  base: Snapshot
  // Unpushed, oldest first.
  commits: LocalCommit[]
  // Unpushed here but found on the cloud: a push whose answer was lost. To be saved as pushed.
  alreadyOnCloud: LocalCommit[]
}

export type Rebased = { commits: LocalCommit[]; working: Snapshot; conflicts: SyncConflict[]; variableConflict: boolean }

export function unpushedCommits(commits: LocalCommit[], branchId: string | null): LocalCommit[] {
  return commits
    .filter((commit) => !commit.pushed && (commit.branchId ?? null) === branchId)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
}

export async function findLocalWork(input: {
  commits: LocalCommit[]
  branchId: string | null
  head: Snapshot & { headId: string | null }
  findCloudCommit: (commitId: string) => Promise<Snapshot | null>
}): Promise<LocalWork> {
  const { head, findCloudCommit } = input
  const pending = unpushedCommits(input.commits, input.branchId)
  const alreadyOnCloud: LocalCommit[] = []
  let base: Snapshot | null = null
  // Commits are pushed in order, so the first one the cloud does not have ends the search.
  while (pending[0]) {
    const onCloud = await findCloudCommit(pending[0].id)
    if (!onCloud) break
    base = onCloud
    alreadyOnCloud.push({ ...pending[0], pushed: true })
    pending.shift()
  }
  const headSnapshot = { tree: head.tree, variables: head.variables }
  // A merge commit of an older app lists the cloud head last.
  const parentId = pending[0]?.parentIds.at(-1)
  if (!base && parentId && parentId !== head.headId) {
    const local = input.commits.find((commit) => commit.id === parentId)
    base = local ? { tree: local.tree, variables: local.variables ?? head.variables } : await findCloudCommit(parentId)
  }
  return { base: base ?? headSnapshot, commits: pending, alreadyOnCloud }
}

// Local file picks are never sent to the cloud, so a tree from the cloud takes them from this device's tree.
function keepLocalFiles(tree: ApiNode[], local: ApiNode[]): ApiNode[] {
  const own = new Map<string, RequestNode>()
  function index(nodes: ApiNode[]) {
    for (const node of nodes) {
      if (node.kind === 'folder') index(node.children)
      else own.set(node.id, node)
    }
  }
  index(local)
  function fill(nodes: ApiNode[]): ApiNode[] {
    return nodes.map((node) => {
      if (node.kind === 'folder') return { ...node, children: fill(node.children) }
      const mine = own.get(node.id)
      if (!mine) return node
      const bodyPath = node.bodyPath ?? (node.bodyFileName === mine.bodyFileName ? mine.bodyPath : undefined)
      return {
        ...node,
        ...(bodyPath ? { bodyPath } : {}),
        ...(node.bodyFields
          ? {
              bodyFields: node.bodyFields.map((field) => {
                const filePath = mine.bodyFields?.find((item) => item.id === field.id && item.fileName === field.fileName)?.filePath
                return !field.filePath && filePath ? { ...field, filePath } : field
              }),
            }
          : {}),
      }
    })
  }
  return fill(tree)
}

const sameTree = (left: ApiNode[], right: ApiNode[]) => getWorkspaceChanges(left, right).length === 0

// Three-way merge of two trees. A side that did not change gives way to the other one, order included.
export function mergeTrees(
  base: ApiNode[],
  mine: ApiNode[],
  theirs: ApiNode[],
  choices: RebaseChoices = {},
): { tree: ApiNode[]; conflicts: SyncConflict[] } {
  if (sameTree(mine, base)) return { tree: keepLocalFiles(theirs, mine), conflicts: [] }
  if (sameTree(theirs, base) || sameTree(mine, theirs)) return { tree: mine, conflicts: [] }
  const merged = mergeTreeSnapshots(base, mine, theirs, choices)
  return { tree: keepLocalFiles(merged.tree, mine), conflicts: merged.conflicts }
}

// The database reorders object keys, and the merge compares text, so every side is rebuilt the same way.
const normalized = (snapshot: Snapshot): Snapshot => ({
  tree: normalizeTree(snapshot.tree),
  variables: normalizeWorkspaceVariables(snapshot.variables),
})

export function rebaseLocalWork(input: {
  work: LocalWork
  working: Snapshot
  newBase: Snapshot
  newHeadId: string | null
  choices?: RebaseChoices
}): Rebased {
  const choices = input.choices ?? {}
  const conflicts = new Map<string, SyncConflict>()
  let variableConflict = false

  function replay(base: Snapshot, mine: Snapshot, theirs: Snapshot): Snapshot {
    const trees = mergeTrees(base.tree, mine.tree, theirs.tree, choices)
    for (const conflict of trees.conflicts) conflicts.set(conflict.id, conflict)
    const variables = mergeWorkspaceVariables(base.variables, mine.variables, theirs.variables, choices[workspaceVariablesChangeId])
    variableConflict ||= variables.conflict
    return { tree: trees.tree, variables: variables.variables }
  }

  let before = normalized(input.work.base)
  let after = normalized(input.newBase)
  let parentId = input.newHeadId
  const commits = input.work.commits.map((commit) => {
    const mine = normalized({ tree: commit.tree, variables: commit.variables ?? before.variables })
    const next = replay(before, mine, after)
    const rewritten: LocalCommit = {
      ...commit,
      parentIds: parentId ? [parentId] : [],
      tree: next.tree,
      variables: shareableWorkspaceVariables(next.variables),
    }
    before = mine
    after = next
    parentId = commit.id
    return rewritten
  })
  const working = replay(before, normalized(input.working), after)

  return { commits, working, conflicts: [...conflicts.values()], variableConflict }
}
