import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { safeRequest } from '../redact.js'
import { defineCommand } from '../registry.js'
import { requestFields, requestSchema } from '../schemas.js'
import { importOpenApi, serializeOpenApi } from '../sync/desktop/lib/openapi.js'
import type { ApiNode, FolderNode } from '../sync/desktop/shared/models/api-node.model.js'
import { readCopy } from '../sync/local.js'
import type { ChangeOperation, SyncRequest } from '../types.js'
import { planPreview } from './changes.js'

const workspaceId = z.string().min(1).describe('Workspace id from workspace.list')
const maxOperations = 500

function findFolder(nodes: ApiNode[], id: string): FolderNode | undefined {
  for (const node of nodes) {
    if (node.kind !== 'folder') continue
    if (node.id === id) return node
    const inside = findFolder(node.children, id)
    if (inside) return inside
  }
  return undefined
}

// Literal secrets are hidden before anything leaves the app, as in every other command that returns requests.
function redactTree(nodes: ApiNode[]): ApiNode[] {
  return nodes.map((node) => (node.kind === 'folder' ? { ...node, children: redactTree(node.children) } : (safeRequest(node as unknown as SyncRequest) as unknown as ApiNode)))
}

function countRequests(nodes: ApiNode[]): number {
  return nodes.reduce((total, node) => total + (node.kind === 'folder' ? countRequests(node.children) : 1), 0)
}

const requestKeys = Object.keys(requestFields)

export const openApiCommands = [
  defineCommand({
    id: 'openapi.export',
    group: 'openapi',
    title: 'Export OpenAPI',
    description:
      'Export the requests of a workspace, or of one folder, as an OpenAPI 3 document in JSON or YAML text. Literal secrets are hidden. Nothing is written to disk: save the returned text where it is needed.',
    params: z.object({
      workspaceId,
      folderId: z.string().min(1).optional().describe('Export only this folder. Leave it out for the whole workspace'),
      format: z.enum(['json', 'yaml']).default('json'),
    }),
    readOnly: true,
    run: ({ workspaceId: id, folderId, format }) => {
      const { workspace } = readCopy(id)
      const folder = folderId ? findFolder(workspace.tree, folderId) : undefined
      if (folderId && !folder) throw new Error(`Folder "${folderId}" was not found.`)
      const tree = folder ? folder.children : workspace.tree
      return { format, requestCount: countRequests(tree), text: serializeOpenApi(redactTree(tree), folder?.name ?? workspace.name, format) }
    },
  }),
  defineCommand({
    id: 'openapi.import_preview',
    group: 'openapi',
    title: 'Preview an OpenAPI import',
    description:
      'Turn an OpenAPI 3 document (JSON or YAML text) into folders and requests, and return a preview like changes.preview. Nothing is changed. Show the preview to the user, then call changes.apply only after they approve it.',
    params: z.object({
      workspaceId,
      parentId: z.string().min(1).nullable().default(null).describe('Folder id to import into, or null for the top level'),
      spec: z.string().min(2).max(5_000_000).describe('The OpenAPI document as text'),
    }),
    readOnly: true,
    run: ({ workspaceId: id, parentId, spec }) => {
      const imported = importOpenApi(spec)
      const operations: ChangeOperation[] = []
      const walk = (nodes: ApiNode[], parent: string | null) => {
        for (const node of nodes) {
          if (node.kind === 'folder') {
            const folderId = randomUUID()
            operations.push({ action: 'create_folder', id: folderId, parentId: parent, name: node.name })
            walk(node.children, folderId)
            continue
          }
          const fields = Object.fromEntries(requestKeys.flatMap((key) => (key in node && (node as Record<string, unknown>)[key] !== undefined ? [[key, (node as Record<string, unknown>)[key]]] : [])))
          const parsed = requestSchema.safeParse(fields)
          if (!parsed.success) {
            const reasons = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'request'}: ${issue.message}`).join('; ')
            throw new Error(`The request "${node.name}" cannot be imported: ${reasons}`)
          }
          operations.push({ action: 'create_request', parentId: parent, request: parsed.data })
        }
      }
      walk(imported.tree, parentId)
      if (!operations.length) throw new Error('The document has no requests to import.')
      if (operations.length > maxOperations) throw new Error(`The document has ${operations.length} items. Import at most ${maxOperations} at a time.`)
      return {
        ...planPreview(id, operations),
        source: { title: imported.title, requestCount: imported.requestCount, schemasSkipped: imported.schemasSkipped },
      }
    },
  }),
]
