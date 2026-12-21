import { normalizeSharedTree, normalizeSharedVariables, normalizeTree } from '../../collection/index.js'
import { rebaseOntoCloudHead, sharedCommitOf } from '../lib/push-commits.js'
import type { CloudWorkspaceRecord } from '../models/cloud-workspace.model.js'
import { ApiError } from '../../../lib/api.js'
import { stripLocalFilePaths } from '../../../lib/merge.js'
import { normalizeWorkspaceVariables, shareableWorkspaceVariables } from '../../../lib/workspace-variables.js'
import type { ApiNode } from '../../../shared/models/api-node.model.js'

// Everything the push needs from its caller. Storage and network are passed in, so the flow can be tested as it is.
export type PushDeps = {
  token: string
  role: 'owner' | 'editor' | 'viewer' | null | undefined
  // The workspace as it was when Push was pressed. It says what to send.
  workspace: LocalWorkspace
  // The same workspace as it is now, with what was typed while the cloud answered. It is what gets saved.
  current: () => LocalWorkspace
  translate: (key: 'viewer' | 'nothing' | 'conflictOnCloud' | 'conflictPublished' | 'pushed' | 'failed' | 'saveRefused') => string
  listCommits: (workspaceId: string) => Promise<LocalCommit[]>
  // False when the app refused the save, because the workspace changed outside it.
  saveWorkspace: (workspace: LocalWorkspace) => Promise<boolean>
  saveCommit: (workspaceId: string, commit: LocalCommit) => Promise<void>
  createCloud: (input: { token: string; name: string; tree: ApiNode[]; variables: unknown }) => Promise<CloudWorkspaceRecord>
  push: (input: { token: string; cloudId: string; commits: LocalCommit[] }) => Promise<string>
}

export type PublishedInfo = { workspace: LocalWorkspace; cloud: CloudWorkspaceRecord; rebased: LocalCommit[] }

export type PushOutcome =
  | { kind: 'refused'; message: string }
  | { kind: 'nothing'; message: string }
  | { kind: 'pushed'; message: string; workspace: LocalWorkspace; pushed: LocalCommit[]; published: PublishedInfo | null }
  | { kind: 'conflict'; message: string; reason: string; workspaceAlreadyOnCloud: boolean; published: PublishedInfo | null }
  | { kind: 'error'; message: string; published: PublishedInfo | null }

// Sends the workspace's unpushed commits. A workspace that is not on the cloud yet is published first.
export async function pushWorkspaceCommits(deps: PushDeps): Promise<PushOutcome> {
  if (deps.role === 'viewer') return { kind: 'refused', message: deps.translate('viewer') }
  const onCloud = Boolean(deps.workspace.cloudId)
  let published: PublishedInfo | null = null
  try {
    const commits = await deps.listCommits(deps.workspace.id)
    let pending = commits.filter((commit) => !commit.pushed)
    if (!pending.length) return { kind: 'nothing', message: deps.translate('nothing') }

    let cloudId = deps.workspace.cloudId
    let target = deps.workspace
    if (!cloudId) {
      const baseVariables = shareableWorkspaceVariables(
        normalizeWorkspaceVariables(deps.workspace.baseVariables ?? deps.workspace.variables),
      )
      const cloud = await deps.createCloud({
        token: deps.token,
        name: deps.workspace.name,
        tree: stripLocalFilePaths(deps.workspace.baseTree),
        variables: baseVariables,
      })
      cloudId = cloud.id
      const cloudBaseTree = normalizeSharedTree(cloud.tree ?? [])
      const cloudBaseVariables = normalizeSharedVariables(cloud.variables ?? baseVariables)
      target = {
        ...deps.current(),
        cloudId,
        role: 'owner',
        baseTree: cloudBaseTree,
        baseVariables: cloudBaseVariables,
        baseCommitId: cloud.headCommitId,
      }
      if (!(await deps.saveWorkspace(target))) {
        const rebased = rebaseOntoCloudHead(pending, cloud.headCommitId)
        return { kind: 'error', message: deps.translate('saveRefused'), published: { workspace: target, cloud, rebased } }
      }
      pending = rebaseOntoCloudHead(pending, cloud.headCommitId)
      await Promise.all(pending.map((commit) => deps.saveCommit(deps.workspace.id, commit)))
      published = { workspace: target, cloud, rebased: pending }
    }

    // The server accepts only a chain that starts at its head. Commits already folded into a later merge are not sent.
    const start = pending.reduce((found, commit, index) => (commit.parentIds.includes(target.baseCommitId ?? '') ? index : found), 0)
    // An older app moved the head without moving the unpushed commits. Sending only the newer ones would undo the pull.
    const behind = start > 0 && (pending[start]?.parentIds.length ?? 0) < 2 && !pending[0]?.parentIds.includes(target.baseCommitId ?? '')
    if (behind) {
      const message = deps.translate('conflictOnCloud')
      return { kind: 'conflict', message, reason: message, workspaceAlreadyOnCloud: true, published }
    }
    const headCommitId = await deps.push({
      token: deps.token,
      cloudId,
      commits: pending
        .slice(start)
        .map((commit) =>
          sharedCommitOf(commit, (value) => shareableWorkspaceVariables(normalizeWorkspaceVariables(value)), stripLocalFilePaths),
        ),
    })
    const pushed = pending.map((commit) => ({ ...commit, pushed: true }))
    await Promise.all(pushed.map((commit) => deps.saveCommit(deps.workspace.id, commit)))

    const last = pending[pending.length - 1]
    const now = deps.current()
    const updated: LocalWorkspace = {
      ...now,
      cloudId,
      role: target.role,
      baseTree: last ? normalizeTree(last.tree) : now.baseTree,
      baseVariables: normalizeSharedVariables(last?.variables ?? deps.workspace.baseVariables),
      baseCommitId: headCommitId,
      localHeadId: headCommitId,
    }
    // The commits are already on the cloud. Only the local record was refused, so the outcome says so.
    if (!(await deps.saveWorkspace(updated))) return { kind: 'error', message: deps.translate('saveRefused'), published }
    return { kind: 'pushed', message: deps.translate('pushed'), workspace: updated, pushed, published }
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      return {
        kind: 'conflict',
        message: deps.translate(onCloud ? 'conflictOnCloud' : 'conflictPublished'),
        reason: error.message,
        workspaceAlreadyOnCloud: onCloud,
        published,
      }
    }
    return { kind: 'error', message: error instanceof Error ? error.message : deps.translate('failed'), published }
  }
}
