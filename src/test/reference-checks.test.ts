import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyOperation } from '../operations.js'
import { checkReference, referenceProblems } from '../response-references.js'
import { variableNameSchema } from '../schemas.js'
import { hideDerived } from '../send.js'
import type { SyncTreeNode } from '../types.js'

describe('reference syntax, checked when it is written', () => {
  it('accepts every reference shape the desktop app writes', () => {
    for (const text of [
      'response.login.body.$.data.items[0].id',
      'response.login.raw',
      'response.login.url',
      'response.login.header.Content-Type',
      'response.login.body.$.id|trigger=noHistory',
      'response.login.body.$.id|trigger=expired,maxAge=60',
      'request.name',
      'request.query.page',
      'request.header.Accept',
    ]) {
      assert.doesNotThrow(() => checkReference(text), text)
    }
  })

  it('refuses a wrong attribute, a path that does not start with $, a missing key, and a bad option', () => {
    assert.match(referenceProblems('{{response.login.cookie}}')[0], /Unknown response attribute "cookie"/)
    assert.match(referenceProblems('{{response.login.body.data.id}}')[0], /must start with \$/)
    assert.match(referenceProblems('{{response.login.raw.extra}}')[0], /does not take a path/)
    assert.match(referenceProblems('{{response.login.header}}')[0], /needs a header name/)
    assert.match(referenceProblems('{{request.query}}')[0], /needs a query name/)
    assert.match(referenceProblems('{{request.color}}')[0], /Unknown request attribute "color"/)
    assert.match(referenceProblems('{{response.login.raw|trigger=expired}}')[0], /needs maxAge/)
  })

  it('ignores text that is not a reference', () => {
    assert.deepEqual(referenceProblems('{{host}} and plain text'), [])
  })

  it('refuses a request whose body holds a wrong reference, so the change is not previewed', () => {
    const create = {
      action: 'create_request' as const,
      parentId: null,
      request: { name: 'Login', method: 'POST', url: '/login', body: '{"t":"{{response.login.body.data.id}}"}' },
    }
    assert.throws(() => applyOperation([] as SyncTreeNode[], create), /must start with \$/)
  })

  it('refuses a variable name that uses the request. prefix', () => {
    assert.equal(variableNameSchema.safeParse('request.token').success, false)
    assert.equal(variableNameSchema.safeParse('response.token').success, false)
    assert.equal(variableNameSchema.safeParse('token').success, true)
  })
})

describe('hiding values a reference read', () => {
  it('hides the remembered values, longest first, and leaves the rest', () => {
    const derived = new Set(['abcdef', 'abcdefgh'])
    assert.equal(hideDerived('x abcdefgh y abcdef z', derived), 'x <redacted> y <redacted> z')
  })
})
