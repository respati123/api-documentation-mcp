import { describe, expect, it, vi } from 'vitest'
import { findLocalWork, type LocalWork, rebaseLocalWork, type Snapshot } from './rebase.js'
import { emptyWorkspaceVariables } from '../../../lib/workspace-variables.js'
import type { ApiNode, RequestNode } from '../../../shared/models/api-node.model.js'

const request = (id: string, url = '/base', patch: Partial<RequestNode> = {}): ApiNode => ({
  id,
  kind: 'request',
  name: id,
  method: 'GET',
  url,
  body: '',
  ...patch,
})
const variables = emptyWorkspaceVariables()
const snapshot = (...tree: ApiNode[]): Snapshot => ({ tree, variables })
const ids = (tree: ApiNode[]) => tree.map((node) => node.id)
const urls = (tree: ApiNode[]) => tree.map((node) => (node.kind === 'request' ? node.url : node.name))

function commit(id: string, parent: string, tree: ApiNode[], patch: Partial<LocalCommit> = {}): LocalCommit {
  return { id, parentIds: [parent], message: id, tree, variables, createdAt: `2026-12-01T00:00:0${id.at(-1)}Z`, pushed: false, ...patch }
}

const work = (base: Snapshot, commits: LocalCommit[] = []): LocalWork => ({ base, commits, alreadyOnCloud: [] })

describe('rebaseLocalWork', () => {
  it('takes the cloud content when nothing changed here', () => {
    const base = snapshot(request('a'))
    const rebased = rebaseLocalWork({ work: work(base), working: base, newBase: snapshot(request('new'), request('a')), newHeadId: 'h2' })

    expect(ids(rebased.working.tree)).toEqual(['new', 'a'])
    expect(rebased.conflicts).toEqual([])
  })

  it('keeps an uncommitted edit on top of the cloud content', () => {
    const rebased = rebaseLocalWork({
      work: work(snapshot(request('a'))),
      working: snapshot(request('a', '/mine')),
      newBase: snapshot(request('a'), request('theirs')),
      newHeadId: 'h2',
    })

    expect(urls(rebased.working.tree)).toEqual(['/mine', '/base'])
  })

  it('replays unpushed commits on the cloud head, keeping what each one changed', () => {
    const base = snapshot(request('a'), request('b'))
    const first = commit('c1', 'h1', [request('a', '/one'), request('b')])
    const second = commit('c2', 'c1', [request('a', '/one'), request('b', '/two')])

    const rebased = rebaseLocalWork({
      work: work(base, [first, second]),
      working: snapshot(...second.tree),
      newBase: snapshot(request('a'), request('b'), request('theirs')),
      newHeadId: 'h2',
    })

    expect(rebased.commits.map((item) => [item.id, item.parentIds, urls(item.tree)])).toEqual([
      ['c1', ['h2'], ['/one', '/base', '/base']],
      ['c2', ['c1'], ['/one', '/two', '/base']],
    ])
    expect(urls(rebased.working.tree)).toEqual(['/one', '/two', '/base'])
  })

  it('reports an item both sides changed, and applies the chosen side to every commit', () => {
    const input = {
      work: work(snapshot(request('a')), [commit('c1', 'h1', [request('a', '/mine')])]),
      working: snapshot(request('a', '/mine')),
      newBase: snapshot(request('a', '/theirs')),
      newHeadId: 'h2',
    }

    expect(rebaseLocalWork(input).conflicts.map((conflict) => conflict.id)).toEqual(['a'])
    for (const [choice, url] of [
      ['local', '/mine'],
      ['remote', '/theirs'],
    ] as const) {
      const rebased = rebaseLocalWork({ ...input, choices: { a: choice } })
      expect(urls(rebased.commits[0]?.tree ?? [])).toEqual([url])
      expect(urls(rebased.working.tree)).toEqual([url])
    }
  })

  it('keeps the file picked on this device, which the cloud does not hold', () => {
    const upload = request('u', '/up', { bodyMode: 'file', bodyFileName: 'a.pdf' })
    const mine = request('u', '/up', { bodyMode: 'file', bodyFileName: 'a.pdf', bodyPath: '/home/a.pdf' })

    const rebased = rebaseLocalWork({
      work: work(snapshot(upload)),
      working: snapshot(mine),
      newBase: snapshot(upload, request('b')),
      newHeadId: 'h2',
    })

    expect(rebased.working.tree[0]).toMatchObject({ bodyPath: '/home/a.pdf' })
  })

  it('does not read a different key order as a variable change', () => {
    const base = { globals: [{ id: 'g', name: 'host', value: '1', secret: false }], environments: [] }
    const reordered = { environments: [], globals: [{ secret: false, value: '1', name: 'host', id: 'g' }] }
    const changed = { globals: [{ id: 'g', name: 'host', value: '2', secret: false }], environments: [] }

    const rebased = rebaseLocalWork({
      work: work({ tree: [], variables: base }),
      working: { tree: [], variables: reordered },
      newBase: { tree: [], variables: changed },
      newHeadId: 'h2',
    })

    expect(rebased.variableConflict).toBe(false)
    expect(rebased.working.variables.globals[0]?.value).toBe('2')
  })

  it('reports variables both sides changed', () => {
    const named = (name: string) => ({ globals: [{ id: 'g', name, value: '1', secret: false }], environments: [] })

    const rebased = rebaseLocalWork({
      work: work({ tree: [], variables: named('base') }),
      working: { tree: [], variables: named('mine') },
      newBase: { tree: [], variables: named('theirs') },
      newHeadId: 'h2',
    })

    expect(rebased.variableConflict).toBe(true)
  })
})

describe('findLocalWork', () => {
  const head = { headId: 'h1', tree: [request('a')], variables }
  const none = vi.fn(async () => null)

  it('takes this branch only, oldest first, on the head the workspace has', async () => {
    const all = [
      commit('c2', 'c1', []),
      commit('c1', 'h1', []),
      commit('c3', 'h1', [], { branchId: 'other' }),
      commit('c4', 'h1', [], { pushed: true }),
    ]

    const found = await findLocalWork({ commits: all, branchId: null, head, findCloudCommit: none })

    expect(found.commits.map((item) => item.id)).toEqual(['c1', 'c2'])
    expect(found.base.tree).toEqual(head.tree)
  })

  it('reads the cloud commit a stale commit was made from', async () => {
    const old = { tree: [request('old')], variables }
    const findCloudCommit = vi.fn(async (id: string) => (id === 'h0' ? old : null))

    const found = await findLocalWork({ commits: [commit('c1', 'h0', [])], branchId: null, head, findCloudCommit })

    expect(found.base).toEqual(old)
  })

  it('marks a commit the cloud already has as pushed, and does not replay it', async () => {
    const saved = { tree: [request('saved')], variables }
    const findCloudCommit = vi.fn(async (id: string) => (id === 'c1' ? saved : null))

    const found = await findLocalWork({
      commits: [commit('c1', 'h0', saved.tree), commit('c2', 'c1', [])],
      branchId: null,
      head,
      findCloudCommit,
    })

    expect(found.alreadyOnCloud).toEqual([expect.objectContaining({ id: 'c1', pushed: true })])
    expect(found.commits.map((item) => item.id)).toEqual(['c2'])
    expect(found.base.tree).toEqual(saved.tree)
  })
})
