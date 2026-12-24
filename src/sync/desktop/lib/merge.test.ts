import { describe, expect, it } from 'vitest'
import { mergeTreeSnapshots } from './merge.js'
import type { ApiNode, RequestNode } from '../shared/models/api-node.model.js'

function request(id: string, patch: Partial<RequestNode> = {}): RequestNode {
  return { id, kind: 'request', name: id, method: 'GET', url: '/base', body: '', ...patch }
}

const T1 = '2026-12-01T10:00:00.000Z'
const T2 = '2026-12-02T10:00:00.000Z'

describe('mergeTreeSnapshots', () => {
  it('keeps the side with the newer change when both sides changed the same request', () => {
    const base: ApiNode[] = [request('login')]
    const local: ApiNode[] = [request('login', { url: '/mine', updatedAt: T1 })]
    const remote: ApiNode[] = [request('login', { url: '/theirs', updatedAt: T2 })]
    const result = mergeTreeSnapshots(base, local, remote)
    expect(result.tree).toEqual(remote)
    expect(result.conflicts).toHaveLength(1)
    expect(result.conflicts[0].winner).toBe('remote')
  })

  it('keeps the local side when its change is newer', () => {
    const base: ApiNode[] = [request('login')]
    const local: ApiNode[] = [request('login', { url: '/mine', updatedAt: T2 })]
    const remote: ApiNode[] = [request('login', { url: '/theirs', updatedAt: T1 })]
    const result = mergeTreeSnapshots(base, local, remote)
    expect(result.tree).toEqual(local)
    expect(result.conflicts[0].winner).toBe('local')
  })

  it('treats a request without a time as the oldest change', () => {
    const base: ApiNode[] = [request('login')]
    const local: ApiNode[] = [request('login', { url: '/mine' })]
    const remote: ApiNode[] = [request('login', { url: '/theirs', updatedAt: T1 })]
    expect(mergeTreeSnapshots(base, local, remote).tree).toEqual(remote)
  })

  it('sends a tie to remote, which is main', () => {
    const base: ApiNode[] = [request('login')]
    const local: ApiNode[] = [request('login', { url: '/mine', updatedAt: T1 })]
    const remote: ApiNode[] = [request('login', { url: '/theirs', updatedAt: T1 })]
    expect(mergeTreeSnapshots(base, local, remote).conflicts[0].winner).toBe('remote')
  })

  it('lets a caller choice override the newer change', () => {
    const base: ApiNode[] = [request('login')]
    const local: ApiNode[] = [request('login', { url: '/mine', updatedAt: T2 })]
    const remote: ApiNode[] = [request('login', { url: '/theirs', updatedAt: T1 })]
    expect(mergeTreeSnapshots(base, local, remote, { login: 'remote' }).tree).toEqual(remote)
  })

  it('keeps the edited request when the other side deleted it, so no edit is lost silently', () => {
    const base: ApiNode[] = [request('login')]
    const local: ApiNode[] = []
    const remote: ApiNode[] = [request('login', { url: '/theirs', updatedAt: T1 })]
    const result = mergeTreeSnapshots(base, local, remote)
    expect(result.tree).toEqual(remote)
    expect(result.conflicts[0].winner).toBe('remote')
  })

  it('does not count a changed time alone as a change', () => {
    const base: ApiNode[] = [request('login', { updatedAt: T1 })]
    const local: ApiNode[] = [request('login', { url: '/mine', updatedAt: T1 })]
    const remote: ApiNode[] = [request('login', { updatedAt: T2 })]
    const result = mergeTreeSnapshots(base, local, remote)
    expect(result.conflicts).toHaveLength(0)
    expect(result.tree[0]).toMatchObject({ url: '/mine' })
  })

  it('takes the only side that changed a request, with no conflict', () => {
    const base: ApiNode[] = [request('login')]
    const local: ApiNode[] = [request('login', { url: '/mine', updatedAt: T1 })]
    const remote: ApiNode[] = [request('login')]
    const result = mergeTreeSnapshots(base, local, remote)
    expect(result.tree).toEqual(local)
    expect(result.conflicts).toEqual([])
  })
})

describe('merge order', () => {
  it('keeps the order of the local tree for a request added above its siblings', () => {
    const base: ApiNode[] = [{ id: 'demo', kind: 'folder', name: 'Demo', children: [request('a'), request('b')] }]
    const local: ApiNode[] = [{ id: 'demo', kind: 'folder', name: 'Demo', children: [request('t'), request('a'), request('b')] }]
    const remote: ApiNode[] = [{ id: 'demo', kind: 'folder', name: 'Demo', children: [request('a'), request('b')] }]

    const merged = mergeTreeSnapshots(base, local, remote)

    expect(merged.tree[0]).toMatchObject({ children: [{ id: 't' }, { id: 'a' }, { id: 'b' }] })
  })

  it('keeps a reorder made on the other side, and an edit made here', () => {
    const base: ApiNode[] = [request('a'), request('b'), request('c')]
    const local: ApiNode[] = [request('a', { url: '/mine' }), request('b'), request('c')]
    const remote: ApiNode[] = [request('c'), request('a'), request('b')]

    const merged = mergeTreeSnapshots(base, local, remote)

    expect(merged.tree.map((node) => node.id)).toEqual(['c', 'a', 'b'])
    expect(merged.tree[1]).toMatchObject({ url: '/mine' })
  })

  it('keeps a request the other side added above its siblings, above them', () => {
    const base: ApiNode[] = [request('a'), request('b')]
    const merged = mergeTreeSnapshots(base, [...base, request('mine')], [request('new'), ...base])

    expect(merged.tree.map((node) => node.id)).toEqual(['new', 'a', 'b', 'mine'])
  })

  it('keeps a reorder made here', () => {
    const base: ApiNode[] = [request('a'), request('b'), request('c')]
    const merged = mergeTreeSnapshots(base, [request('b'), request('c'), request('a')], [...base, request('new')])

    expect(merged.tree.map((node) => node.id)).toEqual(['b', 'c', 'a', 'new'])
  })
})

describe('folders moved into each other', () => {
  const folder = (id: string, children: ApiNode[] = []): ApiNode => ({ id, kind: 'folder', name: id, children })

  it('keeps both folders and their content, where this device has them', () => {
    const base = [folder('a', [request('one')]), folder('b', [request('two')])]
    const mine = [folder('b', [request('two'), folder('a', [request('one')])])]
    const theirs = [folder('a', [request('one'), folder('b', [request('two')])])]

    expect(mergeTreeSnapshots(base, mine, theirs).tree).toEqual(mine)
  })
})
