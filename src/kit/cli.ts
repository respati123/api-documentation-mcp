import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { checkbox, select } from '@inquirer/prompts'
import { type CloudCredentials, osKeychain, readCredentials } from '../cloud/credentials.js'
import { callCloudTool } from '../cloud/rpc.js'
import { parseArgs } from './args.js'
import { type KitItem, kitEntries, type KitLayout } from './entries.js'
import { readKitFolder } from './folder.js'
import { type KitManifest, manifestPath, readManifest, staleFiles, writeManifest } from './manifest.js'
import { type RoleStatus, statusLines } from './status.js'
import { writeChangedFiles } from './write.js'

const usage = `restriflow kit: install a role's agent kit into a project, or publish a kit folder

USAGE:
  restriflow kit install [role...] [--workspace <id>] [--version <n>] [--layout claude|agents] [--dir <path>]
  restriflow kit update [--layout claude|agents] [--dir <path>] [--prune] [--yes]
  restriflow kit status [--layout claude|agents] [--dir <path>]

--version installs an older published version of the role. update moves every role to the latest.
  restriflow kit push <folder> --scope global | --scope workspace --workspace <id>`

type Flags = Record<string, string | true>

async function signedIn(): Promise<CloudCredentials> {
  const credentials = readCredentials(await osKeychain())
  if (!credentials) throw new Error('Not signed in to RestriFlow cloud. Run: restriflow cloud login')
  return credentials
}

// A tool that refuses answers with isError and a sentence; the sentence is the error.
async function call(credentials: CloudCredentials, tool: string, args: Record<string, unknown>): Promise<any> {
  const { isError, value } = await callCloudTool(credentials, tool, args)
  if (isError) throw new Error(typeof value === 'string' ? value : JSON.stringify(value))
  return value
}

interface RoleBundle {
  version: number
  items: KitItem[]
}

// The latest published version of a role, or the version asked for.
async function roleBundle(credentials: CloudCredentials, workspaceId: string, role: string, version?: number): Promise<RoleBundle> {
  const args = version === undefined ? { workspaceId, role } : { workspaceId, role, version }
  const bundle = (await call(credentials, 'kit_bundle', args)) as RoleBundle
  return { version: bundle.version, items: bundle.items }
}

function versionOf(value: string | true | undefined): number | undefined {
  if (value === undefined) return undefined
  const version = Number(value)
  if (!Number.isInteger(version) || version < 1) throw new Error('--version is a whole number from 1.')
  return version
}

function layoutOf(value: string | true | undefined): KitLayout {
  if (value === undefined || value === 'claude') return 'claude'
  if (value === 'agents') return 'agents'
  throw new Error('--layout is claude or agents.')
}

function dirOf(flags: Flags): string {
  return typeof flags.dir === 'string' ? flags.dir : process.cwd()
}

interface WorkspaceOption {
  id: string
  name: string
  role: string
  projectRoles?: string[]
}

export function resolveInstallRoles(explicitRoles: string[], workspaceRole: string, projectRoles: string[]): string[] | null {
  const requested = [...new Set(explicitRoles)]
  const assigned = [...new Set(projectRoles)]
  if (workspaceRole === 'owner') {
    return requested.length > 0 ? requested : null
  }
  if (assigned.length === 0) {
    throw new Error('No project role is assigned to your account in this workspace. Ask the workspace owner to assign one.')
  }
  if (requested.length === 0) return assigned
  const unauthorized = requested.filter((role) => !assigned.includes(role))
  if (unauthorized.length > 0) {
    throw new Error(`Role ${unauthorized.join(', ')} is not assigned to your account in this workspace. Assigned roles: ${assigned.join(', ')}.`)
  }
  return requested
}

function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY)
}

