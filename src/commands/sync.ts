// Commit, pull and push. The decisions are the desktop app's own workflows (src/sync/desktop); this file feeds them.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { previewLifetimeMs, previewStore } from '../previews.js'
import { defineCommand } from '../registry.js'
import { assertCanEdit, hashRaw } from '../store.js'
import { type Cloud, openCloud, type RemoteHead } from '../sync/cloud.js'
import { describeChanges, describeConflicts } from '../sync/describe.js'
import { normalizeSharedTree, normalizeSharedVariables } from '../sync/desktop/features/collection/index.js'
import { type PullDeps, pullWorkspaceChanges, resolvePendingMerge } from '../sync/desktop/features/sync/workflows/pull-workflow.js'
import { pushWorkspaceCommits } from '../sync/desktop/features/sync/workflows/push-workflow.js'
import { normalizeWorkspaceVariables, shareableWorkspaceVariables } from '../sync/desktop/lib/workspace-variables.js'
import { listCommits, readCopy, saveCommit, workspaceWriter } from '../sync/local.js'

const workspaceId = z.string().min(1).describe('Workspace id from workspace.list')

type PushPreview = { id: string; expiresAt: number; workspaceId: string; rowHash: string; commitIds: string[]; remoteHeadId: string | null }
type ResolvePreview = { id: string; expiresAt: number; workspaceId: string; rowHash: string; remoteHeadId: string; choices: Record<string, 'local' | 'remote'> }
const pushPreviews = previewStore<PushPreview>('push-previews')
const resolvePreviews = previewStore<ResolvePreview>('resolve-previews')

const pullMessages = {
  upToDate: 'Already up to date.',
  conflicts: 'The same items changed on this device and on the cloud. Nothing was changed.',
  failed: 'The pull failed.',
  pulled: 'Pulled the cloud changes.',
  resolved: 'Conflicts resolved. Push when ready.',
  changed: 'The workspace changed since it was compared, so nothing was saved. Run sync.pull again.',
  saveRefused: 'The workspace changed in the desktop app while this ran, so nothing was saved. Try again.',
}
const pushMessages = {
  viewer: 'This account can only view the workspace.',
  nothing: 'There is nothing to push. Commit first.',
  conflictOnCloud: 'The cloud has newer changes. Pull first, then push.',
  conflictPublished: 'The workspace was published, but its commits were refused. Pull, then push.',
  pushed: 'Pushed.',
  failed: 'The push failed.',
  saveRefused: 'The workspace changed in the desktop app while this ran. Check its status before trying again.',
}

// What the last commit holds, which uncommitted changes are measured against.
function committed(workspace: LocalWorkspace, commits: LocalCommit[]) {
  const head = commits.find((commit) => commit.id === workspace.localHeadId)
  return { tree: head?.tree ?? workspace.baseTree, variables: normalizeWorkspaceVariables(head?.variables ?? workspace.baseVariables) }
}

function uncommitted(workspace: LocalWorkspace, commits: LocalCommit[]): string[] {
  const last = committed(workspace, commits)
  return describeChanges(last.tree, workspace.tree, last.variables, normalizeWorkspaceVariables(workspace.variables))
}

function open(id: string) {
  const { raw, workspace } = readCopy(id)
  return { raw, workspace, commits: listCommits(id) }
}

// The cloud side of a published workspace, refused where these commands must not act.
async function remoteOf(cloud: Cloud, workspace: LocalWorkspace): Promise<RemoteHead> {
  if (!workspace.cloudId) throw new Error('This workspace is not on the cloud yet. sync.push_preview publishes it.')
  if (workspace.accountId && workspace.accountId !== cloud.user.id) throw new Error(`This workspace belongs to another account than ${cloud.user.email}. Sign in with its owner.`)
  const remote = await cloud.pull(workspace.cloudId)
  if (remote.usesBranches) throw new Error('This workspace syncs its collections by branch. Use the desktop app for it.')
  return remote
}

