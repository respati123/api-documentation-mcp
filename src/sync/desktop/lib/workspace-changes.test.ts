import { describe, expect, it } from 'vitest'
import { buildStagedSnapshot, getWorkspaceChanges } from './workspace-changes.js'
import type { ApiNode, FolderNode, RequestNode } from '../shared/models/api-node.model.js'

const request = (id: string, name: string, method: string, url: string): RequestNode => ({
  id,
  kind: 'request',
  name,
  method,
  url,
  body: '',
})
const folder = (id: string, name: string, children: ApiNode[]): FolderNode => ({ id, kind: 'folder', name, children })

describe('getWorkspaceChanges', () => {
  it('says the method and the folder of a changed request', () => {
    const before = [folder('users', 'Users', [request('r', 'Get list', 'GET', '/users')])]
    const after = [folder('users', 'Users', [request('r', 'Get list', 'GET', '/users?page=1')])]
    expect(getWorkspaceChanges(before, after)).toEqual([{ id: 'r', name: 'Get list', status: 'modified', method: 'GET', folder: 'Users' }])
  })

  it('keeps the folder of a deleted request, from the tree it was in', () => {
    const before = [folder('users', 'Users', [request('r', 'Get list', 'DELETE', '/users')])]
    expect(getWorkspaceChanges(before, [folder('users', 'Users', [])])).toEqual([
      { id: 'r', name: 'Get list', status: 'deleted', method: 'DELETE', folder: 'Users' },
    ])
  })

  it('gives a top-level folder no method and no parent folder', () => {
    expect(getWorkspaceChanges([], [folder('users', 'Users', [])])).toEqual([{ id: 'users', name: 'Users', status: 'added' }])
  })
})

describe('commit order and server stamps', () => {
  const folderOf = (children: ApiNode[]): FolderNode => ({ id: 'demo', kind: 'folder', name: 'Demo', children })
  const ids = (tree: ApiNode[]) => (tree[0]?.kind === 'folder' ? tree[0].children.map((node) => node.id) : [])

  it('ignores the server updatedAt stamp', () => {
    const committed = [folderOf([request('t', 'testing 1', 'GET', 'asd')])]
    const working = [folderOf([{ ...request('t', 'testing 1', 'GET', 'asd'), updatedAt: '2026-12-17T10:00:00.000Z' }])]

    expect(getWorkspaceChanges(committed, working)).toEqual([])
  })

  it('commits a request added above its siblings where it sits in the working tree', () => {
    const base = [folderOf([request('a', 'a', 'GET', '/a'), request('b', 'b', 'GET', '/b')])]
    const working = [folderOf([request('t', 't', 'GET', '/t'), request('a', 'a', 'GET', '/a'), request('b', 'b', 'GET', '/b')])]

    const staged = buildStagedSnapshot(base, working, new Set(['t']))

    expect(ids(staged)).toEqual(['t', 'a', 'b'])
    expect(getWorkspaceChanges(staged, working)).toEqual([])
  })

  it('commits a request added between its siblings where it sits in the working tree', () => {
    const base = [folderOf([request('a', 'a', 'GET', '/a'), request('b', 'b', 'GET', '/b')])]
    const working = [folderOf([request('a', 'a', 'GET', '/a'), request('t', 't', 'GET', '/t'), request('b', 'b', 'GET', '/b')])]

    const staged = buildStagedSnapshot(base, working, new Set(['t']))

    expect(ids(staged)).toEqual(['a', 't', 'b'])
    expect(getWorkspaceChanges(staged, working)).toEqual([])
  })
})
