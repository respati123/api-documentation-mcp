import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { allCommands, executeCommand } from '../commands/index.js'
import { describeParams } from '../registry.js'
import { mcpCommands, missingTargetConfirmation, missingVariableRevision } from '../mcp-surface.js'
import { readWorkspace, updateWorkspace } from '../store.js'
import { saveResponse } from '../saved-responses.js'

// Each run gets its own data folder with the same schema the desktop app creates.
const dataDir = mkdtempSync(join(tmpdir(), 'api-docs-cli-'))
process.env.API_DOCS_USER_DATA_DIR = dataDir
const db = new DatabaseSync(join(dataDir, 'workspace.sqlite'))
db.exec(`
  CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS commits (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS secrets (key TEXT PRIMARY KEY, value BLOB NOT NULL);
`)
db.close()

let echo: Server
let baseUrl = ''
let workspaceId = ''

const run = (id: string, params: Record<string, unknown> = {}) => executeCommand(id, params)

async function workspaceFromCreate(): Promise<string> {
  const created = (await run('workspace.create', { name: 'Payments' })) as { id: string }
  return created.id
}

before(async () => {
  echo = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      response.writeHead(201, { 'Content-Type': 'application/json', 'X-Echo-Auth': request.headers.authorization ?? '' })
      response.end(JSON.stringify({ path: request.url, method: request.method, body: Buffer.concat(chunks).toString('utf8') }))
    })
  })
  await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', () => resolve()))
  const address = echo.address()
  baseUrl = typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : ''
  workspaceId = await workspaceFromCreate()
})

after(() => {
  echo.close()
  rmSync(dataDir, { recursive: true, force: true })
})

describe('MCP surface', () => {
  it('exposes collection changes only through changes.preview and changes.apply', () => {
    const ids = mcpCommands().map((command) => command.id)
    for (const direct of ['folder.create', 'folder.rename', 'folder.delete', 'node.move', 'request.create', 'request.update', 'request.duplicate', 'request.deprecate', 'request.delete']) {
      assert.ok(!ids.includes(direct), `${direct} should not be exposed to MCP clients`)
    }
    assert.ok(ids.includes('changes.preview'))
    assert.ok(ids.includes('changes.apply'))
    assert.ok(ids.includes('request.send'))
  })

  it('still lists those writes in the CLI registry', () => {
    assert.ok(allCommands.some((command) => command.id === 'request.create'))
  })
})

describe('command registry', () => {
  it('has unique ids and describes every parameter', () => {
    const ids = allCommands.map((command) => command.id)
    assert.equal(new Set(ids).size, ids.length)
    for (const command of allCommands) assert.ok(describeParams(command.params).every((param) => param.name && param.type))
    assert.ok(ids.includes('commands.list'))
  })

  it('rejects an unknown command with a pointer to the list', async () => {
    await assert.rejects(run('nope.nothing'), /Unknown command/)
  })
})

