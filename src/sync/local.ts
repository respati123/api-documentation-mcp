// The desktop app's database, read and written the way the app does it.
import { liveSavedResponseIds, pruneSavedResponses } from '../saved-responses.js'
import { activeAccountId, dataDirectory, database, hashRaw, readWorkspace } from '../store.js'
import { normalizeSharedVariables, normalizeTree } from './desktop/features/collection/index.js'
import { normalizeWorkspaceVariables, shareableWorkspaceVariables } from './desktop/lib/workspace-variables.js'

// The stored row in the shape the app works with (normalizeStoredWorkspace in the app).
export function readCopy(workspaceId: string): { raw: string; workspace: LocalWorkspace } {
  const { raw, workspace: stored } = readWorkspace(workspaceId)
  return {
    raw,
    workspace: {
      ...(stored as unknown as LocalWorkspace),
      tree: normalizeTree(stored.tree),
      baseTree: normalizeTree(stored.baseTree),
      variables: normalizeWorkspaceVariables(stored.variables),
      baseVariables: normalizeSharedVariables(stored.baseVariables ?? stored.variables),
      activeEnvironmentId: stored.activeEnvironmentId ?? null,
      baseCommitId: stored.baseCommitId ?? null,
      localHeadId: stored.localHeadId ?? null,
    },
  }
}

export function listCommits(workspaceId: string): LocalCommit[] {
  const rows = database().prepare('SELECT data FROM commits WHERE workspace_id = ? ORDER BY rowid').all(workspaceId) as { data: string }[]
  return rows.map(({ data }) => {
    const commit = JSON.parse(data) as LocalCommit
    return { ...commit, tree: normalizeTree(commit.tree), variables: shareableWorkspaceVariables(normalizeWorkspaceVariables(commit.variables)) }
  })
}

export function saveCommit(workspaceId: string, commit: LocalCommit): void {
  const safe = { ...commit, variables: shareableWorkspaceVariables(normalizeWorkspaceVariables(commit.variables)) }
  database().prepare('INSERT OR REPLACE INTO commits (id, workspace_id, data) VALUES (?, ?, ?)').run(commit.id, workspaceId, JSON.stringify(safe))
}

// Saves workspace rows only while they are still as this command last saw them, so an edit made in the app is not overwritten.
// Commits passed along are written in the same transaction, so a refused save leaves no commit behind.
export function workspaceWriter(initialRaw: string) {
  let seen = hashRaw(initialRaw)
  return (workspace: LocalWorkspace, commits: LocalCommit[] = []): boolean => {
    const db = database()
    db.exec('BEGIN IMMEDIATE;')
    try {
      const row = db.prepare('SELECT data FROM workspaces WHERE id = ?').get(workspace.id) as { data: string } | undefined
      if (!row || hashRaw(row.data) !== seen) {
        db.exec('ROLLBACK;')
        return false
      }
      for (const commit of commits) saveCommit(workspace.id, commit)
      // Secret values live in the app's encrypted store, never in the row.
      const data = JSON.stringify({
        ...workspace,
        // A copy published here belongs to the account that published it.
        accountId: workspace.accountId ?? (workspace.cloudId ? activeAccountId() : null),
        variables: shareableWorkspaceVariables(normalizeWorkspaceVariables(workspace.variables)),
        baseVariables: shareableWorkspaceVariables(normalizeWorkspaceVariables(workspace.baseVariables)),
      })
      db.prepare('UPDATE workspaces SET data = ? WHERE id = ?').run(data, workspace.id)
      db.exec('COMMIT;')
      // Saved responses of requests or environments this copy no longer has are removed. Best effort.
      const live = liveSavedResponseIds(workspace)
      void pruneSavedResponses(dataDirectory(), workspace.id, live.requestIds, live.environmentIds).catch(() => undefined)
      seen = hashRaw(data)
      return true
    } catch (error) {
      db.exec('ROLLBACK;')
      throw error
    }
  }
}
