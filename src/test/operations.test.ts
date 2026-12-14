import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyOperation } from '../operations.js'
import type { ChangeOperation, SyncTreeNode } from '../types.js'

const success = { statusCode: '200', description: 'Signed in', content: [{ mediaType: 'application/json', schema: '{}', example: '{"token":"example"}' }] }
const unauthorized = { statusCode: '401', description: 'Wrong email or password', content: [{ mediaType: 'application/json', schema: '{}', example: '{"code":"INVALID_CREDENTIALS"}' }] }
const login = { name: 'Login', method: 'POST', url: '{{baseUrl}}/api/auth/login', auth: { type: 'none' }, responses: [success, unauthorized] }

function create(request: Record<string, unknown>): ChangeOperation {
  return { action: 'create_request', parentId: null, request } as unknown as ChangeOperation
}

describe('documented responses', () => {
  it('accepts a request with a success and an error response', () => {
    const result = applyOperation([], create(login))
    assert.equal(result.summary.target, 'Login')
  })

  it('rejects a request without responses', () => {
    assert.throws(() => applyOperation([], create({ ...login, responses: [] })), /needs at least one documented response/)
  })

  it('rejects a response without a description', () => {
    assert.throws(() => applyOperation([], create({ ...login, responses: [{ ...success, description: ' ' }, unauthorized] })), /needs a description/)
  })

  it('rejects a response with a body status and no example', () => {
    const empty = { ...success, content: [{ mediaType: 'application/json', schema: '{}', example: ' ' }] }
    assert.throws(() => applyOperation([], create({ ...login, responses: [empty, unauthorized] })), /Response 200 of "Login" needs an example body/)
  })

  it('accepts a 204 response without a body', () => {
    const logout = { name: 'Logout', method: 'POST', url: '{{baseUrl}}/api/auth/logout', auth: { type: 'none' }, responses: [{ statusCode: '204', description: 'Session ended', content: [] }] }
    assert.equal(applyOperation([], create(logout)).summary.target, 'Logout')
  })

  it('accepts a 101 upgrade response without a body', () => {
    const events = { name: 'Open Sync Events', method: 'GET', url: '{{baseUrl}}/api/sync/events', auth: { type: 'none' }, responses: [{ statusCode: '101', description: 'Switches to a WebSocket', content: [] }, { statusCode: '400', description: 'Connection could not open', content: [{ mediaType: 'application/json', schema: '{}', example: '{"code":"WEBSOCKET_UNAVAILABLE"}' }] }] }
    assert.equal(applyOperation([], create(events)).summary.target, 'Open Sync Events')
  })

  it('rejects a request without a 2xx response', () => {
    assert.throws(() => applyOperation([], create({ ...login, responses: [unauthorized] })), /needs a success response/)
  })

  it('rejects an authenticated request without an error response', () => {
    const me = { name: 'Get Me', method: 'GET', url: '{{baseUrl}}/api/me', auth: { type: 'bearer', token: '{{accessToken}}' }, responses: [{ ...success, statusCode: '200' }] }
    assert.throws(() => applyOperation([], create(me)), /uses authentication, so it needs an error response/)
  })

  it('rejects an update that removes every response', () => {
    const tree: SyncTreeNode[] = applyOperation([], create(login)).tree
    const id = tree[0].id
    assert.throws(
      () => applyOperation(tree, { action: 'update_request', requestId: id, patch: { responses: [] } } as unknown as ChangeOperation),
      /needs at least one documented response/,
    )
  })
})
