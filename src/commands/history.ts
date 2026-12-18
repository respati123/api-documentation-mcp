import { z } from 'zod'
import { defineCommand } from '../registry.js'
import { describeChanges } from '../sync/describe.js'
import { emptyWorkspaceVariables, normalizeWorkspaceVariables } from '../sync/desktop/lib/workspace-variables.js'
import { listCommits, readCopy } from '../sync/local.js'

const workspaceId = z.string().min(1).describe('Workspace id from workspace.list')

export const historyCommands = [
  defineCommand({
    id: 'sync.history',
    group: 'sync',
    title: 'Commit history',
    description:
      'List the commits of a workspace on this device, newest first: id, message, time, whether it was pushed, and whether it is the current head. Use a commit id with sync.diff.',
    params: z.object({ workspaceId, limit: z.number().int().min(1).max(200).default(30).describe('How many commits to return') }),
    readOnly: true,
    run: ({ workspaceId: id, limit }) => {
      const { workspace } = readCopy(id)
      const commits = listCommits(id)
      return {
        workspaceName: workspace.name,
        total: commits.length,
        headCommitId: workspace.localHeadId,
        commits: [...commits]
          .reverse()
          .slice(0, limit)
          .map((commit) => ({
            id: commit.id,
            message: commit.message,
            createdAt: commit.createdAt,
            pushed: commit.pushed,
            isHead: commit.id === workspace.localHeadId,
            isMerge: commit.parentIds.length > 1,
          })),
      }
    },
  }),
  defineCommand({
    id: 'sync.diff',
    group: 'sync',
    title: 'Show changes',
    description:
      'Describe what changed, in plain words: the uncommitted changes when no commit is given, or what one commit changed against its first parent. Item names and changed fields only, never values.',
    params: z.object({ workspaceId, commitId: z.string().min(1).optional().describe('A commit id from sync.history. Leave it out for the uncommitted changes') }),
    readOnly: true,
    run: ({ workspaceId: id, commitId }) => {
      const { workspace } = readCopy(id)
      const commits = listCommits(id)
      if (!commitId) {
        const head = commits.find((commit) => commit.id === workspace.localHeadId)
        const before = { tree: head?.tree ?? workspace.baseTree, variables: normalizeWorkspaceVariables(head?.variables ?? workspace.baseVariables) }
        return {
          from: head ? { id: head.id, message: head.message } : null,
          to: 'uncommitted changes',
          changes: describeChanges(before.tree, workspace.tree, before.variables, normalizeWorkspaceVariables(workspace.variables)),
        }
      }
      const commit = commits.find((item) => item.id === commitId)
      if (!commit) throw new Error(`Commit "${commitId}" was not found on this device. List the commits with sync.history.`)
      const parentId = commit.parentIds[0]
      const parent = parentId ? commits.find((item) => item.id === parentId) : undefined
      return {
        from: parent ? { id: parent.id, message: parent.message } : null,
        to: { id: commit.id, message: commit.message },
        // A parent that is only on the cloud is not on this device, so everything in the commit shows as added.
        ...(parentId && !parent ? { note: 'The parent commit is not on this device, so every item shows as added.' } : {}),
        changes: describeChanges(parent?.tree ?? [], commit.tree, normalizeWorkspaceVariables(parent?.variables ?? emptyWorkspaceVariables()), normalizeWorkspaceVariables(commit.variables)),
      }
    },
  }),
]
