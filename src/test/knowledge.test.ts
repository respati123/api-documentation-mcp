import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { installHook } from '../knowledge/hook.js'
import { knowledgeDir, pullReport, readPullState, writeKnowledge } from '../knowledge/pull.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-knowledge-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const at = (path: string) => join(knowledgeDir(dir), path)
const read = (path: string) => readFileSync(at(path), 'utf8')

describe('knowledge pull', () => {
  const first = { version: 'v1', files: { 'INDEX.md': '# Index', 'pages/shop.md': '# Shop', 'pages/old.md': '# Old' } }

  it('writes read-only copies, keeps them out of git, and remembers the workspace and version', async () => {
    const result = await writeKnowledge(dir, 'ws', first)
    assert.deepEqual(result.written.sort(), ['INDEX.md', 'pages/old.md', 'pages/shop.md'])
    assert.equal(read('pages/shop.md'), '# Shop')
    assert.equal(statSync(at('pages/shop.md')).mode & 0o222, 0)
    assert.equal(read('.version'), 'v1\n')
    assert.equal(read('.gitignore'), '*\n')
    assert.deepEqual(await readPullState(dir), { workspaceId: 'ws', files: ['INDEX.md', 'pages/old.md', 'pages/shop.md'] })
  })

  it('rewrites only what changed and removes only what an earlier pull wrote', async () => {
    await writeKnowledge(dir, 'ws', first)
    writeFileSync(at('pages/mine.md'), 'my note')
    const result = await writeKnowledge(dir, 'ws', { version: 'v2', files: { 'INDEX.md': '# Index', 'pages/shop.md': '# Shop 2' } })
    assert.deepEqual(result, { written: ['pages/shop.md'], removed: ['pages/old.md'] })
    assert.equal(read('pages/shop.md'), '# Shop 2')
    assert.equal(existsSync(at('pages/old.md')), false)
    assert.equal(read('pages/mine.md'), 'my note')
    assert.equal(read('.version'), 'v2\n')
  })

  it('refuses a path that leaves the knowledge folder, from the server or from a tampered manifest', async () => {
    for (const path of ['../../evil.md', '/etc/evil.md', 'pages/../../evil.md', 'pages/.hidden.md', 'a/b/c.md', 'pages/x.sh']) {
      await assert.rejects(writeKnowledge(dir, 'ws', { version: 'v', files: { [path]: 'x' } }), /not a knowledge file/)
    }
    await writeKnowledge(dir, 'ws', first)
    writeFileSync(join(dir, 'keep.md'), 'keep')
    writeFileSync(at('.manifest.json'), JSON.stringify({ workspaceId: 'ws', files: ['../../keep.md'] }))
    await writeKnowledge(dir, 'ws', first)
    assert.equal(readFileSync(join(dir, 'keep.md'), 'utf8'), 'keep')
  })

  it('does not write through a symlinked folder', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'rf-outside-'))
    mkdirSync(knowledgeDir(dir), { recursive: true })
    symlinkSync(outside, at('pages'))
    await assert.rejects(writeKnowledge(dir, 'ws', first), /symbolic link/)
    assert.equal(existsSync(join(outside, 'shop.md')), false)
    rmSync(outside, { recursive: true, force: true })
  })

  it('prints what changed and the index, or only where the index is when it is too long for a hook', () => {
    const report = pullReport('v2', { written: ['pages/shop.md'], removed: ['pages/old.md'] }, '# Index')
    assert.match(report, /v2/)
    assert.match(report, /pages\/shop\.md/)
    assert.match(report, /pages\/old\.md/)
    assert.match(report, /# Index/)
    const long = pullReport('v2', { written: [], removed: [] }, 'x'.repeat(20_000))
    assert.ok(long.length < 2000)
    assert.match(long, /\.restriflow\/knowledge\/INDEX\.md/)
  })
})

describe('knowledge hook', () => {
  const settings = () => JSON.parse(readFileSync(join(dir, '.claude/settings.local.json'), 'utf8'))

  it('adds one SessionStart hook and keeps the settings that are there', async () => {
    mkdirSync(join(dir, '.claude'))
    writeFileSync(join(dir, '.claude/settings.local.json'), JSON.stringify({ permissions: { allow: ['X'] }, hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }))
    assert.equal(await installHook(dir), true)
    assert.equal(await installHook(dir), false)
    assert.deepEqual(settings().permissions, { allow: ['X'] })
    assert.equal(settings().hooks.SessionStart.length, 2)
    assert.match(settings().hooks.SessionStart[1].hooks[0].command, /restriflow knowledge pull/)
  })

  it('creates the settings file, and leaves a file it cannot read alone', async () => {
    await installHook(dir)
    assert.equal(settings().hooks.SessionStart.length, 1)
    writeFileSync(join(dir, '.claude/settings.local.json'), '{ not json')
    await assert.rejects(installHook(dir), /not valid JSON/)
    assert.equal(readFileSync(join(dir, '.claude/settings.local.json'), 'utf8'), '{ not json')
  })
})
