import { readFileSync } from 'node:fs'
import { type CloudCredentials, osKeychain, readCredentials } from '../cloud/credentials.js'
import { callCloudTool, listCloudTools } from '../cloud/rpc.js'
import { parseArgs } from '../kit/args.js'

const PREFIX = 'stitchkit_'

const usage = `restriflow stitchkit: design screens in Stitchkit (the cloud sign-in is used)

USAGE:
  restriflow stitchkit tools [--json]                          the Stitchkit tools this sign-in can run
  restriflow stitchkit call <tool> [json-args]                 run one tool (stitchkit_ prefix is optional)
  restriflow stitchkit guide [topic]                           read the design guide: overview (default), web, mobile, design-system
  restriflow stitchkit apply --project <id> [--file <path>] [--dry-run]
                                                               apply a bundle of operations in one transaction (stdin when no --file)

Every command takes --workspace <id>; it can be left out when you belong to one workspace only.
A bundle is a JSON array of operations, or an object with "ops" and optionally "expect" and "resolveComments".
--dry-run validates and lints the bundle without writing anything.`

async function call(credentials: CloudCredentials, tool: string, args: Record<string, unknown>): Promise<unknown> {
  const { isError, value } = await callCloudTool(credentials, tool, args)
  if (isError) throw new Error(typeof value === 'string' ? value : JSON.stringify(value))
  return value
}

async function workspaceOf(credentials: CloudCredentials, given: string | true | undefined): Promise<string> {
  if (typeof given === 'string') return given
  const workspaces = (await call(credentials, 'workspaces_list', {})) as Array<{ id: string; name: string }>
  if (workspaces.length === 1) return workspaces[0]!.id
  throw new Error(`Pass --workspace <id>. Workspaces: ${workspaces.map((w) => `${w.id} (${w.name})`).join(', ')}`)
}

export function toolName(name: string): string {
  return name.startsWith(PREFIX) ? name : `${PREFIX}${name}`
}

// A bundle file is either the list of operations or the full argument object of apply_design.
export function bundleArgs(text: string, projectId: string, dryRun: boolean): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('The bundle must be JSON: an array of operations, or {"ops": [...]}.')
  }
  const body = Array.isArray(parsed) ? { ops: parsed } : (parsed as Record<string, unknown>)
  if (!Array.isArray(body.ops) || body.ops.length === 0) throw new Error('The bundle has no operations.')
  return { ...body, projectId, ...(dryRun ? { dryRun: true } : {}) }
}

function print(value: unknown): void {
  process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}\n`)
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

export async function runStitchkit(args: string[]): Promise<void> {
  const { positional, flags } = parseArgs(args)
  const [command, ...rest] = positional
  if (!command || command === 'help') {
    process.stdout.write(`${usage}\n`)
    return
  }
  const credentials = readCredentials(await osKeychain())
  if (!credentials) throw new Error('Not signed in to RestriFlow cloud. Run: restriflow cloud login')

  if (command === 'tools') {
    const tools = (await listCloudTools(credentials)).filter((tool) => tool.name.startsWith(PREFIX))
    if (flags.json) print(tools)
    else for (const tool of tools) process.stdout.write(`${tool.name}\t${tool.description ?? tool.title ?? ''}\n`)
    return
  }
  if (command === 'call' && rest[0]) {
    let extra: Record<string, unknown> = {}
    if (rest[1]) {
      try {
        extra = JSON.parse(rest[1]) as Record<string, unknown>
      } catch {
        throw new Error(`Arguments must be JSON, for example '{"projectId":"..."}'.`)
      }
    }
    const workspaceId = await workspaceOf(credentials, extra.workspaceId as string | undefined ?? flags.workspace)
    const result = await callCloudTool(credentials, toolName(rest[0]), { workspaceId, ...extra })
    ;(result.isError ? process.stderr : process.stdout).write(`${typeof result.value === 'string' ? result.value : JSON.stringify(result.value, null, 2)}\n`)
    if (result.isError) process.exitCode = 1
    return
  }
  if (command === 'guide') {
    const workspaceId = await workspaceOf(credentials, flags.workspace)
    print(await call(credentials, 'stitchkit_read_guide', { workspaceId, topic: rest[0] ?? 'overview' }))
    return
  }
  if (command === 'apply') {
    if (typeof flags.project !== 'string') throw new Error('Pass --project <id>.')
    const text = typeof flags.file === 'string' ? readFileSync(flags.file, 'utf8') : await readStdin()
    const workspaceId = await workspaceOf(credentials, flags.workspace)
    print(await call(credentials, 'stitchkit_apply_design', { workspaceId, ...bundleArgs(text, flags.project, flags['dry-run'] === true) }))
    return
  }
  throw new Error(`Unknown stitchkit command: ${command}\n\n${usage}`)
}
