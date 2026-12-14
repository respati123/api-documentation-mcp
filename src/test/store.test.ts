import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { dataDirectory } from '../store.js'

// XDG_CONFIG_HOME only moves the base folder on Linux.
describe('dataDirectory', { skip: process.platform !== 'linux' }, () => {
  it('always uses the restriflow folder, even when other app folders exist', () => {
    const base = mkdtempSync(join(tmpdir(), 'api-docs-store-'))
    const saved = { dir: process.env.API_DOCS_USER_DATA_DIR, xdg: process.env.XDG_CONFIG_HOME }
    delete process.env.API_DOCS_USER_DATA_DIR
    process.env.XDG_CONFIG_HOME = base
    const addDatabase = (name: string) => {
      mkdirSync(join(base, name))
      writeFileSync(join(base, name, 'workspace.sqlite'), '')
    }
    try {
      assert.equal(dataDirectory(), join(base, 'restriflow'))
      addDatabase('api-documentation-bit')
      addDatabase('RestriFlow')
      assert.equal(dataDirectory(), join(base, 'restriflow'))
    } finally {
      if (saved.dir === undefined) delete process.env.API_DOCS_USER_DATA_DIR
      else process.env.API_DOCS_USER_DATA_DIR = saved.dir
      if (saved.xdg === undefined) delete process.env.XDG_CONFIG_HOME
      else process.env.XDG_CONFIG_HOME = saved.xdg
      rmSync(base, { recursive: true, force: true })
    }
  })
})
