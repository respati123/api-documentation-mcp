import { describe, expect, it, vi } from 'vitest'
import { type PullDeps, pullWorkspaceChanges, type ResolveDeps, resolvePendingMerge } from './pull-workflow.js'
import type { ApiNode } from '../../../shared/models/api-node.model.js'

const empty = { globals: [], environments: [] }
const translate = (key: string) => key as never

const request = (id: string, url = 'https://x.test'): ApiNode => ({ id, kind: 'request', name: id, method: 'GET', url, body: '' })
const ids = (tree: ApiNode[]) => tree.map((node) => node.id)
const urls = (tree: ApiNode[]) => tree.map((node) => (node.kind === 'request' ? node.url : node.name))

const base: LocalWorkspace = {
  id: 'w1',
  cloudId: 'cloud-1',
  name: 'Platform',
  tree: [request('a')],
  baseTree: [request('a')],
  variables: empty,
  baseVariables: empty,
  baseCommitId: 'head-1',
  localHeadId: 'head-1',
  role: 'owner',
}

const cloud = (tree: ApiNode[], headCommitId = 'head-2') => vi.fn(async () => ({ headCommitId, tree, variables: empty }))

function deps(overrides: Partial<PullDeps> = {}): PullDeps {
  return {
    token: 't',
    workspace: base,
    tree: base.tree,
    variables: empty,
    activeEnvironmentId: null,
    translate,
    pullCloud: cloud([request('a'), request('teammate')]),
    findCloudCommit: vi.fn(async () => null),
    listCommits: vi.fn(async () => []),
    save: vi.fn(async () => true),
    ...overrides,
  }
}

const unpushed = (id: string, parent: string, tree: ApiNode[]): LocalCommit => ({
  id,
  parentIds: [parent],
  message: 'm',
  tree,
  variables: empty,
  createdAt: '2026-01-01',
  pushed: false,
})

async function applied(input: PullDeps) {
  const outcome = await pullWorkspaceChanges(input)
  if (outcome.kind !== 'applied') throw new Error(`expected applied, got ${outcome.kind}`)
  return outcome.applied
}

