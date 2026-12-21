import { firstRequestId, normalizeSharedTree, normalizeSharedVariables } from '../../collection/index.js'
import { findLocalWork, type LocalWork, type Rebased, rebaseLocalWork, type Snapshot, unpushedCommits } from '../lib/rebase.js'
import type { SyncConflict } from '../../../lib/merge.js'
import { type WorkspaceVariables, workspaceVariablesChangeId } from '../../../lib/workspace-variables.js'
import type { ApiNode } from '../../../shared/models/api-node.model.js'

export type PendingMergeState = {
  workspaceId: string
  // The head the workspace was on when the question was asked.
  baseCommitId: string | null
  remoteHeadId: string
  remoteTree: ApiNode[]
  localTree: ApiNode[]
  baseTree: ApiNode[]
  conflicts: SyncConflict[]
  remoteVariables: WorkspaceVariables
  localVariables: WorkspaceVariables
  baseVariables: WorkspaceVariables
  variableConflict: boolean
  work: LocalWork
}

export type Choices = Record<string, 'local' | 'remote'>

export type PullKey = 'upToDate' | 'conflicts' | 'failed' | 'pulled' | 'resolved' | 'saveRefused' | 'changed'

// What is on screen for the workspace being pulled.
export type Latest = {
  workspace: LocalWorkspace
  tree: ApiNode[]
  variables: WorkspaceVariables
  activeEnvironmentId: string | null
}

// What the pull workflow needs from its caller. Storage and network are injected, so the decisions are testable.
export type PullDeps = Latest & {
  token: string
  translate: (key: PullKey) => string
  pullCloud: (input: {
    token: string
    cloudId: string
  }) => Promise<{ headCommitId: string; tree: unknown[]; variables: unknown; usesBranches?: boolean }>
  // Null when the cloud has no such commit.
  findCloudCommit: (commitId: string) => Promise<Snapshot | null>
  listCommits: (workspaceId: string) => Promise<LocalCommit[]>
  // Writes the workspace and the commits it rewrote. False when the app refused, because the workspace changed outside it.
  save: (workspace: LocalWorkspace, commits: LocalCommit[]) => Promise<boolean>
  // Read again once the cloud has answered, so edits made meanwhile are kept. Null when the user left the workspace.
  latest?: () => Latest | null
}

export type Applied = {
  workspace: LocalWorkspace
  tree: ApiNode[]
  variables: WorkspaceVariables
  activeEnvironmentId: string | null
  selectedRequestId: string
  // The commits that were rewritten on the cloud head.
  commits: LocalCommit[]
}

export type PullOutcome =
  | { kind: 'upToDate'; message: string }
  | { kind: 'applied'; message: string; applied: Applied }
  | { kind: 'conflicts'; message: string; pending: PendingMergeState }
  | { kind: 'failed'; message: string }
  // The user left the workspace while the cloud answered. Nothing was written.
  | { kind: 'stale' }
  // The collections sync by branch now. The head is not the content to pull, so the caller runs the branch pull.
  | { kind: 'branches' }

type ApplyInput = {
  latest: Latest
  work: LocalWork
  rebased: Rebased
  remoteHeadId: string
  remoteTree: ApiNode[]
  remoteVariables: WorkspaceVariables
  save: PullDeps['save']
}

// Null when the save is refused.
async function applyRebase(input: ApplyInput): Promise<Applied | null> {
  const { latest, rebased, remoteHeadId } = input
  const { tree, variables } = rebased.working
  const activeEnvironmentId = variables.environments.some((environment) => environment.id === latest.activeEnvironmentId)
    ? latest.activeEnvironmentId
    : (variables.environments[0]?.id ?? null)
  const workspace: LocalWorkspace = {
    ...latest.workspace,
    tree,
    baseTree: input.remoteTree,
    variables,
    baseVariables: input.remoteVariables,
    activeEnvironmentId,
    baseCommitId: remoteHeadId,
    localHeadId: rebased.commits.at(-1)?.id ?? remoteHeadId,
  }
  const commits = [...input.work.alreadyOnCloud, ...rebased.commits]
  if (!(await input.save(workspace, commits))) return null
  return { workspace, tree, variables, activeEnvironmentId, selectedRequestId: firstRequestId(tree), commits }
}

