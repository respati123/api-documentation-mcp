import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

const server = join(process.cwd(), '../cloud/server/src/lib/redaction.ts')

// The cases live with the server rules. CI checks out this repo only, so this runs where cloud/ sits next to it.
describe('the redaction rules', { skip: !existsSync(server) }, () => {
  it('are the same file as the server rules', () => {
    assert.equal(readFileSync(join(process.cwd(), 'src/redaction.ts'), 'utf8'), readFileSync(server, 'utf8'))
  })
})
