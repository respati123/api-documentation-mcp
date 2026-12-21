import { type CloudCredentials, osKeychain, readCredentials } from '../cloud/credentials.js'
import { callCloudTool } from '../cloud/rpc.js'
import { parseArgs } from '../kit/args.js'
import { manifestPath, readManifest } from '../kit/manifest.js'
import { installHook } from './hook.js'
import { type KnowledgeExport, pullReport, readPullState, writeKnowledge } from './pull.js'

const usage = `restriflow knowledge: copy the workspace's project knowledge into a repository

USAGE:
  restriflow knowledge pull [--workspace <id>] [--dir <path>]   write .restriflow/knowledge/ and print its index
  restriflow knowledge pull --hook                              also pull at the start of every Claude Code session

The workspace is remembered after the first pull, and taken from the installed agent kit when there is one.`

async function call(credentials: CloudCredentials, tool: string, args: Record<string, unknown>): Promise<unknown> {
  const { isError, value } = await callCloudTool(credentials, tool, args)
  if (isError) throw new Error(typeof value === 'string' ? value : JSON.stringify(value))
  return value
}

async function workspaceOf(credentials: CloudCredentials, dir: string, asked: string | true | undefined): Promise<string> {
  if (typeof asked === 'string') return asked
  const known = (await readPullState(dir)) ?? (await readManifest(manifestPath(dir, 'claude'))) ?? (await readManifest(manifestPath(dir, 'agents')))
  if (known) return known.workspaceId
  const workspaces = (await call(credentials, 'workspaces_list', {})) as Array<{ id: string; name: string }>
  if (workspaces.length === 1) return workspaces[0].id
  const names = workspaces.map((workspace) => `  ${workspace.id}  ${workspace.name}`).join('\n')
  throw new Error(`Say which workspace with --workspace <id>:\n${names}`)
}

export async function runKnowledge(args: string[]): Promise<void> {
  const { positional, flags } = parseArgs(args)
  const command = positional[0]
  if (!command || command === 'help' || flags.help) return void process.stdout.write(`${usage}\n`)
  if (command !== 'pull') throw new Error(`Unknown knowledge command: ${command}\n\n${usage}`)

  const dir = typeof flags.dir === 'string' ? flags.dir : process.cwd()
  const credentials = readCredentials(await osKeychain())
  if (!credentials) throw new Error('Not signed in to RestriFlow cloud. Run: restriflow cloud login')
  const workspaceId = await workspaceOf(credentials, dir, flags.workspace)
  const exported = (await call(credentials, 'knowledge_export', { workspaceId })) as KnowledgeExport
  const result = await writeKnowledge(dir, workspaceId, exported)
  process.stdout.write(pullReport(exported.version, result, exported.files['INDEX.md'] ?? ''))
  if (flags.hook) {
    const added = await installHook(dir)
    process.stdout.write(added ? '\nAdded a SessionStart hook to .claude/settings.local.json.\n' : '\nThe SessionStart hook is already there.\n')
  }
}
