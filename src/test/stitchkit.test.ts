import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bundleArgs, toolName } from '../stitchkit/cli.js'

describe('stitchkit cli', () => {
  it('adds the stitchkit_ prefix once', () => {
    assert.equal(toolName('apply_design'), 'stitchkit_apply_design')
    assert.equal(toolName('stitchkit_apply_design'), 'stitchkit_apply_design')
  })

  it('turns an array of operations into apply arguments', () => {
    const ops = [{ op: 'delete_screen', screenId: 's1' }]
    assert.deepEqual(bundleArgs(JSON.stringify(ops), 'p1', false), { ops, projectId: 'p1' })
  })

  it('keeps expect and resolveComments from an object bundle, and sets dryRun', () => {
    const body = { ops: [{ op: 'x' }], expect: { s1: 3 }, resolveComments: { ids: ['c1'], note: 'done' } }
    assert.deepEqual(bundleArgs(JSON.stringify(body), 'p1', true), { ...body, projectId: 'p1', dryRun: true })
  })

  it('refuses a bundle that is not JSON or has no operations', () => {
    assert.throws(() => bundleArgs('not json', 'p1', false), /must be JSON/)
    assert.throws(() => bundleArgs('[]', 'p1', false), /no operations/)
    assert.throws(() => bundleArgs('{"expect":{}}', 'p1', false), /no operations/)
  })

  it('does not let the file choose the project', () => {
    assert.equal(bundleArgs('{"projectId":"other","ops":[{"op":"x"}]}', 'p1', false).projectId, 'p1')
  })
})
