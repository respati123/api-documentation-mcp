import { firstRequestId, normalizeSharedTree, normalizeSharedVariables } from '../../collection/index.js'
import { mergeTreeSnapshots, type SyncConflict } from '../../../lib/merge.js'
import {
  mergeWorkspaceVariables,
  shareableWorkspaceVariables,
  type WorkspaceVariables,
  workspaceVariablesChangeId,
} from '../../../lib/workspace-variables.js'
import type { ApiNode } from '../../../shared/models/api-node.model.js'

export type PendingMergeState = {
  remoteHeadId: string
  remoteTree: ApiNode[]
  localTree: ApiNode[]
  baseTree: ApiNode[]
  localHeadId: string
  conflicts: SyncConflict[]
  remoteVariables: WorkspaceVariables
  localVariables: WorkspaceVariables
  baseVariables: WorkspaceVariables
  variableConflict: boolean
}

export type Choices = Record<string, 'local' | 'remote'>

export type PullKey = 'upToDate' | 'blocked' | 'conflicts' | 'failed' | 'pulled' | 'merged' | 'resolved' | 'saveRefused'

// What the pull workflow needs from its caller. Storage and network are injected, so the decisions are testable.
export type PullDeps = {
  token: string
  workspace: LocalWorkspace
  tree: ApiNode[]
  variables: WorkspaceVariables
  activeEnvironmentId: string | null
  translate: (key: PullKey) => string
  pullCloud: (input: {
    token: string
    cloudId: string
  }) => Promise<{ headCommitId: string; tree: unknown[]; variables: unknown; usesBranches?: boolean }>
  listCommits: (workspaceId: string) => Promise<LocalCommit[]>
  // False when the app refused the save, because the workspace changed outside it. The pull then applies nothing.
  saveWorkspace: (workspace: LocalWorkspace) => Promise<boolean>
  saveCommit: (workspaceId: string, commit: LocalCommit) => Promise<void>
}

export type Applied = {
  workspace: LocalWorkspace
  tree: ApiNode[]
  variables: WorkspaceVariables
  activeEnvironmentId: string | null
  selectedRequestId: string
  mergeCommit: LocalCommit | null
}

export type PullOutcome =
  | { kind: 'upToDate'; message: string }
  | { kind: 'blocked'; message: string }
  | { kind: 'applied'; message: string; applied: Applied }
  | { kind: 'conflicts'; message: string; pending: PendingMergeState }
  | { kind: 'failed'; message: string }
  // The collections sync by branch now. The head is not the content to pull, so the caller runs the branch pull.
  | { kind: 'branches' }

// Brings the cloud head into the workspace. Local commits are replaced by the cloud head, and the local tree and variables stay as changes on top of it, so nothing local is lost.
export async function pullWorkspaceChanges(deps: PullDeps): Promise<PullOutcome> {
  const { workspace } = deps
  if (!workspace.cloudId) return { kind: 'failed', message: deps.translate('failed') }
  try {
    const remote = await deps.pullCloud({ token: deps.token, cloudId: workspace.cloudId })
    if (remote.usesBranches) return { kind: 'branches' }
    const remoteTree = normalizeSharedTree(remote.tree)
    const remoteVariables = normalizeSharedVariables(remote.variables)
    if (remote.headCommitId === workspace.baseCommitId) return { kind: 'upToDate', message: deps.translate('upToDate') }

    const nextEnvironmentId =
      deps.activeEnvironmentId && remoteVariables.environments.some((environment) => environment.id === deps.activeEnvironmentId)
        ? deps.activeEnvironmentId
        : (remoteVariables.environments[0]?.id ?? null)
    const updated: LocalWorkspace = {
      ...workspace,
      tree: deps.tree,
      baseTree: remoteTree,
      variables: deps.variables,
      baseVariables: remoteVariables,
      activeEnvironmentId: nextEnvironmentId,
      baseCommitId: remote.headCommitId,
      localHeadId: remote.headCommitId,
    }
    if (!(await deps.saveWorkspace(updated))) return { kind: 'failed', message: deps.translate('saveRefused') }
    return {
      kind: 'applied',
      message: deps.translate('pulled'),
      applied: {
        workspace: updated,
        tree: deps.tree,
        variables: deps.variables,
        activeEnvironmentId: nextEnvironmentId,
        selectedRequestId: firstRequestId(deps.tree),
        mergeCommit: null,
      },
    }
  } catch (error) {
    return { kind: 'failed', message: error instanceof Error ? error.message : deps.translate('failed') }
  }
}

export type ResolveDeps = Omit<PullDeps, 'pullCloud' | 'listCommits' | 'token' | 'tree' | 'variables'> & {
  pending: PendingMergeState
  choices: Choices
  workspace: LocalWorkspace
}

export type ResolveOutcome =
  | { kind: 'incomplete' }
  | { kind: 'refused'; message: string }
  | { kind: 'resolved'; message: string; applied: Applied }

// Applies the user's choices to a pending merge. Nothing happens until every conflict has a choice.
export async function resolvePendingMerge(deps: ResolveDeps): Promise<ResolveOutcome> {
  const { pending, choices } = deps
  const merged = mergeTreeSnapshots(pending.baseTree, pending.localTree, pending.remoteTree, choices)
  const variableMerge = mergeWorkspaceVariables(
    pending.baseVariables,
    pending.localVariables,
    pending.remoteVariables,
    choices[workspaceVariablesChangeId],
  )
  if (variableMerge.conflict && !choices[workspaceVariablesChangeId]) return { kind: 'incomplete' }

  const commit: LocalCommit = {
    id: crypto.randomUUID(),
    parentIds: [pending.localHeadId, pending.remoteHeadId].filter(Boolean),
    message: 'Merge remote changes',
    tree: merged.tree,
    variables: shareableWorkspaceVariables(variableMerge.variables),
    createdAt: new Date().toISOString(),
    pushed: false,
  }
  await deps.saveCommit(deps.workspace.id, commit)
  const nextEnvironmentId =
    deps.activeEnvironmentId && variableMerge.variables.environments.some((environment) => environment.id === deps.activeEnvironmentId)
      ? deps.activeEnvironmentId
      : (variableMerge.variables.environments[0]?.id ?? null)
  const updated: LocalWorkspace = {
    ...deps.workspace,
    tree: merged.tree,
    baseTree: pending.remoteTree,
    variables: variableMerge.variables,
    baseVariables: pending.remoteVariables,
    activeEnvironmentId: nextEnvironmentId,
    baseCommitId: pending.remoteHeadId,
    localHeadId: commit.id,
  }
  if (!(await deps.saveWorkspace(updated))) return { kind: 'refused', message: deps.translate('saveRefused') }
  return {
    kind: 'resolved',
    message: deps.translate('resolved'),
    applied: {
      workspace: updated,
      tree: merged.tree,
      variables: variableMerge.variables,
      activeEnvironmentId: nextEnvironmentId,
      selectedRequestId: firstRequestId(merged.tree),
      mergeCommit: commit,
    },
  }
}
