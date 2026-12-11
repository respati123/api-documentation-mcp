// Plain-language descriptions of changes and conflicts, so a person can decide without reading JSON.
import { safeRequest } from '../redact.js'
import type { SyncRequest } from '../types.js'
import type { SyncConflict } from './desktop/lib/merge.js'
import { getWorkspaceChanges } from './desktop/lib/workspace-changes.js'
import { shareableWorkspaceVariables, type WorkspaceVariables, workspaceVariablesChangeId } from './desktop/lib/workspace-variables.js'
import type { ApiNode } from './desktop/shared/models/api-node.model.js'

const fieldNames: Record<string, string> = {
  name: 'name',
  method: 'method',
  url: 'URL',
  headers: 'headers',
  params: 'query parameters',
  pathParams: 'path parameters',
  auth: 'authorization',
  body: 'body',
  bodyMode: 'body',
  bodyFields: 'body',
  bodyVariables: 'body',
  bodyMimeType: 'body',
  bodyFileName: 'body',
  documentation: 'documentation',
  preScript: 'scripts',
  postScript: 'scripts',
  responses: 'response examples',
  openApiSchemas: 'schemas',
  deprecated: 'deprecation',
  deprecationReason: 'deprecation',
}

type Located = { node: ApiNode; folder: string; parentId: string }

function locate(tree: ApiNode[], folder = '', parentId = '', found = new Map<string, Located>()): Map<string, Located> {
  for (const node of tree) {
    found.set(node.id, { node, folder, parentId })
    if (node.kind === 'folder') locate(node.children, folder ? `${folder} / ${node.name}` : node.name, node.id, found)
  }
  return found
}

function changedFields(before: Located, after: Located): string[] {
  const left = before.node as unknown as Record<string, unknown>
  const right = after.node as unknown as Record<string, unknown>
  const fields = new Set<string>()
  for (const key of Object.keys(fieldNames)) {
    if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) fields.add(fieldNames[key])
  }
  if (before.parentId !== after.parentId) fields.add('folder (moved)')
  return [...fields]
}

const label = ({ node, folder }: Located) => `${node.kind === 'request' ? `Request "${node.method} ${node.name}"` : `Folder "${node.name}"`}${folder ? ` in ${folder}` : ''}`

function variableNames(before: WorkspaceVariables, after: WorkspaceVariables): string[] {
  const rows = (value: WorkspaceVariables) => {
    const shared = shareableWorkspaceVariables(value)
    return new Map([
      ...shared.globals.map((item) => [`${item.name} (global)`, JSON.stringify(item)] as const),
      ...shared.environments.flatMap((environment) => [
        [`environment ${environment.name}`, environment.name] as const,
        ...environment.variables.map((item) => [`${item.name} (${environment.name})`, JSON.stringify(item)] as const),
      ]),
    ])
  }
  const left = rows(before)
  const right = rows(after)
  return [...new Set([...left.keys(), ...right.keys()])].filter((key) => left.get(key) !== right.get(key))
}

export function describeChanges(baseTree: ApiNode[], tree: ApiNode[], baseVariables: WorkspaceVariables, variables: WorkspaceVariables): string[] {
  const before = locate(baseTree)
  const after = locate(tree)
  return getWorkspaceChanges(baseTree, tree, baseVariables, variables).map((change) => {
    if (change.id === workspaceVariablesChangeId) return `Variables changed: ${variableNames(baseVariables, variables).join(', ')}`
    const was = before.get(change.id)
    const now = after.get(change.id)
    const entry = now ?? was
    if (!entry) return `${change.status} ${change.name}`
    if (!was) return `Added: ${label(entry)}`
    if (!now) return `Deleted: ${label(entry)}`
    const fields = changedFields(was, now)
    return `Changed: ${label(entry)} (${fields.length ? fields.join(', ') : 'order'})`
  })
}

function sideSummary(base: Located | undefined, side: Located | undefined): { text: string; lost: string } {
  if (!side) return { text: 'deleted it', lost: 'the deletion is undone' }
  if (!base) return { text: 'added it', lost: 'that version is dropped' }
  const fields = changedFields(base, side).join(', ') || 'order'
  return { text: `changed ${fields}`, lost: `the change to ${fields} is lost` }
}

const redacted = (entry: Located | undefined) => (!entry ? null : entry.node.kind === 'request' ? safeRequest(entry.node as unknown as SyncRequest) : { kind: 'folder', name: entry.node.name })

export function describeConflicts(pending: {
  baseTree: ApiNode[]
  localTree: ApiNode[]
  remoteTree: ApiNode[]
  conflicts: SyncConflict[]
  baseVariables: WorkspaceVariables
  localVariables: WorkspaceVariables
  remoteVariables: WorkspaceVariables
  variableConflict: boolean
}) {
  const base = locate(pending.baseTree)
  const local = locate(pending.localTree)
  const remote = locate(pending.remoteTree)
  const conflicts = pending.conflicts.map(({ id }) => {
    const entry = local.get(id) ?? remote.get(id) ?? base.get(id)
    const mine = sideSummary(base.get(id), local.get(id))
    const theirs = sideSummary(base.get(id), remote.get(id))
    return {
      id,
      item: entry ? label(entry) : id,
      onThisDevice: mine.text,
      onCloud: theirs.text,
      ifYouKeepLocal: `On the cloud side, ${theirs.lost}.`,
      ifYouKeepCloud: `On this device, ${mine.lost}.`,
      details: { before: redacted(base.get(id)), local: redacted(local.get(id)), cloud: redacted(remote.get(id)) },
    }
  })
  if (!pending.variableConflict) return conflicts
  const mine = variableNames(pending.baseVariables, pending.localVariables).join(', ')
  const theirs = variableNames(pending.baseVariables, pending.remoteVariables).join(', ')
  return [
    ...conflicts,
    {
      id: workspaceVariablesChangeId,
      item: 'Workspace variables (one choice for all of them)',
      onThisDevice: `changed ${mine}`,
      onCloud: `changed ${theirs}`,
      ifYouKeepLocal: `The cloud changes to ${theirs} are lost.`,
      ifYouKeepCloud: `Your changes to ${mine} are lost.`,
      details: null,
    },
  ]
}