async function install(explicitRoles: string[], flags: Flags): Promise<void> {
  const credentials = await signedIn()
  const dir = dirOf(flags)
  const version = versionOf(flags.version)

  const workspaces = (await call(credentials, 'workspaces_list', {})) as WorkspaceOption[]
  if (workspaces.length === 0) throw new Error('No workspaces found for this account.')

  let selectedWorkspace: WorkspaceOption
  if (typeof flags.workspace === 'string') {
    const match = workspaces.find((ws) => ws.id === flags.workspace)
    if (!match) throw new Error(`Workspace ${flags.workspace} not found for this account.`)
    selectedWorkspace = match
  } else {
    if (!isInteractive()) throw new Error(usage)
    const pickedId = await select({
      message: 'Select a workspace',
      choices: workspaces.map((ws) => ({
        name: `${ws.name} (${ws.projectRoles?.length ? ws.projectRoles.join(', ') : ws.role})`,
        value: ws.id,
      })),
    })
    selectedWorkspace = workspaces.find((ws) => ws.id === pickedId)!
  }
  const workspaceId = selectedWorkspace.id

  let roles: string[]
  const resolved = resolveInstallRoles(explicitRoles, selectedWorkspace.role, selectedWorkspace.projectRoles ?? [])
  if (resolved) {
    roles = resolved
  } else {
    if (!isInteractive()) {
      throw new Error('Specify at least one role to install: restriflow kit install <role...> --workspace <id>')
    }
    const listed = (await call(credentials, 'kit_items_list', { workspaceId, kind: 'role' })) as { items: Array<{ role: string }> }
    const publishedRoles = [...new Set((listed.items ?? []).map((item) => item.role).filter((role) => role !== 'common'))]
    if (publishedRoles.length === 0) throw new Error('No roles are published in this workspace yet.')
    const assigned = new Set(selectedWorkspace.projectRoles ?? [])
    roles = await checkbox({
      message: 'Select roles to install:',
      choices: publishedRoles.map((role) => ({ name: role, value: role, checked: assigned.has(role) })),
      required: true,
    })
  }

  if (version !== undefined && roles.length > 1) {
    throw new Error('--version can only be used when installing a single role.')
  }

  let layout: KitLayout
  if (flags.layout !== undefined) {
    layout = layoutOf(flags.layout)
  } else if (explicitRoles.length > 0 && typeof flags.workspace === 'string') {
    layout = 'claude'
  } else if (isInteractive()) {
    layout = await select<KitLayout>({
      message: 'Select target layout',
      choices: [
        { name: 'claude (.claude/)', value: 'claude' },
        { name: 'agents (.agents/)', value: 'agents' },
      ],
    })
  } else {
    layout = 'claude'
  }

  const path = manifestPath(dir, layout)
  const previous = await readManifest(path)
  if (previous && previous.workspaceId !== workspaceId) {
    throw new Error(`This project already has a kit from workspace ${previous.workspaceId}. Install into another project folder with --dir.`)
  }

  const entries: Record<string, string> = {}
  const versions: Record<string, number> = { ...previous?.versions }
  for (const role of roles) {
    const bundle = await roleBundle(credentials, workspaceId, role, version)
    versions[role] = bundle.version
    Object.assign(entries, kitEntries(bundle.items, layout))
  }

  const written = await writeChangedFiles(dir, entries)
  await writeManifest(path, {
    workspaceId,
    layout,
    roles: [...new Set([...(previous?.roles ?? []), ...roles])],
    versions,
    files: [...new Set([...(previous?.files ?? []), ...Object.keys(entries)])].sort(),
    installedAt: new Date().toISOString(),
  })
  const summary = roles.map((role) => `${role} v${versions[role]}`).join(', ')
  process.stdout.write(`Installed ${summary}: ${written.length} files written. Manifest: ${path}\n`)
}

async function findManifest(dir: string, flags: Flags): Promise<{ path: string; manifest: KitManifest } | undefined> {
  const layouts: KitLayout[] = flags.layout === undefined ? ['claude', 'agents'] : [layoutOf(flags.layout)]
  for (const layout of layouts) {
    const path = manifestPath(dir, layout)
    const manifest = await readManifest(path)
    if (manifest) return { path, manifest }
  }
  return undefined
}

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim())
  } finally {
    rl.close()
  }
}

