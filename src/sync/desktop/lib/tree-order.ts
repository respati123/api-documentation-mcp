import type { ApiNode } from '../shared/models/api-node.model.js'

// Moves the given ids so their order among siblings follows the preferred tree. Each one goes right after its nearest earlier
// sibling in that tree that sits in the same list, or first when there is none. Ids not in `moved` keep their place.
export function followTreeOrder(lists: Map<string, string[]>, preferred: ApiNode[], moved: Set<string>): void {
  function placeSiblings(nodes: ApiNode[]) {
    nodes.forEach((node, index) => {
      const list = moved.has(node.id) ? [...lists.values()].find((ids) => ids.includes(node.id)) : undefined
      if (list) {
        list.splice(list.indexOf(node.id), 1)
        const previous = nodes
          .slice(0, index)
          .reverse()
          .find((sibling) => list.includes(sibling.id))
        list.splice(previous ? list.indexOf(previous.id) + 1 : 0, 0, node.id)
      }
      if (node.kind === 'folder') placeSiblings(node.children)
    })
  }
  placeSiblings(preferred)
}