describe('workspace and collection', () => {
  it('lists the created workspace', async () => {
    const list = (await run('workspace.list')) as Array<{ id: string; name: string }>
    assert.ok(list.some((item) => item.id === workspaceId && item.name === 'Payments'))
  })

  it('creates folders and requests and reads them back as a tree', async () => {
    const folder = (await run('folder.create', { workspaceId, parentId: null, name: 'Auth' })) as { id: string }
    const created = (await run('request.create', {
      workspaceId,
      parentId: folder.id,
      request: { name: 'Login', method: 'post', url: '{{baseUrl}}/login', body: '{"email":"a@b.c"}', bodyMode: 'json' },
    })) as { id: string; method: string }
    assert.equal(created.method, 'POST')
    const { tree } = (await run('tree.get', { workspaceId })) as { tree: Array<{ name: string; children?: Array<{ name: string }> }> }
    assert.equal(tree[0]?.name, 'Auth')
    assert.equal(tree[0]?.children?.[0]?.name, 'Login')
  })

  it('updates only the fields sent and keeps auth', async () => {
    const found = (await run('request.search', { workspaceId, query: 'login' })) as Array<{ id: string }>
    const id = found[0]?.id ?? ''
    await run('request.update', { workspaceId, requestId: id, patch: { url: '{{baseUrl}}/v2/login' } })
    const after = (await run('request.get', { workspaceId, requestId: id })) as { url: string; name: string }
    assert.equal(after.url, '{{baseUrl}}/v2/login')
    assert.equal(after.name, 'Login')
  })

  it('stores pre-request and post-response scripts and changes them with request.update', async () => {
    const created = (await run('request.create', {
      workspaceId,
      parentId: null,
      request: {
        name: 'Scripted',
        method: 'GET',
        url: '{{baseUrl}}/me',
        preScript: 'apidocs.vars.set("trace", "1")',
        postScript: 'apidocs.check("status", () => apidocs.assert(apidocs.res.status).equals(200))',
      },
    })) as { id: string }
    const first = (await run('request.get', { workspaceId, requestId: created.id })) as { preScript?: string; postScript?: string }
    assert.equal(first.preScript, 'apidocs.vars.set("trace", "1")')
    assert.match(first.postScript ?? '', /apidocs\.check\("status"/)

    await run('request.update', { workspaceId, requestId: created.id, patch: { preScript: '' } })
    const after = (await run('request.get', { workspaceId, requestId: created.id })) as { preScript?: string; postScript?: string }
    assert.equal(after.preScript, '')
    assert.equal(after.postScript, first.postScript)
  })

  it('duplicates a request with new ids and a _copy name', async () => {
    const found = (await run('request.search', { workspaceId, query: 'login' })) as Array<{ id: string }>
    const original = found[0]?.id ?? ''
    const copy = (await run('request.duplicate', { workspaceId, requestId: original })) as { id: string; name: string }
    assert.notEqual(copy.id, original)
    assert.equal(copy.name, 'Login_copy')
  })

  it('refuses destructive commands without confirm=true', async () => {
    await assert.rejects(run('folder.delete', { workspaceId, folderId: 'x' }))
  })

  it('deletes a folder when confirmed', async () => {
    const created = (await run('folder.create', { workspaceId, parentId: null, name: 'Temp' })) as { id: string }
    await run('folder.delete', { workspaceId, folderId: created.id, confirm: true })
    const { tree } = (await run('tree.get', { workspaceId })) as { tree: Array<{ name: string }> }
    assert.ok(!tree.some((node) => node.name === 'Temp'))
  })

  it('moves a request into another folder', async () => {
    const target = (await run('folder.create', { workspaceId, parentId: null, name: 'Moved target' })) as { id: string }
    const found = (await run('request.search', { workspaceId, query: 'Login_copy' })) as Array<{ id: string }>
    await run('node.move', { workspaceId, nodeId: found[0]?.id ?? '', parentId: target.id })
    const copy = (await run('request.get', { workspaceId, requestId: found[0]?.id ?? '' })) as { id: string }
    assert.equal(copy.id, found[0]?.id)
  })
})

describe('environments and variables', () => {
  let environmentId = ''

  it('creates an environment and sets non-secret variables', async () => {
    environmentId = ((await run('environment.create', { workspaceId, name: 'staging' })) as { id: string }).id
    await run('variable.set', { workspaceId, scope: 'global', name: 'baseUrl', value: baseUrl })
    await run('variable.set', { workspaceId, scope: 'environment', environmentId, name: 'token', value: 'abc123' })
    const listed = (await run('environment.list', { workspaceId })) as { environments: Array<{ id: string; variables: Array<{ name: string; value: string }> }> }
    const staging = listed.environments.find((item) => item.id === environmentId)
    assert.equal(staging?.variables[0]?.value, 'abc123')
  })

  it('creates secret variables empty and refuses to set their values', async () => {
    await run('variable.set', { workspaceId, scope: 'environment', environmentId, name: 'clientSecret', secret: true })
    await assert.rejects(run('variable.set', { workspaceId, scope: 'environment', environmentId, name: 'clientSecret', value: 'nope' }), /is a secret/)
    const listed = (await run('environment.list', { workspaceId })) as { environments: Array<{ variables: Array<{ name: string; value: string; secret: boolean }> }> }
    const secret = listed.environments.flatMap((item) => item.variables).find((row) => row.name === 'clientSecret')
    assert.equal(secret?.secret, true)
    assert.equal(secret?.value, '<secret>')
  })

  it('activates an environment and duplicates it with a _copy name', async () => {
    await run('environment.activate', { workspaceId, environmentId })
    const copy = (await run('environment.duplicate', { workspaceId, environmentId })) as { name: string }
    assert.equal(copy.name, 'staging_copy')
  })
})

describe('changes preview and apply', () => {
  it('applies a previewed batch and refuses a stale one', async () => {
    const preview = (await run('changes.preview', {
      workspaceId,
      operations: [{ action: 'create_folder', parentId: null, name: 'Previewed' }],
    })) as { previewId: string; changes: unknown[] }
    assert.equal(preview.changes.length, 1)
    await run('changes.apply', { previewId: preview.previewId })
    const { tree } = (await run('tree.get', { workspaceId })) as { tree: Array<{ name: string }> }
    assert.ok(tree.some((node) => node.name === 'Previewed'))

    const stale = (await run('changes.preview', { workspaceId, operations: [{ action: 'create_folder', parentId: null, name: 'Stale' }] })) as { previewId: string }
    await run('folder.create', { workspaceId, parentId: null, name: 'Newer edit' })
    await assert.rejects(run('changes.apply', { previewId: stale.previewId }), /changed after this preview/)
  })

  it('creates a folder and the requests inside it in one previewed batch', async () => {
    const folderId = globalThis.crypto.randomUUID()
    const preview = (await run('changes.preview', {
      workspaceId,
      operations: [
        { action: 'create_folder', id: folderId, parentId: null, name: 'Bundled' },
        { action: 'create_request', parentId: folderId, request: { name: 'Login', method: 'POST', url: '/login' } },
      ],
    })) as { previewId: string; changes: unknown[] }
    assert.equal(preview.changes.length, 2)
    await run('changes.apply', { previewId: preview.previewId })
    await assert.rejects(
      run('changes.preview', { workspaceId, operations: [{ action: 'create_folder', id: folderId, parentId: null, name: 'Again' }] }),
      /already in use/,
    )
    const { tree } = (await run('tree.get', { workspaceId })) as { tree: Array<{ name: string; children?: Array<{ name: string }> }> }
    assert.deepEqual(tree.find((node) => node.name === 'Bundled')?.children?.map((child) => child.name), ['Login'])
  })

  it('keeps a preview on disk for the next process, private, until it is applied or expires', async () => {
    const preview = async (name: string) => {
      const { previewId } = (await run('changes.preview', { workspaceId, operations: [{ action: 'create_folder', parentId: null, name }] })) as { previewId: string }
      return { previewId, path: join(dataDir, 'change-previews', `${previewId}.json`) }
    }
    const applied = await preview('On disk')
    if (process.platform !== 'win32') assert.equal(statSync(applied.path).mode & 0o777, 0o600)
    await run('changes.apply', { previewId: applied.previewId })
    assert.equal(existsSync(applied.path), false)

    const expired = await preview('Expired')
    writeFileSync(expired.path, JSON.stringify({ ...JSON.parse(readFileSync(expired.path, 'utf8')), expiresAt: 0 }))
    await assert.rejects(run('changes.apply', { previewId: expired.previewId }), /expired or was not found/)
    await assert.rejects(run('changes.apply', { previewId: '../workspace' }), /Invalid parameters/)
  })

  it('refuses writes to a viewer workspace', async () => {
    const viewerId = (await run('workspace.create', { name: 'Shared view' })) as { id: string }
    updateWorkspace(viewerId.id, (workspace) => ({ ...workspace, role: 'viewer' }))
    await assert.rejects(run('folder.create', { workspaceId: viewerId.id, parentId: null, name: 'Nope' }), /read-only/)
  })
})

describe('request.send', () => {
  it('sends with variables and bearer auth from the chosen environment', async () => {
    const environments = (await run('environment.list', { workspaceId })) as { environments: Array<{ id: string; name: string }> }
    const staging = environments.environments.find((item) => item.name === 'staging')?.id ?? ''
    const request = (await run('request.create', {
      workspaceId,
      parentId: null,
      request: { name: 'Ping', method: 'GET', url: '{{baseUrl}}/ping', auth: { type: 'bearer', token: '{{token}}' } },
    })) as { id: string }
    const result = (await run('request.send', { workspaceId, requestId: request.id, environmentId: staging })) as { status: number; headers: Record<string, string>; body: string }
    assert.equal(result.status, 201)
    assert.equal(result.headers['x-echo-auth'], 'Bearer abc123')
    assert.equal(JSON.parse(result.body).path, '/ping')
  })

  it('names the variables that are missing instead of sending', async () => {
    const request = (await run('request.create', {
      workspaceId,
      parentId: null,
      request: { name: 'Needs secret', method: 'GET', url: '{{baseUrl}}/x', headers: [{ name: 'X-Key', value: '{{clientSecret}}', enabled: true }] },
    })) as { id: string }
    await assert.rejects(run('request.send', { workspaceId, requestId: request.id, environmentId: null }), /clientSecret/)
  })

  it('sends a urlencoded body from the form fields', async () => {
    const request = (await run('request.create', {
      workspaceId,
      parentId: null,
      request: {
        name: 'Form',
        method: 'POST',
        url: '{{baseUrl}}/form',
        bodyMode: 'urlencoded',
        bodyFields: [{ name: 'user', value: 'ana', enabled: true, type: 'text' }],
      },
    })) as { id: string }
    const result = (await run('request.send', { workspaceId, requestId: request.id, environmentId: null })) as { body: string }
    assert.equal(JSON.parse(result.body).body, 'user=ana')
  })
})

describe('request sections', () => {
  let id = ''
  it('creates a request and keeps {{variable}} references visible on read', async () => {
    const created = (await run('request.create', {
      workspaceId,
      parentId: null,
      request: { name: 'Orders', method: 'post', url: '{{baseUrl}}/orders', auth: { type: 'bearer', token: '{{accessToken}}' } },
    })) as { id: string }
    id = created.id
    const read = (await run('request.get', { workspaceId, requestId: id })) as { auth: { token: string } }
    assert.equal(read.auth.token, '{{accessToken}}')
  })

  it('hides a literal bearer token', async () => {
    await run('request.update', { workspaceId, requestId: id, patch: { auth: { type: 'bearer', token: 'eyJhbGciOi.literal' } } })
    const read = (await run('request.get', { workspaceId, requestId: id })) as { auth: { token: string } }
    assert.equal(read.auth.token, '<redacted>')
  })

  it('refuses to write a hidden value back, so the stored secret survives', async () => {
    await assert.rejects(run('request.update', { workspaceId, requestId: id, patch: { auth: { type: 'bearer', token: '<redacted>' } } }), /was not shown/)
    await assert.rejects(run('request.create', { workspaceId, parentId: null, request: { name: 'Copy', method: 'GET', url: '/x?token=<redacted>' } }), /was not shown/)
  })

  it('hides a token in a templated URL and a password in GraphQL variables', async () => {
    const made = (await run('request.create', {
      workspaceId,
      parentId: null,
      request: { name: 'Query', method: 'POST', url: '{{baseUrl}}/graphql?token=sample-literal', bodyMode: 'graphql', bodyVariables: '{"password":"sample-literal"}' },
    })) as { id: string }
    const read = await run('request.get', { workspaceId, requestId: made.id })
    assert.ok(!JSON.stringify(read).includes('sample-literal'), JSON.stringify(read))
    await run('request.delete', { workspaceId, requestId: made.id, confirm: true })
  })

  it('updates headers, params, body, responses, and docs in one patch and keeps auth', async () => {
    await run('request.update', {
      workspaceId,
      requestId: id,
      patch: {
        auth: { type: 'bearer', token: '{{accessToken}}' },
        headers: [{ name: 'X-Trace', value: '{{traceId}}', enabled: true }],
        params: [{ name: 'expand', value: 'items', enabled: true }],
        bodyMode: 'json',
        body: '{"sku":"A1"}',
        responses: [{ statusCode: '201', description: 'Created', content: [] }],
        documentation: 'Creates an order.',
      },
    })
    const read = (await run('request.get', { workspaceId, requestId: id })) as Record<string, unknown>
    assert.deepEqual(read.auth, { type: 'bearer', token: '{{accessToken}}' })
    assert.equal((read.headers as Array<{ value: string }>)[0]?.value, '{{traceId}}')
    assert.equal((read.params as Array<{ name: string }>)[0]?.name, 'expand')
    assert.equal(read.bodyMode, 'json')
    assert.equal((read.responses as Array<{ statusCode: string }>)[0]?.statusCode, '201')
    assert.equal(read.documentation, 'Creates an order.')
  })

  it('rejects an unknown body mode with a readable message', async () => {
    await assert.rejects(run('request.update', { workspaceId, requestId: id, patch: { bodyMode: 'soap' } }), /Invalid parameters: patch\.bodyMode/)
  })
})

describe('persistence', () => {
  it('keeps the stored workspace shape the desktop app reads', () => {
    const { workspace } = readWorkspace(workspaceId)
    assert.equal(workspace.cloudId, null)
    assert.ok(Array.isArray(workspace.tree))
    assert.ok(workspace.variables && Array.isArray(workspace.variables.environments))
    writeFileSync(join(dataDir, 'ok.txt'), 'ok')
  })
})

describe('request.send target confirmation', () => {
  it('fills a path parameter such as :id into the URL before sending', async () => {
    const environments = (await run('environment.list', { workspaceId })) as { environments: Array<{ id: string; name: string }> }
    const staging = environments.environments.find((item) => item.name === 'staging')?.id ?? ''
    const request = (await run('request.create', {
      workspaceId,
      parentId: null,
      request: { name: 'Path', method: 'GET', url: '{{baseUrl}}/users/:id/orders', pathParams: [{ name: 'id', value: '42', enabled: true }] },
    })) as { id: string }
    const result = (await run('request.send', { workspaceId, requestId: request.id, environmentId: staging, dryRun: true })) as { url: string }
    assert.match(result.url, /\/users\/42\/orders$/)
  })

  it('refuses to send when a path parameter has no value', async () => {
    const environments = (await run('environment.list', { workspaceId })) as { environments: Array<{ id: string; name: string }> }
    const staging = environments.environments.find((item) => item.name === 'staging')?.id ?? ''
    const request = (await run('request.create', { workspaceId, parentId: null, request: { name: 'Unfilled', method: 'GET', url: '{{baseUrl}}/users/:userId' } })) as { id: string }
    await assert.rejects(run('request.send', { workspaceId, requestId: request.id, environmentId: staging, dryRun: true }), /userId/)
  })

  it('dry run returns the URL it would call without sending', async () => {
    const environments = (await run('environment.list', { workspaceId })) as { environments: Array<{ id: string; name: string }> }
    const staging = environments.environments.find((item) => item.name === 'staging')?.id ?? ''
    const request = (await run('request.create', { workspaceId, parentId: null, request: { name: 'Dry', method: 'GET', url: '{{baseUrl}}/dry' } })) as { id: string }
    const result = (await run('request.send', { workspaceId, requestId: request.id, environmentId: staging, dryRun: true })) as { dryRun: boolean; method: string; url: string }
    assert.equal(result.dryRun, true)
    assert.equal(result.method, 'GET')
    assert.match(result.url, /\/dry$/)
  })

  it('refuses to send when the URL differs from the one confirmed', async () => {
    const environments = (await run('environment.list', { workspaceId })) as { environments: Array<{ id: string; name: string }> }
    const staging = environments.environments.find((item) => item.name === 'staging')?.id ?? ''
    const request = (await run('request.create', { workspaceId, parentId: null, request: { name: 'Moved', method: 'GET', url: '{{baseUrl}}/moved' } })) as { id: string }
    await assert.rejects(
      run('request.send', { workspaceId, requestId: request.id, environmentId: staging, confirmUrl: 'http://elsewhere.test/moved' }),
      /target changed/,
    )
  })

  it('sends when the confirmed URL matches', async () => {
    const environments = (await run('environment.list', { workspaceId })) as { environments: Array<{ id: string; name: string }> }
    const staging = environments.environments.find((item) => item.name === 'staging')?.id ?? ''
    const request = (await run('request.create', { workspaceId, parentId: null, request: { name: 'Confirmed', method: 'GET', url: '{{baseUrl}}/ping' } })) as { id: string }
    const dry = (await run('request.send', { workspaceId, requestId: request.id, environmentId: staging, dryRun: true })) as { url: string }
    const sent = (await run('request.send', { workspaceId, requestId: request.id, environmentId: staging, confirmUrl: dry.url })) as { status: number }
    assert.equal(sent.status, 201)
  })

  it('the MCP surface requires a dry run or a confirmed URL before a send', () => {
    assert.match(missingTargetConfirmation('request.send', {}) ?? '', /dryRun/)
    assert.equal(missingTargetConfirmation('request.send', { dryRun: true }), null)
    assert.equal(missingTargetConfirmation('request.send', { confirmUrl: 'http://x.test' }), null)
    assert.equal(missingTargetConfirmation('request.get', {}), null)
  })
})

describe('variables and revisions', () => {
  // Writes the stored secret the way the desktop app does, so a secret change can be seen without reading its value.
  const storeSecret = (workspaceId: string, variableId: string, sealed: string) => {
    const connection = new DatabaseSync(join(dataDir, 'workspace.sqlite'))
    connection
      .prepare('INSERT INTO secrets (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(`workspace-variable:${workspaceId}:${variableId}`, Buffer.from(sealed))
    connection.close()
  }

  it('variable.get returns a value with its revision, and never a secret value', async () => {
    const ws = (await run('workspace.create', { name: 'Vars' })) as { id: string }
    await run('variable.set', { workspaceId: ws.id, scope: 'global', name: 'baseUrl', value: 'https://a.test', expectedRevision: null })
    const got = (await run('variable.get', { workspaceId: ws.id, scope: 'global', name: 'baseUrl' })) as { value: string; revision: string | null; exists: boolean }
    assert.equal(got.exists, true)
    assert.equal(got.value, 'https://a.test')
    assert.ok(got.revision)

    await run('variable.set', { workspaceId: ws.id, scope: 'global', name: 'token', secret: true, expectedRevision: null })
    const secret = (await run('variable.get', { workspaceId: ws.id, scope: 'global', name: 'token' })) as { value: string; secret: boolean }
    assert.equal(secret.secret, true)
    assert.equal(secret.value, '<secret>')
  })

  it('refuses an update based on a revision that is out of date', async () => {
    const ws = (await run('workspace.create', { name: 'Stale' })) as { id: string }
    await run('variable.set', { workspaceId: ws.id, scope: 'global', name: 'host', value: 'one', expectedRevision: null })
    const first = (await run('variable.get', { workspaceId: ws.id, scope: 'global', name: 'host' })) as { revision: string }
    await run('variable.set', { workspaceId: ws.id, scope: 'global', name: 'host', value: 'two', expectedRevision: first.revision })

    await assert.rejects(
      run('variable.set', { workspaceId: ws.id, scope: 'global', name: 'host', value: 'three', expectedRevision: first.revision }),
      /changed since you read it/,
    )
    assert.equal((await run('variable.get', { workspaceId: ws.id, scope: 'global', name: 'host' }) as { value: string }).value, 'two')
  })

  it('refuses to create a variable that already exists', async () => {
    const ws = (await run('workspace.create', { name: 'Exists' })) as { id: string }
    await run('variable.set', { workspaceId: ws.id, scope: 'global', name: 'region', value: 'eu', expectedRevision: null })
    await assert.rejects(run('variable.set', { workspaceId: ws.id, scope: 'global', name: 'region', value: 'us', expectedRevision: null }), /already exists/)
  })

  it('sees a secret that the app set again, so a stale delete is refused', async () => {
    const ws = (await run('workspace.create', { name: 'Secrets' })) as { id: string }
    await run('variable.set', { workspaceId: ws.id, scope: 'global', name: 'apiKey', secret: true, expectedRevision: null })
    const before = (await run('variable.get', { workspaceId: ws.id, scope: 'global', name: 'apiKey' })) as { id: string; revision: string }

    storeSecret(ws.id, before.id, 'sealed-value-1')
    const after = (await run('variable.get', { workspaceId: ws.id, scope: 'global', name: 'apiKey' })) as { revision: string }
    assert.notEqual(after.revision, before.revision)

    await assert.rejects(run('variable.delete', { workspaceId: ws.id, scope: 'global', name: 'apiKey', confirm: true, expectedRevision: before.revision }), /changed since you read it/)
  })

  it('the MCP surface requires a revision for variable writes, and not for reads', () => {
    assert.match(missingVariableRevision('variable.set', { name: 'x' }) ?? '', /variable.get/)
    assert.match(missingVariableRevision('variable.delete', {}) ?? '', /variable.get/)
    assert.equal(missingVariableRevision('variable.set', { expectedRevision: null }), null)
    assert.equal(missingVariableRevision('variable.get', {}), null)
  })
})

describe('accounts and cloud copies', () => {
  // The desktop app writes the signed-in account id to app_settings. The CLI reads it from there.
  const setActiveAccount = (userId: string | null) => {
    const connection = new DatabaseSync(join(dataDir, 'workspace.sqlite'))
    connection.exec('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    if (userId === null) connection.exec("DELETE FROM app_settings WHERE key = 'active-account'")
    else
      connection
        .prepare("INSERT INTO app_settings (key, value) VALUES ('active-account', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(userId)
    connection.close()
  }

  after(() => setActiveAccount(null))

  it('a new local workspace belongs to the device, not to an account', async () => {
    setActiveAccount('account-a')
    const created = (await run('workspace.create', { name: 'Device vault item' })) as { id: string }
    assert.equal(readWorkspace(created.id).workspace.accountId ?? null, null)
    setActiveAccount('account-b')
    assert.ok(((await run('workspace.list', {})) as Array<{ id: string }>).some((item) => item.id === created.id))
  })

  it('lists and reads only the active account’s cloud copies', async () => {
    setActiveAccount('account-a')
    const mine = (await run('workspace.create', { name: 'Mine' })) as { id: string }
    updateWorkspace(mine.id, (workspace) => ({ ...workspace, cloudId: 'cloud-mine', accountId: 'account-a' }))
    setActiveAccount('account-b')
    const theirs = (await run('workspace.create', { name: 'Theirs' })) as { id: string }
    updateWorkspace(theirs.id, (workspace) => ({ ...workspace, cloudId: 'cloud-theirs', accountId: 'account-b' }))

    const listed = (await run('workspace.list', {})) as Array<{ id: string }>
    assert.ok(listed.some((item) => item.id === theirs.id))
    assert.ok(!listed.some((item) => item.id === mine.id))
    assert.throws(() => readWorkspace(mine.id), /was not found/)
  })

  it('lets MCP edit a cloud copy, and the edit stays on this device until the desktop app pushes it', async () => {
    setActiveAccount(null)
    const created = (await run('workspace.create', { name: 'Cloud copy' })) as { id: string }
    updateWorkspace(created.id, (workspace) => ({ ...workspace, cloudId: 'cloud-copy-1', baseTree: workspace.tree }))
    await run('folder.create', { workspaceId: created.id, parentId: null, name: 'Added by MCP' })
    const stored = readWorkspace(created.id).workspace
    assert.equal(stored.cloudId, 'cloud-copy-1')
    assert.equal(stored.tree.length, 1)
    assert.deepEqual(stored.baseTree, [])
  })

  it('still refuses a viewer’s edit to a cloud copy', async () => {
    setActiveAccount(null)
    const created = (await run('workspace.create', { name: 'Viewed copy' })) as { id: string }
    updateWorkspace(created.id, (workspace) => ({ ...workspace, cloudId: 'cloud-copy-2', role: 'viewer' }))
    await assert.rejects(run('folder.create', { workspaceId: created.id, parentId: null, name: 'Nope' }), /read-only/)
  })

  it('keeps an existing accountId when a collection changes', async () => {
    const created = (await run('workspace.create', { name: 'Edited' })) as { id: string }
    updateWorkspace(created.id, (workspace) => ({ ...workspace, accountId: 'account-a' }))
    await run('folder.create', { workspaceId: created.id, parentId: null, name: 'Folder' })
    assert.equal(readWorkspace(created.id).workspace.accountId, 'account-a')
  })
})

// A local file path is set by the desktop app, never through MCP: an AI client could otherwise point a request at any file and send it out.
function setLocalFilePaths(workspaceIdValue: string, requestId: string, paths: { bodyPath?: string; fieldPath?: string }) {
  const apply = (nodes: unknown[]): unknown[] =>
    nodes.map((node) => {
      const item = node as Record<string, unknown>
      if (item.id === requestId) {
        const fields = Array.isArray(item.bodyFields) ? (item.bodyFields as Array<Record<string, unknown>>) : []
        return {
          ...item,
          ...(paths.bodyPath ? { bodyPath: paths.bodyPath } : {}),
          ...(paths.fieldPath ? { bodyFields: fields.map((field) => (field.type === 'file' ? { ...field, filePath: paths.fieldPath } : field)) } : {}),
        }
      }
      return item.kind === 'folder' ? { ...item, children: apply(item.children as unknown[]) } : item
    })
  updateWorkspace(workspaceIdValue, (workspace) => ({ ...workspace, tree: apply(workspace.tree) as typeof workspace.tree }))
}

describe('request.send file bodies', () => {
  it('sends a form-data request with text fields and a file field', async () => {
    const environments = (await run('environment.list', { workspaceId })) as { environments: Array<{ id: string; name: string }> }
    const staging = environments.environments.find((item) => item.name === 'staging')?.id ?? ''
    const filePath = join(dataDir, 'report.txt')
    writeFileSync(filePath, 'hello file')
    const request = (await run('request.create', {
      workspaceId,
      parentId: null,
      request: {
        name: 'Upload form',
        method: 'POST',
        url: '{{baseUrl}}/upload',
        bodyMode: 'form-data',
        bodyFields: [
          { name: 'title', value: 'Report', enabled: true, type: 'text' },
          { name: 'doc', value: '', enabled: true, type: 'file', filePath, fileName: 'report.txt' },
        ],
      },
    })) as { id: string }
    setLocalFilePaths(workspaceId, request.id, { fieldPath: filePath })
    const result = (await run('request.send', { workspaceId, requestId: request.id, environmentId: staging })) as { body: string }
    const echoed = (JSON.parse(result.body) as { body: string }).body
    assert.ok(echoed.includes('name="title"'))
    assert.ok(echoed.includes('Report'))
    assert.ok(echoed.includes('hello file'))
  })

  it('sends a file body with its bytes', async () => {
    const environments = (await run('environment.list', { workspaceId })) as { environments: Array<{ id: string; name: string }> }
    const staging = environments.environments.find((item) => item.name === 'staging')?.id ?? ''
    const bodyPath = join(dataDir, 'payload.json')
    writeFileSync(bodyPath, '{"ok":true}')
    const request = (await run('request.create', {
      workspaceId,
      parentId: null,
      request: { name: 'Upload file', method: 'PUT', url: '{{baseUrl}}/raw', bodyMode: 'file', bodyMimeType: 'application/json' },
    })) as { id: string }
    setLocalFilePaths(workspaceId, request.id, { bodyPath })
    const result = (await run('request.send', { workspaceId, requestId: request.id, environmentId: staging })) as { body: string }
    assert.equal((JSON.parse(result.body) as { body: string }).body, '{"ok":true}')
  })
})


describe('saved responses, OpenAPI, and client code', () => {
  let requestId = ''
  before(async () => {
    const created = (await run('request.create', {
      workspaceId,
      parentId: null,
      request: { name: 'Token', method: 'POST', url: '{{baseUrl}}/token', headers: [{ name: 'Authorization', value: 'Bearer literal-secret', enabled: true }] },
    })) as { id: string }
    requestId = created.id
  })

  it('lists, reads with tokens hidden, and deletes a saved response only when confirmed', async () => {
    await saveResponse(dataDir, { workspaceId, requestId, environmentId: null, url: 'https://x.example.com/', status: 200, statusText: 'OK', headers: { 'set-cookie': 'sid=abc', location: '/next?token=sample-literal' }, body: '{"data":{"token":"abc","name":"ok"}}' })
    const list = (await run('response.list', { workspaceId, environmentId: null })) as { responses: Array<{ requestId: string; requestName: string | null }> }
    assert.ok(list.responses.some((item) => item.requestId === requestId && item.requestName === 'Token'))
    const read = (await run('response.get', { workspaceId, requestId, environmentId: null })) as { headers: Record<string, string>; body: string }
    assert.equal(read.headers['set-cookie'], '<redacted>')
    assert.equal(read.headers.location, '/next?token=<redacted>')
    assert.ok(read.body.includes('"name": "ok"') && !read.body.includes('"abc"'))
    await assert.rejects(async () => run('response.delete', { workspaceId, requestId, environmentId: null }))
    assert.deepEqual(await run('response.delete', { workspaceId, requestId, environmentId: null, confirm: true }), { deleted: true, requestId, environmentId: null })
    await assert.rejects(async () => run('response.get', { workspaceId, requestId, environmentId: null }), /no saved response/)
  })

  it('generates a cURL template without the literal secret', async () => {
    const result = (await run('request.client_code', { workspaceId, requestId })) as { code: string }
    assert.match(result.code, /\{\{baseUrl\}\}\/token/)
    assert.ok(!result.code.includes('literal-secret'))
  })

  it('exports OpenAPI and imports it back as a preview that changes nothing until applied', async () => {
    const exported = (await run('openapi.export', { workspaceId, format: 'json' })) as { text: string; requestCount: number }
    assert.ok(exported.requestCount > 0)
    assert.ok(!exported.text.includes('literal-secret'))
    const spec = JSON.stringify({ openapi: '3.0.0', info: { title: 'Pets', version: '1' }, paths: { '/pets': { get: { summary: 'List pets', responses: { '200': { description: 'ok' } } } } } })
    const before = ((await run('tree.get', { workspaceId })) as { tree: unknown[] }).tree.length
    const preview = (await run('openapi.import_preview', { workspaceId, spec })) as { previewId: string; source: { requestCount: number }; changes: unknown[] }
    assert.equal(preview.source.requestCount, 1)
    assert.ok(preview.changes.length >= 1)
    assert.equal(((await run('tree.get', { workspaceId })) as { tree: unknown[] }).tree.length, before)
    await run('changes.apply', { previewId: preview.previewId })
    assert.ok(((await run('tree.get', { workspaceId })) as { tree: unknown[] }).tree.length > before)
    await assert.rejects(async () => run('openapi.import_preview', { workspaceId, spec: '{"hello":1}' }))
  })
})
