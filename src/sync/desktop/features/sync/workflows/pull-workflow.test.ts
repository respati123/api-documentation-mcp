import { describe, expect, it, vi } from 'vitest'
import {
  type PendingMergeState,
  type PullDeps,
  pullWorkspaceChanges,
  type ResolveDeps,
  resolvePendingMerge,
} from './pull-workflow.js'
import type { ApiNode } from '../../../shared/models/api-node.model.js'

const empty = { globals: [], environments: [] }
const translate = (key: string) => key as never

const base: LocalWorkspace = {
  id: 'w1',
  cloudId: 'cloud-1',
  name: 'Platform',
  tree: [],
  baseTree: [],
  variables: empty,
  baseVariables: empty,
  baseCommitId: 'head-1',
  localHeadId: 'head-1',
  role: 'owner',
}

function deps(overrides: Partial<PullDeps> = {}): PullDeps {
  return {
    token: 't',
    workspace: base,
    tree: [],
    variables: empty,
    activeEnvironmentId: null,
    translate,
    pullCloud: vi.fn(async () => ({ headCommitId: 'head-2', tree: [], variables: empty })),
    listCommits: vi.fn(async () => []),
    saveWorkspace: vi.fn(async () => true),
    saveCommit: vi.fn(async () => undefined),
    ...overrides,
  }
}

describe('pullWorkspaceChanges', () => {
  it('reports up to date when the cloud head is the one the workspace already has', async () => {
    const outcome = await pullWorkspaceChanges(
      deps({ pullCloud: vi.fn(async () => ({ headCommitId: 'head-1', tree: [], variables: empty })) }),
    )
    expect(outcome).toEqual({ kind: 'upToDate', message: 'upToDate' })
  })

  it('pulls over uncommitted local changes and keeps them as changes on the cloud head', async () => {
    const local = requestNode('Unsaved')
    const saveWorkspace = vi.fn(async () => true)
    const outcome = await pullWorkspaceChanges(deps({ tree: [local], saveWorkspace }))
    expect(outcome.kind).toBe('applied')
    expect(saveWorkspace).toHaveBeenCalledWith(expect.objectContaining({ tree: [local], baseTree: [], baseCommitId: 'head-2' }))
  })

  it('does not block a pull when only a local file path differs from the commit', async () => {
    const committed = {
      id: 'r',
      kind: 'request',
      name: 'Upload',
      method: 'POST',
      url: 'https://x.test/up',
      body: '',
      bodyMode: 'file',
      bodyPath: '/old/report.pdf',
    } as ApiNode
    const local = { ...committed, bodyPath: '/new/report.pdf' } as ApiNode
    const commit: LocalCommit = {
      id: 'head-1',
      parentIds: [],
      message: 'x',
      tree: [committed],
      variables: empty,
      createdAt: '2026-01-01',
      pushed: true,
    }

    const outcome = await pullWorkspaceChanges(deps({ listCommits: vi.fn(async () => [commit]), tree: [local] }))

    expect(outcome.kind).not.toBe('blocked')
  })

  it('does not report an applied pull when the save is refused, because nothing was saved', async () => {
    const outcome = await pullWorkspaceChanges(deps({ saveWorkspace: vi.fn(async () => false) }))
    expect(outcome).toMatchObject({ kind: 'failed', message: 'saveRefused' })
  })

  it('fast-forwards when nothing local is unpublished', async () => {
    const outcome = await pullWorkspaceChanges(deps())
    expect(outcome.kind).toBe('applied')
    if (outcome.kind !== 'applied') return
    expect(outcome.applied.workspace).toMatchObject({ baseCommitId: 'head-2', localHeadId: 'head-2' })
    expect(outcome.applied.mergeCommit).toBeNull()
  })

  it('replaces local commits with the cloud head and keeps the local tree as changes', async () => {
    const local = requestNode('Local')
    const saveCommit = vi.fn(async () => undefined)
    const outcome = await pullWorkspaceChanges(
      deps({
        workspace: { ...base, localHeadId: 'local-9' },
        tree: [local],
        listCommits: vi.fn(async () => [
          { id: 'local-9', parentIds: [], message: 'm', tree: [], variables: empty, createdAt: '2026-01-01', pushed: false },
        ]),
        saveCommit,
      }),
    )
    expect(outcome.kind).toBe('applied')
    if (outcome.kind !== 'applied') return
    expect(outcome.applied.mergeCommit).toBeNull()
    expect(outcome.applied.workspace).toMatchObject({ baseCommitId: 'head-2', localHeadId: 'head-2', tree: [local] })
    expect(saveCommit).not.toHaveBeenCalled()
  })

  it('hands a workspace that syncs by branch to the branch pull, and changes nothing', async () => {
    const saveWorkspace = vi.fn(async () => true)
    const outcome = await pullWorkspaceChanges(
      deps({ pullCloud: vi.fn(async () => ({ headCommitId: 'head-2', tree: [], variables: empty, usesBranches: true })), saveWorkspace }),
    )
    expect(outcome).toEqual({ kind: 'branches' })
    expect(saveWorkspace).not.toHaveBeenCalled()
  })

  it('reports a failure from the cloud as its message', async () => {
    const outcome = await pullWorkspaceChanges(
      deps({
        pullCloud: vi.fn(async () => {
          throw new Error('Offline')
        }),
      }),
    )
    expect(outcome).toEqual({ kind: 'failed', message: 'Offline' })
  })
})

const requestNode = (name: string): ApiNode => ({ id: 'r', kind: 'request', name, method: 'GET', url: 'https://x.test', body: '' })

// Base, local, and remote all changed the same request in different ways, so the merge cannot decide alone.
const conflictPending: PendingMergeState = {
  remoteHeadId: 'head-2',
  remoteTree: [requestNode('remote')],
  localTree: [requestNode('local')],
  baseTree: [requestNode('base')],
  localHeadId: 'local-1',
  conflicts: [{ id: 'r', local: requestNode('local'), remote: requestNode('remote'), winner: 'remote' }],
  remoteVariables: empty,
  localVariables: empty,
  baseVariables: empty,
  variableConflict: false,
}

function resolveDeps(overrides: Partial<ResolveDeps> = {}): ResolveDeps {
  return {
    pending: conflictPending,
    choices: {},
    workspace: base,
    activeEnvironmentId: null,
    translate,
    saveWorkspace: vi.fn(async () => true),
    saveCommit: vi.fn(async () => undefined),
    ...overrides,
  }
}

describe('resolvePendingMerge', () => {
  it('applies the newer side of a conflict when no choice was made', async () => {
    const d = resolveDeps()
    const outcome = await resolvePendingMerge(d)
    expect(outcome.kind).toBe('resolved')
    if (outcome.kind !== 'resolved') return
    expect(outcome.applied.tree).toEqual([requestNode('remote')])
  })

  it('applies the chosen side and records a merge commit with both heads as parents', async () => {
    const d = resolveDeps({ choices: { r: 'remote' } })
    const outcome = await resolvePendingMerge(d)
    expect(outcome.kind).toBe('resolved')
    if (outcome.kind !== 'resolved') return
    expect(outcome.applied.mergeCommit?.parentIds).toEqual(['local-1', 'head-2'])
    expect(outcome.applied.tree).toEqual([requestNode('remote')])
    expect(d.saveCommit).toHaveBeenCalledTimes(1)
    expect(outcome.applied.workspace.baseCommitId).toBe('head-2')
  })
})
