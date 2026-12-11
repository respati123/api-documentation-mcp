// Stands in for the desktop app's feature index: only what the copied sync files import.
import type { ApiNode } from '../../shared/models/api-node.model.js'

export { normalizeSharedTree, normalizeSharedVariables, normalizeTree } from './lib/tree-normalize.js'

export function firstRequestId(nodes: ApiNode[]): string {
  for (const node of nodes) {
    if (node.kind === 'request') return node.id
    const nested = firstRequestId(node.children)
    if (nested) return nested
  }
  return ''
}