// Brings the cloud head into the workspace, and puts the unpushed commits and uncommitted edits of this device on top of it.
export async function pullWorkspaceChanges(deps: PullDeps): Promise<PullOutcome> {
  const { workspace } = deps
  if (!workspace.cloudId) return { kind: 'failed', message: deps.translate('failed') }
  try {
    const remote = await deps.pullCloud({ token: deps.token, cloudId: workspace.cloudId })
    if (remote.usesBranches) return { kind: 'branches' }
    const commits = await deps.listCommits(workspace.id)
    const [oldest] = unpushedCommits(commits, null)
    // An older app moved the head without moving the unpushed commits. They cannot be pushed until they are replayed.
    const commitsFollowHead = !oldest || oldest.parentIds.includes(workspace.baseCommitId ?? '')
    if (remote.headCommitId === workspace.baseCommitId && commitsFollowHead)
      return { kind: 'upToDate', message: deps.translate('upToDate') }

    const remoteTree = normalizeSharedTree(remote.tree)
    const remoteVariables = normalizeSharedVariables(remote.variables)
    const work = await findLocalWork({
      commits,
      branchId: null,
      head: {
        headId: workspace.baseCommitId,
        tree: workspace.baseTree,
        variables: normalizeSharedVariables(workspace.baseVariables),
      },
      findCloudCommit: deps.findCloudCommit,
    })

    const latest = deps.latest ? deps.latest() : deps
    if (!latest) return { kind: 'stale' }
    const rebased = rebaseLocalWork({
      work,
      working: { tree: latest.tree, variables: latest.variables },
      newBase: { tree: remoteTree, variables: remoteVariables },
      newHeadId: remote.headCommitId,
    })
    if (rebased.conflicts.length || rebased.variableConflict) {
      return {
        kind: 'conflicts',
        message: deps.translate('conflicts'),
        pending: {
          workspaceId: workspace.id,
          baseCommitId: workspace.baseCommitId,
          remoteHeadId: remote.headCommitId,
          remoteTree,
          localTree: latest.tree,
          baseTree: work.base.tree,
          conflicts: rebased.conflicts,
          remoteVariables,
          localVariables: latest.variables,
          baseVariables: work.base.variables,
          variableConflict: rebased.variableConflict,
          work,
        },
      }
    }

    const applied = await applyRebase({
      latest,
      work,
      rebased,
      remoteHeadId: remote.headCommitId,
      remoteTree,
      remoteVariables,
      save: deps.save,
    })
    if (!applied) return { kind: 'failed', message: deps.translate('saveRefused') }
    return { kind: 'applied', message: deps.translate('pulled'), applied }
  } catch (error) {
    return { kind: 'failed', message: error instanceof Error ? error.message : deps.translate('failed') }
  }
}

export type ResolveDeps = Pick<
  PullDeps,
  'workspace' | 'tree' | 'variables' | 'activeEnvironmentId' | 'translate' | 'listCommits' | 'save'
> & {
  pending: PendingMergeState
  choices: Choices
}

export type ResolveOutcome =
  | { kind: 'incomplete' }
  | { kind: 'refused'; message: string }
  | { kind: 'resolved'; message: string; applied: Applied }

// True when another process changed the workspace after the merge was compared, so applying it would undo that change.
async function changedSince(deps: ResolveDeps): Promise<boolean> {
  const { pending, workspace } = deps
  const ids = (commits: LocalCommit[]) => commits.map((commit) => commit.id).join()
  return (
    workspace.baseCommitId !== pending.baseCommitId ||
    JSON.stringify(deps.tree) !== JSON.stringify(pending.localTree) ||
    JSON.stringify(deps.variables) !== JSON.stringify(pending.localVariables) ||
    ids(unpushedCommits(await deps.listCommits(workspace.id), null)) !== ids([...pending.work.alreadyOnCloud, ...pending.work.commits])
  )
}

// Applies the user's choices to a pending merge. Nothing happens until the variables, if they conflict, have a choice.
export async function resolvePendingMerge(deps: ResolveDeps): Promise<ResolveOutcome> {
  const { pending, choices, workspace } = deps
  if (pending.variableConflict && !choices[workspaceVariablesChangeId]) return { kind: 'incomplete' }
  if (pending.workspaceId !== workspace.id) return { kind: 'refused', message: deps.translate('failed') }
  if (await changedSince(deps)) return { kind: 'refused', message: deps.translate('changed') }
  const rebased = rebaseLocalWork({
    work: pending.work,
    working: { tree: pending.localTree, variables: pending.localVariables },
    newBase: { tree: pending.remoteTree, variables: pending.remoteVariables },
    newHeadId: pending.remoteHeadId,
    choices,
  })
  const applied = await applyRebase({
    latest: { workspace, tree: pending.localTree, variables: pending.localVariables, activeEnvironmentId: deps.activeEnvironmentId },
    work: pending.work,
    rebased,
    remoteHeadId: pending.remoteHeadId,
    remoteTree: pending.remoteTree,
    remoteVariables: pending.remoteVariables,
    save: deps.save,
  })
  if (!applied) return { kind: 'refused', message: deps.translate('saveRefused') }
  return { kind: 'resolved', message: deps.translate('resolved'), applied }
}
