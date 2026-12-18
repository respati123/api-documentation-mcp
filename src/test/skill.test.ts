import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { installSkills, rootsFor, skillRoots } from '../skill.js'

describe('installSkills', () => {
  it('writes both skills for the chosen agents only', () => {
    const home = mkdtempSync(join(tmpdir(), 'skills-'))
    try {
      const roots = skillRoots(home, {})
      assert.equal(installSkills(['gemini'], roots).length, 3)
      assert.match(readFileSync(join(home, '.gemini/skills/restriflow-desktop/SKILL.md'), 'utf8'), /name: restriflow-desktop/)
      assert.match(installSkills(['gemini'], roots)[1]!, /^Updated .*restriflow-cloud/)
      assert.match(readFileSync(join(home, '.gemini/skills/restriflow-stitchkit/SKILL.md'), 'utf8'), /name: restriflow-stitchkit/)
      assert.equal(existsSync(join(home, '.claude')), false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('puts a project install under the project folder', () => {
    assert.equal(rootsFor('project', '/work/app').claude, join('/work/app', '.claude', 'skills'))
    assert.throws(() => rootsFor('local'), /Unknown scope "local"/)
  })

  it('refuses an unknown agent before writing anything', () => {
    assert.throws(() => installSkills(['claude', 'cursor'], skillRoots('/nonexistent', {})), /Unknown agent "cursor"/)
  })
})