// Runs the app's pull. Rewritten commits are written together with the workspace, so a refused save leaves nothing behind.
function pullDeps(raw: string, workspace: LocalWorkspace, remote: RemoteHead, cloud: Cloud, dryRun: boolean): PullDeps {
  const write = workspaceWriter(raw)
  return {
    token: cloud.token,
    workspace,
    tree: workspace.tree,
    variables: normalizeWorkspaceVariables(workspace.variables),
    activeEnvironmentId: workspace.activeEnvironmentId ?? null,
    translate: (key) => pullMessages[key],
    pullCloud: async () => remote,
    findCloudCommit: async (commitId) => {
      const commit = await cloud.commit(workspace.cloudId ?? '', commitId)
      return commit && { tree: normalizeSharedTree(commit.tree), variables: normalizeSharedVariables(commit.variables) }
    },
    listCommits: async (id) => listCommits(id),
    save: async (next, commits) => !dryRun && write(next, commits),
  }
}

async function pendingConflicts(id: string) {
  const { raw, workspace } = readCopy(id)
  const cloud = await openCloud()
  const remote = await remoteOf(cloud, workspace)
  // A dry run saves nothing, so a pull without conflicts is left for sync.pull to apply.
  const outcome = await pullWorkspaceChanges(pullDeps(raw, workspace, remote, cloud, true))
  if (outcome.kind === 'failed' && outcome.message !== pullMessages.saveRefused) throw new Error(outcome.message)
  if (outcome.kind !== 'conflicts') throw new Error('There are no conflicts to resolve. Run sync.pull.')
  return { raw, workspace, remote, cloud, pending: outcome.pending }
}

async function pushPlan(id: string) {
  const { raw, workspace, commits } = open(id)
  assertCanEdit(workspace)
  const pending = commits.filter((commit) => !commit.pushed)
  if (!pending.length) throw new Error(pushMessages.nothing)
  const cloud = await openCloud()
  const remote = workspace.cloudId ? await remoteOf(cloud, workspace) : null
  if (remote?.role === 'viewer') throw new Error(pushMessages.viewer)
  if (remote && remote.headCommitId !== workspace.baseCommitId) throw new Error(pushMessages.conflictOnCloud)
  return { raw, workspace, commits, pending, cloud, remote }
}

