// The cloud calls that commit, pull and push need, signed in with the session the desktop app shares.
import { cloudServer, osKeychain, readCredentials } from '../cloud/credentials.js'
import { ApiError } from './desktop/lib/api.js'
import { cloudWorkspaceSchema, type CloudWorkspaceRecord } from './desktop/features/sync/models/cloud-workspace.model.js'

// Replaced by tests, which must not touch the real keychain.
export const cloudSession = {
  async read(): Promise<{ server: string; token: string } | undefined> {
    return readCredentials(await osKeychain(), cloudServer())
  },
}

export type RemoteHead = { headCommitId: string; tree: unknown[]; variables: unknown; role: 'owner' | 'editor' | 'viewer'; usesBranches: boolean }

export type Cloud = {
  server: string
  token: string
  user: { id: string; email: string }
  pull(cloudId: string): Promise<RemoteHead>
  // Null when the cloud has no such commit.
  commit(cloudId: string, commitId: string): Promise<{ tree: unknown[]; variables: unknown } | null>
  create(input: { name: string; tree: unknown[]; variables: unknown }): Promise<CloudWorkspaceRecord>
  push(cloudId: string, commits: LocalCommit[]): Promise<string>
}

export async function openCloud(): Promise<Cloud> {
  const session = await cloudSession.read()
  if (!session) throw new Error('Not signed in. Sign in with "restriflow cloud login" or in the desktop app.')
  const { server, token } = session

  const call = async (path: string, body?: unknown): Promise<Record<string, any>> => {
    const response = await fetch(new URL(path, server), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const result = (await response.json().catch(() => ({}))) as { data?: Record<string, any>; error?: unknown }
    if (!response.ok) throw new ApiError(typeof result.error === 'string' ? result.error : `The cloud request failed (${response.status}).`, response.status, result)
    return result.data ?? {}
  }

  const { user } = await call('/api/me')
  return {
    server,
    token,
    user: { id: String(user.id), email: String(user.email) },
    async pull(cloudId) {
      const { workspace } = await call(`/api/workspaces/${encodeURIComponent(cloudId)}/sync/pull`)
      if (typeof workspace?.headCommitId !== 'string') throw new Error('The cloud answer has no workspace head.')
      return {
        headCommitId: workspace.headCommitId,
        tree: workspace.tree ?? [],
        variables: workspace.variables,
        role: workspace.role,
        usesBranches: workspace.usesBranches === true,
      }
    },
    async commit(cloudId, commitId) {
      try {
        const { commit } = await call(`/api/workspaces/${encodeURIComponent(cloudId)}/sync/history/${encodeURIComponent(commitId)}`)
        if (!Array.isArray(commit?.tree)) throw new Error('The cloud answer has no commit content.')
        return { tree: commit.tree, variables: commit.variables }
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null
        throw error
      }
    },
    async create(input) {
      return cloudWorkspaceSchema.parse((await call('/api/workspaces', input)).workspace)
    },
    async push(cloudId, commits) {
      const data = await call(`/api/workspaces/${encodeURIComponent(cloudId)}/sync/push`, { commits })
      if (typeof data.headCommitId !== 'string') throw new Error('The cloud answer has no new head.')
      return data.headCommitId
    },
  }
}
