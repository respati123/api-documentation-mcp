import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

// One item as the server takes it: a role's rules, a skill, a workflow, or a stack with every file under its folder.
export interface KitItemInput {
  kind: 'role' | 'skill' | 'workflow' | 'stack'
  role: string
  name: string
  files: Record<string, string>
  appliesTo?: string[]
}

async function folders(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

async function filesUnder(dir: string, base = dir): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) Object.assign(files, await filesUnder(path, base))
    else files[relative(base, path).split('\\').join('/')] = await readFile(path, 'utf8')
  }
  return files
}

async function roleFiles(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for (const name of ['AGENTS.md', 'rules.md']) {
    const text = await readFile(join(dir, name), 'utf8').catch(() => undefined)
    if (text !== undefined) files[name] = text
  }
  const rulesDir = await filesUnder(join(dir, 'rules')).catch(() => ({}))
  for (const [path, text] of Object.entries(rulesDir)) files[`rules/${path}`] = text
  return files
}

// Reads the kit folder: role items, their skills and workflows, and stacks/. The server checks each item.
export async function readKitFolder(root: string): Promise<KitItemInput[]> {
  const items: KitItemInput[] = []
  for (const role of await folders(root)) {
    if (role === 'stacks') continue
    const where = join(root, role)
    items.push({ kind: 'role', role, name: role, files: await roleFiles(where) })
    for (const name of await folders(join(where, 'skills'))) {
      items.push({ kind: 'skill', role, name, files: await filesUnder(join(where, 'skills', name)) })
    }
    for (const name of await folders(join(where, 'workflows'))) {
      items.push({ kind: 'workflow', role, name, files: await filesUnder(join(where, 'workflows', name)) })
    }
  }
  for (const name of await folders(join(root, 'stacks'))) {
    const where = join(root, 'stacks', name)
    const rawApplies = await readFile(join(where, 'applies-to'), 'utf8').catch(() => '')
    const appliesTo = rawApplies
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const files = await filesUnder(where)
    delete files['applies-to']
    items.push({ kind: 'stack', role: 'common', name, appliesTo, files })
  }
  return items
}
