import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { type KitItem, kitEntries } from '../kit/entries.js'
import { parseArgs } from '../kit/args.js'
import { resolveInstallRoles } from '../kit/cli.js'
import { readKitFolder } from '../kit/folder.js'
import { readManifest, staleFiles } from '../kit/manifest.js'
import { statusLines } from '../kit/status.js'
import { writeChangedFiles } from '../kit/write.js'

const item = (fields: Partial<KitItem> & Pick<KitItem, 'kind' | 'role' | 'name'>): KitItem => ({ files: {}, ...fields })

describe('kit entries', () => {
  const kit: KitItem[] = [
    item({ kind: 'role', role: 'common', name: 'common', files: { 'rules.md': '# Common' } }),
    item({ kind: 'role', role: 'backend', name: 'backend', files: { 'AGENTS.md': '# Persona', 'rules.md': '# Rules' } }),
    item({ kind: 'skill', role: 'backend', name: 'backend-test', files: { 'SKILL.md': '---\n---\n', 'references/matrix.md': '# Matrix' } }),
  ]

  it('installs a role as its rules and its skill folders, with common rules beside them', () => {
    assert.deepEqual(Object.keys(kitEntries(kit, 'claude')).sort(), [
      '.claude/rules/restriflow/backend-agent.md',
      '.claude/rules/restriflow/backend.md',
      '.claude/rules/restriflow/common.md',
      '.claude/skills/backend-test/SKILL.md',
      '.claude/skills/backend-test/references/matrix.md',
    ])
    assert.equal(kitEntries(kit, 'agents')['.agents/rules/restriflow/backend-agent.md'], '# Persona')
  })

  it('installs a role rules/ file under the role folder of the rules', () => {
    const withRules = [item({ kind: 'role', role: 'backend', name: 'backend', files: { 'rules.md': '# R', 'rules/TESTING.md': '# T' } })]
    assert.equal(kitEntries(withRules, 'claude')['.claude/rules/restriflow/backend/TESTING.md'], '# T')
  })
})

describe('resolveInstallRoles', () => {
  it('returns null for owner without explicit roles so interactive multi-select runs', () => {
    assert.equal(resolveInstallRoles([], 'owner', []), null)
    assert.equal(resolveInstallRoles([], 'owner', ['backend']), null)
  })

  it('returns deduplicated explicit roles for owner', () => {
    assert.deepEqual(resolveInstallRoles(['qa'], 'owner', []), ['qa'])
    assert.deepEqual(resolveInstallRoles(['backend', 'pm', 'backend'], 'owner', ['qa']), ['backend', 'pm'])
  })

  it('uses assigned projectRoles for members without explicit roles', () => {
    assert.deepEqual(resolveInstallRoles([], 'editor', ['backend']), ['backend'])
    assert.deepEqual(resolveInstallRoles([], 'viewer', ['backend', 'devops', 'backend']), ['backend', 'devops'])
  })

  it('allows members to install a subset of their assigned projectRoles', () => {
    assert.deepEqual(resolveInstallRoles(['backend'], 'editor', ['backend', 'qa']), ['backend'])
    assert.deepEqual(resolveInstallRoles(['qa', 'backend', 'qa'], 'viewer', ['backend', 'qa']), ['qa', 'backend'])
  })

  it('rejects members requesting unassigned roles or having no assigned roles', () => {
    assert.throws(
      () => resolveInstallRoles(['pm'], 'editor', ['backend', 'qa']),
      /Role pm is not assigned to your account in this workspace\. Assigned roles: backend, qa\./,
    )
    assert.throws(
      () => resolveInstallRoles([], 'editor', []),
      /No project role is assigned to your account in this workspace\. Ask the workspace owner to assign one\./,
    )
    assert.throws(
      () => resolveInstallRoles(['backend'], 'viewer', []),
      /No project role is assigned to your account in this workspace\. Ask the workspace owner to assign one\./,
    )
  })
})

describe('stale files', () => {
  it('lists the files of the last install that the kit no longer writes', () => {
    assert.deepEqual(staleFiles(['a.md', 'b.md'], { 'a.md': 'x' }), ['b.md'])
  })
})

describe('reading a kit folder', () => {
  it('reads each role, skill and workflow with its files by relative path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kit-'))
    try {
      const write = (path: string, text: string) => {
        mkdirSync(join(root, path, '..'), { recursive: true })
        writeFileSync(join(root, path), text)
      }
      write('common/rules.md', '# Common')
      write('backend/AGENTS.md', '# Persona')
      write('backend/rules.md', '# Rules')
      write('backend/rules/TESTING.md', '# Testing')
      write('backend/skills/backend-test/SKILL.md', '---\nname: backend-test\n---\n')
      write('backend/skills/backend-test/references/matrix.md', '# Matrix')
      write('backend/workflows/rf-backend-implement/SKILL.md', '---\nname: rf-backend-implement\n---\n')
      write('stacks/go/applies-to', 'backend\n')
      write('stacks/go/rules.md', '# Go')
      write('stacks/go/references/STYLE.md', '# Style')
      const items = await readKitFolder(root)
      assert.deepEqual(
        items.map((entry) => [entry.kind, entry.role, entry.name]).sort(),
        [
          ['role', 'backend', 'backend'],
          ['role', 'common', 'common'],
          ['skill', 'backend', 'backend-test'],
          ['stack', 'common', 'go'],
          ['workflow', 'backend', 'rf-backend-implement'],
        ],
      )
      const backend = items.find((entry) => entry.name === 'backend')
      assert.equal(backend?.files['rules/TESTING.md'], '# Testing')
      const skill = items.find((entry) => entry.name === 'backend-test')
      assert.deepEqual(Object.keys(skill?.files ?? {}).sort(), ['SKILL.md', 'references/matrix.md'])
      const stack = items.find((entry) => entry.kind === 'stack')
      assert.deepEqual(stack?.appliesTo, ['backend'])
      assert.deepEqual(Object.keys(stack?.files ?? {}).sort(), ['references/STYLE.md', 'rules.md'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('arguments', () => {
  it('splits positional words from --flags, and a flag without a value is true', () => {
    assert.deepEqual(parseArgs(['install', 'backend', '--workspace', 'ws-1', '--prune']), {
      positional: ['install', 'backend'],
      flags: { workspace: 'ws-1', prune: true },
    })
  })
})

describe('writing the kit', () => {
  it('writes only the files whose text differs from what is on disk', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kit-write-'))
    try {
      assert.deepEqual(await writeChangedFiles(root, { 'a.md': '1', 'sub/b.md': '2' }), ['a.md', 'sub/b.md'])
      assert.deepEqual(await writeChangedFiles(root, { 'a.md': '1', 'sub/b.md': '2' }), [])
      assert.deepEqual(await writeChangedFiles(root, { 'a.md': '1', 'sub/b.md': '3' }), ['sub/b.md'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reads a manifest written before versions were recorded as having none', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kit-manifest-'))
    try {
      const path = join(root, 'restriflow-kit.json')
      writeFileSync(path, JSON.stringify({ workspaceId: 'ws-1', layout: 'claude', roles: ['backend'], files: [], installedAt: '' }))
      assert.deepEqual((await readManifest(path))?.versions, {})
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('kit status', () => {
  it('shows each role with the version installed and the latest one, and says when an update is due', () => {
    assert.deepEqual(
      statusLines([
        { role: 'backend', installed: 2, latest: 3, updateAvailable: true },
        { role: 'qa', installed: 1, latest: 1, updateAvailable: false },
      ]),
      ['backend: installed 2, latest 3 (update available)', 'qa: installed 1, latest 1'],
    )
  })
})
