import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, beforeEach, describe, it } from 'node:test'
import { executeCommand } from '../commands/index.js'
import { cloudSession } from '../sync/cloud.js'
import { listCommits, readCopy, workspaceWriter } from '../sync/local.js'

let dataDir = ''
let server: Server

// A stand-in for the cloud: one workspace head, and the same refusal when a push does not start at it.
const cloud = { head: 'c0', tree: [] as unknown[], variables: { globals: [] as unknown[], environments: [] as unknown[] }, usesBranches: false, pushed: [] as any[], created: [] as any[] }

before(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
      const reply = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      const path = request.url ?? ''
      if (path === '/api/me') return reply(200, { data: { user: { id: 'u1', email: 'me@test.dev' } } })
      if (path.endsWith('/sync/pull')) return reply(200, { data: { workspace: { headCommitId: cloud.head, tree: cloud.tree, variables: cloud.variables, role: 'owner', usesBranches: cloud.usesBranches } } })
      if (path.endsWith('/sync/push')) {
        for (const commit of body.commits) {
          if (!commit.parentIds.includes(cloud.head)) return reply(409, { error: 'The cloud has newer changes.' })
          cloud.head = commit.id
          cloud.tree = commit.tree
          cloud.variables = commit.variables
          cloud.pushed.push(commit)
        }
        return reply(201, { data: { headCommitId: cloud.head } })
      }
      if (path === '/api/workspaces') {
        cloud.created.push(body)
        cloud.head = 'published-head'
        return reply(201, { data: { workspace: { id: 'cloud-new', name: body.name, role: 'owner', headCommitId: cloud.head, tree: body.tree, variables: body.variables } } })
      }
      return reply(404, { error: 'Not found' })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address() as { port: number }
  cloudSession.read = async () => ({ server: `http://127.0.0.1:${address.port}`, token: 'test-token' })
})

after(() => {
  server.close()
  rmSync(dataDir, { recursive: true, force: true })
})

const request = (id: string, url: string, body = '') => ({ id, kind: 'request', name: id, method: 'GET', url, body, bodyMode: 'none', headers: [], params: [], pathParams: [], auth: { type: 'none' }, bodyFields: [], documentation: '', responses: [] })

function store(workspace: Record<string, unknown>) {
  const db = new DatabaseSync(join(dataDir, 'workspace.sqlite'))
  db.prepare('INSERT OR REPLACE INTO workspaces (id, data) VALUES (?, ?)').run(String(workspace.id), JSON.stringify(workspace))
  db.close()
}

function edit(change: (workspace: any) => void) {
  const { workspace } = readCopy('w')
  change(workspace)
  store(workspace as unknown as Record<string, unknown>)
}

const run = (id: string, params: Record<string, unknown> = {}) => executeCommand(id, { ...(id.endsWith('.push') || id.endsWith('.resolve') ? {} : { workspaceId: 'w' }), ...params }) as Promise<any>