export const syncCommands = [
  defineCommand({
    id: 'sync.status',
    group: 'sync',
    title: 'Sync status',
    description: 'Show uncommitted changes and unpushed commits of a workspace, and whether the cloud has newer changes.',
    params: z.object({ workspaceId }),
    readOnly: true,
    run: async ({ workspaceId: id }) => {
      const { workspace, commits } = open(id)
      let cloudState = 'This workspace is not on the cloud yet.'
      if (workspace.cloudId) {
        cloudState = await openCloud()
          .then((cloud) => remoteOf(cloud, workspace))
          .then((remote) => (remote.headCommitId === workspace.baseCommitId ? 'The cloud has nothing new.' : 'The cloud has newer changes. Pull before pushing.'))
          .catch((error: Error) => `The cloud could not be checked: ${error.message}`)
      }
      return {
        workspaceName: workspace.name,
        uncommittedChanges: uncommitted(workspace, commits),
        unpushedCommits: commits.filter((commit) => !commit.pushed).map((commit) => ({ message: commit.message, createdAt: commit.createdAt })),
        cloud: cloudState,
      }
    },
  }),
  defineCommand({
    id: 'sync.commit',
    group: 'sync',
    title: 'Commit changes',
    description: 'Commit every uncommitted change of a workspace on this device. Nothing is sent to the cloud.',
    params: z.object({ workspaceId, message: z.string().trim().min(1).max(200).describe('What changed, in a few words') }),
    readOnly: false,
    run: ({ workspaceId: id, message }) => {
      const { raw, workspace, commits } = open(id)
      assertCanEdit(workspace)
      const changes = uncommitted(workspace, commits)
      // A workspace that was never published may have nothing "changed" yet, and still needs a first commit to be pushed.
      const firstPublish = !workspace.cloudId && commits.length === 0
      if (!changes.length && !firstPublish) throw new Error('There is nothing to commit.')
      const commit: LocalCommit = {
        id: randomUUID(),
        parentIds: workspace.localHeadId ? [workspace.localHeadId] : [],
        message,
        tree: workspace.tree,
        variables: shareableWorkspaceVariables(normalizeWorkspaceVariables(workspace.variables)),
        createdAt: new Date().toISOString(),
        pushed: false,
      }
      if (!workspaceWriter(raw)({ ...workspace, localHeadId: commit.id }, [commit])) throw new Error(pullMessages.saveRefused)
      return { committed: true, message, changes }
    },
  }),
  defineCommand({
    id: 'sync.pull',
    group: 'sync',
    title: 'Pull cloud changes',
    description: 'Bring the cloud changes into a workspace. Uncommitted changes and unpushed commits stay on top. When an item changed on both sides, nothing changes and the conflicts are returned.',
    params: z.object({ workspaceId }),
    readOnly: false,
    run: async ({ workspaceId: id }) => {
      const { raw, workspace } = readCopy(id)
      const cloud = await openCloud()
      const remote = await remoteOf(cloud, workspace)
      const outcome = await pullWorkspaceChanges(pullDeps(raw, { ...workspace, role: remote.role }, remote, cloud, false))
      if (outcome.kind === 'conflicts') return { state: 'conflicts', message: outcome.message, conflicts: describeConflicts(outcome.pending) }
      if (outcome.kind === 'failed') throw new Error(outcome.message)
      if (outcome.kind === 'stale') throw new Error(pullMessages.saveRefused)
      if (outcome.kind === 'branches') throw new Error('This workspace syncs its collections by branch. Use the desktop app for it.')
      if (outcome.kind === 'upToDate') return { state: 'upToDate', message: outcome.message }
      return {
        state: 'applied',
        message: outcome.message,
        changes: describeChanges(workspace.tree, outcome.applied.tree, normalizeWorkspaceVariables(workspace.variables), outcome.applied.variables),
      }
    },
  }),
  defineCommand({
    id: 'sync.resolve_preview',
    group: 'sync',
    title: 'Preview conflict resolution',
    description: 'Check one choice per conflict listed by sync.pull without changing anything. Show the user each item, your choice and why, and what is lost, then wait for approval before sync.resolve.',
    params: z.object({
      workspaceId,
      choices: z.array(z.object({ id: z.string().min(1).describe('Conflict id from sync.pull'), use: z.enum(['local', 'cloud']) })).min(1),
    }),
    readOnly: true,
    run: async ({ workspaceId: id, choices }) => {
      const { raw, workspace, remote, pending } = await pendingConflicts(id)
      const conflicts = describeConflicts(pending)
      const picked = new Map(choices.map((choice) => [choice.id, choice.use]))
      const missing = conflicts.filter((conflict) => !picked.has(conflict.id)).map((conflict) => conflict.item)
      if (missing.length) throw new Error(`Choose a side for: ${missing.join('; ')}`)
      const unknown = [...picked.keys()].filter((key) => !conflicts.some((conflict) => conflict.id === key))
      if (unknown.length) throw new Error(`Not a conflict: ${unknown.join(', ')}`)
      const preview: ResolvePreview = {
        id: randomUUID(),
        expiresAt: Date.now() + previewLifetimeMs,
        workspaceId: id,
        rowHash: hashRaw(raw),
        remoteHeadId: remote.headCommitId,
        choices: Object.fromEntries([...picked].map(([key, use]) => [key, use === 'cloud' ? 'remote' : 'local'])),
      }
      resolvePreviews.save(preview)
      return {
        previewId: preview.id,
        workspaceName: workspace.name,
        decisions: conflicts.map((conflict) => {
          const use = picked.get(conflict.id)
          return { item: conflict.item, keep: use, consequence: use === 'local' ? conflict.ifYouKeepLocal : conflict.ifYouKeepCloud }
        }),
        expiresInSeconds: previewLifetimeMs / 1000,
      }
    },
  }),
  defineCommand({
    id: 'sync.resolve',
    group: 'sync',
    title: 'Apply conflict resolution',
    description: 'Apply the choices from sync.resolve_preview. Only call after the user approved that exact preview.',
    params: z.object({ previewId: z.uuid() }),
    readOnly: false,
    destructive: true,
    run: async ({ previewId }) => {
      const preview = resolvePreviews.load(previewId)
      if (!preview) throw new Error('This preview expired or was not found. Run sync.resolve_preview again.')
      const { raw, workspace, remote, cloud, pending } = await pendingConflicts(preview.workspaceId)
      if (hashRaw(raw) !== preview.rowHash || remote.headCommitId !== preview.remoteHeadId) {
        throw new Error('The workspace or the cloud changed after the preview. Run sync.pull and preview again.')
      }
      const deps = pullDeps(raw, workspace, remote, cloud, false)
      const outcome = await resolvePendingMerge({ ...deps, pending, choices: preview.choices })
      if (outcome.kind !== 'resolved') throw new Error(outcome.kind === 'refused' ? outcome.message : 'Every conflict needs a choice.')
      resolvePreviews.remove(previewId)
      return { resolved: true, message: outcome.message }
    },
  }),
  defineCommand({
    id: 'sync.push_preview',
    group: 'sync',
    title: 'Preview push',
    description: 'Show what a push would send, to which account and server, without sending it. Show it to the user and wait for approval before sync.push.',
    params: z.object({ workspaceId }),
    readOnly: true,
    run: async ({ workspaceId: id }) => {
      const { raw, workspace, commits, pending, cloud, remote } = await pushPlan(id)
      const last = pending[pending.length - 1]
      const preview: PushPreview = {
        id: randomUUID(),
        expiresAt: Date.now() + previewLifetimeMs,
        workspaceId: id,
        rowHash: hashRaw(raw),
        commitIds: pending.map((commit) => commit.id),
        remoteHeadId: remote?.headCommitId ?? null,
      }
      pushPreviews.save(preview)
      return {
        previewId: preview.id,
        workspaceName: workspace.name,
        account: cloud.user.email,
        server: cloud.server,
        publishesNewCloudWorkspace: !remote,
        ...(remote ? {} : { warning: `This creates a new cloud workspace "${workspace.name}" on ${cloud.server}, owned by ${cloud.user.email}, and uploads its requests and variables. Secret values are not uploaded.` }),
        commits: pending.map((commit) => ({ message: commit.message, createdAt: commit.createdAt })),
        changes: describeChanges(
          remote ? normalizeSharedTree(remote.tree) : [],
          normalizeSharedTree(last.tree),
          normalizeSharedVariables(remote?.variables),
          normalizeSharedVariables(last.variables),
        ),
        notIncluded: uncommitted(workspace, commits),
        expiresInSeconds: previewLifetimeMs / 1000,
      }
    },
  }),
  defineCommand({
    id: 'sync.push',
    group: 'sync',
    title: 'Push previewed commits',
    description: 'Send the commits shown by sync.push_preview. Only call after the user approved that exact preview. Publishing a new cloud workspace also needs confirmPublish=true.',
    params: z.object({ previewId: z.uuid(), confirmPublish: z.boolean().default(false).describe('True only after the user agreed to create a new cloud workspace') }),
    readOnly: false,
    destructive: true,
    run: async ({ previewId, confirmPublish }) => {
      const preview = pushPreviews.load(previewId)
      if (!preview) throw new Error('This preview expired or was not found. Run sync.push_preview again.')
      const { raw, workspace, pending, cloud, remote } = await pushPlan(preview.workspaceId)
      const same = hashRaw(raw) === preview.rowHash && (remote?.headCommitId ?? null) === preview.remoteHeadId && JSON.stringify(pending.map((commit) => commit.id)) === JSON.stringify(preview.commitIds)
      if (!same) throw new Error('The workspace or the cloud changed after the preview. Run sync.push_preview again.')
      if (!remote && !confirmPublish) throw new Error('This creates a new cloud workspace. Ask the user to confirm that, then retry with confirmPublish=true.')
      const write = workspaceWriter(raw)
      const outcome = await pushWorkspaceCommits({
        token: cloud.token,
        role: remote?.role ?? workspace.role,
        workspace,
        // One command, one snapshot: the writer refuses the save if the app changed the workspace meanwhile.
        current: () => ({ ...workspace, variables: normalizeWorkspaceVariables(workspace.variables) }),
        translate: (key) => pushMessages[key],
        listCommits: async (id) => listCommits(id),
        saveWorkspace: async (next) => write(next),
        saveCommit: async (id, commit) => saveCommit(id, commit),
        createCloud: ({ name, tree, variables }) => cloud.create({ name, tree, variables }),
        push: ({ cloudId, commits }) => cloud.push(cloudId, commits),
      })
      pushPreviews.remove(previewId)
      if (outcome.kind !== 'pushed') throw new Error(outcome.kind === 'conflict' ? `${outcome.message} (${outcome.reason})` : outcome.message)
      return { pushed: true, commits: outcome.pushed.length, published: Boolean(outcome.published) }
    },
  }),
]