describe('pullWorkspaceChanges', () => {
  it('reports up to date when the cloud head is the one the workspace already has', async () => {
    const outcome = await pullWorkspaceChanges(deps({ pullCloud: cloud([], 'head-1') }))
    expect(outcome).toEqual({ kind: 'upToDate', message: 'upToDate' })
  })

  it('brings the changes of a teammate into the working tree', async () => {
    const save = vi.fn(async () => true)

    const result = await applied(deps({ save }))

    expect(ids(result.tree)).toEqual(['a', 'teammate'])
    expect(result.workspace).toMatchObject({ baseCommitId: 'head-2', localHeadId: 'head-2' })
    expect(save).toHaveBeenCalledWith(result.workspace, [])
  })

  it('keeps uncommitted edits on top of the cloud head', async () => {
    const result = await applied(deps({ tree: [request('a', 'mine')] }))

    expect(urls(result.tree)).toEqual(['mine', 'https://x.test'])
    expect(urls(result.workspace.baseTree)).toEqual(['https://x.test', 'https://x.test'])
  })

  it('moves unpushed commits onto the cloud head, so they can still be pushed', async () => {
    const commit = unpushed('local-1', 'head-1', [request('a'), request('mine')])

    const result = await applied(deps({ tree: commit.tree, listCommits: vi.fn(async () => [commit]) }))

    expect(result.commits).toEqual([expect.objectContaining({ id: 'local-1', parentIds: ['head-2'] })])
    expect(ids(result.commits[0]?.tree ?? []).sort()).toEqual(['a', 'mine', 'teammate'])
    expect(result.workspace.localHeadId).toBe('local-1')
  })

  it('repairs a commit an older app left behind the head, even with nothing new on the cloud', async () => {
    const commit = unpushed('local-1', 'head-0', [request('a'), request('mine')])
    const findCloudCommit = vi.fn(async (id: string) => (id === 'head-0' ? { tree: [], variables: empty } : null))

    const result = await applied(
      deps({ tree: commit.tree, listCommits: vi.fn(async () => [commit]), findCloudCommit, pullCloud: cloud([request('a')], 'head-1') }),
    )

    expect(result.commits[0]?.parentIds).toEqual(['head-1'])
  })

  it('keeps an edit typed while the cloud answered', async () => {
    const latest = () => ({ workspace: base, tree: [request('a', 'typed')], variables: empty, activeEnvironmentId: null })

    const result = await applied(deps({ latest }))

    expect(urls(result.tree)).toEqual(['typed', 'https://x.test'])
  })

  it('writes nothing when the user left the workspace while the cloud answered', async () => {
    const save = vi.fn(async () => true)

    const outcome = await pullWorkspaceChanges(deps({ latest: () => null, save }))

    expect(outcome).toEqual({ kind: 'stale' })
    expect(save).not.toHaveBeenCalled()
  })

  it('asks the user about an item both sides changed, and writes nothing', async () => {
    const save = vi.fn(async () => true)

    const outcome = await pullWorkspaceChanges(deps({ tree: [request('a', 'mine')], pullCloud: cloud([request('a', 'theirs')]), save }))

    expect(outcome.kind).toBe('conflicts')
    if (outcome.kind !== 'conflicts') return
    expect(outcome.pending.conflicts.map((conflict) => conflict.id)).toEqual(['a'])
    expect(save).not.toHaveBeenCalled()
  })

  it('does not report an applied pull when the save is refused, because nothing was saved', async () => {
    const outcome = await pullWorkspaceChanges(deps({ save: vi.fn(async () => false) }))
    expect(outcome).toMatchObject({ kind: 'failed', message: 'saveRefused' })
  })

  it('hands a workspace that syncs by branch to the branch pull, and changes nothing', async () => {
    const save = vi.fn(async () => true)
    const outcome = await pullWorkspaceChanges(
      deps({ pullCloud: vi.fn(async () => ({ headCommitId: 'head-2', tree: [], variables: empty, usesBranches: true })), save }),
    )
    expect(outcome).toEqual({ kind: 'branches' })
    expect(save).not.toHaveBeenCalled()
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

describe('resolvePendingMerge', () => {
  async function resolveDeps(overrides: Partial<ResolveDeps> = {}): Promise<ResolveDeps> {
    const commit = unpushed('local-1', 'head-1', [request('a', 'mine')])
    const outcome = await pullWorkspaceChanges(
      deps({ tree: commit.tree, listCommits: vi.fn(async () => [commit]), pullCloud: cloud([request('a', 'theirs')]) }),
    )
    if (outcome.kind !== 'conflicts') throw new Error(`expected conflicts, got ${outcome.kind}`)
    return {
      pending: outcome.pending,
      choices: {},
      workspace: base,
      tree: commit.tree,
      variables: empty,
      listCommits: vi.fn(async () => [commit]),
      activeEnvironmentId: null,
      translate,
      save: vi.fn(async () => true),
      ...overrides,
    }
  }

  it.each([
    ['local', 'mine'],
    ['remote', 'theirs'],
  ] as const)('applies the %s side to the tree and to the commit on the cloud head', async (choice, url) => {
    const input = await resolveDeps({ choices: { a: choice } })

    const outcome = await resolvePendingMerge(input)

    expect(outcome.kind).toBe('resolved')
    if (outcome.kind !== 'resolved') return
    expect(urls(outcome.applied.tree)).toEqual([url])
    expect(outcome.applied.commits[0]).toMatchObject({ id: 'local-1', parentIds: ['head-2'] })
    expect(urls(outcome.applied.commits[0]?.tree ?? [])).toEqual([url])
    expect(outcome.applied.workspace.baseCommitId).toBe('head-2')
  })

  it.each<[string, Partial<ResolveDeps>]>([
    ['the tree was edited', { tree: [request('a', 'edited since')] }],
    ['the head moved', { workspace: { ...base, baseCommitId: 'head-2' } }],
    ['a commit was added', { listCommits: vi.fn(async () => [unpushed('local-1', 'head-1', []), unpushed('local-2', 'local-1', [])]) }],
  ])('writes nothing when %s after the question was asked', async (_case, change) => {
    const save = vi.fn(async () => true)

    const outcome = await resolvePendingMerge(await resolveDeps({ choices: { a: 'local' }, save, ...change }))

    expect(outcome).toEqual({ kind: 'refused', message: 'changed' })
    expect(save).not.toHaveBeenCalled()
  })

  it('refuses a merge that belongs to another workspace', async () => {
    const save = vi.fn(async () => true)
    const outcome = await resolvePendingMerge(await resolveDeps({ workspace: { ...base, id: 'w2' }, save }))

    expect(outcome.kind).toBe('refused')
    expect(save).not.toHaveBeenCalled()
  })
})
