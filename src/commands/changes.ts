import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { applyOperations } from '../operations.js'
import { defineCommand } from '../registry.js'
import { previewLifetimeMs, previewStore } from '../previews.js'
import { hashRaw, readWorkspace, updateWorkspace } from '../store.js'
import { operationSchema } from '../schemas.js'
import type { ChangeOperation, PlannedChange } from '../types.js'

// changes.apply refuses a preview if the workspace changed since it was made.
const previews = previewStore<PlannedChange>('change-previews')

// Validates a batch against the workspace and saves it as a preview that changes.apply can apply. Nothing is changed here.
export function planPreview(id: string, operations: ChangeOperation[]) {
  const { raw, workspace } = readWorkspace(id)
  if (workspace.role === 'viewer') throw new Error('This workspace is read-only for the current account.')
  const result = applyOperations(structuredClone(workspace.tree), operations)
  const previewId = randomUUID()
  const plan: PlannedChange = {
    id: previewId,
    workspaceId: id,
    sourceHash: hashRaw(raw),
    operations,
    nextTree: result.tree,
    summary: result.summary,
    includesDelete: operations.some((operation) => operation.action === 'delete_node'),
    expiresAt: Date.now() + previewLifetimeMs,
  }
  previews.save(plan)
  return {
    previewId,
    workspaceId: id,
    workspaceName: workspace.name,
    changes: result.summary,
    deletesItems: plan.includesDelete,
    expiresInSeconds: previewLifetimeMs / 1000,
  }
}

export const changeCommands = [
  defineCommand({
    id: 'changes.preview',
    group: 'changes',
    title: 'Preview collection changes (folders and requests)',
    description:
      'The way to create, rename, move, or delete folders and requests in a collection. Actions: create_folder, rename_folder, create_request, update_request, move_node, deprecate_request, delete_node. Validates the batch and returns sanitized before/after data without changing anything. Show the preview to the user, then call changes.apply only after they approve it.',
    params: z.object({ workspaceId: z.string().min(1), operations: z.array(operationSchema).min(1).max(100) }),
    readOnly: true,
    run: ({ workspaceId: id, operations }) => planPreview(id, operations),
  }),
  defineCommand({
    id: 'changes.apply',
    group: 'changes',
    title: 'Apply previewed changes',
    description: 'Apply a batch returned by changes.preview. Only call after the user approved that exact preview. Requires confirmDelete=true when the batch deletes anything.',
    params: z.object({ previewId: z.uuid(), confirmDelete: z.boolean().default(false) }),
    readOnly: false,
    destructive: true,
    run: ({ previewId, confirmDelete }) => {
      const plan = previews.load(previewId)
      if (!plan) throw new Error('This preview expired or was not found. Run changes.preview again.')
      if (plan.includesDelete && !confirmDelete) {
        throw new Error('This batch includes deletion. Ask the user to confirm the listed deletions, then retry with confirmDelete=true.')
      }
      const updated = updateWorkspace(plan.workspaceId, (workspace, raw) => {
        if (hashRaw(raw) !== plan.sourceHash) {
          throw new Error('The workspace changed after this preview. Run changes.preview again to avoid overwriting newer edits.')
        }
        return { ...workspace, tree: structuredClone(plan.nextTree) }
      })
      previews.remove(previewId)
      return { applied: true, workspaceId: plan.workspaceId, workspaceName: updated.name, changes: plan.summary }
    },
  }),
]
