import type { SyncFolder, SyncRequest, SyncTreeNode } from './types.js'
import { isFolder } from './tree.js'
import { redactRequest, redactText } from './redaction.js'

// The rules are in redaction.ts, a copy of the cloud server's. This file shapes what the CLI shows.
export { isSensitiveName, maskValue as maskSecret, redactText as sanitizeUrl } from './redaction.js'

// A response body is shown indented.
export function redactBody(value: string): string {
  const safe = redactText(value)
  try {
    return JSON.stringify(JSON.parse(safe), null, 2)
  } catch {
    return safe
  }
}

export function safeRequest(request: SyncRequest): SyncRequest {
  const safe = redactRequest(request)
  return {
    ...safe,
    ...(safe.bodyFields ? { bodyFields: safe.bodyFields.map((field) => ({ ...field, filePath: undefined })) } : {}),
    bodyPath: undefined,
  }
}

export function safeTree(nodes: SyncTreeNode[]): unknown[] {
  return nodes.map((node) =>
    isFolder(node)
      ? { id: node.id, kind: node.kind, name: node.name, children: safeTree(node.children) }
      : { id: node.id, kind: node.kind, name: node.name, method: node.method, url: redactText(node.url), deprecated: node.deprecated === true },
  )
}

export function summarize(node: SyncTreeNode | undefined): unknown {
  if (!node) return undefined
  return isFolder(node) ? ({ id: node.id, kind: node.kind, name: node.name, childCount: (node as SyncFolder).children.length }) : safeRequest(node)
}
