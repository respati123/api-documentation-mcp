// The desktop app declares these globally (its env.d.ts). The copied files use them without an import.
type LocalWorkspace = {
  id: string
  cloudId: string | null
  name: string
  tree: import('./shared/models/api-node.model.js').ApiNode[]
  baseTree: import('./shared/models/api-node.model.js').ApiNode[]
  variables?: import('./lib/workspace-variables.js').WorkspaceVariables
  baseVariables?: import('./lib/workspace-variables.js').WorkspaceVariables
  activeEnvironmentId?: string | null
  baseCommitId: string | null
  localHeadId: string | null
  role?: 'owner' | 'editor' | 'viewer' | null
  accountId?: string | null
}

type LocalCommit = {
  id: string
  parentIds: string[]
  message: string
  tree: import('./shared/models/api-node.model.js').ApiNode[]
  variables?: import('./lib/workspace-variables.js').WorkspaceVariables
  createdAt: string
  pushed: boolean
  branchId?: string
}