beforeEach(() => {
  if (dataDir) rmSync(dataDir, { recursive: true, force: true })
  dataDir = mkdtempSync(join(tmpdir(), 'api-docs-sync-'))
  process.env.API_DOCS_USER_DATA_DIR = dataDir
  const db = new DatabaseSync(join(dataDir, 'workspace.sqlite'))
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE commits (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL);
  `)
  db.close()
  const tree = [request('login', '/login')]
  Object.assign(cloud, { head: 'c0', tree, variables: { globals: [], environments: [] }, usesBranches: false, pushed: [], created: [] })
  store({ id: 'w', cloudId: 'cloud-1', name: 'Shop', tree, baseTree: tree, variables: cloud.variables, baseVariables: cloud.variables, baseCommitId: 'c0', localHeadId: 'c0', role: 'owner' })
})

describe('commit and push', () => {
  it('commits every change, previews it in words, and pushes only after the preview', async () => {
    await assert.rejects(async () => run('sync.commit', { message: 'nothing' }), /nothing to commit/)
    edit((workspace) => {
      workspace.tree[0].url = '/v2/login'
      workspace.variables = { globals: [{ id: 'v', name: 'apiKey', value: '', secret: true }], environments: [] }
    })
    const status = await run('sync.status')
    assert.deepEqual(status.uncommittedChanges, ['Changed: Request "GET login" (URL)', 'Variables changed: apiKey (global)'])
    await run('sync.commit', { message: 'move login' })
    assert.deepEqual((await run('sync.status')).uncommittedChanges, [])

    const preview = await run('sync.push_preview')
    assert.equal(preview.account, 'me@test.dev')
    assert.equal(preview.publishesNewCloudWorkspace, false)
    assert.equal(cloud.pushed.length, 0)
    assert.equal((await run('sync.push', { previewId: preview.previewId })).pushed, true)
    assert.equal(cloud.pushed[0].tree[0].url, '/v2/login')
    assert.equal(readCopy('w').workspace.baseCommitId, cloud.head)
    assert.equal(listCommits('w')[0].pushed, true)
  })

  it('refuses a push whose preview is out of date', async () => {
    edit((workspace) => (workspace.tree[0].url = '/a'))
    await run('sync.commit', { message: 'a' })
    const preview = await run('sync.push_preview')
    edit((workspace) => (workspace.tree[0].url = '/b'))
    await assert.rejects(async () => run('sync.push', { previewId: preview.previewId }), /changed after the preview/)
    assert.equal(cloud.pushed.length, 0)
  })

  it('asks to pull when the cloud moved on', async () => {
    edit((workspace) => (workspace.tree[0].url = '/a'))
    await run('sync.commit', { message: 'a' })
    cloud.head = 'c1'
    await assert.rejects(async () => run('sync.push_preview'), /Pull first/)
  })

  it('publishes a local workspace only with confirmPublish, even when nothing changed since it was made', async () => {
    edit((workspace) => Object.assign(workspace, { cloudId: null, baseCommitId: null, localHeadId: null, role: null }))
    await run('sync.commit', { message: 'first' })
    const preview = await run('sync.push_preview')
    assert.equal(preview.publishesNewCloudWorkspace, true)
    assert.match(preview.warning, /new cloud workspace "Shop"/)
    await assert.rejects(async () => run('sync.push', { previewId: preview.previewId }), /confirmPublish/)
    assert.equal(cloud.created.length, 0)
    assert.equal((await run('sync.push', { previewId: preview.previewId, confirmPublish: true })).published, true)
    assert.equal(readCopy('w').workspace.cloudId, 'cloud-new')
  })
})

describe('pull and resolve', () => {
  it('fast-forwards, and keeps uncommitted changes on top of the cloud head', async () => {
    cloud.head = 'c1'
    cloud.tree = [request('login', '/login'), request('logout', '/logout')]
    edit((workspace) => (workspace.tree[0].url = '/mine'))
    await run('sync.pull')
    const { workspace } = readCopy('w')
    assert.equal(workspace.baseCommitId, 'c1')
    assert.equal((workspace.tree[0] as any).url, '/mine')
    assert.equal((workspace.baseTree[0] as any).url, '/login')
    assert.equal(workspace.baseTree.length, 2)
  })

  it('moves a local commit onto the cloud head, so it can be pushed', async () => {
    edit((workspace) => (workspace.tree[0].url = '/mine'))
    await run('sync.commit', { message: 'mine' })
    cloud.head = 'c1'
    cloud.tree = [request('login', '/login'), request('logout', '/logout')]

    await run('sync.pull')
    const { workspace } = readCopy('w')
    assert.deepEqual(workspace.tree.map((node: any) => node.url), ['/mine', '/logout'])
    assert.deepEqual(listCommits('w').at(-1)?.parentIds, ['c1'])
    assert.equal((await run('sync.push', { previewId: (await run('sync.push_preview')).previewId })).pushed, true)
  })

  it('changes nothing on a conflict until a side is chosen', async () => {
    edit((workspace) => (workspace.tree[0].url = '/mine'))
    await run('sync.commit', { message: 'mine' })
    cloud.head = 'c1'
    cloud.tree = [request('login', '/theirs')]

    const pulled = await run('sync.pull')
    assert.equal(pulled.state, 'conflicts')
    assert.equal(readCopy('w').workspace.baseCommitId, 'c0')

    const preview = await run('sync.resolve_preview', { choices: [{ id: 'login', use: 'cloud' }] })
    await run('sync.resolve', { previewId: preview.previewId })
    assert.equal((readCopy('w').workspace.tree[0] as any).url, '/theirs')
    assert.deepEqual(listCommits('w').at(-1)?.parentIds, ['c1'])
  })

  it('leaves workspaces that sync by branch to the desktop app', async () => {
    cloud.usesBranches = true
    await assert.rejects(async () => run('sync.pull'), /by branch/)
  })

  it('writes no commit when the workspace changed under it', () => {
    const { raw, workspace } = readCopy('w')
    const write = workspaceWriter(raw)
    edit((current) => (current.name = 'Renamed in the app'))
    const commit = { id: 'x', parentIds: [], message: 'x', tree: [], createdAt: '', pushed: false }
    assert.equal(write(workspace, [commit]), false)
    assert.equal(listCommits('w').length, 0)
  })
})

describe('history and diff', () => {
  it('lists commits newest first and describes a commit and the uncommitted changes without values', async () => {
    edit((workspace) => (workspace.tree[0].url = '/v2/login'))
    assert.deepEqual((await run('sync.diff')).changes, ['Changed: Request "GET login" (URL)'])
    await run('sync.commit', { message: 'move login' })
    edit((workspace) => (workspace.tree[0].url = '/v3/login'))
    await run('sync.commit', { message: 'move login again' })

    const history = await run('sync.history', { limit: 1 })
    assert.equal(history.total, 2)
    assert.equal(history.commits.length, 1)
    assert.equal(history.commits[0].message, 'move login again')
    assert.equal(history.commits[0].isHead, true)

    const second = await run('sync.diff', { commitId: history.commits[0].id })
    assert.deepEqual(second.changes, ['Changed: Request "GET login" (URL)'])
    assert.equal(second.from.message, 'move login')
    assert.deepEqual((await run('sync.diff')).changes, [])
    await assert.rejects(async () => run('sync.diff', { commitId: 'missing' }), /was not found/)
  })
})