// Compares the versions this project has with the latest the workspace publishes. Writes nothing.
async function status(flags: Flags): Promise<void> {
  const found = await findManifest(dirOf(flags), flags)
  if (!found) throw new Error('No kit is installed here. Run: restriflow kit install <role> --workspace <id>')
  const { manifest } = found
  const credentials = await signedIn()
  const checked = (await call(credentials, 'kit_version_check', { workspaceId: manifest.workspaceId, installed: manifest.versions })) as { roles: RoleStatus[] }
  for (const line of statusLines(checked.roles)) process.stdout.write(`${line}\n`)
  if (checked.roles.some((role) => role.updateAvailable)) process.stdout.write('Run: restriflow kit update\n')
}

async function update(flags: Flags): Promise<void> {
  const dir = dirOf(flags)
  const found = await findManifest(dir, flags)
  if (!found) throw new Error('No kit is installed here. Run: restriflow kit install <role> --workspace <id>')
  const { path, manifest } = found
  const credentials = await signedIn()
  const entries: Record<string, string> = {}
  const versions: Record<string, number> = {}
  for (const role of manifest.roles) {
    const bundle = await roleBundle(credentials, manifest.workspaceId, role)
    versions[role] = bundle.version
    Object.assign(entries, kitEntries(bundle.items, manifest.layout))
  }
  const written = await writeChangedFiles(dir, entries)

  const stale = staleFiles(manifest.files, entries)
  let removed: string[] = []
  if (stale.length > 0 && flags.prune) {
    if (flags.yes || (await confirm(`Remove ${stale.length} files the kit no longer has? (y/N) `))) {
      for (const file of stale) await rm(join(dir, file), { force: true })
      removed = stale
    }
  }
  const kept = stale.filter((file) => !removed.includes(file))
  await writeManifest(path, { ...manifest, versions, files: [...new Set([...Object.keys(entries), ...kept])].sort(), installedAt: new Date().toISOString() })
  const summary = manifest.roles.map((role) => `${role} ${manifest.versions[role] ?? 'unknown'} to ${versions[role]}`).join(', ')
  process.stdout.write(`Updated ${summary}: ${written.length} files written.\n`)
  if (removed.length > 0) process.stdout.write(`Removed ${removed.length} files the kit no longer has.\n`)
  if (kept.length > 0) process.stdout.write(`${kept.length} files are no longer in the kit. Run with --prune to remove them.\n`)
}

// Skills, stacks and workflows come after the role items, so a workflow's skills exist when it is saved.
const ORDER = { role: 0, stack: 1, skill: 2, workflow: 3 } as const

async function push(folder: string | undefined, flags: Flags): Promise<void> {
  if (!folder || (flags.scope !== 'global' && flags.scope !== 'workspace')) throw new Error(usage)
  if (flags.scope === 'workspace' && typeof flags.workspace !== 'string') throw new Error('--workspace is required with --scope workspace.')
  const credentials = await signedIn()
  const items = (await readKitFolder(folder)).sort((a, b) => ORDER[a.kind] - ORDER[b.kind])
  const workspaceId = flags.scope === 'workspace' ? { workspaceId: flags.workspace } : {}
  // The server refuses a write from a session that has not read the guide.
  await call(credentials, 'planning_guide', {})
  for (const item of items) {
    const appliesTo = item.appliesTo ? { appliesTo: item.appliesTo } : {}
    await call(credentials, 'kit_item_save', { scope: flags.scope, ...workspaceId, kind: item.kind, role: item.role, name: item.name, files: item.files, ...appliesTo })
  }
  process.stdout.write(`Pushed ${items.length} kit items to ${flags.scope === 'global' ? 'the app defaults' : 'the workspace'}.\n`)
}

export async function runKit(args: string[]): Promise<void> {
  const { positional, flags } = parseArgs(args)
  const [command, ...targets] = positional
  if (!command || command === 'help' || flags.help) {
    process.stdout.write(`${usage}\n`)
    return
  }
  if (command === 'install') return install(targets, flags)
  if (command === 'update') return update(flags)
  if (command === 'status') return status(flags)
  if (command === 'push') return push(targets[0], flags)
  throw new Error(`Unknown kit command: ${command}\n\n${usage}`)
}
